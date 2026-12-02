// Integration coverage for the OAuth core: code issue/consume with PKCE,
// token pair issuance, bearer verification, refresh rotation, and
// reuse-detection chain revocation. Runs only when DATABASE_URL is set.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { oauthClients, oauthTokens, users } from "@/lib/db/schema";
import { consumeAuthorizationCode, issueAuthorizationCode } from "./codes";
import {
  issueTokenPair,
  rotateRefreshToken,
  verifyAccessToken,
} from "./tokens";

const run =
  process.env.DATABASE_URL && process.env.TOKEN_HASH_PEPPER
    ? describe
    : describe.skip;

const userId = randomUUID();
const clientRowId = randomUUID();
const suffix = userId.slice(0, 8);
const req = new Request("http://localhost/mcp");

run("oauth core (integration)", () => {
  beforeAll(async () => {
    await db.insert(users).values({
      id: userId,
      clerkUserId: `test_oauth_${suffix}`,
      handle: `t-oauth-${suffix}`,
      email: `oauth-${suffix}@test.invalid`,
    });
    await db.insert(oauthClients).values({
      id: clientRowId,
      clientId: `test_client_${suffix}`,
      registrationType: "dcr",
      clientName: "OAuth Test Client",
      redirectUris: ["http://localhost:9999/callback"],
    });
  });

  afterAll(async () => {
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, userId));
    await db.delete(oauthClients).where(eq(oauthClients.id, clientRowId));
    await db.delete(users).where(inArray(users.id, [userId]));
  });

  it("authorization code round-trips with PKCE S256 and is single-use", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256")
      .update(verifier, "ascii")
      .digest("base64url");
    const code = await issueAuthorizationCode({
      clientId: clientRowId,
      userId,
      redirectUri: "http://localhost:9999/callback",
      scopes: ["docs:read"],
      codeChallenge: challenge,
    });

    const first = await consumeAuthorizationCode({
      code,
      clientId: clientRowId,
      redirectUri: "http://localhost:9999/callback",
      codeVerifier: verifier,
    });
    expect(first.ok).toBe(true);

    const second = await consumeAuthorizationCode({
      code,
      clientId: clientRowId,
      redirectUri: "http://localhost:9999/callback",
      codeVerifier: verifier,
    });
    expect(second.ok).toBe(false);
  });

  it("rejects a wrong PKCE verifier", async () => {
    const challenge = createHash("sha256")
      .update("right-verifier", "ascii")
      .digest("base64url");
    const code = await issueAuthorizationCode({
      clientId: clientRowId,
      userId,
      redirectUri: "http://localhost:9999/callback",
      scopes: ["docs:read"],
      codeChallenge: challenge,
    });
    const result = await consumeAuthorizationCode({
      code,
      clientId: clientRowId,
      redirectUri: "http://localhost:9999/callback",
      codeVerifier: "wrong-verifier",
    });
    expect(result.ok).toBe(false);
  });

  it("verifies a minted access token and returns provenance", async () => {
    const pair = await issueTokenPair({
      clientId: clientRowId,
      userId,
      scopes: ["docs:read", "docs:write"],
    });
    const info = await verifyAccessToken(req, pair.accessToken);
    expect(info).toBeDefined();
    expect(info?.scopes).toEqual(["docs:read", "docs:write"]);
    expect(info?.extra?.userId).toBe(userId);
    expect(info?.extra?.oauthClientName).toBe("OAuth Test Client");
  });

  it("rejects garbage and refresh tokens presented as access tokens", async () => {
    expect(await verifyAccessToken(req, "ofp_at_nonsense")).toBeUndefined();
    const pair = await issueTokenPair({
      clientId: clientRowId,
      userId,
      scopes: ["docs:read"],
    });
    expect(await verifyAccessToken(req, pair.refreshToken)).toBeUndefined();
  });

  it("rotates refresh tokens and detects reuse by revoking the chain", async () => {
    const pair1 = await issueTokenPair({
      clientId: clientRowId,
      userId,
      scopes: ["docs:read"],
    });

    const rotated = await rotateRefreshToken(pair1.refreshToken, clientRowId);
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;

    // New access token works.
    expect(
      await verifyAccessToken(req, rotated.pair.accessToken),
    ).toBeDefined();

    // Replaying the OLD refresh token must revoke the whole chain.
    const replay = await rotateRefreshToken(pair1.refreshToken, clientRowId);
    expect(replay.ok).toBe(false);

    // The descendant access token minted from the rotation is now dead too.
    expect(
      await verifyAccessToken(req, rotated.pair.accessToken),
    ).toBeUndefined();
    const replay2 = await rotateRefreshToken(
      rotated.pair.refreshToken,
      clientRowId,
    );
    expect(replay2.ok).toBe(false);
  });

  it("rejects a refresh token presented by a different client", async () => {
    const pair = await issueTokenPair({
      clientId: clientRowId,
      userId,
      scopes: ["docs:read"],
    });
    const result = await rotateRefreshToken(pair.refreshToken, randomUUID());
    expect(result.ok).toBe(false);
  });
});
