// Every plan limit, at its boundary, against the dev database. Limits are
// lowered with per-account overrides so each check is exercised at "one
// under" (allowed) and "at the limit" (refused) without creating hundreds
// of rows. Runs only when DATABASE_URL is set.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLANS, type PlanId } from "@/ee/lib/plans";
import { createComment } from "@/lib/comments";
import { db } from "@/lib/db/client";
import { documentInvites, documents, subscriptions } from "@/lib/db/schema";
import {
  createDocument,
  transferOwnership,
  updateDocument,
} from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import {
  acceptInvite,
  addMemberByHandle,
  changeMemberRole,
  createInvite,
} from "@/lib/members";
import {
  addProjectMemberByHandle,
  changeProjectMemberRole,
  createDirectory,
  createProject,
  getOrCreateDefaultProject,
} from "@/lib/projects";
import { storageUsage } from "@/lib/quota";
import {
  cleanupUsers,
  clearGrants,
  clearOverrides,
  createUsers,
  expectToolError,
  grant,
  override,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";
import { claimPendingInvites } from "@/lib/users";

const run = runIntegration ? describe : describe.skip;
const DAY = 24 * 60 * 60 * 1000;

let owner: TestUser;
let other: TestUser;
let helpers: TestUser[];
let all: TestUser[];

const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

async function publish(u: TestUser, extra: Record<string, unknown> = {}) {
  const { document } = await createDocument({
    author: human(u),
    title: `Doc ${Math.random().toString(36).slice(2, 8)}`,
    markdown: "content",
    ...extra,
  });
  return document;
}

async function addSubscription(
  userId: string,
  status: string,
  opts: { plan?: string; pastDueSince?: Date | null } = {},
) {
  const id = `sub_test_${Math.random().toString(36).slice(2, 12)}`;
  await db.insert(subscriptions).values({
    id,
    userId,
    stripeCustomerId: `cus_test_${userId.slice(0, 8)}`,
    status,
    plan: opts.plan ?? "pro",
    interval: "month",
    priceId: "price_test",
    pastDueSince: opts.pastDueSince ?? null,
  });
  return id;
}

async function clearSubscriptions(userId: string) {
  await db.delete(subscriptions).where(eq(subscriptions.userId, userId));
}

// Each test starts from a clean Free account.
async function reset(...users: TestUser[]) {
  for (const u of users) {
    await clearGrants(u.id);
    await clearOverrides(u.id);
    await clearSubscriptions(u.id);
  }
}

run("plan limits (integration)", () => {
  beforeAll(async () => {
    [owner, other, ...helpers] = await createUsers("pl", 8);
    all = [owner, other, ...helpers];
  });

  afterAll(async () => {
    await cleanupUsers(all.map((u) => u.id));
  });

  // -------------------------------------------------------------------------
  describe("plan resolution", () => {
    it("defaults to Free", async () => {
      await reset(owner);
      const ent = await getEntitlements(owner.id);
      expect(ent.plan).toBe("free");
      expect(ent.source).toBe("default");
      expect(ent.maxProjects).toBe(PLANS.free.limits.maxProjects);
      expect(ent.privateDocuments).toBe(false);
    });

    it("applies a grant until it expires or is revoked", async () => {
      await reset(owner);
      await grant(owner.id, "comp", { expiresAt: new Date(Date.now() + DAY) });
      expect((await getEntitlements(owner.id)).plan).toBe("comp");

      await reset(owner);
      await grant(owner.id, "comp", { expiresAt: new Date(Date.now() - DAY) });
      expect((await getEntitlements(owner.id)).plan).toBe("free");
    });

    it("prefers a grant over a subscription", async () => {
      await reset(owner);
      await addSubscription(owner.id, "active", { plan: "pro" });
      expect((await getEntitlements(owner.id)).source).toBe("subscription");
      await grant(owner.id, "partner");
      const ent = await getEntitlements(owner.id);
      expect(ent.plan).toBe("partner");
      expect(ent.source).toBe("grant");
    });

    it("follows the subscription's status", async () => {
      const cases: Array<[string, Date | null, string]> = [
        ["active", null, "pro"],
        ["trialing", null, "pro"],
        ["past_due", new Date(Date.now() - 2 * DAY), "pro"],
        ["past_due", new Date(Date.now() - 8 * DAY), "free"],
        ["unpaid", null, "free"],
        ["canceled", null, "free"],
        ["incomplete", null, "free"],
        ["incomplete_expired", null, "free"],
        ["paused", null, "free"],
      ];
      for (const [status, pastDueSince, expected] of cases) {
        await reset(owner);
        await addSubscription(owner.id, status, { pastDueSince });
        expect(
          (await getEntitlements(owner.id)).plan,
          `${status}${pastDueSince ? " (past due)" : ""}`,
        ).toBe(expected);
      }
    });

    it("takes the higher plan when two subscriptions overlap", async () => {
      await reset(owner);
      await addSubscription(owner.id, "active", { plan: "pro" });
      await addSubscription(owner.id, "active", { plan: "team" });
      expect((await getEntitlements(owner.id)).plan).toBe("team");
    });

    it("applies overrides on top of the plan, ignoring expired ones", async () => {
      await reset(owner);
      await override(owner.id, "maxProjects", 7);
      await override(owner.id, "update", null);
      await override(owner.id, "shareLinks", 1);
      await override(owner.id, "create", 1, {
        expiresAt: new Date(Date.now() - DAY),
      });
      const ent = await getEntitlements(owner.id);
      expect(ent.maxProjects).toBe(7);
      expect(ent.update).toBeNull();
      expect(ent.shareLinks).toBe(true);
      expect(ent.create).toBe(PLANS.free.limits.create);
      expect(ent.plan).toBe("free");
    });

    it("lets an override switch a plan feature off", async () => {
      await reset(owner);
      await grant(owner.id, "pro");
      await override(owner.id, "privateDocuments", 0);
      expect((await getEntitlements(owner.id)).privateDocuments).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Agent infrastructure: catalogued ahead of the features they gate, so
  // what's checked here is that every plan source resolves them and that
  // overrides reach them. Literal values, not PLANS lookups: these are the
  // numbers the pricing plan decided.
  describe("agent infrastructure entitlements", () => {
    const agentKeys = (ent: Awaited<ReturnType<typeof getEntitlements>>) => ({
      maxPersonalTokens: ent.maxPersonalTokens,
      maxWebhooks: ent.maxWebhooks,
      auditDays: ent.auditDays,
      approvals: ent.approvals,
      webhooks: ent.webhooks,
      scopedConnections: ent.scopedConnections,
      auditExport: ent.auditExport,
    });
    const FREE = {
      maxPersonalTokens: 1,
      maxWebhooks: 0,
      auditDays: 7,
      approvals: false,
      webhooks: false,
      scopedConnections: false,
      auditExport: false,
    };
    const PRO = {
      maxPersonalTokens: 10,
      maxWebhooks: 5,
      auditDays: 90,
      approvals: true,
      webhooks: true,
      scopedConnections: true,
      auditExport: false,
    };
    const TEAM = {
      maxPersonalTokens: 100,
      maxWebhooks: 50,
      auditDays: 365,
      approvals: true,
      webhooks: true,
      scopedConnections: true,
      auditExport: true,
    };

    it("resolves per plan, from the default and from grants", async () => {
      await reset(owner);
      expect(agentKeys(await getEntitlements(owner.id))).toEqual(FREE);
      const cases: Array<[PlanId, typeof FREE]> = [
        ["pro", PRO],
        ["team", TEAM],
        ["comp", PRO],
        ["partner", PRO],
        // Legacy gets every new feature, audit export included.
        ["legacy", { ...PRO, auditExport: true }],
      ];
      for (const [plan, expected] of cases) {
        await reset(owner);
        await grant(owner.id, plan);
        const ent = await getEntitlements(owner.id);
        expect(ent.plan).toBe(plan);
        expect(agentKeys(ent), plan).toEqual(expected);
      }
    });

    it("resolves from a Pro or Team subscription, and drops on lapse", async () => {
      await reset(owner);
      await addSubscription(owner.id, "active", { plan: "pro" });
      expect(agentKeys(await getEntitlements(owner.id))).toEqual(PRO);
      await reset(owner);
      await addSubscription(owner.id, "active", { plan: "team" });
      expect(agentKeys(await getEntitlements(owner.id))).toEqual(TEAM);
      await reset(owner);
      await addSubscription(owner.id, "canceled", { plan: "team" });
      expect(agentKeys(await getEntitlements(owner.id))).toEqual(FREE);
    });

    it("lets overrides raise, lower, and lift each key", async () => {
      await reset(owner);
      await override(owner.id, "maxPersonalTokens", 3);
      await override(owner.id, "maxWebhooks", null);
      await override(owner.id, "auditDays", 30);
      await override(owner.id, "approvals", 1);
      await override(owner.id, "webhooks", 1);
      await override(owner.id, "scopedConnections", 1);
      await override(owner.id, "auditExport", 1);
      expect(agentKeys(await getEntitlements(owner.id))).toEqual({
        maxPersonalTokens: 3,
        maxWebhooks: null,
        auditDays: 30,
        approvals: true,
        webhooks: true,
        scopedConnections: true,
        auditExport: true,
      });

      // On top of a grant: overrides win, both ways.
      await reset(owner);
      await grant(owner.id, "team");
      await override(owner.id, "maxWebhooks", 0);
      await override(owner.id, "auditExport", 0);
      await override(owner.id, "approvals", 0);
      const ent = await getEntitlements(owner.id);
      expect(ent.maxWebhooks).toBe(0);
      expect(ent.auditExport).toBe(false);
      expect(ent.approvals).toBe(false);
      expect(ent.maxPersonalTokens).toBe(100);
    });

    it("ignores an expired override of a new key", async () => {
      await reset(owner);
      await override(owner.id, "maxPersonalTokens", 50, {
        expiresAt: new Date(Date.now() - DAY),
      });
      await override(owner.id, "webhooks", 1, {
        expiresAt: new Date(Date.now() - DAY),
      });
      const ent = await getEntitlements(owner.id);
      expect(ent.maxPersonalTokens).toBe(1);
      expect(ent.webhooks).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  describe("daily quotas", () => {
    it("caps documents created per day", async () => {
      await reset(other);
      // Earlier tests may have created today; count from the current total.
      await override(other.id, "create", 0);
      await expectToolError(publish(other), "quota_exceeded", "daily limit");
      await override(other.id, "create", null);
      await publish(other);
    });

    it("caps updates per day, but identical content is free", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      const doc = await publish(owner);
      await override(owner.id, "update", 0);
      // Dedup: no write, so no quota.
      await updateDocument({
        author: human(owner),
        documentId: doc.id,
        markdown: "content",
      });
      await expectToolError(
        updateDocument({
          author: human(owner),
          documentId: doc.id,
          markdown: "changed",
        }),
        "quota_exceeded",
      );
    });

    it("caps comments received per day, on the owner's plan", async () => {
      await reset(owner, other);
      await override(owner.id, "create", null);
      const doc = await publish(owner);
      await addMemberByHandle(owner.id, doc.id, other.handle, "commenter");
      await override(owner.id, "comment", 0);
      await expectToolError(
        createComment({
          author: human(other),
          documentId: doc.id,
          body: "hi",
        }),
        "quota_exceeded",
        "comments today",
      );
      // The commenter's own plan doesn't matter.
      await grant(other.id, "pro");
      await expectToolError(
        createComment({
          author: human(other),
          documentId: doc.id,
          body: "hi",
        }),
        "quota_exceeded",
      );
      await override(owner.id, "comment", null);
      await createComment({
        author: human(other),
        documentId: doc.id,
        body: "hi",
      });
    });
  });

  // -------------------------------------------------------------------------
  describe("documents and storage", () => {
    it("caps live documents, and deleted ones free a slot", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      const { liveDocs } = await storageUsage(owner.id);
      await override(owner.id, "maxLiveDocuments", liveDocs + 1);
      const doc = await publish(owner);
      await expectToolError(publish(owner), "quota_exceeded", "documents");
      await db
        .update(documents)
        .set({ deletedAt: new Date() })
        .where(eq(documents.id, doc.id));
      await publish(owner);
    });

    it("caps storage, but lets an over-limit owner shrink documents", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      await override(owner.id, "update", null);
      const doc = await publish(owner, { markdown: "x".repeat(2000) });
      const { totalBytes } = await storageUsage(owner.id);
      await override(owner.id, "maxTotalBytes", totalBytes + 100);

      await expectToolError(
        publish(owner, { markdown: "y".repeat(200) }),
        "quota_exceeded",
        "storage limit",
      );
      await expectToolError(
        updateDocument({
          author: human(owner),
          documentId: doc.id,
          markdown: "x".repeat(2200),
        }),
        "quota_exceeded",
      );
      // Now below the old total: put them over the limit, then shrink.
      await override(owner.id, "maxTotalBytes", totalBytes - 500);
      const shrunk = await updateDocument({
        author: human(owner),
        documentId: doc.id,
        markdown: "x".repeat(100),
      });
      expect(shrunk.revision).toBe(2);
    });

    it("counts storage against the owner, not an editor writing to it", async () => {
      await reset(owner, other);
      await override(owner.id, "create", null);
      const doc = await publish(owner);
      await addMemberByHandle(owner.id, doc.id, other.handle, "editor");
      await grant(other.id, "pro");
      await override(owner.id, "update", 0);
      await expectToolError(
        updateDocument({
          author: human(other),
          documentId: doc.id,
          markdown: "editor change",
        }),
        "quota_exceeded",
      );
    });
  });

  // -------------------------------------------------------------------------
  describe("projects and directories", () => {
    it("Free has only its Default project", async () => {
      await reset(helpers[0]);
      await getOrCreateDefaultProject(helpers[0].id);
      await expectToolError(
        createProject(helpers[0].id, "Second"),
        "quota_exceeded",
        "1 project,",
      );
    });

    it("Pro allows more, and null means unlimited", async () => {
      await reset(helpers[0]);
      await grant(helpers[0].id, "pro");
      await createProject(helpers[0].id, "Pro project");
      await reset(helpers[0]);
      await override(helpers[0].id, "maxProjects", null);
      await createProject(helpers[0].id, "Unlimited project");
    });

    it("caps directories per project", async () => {
      await reset(helpers[0]);
      const project = await getOrCreateDefaultProject(helpers[0].id);
      await override(helpers[0].id, "maxDirectoriesPerProject", 1);
      await createDirectory(helpers[0].id, project.id, null, "one");
      await expectToolError(
        createDirectory(helpers[0].id, project.id, null, "two"),
        "quota_exceeded",
      );
    });

    it("caps collaborators per project, without counting the owner", async () => {
      await reset(helpers[1]);
      const project = await getOrCreateDefaultProject(helpers[1].id);
      await override(helpers[1].id, "maxProjectMembers", 2);
      await addProjectMemberByHandle(
        helpers[1].id,
        project.id,
        helpers[2].handle,
        "viewer",
      );
      await addProjectMemberByHandle(
        helpers[1].id,
        project.id,
        helpers[3].handle,
        "viewer",
      );
      await expectToolError(
        addProjectMemberByHandle(
          helpers[1].id,
          project.id,
          helpers[4].handle,
          "viewer",
        ),
        "quota_exceeded",
        "2 collaborators",
      );
      // At the cap, existing members can still change role, both ways in.
      await changeProjectMemberRole(
        helpers[1].id,
        project.id,
        helpers[2].id,
        "editor",
      );
      await addProjectMemberByHandle(
        helpers[1].id,
        project.id,
        helpers[3].handle,
        "commenter",
      );
    });

    it("Free projects take exactly 3 collaborators", async () => {
      await reset(helpers[1]);
      await grant(helpers[1].id, "free");
      const ent = await getEntitlements(helpers[1].id);
      expect(ent.maxProjectMembers).toBe(3);
    });
  });

  // -------------------------------------------------------------------------
  describe("document collaborators and invites", () => {
    it("allows 5 collaborators plus the owner on Free", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      const doc = await publish(owner);
      const extra = await createUsers("plc", 6);
      all.push(...extra);
      for (const u of extra.slice(0, 5)) {
        await addMemberByHandle(owner.id, doc.id, u.handle, "viewer");
      }
      await expectToolError(
        addMemberByHandle(owner.id, doc.id, extra[5].handle, "viewer"),
        "quota_exceeded",
        "5 collaborators",
      );
      // Role changes at the cap are fine, through either path.
      await changeMemberRole(owner.id, doc.id, extra[0].id, "editor");
      await addMemberByHandle(owner.id, doc.id, extra[1].handle, "commenter");
    });

    it("blocks accepting an invite when the document is full, and keeps it usable", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      await override(owner.id, "maxDocumentMembers", 1);
      const doc = await publish(owner);
      const { inviteUrl } = await createInvite(
        owner.id,
        doc.id,
        `late-${helpers[2].email}`,
        "viewer",
      );
      // An invite is pending, so a direct add is refused…
      await expectToolError(
        addMemberByHandle(owner.id, doc.id, helpers[3].handle, "viewer"),
        "quota_exceeded",
      );
      // …and if the cap drops to zero, accepting is refused too.
      await override(owner.id, "maxDocumentMembers", 0);
      const token = inviteUrl.split("/invite/")[1];
      const refused = await acceptInvite(helpers[2].id, token);
      expect(refused.ok).toBe(false);
      // The invite wasn't consumed: raise the cap and it works.
      await override(owner.id, "maxDocumentMembers", 1);
      const accepted = await acceptInvite(helpers[2].id, token);
      expect(accepted.ok).toBe(true);
    });

    it("skips invites to full documents when someone signs up", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      await override(owner.id, "maxDocumentMembers", 1);
      const doc = await publish(owner);
      const email = `signup-${helpers[4].email}`;
      await createInvite(owner.id, doc.id, email, "viewer");
      await override(owner.id, "maxDocumentMembers", 0);
      await claimPendingInvites(helpers[4].id, email);
      const invite = await db.query.documentInvites.findFirst({
        where: and(
          eq(documentInvites.documentId, doc.id),
          eq(documentInvites.email, email),
        ),
      });
      expect(invite?.acceptedAt).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  describe("private documents", () => {
    it("Free can't create or switch to private", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      await expectToolError(
        publish(owner, { visibility: "private" }),
        "forbidden",
      );
      const doc = await publish(owner);
      await expectToolError(
        updateDocument({
          author: human(owner),
          documentId: doc.id,
          visibility: "private",
        }),
        "forbidden",
      );
    });

    it("after a lapse: read-only for owner and editors, never made public", async () => {
      await reset(owner, other);
      await override(owner.id, "create", null);
      await grant(owner.id, "pro");
      const doc = await publish(owner, { visibility: "private" });
      await addMemberByHandle(owner.id, doc.id, other.handle, "editor");
      await reset(owner);
      await override(owner.id, "create", null);

      for (const writer of [owner, other]) {
        await expectToolError(
          updateDocument({
            author: human(writer),
            documentId: doc.id,
            markdown: "edit",
          }),
          "forbidden",
          "read-only",
        );
      }
      const after = await db.query.documents.findFirst({
        where: eq(documents.id, doc.id),
      });
      expect(after?.visibility).toBe("private");
      expect(after?.deletedAt).toBeNull();
    });

    it("an active subscription restores editing", async () => {
      await reset(owner);
      await override(owner.id, "create", null);
      await grant(owner.id, "pro");
      const doc = await publish(owner, { visibility: "private" });
      await reset(owner);
      await addSubscription(owner.id, "active");
      const updated = await updateDocument({
        author: human(owner),
        documentId: doc.id,
        markdown: "back",
      });
      expect(updated.revision).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  describe("ownership transfer", () => {
    it("refuses a private document to a recipient without private docs", async () => {
      await reset(owner, other);
      await grant(owner.id, "pro");
      const doc = await publish(owner, { visibility: "private" });
      await addMemberByHandle(owner.id, doc.id, other.handle, "editor");
      await expectToolError(
        transferOwnership(owner.id, doc.id, other.id),
        "forbidden",
        "private",
      );
      await grant(other.id, "pro");
      await transferOwnership(owner.id, doc.id, other.id);
    });

    it("refuses a recipient at their document or storage limit", async () => {
      await reset(owner, helpers[5]);
      await override(owner.id, "create", null);
      const doc = await publish(owner);
      const { liveDocs } = await storageUsage(helpers[5].id);
      await override(helpers[5].id, "maxLiveDocuments", liveDocs);
      await expectToolError(
        transferOwnership(owner.id, doc.id, helpers[5].id),
        "quota_exceeded",
      );
      await clearOverrides(helpers[5].id);
      await override(helpers[5].id, "maxTotalBytes", 0);
      await expectToolError(
        transferOwnership(owner.id, doc.id, helpers[5].id),
        "quota_exceeded",
      );
      await clearOverrides(helpers[5].id);
      await transferOwnership(owner.id, doc.id, helpers[5].id);
    });
  });
});
