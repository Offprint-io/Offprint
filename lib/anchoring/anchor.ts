// Comment re-anchoring (SPEC §9) — TypeScript port of the `words` strategy
// validated by the milestone-0 spike (an internal experiment;
// 84% overall at accept=0.60, zero wrong spans, zero false anchors).
//
// Tiers, in order:
//   1. Exact match on prefix+quote+suffix            → anchored, 1.0
//   2. Exact match on quote, nearest previous offset → anchored, 1.0
//   3. Fuzzy: max(char similarity, content-word containment) over candidate
//      spans, heading used ONLY to narrow the search window (structural
//      anchoring produced false anchors in the spike — never anchor on it)
//   4. Embedding fallback for the residual (embeddings.ts; skipped when no
//      provider is configured)
//   5. Orphan — never silently dropped.

import { embedTexts } from "./embeddings";

export const ACCEPT = 0.6; // spike: accuracy plateaued at 0.50–0.60
export const CONFIDENT = 0.85; // below this: `drifted`, UI says "text changed"
export const CONTEXT = 48; // prefix/suffix capture window, chars
const EMBED_ACCEPT = 0.75; // tier 4 — unvalidated by the spike, conservative
const EMBED_CANDIDATES = 10;

export type AnchorStatus = "anchored" | "drifted" | "orphaned";

export type AnchorSelector = {
  quote: string;
  prefix: string;
  suffix: string;
};

export type AnchorResult = {
  status: AnchorStatus;
  // Span in the new content when status is anchored/drifted; null when orphaned.
  start: number | null;
  end: number | null;
  confidence: number;
};

// ----------------------------------------------------------------- helpers --

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

// Ratcliff–Obershelp similarity — equivalent to Python difflib's
// SequenceMatcher.ratio() with autojunk disabled: total matched characters
// via recursive longest-common-substring, doubled over the combined length.
function matchedChars(a: string, b: string): number {
  let total = 0;
  const stack: Array<[number, number, number, number]> = [
    [0, a.length, 0, b.length],
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    const [alo, ahi, blo, bhi] = frame;
    if (alo >= ahi || blo >= bhi) continue;
    // Longest common substring via a rolling DP row.
    const bw = bhi - blo;
    let prev = new Int32Array(bw + 1);
    let curr = new Int32Array(bw + 1);
    let size = 0;
    let bestA = alo;
    let bestB = blo;
    for (let i = alo; i < ahi; i++) {
      const ca = a.charCodeAt(i);
      for (let j = blo; j < bhi; j++) {
        if (ca === b.charCodeAt(j)) {
          const len = prev[j - blo] + 1;
          curr[j - blo + 1] = len;
          if (len > size) {
            size = len;
            bestA = i - len + 1;
            bestB = j - len + 1;
          }
        } else {
          curr[j - blo + 1] = 0;
        }
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
      curr.fill(0);
    }
    if (size > 0) {
      total += size;
      stack.push([alo, bestA, blo, bestB]);
      stack.push([bestA + size, ahi, bestB + size, bhi]);
    }
  }
  return total;
}

function similarity(a: string, b: string): number {
  const na = norm(a);
  const nb = norm(b);
  if (na.length + nb.length === 0) return 1;
  return (2 * matchedChars(na, nb)) / (na.length + nb.length);
}

// Cheap upper bound on similarity() (difflib's quick_ratio): character
// multiset intersection. Lets tier 3 skip the O(n·m) DP on hopeless spans.
// ASCII counts live in a flat array; anything above 255 falls into a Map.
type CharFreq = { ascii: Int32Array; rest: Map<number, number> };

function charFreq(s: string): CharFreq {
  const ascii = new Int32Array(256);
  const rest = new Map<number, number>();
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 256) ascii[code]++;
    else rest.set(code, (rest.get(code) ?? 0) + 1);
  }
  return { ascii, rest };
}

