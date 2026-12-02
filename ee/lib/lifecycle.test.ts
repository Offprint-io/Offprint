import { describe, expect, it } from "vitest";
import {
  type Candidate,
  chooseEmail,
  copyFor,
  inHoldout,
  type LifecycleKind,
} from "@/ee/lib/lifecycle";
import { UPGRADE_SIGNAL_KINDS } from "@/ee/lib/upgrade-signals";
import { withDisplayName } from "@/lib/email";
import { renderEmail } from "@/lib/email-layout";

const NOW = new Date("2026-12-01T15:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

function cand(over: Partial<Candidate> = {}): Candidate {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    email: "a@test.invalid",
    handle: "alice",
    // Past the welcome window, so the other rules are what's tested.
    createdAt: daysAgo(10),
    connected: false,
    connectedAt: null,
    liveDocs: 0,
    privateDocs: 0,
    sharedWithOthers: false,
    recentSignals: [],
    alreadySent: [],
    lastSentAt: null,
    ...over,
  };
}

const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe("welcome email", () => {
  it("goes out from 16 hours after signing up, not before", () => {
    expect(chooseEmail(cand({ createdAt: hoursAgo(15.9) }), NOW)).toBeNull();
    expect(chooseEmail(cand({ createdAt: hoursAgo(16) }), NOW)).toBe("welcome");
    expect(chooseEmail(cand({ createdAt: hoursAgo(40) }), NOW)).toBe("welcome");
  });

  it("is sent once, then the usual rules apply after the gap", () => {
    const c = cand({ createdAt: daysAgo(5) });
    expect(chooseEmail(c, NOW)).toBe("welcome");
    const after = { ...c, alreadySent: ["welcome"] };
    expect(chooseEmail({ ...after, lastSentAt: daysAgo(1) }, NOW)).toBeNull();
    expect(chooseEmail({ ...after, lastSentAt: daysAgo(3) }, NOW)).toBe(
      "connect_agent",
    );
  });

  it("comes before a paid wall", () => {
    const c = cand({
      createdAt: hoursAgo(20),
      recentSignals: ["private_documents"],
    });
    expect(chooseEmail(c, NOW)).toBe("welcome");
  });

  it("isn't sent to accounts older than a week", () => {
    expect(chooseEmail(cand({ createdAt: daysAgo(8) }), NOW)).toBe(
      "connect_agent",
    );
  });

  it("waits out the gap after a manual email", () => {
    const c = cand({ createdAt: daysAgo(2), lastSentAt: daysAgo(1) });
    expect(chooseEmail(c, NOW)).toBeNull();
  });

  it("links setup and guides, agent-neutral", () => {
    const { subject, content } = copyFor("welcome", { handle: "alice" });
    expect(subject).toMatch(/Welcome/);
    const urls = (content.links ?? []).map((l) => new URL(l.url).pathname);
    expect(urls).toEqual(["/connect", "/connect", "/guides", "/for-agents"]);
    const pro = content.sections?.[0];
    expect(pro?.heading).toBe("Pro adds:");
    expect(JSON.stringify(content)).not.toMatch(/\$\d/);
    const proUrls = (pro?.links ?? []).map((l) => new URL(l.url).pathname);
    expect(proUrls).toContain("/pricing");
    expect(pro?.links.map((l) => l.label).join(" ")).toMatch(
      /Private documents.*Webhooks/,
    );
    const all = JSON.stringify(content);
    expect(all).not.toMatch(/Claude|ChatGPT|Cursor|GPT|Gemini/);
    expect(all).toContain("utm_campaign=welcome");
  });
});

describe("chooseEmail", () => {
  it("nudges an unconnected account after a day, not before", () => {
    expect(chooseEmail(cand({ createdAt: daysAgo(0.5) }), NOW)).toBeNull();
    expect(chooseEmail(cand(), NOW)).toBe("connect_agent");
  });

  it("asks a connected account with no documents to publish", () => {
    const c = cand({ connected: true, connectedAt: daysAgo(2) });
    expect(chooseEmail(c, NOW)).toBe("first_publish");
    expect(chooseEmail({ ...c, connectedAt: daysAgo(0.2) }, NOW)).toBeNull();
  });

  it("pitches privacy to someone sharing public documents", () => {
    const c = cand({ connected: true, liveDocs: 4, sharedWithOthers: true });
    expect(chooseEmail(c, NOW)).toBe("share_privately");
    // Already private: next is Jon's check-in, then nothing.
    expect(chooseEmail({ ...c, privateDocs: 1 }, NOW)).toBe("founder_checkin");
    expect(
      chooseEmail(
        { ...c, privateDocs: 1, alreadySent: ["founder_checkin"] },
        NOW,
      ),
    ).toBeNull();
  });

  it("puts a paid wall first, privacy before the rest, each once", () => {
    const c = cand({ recentSignals: ["webhooks", "private_documents"] });
    expect(chooseEmail(c, NOW)).toBe("wall_private_documents");
    expect(
      chooseEmail({ ...c, alreadySent: ["wall_private_documents"] }, NOW),
    ).toBe("wall_webhooks");
  });

  it("never sends the same kind twice", () => {
    expect(
      chooseEmail(cand({ alreadySent: ["connect_agent"] }), NOW),
    ).toBeNull();
  });

  it("waits three days after the previous product email", () => {
    const c = cand({ recentSignals: ["webhooks"], lastSentAt: daysAgo(1) });
    expect(chooseEmail(c, NOW)).toBeNull();
    expect(chooseEmail({ ...c, lastSentAt: daysAgo(4) }, NOW)).toBe(
      "wall_webhooks",
    );
  });

  it("leaves an active, unshared account alone after the check-in", () => {
    const c = cand({ connected: true, connectedAt: daysAgo(9), liveDocs: 3 });
    expect(chooseEmail(c, NOW)).toBe("founder_checkin");
    expect(
      chooseEmail({ ...c, alreadySent: ["founder_checkin"] }, NOW),
    ).toBeNull();
  });
});

