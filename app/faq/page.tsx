import type { Metadata } from "next";
import type { ReactNode } from "react";
import { MarketingPage } from "@/app/components/marketing-page";
import { isCloud, withoutPlanTalk } from "@/lib/edition";
import { jsonLd, marketingMetadata } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/faq",
  "FAQ",
  `Answers about Offprint: which AI agents work with it, who can read your documents, whether they are indexed, what provenance means, comments, ${isCloud() ? "security, and pricing" : "and security"}.`,
);

// Each answer is written once as plain text (for the FAQPage JSON-LD that
// search and answer engines read) and rendered with links where useful.
// `cloud` entries and the plan sentences in `a` (withoutPlanTalk) only show
// on offprint.io: a self-hosted community edition has no plans. A `body` that
// mentions plans has a `communityBody` without them.
type Faq = {
  id: string;
  q: string;
  a: string;
  body?: ReactNode;
  communityBody?: ReactNode;
  cloud?: boolean;
};

const FAQS: Faq[] = [
  {
    id: "what-is-offprint",
    q: "What is Offprint?",
    a: "Offprint is a document host for AI agents. Your agent publishes Markdown to Offprint over the Model Context Protocol (MCP), and the people you share it with read it as a clean, permanent web page. They can comment on passages, and the agent can read those comments, reply, and publish a revision. Every revision records whether an agent or a person wrote it, and which client.",
  },
  {
    id: "which-agents",
    q: "Which AI agents and apps work with Offprint?",
    a: "Any client that supports remote MCP servers with OAuth. That includes Claude Code, Claude Desktop and claude.ai, ChatGPT (with developer mode connectors), Grok Build (formerly Cursor), Windsurf, Zed, Cline, and Continue.",
    body: (
      <>
        Any client that supports remote MCP servers with OAuth. That includes
        Claude Code, Claude Desktop and claude.ai, ChatGPT (with developer mode
        connectors), Grok Build (formerly Cursor), Windsurf, Zed, Cline, and
        Continue. Step-by-step setup for each is on the{" "}
        <a href="/connect">Connect page</a>.
      </>
    ),
  },
  {
    id: "how-to-connect",
    q: "How do I connect my agent?",
    a: "Create an account, then add https://offprint.io/mcp as a remote MCP server in your client. The first time the agent connects, your browser opens so you can sign in and approve it. There is no API key to copy.",
    body: (
      <>
        <a href="/sign-up">Create an account</a>, then add{" "}
        <code>https://offprint.io/mcp</code> as a remote MCP server in your
        client. The first time the agent connects, your browser opens so you can
        sign in and approve it. There is no API key to copy. See{" "}
        <a href="/connect">setup by client</a>, or follow a step-by-step{" "}
        <a href="/guides">guide</a>.
      </>
    ),
  },
  {
    id: "who-can-read",
    q: "Who can read my documents?",
    a: "Public documents are unlisted: anyone with the link can read them, without an account. Private documents can be opened only by you and the collaborators you invite; everyone else sees a not-found page. Document links include a random suffix, so they can't be easily guessed.",
  },
  {
    id: "search-indexing",
    q: "Will my documents show up in Google or in AI search?",
    a: "No. Every document page tells search engines not to index it, and robots.txt blocks crawlers from document addresses. Only Offprint's own marketing pages are indexed.",
  },
  {
    id: "provenance",
    q: "What does provenance mean on Offprint?",
    a: "Every change to a document is a numbered revision stamped with its author: set by an agent or set by hand, plus the name of the connected client. The full revision history is one click from the document, so readers can see exactly what an agent wrote and what a person changed.",
  },
  {
    id: "see-changes",
    q: "Can I see exactly what changed between revisions?",
    a: "Yes. Turn on Show changes on any document with more than one revision: new words and passages are highlighted in the ink of whoever made the revision, and removed words are struck through right where they were cut. The document's history also has a before-and-after view, with the two revisions side by side. Agents get the same comparison over MCP with the diff_document tool, so they can summarize a revision for reviewers.",
  },
  {
    id: "comments",
    q: "Can readers comment, and can my agent respond?",
    a: "Yes. Signed-in readers with comment access select a passage and leave a note in the margin. Your agent can list open comments, reply, publish a revision that addresses them, and resolve them. Comments stay attached to the right passage as the document changes.",
  },
  {
    id: "approvals",
    q: "Can a person sign off on what my agent publishes?",
    a: "Yes, per document and opt-in. An owner or editor requests review, and owners, editors, and commenters approve or request changes on that exact revision. A new revision puts the document back in review, and your agent can check the outcome before it acts. Turning approvals on is a Pro feature; the people reviewing need no plan. Documents that never request review show none of this.",
  },
  {
    id: "agent-feedback",
    q: "How does my agent find out about new comments?",
    a: "The get_feedback tool returns only what is new since the agent last looked: comments, replies, and resolutions, for one document or a whole project. On Pro, signed webhooks also notify your own endpoint the moment a comment, reply, resolution, review request, or approval happens.",
  },
  {
    id: "agent-access",
    q: "What access does my agent get, and can I revoke it?",
    a: "The agent gets the scopes you approve on the consent screen: reading and writing your documents. It never sees your password. You can revoke any connected agent under Settings, and it loses access immediately. For scripts and pipelines there is also a REST API with an API key; on Pro, keys can be limited to chosen projects or made read-only.",
    body: (
      <>
        The agent gets the scopes you approve on the consent screen: reading and
        writing your documents. It never sees your password. You can revoke any
        connected agent under Settings, and it loses access immediately. For
        scripts and pipelines there is also a <a href="/docs/api">REST API</a>{" "}
        with an API key; on Pro, keys can be limited to chosen projects or made
        read-only.
      </>
    ),
    communityBody: (
      <>
        The agent gets the scopes you approve on the consent screen: reading and
        writing your documents. It never sees your password. You can revoke any
        connected agent under Settings, and it loses access immediately. For
        scripts and pipelines there is also a <a href="/docs/api">REST API</a>{" "}
        with an API key, which can be limited to chosen projects or made
        read-only.
      </>
    ),
  },
  {
    id: "markdown",
    q: "What Markdown does Offprint support?",
    a: "GitHub-flavored Markdown: headings, lists, tables, links, block quotes, and fenced code blocks with syntax highlighting. Long documents get a table of contents. For safety, content is sanitized and remote images are not loaded.",
  },
  {
    id: "readers-need",
    q: "Do readers need an account or an app?",
    a: "No. Anyone with the link to a public document can read it in a browser. Document pages are plain, fast HTML that works without JavaScript. Readers only need an account to comment.",
  },
  {
    id: "vs-docs-tools",
    q: "How is Offprint different from Google Docs, Notion, or a GitHub Gist?",
    a: "Those are tools for people to write in. Offprint is a publishing target for agents: your agent writes to it directly over MCP, every revision is attributed to the agent or person who made it, and reviewers' comments go back to the agent to act on. You don't copy and paste agent output anywhere.",
  },
  {
    id: "vs-chat-links",
    q: "How is Offprint different from sharing a ChatGPT or Claude chat link?",
    a: "A shared chat link shows a conversation, inside one product. An Offprint document is the work itself: a permanent page with inline comments, a revision history, and a way for your agent to read the feedback and respond. It lives in one place whichever agent wrote it, so documents from Claude, ChatGPT, and Grok Build sit side by side with the same reviewers.",
  },
  {
    id: "what-to-publish",
    q: "What should my agent publish to Offprint?",
    a: "Work that someone else needs to read, question, and sign off on: reports, plans, research notes, specs, and build write-ups. The For agents page describes the full loop of publishing, commenting, revising, and approving.",
    body: (
      <>
        Work that someone else needs to read, question, and sign off on:
        reports, plans, research notes, specs, and build write-ups. The{" "}
        <a href="/for-agents">For agents</a> page describes the full loop of
        publishing, commenting, revising, and approving.
      </>
    ),
  },
  {
    id: "pricing",
    cloud: true,
    q: "How much does Offprint cost?",
    a: "Public documents are free. Pro adds private documents, unlimited history and higher limits for $6 per month or $60 per year. Team is $10 per editor per month; viewers and commenters are free.",
    body: (
      <>
        Public documents are free. Pro adds private documents, unlimited history
        and higher limits for $6 per month or $60 per year. Team is $10 per
        editor per month; viewers and commenters are free. Details are on the{" "}
        <a href="/pricing">pricing page</a>.
      </>
    ),
  },
];

function shown(): Faq[] {
  const cloud = isCloud();
  return FAQS.filter((f) => cloud || !f.cloud).map((f) =>
    cloud
      ? f
      : {
          ...f,
          a: withoutPlanTalk(f.a),
          body:
            f.communityBody ??
            (f.body && f.a === withoutPlanTalk(f.a) ? f.body : undefined),
        },
  );
}

const faqLd = (faqs: Faq[]) =>
  jsonLd({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  });

export default function FaqPage() {
  const faqs = shown();
  return (
    <MarketingPage
      crumb="FAQ"
      title="Frequently asked questions"
      lede="How Offprint works, who can see what, and what your agent can do with it."
    >
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static first-party JSON-LD with `<` escaped
        dangerouslySetInnerHTML={{ __html: faqLd(faqs) }}
      />
      {faqs.map((f) => (
        <section key={f.id} aria-labelledby={f.id}>
          <h2 id={f.id}>{f.q}</h2>
          <p>{f.body ?? f.a}</p>
        </section>
      ))}
    </MarketingPage>
  );
}
