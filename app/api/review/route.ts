import { type NextRequest, NextResponse } from "next/server";
import { ToolError } from "@/lib/mcp/errors";
import {
  disableReview,
  recordReviewDecision,
  requestReview,
} from "@/lib/reviews";
import { getViewerUserId } from "@/lib/viewer";

// The review forms on a document page: request review, approve, request
// changes, and the owner's opt-out. Plain form POSTs (the read view ships no
// JavaScript to guests), answered with a 303 back to the page carrying the
// outcome, like the share-link routes. Permissions are assertCan's, inside
// lib/reviews.ts.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const backTo = safeBack(String(form.get("back_to") ?? "/"));
  const documentId = String(form.get("document_id") ?? "");
  const intent = String(form.get("intent") ?? "");
  const note = String(form.get("note") ?? "");
  const revision = Number.parseInt(String(form.get("revision") ?? ""), 10);

  const back = (param: string) =>
    NextResponse.redirect(new URL(`${backTo}?${param}#review`, req.url), 303);

  const viewerId = await getViewerUserId();
  if (!viewerId) return back("review_error=signin");
  const human = { userId: viewerId, kind: "human" as const };

  try {
    switch (intent) {
      case "request":
        await requestReview({ requester: human, documentId });
        return back("review=requested");
      case "approve":
      case "changes":
        await recordReviewDecision({
          reviewer: human,
          documentId,
          decision: intent === "approve" ? "approved" : "changes_requested",
          note,
          // The revision the reviewer had on screen: a decision never lands
          // on text they didn't see.
          revision: Number.isFinite(revision) ? revision : undefined,
        });
        return back(
          intent === "approve" ? "review=approved" : "review=changes",
        );
      case "off":
        await disableReview({ userId: viewerId, documentId });
        return back("review=off");
      default:
        return back("review_error=invalid");
    }
  } catch (err) {
    if (err instanceof ToolError) {
      const param =
        err.code === "revision_conflict"
          ? "review_error=stale"
          : err.code === "invalid_input"
            ? intent === "changes" && !note.trim()
              ? "review_error=note"
              : "review_error=state"
            : err.extra.upgrade_url
              ? "review_error=plan"
              : "review_error=forbidden";
      return back(param);
    }
    throw err;
  }
}

// Only ever back to a path on this site.
function safeBack(value: string): string {
  return value.startsWith("/") && !value.startsWith("//") ? value : "/";
}
