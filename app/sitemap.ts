import type { MetadataRoute } from "next";
import { isCloud } from "@/lib/edition";
import { indexablePath, listIndexableDocumentsSafe } from "@/lib/indexing";
import { SITE_URL } from "@/lib/site";

// Marketing pages, plus the site account's admin-flagged guides. Nothing any
// other user publishes ever belongs here.
//
// Rendered per request: these read the database over Neon's HTTP driver,
// and in a cached (ISR) route Next would also cache that fetch — so a
// regeneration after the admin toggle served the old guide list. The query
// is one small indexed lookup.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const guides = await listIndexableDocumentsSafe();
  return [
    { url: SITE_URL, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/connect`, changeFrequency: "monthly", priority: 0.9 },
    {
      url: `${SITE_URL}/for-agents`,
      changeFrequency: "monthly",
      priority: 0.9,
    },
    ...(isCloud()
      ? [
          {
            url: `${SITE_URL}/pricing`,
            changeFrequency: "monthly" as const,
            priority: 0.8,
          },
        ]
      : []),
    { url: `${SITE_URL}/faq`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/docs/api`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/guides`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${SITE_URL}/demo`, changeFrequency: "monthly", priority: 0.7 },
    ...guides.map((g) => ({
      url: `${SITE_URL}${indexablePath(g.slug)}`,
      lastModified: g.updatedAt,
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
    { url: `${SITE_URL}/terms`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${SITE_URL}/privacy`, changeFrequency: "yearly", priority: 0.2 },
  ];
}
