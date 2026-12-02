import {
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { trackServer } from "@/lib/analytics";
import { db } from "@/lib/db/client";
import {
  documentReads,
  documents,
  shareLinkInvitees,
  shareLinks,
  users,
} from "@/lib/db/schema";
import {
  type Outcome,
  sendReaderInviteEmail,
  sendReaderLinkEmail,
} from "@/lib/email";
import { getEntitlements, UPGRADE_URL } from "@/lib/entitlements";
import { assertCan } from "@/lib/mcp/authz";
import { ToolError } from "@/lib/mcp/errors";
import { paywall } from "@/lib/paywall";
import { SITE_URL } from "@/lib/site";

// Share links: /s/<token> lets whoever holds it read one document — the one
// deliberate exception to "a private document looks exactly like a missing
// one". A link can carry a password and an expiry, is revocable, and works
// only while the owner's plan includes share links. The token itself is
// never stored, only its sha256.
//
// A link can instead be for named people only ("restricted"): it opens for a
// listed address once its owner proves it by following a signed link mailed
// to it — the invitation itself, or a fresh one asked for at the link's gate.
// No account is needed, and each invitee's opens are a read receipt.

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

export const SHARE_LINK_EXPIRIES = {
  never: null,
  "1d": 1,
  "7d": 7,
  "30d": 30,
} as const;
export type ShareLinkExpiry = keyof typeof SHARE_LINK_EXPIRIES;

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

async function passwordMatches(stored: string, attempt: string) {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scrypt(
    attempt,
    Buffer.from(salt, "base64url"),
    expected.length,
  );
  return timingSafeEqual(expected, actual);
}

async function assertShareLinksAllowed(ownerId: string, enabled: boolean) {
  if (!enabled) {
    throw await paywall(
      ownerId,
      "share_links",
      new ToolError(
        "forbidden",
        `Share links need the document owner to be on a plan that includes them. Upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
}

const MAX_INVITEES = 50;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The invitation's link lasts as long as a member invite; a link asked for
// at the gate, an hour.
const INVITE_LINK_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const REQUESTED_LINK_TTL_MS = 60 * 60 * 1000;
const READER_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

function siteBase(): string {
  return (process.env.OAUTH_ISSUER ?? SITE_URL).replace(/\/$/, "");
}

// Addresses from a free-form field: split on commas, semicolons, whitespace.
export function parseInviteeEmails(raw: string): string[] {
  const seen = new Map<string, string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const email = part.trim().replace(/^<|>$/g, "");
    if (email) seen.set(email.toLowerCase(), email);
  }
  return [...seen.values()];
}

export type ReaderInvite = {
  email: string;
  readUrl: string;
  emailSent: boolean;
  // Why, when emailSent is false — the share page words the fallback from it.
  emailOutcome: Outcome;
};

export async function createShareLink(input: {
  userId: string;
  documentId: string;
  label?: string;
  password?: string;
  expiry: ShareLinkExpiry;
  // Non-empty makes the link for these people only.
  invitees?: string[];
}): Promise<{ token: string; invites: ReaderInvite[] }> {
  const { document } = await assertCan(
    input.userId,
    input.documentId,
    "manage",
  );
  await assertShareLinksAllowed(
    document.ownerId,
    (await getEntitlements(document.ownerId)).shareLinks,
  );
  const password = input.password?.trim();
  if (password !== undefined && password !== "" && password.length < 6) {
    throw new ToolError(
      "invalid_input",
      "Use a password of at least 6 characters, or leave it empty.",
    );
  }
  const invitees = input.invitees ?? [];
  if (invitees.length > 0) {
    if (password) {
      throw new ToolError(
        "invalid_input",
        "A link for named people doesn't take a password — each person proves their address instead. Leave the password empty.",
      );
    }
    if (invitees.length > MAX_INVITEES) {
      throw new ToolError(
        "invalid_input",
        `A link can name at most ${MAX_INVITEES} people.`,
      );
    }
    const bad = invitees.find((e) => !EMAIL_PATTERN.test(e) || e.length > 254);
    if (bad) {
      throw new ToolError("invalid_input", `"${bad}" isn't an email address.`);
    }
  }
  const days = SHARE_LINK_EXPIRIES[input.expiry];
  const token = randomBytes(24).toString("base64url");
  const [link] = await db
    .insert(shareLinks)
    .values({
      documentId: document.id,
      tokenHash: hashToken(token),
      label: input.label?.trim() || null,
      passwordHash: password ? await hashPassword(password) : null,
      expiresAt:
        days === null
          ? null
          : new Date(Date.now() + days * 24 * 60 * 60 * 1000),
      createdBy: input.userId,
      restricted: invitees.length > 0,
    })
    .returning({ id: shareLinks.id });
  const invites: ReaderInvite[] = [];
  if (invitees.length > 0) {
    const rows = await db
      .insert(shareLinkInvitees)
      .values(invitees.map((email) => ({ linkId: link.id, email })))
      .returning({ id: shareLinkInvitees.id, email: shareLinkInvitees.email });
    const sharer = await db.query.users.findFirst({
      where: eq(users.id, input.userId),
      columns: { handle: true, displayName: true },
    });
    const sharedBy = sharer?.displayName || `@${sharer?.handle ?? "someone"}`;
    for (const row of rows) {
      const readUrl = readerVerifyUrl(
        token,
        link.id,
        row.id,
        INVITE_LINK_TTL_MS,
      );
      // Each readUrl goes back to the sharer either way, so a failed send
      // only costs them a copy-paste.
      const outcome = await sendReaderInviteEmail({
        to: row.email,
        documentTitle: document.title,
        sharedBy,
        readUrl,
      });
      invites.push({
        email: row.email,
        readUrl,
        emailSent: outcome === "sent",
        emailOutcome: outcome,
      });
    }
    await db
      .update(shareLinkInvitees)
      .set({ lastMailedAt: new Date() })
      .where(eq(shareLinkInvitees.linkId, link.id));
  }
  trackServer("share_link_created", {
    password: Boolean(password),
    expiry: input.expiry,
    invitees: invitees.length,
  });
  return { token, invites };
}

export async function revokeShareLink(
  userId: string,
  documentId: string,
  linkId: string,
) {
  await assertCan(userId, documentId, "manage");
  await db
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(shareLinks.id, linkId),
        eq(shareLinks.documentId, documentId),
        isNull(shareLinks.revokedAt),
      ),
    );
}

