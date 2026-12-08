# Event-driven architecture: seven engineering case studies

**What these are.** Seven independent engineering experiments run on a developer laptop against the Group Event registration pipeline (`activity-service` and `notification-service`, branch `Dev_Event_Driven_Architecture`). They are **not historical production incidents**: nothing here happened to real users, there was no production outage, and the numbers do not describe production scale. Each case was reproduced and measured with the Performance Lab (`perf-lab/`), and every number below is read from a recorded run in `perf-lab/recorded/<run id>/result.json`. Case 7 is the one real, unplanned incident of the project; it happened on the lab stack while experiments were running and is told as it happened, including what the lab got wrong.

**Environment of every run:** Apple M4, 10 CPUs, Docker with 7 GiB, one machine, one operator; two `activity-service` replicas and one `notification-service` (Java 21, Spring Boot 4.1.1), Kafka 4.2.2 (one KRaft broker), Debezium 3.5.2.Final, PostgreSQL 17.5 (`wal_level=logical`), Redis 7.4. Architecture and vocabulary are in `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md`.

| # | Case | Experiment | Outcome |
|---|---|---|---|
| 1 | Crash after commit, before the acknowledgement | E05, E06 | A consumer killed (exit 137) at either point produced exactly one effect after the restart. |
| 2 | Duplicate delivery | E04 | 810 duplicate deliveries produced 0 additional effects. |
| 3 | Debezium outage and WAL recovery | E08 | A 61 s pause and a 62 s Connect stop lost nothing; WAL grew to at most 1.2 MiB and was released. |
| 4 | A stale cache rebuild rejected after a CDC invalidation | E09, E10, E11 | The stale revision was never visible in the cache; a dropped Pub/Sub message was healed in 1.8 s. |
| 5 | Dual write versus the transactional outbox | E14 | With every fifth publish failing, the direct baseline lost 12 of 60 events; the outbox lost none. |
| 6 | Polling relay versus CDC | E15 | The latency difference is not statistically meaningful (INCONCLUSIVE); polling scans fell from 11.75/s to 0.1/s. |
| 7 | The real incident: Connect rebalance with RUNNING connectors and inactive slots | E10 (two FAIL runs) | The connectors said RUNNING while nothing streamed. A lab bug turned it into a misleading failure; fixed in the lab, and a product-side monitoring gap recorded. |

---

## Case 1: Crash after commit, before the acknowledgement

### Problem
A consumer applies an event in a database transaction and then acknowledges the Kafka offset. A process can die between any two steps. Dying before the commit must leave no trace; dying after the commit but before the acknowledgement makes Kafka redeliver an event whose effect already exists. Both must end with exactly one effect.

### Reproduction
```bash
node perf-lab/server/cli.js run E05 '{}'     # crash before the commit
node perf-lab/server/cli.js run E06 '{}'     # crash after the commit, before the ack
```
The lab arms a one-shot fault through the key-protected lab endpoint of `notification-service`; the service calls `Runtime.halt(137)` at the chosen point (a real exit 137, restarted by Docker `on-failure`), not a simulated exception. While the container is down the lab reads the database every 0.4 s.

### Evidence
- E05 `20261201-120912-e05-a044` (PASS, load 4.5): exit 137 read from `docker events`; 8 snapshots while down: inbox 0, intents 0, projections 0; after restart inbox 1, intents 1, counters processed 1 / duplicate 0; crash-to-effect 9.3 s.
- E06 `20261201-120935-e06-4b61` (PASS, load 4.5): 6 snapshots while down: inbox 1, intents 1, projection 1 (already committed); after restart counters processed 0 / duplicate 1, lag 1 to 0; crash-to-redelivery 8.4 s.

### Root cause (of the risk)
Commit and acknowledgement are two operations on two systems; no protocol makes them atomic. At-least-once delivery means the consumer must tolerate seeing an event again.

