import { describe, expect, it } from "vitest";
import { renderMarkdownForTest as render } from "./render";

describe("markdown rendering — sanitizer boundary", () => {
  it("strips script tags", async () => {
    const { html } = await render("hello\n\n<script>alert(1)</script>\n");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(1)");
  });

  it("strips inline event handlers", async () => {
    const { html } = await render('<img src="x" onerror="alert(1)">');
    expect(html).not.toContain("onerror");
  });

  it("strips javascript: hrefs", async () => {
    const { html } = await render("[click](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
  });

  it("strips style attributes", async () => {
    const { html } = await render('<p style="position:fixed">x</p>');
    expect(html).not.toContain("position:fixed");
  });

  it("blocks remote images but keeps data: URIs", async () => {
    const { html } = await render(
      "![tracker](https://evil.example/pixel.png)\n\n![inline](data:image/png;base64,iVBORw0KGgo=)",
    );
    expect(html).not.toContain("evil.example");
    expect(html).toContain("data:image/png");
  });

  it("marks external links nofollow/noopener and target=_blank", async () => {
    const { html } = await render("[site](https://example.com)");
    expect(html).toMatch(/rel="[^"]*nofollow[^"]*"/);
    expect(html).toMatch(/rel="[^"]*noopener[^"]*"/);
    expect(html).toContain('target="_blank"');
  });

  it("keeps mailto links", async () => {
    const { html } = await render("[mail](mailto:a@b.c)");
    expect(html).toContain('href="mailto:a@b.c"');
  });

  it("renders GFM tables and task lists", async () => {
    const { html } = await render(
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n",
    );
    expect(html).toContain("<table>");
    expect(html).toContain("checkbox");
  });

  it("highlights fenced code and survives unknown languages", async () => {
    const { html } = await render(
      "```ts\nconst x: number = 1\n```\n\n```notareallang\nzzz\n```\n",
    );
    expect(html).toContain("shiki");
    expect(html).toContain("zzz");
  });

  it("builds a TOC from heading ids", async () => {
    const { toc, html } = await render("# One\n\n## Two\n\ntext");
    expect(toc).toEqual([
      { id: "one", text: "One", depth: 1 },
      { id: "two", text: "Two", depth: 2 },
    ]);
    expect(html).toContain('id="one"');
  });
});
