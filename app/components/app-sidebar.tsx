"use client";

import { UserButton } from "@clerk/nextjs";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { dropMoveDocumentAction } from "@/app/(app)/projects/actions";
import {
  CloseIcon,
  CogIcon,
  FolderIcon,
  HomeIcon,
  MenuIcon,
  PlugIcon,
  PlusIcon,
  ShieldIcon,
} from "./app-icons";
import { Logo } from "./logo";

export type SidebarProject = { id: string; name: string; isDefault: boolean };

type Props = {
  handle: string;
  email: string;
  owned: SidebarProject[];
  shared: SidebarProject[];
  // False once the owner is at their plan's project limit: the + becomes a
  // way to upgrade instead of a form that would only refuse.
  canCreateProject: boolean;
  // A hint to show the Admin link; /admin itself re-checks on the server.
  isAdmin: boolean;
  // The print switch is a server component (it reads the theme cookie).
  themeSlot: ReactNode;
};

const MAX_LISTED = 12;

function NavLink({
  href,
  active,
  icon,
  track,
  dropProps,
  children,
}: {
  dropProps?: object;
  href: string;
  active: boolean;
  icon: ReactNode;
  // Analytics label (never the href: project links carry ids).
  track: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="app-nav-link"
      data-active={active || undefined}
      aria-current={active ? "page" : undefined}
      data-track="nav_click"
      data-track-label={track}
      // Links are natively draggable; a sidebar link is only ever a target.
      draggable={false}
      {...dropProps}
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </a>
  );
}

function ProjectList({
  projects,
  pathname,
  droppable = false,
}: {
  projects: SidebarProject[];
  pathname: string;
  // Only projects the viewer owns accept drops: moveDocument refuses a
  // target with a different owner than the document.
  droppable?: boolean;
}) {
  const router = useRouter();
  const [over, setOver] = useState<string | null>(null);

  const dropProps = (projectId: string) =>
    droppable
      ? {
          onDragOver: (e: React.DragEvent) => {
            // The payload is unreadable until drop; the type list is enough
            // to know this is one of our row drags.
            if (!e.dataTransfer.types.includes("application/json")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(projectId);
          },
          onDragLeave: () => setOver(null),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setOver(null);
            let payload: { kind?: string; id?: string; projectId?: string };
            try {
              payload = JSON.parse(e.dataTransfer.getData("application/json"));
            } catch {
              return;
            }
            // Directories can't cross projects yet; same-project is a no-op.
            if (payload.kind !== "doc" || !payload.id) return;
            if (payload.projectId === projectId) return;
            const documentId = payload.id;
            void dropMoveDocumentAction({
              documentId,
              projectId,
              fromProjectId: payload.projectId,
              directoryId: null,
            }).then((r) => {
              if (r.error) window.alert(r.error);
              router.refresh();
            });
          },
        }
      : undefined;

  return (
    <>
      {projects.slice(0, MAX_LISTED).map((p) => (
        <NavLink
          key={p.id}
          href={`/projects/${p.id}`}
          dropProps={
            dropProps(p.id) && {
              ...dropProps(p.id),
              style:
                over === p.id
                  ? { background: "var(--paper-shade)" }
                  : undefined,
            }
          }
          active={pathname.startsWith(`/projects/${p.id}`)}
          icon={<FolderIcon className="h-4 w-4" />}
          track="project"
        >
          {p.name}
        </NavLink>
      ))}
    </>
  );
}

export function AppSidebar({
  handle,
  email,
  owned,
  shared,
  canCreateProject,
  isAdmin,
  themeSlot,
}: Props) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the drawer whenever the route changes
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <>
      {/* Phone/tablet: a slim bar opens the same sidebar as a drawer. */}
      <div className="app-topbar">
        <a href="/dashboard" className="app-brand" aria-label="Offprint">
          <Logo className="h-7 w-auto" title="" />
        </a>
        <button
          type="button"
          className="app-icon-btn"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="app-sidebar"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <CloseIcon /> : <MenuIcon />}
        </button>
      </div>
      {open ? (
        <button
          type="button"
          className="app-scrim"
          aria-label="Close menu"
          onClick={() => setOpen(false)}
        />
      ) : null}

      <aside
        id="app-sidebar"
        className="app-sidebar"
        data-open={open || undefined}
      >
        <a
          href="/dashboard"
          className="app-brand app-brand-desktop"
          aria-label="Offprint"
        >
          <Logo className="h-8 w-auto" title="" />
        </a>

        <nav
          aria-label="Primary"
          className="mt-2 flex flex-col gap-0.5 lg:mt-6"
        >
          <NavLink
            href="/dashboard"
            active={pathname === "/dashboard"}
            icon={<HomeIcon />}
            track="dashboard"
          >
            Dashboard
          </NavLink>
          <NavLink
            href="/agents"
            active={pathname.startsWith("/agents")}
            icon={<PlugIcon />}
            track="agents"
          >
            Agents
          </NavLink>
          <NavLink
            href="/settings"
            active={pathname.startsWith("/settings")}
            icon={<CogIcon />}
            track="settings"
          >
            Settings
          </NavLink>
          {isAdmin ? (
            <NavLink
              href="/admin"
              active={pathname.startsWith("/admin")}
              icon={<ShieldIcon />}
              track="admin"
            >
              Admin
            </NavLink>
          ) : null}
        </nav>

        <div className="app-nav-section">
          <p className="app-nav-heading">
            <span>Projects</span>
            {canCreateProject ? (
              <button
                type="button"
                className="app-icon-btn app-icon-btn-sm"
                popoverTarget="slip-new-project"
                data-track="cta_click"
                data-track-label="new_project"
                data-track-location="sidebar"
                aria-label="New project"
                title="New project"
              >
                <PlusIcon className="h-4 w-4" />
              </button>
            ) : (
              <a
                href="/settings/billing"
                className="app-icon-btn app-icon-btn-sm"
                data-track="cta_click"
                data-track-label="upgrade_projects"
                data-track-location="sidebar"
                aria-label="More projects with Pro"
                title="More projects with Pro"
              >
                <PlusIcon className="h-4 w-4" />
              </a>
            )}
          </p>
          <nav aria-label="Projects" className="flex flex-col gap-0.5">
            <ProjectList projects={owned} pathname={pathname} droppable />
            {owned.length > MAX_LISTED ? (
              <a href="/dashboard#projects" className="app-nav-more">
                All {owned.length} projects
              </a>
            ) : null}
          </nav>
        </div>

        {shared.length > 0 ? (
          <div className="app-nav-section">
            <p className="app-nav-heading">
              <span>Shared with you</span>
            </p>
            <nav aria-label="Shared projects" className="flex flex-col gap-0.5">
              <ProjectList projects={shared} pathname={pathname} />
            </nav>
          </div>
        ) : null}

        <div className="app-sidebar-foot">
          {/* The whole row is Clerk's trigger: UserButton is stretched over it
              (see .app-user-row), so clicking the avatar, handle or email all
              open the account menu. */}
          <div className="app-user-row">
            <UserButton
              appearance={{
                elements: {
                  rootBox: "app-user-root",
                  userButtonTrigger: "app-user-trigger",
                },
              }}
            />
            <div className="app-user-text">
              <p className="truncate text-sm font-semibold">@{handle}</p>
              <p className="truncate text-xs text-faint">{email}</p>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <a href="/settings" className="app-foot-link">
              Account
            </a>
            {themeSlot}
          </div>
        </div>
      </aside>
    </>
  );
}
