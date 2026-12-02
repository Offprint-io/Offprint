import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  UPGRADE_SIGNAL_KINDS,
  type UpgradeSignalKind,
} from "@/ee/lib/upgrade-signals";
import { db } from "@/lib/db/client";
import { lifecycleEmails, users } from "@/lib/db/schema";
import { type Outcome, sendLifecycleEmail } from "@/lib/email";
import { finishSend, type SendSource, startSend } from "@/lib/email-events";
import type { EmailContent, EmailLink } from "@/lib/email-layout";
import { getEntitlements } from "@/lib/entitlements";
import { SITE_HANDLE, SITE_URL } from "@/lib/site";

// Product (lifecycle) emails, decided once a day by /api/cron/lifecycle.
//
// Each rule fires at most once per account (lifecycle_emails has one row per
// user and kind), an account gets at most one product email every few days,
// and only Free accounts that verified their address and haven't opted out
// are considered. A fixed slice of accounts is held out: the job records
// what it would have sent them and sends nothing, so conversion with and
// without these emails can be compared.
//
// Sending is off unless LIFECYCLE_EMAILS=on. Otherwise the job is a dry run:
// it reports what it would send and writes nothing.

const DAY_MS = 24 * 60 * 60 * 1000;
// No product email within this many days of the last one.
const MIN_GAP_DAYS = 3;
// A paid wall older than this is stale; don't follow up on it.
const SIGNAL_WINDOW_DAYS = 7;
// The welcome email goes out once an account is this old (so roughly the
// day after signing up, whenever the daily job next runs)...
export const WELCOME_MIN_AGE_HOURS = 16;
// ...and not to accounts older than this: someone who joined weeks before
// the welcome email existed shouldn't get one now.
export const WELCOME_MAX_AGE_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;
// Jon's check-in goes to accounts with at least this many live documents
// that have had the account this long: real users, not a first look.
export const CHECKIN_MIN_DOCS = 2;
export const CHECKIN_MIN_AGE_DAYS = 3;
// Kinds that go to every plan (not upgrade nudges) and skip the holdout
// (nothing to measure lift on).
const ALL_PLANS = new Set<LifecycleKind>(["welcome", "founder_checkin"]);
const NO_HOLDOUT = new Set<LifecycleKind>(["founder_checkin"]);
// The check-in comes from Jon, by name.
export const FROM_NAME: Partial<Record<LifecycleKind, string>> = {
  founder_checkin: "Jon from Offprint",
};

export type LifecycleKind =
  | "welcome"
  | "founder_checkin"
  | "connect_agent"
  | "first_publish"
  | "share_privately"
  | `wall_${UpgradeSignalKind}`;

// Every email the job can send, in the order the admin page lists them.
export const LIFECYCLE_KINDS: readonly LifecycleKind[] = [
  "welcome",
  "founder_checkin",
  "connect_agent",
  "first_publish",
  "share_privately",
  ...UPGRADE_SIGNAL_KINDS.map((k) => `wall_${k}` as const),
];

export function isLifecycleKind(value: string): value is LifecycleKind {
  return (LIFECYCLE_KINDS as readonly string[]).includes(value);
}

export type Candidate = {
  id: string;
  email: string;
  handle: string;
  displayName?: string | null;
  createdAt: Date;
  // Has ever held an OAuth connection or API key.
  connected: boolean;
  connectedAt: Date | null;
  liveDocs: number;
  privateDocs: number;
  // Owns a document someone else was invited to or added to.
  sharedWithOthers: boolean;
  // Paid walls hit inside the signal window.
  recentSignals: UpgradeSignalKind[];
  // Kinds already decided for this account (sent or held out).
  alreadySent: string[];
  lastSentAt: Date | null;
};

export type Decision = { userId: string; kind: LifecycleKind };

