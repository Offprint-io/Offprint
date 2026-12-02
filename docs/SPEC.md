# Offprint — Technical Spec

**Name:** Offprint · **Domain:** `offprint.io` (was `offprint.sh` until 2026-10-08) · **Status:** Draft v3 · **Date:** 2026-09-01
**Core thesis: validated.** Milestone 0 (comment re-anchoring) passed at 84% with zero false
anchors. §9 amended with its findings.

> *An offprint is a separately-printed copy of a single article that authors sent directly to
> colleagues. Before the internet it was the mechanism for circulating your work to peers for
> reading and response — publication, circulation, and feedback in one object.*

Positioning: a document host whose primary author is an LLM agent and whose primary reader is
a human. Agents publish Markdown over MCP; people read, collaborate, and respond.

> This is the original design spec, kept for context. Some sections describe plans that
> changed during the build; the code is the source of truth.

Changes from v1: Clerk replaces both Auth.js and the hand-rolled OAuth server (§5);
content storage is now an abstraction with a Postgres→R2 migration path (§4); documents
have members with roles, not just an owner (§3).

---

## 1. Product definition

A document host whose *primary* client is an LLM agent, not a human. Agents write Markdown
through an MCP server; humans read, review, and comment through the web app.

**P0:** an agent authenticates via OAuth and can create, update, read, list, and delete
Markdown documents that render at a stable URL. Documents have one owner and any number of
contributors. Every write produces a revision with agent-level provenance.

**P1 (fast follow):** comments agents can read and resolve; revision diffs in the UI.

**Non-goals for P0:** real-time collaborative editing, WYSIWYG, orgs/teams as first-class
objects, custom domains, search indexing.

### Visibility semantics

| State | Who can read | Indexed | Requires |
|---|---|---|---|
| `public` | owner + members + **anyone with the link** | **No** — `noindex` + `robots.txt` + `X-Robots-Tag` | free account |
| `private` | owner + members only | No | owner has an active subscription |

"Public" means *unlisted*, not *published to the web*. Documents are not an SEO surface,
which removes the slop-farm risk almost entirely.

Only Offprint's own marketing pages are indexable (landing, terms, privacy, and future
pricing/docs/FAQ pages). `robots.txt` disallows every document, app, auth, and MCP path
(`/@`, `/d/`, `/u/`, `/mcp`, `/oauth/`, `/invite/`, `/api/`, `/dashboard`, `/projects`,
`/settings`, `/admin`, sign-in/up), and reading pages also carry `X-Robots-Tag: noindex`
and a robots meta, so a stray inbound link can't surface one. Marketing pages are listed in
`app/sitemap.ts` and described for answer engines in `/llms.txt` (`lib/llms.ts`) and the
landing's JSON-LD; a new marketing page goes in both, with a canonical URL and
`OPEN_GRAPH_BASE` from `lib/site.ts`.

**One exception — the site account's guides (2026-10-08).** Documents owned by `@offprint`
(`SITE_HANDLE`, a reserved handle assignable only in the database) can be opted into
indexing by an admin (Admin → Documents → Index), so we dogfood publishing our own guides.
`documents.indexable` is honoured only while the document is also public, live, and owned by
that account (`isIndexable`, `lib/indexing.ts`); making it private or deleting it takes it
out of search without clearing the flag. Indexable documents get an exact-path `Allow` in
`robots.txt`, a sitemap entry, an `llms.txt` listing, `index, follow`, a canonical URL, and
Article JSON-LD; `proxy.ts` skips its blanket `X-Robots-Tag` for `/@offprint/<slug>` only.
History, share, and `/d/` pages stay noindex. No other account's documents can be indexed.

Public never means world-*writable*. Write access is always the membership table (§3).

> **Slug enumeration — RESOLVED 2026-09-01.** "Public" means unlisted, which only holds if
> the URL cannot be guessed. A clean slug at `/@handle/roadmap` is trivially discoverable
> because handles are enumerable.
>
> **Every slug carries a 6-char base62 suffix** (`/@jrapp/roadmap-k3n8qz`) — including
> caller-supplied ones. A `slug` argument to `publish_document` controls the readable stem
> only, never the whole path, and the tool description says so, so agents read `slug` and
> `url` from the response rather than constructing them. `lib/documents.ts` `createDocument`
> is the only writer; there is no rename path that could reintroduce a clean slug.
>
> Vanity (unsuffixed) slugs remain a deliberate future paid feature. When added, gate them
> behind an explicit opt-out — do not revert this default. The regression test
> `suffixes caller-supplied slugs instead of using them verbatim` guards the property.

### Billing

**$3/mo** (Stripe, monthly). The gate is *creating or switching a document to private*.

- **Gated on the owner, not the reader.** A free user can be a contributor on a paid user's
  private document. This makes the paid tier more valuable rather than less — invite your
  team — without letting free accounts create private docs.
- **On lapse:** existing private documents **stay private, forever, and remain readable
  by the owner and members, but become read-only** until the owner is on a plan with
  private documents again (decided 2026-10-08). Creating new private documents stops.
  Never auto-publish a private doc; that is an unrecoverable trust failure.

---

## 2. Stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Next.js 15+ (App Router), TypeScript strict | One deploy target for web + API + MCP |
| Host | Vercel | Requested |
| Styling | Tailwind CSS v4 | Requested |
| **Human auth** | **Clerk** — identity provider only | Sign-in UI, social providers, MFA, user records. **Not** the OAuth AS for MCP clients (§5) |
| **MCP client auth** | **Our own OAuth 2.1 AS** | Every endpoint an MCP client touches is on our domain (§5) |
| MCP | `mcp-handler@^2` + `@modelcontextprotocol/server@^2` + `zod@^4` | Vercel's handler; **no Redis** in v2 |
| DB | Neon Postgres (serverless HTTP driver) | No connection-pool problem in serverless |
| ORM | Drizzle | Thin, plain SQL, no engine binary — good cold starts |
| Blob | Cloudflare R2 via `@aws-sdk/client-s3` | §4 — behind an interface, not wired up in P0 |
| Markdown | unified / remark / rehype + `rehype-sanitize` + Shiki | Server-side render, strict allowlist |
| Payments | Stripe Checkout + Customer Portal | Minimum surface area |
| Email | Resend | Contributor invites, comment notifications (P1) |

