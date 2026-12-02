import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CloudSettingsSections } from "@/ee/components/cloud-settings";
import { isCloud } from "@/lib/edition";
import { getEntitlements } from "@/lib/entitlements";
import { listPersonalTokens } from "@/lib/personal-tokens";
import { ensureLocalUser } from "@/lib/viewer";
import { listWebhookEndpoints } from "@/lib/webhooks";

export const metadata: Metadata = {
  title: "Settings · Offprint",
  robots: { index: false, follow: false },
};

// Account, billing, API keys and webhooks. Connecting agents lives on /agents.
export default async function SettingsPage() {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in"); // the layout guards too; this narrows the type

  const [ent, endpoints, keys] = await Promise.all([
    getEntitlements(user.id),
    listWebhookEndpoints(user.id, { deliveries: 0 }),
    listPersonalTokens(user.id),
  ]);
  const cloud = isCloud();

  return (
    <main className="app-page">
      <header>
        <h1 className="app-title">Settings</h1>
        <p className="app-sub">
          {cloud
            ? "Your account, plan, API keys and webhooks."
            : "Your account, API keys and webhooks."}
        </p>
      </header>

      <div className="mt-8 flex max-w-3xl flex-col gap-6">
        <section className="card" aria-labelledby="account-h">
          <h2 id="account-h" className="app-section-title">
            Account
          </h2>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs font-semibold text-faint">Handle</dt>
              <dd className="mt-0.5 truncate">@{user.handle}</dd>
              <dd className="slug mt-1">Handles are permanent.</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-semibold text-faint">Email</dt>
              <dd className="mt-0.5 truncate">{user.email}</dd>
            </div>
          </dl>
        </section>

        {cloud ? <CloudSettingsSections user={user} ent={ent} /> : null}

        <section
          className="card flex flex-wrap items-start justify-between gap-4"
          aria-labelledby="keys-h"
        >
          <div className="min-w-0 max-w-[52ch]">
            <h2 id="keys-h" className="app-section-title">
              API keys
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              Bearer keys for scripts and clients that can't sign in through a
              browser. Limit one to chosen projects, or to read-only.
            </p>
            {keys.length ? (
              <p className="slug mt-2">
                {keys.length} key{keys.length === 1 ? "" : "s"}
              </p>
            ) : null}
          </div>
          <a href="/settings/api-keys" className="stamp stamp-small shrink-0">
            {keys.length ? "Manage API keys" : "Create an API key"}
          </a>
        </section>

        <section
          className="card flex flex-wrap items-start justify-between gap-4"
          aria-labelledby="webhooks-h"
        >
          <div className="min-w-0 max-w-[52ch]">
            <h2 id="webhooks-h" className="app-section-title">
              Webhooks
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              Push comments, resolutions and review decisions to your own
              endpoint as they happen.
              {ent.webhooks ? "" : " Included with Pro."}
            </p>
            {endpoints.length ? (
              <p className="slug mt-2">
                {endpoints.length} endpoint{endpoints.length === 1 ? "" : "s"}
              </p>
            ) : null}
          </div>
          <a href="/settings/webhooks" className="stamp stamp-small shrink-0">
            {endpoints.length
              ? "Manage webhooks"
              : ent.webhooks
                ? "Add a webhook"
                : "Webhooks"}
          </a>
        </section>

        <section
          className="card flex flex-wrap items-start justify-between gap-4"
          aria-labelledby="audit-h"
        >
          <div className="min-w-0 max-w-[52ch]">
            <h2 id="audit-h" className="app-section-title">
              Audit log
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              What each API key and connected agent has done on your account.
              {ent.auditExport ? "" : " Downloads are included with Team."}
            </p>
          </div>
          <a href="/settings/audit-log" className="stamp stamp-small shrink-0">
            View audit log
          </a>
        </section>
      </div>
    </main>
  );
}
