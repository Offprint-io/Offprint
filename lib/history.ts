import { isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { getEntitlements } from "@/lib/entitlements";

// Version history limits (ee/lib/plans.ts historyRevisions / historyDays).
// A revision stays visible while it is among the newest N of its document OR
// younger than D days; a null limit protects nothing on its own, and both
// null keeps everything. Hidden revisions are soft-deleted (deleted_at), never
// removed, so upgrading brings them back. The head is never hidden.

function hiddenCondition(n: number | null, days: number | null) {
  // Outside the newest N…
  const outsideNewest =
    n === null ? sql`true` : sql`r.revision <= d.head_revision - ${n}`;
  // …and older than D days.
  const olderThan =
    days === null
      ? sql`true`
      : sql`r.created_at < now() - make_interval(days => ${days})`;
  return sql`r.revision <> d.head_revision and ${outsideNewest} and ${olderThan}`;
}

// Bring one owner's revisions in line with their current plan: hide what
// the plan no longer keeps, restore what it does. Returns rows changed.
export async function applyHistoryRetention(
  ownerId: string,
): Promise<{ hidden: number; restored: number }> {
  const ent = await getEntitlements(ownerId);
  const keepAll = ent.historyRevisions === null && ent.historyDays === null;
  const hide = keepAll
    ? sql`false`
    : hiddenCondition(ent.historyRevisions, ent.historyDays);

  const restored = await db.execute(sql`
    update revisions r set deleted_at = null
    from documents d
    where r.document_id = d.id and d.owner_id = ${ownerId}
      and r.deleted_at is not null and not (${hide})
  `);
  const hidden = keepAll
    ? { rowCount: 0 }
    : await db.execute(sql`
        update revisions r set deleted_at = now()
        from documents d
        where r.document_id = d.id and d.owner_id = ${ownerId}
          and r.deleted_at is null and (${hide})
      `);
  return {
    hidden: hidden.rowCount ?? 0,
    restored: restored.rowCount ?? 0,
  };
}

// Every owner with live documents — the daily job's work list.
export async function ownersWithDocuments(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ ownerId: documents.ownerId })
    .from(documents)
    .where(isNull(documents.deletedAt));
  return rows.map((r) => r.ownerId);
}

// How many of a document's revisions the owner's plan currently hides.
export async function hiddenRevisionCount(documentId: string) {
  const result = await db.execute(sql`
    select count(*)::int as n from revisions
    where document_id = ${documentId} and deleted_at is not null
  `);
  return (result.rows[0] as { n: number } | undefined)?.n ?? 0;
}