// The welcome email comes first, once per account, from 16 hours after
// signing up. After it, the rule order is the priority: a paid wall someone
// just hit beats every getting-started nudge.
export function chooseEmail(c: Candidate, now: Date): LifecycleKind | null {
  const ageMs = now.getTime() - c.createdAt.getTime();
  if (
    !c.alreadySent.includes("welcome") &&
    ageMs >= WELCOME_MIN_AGE_HOURS * HOUR_MS &&
    ageMs <= WELCOME_MAX_AGE_DAYS * DAY_MS
  ) {
    // An account that already got some product email (an admin sent one
    // by hand) still gets its welcome, just not inside the gap.
    if (
      !c.lastSentAt ||
      now.getTime() - c.lastSentAt.getTime() >= MIN_GAP_DAYS * DAY_MS
    ) {
      return "welcome";
    }
    return null;
  }
  if (
    c.lastSentAt &&
    now.getTime() - c.lastSentAt.getTime() < MIN_GAP_DAYS * DAY_MS
  ) {
    return null;
  }
  const sent = new Set(c.alreadySent);
  const ageDays = (now.getTime() - c.createdAt.getTime()) / DAY_MS;

  // Several walls in the window: follow up on the one Pro is mostly sold on
  // (privacy) before the rest, in the catalogue's order.
  for (const kind of UPGRADE_SIGNAL_KINDS) {
    if (!c.recentSignals.includes(kind)) continue;
    const k = `wall_${kind}` as const;
    if (!sent.has(k)) return k;
  }
  if (!c.connected && c.liveDocs === 0 && ageDays >= 1) {
    return sent.has("connect_agent") ? null : "connect_agent";
  }
  if (
    c.connected &&
    c.liveDocs === 0 &&
    c.connectedAt &&
    now.getTime() - c.connectedAt.getTime() >= DAY_MS
  ) {
    return sent.has("first_publish") ? null : "first_publish";
  }
  if (
    c.sharedWithOthers &&
    c.privateDocs === 0 &&
    ageDays >= 3 &&
    !sent.has("share_privately")
  ) {
    return "share_privately";
  }
  // Last: Jon's check-in, once someone is really using it.
  if (
    c.liveDocs >= CHECKIN_MIN_DOCS &&
    ageDays >= CHECKIN_MIN_AGE_DAYS &&
    !sent.has("founder_checkin")
  ) {
    return "founder_checkin";
  }
  return null;
}

// Stable per account, so someone never moves between groups.
export function inHoldout(userId: string, percent: number): boolean {
  if (percent <= 0) return false;
  const h = createHash("sha256").update(`lifecycle-holdout:${userId}`).digest();
  return h.readUInt16BE(0) % 100 < percent;
}

// ---------------------------------------------------------------------------
// Unsubscribe links: an HMAC of the user id, so a link works without signing
// in and can't be forged for someone else.
// ---------------------------------------------------------------------------

function unsubscribeMac(userId: string): string {
  const pepper = process.env.TOKEN_HASH_PEPPER;
  if (!pepper) throw new Error("TOKEN_HASH_PEPPER is not set");
  return createHmac("sha256", pepper)
    .update(`unsubscribe:${userId}`)
    .digest("base64url")
    .slice(0, 32);
}

export function unsubscribeUrl(userId: string): string {
  return `${SITE_URL}/api/unsubscribe?u=${userId}&t=${unsubscribeMac(userId)}`;
}

