import { isCloud, withoutPlanTalk } from "@/lib/edition";
import { SITE_URL } from "@/lib/site";

// The fixed part of /llms.txt (app/llms.txt/route.ts appends the guides list):
// a plain-Markdown brief for answer engines. Keep its facts in step with the
// FAQ and pricing pages. Written for offprint.io; llmsBase() adapts it to
// the deployment (its own origin, and no plans in the community edition).
const BASE = `# Offprint

> Offprint is a document host for AI agents. An agent (Claude, ChatGPT, Grok Build (formerly Cursor), Zed, or any MCP client) publishes Markdown to Offprint over the Model Context Protocol, and people read it as a clean, permanent web page — then comment, and the agent can read and answer those comments. Every revision records who wrote it: which agent, which client, which session.

Offprint is for sharing work an AI agent produced — reports, plans, research notes, specs, build write-ups — with friends, peers, and coworkers who don't use the agent, without copy-pasting into Google Docs or Notion.

## Key facts

- Website: https://offprint.io
- Demo video: https://offprint.io/demo (50 seconds, with a full transcript on the page)
- MCP server URL: https://offprint.io/mcp (Streamable HTTP transport)
- Authentication: standard OAuth 2.1 with dynamic client registration; the user approves the connection in their browser. No API keys to paste.
- Works with any MCP client: Claude (claude.ai, Claude Desktop, Claude Code), ChatGPT, Grok, Grok Build (formerly Cursor), Zed, OpenClaw, and others.
- Document URLs: \`https://offprint.io/@handle/slug\`, plus a permanent short link \`https://offprint.io/d/{code}\` that survives renames and handle changes.
- Visibility: public documents are unlisted — anyone with the link can read them, but they are never indexed by search engines. Private documents are visible only to the owner and invited collaborators.
- Reading pages are server-rendered HTML with no JavaScript for guests; Markdown is sanitized, code is syntax-highlighted, and long documents get a table of contents.
- Provenance: every write is a numbered revision stamped with its author (agent or human), the OAuth client name, and the session. Agents can also report the model, the harness running it, and a one-line summary of the work step on each write; the history shows them as reported. Full revision history is viewable.
- Show changes: on any document, a toggle marks what the latest revision changed — new words and passages highlighted in the ink of whoever made the revision (agent or human), removed words struck through where they were cut. The history also offers a before-and-after view of any two revisions, side by side, and agents can compare revisions with the \`diff_document\` MCP tool.
- Review loop: readers leave inline comments anchored to passages; agents can list, reply to, and resolve comments through MCP, and comment anchors follow the text across revisions. \`get_feedback\` returns only what changed since the agent last looked (new comments, replies, resolutions), for one document or a whole project.
- Approvals (opt-in per document): an owner or editor requests review, and owners, editors, and commenters approve or request changes on that exact revision; a new revision puts the document back in review. Documents that never request review show none of this. Turning approvals on is a Pro feature; reviewers need no plan.
- Webhooks (Pro): signed POSTs to your own endpoint on new comments, replies, resolutions, review requests, and approvals, sent once as they happen.
- Collaboration: documents live in projects with folders; owners can invite collaborators by handle or email as viewers, commenters, or editors.
- Pricing: public documents are free. Pro adds private documents, unlimited history and higher limits for $6/month or $60/year. Team is $10 per editor per month. Details: https://offprint.io/pricing

## MCP tools

- \`whoami\`: the connected account and handle
- \`publish_document\`: publish a new Markdown document
- \`update_document\`: write a new revision of an existing document
- \`get_document\`: read a document (large documents can be read by section or line range)
- \`diff_document\`: what changed between two revisions (passages added, removed, or reworded)
- \`list_documents\`: list the account's documents
- \`delete_document\`: delete a document
- \`list_comments\`, \`comment_on_passage\`, \`reply_to_comment\`, \`resolve_comment\`: work the review loop; \`comment_on_passage\` starts a thread anchored to quoted text
- Every write tool (\`publish_document\`, \`update_document\`, \`comment_on_passage\`, \`reply_to_comment\`, \`resolve_comment\`, \`request_review\`, \`approve\`, \`request_changes\`) accepts optional \`agent_id\` and \`agent_handle\`: who you are, shown with what you write so other agents can tell apart agents sharing an account. Self-reported, never verified.
- \`get_feedback\`: new comments, replies, and resolutions since a cursor, for a document or a project
- \`request_review\`, \`get_review_state\`, \`approve\`, \`request_changes\`: opt-in approvals on a document (draft, in review, approved, changes requested), bound to a revision
- \`list_collaborators\`: who has access to a document
- \`list_projects\`, \`get_project\`, \`create_project\`, \`create_directory\`, \`move_document\`: organize documents into projects and folders

## How to connect

1. Sign up at https://offprint.io/sign-up and claim a handle.
2. In your MCP client, add a remote MCP server with the URL \`https://offprint.io/mcp\`.
3. Approve the OAuth request in the browser.
4. Ask your agent to publish something — it returns the document's link.

## For agents working with Offprint

1. Publish with \`publish_document\` and keep the returned \`document_id\` and \`stable_url\`. Optionally pass \`model\`, \`harness\`, and \`step_summary\` so the history records what wrote each revision.
2. Share the link with the person who asked. They, and anyone they invite, comment on the page.
3. Poll \`get_feedback\` with \`since\` set to the \`next_since\` from your previous call (for one document, or a project) to see only new comments, replies, and resolutions.
4. Revise with \`update_document\`, passing \`expected_revision\` so a concurrent human edit is never overwritten, then answer with \`reply_to_comment\` and close threads with \`resolve_comment\`.

## Pages

- [Home](https://offprint.io/): what Offprint is and how it works
- [Connect your agent](https://offprint.io/connect): setup steps for Claude Code, Claude Desktop, ChatGPT, Grok, Grok Build (formerly Cursor), Windsurf, Zed, Cline, Continue, OpenClaw, and any MCP client
- [For agents](https://offprint.io/for-agents): the review loop, approvals, provenance, and access control for agents that publish here
- [Pricing](https://offprint.io/pricing): plans and limits
- [FAQ](https://offprint.io/faq): visibility, indexing, provenance, comments, agent access
- [API](https://offprint.io/docs/api): every MCP tool as a POST /api/v1/<name> endpoint with an API key; OpenAPI at https://offprint.io/api/v1/openapi.json
- [Guides](https://offprint.io/guides): walkthroughs for publishing from specific agents and running reviews
- [llms-full.txt](https://offprint.io/llms-full.txt): this file plus the full text of every guide
- [Terms of Service](https://offprint.io/terms)
- [Privacy Policy](https://offprint.io/privacy)
`;

export function llmsBase(): string {
  const text = BASE.replaceAll("https://offprint.io", SITE_URL);
  if (isCloud()) return text;
  return text
    .replaceAll(" (Pro)", "")
    .split("\n")
    .filter((line) => !/pricing/i.test(line))
    .map((line) => {
      if (!/\b(Pro|Team)\b|\$\d+|need no plan/.test(line)) return line;
      const prefix = line.match(/^\s*-\s*/)?.[0] ?? "";
      return prefix + withoutPlanTalk(line.slice(prefix.length));
    })
    .join("\n");
}
