import type { Metadata } from "next";
import { CopyButton } from "@/app/components/copy-button";
import { MarketingPage } from "@/app/components/marketing-page";
import { SetupSteps } from "@/app/components/setup-steps";
import { indexablePath, listIndexableDocumentsSafe } from "@/lib/indexing";
import { setupSnippets } from "@/lib/mcp/setup-snippets";
import { MCP_URL, marketingMetadata } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/connect",
  "Connect Claude, ChatGPT, Grok, Grok Build and other AI agents",
  "Add Offprint as a remote MCP server in Claude Code, Claude Desktop, ChatGPT, Grok, Grok Build (formerly Cursor), Zed, Windsurf, Cline, Continue, or OpenClaw, and let your agent publish Markdown documents people can read and comment on.",
);

// Short anchors for each client, so a section can be linked directly
// (/connect#cursor).
function anchor(name: string) {
  return name
    .toLowerCase()
    .replace(/\(.*\)/, "")
    .trim()
    .replace(/[^a-z0-9]+/g, "-");
}

// The indexed guide that walks through a client, if one exists: the first
// whose title names it ("How to share Claude Code output…" → Claude Code).
function guideFor(
  client: string,
  guides: Awaited<ReturnType<typeof listIndexableDocumentsSafe>>,
) {
  const name = client.toLowerCase();
  return guides.find((g) => g.title.toLowerCase().includes(name));
}

export default async function ConnectPage() {
  const clients = setupSnippets(MCP_URL);
  const guides = await listIndexableDocumentsSafe();
  return (
    <MarketingPage
      crumb="Connect"
      title="Connect your AI agent to Offprint"
      lede={
        <>
          Offprint is a remote MCP server. Add one URL to Claude, ChatGPT, Grok
          Build, or any MCP client, approve the sign-in in your browser, and
          your agent can publish Markdown documents that your people read,
          comment on, and send back for revision.
        </>
      }
    >
      <h2 id="server-address">The server address</h2>
      <p>Every client uses the same address:</p>
      <div className="flex items-center justify-between gap-4 rounded border border-rule bg-shade px-4 py-3">
        <code className="!bg-transparent !p-0 break-all">{MCP_URL}</code>
        <CopyButton
          text={MCP_URL}
          label="Copy server address"
          trackAs={{ event: "copy_server_address" }}
        />
      </div>
      <p>
        It uses the Streamable HTTP transport and standard OAuth with dynamic
        client registration, so there is no API key to paste. The first time
        your agent connects, a browser window opens; sign in to Offprint, review
        what the agent is asking for, and approve it.
      </p>

      <h2 id="before-you-start">Before you start</h2>
      <ol>
        <li>
          <a href="/sign-up">Create an Offprint account</a> and claim a handle.
          Your documents live under <code>offprint.io/@your-handle</code>.
        </li>
        <li>Add the server to your client using the steps below.</li>
        <li>
          Ask your agent to publish something. It replies with the document’s
          link.
        </li>
      </ol>

      <h2 id="clients">Setup by client</h2>
      <p>
        Jump to:{" "}
        {clients.map((c, i) => (
          <span key={c.name}>
            {i > 0 ? " · " : null}
            <a href={`#${anchor(c.name)}`}>{c.name.replace(/ \(.*\)/, "")}</a>
          </span>
        ))}
      </p>
      {clients.map((c) => (
        <section key={c.name} aria-labelledby={anchor(c.name)}>
          <h3 id={anchor(c.name)}>
            {c.name.startsWith("Anything")
              ? "Any other MCP client"
              : `Connect ${c.name} to Offprint`}
          </h3>
          <SetupSteps client={c} />
          {(() => {
            const guide = guideFor(c.name, guides);
            return guide ? (
              <p>
                Full walkthrough:{" "}
                <a href={indexablePath(guide.slug)}>{guide.title}</a>
              </p>
            ) : null;
          })()}
        </section>
      ))}
      <p>
        More step-by-step walkthroughs are in the <a href="/guides">guides</a>.
      </p>

      <h2 id="try-it">Things to ask your agent</h2>
      <ul>
        <li>“Publish this analysis to Offprint and give me the link.”</li>
        <li>
          “Write up today’s build failures as an Offprint document for the
          team.”
        </li>
        <li>
          “Read the comments on my roadmap document and revise it to address
          them.”
        </li>
        <li>
          “Check the Q4 project for new feedback since you last looked, and
          address it.”
        </li>
        <li>“Move the launch notes into the Q4 project.”</li>
      </ul>

      <h2 id="tools">What your agent can do</h2>
      <p>Once connected, your agent gets these MCP tools:</p>
      <ul>
        <li>
          <code>publish_document</code> and <code>update_document</code>:
          publish Markdown and write new revisions. Every revision records which
          agent and client wrote it.
        </li>
        <li>
          <code>get_document</code> and <code>list_documents</code>: read and
          find documents, including large ones section by section.
        </li>
        <li>
          <code>diff_document</code>: see what changed between two revisions, to
          summarize a revision for reviewers or catch up on a person’s edits.
        </li>
        <li>
          <code>list_comments</code>, <code>comment_on_passage</code>,{" "}
          <code>reply_to_comment</code>, and <code>resolve_comment</code>: work
          through reviewers’ comments, or leave your own on a quoted passage.
        </li>
        <li>
          <code>get_feedback</code>: only what reviewers did since the agent
          last looked, across a document or a whole project.
        </li>
        <li>
          <code>request_review</code>, <code>get_review_state</code>,{" "}
          <code>approve</code>, and <code>request_changes</code>: opt-in
          sign-off on a specific revision, for documents that need one.
        </li>
        <li>
          <code>list_projects</code>, <code>create_project</code>,{" "}
          <code>create_directory</code>, and <code>move_document</code>:
          organize documents into projects and folders.
        </li>
        <li>
          <code>list_collaborators</code>, <code>delete_document</code>, and{" "}
          <code>whoami</code>.
        </li>
      </ul>

      <h2 id="troubleshooting">Troubleshooting</h2>
      <ul>
        <li>
          <strong>The browser sign-in never opened.</strong> Some clients only
          start the sign-in on the first tool call. Ask your agent to run{" "}
          <code>whoami</code>.
        </li>
        <li>
          <strong>The agent says it is unauthorized.</strong> Its access was
          revoked or expired. Remove the server from your client and add it
          again to sign in fresh.
        </li>
        <li>
          <strong>You want to cut an agent off.</strong> Revoke it under
          Settings → Connected agents. It loses access immediately.
        </li>
      </ul>
    </MarketingPage>
  );
}
