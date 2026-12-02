import { describe, expect, it } from "vitest";
import { formatStars } from "./github";

describe("formatStars", () => {
  it("shows small counts as-is", () => {
    expect(formatStars(0)).toBe("0");
    expect(formatStars(999)).toBe("999");
  });
  it("abbreviates thousands like GitHub", () => {
    expect(formatStars(1000)).toBe("1k");
    expect(formatStars(1234)).toBe("1.2k");
    expect(formatStars(9960)).toBe("10k");
    expect(formatStars(15400)).toBe("15k");
  });
});
