import { and, count, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  abuseReports,
  comments,
  documents,
  oauthTokens,
  projects,
  revisions,
  users,
} from "@/lib/db/schema";

// Product-health numbers for the admin overview, straight from the database
// (exact, and covers agent activity that never touches a browser). Counts only:
// nothing here reads document content.

const DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const num = (v: unknown) => Number(v ?? 0);

export type DailySeries = { days: string[]; counts: Record<string, number[]> };

// Last `DAYS` UTC days, oldest first, with gaps filled with zero.
function dayRange(): string[] {
  const out: string[] = [];
  const today = new Date();
  for (let i = DAYS - 1; i >= 0; i--) {
    out.push(new Date(today.getTime() - i * DAY_MS).toISOString().slice(0, 10));
  }
  return out;
}

function fill(
  days: string[],
  rows: Array<{ day: string; key: string; n: unknown }>,
  keys: string[],
): DailySeries {
  const counts: Record<string, number[]> = {};
  for (const k of keys) counts[k] = days.map(() => 0);
  for (const r of rows) {
    const i = days.indexOf(r.day);
    if (i >= 0 && counts[r.key]) counts[r.key][i] = num(r.n);
  }
  return { days, counts };
}

export async function getOverviewStats() {
  const now = Date.now();
  const d7 = new Date(now - 7 * DAY_MS);
  const d30 = new Date(now - DAYS * DAY_MS);
  const days = dayRange();
  const bucket = (col: unknown) =>
    sql<string>`to_char(date_trunc('day', ${col} at time zone 'UTC'), 'YYYY-MM-DD')`;

  const [
    [u],
    [d],
    [r],
    [c],
    [p],
    [a],
    [reports],
    activeRows,
    topClients,
    signupRows,
    docRows,
    revRows,
  ] = await Promise.all([
    db
      .select({
        total: count(),
        suspended: sql<number>`count(*) filter (where ${users.suspendedAt} is not null)`,
        new7: sql<number>`count(*) filter (where ${users.createdAt} >= ${d7.toISOString()})`,
        new30: sql<number>`count(*) filter (where ${users.createdAt} >= ${d30.toISOString()})`,
      })
      .from(users)
      .where(isNull(users.deletedAt)),
    db
      .select({
        live: count(),
        private: sql<number>`count(*) filter (where ${documents.visibility} = 'private')`,
        bytes: sql<number>`coalesce(sum(${documents.contentBytes}), 0)`,
      })
      .from(documents)
      .where(isNull(documents.deletedAt)),
    db
      .select({
        total: count(),
        agent: sql<number>`count(*) filter (where ${revisions.authorKind} = 'agent')`,
        last7: sql<number>`count(*) filter (where ${revisions.createdAt} >= ${d7.toISOString()})`,
      })
      .from(revisions),
    db
      .select({
        total: count(),
        open: sql<number>`count(*) filter (where ${comments.parentId} is null and ${comments.resolvedAt} is null)`,
        agent: sql<number>`count(*) filter (where ${comments.authorKind} = 'agent')`,
      })
      .from(comments),
    db
      .select({ total: count() })
      .from(projects)
      .where(isNull(projects.deletedAt)),
    db
      .select({
        clients: sql<number>`count(distinct ${oauthTokens.clientId})`,
        users: sql<number>`count(distinct ${oauthTokens.userId})`,
      })
      .from(oauthTokens)
      .where(
        and(
          // A connection lives as long as its refresh token (access tokens
          // expire within minutes).
          eq(oauthTokens.kind, "refresh"),
          isNull(oauthTokens.revokedAt),
          sql`${oauthTokens.expiresAt} > now()`,
        ),
      ),
    db
      .select({ open: count() })
      .from(abuseReports)
      .where(isNull(abuseReports.resolvedAt)),
    db.execute(sql`
      select count(*)::int as n from (
        select author_user_id as u from revisions
          where created_at >= ${d7.toISOString()} and author_user_id is not null
        union
        select author_user_id from comments
          where created_at >= ${d7.toISOString()} and author_user_id is not null
        union
        select user_id from oauth_tokens where last_used_at >= ${d7.toISOString()}
      ) t`),
    db
      .select({
        name: revisions.oauthClientName,
        n: count(),
      })
      .from(revisions)
      .where(
        and(
          eq(revisions.authorKind, "agent"),
          isNotNull(revisions.oauthClientName),
          gte(revisions.createdAt, d30),
        ),
      )
      .groupBy(revisions.oauthClientName)
      .orderBy(desc(count()))
      .limit(8),
    db
      .select({ day: bucket(users.createdAt), n: count() })
      .from(users)
      .where(and(isNull(users.deletedAt), gte(users.createdAt, d30)))
      .groupBy(bucket(users.createdAt)),
    db
      .select({ day: bucket(documents.createdAt), n: count() })
      .from(documents)
      .where(gte(documents.createdAt, d30))
      .groupBy(bucket(documents.createdAt)),
    db
      .select({
        day: bucket(revisions.createdAt),
        key: revisions.authorKind,
        n: count(),
      })
      .from(revisions)
      .where(gte(revisions.createdAt, d30))
      .groupBy(bucket(revisions.createdAt), revisions.authorKind),
  ]);

  const activeUsers7 = num(
    (activeRows as unknown as { rows: Array<{ n: unknown }> }).rows?.[0]?.n,
  );

  return {
    users: {
      total: num(u.total),
      suspended: num(u.suspended),
      new7: num(u.new7),
      new30: num(u.new30),
      active7: activeUsers7,
    },
    documents: {
      live: num(d.live),
      private: num(d.private),
      public: num(d.live) - num(d.private),
      bytes: num(d.bytes),
    },
    projects: num(p.total),
    revisions: {
      total: num(r.total),
      agent: num(r.agent),
      human: num(r.total) - num(r.agent),
      last7: num(r.last7),
    },
    comments: { total: num(c.total), open: num(c.open), agent: num(c.agent) },
    agents: { clients: num(a.clients), users: num(a.users) },
    openReports: num(reports.open),
    topClients: topClients.map((t) => ({ name: t.name ?? "", n: num(t.n) })),
    signups: fill(
      days,
      signupRows.map((x) => ({ day: x.day, key: "users", n: x.n })),
      ["users"],
    ),
    docsCreated: fill(
      days,
      docRows.map((x) => ({ day: x.day, key: "documents", n: x.n })),
      ["documents"],
    ),
    revisionsDaily: fill(
      days,
      revRows.map((x) => ({ day: x.day, key: x.key, n: x.n })),
      ["agent", "human"],
    ),
  };
}

export type OverviewStats = Awaited<ReturnType<typeof getOverviewStats>>;
