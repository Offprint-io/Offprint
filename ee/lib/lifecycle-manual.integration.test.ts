// Manual sends from /admin/outreach/send, against the dev database with
// email suppressed into the outbox.
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { planManualSend, sendManual } from "@/ee/lib/lifecycle";
import { outreachTotals, searchRecipients } from "@/ee/lib/lifecycle-admin";
import { db } from "@/lib/db/client";
import { lifecycleEmails, users } from "@/lib/db/schema";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import {
  cleanupUsers,
  createUsers,
  grant,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const d = runIntegration ? describe : describe.skip;
const OPTS = { includePaid: false, allowRepeat: false };

d("manual outreach", () => {
  let free: TestUser;
  let pro: TestUser;
  let out: TestUser;
  let unverified: TestUser;
  let admin: TestUser;
  const all = () => [free, pro, out, unverified, admin].map((u) => u.id);

  beforeAll(async () => {
    [free, pro, out, admin] = await createUsers("man", 4);
    [unverified] = await createUsers("manu", 1, { verified: false });
    await grant(pro.id, "pro");
    await db
      .update(users)
      .set({ marketingOptOutAt: new Date() })
      .where(eq(users.id, out.id));
    process.env.RESEND_API_KEY ||= "re_test";
  });

  afterAll(async () => {
    await cleanupUsers(all());
  });

  beforeEach(() => resetEmailOutbox());

  it("resolves ids, @handles and emails, and explains every skip", async () => {
    const plan = await planManualSend(
      "share_privately",
      [free.id, `@${pro.handle}`, out.email, unverified.handle, "nobody-here"],
      OPTS,
    );
    expect(plan.send.map((r) => r.id)).toEqual([free.id]);
    const reasons = Object.fromEntries(
      plan.skip.map((s) => [s.handle, s.reason]),
    );
    expect(reasons[pro.handle]).toBe("not on Free");
    expect(reasons[out.handle]).toBe("unsubscribed from product emails");
    expect(reasons[unverified.handle]).toBe("email not verified");
    expect(plan.unknown).toEqual(["nobody-here"]);
  });

  it("includes paid accounts only when asked", async () => {
    const plan = await planManualSend("share_privately", [pro.id], {
      ...OPTS,
      includePaid: true,
    });
    expect(plan.send.map((r) => r.id)).toEqual([pro.id]);
  });

  it("sends, records it as manual, and keeps it out of the job's numbers", async () => {
    const before = await outreachTotals();
    const res = await sendManual({
      adminId: admin.id,
      kind: "connect_agent",
      refs: [free.id, out.id],
      opts: OPTS,
    });
    expect(res.results).toEqual([{ handle: free.handle, outcome: "sent" }]);
    expect(res.skipped.map((s) => s.handle)).toEqual([out.handle]);
    const [mail] = emailOutbox();
    expect(mail.to).toEqual([free.email]);
    expect(mail.headers?.["List-Unsubscribe"]).toContain(free.id);

    const [row] = await db
      .select()
      .from(lifecycleEmails)
      .where(
        and(
          eq(lifecycleEmails.userId, free.id),
          eq(lifecycleEmails.kind, "connect_agent"),
        ),
      );
    expect(row.source).toBe("manual");
    expect(row.sentBy).toBe(admin.id);

    const after = await outreachTotals();
    expect(after.manual - before.manual).toBe(1);
    expect(after.sent - before.sent).toBe(0);
  });

  it("won't repeat an email unless allowed", async () => {
    const plan = await planManualSend("connect_agent", [free.id], OPTS);
    expect(plan.skip[0]?.reason).toBe("already received this email");
    const res = await sendManual({
      adminId: admin.id,
      kind: "connect_agent",
      refs: [free.id],
      opts: { ...OPTS, allowRepeat: true },
    });
    expect(res.results).toEqual([{ handle: free.handle, outcome: "sent" }]);
    const rows = await db
      .select()
      .from(lifecycleEmails)
      .where(inArray(lifecycleEmails.userId, [free.id]));
    expect(rows).toHaveLength(1);
  });

  it("filters recipients by search and segment", async () => {
    const byHandle = await searchRecipients({
      q: `@${free.handle}`,
      segment: "all",
    });
    expect(byHandle.map((r) => r.id)).toEqual([free.id]);
    expect(byHandle[0].received).toEqual(["connect_agent"]);

    const freeOnly = await searchRecipients({ q: "t-man", segment: "free" });
    const ids = freeOnly.map((r) => r.id);
    expect(ids).toContain(free.id);
    expect(ids).not.toContain(pro.id);

    const never = await searchRecipients({
      q: "t-man",
      segment: "never_emailed",
    });
    expect(never.map((r) => r.id)).not.toContain(free.id);
    const optedOut = never.find((r) => r.id === out.id);
    expect(optedOut?.optedOut).toBe(true);
  });
});
