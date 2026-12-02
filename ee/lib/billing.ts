import { and, eq, ne, notInArray } from "drizzle-orm";
import Stripe from "stripe";
import { planFromSubscription } from "@/ee/lib/billing-status";
import { afterPlanChange, recordPlanEvent } from "@/ee/lib/plan-admin";
import { isPlanId, type PlanId } from "@/ee/lib/plans";
import { trackServer } from "@/lib/analytics";
import { db } from "@/lib/db/client";
import {
  billingCustomers,
  stripeEvents,
  subscriptions,
  users,
} from "@/lib/db/schema";

// Stripe billing. Stripe is the source of truth; the subscriptions table is
// a mirror that every webhook and the daily reconcile refresh from the API
// (never from the event payload — events can arrive out of order). Every
// lifecycle step lands in plan_events and analytics.

export type Interval = "month" | "year";

// Prices are found by lookup key, so test and live mode share code and a
// price change needs no deploy. Create prices in Stripe with these keys.
export const PRICE_LOOKUP_KEYS = {
  pro: { month: "offprint_pro_monthly", year: "offprint_pro_yearly" },
  team: { month: "offprint_team_monthly", year: null },
} as const satisfies Record<string, Record<Interval, string | null>>;

// Statuses after which a subscription never grants a plan again.
const TERMINAL = ["canceled", "incomplete_expired"];

let client: Stripe | null = null;
export function stripe(): Stripe {
  if (!client) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
    client = new Stripe(key);
  }
  return client;
}

export function billingEnabled(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

function appBase(): string {
  return (process.env.OAUTH_ISSUER ?? "https://offprint.io").replace(/\/$/, "");
}

function planForPrice(
  price: Stripe.Price,
): { plan: PlanId; interval: Interval } | null {
  for (const [plan, keys] of Object.entries(PRICE_LOOKUP_KEYS)) {
    for (const [interval, key] of Object.entries(keys)) {
      if (key && price.lookup_key === key) {
        return { plan: plan as PlanId, interval: interval as Interval };
      }
    }
  }
  // Fallback for prices created without a lookup key.
  const plan = price.metadata?.plan;
  const interval = price.recurring?.interval;
  if (plan && isPlanId(plan) && (interval === "month" || interval === "year")) {
    return { plan, interval: interval as Interval };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Customers, checkout, portal
// ---------------------------------------------------------------------------

export async function getOrCreateCustomer(userId: string): Promise<string> {
  const existing = await db.query.billingCustomers.findFirst({
    where: eq(billingCustomers.userId, userId),
  });
  if (existing) return existing.stripeCustomerId;
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new Error(`no user ${userId}`);
  const customer = await stripe().customers.create(
    {
      email: user.email,
      name: user.displayName ?? undefined,
      metadata: { user_id: userId, handle: user.handle },
    },
    // Two concurrent first checkouts must not create two customers.
    { idempotencyKey: `customer-${userId}` },
  );
  await db
    .insert(billingCustomers)
    .values({ userId, stripeCustomerId: customer.id })
    .onConflictDoNothing();
  const row = await db.query.billingCustomers.findFirst({
    where: eq(billingCustomers.userId, userId),
  });
  return row?.stripeCustomerId ?? customer.id;
}

// A live subscription the customer should manage in the portal rather than
// buying a second one.
export async function liveSubscriptionFor(userId: string) {
  return db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.userId, userId),
      notInArray(subscriptions.status, TERMINAL),
    ),
  });
}

