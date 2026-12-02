// Shared shell for the legal pages: the same running head and reading column
// as the other public pages (MarketingPage), without the closing call to act.
import type { ReactNode } from "react";
import { TopBar } from "@/app/components/top-bar";

export function LegalPage({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <div className="doc-shell flex-1">
      <TopBar crumbs={[{ label: title }]} wide />
      <main className="mx-auto w-full max-w-3xl px-6 py-12 lg:py-16">
        <h1 className="doc-title text-4xl leading-tight font-medium tracking-tight text-balance">
          {title}
        </h1>
        <p className="mt-4 text-sm text-faint">Effective {updated}</p>
        <div className="prose-doc mt-8">{children}</div>
      </main>
    </div>
  );
}

export function Section({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <>
      <h2>{heading}</h2>
      {children}
    </>
  );
}
