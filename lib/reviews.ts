import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { after } from "next/server";
import type { AgentIdentity } from "@/lib/agent-identity";
import { db } from "@/lib/db/client";
import {
  approvals,
  documentLastSeen,
  documentMembers,
  documents,
  projectMembers,
  users,
} from "@/lib/db/schema";
import { sendReviewRequestedEmail } from "@/lib/email";
import { getEntitlements, UPGRADE_URL } from "@/lib/entitlements";
import {
  type AuthzResult,
  assertCan,
  type Role,
  roleAllows,
} from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import { paywall } from "@/lib/paywall";
import { emitWebhookEvent, webhookOrigin } from "@/lib/webhooks";

// Approval state, opt-in per document (decided 2026-10-12). Most documents
// are kept for reference and never see any of this: documents.review_state
// is null and nothing here touches them. A document opts in only through
// request_review (MCP, or the page's "Request review" button) from an owner
// or editor; from then on its state is bound to one revision, and a new
// revision resets it. The approvals feature on the OWNER's plan gates opting
// in and starting each new cycle; reviewers never need a plan.

export type ReviewState =
  | "draft"
  | "in_review"
  | "approved"
  | "changes_requested";
export type ReviewDecision = "approved" | "changes_requested";

export type Reviewer = AgentIdentity & {
  userId: string;
  kind: "agent" | "human";
};

export type DecisionRecord = {
  reviewer: string | null;
  reviewerKind: string;
  // Self-reported agent identity (unverified); null for people.
  agentId: string | null;
  agentHandle: string | null;
  decision: ReviewDecision;
  note: string | null;
  revision: number;
  at: Date;
};

export type ReviewSummary =
  | { enabled: false; headRevision: number; decisions: DecisionRecord[] }
  | {
      enabled: true;
      state: ReviewState;
      revision: number;
      headRevision: number;
      decisions: DecisionRecord[];
    };

const MAX_NOTE_CHARS = 2_000;

function cleanNote(note: string | undefined | null): string | null {
  const trimmed = note?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.length > MAX_NOTE_CHARS) {
    throw new ToolError(
      "invalid_input",
      `Review notes are limited to ${MAX_NOTE_CHARS} characters. Put longer feedback in comments on the passages it concerns.`,
    );
  }
  return trimmed;
}

async function decisionsFor(
  documentId: string,
  limit = 20,
): Promise<DecisionRecord[]> {
  const rows = await db
    .select({
      reviewer: users.handle,
      reviewerKind: approvals.reviewerKind,
      agentId: approvals.reviewerAgentId,
      agentHandle: approvals.reviewerAgentHandle,
      decision: approvals.decision,
      note: approvals.note,
      revision: approvals.revision,
      at: approvals.createdAt,
    })
    .from(approvals)
    .leftJoin(users, eq(approvals.reviewerId, users.id))
    .where(eq(approvals.documentId, documentId))
    .orderBy(desc(approvals.createdAt), desc(approvals.id))
    .limit(limit);
  return rows.map((r) => ({ ...r, decision: r.decision as ReviewDecision }));
}

// Review state is members' business: a reader who only holds the public link
// sees none of it (the page shows it to members only, too).
export async function getReviewState(
  userId: string | null,
  documentId: string,
  authz?: AuthzResult,
): Promise<ReviewSummary> {
  const { document: doc, role } =
    authz ?? (await assertCan(userId, documentId, "read"));
  if (role === null) {
    throw new ToolError(
      "forbidden",
      "Review state is visible to the document's members only. Ask the owner to invite you.",
    );
  }
  if (doc.reviewState === null || doc.reviewRevision === null) {
    // Off: no state. Past decisions survive an opt-out, so they're still
    // listed.
    return {
      enabled: false,
      headRevision: doc.headRevision,
      decisions: await decisionsFor(doc.id),
    };
  }
  return {
    enabled: true,
    state: doc.reviewState as ReviewState,
    revision: doc.reviewRevision,
    headRevision: doc.headRevision,
    decisions: await decisionsFor(doc.id),
  };
}

function documentUrl(handle: string, slug: string) {
  return `${webhookOrigin()}/@${handle}/${slug}`;
}

async function handleOf(userId: string): Promise<string | null> {
  const u = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { handle: true },
  });
  return u ? `@${u.handle}` : null;
}

// document.review_requested: someone asked for review, or a revision put an
// approved (or sent-back) document back in review.
export function emitReviewRequested(input: {
  doc: { id: string; ownerId: string; projectId: string };
  revision: number;
  actor: Reviewer;
  reason: "requested" | "revised";
}) {
  const { doc } = input;
  emitWebhookEvent({
    ownerId: doc.ownerId,
    projectId: doc.projectId,
    type: "document.review_requested",
    payload: async () => {
      const current = await db.query.documents.findFirst({
        where: eq(documents.id, doc.id),
      });
      if (!current) return null;
      const owner = await handleOf(current.ownerId);
      return {
        at: new Date().toISOString(),
        document_id: current.id,
        document_title: current.title,
        url: documentUrl(owner?.slice(1) ?? "", current.slug),
        revision: input.revision,
        state: "in_review",
        reason: input.reason,
        author: await handleOf(input.actor.userId),
        author_kind: input.actor.kind,
        agent_id: input.actor.agentId ?? null,
        agent_handle: input.actor.agentHandle ?? null,
      };
    },
  });
}

