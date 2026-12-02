import { auth, currentUser } from "@clerk/nextjs/server";
import { cache } from "react";
import { getUserByClerkId, syncUserFromClerk } from "@/lib/users";

// Resolve the signed-in human (if any) to our local user id for authz.
export async function getViewerUserId(): Promise<string | null> {
  const { userId: clerkUserId } = await auth();
  if (!clerkUserId) return null;
  const user = await getUserByClerkId(clerkUserId);
  if (!user || user.suspendedAt || user.deletedAt) return null;
  return user.id;
}

// Webhooks are eventually consistent — never assume the mirror row exists for
// the signed-in user. Create it from the session if the webhook hasn't landed.
// cache(): the app layout and the page both call this in one render; share
// the lookup instead of paying for it twice.
export const ensureLocalUser = cache(async () => {
  const { userId: clerkUserId } = await auth();
  if (!clerkUserId) return null;

  const existing = await getUserByClerkId(clerkUserId);
  if (existing) return existing;

  const clerkUser = await currentUser();
  if (!clerkUser) return null;
  const email = clerkUser.primaryEmailAddress?.emailAddress;
  if (!email) return null;

  return (
    (await syncUserFromClerk({
      id: clerkUserId,
      email,
      displayName:
        [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") ||
        null,
      avatarUrl: clerkUser.imageUrl ?? null,
      emailVerified:
        clerkUser.primaryEmailAddress?.verification?.status === "verified",
    })) ?? null
  );
});
