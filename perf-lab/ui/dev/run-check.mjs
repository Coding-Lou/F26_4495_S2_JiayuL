// Dev-only: drives the UI in a real browser through a full run. BASE=http://127.0.0.1:8098|8099 SCN=S02 OUT=dir
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH /* a node_modules folder that contains playwright */);
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8098", OUT = process.env.OUT || "/tmp", SCN = process.env.SCN || "S02";
const PRESET = process.env.PRESET; // e.g. "40 / 10" scenario preset chip label
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const errs = [];
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
const log = (...a) => console.log(...a);
await page.goto(`${BASE}/#/scenario/${SCN}`);
await page.waitForSelector(".kpi-grid");
if (PRESET) await page.click(`.chip:has-text("${PRESET}")`);
for (let i = 0; i < 120; i++) { const c = await (await page.request.get(BASE + "/api/runs/current")).text(); if (c === "null") break; if (i === 0) log("waiting for the orchestrator to be idle (another run is active)"); await page.waitForTimeout(2000); }
await page.waitForTimeout(3500); // let the page poll settle
await page.click("button:has-text('Run Experiment')");
const seen = new Set();
const t0 = Date.now();
let shot = false;
while (Date.now() - t0 < 480000) {
  const st = (await page.textContent("#state")).trim();
  if (!seen.has(st)) { seen.add(st); log("state:", st, "after", Date.now() - t0, "ms"); }
  const prog = await page.textContent(".prog-msg").catch(() => "");
  if (st.includes("RUNNING") && !shot) { await page.waitForTimeout(4000); await page.screenshot({ path: OUT + "/running.png", fullPage: true }); log("progress:", prog); log("run button disabled:", await page.isDisabled("text=Run Experiment")); shot = true; }
  if (/PASS|FAIL|INCONCLUSIVE|STOPPED|BLOCKED/.test(st)) break;
  await page.waitForTimeout(500);
}
await page.waitForTimeout(1500);
log("final state:", (await page.textContent("#state")).trim());
log("invariant rows:", await page.$$eval(".inv-table tbody tr", (r) => r.map((x) => x.innerText.replace(/\s+/g, " ").slice(0, 160))));
log("kpis:", await page.$$eval(".kpi", (r) => r.map((x) => x.innerText.replace(/\s+/g, " "))));
log("charts with data:", await page.$$eval(".chart-card:not([hidden])", (r) => r.map((c) => c.querySelector("h3").textContent + ": " + (c.querySelector(".chart-empty") ? "EMPTY(" + c.querySelector(".chart-empty").textContent + ")" : "drawn"))));
await page.screenshot({ path: OUT + "/done-1440.png", fullPage: true });
const hrefs = await page.$$eval(".export a", (a) => a.map((x) => x.getAttribute("href")));
log("export hrefs:", hrefs);
for (const h of hrefs) { const r = await page.request.get(BASE + h); log(h, r.status(), (await r.body()).length, r.headers()["content-type"]); }
// replay
const runId = (await page.textContent(".st-meta")).match(/Run (\S+)/)?.[1];
await page.goto(`${BASE}/#/run/${runId}`);
await page.waitForSelector(".banner-recorded");
log("replay banner:", (await page.textContent(".banner-recorded")).replace(/\s+/g, " ").slice(0, 300));
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + "/replay.png", fullPage: false });
await page.goto(`${BASE}/#/history`); await page.waitForSelector("table.hist");
await page.screenshot({ path: OUT + "/history.png" });
await page.setViewportSize({ width: 1920, height: 1080 });
await page.goto(`${BASE}/#/scenario/${SCN}`); await page.waitForSelector(".kpi-grid"); await page.waitForTimeout(1200);
await page.screenshot({ path: OUT + "/projector-1920.png", fullPage: false });
log("errors:", errs);
await browser.close();
