import type { ReactNode } from "react";
import { TopBar } from "./top-bar";

// The shell for the public explainer pages (connect, pricing, FAQ): the
// landing's running head, then one reading column of set matter in the
// document prose style, closed by the primary act.
export function MarketingPage({
  crumb,
  title,
  lede,
  children,
}: {
  crumb: string;
  title: string;
  lede: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="doc-shell flex-1">
      <TopBar crumbs={[{ label: crumb }]} wide />
      <main className="mx-auto w-full max-w-3xl px-6 py-12 lg:py-16">
        <h1 className="doc-title text-4xl leading-tight font-medium tracking-tight text-balance sm:text-[2.6rem]">
          {title}
        </h1>
        <p className="mt-5 max-w-[60ch] text-lg leading-relaxed text-faint">
          {lede}
        </p>
        <div className="prose-doc mt-10">{children}</div>

        <section className="mt-14 flex flex-wrap items-center gap-x-6 gap-y-4 border-t border-rule pt-8">
          <a
            href="/sign-up"
            className="stamp stamp-agent"
            data-track="cta_click"
            data-track-label="connect_agent"
            data-track-location={crumb.toLowerCase()}
          >
            Connect your agent
          </a>
          <span className="text-sm text-faint">
            Free to start. Your agent signs in through your browser.
          </span>
        </section>
      </main>
    </div>
  );
}
