// The listing order, which the server query and the client browser both have
// to produce identically. Needs no database.
import { describe, expect, it } from "vitest";
import {
  compareDirs,
  compareDocs,
  DEFAULT_SORT,
  nextSort,
  parseSort,
  type SortableDoc,
  sortParam,
} from "@/lib/listing-sort";

const doc = (id: string, title: string, updatedAt: number): SortableDoc => ({
  id,
  title,
  updatedAt,
});

const titles = (docs: SortableDoc[]) => docs.map((d) => d.title);

describe("listing sort", () => {
  it("defaults to newest modified first", () => {
    expect(DEFAULT_SORT).toEqual({ by: "modified", dir: "desc" });
  });

  it("parses the four orders and falls back to the default", () => {
    expect(parseSort("title-asc")).toEqual({ by: "title", dir: "asc" });
    expect(parseSort("title-desc")).toEqual({ by: "title", dir: "desc" });
    expect(parseSort("modified-asc")).toEqual({ by: "modified", dir: "asc" });
    expect(parseSort("modified-desc")).toEqual(DEFAULT_SORT);
    // Absent, stale, hand-edited, and prototype-pollution attempts all land on
    // the default rather than throwing — order is a preference, not a location.
    for (const raw of [
      undefined,
      null,
      "",
      "sideways",
      "toString",
      "__proto__",
    ])
      expect(parseSort(raw)).toEqual(DEFAULT_SORT);
  });

  it("round-trips through the URL, omitting the default", () => {
    expect(sortParam(DEFAULT_SORT)).toBeNull();
    for (const raw of ["title-asc", "title-desc", "modified-asc"]) {
      expect(sortParam(parseSort(raw))).toBe(raw);
    }
  });

  it("opens a new column in its own reading direction, then reverses", () => {
    // Dates open newest-first, names A–Z.
    expect(nextSort({ by: "title", dir: "asc" }, "modified")).toEqual({
      by: "modified",
      dir: "desc",
    });
    expect(nextSort({ by: "modified", dir: "desc" }, "title")).toEqual({
      by: "title",
      dir: "asc",
    });
    // Clicking the active column reverses it, and twice returns you home.
    const once = nextSort(DEFAULT_SORT, "modified");
    expect(once).toEqual({ by: "modified", dir: "asc" });
    expect(nextSort(once, "modified")).toEqual(DEFAULT_SORT);
  });

  it("sorts documents by modified date, newest first by default", () => {
    const docs = [
      doc("a", "Oldest", 1_000),
      doc("b", "Newest", 3_000),
      doc("c", "Middle", 2_000),
    ];
    expect(titles([...docs].sort(compareDocs(DEFAULT_SORT)))).toEqual([
      "Newest",
      "Middle",
      "Oldest",
    ]);
    expect(
      titles([...docs].sort(compareDocs({ by: "modified", dir: "asc" }))),
    ).toEqual(["Oldest", "Middle", "Newest"]);
  });

  it("breaks equal timestamps by id, descending, as the server query does", () => {
    // A batch publish gives several documents the same updated_at; without the
    // tiebreak the client and server could disagree and the list would jump.
    const docs = [
      doc("aaa", "First inserted", 5_000),
      doc("ccc", "Third inserted", 5_000),
      doc("bbb", "Second inserted", 5_000),
    ];
    expect(titles([...docs].sort(compareDocs(DEFAULT_SORT)))).toEqual([
      "Third inserted",
      "Second inserted",
      "First inserted",
    ]);
  });

  it("sorts documents by title in both directions", () => {
    const docs = [
      doc("a", "Beta", 3_000),
      doc("b", "Alpha", 1_000),
      doc("c", "Gamma", 2_000),
    ];
    expect(
      titles([...docs].sort(compareDocs({ by: "title", dir: "asc" }))),
    ).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(
      titles([...docs].sort(compareDocs({ by: "title", dir: "desc" }))),
    ).toEqual(["Gamma", "Beta", "Alpha"]);
  });

  it("leaves folders alphabetical under a date sort, and reverses them only under a name sort", () => {
    const dirs = [{ name: "beta" }, { name: "alpha" }, { name: "gamma" }];
    const names = (s: Parameters<typeof compareDirs>[0]) =>
      [...dirs].sort(compareDirs(s)).map((d) => d.name);

    // A date sort has nothing to say about where a folder belongs.
    expect(names({ by: "modified", dir: "desc" })).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(names({ by: "modified", dir: "asc" })).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(names({ by: "title", dir: "asc" })).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(names({ by: "title", dir: "desc" })).toEqual([
      "gamma",
      "beta",
      "alpha",
    ]);
  });
});
