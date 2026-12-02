"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { oauthTokens } from "@/lib/db/schema";
import { renameConnectedClient } from "@/lib/oauth/tokens";
import { ensureLocalUser } from "@/lib/viewer";

// Disconnect an agent: revoke every live token this user granted the client.
export async function revokeClientAction(formData: FormData) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const clientRowId = String(formData.get("client_row_id") ?? "");
  if (clientRowId) {
    await db
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(oauthTokens.userId, user.id),
          eq(oauthTokens.clientId, clientRowId),
          isNull(oauthTokens.revokedAt),
        ),
      );
  }
  revalidatePath("/agents");
  redirect("/agents");
}

// Give a connected agent a name of your own (blank restores the original).
export async function renameClientAction(formData: FormData) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const result = await renameConnectedClient({
    userId: user.id,
    clientRowId: String(formData.get("client_row_id") ?? ""),
    name: String(formData.get("name") ?? ""),
  });
  revalidatePath("/agents");
  redirect(result.ok ? "/agents" : "/agents?rename_error=length");
}
