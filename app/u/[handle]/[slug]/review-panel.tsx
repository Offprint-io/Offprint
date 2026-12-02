import { AgentTag } from "@/app/components/agent-tag";
import type { ReviewState, ReviewSummary } from "@/lib/reviews";

// The review band on a document page. Rendered only when approvals are on
// (members see the state) or when an owner or editor could turn them on
// (the "Request review" button). Every action is a plain form POST to
// /api/review, so it works with the read view's zero-JavaScript CSP.

const STATE_LABEL: Record<ReviewState, string> = {
  draft: "Not in review",
  in_review: "In review",
  approved: "Approved",
  changes_requested: "Changes requested",
};

function Hidden({
  documentId,
  backTo,
  intent,
}: {
  documentId: string;
  backTo: string;
  intent: string;
}) {
  return (
    <>
      <input type="hidden" name="document_id" value={documentId} />
      <input type="hidden" name="back_to" value={backTo} />
      <input type="hidden" name="intent" value={intent} />
    </>
  );
}

// Off, but the viewer may turn it on: one quiet line, no state.
export function RequestReviewForm({
  documentId,
  backTo,
}: {
  documentId: string;
  backTo: string;
}) {
  return (
    <form action="/api/review" method="post" className="inline">
      <Hidden documentId={documentId} backTo={backTo} intent="request" />
      <button type="submit" className="pencil-link">
        Request review
      </button>
    </form>
  );
}

export function ReviewPanel({
  review,
  documentId,
  backTo,
  headRevision,
  canApprove,
  canRequest,
  canDisable,
}: {
  review: Extract<ReviewSummary, { enabled: true }>;
  documentId: string;
  backTo: string;
  headRevision: number;
  canApprove: boolean;
  // Owner or editor, on a plan that can start a new cycle.
  canRequest: boolean;
  canDisable: boolean;
}) {
  const current = review.decisions.filter(
    (d) => d.revision === review.revision,
  );
  const decidable = review.state !== "draft";
  return (
    <section
      id="review"
      className="changes-banner mt-6"
      aria-labelledby="review-h"
    >
      <p id="review-h" className="slug">
        Review
      </p>
      <p className="mt-1 font-semibold">
        {STATE_LABEL[review.state]}
        <span className="font-normal text-faint">
          {" "}
          · revision {review.revision}
        </span>
      </p>

      {current.length ? (
        <ul className="mt-2 flex flex-col gap-1 text-[0.9rem]">
          {current.map((d) => (
            <li key={`${d.reviewer}-${d.at.toISOString()}`}>
              <span
                className={`mark ${d.reviewerKind === "agent" ? "mark-agent" : "mark-human"}`}
              >
                {d.decision === "approved" ? "Approved" : "Changes"}
              </span>{" "}
              {d.reviewer ? `@${d.reviewer}` : "A former member"}
              {d.reviewerKind === "agent" ? (
                <>
                  {" "}
                  <AgentTag
                    agentId={d.agentId}
                    agentHandle={d.agentHandle}
                    className="text-faint"
                  />
                </>
              ) : null}
              {d.note ? <span className="text-faint"> — {d.note}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {canApprove && decidable ? (
        <div className="mt-4 flex flex-col gap-3">
          <form action="/api/review" method="post">
            <Hidden documentId={documentId} backTo={backTo} intent="approve" />
            <input type="hidden" name="revision" value={headRevision} />
            <button type="submit" className="stamp stamp-small stamp-agent">
              Approve revision {headRevision}
            </button>
          </form>
          <form
            action="/api/review"
            method="post"
            className="flex flex-col gap-2"
          >
            <Hidden documentId={documentId} backTo={backTo} intent="changes" />
            <input type="hidden" name="revision" value={headRevision} />
            <label htmlFor="review-note" className="text-[0.85rem] text-faint">
              Or send it back with a note
            </label>
            <textarea
              id="review-note"
              name="note"
              required
              rows={2}
              maxLength={2_000}
              placeholder="What needs to change"
              className="ruled-input w-full resize-y"
            />
            <span>
              <button type="submit" className="stamp stamp-small">
                Request changes
              </button>
            </span>
          </form>
        </div>
      ) : null}

      {canRequest || canDisable ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[0.85rem]">
          {canRequest && review.state !== "in_review" ? (
            <RequestReviewForm documentId={documentId} backTo={backTo} />
          ) : null}
          {canDisable ? (
            <form action="/api/review" method="post" className="inline">
              <Hidden documentId={documentId} backTo={backTo} intent="off" />
              <button type="submit" className="pencil-link">
                Turn off approvals
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
