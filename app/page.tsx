import type { Metadata } from "next";
import { WatchDemoButton } from "@/app/components/demo-video";
import { GitHubLink } from "@/app/components/github-link";
import { TopBar } from "@/app/components/top-bar";
import { indexablePath, listIndexableDocumentsSafe } from "@/lib/indexing";
import {
  OPEN_GRAPH_BASE,
  SITE_DESCRIPTION,
  SITE_HOST,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
} from "@/lib/site";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  openGraph: {
    ...OPEN_GRAPH_BASE,
    url: "/",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

// Structured data for search engines and answer engines: what Offprint is,
// who makes it, and what it costs. `<` is escaped per the Next JSON-LD guide.
const JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: SITE_NAME,
      url: SITE_URL,
      logo: `${SITE_URL}/favicon.ico`,
    },
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: SITE_NAME,
      alternateName: [SITE_HOST, "Off Print"],
      url: SITE_URL,
      publisher: { "@id": `${SITE_URL}/#organization` },
    },
    {
      "@type": "SoftwareApplication",
      name: SITE_NAME,
      url: SITE_URL,
      applicationCategory: "BusinessApplication",
      applicationSubCategory:
        "Document publishing and review for AI agents (MCP server)",
      operatingSystem: "Web",
      description: SITE_DESCRIPTION,
      featureList: [
        "Publish Markdown documents from any MCP client (Claude, ChatGPT, Grok Build, Zed)",
        "Inline comments that agents can read, reply to, and resolve",
        "Show changes: each revision's additions highlighted and removals struck through inline, or before and after side by side",
        "Every revision records its author: which agent, client, and session",
        "Standard OAuth sign-in, approved by the user in the browser",
        "Unlisted public links and permanent short links",
      ],
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
        description: "Free account with unlisted public documents",
      },
      publisher: { "@id": `${SITE_URL}/#organization` },
    },
  ],
}).replace(/</g, "\\u003c");

// The hand-drawn proof marks. Authored SVG, drawn in by CSS on load.
// The editor's query: a wavy underline in the HUMAN's blue — doubtful matter
// flagged for the margin, where "who wrote this?" awaits the record's answer.
function QueryUnderline() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 300 20"
      preserveAspectRatio="none"
      className="pointer-events-none absolute -bottom-2 left-0 h-3.5 w-full"
      fill="none"
    >
      <path
        className="anim-mark"
        style={{ "--mark-length": 330, "--mark-delay": "500ms" } as never}
        d="M 6 10 C 24 2 40 18 58 10 C 76 2 92 18 110 10 C 128 2 144 18 162 10 C 180 2 196 18 214 10 C 232 2 248 18 266 10 C 278 5 288 8 294 10"
        stroke="var(--human)"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

// The editor's query on the vignette: a short wavy pencil line under the
// passage in question, drawn in the human's slate.
function MiniQuery() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 160 14"
      preserveAspectRatio="none"
      className="pointer-events-none absolute top-[7px] left-0 h-3 w-[68%]"
      fill="none"
    >
      <path
        className="anim-mark"
        style={{ "--mark-length": 180, "--mark-delay": "2300ms" } as never}
        d="M 4 7 C 16 1 28 13 40 7 C 52 1 64 13 76 7 C 88 1 100 13 112 7 C 124 1 136 13 148 7 C 152 5 155 6 157 7"
        stroke="var(--human)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

// The resolving tick the human pencils onto their own note once the agent's
// correction lands.
function MiniTick() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 18 16"
      className="inline-block h-3 w-3.5 shrink-0"
      fill="none"
    >
      <path
        className="anim-mark"
        style={{ "--mark-length": 30, "--mark-delay": "4300ms" } as never}
        d="M 2 9.5 C 4.5 11 6 12.5 7 14 C 9 9.5 12.5 4.5 16 2"
        stroke="var(--human)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// The review loop in miniature: an agent sets the matter and stamps rev 1,
