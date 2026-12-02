import { createHash, randomBytes } from "node:crypto";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { and, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { trackServer } from "@/lib/analytics";
import { db } from "@/lib/db/client";
import { oauthClients, oauthTokens, users } from "@/lib/db/schema";
import { getEntitlements } from "@/lib/entitlements";
import {
  parseStoredRestriction,
  type TokenRestriction,
} from "@/lib/oauth/restriction";

// SPEC §5.5: opaque tokens, 32 bytes CSPRNG, stored as sha256(token || pepper).
// Instant revocation, no key rotation, no JWT-validation footguns.

const ACCESS_TTL_MS = 60 * 60 * 1000; // 1 hour
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export const SCOPES = ["docs:read", "docs:write"] as const;

function pepper(): string {
  const value = process.env.TOKEN_HASH_PEPPER;
  if (!value) throw new Error("TOKEN_HASH_PEPPER is not set");
  return value;
}

export function hashToken(token: string): string {
  return createHash("sha256")
    .update(token + pepper(), "utf8")
    .digest("hex");
}

function mintOpaque(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

export type TokenPair = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
};

export async function issueTokenPair(input: {
  clientId: string; // oauth_clients.id
  userId: string;
  scopes: string[];
  parentRefreshId?: string | null;
  restriction?: TokenRestriction | null;
}): Promise<TokenPair> {
  const accessToken = mintOpaque("ofp_at");
  const refreshToken = mintOpaque("ofp_rt");
  const now = Date.now();
  // The name the user gave this connection (agents page → Rename) rides every
  // new pair, rotation or reconnect alike. Renaming rewrites all of the
  // user's tokens for the client, so the newest labelled one is current.
  const named = await db.query.oauthTokens.findFirst({
    columns: { label: true },
    where: and(
      eq(oauthTokens.userId, input.userId),
      eq(oauthTokens.clientId, input.clientId),
      eq(oauthTokens.type, "oauth"),
      isNotNull(oauthTokens.label),
    ),
    orderBy: desc(oauthTokens.createdAt),
  });
  const label = named?.label ?? null;
  await db.insert(oauthTokens).values([
    {
      tokenHash: hashToken(accessToken),
      kind: "access",
      clientId: input.clientId,
      userId: input.userId,
      scopes: input.scopes,
      restriction: input.restriction ?? null,
      label,
      parentId: input.parentRefreshId ?? null,
      expiresAt: new Date(now + ACCESS_TTL_MS),
    },
    {
      tokenHash: hashToken(refreshToken),
      kind: "refresh",
      clientId: input.clientId,
      userId: input.userId,
      scopes: input.scopes,
      restriction: input.restriction ?? null,
      label,
      parentId: input.parentRefreshId ?? null,
      expiresAt: new Date(now + REFRESH_TTL_MS),
    },
  ]);
  // A refresh rotation carries its parent; a pair with no parent is a fresh
  // authorization — an agent connecting (or reconnecting).
  if (!input.parentRefreshId) trackServer("agent_connected");
  return {
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TTL_MS / 1000),
    scopes: input.scopes,
  };
}

// Revoke a token and every descendant in its rotation chain (recursive over
// parent_id). Used for reuse detection and /oauth/revoke.
export async function revokeChain(tokenId: string): Promise<void> {
  await db.execute(sql`
    with recursive chain as (
      select id from oauth_tokens where id = ${tokenId}
      union all
      select t.id from oauth_tokens t join chain c on t.parent_id = c.id
    )
    update oauth_tokens set revoked_at = now()
    where id in (select id from chain) and revoked_at is null
  `);
}

export type RefreshResult =
  | { ok: true; pair: TokenPair }
  | { ok: false; error: "invalid_grant"; description: string };

// Rotating refresh (SPEC §5.5): revoke the parent, issue a new pair. A
// replayed revoked refresh token revokes the whole chain.
export async function rotateRefreshToken(
  refreshToken: string,
  expectedClientId: string,
): Promise<RefreshResult> {
  const row = await db.query.oauthTokens.findFirst({
    where: and(
      eq(oauthTokens.tokenHash, hashToken(refreshToken)),
      eq(oauthTokens.kind, "refresh"),
    ),
  });
  if (!row || row.clientId !== expectedClientId) {
    return {
      ok: false,
      error: "invalid_grant",
      description: "Unknown refresh token.",
    };
  }
  if (row.revokedAt) {
    // Reuse of a rotated token — assume compromise, kill the chain.
    await revokeChain(row.id);
    return {
      ok: false,
      error: "invalid_grant",
      description:
        "Refresh token was already used. All tokens in this chain have been revoked; the user must re-authorize.",
    };
  }
  if (row.expiresAt.getTime() < Date.now()) {
    return {
      ok: false,
      error: "invalid_grant",
      description: "Refresh token has expired; the user must re-authorize.",
    };
  }

  // Atomic single-rotation guard: only the first concurrent caller revokes.
  const revoked = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.revokedAt)))
    .returning({ id: oauthTokens.id });
  if (revoked.length === 0) {
    await revokeChain(row.id);
    return {
      ok: false,
      error: "invalid_grant",
      description:
        "Refresh token was already used. All tokens in this chain have been revoked; the user must re-authorize.",
    };
  }

  const pair = await issueTokenPair({
    clientId: row.clientId,
    userId: row.userId,
    scopes: row.scopes,
    parentRefreshId: row.id,
    // The restriction rides the rotation chain unchanged: a refresh can
    // never widen a connection.
    restriction: parseStoredRestriction(row.restriction),
  });
  return { ok: true, pair };
}

