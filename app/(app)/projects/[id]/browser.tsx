"use client";

// The project file browser: one flat ledger that expands in place and moves
// things by drag-and-drop. Client-side by necessity (expansion state, drag
// events); every mutation still lands in the same server actions, and the
// slips remain the keyboard path for all of it.

import { useRouter } from "next/navigation";
import { type DragEvent, useMemo, useState, useTransition } from "react";
import {
  ChevronIcon,
  CogIcon,
  DocIcon,
  FolderIcon,
  TrashIcon,
} from "@/app/components/app-icons";
import { CrossMark } from "@/app/components/proof-marks";
import {
  compareDirs,
  compareDocs,
  nextSort,
  type Sort,
  type SortBy,
  sortParam,
} from "@/lib/listing-sort";
import { dropMoveDirectoryAction, dropMoveDocumentAction } from "../actions";

export type BrowserDir = {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
};

export type BrowserDoc = {
  id: string;
  title: string;
  url: string;
  directoryId: string | null;
  meta: string;
  // The head revision's timestamp, as epoch ms for sorting plus the label the
  // server already rendered. Formatting here instead would read the browser's
  // clock and disagree with the server's on first paint.
  updatedAt: number;
  updatedLabel: string;
};

// projectId rides along on documents so a drop in another tree (the sidebar)
// can skip same-project drops and refresh the source listing.
type Payload = { kind: "doc" | "dir"; id: string; projectId?: string };

// containerId: the directory this row is rendered inside (null = the
// current location's root level) — a drop on a non-folder row lands there.
type Row =
  | { kind: "dir"; dir: BrowserDir; indent: number }
  | {
      kind: "doc";
      doc: BrowserDoc;
      indent: number;
      containerId: string | null;
    };

