// Projects, directories, and the organizational layer against the dev
// database: default-project race, depth-5 boundary, cycle and subtree-height
// rejection on moves, sibling name collisions (NULLS NOT DISTINCT at root),
// empty-only deletes, and transfer-lands-in-Default.
// Runs only when DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import {
  documents,
  documentUrlHistory,
  planGrants,
  projects,
  revisions,
  usageCounters,
  users,
} from "@/lib/db/schema";
import { createDocument, transferOwnership } from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";
import {
  createDirectory,
  createProject,
  deleteDirectory,
  deleteProject,
  getOrCreateDefaultProject,
  getProjectTree,
  listProjectsFor,
  MAX_DIRECTORY_DEPTH,
  moveDirectory,
  moveDocument,
  resolveDirectoryPath,
} from "@/lib/projects";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const alice = randomUUID();
const bob = randomUUID();
const suffix = alice.slice(0, 8);
const createdDocIds: string[] = [];

async function expectToolError(
  promise: Promise<unknown>,
  code: string,
): Promise<ToolError> {
  try {
    await promise;
    expect.fail(`expected ToolError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe(code);
    return err as ToolError;
  }
  throw new Error("unreachable");
}

run("projects (integration)", () => {
  beforeAll(async () => {
    await db.insert(users).values([
      {
        id: alice,
        clerkUserId: `test_${alice}`,
        handle: `t-alice-${suffix}`,
        email: `alice-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
      {
        id: bob,
        clerkUserId: `test_${bob}`,
        handle: `t-bob-${suffix}`,
        email: `bob-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
    ]);
    // These tests exercise multi-project behavior, so both users are on Pro.
    await db.insert(planGrants).values([
      { userId: alice, plan: "pro", reason: "test" },
      { userId: bob, plan: "pro", reason: "test" },
    ]);
  });

  afterAll(async () => {
    if (createdDocIds.length) {
      await db
        .delete(documentUrlHistory)
        .where(inArray(documentUrlHistory.documentId, createdDocIds));
      await db
        .delete(revisions)
        .where(inArray(revisions.documentId, createdDocIds));
      await db.delete(documents).where(inArray(documents.id, createdDocIds));
    }
    await db
      .delete(usageCounters)
      .where(inArray(usageCounters.ownerId, [alice, bob]));
    // Cascades directories and project_members.
    await db.delete(projects).where(inArray(projects.ownerId, [alice, bob]));
    await db.delete(users).where(inArray(users.id, [alice, bob]));
  });

  it("default project creation is race-safe and idempotent", async () => {
    const [a, b] = await Promise.all([
      getOrCreateDefaultProject(alice),
      getOrCreateDefaultProject(alice),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.isDefault).toBe(true);
    expect(a.name).toBe("Default");
  });

  it("project names are unique per owner, case-insensitively", async () => {
    await createProject(alice, `Research ${suffix}`);
    await expectToolError(
      createProject(alice, `RESEARCH ${suffix}`),
      "invalid_input",
    );
  });

  it("directories nest to exactly 5 levels", async () => {
    const project = await createProject(alice, `Deep ${suffix}`);
    let parentId: string | null = null;
    for (let level = 1; level <= MAX_DIRECTORY_DEPTH; level++) {
      const dir = await createDirectory(
        alice,
        project.id,
        parentId,
        `level-${level}`,
      );
      expect(dir.depth).toBe(level);
      parentId = dir.id;
    }
    await expectToolError(
      createDirectory(alice, project.id, parentId, "level-6"),
      "invalid_input",
    );
  });

  it("sibling names collide case-insensitively, including at the root", async () => {
    const project = await createProject(alice, `Siblings ${suffix}`);
    await createDirectory(alice, project.id, null, "notes");
    // Root-level duplicate: only NULLS NOT DISTINCT catches this.
    await expectToolError(
      createDirectory(alice, project.id, null, "Notes"),
      "invalid_input",
    );
    // Same name under a different parent is fine.
    const other = await createDirectory(alice, project.id, null, "other");
    const nested = await createDirectory(alice, project.id, other.id, "notes");
    expect(nested.depth).toBe(2);
  });

  it("moveDirectory rejects cycles and depth overflow, rewrites subtree depths", async () => {
    const project = await createProject(alice, `Moves ${suffix}`);
    const a = await createDirectory(alice, project.id, null, "a");
    const b = await createDirectory(alice, project.id, a.id, "b");
    const c = await createDirectory(alice, project.id, b.id, "c");

    // Into itself and into its own subtree.
    await expectToolError(moveDirectory(alice, a.id, a.id), "invalid_input");
    await expectToolError(moveDirectory(alice, a.id, c.id), "invalid_input");

    // A 3-high subtree moved under depth 3 would reach depth 6.
    const d3 = await resolveDirectoryPath(alice, project.id, "x/y/z", {
      create: true,
    });
    await expectToolError(
      moveDirectory(alice, a.id, (d3 as { id: string }).id),
      "invalid_input",
    );

    // Legal move: a → under x (depth 1) puts c at depth 4.
    const x = await resolveDirectoryPath(alice, project.id, "x");
    const moved = await moveDirectory(alice, a.id, (x as { id: string }).id);
    expect(moved.depth).toBe(2);
    const tree = await getProjectTree(alice, project.id);
    const xNode = tree.rootDirectories.find((n) => n.directory.name === "x");
    const aNode = xNode?.children.find((n) => n.directory.name === "a");
    const bNode = aNode?.children.find((n) => n.directory.name === "b");
    const cNode = bNode?.children.find((n) => n.directory.name === "c");
    expect(cNode?.directory.depth).toBe(4);
  });

  it("directory and project deletes are empty-only; Default is undeletable", async () => {
    const project = await createProject(alice, `Deletable ${suffix}`);
    const dir = await createDirectory(alice, project.id, null, "keep");
    await expectToolError(deleteProject(alice, project.id), "invalid_input");
    await deleteDirectory(alice, dir.id);
    await deleteProject(alice, project.id);
    const listings = await listProjectsFor(alice);
    expect(listings.some((l) => l.project.id === project.id)).toBe(false);

    const def = await getOrCreateDefaultProject(alice);
    await expectToolError(deleteProject(alice, def.id), "invalid_input");
  });

  it("documents default into the owner's Default project", async () => {
    const { document } = await createDocument({
      author: { userId: alice, kind: "human" },
      title: "unfiled",
      markdown: "# unfiled\n",
    });
    createdDocIds.push(document.id);
    const def = await getOrCreateDefaultProject(alice);
    expect(document.projectId).toBe(def.id);
    expect(document.directoryId).toBeNull();
  });

  it("getProjectTree lists documents newest-modified first, at root and inside directories", async () => {
    const project = await createProject(alice, `Recency ${suffix}`);
    const dir = await createDirectory(alice, project.id, null, "chapters");

    // Titles are chosen so that alphabetical order is the exact reverse of the
    // order asserted below, at both levels: a lingering title sort cannot pass
    // this test by coincidence.
    const filing: Record<string, { dir: string | null; updatedAt: Date }> = {
      Alpha: { dir: dir.id, updatedAt: new Date("2026-01-01T00:00:00Z") },
      Charlie: { dir: dir.id, updatedAt: new Date("2026-03-01T00:00:00Z") },
      Bravo: { dir: null, updatedAt: new Date("2026-02-01T00:00:00Z") },
      Delta: { dir: null, updatedAt: new Date("2026-04-01T00:00:00Z") },
      // Same instant as each other: the id tiebreak has to decide.
      Echo: { dir: null, updatedAt: new Date("2025-12-01T00:00:00Z") },
      Foxtrot: { dir: null, updatedAt: new Date("2025-12-01T00:00:00Z") },
    };
    for (const [title, { dir: target, updatedAt }] of Object.entries(filing)) {
      const { document } = await createDocument({
        author: { userId: alice, kind: "human" },
        title,
        markdown: `# ${title}\n`,
      });
      createdDocIds.push(document.id);
      await moveDocument(alice, document.id, project.id, target);
      // Set the timestamps directly: createDocument stamps them microseconds
      // apart, which is not a difference anything can assert on.
      await db
        .update(documents)
        .set({ updatedAt })
        .where(eq(documents.id, document.id));
    }

    const tree = await getProjectTree(alice, project.id);
    const rootTitles = tree.rootDocuments.map((d) => d.title);
    expect(rootTitles.slice(0, 2)).toEqual(["Delta", "Bravo"]);

    // Equal updated_at falls back to id, descending, so the order is total and
    // the client's comparator (lib/listing-sort.ts) can reproduce it exactly.
    const tied = tree.rootDocuments.slice(2);
    expect([...tied.map((d) => d.title)].sort()).toEqual(["Echo", "Foxtrot"]);
    expect(tied[0].id > tied[1].id).toBe(true);

    const node = tree.rootDirectories.find((n) => n.directory.id === dir.id);
    expect(node?.documents.map((d) => d.title)).toEqual(["Charlie", "Alpha"]);

    // The listing carries the date it sorts on, for the Modified column.
    expect(node?.documents[0].updatedAt).toEqual(filing.Charlie.updatedAt);
  });

  it("moveDocument files into a directory and refuses foreign projects", async () => {
    const project = await createProject(alice, `Filing ${suffix}`);
    const dir = await createDirectory(alice, project.id, null, "inbox");
    const { document } = await createDocument({
      author: { userId: alice, kind: "human" },
      title: "to file",
      markdown: "# to file\n",
    });
    createdDocIds.push(document.id);

    const { document: moved } = await moveDocument(
      alice,
      document.id,
      project.id,
      dir.id,
    );
    expect(moved.projectId).toBe(project.id);
    expect(moved.directoryId).toBe(dir.id);

    // A directory can't be empty-deleted while a live document is filed in it.
    await expectToolError(deleteDirectory(alice, dir.id), "invalid_input");

    // Bob's project is not a legal destination for alice's document.
    const bobProject = await getOrCreateDefaultProject(bob);
    await expectToolError(
      moveDocument(alice, document.id, bobProject.id, null),
      "not_found",
    );
  });

  it("ownership transfer lands the document in the recipient's Default root", async () => {
    const project = await createProject(alice, `Outbound ${suffix}`);
    const dir = await createDirectory(alice, project.id, null, "drafts");
    const { document } = await createDocument({
      author: { userId: alice, kind: "human" },
      title: "handoff",
      markdown: "# handoff\n",
      projectId: project.id,
      directoryId: dir.id,
    });
    createdDocIds.push(document.id);

    const { document: transferred } = await transferOwnership(
      alice,
      document.id,
      bob,
    );
    const bobDefault = await getOrCreateDefaultProject(bob);
    expect(transferred.ownerId).toBe(bob);
    expect(transferred.projectId).toBe(bobDefault.id);
    expect(transferred.directoryId).toBeNull();
  });

  it("resolveDirectoryPath resolves existing paths without create", async () => {
    const project = await createProject(alice, `Paths ${suffix}`);
    await resolveDirectoryPath(alice, project.id, "a/b", { create: true });
    const found = await resolveDirectoryPath(alice, project.id, "a/b");
    expect(found?.name).toBe("b");
    expect(found?.depth).toBe(2);
    await expectToolError(
      resolveDirectoryPath(alice, project.id, "a/missing"),
      "not_found",
    );
  });
});
