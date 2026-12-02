// Approvals against the dev database: opt-in only, documents with approvals
// off untouched, the approvals entitlement on every plan (with grants,
// overrides and lapse), the approve capability by role, state transitions,
// the reset on a new revision, opt-out, and the page's no-JS form route.
// Webhook delivery is stubbed (setWebhookRuntime) so nothing leaves the
// machine. Runs only when DATABASE_URL is set.
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PLANS, type PlanId } from "@/ee/lib/plans";
import { db } from "@/lib/db/client";
import { approvals, documents } from "@/lib/db/schema";
import { createDocument, updateDocument } from "@/lib/documents";
import { UPGRADE_URL } from "@/lib/entitlements";
import { addMemberByHandle } from "@/lib/members";
import {
  disableReview,
  getReviewState,
  recordReviewDecision,
  requestReview,
} from "@/lib/reviews";
import {
  cleanupUsers,
  clearGrants,
  createUsers,
  expectToolError,
  grant,
  must,
  override,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";
import { setWebhookRuntime } from "@/lib/webhooks";

// The form route reads the signed-in viewer from Clerk; here it's whoever
// the test says.
const viewer = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@/lib/viewer", () => ({
  getViewerUserId: async () => viewer.id,
}));
const { POST: reviewPOST } = await import("@/app/api/review/route");

const run = runIntegration ? describe : describe.skip;

const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

let all: TestUser[] = [];
let owner: TestUser; // Pro
let editor: TestUser;
let commenter: TestUser; // Free: reviewers never pay
let viewerUser: TestUser;
let stranger: TestUser;
let restore: () => void = () => {};
const scheduled: Promise<void>[] = [];

async function newDoc(
  u: TestUser,
  opts: { visibility?: "public" | "private" } = {},
) {
  const { document } = await createDocument({
    author: human(u),
    title: `Review ${Math.random().toString(36).slice(2, 7)}`,
    markdown: "v1",
    visibility: opts.visibility,
  });
  return document;
}

// A document of the owner's with every role invited.
async function sharedDoc(u: TestUser = owner) {
  const doc = await newDoc(u, { visibility: "private" });
  await addMemberByHandle(u.id, doc.id, editor.handle, "editor");
  await addMemberByHandle(u.id, doc.id, commenter.handle, "commenter");
  await addMemberByHandle(u.id, doc.id, viewerUser.handle, "viewer");
  return doc;
}

async function row(id: string) {
  return must(
    await db.query.documents.findFirst({ where: eq(documents.id, id) }),
    "document",
  );
}

async function revise(u: TestUser, id: string, markdown: string) {
  return updateDocument({ author: human(u), documentId: id, markdown });
}

async function approvalRows(id: string) {
  return db.select().from(approvals).where(eq(approvals.documentId, id));
}

