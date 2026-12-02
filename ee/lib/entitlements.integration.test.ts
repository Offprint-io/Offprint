// Plans, grants, overrides, and the limits they drive, against the dev
// database: Free can't go private, a lapsed owner's private documents are
// read-only, pending invites count toward the collaborator cap, transfers
// respect the recipient's plan, and storage counts current versions only.
// Runs only when DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import {
  documentInvites,
  documentMembers,
  documents,
  limitOverrides,
  planGrants,
  projects,
  revisions,
  shareLinks,
  usageCounters,
  users,
} from "@/lib/db/schema";
import {
  createDocument,
  getDocumentContent,
  resolveByHandleAndSlug,
  setDocumentAddress,
  transferOwnership,
  updateDocument,
} from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import { applyHistoryRetention } from "@/lib/history";
import { ToolError } from "@/lib/mcp/errors";
import { acceptInvite, addMemberByHandle, createInvite } from "@/lib/members";
import { storageUsage } from "@/lib/quota";
import {
  checkSharePassword,
  createShareLink,
  isUnlocked,
  resolveShareLink,
  revokeShareLink,
  unlockCookieValue,
} from "@/lib/share-links";
import { must } from "@/lib/testing/fixtures";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const pro = randomUUID();
const free = randomUUID();
const helpers = [randomUUID(), randomUUID(), randomUUID()];
const suffix = pro.slice(0, 8);
const allUsers = [pro, free, ...helpers];

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise;
    expect.fail(`expected ToolError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe(code);
  }
}

run("entitlements (integration)", () => {
  beforeAll(async () => {
    await db.insert(users).values(
      allUsers.map((id, i) => ({
        id,
        clerkUserId: `test_e_${id}`,
        handle: `t-e${i}-${suffix}`,
        email: `e${i}-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      })),
    );
    await db
      .insert(planGrants)
      .values({ userId: pro, plan: "pro", reason: "test" });
  });

  afterAll(async () => {
    const docs = await db
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.ownerId, allUsers));
    const ids = docs.map((d) => d.id);
    if (ids.length) {
      await db
        .delete(documentInvites)
        .where(inArray(documentInvites.documentId, ids));
      await db
        .delete(documentMembers)
        .where(inArray(documentMembers.documentId, ids));
      await db.delete(revisions).where(inArray(revisions.documentId, ids));
      await db.delete(documents).where(inArray(documents.id, ids));
    }
    await db
      .delete(usageCounters)
      .where(inArray(usageCounters.ownerId, allUsers));
    await db.delete(projects).where(inArray(projects.ownerId, allUsers));
    await db.delete(users).where(inArray(users.id, allUsers));
  });

  it("resolves plan from grant, then applies overrides", async () => {
    expect((await getEntitlements(free)).plan).toBe("free");
    const ent = await getEntitlements(pro);
    expect(ent.plan).toBe("pro");
    expect(ent.source).toBe("grant");
    expect(ent.privateDocuments).toBe(true);

    await db.insert(limitOverrides).values([
      { userId: free, key: "maxProjects", value: 4, reason: "test" },
      { userId: free, key: "viewCounts", value: 1, reason: "test" },
      { userId: free, key: "update", value: null, reason: "test" },
    ]);
    const overridden = await getEntitlements(free);
    expect(overridden.maxProjects).toBe(4);
    expect(overridden.viewCounts).toBe(true);
    expect(overridden.update).toBeNull();
    expect(overridden.privateDocuments).toBe(false);
    await db.delete(limitOverrides).where(eq(limitOverrides.userId, free));
  });

  it("refuses private documents on Free", async () => {
    await expectCode(
      createDocument({
        author: { userId: free, kind: "human" },
        title: "nope",
        markdown: "x",
        visibility: "private",
      }),
      "forbidden",
    );
  });

  it("makes a lapsed owner's private documents read-only, never public", async () => {
    const { document } = await createDocument({
      author: { userId: pro, kind: "human" },
      title: "Lapse",
      markdown: "first",
      visibility: "private",
    });
    await db
      .update(planGrants)
      .set({ revokedAt: new Date() })
      .where(eq(planGrants.userId, pro));

    await expectCode(
      updateDocument({
        author: { userId: pro, kind: "human" },
        documentId: document.id,
        markdown: "second",
      }),
      "forbidden",
    );
    const after = await db.query.documents.findFirst({
      where: eq(documents.id, document.id),
    });
    expect(after?.visibility).toBe("private");
    expect(after?.headRevision).toBe(1);

    await db
      .insert(planGrants)
      .values({ userId: pro, plan: "pro", reason: "test" });
    const updated = await updateDocument({
      author: { userId: pro, kind: "human" },
      documentId: document.id,
      markdown: "second",
    });
    expect(updated.revision).toBe(2);
  });

  it("counts pending invites toward the collaborator cap", async () => {
    await db.insert(limitOverrides).values({
      userId: free,
      key: "maxDocumentMembers",
      value: 2,
      reason: "t",
    });
    const { document } = await createDocument({
      author: { userId: free, kind: "human" },
      title: "Cap",
      markdown: "cap",
    });
    await addMemberByHandle(free, document.id, `t-e2-${suffix}`, "viewer");
    const { inviteUrl } = await createInvite(
      free,
      document.id,
      `pending-${suffix}@test.invalid`,
      "viewer",
    );
    // One member + one pending invite = the cap of 2.
    await expectCode(
      createInvite(free, document.id, `extra-${suffix}@test.invalid`, "viewer"),
      "quota_exceeded",
    );
    await expectCode(
      addMemberByHandle(free, document.id, `t-e3-${suffix}`, "viewer"),
      "quota_exceeded",
    );
    // Re-inviting the same pending email is a replacement, not a new slot.
    await createInvite(
      free,
      document.id,
      `pending-${suffix}@test.invalid`,
      "commenter",
    );
    // The first token was replaced, so it no longer works.
    const token = inviteUrl.split("/invite/")[1];
    const result = await acceptInvite(helpers[2], token);
    expect(result.ok).toBe(false);
    await db.delete(limitOverrides).where(eq(limitOverrides.userId, free));
  });

  it("refuses to transfer a private document to a Free recipient", async () => {
    const { document } = await createDocument({
      author: { userId: pro, kind: "human" },
      title: "Transfer",
      markdown: "t",
      visibility: "private",
    });
    await expectCode(transferOwnership(pro, document.id, free), "forbidden");
  });

  it("hides history past the plan's limit and restores it on upgrade", async () => {
    // A free owner limited to the newest 2 revisions, with every revision
    // older than the day limit.
    await db.insert(limitOverrides).values([
      { userId: free, key: "historyRevisions", value: 2, reason: "t" },
      { userId: free, key: "historyDays", value: 0, reason: "t" },
    ]);
    const { document } = await createDocument({
      author: { userId: free, kind: "human" },
      title: "History",
      markdown: "v1",
    });
    for (const v of ["v2", "v3", "v4"]) {
      await updateDocument({
        author: { userId: free, kind: "human" },
        documentId: document.id,
        markdown: v,
      });
    }
    await db
      .update(revisions)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(revisions.documentId, document.id));

    const result = await applyHistoryRetention(free);
    expect(result.hidden).toBe(2);
    await expectCode(getDocumentContent(free, document.id, 1), "not_found");
    expect((await getDocumentContent(free, document.id, 3)).content).toBe("v3");
    expect((await getDocumentContent(free, document.id)).content).toBe("v4");

    await db.delete(limitOverrides).where(eq(limitOverrides.userId, free));
    await db
      .insert(planGrants)
      .values({ userId: free, plan: "pro", reason: "t" });
    const back = await applyHistoryRetention(free);
    expect(back.restored).toBe(2);
    expect((await getDocumentContent(free, document.id, 1)).content).toBe("v1");
    await db.delete(planGrants).where(eq(planGrants.userId, free));
  });

  it("gives clean URLs only on plans that include them", async () => {
    await expectCode(
      createDocument({
        author: { userId: free, kind: "human" },
        title: "Roadmap",
        markdown: "x",
        cleanUrl: true,
      }),
      "forbidden",
    );
    const { document } = await createDocument({
      author: { userId: pro, kind: "human" },
      title: "Roadmap",
      markdown: "x",
      cleanUrl: true,
    });
    expect(document.slug).toBe("roadmap");
    // The same address again fails loudly instead of gaining a suffix.
    await expectCode(
      createDocument({
        author: { userId: pro, kind: "human" },
        title: "Roadmap",
        markdown: "y",
        cleanUrl: true,
      }),
      "invalid_input",
    );

    // Moving it keeps the old address redirecting, and nobody can take it.
    const moved = await setDocumentAddress({
      userId: pro,
      documentId: document.id,
      slug: "plans",
      clean: true,
    });
    expect(moved.document.slug).toBe("plans");
    const old = await resolveByHandleAndSlug(`t-e0-${suffix}`, "roadmap");
    expect(old.redirect?.url).toBe(`/@t-e0-${suffix}/plans`);
    await expectCode(
      createDocument({
        author: { userId: pro, kind: "human" },
        title: "Roadmap",
        markdown: "z",
        cleanUrl: true,
      }),
      "invalid_input",
    );
  });

  it("share links open private documents, with password, expiry and revoke", async () => {
    const { document } = await createDocument({
      author: { userId: pro, kind: "human" },
      title: "Linked",
      markdown: "secret plans",
      visibility: "private",
    });
    const { document: freeDoc } = await createDocument({
      author: { userId: free, kind: "human" },
      title: "Free linked",
      markdown: "x",
    });
    await expectCode(
      createShareLink({
        userId: free,
        documentId: freeDoc.id,
        expiry: "never",
      }),
      "forbidden",
    );
    // Only someone who can manage the document can make a link.
    await expectCode(
      createShareLink({
        userId: helpers[0],
        documentId: document.id,
        expiry: "never",
      }),
      "not_found",
    );

    const open = await createShareLink({
      userId: pro,
      documentId: document.id,
      expiry: "never",
    });
    const resolved = await resolveShareLink(open.token);
    expect(resolved?.document.id).toBe(document.id);
    expect(isUnlocked(must(resolved).link, undefined)).toBe(true);

    const locked = await createShareLink({
      userId: pro,
      documentId: document.id,
      expiry: "7d",
      password: "hunter22",
    });
    const lockedLink = must(await resolveShareLink(locked.token)).link;
    expect(isUnlocked(lockedLink, undefined)).toBe(false);
    expect(await checkSharePassword(lockedLink, "wrong-one")).toBe(false);
    expect(await checkSharePassword(lockedLink, "hunter22")).toBe(true);
    expect(isUnlocked(lockedLink, unlockCookieValue(lockedLink))).toBe(true);

    // Expired and revoked links look exactly like missing ones.
    await db
      .update(shareLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(shareLinks.id, lockedLink.id));
    expect(await resolveShareLink(locked.token)).toBeNull();
    await revokeShareLink(pro, document.id, must(resolved).link.id);
    expect(await resolveShareLink(open.token)).toBeNull();
    expect(await resolveShareLink("not-a-real-token")).toBeNull();

    // Links stop working when the owner's plan no longer includes them.
    const again = await createShareLink({
      userId: pro,
      documentId: document.id,
      expiry: "never",
    });
    await db
      .update(planGrants)
      .set({ revokedAt: new Date() })
      .where(eq(planGrants.userId, pro));
    expect(await resolveShareLink(again.token)).toBeNull();
    await db
      .insert(planGrants)
      .values({ userId: pro, plan: "pro", reason: "test" });
    expect(await resolveShareLink(again.token)).not.toBeNull();
  });

  it("counts only current versions toward storage", async () => {
    const { document } = await createDocument({
      author: { userId: pro, kind: "human" },
      title: "Storage",
      markdown: "a".repeat(1000),
    });
    const before = await storageUsage(pro);
    await updateDocument({
      author: { userId: pro, kind: "human" },
      documentId: document.id,
      markdown: "b".repeat(400),
    });
    const after = await storageUsage(pro);
    expect(after.totalBytes).toBe(before.totalBytes - 600);
  });
});
