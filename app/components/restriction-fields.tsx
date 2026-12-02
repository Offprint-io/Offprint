import { ScopeTree } from "@/app/components/scope-tree";
import { UPGRADE_URL } from "@/lib/entitlements";
import type { ScopeTreeProject } from "@/lib/personal-tokens";

// The "limit this connection" controls shared by the OAuth consent screen and
// the API-key form (the tree itself is a small client component). Locked (with an upgrade link) on plans without scoped
// connections — Free connections are full-account, same as before.
export function RestrictionFields({
  projects,
  allowed,
}: {
  projects: ScopeTreeProject[];
  allowed: boolean;
}) {
  if (!allowed) {
    return (
      <p className="margin-note">
        This connection can reach your whole account. Limiting it to chosen
        projects or read-only access is part of{" "}
        <a href={UPGRADE_URL} className="underline">
          Pro
        </a>
        .
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-2">
        <legend className="text-xs font-semibold text-faint">Access</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="access" value="write" defaultChecked />
          Read and write
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="access" value="read" />
          Read only
        </label>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-xs font-semibold text-faint">Reach</legend>
        <p className="text-sm text-faint">
          Tick projects or directories to limit it to them; ticking a directory
          ticks everything inside it. Nothing ticked means your whole account.
        </p>
        <ScopeTree projects={projects} />
      </fieldset>
    </div>
  );
}
