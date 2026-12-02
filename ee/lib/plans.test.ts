import { describe, expect, it } from "vitest";
import { FEATURE_KEYS, isOverrideKey, LIMIT_KEYS, PLANS } from "@/ee/lib/plans";

// The agent-infrastructure keys (approvals, webhooks, scoped connections,
// audit) as the pricing plan decided them. Nothing is gated on them yet, so
// this is the only place the matrix is pinned.
describe("plan catalogue: agent infrastructure", () => {
  it("sets the limits per plan", () => {
    const pick = (id: keyof typeof PLANS) => {
      const { maxPersonalTokens, maxWebhooks, auditDays } = PLANS[id].limits;
      return { maxPersonalTokens, maxWebhooks, auditDays };
    };
    expect(pick("free")).toEqual({
      maxPersonalTokens: 1,
      maxWebhooks: 0,
      auditDays: 7,
    });
    const pro = { maxPersonalTokens: 10, maxWebhooks: 5, auditDays: 90 };
    expect(pick("pro")).toEqual(pro);
    expect(pick("team")).toEqual({
      maxPersonalTokens: 100,
      maxWebhooks: 50,
      auditDays: 365,
    });
    for (const id of ["comp", "legacy", "partner"] as const) {
      expect(pick(id)).toEqual(pro);
    }
  });

  it("sets the features per plan", () => {
    const pick = (id: keyof typeof PLANS) => {
      const { approvals, webhooks, scopedConnections, auditExport } =
        PLANS[id].features;
      return { approvals, webhooks, scopedConnections, auditExport };
    };
    const none = {
      approvals: false,
      webhooks: false,
      scopedConnections: false,
      auditExport: false,
    };
    const pro = {
      ...none,
      approvals: true,
      webhooks: true,
      scopedConnections: true,
    };
    const all = { ...pro, auditExport: true };
    expect(pick("free")).toEqual(none);
    expect(pick("pro")).toEqual(pro);
    expect(pick("comp")).toEqual(pro);
    expect(pick("partner")).toEqual(pro);
    expect(pick("team")).toEqual(all);
    expect(pick("legacy")).toEqual(all);
  });

  it("lets overrides and admin grants set the new keys", () => {
    for (const key of ["maxPersonalTokens", "maxWebhooks", "auditDays"]) {
      expect(LIMIT_KEYS).toContain(key);
      expect(isOverrideKey(key)).toBe(true);
    }
    for (const key of [
      "approvals",
      "webhooks",
      "scopedConnections",
      "auditExport",
    ]) {
      expect(FEATURE_KEYS).toContain(key);
      expect(isOverrideKey(key)).toBe(true);
    }
  });
});