export function verifyUnsubscribe(userId: string, token: string): boolean {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return false;
  const expected = Buffer.from(unsubscribeMac(userId));
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function setMarketingOptOut(userId: string, optOut: boolean) {
  await db
    .update(users)
    .set({ marketingOptOutAt: optOut ? new Date() : null })
    .where(eq(users.id, userId));
}

// ---------------------------------------------------------------------------
// Copy. Agent-neutral (PRODUCT.md): never name a client or model.
// ---------------------------------------------------------------------------

const REASON =
  "You're getting this because you have an Offprint account. These product emails are separate from comment and invite notifications.";

function link(path: string, kind: string): string {
  const url = new URL(path, SITE_URL);
  url.searchParams.set("utm_source", "lifecycle");
  url.searchParams.set("utm_medium", "email");
  url.searchParams.set("utm_campaign", kind);
  return url.toString();
}

type Copy = { subject: string; content: Omit<EmailContent, "unsubscribeUrl"> };

const BILLING = "/settings/billing";

// What each paid wall was, in the reader's terms, and what Pro changes.
const WALLS: Record<UpgradeSignalKind, { what: string; pro: string }> = {
  private_documents: {
    what: "A document on your account was refused as private: private documents need Pro.",
    pro: "On Pro, your agent can publish documents only the people you invite can open. Everything else stays as it is.",
  },
  clean_urls: {
    what: "A request on your account asked for a custom URL, which needs Pro.",
    pro: "On Pro, documents can have clean addresses with no random suffix, and you can change a document's URL while old links keep redirecting.",
  },
  history: {
    what: "Someone asked for a revision older than the 30 days of history the Free plan keeps.",
    pro: "Pro keeps every revision of every document, for as long as the document exists.",
  },
  share_links: {
    what: "A request on your account tried to create a share link, which needs Pro.",
    pro: "On Pro, share links can expire, carry a password, or work only for the addresses you name, and you can see who opened them.",
  },
  approvals: {
    what: "A review was requested on one of your documents, and approvals need Pro.",
    pro: "On Pro, you can ask for a review and see who approved which revision.",
  },
  webhooks: {
    what: "Your account tried to set up a webhook, which needs Pro.",
    pro: "On Pro, Offprint posts signed events to your endpoints when someone comments or reviews, so your agent can act on feedback without polling.",
  },
  scoped_connections: {
    what: "Your account tried to limit a connection to some projects or to read-only access, which needs Pro.",
    pro: "On Pro, each agent connection or API key can be held to the projects and permissions you choose.",
  },
  personal_tokens: {
    what: "Your account reached the Free plan's limit of one API key.",
    pro: "Pro allows ten API keys, so each script or client can have its own and be revoked on its own.",
  },
  projects: {
    what: "Your account tried to create a second project. The Free plan has one.",
    pro: "Pro allows 50 projects, each with its own collaborators.",
  },
  members: {
    what: "One of your documents or projects reached the Free plan's collaborator limit.",
    pro: "Pro allows 25 collaborators per document and per project.",
  },
  daily_quota: {
    what: "Your account reached the Free plan's daily limit on new documents, updates or comments.",
    pro: "Pro raises the daily limits tenfold: 200 new documents and 2,000 updates a day.",
  },
  storage: {
    what: "Your account reached the Free plan's limit of 100 documents or 100 MB.",
    pro: "Pro holds 2,000 documents and 5 GB.",
  },
};

// What Pro adds, each linked to where it's explained. In the welcome email.
function proFeatureLinks(kind: string): EmailLink[] {
  return [
    {
      label: "Private documents",
      url: link("/faq#who-can-read", kind),
      description:
        "Only you and the people you invite can open them. Free documents are unlisted but readable by anyone with the link.",
    },
    {
      label: "Webhooks for comments and reviews",
      url: link("/@offprint/agent-comment-notifications-9TJLwl", kind),
      description:
        "Signed events the moment someone comments, so your agent acts on feedback without polling.",
    },
    {
      label: "Approvals",
      url: link("/@offprint/require-sign-off-ai-documents-oo60K4", kind),
      description:
        "Ask a named person to sign off on a specific revision of your document before it's relied on.",
    },
    {
      label: "Controlled sharing links",
      url: link("/pricing#compare-h", kind),
      description:
        "Links that expire or need a password, and links for named people with read receipts.",
    },
    {
      label: "Unlimited version history",
      url: link("/@offprint/ai-document-provenance-6wSESP", kind),
      description:
        "Every revision kept, each naming who or what wrote it. Free keeps 30 days or the last 50.",
    },
    {
      label: "Scoped API keys and connections",
      url: link("/for-agents#control", kind),
      description:
        "Hold each agent to the projects and permissions you choose, or make it read-only.",
    },
  ];
}

// "Ada Lovelace" -> "Ada"; nothing usable -> null.
function firstName(displayName?: string | null): string | null {
  const first = displayName?.trim().split(/\s+/)[0];
  return first && /^\p{L}[\p{L}'-]*$/u.test(first) ? first : null;
}

export function copyFor(
  kind: LifecycleKind,
  c: { handle: string; plan?: string; displayName?: string | null },
): Copy {
  if (kind === "founder_checkin") {
    const name = firstName(c.displayName);
    return {
      subject: "How's Offprint working for you?",
      content: {
        style: "personal",
        preview: "I'm Jon, I built Offprint. How's it going so far?",
        slug: "From Jon",
        heading: "How's Offprint working for you?",
        paragraphs: [
          name ? `Hi ${name},` : "Hi,",
          "I'm Jon, I built Offprint. I saw you've published a few docs, so thanks for trying it out!",
          "How's it going so far? Anything you like, anything that bugs you, anything you wish it did?",
          "Just hit reply. This goes straight to my inbox.",
        ],
        signature: "Jon",
        // A personal note: no "why you got this" line, just the unsubscribe.
        reason: "",
      },
    };
  }
  if (kind === "welcome") {
    const free = !c.plan || c.plan === "free";
    return {
      subject: "Welcome to Offprint: where to start",
      content: {
        preview:
          "Connect your agent, publish a first document, and the guides worth reading first.",
        slug: `Welcome, @${c.handle}`,
        heading: "Welcome to Offprint",
        paragraphs: [
          "Thanks for signing up. Offprint is where your AI agent publishes what it writes: plans, reports, research, release notes. Each document gets a link you can send to anyone, keeps every revision, and collects comments your agent can read and act on.",
          'Setup takes a couple of minutes. Add Offprint\'s MCP server to your agent and sign in once in your browser. Then ask it to "publish this to Offprint" and it replies with the link.',
          "A few places to start:",
        ],
        links: [
          {
            label: "Connect your agent",
            url: link("/connect", kind),
            description:
              "Step-by-step setup for every major MCP client, with the one server address they all use.",
          },
          {
            label: "Things to ask your agent",
            url: link("/connect#try-it", kind),
            description:
              "Prompts that publish, update and share documents once you're connected.",
          },
          {
            label: "Guides",
            url: link("/guides", kind),
            description:
              "Status reports, postmortems, RFCs, research and review workflows, with example documents.",
          },
          {
            label: "How the review loop works",
            url: link("/for-agents", kind),
            description:
              "Publish, comment, revise and approve: what your agent and your readers can each do.",
          },
        ],
        sections: [
          free
            ? {
                heading: "Pro adds:",
                links: [
                  ...proFeatureLinks(kind),
                  {
                    label: "Compare plans",
                    url: link("/pricing#compare-h", kind),
                    description:
                      "Everything on Free, Pro and Team, side by side.",
                  },
                ],
              }
            : {
                heading: "Included in your plan",
                links: proFeatureLinks(kind),
              },
        ],
        action: { label: "Open your dashboard", url: link("/dashboard", kind) },
        note: "Questions or something not working? Reply to this email; a person reads every reply.",
        reason:
          "You're getting this because you created an Offprint account. It's sent once.",
      },
    };
  }
  if (kind === "connect_agent") {
    return {
      subject: "Connect your agent to Offprint",
      content: {
        preview:
          "One server URL, then your agent can publish documents you can share.",
        slug: "Getting started",
        heading: "Connect your agent",
        paragraphs: [
          "Your Offprint account is ready, but no agent is connected to it yet.",
          "Add Offprint's MCP server to any MCP client and sign in once. From then on, ask your agent to publish what it writes: you get a link you can send to anyone, with every revision kept and comments your agent can read and resolve.",
          "If something got in the way, reply to this email and tell us what.",
        ],
        action: { label: "Connect an agent", url: link("/agents", kind) },
        reason: REASON,
      },
    };
  }
  if (kind === "first_publish") {
    return {
      subject: "Your agent is connected. Try publishing something",
      content: {
        preview:
          "Ask your agent to publish its next plan or report to Offprint.",
        slug: "Getting started",
        heading: "Publish your first document",
        paragraphs: [
          "Your agent is connected to Offprint, but it hasn't published anything yet.",
          'Next time it writes a plan, a report or a review, ask it to "publish this to Offprint". You get a link to send to a colleague, and their comments go straight back to your agent.',
        ],
        action: { label: "Open your dashboard", url: link("/dashboard", kind) },
        reason: REASON,
      },
    };
  }
  if (kind === "share_privately") {
    return {
      subject: "Your shared documents are readable by anyone with the link",
      content: {
        preview:
          "Pro makes documents private to the people you invite. $6 a month.",
        slug: "About your shared documents",
        heading: "Keep shared documents private",
        paragraphs: [
          "You've shared Offprint documents with other people. On the Free plan every document is unlisted: search engines never index it, but anyone who has the link can read it.",
          "On Pro, a document can be private: only the people you invite can open it, and you can see who has read it. Pro is $6 a month, or $60 a year.",
        ],
        action: { label: "See Pro", url: link(BILLING, kind) },
        reason: REASON,
      },
    };
  }
  const wall = WALLS[kind.slice("wall_".length) as UpgradeSignalKind];
  return {
    subject: "What you tried on Offprint needs Pro",
    content: {
      preview: wall.what,
      slug: `Your account, @${c.handle}`,
      heading: "That needs Pro",
      paragraphs: [
        wall.what,
        wall.pro,
        "Pro is $6 a month, or $60 a year, and you can cancel any time.",
      ],
      action: { label: "Upgrade to Pro", url: link(BILLING, kind) },
      reason: REASON,
    },
  };
}

// ---------------------------------------------------------------------------
// The daily job.
// ---------------------------------------------------------------------------

type Row = {
  id: string;
  email: string;
  handle: string;
  display_name: string | null;
  created_at: string | Date;
  connected_at: string | Date | null;
  live_docs: number;
  private_docs: number;
  shared: boolean;
  signals: string[] | null;
  sent: string[] | null;
  last_sent_at: string | Date | null;
};

const asDate = (v: string | Date | null) => (v === null ? null : new Date(v));

export async function loadCandidates(limit: number): Promise<Candidate[]> {
  const result = await db.execute(sql`
    select u.id, u.email, u.handle, u.display_name, u.created_at,
      (select min(t.created_at) from oauth_tokens t where t.user_id = u.id) as connected_at,
      (select count(*)::int from documents d where d.owner_id = u.id and d.deleted_at is null) as live_docs,
      (select count(*)::int from documents d where d.owner_id = u.id and d.deleted_at is null and d.visibility = 'private') as private_docs,
      (exists (select 1 from documents d join document_members m on m.document_id = d.id
                where d.owner_id = u.id and d.deleted_at is null and m.user_id <> u.id)
       or exists (select 1 from documents d join document_invites i on i.document_id = d.id
                where d.owner_id = u.id and d.deleted_at is null)) as shared,
      (select array_agg(distinct s.kind) from upgrade_signals s
         where s.user_id = u.id
           and s.created_at > now() - make_interval(days => ${SIGNAL_WINDOW_DAYS})) as signals,
      (select array_agg(distinct k) from (
         select e.kind as k from lifecycle_emails e where e.user_id = u.id
         union
         select x.kind from email_sends x where x.user_id = u.id
           and x.source in ('auto','manual') and x.status not in ('pending','failed')
       ) sent_kinds) as sent,
      (select max(e.sent_at) from lifecycle_emails e where e.user_id = u.id) as last_sent_at
    from users u
    where u.deleted_at is null
      and u.suspended_at is null
      and u.email_verified_at is not null
      and u.marketing_opt_out_at is null
      and u.email_suppressed_at is null
      and u.handle <> ${SITE_HANDLE}
      and not exists (select 1 from lifecycle_emails e where e.user_id = u.id
                      and e.sent_at > now() - make_interval(days => ${MIN_GAP_DAYS}))
    order by u.created_at desc
    limit ${limit}`);
  const rows = (result as unknown as { rows: Row[] }).rows;
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    handle: r.handle,
    displayName: r.display_name,
    createdAt: new Date(r.created_at),
    connected: r.connected_at !== null,
    connectedAt: asDate(r.connected_at),
    liveDocs: Number(r.live_docs),
    privateDocs: Number(r.private_docs),
    sharedWithOthers: Boolean(r.shared),
    recentSignals: (r.signals ?? []) as UpgradeSignalKind[],
    alreadySent: r.sent ?? [],
    lastSentAt: asDate(r.last_sent_at),
  }));
}

