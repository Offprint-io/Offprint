import { apiTools } from "@/lib/api/registry";

// Every tool a credential can call, for the audit log's tool filter. Read from
// the same registry the MCP server and HTTP API register from, so a tool added
// in lib/mcp/tools.ts appears here with no further edit.
export function auditToolOptions(): { name: string; title: string }[] {
  return apiTools()
    .map((t) => ({ name: t.name, title: t.title }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
