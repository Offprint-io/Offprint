import { notFound } from "next/navigation";
import { getAdminUser } from "@/lib/admin";
import { isCloud } from "@/lib/edition";
import { AdminTabs } from "./admin-tabs";

// Every /admin route requires an admin; the guard lives here once. A
// non-admin gets the same "not found" as a page that doesn't exist.
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const admin = await getAdminUser();
  if (!admin) notFound();

  return (
    <div className="app-page">
      <header>
        <h1 className="app-title">Admin</h1>
        <p className="app-sub">
          Product health, people and content. Counts and metadata only.
        </p>
      </header>
      <AdminTabs cloud={isCloud()} />
      <div className="mt-6">{children}</div>
    </div>
  );
}
