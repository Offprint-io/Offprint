import type { CSSProperties } from "react";
import { AgentTag } from "@/app/components/agent-tag";
import type { CommentThread } from "@/lib/comments";
import { reopenCommentAction } from "./comment-actions";

// Inline comment apparatus (SPEC §9 UI): each highlight is a label for the
// hidden checkbox rendered just before its card, so opening a thread is a
// pure CSS toggle — no navigation, no scroll jump, no JavaScript to read,
// reply, or resolve. Anchor honesty: drifted and detached comments say what
// happened to their passage.

const timestamp = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});
const dateTimeOf = (d: Date) => `${timestamp.format(d)} UTC`;

// Notion-shaped byline: bold name leads, then a quiet colored agent/human
// marker (cerulean = machine's ink, slate = human's), then a faint timestamp.
// The body follows on its own line.
function AuthorLine({
  comment,
}: {
  comment: CommentThread["root"] | CommentThread["replies"][number];
}) {
  const isAgent = comment.authorKind === "agent";
  const name =
    comment.authorDisplayName ||
    (comment.authorHandle ? `@${comment.authorHandle}` : "(deleted user)");
  return (
    <p className="label-text flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[0.82rem] leading-tight">
      <strong className="font-semibold text-ink">{name}</strong>
      <span
        className={`text-[0.7rem] ${isAgent ? "text-agent" : "text-human"}`}
      >
        {isAgent
          ? comment.oauthClientName
            ? `agent · ${comment.oauthClientName}`
            : "agent"
          : "human"}
      </span>
      {isAgent ? (
        <AgentTag
          agentId={comment.agentId}
          agentHandle={comment.agentHandle}
          className="text-[0.7rem] text-faint"
        />
      ) : null}
      <span className="text-[0.7rem] text-faint">
        {dateTimeOf(comment.createdAt)}
      </span>
      {comment.editedAt ? (
        <span className="text-[0.7rem] text-faint italic">(edited)</span>
      ) : null}
    </p>
  );
}

// Hover tools on the viewer's own comments: edit (toggles the inline edit
// form via the checkbox idiom) and delete (a swap-form POST, like resolve).
function CommentTools({
  comment,
  threadId,
  isRoot,
  backTo,
}: {
  comment: { id: string };
  threadId: string;
  isRoot: boolean;
  backTo: string;
}) {
  return (
    <span className="cmt-tools flex shrink-0 items-center gap-1.5">
      <label
        htmlFor={`edit-${comment.id}`}
        aria-label="Edit comment"
        title="Edit"
        className="cmt-icon"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
        </svg>
      </label>
      <form
        action="/api/comments/delete"
        method="post"
        data-swap-form
        data-leave={isRoot ? "card" : "comment"}
        className="flex items-center"
      >
        <input type="hidden" name="comment_id" value={comment.id} />
        {/* A deleted reply reopens its thread; a deleted root has no card. */}
        {!isRoot ? (
          <input type="hidden" name="thread_id" value={threadId} />
        ) : null}
        <input type="hidden" name="back_to" value={backTo} />
        <button
          type="submit"
          aria-label="Delete comment"
          title="Delete"
          className="cmt-icon"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 10v7M14 10v7" />
          </svg>
        </button>
      </form>
    </span>
  );
}

