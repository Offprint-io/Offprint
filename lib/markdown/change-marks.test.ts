import { describe, expect, it } from "vitest";
import { changeMarks } from "@/lib/diff";
import { renderMarkdownForTest } from "./render";

const render = async (before: string, after: string) =>
  (await renderMarkdownForTest(after, [], changeMarks(before, after))).html;

describe("inline change marks in the rendered document", () => {
  it("strikes the removed word where it was cut and highlights its replacement", async () => {
    const html = await render(
      "The bar serves until 10:30 most nights.",
      "The bar serves till 10:30 most nights.",
    );
    expect(html).toContain('class="chg-block chg-changed"');
    expect(html).toContain(
      'serves <del class="chg-del">until</del><ins class="chg-ins">till</ins> 10:30',
    );
  });

  it("highlights added words without labels or margin notes", async () => {
    const html = await render(
      "Six days, two of you, and the Cliff Walk.",
      "Six days, two of you, the Cliff Walk, and a beach ride.",
    );
    expect(html).toMatch(/<ins class="chg-ins">[^<]*beach ride/);
    expect(html).toContain('<del class="chg-del">and</del>');
    expect(html).not.toContain("chg-note");
  });

  it("marks a reworded list item and leaves its neighbours alone", async () => {
    const html = await render(
      "- Seafood Festival\n- WaterFire Providence, Sat 17\n- Fort Adams",
      "- Seafood Festival\n- WaterFire Providence, Sat 17 and Sun 18\n- Fort Adams",
    );
    expect(html.match(/chg-block/g)).toHaveLength(1);
    expect(html).toMatch(/<li class="chg-block chg-changed">/);
    expect(html).toMatch(/<ins class="chg-ins">[^<]*Sun 18/);
  });

  it("marks a new section as added and highlights all of it", async () => {
    const html = await render(
      "## One\n\nFirst.",
      "## One\n\nFirst.\n\n## Two\n\nSecond.",
    );
    expect(html.match(/chg-added/g)).toHaveLength(2);
    // New throughout: the whole passage carries the new-words highlight.
    expect(html).toContain('<ins class="chg-ins">Second.</ins>');
    expect(html).not.toContain("chg-del");
  });

  it("keeps a removed passage struck through where it stood", async () => {
    const html = await render(
      "Intro.\n\nThis paragraph goes away.\n\nOutro.",
      "Intro.\n\nOutro.",
    );
    expect(html).toMatch(
      /<p>Intro.<\/p>\s*<p class="chg-removed"><del class="chg-del">This paragraph goes away.<\/del><\/p>\s*<p>Outro.<\/p>/,
    );
  });

  it("strikes a swapped passage right before its replacement", async () => {
    const html = await render(
      "- Seafood Festival\n- WaterFire Providence, full lighting",
      "- Seafood Festival\n- Beach horseback ride, two hours",
    );
    expect(html).toMatch(
      /<li class="chg-removed"><del class="chg-del">WaterFire Providence, full lighting<\/del><\/li>\s*<li class="chg-block chg-added"><ins class="chg-ins">Beach horseback ride/,
    );
  });

  it("ignores a change only to a link's target", async () => {
    const html = await render(
      "Read [the guide](https://old.example).",
      "Read [the guide](https://new.example).",
    );
    expect(html).not.toContain("chg-");
  });

  it("keeps Markdown fragments and lone punctuation out of struck text", async () => {
    const html = await render(
      "**Skoal Room** at the [Hotel Viking](https://hv.example) — open late.",
      "**Skoal Room** to 11pm midweek.",
    );
    expect(html).not.toMatch(/chg-del">[^<]*[*[\]()]/);
    expect(html).not.toContain('chg-del">—<');
    expect(html).toContain("Hotel Viking");
  });

  it("marks a changed code block without touching its contents", async () => {
    const html = await render(
      "```ts\nconst a = 1;\n```",
      "```ts\nconst a = 2;\n```",
    );
    expect(html).toMatch(
      /<div class="chg-block chg-changed"><pre class="shiki/,
    );
    expect(html).not.toContain("chg-ins");
  });
});
