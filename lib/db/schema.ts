import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { TokenRestriction } from "@/lib/oauth/restriction";

// Case-insensitive text (Postgres citext extension) — handles and emails
// must compare case-insensitively but preserve the entered casing.
const citext = customType<{ data: string }>({
  dataType() {
    return "citext";
  },
});

// ---------------------------------------------------------------------------
// Identity (SPEC §3.1) — Clerk owns credentials; this is our mirror.
// ---------------------------------------------------------------------------

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    clerkUserId: text("clerk_user_id").unique().notNull(),
    handle: citext("handle").unique().notNull(),
    email: citext("email").notNull(),
    displayName: text("display_name"),
    avatarUrl: text("avatar_url"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    // user.deleted anonymizes rather than cascades (SPEC §3.1), so revision
    // history keeps a valid author row; this marks the tombstone.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Verified email gates a new account's public documents rendering to
    // anyone but members (SPEC §8). Synced from Clerk webhooks.
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    // Null while the handle is the provisional one minted at sign-up; set once
    // the user claims theirs, after which it can never change.
    handleClaimedAt: timestamp("handle_claimed_at", { withTimezone: true }),
    // Set when the user turns off product emails (ee/lib/lifecycle.ts): the
    // settings toggle or the one-click unsubscribe link. Never blocks
    // transactional mail (invites, comments, read receipts).
    marketingOptOutAt: timestamp("marketing_opt_out_at", {
      withTimezone: true,
    }),
    // Set when an address hard-bounced or its owner marked a product email as
    // spam (lib/email-events.ts). No product email goes to it while set.
    emailSuppressedAt: timestamp("email_suppressed_at", { withTimezone: true }),
    emailSuppressedReason: text("email_suppressed_reason"),
  },
  (table) => [index("users_email_idx").on(table.email)],
);

// ---------------------------------------------------------------------------
// Projects and directories — the organizational layer above documents. Every
// document lives in exactly one project (each user has an undeletable
// "Default"); directories nest to depth 5 within a project.
// ---------------------------------------------------------------------------

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    // Denormalized owner, same trust model as documents.owner_id: a document's
    // project always belongs to the document's owner.
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    name: citext("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("projects_owner_name_unique")
      .on(table.ownerId, table.name)
      .where(sql`${table.deletedAt} is null`),
    // Exactly one live Default per owner — also the arbiter that makes lazy
    // default-project creation race-safe (insert on conflict do nothing).
    uniqueIndex("projects_one_default_per_owner")
      .on(table.ownerId)
      .where(sql`${table.isDefault} and ${table.deletedAt} is null`),
    index("projects_owner_idx")
      .on(table.ownerId)
      .where(sql`${table.deletedAt} is null`),
  ],
);

export const directories = pgTable(
  "directories",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // NULL = the project root.
    parentId: uuid("parent_id").references((): AnyPgColumn => directories.id),
    name: citext("name").notNull(),
    // Maintained by lib/projects.ts inside its write batches; the CHECK is
    // the backstop for the 5-level nesting cap.
    depth: integer("depth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Sibling names are unique including at the root — NULLS NOT DISTINCT so
    // two root-level "notes" directories collide like nested ones do.
    unique("directories_sibling_name_unique")
      .on(table.projectId, table.parentId, table.name)
      .nullsNotDistinct(),
    // Target for the composite FK from documents: guarantees a document's
    // directory belongs to the document's own project.
    unique("directories_id_project_unique").on(table.id, table.projectId),
    index("directories_project_parent_idx").on(table.projectId, table.parentId),
    check("directories_depth_check", sql`${table.depth} between 1 and 5`),
  ],
);

