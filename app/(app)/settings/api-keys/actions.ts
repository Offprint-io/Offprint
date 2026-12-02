"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ToolError } from "@/lib/mcp/errors";
import { readRestrictionForm } from "@/lib/oauth/restriction-form";
import {
  createPersonalToken,
  DEFAULT_EXPIRY,
  type ExpiryChoice,
  neverExpires,
  revokePersonalToken,
} from "@/lib/personal-tokens";
import { ensureLocalUser } from "@/lib/viewer";

export type KeyFormState = {
  error: string | null;
  created: { label: string; token: string; expiresAt: string | null } | null;
};

// Create a personal access token. The secret is returned once and never
// stored; only its hash is.
export async function createApiKeyAction(
  _prev: KeyFormState,
  formData: FormData,
): Promise<KeyFormState> {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const label = String(formData.get("label") ?? "");
  const expiry = String(formData.get("expiry") ?? DEFAULT_EXPIRY);
  const { restriction, scopes } = await readRestrictionForm(formData);
  try {
    const made = await createPersonalToken({
      userId: user.id,
      label,
      expiry: expiry as ExpiryChoice,
      scopes,
      restriction,
    });
    revalidatePath("/settings/api-keys");
    return {
      error: null,
      created: {
        label: label.trim(),
        token: made.token,
        expiresAt: neverExpires(made.expiresAt)
          ? null
          : made.expiresAt.toISOString().slice(0, 10),
      },
    };
  } catch (err) {
    if (err instanceof ToolError) return { error: err.message, created: null };
    throw err;
  }
}

export async function revokeApiKeyAction(formData: FormData) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  await revokePersonalToken(user.id, String(formData.get("key_id") ?? ""));
  revalidatePath("/settings/api-keys");
  redirect("/settings/api-keys");
}
