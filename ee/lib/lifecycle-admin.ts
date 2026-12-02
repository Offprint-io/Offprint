import { sql } from "drizzle-orm";
import {
  copyFor,
  LIFECYCLE_KINDS,
  type LifecycleKind,
  runLifecycle,
} from "@/ee/lib/lifecycle";
import { db } from "@/lib/db/client";

// Read side of the admin Outreach page: how the lifecycle job is configured,
// what it has sent, whether recipients went on to pay (against the holdout),
// and what it would send next. Admin only; addresses appear here and nowhere
// else outside the users list.

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

export function lifecycleConfig() {
  return {
    live: process.env.LIFECYCLE_EMAILS === "on",
    from: process.env.LIFECYCLE_FROM ?? "Offprint <hello@offprint.io>",
    replyTo: process.env.LIFECYCLE_REPLY_TO ?? null,
    holdoutPercent: Number(process.env.LIFECYCLE_HOLDOUT_PERCENT ?? 10),
    maxPerRun: Number(process.env.LIFECYCLE_MAX_PER_RUN ?? 100),
    resendConfigured: Boolean(process.env.RESEND_API_KEY),
    webhook: Boolean(process.env.RESEND_WEBHOOK_SECRET),
    // vercel.json
    schedule: "Daily at 15:00 UTC",
  };
}

// A recipient "converted" when a paid subscription started after the email
// was decided. Holdout rows get the same test, so the two rates compare.
const CONVERTED = sql`exists (
  select 1 from subscriptions s
  where s.user_id = e.user_id and s.created_at > e.sent_at
    and s.plan <> 'free')`;

export type KindStats = {
  kind: LifecycleKind;
  sent: number;
  manual: number;
  holdout: number;
  failed: number;
  sentConverted: number;
  holdoutConverted: number;
  lastAt: Date | null;
};

export async function outreachByKind(): Promise<KindStats[]> {
  const r = rows<{
    kind: string;
    sent: number;
    manual: number;
    holdout: number;
    failed: number;
    sent_converted: number;
    holdout_converted: number;
    last_at: string | null;
  }>(
    await db.execute(sql`
      select e.kind,
        count(*) filter (where e.outcome = 'sent' and e.source = 'auto')::int as sent,
        (select count(*)::int from email_sends m where m.kind = e.kind and m.source = 'manual'
           and m.status not in ('pending','failed')) as manual,
        count(*) filter (where e.outcome = 'holdout')::int as holdout,
        0 as failed,
        count(*) filter (where e.outcome = 'sent' and e.source = 'auto' and ${CONVERTED})::int as sent_converted,
        count(*) filter (where e.outcome = 'holdout' and ${CONVERTED})::int as holdout_converted,
        max(e.sent_at) as last_at
      from lifecycle_emails e
      group by e.kind`),
  );
  const byKind = new Map(r.map((x) => [x.kind, x]));
  return LIFECYCLE_KINDS.map((kind) => {
    const x = byKind.get(kind);
    return {
      kind,
      sent: x?.sent ?? 0,
      manual: x?.manual ?? 0,
      holdout: x?.holdout ?? 0,
      failed: x?.failed ?? 0,
      sentConverted: x?.sent_converted ?? 0,
      holdoutConverted: x?.holdout_converted ?? 0,
      lastAt: x?.last_at ? new Date(x.last_at) : null,
    };
  });
}

export async function outreachTotals() {
  const [t] = rows<{
    sent: number;
    manual: number;
    holdout: number;
    sent_converted: number;
    holdout_converted: number;
    sent7: number;
    opted_out: number;
    suppressed: number;
    eligible: number;
  }>(
    await db.execute(sql`
      select
        (select count(*)::int from lifecycle_emails e where e.outcome = 'sent' and e.source = 'auto') as sent,
        (select count(*)::int from email_sends e where e.source = 'manual' and e.status not in ('pending','failed')) as manual,
        (select count(*)::int from lifecycle_emails e where e.outcome = 'holdout') as holdout,
        (select count(distinct e.user_id)::int from lifecycle_emails e where e.outcome = 'sent' and e.source = 'auto' and ${CONVERTED}) as sent_converted,
        (select count(distinct e.user_id)::int from lifecycle_emails e where e.outcome = 'holdout' and ${CONVERTED}) as holdout_converted,
        (select count(*)::int from email_sends e where e.source <> 'test' and e.status not in ('pending','failed') and e.created_at > now() - interval '7 days') as sent7,
        (select count(*)::int from users u where u.email_suppressed_at is not null and u.deleted_at is null) as suppressed,
        (select count(*)::int from users u where u.marketing_opt_out_at is not null and u.deleted_at is null) as opted_out,
        (select count(*)::int from users u where u.deleted_at is null and u.suspended_at is null
           and u.email_verified_at is not null and u.marketing_opt_out_at is null
           and u.email_suppressed_at is null) as eligible`),
  );
  const [people] = rows<{ sent_users: number; holdout_users: number }>(
    await db.execute(sql`
      select
        count(distinct user_id) filter (where outcome = 'sent' and source = 'auto')::int as sent_users,
        count(distinct user_id) filter (where outcome = 'holdout')::int as holdout_users
      from lifecycle_emails`),
  );
  return {
    sent: t.sent,
    manual: t.manual,
    holdout: t.holdout,
    sent7: t.sent7,
    optedOut: t.opted_out,
    suppressed: t.suppressed,
    eligible: t.eligible,
    sentUsers: people.sent_users,
    holdoutUsers: people.holdout_users,
    sentConverted: t.sent_converted,
    holdoutConverted: t.holdout_converted,
  };
}