export async function createCheckoutUrl(
  userId: string,
  plan: "pro",
  interval: Interval,
): Promise<string> {
  const lookupKey = PRICE_LOOKUP_KEYS[plan][interval];
  const prices = await stripe().prices.list({
    lookup_keys: [lookupKey],
    active: true,
    limit: 1,
  });
  const price = prices.data[0];
  if (!price) throw new Error(`no active Stripe price for ${lookupKey}`);
  const customer = await getOrCreateCustomer(userId);
  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: userId,
    line_items: [{ price: price.id, quantity: 1 }],
    subscription_data: { metadata: { user_id: userId } },
    allow_promotion_codes: true,
    success_url: `${appBase()}/settings/billing?checkout=success`,
    cancel_url: `${appBase()}/settings/billing?checkout=canceled`,
  });
  if (!session.url) throw new Error("Stripe returned no checkout URL");
  await recordPlanEvent(userId, "checkout_started", { plan, interval });
  trackServer("checkout_started", { plan, interval });
  return session.url;
}

export async function createPortalUrl(userId: string): Promise<string> {
  const customer = await getOrCreateCustomer(userId);
  const session = await stripe().billingPortal.sessions.create({
    customer,
    return_url: `${appBase()}/settings/billing`,
  });
  return session.url;
}

// ---------------------------------------------------------------------------
// Sync: Stripe → mirror, with lifecycle events
// ---------------------------------------------------------------------------

async function userForCustomer(
  customerId: string,
  metadataUserId?: string,
): Promise<string | null> {
  const row = await db.query.billingCustomers.findFirst({
    where: eq(billingCustomers.stripeCustomerId, customerId),
  });
  if (row) return row.userId;
  if (metadataUserId) {
    const user = await db.query.users.findFirst({
      where: eq(users.id, metadataUserId),
      columns: { id: true },
    });
    if (user) {
      await db
        .insert(billingCustomers)
        .values({ userId: user.id, stripeCustomerId: customerId })
        .onConflictDoNothing();
      return user.id;
    }
  }
  return null;
}

type LifecycleEvent = { kind: string; detail: Record<string, unknown> };

// What changed between the mirrored row and Stripe's current state, as
// named lifecycle events.
export function lifecycleEvents(
  prev: {
    status: string;
    plan: string;
    interval: string;
    cancelAtPeriodEnd: boolean;
  } | null,
  next: {
    status: string;
    plan: string;
    interval: string;
    cancelAtPeriodEnd: boolean;
  },
  hadEarlierSubscription: boolean,
): LifecycleEvent[] {
  const out: LifecycleEvent[] = [];
  const granting = (s: string) => s === "active" || s === "trialing";
  const lapsed = (s: string) =>
    ["unpaid", "canceled", "incomplete_expired", "paused"].includes(s);
  const base = { plan: next.plan, interval: next.interval };

  if (!prev || (!granting(prev.status) && prev.status !== "past_due")) {
    if (granting(next.status)) {
      out.push({
        kind: hadEarlierSubscription
          ? "subscription_reactivated"
          : "subscription_activated",
        detail: base,
      });
    }
  } else {
    if (next.status === "past_due" && prev.status !== "past_due") {
      out.push({ kind: "payment_failed", detail: base });
    }
    if (prev.status === "past_due" && granting(next.status)) {
      out.push({ kind: "payment_recovered", detail: base });
    }
    if (lapsed(next.status)) {
      out.push({
        kind: "subscription_lapsed",
        detail: { ...base, status: next.status },
      });
    }
    if (prev.plan !== next.plan) {
      out.push({
        kind: "plan_changed",
        detail: { from: prev.plan, to: next.plan },
      });
    }
    if (prev.interval !== next.interval) {
      out.push({
        kind: "interval_changed",
        detail: { from: prev.interval, to: next.interval },
      });
    }
    if (prev.cancelAtPeriodEnd !== next.cancelAtPeriodEnd) {
      out.push({
        kind: next.cancelAtPeriodEnd
          ? "cancel_scheduled"
          : "cancel_unscheduled",
        detail: base,
      });
    }
  }
  return out;
}

