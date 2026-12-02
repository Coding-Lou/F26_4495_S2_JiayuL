# Event-driven architecture: operational runbook

For the developer laptop lab (Compose project `outdoor-demo`). It is a runbook for this lab stack, not a production procedure: thresholds are lab defaults and there is one Kafka broker, one Connect worker and one notification-service replica. Design: `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md`. Experiments: `docs/performance-lab/EVENTS_EXPERIMENTS_NOTES.md`.

**Four rules**

1. **Never drop or recreate a replication slot, and never delete a Docker volume or database, as a shortcut.** A slot is the connector's position; losing it needs a new snapshot. Names: `dbz_cache_slot`, `dbz_outbox_slot`.
2. **Registration does not depend on Kafka.** If anything below is down, registrations keep working and events wait in PostgreSQL; the cost is staleness and WAL growth, not lost registrations (experiment E17).
3. **A connector that says RUNNING may not be streaming.** Always look at the slot (`active`) and the lag, not only the connector state (section 4).
4. **Keep the machine calm when measuring** (1-minute load below 8, no kind or other heavy cluster). Docker stalls under host load and restart times grow from seconds to minutes.

## 1. What runs

| Component | Where | Port |
|---|---|---|
| PostgreSQL (`wal_level=logical`, slots `dbz_cache_slot`, `dbz_outbox_slot`) | container `outdoor-demo-postgres-1` | internal |
| Redis | `outdoor-demo-redis-1` | internal |
| activity-service, 2 replicas | `outdoor-demo-activity-service-1/-2` | 127.0.0.1:8084, 8085 |
| Kafka 4.2.2 KRaft, one broker | `outdoor-demo-kafka-1` | 127.0.0.1:29092 (internal `kafka:9092`) |
| Kafka Connect + Debezium 3.5.2 | `outdoor-demo-kafka-connect-1` | REST 127.0.0.1:8183 (loopback only) |
| notification-service | `outdoor-demo-notification-service-1` | 127.0.0.1:8087 |
| Prometheus, Grafana | | http://localhost:9091, http://localhost:3001 |
| Lab orchestrator and UI | host process `node perf-lab/server/index.js` | http://127.0.0.1:8099 |

Topics: `otc.public.group_events` (CDC, 3 partitions), `events.Registration` (domain events, 3), `otc.public.group_events.DLT` and `events.Registration.DLT` (1 each), `events.LabDirect`, `events.LabOutbox`. Consumer groups: `cache-invalidation` (activity replicas), `notification-service`.

## 2. Start, verify, stop

First start of a day (Docker Desktop running):

```bash
export ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC
scripts/events-up.sh            # idempotent; needs the demo and the lab already running (see below)
scripts/events-verify.sh        # expect: events-verify: ALL CHECKS PASSED
node perf-lab/server/index.js &   # lab orchestrator (or any scripts/perf-*.sh start it)
```

`events-up.sh` generates the git-ignored `deploy/event-driven/.env.events` (Debezium password), starts Kafka and Connect, applies `init-cdc.sql`, registers both connectors, applies the overlay to the activity replicas and notification-service, and loads the Prometheus scrape jobs. It removes nothing.

**Starting after a laptop or Docker restart.** Docker's restart policies bring some containers back on their own (observed: all application containers but not postgres, plus any kind cluster). Do **not** use `scripts/demo-up.sh` on a database that already has the replication slots: it recreates postgres from the base compose file without `wal_level=logical`, and PostgreSQL then refuses to start ("logical replication slot ... exists, but wal_level < logical"). Nothing is lost (the data volume is kept), but start the stack through the full overlay instead:

```bash
R=$(pwd); export COMPOSE_PROJECT_NAME=outdoor-demo ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC
docker compose --env-file $R/deploy/local-demo/.env.demo --env-file $R/deploy/perf-lab/.env.perf --env-file $R/deploy/event-driven/.env.events \
  -f $R/deploy/local-demo/docker-compose.demo.yml -f $R/deploy/perf-lab/docker-compose.perf.yml -f $R/deploy/event-driven/docker-compose.events.yml \
  --profile monitoring up -d --scale activity-service=2 --wait
scripts/events-up.sh && scripts/events-verify.sh
```

