import {
  type OAuthClientRow,
  redirectUriMatches,
  resolveClient,
} from "./clients";
import { SCOPES } from "./tokens";

export type AuthorizeParams = {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
};

export type AuthorizeValidation =
  // Client and redirect URI are trustworthy; errors may be redirected.
  | {
      ok: true;
      client: OAuthClientRow;
      redirectUri: string;
      scopes: string[];
      state: string | null;
      codeChallenge: string;
      resource: string | null;
    }
  // Never redirect: the client or redirect URI itself failed validation.
  | { ok: false; fatal: true; message: string }
  // Redirect to the (validated) redirect URI with an OAuth error.
  | {
      ok: false;
      fatal: false;
      redirectUri: string;
      state: string | null;
      error: string;
      message: string;
    };

export async function validateAuthorizeRequest(
  params: AuthorizeParams,
): Promise<AuthorizeValidation> {
  const clientId = params.client_id;
  if (!clientId) {
    return { ok: false, fatal: true, message: "client_id is missing." };
  }
  const client = await resolveClient(clientId);
  if (!client) {
    return {
      ok: false,
      fatal: true,
      message:
        "Unknown client. The client may need to register first (POST /oauth/register), or its metadata document could not be fetched.",
    };
  }

  const redirectUri = params.redirect_uri;
  if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) {
    return {
      ok: false,
      fatal: true,
      message:
        "redirect_uri is missing or not registered for this client. Refusing to redirect anywhere else.",
    };
  }

  const state = params.state ?? null;
  const fail = (error: string, message: string): AuthorizeValidation => ({
    ok: false,
    fatal: false,
    redirectUri,
    state,
    error,
    message,
  });

  if (params.response_type !== "code") {
    return fail(
      "unsupported_response_type",
      "Only response_type=code is supported.",
    );
  }
  // PKCE S256 required; plain rejected (SPEC §5.5).
  if (!params.code_challenge) {
    return fail("invalid_request", "PKCE code_challenge is required.");
  }
  if (params.code_challenge_method !== "S256") {
    return fail(
      "invalid_request",
      "code_challenge_method must be S256; 'plain' is not accepted.",
    );
  }

  const requested = (params.scope ?? "").split(/\s+/).filter(Boolean);
  const known = new Set<string>(SCOPES);
  const scopes = requested.length
    ? requested.filter((s) => known.has(s))
    : [...SCOPES];
  if (scopes.length === 0) {
    return fail("invalid_scope", `Supported scopes: ${SCOPES.join(", ")}.`);
  }

  return {
    ok: true,
    client,
    redirectUri,
    scopes,
    state,
    codeChallenge: params.code_challenge,
    resource: params.resource ?? null,
  };
}

export function errorRedirectUrl(
  v: Extract<AuthorizeValidation, { ok: false; fatal: false }>,
): string {
  const url = new URL(v.redirectUri);
  url.searchParams.set("error", v.error);
  url.searchParams.set("error_description", v.message);
  if (v.state) url.searchParams.set("state", v.state);
  return url.toString();
}
