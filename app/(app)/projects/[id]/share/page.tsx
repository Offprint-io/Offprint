import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ChevronIcon, UsersIcon } from "@/app/components/app-icons";
import { CrossMark } from "@/app/components/proof-marks";
import { assertCanProject } from "@/lib/mcp/authz";
import { listProjectMembers } from "@/lib/projects";
import { ensureLocalUser } from "@/lib/viewer";
import {
  addProjectMemberAction,
  changeProjectMemberRoleAction,
  removeProjectMemberAction,
} from "../../actions";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const ASSIGNABLE_ROLES = ["editor", "commenter", "viewer"] as const;

export default async function ProjectSharePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const { id } = await params;
  const { error } = await searchParams;

  let project: Awaited<ReturnType<typeof assertCanProject>>["project"];
  try {
    ({ project } = await assertCanProject(user.id, id, "manage"));
  } catch {
    notFound();
  }
  const { owner, members } = await listProjectMembers(user.id, id);

  const roleOptions = ASSIGNABLE_ROLES.map((r) => (
    <option key={r} value={r}>
      {r}
    </option>
  ));

  return (
    <main className="app-page max-w-3xl">
      <nav aria-label="Breadcrumb" className="app-crumbs">
        <a href="/dashboard">Dashboard</a>
        <ChevronIcon className="h-3.5 w-3.5" />
        <a href={`/projects/${project.id}`} className="truncate">
          {project.name}
        </a>
        <ChevronIcon className="h-3.5 w-3.5" />
        <span className="font-medium text-ink">Sharing</span>
      </nav>

      <header className="mt-4">
        <h1 className="app-title">Share {project.name}</h1>
        <p className="app-sub max-w-[60ch]">
          Project members get their role on every document filed here. An
          explicit share on a single document overrides it.
        </p>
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

      <section className="mt-8" aria-labelledby="members-h">
        <h2 id="members-h" className="app-section-title">
          People with access
        </h2>
        <div className="card card-flush mt-3">
          {owner ? (
            <div className="card-row justify-between">
              <span className="flex items-center gap-3">
                <span className="tile-icon tile-icon-human">
                  <UsersIcon />
                </span>
                <span className="font-medium">@{owner.handle}</span>
              </span>
              <span className="mark mark-human">Owner</span>
            </div>
          ) : null}
          {members.map((m) => (
            <div key={m.userId} className="card-row flex-wrap justify-between">
              <span className="flex items-center gap-3">
                <span className="tile-icon tile-icon-plain">
                  <UsersIcon />
                </span>
                <span className="font-medium">@{m.handle}</span>
              </span>
              <span className="flex flex-wrap items-center gap-3">
                <form
                  action={changeProjectMemberRoleAction}
                  className="flex items-center gap-2"
                >
                  <input type="hidden" name="project_id" value={project.id} />
                  <input type="hidden" name="member_user_id" value={m.userId} />
                  <select
                    name="role"
                    defaultValue={m.role}
                    aria-label={`Role for @${m.handle}`}
                    className="ruled-input py-1.5 text-sm"
                  >
                    {roleOptions}
                  </select>
                  <button type="submit" className="stamp stamp-small">
                    Save
                  </button>
                </form>
                <form action={removeProjectMemberAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <input type="hidden" name="member_user_id" value={m.userId} />
                  <button
                    type="submit"
                    className="stamp stamp-small stamp-danger"
                  >
                    Remove
                  </button>
                </form>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="card mt-8" aria-labelledby="add-h">
        <h2 id="add-h" className="app-section-title">
          Add by handle
        </h2>
        <form
          action={addProjectMemberAction}
          className="mt-4 flex flex-wrap items-center gap-3"
        >
          <input type="hidden" name="project_id" value={project.id} />
          <input
            name="member_handle"
            placeholder="@handle"
            aria-label="Handle to add"
            className="ruled-input w-44"
          />
          <select
            name="role"
            defaultValue="editor"
            aria-label="Role"
            className="ruled-input text-sm"
          >
            {roleOptions}
          </select>
          <button type="submit" className="stamp stamp-agent">
            Add
          </button>
        </form>
        <p className="mt-3 max-w-[48ch] text-sm leading-relaxed text-faint">
          Email invites for projects are not available yet. Share individual
          documents by email instead.
        </p>
      </section>
    </main>
  );
}
