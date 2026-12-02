import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import { after as runAfterResponse } from "next/server";
import type { AgentIdentity } from "@/lib/agent-identity";
import { trackServer } from "@/lib/analytics";
import {
  anchorLexical,
  anchorQuote,
  CONTEXT,
  headingAt,
} from "@/lib/anchoring/anchor";
import { contentStore } from "@/lib/content/store";
import { db } from "@/lib/db/client";
import {
  commentAnchors,
  comments,
  documents,
  revisions,
  users,
} from "@/lib/db/schema";
import { sendCommentEmail } from "@/lib/email";
import { getEntitlements } from "@/lib/entitlements";
import { assertCan, assertCanProject } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import { assertUnderQuota, quotaIncrementQuery } from "@/lib/quota";
import { SITE_URL } from "@/lib/site";
import { emitWebhookEvent, webhookOrigin } from "@/lib/webhooks";

// Who is commenting — same provenance discipline as revisions (SPEC §3.4).
export type CommentAuthor = AgentIdentity & {
  userId: string;
  kind: "agent" | "human";
  oauthClientName?: string | null;
};

const MAX_BODY_CHARS = 10_000;
const MAX_QUOTE_CHARS = 2_000;
// Re-anchoring runs synchronously on the write path; a full fuzzy scan can
// cost ~1s per unresolved anchor on very large documents, so the pass is
// budgeted. Anchors left over keep their previous state and self-heal on the
// next write (matching always restarts from the immutable original quote).
const REANCHOR_BUDGET_MS = 15_000;

export type Comment = typeof comments.$inferSelect;
export type CommentAnchor = typeof commentAnchors.$inferSelect;

function assertBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) {
    throw new ToolError("invalid_input", "The comment body is empty.");
  }
  if (trimmed.length > MAX_BODY_CHARS) {
    throw new ToolError(
      "invalid_input",
      `Comment bodies are limited to ${MAX_BODY_CHARS} characters; this one is ${trimmed.length}. Shorten it or split it into multiple comments.`,
    );
  }
  return trimmed;
}

async function headContent(doc: typeof documents.$inferSelect) {
  const head = await db.query.revisions.findFirst({
    where: and(
      eq(revisions.documentId, doc.id),
      eq(revisions.revision, doc.headRevision),
    ),
  });
  if (!head) throw new Error(`document ${doc.id} has no head revision row`);
  return contentStore.get(
    head.contentInline !== null
      ? { contentInline: head.contentInline, storageKey: null }
      : { contentInline: null, storageKey: head.storageKey as string },
  );
}

// ---------------------------------------------------------------------------
// Create — humans enter the review loop here.
// ---------------------------------------------------------------------------

