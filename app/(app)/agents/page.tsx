import { and, eq, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PlugIcon, PlusIcon, SparkIcon } from "@/app/components/app-icons";
import { ClientSetup } from "@/app/components/client-setup";
import { CopyButton } from "@/app/components/copy-button";
import { relativeTime } from "@/app/components/format";
import { CrossMark } from "@/app/components/proof-marks";
import { db } from "@/lib/db/client";
import { oauthClients, oauthTokens } from "@/lib/db/schema";
import { setupSnippets } from "@/lib/mcp/setup-snippets";
import { issuer } from "@/lib/oauth/http";
import { listPersonalTokens, neverExpires } from "@/lib/personal-tokens";
import { ensureLocalUser } from "@/lib/viewer";
import { renameClientAction, revokeClientAction } from "./actions";

export const metadata: Metadata = {
  title: "Agents · Offprint",
  robots: { index: false, follow: false },
};

// The server address and the per-client setup. Shown inline until an agent
// is connected, then tucked behind "Connect an agent".
function ConnectPanel({ mcpUrl }: { mcpUrl: string }) {
  return (
    <>
      <div className="flex items-center justify-between gap-4 rounded-md border border-rule bg-shade px-4 py-3.5">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-faint">Server address</p>
          <p className="mt-1 break-all font-mono text-[0.98rem]">{mcpUrl}</p>
        </div>
        <span className="shrink-0">
          <CopyButton
            text={mcpUrl}
            label="Copy server address"
            trackAs={{ event: "copy_server_address" }}
          />
        </span>
      </div>
      <h3 className="mt-6 text-sm font-semibold">Setup by client</h3>
      <div className="mt-3">
        <ClientSetup snippets={setupSnippets(mcpUrl)} />
      </div>
    </>
  );
}

