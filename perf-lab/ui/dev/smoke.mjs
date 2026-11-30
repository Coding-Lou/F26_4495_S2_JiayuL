// Dev-only browser check (Playwright). usage: BASE=http://127.0.0.1:8098 node smoke.mjs
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH /* a node_modules folder that contains playwright */);
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8098";
const OUT = process.env.OUT || "/tmp";
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errs.push(m.type() + ": " + m.text()); });
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
await page.goto(BASE + "/#/scenario/S02");
await page.waitForSelector(".kpi-grid");
await page.screenshot({ path: OUT + "/s02-idle.png", fullPage: true });
console.log("errors:", errs);
await browser.close();
