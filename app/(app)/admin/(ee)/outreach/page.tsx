import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { relativeTime } from "@/app/components/format";
import { isLifecycleKind } from "@/ee/lib/lifecycle";
import {
  lifecycleConfig,
  nextRunPreview,
  outreachByKind,
  outreachTotals,
  recentWalls,
} from "@/ee/lib/lifecycle-admin";
import { engagementByKind, sendHistory } from "@/lib/email-events";
import { emailLabel } from "./labels";
import { SendTable } from "./send-table";

export const metadata: Metadata = {
  title: "Outreach · Admin · Offprint",
  robots: { index: false, follow: false },
};

// What triggers each email, in the operator's terms.
const TRIGGERS: Record<string, string> = {
  founder_checkin:
    'Once per account, with 2+ live documents and 3+ days since signup; any plan; no holdout; from "Jon from Offprint"',
  welcome: "Once per account, 16 hours to 7 days after signing up; any plan",
  connect_agent:
    "Signed up a day ago or more, no agent connected, no documents",
  first_publish: "Agent connected a day ago or more, no documents yet",
  share_privately: "Shares documents with others, owns no private ones",
};

const label = emailLabel;

function trigger(kind: string): string {
  return (
    TRIGGERS[kind] ??
    `Hit the ${kind.slice(5).replaceAll("_", " ")} limit in the last 7 days`
  );
}

const pct = (part: number, whole: number) =>
  whole === 0 ? "—" : `${Math.round((part / whole) * 1000) / 10}%`;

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
  return (
    <div className="card">
      <p className="text-sm font-medium text-faint">{label}</p>
      <p className="stat-num mt-2">{value}</p>
      {note ? <p className="mt-2 text-xs text-faint">{note}</p> : null}
      {href ? (
        <a href={href} className="pencil-link mt-2 inline-block text-sm">
          Details
        </a>
      ) : null}
    </div>
  );
}

