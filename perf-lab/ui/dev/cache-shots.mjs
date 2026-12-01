// Dev-only: element screenshots of the cache result view. usage:
//   PW_PATH=... CHROME=... node cache-shots.mjs <outDir>
// Opens recorded runs (replay) and the idle scenario page and saves PNGs of the named sections.
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH);
const { chromium } = require("playwright");
const out = process.argv[2];
const base = process.env.BASE || "http://127.0.0.1:8099";
const jobs = JSON.parse(process.env.JOBS);   // [{ route, selector, file, scroll? }]
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = []; page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); }); page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
for (const j of jobs) {
  await page.goto(base + "/" + j.route);
  await page.waitForTimeout(2500);
  await page.addStyleTag({ content: ".top, .side { position: static !important; }" });
  const el = page.locator(j.selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.screenshot({ path: `${out}/${j.file}` });
  console.log("saved", j.file);
}
console.log("errors:", errs);
await browser.close();