function similarityUpperBound(
  quoteFreq: CharFreq,
  quoteLen: number,
  normCand: string,
): number {
  if (quoteLen + normCand.length === 0) return 1;
  const avail = quoteFreq.ascii.slice();
  let restUsed: Map<number, number> | null = null;
  let matches = 0;
  for (let i = 0; i < normCand.length; i++) {
    const code = normCand.charCodeAt(i);
    if (code < 256) {
      if (avail[code] > 0) {
        avail[code]--;
        matches++;
      }
    } else {
      const cap = quoteFreq.rest.get(code) ?? 0;
      if (cap > 0) {
        restUsed ??= new Map();
        const used = restUsed.get(code) ?? 0;
        if (used < cap) {
          restUsed.set(code, used + 1);
          matches++;
        }
      }
    }
  }
  return (2 * matches) / (quoteLen + normCand.length);
}

// Content-word containment — the spike's decisive addition (72% → 80%):
// character similarity is inflated by shared function words; word overlap
// tracks meaning.
const STOP = new Set(
  (
    "a an the is are was were be been being of to in on at by for with and or " +
    "not no any as it its this that these those you your they them from can " +
    "will would should must if when then than there here into per via"
  ).split(" "),
);

function contentWords(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of norm(s).match(/[a-z0-9]+/g) ?? []) {
    if (w.length > 1 && !STOP.has(w)) out.add(w);
  }
  return out;
}

function wordContainment(quoteWords: Set<string>, cand: string): number {
  if (quoteWords.size === 0) return 0;
  const cw = contentWords(cand);
  let hit = 0;
  for (const w of quoteWords) {
    if (cw.has(w)) hit++;
  }
  return hit / quoteWords.size;
}

