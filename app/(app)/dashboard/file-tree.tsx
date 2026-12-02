"use client";

// The dashboard's filesystem view: projects as the top tier, then directories
// and documents beneath, expanding in place. A project's tree is fetched the
// first time it opens (and again after a move touches it), so an account with
// many projects doesn't pay for all of them on every dashboard load.
//
// It is the project browser (projects/[id]/browser.tsx) generalised to many
// projects: a drop target is a {projectId, directoryId} pair rather than a bare
// directory id, because "root" now means "root of project X". Moving stays
// available without a pointer — every row links to the project page, where the
// slips are the keyboard path for the same operations.

import { useRouter } from "next/navigation";
import { type DragEvent, useMemo, useState, useTransition } from "react";
import { ChevronIcon, DocIcon, FolderIcon } from "@/app/components/app-icons";
import { CrossMark } from "@/app/components/proof-marks";
import {
  compareDirs,
  compareDocs,
  nextSort,
  type Sort,
  type SortBy,
  sortParam,
} from "@/lib/listing-sort";
import type { BrowserDir, BrowserDoc } from "../projects/[id]/browser";
import {
  dropMoveDirectoryAction,
  dropMoveDocumentAction,
  loadProjectTreeAction,
} from "../projects/actions";

export type TreeProject = {
  id: string;
  name: string;
  isDefault: boolean;
  docCount: number;
  // Epoch ms plus the server-rendered label (no client-side clock reads).
  lastActivityAt: number | null;
  lastActivityLabel: string | null;
};

type Loaded = { dirs: BrowserDir[]; docs: BrowserDoc[] };
type TreeState = Loaded | "loading" | { error: string };

type Payload = {
  kind: "doc" | "dir";
  id: string;
  projectId: string;
};

// A place something can be dropped: a project's root, or a directory in it.
type Target = { projectId: string; directoryId: string | null };

type Row =
  | { kind: "project"; project: TreeProject; indent: 0 }
  | { kind: "status"; key: string; text: string; indent: number }
  | { kind: "dir"; project: TreeProject; dir: BrowserDir; indent: number }
  | {
      kind: "doc";
      project: TreeProject;
      doc: BrowserDoc;
      indent: number;
      containerId: string | null;
    };

const targetKey = (t: Target) => `${t.projectId}:${t.directoryId ?? "root"}`;

