import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";
import { getEntitlements } from "@/lib/entitlements";

// The audit log: every tool call made with an OAuth connection or an API key
// is recorded on the account the credential acts for — who (key or client),
// what (tool, document, project) and how it ended. Calls made through the
// MCP transport and the HTTP API both pass lib/mcp/tools.ts's wrap(), which
// calls recordToolCall. Reading is limited to the plan's auditDays; the
// download is the auditExport feature.

export type CredentialType = "oauth" | "personal";

export type AuditEvent = {
  id: string;
  occurredAt: Date;
  credentialType: CredentialType;
  tokenId: string | null;
  credentialLabel: string;
  oauthClientId: string | null;
  tool: string;
  readOnly: boolean;
  outcome: string;
  documentRef: string | null;
  projectRef: string | null;
};

// Tools that only read, filled in as registerTools registers them.
const READ_ONLY_TOOLS = new Set<string>();
export function markReadOnlyTool(name: string): void {
  READ_ONLY_TOOLS.add(name);
}

const MAX_REF = 200;

function ref(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim().slice(0, MAX_REF)
    : null;
}

// Best-effort: an audit failure must never fail the call it describes.
export async function recordToolCall(input: {
  tool: string;
  outcome: string;
  args: unknown;
  extra: Record<string, unknown> | undefined;
}): Promise<void> {
  const { extra } = input;
  const userId = typeof extra?.userId === "string" ? extra.userId : null;
  if (!userId) return;
  const args = (input.args ?? {}) as Record<string, unknown>;
  const personal = extra?.tokenType === "personal";
  try {
    await db.insert(auditEvents).values({
      userId,
      credentialType: personal ? "personal" : "oauth",
      tokenId:
        personal && typeof extra?.tokenId === "string" ? extra.tokenId : null,
      credentialLabel:
        typeof extra?.oauthClientName === "string"
          ? extra.oauthClientName
          : "Unknown client",
      oauthClientId:
        typeof extra?.oauthClientId === "string" ? extra.oauthClientId : null,
      tool: input.tool,
      readOnly: READ_ONLY_TOOLS.has(input.tool),
      outcome: input.outcome,
      documentRef: ref(args.document_id) ?? ref(args.slug),
      projectRef: ref(args.project),
    });
  } catch (err) {
    console.error("audit: could not record tool call", err);
  }
}

export type AuditFilter = {
  // A personal token id, or "oauth:<oauth client id>" for a connection.
  credential?: string;
  tool?: string;
  // Only calls that changed something.
  writesOnly?: boolean;
  // Only calls that did not succeed.
  failuresOnly?: boolean;
  from?: Date;
  to?: Date;
  limit?: number;
};

export const AUDIT_PAGE_SIZE = 20;
const EXPORT_MAX = 50_000;

function cutoff(days: number | null): Date | null {
  return days === null ? null : new Date(Date.now() - days * 86_400_000);
}

function conditions(userId: string, days: number | null, f: AuditFilter) {
  const conds = [eq(auditEvents.userId, userId)];
  const floor = cutoff(days);
  if (floor) conds.push(gte(auditEvents.occurredAt, floor));
  if (f.credential) {
    if (f.credential.startsWith("oauth:")) {
      const id = f.credential.slice("oauth:".length);
      conds.push(eq(auditEvents.credentialType, "oauth"));
      conds.push(sql`${auditEvents.oauthClientId}::text = ${id}`);
    } else {
      conds.push(sql`${auditEvents.tokenId}::text = ${f.credential}`);
    }
  }
  if (f.tool) conds.push(eq(auditEvents.tool, f.tool));
  if (f.writesOnly) conds.push(eq(auditEvents.readOnly, false));
  if (f.failuresOnly) conds.push(sql`${auditEvents.outcome} <> 'ok'`);
  if (f.from) conds.push(gte(auditEvents.occurredAt, f.from));
  if (f.to) conds.push(lt(auditEvents.occurredAt, f.to));
  return and(...conds);
}

// The owner's log, newest first, within what their plan keeps.
export async function listAuditEvents(
  userId: string,
  filter: AuditFilter = {},
): Promise<AuditEvent[]> {
  const ent = await getEntitlements(userId);
  const rows = await db
    .select()
    .from(auditEvents)
    .where(conditions(userId, ent.auditDays, filter))
    .orderBy(desc(auditEvents.occurredAt))
    .limit(Math.min(filter.limit ?? AUDIT_PAGE_SIZE, EXPORT_MAX));
  return rows.map(toEvent);
}

