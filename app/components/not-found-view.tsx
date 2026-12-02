import { auth } from "@clerk/nextjs/server";
import { TopBar } from "./top-bar";

// One message for every miss: a page that doesn't exist and a private page the
// viewer can't open look identical on purpose (existence is information).
//
// Rendered as ordinary server HTML. Document routes ship a CSP that blocks
// Next's own runtime, and a thrown notFound() reaches the browser as data that
// only client JavaScript can turn into a page — a blank screen here. So those
// routes return this view directly instead of calling notFound().
export async function NotFoundView({ chrome = true }: { chrome?: boolean }) {
  const { userId } = await auth();

  const message = (
    <>
      <p className="mark mark-human">404</p>
      <h1 className="doc-title mt-5 text-4xl leading-tight font-medium tracking-tight text-balance">
        Page not found
      </h1>
      <p className="mx-auto mt-4 max-w-[44ch] leading-relaxed text-faint">
        This page doesn't exist, or you don't have access to it. If someone
        shared it with you, check that you're signed in with the right account.
      </p>
      <p className="mt-8 flex items-center justify-center gap-6">
        {userId ? (
          <a href="/dashboard" className="pencil-link">
            Go to your dashboard
          </a>
        ) : (
          <>
            <a href="/sign-in" className="pencil-link">
              Sign in
            </a>
            <a href="/" className="pencil-link">
              Offprint home
            </a>
          </>
        )}
      </p>
    </>
  );

  // Inside the signed-in app the sidebar already frames the page.
  if (!chrome) {
    return (
      <main className="app-page max-w-xl py-24 text-center">{message}</main>
    );
  }
  return (
    <div className="doc-shell flex-1">
      <div className="press-rail" aria-hidden="true" />
      <TopBar crumbs={[]} />
      <main className="mx-auto max-w-xl px-6 py-24 text-center">{message}</main>
    </div>
  );
}