export default async function AgentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { rename_error: renameError } = await searchParams;
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in"); // the layout guards too; this narrows the type

  const mcpUrl = `${issuer()}/mcp`;

  const agents = await db
    .select({
      clientRowId: oauthClients.id,
      clientName: oauthClients.clientName,
      registrationType: oauthClients.registrationType,
      // The user's own name for it, if they gave one.
      label: sql<string | null>`max(${oauthTokens.label})`,
      firstConnected: sql<string>`min(${oauthTokens.createdAt})`,
      lastUsed: sql<string | null>`max(${oauthTokens.lastUsedAt})`,
      scopes: sql<string>`(array_agg(array_to_string(${oauthTokens.scopes}, ' ')))[1]`,
    })
    .from(oauthTokens)
    .innerJoin(oauthClients, eq(oauthTokens.clientId, oauthClients.id))
    .where(and(eq(oauthTokens.userId, user.id), eq(oauthTokens.type, "oauth")))
    .groupBy(
      oauthClients.id,
      oauthClients.clientName,
      oauthClients.registrationType,
    )
    .having(
      sql`count(*) filter (where ${oauthTokens.revokedAt} is null and ${oauthTokens.expiresAt} > now()) > 0`,
    );

  return (
    <main className="app-page">
      <header className="flex max-w-4xl flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="app-title">Agents</h1>
          <p className="app-sub">
            The agents that publish for you, what they can do, and when they
            last did it.
          </p>
        </div>
        {agents.length ? (
          <button
            type="button"
            className="stamp stamp-agent"
            popoverTarget="slip-connect-agent"
            data-track="cta_click"
            data-track-label="connect_agent"
            data-track-location="agents_header"
          >
            <PlusIcon className="h-4 w-4" />
            Connect an agent
          </button>
        ) : null}
      </header>

      {agents.length ? (
        <section aria-labelledby="agents-h" className="mt-8 max-w-4xl">
          <h2 id="agents-h" className="app-section-title">
            Connected agents
          </h2>
          {renameError ? (
            <p className="margin-note mt-2">
              That name is too long — 60 characters at most.
            </p>
          ) : null}
          <div className="card card-flush mt-3">
            {agents.map((a) => (
              <div key={a.clientRowId} className="card-row">
                <span className="tile-icon">
                  <SparkIcon />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium">
                      {a.label || a.clientName}
                    </span>
                    {a.label && a.label !== a.clientName ? (
                      <span className="text-sm text-faint">{a.clientName}</span>
                    ) : null}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-x-4 text-sm text-faint">
                    <span>{a.scopes}</span>
                    <span>
                      since{" "}
                      {new Date(a.firstConnected).toISOString().slice(0, 10)}
                    </span>
                    <span>
                      {a.lastUsed
                        ? `last used ${relativeTime(new Date(a.lastUsed))}`
                        : "never used"}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  className="stamp stamp-small shrink-0"
                  popoverTarget={`slip-rename-${a.clientRowId}`}
                >
                  Rename
                </button>
                <div
                  id={`slip-rename-${a.clientRowId}`}
                  popover="auto"
                  className="slip"
                >
                  <h2 className="text-lg font-semibold">Rename agent</h2>
                  <p className="mt-1 text-sm leading-relaxed text-faint">
                    Shown here and on what this agent writes from now on. What
                    it has already written keeps its old name. Leave it blank to
                    go back to “{a.clientName}”.
                  </p>
                  <form
                    action={renameClientAction}
                    className="mt-4 flex flex-col gap-3"
                  >
                    <input
                      type="hidden"
                      name="client_row_id"
                      value={a.clientRowId}
                    />
                    <input
                      type="text"
                      name="name"
                      defaultValue={a.label ?? ""}
                      placeholder={a.clientName}
                      maxLength={60}
                      aria-label="Agent name"
                      className="ruled-input w-full"
                    />
                    <span className="flex items-center gap-3">
                      <button
                        type="submit"
                        className="stamp stamp-small stamp-agent"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="cmt-action"
                        popoverTarget={`slip-rename-${a.clientRowId}`}
                        popoverTargetAction="hide"
                      >
                        Cancel
                      </button>
                    </span>
                  </form>
                </div>
                <a
                  href={`/settings/audit-log?credential=${encodeURIComponent(`oauth:${a.clientRowId}`)}`}
                  className="stamp stamp-small shrink-0"
                >
                  Logs
                </a>
                <form action={revokeClientAction} className="shrink-0">
                  <input
                    type="hidden"
                    name="client_row_id"
                    value={a.clientRowId}
                  />
                  <button
                    type="submit"
                    className="stamp stamp-small stamp-danger"
                  >
                    Revoke
                  </button>
                </form>
              </div>
            ))}
          </div>
          <p className="slug mt-3">
            Revoking signs the agent out at once; it has to ask you again to
            reconnect.
          </p>
        </section>
      ) : (
        /* No agents yet: connecting one is the whole page. */
        <section className="card mt-8 max-w-4xl" aria-labelledby="connect-h">
          <div className="flex items-start gap-4">
            <span className="tile-icon">
              <PlugIcon />
            </span>
            <div className="min-w-0">
              <h2 id="connect-h" className="text-lg font-semibold">
                Connect your first agent
              </h2>
              <p className="mt-1 max-w-[60ch] text-[0.92rem] leading-relaxed text-faint">
                Add Offprint as an MCP server. The address is the same for every
                client; your agent signs in through your browser the first time
                it connects, and nothing gets access you didn't approve. It
                shows up here once it has.
              </p>
            </div>
          </div>
          <div className="mt-5">
            <ConnectPanel mcpUrl={mcpUrl} />
          </div>
        </section>
      )}

      {agents.length ? (
        <div id="slip-connect-agent" popover="auto" className="slip slip-xl">
          <div className="flex items-center justify-between gap-4">
            <h2 id="connect-slip-h" className="text-lg font-semibold">
              Connect an agent
            </h2>
            <button
              type="button"
              className="app-icon-btn app-icon-btn-sm"
              popoverTarget="slip-connect-agent"
              popoverTargetAction="hide"
              aria-label="Close"
            >
              <CrossMark className="h-3 w-3" />
            </button>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-faint">
            Same address for every client. The agent signs in through your
            browser the first time it connects.
          </p>
          <div className="mt-4">
            <ConnectPanel mcpUrl={mcpUrl} />
          </div>
        </div>
      ) : null}
    </main>
  );
}
