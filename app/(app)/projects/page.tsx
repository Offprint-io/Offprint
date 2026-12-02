import { redirect } from "next/navigation";

// The project ledger lives on the dashboard now; this route survives only so
// old links and muscle memory land somewhere sensible.
export default function ProjectsPage() {
  redirect("/dashboard");
}
