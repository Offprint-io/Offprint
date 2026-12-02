import type { NextRequest } from "next/server";
import { redirectUriMatches, resolveClient } from "@/lib/oauth/clients";
import { consumeAuthorizationCode } from "@/lib/oauth/codes";
import { corsJson, corsOptions } from "@/lib/oauth/http";
import { issueTokenPair, rotateRefreshToken } from "@/lib/oauth/tokens";

function tokenError(
  error: string,
  description: string,
  status = 400,
): Response {
  return corsJson({ error, error_description: description }, { status });
}

function tokenResponse(pair: {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
}): Response {
  return corsJson(
    {
      access_token: pair.accessToken,
      token_type: "Bearer",
      expires_in: pair.expiresIn,
      refresh_token: pair.refreshToken,
      scope: pair.scopes.join(" "),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await req.text());
  } catch {
    return tokenError("invalid_request", "Body must be form-encoded.");
  }

  const grantType = form.get("grant_type");
  const clientId = form.get("client_id");
  if (!clientId) {
    return tokenError("invalid_client", "client_id is required.", 401);
  }
  const client = await resolveClient(clientId);
  if (!client) {
    return tokenError("invalid_client", "Unknown client.", 401);
  }

  if (grantType === "authorization_code") {
    const code = form.get("code");
    const redirectUri = form.get("redirect_uri");
    const codeVerifier = form.get("code_verifier");
    if (!code || !redirectUri || !codeVerifier) {
      return tokenError(
        "invalid_request",
        "code, redirect_uri, and code_verifier are required.",
      );
    }
    if (!redirectUriMatches(client.redirectUris, redirectUri)) {
      return tokenError("invalid_grant", "redirect_uri is not registered.");
    }
    const consumed = await consumeAuthorizationCode({
      code,
      clientId: client.id,
      redirectUri,
      codeVerifier,
    });
    if (!consumed.ok) {
      return tokenError("invalid_grant", consumed.description);
    }
    const pair = await issueTokenPair({
      clientId: client.id,
      userId: consumed.userId,
      scopes: consumed.scopes,
      restriction: consumed.restriction,
    });
    return tokenResponse(pair);
  }

  if (grantType === "refresh_token") {
    const refreshToken = form.get("refresh_token");
    if (!refreshToken) {
      return tokenError("invalid_request", "refresh_token is required.");
    }
    const result = await rotateRefreshToken(refreshToken, client.id);
    if (!result.ok) {
      return tokenError(result.error, result.description);
    }
    return tokenResponse(result.pair);
  }

  return tokenError(
    "unsupported_grant_type",
    "Supported grant types: authorization_code, refresh_token.",
  );
}

export function OPTIONS() {
  return corsOptions();
}