### Design alternatives
| Alternative | Why not |
|---|---|
| Acknowledge first, then process | A crash loses the event (at-most-once). |
| Kafka transactions across the topic and the database | Do not span PostgreSQL; the effect is in a different system. |
| In-memory or Redis "seen" set | Lost on restart or on a Redis failure; correctness would depend on a second store. |
| **Chosen: inbox row in the same database transaction as the effect, acknowledge after the commit** | The primary key `(consumer, event_id)` is the correctness boundary. |

### Remediation (what the code does)
`InboxEventProcessor.apply` inserts the inbox row with `ON CONFLICT DO NOTHING`, then the projection (guarded by `aggregate_version`) and the intent (`source_event_id UNIQUE`), then commits; the listener acknowledges with `MANUAL_IMMEDIATE` only afterwards. A zero-row inbox insert returns a counted duplicate and changes nothing.

### Regression tests
`InboxEventProcessorTest` (ack only after the commit, offset checked inside the transaction and between commit and ack, failure inside the transaction then redelivery, 50 concurrent deliveries of one id from 50 threads giving one inbox row), `KafkaConsumerIntegrationTest` (simulated crash before and after the commit followed by a container restart), `FaultInjectorTest`; lab scenarios E05 and E06.

### Remaining limitations
The crash is `Runtime.halt`, not a power loss or a disk fault. Only concurrency 1 and one replica were run against a real broker. Redelivery after a crash takes 5 to 9 s on a calm host; the group's 10 s session timeout bounds it.

---

## Case 2: Duplicate delivery

### Problem
The outbox, Debezium and Kafka can each deliver a record more than once (a connector restart replays a few seconds of changes; a rebalance redelivers uncommitted offsets). A business effect, here a notification intent, must not be repeated.

### Reproduction
```bash
node perf-lab/server/cli.js run E04 '{}'
```
The lab publishes one logical event with 10, 100 and 500 byte-identical extra copies, then a burst of 20 events with 200 interleaved copies each, and counts rows in `notification_db` and the consumer's own counters.

### Evidence
`20261201-114134-e04-8885` (PASS, load 5.6): for D = 10, 100, 500 the inbox held 1 row and the duplicate counter rose by exactly D; the burst of 20 events x 200 copies gave 20 inbox rows, 20 projection rows, 20 intents; 810 duplicates in total. The duplicate counter equals the physical copies read back from Kafka. A lab-only baseline (`UNSAFE_NO_INBOX`, refused unless the lab flag is on) visibly duplicates effects in the module's tests, so the lab can tell "no duplicates arrived" from "duplicates were absorbed".

### Root cause (of the risk)
At-least-once transport; the effect is not naturally idempotent (an insert of an intent).

### Design alternatives
See Case 1; additionally a unique index on the intent alone would stop a second intent but not a second projection update or a repeated side effect added later. **Chosen:** the inbox is the single idempotency gate and the unique indexes are a second line.

### Remediation and tests
As Case 1. `InboxEventProcessorTest` runs the concurrent-delivery and unique-constraint cases; `EventParserTest` and `FailureClassifierTest` cover the surrounding classification.

### Remaining limitations
The inbox is retained 7 days (`notification.inbox.retention`); a duplicate arriving after that would be applied again, but the projection's `aggregate_version` guard still prevents an older state from overwriting a newer one, and the intent unique index prevents a second intent for the same event id.

---

## Case 3: Debezium outage and WAL recovery

### Problem
A logical replication slot makes PostgreSQL keep WAL until the connector confirms it. If Debezium or Kafka Connect stops, committed changes must still be delivered afterwards, nothing may be lost or duplicated into a second effect, and the retained WAL must stay bounded and visible.

### Reproduction
```bash
node perf-lab/server/cli.js run E08 '{"method":"pause"}'   # both connectors paused for about 60 s
node perf-lab/server/cli.js run E08 '{"method":"stop"}'    # the kafka-connect container stopped for about 60 s
```
Defaults: 50 changes per workload (registrations and metadata updates), at least 60 s of outage (`connector`, `changes`, `outageSec` are also parameters).