Node 20+ required by `mcp-handler` 2.x.

### Repo layout

```
app/
  (marketing)/page.tsx
  @[handle]/[slug]/page.tsx
  @[handle]/[slug]/history/page.tsx
  @[handle]/[slug]/history/[rev]/page.tsx
  @[handle]/[slug]/share/page.tsx        # member management
  dashboard/page.tsx                     # owned + shared-with-me
  settings/page.tsx
  invite/[token]/page.tsx
  [transport]/route.ts                   # MCP: serves /mcp and /sse
  .well-known/
    oauth-protected-resource/mcp/route.ts
    oauth-authorization-server/route.ts
  api/
    webhooks/clerk/route.ts
    webhooks/stripe/route.ts
lib/
  db/{schema.ts,client.ts,migrations/}
  content/{store.ts,postgres.ts,r2.ts}   # §4 — the indirection
  mcp/{tools.ts,authz.ts,errors.ts}
  markdown/{render.ts,sanitize-schema.ts}
  {quota.ts,billing.ts,members.ts}
```

---

## 3. Data model

### 3.1 Identity — Clerk owns credentials, we keep a mirror

Clerk owns credentials and human sessions, and **nothing else** — MCP client OAuth is ours
(§5). We keep a local `users` row because we need foreign keys, a handle namespace, and joins
that a REST call to Clerk can't serve.

```sql
create table users (
  id             uuid primary key default gen_random_uuid(),
  clerk_user_id  text unique not null,           -- the join key
  handle         citext unique not null,          -- /@handle, claimed in our app
  email          citext not null,                 -- mirrored for invite matching
  display_name   text,
  avatar_url     text,
  created_at     timestamptz not null default now(),
  suspended_at   timestamptz                      -- admin kill switch
);
create index on users (email);
```

Synced by a Clerk webhook (`user.created`, `user.updated`, `user.deleted`) at
`/api/webhooks/clerk`, verified with Svix. **Never store app data in Clerk's
`publicMetadata`** — it isn't queryable and you'll regret it the first time you need
"all documents by users on a lapsed plan."

`user.deleted` soft-deletes and anonymizes rather than cascading, so revision history
doesn't develop holes.

### 3.2 Documents and membership

```sql
create table documents (
  id              uuid primary key default gen_random_uuid(),
  short_code      text unique not null,           -- stable, transfer-proof identifier
  owner_id        uuid not null references users(id),   -- exactly one, always
  slug            text not null,
  title           text not null,
  visibility      text not null default 'public'
                  check (visibility in ('public','private')),
  head_revision   integer not null default 1,
  content_bytes   integer not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  unique (owner_id, slug)
);
create index on documents (owner_id, updated_at desc) where deleted_at is null;

-- Every access decision reads from here. The owner also gets a row (role='owner'),
-- so there is exactly one code path for permission checks.
create table document_members (
  document_id  uuid not null references documents(id) on delete cascade,
  user_id      uuid not null references users(id) on delete cascade,
  role         text not null check (role in ('owner','editor','commenter','viewer')),
  invited_by   uuid references users(id),
  created_at   timestamptz not null default now(),
  primary key (document_id, user_id)
);
create index on document_members (user_id, role);

-- Exactly one owner per document, enforced by the database, not by application code.
create unique index one_owner_per_document
  on document_members (document_id) where role = 'owner';
```

`documents.owner_id` is denormalized from the membership table. It's redundant on purpose:
it drives the URL namespace and quota accounting, and it keeps the common query
(`list my documents`) from needing a join. A trigger or a single `transferOwnership()`
function keeps the two in sync — do not let arbitrary code write `owner_id` directly.

**Role capabilities:**

| | read | comment | write content | manage members | delete | transfer | approve |
|---|---|---|---|---|---|---|---|
| `owner` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `editor` | ✓ | ✓ | ✓ | | | | ✓ |
| `commenter` | ✓ | ✓ | | | | | ✓ |
| `viewer` | ✓ | | | | | | |
| link (public doc) | ✓ | | | | | | |
| link (private doc) | | | | | | | |

`approve` (2026-10-12) records a review decision on a document whose approvals are on
(§9.1). Commenters hold it so reviewers never need a paid seat.

**Invites** — contributors are often invited before they have accounts:

```sql
create table document_invites (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references documents(id) on delete cascade,
  email        citext not null,
  role         text not null check (role in ('editor','commenter','viewer')),
  token_hash   text unique not null,              -- sha256 of the emailed token
  invited_by   uuid not null references users(id),
  expires_at   timestamptz not null,              -- now() + 14 days
  accepted_at  timestamptz,
  accepted_by  uuid references users(id),
  created_at   timestamptz not null default now(),
  unique (document_id, email) where accepted_at is null
);
```

On Clerk `user.created`, auto-claim any pending invites matching the verified email.

### 3.3 Ownership transfer and renames break URLs — handle it now

The canonical URL is `/@owner-handle/slug`, so a transfer *or* a rename *or* a handle
change moves every existing link. Fix it with a redirect table populated on all three
events:

```sql
create table document_url_history (
  old_handle   citext not null,
  old_slug     text not null,
  document_id  uuid not null references documents(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (old_handle, old_slug)
);
```

Resolution order on `/@handle/slug`: live lookup → `document_url_history` → **301** to the
current canonical URL → 404. `short_code` gives a permanent alternative at `/d/{short_code}`
that never moves; return **both** URLs from every MCP write so an agent can persist the
stable one.

### 3.4 Revisions