export async function createComment(input: {
  author: CommentAuthor;
  documentId: string;
  body: string;
  // The reader's selection from the CURRENT revision — RENDERED text, which
  // for plain prose equals the markdown source and otherwise (bold markers,
  // code ticks, link syntax) is resolved to the source span by the anchoring
  // engine itself. Omitted → a document-level comment with no anchor.
  quote?: string;
  // Where the selection sits in the document, as a 0–1 fraction. Disambiguates
  // duplicate passages; without it the first occurrence wins.
  positionHint?: number;
}) {
  const { author, documentId } = input;
  const { document: doc } = await assertCan(
    author.userId,
    documentId,
    "comment",
  );
  const body = assertBody(input.body);
  await assertUnderQuota(
    doc.ownerId,
    "comment",
    await getEntitlements(doc.ownerId),
  );

  const commentId = randomUUID();
  const quote = input.quote?.trim() ? input.quote.trim() : undefined;
  let anchorValues: typeof commentAnchors.$inferInsert | null = null;
  if (quote !== undefined) {
    if (quote.length > MAX_QUOTE_CHARS) {
      throw new ToolError(
        "invalid_input",
        `Quotes are limited to ${MAX_QUOTE_CHARS} characters. Select a shorter passage — the comment body can carry the rest of the context.`,
      );
    }
    const content = await headContent(doc);
    // Reuse the re-anchoring tiers to locate the selection in source space:
    // tier 1/2 is an exact search with nearest-offset disambiguation, tier 3
    // bridges rendered-vs-source formatting differences.
    const located = anchorLexical(
      { quote, prefix: "", suffix: "" },
      content,
      Math.min(1, Math.max(0, input.positionHint ?? 0.5)),
      null,
    );
    if (
      located.status === "orphaned" ||
      located.start === null ||
      located.end === null
    ) {
      throw new ToolError(
        "invalid_input",
        "The selected passage could not be located in the document's current revision. Select a shorter or simpler passage, or omit the quote for a document-level comment.",
      );
    }
    // Store the SOURCE span the selection resolved to — trimmed, so the
    // stored quote is exactly what future re-anchoring runs will search for.
    let start = located.start;
    let end = located.end;
    while (start < end && /\s/.test(content[start])) start++;
    while (end > start && /\s/.test(content[end - 1])) end--;
    anchorValues = {
      commentId,
      createdRevision: doc.headRevision,
      quote: content.slice(start, end),
      prefix: content.slice(Math.max(0, start - CONTEXT), start),
      suffix: content.slice(end, end + CONTEXT),
      approxOffset: start,
      currentRevision: doc.headRevision,
      currentOffset: start,
      currentLength: end - start,
      status: "anchored",
      confidence: located.confidence,
    };
  }

  const commentInsert = db.insert(comments).values({
    id: commentId,
    documentId,
    authorUserId: author.userId,
    body,
    authorKind: author.kind,
    oauthClientName: author.oauthClientName ?? null,
    agentId: author.agentId ?? null,
    agentHandle: author.agentHandle ?? null,
  });
  if (anchorValues) {
    await db.batch([
      commentInsert,
      db.insert(commentAnchors).values(anchorValues),
      quotaIncrementQuery(doc.ownerId, "comment"),
    ]);
  } else {
    await db.batch([
      commentInsert,
      quotaIncrementQuery(doc.ownerId, "comment"),
    ]);
  }

  const comment = await db.query.comments.findFirst({
    where: eq(comments.id, commentId),
  });
  if (!comment) throw new Error("comment vanished after insert");
  notifyInBackground(doc, comment, author.userId);
  emitCommentEvent(doc, comment.id, "comment.created");
  trackServer("comment_created", {
    author_kind: author.kind,
    anchored: anchorValues !== null,
  });
  // The anchor as stored, so a caller can show where the passage landed.
  const anchor: CommentAnchor | null = anchorValues
    ? ({ ...anchorValues } as CommentAnchor)
    : null;
  return Object.assign(comment, { anchor });
}

// ---------------------------------------------------------------------------
// Reply — threads are FLAT (decided 2026-09-02, replacing a brief nested
// model): every reply normalizes onto the thread root, so a thread is one
// first comment plus a single chronological run of follow-ups. The anchor
// belongs to the root alone.
// ---------------------------------------------------------------------------

export async function replyToComment(input: {
  author: CommentAuthor;
  commentId: string;
  body: string;
}) {
  const { author } = input;
  const parent = await db.query.comments.findFirst({
    where: eq(comments.id, input.commentId),
  });
  if (!parent) {
    throw new ToolError(
      "not_found",
      "No comment has that id. Call list_comments to see this document's comments.",
    );
  }
  const { document: doc } = await assertCan(
    author.userId,
    parent.documentId,
    "comment",
  );
  const body = assertBody(input.body);
  await assertUnderQuota(
    doc.ownerId,
    "comment",
    await getEntitlements(doc.ownerId),
  );

  const replyId = randomUUID();
  await db.batch([
    db.insert(comments).values({
      id: replyId,
      documentId: parent.documentId,
      authorUserId: author.userId,
      parentId: parent.parentId ?? parent.id,
      body,
      authorKind: author.kind,
      oauthClientName: author.oauthClientName ?? null,
      agentId: author.agentId ?? null,
      agentHandle: author.agentHandle ?? null,
    }),
    quotaIncrementQuery(doc.ownerId, "comment"),
  ]);

  const reply = await db.query.comments.findFirst({
    where: eq(comments.id, replyId),
  });
  if (!reply) throw new Error("reply vanished after insert");
  notifyInBackground(doc, reply, author.userId);
  emitCommentEvent(doc, reply.id, "comment.replied");
  trackServer("comment_replied", { author_kind: author.kind });
  return reply;
}

