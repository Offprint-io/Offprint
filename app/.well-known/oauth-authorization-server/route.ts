import { corsJson, corsOptions, issuerFor } from "@/lib/oauth/http";
import { SCOPES } from "@/lib/oauth/tokens";

// RFC 8414. The issuer MUST exactly equal the origin this document was
// fetched from, or strict clients reject it (SPEC §5.2).
export async function GET(req: Request) {
  const base = issuerFor(req);
  return corsJson({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...SCOPES],
  });
}

export function OPTIONS() {
  return corsOptions();
}
