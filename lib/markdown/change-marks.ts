import type { Element, ElementContent, Root, RootContent, Text } from "hast";
import type { ChangeMarks } from "@/lib/diff";

// "Show changes" on the document page (lib/diff.ts changeMarks), as inline
// track changes: new words highlighted in the ink of whoever made the
// revision, removed words struck through right where they were cut, whole
// removed passages struck where they stood, and a rule in the margin beside
// each changed passage (solid for new, dashed for edited).
//
// Like comment highlights (comment-marks.ts), everything is matched by
// Markdown SOURCE OFFSETS, which the hast tree still carries. Runs after
// sanitize (these are trusted nodes) and before Shiki (which drops source
// positions inside code blocks).

// The elements a Markdown block becomes; the outermost one whose source lies
// inside a changed block's range gets the margin rule.
const BLOCK_TAGS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "blockquote",
  "tr",
  "hr",
]);

type Range = { start: number; end: number };

const offsets = (node: { position?: Element["position"] }) => {
  const s = node.position?.start.offset;
  const e = node.position?.end.offset;
  return s === undefined || e === undefined ? null : { s, e };
};

const insNode = (value: string): Element => ({
  type: "element",
  tagName: "ins",
  properties: { className: ["chg-ins"] },
  children: [{ type: "text", value }],
});

const delNode = (value: string): Element => ({
  type: "element",
  tagName: "del",
  properties: { className: ["chg-del"] },
  children: [{ type: "text", value }],
});

// Split one text node at the inserted ranges and the deletion points:
// inserted text is wrapped in <ins>, and each deletion lands as a <del> at
// its offset. Offsets map proportionally when rendered and source lengths
// differ, as for comment highlights.
function markText(
  node: Text,
  inserts: Range[],
  deletions: ChangeMarks["deletions"],
  placed: Set<number>,
): ElementContent[] | null {
  const o = offsets(node);
  if (!o || node.value.length === 0 || o.e <= o.s) return null;
  const scale = node.value.length / (o.e - o.s);
  const at = (offset: number) =>
    Math.max(
      0,
      Math.min(node.value.length, Math.round((offset - o.s) * scale)),
    );

  const covers: Array<{ cs: number; ce: number }> = [];
  for (const r of inserts) {
    const os = Math.max(r.start, o.s);
    const oe = Math.min(r.end, o.e);
    if (oe > os && at(oe) > at(os)) covers.push({ cs: at(os), ce: at(oe) });
  }
  // A deletion belongs to the first text node that reaches its offset.
  const cuts: Array<{ c: number; text: string; index: number }> = [];
  deletions.forEach((d, index) => {
    if (!placed.has(index) && d.at >= o.s && d.at <= o.e) {
      cuts.push({ c: at(d.at), text: d.text, index });
    }
  });
  if (covers.length === 0 && cuts.length === 0) return null;
  for (const cut of cuts) placed.add(cut.index);

  const points = [
    ...new Set([
      0,
      node.value.length,
      ...covers.flatMap((c) => [c.cs, c.ce]),
      ...cuts.map((c) => c.c),
    ]),
  ].sort((a, b) => a - b);
  const out: ElementContent[] = [];
  const pushText = (value: string) => {
    const prev = out[out.length - 1];
    if (prev?.type === "text") prev.value += value;
    else out.push({ type: "text", value });
  };
  for (let i = 0; i < points.length; i++) {
    for (const cut of cuts) {
      if (cut.c === points[i]) out.push(delNode(cut.text));
    }
    if (i + 1 >= points.length) break;
    const value = node.value.slice(points[i], points[i + 1]);
    const covered = covers.some(
      (c) => c.cs <= points[i] && points[i + 1] <= c.ce,
    );
    // Spaces inside a line are highlighted too, so a highlight runs
    // unbroken across bold and link boundaries; line breaks between blocks
    // are not (an <ins> there would sit outside any paragraph).
    if (covered && value !== "" && !value.includes("\n")) {
      out.push(insNode(value));
    } else pushText(value);
  }
  return out;
}

function addClass(el: Element, ...names: string[]) {
  const current = el.properties.className;
  const list = Array.isArray(current) ? current.map(String) : [];
  el.properties.className = [...list, ...names];
}

function removedNode(tag: "p" | "li", text: string): Element {
  return {
    type: "element",
    tagName: tag,
    properties: { className: ["chg-removed"] },
    children: [delNode(text)],
  };
}

export function rehypeChangeMarks(marks: ChangeMarks | null) {
  return (tree: Root) => {
    if (!marks) return;

    // 1. Highlighted and struck words, in text outside code blocks.
    const placed = new Set<number>();
    const walkText = (node: Root | Element, insidePre: boolean) => {
      const children = node.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type === "element") {
          walkText(child, insidePre || child.tagName === "pre");
        } else if (child.type === "text" && !insidePre) {
          const replacement = markText(
            child,
            marks.inserts,
            marks.deletions,
            placed,
          );
          if (replacement) {
            children.splice(i, 1, ...replacement);
            i += replacement.length - 1;
          }
        }
      }
    };
    if (marks.inserts.length || marks.deletions.length) walkText(tree, false);

    // 2. Margin rules: the outermost block element inside each changed range.
    const marked = new Set<Element>();
    const markBlocks = (node: Root | Element) => {
      const children = node.children as RootContent[];
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type !== "element") continue;
        const o = offsets(child);
        if (o && BLOCK_TAGS.has(child.tagName)) {
          const block = marks.blocks.find(
            (b) => o.s >= b.start && o.e <= b.end + 1,
          );
          if (block && !marked.has(child)) {
            marked.add(child);
            const classes = [
              "chg-block",
              block.kind === "added" ? "chg-added" : "chg-changed",
            ];
            if (child.tagName === "pre") {
              // Shiki replaces <pre> wholesale, so a code block is marked by
              // a wrapper it leaves alone.
              children[i] = {
                type: "element",
                tagName: "div",
                properties: { className: classes },
                children: [child],
              };
            } else {
              addClass(child, ...classes);
            }
            continue;
          }
        }
        markBlocks(child);
      }
    };
    if (marks.blocks.length) markBlocks(tree);

    // 3. Removed passages, struck where they stood: before the block that
    // now follows them, in a container that can hold them (an <li> inside
    // lists).
    const placeRemoved = (
      node: Root | Element,
      before: number,
      text: string,
    ): boolean => {
      const children = node.children as RootContent[];
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type !== "element") continue;
        const o = offsets(child);
        // A wrapped code block carries its position on the <pre> inside.
        const first = child.children[0];
        const target =
          child.tagName === "div" && first?.type === "element"
            ? offsets(first)
            : o;
        if (
          (BLOCK_TAGS.has(child.tagName) || child.tagName === "div") &&
          target &&
          target.s >= before
        ) {
          if (child.tagName === "tr") return false;
          const holder =
            node.type === "element" && /^(ul|ol)$/.test(node.tagName)
              ? "li"
              : "p";
          children.splice(i, 0, removedNode(holder, text));
          return true;
        }
        if (
          o &&
          o.s <= before &&
          o.e > before &&
          placeRemoved(child, before, text)
        ) {
          return true;
        }
      }
      return false;
    };
    for (const r of marks.removed) {
      const placedRemoved =
        r.before !== null && placeRemoved(tree, r.before, r.text);
      if (!placedRemoved) tree.children.push(removedNode("p", r.text));
    }
  };
}
