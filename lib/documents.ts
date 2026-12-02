import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  ilike,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { AgentIdentity } from "@/lib/agent-identity";
import { trackServer } from "@/lib/analytics";
import { reanchorComments } from "@/lib/comments";
import { contentStore } from "@/lib/content/store";
import { db } from "@/lib/db/client";
import {
  directories,
  documentMembers,
  documents,
  documentUrlHistory,
  projectMembers,
  projects,
  revisions,
  users,
} from "@/lib/db/schema";
import {
  type Entitlements,
  getEntitlements,
  UPGRADE_URL,
} from "@/lib/entitlements";
import { notifyIndexNowForDocument } from "@/lib/indexnow";
import { MAX_DOCUMENT_BYTES } from "@/lib/limits";
import { type AuthzResult, assertCan, type Role } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import {
  assertTargetInScope,
  documentScopeCondition,
} from "@/lib/oauth/restriction";
import { paywall } from "@/lib/paywall";
import { getOrCreateDefaultProject, violates } from "@/lib/projects";
import {
  assertUnderQuota,
  assertUnderStorageLimits,
  quotaIncrementQuery,
} from "@/lib/quota";
import { emitReviewRequested, stateAfterRevision } from "@/lib/reviews";

// Who is writing, for revision provenance (SPEC §3.4) — the differentiator,
// populate it properly.
export type AuthorContext = AgentIdentity & {
  userId: string;
  kind: "agent" | "human";
  oauthClientId?: string | null;
  oauthClientName?: string | null;
  agentSessionId?: string | null;
  // Self-reported by the agent on each write; never inferred.
  model?: string | null;
  harness?: string | null;
};

export type Visibility = "public" | "private";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function base62(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += BASE62[bytes[i] % 62];
  }
  return out;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function byteLength(input: string): number {
  return Buffer.byteLength(input, "utf8");
}

export function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return base || "untitled";
}

function assertMarkdownSize(markdown: string): number {
  const bytes = byteLength(markdown);
  if (bytes > MAX_DOCUMENT_BYTES) {
    throw new ToolError(
      "invalid_input",
      `Document is ${bytes} bytes; the limit is ${MAX_DOCUMENT_BYTES} bytes (1 MB). Split the content into multiple documents and link between them.`,
    );
  }
  return bytes;
}

async function assertVisibilityAllowed(
  ownerId: string,
  ent: Entitlements,
  visibility: Visibility,
) {
  if (visibility === "private" && !ent.privateDocuments) {
    throw await paywall(
      ownerId,
      "private_documents",
      new ToolError(
        "forbidden",
        `Private documents need the document owner to be on a plan that includes them. Publish it as public (unlisted: only people with the link can read it), or have the owner upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
}

// After a lapse or downgrade, private documents stay private and readable
// but become read-only (never made public, never deleted).
async function assertPrivateWritable(
  ownerId: string,
  ent: Entitlements,
  visibility: Visibility,
) {
  if (visibility === "private" && !ent.privateDocuments) {
    throw await paywall(
      ownerId,
      "private_documents",
      new ToolError(
        "forbidden",
        `This private document is read-only: the owner's plan no longer includes private documents. It stays private and readable. The owner can make it editable again by upgrading at ${UPGRADE_URL}.`,
      ),
    );
  }
}

export type DocumentUrls = { url: string; stableUrl: string };

export async function urlsFor(doc: {
  ownerId: string;
  slug: string;
  shortCode: string;
}): Promise<DocumentUrls> {
  const owner = await db.query.users.findFirst({
    where: eq(users.id, doc.ownerId),
    columns: { handle: true },
  });
  return {
    url: `/@${owner?.handle}/${doc.slug}`,
    stableUrl: `/d/${doc.shortCode}`,
  };
}

