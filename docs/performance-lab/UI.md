# Performance Lab UI

Plain HTML/CSS/JS (classic scripts, no build step, no CDN, no framework, no external fonts) served by the orchestrator from `perf-lab/ui/` at `http://127.0.0.1:8099/`.

```bash
node perf-lab/server/index.js        # starts the orchestrator and serves the UI
open http://127.0.0.1:8099/
```

If the orchestrator is down the page shows "Orchestrator not reachable" with the start command, retries every 3 s, and still lets you open a saved `result.json`.

## Files

| File | Role |
|---|---|
| `index.html`, `app.css`, `app.js` | Shell, theme, routing and views (scenario, replay, history, compare, architecture) |
| `js/util.js` | Escaping (`esc`), secret redaction, formatters, DOM builder, lifecycle badges |
| `js/charts.js` | Hand-written SVG charts: line / step / area, grouped bars, stacked bars, event timeline; tooltips, legends |
| `js/content.js` | Static per-scenario explanation (problem, why it works, components, source/test files) and the architecture diagram (inline SVG with per-scenario highlighting) |
| `js/api.js` | Orchestrator REST client and SSE client (reconnect with `?from=<seq>`, de-duplication) |
| `js/resultview.js` | KPI cards, Business Invariant table, charts, evidence, explanation. Shared by live view, replay and the offline report |
| `report.js`, `report-template.html`, `report-export.mjs` | Offline report: `renderReport(resultJson, rootEl)` and `renderReportHtml(result)` (Node) that inlines CSS, JS and data into one file |
| `dev/fixture-server.mjs` | Dev-only fake orchestrator (see below) |
| `dev/run-check.mjs`, `dev/e2e-fixture.mjs`, `dev/shot.mjs`, `dev/card.mjs`, `dev/smoke.mjs` | Dev-only Playwright scripts |
| `screenshots/` | Screenshots from real runs |

## Routes (hash based)

`#/scenario/S01..S08` live view; `#/run/<runId>` (or `#/run/<id>/recorded`) replay; `#/file` a result.json opened from disk; `#/history`; `#/compare/<a>/<b>`; `#/architecture[/<Sxx>]`.

## Contracts consumed

- `GET /api/health`: `services`, `state`, `env` (`composeProject`, `os`, `arch`, `cpus`, `memoryGiB`, `gitCommit`), `grafanaUrl`; optional `fixture:true` (shows the permanent DEV FIXTURE banner).
- `GET /api/scenarios`: `params[]` (number / select, `min`, `max`, `unit`, per-param `presets`), `presetSets[]` (`{label, params}`), `warnLargeAt` (number: confirmation when a `users` / `virtualUsers` / `vus` param exceeds it), `invariants`, `sourceFiles`, `tests`, `limitations`, `concepts`.
- `POST /api/runs` (`202 {runId}`, `409`, `400` shown to the user), `GET /api/runs/current`, `GET /api/runs`, `GET /api/runs/{id}`, `POST /api/runs/{id}/stop`, `GET /api/runs/{id}/export?format=json|csv|html`, `GET /api/compare`.
- SSE `state` / `progress` / `sample` / `kpi` / `log` / `done`. Event id (`id:`) or `data.seq` is the replay cursor; samples are also de-duplicated by their own `seq`.
- Optional `GET /api/recorded` (curated runs); a 404 is remembered and the feature simply hides. `GET /api/recorded/{id}` is tried for loading them.
- Result JSON schema 1 (SPEC section 3). Extra fields the orchestrator adds are displayed when present: `measurementGaps` (why a run is INCONCLUSIVE), `blocked`, `observations`, `fulfilment`, `http.unexpectedClientErrors`, `http.infrastructureErrorKinds`. The run status `BLOCKED` is treated as a terminal state.

## Honesty rules implemented

