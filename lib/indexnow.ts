import { after } from "next/server";
import { SITE_HANDLE, SITE_URL } from "@/lib/site";

// IndexNow (indexnow.org): tells Bing, Yandex, and the other participating
// engines the moment an indexable URL is added, changed, or removed, instead
// of waiting for a crawl. The key is public by design — engines verify it by
// fetching /<key>.txt from this host (public/<key>.txt) — so it lives here,
// not in an env var.
export const INDEXNOW_KEY = "0e483c75ac878d731392d5e6e42dc5e9";

const ENDPOINT = "https://api.indexnow.org/indexnow";

// Submit absolute URLs now. Returns the HTTP status (200/202 = accepted).
// Used directly by scripts/indexnow-submit.ts; app code goes through
// notifyIndexNow, which defers the request past the response.
export async function postIndexNow(urls: string[]): Promise<number> {
  const site = new URL(SITE_URL);
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: site.host,
      key: INDEXNOW_KEY,
      keyLocation: `${SITE_URL}/${INDEXNOW_KEY}.txt`,
      urlList: urls,
    }),
  });
  return res.status;
}

// Fire-and-forget notification for site paths ("/guides", "/@offprint/…").
// Production only: previews and local dev must never tell search engines
// about URLs on the real domain. Failures are logged, never thrown — a
// missed ping only means waiting for the next crawl.
export function notifyIndexNow(paths: string[]) {
  if (process.env.VERCEL_ENV !== "production" || paths.length === 0) return;
  const urls = [...new Set(paths)].map((p) => new URL(p, SITE_URL).toString());
  const send = async () => {
    try {
      const status = await postIndexNow(urls);
      if (status >= 300) console.error(`IndexNow rejected ${urls}: ${status}`);
    } catch (err) {
      console.error("IndexNow request failed:", err);
    }
  };
  try {
    after(send);
  } catch {
    void send();
  }
}

// A guide changed (revised, made private, deleted, or un/flagged): ping its
// page and the /guides index that lists it. Only documents an admin has
// flagged are ever indexable, so everything else is skipped without a query.
export function notifyIndexNowForDocument(doc: {
  indexable: boolean;
  slug: string;
}) {
  if (!doc.indexable) return;
  notifyIndexNow([`/@${SITE_HANDLE}/${doc.slug}`, "/guides"]);
}
