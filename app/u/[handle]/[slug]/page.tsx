import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { permanentRedirect } from "next/navigation";
import { after } from "next/server";
import { cache, Fragment } from "react";
import { AgentTag } from "@/app/components/agent-tag";
import { ChangeLegend } from "@/app/components/change-legend";
import { NotFoundView } from "@/app/components/not-found-view";
import { RailSection } from "@/app/components/rail-section";
import { TopBar } from "@/app/components/top-bar";
import { documentPath, requireSignInFor } from "@/lib/access";
import { COMMENT_SELECT_JS } from "@/lib/comment-script";
import type { CommentThread } from "@/lib/comments";
import { listComments } from "@/lib/comments";
import { db } from "@/lib/db/client";
import {
  documentMembers,
  projectMembers,
  projects,
  users,
} from "@/lib/db/schema";
import { type ChangeMarks, changeMarks } from "@/lib/diff";
import { getDocumentContent, resolveByHandleAndSlug } from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import {
  indexablePath,
  isIndexable,
  listIndexableDocumentsSafe,
} from "@/lib/indexing";
import { getLastSeenRevision, recordSeenRevision } from "@/lib/last-seen";
import type { CommentHighlight } from "@/lib/markdown/comment-marks";
import { splitBySlots } from "@/lib/markdown/comment-marks";
import { markdownExcerpt } from "@/lib/markdown/excerpt";
import { renderDocument, renderDocumentChanges } from "@/lib/markdown/render";
import { stripLeadingDuplicateTitle } from "@/lib/markdown/strip-title";
import { assertCan, roleAllows } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import { countReadReceipts, recordRead } from "@/lib/reads";
import { getReviewState, type ReviewSummary } from "@/lib/reviews";
import {
  jsonLd,
  OPEN_GRAPH_BASE,
  SHARE_IMAGE,
  SITE_NAME,
  SITE_URL,
} from "@/lib/site";
import { getViewerUserId } from "@/lib/viewer";
import { isLikelyBot, recordView, viewTotals } from "@/lib/views";
import {
  CommentCard,
  CommentComposer,
  DetachedComments,
  ResolvedComments,
} from "./comment-cards";
import { reportDocument } from "./report-action";
import { RequestReviewForm, ReviewPanel } from "./review-panel";

type Params = { handle: string; slug: string };

const NOTICES: Record<string, string> = {
  commented: "comment posted",
  resolved: "comment resolved",
  reopened: "comment reopened",
  edited: "comment updated",
  deleted: "comment deleted",
  comment_error_signin: "sign in to comment",
  comment_error_quote:
    "the comment could not be attached — try selecting a shorter or simpler passage",
  comment_error_quota: "this document has hit its daily comment limit",
  comment_error_forbidden: "you do not have permission to do that",
  comment_error_has_replies:
    "this comment has replies — resolve the thread instead of deleting it",
  review_requested: "review requested",
  review_approved: "revision approved",
  review_changes: "changes requested",
  review_off: "approvals turned off",
  review_error_signin: "sign in to review",
  review_error_note: "say what needs to change",
  review_error_stale:
    "the document changed while you were reviewing — review the new revision",
  review_error_state: "this document is not in review",
  review_error_plan: "approvals need the owner to be on Pro",
  review_error_forbidden: "you do not have permission to do that",
  review_error_invalid: "that review action is not recognized",
};

function noticeFrom(params: Record<string, string | string[] | undefined>) {
  for (const key of [
    "commented",
    "resolved",
    "reopened",
    "edited",
    "deleted",
  ]) {
    if (params[key]) return NOTICES[key];
  }
  const err = params.comment_error;
  if (typeof err === "string") {
    return NOTICES[`comment_error_${err}`] ?? null;
  }
  for (const key of ["review", "review_error"]) {
    const value = params[key];
    if (typeof value === "string") return NOTICES[`${key}_${value}`] ?? null;
  }
  return null;
}