- The lifecycle badge changes only on SSE `state` events (or the polled `/api/health` state when no run is attached). Progress shows only what `progress` events report; no total means no bar.
- `null` or missing values are N/A, never 0. A chart without data says "Not measured in this run". Charts plot only real samples; requests/s and outcome-class charts are derived from differences between consecutive real samples and say so.
- A run that ends without evaluating invariants shows them as NOT RUN with an explicit warning, never as passed.
- Recorded runs: a persistent amber strip in the header ("RECORDED TEST RUN - NOT LIVE") plus a full banner with original time, git commit, environment and configuration.
- Every API string is escaped (text nodes or `esc()`); log lines additionally pass through a redaction filter (bearer tokens, JWTs, `password=`, emails). The UI never holds credentials.

## Cache experiments view (C01-C12)

`perf-lab/ui/js/cacheview.js` (`PL.cv`) renders every scenario whose id matches `C\d\d`; `PL.rv.create` delegates to it, so the live view, replay and history use one renderer. Sections: a provenance bar (NOT RUN / LIVE / MEASURED / RECORDED), the **four-layer path** (an illustrative diagram whose numbers are measured counter deltas of the selected phase; a phase selector appears when a run has several), 13 KPI cards, scenario-specific results (comparison tables with improvement percentages computed in the browser from the recorded counts and medians; the real-timestamp timeline; for C06 the version-fencing timeline with the verifier's verdict; per-replica deltas), the invariant table (PASS, FAIL, INCONCLUSIVE, NOT RUN), the measured phases, evidence (environment, stack versions, database cross-check notes, log) and the explanation. While a run executes the orchestrator streams `kpi` events with `cacheLive` (sums over the replicas since the run started). Nothing is animated per request. Grafana links use dashboard uids `otc-cache-performance` and `otc-cache-reliability`. The offline report (`report.html`) of a cache run is static markup produced by `server/lib/report-cache.js`.

## Grafana deep links

`View in Grafana` opens `<grafanaUrl>/d/<uid>?orgId=1&from=<epoch ms>&to=<epoch ms>`. The time range is `result.grafana.from/to` when present, else the run's start/end. Dashboard uids (from `docs/performance-lab/DASHBOARDS.md`, agreed with the monitoring work): `perf-business` (S01, S02, S03, S07, S08), `perf-load` (S04), `perf-redis-streams` (S05, S06), `perf-infra`. If `/api/health` ever returns `grafana.dashboards.<key>.{uid,path}` those take precedence (`business`, `load`, `streams`, `infra`).

## Offline report

`report-export.mjs` exports `renderReportHtml(result)`. The orchestrator currently has its own `perf-lab/server/lib/report.js`; it may switch to this renderer to get identical charts and tables to the live view:

```js
import { renderReportHtml } from "../../ui/report-export.mjs";   // from perf-lab/server/lib
const html = renderReportHtml(resultJson);                        // self-contained, banner RECORDED TEST RUN
```
CLI: `node perf-lab/ui/report-export.mjs result.json report.html`.

## Dev fixture server (never real data)

```bash
node perf-lab/ui/dev/fixture-server.mjs     # http://127.0.0.1:8098, FIXTURE_PORT to change
```
It serves the UI plus invented sample data. `/api/health` returns `fixture:true`, which makes the UI show a striped "DEV FIXTURE: NOT MEASURED" banner and a dashed outline around all results. Its results carry `fixture:true` and "DEV FIXTURE: not measured" in every environment/config/log field. It keeps history in memory only, never writes a file, and does not touch `perf-lab/results` or `perf-lab/recorded`.

## Testing

Playwright (any install, Chromium) scripts under `perf-lab/ui/dev/`: `BASE=http://127.0.0.1:8099 SCN=S02 OUT=<dir> node dev/run-check.mjs` runs a real experiment through the UI and captures screenshots; `node dev/e2e-fixture.mjs` checks stop confirmation, 409 handling, out-of-range validation, the large-workload dialog, pick-up of a run started elsewhere and escaping against the fixture server.

## Known limits

- Chart tooltips are mouse-driven; the data is also available in the tables, the event list and the exports.
- Chart updates during a run are throttled to about 1 per 0.7 s and paused while the pointer is over a chart.
- The architecture diagram is documentation of the design, not live topology.

Dev scripts in `perf-lab/ui/dev/*.mjs` (Playwright checks and screenshots) need `PW_PATH=<a node_modules folder containing playwright>` and, on macOS, `CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`.
