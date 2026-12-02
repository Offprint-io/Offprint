import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, usageCounters } from "@/lib/db/schema";
import { type Entitlements, UPGRADE_URL } from "@/lib/entitlements";
import { ToolError } from "@/lib/mcp/errors";
import { paywall } from "@/lib/paywall";

// SPEC §8. Keyed on the document's OWNER, not the writing user — otherwise a
// free account gets unlimited storage by being an editor on someone else's
// document (SPEC §3.6). The limits themselves come from the owner's
// entitlements (lib/entitlements.ts).

export type QuotaBucket = "create" | "update" | "comment";

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

// Throws if the owner is at their daily limit. The increment itself happens
// in the caller's write batch via quotaIncrementQuery so it commits
// atomically with the write.
export async function assertUnderQuota(
  ownerId: string,
  bucket: QuotaBucket,
  ent: Entitlements,
): Promise<void> {
  const limit = ent[bucket];
  if (limit === null) return;
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.ownerId, ownerId),
        eq(usageCounters.bucket, bucket),
        eq(usageCounters.windowStart, todayUtc()),
      ),
    );
  if ((row?.count ?? 0) >= limit) {
    if (bucket === "comment") {
      throw await paywall(
        ownerId,
        "daily_quota",
        new ToolError(
          "quota_exceeded",
          `This document's owner has received ${limit} comments today, which is the daily limit on their plan. The counter resets at midnight UTC. Consolidate feedback into fewer, larger comments.`,
        ),
      );
    }
    const action = bucket === "create" ? "created" : "updated";
    throw await paywall(
      ownerId,
      "daily_quota",
      new ToolError(
        "quota_exceeded",
        `This document's owner has ${action} ${limit} documents today, which is the daily limit on their plan. The counter resets at midnight UTC. Try again then, batch changes into fewer updates, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
}

// Upsert-increment for inclusion in an atomic write batch.
export function quotaIncrementQuery(ownerId: string, bucket: QuotaBucket) {
  return db
    .insert(usageCounters)
    .values({ ownerId, bucket, windowStart: todayUtc(), count: 1 })
    .onConflictDoUpdate({
      target: [
        usageCounters.ownerId,
        usageCounters.bucket,
        usageCounters.windowStart,
      ],
      set: { count: sql`${usageCounters.count} + 1` },
    });
}

// The owner's live documents and the bytes of their current versions —
// storage counts what a reader sees, not revision history.
export async function storageUsage(
  ownerId: string,
): Promise<{ liveDocs: number; totalBytes: number }> {
  const [row] = await db
    .select({
      liveDocs: sql<number>`count(*)::int`,
      totalBytes: sql<string>`coalesce(sum(${documents.contentBytes}), 0)::bigint`,
    })
    .from(documents)
    .where(and(eq(documents.ownerId, ownerId), isNull(documents.deletedAt)));
  return {
    liveDocs: row?.liveDocs ?? 0,
    totalBytes: Number(row?.totalBytes ?? 0),
  };
}

// Live-document and total-storage ceilings (SPEC §8). `newBytes` is the size
// of the version being written; `replacedBytes` the current version it
// replaces (0 when creating).
export async function assertUnderStorageLimits(
  ownerId: string,
  ent: Entitlements,
  change: { newBytes: number; replacedBytes: number; creating: boolean },
): Promise<void> {
  const { liveDocs, totalBytes } = await storageUsage(ownerId);
  if (
    change.creating &&
    ent.maxLiveDocuments !== null &&
    liveDocs >= ent.maxLiveDocuments
  ) {
    throw await paywall(
      ownerId,
      "storage",
      new ToolError(
        "quota_exceeded",
        `This owner has ${ent.maxLiveDocuments} documents, the limit on their plan. Delete unused documents, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
  // Shrinking a document is always allowed, so an account over its limit
  // (after a downgrade) can still trim its way back under.
  const after = totalBytes - change.replacedBytes + change.newBytes;
  if (
    ent.maxTotalBytes !== null &&
    after > ent.maxTotalBytes &&
    change.newBytes > change.replacedBytes
  ) {
    throw await paywall(
      ownerId,
      "storage",
      new ToolError(
        "quota_exceeded",
        `This write would exceed the owner's storage limit of ${formatBytes(ent.maxTotalBytes)} (the current version of every document counts). Delete unused documents, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
}

export function formatBytes(bytes: number): string {
  const round = (n: number) => Number(n.toFixed(n < 10 ? 1 : 0)).toString();
  if (bytes >= 1_000_000_000) return `${round(bytes / 1_000_000_000)} GB`;
  if (bytes >= 1_000_000) return `${round(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${round(bytes / 1_000)} KB`;
  return `${bytes} bytes`;
}
