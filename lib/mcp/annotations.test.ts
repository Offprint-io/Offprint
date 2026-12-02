import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { registerTools } from "./tools";

// The Claude connector directory rejects tools without a title and a
// readOnlyHint or destructiveHint, and clients use the hints to decide when
// to ask before running a tool. Every tool must declare them.
describe("MCP tool annotations", () => {
  const server = new McpServer({ name: "annotations-test", version: "0" });
  registerTools(server);
  const tools = Object.entries(
    // biome-ignore lint/suspicious/noExplicitAny: the SDK keeps registrations private
    (server as any)._registeredTools as Record<
      string,
      {
        title?: string;
        annotations?: {
          title?: string;
          readOnlyHint?: boolean;
          destructiveHint?: boolean;
        };
        inputSchema?: { shape?: Record<string, { description?: string }> };
        outputSchema?: unknown;
        outputSchemaJson?: { type?: string; properties?: object };
      }
    >,
  );

  it("registers tools and can see their parameters", () => {
    expect(tools.length).toBeGreaterThan(0);
    // Guards the parameter check below against passing on empty shapes.
    const params = tools.flatMap(([, t]) =>
      Object.keys(t.inputSchema?.shape ?? {}),
    );
    expect(params.length).toBeGreaterThan(30);
  });

  it.each(tools)("%s has a title and a behavior hint", (_name, tool) => {
    expect(tool.title?.trim()).toBeTruthy();
    const a = tool.annotations ?? {};
    // Claude's directory reads the title from the annotations.
    expect(a.title).toBe(tool.title);
    expect(
      a.readOnlyHint === true || typeof a.destructiveHint === "boolean",
    ).toBe(true);
  });

  // Directories score tools on documented parameters, and models pick
  // arguments better with them.
  it.each(tools)("%s documents every parameter", (_name, tool) => {
    const shape = tool.inputSchema?.shape ?? {};
    const undocumented = Object.entries(shape)
      .filter(([, field]) => !field.description?.trim())
      .map(([key]) => key);
    expect(undocumented).toEqual([]);
  });

  // tools.integration.test.ts checks real results against these; here, that
  // every tool declares one and it converts to JSON Schema (directories and
  // clients read the JSON form, and the recursive folder schema must survive).
  it.each(tools)("%s declares an output schema", (_name, tool) => {
    expect(tool.outputSchema).toBeDefined();
    expect(tool.outputSchemaJson?.type).toBe("object");
    expect(Object.keys(tool.outputSchemaJson?.properties ?? {})).not.toEqual(
      [],
    );
  });

  it("marks only delete_document destructive", () => {
    const destructive = tools
      .filter(([, t]) => t.annotations?.destructiveHint === true)
      .map(([name]) => name);
    expect(destructive).toEqual(["delete_document"]);
  });
});
