import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { listIndexableDocumentsSafe } from "@/lib/indexing";

// The share card for one indexed guide: its title set as the matter, with the
// galley's slug line and stamp — the site card's design (app/opengraph-image.tsx)
// carrying the guide's own words. Only indexed @offprint guides get one; any
// other slug is a 404, so no private or user document title can leak here.

const PAPER = "#ffffff";
const INK = "#253031";
const FAINT = "#5b696b";
const AGENT = "#2978a0";
const SIZE = { width: 1200, height: 630 };

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const guide = (await listIndexableDocumentsSafe()).find(
    (g) => g.slug === slug,
  );
  if (!guide) return new Response("Not found", { status: 404 });

  const [literata, franklin] = await Promise.all([
    readFile(join(process.cwd(), "assets/fonts/Literata-Medium.ttf")),
    readFile(join(process.cwd(), "assets/fonts/LibreFranklin-Medium.ttf")),
  ]);
  // Long titles step down a size so they stay within three lines.
  const titleSize = guide.title.length > 60 ? 62 : 74;

  const image = new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: PAPER,
        color: INK,
        padding: "72px 84px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontFamily: "Libre Franklin",
          fontSize: 26,
          letterSpacing: 4,
          textTransform: "uppercase",
          color: FAINT,
        }}
      >
        <span>Offprint · Guide</span>
        <span
          style={{
            color: AGENT,
            border: `2px solid ${AGENT}`,
            padding: "6px 16px",
            letterSpacing: 2,
            fontSize: 22,
          }}
        >
          Set by agent
        </span>
      </div>

      <div
        style={{
          display: "flex",
          fontFamily: "Literata",
          fontSize: titleSize,
          lineHeight: 1.12,
          letterSpacing: -1.5,
        }}
      >
        {guide.title}
      </div>

      <div
        style={{
          fontFamily: "Libre Franklin",
          fontSize: 24,
          color: FAINT,
          display: "flex",
        }}
      >
        offprint.io/guides
      </div>
    </div>,
    {
      ...SIZE,
      fonts: [
        { name: "Literata", data: literata, style: "normal", weight: 500 },
        {
          name: "Libre Franklin",
          data: franklin,
          style: "normal",
          weight: 500,
        },
      ],
    },
  );
  // Titles change rarely; let the CDN keep a copy for a day.
  image.headers.set(
    "Cache-Control",
    "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
  );
  return image;
}
