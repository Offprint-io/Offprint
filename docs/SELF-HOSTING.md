# Self-hosting Offprint

This runs the community edition of Offprint on your own server: every feature,
no plan limits, no billing. It is AGPL-3.0 (see `/LICENSE`). If you change it
and let other people use it over a network, you must offer them your changed
source.

You need:

- A server with Docker and Docker Compose, and a domain pointing at it.
- TLS in front of port 3000 (Caddy, nginx, Traefik or your platform's load
  balancer). Agents' OAuth requires HTTPS outside `localhost`.
- A [Clerk](https://clerk.com) application for sign-in. The free tier is
  enough.
- Optional: a [Resend](https://resend.com) account for email notifications.

## 1. Configure

```sh
git clone https://github.com/Offprint-io/Offprint.git
cd Offprint
cp .env.example .env
```

Fill in `.env`:

| Variable | Value |
|---|---|
| `SITE_URL` | Your public origin, e.g. `https://docs.example.com` |
| `POSTGRES_PASSWORD` | Any strong password |
| `TOKEN_HASH_PEPPER` | `openssl rand -hex 32`. Never change it later: every agent and API key would be signed out |
| `CRON_SECRET` | `openssl rand -hex 32` |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk dashboard → your application → API keys |

In Clerk, add your domain under **Domains**, and set the sign-in and sign-up
paths to `/sign-in` and `/sign-up` (they're in `.env.example` already).

## 2. Start

```sh
docker compose up -d --build
```

This starts four services:

| Service | What it does |
|---|---|
| `db` | Postgres 17, data in the `db` volume |
| `migrate` | Applies database migrations, then exits. Runs on every `up` |
| `app` | Offprint on port 3000 (`PORT` changes the host port) |
| `cron` | Calls the two daily maintenance jobs (history and audit-log retention) |

Check it:

```sh
docker compose ps
curl -s localhost:3000/.well-known/oauth-authorization-server | head -c 300
```

The second command should print JSON whose `issuer` is your `SITE_URL`.

## 3. First sign-in and admin

1. Open your `SITE_URL`, sign up and claim a handle.
2. Make yourself an admin, either way:
   - In Clerk → Users → you → Metadata → Public, set `{"role": "admin"}`; or
   - find your user id in the database
     (`docker compose exec db psql -U offprint -c "select id, handle from users"`),
     put it in `ADMIN_USER_IDS` in `.env`, and `docker compose up -d`.
3. `/admin` now opens: dashboard, users, documents and abuse reports.

## 4. Connect an agent

Add `https://<your SITE_URL>/mcp` as a remote MCP server in your client
(Claude, ChatGPT, Grok Build, Zed and others). The **Connect** page on your
instance has step-by-step instructions for each client, already pointing at
your server. The first connection opens your browser to sign in and approve.

For scripts, create an API key under **Settings → API keys** and call
`POST /api/v1/<tool>`; the OpenAPI document is at `/api/v1/openapi.json`.

## 5. Optional services

| Feature | Set | Without it |
|---|---|---|
| Email notifications (comments, invites, reviews) | `RESEND_API_KEY`, `EMAIL_FROM` (a verified Resend domain) | No email is sent; everything else works |
| Email delivery tracking | `RESEND_WEBHOOK_SECRET`, plus a Resend webhook to `/api/webhooks/resend` | Sends aren't marked delivered/bounced |
| Profile sync from Clerk | `CLERK_WEBHOOK_SIGNING_SECRET`, plus a Clerk webhook to `/api/webhooks/clerk` (`user.created`, `user.updated`, `user.deleted`) | Accounts are still created on first sign-in; later name, email and avatar changes in Clerk, and deletions, aren't mirrored |
| Comment anchors that survive heavy rewording | `AI_GATEWAY_API_KEY` | That one fallback is skipped; a comment whose passage was rewritten beyond recognition is shown as detached instead of guessed |
| Analytics | `NEXT_PUBLIC_GA_MEASUREMENT_ID`, `GA_API_SECRET` | No analytics. Nothing is sent anywhere |

After changing `.env`, run `docker compose up -d`. Changing `SITE_URL` or the
Clerk publishable key needs `docker compose up -d --build`, because both are
built into the browser bundle.

## Upgrading

```sh
git pull
docker compose up -d --build
```

`migrate` applies new migrations before the app starts. Back up first:

```sh
docker compose exec db pg_dump -U offprint offprint > offprint-$(date +%F).sql
```

## Without Docker

Node 24 and pnpm 10:

```sh
pnpm install
export $(grep -v '^#' .env | xargs)    # or load .env however you prefer
export DATABASE_URL=postgres://user:pass@host:5432/offprint
pnpm exec drizzle-kit migrate
pnpm build && pnpm start
```

Schedule the two jobs daily with any scheduler:

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" $SITE_URL/api/cron/history-retention
curl -fsS -H "Authorization: Bearer $CRON_SECRET" $SITE_URL/api/cron/audit-retention
```

Any recent Postgres should work, including managed ones (tested with 17). `DATABASE_URL` on
`*.neon.tech` uses Neon's HTTP driver; anything else uses node-postgres
(`DATABASE_DRIVER` overrides).

## What's different from offprint.io

offprint.io runs the cloud edition (`OFFPRINT_EDITION=cloud`): plans and
limits, Stripe billing, a pricing page and product emails. That code is in
`ee/` under a commercial license and is never used by a self-hosted community
instance. Questions or a commercial license: jon@jonrapp.dev.

## Troubleshooting

| Symptom | Check |
|---|---|
| Agent can't finish connecting | `SITE_URL` must be the exact HTTPS origin the agent uses, and `/.well-known/oauth-authorization-server` must show it as `issuer` |
| Sign-in page is blank or loops | Your domain is added in Clerk, and the publishable key in the image matches (`--build` after changing it) |
| `migrate` exits with an error | `docker compose logs migrate`; usually a wrong `POSTGRES_PASSWORD` after the volume was created with another one |
| No emails | `RESEND_API_KEY` set and `EMAIL_FROM` on a domain verified in Resend; `EMAIL_SUPPRESS=1` turns sending off |
| Admin link missing | Clerk role or `ADMIN_USER_IDS` (step 3); the Clerk role can take five minutes to show |
