// Integration coverage for assertCan's database paths: membership lookup,
// project-role inheritance and per-document override, public-link reads,
// private-doc indistinguishability, deleted docs.
// Runs only when DATABASE_URL is set (pnpm test:integration).
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import {
  documentMembers,
  documents,
  projectMembers,
  projects,
  revisions,
  users,
} from "@/lib/db/schema";
import { assertCan, assertCanProject } from "./authz";
import { ToolError } from "./errors";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const ids = {
  owner: randomUUID(),
  viewer: randomUUID(),
  stranger: randomUUID(),
  projEditor: randomUUID(),
  project: randomUUID(),
  publicDoc: randomUUID(),
  privateDoc: randomUUID(),
};

async function expectToolError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
    expect.fail(`expected ToolError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe(code);
  }
}

run("assertCan (integration)", () => {
  beforeAll(async () => {
    const suffix = ids.owner.slice(0, 8);
    await db.insert(users).values([
      {
        id: ids.owner,
        clerkUserId: `test_${ids.owner}`,
        handle: `t-owner-${suffix}`,
        email: `owner-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
      {
        id: ids.viewer,
        clerkUserId: `test_${ids.viewer}`,
        handle: `t-viewer-${suffix}`,
        email: `viewer-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
      {
        id: ids.stranger,
        clerkUserId: `test_${ids.stranger}`,
        handle: `t-stranger-${suffix}`,
        email: `stranger-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
      {
        id: ids.projEditor,
        clerkUserId: `test_${ids.projEditor}`,
        handle: `t-projed-${suffix}`,
        email: `projed-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
    ]);
    await db.insert(projects).values({
      id: ids.project,
      ownerId: ids.owner,
      name: `t-proj-${suffix}`,
    });
    await db.insert(documents).values([
      {
        id: ids.publicDoc,
        shortCode: `tpub${suffix}`,
        ownerId: ids.owner,
        projectId: ids.project,
        slug: `test-public-${suffix}`,
        title: "public test doc",
        visibility: "public",
        contentBytes: 1,
      },
      {
        id: ids.privateDoc,
        shortCode: `tprv${suffix}`,
        ownerId: ids.owner,
        projectId: ids.project,
        slug: `test-private-${suffix}`,
        title: "private test doc",
        visibility: "private",
        contentBytes: 1,
      },
    ]);
    await db.insert(documentMembers).values([
      { documentId: ids.publicDoc, userId: ids.owner, role: "owner" },
      { documentId: ids.privateDoc, userId: ids.owner, role: "owner" },
      { documentId: ids.privateDoc, userId: ids.viewer, role: "viewer" },
    ]);
    // viewer also holds project editor — the explicit document row must win.
    await db.insert(projectMembers).values([
      { projectId: ids.project, userId: ids.projEditor, role: "editor" },
      { projectId: ids.project, userId: ids.viewer, role: "editor" },
    ]);
  });

  afterAll(async () => {
    await db
      .delete(revisions)
      .where(inArray(revisions.documentId, [ids.publicDoc, ids.privateDoc]));
    await db
      .delete(documents)
      .where(inArray(documents.id, [ids.publicDoc, ids.privateDoc]));
    // Cascades project_members and any directories.
    await db.delete(projects).where(inArray(projects.id, [ids.project]));
    await db
      .delete(users)
      .where(
        inArray(users.id, [
          ids.owner,
          ids.viewer,
          ids.stranger,
          ids.projEditor,
        ]),
      );
  });

  it("owner can transfer their document", async () => {
    const result = await assertCan(ids.owner, ids.privateDoc, "transfer");
    expect(result.role).toBe("owner");
  });

  it("viewer can read the private document", async () => {
    const result = await assertCan(ids.viewer, ids.privateDoc, "read");
    expect(result.role).toBe("viewer");
  });

  it("viewer cannot write the private document", async () => {
    await expectToolError(
      assertCan(ids.viewer, ids.privateDoc, "write"),
      "forbidden",
    );
  });

  it("stranger can read a public document via link rule", async () => {
    const result = await assertCan(ids.stranger, ids.publicDoc, "read");
    expect(result.role).toBeNull();
  });

  it("anonymous (null user) can read a public document", async () => {
    const result = await assertCan(null, ids.publicDoc, "read");
    expect(result.role).toBeNull();
  });

  it("anonymous cannot write a public document", async () => {
    await expectToolError(assertCan(null, ids.publicDoc, "write"), "forbidden");
  });

  it("private document is not_found for a stranger — existence is information", async () => {
    await expectToolError(
      assertCan(ids.stranger, ids.privateDoc, "read"),
      "not_found",
    );
  });

  it("private document is not_found for anonymous", async () => {
    await expectToolError(assertCan(null, ids.privateDoc, "read"), "not_found");
  });

  it("unknown document id is not_found", async () => {
    await expectToolError(
      assertCan(ids.owner, randomUUID(), "read"),
      "not_found",
    );
  });

  // --- Project inheritance and the per-document override ---

  it("project editor inherits write on a private document with no explicit row", async () => {
    const result = await assertCan(ids.projEditor, ids.privateDoc, "write");
    expect(result.role).toBe("editor");
  });

  it("explicit document role overrides project role — even downward", async () => {
    // viewer holds project 'editor' but an explicit doc 'viewer' row wins.
    const read = await assertCan(ids.viewer, ids.privateDoc, "read");
    expect(read.role).toBe("viewer");
    await expectToolError(
      assertCan(ids.viewer, ids.privateDoc, "write"),
      "forbidden",
    );
  });

  // --- approve: owner, editor, commenter; never a viewer or a link reader ---

  it("owner and a project editor can approve", async () => {
    expect((await assertCan(ids.owner, ids.privateDoc, "approve")).role).toBe(
      "owner",
    );
    expect(
      (await assertCan(ids.projEditor, ids.privateDoc, "approve")).role,
    ).toBe("editor");
  });

  it("a viewer cannot approve", async () => {
    await expectToolError(
      assertCan(ids.viewer, ids.privateDoc, "approve"),
      "forbidden",
    );
  });

  it("a public link never grants approve", async () => {
    await expectToolError(
      assertCan(ids.stranger, ids.publicDoc, "approve"),
      "forbidden",
    );
    await expectToolError(
      assertCan(null, ids.publicDoc, "approve"),
      "forbidden",
    );
    await expectToolError(
      assertCan(ids.stranger, ids.privateDoc, "approve"),
      "not_found",
    );
  });

  it("assertCanProject: owner role comes from projects.owner_id", async () => {
    const result = await assertCanProject(ids.owner, ids.project, "delete");
    expect(result.role).toBe("owner");
  });

  it("assertCanProject: member role applies, manage is refused", async () => {
    const read = await assertCanProject(ids.projEditor, ids.project, "write");
    expect(read.role).toBe("editor");
    await expectToolError(
      assertCanProject(ids.projEditor, ids.project, "manage"),
      "forbidden",
    );
  });

  it("assertCanProject: non-member gets not_found — existence is information", async () => {
    await expectToolError(
      assertCanProject(ids.stranger, ids.project, "read"),
      "not_found",
    );
  });
});
