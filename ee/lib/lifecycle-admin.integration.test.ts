// Admin outreach queries against the dev database, with seeded sends,
// holdouts, a conversion and a paid wall.
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIFECYCLE_KINDS } from "@/ee/lib/lifecycle";
import {
  lifecycleConfig,
  nextRunPreview,
  outreachByKind,
  outreachTotals,
  previewFor,
  recentOutreach,
  recentWalls,
} from "@/ee/lib/lifecycle-admin";
import { db } from "@/lib/db/client";
import {
  lifecycleEmails,
  subscriptions,
  upgradeSignals,
  users,
} from "@/lib/db/schema";
import {
  cleanupUsers,
  createUsers,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const d = runIntegration ? describe : describe.skip;

d("admin outreach", () => {
  let a: TestUser;
  let b: TestUser;
  let c: TestUser;
  let before: Awaited<ReturnType<typeof outreachTotals>>;

  beforeAll(async () => {
    before = await outreachTotals();
    [a, b, c] = await createUsers("outr", 3);
    const dayAgo = new Date(Date.now() - 86_400_000);
    await db.insert(lifecycleEmails).values([
      {
        userId: a.id,
        kind: "share_privately",
        outcome: "sent",
        sentAt: dayAgo,
      },
      {
        userId: b.id,
        kind: "share_privately",
        outcome: "holdout",
        sentAt: dayAgo,
      },
      { userId: c.id, kind: "wall_webhooks", outcome: "sent", sentAt: dayAgo },
    ]);
    // a paid after the email.
    await db.insert(subscriptions).values({
      id: `sub_test_${a.id}`,
      userId: a.id,
      stripeCustomerId: `cus_test_${a.id}`,
      status: "active",
      plan: "pro",
      interval: "month",
      priceId: "price_test",
    });
    await db.insert(upgradeSignals).values([
      { userId: c.id, kind: "webhooks" },
      { userId: c.id, kind: "webhooks" },
    ]);
  });

  afterAll(async () => {
    const ids = [a.id, b.id, c.id];
    await db.delete(subscriptions).where(inArray(subscriptions.userId, ids));
    await cleanupUsers(ids);
    const left = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, ids));
    expect(left).toEqual([]);
  });

  it("counts sends, holdouts and conversions per email", async () => {
    const kinds = await outreachByKind();
    expect(kinds.map((k) => k.kind)).toEqual([...LIFECYCLE_KINDS]);
    const share = kinds.find((k) => k.kind === "share_privately");
    expect(share?.sent).toBeGreaterThanOrEqual(1);
    expect(share?.holdout).toBeGreaterThanOrEqual(1);
    expect(share?.sentConverted).toBeGreaterThanOrEqual(1);
  });

  it("totals move by exactly the seeded rows", async () => {
    const t = await outreachTotals();
    expect(t.sent - before.sent).toBe(2);
    expect(t.holdout - before.holdout).toBe(1);
    expect(t.sentUsers - before.sentUsers).toBe(2);
    expect(t.sentConverted - before.sentConverted).toBe(1);
  });

  it("lists recent sends with the person and a paid flag", async () => {
    const r = await recentOutreach(200);
    const mine = r.filter((x) => [a.id, b.id, c.id].includes(x.user_id));
    expect(mine).toHaveLength(3);
    expect(mine.find((x) => x.user_id === a.id)?.converted).toBe(true);
    expect(mine.find((x) => x.user_id === b.id)?.converted).toBe(false);
    expect(mine[0].email).toContain("@test.invalid");
  });

  it("groups paid walls per person and kind", async () => {
    const w = (await recentWalls(200)).find((x) => x.user_id === c.id);
    expect(w?.kind).toBe("webhooks");
    expect(w?.times).toBe(2);
  });

  it("previews every email and the next run without writing", async () => {
    for (const k of LIFECYCLE_KINDS) expect(previewFor(k).subject).toBeTruthy();
    const res = await nextRunPreview();
    expect(res.mode).toBe("dry-run");
    expect(lifecycleConfig().schedule).toContain("15:00");
  });
});