describe("inHoldout", () => {
  it("is stable per account and close to the requested share", () => {
    const ids = Array.from(
      { length: 2000 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const held = ids.filter((id) => inHoldout(id, 10)).length;
    expect(held).toBeGreaterThan(140);
    expect(held).toBeLessThan(260);
    expect(inHoldout(ids[7], 10)).toBe(inHoldout(ids[7], 10));
    expect(ids.some((id) => inHoldout(id, 0))).toBe(false);
  });
});

describe("copyFor", () => {
  const kinds: LifecycleKind[] = [
    "connect_agent",
    "first_publish",
    "share_privately",
    ...UPGRADE_SIGNAL_KINDS.map((k) => `wall_${k}` as const),
  ];

  it.each(kinds)("%s has copy, a tagged link and no client names", (kind) => {
    const copy = copyFor(kind, { handle: "alice" });
    expect(copy.subject.length).toBeGreaterThan(5);
    expect(copy.content.action?.url).toContain(`utm_campaign=${kind}`);
    const all = [copy.subject, ...copy.content.paragraphs].join(" ");
    // PRODUCT.md: agent-neutral copy.
    expect(all).not.toMatch(/claude|chatgpt|cursor|openai|anthropic/i);
  });

  it("tells paid accounts the features are already theirs", () => {
    const { content } = copyFor("welcome", { handle: "alice", plan: "pro" });
    const sec = content.sections?.[0];
    expect(sec?.heading).toBe("Included in your plan");
    expect(JSON.stringify(sec)).not.toMatch(/\$6|Compare plans/);
  });
});

describe("check-in from Jon", () => {
  const docs = (n: number, ageDays: number) =>
    cand({
      createdAt: daysAgo(ageDays),
      connected: true,
      liveDocs: n,
      alreadySent: ["welcome"],
    });

  it("goes to accounts with 2+ documents, 3+ days in", () => {
    expect(chooseEmail(docs(1, 10), NOW)).toBeNull();
    expect(chooseEmail(docs(2, 2), NOW)).toBeNull();
    expect(chooseEmail(docs(2, 3), NOW)).toBe("founder_checkin");
    expect(chooseEmail(docs(40, 200), NOW)).toBe("founder_checkin");
  });

  it("is sent once and respects the gap", () => {
    const sent = { ...docs(5, 10), alreadySent: ["founder_checkin"] };
    expect(chooseEmail(sent, NOW)).toBeNull();
    expect(
      chooseEmail({ ...docs(5, 10), lastSentAt: daysAgo(1) }, NOW),
    ).toBeNull();
  });

  it("waits for the welcome, a paid wall and the privacy nudge", () => {
    // Day 4, no welcome yet: the welcome goes first.
    expect(chooseEmail({ ...docs(3, 4), alreadySent: [] }, NOW)).toBe(
      "welcome",
    );
    const walled = { ...docs(3, 10), recentSignals: ["webhooks" as const] };
    expect(chooseEmail(walled, NOW)).toBe("wall_webhooks");
    const sharing = { ...docs(3, 10), sharedWithOthers: true };
    expect(chooseEmail(sharing, NOW)).toBe("share_privately");
  });

  it("is short, personal and invites a reply", () => {
    const { subject, content } = copyFor("founder_checkin", {
      handle: "ada",
      displayName: "Ada Lovelace",
    });
    expect(subject).toBe("How's Offprint working for you?");
    expect(content.style).toBe("personal");
    expect(content.action).toBeUndefined();
    expect(content.paragraphs[0]).toBe("Hi Ada,");
    const body = content.paragraphs.join(" ");
    expect(body).toMatch(/I'm Jon/);
    expect(body).toMatch(/reply/i);
    expect(body.split(/\s+/).length).toBeLessThan(90);
    expect(
      copyFor("founder_checkin", { handle: "x", displayName: "  " }).content
        .paragraphs[0],
    ).toBe("Hi,");
  });

  it("renders as a plain note with a footer", () => {
    const { content } = copyFor("founder_checkin", { handle: "ada" });
    const { html, text } = renderEmail({
      ...content,
      unsubscribeUrl: "https://offprint.io/u",
    });
    expect(html).not.toContain("email-logo");
    expect(html).toContain(">Jon</p>");
    expect(text).toContain("Unsubscribe from product emails");
    expect(text).not.toMatch(/getting this because/);
    expect(html).not.toMatch(/getting this because/);
  });

  it("names Jon as the sender", () => {
    expect(
      withDisplayName(
        "Offprint <hello@outreach.offprint.io>",
        "Jon from Offprint",
      ),
    ).toBe("Jon from Offprint <hello@outreach.offprint.io>");
  });
});
