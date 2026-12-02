import { and, count, desc, ilike, isNull, or, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { relativeTime } from "@/app/components/format";
import { getAdminUser } from "@/lib/admin";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { isCloud } from "@/lib/edition";
import { setUserSuspendedAction } from "../actions";

export const metadata: Metadata = {
  title: "Users · Admin · Offprint",
  robots: { index: false, follow: false },
};

const PAGE = 25;

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const { q = "", page: pageParam } = await searchParams;
  const admin = await getAdminUser();
  const cloud = isCloud();
  const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);
  const term = q.trim();
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const where = and(
    isNull(users.deletedAt),
    term
      ? or(
          ilike(users.handle, like),
          ilike(users.email, like),
          ilike(users.displayName, like),
        )
      : undefined,
  );

  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: users.id,
        handle: users.handle,
        email: users.email,
        displayName: users.displayName,
        createdAt: users.createdAt,
        suspendedAt: users.suspendedAt,
        verified: users.emailVerifiedAt,
        docs: sql<number>`(select count(*)::int from documents d where d.owner_id = "users"."id" and d.deleted_at is null)`,
        revisions: sql<number>`(select count(*)::int from revisions r where r.author_user_id = "users"."id")`,
        // Display only: grant, else a paying subscription. The per-user page
        // shows the exact effective plan.
        grantPlan: sql<
          string | null
        >`coalesce((select g.plan from plan_grants g where g.user_id = "users"."id" and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()) limit 1), (select s.plan from subscriptions s where s.user_id = "users"."id" and s.status in ('active','trialing','past_due') limit 1))`,
        lastAgentUse: sql<
          string | null
        >`(select max(t.last_used_at) from oauth_tokens t where t.user_id = "users"."id")`,
      })
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt))
      .limit(PAGE + 1)
      .offset((page - 1) * PAGE),
    db.select({ n: count() }).from(users).where(where),
  ]);
  const hasNext = rows.length > PAGE;
  const shown = rows.slice(0, PAGE);
  const here = `/admin/users?${new URLSearchParams({ ...(term ? { q: term } : {}), page: String(page) })}`;
  const pageHref = (p: number) =>
    `/admin/users?${new URLSearchParams({ ...(term ? { q: term } : {}), page: String(p) })}`;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-faint">
          {Number(total.n).toLocaleString()} user
          {Number(total.n) === 1 ? "" : "s"}
          {term ? ` matching “${term}”` : ""}
        </p>
        <form action="/admin/users" className="flex items-center gap-2">
          <input
            name="q"
            defaultValue={term}
            placeholder="Search handle, email or name"
            aria-label="Search users"
            className="ruled-input w-64"
          />
          <button type="submit" className="stamp stamp-small">
            Search
          </button>
        </form>
      </div>

      <div className="card card-flush mt-4 overflow-x-auto">
        <table className="ledger w-full min-w-[50rem] border-collapse">
          <thead>
            <tr>
              <th scope="col">User</th>
              {cloud ? <th scope="col">Plan</th> : null}
              <th scope="col">Joined</th>
              <th scope="col">Documents</th>
              <th scope="col">Revisions</th>
              <th scope="col">Agent last used</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((u) => (
              <tr key={u.id}>
                <td>
                  <span className="block font-medium">
                    @{u.handle}
                    {u.suspendedAt ? (
                      <span className="mark mark-agent ml-2">Suspended</span>
                    ) : null}
                    {u.id === admin?.id ? (
                      <span className="mark mark-human ml-2">You</span>
                    ) : null}
                  </span>
                  <span className="block text-sm text-faint">
                    {u.email}
                    {u.verified ? "" : " · unverified"}
                  </span>
                </td>
                {cloud ? (
                  <td className="text-sm">
                    <a href={`/admin/users/${u.id}`} className="pencil-link">
                      {u.grantPlan ?? "free"}
                    </a>
                  </td>
                ) : null}
                <td className="num text-sm text-faint">
                  {relativeTime(u.createdAt)}
                </td>
                <td className="num">{u.docs}</td>
                <td className="num">{u.revisions}</td>
                <td className="num text-sm text-faint">
                  {u.lastAgentUse
                    ? relativeTime(new Date(u.lastAgentUse))
                    : "—"}
                </td>
                <td>
                  {u.id !== admin?.id ? (
                    <form action={setUserSuspendedAction}>
                      <input type="hidden" name="user_id" value={u.id} />
                      <input
                        type="hidden"
                        name="suspend"
                        value={u.suspendedAt ? "0" : "1"}
                      />
                      <input type="hidden" name="back_to" value={here} />
                      <button
                        type="submit"
                        className={`stamp stamp-small ${u.suspendedAt ? "" : "stamp-danger"}`}
                      >
                        {u.suspendedAt ? "Restore" : "Suspend"}
                      </button>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? (
          <p className="p-8 text-center text-sm text-faint">No users found.</p>
        ) : null}
      </div>

      <div className="mt-4 flex items-center justify-between text-sm">
        {page > 1 ? (
          <a href={pageHref(page - 1)} className="pencil-link">
            ← Newer
          </a>
        ) : (
          <span />
        )}
        {hasNext ? (
          <a href={pageHref(page + 1)} className="pencil-link">
            Older →
          </a>
        ) : null}
      </div>
    </>
  );
}
