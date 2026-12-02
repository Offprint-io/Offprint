import type { MetadataRoute } from "next";
import { indexablePath, listIndexableDocumentsSafe } from "@/lib/indexing";
import { SITE_URL } from "@/lib/site";

// Documents are not an SEO surface (SPEC §1): public means unlisted, never
// indexed. Only our own marketing pages are crawlable — everything users
// publish or own stays out. Reading pages also carry X-Robots-Tag: noindex
// (proxy.ts) and a robots meta, so a stray inbound link can't surface one.
// The exception is the site account's admin-flagged guides (lib/indexing.ts):
// each gets an Allow for its path and everything under it, which outranks
// the broader /@ Disallow. A prefix, not an exact match: the guide's own
// links (?changes=on, /history) must be fetchable so crawlers see their
// canonical / noindex instead of reporting them blocked.
// /sign-in and /sign-up are deliberately absent: they carry a noindex meta,
// which crawlers can only honour if they're allowed to fetch the page.
// /admin is absent too, so robots.txt doesn't advertise it: its layout
// 404s non-admins and every admin page is noindex.
const PRIVATE_PATHS = [
  "/@",
  "/u/",
  "/d/",
  "/s/",
  "/mcp",
  "/oauth/",
  "/invite/",
  "/api/",
  "/dashboard",
  "/projects",
  "/agents",
  "/settings",
  "/claim-handle",
  "/consent",
  "/theme",
];

// Rendered per request: these read the database over Neon's HTTP driver,
// and in a cached (ISR) route Next would also cache that fetch — so a
// regeneration after the admin toggle served the old guide list. The query
// is one small indexed lookup.
export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const guides = await listIndexableDocumentsSafe();
  return {
    rules: {
      userAgent: "*",
      allow: ["/", ...guides.map((g) => indexablePath(g.slug))],
      disallow: PRIVATE_PATHS,
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
