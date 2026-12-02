"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { softDeleteDocument } from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";
import {
  addProjectMemberByHandle,
  changeProjectMemberRole,
  createDirectory,
  createProject,
  deleteDirectory,
  deleteProject,
  getProjectTree,
  moveDirectory,
  moveDocument,
  type ProjectMemberRole,
  removeProjectMember,
  renameDirectory,
  renameProject,
} from "@/lib/projects";
import { ensureLocalUser } from "@/lib/viewer";
import { browserTree } from "./tree-data";

const ROLES: ProjectMemberRole[] = ["editor", "commenter", "viewer"];

async function actor() {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  return user;
}

function backWith(path: string, params: Record<string, string>): never {
  const q = new URLSearchParams(params).toString();
  if (!q) redirect(path);
  // back_to may already carry a query (?dir=... on the project browser).
  redirect(`${path}${path.includes("?") ? "&" : "?"}${q}`);
}

function errMessage(err: unknown): string {
  return err instanceof ToolError ? err.message : "Something went wrong.";
}

// Where to land afterwards: the page whose form posted this (its own path
// travels in a hidden back_to field, defaulting to the dashboard — the
// project ledger).
function backTo(formData: FormData): string {
  const raw = String(formData.get("back_to") ?? "/dashboard");
  // Only same-site paths — never redirect to caller-supplied absolute URLs.
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/dashboard";
}

export async function createProjectAction(formData: FormData) {
  const user = await actor();
  const name = String(formData.get("name") ?? "");
  let projectId: string;
  try {
    const project = await createProject(user.id, name);
    projectId = project.id;
  } catch (err) {
    backWith("/dashboard", { error: errMessage(err) });
  }
  revalidatePath("/dashboard");
  redirect(`/projects/${projectId}`);
}

export async function renameProjectAction(formData: FormData) {
  const user = await actor();
  const projectId = String(formData.get("project_id") ?? "");
  const name = String(formData.get("name") ?? "");
  const back = backTo(formData);
  try {
    await renameProject(user.id, projectId, name);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function deleteProjectAction(formData: FormData) {
  const user = await actor();
  const projectId = String(formData.get("project_id") ?? "");
  try {
    await deleteProject(user.id, projectId);
  } catch (err) {
    backWith(`/projects/${projectId}`, { error: errMessage(err) });
  }
  revalidatePath("/dashboard");
  redirect("/dashboard");
}

export async function createDirectoryAction(formData: FormData) {
  const user = await actor();
  const projectId = String(formData.get("project_id") ?? "");
  const parentId = String(formData.get("parent_id") ?? "") || null;
  const name = String(formData.get("name") ?? "");
  const back = backTo(formData);
  try {
    await createDirectory(user.id, projectId, parentId, name);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function renameDirectoryAction(formData: FormData) {
  const user = await actor();
  const directoryId = String(formData.get("directory_id") ?? "");
  const name = String(formData.get("name") ?? "");
  const back = backTo(formData);
  try {
    await renameDirectory(user.id, directoryId, name);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function deleteDirectoryAction(formData: FormData) {
  const user = await actor();
  const directoryId = String(formData.get("directory_id") ?? "");
  const back = backTo(formData);
  try {
    await deleteDirectory(user.id, directoryId);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function deleteDocumentAction(formData: FormData) {
  const user = await actor();
  const documentId = String(formData.get("document_id") ?? "");
  const back = backTo(formData);
  try {
    await softDeleteDocument(user.id, documentId);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function moveDocumentAction(formData: FormData) {
  const user = await actor();
  const documentId = String(formData.get("document_id") ?? "");
  // Either separate fields, or a combined "projectId:directoryId" target —
  // the doc page's single destination select uses the combined form.
  let projectId = String(formData.get("target_project_id") ?? "");
  let directoryId = String(formData.get("target_directory_id") ?? "") || null;
  const combined = String(formData.get("target") ?? "");
  if (!projectId && combined.includes(":")) {
    const [p, d] = combined.split(":");
    projectId = p;
    directoryId = d || null;
  }
  const back = backTo(formData);
  try {
    await moveDocument(user.id, documentId, projectId, directoryId);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

// Drop handlers for the drag-and-drop browser: no redirect, so the client
// keeps its expansion state and refreshes in place. Errors return as data.
export async function dropMoveDocumentAction(input: {
  documentId: string;
  projectId: string;
  // Where the document came from, so a cross-project move refreshes the
  // source listing too.
  fromProjectId?: string;
  directoryId: string | null;
}): Promise<{ error?: string }> {
  const user = await ensureLocalUser();
  if (!user) return { error: "Sign in to move documents." };
  try {
    await moveDocument(
      user.id,
      input.documentId,
      input.projectId,
      input.directoryId,
    );
  } catch (err) {
    return { error: errMessage(err) };
  }
  revalidatePath(`/projects/${input.projectId}`);
  if (input.fromProjectId && input.fromProjectId !== input.projectId) {
    revalidatePath(`/projects/${input.fromProjectId}`);
  }
  return {};
}

export async function dropMoveDirectoryAction(input: {
  directoryId: string;
  newParentId: string | null;
  projectId: string;
}): Promise<{ error?: string }> {
  const user = await ensureLocalUser();
  if (!user) return { error: "Sign in to move directories." };
  try {
    await moveDirectory(user.id, input.directoryId, input.newParentId);
  } catch (err) {
    return { error: errMessage(err) };
  }
  revalidatePath(`/projects/${input.projectId}`);
  return {};
}

export async function addProjectMemberAction(formData: FormData) {
  const user = await actor();
  const projectId = String(formData.get("project_id") ?? "");
  const handle = String(formData.get("member_handle") ?? "")
    .trim()
    .replace(/^@/, "");
  const role = String(formData.get("role") ?? "") as ProjectMemberRole;
  const back = `/projects/${projectId}/share`;
  if (!handle || !ROLES.includes(role)) {
    backWith(back, { error: "Provide a handle and a role." });
  }
  try {
    await addProjectMemberByHandle(user.id, projectId, handle, role);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function changeProjectMemberRoleAction(formData: FormData) {
  const user = await actor();
  const projectId = String(formData.get("project_id") ?? "");
  const memberUserId = String(formData.get("member_user_id") ?? "");
  const role = String(formData.get("role") ?? "") as ProjectMemberRole;
  const back = `/projects/${projectId}/share`;
  if (!memberUserId || !ROLES.includes(role)) {
    backWith(back, { error: "Invalid role change." });
  }
  try {
    await changeProjectMemberRole(user.id, projectId, memberUserId, role);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

export async function removeProjectMemberAction(formData: FormData) {
  const user = await actor();
  const projectId = String(formData.get("project_id") ?? "");
  const memberUserId = String(formData.get("member_user_id") ?? "");
  const back = `/projects/${projectId}/share`;
  try {
    await removeProjectMember(user.id, projectId, memberUserId);
  } catch (err) {
    backWith(back, { error: errMessage(err) });
  }
  revalidatePath(back);
  backWith(back, {});
}

// The dashboard's file view loads a project's tree when it is first expanded
// (and again after a move), rather than every tree on every page load.
export async function loadProjectTreeAction(
  projectId: string,
): Promise<
  ({ error?: undefined } & ReturnType<typeof browserTree>) | { error: string }
> {
  const user = await ensureLocalUser();
  if (!user) return { error: "Sign in to view projects." };
  try {
    return browserTree(await getProjectTree(user.id, projectId));
  } catch (err) {
    return { error: errMessage(err) };
  }
}
