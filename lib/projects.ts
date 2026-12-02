import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import { trackServer } from "@/lib/analytics";
import { db } from "@/lib/db/client";
import {
  directories,
  documents,
  projectMembers,
  projects,
  users,
} from "@/lib/db/schema";
import { getEntitlements, UPGRADE_URL } from "@/lib/entitlements";
import { assertCan, assertCanProject, type Role } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import {
  assertTargetInScope,
  assertUnrestricted,
  currentRestriction,
  scopedDirectoryIds,
} from "@/lib/oauth/restriction";
import { paywall } from "@/lib/paywall";

export const MAX_DIRECTORY_DEPTH = 5;
export const DEFAULT_PROJECT_NAME = "Default";

// The owner role comes from projects.owner_id; only these are assignable.
export type ProjectMemberRole = "editor" | "commenter" | "viewer";

export type Project = typeof projects.$inferSelect;
export type Directory = typeof directories.$inferSelect;

// Constraint violations surface as DrizzleQueryError wrapping the Postgres
// error, so the constraint name lives down the cause chain, not in the top
// message.
export function violates(err: unknown, constraint: string): boolean {
  let cur: unknown = err;
  while (cur instanceof Error) {
    if (cur.message.includes(constraint)) return true;
    cur = cur.cause;
  }
  return false;
}