// Refresh one subscription from Stripe into the mirror. Returns the lifecycle
// events it recorded (empty when nothing changed).
export async function syncSubscription(
  subscriptionId: string,
): Promise<LifecycleEvent[]> {
  const sub = await stripe().subscriptions.retrieve(subscriptionId);
  const customerId =
    typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const userId = await userForCustomer(customerId, sub.metadata?.user_id);
  if (!userId) {
    console.error(`stripe: no user for customer ${customerId}`);
    return [];
  }
  const item = sub.items.data[0];
  const mapped = item ? planForPrice(item.price) : null;
  if (!item || !mapped) {
    console.error(`stripe: subscription ${sub.id} has no known price`);
    return [];
  }

  // Compare-and-set: Stripe sends several events for one change at nearly
  // the same moment (checkout.session.completed and
  // customer.subscription.created, say), and each syncs. Only the writer
  // that moves the row from the state it read records the transition; a
  // writer that loses re-reads and diffs against the winner's state, which
  // is usually identical, so the change is logged once.
  let prev: typeof subscriptions.$inferSelect | undefined;
  let next: typeof subscriptions.$inferInsert & {
    status: string;
    plan: string;
    interval: string;
    cancelAtPeriodEnd: boolean;
  };
  for (let attempt = 0; ; attempt++) {
    prev = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, sub.id),
    });
    const now = new Date();
    next = {
      id: sub.id,
      userId,
      stripeCustomerId: customerId,
      status: sub.status,
      plan: mapped.plan,
      interval: mapped.interval,
      priceId: item.price.id,
      quantity: item.quantity ?? 1,
      currentPeriodEnd: item.current_period_end
        ? new Date(item.current_period_end * 1000)
        : null,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      pastDueSince:
        sub.status === "past_due" ? (prev?.pastDueSince ?? now) : null,
      updatedAt: now,
    };
    const won = prev
      ? await db
          .update(subscriptions)
          .set(next)
          .where(
            and(
              eq(subscriptions.id, sub.id),
              eq(subscriptions.updatedAt, prev.updatedAt),
            ),
          )
          .returning({ id: subscriptions.id })
      : await db
          .insert(subscriptions)
          .values(next)
          .onConflictDoNothing()
          .returning({ id: subscriptions.id });
    if (won.length) break;
    if (attempt >= 4) {
      throw new Error(`subscription ${sub.id}: concurrent sync kept losing`);
    }
  }

  const earlier = prev
    ? null
    : await db.query.subscriptions.findFirst({
        where: and(
          eq(subscriptions.userId, userId),
          ne(subscriptions.id, sub.id),
        ),
      });
  const events = lifecycleEvents(prev ?? null, next, Boolean(earlier));
  if (events.length) await afterPlanChange(userId);
  for (const e of events) {
    await recordPlanEvent(userId, e.kind, {
      ...e.detail,
      subscription: sub.id,
    });
    trackServer(e.kind, {
      plan: String(e.detail.plan ?? next.plan),
      interval: next.interval,
    });
  }
  return events;
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

function subscriptionIdOf(
  ref: string | Stripe.Subscription | null | undefined,
): string | null {
  if (!ref) return null;
  return typeof ref === "string" ? ref : ref.id;
}

async function customerOfCharge(chargeId: string): Promise<string | null> {
  const charge = await stripe().charges.retrieve(chargeId);
  if (!charge.customer) return null;
  return typeof charge.customer === "string"
    ? charge.customer
    : charge.customer.id;
}

async function recordForCustomer(
  customerId: string | null,
  kind: string,
  detail: Record<string, unknown>,
) {
  if (!customerId) return;
  const userId = await userForCustomer(customerId);
  if (userId) await recordPlanEvent(userId, kind, detail);
}

