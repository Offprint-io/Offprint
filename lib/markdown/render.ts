import { createHash } from "node:crypto";
import rehypeShiki from "@shikijs/rehype";
import type { Element, Root } from "hast";
import { toString as hastToString } from "hast-util-to-string";
import { unstable_cache } from "next/cache";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeSanitize from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { ChangeMarks } from "@/lib/diff";
import { rehypeChangeMarks } from "./change-marks";
import { type CommentHighlight, rehypeCommentMarks } from "./comment-marks";
import { sanitizeSchema } from "./sanitize-schema";

export type TocEntry = { id: string; text: string; depth: number };

export type RenderedDocument = { html: string; toc: TocEntry[] };

// External links get rel="nofollow ugc noopener noreferrer" target="_blank"
// (SPEC §8). Runs after sanitize, so these trusted attributes survive.
function rehypeExternalLinks() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "a") return;
      const href = node.properties?.href;
      if (typeof href === "string" && /^https?:\/\//i.test(href)) {
        node.properties.rel = ["nofollow", "ugc", "noopener", "noreferrer"];
        node.properties.target = "_blank";
      }
    });
  };
}

function collectToc(toc: TocEntry[]) {
  return () => (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (!/^h[1-3]$/.test(node.tagName)) return;
      const id = node.properties?.id;
      if (typeof id === "string") {
        toc.push({
          id,
          text: hastToString(node),
          depth: Number(node.tagName[1]),
        });
      }
    });
  };
}

// Pipeline order deviates from SPEC §8 deliberately: sanitize runs FIRST on
// the untrusted tree, and slug/autolink/shiki run after it — they only
// inject trusted nodes (ids, anchors, highlight spans), and sanitizing last
// would strip Shiki's styling and the heading anchors.
async function renderMarkdownUncached(
  markdown: string,
  highlights: CommentHighlight[] = [],
  changes: ChangeMarks | null = null,
): Promise<RenderedDocument> {
  const toc: TocEntry[] = [];
  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeSlug)
    .use(collectToc(toc))
    .use(rehypeAutolinkHeadings, { behavior: "wrap" })
    .use(rehypeExternalLinks)
    // After autolink (so link ancestry is knowable — no nested <a>), before
    // Shiki (which discards source positions inside code blocks).
    .use(rehypeCommentMarks, highlights)
    // Same constraints as comment marks: source positions, before Shiki.
    .use(rehypeChangeMarks, changes)
    .use(rehypeShiki, {
      themes: { light: "github-light", dark: "github-dark" },
      // Without these the first render in each instance eagerly loads every
      // bundled grammar (~2s locally, worse on a cold function). Grammars load
      // on demand instead; unknown languages still fall back to text.
      langs: [],
      lazy: true,
      defaultLanguage: "text",
      fallbackLanguage: "text",
    })
    .use(rehypeStringify)
    .process(markdown);
  return { html: String(file), toc };
}

// Render-on-read (SPEC §8): cached per document+revision, tagged so writes
// can revalidateTag(`doc:${documentId}`); a sanitizer fix applies
// retroactively to every document because the source of truth is Markdown.
export function renderDocument(
  documentId: string,
  revision: number,
  markdown: string,
  highlights: CommentHighlight[] = [],
): Promise<RenderedDocument> {
  // Comment highlights vary independently of the revision, so their state is
  // part of the cache key; the no-comments render keeps the stable key.
  const fingerprint =
    highlights.length === 0
      ? "plain"
      : createHash("sha256")
          .update(JSON.stringify(highlights))
          .digest("hex")
          .slice(0, 16);
  return unstable_cache(
    () => renderMarkdownUncached(markdown, highlights),
    ["doc-html", documentId, String(revision), fingerprint],
    { tags: [`doc:${documentId}`] },
  )();
}

const CHANGE_MARKS_VERSION = "7";

// "Show changes": the newer revision rendered with change marks against an
// earlier one. Both revisions are immutable, so the pair is the cache key.
export function renderDocumentChanges(
  documentId: string,
  revision: number,
  fromRevision: number,
  markdown: string,
  changes: ChangeMarks,
): Promise<RenderedDocument> {
  return unstable_cache(
    () => renderMarkdownUncached(markdown, [], changes),
    // The version names how marks are drawn: bump it when change-marks.ts
    // or changeMarks() changes, so cached renders from older code retire.
    [
      "doc-changes",
      CHANGE_MARKS_VERSION,
      documentId,
      String(revision),
      String(fromRevision),
    ],
    { tags: [`doc:${documentId}`] },
  )();
}

export { renderMarkdownUncached as renderMarkdownForTest };
