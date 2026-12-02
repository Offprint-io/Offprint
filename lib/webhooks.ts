import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { promises as dns, lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { after } from "next/server";
import { db } from "@/lib/db/client";
import {
  projects,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "@/lib/db/schema";
import { sendWebhookFailureEmail } from "@/lib/email";
import {
  type Entitlements,
  getEntitlements,
  UPGRADE_URL,
} from "@/lib/entitlements";
import { ToolError } from "@/lib/mcp/errors";
import { paywall } from "@/lib/paywall";
import { SITE_URL } from "@/lib/site";

// Webhooks: a signed POST to each of an owner's endpoints when something
// happens on a document they own. Decided 2026-10-12: sent once, right after
// the triggering write (Next's after(), so the response never waits), never
// retried and no cron. Every attempt is logged in webhook_deliveries; an
// endpoint that starts failing emails its owner once per outage and pauses
// itself after 10 failures in a row.

export const WEBHOOK_EVENT_TYPES = [
  "comment.created",
  "comment.replied",
  "comment.resolved",
  "document.review_requested",
  "document.approved",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export function isWebhookEventType(value: string): value is WebhookEventType {
  return (WEBHOOK_EVENT_TYPES as readonly string[]).includes(value);
}

// Consecutive failed deliveries that pause an endpoint.
export const AUTO_PAUSE_AFTER = 10;
// One attempt, so it gets a short leash: a slow receiver must not hold the
// function open.
const TIMEOUT_MS = 5_000;
// Deliveries kept per endpoint; older ones are trimmed as new ones land.
const KEEP_DELIVERIES = 100;
const MAX_URL_LENGTH = 2_000;

export type WebhookEndpoint = typeof webhookEndpoints.$inferSelect;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;

// ---------------------------------------------------------------------------
// The outside world, behind a seam: tests swap in a fake transport, resolver
// and scheduler so nothing real is ever sent (and nothing waits on after(),
// which only exists inside a request).
// ---------------------------------------------------------------------------

export type TransportRequest = {
  url: URL;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};
export type Transport = (req: TransportRequest) => Promise<{ status: number }>;

type Runtime = {
  transport: Transport;
  resolve: (hostname: string) => Promise<string[]>;
  schedule: (task: () => Promise<void>) => void;
};

const defaults: Runtime = {
  transport: httpTransport,
  resolve: async (hostname) =>
    (await dns.lookup(hostname, { all: true, verbatim: true })).map(
      (a) => a.address,
    ),
  schedule: (task) => {
    // Inside a request the delivery runs after the response is sent;
    // outside one (scripts) it just runs.
    try {
      after(task);
    } catch {
      void task();
    }
  },
};

let runtime: Runtime = { ...defaults };

// Tests only. Returns a function that restores the real runtime.
export function setWebhookRuntime(overrides: Partial<Runtime>): () => void {
  runtime = { ...runtime, ...overrides };
  return () => {
    runtime = { ...defaults };
  };
}

// ---------------------------------------------------------------------------
// SSRF guard. A webhook URL is user input that makes our server open a
// connection, so it must never reach our own network: https only, no
// credentials, and every address the host resolves to must be public. Checked
// when the endpoint is saved and again at each delivery (DNS can change), and
// the connection itself uses the checked addresses so a rebinding resolver
// can't swap one in between. Redirects are never followed.
// ---------------------------------------------------------------------------

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and broadcast
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local, including fd00:ec2::254 (AWS metadata)
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv6");
}

// An IPv6 address that carries an IPv4 one (mapped ::ffff:a.b.c.d, or the
// NAT64 prefix 64:ff9b::/96) is judged by the IPv4 address inside it.
function embeddedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = lower.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = lower.match(
    /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/,
  );
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, "ipv4");
  if (family === 6) {
    const v4 = embeddedIpv4(address);
    if (v4) return BLOCKED.check(v4, "ipv4");
    return BLOCKED.check(address, "ipv6");
  }
  // Not an address at all: refuse rather than guess.
  return true;
}

// Local development may point an endpoint at a receiver on this machine —
// by the name localhost only, and never in production.
function localDevHost(hostname: string): boolean {
  return process.env.NODE_ENV !== "production" && hostname === "localhost";
}

function unsafe(message: string): ToolError {
  return new ToolError("invalid_input", message);
}

