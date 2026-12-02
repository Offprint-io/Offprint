import { auth } from "@clerk/nextjs/server";
import type { ReactNode } from "react";
import { ChevronIcon } from "./app-icons";
import { Logo } from "./logo";

// The top bar for the reading surfaces (documents, history, sharing): the app's
// brand and breadcrumb language in a single server-rendered strip — no
// JavaScript, since document routes ship none. Signed-in readers get a way back
// to the control panel; guests get sign-in.
export type TopCrumb = { label: string; href?: string; literal?: boolean };

export async function TopBar({
  crumbs,
  right,
  wide = false,
}: {
  crumbs: TopCrumb[];
  right?: ReactNode;
  // The landing page runs a wider sheet than the reading surfaces.
  wide?: boolean;
}) {
  const { userId } = await auth();

  return (
    <header className="doc-topbar">
      <div className={`doc-topbar-inner ${wide ? "doc-topbar-wide" : ""}`}>
        <nav aria-label="Breadcrumb" className="app-crumbs min-w-0">
          <a
            href={userId ? "/dashboard" : "/"}
            className="app-brand !px-0"
            aria-label="Offprint"
          >
            <Logo className="h-9 w-auto" title="" />
          </a>
          {crumbs.map((c) => (
            <span
              key={`${c.label}:${c.href ?? ""}`}
              className="flex min-w-0 items-center gap-1.5"
            >
              <ChevronIcon className="h-3.5 w-3.5 shrink-0" />
              {c.href ? (
                <a href={c.href} className="truncate">
                  {c.label}
                </a>
              ) : (
                <span
                  className="truncate font-medium text-ink"
                  aria-current="page"
                >
                  {c.label}
                </span>
              )}
            </span>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-3">
          {right}
          {userId ? (
            <a
              href="/dashboard"
              className="doc-nav-link"
              data-track="cta_click"
              data-track-label="dashboard"
              data-track-location="top_bar"
            >
              Dashboard
            </a>
          ) : (
            <>
              <a
                href="/sign-in"
                className="stamp stamp-small"
                data-track="cta_click"
                data-track-label="sign_in"
                data-track-location="top_bar"
              >
                Sign in
              </a>
              <a
                href="/sign-up"
                className="stamp stamp-small stamp-agent"
                data-track="cta_click"
                data-track-label="sign_up"
                data-track-location="top_bar"
              >
                Sign up
              </a>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
