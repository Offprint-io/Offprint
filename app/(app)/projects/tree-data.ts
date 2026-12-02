// A project's tree in the shape the browsers render. Shared by the project
// page and the dashboard's lazy loader so the two can't drift.

import { relativeTime } from "@/app/components/format";
import type { DirectoryNode, ProjectTree } from "@/lib/projects";
import type { BrowserDir, BrowserDoc } from "./[id]/browser";

function collectNodes(nodes: DirectoryNode[]): DirectoryNode[] {
  return nodes.flatMap((n) => [n, ...collectNodes(n.children)]);
}

export function browserTree(tree: ProjectTree): {
  dirs: BrowserDir[];
  docs: BrowserDoc[];
} {
  const allNodes = collectNodes(tree.rootDirectories);
  return {
    dirs: allNodes.map((n) => ({
      id: n.directory.id,
      name: n.directory.name,
      parentId: n.directory.parentId,
      depth: n.directory.depth,
    })),
    docs: [...tree.rootDocuments, ...allNodes.flatMap((n) => n.documents)].map(
      (d) => ({
        id: d.id,
        title: d.title,
        url: `/@${tree.ownerHandle}/${d.slug}`,
        directoryId: d.directoryId,
        meta: `rev ${d.headRevision} · ${d.visibility}`,
        updatedAt: d.updatedAt.getTime(),
        // Rendered on the server so "3h ago" is measured against the clock
        // that wrote the timestamp.
        updatedLabel: relativeTime(d.updatedAt),
      }),
    ),
  };
}