// Throws invalid_input unless the URL is safe to deliver to right now.
export async function assertSafeWebhookUrl(raw: string): Promise<URL> {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_URL_LENGTH) {
    throw unsafe(`Webhook URLs are limited to ${MAX_URL_LENGTH} characters.`);
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw unsafe("That is not a valid URL. Use a full https:// address.");
  }
  // URL keeps IPv6 literals bracketed.
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const dev = localDevHost(hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && dev)) {
    throw unsafe("Webhook URLs must use https://.");
  }
  if (url.username || url.password) {
    throw unsafe(
      "Webhook URLs can't carry a username or password. Verify deliveries with the signature header instead.",
    );
  }
  if (dev) return url;

  const private_ =
    "Webhook URLs must point to a public internet address, not a private, loopback, link-local or metadata one.";
  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) throw unsafe(private_);
    return url;
  }
  let addresses: string[];
  try {
    addresses = await runtime.resolve(hostname);
  } catch {
    throw unsafe(`The host ${hostname} could not be resolved.`);
  }
  if (addresses.length === 0) {
    throw unsafe(`The host ${hostname} could not be resolved.`);
  }
  if (addresses.some(isBlockedAddress)) throw unsafe(private_);
  return url;
}

// The connection's own DNS lookup, filtered: the socket can only ever open
// to an address that passed the guard.
const guardedLookup: typeof dnsLookup = ((
  hostname: string,
  options: unknown,
  callback: unknown,
) => {
  const cb = (typeof options === "function" ? options : callback) as (
    err: NodeJS.ErrnoException | null,
    address?: string | { address: string; family: number }[],
    family?: number,
  ) => void;
  const opts = (typeof options === "object" && options) || {};
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return cb(err);
    const allowed = localDevHost(hostname)
      ? addresses
      : addresses.filter((a) => !isBlockedAddress(a.address));
    if (allowed.length === 0 || allowed.length !== addresses.length) {
      const blocked = new Error(
        `${hostname} resolves to a non-public address`,
      ) as NodeJS.ErrnoException;
      blocked.code = "EBLOCKED";
      return cb(blocked);
    }
    if ((opts as { all?: boolean }).all) return cb(null, allowed);
    cb(null, allowed[0].address, allowed[0].family);
  });
}) as typeof dnsLookup;

// node:http rather than fetch: it takes a lookup hook (above) and never
// follows a redirect.
export function httpTransport(
  req: TransportRequest,
): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const client = req.url.protocol === "http:" ? http : https;
    const request = client.request(
      req.url,
      {
        method: "POST",
        headers: {
          ...req.headers,
          "Content-Length": String(Buffer.byteLength(req.body)),
        },
        lookup: guardedLookup,
        // No pooled keep-alive sockets: every delivery opens its own
        // connection, through the guarded lookup.
        agent: false,
      },
      (res) => {
        clearTimeout(timer);
        // The body is never read; drain it so the socket closes.
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      },
    );
    // One deadline for the whole attempt — lookup, connect, TLS, and the
    // wait for a status line.
    const timer = setTimeout(() => {
      request.destroy(new Error(`timed out after ${req.timeoutMs}ms`));
    }, req.timeoutMs);
    request.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    request.end(req.body);
  });
}

// ---------------------------------------------------------------------------
// Signing. The receiver recomputes HMAC-SHA256 over `${timestamp}.${body}`
// with its secret and compares; the timestamp is inside the signature so a
// captured delivery can't be replayed later with a fresh one.
// ---------------------------------------------------------------------------

export function webhookSignature(
  secret: string,
  timestamp: number,
  body: string,
): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

function newSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

// ---------------------------------------------------------------------------
// Endpoints: the owner's own records. Entitlements: the webhooks feature to
// have any, maxWebhooks for how many (Free 0, Pro 5, Team 50).
// ---------------------------------------------------------------------------

function allowedEndpoints(ent: Entitlements): number | null {
  return ent.webhooks ? ent.maxWebhooks : 0;
}

export function parseEventTypes(values: string[]): WebhookEventType[] {
  const picked = [...new Set(values)].filter(isWebhookEventType);
  if (picked.length === 0) {
    throw new ToolError(
      "invalid_input",
      `Choose at least one event: ${WEBHOOK_EVENT_TYPES.join(", ")}.`,
    );
  }
  return picked;
}