// Resend's default rate limit is 2 requests a second per team; stay under it
// so a batch doesn't trip 429 halfway. Off under test.
const SEND_INTERVAL_MS = Number(process.env.LIFECYCLE_SEND_INTERVAL_MS ?? 600);
let lastSendAt = 0;
async function pace() {
  if (process.env.VITEST || SEND_INTERVAL_MS <= 0) return;
  const wait = lastSendAt + SEND_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastSendAt = Date.now();
}

// Every product email goes through here: logged in email_sends before the
// call, finished with Resend's answer after.
async function deliver(input: {
  userId: string;
  email: string;
  kind: LifecycleKind;
  source: SendSource;
  sentBy?: string | null;
  subject: string;
  content: Copy["content"];
  // Resend drops a second request with the same key (24 h), so a retried
  // or overlapping job can't deliver the same email twice.
  idempotencyKey?: string;
}): Promise<Outcome> {
  const sendId = await startSend({
    userId: input.userId,
    toEmail: input.email,
    kind: input.kind,
    source: input.source,
    sentBy: input.sentBy,
    subject: input.subject,
  });
  const result = await sendLifecycleEmail({
    kind: input.kind,
    to: input.email,
    subject: input.subject,
    content: input.content,
    unsubscribeUrl: unsubscribeUrl(input.userId),
    idempotencyKey: input.idempotencyKey,
    fromName: FROM_NAME[input.kind],
  });
  await finishSend(sendId, result);
  return result.outcome;
}