If a service is reported unhealthy once at start (it lost the database while everything started), run the same `up --wait` again.

**Stop** the event-driven part with `scripts/events-down.sh` (keeps volumes, topics, slots and databases; leaves postgres and activity-service running). While Connect is stopped the slots are inactive and WAL is retained: restart soon.

**Side effects of the other scripts.** `scripts/perf-lab-up.sh`, `perf-lab-down.sh` and `demo-down.sh` use only the demo and lab compose files: they recreate `activity-service` without the events overlay, and `demo-down.sh --remove-orphans` removes the Kafka containers (not the `kafka-data` volume). Run `scripts/events-up.sh` again after any of them. Prometheus recreated by `perf-lab-up.sh` loses the alert rules until `events-up.sh` runs.

## 3. Daily health check

```bash
scripts/events-verify.sh                                   # 20+ checks: topics, connectors, slots, publications, CDC smoke
curl -s http://127.0.0.1:8183/connectors?expand=status     # connector and task state
docker exec outdoor-demo-postgres-1 psql -U "$POSTGRES_USER" -d postgres -Atc \
  "SELECT slot_name, active, wal_status FROM pg_replication_slots"      # both: active = t, wal_status = reserved
```
Grafana (login `admin`, password in the git-ignored `deploy/perf-lab/.env.perf`): dashboards **07 Kafka pipeline**, **08 Debezium CDC and WAL**, **09 Outbox and inbox reliability**, **10 CDC cache consistency** (uids `otc-kafka-pipeline`, `otc-cdc-wal`, `otc-outbox-inbox`, `otc-cdc-cache-consistency`). For one experiment, open its run in the Lab UI and press **View in Grafana**: it opens the run's absolute time window. A whole-range figure on a mixed-workload default range is not a result.

## 4. Failure playbook

### 4.1 Connectors RUNNING but nothing arrives (slot inactive)
Symptom: dashboard 08 shows `Slot active = INACTIVE` (or `pg_cdc_slot_active == 0`) while Connect says RUNNING; slot lag and retained WAL keep growing; no new records on the topics. Seen once, after a Connect rebalance caused by CPU starvation (case study 7). No alert rule covers it.

1. Confirm: `SELECT slot_name, active FROM pg_replication_slots` shows `f`.
2. `docker restart outdoor-demo-kafka-connect-1`. Wait for both connectors and tasks RUNNING (a calm host: under a minute; a loaded one: minutes).
3. Confirm both slots `active = t`, then `scripts/events-verify.sh`.
4. Do **not** drop a slot, do not delete the connector offsets, do not re-snapshot.

### 4.2 A connector or task is FAILED or PAUSED
`curl -s 127.0.0.1:8183/connectors/otc-cache-cdc/status` (or `otc-domain-outbox`). Paused: `curl -X PUT 127.0.0.1:8183/connectors/<name>/resume`. Failed task: `curl -X POST 127.0.0.1:8183/connectors/<name>/tasks/0/restart`. Re-register with `scripts/events-up.sh` only if the connector is gone. Alert `KafkaConnectorDown` fires after 30 s.

### 4.3 WAL is growing
`pg_cdc_slot_retained_bytes` and the panel "Retained WAL as % of max_slot_wal_keep_size" (dashboard 08). `RetainedWalGrowthHigh` warns at 25 % and is critical at 50 % of the 2 GiB cap. Cause is almost always a stopped or non-streaming connector (4.1, 4.2). At the cap PostgreSQL invalidates the slot (`wal_status = lost`) and the connector position is gone: that needs a planned re-snapshot, which is why you act long before.
After a Connect restart the slot is released only at the next real change on the captured table (Debezium "LSN flushing is not allowed yet"); a small residual lag on an idle database is expected until then.

### 4.4 Consumer lag grows
Broker side: dashboard 07 "Consumer lag, broker-side", or
```bash
docker exec outdoor-demo-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group notification-service
docker exec outdoor-demo-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group cache-invalidation
```
(slow on a busy host: a JVM start can take tens of seconds). Lag with members present means slow or failing processing (check `otc.consumer.events{outcome="failed"}` and the notification-service log); lag with no members means the service is down (`docker ps`, restart the container). A backlog drains by itself (E07: 200 events in 0.8 s).

