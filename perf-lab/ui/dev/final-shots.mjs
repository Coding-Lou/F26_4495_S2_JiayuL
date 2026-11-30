// Dev-only: final screenshot set from REAL stored runs on the real orchestrator (replay views) and static pages.
// usage: CHROME=... BASE=http://127.0.0.1:8099 OUT=<dir> RUN_S02=<id> RUN_S05=<id> RUN_S02B=<id> node final-shots.mjs
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH /* a node_modules folder that contains playwright */);
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8099", OUT = process.env.OUT;
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errs = [];
async function shot(name, w, h, route, scrollSel, full) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  page.on("pageerror", (e) => errs.push(name + ": " + e.message));
  await page.goto(BASE + "/" + route);
  await page.waitForTimeout(5000);
  if (scrollSel) { await page.evaluate((s) => { const el = document.querySelector(s); if (el) el.scrollIntoView(); }, scrollSel); await page.waitForTimeout(500); }
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: !!full });
  await page.close();
}
await shot("desktop-1440x900-replay-S02-top", 1440, 900, `#/run/${process.env.RUN_S02}`);
await shot("desktop-1440x900-replay-S02-invariants", 1440, 900, `#/run/${process.env.RUN_S02}`, ".rv-inv");
await shot("desktop-1440x900-replay-S02-charts", 1440, 900, `#/run/${process.env.RUN_S02}`, ".chart-grid");
await shot("desktop-1440x900-replay-S05-recovery", 1440, 900, `#/run/${process.env.RUN_S05}`, "#cc-recovery");
await shot("desktop-1440x900-architecture", 1440, 900, "#/architecture/S06");
await shot("desktop-1440x900-history", 1440, 900, "#/history");
await shot("desktop-1440x900-compare", 1440, 900, `#/compare/${process.env.RUN_S02B}/${process.env.RUN_S02}`);
await shot("projector-1920x1080-replay-S02-kpi-invariants", 1920, 1080, `#/run/${process.env.RUN_S02}`, ".kpi-grid");
await shot("projector-1920x1080-replay-S02-charts", 1920, 1080, `#/run/${process.env.RUN_S02}`, ".chart-grid");
await shot("projector-1920x1080-live-view", 1920, 1080, "#/scenario/S02");
await shot("desktop-1440-fullpage-replay-S05", 1440, 900, `#/run/${process.env.RUN_S05}`, null, true);
console.log("errors:", errs);
await browser.close();
