# Event-driven experiments: notes for the lead (workers D1 and D1b)

Working notes, not a final document. Everything below was observed on the running stack, not copied from documentation. Times are 2026-12-01; run ids are `YYYYMMDD-HHMMSS` in the lab host's local time (UTC-8); Prometheus and container clocks are UTC.

## What exists

- `perf-lab/server/lib/events/`: `kafka.js` (allowlisted Kafka CLI in the broker container; read-only tools are retried 3 times, the producer never), `connect.js` (Connect REST), `compose.js` (container control), `notif.js` (notification-service lab endpoints), `pgx.js` (read-only SQL as `perf_ro`), `prom.js`, `live.js` (`GET /api/events/live`), `helpers.js`, and (D1b) `preflight.js` (retried reachability, "pipeline is really streaming").
- `perf-lab/server/events-run.js` (run lifecycle), `scenarios/events-{common,a,b,scenarios}.js` (E01..E18; E01-E04 and E09-E11 implemented at that time; ALL of E01-E18 are implemented since worker D4, see the last section), `lib/report-events.js`.
- `EventsLabController` (activity-service, lab flag): `GET /clock`, `POST /touch/{id}`, `POST /rollback-tx`. Not changed by D1b, so the activity image was not rebuilt.
- CLI: `node perf-lab/server/cli.js events [--only E01,E04] [--repeat 3] [--no-wait]`; `scripts/perf-suite.sh --events [...]`, `scripts/perf-smoke.sh --events`. Before each run the CLI waits (up to 5 minutes) for a 1-minute host load average below 8; the load at the start and end of every run is stored in `environment.loadAverage` and in the run notes. `cli.js run E10 '{"gateOn":"consumer"}'` runs one experiment with parameters.

## Preflight (D1b)

1. **Reachability** (edge, Keycloak, PostgreSQL, Redis): HTTP probes with a 10 s timeout; PostgreSQL through the exporter's `pg_up` or a `perf_ro` psql session (90 s); Redis through the exporter's `redis_up` or the replica's own L2 read. Three rounds, 7 s apart; a service that answers late passes. Only a probe that fails in every round blocks, and the reason lists what each round saw. The old preflight used one `docker compose exec` ping with a 5 s limit and one 2.5 s HTTP probe, and blocked E02, E04 and E09 five times (history below).
2. **Pipeline is really streaming**, per experiment (the `streaming` field of the scenario, also in `GET /api/scenarios`): connector and tasks RUNNING (Connect REST); replication slot `active = true` in `pg_replication_slots` (Prometheus as fallback); the consumer group has members (`kafka-consumer-groups --describe`, consumer-id column); both replicas in mode CDC with `otc_cdc_consumer_running = 1`; the notification-service listener running. A connector that says RUNNING while its slot is inactive is reported as exactly that (observed during the Connect incident of 19:10 UTC). Not streaming after 3 rounds: `BLOCKED` with the component, the reason and the remedy. The observed states are written to `events.components` (debezium, consumer, postgres, redis).
3. **During the run**: the creation record of every synthetic event is the first proof that the pipeline streams in this run. If it does not advance the fence within 45 s the pipeline is observed again: not streaming gives BLOCKED, streaming but slow gives a measurement gap. After the run the pipeline is observed once more; one that is not streaming at the end is a measurement gap (the run cannot be PASS).
4. A scenario error before the evidence is complete now produces a summary that says so (E04 used to report "no summary").

The BLOCKED path was verified for real: connector `otc-cache-cdc` was paused through Connect REST, E01 ended `BLOCKED` in 18 s (`20261201-113847-e01-cfcc`: "connector otc-cache-cdc is PAUSED, tasks [PAUSED]" plus the remedy), the connector was resumed, and the next E01 passed. The "RUNNING but slot inactive" case is covered by a node test, not reproduced live (it needs a Connect rebalance).

## Root causes of the earlier failures

**E02 / E04 / E09 BLOCKED ("not reachable: postgres / redis / edge, keycloak")** (`103016-e02-e520`, `103123-e02-1226`, `104047-e09-c197`, `105845-e04-f57e`, `110834-e09-f55a`): lab bug. PostgreSQL and Redis were checked by a single `docker compose exec` ping with a 5 s limit, the edge and Keycloak by one 2.5 s HTTP probe; the Docker VM answered slowly while the host was overloaded (observed: a Redis health call of 73 s, a Kafka CLI call of 154 s, a lab-host to VM clock offset of -24 s and -49 s). The services were up. Fixed by the retried probes above.

**E04 INCONCLUSIVE with no summary** (`103709-e04-d5c9`): lab bug, two parts. (1) The first Kafka CLI call (`kafka-get-offsets.sh` in the warm-up, via `docker exec`) failed once while the VM stalled (clock offset -49 s) and the scenario error ended the run; (2) the result builder had no text for "ended by an error", so the summary was "no summary". Fixed: read-only Kafka tools are retried and the summary names the error or the first gap. The scenario is sound: with the preflight in place it passes (10, 100 and 500 duplicates and a 20-event burst with 200 interleaved copies each give exactly one inbox row, one projection row and one intent per logical event; the duplicate counter equals the physical copies read back from Kafka). Every phase uses a fresh event id, because the lab endpoint creates new event ids on each call.

