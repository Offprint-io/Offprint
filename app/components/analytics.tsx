"use client";

import { useEffect } from "react";

// Browser events on top of the Google tag that the root layout loads. That tag
// only exists once the visitor has allowed analytics (consent cookie) and never
// on reading surfaces, so this component needs no consent logic of its own:
// it forwards events to window.gtag when it exists, and does nothing otherwise.
//
// Two sources:
//  - clicks on anything carrying data-track="event_name" — extra data-track-*
//    attributes become params (data-track-location -> location);
//  - track() calls from client components (see lib/track.ts).
// Params are short labels only: never URLs, ids, handles or titles.

type Params = Record<string, string | number | boolean>;
type Gtag = (...args: unknown[]) => void;

function send(event: string, params: Params) {
  const gtag = (window as unknown as { gtag?: Gtag }).gtag;
  if (typeof gtag === "function") gtag("event", event, params);
}

// data-track-search-term -> search_term
function paramsFromDataset(el: HTMLElement): Params {
  const out: Params = {};
  for (const [key, value] of Object.entries(el.dataset)) {
    if (!key.startsWith("track") || key === "track" || value === undefined) {
      continue;
    }
    const name = key
      .slice("track".length)
      .replace(/^[A-Z]/, (c) => c.toLowerCase())
      .replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    out[name] = value;
  }
  return out;
}

export function EventTracker() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>("[data-track]")
          : null;
      if (el?.dataset.track) send(el.dataset.track, paramsFromDataset(el));
    };
    const onTrack = (e: Event) => {
      const { event, params } = (e as CustomEvent).detail as {
        event: string;
        params: Params;
      };
      send(event, params);
    };
    document.addEventListener("click", onClick);
    window.addEventListener("offprint:track", onTrack);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("offprint:track", onTrack);
    };
  }, []);

  return null;
}
