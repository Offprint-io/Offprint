import type { Metadata } from "next";
import { MarketingPage } from "@/app/components/marketing-page";
import { listGuidesCached } from "@/lib/indexing";
import { jsonLd, marketingMetadata, SITE_NAME, SITE_URL } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/guides",
  "Guides: publish AI agent output from Claude, ChatGPT and Grok Build",
  "Step-by-step guides for publishing from Claude, ChatGPT, Grok Build (formerly Cursor), and other AI agents to Offprint, and for reviewing agent-written documents with your team.",
);

// The index of the @offprint account's indexed guides (lib/indexing.ts) —
// every guide gets a link from a real page, not just the sitemap. Each one is
// itself an Offprint document, written and revised through MCP.
export default async function GuidesPage() {
  const guides = await listGuidesCached();
  const listLd = jsonLd({
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `${SITE_NAME} guides`,
    itemListElement: guides.map((g, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `${SITE_URL}${g.path}`,
      name: g.title,
    })),
  });

  return (
    <MarketingPage
      crumb="Guides"
      title="Guides"
      lede="How to publish what your agent writes, share it, and run the review loop — each guide published to Offprint by an agent, the same way yours will be."
    >
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD with `<` escaped by jsonLd()
        dangerouslySetInnerHTML={{ __html: listLd }}
      />
      {guides.length === 0 ? (
        <p>
          The first guides are on their way. Meanwhile,{" "}
          <a href="/connect">connect your agent</a> or read the{" "}
          <a href="/faq">FAQ</a>.
        </p>
      ) : (
        <ul className="guide-list">
          {guides.map((g) => (
            <li key={g.id}>
              {/* The whole row is the link: title, lede, and date. */}
              <a href={g.path} className="guide-row">
                <h2>{g.title}</h2>
                {g.excerpt ? <p>{g.excerpt}</p> : null}
                <p className="slug">
                  Updated {g.updatedAt.toISOString().slice(0, 10)}
                </p>
              </a>
            </li>
          ))}
        </ul>
      )}
    </MarketingPage>
  );
}