### 4.5 Dead-letter records
`DeadLetterRecordsObserved` fires when either DLT counter increases. Inspect:
```bash
docker exec outdoor-demo-kafka-1 /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server kafka:9092 \
  --topic events.Registration.DLT --from-beginning --timeout-ms 10000 --property print.headers=true --property print.key=true
```
Headers `kafka_dlt-exception-cause-fqcn` and `kafka_dlt-original-*` give the cause and the source partition/offset. Causes: `InvalidEventException` (malformed envelope), `UnsupportedSchemaException` (a `schemaVersion` this consumer does not know: deploy the consumer first, then the producer), a permanent business error, or retries exhausted. Records on the lab's DLT that carry `x-lab-synthetic: true` come from experiments (E12, E13) and are expected to stay there. Replaying a real DLT record is deliberately not supported by the lab endpoint; do it by republishing the original value to the source topic once the cause is fixed, and rely on the inbox for idempotency.

### 4.6 Rolling back to the polling relay (cache invalidation)
CDC is optional. To go back:
```bash
ACTIVITY_READ_CACHE_INVALIDATION_MODE=OUTBOX_RELAY scripts/events-up.sh     # recreates the replicas only if the config differs
```
Switching loses at most the retention window of pending invalidations (the L1 TTL of 15 s and the L2 TTL bound it anyway). The domain outbox is separate: `ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED=false` stops writing new events (existing rows stay and are still routed).

### 4.7 Kafka itself is down or unhealthy
Registrations continue; domain events accumulate in `registration_domain_outbox` (retention 24 h) and cache invalidation falls back to the L1 TTL (15 s), L2 TTL (about 180 s) and the reconciler. The Connect producer retries; the slots become inactive or lag grows (4.1, 4.3). Restart Kafka (`docker restart outdoor-demo-kafka-1`; its volume keeps the topics), then Connect. A Kafka broker outage was not exercised by an experiment (only Connect and the consumer were), so treat this path as untested.

### 4.8 After a PostgreSQL crash-recovery
Observed twice on the loaded laptop (backend exit code 2, about 5 to 10 s, slots intact, no data lost). Connectors reconnect on their own within seconds; check 4.1. The lab's own SQL repeats a SELECT once on a lost session.

## 5. Configuration reference (names and defaults)

| Environment variable | Default | Meaning |
|---|---|---|
| `ACTIVITY_READ_CACHE_INVALIDATION_MODE` | `OUTBOX_RELAY` (the events overlay passes through your shell value) | `OUTBOX_RELAY`, `CDC`, `BOTH` |
| `ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED` | `false` (overlay sets `true`) | write `registration_domain_outbox` rows |
| `ACTIVITY_EVENTS_DOMAIN_OUTBOX_RETENTION` | `24h` | outbox cleanup age |
| `SPRING_KAFKA_BOOTSTRAP_SERVERS` | `kafka:9092` in the overlay | |
| `NOTIFICATION_KAFKA_GROUP_ID` | `notification-service` | |
| `NOTIFICATION_CONSUMER_MODE` | `INBOX` | `UNSAFE_NO_INBOX` only with the lab flag, for E04 and E14 comparisons |
| `notification.retry.max-retries` | 6 | in-place retries before the DLT |
| `notification.inbox.retention` | `7d` | inbox cleanup age |

Secrets (`.env.events`, `.env.perf`, `.env.demo`) are generated locally, git-ignored, mode 600, and never printed by the scripts. Lab endpoints (`/internal/perf-lab/**`) exist only with the lab flag and need `X-Perf-Lab-Key`; the edge must not route them.

## 6. Experiments as operational checks

`node perf-lab/server/cli.js events --only E01` (end-to-end smoke, about 12 s) is the quickest "is the whole path alive" check beyond `events-verify.sh`. E05 to E08 and E17 deliberately crash or stop `notification-service` or Connect and restore the stack in their cleanup; do not run them while demonstrating something else. The CLI waits (up to 5 minutes) for the host load to fall below 8 and records the load in every result.
