import { isCloud } from "@/lib/edition";
import type { ToolError } from "@/lib/mcp/errors";

// The plan limits and features an account can run into. In the community
// edition nothing is limited, so these never fire.
export const LIMIT_KINDS = [
  "private_documents",
  "clean_urls",
  "history",
  "share_links",
  "approvals",
  "webhooks",
  "scoped_connections",
  "personal_tokens",
  "projects",
  "members",
  "daily_quota",
  "storage",
] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];

// `throw await paywall(ownerId, "webhooks", new ToolError(...))`: lets the
// cloud edition record the hit (ee/lib/upgrade-signals.ts), then hands back
// the error to throw.
export async function paywall(
  userId: string,
  kind: LimitKind,
  error: ToolError,
): Promise<ToolError> {
  if (isCloud()) {
    const { recordUpgradeSignal } = await import("@/ee/lib/upgrade-signals");
    await recordUpgradeSignal(userId, kind);
  }
  return error;
}