### Evidence
- Pause run `20261201-121834-e08-8f55` (PASS, load 3.5): both connectors paused 61 s; 50 registrations and 51 metadata commits during the outage. During: inbox 0, cache fence unchanged, slot lag and retained WAL peaked at 799 KiB (the 2 GiB cap was never near). Alert `KafkaConnectorDown` pending 20:18:59.8, firing 20:19:27.7 (43 s after the outage began), resolved 20:20:00.1. After the resume: 51 of 51 events in the inbox, every CDC revision 2 to 52 present, fence and both L1 caches converged, both slots active with status `reserved`; slot lag back to 1.4 KiB 13 s after the resume.
- Stop run `20261201-122025-e08-6eb4` (PASS, load 4.1): Connect stopped 62 s; retained WAL peak 1188 KiB; alert pending 20:20:42.6, firing 20:21:12.8, resolved 20:24:59.1 (Connect took about 3 minutes to start the connector tasks again); slot lag 63 KiB 202 s after the restart. The Lab UI's fault timeline and Grafana dashboard 08 show the same window (`docs/images/perf-lab/grafana-events-08-cdc-wal-e08-connect-outage.png`).

### Root cause (of the risk)
The slot is the connector's durable position. Its WAL retention is the price of not losing changes, and it is unbounded unless capped.

### Design alternatives
| Alternative | Why not |
|---|---|
| No slot, poll the table | That is the existing relay (Case 6). |
| Drop and recreate the slot after an outage | Loses the position; needs a new snapshot; never a shortcut. |
| Unbounded retention | A forgotten connector fills the disk. |
| **Chosen: dedicated slot per connector, `max_slot_wal_keep_size=2GB`, a heartbeat action query, exported slot metrics and alerts** | Bounded risk, visible state. |

### Remediation (what the code and configuration do)
Slots and publications are created by `init-cdc.sql` (not by Debezium), `slot.drop.on.stop=false`, a heartbeat with `heartbeat.action.query` so an idle slot still advances, `pg_cdc_slot_lag_bytes`, `pg_cdc_slot_retained_bytes` and `pg_cdc_slot_safe_wal_size_bytes` exported by postgres-exporter, and rules `KafkaConnectorDown`, `ReplicationSlotLagHigh` and `RetainedWalGrowthHigh`. The runbook forbids dropping a slot.

### Regression tests
Lab scenario E08 with its nine invariants (nothing visible while down, no loss, every revision present, convergence, slot active again, WAL released, alert fired and resolved). Its first run `121158-e08-e693` FAILED honestly: Prometheus had no alert rules loaded (it had been recreated without the events overlay) and the WAL-release test was vacuous because the whole outage wrote under 1 MiB. Both were fixed in the lab, and the run is kept.

### Remaining limitations
The outages were about one minute and produced under 1.2 MiB of retained WAL on a small database; this says nothing about how long a real outage could last before the 2 GiB cap. After a Connect restart the slot is released only at the next real change (Debezium: "LSN flushing is not allowed yet"). Slot invalidation beyond the cap was not provoked.

---

## Case 4: A stale cache rebuild rejected after a CDC invalidation

### Problem
Reader A loads an event (revision 1) and is about to write it into the cache. Meanwhile an administrator commits revision 2. If invalidation travels through Debezium and Kafka, the revision-2 invalidation can arrive before or after A's write; either way the cache must never end up serving revision 1. Invalidations can also be duplicated or reordered.

### Reproduction
```bash
node perf-lab/server/cli.js run E10 '{}'    # deterministic race: reader A paused after its database read
node perf-lab/server/cli.js run E09 '{}'    # records 10, 12, 11, 12, 13 injected
node perf-lab/server/cli.js run E11 '{}'    # two replicas, one Pub/Sub message dropped on purpose
```
E10 uses the lab gate of the cache work (pause a rebuild between its PostgreSQL load and its Redis population), so the interleaving is not a lucky race.

