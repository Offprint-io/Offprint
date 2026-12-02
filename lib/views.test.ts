import { describe, expect, it } from "vitest";
import { isLikelyBot } from "@/lib/views";

describe("isLikelyBot", () => {
  it("counts ordinary browsers", () => {
    expect(
      isLikelyBot(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
      ),
    ).toBe(false);
  });

  it("skips crawlers, unfurlers and missing agents", () => {
    for (const ua of [
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "facebookexternalhit/1.1",
      "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      "curl/8.7.1",
      null,
    ]) {
      expect(isLikelyBot(ua)).toBe(true);
    }
  });
});