```sql
create table revisions (
  id              uuid primary key default gen_random_uuid(),
  document_id     uuid not null references documents(id) on delete cascade,
  revision        integer not null,               -- 1,2,3… per document
  title           text not null,
  visibility      text not null,
  -- content lives behind the §4 abstraction: exactly one of these is non-null
  content_inline  text,
  storage_key     text,
  content_sha256  text not null,                  -- dedup + integrity
  content_bytes   integer not null,
  -- provenance: this is the differentiator, populate it properly
  author_user_id  uuid references users(id),
  author_role     text not null,                  -- role at time of write
  author_kind     text not null,                  -- 'agent' | 'human'
  oauth_client_id text,                           -- Clerk client id, e.g. Claude Desktop
  oauth_client_name text,                          -- denormalized for display
  agent_session_id text,                          -- opaque, client-supplied
  change_note     text,
  -- self-reported by the writing agent, all optional (2026-10-12)
  model           text,
  harness         text,
  step_summary    text,
  created_at      timestamptz not null default now(),
  unique (document_id, revision),
  constraint one_content_location
    check ((content_inline is null) != (storage_key is null))
);
create index on revisions (document_id, revision desc);
```

`oauth_client_id` is a plain string, not a foreign key — Clerk owns the client registry now.
Denormalize the display name at write time so history renders without an API call.

**Content-addressed dedup:** if the incoming `content_sha256` equals the head revision's,
return the current revision without writing a new one. Agents re-publish identical content
constantly (retries, idempotent loops); this makes that free.

### 3.5 OAuth — we issue and own MCP tokens

Because the application is the authorization server (§5), these tables are ours. Clerk holds
credentials and sessions; it holds none of this.

```sql
create table oauth_clients (
  id                 uuid primary key default gen_random_uuid(),
  client_id          text unique not null,        -- opaque (DCR) or an https URL (CIMD)
  registration_type  text not null check (registration_type in ('dcr','cimd')),
  client_name        text not null,
  client_uri         text,
  redirect_uris      text[] not null,
  metadata_url       text,                        -- CIMD: source document
  metadata_fetched_at timestamptz,                -- CIMD: cache timestamp
  created_at         timestamptz not null default now(),
  created_ip         inet,
  disabled_at        timestamptz
);
create index on oauth_clients (created_ip, created_at);   -- DCR abuse queries

create table oauth_authorization_codes (
  code_hash       text primary key,               -- sha256(code)
  client_id       uuid not null references oauth_clients(id) on delete cascade,
  user_id         uuid not null references users(id) on delete cascade,
  redirect_uri    text not null,
  scopes          text[] not null,
  code_challenge  text not null,                  -- S256 only
  resource        text,                           -- RFC 8707 audience
  expires_at      timestamptz not null,           -- now() + 60s
  consumed_at     timestamptz
);

create table oauth_tokens (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text unique not null,             -- sha256(token || pepper)
  kind          text not null check (kind in ('access','refresh')),
  client_id     uuid not null references oauth_clients(id) on delete cascade,
  user_id       uuid not null references users(id) on delete cascade,
  scopes        text[] not null,
  parent_id     uuid references oauth_tokens(id), -- refresh rotation chain
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);
create index on oauth_tokens (user_id, client_id) where revoked_at is null;
```

`revisions.oauth_client_id` (§3.4) becomes a real foreign key to `oauth_clients(id)` now that
we own the registry — change it from `text` to `uuid references oauth_clients(id)`. Keep
`oauth_client_name` denormalized so history renders without a join.

### 3.6 Quotas

```sql
create table usage_counters (
  owner_id     uuid not null references users(id) on delete cascade,
  bucket       text not null,                     -- 'create' | 'update'
  window_start date not null,                     -- UTC day
  count        integer not null default 0,
  primary key (owner_id, bucket, window_start)
);
```

**Keyed on the document's owner, not the writing user.** Otherwise a free account gets
unlimited storage by being added as an editor on someone else's document.

P1 tables (`comments`, `comment_anchors`) are in §9. The P0 schema already supports them,
which is the point of storing full revision snapshots.

---

## 4. Content storage: Postgres vs. object storage

Short answer: **design the indirection now, ship P0 with everything in Postgres, move cold
revisions to R2 when storage actually costs something.**

### The numbers

Approximate list prices (verify before relying on them):

| | Storage | Egress |
|---|---|---|
| Neon Postgres | ~$0.35 / GB-month | — |
| Cloudflare R2 | ~$0.015 / GB-month | **$0** |
| S3 Standard | ~$0.023 / GB-month | ~$0.09 / GB |

A meaningful scale — 10,000 users × 50 docs × 30 KB × 20 revisions ≈ **300 GB** — is about
$105/mo on Neon and about $4.50/mo on R2. Real money eventually, and *zero* money at launch:
your first 5,000 documents are well under a gigabyte.

**R2 over S3**, if and when you move: zero egress fees matter for a document host, and the
S3-compatible API means `@aws-sdk/client-s3` with a different endpoint, so the code stays
portable.

### Why not blob storage on day one

1. **Two-phase writes.** Blob + row is not a transaction. You write the blob, then the row;
   a crash between them orphans the blob and you need a GC sweep. Every write path gets a
   failure mode it doesn't currently have.
2. **Latency on the hot path.** An R2 GET from a Vercel function is ~30–80 ms. Reading the
   head revision becomes a second network hop where today it's a column in a row you're
   already fetching.
3. **Comment re-anchoring (§9) reads two revisions on every write.** In Postgres that's one
   query. Against R2 it's two round trips inside the write path.
4. **Search.** `list_documents(query)` over Postgres is a `tsvector` column and a GIN index.
   With content in R2 you need a separate index and a sync problem.
5. **Postgres already does this.** `TEXT` values over ~2 KB are compressed and stored
   out-of-line by TOAST. You are not stuffing 30 KB into a heap page; the database already
   moved it somewhere else for you.

### The design: split by access pattern

The right split isn't Postgres-vs-blob, it's **hot vs. cold**:

- **Head content — Postgres, always.** One row, needed on every read, must be transactionally
  consistent with `head_revision`, and powers full-text search.
