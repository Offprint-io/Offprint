// The review loop end to end against the dev database (SPEC §9): human
// comments on a quote → agent rewrites the document → anchors follow, drift,
// or orphan honestly → agent reads, replies, resolves. Runs only when
// DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createComment,
  deleteComment,
  editComment,
  listComments,
  reopenComment,
  replyToComment,
  resolveComment,
} from "@/lib/comments";
import { db } from "@/lib/db/client";
import {
  commentAnchors,
  comments,
  documentMembers,
  documents,
  projects,
  revisions,
  usageCounters,
  users,
} from "@/lib/db/schema";
import { createDocument, updateDocument } from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const owner = randomUUID();
const reviewer = randomUUID(); // commenter role
const bystander = randomUUID(); // viewer role
const suffix = owner.slice(0, 8);
const createdDocIds: string[] = [];

const V1 = `# Design note

## Error handling

The client retries on 429 and 5xx with exponential backoff.

Timeouts default to 30 seconds. You can override this per request.

## Legacy API

The v1 endpoints are deprecated but still functional until March.

## Monitoring

Metrics are scraped by Prometheus every fifteen seconds.
`;

// A realistic agent rewrite: rewording, a section deletion, one untouched line.
const V2 = `# Design note

## Errors and retries

Transient failures (429 and any 5xx) are retried automatically using
exponential backoff with jitter.

Timeouts default to 30 seconds. You can override this per request.

## Monitoring

Structured logs are shipped to the aggregator and retained for 30 days.
`;

