# ee/ — Offprint cloud edition

Code here (and in every `(ee)` route group under `app/`) is under the
**Offprint Commercial License** ([`ee/LICENSE`](./LICENSE)), not the AGPL. You
can read it, run it in development and send patches. Production use needs a
commercial agreement: email **jon@jonrapp.dev**. There is no license key.

Everything else in the repository is AGPL-3.0 and runs on its own.

## Editions

| | Community (default) | Cloud (`OFFPRINT_EDITION=cloud`) |
|---|---|---|
| Limits and features | Everything on, no limits | Plans (Free, Pro, Team, internal grants) with per-account overrides |
| Billing | None | Stripe checkout, portal, webhook, daily reconcile |
| `/pricing`, `/settings/billing` | 404 | Yes |
| Upgrade prompts | Never fire | Recorded as upgrade signals |
| Product (lifecycle) emails | None | Daily cron, admin Outreach tab, unsubscribe link |
| Admin | Dashboard, users, documents, reports | Plus plan grants, overrides, outreach |

Transactional email (comment, invite, review notifications) is core and works
in both editions.

## What's here

| Path | What it does |
|---|---|
| `ee/lib/plans.ts` | The plan catalogue: limits and features per plan |
| `ee/lib/entitlements.ts` | An account's plan (grant, else subscription, else Free) plus overrides |
| `ee/lib/billing.ts`, `billing-status.ts` | Stripe mirror, checkout, portal, reconcile |
| `ee/lib/plan-admin.ts` | Admin plan grants and limit overrides, with history |
| `ee/lib/upgrade-signals.ts` | Records each paid wall an account hits |
| `ee/lib/lifecycle*.ts`, `outreach-metrics.ts` | Product emails and their metrics |
| `ee/components/` | Cloud-only pieces of core pages (settings, admin overview, past-due banner) |
| `ee/stripe-setup.mjs` | Creates the Stripe products and prices |
| `app/(ee)/pricing` | The pricing page |
| `app/(app)/settings/(ee)/` | Billing settings, product-email toggle |
| `app/(app)/admin/(ee)/` | Admin: per-user plan page, Outreach |
| `app/api/(ee)/` | Stripe webhook, billing and lifecycle crons, unsubscribe |

Each `(ee)` route group has a layout (or, for API routes, a check in each
handler) that returns 404 unless the edition is cloud.

## Where core reaches in

Core never imports `ee/` at the top level of a module that runs in the
community edition, except for these seams, each behind `isCloud()`
(`lib/edition.ts`):

- `lib/entitlements.ts` — `getEntitlements()` loads `ee/lib/entitlements.ts`.
- `lib/paywall.ts` — `paywall()` loads `ee/lib/upgrade-signals.ts`.
- `app/(app)/layout.tsx` — the past-due banner.
- `app/(app)/settings/page.tsx` — plan and product-email sections.
- `app/(app)/admin/page.tsx` — paid walls and product-email cards.

`lib/testing/fixtures.ts` imports the `PlanId` type for the cloud test
suites; types have no runtime effect.

Keep it that way: new paid behaviour goes behind a limit or feature in
`lib/limits.ts` (core, always on in community) with the plan values in
`ee/lib/plans.ts`.