// Slashes are the path separator in directory_path strings (MCP surface), so
// neither projects nor directories may use them in names.
function validateName(name: string, kind: "project" | "directory"): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 100) {
    throw new ToolError(
      "invalid_input",
      `A ${kind} name must be 1–100 characters.`,
    );
  }
  if (trimmed.includes("/")) {
    throw new ToolError(
      "invalid_input",
      `A ${kind} name cannot contain '/'. Nest directories instead of encoding paths in names.`,
    );
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

// Every code path that needs a user's Default project goes through here.
// The webhook/ensureLocalUser call it on user creation; createDocument calls
// it as belt-and-suspenders — no user can ever lack a Default.
export async function getOrCreateDefaultProject(
  ownerId: string,
): Promise<Project> {
  const find = () =>
    db.query.projects.findFirst({
      where: and(
        eq(projects.ownerId, ownerId),
        eq(projects.isDefault, true),
        isNull(projects.deletedAt),
      ),
    });
  const existing = await find();
  if (existing) return existing;
  // projects_one_default_per_owner arbitrates the race: the loser's insert
  // conflicts and returns nothing, then reads the winner's row.
  const [created] = await db
    .insert(projects)
    .values({ ownerId, name: DEFAULT_PROJECT_NAME, isDefault: true })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const won = await find();
  if (!won) {
    throw new Error(`default project missing for user ${ownerId} after upsert`);
  }
  return won;
}

export async function createProject(
  ownerId: string,
  name: string,
): Promise<Project> {
  assertUnrestricted("create projects");
  const trimmed = validateName(name, "project");
  const limit = (await getEntitlements(ownerId)).maxProjects;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projects)
    .where(and(eq(projects.ownerId, ownerId), isNull(projects.deletedAt)));
  if (limit !== null && (row?.count ?? 0) >= limit) {
    throw await paywall(
      ownerId,
      "projects",
      new ToolError(
        "quota_exceeded",
        `You have ${limit} ${limit === 1 ? "project" : "projects"}, the limit on your plan. Delete an unused project, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
  try {
    const [created] = await db
      .insert(projects)
      .values({ ownerId, name: trimmed })
      .returning();
    trackServer("project_created");
    return created;
  } catch (err) {
    if (violates(err, "projects_owner_name_unique")) {
      throw new ToolError(
        "invalid_input",
        `You already have a project named '${trimmed}'. Project names are unique per user (case-insensitive).`,
      );
    }
    throw err;
  }
}

export async function renameProject(
  userId: string,
  projectId: string,
  name: string,
): Promise<Project> {
  const trimmed = validateName(name, "project");
  await assertCanProject(userId, projectId, "manage");
  try {
    const [updated] = await db
      .update(projects)
      .set({ name: trimmed, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning();
    return updated;
  } catch (err) {
    if (violates(err, "projects_owner_name_unique")) {
      throw new ToolError(
        "invalid_input",
        `You already have a project named '${trimmed}'.`,
      );
    }
    throw err;
  }
}

// v1 delete semantics: hard "must be empty" — no cascades, no auto-move. The
// Default project is never deletable. Soft-deleted documents keep their
// project_id, so a project with only soft-deleted docs can be deleted (its
// tombstoned docs then point at a tombstoned project, which support handles
// on restore by moving the doc to Default).
export async function deleteProject(userId: string, projectId: string) {
  const { project } = await assertCanProject(userId, projectId, "delete");
  if (project.isDefault) {
    throw new ToolError(
      "invalid_input",
      "The Default project cannot be deleted. Rename it if you want a different label.",
    );
  }
  const result = await db.execute(sql`
    select
      (select count(*)::int from documents
        where project_id = ${projectId} and deleted_at is null) as live_docs,
      (select count(*)::int from directories
        where project_id = ${projectId}) as dirs
  `);
  const row = result.rows[0] as { live_docs: number; dirs: number } | undefined;
  if ((row?.live_docs ?? 0) > 0 || (row?.dirs ?? 0) > 0) {
    throw new ToolError(
      "invalid_input",
      "This project is not empty. Move or delete its documents and directories first, then delete the project.",
    );
  }
  await db
    .update(projects)
    .set({ deletedAt: new Date() })
    .where(eq(projects.id, projectId));
  return { deleted: true as const };
}

export type ProjectListing = {
  project: Project;
  role: Role;
  ownerHandle: string;
  docCount: number;
  // Most recent write to any live document in the project; null when empty.
  lastActivityAt: Date | null;
};

// Everything the user can see: projects they own plus projects shared with
// them, Default first, then by name.
export async function listProjectsFor(
  userId: string,
): Promise<ProjectListing[]> {
  const owned = await db
    .select({ project: projects, ownerHandle: users.handle })
    .from(projects)
    .innerJoin(users, eq(projects.ownerId, users.id))
    .where(and(eq(projects.ownerId, userId), isNull(projects.deletedAt)))
    .orderBy(desc(projects.isDefault), asc(projects.name));
  const member = await db
    .select({
      project: projects,
      role: projectMembers.role,
      ownerHandle: users.handle,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projectMembers.projectId, projects.id))
    .innerJoin(users, eq(projects.ownerId, users.id))
    .where(and(eq(projectMembers.userId, userId), isNull(projects.deletedAt)))
    .orderBy(asc(projects.name));

  const listings: ProjectListing[] = [
    ...owned.map((r) => ({
      project: r.project,
      role: "owner" as Role,
      ownerHandle: r.ownerHandle,
      docCount: 0,
      lastActivityAt: null as Date | null,
    })),
    ...member.map((r) => ({
      project: r.project,
      role: r.role as Role,
      ownerHandle: r.ownerHandle,
      docCount: 0,
      lastActivityAt: null as Date | null,
    })),
  ];
  const restriction = currentRestriction();
  if (restriction) {
    const allowed = new Set(restriction.projects.map((e) => e.projectId));
    for (let i = listings.length - 1; i >= 0; i--) {
      if (!allowed.has(listings[i].project.id)) listings.splice(i, 1);
    }
  }
  const ids = listings.map((l) => l.project.id);
  if (ids.length) {
    const counts = await db
      .select({
        projectId: documents.projectId,
        count: sql<number>`count(*)::int`,
        lastActivityAt: sql<string | null>`max(${documents.updatedAt})`,
      })
      .from(documents)
      .where(
        and(inArray(documents.projectId, ids), isNull(documents.deletedAt)),
      )
      .groupBy(documents.projectId);
    for (const listing of listings) {
      const row = counts.find((c) => c.projectId === listing.project.id);
      listing.docCount = row?.count ?? 0;
      listing.lastActivityAt = row?.lastActivityAt
        ? new Date(row.lastActivityAt)
        : null;
    }
  }
  return listings;
}

// ---------------------------------------------------------------------------
// Directories
// ---------------------------------------------------------------------------

async function loadDirectory(directoryId: string): Promise<Directory> {
  const dir = await db.query.directories.findFirst({
    where: eq(directories.id, directoryId),
  });
  if (!dir) {
    throw new ToolError(
      "not_found",
      "Directory not found. Call get_project to see the project's directory tree.",
    );
  }
  return dir;
}

async function assertUnderDirectoryLimit(projectId: string, ownerId: string) {
  const limit = (await getEntitlements(ownerId)).maxDirectoriesPerProject;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(directories)
    .where(eq(directories.projectId, projectId));
  if (limit !== null && (row?.count ?? 0) >= limit) {
    throw new ToolError(
      "quota_exceeded",
      `This project already has ${limit} directories, the limit. Delete unused directories first.`,
    );
  }
}

function siblingCollision(err: unknown): boolean {
  return violates(err, "directories_sibling_name_unique");
}

export async function createDirectory(
  userId: string,
  projectId: string,
  parentId: string | null,
  name: string,
): Promise<Directory> {
  const trimmed = validateName(name, "directory");
  const { project } = await assertCanProject(userId, projectId, "write");
  await assertTargetInScope(projectId, parentId);
  await assertUnderDirectoryLimit(projectId, project.ownerId);

  let depth = 1;
  if (parentId) {
    const parent = await loadDirectory(parentId);
    if (parent.projectId !== projectId) {
      throw new ToolError(
        "invalid_input",
        "The parent directory belongs to a different project.",
      );
    }
    depth = parent.depth + 1;
    if (depth > MAX_DIRECTORY_DEPTH) {
      throw new ToolError(
        "invalid_input",
        `Directories nest at most ${MAX_DIRECTORY_DEPTH} levels deep. Create this directory higher in the tree.`,
      );
    }
  }
  try {
    const [created] = await db
      .insert(directories)
      .values({ projectId, parentId, name: trimmed, depth })
      .returning();
    return created;
  } catch (err) {
    if (siblingCollision(err)) {
      throw new ToolError(
        "invalid_input",
        `A directory named '${trimmed}' already exists here (names are case-insensitive).`,
      );
    }
    throw err;
  }
}

export async function renameDirectory(
  userId: string,
  directoryId: string,
  name: string,
): Promise<Directory> {
  const trimmed = validateName(name, "directory");
  const dir = await loadDirectory(directoryId);
  await assertCanProject(userId, dir.projectId, "write");
  await assertTargetInScope(dir.projectId, dir.id);
  try {
    const [updated] = await db
      .update(directories)
      .set({ name: trimmed, updatedAt: new Date() })
      .where(eq(directories.id, directoryId))
      .returning();
    return updated;
  } catch (err) {
    if (siblingCollision(err)) {
      throw new ToolError(
        "invalid_input",
        `A directory named '${trimmed}' already exists here (names are case-insensitive).`,
      );
    }
    throw err;
  }
}

// Empty-only delete. The RESTRICT foreign keys (documents.directory_id and
// directories.parent_id) are the arbiter under concurrency: anything moved in
// after our check makes the delete fail, never orphan.
export async function deleteDirectory(userId: string, directoryId: string) {
  const dir = await loadDirectory(directoryId);
  await assertCanProject(userId, dir.projectId, "write");
  await assertTargetInScope(dir.projectId, dir.id);
  const result = await db.execute(sql`
    select
      (select count(*)::int from directories
        where parent_id = ${directoryId}) as children,
      (select count(*)::int from documents
        where directory_id = ${directoryId} and deleted_at is null) as live_docs
  `);
  const row = result.rows[0] as
    | { children: number; live_docs: number }
    | undefined;
  if ((row?.children ?? 0) > 0 || (row?.live_docs ?? 0) > 0) {
    throw new ToolError(
      "invalid_input",
      "This directory is not empty. Move or delete its contents first.",
    );
  }
  try {
    // Soft-deleted documents may still reference the directory; re-point them
    // at the project root in the same atomic batch so the FK allows the delete.
    await db.batch([
      db
        .update(documents)
        .set({ directoryId: null })
        .where(
          and(
            eq(documents.directoryId, directoryId),
            isNotNull(documents.deletedAt),
          ),
        ),
      db.delete(directories).where(eq(directories.id, directoryId)),
    ]);
  } catch (err) {
    if (
      violates(err, "documents_directory_project_fk") ||
      violates(err, "directories_parent_id_directories_id_fk")
    ) {
      throw new ToolError(
        "invalid_input",
        "This directory is not empty. Move or delete its contents first.",
      );
    }
    throw err;
  }
  return { deleted: true as const };
}

type SubtreeInfo = { ids: string[]; height: number };

// All directory ids in the subtree rooted at directoryId, plus its height
// (1 = just the root).
async function subtreeOf(directoryId: string): Promise<SubtreeInfo> {
  const result = await db.execute(sql`
    with recursive subtree as (
      select id, 1 as rel_depth from directories where id = ${directoryId}
      union all
      select d.id, s.rel_depth + 1
      from directories d join subtree s on d.parent_id = s.id
    )
    select array_agg(id) as ids, max(rel_depth)::int as height from subtree
  `);
  const row = result.rows[0] as
    | { ids: string[] | null; height: number | null }
    | undefined;
  return { ids: row?.ids ?? [directoryId], height: row?.height ?? 1 };
}

export async function moveDirectory(
  userId: string,
  directoryId: string,
  newParentId: string | null,
): Promise<Directory> {
  const dir = await loadDirectory(directoryId);
  await assertCanProject(userId, dir.projectId, "write");
  await assertTargetInScope(dir.projectId, dir.id);

  let newDepth = 1;
  if (newParentId) {
    if (newParentId === directoryId) {
      throw new ToolError(
        "invalid_input",
        "A directory cannot be moved into itself.",
      );
    }
    const parent = await loadDirectory(newParentId);
    if (parent.projectId !== dir.projectId) {
      throw new ToolError(
        "invalid_input",
        "Directories cannot move between projects. Move the documents instead.",
      );
    }
    newDepth = parent.depth + 1;
  }
  await assertTargetInScope(dir.projectId, newParentId);

  const subtree = await subtreeOf(directoryId);
  if (newParentId && subtree.ids.includes(newParentId)) {
    throw new ToolError(
      "invalid_input",
      "A directory cannot be moved into its own subtree.",
    );
  }
  if (newDepth - 1 + subtree.height > MAX_DIRECTORY_DEPTH) {
    throw new ToolError(
      "invalid_input",
      `This move would nest directories deeper than ${MAX_DIRECTORY_DEPTH} levels. Move it higher in the tree, or flatten its contents first.`,
    );
  }

  // One atomic statement: re-parent the root and rewrite every subtree depth.
  // The depth CHECK constraint is the backstop for anything racing this.
  try {
    await db.execute(sql`
      with recursive subtree as (
        select id, ${newDepth}::int as new_depth
        from directories where id = ${directoryId}
        union all
        select d.id, s.new_depth + 1
        from directories d join subtree s on d.parent_id = s.id
      )
      update directories set
        parent_id = case when directories.id = ${directoryId}
          then ${newParentId}::uuid else directories.parent_id end,
        depth = subtree.new_depth,
        updated_at = now()
      from subtree where directories.id = subtree.id
    `);
  } catch (err) {
    if (siblingCollision(err)) {
      throw new ToolError(
        "invalid_input",
        `A directory named '${dir.name}' already exists at the destination.`,
      );
    }
    throw err;
  }
  return loadDirectory(directoryId);
}

// ---------------------------------------------------------------------------
// Documents in projects
// ---------------------------------------------------------------------------

// Moving is organizational: it never touches URLs, revisions, or updated_at.
export async function moveDocument(
  userId: string,
  documentId: string,
  targetProjectId: string,
  targetDirectoryId: string | null,
) {
  const { document } = await assertCan(userId, documentId, "write");
  const { project } = await assertCanProject(userId, targetProjectId, "write");
  await assertTargetInScope(targetProjectId, targetDirectoryId);
  if (project.ownerId !== document.ownerId) {
    throw new ToolError(
      "invalid_input",
      "A document can only live in a project owned by the document's owner. Transfer ownership to move it into someone else's project.",
    );
  }
  if (targetDirectoryId) {
    const dir = await loadDirectory(targetDirectoryId);
    if (dir.projectId !== targetProjectId) {
      throw new ToolError(
        "invalid_input",
        "That directory belongs to a different project.",
      );
    }
  }
  const [updated] = await db
    .update(documents)
    .set({ projectId: targetProjectId, directoryId: targetDirectoryId })
    .where(eq(documents.id, documentId))
    .returning();
  return { document: updated };
}

// ---------------------------------------------------------------------------
// Paths and trees
// ---------------------------------------------------------------------------

function findSegment(
  projectId: string,
  parentId: string | null,
  name: string,
): Promise<Directory | undefined> {
  return db.query.directories.findFirst({
    where: and(
      eq(directories.projectId, projectId),
      parentId
        ? eq(directories.parentId, parentId)
        : isNull(directories.parentId),
      eq(directories.name, name),
    ),
  });
}

// Resolve "research/notes" within a project, optionally creating missing
// segments (agent-friendly publish path). Caller must have already passed
// assertCanProject with "write" when create is set, "read" otherwise.
// Returns null for an empty path (= project root).
export async function resolveDirectoryPath(
  userId: string,
  projectId: string,
  path: string,
  opts: { create?: boolean } = {},
): Promise<Directory | null> {
  const segments = path
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segments.length === 0) return null;
  if (segments.length > MAX_DIRECTORY_DEPTH) {
    throw new ToolError(
      "invalid_input",
      `Directory paths nest at most ${MAX_DIRECTORY_DEPTH} levels deep; '${path}' has ${segments.length}.`,
    );
  }
  let parent: Directory | null = null;
  for (const segment of segments) {
    const parentId = parent === null ? null : parent.id;
    const found = await findSegment(projectId, parentId, segment);
    if (found) {
      parent = found;
      continue;
    }
    if (!opts.create) {
      throw new ToolError(
        "not_found",
        `No directory '${segment}' under '${
          parent === null ? "the project root" : parent.name
        }'. Call get_project to see the tree, or create_directory to create it.`,
      );
    }
    try {
      parent = await createDirectory(userId, projectId, parentId, segment);
    } catch (err) {
      // Concurrent creation of the same segment: the sibling unique index
      // fired inside createDirectory — re-read and continue the walk.
      if (err instanceof ToolError && err.code === "invalid_input") {
        const raced = await findSegment(projectId, parentId, segment);
        if (raced) {
          parent = raced;
          continue;
        }
      }
      throw err;
    }
  }
  return parent;
}