// the editor queries a passage, the agent answers with a new line and rev 2,
// and the query is ticked off — the product's whole story, then it rests.
function GalleyVignette() {
  const line = (delay: string, extra: string) => (
    <div
      className={`anim-line h-[4px] bg-ink/70 ${extra}`}
      style={{ "--mark-delay": delay } as never}
    />
  );
  return (
    <div>
      <div className="card relative p-6 pb-7">
        {/* Every write is a numbered revision with its author's mark: rev 1
            beside the title, rev 2 beside the answer it set. */}
        <span
          className="mark mark-agent anim-stamp absolute top-4 right-4"
          style={{ "--mark-delay": "1500ms" } as never}
        >
          Rev 1 · agent
        </span>
        <span
          className="mark mark-agent anim-stamp absolute right-4 bottom-5"
          style={{ "--mark-delay": "3600ms" } as never}
        >
          Rev 2 · agent
        </span>
        {/* The agent sets the matter. */}
        <div
          className="anim-line h-[7px] w-2/5 bg-ink"
          style={{ "--mark-delay": "300ms" } as never}
        />
        {line("600ms", "mt-12 w-full")}
        {line("800ms", "mt-4 w-[92%]")}
        {/* The queried passage. */}
        <div className="relative mt-4">
          {line("1000ms", "w-[97%]")}
          <MiniQuery />
        </div>
        {/* The agent's answer, set in rev 2. */}
        {line("3900ms", "mt-5 w-[45%]")}
        {line("1200ms", "mt-4 w-[42%]")}
      </div>
      {/* The editor's note, floating over the sheet's edge like a comment
          card — queried, then ticked off when the correction lands. */}
      <div
        className="anim-note card relative z-10 -mt-3 ml-10 w-fit px-3.5 py-2"
        style={{ "--mark-delay": "2700ms" } as never}
      >
        <p className="margin-note flex items-center gap-2">
          “source for this?” — ed.
          <MiniTick />
        </p>
      </div>
    </div>
  );
}