- **Historical revisions — R2, eventually.** 95%+ of total bytes, read rarely (history view,
  diff view, re-anchoring), no search requirement, no transactional coupling.

Implement it as one interface from the start:

```ts
// lib/content/store.ts
export interface ContentStore {
  put(key: ContentKey, markdown: string): Promise<ContentRef>;
  get(ref: ContentRef): Promise<string>;
  delete(refs: ContentRef[]): Promise<void>;
}
// P0:    PostgresContentStore  → writes content_inline
// Later: TieredContentStore    → inline under 8 KB, R2 above; plus a
//                                backfill job that migrates revisions
//                                older than N days and nulls content_inline
```

The `one_content_location` CHECK constraint in §3.4 means the migration is a background job
that flips rows one at a time, with no schema change and no downtime. Reads go through
`ContentStore.get()` and never care which side the row landed on.

**Trigger to actually do it:** total `revisions` bytes crossing ~50 GB, or Neon storage
becoming a top-3 line item. Not before.

**Do offload immediately if** you add binary attachments (images, PDFs) — those never belong
in Postgres, and that's a separate `attachments` table pointing at R2 from day one.

---

## 5. Auth: app-owned OAuth, Clerk as identity provider

**Architecture decision.** The application is the OAuth 2.1 authorization server for MCP
clients. Clerk authenticates *humans*; it never authenticates *MCP clients*. Every OAuth
endpoint a client touches is served from our own domain.

This deliberately rejects the arrangement `@clerk/mcp-tools` assumes by default, where our
metadata advertises Clerk's hostname and clients complete the whole dance against Clerk.
Three reasons:

1. **OAuth URLs are sticky and distributed.** Client registrations, cached metadata, and
   stored issuer values live inside thousands of installs we don't control and can't notify.
   Advertising a vendor hostname makes that vendor permanent load-bearing infrastructure —
   migrating later breaks every connected client at once, silently.
2. **The consent screen is the security boundary** (§5.4). Under open registration it is the
   only thing between a user and a malicious client. It must be on our domain, in our design,
   showing what we decide to show.
3. **Registration policy is a product decision.** DCR rate limits, abuse heuristics, scope
   definitions, and token lifetimes are ours to set, not to inherit.

**Cost:** roughly 2.5 days Clerk would otherwise have provided, and the token tables return
to §3.5. Accepted deliberately.

**What Clerk still does — and is genuinely good at:** sign-in UI, social providers, MFA,
session management, user records. On `/oauth/authorize` we call Clerk's `auth()` to establish
*who the human is*. Everything downstream is ours. The blast radius of ever replacing Clerk
is now the sign-in page, not every connected agent.

### 5.1 Flow

```
MCP client                          our app (offprint.io)              Clerk
    │                                        │                             │
    ├─ GET /.well-known/oauth-protected-resource/mcp ──▶ { authorization_servers: [us] }
    ├─ GET /.well-known/oauth-authorization-server ────▶ { issuer: us, endpoints: us }
    ├─ POST /oauth/register (DCR)  ─────────▶ our policy, our rate limits
    │      · or CIMD: client_id is an https URL we fetch
    ├─ GET  /oauth/authorize ───────────────▶ needs a human session ──────▶ sign in
    │                                        ◀── session ──────────────────┤
    │                                        │  render OUR consent screen  │
    │  ◀── 302 redirect_uri?code=… ──────────┤                             │
    ├─ POST /oauth/token ───────────────────▶ we mint OUR opaque tokens    │
    └─ POST /mcp  Authorization: Bearer … ──▶ we verify against oauth_tokens
```

Clerk appears exactly once, at the human sign-in step, and never speaks to the MCP client.

### 5.2 Endpoints — all on our domain

| Route | Spec | Notes |
|---|---|---|
| `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 | Also serve at the root path — clients differ on which they request |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 | `issuer` **must** exactly equal the origin the document was fetched from, or strict clients reject it |
| `POST /oauth/register` | RFC 7591 | DCR. Rate-limited per IP (§8) |
| `GET /oauth/authorize` | OAuth 2.1 + PKCE | Requires a Clerk session; redirects to sign-in if absent, then returns here |
| `POST /oauth/token` | OAuth 2.1 | `authorization_code` + `refresh_token` grants |
| `POST /oauth/revoke` | RFC 7009 | Also driven by the Connected Agents UI |

All metadata routes need a CORS `OPTIONS` handler. Browser-based MCP clients preflight them,
and omitting it fails with no useful error.

### 5.3 Client identification — we implement both CIMD and DCR

Since we're the AS, both mechanisms are ours to build. Both are required to support the full
client population (§5.6):

- **CIMD** — `client_id` is an HTTPS URL the client controls. We fetch it, validate that the
  document's own `client_id` matches the URL, cache it in `oauth_clients` with
  `metadata_fetched_at`, and re-fetch on a TTL. No public write endpoint, and identity is
  anchored to a domain someone actually owns. **Prefer this path.**
- **DCR** (RFC 7591) — a public, unauthenticated write endpoint. Necessarily so; that's the
  protocol. Required by clients that don't yet speak CIMD.

Fetching a client-supplied URL is **SSRF-adjacent** — resolve and reject private ranges
(`10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, IPv6 ULA/link-local), require
HTTPS, disallow redirects to other hosts, cap the response body, and set a short timeout.

**Redirect URI validation** for both paths: exact string match against the registered array.
Allow `http://localhost:*` and `http://127.0.0.1:*` — local MCP clients genuinely need
them — and reject every other non-HTTPS scheme.

### 5.4 Consent screen — the actual security boundary

Open registration means anyone can create a client named "AgentDocs Official Sync" pointing
at a redirect URI they control. Registration alone grants nothing; a registered client is an
inert row. The dangerous step is a **user** approving it. So the consent screen carries the
entire weight:

- Show the client name **and the redirect host**. A user cannot distinguish "Claude Desktop"
  from "Cl4ude Desktop" without seeing where they're being sent.