export async function recentOutreach(limit = 50) {
  return rows<{
    user_id: string;
    handle: string;
    email: string;
    kind: string;
    outcome: string;
    source: string;
    sent_at: string;
    converted: boolean;
  }>(
    await db.execute(sql`
      select e.user_id, u.handle, u.email, e.kind, e.outcome, e.source, e.sent_at,
        ${CONVERTED} as converted
      from lifecycle_emails e join users u on u.id = e.user_id
      order by e.sent_at desc
      limit ${limit}`),
  ).map((r) => ({ ...r, sentAt: new Date(r.sent_at) }));
}

export async function recentWalls(limit = 25) {
  return rows<{
    user_id: string;
    handle: string;
    kind: string;
    created_at: string;
    times: number;
  }>(
    await db.execute(sql`
      select s.user_id, u.handle, s.kind, max(s.created_at) as created_at,
        count(*)::int as times
      from upgrade_signals s join users u on u.id = s.user_id
      where s.created_at > now() - interval '30 days'
      group by s.user_id, u.handle, s.kind
      order by max(s.created_at) desc
      limit ${limit}`),
  ).map((r) => ({ ...r, at: new Date(r.created_at) }));
}

// What the next run would send, computed exactly as the job does but
// without writing or sending.
export async function nextRunPreview() {
  return runLifecycle({ live: false });
}

export function previewFor(kind: LifecycleKind) {
  return copyFor(kind, { handle: "yourhandle", displayName: "Alex Reader" });
}

// The recipient picker on /admin/outreach/send.
export const SEGMENTS = {
  all: "Everyone",
  free: "Free accounts",
  no_agent: "No agent connected",
  no_docs: "No documents",
  shared_public: "Shares public documents, none private",
  hit_wall: "Hit a paid wall (30 days)",
  never_emailed: "Never sent a product email",
} as const;
export type Segment = keyof typeof SEGMENTS;
export function isSegment(v: string): v is Segment {
  return v in SEGMENTS;
}

const SEGMENT_SQL: Record<Segment, ReturnType<typeof sql>> = {
  all: sql`true`,
  free: sql`not exists (select 1 from plan_grants g where g.user_id = u.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))
    and not exists (select 1 from subscriptions s where s.user_id = u.id and s.status in ('active','trialing','past_due'))`,
  no_agent: sql`not exists (select 1 from oauth_tokens t where t.user_id = u.id)`,
  no_docs: sql`not exists (select 1 from documents d where d.owner_id = u.id and d.deleted_at is null)`,
  shared_public: sql`(exists (select 1 from documents d join document_members m on m.document_id = d.id where d.owner_id = u.id and d.deleted_at is null and m.user_id <> u.id)
      or exists (select 1 from documents d join document_invites i on i.document_id = d.id where d.owner_id = u.id and d.deleted_at is null))
    and not exists (select 1 from documents d where d.owner_id = u.id and d.deleted_at is null and d.visibility = 'private')`,
  hit_wall: sql`exists (select 1 from upgrade_signals s where s.user_id = u.id and s.created_at > now() - interval '30 days')`,
  never_emailed: sql`not exists (select 1 from lifecycle_emails e where e.user_id = u.id and e.outcome = 'sent')`,
};

export type RecipientRow = {
  id: string;
  handle: string;
  email: string;
  createdAt: Date;
  plan: string;
  verified: boolean;
  optedOut: boolean;
  docs: number;
  agent: boolean;
  received: string[];
  lastEmailedAt: Date | null;
};

export async function searchRecipients(opts: {
  q: string;
  segment: Segment;
  limit?: number;
}): Promise<RecipientRow[]> {
  const term = opts.q.trim().replace(/^@/, "");
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const r = rows<{
    id: string;
    handle: string;
    email: string;
    created_at: string;
    plan: string | null;
    verified: boolean;
    opted_out: boolean;
    docs: number;
    agent: boolean;
    received: string[] | null;
    last_at: string | null;
  }>(
    await db.execute(sql`
      select u.id, u.handle, u.email, u.created_at,
        coalesce(
          (select g.plan from plan_grants g where g.user_id = u.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()) limit 1),
          (select s.plan from subscriptions s where s.user_id = u.id and s.status in ('active','trialing','past_due') limit 1)) as plan,
        u.email_verified_at is not null as verified,
        u.marketing_opt_out_at is not null as opted_out,
        (select count(*)::int from documents d where d.owner_id = u.id and d.deleted_at is null) as docs,
        exists (select 1 from oauth_tokens t where t.user_id = u.id) as agent,
        (select array_agg(e.kind order by e.sent_at) from lifecycle_emails e where e.user_id = u.id and e.outcome = 'sent') as received,
        (select max(e.sent_at) from lifecycle_emails e where e.user_id = u.id and e.outcome = 'sent') as last_at
      from users u
      where u.deleted_at is null and u.suspended_at is null
        and (${term === ""} or u.handle ilike ${like} or u.email ilike ${like} or u.display_name ilike ${like})
        and ${SEGMENT_SQL[opts.segment]}
      order by u.created_at desc
      limit ${opts.limit ?? 200}`),
  );
  return r.map((x) => ({
    id: x.id,
    handle: x.handle,
    email: x.email,
    createdAt: new Date(x.created_at),
    plan: x.plan ?? "free",
    verified: x.verified,
    optedOut: x.opted_out,
    docs: x.docs,
    agent: x.agent,
    received: x.received ?? [],
    lastEmailedAt: x.last_at ? new Date(x.last_at) : null,
  }));
}
