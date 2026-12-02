import { apiTools } from "@/lib/api/registry";
import { SITE_URL } from "@/lib/site";

// The index: every operation, generated from the same definitions MCP uses.
export function GET() {
  return Response.json({
    openapi: `${SITE_URL}/api/v1/openapi.json`,
    docs: `${SITE_URL}/docs/api`,
    operations: apiTools().map((t) => ({
      name: t.name,
      method: "POST",
      path: `/api/v1/${t.name}`,
      description: t.description,
      read_only: t.readOnly,
    })),
  });
}