// Root→leaf path strings ("research/notes") for a set of directories, one
// recursive CTE for the whole batch.
export async function directoryPathsFor(
  directoryIds: string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(directoryIds)];
  const paths = new Map<string, string>();
  if (ids.length === 0) return paths;
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const result = await db.execute(sql`
    with recursive ancestry as (
      select id as start_id, id, parent_id, name::text as name, depth
      from directories where id in (${idList})
      union all
      select a.start_id, d.id, d.parent_id, d.name::text, d.depth
      from directories d join ancestry a on d.id = a.parent_id
    )
    select start_id, string_agg(name, '/' order by depth) as path
    from ancestry group by start_id
  `);
  for (const row of result.rows as { start_id: string; path: string }[]) {
    paths.set(row.start_id, row.path);
  }
  return paths;
}

export type ProjectDocument = {
  id: string;
  slug: string;
  title: string;
  visibility: string;
  headRevision: number;
  updatedAt: Date;
  directoryId: string | null;
};

export type DirectoryNode = {
  directory: Directory;
  children: DirectoryNode[];
  documents: ProjectDocument[];
};

export type ProjectTree = {
  project: Project;
  role: Role;
  ownerHandle: string;
  rootDirectories: DirectoryNode[];
  rootDocuments: ProjectDocument[];
};

