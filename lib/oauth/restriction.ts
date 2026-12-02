import { AsyncLocalStorage } from "node:async_hooks";
import { type SQL, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { ToolError } from "@/lib/mcp/errors";

// A token (OAuth connection or personal) may be limited to some projects,
// each optionally narrowed to one directory subtree. Null/absent restriction
// = the whole account. The restriction only ever narrows what the user's own
// roles allow: assertCan and assertCanProject (lib/mcp/authz.ts) intersect
// the two, so every MCP tool and lib function inherits it.

export type TokenRestriction = {
  projects: { projectId: string; directoryPath: string | null }[];
};

// Set for the duration of one MCP tool call (see wrap() in lib/mcp/tools.ts).
// Web requests never set it, so signed-in pages are unaffected.
const store = new AsyncLocalStorage<TokenRestriction | null>();

export function runWithRestriction<T>(
  restriction: TokenRestriction | null,
  fn: () => Promise<T>,
): Promise<T> {
  return store.run(restriction, fn);
}

export function currentRestriction(): TokenRestriction | null {
  return store.getStore() ?? null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Defensive parse of a jsonb value or request-supplied shape; anything
// malformed yields null (callers treat a malformed stored restriction as
// "deny everything", see parseStoredRestriction).
export function parseRestriction(value: unknown): TokenRestriction | null {
  if (!value || typeof value !== "object") return null;
  const raw = (value as { projects?: unknown }).projects;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const projects: TokenRestriction["projects"] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const { projectId, directoryPath } = entry as {
      projectId?: unknown;
      directoryPath?: unknown;
    };
    if (typeof projectId !== "string" || !UUID_RE.test(projectId)) return null;
    let path: string | null = null;
    if (typeof directoryPath === "string") {
      const clean = normalizePath(directoryPath);
      path = clean === "" ? null : clean;
    }
    projects.push({ projectId, directoryPath: path });
  }
  return { projects };
}

// A stored non-null restriction that fails to parse must not widen to the
// whole account: it becomes a restriction that matches nothing.
export function parseStoredRestriction(
  stored: unknown,
): TokenRestriction | null {
  if (stored === null || stored === undefined) return null;
  return parseRestriction(stored) ?? { projects: [] };
}

export function normalizePath(path: string): string {
  return path
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
}

// Directory names are case-insensitive (citext), so prefixes are too.
export function pathWithin(path: string, prefix: string): boolean {
  const p = path.toLowerCase();
  const pre = prefix.toLowerCase();
  return p === pre || p.startsWith(`${pre}/`);
}

const OUT_OF_SCOPE =
  "Document not found. It may have been deleted, or the id may be wrong. Call list_documents to see the documents you can access.";

async function directoryPath(directoryId: string): Promise<string | null> {
  const result = await db.execute(sql`
    with recursive ancestry as (
      select id, parent_id, name::text as name, depth
      from directories where id = ${directoryId}::uuid
      union all
      select d.id, d.parent_id, d.name::text, d.depth
      from directories d join ancestry a on d.id = a.parent_id
    )
    select string_agg(name, '/' order by depth) as path from ancestry
  `);
  const row = result.rows[0] as { path: string | null } | undefined;
  return row?.path ?? null;
}

// Is a location (project + optional directory) inside the restriction?
export async function locationInScope(
  restriction: TokenRestriction,
  projectId: string,
  directoryId: string | null,
): Promise<boolean> {
  const entries = restriction.projects.filter((e) => e.projectId === projectId);
  if (entries.length === 0) return false;
  if (entries.some((e) => e.directoryPath === null)) return true;
  if (!directoryId) return false;
  const path = await directoryPath(directoryId);
  if (!path) return false;
  return entries.some(
    (e) => e.directoryPath && pathWithin(path, e.directoryPath),
  );
}

// Used by assertCan: a document outside the scope is indistinguishable from
// a missing one.
export async function assertDocumentInScope(
  restriction: TokenRestriction,
  doc: { projectId: string; directoryId: string | null },
): Promise<void> {
  if (!(await locationInScope(restriction, doc.projectId, doc.directoryId))) {
    throw new ToolError("not_found", OUT_OF_SCOPE);
  }
}

// For writes that pick a location (create, move, directory operations).
// No-op for unrestricted calls.
export async function assertTargetInScope(
  projectId: string,
  directoryId: string | null,
): Promise<void> {
  const restriction = currentRestriction();
  if (!restriction) return;
  if (!(await locationInScope(restriction, projectId, directoryId))) {
    throw new ToolError(
      "forbidden",
      "This connection is restricted to specific projects or directories and that location is outside them. Choose a location inside the allowed scope.",
    );
  }
}

// For operations that have no place inside a scope (creating projects).
export function assertUnrestricted(what: string): void {
  if (currentRestriction()) {
    throw new ToolError(
      "forbidden",
      `This connection is restricted to specific projects or directories and cannot ${what}. Use an unrestricted connection or ask the account owner.`,
    );
  }
}

// SQL condition over `documents` for list queries. Undefined = no filter.
export async function documentScopeCondition(): Promise<SQL | undefined> {
  const restriction = currentRestriction();
  if (!restriction) return undefined;
  const parts: SQL[] = [];
  for (const entry of restriction.projects) {
    if (entry.directoryPath === null) {
      parts.push(sql`${documents.projectId} = ${entry.projectId}::uuid`);
      continue;
    }
    const ids = await directoryIdsUnder(entry.projectId, entry.directoryPath);
    if (ids.length === 0) continue;
    const list = sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    parts.push(
      sql`(${documents.projectId} = ${entry.projectId}::uuid and ${documents.directoryId} in (${list}))`,
    );
  }
  if (parts.length === 0) return sql`false`;
  return sql`(${sql.join(parts, sql` or `)})`;
}

// The directory at `path` in a project and every directory beneath it.
export async function directoryIdsUnder(
  projectId: string,
  path: string,
): Promise<string[]> {
  const segments = normalizePath(path).split("/").filter(Boolean);
  if (segments.length === 0) return [];
  let parentId: string | null = null;
  for (const segment of segments) {
    const result = await db.execute(sql`
      select id from directories
      where project_id = ${projectId}::uuid
        and name = ${segment}
        and ${parentId === null ? sql`parent_id is null` : sql`parent_id = ${parentId}::uuid`}
    `);
    const row = result.rows[0] as { id: string } | undefined;
    if (!row) return [];
    parentId = row.id;
  }
  const result = await db.execute(sql`
    with recursive sub as (
      select id from directories where id = ${parentId}::uuid
      union all
      select d.id from directories d join sub s on d.parent_id = s.id
    )
    select id from sub
  `);
  return (result.rows as { id: string }[]).map((r) => r.id);
}

// For tree views: the directory ids visible to the current restriction in a
// project, or null when the whole project is visible (no restriction, or a
// whole-project entry).
export async function scopedDirectoryIds(
  projectId: string,
): Promise<Set<string> | null> {
  const restriction = currentRestriction();
  if (!restriction) return null;
  const entries = restriction.projects.filter((e) => e.projectId === projectId);
  if (entries.some((e) => e.directoryPath === null)) return null;
  const ids = new Set<string>();
  for (const entry of entries) {
    if (!entry.directoryPath) continue;
    for (const id of await directoryIdsUnder(projectId, entry.directoryPath)) {
      ids.add(id);
    }
  }
  return ids;
}
