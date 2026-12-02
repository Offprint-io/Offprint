import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { trackServer } from "@/lib/analytics";
import { db } from "@/lib/db/client";
import {
  documentInvites,
  documentMembers,
  documents,
  users,
} from "@/lib/db/schema";
import { type Outcome, sendInviteEmail } from "@/lib/email";
import { getEntitlements, UPGRADE_URL } from "@/lib/entitlements";
import { assertCan } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import { paywall } from "@/lib/paywall";
import { SITE_URL } from "@/lib/site";

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // SPEC §3.2: 14 days

export type MemberRole = "editor" | "commenter" | "viewer";

// Collaborators on a document, never counting the owner. Pending, unexpired
// invites count too — otherwise an owner at the cap could send any number of
// invites and every acceptance would add a member past it.
async function collaboratorCount(
  documentId: string,
  opts: { includePendingInvites: boolean; exceptEmail?: string },
) {
  const [members] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(documentMembers)
    .where(
      and(
        eq(documentMembers.documentId, documentId),
        ne(documentMembers.role, "owner"),
      ),
    );
  let pending = 0;
  if (opts.includePendingInvites) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(documentInvites)
      .where(
        and(
          eq(documentInvites.documentId, documentId),
          isNull(documentInvites.acceptedAt),
          gt(documentInvites.expiresAt, sql`now()`),
          opts.exceptEmail
            ? ne(documentInvites.email, opts.exceptEmail)
            : undefined,
        ),
      );
    pending = row?.count ?? 0;
  }
  return (members?.count ?? 0) + pending;
}

async function documentMemberLimit(ownerId: string) {
  return (await getEntitlements(ownerId)).maxDocumentMembers;
}