export async function listShareLinks(userId: string, documentId: string) {
  await assertCan(userId, documentId, "manage");
  return db
    .select({
      id: shareLinks.id,
      label: shareLinks.label,
      hasPassword: sql<boolean>`${shareLinks.passwordHash} is not null`,
      expiresAt: shareLinks.expiresAt,
      createdAt: shareLinks.createdAt,
      lastUsedAt: shareLinks.lastUsedAt,
      uses: shareLinks.uses,
      restricted: shareLinks.restricted,
    })
    .from(shareLinks)
    .where(
      and(eq(shareLinks.documentId, documentId), isNull(shareLinks.revokedAt)),
    )
    .orderBy(desc(shareLinks.createdAt));
}

// Each restricted link's people, with when (if ever) they opened it.
export async function listShareLinkInvitees(
  userId: string,
  documentId: string,
  linkIds: string[],
) {
  await assertCan(userId, documentId, "manage");
  if (linkIds.length === 0) return [];
  return db
    .select({
      linkId: shareLinkInvitees.linkId,
      email: shareLinkInvitees.email,
      firstOpenedAt: documentReads.firstOpenedAt,
      lastOpenedAt: documentReads.lastOpenedAt,
      opens: documentReads.opens,
    })
    .from(shareLinkInvitees)
    .leftJoin(documentReads, eq(documentReads.inviteeId, shareLinkInvitees.id))
    .where(inArray(shareLinkInvitees.linkId, linkIds))
    .orderBy(shareLinkInvitees.email);
}

export type ResolvedShareLink = {
  link: typeof shareLinks.$inferSelect;
  document: typeof documents.$inferSelect;
};

