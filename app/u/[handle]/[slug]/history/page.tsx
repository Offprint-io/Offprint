import { and, desc, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";
import { AgentTag } from "@/app/components/agent-tag";
import { NotFoundView } from "@/app/components/not-found-view";
import { RailSection } from "@/app/components/rail-section";
import { TopBar } from "@/app/components/top-bar";
import { documentPath, requireSignInFor } from "@/lib/access";
import { db } from "@/lib/db/client";
import { documentMembers, revisions, users } from "@/lib/db/schema";
import { getDocumentContent, resolveByHandleAndSlug } from "@/lib/documents";
import { hiddenRevisionCount } from "@/lib/history";
import { renderDocument } from "@/lib/markdown/render";
import { stripLeadingDuplicateTitle } from "@/lib/markdown/strip-title";
import { getViewerUserId } from "@/lib/viewer";

type Params = { handle: string; slug: string };

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function HistoryPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { handle, slug } = await params;
  const [resolved, viewerId] = await Promise.all([
    resolveByHandleAndSlug(handle, slug),
    getViewerUserId(),
  ]);
  if (resolved.redirect) {
    permanentRedirect(`${resolved.redirect.url}/history`);
  }
  if (!resolved.document) {
    requireSignInFor(viewerId, documentPath(handle, slug, "/history"));
    return <NotFoundView />;
  }

  let data: Awaited<ReturnType<typeof getDocumentContent>>;
  try {
    data = await getDocumentContent(viewerId, resolved.document.id);
  } catch {
    requireSignInFor(viewerId, documentPath(handle, slug, "/history"));
    return <NotFoundView />;
  }

  // The document's own contents, for the margin rail — anchors point back
  // into the document page.
  const rendered = await renderDocument(
    data.document.id,
    data.revision.revision,
    data.content,
  );
  const { strippedId } = stripLeadingDuplicateTitle(
    rendered.html,
    data.document.title,
  );
  const toc = rendered.toc.filter((entry) => entry.id !== strippedId);

  const members = await db
    .select({ handle: users.handle, role: documentMembers.role })
    .from(documentMembers)
    .innerJoin(users, eq(documentMembers.userId, users.id))
    .where(eq(documentMembers.documentId, resolved.document.id));

  const rows = await db
    .select({ revision: revisions, authorHandle: users.handle })
    .from(revisions)
    .leftJoin(users, eq(revisions.authorUserId, users.id))
    .where(
      and(
        eq(revisions.documentId, resolved.document.id),
        isNull(revisions.deletedAt),
      ),
    )
    .orderBy(desc(revisions.revision));
  const hiddenCount = await hiddenRevisionCount(resolved.document.id);

  return (
    <main className="doc-shell flex-1">
      <div className="press-rail" aria-hidden="true" />
      <TopBar
        crumbs={[
          { label: resolved.document.title, href: `/@${handle}/${slug}` },
          { label: "History" },
        ]}
      />

      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-12 px-6 py-12 lg:grid-cols-[1fr_14rem]">
        <article className="min-w-0">
          <h1 className="doc-title text-[2rem] leading-tight font-semibold tracking-tight">
            {resolved.document.title}
          </h1>
          <p className="app-sub">
            {rows.length} revision{rows.length === 1 ? "" : "s"} on file
            {hiddenCount > 0
              ? ` · ${hiddenCount} earlier revision${hiddenCount === 1 ? "" : "s"} archived`
              : ""}
          </p>

          <ol className="card card-flush mt-6">
            {rows.map(({ revision: rev, authorHandle }, i) => {
              const prev = rows[i + 1]?.revision;
              const delta = prev ? rev.contentBytes - prev.contentBytes : null;
              const isAgent = rev.authorKind === "agent";
              return (
                <li key={rev.id} className="history-row flex items-stretch">
                  <a
                    href={`/@${handle}/${slug}/history/${rev.revision}`}
                    className="card-row min-w-0 flex-1 items-start"
                  >
                    <span
                      className={`tile-icon flex-col leading-none ${isAgent ? "" : "tile-icon-human"}`}
                      role="img"
                      aria-label={`Revision ${rev.revision}`}
                    >
                      <span className="text-[0.5rem] font-semibold tracking-wider uppercase opacity-70">
                        Rev
                      </span>
                      <span className="mt-0.5 text-[0.95rem] font-bold tabular-nums">
                        {rev.revision}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <span
                          className={`mark ${isAgent ? "mark-agent" : "mark-human"}`}
                        >
                          {isAgent ? "Agent" : "Human"}
                        </span>
                        <span className="text-[0.95rem] font-medium">
                          {authorHandle ? `@${authorHandle}` : "unknown"}
                        </span>
                        {rev.oauthClientName ? (
                          <span className="text-sm text-faint">
                            via {rev.oauthClientName}
                          </span>
                        ) : null}
                        <AgentTag
                          agentId={rev.agentId}
                          agentHandle={rev.agentHandle}
                          className="text-sm text-faint"
                        />
                        {/* Model and harness, as the agent reported them. */}
                        {rev.model || rev.harness ? (
                          <span className="text-sm text-faint">
                            {[rev.model, rev.harness && `in ${rev.harness}`]
                              .filter(Boolean)
                              .join(" ")}
                          </span>
                        ) : null}
                      </span>
                      {rev.changeNote ? (
                        <span className="mt-1.5 block text-[0.95rem] italic text-faint">
                          “{rev.changeNote}”
                        </span>
                      ) : null}
                      {rev.stepSummary ? (
                        <span className="mt-1.5 block text-sm text-faint">
                          Step: {rev.stepSummary}
                        </span>
                      ) : null}
                      <span className="mt-1.5 flex flex-wrap gap-x-4 text-sm text-faint">
                        <span>
                          {rev.createdAt
                            .toISOString()
                            .slice(0, 16)
                            .replace("T", " · ")}
                        </span>
                        <span>
                          {delta !== null
                            ? `${delta >= 0 ? "+" : ""}${delta} bytes`
                            : `${rev.contentBytes} bytes`}
                        </span>
                        {rev.agentSessionId ? (
                          <span>session {rev.agentSessionId}</span>
                        ) : null}
                      </span>
                    </span>
                  </a>
                  {/* Beside the row, not inside it: links can't nest. */}
                  {rev.revision > 1 ? (
                    <a
                      href={`/@${handle}/${slug}/history/${rev.revision}/changes`}
                      className="pencil-link shrink-0 self-center px-5 text-sm"
                    >
                      Changes
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </article>

        {/* The margin: same apparatus as the document page. */}
        <aside className="hidden lg:block">
          <div className="margin-rail flex flex-col gap-8">
            {toc.length > 0 ? (
              <RailSection label="Contents" as="nav" aria-label="Contents">
                {toc.map((entry) => (
                  <a
                    key={entry.id}
                    href={`/@${handle}/${slug}#${entry.id}`}
                    className="text-faint hover:text-ink"
                    style={{ paddingLeft: `${(entry.depth - 1) * 0.75}rem` }}
                  >
                    {entry.text}
                  </a>
                ))}
              </RailSection>
            ) : null}

            {members.length > 0 ? (
              <RailSection label="Shared with">
                {members.map((m) => (
                  <p key={m.handle} className="flex justify-between gap-2">
                    <span className="truncate">@{m.handle}</span>
                    <span className="text-faint">{m.role}</span>
                  </p>
                ))}
              </RailSection>
            ) : null}

            <RailSection label="Document">
              <a
                href={`/@${handle}/${slug}`}
                className="pencil-link self-start"
              >
                Back to the document
              </a>
            </RailSection>
          </div>
        </aside>
      </div>
    </main>
  );
}
