// Dev-only: loads the UI from the fixture server, kills the server, and screenshots the "Orchestrator not reachable" state.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
const require = createRequire(process.env.PW_PATH /* a node_modules folder that contains playwright */);
const { chromium } = require("playwright");
const srv = spawn("node", [new URL("./fixture-server.mjs", import.meta.url).pathname], { env: { ...process.env, FIXTURE_PORT: "8097" }, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1200));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://127.0.0.1:8097/#/scenario/S01");
await page.waitForSelector(".kpi-grid");
srv.kill();
await page.waitForSelector(".unreachable", { timeout: 15000 });
console.log("unreachable view:", (await page.textContent(".unreachable h1")).trim(), "| header pills:", await page.$$eval("#pills li", (l) => l.map((x) => x.textContent.trim()).join(", ")));
await page.screenshot({ path: process.env.OUT });
await browser.close();
