import { LEGACY_HOSTS, SITE_URL } from "@/lib/site";

// Browser-based MCP clients preflight the OAuth endpoints; every metadata
// route needs CORS including OPTIONS (SPEC §5.2).
export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

export function corsJson(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(data, {
    ...init,
    headers: { ...CORS_HEADERS, ...(init.headers ?? {}) },
  });
}

export function corsOptions(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

// The issuer for a metadata request. Agents connected before the move to
// offprint.io still discover OAuth on offprint.sh, and RFC 8414 requires the
// issuer to equal the origin they fetched it from — so legacy hosts get their
// own origin back. Their endpoints stay on that host (proxy.ts keeps them).
export function issuerFor(req: Request): string {
  const host = req.headers.get("host");
  if (host && LEGACY_HOSTS.has(host)) return `https://${host}`;
  return issuer();
}

// OAUTH_ISSUER when set (offprint.io sets it explicitly), else SITE_URL, so a
// self-hosted deployment only has to name its origin once.
export function issuer(): string {
  return (process.env.OAUTH_ISSUER ?? SITE_URL).replace(/\/$/, "");
}
