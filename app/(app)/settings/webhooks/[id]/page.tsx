import { and, asc, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { CogIcon } from "@/app/components/app-icons";
import { relativeTime } from "@/app/components/format";
import { CrossMark } from "@/app/components/proof-marks";
import { db } from "@/lib/db/client";
import { projects } from "@/lib/db/schema";
import { ensureLocalUser } from "@/lib/viewer";
import { getWebhookEndpointDeliveries } from "@/lib/webhooks";
import { deleteWebhookAction } from "../actions";
import { EditWebhookForm } from "../edit-form";
import { eventLabel } from "../events";
import { PauseResumeButton } from "../pause-button";
import { PendingButton } from "../pending-button";
import { endpointStatus } from "../status";

export const metadata: Metadata = {
  title: "Webhook deliveries · Offprint",
  robots: { index: false, follow: false },
};

// "2026-10-12 15:04:05": exact, because a delivery is something you go
// looking for in your own logs. The column header says UTC.
function stamp(d: Date): string {
  return d.toISOString().slice(0, 19).replace("T", " ");
}

export default async function WebhookDeliveriesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    page?: string;
    status?: string;
    event?: string;
    error?: string;
  }>;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const { id } = await params;
  const {
    page: pageParam,
    status: statusParam,
    event: eventParam,
    error,
  } = await searchParams;

  const result = await getWebhookEndpointDeliveries(user.id, id, {
    page: Number.parseInt(pageParam ?? "1", 10),
    status: statusParam,
    eventType: eventParam,
  });
  if (!result) notFound();
  const ownProjects = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.ownerId, user.id), isNull(projects.deletedAt)))
    .orderBy(asc(projects.createdAt));
  const {
    endpoint,
    deliveries,
    total,
    failed,
    overall,
    filters,
    page,
    pageSize,
    pageCount,
  } = result;
  const s = endpointStatus({ ...endpoint, deliveries: [] });
  const filtered = Boolean(filters.status || filters.eventType);

  // Links keep the filters; page 1 carries no page parameter.
  const href = (n: number) => {
    const q = new URLSearchParams();
    if (filters.status) q.set("status", filters.status);
    if (filters.eventType) q.set("event", filters.eventType);
    if (n > 1) q.set("page", String(n));
    const qs = q.toString();
    return `/settings/webhooks/${id}${qs ? `?${qs}` : ""}`;
  };
  const first = (page - 1) * pageSize + 1;

  return (
    <main className="app-page">
      <header>
        <p className="text-sm">
          <a href="/settings/webhooks" className="pencil-link">
            ← Webhooks
          </a>
        </p>
        <div className="mt-3 flex items-center justify-between gap-4">
          <h1 className="app-title">Deliveries</h1>
          <div className="flex shrink-0 gap-2">
            <PauseResumeButton
              id={endpoint.id}
              paused={Boolean(endpoint.pausedAt)}
              pausedReason={endpoint.pausedReason}
              from="detail"
              labeled
            />
            <button
              type="button"
              className="stamp stamp-small inline-flex items-center gap-1.5"
              popoverTarget="slip-edit-endpoint"
              aria-label="Endpoint settings"
              title="Endpoint settings"
            >
              <CogIcon className="h-4 w-4" />
              Settings
            </button>
          </div>
        </div>
        <p className="mt-2 break-all font-mono text-[0.9rem]">{endpoint.url}</p>
        <dl className="mt-4 grid max-w-xl grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
          <dt className="text-faint">Status</dt>
          <dd className={s.tone}>{s.label}</dd>
          <dt className="text-faint">Sends for</dt>
          <dd>
            {endpoint.projectNames.length > 0
              ? `Documents in ${endpoint.projectNames.join(", ")}`
              : "Every document you own"}
          </dd>
          <dt className="text-faint">Events</dt>
          <dd>
            <ul className="flex flex-col gap-1.5">
              {endpoint.eventTypes.map((type) => (
                <li key={type}>
                  {eventLabel(type)}
                  <span className="ml-2 font-mono text-[0.8rem] text-faint">
                    {type}
                  </span>
                </li>
              ))}
            </ul>
          </dd>
        </dl>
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

      <section className="mt-8" aria-labelledby="deliveries-h">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <h2 id="deliveries-h" className="app-section-title">
            {overall === 0
              ? "Attempts"
              : filtered
                ? `${total} of ${overall} attempts`
                : `${total} ${total === 1 ? "attempt" : "attempts"}${
                    failed ? `, ${failed} failed` : ""
                  }`}
          </h2>

          {overall > 0 ? (
            <form method="get" className="flex flex-wrap items-center gap-2">
              {filtered ? (
                <a
                  href={`/settings/webhooks/${id}`}
                  className="pencil-link mr-1 text-sm"
                >
                  Clear filters
                </a>
              ) : null}
              <select
                name="status"
                aria-label="Result"
                defaultValue={filters.status ?? ""}
                className="ruled-input ruled-input-sm"
              >
                <option value="">All results</option>
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
              </select>
              {endpoint.eventTypes.length > 1 ? (
                <select
                  name="event"
                  aria-label="Event"
                  defaultValue={filters.eventType ?? ""}
                  className="ruled-input ruled-input-sm"
                >
                  <option value="">All events</option>
                  {endpoint.eventTypes.map((type) => (
                    <option key={type} value={type}>
                      {eventLabel(type)}
                    </option>
                  ))}
                </select>
              ) : null}
              <button type="submit" className="stamp stamp-small">
                Apply
              </button>
            </form>
          ) : null}
        </div>

        {deliveries.length ? (
          <div className="card card-flush mt-4 overflow-x-auto">
            <table className="ledger ledger-tight w-full border-collapse text-[0.8rem]">
              <thead>
                <tr>
                  <th>When (UTC)</th>
                  <th>Event</th>
                  <th>Result</th>
                  <th>Took</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="whitespace-nowrap align-top">
                      {stamp(d.attemptedAt)}
                      <span className="ml-2 text-faint">
                        {relativeTime(d.attemptedAt)}
                      </span>
                    </td>
                    <td className="align-top">
                      <details>
                        <summary className="cursor-pointer">
                          <span className="font-mono text-[0.75rem]">
                            {d.eventType}
                          </span>
                          <span className="ml-2 text-faint">payload</span>
                        </summary>
                        <pre className="mt-2 max-h-72 w-max max-w-[36rem] overflow-auto rounded bg-shade p-3 font-mono text-[0.72rem] leading-relaxed">
                          {JSON.stringify(d.payload, null, 2)}
                        </pre>
                      </details>
                    </td>
                    <td className="align-top">
                      {d.status === "succeeded" ? (
                        <span className="text-human">
                          Succeeded · {d.responseCode}
                        </span>
                      ) : (
                        <span className="text-danger">
                          {d.error ?? "Failed"}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap align-top text-faint">
                      {d.durationMs === null ? "—" : `${d.durationMs} ms`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-card mt-4 p-8 text-center text-sm leading-relaxed text-faint">
            {overall === 0 ? (
              "Nothing has been sent to this endpoint yet."
            ) : (
              <>
                No attempts match these filters.{" "}
                <a href={`/settings/webhooks/${id}`} className="pencil-link">
                  Clear filters
                </a>
              </>
            )}
          </div>
        )}

        {pageCount > 1 ? (
          <nav
            aria-label="Pages of deliveries"
            className="mt-4 flex items-center justify-between gap-4 text-sm"
          >
            <span className="text-faint">
              {first}–{first + deliveries.length - 1} of {total}
            </span>
            <span className="flex items-center gap-4">
              {page > 1 ? (
                <a href={href(page - 1)} className="pencil-link">
                  ← Newer
                </a>
              ) : (
                <span className="text-faint">← Newer</span>
              )}
              <span className="text-faint">
                Page {page} of {pageCount}
              </span>
              {page < pageCount ? (
                <a href={href(page + 1)} className="pencil-link">
                  Older →
                </a>
              ) : (
                <span className="text-faint">Older →</span>
              )}
            </span>
          </nav>
        ) : null}
        <p className="mt-3 text-sm text-faint">
          Each event is sent once and never retried. The newest 100 attempts are
          kept.
        </p>
      </section>
      <div id="slip-edit-endpoint" popover="auto" className="slip slip-wide">
        <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
          <p className="slug">
            <strong>Endpoint settings</strong>
          </p>
          <button
            type="button"
            className="text-faint hover:text-ink"
            popoverTarget="slip-edit-endpoint"
            popoverTargetAction="hide"
            aria-label="Close"
          >
            <CrossMark className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="mt-4 flex flex-col gap-6">
          <EditWebhookForm
            endpointId={endpoint.id}
            url={endpoint.url}
            events={endpoint.eventTypes}
            chosenProjects={endpoint.projectIds ?? []}
            projects={ownProjects}
          />
          <form
            action={deleteWebhookAction}
            className="border-t border-rule pt-4"
          >
            <input type="hidden" name="endpoint_id" value={endpoint.id} />
            <PendingButton className="stamp stamp-small stamp-danger">
              Delete endpoint
            </PendingButton>
          </form>
        </div>
      </div>
    </main>
  );
}
