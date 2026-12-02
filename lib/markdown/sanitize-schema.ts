import { defaultSchema } from "rehype-sanitize";

// Strict allowlist (SPEC §8, non-negotiable): no style, no on* (the default
// schema never allows event handlers), href limited to http/https/mailto,
// and remote images blocked in P0 — img src may only be a data: URI, which
// kills tracking pixels and IP leaks on link-shared documents.
export const sanitizeSchema: typeof defaultSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["data"],
  },
  attributes: {
    ...defaultSchema.attributes,
    "*": (defaultSchema.attributes?.["*"] ?? []).filter(
      (attr) => attr !== "style",
    ),
  },
};
