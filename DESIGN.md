---
name: Offprint
description: A living galley proof — agents write, humans read, and every mark names its author.
colors:
  paper: "#ffffff"
  ink: "#253031"
  ink-faint: "#5b696b"
  agent-ink: "#2978a0"
  agent-ink-press: "#1f5f80"
  human-ink: "#315659"
  highlight: "rgba(188, 171, 121, 0.45)"
  rule: "rgba(37, 48, 49, 0.16)"
  rule-strong: "rgba(37, 48, 49, 0.5)"
  paper-shade: "rgba(41, 120, 160, 0.07)"
typography:
  display:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "2.6rem"
    fontWeight: 500
    lineHeight: 1.12
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "1.875rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "1.25rem"
    fontWeight: 500
    lineHeight: 1.4
  body:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "1.06rem"
    fontWeight: 400
    lineHeight: 1.72
  label:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.72rem"
    fontWeight: 400
    letterSpacing: "0.14em"
  stamp:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 700
    letterSpacing: "0.12em"
  stamp-small:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.66rem"
    fontWeight: 700
    letterSpacing: "0.12em"
  stamp-tiny:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.58rem"
    fontWeight: 700
    letterSpacing: "0.12em"
  comment-action:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.62rem"
    fontWeight: 400
    letterSpacing: "0.14em"
  mark:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.68rem"
    fontWeight: 700
    letterSpacing: "0.1em"
  note:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.78rem"
    fontWeight: 400
    lineHeight: 1.5
  input:
    fontFamily: "Libre Franklin, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9rem"
    fontWeight: 400
  ui-small:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "0.95rem"
    fontWeight: 400
  margin-apparatus:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "0.85rem"
    fontWeight: 400
  prose-h1:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "1.85rem"
    fontWeight: 600
  prose-h2:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "1.45rem"
    fontWeight: 600
  prose-h3:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "1.15rem"
    fontWeight: 600
  code-block:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "0.86rem"
    lineHeight: 1.6
  plate-address:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "1.02rem"
rounded:
  none: "0px"
  hairline: "1px"
  mark: "2px"
  stamp: "3px"
  plate: "4px"
  pill: "999px"
spacing:
  gutter: "24px"
  row: "20px"
  section: "40px"
  page: "48px"
components:
  stamp:
    backgroundColor: "{colors.paper-shade}"
    textColor: "{colors.ink}"
    rounded: "{rounded.stamp}"
    padding: "0.6rem 1.2rem"
  stamp-agent:
    backgroundColor: "{colors.agent-ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.stamp}"
    padding: "0.6rem 1.2rem"
  stamp-agent-hover:
    backgroundColor: "{colors.agent-ink-press}"
    textColor: "{colors.paper}"
    rounded: "{rounded.stamp}"
    padding: "0.6rem 1.2rem"
  stamp-small:
    backgroundColor: "{colors.paper-shade}"
    textColor: "{colors.ink}"
    rounded: "{rounded.stamp}"
    padding: "0.35rem 0.7rem"
  mark-agent:
    backgroundColor: "transparent"
    textColor: "{colors.agent-ink}"
    rounded: "{rounded.mark}"
    padding: "0.1rem 0.45rem"
  mark-human:
    backgroundColor: "transparent"
    textColor: "{colors.human-ink}"
    rounded: "{rounded.mark}"
    padding: "0.1rem 0.45rem"
  ruled-input:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0.35rem 0.15rem"
  pencil-link:
    backgroundColor: "transparent"
    textColor: "{colors.human-ink}"
---

# Design System: Offprint

## Overview

**Creative North Star: "The Galley Proof"**

Every Offprint surface is a sheet of set matter in circulation: white stock, jet-black type, hairline column rules, and two inks marking it up — the machine's cerulean and the human's slate pencil. The system's one idea is that **provenance is pencil color** — cerulean is the agent's ink, slate is the human's — and every other decision (typewritten slug lines, letterpress-plate buttons, ruled-line inputs, hand-drawn SVG proof marks) exists to make that idea legible. The register shifts by mode — the landing persuades with a visibly marked-up galley, document pages read as quiet set matter, dashboards and settings operate as the composing room — but it is one sheet throughout, never a different product per page.

