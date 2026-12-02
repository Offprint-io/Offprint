import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { COMMENT_SELECT_HASH, COMMENT_SELECT_JS } from "./comment-script";

describe("comment selection script", () => {
  it("CSP hash matches the script byte-for-byte (edit both together)", () => {
    const hash = `sha256-${createHash("sha256")
      .update(COMMENT_SELECT_JS, "utf8")
      .digest("base64")}`;
    expect(COMMENT_SELECT_HASH).toBe(hash);
  });

  it("contains no sequence that could close the inline script tag", () => {
    expect(COMMENT_SELECT_JS.toLowerCase()).not.toContain("</script");
  });
});
