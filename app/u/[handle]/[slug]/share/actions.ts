"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  setDocumentAddress,
  setDocumentVisibility,
  transferOwnership,
  urlsFor,
  type Visibility,
} from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";
import {
  addMemberByHandle,
  changeMemberRole,
  createInvite,
  type MemberRole,
  removeMember,
} from "@/lib/members";
import {
  createShareLink,
  parseInviteeEmails,
  type ReaderInvite,
  revokeShareLink,
  SHARE_LINK_EXPIRIES,
  type ShareLinkExpiry,
} from "@/lib/share-links";
import { SITE_URL } from "@/lib/site";
import { ensureLocalUser } from "@/lib/viewer";

const ROLES: MemberRole[] = ["editor", "commenter", "viewer"];

function sharePath(handle: string, slug: string): string {
  return `/@${handle}/${slug}/share`;
}

function fields(formData: FormData) {
  const get = (k: string) => String(formData.get(k) ?? "");
  return {
    handle: get("doc_handle"),
    slug: get("doc_slug"),
    documentId: get("document_id"),
  };
}

async function actor() {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  return user;
}

function backWith(
  handle: string,
  slug: string,
  params: Record<string, string>,
): never {
  const q = new URLSearchParams(params).toString();
  redirect(`${sharePath(handle, slug)}${q ? `?${q}` : ""}`);
}

function errMessage(err: unknown): string {
  return err instanceof ToolError ? err.message : "Something went wrong.";
}

export async function addMemberAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const memberHandle = String(formData.get("member_handle") ?? "")
    .trim()
    .replace(/^@/, "");
  const role = String(formData.get("role") ?? "") as MemberRole;
  if (!memberHandle || !ROLES.includes(role)) {
    backWith(handle, slug, { error: "Provide a handle and a role." });
  }
  try {
    await addMemberByHandle(user.id, documentId, memberHandle, role);
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  revalidatePath(sharePath(handle, slug));
  backWith(handle, slug, {});
}

export async function changeRoleAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const memberUserId = String(formData.get("member_user_id") ?? "");
  const role = String(formData.get("role") ?? "") as MemberRole;
  if (!memberUserId || !ROLES.includes(role)) {
    backWith(handle, slug, { error: "Invalid role change." });
  }
  try {
    await changeMemberRole(user.id, documentId, memberUserId, role);
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  revalidatePath(sharePath(handle, slug));
  backWith(handle, slug, {});
}

export async function removeMemberAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const memberUserId = String(formData.get("member_user_id") ?? "");
  try {
    await removeMember(user.id, documentId, memberUserId);
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  revalidatePath(sharePath(handle, slug));
  backWith(handle, slug, {});
}

export async function inviteByEmailAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const email = String(formData.get("email") ?? "").trim();
  const role = String(formData.get("role") ?? "") as MemberRole;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !ROLES.includes(role)) {
    backWith(handle, slug, { error: "Provide a valid email and role." });
  }
  let result: Awaited<ReturnType<typeof createInvite>>;
  try {
    result = await createInvite(user.id, documentId, email, role);
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  revalidatePath(sharePath(handle, slug));
  backWith(handle, slug, {
    invited: email,
    invite_url: result.inviteUrl,
    email_sent: String(result.emailSent),
    email_reason: result.emailOutcome,
  });
}

export async function transferOwnershipAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const memberUserId = String(formData.get("member_user_id") ?? "");
  let updated: Awaited<ReturnType<typeof transferOwnership>>;
  try {
    updated = await transferOwnership(user.id, documentId, memberUserId);
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  // The canonical URL moved with the new owner.
  const urls = await urlsFor(updated.document);
  redirect(`${urls.url}/share`);
}

// Change the document's address. The old one keeps redirecting.
export async function setAddressAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const newSlug = String(formData.get("new_slug") ?? "").trim();
  const clean = formData.get("clean") === "on";
  if (!newSlug) backWith(handle, slug, { error: "Give the address a name." });
  let updated: Awaited<ReturnType<typeof setDocumentAddress>>;
  try {
    updated = await setDocumentAddress({
      userId: user.id,
      documentId,
      slug: newSlug,
      clean,
    });
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  const urls = await urlsFor(updated.document);
  revalidatePath(urls.url);
  redirect(`${urls.url}/share`);
}

// Public means anyone with the link can read; private means members only.
export async function setVisibilityAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const visibility = String(formData.get("visibility") ?? "") as Visibility;
  if (visibility !== "public" && visibility !== "private") {
    backWith(handle, slug, { error: "Choose public or private." });
  }
  try {
    await setDocumentVisibility({ userId: user.id, documentId, visibility });
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  revalidatePath(`/@${handle}/${slug}`);
  backWith(handle, slug, { saved: "visibility" });
}

// Create a share link. The token is shown once (it's stored only hashed).
// Naming people makes it a link for them only; each is mailed a personal
// link, and any that couldn't be mailed are shown to hand over instead.
export async function createShareLinkAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const expiryRaw = String(formData.get("expiry") ?? "never");
  const expiry = (
    expiryRaw in SHARE_LINK_EXPIRIES ? expiryRaw : "never"
  ) as ShareLinkExpiry;
  const invitees = parseInviteeEmails(String(formData.get("invitees") ?? ""));
  let token: string;
  let invites: ReaderInvite[];
  try {
    ({ token, invites } = await createShareLink({
      userId: user.id,
      documentId,
      label: String(formData.get("label") ?? ""),
      password: String(formData.get("password") ?? ""),
      expiry,
      invitees,
    }));
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  const base = (process.env.OAUTH_ISSUER ?? SITE_URL).replace(/\/$/, "");
  const unsent = invites.filter((i) => !i.emailSent);
  backWith(handle, slug, {
    share_link: `${base}/s/${token}`,
    ...(invites.length ? { invited_readers: String(invites.length) } : {}),
    ...(unsent.length
      ? {
          reader_links: unsent.map((i) => `${i.email} ${i.readUrl}`).join("\n"),
          // They all failed the same way in practice; the first is enough to
          // word the fallback.
          email_reason: unsent[0].emailOutcome,
        }
      : {}),
  });
}

export async function revokeShareLinkAction(formData: FormData) {
  const user = await actor();
  const { handle, slug, documentId } = fields(formData);
  const linkId = String(formData.get("link_id") ?? "");
  try {
    await revokeShareLink(user.id, documentId, linkId);
  } catch (err) {
    backWith(handle, slug, { error: errMessage(err) });
  }
  backWith(handle, slug, {});
}
