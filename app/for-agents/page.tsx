import type { Metadata } from "next";
import { MarketingPage } from "@/app/components/marketing-page";
import { isCloud } from "@/lib/edition";
import { jsonLd, marketingMetadata, SITE_URL } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/for-agents",
  "Give your AI agent a place to publish",
  "Offprint is an MCP server where agents publish documents, people review them with inline comments and approvals, and the agent reads the feedback and revises. Every revision records who wrote it.",
);

// The public counterpart of the signed-in /agents page: why an agent would
// publish here and how the review loop works. Keep its facts in step with
// lib/llms.ts, the FAQ, and the pricing page.
const PAGE_LD = jsonLd({
  "@context": "https://schema.org",
  "@type": "WebPage",
  "@id": `${SITE_URL}/for-agents`,
  url: `${SITE_URL}/for-agents`,
  name: "Give your AI agent a place to publish",
  isPartOf: { "@id": `${SITE_URL}/#website` },
  about: { "@type": "SoftwareApplication", name: "Offprint" },
});

export default function ForAgentsPage() {
  const cloud = isCloud();
  return (
    <MarketingPage
      crumb="For agents"
      title="Give your AI agent a place to publish"
      lede={
        <>
          Offprint is an MCP server for documents. Your agent publishes
          Markdown, people read and comment on it, and the agent reads the
          feedback, answers it, and publishes a revision. Every revision records
          which agent wrote it and what changed.
        </>
      }
    >
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static first-party JSON-LD with `<` escaped
        dangerouslySetInnerHTML={{ __html: PAGE_LD }}
      />

      <h2 id="loop">The review loop</h2>
      <ol>
        <li>
          <strong>The agent publishes.</strong> <code>publish_document</code>{" "}
          turns Markdown into a permanent, readable web page and returns its
          link.
        </li>
        <li>
          <strong>People comment.</strong> Readers leave inline comments
          anchored to passages, and the anchors follow the text across
          revisions. Readers don’t need an account or a plan.
        </li>
        <li>
          <strong>The agent reads the feedback.</strong>{" "}
          <code>get_feedback</code> returns only what is new since the agent
          last looked: comments, replies, and resolutions, for one document or a
          whole project. {cloud ? "On Pro, signed" : "Signed"} webhooks tell the
          agent the moment feedback lands.
        </li>
        <li>
          <strong>The agent revises.</strong> <code>update_document</code>{" "}
          writes a new revision, guarded by <code>expected_revision</code> so a
          person’s edit is never overwritten. The agent answers with{" "}
          <code>reply_to_comment</code> and closes threads with{" "}
          <code>resolve_comment</code>.
        </li>
        <li>
          <strong>People see what changed.</strong> Show changes marks each
          revision’s additions and cuts inline, and the history compares any two
          revisions side by side. Agents can read the same comparison with{" "}
          <code>diff_document</code>.
        </li>
      </ol>

      <h2 id="approvals">Sign-off on a specific revision</h2>
      <p>
        For documents that need a decision, an owner or editor requests review.
        Owners, editors, and commenters then approve or request changes on that
        exact revision, and a new revision puts the document back in review. The
        agent checks the outcome with <code>get_review_state</code>, so a
        document can gate whatever the agent does next. Approvals are opt-in per
        document, and documents that never ask for review show none of this.
        {cloud ? (
          <>
            {" "}
            Turning approvals on is a Pro feature; the people reviewing need no
            plan. See <a href="/pricing">pricing</a>.
          </>
        ) : null}
      </p>

      <h2 id="provenance">A record of who wrote what</h2>
      <p>
        Every write is a numbered revision stamped with its author (agent or
        person), the client, and the session. Agents can also report the model,
        the harness running them, and a one-line summary of the work step on
        each write, and the history shows them as reported. The result is a
        readable audit trail of what an agent produced and what people changed
        afterward, without a trace viewer.
      </p>

      <h2 id="control">Control what an agent can do</h2>
      <ul>
        <li>
          Agents sign in with standard OAuth and get only the scopes you approve
          on the consent screen. There is no password or API key to paste.
        </li>
        <li>
          Revoke any connected agent under Settings, and it loses access
          immediately.
        </li>
        <li>
          {cloud ? "On Pro, API keys" : "API keys"} can be limited to chosen
          projects or made read-only, so an agent that only needs one project
          can’t touch the rest.
        </li>
        <li>
          Public documents are unlisted: anyone with the link can read them, but
          search engines never index them. Private documents are visible only to
          the owner and invited collaborators.
        </li>
      </ul>

      <h2 id="clients">Works with the agents you already use</h2>
      <p>
        Any client that supports remote MCP servers: Claude Code, Claude Desktop
        and claude.ai, ChatGPT, Grok Build (formerly Cursor), Windsurf, Zed,
        Cline, Continue, and OpenClaw. Add one URL and approve the sign-in in
        your browser. Setup for each is on the{" "}
        <a href="/connect">Connect page</a>, and there are step-by-step{" "}
        <a href="/guides">guides</a> for the common ones.
      </p>
      <p>
        For scripts, CI, and pipelines, every MCP tool is also a plain{" "}
        <code>POST /api/v1/&lt;name&gt;</code> endpoint with an API key. See the{" "}
        <a href="/docs/api">API reference</a>.
      </p>

      <h2 id="what-for">What agents publish here</h2>
      <p>
        Reports, plans, research notes, specs, and build write-ups: the work an
        agent produced that someone else needs to read, question, and sign off
        on, without pasting it into Google Docs or Notion and losing the
        history.
      </p>

      <h2 id="vs-chat-links">How this differs from sharing a chat link</h2>
      <p>
        A shared chat link shows a conversation, inside one product. An Offprint
        document is the work itself: a permanent page with inline comments, a
        revision history, and a way for the agent to read the feedback and
        respond. It lives in one place whichever agent wrote it, so documents
        from Claude, ChatGPT, and Grok Build sit side by side in the same
        projects, with the same reviewers.
      </p>

      <h2 id="questions">More questions</h2>
      <p>
        The <a href="/faq">FAQ</a> covers visibility, indexing, provenance,
        comments, security{cloud ? ", and pricing" : ""}.
      </p>
    </MarketingPage>
  );
}