export function ProjectBrowser({
  projectId,
  projectName,
  canWrite,
  canManage,
  canDelete,
  currentDirId,
  dirs,
  docs,
  initialSort,
}: {
  projectId: string;
  projectName: string;
  canWrite: boolean;
  // Page settings (visibility, sharing, address) are the 'manage' capability.
  canManage: boolean;
  // Deleting a page is owner-only (the authz 'delete' capability).
  canDelete: boolean;
  currentDirId: string | null;
  dirs: BrowserDir[];
  docs: BrowserDoc[];
  initialSort: Sort;
}) {
  const router = useRouter();
  const [sort, setSort] = useState<Sort>(initialSort);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<Payload | null>(null);
  const [overTarget, setOverTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const byId = useMemo(() => new Map(dirs.map((d) => [d.id, d])), [dirs]);
  const childDirsOf = useMemo(() => {
    const m = new Map<string | null, BrowserDir[]>();
    for (const d of dirs) {
      const list = m.get(d.parentId) ?? [];
      list.push(d);
      m.set(d.parentId, list);
    }
    const cmp = compareDirs(sort);
    for (const list of m.values()) list.sort(cmp);
    return m;
  }, [dirs, sort]);
  const docsOf = useMemo(() => {
    const m = new Map<string | null, BrowserDoc[]>();
    for (const d of docs) {
      const list = m.get(d.directoryId) ?? [];
      list.push(d);
      m.set(d.directoryId, list);
    }
    const cmp = compareDocs(sort);
    for (const list of m.values()) list.sort(cmp);
    return m;
  }, [docs, sort]);

  const docsWithin = (dirId: string): number => {
    const own = docsOf.get(dirId)?.length ?? 0;
    return (childDirsOf.get(dirId) ?? []).reduce(
      (sum, c) => sum + docsWithin(c.id),
      own,
    );
  };

  // A folder's modified date is the newest document anywhere inside it. The
  // winning document carries the label, so nothing is formatted client-side.
  const newestWithin = (dirId: string): BrowserDoc | null =>
    [
      ...(docsOf.get(dirId) ?? []),
      ...(childDirsOf.get(dirId) ?? []).map((c) => newestWithin(c.id)),
    ].reduce<BrowserDoc | null>(
      (best, d) => (d && (!best || d.updatedAt > best.updatedAt) ? d : best),
      null,
    );

  // Everything under dirId, for client-side cycle guards.
  const descendantsOf = (dirId: string): Set<string> => {
    const out = new Set<string>();
    const walk = (id: string) => {
      for (const c of childDirsOf.get(id) ?? []) {
        out.add(c.id);
        walk(c.id);
      }
    };
    walk(dirId);
    return out;
  };

  // Root → current trail for the breadcrumb (always shown: the crumbs are
  // also the "move up and out" drop targets).
  const trail: BrowserDir[] = [];
  for (
    let d = currentDirId ? byId.get(currentDirId) : undefined;
    d;
    d = d.parentId ? byId.get(d.parentId) : undefined
  ) {
    trail.unshift(d);
  }

  const rows: Row[] = [];
  const pushLevel = (parentId: string | null, indent: number) => {
    for (const dir of childDirsOf.get(parentId) ?? []) {
      rows.push({ kind: "dir", dir, indent });
      if (expanded.has(dir.id)) pushLevel(dir.id, indent + 1);
    }
    for (const doc of docsOf.get(parentId) ?? []) {
      rows.push({ kind: "doc", doc, indent, containerId: parentId });
    }
  };
  pushLevel(currentDirId, 0);

  const toggle = (dirId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirId)) next.delete(dirId);
      else next.add(dirId);
      return next;
    });
  };

  // Every in-browser link carries the sort, so walking into a folder (a real
  // navigation — these are plain anchors) keeps the order the user chose.
  const hrefFor = (dirId: string | null, s: Sort = sort) => {
    const q = new URLSearchParams();
    if (dirId) q.set("dir", dirId);
    const param = sortParam(s);
    if (param) q.set("sort", param);
    const qs = q.toString();
    return `/projects/${projectId}${qs ? `?${qs}` : ""}`;
  };

  const toggleSort = (by: SortBy) => {
    const next = nextSort(sort, by);
    setSort(next);
    // Sorting is entirely client-side, so record the choice with the native
    // history method (which Next keeps its router in sync with) rather than
    // router.replace — that would re-run the page and re-fetch the tree for a
    // reorder we already did. replaceState, not pushState: a sort preference
    // is not a place to go Back to.
    window.history.replaceState(null, "", hrefFor(currentDirId, next));
  };

  const SortHeader = ({ by, label }: { by: SortBy; label: string }) => {
    const active = sort.by === by;
    return (
      <th
        scope="col"
        className={by === "modified" ? "text-right" : undefined}
        aria-sort={
          active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"
        }
      >
        <button
          type="button"
          onClick={() => toggleSort(by)}
          className={`group flex items-center gap-1 hover:text-ink ${by === "modified" ? "ml-auto" : ""}`}
          title={
            active
              ? `Sorted by ${label.toLowerCase()} — click to reverse`
              : `Sort by ${label.toLowerCase()}`
          }
        >
          {label}
          <ChevronIcon
            className={`h-3 w-3 transition-transform duration-100 ${
              active
                ? sort.dir === "asc"
                  ? "-rotate-90"
                  : "rotate-90"
                : "rotate-90 opacity-0 group-hover:opacity-40"
            }`}
          />
        </button>
      </th>
    );
  };

  const canDropPayloadOn = (
    payload: Payload | null,
    target: string | null,
  ): boolean => {
    if (!payload) return false;
    if (payload.kind === "dir") {
      if (target === payload.id) return false;
      if (target && descendantsOf(payload.id).has(target)) return false;
      const dir = byId.get(payload.id);
      if (dir && dir.parentId === target) return false;
    }
    if (payload.kind === "doc") {
      const doc = docs.find((d) => d.id === payload.id);
      if (doc && doc.directoryId === target) return false;
    }
    return true;
  };
  const canDropOn = (target: string | null): boolean =>
    canDropPayloadOn(dragging, target);

  const onDragStart = (e: DragEvent, payload: Payload) => {
    e.dataTransfer.setData("application/json", JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "move";
    setDragging(payload);
  };

  const onDragOverTarget = (e: DragEvent, target: string | null) => {
    if (!canDropOn(target)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setOverTarget(target ?? "root");
  };

  const onDrop = (e: DragEvent, target: string | null) => {
    e.preventDefault();
    setOverTarget(null);
    // The drop payload rides in the dataTransfer itself (readable on drop,
    // unlike dragover); component state is only the dragover-highlight hint.
    let payload = dragging;
    if (!payload) {
      try {
        payload = JSON.parse(
          e.dataTransfer.getData("application/json"),
        ) as Payload;
      } catch {
        payload = null;
      }
    }
    setDragging(null);
    if (!canDropPayloadOn(payload, target)) return;
    if (!payload) return;
    setError(null);
    startTransition(async () => {
      const result =
        payload.kind === "doc"
          ? await dropMoveDocumentAction({
              documentId: payload.id,
              projectId,
              fromProjectId: projectId,
              directoryId: target,
            })
          : await dropMoveDirectoryAction({
              directoryId: payload.id,
              newParentId: target,
              projectId,
            });
      if (result.error) setError(result.error);
      router.refresh();
    });
  };

  // Row/crumb targets stop propagation so the table-wide fallback target
  // (the current level) only catches drops on open space.
  const dropProps = (target: string | null) =>
    canWrite
      ? {
          onDragOver: (e: DragEvent) => {
            e.stopPropagation();
            onDragOverTarget(e, target);
          },
          onDragLeave: (e: DragEvent) => {
            e.stopPropagation();
            setOverTarget(null);
          },
          onDrop: (e: DragEvent) => {
            e.stopPropagation();
            onDrop(e, target);
          },
        }
      : {};

  const containerDropProps = canWrite
    ? {
        onDragOver: (e: DragEvent) => onDragOverTarget(e, currentDirId ?? null),
        onDragLeave: () => setOverTarget(null),
        onDrop: (e: DragEvent) => onDrop(e, currentDirId ?? null),
      }
    : {};

  const targetKey = (target: string | null) => target ?? "root";
  const overClass = (target: string | null) =>
    overTarget === targetKey(target) && canDropOn(target)
      ? "bg-shade outline outline-rule-strong"
      : "";

  return (
    // The bottom spacer is open droppable space below the last row, so "drop
    // at this level" always has somewhere to land even when every row is a
    // folder.
    <div
      className={`card card-flush ${isPending ? "opacity-60 transition-opacity" : ""}`}
      {...containerDropProps}
    >
      {error ? (
        <p
          className="margin-note flex items-baseline gap-2 px-5 pt-4 text-agent"
          role="alert"
        >
          <CrossMark className="h-3 w-3 shrink-0 self-center" />
          {error}
        </p>
      ) : null}

      <nav
        aria-label="Location"
        className="slug card-head justify-start gap-0 text-sm"
      >
        <span
          className={`inline-block px-1 ${overClass(null)}`}
          {...dropProps(null)}
        >
          {trail.length === 0 ? (
            <span className="text-ink normal-case tracking-normal">
              {projectName}
            </span>
          ) : (
            <a
              href={hrefFor(null)}
              className="pencil-link normal-case tracking-normal"
            >
              {projectName}
            </a>
          )}
        </span>
        {trail.map((d, i) => (
          <span key={d.id} className="normal-case tracking-normal">
            {" / "}
            <span
              className={`inline-block px-1 ${overClass(d.id)}`}
              {...dropProps(d.id)}
            >
              {i === trail.length - 1 ? (
                <span className="text-ink">{d.name}</span>
              ) : (
                <a href={hrefFor(d.id)} className="pencil-link">
                  {d.name}
                </a>
              )}
            </span>
          </span>
        ))}
      </nav>

      {rows.length > 0 ? (
        <table
          className={`ledger w-full border-collapse ${overClass(currentDirId ?? null)}`}
        >
          <thead>
            <tr>
              <SortHeader by="title" label="Name" />
              <th scope="col">Contents</th>
              <SortHeader by="modified" label="Modified" />
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              if (row.kind === "dir") {
                const { dir } = row;
                const kids =
                  (childDirsOf.get(dir.id)?.length ?? 0) +
                  (docsOf.get(dir.id)?.length ?? 0);
                const docCount = docsWithin(dir.id);
                const subDirs = childDirsOf.get(dir.id)?.length ?? 0;
                const isOpen = expanded.has(dir.id);
                const newest = newestWithin(dir.id);
                return (
                  <tr
                    key={`dir-${dir.id}`}
                    className={overClass(dir.id)}
                    draggable={canWrite}
                    onDragStart={(e) =>
                      onDragStart(e, { kind: "dir", id: dir.id })
                    }
                    onDragEnd={() => setDragging(null)}
                    {...dropProps(dir.id)}
                  >
                    <td>
                      <span
                        className="flex items-center gap-2"
                        style={{ paddingLeft: `${row.indent * 1.5}rem` }}
                      >
                        <button
                          type="button"
                          onClick={() => toggle(dir.id)}
                          className="text-faint hover:text-ink"
                          aria-expanded={isOpen}
                          aria-label={
                            isOpen
                              ? `Collapse ${dir.name}`
                              : `Expand ${dir.name}`
                          }
                          disabled={kids === 0}
                        >
                          <ChevronIcon
                            className={`h-3.5 w-3.5 transition-transform duration-100 ${
                              isOpen ? "rotate-90" : ""
                            } ${kids === 0 ? "opacity-30" : ""}`}
                          />
                        </button>
                        <a
                          href={hrefFor(dir.id)}
                          // A native link drag would swallow the row's drag.
                          draggable={false}
                          className="flex min-w-0 items-center gap-2.5 font-medium hover:underline"
                          style={{ textUnderlineOffset: "0.2em" }}
                        >
                          <FolderIcon className="h-[18px] w-[18px] shrink-0 text-agent" />
                          <span className="truncate">{dir.name}</span>
                        </a>
                      </span>
                    </td>
                    <td className="num slug">
                      <span className="normal-case tracking-normal">
                        {docCount} doc{docCount === 1 ? "" : "s"}
                        {subDirs > 0
                          ? ` · ${subDirs} dir${subDirs === 1 ? "" : "s"}`
                          : ""}
                      </span>
                    </td>
                    <td className="num slug">
                      <span
                        className="normal-case tracking-normal"
                        title={
                          newest
                            ? `Newest page inside: ${newest.title}`
                            : undefined
                        }
                      >
                        {newest ? newest.updatedLabel : "—"}
                      </span>
                    </td>
                    <td>
                      {canWrite ? (
                        <span className="slug flex items-center justify-end gap-4">
                          <button
                            type="button"
                            className="text-faint hover:text-ink"
                            popoverTarget={`slip-ren-${dir.id}`}
                            aria-label={`Settings for ${dir.name}`}
                            title="Directory settings"
                          >
                            <CogIcon className="h-4 w-4" />
                          </button>
                          {/* Always present so the action is discoverable;
                              only an empty directory can be deleted (the
                              server refuses otherwise). The title sits on a
                              wrapper because disabled buttons swallow hover. */}
                          <span
                            className="inline-flex"
                            title={
                              kids === 0
                                ? "Delete this empty directory"
                                : "Only an empty directory can be deleted"
                            }
                          >
                            <button
                              type="submit"
                              form={`strike-${dir.id}`}
                              className="text-faint hover:text-agent disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:text-faint"
                              aria-label={
                                kids === 0
                                  ? `Delete ${dir.name}`
                                  : `Delete ${dir.name} (empty it first)`
                              }
                              disabled={kids > 0}
                            >
                              <TrashIcon className="h-4 w-4" />
                            </button>
                          </span>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              }
              const { doc } = row;
              return (
                <tr
                  key={`doc-${doc.id}`}
                  draggable={canWrite}
                  onDragStart={(e) =>
                    onDragStart(e, { kind: "doc", id: doc.id, projectId })
                  }
                  onDragEnd={() => setDragging(null)}
                  // A drop on a document row lands in the directory the row
                  // sits in — so an expanded folder's whole area accepts
                  // drops, not just its own row.
                  {...dropProps(row.containerId)}
                >
                  <td>
                    <span
                      className="flex items-center gap-2"
                      style={{ paddingLeft: `${row.indent * 1.5}rem` }}
                    >
                      <span className="w-3.5 shrink-0" aria-hidden="true" />
                      <a
                        href={doc.url}
                        // A native link drag would swallow the row's drag.
                        draggable={false}
                        className="flex min-w-0 items-center gap-2.5 font-medium hover:underline"
                        style={{ textUnderlineOffset: "0.2em" }}
                      >
                        <DocIcon className="h-[18px] w-[18px] shrink-0 text-faint" />
                        <span className="truncate">{doc.title}</span>
                      </a>
                    </span>
                  </td>
                  <td className="slug">{doc.meta}</td>
                  <td className="num slug">
                    <span className="normal-case tracking-normal">
                      {doc.updatedLabel}
                    </span>
                  </td>
                  <td>
                    {canManage || canDelete ? (
                      <span className="slug flex items-center justify-end gap-4">
                        {canManage ? (
                          <a
                            href={`${doc.url}/share`}
                            className="text-faint hover:text-ink"
                            title="Page settings"
                            aria-label={`Settings for ${doc.title}`}
                          >
                            <CogIcon className="h-4 w-4" />
                          </a>
                        ) : null}
                        {canDelete ? (
                          <button
                            type="button"
                            className="text-faint hover:text-agent"
                            popoverTarget={`slip-del-${doc.id}`}
                            title="Delete"
                            aria-label={`Delete ${doc.title}`}
                          >
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        ) : null}
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="px-5 py-10 text-center text-sm text-faint">
          Nothing filed here.
        </p>
      )}
      <div className="h-8" aria-hidden="true" />
    </div>
  );
}
