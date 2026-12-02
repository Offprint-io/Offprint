// The Pro features' edge cases against the dev database: version history
// retention, clean URLs, share links (including the unlock route), view
// counts, read receipts, and the admin grant/override functions. Runs only when
// DATABASE_URL is set.
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { POST as unlockPOST } from "@/app/s/[token]/unlock/route";
import {
  clearLimitOverride,
  grantPlan,
  revokePlanGrant,
  setLimitOverride,
} from "@/ee/lib/plan-admin";
import { db } from "@/lib/db/client";
import { documents, planEvents, revisions, users } from "@/lib/db/schema";
import {
  createDocument,
  getDocumentContent,
  resolveByHandleAndSlug,
  setDocumentAddress,
  setDocumentVisibility,
  softDeleteDocument,
  updateDocument,
} from "@/lib/documents";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import { getEntitlements } from "@/lib/entitlements";
import { applyHistoryRetention, hiddenRevisionCount } from "@/lib/history";
import { addMemberByHandle } from "@/lib/members";
import { countReadReceipts, recordRead } from "@/lib/reads";
import {
  createShareLink,
  isUnlocked,
  listShareLinks,
  recordShareLinkUse,
  resolveShareLink,
  unlockCookieName,
} from "@/lib/share-links";
import {
  cleanupUsers,
  clearGrants,
  clearOverrides,
  createUsers,
  expectToolError,
  grant,
  must,
  override,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";
import { recordView, viewTotals } from "@/lib/views";

const run = runIntegration ? describe : describe.skip;

let pro: TestUser;
let free: TestUser;
let admin: TestUser;
let all: TestUser[];

const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

async function docWithRevisions(u: TestUser, count: number) {
  const { document } = await createDocument({
    author: human(u),
    title: `History ${Math.random().toString(36).slice(2, 7)}`,
    markdown: "v1",
  });
  for (let v = 2; v <= count; v++) {
    await updateDocument({
      author: human(u),
      documentId: document.id,
      markdown: `v${v}`,
    });
  }
  return document;
}

async function ageRevisions(documentId: string, ms: number) {
  await db
    .update(revisions)
    .set({ createdAt: new Date(Date.now() - ms) })
    .where(eq(revisions.documentId, documentId));
}

run("plan features (integration)", () => {
  beforeAll(async () => {
    [pro, free, admin] = await createUsers("pf", 3);
    all = [pro, free, admin];
    await grant(pro.id, "pro");
    await override(free.id, "create", null);
    await override(free.id, "update", null);
    await override(pro.id, "create", null);
    await override(pro.id, "update", null);
  });

  afterAll(async () => {
    await cleanupUsers(all.map((u) => u.id));
  });

  // -------------------------------------------------------------------------
  describe("version history", () => {
    it("keeps revisions within the newest N even when old", async () => {
      await override(free.id, "historyRevisions", 3);
      await override(free.id, "historyDays", 0);
      const doc = await docWithRevisions(free, 5);
      await ageRevisions(doc.id, 60_000);
      await applyHistoryRetention(free.id);
      expect(await hiddenRevisionCount(doc.id)).toBe(2);
      for (const r of [3, 4, 5]) {
        expect((await getDocumentContent(free.id, doc.id, r)).content).toBe(
          `v${r}`,
        );
      }
    });

    it("keeps recent revisions even outside the newest N", async () => {
      await override(free.id, "historyRevisions", 1);
      await override(free.id, "historyDays", 30);
      const doc = await docWithRevisions(free, 4);
      await applyHistoryRetention(free.id);
      expect(await hiddenRevisionCount(doc.id)).toBe(0);
      await ageRevisions(doc.id, 31 * 86400_000);
      await applyHistoryRetention(free.id);
      expect(await hiddenRevisionCount(doc.id)).toBe(3);
    });

    it("never hides the head revision", async () => {
      await override(free.id, "historyRevisions", 0);
      await override(free.id, "historyDays", 0);
      const doc = await docWithRevisions(free, 2);
      await ageRevisions(doc.id, 60_000);
      await applyHistoryRetention(free.id);
      expect((await getDocumentContent(free.id, doc.id)).content).toBe("v2");
      const head = await db.query.revisions.findFirst({
        where: eq(revisions.documentId, doc.id),
        orderBy: (r, { desc }) => desc(r.revision),
      });
      expect(head?.deletedAt).toBeNull();
    });

    it("tells agents why a hidden revision is unavailable", async () => {
      await override(free.id, "historyRevisions", 1);
      await override(free.id, "historyDays", 0);
      const doc = await docWithRevisions(free, 2);
      await ageRevisions(doc.id, 60_000);
      await applyHistoryRetention(free.id);
      await expectToolError(
        getDocumentContent(free.id, doc.id, 1),
        "not_found",
        "version history",
      );
    });

    it("keeps everything on Pro", async () => {
      const doc = await docWithRevisions(pro, 4);
      await ageRevisions(doc.id, 400 * 86400_000);
      const result = await applyHistoryRetention(pro.id);
      expect(result.hidden).toBe(0);
      expect(await hiddenRevisionCount(doc.id)).toBe(0);
    });

    it("an admin grant restores hidden history immediately", async () => {
      await clearOverrides(free.id);
      await override(free.id, "create", null);
      await override(free.id, "update", null);
      await override(free.id, "historyRevisions", 1);
      await override(free.id, "historyDays", 0);
      const doc = await docWithRevisions(free, 3);
      await ageRevisions(doc.id, 60_000);
      await applyHistoryRetention(free.id);
      expect(await hiddenRevisionCount(doc.id)).toBe(2);

      // Clearing the overrides through the admin path re-applies retention.
      await clearLimitOverride({
        userId: free.id,
        key: "historyRevisions",
        actorId: admin.id,
      });
      await clearLimitOverride({
        userId: free.id,
        key: "historyDays",
        actorId: admin.id,
      });
      await grantPlan({
        userId: free.id,
        plan: "pro",
        reason: "test",
        actorId: admin.id,
        expiresAt: null,
      });
      expect(await hiddenRevisionCount(doc.id)).toBe(0);
      await revokePlanGrant({ userId: free.id, actorId: admin.id });
    });
  });

  // -------------------------------------------------------------------------
  describe("admin plan changes", () => {
    it("records every grant and override change with its actor", async () => {
      await grantPlan({
        userId: free.id,
        plan: "comp",
        reason: "press",
        actorId: admin.id,
        expiresAt: null,
      });
      expect((await getEntitlements(free.id)).plan).toBe("comp");
      // Replacing a grant revokes the old one: still one live grant.
      await grantPlan({
        userId: free.id,
        plan: "partner",
        reason: "deal",
        actorId: admin.id,
        expiresAt: null,
      });
      expect((await getEntitlements(free.id)).plan).toBe("partner");
      await setLimitOverride({
        userId: free.id,
        key: "maxProjects",
        value: 9,
        reason: "test",
        actorId: admin.id,
        expiresAt: null,
      });
      expect((await getEntitlements(free.id)).maxProjects).toBe(9);
      await clearLimitOverride({
        userId: free.id,
        key: "maxProjects",
        actorId: admin.id,
      });
      await revokePlanGrant({ userId: free.id, actorId: admin.id });
      expect((await getEntitlements(free.id)).plan).toBe("free");

      const events = await db
        .select({ kind: planEvents.kind, actorId: planEvents.actorId })
        .from(planEvents)
        .where(eq(planEvents.userId, free.id))
        .orderBy(planEvents.createdAt);
      const recent = events.slice(-5);
      expect(recent.map((e) => e.kind)).toEqual([
        "grant_set",
        "grant_set",
        "override_set",
        "override_cleared",
        "grant_revoked",
      ]);
      expect(recent.every((e) => e.actorId === admin.id)).toBe(true);
    });

    it("grants and overrides the agent infrastructure keys", async () => {
      await grantPlan({
        userId: free.id,
        plan: "team",
        reason: "pilot",
        actorId: admin.id,
        expiresAt: null,
      });
      let ent = await getEntitlements(free.id);
      expect(ent.auditExport).toBe(true);
      expect(ent.maxWebhooks).toBe(50);

      // A limit and a feature, set and then cleared, through the admin path.
      await setLimitOverride({
        userId: free.id,
        key: "maxWebhooks",
        value: 2,
        reason: "abuse",
        actorId: admin.id,
        expiresAt: null,
      });
      await setLimitOverride({
        userId: free.id,
        key: "auditExport",
        value: 0,
        reason: "test",
        actorId: admin.id,
        expiresAt: null,
      });
      ent = await getEntitlements(free.id);
      expect(ent.maxWebhooks).toBe(2);
      expect(ent.auditExport).toBe(false);

      await clearLimitOverride({
        userId: free.id,
        key: "maxWebhooks",
        actorId: admin.id,
      });
      await clearLimitOverride({
        userId: free.id,
        key: "auditExport",
        actorId: admin.id,
      });
      ent = await getEntitlements(free.id);
      expect(ent.maxWebhooks).toBe(50);
      expect(ent.auditExport).toBe(true);

      await revokePlanGrant({ userId: free.id, actorId: admin.id });
      ent = await getEntitlements(free.id);
      expect(ent.maxWebhooks).toBe(0);
      expect(ent.scopedConnections).toBe(false);

      const events = await db
        .select({ kind: planEvents.kind, detail: planEvents.detail })
        .from(planEvents)
        .where(eq(planEvents.userId, free.id))
        .orderBy(planEvents.createdAt);
      expect(
        events
          .filter((e) => e.kind === "override_set")
          .slice(-2)
          .map((e) => (e.detail as { key: string }).key),
      ).toEqual(["maxWebhooks", "auditExport"]);
    });
  });

  // -------------------------------------------------------------------------
  describe("custom URLs: clean addresses and changing them", () => {
    it("Free cannot change a document's address at all", async () => {
      const { document } = await createDocument({
        author: human(free),
        title: "Rename me",
        markdown: "x",
      });
      for (const clean of [false, true]) {
        await expectToolError(
          setDocumentAddress({
            userId: free.id,
            documentId: document.id,
            slug: "new name",
            clean,
          }),
          "forbidden",
          "custom URLs",
        );
      }
      // Nothing moved: the published address still resolves, unredirected.
      const still = await resolveByHandleAndSlug(free.handle, document.slug);
      expect(still.document?.id).toBe(document.id);
      expect(still.redirect).toBeFalsy();
    });

    it("Pro renames a suffixed address, and the old one redirects", async () => {
      const { document } = await createDocument({
        author: human(pro),
        title: "Old name",
        markdown: "x",
      });
      const renamed = await setDocumentAddress({
        userId: pro.id,
        documentId: document.id,
        slug: "new name",
        clean: false,
      });
      expect(renamed.document.slug).toMatch(/^new-name-[0-9A-Za-z]{6}$/);
      expect(renamed.document.shortCode).toBe(document.shortCode);
      const old = await resolveByHandleAndSlug(pro.handle, document.slug);
      expect(old.redirect?.url).toBe(
        `/@${pro.handle}/${renamed.document.slug}`,
      );
    });

    it("a lapsed plan stops address changes, a grant restores them", async () => {
      const [lapsing] = await createUsers("pfa", 1);
      all.push(lapsing);
      await grant(lapsing.id, "pro");
      const { document } = await createDocument({
        author: human(lapsing),
        title: "Lapsing",
        markdown: "x",
      });
      await clearGrants(lapsing.id);
      await expectToolError(
        setDocumentAddress({
          userId: lapsing.id,
          documentId: document.id,
          slug: "after lapse",
          clean: false,
        }),
        "forbidden",
      );
      await grant(lapsing.id, "pro");
      const renamed = await setDocumentAddress({
        userId: lapsing.id,
        documentId: document.id,
        slug: "after lapse",
        clean: false,
      });
      expect(renamed.document.slug).toMatch(/^after-lapse-/);
    });

    it("an override switching the feature off stops address changes on Pro", async () => {
      const [limited] = await createUsers("pfo", 1);
      all.push(limited);
      await grant(limited.id, "pro");
      await override(limited.id, "cleanUrls", 0);
      const { document } = await createDocument({
        author: human(limited),
        title: "Pinned",
        markdown: "x",
      });
      await expectToolError(
        setDocumentAddress({
          userId: limited.id,
          documentId: document.id,
          slug: "moved",
          clean: false,
        }),
        "forbidden",
      );
    });

    it("only someone who can manage the document changes its address", async () => {
      const { document } = await createDocument({
        author: human(pro),
        title: "Managed",
        markdown: "x",
      });
      await expectToolError(
        setDocumentAddress({
          userId: free.id,
          documentId: document.id,
          slug: "hijack",
          clean: false,
        }),
        "forbidden",
      );
    });

    it("keeps a clean address working after the plan lapses", async () => {
      const [lapsing] = await createUsers("pfl", 1);
      all.push(lapsing);
      await grant(lapsing.id, "pro");
      const { document } = await createDocument({
        author: human(lapsing),
        title: "Keep me",
        markdown: "x",
        cleanUrl: true,
      });
      await clearGrants(lapsing.id);
      const resolved = await resolveByHandleAndSlug(lapsing.handle, "keep-me");
      expect(resolved.document?.id).toBe(document.id);
    });
  });

  // -------------------------------------------------------------------------
  describe("visibility from page settings", () => {
    it("Pro can make a document private and public again, as revisions", async () => {
      const { document } = await createDocument({
        author: human(pro),
        title: "Flip me",
        markdown: "x",
      });
      const priv = await setDocumentVisibility({
        userId: pro.id,
        documentId: document.id,
        visibility: "private",
      });
      expect(priv.document.visibility).toBe("private");
      const pub = await setDocumentVisibility({
        userId: pro.id,
        documentId: document.id,
        visibility: "public",
      });
      expect(pub.document.visibility).toBe("public");
      expect(pub.document.headRevision).toBe(3);
    });

    it("Free cannot make a document private", async () => {
      const { document } = await createDocument({
        author: human(free),
        title: "Stay public",
        markdown: "x",
      });
      await expectToolError(
        setDocumentVisibility({
          userId: free.id,
          documentId: document.id,
          visibility: "private",
        }),
        "forbidden",
      );
    });

    it("after a lapse, a private document can go public but saving private is a no-op", async () => {
      const [lapsing] = await createUsers("pfv", 1);
      all.push(lapsing);
      await grant(lapsing.id, "pro");
      const { document } = await createDocument({
        author: human(lapsing),
        title: "Lapsed",
        markdown: "x",
        visibility: "private",
      });
      await clearGrants(lapsing.id);
      const same = await setDocumentVisibility({
        userId: lapsing.id,
        documentId: document.id,
        visibility: "private",
      });
      expect(same.document.headRevision).toBe(1);
      const pub = await setDocumentVisibility({
        userId: lapsing.id,
        documentId: document.id,
        visibility: "public",
      });
      expect(pub.document.visibility).toBe("public");
    });

    it("only someone who can manage the document changes it", async () => {
      const { document } = await createDocument({
        author: human(pro),
        title: "Not yours",
        markdown: "x",
      });
      await expectToolError(
        setDocumentVisibility({
          userId: free.id,
          documentId: document.id,
          visibility: "private",
        }),
        "forbidden",
      );
    });
  });

  // -------------------------------------------------------------------------
  describe("share links", () => {
    async function proDoc(visibility: "public" | "private" = "private") {
      const { document } = await createDocument({
        author: human(pro),
        title: "Shared",
        markdown: "shared body",
        visibility,
      });
      return document;
    }

    it("rejects passwords shorter than 6 characters", async () => {
      const doc = await proDoc();
      await expectToolError(
        createShareLink({
          userId: pro.id,
          documentId: doc.id,
          expiry: "never",
          password: "abc",
        }),
        "invalid_input",
      );
    });

    it("sets expiry from the chosen period", async () => {
      const doc = await proDoc();
      await createShareLink({
        userId: pro.id,
        documentId: doc.id,
        expiry: "7d",
        label: "week",
      });
      const [link] = await listShareLinks(pro.id, doc.id);
      const days = (must(link.expiresAt).getTime() - Date.now()) / 86400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
      expect(link.label).toBe("week");
    });

    it("stops resolving for a deleted document or a suspended or unverified owner", async () => {
      const doc = await proDoc();
      const { token } = await createShareLink({
        userId: pro.id,
        documentId: doc.id,
        expiry: "never",
      });
      expect(await resolveShareLink(token)).not.toBeNull();

      await db
        .update(users)
        .set({ suspendedAt: new Date() })
        .where(eq(users.id, pro.id));
      expect(await resolveShareLink(token)).toBeNull();
      await db
        .update(users)
        .set({ suspendedAt: null, emailVerifiedAt: null })
        .where(eq(users.id, pro.id));
      expect(await resolveShareLink(token)).toBeNull();
      await db
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, pro.id));
      expect(await resolveShareLink(token)).not.toBeNull();

      await softDeleteDocument(pro.id, doc.id);
      expect(await resolveShareLink(token)).toBeNull();
    });

    it("counts uses", async () => {
      const doc = await proDoc();
      const { token } = await createShareLink({
        userId: pro.id,
        documentId: doc.id,
        expiry: "never",
      });
      const resolved = await resolveShareLink(token);
      await recordShareLinkUse(must(resolved).link.id);
      await recordShareLinkUse(must(resolved).link.id);
      const [link] = await listShareLinks(pro.id, doc.id);
      expect(link.uses).toBe(2);
      expect(link.lastUsedAt).not.toBeNull();
    });

    it("unlock route: wrong password redirects back, right one sets a scoped cookie", async () => {
      const doc = await proDoc();
      const { token } = await createShareLink({
        userId: pro.id,
        documentId: doc.id,
        expiry: "never",
        password: "correct-horse",
      });
      const post = (password: string) => {
        const body = new URLSearchParams({ password });
        return unlockPOST(
          new NextRequest(`http://localhost/s/${token}/unlock`, {
            method: "POST",
            body,
            headers: { "content-type": "application/x-www-form-urlencoded" },
          }),
          { params: Promise.resolve({ token }) },
        );
      };

      const wrong = await post("nope-nope");
      expect(wrong.status).toBe(303);
      expect(wrong.headers.get("location")).toContain("?wrong=1");
      expect(wrong.headers.get("set-cookie")).toBeNull();

      const right = await post("correct-horse");
      expect(right.status).toBe(303);
      expect(right.headers.get("location")).toMatch(new RegExp(`/s/${token}$`));
      const resolved = must(await resolveShareLink(token));
      const cookie = right.cookies.get(unlockCookieName(resolved.link.id));
      expect(cookie?.path).toBe(`/s/${token}`);
      expect(cookie?.httpOnly).toBe(true);
      expect(isUnlocked(resolved.link, cookie?.value)).toBe(true);
      // A cookie from another link doesn't unlock this one.
      expect(isUnlocked(resolved.link, "forged")).toBe(false);
    });

    it("unlock route on a dead link just redirects, with no cookie", async () => {
      const res = await unlockPOST(
        new NextRequest("http://localhost/s/dead/unlock", {
          method: "POST",
          body: new URLSearchParams({ password: "whatever" }),
          headers: { "content-type": "application/x-www-form-urlencoded" },
        }),
        { params: Promise.resolve({ token: "dead" }) },
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("set-cookie")).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  describe("view counts", () => {
    it("adds up per day, with 30-day and all-time totals", async () => {
      const { document } = await createDocument({
        author: human(pro),
        title: "Viewed",
        markdown: "x",
      });
      expect(await viewTotals(document.id)).toEqual({ allTime: 0, last30: 0 });
      await recordView(document.id);
      await recordView(document.id);
      await recordView(document.id);
      expect(await viewTotals(document.id)).toEqual({ allTime: 3, last30: 3 });

      // Old views count all-time but not in the 30-day window.
      await db.execute(
        (await import("drizzle-orm"))
          .sql`insert into document_views (document_id, day, views) values (${document.id}, (current_date - 60), 5)`,
      );
      expect(await viewTotals(document.id)).toEqual({ allTime: 8, last30: 3 });
    });

    it("are removed with the document", async () => {
      const { document } = await createDocument({
        author: human(pro),
        title: "Gone",
        markdown: "x",
      });
      await recordView(document.id);
      await db.delete(documents).where(eq(documents.id, document.id));
      expect(await viewTotals(document.id)).toEqual({ allTime: 0, last30: 0 });
    });
  });

  // -------------------------------------------------------------------------
  describe("read receipts", () => {
    // lib/email.ts suppresses sends under vitest and records them instead, so
    // there is no fetch to stub — just read the outbox. A key still has to be
    // present, or the send reports "skipped" and never reaches the outbox.
    const realKey = process.env.RESEND_API_KEY;
    beforeAll(() => {
      process.env.RESEND_API_KEY = "test-key";
    });
    afterEach(() => {
      resetEmailOutbox();
    });
    afterAll(() => {
      if (realKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = realKey;
    });

    const mailed = () => emailOutbox();
    const opened = () => mailed().filter((m) => m.kind === "opened");

    async function sharedDoc(owner: TestUser) {
      const { document } = await createDocument({
        author: human(owner),
        title: `Receipts ${Math.random().toString(36).slice(2, 7)}`,
        markdown: "x",
      });
      await addMemberByHandle(owner.id, document.id, admin.handle, "viewer");
      return document;
    }

    it("is a Pro feature, and an override can switch it either way", async () => {
      expect((await getEntitlements(free.id)).readReceipts).toBe(false);
      expect((await getEntitlements(pro.id)).readReceipts).toBe(true);
      const [limited, lifted] = await createUsers("pfr", 2);
      all.push(limited, lifted);
      await grant(limited.id, "pro");
      await override(limited.id, "readReceipts", 0);
      await override(lifted.id, "readReceipts", 1);
      expect((await getEntitlements(limited.id)).readReceipts).toBe(false);
      expect((await getEntitlements(lifted.id)).readReceipts).toBe(true);
    });

    it("Free cannot create a link for named people", async () => {
      const { document } = await createDocument({
        author: human(free),
        title: "Named",
        markdown: "x",
      });
      await expectToolError(
        createShareLink({
          userId: free.id,
          documentId: document.id,
          expiry: "never",
          invitees: ["dana@test.invalid"],
        }),
        "forbidden",
      );
    });

    it("Pro: the owner is emailed on each reader's first open only", async () => {
      const doc = await sharedDoc(pro);
      await recordRead(doc.id, { userId: admin.id });
      await recordRead(doc.id, { userId: admin.id });
      expect(opened()).toHaveLength(1);
      expect(opened()[0].to).toEqual([pro.email]);
      expect(opened()[0].subject).toContain(doc.title);
    });

    it("Free: opens are recorded but no email goes out", async () => {
      const doc = await sharedDoc(free);
      await recordRead(doc.id, { userId: admin.id });
      expect(opened()).toHaveLength(0);
      // Kept on every plan, so upgrading shows who already read it.
      expect(await countReadReceipts(doc.id)).toBe(1);
    });

    it("a lapsed plan stops the email, a grant restores it", async () => {
      const [lapsing] = await createUsers("pfl", 1);
      all.push(lapsing);
      await grant(lapsing.id, "pro");
      const doc = await sharedDoc(lapsing);
      await clearGrants(lapsing.id);
      await recordRead(doc.id, { userId: admin.id });
      expect(opened()).toHaveLength(0);

      await grant(lapsing.id, "pro");
      const [reader] = await createUsers("pflr", 1);
      all.push(reader);
      await addMemberByHandle(lapsing.id, doc.id, reader.handle, "viewer");
      await recordRead(doc.id, { userId: reader.id });
      expect(opened()).toHaveLength(1);
      expect(await countReadReceipts(doc.id)).toBe(2);
    });

    it("an override switching the feature off stops the email on Pro", async () => {
      const [limited] = await createUsers("pfro", 1);
      all.push(limited);
      await grant(limited.id, "pro");
      await override(limited.id, "readReceipts", 0);
      const doc = await sharedDoc(limited);
      await recordRead(doc.id, { userId: admin.id });
      expect(opened()).toHaveLength(0);
    });

    it("Pro: a named reader's link invitation is emailed", async () => {
      const doc = await sharedDoc(pro);
      const { invites } = await createShareLink({
        userId: pro.id,
        documentId: doc.id,
        expiry: "never",
        invitees: ["dana@test.invalid"],
      });
      expect(invites[0].emailSent).toBe(true);
      expect(mailed().map((m) => m.to)).toEqual([["dana@test.invalid"]]);
    });
  });
});
