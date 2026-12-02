// The product-email log and Resend webhook handling, against the dev
// database with email suppressed into the outbox.
import { desc, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST } from "@/app/api/webhooks/resend/route";
import { planManualSend, sendManual } from "@/ee/lib/lifecycle";
import { db } from "@/lib/db/client";
import { emailEvents, emailSends, users } from "@/lib/db/schema";
import { resetEmailOutbox } from "@/lib/email";
import {
  applyResendEvent,
  type ResendEvent,
  sendHistory,
  signResendPayload,
  verifyResendSignature,
} from "@/lib/email-events";
import {
  cleanupUsers,
  createUsers,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const SECRET = `whsec_${Buffer.from("test-secret-0123456789").toString("base64")}`;
const OPTS = { includePaid: false, allowRepeat: false };

describe("resend signature", () => {
  const body = '{"type":"email.opened"}';
  const now = 1_800_000_000_000;
  const ts = String(now / 1000);
  it("accepts a valid signature among several", () => {
    const sig = signResendPayload(SECRET, "msg_1", Number(ts), body);
    expect(
      verifyResendSignature(
        SECRET,
        { id: "msg_1", timestamp: ts, signature: `v1,bogus ${sig}` },
        body,
        now,
      ),
    ).toBe(true);
  });
  it("rejects a changed body, a wrong secret and an old timestamp", () => {
    const sig = signResendPayload(SECRET, "msg_1", Number(ts), body);
    const h = { id: "msg_1", timestamp: ts, signature: sig };
    expect(verifyResendSignature(SECRET, h, `${body} `, now)).toBe(false);
    expect(
      verifyResendSignature(
        `whsec_${Buffer.from("x").toString("base64")}`,
        h,
        body,
        now,
      ),
    ).toBe(false);
    expect(verifyResendSignature(SECRET, h, body, now + 10 * 60_000)).toBe(
      false,
    );
    expect(
      verifyResendSignature(SECRET, { ...h, signature: null }, body, now),
    ).toBe(false);
  });
});

const d = runIntegration ? describe : describe.skip;

d("email log", () => {
  let a: TestUser;
  let b: TestUser;
  let admin: TestUser;
  let seq = 0;
  const event = (
    type: string,
    messageId: string,
    data: Partial<ResendEvent["data"]> = {},
  ): ResendEvent => ({
    type,
    created_at: new Date(Date.now() + seq * 1000).toISOString(),
    data: { email_id: messageId, ...data },
  });
  const svix = () => `svix_${Date.now()}_${++seq}`;
  const sendsTo = (userId: string) =>
    db
      .select()
      .from(emailSends)
      .where(eq(emailSends.userId, userId))
      .orderBy(desc(emailSends.createdAt));

  beforeAll(async () => {
    [a, b, admin] = await createUsers("log", 3);
    process.env.RESEND_API_KEY ||= "re_test";
  });
  afterAll(async () => {
    await db.delete(emailSends).where(eq(emailSends.sentBy, admin.id));
    for (const u of [a, b]) {
      await db.delete(emailSends).where(eq(emailSends.userId, u.id));
    }
    await cleanupUsers([a.id, b.id, admin.id]);
  });
  beforeEach(() => resetEmailOutbox());
  afterEach(() => vi.unstubAllGlobals());

  it("keeps every send, repeats included", async () => {
    for (let i = 0; i < 2; i++) {
      await sendManual({
        adminId: admin.id,
        kind: "connect_agent",
        refs: [a.id],
        opts: { ...OPTS, allowRepeat: true },
      });
    }
    const rows = await sendsTo(a.id);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.status).toBe("sent");
      expect(r.source).toBe("manual");
      expect(r.sentBy).toBe(admin.id);
      expect(r.messageId).toMatch(/^test_/);
      expect(r.subject).not.toBe("");
    }
  });

  it("records a failed send with its status and error", async () => {
    // Exercise the real HTTP path with a refusing Resend.
    const prev = process.env.EMAIL_SUPPRESS;
    process.env.EMAIL_SUPPRESS = "0";
    // Neon's driver also uses fetch; only Resend's calls are refused.
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
        String(url).startsWith("https://api.resend.com")
          ? Response.json(
              { name: "validation_error", message: "Domain is not verified" },
              { status: 403 },
            )
          : realFetch(url, init),
      ),
    );
    try {
      const res = await sendManual({
        adminId: admin.id,
        kind: "share_privately",
        refs: [b.id],
        opts: OPTS,
      });
      expect(res.results[0].outcome).toBe("auth");
      expect(res.stoppedEarly).toBe("auth");
    } finally {
      if (prev === undefined) delete process.env.EMAIL_SUPPRESS;
      else process.env.EMAIL_SUPPRESS = prev;
    }
    const [row] = await sendsTo(b.id);
    expect(row.status).toBe("failed");
    expect(row.failure).toBe("auth");
    expect(row.httpStatus).toBe(403);
    expect(row.error).toBe("Domain is not verified");
    expect(row.messageId).toBeNull();
    // A failed send doesn't count as received.
    const plan = await planManualSend("share_privately", [b.id], OPTS);
    expect(plan.send.map((r) => r.id)).toEqual([b.id]);
  });

  it("moves through delivered, opened and clicked, never backwards", async () => {
    const [row] = await sendsTo(a.id);
    const mid = row.messageId as string;
    expect(await applyResendEvent(svix(), event("email.delivered", mid))).toBe(
      "applied",
    );
    await applyResendEvent(svix(), event("email.opened", mid));
    await applyResendEvent(svix(), event("email.opened", mid));
    await applyResendEvent(
      svix(),
      event("email.clicked", mid, {
        click: { link: "https://offprint.io/pricing?utm_source=x" },
      }),
    );
    // Arrives late; must not demote "clicked".
    await applyResendEvent(svix(), event("email.delivered", mid));
    const after = await db.query.emailSends.findFirst({
      where: eq(emailSends.id, row.id),
    });
    expect(after?.status).toBe("clicked");
    expect(after?.opens).toBe(2);
    expect(after?.clicks).toBe(1);
    expect(after?.deliveredAt).not.toBeNull();
    expect(after?.firstOpenedAt).not.toBeNull();
    expect(after?.firstClickedAt).not.toBeNull();
    const events = await db
      .select()
      .from(emailEvents)
      .where(eq(emailEvents.sendId, row.id));
    expect(events.map((e) => e.type)).toContain("email.clicked");
    const click = events.find((e) => e.type === "email.clicked");
    expect(click?.detail).toEqual({
      link: "https://offprint.io/pricing?utm_source=x",
    });
  });

  it("ignores a redelivered webhook", async () => {
    const [row] = await sendsTo(a.id);
    const id = svix();
    const e = event("email.opened", row.messageId as string);
    const before = row.opens;
    expect(await applyResendEvent(id, e)).toBe("applied");
    expect(await applyResendEvent(id, e)).toBe("duplicate");
    const after = await db.query.emailSends.findFirst({
      where: eq(emailSends.id, row.id),
    });
    expect(after?.opens).toBe(before + 1);
  });

  it("keeps events for mail outside the log without failing", async () => {
    expect(
      await applyResendEvent(svix(), event("email.delivered", "re_unknown")),
    ).toBe("unknown_message");
  });

  it("a hard bounce suppresses the address; a soft one doesn't", async () => {
    const [older, newer] = (await sendsTo(a.id)).reverse();
    await applyResendEvent(
      svix(),
      event("email.bounced", older.messageId as string, {
        bounce: { type: "Transient", message: "Mailbox full" },
      }),
    );
    let user = await db.query.users.findFirst({ where: eq(users.id, a.id) });
    expect(user?.emailSuppressedAt).toBeNull();

    await applyResendEvent(
      svix(),
      event("email.bounced", newer.messageId as string, {
        bounce: { type: "Permanent", message: "No such user" },
      }),
    );
    user = await db.query.users.findFirst({ where: eq(users.id, a.id) });
    expect(user?.emailSuppressedReason).toBe("hard bounce");
    const bounced = await db.query.emailSends.findFirst({
      where: eq(emailSends.id, newer.id),
    });
    expect(bounced?.status).toBe("bounced");
    expect(bounced?.failure).toBe("bounce:Permanent");

    const plan = await planManualSend("share_privately", [a.id], OPTS);
    expect(plan.skip[0]?.reason).toBe("address suppressed (hard bounce)");
  });

  it("the webhook route verifies, applies and rejects", async () => {
    const [row] = await sendsTo(a.id);
    const body = JSON.stringify(
      event("email.complained", row.messageId as string),
    );
    const id = svix();
    const ts = Math.floor(Date.now() / 1000);
    const req = (sig: string) =>
      new Request("http://localhost/api/webhooks/resend", {
        method: "POST",
        body,
        headers: {
          "svix-id": id,
          "svix-timestamp": String(ts),
          "svix-signature": sig,
        },
      });
    const prev = process.env.RESEND_WEBHOOK_SECRET;
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    try {
      // biome-ignore lint/suspicious/noExplicitAny: NextRequest is a Request
      const bad = await POST(req("v1,nope") as any);
      expect(bad.status).toBe(400);
      // biome-ignore lint/suspicious/noExplicitAny: NextRequest is a Request
      const ok = await POST(
        req(signResendPayload(SECRET, id, ts, body)) as any,
      );
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ result: "applied" });
    } finally {
      process.env.RESEND_WEBHOOK_SECRET = prev;
    }
    const after = await db.query.emailSends.findFirst({
      where: eq(emailSends.id, row.id),
    });
    expect(after?.status).toBe("complained");
    const user = await db.query.users.findFirst({
      where: eq(users.id, row.userId as string),
    });
    expect(user?.emailSuppressedReason).not.toBeNull();
  });

  it("history lists sends newest first with filters", async () => {
    const all = await sendHistory({ userId: a.id });
    expect(all.length).toBe(2);
    expect(new Date(all[0].created_at) >= new Date(all[1].created_at)).toBe(
      true,
    );
    const failed = await sendHistory({ userId: b.id, status: "failed" });
    expect(failed).toHaveLength(1);
    expect(failed[0].sent_by_handle).toBe(admin.handle);
  });
});