- Mark first-time versus previously-approved clients.
- State the scopes in plain language ("read and edit your documents"), not scope strings.
- Show which account is granting access, in case they're signed in as someone unexpected.
- For a CIMD client, show the verified domain — that's the mechanism's whole advantage;
  surface it.

Because we own this page, none of the above depends on a vendor's design choices.

### 5.5 Tokens

- **Opaque, not JWTs.** 32 bytes CSPRNG, stored as `sha256(token || pepper)`. Instant
  revocation, no key rotation, no JWT-validation footguns — and we already hit Postgres on
  every MCP call.
- **Access 1 hour, refresh 30 days, rotating.** On refresh, revoke the parent and issue a new
  pair. If a revoked refresh token is replayed, revoke the whole chain (reuse detection).
- **PKCE S256 required.** Reject `plain`; reject missing.
- **Authorization codes: 60s TTL, single use**, `consumed_at` enforced inside a transaction.
- **Scopes:** `docs:read`, `docs:write`. Ours to define now — no dependency on what Clerk
  supports.
- **Audience binding (RFC 8707):** honor `resource` and bind the token to it.

MCP route verification uses our own verifier rather than Clerk's:

```ts
// app/[transport]/route.ts — serves /mcp and /sse
import { createMcpHandler, withMcpAuth } from 'mcp-handler'
import { verifyAccessToken } from '@/lib/oauth/tokens'   // ours: hash, look up, check expiry
import { registerTools } from '@/lib/mcp/tools'

const handler = createMcpHandler((server) => registerTools(server))

const authHandler = withMcpAuth(handler, verifyAccessToken, {
  required: true,
  resourceMetadataPath: '/.well-known/oauth-protected-resource/mcp',
})

export { authHandler as GET, authHandler as POST }
export const maxDuration = 60
```

`verifyAccessToken` returns our `users.id`, the `oauth_clients.id`, and the granted scopes —
so §3.4 revision provenance is guaranteed available rather than dependent on what a vendor
chooses to expose.

### 5.6 Client compatibility — any MCP client, not just Claude

The product premise is that a user connects *whatever agent they use*. Concretely:

- **Both registration paths** (§5.3). CIMD-only would exclude every client that hasn't
  adopted it; DCR-only would forgo the safer path for clients that have.
- **Both redirect styles** — `localhost` loopback for desktop clients, HTTPS for hosted ones.
- **Both protocol generations** — `mcp-handler` 2.x serves the 2026-07-28 spec natively with
  a stateless Streamable HTTP fallback for 2025-era clients. ⚠️ It does **not** support the
  deprecated HTTP+SSE transport; clients that only speak that cannot connect, and that is an
  accepted limitation to state publicly rather than discover in support.
- **No client-specific branching** in tool code. Tool descriptions, error strings, and
  results must read the same to any model — no "Claude, use this when…" phrasing, no
  Anthropic-specific content-block assumptions.
- **Setup docs cover the field**, not one vendor: Claude Desktop, Claude Code, ChatGPT,
  Cursor, Cline, Windsurf, Zed, Continue, plus the generic `mcpServers` JSON block for
  anything else.
- **Test against at least three distinct clients** before launch, at least one non-Anthropic.
  A server that only ever ran against Claude has untested assumptions in it.

### 5.7 Open questions for Clerk — much reduced

Owning the AS removes most of the earlier unknowns. Custom scopes, connected-app revocation,
and client-id provenance are all now ours and no longer depend on Clerk. What remains:

1. Confirm `auth()` reliably yields the session on `/oauth/authorize` after a sign-in
   redirect round-trip, including on a fresh browser with no prior session.
2. Confirm the exact expiry/claim semantics of a **keyless** app  —
   we should not be running production auth on an unclaimed instance.
3. Confirm Clerk webhook delivery for `user.deleted` so §3.1's anonymize-don't-cascade path
   actually fires.

---

## 6. Authorization

Two checks on every MCP tool call and every page request, in this order:

1. **Identity** — Clerk token → `clerk_user_id` → local `users.id`. Reject if `suspended_at`.
2. **Capability** — one query against `document_members` (§3.2 table), plus the link rule
   for public documents.

```ts
// lib/mcp/authz.ts
type Capability = 'read' | 'comment' | 'write' | 'manage' | 'delete' | 'transfer' | 'approve'

async function assertCan(userId: string | null, docId: string, cap: Capability) {
  // 1. membership row (owner included — one code path, no special-casing)
  // 2. else if cap === 'read' && doc.visibility === 'public' → allow
  // 3. else throw ToolError('forbidden', <actionable message>)
}
```

Put this in exactly one function. Permission logic scattered across five tool handlers is
how documents leak.

**Deliberately not doing:** Postgres row-level security. It's the theoretically correct
answer, but with a serverless HTTP driver there's no durable session to hold
`SET LOCAL app.user_id`, and per-request `SET` on a pooled HTTP connection is a footgun.
One well-tested authorization function with unit tests over the full role × capability
matrix is the pragmatic choice — but write those tests, all 28 cases.

---

## 7. MCP tool surface

Design rules, which matter more than the signatures:

1. **Every write returns both URLs** — canonical (`/@handle/slug`) and stable (`/d/short_code`).
2. **Never return the whole document by default.** Section and line-range reads. An agent
   re-reading 40 KB every turn will be the #1 complaint.
3. **Optimistic concurrency, not CRDTs.** Agents write whole documents; humans edit spans.
   `expected_revision` + reject-on-conflict is the correct primitive — and multi-contributor
   makes it load-bearing rather than nice-to-have.
4. **Errors are instructions.** Every error tells the agent what to do next, in prose.

