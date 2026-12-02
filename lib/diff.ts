import { diffArrays, diffWordsWithSpace } from "diff";

// Revision diffs: what changed between two revisions of a document, for the
// history's "Changes" page and the diff_document MCP tool.
//
// Markdown is compared block by block (paragraphs, headings, list items,
// table rows, and whole fenced code blocks), so a reviewer sees which
// passages changed rather than a raw line diff. A removed block and an added
// block that are mostly the same text are paired up as one "changed" block
// and diffed word by word.

export type WordPart = { text: string; added?: true; removed?: true };

// How a block reads, so the readable view can set it like the document does.
export type BlockStyle = "heading" | "list" | "code" | "text";

export type DiffBlock = { style: BlockStyle } & (
  | { kind: "same"; text: string }
  | { kind: "added"; text: string }
  | { kind: "removed"; text: string }
  | { kind: "changed"; before: string; after: string; parts: WordPart[] }
);

export type DocumentDiff = {
  blocks: DiffBlock[];
  wordsAdded: number;
  wordsRemoved: number;
  blocksChanged: number;
};

// Split Markdown into comparable blocks. Blank lines separate blocks; each
// list item and table row is its own block (so one changed bullet doesn't
// mark the whole list); a fenced code block stays whole, blank lines and all.
export function splitBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (current.length) blocks.push(current.join("\n").trimEnd());
    current = [];
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      current.push(line);
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = null;
        flush();
      }
      continue;
    }
    if (fenceMatch) {
      flush();
      fence = fenceMatch[1];
      current.push(line);
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    // A new list item, table row, or heading starts its own block.
    if (/^\s*([-*+]|\d+[.)])\s|^\s*\||^#{1,6}\s/.test(line)) flush();
    current.push(line);
  }
  flush();
  return blocks.filter((b) => b.trim() !== "");
}

