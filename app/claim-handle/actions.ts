"use server";

import { and, eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { documents, documentUrlHistory, users } from "@/lib/db/schema";
import { validateHandle } from "@/lib/handles";
import { violates } from "@/lib/projects";
import { ensureLocalUser } from "@/lib/viewer";

// A handle is chosen once, right after sign-up, and is permanent after that.
export async function claimHandle(
  _prev: { error: string | null },
  formData: FormData,
): Promise<{ error: string | null }> {
  const user = await ensureLocalUser();
  if (!user) {
    return { error: "You must be signed in." };
  }
  if (user.handleClaimedAt) {
    return { error: "Your handle is already set and can't be changed." };
  }

  const handle = String(formData.get("handle") ?? "")
    .trim()
    .toLowerCase();
  const validationError = validateHandle(handle);
  if (validationError) {
    return { error: validationError };
  }

  try {
    if (handle !== user.handle) {
      // Anything published (e.g. over MCP) before claiming lives under the
      // provisional handle; record redirects so those links keep working
      // (SPEC §3.3).
      const owned = await db
        .select({ id: documents.id, slug: documents.slug })
        .from(documents)
        .where(
          and(eq(documents.ownerId, user.id), isNull(documents.deletedAt)),
        );
      for (const doc of owned) {
        await db
          .insert(documentUrlHistory)
          .values({
            oldHandle: user.handle,
            oldSlug: doc.slug,
            documentId: doc.id,
          })
          .onConflictDoNothing();
      }
    }
    // The isNull guard makes the claim one-shot even under concurrent submits.
    const [claimed] = await db
      .update(users)
      .set({ handle, handleClaimedAt: new Date() })
      .where(and(eq(users.id, user.id), isNull(users.handleClaimedAt)))
      .returning({ id: users.id });
    if (!claimed) {
      return { error: "Your handle is already set and can't be changed." };
    }
  } catch (err) {
    if (violates(err, "users_handle_unique")) {
      return { error: "That handle is already taken." };
    }
    throw err;
  }

  redirect("/dashboard");
}
