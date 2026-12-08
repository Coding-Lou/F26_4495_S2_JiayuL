// Dev-only: screenshots and error assertions for the event-driven views. Usage:
//   PW_PATH=/path/to/node_modules/playwright/package.json CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//   OUT=<dir> [BASE=http://127.0.0.1:8099] [ONLY=name1,name2] node events-shots.mjs
// One headless Chrome, jobs run sequentially. Exits 1 when any console error or page error was seen.
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_PATH);
const { chromium } = require("playwright");
const OUT = process.env.OUT, BASE = process.env.BASE || "http://127.0.0.1:8099", ONLY = (process.env.ONLY || "").split(",").filter(Boolean);
const F = (n) => `/?fixture=${n}#/fixture`;
const JOBS = [
  { name: "idle", url: "/#/scenario/S01" },
  { name: "arch", url: "/#/events/architecture", full: true },
  { name: "arch-inspector", url: "/#/events/architecture", click: 'g.ea-node[data-id="dbz_outbox"]', full: true },
  { name: "arch-live", url: "/#/events/architecture", click: 'g.ea-node[data-id="dbz_cache"]', waitFor: ".ea-liveline.ok", full: true },
  { name: "scenario-e01-idle", url: "/#/scenario/E01", full: true },
  { name: "scenario-e05-notrun", url: "/#/scenario/E05" },
  { name: "arch-highlight-e06", url: "/#/events/architecture/E06", full: true },
  { name: "runner", url: "/#/events/runner", full: true },
  { name: "runner-e06", url: "/#/events/runner/E06", full: true },
  { name: "compare-empty", url: "/#/events/compare" },
  { name: "fx-pass", url: F("e05-pass"), full: true, sections: [["verdict-kpis", ".ev-verdict-host, .ev-kpis"], ["reliability", "section[aria-labelledby=ev-h-rel]"], ["trace", "section[aria-labelledby=ev-h-tr]"], ["faults", "section[aria-labelledby=ev-h-f]"], ["evidence", "section[aria-labelledby=ev-h-e]"]] },
  { name: "fx-fail", url: F("e04-fail"), full: true, sections: [["verdict", ".ev-verdict-host"], ["reliability", "section[aria-labelledby=ev-h-rel]"]] },
  { name: "fx-inconclusive", url: F("e08-inconclusive"), full: true, sections: [["verdict", ".ev-verdict-host"], ["faults", "section[aria-labelledby=ev-h-f]"]] },
  { name: "fx-null-stages", url: F("e11-null-stages"), full: true, sections: [["trace", "section[aria-labelledby=ev-h-tr]"]] },
  { name: "fx-comparison", url: F("e04-comparison"), full: true, sections: [["cmp", "section[aria-labelledby=ev-h-c]"]] },
  { name: "fx-faults", url: F("e17-faults"), full: true, sections: [["faults", "section[aria-labelledby=ev-h-f]"]] },
  { name: "fx-compare-runs", url: "/?fixture=e15-relay,e15-cdc#/fixture", full: true, sections: [["table", ".ev-fixture > div:last-child"]] },
  ...(process.env.RUNS ? process.env.RUNS.split(",").map((id) => ({ name: "real-" + id, url: "/#/run/" + id + "/recorded", full: true })) : [])
];
// A heavily loaded laptop can stall a browser launch; retry with a short timeout instead of waiting 3 minutes.
let browser;
for (let i = 0; i < 4 && !browser; i++) { try { browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true, timeout: 30000 }); } catch (e) { console.log("launch retry", i + 1); } }
if (!browser) { console.log("could not launch Chrome"); process.exit(2); }
const page = await browser.newPage({ viewport: { width: Number(process.env.W || 1440), height: 1000 } });
const errs = [];
// GET /api/events/live is an optional endpoint: while the orchestrator lacks it, Chrome logs one generic 404 line per probe.
let live404 = 0;
page.on("response", (r) => { if (r.status() === 404 && r.url().includes("/api/events/live")) live404++; });
page.on("console", (m) => { if (m.type() !== "error") return; if (/Failed to load resource.*404/.test(m.text()) && live404 > 0) { live404--; return; } errs.push(m.text()); });
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
let bad = 0;
for (const j of JOBS) {
  if (ONLY.length && !ONLY.includes(j.name)) continue;
  const before = errs.length;
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.goto(BASE + j.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#main h1"), null, { timeout: 40000 }).catch(() => console.log("  (page content did not appear in 40 s)"));
  await page.waitForTimeout(1500);
  if (j.click) await page.waitForSelector(j.click, { timeout: 15000 });
  if (j.waitFor) await page.waitForSelector(j.waitFor, { timeout: 30000 }).catch(() => console.log("  (waitFor " + j.waitFor + " timed out)"));
  if (j.click) { await page.focus(j.click); await page.keyboard.press("Enter"); await page.waitForTimeout(400); }
  await page.addStyleTag({ content: ".top, .side, .ea-insp, .fixture-banner { position: static !important; } .ea-insp { max-height: none !important; }" });
  await page.screenshot({ path: `${OUT}/events-ui-${j.name}.png`, fullPage: !!j.full });
  for (const [suffix, sel] of j.sections || []) { const el = page.locator(sel).first(); if (await el.count()) { await el.scrollIntoViewIfNeeded(); await el.screenshot({ path: `${OUT}/events-ui-${j.name}-${suffix}.png` }); } }
  const n = errs.length - before; if (n) bad++;
  console.log(j.name, n ? "ERRORS " + errs.slice(before).join(" | ") : "ok");
}
await browser.close();
process.exit(bad ? 1 : 0);
