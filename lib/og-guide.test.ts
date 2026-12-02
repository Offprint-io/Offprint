import { describe, expect, it, vi } from "vitest";

// The guide share card route (app/og/guide/[slug]/route.tsx). It must render
// a PNG for an indexed guide and 404 for anything else, so no other
// document's title can be read through it.
vi.mock("@/lib/indexing", () => ({
  listIndexableDocumentsSafe: async () => [
    {
      id: "g1",
      slug: "share-claude-code-output-AbC123",
      title: "How to share Claude Code output with your team",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: "g2",
      slug: "long-title-XyZ789",
      title:
        "Using an agent to draft RFCs and design docs, with human review, for teams that ship weekly",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
}));

const { GET } = await import("@/app/og/guide/[slug]/route");

const get = (slug: string) =>
  GET(new Request(`https://offprint.io/og/guide/${slug}`), {
    params: Promise.resolve({ slug }),
  });

describe("guide share card", () => {
  it("renders a PNG for an indexed guide", async () => {
    const res = await get("share-claude-code-output-AbC123");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("s-maxage");
    const bytes = new Uint8Array(await res.arrayBuffer());
    // PNG signature.
    expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("renders long titles", async () => {
    const res = await get("long-title-XyZ789");
    expect(res.status).toBe(200);
  });

  it("404s for anything that isn't an indexed guide", async () => {
    const res = await get("someone-elses-private-doc-Q1w2E3");
    expect(res.status).toBe(404);
  });
});