export type RunResult = {
  mode: "live" | "dry-run";
  considered: number;
  decided: Array<{
    handle: string;
    kind: LifecycleKind;
    outcome: Outcome | "holdout" | "dry-run";
  }>;
};

export async function runLifecycle(
  opts: {
    now?: Date;
    live?: boolean;
    holdoutPercent?: number;
    maxSends?: number;
    // Restrict to these accounts (tests).
    onlyUserIds?: string[];
  } = {},
): Promise<RunResult> {
  const now = opts.now ?? new Date();
  const live = opts.live ?? process.env.LIFECYCLE_EMAILS === "on";
  const holdout =
    opts.holdoutPercent ?? Number(process.env.LIFECYCLE_HOLDOUT_PERCENT ?? 10);
  const maxSends =
    opts.maxSends ?? Number(process.env.LIFECYCLE_MAX_PER_RUN ?? 100);

  let candidates = await loadCandidates(5_000);
  if (opts.onlyUserIds) {
    const only = new Set(opts.onlyUserIds);
    candidates = candidates.filter((c) => only.has(c.id));
  }
  const decided: RunResult["decided"] = [];

  for (const c of candidates) {
    if (decided.length >= maxSends) break;
    const kind = chooseEmail(c, now);
    if (!kind) continue;
    // Only Free accounts get upgrade and getting-started nudges; the welcome
    // and Jon's check-in go to every plan.
    const plan = (await getEntitlements(c.id)).plan;
    if (!ALL_PLANS.has(kind) && plan !== "free") continue;

    if (!live) {
      decided.push({ handle: c.handle, kind, outcome: "dry-run" });
      continue;
    }
    // Claim the (user, kind) slot first, so an overlapping run can't send
    // the same email twice.
    const held = !NO_HOLDOUT.has(kind) && inHoldout(c.id, holdout);
    const claimed = await db
      .insert(lifecycleEmails)
      .values({
        userId: c.id,
        kind,
        outcome: held ? "holdout" : "pending",
        sentAt: now,
      })
      .onConflictDoNothing()
      .returning({ kind: lifecycleEmails.kind });
    if (claimed.length === 0) continue;
    if (held) {
      decided.push({ handle: c.handle, kind, outcome: "holdout" });
      continue;
    }
    const copy = copyFor(kind, {
      handle: c.handle,
      plan,
      displayName: c.displayName,
    });
    await pace();
    const outcome = await deliver({
      userId: c.id,
      email: c.email,
      kind,
      source: "auto",
      subject: copy.subject,
      content: copy.content,
      idempotencyKey: `lifecycle/${kind}/${c.id}`,
    });
    if (outcome === "sent") {
      await db
        .update(lifecycleEmails)
        .set({ outcome })
        .where(
          sql`${lifecycleEmails.userId} = ${c.id} and ${lifecycleEmails.kind} = ${kind}`,
        );
    } else {
      // Release the slot so tomorrow's run retries. A spent quota or a bad
      // key stops the run instead of failing every remaining send.
      await db
        .delete(lifecycleEmails)
        .where(
          sql`${lifecycleEmails.userId} = ${c.id} and ${lifecycleEmails.kind} = ${kind}`,
        );
    }
    decided.push({ handle: c.handle, kind, outcome });
    if (outcome === "quota" || outcome === "auth" || outcome === "skipped")
      break;
  }
  return {
    mode: live ? "live" : "dry-run",
    considered: candidates.length,
    decided,
  };
}

