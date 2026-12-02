// Who is emailed about a comment or reply: the owner for any comment, and
// everyone present on a thread for a reply. Email goes to the suppressed
// outbox. Runs only when DATABASE_URL is set.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createComment, replyToComment } from "@/lib/comments";
import { createDocument } from "@/lib/documents";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import { addMemberByHandle } from "@/lib/members";
import {
  cleanupUsers,
  createUsers,
  grant,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run = runIntegration ? describe : describe.skip;
const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

let owner: TestUser;
let ann: TestUser;
let bob: TestUser;
let cy: TestUser;
let docId: string;

const recipients = () =>
  emailOutbox()
    .map((m) => m.to[0])
    .sort();
const settle = () => new Promise((r) => setTimeout(r, 1500));

run("comment emails (integration)", () => {
  beforeAll(async () => {
    process.env.RESEND_API_KEY ||= "re_test_suppressed";
    [owner, ann, bob, cy] = await createUsers("ce", 4);
    await grant(owner.id, "pro");
    const { document } = await createDocument({
      author: human(owner),
      title: "Plan",
      markdown: "The first paragraph has some words in it.\n\nAnother one.",
      visibility: "private",
    });
    docId = document.id;
    for (const u of [ann, bob, cy]) {
      await addMemberByHandle(owner.id, docId, u.handle, "commenter");
    }
  });

  afterAll(async () => {
    await cleanupUsers([owner, ann, bob, cy].map((u) => u.id));
  });

  beforeEach(() => resetEmailOutbox());

  it("mails the owner about a new comment, and nobody else", async () => {
    await createComment({
      author: human(ann),
      documentId: docId,
      body: "root by ann",
      quote: "first paragraph",
    });
    await vi.waitFor(() => expect(recipients()).toEqual([owner.email]));
    expect(emailOutbox()[0].subject).toContain("New comment");
  });

  it("mails everyone on the thread, once, but not the replier", async () => {
    const root = await createComment({
      author: human(ann),
      documentId: docId,
      body: "root by ann",
      quote: "first paragraph",
    });
    await vi.waitFor(() => expect(emailOutbox()).toHaveLength(1));
    resetEmailOutbox();

    // bob replies: ann (root author) and the owner hear; bob and cy don't.
    await replyToComment({
      author: human(bob),
      commentId: root.id,
      body: "reply by bob",
    });
    await vi.waitFor(() =>
      expect(recipients()).toEqual([ann.email, owner.email].sort()),
    );
    const toAnn = emailOutbox().find((m) => m.to[0] === ann.email);
    expect(toAnn?.subject).toContain("New reply");
    expect(toAnn?.text).toContain("took part in this comment thread");
    expect(toAnn?.text).toContain(`open=${root.id}`);
    const toOwner = emailOutbox().find((m) => m.to[0] === owner.email);
    expect(toOwner?.text).toContain("you own this document");
    resetEmailOutbox();

    // ann replies to bob's reply (replies normalise to the root): bob and the
    // owner hear; ann does not.
    const bobReply = (
      await import("@/lib/comments").then((m) =>
        m.listComments(owner.id, docId),
      )
    ).find((t) => t.root.id === root.id)?.replies[0];
    await replyToComment({
      author: human(ann),
      commentId: bobReply?.id ?? root.id,
      body: "reply by ann",
    });
    await vi.waitFor(() =>
      expect(recipients()).toEqual([bob.email, owner.email].sort()),
    );
    resetEmailOutbox();

    // The owner replies: both participants hear, the owner doesn't.
    await replyToComment({
      author: human(owner),
      commentId: root.id,
      body: "reply by owner",
    });
    await vi.waitFor(() =>
      expect(recipients()).toEqual([ann.email, bob.email].sort()),
    );
    await settle();
    expect(recipients()).toEqual([ann.email, bob.email].sort());
    // cy never took part in any thread.
    expect(emailOutbox().some((m) => m.to[0] === cy.email)).toBe(false);
  });
});
