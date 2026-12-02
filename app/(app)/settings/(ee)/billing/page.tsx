import { and, count, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CrossMark, TickMark } from "@/app/components/proof-marks";
import { billingEnabled, billingSummary } from "@/ee/lib/billing";
import { GRACE_DAYS } from "@/ee/lib/billing-status";
import { PLANS, type PlanId } from "@/ee/lib/plans";
import { db } from "@/lib/db/client";
import { documents, projects } from "@/lib/db/schema";
import { getEntitlements } from "@/lib/entitlements";
import { formatBytes, storageUsage } from "@/lib/quota";
import { ensureLocalUser } from "@/lib/viewer";
import { openPortalAction, startCheckoutAction } from "./actions";

export const metadata: Metadata = {
  title: "Billing · Offprint",
  robots: { index: false, follow: false },
};

const dateFmt = (d: Date) =>
  d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

function Usage({
  label,
  used,
  limit,
  format = (n: number) => n.toLocaleString(),
}: {
  label: string;
  used: number;
  limit: number | null;
  format?: (n: number) => string;
}) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-faint">{label}</span>
        <span className="num">
          {format(used)}
          {limit !== null ? (
            <span className="text-faint"> / {format(limit)}</span>
          ) : null}
        </span>
      </div>
      {limit !== null ? (
        <div className="meter mt-2" data-warn={pct >= 85 || undefined}>
          <span style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{
    checkout?: string;
    error?: string;
    interval?: string;
  }>;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const { checkout, error, interval } = await searchParams;

  const [ent, { subscription }, usage, [projectCount], [privateCount]] =
    await Promise.all([
      getEntitlements(user.id),
      billingSummary(user.id),
      storageUsage(user.id),
      db
        .select({ n: count() })
        .from(projects)
        .where(and(eq(projects.ownerId, user.id), isNull(projects.deletedAt))),
      db
        .select({ n: count() })
        .from(documents)
        .where(
          and(
            eq(documents.ownerId, user.id),
            eq(documents.visibility, "private"),
            isNull(documents.deletedAt),
          ),
        ),
    ]);
  const plan = PLANS[ent.plan as PlanId];
  const enabled = billingEnabled();
  const readOnlyPrivate = !ent.privateDocuments && privateCount.n > 0;
  const preferYearly = interval === "year";

  return (
    <main className="app-page">
      <header>
        <p className="text-sm">
          <a href="/settings" className="pencil-link">
            ← Settings
          </a>
        </p>
        <h1 className="app-title mt-3">Plan &amp; billing</h1>
        <p className="app-sub">
          What your account includes, what it's using, and how you pay.
        </p>
      </header>

      {checkout === "success" ? (
        <p className="margin-note mt-6 flex items-baseline gap-2">
          <TickMark className="h-3 w-3.5 shrink-0 self-center" />
          Payment received. Your plan updates within a minute; refresh if it
          still says Free.
        </p>
      ) : null}
      {error ? (
        <p
          className="margin-note mt-6 flex items-baseline gap-2 text-agent"
          role="alert"
        >
          <CrossMark className="h-3 w-3 shrink-0 self-center" />
          {error}
        </p>
      ) : null}

      <div className="mt-8 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section className="card" aria-labelledby="plan-h">
          <h2 id="plan-h" className="app-section-title">
            Your plan
          </h2>
          <p className="mt-3 text-3xl font-semibold tracking-tight">
            {plan.name}
          </p>

          {ent.source === "grant" ? (
            <p className="mt-2 text-sm text-faint">
              Assigned to your account by Offprint. Nothing to pay.
            </p>
          ) : subscription ? (
            <p className="mt-2 text-sm text-faint">
              {subscription.interval === "year" ? "Yearly" : "Monthly"} billing.{" "}
              {subscription.status === "past_due" ? (
                <strong className="text-agent">
                  Your last payment failed. Update your card within {GRACE_DAYS}{" "}
                  days to keep {plan.name}.
                </strong>
              ) : subscription.cancelAtPeriodEnd &&
                subscription.currentPeriodEnd ? (
                <>
                  Ends on {dateFmt(subscription.currentPeriodEnd)}. After that
                  your account moves to Free and private documents become
                  read-only.
                </>
              ) : subscription.currentPeriodEnd ? (
                <>Renews on {dateFmt(subscription.currentPeriodEnd)}.</>
              ) : null}
            </p>
          ) : (
            <p className="mt-2 text-sm text-faint">
              Public documents, free forever.
            </p>
          )}

          {readOnlyPrivate ? (
            <p className="margin-note mt-5">
              {privateCount.n} private document
              {privateCount.n === 1 ? " is" : "s are"} read-only. They stay
              private and readable; upgrade to edit them again.
            </p>
          ) : null}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            {!enabled ? (
              <p className="text-sm text-faint">Billing isn't enabled yet.</p>
            ) : subscription ? (
              <form action={openPortalAction}>
                <button type="submit" className="stamp">
                  Manage billing
                </button>
              </form>
            ) : ent.plan === "free" ? (
              <>
                <form action={startCheckoutAction}>
                  <input type="hidden" name="interval" value="month" />
                  <button
                    type="submit"
                    className={`stamp ${preferYearly ? "" : "stamp-agent"}`}
                    data-track="cta_click"
                    data-track-label="upgrade_pro_monthly"
                    data-track-location="billing"
                  >
                    Upgrade to Pro · $6/month
                  </button>
                </form>
                <form action={startCheckoutAction}>
                  <input type="hidden" name="interval" value="year" />
                  <button
                    type="submit"
                    className={`stamp ${preferYearly ? "stamp-agent" : ""}`}
                    data-track="cta_click"
                    data-track-label="upgrade_pro_yearly"
                    data-track-location="billing"
                  >
                    $60/year
                  </button>
                </form>
                <a href="/pricing" className="pencil-link text-sm">
                  Compare plans
                </a>
              </>
            ) : null}
          </div>
        </section>

        <aside className="card" aria-labelledby="usage-h">
          <h2 id="usage-h" className="app-section-title">
            Usage
          </h2>
          <div className="mt-4 flex flex-col gap-4">
            <Usage
              label="Documents"
              used={usage.liveDocs}
              limit={ent.maxLiveDocuments}
            />
            <Usage
              label="Storage"
              used={usage.totalBytes}
              limit={ent.maxTotalBytes}
              format={formatBytes}
            />
            <Usage
              label="Projects"
              used={projectCount.n}
              limit={ent.maxProjects}
            />
          </div>
          <dl className="mt-5 flex flex-col gap-1.5 text-sm">
            {(
              [
                ["Private documents", ent.privateDocuments],
                ["Custom URLs", ent.cleanUrls],
                ["Share links", ent.shareLinks],
                ["View counts", ent.viewCounts],
                ["Read receipts", ent.readReceipts],
              ] as const
            ).map(([label, on]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-faint">{label}</dt>
                <dd>{on ? "Included" : "—"}</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>
    </main>
  );
}