// The live link and document behind a token, or null — for a missing,
// revoked or expired link, a deleted document, a suspended or unverified
// owner, or an owner whose plan no longer includes share links. Every
// failure looks the same.
export async function resolveShareLink(
  token: string,
): Promise<ResolvedShareLink | null> {
  if (!token || token.length > 100) return null;
  const [row] = await db
    .select({ link: shareLinks, document: documents, owner: users })
    .from(shareLinks)
    .innerJoin(documents, eq(shareLinks.documentId, documents.id))
    .innerJoin(users, eq(documents.ownerId, users.id))
    .where(
      and(
        eq(shareLinks.tokenHash, hashToken(token)),
        isNull(shareLinks.revokedAt),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  if (row.link.expiresAt && row.link.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  if (row.owner.suspendedAt || !row.owner.emailVerifiedAt) return null;
  if (!(await getEntitlements(row.document.ownerId)).shareLinks) return null;
  return { link: row.link, document: row.document };
}

export async function recordShareLinkUse(linkId: string) {
  await db
    .update(shareLinks)
    .set({ uses: sql`${shareLinks.uses} + 1`, lastUsedAt: new Date() })
    .where(eq(shareLinks.id, linkId));
}

// --- Password unlock --------------------------------------------------------
// A correct password sets a cookie scoped to the link's path. Its value is an
// HMAC over the link id and password hash, so changing or revoking the link
// invalidates it, and it can't be forged without the server secret.

function unlockSecret(): string {
  const value = process.env.TOKEN_HASH_PEPPER;
  if (!value) throw new Error("TOKEN_HASH_PEPPER is not set");
  return value;
}

export function unlockCookieName(linkId: string) {
  return `offprint_link_${linkId.slice(0, 8)}`;
}

export function unlockCookieValue(link: {
  id: string;
  passwordHash: string | null;
}) {
  return createHmac("sha256", unlockSecret())
    .update(`${link.id}:${link.passwordHash ?? ""}`)
    .digest("base64url");
}

export function isUnlocked(
  link: { id: string; passwordHash: string | null },
  cookieValue: string | undefined,
): boolean {
  if (!link.passwordHash) return true;
  if (!cookieValue) return false;
  const expected = Buffer.from(unlockCookieValue(link));
  const actual = Buffer.from(cookieValue);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function checkSharePassword(
  link: { passwordHash: string | null },
  attempt: string,
): Promise<boolean> {
  if (!link.passwordHash) return true;
  return passwordMatches(link.passwordHash, attempt);
}

// --- Named readers ----------------------------------------------------------
// A restricted link's invitee proves their address by following a signed,
// expiring link mailed to it: /s/<token>/verify?v=<invitee>.<exp>.<mac>. It
// is stateless — a mail scanner prefetching it spends nothing — and setting
// the reading cookie is its only effect. The cookie is an HMAC over the link
// and invitee, so revoking the link (or dropping the invitee) ends it.

function mac(payload: string): string {
  return createHmac("sha256", unlockSecret())
    .update(payload)
    .digest("base64url");
}

function macMatches(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readerVerifyUrl(
  token: string,
  linkId: string,
  inviteeId: string,
  ttlMs: number,
): string {
  const exp = Math.floor((Date.now() + ttlMs) / 1000);
  const v = `${inviteeId}.${exp}.${mac(`verify:${linkId}:${inviteeId}:${exp}`)}`;
  return `${siteBase()}/s/${encodeURIComponent(token)}/verify?v=${v}`;
}

async function inviteeOf(linkId: string, inviteeId: string) {
  if (!/^[0-9a-f-]{36}$/.test(inviteeId)) return null;
  return (
    (await db.query.shareLinkInvitees.findFirst({
      where: and(
        eq(shareLinkInvitees.id, inviteeId),
        eq(shareLinkInvitees.linkId, linkId),
      ),
    })) ?? null
  );
}

// The invitee a verify parameter names, if its signature holds, it hasn't
// expired, and they're still on the link's list. Marks them verified.
export async function verifyReader(
  link: { id: string },
  v: string,
): Promise<typeof shareLinkInvitees.$inferSelect | null> {
  const [inviteeId, expRaw, sig] = v.split(".");
  const exp = Number(expRaw);
  if (!inviteeId || !sig || !Number.isInteger(exp)) return null;
  if (exp * 1000 <= Date.now()) return null;
  if (!macMatches(mac(`verify:${link.id}:${inviteeId}:${exp}`), sig)) {
    return null;
  }
  const invitee = await inviteeOf(link.id, inviteeId);
  if (!invitee) return null;
  if (!invitee.verifiedAt) {
    await db
      .update(shareLinkInvitees)
      .set({ verifiedAt: new Date() })
      .where(eq(shareLinkInvitees.id, invitee.id));
  }
  return invitee;
}

export function readerCookieName(linkId: string) {
  return `offprint_reader_${linkId.slice(0, 8)}`;
}

export const READER_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  maxAge: READER_COOKIE_MAX_AGE,
};

export function readerCookieValue(linkId: string, inviteeId: string) {
  return `${inviteeId}.${mac(`reader:${linkId}:${inviteeId}`)}`;
}

// The proven invitee behind a reading cookie, or null.
export async function readerFromCookie(
  link: { id: string },
  value: string | undefined,
): Promise<typeof shareLinkInvitees.$inferSelect | null> {
  if (!value) return null;
  const [inviteeId, sig] = value.split(".");
  if (!inviteeId || !sig) return null;
  if (!macMatches(mac(`reader:${link.id}:${inviteeId}`), sig)) return null;
  return inviteeOf(link.id, inviteeId);
}

// "Send me a link" at a restricted link's gate. Mails a fresh hour-long link
// when the address is on the list (at most once a minute); otherwise does
// nothing. The caller answers the same either way, so the gate never reveals
// who a document is shared with.
export async function requestReaderLink(
  token: string,
  email: string,
): Promise<void> {
  const resolved = await resolveShareLink(token);
  if (!resolved?.link.restricted) return;
  const address = email.trim();
  if (!EMAIL_PATTERN.test(address)) return;
  const minuteAgo = new Date(Date.now() - 60 * 1000);
  const [invitee] = await db
    .update(shareLinkInvitees)
    .set({ lastMailedAt: new Date() })
    .where(
      and(
        eq(shareLinkInvitees.linkId, resolved.link.id),
        eq(shareLinkInvitees.email, address),
        or(
          isNull(shareLinkInvitees.lastMailedAt),
          lt(shareLinkInvitees.lastMailedAt, minuteAgo),
        ),
      ),
    )
    .returning();
  if (!invitee) return;
  await sendReaderLinkEmail({
    to: invitee.email,
    documentTitle: resolved.document.title,
    readUrl: readerVerifyUrl(
      token,
      resolved.link.id,
      invitee.id,
      REQUESTED_LINK_TTL_MS,
    ),
  });
}
