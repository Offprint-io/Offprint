import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  documentMembers,
  documents,
  projectMembers,
  projects,
  users,
} from "@/lib/db/schema";
import { ToolError } from "@/lib/mcp/errors";
import {
  assertDocumentInScope,
  currentRestriction,
} from "@/lib/oauth/restriction";

export type Capability =
  | "read"
  | "comment"
  | "write"
  | "manage"
  | "delete"
  | "transfer"
  // Record a review decision (approve / request changes) on a document
  // whose approvals are on. Reviewers never pay: commenters hold it too.
  | "approve";

export type Role = "owner" | "editor" | "commenter" | "viewer";

export const CAPABILITIES: readonly Capability[] = [
  "read",
  "comment",
  "write",
  "manage",
  "delete",
  "transfer",
  "approve",
];

export const ROLES: readonly Role[] = [
  "owner",
  "editor",
  "commenter",
  "viewer",
];

// The role × capability matrix (SPEC §3.2). This table IS the authorization
// policy — assertCan below only adds the membership lookup and the
// public-link read rule. Change it nowhere else.
const ROLE_CAPABILITIES: Record<Role, readonly Capability[]> = {
  owner: [
    "read",
    "comment",
    "write",
    "manage",
    "delete",
    "transfer",
    "approve",
  ],
  editor: ["read", "comment", "write", "approve"],
  commenter: ["read", "comment", "approve"],
  viewer: ["read"],
};

export function roleAllows(role: Role, cap: Capability): boolean {
  return ROLE_CAPABILITIES[role].includes(cap);
}

// Anyone with the link can READ a public document — and nothing else
// (SPEC §1: public never means world-writable).
export function linkAllows(
  visibility: "public" | "private",
  cap: Capability,
): boolean {
  return visibility === "public" && cap === "read";
}

export type AuthzResult = {
  document: typeof documents.$inferSelect;
  // The caller's membership role; null when access came from the public link.
  role: Role | null;
};

// The single permission check for every MCP tool call and page request
// (SPEC §6). Do not scatter permission logic anywhere else.
export async function assertCan(
  userId: string | null,
  documentId: string,
  cap: Capability,
): Promise<AuthzResult> {
  const document = await db.query.documents.findFirst({
    where: and(eq(documents.id, documentId), isNull(documents.deletedAt)),
  });
  if (!document) {
    throw new ToolError(
      "not_found",
      "Document not found. It may have been deleted, or the id may be wrong. Call list_documents to see the documents you can access.",
    );
  }

  // A restricted token (scoped OAuth connection or personal token) sees only
  // its projects/directories; anything else is as good as missing. This is
  // the single enforcement point — it narrows the user's own roles, never
  // widens them.
  const restriction = currentRestriction();
  if (restriction) {
    await assertDocumentInScope(restriction, document);
    if (cap === "transfer") {
      throw new ToolError(
        "forbidden",
        "This connection is restricted to specific projects or directories and cannot transfer ownership.",
      );
    }
  }

  let role: Role | null = null;
  if (userId) {
    // Both lookups are independent, so they share one round trip; the
    // explicit document row still wins over project inheritance below.
    const [membership, projectMembership] = await Promise.all([
      db.query.documentMembers.findFirst({
        where: and(
          eq(documentMembers.documentId, documentId),
          eq(documentMembers.userId, userId),
        ),
      }),
      db.query.projectMembers.findFirst({
        where: and(
          eq(projectMembers.projectId, document.projectId),
          eq(projectMembers.userId, userId),
        ),
      }),
    ]);
    // Project inheritance with per-document override: an explicit
    // document_members row always wins (it can restrict as well as grant);
    // only when there is none does the project membership apply.
    role =
      ((membership ?? projectMembership)?.role as Role | undefined) ?? null;
  }

  if (role && roleAllows(role, cap)) {
    return { document, role };
  }
  if (linkAllows(document.visibility as "public" | "private", cap)) {
    // Verified-email publish gate (SPEC §8): until the owner verifies their
    // email, a public document renders only to its members — link access is
    // indistinguishable from the document not existing.
    const owner = await db.query.users.findFirst({
      where: eq(users.id, document.ownerId),
      columns: { emailVerifiedAt: true, suspendedAt: true },
    });
    if (owner?.emailVerifiedAt && !owner.suspendedAt) {
      return { document, role };
    }
    throw new ToolError(
      "not_found",
      "Document not found. It may have been deleted, or the id may be wrong. Call list_documents to see the documents you can access.",
    );
  }

  // A private document must be indistinguishable from a missing one for
  // non-members — existence is information.
  if (!role && document.visibility === "private") {
    throw new ToolError(
      "not_found",
      "Document not found. It may have been deleted, or the id may be wrong. Call list_documents to see the documents you can access.",
    );
  }

  const owner = await db.query.users.findFirst({
    where: eq(users.id, document.ownerId),
    columns: { handle: true },
  });
  const ownerNote = owner
    ? ` Ask the owner (@${owner.handle})`
    : " Ask the owner";
  const roleNote = role
    ? `You have the '${role}' role on this document and it does not allow '${cap}'.`
    : `You are not a member of this document.`;
  throw new ToolError(
    "forbidden",
    `${roleNote}${ownerNote} for access, or copy the content into a new document you own.`,
  );
}

export type ProjectAuthzResult = {
  project: typeof projects.$inferSelect;
  role: Role | null;
};

// The single permission check for project operations, sharing the
// ROLE_CAPABILITIES matrix above. The owner role comes from
// projects.owner_id — project_members holds only invited members.
// Projects have no public-link surface: non-members get not_found.
export async function assertCanProject(
  userId: string | null,
  projectId: string,
  cap: Capability,
): Promise<ProjectAuthzResult> {
  const project = await db.query.projects.findFirst({
    where: and(eq(projects.id, projectId), isNull(projects.deletedAt)),
  });
  if (!project) {
    throw new ToolError(
      "not_found",
      "Project not found. It may have been deleted, or the id may be wrong. Call list_projects to see the projects you can access.",
    );
  }

  const restriction = currentRestriction();
  if (restriction) {
    if (!restriction.projects.some((e) => e.projectId === projectId)) {
      throw new ToolError(
        "not_found",
        "Project not found. It may have been deleted, or the id may be wrong. Call list_projects to see the projects you can access.",
      );
    }
    if (cap === "manage" || cap === "delete" || cap === "transfer") {
      throw new ToolError(
        "forbidden",
        `This connection is restricted to specific projects or directories and cannot '${cap}' a project. Use an unrestricted connection or ask the account owner.`,
      );
    }
  }

  let role: Role | null = null;
  if (userId) {
    if (userId === project.ownerId) {
      role = "owner";
    } else {
      const membership = await db.query.projectMembers.findFirst({
        where: and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
        ),
      });
      role = (membership?.role as Role | undefined) ?? null;
    }
  }

  if (role && roleAllows(role, cap)) {
    return { project, role };
  }
  if (!role) {
    throw new ToolError(
      "not_found",
      "Project not found. It may have been deleted, or the id may be wrong. Call list_projects to see the projects you can access.",
    );
  }
  throw new ToolError(
    "forbidden",
    `You have the '${role}' role on this project and it does not allow '${cap}'. Ask the project owner for access.`,
  );
}
