import type { NextRequest } from "next/server";
import { billingEnabled, reconcileSubscriptions } from "@/ee/lib/billing";
import { isCloud } from "@/lib/edition";

// Daily (vercel.json): re-sync every subscription from Stripe so a missed
// webhook can't leave an account on the wrong plan. Vercel sends
// CRON_SECRET as a bearer token.
export async function GET(req: NextRequest) {
  if (!isCloud()) return new Response("not found", { status: 404 });
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("unauthorized", { status: 401 });
  }
  if (!billingEnabled()) {
    return Response.json({ skipped: "billing not configured" });
  }
  const result = await reconcileSubscriptions();
  if (result.drifted > 0) {
    console.warn(
      `billing reconcile: ${result.drifted} subscription(s) drifted`,
    );
  }
  return Response.json(result);
}