// A thread is drawable inline only when its anchor points into the CURRENT
// revision; anything else (orphaned, document-level, or an anchor a budgeted
// re-anchor pass hasn't caught up with) is honest-detached instead of being
// highlighted in the wrong place.
function partitionThreads(threads: CommentThread[], headRevision: number) {
  const open = threads.filter((t) => t.root.resolvedAt === null);
  const inline: CommentThread[] = [];
  const detached: CommentThread[] = [];
  for (const t of open) {
    const a = t.anchor;
    if (
      a &&
      a.status !== "orphaned" &&
      a.currentRevision === headRevision &&
      a.currentOffset !== null
    ) {
      inline.push(t);
    } else {
      detached.push(t);
    }
  }
  inline.sort(
    (x, y) => (x.anchor?.currentOffset ?? 0) - (y.anchor?.currentOffset ?? 0),
  );
  return { inline, detached };
}

// Cold documents have been reported taking 5s+; a slow render logs where the
// time went, with the instance's age so a fresh instance stands out.
const SLOW_RENDER_MS = 1000;
function logSlowRender(path: string, phases: Record<string, number>) {
  const total = Object.values(phases).reduce((a, b) => a + b, 0);
  if (total < SLOW_RENDER_MS) return;
  const parts = Object.entries(phases).map(
    ([k, v]) => `${k}=${Math.round(v)}ms`,
  );
  console.warn(
    `slow document render ${path}: total=${Math.round(total)}ms ${parts.join(" ")} uptime=${Math.round(process.uptime())}s`,
  );
}

// generateMetadata and the page both need the document and the viewer's read
// authorization; cache() shares one lookup between them per request.
const loadDocument = cache(async (handle: string, slug: string) => {
  // Viewer lookup (Clerk + users row) and slug resolution are independent.
  const [resolved, viewerId] = await Promise.all([
    resolveByHandleAndSlug(handle, slug),
    getViewerUserId(),
  ]);
  // One authorization for the whole render; content and comments reuse it.
  const authz = resolved.document
    ? await assertCan(viewerId, resolved.document.id, "read").catch(() => null)
    : null;
  return { resolved, viewerId, authz };
});

const loadContent = cache(async (handle: string, slug: string) => {
  const { viewerId, authz } = await loadDocument(handle, slug);
  if (!authz) throw new Error("document is not readable");
  return getDocumentContent(viewerId, authz.document.id, undefined, authz);
});

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { handle, slug } = await params;
  // Link unfurls name the document, not the landing page. Title and lede go
  // only to a reader who could open it — unfurl bots are guests, so a private
  // document previews as nothing more than its address.
  const { authz } = await loadDocument(handle, slug);
  const content = authz
    ? await loadContent(handle, slug).catch(() => null)
    : null;
  const title = authz ? authz.document.title : `${slug} · @${handle}`;
  const description =
    (content && markdownExcerpt(content.content)) ??
    `A document by @${handle} on Offprint.`;
  // Only the site account's admin-flagged guides are indexable (SPEC §1).
  const indexable = authz !== null && isIndexable(authz.document, handle);
  const path = `/@${handle}/${slug}`;
  // An indexed guide gets a share card with its own title (app/og/guide);
  // everything else shares the site card, which names no document.
  const images = indexable
    ? [
        {
          url: `/og/guide/${slug}`,
          width: 1200,
          height: 630,
          alt: title,
        },
      ]
    : [SHARE_IMAGE];
  return {
    title: `${title} · Offprint`,
    description,
    robots: indexable
      ? { index: true, follow: true }
      : { index: false, follow: false },
    ...(indexable ? { alternates: { canonical: path } } : {}),
    openGraph: {
      ...OPEN_GRAPH_BASE,
      type: "article",
      title,
      description,
      url: path,
      images,
      ...(indexable
        ? {
            publishedTime: authz.document.createdAt.toISOString(),
            modifiedTime: authz.document.updatedAt.toISOString(),
          }
        : {}),
    },
    twitter: { title, description, images },
  };
}

