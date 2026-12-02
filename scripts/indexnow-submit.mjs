// Submit every URL in the live sitemap to IndexNow (Bing, Yandex, and the
// other participating engines) in one request. Run after a deploy that adds
// or changes marketing pages; guides notify on their own (lib/indexnow.ts).
// Usage:
//   node scripts/indexnow-submit.mjs [https://offprint.io]
import { readdirSync } from "node:fs";

const site = (process.argv[2] ?? "https://offprint.io").replace(/\/$/, "");

// The key is the name of the public/<32 hex>.txt file the engines verify.
const keyFile = readdirSync(new URL("../public", import.meta.url)).find((f) =>
  /^[0-9a-f]{32}\.txt$/.test(f),
);
if (!keyFile) {
  console.error("No IndexNow key file (public/<32 hex>.txt) found.");
  process.exit(1);
}
const key = keyFile.slice(0, -4);
const keyLocation = `${site}/${keyFile}`;

// The key file must be live on the site before the engines will trust it.
const served = await fetch(keyLocation).then((r) => (r.ok ? r.text() : null));
if (served?.trim() !== key) {
  console.error(`${keyLocation} does not serve the key yet. Deploy first.`);
  process.exit(1);
}

const sitemap = await fetch(`${site}/sitemap.xml`).then((r) => r.text());
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
if (urlList.length === 0) {
  console.error("The sitemap lists no URLs.");
  process.exit(1);
}

const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({
    host: new URL(site).host,
    key,
    keyLocation,
    urlList,
  }),
});
console.log(`IndexNow responded ${res.status} for ${urlList.length} URLs:`);
for (const u of urlList) console.log(`  ${u}`);
// 200 and 202 both mean accepted (202: key validation still pending).
process.exit(res.status === 200 || res.status === 202 ? 0 : 1);