// Project-level sharing: members get their role on every document in the
// project; an explicit document_members row on a specific document overrides
// it (lib/mcp/authz.ts).
export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index("project_members_user_role_idx").on(table.userId, table.role),
    uniqueIndex("one_owner_per_project")
      .on(table.projectId)
      .where(sql`${table.role} = 'owner'`),
    check(
      "project_members_role_check",
      sql`${table.role} in ('owner','editor','commenter','viewer')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Documents and membership (SPEC §3.2)
// ---------------------------------------------------------------------------

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    shortCode: text("short_code").unique().notNull(),
    // Denormalized from document_members (role='owner'); written only by
    // createDocument/transferOwnership — never directly (SPEC §3.2).
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    // Every document lives in exactly one project owned by the document's
    // owner; written only by createDocument/moveDocument/transferOwnership.
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    // NULL = project root; pairs with project_id in the composite FK below.
    directoryId: uuid("directory_id"),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    visibility: text("visibility").notNull().default("public"),
    // Admin opt-in to search indexing (SPEC §1). Honoured only while the
    // document is public, live, and owned by SITE_HANDLE — see lib/indexing.ts.
    indexable: boolean("indexable").notNull().default(false),
    headRevision: integer("head_revision").notNull().default(1),
    contentBytes: integer("content_bytes").notNull(),
    // Approvals, opt-in per document (lib/reviews.ts). Null means approvals
    // are off and the document behaves as if the feature did not exist;
    // otherwise the state is bound to review_revision, and a new revision
    // resets it.
    reviewState: text("review_state"),
    reviewRevision: integer("review_revision"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("documents_owner_slug_unique").on(table.ownerId, table.slug),
    index("documents_owner_updated_idx")
      .on(table.ownerId, table.updatedAt.desc())
      .where(sql`${table.deletedAt} is null`),
    index("documents_project_idx")
      .on(table.projectId, table.directoryId)
      .where(sql`${table.deletedAt} is null`),
    // A document's directory must belong to the document's project — the
    // composite FK enforces it with no trigger or app-level invariant.
    foreignKey({
      name: "documents_directory_project_fk",
      columns: [table.directoryId, table.projectId],
      foreignColumns: [directories.id, directories.projectId],
    }),
    check(
      "documents_visibility_check",
      sql`${table.visibility} in ('public','private')`,
    ),
    check(
      "documents_review_state_check",
      sql`${table.reviewState} in ('draft','in_review','approved','changes_requested')`,
    ),
    // A state always names the revision it covers; off means neither is set.
    check(
      "documents_review_revision_check",
      sql`(${table.reviewState} is null) = (${table.reviewRevision} is null)`,
    ),
  ],
);

export const documentMembers = pgTable(
  "document_members",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.userId] }),
    index("document_members_user_role_idx").on(table.userId, table.role),
    // Exactly one owner per document, enforced by the database (SPEC §3.2).
    uniqueIndex("one_owner_per_document")
      .on(table.documentId)
      .where(sql`${table.role} = 'owner'`),
    check(
      "document_members_role_check",
      sql`${table.role} in ('owner','editor','commenter','viewer')`,
    ),
  ],
);

export const documentInvites = pgTable(
  "document_invites",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    email: citext("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").unique().notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("document_invites_pending_unique")
      .on(table.documentId, table.email)
      .where(sql`${table.acceptedAt} is null`),
    check(
      "document_invites_role_check",
      sql`${table.role} in ('editor','commenter','viewer')`,
    ),
  ],
);

// URL history so transfers, renames, and handle changes 301 instead of 404
// (SPEC §3.3).
export const documentUrlHistory = pgTable(
  "document_url_history",
  {
    oldHandle: citext("old_handle").notNull(),
    oldSlug: text("old_slug").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.oldHandle, table.oldSlug] })],
);

// ---------------------------------------------------------------------------
// OAuth — we are the authorization server (SPEC §3.5, §5). Tables land now so
// revisions.oauth_client_id can be a real FK; the AS itself is milestone 4.
// ---------------------------------------------------------------------------

export const oauthClients = pgTable(
  "oauth_clients",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    clientId: text("client_id").unique().notNull(),
    registrationType: text("registration_type").notNull(),
    clientName: text("client_name").notNull(),
    clientUri: text("client_uri"),
    redirectUris: text("redirect_uris").array().notNull(),
    metadataUrl: text("metadata_url"),
    metadataFetchedAt: timestamp("metadata_fetched_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdIp: inet("created_ip"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [
    index("oauth_clients_created_ip_idx").on(table.createdIp, table.createdAt),
    check(
      "oauth_clients_registration_type_check",
      sql`${table.registrationType} in ('dcr','cimd','builtin')`,
    ),
  ],
);

export const oauthAuthorizationCodes = pgTable("oauth_authorization_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: uuid("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  scopes: text("scopes").array().notNull(),
  codeChallenge: text("code_challenge").notNull(),
  resource: text("resource"),
  // Project / directory restriction chosen on the consent screen; carried
  // onto the token pair issued for this code. Null = whole account.
  restriction: jsonb("restriction").$type<TokenRestriction>(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    tokenHash: text("token_hash").unique().notNull(),
    kind: text("kind").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scopes: text("scopes").array().notNull(),
    // Refresh-rotation chain (SPEC §5.5): replayed revoked refresh tokens
    // revoke the whole chain.
    parentId: uuid("parent_id").references((): AnyPgColumn => oauthTokens.id),
    // 'oauth' = issued through the consent flow; 'personal' = generated in
    // Settings, no refresh token, never part of a rotation chain.
    type: text("type").notNull().default("oauth"),
    // Personal tokens: the name shown in Settings and in provenance.
    label: text("label"),
    // Limits this token to some projects (and optionally a directory in
    // each). Null = the whole account. Enforced in lib/mcp/authz.ts.
    restriction: jsonb("restriction").$type<TokenRestriction>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("oauth_tokens_user_client_idx")
      .on(table.userId, table.clientId)
      .where(sql`${table.revokedAt} is null`),
    check(
      "oauth_tokens_kind_check",
      sql`${table.kind} in ('access','refresh')`,
    ),
    check(
      "oauth_tokens_type_check",
      sql`${table.type} in ('oauth','personal')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Revisions (SPEC §3.4) — full snapshots with agent-level provenance.
// ---------------------------------------------------------------------------

export const revisions = pgTable(
  "revisions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    title: text("title").notNull(),
    visibility: text("visibility").notNull(),
    // Content lives behind the §4 ContentStore: exactly one of these is set.
    contentInline: text("content_inline"),
    storageKey: text("storage_key"),
    contentSha256: text("content_sha256").notNull(),
    contentBytes: integer("content_bytes").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id),
    authorRole: text("author_role").notNull(),
    authorKind: text("author_kind").notNull(),
    oauthClientId: uuid("oauth_client_id").references(() => oauthClients.id),
    oauthClientName: text("oauth_client_name"),
    agentSessionId: text("agent_session_id"),
    changeNote: text("change_note"),
    // Self-reported by the writing agent, all optional: the model, the
    // harness running it, and what this step of its work was. Plain columns
    // rather than one jsonb so the audit log can filter on them.
    model: text("model"),
    harness: text("harness"),
    stepSummary: text("step_summary"),
    // Which agent wrote this, as it reported itself (lib/agent-identity.ts).
    // Unverified: several agents can share one account and client.
    agentId: text("agent_id"),
    agentHandle: text("agent_handle"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Soft-deleted by the owner's plan history limit (lib/history.ts);
    // cleared again when the plan allows. Never set on the head revision.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("revisions_document_revision_unique").on(
      table.documentId,
      table.revision,
    ),
    index("revisions_document_revision_idx").on(
      table.documentId,
      table.revision.desc(),
    ),
    check(
      "one_content_location",
      sql`(${table.contentInline} is null) != (${table.storageKey} is null)`,
    ),
    check(
      "revisions_author_kind_check",
      sql`${table.authorKind} in ('agent','human')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Comments and anchors (SPEC §9, P1) — the review loop. Comments carry the
// same provenance discipline as revisions: who wrote it, human or agent, and
// through which client.
// ---------------------------------------------------------------------------

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id").references(() => users.id),
    // Always the THREAD ROOT: replies-to-replies are normalized up one level
    // so a thread is exactly one root plus a flat list of replies.
    parentId: uuid("parent_id").references((): AnyPgColumn => comments.id),
    body: text("body").notNull(),
    authorKind: text("author_kind").notNull(),
    oauthClientName: text("oauth_client_name"),
    // Self-reported agent identity of the author, and of whoever resolved
    // the thread (lib/agent-identity.ts). Unverified.
    agentId: text("agent_id"),
    agentHandle: text("agent_handle"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByKind: text("resolved_by_kind"),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolvedByAgentId: text("resolved_by_agent_id"),
    resolvedByAgentHandle: text("resolved_by_agent_handle"),
    // Edit honesty: bodies are mutable by their author, but never silently —
    // the byline shows "(edited)" whenever this is set.
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("comments_document_created_idx").on(
      table.documentId,
      table.createdAt,
    ),
    // The agent's working set: unresolved thread roots per document.
    index("comments_unresolved_idx")
      .on(table.documentId)
      .where(sql`${table.resolvedAt} is null and ${table.parentId} is null`),
    check(
      "comments_author_kind_check",
      sql`${table.authorKind} in ('agent','human')`,
    ),
    check(
      "comments_resolved_by_kind_check",
      sql`${table.resolvedByKind} in ('agent','human')`,
    ),
  ],
);

// One anchor per thread root; replies inherit the root's anchor and
// document-level comments have none. quote/prefix/suffix are immutable — every
// re-anchor starts from the original selection, so anchoring is self-healing
// even if a re-anchor pass is skipped (SPEC §9).
export const commentAnchors = pgTable(
  "comment_anchors",
  {
    commentId: uuid("comment_id")
      .primaryKey()
      .references(() => comments.id, { onDelete: "cascade" }),
    createdRevision: integer("created_revision").notNull(),
    quote: text("quote").notNull(),
    prefix: text("prefix").notNull(),
    suffix: text("suffix").notNull(),
    approxOffset: integer("approx_offset").notNull(),
    currentRevision: integer("current_revision").notNull(),
    currentOffset: integer("current_offset"),
    // Length of the matched span at current_offset — a drifted match is some
    // other span than the original quote, so length must be stored, not
    // derived. Null when orphaned.
    currentLength: integer("current_length"),
    status: text("status").notNull().default("anchored"),
    confidence: real("confidence"),
  },
  (table) => [
    check(
      "comment_anchors_status_check",
      sql`${table.status} in ('anchored','drifted','orphaned')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Quotas (SPEC §3.6) — keyed on the document's OWNER, not the writing user.
// ---------------------------------------------------------------------------

export const usageCounters = pgTable(
  "usage_counters",
  {
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    windowStart: date("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.bucket, table.windowStart] }),
  ],
);

// ---------------------------------------------------------------------------
// Abuse reports (SPEC §8) — report button on document pages feeds the admin
// queue; users.suspended_at is the kill switch.
// ---------------------------------------------------------------------------

export const abuseReports = pgTable(
  "abuse_reports",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    reporterUserId: uuid("reporter_user_id").references(() => users.id),
    reason: text("reason").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id),
  },
  (table) => [
    index("abuse_reports_open_idx")
      .on(table.createdAt)
      .where(sql`${table.resolvedAt} is null`),
  ],
);

// ---------------------------------------------------------------------------
// Plans and entitlements (ee/lib/plans.ts, lib/entitlements.ts). An account's
// effective plan is an active admin grant, else its Stripe subscription,
// else Free; per-account overrides then replace individual limits.
// ---------------------------------------------------------------------------

// An admin-assigned plan (comp, legacy, partner, or a public plan given by
// hand). Wins over the Stripe subscription while active.
export const planGrants = pgTable(
  "plan_grants",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    plan: text("plan").notNull(),
    reason: text("reason").notNull(),
    grantedBy: uuid("granted_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // At most one live grant per account; replacing one revokes the old.
    uniqueIndex("plan_grants_one_live_per_user")
      .on(table.userId)
      .where(sql`${table.revokedAt} is null`),
  ],
);

// One limit replaced for one account. Booleans are stored as 0/1; a null
// value means unlimited.
export const limitOverrides = pgTable(
  "limit_overrides",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: integer("value"),
    reason: text("reason").notNull(),
    setBy: uuid("set_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);

// Append-only record of every plan or limit change and every billing
// lifecycle step — the answer to "why does this account have these limits".
export const planEvents = pgTable(
  "plan_events",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    detail: jsonb("detail"),
    actorId: uuid("actor_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("plan_events_user_idx").on(table.userId, table.createdAt)],
);

// ---------------------------------------------------------------------------
// Billing (ee/lib/billing.ts) — a mirror of Stripe, refreshed from the Stripe
// API on every webhook and by the daily reconcile. Stripe is the source of
// truth; these rows exist so entitlement checks never call Stripe.
// ---------------------------------------------------------------------------

export const billingCustomers = pgTable("billing_customers", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id").unique().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const subscriptions = pgTable(
  "subscriptions",
  {
    // The Stripe subscription id.
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    // Stripe's status, verbatim (active, past_due, canceled, …).
    status: text("status").notNull(),
    // The plan the price maps to (ee/lib/plans.ts), via its lookup key.
    plan: text("plan").notNull(),
    interval: text("interval").notNull(),
    priceId: text("price_id").notNull(),
    quantity: integer("quantity").notNull().default(1),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    // When the subscription first went past_due in its current dunning
    // cycle; the grace period runs from here.
    pastDueSince: timestamp("past_due_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("subscriptions_user_idx").on(table.userId)],
);

// Every Stripe event received, once. The unique id makes redelivery a
// no-op; the rows double as the billing audit log.
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
});

// ---------------------------------------------------------------------------
// View counts (lib/views.ts) — one aggregate number per document per day.
// No reader identity, IP or cookie is stored.
// ---------------------------------------------------------------------------

export const documentViews = pgTable(
  "document_views",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    views: integer("views").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.day] })],
);

