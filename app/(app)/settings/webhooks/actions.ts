"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ToolError } from "@/lib/mcp/errors";
import { ensureLocalUser } from "@/lib/viewer";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  pauseWebhookEndpoint,
  resumeWebhookEndpoint,
  updateWebhookEndpoint,
} from "@/lib/webhooks";

const PAGE = "/settings/webhooks";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function actor() {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  return user;
}

function errMessage(err: unknown): string {
  return err instanceof ToolError ? err.message : "Something went wrong.";
}

export type CreateState = {
  error: string | null;
  // What was typed, so a refused URL stays in the field to fix.
  url?: string;
  // The signing secret, shown once: it travels only in this action's
  // response, never in a URL or a cookie.
  created: { url: string; secret: string } | null;
};

export async function createWebhookAction(
  _prev: CreateState,
  formData: FormData,
): Promise<CreateState> {
  const user = await actor();
  const url = String(formData.get("url") ?? "");
  try {
    const { endpoint, secret } = await createWebhookEndpoint({
      userId: user.id,
      url,
      eventTypes: formData.getAll("events").map(String),
      // None checked: every project.
      projectIds: formData.getAll("project_ids").map(String),
    });
    revalidatePath(PAGE);
    return { error: null, created: { url: endpoint.url, secret } };
  } catch (err) {
    return { error: errMessage(err), created: null, url };
  }
}

async function onEndpoint(
  formData: FormData,
  fn: (userId: string, endpointId: string) => Promise<unknown>,
) {
  const user = await actor();
  const id = String(formData.get("endpoint_id") ?? "");
  // Pause and resume can be pressed on the endpoint's own page; stay there.
  const back =
    formData.get("from") === "detail" && UUID.test(id) ? `${PAGE}/${id}` : PAGE;
  let error: string | null = null;
  try {
    await fn(user.id, id);
  } catch (err) {
    error = errMessage(err);
  }
  revalidatePath(PAGE);
  revalidatePath(back);
  redirect(error ? `${back}?error=${encodeURIComponent(error)}` : back);
}

export type EditState = { error: string | null; saved: boolean };

export async function updateWebhookAction(
  _prev: EditState,
  formData: FormData,
): Promise<EditState> {
  const user = await actor();
  const id = String(formData.get("endpoint_id") ?? "");
  try {
    await updateWebhookEndpoint({
      userId: user.id,
      endpointId: id,
      url: String(formData.get("url") ?? ""),
      eventTypes: formData.getAll("events").map(String),
      projectIds: formData.getAll("project_ids").map(String),
    });
  } catch (err) {
    return { error: errMessage(err), saved: false };
  }
  revalidatePath(PAGE);
  revalidatePath(`${PAGE}/${id}`);
  return { error: null, saved: true };
}

export async function pauseWebhookAction(formData: FormData) {
  await onEndpoint(formData, pauseWebhookEndpoint);
}

export async function resumeWebhookAction(formData: FormData) {
  await onEndpoint(formData, resumeWebhookEndpoint);
}

export async function deleteWebhookAction(formData: FormData) {
  await onEndpoint(formData, deleteWebhookEndpoint);
}
