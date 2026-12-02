// Agent identity (agent_id / agent_handle) on every write tool: stored with
// the write, returned wherever the write is read back, null when not given,
// and refused when malformed. Runs only when DATABASE_URL is set.
import { McpServer } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_IDENTITY_INPUT } from "@/lib/agent-identity";
import { registerTools } from "@/lib/mcp/tools";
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
const server = new McpServer({ name: "identity-test", version: "0" });
registerTools(server);
// biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
const sdk = server as any;
const tools = sdk._registeredTools as Record<
  string,
  { executor: (a: unknown, c: unknown) => Promise<Result> }
>;

let owner: TestUser;
// biome-ignore lint/suspicious/noExplicitAny: test helper
type Out = Record<string, any>;

async function call(name: string, args: Record<string, unknown>): Promise<Out> {
  const tool = tools[name];
  const parsed = await sdk.validateToolInput(tool, args, name);
  const r = await tool.executor(parsed, {
    http: {
      authInfo: {
        scopes: ["docs:read", "docs:write"],
        extra: {
          userId: owner.id,
          handle: owner.handle,
          oauthClientId: null,
          oauthClientName: "Test Client",
        },
      },
    },
  });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  await sdk.validateToolOutput(tool, r, name);
  return r.structuredContent as Out;
}

const A = { agent_id: "writer-7f3a", agent_handle: "docs-writer" };
const B = { agent_id: "reviewer:2", agent_handle: "@reviewer" }; // @ is stripped

run("agent identity on write tools", () => {
  beforeAll(async () => {
    [owner] = await createUsers("ident", 1);
    await grant(owner.id, "pro");
  });
  afterAll(async () => {
    await cleanupUsers([owner.id]);
  });

  it("is stored on revisions and shown in provenance", async () => {
    const pub = await call("publish_document", {
      title: "Identity",
      markdown: "# Identity\n\nFirst claim. Second claim.\n",
      ...A,
    });
    const id = pub.document_id as string;
    const got = await call("get_document", { document_id: id });
    expect(got.provenance).toMatchObject({
      agent_id: "writer-7f3a",
      agent_handle: "docs-writer",
      client: "Test Client",
    });

    await call("update_document", {
      document_id: id,
      expected_revision: 1,
      markdown: "# Identity\n\nFirst claim. Second claim. More.\n",
      ...B,
    });
    const v2 = await call("get_document", { document_id: id });
    expect(v2.provenance).toMatchObject({
      agent_id: "reviewer:2",
      agent_handle: "reviewer",
    });
    // The diff reports who made the target revision.
    const diff = await call("diff_document", {
      document_id: id,
      from_revision: 1,
      to_revision: 2,
    });
    expect(diff.to_provenance).toMatchObject({ agent_handle: "reviewer" });

    // Identity is optional: a write without it records nulls.
    await call("update_document", {
      document_id: id,
      expected_revision: 2,
      markdown: "# Identity\n\nFirst claim. Second claim. Even more.\n",
    });
    const v3 = await call("get_document", { document_id: id });
    expect(v3.provenance).toMatchObject({ agent_id: null, agent_handle: null });
    await call("delete_document", { document_id: id });
  });

  it("is stored on comments, replies, resolutions and the feedback feed", async () => {
    const pub = await call("publish_document", {
      title: "Identity comments",
      markdown: "# T\n\nFirst claim. Second claim.\n",
    });
    const id = pub.document_id as string;
    const started = await call("comment_on_passage", {
      document_id: id,
      body: "Cite this.",
      quote: "First claim.",
      ...A,
    });
    const threadId = started.comment_id as string;
    const bare = await call("comment_on_passage", {
      document_id: id,
      body: "No identity here.",
    });
    await call("reply_to_comment", {
      comment_id: threadId,
      body: "Done.",
      ...B,
    });
    await call("resolve_comment", { comment_id: threadId, ...B });

    const listed = (await call("list_comments", { document_id: id }))
      .comments as Out[];
    const t = listed.find((c) => c.comment_id === threadId) as Out;
    expect(t).toMatchObject({
      author_kind: "agent",
      agent_id: "writer-7f3a",
      agent_handle: "docs-writer",
      resolved: true,
      resolved_by_agent_id: "reviewer:2",
      resolved_by_agent_handle: "reviewer",
    });
    expect(t.replies[0]).toMatchObject({
      agent_id: "reviewer:2",
      agent_handle: "reviewer",
    });
    const b = listed.find((c) => c.comment_id === bare.comment_id) as Out;
    expect(b).toMatchObject({ agent_id: null, agent_handle: null });

    const events = (await call("get_feedback", { document_id: id }))
      .events as Out[];
    const by = (type: string, body: string | null) =>
      events.find((e) => e.type === type && e.body === body) as Out;
    expect(by("comment.created", "Cite this.")).toMatchObject({
      agent_handle: "docs-writer",
    });
    expect(by("comment.replied", "Done.")).toMatchObject({
      agent_handle: "reviewer",
    });
    expect(by("comment.resolved", null)).toMatchObject({
      agent_id: "reviewer:2",
    });
    await call("resolve_comment", { comment_id: bare.comment_id as string });
    await call("delete_document", { document_id: id });
  });

  it("is stored on review decisions", async () => {
    const pub = await call("publish_document", {
      title: "Identity review",
      markdown: "# R\n\nBody.\n",
    });
    const id = pub.document_id as string;
    await call("request_review", { document_id: id, ...A });
    await call("approve", { document_id: id, note: "LGTM", ...B });
    const state = await call("get_review_state", { document_id: id });
    expect(state.decisions[0]).toMatchObject({
      decision: "approved",
      reviewer_kind: "agent",
      agent_id: "reviewer:2",
      agent_handle: "reviewer",
    });
    await call("delete_document", { document_id: id });
  });

  it("refuses malformed identities", () => {
    const { agent_id, agent_handle } = AGENT_IDENTITY_INPUT;
    expect(agent_id.safeParse("ok-id_1:2/3").success).toBe(true);
    expect(agent_id.safeParse("has space").success).toBe(false);
    expect(agent_id.safeParse("x".repeat(101)).success).toBe(false);
    expect(agent_id.safeParse("").success).toBe(false);
    expect(agent_handle.safeParse("@docs-editor").data).toBe("docs-editor");
    expect(agent_handle.safeParse("<script>").success).toBe(false);
    expect(agent_handle.safeParse("a b").success).toBe(false);
    expect(agent_handle.safeParse("x".repeat(65)).success).toBe(false);
  });
});
