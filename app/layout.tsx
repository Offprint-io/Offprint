import { ClerkProvider } from "@clerk/nextjs";
import { GoogleAnalytics } from "@next/third-parties/google";
import type { Metadata } from "next";
import { Libre_Franklin, Literata } from "next/font/google";
import { cookies, headers } from "next/headers";
import { EventTracker } from "@/app/components/analytics";
import { ConsentBanner } from "@/app/components/consent-banner";
import { ThemeSwitch } from "@/app/components/theme-switch";
import { PressField } from "@/app/press-field";
import {
  OPEN_GRAPH_BASE,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
} from "@/lib/site";
import "./globals.css";
import { isCloud } from "@/lib/edition";

// The galley's two voices: Literata is the typeset matter; Libre Franklin —
// the print shop's own grotesque — runs the composing room (slugs, stamps,
// labels). Monospace appears only where content is literally code or a path,
// in the reader's system mono.
const literata = Literata({
  variable: "--font-literata",
  subsets: ["latin"],
  axes: ["opsz"],
  style: ["normal", "italic"],
});

const libreFranklin = Libre_Franklin({
  variable: "--font-franklin",
  subsets: ["latin"],
  style: ["normal", "italic"],
});

// No canonical or og:url here: children inherit them, and every page would
// claim to be the landing. Pages set their own.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  // The "imprint O": jet on light grounds, pale ink on dark ones, picked by the
  // browser's color scheme. The apple icon is the pale O, which holds up on the
  // black iOS fills in for transparent corners.
  icons: {
    icon: [
      {
        url: "/brand/icon-light-16.png",
        sizes: "16x16",
        type: "image/png",
        media: "(prefers-color-scheme: light)",
      },
      {
        url: "/brand/icon-light-32.png",
        sizes: "32x32",
        type: "image/png",
        media: "(prefers-color-scheme: light)",
      },
      {
        url: "/brand/icon-dark-16.png",
        sizes: "16x16",
        type: "image/png",
        media: "(prefers-color-scheme: dark)",
      },
      {
        url: "/brand/icon-dark-32.png",
        sizes: "32x32",
        type: "image/png",
        media: "(prefers-color-scheme: dark)",
      },
      // Unconditional and large, for crawlers that ignore media queries and
      // want at least 48px (Google's favicon service, directory listings).
      // Tabs still take the closest-size match above.
      {
        url: "/brand/icon-light-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: [
      {
        url: "/brand/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  openGraph: {
    ...OPEN_GRAPH_BASE,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const jar = await cookies();
  const themeCookie = jar.get("theme")?.value;
  const theme =
    themeCookie === "light" || themeCookie === "dark" ? themeCookie : undefined;

  // Set only in production: unset locally and in previews, so dev traffic never
  // reaches the property. Reading surfaces (/@handle/...) are marked by
  // proxy.ts and get neither the tag nor the banner (their CSP is script-free).
  // Nothing loads until the reader has explicitly allowed it.
  const gaId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  // proxy.ts also withholds analytics from pages whose URL carries secrets
  // (invite tokens, OAuth requests, sign-in returns to private documents):
  // the tag reports the full URL, so it must not load there.
  const requestHeaders = await headers();
  const analyticsApplies =
    Boolean(gaId) &&
    requestHeaders.get("x-offprint-reading") !== "1" &&
    requestHeaders.get("x-offprint-no-analytics") !== "1";
  const consent = jar.get("consent")?.value;

  return (
    <html
      lang="en"
      data-theme={theme}
      className={`${literata.variable} ${libreFranklin.variable} h-full antialiased`}
    >
      {/* Browser extensions (ColorZilla's cz-shortcut-listen, Grammarly, …)
          stamp attributes on <body> before hydration; this silences only
          that attribute mismatch, one level deep. */}
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <ClerkProvider>
          <PressField />
          <EventTracker />
          {children}
          <footer className="site-footer border-t border-rule">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-6">
              <p className="flex flex-wrap gap-x-5 gap-y-1 font-label text-sm text-faint">
                <span>Offprint · est. 2026</span>
                <a href="/connect" className="hover:text-ink">
                  Connect
                </a>
                {isCloud() ? (
                  <a href="/pricing" className="hover:text-ink">
                    Pricing
                  </a>
                ) : null}
                <a href="/guides" className="hover:text-ink">
                  Guides
                </a>
                <a href="/demo" className="hover:text-ink">
                  Demo
                </a>
                <a href="/faq" className="hover:text-ink">
                  FAQ
                </a>
                <a href="/terms" className="hover:text-ink">
                  Terms
                </a>
                <a href="/privacy" className="hover:text-ink">
                  Privacy
                </a>
              </p>
              <ThemeSwitch />
            </div>
          </footer>
          {analyticsApplies && consent !== "granted" && consent !== "denied" ? (
            <ConsentBanner />
          ) : null}
        </ClerkProvider>
      </body>
      {analyticsApplies && consent === "granted" && gaId && (
        <GoogleAnalytics gaId={gaId} />
      )}
    </html>
  );
}