type EndpointConfig = {
  userId: string;
  url: string;
  eventTypes: string[];
  projectIds?: string[];
};

// The part of an endpoint the owner edits, checked the same way on create
// and on update.
async function validatedConfig(input: EndpointConfig) {
  const eventTypes = parseEventTypes(input.eventTypes);
  const url = await assertSafeWebhookUrl(input.url);
  const projectIds = [...new Set(input.projectIds ?? [])];
  if (projectIds.length > 0) {
    const owned = await db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.ownerId, input.userId),
          isNull(projects.deletedAt),
          inArray(projects.id, projectIds),
        ),
      );
    if (owned.length !== projectIds.length) {
      throw new ToolError(
        "not_found",
        "You own no project with one of those ids. A webhook can be limited to your own projects.",
      );
    }
  }
  return {
    url: url.toString(),
    eventTypes,
    projectIds: projectIds.length > 0 ? projectIds : null,
  };
}

export async function createWebhookEndpoint(input: {
  userId: string;
  url: string;
  eventTypes: string[];
  // Empty or omitted: every project. Otherwise only these, all of them yours.
  projectIds?: string[];
}): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
  const ent = await getEntitlements(input.userId);
  if (!ent.webhooks) {
    throw await paywall(
      input.userId,
      "webhooks",
      new ToolError(
        "forbidden",
        `Webhooks need a plan that includes them. Upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
  const [{ n }] = await db
    .select({ n: count() })
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.ownerId, input.userId));
  if (ent.maxWebhooks !== null && n >= ent.maxWebhooks) {
    throw await paywall(
      input.userId,
      "webhooks",
      new ToolError(
        "quota_exceeded",
        `You have ${n} webhook endpoint${n === 1 ? "" : "s"}, the limit on your plan (${ent.maxWebhooks}). Delete one first, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }
  const config = await validatedConfig(input);
  const secret = newSecret();
  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({
      ownerId: input.userId,
      ...config,
      secret,
    })
    .returning();
  return { endpoint, secret };
}

async function ownEndpoint(userId: string, endpointId: string) {
  const endpoint = await db.query.webhookEndpoints.findFirst({
    where: and(
      eq(webhookEndpoints.id, endpointId),
      eq(webhookEndpoints.ownerId, userId),
    ),
  });
  if (!endpoint) {
    throw new ToolError(
      "not_found",
      "No webhook endpoint of yours has that id.",
    );
  }
  return endpoint;
}

// Changes where, what and for which projects an endpoint sends. The secret
// stays. A new URL is a new receiver, so its delivery history starts over
// (failure count and the once-only email), while a pause stays as it was.
export async function updateWebhookEndpoint(
  input: EndpointConfig & {
    endpointId: string;
  },
) {
  const endpoint = await ownEndpoint(input.userId, input.endpointId);
  const ent = await getEntitlements(input.userId);
  if (!ent.webhooks) {
    throw await paywall(
      input.userId,
      "webhooks",
      new ToolError(
        "forbidden",
        `Webhooks need a plan that includes them. Upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
  const config = await validatedConfig(input);
  const moved = config.url !== endpoint.url;
  const [updated] = await db
    .update(webhookEndpoints)
    .set({
      ...config,
      ...(moved
        ? {
            lastDeliveryOk: null,
            consecutiveFailures: 0,
            failureEmailedAt: null,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(webhookEndpoints.id, endpoint.id))
    .returning();
  return updated;
}

export async function pauseWebhookEndpoint(userId: string, endpointId: string) {
  const endpoint = await ownEndpoint(userId, endpointId);
  if (endpoint.pausedAt) return endpoint;
  const [updated] = await db
    .update(webhookEndpoints)
    .set({ pausedAt: new Date(), pausedReason: "owner", updatedAt: new Date() })
    .where(eq(webhookEndpoints.id, endpoint.id))
    .returning();
  return updated;
}

// Resuming starts the failure count over: the owner says the receiver is
// back. An endpoint paused because the plan no longer covers it stays
// paused until the plan does.
export async function resumeWebhookEndpoint(
  userId: string,
  endpointId: string,
) {
  const endpoint = await ownEndpoint(userId, endpointId);
  if (!endpoint.pausedAt) return endpoint;
  if (endpoint.pausedReason === "plan") {
    throw await paywall(
      userId,
      "webhooks",
      new ToolError(
        "quota_exceeded",
        `This endpoint is paused because your plan covers fewer webhook endpoints than you have. Delete another endpoint, or upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
  const [updated] = await db
    .update(webhookEndpoints)
    .set({
      pausedAt: null,
      pausedReason: null,
      consecutiveFailures: 0,
      updatedAt: new Date(),
    })
    .where(eq(webhookEndpoints.id, endpoint.id))
    .returning();
  return updated;
}

export async function deleteWebhookEndpoint(
  userId: string,
  endpointId: string,
) {
  const endpoint = await ownEndpoint(userId, endpointId);
  await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, endpoint.id));
  // A slot opened: an endpoint the plan had paused may fit again.
  await applyWebhookLimits(userId);
  return { deleted: true as const };
}

// Lapse and downgrade: endpoints beyond the plan's limit pause (oldest are
// kept running), and are never deleted. When the plan allows more again,
// the ones the plan paused resume by themselves; endpoints paused by their
// owner or by failures are left alone. Runs before every dispatch and on the
// settings page, so it holds however the plan changed (a grant expiring has
// no hook of its own).
export async function applyWebhookLimits(
  userId: string,
  ent?: Entitlements,
): Promise<void> {
  const limit = allowedEndpoints(ent ?? (await getEntitlements(userId)));
  const rows = await db
    .select({
      id: webhookEndpoints.id,
      pausedReason: webhookEndpoints.pausedReason,
    })
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.ownerId, userId))
    .orderBy(asc(webhookEndpoints.createdAt), asc(webhookEndpoints.id));
  const within = (i: number) => limit === null || i < limit;
  const toPause = rows
    .filter((r, i) => !within(i) && r.pausedReason !== "plan")
    .map((r) => r.id);
  const toResume = rows
    .filter((r, i) => within(i) && r.pausedReason === "plan")
    .map((r) => r.id);
  const now = new Date();
  if (toPause.length) {
    await db
      .update(webhookEndpoints)
      .set({ pausedAt: now, pausedReason: "plan", updatedAt: now })
      .where(inArray(webhookEndpoints.id, toPause));
  }
  if (toResume.length) {
    await db
      .update(webhookEndpoints)
      .set({ pausedAt: null, pausedReason: null, updatedAt: now })
      .where(inArray(webhookEndpoints.id, toResume));
  }
}

