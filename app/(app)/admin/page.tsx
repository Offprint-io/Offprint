import type { Metadata } from "next";
import { BarChart } from "@/app/components/bar-chart";
import { formatBytes } from "@/app/components/format";
import { LifecycleCards } from "@/ee/components/lifecycle-cards";
import { getOverviewStats } from "@/lib/admin-stats";
import { isCloud } from "@/lib/edition";

export const metadata: Metadata = {
  title: "Admin · Offprint",
  robots: { index: false, follow: false },
};

function Stat({
  label,
  value,
  note,
  href,
}: {
  label: string;
  value: string;
  note?: string;
  href?: string;
}) {
  const body = (
    <>
      <p className="text-sm font-medium text-faint">{label}</p>
      <p className="stat-num mt-2">{value}</p>
      {note ? <p className="mt-2 text-xs text-faint">{note}</p> : null}
    </>
  );
  return href ? (
    <a href={href} className="card">
      {body}
    </a>
  ) : (
    <div className="card">{body}</div>
  );
}

const pct = (part: number, whole: number) =>
  whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`;

export default async function AdminOverviewPage() {
  const s = await getOverviewStats();
  const n = (v: number) => v.toLocaleString();

  return (
    <>
      <section
        aria-label="Totals"
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Stat
          label="Users"
          value={n(s.users.total)}
          note={`+${n(s.users.new7)} this week · +${n(s.users.new30)} in 30 days${
            s.users.suspended ? ` · ${s.users.suspended} suspended` : ""
          }`}
          href="/admin/users"
        />
        <Stat
          label="Active users (7 days)"
          value={n(s.users.active7)}
          note="Published, commented, or connected an agent"
        />
        <Stat
          label="Documents"
          value={n(s.documents.live)}
          note={`${n(s.documents.public)} unlisted · ${n(s.documents.private)} private · ${n(s.projects)} projects`}
          href="/admin/documents"
        />
        <Stat
          label="Storage"
          value={formatBytes(s.documents.bytes)}
          note="Current revisions of live documents"
        />
        <Stat
          label="Revisions"
          value={n(s.revisions.total)}
          note={`${pct(s.revisions.agent, s.revisions.total)} by agents · ${n(s.revisions.last7)} this week`}
        />
        <Stat
          label="Comments"
          value={n(s.comments.total)}
          note={`${n(s.comments.open)} open threads · ${n(s.comments.agent)} by agents`}
        />
        <Stat
          label="Connected agents"
          value={n(s.agents.clients)}
          note={`${n(s.agents.users)} users with a live connection`}
        />
        <Stat
          label="Open reports"
          value={n(s.openReports)}
          note={s.openReports ? "Needs review" : "Nothing waiting"}
          href="/admin/reports"
        />
      </section>

      <section
        aria-label="Last 30 days"
        className="mt-6 grid gap-4 lg:grid-cols-2"
      >
        <BarChart
          title="Sign-ups"
          days={s.signups.days}
          counts={s.signups.counts}
          series={[{ key: "users", label: "Users", color: "var(--human)" }]}
        />
        <BarChart
          title="Documents created"
          days={s.docsCreated.days}
          counts={s.docsCreated.counts}
          series={[
            { key: "documents", label: "Documents", color: "var(--human)" },
          ]}
        />
        <div className="lg:col-span-2">
          <BarChart
            title="Revisions"
            days={s.revisionsDaily.days}
            counts={s.revisionsDaily.counts}
            series={[
              { key: "agent", label: "Agent", color: "var(--agent)" },
              { key: "human", label: "Human", color: "var(--human)" },
            ]}
          />
        </div>
      </section>

      <section className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="card card-flush">
          <div className="card-head">
            <h2 className="app-section-title">Top agent clients (30 days)</h2>
          </div>
          {s.topClients.length ? (
            s.topClients.map((c) => (
              <div key={c.name} className="card-row justify-between">
                <span className="min-w-0 truncate">{c.name}</span>
                <span className="tabular-nums text-faint">
                  {n(c.n)} revisions
                </span>
              </div>
            ))
          ) : (
            <p className="p-5 text-sm text-faint">No agent revisions yet.</p>
          )}
        </div>
        {isCloud() ? <LifecycleCards /> : null}
        <div className="card">
          <h2 className="app-section-title">Traffic and campaigns</h2>
          <p className="mt-2 text-sm leading-relaxed text-faint">
            Visitor traffic, referrers and the CTA events live in Google
            Analytics. The numbers here come straight from the database, so they
            include everything agents do over MCP.
          </p>
          <a
            href="https://analytics.google.com/"
            target="_blank"
            rel="noreferrer noopener"
            className="stamp stamp-small mt-4"
          >
            Open Google Analytics
          </a>
        </div>
      </section>
    </>
  );
}
