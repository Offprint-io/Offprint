import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { oauthAuthorizationCodes } from "@/lib/db/schema";
import {
  parseStoredRestriction,
  type TokenRestriction,
} from "@/lib/oauth/restriction";

const CODE_TTL_MS = 60 * 1000; // SPEC §5.5: 60s, single use

function hashCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export async function issueAuthorizationCode(input: {
  clientId: string; // oauth_clients.id
  userId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge: string;
  resource?: string | null;
  restriction?: TokenRestriction | null;
}): Promise<string> {
  const code = `ofp_ac_${randomBytes(32).toString("base64url")}`;
  await db.insert(oauthAuthorizationCodes).values({
    codeHash: hashCode(code),
    clientId: input.clientId,
    userId: input.userId,
    redirectUri: input.redirectUri,
    scopes: input.scopes,
    codeChallenge: input.codeChallenge,
    resource: input.resource ?? null,
    restriction: input.restriction ?? null,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

export type CodeConsumeResult =
  | {
      ok: true;
      clientId: string;
      userId: string;
      scopes: string[];
      resource: string | null;
      restriction: TokenRestriction | null;
    }
  | { ok: false; description: string };

// Single-use is enforced by the guarded UPDATE — under concurrency exactly
// one caller sees the row flip from unconsumed to consumed.
export async function consumeAuthorizationCode(input: {
  code: string;
  clientId: string; // oauth_clients.id
  redirectUri: string;
  codeVerifier: string;
}): Promise<CodeConsumeResult> {
  const [row] = await db
    .update(oauthAuthorizationCodes)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(oauthAuthorizationCodes.codeHash, hashCode(input.code)),
        isNull(oauthAuthorizationCodes.consumedAt),
      ),
    )
    .returning();

  if (!row) {
    return {
      ok: false,
      description: "Authorization code is unknown or was already used.",
    };
  }
  if (row.expiresAt.getTime() < Date.now()) {
    return { ok: false, description: "Authorization code has expired." };
  }
  if (row.clientId !== input.clientId) {
    return { ok: false, description: "Code was issued to a different client." };
  }
  if (row.redirectUri !== input.redirectUri) {
    return { ok: false, description: "redirect_uri does not match." };
  }

  // PKCE S256 (SPEC §5.5: reject plain; reject missing — enforced at
  // /oauth/authorize, verified here).
  const computed = createHash("sha256")
    .update(input.codeVerifier, "ascii")
    .digest("base64url");
  if (computed !== row.codeChallenge) {
    return { ok: false, description: "PKCE code_verifier does not match." };
  }

  return {
    ok: true,
    clientId: row.clientId,
    userId: row.userId,
    scopes: row.scopes,
    resource: row.resource,
    restriction: parseStoredRestriction(row.restriction),
  };
}
