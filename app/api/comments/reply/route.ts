import { type NextRequest, NextResponse } from "next/server";
import { replyToComment } from "@/lib/comments";
import { ToolError } from "@/lib/mcp/errors";
import { getViewerUserId } from "@/lib/viewer";

// Reply endpoint, mirroring /api/comments: the members-only script posts
// with Accept: application/json and swaps the page in place (no reload, no
// jump to the card's fragment); without JavaScript the same form POST lands
// here and the 303 redirect reproduces the classic round-trip.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const backTo = String(form.get("back_to") ?? "/");
  const commentId = String(form.get("comment_id") ?? "");
  // Replies are flat, so comment_id is the root; thread_id names the card
  // the redirect should reopen when they ever differ.
  const threadId = String(form.get("thread_id") ?? "") || commentId;
  const body = String(form.get("body") ?? "");
  const wantsJson = req.headers.get("accept")?.includes("application/json");

  const respond = (ok: boolean, param: string, id?: string) => {
    if (wantsJson) {
      return NextResponse.json(
        { ok, error: ok ? undefined : param, comment_id: id },
        { status: ok ? 200 : 400 },
      );
    }
    const suffix = ok ? `&open=${threadId}#c-${threadId}` : "";
    return NextResponse.redirect(
      new URL(`${backTo}?${param}${suffix}`, req.url),
      303,
    );
  };

  const viewerId = await getViewerUserId();
  if (!viewerId) return respond(false, "comment_error=signin");

  try {
    const reply = await replyToComment({
      author: { userId: viewerId, kind: "human" },
      commentId,
      body,
    });
    return respond(true, "commented=1", reply.id);
  } catch (err) {
    if (err instanceof ToolError) {
      const param =
        err.code === "invalid_input"
          ? "comment_error=quote"
          : err.code === "quota_exceeded"
            ? "comment_error=quota"
            : "comment_error=forbidden";
      return respond(false, param);
    }
    throw err;
  }
}
