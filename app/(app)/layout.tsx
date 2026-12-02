import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { AppSidebar } from "@/app/components/app-sidebar";
import { CrossMark } from "@/app/components/proof-marks";
import { ThemeSwitch } from "@/app/components/theme-switch";
import { pastDueNotice } from "@/ee/components/past-due-notice";
import { showAdminLink } from "@/lib/admin";
import { isCloud } from "@/lib/edition";
import { getEntitlements } from "@/lib/entitlements";
import { listProjectsFor } from "@/lib/projects";
import { ensureLocalUser } from "@/lib/viewer";
import { createProjectAction } from "./projects/actions";

// The signed-in control panel: a persistent sidebar (navigation, every
// project, the account) around whichever page is open. Every route in this
// group requires a local user, so the guard lives here once.
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  // New accounts pick their permanent handle before anything else.
  if (!user.handleClaimedAt) redirect("/claim-handle");

  const [listings, { sessionClaims }, ent, pastDue] = await Promise.all([
    listProjectsFor(user.id),
    auth(),
    getEntitlements(user.id),
    isCloud() ? pastDueNotice(user.id) : null,
  ]);
  const isAdmin = await showAdminLink(user, sessionClaims);
  const toItem = (l: (typeof listings)[number]) => ({
    id: l.project.id,
    name: l.project.name,
    isDefault: l.project.isDefault,
  });
  const owned = listings.filter((l) => l.role === "owner").map(toItem);
  const shared = listings.filter((l) => l.role !== "owner").map(toItem);

  return (
    <div className="app-shell">
      <AppSidebar
        handle={user.handle}
        email={user.email}
        owned={owned}
        shared={shared}
        canCreateProject={
          ent.maxProjects === null || owned.length < ent.maxProjects
        }
        isAdmin={isAdmin}
        themeSlot={<ThemeSwitch />}
      />
      <div className="app-main">
        {pastDue}
        {children}
      </div>

      {/* New project: reachable from the sidebar on every page. */}
      <div id="slip-new-project" popover="auto" className="slip">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold">New project</h2>
          <button
            type="button"
            className="app-icon-btn app-icon-btn-sm"
            popoverTarget="slip-new-project"
            popoverTargetAction="hide"
            aria-label="Close"
          >
            <CrossMark className="h-3 w-3" />
          </button>
        </div>
        <form action={createProjectAction} className="mt-4">
          <label className="slug block" htmlFor="new-project-name">
            Name
          </label>
          <input
            id="new-project-name"
            name="name"
            placeholder="Research"
            className="ruled-input mt-1.5 w-full"
            maxLength={100}
            required
          />
          <p className="slug mt-2">
            Names are unique per user, case-insensitive.
          </p>
          <div className="mt-6 flex items-center justify-end gap-3">
            <button
              type="button"
              className="stamp stamp-small"
              popoverTarget="slip-new-project"
              popoverTargetAction="hide"
            >
              Cancel
            </button>
            <button type="submit" className="stamp stamp-agent stamp-small">
              Create project
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
