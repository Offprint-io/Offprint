# Directory listings

How a project's contents are ordered and what each row shows. One behaviour, three
consumers — the project browser, the MCP `get_project` tool, and the dashboard — so the
rules live here rather than being rediscovered in each.

## Where the order is decided

Two places, and both have to agree:

| | File | What it does |
|---|---|---|
| Server | `lib/projects.ts` — `getProjectTree` | `orderBy(desc(documents.updatedAt), desc(documents.id))` for documents; `orderBy(asc(directories.depth), asc(directories.name))` for directories. |
| Client | `app/(app)/projects/[id]/browser.tsx` — the `docsOf` / `childDirsOf` memos | Re-sorts each container, because the browser lets the reader change the order without a round-trip. |

The comparators the client uses are in `lib/listing-sort.ts`, written once and unit-tested
in `lib/listing-sort.test.ts`. **Changing one side alone changes nothing the reader sees:**
the client sort runs last, so a fixed query with an unfixed memo is invisible, and a fixed
memo with an unfixed query reshuffles on first paint.

## Documents: newest modified first

A project is a working set, not an archive. The page you touched this morning is the one
you came back for, so the default is `modified` descending.

"Modified" is `documents.updated_at`. That column is bumped **only** by `createRevision`
(`lib/documents.ts`) — in the same `db.batch` as the `revisions` insert — and by nothing
else: not a move between directories, not a slug change, not a review-state transition, not
a soft delete. So it *is* the head revision's timestamp, which is the date a reader
recognises, and reading it costs no join.

Ties break on `id`, descending. Agents publish in batches and several documents can land on
the same `updated_at`; without the tiebreak the order is partial, the server and client can
disagree, and rows swap under the cursor. The same tiebreak is used by the cursor pagination
in `lib/documents.ts` (`listDocumentsFor`).

## Directories: alphabetical, always

Folders are structure, not a feed, and a date sort has nothing to say about where one
belongs. They sort by `depth` then `name`, ascending, and they are always listed above the
documents in the same container.

The one exception: under an **explicit name sort**, folders follow the direction, because
reversing them is plainly what was asked for. Under either date direction they stay A–Z.
See `compareDirs` in `lib/listing-sort.ts`.

## What a row shows

The browser's ledger has four columns:

| Column | Documents | Directories |
|---|---|---|
| Name | title, linking to the document | name, linking to `?dir=<id>` |
| Contents | `rev <n> · <visibility>` | `<n> docs · <m> dirs` (docs counted recursively) |
| Modified | `relativeTime(updated_at)` | the newest document anywhere inside, or `—` when empty |
| *(actions)* | settings, delete | settings, delete |

A folder's Modified cell is a roll-up: the newest document within it, recursively. It
borrows that document's already-rendered label rather than formatting a date client-side.

**Date labels are rendered on the server** (`app/(app)/projects/[id]/page.tsx`, via
`relativeTime` from `app/components/format.ts`). `BrowserDoc` carries both `updatedAt`
(epoch ms, for sorting) and `updatedLabel` (the string). Formatting in the browser instead
would measure "3h ago" against the visitor's clock, not the one that wrote the timestamp,
and mismatch on hydration.

## Changing the order

`Name` and `Modified` are buttons in the `<thead>`. Clicking the active column reverses it;
clicking the other opens it in the direction that column is read in — newest first for
dates, A–Z for names (`nextSort`).

The sort is **client-side only**. The choice is recorded in `?sort=` with
`window.history.replaceState` — not `router.replace`, which would re-run the page and
re-fetch the tree for a reorder already done, and not `pushState`, because a sort preference
is not a place to go Back to. Every link the browser renders (folder rows, breadcrumbs) and
the `back_to` the slips return to carry `?sort=` forward, so walking into a folder or
renaming something keeps the order.

Accepted values are `modified-desc`, `modified-asc`, `title-asc`, `title-desc`. The default
(`modified-desc`) is written as the *absence* of the param, so a plain `/projects/:id` link
is never rewritten into a longer one meaning the same thing. Anything unrecognised falls
back to the default rather than 404ing: listing order is a preference, not a location.

`aria-sort` on the `<th>` carries the state; the button's accessible name stays the bare
column name so table semantics are unchanged.

## MCP

`get_project` (`lib/mcp/tools.ts`) returns the same tree, so an agent also sees documents
newest-first, and each one already carries `updated_at`. There is no `sort` input — the
order is the server's default and an agent that wants another can sort what it got.
