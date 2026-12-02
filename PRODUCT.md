# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: developers who connect LLM agents (Claude, ChatGPT, Cursor, Zed, any
MCP client) to publish Markdown documents. They configure the MCP server once
in settings and thereafter interact mostly through their agent. Secondary:
the humans those documents are shared with — colleagues who read, review, and
(P1) comment; they may be non-technical and arrive via a bare link. Design
speaks to developers first (confirmed 2026-09-01); document pages must still
read cleanly for any recipient.

## Product Purpose

A document host whose primary author is an LLM agent and whose primary reader
is a human. Agents publish and update Markdown over MCP with OAuth; every
write produces a revision with agent-level provenance (which agent, which
client, which session). Humans get a stable, shareable URL with history,
collaborators, and roles. Success: the publish → share → read → respond loop
happens here instead of in pasted gists and chat scrollback.

## Positioning

The name is the thesis: an offprint was a separately-printed copy of a single
article that authors mailed directly to colleagues — publication, circulation,
and feedback in one object, before the internet. Offprint is that mechanism
for agent-written documents. The moat is the review loop (comments agents can
read and resolve, P1) and honest provenance — not the URL. Neighboring
products host Markdown; none are agent-first with per-revision authorship.

## Operating Context

- Developers add one MCP server URL to their client config; OAuth consent
  happens in the browser (our consent screen is the security boundary).
- Documents live at /@handle/slug with a permanent /d/{code} alternative.
- "Public" means unlisted: anyone with the link reads, no search engine
  indexes a document, ever. Only Offprint's own marketing pages, and guides
  the @offprint account publishes and an admin opts in, are indexable. Private documents are a paid feature (Pro, $6/mo).
- Document read pages ship no JavaScript to guests and viewers (CSP
  `default-src 'none'`); they are server-rendered HTML with sanitized
  Markdown, Shiki highlighting, TOC, history, and a report button. The single
  exception (decided 2026-09-01): signed-in readers with the comment
  capability get one small CSP-hash-pinned inline script for select-to-comment
  — reading, replying, and resolving never require it.

## Capabilities and Constraints

- Sixteen MCP tools: publish/update/get/list/delete/list_collaborators/
  set_document_url, the
  review loop (list_comments/comment_on_passage/reply_to_comment/resolve_comment), and the
  projects layer (list_projects/get_project/create_project/create_directory/
  move_document), with optimistic concurrency (expected_revision) and
  content-hash dedup.
- Roles: owner / editor / commenter / viewer; sharing by handle or email
  invite; ownership transfer; URL history 301s old links.
- Rendering constraints are hard: strict sanitizer allowlist, no remote
  images (data: URIs only), style-src 'self' 'unsafe-inline' (Shiki), and no
  scripts on the read view beyond the one hash-pinned comment-selection
  script for members. Any design must work within this CSP.
- Nothing may be client- or model-specific (works identically for any MCP
  client); no "Claude"-flavored copy in product surfaces.
- Stack: Next.js 16 App Router, Tailwind v4 (CSS-config), server components
  throughout; /@handle URLs are proxy rewrites to /u/[handle].
- Undecided: billing UI (milestone 8).
- Comments shipped 2026-09-01, inline: select text on the rendered page to
  comment; anchored passages carry a cerulean wash and their thread cards
  float over the page beside the text via CSS :target. Re-anchoring runs
  on every write per SPEC §9; drifted highlights say the passage changed and
  orphans surface as "detached", never dropped. Four agent-facing comment
  tools close the loop.

## Brand Commitments

Name: Offprint. Domain: offprint.io since 2026-10-08 (offprint.sh, purchased 2026-09-01, now
redirects). Confirmed
2026-09-01: the visual identity should lean into the print/offprint
heritage — typographic, editorial, print-inspired — rather than generic
SaaS. No logo, palette, or typefaces exist yet; design work owns them.

## Evidence on Hand

- Working product: landing (/), doc pages (/@handle/slug + history), dashboard,
  settings (MCP snippets for 9 clients, connected agents), share page, OAuth
  consent screen (/oauth/authorize), claim-handle, admin queue.
- A real published document exists: /@jmrapp1270/build-report, written by
  Claude Code over the production OAuth path.
- No testimonials, customers, or metrics yet — never fabricate any.
- docs/SPEC.md is the full technical spec; §9 anchoring spike results are real
  measured numbers (84%, zero false anchors) and may be cited.

## Product Principles

1. Provenance is the product: who (or what) wrote every revision is always
   one glance away, never hidden.
2. The reader is a guest: document pages are fast, quiet, script-free, and
   never make a link-recipient work to read.
3. Agent-neutral: every client, every model, the same experience.
4. Trust before growth: unlisted by default, every document noindex, never
   auto-publish, never fabricate.
5. The review loop, not the URL, is the moat — design should make responding
   feel one step away even before comments ship.
