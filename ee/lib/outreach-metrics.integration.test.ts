// Outreach metrics against the dev database: seeded sends in known states,
// scoped to a kind no real email uses so other data can't leak in.

import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  dailyTrend,
  metricsByKind,
  outreachMetrics,
  outreachPeople,
  parseFilter,
  topLinks,
} from "@/ee/lib/outreach-metrics";
import { db } from "@/lib/db/client";
import { emailEvents, emailSends, subscriptions, users } from "@/lib/db/schema";
import {
  cleanupUsers,
  createUsers,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const d = runIntegration ? describe : describe.skip;
const KIND = "zz_metrics_test";

d("outreach metrics", () => {
  let u: TestUser[];
  const f = { ...parseFilter({ period: "30" }), kind: KIND };
  const ago = (min: number) => new Date(Date.now() - min * 60_000);

  beforeAll(async () => {
    u = await createUsers("met", 7);
    const base = (i: number) => ({
      userId: u[i].id,
      toEmail: u[i].email,
      kind: KIND,
      source: "auto",
      subject: "s",
      createdAt: ago(120),
    });
    const sends = await db
      .insert(emailSends)
      .values([
        // 0: delivered, opened twice, clicked
        {
          ...base(0),
          status: "clicked",
          messageId: `m0-${u[0].id}`,
          sentAt: ago(120),
          deliveredAt: ago(119),
          firstOpenedAt: ago(100),
          opens: 2,
          firstClickedAt: ago(90),
          clicks: 1,
        },
        // 1: delivered, opened
        {
          ...base(1),
          status: "opened",
          sentAt: ago(120),
          deliveredAt: ago(119),
          firstOpenedAt: ago(60),
          opens: 1,
        },
        // 2: delivered, not opened; later unsubscribed
        {
          ...base(2),
          status: "delivered",
          sentAt: ago(120),
          deliveredAt: ago(119),
        },
        // 3: hard bounce
        {
          ...base(3),
          status: "bounced",
          sentAt: ago(120),
          bouncedAt: ago(118),
          failure: "bounce:Permanent",
          error: "No such user",
        },
        // 4: failed at Resend
        { ...base(4), status: "failed", failure: "auth", error: "Domain" },
        // 5: delivered + spam complaint
        {
          ...base(5),
          status: "complained",
          sentAt: ago(120),
          deliveredAt: ago(119),
          complainedAt: ago(50),
        },
        // 6: accepted, not delivered yet
        { ...base(6), status: "sent", sentAt: ago(10) },
        // test send: excluded from the default "product" filter
        {
          ...base(0),
          source: "test",
          status: "delivered",
          sentAt: ago(120),
          deliveredAt: ago(119),
        },
      ])
      .returning({ id: emailSends.id, userId: emailSends.userId });
    await db.insert(emailEvents).values([
      {
        svixId: `met-${u[0].id}-1`,
        sendId: sends[0].id,
        type: "email.clicked",
        detail: { link: "https://offprint.io/settings/agents?utm_source=x" },
        occurredAt: ago(90),
      },
    ]);
    await db
      .update(users)
      .set({ marketingOptOutAt: ago(30) })
      .where(inArray(users.id, [u[2].id]));
    await db.insert(subscriptions).values({
      id: `sub_met_${u[0].id}`,
      userId: u[0].id,
      stripeCustomerId: `cus_met_${u[0].id}`,
      status: "active",
      plan: "pro",
      interval: "month",
      priceId: "price_test",
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      createdAt: ago(30),
    });
  });

  afterAll(async () => {
    const ids = u.map((x) => x.id);
    await db.delete(subscriptions).where(inArray(subscriptions.userId, ids));
    await cleanupUsers(ids);
  });

  it("counts every state", async () => {
    const m = await outreachMetrics(f);
    expect(m).toMatchObject({
      attempts: 7,
      failed: 1,
      accepted: 6,
      delivered: 4,
      awaiting: 1,
      opened: 2,
      clicked: 1,
      bounced: 1,
      hardBounced: 1,
      complained: 1,
      unsubscribed: 1,
      converted: 1,
      opens: 3,
      clicks: 1,
      people: 6,
    });
  });

  it("splits by source", async () => {
    const tests = await outreachMetrics({ ...f, source: "test" });
    expect(tests.attempts).toBe(1);
    const manual = await outreachMetrics({ ...f, source: "manual" });
    expect(manual.attempts).toBe(0);
  });

  it("lists who did each thing, newest first", async () => {
    const opened = await outreachPeople(f, "opened");
    expect(opened.map((r) => r.user_id)).toEqual([u[1].id, u[0].id]);
    const clicked = await outreachPeople(f, "clicked");
    expect(clicked[0].links).toEqual([
      "https://offprint.io/settings/agents?utm_source=x",
    ]);
    const notOpened = await outreachPeople(f, "not_opened");
    expect(notOpened.map((r) => r.user_id).sort()).toEqual(
      [u[2].id, u[5].id].sort(),
    );
    const bounced = await outreachPeople(f, "bounced");
    expect(bounced[0]).toMatchObject({
      user_id: u[3].id,
      failure: "bounce:Permanent",
      error: "No such user",
    });
    expect((await outreachPeople(f, "failed"))[0].user_id).toBe(u[4].id);
    expect((await outreachPeople(f, "complained"))[0].user_id).toBe(u[5].id);
    expect((await outreachPeople(f, "unsubscribed"))[0].user_id).toBe(u[2].id);
    expect((await outreachPeople(f, "converted"))[0].user_id).toBe(u[0].id);
    expect((await outreachPeople(f, "awaiting"))[0].user_id).toBe(u[6].id);
  });

  it("groups by email, by day and by link", async () => {
    const byKind = (await metricsByKind(f)).find((k) => k.kind === KIND);
    expect(byKind).toMatchObject({
      accepted: 6,
      delivered: 4,
      opened: 2,
      clicked: 1,
    });
    const trend = await dailyTrend({ ...f, days: 7 });
    expect(trend).toHaveLength(7);
    expect(trend.reduce((a, r) => a + r.sent, 0)).toBe(6);
    const links = await topLinks(f);
    expect(links).toEqual([
      {
        link: "https://offprint.io/settings/agents?utm_source=x",
        clicks: 1,
        people: 1,
      },
    ]);
  });

  it("parses filters defensively", () => {
    expect(parseFilter({})).toMatchObject({
      period: "30",
      days: 30,
      source: "product",
      kind: null,
    });
    expect(
      parseFilter({ period: "all", source: "bogus", kind: "x'; drop" }),
    ).toMatchObject({ days: null, source: "product", kind: null });
  });
});