// ---------------------------------------------------------------------------
// Clean URLs — /@handle/roadmap instead of /@handle/roadmap-x7k2Qa. Opt-in
// per document on plans with cleanUrls; discoverable by design, so the
// suffixed default never changes. The same feature covers changing a
// document's address after it's published: on Free, the URL a document is
// published at is the URL it keeps.
// ---------------------------------------------------------------------------

const SUFFIX = /-[0-9A-Za-z]{6}$/;

async function assertCleanUrlsAllowed(ownerId: string, ent: Entitlements) {
  if (!ent.cleanUrls) {
    throw await paywall(
      ownerId,
      "clean_urls",
      new ToolError(
        "forbidden",
        `Clean URLs (no random suffix) need the document owner to be on a plan that includes them. Omit clean_url for a suffixed URL, or upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
}

async function assertAddressChangeAllowed(ownerId: string, ent: Entitlements) {
  if (!ent.cleanUrls) {
    throw await paywall(
      ownerId,
      "clean_urls",
      new ToolError(
        "forbidden",
        `Changing a document's URL needs the document owner to be on a plan with custom URLs. The current URL and the stable /d/ link keep working. The owner can upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
}

function cleanSlugTaken(slug: string) {
  return new ToolError(
    "invalid_input",
    `The owner already uses the address '${slug}' for another document. Pick a different slug, or omit clean_url for a suffixed URL.`,
  );
}

// A clean slug must not be live for another document, nor be an old address
// that still redirects to one — taking it would hijack that old link.
async function assertCleanSlugFree(
  ownerId: string,
  slug: string,
  documentId: string | null,
) {
  const owner = await db.query.users.findFirst({
    where: eq(users.id, ownerId),
    columns: { handle: true },
  });
  const [live, historical] = await Promise.all([
    db.query.documents.findFirst({
      where: and(eq(documents.ownerId, ownerId), eq(documents.slug, slug)),
      columns: { id: true },
    }),
    owner
      ? db.query.documentUrlHistory.findFirst({
          where: and(
            eq(documentUrlHistory.oldHandle, owner.handle),
            eq(documentUrlHistory.oldSlug, slug),
          ),
        })
      : null,
  ]);
  if (
    (live && live.id !== documentId) ||
    (historical && historical.documentId !== documentId)
  ) {
    throw cleanSlugTaken(slug);
  }
}

// The readable part of a slug, and whether it's clean.
export function splitSlug(slug: string): { stem: string; clean: boolean } {
  return SUFFIX.test(slug)
    ? { stem: slug.replace(SUFFIX, ""), clean: false }
    : { stem: slug, clean: true };
}

// Change a document's address: a new readable stem, and clean or suffixed.
// The old address keeps working through URL history.
export async function setDocumentAddress(input: {
  userId: string;
  documentId: string;
  slug: string;
  clean: boolean;
}) {
  const { document: doc } = await assertCan(
    input.userId,
    input.documentId,
    "manage",
  );
  // Gated on the OWNER's plan, like every other paid feature.
  await assertAddressChangeAllowed(
    doc.ownerId,
    await getEntitlements(doc.ownerId),
  );
  const stem = slugify(input.slug);
  if (input.clean) await assertCleanSlugFree(doc.ownerId, stem, doc.id);
  const current = splitSlug(doc.slug);
  if (current.stem === stem && current.clean === input.clean) {
    return { document: doc };
  }
  const next = input.clean ? stem : `${stem}-${base62(6)}`;
  const owner = await db.query.users.findFirst({
    where: eq(users.id, doc.ownerId),
    columns: { handle: true },
  });
  try {
    await db.batch([
      db
        .insert(documentUrlHistory)
        .values({
          oldHandle: owner?.handle ?? "",
          oldSlug: doc.slug,
          documentId: doc.id,
        })
        .onConflictDoNothing(),
      db.update(documents).set({ slug: next }).where(eq(documents.id, doc.id)),
    ]);
  } catch (err) {
    if (violates(err, "documents_owner_slug_unique")) {
      throw cleanSlugTaken(next);
    }
    throw err;
  }
  const updated = await db.query.documents.findFirst({
    where: eq(documents.id, doc.id),
  });
  return { document: updated ?? doc };
}

// Change who can read a document, from its settings page. Managing access is
// the owner's call, so this asks for 'manage' rather than updateDocument's
// 'write'; the change itself is an ordinary revision, so history and the
// owner-plan gate behave exactly as they do for an agent's publish.
export async function setDocumentVisibility(input: {
  userId: string;
  documentId: string;
  visibility: Visibility;
}) {
  const { document: doc } = await assertCan(
    input.userId,
    input.documentId,
    "manage",
  );
  // Saving the current setting is a no-op, not a revision (and not an error
  // on a private document whose owner's plan has lapsed).
  if (doc.visibility === input.visibility) return { document: doc };
  return updateDocument({
    author: { userId: input.userId, kind: "human" },
    documentId: input.documentId,
    visibility: input.visibility,
    changeNote: `Made ${input.visibility}`,
  });
}

// ---------------------------------------------------------------------------
// Create (SPEC §7 publish_document)
// ---------------------------------------------------------------------------

export async function createDocument(input: {
  author: AuthorContext;
  title: string;
  markdown: string;
  slug?: string;
  // Use the slug exactly, with no random suffix (a paid feature).
  cleanUrl?: boolean;
  visibility?: Visibility;
  changeNote?: string;
  // What this step of the agent's work was, beside the change note.
  stepSummary?: string;
  // Both optional: undefined project targets the author's Default project;
  // undefined/null directory targets the project root.
  projectId?: string;
  directoryId?: string | null;
}) {
  const { author } = input;
  const visibility = input.visibility ?? "public";
  const contentBytes = assertMarkdownSize(input.markdown);
  const ent = await getEntitlements(author.userId);
  await assertVisibilityAllowed(author.userId, ent, visibility);
  if (input.cleanUrl) await assertCleanUrlsAllowed(author.userId, ent);
  await assertUnderQuota(author.userId, "create", ent);
  await assertUnderStorageLimits(author.userId, ent, {
    newBytes: contentBytes,
    replacedBytes: 0,
    creating: true,
  });

  // A document always lives in a project owned by the document's owner.
  let projectId = input.projectId;
  if (projectId) {
    const project = await db.query.projects.findFirst({
      where: and(eq(projects.id, projectId), isNull(projects.deletedAt)),
    });
    if (!project || project.ownerId !== author.userId) {
      throw new ToolError(
        "not_found",
        "You own no project with that id. Documents can only be created in your own projects — call list_projects to see them.",
      );
    }
  } else {
    projectId = (await getOrCreateDefaultProject(author.userId)).id;
  }
  const directoryId = input.directoryId ?? null;
  if (directoryId) {
    const dir = await db.query.directories.findFirst({
      where: eq(directories.id, directoryId),
    });
    if (!dir || dir.projectId !== projectId) {
      throw new ToolError(
        "invalid_input",
        "That directory does not exist in the target project. Call get_project to see its tree.",
      );
    }
  }

  await assertTargetInScope(projectId, directoryId);

  const documentId = randomUUID();
  const contentSha256 = sha256Hex(input.markdown);
  const ref = await contentStore.put(
    { documentId, revision: 1 },
    input.markdown,
  );

  // Unguessable slugs (SPEC §1, resolved). EVERY slug carries a 6-char base62
  // suffix — including caller-supplied ones. "Public" means unlisted, and that is
  // only true if the URL cannot be guessed: handles are enumerable, so a clean
  // slug like /@jrapp/roadmap is trivially discoverable by walking handles.
  // A caller-supplied slug controls the readable stem, never the whole path.
  // Clean (unsuffixed) slugs are a paid opt-in per document (cleanUrl); the
  // suffixed default stays. A clean slug that's taken fails loudly rather
  // than quietly gaining a suffix the caller didn't ask for.
  const slugStem = slugify(input.slug ?? input.title);
  if (input.cleanUrl) {
    await assertCleanSlugFree(author.userId, slugStem, null);
  }
  const slugCandidates = input.cleanUrl
    ? [slugStem]
    : [`${slugStem}-${base62(6)}`, `${slugStem}-${base62(6)}`];

  for (const slug of slugCandidates) {
    const shortCode = base62(10);
    try {
      await db.batch([
        db.insert(documents).values({
          id: documentId,
          shortCode,
          ownerId: author.userId,
          projectId,
          directoryId,
          slug,
          title: input.title,
          visibility,
          headRevision: 1,
          contentBytes,
        }),
        db.insert(documentMembers).values({
          documentId,
          userId: author.userId,
          role: "owner",
        }),
        db.insert(revisions).values({
          documentId,
          revision: 1,
          title: input.title,
          visibility,
          contentInline: ref.contentInline,
          storageKey: ref.storageKey,
          contentSha256,
          contentBytes,
          authorUserId: author.userId,
          authorRole: "owner",
          authorKind: author.kind,
          oauthClientId: author.oauthClientId ?? null,
          oauthClientName: author.oauthClientName ?? null,
          agentSessionId: author.agentSessionId ?? null,
          changeNote: input.changeNote ?? null,
          model: author.model ?? null,
          harness: author.harness ?? null,
          agentId: author.agentId ?? null,
          agentHandle: author.agentHandle ?? null,
          stepSummary: input.stepSummary ?? null,
        }),
        quotaIncrementQuery(author.userId, "create"),
      ]);
    } catch (err) {
      if (violates(err, "documents_owner_slug_unique")) {
        if (input.cleanUrl) throw cleanSlugTaken(slugStem);
        continue; // slug collision — try the suffixed candidate
      }
      throw err;
    }
    const doc = await db.query.documents.findFirst({
      where: eq(documents.id, documentId),
    });
    if (!doc) throw new Error("document vanished after insert");
    trackServer("document_published", {
      author_kind: author.kind,
      visibility,
    });
    return { document: doc, revision: 1, bytes: contentBytes };
  }
  // Both candidates collided. Each suffix is 6 base62 chars (~5.7e10 values), so
  // this is not a user-input problem — it means the suffix generator is degenerate
  // or the unique constraint is being tripped by something other than the slug.
  throw new Error(
    `slug allocation failed for stem '${slugStem}' after 2 attempts — suspect base62() entropy or a mislabelled unique violation`,
  );
}

// ---------------------------------------------------------------------------
// Update (SPEC §7 update_document) — optimistic concurrency + content dedup
// ---------------------------------------------------------------------------

async function conflictError(documentId: string, expected: number) {
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
  });
  const current = doc?.headRevision ?? 0;
  const head = await db.query.revisions.findFirst({
    where: and(
      eq(revisions.documentId, documentId),
      eq(revisions.revision, current),
    ),
  });
  let changedBy = "someone";
  if (head?.authorUserId) {
    const author = await db.query.users.findFirst({
      where: eq(users.id, head.authorUserId),
      columns: { handle: true },
    });
    changedBy = author?.handle ?? changedBy;
  }
  const kind = head?.authorKind ?? "unknown";
  return new ToolError(
    "revision_conflict",
    `Document is at revision ${current}, you passed expected_revision ${expected}. ${changedBy} edited it more recently. Call get_document to fetch current content, merge your changes, then retry with expected_revision ${current}.`,
    {
      current_revision: current,
      changed_by: changedBy,
      changed_by_kind: kind,
    },
  );
}

export async function updateDocument(input: {
  author: AuthorContext;
  documentId: string;
  markdown?: string;
  title?: string;
  visibility?: Visibility;
  expectedRevision?: number;
  changeNote?: string;
  stepSummary?: string;
}) {
  const { author, documentId } = input;
  const { document: doc, role } = await assertCan(
    author.userId,
    documentId,
    "write",
  );

  if (
    input.expectedRevision !== undefined &&
    input.expectedRevision !== doc.headRevision
  ) {
    throw await conflictError(documentId, input.expectedRevision);
  }

  const nextTitle = input.title ?? doc.title;
  const nextVisibility = input.visibility ?? (doc.visibility as Visibility);
  // Gated on the OWNER's plan, not the writer's (SPEC §1).
  const ent = await getEntitlements(doc.ownerId);
  if (nextVisibility === "private" && doc.visibility === "public") {
    await assertVisibilityAllowed(doc.ownerId, ent, nextVisibility);
  } else {
    await assertPrivateWritable(doc.ownerId, ent, nextVisibility);
  }

  const head = await db.query.revisions.findFirst({
    where: and(
      eq(revisions.documentId, documentId),
      eq(revisions.revision, doc.headRevision),
    ),
  });
  if (!head) throw new Error(`document ${documentId} has no head revision row`);

  const markdown =
    input.markdown ??
    (await contentStore.get(
      head.contentInline !== null
        ? { contentInline: head.contentInline, storageKey: null }
        : { contentInline: null, storageKey: head.storageKey as string },
    ));
  const contentBytes = assertMarkdownSize(markdown);
  const contentSha256 = sha256Hex(markdown);

  // Content-addressed dedup (SPEC §3.4): identical content with no metadata
  // change returns the current revision without writing. Agents re-publish
  // identical content constantly; this makes that free.
  if (
    contentSha256 === head.contentSha256 &&
    nextTitle === doc.title &&
    nextVisibility === doc.visibility
  ) {
    return {
      document: doc,
      revision: doc.headRevision,
      bytesDelta: 0,
      deduped: true,
    };
  }

  await assertUnderQuota(doc.ownerId, "update", ent);
  await assertUnderStorageLimits(doc.ownerId, ent, {
    newBytes: contentBytes,
    replacedBytes: doc.contentBytes,
    creating: false,
  });

  const nextRevision = doc.headRevision + 1;
  // A new revision resets an enabled review to the new text; a document
  // with approvals off (null) is untouched.
  const nextReviewState = stateAfterRevision(ent.approvals);
  const ref = await contentStore.put(
    { documentId, revision: nextRevision },
    markdown,
  );

  try {
    await db.batch([
      // Guarded head bump: with no interactive transaction on the HTTP
      // driver, the unique (document_id, revision) index is the arbiter —
      // a concurrent writer makes this batch abort, never double-write.
      db
        .update(documents)
        .set({
          title: nextTitle,
          visibility: nextVisibility,
          headRevision: nextRevision,
          contentBytes,
          updatedAt: new Date(),
          reviewState: sql`case when ${documents.reviewState} is null then null else ${nextReviewState} end`,
          reviewRevision: sql`case when ${documents.reviewState} is null then null else ${nextRevision}::int end`,
        })
        .where(
          and(
            eq(documents.id, documentId),
            eq(documents.headRevision, doc.headRevision),
          ),
        ),
      db.insert(revisions).values({
        documentId,
        revision: nextRevision,
        title: nextTitle,
        visibility: nextVisibility,
        contentInline: ref.contentInline,
        storageKey: ref.storageKey,
        contentSha256,
        contentBytes,
        authorUserId: author.userId,
        authorRole: role ?? "owner",
        authorKind: author.kind,
        oauthClientId: author.oauthClientId ?? null,
        oauthClientName: author.oauthClientName ?? null,
        agentSessionId: author.agentSessionId ?? null,
        changeNote: input.changeNote ?? null,
        model: author.model ?? null,
        harness: author.harness ?? null,
        agentId: author.agentId ?? null,
        agentHandle: author.agentHandle ?? null,
        stepSummary: input.stepSummary ?? null,
      }),
      quotaIncrementQuery(doc.ownerId, "update"),
    ]);
  } catch (err) {
    if (violates(err, "revisions_document_revision_unique")) {
      throw await conflictError(
        documentId,
        input.expectedRevision ?? doc.headRevision,
      );
    }
    throw err;
  }

  // Re-anchor every comment against the new content, synchronously (SPEC §9):
  // the whole point of quote anchoring is that comments survive the very next
  // agent rewrite, so the work belongs on the write path. Never fail the
  // write over it — anchors re-derive from their immutable original quotes,
  // so a skipped pass self-heals on the next revision.
  const oldContent =
    input.markdown === undefined
      ? markdown
      : await contentStore.get(
          head.contentInline !== null
            ? { contentInline: head.contentInline, storageKey: null }
            : { contentInline: null, storageKey: head.storageKey as string },
        );
  try {
    await reanchorComments({
      documentId,
      oldContent,
      newContent: markdown,
      newRevision: nextRevision,
    });
  } catch (err) {
    console.error(`re-anchoring failed for document ${documentId}:`, err);
  }

  const updated = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
  });
  // Back in review after a decision: tell the owner's endpoints. A document
  // already in review just moves on to the new revision.
  if (
    updated?.reviewState === "in_review" &&
    doc.reviewState !== null &&
    doc.reviewState !== "in_review"
  ) {
    emitReviewRequested({
      doc: updated,
      revision: nextRevision,
      actor: { userId: author.userId, kind: author.kind },
      reason: "revised",
    });
  }
  trackServer("document_updated", { author_kind: author.kind });
  notifyIndexNowForDocument(updated ?? doc);
  return {
    document: updated ?? doc,
    revision: nextRevision,
    bytesDelta: contentBytes - head.contentBytes,
    deduped: false,
  };
}

