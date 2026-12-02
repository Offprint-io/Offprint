import { describe, expect, it } from "vitest";
import { lifecycleEvents } from "@/ee/lib/billing";
import {
  bestPlan,
  GRACE_DAYS,
  planFromSubscription,
} from "@/ee/lib/billing-status";

const day = 24 * 60 * 60 * 1000;
const now = new Date("2026-10-08T12:00:00Z");

describe("planFromSubscription", () => {
  it("grants the plan while active or trialing", () => {
    for (const status of ["active", "trialing"]) {
      expect(
        planFromSubscription({ status, plan: "pro", pastDueSince: null }, now),
      ).toBe("pro");
    }
  });

  it("keeps the plan through the past-due grace period, then lapses", () => {
    const inGrace = new Date(now.getTime() - (GRACE_DAYS - 1) * day);
    const pastGrace = new Date(now.getTime() - (GRACE_DAYS + 1) * day);
    expect(
      planFromSubscription(
        { status: "past_due", plan: "pro", pastDueSince: inGrace },
        now,
      ),
    ).toBe("pro");
    expect(
      planFromSubscription(
        { status: "past_due", plan: "pro", pastDueSince: pastGrace },
        now,
      ),
    ).toBeNull();
  });

  it("grants nothing once lapsed or before first payment", () => {
    for (const status of [
      "unpaid",
      "canceled",
      "incomplete",
      "incomplete_expired",
      "paused",
    ]) {
      expect(
        planFromSubscription({ status, plan: "pro", pastDueSince: null }, now),
      ).toBeNull();
    }
  });

  it("ignores prices mapped to unknown plans", () => {
    expect(
      planFromSubscription(
        { status: "active", plan: "enterprise", pastDueSince: null },
        now,
      ),
    ).toBeNull();
  });

  it("prefers the higher plan", () => {
    expect(bestPlan(["pro", "team"])).toBe("team");
    expect(bestPlan([])).toBeNull();
  });
});

describe("lifecycleEvents", () => {
  const sub = (over: Partial<Parameters<typeof lifecycleEvents>[1]> = {}) => ({
    status: "active",
    plan: "pro",
    interval: "month",
    cancelAtPeriodEnd: false,
    ...over,
  });
  const kinds = (events: { kind: string }[]) => events.map((e) => e.kind);

  it("names first activation and reactivation", () => {
    expect(kinds(lifecycleEvents(null, sub(), false))).toEqual([
      "subscription_activated",
    ]);
    expect(kinds(lifecycleEvents(null, sub(), true))).toEqual([
      "subscription_reactivated",
    ]);
    expect(
      kinds(lifecycleEvents(sub({ status: "incomplete" }), sub(), false)),
    ).toEqual(["subscription_activated"]);
  });

  it("names payment failure, recovery and lapse", () => {
    expect(
      kinds(lifecycleEvents(sub(), sub({ status: "past_due" }), false)),
    ).toEqual(["payment_failed"]);
    expect(
      kinds(lifecycleEvents(sub({ status: "past_due" }), sub(), false)),
    ).toEqual(["payment_recovered"]);
    expect(
      kinds(
        lifecycleEvents(
          sub({ status: "past_due" }),
          sub({ status: "unpaid" }),
          false,
        ),
      ),
    ).toEqual(["subscription_lapsed"]);
  });

  it("names cancellation scheduling and interval switches", () => {
    expect(
      kinds(lifecycleEvents(sub(), sub({ cancelAtPeriodEnd: true }), false)),
    ).toEqual(["cancel_scheduled"]);
    expect(
      kinds(lifecycleEvents(sub({ cancelAtPeriodEnd: true }), sub(), false)),
    ).toEqual(["cancel_unscheduled"]);
    expect(
      kinds(lifecycleEvents(sub(), sub({ interval: "year" }), false)),
    ).toEqual(["interval_changed"]);
  });

  it("records nothing when nothing changed", () => {
    expect(lifecycleEvents(sub(), sub(), false)).toEqual([]);
  });
});

describe("formatBytes", () => {
  it("reads as a size, not a byte count", async () => {
    const { formatBytes } = await import("@/lib/quota");
    expect(formatBytes(38_723)).toBe("39 KB");
    expect(formatBytes(1_500_000)).toBe("1.5 MB");
    expect(formatBytes(100_000_000)).toBe("100 MB");
    expect(formatBytes(5_000_000_000)).toBe("5 GB");
    expect(formatBytes(512)).toBe("512 bytes");
  });
});