// ---------------------------------------------------------------------------
// Edit / delete — the author's own comments only. Edits are marked, never
// silent; deletes never take other people's replies with them.
// ---------------------------------------------------------------------------

async function loadOwnComment(userId: string, commentId: string) {
  const comment = await db.query.comments.findFirst({
    where: eq(comments.id, commentId),
  });
  if (!comment) {
    throw new ToolError(
      "not_found",
      "No comment has that id. Call list_comments to see this document's comments.",
    );
  }
  if (comment.authorUserId !== userId) {
    throw new ToolError(
      "forbidden",
      "Only the comment's author can edit or delete it.",
    );
  }
  await assertCan(userId, comment.documentId, "comment");
  return comment;
}

export async function editComment(input: {
  userId: string;
  commentId: string;
  body: string;
}) {
  const comment = await loadOwnComment(input.userId, input.commentId);
  const body = assertBody(input.body);
  const [updated] = await db
    .update(comments)
    .set({ body, editedAt: new Date() })
    .where(eq(comments.id, comment.id))
    .returning();
  return updated;
}

export async function deleteComment(input: {
  userId: string;
  commentId: string;
}) {
  const comment = await loadOwnComment(input.userId, input.commentId);
  const child = await db.query.comments.findFirst({
    where: eq(comments.parentId, comment.id),
  });
  if (child) {
    throw new ToolError(
      "invalid_input",
      "This comment has replies, and deleting it would take them along. Resolve the thread instead, or delete the replies first.",
    );
  }
  // The root's anchor row cascades with it; the highlight disappears.
  await db.delete(comments).where(eq(comments.id, comment.id));
  return { deleted: true as const, wasRoot: comment.parentId === null };
}

// ---------------------------------------------------------------------------
// Resolve / reopen — thread-level, on the root. Editors and up, or the
// thread's own author.
// ---------------------------------------------------------------------------

async function loadThreadRoot(commentId: string): Promise<Comment> {
  const start = await db.query.comments.findFirst({
    where: eq(comments.id, commentId),
  });
  if (!start) {
    throw new ToolError(
      "not_found",
      "No comment has that id. Call list_comments to see this document's comments.",
    );
  }
  // New replies point straight at the root, but rows written during the
  // brief nested era may be deeper — walk up; the cap guards a data cycle.
  let current: Comment = start;
  for (let hops = 0; current.parentId; hops++) {
    if (hops > 100) {
      throw new Error(`comment ${commentId} has a parent cycle`);
    }
    const parent = await db.query.comments.findFirst({
      where: eq(comments.id, current.parentId),
    });
    if (!parent) {
      throw new Error(`comment ${current.id} has a dangling parent`);
    }
    current = parent;
  }
  return current;
}

async function assertCanResolve(userId: string, root: Comment) {
  if (root.authorUserId === userId) {
    await assertCan(userId, root.documentId, "comment");
    return;
  }
  try {
    await assertCan(userId, root.documentId, "write");
  } catch (err) {
    if (err instanceof ToolError && err.code === "forbidden") {
      throw new ToolError(
        "forbidden",
        "Resolving a comment requires the editor or owner role on the document, or being the comment's author.",
      );
    }
    throw err;
  }
}

export async function resolveComment(
  input: AgentIdentity & {
    userId: string;
    kind: "agent" | "human";
    commentId: string;
  },
) {
  const root = await loadThreadRoot(input.commentId);
  await assertCanResolve(input.userId, root);
  if (root.resolvedAt) return root;

  const [updated] = await db
    .update(comments)
    .set({
      // The database clock, like created_at: the feedback feed orders and
      // pages resolutions against comment times, so both need one clock.
      resolvedAt: sql`now()`,
      resolvedByKind: input.kind,
      resolvedBy: input.userId,
      resolvedByAgentId: input.agentId ?? null,
      resolvedByAgentHandle: input.agentHandle ?? null,
    })
    .where(eq(comments.id, root.id))
    .returning();
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, root.documentId),
    columns: { ownerId: true, projectId: true },
  });
  if (doc) emitCommentEvent(doc, root.id, "comment.resolved");
  trackServer("comment_resolved", { resolved_by_kind: input.kind });
  return updated;
}

