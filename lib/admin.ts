import { createClerkClient, currentUser } from "@clerk/nextjs/server";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { ensureLocalUser } from "@/lib/viewer";

// Who may use /admin. Two ways in, either is enough:
//  1. Clerk public metadata { "role": "admin" } on the user — set in the Clerk
//     dashboard (Users → user → Metadata → Public). No database change.
//  2. ADMIN_USER_IDS: comma-separated local user ids (the original allowlist,
//     kept so existing access doesn't break).
// Suspended users are never admins.

export function adminIdAllowlist(): string[] {
  return (process.env.ADMIN_USER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// The authoritative check for admin pages and actions. One Clerk API call,
// made only for people who aren't on the allowlist and only on /admin routes.
export const getAdminUser = cache(async () => {
  const user = await ensureLocalUser();
  if (!user || user.suspendedAt || user.deletedAt) return null;
  if (adminIdAllowlist().includes(user.id)) return user;
  const clerkUser = await currentUser();
  return clerkUser?.publicMetadata?.role === "admin" ? user : null;
});

// Whether to *show* the Admin link, on every app page. Cheapest signals first
// (the allowlist, then a role claim if the Clerk session token carries public
// metadata); otherwise ask Clerk, cached for a few minutes per user so this is
// one API call per user per window rather than one per page view. Display
// only — /admin itself always re-checks fresh via getAdminUser().
const ROLE_CACHE_SECONDS = 300;

// Throws on failure so unstable_cache never stores a transient error as "not
// an admin"; the caller below turns a failure into "don't show the link".
const lookupAdminRole = unstable_cache(
  async (clerkUserId: string) => {
    // A standalone client: clerkClient() reads request headers, which isn't
    // allowed inside a cached function.
    const client = createClerkClient({
      secretKey: process.env.CLERK_SECRET_KEY,
    });
    const user = await client.users.getUser(clerkUserId);
    return user.publicMetadata?.role === "admin";
  },
  ["clerk-admin-role", "v3"],
  { revalidate: ROLE_CACHE_SECONDS },
);

async function hasAdminRoleCached(clerkUserId: string): Promise<boolean> {
  try {
    return await lookupAdminRole(clerkUserId);
  } catch (err) {
    console.error("admin role lookup failed:", err);
    return false;
  }
}

export async function showAdminLink(
  user: { id: string; clerkUserId: string },
  sessionClaims: Record<string, unknown> | null | undefined,
): Promise<boolean> {
  if (adminIdAllowlist().includes(user.id)) return true;
  const metadata = sessionClaims?.metadata as { role?: unknown } | undefined;
  if (metadata?.role === "admin") return true;
  return hasAdminRoleCached(user.clerkUserId);
}
