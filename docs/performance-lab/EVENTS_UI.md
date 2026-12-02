# Event-driven section of the Lab UI

The Lab UI (`perf-lab/ui/`, plain HTML/CSS/JS, no build step; see `UI.md`) has a section named **Event-driven Architecture & CDC Reliability**. It renders the `events` object of a run's `result.json` (contract: `EVENTS_RESULT_SCHEMA.md`) and the orchestrator's optional `GET /api/events/live`. Existing sections (S01-S08, C01-C12) are unchanged.

Rules that hold everywhere in this section:

- A missing or `null` value is shown as **not measured**, never as 0. Unknown fields are ignored; a result without an `events` object degrades to "not measured" instead of throwing.
- The architecture **diagram** (static design documentation) and **live instrumentation** (observed values) are visually separate and explained by a legend. Nothing is animated; there is no fictional data flow.
- FAIL, INCONCLUSIVE, BLOCKED and STOPPED results get a prominent verdict callout at the top of the result. There is no filter that hides them.
- No page in this section accepts a command, SQL, URL or path. Faults are injected only inside the experiments by the orchestrator.

## Navigation and routes

Sidebar group "Event-driven Architecture & CDC Reliability":

| Route | View |
|---|---|
| `#/events/architecture[/E06]` | 21.1 Architecture Explorer (optional experiment id highlights its components) |
| `#/events/runner[/E06]` | 21.2 Experiment Runner (list of E01-E18; the selected one embeds the normal scenario page) |
| `#/events/compare[/<a>/<b>]` | 21.6 multi-run comparison (`h~<runId>` history, `r~<runId>` recorded) |
| `#/scenario/E01` ... `E18` | one experiment: setup, run controls, status, then the result view (21.3 to 21.7 below) |
| `#/run/<runId>/recorded`, `#/run/<runId>` | replay of a stored run (amber RECORDED banner) |
| `?fixture=<name>` (dev only) | hand-written fixtures, see below |

## The seven views

**21.1 Architecture Explorer** (`js/events-arch.js`, content in `js/events-content.js`). SVG of both pipelines: A (CDC cache invalidation: `group_events` -> WAL -> Debezium `otc-cache-cdc` -> topic `otc.public.group_events` -> `cache-invalidation` group -> Redis fence + L2 -> Pub/Sub -> Caffeine L1, with anti-entropy sweep, L1 TTL and the polling relay as recovery/fallback paths) and B (domain events: registration transaction -> `registration_domain_outbox` in the same transaction -> WAL -> Outbox Event Router `otc-domain-outbox` -> `events.Registration` -> notification-service -> one transaction (inbox + projection + notification intent) -> ack after commit, `.DLT`; Redis Lua admission and Redis Streams shown as the unchanged internal path). Every box is keyboard focusable (Tab, Enter or Space) and opens the inspector: responsibility, key configuration, real source paths, invariants, failure behaviour, experiments that exercise it (taken from the verification lines of the design ADRs), and a **LIVE STATE** box. Chips highlight the components of an experiment. Live badges appear only on components `GET /api/events/live` reports (connectors, slots, Kafka, CDC consumer, notification-service, outbox, replica mode). A hollow "live: unavailable" badge means nothing was observed (endpoint missing, error, or field marked unavailable); it never means healthy. Components the endpoint does not report say "not instrumented".

**21.2 Experiment Runner** (`app.js`, `viewEventsRunner`). Lists E01-E18 from `GET /api/scenarios` with the last result (history and recorded), the reason an experiment is NOT RUN (`implemented: false`, `notRunReason` when the descriptor has it, or "not exposed by the orchestrator yet" when the id is missing), parameter bounds and declared faults when the descriptor provides them. Selecting an experiment embeds the standard scenario page: parameters validated against the server's `min`/`max`, Run, live progress and current stage (SSE `progress`), lifecycle badge, Stop (with the existing confirmation), exports.

**21.3 Event Trace Timeline** (`js/events-trace.js`). One card per `events.trace[]` entry: a horizontal axis with only the stages that have a measured `at`, and a table of every stage with time, interval to the previous measured stage (negative values flagged as clock skew, not clipped), the time source and the note. A stage with `at: null` is listed as "not measured" with its note and is never placed on the axis.

**21.4 Reliability panel** (`js/eventsview.js`). KPI cards from `events.kpis` (null is "not measured"; `missingEvents` > 0 and `businessEffects` > `uniqueLogicalEvents` are flagged), the `expectedVsObserved` table, the invariants table (same markup and classes as the existing renderer), the latency table from `events.latencyMs` with its `semantics` text, and the consistency verdict callout.

**21.5 Fault injection** (`js/events-faults.js`). Per-component state lanes from `events.components[]` (running, paused, stopped, degraded, recovered, unknown) with the `observedBy` source in tooltips and a text table, markers for `faultInjection[]` (injected and recovered), alert bars for `alerts[]` (an alert with `firedAt: null` is listed as "did not fire", an unresolved one is dashed and labelled), and `series[]` as line charts in the existing chart style with fault markers. For a run in progress the section also shows the observed states from `GET /api/events/live`.

**21.6 Comparison** (`js/events-compare.js`). `events.comparison` as a side-by-side table plus one bar chart per metric; a variant with `unsafeBaseline: true` carries the tag "UNSAFE BASELINE, LAB ONLY" and a red column. The multi-run view compares two runs of the same experiment (counters, latency P50/P95/P99/max, invariant verdicts, configuration differences). A difference is shown only when both runs measured the value.

