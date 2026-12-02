// Resend-backed email (SPEC §2). Without RESEND_API_KEY the send is skipped
// and callers surface the invite link directly — share-by-link still works.
//
// Sending never throws and never blocks the action that triggered it: an
// invite row, comment or read receipt is already committed by the time we get
// here, so a dead API key or an exhausted quota must not fail the request.
// Callers get an Outcome instead of an exception and decide what to show.

import { type EmailContent, renderEmail } from "@/lib/email-layout";

// Why a send did or didn't happen. "quota" and "auth" are *our* problem (a
// rate limit, an exhausted plan, a revoked key); "error" may be either side.
// Only "sent" means Resend accepted the message.
export type Outcome = "sent" | "skipped" | "quota" | "auth" | "error";

export type SentMessage = {
  kind: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
};

// Resend's documented failures. A 403 covers both a restricted key and an
// unverified domain, and 429 covers the per-second rate limit and a spent
// daily quota — all of them our side, none of them a bad address.
export function outcomeForStatus(status: number): Outcome {
  if (status >= 200 && status < 300) return "sent";
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "quota";
  return "error";
}

// Tests must never reach api.resend.com: vitest.config.ts loads the real
// .env.development.local (RESEND_API_KEY included) into every worker, so
// without this a suite that invites someone mails them for real. Suppressed
// sends land in the outbox below and report "sent", keeping callers on the
// same path a live send takes. EMAIL_SUPPRESS=1 is also an ops kill switch;
// EMAIL_SUPPRESS=0 opts a test back into the network path.
function suppressed(): boolean {
  const flag = process.env.EMAIL_SUPPRESS;
  if (flag === "1") return true;
  if (flag === "0") return false;
  return process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
}

const outbox: SentMessage[] = [];

// What a suppressed run would have sent, oldest first. Assert on this instead
// of stubbing fetch.
export function emailOutbox(): readonly SentMessage[] {
  return outbox;
}

export function resetEmailOutbox(): void {
  outbox.length = 0;
}

// What one send attempt came to: the Outcome, Resend's message id when it
// accepted the message (webhook events refer to it), and the HTTP status and
// error text when it didn't.
export type SendResult = {
  outcome: Outcome;
  messageId: string | null;
  status: number | null;
  error: string | null;
};

// Sender addresses. Self-hosted deployments set EMAIL_FROM (one address for
// everything) or the two specific ones; the domain must be verified in Resend.
const NOTIFICATIONS_FROM =
  process.env.EMAIL_FROM_NOTIFICATIONS ??
  process.env.EMAIL_FROM ??
  "Offprint <notifications@offprint.io>";
const INVITES_FROM =
  process.env.EMAIL_FROM_INVITES ??
  process.env.EMAIL_FROM ??
  "Offprint <invites@offprint.io>";

async function send(
  kind: string,
  message: {
    from: string;
    to: string;
    subject: string;
    reply_to?: string;
    headers?: Record<string, string>;
  },
  content: EmailContent,
): Promise<Outcome> {
  return (await sendDetailed(kind, message, content)).outcome;
}

let outboxSeq = 0;

async function sendDetailed(
  kind: string,
  message: {
    from: string;
    to: string;
    subject: string;
    reply_to?: string;
    headers?: Record<string, string>;
  },
  content: EmailContent,
  idempotencyKey?: string,
): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    return {
      outcome: "skipped",
      messageId: null,
      status: null,
      error: "RESEND_API_KEY is not set",
    };
  }
  const { html, text } = renderEmail(content);
  const body = { ...message, to: [message.to], html, text };
  if (suppressed()) {
    outbox.push({
      kind,
      to: body.to,
      subject: body.subject,
      html,
      text,
      headers: message.headers,
      idempotencyKey,
    });
    outboxSeq += 1;
    return {
      outcome: "sent",
      messageId: `test_${Date.now()}_${outboxSeq}`,
      status: 200,
      error: null,
    };
  }
  let outcome: Outcome;
  let messageId: string | null = null;
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    });
    status = res.status;
    outcome = outcomeForStatus(res.status);
    // Resend answers { id } on success and { message, name } on failure.
    const payload = (await res.json().catch(() => null)) as {
      id?: string;
      message?: string;
    } | null;
    if (outcome === "sent") {
      messageId = payload?.id ?? null;
    } else {
      error = (payload?.message ?? `HTTP ${res.status}`).slice(0, 500);
      // Status and kind only — never the recipient.
      console.warn(`[email] ${kind} not sent: ${res.status} (${outcome})`);
    }
  } catch (err) {
    // Network failure, DNS, timeout. Analytics gets the same treatment in
    // lib/analytics.ts: telemetry and notifications never break the product.
    outcome = "error";
    error = String(err instanceof Error ? err.message : err).slice(0, 500);
    console.warn(`[email] ${kind} not sent:`, err);
  }
  return { outcome, messageId, status, error };
}