// Process one verified event at most once. Returns false for a duplicate.
export async function handleStripeEvent(event: Stripe.Event): Promise<boolean> {
  const [claimed] = await db
    .insert(stripeEvents)
    .values({ id: event.id, type: event.type })
    .onConflictDoNothing()
    .returning({ id: stripeEvents.id });
  if (!claimed) {
    // Seen before. Retry only if the earlier attempt failed.
    const seen = await db.query.stripeEvents.findFirst({
      where: eq(stripeEvents.id, event.id),
    });
    if (seen?.processedAt) return false;
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const id = subscriptionIdOf(event.data.object.subscription);
        if (id) await syncSubscription(id);
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.paused":
      case "customer.subscription.resumed":
        await syncSubscription(event.data.object.id);
        break;
      case "invoice.paid":
      case "invoice.payment_failed":
      case "invoice.payment_action_required": {
        const invoice = event.data.object;
        const id = subscriptionIdOf(
          invoice.parent?.subscription_details?.subscription,
        );
        if (id) await syncSubscription(id);
        if (event.type === "invoice.payment_action_required") {
          const customer =
            typeof invoice.customer === "string"
              ? invoice.customer
              : (invoice.customer?.id ?? null);
          await recordForCustomer(customer, "payment_action_required", {
            invoice: invoice.id,
          });
        }
        break;
      }
      case "charge.refunded": {
        const charge = event.data.object;
        const customer =
          typeof charge.customer === "string"
            ? charge.customer
            : (charge.customer?.id ?? null);
        await recordForCustomer(customer, "refund", {
          charge: charge.id,
          amount_refunded: charge.amount_refunded,
        });
        trackServer("refund");
        break;
      }
      case "charge.dispute.created": {
        const dispute = event.data.object;
        const chargeId =
          typeof dispute.charge === "string"
            ? dispute.charge
            : dispute.charge.id;
        await recordForCustomer(await customerOfCharge(chargeId), "dispute", {
          dispute: dispute.id,
          reason: dispute.reason,
          amount: dispute.amount,
        });
        trackServer("dispute");
        break;
      }
      default:
        break;
    }
    await db
      .update(stripeEvents)
      .set({ processedAt: new Date(), error: null })
      .where(eq(stripeEvents.id, event.id));
    return true;
  } catch (err) {
    await db
      .update(stripeEvents)
      .set({ error: err instanceof Error ? err.message : String(err) })
      .where(eq(stripeEvents.id, event.id));
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Reconcile: catch anything a missed webhook left stale
// ---------------------------------------------------------------------------

export async function reconcileSubscriptions(): Promise<{
  checked: number;
  drifted: number;
}> {
  let checked = 0;
  let drifted = 0;
  const seen = new Set<string>();

  // Every customer's subscriptions according to Stripe — finds ones the
  // mirror never heard about.
  const customers = await db.select().from(billingCustomers);
  for (const c of customers) {
    const list = await stripe().subscriptions.list({
      customer: c.stripeCustomerId,
      status: "all",
      limit: 100,
    });
    for (const sub of list.data) {
      seen.add(sub.id);
      checked++;
      const events = await syncSubscription(sub.id);
      if (events.length) {
        drifted++;
        await recordPlanEvent(c.userId, "reconcile_drift", {
          subscription: sub.id,
          events: events.map((e) => e.kind),
        });
      }
    }
  }

  // Mirror rows Stripe no longer lists for their customer.
  const orphans = await db
    .select({ id: subscriptions.id, userId: subscriptions.userId })
    .from(subscriptions)
    .where(notInArray(subscriptions.status, TERMINAL));
  for (const o of orphans) {
    if (seen.has(o.id)) continue;
    checked++;
    try {
      const events = await syncSubscription(o.id);
      if (events.length) drifted++;
    } catch (err) {
      console.error(`stripe reconcile: ${o.id}`, err);
    }
  }
  return { checked, drifted };
}

// The account's current subscription as the billing page shows it.
export async function billingSummary(userId: string) {
  const rows = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId));
  const live = rows.find((r) => !TERMINAL.includes(r.status)) ?? null;
  return {
    subscription: live,
    grantsPlan: live ? planFromSubscription(live) : null,
  };
}

// A subscription in its payment grace period, for the app-wide banner.
export async function pastDueFor(userId: string) {
  return db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.userId, userId),
      eq(subscriptions.status, "past_due"),
    ),
  });
}
