import { z } from "zod";
import { apiTools } from "@/lib/api/registry";
import { SITE_URL } from "@/lib/site";

// The OpenAPI document, generated from the registry (lib/api/registry.ts),
// so it can never describe a different API than the one that runs.

const ERROR = {
  type: "object",
  required: ["error", "message"],
  properties: {
    error: {
      type: "string",
      enum: [
        "invalid_input",
        "unauthorized",
        "forbidden",
        "not_found",
        "revision_conflict",
        "quota_exceeded",
      ],
    },
    message: {
      type: "string",
      description: "What went wrong and what to do next.",
    },
  },
  additionalProperties: true,
};

function schemaOf(schema: z.ZodType | undefined, io: "input" | "output") {
  if (!schema) return { type: "object" };
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return rest;
}

const errorResponse = (description: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
  },
});

export function openApiDocument() {
  const paths: Record<string, unknown> = {};
  for (const t of apiTools()) {
    paths[`/api/v1/${t.name}`] = {
      post: {
        operationId: t.name,
        summary: t.title,
        description: t.description,
        "x-read-only": t.readOnly,
        "x-destructive": t.destructive,
        security: [{ apiKey: [] }],
        requestBody: {
          required: false,
          content: {
            "application/json": { schema: schemaOf(t.inputSchema, "input") },
          },
        },
        responses: {
          "200": {
            description: "Success.",
            content: {
              "application/json": {
                schema: schemaOf(t.outputSchema, "output"),
              },
            },
          },
          "400": errorResponse("Invalid arguments."),
          "401": errorResponse("Missing, expired or revoked API key."),
          "403": errorResponse(
            "The key's scope, restriction or role does not allow this.",
          ),
          "404": errorResponse("Not found, or outside the key's restriction."),
          "409": errorResponse("The document changed since expected_revision."),
          "429": errorResponse("A plan limit or daily quota was reached."),
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Offprint API",
      version: "1.0.0",
      description:
        "The Offprint MCP tools over plain HTTP. Every operation is POST /api/v1/<name> with the tool's arguments as a JSON body, authenticated with an API key (Settings > API keys). Behaviour, limits and errors are identical to the MCP endpoint.",
    },
    servers: [{ url: SITE_URL }],
    paths,
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          description: "An API key: 'Authorization: Bearer ofp_pat_…'.",
        },
      },
      schemas: { Error: ERROR },
    },
  };
}