export async function reopenComment(input: {
  userId: string;
  commentId: string;
}) {
  const root = await loadThreadRoot(input.commentId);
  await assertCanResolve(input.userId, root);
  if (!root.resolvedAt) return root;

  const [updated] = await db
    .update(comments)
    .set({
      resolvedAt: null,
      resolvedByKind: null,
      resolvedBy: null,
      resolvedByAgentId: null,
      resolvedByAgentHandle: null,
    })
    .where(eq(comments.id, root.id))
    .returning();
  return updated;
}

// ---------------------------------------------------------------------------
// List — thread roots with anchors and flat replies, oldest first.
// ---------------------------------------------------------------------------

export type CommentAuthorInfo = {
  authorHandle: string | null;
  authorDisplayName: string | null;
};

export type CommentThread = {
  root: Comment & CommentAuthorInfo;
  anchor: CommentAnchor | null;
  replies: Array<Comment & CommentAuthorInfo>;
};

export async function listComments(
  userId: string | null,
  documentId: string,
  opts: { unresolvedOnly?: boolean; authorized?: boolean } = {},
): Promise<CommentThread[]> {
  // authorized: the caller already ran assertCan(…, "read") for this
  // viewer and document, so repeating it would only cost round trips.
  if (!opts.authorized) await assertCan(userId, documentId, "read");
  const rows = await db
    .select({
      comment: comments,
      authorHandle: users.handle,
      authorDisplayName: users.displayName,
    })
    .from(comments)
    .leftJoin(users, eq(comments.authorUserId, users.id))
    .where(eq(comments.documentId, documentId))
    .orderBy(asc(comments.createdAt), asc(comments.id));

  const rootIds = rows
    .filter((r) => r.comment.parentId === null)
    .map((r) => r.comment.id);
  const anchors = rootIds.length
    ? await db
        .select()
        .from(commentAnchors)
        .where(inArray(commentAnchors.commentId, rootIds))
    : [];
  const anchorByComment = new Map(anchors.map((a) => [a.commentId, a]));

  // New replies point straight at their root; rows from the brief nested era
  // may chain deeper. Rows arrive oldest-first, so a parent is always mapped
  // before its children — one pass resolves every reply to its thread.
  const threads = new Map<string, CommentThread>();
  const rootOf = new Map<string, string>();
  for (const { comment, authorHandle, authorDisplayName } of rows) {
    if (comment.parentId === null) {
      rootOf.set(comment.id, comment.id);
      threads.set(comment.id, {
        root: { ...comment, authorHandle, authorDisplayName },
        anchor: anchorByComment.get(comment.id) ?? null,
        replies: [],
      });
    } else {
      const rootId = rootOf.get(comment.parentId);
      if (!rootId) continue; // dangling parent — skip rather than crash
      rootOf.set(comment.id, rootId);
      threads
        .get(rootId)
        ?.replies.push({ ...comment, authorHandle, authorDisplayName });
    }
  }

  const out = [...threads.values()];
  return opts.unresolvedOnly
    ? out.filter((t) => t.root.resolvedAt === null)
    : out;
}

// ---------------------------------------------------------------------------
// Feedback since — the review loop as a feed of events (new comments,
// replies, resolutions) after a cursor, for one document or a whole project,
// so an agent can poll "what changed since I last looked" in one call.
// ---------------------------------------------------------------------------

export type FeedbackEventType =
  | "comment.created"
  | "comment.replied"
  | "comment.resolved";

export type FeedbackEvent = {
  type: FeedbackEventType;
  // ISO 8601, UTC, microsecond precision: exactly the stored timestamp, so
  // passing the last one back as `since` neither repeats nor skips events.
  at: string;
  commentId: string;
  threadId: string;
  documentId: string;
  documentTitle: string;
  documentSlug: string;
  ownerHandle: string;
  actorHandle: string | null;
  actorKind: string | null;
  // The actor's self-reported agent identity (unverified); null for people
  // and for agents that gave none.
  actorAgentId: string | null;
  actorAgentHandle: string | null;
  // The comment or reply text; null for a resolution.
  body: string | null;
  // The thread's anchor, for context on every event in it.
  quote: string | null;
  anchorStatus: string | null;
};

const ISO_MICROS = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