export function blockStyle(block: string): BlockStyle {
  if (/^\s*(`{3,}|~{3,})/.test(block)) return "code";
  if (/^#{1,6}\s/.test(block)) return "heading";
  if (/^\s*([-*+]|\d+[.)])\s/.test(block)) return "list";
  return "text";
}

// The words a reader sees, without Markdown's punctuation: emphasis markers
// and link targets dropped, list markers as bullets, heading hashes removed.
// Code blocks stay exactly as written. Used for the human-facing diff page;
// the diff_document tool compares raw Markdown, which agents need.
export function readableText(block: string): string {
  const style = blockStyle(block);
  if (style === "code") return block;
  // A thematic break reads as a divider, not as three hyphens.
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(block)) return "· · ·";
  return block
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(\s*)[-*+]\s+/gm, "$1• ")
    .replace(/^\s*\|/gm, "")
    .replace(/\|\s*$/gm, "")
    .replace(/\s*\|\s*/g, " · ");
}

function words(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

// Share of words the two blocks have in common, 0..1.
function similarity(a: string, b: string): number {
  const parts = diffWordsWithSpace(a, b);
  let common = 0;
  for (const p of parts) if (!p.added && !p.removed) common += words(p.value);
  return common / Math.max(words(a), words(b), 1);
}

export function diffMarkdown(
  before: string,
  after: string,
  opts: { readable?: boolean } = {},
): DocumentDiff {
  const out: DiffBlock[] = [];
  let wordsAdded = 0;
  let wordsRemoved = 0;
  // In readable mode each block is compared as the text a reader sees, but
  // keeps the style of its Markdown source.
  const styles = new Map<string, BlockStyle>();
  const prepare = (md: string) =>
    splitBlocks(md).map((raw) => {
      const text = opts.readable ? readableText(raw) : raw;
      if (!styles.has(text)) styles.set(text, blockStyle(raw));
      return text;
    });
  const styleOf = (text: string): BlockStyle => styles.get(text) ?? "text";
  const changes = diffArrays(prepare(before), prepare(after));

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (!change.added && !change.removed) {
      for (const text of change.value) {
        out.push({ kind: "same", text, style: styleOf(text) });
      }
      continue;
    }
    // jsdiff emits a removal and the addition that replaced it as adjacent
    // runs; pair them up so a reworded paragraph reads as one change.
    const removed = change.removed ? change.value : [];
    const nextIsAdd = change.removed && changes[i + 1]?.added;
    const added = change.added
      ? change.value
      : nextIsAdd
        ? changes[i + 1].value
        : [];
    if (nextIsAdd) i++;

    const pairs = Math.min(removed.length, added.length);
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const was = k < removed.length ? removed[k] : undefined;
      const now = k < added.length ? added[k] : undefined;
      if (
        k < pairs &&
        was !== undefined &&
        now !== undefined &&
        similarity(was, now) >= 0.4
      ) {
        const parts: WordPart[] = diffWordsWithSpace(was, now).map((p) => ({
          text: p.value,
          ...(p.added ? { added: true as const } : {}),
          ...(p.removed ? { removed: true as const } : {}),
        }));
        for (const p of parts) {
          if (p.added) wordsAdded += words(p.text);
          if (p.removed) wordsRemoved += words(p.text);
        }
        out.push({
          kind: "changed",
          before: was,
          after: now,
          parts,
          style: styleOf(now),
        });
        continue;
      }
      if (was !== undefined) {
        wordsRemoved += words(was);
        out.push({ kind: "removed", text: was, style: styleOf(was) });
      }
      if (now !== undefined) {
        wordsAdded += words(now);
        out.push({ kind: "added", text: now, style: styleOf(now) });
      }
    }
  }

  return {
    blocks: out,
    wordsAdded,
    wordsRemoved,
    blocksChanged: out.filter((b) => b.kind !== "same").length,
  };
}

// ---------------------------------------------------------------------------
// Change marks: what the document page highlights when "Show changes" is on.
// Everything is in SOURCE OFFSETS of the newer revision's Markdown, the same
// space comment anchors use, so the renderer can mark exactly the text that
// came from a changed range (lib/markdown/change-marks.ts). Changes to
// Markdown syntax alone (a link's URL, emphasis markers) cover no visible
// text and so mark nothing.
// ---------------------------------------------------------------------------

export type SourceBlock = { raw: string; start: number; end: number };

// splitBlocks, keeping where each block sits in the source.
export function splitBlocksWithOffsets(markdown: string): SourceBlock[] {
  const blocks: SourceBlock[] = [];
  let start = -1;
  let end = -1;
  let fence: string | null = null;
  const flush = () => {
    if (start >= 0) {
      const raw = markdown.slice(start, end).trimEnd();
      if (raw.trim() !== "") {
        blocks.push({ raw, start, end: start + raw.length });
      }
    }
    start = -1;
  };
  let offset = 0;
  for (const rawLine of markdown.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    const lineStart = offset;
    const lineEnd = offset + rawLine.length;
    offset = lineEnd + 1;
    const take = () => {
      if (start < 0) start = lineStart;
      end = lineEnd;
    };
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      take();
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = null;
        flush();
      }
      continue;
    }
    if (fenceMatch) {
      flush();
      fence = fenceMatch[1];
      take();
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s|^\s*\||^#{1,6}\s/.test(line)) flush();
    take();
  }
  flush();
  return blocks;
}

export type ChangeMarks = {
  // Added words: highlight the visible text from these ranges.
  inserts: Array<{ start: number; end: number }>;
  // Removed words, struck through inline at the point they were cut (a
  // source offset in the newer revision).
  deletions: Array<{ at: number; text: string }>;
  // Blocks that changed or are new: a rule in the margin (solid for new,
  // dashed for edited).
  blocks: Array<{ start: number; end: number; kind: "changed" | "added" }>;
  // Whole passages that are gone: struck through where they stood, before
  // the block that now follows them (`before`, a source offset), or at the
  // end when null. A passage swapped for an unrelated one is struck right
  // before its replacement.
  removed: Array<{ before: number | null; text: string }>;
  wordsAdded: number;
  wordsRemoved: number;
  blocksChanged: number;
};

// A removed word run, as a reader would have seen it. Word diffs can split
// Markdown mid-syntax ("** at the [Hotel"), so stray markers and URLs are
// dropped, and a run with no letters or digits left (a lone "—") is skipped.
function cutText(fragment: string): string {
  const text = readableText(fragment)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`[\]()#>|]/g, "")
    .replace(/^\s*• /, "")
    .replace(/\s+/g, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

// A whole removed passage, struck where it stood; list bullets are dropped
// because the passage is shown in the flow, not as a list item.
const passageText = (key: string) => key.replace(/^\s*• /, "");

export function changeMarks(before: string, after: string): ChangeMarks {
  const marks: ChangeMarks = {
    inserts: [],
    deletions: [],
    blocks: [],
    removed: [],
    wordsAdded: 0,
    wordsRemoved: 0,
    blocksChanged: 0,
  };
  // Blocks match on the text a reader sees, so a block whose only change is
  // a link target or an emphasis marker counts as unchanged.
  const keyed = (md: string) =>
    splitBlocksWithOffsets(md).map((b) => ({ ...b, key: readableText(b.raw) }));
  const afterBlocks = keyed(after);
  const changes = diffArrays(keyed(before), afterBlocks, {
    comparator: (a, b) => a.key === b.key,
  });

  // Where the next block of the newer revision starts, for placing removed
  // passages.
  let afterIndex = 0;
  const nextAfterStart = () => afterBlocks[afterIndex]?.start ?? null;

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (!change.added && !change.removed) {
      afterIndex += change.value.length;
      continue;
    }
    const removed = change.removed ? change.value : [];
    const nextIsAdd = change.removed && changes[i + 1]?.added;
    const added = change.added
      ? change.value
      : nextIsAdd
        ? changes[i + 1].value
        : [];
    if (nextIsAdd) i++;

    const pairs = Math.min(removed.length, added.length);
    const gonePassages: string[] = [];
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const was = removed[k];
      const now = added[k];
      if (k < pairs && similarity(was.key, now.key) >= 0.4) {
        // Reworded: highlight what's new, strike what went, in place.
        let pos = 0;
        for (const p of diffWordsWithSpace(was.raw, now.raw)) {
          if (p.removed) {
            const text = cutText(p.value);
            if (text) {
              marks.deletions.push({ at: now.start + pos, text });
              marks.wordsRemoved += words(text);
            }
            continue;
          }
          if (p.added && p.value.trim()) {
            marks.inserts.push({
              start: now.start + pos,
              end: now.start + pos + p.value.length,
            });
            marks.wordsAdded += words(readableText(p.value));
          }
          pos += p.value.length;
        }
        marks.blocks.push({ start: now.start, end: now.end, kind: "changed" });
        continue;
      }
      if (was && now) {
        // Swapped for something unrelated: the old passage struck, right
        // before the new one.
        marks.wordsRemoved += words(was.key);
        marks.wordsAdded += words(now.key);
        marks.removed.push({ before: now.start, text: passageText(was.key) });
        marks.blocks.push({ start: now.start, end: now.end, kind: "added" });
        marks.inserts.push({ start: now.start, end: now.end });
        continue;
      }
      if (was) {
        marks.wordsRemoved += words(was.key);
        gonePassages.push(passageText(was.key));
      }
      if (now) {
        // A new passage is new words throughout.
        marks.wordsAdded += words(now.key);
        marks.blocks.push({ start: now.start, end: now.end, kind: "added" });
        marks.inserts.push({ start: now.start, end: now.end });
      }
    }
    afterIndex += added.length;
    for (const text of gonePassages) {
      marks.removed.push({ before: nextAfterStart(), text });
    }
  }
  marks.blocksChanged = marks.blocks.length + marks.removed.length;
  return marks;
}
