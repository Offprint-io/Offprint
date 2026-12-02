"use client";

// The in-app client picker: one row of client tabs over a single client's
// steps, instead of a grid of accordions. The steps come from
// lib/mcp/setup-snippets.ts (shared with the public /connect page).

import { useId, useState } from "react";
import type { SetupClient } from "@/lib/mcp/setup-snippets";
import { SetupSteps } from "./setup-steps";

// "Anything else (generic MCP config)" → "Other" on a tab.
const tabLabel = (name: string) => name.replace(/^Anything else.*$/, "Other");

export function ClientSetup({ snippets }: { snippets: SetupClient[] }) {
  const [active, setActive] = useState(0);
  const base = useId();
  const s = snippets[active];

  return (
    <div>
      <div role="tablist" aria-label="MCP client" className="client-tabs">
        {snippets.map((c, i) => (
          <button
            key={c.name}
            type="button"
            role="tab"
            id={`${base}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${base}-panel`}
            tabIndex={i === active ? 0 : -1}
            className="client-tab"
            onClick={() => setActive(i)}
            onKeyDown={(e) => {
              const step =
                e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const next = (active + step + snippets.length) % snippets.length;
              setActive(next);
              document.getElementById(`${base}-tab-${next}`)?.focus();
            }}
          >
            {tabLabel(c.name)}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={`${base}-tab-${active}`}
        className="mt-4"
      >
        <SetupSteps client={s} />
      </div>
    </div>
  );
}
