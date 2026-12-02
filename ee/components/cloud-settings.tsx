import { setProductEmailsAction } from "@/app/(app)/settings/(ee)/email-actions";
import { PLANS, type PlanId } from "@/ee/lib/plans";
import type { users } from "@/lib/db/schema";
import type { Entitlements } from "@/lib/entitlements";

// Cloud edition sections of /settings: product emails and the plan.
export function CloudSettingsSections({
  user,
  ent,
}: {
  user: typeof users.$inferSelect;
  ent: Entitlements;
}) {
  const plan = PLANS[ent.plan as PlanId];
  return (
    <>
      <section
        className="card flex flex-wrap items-start justify-between gap-4"
        aria-labelledby="emails-h"
      >
        <div className="min-w-0 max-w-[52ch]">
          <h2 id="emails-h" className="app-section-title">
            Product emails
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-faint">
            Occasional getting-started tips and plan suggestions, at most one
            every few days. {user.marketingOptOutAt ? "Off." : "On."} Comment,
            invite and review notifications are separate and always sent.
          </p>
        </div>
        <form action={setProductEmailsAction} className="shrink-0">
          <input
            type="hidden"
            name="enabled"
            value={user.marketingOptOutAt ? "1" : "0"}
          />
          <button type="submit" className="stamp stamp-small">
            {user.marketingOptOutAt ? "Turn on" : "Turn off"}
          </button>
        </form>
      </section>

      <section
        className="card flex flex-wrap items-start justify-between gap-4"
        aria-labelledby="billing-h"
      >
        <div className="min-w-0 max-w-[52ch]">
          <h2 id="billing-h" className="app-section-title">
            Plan &amp; billing
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-faint">
            You're on <strong className="text-ink">{plan.name}</strong>.
            {ent.privateDocuments
              ? ""
              : " Private documents come with Pro, $6/mo."}
          </p>
        </div>
        <a href="/settings/billing" className="stamp stamp-small shrink-0">
          Manage plan
        </a>
      </section>
    </>
  );
}
