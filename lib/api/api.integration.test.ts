// The REST API against the dev database: an API key does through HTTP what it
// does over MCP — same results, same restrictions, same errors — and nothing
// else gets in (no key, a revoked key, an OAuth token). Runs only when
// DATABASE_URL and TOKEN_HASH_PEPPER are set.

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as callPOST } from "@/app/api/v1/[tool]/route";
import { GET as specGET } from "@/app/api/v1/openapi.json/route";
import { GET as indexGET } from "@/app/api/v1/route";
import { db } from "@/lib/db/client";
import { oauthClients, oauthTokens } from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { issueTokenPair } from "@/lib/oauth/tokens";
import {
  createPersonalToken,
  revokePersonalToken,
} from "@/lib/personal-tokens";
import { createProject } from "@/lib/projects";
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
let all: TestUser[];
let projA: string;
let projB: string;
let docB: string;
let key: string;
let scopedKey: string;
let readOnlyKey: string;

async function call(
  tool: string,
  body: unknown,
  token: string | null = key,
  raw?: string,
) {
  const req = new Request(`http://localhost/api/v1/${tool}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const res = await callPOST(req, { params: Promise.resolve({ tool }) });
  return { status: res.status, body: (await res.json()) as any, res };
}

run("REST API (integration)", () => {
  beforeAll(async () => {
    [owner] = await createUsers("api", 1);
    all = [owner];
    await grant(owner.id, "pro");
    projA = (await createProject(owner.id, "ApiA")).id;
    projB = (await createProject(owner.id, "ApiB")).id;
    docB = (
      await createDocument({
        author: { userId: owner.id, kind: "human" },
        title: "In B",
        markdown: "# b",
        projectId: projB,
      })
    ).document.id;
    key = (await createPersonalToken({ userId: owner.id, label: "full" }))
      .token;
    scopedKey = (
      await createPersonalToken({
        userId: owner.id,
        label: "scoped",
        restriction: { projects: [{ projectId: projA, directoryPath: null }] },
      })
    ).token;
    readOnlyKey = (
      await createPersonalToken({
        userId: owner.id,
        label: "ro",
        scopes: ["docs:read"],
      })
    ).token;
  });

  afterAll(async () => {
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, owner.id));
    await cleanupUsers(all.map((u) => u.id));
  });

  it("runs a tool and returns what MCP returns", async () => {
    const who = await call("whoami", {});
    expect(who.status).toBe(200);
    expect(who.body.handle).toBe(owner.handle);
    expect(who.body.scopes).toEqual(["docs:read", "docs:write"]);
    // An empty body is the same as {}.
    expect((await call("whoami", undefined)).status).toBe(200);
  });

  it("publishes, reads back and lists with provenance naming the key", async () => {
    const made = await call("publish_document", {
      title: "From REST",
      markdown: "# hello",
      project: projA,
    });
    expect(made.status).toBe(200);
    expect(made.body.revision).toBe(1);
    const read = await call("get_document", {
      document_id: made.body.document_id,
    });
    expect(read.status).toBe(200);
    expect(read.body.content).toContain("hello");
    expect(read.body.provenance.client).toBe("Personal token: full");
    const list = await call("list_documents", { project: projA });
    expect(list.body.documents.map((d: any) => d.title)).toContain("From REST");
  });

  it("maps tool errors to HTTP statuses with the tool's own message", async () => {
    const missing = await call("get_document", {
      document_id: "00000000-0000-4000-8000-000000000000",
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("not_found");
    const stale = await call("publish_document", {
      title: "Stale",
      markdown: "# 1",
    });
    const conflict = await call("update_document", {
      document_id: stale.body.document_id,
      markdown: "# 2",
      expected_revision: 99,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("revision_conflict");
  });

  it("validates arguments with the tool's own schema", async () => {
    const bad = await call("publish_document", { markdown: "# no title" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_input");
    expect(bad.body.message).toContain("title");
    expect((await call("whoami", null, key, "{not json")).status).toBe(400);
    expect((await call("whoami", null, key, "[1,2]")).status).toBe(400);
  });

  it("enforces a key's restriction exactly as MCP does", async () => {
    const list = await call("list_documents", {}, scopedKey);
    const titles = list.body.documents.map((d: any) => d.title);
    expect(titles).not.toContain("In B");
    expect(
      (await call("get_document", { document_id: docB }, scopedKey)).status,
    ).toBe(404);
    expect(
      (await call("create_project", { name: "Nope" }, scopedKey)).status,
    ).toBe(403);
    expect(
      (
        await call(
          "publish_document",
          { title: "x", markdown: "y", project: projB },
          scopedKey,
        )
      ).status,
    ).toBe(403);
  });

  it("enforces a read-only key", async () => {
    expect((await call("list_documents", {}, readOnlyKey)).status).toBe(200);
    const write = await call(
      "publish_document",
      { title: "x", markdown: "y" },
      readOnlyKey,
    );
    expect(write.status).toBe(403);
  });

  it("rejects missing, bad, revoked and OAuth credentials", async () => {
    const none = await call("whoami", {}, null);
    expect(none.status).toBe(401);
    expect(none.res.headers.get("www-authenticate")).toContain("Bearer");
    expect((await call("whoami", {}, "ofp_pat_nonsense")).status).toBe(401);

    const temp = await createPersonalToken({ userId: owner.id, label: "temp" });
    expect((await call("whoami", {}, temp.token)).status).toBe(200);
    await revokePersonalToken(owner.id, temp.id);
    expect((await call("whoami", {}, temp.token)).status).toBe(401);

    const [client] = await db
      .insert(oauthClients)
      .values({
        clientId: `test_api_${owner.id.slice(0, 8)}`,
        registrationType: "dcr",
        clientName: "OAuth Client",
        redirectUris: ["http://localhost:9999/cb"],
      })
      .returning();
    try {
      const pair = await issueTokenPair({
        clientId: client.id,
        userId: owner.id,
        scopes: ["docs:read", "docs:write"],
      });
      const oauth = await call("whoami", {}, pair.accessToken);
      expect(oauth.status).toBe(403);
      expect(oauth.body.message).toContain("API keys");
    } finally {
      await db.delete(oauthTokens).where(eq(oauthTokens.clientId, client.id));
      await db.delete(oauthClients).where(eq(oauthClients.id, client.id));
    }
  });

  it("404s an unknown operation, and serves the index and spec without auth", async () => {
    expect((await call("nope", {})).status).toBe(404);
    const index = await (await indexGET()).json();
    expect(index.operations.map((o: any) => o.name)).toContain(
      "publish_document",
    );
    const spec = await (await specGET()).json();
    expect(spec.openapi).toBe("3.1.0");
    expect(Object.keys(spec.paths)).toContain("/api/v1/publish_document");
  });
});