// The comment body, editable in place by its author: the edit checkbox swaps
// the paragraph for a prefilled form (Enter posts; Cancel is a label back to
// the same checkbox).
function CommentBody({
  comment,
  threadId,
  backTo,
  own,
}: {
  comment: { id: string; body: string };
  threadId: string;
  backTo: string;
  own: boolean;
}) {
  const body = (
    <p className="cmt-body whitespace-pre-wrap text-sm leading-[1.35]">
      {comment.body}
    </p>
  );
  if (!own) return body;
  // Size the edit box to the text it holds: hard line breaks plus a wrap
  // estimate (~45 chars per card line). field-sizing: content refines this
  // to an exact fit where supported.
  const editRows = Math.min(
    8,
    Math.max(
      1,
      comment.body
        .split("\n")
        .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 45)), 0),
    ),
  );
  return (
    <>
      <input
        type="checkbox"
        id={`edit-${comment.id}`}
        className="cmt-check"
        aria-label="Toggle comment editing"
      />
      {body}
      <form
        action="/api/comments/edit"
        method="post"
        data-swap-form
        className="edit-form mt-0.5 flex-col gap-1.5"
      >
        <input type="hidden" name="comment_id" value={comment.id} />
        <input type="hidden" name="thread_id" value={threadId} />
        <input type="hidden" name="back_to" value={backTo} />
        <textarea
          name="body"
          required
          rows={editRows}
          maxLength={10_000}
          defaultValue={comment.body}
          className="ruled-input w-full resize-y"
        />
        <div className="flex items-center gap-3">
          <button type="submit" className="stamp stamp-tiny stamp-flat">
            Save
          </button>
          <label htmlFor={`edit-${comment.id}`} className="cmt-action">
            Cancel
          </label>
        </div>
      </form>
    </>
  );
}

// Flat thread (decided 2026-09-02, replacing a brief nested model): every
// follow-up sits at the same visual level in one chronological run —
// structurally, replies all belong to the first comment. One reply input at
// the card's foot serves the whole thread.
function ThreadReplies({
  replies,
  threadId,
  viewerId,
  canComment,
  backTo,
}: {
  replies: CommentThread["replies"];
  threadId: string;
  viewerId: string | null;
  canComment: boolean;
  backTo: string;
}) {
  return (
    <>
      {replies.map((reply) => {
        const own =
          canComment && viewerId !== null && reply.authorUserId === viewerId;
        return (
          // data-cid lets the script fade in a reply the swap just added.
          <div key={reply.id} className="cmt" data-cid={reply.id}>
            <div className="flex items-start justify-between gap-2">
              <AuthorLine comment={reply} />
              {own ? (
                <CommentTools
                  comment={reply}
                  threadId={threadId}
                  isRoot={false}
                  backTo={backTo}
                />
              ) : null}
            </div>
            <CommentBody
              comment={reply}
              threadId={threadId}
              backTo={backTo}
              own={own}
            />
          </div>
        );
      })}
    </>
  );
}