// ---------------------------------------------------------------------------
// Read (SPEC §7 get_document)
// ---------------------------------------------------------------------------

export async function getDocumentContent(
  userId: string | null,
  documentId: string,
  revisionNumber?: number,
  // Callers that already ran assertCan(…, "read") pass the result to skip a
  // repeat of its three-to-four round trips.
  authz?: AuthzResult,
) {
  const { document: doc, role } =
    authz ?? (await assertCan(userId, documentId, "read"));
  const target = revisionNumber ?? doc.headRevision;
  const rev = await db.query.revisions.findFirst({
    where: and(
      eq(revisions.documentId, documentId),
      eq(revisions.revision, target),
    ),
  });
  if (!rev) {
    throw new ToolError(
      "not_found",
      `Revision ${target} does not exist for this document; it is currently at revision ${doc.headRevision}. Omit the revision parameter to read the latest.`,
    );
  }
  if (rev.deletedAt) {
    throw await paywall(
      doc.ownerId,
      "history",
      new ToolError(
        "not_found",
        `Revision ${target} is older than the version history the owner's plan keeps. The latest is revision ${doc.headRevision}. Full history comes back if the owner upgrades at ${UPGRADE_URL}.`,
      ),
    );
  }
  const content = await contentStore.get(
    rev.contentInline !== null
      ? { contentInline: rev.contentInline, storageKey: null }
      : { contentInline: null, storageKey: rev.storageKey as string },
  );
  return { document: doc, role, revision: rev, content };
}