function ArrowRight() {
  return (
    <svg aria-hidden="true" viewBox="0 0 44 16" className="h-3 w-9" fill="none">
      <path
        d="M 2 8 H 38 M 31 2 L 39 8 L 31 14"
        stroke="var(--agent)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Signed-in visitors are sent to /dashboard by proxy.ts before this renders.
// The walkthroughs the landing features, by the readable stem of their slug
// (the random suffix varies). Missing ones are back-filled with the most
// recently updated guides, so the row never shows a dead link.
// Short labels keep the row to one line; the title attribute carries the
// guide's full title.
const FEATURED_GUIDES: Array<{ stem: string; label: string }> = [
  { stem: "share-claude-code-output", label: "Claude Code" },
  { stem: "publish-chatgpt-research", label: "ChatGPT" },
  { stem: "share-claude-desktop-work", label: "Claude Desktop" },
];

async function featuredGuides() {
  const guides = await listIndexableDocumentsSafe();
  const picked: Array<(typeof guides)[number] & { label: string }> = [];
  for (const { stem, label } of FEATURED_GUIDES) {
    const g = guides.find((guide) => guide.slug.startsWith(`${stem}-`));
    if (g) picked.push({ ...g, label });
  }
  for (const g of guides) {
    if (picked.length >= 3) break;
    if (!picked.some((p) => p.id === g.id)) {
      picked.push({ ...g, label: g.title.replace(/^How to /, "") });
    }
  }
  return picked.slice(0, 3);
}

export default async function Home() {
  const guides = await featuredGuides();
  return (
    <div className="doc-shell flex flex-1 flex-col">
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static first-party JSON-LD with `<` escaped
        dangerouslySetInnerHTML={{ __html: JSON_LD }}
      />
      <TopBar crumbs={[]} wide right={<GitHubLink />} />

      {/* The landing fills the viewport exactly when its content fits: the
          hero takes the leftover height and centers in it, and the takes
          band sits on the footer. Taller content simply scrolls. */}
      <main className="flex flex-1 flex-col">
        {/* Hero */}
        <section className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 content-center items-center gap-12 px-6 pt-12 pb-14 lg:grid-cols-[1fr_24rem] lg:pt-6 lg:pb-8">
          <div className="max-w-3xl">
            <h1 className="doc-title text-[2.6rem] leading-[1.1] font-semibold tracking-tight text-balance sm:text-6xl">
              Documents your AI agent publishes.{" "}
              <span className="relative inline-block">
                Feedback
                <QueryUnderline />
              </span>{" "}
              it acts on.
            </h1>
            <p className="mt-7 max-w-[54ch] text-lg leading-relaxed text-faint">
              Connect Claude, ChatGPT, or Grok Build over MCP and let it publish
              documents to Offprint. Share one link, collect inline comments,
              and your agent reads, answers, and resolves them. Every revision
              is kept, with the agent that wrote it and what changed.
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-x-5 gap-y-3">
              <a
                href="/sign-up"
                className="stamp stamp-agent"
                data-track="cta_click"
                data-track-label="connect_agent"
                data-track-location="hero"
              >
                Connect your AI
              </a>
              <WatchDemoButton location="hero" />
            </div>

            {/* The circuit, as one row of chips. */}
            <p className="mt-10 flex flex-wrap items-center gap-x-3 gap-y-2.5 text-sm">
              <span className="mark mark-agent">agent publishes</span>
              <ArrowRight />
              <span className="mark mark-human">people comment</span>
              <ArrowRight />
              <span className="mark mark-agent">agent revises</span>
              <ArrowRight />
              <span className="mark mark-human">people approve</span>
            </p>
          </div>

          {/* The review loop in miniature. */}
          <div aria-hidden="true" className="hidden lg:block">
            <GalleyVignette />
          </div>
        </section>

        {/* Setup as numbered galley takes — the sequence is the instruction. */}
        {/* No bottom rule: the guides row sits directly on the footer's own
            top rule, so a second line would double it. */}
        <section className="sheet classic-take mx-auto max-w-6xl !border-b-0 px-6">
          <ol className="grid grid-cols-1 md:grid-cols-3">
            <li className="border-rule py-7 pr-8 md:border-r">
              <p className="slug">Step 1</p>
              <h2 className="mt-2 text-xl font-medium">Connect your agent</h2>
              <p className="mt-2 text-[0.95rem] leading-relaxed text-faint">
                Add Offprint to Claude, ChatGPT, Grok Build, or Zed with one
                address, then approve it in your browser.
              </p>
              <a
                href="/connect"
                className="pencil-link mt-3 inline-block text-sm"
                data-track="cta_click"
                data-track-label="setup_guide"
                data-track-location="takes"
              >
                Setup for every client
              </a>
              <a
                href="/for-agents"
                className="pencil-link mt-3 ml-4 inline-block text-sm"
                data-track="cta_click"
                data-track-label="for_agents"
                data-track-location="takes"
              >
                How agents use it
              </a>
            </li>
            <li className="border-rule py-7 md:border-r md:px-8">
              <p className="slug">Step 2</p>
              <h2 className="mt-2 text-xl font-medium">Let it publish</h2>
              <p className="mt-2 text-[0.95rem] leading-relaxed text-faint">
                Ask for a document and get a link back. It lives under{" "}
                <span className="font-mono text-[0.9em]">/@you</span>, with a
                permanent short link that survives renames.
              </p>
            </li>
            <li className="py-7 md:pl-8">
              <p className="slug">Step 3</p>
              <h2 className="mt-2 text-xl font-medium">Review in place</h2>
              <p className="mt-2 text-[0.95rem] leading-relaxed text-faint">
                Comment on any passage. Your agent reads the comment, replies,
                and updates the document. Show changes marks what each revision
                added and cut.
              </p>
              <a
                href="/@offprint/example-newport-long-weekend-W2qmNU"
                className="pencil-link mt-3 inline-block text-sm"
                data-track="cta_click"
                data-track-label="read_example"
                data-track-location="takes"
              >
                Read a document an agent published
              </a>
            </li>
          </ol>
          {/* One ruled line of walkthroughs: the landing's links into the
              guides, kept to a single row (short labels, tighter takes) so the
              page still fits a laptop screen without scrolling. */}
          {guides.length > 0 ? (
            <nav
              aria-label="Guides"
              className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5 border-t border-rule py-3 text-sm"
            >
              <span className="slug">Guides</span>
              {guides.map((g) => (
                <a
                  key={g.id}
                  href={indexablePath(g.slug)}
                  title={g.title}
                  className="pencil-link"
                  data-track="cta_click"
                  data-track-label="guide"
                  data-track-location="landing_guides"
                >
                  {g.label}
                </a>
              ))}
              <a
                href="/guides"
                className="pencil-link"
                data-track="cta_click"
                data-track-label="all_guides"
                data-track-location="landing_guides"
              >
                All guides
              </a>
            </nav>
          ) : null}
        </section>
      </main>
    </div>
  );
}
