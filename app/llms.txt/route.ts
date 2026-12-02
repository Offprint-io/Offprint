import { indexablePath, listIndexableDocumentsSafe } from "@/lib/indexing";
import { llmsBase } from "@/lib/llms";
import { SITE_URL } from "@/lib/site";

// Rendered per request: these read the database over Neon's HTTP driver,
// and in a cached (ISR) route Next would also cache that fetch — so a
// regeneration after the admin toggle served the old guide list. The query
// is one small indexed lookup.
export const dynamic = "force-dynamic";

export async function GET() {
  const guides = await listIndexableDocumentsSafe();
  const list = guides.length
    ? `\n## Guides\n\n${guides
        .map((g) => `- [${g.title}](${SITE_URL}${indexablePath(g.slug)})`)
        .join("\n")}\n`
    : "";
  return new Response(llmsBase() + list, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
