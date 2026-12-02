import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { oauthClients } from "@/lib/db/schema";

export type OAuthClientRow = typeof oauthClients.$inferSelect;

const CIMD_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // re-fetch metadata daily
const CIMD_MAX_BODY_BYTES = 64 * 1024;
const CIMD_FETCH_TIMEOUT_MS = 5_000;
const DCR_MAX_PER_IP_PER_HOUR = 10;

// ---------------------------------------------------------------------------
// Redirect URI policy (SPEC §5.3): exact string match against the registered
// array. Loopback http is allowed for desktop clients, with a variable port
// (RFC 8252 §7.3); every other non-HTTPS scheme is rejected.
// ---------------------------------------------------------------------------

export function isAcceptableRedirectUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  ) {
    return true;
  }
  return false;
}

export function redirectUriMatches(
  registered: string[],
  presented: string,
): boolean {
  if (registered.includes(presented)) return true;
  // Loopback: compare ignoring the port.
  let p: URL;
  try {
    p = new URL(presented);
  } catch {
    return false;
  }
  const isLoopback =
    p.protocol === "http:" &&
    (p.hostname === "localhost" || p.hostname === "127.0.0.1");
  if (!isLoopback) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        reg.protocol === "http:" &&
        reg.hostname === p.hostname &&
        reg.pathname === p.pathname
      );
    } catch {
      return false;
    }
  });
}

// ---------------------------------------------------------------------------
// DCR (RFC 7591) — a public, unauthenticated write endpoint; necessarily so.
// Registration alone grants nothing: a registered client is an inert row
// until a user approves it on the consent screen (SPEC §5.4).
// ---------------------------------------------------------------------------

export type DcrRequest = {
  client_name?: unknown;
  client_uri?: unknown;
  redirect_uris?: unknown;
};

export type DcrResult =
  | { ok: true; client: OAuthClientRow }
  | { ok: false; status: number; error: string; description: string };

export async function registerDcrClient(
  body: DcrRequest,
  ip: string | null,
): Promise<DcrResult> {
  if (ip) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(oauthClients)
      .where(
        and(
          eq(oauthClients.createdIp, ip),
          gt(oauthClients.createdAt, sql`now() - interval '1 hour'`),
        ),
      );
    if ((row?.count ?? 0) >= DCR_MAX_PER_IP_PER_HOUR) {
      return {
        ok: false,
        status: 429,
        error: "invalid_client_metadata",
        description: "Too many registrations from this address; retry later.",
      };
    }
  }

  const redirectUris = body.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    !redirectUris.every(
      (u) => typeof u === "string" && isAcceptableRedirectUri(u),
    )
  ) {
    return {
      ok: false,
      status: 400,
      error: "invalid_redirect_uri",
      description:
        "redirect_uris must be a non-empty array of HTTPS URLs or http://localhost / http://127.0.0.1 URLs.",
    };
  }

  const clientName =
    typeof body.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 200)
      : "Unnamed client";
  const clientUri =
    typeof body.client_uri === "string" ? body.client_uri.slice(0, 500) : null;

  const [client] = await db
    .insert(oauthClients)
    .values({
      clientId: `ofp_client_${randomBytes(16).toString("base64url")}`,
      registrationType: "dcr",
      clientName,
      clientUri,
      redirectUris: redirectUris as string[],
      createdIp: ip,
    })
    .returning();
  return { ok: true, client };
}

// ---------------------------------------------------------------------------
// CIMD — client_id is an HTTPS URL the client controls. Fetching it is
// SSRF-adjacent; every guard from SPEC §5.3 applies.
// ---------------------------------------------------------------------------

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) // CGNAT
    );
  }
  const lower = address.toLowerCase();
  return (
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fc") || // ULA fc00::/7
    lower.startsWith("fd") ||
    lower.startsWith("fe8") || // link-local fe80::/10
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb") ||
    lower.startsWith("::ffff:") // v4-mapped — recheck as v4
  );
}

async function assertPublicHost(hostname: string): Promise<void> {
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new Error("client_id host resolves to a private address");
    }
    return;
  }
  const results = await lookup(hostname, { all: true });
  if (results.length === 0) {
    throw new Error("client_id host does not resolve");
  }
  for (const r of results) {
    if (isPrivateAddress(r.address)) {
      throw new Error("client_id host resolves to a private address");
    }
  }
}

async function fetchCimdDocument(url: URL): Promise<Record<string, unknown>> {
  await assertPublicHost(url.hostname);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CIMD_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      // No cross-host redirects: refuse redirects outright — a compliant
      // metadata document lives at its own stable URL.
      redirect: "manual",
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error("client metadata URL must not redirect");
    }
    if (!res.ok) {
      throw new Error(`client metadata fetch failed (${res.status})`);
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error("empty metadata response");
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > CIMD_MAX_BODY_BYTES) {
        controller.abort();
        throw new Error("client metadata document too large");
      }
      chunks.push(value);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("client metadata is not a JSON object");
    }
    return parsed as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

// Resolve a client_id (opaque DCR id or CIMD https URL) to a client row,
// fetching/caching CIMD metadata as needed. Returns null when unknown.
export async function resolveClient(
  clientId: string,
): Promise<OAuthClientRow | null> {
  const existing = await db.query.oauthClients.findFirst({
    where: eq(oauthClients.clientId, clientId),
  });
  if (existing?.disabledAt) return null;
  // The built-in personal-token client has no redirect URIs and never goes
  // through the consent flow.
  if (existing?.registrationType === "builtin") return null;

  const isCimd = clientId.startsWith("https://");
  if (!isCimd) return existing ?? null;

  const fresh =
    existing?.metadataFetchedAt &&
    Date.now() - existing.metadataFetchedAt.getTime() < CIMD_CACHE_TTL_MS;
  if (existing && fresh) return existing;

  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;

  let doc: Record<string, unknown>;
  try {
    doc = await fetchCimdDocument(url);
  } catch {
    // Fetch failure: fall back to a stale cache if we have one.
    return existing ?? null;
  }

  // The document's own client_id must match the URL it was fetched from —
  // that binding is the mechanism's entire integrity story.
  if (doc.client_id !== clientId) return null;
  const redirectUris = Array.isArray(doc.redirect_uris)
    ? doc.redirect_uris.filter(
        (u): u is string => typeof u === "string" && isAcceptableRedirectUri(u),
      )
    : [];
  if (redirectUris.length === 0) return null;
  const clientName =
    typeof doc.client_name === "string" && doc.client_name.trim()
      ? doc.client_name.trim().slice(0, 200)
      : url.hostname;

  const [row] = await db
    .insert(oauthClients)
    .values({
      clientId,
      registrationType: "cimd",
      clientName,
      clientUri: typeof doc.client_uri === "string" ? doc.client_uri : null,
      redirectUris,
      metadataUrl: clientId,
      metadataFetchedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: oauthClients.clientId,
      set: {
        clientName,
        redirectUris,
        metadataFetchedAt: new Date(),
      },
    })
    .returning();
  return row ?? null;
}
