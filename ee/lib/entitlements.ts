import { and, eq, gt, isNull, or } from "drizzle-orm";
import { bestPlan, planFromSubscription } from "@/ee/lib/billing-status";
import { isPlanId, PLANS, type PlanId } from "@/ee/lib/plans";
import { db } from "@/lib/db/client";
import { limitOverrides, planGrants, subscriptions } from "@/lib/db/schema";
import type { Entitlements } from "@/lib/entitlements";
import { FEATURE_KEYS } from "@/lib/limits";

// Cloud edition: an account's plan (admin grant, else Stripe subscription,
// else Free) with per-account overrides applied. Core reaches this through
// getEntitlements() in lib/entitlements.ts.

// The paid plan behind the account's Stripe subscriptions (mirrored by
// lib/billing.ts), or null when none currently grants one.
async function subscriptionPlan(userId: string): Promise<PlanId | null> {
  const rows = await db
    .select({
      status: subscriptions.status,
      plan: subscriptions.plan,
      pastDueSince: subscriptions.pastDueSince,
    })
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId));
  return bestPlan(
    rows
      .map((r) => planFromSubscription(r))
      .filter((p): p is PlanId => p !== null),
  );
}

export async function planEntitlements(userId: string): Promise<Entitlements> {
  const now = new Date();
  const live = or(isNull(planGrants.expiresAt), gt(planGrants.expiresAt, now));
  const [grant, overrides, subscribed] = await Promise.all([
    db.query.planGrants.findFirst({
      where: and(
        eq(planGrants.userId, userId),
        isNull(planGrants.revokedAt),
        live,
      ),
    }),
    db
      .select({ key: limitOverrides.key, value: limitOverrides.value })
      .from(limitOverrides)
      .where(
        and(
          eq(limitOverrides.userId, userId),
          or(
            isNull(limitOverrides.expiresAt),
            gt(limitOverrides.expiresAt, now),
          ),
        ),
      ),
    subscriptionPlan(userId),
  ]);

  let plan: PlanId = "free";
  let source: Entitlements["source"] = "default";
  if (grant && isPlanId(grant.plan)) {
    plan = grant.plan;
    source = "grant";
  } else if (subscribed) {
    plan = subscribed;
    source = "subscription";
  }

  const base = PLANS[plan];
  const result: Entitlements = {
    ...base.limits,
    ...base.features,
    plan,
    source,
  };
  for (const o of overrides) {
    if ((FEATURE_KEYS as string[]).includes(o.key)) {
      (result as Record<string, unknown>)[o.key] = (o.value ?? 0) !== 0;
    } else if (o.key in base.limits) {
      (result as Record<string, unknown>)[o.key] = o.value;
    }
  }
  return result;
}
