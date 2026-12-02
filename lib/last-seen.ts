import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documentLastSeen } from "@/lib/db/schema";

// The newest revision a signed-in member has opened, so the read page can
// offer "changes since you last looked". Read it BEFORE recording the visit:
// the banner compares against the previous open, not this one.

export async function getLastSeenRevision(
  documentId: string,
  userId: string,
): Promise<number | null> {
  const row = await db.query.documentLastSeen.findFirst({
    where: and(
      eq(documentLastSeen.documentId, documentId),
      eq(documentLastSeen.userId, userId),
    ),
    columns: { revision: true },
  });
  return row?.revision ?? null;
}

// Never moves backwards: opening an old revision's snapshot must not make
// the next visit to the head claim everything changed.
export async function recordSeenRevision(
  documentId: string,
  userId: string,
  revision: number,
): Promise<void> {
  await db
    .insert(documentLastSeen)
    .values({ documentId, userId, revision })
    .onConflictDoUpdate({
      target: [documentLastSeen.documentId, documentLastSeen.userId],
      set: {
        revision: sql`greatest(${documentLastSeen.revision}, ${revision})`,
        seenAt: new Date(),
      },
    });
}
