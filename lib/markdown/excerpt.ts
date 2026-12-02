import type { Nodes, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

// The plain-text lede for link previews (og:description): the document's
// opening prose, skipping headings, code, tables, and raw HTML, cut at a word
// boundary. Images contribute nothing; links contribute their text.
const PROSE = new Set(["paragraph", "blockquote", "list"]);

function text(node: Nodes): string {
  if (node.type === "image" || node.type === "html") return "";
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) {
    return (node.children as Nodes[]).map(text).join(" ");
  }
  return "";
}

export function markdownExcerpt(markdown: string, max = 200): string | null {
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .parse(markdown) as Root;
  let out = "";
  for (const node of tree.children) {
    if (!PROSE.has(node.type)) continue;
    const chunk = text(node).replace(/\s+/g, " ").trim();
    if (!chunk) continue;
    out = out ? `${out} ${chunk}` : chunk;
    if (out.length >= max) break;
  }
  // Inline nodes join with spaces; close the gaps that leaves before
  // punctuation ("**bold** ." → "bold.").
  out = out.replace(/\s+([.,;:!?)])/g, "$1");
  if (!out) return null;
  if (out.length <= max) return out;
  const cut = out.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}
