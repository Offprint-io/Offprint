import { randomUUID } from "node:crypto";
import { after } from "next/server";

// Server-side usage events for Google Analytics 4 (Measurement Protocol).
//
// These are anonymous aggregate counters — "a document was published" — not
// a record of what any person did. Every event carries a fresh random
// client_id and only coarse, non-identifying params (author kind, visibility,
// tool name). Never pass user ids, handles, emails, titles, slugs, URLs or
// client names: unlisted URLs are capabilities, and the privacy policy
// promises we don't track readers. For that reason there is deliberately no
// "document viewed" event.
//
// Every event carries source: "server". GA4 files these under "Unassigned"
// (users with no sessions), because each has its own client_id and no browser
// session. Register `source` as an event-scoped custom dimension in GA4 to
// split them out of reports.
//
// Disabled (a no-op) unless NEXT_PUBLIC_GA_MEASUREMENT_ID and GA_API_SECRET
// are both set. GA_MP_DEBUG=1 posts to GA's validation endpoint and logs the
// verdict instead, to check event shape without polluting reports.

export type EventParams = Record<string, string | number | boolean>;

const COLLECT = "https://www.google-analytics.com/mp/collect";
const DEBUG = "https://www.google-analytics.com/debug/mp/collect";

async function send(name: string, params: EventParams) {
  const measurementId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  const apiSecret = process.env.GA_API_SECRET;
  if (!measurementId || !apiSecret) return;
  const debug = process.env.GA_MP_DEBUG === "1";
  try {
    const res = await fetch(
      `${debug ? DEBUG : COLLECT}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`,
      {
        method: "POST",
        body: JSON.stringify({
          client_id: randomUUID(),
          events: [
            {
              name,
              params: { ...params, source: "server", engagement_time_msec: 1 },
            },
          ],
        }),
        signal: AbortSignal.timeout(3000),
      },
    );
    if (debug) console.log("[ga-mp]", name, await res.text());
  } catch {
    // Analytics must never break the product.
  }
}

// Fire and forget. Inside a request the send runs after the response is
// flushed; outside one (scripts, tests) it just runs.
export function trackServer(name: string, params: EventParams = {}) {
  if (
    !process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ||
    !process.env.GA_API_SECRET
  ) {
    return;
  }
  try {
    after(() => send(name, params));
  } catch {
    void send(name, params);
  }
}
