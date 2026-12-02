import type { Metadata } from "next";
import { relativeTime } from "@/app/components/format";
import { LIFECYCLE_KINDS } from "@/ee/lib/lifecycle";
import {
  dailyTrend,
  fmtRate,
  isPeopleEvent,
  type Metrics,
  type MetricsFilter,
  metricsByKind,
  outreachMetrics,
  outreachPeople,
  PEOPLE_EVENTS,
  PERIODS,
  type PeopleEvent,
  parseFilter,
  rate,
  SOURCES,
  topLinks,
} from "@/ee/lib/outreach-metrics";
import { emailLabel } from "../labels";

export const metadata: Metadata = {
  title: "Email metrics · Outreach · Admin · Offprint",
  robots: { index: false, follow: false },
};

const PAGE = 50;

type Params = {
  period?: string;
  source?: string;
  kind?: string;
  who?: string;
  page?: string;
};

// Industry rules of thumb for a small SaaS list. Gmail and Yahoo start
// filtering senders whose spam rate passes 0.3%.
const HEALTH: Record<
  string,
  { warn: number; bad: number; lowerIsBetter: boolean; hint: string }
> = {
  delivery: {
    warn: 0.98,
    bad: 0.95,
    lowerIsBetter: false,
    hint: "Healthy above 98%",
  },
  bounce: {
    warn: 0.02,
    bad: 0.05,
    lowerIsBetter: true,
    hint: "Keep under 2%",
  },
  spam: {
    warn: 0.001,
    bad: 0.003,
    lowerIsBetter: true,
    hint: "Keep under 0.1%; Gmail filters above 0.3%",
  },
  unsub: {
    warn: 0.01,
    bad: 0.02,
    lowerIsBetter: true,
    hint: "Typical: under 1%",
  },
  failure: {
    warn: 0.01,
    bad: 0.05,
    lowerIsBetter: true,
    hint: "Refused by Resend before sending",
  },
};

function tone(key: string, r: number | null): "good" | "warn" | "bad" | null {
  const h = HEALTH[key];
  if (!h || r === null) return null;
  if (h.lowerIsBetter)
    return r >= h.bad ? "bad" : r >= h.warn ? "warn" : "good";
  return r <= h.bad ? "bad" : r <= h.warn ? "warn" : "good";
}

const TONE_MARK = {
  good: <span className="mark mark-human">Healthy</span>,
  warn: <span className="mark mark-agent">Watch</span>,
  bad: <span className="mark mark-agent">Problem</span>,
};

const n = (v: number) => v.toLocaleString();