// Turn approvals on (the first call) or start a new review cycle, at the
// current revision. Owners and editors only, on a plan with approvals.
export async function requestReview(input: {
  requester: Reviewer;
  documentId: string;
}) {
  const { document: doc } = await assertCan(
    input.requester.userId,
    input.documentId,
    "write",
  );
  const ent = await getEntitlements(doc.ownerId);
  if (!ent.approvals) {
    throw await paywall(
      doc.ownerId,
      "approvals",
      new ToolError(
        "forbidden",
        doc.reviewState === null
          ? `Approvals need the document owner to be on a plan that includes them. The owner can upgrade at ${UPGRADE_URL}.`
          : `The owner's plan no longer includes approvals, so a new review cycle can't start. The current state and its history are kept. The owner can upgrade at ${UPGRADE_URL}.`,
        { upgrade_url: UPGRADE_URL },
      ),
    );
  }
  const [updated] = await db
    .update(documents)
    .set({ reviewState: "in_review", reviewRevision: doc.headRevision })
    .where(eq(documents.id, doc.id))
    .returning();
  emitReviewRequested({
    doc,
    revision: doc.headRevision,
    actor: input.requester,
    reason: "requested",
  });
  // Email the people who can approve, after the response is sent. Only an
  // explicit request mails anyone: a revision that resets an enabled
  // document to in_review fires the webhook but not this, so an agent
  // iterating on a draft can't fill inboxes.
  const send = () =>
    notifyReviewers({
      documentId: doc.id,
      revision: doc.headRevision,
      requesterId: input.requester.userId,
    }).catch((err) => console.error(`review emails for ${doc.id} failed`, err));
  try {
    after(send);
  } catch {
    void send();
  }
  return updated;
}

const MAX_REVIEW_EMAILS = 25;

// Everyone who can approve the document: its owner plus members whose
// effective role allows it (an explicit document role wins over the project
// role, as in assertCan). Capped, and never the requester.
async function reviewersFor(doc: {
  id: string;
  ownerId: string;
  projectId: string;
}) {
  const [docRoles, projectRoles] = await Promise.all([
    db
      .select({ userId: documentMembers.userId, role: documentMembers.role })
      .from(documentMembers)
      .where(eq(documentMembers.documentId, doc.id)),
    db
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, doc.projectId)),
  ]);
  const effective = new Map<string, Role>();
  for (const r of projectRoles) effective.set(r.userId, r.role as Role);
  for (const r of docRoles) effective.set(r.userId, r.role as Role);
  effective.set(doc.ownerId, "owner");
  return [...effective.entries()]
    .filter(([, role]) => roleAllows(role, "approve"))
    .map(([userId]) => userId);
}

