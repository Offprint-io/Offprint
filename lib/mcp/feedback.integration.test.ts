// get_feedback against the dev database, through the real tool with the
// SDK's own input and output validation: the since cursor and paging,
// unresolved_only, project-wide queries, and who may read what (every
// decision goes through assertCan / assertCanProject). Runs only when
// DATABASE_URL is set.
import { McpServer } from "@modelcontextprotocol/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createComment,
  reopenComment,
  replyToComment,
  resolveComment,
} from "@/lib/comments";
import { db } from "@/lib/db/client";
import {
  documentMembers,
  documents,
  projectMembers,
  usageCounters,
} from "@/lib/db/schema";
import { createDocument } from "@/lib/documents";
import { registerTools } from "@/lib/mcp/tools";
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
type Registered = {
  executor: (args: unknown, ctx: unknown) => Promise<Result>;
};
type Event = {
  type: string;
  at: string;
  comment_id: string;
  thread_id: string;
  document_id: string;
  author: string | null;
  author_kind: string | null;
  body: string | null;
  quote: string | null;
};
type Feedback = {
  events: Event[];
  next_since: string | null;
  has_more: boolean;
};

const server = new McpServer({ name: "feedback-test", version: "0" });
registerTools(server);
// biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
const sdk = server as any;
const tool = (sdk._registeredTools as Record<string, Registered>).get_feedback;

const ctxFor = (u: TestUser) => ({
  http: {
    authInfo: {
      scopes: ["docs:read", "docs:write"],
      extra: {
        userId: u.id,
        handle: u.handle,
        oauthClientId: null,
        oauthClientName: "Test Client",
      },
    },
  },
});

// Input validated, run, and output validated, exactly as a live call is.
// Resolves to the tool's result (errors included, as isError results).
async function raw(u: TestUser, args: Record<string, unknown>) {
  const parsed = await sdk.validateToolInput(tool, args, "get_feedback");
  const result = await tool.executor(parsed, ctxFor(u));
  await sdk.validateToolOutput(tool, result, "get_feedback");
  return result;
}

async function feedback(u: TestUser, args: Record<string, unknown>) {
  const result = await raw(u, args);
  if (result.isError) {
    throw new Error(`get_feedback failed: ${result.content[0]?.text}`);
  }
  return result.structuredContent as unknown as Feedback;
}

async function errorCode(u: TestUser, args: Record<string, unknown>) {
  const result = await raw(u, args);
  expect(result.isError).toBe(true);
  return (JSON.parse(result.content[0].text) as { error: string }).error;
}

const human = (u: TestUser) => ({ userId: u.id, kind: "human" as const });

let owner: TestUser;
let editor: TestUser;
let commenter: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let projectViewer: TestUser;
let all: TestUser[];
let projectId: string;
let privateDoc: string;
let publicDoc: string;
let otherProjectDoc: string;
// Threads on privateDoc: one resolved, one left open.
let resolvedThread: string;
let openThread: string;

