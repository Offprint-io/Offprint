import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { registerTools } from "@/lib/mcp/tools";

// The REST API is the MCP tool set over HTTP. Nothing is defined twice: the
// definitions are captured from registerTools (lib/mcp/tools.ts) — the same
// names, descriptions, zod input and output schemas, annotations and
// handlers the MCP server registers — so a tool added or changed there
// appears in the API, its OpenAPI document and its docs with no further edit.

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type ApiTool = {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType | undefined;
  // The MCP handler, already wrapped (restriction, error shaping, analytics).
  handler: (
    args: Record<string, unknown>,
    ctx: {
      http: { authInfo: { scopes: string[]; extra: Record<string, unknown> } };
    },
  ) => Promise<ToolResult>;
};

type Config = {
  title?: string;
  description?: string;
  inputSchema?: z.ZodType;
  outputSchema?: z.ZodType;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
};

let cached: ApiTool[] | null = null;

export function apiTools(): ApiTool[] {
  if (cached) return cached;
  const captured: ApiTool[] = [];
  const recorder = {
    registerTool: (
      name: string,
      config: Config,
      handler: ApiTool["handler"],
    ) => {
      captured.push({
        name,
        title: config.title ?? name,
        description: config.description ?? "",
        readOnly: config.annotations?.readOnlyHint === true,
        destructive: config.annotations?.destructiveHint === true,
        // A tool with no input takes an empty object.
        inputSchema: config.inputSchema as z.ZodType,
        outputSchema: config.outputSchema,
        handler,
      });
    },
  };
  registerTools(recorder as unknown as McpServer);
  cached = captured;
  return captured;
}

export function findApiTool(name: string): ApiTool | undefined {
  return apiTools().find((t) => t.name === name);
}