export async function notifyReviewers(input: {
  documentId: string;
  revision: number;
  requesterId: string;
}): Promise<number> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, input.documentId), isNull(documents.deletedAt)),
  });
  if (!doc) return 0;
  const ids = (await reviewersFor(doc))
    .filter((id) => id !== input.requesterId)
    .slice(0, MAX_REVIEW_EMAILS);
  if (ids.length === 0) return 0;

  const [recipients, requester, owner, seen] = await Promise.all([
    db
      .select({
        id: users.id,
        email: users.email,
        suspendedAt: users.suspendedAt,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(inArray(users.id, ids)),
    db.query.users.findFirst({
      where: eq(users.id, input.requesterId),
      columns: { handle: true, displayName: true },
    }),
    db.query.users.findFirst({
      where: eq(users.id, doc.ownerId),
      columns: { handle: true },
    }),
    db
      .select({
        userId: documentLastSeen.userId,
        revision: documentLastSeen.revision,
      })
      .from(documentLastSeen)
      .where(
        and(
          eq(documentLastSeen.documentId, doc.id),
          inArray(documentLastSeen.userId, ids),
        ),
      ),
  ]);
  const seenBy = new Map(seen.map((s) => [s.userId, s.revision]));
  const base = `${webhookOrigin()}/@${owner?.handle ?? ""}/${doc.slug}`;
  const who =
    requester?.displayName || (requester ? `@${requester.handle}` : "Someone");

  let sent = 0;
  await Promise.all(
    recipients
      .filter((r) => !r.suspendedAt && !r.deletedAt)
      .map(async (r) => {
        // From the last revision this person opened when that is behind the
        // one under review, else just the latest step.
        const last = seenBy.get(r.id);
        const from =
          last !== undefined && last < input.revision
            ? last
            : input.revision - 1;
        const comparable = from >= 1;
        const outcome = await sendReviewRequestedEmail({
          to: r.email,
          documentTitle: doc.title,
          requester: who,
          revision: input.revision,
          documentUrl: base,
          changesUrl: comparable
            ? `${base}/history/${input.revision}/changes?from=${from}&view=side`
            : null,
          changesSince: comparable ? from : null,
        });
        if (outcome === "sent") sent++;
      }),
  );
  return sent;
}

// Approve or send back the current revision. Anyone holding the approve
// capability (owner, editor, commenter), whatever their own plan. Passing
// the revision reviewed makes the decision fail if the text has moved on.
export async function recordReviewDecision(input: {
  reviewer: Reviewer;
  documentId: string;
  decision: ReviewDecision;
  note?: string | null;
  revision?: number;
}) {
  const { document: doc } = await assertCan(
    input.reviewer.userId,
    input.documentId,
    "approve",
  );
  if (doc.reviewState === null) {
    throw new ToolError(
      "invalid_input",
      "Approvals are not enabled on this document. An owner or editor turns them on with request_review.",
    );
  }
  if (doc.reviewState === "draft") {
    throw new ToolError(
      "invalid_input",
      "This document is not in review. An owner or editor starts a review with request_review.",
    );
  }
  const note = cleanNote(input.note);
  if (input.decision === "changes_requested" && note === null) {
    throw new ToolError(
      "invalid_input",
      "Say what needs to change: request_changes needs a note.",
    );
  }
  const reviewed = input.revision ?? doc.headRevision;
  if (reviewed !== doc.headRevision) {
    throw stale(doc.headRevision, reviewed);
  }

  // One statement: the state moves only if the head is still the revision
  // reviewed and approvals are still on, and the decision is recorded only
  // if the state moved — so a revision landing mid-review can't leave an
  // approval pointing at text nobody approved.
  const result = await db.execute(sql`
    with moved as (
      update ${documents}
      set review_state = ${input.decision}, review_revision = ${reviewed}
      where id = ${doc.id}
        and head_revision = ${reviewed}
        and review_state is not null
        and review_state <> 'draft'
      returning id
    )
    insert into ${approvals}
      (document_id, revision, reviewer_id, reviewer_kind,
       reviewer_agent_id, reviewer_agent_handle, decision, note)
    select id, ${reviewed}::int, ${input.reviewer.userId}::uuid,
      ${input.reviewer.kind}::text,
      ${input.reviewer.agentId ?? null}::text,
      ${input.reviewer.agentHandle ?? null}::text,
      ${input.decision}::text, ${note}::text
    from moved
    returning id`);
  if (result.rows.length === 0) {
    const now = await db.query.documents.findFirst({
      where: eq(documents.id, doc.id),
      columns: { headRevision: true },
    });
    throw stale(now?.headRevision ?? doc.headRevision, reviewed);
  }

  if (input.decision === "approved") {
    emitWebhookEvent({
      ownerId: doc.ownerId,
      projectId: doc.projectId,
      type: "document.approved",
      payload: async () => {
        const owner = await handleOf(doc.ownerId);
        return {
          at: new Date().toISOString(),
          document_id: doc.id,
          document_title: doc.title,
          url: documentUrl(owner?.slice(1) ?? "", doc.slug),
          revision: reviewed,
          state: "approved",
          author: await handleOf(input.reviewer.userId),
          author_kind: input.reviewer.kind,
          agent_id: input.reviewer.agentId ?? null,
          agent_handle: input.reviewer.agentHandle ?? null,
          note,
        };
      },
    });
  }
  return { state: input.decision as ReviewState, revision: reviewed };
}

function stale(head: number, reviewed: number) {
  return new ToolError(
    "revision_conflict",
    `The document is at revision ${head}, but the decision was for revision ${reviewed}. Read the current revision, then decide on it.`,
    { current_revision: head },
  );
}

// Opt out: the owner turns approvals off. The state goes; the record of past
// decisions stays.
export async function disableReview(input: {
  userId: string;
  documentId: string;
}) {
  const { document: doc } = await assertCan(
    input.userId,
    input.documentId,
    "manage",
  );
  if (doc.reviewState === null) return doc;
  const [updated] = await db
    .update(documents)
    .set({ reviewState: null, reviewRevision: null })
    .where(eq(documents.id, doc.id))
    .returning();
  return updated;
}

// What a new revision does to an enabled document's state: back in review,
// bound to the new revision. If the owner's plan has lapsed it can't start a
// new cycle, so it drops to draft instead — an approval must never appear to
// cover text nobody approved. Null (approvals off) stays null.
export function stateAfterRevision(approvalsEntitled: boolean): ReviewState {
  return approvalsEntitled ? "in_review" : "draft";
}
