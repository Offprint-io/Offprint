import { isPlanId, type PlanId } from "@/ee/lib/plans";

// How a Stripe subscription status maps to what the account gets. Pure, so
// entitlement checks and tests share one rule.
//
//   active, trialing      → the plan
//   past_due              → the plan, for GRACE_DAYS from when it went past
//                           due; then lapsed
//   unpaid, canceled,
//   incomplete_expired,
//   paused                → lapsed (Free limits; private docs read-only)
//   incomplete            → not yet paid: Free until payment confirms

export const GRACE_DAYS = 7;

export type SubscriptionState = {
  status: string;
  plan: string;
  pastDueSince: Date | null;
};

export function planFromSubscription(
  sub: SubscriptionState,
  now: Date = new Date(),
): PlanId | null {
  if (!isPlanId(sub.plan)) return null;
  if (sub.status === "active" || sub.status === "trialing") return sub.plan;
  if (sub.status === "past_due") {
    const since = sub.pastDueSince ?? now;
    const graceEnds = since.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000;
    return now.getTime() < graceEnds ? sub.plan : null;
  }
  return null;
}

// When an account holds more than one live subscription (say, mid-switch),
// the higher plan wins.
const RANK: Record<string, number> = { team: 2, pro: 1 };
export function bestPlan(plans: PlanId[]): PlanId | null {
  return plans.reduce<PlanId | null>(
    (best, p) =>
      best === null || (RANK[p] ?? 0) > (RANK[best] ?? 0) ? p : best,
    null,
  );
}
