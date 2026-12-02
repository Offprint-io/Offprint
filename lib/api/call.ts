import { type ApiTool, findApiTool, type ToolResult } from "@/lib/api/registry";
import { verifyAccessToken } from "@/lib/oauth/tokens";

// One REST call = one MCP tool call. The route verifies an API key, builds
// the same auth context the MCP transport hands a tool, validates the body
// with the tool's own input schema, and runs the tool's own handler. Scope
// checks, key restrictions, plan limits, provenance and error text are
// therefore exactly what MCP clients get.

const STATUS: Record<string, number> = {
  invalid_input: 400,
  forbidden: 403,
  not_found: 404,
  revision_conflict: 409,
  quota_exceeded: 429,
};

function json(body: unknown, status = 200, headers: HeadersInit = {}) {
  return Response.json(body, { status, headers });
}

function failure(code: string, message: string, status: number) {
  return json({ error: code, message }, status);
}

function bearer(req: Request): string | null {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1] : null;
}

function resultBody(result: ToolResult): Record<string, unknown> {
  if (result.structuredContent) return result.structuredContent;
  try {
    return JSON.parse(result.content[0]?.text ?? "{}");
  } catch {
    return { message: result.content[0]?.text ?? "" };
  }
}

export async function handleApiCall(
  req: Request,
  toolName: string,
): Promise<Response> {
  const tool: ApiTool | undefined = findApiTool(toolName);
  if (!tool) {
    return failure(
      "not_found",
      `No such operation '${toolName}'. GET /api/v1 lists them, and /api/v1/openapi.json describes each.`,
      404,
    );
  }

  const token = bearer(req);
  const authInfo = token ? await verifyAccessToken(req, token) : undefined;
  if (!authInfo) {
    return json(
      {
        error: "unauthorized",
        message:
          "Send an API key as 'Authorization: Bearer ofp_pat_…'. Create one under Settings > API keys. The key may be missing, expired or revoked.",
      },
      401,
      { "WWW-Authenticate": 'Bearer realm="offprint"' },
    );
  }
  if (authInfo.extra?.tokenType !== "personal") {
    return failure(
      "forbidden",
      "The REST API takes API keys, not OAuth tokens. Create a key under Settings > API keys, or use the MCP endpoint with this connection.",
      403,
    );
  }

  let body: unknown = {};
  const raw = await req.text();
  if (raw.trim() !== "") {
    try {
      body = JSON.parse(raw);
    } catch {
      return failure(
        "invalid_input",
        "The request body is not valid JSON.",
        400,
      );
    }
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return failure(
      "invalid_input",
      "The request body must be a JSON object of the operation's arguments.",
      400,
    );
  }

  const parsed = tool.inputSchema.safeParse(body);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`)
      .join("; ");
    return failure("invalid_input", `Invalid arguments. ${detail}`, 400);
  }

  const result = await tool.handler(parsed.data as Record<string, unknown>, {
    http: {
      authInfo: {
        scopes: authInfo.scopes,
        extra: (authInfo.extra ?? {}) as Record<string, unknown>,
      },
    },
  });
  const out = resultBody(result);
  if (result.isError) {
    const code = typeof out.error === "string" ? out.error : "invalid_input";
    return json(out, STATUS[code] ?? 400);
  }
  return json(out);
}