| Tool | Input | Returns |
|---|---|---|
| `publish_document` | `title`, `markdown`, `slug?`, `visibility?`, `change_note?`, `session_id?`, `model?`, `harness?`, `step_summary?` | `{ url, stable_url, document_id, slug, revision, bytes }` |
| `update_document` | `document_id`\|`slug`, `markdown?`, `title?`, `visibility?`, `expected_revision?`, `change_note?`, `session_id?`, `model?`, `harness?`, `step_summary?` | `{ url, revision, bytes_delta, deduped }` |
| `get_document` | `document_id`\|`slug`, `section?`, `lines?`, `revision?` | `{ title, url, revision, your_role, provenance, content, truncated }` |
| `list_documents` | `query?`, `visibility?`, `role?`, `owned_by_me?`, `limit?` (≤50), `cursor?` | `{ documents: [{id, slug, title, url, revision, your_role, owner_handle, updated_at, bytes}], next_cursor }` |
| `delete_document` | `document_id`\|`slug` | `{ deleted: true }` (soft, 30-day recovery) |
| `list_collaborators` | `document_id`\|`slug` | `{ members: [{handle, role}] }` |

`list_documents` returns documents the caller can reach through *any* membership, not just
owned ones — `owned_by_me` and `role` narrow it. `your_role` on every result lets the agent
know whether it can write before it tries.

`session_id` is opaque and client-supplied — it's how history says "Claude changed §3 during
this session" rather than just showing a timestamp.

**Conflict response** (stale `expected_revision`):

```json
{
  "error": "revision_conflict",
  "message": "Document is at revision 7, you passed expected_revision 5. jrapp edited it 4 minutes ago. Call get_document to fetch current content, merge your changes, then retry.",
  "current_revision": 7,
  "changed_by": "jrapp",
  "changed_by_kind": "human"
}
```

**Forbidden response:**

```json
{
  "error": "forbidden",
  "message": "You have the 'commenter' role on this document and cannot edit it. Ask the owner (@jrapp) for editor access, or copy the content into a new document you own."
}
```

### Token efficiency

- `update_document` returns ~40 tokens, not the document.
- `get_document` with no `section`/`lines` on a doc over 20 KB returns the first 20 KB plus a
  table of contents and `truncated: true`, with instructions to request a section.
- `list_documents` never includes content.

---

## 8. Rendering, quotas, abuse, pages

### Rendering pipeline

```
remark-parse → remark-gfm → remark-rehype (allowDangerousHtml: false)
  → rehype-slug → rehype-autolink-headings → rehype-shiki
  → rehype-sanitize (strict allowlist) → rehype-stringify
```

Non-negotiable:

- `allowDangerousHtml: false`. Agents will emit `<script>` eventually, by accident or by
  injection.
- `rehype-sanitize` with an explicit allowlist from `defaultSchema`: no `style`, no `on*`,
  `href` limited to `http`/`https`/`mailto`.
- External links get `rel="nofollow ugc noopener noreferrer" target="_blank"`.
- **Block remote images in P0** — tracking-pixel and IP-leak vector on a link-shared document.
- CSP on document routes: `default-src 'none'; style-src 'self'; img-src 'self' data:`, no
  `script-src` on the read view.

Render on read, cached via `unstable_cache` keyed `${document_id}:${revision}` and tagged
`doc:${document_id}`; `revalidateTag` on write. Rendering on read means a sanitizer fix
applies retroactively to every document.

Mermaid and KaTeX are P1 — table stakes for technical docs (AutEng competes purely on them)
but not blocking.

### Quotas and abuse

Counters increment in the same transaction as the write. No Redis, correct under concurrency.

| Bucket (per **owner**) | Free | Paid |
|---|---|---|
| Documents created / day | 20 | 200 |
| Updates / day | 200 | 2,000 |
| Total live documents | 100 | 2,000 |
| Bytes per document | 1 MB | 1 MB |
| Total storage | 50 MB | 1 GB |
| Members per document | 5 | 50 |
| Invites sent / day | 10 | 100 |

Plus: verified email before a new account's first public document renders to anyone else;
`noindex` on every document; report button → `abuse_reports`; `users.suspended_at` kill switch;
content-hash flagging for near-duplicate spam; alerting on DCR registration spikes (§5).

### Pages

| Route | Auth | Content |
|---|---|---|
| `/` | — | Marketing + connect-your-agent instructions |
| `/@handle/[slug]` | per §6 | Rendered doc, TOC, contributor avatars, author badge (agent/human), history link |
| `/d/[short_code]` | per §6 | 301 to canonical |
| `/@handle/[slug]/history` | per §6 | Revision list: #, author, agent vs human, client name, session, note, byte delta |
| `/@handle/[slug]/history/[rev]` | per §6 | Rendered snapshot |
| `/@handle/[slug]/share` | `manage` | Member list, role changes, invite by email, transfer ownership |
| `/dashboard` | session | Owned + shared-with-me, filters, quota meter |
| `/settings` | session | Handle, billing portal, connected agents (with revoke), MCP setup snippets |
| `/oauth/authorize` | Clerk session | Consent screen (§5.4) — client name, redirect host, scopes, granting account |
| `/invite/[token]` | — | Accept invite (Clerk sign-up if new) |

The MCP setup snippets on `/settings` are the entire onboarding funnel — treat the page as
first-class. Per §5.6 it must cover the field, not one vendor: Claude Desktop, Claude Code,
ChatGPT, Cursor, Cline, Windsurf, Zed, Continue, plus a generic `mcpServers` JSON block. The
server URL is identical across all of them; only the config file location and wrapper differ.

"Connected agents" on `/settings` is ours to build now (§5.5) — client name, first connected,
last used, scopes, revoke. Users need to disconnect an agent, and support will ask in week
one.

---

## 9. P1 design: comments and anchoring

### The problem

A human comments on a paragraph. The agent then regenerates the entire Markdown file. Line
numbers and character offsets are destroyed **every single time**. If comments detach on
every agent edit, the core loop is broken and this is MDtoLink with extra steps.

### Approach: quote-based fuzzy anchoring

Store a W3C-style `TextQuoteSelector` plus a position hint:

```sql
create table comments (
  id             uuid primary key default gen_random_uuid(),
  document_id    uuid not null references documents(id) on delete cascade,
  author_user_id uuid references users(id),
  parent_id      uuid references comments(id),      -- threads
  body           text not null,
  resolved_at    timestamptz,
  resolved_by_kind text,                            -- 'agent' | 'human'
  created_at     timestamptz not null default now()
);

create table comment_anchors (
  comment_id       uuid primary key references comments(id) on delete cascade,
  created_revision integer not null,
  quote            text not null,      -- the exact selected text
  prefix           text not null,      -- ~48 chars before
  suffix           text not null,      -- ~48 chars after
  approx_offset    integer not null,
  current_revision integer not null,
  current_offset   integer,
  status           text not null default 'anchored',  -- anchored|drifted|orphaned
  confidence       real
);
```

**Re-anchor synchronously on every new revision** (fast; documents are ≤ 1 MB). Tiers 1–3 are
validated by the milestone-0 spike:

1. Exact match on `prefix + quote + suffix` → `anchored`, confidence 1.0.
2. Exact match on `quote` alone, disambiguated by nearest `approx_offset` → `anchored`, ~0.9.
3. Fuzzy, scored as **`max(character similarity, content-word containment)`** over candidate
   spans, with the quote's heading used to narrow the search window. Accept at **≥ 0.60**;
   below `0.85` mark `drifted` and show "this comment's text changed."
4. **Embedding fallback, residual only.** For anchors tiers 1–3 can't resolve, compare
   embeddings of the quote against the candidate spans. This exists to catch synonym and
   abbreviation substitution ("least-recently-used" → "LRU"), which lexical matching provably
   cannot — it runs on the unresolved minority only, so cost is negligible.
5. No match → `orphaned`. Still shown, pinned to its original quote, marked "the text this
   referred to was removed."

Never silently drop an orphan. A comment that vanishes is worse than one that admits it lost
its place.

> **Two findings from the spike that are easy to get wrong.**
>
> **Do not anchor on document structure** (heading path + paragraph index). It looks more
> robust than quote matching and is measurably worse: it was the only strategy in the spike
> to produce wrong spans and false anchors, because a renamed heading breaks it and an
> inserted paragraph silently shifts it. Headings are useful *only* for narrowing the search
> window, never as the anchor itself.
>
> **Content-word containment must be part of the fuzzy score.** Character similarity alone is
> inflated by shared function words; adding a content-word signal moved overall correctness
> from 72% to 80% at zero cost.
>
> Lexical scores cannot separate heavy paraphrase from genuine deletion — in the spike, true
> matches scored 0.55/0.48/0.43 while true orphans scored 0.59/0.44/0.37. That overlap is why
> tier 4 exists and why lowering the tier-3 threshold is not a substitute for it.

**Agent identity.** Every write tool that leaves a record (`publish_document`,
`update_document`, `comment_on_passage`, `reply_to_comment`, `resolve_comment`,
`request_review`, `approve`, `request_changes`) accepts optional `agent_id`
(1–100 of `A-Za-z0-9._:/-`) and `agent_handle` (1–64 of `A-Za-z0-9._-`, a leading `@` is
dropped). Several agents often share one account and one OAuth client, so this is how a reader
tells them apart. It is stored on revisions, comments (author and resolver) and review decisions
(migration 0022), returned as `agent_id` / `agent_handle` by `get_document`, `diff_document`,
`list_comments`, `get_feedback`, `get_review_state` and in webhook payloads, and shown in the UI
as "as {handle}". It is self-reported and never verified — the account and client stay the
authoritative provenance, and nothing may treat the label as proof of identity.