### Evidence
- E10 `20261201-114206-e10-8146` and `114216-e10-c346` (PASS, PASS): the revision-2 change was captured and the fence advanced 135 ms and 47 ms after the commit; reader A's revision-1 population was rejected (`stale_version` +1); sampling L1 and L2 about every 15 ms, revision 1 was never present; the next read on every replica returned revision 2. The second run paused the reader on the same JVM that hosts the CDC consumer to show that the consumer does not wait for the gate.
- E09 `20261201-114152-e09-960b` (PASS): a synthetic sequence 10, 12, 11, 12, 13 gave fence 10, 12, 12, 12, 13 and outcomes applied, applied, noop, noop, applied; 4 stale rebuild rejections.
- E11 `20261201-114225-e11-8821` (PASS): the invalidation applied on one replica and reached the other's Caffeine in p50 159 ms, max 355 ms; with one Pub/Sub message dropped on purpose the victim replica healed after 1792 ms through the anti-entropy sweep.

### Root cause (of the risk)
Cache-aside with asynchronous invalidation has a window between a reader's read and its write. Deleting the entry on invalidation does not help when the stale write happens after the delete.

### Design alternatives
| Alternative | Why not |
|---|---|
| Delete the cache entry on invalidation | The stale write can come after the delete. |
| Short TTL only | Bounds staleness but allows it. |
| Global ordering from Kafka | Kafka orders within a partition, not across the invalidation and the reader's write. |
| **Chosen: a monotonic version fence in Redis (`rc-populate.lua`, `rc-invalidate.lua`), advanced by the invalidation, checked by every population** | The write that carries an older revision than the fence is refused; replays and reorderings cannot lower the fence. |

### Remediation
The CDC consumer advances the fence with `rc-invalidate.lua`, deletes the L2 entry and publishes to Pub/Sub so every replica clears its Caffeine; a periodic reconciler and the 15 s L1 TTL bound anything missed (ADR-4, section 8 of the design).

### Regression tests
`CdcApplyTests`, `DebeziumChangeParserTests`, `CdcKafkaConsumerTests`, `CdcBothModeIdempotenceTests`, `CdcDeadLetterFailureTests`; the earlier cache tests for the fence itself; lab scenarios E09, E10, E11. Two earlier E10 runs FAILED for lab and infrastructure reasons, see Case 7.

### Remaining limitations
This is bounded staleness, not strong consistency, and cached data never authorizes a registration. The measured windows are 47 to 135 ms on a calm laptop; under load an invalidation can arrive tens of seconds late (observed after a connector task restart), and then the L1 TTL and the reconciler are the bound.

---

## Case 5: Dual write versus the transactional outbox

### Problem
After committing a registration, the service must tell Kafka. If it commits and then publishes, a failure between the two loses the event; if it publishes first, it can announce something that then rolls back.

### Reproduction
```bash
node perf-lab/server/cli.js run E14 '{}'    # 60 registrations, every 5th publish fails
```
Both variants run the same business statements into a lab table. The "direct" variant publishes straight to Kafka after the commit (marked UNSAFE, lab only); the "outbox" variant writes an outbox row in the same transaction and lets Debezium route it.

### Evidence
`20261201-120741-e14-c601` (PASS, load 5.0): direct baseline committed 60, delivered 48, missing 12 (the missing ids equal the ids whose publish was skipped); outbox committed 60, delivered 60, missing 0, 60 outbox rows. The same property holds for the real registration path: E02 shows that a rolled-back registration leaves no outbox row, no Kafka record and no effect, and E03 shows 20 confirmed registrations giving exactly 20 outbox rows, 20 Kafka records, 20 inbox rows and 20 intents with equal id sets.

### Root cause (of the risk)
Two writes to two systems cannot commit atomically.