export async function sendCommentEmail(input: {
  to: string;
  documentTitle: string;
  documentUrl: string;
  commenterHandle: string;
  excerpt: string;
  // A reply on an existing thread, mailed to everyone present on it. Without
  // it this is a new comment, mailed to the document's owner.
  thread?: { asOwner: boolean };
}): Promise<Outcome> {
  const reply = input.thread !== undefined;
  return send(
    "comment",
    {
      from: NOTIFICATIONS_FROM,
      to: input.to,
      subject: `${reply ? "New reply on" : "New comment on"} "${input.documentTitle}"`,
    },
    {
      preview: `@${input.commenterHandle}: ${input.excerpt}`,
      slug: reply ? "New reply" : "New comment",
      heading: input.documentTitle,
      paragraphs: [
        reply
          ? `@${input.commenterHandle} replied to a comment thread you're part of.`
          : `@${input.commenterHandle} left a comment on your document.`,
      ],
      quote: { text: input.excerpt, attribution: `@${input.commenterHandle}` },
      action: { label: "Read and reply", url: input.documentUrl },
      reason:
        reply && !input.thread?.asOwner
          ? "You're getting this because you took part in this comment thread."
          : "You're getting this because you own this document.",
    },
  );
}

export async function sendInviteEmail(input: {
  to: string;
  documentTitle: string;
  inviteUrl: string;
  role: string;
}): Promise<Outcome> {
  return send(
    "invite",
    {
      from: INVITES_FROM,
      to: input.to,
      subject: `You've been invited to "${input.documentTitle}"`,
    },
    {
      preview: `You've been invited as a ${input.role}.`,
      slug: `Invitation · ${input.role}`,
      heading: input.documentTitle,
      paragraphs: [
        `You've been invited as a ${input.role} on this document. Accept the invite to read it, comment, and follow every revision.`,
      ],
      action: { label: "Accept the invite", url: input.inviteUrl },
      note: "This link expires in 14 days.",
      reason: `This invitation was sent to ${input.to}. If you weren't expecting it, you can ignore this email.`,
    },
  );
}

// A restricted share link's invitation: the link inside both opens the
// document and proves the address, so no account is needed.
export async function sendReaderInviteEmail(input: {
  to: string;
  documentTitle: string;
  sharedBy: string;
  readUrl: string;
}): Promise<Outcome> {
  return send(
    "reader-invite",
    {
      from: INVITES_FROM,
      to: input.to,
      subject: `${input.sharedBy} shared "${input.documentTitle}" with you`,
    },
    {
      preview: `${input.sharedBy} shared a document with you on Offprint.`,
      slug: "Shared with you",
      heading: input.documentTitle,
      paragraphs: [
        `${input.sharedBy} shared this document with you on Offprint.`,
      ],
      action: { label: "Read the document", url: input.readUrl },
      note: `This link is for ${input.to} only. ${input.sharedBy} can see when you open the document.`,
      reason: `Sent to ${input.to} because ${input.sharedBy} shared a document with this address.`,
    },
  );
}

// "Send me a new link" from a restricted link's gate, for another device or
// after the reading cookie lapsed.
export async function sendReaderLinkEmail(input: {
  to: string;
  documentTitle: string;
  readUrl: string;
}): Promise<Outcome> {
  return send(
    "reader-link",
    {
      from: INVITES_FROM,
      to: input.to,
      subject: `Your link to "${input.documentTitle}"`,
    },
    {
      preview: "Your new reading link. It works for one hour.",
      slug: "Your reading link",
      heading: input.documentTitle,
      paragraphs: ["Here's your new link to this document."],
      action: { label: "Open the document", url: input.readUrl },
      note: "This link works for one hour.",
      reason:
        "You asked for a new link. If you didn't, you can ignore this email.",
    },
  );
}

// Read receipt: the first time a named reader opens the document.
export async function sendOpenedEmail(input: {
  to: string;
  documentTitle: string;
  reader: string;
  settingsUrl: string;
}): Promise<Outcome> {
  return send(
    "opened",
    {
      from: NOTIFICATIONS_FROM,
      to: input.to,
      subject: `${input.reader} opened "${input.documentTitle}"`,
    },
    {
      preview: `${input.reader} opened your document for the first time.`,
      slug: "Read receipt",
      heading: input.documentTitle,
      paragraphs: [`${input.reader} opened this document for the first time.`],
      action: { label: "See who has read it", url: input.settingsUrl },
      reason:
        "You're getting this because read receipts are on for this document.",
    },
  );
}

