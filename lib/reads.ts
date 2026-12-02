import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  documentReads,
  documents,
  shareLinkInvitees,
  shareLinks,
  users,
} from "@/lib/db/schema";
import { sendOpenedEmail } from "@/lib/email";
import { getEntitlements } from "@/lib/entitlements";
import { SITE_URL } from "@/lib/site";

// Read receipts: who opened a document, among the people it was shared with
// by name — members (by account) and restricted-link invitees (by proven
// address). Anonymous readers of a public page or an open link stay counts
// (lib/views.ts). Recorded on every plan so upgrading shows real history;
// shown, and mailed to the owner on each reader's first open, only on plans
// with read receipts.

export type Reader = { userId: string } | { inviteeId: string };

export async function recordRead(documentId: string, reader: Reader) {
  const now = new Date();
  const bump = {
    opens: sql`${documentReads.opens} + 1`,
    lastOpenedAt: now,
  };
  const [row] =
    "userId" in reader
      ? await db
          .insert(documentReads)
          .values({ documentId, userId: reader.userId })
          .onConflictDoUpdate({
            target: [documentReads.documentId, documentReads.userId],
            targetWhere: sql`${documentReads.userId} is not null`,
            set: bump,
          })
          .returning({ opens: documentReads.opens })
      : await db
          .insert(documentReads)
          .values({ documentId, inviteeId: reader.inviteeId })
          .onConflictDoUpdate({
            target: [documentReads.documentId, documentReads.inviteeId],
            targetWhere: sql`${documentReads.inviteeId} is not null`,
            set: bump,
          })
          .returning({ opens: documentReads.opens });
  if (row?.opens === 1) await notifyFirstOpen(documentId, reader);
}

async function readerName(reader: Reader): Promise<string> {
  if ("userId" in reader) {
    const u = await db.query.users.findFirst({
      where: eq(users.id, reader.userId),
      columns: { handle: true, displayName: true },
    });
    return u?.displayName || (u ? `@${u.handle}` : "Someone");
  }
  const i = await db.query.shareLinkInvitees.findFirst({
    where: eq(shareLinkInvitees.id, reader.inviteeId),
    columns: { email: true },
  });
  return i?.email ?? "Someone";
}

async function notifyFirstOpen(documentId: string, reader: Reader) {
  const [doc] = await db
    .select({
      title: documents.title,
      slug: documents.slug,
      ownerId: documents.ownerId,
      ownerEmail: users.email,
      ownerHandle: users.handle,
    })
    .from(documents)
    .innerJoin(users, eq(documents.ownerId, users.id))
    .where(eq(documents.id, documentId))
    .limit(1);
  if (!doc) return;
  if (!(await getEntitlements(doc.ownerId)).readReceipts) return;
  await sendOpenedEmail({
    to: doc.ownerEmail,
    documentTitle: doc.title,
    reader: await readerName(reader),
    settingsUrl: `${SITE_URL}/@${doc.ownerHandle}/${doc.slug}/share#readers`,
  });
}

export type ReadReceipt = {
  name: string;
  via: "member" | "link";
  linkLabel: string | null;
  firstOpenedAt: Date;
  lastOpenedAt: Date;
  opens: number;
};

// Everyone named who has opened the document, most recent first. Callers
// check the viewer may manage the document.
export async function listReadReceipts(
  documentId: string,
): Promise<ReadReceipt[]> {
  const rows = await db
    .select({
      handle: users.handle,
      displayName: users.displayName,
      email: shareLinkInvitees.email,
      linkLabel: shareLinks.label,
      firstOpenedAt: documentReads.firstOpenedAt,
      lastOpenedAt: documentReads.lastOpenedAt,
      opens: documentReads.opens,
    })
    .from(documentReads)
    .leftJoin(users, eq(documentReads.userId, users.id))
    .leftJoin(
      shareLinkInvitees,
      eq(documentReads.inviteeId, shareLinkInvitees.id),
    )
    .leftJoin(shareLinks, eq(shareLinkInvitees.linkId, shareLinks.id))
    .where(eq(documentReads.documentId, documentId))
    .orderBy(desc(documentReads.lastOpenedAt));
  return rows.map((r) => ({
    name: r.email ?? r.displayName ?? `@${r.handle}`,
    via: r.email ? "link" : "member",
    linkLabel: r.linkLabel,
    firstOpenedAt: r.firstOpenedAt,
    lastOpenedAt: r.lastOpenedAt,
    opens: r.opens,
  }));
}

export async function countReadReceipts(documentId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(documentReads)
    .where(eq(documentReads.documentId, documentId));
  return row?.n ?? 0;
}