function isoMicros(column: AnyPgColumn) {
  return sql<string>`to_char(${column} at time zone 'UTC', ${ISO_MICROS})`;
}

export async function listFeedback(
  userId: string,
  scope: { documentId: string } | { projectId: string },
  opts: { since?: string; unresolvedOnly?: boolean; limit: number },
): Promise<{ events: FeedbackEvent[]; hasMore: boolean }> {
  // Authorization stays in authz.ts: a document is checked with assertCan;
  // a project first needs project access, then every document that has
  // events is checked with assertCan below before anything of it is returned.
  let scopeWhere: SQL;
  if ("documentId" in scope) {
    await assertCan(userId, scope.documentId, "read");
    scopeWhere = eq(comments.documentId, scope.documentId);
  } else {
    await assertCanProject(userId, scope.projectId, "read");
    scopeWhere = eq(documents.projectId, scope.projectId);
  }

  // Compared as text cast in SQL so the cursor keeps its microseconds (a JS
  // Date would round them away and repeat events at the boundary).
  const after = (column: AnyPgColumn) =>
    opts.since ? sql`${column} > ${opts.since}::timestamptz` : undefined;
  const take = opts.limit + 1;

  const root = alias(comments, "root");
  const actor = alias(users, "actor");
  const owner = alias(users, "owner");
  const documentFields = {
    documentId: documents.id,
    documentTitle: documents.title,
    documentSlug: documents.slug,
    ownerHandle: owner.handle,
  };

  // New comments and replies. Threads are flat, so a reply's root is its
  // parent; a row from the brief nested era resolves to its direct parent,
  // which only affects which thread id it reports.
  const written = db
    .select({
      at: isoMicros(comments.createdAt),
      commentId: comments.id,
      parentId: comments.parentId,
      threadId: root.id,
      ...documentFields,
      actorHandle: actor.handle,
      actorKind: comments.authorKind,
      actorAgentId: comments.agentId,
      actorAgentHandle: comments.agentHandle,
      body: comments.body,
      quote: commentAnchors.quote,
      anchorStatus: commentAnchors.status,
    })
    .from(comments)
    .innerJoin(documents, eq(comments.documentId, documents.id))
    .innerJoin(owner, eq(documents.ownerId, owner.id))
    .innerJoin(
      root,
      eq(root.id, sql`coalesce(${comments.parentId}, ${comments.id})`),
    )
    .leftJoin(actor, eq(comments.authorUserId, actor.id))
    .leftJoin(commentAnchors, eq(commentAnchors.commentId, root.id))
    .where(
      and(
        scopeWhere,
        isNull(documents.deletedAt),
        after(comments.createdAt),
        opts.unresolvedOnly ? isNull(root.resolvedAt) : undefined,
      ),
    )
    .orderBy(asc(comments.createdAt), asc(comments.id))
    .limit(take);

  // Resolutions, from the thread root's current state: a thread reopened
  // since is no longer resolved, so its resolution is not reported.
  const resolved = opts.unresolvedOnly
    ? Promise.resolve([])
    : db
        .select({
          at: isoMicros(comments.resolvedAt),
          commentId: comments.id,
          ...documentFields,
          actorHandle: actor.handle,
          actorKind: comments.resolvedByKind,
          actorAgentId: comments.resolvedByAgentId,
          actorAgentHandle: comments.resolvedByAgentHandle,
          quote: commentAnchors.quote,
          anchorStatus: commentAnchors.status,
        })
        .from(comments)
        .innerJoin(documents, eq(comments.documentId, documents.id))
        .innerJoin(owner, eq(documents.ownerId, owner.id))
        .leftJoin(actor, eq(comments.resolvedBy, actor.id))
        .leftJoin(commentAnchors, eq(commentAnchors.commentId, comments.id))
        .where(
          and(
            scopeWhere,
            isNull(documents.deletedAt),
            isNull(comments.parentId),
            isNotNull(comments.resolvedAt),
            after(comments.resolvedAt),
          ),
        )
        .orderBy(asc(comments.resolvedAt), asc(comments.id))
        .limit(take);

  const [writtenRows, resolvedRows] = await Promise.all([written, resolved]);
  const merged: FeedbackEvent[] = [
    ...writtenRows.map(({ parentId, ...r }) => ({
      ...r,
      type: (parentId
        ? "comment.replied"
        : "comment.created") as FeedbackEventType,
    })),
    ...resolvedRows.map((r) => ({
      ...r,
      type: "comment.resolved" as const,
      threadId: r.commentId,
      body: null,
    })),
  ];
  // Fixed-width UTC strings sort chronologically as text.
  merged.sort((a, b) =>
    a.at === b.at
      ? a.commentId.localeCompare(b.commentId)
      : a.at < b.at
        ? -1
        : 1,
  );
  const page = merged.slice(0, opts.limit);

  if ("documentId" in scope) {
    return { events: page, hasMore: merged.length > opts.limit };
  }
  const docIds = [...new Set(page.map((e) => e.documentId))];
  const readable = new Set<string>();
  await Promise.all(
    docIds.map(async (id) => {
      try {
        await assertCan(userId, id, "read");
        readable.add(id);
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
      }
    }),
  );
  return {
    events: page.filter((e) => readable.has(e.documentId)),
    hasMore: merged.length > opts.limit,
  };
}