export type AuditPage = {
  events: AuditEvent[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

// One page of the log, newest first. The page is clamped into range, so a
// stale link past the end lands on the last page rather than an empty one.
export async function pageAuditEvents(
  userId: string,
  filter: AuditFilter,
  requestedPage: number,
  pageSize = AUDIT_PAGE_SIZE,
): Promise<AuditPage> {
  const ent = await getEntitlements(userId);
  const where = conditions(userId, ent.auditDays, filter);
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(where);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(
    Math.max(Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1, 1),
    pageCount,
  );
  const rows = await db
    .select()
    .from(auditEvents)
    .where(where)
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return { events: rows.map(toEvent), total, page, pageSize, pageCount };
}

function toEvent(r: typeof auditEvents.$inferSelect): AuditEvent {
  return {
    id: r.id,
    occurredAt: r.occurredAt,
    credentialType: r.credentialType as CredentialType,
    tokenId: r.tokenId,
    credentialLabel: r.credentialLabel,
    oauthClientId: r.oauthClientId,
    tool: r.tool,
    readOnly: r.readOnly,
    outcome: r.outcome,
    documentRef: r.documentRef,
    projectRef: r.projectRef,
  };
}

export type AuditCredential = {
  key: string;
  type: CredentialType;
  label: string;
  calls: number;
  lastAt: Date;
};

// Each credential that appears in the visible window, for the filter and the
// per-credential summary. The label is the most recent one used.
export async function listAuditCredentials(
  userId: string,
): Promise<AuditCredential[]> {
  const ent = await getEntitlements(userId);
  const key = sql<string>`case when ${auditEvents.credentialType} = 'personal'
    then ${auditEvents.tokenId}::text
    else 'oauth:' || ${auditEvents.oauthClientId}::text end`;
  const rows = await db
    .select({
      key,
      type: auditEvents.credentialType,
      label: sql<string>`(array_agg(${auditEvents.credentialLabel} order by ${auditEvents.occurredAt} desc))[1]`,
      calls: sql<number>`count(*)::int`,
      lastAt: sql<Date>`max(${auditEvents.occurredAt})`,
    })
    .from(auditEvents)
    .where(conditions(userId, ent.auditDays, {}))
    .groupBy(key, auditEvents.credentialType)
    .orderBy(sql`max(${auditEvents.occurredAt}) desc`);
  return rows.map((r) => ({
    key: r.key,
    type: r.type as CredentialType,
    label: r.label,
    calls: r.calls,
    lastAt: new Date(r.lastAt),
  }));
}

// Everything the filter matches within the plan's window, for download.
// Gated by the auditExport feature.
export async function exportAuditEvents(
  userId: string,
  filter: AuditFilter = {},
): Promise<AuditEvent[]> {
  return listAuditEvents(userId, { ...filter, limit: EXPORT_MAX });
}

export const CSV_COLUMNS = [
  "occurred_at",
  "credential_type",
  "credential",
  "credential_id",
  "tool",
  "read_only",
  "outcome",
  "document",
  "project",
] as const;

function cell(value: string): string {
  // Neutralise spreadsheet formulas in agent-controlled text, then quote.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function auditEventsToCsv(events: AuditEvent[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const e of events) {
    lines.push(
      [
        e.occurredAt.toISOString(),
        e.credentialType,
        e.credentialLabel,
        e.tokenId ?? e.oauthClientId ?? "",
        e.tool,
        String(e.readOnly),
        e.outcome,
        e.documentRef ?? "",
        e.projectRef ?? "",
      ]
        .map(cell)
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

// Delete rows past each account's retention. Rows past the plan window are
// already hidden; this reclaims them. Null auditDays keeps everything.
export async function pruneAuditEvents(): Promise<number> {
  const owners = await db
    .selectDistinct({ userId: auditEvents.userId })
    .from(auditEvents);
  let removed = 0;
  for (const { userId } of owners) {
    const { auditDays } = await getEntitlements(userId);
    const floor = cutoff(auditDays);
    if (!floor) continue;
    const gone = await db
      .delete(auditEvents)
      .where(
        and(eq(auditEvents.userId, userId), lt(auditEvents.occurredAt, floor)),
      )
      .returning({ id: auditEvents.id });
    removed += gone.length;
  }
  return removed;
}
