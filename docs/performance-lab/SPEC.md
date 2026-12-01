# Performance & Reliability Lab: build specification and contracts

Shared by every contributor to the lab. The lab demonstrates the REAL behaviour of Group Event registration (Redis Lua admission, Redis Streams fulfilment, PostgreSQL) to a professor. It is an engineering tool, not a product feature. Everything it reports must be measured from the real system; nothing is simulated, and an unmeasured value is shown as N/A, never 0.

## 0. Hard rules

- Branch `Dev_Performance_Lab`. Do not touch `main`. Do not commit or push (the lead does). No force push, no branch deletion.
- Do not rewrite Group Event business logic or change public API contracts. Allowed: minimal observability code, internal metrics config, a property-gated test-only fault switch, isolated test infrastructure.
- Never disable authentication, bypass constraints, weaken idempotency, fabricate results, or use mock metrics in live dashboards.
- All traffic, fault injection and data creation target ONLY the isolated Local Demo Docker stack (Compose project name from `$COMPOSE_PROJECT_NAME`, default `outdoor-demo`; the lead's stack is `outdoor-rc`). Never the dev databases on :5432/:8180, never production, no AWS.
- No destructive global resets (no `FLUSHALL`, no `down -v`, no DROP/TRUNCATE). Lab data is scoped by name prefix: Keycloak users `perf-lab-<n>`, events titled `Perf-Lab <runId>: <label>`.
- The browser only talks to the orchestrator (loopback). The orchestrator exposes ONLY allowlisted operations. No credential, token, authorization header or docker socket ever reaches the browser or any artifact.
- Orchestrator binds `127.0.0.1` by default.
- Local static assets only (no CDN). Plain HTML/CSS/JS; charts are hand-written SVG/canvas helpers or a vendored library file.
- English UI text, dark professional engineering-console look, readable on a projector, minimal animation.

## 1. Environment facts (verified in this repo)

- Demo stack: `deploy/local-demo/docker-compose.demo.yml` (+ `.env.demo`). Edge (nginx) `http://localhost:3000` routes `/api/*`; Keycloak `http://localhost:8181`, realm `outdoor-trip`; services have no host ports (the lab overlay publishes only `127.0.0.1:8084` for activity-service). Compose helper: `docker compose --env-file deploy/local-demo/.env.demo -f deploy/local-demo/docker-compose.demo.yml [-f deploy/perf-lab/docker-compose.perf.yml] ...`.
- Auth: Keycloak password grant on the demo-only client `demo-seeder` (secret `DEMO_SEEDER_CLIENT_SECRET` in `deploy/local-demo/.env.demo`), user `demo-admin` (realm role `event-admin`) for event creation/cancel. Keycloak admin API (`KEYCLOAK_ADMIN`/`KEYCLOAK_ADMIN_PASSWORD` in `.env.demo`, master realm `admin-cli`) creates lab users `perf-lab-0001..` (idempotent; password = `DEMO_USER_PASSWORD`). Access token lifespan is 300 s: fetch tokens right before the measured phase. The orchestrator reads `.env.demo` server-side only.
- Existing harness to reuse: `Project/Frontend/e2e/group-events/{helpers.mjs,keycloak.mjs,keycloak-admin.mjs,run.mjs}` (Node 22, no deps) and `deploy/local-demo/seed/verify.py`.
- Activity API (see `docs/features/015-group-events-api-contract.md`): `POST /api/group-events` (admin), `POST /api/group-events/{id}/cancel` (admin), `GET /api/group-events[?scope=&status=&page=&size=]`, `GET /api/group-events/{id}`, `POST /api/group-events/{id}/registrations` (202 QUEUED / 200 current state / 409 FULL|NOT_OPEN|CLOSED|CANCELLED / 503 with `outcome`), `GET /api/group-events/{id}/registrations/me` (status CONFIRMED|PENDING|QUEUED|FAILED(reason)|NOT_REGISTERED...), `DELETE /api/group-events/{id}/registrations` (204), `GET /api/group-events/registrations/me`.
- Redis keys: per event `groupevent:{id}:seats` (remaining counter), `groupevent:{id}:admitted` (set of subjects), `groupevent:{id}:meta` (hash); stream `groupevent:registrations`, consumer group `group-event-registration`, DLQ `groupevent:registrations:dlq`. Read exact names in `GroupEventSeatStore.java` and `redis/*.lua`.
- PostgreSQL `activity_db` (tables `group_events`, `event_registrations`, see Flyway V1-V3): capacity authoritative in `group_events.capacity`, persisted seats in `seats_taken`; active registration statuses = `RegistrationStatus.ACTIVE_STATUSES`; failures persist `failure_reason`. Read-only access for the lab: `docker compose exec -T postgres psql -U $POSTGRES_USER -d activity_db -At -c '<allowlisted read-only SQL>'`, and `docker compose exec -T redis redis-cli ...` for read-only commands (GET, SCARD, XLEN, XPENDING, XINFO, HGETALL...). SQL/commands are fixed strings in code (parameters validated as UUIDs), never taken from the browser.
- Existing metrics (activity-service, Micrometer, Prometheus at `/actuator/prometheus`): `groupevent_admission_total{outcome}`, `groupevent_fulfillment_total{result}`, `groupevent_fulfillment_retries_total`, `groupevent_fulfillment_failed_total{reason}`, `groupevent_fulfillment_dead_lettered_total`, `groupevent_compensation_total{result,path}`, `groupevent_registration_latency_seconds*` (timer: admission-to-terminal), `groupevent_redis_release_failed_total`, `groupevent_stream_pending` (gauge), `http_server_requests_seconds_bucket` (histogram on), JVM/Hikari/system defaults. Check the actual names by scraping `http://127.0.0.1:8084/actuator/prometheus` once the lab overlay is up; document what exists.
- Added by this work (contract; names below are Prometheus-side): `groupevent_stream_length` (gauge, main stream XLEN), `groupevent_stream_lag` (gauge, entries not yet delivered to the group: from `XINFO GROUPS` `lag`), `groupevent_stream_pending` (gauge, exists; XPENDING count), `groupevent_stream_dlq_length` (gauge), `groupevent_fulfillment_reclaimed_total` (counter: pending entries reclaimed via XCLAIM), `groupevent_registration_latency_seconds_bucket` (enable histogram buckets), `groupevent_admission_seconds_*` (timer around the admission call, histogram), `groupevent_perf_fault{mode}` (gauge 1 when a lab fault is active). Gauges are read from Redis at most once per second (cached), never per request. No user/event/subject labels anywhere.
- Test-only fault switch in activity-service (see section 4) exists ONLY when `activity.perf-lab.enabled=true` (default false; set only by the lab overlay).

## 2. Orchestrator API (host Node 22 process, `perf-lab/server`, default `127.0.0.1:8099`)

All JSON. No endpoint accepts SQL, shell, URLs or file paths.

- `GET /api/health` -> `{ env: {...hardware/runtime/gitCommit/appVersion/compose project}, services: { edge, keycloak, activity, postgres, redis, prometheus, grafana: "UP"|"DOWN"|"UNKNOWN" }, state: "IDLE"|... , grafanaUrl }`
- `GET /api/scenarios` -> array of `{ id:"S01".., key, title, summary, concepts[], params:[{name,label,type,default,min,max,step,unit,presets?}], invariants:[{id,name,expected}], sourceFiles[], tests[], limitations[], warnLargeAt? }`
- `POST /api/runs` body `{ scenario:"S02", params:{...} }` -> `202 { runId }`; `409` if a run is active; `400` when params are outside the declared bounds (server-side clamps/limits are enforced, UI limits are not trusted).
- `GET /api/runs/current` -> current run summary or `null`.
- `GET /api/runs/{id}/events` -> Server-Sent Events. Event names: `state` (`{state, at}`), `progress` (`{phase, done, total, message}`), `sample` (one real time-series sample, see below), `kpi` (partial KPI object, only measured values), `log` (`{level,message}`), `done` (`{status}` with the full result). Replays via `?from=<seq>`; each event carries `seq`.
- `POST /api/runs/{id}/stop` -> stops generating traffic, restores any fault, then runs verification on whatever happened; final status `STOPPED`. Never cancels admitted registrations.
- `GET /api/runs` -> history index (newest first): `{runId, scenario, startedAt, status, gitCommit, summary}`.
- `GET /api/runs/{id}` -> the full result JSON (section 3). `GET /api/runs/{id}/export?format=json|csv|html`. The html export is one self-contained offline file (inline CSS/JS/data, banner `RECORDED TEST RUN`).
- `GET /api/compare?a=<runId>&b=<runId>` -> side-by-side KPI/invariant diff of two runs (same scenario).
- Static UI served from `/` (`perf-lab/ui`). Artifacts live in `perf-lab/results/<runId>/` (git-ignored except a curated `perf-lab/recorded/` set that the lead promotes after verification).

Run states: `IDLE | PREPARING TEST DATA | WARMING UP | RUNNING | VERIFYING | PASS | FAIL | INCONCLUSIVE | STOPPED`. Final status rule: any FAIL invariant -> FAIL; else any INCONCLUSIVE invariant or a measurement that could not be collected -> INCONCLUSIVE; else PASS.

Time-series `sample` (about 1 per second, collected during RUNNING and the VERIFYING wait, all from real reads): `{ seq, t (ms since start), http:{ total, byStatus:{"202":n,...}, errors }, redis:{ seats (remaining counter of the primary event, or null), admitted (SCARD, or null), streamLen, streamPending, streamLag, dlqLen }, pg:{ confirmed, failed, queued?:null, active }, latencyWindow:{ admissionP50Ms, admissionP95Ms, admissionP99Ms } }`. Null = not measured.

## 3. Result JSON (`perf-lab/results/<runId>/result.json`, schema version 1)

```
{ schemaVersion:1, runId, scenario:{id,key,title}, startedAt, endedAt, durationMs, status,
  git:{commit,branch,dirty}, app:{version}, environment:{os,arch,cpu,cpus,memoryGiB,node,docker:{cpus,memoryGiB},composeProject,note},
  config:{...params, effective limits},
  events:[{label,id,capacity,initial:{seatsRedis,seatsTaken,confirmed,status},final:{...}}],
  http:{ total, byStatus:{...}, businessRejections:{FULL:n,CLOSED:n,...}, infrastructureErrors:n, throughputRps:{avg,peak}|null, observedConcurrency:{peakInFlight,burstSpreadMs}|null },
  latency:{ admissionMs:{p50,p95,p99,max}|null, fulfillmentMs:{p50,p95,p99,max}|null },
  registrations:{ states:{CONFIRMED:n,FAILED:n,QUEUED:n,NOT_REGISTERED:n,...}, failedReasons:{...} },
  snapshots:{ pre:{redis:{...},pg:{...}}, post:{...} },
  invariants:[{ id, name, expected, observed, result:"PASS"|"FAIL"|"INCONCLUSIVE", source:"PostgreSQL verification query"|"Redis inspection"|"Status API"|"HTTP responses", at }],
  kpis:{ totalRequests, distinctParticipants, capacity, acceptedAdmissions, confirmed, rejected, duplicateRequests, duplicateActiveRecords, oversold, remainingInventory, pending, compensations, throughputRps, p95AdmissionMs, p99AdmissionMs, p95FulfillmentMs },   // null when not measured
  recovery:{ type:"A_CONSUMER_PAUSED_BEFORE_READ"|"B_CONSUMER_STOPPED_AFTER_READ_BEFORE_ACK", acceptedBefore, unreadLag, pendingEntries, reclaimed, recoveryMs, timeline:[{t,event}] }|null,
  samples:[ ...as in sample events... ],
  grafana:{ from, to },
  limitations:[ ... ], log:[ ... bounded ... ] }
```
Never store tokens, passwords, Authorization headers or emails. Participant identifiers are `perf-lab-NNNN` only (they are synthetic accounts).

## 4. Fault switch (activity-service, test-only)

Property `activity.perf-lab.enabled` (env `ACTIVITY_PERF_LAB_ENABLED`, default false) and shared secret `activity.perf-lab.key` (env `ACTIVITY_PERF_LAB_KEY`, no default; endpoint inactive without it). When enabled, a controller under `/internal/perf-lab/consumer` (NOT routed by the edge; reachable only on the published loopback port) requires header `X-Perf-Lab-Key`, and offers `GET status`, `POST mode` body `{ "mode": "NONE" | "PAUSED_BEFORE_READ" | "STOP_AFTER_READ" }`:
- `PAUSED_BEFORE_READ`: the consumer poll does nothing (no read, no recovery). Admissions keep being accepted and accumulate as unread stream lag.
- `STOP_AFTER_READ`: the poll reads new entries (XREADGROUP) but does not process or acknowledge them, simulating a crash between read and acknowledgement. They become pending with delivery count 1.
- `NONE`: normal; pending entries are then recovered by the existing XPENDING/XCLAIM logic after `min-idle`.
No authentication bypass, no production default, no effect on admission, and the mode is exported as `groupevent_perf_fault{mode}`. Automatic reset to NONE after a bounded time (default 300 s) so a forgotten fault cannot persist. The lab overlay sets `ACTIVITY_REGISTRATION_MIN_IDLE=5s` (the app default 30 s stays unchanged) to keep recovery demonstrations short.

## 5. Scenarios (id, defaults, limits)

Each scenario: create/identify isolated `Perf-Lab` events through the real admin API, prepare users and tokens BEFORE measuring, snapshot pre-state (Redis + PostgreSQL), run, wait for terminal states with bounded polling, snapshot post-state, evaluate invariants, write artifacts. Never fabricate; if data cannot be read -> INCONCLUSIVE (or BLOCKED log) not PASS. Expected business rejections (409 FULL/CLOSED/NOT_OPEN/CANCELLED) are NOT infrastructure failures; 5xx, timeouts and connection errors are.

- **S01 Baseline**: 20 users, 100 seats, one join each at a modest pace. Invariants: every successful admission reaches a terminal state; no duplicate active registrations; no overselling; inventory converges (Redis seats = capacity - confirmed when quiescent; PostgreSQL seats_taken = confirmed).
- **S02 Flash crowd / overselling**: default 200 users / 10 seats, synchronized burst (all tokens ready, requests released together: record observed peak in-flight and burst spread). Presets 40/10, 100/10, 200/10, 500/50, 1000/100 (1000 only when the lab is healthy; otherwise record the limit). Invariants: confirmed <= capacity (oversold = max(0, confirmed - capacity)); no duplicate active; remaining >= 0; if enough valid requests succeeded all seats are used; rejected requests consumed nothing.
- **S03 Duplicate registration**: one user, 100 concurrent joins, capacity 10. Invariants: exactly one active registration; exactly one net seat; no duplicate DB rows; repeated joins gave valid idempotent outcomes (202 then 200). Report duplicate requests (count) separately from duplicate records (count).
- **S04 High concurrency**: 100/200/500/1000 virtual users, ramp, duration, arrival rate, capacity per event, number of events (default sized so successful admissions dominate, not full rejections). k6 (Docker image, pinned) generates load from a prepared tokens file, remote-writing to Prometheus; the orchestrator verifies afterwards. Reports RPS, admission P50/P95/P99, fulfilment P50/P95/P99, status distribution, infrastructure error rate. Document hardware; never claim production scale.
- **S05 Consumer recovery**: case A `PAUSED_BEFORE_READ` and case B `STOP_AFTER_READ` (selectable). Record accepted-before, unread lag, pending count, reclaimed count (`groupevent_fulfillment_reclaimed_total` delta), recovery duration, final states. Invariants: no accepted request lost; no duplicate effects; no overselling; all accepted reach terminal states after recovery. State which case ran. Restore `NONE` in all exit paths.
- **S06 Inventory compensation**: admit users while the consumer is `PAUSED_BEFORE_READ`, then admin-cancel the event (a verified permanent fulfilment failure), restore the consumer, and verify FAILED + reason + compensation, final inventory, idempotent equivalents (repeat the participant's DELETE: 204, no inventory change), and that released capacity is usable (use a second event variant where the failure is a seat-less condition if needed; read `RegistrationFulfillmentService`/consumer for the real failure paths and pick the one that actually releases inventory; state which was used).
- **S07 Eligibility**: events not yet open, closed, cancelled, full; concurrent joins. Invariants: 409 with the right code, no admission, no inventory change, no unresolved registration.
- **S08 Cancellation and rebooking**: capacity N filled and confirmed; cancel one; verify release; another user registers; optionally concurrent cancel + register. Invariants: no overselling, no double release, a released seat is allocatable. Document that cancelling a still-QUEUED admission is a no-op (not changed).

Common limits: max users 1000 (confirmation dialog above 500), max duration 300 s, one run at a time. Cleanup: admin-cancel the run's events at the end (idempotent); leave users; always restore the fault mode.

## 5b. Cache Performance and Consistency (C01-C12)

Experiments for the four-layer Group Event read path (L0 request scope, L1 Caffeine, L2 Redis, L3 PostgreSQL; design in `docs/MULTI_LAYER_CACHE_DESIGN.md`). They run through the same orchestrator, state machine, event stream, artifacts, replay and export as S01-S08, but the verifier compares **per-replica counter deltas** (a snapshot before and after each measured phase), the replicas' own state, PostgreSQL and the HTTP answers instead of registration inventory. Scenarios of kind `cache` are listed by `GET /api/scenarios` with `kind: "cache"`, `group: "cache"` and `needReplicas`.

Lab-only controls (activity-service, `/internal/perf-lab/cache/**`, header `X-Perf-Lab-Key`, loopback, exist only with `ACTIVITY_PERF_LAB_ENABLED=true`): read state of one event (L1 revision and watermark, L2 data revision and fence, lock held, gate), evict only one event's read-cache entries, switch the read strategy (`FULL`, `LOCAL_SINGLE_FLIGHT`, `UNCOALESCED`, `UNCACHED`), fail the READ-CACHE Redis client of one replica (never Redis itself), drop pub/sub invalidations of one replica, switch its anti-entropy sweep, arm/release a one-shot pause between origin load and population, read the replica's `otc.cache.*` counters. Every switch is returned to neutral in `finally`.

Replicas: `scripts/perf-lab-up.sh --instances 2` starts a second replica of the same service on `127.0.0.1:8085` (the first stays on 8084). Scenarios that need it end `BLOCKED` with that instruction when it is missing.

| Id | Question | Key evidence |
|---|---|---|
| C01 | Cold read: every layer misses, one origin load, all layers hold the DB revision | L0/L1/L2 miss counters, origin loads, L1/L2/fence/PostgreSQL revision |
| C02 | Warm reads load nothing from PostgreSQL | origin loads = 0, L1 hits = reads, identical bodies, latency percentiles |
| C03 | L0 memoizes within ONE request only | focused unit-test class run by an allowlisted Maven command (no production endpoint reads twice) |
| C04 | Stampede: N readers on one cold key, 4 configurations | origin loads per configuration (application and database), leaders, coalesced, P50/P95/P99 |
| C05 | Two replicas, one cold key: one origin load | per-replica reads (both served), lock acquired/contention, independent L1, shared L2 |
| C06 | Stale rebuild race (version 1 vs version 2) | gate state, PostgreSQL revision 2, fence 2, `fence.rejected{stale_version}`, sampled L1/L2 revisions |
| C07 | Cross-instance invalidation latency | polling both replicas every 10 ms, relay vs pub/sub counters |
| C08 | Redis failure: L1 serves, cold reads fall back through ONE bounded load, admission unaffected | fallback and bulkhead counters, join 202 then CONFIRMED |
| C09 | Hot-key benchmark, uncached vs multi-layer (k6, interleaved trials, median and min..max) | throughput, latency, loads, database scans, CPU, memory, Hikari |
| C10 | Lock lease expiry: old owner cannot release or overwrite | `fence.rejected{not_owner}`, `lock.ownership.rejected{populate,release}`, 2 total loads |
| C11 | Missed invalidation: bounded staleness, sweep on and off | stale duration of replica 2 (sweep ON about its interval; OFF bounded by the 15 s TTL) |
| C12 | Cache penetration: unknown ids | 404 contract, one load for repeated reads, Caffeine size, Redis key growth |

Database cross-check: `pg_stat_user_tables` (`seq_scan + idx_scan` of `group_events`) is read after the lab has been quiet for 11.5 s (PostgreSQL flushes idle backends' statistics only every ~10 s) and compared with the application's origin loads plus a **measured background rate** (the postgres exporter scans the table about 0.6 times per second; calibrated once per process in about 25 s). Fewer than 20 loads cannot be separated from that background: the invariant is then **NOT RUN**, never PASS.

Result schema: the S01-S08 envelope plus `kind: "cache"` and a `cache` block (`replicas`, `phases[]` with `delta` {reads, layers, origin, singleFlight, lock, fence, invalidation, fallback}, per-replica deltas, `dbScans`, client latency; `comparison[]`, `runs[]` for trials, `timeline[]` with real timestamps, `extra`). `environment.stack` records Java, Spring Boot, Caffeine, Lettuce, Micrometer, Redis and PostgreSQL versions, the image id and the JVM options.

## 6. Invariant definitions (use exact SQL/Redis from the code, quiescent vs in-flight)

Quiescent (no QUEUED/PENDING work, stream pending = 0, lag = 0): `seatsRedis + confirmed = capacity`; `seats_taken = confirmed`; `SCARD admitted` = confirmed + (in-flight)=0. While in flight, do not assert conservation; assert only safety (confirmed <= capacity, seats >= 0, no duplicate active). Failed-after-compensation rows hold no seat. A registration CANCELLED is not active.

## 7. Monitoring (deploy/perf-lab)

`docker-compose.perf.yml` overlay + separate project services (profile `monitoring`): Prometheus (pinned, remote-write receiver enabled), Grafana (pinned, provisioned datasource + 4 dashboards, anonymous viewer off; admin password from `.env.perf` generated by `scripts/perf-lab-up.sh`, git-ignored), postgres_exporter and redis_exporter (read-only roles/queries, pinned arm64-capable images), k6 as an on-demand service (`profiles: [k6]`). Scrape: activity-service `/actuator/prometheus` inside the Docker network; exporters; Prometheus itself; no public actuator exposure (edge doesn't route it). Dashboards are version-controlled JSON under `deploy/perf-lab/grafana/dashboards/`, generated by `deploy/perf-lab/grafana/build_dashboards.py` (checked in alongside the JSON), with units, thresholds and descriptions; no panel for a metric that does not exist.

1. **Group Event Business Correctness**; 2. **Load Test and API Performance** (k6 metrics + http server metrics; business 409 shown separately from infrastructure errors); 3. **Redis Streams and Reliability**; 4. **Application and Infrastructure** (JVM, GC, threads, CPU, Hikari, Postgres, Redis). Application-wide counters are labelled as such; authoritative per-run outcomes come from the verifier results.

## 8. Scripts and docs

`scripts/perf-lab-up.sh [--build]`, `perf-lab-down.sh`, `perf-smoke.sh`, `perf-suite.sh` (see section 14 of the brief: reuse images, no rebuild unless `--build`, preserve volumes, never global resets, always restore faults). Docs under `docs/performance-lab/`: README, architecture (with diagram), experiment specs, metric reference, startup, dashboard inventory, artifact spec, verification methodology, `PERFORMANCE_LAB_DEMO.md` (5-8 minute English runbook + offline fallback with recorded runs), known limitations, and `docs/performance-lab/LEARNING_GUIDE_ZH.md` (Chinese learning guide with real file/command references).