**21.7 Evidence and export.** Replay of recorded runs reuses the amber RECORDED banner and strip. The result view offers: **Export result.json** (the run's JSON, client-side download), **Export events CSV** (client-side), **Open report.html** (`/api/runs/<id>/export?format=html`; for a recorded run the file is stored beside its `result.json` in `perf-lab/recorded/<runId>/`), and **Open in Grafana** with the run's absolute time window. Dashboard keys (`js/content.js`): `kafka` (`otc-kafka-pipeline`), `cdc` (`otc-cdc-wal`), `outbox` (`otc-outbox-inbox`), `cachecdc` (`otc-cdc-cache-consistency`), mapped E01 cachecdc, E02 to E06 outbox, E07 kafka, E08 cdc, E09 to E11 cachecdc, E12 kafka, E13 and E14 outbox, E15 cachecdc, E16 kafka, E17 outbox, E18 cachecdc. The page also shows evidence (run, environment, configuration, observation window, notes, limitations, log).

### CSV columns

One long-format file per run: `runId, experiment, variant, section, name, stat, value, unit, at, source, note`.

- `section = kpi`: `name` is the `events.kpis` key; `value` empty and `note = not measured` when null.
- `section = latency`: `name` is the interval key, `stat` is `n`, `p50`, `p95`, `p99` or `max`, `unit` is `ms` (`count` for `n`); a null interval gives one row with an empty value and the note `not measured`.
- `section = trace`: `name` is `<label>/<stage>[/<replica>]`, `stat = at`, `value` and `at` are the measured ISO time (empty when not measured), `source` is the stage's time source, `note` is the stage note (prefixed `not measured` when `at` is null).

## Live endpoint adapter (`js/events-live.js`)

`GET /api/events/live` is polled every 3 s only while an events page that shows it is open (an unanswered 404 is re-probed every 20 s). The orchestrator shape (`{ value, status: observed|unavailable, source, note }` per field) is mapped to component states: connector `state`, slot `active`, Kafka broker count, replica CDC consumer presence, notification-service listener, outbox rows. Generic shapes (`components` as array or map) are also accepted. Anything marked unavailable, missing or unrecognised becomes "live state unavailable".

## Fixtures (development only)

`perf-lab/ui/dev/fixtures/*.json` follow the schema exactly and carry `fixture: true`; every number is invented. They load only through the `?fixture=` URL parameter (for example `http://127.0.0.1:8099/?fixture=e05-pass`), show a permanent banner "ILLUSTRATIVE FIXTURE, NOT A RECORDED RUN" plus a dashed outline, are never listed among recorded runs and are never copied to `perf-lab/recorded`. `?fixture=e15-relay,e15-cdc` shows the two-run comparison.

| Fixture | Covers |
|---|---|
| `e05-pass` | clean PASS, full trace with a redelivered event, fault and alert, lag series |
| `e04-fail` | FAIL (a duplicate effect was applied) |
| `e08-inconclusive` | INCONCLUSIVE with measurement gaps, unknown state, unresolved and not-fired alerts, WAL series |
| `e11-null-stages` | PASS with trace stages not measured |
| `e04-comparison` | in-run comparison with an unsafe baseline |
| `e15-relay`, `e15-cdc` | two runs of one experiment for the multi-run comparison |
| `e17-faults` | five component timelines, two faults, two alerts, two series |

## Files

`js/events-content.js` (design content, node and edge geometry, KPI and stage vocabularies), `js/events-live.js`, `js/events-arch.js`, `js/events-trace.js`, `js/events-faults.js`, `js/events-compare.js`, `js/eventsview.js` (result view, CSV), edits in `app.js` (routes, runner, compare, fixtures), `app.css`, `index.html`, `js/api.js` (`eventsLive`), `js/content.js` (dashboards), `js/resultview.js` (dispatch of `E\d\d` to `PL.ev`), `report-export.mjs` (script list).

## Checks

- `node perf-lab/ui/dev/events-unit.mjs`: live adapter (an unanswered connector is never "running"), CSV for every fixture (null is an empty cell with the note), tolerance to a result without `events`.
- `perf-lab/ui/dev/events-shots.mjs`: one headless Chrome, screenshots of every view and fixture, fails on any console or page error. The optional `/api/events/live` 404 is the only console line it ignores, and only while the orchestrator lacks the endpoint. Screenshots: `docs/images/perf-lab/events-ui-*.png`.
- `cd perf-lab && npm test` (server tests, including static serving).

## Known gaps

- Verified against real recorded runs (2026-12-02): the three runs on the final lab code (E15, E16, E18), E17, E08, E14, E05, E12 and E04 render without console or page errors, and a scan of every recorded event run found no `[object Object]` in any run produced after `flattenMetrics`. Older runs recorded before that change (E15 `152446`, `152948`, E16 `140823`, `144116`, `150644`, `151601`, `152030`, `154017`) still show `[object Object]` in nested comparison cells; they are kept unchanged as history. Some scenario-written texts (not the UI) contain the words `null` or `undefined` for a value the scenario could not read (E09 trace notes "L1 revision null" for an empty L1; four early failed runs, already fixed in the lab); a cosmetic wording gap.
- Wide comparison tables (E18 has seven variants) scroll horizontally inside their container instead of wrapping.
- Screenshots of real runs: `docs/images/perf-lab/events-ui-real-*.png`.
- The experiment-to-component mapping in the Architecture Explorer comes from the design ADRs' verification lines; a run's own `events.architectureHighlight` is authoritative.
- The scenario descriptor does not yet expose `notRunReason` or declared faults, so the Runner shows a generic reason for placeholders and "none declared" for faults.
- Chart tooltips are mouse driven; the same data is in the tables.