export type EndpointListing = WebhookEndpoint & {
  // Empty: every project.
  projectNames: string[];
  deliveries: WebhookDelivery[];
};

// The settings page: every endpoint with its most recent deliveries.
export async function listWebhookEndpoints(
  userId: string,
  opts: { deliveries?: number } = {},
): Promise<EndpointListing[]> {
  await applyWebhookLimits(userId);
  const rows = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.ownerId, userId))
    .orderBy(asc(webhookEndpoints.createdAt), asc(webhookEndpoints.id));
  const names = await projectNameMap(rows.flatMap((r) => r.projectIds ?? []));
  const take = opts.deliveries ?? 10;
  return Promise.all(
    rows.map(async (endpoint) => ({
      ...endpoint,
      projectNames: namesOf(endpoint, names),
      deliveries: take > 0 ? await recentDeliveries(endpoint.id, take) : [],
    })),
  );
}

async function projectNameMap(ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(inArray(projects.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// Names in the order chosen; a since-deleted project reads as "a deleted
// project" rather than vanishing, so the scope never looks wider than it is.
function namesOf(endpoint: WebhookEndpoint, names: Map<string, string>) {
  return (endpoint.projectIds ?? []).map(
    (id) => names.get(id) ?? "a deleted project",
  );
}

function recentDeliveries(endpointId: string, take: number) {
  return db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))
    .orderBy(desc(webhookDeliveries.attemptedAt))
    .limit(take);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DELIVERIES_PER_PAGE = 20;

export type DeliveryFilters = {
  status?: "succeeded" | "failed";
  eventType?: WebhookEventType;
};

export type DeliveriesPage = {
  endpoint: WebhookEndpoint & { projectNames: string[] };
  // This page's attempts, newest first.
  deliveries: WebhookDelivery[];
  // The attempts matching the filters, and how many of those failed.
  total: number;
  failed: number;
  // Every attempt still on file for the endpoint, filters or not.
  overall: number;
  // The filters actually applied (unknown values are dropped).
  filters: DeliveryFilters;
  // 1-based and clamped to the pages that exist.
  page: number;
  pageSize: number;
  pageCount: number;
};

// One endpoint and one page of its deliveries, newest first, for its
// deliveries page. The filtering, the counts, the paging and the ordering all
// happen in the database: one aggregate for the counts, then a LIMIT/OFFSET
// read of just the requested page, tie-broken on id so pages never overlap.
// Null when there is no such endpoint or it belongs to someone else, so the
// page can't tell the two apart.
export async function getWebhookEndpointDeliveries(
  userId: string,
  endpointId: string,
  opts: {
    page?: number;
    pageSize?: number;
    status?: string;
    eventType?: string;
  } = {},
): Promise<DeliveriesPage | null> {
  if (!UUID.test(endpointId)) return null;
  await applyWebhookLimits(userId);
  const [row] = await db
    .select()
    .from(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.id, endpointId),
        eq(webhookEndpoints.ownerId, userId),
      ),
    );
  if (!row) return null;

  const filters: DeliveryFilters = {};
  if (opts.status === "succeeded" || opts.status === "failed") {
    filters.status = opts.status;
  }
  if (opts.eventType && isWebhookEventType(opts.eventType)) {
    filters.eventType = opts.eventType;
  }
  const matching = and(
    eq(webhookDeliveries.endpointId, endpointId),
    filters.status ? eq(webhookDeliveries.status, filters.status) : undefined,
    filters.eventType
      ? eq(webhookDeliveries.eventType, filters.eventType)
      : undefined,
  );

  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      failed: sql<number>`(count(*) filter (where ${webhookDeliveries.status} = 'failed'))::int`,
    })
    .from(webhookDeliveries)
    .where(matching);
  const [all] = await db
    .select({ overall: sql<number>`count(*)::int` })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId));

  const pageSize = Math.max(
    1,
    Math.floor(opts.pageSize ?? DELIVERIES_PER_PAGE),
  );
  const pageCount = Math.max(1, Math.ceil(counts.total / pageSize));
  const asked = Math.floor(opts.page ?? 1);
  const page = Math.min(
    Math.max(Number.isFinite(asked) ? asked : 1, 1),
    pageCount,
  );

  const deliveries = await db
    .select()
    .from(webhookDeliveries)
    .where(matching)
    .orderBy(desc(webhookDeliveries.attemptedAt), desc(webhookDeliveries.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    endpoint: {
      ...row,
      projectNames: namesOf(row, await projectNameMap(row.projectIds ?? [])),
    },
    deliveries,
    total: counts.total,
    failed: counts.failed,
    overall: all.overall,
    filters,
    page,
    pageSize,
    pageCount,
  };
}

