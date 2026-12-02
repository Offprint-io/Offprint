import { and, desc, eq, isNull } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { db } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { getDocumentContent } from "@/lib/documents";
import { markdownExcerpt } from "@/lib/markdown/excerpt";
import { SITE_HANDLE } from "@/lib/site";

// Documents are not an SEO surface (SPEC §1) — with one exception: Offprint's
// own account (SITE_HANDLE, a reserved handle nobody can claim) may publish
// guides that an admin opts into search indexing. The flag alone is never
// enough: the document must also still be public, live, and owned by that
// account, so making one private or deleting it takes it out of search
// without anyone remembering to clear the flag.
export function isIndexable(
  doc: { indexable: boolean; visibility: string; deletedAt: Date | null },
  ownerHandle: string,
): boolean {
  return (
    doc.indexable &&
    doc.visibility === "public" &&
    doc.deletedAt === null &&
    ownerHandle === SITE_HANDLE
  );
}

export function indexablePath(slug: string) {
  return `/@${SITE_HANDLE}/${slug}`;
}

// Everything robots.txt, the sitemap, and llms.txt advertise.
export async function listIndexableDocuments() {
  return db
    .select({
      id: documents.id,
      slug: documents.slug,
      title: documents.title,
      createdAt: documents.createdAt,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .innerJoin(users, eq(documents.ownerId, users.id))
    .where(
      and(
        eq(users.handle, SITE_HANDLE),
        isNull(users.suspendedAt),
        isNull(users.deletedAt),
        eq(documents.indexable, true),
        eq(documents.visibility, "public"),
        isNull(documents.deletedAt),
      ),
    )
    .orderBy(desc(documents.updatedAt));
}

// For the metadata routes: a database hiccup (or a build without one) must
// degrade to "advertise nothing extra", never fail robots.txt or the sitemap.
// cache(): a page that lists guides and links related ones asks once.
export const listIndexableDocumentsSafe = cache(async () => {
  try {
    return await listIndexableDocuments();
  } catch {
    return [];
  }
});

// The guides with their current Markdown — for the /guides index (excerpts)
// and /llms-full.txt (full text). Read as a guest: these are public by
// definition, and a guide that fails to load is skipped, not fatal.
export async function listGuidesWithContent() {
  const guides = await listIndexableDocumentsSafe();
  const loaded = await Promise.all(
    guides.map(async (g) => {
      try {
        const { content } = await getDocumentContent(null, g.id);
        return {
          ...g,
          path: indexablePath(g.slug),
          markdown: content,
          excerpt: markdownExcerpt(content),
        };
      } catch {
        return null;
      }
    }),
  );
  return loaded.filter((g) => g !== null);
}

// The same, cached across requests: /guides renders per request (the root
// layout reads cookies), so this keeps it from re-reading every guide each
// time. Tagged so the admin toggle can refresh it at once (updateTag).
// unstable_cache round-trips through JSON, so dates come back as strings.
export const GUIDES_TAG = "guides";

export async function listGuidesCached() {
  const guides = await unstable_cache(listGuidesWithContent, ["guides"], {
    revalidate: 3600,
    tags: [GUIDES_TAG],
  })();
  return guides.map((g) => ({
    ...g,
    createdAt: new Date(g.createdAt),
    updatedAt: new Date(g.updatedAt),
  }));
}

// Paths whose cached copies list guides; the admin toggle refreshes them.
export const GUIDE_LISTING_PATHS = [
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/llms-full.txt",
  "/guides",
];