// A webhook endpoint started failing. Sent once per outage (lib/webhooks.ts
// decides when), so it has to say everything: what failed, why, and what
// happens if it keeps failing.
export async function sendWebhookFailureEmail(input: {
  to: string;
  endpointUrl: string;
  error: string;
  settingsUrl: string;
  pauseAfter: number;
}): Promise<Outcome> {
  return send(
    "webhook-failure",
    {
      from: NOTIFICATIONS_FROM,
      to: input.to,
      subject: "A webhook delivery failed",
    },
    {
      preview: `Offprint couldn't deliver an event to ${input.endpointUrl}.`,
      slug: "Webhook failing",
      heading: "A webhook delivery failed",
      paragraphs: [
        `Offprint couldn't deliver an event to ${input.endpointUrl}. Deliveries aren't retried, so that event is only in the endpoint's delivery log now.`,
        `We won't email again while it keeps failing. After ${input.pauseAfter} failures in a row the endpoint pauses itself; resume it from Settings once the receiver is back.`,
      ],
      quote: { text: input.error },
      action: { label: "See recent deliveries", url: input.settingsUrl },
      reason:
        "You're getting this because you own this webhook endpoint on Offprint.",
    },
  );
}

// A review was requested on a document: sent to everyone who can approve it
// (never the requester). The link opens the changes since the recipient last
// looked, so they review the difference rather than the whole text.
export async function sendReviewRequestedEmail(input: {
  to: string;
  documentTitle: string;
  requester: string;
  revision: number;
  documentUrl: string;
  // Side-by-side changes page; null when there is nothing earlier to compare.
  changesUrl: string | null;
  changesSince: number | null;
}): Promise<Outcome> {
  const since =
    input.changesSince === null
      ? null
      : input.changesSince === input.revision - 1
        ? "what changed in this revision"
        : `what changed since revision ${input.changesSince}, the last one you opened`;
  return send(
    "review-requested",
    {
      from: NOTIFICATIONS_FROM,
      to: input.to,
      subject: `${input.requester} asked for your review of "${input.documentTitle}"`,
    },
    {
      preview: `${input.requester} asked you to review revision ${input.revision}.`,
      slug: "Review requested",
      heading: input.documentTitle,
      paragraphs: [
        `${input.requester} asked for a review of revision ${input.revision}. You can approve it, or send it back with what needs to change.`,
        ...(since ? [`The link below shows ${since}.`] : []),
      ],
      action: {
        label: input.changesUrl ? "Review the changes" : "Open the document",
        url: input.changesUrl ?? input.documentUrl,
      },
      reason:
        "You're getting this because you can approve this document on Offprint.",
    },
  );
}

// Product (lifecycle) email: getting started, and following up on a paid
// feature someone reached for. Unlike everything above it can be turned off,
// so it carries RFC 8058 one-click unsubscribe headers (required by Gmail and
// Yahoo for bulk senders) and a visible link in the footer. The from address
// is configurable so it can move to a subdomain with its own reputation.
export async function sendLifecycleEmail(input: {
  kind: string;
  to: string;
  subject: string;
  content: Omit<EmailContent, "unsubscribeUrl">;
  unsubscribeUrl: string;
  idempotencyKey?: string;
  // Replaces the sender's display name, same address (e.g. "Jon from Offprint").
  fromName?: string;
}): Promise<SendResult> {
  const replyTo = process.env.LIFECYCLE_REPLY_TO;
  const from = process.env.LIFECYCLE_FROM ?? "Offprint <hello@offprint.io>";
  return sendDetailed(
    `lifecycle:${input.kind}`,
    {
      from: input.fromName ? withDisplayName(from, input.fromName) : from,
      to: input.to,
      subject: input.subject,
      ...(replyTo ? { reply_to: replyTo } : {}),
      headers: {
        "List-Unsubscribe": `<${input.unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    },
    { ...input.content, unsubscribeUrl: input.unsubscribeUrl },
    input.idempotencyKey,
  );
}

// "Offprint <hello@x>" -> "Jon from Offprint <hello@x>".
export function withDisplayName(from: string, name: string): string {
  const address = from.match(/<([^>]+)>/)?.[1] ?? from.trim();
  return `${name.replace(/[<>"]/g, "")} <${address}>`;
}
