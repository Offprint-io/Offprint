import { createHmac, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { emailEvents, emailSends, users } from "@/lib/db/schema";
import type { SendResult } from "@/lib/email";

// The product-email log: one email_sends row per attempt, moved along by
// Resend's webhook events (POST /api/webhooks/resend). A hard bounce or a
// spam complaint suppresses the address for every later product email.

export type SendSource = "auto" | "manual" | "test";

// Record an attempt before calling Resend, so a crash mid-send still leaves
// a 'pending' row rather than nothing.
export async function startSend(input: {
  userId: string | null;
  toEmail: string;
  kind: string;
  source: SendSource;
  sentBy?: string | null;
  subject: string;
}): Promise<string> {
  const [row] = await db
    .insert(emailSends)
    .values({
      userId: input.userId,
      toEmail: input.toEmail,
      kind: input.kind,
      source: input.source,
      sentBy: input.sentBy ?? null,
      subject: input.subject,
      status: "pending",
    })
    .returning({ id: emailSends.id });
  return row.id;
}

export async function finishSend(id: string, r: SendResult): Promise<void> {
  const now = new Date();
  await db
    .update(emailSends)
    .set(
      r.outcome === "sent"
        ? {
            status: "sent",
            messageId: r.messageId,
            sentAt: now,
            updatedAt: now,
          }
        : {
            status: "failed",
            failure: r.outcome,
            error: r.error,
            httpStatus: r.status,
            updatedAt: now,
          },
    )
    .where(eq(emailSends.id, id));
}

// ---------------------------------------------------------------------------
// Webhooks. Resend signs them with Svix: HMAC-SHA256 over
// `${svix-id}.${svix-timestamp}.${body}`, keyed with the base64 part of the
// endpoint's whsec_ secret, sent as space-separated "v1,<sig>" entries.
// ---------------------------------------------------------------------------

const TOLERANCE_SECONDS = 5 * 60;

export function verifyResendSignature(
  secret: string,
  headers: {
    id: string | null;
    timestamp: string | null;
    signature: string | null;
  },
  body: string,
  now = Date.now(),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > TOLERANCE_SECONDS) {
    return false;
  }
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest();
  return signature.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// Signs a payload the way Resend does, for tests.
export function signResendPayload(
  secret: string,
  id: string,
  timestamp: number,
  body: string,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${sig}`;
}

export type ResendEvent = {
  type: string;
  created_at: string;
  data: {
    email_id?: string;
    to?: string[];
    bounce?: { type?: string; subType?: string; message?: string };
    click?: { link?: string; timestamp?: string };
    failed?: { reason?: string };
    [k: string]: unknown;
  };
};

// A later state never moves a row back to an earlier one: a late
// "delivered" after an "opened" leaves it opened. Bounced and complained
// always win.
const RANK: Record<string, number> = {
  pending: 0,
  failed: 1,
  sent: 2,
  delivery_delayed: 3,
  delivered: 4,
  opened: 5,
  clicked: 6,
  bounced: 9,
  complained: 10,
};

const STATUS_FOR: Record<string, string> = {
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.delivery_delayed": "delivery_delayed",
  "email.opened": "opened",
  "email.clicked": "clicked",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.failed": "failed",
};

export type ApplyResult = "applied" | "duplicate" | "unknown_message";

export async function applyResendEvent(
  svixId: string,
  event: ResendEvent,
): Promise<ApplyResult> {
  const messageId = event.data.email_id ?? null;
  const at = new Date(event.created_at);
  const occurredAt = Number.isNaN(at.getTime()) ? new Date() : at;
  const send = messageId
    ? await db.query.emailSends.findFirst({
        where: eq(emailSends.messageId, messageId),
      })
    : undefined;

  const detail =
    event.type === "email.clicked"
      ? { link: event.data.click?.link ?? null }
      : event.type === "email.bounced"
        ? (event.data.bounce ?? null)
        : event.type === "email.failed"
          ? (event.data.failed ?? null)
          : null;

  const inserted = await db
    .insert(emailEvents)
    .values({
      svixId,
      sendId: send?.id ?? null,
      messageId,
      type: event.type,
      detail,
      occurredAt,
    })
    .onConflictDoNothing()
    .returning({ id: emailEvents.id });
  if (inserted.length === 0) return "duplicate";
  // Transactional emails (invites, comments) aren't in the log; their events
  // are kept above but change nothing.
  if (!send) return "unknown_message";

  const next = STATUS_FOR[event.type];
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (next && (RANK[next] ?? 0) > (RANK[send.status] ?? 0)) set.status = next;

  switch (event.type) {
    case "email.delivered":
      set.deliveredAt = send.deliveredAt ?? occurredAt;
      break;
    case "email.opened":
      set.firstOpenedAt = send.firstOpenedAt ?? occurredAt;
      set.lastOpenedAt = occurredAt;
      set.opens = sql`${emailSends.opens} + 1`;
      break;
    case "email.clicked":
      set.firstClickedAt = send.firstClickedAt ?? occurredAt;
      set.clicks = sql`${emailSends.clicks} + 1`;
      // A click implies an open, even when the open pixel was blocked.
      set.firstOpenedAt = send.firstOpenedAt ?? occurredAt;
      break;
    case "email.bounced":
      set.bouncedAt = send.bouncedAt ?? occurredAt;
      set.failure = `bounce:${event.data.bounce?.type ?? "unknown"}`;
      set.error = event.data.bounce?.message?.slice(0, 500) ?? null;
      break;
    case "email.complained":
      set.complainedAt = send.complainedAt ?? occurredAt;
      break;
    case "email.failed":
      set.failure = "rejected";
      set.error = event.data.failed?.reason?.slice(0, 500) ?? null;
      break;
  }
  await db.update(emailSends).set(set).where(eq(emailSends.id, send.id));

  // Stop product email to an address that hard-bounced or complained.
  const permanent =
    event.type === "email.complained" ||
    (event.type === "email.bounced" &&
      (event.data.bounce?.type ?? "").toLowerCase() === "permanent");
  if (permanent && send.userId) {
    await db
      .update(users)
      .set({
        emailSuppressedAt: occurredAt,
        emailSuppressedReason:
          event.type === "email.complained" ? "spam complaint" : "hard bounce",
      })
      .where(eq(users.id, send.userId));
  }
  return "applied";
}

// For the admin pages.
export async function sendHistory(opts: {
  userId?: string;
  limit?: number;
  offset?: number;
  status?: string;
}) {
  const where = sql`true
    ${opts.userId ? sql`and s.user_id = ${opts.userId}` : sql``}
    ${opts.status ? sql`and s.status = ${opts.status}` : sql``}`;
  const result = await db.execute(sql`
    select s.id, s.user_id, coalesce(u.handle, '(deleted)') as handle,
      s.to_email, s.kind, s.source, s.subject, s.status, s.failure, s.error,
      s.created_at, s.sent_at, s.delivered_at, s.first_opened_at, s.opens,
      s.first_clicked_at, s.clicks, s.bounced_at, s.complained_at,
      a.handle as sent_by_handle
    from email_sends s
    left join users u on u.id = s.user_id
    left join users a on a.id = s.sent_by
    where ${where}
    order by s.created_at desc
    limit ${opts.limit ?? 50} offset ${opts.offset ?? 0}`);
  type Row = {
    id: string;
    user_id: string | null;
    handle: string;
    to_email: string;
    kind: string;
    source: string;
    subject: string;
    status: string;
    failure: string | null;
    error: string | null;
    created_at: string;
    sent_at: string | null;
    delivered_at: string | null;
    first_opened_at: string | null;
    opens: number;
    first_clicked_at: string | null;
    clicks: number;
    bounced_at: string | null;
    complained_at: string | null;
    sent_by_handle: string | null;
  };
  return (result as unknown as { rows: Row[] }).rows;
}

export async function eventsForSend(sendId: string) {
  return db
    .select()
    .from(emailEvents)
    .where(eq(emailEvents.sendId, sendId))
    .orderBy(emailEvents.occurredAt);
}

// Engagement per email kind, product emails only (tests excluded).
export async function engagementByKind(days = 90) {
  const result = await db.execute(sql`
    select kind,
      count(*)::int as attempts,
      count(*) filter (where status <> 'failed' and status <> 'pending')::int as sent,
      count(*) filter (where status = 'failed')::int as failed,
      count(*) filter (where delivered_at is not null)::int as delivered,
      count(*) filter (where first_opened_at is not null)::int as opened,
      count(*) filter (where first_clicked_at is not null)::int as clicked,
      count(*) filter (where bounced_at is not null)::int as bounced,
      count(*) filter (where complained_at is not null)::int as complained
    from email_sends
    where source <> 'test' and created_at > now() - make_interval(days => ${days})
    group by kind`);
  type Row = {
    kind: string;
    attempts: number;
    sent: number;
    failed: number;
    delivered: number;
    opened: number;
    clicked: number;
    bounced: number;
    complained: number;
  };
  return (result as unknown as { rows: Row[] }).rows;
}
