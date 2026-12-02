// The paid-wall signals and the daily lifecycle job end to end, against the
// dev database, with email suppressed into the outbox (lib/email.ts).
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  runLifecycle,
  unsubscribeUrl,
  verifyUnsubscribe,
} from "@/ee/lib/lifecycle";
import { db } from "@/lib/db/client";
import { lifecycleEmails, upgradeSignals, users } from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import { createProject, getOrCreateDefaultProject } from "@/lib/projects";
import {
  cleanupUsers,
  createUsers,
  expectToolError,
  grant,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const d = runIntegration ? describe : describe.skip;

d("lifecycle", () => {
  let free: TestUser;
  let pro: TestUser;
  let fresh: TestUser;
  const ids = () => [free.id, pro.id, fresh.id];
  const signalsOf = (userId: string) =>
    db
      .select({ kind: upgradeSignals.kind })
      .from(upgradeSignals)
      .where(eq(upgradeSignals.userId, userId));

  beforeAll(async () => {
    [free, pro, fresh] = await createUsers("life", 3);
    await grant(pro.id, "pro");
    // Two of them signed up over a week ago (past the welcome window);
    // `fresh` just now.
    const weekAgo = new Date(Date.now() - 8 * 86_400_000);
    await db
      .update(users)
      .set({ createdAt: weekAgo })
      .where(inArray(users.id, [free.id, pro.id]));
  });

  afterAll(async () => {
    await cleanupUsers(ids());
  });

  beforeEach(() => resetEmailOutbox());

  it("records a paid wall once per kind per hour, without changing the error", async () => {
    const attempt = () =>
      createDocument({
        author: { userId: free.id, kind: "agent" },
        title: "Secret",
        markdown: "# hi",
        visibility: "private",
      });
    await expectToolError(attempt(), "forbidden", "Private documents");
    await expectToolError(attempt(), "forbidden", "Private documents");
    // Free has one project, the Default.
    await getOrCreateDefaultProject(free.id);
    await expectToolError(createProject(free.id, "Second"), "quota_exceeded");
    const kinds = (await signalsOf(free.id)).map((r) => r.kind).sort();
    expect(kinds).toEqual(["private_documents", "projects"]);
  });

  it("does not record anything for a plan that allows the action", async () => {
    await createDocument({
      author: { userId: pro.id, kind: "agent" },
      title: "Secret",
      markdown: "# hi",
      visibility: "private",
    });
    expect(await signalsOf(pro.id)).toEqual([]);
  });

  it("dry run decides without writing", async () => {
    const res = await runLifecycle({ live: false, onlyUserIds: ids() });
    expect(res.mode).toBe("dry-run");
    expect(res.decided.map((x) => [x.handle, x.kind])).toEqual([
      [free.handle, "wall_private_documents"],
    ]);
    const rows = await db
      .select()
      .from(lifecycleEmails)
      .where(inArray(lifecycleEmails.userId, ids()));
    expect(rows).toEqual([]);
    expect(emailOutbox()).toHaveLength(0);
  });

  it("live run emails Free accounts once, with unsubscribe headers", async () => {
    process.env.RESEND_API_KEY ||= "re_test";
    const res = await runLifecycle({
      live: true,
      holdoutPercent: 0,
      onlyUserIds: ids(),
    });
    expect(res.decided).toEqual([
      {
        handle: free.handle,
        kind: "wall_private_documents",
        outcome: "sent",
      },
    ]);
    const [mail] = emailOutbox();
    expect(mail.to).toEqual([free.email]);
    expect(mail.kind).toBe("lifecycle:wall_private_documents");
    expect(mail.headers?.["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click",
    );
    expect(mail.headers?.["List-Unsubscribe"]).toContain("/api/unsubscribe?u=");
    expect(mail.text).toContain("Unsubscribe from product emails");

    // The three-day gap holds the second wall back.
    resetEmailOutbox();
    const again = await runLifecycle({
      live: true,
      holdoutPercent: 0,
      onlyUserIds: ids(),
    });
    expect(again.decided).toEqual([]);
    expect(emailOutbox()).toHaveLength(0);
  });

  it("holdout records the decision and sends nothing", async () => {
    await db
      .delete(lifecycleEmails)
      .where(inArray(lifecycleEmails.userId, ids()));
    const res = await runLifecycle({
      live: true,
      holdoutPercent: 100,
      onlyUserIds: ids(),
    });
    expect(res.decided[0]?.outcome).toBe("holdout");
    expect(emailOutbox()).toHaveLength(0);
  });

  it("unsubscribe links verify only for their own account", async () => {
    const url = new URL(unsubscribeUrl(free.id));
    const t = url.searchParams.get("t") ?? "";
    expect(verifyUnsubscribe(free.id, t)).toBe(true);
    expect(verifyUnsubscribe(pro.id, t)).toBe(false);
    expect(verifyUnsubscribe(free.id, `${t.slice(0, -1)}x`)).toBe(false);
  });

  it("skips opted-out accounts", async () => {
    await db
      .delete(lifecycleEmails)
      .where(inArray(lifecycleEmails.userId, ids()));
    await db
      .update(users)
      .set({ marketingOptOutAt: new Date() })
      .where(eq(users.id, free.id));
    const res = await runLifecycle({ live: false, onlyUserIds: ids() });
    expect(res.decided).toEqual([]);
  });

  it("welcomes a new account once, whatever its plan", async () => {
    process.env.RESEND_API_KEY ||= "re_test";
    const [newFree, newPro] = await createUsers("welc", 2);
    await grant(newPro.id, "pro");
    const only = [newFree.id, newPro.id];
    const setAge = (hours: number) =>
      db
        .update(users)
        .set({ createdAt: new Date(Date.now() - hours * 3_600_000) })
        .where(inArray(users.id, only));
    try {
      // 15 hours in: too early.
      await setAge(15);
      const early = await runLifecycle({
        live: true,
        holdoutPercent: 0,
        onlyUserIds: only,
      });
      expect(early.decided).toEqual([]);

      // 20 hours in: both get it, with a per-account idempotency key.
      await setAge(20);
      const res = await runLifecycle({
        live: true,
        holdoutPercent: 0,
        onlyUserIds: only,
      });
      expect(
        res.decided.map((x) => [x.handle, x.kind, x.outcome]).sort(),
      ).toEqual(
        [
          [newFree.handle, "welcome", "sent"],
          [newPro.handle, "welcome", "sent"],
        ].sort(),
      );
      const mails = emailOutbox();
      expect(mails.map((m) => m.idempotencyKey).sort()).toEqual(
        only.map((id) => `lifecycle/welcome/${id}`).sort(),
      );
      expect(mails[0].text).toContain("/guides?utm_source=lifecycle");

      // Days later, again: never a second welcome. Even with the job's own
      // record gone, the send log still counts it as received.
      await setAge(5 * 24);
      await db
        .update(lifecycleEmails)
        .set({ sentAt: new Date(Date.now() - 4 * 86_400_000) })
        .where(inArray(lifecycleEmails.userId, only));
      await db
        .delete(lifecycleEmails)
        .where(
          and(
            eq(lifecycleEmails.userId, newFree.id),
            eq(lifecycleEmails.kind, "welcome"),
          ),
        );
      resetEmailOutbox();
      const later = await runLifecycle({
        live: true,
        holdoutPercent: 0,
        onlyUserIds: only,
      });
      expect(later.decided.map((x) => x.kind)).not.toContain("welcome");
      expect(emailOutbox().map((m) => m.kind)).not.toContain(
        "lifecycle:welcome",
      );
    } finally {
      await cleanupUsers(only);
    }
  });

  it("sends Jon's check-in once, from Jon, to any plan, with no holdout", async () => {
    process.env.RESEND_API_KEY ||= "re_test";
    const [writer, proWriter] = await createUsers("chk", 2);
    await grant(proWriter.id, "pro");
    const only = [writer.id, proWriter.id];
    try {
      await db
        .update(users)
        .set({ createdAt: new Date(Date.now() - 10 * 86_400_000) })
        .where(inArray(users.id, only));
      for (const u of [writer, proWriter]) {
        for (const n of [1, 2]) {
          await createDocument({
            author: { userId: u.id, kind: "agent" },
            title: `Doc ${n}`,
            markdown: "# hi",
          });
        }
      }
      // Welcomed already, so the check-in is what's due.
      await db.insert(lifecycleEmails).values(
        only.map((userId) => ({
          userId,
          kind: "welcome",
          outcome: "sent",
          sentAt: new Date(Date.now() - 5 * 86_400_000),
        })),
      );
      resetEmailOutbox();
      // A 100% holdout would hold back every other kind; not this one.
      const res = await runLifecycle({
        live: true,
        holdoutPercent: 100,
        onlyUserIds: only,
      });
      expect(res.decided.map((x) => [x.kind, x.outcome])).toEqual([
        ["founder_checkin", "sent"],
        ["founder_checkin", "sent"],
      ]);
      const mail = emailOutbox()[0];
      expect(mail.text).toContain("I'm Jon");
      const again = await runLifecycle({
        live: true,
        holdoutPercent: 0,
        now: new Date(Date.now() + 30 * 86_400_000),
        onlyUserIds: only,
      });
      expect(again.decided.map((x) => x.kind)).not.toContain("founder_checkin");
    } finally {
      await cleanupUsers(only);
    }
  });
});