// ---------------------------------------------------------------------------
// Emitting and delivering.
// ---------------------------------------------------------------------------

export type WebhookPayload = Record<string, unknown> & {
  id: string;
  type: WebhookEventType;
  at: string;
};

export function webhookOrigin(): string {
  return (process.env.OAUTH_ISSUER ?? SITE_URL).replace(/\/$/, "");
}

// Called after the triggering write has committed. Everything else — which
// endpoints want it, building the payload, the POSTs — happens after the
// response, and never throws into the caller.
export function emitWebhookEvent(input: {
  // The document's owner: their endpoints, their plan.
  ownerId: string;
  projectId: string;
  type: WebhookEventType;
  // Built only when some endpoint wants the event.
  payload: () => Promise<(Record<string, unknown> & { at: string }) | null>;
}): void {
  runtime.schedule(async () => {
    try {
      await dispatch(input);
    } catch (err) {
      console.error(`[webhooks] ${input.type} dispatch failed:`, err);
    }
  });
}

async function dispatch(input: Parameters<typeof emitWebhookEvent>[0]) {
  const ent = await getEntitlements(input.ownerId);
  await applyWebhookLimits(input.ownerId, ent);
  const targets = await db
    .select()
    .from(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.ownerId, input.ownerId),
        sql`${webhookEndpoints.pausedAt} is null`,
        sql`${input.type} = any(${webhookEndpoints.eventTypes})`,
        sql`(${webhookEndpoints.projectIds} is null or ${input.projectId}::uuid = any(${webhookEndpoints.projectIds}))`,
      ),
    );
  if (targets.length === 0) return;
  const built = await input.payload();
  if (!built) return;
  const payload: WebhookPayload = {
    id: randomUUID(),
    type: input.type,
    ...built,
  };
  await Promise.all(targets.map((t) => deliver(t, payload)));
}

