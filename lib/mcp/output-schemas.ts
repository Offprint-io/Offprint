import { z } from "zod";

// The shape of every tool's successful result (MCP `outputSchema`). Clients
// and directories read these to know what a tool returns, and the SDK
// validates each result's `structuredContent` against them — a result that
// doesn't match fails the call, so these must stay exactly in step with the
// handlers in tools.ts. tools.integration.test.ts calls every tool for real
// and checks each result against its schema. Error results (isError) are not
// validated.

const role = z
  .enum(["owner", "editor", "commenter", "viewer"])
  .describe("Your role on the document or project.");
const visibility = z.enum(["public", "private"]);
const authorKind = z
  .enum(["agent", "human"])
  .describe("Whether an agent or a person wrote it.");
// The agent's own label for itself, as it reported it on the write. Several
// agents can share one account and client, so this is what tells them apart —
// but it is self-reported and unverified, and null for people and for agents
// that gave none. Optional so results from before this field still validate.
const agentFields = {
  agent_id: z
    .string()
    .nullable()
    .optional()
    .describe("The writing agent's self-reported id. Unverified."),
  agent_handle: z
    .string()
    .nullable()
    .optional()
    .describe("The writing agent's self-reported name. Unverified."),
};
const url = z.string().describe("Absolute URL of the document's page.");
const stableUrl = z
  .string()
  .describe("Permanent /d/ link that survives renames and moves.");
const timestamp = z.string().describe("ISO 8601 timestamp.");
const location = {
  project: z
    .string()
    .nullable()
    .describe("Name of the project the document is filed in."),
  directory_path: z
    .string()
    .nullable()
    .describe("Directory path inside the project; null at the project root."),
};

// Published (wire) schemas are deliberately tolerant of properties they don't
// list. Clients cache a tool's outputSchema and validate every result against
// it, so a field added later (like `provenance`) would make a strict cached
// schema reject the whole result until the client reconnected. Keeping the
// published objects open makes adding a field a non-breaking change.
// STRICT_OUTPUT_SCHEMAS is the same shapes with unknown keys rejected; the
// integration test uses it to catch a handler returning a field that is not
// declared here.
type ObjectFactory = typeof z.object;

