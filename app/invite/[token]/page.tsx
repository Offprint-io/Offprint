import { auth } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { urlsFor } from "@/lib/documents";
import { acceptInvite } from "@/lib/members";
import { issuer } from "@/lib/oauth/http";
import { ensureLocalUser } from "@/lib/viewer";

export const metadata: Metadata = {
  title: "Accept invite · Offprint",
  robots: { index: false, follow: false },
};

export default async function InvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  const { userId: clerkUserId } = await auth();
  if (!clerkUserId) {
    const here = `${issuer()}/invite/${token}`;
    redirect(`/sign-in?redirect_url=${encodeURIComponent(here)}`);
  }
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");

  const result = await acceptInvite(user.id, token);
  if (result.ok) {
    const doc = await db.query.documents.findFirst({
      where: eq(documents.id, result.documentId),
    });
    if (doc) {
      const urls = await urlsFor(doc);
      redirect(urls.url);
    }
    redirect("/");
  }

  return (
    <main className="mx-auto max-w-md flex-1 px-6 py-20">
      <p className="mark mark-agent">Not honored</p>
      <h1 className="mt-5 text-2xl font-medium tracking-tight">
        This invite can't be accepted
      </h1>
      <p className="mt-4 leading-relaxed text-faint">{result.reason}</p>
      <a href="/" className="pencil-link slug mt-8 inline-block">
        back to Offprint
      </a>
    </main>
  );
}