// One event, as a webhook delivers it: the same fields get_feedback returns
// for it, so an agent handles a pushed event and a polled one alike.
export async function feedbackEventFor(
  commentId: string,
  type: FeedbackEventType,
): Promise<FeedbackEvent | null> {
  const root = alias(comments, "root");
  const actor = alias(users, "actor");
  const owner = alias(users, "owner");
  const resolution = type === "comment.resolved";
  const [row] = await db
    .select({
      at: resolution
        ? isoMicros(comments.resolvedAt)
        : isoMicros(comments.createdAt),
      commentId: comments.id,
      threadId: root.id,
      documentId: documents.id,
      documentTitle: documents.title,
      documentSlug: documents.slug,
      ownerHandle: owner.handle,
      actorHandle: actor.handle,
      actorKind: resolution ? comments.resolvedByKind : comments.authorKind,
      actorAgentId: resolution ? comments.resolvedByAgentId : comments.agentId,
      actorAgentHandle: resolution
        ? comments.resolvedByAgentHandle
        : comments.agentHandle,
      body: comments.body,
      quote: commentAnchors.quote,
      anchorStatus: commentAnchors.status,
    })
    .from(comments)
    .innerJoin(documents, eq(comments.documentId, documents.id))
    .innerJoin(owner, eq(documents.ownerId, owner.id))
    .innerJoin(
      root,
      eq(root.id, sql`coalesce(${comments.parentId}, ${comments.id})`),
    )
    .leftJoin(
      actor,
      eq(resolution ? comments.resolvedBy : comments.authorUserId, actor.id),
    )
    .leftJoin(commentAnchors, eq(commentAnchors.commentId, root.id))
    .where(eq(comments.id, commentId))
    .limit(1);
  if (!row || row.at === null) return null;
  return { ...row, type, body: resolution ? null : row.body };
}