// ---------------------------------------------------------------------------
// Share links (lib/share-links.ts) — a token URL (/s/<token>) that lets
// anyone holding it read one document, private ones included, optionally
// behind a password and an expiry. Only the token's hash is stored.
// ---------------------------------------------------------------------------

export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").unique().notNull(),
    label: text("label"),
    // scrypt$<salt>$<hash>, or null for no password.
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    uses: integer("uses").notNull().default(0),
    // "Only these people": the link opens only for a listed address whose
    // owner proved it by following an emailed link (share_link_invitees).
    restricted: boolean("restricted").notNull().default(false),
  },
  (table) => [index("share_links_document_idx").on(table.documentId)],
);

// The people a restricted link is for. No account needed: a reader proves an
// address by following a signed link mailed to it, which sets a cookie.
export const shareLinkInvitees = pgTable(
  "share_link_invitees",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    linkId: uuid("link_id")
      .notNull()
      .references(() => shareLinks.id, { onDelete: "cascade" }),
    email: citext("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // First time the address was proven; null until then.
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    // Throttles "send me a new link" to one mail a minute per address.
    lastMailedAt: timestamp("last_mailed_at", { withTimezone: true }),
  },
  (table) => [
    unique("share_link_invitees_unique").on(table.linkId, table.email),
  ],
);