### Design alternatives
| Alternative | Why not |
|---|---|
| Publish after commit | Case 5 baseline: silent loss. |
| Publish before commit | Can announce a transition that rolls back. |
| Kafka transactions plus XA | Heavy, not supported by the Debezium/PostgreSQL stack here. |
| **Chosen: transactional outbox plus CDC transport** | Atomic by construction; delivery becomes at-least-once, handled by the inbox (Cases 1 and 2). |

### Remediation
`DomainOutboxRecorder` writes the row inside `RegistrationFulfillmentService.fulfill` and `EventRegistrationService.cancel`, only at the moment the transition happened; the unique constraint on `(aggregatetype, aggregateid, aggregate_version)` makes a repeated transition a failure that rolls back, not a second event. A failed insert is never swallowed.

### Regression tests
`DomainOutboxIntegrationTests`, `DomainOutboxDisabledTests`, `RegistrationEnvelopeContractTests`; lab scenarios E02, E03, E14, and E17, which shows that registrations stay correct while the Kafka-side components are down: during all three outages 20 of 20 registrations confirmed, and a capacity-10 event accepted exactly 10 of 15 simultaneous users.

### Remaining limitations
The outbox costs one extra insert (about 1000 B of WAL and +0.18 ms in the scratch measurement of E18). The outbox table grows until the 24 h retention cleanup; `registration_domain_outbox` rows are not an "unpublished" flag (there is none), so lag is read from the slot and Kafka.

---

## Case 6: Polling relay versus CDC (an inconclusive result)

### Problem
The earlier cache design invalidates through a relay that polls `cache_invalidation_outbox` every 200 ms per replica. CDC replaces the polling with a log reader. The tempting claim is that CDC is faster. Is it?

### Reproduction
```bash
node perf-lab/server/cli.js run E15 '{}'     # about 10 minutes, switches both replicas between modes
```
E15 alternates `OUTBOX_RELAY` and `CDC` in three pairs (relay first), 150 measured updates per block (450 per mode) on the same data set and replicas, alternating which replica issues the update, with a seeded random pause so the update cadence cannot lock onto the relay's 200 ms cycle. It always restores CDC mode.

### Evidence
Final run `20261201-232055-e15-6eb3` (INCONCLUSIVE, load 3.5 to 2.7): commit-to-fence p50 relay 110 ms versus CDC 115 ms, CDC minus relay +4.8 ms, bootstrap 95 % confidence interval -2.2 to +17.3 ms, Mann-Whitney p 0.047, per-pair differences -1.7, +18.5, -2.2 (the sign changes); p95 200 versus 184.5 ms. An earlier run `20261201-152948-e15-e0bc` gave +12 ms with a CI of 0 to 22.5 and p 0.02, also not resolved. The relay's latencies are spread uniformly over its 200 ms cycle (0 to 220 ms); CDC's are concentrated at 60 to 180 ms. What did differ: scans of `cache_invalidation_outbox` 11.75 per second (relay) versus 0.1 per second (CDC, the 60 s trim only); committed transactions per second 24.3 versus 14.6. The first E15 run `152446-e15-9412` is kept as superseded: its fixed pause locked onto the relay cycle and showed two latency clusters.

### Root cause (of the question)
Both paths have a floor of about 100 ms on this machine (Debezium and Kafka in one case, the polling interval in the other), so a difference of a few milliseconds is inside the run-to-run noise.

### Design alternatives
Keep the relay (verified, simple), replace it with CDC, or support both. **Chosen:** keep `OUTBOX_RELAY` as the default and the rollback path, offer `CDC` and `BOTH`, and claim no latency advantage.

### Remediation
Modes are switchable by configuration; in `CDC` mode the relay only trims its table. The experiment's verdict is INCONCLUSIVE by construction when the confidence interval contains zero, so the lab cannot print a win it did not measure.