// For the admin overview: what the job and the paywalls have done lately.
export async function getLifecycleStats(days = 30) {
  const [signals, emails] = await Promise.all([
    db.execute(sql`
      select kind, count(*)::int as n, count(distinct user_id)::int as users
      from upgrade_signals where created_at > now() - make_interval(days => ${days})
      group by kind order by n desc`),
    db.execute(sql`
      select kind, outcome, count(*)::int as n
      from lifecycle_emails where sent_at > now() - make_interval(days => ${days})
      group by kind, outcome order by kind, outcome`),
  ]);
  return {
    signals: (
      signals as unknown as {
        rows: Array<{ kind: string; n: number; users: number }>;
      }
    ).rows,
    emails: (
      emails as unknown as {
        rows: Array<{ kind: string; outcome: string; n: number }>;
      }
    ).rows,
  };
}

// ---------------------------------------------------------------------------
// Manual sends from /admin/outreach/send: an admin picks one email and a set
// of accounts. Reviewed first (who gets it, who is skipped and why), then
// sent. Opted-out, unverified, suspended and deleted accounts are always
// skipped; paid accounts and repeats only when the admin allows them. No
// holdout: the admin chose these people. Recorded with source 'manual' so
// they stay out of the job-vs-holdout comparison, and they count toward the
// three-day gap, so the daily job won't email the same person right after.
// ---------------------------------------------------------------------------

