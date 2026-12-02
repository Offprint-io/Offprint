"use client";

// A quiet copy affordance for literal values: click, and the pencil ticks
// its confirmation. Client-side by necessity (the clipboard); never rendered
// on document routes, which ship no JavaScript.

import { useState } from "react";
import { track } from "@/lib/track";
import { CopyMark, TickMark } from "./proof-marks";

export function CopyButton({
  text,
  label = "Copy",
  trackAs,
}: {
  text: string;
  label?: string;
  // Analytics: what was copied (e.g. "server_address", "setup_snippet").
  trackAs?: { event: string; params?: Record<string, string> };
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="text-faint transition-colors hover:text-ink"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          if (trackAs) track(trackAs.event, trackAs.params);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Clipboard unavailable (permissions, http): leave the mark as-is.
        }
      }}
    >
      {copied ? (
        <TickMark className="h-3.5 w-3.5 text-human" />
      ) : (
        <CopyMark className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
