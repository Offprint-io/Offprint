import type { McpServer } from "@modelcontextprotocol/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { AGENT_IDENTITY_INPUT, identityOf } from "@/lib/agent-identity";
import { trackServer } from "@/lib/analytics";
import { markReadOnlyTool, recordToolCall } from "@/lib/audit";
import {
  createComment,
  listComments,
  listFeedback,
  replyToComment,
  resolveComment,
} from "@/lib/comments";
import { db } from "@/lib/db/client";
import { documentMembers, documents, projects, users } from "@/lib/db/schema";
import { diffMarkdown } from "@/lib/diff";
import {
  type AuthorContext,
  createDocument,
  getDocumentContent,
  listDocumentsFor,
  setDocumentAddress,
  softDeleteDocument,
  updateDocument,
  urlsFor,
} from "@/lib/documents";
import { assertCan, type Role } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import { OUTPUT_SCHEMAS } from "@/lib/mcp/output-schemas";
import { issuer } from "@/lib/oauth/http";
import {
  parseStoredRestriction,
  runWithRestriction,
} from "@/lib/oauth/restriction";
import {
  createProject,
  type DirectoryNode,
  directoryPathsFor,
  getOrCreateDefaultProject,
  getProjectTree,
  listProjectsFor,
  moveDocument,
  type ProjectDocument,
  resolveDirectoryPath,
} from "@/lib/projects";
import {
  getReviewState,
  type ReviewDecision,
  recordReviewDecision,
  requestReview,
} from "@/lib/reviews";

// SPEC §7 design rules: every write returns both URLs; never return the
// whole document by default; optimistic concurrency; errors are
// instructions. Nothing here may be client- or model-specific (G9).

const TRUNCATE_BYTES = 20_000;

type ToolAuth = {
  userId: string;
  handle: string;
  scopes: string[];
  oauthClientId: string | null;
  oauthClientName: string | null;
  sessionAgent: AuthorContext;
};

type ServerCtx = {
  http?: { authInfo?: { scopes?: string[]; extra?: Record<string, unknown> } };
};

function authFrom(ctx: ServerCtx, sessionId?: string): ToolAuth {
  const info = ctx.http?.authInfo;
  const extra = (info?.extra ?? {}) as Record<string, unknown>;
  const userId = typeof extra.userId === "string" ? extra.userId : null;
  if (!userId) {
    throw new ToolError(
      "forbidden",
      "This connection is not authenticated. Reconnect the MCP server so it can complete the OAuth flow.",
    );
  }
  const oauthClientId =
    typeof extra.oauthClientId === "string" ? extra.oauthClientId : null;
  const oauthClientName =
    typeof extra.oauthClientName === "string" ? extra.oauthClientName : null;
  return {
    userId,
    handle: typeof extra.handle === "string" ? extra.handle : "",
    scopes: info?.scopes ?? [],
    oauthClientId,
    oauthClientName,
    sessionAgent: {
      userId,
      kind: "agent",
      oauthClientId,
      oauthClientName,
      agentSessionId: sessionId ?? null,
    },
  };
}

function requireScope(auth: ToolAuth, scope: "docs:read" | "docs:write") {
  if (!auth.scopes.includes(scope)) {
    throw new ToolError(
      "forbidden",
      `This connection was granted [${auth.scopes.join(", ")}] but '${scope}' is required. The user must re-authorize with the ${scope} scope.`,
    );
  }
}

// Resolve a document_id-or-slug pair. A slug resolves within the CALLER's
// own documents.
async function resolveDocId(
  auth: ToolAuth,
  documentId?: string,
  slug?: string,
): Promise<string> {
  if (documentId) return documentId;
  if (slug) {
    const doc = await db.query.documents.findFirst({
      where: and(
        eq(documents.ownerId, auth.userId),
        eq(documents.slug, slug),
        isNull(documents.deletedAt),
      ),
    });
    if (doc) return doc.id;
    throw new ToolError(
      "not_found",
      `You own no document with slug '${slug}'. Slugs resolve against your own documents — for documents shared with you, pass document_id from list_documents.`,
    );
  }
  throw new ToolError(
    "invalid_input",
    "Pass either document_id or slug to identify the document.",
  );
}