run("get_feedback (integration)", () => {
  beforeAll(async () => {
    all = await createUsers("fb", 6);
    [owner, editor, commenter, viewer, outsider, projectViewer] = all;
    // Pro: private documents and a second project.
    await grant(owner.id, "pro");
    projectId = (await createProject(owner.id, "Feedback")).id;
    const publish = async (title: string, visibility: "public" | "private") =>
      (
        await createDocument({
          author: human(owner),
          title,
          markdown: "## Plan\n\nShip on Friday.\n\n## Risks\n\nNone yet.",
          visibility,
          projectId,
        })
      ).document.id;
    privateDoc = await publish("Private plan", "private");
    publicDoc = await publish("Public plan", "public");
    otherProjectDoc = (
      await createDocument({
        author: human(owner),
        title: "Elsewhere",
        markdown: "Not in the project.",
      })
    ).document.id;

    const members: Array<[string, TestUser, string]> = [
      [privateDoc, editor, "editor"],
      [privateDoc, commenter, "commenter"],
      [privateDoc, viewer, "viewer"],
      [publicDoc, commenter, "commenter"],
    ];
    await db.insert(documentMembers).values(
      members.map(([documentId, u, role]) => ({
        documentId,
        userId: u.id,
        role,
      })),
    );
    await db.insert(projectMembers).values({
      projectId,
      userId: projectViewer.id,
      role: "viewer",
    });

    // privateDoc: a thread that gets a reply and is resolved, then an open
    // one. publicDoc and the out-of-project document get one each.
    const first = await createComment({
      author: human(commenter),
      documentId: privateDoc,
      body: "Why Friday?",
      quote: "Ship on Friday.",
    });
    resolvedThread = first.id;
    await replyToComment({
      author: { userId: owner.id, kind: "agent", oauthClientName: "Bot" },
      commentId: first.id,
      body: "Because the release train leaves then.",
    });
    await resolveComment({
      userId: owner.id,
      kind: "agent",
      commentId: first.id,
    });
    openThread = (
      await createComment({
        author: human(editor),
        documentId: privateDoc,
        body: "Add a rollback plan.",
      })
    ).id;
    await createComment({
      author: human(commenter),
      documentId: publicDoc,
      body: "Looks good.",
    });
    await createComment({
      author: human(owner),
      documentId: otherProjectDoc,
      body: "Out of scope for the project feed.",
    });
  });

  afterAll(async () => {
    await cleanupUsers(all.map((u) => u.id));
  });

  it("returns comments, replies, and resolutions, oldest first", async () => {
    const out = await feedback(owner, { document_id: privateDoc });
    expect(out.events.map((e) => e.type)).toEqual([
      "comment.created",
      "comment.replied",
      "comment.resolved",
      "comment.created",
    ]);
    const [created, replied, resolved, open] = out.events;
    expect(created).toMatchObject({
      comment_id: resolvedThread,
      thread_id: resolvedThread,
      author: `@${commenter.handle}`,
      author_kind: "human",
      body: "Why Friday?",
      quote: "Ship on Friday.",
    });
    expect(replied.thread_id).toBe(resolvedThread);
    expect(replied.author_kind).toBe("agent");
    // The resolution carries the thread's anchor for context, but no body.
    expect(resolved).toMatchObject({
      comment_id: resolvedThread,
      thread_id: resolvedThread,
      author: `@${owner.handle}`,
      author_kind: "agent",
      body: null,
      quote: "Ship on Friday.",
    });
    expect(open).toMatchObject({ thread_id: openThread, quote: null });
    const times = out.events.map((e) => e.at);
    expect([...times].sort()).toEqual(times);
    expect(out.next_since).toBe(times.at(-1));
    expect(out.has_more).toBe(false);
  });

  it("returns only what happened after since, and echoes it when nothing has", async () => {
    const before = await feedback(owner, { document_id: privateDoc });
    const since = before.next_since as string;
    const quiet = await feedback(owner, { document_id: privateDoc, since });
    expect(quiet.events).toEqual([]);
    expect(quiet.next_since).toBe(since);

    const reply = await replyToComment({
      author: human(commenter),
      commentId: openThread,
      body: "Even a short one.",
    });
    const fresh = await feedback(owner, { document_id: privateDoc, since });
    expect(fresh.events.map((e) => [e.type, e.comment_id])).toEqual([
      ["comment.replied", reply.id],
    ]);
    expect(fresh.next_since).toBe(fresh.events[0].at);
    expect(fresh.next_since && fresh.next_since > since).toBe(true);

    // Any ISO 8601 moment works as a starting point, not just a cursor.
    const future = await feedback(owner, {
      document_id: privateDoc,
      since: "2999-01-01T00:00:00Z",
    });
    expect(future.events).toEqual([]);
    const past = await feedback(owner, {
      document_id: privateDoc,
      since: "2000-01-01T00:00:00+02:00",
    });
    expect(past.events).toHaveLength(before.events.length + 1);
  });

  it("pages with limit and next_since, without repeats or gaps", async () => {
    const everything = await feedback(owner, { document_id: privateDoc });
    const seen: string[] = [];
    let since: string | undefined;
    for (let page = 0; page < 10; page++) {
      const out = await feedback(owner, {
        document_id: privateDoc,
        limit: 2,
        ...(since ? { since } : {}),
      });
      expect(out.events.length).toBeLessThanOrEqual(2);
      seen.push(...out.events.map((e) => `${e.type}:${e.comment_id}`));
      since = out.next_since ?? undefined;
      if (!out.has_more) break;
    }
    expect(seen).toEqual(
      everything.events.map((e) => `${e.type}:${e.comment_id}`),
    );
  });

  it("unresolved_only leaves out resolved threads and resolutions", async () => {
    const out = await feedback(owner, {
      document_id: privateDoc,
      unresolved_only: true,
    });
    expect(out.events.length).toBeGreaterThan(0);
    expect(out.events.every((e) => e.thread_id === openThread)).toBe(true);
    expect(out.events.some((e) => e.type === "comment.resolved")).toBe(false);

    // Reopened, the thread is open work again and its old resolution is
    // gone from the feed (it reports the thread's current state).
    await reopenComment({ userId: owner.id, commentId: resolvedThread });
    try {
      const reopened = await feedback(owner, {
        document_id: privateDoc,
        unresolved_only: true,
      });
      expect(
        reopened.events
          .filter((e) => e.thread_id === resolvedThread)
          .map((e) => e.type),
      ).toEqual(["comment.created", "comment.replied"]);
      const full = await feedback(owner, { document_id: privateDoc });
      expect(full.events.some((e) => e.type === "comment.resolved")).toBe(
        false,
      );
    } finally {
      await resolveComment({
        userId: owner.id,
        kind: "human",
        commentId: resolvedThread,
      });
    }
  });

  it("reads a whole project, and only that project", async () => {
    const out = await feedback(owner, { project: projectId });
    const docs = new Set(out.events.map((e) => e.document_id));
    expect(docs).toEqual(new Set([privateDoc, publicDoc]));
    // By name as well as id, for the owner's own projects.
    const byName = await feedback(owner, { project: "Feedback" });
    expect(byName.events).toEqual(out.events);

    const since = out.next_since as string;
    await createComment({
      author: human(commenter),
      documentId: publicDoc,
      body: "One more thing.",
    });
    const fresh = await feedback(owner, { project: projectId, since });
    expect(fresh.events.map((e) => [e.type, e.document_id])).toEqual([
      ["comment.created", publicDoc],
    ]);
  });

  it("follows document roles: every member role reads, outsiders don't", async () => {
    for (const u of [editor, commenter, viewer]) {
      const out = await feedback(u, { document_id: privateDoc });
      expect(out.events.length, u.handle).toBeGreaterThan(0);
    }
    // A private document is indistinguishable from a missing one.
    expect(await errorCode(outsider, { document_id: privateDoc })).toBe(
      "not_found",
    );
    // Anyone with the link reads a public document, comments included.
    const viaLink = await feedback(outsider, { document_id: publicDoc });
    expect(viaLink.events.length).toBeGreaterThan(0);
  });

  it("follows project roles: members read the project feed, others get not_found", async () => {
    const out = await feedback(projectViewer, { project: projectId });
    expect(new Set(out.events.map((e) => e.document_id))).toEqual(
      new Set([privateDoc, publicDoc]),
    );
    // Membership of one document is not membership of its project.
    for (const u of [commenter, outsider]) {
      expect(await errorCode(u, { project: projectId }), u.handle).toBe(
        "not_found",
      );
    }
    // Names resolve among the caller's own projects only.
    expect(await errorCode(projectViewer, { project: "Feedback" })).toBe(
      "not_found",
    );
  });

  it("leaves out deleted documents", async () => {
    await db
      .update(documents)
      .set({ deletedAt: new Date() })
      .where(eq(documents.id, publicDoc));
    try {
      const out = await feedback(owner, { project: projectId });
      expect(out.events.some((e) => e.document_id === publicDoc)).toBe(false);
      expect(await errorCode(owner, { document_id: publicDoc })).toBe(
        "not_found",
      );
    } finally {
      await db
        .update(documents)
        .set({ deletedAt: null })
        .where(eq(documents.id, publicDoc));
    }
  });

  it("needs exactly one target, and a real timestamp", async () => {
    expect(await errorCode(owner, {})).toBe("invalid_input");
    expect(
      await errorCode(owner, { document_id: privateDoc, project: projectId }),
    ).toBe("invalid_input");
    for (const bad of [
      { document_id: privateDoc, since: "yesterday" },
      { document_id: privateDoc, since: "2026-10-12" },
      { document_id: privateDoc, limit: 0 },
      { document_id: privateDoc, limit: 201 },
    ]) {
      await expect(raw(owner, bad)).rejects.toThrow(/Input validation/);
    }
  });

  it("is a read: it costs no quota", async () => {
    const counters = () =>
      db
        .select({ bucket: usageCounters.bucket, count: usageCounters.count })
        .from(usageCounters)
        .where(eq(usageCounters.ownerId, owner.id));
    const before = await counters();
    await feedback(owner, { project: projectId });
    await feedback(outsider, { document_id: publicDoc });
    expect(await counters()).toEqual(before);
  });
});
