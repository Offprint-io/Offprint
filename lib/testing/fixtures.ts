// Shared setup for integration suites: throwaway users, plan grants and
// overrides, and a cleanup that removes everything those users own. Every
// handle starts "t-" so test rows are easy to spot in the dev database.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { expect } from "vitest";
import type { PlanId } from "@/ee/lib/plans";
import { db } from "@/lib/db/client";
import {
  documents,
  emailSends,
  limitOverrides,
  planGrants,
  projects,
  users,
} from "@/lib/db/schema";
import type { OverrideKey } from "@/lib/limits";
import { ToolError } from "@/lib/mcp/errors";

export const runIntegration = Boolean(process.env.DATABASE_URL);

export type TestUser = { id: string; handle: string; email: string };

export async function createUsers(
  prefix: string,
  count: number,
  opts: { verified?: boolean } = {},
): Promise<TestUser[]> {
  const tag = randomUUID().slice(0, 8);
  const made = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    handle: `t-${prefix}${i}-${tag}`,
    email: `${prefix}${i}-${tag}@test.invalid`,
  }));
  await db.insert(users).values(
    made.map((u) => ({
      id: u.id,
      clerkUserId: `test_${u.id}`,
      handle: u.handle,
      email: u.email,
      emailVerifiedAt: opts.verified === false ? null : new Date(),
    })),
  );
  return made;
}

// Removes the users and everything they own. Documents first (revisions,
// members, comments, links, views cascade from them), then projects, then
// the users (grants, overrides, events, subscriptions, counters cascade).
export async function cleanupUsers(ids: string[]) {
  if (ids.length === 0) return;
  await db.delete(documents).where(inArray(documents.ownerId, ids));
  await db.delete(projects).where(inArray(projects.ownerId, ids));
  // The send log outlives deleted accounts (user_id set null); test
  // accounts' rows go with them.
  await db.delete(emailSends).where(inArray(emailSends.userId, ids));
  await db.delete(emailSends).where(inArray(emailSends.sentBy, ids));
  await db.delete(users).where(inArray(users.id, ids));
}

export async function grant(
  userId: string,
  plan: PlanId,
  opts: { expiresAt?: Date | null } = {},
) {
  await db.insert(planGrants).values({
    userId,
    plan,
    reason: "test",
    expiresAt: opts.expiresAt ?? null,
  });
}

export async function clearGrants(userId: string) {
  await db.delete(planGrants).where(inArray(planGrants.userId, [userId]));
}

export async function override(
  userId: string,
  key: OverrideKey,
  value: number | null,
  opts: { expiresAt?: Date | null } = {},
) {
  const row = {
    userId,
    key,
    value,
    reason: "test",
    expiresAt: opts.expiresAt ?? null,
  };
  await db
    .insert(limitOverrides)
    .values(row)
    .onConflictDoUpdate({
      target: [limitOverrides.userId, limitOverrides.key],
      set: row,
    });
}

export async function clearOverrides(userId: string) {
  await db
    .delete(limitOverrides)
    .where(inArray(limitOverrides.userId, [userId]));
}

export async function expectToolError(
  promise: Promise<unknown>,
  code: string,
  messageIncludes?: string,
): Promise<ToolError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe(code);
    if (messageIncludes) {
      expect((err as ToolError).message).toContain(messageIncludes);
    }
    return err as ToolError;
  }
  expect.fail(`expected ToolError(${code})`);
}

// Unwrap a value the test expects to exist, failing loudly if it doesn't.
export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === null || value === undefined) {
    expect.fail(`expected ${what} to exist`);
  }
  return value;
}