export default async function AdminOutreachPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; test?: string }>;
}) {
  // Old links (/admin/outreach?kind=…#preview, test results) now live on
  // the email's own page.
  const params = await searchParams;
  if (params.kind && isLifecycleKind(params.kind)) {
    redirect(
      `/admin/outreach/emails/${params.kind}${params.test ? `?test=${encodeURIComponent(params.test)}` : ""}`,
    );
  }
  const config = lifecycleConfig();
  const [kinds, totals, recent, walls, next, engagement] = await Promise.all([
    outreachByKind(),
    outreachTotals(),
    sendHistory({ limit: 25 }),
    recentWalls(),
    nextRunPreview(),
    engagementByKind(),
  ]);
  const eng = new Map(engagement.map((e) => [e.kind, e]));
  const engTotal = engagement.reduce(
    (a, e) => ({
      sent: a.sent + e.sent,
      delivered: a.delivered + e.delivered,
      opened: a.opened + e.opened,
      clicked: a.clicked + e.clicked,
      bounced: a.bounced + e.bounced,
      complained: a.complained + e.complained,
    }),
    { sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0 },
  );
  const n = (v: number) => v.toLocaleString();

  return (
    <>
      <section className="card flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0 max-w-[60ch]">
          <h2 className="app-section-title">
            Product emails{" "}
            <span
              className={`mark ml-2 ${config.live ? "mark-human" : "mark-agent"}`}
            >
              {config.live ? "Sending" : "Dry run"}
            </span>
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-faint">
            {config.live
              ? "The daily job emails Free accounts that verified their address and haven't opted out: one email per rule per account, at most one every three days."
              : "The daily job decides who it would email but sends nothing. Set LIFECYCLE_EMAILS=on in Vercel (Production) and redeploy to start sending."}
          </p>
        </div>
        <span className="flex shrink-0 flex-wrap gap-2">
          <a href="/admin/outreach/metrics" className="stamp stamp-small">
            Metrics and people
          </a>
          <a href="/admin/outreach/send" className="stamp stamp-small">
            Send to chosen users
          </a>
        </span>
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold text-faint">From</dt>
            <dd>{config.from}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-faint">Reply-to</dt>
            <dd>{config.replyTo ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-faint">Schedule</dt>
            <dd>
              {config.schedule}, up to {config.maxPerRun} per run
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-faint">Holdout</dt>
            <dd>{config.holdoutPercent}% of accounts get nothing</dd>
          </div>
        </dl>
      </section>

      <section
        aria-label="Totals"
        className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Stat
          label="Emails sent"
          value={n(totals.sent)}
          note={`${n(totals.sent7)} in the last 7 days · ${n(totals.sentUsers)} people${totals.manual ? ` · ${n(totals.manual)} sent by hand` : ""}`}
        />
        <Stat
          label="Converted after an email"
          value={pct(totals.sentConverted, totals.sentUsers)}
          note={`${n(totals.sentConverted)} of ${n(totals.sentUsers)} started a paid plan afterwards`}
        />
        <Stat
          label="Holdout conversion"
          value={pct(totals.holdoutConverted, totals.holdoutUsers)}
          note={`${n(totals.holdoutConverted)} of ${n(totals.holdoutUsers)} held out · the baseline to beat`}
        />
        <Stat
          label="Reachable"
          value={n(totals.eligible)}
          note={`Verified and subscribed · ${n(totals.optedOut)} opted out${totals.suppressed ? ` · ${n(totals.suppressed)} suppressed` : ""}`}
        />
        <Stat
          label="Opened (90 days)"
          value={pct(engTotal.opened, engTotal.delivered)}
          href="/admin/outreach/metrics?period=90"
          note={`Clicked ${pct(engTotal.clicked, engTotal.delivered)} · delivered ${n(engTotal.delivered)} of ${n(engTotal.sent)}${config.webhook ? "" : " · webhook not set up"}`}
        />
        <Stat
          label="Bounced · spam (90 days)"
          value={`${n(engTotal.bounced)} · ${n(engTotal.complained)}`}
          href="/admin/outreach/metrics?period=90&who=bounced#people"
          note="Hard bounces and spam reports stop product email to that address"
        />
      </section>

      <div className="card card-flush relative mt-6 overflow-x-auto">
        <div className="card-head">
          <h2 className="app-section-title">Emails</h2>
        </div>
        <table className="ledger ledger-tight w-full min-w-[48rem] border-collapse">
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Sent</th>
              <th scope="col">Held out</th>
              <th scope="col">Opened</th>
              <th scope="col">Converted</th>
              <th scope="col">Holdout conv.</th>
              <th scope="col">Last</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((k) => (
              <tr key={k.kind}>
                <td>
                  <span className="block font-medium">{label(k.kind)}</span>
                  <span className="block text-sm text-faint">
                    {trigger(k.kind)}
                  </span>
                </td>
                <td className="num">
                  {n(k.sent)}
                  {k.manual ? (
                    <span className="block text-xs text-faint">
                      +{n(k.manual)} manual
                    </span>
                  ) : null}
                </td>
                <td className="num">{n(k.holdout)}</td>
                <td className="num">
                  {pct(
                    eng.get(k.kind)?.opened ?? 0,
                    eng.get(k.kind)?.delivered ?? 0,
                  )}
                </td>
                <td className="num">{pct(k.sentConverted, k.sent)}</td>
                <td className="num">{pct(k.holdoutConverted, k.holdout)}</td>
                <td className="num text-sm text-faint">
                  {k.lastAt ? relativeTime(k.lastAt) : "—"}
                </td>
                <td>
                  <span className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                    <a
                      href={`/admin/outreach/emails/${k.kind}`}
                      className="pencil-link"
                    >
                      Preview
                    </a>
                    <a
                      href={`/admin/outreach/metrics?period=all&kind=${k.kind}`}
                      className="pencil-link"
                    >
                      Metrics
                    </a>
                    <a
                      href={`/admin/outreach/send?kind=${k.kind}`}
                      className="pencil-link"
                    >
                      Send
                    </a>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="mt-6 grid gap-4 xl:grid-cols-[2fr_1fr]">
        <div className="card card-flush relative overflow-x-auto">
          <div className="card-head flex items-center justify-between">
            <h2 className="app-section-title">Recent sends</h2>
            <a href="/admin/outreach/log" className="pencil-link text-sm">
              Full log
            </a>
          </div>
          {recent.length ? (
            <SendTable rows={recent} />
          ) : (
            <p className="p-5 text-sm text-faint">Nothing sent yet.</p>
          )}
        </div>
        <div className="flex flex-col gap-4">
          <div className="card card-flush">
            <div className="card-head">
              <h2 className="app-section-title">Next run would send</h2>
            </div>
            {next.decided.length ? (
              next.decided.map((d) => (
                <div
                  key={`${d.handle}:${d.kind}`}
                  className="card-row justify-between gap-3"
                >
                  <a
                    href={`/admin/outreach/emails/${d.kind}`}
                    className="min-w-0 truncate"
                  >
                    @{d.handle}
                  </a>
                  <span className="truncate text-sm text-faint">
                    {label(d.kind)}
                  </span>
                </div>
              ))
            ) : (
              <p className="p-5 text-sm text-faint">
                Nobody is due an email right now.
              </p>
            )}
            <p className="px-5 pb-4 pt-2 text-xs text-faint">
              Before the holdout is applied, so about {config.holdoutPercent}%
              of these would be held out.
            </p>
          </div>
          <div className="card card-flush">
            <div className="card-head">
              <h2 className="app-section-title">Paid walls (30 days)</h2>
            </div>
            {walls.length ? (
              walls.map((w) => (
                <div
                  key={`${w.user_id}:${w.kind}`}
                  className="card-row justify-between gap-3"
                >
                  <span className="min-w-0">
                    <a
                      href={`/admin/users/${w.user_id}`}
                      className="pencil-link block truncate"
                    >
                      @{w.handle}
                    </a>
                    <span className="block text-xs text-faint">
                      {w.kind.replaceAll("_", " ")}
                      {w.times > 1 ? ` · ${w.times} times` : ""}
                    </span>
                  </span>
                  <span className="text-sm text-faint">
                    {relativeTime(w.at)}
                  </span>
                </div>
              ))
            ) : (
              <p className="p-5 text-sm text-faint">
                No one has hit a paid feature yet.
              </p>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
