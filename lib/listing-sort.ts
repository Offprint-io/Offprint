// The order a project's contents are listed in, shared by the server query
// that fetches them (lib/projects.ts getProjectTree) and the client browser
// that re-sorts them (app/(app)/projects/[id]/browser.tsx). Both must agree or
// the first paint reshuffles under the reader's eye, so the comparators live
// here rather than being written twice.
//
// Documents sort by modified date, newest first, by default: a project is a
// working set, and the page you touched this morning is the one you want.
// Folders keep their alphabetical order — they are a structure, not a feed —
// and follow the direction only under an explicit name sort, where reversing
// them is plainly what was asked for.

export type SortBy = "modified" | "title";
export type SortDir = "asc" | "desc";
export type Sort = { by: SortBy; dir: SortDir };

export const DEFAULT_SORT: Sort = { by: "modified", dir: "desc" };

// A Map, not an object literal: the key comes straight off the query string,
// and a plain object would answer "toString" or "__proto__" with something
// inherited and truthy.
const SORTS = new Map<string, Sort>([
  ["modified-desc", { by: "modified", dir: "desc" }],
  ["modified-asc", { by: "modified", dir: "asc" }],
  ["title-asc", { by: "title", dir: "asc" }],
  ["title-desc", { by: "title", dir: "desc" }],
]);

/** An unrecognised or absent value is the default: listing order is a
 *  preference, so a stale or hand-edited ?sort= must never be an error. */
export function parseSort(raw: string | null | undefined): Sort {
  return (raw ? SORTS.get(raw) : undefined) ?? DEFAULT_SORT;
}

/** The URL form, or null for the default — so a plain /projects/:id link is
 *  never rewritten into a longer one that means exactly the same thing. */
export function sortParam(sort: Sort): string | null {
  const key = `${sort.by}-${sort.dir}`;
  return key === `${DEFAULT_SORT.by}-${DEFAULT_SORT.dir}` ? null : key;
}

/** Clicking a column: reverse it if it is already the sort, otherwise open it
 *  in the direction that column is read in — newest first for dates, A–Z for
 *  names. */
export function nextSort(current: Sort, by: SortBy): Sort {
  if (current.by === by) {
    return { by, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { by, dir: by === "title" ? "asc" : "desc" };
}

/** updatedAt is epoch ms (the head revision's timestamp). */
export type SortableDoc = { id: string; title: string; updatedAt: number };

export function compareDocs(
  sort: Sort,
): (a: SortableDoc, b: SortableDoc) => number {
  const sign = sort.dir === "desc" ? -1 : 1;
  // The id tiebreak matches the server's `desc(documents.id)`, making the
  // order total: equal timestamps (a batch publish) can't swap between paints.
  const ascending =
    sort.by === "title"
      ? (a: SortableDoc, b: SortableDoc) => a.title.localeCompare(b.title)
      : (a: SortableDoc, b: SortableDoc) =>
          a.updatedAt - b.updatedAt || a.id.localeCompare(b.id);
  return (a, b) => sign * ascending(a, b);
}

export type SortableDir = { name: string };

export function compareDirs(
  sort: Sort,
): (a: SortableDir, b: SortableDir) => number {
  const sign = sort.by === "title" && sort.dir === "desc" ? -1 : 1;
  return (a, b) => sign * a.name.localeCompare(b.name);
}
