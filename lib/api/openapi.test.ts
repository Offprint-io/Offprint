import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { openApiDocument } from "@/lib/api/openapi";
import { apiTools } from "@/lib/api/registry";
import { registerTools } from "@/lib/mcp/tools";

// The API and its OpenAPI document are generated from the MCP tool
// definitions. These tests keep it that way: nothing is hand-listed.
describe("REST API definitions", () => {
  it("exposes exactly the tools the MCP server registers", () => {
    const names: string[] = [];
    const server = new McpServer({ name: "t", version: "0" });
    // biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
    registerTools(server as any);
    // biome-ignore lint/suspicious/noExplicitAny: ditto
    names.push(...Object.keys((server as any)._registeredTools));
    expect(
      apiTools()
        .map((t) => t.name)
        .sort(),
    ).toEqual(names.sort());
    expect(names.length).toBeGreaterThan(15);
  });

  it("documents every operation with request and response schemas", () => {
    const doc = openApiDocument();
    for (const tool of apiTools()) {
      const path = (doc.paths as Record<string, any>)[`/api/v1/${tool.name}`];
      expect(path, tool.name).toBeDefined();
      const post = path.post;
      expect(post.operationId).toBe(tool.name);
      expect(post.description).toBe(tool.description);
      expect(post.requestBody.content["application/json"].schema.type).toBe(
        "object",
      );
      expect(
        post.responses["200"].content["application/json"].schema,
      ).toBeDefined();
      expect(post.security).toEqual([{ apiKey: [] }]);
    }
  });

  it("is a bearer-key API with a shared error schema", () => {
    const doc = openApiDocument();
    expect(doc.components.securitySchemes.apiKey).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    expect(doc.components.schemas.Error.required).toEqual(["error", "message"]);
  });
});