function absolute(path: string): string {
  return `${issuer()}${path}`;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Resolve a project reference (uuid or name). Names resolve against the
// CALLER's own projects, mirroring slug resolution. A uuid passes through
// unless requireOwn — downstream assertCanProject covers shared projects.
// No reference at all means the caller's Default project.
async function resolveProjectId(
  auth: ToolAuth,
  ref: string | undefined,
  opts: { requireOwn: boolean },
): Promise<string> {
  if (!ref) return (await getOrCreateDefaultProject(auth.userId)).id;
  if (UUID_RE.test(ref)) {
    if (!opts.requireOwn) return ref;
    const project = await db.query.projects.findFirst({
      where: and(
        eq(projects.id, ref),
        eq(projects.ownerId, auth.userId),
        isNull(projects.deletedAt),
      ),
    });
    if (project) return project.id;
  } else {
    const project = await db.query.projects.findFirst({
      where: and(
        eq(projects.ownerId, auth.userId),
        eq(projects.name, ref),
        isNull(projects.deletedAt),
      ),
    });
    if (project) return project.id;
  }
  throw new ToolError(
    "not_found",
    `You own no project matching '${ref}'. Project names resolve against your own projects — for shared projects pass the project id from list_projects.`,
  );
}

// Shared shape for project/directory fields on document responses.
async function projectFieldsFor(doc: {
  projectId: string;
  directoryId: string | null;
}): Promise<{ project: string | null; directory_path: string | null }> {
  const project = await db.query.projects.findFirst({
    where: eq(projects.id, doc.projectId),
    columns: { name: true },
  });
  const path = doc.directoryId
    ? ((await directoryPathsFor([doc.directoryId])).get(doc.directoryId) ??
      null)
    : null;
  return { project: project?.name ?? null, directory_path: path };
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

// Successful results carry the payload twice: as JSON text for clients that
// read `content`, and as `structuredContent`, which the SDK validates against
// the tool's outputSchema (lib/mcp/output-schemas.ts).
function jsonResult(data: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

// Errors are instructions (SPEC §7): the agent gets a machine-readable code
// plus prose that says what to do next.
function wrap<A>(
  tool: string,
  fn: (args: A, ctx: ServerCtx) => Promise<ToolResult>,
): (args: A, ctx: ServerCtx) => Promise<ToolResult> {
  return async (args, ctx) => {
    try {
      // Everything the tool touches runs under the token's restriction, so
      // assertCan / assertCanProject and the list queries narrow to it.
      const restriction = parseStoredRestriction(
        (ctx.http?.authInfo?.extra as Record<string, unknown> | undefined)
          ?.restriction,
      );
      const result = await runWithRestriction(restriction, () => fn(args, ctx));
      trackServer("mcp_tool_call", { tool, outcome: "ok" });
      await recordToolCall({
        tool,
        outcome: "ok",
        args,
        extra: ctx.http?.authInfo?.extra,
      });
      return result;
    } catch (err) {
      if (err instanceof ToolError) {
        trackServer("mcp_tool_call", { tool, outcome: err.code });
        await recordToolCall({
          tool,
          outcome: err.code,
          args,
          extra: ctx.http?.authInfo?.extra,
        });
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(err.toResponse()) },
          ],
          isError: true,
        };
      }
      throw err;
    }
  };
}

