import { redirect } from "next/navigation";

// When a viewer can't see a document — private to them, or simply nonexistent
// (the two must stay indistinguishable, SPEC §6) — pages call this first:
//  - signed out: ask them to sign in and send them back afterwards. Doing this
//    for missing pages too means the redirect never confirms a private page
//    exists; once signed in they get the same "not found" as anyone else.
//  - signed in: returns, and the page renders <NotFoundView /> itself (see that
//    component for why it isn't notFound()).
export function requireSignInFor(viewerId: string | null, returnTo: string) {
  if (!viewerId) {
    redirect(`/sign-in?redirect_url=${encodeURIComponent(returnTo)}`);
  }
}

// The address of a document page, for returnTo.
export function documentPath(handle: string, slug: string, suffix = "") {
  return `/@${encodeURIComponent(handle)}/${encodeURIComponent(slug)}${suffix}`;
}
