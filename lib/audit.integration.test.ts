// The audit log against the dev database: every call made with an API key (over
// REST) or an OAuth connection (over MCP's handlers) is recorded against the
// credential that made it; the log filters by key, tool, writes and failures;
// it is private to the account; reads stop at the plan's auditDays and the
// prune removes what is past it; the download is a Team feature and CSV cells
// can't carry formulas. Runs only when DATABASE_URL and TOKEN_HASH_PEPPER are
// set.

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as callPOST } from "@/app/api/v1/[tool]/route";
import { apiTools } from "@/lib/api/registry";
import {
  auditEventsToCsv,
  exportAuditEvents,
  listAuditCredentials,
  listAuditEvents,
  pageAuditEvents,
  pruneAuditEvents,
} from "@/lib/audit";
import { auditToolOptions } from "@/lib/audit-tools";
import { db } from "@/lib/db/client";
import {
  auditEvents,
  oauthClients,
  oauthTokens,
  planGrants,
} from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import { issueTokenPair, verifyAccessToken } from "@/lib/oauth/tokens";
import { createPersonalToken } from "@/lib/personal-tokens";
import {
  cleanupUsers,
  createUsers,
  grant,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run =
  runIntegration && process.env.TOKEN_HASH_PEPPER ? describe : describe.skip;

let owner: TestUser;
let other: TestUser;
let docId: string;
let keyA: { id: string; token: string };
let keyB: { id: string; token: string };
let clientRowId: string;

async function rest(tool: string, body: unknown, token: string) {
  const res = await callPOST(
    new Request(`http://localhost/api/v1/${tool}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ tool }) },
  );
  return { status: res.status, body: (await res.json()) as any };
}

run("audit log (integration)", () => {
  beforeAll(async () => {
    [owner, other] = await createUsers("audit", 2);
    await grant(owner.id, "pro");
    docId = (
      await createDocument({
        author: { userId: owner.id, kind: "human" },
        title: "Audited",
        markdown: "# hi",
      })
    ).document.id;
    keyA = await createPersonalToken({ userId: owner.id, label: "key-a" });
    keyB = await createPersonalToken({ userId: owner.id, label: "key-b" });
    const [client] = await db
      .insert(oauthClients)
      .values({
        clientId: `audit-${randomUUID()}`,
        registrationType: "dcr",
        clientName: "Audit Client",
        redirectUris: ["http://localhost/cb"],
      })
      .returning({ id: oauthClients.id });
    clientRowId = client.id;
  });

  afterAll(async () => {
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, owner.id));
    await db.delete(oauthClients).where(eq(oauthClients.id, clientRowId));
    await cleanupUsers([owner.id, other.id]);
  });

  it("attributes each API key call to the key, with what it touched", async () => {
    await rest("whoami", {}, keyA.token);
    await rest("get_document", { document_id: docId }, keyA.token);
    const missing = await rest(
      "get_document",
      { document_id: "00000000-0000-4000-8000-000000000000" },
      keyB.token,
    );
    expect(missing.status).toBe(404);
    await rest(
      "update_document",
      { document_id: docId, markdown: "# changed", base_revision: 1 },
      keyB.token,
    );

    const events = await listAuditEvents(owner.id);
    const a = events.filter((e) => e.tokenId === keyA.id);
    const b = events.filter((e) => e.tokenId === keyB.id);
    expect(a.map((e) => e.tool).sort()).toEqual(["get_document", "whoami"]);
    expect(b.map((e) => e.tool).sort()).toEqual([
      "get_document",
      "update_document",
    ]);
    expect(a.every((e) => e.credentialType === "personal")).toBe(true);
    expect(a.every((e) => e.credentialLabel === "Personal token: key-a")).toBe(
      true,
    );
    const read = a.find((e) => e.tool === "get_document");
    expect(read).toMatchObject({
      readOnly: true,
      outcome: "ok",
      documentRef: docId,
    });
    expect(b.find((e) => e.tool === "update_document")).toMatchObject({
      readOnly: false,
      outcome: "ok",
      documentRef: docId,
    });
    expect(
      b.find((e) => e.tool === "get_document" && e.outcome !== "ok"),
    ).toMatchObject({ outcome: "not_found" });
  });

  it("records OAuth connection calls against the client", async () => {
    const pair = await issueTokenPair({
      clientId: clientRowId,
      userId: owner.id,
      scopes: ["docs:read", "docs:write"],
    });
    const info = await verifyAccessToken(
      new Request("http://localhost"),
      pair.accessToken,
    );
    const whoami = apiTools().find((t) => t.name === "whoami");
    await whoami?.handler(
      {},
      {
        http: {
          authInfo: {
            scopes: info?.scopes ?? [],
            extra: (info?.extra ?? {}) as Record<string, unknown>,
          },
        },
      },
    );
    const events = await listAuditEvents(owner.id, {
      credential: `oauth:${clientRowId}`,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      credentialType: "oauth",
      credentialLabel: "Audit Client",
      tokenId: null,
      oauthClientId: clientRowId,
      tool: "whoami",
    });
  });

  it("filters by key, tool, changes and failures, and lists credentials", async () => {
    const byKey = await listAuditEvents(owner.id, { credential: keyA.id });
    expect(byKey.every((e) => e.tokenId === keyA.id)).toBe(true);
    expect(byKey).toHaveLength(2);

    const tool = await listAuditEvents(owner.id, { tool: "update_document" });
    expect(tool).toHaveLength(1);

    const writes = await listAuditEvents(owner.id, { writesOnly: true });
    expect(writes.every((e) => !e.readOnly)).toBe(true);
    expect(writes.map((e) => e.tool)).toContain("update_document");

    const failed = await listAuditEvents(owner.id, { failuresOnly: true });
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((e) => e.outcome !== "ok")).toBe(true);

    const future = await listAuditEvents(owner.id, {
      from: new Date(Date.now() + 86_400_000),
    });
    expect(future).toEqual([]);

    const creds = await listAuditCredentials(owner.id);
    const byLabel = Object.fromEntries(creds.map((c) => [c.label, c]));
    expect(byLabel["Personal token: key-a"].calls).toBe(2);
    expect(byLabel["Personal token: key-b"].calls).toBe(2);
    expect(byLabel["Audit Client"].type).toBe("oauth");
  });

  it("pages on the server, newest first, clamping out-of-range pages", async () => {
    const all = await listAuditEvents(owner.id);
    expect(all.length).toBeGreaterThanOrEqual(5);
    const p1 = await pageAuditEvents(owner.id, {}, 1, 2);
    expect(p1).toMatchObject({ total: all.length, page: 1, pageSize: 2 });
    expect(p1.pageCount).toBe(Math.ceil(all.length / 2));
    expect(p1.events.map((e) => e.id)).toEqual(
      all.slice(0, 2).map((e) => e.id),
    );
    const p2 = await pageAuditEvents(owner.id, {}, 2, 2);
    expect(p2.events.map((e) => e.id)).toEqual(
      all.slice(2, 4).map((e) => e.id),
    );
    const last = await pageAuditEvents(owner.id, {}, 999, 2);
    expect(last.page).toBe(p1.pageCount);
    expect((await pageAuditEvents(owner.id, {}, -3, 2)).page).toBe(1);
    // Filters narrow the total, not just the page.
    const writes = await pageAuditEvents(owner.id, { writesOnly: true }, 1, 2);
    expect(writes.total).toBeLessThan(all.length);
  });

  it("offers every registered tool in the tool filter", () => {
    expect(auditToolOptions().map((t) => t.name)).toEqual(
      apiTools()
        .map((t) => t.name)
        .sort(),
    );
  });

  it("keeps one account's log out of another's", async () => {
    expect(await listAuditEvents(other.id)).toEqual([]);
    expect(await listAuditCredentials(other.id)).toEqual([]);
  });

  it("keeps entries after the key is revoked", async () => {
    await db
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(eq(oauthTokens.id, keyA.id));
    const events = await listAuditEvents(owner.id, { credential: keyA.id });
    expect(events).toHaveLength(2);
  });

  it("stops reading at the plan's auditDays, and prunes past it", async () => {
    const [free] = await createUsers("auditfree", 1);
    try {
      const ent = await getEntitlements(free.id);
      expect(ent.auditDays).toBe(7);
      const day = 86_400_000;
      const base = {
        userId: free.id,
        credentialType: "personal",
        credentialLabel: "Personal token: old",
        tool: "whoami",
        readOnly: true,
        outcome: "ok",
      };
      await db.insert(auditEvents).values([
        { ...base, occurredAt: new Date(Date.now() - 3 * day) },
        { ...base, occurredAt: new Date(Date.now() - 10 * day) },
      ]);
      expect(await listAuditEvents(free.id)).toHaveLength(1);

      // Pro keeps 90 days: the same age is still visible.
      await grant(free.id, "pro");
      expect(await listAuditEvents(free.id)).toHaveLength(2);

      // Back on Free the older row is deleted, the newer one stays.
      await db
        .delete((await import("@/lib/db/schema")).planGrants)
        .where(
          eq((await import("@/lib/db/schema")).planGrants.userId, free.id),
        );
      expect(await pruneAuditEvents()).toBeGreaterThanOrEqual(1);
      const left = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.userId, free.id));
      expect(left).toHaveLength(1);
    } finally {
      await cleanupUsers([free.id]);
    }
  });

  it("gates the download on the plan and neutralises formulas in CSV", async () => {
    expect((await getEntitlements(owner.id)).auditExport).toBe(false);
    const [team] = await createUsers("auditteam", 1);
    try {
      await grant(team.id, "team");
      expect((await getEntitlements(team.id)).auditExport).toBe(true);
      expect((await getEntitlements(team.id)).auditDays).toBe(365);
    } finally {
      await cleanupUsers([team.id]);
    }

    const events = await exportAuditEvents(owner.id);
    const csv = auditEventsToCsv([
      { ...events[0], credentialLabel: '=HYPERLINK("x"),y', documentRef: null },
    ]);
    const row = csv.split("\n")[1];
    expect(row).toContain(`"'=HYPERLINK(""x""),y"`);
    expect(csv.split("\n")[0]).toBe(
      "occurred_at,credential_type,credential,credential_id,tool,read_only,outcome,document,project",
    );
  });
});
