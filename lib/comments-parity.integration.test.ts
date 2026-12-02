// The browser's comment composer (app/api/comments/route.ts) calls
// createComment() as a signed-in human. The comment_on_passage MCP/REST tool
// calls the same function as an agent. This suite holds the two to identical
// authorization outcomes — roles, membership, public/private, project
// inheritance and per-document overrides — and checks the extra layers an
// agent token adds (scope, project/directory restriction) only ever narrow.
// Runs only when DATABASE_URL is set.
import { McpServer } from "@modelcontextprotocol/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createComment } from "@/lib/comments";
import { db } from "@/lib/db/client";
import { comments, documentMembers, projectMembers } from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { ToolError } from "@/lib/mcp/errors";
import { registerTools } from "@/lib/mcp/tools";
import type { TokenRestriction } from "@/lib/oauth/restriction";
import { createProject } from "@/lib/projects";
import {
  cleanupUsers,
  createUsers,
  grant,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run = runIntegration ? describe : describe.skip;

type Result = {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
const server = new McpServer({ name: "parity-test", version: "0" });
registerTools(server);
// biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
const sdk = server as any;
const tool = sdk._registeredTools.comment_on_passage as {
  executor: (a: unknown, c: unknown) => Promise<Result>;
};

async function viaTool(
  u: TestUser,
  documentId: string,
  opts: {
    scopes?: string[];
    restriction?: TokenRestriction | null;
  } = {},
): Promise<string> {
  const args = await sdk.validateToolInput(
    tool,
    { document_id: documentId, body: "via tool", quote: "Target passage." },
    "comment_on_passage",
  );
  const r = await tool.executor(args, {
    http: {
      authInfo: {
        scopes: opts.scopes ?? ["docs:read", "docs:write"],
        extra: {
          userId: u.id,
          handle: u.handle,
          oauthClientId: null,
          oauthClientName: "Test Client",
          restriction: opts.restriction ?? null,
        },
      },
    },
  });
  return r.isError
    ? (JSON.parse(r.content[0].text) as { error: string }).error
    : "ok";
}

// What the browser route does for a signed-in viewer.
async function viaBrowser(u: TestUser, documentId: string): Promise<string> {
  try {
    await createComment({
      author: { userId: u.id, kind: "human" },
      documentId,
      body: "via browser",
      quote: "Target passage.",
    });
    return "ok";
  } catch (err) {
    if (err instanceof ToolError) return err.code;
    throw err;
  }
}

let owner: TestUser;
let people: Record<string, TestUser>;
let all: TestUser[];
let pub: string; // public doc
let priv: string; // private doc
let projDoc: string; // doc in a project the "projCommenter" belongs to
let overridden: string; // same project, explicit viewer row for projCommenter
let projectId: string;
let otherProjectId: string;
let otherProjDoc: string;

run("comment_on_passage matches browser commenting (authnz parity)", () => {
  beforeAll(async () => {
    const made = await createUsers("par", 7);
    all = made;
    [owner] = made;
    people = {
      editor: made[1],
      commenter: made[2],
      viewer: made[3],
      stranger: made[4],
      projCommenter: made[5],
    };
    await grant(owner.id, "pro");
    projectId = (await createProject(owner.id, "ParityP")).id;
    otherProjectId = (await createProject(owner.id, "ParityQ")).id;
    const mk = (
      title: string,
      visibility: "public" | "private",
      project?: string,
    ) =>
      createDocument({
        author: { userId: owner.id, kind: "human" },
        title,
        markdown: `# ${title}\n\nTarget passage.\n`,
        visibility,
        projectId: project,
      }).then((r) => r.document.id);
    pub = await mk("Pub", "public");
    priv = await mk("Priv", "private");
    projDoc = await mk("ProjDoc", "private", projectId);
    overridden = await mk("Overridden", "private", projectId);
    otherProjDoc = await mk("OtherProj", "private", otherProjectId);
    for (const [who, role, doc] of [
      ["editor", "editor", pub],
      ["commenter", "commenter", pub],
      ["viewer", "viewer", pub],
      ["editor", "editor", priv],
      ["commenter", "commenter", priv],
      ["viewer", "viewer", priv],
    ] as const) {
      await db
        .insert(documentMembers)
        .values({ documentId: doc, userId: people[who].id, role });
    }
    await db.insert(projectMembers).values({
      projectId,
      userId: people.projCommenter.id,
      role: "commenter",
    });
    await db.insert(documentMembers).values({
      documentId: overridden,
      userId: people.projCommenter.id,
      role: "viewer",
    });
  });

  afterAll(async () => {
    await cleanupUsers(all.map((u) => u.id));
  });

  const cases: Array<[string, () => TestUser, () => string, string]> = [
    ["owner, public doc", () => owner, () => pub, "ok"],
    ["editor, private doc", () => people.editor, () => priv, "ok"],
    ["commenter, private doc", () => people.commenter, () => priv, "ok"],
    ["viewer, private doc", () => people.viewer, () => priv, "forbidden"],
    ["viewer, public doc", () => people.viewer, () => pub, "forbidden"],
    [
      "non-member, public doc (link grants read only)",
      () => people.stranger,
      () => pub,
      "forbidden",
    ],
    [
      "non-member, private doc (indistinguishable from missing)",
      () => people.stranger,
      () => priv,
      "not_found",
    ],
    [
      "project commenter inherits on a project doc",
      () => people.projCommenter,
      () => projDoc,
      "ok",
    ],
    [
      "explicit viewer row overrides project commenter",
      () => people.projCommenter,
      () => overridden,
      "forbidden",
    ],
    [
      "project member has nothing in another project",
      () => people.projCommenter,
      () => otherProjDoc,
      "not_found",
    ],
  ];

  for (const [name, who, doc, expected] of cases) {
    it(`${name}: browser and tool agree (${expected})`, async () => {
      const browser = await viaBrowser(who(), doc());
      const agent = await viaTool(who(), doc());
      expect(browser).toBe(expected);
      expect(agent).toBe(expected);
    });
  }

  it("an unknown document is not_found on both paths", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    expect(await viaBrowser(owner, missing)).toBe("not_found");
    expect(await viaTool(owner, missing)).toBe("not_found");
  });

  it("the tool needs the docs:write scope; a read-only token cannot comment", async () => {
    expect(await viaTool(owner, pub, { scopes: ["docs:read"] })).toBe(
      "forbidden",
    );
  });

  it("a project-restricted token narrows access, never widens it", async () => {
    const onlyP: TokenRestriction = {
      projects: [{ projectId, directoryPath: null }],
    };
    // In scope: same answer as unrestricted.
    expect(await viaTool(owner, projDoc, { restriction: onlyP })).toBe("ok");
    // Out of scope: the owner's own doc is as good as missing.
    expect(await viaTool(owner, otherProjDoc, { restriction: onlyP })).toBe(
      "not_found",
    );
    // In scope but the user's role still forbids it.
    expect(
      await viaTool(people.projCommenter, overridden, { restriction: onlyP }),
    ).toBe("forbidden");
  });

  it("records agent provenance on the tool path and human on the browser path", async () => {
    await viaTool(owner, pub);
    await viaBrowser(owner, pub);
    const rows = await db.query.comments.findMany({
      where: eq(comments.documentId, pub),
    });
    const byBody = Object.fromEntries(rows.map((r) => [r.body, r]));
    expect(byBody["via tool"].authorKind).toBe("agent");
    expect(byBody["via tool"].oauthClientName).toBe("Test Client");
    expect(byBody["via tool"].authorUserId).toBe(owner.id);
    expect(byBody["via browser"].authorKind).toBe("human");
  });

  it("an unauthenticated tool context is refused", async () => {
    const args = await sdk.validateToolInput(
      tool,
      { document_id: pub, body: "x" },
      "comment_on_passage",
    );
    const r = await tool.executor(args, {
      http: { authInfo: { scopes: ["docs:write"], extra: {} } },
    });
    expect(r.isError).toBe(true);
  });
});
