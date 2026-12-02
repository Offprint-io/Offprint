import { describe, expect, it } from "vitest";
import { splitBySlots } from "./comment-marks";
import { renderMarkdownForTest } from "./render";

const MD = `## Setup

Run the installer with **elevated** privileges before starting.

Some plain prose paragraph that a reader can select and comment on.

\`\`\`js
const x = 1;
\`\`\`
`;

function range(quote: string): { start: number; end: number } {
  const start = MD.indexOf(quote);
  if (start < 0) throw new Error(`not in MD: ${quote}`);
  return { start, end: start + quote.length };
}

describe("rehypeCommentMarks", () => {
  it("wraps a plain-prose source range in a linked mark and slots a card", async () => {
    const r = range("plain prose paragraph");
    const { html } = await renderMarkdownForTest(MD, [
      { id: "abc", ...r, status: "anchored" },
    ]);
    expect(html).toContain(
      '<mark class="cmt cmt-anchored" style="anchor-name: --cmt-abc"><label for="chk-abc">plain prose paragraph</label></mark>',
    );
    // Slot lands after the paragraph, before the code block.
    const slot = html.indexOf('data-comment-slot="abc"');
    expect(slot).toBeGreaterThan(html.indexOf("plain prose"));
    expect(slot).toBeLessThan(html.indexOf("<pre"));
  });

  it("spans formatting boundaries as multiple mark segments", async () => {
    const r = range("installer with **elevated** privileges");
    const { html } = await renderMarkdownForTest(MD, [
      { id: "b", ...r, status: "drifted" },
    ]);
    // Three text nodes intersect: before the bold run, inside it, after it.
    const segments = html.match(/<mark class="cmt cmt-drifted"/g);
    expect(segments?.length).toBe(3);
    expect(html).toContain("<strong>");
    expect(html).toContain("elevated");
  });

  it("marks heading text without nesting a link inside the autolink anchor", async () => {
    const r = range("Setup");
    const { html } = await renderMarkdownForTest(MD, [
      { id: "h", ...r, status: "anchored" },
    ]);
    expect(html).toContain("<mark");
    // No toggle inside the mark — the heading is already wrapped in a link,
    // and interactive content inside <a> is invalid.
    expect(html).not.toContain('<label for="chk-h"');
  });

  it("never wraps inside code blocks", async () => {
    const r = range("const x = 1;");
    const { html } = await renderMarkdownForTest(MD, [
      { id: "code", ...r, status: "anchored" },
    ]);
    expect(html).not.toContain("<mark");
    // The card is still reachable via the fallback slot.
    expect(html).toContain('data-comment-slot="code"');
  });

  it("renders identically to the plain path when no highlights exist", async () => {
    const plain = await renderMarkdownForTest(MD);
    const empty = await renderMarkdownForTest(MD, []);
    expect(empty.html).toBe(plain.html);
    expect(plain.html).not.toContain("data-comment-slot");
  });
});

describe("splitBySlots", () => {
  it("splits HTML into chunks interleaved with slot ids", () => {
    const html =
      '<p>one</p><div data-comment-slot="a"></div><p>two</p><div data-comment-slot="b"></div>';
    expect(splitBySlots(html)).toEqual([
      { html: "<p>one</p>", slotId: "a" },
      { html: "<p>two</p>", slotId: "b" },
      { html: "", slotId: null },
    ]);
  });

  it("passes through slot-free HTML untouched", () => {
    expect(splitBySlots("<p>doc</p>")).toEqual([
      { html: "<p>doc</p>", slotId: null },
    ]);
  });
});