### Regression tests
`CacheInvalidationRelayModeTests`, `InvalidationModeDefaultContextTests`, `InvalidationModeConfigurationTests`, `CdcBothModeIdempotenceTests`; lab scenario E15 and its statistics module (bootstrap CI, Mann-Whitney U, Hodges-Lehmann) with node tests.

### Remaining limitations
Three block pairs on one laptop; recovery behaviour of the two modes was not compared; CPU and memory are `docker stats` samples every 12 s and are indicative only (Kafka used more CPU in the relay blocks in the first run and less in the second: not resolved). The honest summary for a résumé or an interview is: CDC removed about 11.7 table scans per second and added operational surface; it did not measurably change invalidation latency.

---

## Case 7: The real incident: Connect rebalance, RUNNING connectors, inactive slots

This is the one unplanned event of the project. It happened on the lab stack on 2026-12-01 while experiments were running, and it is told as it was found.

### What happened
Kafka's CPU saturated on the laptop while the host was heavily loaded by an unrelated workload (a local Kubernetes cluster). The Kafka Connect worker lost its group coordinator and rebalanced. Afterwards Connect's REST API and `kafka_connect_connector_status` reported **both connectors RUNNING with RUNNING tasks**, while `pg_replication_slots` showed **both slots inactive**: PostgreSQL kept the WAL, nothing was read from it, and no Kafka record was produced.

### How the lab first got it wrong
Two E10 runs failed, and the second looked like a product bug:

- `20261201-104201-e10-63d5` (FAIL): the cache slot was inactive for about 20 s while a connector task restarted; the revision-2 record reached Kafka some 35 s after the commit (the Docker VM was stalled, lab-to-VM clock offset -24.9 s); the lab waited 30 s.
- `20261201-111113-e10-57bd` (FAIL, 19:11 UTC): `pg_cdc_slot_active` was 0 from about 19:11:15 to beyond 19:16, the outbox slot from before 19:10. The fence advanced "30 458 ms after the cancel", which looked like a slow CDC. It was not CDC at all: zero Kafka records existed. The lab's own gate auto-released after 30 s (`CacheLabControls.MAX_PAUSE`), reader A then populated, found the fence missing (the creation record had never streamed) and `populateWithFenceRecovery` initialised the fence from the database at revision 2. That is why stale rejections were 0 and the "next read" check failed.

Neither failure was a product defect. Both were the pipeline not delivering, which the lab did not detect.

### Recovery
`docker restart outdoor-demo-kafka-connect-1`. The connectors resumed from their stored offsets; no slot was dropped or recreated and no snapshot was taken. (The restart behaviour itself had been checked separately before the incident, in the infrastructure work: after a Connect restart Debezium logged "A previous offset indicating a completed snapshot has been found... no snapshot will be executed", the topic end offsets before and after were identical, and the next real change arrived through the normal path. That separate check, not the incident, is the source of those details.)

### Fixes
In the lab: a per-experiment "pipeline is really streaming" preflight (connector and tasks RUNNING **and** the replication slot `active` **and** the consumer group has members **and** both replicas in CDC mode), reported as BLOCKED with the component and remedy otherwise, plus the same check after the run; the E10 fence wait was shortened to 20 s so it can no longer outlive the gate's 30 s release; a fence that does not advance with a Kafka record present is now FAIL and with no record is INCONCLUSIVE (it used to be the reverse). The BLOCKED path was exercised for real by pausing a connector (`113847-e01-cfcc` ended BLOCKED in 18 s with the reason and remedy) and the next run passed. The "RUNNING but slot inactive" combination is covered by a node test, not reproduced live.

### What is still open
The product-side monitoring has the same blind spot the lab had: none of the nine alert rules fires on `pg_cdc_slot_active == 0` while the connector reports RUNNING. The data is already exported; the rule is not written. See limitation 4 in Part IV of the design.

### Remaining limitations
The root trigger (CPU starvation of Kafka by an unrelated workload) was not reproduced on demand, so the exact path of the rebalance is inferred from Prometheus series and the Connect log, not from a controlled experiment.
