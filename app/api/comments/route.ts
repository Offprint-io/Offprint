import { type NextRequest, NextResponse } from "next/server";
import { createComment } from "@/lib/comments";
import { ToolError } from "@/lib/mcp/errors";
import { getViewerUserId } from "@/lib/viewer";

// The comment composer's endpoint. The doc page's sanctioned inline script
// posts here with Accept: application/json and swaps the page content in
// place (no full reload); without JavaScript the same form POST lands here
// and the 303 redirect reproduces the classic round-trip.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const backTo = String(form.get("back_to") ?? "/");
  const documentId = String(form.get("document_id") ?? "");
  const body = String(form.get("body") ?? "");
  const quote = String(form.get("quote") ?? "").trim();
  const position = Number.parseFloat(String(form.get("position") ?? ""));
  const wantsJson = req.headers.get("accept")?.includes("application/json");

  const respond = (ok: boolean, param: string, id?: string) => {
    if (wantsJson) {
      return NextResponse.json(
        { ok, error: ok ? undefined : param, comment_id: id },
        { status: ok ? 200 : 400 },
      );
    }
    // Page conventions: ?commented=1 drives the notice line, ?open= renders
    // the thread's card checked open, and #c-{id} is the card element.
    const suffix = ok && id ? `&open=${id}#c-${id}` : "";
    return NextResponse.redirect(
      new URL(`${backTo}?${param}${suffix}`, req.url),
      303,
    );
  };

  const viewerId = await getViewerUserId();
  if (!viewerId) return respond(false, "comment_error=signin");
  if (!quote) return respond(false, "comment_error=quote");

  try {
    const comment = await createComment({
      author: { userId: viewerId, kind: "human" },
      documentId,
      body,
      quote,
      positionHint: Number.isFinite(position) ? position : undefined,
    });
    return respond(true, "commented=1", comment.id);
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
