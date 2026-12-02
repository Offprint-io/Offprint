import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documentViews } from "@/lib/db/schema";

// Document view counts: one aggregate per document per day, nothing about
// who read it. Counted for every plan (so upgrading shows real history),
// shown only to owners whose plan includes view counts.

// Link unfurlers, crawlers and monitors fetch pages too; they aren't readers.
const BOT_PATTERN =
  /bot|crawl|spider|slurp|preview|fetch|monitor|curl|wget|python-requests|headless|lighthouse|facebookexternalhit|embedly|whatsapp|telegram|discord|slack|skype|vkshare|quora/i;

export function isLikelyBot(userAgent: string | null): boolean {
  return !userAgent || BOT_PATTERN.test(userAgent);
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function recordView(documentId: string) {
  await db
    .insert(documentViews)
    .values({ documentId, day: todayUtc(), views: 1 })
    .onConflictDoUpdate({
      target: [documentViews.documentId, documentViews.day],
      set: { views: sql`${documentViews.views} + 1` },
    });
}

export async function viewTotals(documentId: string) {
  const since = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const [row] = await db
    .select({
      allTime: sql<number>`coalesce(sum(${documentViews.views}), 0)::int`,
      last30: sql<number>`coalesce(sum(${documentViews.views}) filter (where ${documentViews.day} >= ${since}), 0)::int`,
    })
    .from(documentViews)
    .where(eq(documentViews.documentId, documentId));
  return { allTime: row?.allTime ?? 0, last30: row?.last30 ?? 0 };
}
