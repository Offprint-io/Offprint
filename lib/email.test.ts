// Email transport behaviour: what a failed send reports, and the promise that
// a send never throws. No database, so this runs everywhere.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emailOutbox,
  outcomeForStatus,
  resetEmailOutbox,
  sendInviteEmail,
} from "@/lib/email";

const invite = {
  to: "dana@test.invalid",
  documentTitle: "Q3 plan",
  inviteUrl: "https://offprint.io/invite/tok",
  role: "editor",
};

describe("outcomeForStatus", () => {
  it("treats every 2xx as sent", () => {
    for (const status of [200, 201, 202, 204]) {
      expect(outcomeForStatus(status)).toBe("sent");
    }
  });

  it("separates our failures from the recipient's", () => {
    // A bad or restricted key, and an unverified sending domain.
    expect(outcomeForStatus(401)).toBe("auth");
    expect(outcomeForStatus(403)).toBe("auth");
    // Rate limit and a spent daily quota.
    expect(outcomeForStatus(429)).toBe("quota");
    // A rejected address is the recipient's problem, not ours.
    expect(outcomeForStatus(422)).toBe("error");
    expect(outcomeForStatus(400)).toBe("error");
    expect(outcomeForStatus(500)).toBe("error");
  });
});

describe("sending", () => {
  const realKey = process.env.RESEND_API_KEY;

  beforeEach(() => {
    resetEmailOutbox();
    process.env.RESEND_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.EMAIL_SUPPRESS;
    if (realKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = realKey;
  });

  it("skips without an API key, and records nothing", async () => {
    delete process.env.RESEND_API_KEY;
    expect(await sendInviteEmail(invite)).toBe("skipped");
    expect(emailOutbox()).toHaveLength(0);
  });

  it("records instead of sending under vitest", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await sendInviteEmail(invite)).toBe("sent");
    expect(fetchSpy).not.toHaveBeenCalled();
    const [message] = emailOutbox();
    expect(message.kind).toBe("invite");
    expect(message.to).toEqual(["dana@test.invalid"]);
    expect(message.subject).toContain("Q3 plan");
    expect(message.html).toContain("https://offprint.io/invite/tok");
  });

  // EMAIL_SUPPRESS=0 is the opt-in that lets these cases reach the transport.
  describe("against the network", () => {
    beforeEach(() => {
      process.env.EMAIL_SUPPRESS = "0";
    });

    it("reports the mapped outcome for a refusal", async () => {
      for (const [status, expected] of [
        [200, "sent"],
        [401, "auth"],
        [403, "auth"],
        [429, "quota"],
        [422, "error"],
      ] as const) {
        vi.stubGlobal("fetch", () =>
          Promise.resolve(new Response("{}", { status })),
        );
        expect(await sendInviteEmail(invite)).toBe(expected);
      }
    });

    it("swallows a thrown fetch rather than failing the caller", async () => {
      vi.stubGlobal("fetch", () => Promise.reject(new Error("ECONNREFUSED")));
      await expect(sendInviteEmail(invite)).resolves.toBe("error");
    });

    it("does not record a live send in the outbox", async () => {
      vi.stubGlobal("fetch", () =>
        Promise.resolve(new Response("{}", { status: 200 })),
      );
      expect(await sendInviteEmail(invite)).toBe("sent");
      expect(emailOutbox()).toHaveLength(0);
    });
  });

  it("suppresses on EMAIL_SUPPRESS=1 even outside tests", async () => {
    process.env.EMAIL_SUPPRESS = "1";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await sendInviteEmail(invite)).toBe("sent");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(emailOutbox()).toHaveLength(1);
  });
});
