"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { setMarketingOptOut } from "@/ee/lib/lifecycle";
import { ensureLocalUser } from "@/lib/viewer";

export async function setProductEmailsAction(formData: FormData) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  await setMarketingOptOut(user.id, formData.get("enabled") !== "1");
  revalidatePath("/settings");
}
