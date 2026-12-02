import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { NotFoundView } from "@/app/components/not-found-view";
import { RailSection } from "@/app/components/rail-section";
import { TopBar } from "@/app/components/top-bar";
import { documentPath, requireSignInFor } from "@/lib/access";
import { getDocumentContent, resolveByHandleAndSlug } from "@/lib/documents";
import { renderDocument } from "@/lib/markdown/render";
import { stripLeadingDuplicateTitle } from "@/lib/markdown/strip-title";
import { getViewerUserId } from "@/lib/viewer";

type Params = { handle: string; slug: string; rev: string };

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function RevisionSnapshotPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { handle, slug, rev } = await params;
  const revisionNumber = Number.parseInt(rev, 10);
  if (!Number.isInteger(revisionNumber) || revisionNumber < 1) {
    notFound();
  }

  const [resolved, viewerId] = await Promise.all([
    resolveByHandleAndSlug(handle, slug),
    getViewerUserId(),
  ]);
  const here = documentPath(handle, slug, `/history/${rev}`);
  if (resolved.redirect) {
    permanentRedirect(`${resolved.redirect.url}/history/${rev}`);
  }
  if (!resolved.document) {
    requireSignInFor(viewerId, here);
    return <NotFoundView />;
  }

  let data: Awaited<ReturnType<typeof getDocumentContent>>;
  try {
    data = await getDocumentContent(
      viewerId,
      resolved.document.id,
      revisionNumber,
    );
  } catch {
    requireSignInFor(viewerId, here);
    return <NotFoundView />;
  }

  const { document: doc, revision, content } = data;
  const rendered = await renderDocument(doc.id, revision.revision, content);
  const { html, strippedId } = stripLeadingDuplicateTitle(
    rendered.html,
    revision.title,
  );
  const toc = rendered.toc.filter((entry) => entry.id !== strippedId);
  const isHead = revision.revision === doc.headRevision;

  return (
    <main className="doc-shell flex-1">
      <div className="press-rail" aria-hidden="true" />
      <TopBar
        crumbs={[
          { label: doc.title, href: `/@${handle}/${slug}` },
          { label: "History", href: `/@${handle}/${slug}/history` },
          { label: `Rev ${revision.revision}` },
        ]}
      />

      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-12 px-6 py-12 lg:grid-cols-[1fr_14rem]">
        <article className="min-w-0">
          <div>
            <p className="mark mark-agent">
              Rev {revision.revision}
              {isHead ? " · current" : ` · now at ${doc.headRevision}`}
            </p>

            <h1 className="doc-title mt-5 text-4xl leading-tight font-medium tracking-tight text-balance">
              {revision.title}
            </h1>
            {!isHead ? (
              <p className="margin-note mt-2">
                An earlier version, kept on file.{" "}
                <a href={`/@${handle}/${slug}`} className="pencil-link">
                  Read the current version
                </a>
                {revision.revision > 1 ? (
                  <>
                    {" · "}
                    <a
                      href={`/@${handle}/${slug}/history/${revision.revision}/changes`}
                      className="pencil-link"
                    >
                      See what changed
                    </a>
                  </>
                ) : null}
              </p>
            ) : null}

            <div
              className="prose-doc mt-10"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by rehype-sanitize with a strict allowlist (SPEC §8)
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </div>
        </article>

        {/* The margin: contents anchor within this snapshot. */}
        <aside className="hidden lg:block">
          <div className="margin-rail flex flex-col gap-8">
            {toc.length > 0 ? (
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
              {revision.revision > 1 ? (
                <a
                  href={`/@${handle}/${slug}/history/${revision.revision}/changes`}
                  className="pencil-link self-start"
                >
                  Changes in this revision
                </a>
              ) : null}
              <a
                href={`/@${handle}/${slug}/history`}
                className="pencil-link self-start"
              >
                All revisions
              </a>
              <a
                href={`/@${handle}/${slug}`}
                className="pencil-link self-start"
              >
                Current version
              </a>
            </RailSection>
          </div>
        </aside>
      </div>
    </main>
  );
}
