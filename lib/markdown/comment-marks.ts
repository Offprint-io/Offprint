import type { Element, ElementContent, Root, Text } from "hast";

// Inline comment highlights (SPEC §9 UI): anchors live in MARKDOWN SOURCE
// space; text nodes in the hast tree still carry their source offsets, so
// each anchored range is wrapped in <mark class="cmt"><label for="chk-{id}">
// segments and a hidden card slot (<div data-comment-slot="{id}">) is
// inserted after the block where the highlight ends. The page splits the
// rendered HTML on the slots and interleaves a hidden checkbox plus the
// React-rendered thread card; the label toggles the checkbox and the card
// shows via :checked — no navigation, no scroll jump, no JavaScript.

export type CommentHighlight = {
  id: string;
  start: number; // source offset, inclusive
  end: number; // source offset, exclusive
  status: "anchored" | "drifted";
};

export const SLOT_PATTERN = /<div data-comment-slot="([^"]+)"><\/div>/;

function slotNode(id: string): Element {
  return {
    type: "element",
    tagName: "div",
    properties: { dataCommentSlot: id },
    children: [],
  };
}

function markNode(
  highlight: CommentHighlight,
  value: string,
  insideLink: boolean,
): Element {
  const text: Text = { type: "text", value };
  // The label toggles the card's hidden checkbox — a toggle, not a fragment
  // navigation, so opening a comment never scrolls the page. Interactive
  // content inside an existing <a> is invalid HTML, so there the mark
  // highlights without its own toggle.
  const children: ElementContent[] = insideLink
    ? [text]
    : [
        {
          type: "element",
          tagName: "label",
          properties: { htmlFor: [`chk-${highlight.id}`] },
          children: [text],
        },
      ];
  return {
    type: "element",
    tagName: "mark",
    properties: {
      className: ["cmt", `cmt-${highlight.status}`],
      // CSS anchor for the thread card: the card pins itself under the last
      // mark segment of its highlight (spec: last element wins the name).
      style: `anchor-name: --cmt-${highlight.id}`,
    },
    children,
  };
}

// Split one text node into plain/marked segments. Content length can differ
// from source length (inline-code backticks, escapes); indices are mapped
// proportionally — exact when lengths agree, off by a character or two in the
// rare mismatch, never structurally wrong.
function wrapText(
  node: Text,
  highlights: CommentHighlight[],
  insideLink: boolean,
): ElementContent[] | null {
  const pos = node.position;
  if (
    !pos ||
    pos.start.offset === undefined ||
    pos.end.offset === undefined ||
    node.value.length === 0
  ) {
    return null;
  }
  const ps = pos.start.offset;
  const pe = pos.end.offset;
  const sourceLen = pe - ps;
  if (sourceLen <= 0) return null;
  const scale = node.value.length / sourceLen;

  const covers: Array<{ cs: number; ce: number; h: CommentHighlight }> = [];
  for (const h of highlights) {
    const os = Math.max(h.start, ps);
    const oe = Math.min(h.end, pe);
    if (oe <= os) continue;
    const cs = Math.max(
      0,
      Math.min(node.value.length, Math.round((os - ps) * scale)),
    );
    const ce = Math.max(
      0,
      Math.min(node.value.length, Math.round((oe - ps) * scale)),
    );
    if (ce > cs) covers.push({ cs, ce, h });
  }
  if (covers.length === 0) return null;

  const points = [
    ...new Set([0, node.value.length, ...covers.flatMap((c) => [c.cs, c.ce])]),
  ].sort((a, b) => a - b);
  const out: ElementContent[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [s, e] = [points[i], points[i + 1]];
    const value = node.value.slice(s, e);
    const cover = covers.find((c) => c.cs <= s && e <= c.ce);
    if (!cover) {
      const prev = out[out.length - 1];
      if (prev?.type === "text") prev.value += value;
      else out.push({ type: "text", value });
    } else {
      out.push(markNode(cover.h, value, insideLink));
    }
  }
  return out;
}

export function rehypeCommentMarks(highlights: CommentHighlight[]) {
  return (tree: Root) => {
    if (highlights.length === 0) return;

    const walk = (
      node: Root | Element,
      insidePre: boolean,
      insideLink: boolean,
    ) => {
      const children = node.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type === "element") {
          walk(
            child,
            insidePre || child.tagName === "pre",
            insideLink || child.tagName === "a",
          );
        } else if (child.type === "text" && !insidePre) {
          const replacement = wrapText(child, highlights, insideLink);
          if (replacement) {
            children.splice(i, 1, ...replacement);
            i += replacement.length - 1;
          }
        }
      }
    };
    walk(tree, false, false);

    // Card slots: after the last top-level block a highlight touches, in
    // highlight order. Fallback for a highlight whose block lost its position
    // data: the end of the document — the card must always be reachable.
    const slotAt = new Map<number, string[]>();
    for (const h of highlights) {
      let index = tree.children.length - 1;
      for (let i = tree.children.length - 1; i >= 0; i--) {
        const child = tree.children[i];
        if (child.type !== "element" || child.properties?.dataCommentSlot)
          continue;
        const cp = child.position;
        if (cp?.start.offset === undefined || cp.end.offset === undefined)
          continue;
        if (cp.start.offset < h.end && cp.end.offset > h.start) {
          index = i;
          break;
        }
      }
      const ids = slotAt.get(index) ?? [];
      ids.push(h.id);
      slotAt.set(index, ids);
    }
    for (const index of [...slotAt.keys()].sort((a, b) => b - a)) {
      const ids = slotAt.get(index) ?? [];
      tree.children.splice(index + 1, 0, ...ids.map(slotNode));
    }
  };
}

// Split the final HTML on slot placeholders so React can interleave the
// thread cards between raw chunks.
export function splitBySlots(
  html: string,
): Array<{ html: string; slotId: string | null }> {
  const parts: Array<{ html: string; slotId: string | null }> = [];
  let rest = html;
  for (;;) {
    const m = SLOT_PATTERN.exec(rest);
    if (!m || m.index === undefined) break;
    parts.push({ html: rest.slice(0, m.index), slotId: m[1] });
    rest = rest.slice(m.index + m[0].length);
  }
  parts.push({ html: rest, slotId: null });
  return parts;
}
