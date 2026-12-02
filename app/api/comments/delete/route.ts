import { type NextRequest, NextResponse } from "next/server";
import { deleteComment } from "@/lib/comments";
import { ToolError } from "@/lib/mcp/errors";
import { getViewerUserId } from "@/lib/viewer";

// Delete endpoint, mirroring /api/comments/resolve: JSON mode for the
// members-only script's in-place swap, 303 redirect for the no-JS form.
// Deleting a thread root removes its anchor (the highlight disappears);
// comments with replies are refused upstream, never silently cascaded.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const backTo = String(form.get("back_to") ?? "/");
  const commentId = String(form.get("comment_id") ?? "");
  const threadId = String(form.get("thread_id") ?? "");
  const wantsJson = req.headers.get("accept")?.includes("application/json");

  const respond = (ok: boolean, param: string) => {
    if (wantsJson) {
      return NextResponse.json(
        { ok, error: ok ? undefined : param },
        { status: ok ? 200 : 400 },
      );
    }
    // A deleted reply reopens its thread; a deleted root has no card left.
    const suffix = ok && threadId ? `&open=${threadId}#c-${threadId}` : "";
    return NextResponse.redirect(
      new URL(`${backTo}?${param}${suffix}`, req.url),
      303,
    );
  };

  const viewerId = await getViewerUserId();
  if (!viewerId) return respond(false, "comment_error=signin");

  try {
    await deleteComment({ userId: viewerId, commentId });
    return respond(true, "deleted=1");
  } catch (err) {
    if (err instanceof ToolError) {
      return respond(
        false,
        err.code === "invalid_input"
          ? "comment_error=has_replies"
          : "comment_error=forbidden",
      );
    }
    throw err;
  }
}