export function CommentCard({
  thread,
  viewerId,
  canComment,
  canWrite,
  backTo,
  detached,
}: {
  thread: CommentThread;
  viewerId: string | null;
  canComment: boolean;
  canWrite: boolean;
  backTo: string;
  detached?: boolean;
}) {
  const { root, anchor, replies } = thread;
  const canResolveThread =
    canWrite || (viewerId !== null && root.authorUserId === viewerId);
  const ownRoot =
    canComment && viewerId !== null && root.authorUserId === viewerId;
  return (
    <aside
      id={`c-${root.id}`}
      className={`comment-card ${detached ? "comment-card-open" : ""}`}
      // --pa feeds position-anchor in globals.css: where CSS anchor
      // positioning is supported, the card floats right under its highlight.
      style={
        detached ? undefined : ({ "--pa": `--cmt-${root.id}` } as CSSProperties)
      }
    >
      {/* cmt-block: the root's hover scope for its edit/delete tools. */}
      <div className="cmt-block">
        <div className="flex items-start justify-between gap-3">
          <AuthorLine comment={root} />
          <span className="flex items-center gap-2.5">
            {ownRoot ? (
              <CommentTools
                comment={root}
                threadId={root.id}
                isRoot
                backTo={backTo}
              />
            ) : null}
            {canResolveThread ? (
              <form
                action="/api/comments/resolve"
                method="post"
                data-swap-form
                data-leave="card"
                className="flex items-center"
              >
                <input type="hidden" name="comment_id" value={root.id} />
                <input type="hidden" name="back_to" value={backTo} />
                <button type="submit" className="cmt-action">
                  Resolve
                </button>
              </form>
            ) : null}
            {!detached ? (
              <label
                htmlFor="chk-none"
                aria-label="Close comment"
                title="Close"
                className="cmt-close"
              >
                ×
              </label>
            ) : null}
          </span>
        </div>

        {anchor?.status === "drifted" ? (
          <p className="margin-note mt-1">
            this passage has changed since the comment was made
          </p>
        ) : null}
        {detached && anchor ? (
          <figure className="mt-1 border-l-2 border-rule-strong pl-3">
            <blockquote className="text-[0.85rem] leading-snug text-faint italic">
              {anchor.quote.length > 240
                ? `${anchor.quote.slice(0, 240)}…`
                : anchor.quote}
            </blockquote>
            <figcaption className="margin-note mt-0.5">
              the text this referred to was removed
            </figcaption>
          </figure>
        ) : null}

        <div className="cmt cmt-root">
          <CommentBody
            comment={root}
            threadId={root.id}
            backTo={backTo}
            own={ownRoot}
          />
        </div>
      </div>

      <ThreadReplies
        replies={replies}
        threadId={root.id}
        viewerId={viewerId}
        canComment={canComment}
        backTo={backTo}
      />

      {/* One always-there reply input for the whole thread. */}
      {canComment ? (
        <form
          action="/api/comments/reply"
          method="post"
          data-swap-form
          data-reply-form
          className="mt-3 flex items-end gap-2 border-t border-rule pt-1"
        >
          <input type="hidden" name="comment_id" value={root.id} />
          <input type="hidden" name="thread_id" value={root.id} />
          <input type="hidden" name="back_to" value={backTo} />
          <textarea
            name="body"
            required
            rows={1}
            maxLength={10_000}
            placeholder="Add a reply…"
            className="ruled-input min-w-0 flex-1 resize-y"
          />
          <button
            type="submit"
            className="stamp stamp-tiny stamp-flat shrink-0"
          >
            Post
          </button>
        </form>
      ) : null}
    </aside>
  );
}

// The honesty fallback, not a comment section: only appears when a comment's
// passage was removed (or its anchor is briefly behind the head revision).
// A vanished comment is worse than one that admits it lost its place.
export function DetachedComments({
  threads,
  viewerId,
  canComment,
  canWrite,
  backTo,
}: {
  threads: CommentThread[];
  viewerId: string | null;
  canComment: boolean;
  canWrite: boolean;
  backTo: string;
}) {
  if (threads.length === 0) return null;
  return (
    <details className="mt-12 border-t border-rule pt-4">
      <summary className="slug cursor-pointer list-none hover:text-ink">
        {threads.length === 1
          ? "1 detached comment"
          : `${threads.length} detached comments`}{" "}
        — the passages they referred to were removed
      </summary>
      <div className="mt-2 flex flex-col gap-3">
        {threads.map((thread) => (
          <CommentCard
            key={thread.root.id}
            thread={thread}
            viewerId={viewerId}
            canComment={canComment}
            canWrite={canWrite}
            backTo={backTo}
            detached
          />
        ))}
      </div>
    </details>
  );
}

