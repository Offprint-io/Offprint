// Ports representative cases from the anchoring spike's corpus to pin the
// TypeScript port to the spike's measured behavior. The invariant that matters
// most (the spike's first finding): lexical tiers NEVER false-anchor — when they
// fail, they orphan.
import { describe, expect, it } from "vitest";
import {
  ACCEPT,
  type AnchorSelector,
  anchorLexical,
  CONTEXT,
  headingAt,
} from "./anchor";

function makeAnchor(
  before: string,
  quote: string,
): {
  anchor: AnchorSelector;
  relHint: number;
  heading: string | null;
} {
  const i = before.indexOf(quote);
  if (i < 0) throw new Error(`quote not in before-doc: ${quote.slice(0, 40)}`);
  return {
    anchor: {
      quote,
      prefix: before.slice(Math.max(0, i - CONTEXT), i),
      suffix: before.slice(i + quote.length, i + quote.length + CONTEXT),
    },
    relHint: i / Math.max(1, before.length),
    heading: headingAt(before, i),
  };
}

function resolve(before: string, after: string, quote: string) {
  const { anchor, relHint, heading } = makeAnchor(before, quote);
  return anchorLexical(anchor, after, relHint, heading);
}

// Ground truth from the spike: correct when the found span and the expected
// span overlap by ≥60% of either one.
function overlaps(after: string, start: number, end: number, expected: string) {
  const es = after.indexOf(expected);
  expect(es).toBeGreaterThanOrEqual(0);
  const ee = es + expected.length;
  const inter = Math.max(0, Math.min(end, ee) - Math.max(start, es));
  return inter >= 0.6 * (end - start) || inter >= 0.6 * (ee - es);
}