function emitCommentEvent(
  doc: { ownerId: string; projectId: string },
  commentId: string,
  type: FeedbackEventType,
) {
  emitWebhookEvent({
    ownerId: doc.ownerId,
    projectId: doc.projectId,
    type,
    payload: async () => {
      const e = await feedbackEventFor(commentId, type);
      if (!e) return null;
      return {
        at: e.at,
        comment_id: e.commentId,
        thread_id: e.threadId,
        document_id: e.documentId,
        document_title: e.documentTitle,
        url: `${webhookOrigin()}/@${e.ownerHandle}/${e.documentSlug}`,
        author: e.actorHandle ? `@${e.actorHandle}` : null,
        author_kind: e.actorKind,
        agent_id: e.actorAgentId,
        agent_handle: e.actorAgentHandle,
        body: e.body,
        quote: e.quote,
        anchor_status: e.anchorStatus,
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Re-anchoring — runs synchronously on every revision write (SPEC §9). The
// caller must never let this fail the write; a skipped pass self-heals.
// ---------------------------------------------------------------------------

export async function reanchorComments(input: {
  documentId: string;
  oldContent: string;
  newContent: string;
  newRevision: number;
}) {
  const { documentId, oldContent, newContent, newRevision } = input;
  const anchors = await db
    .select({ anchor: commentAnchors })
    .from(commentAnchors)
    .innerJoin(comments, eq(commentAnchors.commentId, comments.id))
    .where(and(eq(comments.documentId, documentId), isNull(comments.parentId)));

  const contentChanged = oldContent !== newContent;
  const started = Date.now();
  for (const { anchor } of anchors) {
    if (anchor.currentRevision >= newRevision) continue;
    if (!contentChanged) {
      // Metadata-only revision: positions are untouched by definition.
      await db
        .update(commentAnchors)
        .set({ currentRevision: newRevision })
        .where(eq(commentAnchors.commentId, anchor.commentId));
      continue;
    }
    if (Date.now() - started > REANCHOR_BUDGET_MS) return;

    // The previous position seeds the tier-2 disambiguator and the heading
    // window; an already-orphaned anchor has neither and searches globally.
    const hintOffset = anchor.currentOffset;
    const relHint =
      hintOffset === null ? 0.5 : hintOffset / Math.max(1, oldContent.length);
    const heading =
      hintOffset === null ? null : headingAt(oldContent, hintOffset);

    const result = await anchorQuote(
      { quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix },
      newContent,
      relHint,
      heading,
    );
    await db
      .update(commentAnchors)
      .set({
        currentRevision: newRevision,
        currentOffset: result.start,
        currentLength:
          result.start !== null && result.end !== null
            ? result.end - result.start
            : null,
        status: result.status,
        confidence: result.confidence,
      })
      .where(eq(commentAnchors.commentId, anchor.commentId));
  }
}

// ---------------------------------------------------------------------------
// Notification — best-effort, never blocks or fails the comment write.
// ---------------------------------------------------------------------------

// Who hears about a new comment or reply: the document's owner, and — for a
// reply — everyone present on the thread (its first commenter and anyone who
// already replied). The writer is never mailed about their own words; each
// person gets one email however many ways they qualify; deleted and
// suspended accounts get none.
async function notifyThread(
  doc: typeof documents.$inferSelect,
  comment: Comment,
  actorId: string,
) {
  const threadId = comment.parentId;
  const participantIds = new Set<string>();
  if (threadId) {
    const rows = await db
      .select({ authorUserId: comments.authorUserId })
      .from(comments)
      .where(or(eq(comments.id, threadId), eq(comments.parentId, threadId)));
    for (const r of rows) {
      if (r.authorUserId) participantIds.add(r.authorUserId);
    }
  }
  const recipientIds = new Set<string>([doc.ownerId, ...participantIds]);
  recipientIds.delete(actorId);
  if (recipientIds.size === 0) return;

  const [recipients, actor, owner] = await Promise.all([
    db
      .select()
      .from(users)
      .where(inArray(users.id, [...recipientIds])),
    db.query.users.findFirst({ where: eq(users.id, actorId) }),
    db.query.users.findFirst({ where: eq(users.id, doc.ownerId) }),
  ]);
  if (!owner) return;
  const origin = (process.env.OAUTH_ISSUER ?? SITE_URL).replace(/\/$/, "");
  const base = `${origin}/@${owner.handle}/${doc.slug}`;
  await Promise.all(
    recipients
      .filter((u) => !u.deletedAt && !u.suspendedAt)
      .map((u) =>
        sendCommentEmail({
          to: u.email,
          documentTitle: doc.title,
          // A reply links to its thread, opened.
          documentUrl: threadId
            ? `${base}?open=${threadId}#c-${threadId}`
            : base,
          commenterHandle: actor?.handle ?? "someone",
          excerpt: comment.body.slice(0, 200),
          thread: threadId
            ? { asOwner: u.id === doc.ownerId && !participantIds.has(u.id) }
            : undefined,
        }).catch(() => {}),
      ),
  );
}

// Best-effort and after the response, like the review emails: a bare
// floating promise can be cut off when the serverless function returns.
function notifyInBackground(
  doc: typeof documents.$inferSelect,
  comment: Comment,
  actorId: string,
) {
  const send = () =>
    notifyThread(doc, comment, actorId).catch((err) =>
      console.error(`comment emails for ${comment.id} failed`, err),
    );
  try {
    runAfterResponse(send);
  } catch {
    void send();
  }
}
