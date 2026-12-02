import { afterEach, describe, expect, it } from "vitest";
import { edition, withoutPlanTalk } from "@/lib/edition";
import { getEntitlements } from "@/lib/entitlements";
import { FEATURE_KEYS, LIMIT_KEYS } from "@/lib/limits";
import { ToolError } from "@/lib/mcp/errors";
import { paywall } from "@/lib/paywall";

const saved = process.env.OFFPRINT_EDITION;
afterEach(() => {
  if (saved === undefined) delete process.env.OFFPRINT_EDITION;
  else process.env.OFFPRINT_EDITION = saved;
});

describe("edition", () => {
  it("is community unless OFFPRINT_EDITION=cloud", () => {
    delete process.env.OFFPRINT_EDITION;
    expect(edition()).toBe("community");
    process.env.OFFPRINT_EDITION = "Cloud";
    expect(edition()).toBe("community");
    process.env.OFFPRINT_EDITION = "cloud";
    expect(edition()).toBe("cloud");
  });
});

describe("community edition", () => {
  it("grants every feature with no limits, without touching the database", async () => {
    delete process.env.OFFPRINT_EDITION;
    // No DATABASE_URL needed: lib/db/client is lazy and never reached.
    const ent = await getEntitlements("any-user");
    expect(ent.plan).toBe("community");
    expect(ent.source).toBe("community");
    for (const k of LIMIT_KEYS) expect(ent[k]).toBeNull();
    for (const k of FEATURE_KEYS) expect(ent[k]).toBe(true);
  });

  it("returns a fresh object each call", async () => {
    delete process.env.OFFPRINT_EDITION;
    const a = await getEntitlements("u");
    a.maxProjects = 1;
    expect((await getEntitlements("u")).maxProjects).toBeNull();
  });

  it("paywall hands back the error without recording a signal", async () => {
    delete process.env.OFFPRINT_EDITION;
    const err = new ToolError("forbidden", "nope");
    expect(await paywall("u", "webhooks", err)).toBe(err);
  });
});

describe("withoutPlanTalk", () => {
  const faq =
    "Yes, per document and opt-in. Your agent can check the outcome. Turning approvals on is a Pro feature; the people reviewing need no plan. Documents that never request review show none of this.";

  it("keeps the text unchanged in the cloud edition", () => {
    process.env.OFFPRINT_EDITION = "cloud";
    expect(withoutPlanTalk(faq)).toBe(faq);
  });

  it("drops only the sentences that name a plan or a price", () => {
    delete process.env.OFFPRINT_EDITION;
    expect(withoutPlanTalk(faq)).toBe(
      "Yes, per document and opt-in. Your agent can check the outcome. Documents that never request review show none of this.",
    );
    expect(
      withoutPlanTalk("Public documents are free. Pro is $6 per month."),
    ).toBe("Public documents are free.");
  });

  it("keeps ordinary uses of the word plan", () => {
    delete process.env.OFFPRINT_EDITION;
    const s = "Share reports, plans and specs. Ask it to plan a trip.";
    expect(withoutPlanTalk(s)).toBe(s);
  });
});

describe("llms.txt in the community edition", () => {
  it("uses SITE_URL, keeps the intro, and drops plans and pricing", async () => {
    delete process.env.OFFPRINT_EDITION;
    const { llmsBase } = await import("@/lib/llms");
    const { SITE_URL } = await import("@/lib/site");
    const text = llmsBase();
    expect(text).toContain("Offprint is for sharing work an AI agent produced");
    expect(text).toContain(`MCP server URL: ${SITE_URL}/mcp`);
    expect(text).toContain("- Webhooks: signed POSTs");
    expect(text).not.toMatch(/\bPro\b|\bTeam\b|\$\d|pricing/i);
  });

  it("is the offprint.io text in the cloud edition", async () => {
    process.env.OFFPRINT_EDITION = "cloud";
    const { llmsBase } = await import("@/lib/llms");
    expect(llmsBase()).toMatch(/Pro adds private documents/);
  });
});