run("comments and re-anchoring (integration)", () => {
  beforeAll(async () => {
    await db.insert(users).values(
      [
        { id: owner, tag: "owner" },
        { id: reviewer, tag: "reviewer" },
        { id: bystander, tag: "bystander" },
      ].map(({ id, tag }) => ({
        id,
        clerkUserId: `test_${id}`,
        handle: `t-${tag}-${suffix}`,
        email: `${tag}-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      })),
    );
  });

  afterAll(async () => {
    if (createdDocIds.length) {
      await db
        .delete(comments)
        .where(inArray(comments.documentId, createdDocIds));
      await db
        .delete(revisions)
        .where(inArray(revisions.documentId, createdDocIds));
      await db.delete(documents).where(inArray(documents.id, createdDocIds));
    }
    await db
      .delete(usageCounters)
      .where(inArray(usageCounters.ownerId, [owner, reviewer, bystander]));
    // Default projects were auto-created for the test users.
    await db
      .delete(projects)
      .where(inArray(projects.ownerId, [owner, reviewer, bystander]));
    await db
      .delete(users)
      .where(inArray(users.id, [owner, reviewer, bystander]));
  });

  async function freshDocument() {
    const { document: doc } = await createDocument({
      author: { userId: owner, kind: "agent", oauthClientName: "Test Client" },
      title: "Design note",
      markdown: V1,
    });
    createdDocIds.push(doc.id);
    await db.insert(documentMembers).values([
      { documentId: doc.id, userId: reviewer, role: "commenter" },
      { documentId: doc.id, userId: bystander, role: "viewer" },
    ]);
    return doc;
  }

  it("runs the full loop: comment → rewrite → re-anchor → reply → resolve", async () => {
    const doc = await freshDocument();

    // Three comments: one that should re-anchor (fuzzy), one on text that
    // survives verbatim, one on text the rewrite deletes.
    const drifting = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Should we also retry on 408?",
      quote: "retries on 429 and 5xx with exponential backoff",
    });
    const stable = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Make the timeout configurable globally too.",
      quote: "Timeouts default to 30 seconds",
    });
    const doomed = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "When exactly in March?",
      quote: "The v1 endpoints are deprecated but still functional until March",
    });

    // All three anchor exactly at creation.
    const before = await db
      .select()
      .from(commentAnchors)
      .where(
        inArray(commentAnchors.commentId, [drifting.id, stable.id, doomed.id]),
      );
    expect(before).toHaveLength(3);
    expect(before.every((a) => a.status === "anchored")).toBe(true);

    // The agent regenerates the document.
    const { revision } = await updateDocument({
      author: { userId: owner, kind: "agent" },
      documentId: doc.id,
      markdown: V2,
      expectedRevision: 1,
    });
    expect(revision).toBe(2);

    const anchorOf = async (commentId: string) =>
      (await db.query.commentAnchors.findFirst({
        where: eq(commentAnchors.commentId, commentId),
      })) as typeof commentAnchors.$inferSelect;

    // Reworded passage: found again, honestly below full confidence.
    const a1 = await anchorOf(drifting.id);
    expect(a1.currentRevision).toBe(2);
    expect(a1.status).not.toBe("orphaned");
    expect(a1.currentOffset).not.toBeNull();
    expect(
      V2.slice(a1.currentOffset as number).startsWith("retried") ||
        V2.slice(a1.currentOffset as number).includes("backoff"),
    ).toBe(true);

    // Untouched passage: exact re-anchor at confidence 1.
    const a2 = await anchorOf(stable.id);
    expect(a2.status).toBe("anchored");
    expect(a2.confidence).toBe(1);
    expect(a2.currentLength).toBe(a2.quote.length);
    expect(
      V2.slice(
        a2.currentOffset as number,
        (a2.currentOffset as number) + a2.quote.length,
      ),
    ).toBe("Timeouts default to 30 seconds");

    // Deleted passage: orphaned, quote preserved, never dropped.
    const a3 = await anchorOf(doomed.id);
    expect(a3.status).toBe("orphaned");
    expect(a3.currentOffset).toBeNull();
    expect(a3.quote).toContain("v1 endpoints");

    // The agent works the queue: reply, then resolve.
    const reply = await replyToComment({
      author: { userId: owner, kind: "agent", oauthClientName: "Test Client" },
      commentId: drifting.id,
      body: "Added 408 to the retry set in rev 2.",
    });
    expect(reply.parentId).toBe(drifting.id);

    await resolveComment({
      userId: owner,
      kind: "agent",
      commentId: drifting.id,
    });

    const unresolved = await listComments(reviewer, doc.id, {
      unresolvedOnly: true,
    });
    expect(unresolved.map((t) => t.root.id).sort()).toEqual(
      [stable.id, doomed.id].sort(),
    );

    const all = await listComments(reviewer, doc.id);
    const resolvedThread = all.find((t) => t.root.id === drifting.id);
    expect(resolvedThread?.root.resolvedByKind).toBe("agent");
    expect(resolvedThread?.replies).toHaveLength(1);
    expect(resolvedThread?.replies[0].authorKind).toBe("agent");
  });

  it("keeps threads flat: every reply normalizes onto the first comment", async () => {
    const doc = await freshDocument();
    const root = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Top-level note.",
    });
    const r1 = await replyToComment({
      author: { userId: owner, kind: "human" },
      commentId: root.id,
      body: "First reply.",
    });
    // Replying to a reply still lands in the same flat run under the root.
    const r2 = await replyToComment({
      author: { userId: reviewer, kind: "human" },
      commentId: r1.id,
      body: "Reply to the reply.",
    });
    expect(r2.parentId).toBe(root.id);

    // One thread, one chronological run of follow-ups.
    const threads = await listComments(reviewer, doc.id);
    const thread = threads.find((t) => t.root.id === root.id);
    expect(thread?.replies.map((r) => r.id)).toEqual([r1.id, r2.id]);

    // Resolving from any comment in the thread resolves the whole thread.
    const resolved = await resolveComment({
      userId: reviewer,
      kind: "human",
      commentId: r2.id,
    });
    expect(resolved.id).toBe(root.id);
  });

  it("rejects selections that cannot be located in the current revision", async () => {
    const doc = await freshDocument();
    await expect(
      createComment({
        author: { userId: reviewer, kind: "human" },
        documentId: doc.id,
        body: "Anchored to nothing.",
        quote: "completely unrelated words about zebras and volcanoes",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("resolves rendered-text selections across formatting to the source span", async () => {
    // The reader selects from the RENDERED page, where `npm install widget`
    // has no backticks; the stored anchor must be the markdown source span.
    const { document: doc } = await createDocument({
      author: { userId: owner, kind: "agent" },
      title: "Install guide",
      markdown:
        "# Install guide\n\nInstall with `npm install widget` before starting the daemon.\n",
    });
    createdDocIds.push(doc.id);
    await db
      .insert(documentMembers)
      .values([{ documentId: doc.id, userId: reviewer, role: "commenter" }]);

    const comment = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Pin the widget version here.",
      quote: "Install with npm install widget before starting the daemon.",
      positionHint: 0.6,
    });
    const anchor = await db.query.commentAnchors.findFirst({
      where: eq(commentAnchors.commentId, comment.id),
    });
    expect(anchor?.status).toBe("anchored");
    expect(anchor?.quote).toContain("`npm install widget`");
    expect(anchor?.currentLength).toBe(anchor?.quote.length);
  });

  it("enforces the role matrix: viewers cannot comment, commenters cannot resolve others' threads", async () => {
    const doc = await freshDocument();
    await expect(
      createComment({
        author: { userId: bystander, kind: "human" },
        documentId: doc.id,
        body: "I should not be able to say this.",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const ownersThread = await createComment({
      author: { userId: owner, kind: "human" },
      documentId: doc.id,
      body: "Owner's own note.",
    });
    await expect(
      resolveComment({
        userId: reviewer,
        kind: "human",
        commentId: ownersThread.id,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    // But a commenter resolves (and reopens) their own thread.
    const own = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Never mind, answered my own question.",
    });
    const resolved = await resolveComment({
      userId: reviewer,
      kind: "human",
      commentId: own.id,
    });
    expect(resolved.resolvedByKind).toBe("human");
    const reopened = await reopenComment({
      userId: reviewer,
      commentId: own.id,
    });
    expect(reopened.resolvedAt).toBeNull();
  });

  it("metadata-only updates bump anchors without moving them", async () => {
    const doc = await freshDocument();
    const c = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Pin me.",
      quote: "Timeouts default to 30 seconds",
    });
    await updateDocument({
      author: { userId: owner, kind: "human" },
      documentId: doc.id,
      title: "Design note, renamed",
      expectedRevision: 1,
    });
    const anchor = await db.query.commentAnchors.findFirst({
      where: eq(commentAnchors.commentId, c.id),
    });
    expect(anchor?.currentRevision).toBe(2);
    expect(anchor?.status).toBe("anchored");
    expect(anchor?.confidence).toBe(1);
  });

  it("lets only the author edit, and marks the edit", async () => {
    const doc = await freshDocument();
    const c = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Original wording.",
    });
    const updated = await editComment({
      userId: reviewer,
      commentId: c.id,
      body: "Corrected wording.",
    });
    expect(updated.body).toBe("Corrected wording.");
    expect(updated.editedAt).not.toBeNull();

    await expect(
      editComment({ userId: owner, commentId: c.id, body: "Hijacked." }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("deletes own comments; roots with replies are refused, empty roots take their anchor", async () => {
    const doc = await freshDocument();
    const root = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId: doc.id,
      body: "Anchored note.",
      quote: "Timeouts default to 30 seconds",
    });
    const reply = await replyToComment({
      author: { userId: owner, kind: "human" },
      commentId: root.id,
      body: "A follow-up.",
    });

    // Others' comments are untouchable.
    await expect(
      deleteComment({ userId: reviewer, commentId: reply.id }),
    ).rejects.toMatchObject({ code: "forbidden" });

    // A root with replies never cascades away other people's words.
    await expect(
      deleteComment({ userId: reviewer, commentId: root.id }),
    ).rejects.toMatchObject({ code: "invalid_input" });

    // Author deletes the reply, then the now-childless root — anchor and all.
    await deleteComment({ userId: owner, commentId: reply.id });
    const result = await deleteComment({
      userId: reviewer,
      commentId: root.id,
    });
    expect(result.wasRoot).toBe(true);
    expect(
      await db.query.comments.findFirst({ where: eq(comments.id, root.id) }),
    ).toBeUndefined();
    expect(
      await db.query.commentAnchors.findFirst({
        where: eq(commentAnchors.commentId, root.id),
      }),
    ).toBeUndefined();
  });

  it("ToolError shape: unknown comment ids are not_found with instructions", async () => {
    await expect(
      resolveComment({
        userId: owner,
        kind: "human",
        commentId: randomUUID(),
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ToolError &&
        err.code === "not_found" &&
        err.message.includes("list_comments"),
    );
  });
});
