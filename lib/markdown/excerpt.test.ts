import { describe, expect, it } from "vitest";
import { markdownExcerpt } from "./excerpt";

describe("markdownExcerpt", () => {
  it("skips headings and code, keeps prose and link text", () => {
    const md = [
      "# Build report",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "The build **passed** on [main](https://example.com) after two retries.",
    ].join("\n");
    expect(markdownExcerpt(md)).toBe(
      "The build passed on main after two retries.",
    );
  });

  it("joins paragraphs until the limit and cuts at a word", () => {
    const md = "First paragraph here.\n\nSecond paragraph goes on and on.";
    const out = markdownExcerpt(md, 30);
    expect(out).toBe("First paragraph here. Second…");
  });

  it("returns null when there is no prose", () => {
    expect(
      markdownExcerpt("# Only a title\n\n| a | b |\n|---|---|\n| 1 | 2 |"),
    ).toBeNull();
  });

  it("drops images and raw HTML", () => {
    expect(markdownExcerpt("![chart](x.png) Revenue rose. <br/>")).toBe(
      "Revenue rose.",
    );
  });
});
