import { handleApiCall } from "@/lib/api/call";

// POST /api/v1/<operation>: the MCP tool of that name, over plain HTTP with
// an API key. See /docs/api and /api/v1/openapi.json.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ tool: string }> },
) {
  const { tool } = await params;
  return handleApiCall(req, tool);
}

export const maxDuration = 60;
