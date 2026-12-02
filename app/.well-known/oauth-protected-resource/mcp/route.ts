import { corsJson, corsOptions, issuerFor } from "@/lib/oauth/http";
import { SCOPES } from "@/lib/oauth/tokens";

// RFC 9728 — points MCP clients at OUR authorization server, never a
// vendor's (SPEC §5, guardrail G8).
export async function GET(req: Request) {
  const base = issuerFor(req);
  return corsJson({
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
  });
}

export function OPTIONS() {
  return corsOptions();
}