// Resolve /@handle/slug → live document, or a URL-history redirect target
// (SPEC §3.3: live lookup → history → 301 → 404).
export async function resolveByHandleAndSlug(handle: string, slug: string) {
  // One join instead of owner-then-document: two sequential round trips
  // on the hottest path.
  const [live] = await db
    .select({ document: documents })
    .from(users)
    .innerJoin(documents, eq(documents.ownerId, users.id))
    .where(
      and(
        eq(users.handle, handle),
        eq(documents.slug, slug),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  if (live) return { document: live.document, redirect: null };
  const historical = await db.query.documentUrlHistory.findFirst({
    where: and(
      eq(documentUrlHistory.oldHandle, handle),
      eq(documentUrlHistory.oldSlug, slug),
    ),
  });
  if (historical) {
    const doc = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, historical.documentId),
        isNull(documents.deletedAt),
      ),
    });
    if (doc) {
      return { document: null, redirect: await urlsFor(doc) };
    }
  }
  return { document: null, redirect: null };
}

// ---------------------------------------------------------------------------
// List (SPEC §7 list_documents) — everything reachable via membership
// ---------------------------------------------------------------------------

export async function listDocumentsFor(
  userId: string,
  opts: {
    query?: string;
    visibility?: Visibility;
    role?: Role;
    ownedByMe?: boolean;
    projectId?: string;
    limit?: number;
    cursor?: string;
  } = {},
) {
  const limit = Math.min(opts.limit ?? 20, 50);
  // Reachability is the union of both membership surfaces; the effective role
  // is the explicit document role when present (the per-document override),
  // else the inherited project role — same rule as assertCan.
  const effectiveRole = sql<string>`coalesce(${documentMembers.role}, ${projectMembers.role})`;
  const conditions = [isNull(documents.deletedAt), isNotNull(effectiveRole)];
  if (opts.visibility)
    conditions.push(eq(documents.visibility, opts.visibility));
  if (opts.role) conditions.push(sql`${effectiveRole} = ${opts.role}`);
  if (opts.ownedByMe) conditions.push(eq(documents.ownerId, userId));
  if (opts.projectId) conditions.push(eq(documents.projectId, opts.projectId));
  if (opts.query) conditions.push(ilike(documents.title, `%${opts.query}%`));
  const scope = await documentScopeCondition();
  if (scope) conditions.push(scope);
  if (opts.cursor) {
    const decoded = decodeCursor(opts.cursor);
    if (decoded) {
      const cond = or(
        lt(documents.updatedAt, decoded.updatedAt),
        and(
          eq(documents.updatedAt, decoded.updatedAt),
          lt(documents.id, decoded.id),
        ),
      );
      if (cond) conditions.push(cond);
    }
  }

  const rows = await db
    .select({
      document: documents,
      role: effectiveRole,
      ownerHandle: users.handle,
      projectName: sql<string>`${projects.name}::text`,
    })
    .from(documents)
    .innerJoin(users, eq(documents.ownerId, users.id))
    .innerJoin(projects, eq(documents.projectId, projects.id))
    .leftJoin(
      documentMembers,
      and(
        eq(documentMembers.documentId, documents.id),
        eq(documentMembers.userId, userId),
      ),
    )
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, documents.projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(documents.updatedAt), desc(documents.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const nextCursor =
    rows.length > limit && page.length > 0
      ? encodeCursor(
          page[page.length - 1].document.updatedAt,
          page[page.length - 1].document.id,
        )
      : null;
  return { rows: page, nextCursor };
}

// The dashboard's circulation column: the latest revisions across every
// document the user can reach, each carrying its provenance (SPEC §3.4 —
// who wrote it is the product). Same reachability rule as listDocumentsFor.
export async function listRecentRevisionsFor(userId: string, limit = 8) {
  const effectiveRole = sql<string>`coalesce(${documentMembers.role}, ${projectMembers.role})`;
  return db
    .select({
      documentId: documents.id,
      title: documents.title,
      slug: documents.slug,
      ownerHandle: users.handle,
      revision: revisions.revision,
      authorKind: revisions.authorKind,
      clientName: revisions.oauthClientName,
      createdAt: revisions.createdAt,
      role: effectiveRole,
    })
    .from(revisions)
    .innerJoin(documents, eq(revisions.documentId, documents.id))
    .innerJoin(users, eq(documents.ownerId, users.id))
    .leftJoin(
      documentMembers,
      and(
        eq(documentMembers.documentId, documents.id),
        eq(documentMembers.userId, userId),
      ),
    )
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, documents.projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .where(
      and(
        isNull(documents.deletedAt),
        isNull(revisions.deletedAt),
        isNotNull(effectiveRole),
      ),
    )
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(limit);
}

function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(`${updatedAt.toISOString()}|${id}`).toString("base64url");
}