export async function getProjectTree(
  userId: string | null,
  projectId: string,
): Promise<ProjectTree> {
  const { project, role } = await assertCanProject(userId, projectId, "read");
  const owner = await db.query.users.findFirst({
    where: eq(users.id, project.ownerId),
    columns: { handle: true },
  });
  const dirs = await db
    .select()
    .from(directories)
    .where(eq(directories.projectId, projectId))
    .orderBy(asc(directories.depth), asc(directories.name));
  const docs = await db
    .select({
      id: documents.id,
      slug: documents.slug,
      title: documents.title,
      visibility: documents.visibility,
      headRevision: documents.headRevision,
      updatedAt: documents.updatedAt,
      directoryId: documents.directoryId,
    })
    .from(documents)
    .where(and(eq(documents.projectId, projectId), isNull(documents.deletedAt)))
    // Newest work first — the default the browser also starts in; see
    // lib/listing-sort.ts for why, and for the matching client comparator.
    // documents.updated_at is bumped only by createRevision (lib/documents.ts)
    // — never by a move, a slug change or a review transition — so it is the
    // head revision's timestamp, which is the date a reader recognises. The id
    // tiebreak matches lib/documents.ts:790: equal timestamps still get a
    // total order.
    .orderBy(desc(documents.updatedAt), desc(documents.id));

  // A directory-scoped token sees only its subtree(s); everything else in
  // the project is hidden, names included.
  const allowedDirs = await scopedDirectoryIds(projectId);
  const visibleDirs = allowedDirs
    ? dirs.filter((d) => allowedDirs.has(d.id))
    : dirs;
  const visibleDocs = allowedDirs
    ? docs.filter((d) => d.directoryId && allowedDirs.has(d.directoryId))
    : docs;

  const nodes = new Map<string, DirectoryNode>();
  for (const dir of visibleDirs) {
    nodes.set(dir.id, { directory: dir, children: [], documents: [] });
  }
  const rootDirectories: DirectoryNode[] = [];
  for (const dir of visibleDirs) {
    const node = nodes.get(dir.id) as DirectoryNode;
    if (dir.parentId && nodes.has(dir.parentId)) {
      (nodes.get(dir.parentId) as DirectoryNode).children.push(node);
    } else {
      rootDirectories.push(node);
    }
  }
  const rootDocuments: ProjectDocument[] = [];
  for (const doc of visibleDocs) {
    if (doc.directoryId && nodes.has(doc.directoryId)) {
      (nodes.get(doc.directoryId) as DirectoryNode).documents.push(doc);
    } else {
      rootDocuments.push(doc);
    }
  }
  return {
    project,
    role: role as Role,
    ownerHandle: owner?.handle ?? "",
    rootDirectories,
    rootDocuments,
  };
}

