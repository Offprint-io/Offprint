import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { relativeTime } from "@/app/components/format";
import { listAuditCredentials, pageAuditEvents } from "@/lib/audit";
import { auditFilterFromParams } from "@/lib/audit-filter";
import { auditToolOptions } from "@/lib/audit-tools";
import { getEntitlements } from "@/lib/entitlements";
import { ensureLocalUser } from "@/lib/viewer";

export const metadata: Metadata = {
  title: "Audit log · Offprint",
  robots: { index: false, follow: false },
};

// "2026-10-12 15:04:05": exact, because an entry is something you go looking
// for in your own logs. The column header says UTC.
function stamp(d: Date): string {
  return d.toISOString().slice(0, 19).replace("T", " ");
}

const FILTER_KEYS = ["credential", "tool", "from", "to", "writes", "failed"];

export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const params = await searchParams;
  const filter = auditFilterFromParams(params);
  const pageParam = Array.isArray(params.page) ? params.page[0] : params.page;

  const [ent, credentials, result] = await Promise.all([
    getEntitlements(user.id),
    listAuditCredentials(user.id),
    pageAuditEvents(user.id, filter, Number.parseInt(pageParam ?? "1", 10)),
  ]);
  const { events, total, page, pageSize, pageCount } = result;
  const tools = auditToolOptions();
  const days = ent.auditDays;

  const query = new URLSearchParams();
  for (const k of FILTER_KEYS) {
    const v = params[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (s) query.set(k, s);
  }
  const filtered = query.size > 0;
  // Links keep the filters; page 1 carries no page parameter.
  const href = (n: number) => {
    const q = new URLSearchParams(query);
    if (n > 1) q.set("page", String(n));
    const qs = q.toString();
    return `/settings/audit-log${qs ? `?${qs}` : ""}`;
  };
  const exportHref = (format: "csv" | "json") => {
    const q = new URLSearchParams(query);
    q.set("format", format);
    return `/settings/audit-log/export?${q}`;
  };
  const first = (page - 1) * pageSize + 1;

  return (
    <main className="app-page">
      <header>
        <p className="text-sm">
          <a href="/settings" className="pencil-link">
            ← Settings
          </a>
        </p>
        <h1 className="app-title mt-3">Audit log</h1>
        <p className="app-sub">
          Every call an API key or connected agent makes on your account: which
          one, what it did, and whether it worked.{" "}
          {days === null
            ? "Kept for as long as your account lives."
            : `Your plan keeps the last ${days} days.`}
        </p>
      </header>

      <div className="mt-8 grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <section className="min-w-0" aria-labelledby="entries-h">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <h2 id="entries-h" className="app-section-title">
              {total} {total === 1 ? "entry" : "entries"}
            </h2>
            {filtered ? (
              <a href="/settings/audit-log" className="pencil-link text-sm">
                Clear filters
              </a>
            ) : null}
          </div>

          <form
            method="get"
            className="mt-4 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2"
          >
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-faint">
                Key or connection
              </span>
              <select
                name="credential"
                defaultValue={filter.credential ?? ""}
                className="ruled-input ruled-input-sm w-full"
              >
                <option value="">All keys and connections</option>
                {credentials.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label} ({c.type === "personal" ? "key" : "connection"})
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-faint">Tool</span>
              <select
                name="tool"
                defaultValue={filter.tool ?? ""}
                className="ruled-input ruled-input-sm w-full"
              >
                <option value="">All tools</option>
                {tools.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-faint">From</span>
              <input
                type="date"
                name="from"
                defaultValue={String(params.from ?? "")}
                className="ruled-input ruled-input-sm w-full"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-faint">To</span>
              <input
                type="date"
                name="to"
                defaultValue={String(params.to ?? "")}
                className="ruled-input ruled-input-sm w-full"
              />
            </label>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm sm:col-span-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  name="writes"
                  value="1"
                  defaultChecked={filter.writesOnly}
                />
                Changes only
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  name="failed"
                  value="1"
                  defaultChecked={filter.failuresOnly}
                />
                Failures only
              </label>
              <button type="submit" className="stamp stamp-small sm:ml-auto">
                Apply
              </button>
            </div>
          </form>

          {events.length ? (
            <div className="card card-flush mt-6 overflow-x-auto">
              <table className="ledger ledger-tight w-full border-collapse text-[0.8rem]">
                <thead>
                  <tr>
                    <th>When (UTC)</th>
                    <th>Key or connection</th>
                    <th>Tool</th>
                    <th>Target</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id}>
                      <td className="whitespace-nowrap align-top">
                        {stamp(e.occurredAt)}
                        <span className="ml-2 text-faint">
                          {relativeTime(e.occurredAt)}
                        </span>
                      </td>
                      <td className="align-top">
                        {e.credentialLabel}
                        <span className="ml-2 text-faint">
                          {e.credentialType === "personal"
                            ? "key"
                            : "connection"}
                        </span>
                      </td>
                      <td className="align-top">
                        <span className="font-mono text-[0.75rem]">
                          {e.tool}
                        </span>
                        <span className="ml-2 text-faint">
                          {e.readOnly ? "read" : "change"}
                        </span>
                      </td>
                      <td className="break-all align-top text-faint">
                        {[e.projectRef, e.documentRef]
                          .filter(Boolean)
                          .join(" / ") || "—"}
                      </td>
                      <td className="align-top">
                        {e.outcome === "ok" ? (
                          <span className="text-human">Succeeded</span>
                        ) : (
                          <span className="text-danger">{e.outcome}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty-card mt-6 p-8 text-center text-sm leading-relaxed text-faint">
              {filtered ? (
                <>
                  No entries match these filters.{" "}
                  <a href="/settings/audit-log" className="pencil-link">
                    Clear filters
                  </a>
                </>
              ) : (
                "Nothing here yet. Calls made with an API key or a connected agent appear as they happen."
              )}
            </div>
          )}

          {pageCount > 1 ? (
            <nav
              aria-label="Pages of audit entries"
              className="mt-4 flex items-center justify-between gap-4 text-sm"
            >
              <span className="text-faint">
                {first}–{first + events.length - 1} of {total}
              </span>
              <span className="flex items-center gap-4">
                {page > 1 ? (
                  <a href={href(page - 1)} className="pencil-link">
                    ← Newer
                  </a>
                ) : (
                  <span className="text-faint">← Newer</span>
                )}
                <span className="text-faint">
                  Page {page} of {pageCount}
                </span>
                {page < pageCount ? (
                  <a href={href(page + 1)} className="pencil-link">
                    Older →
                  </a>
                ) : (
                  <span className="text-faint">Older →</span>
                )}
              </span>
            </nav>
          ) : null}
        </section>

        <aside className="flex min-w-0 flex-col gap-6">
          <section className="card" aria-labelledby="keys-h">
            <h2 id="keys-h" className="app-section-title">
              By key or connection
            </h2>
            {credentials.length ? (
              <ul className="mt-2 flex flex-col gap-2 text-sm">
                {credentials.map((c) => (
                  <li key={c.key}>
                    <a
                      href={`/settings/audit-log?credential=${encodeURIComponent(c.key)}`}
                      className="pencil-link"
                    >
                      {c.label}
                    </a>
                    <span className="text-faint">
                      {" "}
                      · {c.calls} call{c.calls === 1 ? "" : "s"}, last{" "}
                      {relativeTime(c.lastAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-faint">No activity yet.</p>
            )}
          </section>

          <section className="card" aria-labelledby="export-h">
            <h2 id="export-h" className="app-section-title">
              Export
            </h2>
            {ent.auditExport ? (
              <>
                <p className="mt-2 text-sm leading-relaxed text-faint">
                  Download what the filters show, for your records or a
                  compliance review.
                </p>
                <div className="mt-4 flex gap-2">
                  <a href={exportHref("csv")} className="stamp stamp-small">
                    CSV
                  </a>
                  <a href={exportHref("json")} className="stamp stamp-small">
                    JSON
                  </a>
                </div>
              </>
            ) : (
              <>
                <p className="mt-2 text-sm leading-relaxed text-faint">
                  Downloading the audit log is included with Team.
                </p>
                <a href="/settings/billing" className="stamp stamp-small mt-4">
                  Plan &amp; billing
                </a>
              </>
            )}
          </section>
        </aside>
      </div>
    </main>
  );
}
