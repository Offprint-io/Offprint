"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { getAdminUser } from "@/lib/admin";
import { db } from "@/lib/db/client";
import { abuseReports, documents, users } from "@/lib/db/schema";
import { GUIDE_LISTING_PATHS, GUIDES_TAG } from "@/lib/indexing";
import { notifyIndexNow } from "@/lib/indexnow";
import { SITE_HANDLE } from "@/lib/site";

async function requireAdmin() {
  const admin = await getAdminUser();
  if (!admin) redirect("/");
  return admin;
}

// Only ever send an admin back to an admin page.
function backTo(formData: FormData, fallback: string) {
  const raw = String(formData.get("back_to") ?? "");
  return raw.startsWith("/admin") ? raw : fallback;
}

export async function resolveReportAction(formData: FormData) {
  const admin = await requireAdmin();
  const reportId = String(formData.get("report_id") ?? "");
  if (reportId) {
    await db
      .update(abuseReports)
      .set({ resolvedAt: new Date(), resolvedBy: admin.id })
      .where(eq(abuseReports.id, reportId));
  }
  revalidatePath("/admin", "layout");
  redirect("/admin/reports");
}

// The kill switch (SPEC §8): suspension blocks the user's sessions and their
// tokens (verifyAccessToken checks suspended_at), and their public documents
// stop rendering via the assertCan owner gate.
export async function suspendOwnerAction(formData: FormData) {
  const admin = await requireAdmin();
  const reportId = String(formData.get("report_id") ?? "");
  const ownerId = String(formData.get("owner_id") ?? "");
  if (ownerId && ownerId !== admin.id) {
    await db
      .update(users)
      .set({ suspendedAt: new Date() })
      .where(eq(users.id, ownerId));
  }
  if (reportId) {
    await db
      .update(abuseReports)
      .set({ resolvedAt: new Date(), resolvedBy: admin.id })
      .where(eq(abuseReports.id, reportId));
  }
  revalidatePath("/admin", "layout");
  redirect("/admin/reports");
}

// Suspend or restore an account from the users list. An admin can't suspend
// themselves (it would lock the panel out of its only operator).
export async function setUserSuspendedAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") ?? "");
  const suspend = formData.get("suspend") === "1";
  const back = backTo(formData, "/admin/users");
  if (!userId || userId === admin.id) redirect(back);
  await db
    .update(users)
    .set({ suspendedAt: suspend ? new Date() : null })
    .where(eq(users.id, userId));
  revalidatePath("/admin", "layout");
  redirect(back);
}

// Opt one of the site account's public documents into (or out of) search
// indexing (SPEC §1, lib/indexing.ts). Other accounts' documents are refused
// outright; robots.txt, the sitemap, llms.txt, and /guides regenerate immediately.
export async function setDocumentIndexableAction(formData: FormData) {
  await requireAdmin();
  const documentId = String(formData.get("document_id") ?? "");
  const indexable = formData.get("indexable") === "1";
  const back = backTo(formData, "/admin/documents");
  const [doc] = documentId
    ? await db
        .select({
          visibility: documents.visibility,
          slug: documents.slug,
          handle: users.handle,
        })
        .from(documents)
        .innerJoin(users, eq(documents.ownerId, users.id))
        .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
        .limit(1)
    : [];
  if (
    doc &&
    doc.handle === SITE_HANDLE &&
    (!indexable || doc.visibility === "public")
  ) {
    await db
      .update(documents)
      .set({ indexable })
      .where(eq(documents.id, documentId));
    updateTag(GUIDES_TAG);
    for (const path of GUIDE_LISTING_PATHS) revalidatePath(path);
    // Added or withdrawn: either way, have Bing and friends recrawl now.
    notifyIndexNow([`/@${SITE_HANDLE}/${doc.slug}`, "/guides"]);
    revalidatePath("/admin", "layout");
  }
  redirect(back);
}