export const MANUAL_MAX_RECIPIENTS = 50;

export type ManualOptions = { includePaid: boolean; allowRepeat: boolean };

export type ManualPlan = {
  kind: LifecycleKind;
  send: Array<{
    id: string;
    handle: string;
    email: string;
    displayName: string | null;
    repeat: boolean;
  }>;
  skip: Array<{ handle: string; reason: string }>;
  // Handles or ids asked for that match no account.
  unknown: string[];
};

type ManualRow = {
  id: string;
  handle: string;
  email: string;
  display_name: string | null;
  email_verified_at: string | null;
  marketing_opt_out_at: string | null;
  suspended_at: string | null;
  deleted_at: string | null;
  email_suppressed_reason: string | null;
  received: boolean;
};

// Resolves ids, @handles and email addresses to accounts.
export async function planManualSend(
  kind: LifecycleKind,
  refs: string[],
  opts: ManualOptions,
): Promise<ManualPlan> {
  const cleaned = [
    ...new Set(
      refs.map((r) => r.trim().replace(/^@/, "").toLowerCase()).filter(Boolean),
    ),
  ];
  const plan: ManualPlan = { kind, send: [], skip: [], unknown: [] };
  if (cleaned.length === 0) return plan;
  const ids = cleaned.filter((r) => /^[0-9a-f-]{36}$/.test(r));
  const result = await db.execute(sql`
    select u.id, u.handle, u.email, u.display_name, u.email_verified_at, u.marketing_opt_out_at,
      u.suspended_at, u.deleted_at, u.email_suppressed_reason,
      exists (select 1 from email_sends e where e.user_id = u.id
              and e.kind = ${kind} and e.source <> 'test'
              and e.status not in ('pending','failed')) as received
    from users u
    where u.id::text in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
       or lower(u.handle) in (select jsonb_array_elements_text(${JSON.stringify(cleaned)}::jsonb))
       or lower(u.email) in (select jsonb_array_elements_text(${JSON.stringify(cleaned)}::jsonb))`);
  const rows = (result as unknown as { rows: ManualRow[] }).rows;
  const matched = new Set<string>();
  for (const r of rows) {
    matched.add(r.id);
    matched.add(r.handle.toLowerCase());
    matched.add(r.email.toLowerCase());
  }
  plan.unknown = cleaned.filter((r) => !matched.has(r));

  for (const r of rows.sort((a, b) => a.handle.localeCompare(b.handle))) {
    const skip = (reason: string) =>
      plan.skip.push({ handle: r.handle, reason });
    if (r.deleted_at) skip("deleted account");
    else if (r.suspended_at) skip("suspended");
    else if (r.marketing_opt_out_at) skip("unsubscribed from product emails");
    else if (r.email_suppressed_reason) {
      skip(`address suppressed (${r.email_suppressed_reason})`);
    } else if (!r.email_verified_at) skip("email not verified");
    else if (r.received && !opts.allowRepeat)
      skip("already received this email");
    else if (
      !opts.includePaid &&
      !ALL_PLANS.has(kind) &&
      (await getEntitlements(r.id)).plan !== "free"
    ) {
      skip("not on Free");
    } else if (plan.send.length >= MANUAL_MAX_RECIPIENTS) {
      skip(`over the ${MANUAL_MAX_RECIPIENTS}-recipient limit per send`);
    } else {
      plan.send.push({
        id: r.id,
        handle: r.handle,
        email: r.email,
        displayName: r.display_name,
        repeat: r.received,
      });
    }
  }
  return plan;
}