export function DashboardFileTree({
  projects,
  initialSort,
}: {
  projects: TreeProject[];
  initialSort: Sort;
}) {
  const router = useRouter();
  const [sort, setSort] = useState<Sort>(initialSort);
  const [trees, setTrees] = useState<Map<string, TreeState>>(new Map());
  const [openProjects, setOpenProjects] = useState<Set<string>>(new Set());
  const [openDirs, setOpenDirs] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<Payload | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const load = async (projectId: string) => {
    const res = await loadProjectTreeAction(projectId);
    setTrees((prev) =>
      new Map(prev).set(
        projectId,
        res.error !== undefined ? { error: res.error } : res,
      ),
    );
  };

  const toggleProject = (projectId: string) => {
    const opening = !openProjects.has(projectId);
    setOpenProjects((prev) => {
      const next = new Set(prev);
      if (opening) next.add(projectId);
      else next.delete(projectId);
      return next;
    });
    const state = trees.get(projectId);
    if (
      opening &&
      (!state || (typeof state === "object" && "error" in state))
    ) {
      setTrees((prev) => new Map(prev).set(projectId, "loading"));
      void load(projectId);
    }
  };

  const toggleDir = (dirId: string) =>
    setOpenDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirId)) next.delete(dirId);
      else next.add(dirId);
      return next;
    });

  // Per-project lookups, built only for projects whose tree has loaded.
  const indexes = useMemo(() => {
    const out = new Map<
      string,
      {
        byId: Map<string, BrowserDir>;
        childDirs: Map<string | null, BrowserDir[]>;
        docsIn: Map<string | null, BrowserDoc[]>;
      }
    >();
    const cmpDir = compareDirs(sort);
    const cmpDoc = compareDocs(sort);
    for (const [pid, state] of trees) {
      if (typeof state !== "object" || "error" in state) continue;
      const childDirs = new Map<string | null, BrowserDir[]>();
      for (const d of state.dirs) {
        const list = childDirs.get(d.parentId) ?? [];
        list.push(d);
        childDirs.set(d.parentId, list);
      }
      for (const l of childDirs.values()) l.sort(cmpDir);
      const docsIn = new Map<string | null, BrowserDoc[]>();
      for (const d of state.docs) {
        const list = docsIn.get(d.directoryId) ?? [];
        list.push(d);
        docsIn.set(d.directoryId, list);
      }
      for (const l of docsIn.values()) l.sort(cmpDoc);
      out.set(pid, {
        byId: new Map(state.dirs.map((d) => [d.id, d])),
        childDirs,
        docsIn,
      });
    }
    return out;
  }, [trees, sort]);

  const docsWithin = (pid: string, dirId: string): number => {
    const ix = indexes.get(pid);
    if (!ix) return 0;
    return (ix.childDirs.get(dirId) ?? []).reduce(
      (sum, c) => sum + docsWithin(pid, c.id),
      ix.docsIn.get(dirId)?.length ?? 0,
    );
  };
  const newestWithin = (pid: string, dirId: string): BrowserDoc | null => {
    const ix = indexes.get(pid);
    if (!ix) return null;
    return [
      ...(ix.docsIn.get(dirId) ?? []),
      ...(ix.childDirs.get(dirId) ?? []).map((c) => newestWithin(pid, c.id)),
    ].reduce<BrowserDoc | null>(
      (best, d) => (d && (!best || d.updatedAt > best.updatedAt) ? d : best),
      null,
    );
  };
  const descendantsOf = (pid: string, dirId: string): Set<string> => {
    const out = new Set<string>();
    const walk = (id: string) => {
      for (const c of indexes.get(pid)?.childDirs.get(id) ?? []) {
        out.add(c.id);
        walk(c.id);
      }
    };
    walk(dirId);
    return out;
  };

  // Projects obey the same sort: by name, or by last activity.
  const sortedProjects = useMemo(() => {
    const sign = sort.dir === "desc" ? -1 : 1;
    return [...projects].sort((a, b) => {
      if (sort.by === "title") return sign * a.name.localeCompare(b.name);
      return (
        sign * ((a.lastActivityAt ?? 0) - (b.lastActivityAt ?? 0)) ||
        a.name.localeCompare(b.name)
      );
    });
  }, [projects, sort]);

  const rows: Row[] = [];
  for (const project of sortedProjects) {
    rows.push({ kind: "project", project, indent: 0 });
    if (!openProjects.has(project.id)) continue;
    const state = trees.get(project.id);
    if (!state || state === "loading") {
      rows.push({
        kind: "status",
        key: `loading-${project.id}`,
        text: "Loading…",
        indent: 1,
      });
      continue;
    }
    if ("error" in state) {
      rows.push({
        kind: "status",
        key: `err-${project.id}`,
        text: state.error,
        indent: 1,
      });
      continue;
    }
    const ix = indexes.get(project.id);
    if (!ix) continue;
    const pushLevel = (parentId: string | null, indent: number) => {
      for (const dir of ix.childDirs.get(parentId) ?? []) {
        rows.push({ kind: "dir", project, dir, indent });
        if (openDirs.has(dir.id)) pushLevel(dir.id, indent + 1);
      }
      for (const doc of ix.docsIn.get(parentId) ?? []) {
        rows.push({ kind: "doc", project, doc, indent, containerId: parentId });
      }
    };
    pushLevel(null, 1);
    if (state.dirs.length + state.docs.length === 0) {
      rows.push({
        kind: "status",
        key: `empty-${project.id}`,
        text: "Nothing filed here.",
        indent: 1,
      });
    }
  }

  const toggleSort = (by: SortBy) => {
    const next = nextSort(sort, by);
    setSort(next);
    // Client-side reorder; record it with the native history method rather
    // than re-running the page (same reasoning as the project browser).
    const param = sortParam(next);
    window.history.replaceState(
      null,
      "",
      `/dashboard${param ? `?sort=${param}` : ""}${window.location.hash}`,
    );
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

  // --- drag and drop ------------------------------------------------------

  const canDrop = (payload: Payload | null, t: Target): boolean => {
    if (!payload) return false;
    const state = trees.get(t.projectId);
    const ix = indexes.get(payload.projectId);
    if (payload.kind === "dir") {
      // moveDirectory only re-parents; it can't cross projects.
      if (t.projectId !== payload.projectId) return false;
      if (t.directoryId === payload.id) return false;
      if (
        t.directoryId &&
        descendantsOf(payload.projectId, payload.id).has(t.directoryId)
      ) {
        return false;
      }
      return ix?.byId.get(payload.id)?.parentId !== t.directoryId;
    }
    if (t.projectId === payload.projectId) {
      const doc =
        typeof state === "object" && "docs" in state
          ? state.docs.find((d) => d.id === payload.id)
          : undefined;
      if (doc && doc.directoryId === t.directoryId) return false;
    }
    return true;
  };

  const onDragStart = (e: DragEvent, payload: Payload) => {
    e.dataTransfer.setData("application/json", JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "move";
    setDragging(payload);
  };

  const onDragOver = (e: DragEvent, t: Target) => {
    e.stopPropagation();
    if (!canDrop(dragging, t)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setOverKey(targetKey(t));
  };

  const onDrop = (e: DragEvent, t: Target) => {
    e.preventDefault();
    e.stopPropagation();
    setOverKey(null);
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
    if (!payload || !canDrop(payload, t)) return;
    const moved = payload;
    setError(null);
    startTransition(async () => {
      const result =
        moved.kind === "doc"
          ? await dropMoveDocumentAction({
              documentId: moved.id,
              projectId: t.projectId,
              fromProjectId: moved.projectId,
              directoryId: t.directoryId,
            })
          : await dropMoveDirectoryAction({
              directoryId: moved.id,
              newParentId: t.directoryId,
              projectId: t.projectId,
            });
      if (result.error) setError(result.error);
      // Lazily-loaded trees live in client state, which router.refresh()
      // doesn't touch: refetch each loaded project the move could affect.
      // The destination is about to be opened, so it always needs a tree.
      await Promise.all(
        [...new Set([moved.projectId, t.projectId])]
          .filter((pid) => pid === t.projectId || trees.has(pid))
          .map(load),
      );
      // Reopen the destination so the thing that moved is visible.
      if (t.directoryId)
        setOpenDirs((prev) => new Set(prev).add(t.directoryId as string));
      setOpenProjects((prev) => new Set(prev).add(t.projectId));
      router.refresh();
    });
  };

  const dropProps = (t: Target) => ({
    onDragOver: (e: DragEvent) => onDragOver(e, t),
    onDragLeave: (e: DragEvent) => {
      e.stopPropagation();
      setOverKey(null);
    },
    onDrop: (e: DragEvent) => onDrop(e, t),
  });
  const overClass = (t: Target) =>
    overKey === targetKey(t) && canDrop(dragging, t)
      ? "bg-shade outline outline-rule-strong"
      : "";

  return (
    <div
      className={`card card-flush ${isPending ? "opacity-60 transition-opacity" : ""}`}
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
      <table className="ledger w-full border-collapse">
        <thead>
          <tr>
            <SortHeader by="title" label="Name" />
            <th scope="col">Contents</th>
            <SortHeader by="modified" label="Modified" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const pad = { paddingLeft: `${row.indent * 1.5}rem` };
            if (row.kind === "status") {
              return (
                <tr key={row.key}>
                  <td colSpan={3}>
                    <span className="slug block" style={pad}>
                      <span className="normal-case tracking-normal">
                        {row.text}
                      </span>
                    </span>
                  </td>
                </tr>
              );
            }
            if (row.kind === "project") {
              const { project } = row;
              const isOpen = openProjects.has(project.id);
              const target = { projectId: project.id, directoryId: null };
              const state = trees.get(project.id);
              const docCount =
                typeof state === "object" && "docs" in state
                  ? state.docs.length
                  : project.docCount;
              return (
                <tr
                  key={`project-${project.id}`}
                  className={overClass(target)}
                  {...dropProps(target)}
                >
                  <td>
                    <span className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleProject(project.id)}
                        className="text-faint hover:text-ink"
                        aria-expanded={isOpen}
                        aria-label={
                          isOpen
                            ? `Collapse ${project.name}`
                            : `Expand ${project.name}`
                        }
                      >
                        <ChevronIcon
                          className={`h-3.5 w-3.5 transition-transform duration-100 ${
                            isOpen ? "rotate-90" : ""
                          }`}
                        />
                      </button>
                      <a
                        href={`/projects/${project.id}`}
                        draggable={false}
                        className="flex min-w-0 items-center gap-2.5 font-semibold hover:underline"
                        style={{ textUnderlineOffset: "0.2em" }}
                      >
                        <FolderIcon className="h-[18px] w-[18px] shrink-0 text-agent" />
                        <span className="truncate">{project.name}</span>
                      </a>
                      {project.isDefault ? (
                        <span className="mark mark-human">Default</span>
                      ) : null}
                    </span>
                  </td>
                  <td className="num slug">
                    <span className="normal-case tracking-normal">
                      {docCount} document{docCount === 1 ? "" : "s"}
                    </span>
                  </td>
                  <td className="num slug">
                    <span className="normal-case tracking-normal">
                      {project.lastActivityLabel ?? "—"}
                    </span>
                  </td>
                </tr>
              );
            }
            if (row.kind === "dir") {
              const { project, dir } = row;
              const ix = indexes.get(project.id);
              const subDirs = ix?.childDirs.get(dir.id)?.length ?? 0;
              const kids = subDirs + (ix?.docsIn.get(dir.id)?.length ?? 0);
              const isOpen = openDirs.has(dir.id);
              const docCount = docsWithin(project.id, dir.id);
              const newest = newestWithin(project.id, dir.id);
              const target = { projectId: project.id, directoryId: dir.id };
              return (
                <tr
                  key={`dir-${dir.id}`}
                  className={overClass(target)}
                  draggable
                  onDragStart={(e) =>
                    onDragStart(e, {
                      kind: "dir",
                      id: dir.id,
                      projectId: project.id,
                    })
                  }
                  onDragEnd={() => setDragging(null)}
                  {...dropProps(target)}
                >
                  <td>
                    <span className="flex items-center gap-2" style={pad}>
                      <button
                        type="button"
                        onClick={() => toggleDir(dir.id)}
                        className="text-faint hover:text-ink"
                        aria-expanded={isOpen}
                        aria-label={
                          isOpen ? `Collapse ${dir.name}` : `Expand ${dir.name}`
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
                        href={`/projects/${project.id}?dir=${dir.id}`}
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
                </tr>
              );
            }
            const { project, doc } = row;
            return (
              <tr
                key={`doc-${doc.id}`}
                draggable
                onDragStart={(e) =>
                  onDragStart(e, {
                    kind: "doc",
                    id: doc.id,
                    projectId: project.id,
                  })
                }
                onDragEnd={() => setDragging(null)}
                // A drop on a document lands in the directory it sits in.
                {...dropProps({
                  projectId: project.id,
                  directoryId: row.containerId,
                })}
              >
                <td>
                  <span className="flex items-center gap-2" style={pad}>
                    <span className="w-3.5 shrink-0" aria-hidden="true" />
                    <a
                      href={doc.url}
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
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
