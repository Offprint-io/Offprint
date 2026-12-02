import type { Metadata } from "next";
import { MarketingPage } from "@/app/components/marketing-page";
import { apiTools } from "@/lib/api/registry";
import { jsonLd, marketingMetadata, SITE_URL } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/docs/api",
  "API",
  "The Offprint HTTP API: every MCP tool as a POST endpoint, authenticated with an API key. Publish, update, read comments and approve documents from a script or CI job.",
);

const EXAMPLE = `curl -X POST ${SITE_URL}/api/v1/publish_document \\
  -H "Authorization: Bearer $OFFPRINT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"title": "Release notes", "markdown": "# 2.1\\n\\nWhat changed…"}'`;

const STATUSES: Array<[string, string]> = [
  ["200", "Success. The body is the operation's result."],
  ["400", "Invalid arguments, or a body that isn't a JSON object."],
  ["401", "No key, or the key is expired or revoked."],
  [
    "403",
    "The key's access, project restriction, role or plan doesn't allow it. OAuth tokens get this too.",
  ],
  ["404", "Not found, or outside the key's project restriction."],
  ["409", "The document moved on since expected_revision."],
  ["429", "A plan limit or daily quota was reached."],
];

// First sentence of a tool's description: enough for an index.
function summary(text: string): string {
  const end = text.search(/[.!?](\s|$)/);
  return end === -1 ? text : text.slice(0, end + 1);
}

const LD = jsonLd({
  "@context": "https://schema.org",
  "@type": "TechArticle",
  headline: "Offprint HTTP API",
  url: `${SITE_URL}/docs/api`,
});

export default function ApiDocsPage() {
  const tools = apiTools();
  return (
    <MarketingPage
      crumb="API"
      title="The Offprint API"
      lede="Everything your agent can do over MCP, over plain HTTP: one POST endpoint per operation, authenticated with an API key. For scripts, CI jobs and anything that can't hold an MCP connection."
    >
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD with `<` escaped by jsonLd()
        dangerouslySetInnerHTML={{ __html: LD }}
      />
      <h2 id="auth">Authentication</h2>
      <p>
        Create an API key under{" "}
        <a href="/settings/api-keys">Settings, API keys</a> and send it as a
        bearer token. A key can be limited to chosen projects or directories, or
        to read-only, and it expires when you set it to. The API takes API keys
        only, not OAuth connections.
      </p>

      <h2 id="calling">Calling an operation</h2>
      <p>
        Every operation is <code>POST {SITE_URL}/api/v1/&lt;name&gt;</code> with
        its arguments as a JSON object. The name and arguments are the same as
        the MCP tool of that name.
      </p>
      <pre>
        <code>{EXAMPLE}</code>
      </pre>
      <p>
        The response is the same JSON an MCP client receives. A key behaves
        exactly as it does over MCP: the same restrictions, the same plan
        limits, and revisions it writes are recorded as written by the key.
      </p>

      <h2 id="errors">Errors</h2>
      <p>
        Failures return a JSON body with <code>error</code> and a{" "}
        <code>message</code> that says what to do next.
      </p>
      <ul>
        {STATUSES.map(([status, meaning]) => (
          <li key={status}>
            <code>{status}</code> — {meaning}
          </li>
        ))}
      </ul>

      <h2 id="openapi">OpenAPI</h2>
      <p>
        The machine-readable description is at{" "}
        <a href="/api/v1/openapi.json">/api/v1/openapi.json</a>, generated from
        the same definitions the server runs, so it is never out of date.{" "}
        <a href="/api/v1">/api/v1</a> lists the operations as JSON.
      </p>

      <h2 id="operations">Operations</h2>
      <ul>
        {tools.map((t) => (
          <li key={t.name}>
            <code>{t.name}</code> — {summary(t.description)}
          </li>
        ))}
      </ul>
    </MarketingPage>
  );
}