async function assertUnderMemberLimit(
  documentId: string,
  ownerId: string,
  opts: { exceptEmail?: string } = {},
) {
  const limit = await documentMemberLimit(ownerId);
  if (limit === null) return;
  const count = await collaboratorCount(documentId, {
    includePendingInvites: true,
    exceptEmail: opts.exceptEmail,
  });
  if (count >= limit) {
    throw await paywall(
      ownerId,
      "members",
      new ToolError(
        "quota_exceeded",
        `This document already has ${limit} collaborators (counting pending invites), the limit on the owner's plan. Remove one or revoke an invite first, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
}

// Whether one more collaborator fits right now, for accepting an invite —
// the invite itself is the slot being filled, so pending invites don't
// count against it.
export async function hasRoomForCollaborator(
  documentId: string,
  ownerId: string,
) {
  const limit = await documentMemberLimit(ownerId);
  if (limit === null) return true;
  const count = await collaboratorCount(documentId, {
    includePendingInvites: false,
  });
  return count < limit;
}

export async function addMemberByHandle(
  actorId: string,
  documentId: string,
  handle: string,
  role: MemberRole,
) {
  const { document } = await assertCan(actorId, documentId, "manage");
  const target = await db.query.users.findFirst({
    where: eq(users.handle, handle),
  });
  if (!target || target.deletedAt) {
    throw new ToolError("invalid_input", `No user has the handle @${handle}.`);
  }
  if (target.id === document.ownerId) {
    throw new ToolError("invalid_input", "The owner is already a member.");
  }
  const existing = await db.query.documentMembers.findFirst({
    where: and(
      eq(documentMembers.documentId, documentId),
      eq(documentMembers.userId, target.id),
    ),
  });
  if (!existing) await assertUnderMemberLimit(documentId, document.ownerId);
  await db
    .insert(documentMembers)
    .values({ documentId, userId: target.id, role, invitedBy: actorId })
    .onConflictDoUpdate({
      target: [documentMembers.documentId, documentMembers.userId],
      set: { role },
    });
  trackServer("member_added", { via: "handle", role });
}

export async function changeMemberRole(
  actorId: string,
  documentId: string,
  memberUserId: string,
  role: MemberRole,
) {
  const { document } = await assertCan(actorId, documentId, "manage");
  if (memberUserId === document.ownerId) {
    throw new ToolError(
      "invalid_input",
      "The owner's role cannot be changed here — transfer ownership instead.",
    );
  }
  await db
    .update(documentMembers)
    .set({ role })
    .where(
      and(
        eq(documentMembers.documentId, documentId),
        eq(documentMembers.userId, memberUserId),
      ),
    );
}

export async function removeMember(
  actorId: string,
  documentId: string,
  memberUserId: string,
) {
  const { document } = await assertCan(actorId, documentId, "manage");
  if (memberUserId === document.ownerId) {
    throw new ToolError(
      "invalid_input",
      "The owner cannot be removed — transfer ownership first.",
    );
  }
  await db
    .delete(documentMembers)
    .where(
      and(
        eq(documentMembers.documentId, documentId),
        eq(documentMembers.userId, memberUserId),
      ),
    );
}

// Email invite for contributors who may not have accounts yet. The emailed
// token is the credential; only its sha256 is stored.
export async function createInvite(
  actorId: string,
  documentId: string,
  email: string,
  role: MemberRole,
): Promise<{ inviteUrl: string; emailSent: boolean; emailOutcome: Outcome }> {
  const { document } = await assertCan(actorId, documentId, "manage");
  // Re-inviting the same email replaces its pending invite, so that one
  // doesn't count against the cap.
  await assertUnderMemberLimit(documentId, document.ownerId, {
    exceptEmail: email,
  });

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");

  // Replace any pending invite for the same email (partial unique index).
  await db
    .delete(documentInvites)
    .where(
      and(
        eq(documentInvites.documentId, documentId),
        eq(documentInvites.email, email),
        isNull(documentInvites.acceptedAt),
      ),
    );
  await db.insert(documentInvites).values({
    documentId,
    email,
    role,
    tokenHash,
    invitedBy: actorId,
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  });

  const base = (process.env.OAUTH_ISSUER ?? SITE_URL).replace(/\/$/, "");
  const inviteUrl = `${base}/invite/${token}`;
  // The invite row is already committed: whatever the mail does, the caller
  // gets the link back and sharing still works.
  const outcome = await sendInviteEmail({
    to: email,
    documentTitle: document.title,
    inviteUrl,
    role,
  });
  const emailSent = outcome === "sent";
  // Coarse label, no identity (see lib/analytics.ts) — so a quota wall or a
  // dead key shows up in reports instead of looking like a bad address.
  trackServer("member_invited", {
    role,
    email_sent: emailSent,
    email_outcome: outcome,
  });
  return { inviteUrl, emailSent, emailOutcome: outcome };
}

export type AcceptInviteResult =
  | { ok: true; documentId: string }
  | { ok: false; reason: string };

export async function acceptInvite(
  userId: string,
  token: string,
): Promise<AcceptInviteResult> {
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
  // Check the collaborator cap before consuming the invite, so a full
  // document leaves it usable once the owner makes room.
  const pending = await db.query.documentInvites.findFirst({
    where: and(
      eq(documentInvites.tokenHash, tokenHash),
      isNull(documentInvites.acceptedAt),
    ),
  });
  if (pending) {
    const doc = await db.query.documents.findFirst({
      where: eq(documents.id, pending.documentId),
      columns: { ownerId: true },
    });
    const alreadyMember = await db.query.documentMembers.findFirst({
      where: and(
        eq(documentMembers.documentId, pending.documentId),
        eq(documentMembers.userId, userId),
      ),
    });
    if (
      doc &&
      !alreadyMember &&
      !(await hasRoomForCollaborator(pending.documentId, doc.ownerId))
    ) {
      return {
        ok: false,
        reason:
          "This document has reached its collaborator limit. Ask the owner to make room, then open this link again.",
      };
    }
  }
  // Guarded update = single-use under concurrency.
  const [invite] = await db
    .update(documentInvites)
    .set({ acceptedAt: new Date(), acceptedBy: userId })
    .where(
      and(
        eq(documentInvites.tokenHash, tokenHash),
        isNull(documentInvites.acceptedAt),
      ),
    )
    .returning();
  if (!invite) {
    return {
      ok: false,
      reason: "This invite link is invalid or was already used.",
    };
  }
  if (invite.expiresAt.getTime() < Date.now()) {
    return { ok: false, reason: "This invite has expired. Ask for a new one." };
  }
  await db
    .insert(documentMembers)
    .values({
      documentId: invite.documentId,
      userId,
      role: invite.role,
      invitedBy: invite.invitedBy,
    })
    .onConflictDoNothing();
  return { ok: true, documentId: invite.documentId };
}