export async function revokeTokenByValue(token: string): Promise<void> {
  const row = await db.query.oauthTokens.findFirst({
    where: eq(oauthTokens.tokenHash, hashToken(token)),
  });
  if (row) {
    await revokeChain(row.id);
  }
}

// MCP bearer verification (SPEC §5.5): hash, look up, check expiry/revocation
// and the user's standing. Returns provenance for §3.4 revision rows via
// extra.
export async function verifyAccessToken(
  _req: Request,
  bearerToken?: string,
): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;
  const row = await db.query.oauthTokens.findFirst({
    where: and(
      eq(oauthTokens.tokenHash, hashToken(bearerToken)),
      eq(oauthTokens.kind, "access"),
    ),
  });
  if (!row || row.revokedAt || row.expiresAt.getTime() < Date.now()) {
    return undefined;
  }
  const [user, client] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, row.userId) }),
    db.query.oauthClients.findFirst({
      where: eq(oauthClients.id, row.clientId),
    }),
  ]);
  if (!user || user.suspendedAt || user.deletedAt) return undefined;
  if (!client || client.disabledAt) return undefined;

  // Fire-and-forget usage timestamp; failure must not fail the request.
  void Promise.resolve(
    db
      .update(oauthTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(oauthTokens.id, row.id)),
  ).catch(() => {});

  const personal = row.type === "personal";
  let scopes = row.scopes;
  if (personal) scopes = await scopesWithinTokenLimit(row, scopes);

  return {
    token: bearerToken,
    clientId: client.clientId,
    scopes,
    expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
    extra: {
      userId: user.id,
      handle: user.handle,
      oauthClientId: client.id,
      // A personal token is its own author in provenance.
      oauthClientName: personal
        ? `Personal token: ${row.label ?? "unnamed"}`
        : row.label?.trim() || client.clientName,
      restriction: parseStoredRestriction(row.restriction),
      // 'oauth' (a consent-flow connection) or 'personal' (an API key). The
      // REST API accepts only the latter.
      tokenType: row.type,
      // A personal token's id, for the audit log. OAuth access tokens rotate,
      // so connections are identified by their client instead.
      tokenId: personal ? row.id : null,
    },
  };
}

// Lapse rule: when a plan covers fewer personal tokens than the account
// holds, the newest ones beyond the limit become read-only. Nothing is
// deleted; upgrading restores them.
async function scopesWithinTokenLimit(
  row: typeof oauthTokens.$inferSelect,
  scopes: string[],
): Promise<string[]> {
  const ent = await getEntitlements(row.userId);
  if (ent.maxPersonalTokens === null) return scopes;
  const older = await db
    .select({ id: oauthTokens.id })
    .from(oauthTokens)
    .where(
      and(
        eq(oauthTokens.userId, row.userId),
        eq(oauthTokens.type, "personal"),
        eq(oauthTokens.kind, "access"),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.expiresAt, new Date()),
        lt(oauthTokens.createdAt, row.createdAt),
      ),
    );
  if (older.length < ent.maxPersonalTokens) return scopes;
  return scopes.filter((s) => s === "docs:read");
}

// Rename a connected agent for this user: stored as the label on every oauth
// token they hold for the client (revoked ones too, so a cleared name stays
// cleared). Blank restores the client's own name. The name shows on the
// agents page and in the provenance of whatever the agent writes from now on;
// revisions and comments already written keep the name they were made under.
export const MAX_AGENT_NAME = 60;

export async function renameConnectedClient(input: {
  userId: string;
  clientRowId: string;
  name: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const name = input.name.replace(/\s+/g, " ").trim();
  if (name.length > MAX_AGENT_NAME) {
    return {
      ok: false,
      error: `Names are at most ${MAX_AGENT_NAME} characters.`,
    };
  }
  await db
    .update(oauthTokens)
    .set({ label: name || null })
    .where(
      and(
        eq(oauthTokens.userId, input.userId),
        eq(oauthTokens.clientId, input.clientRowId),
        eq(oauthTokens.type, "oauth"),
      ),
    );
  return { ok: true };
}
