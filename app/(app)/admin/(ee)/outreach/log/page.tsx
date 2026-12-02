import type { Metadata } from "next";
import { sendHistory } from "@/lib/email-events";
import { SendTable } from "../send-table";

export const metadata: Metadata = {
  title: "Send log · Outreach · Admin · Offprint",
  robots: { index: false, follow: false },
};

const PAGE = 100;

const FILTERS: Array<[string, string]> = [
  ["", "All"],
  ["failed", "Failed"],
  ["sent", "Sent"],
  ["delivered", "Delivered"],
  ["opened", "Opened"],
  ["clicked", "Clicked"],
  ["bounced", "Bounced"],
  ["complained", "Marked spam"],
];

export default async function SendLogPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string; user?: string }>;
}) {
  const p = await searchParams;
  const status = FILTERS.some(([k]) => k === p.status) ? p.status : "";
  const page = Math.max(0, Number(p.page ?? 0) || 0);
  const user = p.user && /^[0-9a-f-]{36}$/i.test(p.user) ? p.user : undefined;
  const rows = await sendHistory({
    status: status || undefined,
    userId: user,
    limit: PAGE + 1,
    offset: page * PAGE,
  });
  const more = rows.length > PAGE;
  const shown = rows.slice(0, PAGE);
  const link = (patch: Record<string, string | number>) => {
    const q = new URLSearchParams({
      ...(status ? { status } : {}),
      ...(user ? { user } : {}),
      ...Object.fromEntries(
        Object.entries(patch).map(([k, v]) => [k, String(v)]),
      ),
    });
    for (const [k, v] of [...q]) if (v === "" || v === "0") q.delete(k);
    return `/admin/outreach/log${q.size ? `?${q}` : ""}`;
  };

  return (
    <>
      <a href="/admin/outreach" className="pencil-link text-sm">
        ← Outreach
      </a>
      <nav aria-label="Filter by status" className="mt-4 flex flex-wrap gap-2">
        {FILTERS.map(([k, text]) => (
          <a
            key={k || "all"}
            href={link({ status: k, page: 0 })}
            aria-current={k === status ? "page" : undefined}
            className={
              k === status ? "stamp stamp-small" : "pencil-link px-2 text-sm"
            }
          >
            {text}
          </a>
        ))}
        {user ? (
          <a href={link({ user: "", page: 0 })} className="pencil-link text-sm">
            Clear person filter
          </a>
        ) : null}
      </nav>
      <div className="card card-flush relative mt-4 overflow-x-auto">
        <div className="card-head">
          <h2 className="app-section-title">
            Every product email, newest first
          </h2>
        </div>
        {shown.length ? (
          <SendTable rows={shown} />
        ) : (
          <p className="p-8 text-center text-sm text-faint">No sends match.</p>
        )}
      </div>
      <div className="mt-4 flex justify-between text-sm">
        {page > 0 ? (
          <a href={link({ page: page - 1 })} className="pencil-link">
            ← Newer
          </a>
        ) : (
          <span />
        )}
        {more ? (
          <a href={link({ page: page + 1 })} className="pencil-link">
            Older →
          </a>
        ) : null}
      </div>
    </>
  );
}
