import { randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  directories,
  documents,
  oauthClients,
  oauthTokens,
} from "@/lib/db/schema";
import { getEntitlements, UPGRADE_URL } from "@/lib/entitlements";
import { ToolError } from "@/lib/mcp/errors";
import {
  directoryIdsUnder,
  parseRestriction,
  type TokenRestriction,
} from "@/lib/oauth/restriction";
import { hashToken, SCOPES } from "@/lib/oauth/tokens";
import { paywall } from "@/lib/paywall";
import { listProjectsFor } from "@/lib/projects";

// UI-generated bearer tokens (decision 5, 10, 11): rows in oauth_tokens with
// type = 'personal' under one built-in client, no refresh token, hash only.
// They work as `Authorization: Bearer ...` against /mcp.

export const PERSONAL_CLIENT_ID = "offprint:personal-access-token";

export const EXPIRY_CHOICES = {
  "30d": 30,
  "90d": 90,
  "1y": 365,
  never: null,
} as const;
export type ExpiryChoice = keyof typeof EXPIRY_CHOICES;
export const DEFAULT_EXPIRY: ExpiryChoice = "1y";

// "Never" is stored as a date no clock will reach; the UI shows it as never.
const NEVER = new Date("9999-12-31T00:00:00Z");
export function neverExpires(date: Date): boolean {
  return date.getUTCFullYear() >= 9000;
}

async function personalClientId(): Promise<string> {
  await db
    .insert(oauthClients)
    .values({
      clientId: PERSONAL_CLIENT_ID,
      registrationType: "builtin",
      clientName: "Personal access token",
      redirectUris: [],
    })
    .onConflictDoNothing({ target: oauthClients.clientId });
  const row = await db.query.oauthClients.findFirst({
    where: eq(oauthClients.clientId, PERSONAL_CLIENT_ID),
  });
  if (!row) throw new Error("personal token client missing");
  return row.id;
}

// Scoping is the Pro lever: Free gets full-account access only, whether the
// token is personal or an OAuth connection. Used by both creation paths.
export async function assertScopingAllowed(
  userId: string,
  restriction: TokenRestriction | null,
  scopes: readonly string[],
): Promise<void> {
  const readOnly = !scopes.includes("docs:write");
  if (!restriction && !readOnly) return;
  const ent = await getEntitlements(userId);
  if (!ent.scopedConnections) {
    throw await paywall(
      userId,
      "scoped_connections",
      new ToolError(
        "forbidden",
        `Restricting a connection to projects, directories or read-only access needs a plan that includes scoped connections. Upgrade at ${UPGRADE_URL}.`,
      ),
    );
  }
}

// A restriction may only name projects the user can reach, and directories
// that exist in them.
export async function validateRestriction(
  userId: string,
  input: unknown,
): Promise<TokenRestriction | null> {
  if (input === null || input === undefined) return null;
  const restriction = parseRestriction(input);
  if (!restriction) {
    throw new ToolError(
      "invalid_input",
      "The restriction is malformed. Pick at least one project, and use a directory path like 'research/notes'.",
    );
  }
  const reachable = new Set(
    (await listProjectsFor(userId)).map((l) => l.project.id),
  );
  for (const entry of restriction.projects) {
    if (!reachable.has(entry.projectId)) {
      throw new ToolError(
        "not_found",
        "One of the chosen projects does not exist or is not yours to share.",
      );
    }
    if (entry.directoryPath) {
      const ids = await directoryIdsUnder(entry.projectId, entry.directoryPath);
      if (ids.length === 0) {
        throw new ToolError(
          "not_found",
          `The directory '${entry.directoryPath}' does not exist in that project.`,
        );
      }
    }
  }
  return restriction;
}

export type PersonalToken = {
  id: string;
  label: string;
  scopes: string[];
  restriction: TokenRestriction | null;
  expiresAt: Date;
  lastUsedAt: Date | null;
  createdAt: Date;
};

export async function listPersonalTokens(
  userId: string,
): Promise<PersonalToken[]> {
  const rows = await db
    .select()
    .from(oauthTokens)
    .where(
      and(
        eq(oauthTokens.userId, userId),
        eq(oauthTokens.type, "personal"),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.expiresAt, new Date()),
      ),
    )
    .orderBy(asc(oauthTokens.createdAt));
  return rows.map((r) => ({
    id: r.id,
    label: r.label ?? "unnamed",
    scopes: r.scopes,
    restriction: parseRestriction(r.restriction),
    expiresAt: r.expiresAt,
    lastUsedAt: r.lastUsedAt,
    createdAt: r.createdAt,
  }));
}

