// Dev-only: opens an exported report.html OFFLINE (network disabled) and screenshots it.
// usage: CHROME=... node report-shot.mjs /abs/report.html /abs/out.png
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH /* a node_modules folder that contains playwright */);
const { chromium } = require("playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
await page.goto("file://" + process.argv[2]);
await page.waitForSelector(".chart-card");
await page.waitForTimeout(800);
console.log("banner:", (await page.textContent(".br-title")).trim(), "| invariant rows:", (await page.$$(".inv-table tbody tr")).length, "| charts drawn:", (await page.$$(".chart-card:not([hidden]) svg.chart-svg")).length);
await page.screenshot({ path: process.argv[4] || process.argv[3], fullPage: false });
console.log("errors:", errs);
await browser.close();
