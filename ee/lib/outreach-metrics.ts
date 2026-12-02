import { type SQL, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

// Engagement metrics for product emails, read from email_sends (one row per
// attempt) as Resend's webhooks have moved them along. Admin only.

export type MetricsFilter = {
  // Window on when the send was attempted; null = all time.
  days: number | null;
  // 'product' = daily job + manual (what users received); or one source.
  source: "product" | "auto" | "manual" | "test";
  kind?: string | null;
};

export const PERIODS: Array<[string, number | null, string]> = [
  ["7", 7, "7 days"],
  ["30", 30, "30 days"],
  ["90", 90, "90 days"],
  ["all", null, "All time"],
];

export const SOURCES: Array<[MetricsFilter["source"], string]> = [
  ["product", "Job + manual"],
  ["auto", "Daily job"],
  ["manual", "Manual"],
  ["test", "Tests"],
];

export function parseFilter(p: {
  period?: string;
  source?: string;
  kind?: string;
}): MetricsFilter & { period: string } {
  const period = PERIODS.find(([k]) => k === p.period) ?? PERIODS[1];
  const source =
    SOURCES.find(([k]) => k === p.source)?.[0] ?? ("product" as const);
  return {
    period: period[0],
    days: period[1],
    source,
    kind: p.kind && /^[a-z_]{1,64}$/.test(p.kind) ? p.kind : null,
  };
}

function where(f: MetricsFilter): SQL {
  const parts: SQL[] = [];
  if (f.days !== null) {
    parts.push(sql`s.created_at > now() - make_interval(days => ${f.days})`);
  }
  parts.push(
    f.source === "product"
      ? sql`s.source in ('auto','manual')`
      : sql`s.source = ${f.source}`,
  );
  if (f.kind) parts.push(sql`s.kind = ${f.kind}`);
  return sql.join(parts, sql` and `);
}

// A recipient converted when a paid subscription started after the send.
const CONVERTED = sql`(s.user_id is not null and exists (
  select 1 from subscriptions p
  where p.user_id = s.user_id and p.created_at > s.sent_at and p.plan <> 'free'))`;
const UNSUBSCRIBED = sql`(u.marketing_opt_out_at is not null and u.marketing_opt_out_at > s.sent_at)`;

export type Metrics = {
  attempts: number;
  failed: number;
  accepted: number;
  delivered: number;
  awaiting: number;
  delayed: number;
  opened: number;
  clicked: number;
  bounced: number;
  hardBounced: number;
  complained: number;
  unsubscribed: number;
  converted: number;
  opens: number;
  clicks: number;
  people: number;
};

export async function outreachMetrics(f: MetricsFilter): Promise<Metrics> {
  const result = await db.execute(sql`
    select
      count(*)::int as attempts,
      count(*) filter (where s.status = 'failed')::int as failed,
      count(*) filter (where s.sent_at is not null)::int as accepted,
      count(*) filter (where s.delivered_at is not null)::int as delivered,
      count(*) filter (where s.sent_at is not null and s.delivered_at is null
        and s.bounced_at is null and s.status <> 'failed')::int as awaiting,
      count(*) filter (where s.status = 'delivery_delayed')::int as delayed,
      count(*) filter (where s.first_opened_at is not null)::int as opened,
      count(*) filter (where s.first_clicked_at is not null)::int as clicked,
      count(*) filter (where s.bounced_at is not null)::int as bounced,
      count(*) filter (where s.failure = 'bounce:Permanent')::int as hard_bounced,
      count(*) filter (where s.complained_at is not null)::int as complained,
      count(*) filter (where s.sent_at is not null and ${UNSUBSCRIBED})::int as unsubscribed,
      count(*) filter (where s.sent_at is not null and ${CONVERTED})::int as converted,
      coalesce(sum(s.opens), 0)::int as opens,
      coalesce(sum(s.clicks), 0)::int as clicks,
      count(distinct s.user_id) filter (where s.sent_at is not null)::int as people
    from email_sends s left join users u on u.id = s.user_id
    where ${where(f)}`);
  const r = (result as unknown as { rows: Array<Record<string, number>> })
    .rows[0];
  return {
    attempts: r.attempts,
    failed: r.failed,
    accepted: r.accepted,
    delivered: r.delivered,
    awaiting: r.awaiting,
    delayed: r.delayed,
    opened: r.opened,
    clicked: r.clicked,
    bounced: r.bounced,
    hardBounced: r.hard_bounced,
    complained: r.complained,
    unsubscribed: r.unsubscribed,
    converted: r.converted,
    opens: r.opens,
    clicks: r.clicks,
    people: r.people,
  };
}

// The same counts split by email.
export async function metricsByKind(f: MetricsFilter) {
  const result = await db.execute(sql`
    select s.kind,
      count(*) filter (where s.sent_at is not null)::int as accepted,
      count(*) filter (where s.status = 'failed')::int as failed,
      count(*) filter (where s.delivered_at is not null)::int as delivered,
      count(*) filter (where s.first_opened_at is not null)::int as opened,
      count(*) filter (where s.first_clicked_at is not null)::int as clicked,
      count(*) filter (where s.bounced_at is not null)::int as bounced,
      count(*) filter (where s.complained_at is not null)::int as complained,
      count(*) filter (where s.sent_at is not null and ${UNSUBSCRIBED})::int as unsubscribed,
      count(*) filter (where s.sent_at is not null and ${CONVERTED})::int as converted
    from email_sends s left join users u on u.id = s.user_id
    where ${where({ ...f, kind: null })}
    group by s.kind
    order by count(*) desc`);
  return (
    result as unknown as {
      rows: Array<{
        kind: string;
        accepted: number;
        failed: number;
        delivered: number;
        opened: number;
        clicked: number;
        bounced: number;
        complained: number;
        unsubscribed: number;
        converted: number;
      }>;
    }
  ).rows;
}

// Sends, opens, clicks and bounces per day, oldest first, at most 90 days.
export async function dailyTrend(f: MetricsFilter) {
  const days = Math.min(f.days ?? 90, 90);
  const result = await db.execute(sql`
    with d as (
      select generate_series(
        date_trunc('day', now()) - make_interval(days => ${days - 1}),
        date_trunc('day', now()), interval '1 day') as day
    )
    select to_char(d.day, 'YYYY-MM-DD') as day,
      count(s.id) filter (where s.sent_at is not null)::int as sent,
      count(s.id) filter (where s.first_opened_at is not null)::int as opened,
      count(s.id) filter (where s.first_clicked_at is not null)::int as clicked,
      count(s.id) filter (where s.bounced_at is not null or s.complained_at is not null
        or s.status = 'failed')::int as problems
    from d left join email_sends s
      on date_trunc('day', s.created_at) = d.day and ${where({ ...f, days: null })}
    group by d.day order by d.day`);
  return (
    result as unknown as {
      rows: Array<{
        day: string;
        sent: number;
        opened: number;
        clicked: number;
        problems: number;
      }>;
    }
  ).rows;
}

// Which links got clicked, with unique clickers.
export async function topLinks(f: MetricsFilter, limit = 10) {
  const result = await db.execute(sql`
    select e.detail->>'link' as link, count(*)::int as clicks,
      count(distinct s.user_id)::int as people
    from email_events e join email_sends s on s.id = e.send_id
    where e.type = 'email.clicked' and e.detail->>'link' is not null
      and ${where(f)}
    group by 1 order by 2 desc limit ${limit}`);
  return (
    result as unknown as {
      rows: Array<{ link: string; clicks: number; people: number }>;
    }
  ).rows;
}

// Who did what. Each event is a condition on the send plus the time it
// happened, used for ordering and shown in the list.
export const PEOPLE_EVENTS = {
  delivered: {
    label: "Delivered",
    cond: sql`s.delivered_at is not null`,
    at: sql`s.delivered_at`,
  },
  opened: {
    label: "Opened",
    cond: sql`s.first_opened_at is not null`,
    at: sql`s.first_opened_at`,
  },
  clicked: {
    label: "Clicked",
    cond: sql`s.first_clicked_at is not null`,
    at: sql`s.first_clicked_at`,
  },
  not_opened: {
    label: "Delivered, not opened",
    cond: sql`s.delivered_at is not null and s.first_opened_at is null`,
    at: sql`s.delivered_at`,
  },
  awaiting: {
    label: "Not delivered yet",
    cond: sql`s.sent_at is not null and s.delivered_at is null and s.bounced_at is null and s.status <> 'failed'`,
    at: sql`s.sent_at`,
  },
  bounced: {
    label: "Bounced",
    cond: sql`s.bounced_at is not null`,
    at: sql`s.bounced_at`,
  },
  complained: {
    label: "Marked spam",
    cond: sql`s.complained_at is not null`,
    at: sql`s.complained_at`,
  },
  failed: {
    label: "Failed to send",
    cond: sql`s.status = 'failed'`,
    at: sql`s.created_at`,
  },
  unsubscribed: {
    label: "Unsubscribed after",
    cond: sql`s.sent_at is not null and ${UNSUBSCRIBED}`,
    at: sql`u.marketing_opt_out_at`,
  },
  converted: {
    label: "Upgraded after",
    cond: sql`s.sent_at is not null and ${CONVERTED}`,
    at: sql`(select min(p.created_at) from subscriptions p where p.user_id = s.user_id
      and p.created_at > s.sent_at and p.plan <> 'free')`,
  },
} as const;

export type PeopleEvent = keyof typeof PEOPLE_EVENTS;

export function isPeopleEvent(v: string | undefined): v is PeopleEvent {
  return Boolean(v && v in PEOPLE_EVENTS);
}

export async function outreachPeople(
  f: MetricsFilter,
  event: PeopleEvent,
  opts: { limit?: number; offset?: number } = {},
) {
  const ev = PEOPLE_EVENTS[event];
  const result = await db.execute(sql`
    select s.id, s.user_id, coalesce(u.handle, '(deleted)') as handle,
      s.to_email, s.kind, s.source, s.sent_at, s.created_at,
      ${ev.at} as event_at, s.opens, s.clicks, s.failure, s.error, s.status,
      (select array_agg(distinct e.detail->>'link') from email_events e
        where e.send_id = s.id and e.type = 'email.clicked') as links
    from email_sends s left join users u on u.id = s.user_id
    where ${where(f)} and ${ev.cond}
    order by ${ev.at} desc nulls last
    limit ${opts.limit ?? 50} offset ${opts.offset ?? 0}`);
  type Row = {
    id: string;
    user_id: string | null;
    handle: string;
    to_email: string;
    kind: string;
    source: string;
    sent_at: string | null;
    created_at: string;
    event_at: string | null;
    opens: number;
    clicks: number;
    failure: string | null;
    error: string | null;
    status: string;
    links: string[] | null;
  };
  return (result as unknown as { rows: Row[] }).rows;
}

export const rate = (part: number, whole: number) =>
  whole === 0 ? null : part / whole;

export const fmtRate = (r: number | null) =>
  r === null ? "—" : `${Math.round(r * 1000) / 10}%`;
