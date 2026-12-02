// Membership + invite lifecycle against the dev database.
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import {
  documentInvites,
  documentMembers,
  documents,
  planGrants,
  projects,
  revisions,
  usageCounters,
  users,
} from "@/lib/db/schema";
import { createDocument, getDocumentContent } from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";
import {
  acceptInvite,
  addMemberByHandle,
  changeMemberRole,
  createInvite,
  removeMember,
} from "@/lib/members";
import { claimPendingInvites } from "@/lib/users";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const owner = randomUUID();
const friend = randomUUID();
const later = randomUUID();
const suffix = owner.slice(0, 8);
let docId: string;

run("members and invites (integration)", () => {
  beforeAll(async () => {
    await db.insert(users).values([
      {
        id: owner,
        clerkUserId: `test_m_${owner}`,
        handle: `t-mowner-${suffix}`,
        email: `mowner-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
      {
        id: friend,
        clerkUserId: `test_m_${friend}`,
        handle: `t-mfriend-${suffix}`,
        email: `mfriend-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      },
    ]);
    // Private documents need a plan that includes them.
    await db
      .insert(planGrants)
      .values({ userId: owner, plan: "pro", reason: "test" });
    const { document } = await createDocument({
      author: { userId: owner, kind: "human" },
      title: "Share Test",
      markdown: "shared content",
      visibility: "private",
    });
    docId = document.id;
  });

  afterAll(async () => {
    await db
      .delete(documentInvites)
      .where(eq(documentInvites.documentId, docId));
    await db.delete(revisions).where(eq(revisions.documentId, docId));
    await db.delete(documents).where(eq(documents.id, docId));
    await db
      .delete(usageCounters)
      .where(inArray(usageCounters.ownerId, [owner]));
    // Default projects were auto-created for the test users.
    await db
      .delete(projects)
      .where(inArray(projects.ownerId, [owner, friend, later]));
    await db.delete(users).where(inArray(users.id, [owner, friend, later]));
  });

  it("non-manager cannot add members", async () => {
    try {
      await addMemberByHandle(friend, docId, `t-mowner-${suffix}`, "editor");
      expect.fail("expected error");
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
    }
  });

  it("owner adds a member by handle; member gains access", async () => {
    await addMemberByHandle(owner, docId, `t-mfriend-${suffix}`, "viewer");
    const read = await getDocumentContent(friend, docId);
    expect(read.role).toBe("viewer");
  });

  it("owner changes a member's role and removes them", async () => {
    await changeMemberRole(owner, docId, friend, "editor");
    const member = await db.query.documentMembers.findFirst({
      where: and(
        eq(documentMembers.documentId, docId),
        eq(documentMembers.userId, friend),
      ),
    });
    expect(member?.role).toBe("editor");

    await removeMember(owner, docId, friend);
    try {
      await getDocumentContent(friend, docId);
      expect.fail("expected not_found (private doc, no membership)");
    } catch (err) {
      expect((err as ToolError).code).toBe("not_found");
    }
  });

  it("email invite: accept via token grants the invited role", async () => {
    const { inviteUrl } = await createInvite(
      owner,
      docId,
      `invitee-${suffix}@test.invalid`,
      "commenter",
    );
    const token = inviteUrl.split("/invite/")[1];

    const result = await acceptInvite(friend, token);
    expect(result.ok).toBe(true);
    const read = await getDocumentContent(friend, docId);
    expect(read.role).toBe("commenter");

    // Single-use.
    const again = await acceptInvite(friend, token);
    expect(again.ok).toBe(false);
    await removeMember(owner, docId, friend);
  });

  it("pending invites auto-claim on user creation (webhook path)", async () => {
    const email = `later-${suffix}@test.invalid`;
    await createInvite(owner, docId, email, "viewer");
    await db.insert(users).values({
      id: later,
      clerkUserId: `test_m_${later}`,
      handle: `t-mlater-${suffix}`,
      email,
    });
    await claimPendingInvites(later, email);
    const read = await getDocumentContent(later, docId);
    expect(read.role).toBe("viewer");
  });
});
