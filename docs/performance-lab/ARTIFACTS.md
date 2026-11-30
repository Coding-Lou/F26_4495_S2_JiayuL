# Run artifacts

Every run of the orchestrator writes one directory under `perf-lab/results/<runId>/` and one entry in
`perf-lab/results/index.json`. `perf-lab/results/*` is git-ignored (only `.gitkeep` is tracked); the lead promotes a
curated set into `perf-lab/recorded/` after verification.

`runId` format: `YYYYMMDD-HHMMSS-<scenario>-<4 hex>` (local time), for example `20261130-093201-s02-8542`.

| File | Content |
|---|---|
| `result.json` | The full result (schema version 1, below). The source of truth for the other files. |
| `summary.csv` | `section,name,value,detail` rows: run facts, every KPI (`N/A` when not measured), HTTP status counts, business rejections, every invariant with result, expected, observed and evidence source. |
| `samples.csv` | The real ~1 Hz time series: `seq,tMs,httpTotal,httpErrors,seats,admitted,streamLen,streamPending,streamLag,dlqLen,pgConfirmed,pgFailed,pgActive,admissionP50Ms,...`. An empty cell is "not measured". |
| `report.html` | One self-contained offline file (inline CSS, JS and data, no network references), banner **RECORDED TEST RUN** with run id, start time, commit and dirty flag. Renders the KPIs, invariants with evidence, a time-series chart, HTTP outcomes, latency, recovery timeline, events, environment, configuration and limitations. |
| `index.json` (in `results/`) | `[{runId, scenario, title, startedAt, status, gitCommit, summary}]`, newest first. |

`GET /api/runs/{id}/export?format=json|csv|html` serves these files (`&part=samples` with `format=csv` gives
`samples.csv`).

## result.json (schemaVersion 1)

```
schemaVersion, runId, scenario{id,key,title}, startedAt, endedAt, durationMs,
status          PASS | FAIL | INCONCLUSIVE | STOPPED | BLOCKED
verdict         PASS | FAIL | INCONCLUSIVE from the invariants (also set for STOPPED; null for BLOCKED)
blocked         { reason } when the scenario could not run here (missing k6, no fault switch, service down)
git{commit,branch,dirty}, app{version},
environment{os,arch,cpu,cpus,memoryGiB,node,docker{cpus,memoryGiB},composeProject,note}
config          the validated parameters + effectiveLimits
events[]        {label,id,capacity,initial{seatsRedis,seatsTaken,confirmed,failed,status},final{...}}
http            {total, byStatus, businessRejections, infrastructureErrors, unexpectedClientErrors,
                 infrastructureErrorKinds, throughputRps{avg,peak}|null, observedConcurrency{peakInFlight,burstSpreadMs,...}|null}
latency         {admissionMs{p50,p95,p99,max}|null, fulfillmentMs{...}|null}
fulfilment      polling-based fulfilment detail (tracked, unresolved, polls, states, interval) or null
registrations   {states{CONFIRMED,FAILED,CANCELLED,QUEUED,NOT_REGISTERED}, failedReasons}
snapshots       {pre, post}: Redis (stream, per-event seats / SCARD / meta status) and PostgreSQL (event rows, per-status counts)
invariants[]    {id,name,expected,observed,result,source,at}
kpis            totalRequests, distinctParticipants, capacity, acceptedAdmissions, confirmed, rejected, duplicateRequests,
                duplicateActiveRecords, oversold, remainingInventory, pending, compensations, throughputRps,
                p95AdmissionMs, p99AdmissionMs, p95FulfillmentMs   (null = not measured, shown as N/A)
recovery        S05 only: {type, acceptedBefore, unreadLag, pendingEntries, reclaimed, recoveryMs, timeline[]}
observations[], measurementGaps[], limitations[], summary, log[] (bounded)
samples[]       {seq,t,http{total,byStatus,errors},redis{seats,admitted,streamLen,streamPending,streamLag,dlqLen},
                 pg{confirmed,failed,queued:null,active,seatsTaken},latencyWindow{admissionP50Ms,P95Ms,P99Ms}}
grafana         {from,to} epoch ms for the Grafana time range
```

Status rule: any FAIL invariant -> `FAIL`; else any INCONCLUSIVE invariant or a recorded measurement gap ->
`INCONCLUSIVE`; else `PASS`. A stopped run is `STOPPED` (its `verdict` still records what the verification found).
A run that cannot start in this environment is `BLOCKED` with the reason; it is never reported as PASS.

## What is never stored

Tokens, passwords, Authorization headers, client secrets, the fault-switch key and e-mail addresses. Participants are
the synthetic accounts `perf-lab-NNNN`. Sanitisation (`perf-lab/server/lib/sanitize.js`) runs on every artifact
before it is written: keys that look like credentials are dropped, JWTs / `Bearer ...` / e-mail addresses / the
configured secret values are replaced inside strings. The k6 plan file (tokens for k6) lives in
`perf-lab/results/.k6/` with mode `0600`, is deleted when the run ends, and is never printed.

## Event stream (SSE) of a live run

`GET /api/runs/{id}/events[?from=<seq>]`: `state`, `progress`, `sample`, `kpi`, `log` and a final `done` event whose
data holds the full result. Every event carries its `seq`; reconnecting with `?from=` (or `Last-Event-ID`) replays the
missed events of runs started by the current orchestrator process.

## Recorded set (offline fallback)

`perf-lab/recorded/<runId>/{result.json,summary.csv,report.html}` holds 11 genuine runs promoted by hand from `perf-lab/results/` (30 Nov 2026: S01-S08 at default sizes, S02 500/50 and 1000/100). The orchestrator serves them read-only at `GET /api/recorded` and `GET /api/recorded/{runId}` (run ids are validated; no paths), and the lab replays them under the RECORDED TEST RUN banner. Each `report.html` opens offline in any browser. They carry `git.dirty = true` (see LIMITATIONS.md).
