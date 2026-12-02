import type { Metadata } from "next";

// The canonical origin for absolute URLs in metadata, sitemaps, JSON-LD,
// emails and agent-facing messages. Self-hosted deployments set SITE_URL;
// offprint.io uses the default.
export const SITE_URL = (process.env.SITE_URL ?? "https://offprint.io").replace(
  /\/$/,
  "",
);
export const SITE_HOST = new URL(SITE_URL).host;

// The pre-2026-10 domain. It now only redirects browsers to SITE_URL, except
// for the machine endpoints agents connected back then still call (proxy.ts).
export const LEGACY_HOSTS = new Set(["offprint.sh", "www.offprint.sh"]);

export const SITE_NAME = "Offprint";

// Offprint's own account: the only one whose documents can be opted into
// search indexing (lib/indexing.ts). Reserved in lib/handles.ts, so it can
// only be assigned directly in the database.
export const SITE_HANDLE = "offprint";

export const SITE_TITLE =
  "Offprint — Publish and review AI agent output as documents";

export const SITE_DESCRIPTION =
  "Let Claude, ChatGPT or Grok Build publish documents over MCP. Share one link, collect inline comments your agent can read and answer, and keep every revision.";

// app/opengraph-image.tsx, named explicitly for segments below the root:
// the file convention only fills in openGraph for its own segment.
export const SHARE_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "Offprint — your agent publishes, your people comment, every revision kept",
};

// Next replaces a parent's openGraph object rather than merging it, so pages
// that set their own spread this in to keep the site-wide fields.
export const OPEN_GRAPH_BASE = {
  type: "website" as const,
  siteName: SITE_NAME,
  locale: "en_US",
  images: [SHARE_IMAGE],
};

export const MCP_URL = `${SITE_URL}/mcp`;

// Metadata for an indexable marketing page: its own canonical URL and a
// complete social card (child segments replace, not merge, these objects).
export function marketingMetadata(
  path: string,
  title: string,
  description: string,
): Metadata {
  const fullTitle = `${title} · Offprint`;
  return {
    title: fullTitle,
    description,
    alternates: { canonical: path },
    openGraph: { ...OPEN_GRAPH_BASE, url: path, title: fullTitle, description },
    twitter: { title: fullTitle, description },
  };
}

// JSON-LD for a <script type="application/ld+json">, with `<` escaped per the
// Next JSON-LD guide so content can't close the tag.
export function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