// The archive of resolved threads, reachable from the margin rail's
// "Comments" section (?show=resolved opens it with no JavaScript). Read-only
// apart from Reopen, which uses the same permission as Resolve: an editor, or
// the thread's author. A reopened thread returns to the margins (or to
// "detached" if its passage is gone).
export function ResolvedComments({
  threads,
  viewerId,
  canWrite,
  backTo,
  open,
}: {
  threads: CommentThread[];
  viewerId: string | null;
  canWrite: boolean;
  backTo: string;
  open: boolean;
}) {
  if (threads.length === 0) return null;
  const sorted = [...threads].sort(
    (a, b) =>
      (b.root.resolvedAt?.getTime() ?? 0) - (a.root.resolvedAt?.getTime() ?? 0),
  );
  return (
    <details
      id="resolved"
      open={open}
      className="mt-12 border-t border-rule pt-4"
    >
      <summary className="slug cursor-pointer list-none hover:text-ink">
        {threads.length === 1
          ? "1 resolved comment"
          : `${threads.length} resolved comments`}
      </summary>
      <div className="mt-2 flex flex-col gap-3">
        {sorted.map((thread) => {
          const { root, anchor, replies } = thread;
          const canReopen =
            canWrite || (viewerId !== null && root.authorUserId === viewerId);
          const by =
            root.resolvedByKind === "agent"
              ? root.resolvedByAgentHandle
                ? `agent @${root.resolvedByAgentHandle}`
                : "an agent"
              : root.resolvedByKind === "human"
                ? "a person"
                : null;
          return (
            <aside
              key={root.id}
              id={`r-${root.id}`}
              className="comment-card comment-card-open"
            >
              <div className="flex items-start justify-between gap-3">
                <AuthorLine comment={root} />
                {canReopen ? (
                  <form
                    action={reopenCommentAction}
                    className="flex items-center"
                  >
                    <input type="hidden" name="comment_id" value={root.id} />
                    <input type="hidden" name="back_to" value={backTo} />
                    <button type="submit" className="cmt-action">
                      Reopen
                    </button>
                  </form>
                ) : null}
              </div>
              {anchor ? (
                <figure className="mt-1 border-l-2 border-rule-strong pl-3">
                  <blockquote className="text-[0.85rem] leading-snug text-faint italic">
                    {anchor.quote.length > 240
                      ? `${anchor.quote.slice(0, 240)}…`
                      : anchor.quote}
                  </blockquote>
                </figure>
              ) : null}
              <div className="cmt cmt-root">
                <p className="cmt-body whitespace-pre-wrap text-sm leading-[1.35]">
                  {root.body}
                </p>
              </div>
              {replies.map((reply) => (
                <div key={reply.id} className="cmt">
                  <AuthorLine comment={reply} />
                  <p className="cmt-body whitespace-pre-wrap text-sm leading-[1.35]">
                    {reply.body}
                  </p>
                </div>
              ))}
              {root.resolvedAt ? (
                <p className="margin-note mt-2">
                  resolved {dateTimeOf(root.resolvedAt)}
                  {by ? ` by ${by}` : ""}
                </p>
              ) : null}
            </aside>
          );
        })}
      </div>
    </details>
  );
}

// Floating selection composer — hidden until the script (the page's only
// inline script, members-only) positions and reveals it; on touch screens it
// opens as a bottom sheet. Submits as a plain form POST.
export function CommentComposer({
  documentId,
  backTo,
}: {
  documentId: string;
  backTo: string;
}) {
  return (
    <>
      <button
        id="comment-trigger"
        type="button"
        hidden
        className="stamp stamp-small comment-trigger"
      >
        Comment
      </button>
      <form
        id="comment-composer"
        action="/api/comments"
        method="post"
        hidden
        className="comment-composer flex flex-col gap-2"
      >
        <input type="hidden" name="document_id" value={documentId} />
        <input type="hidden" name="back_to" value={backTo} />
        <input type="hidden" name="quote" value="" />
        <input type="hidden" name="position" value="" />
        {/* Filled by the script: the passage this comment will attach to. */}
        <p
          data-quote-preview
          className="border-l-2 border-rule-strong pl-3 text-[0.85rem] leading-snug text-faint italic"
        />
        <textarea
          name="body"
          required
          rows={3}
          maxLength={10_000}
          placeholder="Comment on this passage"
          className="ruled-input w-full resize-y"
        />
        <div className="flex items-center gap-3">
          <button type="submit" className="stamp stamp-tiny stamp-flat">
            Post
          </button>
          <button type="button" data-cancel className="cmt-action">
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