export default async function DocumentPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { handle, slug } = await params;
  const startedAt = performance.now();
  const { resolved, viewerId, authz } = await loadDocument(handle, slug);
  const loadedAt = performance.now();
  if (resolved.redirect) {
    permanentRedirect(resolved.redirect.url);
  }
  if (!resolved.document || !authz) {
    requireSignInFor(viewerId, documentPath(handle, slug));
    return <NotFoundView />;
  }

  let data: Awaited<ReturnType<typeof getDocumentContent>>;
  let threads: CommentThread[];
  try {
    [data, threads] = await Promise.all([
      loadContent(handle, slug),
      listComments(viewerId, resolved.document.id, { authorized: true }),
    ]);
  } catch {
    requireSignInFor(viewerId, documentPath(handle, slug));
    return <NotFoundView />;
  }

  const contentAt = performance.now();
  const { document: doc, revision, content, role } = data;
  const backTo = `/@${handle}/${slug}`;
  const canComment = role !== null && roleAllows(role, "comment");
  const canWrite = role !== null && roleAllows(role, "write");
  const canManage = role !== null && roleAllows(role, "manage");

  const { inline, detached } = partitionThreads(threads, doc.headRevision);
  const resolvedThreads = threads.filter((t) => t.root.resolvedAt !== null);
  const query = await searchParams;
  const showResolved = query.show === "resolved";
  const notice = noticeFrom(query);
  // After posting a comment or reply the redirect carries ?open=<thread id>
  // so the reader lands with their thread's card already open.
  const openThreadId = typeof query.open === "string" ? query.open : null;

  // "Show changes" (?changes=on, or ?changes=N to compare with revision N;
  // links always carry a value — an empty ?changes can be dropped in
  // transit on production): the
  // current revision with proof marks against an earlier one. While it's on,
  // comment highlights and the composer step aside so the two kinds of marks
  // never overlap.
  const changesParam = query.changes;
  const showChanges = changesParam !== undefined && doc.headRevision > 1;
  const requestedFrom =
    typeof changesParam === "string" && /^\d+$/.test(changesParam)
      ? Number(changesParam)
      : doc.headRevision - 1;
  const fromRevision =
    requestedFrom >= 1 && requestedFrom < doc.headRevision
      ? requestedFrom
      : doc.headRevision - 1;
  let marks: ChangeMarks | null = null;
  let changesUnavailable: string | null = null;
  if (showChanges) {
    try {
      const earlier = await getDocumentContent(viewerId, doc.id, fromRevision);
      marks = changeMarks(earlier.content, content);
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      changesUnavailable = err.message;
    }
  }

  const highlights: CommentHighlight[] = inline.map((t) => {
    const a = t.anchor as NonNullable<CommentThread["anchor"]>;
    const start = a.currentOffset as number;
    return {
      id: t.root.id,
      start,
      end: start + (a.currentLength ?? a.quote.length),
      status: a.status as "anchored" | "drifted",
    };
  });
  const threadById = new Map(inline.map((t) => [t.root.id, t]));

  // The project apparatus is members-only: link-access readers never learn
  // where a document is filed. The circulation list itself is the OWNER's
  // apparatus — members see the project link, not each other. These queries
  // don't depend on the render, so they run alongside it.
  const isOwner = viewerId === doc.ownerId;

  // Count the read after the response is sent — never the owner's own
  // visits, never link unfurlers or crawlers.
  const userAgent = (await headers()).get("user-agent");
  // "Changed since you last opened it": read the previous visit before this
  // one is recorded. Owners count too; bots and unfurlers never do.
  const tracksSeen =
    viewerId !== null && role !== null && !isLikelyBot(userAgent);
  const lastSeen = tracksSeen
    ? await getLastSeenRevision(doc.id, viewerId)
    : null;
  if (tracksSeen) {
    after(() =>
      recordSeenRevision(doc.id, viewerId, doc.headRevision).catch((err) =>
        console.error(`last seen for ${doc.id} failed`, err),
      ),
    );
  }
  if (!isOwner && !isLikelyBot(userAgent)) {
    after(() =>
      recordView(doc.id).catch((err) =>
        console.error(`view count for ${doc.id} failed`, err),
      ),
    );
    // A member is someone the document was shared with by name: their
    // opens are a read receipt, not just a count.
    if (viewerId && role !== null) {
      after(() =>
        recordRead(doc.id, { userId: viewerId }).catch((err) =>
          console.error(`read receipt for ${doc.id} failed`, err),
        ),
      );
    }
  }

  // Approvals are opt-in: a document with review_state null shows nothing
  // of them, except the "Request review" line for an owner or editor whose
  // owner's plan could turn them on. The state itself is members-only.
  const reviewOn = doc.reviewState !== null && role !== null;
  const [rendered, project, members, inheritedAll, views, review, approvalsOk] =
    await Promise.all([
      marks
        ? renderDocumentChanges(
            doc.id,
            revision.revision,
            fromRevision,
            content,
            marks,
          )
        : renderDocument(doc.id, revision.revision, content, highlights),
      role !== null
        ? db.query.projects.findFirst({
            where: eq(projects.id, doc.projectId),
            columns: { id: true, name: true },
          })
        : null,
      isOwner
        ? db
            .select({
              handle: users.handle,
              displayName: users.displayName,
              role: documentMembers.role,
            })
            .from(documentMembers)
            .innerJoin(users, eq(documentMembers.userId, users.id))
            .where(eq(documentMembers.documentId, doc.id))
        : [],
      isOwner
        ? db
            .select({ handle: users.handle, role: projectMembers.role })
            .from(projectMembers)
            .innerJoin(users, eq(projectMembers.userId, users.id))
            .where(eq(projectMembers.projectId, doc.projectId))
        : [],
      // The owner's apparatus only, and only on plans with view counts.
      isOwner
        ? getEntitlements(doc.ownerId).then(async (ent) => ({
            totals: ent.viewCounts ? await viewTotals(doc.id) : null,
            named: ent.readReceipts ? await countReadReceipts(doc.id) : null,
          }))
        : null,
      reviewOn
        ? getReviewState(viewerId, doc.id, { document: doc, role })
        : null,
      canWrite
        ? getEntitlements(doc.ownerId).then((ent) => ent.approvals)
        : false,
    ]);
  const enabledReview =
    review?.enabled === true
      ? (review as Extract<ReviewSummary, { enabled: true }>)
      : null;
  logSlowRender(`/@${handle}/${slug}`, {
    load: loadedAt - startedAt,
    content: contentAt - loadedAt,
    render: performance.now() - contentAt,
  });
  const { html, strippedId } = stripLeadingDuplicateTitle(
    rendered.html,
    doc.title,
  );
  const toc = rendered.toc.filter((entry) => entry.id !== strippedId);
  const parts = splitBySlots(html);

  const memberHandles = new Set(members.map((m) => m.handle));
  const inherited = inheritedAll.filter((m) => !memberHandles.has(m.handle));

  const isAgent = revision.authorKind === "agent";
  // Structured data for search engines, on indexable guides only. A data
  // block, not a script: the read view's CSP never executes it.
  // An indexed guide links on to a few others, so no guide is a dead end.
  const indexed = isIndexable(doc, handle);
  const relatedGuides = indexed
    ? (await listIndexableDocumentsSafe())
        .filter((g) => g.id !== doc.id)
        .slice(0, 3)
    : [];
  const pageUrl = `${SITE_URL}/@${handle}/${slug}`;
  const articleLd = indexed
    ? jsonLd({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "Article",
            headline: doc.title,
            url: pageUrl,
            image: `${SITE_URL}/og/guide/${slug}`,
            datePublished: doc.createdAt.toISOString(),
            dateModified: doc.updatedAt.toISOString(),
            author: { "@type": "Organization", name: SITE_NAME, url: SITE_URL },
            publisher: {
              "@type": "Organization",
              name: SITE_NAME,
              url: SITE_URL,
            },
          },
          // Mirrors the visible trail: Offprint › Guides › this guide.
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              {
                "@type": "ListItem",
                position: 1,
                name: SITE_NAME,
                item: SITE_URL,
              },
              {
                "@type": "ListItem",
                position: 2,
                name: "Guides",
                item: `${SITE_URL}/guides`,
              },
              {
                "@type": "ListItem",
                position: 3,
                name: doc.title,
                item: pageUrl,
              },
            ],
          },
        ],
      })
    : null;
  const updated = doc.updatedAt.toISOString().slice(0, 10);

  return (
    <div className="doc-shell flex-1" id="top">
      <div className="press-rail" aria-hidden="true" />
      {/* The radio group's "nothing open" member — the × labels and the
          outside-click handler both land here, closing whichever card is
          open. Radios make open state exclusive with zero JS. */}
      <input
        type="radio"
        name="cmt-open"
        id="chk-none"
        className="cmt-check cmt-check-fixed"
        defaultChecked={!openThreadId}
        aria-hidden="true"
        tabIndex={-1}
      />
      {/* The trail back through project and dashboard is members-only —
          link readers see only the sheet's own address, except on an indexed
          guide, which sits under Guides for everyone. */}
      <TopBar
        crumbs={[
          ...(project
            ? [
                { label: "Dashboard", href: "/dashboard" },
                { label: project.name, href: `/projects/${project.id}` },
              ]
            : indexed
              ? [{ label: "Guides", href: "/guides" }]
              : []),
          { label: doc.title },
        ]}
      />
      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-12 px-6 py-12 lg:grid-cols-[1fr_14rem]">
        {/* relative: the positioning context for floating comment cards. */}
        <article className="relative min-w-0">
          {articleLd ? (
            <script
              type="application/ld+json"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD with `<` escaped by jsonLd()
              dangerouslySetInnerHTML={{ __html: articleLd }}
            />
          ) : null}
          <div>
            <h1 className="doc-title text-4xl leading-tight font-medium tracking-tight text-balance">
              {doc.title}
            </h1>

            {/* The imprint line: provenance is the ornament. */}
            <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-faint">
              {/* The revision badge: its ink says who set it (agent or hand),
                  and it opens the history. */}
              <a
                href={`${backTo}/history`}
                className={`mark ${isAgent ? "mark-agent" : "mark-human"}`}
                title="Revision history"
              >
                Rev {doc.headRevision}
              </a>
              {revision.oauthClientName ? (
                <span>via {revision.oauthClientName}</span>
              ) : null}
              <AgentTag
                agentId={revision.agentId}
                agentHandle={revision.agentHandle}
              />
              <span>{updated}</span>
              {role !== null && doc.visibility === "private" ? (
                <span>Private</span>
              ) : null}
            </p>

            {notice ? <p className="margin-note mt-4">{notice}</p> : null}

            {lastSeen !== null &&
            lastSeen < doc.headRevision &&
            !showChanges ? (
              <p className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-md border border-rule bg-shade px-4 py-3 text-sm">
                <span>
                  {doc.headRevision - lastSeen === 1
                    ? "1 new revision"
                    : `${doc.headRevision - lastSeen} new revisions`}{" "}
                  since you last opened this page.
                </span>
                <span className="flex items-baseline gap-4">
                  <a
                    href={`${backTo}?changes=${lastSeen}`}
                    className="pencil-link"
                  >
                    Show changes
                  </a>
                  {/* This render already recorded the visit, so reloading the
                      plain page is how the notice is dismissed. */}
                  <a href={backTo} className="pencil-link">
                    View
                  </a>
                </span>
              </p>
            ) : null}

            {enabledReview ? (
              <ReviewPanel
                review={enabledReview}
                documentId={doc.id}
                backTo={backTo}
                headRevision={doc.headRevision}
                canApprove={role !== null && roleAllows(role, "approve")}
                canRequest={canWrite && approvalsOk}
                canDisable={canManage}
              />
            ) : null}

            {/* Touch screens comment by tapping a block (the script's tap
                flow); the hint shows only where that flow runs. */}
            {canComment && !showChanges ? (
              <p className="margin-note tap-hint mt-4">
                Tap a paragraph to comment on it.
              </p>
            ) : null}

            {showChanges ? (
              <div className="changes-banner mt-6">
                {marks ? (
                  <>
                    {/* Which revisions, then the counts — a reader
                        should see the comparison at a glance. */}
                    <p className="font-semibold">
                      Revision {doc.headRevision} vs Revision {fromRevision}
                    </p>
                    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-faint">
                      {marks.blocksChanged === 0 ? (
                        <span>No changes to the text</span>
                      ) : (
                        <>
                          <span>
                            {marks.blocksChanged} passage
                            {marks.blocksChanged === 1 ? "" : "s"} changed
                          </span>
                          <span>+{marks.wordsAdded} words</span>
                          <span>−{marks.wordsRemoved} words</span>
                        </>
                      )}
                    </p>
                    <ChangeLegend
                      authorKind={isAgent ? "agent" : "human"}
                      view="marked"
                    />
                  </>
                ) : (
                  <p>{changesUnavailable}</p>
                )}
                {/* The way back out, now that the imprint line has no toggle. */}
                <a href={backTo} className="pencil-link mt-2 inline-block">
                  Hide changes
                </a>
              </div>
            ) : null}

            {/* The matter, with comment highlights woven in: each mark labels
              the hidden checkbox before its card, so opening a thread is a
              scroll-free toggle. data-commentable scopes the members-only
              selection script. */}
            <div
              className={`prose-doc mt-10${
                marks
                  ? ` changes-on ${isAgent ? "changes-agent" : "changes-human"}`
                  : ""
              }`}
              {...(marks ? {} : { "data-commentable": "1" })}
            >
              {parts.map((part, i) => {
                const thread = part.slotId
                  ? threadById.get(part.slotId)
                  : undefined;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: chunks are a stable in-order slicing of one HTML string
                  <Fragment key={i}>
                    <div
                      className="contents"
                      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by rehype-sanitize with a strict allowlist (SPEC §8)
                      dangerouslySetInnerHTML={{ __html: part.html }}
                    />
                    {thread ? (
                      <>
                        <input
                          type="radio"
                          name="cmt-open"
                          id={`chk-${thread.root.id}`}
                          className="cmt-check"
                          defaultChecked={thread.root.id === openThreadId}
                          aria-label="Open comment"
                        />
                        <CommentCard
                          thread={thread}
                          viewerId={viewerId}
                          canComment={canComment}
                          canWrite={canWrite}
                          backTo={backTo}
                        />
                      </>
                    ) : null}
                  </Fragment>
                );
              })}
            </div>
          </div>

          <DetachedComments
            threads={showChanges ? [] : detached}
            viewerId={viewerId}
            canComment={canComment}
            canWrite={canWrite}
            backTo={backTo}
          />

          <ResolvedComments
            threads={showChanges ? [] : resolvedThreads}
            viewerId={viewerId}
            canWrite={canWrite}
            backTo={backTo}
            open={showResolved}
          />

          {indexed ? (
            <nav
              aria-label="More guides"
              className="mt-12 border-t border-rule pt-6"
            >
              <p className="slug">More guides</p>
              <ul className="mt-3 flex flex-col gap-2">
                {relatedGuides.map((g) => (
                  <li key={g.id}>
                    <a href={indexablePath(g.slug)} className="pencil-link">
                      {g.title}
                    </a>
                  </li>
                ))}
                <li>
                  <a href="/guides" className="pencil-link">
                    All guides
                  </a>
                </li>
              </ul>
            </nav>
          ) : null}

          {/* Colophon: the address and the reader's recourse. */}
          <footer className="mt-6 px-1">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="slug">
                <span className="normal-case tracking-normal">
                  /@{handle}/{slug}
                </span>
              </p>
              <form action={reportDocument} className="flex items-center gap-2">
                <input type="hidden" name="document_id" value={doc.id} />
                <input type="hidden" name="back_to" value={backTo} />
                <label className="slug" htmlFor="report-reason">
                  Report this document
                </label>
                <select
                  id="report-reason"
                  name="reason"
                  className="ruled-input text-xs"
                >
                  <option value="spam">spam</option>
                  <option value="phishing">phishing</option>
                  <option value="malware">malware</option>
                  <option value="harassment">harassment</option>
                  <option value="other">other</option>
                </select>
                <button type="submit" className="stamp stamp-small">
                  Report
                </button>
              </form>
            </div>
          </footer>
        </article>

        {/* The margin: the reading apparatus lives beside the matter. */}
        <aside className="hidden lg:block">
          <div className="margin-rail flex flex-col gap-8">
            {toc.length > 1 ? (
              <RailSection label="Contents" as="nav" aria-label="Contents">
                {toc.map((entry) => (
                  <a
                    key={entry.id}
                    href={`#${entry.id}`}
                    className="text-faint hover:text-ink"
                    style={{ paddingLeft: `${(entry.depth - 1) * 0.75}rem` }}
                  >
                    {entry.text}
                  </a>
                ))}
              </RailSection>
            ) : null}

            <RailSection label="History">
              {/* A single revision has no history worth opening. */}
              {doc.headRevision > 1 ? (
                <>
                  <a
                    href={`${backTo}?changes=on`}
                    className="pencil-link self-start"
                  >
                    Show latest changes
                  </a>
                  <a
                    href={`${backTo}/history`}
                    className="pencil-link self-start"
                  >
                    {doc.headRevision} revisions on file
                  </a>
                </>
              ) : (
                <span>1 revision on file</span>
              )}
            </RailSection>

            {isOwner ? (
              <RailSection label="Readers">
                {views?.totals ? (
                  <span>
                    {views.totals.last30.toLocaleString()} view
                    {views.totals.last30 === 1 ? "" : "s"} in 30 days
                    {views.totals.allTime !== views.totals.last30
                      ? ` · ${views.totals.allTime.toLocaleString()} all time`
                      : ""}
                  </span>
                ) : (
                  <a
                    href="/settings/billing"
                    className="pencil-link self-start"
                  >
                    See view counts with Pro
                  </a>
                )}
                {views?.named ? (
                  <a
                    href={`${backTo}/share#readers`}
                    className="pencil-link self-start"
                  >
                    Opened by {views.named}{" "}
                    {views.named === 1 ? "person" : "people"}
                  </a>
                ) : null}
              </RailSection>
            ) : null}

            {canWrite && approvalsOk && doc.reviewState === null ? (
              <RailSection label="Review">
                <RequestReviewForm documentId={doc.id} backTo={backTo} />
              </RailSection>
            ) : null}

            {/* Only those who can manage access see the way to it. */}
            {canManage ? (
              <RailSection label="Settings">
                <a href={`${backTo}/share`} className="pencil-link self-start">
                  Visibility, sharing and address
                </a>
              </RailSection>
            ) : null}

            {inline.length > 0 || resolvedThreads.length > 0 ? (
              <RailSection label="Comments">
                {inline.length > 0 ? (
                  <span>{inline.length} in the margins</span>
                ) : null}
                {resolvedThreads.length > 0 ? (
                  <a
                    href={`${backTo}?show=resolved#resolved`}
                    className="pencil-link self-start"
                  >
                    {resolvedThreads.length} resolved
                  </a>
                ) : null}
              </RailSection>
            ) : null}

            {project ? (
              <RailSection label="Project">
                <a
                  href={`/projects/${project.id}`}
                  className="pencil-link self-start"
                >
                  {project.name}
                </a>
              </RailSection>
            ) : null}

            {isOwner && members.length + inherited.length > 0 ? (
              <RailSection label="Shared with">
                {members.map((m) => (
                  <p key={m.handle} className="flex justify-between gap-2">
                    <span className="truncate">@{m.handle}</span>
                    <span className="text-faint">{m.role}</span>
                  </p>
                ))}
                {inherited.map((m) => (
                  <p key={m.handle} className="flex justify-between gap-2">
                    <span className="truncate">@{m.handle}</span>
                    <span className="text-faint">{m.role} · project</span>
                  </p>
                ))}
              </RailSection>
            ) : null}
          </div>
        </aside>
      </div>
      {canComment && !showChanges ? (
        <>
          <CommentComposer documentId={doc.id} backTo={backTo} />
          <script
            // biome-ignore lint/security/noDangerouslySetInnerHtml: first-party static script, admitted by CSP hash (proxy.ts); the test pins hash to content
            dangerouslySetInnerHTML={{ __html: COMMENT_SELECT_JS }}
          />
        </>
      ) : null}
    </div>
  );
}
