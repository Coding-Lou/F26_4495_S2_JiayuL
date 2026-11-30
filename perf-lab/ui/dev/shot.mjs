// Dev-only: screenshots of a hash route. usage: BASE=... ROUTE='#/run/ID' W=1440 H=900 FULL=1 OUT=file.png node shot.mjs
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH /* a node_modules folder that contains playwright */);
const { chromium } = require("playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: +(process.env.W || 1440), height: +(process.env.H || 900) } });
const errs = []; page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); }); page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
await page.goto((process.env.BASE || "http://127.0.0.1:8099") + "/" + (process.env.ROUTE || "#/scenario/S01"));
await page.waitForTimeout(+(process.env.WAIT || 2500));
if (process.env.EVAL) console.log(await page.evaluate(process.env.EVAL));
await page.screenshot({ path: process.env.OUT, fullPage: !!process.env.FULL });
console.log("errors:", errs);
await browser.close();
