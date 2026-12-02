// Design-review capture: screenshots a route in a forced color scheme with
// entrance motion settled. Usage:
//   node scripts/capture.mjs <url> <out.png> <width> [light|dark] [heightCap]
import puppeteer from "puppeteer-core";

const [url, out, widthArg, scheme = "light", heightCapArg] =
  process.argv.slice(2);
if (!url || !out || !widthArg) {
  console.error(
    "usage: capture.mjs <url> <out.png> <width> [light|dark] [heightCap]",
  );
  process.exit(1);
}
const width = Number(widthArg);
const heightCap = heightCapArg ? Number(heightCapArg) : null;

const browser = await puppeteer.launch({
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width, height: 900 });
await page.emulateMediaFeatures([
  { name: "prefers-color-scheme", value: scheme },
  { name: "prefers-reduced-motion", value: "reduce" },
]);
await page.goto(url, { waitUntil: "networkidle0", timeout: 30000 });
if (heightCap) {
  await page.setViewport({ width, height: heightCap });
  await page.screenshot({ path: out });
} else {
  await page.screenshot({ path: out, fullPage: true });
}
await browser.close();
console.log(`captured ${out}`);
