import { and, count, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { formatBytes, relativeTime } from "@/app/components/format";
import { db } from "@/lib/db/client";
import { documents, projects, users } from "@/lib/db/schema";
import { isIndexable } from "@/lib/indexing";
import { SITE_HANDLE } from "@/lib/site";
import { setDocumentIndexableAction } from "../actions";

export const metadata: Metadata = {
  title: "Documents · Admin · Offprint",
  robots: { index: false, follow: false },
};

const PAGE = 25;

// Metadata only. A private document's title is its owner's content, so the
// list shows it as "Private document" and never links to it; the title search
// likewise only matches unlisted documents. Owner handle, size, revision count
// and dates are shown for everything.
export default async function AdminDocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; vis?: string; page?: string }>;
}) {
  const { q = "", vis = "", page: pageParam } = await searchParams;
  const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);
  const term = q.trim();
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const visibility = vis === "private" || vis === "public" ? vis : "";
  const where = and(
    isNull(documents.deletedAt),
    visibility ? eq(documents.visibility, visibility) : undefined,
    term
      ? or(
          ilike(users.handle, like),
          and(eq(documents.visibility, "public"), ilike(documents.title, like)),
        )
      : undefined,
  );

  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: documents.id,
        title: documents.title,
        slug: documents.slug,
        visibility: documents.visibility,
        indexable: documents.indexable,
        deletedAt: documents.deletedAt,
        revisions: documents.headRevision,
        bytes: documents.contentBytes,
        updatedAt: documents.updatedAt,
        ownerHandle: users.handle,
        project: projects.name,
        comments: sql<number>`(select count(*)::int from comments c where c.document_id = ${documents.id})`,
      })
      .from(documents)
      .innerJoin(users, eq(documents.ownerId, users.id))
      .innerJoin(projects, eq(documents.projectId, projects.id))
      .where(where)
      .orderBy(desc(documents.updatedAt))
      .limit(PAGE + 1)
      .offset((page - 1) * PAGE),
    db
      .select({ n: count() })
      .from(documents)
      .innerJoin(users, eq(documents.ownerId, users.id))
      .where(where),
  ]);
  const hasNext = rows.length > PAGE;
  const shown = rows.slice(0, PAGE);
  const href = (p: number) =>
    `/admin/documents?${new URLSearchParams({
      ...(term ? { q: term } : {}),
      ...(visibility ? { vis: visibility } : {}),
      page: String(p),
    })}`;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-faint">
          {Number(total.n).toLocaleString()} document
          {Number(total.n) === 1 ? "" : "s"}
        </p>
        <form
          action="/admin/documents"
          className="flex flex-wrap items-center gap-2"
        >
          <input
            name="q"
            defaultValue={term}
            placeholder="Search owner or unlisted title"
            aria-label="Search documents"
            className="ruled-input w-60"
          />
          <select
            name="vis"
            defaultValue={visibility}
            aria-label="Visibility"
            className="ruled-input"
          >
            <option value="">All</option>
            <option value="public">Unlisted</option>
            <option value="private">Private</option>
          </select>
          <button type="submit" className="stamp stamp-small">
            Filter
          </button>
        </form>
      </div>

      <div className="card card-flush mt-4 overflow-x-auto">
        <table className="ledger w-full min-w-[46rem] border-collapse">
          <thead>
            <tr>
              <th scope="col">Document</th>
              <th scope="col">Owner</th>
              <th scope="col">Revisions</th>
              <th scope="col">Comments</th>
              <th scope="col">Size</th>
              <th scope="col">Updated</th>
              <th scope="col">Search</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d.id}>
                <td>
                  {d.visibility === "public" ? (
                    <a
                      href={`/@${d.ownerHandle}/${d.slug}`}
                      className="block max-w-[28ch] truncate font-medium hover:underline"
                    >
                      {d.title}
                    </a>
                  ) : (
                    <span className="block font-medium text-faint">
                      Private document
                    </span>
                  )}
                  <span className="block text-sm text-faint">
                    {d.project} ·{" "}
                    {isIndexable(d, d.ownerHandle)
                      ? "indexed"
                      : d.visibility === "public"
                        ? "unlisted"
                        : "private"}
                  </span>
                </td>
                <td className="text-sm">@{d.ownerHandle}</td>
                <td className="num">{d.revisions}</td>
                <td className="num">{d.comments}</td>
                <td className="num text-sm text-faint">
                  {formatBytes(d.bytes)}
                </td>
                <td className="num text-sm text-faint">
                  {relativeTime(d.updatedAt)}
                </td>
                <td>
                  {/* Only the site account's public documents can be
                      indexed (lib/indexing.ts). */}
                  {d.ownerHandle === SITE_HANDLE &&
                  (d.visibility === "public" || d.indexable) ? (
                    <form action={setDocumentIndexableAction}>
                      <input type="hidden" name="document_id" value={d.id} />
                      <input
                        type="hidden"
                        name="indexable"
                        value={d.indexable ? "0" : "1"}
                      />
                      <input type="hidden" name="back_to" value={href(page)} />
                      <button type="submit" className="stamp stamp-small">
                        {d.indexable ? "Unindex" : "Index"}
                      </button>
                    </form>
                  ) : (
                    <span className="text-sm text-faint">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? (
          <p className="p-8 text-center text-sm text-faint">
            No documents found.
          </p>
        ) : null}
      </div>

      <div className="mt-4 flex items-center justify-between text-sm">
        {page > 1 ? (
          <a href={href(page - 1)} className="pencil-link">
            ← Newer
          </a>
        ) : (
          <span />
        )}
        {hasNext ? (
          <a href={href(page + 1)} className="pencil-link">
            Older →
          </a>
        ) : null}
      </div>
    </>
  );
}
