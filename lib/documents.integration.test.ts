// Lifecycle coverage for the document CRUD core against the dev database.
// Runs only when DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import {
  documentMembers,
  documents,
  documentUrlHistory,
  projects,
  revisions,
  usageCounters,
  users,
} from "@/lib/db/schema";
import {
  createDocument,
  getDocumentContent,
  listDocumentsFor,
  resolveByHandleAndSlug,
  softDeleteDocument,
  transferOwnership,
  updateDocument,
} from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const alice = randomUUID();
const bob = randomUUID();
const suffix = alice.slice(0, 8);
const createdDocIds: string[] = [];

run("document CRUD (integration)", () => {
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
    // Default projects were auto-created for the test users.
    await db.delete(projects).where(inArray(projects.ownerId, [alice, bob]));
    await db.delete(users).where(inArray(users.id, [alice, bob]));
  });

  it("creates a document with owner membership, revision 1, and quota count", async () => {
    const { document: doc, revision } = await createDocument({
      author: { userId: alice, kind: "agent", oauthClientName: "Test Client" },
      title: "My Test Document",
      markdown: "# Hello\n\nworld",
    });
    createdDocIds.push(doc.id);

    expect(revision).toBe(1);
    expect(doc.slug).toMatch(/^my-test-document-[0-9A-Za-z]{6}$/);
  });

  // SPEC §1: "public" means unlisted, which only holds if URLs are unguessable.
  // Handles are enumerable, so a caller-supplied slug must NOT be honoured verbatim
  // or /@handle/roadmap becomes trivially discoverable. Guards a security property,
  // not a preference — do not relax to make a vanity-slug feature easier.
  it("suffixes caller-supplied slugs instead of using them verbatim", async () => {
    const { document: doc } = await createDocument({
      author: { userId: alice, kind: "agent" },
      title: "Unrelated Title",
      markdown: "# Hi",
      slug: "roadmap",
    });
    createdDocIds.push(doc.id);

    expect(doc.slug).not.toBe("roadmap");
    expect(doc.slug).toMatch(/^roadmap-[0-9A-Za-z]{6}$/);

    // Two documents asking for the same stem must not collide or share a URL.
    const { document: second } = await createDocument({
      author: { userId: alice, kind: "agent" },
      title: "Also Unrelated",
      markdown: "# Hi again",
      slug: "roadmap",
    });
    createdDocIds.push(second.id);

    expect(second.slug).toMatch(/^roadmap-[0-9A-Za-z]{6}$/);
    expect(second.slug).not.toBe(doc.slug);

    const member = await db.query.documentMembers.findFirst({
      where: and(
        eq(documentMembers.documentId, doc.id),
        eq(documentMembers.userId, alice),
      ),
    });
    expect(member?.role).toBe("owner");

    const counter = await db.query.usageCounters.findFirst({
      where: and(
        eq(usageCounters.ownerId, alice),
        eq(usageCounters.bucket, "create"),
      ),
    });
    expect(counter?.count).toBeGreaterThanOrEqual(1);
  });

  it("dedups identical content without writing a revision", async () => {
    const { document: doc } = await createDocument({
      author: { userId: alice, kind: "agent" },
      title: "Dedup Test",
      markdown: "same content",
    });
    createdDocIds.push(doc.id);

    const result = await updateDocument({
      author: { userId: alice, kind: "agent" },
      documentId: doc.id,
      markdown: "same content",
    });
    expect(result.deduped).toBe(true);
    expect(result.revision).toBe(1);
  });

  it("writes revision 2 with provenance on real change", async () => {
    const { document: doc } = await createDocument({
      author: { userId: alice, kind: "agent" },
      title: "Update Test",
      markdown: "v1",
    });
    createdDocIds.push(doc.id);

    const result = await updateDocument({
      author: {
        userId: alice,
        kind: "agent",
        agentSessionId: "sess-123",
        oauthClientName: "Test Client",
      },
      documentId: doc.id,
      markdown: "v2 content",
      expectedRevision: 1,
      changeNote: "second draft",
    });
    expect(result.revision).toBe(2);
    expect(result.deduped).toBe(false);

    const rev = await db.query.revisions.findFirst({
      where: and(eq(revisions.documentId, doc.id), eq(revisions.revision, 2)),
    });
    expect(rev?.authorKind).toBe("agent");
    expect(rev?.agentSessionId).toBe("sess-123");
    expect(rev?.changeNote).toBe("second draft");

    const read = await getDocumentContent(alice, doc.id);
    expect(read.content).toBe("v2 content");
    expect(read.document.headRevision).toBe(2);
  });

  it("rejects a stale expected_revision with a conflict error", async () => {
    const { document: doc } = await createDocument({
      author: { userId: alice, kind: "agent" },
      title: "Conflict Test",
      markdown: "v1",
    });
    createdDocIds.push(doc.id);
    await updateDocument({
      author: { userId: alice, kind: "human" },
      documentId: doc.id,
      markdown: "v2",
    });

    try {
      await updateDocument({
        author: { userId: alice, kind: "agent" },
        documentId: doc.id,
        markdown: "v3 from stale base",
        expectedRevision: 1,
      });
      expect.fail("expected revision_conflict");
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
      const toolErr = err as ToolError;
      expect(toolErr.code).toBe("revision_conflict");
      expect(toolErr.extra.current_revision).toBe(2);
      expect(toolErr.extra.changed_by_kind).toBe("human");
    }
  });

  it("lists documents reachable through membership with roles", async () => {
    const { rows } = await listDocumentsFor(alice, { limit: 50 });
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.every((r) => r.role === "owner")).toBe(true);
    expect(rows[0].ownerHandle).toBe(`t-alice-${suffix}`);
  });

  it("transfers ownership: membership swap, owner_id, url history", async () => {
    const { document: doc } = await createDocument({
      author: { userId: alice, kind: "human" },
      title: "Transfer Test",
      markdown: "transferable",
    });
    createdDocIds.push(doc.id);

    const { document: transferred } = await transferOwnership(
      alice,
      doc.id,
      bob,
    );
    expect(transferred.ownerId).toBe(bob);

    const members = await db.query.documentMembers.findMany({
      where: eq(documentMembers.documentId, doc.id),
    });
    const roleOf = (id: string) => members.find((m) => m.userId === id)?.role;
    expect(roleOf(bob)).toBe("owner");
    expect(roleOf(alice)).toBe("editor");

    const history = await db.query.documentUrlHistory.findFirst({
      where: eq(documentUrlHistory.documentId, doc.id),
    });
    expect(history?.oldHandle).toBe(`t-alice-${suffix}`);

    const resolved = await resolveByHandleAndSlug(
      `t-alice-${suffix}`,
      doc.slug,
    );
    expect(resolved.document).toBeNull();
    expect(resolved.redirect?.url).toBe(`/@t-bob-${suffix}/${doc.slug}`);
  });

  it("soft delete hides the document from reads and lists", async () => {
    const { document: doc } = await createDocument({
      author: { userId: alice, kind: "human" },
      title: "Delete Test",
      markdown: "doomed",
    });
    createdDocIds.push(doc.id);

    await softDeleteDocument(alice, doc.id);

    try {
      await getDocumentContent(alice, doc.id);
      expect.fail("expected not_found");
    } catch (err) {
      expect((err as ToolError).code).toBe("not_found");
    }
    const { rows } = await listDocumentsFor(alice, { limit: 50 });
    expect(rows.find((r) => r.document.id === doc.id)).toBeUndefined();
  });
});
