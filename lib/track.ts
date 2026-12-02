// Fire a browser analytics event from any client component. The <Analytics>
// component owns consent and the Google tag; this just hands it the event, so
// it is a safe no-op when analytics is off, declined, or not configured.
export type TrackParams = Record<string, string | number | boolean>;

export function track(event: string, params: TrackParams = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("offprint:track", { detail: { event, params } }),
  );
}
