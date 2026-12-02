import type { NextRequest } from "next/server";
import { billingEnabled, handleStripeEvent, stripe } from "@/ee/lib/billing";
import { isCloud } from "@/lib/edition";

// Stripe → mirror. The signature is verified against the raw body; each
// event is processed at most once (ee/lib/billing.ts). A 500 makes Stripe
// retry, which is what we want when processing failed.
export async function POST(req: NextRequest) {
  if (!isCloud()) return new Response("not found", { status: 404 });
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !billingEnabled()) {
    // Missing env, not a bad request: say so, so it can't pass for a
    // signature failure.
    return new Response("not configured", { status: 500 });
  }
  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    return new Response("missing signature", { status: 400 });
  }
  const body = await req.text();
  let event: ReturnType<
    ReturnType<typeof stripe>["webhooks"]["constructEvent"]
  >;
  try {
    event = stripe().webhooks.constructEvent(body, signature, secret);
  } catch {
    return new Response("invalid signature", { status: 400 });
  }
  try {
    await handleStripeEvent(event);
  } catch (err) {
    console.error(`stripe webhook ${event.id} (${event.type}) failed`, err);
    return new Response("processing failed", { status: 500 });
  }
  return new Response("ok", { status: 200 });
}
