"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { abuseReports } from "@/lib/db/schema";
import { getViewerUserId } from "@/lib/viewer";

const REASONS = new Set(["spam", "phishing", "malware", "harassment", "other"]);

// Report button (SPEC §8) — feeds the admin queue. Anonymous reports are
// accepted; the reporter id is recorded when signed in.
export async function reportDocument(formData: FormData) {
  const documentId = String(formData.get("document_id") ?? "");
  const backTo = String(formData.get("back_to") ?? "/");
  const reason = String(formData.get("reason") ?? "other");
  const detail = String(formData.get("detail") ?? "").slice(0, 2000);

  if (documentId) {
    await db.insert(abuseReports).values({
      documentId,
      reporterUserId: await getViewerUserId(),
      reason: REASONS.has(reason) ? reason : "other",
      detail: detail || null,
    });
  }
  redirect(`${backTo}?reported=1`);
}
