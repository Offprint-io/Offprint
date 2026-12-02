// The Stripe lifecycle end to end against the dev database, with Stripe
// itself replaced by an in-memory fake (no network, no keys). Covers sync
// from Stripe into the mirror, every lifecycle event and its effect on the
// account's plan, webhook idempotency and retry, reconcile, checkout, and
// the webhook and cron route handlers. Runs only when DATABASE_URL is set.
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { db } from "@/lib/db/client";
import {
  billingCustomers,
  planEvents,
  revisions,
  stripeEvents,
  subscriptions,
} from "@/lib/db/schema";
import {
  createDocument,
  getDocumentContent,
  updateDocument,
} from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import { applyHistoryRetention } from "@/lib/history";
import {
  cleanupUsers,
  clearOverrides,
  createUsers,
  expectToolError,
  grant,
  must,
  override,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

// ---------------------------------------------------------------------------
// The fake Stripe: subscriptions, prices, charges and webhook verification.
// ---------------------------------------------------------------------------

type FakeSub = {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end: boolean;
  metadata: Record<string, string>;
  items: {
    data: Array<{
      price: {
        id: string;
        lookup_key: string | null;
        metadata: Record<string, string>;
        recurring: { interval: string };
      };
      quantity: number;
      current_period_end: number;
    }>;
  };
};

const fake = vi.hoisted(() => ({
  subs: new Map<string, unknown>(),
  charges: new Map<string, unknown>(),
  failRetrieve: false,
  checkoutCalls: [] as unknown[],
  customers: 0,
}));

vi.mock("stripe", () => {
  class FakeStripe {
    subscriptions = {
      retrieve: async (id: string) => {
        if (fake.failRetrieve) throw new Error("stripe is down");
        const sub = fake.subs.get(id);
        if (!sub) throw new Error(`no such subscription ${id}`);
        return structuredClone(sub);
      },
      list: async ({ customer }: { customer: string }) => ({
        data: [...fake.subs.values()].filter(
          (s) => (s as FakeSub).customer === customer,
        ),
      }),
    };
    customers = {
      create: async () => ({ id: `cus_fake_${++fake.customers}` }),
    };
    prices = {
      list: async ({ lookup_keys }: { lookup_keys: string[] }) => ({
        data: [{ id: `price_${lookup_keys[0]}` }],
      }),
    };
    checkout = {
      sessions: {
        create: async (params: unknown) => {
          fake.checkoutCalls.push(params);
          return { url: "https://checkout.stripe.test/session" };
        },
      },
    };
    billingPortal = {
      sessions: {
        create: async () => ({ url: "https://billing.stripe.test/portal" }),
      },
    };
    charges = {
      retrieve: async (id: string) => fake.charges.get(id),
    };
    webhooks = {
      constructEvent: (body: string, signature: string) => {
        if (signature !== "valid-signature") {
          throw new Error("bad signature");
        }
        return JSON.parse(body);
      },
    };
  }
  return { default: FakeStripe };
});

// Imported after the mock so they get the fake.
const billing = await import("@/ee/lib/billing");
const webhookRoute = await import("@/app/api/(ee)/webhooks/stripe/route");
const reconcileRoute = await import(
  "@/app/api/(ee)/cron/billing-reconcile/route"
);
const historyRoute = await import("@/app/api/cron/history-retention/route");

const run = runIntegration ? describe : describe.skip;

const PRICES = {
  proMonthly: {
    id: "price_pm",
    lookup_key: "offprint_pro_monthly",
    interval: "month",
  },
  proYearly: {
    id: "price_py",
    lookup_key: "offprint_pro_yearly",
    interval: "year",
  },
  team: {
    id: "price_tm",
    lookup_key: "offprint_team_monthly",
    interval: "month",
  },
  unknown: { id: "price_x", lookup_key: "something_else", interval: "month" },
};

function stripeSub(
  id: string,
  customer: string,
  userId: string,
  opts: {
    status?: string;
    price?: (typeof PRICES)[keyof typeof PRICES];
    cancelAtPeriodEnd?: boolean;
  } = {},
): FakeSub {
  const price = opts.price ?? PRICES.proMonthly;
  return {
    id,
    customer,
    status: opts.status ?? "active",
    cancel_at_period_end: opts.cancelAtPeriodEnd ?? false,
    metadata: { user_id: userId },
    items: {
      data: [
        {
          price: {
            id: price.id,
            lookup_key: price.lookup_key,
            metadata: {},
            recurring: { interval: price.interval },
          },
          quantity: 1,
          current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400,
        },
      ],
    },
  };
}

function setSub(sub: FakeSub) {
  fake.subs.set(sub.id, sub);
}

async function eventsFor(userId: string) {
  const rows = await db
    .select({ kind: planEvents.kind })
    .from(planEvents)
    .where(eq(planEvents.userId, userId))
    .orderBy(planEvents.createdAt);
  return rows.map((r) => r.kind);
}

let n = 0;
function uniq(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${++n}`;
}

function event(type: string, object: unknown, id = uniq("evt_test")) {
  return { id, type, data: { object } } as never;
}

let users: TestUser[];
const eventIds: string[] = [];

run("billing lifecycle (integration)", () => {
  beforeAll(async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_fake";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_fake";
    process.env.CRON_SECRET = "cron-test-secret";
    users = await createUsers("bl", 6);
  });

  beforeEach(() => {
    fake.failRetrieve = false;
  });

  afterAll(async () => {
    const ids = users.map((u) => u.id);
    await db.delete(stripeEvents).where(inArray(stripeEvents.id, eventIds));
    await cleanupUsers(ids);
  });

  async function handle(e: ReturnType<typeof event>) {
    eventIds.push((e as { id: string }).id);
    return billing.handleStripeEvent(e);
  }

  // -------------------------------------------------------------------------
  it("activates Pro from a subscription and links the customer", async () => {
    const u = users[0];
    const customer = uniq("cus_test");
    const sub = stripeSub(uniq("sub_test"), customer, u.id);
    setSub(sub);

    expect(await handle(event("customer.subscription.created", sub))).toBe(
      true,
    );

    const ent = await getEntitlements(u.id);
    expect(ent.plan).toBe("pro");
    expect(ent.source).toBe("subscription");
    const link = await db.query.billingCustomers.findFirst({
      where: eq(billingCustomers.userId, u.id),
    });
    expect(link?.stripeCustomerId).toBe(customer);
    expect(await eventsFor(u.id)).toEqual(["subscription_activated"]);
  });

  it("walks the full lifecycle, recording each step", async () => {
    const u = users[1];
    const customer = uniq("cus_test");
    const id = uniq("sub_test");
    const step = async (overrides: Parameters<typeof stripeSub>[3]) => {
      setSub(stripeSub(id, customer, u.id, overrides));
      await handle(event("customer.subscription.updated", fake.subs.get(id)));
    };

    await step({ status: "active" });
    await step({ status: "past_due" });
    let row = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, id),
    });
    expect(row?.pastDueSince).not.toBeNull();
    // Still Pro during the grace period.
    expect((await getEntitlements(u.id)).plan).toBe("pro");

    // A second past_due update keeps the original grace start.
    const firstPastDue = row?.pastDueSince;
    await step({ status: "past_due" });
    row = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, id),
    });
    expect(row?.pastDueSince?.getTime()).toBe(firstPastDue?.getTime());

    await step({ status: "active" });
    row = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, id),
    });
    expect(row?.pastDueSince).toBeNull();

    await step({ status: "active", price: PRICES.proYearly });
    await step({
      status: "active",
      price: PRICES.proYearly,
      cancelAtPeriodEnd: true,
    });
    await step({ status: "active", price: PRICES.proYearly });
    await step({ status: "canceled", price: PRICES.proYearly });
    expect((await getEntitlements(u.id)).plan).toBe("free");

    expect(await eventsFor(u.id)).toEqual([
      "subscription_activated",
      "payment_failed",
      "payment_recovered",
      "interval_changed",
      "cancel_scheduled",
      "cancel_unscheduled",
      "subscription_lapsed",
    ]);

    // Subscribing again later is a reactivation.
    const again = stripeSub(uniq("sub_test"), customer, u.id);
    setSub(again);
    await handle(event("customer.subscription.created", again));
    expect((await eventsFor(u.id)).at(-1)).toBe("subscription_reactivated");
    expect((await getEntitlements(u.id)).plan).toBe("pro");
  });

  it("lapses past the grace period, making private docs read-only", async () => {
    const u = users[2];
    const sub = stripeSub(uniq("sub_test"), uniq("cus_test"), u.id);
    setSub(sub);
    await handle(event("customer.subscription.created", sub));
    const { document } = await createDocument({
      author: { userId: u.id, kind: "human" },
      title: "Paid private",
      markdown: "v1",
      visibility: "private",
    });

    setSub({ ...sub, status: "past_due" });
    await handle(event("customer.subscription.updated", fake.subs.get(sub.id)));
    // Push the grace start back past 7 days.
    await db
      .update(subscriptions)
      .set({ pastDueSince: new Date(Date.now() - 8 * 86400_000) })
      .where(eq(subscriptions.id, sub.id));
    expect((await getEntitlements(u.id)).plan).toBe("free");
    await expectToolError(
      updateDocument({
        author: { userId: u.id, kind: "human" },
        documentId: document.id,
        markdown: "v2",
      }),
      "forbidden",
      "read-only",
    );
  });

  it("logs a change once when Stripe's events for it arrive together", async () => {
    const [u] = await createUsers("blc", 1);
    users.push(u);
    const sub = stripeSub(uniq("sub_test"), uniq("cus_test"), u.id);
    setSub(sub);
    // checkout.session.completed and customer.subscription.created land at
    // the same moment in production; both sync the same subscription.
    await Promise.all([
      handle(event("checkout.session.completed", { subscription: sub.id })),
      handle(event("customer.subscription.created", sub)),
      handle(
        event("invoice.paid", {
          id: uniq("in_test"),
          customer: sub.customer,
          parent: { subscription_details: { subscription: sub.id } },
        }),
      ),
    ]);
    expect(await eventsFor(u.id)).toEqual(["subscription_activated"]);

    setSub({ ...sub, cancel_at_period_end: true });
    await Promise.all([
      handle(event("customer.subscription.updated", fake.subs.get(sub.id))),
      handle(event("customer.subscription.updated", fake.subs.get(sub.id))),
    ]);
    expect(await eventsFor(u.id)).toEqual([
      "subscription_activated",
      "cancel_scheduled",
    ]);
  });

  it("maps team prices and ignores prices it doesn't know", async () => {
    const u = users[3];
    const customer = uniq("cus_test");
    const teamSub = stripeSub(uniq("sub_test"), customer, u.id, {
      price: PRICES.team,
    });
    setSub(teamSub);
    await handle(event("customer.subscription.created", teamSub));
    expect((await getEntitlements(u.id)).plan).toBe("team");

    const odd = stripeSub(uniq("sub_test"), customer, u.id, {
      price: PRICES.unknown,
    });
    setSub(odd);
    await handle(event("customer.subscription.created", odd));
    const mirrored = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, odd.id),
    });
    expect(mirrored).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  describe("webhook processing", () => {
    it("processes each event once", async () => {
      const u = users[4];
      const sub = stripeSub(uniq("sub_test"), uniq("cus_test"), u.id);
      setSub(sub);
      const e = event("customer.subscription.created", sub);
      expect(await handle(e)).toBe(true);
      expect(await handle(e)).toBe(false);
      expect(await eventsFor(u.id)).toEqual(["subscription_activated"]);
    });

    it("records a failure and processes the event on Stripe's retry", async () => {
      const u = users[5];
      const sub = stripeSub(uniq("sub_test"), uniq("cus_test"), u.id);
      setSub(sub);
      const e = event("customer.subscription.created", sub);
      fake.failRetrieve = true;
      await expect(handle(e)).rejects.toThrow("stripe is down");
      const failed = await db.query.stripeEvents.findFirst({
        where: eq(stripeEvents.id, (e as { id: string }).id),
      });
      expect(failed?.error).toContain("stripe is down");
      expect(failed?.processedAt).toBeNull();

      fake.failRetrieve = false;
      expect(await handle(e)).toBe(true);
      const done = await db.query.stripeEvents.findFirst({
        where: eq(stripeEvents.id, (e as { id: string }).id),
      });
      expect(done?.processedAt).not.toBeNull();
      expect(done?.error).toBeNull();
      expect((await getEntitlements(u.id)).plan).toBe("pro");
    });

    it("syncs from checkout and invoice events", async () => {
      const u = users[0];
      const customer = must(
        await db.query.billingCustomers.findFirst({
          where: eq(billingCustomers.userId, u.id),
        }),
      ).stripeCustomerId;
      const sub = [...fake.subs.values()].find(
        (s) => (s as FakeSub).customer === customer,
      ) as FakeSub;

      setSub({ ...sub, status: "past_due" });
      await handle(
        event("invoice.payment_failed", {
          id: uniq("in_test"),
          customer,
          parent: { subscription_details: { subscription: sub.id } },
        }),
      );
      expect((await eventsFor(u.id)).at(-1)).toBe("payment_failed");

      setSub({ ...sub, status: "active" });
      await handle(
        event("checkout.session.completed", { subscription: sub.id }),
      );
      expect((await eventsFor(u.id)).at(-1)).toBe("payment_recovered");

      await handle(
        event("invoice.payment_action_required", {
          id: uniq("in_test"),
          customer,
          parent: { subscription_details: { subscription: sub.id } },
        }),
      );
      expect((await eventsFor(u.id)).at(-1)).toBe("payment_action_required");
    });

    it("records refunds and disputes against the customer", async () => {
      const u = users[0];
      const customer = must(
        await db.query.billingCustomers.findFirst({
          where: eq(billingCustomers.userId, u.id),
        }),
      ).stripeCustomerId;
      const chargeId = uniq("ch_test");
      fake.charges.set(chargeId, { id: chargeId, customer });

      await handle(
        event("charge.refunded", {
          id: chargeId,
          customer,
          amount_refunded: 600,
        }),
      );
      await handle(
        event("charge.dispute.created", {
          id: uniq("dp_test"),
          charge: chargeId,
          reason: "fraudulent",
          amount: 600,
        }),
      );
      expect((await eventsFor(u.id)).slice(-2)).toEqual(["refund", "dispute"]);
    });

    it("ignores event types it doesn't handle", async () => {
      expect(
        await handle(event("customer.created", { id: uniq("cus_test") })),
      ).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  describe("reconcile", () => {
    it("finds subscriptions the mirror missed and fixes drift", async () => {
      const u = users[3];
      const customer = must(
        await db.query.billingCustomers.findFirst({
          where: eq(billingCustomers.userId, u.id),
        }),
      ).stripeCustomerId;
      // A webhook that never arrived: Stripe canceled the team subscription.
      const teamSub = [...fake.subs.values()].find(
        (s) =>
          (s as FakeSub).customer === customer &&
          (s as FakeSub).items.data[0].price.lookup_key ===
            "offprint_team_monthly",
      ) as FakeSub;
      setSub({ ...teamSub, status: "canceled" });

      const result = await billing.reconcileSubscriptions();
      expect(result.drifted).toBeGreaterThanOrEqual(1);
      const row = await db.query.subscriptions.findFirst({
        where: eq(subscriptions.id, teamSub.id),
      });
      expect(row?.status).toBe("canceled");
      expect(await eventsFor(u.id)).toContain("reconcile_drift");
    });
  });

  // -------------------------------------------------------------------------
  describe("checkout", () => {
    it("opens checkout for the chosen price, tagged with the account", async () => {
      const u = users[2];
      const url = await billing.createCheckoutUrl(u.id, "pro", "year");
      expect(url).toBe("https://checkout.stripe.test/session");
      const params = fake.checkoutCalls.at(-1) as {
        line_items: Array<{ price: string }>;
        client_reference_id: string;
        subscription_data: { metadata: { user_id: string } };
      };
      expect(params.line_items[0].price).toBe("price_offprint_pro_yearly");
      expect(params.client_reference_id).toBe(u.id);
      expect(params.subscription_data.metadata.user_id).toBe(u.id);
      expect((await eventsFor(u.id)).at(-1)).toBe("checkout_started");
    });

    it("knows when an account already has a live subscription", async () => {
      expect(await billing.liveSubscriptionFor(users[0].id)).toBeTruthy();
      const canceledOnly = await billing.liveSubscriptionFor(users[3].id);
      // users[3] still has its unknown-price row ignored and team canceled.
      expect(canceledOnly).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  it("restores version history as soon as a subscription activates", async () => {
    const [u] = await createUsers("blh", 1);
    users.push(u);
    await override(u.id, "historyRevisions", 1);
    await override(u.id, "historyDays", 0);
    const { document } = await createDocument({
      author: { userId: u.id, kind: "human" },
      title: "History",
      markdown: "v1",
    });
    await updateDocument({
      author: { userId: u.id, kind: "human" },
      documentId: document.id,
      markdown: "v2",
    });
    await db
      .update(revisions)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(revisions.documentId, document.id));
    await applyHistoryRetention(u.id);
    await expectToolError(
      getDocumentContent(u.id, document.id, 1),
      "not_found",
    );

    // The overrides stood in for Free's limits; Pro keeps everything.
    await clearOverrides(u.id);
    const sub = stripeSub(uniq("sub_test"), uniq("cus_test"), u.id);
    setSub(sub);
    await handle(event("customer.subscription.created", sub));
    expect((await getDocumentContent(u.id, document.id, 1)).content).toBe("v1");
  });

  // -------------------------------------------------------------------------
  describe("route handlers", () => {
    it("webhook: rejects missing and bad signatures", async () => {
      const body = JSON.stringify({ id: uniq("evt_test"), type: "x" });
      const missing = await webhookRoute.POST(
        new NextRequest("http://localhost/api/webhooks/stripe", {
          method: "POST",
          body,
        }),
      );
      expect(missing.status).toBe(400);
      const bad = await webhookRoute.POST(
        new NextRequest("http://localhost/api/webhooks/stripe", {
          method: "POST",
          body,
          headers: { "stripe-signature": "forged" },
        }),
      );
      expect(bad.status).toBe(400);
    });

    it("webhook: 200 when processed, 500 so Stripe retries on failure", async () => {
      const u = users[4];
      const sub = stripeSub(uniq("sub_test"), uniq("cus_test"), u.id);
      setSub(sub);
      const ok = event("customer.subscription.created", sub);
      eventIds.push((ok as { id: string }).id);
      const res = await webhookRoute.POST(
        new NextRequest("http://localhost/api/webhooks/stripe", {
          method: "POST",
          body: JSON.stringify(ok),
          headers: { "stripe-signature": "valid-signature" },
        }),
      );
      expect(res.status).toBe(200);

      fake.failRetrieve = true;
      const failing = event("customer.subscription.updated", sub);
      eventIds.push((failing as { id: string }).id);
      const res500 = await webhookRoute.POST(
        new NextRequest("http://localhost/api/webhooks/stripe", {
          method: "POST",
          body: JSON.stringify(failing),
          headers: { "stripe-signature": "valid-signature" },
        }),
      );
      expect(res500.status).toBe(500);
    });

    it("cron routes require the cron secret", async () => {
      for (const route of [reconcileRoute, historyRoute]) {
        const anon = await route.GET(new NextRequest("http://localhost/cron"));
        expect(anon.status).toBe(401);
        const wrong = await route.GET(
          new NextRequest("http://localhost/cron", {
            headers: { authorization: "Bearer nope" },
          }),
        );
        expect(wrong.status).toBe(401);
      }
      const ok = await historyRoute.GET(
        new NextRequest("http://localhost/cron", {
          headers: { authorization: "Bearer cron-test-secret" },
        }),
      );
      expect(ok.status).toBe(200);
      expect(await ok.json()).toHaveProperty("hidden");
    });
  });

  it("doesn't let a grant be overridden by Stripe events", async () => {
    const u = users[4];
    await grant(u.id, "comp");
    const sub = [...fake.subs.values()].find(
      (s) => (s as FakeSub).metadata.user_id === u.id,
    ) as FakeSub;
    setSub({ ...sub, status: "canceled" });
    await handle(event("customer.subscription.updated", fake.subs.get(sub.id)));
    expect((await getEntitlements(u.id)).plan).toBe("comp");
  });
});
