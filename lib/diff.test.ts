import { describe, expect, it } from "vitest";
import { diffMarkdown, readableText, splitBlocks } from "./diff";

describe("splitBlocks", () => {
  it("splits paragraphs, headings, list items, and table rows", () => {
    expect(
      splitBlocks(
        "# Title\n\nOne line\ncontinued.\n\n- a\n- b\n\n| x |\n| y |",
      ),
    ).toEqual([
      "# Title",
      "One line\ncontinued.",
      "- a",
      "- b",
      "| x |",
      "| y |",
    ]);
  });

  it("keeps a fenced code block whole, blank lines included", () => {
    const md = "Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter";
    expect(splitBlocks(md)).toEqual([
      "Intro",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
      "After",
    ]);
  });
});

describe("diffMarkdown", () => {
  it("reports nothing for identical documents", () => {
    const d = diffMarkdown("# A\n\nSame text.", "# A\n\nSame text.");
    expect(d.blocksChanged).toBe(0);
    expect(d.blocks.every((b) => b.kind === "same")).toBe(true);
  });

  it("pairs a reworded paragraph and diffs it word by word", () => {
    const d = diffMarkdown(
      "The client retries on 429 with backoff.",
      "The client retries on 429 and 5xx with exponential backoff.",
    );
    expect(d.blocks).toHaveLength(1);
    const block = d.blocks[0];
    expect(block.kind).toBe("changed");
    if (block.kind !== "changed") return;
    const added = block.parts.filter((p) => p.added).map((p) => p.text.trim());
    expect(added).toEqual(expect.arrayContaining(["and 5xx", "exponential"]));
    expect(d.wordsAdded).toBe(3);
    expect(d.wordsRemoved).toBe(0);
  });

  it("treats unrelated replacements as a removal and an addition", () => {
    const d = diffMarkdown(
      "Intro.\n\nMetrics are scraped every fifteen seconds.",
      "Intro.\n\nLogs ship to the aggregator nightly.",
    );
    expect(d.blocks.map((b) => b.kind)).toEqual(["same", "removed", "added"]);
  });

  it("finds an inserted section between unchanged ones", () => {
    const d = diffMarkdown(
      "## One\n\nFirst.\n\n## Three\n\nThird.",
      "## One\n\nFirst.\n\n## Two\n\nSecond.\n\n## Three\n\nThird.",
    );
    expect(d.blocks.map((b) => b.kind)).toEqual([
      "same",
      "same",
      "added",
      "added",
      "same",
      "same",
    ]);
    expect(d.wordsAdded).toBe(3);
  });

  it("counts a deleted list item", () => {
    const d = diffMarkdown(
      "- keep\n- drop this\n- keep too",
      "- keep\n- keep too",
    );
    expect(d.blocks.filter((b) => b.kind === "removed")).toEqual([
      { kind: "removed", text: "- drop this", style: "list" },
    ]);
    expect(d.wordsRemoved).toBe(3);
  });
});

describe("readable diffs", () => {
  it("drops Markdown punctuation but keeps code exact", () => {
    expect(readableText("## The **plan**")).toBe("The plan");
    expect(readableText("- see [the docs](https://x.dev) and `npm i`")).toBe(
      "• see the docs and npm i",
    );
    expect(readableText("```\n**literal**\n```")).toBe("```\n**literal**\n```");
    expect(readableText("---")).toBe("· · ·");
  });

  it("ignores changes a reader can't see, like a link's target", () => {
    const d = diffMarkdown(
      "Read [the guide](https://old.example).",
      "Read [the guide](https://new.example).",
      { readable: true },
    );
    expect(d.blocksChanged).toBe(0);
  });

  it("keeps each block's style from its source", () => {
    const d = diffMarkdown("## Old title", "## New title", { readable: true });
    expect(d.blocks[0]).toMatchObject({ kind: "changed", style: "heading" });
  });
});
