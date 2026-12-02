import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

// The site-wide share card: the landing's headline set as a galley proof,
// with the agent's stamp — Literata for the matter, Franklin for the slug.
export const alt =
  "Offprint — your agent publishes, your people comment, every revision kept";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const PAPER = "#ffffff";
const INK = "#253031";
const FAINT = "#5b696b";
const AGENT = "#2978a0";
const HUMAN = "#315659";

const HEADLINE =
  "Documents your AI agent publishes. Feedback it acts on.".split(" ");

export default async function Image() {
  const [literata, franklin] = await Promise.all([
    readFile(join(process.cwd(), "assets/fonts/Literata-Medium.ttf")),
    readFile(join(process.cwd(), "assets/fonts/LibreFranklin-Medium.ttf")),
  ]);

  return new ImageResponse(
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
        <span>Offprint</span>
        <span
          style={{
            color: AGENT,
            border: `2px solid ${AGENT}`,
            padding: "6px 16px",
            letterSpacing: 2,
            fontSize: 22,
          }}
        >
          Rev 1 · agent
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column" }}>
        <div
          style={{
            fontFamily: "Literata",
            fontSize: 72,
            lineHeight: 1.12,
            letterSpacing: -1.5,
            display: "flex",
            flexWrap: "wrap",
            columnGap: 20,
          }}
        >
          {/* One span per word so the line breaks between words, not
              between whole phrases. */}
          {HEADLINE.map((word, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed sentence; words repeat ("Your", "it.")
              key={i}
              style={
                word === "Feedback"
                  ? { borderBottom: `5px solid ${HUMAN}`, paddingBottom: 2 }
                  : undefined
              }
            >
              {word}
            </span>
          ))}
        </div>
        <div
          style={{
            marginTop: 28,
            fontFamily: "Libre Franklin",
            fontSize: 28,
            color: FAINT,
            lineHeight: 1.4,
          }}
        >
          Publish over MCP. Review with inline comments. Every revision
          recorded.
        </div>
      </div>

      <div
        style={{
          fontFamily: "Libre Franklin",
          fontSize: 24,
          color: FAINT,
          display: "flex",
        }}
      >
        offprint.io
      </div>
    </div>,
    {
      ...size,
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
}
