import { and, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  CogIcon,
  DocIcon,
  FolderIcon,
  PlugIcon,
  PlusIcon,
  ShareIcon,
  SparkIcon,
} from "@/app/components/app-icons";
import { relativeTime } from "@/app/components/format";
import { CrossMark } from "@/app/components/proof-marks";
import { db } from "@/lib/db/client";
import { usageCounters } from "@/lib/db/schema";
import { listDocumentsFor, listRecentRevisionsFor } from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import { parseSort } from "@/lib/listing-sort";
import { type Role, roleAllows } from "@/lib/mcp/authz";
import { getOrCreateDefaultProject, listProjectsFor } from "@/lib/projects";
import { ensureLocalUser } from "@/lib/viewer";
import { DashboardFileTree } from "./file-tree";

export const metadata: Metadata = {
  title: "Dashboard · Offprint",
  robots: { index: false, follow: false },
};

function Meter({ used, limit }: { used: number; limit: number | null }) {
  if (limit === null) return null;
  const pct = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div
      className="meter mt-3"
      data-warn={pct >= 85 || undefined}
      role="progressbar"
      aria-valuenow={used}
      aria-valuemin={0}
      aria-valuemax={limit}
    >
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

function Stat({
  label,
  value,
  limit,
  icon,
  note,
}: {
  label: string;
  value: number;
  // Null when the plan has no limit.
  limit: number | null;
  icon: React.ReactNode;
  note?: string;
}) {
  return (
    <div className="card">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-faint">{label}</p>
        <span className="tile-icon tile-icon-plain">{icon}</span>
      </div>
      <p className="stat-num mt-1">
        {value}
        {limit !== null ? (
          <span className="ml-1.5 text-base font-normal text-faint">
            / {limit}
          </span>
        ) : null}
      </p>
      <Meter used={value} limit={limit} />
      {note ? <p className="mt-2 text-xs text-faint">{note}</p> : null}
    </div>
  );
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; sort?: string }>;
}) {
  // The layout already guarantees a user; this call is the same cached lookup.
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");
  const { error, sort } = await searchParams;

  // Accounts that predate projects get their Default lazily.
  await getOrCreateDefaultProject(user.id);
  const today = new Date().toISOString().slice(0, 10);
  const [listings, { rows: reachableDocs }, circulation, counters, limits] =
    await Promise.all([
      listProjectsFor(user.id),
      listDocumentsFor(user.id, { limit: 50 }),
      listRecentRevisionsFor(user.id, 8),
      db
        .select({ bucket: usageCounters.bucket, count: usageCounters.count })
        .from(usageCounters)
        .where(
          and(
            eq(usageCounters.ownerId, user.id),
            eq(usageCounters.windowStart, today),
          ),
        ),
      getEntitlements(user.id),
    ]);

  const owned = listings.filter((l) => l.role === "owner");
  const sharedProjects = listings.filter((l) => l.role !== "owner");
  const sharedProjectIds = new Set(sharedProjects.map((l) => l.project.id));
  // Documents shared with me directly — ones a shared-project row doesn't
  // already account for.
  const sharedDocs = reachableDocs.filter(
    (r) =>
      r.document.ownerId !== user.id &&
      !sharedProjectIds.has(r.document.projectId),
  );
  const toTreeProject = (l: (typeof listings)[number]) => ({
    id: l.project.id,
    name: l.project.name,
    isDefault: l.project.isDefault,
    docCount: l.docCount,
    lastActivityAt: l.lastActivityAt?.getTime() ?? null,
    lastActivityLabel: l.lastActivityAt ? relativeTime(l.lastActivityAt) : null,
  });
  const ownedDocTotal = owned.reduce((sum, l) => sum + l.docCount, 0);
  const used = (bucket: string) =>
    counters.find((c) => c.bucket === bucket)?.count ?? 0;
  const canCreateProject =
    limits.maxProjects === null || owned.length < limits.maxProjects;
  const dateLabel = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const name = user.displayName?.split(" ")[0] ?? `@${user.handle}`;

  return (
    <main className="app-page">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-faint">{dateLabel}</p>
          <h1 className="app-title mt-1">Welcome back, {name}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {canCreateProject ? (
            <button
              type="button"
              className="stamp"
              popoverTarget="slip-new-project"
              data-track="cta_click"
              data-track-label="new_project"
              data-track-location="dashboard_header"
            >
              <PlusIcon className="h-4 w-4" />
              New project
            </button>
          ) : (
            <a
              href="/settings/billing"
              className="stamp"
              data-track="cta_click"
              data-track-label="upgrade_projects"
              data-track-location="dashboard_header"
            >
              <PlusIcon className="h-4 w-4" />
              More projects with Pro
            </a>
          )}
          <a
            href="/agents"
            className="stamp stamp-agent"
            data-track="cta_click"
            data-track-label="connect_agent"
            data-track-location="dashboard_header"
          >
            <PlugIcon className="h-4 w-4" />
            Connect an agent
          </a>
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

      <section
        aria-label="Usage"
        className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Stat
          label="Projects"
          value={owned.length}
          limit={limits.maxProjects}
          icon={<FolderIcon className="h-[18px] w-[18px]" />}
        />
        <Stat
          label="Documents"
          value={ownedDocTotal}
          limit={limits.maxLiveDocuments}
          icon={<DocIcon className="h-[18px] w-[18px]" />}
        />
        <Stat
          label="Published today"
          value={used("create")}
          limit={limits.create}
          icon={<SparkIcon className="h-[18px] w-[18px]" />}
          note="Resets daily (UTC)"
        />
        <Stat
          label="Revisions today"
          value={used("update")}
          limit={limits.update}
          icon={<ShareIcon className="h-[18px] w-[18px]" />}
          note="Resets daily (UTC)"
        />
      </section>

      {ownedDocTotal === 0 ? (
        /* The empty dashboard is an invitation, not an apology. */
        <section className="card mt-8 flex flex-wrap items-center justify-between gap-6 p-6 sm:p-8">
          <div className="flex min-w-0 items-start gap-4">
            <span className="tile-icon">
              <PlugIcon />
            </span>
            <div>
              <h2 className="text-lg font-semibold">Nothing published yet</h2>
              <p className="mt-1.5 max-w-[52ch] text-[0.95rem] leading-relaxed text-faint">
                Connect an agent and ask it to publish. Its first document will
                be filed in your Default project as revision 1, with the
                author's mark on it.
              </p>
            </div>
          </div>
          <a
            href="/agents"
            className="stamp stamp-agent"
            data-track="cta_click"
            data-track-label="connect_agent"
            data-track-location="dashboard_empty"
          >
            Connect your agent
          </a>
        </section>
      ) : null}

      <section
        id="projects"
        aria-labelledby="projects-h"
        className="mt-8 min-w-0"
      >
        <h2 id="projects-h" className="app-section-title">
          Your projects
        </h2>
        <div className="mt-3">
          <DashboardFileTree
            projects={owned.map(toTreeProject)}
            initialSort={parseSort(sort)}
          />
        </div>
      </section>

      <div className="mt-10 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <section aria-labelledby="recent-h" className="min-w-0">
          <h2 id="recent-h" className="app-section-title">
            Recent activity
          </h2>
          {circulation.length > 0 ? (
            <div className="card card-flush mt-3">
              {circulation.map((r) => {
                const agent = r.authorKind === "agent";
                const href = `/@${r.ownerHandle}/${r.slug}`;
                // The row is one big link; the settings cog sits above its
                // stretched hit area rather than nested inside it.
                return (
                  <div
                    key={`${r.documentId}-${r.revision}`}
                    className="card-row relative hover:bg-shade"
                  >
                    <span
                      className={`tile-icon flex-col leading-none ${agent ? "" : "tile-icon-human"}`}
                      role="img"
                      aria-label={`Revision ${r.revision}`}
                    >
                      <span className="text-[0.5rem] font-semibold tracking-wider uppercase opacity-70">
                        Rev
                      </span>
                      <span className="mt-0.5 text-[0.95rem] font-bold tabular-nums">
                        {r.revision}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <a
                        href={href}
                        className="block truncate font-medium after:absolute after:inset-0"
                      >
                        {r.title}
                      </a>
                      <span className="mt-0.5 block truncate text-sm text-faint">
                        {agent ? "Set by agent" : "Set by hand"}
                        {r.clientName ? ` · via ${r.clientName}` : ""}
                      </span>
                    </span>
                    <span className="w-20 shrink-0 whitespace-nowrap text-right text-sm text-faint">
                      {relativeTime(r.createdAt)}
                    </span>
                    {roleAllows(r.role as Role, "manage") ? (
                      <a
                        href={`${href}/share`}
                        className="relative z-10 text-faint hover:text-ink"
                        title="Page settings"
                        aria-label={`Settings for ${r.title}`}
                      >
                        <CogIcon className="h-4 w-4" />
                      </a>
                    ) : (
                      <span className="w-4 shrink-0" aria-hidden="true" />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="empty-card mt-3 p-8 text-center text-sm text-faint">
              Revisions from your agents and collaborators will appear here.
            </div>
          )}
        </section>

        <section aria-labelledby="shared-h" className="min-w-0">
          <h2 id="shared-h" className="app-section-title">
            Shared with you
          </h2>
          {sharedProjects.length + sharedDocs.length > 0 ? (
            <div className="card card-flush mt-3">
              {sharedProjects.map((l) => (
                <a
                  key={`proj-${l.project.id}`}
                  href={`/projects/${l.project.id}`}
                  className="card-row"
                >
                  <span className="tile-icon tile-icon-human">
                    <FolderIcon />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {l.project.name}
                    </span>
                    <span className="block truncate text-sm text-faint">
                      @{l.ownerHandle} · {l.role}
                    </span>
                  </span>
                </a>
              ))}
              {sharedDocs.map((r) => (
                <a
                  key={`doc-${r.document.id}`}
                  href={`/@${r.ownerHandle}/${r.document.slug}`}
                  className="card-row"
                >
                  <span className="tile-icon tile-icon-human">
                    <DocIcon />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {r.document.title}
                    </span>
                    <span className="block truncate text-sm text-faint">
                      @{r.ownerHandle} · {r.role}
                    </span>
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <div className="empty-card mt-3 p-6 text-center text-sm leading-relaxed text-faint">
              Projects and documents others share with you will show up here.
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
