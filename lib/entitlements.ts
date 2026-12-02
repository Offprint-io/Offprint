import { isCloud } from "@/lib/edition";
import {
  ALL_FEATURES,
  type Features,
  type Limits,
  UNLIMITED,
} from "@/lib/limits";
import { SITE_URL } from "@/lib/site";

// What an account may do: its limits and features. Every limit check in the
// app reads this, never a plan catalogue directly. The community edition
// grants everything; the cloud edition (ee/lib/entitlements.ts) applies the
// account's plan and overrides.
export type Entitlements = Limits &
  Features & {
    // A plan id from ee/lib/plans.ts, or "community".
    plan: string;
    // Where the plan came from, for the dashboard and admin.
    source: "default" | "grant" | "subscription" | "community";
  };

// Where an agent or person goes to raise their limits. Included in every
// quota error so an agent can hand it to the user.
export const UPGRADE_URL = `${SITE_URL}/settings/billing`;

const COMMUNITY: Entitlements = {
  ...UNLIMITED,
  ...ALL_FEATURES,
  plan: "community",
  source: "community",
};

export async function getEntitlements(userId: string): Promise<Entitlements> {
  if (!isCloud()) return { ...COMMUNITY };
  const { planEntitlements } = await import("@/ee/lib/entitlements");
  return planEntitlements(userId);
}

// True when `count` more of something is allowed under `limit` (null =
// unlimited).
export function within(limit: number | null, count: number): boolean {
  return limit === null || count < limit;
}
