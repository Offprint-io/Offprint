// Scoped connections and personal tokens against the dev database, through
// the real MCP tools (so the restriction rides the same path as a live call)
// and the real bearer verification: what a restricted token can see, write
// and create, how personal tokens are issued, limited, expired and revoked,
// and how a restriction survives refresh rotation. Runs only when
// DATABASE_URL and TOKEN_HASH_PEPPER are set.
import { McpServer } from "@modelcontextprotocol/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { directories, oauthClients, oauthTokens } from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { registerTools } from "@/lib/mcp/tools";
import { readRestrictionForm } from "@/lib/oauth/restriction-form";
import { resolveClient } from "@/lib/oauth/clients";
import type { TokenRestriction } from "@/lib/oauth/restriction";
import {
  issueTokenPair,
  rotateRefreshToken,
  verifyAccessToken,
} from "@/lib/oauth/tokens";
import {
  createPersonalToken,
  listPersonalTokens,
  PERSONAL_CLIENT_ID,
  revokePersonalToken,
} from "@/lib/personal-tokens";
import { createDirectory, createProject } from "@/lib/projects";
import {
  cleanupUsers,
  clearGrants,
  createUsers,
  grant,
  must,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run =
  runIntegration && process.env.TOKEN_HASH_PEPPER ? describe : describe.skip;

type Result = {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type Registered = {
  executor: (args: unknown, ctx: unknown) => Promise<Result>;
};

const server = new McpServer({ name: "restriction-test", version: "0" });
registerTools(server);
// biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
const sdk = server as any;
const tools = sdk._registeredTools as Record<string, Registered>;

function ctxFor(
  u: TestUser,
  restriction: TokenRestriction | null,
  scopes = ["docs:read", "docs:write"],
) {
  return {
    http: {
      authInfo: {
        scopes,
        extra: {
          userId: u.id,
          handle: u.handle,
          oauthClientId: null,
          oauthClientName: "Test Client",
          restriction,
        },
      },
    },
  };
}

async function call(
  name: string,
  u: TestUser,
  restriction: TokenRestriction | null,
  args: Record<string, unknown> = {},
  scopes?: string[],
) {
  const tool = tools[name];
  const parsed = await sdk.validateToolInput(tool, args, name);
  return tool.executor(parsed, ctxFor(u, restriction, scopes));
}

function code(result: Result): string {
  expect(result.isError).toBe(true);
  return (JSON.parse(result.content[0].text) as { error: string }).error;
}

const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

let owner: TestUser;
let freeUser: TestUser;
let all: TestUser[];
let projA: string;
let projB: string;
let docA: string;
let docB: string;
let docNotes: string;
let docNotesDeep: string;
let docRoot: string;
let docOther: string;

type Doc = { id: string; title: string };
const titles = (r: Result) =>
  ((r.structuredContent?.documents ?? []) as Doc[]).map((d) => d.title).sort();

run("scoped connections and personal tokens (integration)", () => {
  beforeAll(async () => {
    [owner, freeUser] = await createUsers("rs", 2);
    all = [owner, freeUser];
    await grant(owner.id, "pro");
    projA = (await createProject(owner.id, "Alpha")).id;
    projB = (await createProject(owner.id, "Beta")).id;
    const notes = await createDirectory(owner.id, projA, null, "notes");
    const deep = await createDirectory(owner.id, projA, notes.id, "deep");
    const other = await createDirectory(owner.id, projA, null, "other");
    const mk = (title: string, projectId: string, directoryId: string | null) =>
      createDocument({
        author: human(owner),
        title,
        markdown: `# ${title}`,
        projectId,
        directoryId,
      }).then((r) => r.document.id);
    docA = await mk("A root-level", projA, null).then(async (id) => {
      docRoot = id;
      return id;
    });
    docNotes = await mk("A notes", projA, notes.id);
    docNotesDeep = await mk("A notes deep", projA, deep.id);
    docOther = await mk("A other", projA, other.id);
    docB = await mk("B doc", projB, null);
  });

  afterAll(async () => {
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, owner.id));
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, freeUser.id));
    await cleanupUsers(all.map((u) => u.id));
  });

  describe("project restriction", () => {
    const toA: TokenRestriction = {
      projects: [{ projectId: "", directoryPath: null }],
    };
    beforeAll(() => {
      toA.projects[0].projectId = projA;
    });

    it("lists only documents and projects inside the scope", async () => {
      const docs = await call("list_documents", owner, toA);
      expect(titles(docs)).toEqual([
        "A notes",
        "A notes deep",
        "A other",
        "A root-level",
      ]);
      const projects = await call("list_projects", owner, toA);
      const names = (
        projects.structuredContent?.projects as { name: string }[]
      ).map((p) => p.name);
      expect(names).toEqual(["Alpha"]);
    });

    it("an unrestricted call still sees everything", async () => {
      const docs = await call("list_documents", owner, null);
      expect(titles(docs)).toContain("B doc");
    });

    it("hides documents in other projects as not found, for read and write", async () => {
      expect(
        code(await call("get_document", owner, toA, { document_id: docB })),
      ).toBe("not_found");
      expect(
        code(
          await call("update_document", owner, toA, {
            document_id: docB,
            markdown: "# changed",
            base_revision: 1,
          }),
        ),
      ).toBe("not_found");
      expect(
        code(await call("get_project", owner, toA, { project: projB })),
      ).toBe("not_found");
    });

    it("lets it work inside the scope", async () => {
      const read = await call("get_document", owner, toA, {
        document_id: docA,
      });
      expect(read.isError).toBeFalsy();
      const created = await call("publish_document", owner, toA, {
        title: "Made by scoped token",
        markdown: "# hi",
        project: projA,
      });
      expect(created.isError).toBeFalsy();
    });

    it("cannot create documents or projects outside the scope", async () => {
      expect(
        code(
          await call("publish_document", owner, toA, {
            title: "Nope",
            markdown: "# no",
            project: projB,
          }),
        ),
      ).toBe("forbidden");
      expect(
        code(await call("create_project", owner, toA, { name: "Gamma" })),
      ).toBe("forbidden");
    });

    it("cannot move a document out of the scope", async () => {
      expect(
        code(
          await call("move_document", owner, toA, {
            document_id: docA,
            project: projB,
          }),
        ),
      ).toBe("not_found"); // the target project is invisible to this token
    });

    it("read-only scope still blocks writes inside the project", async () => {
      const result = await call(
        "update_document",
        owner,
        toA,
        { document_id: docA, markdown: "# x", base_revision: 1 },
        ["docs:read"],
      );
      expect(code(result)).toBe("forbidden");
    });

    it("can span several projects", async () => {
      const both: TokenRestriction = {
        projects: [
          { projectId: projA, directoryPath: null },
          { projectId: projB, directoryPath: null },
        ],
      };
      expect(titles(await call("list_documents", owner, both))).toContain(
        "B doc",
      );
    });

    it("an empty or malformed stored restriction denies everything", async () => {
      const nothing: TokenRestriction = { projects: [] };
      expect(titles(await call("list_documents", owner, nothing))).toEqual([]);
      expect(
        code(await call("get_document", owner, nothing, { document_id: docA })),
      ).toBe("not_found");
    });
  });

  describe("directory restriction", () => {
    const toNotes = (): TokenRestriction => ({
      projects: [{ projectId: projA, directoryPath: "notes" }],
    });

    it("sees the directory subtree only", async () => {
      expect(titles(await call("list_documents", owner, toNotes()))).toEqual([
        "A notes",
        "A notes deep",
      ]);
      for (const id of [docRoot, docOther, docB]) {
        expect(
          code(
            await call("get_document", owner, toNotes(), { document_id: id }),
          ),
        ).toBe("not_found");
      }
      expect(
        (
          await call("get_document", owner, toNotes(), {
            document_id: docNotesDeep,
          })
        ).isError,
      ).toBeFalsy();
      expect(
        (
          await call("get_document", owner, toNotes(), {
            document_id: docNotes,
          })
        ).isError,
      ).toBeFalsy();
    });

    it("matches directory names case-insensitively", async () => {
      const r: TokenRestriction = {
        projects: [{ projectId: projA, directoryPath: "NOTES" }],
      };
      expect(titles(await call("list_documents", owner, r))).toHaveLength(2);
    });

    it("the project tree shows only the subtree", async () => {
      const tree = await call("get_project", owner, toNotes(), {
        project: projA,
      });
      expect(tree.isError).toBeFalsy();
      const text = JSON.stringify(tree.structuredContent);
      expect(text).toContain("notes");
      expect(text).not.toContain("A other");
      expect(text).not.toContain("A root-level");
      expect(text).not.toContain('"other"');
    });

    it("can create inside the directory, not at the root or beside it", async () => {
      const ok = await call("publish_document", owner, toNotes(), {
        title: "Inside notes",
        markdown: "# in",
        project: projA,
        directory_path: "notes/fresh",
      });
      expect(ok.isError).toBeFalsy();
      expect(
        code(
          await call("publish_document", owner, toNotes(), {
            title: "At root",
            markdown: "# no",
            project: projA,
          }),
        ),
      ).toBe("forbidden");
      expect(
        code(
          await call("publish_document", owner, toNotes(), {
            title: "Beside",
            markdown: "# no",
            project: projA,
            directory_path: "other",
          }),
        ),
      ).toBe("forbidden");
      expect(
        code(
          await call("create_directory", owner, toNotes(), {
            project: projA,
            path: "elsewhere",
          }),
        ),
      ).toBe("forbidden");
    });

    it("cannot move a document out of the directory", async () => {
      expect(
        code(
          await call("move_document", owner, toNotes(), {
            document_id: docNotes,
            project: projA,
            directory_path: "other",
          }),
        ),
      ).toBe("forbidden");
    });
  });

  describe("personal tokens", () => {
    it("issues a bearer token that verifies, stores only its hash, and labels provenance", async () => {
      const made = await createPersonalToken({
        userId: owner.id,
        label: "release-bot",
        restriction: {
          projects: [{ projectId: projA, directoryPath: "notes" }],
        },
      });
      expect(made.token.startsWith("ofp_pat_")).toBe(true);
      const stored = await db.query.oauthTokens.findMany({
        where: eq(oauthTokens.userId, owner.id),
      });
      expect(stored.some((r) => r.tokenHash === made.token)).toBe(false);
      expect(JSON.stringify(stored)).not.toContain(made.token);

      const info = must(
        await verifyAccessToken(new Request("http://x/mcp"), made.token),
        "auth info",
      );
      expect(info.extra?.userId).toBe(owner.id);
      expect(info.extra?.oauthClientName).toBe("Personal token: release-bot");
      expect(info.extra?.restriction).toEqual({
        projects: [{ projectId: projA, directoryPath: "notes" }],
      });
      await revokePersonalToken(owner.id, made.id);
    });

    it("expires at the chosen time and 'never' does not", async () => {
      const month = await createPersonalToken({
        userId: owner.id,
        label: "short",
        expiry: "30d",
      });
      const never = await createPersonalToken({
        userId: owner.id,
        label: "forever",
        expiry: "never",
      });
      const days = (month.expiresAt.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29);
      expect(days).toBeLessThan(31);
      expect(never.expiresAt.getUTCFullYear()).toBeGreaterThan(9000);
      await db
        .update(oauthTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(oauthTokens.id, month.id));
      expect(
        await verifyAccessToken(new Request("http://x/mcp"), month.token),
      ).toBeUndefined();
      expect(
        await verifyAccessToken(new Request("http://x/mcp"), never.token),
      ).toBeDefined();
      await revokePersonalToken(owner.id, never.id);
    });

    it("revocation takes effect immediately and lists exclude revoked tokens", async () => {
      const made = await createPersonalToken({
        userId: owner.id,
        label: "revoked",
      });
      expect(
        (await listPersonalTokens(owner.id)).some((t) => t.id === made.id),
      ).toBe(true);
      expect(await revokePersonalToken(owner.id, made.id)).toBe(true);
      expect(
        await verifyAccessToken(new Request("http://x/mcp"), made.token),
      ).toBeUndefined();
      expect(
        (await listPersonalTokens(owner.id)).some((t) => t.id === made.id),
      ).toBe(false);
    });

    it("cannot revoke someone else's token", async () => {
      const made = await createPersonalToken({
        userId: owner.id,
        label: "mine",
      });
      expect(await revokePersonalToken(freeUser.id, made.id)).toBe(false);
      expect(
        await verifyAccessToken(new Request("http://x/mcp"), made.token),
      ).toBeDefined();
      await revokePersonalToken(owner.id, made.id);
    });

    it("refuses a restriction naming a project the user cannot reach, or a missing directory", async () => {
      await expect(
        createPersonalToken({
          userId: freeUser.id,
          label: "x",
          restriction: {
            projects: [{ projectId: projA, directoryPath: null }],
          },
        }),
      ).rejects.toMatchObject({ code: expect.any(String) });
      await expect(
        createPersonalToken({
          userId: owner.id,
          label: "x",
          restriction: {
            projects: [{ projectId: projA, directoryPath: "no/such/dir" }],
          },
        }),
      ).rejects.toMatchObject({ code: "not_found" });
    });

    it("Pro allows 10 tokens and then refuses the 11th", async () => {
      const made = [];
      const before = (await listPersonalTokens(owner.id)).length;
      for (let i = before; i < 10; i++) {
        made.push(
          await createPersonalToken({ userId: owner.id, label: `t${i}` }),
        );
      }
      await expect(
        createPersonalToken({ userId: owner.id, label: "eleventh" }),
      ).rejects.toMatchObject({ code: "quota_exceeded" });
      for (const m of made) await revokePersonalToken(owner.id, m.id);
    });

    it("Free gets one full-account token; scoping and read-only are Pro", async () => {
      const first = await createPersonalToken({
        userId: freeUser.id,
        label: "only",
      });
      await expect(
        createPersonalToken({ userId: freeUser.id, label: "second" }),
      ).rejects.toMatchObject({ code: "quota_exceeded" });
      await revokePersonalToken(freeUser.id, first.id);
      await expect(
        createPersonalToken({
          userId: freeUser.id,
          label: "ro",
          scopes: ["docs:read"],
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
      const fb = await createPersonalToken({
        userId: freeUser.id,
        label: "full",
      });
      const info = must(
        await verifyAccessToken(new Request("http://x/mcp"), fb.token),
      );
      expect(info.scopes).toEqual(["docs:read", "docs:write"]);
      expect(info.extra?.restriction).toBeNull();
      await revokePersonalToken(freeUser.id, fb.id);
    });

    it("tokens beyond a lowered limit become read-only, newest first, and recover on upgrade", async () => {
      const a = await createPersonalToken({ userId: owner.id, label: "old" });
      const b = await createPersonalToken({ userId: owner.id, label: "new" });
      await clearGrants(owner.id); // back to Free: one token
      const req = new Request("http://x/mcp");
      expect(must(await verifyAccessToken(req, a.token)).scopes).toEqual([
        "docs:read",
        "docs:write",
      ]);
      expect(must(await verifyAccessToken(req, b.token)).scopes).toEqual([
        "docs:read",
      ]);
      await grant(owner.id, "pro");
      expect(must(await verifyAccessToken(req, b.token)).scopes).toEqual([
        "docs:read",
        "docs:write",
      ]);
      await revokePersonalToken(owner.id, a.id);
      await revokePersonalToken(owner.id, b.id);
    });

    it("the built-in client cannot be used in the consent flow", async () => {
      await createPersonalToken({ userId: owner.id, label: "seed" }).then((m) =>
        revokePersonalToken(owner.id, m.id),
      );
      expect(await resolveClient(PERSONAL_CLIENT_ID)).toBeNull();
    });
  });

  describe("scope picker form", () => {
    const dirId = async (path: string) => {
      const rows = await db.query.directories.findMany({
        where: eq(directories.projectId, projA),
      });
      const found = rows.find((d) => d.name.toLowerCase() === path);
      return must(found, `directory ${path}`).id;
    };

    it("turns ticked directories into server-resolved paths, one entry each", async () => {
      const fd = new FormData();
      fd.append("restrict_dir", await dirId("notes"));
      fd.append("restrict_dir", await dirId("other"));
      const { restriction, scopes } = await readRestrictionForm(fd);
      expect(restriction?.projects).toEqual([
        { projectId: projA, directoryPath: "notes" },
        { projectId: projA, directoryPath: "other" },
      ]);
      expect(scopes).toEqual(["docs:read", "docs:write"]);
    });

    it("a ticked project swallows ticked directories inside it", async () => {
      const fd = new FormData();
      fd.append("restrict_project", projA);
      fd.append("restrict_dir", await dirId("notes"));
      fd.append("access", "read");
      const { restriction, scopes } = await readRestrictionForm(fd);
      expect(restriction?.projects).toEqual([
        { projectId: projA, directoryPath: null },
      ]);
      expect(scopes).toEqual(["docs:read"]);
    });

    it("nothing ticked means the whole account, and a made-up id adds nothing", async () => {
      expect(
        (await readRestrictionForm(new FormData())).restriction,
      ).toBeNull();
      const fd = new FormData();
      fd.append("restrict_dir", "00000000-0000-4000-8000-000000000000");
      expect((await readRestrictionForm(fd)).restriction).toBeNull();
    });

    it("two directories of one project scope a token to both subtrees", async () => {
      const r: TokenRestriction = {
        projects: [
          { projectId: projA, directoryPath: "notes" },
          { projectId: projA, directoryPath: "other" },
        ],
      };
      const seen = titles(await call("list_documents", owner, r));
      expect(seen).toContain("A notes deep");
      expect(seen).toContain("A other");
      expect(seen).not.toContain("A root-level");
      expect(seen).not.toContain("B doc");
    });
  });

  describe("OAuth connections", () => {
    it("carry the restriction onto the access token and through refresh rotation", async () => {
      const [client] = await db
        .insert(oauthClients)
        .values({
          clientId: `test_client_${owner.id.slice(0, 8)}`,
          registrationType: "dcr",
          clientName: "Scoped Client",
          redirectUris: ["http://localhost:9999/cb"],
        })
        .returning();
      try {
        const restriction: TokenRestriction = {
          projects: [{ projectId: projA, directoryPath: null }],
        };
        const pair = await issueTokenPair({
          clientId: client.id,
          userId: owner.id,
          scopes: ["docs:read"],
          restriction,
        });
        const req = new Request("http://x/mcp");
        expect(
          must(await verifyAccessToken(req, pair.accessToken)).extra
            ?.restriction,
        ).toEqual(restriction);
        const rotated = await rotateRefreshToken(pair.refreshToken, client.id);
        if (!rotated.ok) throw new Error("rotation failed");
        const info = must(
          await verifyAccessToken(req, rotated.pair.accessToken),
        );
        expect(info.extra?.restriction).toEqual(restriction);
        expect(info.scopes).toEqual(["docs:read"]);
      } finally {
        await db
          .delete(oauthTokens)
          .where(and(eq(oauthTokens.clientId, client.id)));
        await db.delete(oauthClients).where(eq(oauthClients.id, client.id));
      }
    });
  });
});
