// Links for named people and read receipts against the dev database: the
// emailed verify link, the reading cookie, the "send me a link" gate, and
// who-opened-it bookkeeping. Runs only when DATABASE_URL is set.

import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as requestPOST } from "@/app/s/[token]/request/route";
import { GET as verifyGET } from "@/app/s/[token]/verify/route";
import { db } from "@/lib/db/client";
import { shareLinkInvitees } from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import { addMemberByHandle } from "@/lib/members";
import { countReadReceipts, listReadReceipts, recordRead } from "@/lib/reads";
import {
  createShareLink,
  listShareLinkInvitees,
  listShareLinks,
  parseInviteeEmails,
  readerCookieName,
  readerCookieValue,
  readerFromCookie,
  readerVerifyUrl,
  resolveShareLink,
  revokeShareLink,
} from "@/lib/share-links";
import {
  cleanupUsers,
  createUsers,
  expectToolError,
  grant,
  must,
  override,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run = runIntegration ? describe : describe.skip;

let owner: TestUser;
let member: TestUser;
let all: TestUser[];

const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

async function newDoc() {
  const { document } = await createDocument({
    author: human(owner),
    title: `Receipts ${Math.random().toString(36).slice(2, 7)}`,
    markdown: "Body",
  });
  return document;
}

function verify(token: string, v: string) {
  return verifyGET(
    new NextRequest(`http://localhost/s/${token}/verify?v=${v}`),
    { params: Promise.resolve({ token }) },
  );
}

const vOf = (url: string) => must(new URL(url).searchParams.get("v"), "v");

describe("parseInviteeEmails", () => {
  it("splits on commas, semicolons and whitespace, deduping by case", () => {
    expect(parseInviteeEmails("a@x.io, B@x.io;\nb@x.io  <c@x.io>")).toEqual([
      "a@x.io",
      "b@x.io",
      "c@x.io",
    ]);
  });
});

run("links for named people and read receipts (integration)", () => {
  beforeAll(async () => {
    [owner, member] = await createUsers("rr", 2);
    all = [owner, member];
    await grant(owner.id, "pro");
    await override(owner.id, "create", null);
  });

  afterAll(async () => {
    await cleanupUsers(all.map((u) => u.id));
  });

  // Sends are suppressed in tests (lib/email.ts) and land in the outbox;
  // clear it so each case sees only its own mail.
  beforeEach(() => {
    resetEmailOutbox();
  });

  it("creates a restricted link with one personal link per invitee", async () => {
    const doc = await newDoc();
    const { token, invites } = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      expiry: "never",
      invitees: ["dana@test.invalid", "sam@test.invalid"],
    });
    expect(invites.map((i) => i.email)).toEqual([
      "dana@test.invalid",
      "sam@test.invalid",
    ]);
    // Each invitee is mailed their own link, and the sharer gets every link
    // back regardless — that's the fallback when the send fails.
    expect(invites.every((i) => i.emailSent)).toBe(true);
    expect(emailOutbox().map((m) => m.to)).toEqual([
      ["dana@test.invalid"],
      ["sam@test.invalid"],
    ]);
    expect(invites[0].readUrl).toContain(`/s/${token}/verify?v=`);
    const [link] = await listShareLinks(owner.id, doc.id);
    expect(link.restricted).toBe(true);
  });

  it("refuses a password on a link for named people, and bad addresses", async () => {
    const doc = await newDoc();
    await expectToolError(
      createShareLink({
        userId: owner.id,
        documentId: doc.id,
        expiry: "never",
        password: "secret-pass",
        invitees: ["dana@test.invalid"],
      }),
      "invalid_input",
      "password",
    );
    await expectToolError(
      createShareLink({
        userId: owner.id,
        documentId: doc.id,
        expiry: "never",
        invitees: ["not-an-address"],
      }),
      "invalid_input",
      "not-an-address",
    );
  });

  it("verify link sets a reading cookie that names the invitee", async () => {
    const doc = await newDoc();
    const { token, invites } = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      expiry: "never",
      invitees: ["dana@test.invalid"],
    });
    const res = await verify(token, vOf(invites[0].readUrl));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toMatch(new RegExp(`/s/${token}$`));
    const { link } = must(await resolveShareLink(token), "link");
    const cookie = must(res.cookies.get(readerCookieName(link.id)), "cookie");
    expect(cookie.path).toBe(`/s/${token}`);
    const invitee = must(await readerFromCookie(link, cookie.value), "invitee");
    expect(invitee.email).toBe("dana@test.invalid");
    expect(invitee.verifiedAt).not.toBeNull();
  });

  it("rejects tampered, expired, and cross-link verify links", async () => {
    const doc = await newDoc();
    const a = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      expiry: "never",
      invitees: ["dana@test.invalid"],
    });
    const b = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      expiry: "never",
      invitees: ["dana@test.invalid"],
    });
    const v = vOf(a.invites[0].readUrl);
    const tampered = `${v.slice(0, -2)}xx`;
    for (const [token, param] of [
      [a.token, tampered],
      [b.token, v],
      [a.token, "garbage"],
    ]) {
      const res = await verify(token, param);
      expect(res.headers.get("location")).toContain("?expired=1");
      expect(res.cookies.getAll()).toHaveLength(0);
    }
    const { link } = must(await resolveShareLink(a.token), "link");
    const [invitee] = await db
      .select()
      .from(shareLinkInvitees)
      .where(eq(shareLinkInvitees.linkId, link.id));
    const expired = readerVerifyUrl(a.token, link.id, invitee.id, -1000);
    const res = await verify(a.token, vOf(expired));
    expect(res.headers.get("location")).toContain("?expired=1");
  });

  it("a forged or revoked reading cookie doesn't open the link", async () => {
    const doc = await newDoc();
    const { token, invites } = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      expiry: "never",
      invitees: ["dana@test.invalid"],
    });
    const res = await verify(token, vOf(invites[0].readUrl));
    const { link } = must(await resolveShareLink(token), "link");
    const value = must(res.cookies.get(readerCookieName(link.id))).value;
    const [inviteeId] = value.split(".");
    expect(await readerFromCookie(link, `${inviteeId}.forged`)).toBeNull();
    expect(
      await readerFromCookie(
        { id: "00000000-0000-4000-8000-000000000000" },
        readerCookieValue(link.id, inviteeId),
      ),
    ).toBeNull();
    await revokeShareLink(owner.id, doc.id, link.id);
    expect(await resolveShareLink(token)).toBeNull();
  });

  it("the gate answers the same for listed and unlisted addresses, and throttles", async () => {
    const doc = await newDoc();
    const { token } = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      expiry: "never",
      invitees: ["dana@test.invalid"],
    });
    const { link } = must(await resolveShareLink(token), "link");
    // Creation mailed the invitation; let the throttle window pass.
    await db
      .update(shareLinkInvitees)
      .set({ lastMailedAt: null })
      .where(eq(shareLinkInvitees.linkId, link.id));
    const ask = (email: string) =>
      requestPOST(
        new NextRequest(`http://localhost/s/${token}/request`, {
          method: "POST",
          body: new URLSearchParams({ email }),
          headers: { "content-type": "application/x-www-form-urlencoded" },
        }),
        { params: Promise.resolve({ token }) },
      );
    const listed = await ask("DANA@test.invalid");
    const unlisted = await ask("eve@test.invalid");
    expect(listed.headers.get("location")).toBe(
      unlisted.headers.get("location"),
    );
    const [row] = await db
      .select()
      .from(shareLinkInvitees)
      .where(eq(shareLinkInvitees.linkId, link.id));
    const mailed = must(row.lastMailedAt, "lastMailedAt");
    await ask("dana@test.invalid");
    const [again] = await db
      .select()
      .from(shareLinkInvitees)
      .where(eq(shareLinkInvitees.linkId, link.id));
    expect(again.lastMailedAt?.getTime()).toBe(mailed.getTime());
  });

  it("records one receipt per reader, counting opens", async () => {
    const doc = await newDoc();
    await addMemberByHandle(owner.id, doc.id, member.handle, "viewer");
    const { token, invites } = await createShareLink({
      userId: owner.id,
      documentId: doc.id,
      label: "Board",
      expiry: "never",
      invitees: ["dana@test.invalid", "sam@test.invalid"],
    });
    const res = await verify(token, vOf(invites[0].readUrl));
    const { link } = must(await resolveShareLink(token), "link");
    const dana = must(
      await readerFromCookie(
        link,
        must(res.cookies.get(readerCookieName(link.id))).value,
      ),
    );

    await recordRead(doc.id, { userId: member.id });
    await recordRead(doc.id, { inviteeId: dana.id });
    await recordRead(doc.id, { inviteeId: dana.id });

    expect(await countReadReceipts(doc.id)).toBe(2);
    const receipts = await listReadReceipts(doc.id);
    const byName = Object.fromEntries(receipts.map((r) => [r.name, r]));
    expect(byName["dana@test.invalid"]).toMatchObject({
      via: "link",
      linkLabel: "Board",
      opens: 2,
    });
    expect(byName[`@${member.handle}`]).toMatchObject({
      via: "member",
      opens: 1,
    });

    const people = await listShareLinkInvitees(owner.id, doc.id, [link.id]);
    expect(people.map((p) => [p.email, p.firstOpenedAt !== null])).toEqual([
      ["dana@test.invalid", true],
      ["sam@test.invalid", false],
    ]);
  });
});
