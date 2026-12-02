// Revise-and-diff against the dev database: the per-member last-seen
// revision, and the review-request email (who gets it, who never does, and
// that its link opens the changes since the recipient last looked). Email
// goes to the suppressed outbox, so nothing leaves the machine. Runs only when
// DATABASE_URL is set.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { documentLastSeen } from "@/lib/db/schema";
import { createDocument, updateDocument } from "@/lib/documents";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import { getLastSeenRevision, recordSeenRevision } from "@/lib/last-seen";
import { addMemberByHandle } from "@/lib/members";
import { addProjectMemberByHandle, createProject } from "@/lib/projects";
import { notifyReviewers, requestReview } from "@/lib/reviews";
import {
  cleanupUsers,
  createUsers,
  grant,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run = runIntegration ? describe : describe.skip;
const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

let all: TestUser[];
let owner: TestUser;
let editor: TestUser;
let commenter: TestUser;
let viewer: TestUser;
let docId: string;
let slug: string;

run("last seen and review emails (integration)", () => {
  beforeAll(async () => {
    process.env.RESEND_API_KEY ||= "re_test_suppressed";
    [owner, editor, commenter, viewer] = await createUsers("rv", 4);
    all = [owner, editor, commenter, viewer];
    await grant(owner.id, "pro");
    const { document } = await createDocument({
      author: human(owner),
      title: "Plan",
      markdown: "v1",
      visibility: "private",
    });
    docId = document.id;
    slug = document.slug;
    await addMemberByHandle(owner.id, docId, editor.handle, "editor");
    await addMemberByHandle(owner.id, docId, commenter.handle, "commenter");
    await addMemberByHandle(owner.id, docId, viewer.handle, "viewer");
    for (const md of ["v2", "v3", "v4"]) {
      await updateDocument({
        author: human(owner),
        documentId: docId,
        markdown: md,
      });
    }
  });

  afterAll(async () => {
    await cleanupUsers(all.map((u) => u.id));
  });

  beforeEach(() => resetEmailOutbox());

  describe("last seen", () => {
    it("is null until the member opens the document", async () => {
      expect(await getLastSeenRevision(docId, commenter.id)).toBeNull();
    });

    it("records the revision, per member, owner included", async () => {
      await recordSeenRevision(docId, owner.id, 4);
      await recordSeenRevision(docId, commenter.id, 2);
      expect(await getLastSeenRevision(docId, owner.id)).toBe(4);
      expect(await getLastSeenRevision(docId, commenter.id)).toBe(2);
      expect(await getLastSeenRevision(docId, editor.id)).toBeNull();
    });

    it("never moves backwards", async () => {
      await recordSeenRevision(docId, commenter.id, 1);
      expect(await getLastSeenRevision(docId, commenter.id)).toBe(2);
      await recordSeenRevision(docId, commenter.id, 3);
      expect(await getLastSeenRevision(docId, commenter.id)).toBe(3);
      await recordSeenRevision(docId, commenter.id, 2);
    });

    it("does not touch read receipts' owner exclusion", async () => {
      const rows = await db
        .select()
        .from(documentLastSeen)
        .where(eq(documentLastSeen.documentId, docId));
      expect(rows.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("review-request email", () => {
    it("goes to everyone who can approve, never the requester or a viewer", async () => {
      const sent = await notifyReviewers({
        documentId: docId,
        revision: 4,
        requesterId: editor.id,
      });
      const to = emailOutbox().flatMap((m) => m.to);
      expect(sent).toBe(2);
      expect(to.sort()).toEqual([owner.email, commenter.email].sort());
      expect(to).not.toContain(editor.email);
      expect(to).not.toContain(viewer.email);
      expect(emailOutbox().every((m) => m.kind === "review-requested")).toBe(
        true,
      );
    });

    it("links each person to the changes since they last opened it", async () => {
      // The commenter last opened revision 2; the head under review is 4.
      await db
        .update(documentLastSeen)
        .set({ revision: 2 })
        .where(
          and(
            eq(documentLastSeen.documentId, docId),
            eq(documentLastSeen.userId, commenter.id),
          ),
        );
      await notifyReviewers({
        documentId: docId,
        revision: 4,
        requesterId: editor.id,
      });
      const forCommenter = must(emailOutbox(), commenter.email);
      expect(forCommenter.text).toContain(
        `/${slug}/history/4/changes?from=2&view=side`,
      );
      expect(forCommenter.text).toContain("since revision 2");
      // The owner has already seen revision 4, so it falls back to the
      // latest step.
      const forOwner = must(emailOutbox(), owner.email);
      expect(forOwner.text).toContain(
        `/${slug}/history/4/changes?from=3&view=side`,
      );
      await db
        .update(documentLastSeen)
        .set({ revision: 3 })
        .where(
          and(
            eq(documentLastSeen.documentId, docId),
            eq(documentLastSeen.userId, commenter.id),
          ),
        );
    });

    it("falls back to the latest step for someone who never opened it", async () => {
      await notifyReviewers({
        documentId: docId,
        revision: 4,
        requesterId: owner.id,
      });
      const forEditor = must(emailOutbox(), editor.email);
      expect(forEditor.text).toContain("from=3&view=side");
      expect(forEditor.text).toContain("what changed in this revision");
    });

    it("a first revision has nothing to compare, so it links the document", async () => {
      const { document } = await createDocument({
        author: human(owner),
        title: "Fresh",
        markdown: "only",
        visibility: "private",
      });
      await addMemberByHandle(
        owner.id,
        document.id,
        commenter.handle,
        "commenter",
      );
      await notifyReviewers({
        documentId: document.id,
        revision: 1,
        requesterId: owner.id,
      });
      const mail = must(emailOutbox(), commenter.email);
      expect(mail.text).not.toContain("/changes");
      expect(mail.text).toContain(`/${document.slug}`);
    });

    it("requestReview sends it after the write", async () => {
      await requestReview({ requester: human(editor), documentId: docId });
      for (let i = 0; i < 40 && emailOutbox().length < 2; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(
        emailOutbox()
          .map((m) => m.to[0])
          .sort(),
      ).toEqual([owner.email, commenter.email].sort());
    });

    it("a project member with no document row gets it by inherited role, and a document row can restrict them", async () => {
      const project = await createProject(owner.id, "Review inherit");
      await addProjectMemberByHandle(
        owner.id,
        project.id,
        commenter.handle,
        "commenter",
      );
      await addProjectMemberByHandle(
        owner.id,
        project.id,
        viewer.handle,
        "viewer",
      );
      const { document } = await createDocument({
        author: human(owner),
        title: "Inherited",
        markdown: "v1",
        visibility: "private",
        projectId: project.id,
      });
      await notifyReviewers({
        documentId: document.id,
        revision: 1,
        requesterId: owner.id,
      });
      expect(emailOutbox().map((m) => m.to[0])).toEqual([commenter.email]);

      // An explicit viewer row on the document overrides the inherited role.
      resetEmailOutbox();
      await addMemberByHandle(
        owner.id,
        document.id,
        commenter.handle,
        "viewer",
      );
      await notifyReviewers({
        documentId: document.id,
        revision: 1,
        requesterId: owner.id,
      });
      expect(emailOutbox()).toHaveLength(0);
    });
  });
});

function must(outbox: readonly { to: string[]; text: string }[], to: string) {
  const found = outbox.find((m) => m.to.includes(to));
  if (!found) throw new Error(`no email to ${to}`);
  return found;
}
