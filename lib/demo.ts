// The product demo video: where it lives and how to describe it. The MP4s are
// public files in the
// `offprint-media` Vercel Blob store, the poster frames and captions ship with
// the app (same origin, so <track> needs no CORS).
//
// Blob files are cached for a year, so a new render gets a new filename (bump
// the -v1 suffix when re-uploading) rather than overwriting.

const BLOB = "https://y7nscc6nssekiera.public.blob.vercel-storage.com/demo";

export const DEMO = {
  title: "Offprint in 50 seconds",
  description:
    "A Lisbon trip plan goes from an AI chat to a shared page, collects a friend's comment, and gets updated by the AI, with every version kept.",
  uploadDate: "2026-10-11",
  seconds: 50,
  // ISO 8601 duration for VideoObject
  isoDuration: "PT50S",
  // wide: 16:9 for desktop. tall: 9:16 for phones.
  videos: {
    wide: `${BLOB}/offprint-demo-16x9-v1.mp4`,
    tall: `${BLOB}/offprint-demo-9x16-v1.mp4`,
  },
  posters: {
    wide: { src: "/demo/poster-16x9.jpg", width: 1280, height: 720 },
    tall: { src: "/demo/poster-9x16.jpg", width: 720, height: 1280 },
  },
  captions: "/demo/offprint-demo.en.vtt",
  // The narration, kept in step with video/vo/generate.mjs. Shown on /demo as a
  // transcript (for readers, search, and answer engines).
  transcript: [
    "So you ask your AI to plan a trip, and it comes back with this great four-day plan for Lisbon.",
    "But then you try to share it, and pasting it into a text is just a mess of symbols and stray formatting.",
    "Offprint turns that answer into a real page you can share with one link. Your friends can open it on their phone or their laptop. No account, no app.",
    "And they can respond right where it matters. Your friend just highlights the part they want to change, and leaves a comment. Like, can we do a beach day instead?",
    "Your AI sees the comment, replies to your friend, and updates the plan. Nobody has to copy and paste anything back and forth.",
    "And every version is saved, so you can always see what changed.",
    "Offprint. Your AI writes it. Your people read it.",
  ],
} as const;

export type DemoFormat = keyof typeof DEMO.videos;
