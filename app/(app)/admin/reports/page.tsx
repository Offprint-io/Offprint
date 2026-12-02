import { desc, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { relativeTime } from "@/app/components/format";
import { db } from "@/lib/db/client";
import { abuseReports, documents, users } from "@/lib/db/schema";
import { resolveReportAction, suspendOwnerAction } from "../actions";

export const metadata: Metadata = {
  title: "Reports · Admin · Offprint",
  robots: { index: false, follow: false },
};

export default async function AdminReportsPage() {
  const reports = await db
    .select({
      report: abuseReports,
      docTitle: documents.title,
      docSlug: documents.slug,
      docVisibility: documents.visibility,
      ownerId: documents.ownerId,
      ownerHandle: users.handle,
      ownerSuspendedAt: users.suspendedAt,
    })
    .from(abuseReports)
    .innerJoin(documents, eq(abuseReports.documentId, documents.id))
    .innerJoin(users, eq(documents.ownerId, users.id))
    .where(isNull(abuseReports.resolvedAt))
    .orderBy(desc(abuseReports.createdAt))
    .limit(100);

  return (
    <>
      <p className="text-sm text-faint">
        {reports.length} open report{reports.length === 1 ? "" : "s"}
      </p>
      {reports.length === 0 ? (
        <div className="empty-card mt-4 p-10 text-center text-sm text-faint">
          Nothing waiting. Good.
        </div>
      ) : (
        <div className="card card-flush mt-4">
          {reports.map((r) => (
            <div key={r.report.id} className="card-row flex-wrap items-start">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="mark mark-agent">{r.report.reason}</span>
                  <a
                    href={`/@${r.ownerHandle}/${r.docSlug}`}
                    className="pencil-link font-medium"
                  >
                    {r.docTitle}
                  </a>
                  <span className="text-sm text-faint">
                    by @{r.ownerHandle}
                    {r.ownerSuspendedAt ? " · suspended" : ""}
                  </span>
                </p>
                {r.report.detail ? (
                  <p className="mt-2 max-w-[60ch] text-[0.95rem] italic text-faint">
                    “{r.report.detail}”
                  </p>
                ) : null}
                <p className="mt-1.5 text-sm text-faint">
                  {relativeTime(r.report.createdAt)}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <form action={resolveReportAction}>
                  <input type="hidden" name="report_id" value={r.report.id} />
                  <button type="submit" className="stamp stamp-small">
                    Resolve
                  </button>
                </form>
                {!r.ownerSuspendedAt ? (
                  <form action={suspendOwnerAction}>
                    <input type="hidden" name="report_id" value={r.report.id} />
                    <input type="hidden" name="owner_id" value={r.ownerId} />
                    <button
                      type="submit"
                      className="stamp stamp-small stamp-danger"
                    >
                      Suspend owner
                    </button>
                  </form>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
