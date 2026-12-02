"use server";

import { redirect } from "next/navigation";
import { reopenComment } from "@/lib/comments";
import { ToolError } from "@/lib/mcp/errors";
import { getViewerUserId } from "@/lib/viewer";

// Comment forms work without JavaScript for reply/resolve (document routes
// ship none to guests), so outcomes travel as query parameters and render
// server-side. New comments arrive from the selection composer.

function backWith(backTo: string, param: string): never {
  redirect(`${backTo}?${param}`);
}

async function requireViewer(backTo: string): Promise<string> {
  const viewerId = await getViewerUserId();
  if (!viewerId) backWith(backTo, "comment_error=signin");
  return viewerId;
}

function handleToolError(err: unknown, backTo: string): never {
  if (err instanceof ToolError) {
    const param =
      err.code === "invalid_input"
        ? "comment_error=quote"
        : err.code === "quota_exceeded"
          ? "comment_error=quota"
          : "comment_error=forbidden";
    backWith(backTo, param);
  }
  throw err;
}

// New comments, replies, and resolves post to /api/comments* (each serves
// the script's JSON mode plus a no-JS redirect) — only reopen remains a
// server action here.

export async function reopenCommentAction(formData: FormData) {
  const backTo = String(formData.get("back_to") ?? "/");
  const commentId = String(formData.get("comment_id") ?? "");
  const viewerId = await requireViewer(backTo);

  try {
    await reopenComment({ userId: viewerId, commentId });
  } catch (err) {
    handleToolError(err, backTo);
  }
  backWith(backTo, "reopened=1");
}