// Line-oriented section extraction: returns the section whose heading text
// (or slug id) matches, up to the next heading of the same or higher level.
export function extractSection(
  markdown: string,
  section: string,
): string | null {
  const lines = markdown.split("\n");
  const wanted = section
    .trim()
    .toLowerCase()
    .replace(/^#+\s*/, "");
  const slugOf = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (!m) continue;
    const text = m[2].trim();
    if (text.toLowerCase() === wanted || slugOf(text) === slugOf(section)) {
      start = i;
      level = m[1].length;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s/);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function tableOfContents(markdown: string): string[] {
  return markdown
    .split("\n")
    .filter((l) => /^#{1,3}\s/.test(l))
    .map((l) => l.trim());
}

// How every document tool identifies its target: by id, or by slug among the
// caller's own documents (resolveDocId).
const DOCUMENT_ID = z
  .string()
  .uuid()
  .optional()
  .describe(
    "The document's id, from publish_document or list_documents. Pass this or slug.",
  );
const DOCUMENT_SLUG = z
  .string()
  .optional()
  .describe(
    "The document's slug, e.g. 'roadmap-k3n8qz'. Resolves only among documents you own; for documents shared with you, pass document_id.",
  );

// Optional provenance an agent reports about itself on each write, shown in
// the document's history. Self-reported and never inferred: Offprint cannot
// see which model or harness is on the other end of a connection.
const PROVENANCE_INPUT = {
  ...AGENT_IDENTITY_INPUT,
  model: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "The model writing this revision, by its own identifier. Shown in the document's history.",
    ),
  harness: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "The agent program or harness running the model (its name, optionally with a version). Shown in the document's history.",
    ),
  step_summary: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .optional()
    .describe(
      "One or two sentences on the work step that produced this revision (what you were asked to do and did), distinct from change_note's what-changed.",
    ),
};

function authorWith(
  auth: ToolAuth,
  args: {
    model?: string;
    harness?: string;
    agent_id?: string;
    agent_handle?: string;
  },
): AuthorContext {
  return {
    ...auth.sessionAgent,
    model: args.model ?? null,
    harness: args.harness ?? null,
    ...identityOf(args),
  };
}

// The provenance fields every revision carries, as tools return them.
function provenanceOf(rev: {
  authorKind: string;
  oauthClientName: string | null;
  agentSessionId: string | null;
  model: string | null;
  harness: string | null;
  agentId: string | null;
  agentHandle: string | null;
  changeNote: string | null;
  stepSummary: string | null;
}) {
  return {
    agent_id: rev.agentId,
    agent_handle: rev.agentHandle,
    author_kind: rev.authorKind,
    client: rev.oauthClientName,
    session_id: rev.agentSessionId,
    model: rev.model,
    harness: rev.harness,
    change_note: rev.changeNote,
    step_summary: rev.stepSummary,
  };
}

// Every tool carries a human title and behavior hints (MCP ToolAnnotations).
// Clients use them to decide when to ask before running a tool, and the
// Claude connector directory requires them. "Destructive" means data a user
// would lose: revisions keep history, so updates and moves are not.
export function registerTools(server: McpServer) {
  // Note which tools only read, for the audit log.
  const register = server.registerTool.bind(server) as (
    name: string,
    config: { annotations?: { readOnlyHint?: boolean } },
    handler: unknown,
  ) => unknown;
  (server as { registerTool: unknown }).registerTool = (
    name: string,
    config: { annotations?: { readOnlyHint?: boolean } },
    handler: unknown,
  ) => {
    if (config.annotations?.readOnlyHint) markReadOnlyTool(name);
    return register(name, config, handler);
  };

  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      annotations: {
        title: "Who am I",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.whoami,
      description:
        "Returns the authenticated user's id, handle, and granted scopes for this connection.",
      // Explicit empty schema: without one the SDK invokes the callback as
      // (ctx) instead of (args, ctx), which breaks the shared wrap() shape.
      inputSchema: z.object({}),
    },
    wrap("whoami", async (_args: Record<string, never>, ctx) => {
      const auth = authFrom(ctx);
      return jsonResult({
        user_id: auth.userId,
        handle: auth.handle,
        scopes: auth.scopes,
      });
    }),
  );

  server.registerTool(
    "publish_document",
    {
      title: "Publish document",
      annotations: {
        title: "Publish document",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.publish_document,
      description:
        "Create a new Markdown document. Returns the canonical URL (/@handle/slug) and a stable URL (/d/code) that survives renames — persist the stable one. The document gets revision 1; use update_document for subsequent edits instead of publishing again.",
      inputSchema: z.object({
        title: z
          .string()
          .min(1)
          .max(300)
          .describe(
            "The document's title, shown above the content and in link previews.",
          ),
        markdown: z
          .string()
          .min(1)
          .describe(
            "The document body in GitHub-flavored Markdown. Headings build the table of contents; remote images are not loaded.",
          ),
        slug: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe(
            "Optional readable stem for the URL. A random 6-character suffix is appended so the URL cannot be guessed (unless clean_url is set), so the final slug will not equal what you pass. Read `slug` and `url` from the response rather than constructing them.",
          ),
        clean_url: z
          .boolean()
          .optional()
          .describe(
            "Use the slug exactly, with no random suffix (e.g. /@you/roadmap). Only on plans with clean URLs. Clean URLs are guessable, so prefer them for documents meant to be found. Fails if the owner already uses that address.",
          ),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe(
            "public (default): anyone with the link can read; never indexed by search engines. private: only the owner and invited collaborators.",
          ),
        project: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Project name or id to file the document under. Resolves against your own projects; defaults to your Default project.",
          ),
        directory_path: z
          .string()
          .min(1)
          .max(600)
          .optional()
          .describe(
            "Directory path inside the project, e.g. 'research/notes'. Missing directories are created (max depth 5). Omit for the project root.",
          ),
        change_note: z
          .string()
          .max(500)
          .optional()
          .describe(
            "A short note on what changed and why, shown in the document's history.",
          ),
        session_id: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Your agent session's id, so revisions from one working session are grouped in the history.",
          ),
        ...PROVENANCE_INPUT,
      }),
    },
    wrap("publish_document", async (args, ctx) => {
      const auth = authFrom(ctx, args.session_id);
      requireScope(auth, "docs:write");
      const projectId = await resolveProjectId(auth, args.project, {
        requireOwn: true,
      });
      const directory = args.directory_path
        ? await resolveDirectoryPath(
            auth.userId,
            projectId,
            args.directory_path,
            { create: true },
          )
        : null;
      const { document, revision, bytes } = await createDocument({
        author: authorWith(auth, args),
        title: args.title,
        markdown: args.markdown,
        slug: args.slug,
        cleanUrl: args.clean_url,
        visibility: args.visibility,
        changeNote: args.change_note,
        stepSummary: args.step_summary,
        projectId,
        directoryId: directory?.id ?? null,
      });
      const urls = await urlsFor(document);
      return jsonResult({
        url: absolute(urls.url),
        stable_url: absolute(urls.stableUrl),
        document_id: document.id,
        slug: document.slug,
        revision,
        bytes,
        ...(await projectFieldsFor(document)),
      });
    }),
  );

  server.registerTool(
    "update_document",
    {
      title: "Update document",
      annotations: {
        title: "Update document",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.update_document,
      description:
        "Update a document's content, title, or visibility. Pass expected_revision (from your last read or write) so a concurrent edit by someone else fails loudly instead of being overwritten. Re-sending identical content is free — it dedups and returns the current revision.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        markdown: z
          .string()
          .optional()
          .describe(
            "The full new body in Markdown, replacing the current revision's content. Omit to change only the title or visibility.",
          ),
        title: z
          .string()
          .min(1)
          .max(300)
          .optional()
          .describe("A new title. Omit to keep the current one."),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe(
            "Change who can read the document: public (anyone with the link) or private (members only). Omit to keep it.",
          ),
        expected_revision: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "The revision number you last read or wrote. If someone else has written since, the update fails instead of overwriting their change.",
          ),
        change_note: z
          .string()
          .max(500)
          .optional()
          .describe(
            "A short note on what changed and why, shown in the document's history.",
          ),
        session_id: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Your agent session's id, so revisions from one working session are grouped in the history.",
          ),
        ...PROVENANCE_INPUT,
      }),
    },
    wrap("update_document", async (args, ctx) => {
      const auth = authFrom(ctx, args.session_id);
      requireScope(auth, "docs:write");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const result = await updateDocument({
        author: authorWith(auth, args),
        documentId,
        markdown: args.markdown,
        title: args.title,
        visibility: args.visibility,
        expectedRevision: args.expected_revision,
        changeNote: args.change_note,
        stepSummary: args.step_summary,
      });
      const urls = await urlsFor(result.document);
      return jsonResult({
        url: absolute(urls.url),
        revision: result.revision,
        bytes_delta: result.bytesDelta,
        deduped: result.deduped,
      });
    }),
  );

  server.registerTool(
    "set_document_url",
    {
      title: "Set document URL",
      annotations: {
        title: "Set document URL",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.set_document_url,
      description:
        "Change a document's address: a new readable slug, with or without the random suffix. The old URL keeps redirecting, and the stable /d/ link never changes. Owner only, and only on plans with custom URLs (on Free, a document keeps the URL it was published at).",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: z
          .string()
          .optional()
          .describe("The document's current slug, to identify it."),
        new_slug: z
          .string()
          .min(1)
          .max(100)
          .describe(
            "The new readable stem for the address. A random suffix is appended unless clean_url is set.",
          ),
        clean_url: z
          .boolean()
          .optional()
          .describe("Use new_slug exactly, with no random suffix."),
      }),
    },
    wrap("set_document_url", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const { document } = await setDocumentAddress({
        userId: auth.userId,
        documentId,
        slug: args.new_slug,
        clean: args.clean_url ?? false,
      });
      const urls = await urlsFor(document);
      return jsonResult({
        url: absolute(urls.url),
        stable_url: absolute(urls.stableUrl),
        slug: document.slug,
      });
    }),
  );

  server.registerTool(
    "get_document",
    {
      title: "Get document",
      annotations: {
        title: "Get document",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.get_document,
      description:
        "Read a document. For documents over 20 KB, request a specific section (heading text) or lines (e.g. '120-180') — the default read truncates at 20 KB and returns a table of contents instead of the full body.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        section: z
          .string()
          .optional()
          .describe(
            "Return only the section under this heading (its text, case-insensitive). Use for documents over 20 KB.",
          ),
        lines: z
          .string()
          .regex(/^\d+-\d+$/, "lines must look like '120-180'")
          .optional()
          .describe(
            "Return only this line range of the Markdown, e.g. '120-180'.",
          ),
        revision: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Read this past revision instead of the current one."),
      }),
    },
    wrap("get_document", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const { document, role, revision, content } = await getDocumentContent(
        auth.userId,
        documentId,
        args.revision,
      );
      const urls = await urlsFor(document);

      let body = content;
      let truncated = false;
      let note: string | undefined;
      if (args.section) {
        const extracted = extractSection(content, args.section);
        if (extracted === null) {
          throw new ToolError(
            "invalid_input",
            `No section matches '${args.section}'. Available sections: ${tableOfContents(content).join(" | ") || "(no headings)"}.`,
          );
        }
        body = extracted;
      } else if (args.lines) {
        const [from, to] = args.lines.split("-").map(Number);
        body = content
          .split("\n")
          .slice(Math.max(0, from - 1), to)
          .join("\n");
      } else if (Buffer.byteLength(content, "utf8") > TRUNCATE_BYTES) {
        body = Buffer.from(content, "utf8")
          .subarray(0, TRUNCATE_BYTES)
          .toString("utf8");
        truncated = true;
        note =
          "Content truncated at 20 KB. Request a specific section (by heading) or a line range to read the rest.";
      }

      return jsonResult({
        title: revision.title,
        url: absolute(urls.url),
        revision: revision.revision,
        your_role: role,
        ...(await projectFieldsFor(document)),
        provenance: provenanceOf(revision),
        content: body,
        truncated,
        ...(truncated ? { toc: tableOfContents(content), note } : {}),
      });
    }),
  );

  server.registerTool(
    "diff_document",
    {
      title: "Diff document",
      annotations: {
        title: "Diff document",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.diff_document,
      description:
        "Show what changed between two revisions of a document: the passages added, removed, or reworded, with word counts. Defaults to the latest revision compared with the one before it. Use it to summarize your own revision for reviewers, or to see what a person changed since you last wrote.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        from_revision: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "The earlier revision. Defaults to the one just before to_revision.",
          ),
        to_revision: z
          .number()
          .int()
          .min(2)
          .optional()
          .describe("The later revision. Defaults to the current revision."),
      }),
    },
    wrap("diff_document", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      // Both reads go through getDocumentContent, so access and the owner's
      // history limits apply to each side exactly as they do to a read.
      const after = await getDocumentContent(
        auth.userId,
        documentId,
        args.to_revision,
      );
      const to = after.revision.revision;
      const from = args.from_revision ?? to - 1;
      if (from < 1 || from >= to) {
        throw new ToolError(
          "invalid_input",
          to === 1
            ? "This document has only one revision, so there is nothing to compare."
            : `from_revision must be lower than to_revision (${to}).`,
        );
      }
      const before = await getDocumentContent(auth.userId, documentId, from);
      const diff = diffMarkdown(before.content, after.content);
      const urls = await urlsFor(after.document);
      return jsonResult({
        url: absolute(urls.url),
        changes_url: absolute(`${urls.url}/history/${to}/changes?from=${from}`),
        from_revision: from,
        to_revision: to,
        to_author_kind: after.revision.authorKind,
        to_client: after.revision.oauthClientName,
        change_note: after.revision.changeNote,
        to_provenance: provenanceOf(after.revision),
        title_changed: before.revision.title !== after.revision.title,
        passages_changed: diff.blocksChanged,
        words_added: diff.wordsAdded,
        words_removed: diff.wordsRemoved,
        changes: diff.blocks
          .filter((b) => b.kind !== "same")
          .map((b) =>
            b.kind === "changed"
              ? { kind: b.kind, before: b.before, after: b.after }
              : b.kind === "added"
                ? { kind: b.kind, after: b.text }
                : { kind: "removed" as const, before: b.text },
          ),
      });
    }),
  );

  server.registerTool(
    "list_documents",
    {
      title: "List documents",
      annotations: {
        title: "List documents",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.list_documents,
      description:
        "List documents you can access through any membership — owned and shared with you. your_role on each result tells you whether you can write before you try. Never includes content; use get_document.",
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe(
            "Filter to documents whose title contains this text (case-insensitive).",
          ),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe("Filter to public or private documents."),
        role: z
          .enum(["owner", "editor", "commenter", "viewer"])
          .optional()
          .describe("Filter to documents where you have this role."),
        owned_by_me: z.boolean().optional().describe("Only documents you own."),
        project: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Filter to one project (name or id). Names resolve against your own projects.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum results to return (default 20, at most 50)."),
        cursor: z
          .string()
          .optional()
          .describe(
            "The next_cursor from a previous call, to fetch the next page.",
          ),
      }),
    },
    wrap("list_documents", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const projectId = args.project
        ? await resolveProjectId(auth, args.project, { requireOwn: false })
        : undefined;
      const { rows, nextCursor } = await listDocumentsFor(auth.userId, {
        query: args.query,
        visibility: args.visibility,
        role: args.role as Role | undefined,
        ownedByMe: args.owned_by_me,
        projectId,
        limit: args.limit,
        cursor: args.cursor,
      });
      const paths = await directoryPathsFor(
        rows.flatMap(({ document }) =>
          document.directoryId ? [document.directoryId] : [],
        ),
      );
      return jsonResult({
        documents: rows.map(({ document, role, ownerHandle, projectName }) => ({
          id: document.id,
          slug: document.slug,
          title: document.title,
          url: absolute(`/@${ownerHandle}/${document.slug}`),
          revision: document.headRevision,
          your_role: role,
          owner_handle: ownerHandle,
          visibility: document.visibility,
          project: projectName,
          directory_path: document.directoryId
            ? (paths.get(document.directoryId) ?? null)
            : null,
          updated_at: document.updatedAt.toISOString(),
          bytes: document.contentBytes,
        })),
        next_cursor: nextCursor,
      });
    }),
  );

  server.registerTool(
    "delete_document",
    {
      title: "Delete document",
      annotations: {
        title: "Delete document",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.delete_document,
      description:
        "Soft-delete a document you own. It disappears from URLs and listings immediately and is recoverable by support for 30 days. Requires the owner role.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
      }),
    },
    wrap("delete_document", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      await softDeleteDocument(auth.userId, documentId);
      return jsonResult({ deleted: true });
    }),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List comments",
      annotations: {
        title: "List comments",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.list_comments,
      description:
        "List a document's comment threads. Each thread carries its anchor: the quoted passage, its status after subsequent edits (anchored | drifted — the text changed | orphaned — the text was removed), and where it sits in the current revision. Use unresolved_only to get the review work-list; after revising the document to address a comment, call resolve_comment.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        unresolved_only: z
          .boolean()
          .optional()
          .describe("Only open threads: the review work-list."),
      }),
    },
    wrap("list_comments", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const threads = await listComments(auth.userId, documentId, {
        unresolvedOnly: args.unresolved_only,
      });
      return jsonResult({
        comments: threads.map((t) => ({
          comment_id: t.root.id,
          author: t.root.authorHandle ? `@${t.root.authorHandle}` : null,
          author_kind: t.root.authorKind,
          agent_id: t.root.agentId,
          agent_handle: t.root.agentHandle,
          body: t.root.body,
          created_at: t.root.createdAt.toISOString(),
          resolved: t.root.resolvedAt !== null,
          ...(t.root.resolvedAt
            ? {
                resolved_by_kind: t.root.resolvedByKind,
                resolved_by_agent_id: t.root.resolvedByAgentId,
                resolved_by_agent_handle: t.root.resolvedByAgentHandle,
              }
            : {}),
          ...(t.anchor
            ? {
                anchor: {
                  quote: t.anchor.quote,
                  status: t.anchor.status,
                  confidence: t.anchor.confidence,
                  current_offset: t.anchor.currentOffset,
                },
              }
            : {}),
          // Threads are flat: replies are one chronological run under the
          // first comment.
          replies: t.replies.map((r) => ({
            comment_id: r.id,
            author: r.authorHandle ? `@${r.authorHandle}` : null,
            author_kind: r.authorKind,
            agent_id: r.agentId,
            agent_handle: r.agentHandle,
            body: r.body,
            created_at: r.createdAt.toISOString(),
          })),
        })),
      });
    }),
  );

  // A feed rather than a list_comments mode: list_comments answers "what
  // is the state of this document's threads", this answers "what happened
  // since I last looked", across a whole project if asked, with a cursor.
  server.registerTool(
    "get_feedback",
    {
      title: "Get feedback",
      annotations: {
        title: "Get feedback",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.get_feedback,
      description:
        "What reviewers did since you last looked: new comments, replies, and resolved threads, oldest first, for one document or every document in a project. Pass the next_since from your previous call as since to get only newer events; poll with it instead of re-reading every thread. Use reply_to_comment and resolve_comment with thread_id to respond.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID.describe(
          "One document's id. Pass this, slug, or project.",
        ),
        slug: DOCUMENT_SLUG,
        project: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Every document in this project (name of your own, or id of any you can access), instead of one document.",
          ),
        since: z.iso
          .datetime({ offset: true })
          .optional()
          .describe(
            "Only events after this moment: an ISO 8601 timestamp, normally next_since from your previous call. Omit to start from the beginning.",
          ),
        unresolved_only: z
          .boolean()
          .optional()
          .describe(
            "Only comments and replies in threads that are still open; resolutions are left out.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Maximum events to return (default 50, at most 200)."),
      }),
    },
    wrap("get_feedback", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const byDocument =
        args.document_id !== undefined || args.slug !== undefined;
      if (byDocument === (args.project !== undefined)) {
        throw new ToolError(
          "invalid_input",
          "Pass exactly one target: document_id or slug for one document, or project for every document in it.",
        );
      }
      const scope = byDocument
        ? { documentId: await resolveDocId(auth, args.document_id, args.slug) }
        : {
            projectId: await resolveProjectId(auth, args.project, {
              requireOwn: false,
            }),
          };
      const { events, hasMore } = await listFeedback(auth.userId, scope, {
        since: args.since,
        unresolvedOnly: args.unresolved_only,
        limit: args.limit ?? 50,
      });
      return jsonResult({
        events: events.map((e) => ({
          type: e.type,
          at: e.at,
          comment_id: e.commentId,
          thread_id: e.threadId,
          document_id: e.documentId,
          document_title: e.documentTitle,
          url: absolute(`/@${e.ownerHandle}/${e.documentSlug}`),
          author: e.actorHandle ? `@${e.actorHandle}` : null,
          author_kind: e.actorKind,
          agent_id: e.actorAgentId,
          agent_handle: e.actorAgentHandle,
          body: e.body,
          quote: e.quote,
          anchor_status: e.anchorStatus,
        })),
        // The cursor only moves forward: with nothing new, hand back the
        // one given so the next poll asks the same question.
        next_since: events.at(-1)?.at ?? args.since ?? null,
        has_more: hasMore,
      });
    }),
  );

  server.registerTool(
    "comment_on_passage",
    {
      title: "Comment on a passage",
      annotations: {
        title: "Comment on a passage",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.comment_on_passage,
      description:
        "Start a new comment thread on a specific passage of a document, or on the document as a whole when you omit quote. Pass quote as text copied verbatim from the current revision (get_document) — it is anchored the way a reader's text selection is, so it shows as a highlight in the margin and follows the text across revisions. Quote enough to be unambiguous: if the passage occurs more than once the occurrence nearest position_hint wins (the first, without it). Needs the commenter role or above. To answer an existing thread use reply_to_comment instead.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        body: z
          .string()
          .min(1)
          .max(10_000)
          .describe("The comment text, in plain text or Markdown."),
        quote: z
          .string()
          .min(1)
          .max(2_000)
          .optional()
          .describe(
            "The passage to comment on, copied verbatim from the current revision. Omit for a document-level comment.",
          ),
        position_hint: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(
            "Where the passage sits in the document as a fraction (0 = start, 1 = end). Only needed to pick between repeated occurrences of the quote.",
          ),
        ...AGENT_IDENTITY_INPUT,
      }),
    },
    wrap("comment_on_passage", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const comment = await createComment({
        author: {
          userId: auth.userId,
          kind: "agent",
          oauthClientName: auth.oauthClientName,
          ...identityOf(args),
        },
        documentId,
        body: args.body,
        quote: args.quote,
        positionHint: args.position_hint,
      });
      return jsonResult({
        comment_id: comment.id,
        ...(comment.anchor
          ? {
              anchor: {
                quote: comment.anchor.quote,
                status: comment.anchor.status,
                confidence: comment.anchor.confidence,
                current_offset: comment.anchor.currentOffset,
              },
            }
          : {}),
      });
    }),
  );

  server.registerTool(
    "reply_to_comment",
    {
      title: "Reply to comment",
      annotations: {
        title: "Reply to comment",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.reply_to_comment,
      description:
        "Reply to a comment thread — pass any comment_id in it; the reply lands at the end of the thread's single flat run of follow-ups. Use this to answer a reviewer's question or explain how you addressed their feedback — then resolve_comment once the underlying issue is fixed in the document.",
      inputSchema: z.object({
        comment_id: z
          .string()
          .uuid()
          .describe("Any comment id in the thread (from list_comments)."),
        body: z
          .string()
          .min(1)
          .max(10_000)
          .describe("The reply text, in plain text or Markdown."),
        ...AGENT_IDENTITY_INPUT,
      }),
    },
    wrap("reply_to_comment", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const reply = await replyToComment({
        author: {
          userId: auth.userId,
          kind: "agent",
          oauthClientName: auth.oauthClientName,
          ...identityOf(args),
        },
        commentId: args.comment_id,
        body: args.body,
      });
      return jsonResult({ comment_id: reply.id, replied: true });
    }),
  );

  server.registerTool(
    "resolve_comment",
    {
      title: "Resolve comment",
      annotations: {
        title: "Resolve comment",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.resolve_comment,
      description:
        "Mark a comment thread resolved. Do this after the document has actually been revised to address the feedback (or after replying with why no change is needed) — resolving without acting on the comment defeats the review loop.",
      inputSchema: z.object({
        comment_id: z
          .string()
          .uuid()
          .describe(
            "Any comment id in the thread to resolve (from list_comments).",
          ),
        ...AGENT_IDENTITY_INPUT,
      }),
    },
    wrap("resolve_comment", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const resolved = await resolveComment({
        userId: auth.userId,
        kind: "agent",
        ...identityOf(args),
        commentId: args.comment_id,
      });
      return jsonResult({ comment_id: resolved.id, resolved: true });
    }),
  );

  // Approvals are opt-in per document: nothing here applies to a document
  // until an owner or editor calls request_review on it.
  server.registerTool(
    "request_review",
    {
      title: "Request review",
      annotations: {
        title: "Request review",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.request_review,
      description:
        "Ask the document's reviewers to approve its current revision. The first call turns approvals on for this document (owners and editors, on a plan with approvals); later calls start a new review cycle. Once on, every new revision puts the document back in review. Most documents never need this — only call it when the user wants a sign-off.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        ...AGENT_IDENTITY_INPUT,
      }),
    },
    wrap("request_review", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const doc = await requestReview({
        requester: {
          userId: auth.userId,
          kind: "agent",
          ...identityOf(args),
        },
        documentId,
      });
      const urls = await urlsFor(doc);
      return jsonResult({
        url: absolute(urls.url),
        state: doc.reviewState,
        revision: doc.reviewRevision,
      });
    }),
  );

  server.registerTool(
    "get_review_state",
    {
      title: "Get review state",
      annotations: {
        title: "Get review state",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.get_review_state,
      description:
        "Read a document's approval state (draft, in_review, approved, changes_requested), the revision it applies to, and recent review decisions with their notes. On a document without approvals it returns enabled: false rather than an error. Members only.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
      }),
    },
    wrap("get_review_state", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const review = await getReviewState(auth.userId, documentId);
      const decisions = review.decisions.map((d) => ({
        reviewer: d.reviewer ? `@${d.reviewer}` : null,
        reviewer_kind: d.reviewerKind,
        agent_id: d.agentId,
        agent_handle: d.agentHandle,
        decision: d.decision,
        note: d.note,
        revision: d.revision,
        at: d.at.toISOString(),
      }));
      return jsonResult(
        review.enabled
          ? {
              enabled: true,
              state: review.state,
              revision: review.revision,
              head_revision: review.headRevision,
              decisions,
            }
          : {
              enabled: false,
              state: null,
              revision: null,
              head_revision: review.headRevision,
              decisions,
              note: "Approvals are not enabled on this document. An owner or editor can turn them on with request_review.",
            },
      );
    }),
  );

  const decisionTool = (
    name: "approve" | "request_changes",
    decision: ReviewDecision,
    meta: {
      title: string;
      description: string;
      note: z.ZodString | z.ZodOptional<z.ZodString>;
    },
  ) =>
    server.registerTool(
      name,
      {
        title: meta.title,
        annotations: {
          title: meta.title,
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        outputSchema: OUTPUT_SCHEMAS[name],
        description: meta.description,
        inputSchema: z.object({
          document_id: DOCUMENT_ID,
          slug: DOCUMENT_SLUG,
          note: meta.note,
          ...AGENT_IDENTITY_INPUT,
          revision: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
              "The revision you reviewed. If the document has a newer one, the call fails instead of recording a decision on text you didn't see.",
            ),
        }),
      },
      wrap(
        name,
        async (
          args: {
            document_id?: string;
            slug?: string;
            note?: string;
            revision?: number;
            agent_id?: string;
            agent_handle?: string;
          },
          ctx,
        ) => {
          const auth = authFrom(ctx);
          requireScope(auth, "docs:write");
          const documentId = await resolveDocId(
            auth,
            args.document_id,
            args.slug,
          );
          const result = await recordReviewDecision({
            reviewer: {
              userId: auth.userId,
              kind: "agent",
              ...identityOf(args),
            },
            documentId,
            decision,
            note: args.note,
            revision: args.revision,
          });
          const doc = await db.query.documents.findFirst({
            where: eq(documents.id, documentId),
          });
          const urls = doc ? await urlsFor(doc) : { url: "" };
          return jsonResult({
            url: absolute(urls.url),
            state: result.state,
            revision: result.revision,
          });
        },
      ),
    );

  decisionTool("approve", "approved", {
    title: "Approve",
    description:
      "Approve the current revision of a document that is in review. Only for documents with approvals turned on (see get_review_state), and only when the person you act for has actually reviewed it — an approval is a sign-off. Owners, editors and commenters can approve.",
    note: z
      .string()
      .max(2000)
      .optional()
      .describe("An optional note kept with the approval."),
  });

  decisionTool("request_changes", "changes_requested", {
    title: "Request changes",
    description:
      "Send the current revision of a document in review back with changes requested. The note says what must change; use comments for passage-level feedback. Owners, editors and commenters can request changes.",
    note: z
      .string()
      .min(1)
      .max(2000)
      .describe("What needs to change before it can be approved."),
  });

  server.registerTool(
    "list_collaborators",
    {
      title: "List collaborators",
      annotations: {
        title: "List collaborators",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.list_collaborators,
      description:
        "List a document's members and their roles (owner, editor, commenter, viewer).",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
      }),
    },
    wrap("list_collaborators", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      await assertCan(auth.userId, documentId, "read");
      const members = await db
        .select({ handle: users.handle, role: documentMembers.role })
        .from(documentMembers)
        .innerJoin(users, eq(documentMembers.userId, users.id))
        .where(eq(documentMembers.documentId, documentId));
      return jsonResult({ members });
    }),
  );

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      annotations: {
        title: "List projects",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.list_projects,
      description:
        "List the projects you can access — your own (Default first) and projects shared with you. Every document lives in exactly one project; use get_project for a project's directory tree and contents.",
      inputSchema: z.object({}),
    },
    wrap("list_projects", async (_args: Record<string, never>, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      // A user's Default project exists from signup; ensure it here too so
      // the listing is never empty for accounts that predate projects.
      await getOrCreateDefaultProject(auth.userId);
      const listings = await listProjectsFor(auth.userId);
      return jsonResult({
        projects: listings.map((l) => ({
          id: l.project.id,
          name: l.project.name,
          is_default: l.project.isDefault,
          your_role: l.role,
          owner_handle: l.ownerHandle,
          doc_count: l.docCount,
        })),
      });
    }),
  );

  server.registerTool(
    "get_project",
    {
      title: "Get project",
      annotations: {
        title: "Get project",
        readOnlyHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.get_project,
      description:
        "Read a project's directory tree and the documents in it (paths, no content). Pass a project name (your own) or id (any project you can access).",
      inputSchema: z.object({
        project: z
          .string()
          .min(1)
          .max(200)
          .describe(
            "Project name (one of your own) or id (any project you can access).",
          ),
      }),
    },
    wrap("get_project", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:read");
      const projectId = await resolveProjectId(auth, args.project, {
        requireOwn: false,
      });
      const tree = await getProjectTree(auth.userId, projectId);
      const docOut = (d: ProjectDocument) => ({
        id: d.id,
        slug: d.slug,
        title: d.title,
        url: absolute(`/@${tree.ownerHandle}/${d.slug}`),
        visibility: d.visibility,
        revision: d.headRevision,
        updated_at: d.updatedAt.toISOString(),
      });
      const nodeOut = (
        node: DirectoryNode,
        prefix: string,
      ): Record<string, unknown> => {
        const path = prefix
          ? `${prefix}/${node.directory.name}`
          : node.directory.name;
        return {
          id: node.directory.id,
          name: node.directory.name,
          path,
          documents: node.documents.map(docOut),
          directories: node.children.map((c) => nodeOut(c, path)),
        };
      };
      return jsonResult({
        id: tree.project.id,
        name: tree.project.name,
        is_default: tree.project.isDefault,
        your_role: tree.role,
        owner_handle: tree.ownerHandle,
        root_documents: tree.rootDocuments.map(docOut),
        directories: tree.rootDirectories.map((n) => nodeOut(n, "")),
      });
    }),
  );

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      annotations: {
        title: "Create project",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.create_project,
      description:
        "Create a new project of your own. Projects organize documents and are a sharing surface: members added to a project get their role on every document in it.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(100)
          .describe("The new project's name, unique among your projects."),
      }),
    },
    wrap("create_project", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const project = await createProject(auth.userId, args.name);
      return jsonResult({
        id: project.id,
        name: project.name,
        is_default: project.isDefault,
      });
    }),
  );

  server.registerTool(
    "create_directory",
    {
      title: "Create directory",
      annotations: {
        title: "Create directory",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.create_directory,
      description:
        "Create a directory (and any missing parent directories) inside a project. Directories nest at most 5 levels deep; names are unique among siblings, case-insensitively.",
      inputSchema: z.object({
        project: z
          .string()
          .min(1)
          .max(200)
          .describe("Project name (your own) or id (any you can write to)."),
        path: z
          .string()
          .min(1)
          .max(600)
          .describe("Directory path to create, e.g. 'research/notes'."),
      }),
    },
    wrap("create_directory", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const projectId = await resolveProjectId(auth, args.project, {
        requireOwn: false,
      });
      const directory = await resolveDirectoryPath(
        auth.userId,
        projectId,
        args.path,
        { create: true },
      );
      if (!directory) {
        throw new ToolError(
          "invalid_input",
          "The path resolved to the project root; pass at least one directory name.",
        );
      }
      const paths = await directoryPathsFor([directory.id]);
      return jsonResult({
        directory_id: directory.id,
        path: paths.get(directory.id) ?? directory.name,
      });
    }),
  );

  server.registerTool(
    "move_document",
    {
      title: "Move document",
      annotations: {
        title: "Move document",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: OUTPUT_SCHEMAS.move_document,
      description:
        "Move a document to another project and/or directory you can write to. Purely organizational: URLs, revisions, and sharing are untouched (though project membership of the destination then applies). Documents can only live in projects owned by the document's owner.",
      inputSchema: z.object({
        document_id: DOCUMENT_ID,
        slug: DOCUMENT_SLUG,
        project: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Destination project (name or id). Defaults to your Default project.",
          ),
        directory_path: z
          .string()
          .min(1)
          .max(600)
          .optional()
          .describe(
            "Destination directory path; missing directories are created. Omit for the project root.",
          ),
      }),
    },
    wrap("move_document", async (args, ctx) => {
      const auth = authFrom(ctx);
      requireScope(auth, "docs:write");
      const documentId = await resolveDocId(auth, args.document_id, args.slug);
      const projectId = await resolveProjectId(auth, args.project, {
        requireOwn: false,
      });
      const directory = args.directory_path
        ? await resolveDirectoryPath(
            auth.userId,
            projectId,
            args.directory_path,
            { create: true },
          )
        : null;
      const { document } = await moveDocument(
        auth.userId,
        documentId,
        projectId,
        directory?.id ?? null,
      );
      return jsonResult({
        document_id: document.id,
        moved: true,
        ...(await projectFieldsFor(document)),
      });
    }),
  );
}
