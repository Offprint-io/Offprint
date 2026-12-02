import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import {
  ChevronIcon,
  DocIcon,
  PencilIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
} from "@/app/components/app-icons";
import { relativeTime } from "@/app/components/format";
import { CrossMark } from "@/app/components/proof-marks";
import { db } from "@/lib/db/client";
import { projects } from "@/lib/db/schema";
import { parseSort, sortParam } from "@/lib/listing-sort";
import { roleAllows } from "@/lib/mcp/authz";
import {
  type DirectoryNode,
  getProjectTree,
  MAX_DIRECTORY_DEPTH,
  type ProjectTree,
} from "@/lib/projects";
import { ensureLocalUser } from "@/lib/viewer";
import {
  createDirectoryAction,
  deleteDirectoryAction,
  deleteDocumentAction,
  deleteProjectAction,
  renameDirectoryAction,
  renameProjectAction,
} from "../actions";
import { browserTree } from "../tree-data";
import { ProjectBrowser } from "./browser";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const project = await db.query.projects.findFirst({
    where: eq(projects.id, id),
    columns: { name: true },
  });
  return {
    title: project ? `${project.name} · Offprint` : "Project · Offprint",
    robots: { index: false, follow: false },
  };
}

function collectNodes(nodes: DirectoryNode[]): DirectoryNode[] {
  return nodes.flatMap((n) => [n, ...collectNodes(n.children)]);
}

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; dir?: string; sort?: string }>;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const { id } = await params;
  const { error, dir, sort } = await searchParams;
  // An unrecognised ?sort= falls back to the default rather than 404ing: the
  // listing order is a preference, not a location.
  const initialSort = parseSort(sort);

  let tree: ProjectTree;
  try {
    tree = await getProjectTree(user.id, id);
  } catch {
    notFound();
  }
  const { project, role, ownerHandle } = tree;
  const canWrite = roleAllows(role, "write");
  const canManage = roleAllows(role, "manage");
  const canDelete = roleAllows(role, "delete");
  const backTo = `/projects/${project.id}`;

  const allNodes = collectNodes(tree.rootDirectories);
  const nodeById = new Map(allNodes.map((n) => [n.directory.id, n]));
  const current = dir ? nodeById.get(dir) : undefined;
  if (dir && !current) notFound();
  // Where the slips return to after a mutation — carrying the sort so a
  // rename or a new folder doesn't silently reset the listing order.
  const hereQuery = new URLSearchParams();
  if (current) hereQuery.set("dir", current.directory.id);
  const sortToKeep = sortParam(initialSort);
  if (sortToKeep) hereQuery.set("sort", sortToKeep);
  const here = hereQuery.size > 0 ? `${backTo}?${hereQuery}` : backTo;
  const hereDepth = current?.directory.depth ?? 0;

  const trailNames: string[] = [project.name];
  for (let n = current; n; ) {
    trailNames.splice(1, 0, n.directory.name);
    n = n.directory.parentId ? nodeById.get(n.directory.parentId) : undefined;
  }

  const { dirs: browserDirs, docs: browserDocs } = browserTree(tree);
  const totalDocs = browserDocs.length;

  const pathOf = (dirId: string): string => {
    const names: string[] = [];
    for (let n = nodeById.get(dirId); n; ) {
      names.unshift(n.directory.name);
      n = n.directory.parentId ? nodeById.get(n.directory.parentId) : undefined;
    }
    return names.join(" / ");
  };
  const SlipClose = ({ target }: { target: string }) => (
    <button
      type="button"
      className="text-faint hover:text-ink"
      popoverTarget={target}
      popoverTargetAction="hide"
      aria-label="Close"
    >
      <CrossMark className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <main className="app-page">
      <nav aria-label="Breadcrumb" className="app-crumbs">
        <a href="/dashboard">Dashboard</a>
        <ChevronIcon className="h-3.5 w-3.5" />
        <span className="truncate font-medium text-ink">{project.name}</span>
      </nav>

      <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="app-title truncate">{project.name}</h1>
            {project.isDefault ? (
              <span className="mark mark-human">Default</span>
            ) : null}
          </div>
          <p className="app-sub flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>@{ownerHandle}</span>
            <span>
              {totalDocs} document{totalDocs === 1 ? "" : "s"}
            </span>
            <span>You are {role === "owner" ? "the owner" : `a ${role}`}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {role === "owner" ? (
            <a href={`${backTo}/share`} className="stamp">
              <ShareIcon className="h-4 w-4" />
              Share
            </a>
          ) : null}
          {canManage ? (
            <button
              type="button"
              className="stamp"
              popoverTarget="slip-rename-project"
            >
              <PencilIcon className="h-4 w-4" />
              Rename
            </button>
          ) : null}
          {canWrite && hereDepth < MAX_DIRECTORY_DEPTH ? (
            <button
              type="button"
              className="stamp stamp-agent"
              popoverTarget="slip-new-directory"
            >
              <PlusIcon className="h-4 w-4" />
              New directory
            </button>
          ) : null}
        </div>
      </header>

      {error ? (
        <p
          className="margin-note mt-6 flex items-baseline gap-2 text-agent"
          role="alert"
        >
          <CrossMark className="h-3 w-3 shrink-0 self-center" />
          {error}
        </p>
      ) : null}

      <div className="mt-6">
        {browserDirs.length + browserDocs.length > 0 ? (
          <ProjectBrowser
            projectId={project.id}
            projectName={project.name}
            canWrite={canWrite}
            canManage={canManage}
            canDelete={canDelete}
            currentDirId={current?.directory.id ?? null}
            dirs={browserDirs}
            docs={browserDocs}
            initialSort={initialSort}
          />
        ) : (
          <div className="empty-card p-10 text-center">
            <span className="tile-icon mx-auto">
              <DocIcon />
            </span>
            <p className="mt-4 text-lg font-semibold">Nothing filed yet</p>
            <p className="mx-auto mt-1.5 max-w-[48ch] text-[0.95rem] leading-relaxed text-faint">
              Publish into this project from your agent (pass{" "}
              <span className="font-mono text-sm">
                project: "{project.name}"
              </span>
              ), or move existing documents here from their project pages.
            </p>
          </div>
        )}
      </div>

      {canManage && !project.isDefault && !current ? (
        <section className="card mt-10 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="app-section-title">Delete this project</h2>
            <p className="mt-1 text-sm text-faint">
              Only an empty project can be deleted.
            </p>
          </div>
          <form action={deleteProjectAction}>
            <input type="hidden" name="project_id" value={project.id} />
            <button type="submit" className="stamp stamp-danger">
              <TrashIcon className="h-4 w-4" />
              Delete project
            </button>
          </form>
        </section>
      ) : null}

      {/* Hidden strike forms: the browser's per-row strike buttons submit
          these via the form attribute, keeping the delete a plain POST. */}
      {canWrite
        ? allNodes.map((n) => (
            <form
              key={n.directory.id}
              id={`strike-${n.directory.id}`}
              action={deleteDirectoryAction}
              hidden
            >
              <input type="hidden" name="directory_id" value={n.directory.id} />
              <input type="hidden" name="back_to" value={here} />
            </form>
          ))
        : null}

      {/* Filing slips: the keyboard path for everything drag-and-drop does. */}
      {canWrite && hereDepth < MAX_DIRECTORY_DEPTH ? (
        <div id="slip-new-directory" popover="auto" className="slip">
          <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
            <p className="slug">
              <strong>New directory</strong>
            </p>
            <SlipClose target="slip-new-directory" />
          </div>
          <p className="slug mt-3">
            <span className="normal-case tracking-normal">
              in {trailNames.join(" / ")}
            </span>
          </p>
          <form action={createDirectoryAction} className="mt-4">
            <input type="hidden" name="project_id" value={project.id} />
            <input
              type="hidden"
              name="parent_id"
              value={current?.directory.id ?? ""}
            />
            <input type="hidden" name="back_to" value={here} />
            <label className="slug block" htmlFor="new-dir-name">
              Name
            </label>
            <input
              id="new-dir-name"
              name="name"
              placeholder="notes"
              className="ruled-input mt-1 w-full"
              maxLength={100}
              required
            />
            <div className="mt-6 flex items-center justify-end gap-5">
              <button
                type="button"
                className="pencil-link slug"
                popoverTarget="slip-new-directory"
                popoverTargetAction="hide"
              >
                cancel
              </button>
              <button
                type="submit"
                className="stamp stamp-agent stamp-small stamp-flat"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {canManage ? (
        <div id="slip-rename-project" popover="auto" className="slip">
          <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
            <p className="slug">
              <strong>Rename project</strong>
            </p>
            <SlipClose target="slip-rename-project" />
          </div>
          <form action={renameProjectAction} className="mt-5">
            <input type="hidden" name="project_id" value={project.id} />
            <input type="hidden" name="back_to" value={here} />
            <label className="slug block" htmlFor="rename-project-name">
              Name
            </label>
            <input
              id="rename-project-name"
              name="name"
              defaultValue={project.name}
              className="ruled-input mt-1 w-full"
              maxLength={100}
              required
            />
            <div className="mt-6 flex items-center justify-end gap-5">
              <button
                type="button"
                className="pencil-link slug"
                popoverTarget="slip-rename-project"
                popoverTargetAction="hide"
              >
                cancel
              </button>
              <button type="submit" className="stamp stamp-small stamp-flat">
                Rename
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Delete-confirmation slips for every page: striking a sheet is the
          one destructive act here, so it asks once. */}
      {canDelete
        ? browserDocs.map((d) => (
            <div
              key={d.id}
              id={`slip-del-${d.id}`}
              popover="auto"
              className="slip"
            >
              <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
                <p className="slug">
                  <strong>Delete document</strong>
                </p>
                <SlipClose target={`slip-del-${d.id}`} />
              </div>
              <p className="mt-3 truncate font-medium">{d.title}</p>
              <p className="slug mt-3 max-w-[42ch] leading-relaxed">
                <span className="normal-case tracking-normal">
                  It disappears from URLs and listings immediately, and is
                  recoverable by support for 30 days.
                </span>
              </p>
              <form action={deleteDocumentAction} className="mt-6">
                <input type="hidden" name="document_id" value={d.id} />
                <input type="hidden" name="back_to" value={here} />
                <div className="flex items-center justify-end gap-5">
                  <button
                    type="button"
                    className="pencil-link slug"
                    popoverTarget={`slip-del-${d.id}`}
                    popoverTargetAction="hide"
                  >
                    cancel
                  </button>
                  <button
                    type="submit"
                    className="stamp stamp-small stamp-flat text-agent"
                  >
                    Delete
                  </button>
                </div>
              </form>
            </div>
          ))
        : null}

      {/* Rename slips for every directory. */}
      {canWrite
        ? allNodes.map((n) => (
            <div key={n.directory.id}>
              <div
                id={`slip-ren-${n.directory.id}`}
                popover="auto"
                className="slip"
              >
                <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
                  <p className="slug">
                    <strong>Directory settings</strong>
                  </p>
                  <SlipClose target={`slip-ren-${n.directory.id}`} />
                </div>
                <p className="slug mt-3">
                  <span className="normal-case tracking-normal">
                    {pathOf(n.directory.id)}
                  </span>
                </p>
                <form action={renameDirectoryAction} className="mt-4">
                  <input
                    type="hidden"
                    name="directory_id"
                    value={n.directory.id}
                  />
                  <input type="hidden" name="back_to" value={here} />
                  <label
                    className="slug block"
                    htmlFor={`ren-name-${n.directory.id}`}
                  >
                    Name
                  </label>
                  <input
                    id={`ren-name-${n.directory.id}`}
                    name="name"
                    defaultValue={n.directory.name}
                    className="ruled-input mt-1 w-full"
                    maxLength={100}
                    required
                  />
                  <div className="mt-6 flex items-center justify-end gap-5">
                    <button
                      type="button"
                      className="pencil-link slug"
                      popoverTarget={`slip-ren-${n.directory.id}`}
                      popoverTargetAction="hide"
                    >
                      cancel
                    </button>
                    <button
                      type="submit"
                      className="stamp stamp-small stamp-flat"
                    >
                      Rename
                    </button>
                  </div>
                </form>
              </div>
            </div>
          ))
        : null}
    </main>
  );
}
