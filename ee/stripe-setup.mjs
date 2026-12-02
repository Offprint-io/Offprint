// One-time Stripe setup for an Offprint account: products, prices (by the
// lookup keys lib/billing.ts resolves), the customer portal, and optionally
// the webhook endpoint. Safe to re-run: it reuses what already exists.
//
//   STRIPE_SECRET_KEY=sk_live_… node ee/stripe-setup.mjs \
//     --webhook-url https://offprint.io/api/webhooks/stripe
//
// Prints the webhook signing secret once, when it creates the endpoint; put
// it in STRIPE_WEBHOOK_SECRET. The sandbox and test accounts were set up the
// same way on 2026-10-09.
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("Set STRIPE_SECRET_KEY to the account's secret key.");
  process.exit(1);
}
const args = process.argv.slice(2);
const webhookUrl = args.includes("--webhook-url")
  ? args[args.indexOf("--webhook-url") + 1]
  : null;

const stripe = new Stripe(key);
const mode = key.includes("_live_") ? "LIVE" : "test";
console.log(`Setting up Offprint billing (${mode} mode)\n`);

// Keep in step with lib/billing.ts (PRICE_LOOKUP_KEYS and handleStripeEvent).
const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "charge.refunded",
  "charge.dispute.created",
];

const PRODUCTS = [
  {
    id: "offprint_pro",
    name: "Offprint Pro",
    description:
      "Private documents, unlimited version history, clean URLs, share links and view counts.",
    statement_descriptor: "OFFPRINT PRO",
    metadata: { plan: "pro" },
    prices: [
      {
        lookup_key: "offprint_pro_monthly",
        nickname: "Pro monthly",
        unit_amount: 600,
        interval: "month",
      },
      {
        lookup_key: "offprint_pro_yearly",
        nickname: "Pro yearly",
        unit_amount: 6000,
        interval: "year",
      },
    ],
  },
  {
    id: "offprint_team",
    name: "Offprint Team",
    description:
      "Everything in Pro for a team, billed per editor. Viewers and commenters are free.",
    statement_descriptor: "OFFPRINT TEAM",
    unit_label: "editor",
    metadata: { plan: "team" },
    prices: [
      {
        lookup_key: "offprint_team_monthly",
        nickname: "Team monthly, per editor",
        unit_amount: 1000,
        interval: "month",
      },
    ],
  },
];

const priceIds = {};
for (const { prices, ...product } of PRODUCTS) {
  try {
    await stripe.products.retrieve(product.id);
    console.log(`product  ${product.id}: exists`);
  } catch {
    await stripe.products.create({
      ...product,
      type: "service",
      url: "https://offprint.io/pricing",
    });
    console.log(`product  ${product.id}: created`);
  }
  for (const p of prices) {
    const existing = await stripe.prices.list({
      lookup_keys: [p.lookup_key],
      active: true,
      limit: 1,
    });
    if (existing.data[0]) {
      priceIds[p.lookup_key] = existing.data[0].id;
      console.log(`price    ${p.lookup_key}: exists (${existing.data[0].id})`);
      continue;
    }
    const price = await stripe.prices.create({
      product: product.id,
      currency: "usd",
      unit_amount: p.unit_amount,
      recurring: { interval: p.interval },
      lookup_key: p.lookup_key,
      nickname: p.nickname,
      metadata: product.metadata,
    });
    priceIds[p.lookup_key] = price.id;
    console.log(`price    ${p.lookup_key}: created (${price.id})`);
  }
}

// The portal: cards, invoices, cancel at period end, and switching between
// Pro monthly and yearly (yearly → monthly waits for the period to end).
const portals = await stripe.billingPortal.configurations.list({ limit: 100 });
const ours = portals.data.find((c) => c.metadata?.app === "offprint");
if (ours) {
  console.log(
    `portal   ${ours.id}: exists${ours.is_default ? " (default)" : ""}`,
  );
} else {
  const portal = await stripe.billingPortal.configurations.create({
    name: "Offprint",
    metadata: { app: "offprint" },
    business_profile: {
      headline: "Manage your Offprint plan",
      privacy_policy_url: "https://offprint.io/privacy",
      terms_of_service_url: "https://offprint.io/terms",
    },
    default_return_url: "https://offprint.io/settings/billing",
    features: {
      customer_update: {
        enabled: true,
        allowed_updates: ["email", "name", "address"],
      },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: {
        enabled: true,
        mode: "at_period_end",
        proration_behavior: "none",
        cancellation_reason: {
          enabled: true,
          options: [
            "too_expensive",
            "missing_features",
            "switched_service",
            "unused",
            "other",
          ],
        },
      },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "create_prorations",
        products: [
          {
            product: "offprint_pro",
            prices: [
              priceIds.offprint_pro_monthly,
              priceIds.offprint_pro_yearly,
            ],
          },
        ],
        schedule_at_period_end: {
          conditions: [{ type: "shortening_interval" }],
        },
      },
    },
  });
  console.log(
    `portal   ${portal.id}: created${portal.is_default ? " (default)" : ""}`,
  );
  if (!portal.is_default) {
    console.log(
      "         Not the account default: set it as default in the Dashboard (Settings → Customer portal).",
    );
  }
}

if (webhookUrl) {
  const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
  const existing = endpoints.data.find((e) => e.url === webhookUrl);
  if (existing) {
    await stripe.webhookEndpoints.update(existing.id, {
      enabled_events: WEBHOOK_EVENTS,
    });
    console.log(`webhook  ${existing.id}: exists, events updated`);
    console.log(
      "         Its signing secret is in the Dashboard (Developers → Webhooks).",
    );
  } else {
    const endpoint = await stripe.webhookEndpoints.create({
      url: webhookUrl,
      enabled_events: WEBHOOK_EVENTS,
      description: "Offprint billing",
      metadata: { app: "offprint" },
    });
    console.log(`webhook  ${endpoint.id}: created`);
    console.log(
      `\nSTRIPE_WEBHOOK_SECRET=${endpoint.secret}\n(shown once — store it now)`,
    );
  }
} else {
  console.log("\nNo --webhook-url given; webhook endpoint not created.");
  console.log(`Events to subscribe: ${WEBHOOK_EVENTS.join(", ")}`);
}
