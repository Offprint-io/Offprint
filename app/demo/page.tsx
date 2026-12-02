import type { Metadata } from "next";
import { DemoInline } from "@/app/components/demo-video";
import { MarketingPage } from "@/app/components/marketing-page";
import { DEMO } from "@/lib/demo";
import { jsonLd, marketingMetadata, SITE_NAME, SITE_URL } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/demo",
  DEMO.title,
  DEMO.description,
);

// Structured data so search and answer engines know this page is a video, and
// can read what it says: the transcript below is the narration word for word.
const VIDEO_LD = jsonLd({
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: DEMO.title,
  description: DEMO.description,
  thumbnailUrl: [
    `${SITE_URL}${DEMO.posters.wide.src}`,
    `${SITE_URL}${DEMO.posters.tall.src}`,
  ],
  uploadDate: DEMO.uploadDate,
  duration: DEMO.isoDuration,
  contentUrl: DEMO.videos.wide,
  inLanguage: "en",
  transcript: DEMO.transcript.join(" "),
  publisher: { "@type": "Organization", name: SITE_NAME, url: SITE_URL },
});

export default function DemoPage() {
  return (
    <>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static first-party JSON-LD with `<` escaped
        dangerouslySetInnerHTML={{ __html: VIDEO_LD }}
      />
      <MarketingPage
        crumb="Demo"
        title="See Offprint in 50 seconds"
        lede="A trip plan goes from an AI chat to a page your friends can read, comment on, and watch your AI update. Turn the sound on."
      >
        <DemoInline location="demo_page" />

        <h2>What you will see</h2>
        <ol>
          <li>
            An AI chat answer, and why pasting it into a message falls apart.
          </li>
          <li>
            Offprint turning it into a page with one link. Anyone can read it on
            a phone or a laptop, with no account.
          </li>
          <li>
            A friend highlighting a line and leaving a comment, right where it
            matters.
          </li>
          <li>
            Your AI reading the comment, replying, and updating the plan, with
            every version kept.
          </li>
        </ol>

        <h2>Transcript</h2>
        {DEMO.transcript.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </MarketingPage>
    </>
  );
}