// Candidate spans at several granularities: lines, paragraphs, sentences,
// and sliding character windows sized to the quote (spike parity).
function spans(text: string, targetLen: number): Array<[number, number]> {
  const seen = new Set<number>();
  const out: Array<[number, number]> = [];
  const add = (s: number, e: number) => {
    const key = s * 2_000_003 + e;
    if (!seen.has(key)) {
      seen.add(key);
      out.push([s, e]);
    }
  };
  for (const m of text.matchAll(/[^\n]+/g)) {
    add(m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(/[\s\S]+?(?:\n\s*\n|$)/g)) {
    if (m[0].length > 0) add(m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(/[^.!?\n]+[.!?]?/g)) {
    if (m[0].trim()) add(m.index, m.index + m[0].length);
  }
  const step = Math.max(8, Math.floor(targetLen / 4));
  const last = Math.max(1, text.length - targetLen + 1);
  for (let start = 0; start < last; start += step) {
    add(start, Math.min(text.length, start + targetLen));
    add(start, Math.min(text.length, start + Math.floor(targetLen * 1.6)));
  }
  out.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  return out;
}

export type HeadingSection = { title: string; start: number; end: number };

// ATX headings with their section body ranges — used ONLY to narrow the tier-3
// search window, never as the anchor itself.
export function headingSections(text: string): HeadingSection[] {
  const marks: Array<{ title: string; lineStart: number; bodyStart: number }> =
    [];
  for (const m of text.matchAll(/^#{1,6}[ \t]+(.+)$/gm)) {
    marks.push({
      title: m[1].trim(),
      lineStart: m.index,
      bodyStart: m.index + m[0].length,
    });
  }
  return marks.map((mark, i) => ({
    title: mark.title,
    start: mark.bodyStart,
    end: i + 1 < marks.length ? marks[i + 1].lineStart : text.length,
  }));
}

export function headingAt(text: string, offset: number): string | null {
  let found: string | null = null;
  for (const h of headingSections(text)) {
    if (h.start <= offset && offset < h.end) found = h.title;
  }
  return found;
}

// Best candidate span for the quote within text[lo:hi], scored as
// max(char similarity, content-word containment). First-best wins ties, spans
// in ascending order — matching the spike's iteration order. The DP similarity
// only runs on spans whose exact upper bounds could beat the current best,
// which is what keeps a full orphan scan on a large document affordable.
function bestCombined(
  text: string,
  quote: string,
  lo: number,
  hi: number,
): { start: number; end: number; score: number } | null {
  const window = text.slice(lo, hi);
  if (!window.trim()) return null;
  const nq = norm(quote);
  const nqFreq = charFreq(nq);
  const quoteWords = contentWords(quote);

  // Positions of the quote's content words in the window, so containment for
  // any span is a handful of binary searches instead of re-tokenizing it.
  const wordSpans = new Map<string, Array<[number, number]>>();
  for (const m of window.toLowerCase().matchAll(/[a-z0-9]+/g)) {
    if (quoteWords.has(m[0])) {
      let list = wordSpans.get(m[0]);
      if (!list) {
        list = [];
        wordSpans.set(m[0], list);
      }
      list.push([m.index, m.index + m[0].length]);
    }
  }
  const containmentIn = (s: number, e: number): number => {
    if (quoteWords.size === 0) return 0;
    let hit = 0;
    for (const positions of wordSpans.values()) {
      let lop = 0;
      let hip = positions.length;
      while (lop < hip) {
        const mid = (lop + hip) >> 1;
        if (positions[mid][0] < s) lop = mid + 1;
        else hip = mid;
      }
      if (lop < positions.length && positions[lop][1] <= e) hit++;
    }
    return hit / quoteWords.size;
  };

  let best: { start: number; end: number; score: number } | null = null;
  for (const [s, e] of spans(window, quote.length)) {
    const cand = window.slice(s, e);
    if (!cand.trim()) continue;
    const containment = containmentIn(s, e);
    const nc = norm(cand);
    const lengthBound =
      (2 * Math.min(nq.length, nc.length)) / Math.max(1, nq.length + nc.length);
    let simUpper = lengthBound;
    if (simUpper > containment && (!best || simUpper > best.score + 1e-9)) {
      simUpper = similarityUpperBound(nqFreq, nq.length, nc);
    }
    // Skip candidates that cannot beat the current best even in the best case.
    if (best && Math.max(containment, simUpper) <= best.score + 1e-9) continue;
    let score = containment;
    // The exact DP similarity only runs when it could change a DECISION: the
    // candidate's upper bound reaches ACCEPT (or the current best, once that
    // is higher). Below that the outcome is orphan/containment-scored either
    // way — only the diagnostic confidence on an orphan can read slightly low.
    const dpFloor = Math.max(best?.score ?? 0, ACCEPT - 1e-9);
    if (simUpper > containment && simUpper > dpFloor) {
      score = Math.max(containment, similarity(quote, cand));
    }
    if (!best || score > best.score + 1e-9) {
      best = { start: lo + s, end: lo + e, score };
    }
  }
  return best;
}

// -------------------------------------------------------------------- tiers --

export function anchorLexical(
  anchor: AnchorSelector,
  newContent: string,
  // Relative position (0–1) of the anchor in the previous content — the
  // tier-2 disambiguator and nothing more.
  relHint: number,
  // Section title the anchor sat under in the previous content, for window
  // narrowing. Null when unknown (e.g. the anchor was orphaned).
  heading: string | null,
): AnchorResult {
  const { quote, prefix, suffix } = anchor;

  // Tier 1 — the whole selection with context survives verbatim.
  // With no context at all (a fresh selection) the probe is just the quote,
  // which would always take the first occurrence — leave that to tier 2 so
  // the position hint can pick between duplicates.
  const probe = prefix + quote + suffix;
  const exact = prefix || suffix ? newContent.indexOf(probe) : -1;
  if (exact >= 0) {
    const start = exact + prefix.length;
    return {
      status: "anchored",
      start,
      end: start + quote.length,
      confidence: 1,
    };
  }

  // Tier 2 — the quote survives; nearest occurrence to the old position wins.
  const hits: number[] = [];
  for (
    let i = newContent.indexOf(quote);
    i >= 0;
    i = newContent.indexOf(quote, i + 1)
  ) {
    hits.push(i);
  }
  if (hits.length > 0) {
    const len = Math.max(1, newContent.length);
    let best = hits[0];
    for (const h of hits) {
      if (Math.abs(h / len - relHint) < Math.abs(best / len - relHint))
        best = h;
    }
    return {
      status: "anchored",
      start: best,
      end: best + quote.length,
      confidence: 1,
    };
  }

  // Tier 3 — fuzzy, heading-narrowed first, then global.
  let windowLo = 0;
  let windowHi = newContent.length;
  if (heading) {
    let bestSection: HeadingSection | null = null;
    let bestScore = 0;
    for (const h of headingSections(newContent)) {
      const sc = similarity(heading, h.title);
      if (sc > bestScore) {
        bestSection = h;
        bestScore = sc;
      }
    }
    if (bestSection && bestScore >= 0.5) {
      windowLo = bestSection.start;
      windowHi = bestSection.end;
    }
  }

  const passes: Array<[number, number]> =
    windowLo === 0 && windowHi === newContent.length
      ? [[0, newContent.length]]
      : [
          [windowLo, windowHi],
          [0, newContent.length],
        ];
  let fallbackScore = 0;
  for (const [lo, hi] of passes) {
    const r = bestCombined(newContent, quote, lo, hi);
    if (r) {
      fallbackScore = Math.max(fallbackScore, r.score);
      if (r.score >= ACCEPT) {
        return {
          status: r.score >= CONFIDENT ? "anchored" : "drifted",
          start: r.start,
          end: r.end,
          confidence: r.score,
        };
      }
    }
  }
  return {
    status: "orphaned",
    start: null,
    end: null,
    confidence: fallbackScore,
  };
}

// Tier 4 — embeddings over the residual only (spike: synonym and
// abbreviation substitution is exactly what lexical matching provably cannot
// resolve, and no threshold separates it from deletion). A semantic match is
// always reported as `drifted`: the text changed by definition, and the UI
// must say so.
async function anchorSemantic(
  quote: string,
  newContent: string,
): Promise<AnchorResult | null> {
  const paragraphs: Array<[number, number]> = [];
  for (const m of newContent.matchAll(/[\s\S]+?(?:\n\s*\n|$)/g)) {
    if (m[0].trim()) paragraphs.push([m.index, m.index + m[0].length]);
  }
  if (paragraphs.length === 0) return null;

  const quoteWords = contentWords(quote);
  const ranked = paragraphs
    .map(([s, e]) => ({
      s,
      e,
      pre: wordContainment(quoteWords, newContent.slice(s, e)),
    }))
    .sort((a, b) => b.pre - a.pre)
    .slice(0, EMBED_CANDIDATES);

  const vectors = await embedTexts([
    quote,
    ...ranked.map((c) => newContent.slice(c.s, c.e)),
  ]);
  if (!vectors) return null;

  const [qv, ...cvs] = vectors;
  let best: { s: number; e: number; cos: number } | null = null;
  for (let i = 0; i < cvs.length; i++) {
    const cos = cosine(qv, cvs[i]);
    if (!best || cos > best.cos) best = { s: ranked[i].s, e: ranked[i].e, cos };
  }
  if (best && best.cos >= EMBED_ACCEPT) {
    return {
      status: "drifted",
      start: best.s,
      end: best.e,
      confidence: best.cos,
    };
  }
  return null;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

// The full pipeline for one anchor against new content.
export async function anchorQuote(
  anchor: AnchorSelector,
  newContent: string,
  relHint: number,
  heading: string | null,
): Promise<AnchorResult> {
  const lexical = anchorLexical(anchor, newContent, relHint, heading);
  if (lexical.status !== "orphaned") return lexical;
  const semantic = await anchorSemantic(anchor.quote, newContent).catch(
    () => null,
  );
  return semantic ?? lexical;
}
