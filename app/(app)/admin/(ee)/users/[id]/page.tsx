import { and, desc, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { relativeTime } from "@/app/components/format";
import { planHistoryFor } from "@/ee/lib/plan-admin";
import {
  FEATURE_KEYS,
  LIMIT_KEYS,
  PLAN_IDS,
  PLANS,
  type PlanId,
} from "@/ee/lib/plans";
import { db } from "@/lib/db/client";
import { limitOverrides, planGrants, users } from "@/lib/db/schema";
import { sendHistory } from "@/lib/email-events";
import { getEntitlements } from "@/lib/entitlements";
import {
  clearLimitOverrideAction,
  grantPlanAction,
  revokePlanGrantAction,
  setLimitOverrideAction,
} from "../../actions";
import { SendTable } from "../../outreach/send-table";

export const metadata: Metadata = {
  title: "User plan · Admin · Offprint",
  robots: { index: false, follow: false },
};

function show(value: number | boolean | null): string {
  if (value === null) return "Unlimited";
  if (typeof value === "boolean") return value ? "On" : "Off";
  return value.toLocaleString();
}

// One account's plan: where it comes from, its effective limits, the
// overrides on top, and the history of every change.
export default async function AdminUserPlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id } = await params;
  const { error } = await searchParams;
  const user = await db.query.users.findFirst({ where: eq(users.id, id) });
  if (!user) notFound();

  const [ent, grant, overrides, history, emails] = await Promise.all([
    getEntitlements(id),
    db.query.planGrants.findFirst({
      where: and(eq(planGrants.userId, id), isNull(planGrants.revokedAt)),
      orderBy: desc(planGrants.createdAt),
    }),
    db.select().from(limitOverrides).where(eq(limitOverrides.userId, id)),
    planHistoryFor(id),
    sendHistory({ userId: id, limit: 20 }),
  ]);
  const keys = [...LIMIT_KEYS, ...FEATURE_KEYS];

  return (
    <>
      <p className="text-sm">
        <a href="/admin/users" className="pencil-link">
          ← Users
        </a>
      </p>
      <h2 className="mt-4 text-xl font-semibold">
        @{user.handle}{" "}
        <span className="text-base font-normal text-faint">{user.email}</span>
      </h2>
      <p className="mt-1 text-sm text-faint">
        On{" "}
        <strong className="text-ink">{PLANS[ent.plan as PlanId].name}</strong>
        {ent.source === "grant"
          ? " by admin grant"
          : ent.source === "subscription"
            ? " by subscription"
            : " (default)"}
        .
      </p>

      {error ? (
        <p className="margin-note mt-4 text-agent" role="alert">
          {error}
        </p>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="card" aria-labelledby="grant-h">
          <h3 id="grant-h" className="app-section-title">
            Plan grant
          </h3>
          <p className="mt-2 text-sm text-faint">
            A granted plan wins over any subscription while it lasts.
          </p>
          {grant ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
              <span>
                <strong>{grant.plan}</strong> · {grant.reason}
                {grant.expiresAt
                  ? ` · until ${grant.expiresAt.toISOString().slice(0, 10)}`
                  : ""}
              </span>
              <form action={revokePlanGrantAction}>
                <input type="hidden" name="user_id" value={id} />
                <button
                  type="submit"
                  className="stamp stamp-small stamp-danger"
                >
                  Revoke
                </button>
              </form>
            </div>
          ) : null}
          <form action={grantPlanAction} className="mt-5 flex flex-col gap-3">
            <input type="hidden" name="user_id" value={id} />
            <label className="text-sm">
              Plan
              <select name="plan" className="ruled-input mt-1 w-full">
                {PLAN_IDS.map((p) => (
                  <option key={p} value={p}>
                    {PLANS[p].name}
                    {PLANS[p].public ? "" : " (internal)"}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Reason
              <input
                name="reason"
                required
                placeholder="Early user, press, partner deal…"
                className="ruled-input mt-1 w-full"
              />
            </label>
            <label className="text-sm">
              Expires (optional)
              <input
                type="date"
                name="expires_at"
                className="ruled-input mt-1 w-full"
              />
            </label>
            <button type="submit" className="stamp stamp-agent self-start">
              {grant ? "Replace grant" : "Grant plan"}
            </button>
          </form>
        </section>

        <section className="card" aria-labelledby="override-h">
          <h3 id="override-h" className="app-section-title">
            Limit overrides
          </h3>
          <p className="mt-2 text-sm text-faint">
            Replace one limit for this account. Numbers, “unlimited”, or on/off
            for features.
          </p>
          {overrides.length ? (
            <ul className="mt-4 flex flex-col text-sm">
              {overrides.map((o) => (
                <li
                  key={o.key}
                  className="flex items-center justify-between gap-3 border-b border-rule py-2"
                >
                  <span>
                    <strong>{o.key}</strong> ={" "}
                    {(FEATURE_KEYS as string[]).includes(o.key)
                      ? show((o.value ?? 0) !== 0)
                      : show(o.value)}{" "}
                    <span className="text-faint">
                      · {o.reason}
                      {o.expiresAt
                        ? ` · until ${o.expiresAt.toISOString().slice(0, 10)}`
                        : ""}
                    </span>
                  </span>
                  <form action={clearLimitOverrideAction}>
                    <input type="hidden" name="user_id" value={id} />
                    <input type="hidden" name="key" value={o.key} />
                    <button type="submit" className="stamp stamp-small">
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          ) : null}
          <form
            action={setLimitOverrideAction}
            className="mt-5 flex flex-col gap-3"
          >
            <input type="hidden" name="user_id" value={id} />
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm">
                Limit
                <select name="key" className="ruled-input mt-1 w-full">
                  {keys.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                Value
                <input
                  name="value"
                  placeholder="10, unlimited, on"
                  className="ruled-input mt-1 w-full"
                />
              </label>
            </div>
            <label className="text-sm">
              Reason
              <input
                name="reason"
                required
                className="ruled-input mt-1 w-full"
              />
            </label>
            <label className="text-sm">
              Expires (optional)
              <input
                type="date"
                name="expires_at"
                className="ruled-input mt-1 w-full"
              />
            </label>
            <button type="submit" className="stamp self-start">
              Set override
            </button>
          </form>
        </section>
      </div>

      <section className="card mt-6" aria-labelledby="effective-h">
        <h3 id="effective-h" className="app-section-title">
          Effective limits
        </h3>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          {keys.map((k) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="text-faint">{k}</dt>
              <dd className="num">{show(ent[k])}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="card mt-6" aria-labelledby="history-h">
        <h3 id="history-h" className="app-section-title">
          History
        </h3>
        {history.length ? (
          <ul className="mt-4 flex flex-col text-sm">
            {history.map((e) => (
              <li
                key={e.id}
                className="flex justify-between gap-4 border-b border-rule py-2"
              >
                <span>
                  <strong>{e.kind}</strong>{" "}
                  <span className="font-mono text-xs text-faint">
                    {JSON.stringify(e.detail)}
                  </span>
                </span>
                <span className="shrink-0 text-faint">
                  {relativeTime(e.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-faint">No plan changes yet.</p>
        )}
      </section>

      <section
        className="card card-flush relative mt-6 overflow-x-auto"
        aria-labelledby="emails-h"
      >
        <div className="card-head flex items-center justify-between">
          <h3 id="emails-h" className="app-section-title">
            Product emails
            {user.marketingOptOutAt ? (
              <span className="mark mark-agent ml-2">Unsubscribed</span>
            ) : null}
            {user.emailSuppressedAt ? (
              <span className="mark mark-agent ml-2">
                Suppressed: {user.emailSuppressedReason}
              </span>
            ) : null}
          </h3>
          <a
            href={`/admin/outreach/log?user=${id}`}
            className="pencil-link text-sm"
          >
            Full log
          </a>
        </div>
        {emails.length ? (
          <SendTable rows={emails} showPerson={false} />
        ) : (
          <p className="p-5 text-sm text-faint">None sent.</p>
        )}
      </section>
    </>
  );
}
