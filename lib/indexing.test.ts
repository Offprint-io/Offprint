import { describe, expect, it } from "vitest";
import { isIndexable } from "./indexing";
import { SITE_HANDLE } from "./site";

const live = { indexable: true, visibility: "public", deletedAt: null };

describe("isIndexable", () => {
  it("indexes a flagged, public, live document on the site account", () => {
    expect(isIndexable(live, SITE_HANDLE)).toBe(true);
  });

  it("never indexes another account's document, even when flagged", () => {
    expect(isIndexable(live, "jon")).toBe(false);
  });

  it("drops out when unflagged, private, or deleted", () => {
    expect(isIndexable({ ...live, indexable: false }, SITE_HANDLE)).toBe(false);
    expect(isIndexable({ ...live, visibility: "private" }, SITE_HANDLE)).toBe(
      false,
    );
    expect(isIndexable({ ...live, deletedAt: new Date() }, SITE_HANDLE)).toBe(
      false,
    );
  });
});