describe("anchorLexical", () => {
  it("01: full regeneration with rewording re-anchors via fuzzy matching", () => {
    const before = `## Error handling

The client retries on 429 and 5xx with exponential backoff.

Timeouts default to 30 seconds. You can override this per request.

Errors are logged to stderr in JSON format.
`;
    const after = `## Errors and retries

Transient failures (408, 429, and any 5xx) are retried automatically using
exponential backoff with jitter.

The default request timeout is 30 seconds, overridable on a per-call basis.

All errors are emitted to stderr as structured JSON.
`;
    const r1 = resolve(
      before,
      after,
      "retries on 429 and 5xx with exponential backoff",
    );
    expect(r1.status).not.toBe("orphaned");
    expect(
      overlaps(
        after,
        r1.start as number,
        r1.end as number,
        "retried automatically using\nexponential backoff with jitter",
      ),
    ).toBe(true);

    const r2 = resolve(before, after, "Timeouts default to 30 seconds");
    expect(r2.status).not.toBe("orphaned");
    expect(
      overlaps(
        after,
        r2.start as number,
        r2.end as number,
        "The default request timeout is 30 seconds",
      ),
    ).toBe(true);
  });

  it("02: terminology rename re-anchors, unchanged text anchors at 1.0", () => {
    const before = `## Storage

Each document is stored with a unique identifier. Documents larger than
one megabyte are rejected at the API boundary.

When a document is deleted, its revisions are retained for thirty days.
`;
    const after = `## Storage

Each artifact is stored with a unique identifier. Artifacts larger than
one megabyte are rejected at the API boundary.

When an artifact is deleted, its revisions are retained for thirty days.
`;
    const renamed = resolve(
      before,
      after,
      "Documents larger than\none megabyte are rejected",
    );
    expect(renamed.status).not.toBe("orphaned");
    expect(
      overlaps(
        after,
        renamed.start as number,
        renamed.end as number,
        "Artifacts larger than\none megabyte are rejected",
      ),
    ).toBe(true);

    const intact = resolve(
      before,
      after,
      "its revisions are retained for thirty days",
    );
    expect(intact.status).toBe("anchored");
    expect(intact.confidence).toBe(1);
  });

  it("03: section reorder anchors exactly despite a moved prefix window", () => {
    const before = `## Installation

Run \`npm install widget\` to add the package.

## Configuration

Create a \`widget.config.js\` at the project root.
`;
    const after = `## Configuration

Create a \`widget.config.js\` at the project root.

## Installation

Run \`npm install widget\` to add the package.
`;
    const r = resolve(
      before,
      after,
      "Run `npm install widget` to add the package",
    );
    expect(r.status).toBe("anchored");
    expect(r.confidence).toBe(1);
    expect(after.slice(r.start as number, r.end as number)).toBe(
      "Run `npm install widget` to add the package",
    );
  });

  it("05: genuinely deleted text orphans — never a false anchor", () => {
    const before = `## Legacy API

The v1 endpoints are deprecated but still functional until March.

The v2 endpoints are the supported path forward.

Migration guides are available in the docs directory.
`;
    const after = `## API

The v2 endpoints are the supported path forward.

Migration guides are available in the docs directory.
`;
    const gone = resolve(
      before,
      after,
      "The v1 endpoints are deprecated but still functional until March",
    );
    expect(gone.status).toBe("orphaned");
    expect(gone.confidence).toBeLessThan(ACCEPT);

    const kept = resolve(
      before,
      after,
      "Migration guides are available in the docs directory",
    );
    expect(kept.status).toBe("anchored");
  });

  it("08: duplicated phrase resolves to the occurrence nearest the old offset", () => {
    const before = `## Webhooks

Verify the signature before processing the payload.

## Callbacks

Callbacks are delivered at least once.
`;
    const after = `## Webhooks

Verify the signature before processing the payload. Reject any request
whose timestamp is older than five minutes.

## Callbacks

Callbacks are delivered at least once. Verify the signature before
processing the payload here as well.
`;
    const r = resolve(
      before,
      after,
      "Verify the signature before processing the payload",
    );
    expect(r.status).toBe("anchored");
    // First occurrence — the quote sat near the top of the old document.
    expect(r.start).toBe(after.indexOf("Verify the signature"));
  });

  it("10: heavy paraphrase orphans without embeddings (the lexical ceiling)", () => {
    const before = `## Caching

The cache layer sits in front of the database and is responsible for
absorbing read traffic that would otherwise hit Postgres directly. It uses
a least-recently-used eviction policy with a configurable maximum size.

Cache entries are invalidated whenever the underlying row is written, which
guarantees that readers never observe stale data after a write completes.
`;
    const after = `## Caching

An LRU cache absorbs read traffic ahead of Postgres. Size is configurable.

Writes invalidate the affected entries, so reads never go stale.
`;
    const r = resolve(
      before,
      after,
      "readers never observe stale data after a write completes",
    );
    // In the spike this scores ~0.36 lexically — must orphan, not mis-anchor.
    expect(r.status).toBe("orphaned");
  });

  it("12: reordered and reworded list items re-anchor", () => {
    const before = `## Guardrails

- Never commit secrets to the repository.
- Always run the test suite before pushing.
- Prefer small pull requests over large ones.
- Document any breaking change in the changelog.
`;
    const after = `## Guardrails

- Keep pull requests small and focused.
- Record every breaking change in the changelog.
- Secrets must never be committed to version control.
- Run the full test suite locally before you push.
`;
    const r = resolve(before, after, "Never commit secrets to the repository");
    expect(r.status).not.toBe("orphaned");
    expect(
      overlaps(
        after,
        r.start as number,
        r.end as number,
        "Secrets must never be committed to version control",
      ),
    ).toBe(true);
  });
});

describe("anchorLexical with a fresh selection (no context)", () => {
  it("uses the position hint to pick between duplicate passages", () => {
    const text = "Repeat line.\n\nmiddle\n\nRepeat line.\n";
    const sel = { quote: "Repeat line.", prefix: "", suffix: "" };
    expect(anchorLexical(sel, text, 0.05, null).start).toBe(0);
    expect(anchorLexical(sel, text, 0.95, null).start).toBe(
      text.lastIndexOf("Repeat line."),
    );
  });
});
