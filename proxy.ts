import { clerkMiddleware } from "@clerk/nextjs/server";
import {
  type NextFetchEvent,
  type NextRequest,
  NextResponse,
} from "next/server";
import { COMMENT_SELECT_HASH } from "@/lib/comment-script";
import { LEGACY_HOSTS, SITE_HANDLE, SITE_URL } from "@/lib/site";

// The read view stays script-free for guests (SPEC §8): server-rendered HTML
// only, and Next's runtime bundles remain blocked so the page never hydrates.
// The single hash below admits exactly one inline script — the selection→
// comment composer — which is rendered only for signed-in readers holding the
// comment capability. style-src needs 'unsafe-inline' for Shiki's highlight
// spans — user-supplied style attributes are already stripped by the
// sanitizer, so inline styles here are exclusively renderer-generated.
const DOC_CSP = `default-src 'none'; script-src '${COMMENT_SELECT_HASH}'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'`;

const withClerk = clerkMiddleware(async (auth, req) => {
  const { pathname } = req.nextUrl;

  // Signed-in visitors live in the control panel; the landing is for guests.
  // Deciding here keeps the landing page itself free of per-user logic.
  if (pathname === "/" && (await auth()).userId) {
    return NextResponse.redirect(new URL("/dashboard", req.url));
  }

  // /admin must look like a page that doesn't exist. Signed-in non-admins
  // already get notFound() from its layout, but signed-out visitors would hit
  // the (app) layout's sign-in redirect first, which gives the route away.
  // Rewriting to an unrouted path serves the ordinary 404.
  if (
    (pathname === "/admin" || pathname.startsWith("/admin/")) &&
    !(await auth()).userId
  ) {
    return NextResponse.rewrite(new URL("/__not-found", req.url));
  }

  // /@handle/... is served by app/u/[handle]/... — Next.js reserves the
  // @folder convention for parallel-route slots, and a root-level [handle]
  // segment would conflict with the [transport] MCP route.
  if (pathname.startsWith("/@")) {
    const url = req.nextUrl.clone();
    url.pathname = `/u/${pathname.slice(2)}`;
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-offprint-reading", "1");
    const res = NextResponse.rewrite(url, {
      request: { headers: requestHeaders },
    });
    res.headers.set("Content-Security-Policy", DOC_CSP);
    // The site account's document pages decide indexing per document in
    // their robots meta (lib/indexing.ts) — this blanket header can't consult
    // the database. Every other reading surface stays noindex here too.
    if (!SITE_DOCUMENT_PAGE.test(pathname)) {
      res.headers.set("X-Robots-Tag", "noindex, nofollow");
    }
    return res;
  }

  // Share links (/s/<token>) are reading surfaces too: script-free, never
  // indexed, no analytics, and no Referer carrying the token off-site.
  if (pathname.startsWith("/s/")) {
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-offprint-reading", "1");
    requestHeaders.set("x-offprint-no-analytics", "1");
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("Content-Security-Policy", DOC_CSP);
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }

  // The internal path must not become a second public URL for the same doc.
  if (pathname.startsWith("/u/")) {
    const url = req.nextUrl.clone();
    url.pathname = `/@${pathname.slice(3)}`;
    return NextResponse.redirect(url, 308);
  }

  if (pathname.startsWith("/d/")) {
    const res = NextResponse.next();
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }

  // The Google tag reports the full URL, so it must not load on pages whose
  // address carries a secret: invite tokens, OAuth requests (state, PKCE
  // challenge), and sign-in returns to a private document (redirect_url holds
  // its unguessable slug). layout.tsx reads this header.
  if (
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/oauth/") ||
    req.nextUrl.searchParams.has("redirect_url")
  ) {
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-offprint-no-analytics", "1");
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  return undefined;
});

// A document page (not its history or share pages) on the site account.
const SITE_DOCUMENT_PAGE = new RegExp(`^/@${SITE_HANDLE}/[^/]+$`);

// Machine endpoints agents connected before the move to offprint.io still
// call on offprint.sh. A redirect would break them: clients drop the
// Authorization header when following a cross-origin redirect.
const LEGACY_API_PATHS = [
  "/mcp",
  "/oauth/token",
  "/oauth/register",
  "/oauth/revoke",
  "/.well-known/",
  "/api/webhooks/",
];

export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const host = req.headers.get("host");
  if (host && LEGACY_HOSTS.has(host)) {
    const { pathname, search } = req.nextUrl;
    // Clerk is skipped on the old host: its keys belong to offprint.io, and
    // none of these endpoints read a Clerk session.
    if (LEGACY_API_PATHS.some((p) => pathname.startsWith(p))) {
      return NextResponse.next();
    }
    // Everything a browser opens — pages, document links, /d/ short links,
    // the OAuth consent page — moves to the same path on offprint.io.
    return NextResponse.redirect(new URL(pathname + search, SITE_URL), 308);
  }
  return withClerk(req, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|mp4|webm|vtt)).*)",
    "/(api|trpc)(.*)",
  ],
};