**E10 FAIL, twice** (`104201-e10-63d5`, `111113-e10-57bd`): not a product defect; both were the pipeline not delivering, which the lab did not detect. Evidence:
- With the pipeline healthy the same experiment passes in 47-319 ms (commit to fence), with reader A paused on the replica that hosts the CDC consumer and on the other replica (`112814-e10-7fe8`, `114216-e10-c346`, `114206-e10-8146`). A reader paused at the lab gate does not block the consumer's JVM; this was tested directly (the experiment now takes `gateOn = consumer | other`), and the consumer's code path (L1 `compute`, the Lua fence, the publish) does not wait for the gate (`beforePopulate` runs outside the L1 `compute`).
- Run 2 (`111113`, started 19:11 UTC): Prometheus `pg_cdc_slot_active{slot_name="dbz_cache_slot"}` was 0 from about 19:11:15 to beyond 19:16, `dbz_outbox_slot` was 0 from before 19:10: the Connect worker had rebalanced after Kafka CPU saturation while the connectors reported RUNNING. Nothing was streamed, not even the creation record of the event (the run recorded that gap but went on). The "fence advanced 30 458 ms after the cancel" was NOT CDC: zero Kafka records existed, and 30 s after the gate was armed the gate released itself (`CacheLabControls.MAX_PAUSE` = 30 s); reader A then populated, found the event's fence missing (its creation record never streamed) and `populateWithFenceRecovery` initialised the fence from the database (`initFence`, revision 2). That is why stale rejections were 0 and `NEXT_READ_V2` failed.
- Run 1 (`104201`, 18:42 UTC): the cache slot was inactive from 18:44:35 to about 18:44:55 (connector task restarting), consumer-group lag stayed 0, and the revision-2 record reached its Kafka partition at about 18:45:47, some 35 s after the commit (VM stalls, clock offset -24.9 s). The lab waited 30 s.
- Lab defects found on the way, all fixed: the fence wait (30 s, later 90 s) was not matched to the gate's own 30 s auto-release, so a long wait stopped being a race (the bound is now 20 s); the run did not check that the pipeline was streaming; `FENCE_ADVANCED_BY_CDC` was INCONCLUSIVE when a Kafka record existed but the fence did not move (now FAIL: the consumer did not apply a record that was there) and FAIL when no record existed (now INCONCLUSIVE: the pipeline did not deliver). When the fence does not advance, the run now records slot state, group lag and the consumers' counters at that moment, and a measurement gap.
- Assignment fact: the cache consumer group has two members and three partitions; partitions 0 and 1 belong to one replica and partition 2 to the other (`kafka-consumer-groups --describe`), so which replica applies an event's record depends on that event key's partition (the E11 runs show both orientations). E10 observes the consumer replica from the `applied` counters around the creation record.

## Allowlists (exact)

- Kafka tools (inside the `kafka` container, `docker exec`, no shell): `kafka-get-offsets.sh`, `kafka-console-consumer.sh`, `kafka-consumer-groups.sh --describe`, `kafka-console-producer.sh`. Read topics: `otc.public.group_events`, its `.DLT`, `events.Registration`, its `.DLT`, `events.LabDirect`, `events.LabOutbox`. Produce topics: `otc.public.group_events`, `events.Registration`, `events.LabDirect`, `events.LabOutbox` (every record carries the header `x-lab-synthetic:true`, single-line JSON, key from a restricted character set). Groups: `cache-invalidation`, `notification-service`. Heap of every tool JVM: 64 MB.
- Connect REST (`127.0.0.1:8183`): connectors `otc-cache-cdc`, `otc-domain-outbox`; actions status, pause, resume, restart.
- Container control: services `kafka-connect`, `notification-service` of the project; actions stop, start, kill, pause, unpause; never kafka, postgres, redis or any other service (not used by E01-E11).
- SQL: fixed query templates over `activity_db` and `notification_db` as the SELECT-only role `perf_ro`.
- Prometheus: instant queries from a fixed template table.

## Run manifest (`perf-lab/recorded/`: 46 event runs, copied whole; nothing deleted or edited)

