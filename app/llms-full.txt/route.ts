import { listGuidesCached } from "@/lib/indexing";
import { llmsBase } from "@/lib/llms";
import { SITE_URL } from "@/lib/site";

// /llms-full.txt: the /llms.txt brief followed by every indexed guide in full,
// so an answer engine can take in the whole of Offprint's documentation in
// one fetch. The guide list itself is cached (listGuidesCached, tag "guides").
// Rendered per request: these read the database over Neon's HTTP driver,
// and in a cached (ISR) route Next would also cache that fetch — so a
// regeneration after the admin toggle served the old guide list. The query
// is one small indexed lookup.
export const dynamic = "force-dynamic";

export async function GET() {
  const guides = await listGuidesCached();
  const body = guides
    .map(
      (g) =>
        `\n---\n\n# ${g.title}\n\nSource: ${SITE_URL}${g.path}\nUpdated: ${g.updatedAt.toISOString().slice(0, 10)}\n\n${g.markdown.trim()}\n`,
    )
    .join("");
  return new Response(llmsBase() + body, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