run("approvals (integration)", () => {
  beforeAll(async () => {
    restore = setWebhookRuntime({
      schedule: (task) => {
        scheduled.push(task());
      },
      transport: async () => {
        throw new Error("no real deliveries in tests");
      },
    });
    [owner, editor, commenter, viewerUser, stranger] = await createUsers(
      "rv",
      5,
    );
    all = [owner, editor, commenter, viewerUser, stranger];
    await grant(owner.id, "pro");
  });

  afterAll(async () => {
    await Promise.all(scheduled);
    restore();
    await cleanupUsers(all.map((u) => u.id));
  });

  afterEach(async () => {
    await Promise.all(scheduled.splice(0));
    viewer.id = null;
  });

  // -------------------------------------------------------------------------
  describe("documents with approvals off", () => {
    it("start off, and revisions, comments and reads leave them exactly as they were", async () => {
      const doc = await sharedDoc();
      expect(doc.reviewState).toBeNull();
      await revise(owner, doc.id, "v2");
      await updateDocument({
        author: human(owner),
        documentId: doc.id,
        title: "Renamed",
      });
      const after = await row(doc.id);
      expect(after.reviewState).toBeNull();
      expect(after.reviewRevision).toBeNull();
      expect(await approvalRows(doc.id)).toHaveLength(0);
      const state = await getReviewState(owner.id, doc.id);
      expect(state).toMatchObject({ enabled: false, headRevision: 3 });
    });

    it("refuse decisions, without turning anything on", async () => {
      const doc = await sharedDoc();
      for (const u of [owner, editor, commenter]) {
        await expectToolError(
          recordReviewDecision({
            reviewer: human(u),
            documentId: doc.id,
            decision: "approved",
          }),
          "invalid_input",
          "not enabled",
        );
      }
      expect((await row(doc.id)).reviewState).toBeNull();
      expect(await approvalRows(doc.id)).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  describe("the approvals entitlement gates opting in", () => {
    it("the catalogue matches the decided matrix", () => {
      for (const plan of Object.keys(PLANS) as PlanId[]) {
        expect(PLANS[plan].features.approvals).toBe(plan !== "free");
      }
    });

    it("Free cannot turn approvals on; the error carries the upgrade link", async () => {
      const [free] = await createUsers("rvfree", 1);
      all.push(free);
      const doc = await newDoc(free);
      await expectToolError(
        requestReview({ requester: human(free), documentId: doc.id }),
        "forbidden",
        UPGRADE_URL,
      );
      expect((await row(doc.id)).reviewState).toBeNull();
    });

    for (const plan of ["pro", "team", "comp", "legacy", "partner"] as const) {
      it(`${plan} can turn approvals on`, async () => {
        const [u] = await createUsers(`rv${plan}`, 1);
        all.push(u);
        await grant(u.id, plan);
        const doc = await newDoc(u);
        const updated = await requestReview({
          requester: human(u),
          documentId: doc.id,
        });
        expect(updated.reviewState).toBe("in_review");
        expect(updated.reviewRevision).toBe(1);
      });
    }

    it("overrides switch it either way", async () => {
      const [free, pro] = await createUsers("rvov", 2);
      all.push(free, pro);
      await override(free.id, "approvals", 1);
      const freeDoc = await newDoc(free);
      await requestReview({ requester: human(free), documentId: freeDoc.id });
      expect((await row(freeDoc.id)).reviewState).toBe("in_review");

      await grant(pro.id, "pro");
      await override(pro.id, "approvals", 0);
      const proDoc = await newDoc(pro);
      await expectToolError(
        requestReview({ requester: human(pro), documentId: proDoc.id }),
        "forbidden",
      );
    });

    it("the owner's plan decides, not the editor's", async () => {
      const [freeOwner, proEditor] = await createUsers("rvwho", 2);
      all.push(freeOwner, proEditor);
      await grant(proEditor.id, "pro");
      const doc = await newDoc(freeOwner);
      await addMemberByHandle(freeOwner.id, doc.id, proEditor.handle, "editor");
      await expectToolError(
        requestReview({ requester: human(proEditor), documentId: doc.id }),
        "forbidden",
      );
    });
  });

  // -------------------------------------------------------------------------
  describe("who may do what", () => {
    it("owners and editors request review; commenters, viewers and outsiders can't", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(editor), documentId: doc.id });
      expect((await row(doc.id)).reviewState).toBe("in_review");
      await requestReview({ requester: human(owner), documentId: doc.id });
      for (const u of [commenter, viewerUser]) {
        await expectToolError(
          requestReview({ requester: human(u), documentId: doc.id }),
          "forbidden",
        );
      }
      await expectToolError(
        requestReview({ requester: human(stranger), documentId: doc.id }),
        "not_found",
      );
    });

    it("owner, editor and commenter approve — the commenter on a Free plan; viewers and outsiders can't", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      for (const u of [owner, editor, commenter]) {
        const out = await recordReviewDecision({
          reviewer: human(u),
          documentId: doc.id,
          decision: "approved",
        });
        expect(out.state).toBe("approved");
      }
      await expectToolError(
        recordReviewDecision({
          reviewer: human(viewerUser),
          documentId: doc.id,
          decision: "approved",
        }),
        "forbidden",
      );
      await expectToolError(
        recordReviewDecision({
          reviewer: human(stranger),
          documentId: doc.id,
          decision: "approved",
        }),
        "not_found",
      );
      const rows = await approvalRows(doc.id);
      expect(rows.map((r) => r.reviewerId).sort()).toEqual(
        [owner.id, editor.id, commenter.id].sort(),
      );
    });

    it("a public link grants neither approving nor seeing the review state", async () => {
      const doc = await newDoc(owner, { visibility: "public" });
      await requestReview({ requester: human(owner), documentId: doc.id });
      await expectToolError(
        recordReviewDecision({
          reviewer: human(stranger),
          documentId: doc.id,
          decision: "approved",
        }),
        "forbidden",
      );
      await expectToolError(getReviewState(stranger.id, doc.id), "forbidden");
      await expectToolError(getReviewState(null, doc.id), "forbidden");
    });

    it("every member, viewers included, can see the state", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      for (const u of [owner, editor, commenter, viewerUser]) {
        expect(await getReviewState(u.id, doc.id)).toMatchObject({
          enabled: true,
          state: "in_review",
        });
      }
      await expectToolError(getReviewState(stranger.id, doc.id), "not_found");
    });

    it("only the owner turns approvals off", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      for (const u of [editor, commenter, viewerUser]) {
        await expectToolError(
          disableReview({ userId: u.id, documentId: doc.id }),
          "forbidden",
        );
      }
      await disableReview({ userId: owner.id, documentId: doc.id });
      expect((await row(doc.id)).reviewState).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  describe("states", () => {
    it("in review → approved → changes requested, each bound to the revision and recorded", async () => {
      const doc = await sharedDoc();
      await revise(owner, doc.id, "v2");
      await requestReview({ requester: human(owner), documentId: doc.id });
      expect(await row(doc.id)).toMatchObject({
        reviewState: "in_review",
        reviewRevision: 2,
      });
      await recordReviewDecision({
        reviewer: human(commenter),
        documentId: doc.id,
        decision: "approved",
        revision: 2,
      });
      expect((await row(doc.id)).reviewState).toBe("approved");
      await recordReviewDecision({
        reviewer: human(editor),
        documentId: doc.id,
        decision: "changes_requested",
        note: "  Tighten the intro.  ",
      });
      expect((await row(doc.id)).reviewState).toBe("changes_requested");
      const state = await getReviewState(owner.id, doc.id);
      expect(
        state.decisions.map((d) => [d.decision, d.revision, d.note]),
      ).toEqual([
        ["changes_requested", 2, "Tighten the intro."],
        ["approved", 2, null],
      ]);
    });

    it("request changes needs a note", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      await expectToolError(
        recordReviewDecision({
          reviewer: human(commenter),
          documentId: doc.id,
          decision: "changes_requested",
          note: "   ",
        }),
        "invalid_input",
      );
      expect(await approvalRows(doc.id)).toHaveLength(0);
    });

    it("a decision on a revision that's no longer current is refused and not recorded", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      await revise(owner, doc.id, "v2");
      const err = await expectToolError(
        recordReviewDecision({
          reviewer: human(commenter),
          documentId: doc.id,
          decision: "approved",
          revision: 1,
        }),
        "revision_conflict",
      );
      expect(err.extra.current_revision).toBe(2);
      expect(await approvalRows(doc.id)).toHaveLength(0);
      expect((await row(doc.id)).reviewState).toBe("in_review");
    });

    it("a new revision resets an approved document to in review at that revision", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      await recordReviewDecision({
        reviewer: human(commenter),
        documentId: doc.id,
        decision: "approved",
      });
      await revise(editor, doc.id, "v2");
      expect(await row(doc.id)).toMatchObject({
        reviewState: "in_review",
        reviewRevision: 2,
      });
      // Changes requested resets the same way, and so does a title-only
      // revision.
      await recordReviewDecision({
        reviewer: human(commenter),
        documentId: doc.id,
        decision: "changes_requested",
        note: "Again",
      });
      await updateDocument({
        author: human(owner),
        documentId: doc.id,
        title: "New title",
      });
      expect(await row(doc.id)).toMatchObject({
        reviewState: "in_review",
        reviewRevision: 3,
      });
    });

    it("identical content is not a revision and resets nothing", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      await recordReviewDecision({
        reviewer: human(commenter),
        documentId: doc.id,
        decision: "approved",
      });
      const out = await revise(owner, doc.id, "v1");
      expect(out.deduped).toBe(true);
      expect(await row(doc.id)).toMatchObject({
        reviewState: "approved",
        reviewRevision: 1,
      });
    });

    it("opting out clears the state and keeps the history; later revisions leave it off", async () => {
      const doc = await sharedDoc();
      await requestReview({ requester: human(owner), documentId: doc.id });
      await recordReviewDecision({
        reviewer: human(commenter),
        documentId: doc.id,
        decision: "approved",
        note: "Fine",
      });
      await disableReview({ userId: owner.id, documentId: doc.id });
      await revise(owner, doc.id, "v2");
      expect(await row(doc.id)).toMatchObject({
        reviewState: null,
        reviewRevision: null,
      });
      expect(await approvalRows(doc.id)).toHaveLength(1);
      const state = await getReviewState(owner.id, doc.id);
      expect(state.enabled).toBe(false);
      expect(state.decisions.map((d) => d.note)).toEqual(["Fine"]);
      // And it can be turned on again.
      await requestReview({ requester: human(owner), documentId: doc.id });
      expect(await row(doc.id)).toMatchObject({
        reviewState: "in_review",
        reviewRevision: 2,
      });
    });
  });

  // -------------------------------------------------------------------------
  describe("lapse", () => {
    it("keeps state and history, starts no new cycle, and drops to draft on a new revision", async () => {
      const [u] = await createUsers("rvlapse", 1);
      all.push(u);
      await grant(u.id, "pro");
      const doc = await newDoc(u);
      await addMemberByHandle(u.id, doc.id, commenter.handle, "commenter");
      await requestReview({ requester: human(u), documentId: doc.id });
      await recordReviewDecision({
        reviewer: human(commenter),
        documentId: doc.id,
        decision: "approved",
      });

      await clearGrants(u.id);
      expect(await row(doc.id)).toMatchObject({
        reviewState: "approved",
        reviewRevision: 1,
      });
      expect(await approvalRows(doc.id)).toHaveLength(1);
      await expectToolError(
        requestReview({ requester: human(u), documentId: doc.id }),
        "forbidden",
        "new review cycle",
      );

      // The approval never stretches over new text.
      await revise(u, doc.id, "v2");
      expect(await row(doc.id)).toMatchObject({
        reviewState: "draft",
        reviewRevision: 2,
      });
      await expectToolError(
        recordReviewDecision({
          reviewer: human(commenter),
          documentId: doc.id,
          decision: "approved",
        }),
        "invalid_input",
        "not in review",
      );

      await grant(u.id, "pro");
      await requestReview({ requester: human(u), documentId: doc.id });
      expect((await row(doc.id)).reviewState).toBe("in_review");
    });
  });

  // -------------------------------------------------------------------------
  describe("the page's form route", () => {
    const post = (fields: Record<string, string>) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      return reviewPOST(
        new NextRequest("http://localhost/api/review", {
          method: "POST",
          body: form,
        }),
      );
    };
    const landing = (res: Response) => {
      expect(res.status).toBe(303);
      const url = new URL(must(res.headers.get("location")));
      return `${url.pathname}${url.search}`;
    };

    let doc: Awaited<ReturnType<typeof sharedDoc>>;
    beforeEach(async () => {
      doc = await sharedDoc();
    });

    it("asks a guest to sign in and changes nothing", async () => {
      const res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "request",
      });
      expect(landing(res)).toBe("/@x/y?review_error=signin");
      expect((await row(doc.id)).reviewState).toBeNull();
    });

    it("runs the whole cycle as plain form posts", async () => {
      viewer.id = editor.id;
      let res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "request",
      });
      expect(landing(res)).toBe("/@x/y?review=requested");

      viewer.id = commenter.id;
      res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "changes",
        revision: "1",
        note: "",
      });
      expect(landing(res)).toBe("/@x/y?review_error=note");
      res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "approve",
        revision: "1",
      });
      expect(landing(res)).toBe("/@x/y?review=approved");
      expect((await row(doc.id)).reviewState).toBe("approved");

      viewer.id = viewerUser.id;
      res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "approve",
        revision: "1",
      });
      expect(landing(res)).toBe("/@x/y?review_error=forbidden");

      viewer.id = owner.id;
      await revise(owner, doc.id, "v2");
      res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "approve",
        revision: "1",
      });
      expect(landing(res)).toBe("/@x/y?review_error=stale");

      res = await post({
        document_id: doc.id,
        back_to: "/@x/y",
        intent: "off",
      });
      expect(landing(res)).toBe("/@x/y?review=off");
      expect((await row(doc.id)).reviewState).toBeNull();
    });

    it("tells a lapsed owner it's the plan, and never redirects off-site", async () => {
      const [u] = await createUsers("rvroute", 1);
      all.push(u);
      const freeDoc = await newDoc(u);
      viewer.id = u.id;
      const res = await post({
        document_id: freeDoc.id,
        back_to: "//evil.example/x",
        intent: "request",
      });
      expect(landing(res)).toBe("/?review_error=plan");
    });
  });
});