**Final-code runs** (after the last code change; wall-clock 11:39:55 to 11:42:42; host load average at start 4.0 to 5.6, below the limit of 8; every one on the repaired harness). All PASS:
`113955-e01-044c`, `114010-e01-62fc`, `114024-e01-42a0` (E01 three times); `114042-e02-ece0` (E02); `114118-e03-d46e` (E03); `114134-e04-8885` (E04); `114152-e09-960b` (E09); `114206-e10-8146` (E10, reader A on the replica that does not host the consumer); `114216-e10-c346` (E10, reader A on the consumer's own JVM, `gateOn=consumer`); `114225-e11-8821`, `114233-e11-b10c`, `114239-e11-1080` (E11 three times).

**Pre-final runs of the repaired harness** (the same harness before two small edits, the wording of a remedy and the diagnostics block of E10; kept as history and as stability evidence): `112643-e10-2c3b`, `112814-e10-7fe8` (E10 diagnosis, the second with `gateOn=consumer`), `113245-e04-ffb5`, `113319-e01-ddc1`, `113333-e02-cfc4`, `113414-e03-263c`, `113433-e09-94b4`, `113447-e11-0ff9`; the batch `113541-e01-8661`, `113556-e01-722e`, `113609-e01-7496`, `113627-e02-a34d`, `113703-e03-795c`, `113720-e04-310f`, `113736-e09-ec78`, `113750-e10-e547`, `113803-e10-7b92`, `113813-e11-c58c`, `113819-e11-9b8e`, `113826-e11-40d1`; `113847-e01-cfcc` (BLOCKED on purpose: the cache connector was paused to prove the streaming preflight) and `113924-e01-bde1` (E01 right after the connector was resumed). All PASS except the intended BLOCKED.

**Early / superseded runs of worker D1** (old harness; kept as history; the BLOCKED ones were harness failures, not findings about the product):

| Run | Verdict | Why superseded |
|---|---|---|
| `102846-e01-d22f` | PASS | early, first implementation |
| `103016-e02-e520`, `103123-e02-1226` | BLOCKED | brittle preflight (single slow ping); the services were up |
| `103233-e02-a4f9` | PASS | early |
| `103511-e03-eb5f` | PASS | early |
| `103709-e04-d5c9` | INCONCLUSIVE | one Kafka CLI failure during a VM stall; no summary |
| `104047-e09-c197` | BLOCKED | brittle preflight |
| `104201-e10-63d5` | FAIL | pipeline delivered the record about 35 s late after a connector task restart; see root cause |
| `104733-e11-2252` | PASS | early |
| `105845-e04-f57e` | BLOCKED | brittle preflight (Redis probe) |
| `110834-e09-f55a` | BLOCKED | brittle preflight (edge and Keycloak probes) |
| `111113-e10-57bd` | FAIL | Debezium slot inactive while the connectors reported RUNNING (Connect incident); see root cause |

## Observations that matter for the next step

1. **The Docker VM stalls under host load.** `kafka-get-offsets.sh` took 154 s, a Redis health call 73 s, the lab-host/VM clock offset jumped to -24 s and -49 s, and one Debezium commit-to-Kafka interval was 6.5 s (about 100 ms when calm). On the calm host of the final runs a Kafka CLI call took about 1 s and the clock offset was -2 ms. Keep the host calm while measuring.
2. **Clock offset is measured, not assumed.** `GET /clock` on the activity-service is polled 7 times per run; the smallest round trip gives the offset. Container-side timestamps (Debezium `source.ts_ms`, Kafka record time, application meters, database `now()`) share one VM clock.
3. `otc.cdc.latency.commit_to_*` timers are used only when exactly one sample was added in the interval; otherwise the figure is reported as not measured.
4. The partition of an event key is computed with Kafka's murmur2 (verified against real records).
5. Java tests of `EventsLabController` compile but could not be executed on the loaded host (Testcontainers' Kafka failed to start); they need a run on a calm machine.
6. Final E01 runs (three runs of five changes each): commit-to-CDC (Debezium `ts_ms` minus `source.ts_ms`) p50 61 to 90 ms; CDC-to-Kafka (record timestamp minus `ts_ms`) p50 47 to 61 ms; Kafka-to-consumer p50 8 to 9 ms; commit-to-fence (application timer, isolated samples) p50 109 to 161 ms; end-to-end (fence and both L1 caches invalidated, observed by the lab) p50 124.5 to 178 ms, max 214 ms.

## Not done (next step)

E05-E08 and E12-E18 are the next worker's: registered stubs that end `NOT RUN`, each with `notRunReason` and `faults: []`. The container-control module is in place but unused by E01-E11. Product defects found: none.

---

# Worker D2: failure-recovery experiments E05-E08, E12-E14, E17

All run on the live stack (CDC mode, 2 replicas, notification-service, both connectors), 2026-12-01 20:05-21:15 UTC (run ids are lab-host local time, UTC-8). Node tests: `cd perf-lab && npm test` = 79 tests, 0 failures (E-series fault tests in `server/test/faults.test.js`). `EventsLabControllerTests` (Java, run at the end with nothing else of the lab running): 10 tests, 0 failures. `scripts/events-verify.sh`: ALL CHECKS PASSED at the end.

## What was added

- `lib/events/fault.js` (limits, group-lag arithmetic, `restoreStack` run in every experiment's cleanup, `waitNotifReady`, `waitConnectorsRunning`, DLT view), `lib/events/envelope.js` (synthetic registration envelopes v1 / additive v2 / v99 / missing field), `compose.js` (`inspect`, `dieEvents`: read-only `docker events` for the `die` events of the two allowlisted containers), `notif.js` (`faults`, `publishPoison`, `replay`, `metrics` from the actuator scrape: `otc_consumer_retries_total`), `pgx.js` (inbox timestamps, E14 rows, outbox by aggregate ids), `prom.js` (`alertRules()`).
- Scenarios: `events-c.js` (E05, E06, E07), `events-d.js` (E08, E12, E13), `events-e.js` (E14, E17). CLI `events` now includes them (fault experiments last). E15, E16, E18 are still NOT RUN placeholders.

## Final results (calm host: 1-minute load 3.5 to 5 at the start unless noted)

| Exp | Run | Verdict | Key numbers |
|---|---|---|---|
| E05 | `120912-e05-a044` | PASS | exit 137 from docker events; 8 reads 3.6 s apart while the endpoint was unreachable: inbox 0 / intent 0 / projection 0; group lag 1; after restart inbox 1, intent 1, processed 1 duplicate 0; crash-to-effect 9.3 s (endpoint back 5.7 s, listener+member 7.0 s) |
| E06 | `120935-e06-4b61` | PASS | 6 reads while down: inbox 1 / intent 1 / projection 1 (committed before the crash); restarted process: duplicate 1, processed 0; lag 1 -> 0; crash-to-redelivery 8.4 s |
| E07 | `131255-e07-837a` (N=200, 20 real + 180 synthetic), `124158-e07-fecc` (N=2000, under external load) | PASS, PASS | N=200: peak lag 200 (CLI and broker gauge), 0 inbox rows after a 15 s hold, drain 0.8 s = 254 events/s (320/s in `121004`), inbox 200, intents 200, lag 0. N=2000: peak 2000, drain window 120.6 s = 16.6 events/s with the host at load 5 -> 20 (not a calm measurement; shows the drain under contention) |
| E08 | `121834-e08-8f55` (pause both, 61 s), `122025-e08-6eb4` (Kafka Connect stopped, 62 s) | PASS, PASS | during: inbox 0, fence unchanged; slot lag +520 KB (8.5 KB/s) pause / +507 KB stop, retained peak 799 KiB / 1188 KiB (limit 256 MiB, never near); alert KafkaConnectorDown pending 20:18:59.8, firing 20:19:27.7 (43 s after the outage began), resolved 20:20:00.1 (pause run); stop run pending 20:20:42.6, firing 20:21:12.8, resolved 20:24:59.1; after: 51/51 events in the inbox, every CDC revision 2..52 present, fence and both L1 converged, slots active and `reserved` with the same names; slot lag back to 1.4 KiB 13 s after the resume (pause), 63 KiB after 202 s (stop: Connect needed about 3 minutes to start the connector tasks again) |
| E12 | `120650-e12-6869` | PASS | transient x3: failed +3, retries +3, processed +1, one effect; x7 (bound 6): failed +7, retries +6, dlt +1, no inbox row; permanent: failed +1, retries +0, dlt +1; poison + v99 + missing field: invalid +3, dlt +3 (UnsupportedSchemaException, InvalidEventException), bytes and key identical, `kafka_dlt-*` headers; follow-ups on all 3 partitions processed, lag 0; produced 9 = processed 4 + dlt 5; replay of the permanent-error record: HTTP 200, one effect, second replay duplicate +1, still one effect; replay of a missing offset: HTTP 422 |
| E13 | `120631-e13-7946` | PASS | 5 per kind: v1 and additive v2 applied (5 + 5 inbox rows, CONFIRMED v1 projections), v99 -> 5 DLT records (UnsupportedSchemaException), missing required field -> 5 DLT records (InvalidEventException), processed +10, invalid +10, dlt +10 |
| E14 | `120741-e14-c601` | PASS | N=60, every 5th fails: direct (UNSAFE, `unsafeBaseline: true`) committed 60, delivered 48, missing 12 (ids equal the skipped ids); outbox committed 60, delivered 60, missing 0, 60 outbox rows |
| E17 | `121101-e17-17b4` (both), `130535-e17-fee1` (connect, load 4.6 -> 13.8), `130734-e17-616b` (consumer, load 13.6) | PASS x3 | phase A 20/20 confirmed (join p95 12.9 ms), phase B capacity 10 with 15 simultaneous users: confirmed 10, rejected 5 (FULL), seats_taken 10, 0 duplicate active; outbox rows 20 -> 30 during the outage; Kafka 0 / inbox 0 (connect, both) or Kafka 30 / inbox 0 (consumer); catch-up 18.2 s (both), 85.5 s (connect), 130.1 s (consumer, dominated by start-up under load); inbox 30 = intents 30 = outbox 30 |

## Findings

- **Prometheus had no alert rules loaded** although the brief said so: the running `outdoor-demo-prometheus-1` had been created by the perf-lab overlay alone (no `rules.d` mount), `/api/v1/rules` was empty and the first E08 (`121158-e08-e693`, 182 s pause) saw no alert at all. Fixed by recreating only that container with the events overlay (`docker compose ... -f docker-compose.events.yml up -d --no-deps prometheus`; the data volume is kept); 9 rules loaded. E08 now reads `/api/v1/rules` first and reports the alert invariants INCONCLUSIVE (not FAIL) when the rule is not loaded. `scripts/perf-lab-up.sh` recreates Prometheus without the overlay, so this will happen again after it; re-run `scripts/events-up.sh`.
- **A PostgreSQL backend exited with code 2 at 20:34:55 UTC** and the postmaster restarted all server processes (crash recovery, 10 s, replication slots intact and active afterwards, no data lost). It happened while the host was at load 20 to 75 caused by another workload (a kind cluster, container `outdoor-control-plane`, at 250-480 % CPU, with Java pods starting; not started by the lab). No PANIC or error before it in the log; the lab's SQL is SELECT-only. Not attributed to the product; recorded as an infrastructure event (runs `122531-e07-27ab`, `122746-e17-9c58` are the casualties).
- **Restart times are load dependent.** Calm host: notification-service back in 5-6 s after a crash; Kafka Connect 16 s (E17 both). Under load: Connect 81 s (E17 connect), 188 s (E08 stop), notification-service 130 s (E17 consumer). This is why recovery times are reported with the load.
- No product defect found. After a pause/resume Debezium released the slot lag within 13 s (the 10 s heartbeat), as noted by worker A.

## Lab bugs found and fixed on the way

- E13 first run (`120558-e13-587c`): FAIL because the DLT exception class was read from `kafka_dlt-exception-fqcn`, which is always `ListenerExecutionFailedException`; the root cause is in `kafka_dlt-exception-cause-fqcn`. Fixed in `dltView`.
- E05 first run (`120808-e05-cbe8`): FAIL, a scenario error (`until()` returns `{value, ms}`; the code used the value directly). The crash itself happened and the stack restored itself. Fixed.
- E08 first run (`121158-e08-e693`): FAIL because the alert never fired (rules not loaded, above) and the WAL-release test was vacuous (the whole outage produced < 1 MiB, so a 1 MiB threshold was already met at the peak). The threshold is now max(64 KiB, 2 x baseline) and the run waits for the heartbeat flush.
- E05/E06: the window between the crash and the redelivery is only about 5 s on a calm host, so the database is read every 0.4 s while the endpoint is unreachable (8 and 6 reads).

## Measurement gaps / limitations (also in each result)

- E12: a replay of a NON-synthetic DLT record cannot be provoked from the lab (every lab record carries `x-lab-synthetic:true`); the refusal is covered by notification-service tests, the lab shows the refusal for a missing record (HTTP 422). The retry bound (6) is a parameter, not read from the service.
- E13: notification-service has no per-schema-version counter; versions are derived from the produced ids, the inbox and the DLT.
- E07 uses the real outbox path only for the first 20 events; the rest are synthetic valid envelopes produced by the lab.
- E05/E06 crashes are `Runtime.halt(137)` through the lab endpoint (real exit 137, restart by Docker `on-failure`), not host power loss.
- Kafka console-consumer header output is comma-split; only the exception class is used as DLT evidence.

## Manifest (new runs, copied whole to `perf-lab/recorded/`)

**Final-code runs (all PASS):** `121834-e08-8f55`, `122025-e08-6eb4`, `120912-e05-a044`, `120935-e06-4b61`, `131255-e07-837a`, `124158-e07-fecc` (N=2000, noisy host), `120650-e12-6869`, `120631-e13-7946`, `120741-e14-c601`, `121101-e17-17b4`, `130535-e17-fee1`, `130734-e17-616b`.
**Early / superseded:** `120558-e13-587c` (FAIL, lab bug), `120808-e05-cbe8` (FAIL, lab bug), `120831-e05-6763` (PASS, earlier snapshot sampling: one read), `121004-e07-c84c` (PASS, same code with older wording), `121158-e08-e693` (FAIL: no alert rules loaded + vacuous WAL threshold), `122531-e07-27ab` (INCONCLUSIVE, lab timeout during the host overload), `122746-e17-9c58` (INCONCLUSIVE, PostgreSQL crash recovery during the run), `123615-e17-9c0a` (STOPPED by the lab operator after Keycloak returned 500 during the overload).


---

# Worker D4: E15 (relay vs CDC), E16 (sustained throughput), E18 (trigger overhead)

2026-12-01, 21:30 to 00:40 UTC (run ids are lab-host local time, UTC-8). All three are implemented; `cd perf-lab && npm test` = 95 tests, 0 failures. `scripts/events-verify.sh`: ALL CHECKS PASSED at the end.

## What was added

- `scenarios/events-f.js` (E15), `events-g.js` (E16), `events-h.js` (E18); the registry no longer has stubs (the old stub named E16 "kafka-unavailable": wrong, E16 is sustained throughput and E17 covers outages; it and its summary were removed). CLI `events` runs them last (E18, E16, E15). `sc.maxRunningMs` lets a long experiment exceed the default 20 minute limit.
- `lib/events/compare.js` (median, bootstrap CI of the median difference with a seeded generator, Mann-Whitney U with tie and continuity correction, Hodges-Lehmann, sign agreement, `flattenMetrics`), `modeswitch.js` (the ONLY container operation outside the fault allowlist: recreates the two activity replicas with `ACTIVITY_READ_CACHE_INVALIDATION_MODE` = OUTBOX_RELAY or CDC through the stack's own `docker compose up -d --no-deps --scale activity-service=2 activity-service`; the Compose config hash for mode CDC equals the running replicas', so switching back restores the original configuration; always restored in a cleanup), `hoststats.js` (read-only `docker stats` and load), new read-only pgx templates (outbox scans, `pg_stat_database`, `pg_stat_wal`, many-id lookups, projections by distinct group event).
- Product-side, lab flag only: `Project/Backend/activity-service/.../perflab/TriggerCostLabController.java` (`/internal/perf-lab/events/e18/{setup,run,teardown,state}`) with `TriggerCostLabControllerTests` (6 tests, 0 failures). It builds a scratch schema `perflab_e18` (copies of the tables; the LIVE trigger definitions read with `pg_get_*def` and recreated on the copy), runs the same statements as `RegistrationFulfillmentService`, and drops the schema. Production tables, triggers and REPLICA IDENTITY are never altered (checked before and after in every run). The activity image was rebuilt for this (`outdoor/activity-service:local`; the previous image is kept as `outdoor/activity-service:pre-e18`) and both replicas were recreated once. No Flyway migration was touched.
- Lab robustness fixes found on the way (below).

## Final results

| Exp | Run | Verdict | Host load (1 min) at start / end | Key numbers |
|---|---|---|---|---|
| E18 | `143141-e18-f0f3` | PASS | 7.6 / 12.9 (external load, see below) | Part A (live, 100 registrations at 5/s): 1.00 change record per registration (Kafka count and the event's records agree), all with a before image, revision unchanged (1 -> 1), consumer `irrelevant` +100, `applied` +0, fence unchanged, 0 cache-outbox rows, 100 domain-outbox rows. 40 metadata updates: revision +40, 40 cache-outbox rows, 40 records, consumer applied +40. Whole-instance WAL about 19 KB per registration (36 WAL records, 268 full-page images in the window) is an UPPER BOUND: it includes the consumer's writes to notification_db and checkpoint full-page images. Part B (scratch, 4 rotated rounds x 200 tx per variant after a discarded warm round): WAL median per registration transaction BARE 1632 B, + domain outbox row 2632 B (+1000), + triggers 2632 B (+0: a seat change writes no cache-outbox row), + REPLICA IDENTITY FULL 2800 B (+168). Metadata update: 344 B, with triggers 576 B (+232), FULL 744 B (+168). Latency (JVM around the scratch transaction, labelled): outbox insert +1.7 ms (CI 1.3..2.3, same sign in all rounds, resolved); triggers and FULL: NOT resolved (host load moved from 7.6 to 12.9 during the run; per-round differences change sign). |
| E16 | `151601-e16-7bb6` (trial 1), `152030-e16-302b` (trial 2) | PASS, PASS | 4.7 / 2.8 and 2.2 / 4.9 | Rates 5, 10, 20 per second, 30 s each, registration and metadata units, 0 dropped iterations, 0 errors, 0 late starts above 2 %. Registration (outbox created_at -> inbox processed_at, n = 150 / 300 / 600): p50 115-130 / 106-107 / 109-111 ms, p95 189-191 / 176-185 / 169-184 ms, max <= 219 ms; produced = confirmed = outbox = inbox in every unit; consumed rate equals produced (18.7-18.9/s over the busy period at 20/s because that period includes the drain); drain 1.1-2.1 s; peak consumer lag sampled 0; slot lag back below 1.5 MB (outbox slot) within 3 s. Metadata (record timestamp minus source.ts_ms, n = 159 / 309 / 609): p50 100-103 ms, p95 165-178 ms, max <= 208 ms at every rate; probe commit-to-fence p50 90-123 ms (9 probes per unit); consumers' mean commit-to-fence 108-114 ms; every revision present in Kafka, fence = revision, drain about 1 s. Database: 14-46 commits/s and 11-110 KiB/s of instance WAL across units. No saturation was seen up to the rates tested. |
| E16 (probe) | `154017-e16-3dfe` | STOPPED by the lab operator (wrap-up) | 2.7 / 5.1 | Rates 30 and 40: registration@30 (900/900, e2e p95 182 ms) and metadata@30 (909 updates, commit-to-Kafka p95 174 ms) passed all unit checks; registration@40 was stopped at 614/1200 accepted. NOT a valid 40/s result, kept as evidence only. |
| E15 | `152948-e15-e0bc` | INCONCLUSIVE (by design: difference not statistically meaningful) | 2.3 / 3.3 (blocks 2.0-4.6) | 3 pairs OUTBOX_RELAY / CDC alternating (relay first), 150 measured updates per block (450 per mode), the update alternates between the replicas, seeded random pause. Commit-to-fence p50 relay 104.5 ms vs CDC 116.5 ms (CDC minus relay +12 ms, bootstrap 95 % CI 0..22.5, Mann-Whitney p 0.02, per-pair differences -3 / +23.5 / +18.5: the sign changes). p95 200 vs 184.5 ms, p99 208.5 vs 208 ms. Commit-to-other-L1 p50 106 vs 117 ms (same conclusion). The relay's latencies are spread uniformly over its 200 ms cycle (0-220 ms); CDC's are concentrated at 60-180 ms. 900/900 updates converged. Database: relay 11.8 scans of cache_invalidation_outbox per second (2 replicas x 5 polls/s plus the trim), CDC 0.1/s (the 60 s trim only); committed transactions 24.6/s vs 14.3/s (about +10 polls/s); relay marks 1.9 rows/s published. docker stats CPU means (indicative): activity replicas 5.7 / 7.7 % relay vs 6.8 / 6.1 % CDC, Kafka 15.4 vs 5.7 %, PostgreSQL 15.5 vs 14.7 %, not resolved. Memory: no difference beyond noise. Relay polling interval: `relay.delay-ms` 200 (default). Recovery behaviour was not measured (see gaps). |

Verification against independent sources: E18 Part A change-record counts were read from Kafka (partition of the event key) and from the consumers' own counters, domain outbox rows and seats from PostgreSQL; E16 outbox / inbox / intents / projections from SQL (the 600 projection rows of a unit were re-counted by hand in `notification_db`), physical record counts from the Kafka exporter, lag from the Kafka CLI with the exporter as fallback; E15 mode effectiveness from the replicas' own counters (relay processed 150 per block and no consumer in relay blocks; CDC processed 150 and no relay in CDC blocks) and the scan counts from `pg_stat_user_tables`.

## Final-code note and the re-run on the final lab code (2026-12-02)

The last code change (`flattenMetrics`, so the Lab UI's comparison table gets scalar metrics) came after the first E15, E16 and E18 runs above, so those results keep NESTED metric objects in `events.comparison.variants[].metrics` (the Lab UI printed `[object Object]` for those cells). After the laptop restart the three experiments were re-run once on the final code, one at a time, on a calm host (1-minute load 2.7 to 4.9, no kind cluster, stack restored with `events-up.sh` in CDC mode, `events-verify.sh` ALL CHECKS PASSED beforehand). Every variant's metrics are scalar in the new results. The older runs are kept unchanged.

| Exp | Run (final code) | Verdict | Load at start / end | Numbers |
|---|---|---|---|---|
| E18 | `20261201-230932-e18-3bee` | PASS | 3.5 / 4.9 | Part A: 100 registrations -> exactly 1 change record each (100 with a before image, revision 1 -> 1, consumer `irrelevant` +100, `applied` +0, 0 cache-outbox rows, 100 domain-outbox rows); 40 metadata updates -> revision +40, 40 cache-outbox rows, consumer `applied` +40. Instance-wide WAL 31.6 KB per registration is an UPPER BOUND (it includes the consumer's writes and full-page images; the first run measured 19 KB). Part B (scratch, 4 rounds x 200 tx per variant): registration WAL median BARE 1624 B, + outbox row 2632 B (+1008), + triggers 2632 B (+0), + FULL 2800 B (+168); metadata update 344 B, with triggers 576 B (+232), FULL 744 B (+168). Latency (JVM around the scratch transaction): outbox insert +0.18 ms (CI 0.17..0.20, same sign in all 4 rounds, resolved); triggers +0.09 ms and FULL +0.15 ms are resolved in the pooled data but the rounds do not all agree in sign (`resolvedAcrossRounds` false), so they are reported as small, not as established. |
| E16 | `20261201-231120-e16-0c50` | PASS | 4.9 / 3.5 | 12/12 units (rates 5, 10, 20 per second, 2 trials, registration and metadata). Registration (outbox `created_at` -> inbox `processed_at`): p50 116 / 112 / 121.5 ms, p95 192.5 / 174.5 / 188.5 ms (median of 2 trials), max <= 594 ms (one outlier at 5/s, 265 ms at 10/s, 232 ms at 20/s); produced = confirmed at every rate; peak notification consumer lag 0; drain 1.1 to 4.2 s; join p95 9.3 to 13.5 ms. Metadata (record timestamp minus `source.ts_ms`): p50 101 / 102.5 / 103 ms, p95 172.5 / 170.5 / 171.5 ms; peak cache-group lag 0 (3 once at 20/s); probe commit-to-fence p50 94 to 108 ms. No saturation up to 20/s. |
| E15 | `20261201-232055-e15-6eb3` | INCONCLUSIVE (by design) | 3.5 / 2.7 | 3 pairs OUTBOX_RELAY / CDC, 450 updates per mode. Commit-to-fence p50 relay 110 ms vs CDC 115 ms (CDC minus relay +4.8 ms, bootstrap 95 % CI -2.2..17.3, Mann-Whitney p 0.047, per-pair differences -1.7 / +18.5 / -2.2: the sign changes); p95 200 vs 184.5 ms. Not resolved. Database: outbox table scans 11.75/s (relay) vs 0.1/s (CDC); committed transactions 24.3/s vs 14.6/s. |

Reading the two E15 runs together: both leave the median difference unresolved (first run +12 ms, CI 0..22.5; this run +4.8 ms, CI -2.2..17.3), CDC is never shown faster, and the resolved result is the reduction of polling scans, about 11.8 per second to 0.1.

## Findings

- No product defect found. E18: seat changes never advance the revision or invalidate a cache, but every one still produces one change record that the cache consumer reads and discards (`irrelevant`); REPLICA IDENTITY FULL costs about 168 B of WAL per group_events update; the domain outbox row about 1000 B; the triggers add no WAL to a seat change. At 20 registrations/s that is 20 irrelevant records/s, which cost nothing measurable in E16 (consumer lag 0, activity CPU 5-9 %). No optimisation is justified by the evidence, so none was made (a Debezium filter on unchanged revisions would be the candidate if volumes grew).
- Observation, not attributed: the slot lag of `dbz_outbox_slot` grows with the instance's other WAL when no outbox row is written (110 KB to 1.2 MB after 160 metadata updates, flat afterwards, not released by the heartbeat), while `dbz_cache_slot` stays within hundreds of bytes. It is only a lag of the outbox workload when outbox rows exist; E16 therefore judges the outbox slot only in registration units. Worth a look when slot-lag alerts are tuned.
- PostgreSQL backend exit code 2 (crash recovery of about 5 s, slots intact, connectors resumed within 15 s) happened a second time, at 22:03:36 UTC while the lab was idle and the host load was 15-20 (first time: D2's 20:34:55 UTC). No message from the backend before it; not caused by the lab's read-only sessions as far as the log shows. The lab's SQL layer now repeats a SELECT once on a lost session.
- Phase locking: the first E15 run (`152446-e15-9412`) used a fixed pause and showed two clusters of latencies (relay 0-60 ms and 160-220 ms) because the update cadence locked onto the relay's 200 ms cycle. A seeded random pause fixed it; the first run is kept as superseded.

## Lab bugs found and fixed

- `effectsCount` summed per-chunk projection counts (a group event spanning two 500-id chunks was counted twice: 800 reported for 600 real rows; SQL confirmed 600). Run `150644-e16-1c7a` ended FAIL for that reason only; now counted once over distinct group events.
- A Kafka CLI JVM start took up to 50 s (and one call over 120 s) while the Docker VM was starved; E16 now takes physical record counts and consumer lag from the Kafka exporter (CLI as fallback) and reports record-level evidence as a gap, never a guess, when the CLI fails. Run `140823-e16-49a7`.
- pgx session lost after the PostgreSQL crash recovery (`140009-e16-4e4a`); Keycloak admin login answering 500 once (`142901-e18-e802`) and token fetch timing out under load (`134235-e18-e0bf`): retries added (SELECT repeated on connection loss; admin token 3 attempts; token fetch 3 attempts).
- E16 first aggregate unit judged the outbox slot on a metadata workload (slot lag drift above); the DB window included the lag wait; fixed.

## Measurement gaps

- The host was never quiet for long: the user's kind cluster (container `outdoor-control-plane`, 250-410 % CPU), a Docker Desktop renderer and headless Chrome kept the 1-minute load at 10-30 for most of the session, and the Docker VM at up to 900 % CPU. The final runs above ran in a calm window (load 2-5; E18 was the exception, 7.6 to 12.9, which is why its latency differences are unresolved while its WAL numbers, which do not depend on the load, are stable).
- E15: recovery behaviour of the two modes was not measured; CPU/memory are docker stats samples every ~12 s (indicative); the clock offset was 0 +-1 ms; `pg_stat_statements` is not installed, so "polling statements" are table scans and commits from `pg_stat_*`.
- E16: no saturation point found; rates above 30/s were not completed (probe stopped at the wrap-up); peak consumer lag is sampled every 2 s from a 5 s scrape (a lower bound); the throughput numbers are measurements of this laptop, not claims.
- E18: Part A WAL per registration is instance-wide (upper bound); Part B latency is measured in the JVM around scratch transactions (not the registration latency a user sees); REPLICA IDENTITY was toggled only on the scratch copy, so the cost of FULL on the real table is inferred from it.

## Manifest (new runs, copied whole to `perf-lab/recorded/`)

**Final (on the final lab code, 2026-12-02):** `20261201-230932-e18-3bee` (E18 PASS), `231120-e16-0c50` (E16 PASS), `232055-e15-6eb3` (E15 INCONCLUSIVE, statistically unresolved).
**Earlier runs of the same experiments (kept, valid evidence, nested metrics):** `20261201-143141-e18-f0f3` (E18 PASS), `151601-e16-7bb6` and `152030-e16-302b` (E16 PASS, PASS), `152948-e15-e0bc` (E15 INCONCLUSIVE).
**Superseded / kept as history:**

| Run | Verdict | Why superseded |
|---|---|---|
| `134235-e18-e0bf` | INCONCLUSIVE | token fetch timed out under host load (lab; retries added) |
| `135211-e18-98c4` | PASS | smoke (40 registrations, 1 round, no discarded warm round; load 9 to 15); order effects in the latency |
| `142901-e18-e802` | INCONCLUSIVE | Keycloak admin login HTTP 500 (retry added) |
| `140009-e16-4e4a` | INCONCLUSIVE | PostgreSQL crash recovery (exit code 2) during the run; one unit skipped at load 15 |
| `140823-e16-49a7` | INCONCLUSIVE | Kafka CLI could not read offsets under load (exporter fallback added); one metadata unit valid |
| `144116-e16-94af` | INCONCLUSIVE | guard fired at host load 15.3 (kind cluster); one unit valid |
| `150644-e16-1c7a` | FAIL | lab bug: projection rows double-counted across id chunks (units 1 and 2 PASS; fixed) |
| `154017-e16-3dfe` | STOPPED | rates 30 and 40 probe stopped at the wrap-up; 40/s unit incomplete |
| `152446-e15-9412` | INCONCLUSIVE | first E15 run, phase-locked to the relay cycle (fixed pause) |
