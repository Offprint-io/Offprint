import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { directories } from "@/lib/db/schema";
import type { TokenRestriction } from "@/lib/oauth/restriction";
import { SCOPES } from "@/lib/oauth/tokens";
import { directoryPathsFor } from "@/lib/projects";

// Reads the shared scope picker (app/components/restriction-fields.tsx) from
// a submitted form: ticked projects (the whole project), ticked directories
// (that subtree; the path is resolved here from the id, never taken from the
// form), and whether the connection is read-only. Nothing is trusted;
// callers still run validateRestriction and assertScopingAllowed.
export async function readRestrictionForm(
  formData: FormData,
  requestedScopes: readonly string[] = SCOPES,
): Promise<{ restriction: TokenRestriction | null; scopes: string[] }> {
  const strings = (name: string) =>
    formData
      .getAll(name)
      .filter((v): v is string => typeof v === "string" && v !== "");
  const wholeProjects = new Set(strings("restrict_project"));
  const dirIds = strings("restrict_dir");

  const entries: TokenRestriction["projects"] = [...wholeProjects].map(
    (projectId) => ({ projectId, directoryPath: null }),
  );
  if (dirIds.length) {
    const rows = await db
      .select({ id: directories.id, projectId: directories.projectId })
      .from(directories)
      .where(inArray(directories.id, dirIds));
    const paths = await directoryPathsFor(rows.map((r) => r.id));
    for (const row of rows) {
      // A ticked project already covers everything in it.
      if (wholeProjects.has(row.projectId)) continue;
      const path = paths.get(row.id);
      if (path) entries.push({ projectId: row.projectId, directoryPath: path });
    }
  }
  const readOnly = formData.get("access") === "read";
  const scopes = readOnly
    ? requestedScopes.filter((s) => s === "docs:read")
    : [...requestedScopes];
  return { restriction: entries.length ? { projects: entries } : null, scopes };
}
