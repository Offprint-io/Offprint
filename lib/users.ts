import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  documentInvites,
  documentMembers,
  documents,
  users,
} from "@/lib/db/schema";
import { handleBaseFromEmail } from "@/lib/handles";
import { hasRoomForCollaborator } from "@/lib/members";
import { getOrCreateDefaultProject, violates } from "@/lib/projects";

export type ClerkUserData = {
  id: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  emailVerified?: boolean;
};

function randomSuffix(): string {
  return randomBytes(3).toString("hex");
}

// Mirror a Clerk user into our users table (SPEC §3.1). Called from the
// user.created/user.updated webhook AND from ensureLocalUser, so it must be
// idempotent. New rows get a provisional handle; the claim flow replaces it.
export async function syncUserFromClerk(data: ClerkUserData) {
  const existing = await db.query.users.findFirst({
    where: eq(users.clerkUserId, data.id),
  });

  if (existing) {
    const [updated] = await db
      .update(users)
      .set({
        email: data.email,
        displayName: data.displayName,
        avatarUrl: data.avatarUrl,
        // Verification only ever ratchets on — never cleared by a later sync.
        ...(data.emailVerified && !existing.emailVerifiedAt
          ? { emailVerifiedAt: new Date() }
          : {}),
      })
      .where(eq(users.clerkUserId, data.id))
      .returning();
    return updated;
  }

  const base = handleBaseFromEmail(data.email);
  // Retry on handle collision — the unique index is the arbiter.
  for (let attempt = 0; attempt < 5; attempt++) {
    const handle = attempt === 0 ? base : `${base}-${randomSuffix()}`;
    try {
      const [created] = await db
        .insert(users)
        .values({
          clerkUserId: data.id,
          handle,
          email: data.email,
          displayName: data.displayName,
          avatarUrl: data.avatarUrl,
          emailVerifiedAt: data.emailVerified ? new Date() : null,
        })
        .onConflictDoNothing({ target: users.clerkUserId })
        .returning();
      // Conflict on clerk_user_id → concurrent sync already inserted; fetch it.
      if (!created) {
        return await db.query.users.findFirst({
          where: eq(users.clerkUserId, data.id),
        });
      }
      // Every user has a Default project from the moment they exist
      // (createDocument re-ensures it as belt-and-suspenders).
      await getOrCreateDefaultProject(created.id);
      await claimPendingInvites(created.id, created.email);
      return created;
    } catch (err) {
      if (violates(err, "users_handle_unique") && attempt < 4) {
        continue;
      }
      throw err;
    }
  }
  throw new Error("could not allocate a unique handle");
}

// user.deleted: anonymize, never cascade — revision history keeps its author
// rows (SPEC §3.1). The handle is released back to the namespace.
export async function anonymizeDeletedUser(clerkUserId: string) {
  const user = await db.query.users.findFirst({
    where: eq(users.clerkUserId, clerkUserId),
  });
  if (!user || user.deletedAt) return;

  await db
    .update(users)
    .set({
      handle: `deleted-${user.id.slice(0, 8)}`,
      email: `deleted+${user.id}@offprint.invalid`,
      displayName: "Deleted user",
      avatarUrl: null,
      deletedAt: new Date(),
    })
    .where(eq(users.id, user.id));
}

// On sign-up, membership rows materialize from any unexpired pending invites
// matching the verified email (SPEC §3.2).
export async function claimPendingInvites(userId: string, email: string) {
  const pending = await db
    .select()
    .from(documentInvites)
    .where(
      and(
        eq(documentInvites.email, email),
        isNull(documentInvites.acceptedAt),
        gt(documentInvites.expiresAt, sql`now()`),
      ),
    );

  for (const invite of pending) {
    // A document that filled up since the invite went out keeps the invite
    // pending; the invite link works once the owner makes room.
    const doc = await db.query.documents.findFirst({
      where: eq(documents.id, invite.documentId),
      columns: { ownerId: true },
    });
    if (!doc || !(await hasRoomForCollaborator(invite.documentId, doc.ownerId)))
      continue;
    await db
      .insert(documentMembers)
      .values({
        documentId: invite.documentId,
        userId,
        role: invite.role,
        invitedBy: invite.invitedBy,
      })
      .onConflictDoNothing();
    await db
      .update(documentInvites)
      .set({ acceptedAt: new Date(), acceptedBy: userId })
      .where(eq(documentInvites.id, invite.id));
  }
}

export async function getUserByClerkId(clerkUserId: string) {
  return db.query.users.findFirst({
    where: eq(users.clerkUserId, clerkUserId),
  });
}