function decodeCursor(cursor: string): { updatedAt: Date; id: string } | null {
  try {
    const [ts, id] = Buffer.from(cursor, "base64url").toString().split("|");
    const updatedAt = new Date(ts);
    if (Number.isNaN(updatedAt.getTime()) || !id) return null;
    return { updatedAt, id };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Delete (soft, 30-day recovery per SPEC §7)
// ---------------------------------------------------------------------------

export async function softDeleteDocument(userId: string, documentId: string) {
  const { document: doc } = await assertCan(userId, documentId, "delete");
  await db
    .update(documents)
    .set({ deletedAt: new Date() })
    .where(eq(documents.id, documentId));
  // A deleted guide should drop out of search now, not at the next crawl.
  notifyIndexNowForDocument(doc);
  return { deleted: true as const };
}

// ---------------------------------------------------------------------------
// Ownership transfer (SPEC §3.2/§3.3) — the only code allowed to write
// documents.owner_id.
// ---------------------------------------------------------------------------

export async function transferOwnership(
  userId: string,
  documentId: string,
  newOwnerId: string,
) {
  const { document: doc } = await assertCan(userId, documentId, "transfer");
  if (newOwnerId === doc.ownerId) return { document: doc };

  const [oldOwner, newOwner] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, doc.ownerId) }),
    db.query.users.findFirst({ where: eq(users.id, newOwnerId) }),
  ]);
  if (!newOwner || newOwner.deletedAt) {
    throw new ToolError(
      "invalid_input",
      "The transfer target user does not exist. Call list_collaborators to see this document's members.",
    );
  }

  // The recipient's plan must hold the document: private needs a plan with
  // private documents, and it counts against their document and storage
  // limits like any document they create.
  const recipient = await getEntitlements(newOwnerId);
  if (doc.visibility === "private" && !recipient.privateDocuments) {
    throw await paywall(
      newOwnerId,
      "private_documents",
      new ToolError(
        "forbidden",
        `@${newOwner.handle}'s plan doesn't include private documents, so they can't own this one. Make it public first, or ask them to upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
  await assertUnderStorageLimits(newOwnerId, recipient, {
    newBytes: doc.contentBytes,
    replacedBytes: 0,
    creating: true,
  });

  // The old URL keeps working via the history table; the slug may need a
  // suffix if the new owner already uses it.
  let slug = doc.slug;
  const clash = await db.query.documents.findFirst({
    where: and(eq(documents.ownerId, newOwnerId), eq(documents.slug, slug)),
  });
  if (clash) slug = `${doc.slug}-${base62(6)}`;

  // A document always lives in a project owned by its owner, so the transfer
  // lands it in the recipient's Default project, at the root.
  const targetProject = await getOrCreateDefaultProject(newOwnerId);

  await db.batch([
    db
      .insert(documentUrlHistory)
      .values({
        oldHandle: oldOwner?.handle ?? "",
        oldSlug: doc.slug,
        documentId,
      })
      .onConflictDoNothing(),
    // Demote first so one_owner_per_document never sees two owners.
    db
      .update(documentMembers)
      .set({ role: "editor" })
      .where(
        and(
          eq(documentMembers.documentId, documentId),
          eq(documentMembers.userId, doc.ownerId),
        ),
      ),
    db
      .insert(documentMembers)
      .values({ documentId, userId: newOwnerId, role: "owner" })
      .onConflictDoUpdate({
        target: [documentMembers.documentId, documentMembers.userId],
        set: { role: "owner" },
      }),
    db
      .update(documents)
      .set({
        ownerId: newOwnerId,
        slug,
        projectId: targetProject.id,
        directoryId: null,
      })
      .where(eq(documents.id, documentId)),
  ]);

  const updated = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
  });
  return { document: updated ?? doc };
}