The world refuses the dev-tool dark-gradient hero and the cream literary default alike. It is flat ink on paper: no gradients, no glass, no shadows, no glyph icon fonts, no remote imagery. Depth comes from rules and tints; ornament comes from provenance itself (marks, imprint lines, revision records). Dark mode is not a second theme but the **photostat negative** of the same sheet — and photographic stock is cold: neutral silver ink on a blue-black ground, never a warm brown dark. The inks brighten to stay legible in the negative; the positive is clean white.

**Key Characteristics:**
- Paper ground, ink type, two pencil accents (agent red, human blue) — nothing else carries color.
- Two typographic hands: Literata sets the matter, Libre Franklin (the print shop's grotesque) runs the composing room. Monospace is not a voice — it appears only where content is literally code or a path, in the reader's system mono.
- Hairline rules structure everything; borders do the work shadows would.
- Buttons are letterpress plates (solid borderless fills, set square — no rotation); inputs are ruled lines, not boxes.
- Server-rendered throughout; document routes ship zero JavaScript, so every device must work as static HTML + CSS.

## Colors

One five-color case sets both prints: Jet Black #253031, Dark Slate #315659, Cerulean #2978a0, Sand #bcab79, Pale Sky #c6e0ff (user-supplied, 2026-09-01). The accents are authorship, not decoration.

### Primary
- **Machine Ink — Cerulean** (`--agent`, #2978a0; dark #57aad6): the agent's ink. Provenance marks for agent revisions ("Set by agent", "Rev 1 · Agent"), primary action stamps (Connect your agent), the circuit arrows, and the caret color. Cerulean never asks — it answers; questions belong to the pencil. Its press state is `--agent-press` (#1f5f80; dark #74bce2).
- **Pencil — Dark Slate** (`--human`, #315659; dark #8fb5bc): the human's pencil. Editor margin notes, links (`.pencil-link`, prose links), human provenance marks, input focus underlines, the focus-visible ring, and the hero's query underline.
- **Highlighter — Sand** (`--highlight`, rgba(188,171,121,0.45); dark 0.35): the reader's highlighter — text selection only. Sand fails contrast as text on white (2.3:1) by design of its role; it must never carry type.

### Neutral
- **White Stock** (`--paper`, #ffffff; dark #121317): the ground of every surface — a clean white positive in light, the cold photostat negative in dark. Never layered with elevated cards — one sheet per page.
- **Ink** (`--ink`, #1b1b1b; dark #e8eaee): all set matter and headings; the default stamp/border color.
- **Faint Ink** (`--ink-faint`, #666666; dark #9aa1ab): secondary prose, slug lines, list markers, table headers, de-emphasized apparatus.
- **Rule** (`--rule`, rgba(0,0,0,0.14); dark rgba(232,234,238,0.2)): hairline dividers — headers, sheet edges, list rows, h2 top rules.
- **Rule Strong** (`--rule-strong`, rgba(0,0,0,0.5); dark rgba(232,234,238,0.55)): input underlines, blockquote bars, hr, scrollbar thumb.
- **Paper Shade** (`--paper-shade`, rgba(0,0,0,0.04); dark rgba(232,234,238,0.07)): the only fill tint — inline code chips, code-snippet plates, stamp hover wash.

The direction contract sketched a red/blue pencil pair; the user replaced it with this five-color case on 2026-09-01, and the shipped values above are canonical.

### Named Rules
**The Two Inks Rule.** Cerulean is the machine's ink; slate is the human's pencil. Cerulean appears only on agent provenance and primary actions; slate only on human provenance, notes, and links. Sand is the reader's highlighter (selection only, never type); pale sky is ground/ink in the dark print and plate tint in the light. No accent may be used decoratively and no further accent may be introduced: a colored element is asserting who authored something.

**The Two Prints Rule.** One sheet, two prints: the white positive and the cold photostat negative, defined once per token via CSS `light-dark()` with `color-scheme` on `:root`. The viewer chooses through the footer ThemeSwitch — a switch whose knob position is pure CSS (`light-dark()`), so it shows the effective print even under auto; each half of the track is a plain form submit to `/theme` that sets a cookie, and an Auto reset appears only while an override exists, applied server-side as `data-theme` on `<html>` (no JavaScript; document routes ship none, and there is no flash). New styles must be written against the variables, never literal colors; any dark-only rule needs both selectors (`@media` + `:root:not([data-theme="light"])`, and `:root[data-theme="dark"]`).

## Typography

**Display/Body Font:** Literata (Georgia, serif fallback) — variable optical size, roman + italic.
**Label Font:** Libre Franklin (Helvetica Neue, Arial fallback) — variable, roman + italic. **Code:** the system mono stack (ui-monospace/SF Mono/Menlo), reserved strictly for code blocks, inline code, and literal paths/URLs/handles.

**Character:** A literary text face doing the reading, and the print shop's own grotesque doing the administration. Literata is warm and bookish at reading sizes and sharpens at display sizes via its optical axis; Libre Franklin (the Franklin Gothic lineage — the grotesque of American job printing) supplies the composing room's official voice: slugs, stamps, marks, notes, and metadata. Tracked-uppercase *monospace* labels are explicitly refused as the model-default costume; mono means code.

### Hierarchy
- **Display** (500, 2.6rem stepping to 3.75rem ≥640px, line-height 1.12, tracking tight): the landing headline only — set as typeset matter at display scale, marked up by the pencils.
- **Headline** (500, 1.875–2.25rem, tight leading, tracking tight): page titles (document title at 2.25rem, operate-surface titles at 1.875rem).
- **Title** (500, 1.25rem): section heads within a sheet ("Step 2 — Connect your agent", "Connected agents").
- **Body** (400, 1.06rem, line-height 1.72, max 68ch): rendered document prose (`.prose-doc`). UI body copy runs 0.95–1.125rem with relaxed leading and ~52–60ch measures, secondary copy in Faint Ink.
- **Label / Slug** (Libre Franklin 400, 0.72rem, letter-spacing 0.14em, UPPERCASE): the slug line — running heads, kicker-position metadata, table headers. `<strong>` inside a slug is 700 Ink. Marks use 700 at 0.68rem (0.1em tracking); stamps 700 at 0.8rem (0.12em tracking).

### Named Rules
**The Two Hands Rule.** Literata sets matter; Libre Franklin runs apparatus (slugs, stamps, marks, notes, metadata). The system mono stack renders code and literal paths only — data, never voice. No fourth family.

**The Slug Rule.** Uppercase monospace slug lines are the sheet's identity and metadata voice — they carry facts (route, revision, date, terms), set in Faint Ink, and drop to `normal-case tracking-normal` when carrying literal values like paths or sessions. They are never used as marketing eyebrows above headlines.

## Layout

One sheet per page, centered, with hairline rules doing all the structure:

- **Reading sheets**: the landing runs a wide sheet at `max-width: 80rem` (max-w-7xl) so the galley fills the desk; document pages read at `max-width: 64rem` (max-w-5xl). Both keep 24px side gutters (px-6). On large screens the sheet splits into a two-column grid — matter at `1fr`, a **margin apparatus rail** of 14–15rem (`lg:grid-cols-[1fr_14rem]`) carrying contents, circulation, proof marks, and margin notes. The rail is `sticky top-10` on document pages and folds under the matter (or inline, for provenance) below `lg`.
- **Operate sheets** (dashboard, project pages, settings): `max-width: 80rem` (max-w-7xl), flush with the running head's rails, splitting at `lg` into the same matter + apparatus grid as document pages — `lg:grid-cols-[1fr_15rem]`, the rail `.margin-rail` behind a left hairline (`lg:border-l lg:border-rule lg:pl-6`), folding under the matter below `lg`. The rail is the composing room's **day sheet**: slug-labelled fact groups (usage meters, totals, account, the page's actions) — live apparatus, never navigation. Rail and section labels use plain words ("Today's usage", "Totals", "Project details", "Your role", "Actions"), never print-shop jargon — the trade vocabulary lives in the visual system (stamps, marks, rules), not in labels a reader must decode (user decision 2026-09-02). Focused task sheets (share pages, claim-handle, OAuth consent, history) stay `max-width: 48rem` single column: one task, one column.
- **Running head:** every page opens with a slug-line header — `flex items-baseline justify-between`, `border-b border-rule`, py-4 — that is simultaneously the identity strip and the nav.
- **Vertical rhythm:** page body py-12 (48px); sections divided by `border-rule` with py-8/py-10; list rows py-4/py-5 with `border-b border-rule first:border-t`. Rows of a record are ruled lines on the sheet, never cards.
- **The `.sheet` band:** a full-width strip bounded by top and bottom hairlines, used for the numbered galley takes (a 3-across ruled grid on md+, stacking below).
- **Density:** generous at reading surfaces, tighter in apparatus (0.78–0.85rem mono lists at 1.5 leading).

**The Ruled Grid Rule.** Structure is expressed with hairline `--rule` borders — between rows, columns, and sections — never with background-color panels, cards, or gaps alone.

## Elevation & Depth

Strictly flat: **no box-shadows anywhere, no gradients, no glass, no layered surfaces.** Depth is conveyed three ways: hairline rules (structure), the Paper Shade tint (inset plates for code and hover washes), and physical press transforms (stamps translate down 1–2px on hover/active, as if pressed into the paper). Focus is a 2px Human Blue outline offset 2px.

**The Flat Ink Rule.** Everything on the sheet is ink at one depth. If an element needs emphasis, give it a border, a tint, or a pencil color — never a shadow or gradient.

## Shapes

Near-square geometry, set square. Radii are token-small: 0 (inputs, plates' contents), 2px (marks), 3px (buttons, inline code), 4px (code plates). Buttons are solid borderless fills; borders belong to marks (1.5px `currentColor`) and to structure (1px hairlines). Stamps and marks sit square — no resting rotation anywhere (decided 2026-09-02); the hand lives in the drawn strokes, not in tilt. The stamped-on entrance animation may pass through a slight rotation but always settles at 0°. Hand-drawn authored SVG strokes (round caps, 2–3.5px width, `currentColor` or pencil vars) supply all iconography: CrossMark, TickMark, ArrowMark, plus the landing's PencilLoop and LeaderLine.

**The One Hand Rule.** All marks and icons are authored SVG strokes in the same hand — round-capped, slightly imperfect curves. No icon fonts, no imported icon packs, no emoji.

## Components

### Buttons (Plates)
- **Character:** letterpress plates — the inked block itself, not its outline. Solid flat fills, no borders (decided 2026-09-02, replacing the bordered rubber stamp).
- **Shape:** no border, 3px radius, no rotation; Libre Franklin 700, 0.8rem, 0.12em tracking, uppercase; padding 0.6rem 1.2rem.
- **Primary (`.stamp-agent`):** solid Cerulean fill with Paper text; hover deepens to `--agent-press` and drops 1px. Reserved for the primary act on a sheet (connect, publish, approve).
- **Default (`.stamp`):** Paper Shade tint with Ink text; hover deepens the tint (14% ink) and drops 1px. Active drops 2px and scales 0.99. Disabled: 45% opacity, no transform.
- **Small (`.stamp-small`):** 0.66rem, 0.35rem 0.7rem padding — inline row actions ("Rename", "Revoke"). **Tiny (`.stamp-tiny`):** comment-card scale. `.stamp-flat` is a legacy no-op (plates are always flat now).
- The floating `.comment-trigger` keeps a 1.5px Rule Strong hairline — floating over set matter it needs the card edge plates no longer carry.

### Marks (provenance chips)
- **Style (`.mark`):** bordered mono chip — 1.5px `currentColor`, 2px radius, 0.68rem 700 uppercase, no rotation.
- **Variants:** `.mark-agent` (Agent Red: "Set by agent", "Rev N · Agent") and `.mark-human` (Human Blue: "Set by hand", "Human"). These are the system's core semantic component; they only ever state authorship.

### Inputs / Fields (Ruled lines)
- **Style (`.ruled-input`):** a line on the paper — transparent background, no border except a 2px Rule Strong bottom border, 0 radius, Courier Prime 0.9rem.
- **Focus:** underline turns Human Blue (no outline). Placeholder: Faint Ink at 70%.
- Applies to `<select>` too (with pointer cursor). No boxed fields exist anywhere in the build.

### Links (Pencil)
- **Style (`.pencil-link` / prose links):** Human Blue with a 1.5px underline offset 0.22em; underline at 55% tint at rest, full Human Blue on hover. Slug-line nav links are the exception: faint ink darkening to Ink on hover, no underline.

### Navigation (Running head)
- The slug-line header is the nav, rendered by one shared component (`TopBar`, `app/components/top-bar.tsx`). The left slot names where the sheet sits (wordmark or breadcrumbs); the right corner is static on every page: Dashboard / Settings when signed in, Sign in / Sign up when signed out, with the active page set in Ink (`aria-current="page"`). Page facts (`Rev N · history`, `@handle`, `N open`) may precede the links via the `context` slot but never replace them. No menus.

### Ledgers (ruled record tables)
- **Style (`.ledger`):** slug-line column headers, baseline-aligned cells on hairline rules, tabular numerals via `td.num`, last column right-aligned. Rows under the hand take the Paper Shade wash (`tbody tr:hover td`) — flat, no elevation.
- The dashboard runs three: Projects, **Recent revisions** (the latest revisions across reachable documents, each carrying its author's mark and client name — provenance leads the page), and Shared with you.

### Day-sheet meters
- **Style (`.meter`):** a 3px Rule track with an Ink fill span, width set from usage. Quota is a fact of the sheet, not a status display — the fill stays Ink, never a pencil color, and there are no thresholds or warning states.

### Code plates
- Inline code: Paper Shade chip, 3px radius, 0.88em mono. Blocks: 1px Rule border, 4px radius, 1em 1.2em padding, 0.86rem; setup snippets use a Paper Shade fill instead. Shiki dual-theme (inline light styles, `--shiki-dark` variables swapped in dark).

### The Marking-Up (signature motion)
- Proof marks draw themselves on load (`draw-mark`, stroke-dashoffset, 700ms), stamps press on (`stamp-down`, 420ms, overshooting scale 1.35→1 and settling flat at 0°), notes slide in (`note-in`, 500ms), all on staggered `--mark-delay`s with ease `cubic-bezier(0.2, 0, 0.2, 1)`. Interaction transitions run 120ms. `prefers-reduced-motion` collapses everything to its final visible state — marks are content, never motion-gated.

## Do's and Don'ts

### Do:
- **Do** obey the Two Pencils Rule: Agent Red (#c42b1c) only for agent provenance and primary actions; Human Blue (#2847b8) only for human provenance, notes, links, focus, and selection.
- **Do** build every new surface on the same skeleton: a full-width running head and footer (both 80rem, matching rails on every page), ruled sections, a reading sheet (80rem landing / 64rem document) or 48rem operate sheet inside them, 24px gutters.
- **Do** write all color against the `:root` custom properties so both prints come free; theme overrides ride the `data-theme` attribute, never a class or client script.
- **Do** use stamps for actions, ruled lines for inputs, marks for authorship, and hairline rules for structure — the vocabulary is complete; compose it rather than inventing parallel components.
- **Do** keep document routes pure server-rendered HTML + CSS: no client components, no scripts, no remote images (strict CSP: `default-src 'none'`; `style-src` inline exists solely for Shiki's highlighting).
- **Do** give every animated proof mark a reduced-motion fallback that lands it fully visible.

### Don't:
- **Don't** use shadows, gradients, glass, or elevated card surfaces — the sheet is flat ink (Flat Ink Rule).
- **Don't** introduce a third accent color, a third typeface, or the system UI stack.
- **Don't** use icon fonts, icon packages, or emoji; author SVG strokes in the existing hand (One Hand Rule).
- **Don't** box an input or round a corner past 4px; fields are ruled lines, geometry stays near-square.
- **Don't** color anything red or blue that isn't a claim of authorship or its direct action/link role.
- **Don't** repurpose slug lines as decorative eyebrows — they carry sheet facts only (Slug Rule).
