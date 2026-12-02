import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { AgentTag } from "@/app/components/agent-tag";
import { ChangeLegend } from "@/app/components/change-legend";
import { NotFoundView } from "@/app/components/not-found-view";
import { SideBySide } from "@/app/components/side-by-side";
import { TopBar } from "@/app/components/top-bar";
import { documentPath, requireSignInFor } from "@/lib/access";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { changeMarks, diffMarkdown } from "@/lib/diff";
import { getDocumentContent, resolveByHandleAndSlug } from "@/lib/documents";
import { renderDocumentChanges } from "@/lib/markdown/render";
import { stripLeadingDuplicateTitle } from "@/lib/markdown/strip-title";
import { ToolError } from "@/lib/mcp/errors";
import { getViewerUserId } from "@/lib/viewer";

type Params = { handle: string; slug: string; rev: string };

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// What changed in one revision: compared with the revision before it, or
// with any earlier one via ?from=N. Readers who can open the document can see
// its changes; revisions older than the owner's plan keeps are refused by
// getDocumentContent, exactly as on the snapshot page.
export default async function RevisionChangesPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<{ from?: string; view?: string }>;
}) {
  const { handle, slug, rev } = await params;
  const { from, view } = await searchParams;
  // Two ways to read the same changes: marked up on the newer revision, or
  // before and after side by side.
  const sideBySide = view === "side";
  const to = Number.parseInt(rev, 10);
  if (!Number.isInteger(to) || to < 1) notFound();
  const fromRequested = from === undefined ? to - 1 : Number.parseInt(from, 10);
  if (!Number.isInteger(fromRequested) || fromRequested >= to) notFound();

  const [resolved, viewerId] = await Promise.all([
    resolveByHandleAndSlug(handle, slug),
    getViewerUserId(),
  ]);
  const here = documentPath(handle, slug, `/history/${rev}/changes`);
  if (resolved.redirect) {
    permanentRedirect(`${resolved.redirect.url}/history/${rev}/changes`);
  }
  if (!resolved.document) {
    requireSignInFor(viewerId, here);
    return <NotFoundView />;
  }

  let after: Awaited<ReturnType<typeof getDocumentContent>>;
  try {
    after = await getDocumentContent(viewerId, resolved.document.id, to);
  } catch {
    requireSignInFor(viewerId, here);
    return <NotFoundView />;
  }
  const { document: doc, revision } = after;
  const base = `/@${handle}/${slug}`;

  // The earlier side may be outside the plan's history; say so instead of
  // failing the page.
  let before: Awaited<ReturnType<typeof getDocumentContent>> | null = null;
  let unavailable: string | null = null;
  if (fromRequested >= 1) {
    try {
      before = await getDocumentContent(viewerId, doc.id, fromRequested);
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      unavailable = err.message;
    }
  }

  const diff = before ? changeMarks(before.content, after.content) : null;
  const pairs =
    before && sideBySide
      ? diffMarkdown(before.content, after.content, { readable: true })
      : null;
  const viewHref = (v: "marked" | "side") =>
    `${base}/history/${to}/changes?from=${fromRequested}${v === "side" ? "&view=side" : ""}`;
  const rendered =
    before && diff && !sideBySide
      ? await renderDocumentChanges(
          doc.id,
          to,
          fromRequested,
          after.content,
          diff,
        )
      : null;
  const changedHtml = rendered
    ? stripLeadingDuplicateTitle(rendered.html, revision.title).html
    : null;
  const author = revision.authorUserId
    ? await db.query.users.findFirst({
        where: eq(users.id, revision.authorUserId),
        columns: { handle: true },
      })
    : null;
  const isAgent = revision.authorKind === "agent";
  const titleChanged = before && before.revision.title !== revision.title;

  return (
    <main className="doc-shell flex-1">
      <div className="press-rail" aria-hidden="true" />
      <TopBar
        crumbs={[
          { label: doc.title, href: base },
          { label: "History", href: `${base}/history` },
          { label: `Rev ${to}`, href: `${base}/history/${to}` },
          { label: "Changes" },
        ]}
      />

      {/* Side by side needs the full width; marked up keeps a margin for its
          notes. */}
      <div
        className={`mx-auto grid grid-cols-1 gap-12 px-6 py-12 ${
          sideBySide ? "max-w-6xl" : "max-w-5xl lg:grid-cols-[1fr_14rem]"
        }`}
      >
        <article className="min-w-0">
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <a href={`${base}/history/${to}`} className="pencil-link">
              Read revision {to}
            </a>
            {to > 2 ? (
              <a
                href={`${base}/history/${to - 1}/changes`}
                className="pencil-link"
              >
                Previous changes
              </a>
            ) : null}
            {to < doc.headRevision ? (
              <a
                href={`${base}/history/${to + 1}/changes`}
                className="pencil-link"
              >
                Next changes
              </a>
            ) : null}
            <a href={`${base}/history`} className="pencil-link">
              All revisions
            </a>
          </p>
          <p className="slug mt-8">
            Rev {fromRequested >= 1 ? fromRequested : "—"} → Rev {to}
          </p>
          <h1 className="doc-title mt-3 text-[1.875rem] leading-tight font-semibold tracking-tight text-balance">
            Changes in revision {to}
          </h1>

          {/* Who made this revision: the provenance the diff is coloured by. */}
          <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-faint">
            <span className={`mark ${isAgent ? "mark-agent" : "mark-human"}`}>
              {isAgent ? "Set by agent" : "Set by hand"}
            </span>
            <span>{author ? `@${author.handle}` : "unknown"}</span>
            {revision.oauthClientName ? (
              <span>via {revision.oauthClientName}</span>
            ) : null}
            <AgentTag
              agentId={revision.agentId}
              agentHandle={revision.agentHandle}
            />
            {revision.model || revision.harness ? (
              <span>
                {[revision.model, revision.harness && `in ${revision.harness}`]
                  .filter(Boolean)
                  .join(" ")}
              </span>
            ) : null}
            <span>
              {revision.createdAt
                .toISOString()
                .slice(0, 16)
                .replace("T", " · ")}
            </span>
          </p>
          {revision.changeNote ? (
            <p className="margin-note mt-3">“{revision.changeNote}”</p>
          ) : null}
          {revision.stepSummary ? (
            <p className="mt-2 text-sm text-faint">
              Step: {revision.stepSummary}
            </p>
          ) : null}

          {to === 1 ? (
            <p className="mt-8 text-faint">
              This is the first revision, so there is nothing earlier to compare
              it with.{" "}
              <a href={`${base}/history/1`} className="pencil-link">
                Read revision 1
              </a>
            </p>
          ) : unavailable ? (
            <p className="mt-8 text-faint">{unavailable}</p>
          ) : diff ? (
            <>
              <p className="mt-8 flex flex-wrap gap-x-5 gap-y-1 text-sm text-faint">
                <span>
                  {diff.blocksChanged} passage
                  {diff.blocksChanged === 1 ? "" : "s"} changed
                </span>
                <span>+{diff.wordsAdded} words</span>
                <span>−{diff.wordsRemoved} words</span>
                {titleChanged ? (
                  <span>Title was “{before?.revision.title}”</span>
                ) : null}
              </p>
              <nav
                aria-label="View"
                className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm"
              >
                <a
                  href={viewHref("marked")}
                  className={sideBySide ? "pencil-link" : "font-semibold"}
                  aria-current={sideBySide ? undefined : "page"}
                >
                  Marked up
                </a>
                <a
                  href={viewHref("side")}
                  className={sideBySide ? "font-semibold" : "pencil-link"}
                  aria-current={sideBySide ? "page" : undefined}
                >
                  Before and after
                </a>
              </nav>
              <ChangeLegend
                authorKind={isAgent ? "agent" : "human"}
                view={sideBySide ? "side" : "marked"}
              />
              <div className="mt-6">
                {diff.blocksChanged === 0 ? (
                  <p className="text-faint">
                    The text is identical to revision {fromRequested}.
                    {titleChanged
                      ? ` The title changed from “${before?.revision.title}”.`
                      : ""}
                    {before?.revision.visibility !== revision.visibility
                      ? ` Visibility: ${before?.revision.visibility} → ${revision.visibility}.`
                      : ""}
                  </p>
                ) : pairs ? (
                  <SideBySide
                    blocks={pairs.blocks}
                    authorKind={isAgent ? "agent" : "human"}
                    fromRevision={fromRequested}
                    toRevision={to}
                  />
                ) : (
                  <div
                    className={`prose-doc changes-on ${isAgent ? "changes-agent" : "changes-human"}`}
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by rehype-sanitize with a strict allowlist (SPEC §8); change marks are trusted nodes added after it
                    dangerouslySetInnerHTML={{ __html: changedHtml ?? "" }}
                  />
                )}
              </div>
            </>
          ) : null}
        </article>
      </div>
    </main>
  );
}