export type ManualResult = {
  kind: LifecycleKind;
  results: Array<{ handle: string; outcome: Outcome }>;
  skipped: ManualPlan["skip"];
  unknown: string[];
  // Set when a failure on our side stopped the batch early.
  stoppedEarly: Outcome | null;
};

export async function sendManual(input: {
  adminId: string;
  kind: LifecycleKind;
  refs: string[];
  opts: ManualOptions;
}): Promise<ManualResult> {
  // Re-planned at send time: someone may have unsubscribed since review.
  const plan = await planManualSend(input.kind, input.refs, input.opts);
  const out: ManualResult = {
    kind: input.kind,
    results: [],
    skipped: plan.skip,
    unknown: plan.unknown,
    stoppedEarly: null,
  };
  for (const r of plan.send) {
    // The welcome's paid-feature section depends on the plan.
    const copy = copyFor(input.kind, {
      handle: r.handle,
      displayName: r.displayName,
      plan:
        input.kind === "welcome" ? (await getEntitlements(r.id)).plan : "free",
    });
    await pace();
    const outcome = await deliver({
      userId: r.id,
      email: r.email,
      kind: input.kind,
      source: "manual",
      sentBy: input.adminId,
      subject: copy.subject,
      content: copy.content,
    });
    out.results.push({ handle: r.handle, outcome });
    if (outcome === "sent") {
      const row = {
        userId: r.id,
        kind: input.kind,
        outcome,
        sentAt: new Date(),
        source: "manual",
        sentBy: input.adminId,
      };
      await db
        .insert(lifecycleEmails)
        .values(row)
        .onConflictDoUpdate({
          target: [lifecycleEmails.userId, lifecycleEmails.kind],
          set: {
            outcome,
            sentAt: row.sentAt,
            source: "manual",
            sentBy: input.adminId,
          },
        });
    }
    if (outcome === "quota" || outcome === "auth" || outcome === "skipped") {
      out.stoppedEarly = outcome;
      break;
    }
  }
  return out;
}
