"use server";

import { redirect } from "next/navigation";
import {
  billingEnabled,
  createCheckoutUrl,
  createPortalUrl,
  liveSubscriptionFor,
} from "@/ee/lib/billing";
import { ensureLocalUser } from "@/lib/viewer";

function back(error: string): never {
  redirect(`/settings/billing?error=${encodeURIComponent(error)}`);
}

// Start a Pro checkout. An account that already has a live subscription goes
// to the portal instead, so nobody ends up paying twice.
export async function startCheckoutAction(formData: FormData) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  if (!billingEnabled()) back("Billing isn't enabled yet.");
  const interval = formData.get("interval") === "year" ? "year" : "month";
  let url: string;
  try {
    url = (await liveSubscriptionFor(user.id))
      ? await createPortalUrl(user.id)
      : await createCheckoutUrl(user.id, "pro", interval);
  } catch (err) {
    console.error("checkout failed", err);
    back("Checkout couldn't start. Try again in a moment.");
  }
  redirect(url);
}

export async function openPortalAction() {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  if (!billingEnabled()) back("Billing isn't enabled yet.");
  let url: string;
  try {
    url = await createPortalUrl(user.id);
  } catch (err) {
    console.error("portal failed", err);
    back("Billing settings couldn't open. Try again in a moment.");
  }
  redirect(url);
}