function buildOutputSchemas(object: ObjectFactory) {
  const projectDocument = object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    url,
    visibility,
    revision: z.number().int(),
    updated_at: timestamp,
  });

  // Directories nest, so the schema refers to itself (zod v4 getter form).
  const directoryNode = object({
    id: z.string(),
    name: z.string(),
    path: z.string(),
    documents: z.array(projectDocument),
    get directories(): z.ZodArray<typeof directoryNode> {
      return z.array(directoryNode);
    },
  });

  const commentReply = object({
    comment_id: z.string(),
    author: z.string().nullable().describe("@handle of the author."),
    author_kind: authorKind,
    ...agentFields,
    body: z.string(),
    created_at: timestamp,
  });

  // Who wrote a revision. model, harness, and step_summary are self-reported
  // by the writing agent and null when it didn't say.
  const provenance = object({
    author_kind: authorKind,
    ...agentFields,
    client: z
      .string()
      .nullable()
      .describe("The connected client that wrote it, if an agent did."),
    session_id: z.string().nullable(),
    model: z.string().nullable(),
    harness: z.string().nullable(),
    change_note: z.string().nullable(),
    step_summary: z.string().nullable(),
  }).describe("Who wrote this revision, and what they said about it.");

  const reviewState = z
    .enum(["draft", "in_review", "approved", "changes_requested"])
    .describe(
      "draft: not in review; in_review: waiting for reviewers; approved / changes_requested: the latest decision on that revision.",
    );

  const reviewDecision = object({
    reviewer: z.string().nullable().describe("@handle of the reviewer."),
    reviewer_kind: authorKind,
    ...agentFields,
    decision: z.enum(["approved", "changes_requested"]),
    note: z.string().nullable(),
    revision: z.number().int().describe("The revision the decision was on."),
    at: timestamp,
  });

  return {
    whoami: object({
      user_id: z.string(),
      handle: z.string(),
      scopes: z.array(z.string()),
    }),

    publish_document: object({
      url,
      stable_url: stableUrl,
      document_id: z.string(),
      slug: z.string().describe("The final slug, including any random suffix."),
      revision: z.number().int(),
      bytes: z.number().int(),
      ...location,
    }),

    update_document: object({
      url,
      revision: z.number().int().describe("The document's revision now."),
      bytes_delta: z.number().int(),
      deduped: z
        .boolean()
        .describe(
          "True when the content was identical and nothing was written.",
        ),
    }),

    set_document_url: object({
      url,
      stable_url: stableUrl,
      slug: z.string(),
    }),

    get_document: object({
      title: z.string(),
      url,
      revision: z.number().int(),
      your_role: role
        .nullable()
        .describe("Your role, or null when reading a public document by link."),
      ...location,
      provenance,
      content: z
        .string()
        .describe("Markdown of the revision (or the part asked for)."),
      truncated: z.boolean(),
      toc: z
        .array(z.string())
        .optional()
        .describe("Headings, when the content was truncated."),
      note: z.string().optional(),
    }),

    diff_document: object({
      url,
      changes_url: z
        .string()
        .describe("The page showing these changes, for linking reviewers."),
      from_revision: z.number().int(),
      to_revision: z.number().int(),
      to_author_kind: authorKind.describe(
        "Whether an agent or a person wrote to_revision.",
      ),
      to_client: z
        .string()
        .nullable()
        .describe("The client that wrote to_revision, if an agent did."),
      change_note: z.string().nullable(),
      to_provenance: provenance,
      title_changed: z.boolean(),
      passages_changed: z.number().int(),
      words_added: z.number().int(),
      words_removed: z.number().int(),
      changes: z
        .array(
          object({
            kind: z.enum(["added", "removed", "changed"]),
            before: z
              .string()
              .optional()
              .describe("The passage before (removed or changed)."),
            after: z
              .string()
              .optional()
              .describe("The passage after (added or changed)."),
          }),
        )
        .describe("Only the passages that differ, in document order."),
    }),

    list_documents: object({
      documents: z.array(
        object({
          id: z.string(),
          slug: z.string(),
          title: z.string(),
          url,
          revision: z.number().int(),
          your_role: role,
          owner_handle: z.string(),
          visibility,
          project: z.string(),
          directory_path: location.directory_path,
          updated_at: timestamp,
          bytes: z.number().int(),
        }),
      ),
      next_cursor: z
        .string()
        .nullable()
        .describe(
          "Pass as cursor to get the next page; null on the last page.",
        ),
    }),

    delete_document: object({ deleted: z.boolean() }),

    list_comments: object({
      comments: z.array(
        object({
          comment_id: z.string(),
          author: z.string().nullable().describe("@handle of the author."),
          author_kind: authorKind,
          ...agentFields,
          body: z.string(),
          created_at: timestamp,
          resolved: z.boolean(),
          resolved_by_kind: z.string().nullable().optional(),
          resolved_by_agent_id: z.string().nullable().optional(),
          resolved_by_agent_handle: z.string().nullable().optional(),
          anchor: object({
            quote: z
              .string()
              .describe("The passage the comment is attached to."),
            status: z
              .enum(["anchored", "drifted", "orphaned"])
              .describe(
                "anchored: found as written; drifted: the text changed; orphaned: the text was removed.",
              ),
            confidence: z.number().nullable(),
            current_offset: z
              .number()
              .int()
              .nullable()
              .describe("Character offset in the current revision."),
          }).optional(),
          replies: z.array(commentReply),
        }),
      ),
    }),

    get_feedback: object({
      events: z
        .array(
          object({
            type: z
              .enum(["comment.created", "comment.replied", "comment.resolved"])
              .describe("A new thread, a reply in one, or a thread resolved."),
            at: timestamp.describe(
              "When it happened (UTC, microsecond precision).",
            ),
            comment_id: z
              .string()
              .describe(
                "The comment or reply; for a resolution, the thread's first comment.",
              ),
            thread_id: z
              .string()
              .describe("The thread's first comment; pass to reply/resolve."),
            document_id: z.string(),
            document_title: z.string(),
            url,
            author: z
              .string()
              .nullable()
              .describe("@handle of whoever wrote it, or resolved it."),
            author_kind: authorKind.nullable(),
            ...agentFields,
            body: z
              .string()
              .nullable()
              .describe("The comment text; null for a resolution."),
            quote: z
              .string()
              .nullable()
              .describe("The passage the thread is attached to, if any."),
            anchor_status: z
              .enum(["anchored", "drifted", "orphaned"])
              .nullable(),
          }),
        )
        .describe("Oldest first."),
      next_since: z
        .string()
        .nullable()
        .describe(
          "Pass as since on the next call to get only what happened after these events.",
        ),
      has_more: z
        .boolean()
        .describe("True when more events wait; call again with next_since."),
    }),

    comment_on_passage: object({
      comment_id: z
        .string()
        .describe(
          "The new thread's id; pass to reply_to_comment or resolve_comment.",
        ),
      anchor: object({
        quote: z
          .string()
          .describe("The passage as anchored, taken from the document source."),
        status: z.enum(["anchored", "drifted", "orphaned"]),
        confidence: z.number().nullable(),
        current_offset: z
          .number()
          .int()
          .nullable()
          .describe("Character offset in the current revision."),
      })
        .optional()
        .describe("Present when the comment is attached to a passage."),
    }),

    reply_to_comment: object({
      comment_id: z.string().describe("The new reply's id."),
      replied: z.boolean(),
    }),

    resolve_comment: object({
      comment_id: z.string(),
      resolved: z.boolean(),
    }),

    request_review: object({
      url,
      state: reviewState,
      revision: z
        .number()
        .int()
        .describe("The revision now in review: the current one."),
    }),

    get_review_state: object({
      enabled: z
        .boolean()
        .describe(
          "False when approvals are not turned on for this document; state and revision are then null.",
        ),
      state: reviewState.nullable(),
      revision: z
        .number()
        .int()
        .nullable()
        .describe("The revision the state applies to."),
      head_revision: z
        .number()
        .int()
        .describe("The document's current revision."),
      decisions: z
        .array(reviewDecision)
        .describe(
          "Recent review decisions, newest first, kept across opt-outs.",
        ),
      note: z.string().optional(),
    }),

    approve: object({
      url,
      state: reviewState,
      revision: z.number().int().describe("The revision approved."),
    }),

    request_changes: object({
      url,
      state: reviewState,
      revision: z.number().int().describe("The revision sent back."),
    }),

    list_collaborators: object({
      members: z.array(object({ handle: z.string(), role })),
    }),

    list_projects: object({
      projects: z.array(
        object({
          id: z.string(),
          name: z.string(),
          is_default: z.boolean(),
          your_role: role,
          owner_handle: z.string(),
          doc_count: z.number().int(),
        }),
      ),
    }),

    get_project: object({
      id: z.string(),
      name: z.string(),
      is_default: z.boolean(),
      your_role: role,
      owner_handle: z.string(),
      root_documents: z.array(projectDocument),
      directories: z.array(directoryNode),
    }),

    create_project: object({
      id: z.string(),
      name: z.string(),
      is_default: z.boolean(),
    }),

    create_directory: object({
      directory_id: z.string(),
      path: z.string(),
    }),

    move_document: object({
      document_id: z.string(),
      moved: z.boolean(),
      ...location,
    }),
  } as const;
}

export const OUTPUT_SCHEMAS = buildOutputSchemas(
  z.looseObject as unknown as ObjectFactory,
);
export const STRICT_OUTPUT_SCHEMAS = buildOutputSchemas(
  z.strictObject as unknown as ObjectFactory,
);
