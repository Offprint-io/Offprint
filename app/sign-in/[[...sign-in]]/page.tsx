import { SignIn } from "@clerk/nextjs";
import type { Metadata } from "next";

// Crawlable (not in robots.txt) so crawlers can see this noindex — a
// robots.txt block alone still lets a linked URL surface in results.
export const metadata: Metadata = {
  title: "Sign in · Offprint",
  robots: { index: false, follow: false },
};

export default function SignInPage() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <SignIn />
    </div>
  );
}
