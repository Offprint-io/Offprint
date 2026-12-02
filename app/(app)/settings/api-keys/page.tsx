import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PlusIcon } from "@/app/components/app-icons";
import { relativeTime } from "@/app/components/format";
import { RestrictionFields } from "@/app/components/restriction-fields";
import { getEntitlements } from "@/lib/entitlements";
import { issuer } from "@/lib/oauth/http";
import {
  listPersonalTokens,
  loadScopeTree,
  neverExpires,
} from "@/lib/personal-tokens";
import { ensureLocalUser } from "@/lib/viewer";
import { revokeApiKeyAction } from "./actions";
import { CreateKeyDialogs } from "./key-form";

export const metadata: Metadata = {
  title: "API keys · Offprint",
  robots: { index: false, follow: false },
};

export default async function ApiKeysPage() {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");

  const [tokens, ent] = await Promise.all([
    listPersonalTokens(user.id),
    getEntitlements(user.id),
  ]);
  const scopeTree = ent.scopedConnections ? await loadScopeTree(user.id) : [];
  const keyLimit = ent.maxPersonalTokens;
  const room = keyLimit === null || tokens.length < keyLimit;

  return (
    <main className="app-page">
      <header>
        <p className="text-sm">
          <a href="/settings" className="pencil-link">
            ← Settings
          </a>
        </p>
        <h1 className="app-title mt-3">API keys</h1>
        <p className="app-sub">
          For scripts and clients that can't sign in through a browser. Send the
          key as <code>Authorization: Bearer …</code> to{" "}
          <code>{`${issuer()}/mcp`}</code>, or call the{" "}
          <a href="/docs/api" className="pencil-link">
            HTTP API
          </a>
          .
        </p>
      </header>

      <div className="mt-8 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="keys-h">
            <div className="flex items-center justify-between gap-4">
              <h2 id="keys-h" className="app-section-title">
                Keys
              </h2>
              <button
                type="button"
                className="stamp stamp-agent stamp-small"
                popoverTarget={room ? "slip-add-key" : undefined}
                disabled={!room}
                aria-label="Create an API key"
                title={
                  room
                    ? "Create an API key"
                    : "You're at your plan's limit. Revoke one to add another."
                }
              >
                <PlusIcon className="h-4 w-4" />
              </button>
            </div>
            {tokens.length ? (
              <div className="card card-flush mt-3">
                {tokens.map((t) => (
                  <div key={t.id} className="card-row">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{t.label}</p>
                      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-faint">
                        <span>
                          {t.scopes.includes("docs:write")
                            ? "read and write"
                            : "read only"}
                        </span>
                        <span>
                          {t.restriction
                            ? `${t.restriction.projects.length} project${t.restriction.projects.length === 1 ? "" : "s"}`
                            : "whole account"}
                        </span>
                        <span>
                          {neverExpires(t.expiresAt)
                            ? "never expires"
                            : `expires ${t.expiresAt.toISOString().slice(0, 10)}`}
                        </span>
                        <span>
                          {t.lastUsedAt
                            ? `last used ${relativeTime(t.lastUsedAt)}`
                            : "never used"}
                        </span>
                      </p>
                    </div>
                    <a
                      href={`/settings/audit-log?credential=${encodeURIComponent(t.id)}`}
                      className="stamp stamp-small shrink-0"
                    >
                      Logs
                    </a>
                    <form action={revokeApiKeyAction} className="shrink-0">
                      <input type="hidden" name="key_id" value={t.id} />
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
            ) : (
              <div className="empty-card mt-3 p-8 text-center text-sm leading-relaxed text-faint">
                No API keys yet. Create one with the + button for a script or
                client that can't sign in through a browser.
              </div>
            )}
          </section>
        </div>

        <aside className="flex min-w-0 flex-col gap-6">
          <section className="card" aria-labelledby="plan-h">
            <h2 id="plan-h" className="app-section-title">
              Your plan
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              {tokens.length} of {keyLimit === null ? "unlimited" : keyLimit}{" "}
              key{keyLimit === 1 ? "" : "s"} used.
              {room ? "" : " Revoke one to add another."}
            </p>
            {ent.scopedConnections ? null : (
              <>
                <p className="mt-2 text-sm leading-relaxed text-faint">
                  Free keys reach your whole account. Limiting a key to chosen
                  projects, or to read-only, comes with Pro, $6/mo.
                </p>
                <a href="/settings/billing" className="stamp stamp-small mt-4">
                  Plan &amp; billing
                </a>
              </>
            )}
          </section>

          <section className="card" aria-labelledby="using-h">
            <h2 id="using-h" className="app-section-title">
              Using a key
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              The key is shown once, when you create it; only a hash is kept.
              Send it as a bearer token. Revoking a key stops it at once.
            </p>
          </section>
        </aside>
      </div>

      <CreateKeyDialogs
        fields={
          <RestrictionFields
            projects={scopeTree}
            allowed={ent.scopedConnections}
          />
        }
      />
    </main>
  );
}
