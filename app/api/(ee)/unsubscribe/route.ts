import type { NextRequest } from "next/server";
import { setMarketingOptOut, verifyUnsubscribe } from "@/ee/lib/lifecycle";
import { isCloud } from "@/lib/edition";

// One-click unsubscribe from product emails (RFC 8058). Mail clients POST
// here from the List-Unsubscribe header with no further confirmation; a
// person clicking the footer link arrives by GET and confirms with a button,
// so link scanners that prefetch URLs can't unsubscribe anyone.

function params(req: NextRequest) {
  const u = req.nextUrl.searchParams.get("u") ?? "";
  const t = req.nextUrl.searchParams.get("t") ?? "";
  return { u, t, ok: verifyUnsubscribe(u, t) };
}

const page = (body: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Product emails · Offprint</title></head><body style="font-family:Georgia,serif;max-width:32rem;margin:4rem auto;padding:0 1.25rem;color:#253031;line-height:1.6">${body}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

export async function GET(req: NextRequest) {
  if (!isCloud()) return new Response("not found", { status: 404 });
  const { u, t, ok } = params(req);
  if (!ok) {
    return page(
      "<h1>That link doesn't work</h1><p>It may have been cut short. You can turn product emails off in Settings on Offprint.</p>",
    );
  }
  const action = `/api/unsubscribe?u=${encodeURIComponent(u)}&amp;t=${encodeURIComponent(t)}`;
  return page(
    `<h1>Stop product emails?</h1><p>You'll stop getting getting-started tips and plan suggestions. Comment, invite and review notifications are not affected.</p><form method="post" action="${action}"><button type="submit" style="font:inherit;padding:.6rem 1.2rem;cursor:pointer">Unsubscribe</button></form>`,
  );
}

export async function POST(req: NextRequest) {
  if (!isCloud()) return new Response("not found", { status: 404 });
  const { u, ok } = params(req);
  if (!ok) return new Response("invalid link", { status: 400 });
  await setMarketingOptOut(u, true);
  return page(
    "<h1>You're unsubscribed</h1><p>Offprint won't send you product emails. You can turn them back on in Settings.</p>",
  );
}
