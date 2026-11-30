import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH);
const { chromium } = require("playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://127.0.0.1:8099/#/run/" + process.env.RUN); await page.waitForSelector(".chart-card"); await page.waitForTimeout(1500);
for (const id of process.env.CARDS.split(",")) { const el = await page.$("#cc-" + id); if (el) await (await el.evaluateHandle((e) => e.closest(".chart-card"))).asElement().screenshot({ path: process.env.OUT + "/" + id + ".png" }); }
await browser.close();