export default async function OutreachMetricsPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const p = await searchParams;
  const f = parseFilter(p);
  const who: PeopleEvent = isPeopleEvent(p.who) ? p.who : "opened";
  const page = Math.max(0, Number(p.page ?? 0) || 0);

  const [m, byKind, trend, links, people] = await Promise.all([
    outreachMetrics(f),
    metricsByKind(f),
    dailyTrend(f),
    topLinks(f),
    outreachPeople(f, who, { limit: PAGE + 1, offset: page * PAGE }),
  ]);

  const href = (patch: Partial<Params>, hash = "") => {
    const q = new URLSearchParams();
    const merged = {
      period: f.period,
      source: f.source,
      kind: f.kind ?? "",
      who,
      page: "0",
      ...patch,
    };
    for (const [k, v] of Object.entries(merged)) {
      if (v === undefined || v === "" || v === "0") continue;
      if (k === "period" && v === "30") continue;
      if (k === "source" && v === "product") continue;
      if (k === "who" && v === "opened") continue;
      q.set(k, String(v));
    }
    return `/admin/outreach/metrics${q.size ? `?${q}` : ""}${hash}`;
  };

  const counts: Record<PeopleEvent, number> = {
    delivered: m.delivered,
    opened: m.opened,
    clicked: m.clicked,
    not_opened: m.delivered - m.opened,
    awaiting: m.awaiting,
    bounced: m.bounced,
    complained: m.complained,
    failed: m.failed,
    unsubscribed: m.unsubscribed,
    converted: m.converted,
  };

  return (
    <>
      <a href="/admin/outreach" className="pencil-link text-sm">
        ← Outreach
      </a>

      <Filters f={f} href={href} />

      <Funnel m={m} href={href} />

      <section
        aria-label="Rates"
        className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Rate
          label="Delivery rate"
          r={rate(m.delivered, m.accepted)}
          detail={`${n(m.delivered)} of ${n(m.accepted)} accepted`}
          health="delivery"
          link={href({ who: "awaiting" }, "#people")}
          linkText={m.awaiting ? `${n(m.awaiting)} not delivered yet` : null}
        />
        <Rate
          label="Open rate"
          r={rate(m.opened, m.delivered)}
          detail={`${n(m.opened)} people · ${n(m.opens)} opens in total`}
          link={href({ who: "opened" }, "#people")}
          linkText="Who opened"
        />
        <Rate
          label="Click rate"
          r={rate(m.clicked, m.delivered)}
          detail={`${n(m.clicked)} people · ${n(m.clicks)} clicks · ${fmtRate(rate(m.clicked, m.opened))} of openers`}
          link={href({ who: "clicked" }, "#people")}
          linkText="Who clicked"
        />
        <Rate
          label="Upgraded after"
          r={rate(m.converted, m.accepted)}
          detail={`${n(m.converted)} started a paid plan after the email`}
          link={href({ who: "converted" }, "#people")}
          linkText="Who upgraded"
        />
        <Rate
          label="Bounce rate"
          r={rate(m.bounced, m.accepted)}
          detail={`${n(m.bounced)} bounced · ${n(m.hardBounced)} permanently`}
          health="bounce"
          link={href({ who: "bounced" }, "#people")}
          linkText="Who bounced"
        />
        <Rate
          label="Spam complaints"
          r={rate(m.complained, m.delivered)}
          detail={`${n(m.complained)} marked an email as spam`}
          health="spam"
          link={href({ who: "complained" }, "#people")}
          linkText="Who complained"
        />
        <Rate
          label="Unsubscribe rate"
          r={rate(m.unsubscribed, m.delivered)}
          detail={`${n(m.unsubscribed)} opted out after receiving one`}
          health="unsub"
          link={href({ who: "unsubscribed" }, "#people")}
          linkText="Who unsubscribed"
        />
        <Rate
          label="Failed to send"
          r={rate(m.failed, m.attempts)}
          detail={`${n(m.failed)} of ${n(m.attempts)} attempts`}
          health="failure"
          link={href({ who: "failed" }, "#people")}
          linkText="Which failed"
        />
      </section>
      <p className="mt-2 text-xs text-faint">
        Open rates are approximate: Apple Mail opens every email automatically
        and some inboxes block the tracking image. Clicks and upgrades are
        exact.
      </p>

      <Trend rows={trend} />

      <section className="mt-6 grid gap-4">
        <div className="card card-flush relative overflow-x-auto">
          <div className="card-head">
            <h2 className="app-section-title">By email</h2>
          </div>
          {byKind.length ? (
            <table className="ledger ledger-tight w-full min-w-[52rem] border-collapse">
              <thead>
                <tr>
                  <th scope="col">Email</th>
                  <th scope="col">Sent</th>
                  <th scope="col">Delivered</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Clicked</th>
                  <th scope="col">Bounced</th>
                  <th scope="col">Spam</th>
                  <th scope="col">Unsub.</th>
                  <th scope="col">Upgraded</th>
                </tr>
              </thead>
              <tbody>
                {byKind.map((k) => (
                  <tr
                    key={k.kind}
                    aria-current={k.kind === f.kind ? "true" : undefined}
                  >
                    <td>
                      <a
                        href={href({ kind: k.kind })}
                        className="pencil-link block"
                      >
                        {emailLabel(k.kind)}
                      </a>
                      <a
                        href={`/admin/outreach/emails/${k.kind}`}
                        className="text-xs text-faint"
                      >
                        Preview
                      </a>
                    </td>
                    <td className="num">
                      {n(k.accepted)}
                      {k.failed ? (
                        <span className="block text-xs text-agent">
                          {n(k.failed)} failed
                        </span>
                      ) : null}
                    </td>
                    <Cell part={k.delivered} whole={k.accepted} />
                    <Cell part={k.opened} whole={k.delivered} />
                    <Cell part={k.clicked} whole={k.delivered} />
                    <Cell part={k.bounced} whole={k.accepted} bad />
                    <Cell part={k.complained} whole={k.delivered} bad />
                    <Cell part={k.unsubscribed} whole={k.delivered} bad />
                    <Cell part={k.converted} whole={k.accepted} />
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="p-5 text-sm text-faint">No sends in this period.</p>
          )}
        </div>
        <div className="card card-flush max-w-2xl">
          <div className="card-head">
            <h2 className="app-section-title">Links clicked</h2>
          </div>
          {links.length ? (
            links.map((l) => (
              <div key={l.link} className="card-row justify-between gap-3">
                <span className="min-w-0 truncate text-sm" title={l.link}>
                  {shortLink(l.link)}
                </span>
                <span className="num shrink-0 text-sm text-faint">
                  {n(l.clicks)} · {n(l.people)}{" "}
                  {l.people === 1 ? "person" : "people"}
                </span>
              </div>
            ))
          ) : (
            <p className="p-5 text-sm text-faint">No clicks yet.</p>
          )}
        </div>
      </section>

      <section
        id="people"
        className="card card-flush relative mt-6 overflow-x-auto"
      >
        <div className="card-head">
          <h2 className="app-section-title">People</h2>
        </div>
        <nav
          aria-label="Show people who"
          className="flex flex-wrap gap-2 px-5 pt-4"
        >
          {(Object.keys(PEOPLE_EVENTS) as PeopleEvent[]).map((k) => (
            <a
              key={k}
              href={href({ who: k }, "#people")}
              aria-current={k === who ? "page" : undefined}
              className={
                k === who
                  ? "stamp stamp-small"
                  : "pencil-link px-2 py-1 text-sm"
              }
            >
              {PEOPLE_EVENTS[k].label}{" "}
              <span className="num text-faint">{n(counts[k])}</span>
            </a>
          ))}
        </nav>
        {people.length ? (
          <table className="ledger ledger-tight mt-4 w-full min-w-[56rem] border-collapse">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Email</th>
                <th scope="col">{PEOPLE_EVENTS[who].label}</th>
                <th scope="col">Sent</th>
                <th scope="col">Opens · clicks</th>
                <th scope="col">
                  {who === "failed" || who === "bounced" ? "Reason" : "Links"}
                </th>
                <th scope="col">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {people.slice(0, PAGE).map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.user_id ? (
                      <a
                        href={`/admin/users/${r.user_id}`}
                        className="pencil-link block"
                      >
                        @{r.handle}
                      </a>
                    ) : (
                      <span className="block">{r.handle}</span>
                    )}
                    <span className="block text-xs text-faint">
                      {r.to_email}
                    </span>
                  </td>
                  <td className="text-sm">
                    {emailLabel(r.kind)}
                    {r.source !== "auto" ? (
                      <span className="block text-xs text-faint">
                        {r.source === "manual" ? "Manual" : "Test"}
                      </span>
                    ) : null}
                  </td>
                  <td className="num text-sm">
                    {r.event_at ? relativeTime(new Date(r.event_at)) : "—"}
                  </td>
                  <td className="num text-sm text-faint">
                    {relativeTime(new Date(r.sent_at ?? r.created_at))}
                  </td>
                  <td className="num text-sm">
                    {r.opens || r.clicks ? `${r.opens} · ${r.clicks}` : "—"}
                  </td>
                  <td className="max-w-[18rem] text-xs text-faint">
                    {who === "failed" || who === "bounced" ? (
                      <span className="break-words">
                        {r.failure}
                        {r.error ? `: ${r.error}` : ""}
                      </span>
                    ) : r.links?.length ? (
                      r.links.map((l) => (
                        <span key={l} className="block truncate" title={l}>
                          {shortLink(l)}
                        </span>
                      ))
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <a
                      href={`/admin/outreach/log/${r.id}`}
                      className="pencil-link text-sm"
                    >
                      Details
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="p-8 text-center text-sm text-faint">
            Nobody in this period.
          </p>
        )}
        <div className="flex justify-between px-5 py-4 text-sm">
          {page > 0 ? (
            <a
              href={href({ page: String(page - 1) }, "#people")}
              className="pencil-link"
            >
              ← Newer
            </a>
          ) : (
            <span />
          )}
          {people.length > PAGE ? (
            <a
              href={href({ page: String(page + 1) }, "#people")}
              className="pencil-link"
            >
              Older →
            </a>
          ) : null}
        </div>
      </section>
    </>
  );
}

function shortLink(link: string): string {
  try {
    const u = new URL(link);
    return `${u.host.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return link;
  }
}

function Filters({
  f,
  href,
}: {
  f: MetricsFilter & { period: string };
  href: (patch: Partial<Params>) => string;
}) {
  return (
    <section className="card mt-4 flex flex-wrap items-center gap-x-8 gap-y-3">
      <nav aria-label="Period" className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-faint">Period</span>
        {PERIODS.map(([k, , text]) => (
          <a
            key={k}
            href={href({ period: k })}
            aria-current={k === f.period ? "page" : undefined}
            className={
              k === f.period ? "stamp stamp-small" : "pencil-link px-2 text-sm"
            }
          >
            {text}
          </a>
        ))}
      </nav>
      <nav aria-label="Source" className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-faint">Sent by</span>
        {SOURCES.map(([k, text]) => (
          <a
            key={k}
            href={href({ source: k })}
            aria-current={k === f.source ? "page" : undefined}
            className={
              k === f.source ? "stamp stamp-small" : "pencil-link px-2 text-sm"
            }
          >
            {text}
          </a>
        ))}
      </nav>
      <form
        action="/admin/outreach/metrics"
        method="get"
        className="flex items-center gap-2"
      >
        <input type="hidden" name="period" value={f.period} />
        <input type="hidden" name="source" value={f.source} />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-xs font-semibold text-faint">Email</span>
          <select
            name="kind"
            defaultValue={f.kind ?? ""}
            className="ruled-input"
          >
            <option value="">All emails</option>
            {LIFECYCLE_KINDS.map((k) => (
              <option key={k} value={k}>
                {emailLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="pencil-link text-sm">
          Apply
        </button>
      </form>
    </section>
  );
}

function Funnel({
  m,
  href,
}: {
  m: Metrics;
  href: (patch: Partial<Params>, hash?: string) => string;
}) {
  const steps: Array<{
    label: string;
    value: number;
    of: number | null;
    who: PeopleEvent | null;
  }> = [
    { label: "Attempted", value: m.attempts, of: null, who: null },
    {
      label: "Accepted by Resend",
      value: m.accepted,
      of: m.attempts,
      who: null,
    },
    {
      label: "Delivered",
      value: m.delivered,
      of: m.accepted,
      who: "delivered",
    },
    { label: "Opened", value: m.opened, of: m.delivered, who: "opened" },
    { label: "Clicked", value: m.clicked, of: m.opened, who: "clicked" },
    {
      label: "Upgraded",
      value: m.converted,
      of: m.clicked || m.delivered,
      who: "converted",
    },
  ];
  const top = Math.max(m.attempts, 1);
  return (
    <section className="card mt-6">
      <h2 className="app-section-title">Funnel</h2>
      <p className="mt-1 text-xs text-faint">
        Counted per email sent; {n(m.people)}{" "}
        {m.people === 1 ? "person" : "people"} received at least one. Each
        percentage is of the step before.
      </p>
      <ol className="mt-4 flex flex-col gap-2">
        {steps.map((s) => {
          const body = (
            <>
              <span className="w-44 shrink-0 text-sm">{s.label}</span>
              <span className="relative h-6 flex-1 overflow-hidden rounded-sm bg-[var(--rule)]">
                <span
                  className="absolute inset-y-0 left-0 bg-[var(--agent)] opacity-80"
                  style={{ width: `${(s.value / top) * 100}%` }}
                />
              </span>
              <span className="num w-16 shrink-0 text-right text-sm font-medium">
                {n(s.value)}
              </span>
              <span className="num w-16 shrink-0 text-right text-sm text-faint">
                {s.of === null ? "" : fmtRate(rate(s.value, s.of))}
              </span>
            </>
          );
          return (
            <li key={s.label}>
              {s.who ? (
                <a
                  href={href({ who: s.who }, "#people")}
                  className="flex items-center gap-3 hover:opacity-80"
                >
                  {body}
                </a>
              ) : (
                <div className="flex items-center gap-3">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Rate({
  label,
  r,
  detail,
  health,
  link,
  linkText,
}: {
  label: string;
  r: number | null;
  detail: string;
  health?: string;
  link: string;
  linkText: string | null;
}) {
  const t = health ? tone(health, r) : null;
  return (
    <div className="card">
      <p className="flex items-center justify-between gap-2 text-sm font-medium text-faint">
        {label}
        {t ? TONE_MARK[t] : null}
      </p>
      <p className="stat-num mt-2">{fmtRate(r)}</p>
      <p className="mt-2 text-xs text-faint">{detail}</p>
      {health ? (
        <p className="mt-1 text-xs text-faint">{HEALTH[health].hint}</p>
      ) : null}
      {linkText ? (
        <a href={link} className="pencil-link mt-2 inline-block text-sm">
          {linkText}
        </a>
      ) : null}
    </div>
  );
}

function Cell({
  part,
  whole,
  bad = false,
}: {
  part: number;
  whole: number;
  bad?: boolean;
}) {
  return (
    <td className="num text-sm">
      <span className={bad && part > 0 ? "text-agent" : undefined}>
        {fmtRate(rate(part, whole))}
      </span>
      <span className="block text-xs text-faint">{n(part)}</span>
    </td>
  );
}

function Trend({
  rows,
}: {
  rows: Array<{
    day: string;
    sent: number;
    opened: number;
    clicked: number;
    problems: number;
  }>;
}) {
  const max = Math.max(1, ...rows.map((r) => r.sent + r.problems));
  const W = 100 / rows.length;
  const total = rows.reduce((a, r) => a + r.sent, 0);
  return (
    <section className="card mt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="app-section-title">By day</h2>
        <p className="flex flex-wrap gap-4 text-xs text-faint">
          <Legend className="bg-[var(--rule-strong,#bbb)]" text="Sent" />
          <Legend className="bg-[var(--agent)]" text="Opened" />
          <Legend className="bg-[var(--human)]" text="Clicked" />
          <Legend className="bg-red-500" text="Failed, bounced or spam" />
        </p>
      </div>
      {total ? (
        <svg
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
          role="img"
          aria-label="Emails sent, opened and clicked per day"
          className="mt-4 h-40 w-full"
        >
          {rows.map((r, i) => {
            const x = i * W + W * 0.15;
            const w = W * 0.7;
            const h = (v: number) => (v / max) * 38;
            return (
              <g key={r.day}>
                <title>
                  {`${r.day}: ${r.sent} sent, ${r.opened} opened, ${r.clicked} clicked, ${r.problems} problems`}
                </title>
                <rect
                  x={x}
                  y={40 - h(r.sent)}
                  width={w}
                  height={h(r.sent)}
                  fill="var(--rule-strong, #bbb)"
                />
                <rect
                  x={x}
                  y={40 - h(r.opened)}
                  width={w}
                  height={h(r.opened)}
                  fill="var(--agent)"
                />
                <rect
                  x={x}
                  y={40 - h(r.clicked)}
                  width={w}
                  height={h(r.clicked)}
                  fill="var(--human)"
                />
                {r.problems ? (
                  <rect
                    x={x}
                    y={40 - h(r.sent) - h(r.problems)}
                    width={w}
                    height={h(r.problems)}
                    fill="#ef4444"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : (
        <p className="mt-4 text-sm text-faint">No sends in this period.</p>
      )}
      {total ? (
        <div className="mt-1 flex justify-between text-xs text-faint">
          <span>{rows[0]?.day}</span>
          <span>{rows.at(-1)?.day}</span>
        </div>
      ) : null}
    </section>
  );
}

function Legend({ className, text }: { className: string; text: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className={`inline-block size-2.5 rounded-sm ${className}`} />
      {text}
    </span>
  );
}