// Returns the secret exactly once; only its hash is stored.
export async function createPersonalToken(input: {
  userId: string;
  label: string;
  expiry?: ExpiryChoice;
  scopes?: string[];
  restriction?: unknown;
}): Promise<{ id: string; token: string; expiresAt: Date }> {
  const label = input.label.trim();
  if (!label || label.length > 60) {
    throw new ToolError(
      "invalid_input",
      "Give the token a name of 1 to 60 characters, like 'release-bot'.",
    );
  }
  const choice = input.expiry ?? DEFAULT_EXPIRY;
  if (!(choice in EXPIRY_CHOICES)) {
    throw new ToolError(
      "invalid_input",
      "Expiry must be one of 30d, 90d, 1y or never.",
    );
  }
  const scopes = input.scopes?.length ? input.scopes : [...SCOPES];
  if (!scopes.every((s) => (SCOPES as readonly string[]).includes(s))) {
    throw new ToolError("invalid_input", "Unknown scope.");
  }
  const restriction = await validateRestriction(
    input.userId,
    input.restriction,
  );
  await assertScopingAllowed(input.userId, restriction, scopes);

  const ent = await getEntitlements(input.userId);
  const held = await listPersonalTokens(input.userId);
  if (ent.maxPersonalTokens !== null && held.length >= ent.maxPersonalTokens) {
    throw await paywall(
      input.userId,
      "personal_tokens",
      new ToolError(
        "quota_exceeded",
        `You have ${held.length} personal token${held.length === 1 ? "" : "s"}, the limit on your plan (${ent.maxPersonalTokens}). Revoke one first, or raise the limit at ${UPGRADE_URL}.`,
      ),
    );
  }

  const days = EXPIRY_CHOICES[choice];
  const expiresAt =
    days === null ? NEVER : new Date(Date.now() + days * 86_400_000);
  const token = `ofp_pat_${randomBytes(32).toString("base64url")}`;
  const [row] = await db
    .insert(oauthTokens)
    .values({
      tokenHash: hashToken(token),
      kind: "access",
      type: "personal",
      label,
      clientId: await personalClientId(),
      userId: input.userId,
      scopes,
      restriction,
      expiresAt,
    })
    .returning({ id: oauthTokens.id });
  return { id: row.id, token, expiresAt };
}

export async function revokePersonalToken(
  userId: string,
  tokenId: string,
): Promise<boolean> {
  const rows = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(oauthTokens.id, tokenId),
        eq(oauthTokens.userId, userId),
        eq(oauthTokens.type, "personal"),
        isNull(oauthTokens.revokedAt),
      ),
    )
    .returning({ id: oauthTokens.id });
  return rows.length > 0;
}

// What the scope picker shows: each reachable project with its directories
// and (capped) pages, so the tree can expand without a round trip.
export type ScopeTreeProject = {
  id: string;
  name: string;
  directories: { id: string; parentId: string | null; name: string }[];
  pages: { title: string; directoryId: string | null }[];
  morePages: number;
};

const PAGES_SHOWN_PER_PROJECT = 100;

export async function loadScopeTree(
  userId: string,
): Promise<ScopeTreeProject[]> {
  const listings = await listProjectsFor(userId);
  const ids = listings.map((l) => l.project.id);
  if (ids.length === 0) return [];
  const [dirs, docs] = await Promise.all([
    db
      .select({
        id: directories.id,
        projectId: directories.projectId,
        parentId: directories.parentId,
        name: directories.name,
      })
      .from(directories)
      .where(inArray(directories.projectId, ids))
      .orderBy(asc(directories.depth), asc(directories.name)),
    db
      .select({
        projectId: documents.projectId,
        title: documents.title,
        directoryId: documents.directoryId,
      })
      .from(documents)
      .where(
        and(inArray(documents.projectId, ids), isNull(documents.deletedAt)),
      )
      .orderBy(asc(documents.title)),
  ]);
  return listings.map((l) => {
    const pages = docs.filter((d) => d.projectId === l.project.id);
    return {
      id: l.project.id,
      name: l.project.name,
      directories: dirs.filter((d) => d.projectId === l.project.id),
      pages: pages.slice(0, PAGES_SHOWN_PER_PROJECT),
      morePages: Math.max(0, pages.length - PAGES_SHOWN_PER_PROJECT),
    };
  });
}