async function deliver(endpoint: WebhookEndpoint, payload: WebhookPayload) {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const started = Date.now();
  let status: number | null = null;
  let error: string | null = null;
  try {
    // Re-checked at send time: the host's DNS may have changed since save.
    const url = await assertSafeWebhookUrl(endpoint.url);
    const res = await runtime.transport({
      url,
      body,
      timeoutMs: TIMEOUT_MS,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Offprint-Webhooks/1.0",
        "Offprint-Event": payload.type,
        "Offprint-Event-Id": payload.id,
        "Offprint-Timestamp": String(timestamp),
        "Offprint-Signature": webhookSignature(
          endpoint.secret,
          timestamp,
          body,
        ),
      },
    });
    status = res.status;
    if (status >= 300 && status < 400) {
      error = `Redirect (${status}) not followed`;
    } else if (status < 200 || status >= 300) {
      error = `Endpoint answered ${status}`;
    }
  } catch (err) {
    error =
      err instanceof ToolError
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
  }
  const ok = error === null;
  await db.insert(webhookDeliveries).values({
    endpointId: endpoint.id,
    eventId: payload.id,
    eventType: payload.type,
    payload,
    status: ok ? "succeeded" : "failed",
    responseCode: status,
    error: error?.slice(0, 500) ?? null,
    durationMs: Date.now() - started,
  });
  await recordOutcome(endpoint, ok, error);
  await db.execute(sql`
    delete from ${webhookDeliveries}
    where ${webhookDeliveries.endpointId} = ${endpoint.id}
      and ${webhookDeliveries.id} not in (
        select ${webhookDeliveries.id} from ${webhookDeliveries}
        where ${webhookDeliveries.endpointId} = ${endpoint.id}
        order by ${webhookDeliveries.attemptedAt} desc
        limit ${KEEP_DELIVERIES}
      )`);
}

// The capped failure email, as one atomic statement so two deliveries
// failing at once can't both mail: the email belongs to whichever update
// flips last_delivery_ok from "true or never run" to false. SET reads the
// row as it was; RETURNING reads it as written, so failure_emailed_at equals
// this statement's now() exactly when this statement set it.
async function recordOutcome(
  endpoint: WebhookEndpoint,
  ok: boolean,
  error: string | null,
) {
  if (ok) {
    await db
      .update(webhookEndpoints)
      .set({
        lastDeliveryOk: true,
        consecutiveFailures: 0,
        failureEmailedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(webhookEndpoints.id, endpoint.id));
    return;
  }
  const [row] = await db
    .update(webhookEndpoints)
    .set({
      lastDeliveryOk: false,
      consecutiveFailures: sql`${webhookEndpoints.consecutiveFailures} + 1`,
      failureEmailedAt: sql`case when ${webhookEndpoints.lastDeliveryOk} is distinct from false then now() else ${webhookEndpoints.failureEmailedAt} end`,
      pausedAt: sql`case when ${webhookEndpoints.pausedAt} is null and ${webhookEndpoints.consecutiveFailures} + 1 >= ${AUTO_PAUSE_AFTER} then now() else ${webhookEndpoints.pausedAt} end`,
      pausedReason: sql`case when ${webhookEndpoints.pausedAt} is null and ${webhookEndpoints.consecutiveFailures} + 1 >= ${AUTO_PAUSE_AFTER} then 'failures' else ${webhookEndpoints.pausedReason} end`,
      updatedAt: new Date(),
    })
    .where(eq(webhookEndpoints.id, endpoint.id))
    .returning({
      shouldEmail: sql<boolean>`${webhookEndpoints.failureEmailedAt} = now()`,
    });
  if (!row?.shouldEmail) return;
  const owner = await db.query.users.findFirst({
    where: eq(users.id, endpoint.ownerId),
    columns: { email: true, deletedAt: true, suspendedAt: true },
  });
  if (!owner || owner.deletedAt || owner.suspendedAt) return;
  await sendWebhookFailureEmail({
    to: owner.email,
    endpointUrl: endpoint.url,
    error: error ?? "Delivery failed",
    settingsUrl: `${webhookOrigin()}/settings/webhooks`,
    pauseAfter: AUTO_PAUSE_AFTER,
  });
}
