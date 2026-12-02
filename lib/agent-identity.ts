import { z } from "zod";

// Who an agent says it is, reported on each write so other agents (and
// people) reading a document, comment or review can tell which agent wrote it
// — several agents often share one account and one OAuth client.
//
// Self-reported and NEVER verified, like model and harness: Offprint knows the
// account and the client (those stay authoritative); this is a label the
// agent attaches. Every surface that shows it says so.

export type AgentIdentity = {
  agentId?: string | null;
  agentHandle?: string | null;
};

// The identity as stored and returned, null when the agent gave none.
export type StoredAgentIdentity = {
  agentId: string | null;
  agentHandle: string | null;
};

export const AGENT_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,100}$/;
export const AGENT_HANDLE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

// Tool input fields, spread into every write tool's inputSchema.
export const AGENT_IDENTITY_INPUT = {
  agent_id: z
    .string()
    .trim()
    .regex(
      AGENT_ID_PATTERN,
      "agent_id must be 1–100 characters: letters, digits and . _ : / -",
    )
    .optional()
    .describe(
      "A stable identifier for you, the agent making this call (for example a UUID or 'reviewer-bot:7'). Shown with what you write so other agents can tell who wrote it. Self-reported; not verified.",
    ),
  agent_handle: z
    .string()
    .trim()
    .transform((h) => h.replace(/^@/, ""))
    .pipe(
      z
        .string()
        .regex(
          AGENT_HANDLE_PATTERN,
          "agent_handle must be 1–64 characters: letters, digits and . _ -",
        ),
    )
    .optional()
    .describe(
      "The short name you go by (for example 'docs-editor'), without an @. Shown with what you write. Self-reported; not verified, and not an Offprint account handle.",
    ),
};

export function identityOf(args: {
  agent_id?: string;
  agent_handle?: string;
}): StoredAgentIdentity {
  return {
    agentId: args.agent_id ?? null,
    agentHandle: args.agent_handle ?? null,
  };
}

// How a byline names a self-reported agent: "docs-editor", or the id when it
// gave no handle; null when it reported neither.
export function agentLabel(i: StoredAgentIdentity): string | null {
  return i.agentHandle ?? i.agentId;
}
