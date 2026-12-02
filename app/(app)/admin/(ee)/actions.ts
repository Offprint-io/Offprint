"use server";

import { and } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  copyFor,
  FROM_NAME,
  isLifecycleKind,
  sendManual,
  unsubscribeUrl,
} from "@/ee/lib/lifecycle";
import {
  clearLimitOverride,
  grantPlan,
  revokePlanGrant,
  setLimitOverride,
} from "@/ee/lib/plan-admin";
import { isOverrideKey, isPlanId } from "@/ee/lib/plans";
import { getAdminUser } from "@/lib/admin";
import { users } from "@/lib/db/schema";
import { sendLifecycleEmail } from "@/lib/email";
import { finishSend, startSend } from "@/lib/email-events";

// Cloud edition admin actions: plan grants, limit overrides and product
// email sends. Every action re-checks the admin.

async function requireAdmin() {
  const admin = await getAdminUser();
  if (!admin) redirect("/");
  return admin;
}

// --- Plans: grants and per-account overrides (ee/lib/plan-admin.ts) ----------

function userPlanPage(userId: string) {
  return `/admin/users/${encodeURIComponent(userId)}`;
}

function parseExpiry(formData: FormData): Date | null {
  const raw = String(formData.get("expires_at") ?? "").trim();
  if (!raw) return null;
  const d = new Date(`${raw}T23:59:59Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function grantPlanAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") ?? "");
  const plan = String(formData.get("plan") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const back = userPlanPage(userId);
  if (!userId || !isPlanId(plan) || !reason) {
    redirect(
      `${back}?error=${encodeURIComponent("Pick a plan and give a reason.")}`,
    );
  }
  await grantPlan({
    userId,
    plan,
    reason,
    actorId: admin.id,
    expiresAt: parseExpiry(formData),
  });
  revalidatePath("/admin", "layout");
  redirect(back);
}

export async function revokePlanGrantAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") ?? "");
  if (userId) await revokePlanGrant({ userId, actorId: admin.id });
  revalidatePath("/admin", "layout");
  redirect(userPlanPage(userId));
}

export async function setLimitOverrideAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") ?? "");
  const key = String(formData.get("key") ?? "");
  const rawValue = String(formData.get("value") ?? "")
    .trim()
    .toLowerCase();
  const reason = String(formData.get("reason") ?? "").trim();
  const back = userPlanPage(userId);
  // Blank or "unlimited" = no limit; features take on/off or 1/0.
  let value: number | null;
  if (rawValue === "" || rawValue === "unlimited") value = null;
  else if (rawValue === "on" || rawValue === "yes") value = 1;
  else if (rawValue === "off" || rawValue === "no") value = 0;
  else value = Number.parseInt(rawValue, 10);
  if (
    !userId ||
    !isOverrideKey(key) ||
    !reason ||
    (value !== null && (Number.isNaN(value) || value < 0))
  ) {
    redirect(
      `${back}?error=${encodeURIComponent("Pick a limit, a value (a number, unlimited, on or off) and a reason.")}`,
    );
  }
  await setLimitOverride({
    userId,
    key,
    value,
    reason,
    actorId: admin.id,
    expiresAt: parseExpiry(formData),
  });
  revalidatePath("/admin", "layout");
  redirect(back);
}

export async function clearLimitOverrideAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") ?? "");
  const key = String(formData.get("key") ?? "");
  if (userId && key)
    await clearLimitOverride({ userId, key, actorId: admin.id });
  revalidatePath("/admin", "layout");
  redirect(userPlanPage(userId));
}

// Send one lifecycle email to the signed-in admin, through the live sender,
// so copy and deliverability can be checked. Logged with source 'test', so
// it shows in the send log but never counts as a send to a user.
export async function sendOutreachTestAction(formData: FormData) {
  const admin = await requireAdmin();
  const kind = String(formData.get("kind") ?? "");
  if (!isLifecycleKind(kind)) redirect("/admin/outreach");
  const copy = copyFor(kind, {
    handle: admin.handle,
    displayName: admin.displayName,
  });
  const subject = `[Test] ${copy.subject}`;
  const sendId = await startSend({
    userId: admin.id,
    toEmail: admin.email,
    kind,
    source: "test",
    sentBy: admin.id,
    subject,
  });
  const result = await sendLifecycleEmail({
    kind,
    to: admin.email,
    subject,
    content: copy.content,
    unsubscribeUrl: unsubscribeUrl(admin.id),
    fromName: FROM_NAME[kind],
  });
  await finishSend(sendId, result);
  const outcome = result.outcome;
  redirect(
    `/admin/outreach/emails/${encodeURIComponent(kind)}?test=${outcome}`,
  );
}

// Send one lifecycle email to the accounts an admin picked and reviewed on
// /admin/outreach/send. The recipients are re-checked at send time.
export async function sendManualOutreachAction(formData: FormData) {
  const admin = await requireAdmin();
  const kind = String(formData.get("kind") ?? "");
  if (!isLifecycleKind(kind) || formData.get("confirm") !== "1") {
    redirect("/admin/outreach/send");
  }
  const ids = formData
    .getAll("u")
    .map(String)
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const res = await sendManual({
    adminId: admin.id,
    kind,
    refs: ids,
    opts: {
      includePaid: formData.get("include_paid") === "1",
      allowRepeat: formData.get("allow_repeat") === "1",
    },
  });
  const summary = {
    kind,
    sent: res.results.filter((r) => r.outcome === "sent").map((r) => r.handle),
    failed: res.results
      .filter((r) => r.outcome !== "sent")
      .map((r) => [r.handle, r.outcome]),
    skipped: res.skipped.map((s) => [s.handle, s.reason]),
    unknown: res.unknown,
    stopped: res.stoppedEarly,
  };
  revalidatePath("/admin/outreach", "layout");
  redirect(
    `/admin/outreach/send?result=${Buffer.from(JSON.stringify(summary)).toString("base64url")}`,
  );
}
