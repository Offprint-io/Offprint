import { type NextRequest, NextResponse } from "next/server";
import { resolveComment } from "@/lib/comments";
import { ToolError } from "@/lib/mcp/errors";
import { getViewerUserId } from "@/lib/viewer";

// Resolve endpoint, mirroring /api/comments: the members-only script posts
// with Accept: application/json and swaps the page in place (no reload);
// without JavaScript the same form POST lands here and the 303 redirect
// reproduces the classic round-trip.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const backTo = String(form.get("back_to") ?? "/");
  const commentId = String(form.get("comment_id") ?? "");
  const wantsJson = req.headers.get("accept")?.includes("application/json");

  const respond = (ok: boolean, param: string) => {
    if (wantsJson) {
      return NextResponse.json(
        { ok, error: ok ? undefined : param },
        { status: ok ? 200 : 400 },
      );
    }
    return NextResponse.redirect(new URL(`${backTo}?${param}`, req.url), 303);
  };

  const viewerId = await getViewerUserId();
  if (!viewerId) return respond(false, "comment_error=signin");

  try {
    await resolveComment({ userId: viewerId, kind: "human", commentId });
    return respond(true, "resolved=1");
  } catch (err) {
    if (err instanceof ToolError) {
      return respond(false, "comment_error=forbidden");
    }
    throw err;
  }
}