// ---------------------------------------------------------------------------
// Read receipts (lib/reads.ts) — who opened a document, among the people it
// was shared with by name: members (a user) and restricted-link invitees.
// Anonymous readers stay aggregate counts in document_views.
// ---------------------------------------------------------------------------

export const documentReads = pgTable(
  "document_reads",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    inviteeId: uuid("invitee_id").references(() => shareLinkInvitees.id, {
      onDelete: "cascade",
    }),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    opens: integer("opens").notNull().default(1),
  },
  (table) => [
    uniqueIndex("document_reads_user_unique")
      .on(table.documentId, table.userId)
      .where(sql`${table.userId} is not null`),
    uniqueIndex("document_reads_invitee_unique")
      .on(table.documentId, table.inviteeId)
      .where(sql`${table.inviteeId} is not null`),
    check(
      "document_reads_one_reader",
      sql`(${table.userId} is null) <> (${table.inviteeId} is null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Last seen (lib/last-seen.ts) — the newest revision each signed-in member
// has opened, owner included, so the read page can say what changed since
// they last looked. Separate from document_reads, which is the owner's read
// receipts and never counts the owner's own opens.
// ---------------------------------------------------------------------------

export const documentLastSeen = pgTable(
  "document_last_seen",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.userId] })],
);

// ---------------------------------------------------------------------------
// Approvals (lib/reviews.ts) — every review decision ever made on a document,
// bound to the revision it covered. Kept when the owner turns approvals off,
// so the record survives an opt-out.
// ---------------------------------------------------------------------------

export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    reviewerId: uuid("reviewer_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Same provenance discipline as revisions and comments.
    reviewerKind: text("reviewer_kind").notNull(),
    // Self-reported agent identity of the reviewer (lib/agent-identity.ts).
    reviewerAgentId: text("reviewer_agent_id"),
    reviewerAgentHandle: text("reviewer_agent_handle"),
    decision: text("decision").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("approvals_document_created_idx").on(
      table.documentId,
      table.createdAt,
    ),
    check(
      "approvals_decision_check",
      sql`${table.decision} in ('approved','changes_requested')`,
    ),
    check(
      "approvals_reviewer_kind_check",
      sql`${table.reviewerKind} in ('agent','human')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Webhooks (lib/webhooks.ts) — signed POSTs to an owner's endpoints on
// comment and review events. Sent once, right after the write, never
// retried; every attempt is logged in webhook_deliveries.
// ---------------------------------------------------------------------------

export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    // The HMAC key. Kept in the clear because every delivery signs with it;
    // shown to the owner once, at creation.
    secret: text("secret").notNull(),
    eventTypes: text("event_types").array().notNull(),
    // Null: every document the owner owns; otherwise the listed projects
    // (never empty). No foreign key: a deleted project's id just stops
    // matching, so an endpoint never widens to "everything" by accident.
    projectIds: uuid("project_ids").array(),
    // Paused endpoints receive nothing. Why: 'owner' (by hand), 'failures'
    // (10 in a row), or 'plan' (beyond the plan's endpoint limit — undone
    // automatically when the plan allows it again).
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pausedReason: text("paused_reason"),
    // Null until the first delivery. The failure email fires only on the
    // step from "not false" to false, so an outage mails once.
    lastDeliveryOk: boolean("last_delivery_ok"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    failureEmailedAt: timestamp("failure_emailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("webhook_endpoints_owner_idx").on(table.ownerId, table.createdAt),
    check(
      "webhook_endpoints_paused_reason_check",
      sql`${table.pausedReason} in ('owner','failures','plan')`,
    ),
    check(
      "webhook_endpoints_paused_check",
      sql`(${table.pausedAt} is null) = (${table.pausedReason} is null)`,
    ),
  ],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull(),
    responseCode: integer("response_code"),
    error: text("error"),
    durationMs: integer("duration_ms"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("webhook_deliveries_endpoint_idx").on(
      table.endpointId,
      table.attemptedAt,
    ),
    check(
      "webhook_deliveries_status_check",
      sql`${table.status} in ('succeeded','failed')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Audit log (lib/audit.ts) — one row per tool call made with an OAuth
// connection or API key, on the account that owns the credential. Read by
// Settings > Audit log and the export; rows older than the plan's auditDays
// are hidden at read time and deleted by the daily cron.
// ---------------------------------------------------------------------------

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    // The account the credential acts for. Cascades with the account.
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // 'oauth' (a connected client) or 'personal' (an API key).
    credentialType: text("credential_type").notNull(),
    // Personal tokens: the key's id, stable for its life. Null for OAuth
    // connections, whose access token rotates; those group by oauthClientId.
    // No foreign key: the log outlives a revoked or deleted key.
    tokenId: uuid("token_id"),
    // The name shown for the actor when the call was made ("Claude",
    // "Personal token: deploy-bot"). A snapshot, so renames don't rewrite it.
    credentialLabel: text("credential_label").notNull(),
    oauthClientId: uuid("oauth_client_id"),
    tool: text("tool").notNull(),
    // True for tools that only read.
    readOnly: boolean("read_only").notNull(),
    // 'ok', or the ToolError code (forbidden, not_found, quota_exceeded, …).
    outcome: text("outcome").notNull(),
    // What the call named: the document id or slug, and the project.
    documentRef: text("document_ref"),
    projectRef: text("project_ref"),
  },
  (table) => [
    index("audit_events_user_time_idx").on(table.userId, table.occurredAt),
    index("audit_events_token_idx").on(table.tokenId, table.occurredAt),
    check(
      "audit_events_credential_type_check",
      sql`${table.credentialType} in ('oauth','personal')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Lifecycle (ee/lib/upgrade-signals.ts, ee/lib/lifecycle.ts). Which paid wall each
// account ran into, and which product emails the daily job has sent, so a
// rule fires once per account and the funnel can be read back.
// ---------------------------------------------------------------------------

// One row per refusal for lack of a paid feature or limit, recorded against
// the account whose plan would lift it (the document owner).
export const upgradeSignals = pgTable(
  "upgrade_signals",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // private_documents, clean_urls, history, share_links, approvals,
    // webhooks, scoped_connections, personal_tokens, projects, members,
    // daily_quota, storage.
    kind: text("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("upgrade_signals_user_time_idx").on(table.userId, table.createdAt),
  ],
);

// A product email decided for an account. 'holdout' rows record what the
// control group would have received, so lift can be measured.
export const lifecycleEmails = pgTable(
  "lifecycle_emails",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    // An Outcome from lib/email.ts, or 'holdout'.
    outcome: text("outcome").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    // 'auto' (the daily job) or 'manual' (an admin sent it from /admin).
    // Manual sends stay out of the job-vs-holdout comparison.
    source: text("source").notNull().default("auto"),
    // The admin who sent a manual email.
    sentBy: uuid("sent_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.kind] }),
    index("lifecycle_emails_sent_idx").on(table.sentAt),
  ],
);

// Every product email Offprint tried to send, one row per attempt: repeats,
// failures and admin tests included. Resend's webhooks (lib/email-events.ts)
// move a row through delivered / opened / clicked / bounced / complained and
// keep the first time of each.
export const emailSends = pgTable(
  "email_sends",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    // Null once the account is deleted; the address stays for the record.
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    toEmail: citext("to_email").notNull(),
    kind: text("kind").notNull(),
    // 'auto' (daily job), 'manual' (admin send), 'test' (admin test to self).
    source: text("source").notNull(),
    sentBy: uuid("sent_by").references(() => users.id, {
      onDelete: "set null",
    }),
    subject: text("subject").notNull(),
    // pending → sent | failed, then delivered, delivery_delayed, opened,
    // clicked, bounced, complained as Resend reports them. The latest
    // significant state; the timestamps below keep the history.
    status: text("status").notNull(),
    // Why a send failed: an Outcome (quota, auth, error, skipped) or a
    // bounce type.
    failure: text("failure"),
    error: text("error"),
    httpStatus: integer("http_status"),
    // Resend's id for the message; webhook events refer to it.
    messageId: text("message_id").unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    opens: integer("opens").notNull().default(0),
    firstClickedAt: timestamp("first_clicked_at", { withTimezone: true }),
    clicks: integer("clicks").notNull().default(0),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    complainedAt: timestamp("complained_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("email_sends_user_idx").on(table.userId, table.createdAt),
    index("email_sends_created_idx").on(table.createdAt),
    index("email_sends_kind_idx").on(table.kind, table.createdAt),
  ],
);

// Each webhook event Resend delivered, as received. svix_id makes a retried
// delivery a no-op.
export const emailEvents = pgTable(
  "email_events",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    svixId: text("svix_id").unique().notNull(),
    sendId: uuid("send_id").references(() => emailSends.id, {
      onDelete: "cascade",
    }),
    messageId: text("message_id"),
    // email.sent, email.delivered, email.opened, email.clicked, ...
    type: text("type").notNull(),
    // The clicked link, or the bounce type and message.
    detail: jsonb("detail"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("email_events_send_idx").on(table.sendId, table.occurredAt),
    index("email_events_message_idx").on(table.messageId),
  ],
);