// ---------------------------------------------------------------------------
// Project members — the second sharing surface (documents inherit these roles
// unless a document_members row overrides; see lib/mcp/authz.ts).
// ---------------------------------------------------------------------------

async function assertUnderProjectMemberLimit(
  projectId: string,
  ownerId: string,
) {
  const limit = (await getEntitlements(ownerId)).maxProjectMembers;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  if (limit !== null && (row?.count ?? 0) >= limit) {
    throw await paywall(
      ownerId,
      "members",
      new ToolError(
        "quota_exceeded",
        `This project already has ${limit} collaborators, the limit on the owner's plan. Remove one first, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
}

export async function addProjectMemberByHandle(
  actorId: string,
  projectId: string,
  handle: string,
  role: ProjectMemberRole,
) {
  const { project } = await assertCanProject(actorId, projectId, "manage");
  const target = await db.query.users.findFirst({
    where: eq(users.handle, handle),
  });
  if (!target || target.deletedAt) {
    throw new ToolError("invalid_input", `No user has the handle @${handle}.`);
  }
  if (target.id === project.ownerId) {
    throw new ToolError("invalid_input", "The owner is already a member.");
  }
  const existing = await db.query.projectMembers.findFirst({
    where: and(
      eq(projectMembers.projectId, projectId),
      eq(projectMembers.userId, target.id),
    ),
  });
  if (!existing) {
    await assertUnderProjectMemberLimit(projectId, project.ownerId);
  }
  await db
    .insert(projectMembers)
    .values({ projectId, userId: target.id, role, invitedBy: actorId })
    .onConflictDoUpdate({
      target: [projectMembers.projectId, projectMembers.userId],
      set: { role },
    });
}

export async function changeProjectMemberRole(
  actorId: string,
  projectId: string,
  memberUserId: string,
  role: ProjectMemberRole,
) {
  await assertCanProject(actorId, projectId, "manage");
  await db
    .update(projectMembers)
    .set({ role })
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, memberUserId),
      ),
    );
}

export async function removeProjectMember(
  actorId: string,
  projectId: string,
  memberUserId: string,
) {
  await assertCanProject(actorId, projectId, "manage");
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, memberUserId),
      ),
    );
}

export async function listProjectMembers(
  viewerId: string | null,
  projectId: string,
) {
  const { project } = await assertCanProject(viewerId, projectId, "read");
  const members = await db
    .select({
      userId: projectMembers.userId,
      role: projectMembers.role,
      handle: users.handle,
      displayName: users.displayName,
    })
    .from(projectMembers)
    .innerJoin(users, eq(projectMembers.userId, users.id))
    .where(eq(projectMembers.projectId, projectId));
  const owner = await db.query.users.findFirst({
    where: eq(users.id, project.ownerId),
    columns: { id: true, handle: true, displayName: true },
  });
  return {
    owner: owner
      ? {
          userId: owner.id,
          role: "owner" as const,
          handle: owner.handle,
          displayName: owner.displayName,
        }
      : null,
    members,
  };
}
