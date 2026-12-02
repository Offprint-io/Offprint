"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

// Analytics consent notice. Without JavaScript it is a plain form that posts to
// /consent (which sets the cookie and redirects back). With JavaScript it does
// the same thing locally: set the cookie, hide at once, and refresh in the
// background so the layout re-renders with (or without) the analytics tag —
// no full-page round trip, so the buttons answer immediately.
const YEAR = 60 * 60 * 24 * 365;

export function ConsentBanner() {
  const router = useRouter();
  const [decided, setDecided] = useState(false);
  if (decided) return null;

  return (
    <form
      action="/consent"
      method="post"
      aria-label="Cookie preferences"
      className="consent-banner doc-shell"
      onSubmit={(e) => {
        const choice = (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
          "value",
        );
        if (choice !== "granted" && choice !== "denied") return;
        e.preventDefault();
        document.cookie = `consent=${choice}; path=/; max-age=${YEAR}; samesite=lax`;
        setDecided(true);
        router.refresh();
      }}
    >
      <p className="consent-copy">
        We'd like to use analytics cookies to understand how Offprint is used
        and to make it better. Nothing changes for you either way.{" "}
        <a href="/privacy" className="pencil-link">
          Learn more
        </a>
      </p>
      <div className="flex shrink-0 gap-2.5">
        <button type="submit" name="consent" value="denied" className="stamp">
          Decline
        </button>
        <button
          type="submit"
          name="consent"
          value="granted"
          className="stamp stamp-agent"
        >
          Allow
        </button>
      </div>
    </form>
  );
}
