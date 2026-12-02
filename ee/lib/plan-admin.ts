import { and, desc, eq, isNull } from "drizzle-orm";
import type { OverrideKey, PlanId } from "@/ee/lib/plans";
import { db } from "@/lib/db/client";
import { limitOverrides, planEvents, planGrants } from "@/lib/db/schema";
import { applyHistoryRetention } from "@/lib/history";
import { applyWebhookLimits } from "@/lib/webhooks";

// Admin-side plan changes. Each one is written to plan_events, so an
// account's limits can always be explained.

export async function recordPlanEvent(
  userId: string,
  kind: string,
  detail: Record<string, unknown>,
  actorId: string | null = null,
) {
  await db.insert(planEvents).values({ userId, kind, detail, actorId });
}

// After any change to what an account may do: bring its version history and
// webhook endpoints in line now rather than at the next daily run (an
// upgrade restores history immediately). Never fails the change itself.
export async function afterPlanChange(userId: string) {
  try {
    await applyHistoryRetention(userId);
  } catch (err) {
    console.error(`history retention for ${userId} failed`, err);
  }
  // Endpoints beyond the new limit pause (never deleted); ones it paused
  // resume when the plan allows them again.
  try {
    await applyWebhookLimits(userId);
  } catch (err) {
    console.error(`webhook limits for ${userId} failed`, err);
  }
}

// Assign a plan by hand. Replaces any live grant (one per account).
export async function grantPlan(input: {
  userId: string;
  plan: PlanId;
  reason: string;
  actorId: string;
  expiresAt: Date | null;
}) {
  await db.batch([
    db
      .update(planGrants)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(planGrants.userId, input.userId), isNull(planGrants.revokedAt)),
      ),
    db.insert(planGrants).values({
      userId: input.userId,
      plan: input.plan,
      reason: input.reason,
      grantedBy: input.actorId,
      expiresAt: input.expiresAt,
    }),
  ]);
  await recordPlanEvent(
    input.userId,
    "grant_set",
    {
      plan: input.plan,
      reason: input.reason,
      expires_at: input.expiresAt?.toISOString() ?? null,
    },
    input.actorId,
  );
  await afterPlanChange(input.userId);
}

export async function revokePlanGrant(input: {
  userId: string;
  actorId: string;
}) {
  const revoked = await db
    .update(planGrants)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(planGrants.userId, input.userId), isNull(planGrants.revokedAt)),
    )
    .returning({ plan: planGrants.plan });
  if (revoked.length) {
    await recordPlanEvent(
      input.userId,
      "grant_revoked",
      { plan: revoked[0].plan },
      input.actorId,
    );
  }
  await afterPlanChange(input.userId);
}

// Replace one limit for one account. `value` null = unlimited; features are
// 0/1.
export async function setLimitOverride(input: {
  userId: string;
  key: OverrideKey;
  value: number | null;
  reason: string;
  actorId: string;
  expiresAt: Date | null;
}) {
  const row = {
    userId: input.userId,
    key: input.key,
    value: input.value,
    reason: input.reason,
    setBy: input.actorId,
    expiresAt: input.expiresAt,
    createdAt: new Date(),
  };
  await db
    .insert(limitOverrides)
    .values(row)
    .onConflictDoUpdate({
      target: [limitOverrides.userId, limitOverrides.key],
      set: row,
    });
  await recordPlanEvent(
    input.userId,
    "override_set",
    {
      key: input.key,
      value: input.value,
      reason: input.reason,
      expires_at: input.expiresAt?.toISOString() ?? null,
    },
    input.actorId,
  );
  await afterPlanChange(input.userId);
}

export async function clearLimitOverride(input: {
  userId: string;
  key: string;
  actorId: string;
}) {
  const removed = await db
    .delete(limitOverrides)
    .where(
      and(
        eq(limitOverrides.userId, input.userId),
        eq(limitOverrides.key, input.key),
      ),
    )
    .returning({ key: limitOverrides.key });
  if (removed.length) {
    await recordPlanEvent(
      input.userId,
      "override_cleared",
      { key: input.key },
      input.actorId,
    );
  }
  await afterPlanChange(input.userId);
}

export async function planHistoryFor(userId: string, limit = 25) {
  return db
    .select()
    .from(planEvents)
    .where(eq(planEvents.userId, userId))
    .orderBy(desc(planEvents.createdAt))
    .limit(limit);
}