**Agent-facing tools (P1):** `list_comments(document_id, unresolved_only?)`,
`comment_on_passage(document_id | slug, body, quote?, position_hint?)` (agent-started thread anchored to quoted text, same engine as a reader's selection), `reply_to_comment`, `resolve_comment`, and `get_feedback(document_id | project, since?,
unresolved_only?, limit?)`: the events (`comment.created`, `comment.replied`,
`comment.resolved`) after a microsecond-precision cursor, so an agent polls for what changed
instead of re-reading every thread. A project query checks project access, then runs
`assertCan(…, 'read')` on each document before returning anything from it. The full loop — human comments → agent reads
unresolved → revises → resolves — is why this product exists. Everything in P0 is the on-ramp.

### 9.1 Approvals and webhooks (agentic pivot, phase 2)

**Approvals, opt-in per document.** `documents.review_state` is null unless an owner or
editor opts the document in with `request_review` (MCP) or the page's "Request review"
button; null means no approval UI, state, resets or events. Once on, the state
(`draft | in_review | approved | changes_requested`) is bound to `review_revision`;
`approve` / `request_changes` (owner, editor, commenter — the `approve` capability) record
an `approvals` row for the head revision and move the state, atomically and only if the
head is still the revision reviewed. A new revision resets an enabled document to
`in_review`, or to `draft` when the owner's plan no longer includes approvals (a lapsed
plan cannot start new cycles but keeps state and history). The owner's opt-out clears the
state and keeps the `approvals` rows. Gate: the `approvals` feature on the document
owner's plan, for opting in and for every new cycle; reviewers need no plan.

**Webhooks.** `webhook_endpoints` (owner, URL, secret, event types, optional project,
pause state, `last_delivery_ok`, `consecutive_failures`, `failure_emailed_at`) and
`webhook_deliveries`. Events: `comment.created`, `comment.replied`, `comment.resolved`
(same fields as `get_feedback`), `document.review_requested`, `document.approved`, for
documents the endpoint's owner owns. Sent once via `after()`, never retried; the body is
signed as `Offprint-Signature: v1=hex(HMAC-SHA256(secret, timestamp + "." + body))` with
`Offprint-Timestamp`. URLs must be https (http://localhost outside production) and resolve
only to public addresses — checked at save and at delivery, with the connection pinned to
the checked addresses and redirects never followed. The owner is emailed only when an
endpoint goes from "succeeded or never run" to failed; 10 failures in a row pause it.
Plan: `webhooks` + `maxWebhooks` (Free 0, Pro 5, Team 50); on lapse the newest endpoints
beyond the limit pause (never deleted) and resume when the plan allows.

---

## 10. Environment

```
DATABASE_URL=                              # Neon pooled connection string
# Clerk — human authentication only; never referenced by an MCP client
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
CLERK_SECRET_KEY=
CLERK_WEBHOOK_SIGNING_SECRET=              # Svix, for the user-sync webhook
# Our OAuth authorization server (§5)
OAUTH_ISSUER=https://…                     # must exactly match the metadata origin
TOKEN_HASH_PEPPER=                         # mixed into sha256 before storing tokens
DEV_MCP_TOKEN=                             # bootstrap only — stubbed verifier, milestone 4 removes
STRIPE_SECRET_KEY=                         # absent → billing UI says "not enabled"
STRIPE_WEBHOOK_SECRET=                     # for /api/webhooks/stripe
# Prices are found by lookup key (ee/lib/billing.ts): offprint_pro_monthly,
# offprint_pro_yearly, offprint_team_monthly
CRON_SECRET=                               # Vercel cron bearer token (vercel.json)
# Stripe accounts: "Offprint sandbox" for local dev, "Offprint" test mode,
# and live. Products, prices and the portal come from ee/stripe-setup.mjs
# (re-runnable). Local webhooks: stripe listen --forward-to
#   localhost:3000/api/webhooks/stripe  (prints a whsec_ for .env.local)
RESEND_API_KEY=
# optional — §9 anchoring tier 4 (embedding fallback); absent → tier skipped,
# unresolved anchors orphan honestly
AI_GATEWAY_API_KEY=
EMBEDDINGS_MODEL=                          # default openai/text-embedding-3-small
# not used in P0 — present so the ContentStore interface has a home
R2_ACCOUNT_ID= / R2_ACCESS_KEY_ID= / R2_SECRET_ACCESS_KEY= / R2_BUCKET=
ADMIN_USER_IDS=
```

`export const maxDuration = 60` on the MCP route; everything else default.

---

## 11. Milestones

| # | Milestone | Contents | Est. |
|---|---|---|---|
| 0 | ~~Anchoring spike~~ | ✅ **DONE 2026-09-01.** 84% overall on a 12-pair / 25-anchor corpus, 0 wrong spans, 0 false anchors. Thesis holds; §9 amended (content-word scoring in, structural anchoring out, embedding tier added). | — |
| 1 | Skeleton + Clerk | Next.js + Tailwind + Drizzle + Neon; Clerk sign-in; user-sync webhook; handle claim; **claim the keyless app**; verify §5.7 | 1.5 days |
| 2 | Documents + membership | Schema, `ContentStore` interface (Postgres impl), CRUD, revisions with provenance, `assertCan` + full role×capability test matrix | 3 days |
| 3 | Rendering + doc pages | Pipeline, sanitizer, CSP, doc view, history views, URL history redirects | 2 days |
| 4 | **OAuth AS** | Both `.well-known` docs + CORS, DCR, CIMD fetch/validate/cache with SSRF guards, authorize + consent screen, token, refresh rotation + reuse detection, revoke | 2.5 days |
| 5 | MCP server | `mcp-handler`, our `verifyAccessToken`, six tools, conflict/forbidden/quota error shapes | 2 days |
| 6 | Sharing UI | Share page, invites by email, invite acceptance, ownership transfer | 1.5 days |
| 7 | Quotas + abuse | Counters, noindex, report button, admin queue, publish gate, DCR alerting | 1 day |
| 8 | Billing | Stripe checkout, portal, webhook, private gate on owner, lapse behavior | 1.5 days |
| 9 | Onboarding | `/settings` MCP snippets across ≥8 clients, connected-agents UI, dashboard, marketing page | 2 days |

**~17 working days.** Up from 15: owning the authorization server costs ~2.5 days that Clerk
would have provided, and multi-client setup docs add half a day.

If time compresses, cut milestone 9's marketing polish and milestone 6's invite-by-email (ship
share-by-handle only). **Do not cut** the §6 authorization tests, the §5.3 SSRF guards, or the
§5.4 consent screen detail — those are the three places where a shortcut becomes a CVE.

Milestone 4 must ship before 5 is testable end to end, but the six MCP tools can be developed
against a stub verifier in parallel if two people are working.

---

## 12. Risks

| Risk | Mitigation |
|---|---|
| ~~Comment anchoring doesn't survive rewrites~~ | **Retired 2026-09-01.** Milestone 0 measured 84% with zero false anchors. Residual risk is narrower: the corpus was synthetic and small, so re-measure against real agent rewrites once P1 produces revision data |
| **Clerk becomes a pricing problem at scale** | MAU-based; model it at 10k users now. Because we own the AS (§5), replacing Clerk touches only the sign-in page and `users.clerk_user_id` — connected agents keep working. This was the main reason for the §5 decision |
| **DCR endpoint abused** | CIMD is the primary path; per-IP rate limits (§8); monitor registration volume; CIMD-only is a config flip that degrades old clients rather than breaking the product |
| **Malicious client phishes a user through consent** | The §5.4 consent screen is the boundary: client name **and redirect host**, verified domain for CIMD, first-time-vs-returning marker |
| **SSRF via CIMD metadata fetch** | §5.3 guards: HTTPS only, private-range rejection, no cross-host redirects, body cap, short timeout |
| **Only ever tested against Claude** | §5.6 requires ≥3 distinct clients, at least one non-Anthropic, before launch |
| **Publishing primitive is commoditized** (4 competitors, one free) | The moat is the review loop, not the URL. Don't let P0 become the whole product |
| **Free public tier abused at scale** | Owner-scoped quotas, verified-email publish gate, noindex, kill switch |
| **Notion/Google Docs ship agent-native comment APIs** | Real and unhedgeable. Speed is the answer; agent-first API shape is a 6–12 month lead, not a permanent one |
| **$3 anchors the price too low** | Membership makes a team tier natural: shared private workspaces, comment assignment, custom domains, retention |
| **Postgres storage cost creeps up unnoticed** | `ContentStore` indirection built in P0; alert when `revisions` bytes cross 50 GB |
