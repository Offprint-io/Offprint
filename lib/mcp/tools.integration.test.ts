// Every MCP tool, called for real against the dev database, with each result
// checked by the SDK's own output validation (the same check a live call goes
// through). A handler whose result drifts from its outputSchema
// (lib/mcp/output-schemas.ts) fails here instead of failing the user's call.
// Runs only when DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/server";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createComment } from "@/lib/comments";
import { db } from "@/lib/db/client";
import {
  comments,
  documentMembers,
  documents,
  documentUrlHistory,
  planGrants,
  projects,
  revisions,
  usageCounters,
  users,
} from "@/lib/db/schema";
import { STRICT_OUTPUT_SCHEMAS } from "@/lib/mcp/output-schemas";
import { registerTools } from "@/lib/mcp/tools";

const run = process.env.DATABASE_URL ? describe : describe.skip;

const owner = randomUUID();
const reviewer = randomUUID();
const suffix = owner.slice(0, 8);
const ownerHandle = `t-tools-${suffix}`;
const createdDocIds: string[] = [];

type Result = {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type Registered = {
  executor: (args: unknown, ctx: unknown) => Promise<Result>;
  outputSchema?: unknown;
};

// The context the MCP route hands a tool once OAuth has authenticated the
// caller (lib/oauth/tokens.ts puts the user in authInfo.extra).
const ctx = {
  http: {
    authInfo: {
      scopes: ["docs:read", "docs:write"],
      extra: {
        userId: owner,
        handle: ownerHandle,
        oauthClientId: null,
        oauthClientName: "Test Client",
      },
    },
  },
};

const server = new McpServer({ name: "tools-test", version: "0" });
registerTools(server);
// biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
const sdk = server as any;
const tools = sdk._registeredTools as Record<string, Registered>;
const called = new Set<string>();

// Call a tool the way the SDK does: arguments through its input validation,
// then the result through its output validation (throws if
// structuredContent doesn't match the tool's outputSchema).
async function call(name: string, args: Record<string, unknown> = {}) {
  const tool = tools[name];
  const parsed = await sdk.validateToolInput(tool, args, name);
  const result = await tool.executor(parsed, ctx);
  if (result.isError) {
    throw new Error(`${name} failed: ${result.content[0]?.text}`);
  }
  await sdk.validateToolOutput(tool, result, name);
  // The published schemas allow unknown properties (see output-schemas.ts), so
  // also hold the result to the strict version: a handler may not return a
  // field the schema doesn't declare.
  STRICT_OUTPUT_SCHEMAS[name as keyof typeof STRICT_OUTPUT_SCHEMAS].parse(
    result.structuredContent,
  );
  // The text content and the structured content carry the same payload.
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  called.add(name);
  return result.structuredContent as Record<string, unknown> & {
    [k: string]: never;
  };
}

// > 20 KB, so get_document truncates and returns a table of contents.
const LONG = Array.from(
  { length: 40 },
  (_, i) =>
    `## Section ${i + 1}\n\n${"Offprint keeps every revision. ".repeat(20)}\n`,
).join("\n");

run("MCP tools return results matching their output schemas", () => {
  beforeAll(async () => {
    await db.insert(users).values(
      [
        { id: owner, handle: ownerHandle, tag: "owner" },
        { id: reviewer, handle: `t-toolsrev-${suffix}`, tag: "reviewer" },
      ].map(({ id, handle, tag }) => ({
        id,
        clerkUserId: `test_${id}`,
        handle,
        email: `${tag}-${suffix}@test.invalid`,
        emailVerifiedAt: new Date(),
      })),
    );
    // Free accounts get one project; the folder and move checks need two.
    await db
      .insert(planGrants)
      .values({ userId: owner, plan: "pro", reason: "test" });
  });

  afterAll(async () => {
    if (createdDocIds.length) {
      await db
        .delete(comments)
        .where(inArray(comments.documentId, createdDocIds));
      await db
        .delete(documentUrlHistory)
        .where(inArray(documentUrlHistory.documentId, createdDocIds));
      await db
        .delete(revisions)
        .where(inArray(revisions.documentId, createdDocIds));
      await db.delete(documents).where(inArray(documents.id, createdDocIds));
    }
    await db
      .delete(usageCounters)
      .where(inArray(usageCounters.ownerId, [owner, reviewer]));
    await db
      .delete(projects)
      .where(inArray(projects.ownerId, [owner, reviewer]));
    await db.delete(users).where(inArray(users.id, [owner, reviewer]));
  });

  it("whoami", async () => {
    const out = await call("whoami");
    expect(out.handle).toBe(ownerHandle);
  });

  it("publishes, revises, reads, and readdresses a document", async () => {
    const published = await call("publish_document", {
      title: "Schema check",
      markdown: "## Intro\n\nFirst revision.\n\n## Details\n\nMore text.",
      slug: "schema-check",
      directory_path: "notes/drafts",
      change_note: "first",
    });
    const documentId = published.document_id as unknown as string;
    createdDocIds.push(documentId);
    expect(published.directory_path).toBe("notes/drafts");

    const updated = await call("update_document", {
      document_id: documentId,
      markdown: "## Intro\n\nSecond revision.\n\n## Details\n\nMore text.",
      expected_revision: 1,
    });
    expect(updated.revision).toBe(2);
    const deduped = await call("update_document", {
      document_id: documentId,
      markdown: "## Intro\n\nSecond revision.\n\n## Details\n\nMore text.",
    });
    expect(deduped.deduped).toBe(true);

    // Revision 2 reworded one paragraph of revision 1.
    const diff = await call("diff_document", { document_id: documentId });
    expect(diff.from_revision).toBe(1);
    expect(diff.to_revision).toBe(2);
    expect(diff.to_author_kind).toBe("agent");
    expect(diff.passages_changed).toBe(1);
    const [change] = diff.changes as unknown as Array<{
      kind: string;
      before?: string;
      after?: string;
    }>;
    expect(change).toMatchObject({
      kind: "changed",
      before: "First revision.",
      after: "Second revision.",
    });

    await call("get_document", { document_id: documentId });
    await call("get_document", { document_id: documentId, revision: 1 });
    const section = await call("get_document", {
      document_id: documentId,
      section: "Details",
    });
    expect(section.content).toContain("More text.");
    await call("get_document", { document_id: documentId, lines: "1-2" });

    const moved = await call("set_document_url", {
      document_id: documentId,
      new_slug: "schema-check-renamed",
    });
    expect(String(moved.slug)).toContain("schema-check-renamed");
  });

  it("records self-reported provenance on publish and update", async () => {
    type Provenance = Record<string, string | null>;
    const published = await call("publish_document", {
      title: "Provenance",
      markdown: "First.",
      change_note: "draft",
      session_id: "sess-1",
      model: "  model-a  ",
      harness: "harness-x 1.2",
      step_summary: "Drafted the outline the user asked for.",
    });
    const documentId = published.document_id as unknown as string;
    createdDocIds.push(documentId);

    const read1 = await call("get_document", { document_id: documentId });
    expect(read1.provenance as unknown as Provenance).toEqual({
      author_kind: "agent",
      client: "Test Client",
      session_id: "sess-1",
      agent_id: null,
      agent_handle: null,
      // Trimmed on the way in.
      model: "model-a",
      harness: "harness-x 1.2",
      change_note: "draft",
      step_summary: "Drafted the outline the user asked for.",
    });

    // An update reports its own provenance; omitting it records nulls, not
    // the previous revision's values.
    await call("update_document", {
      document_id: documentId,
      markdown: "Second.",
      model: "model-b",
      step_summary: "Addressed review comments.",
    });
    await call("update_document", {
      document_id: documentId,
      markdown: "Third.",
    });
    const rev2 = await call("get_document", {
      document_id: documentId,
      revision: 2,
    });
    expect(rev2.provenance as unknown as Provenance).toMatchObject({
      model: "model-b",
      harness: null,
      step_summary: "Addressed review comments.",
    });
    const head = await call("get_document", { document_id: documentId });
    expect(head.provenance as unknown as Provenance).toMatchObject({
      model: null,
      harness: null,
      step_summary: null,
      change_note: null,
    });
    // Past revisions keep what they were written with.
    const again = await call("get_document", {
      document_id: documentId,
      revision: 1,
    });
    expect(again.provenance).toEqual(read1.provenance);

    const diff = await call("diff_document", {
      document_id: documentId,
      from_revision: 1,
      to_revision: 2,
    });
    expect(diff.to_provenance as unknown as Provenance).toMatchObject({
      model: "model-b",
      step_summary: "Addressed review comments.",
    });

    // The history page reads these columns straight off the revision rows.
    const rows = await db
      .select({
        revision: revisions.revision,
        model: revisions.model,
        harness: revisions.harness,
        stepSummary: revisions.stepSummary,
      })
      .from(revisions)
      .where(eq(revisions.documentId, documentId))
      .orderBy(revisions.revision);
    expect(rows).toEqual([
      {
        revision: 1,
        model: "model-a",
        harness: "harness-x 1.2",
        stepSummary: "Drafted the outline the user asked for.",
      },
      {
        revision: 2,
        model: "model-b",
        harness: null,
        stepSummary: "Addressed review comments.",
      },
      { revision: 3, model: null, harness: null, stepSummary: null },
    ]);
  });

  it("rejects malformed provenance before writing anything", async () => {
    const before = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.ownerId, owner));
    for (const bad of [
      { model: "" },
      { model: "   " },
      { model: "m".repeat(101) },
      { harness: 42 },
      { step_summary: "s".repeat(1001) },
    ]) {
      await expect(
        call("publish_document", { title: "Bad", markdown: "x", ...bad }),
        JSON.stringify(bad).slice(0, 40),
      ).rejects.toThrow(/Input validation/);
      await expect(
        call("update_document", {
          document_id: createdDocIds[0],
          markdown: "never written",
          ...bad,
        }),
      ).rejects.toThrow(/Input validation/);
    }
    const after = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.ownerId, owner));
    expect(after).toHaveLength(before.length);
  });

  it("returns a table of contents when a read is truncated", async () => {
    const big = await call("publish_document", {
      title: "Long document",
      markdown: LONG,
    });
    createdDocIds.push(big.document_id as unknown as string);
    const read = await call("get_document", { document_id: big.document_id });
    expect(read.truncated).toBe(true);
    expect(Array.isArray(read.toc)).toBe(true);
  });

  it("lists documents and collaborators", async () => {
    const listed = await call("list_documents", { limit: 1 });
    expect(listed.next_cursor).not.toBeNull();
    await call("list_documents", { owned_by_me: true, query: "Schema" });

    await db.insert(documentMembers).values({
      documentId: createdDocIds[0],
      userId: reviewer,
      role: "commenter",
    });
    const members = await call("list_collaborators", {
      document_id: createdDocIds[0],
    });
    expect(members.members).toHaveLength(2);
  });

  it("works through comments: list, reply, resolve", async () => {
    const documentId = createdDocIds[0];
    expect(
      (await call("list_comments", { document_id: documentId })).comments,
    ).toEqual([]);

    const comment = await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId,
      body: "Say why.",
      quote: "Second revision.",
    });
    await createComment({
      author: { userId: reviewer, kind: "human" },
      documentId,
      body: "A document-level note, with no anchor.",
    });

    const open = await call("list_comments", {
      document_id: documentId,
      unresolved_only: true,
    });
    expect(open.comments).toHaveLength(2);

    const started = await call("comment_on_passage", {
      document_id: documentId,
      body: "Agent note on this passage.",
      quote: "Second revision.",
    });
    expect(started.anchor).toMatchObject({
      quote: "Second revision.",
      status: "anchored",
    });
    const general = await call("comment_on_passage", {
      document_id: documentId,
      body: "Agent note on the whole document.",
    });
    expect(general.anchor).toBeUndefined();
    await expect(
      call("comment_on_passage", {
        document_id: documentId,
        body: "x",
        quote: "no such text",
      }),
    ).rejects.toThrow(/could not be located/);
    await call("resolve_comment", { comment_id: started.comment_id as string });
    await call("resolve_comment", { comment_id: general.comment_id as string });

    await call("reply_to_comment", {
      comment_id: comment.id,
      body: "Because the first one was a draft.",
    });
    await call("resolve_comment", { comment_id: comment.id });

    const all = await call("list_comments", { document_id: documentId });
    const thread = (
      all.comments as unknown as Array<{
        comment_id: string;
        resolved: boolean;
        replies: unknown[];
        anchor?: unknown;
      }>
    ).find((c) => c.comment_id === comment.id);
    expect(thread?.resolved).toBe(true);
    expect(thread?.replies).toHaveLength(1);
    expect(thread?.anchor).toBeDefined();

    // The same activity as a feed (lib/mcp/feedback.integration.test.ts
    // covers the cursor and permissions in depth).
    const feed = await call("get_feedback", { document_id: documentId });
    expect(
      (feed.events as unknown as Array<{ type: string }>).map((e) => e.type),
    ).toEqual([
      "comment.created",
      "comment.created",
      "comment.created", // comment_on_passage, anchored
      "comment.created", // comment_on_passage, document-level
      "comment.resolved",
      "comment.resolved",
      "comment.replied",
      "comment.resolved",
    ]);
  });

  // lib/reviews.integration.test.ts covers roles, plans and resets in depth.
  it("works through a review: off, requested, approved, sent back", async () => {
    const documentId = createdDocIds[0];
    const off = await call("get_review_state", { document_id: documentId });
    expect(off.enabled).toBe(false);
    expect(off.state).toBeNull();
    expect(off.note).toContain("not enabled");

    const requested = await call("request_review", {
      document_id: documentId,
    });
    expect(requested.state).toBe("in_review");
    const head = requested.revision;

    const approved = await call("approve", {
      document_id: documentId,
      revision: head,
      note: "Ship it.",
    });
    expect(approved).toMatchObject({ state: "approved", revision: head });

    const back = await call("request_changes", {
      document_id: documentId,
      note: "One more pass on the intro.",
    });
    expect(back.state).toBe("changes_requested");

    const on = await call("get_review_state", { document_id: documentId });
    expect(on).toMatchObject({
      enabled: true,
      state: "changes_requested",
      revision: head,
      head_revision: head,
    });
    expect(
      (on.decisions as unknown as Array<{ decision: string }>).map(
        (d) => d.decision,
      ),
    ).toEqual(["changes_requested", "approved"]);
  });

  it("organizes projects and folders", async () => {
    await call("list_projects");
    const project = await call("create_project", { name: "Schema project" });
    await call("create_directory", {
      project: project.id,
      path: "outer/inner",
    });
    await call("move_document", {
      document_id: createdDocIds[0],
      project: project.id,
      directory_path: "outer/inner",
    });
    const tree = await call("get_project", { project: project.id });
    const outer = (
      tree.directories as unknown as Array<{ directories: unknown[] }>
    )[0];
    expect(outer.directories).toHaveLength(1);
    await call("list_projects");
  });

  it("deletes a document", async () => {
    const out = await call("delete_document", {
      document_id: createdDocIds[1],
    });
    expect(out.deleted).toBe(true);
  });

  it("covered every registered tool", () => {
    expect([...called].sort()).toEqual(Object.keys(tools).sort());
  });
});
