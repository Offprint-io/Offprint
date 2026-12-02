import { and, asc, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ArrowRightIcon, PlusIcon } from "@/app/components/app-icons";
import { CrossMark } from "@/app/components/proof-marks";
import { db } from "@/lib/db/client";
import { projects } from "@/lib/db/schema";
import { getEntitlements } from "@/lib/entitlements";
import { ensureLocalUser } from "@/lib/viewer";
import { AUTO_PAUSE_AFTER, listWebhookEndpoints } from "@/lib/webhooks";
import { CreateWebhookForm } from "./create-form";
import { PauseResumeButton } from "./pause-button";
import { endpointStatus } from "./status";

export const metadata: Metadata = {
  title: "Webhooks · Offprint",
  robots: { index: false, follow: false },
};

const VERIFY = `signed = timestamp + "." + raw_body
expected = "v1=" + hex(hmac_sha256(secret, signed))
valid = constant_time_equal(expected, header["Offprint-Signature"])
        and abs(now - timestamp) < 300`;

export default async function WebhooksPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const { error } = await searchParams;

  const [ent, endpoints, ownProjects] = await Promise.all([
    getEntitlements(user.id),
    listWebhookEndpoints(user.id, { deliveries: 0 }),
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.ownerId, user.id), isNull(projects.deletedAt)))
      .orderBy(asc(projects.createdAt)),
  ]);
  const limit = ent.webhooks ? ent.maxWebhooks : 0;
  const room = limit === null || endpoints.length < limit;

  return (
    <main className="app-page">
      <header>
        <p className="text-sm">
          <a href="/settings" className="pencil-link">
            ← Settings
          </a>
        </p>
        <h1 className="app-title mt-3">Webhooks</h1>
        <p className="app-sub">
          A signed POST to your endpoint when someone comments, replies,
          resolves a thread, requests review, or approves, on documents you own.
          Each event is sent once, as it happens, and never retried.
        </p>
      </header>

      {error ? (
        <p
          className="margin-note mt-6 flex items-baseline gap-2 text-agent"
          role="alert"
        >
          <CrossMark className="h-3 w-3 shrink-0 self-center" />
          {error}
        </p>
      ) : null}

      <div className="mt-8 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="endpoints-h">
            <div className="flex items-center justify-between gap-4">
              <h2 id="endpoints-h" className="app-section-title">
                Endpoints
              </h2>
              {ent.webhooks ? (
                <button
                  type="button"
                  className="stamp stamp-agent stamp-small"
                  popoverTarget={room ? "slip-add-endpoint" : undefined}
                  disabled={!room}
                  aria-label="Add an endpoint"
                  title={
                    room
                      ? "Add an endpoint"
                      : "You're at your plan's limit. Delete one to add another."
                  }
                >
                  <PlusIcon className="h-4 w-4" />
                </button>
              ) : null}
            </div>
            {endpoints.length ? (
              <div className="card card-flush mt-3">
                {endpoints.map((e) => {
                  const s = endpointStatus(e);
                  return (
                    <div
                      key={e.id}
                      className="card-row card-row-tight card-row-click"
                    >
                      <div className="flex w-full items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="break-all font-mono text-[0.9rem]">
                            {/* Stretched over the whole row; the pause button sits above it. */}
                            <a
                              href={`/settings/webhooks/${e.id}`}
                              className="row-link"
                            >
                              {e.url}
                            </a>
                          </p>
                          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-faint">
                            <span className={s.tone}>{s.label}</span>
                            <span>
                              {e.projectNames.length > 0
                                ? `Only in ${e.projectNames.join(", ")}`
                                : "Every document"}
                            </span>
                          </p>
                        </div>
                        <div className="relative z-10 flex shrink-0 items-center gap-2">
                          <PauseResumeButton
                            id={e.id}
                            paused={Boolean(e.pausedAt)}
                            pausedReason={e.pausedReason}
                          />
                          <a
                            href={`/settings/webhooks/${e.id}`}
                            className="stamp stamp-small"
                            aria-label="View deliveries"
                            title="View deliveries"
                          >
                            <ArrowRightIcon className="h-4 w-4" />
                          </a>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="empty-card mt-3 p-8 text-center text-sm leading-relaxed text-faint">
                No endpoints yet.
                {ent.webhooks
                  ? " Add one with the + button and your agent hears about feedback the moment it lands, instead of polling for it."
                  : null}
              </div>
            )}
          </section>
        </div>

        <aside className="flex min-w-0 flex-col gap-6">
          <section className="card" aria-labelledby="plan-h">
            <h2 id="plan-h" className="app-section-title">
              Your plan
            </h2>
            {ent.webhooks ? (
              <p className="mt-2 text-sm leading-relaxed text-faint">
                {endpoints.length} of {limit === null ? "unlimited" : limit}{" "}
                endpoint
                {limit === 1 ? "" : "s"} used.
                {room ? "" : " Delete one to add another."}
              </p>
            ) : (
              <p className="mt-2 text-sm leading-relaxed text-faint">
                Webhooks come with Pro, $6/mo.
                {endpoints.length
                  ? " Your endpoints are kept, paused, until you upgrade."
                  : ""}
              </p>
            )}
            {ent.webhooks ? null : (
              <a href="/settings/billing" className="stamp stamp-small mt-4">
                Plan &amp; billing
              </a>
            )}
          </section>

          <section className="card" aria-labelledby="verify-h">
            <h2 id="verify-h" className="app-section-title">
              Verifying a delivery
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              Each POST carries <code>Offprint-Timestamp</code> and{" "}
              <code>Offprint-Signature</code>. Recompute the signature with the
              endpoint's secret and reject anything that doesn't match.
            </p>
            <pre className="mt-3 overflow-x-auto rounded bg-shade p-3 font-mono text-[0.72rem] leading-relaxed">
              {VERIFY}
            </pre>
            <p className="mt-3 text-sm leading-relaxed text-faint">
              A failing endpoint emails you once, then stays quiet until it
              recovers. After {AUTO_PAUSE_AFTER} failures in a row it pauses.
            </p>
          </section>
        </aside>
      </div>
      {/* The add form: a slip over the page, like the project pages' forms. */}
      {ent.webhooks && room ? (
        <div id="slip-add-endpoint" popover="auto" className="slip slip-wide">
          <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
            <p className="slug">
              <strong>Add an endpoint</strong>
            </p>
            <button
              type="button"
              className="text-faint hover:text-ink"
              popoverTarget="slip-add-endpoint"
              popoverTargetAction="hide"
              aria-label="Close"
            >
              <CrossMark className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-4">
            <CreateWebhookForm projects={ownProjects} />
          </div>
        </div>
      ) : null}
    </main>
  );
}
