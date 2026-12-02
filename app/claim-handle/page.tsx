import { redirect } from "next/navigation";
import { ensureLocalUser } from "@/lib/viewer";
import { ClaimForm } from "./claim-form";

export default async function ClaimHandlePage() {
  const user = await ensureLocalUser();
  if (!user) {
    redirect("/sign-in");
  }
  // Handles are permanent once claimed.
  if (user.handleClaimedAt) {
    redirect("/dashboard");
  }

  return (
    <main className="mx-auto max-w-md flex-1 px-6 py-16">
      <p className="slug">
        <strong>Offprint</strong> · The byline
      </p>
      <h1 className="mt-8 text-3xl font-medium tracking-tight">
        Choose your handle
      </h1>
      <p className="mt-3 leading-relaxed text-faint">
        Everything you publish is credited to it, at{" "}
        <span className="font-mono text-[0.9em]">/@handle</span>. Choose
        carefully — once set, your handle can't be changed.
      </p>
      <div className="mt-10">
        <ClaimForm suggestedHandle={user.handle} />
      </div>
    </main>
  );
}
