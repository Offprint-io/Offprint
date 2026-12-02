import { and, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";
import { NotFoundView } from "@/app/components/not-found-view";
import { requireSignInFor } from "@/lib/access";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { urlsFor } from "@/lib/documents";
import { assertCan } from "@/lib/mcp/authz";
import { getViewerUserId } from "@/lib/viewer";

export const metadata: Metadata = { robots: { index: false, follow: false } };

// /d/{short_code}: the permanent URL that survives transfers, renames, and
// handle changes (SPEC §3.3) — redirects to the current canonical URL.
//
// Misses behave like the slug route (app/u/[handle]/[slug]): a guest is sent
// to sign in and returns here; a signed-in viewer gets <NotFoundView />.
// A missing and a private document look identical, so existence isn't leaked.
export default async function ShortCodePage({
  params,
}: {
  params: Promise<{ shortCode: string }>;
}) {
  const { shortCode } = await params;
  const returnTo = `/d/${encodeURIComponent(shortCode)}`;
  const [doc, viewerId] = await Promise.all([
    db.query.documents.findFirst({
      where: and(
        eq(documents.shortCode, shortCode),
        isNull(documents.deletedAt),
      ),
    }),
    getViewerUserId(),
  ]);

  // Redirecting reveals the canonical URL, so the read check happens first.
  const allowed = doc
    ? await assertCan(viewerId, doc.id, "read").then(
        () => true,
        () => false,
      )
    : false;
  if (!doc || !allowed) {
    requireSignInFor(viewerId, returnTo);
    return <NotFoundView />;
  }

  const { url } = await urlsFor(doc);
  permanentRedirect(url);
}
