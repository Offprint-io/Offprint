import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  OUTPUT_SCHEMAS,
  STRICT_OUTPUT_SCHEMAS,
} from "@/lib/mcp/output-schemas";

// Clients cache a tool's outputSchema and validate every result against it.
// A schema that forbids unknown properties turns any added field into a
// failure for every client that cached the older schema (this broke
// get_document and diff_document when `provenance` was added).

function strictObjectPaths(node: unknown, path = "$"): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((n, i) => strictObjectPaths(n, `${path}[${i}]`));
  }
  if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    const here = o.additionalProperties === false ? [path] : [];
    return here.concat(
      Object.entries(o).flatMap(([k, v]) =>
        strictObjectPaths(v, `${path}.${k}`),
      ),
    );
  }
  return [];
}

describe("published MCP output schemas", () => {
  it("never forbid additional properties, at any depth", () => {
    for (const [name, schema] of Object.entries(OUTPUT_SCHEMAS)) {
      const json = z.toJSONSchema(schema, { io: "output" });
      expect(strictObjectPaths(json), name).toEqual([]);
    }
  });

  it("accept a result carrying fields they do not declare", () => {
    const withExtras = {
      user_id: "u",
      handle: "h",
      scopes: [],
      added_later: { nested: true },
    };
    expect(OUTPUT_SCHEMAS.whoami.safeParse(withExtras).success).toBe(true);
    // The same result fails the strict build, which the integration test uses
    // to catch undeclared fields.
    expect(STRICT_OUTPUT_SCHEMAS.whoami.safeParse(withExtras).success).toBe(
      false,
    );
  });

  it("still reject a result missing a declared field", () => {
    expect(OUTPUT_SCHEMAS.whoami.safeParse({ handle: "h" }).success).toBe(
      false,
    );
  });

  it("accept an old-shape get_document result and a new one with provenance", () => {
    const base = {
      title: "t",
      url: "https://x/y",
      revision: 1,
      your_role: null,
      project: null,
      directory_path: null,
      content: "c",
      truncated: false,
    };
    const prov = {
      author_kind: "agent",
      client: null,
      session_id: null,
      model: null,
      harness: null,
      change_note: null,
      step_summary: null,
    };
    expect(
      OUTPUT_SCHEMAS.get_document.safeParse({ ...base, provenance: prov })
        .success,
    ).toBe(true);
    expect(
      OUTPUT_SCHEMAS.get_document.safeParse({
        ...base,
        provenance: { ...prov, added_later: 1 },
      }).success,
    ).toBe(true);
  });
});
