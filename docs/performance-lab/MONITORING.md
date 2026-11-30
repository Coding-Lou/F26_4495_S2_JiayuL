# Performance Lab: monitoring stack

How the lab's Prometheus, Grafana, exporters and k6 are wired, started, stopped and checked. Contract and scope: `docs/performance-lab/SPEC.md` sections 1 and 7. Dashboards: `docs/performance-lab/DASHBOARDS.md`.

Everything runs inside the isolated Local Demo Compose project (`outdoor-demo`, or whatever `COMPOSE_PROJECT_NAME` names). Nothing touches the development databases (`:5432`, `:8180`), production, or AWS.

## Components

| Service | Image (pinned) | Host port | Memory cap | Role |
|---|---|---|---|---|
| `prometheus` | `prom/prometheus:v2.55.1` | `127.0.0.1:9091` | 384 MiB | scrapes; receives k6 remote write; retention 2 days / 512 MiB |
| `grafana` | `grafana/grafana:11.4.0` | `127.0.0.1:3001` | 256 MiB | provisioned datasource and four dashboards; no anonymous access |
| `postgres-exporter` | `prometheuscommunity/postgres-exporter:v0.16.0` | none | 64 MiB | `activity_db` statistics plus the correctness queries |
| `redis-exporter` | `oliver006/redis_exporter:v1.66.0` | none | 48 MiB | Redis server and stream metrics |
| `k6` (profile `k6`, on demand) | `grafana/k6:0.55.0` | none | 1 GiB | load generator, remote-writes to Prometheus |
| `activity-service` (existing) | `outdoor/activity-service:${IMAGE_TAG}` | `127.0.0.1:8084` | unchanged | published for the Lab only; perf-lab fault switch on |

All images have arm64 builds (Apple Silicon verified). The lab adds roughly 0.3 GiB at idle (measured), 0.8 GiB with every cap reached; k6 uses memory only while a test runs. cAdvisor is **not** included: it does not work reliably on Docker Desktop, so there are no per-container CPU/memory panels (use `docker stats`).

Files: `deploy/perf-lab/docker-compose.perf.yml` (overlay), `deploy/perf-lab/prometheus/prometheus.yml`, `deploy/perf-lab/postgres-exporter/queries.yaml`, `deploy/perf-lab/grafana/{provisioning,dashboards,build_dashboards.py,check_panels.py}`, `scripts/perf-lab-up.sh`, `scripts/perf-lab-down.sh`.

## Start and stop

```bash
scripts/demo-up.sh                 # the demo must already be running (same COMPOSE_PROJECT_NAME)
scripts/perf-lab-up.sh             # reuse images;  --build rebuilds the activity-service image first
scripts/perf-lab-down.sh           # stop the lab, restore activity-service to the plain demo configuration
```

`perf-lab-up.sh`:

1. Checks Docker, then that the demo stack (postgres, redis, keycloak, activity-service, edge) is running; otherwise prints the exact `scripts/demo-up.sh` command and exits.
2. Creates `deploy/perf-lab/.env.perf` once (mode 600, git-ignored): `PERF_LAB_KEY` (fault-switch secret), `PERF_GRAFANA_ADMIN_PASSWORD`, `PERF_PG_RO_PASSWORD`. Values are random, never printed.
3. Creates, idempotently, the PostgreSQL role `perf_ro` (LOGIN, no superuser, `default_transaction_read_only = on`, `pg_monitor`, SELECT only on `activity_db`). The exporter connects as `perf_ro`.
4. Recreates **only `activity-service`**, and only when its configuration or image changed (it says so first). This **restarts activity-service** (about a minute); its data in PostgreSQL and Redis is kept. The other application containers are never touched (`--no-deps` everywhere).
5. Starts Prometheus, Grafana and the two exporters and waits until they are healthy; prints the URLs.

`perf-lab-down.sh` removes the lab containers and recreates `activity-service` from the plain demo file (this restarts it once; the loopback port and fault switch go away). **No volume is removed**: the application's volumes and the lab's `perf-prometheus-data` / `perf-grafana-data` stay. Both scripts are idempotent and honour `COMPOSE_PROJECT_NAME`.

Every Compose command that includes the overlay needs `.env.perf` (the overlay has required secrets with no defaults). The documented form is:

```bash
docker compose --env-file deploy/local-demo/.env.demo --env-file deploy/perf-lab/.env.perf \
  -f deploy/local-demo/docker-compose.demo.yml -f deploy/perf-lab/docker-compose.perf.yml <command>
```

Relative paths in the overlay are written against `deploy/local-demo/` (the first `-f` file's directory).

## Running k6

```bash
docker compose ... --profile k6 run --rm k6 run -o experimental-prometheus-rw \
  --tag testid=<runId> /scripts/<script>.js
```

The container is on the demo network and targets `http://edge` (env `BASE_URL`). `perf-lab/k6` is mounted read-only at `/scripts`, `perf-lab/results` read-write at `/results` (tokens in, summaries out). Remote write goes to `http://prometheus:9090/api/v1/write` (`K6_PROMETHEUS_RW_SERVER_URL`), trend stats `p(50),p(95),p(99),max`, push interval 5 s. Tag every run with `testid=<runId>`: the Load dashboard filters on it. k6 series seen in Prometheus: `k6_http_reqs_total{status,method,name,testid,...}`, `k6_http_req_duration_{p50,p95,p99,max}`, `k6_http_req_failed_rate`, `k6_checks_rate`, `k6_vus`, `k6_iterations_total`, `k6_data_sent_total`, `k6_data_received_total`.

## What Prometheus scrapes

| Job | Target | Interval | Notes |
|---|---|---|---|
| `activity-service` | `activity-service:8084/actuator/prometheus` | 5 s | inside the Docker network; the edge does **not** route `/actuator` (it answers the SPA page) |
| `postgres-exporter` | `postgres-exporter:9187` | 10 s | includes `pg_groupevent_*` from `queries.yaml` |
| `redis-exporter` | `redis-exporter:9121` | 5 s | `--check-streams=groupevent:registrations`, DLQ length via `--check-single-keys` |
| `prometheus` | itself | 10 s | |

## Metric reference (observed, not assumed)

Seen on a running activity-service (image `outdoor/activity-service:local` with the lab instrumentation) and the exporters.

- Admission and fulfilment (Micrometer): `groupevent_admission_total{outcome=admitted|full|duplicate|not_open|closed|cancelled|not_ready|meta_missing|unavailable}`, `groupevent_fulfillment_total{result=confirmed|already_active|not_admitted}`, `groupevent_fulfillment_retries_total`, `groupevent_fulfillment_failed_total{reason}`, `groupevent_fulfillment_dead_lettered_total`, `groupevent_fulfillment_reclaimed_total`, `groupevent_compensation_total{result,path}`, `groupevent_redis_release_failed_total`. Counters with a label appear on first use.
- Timers (histograms, `_bucket` series): `groupevent_admission_seconds`, `groupevent_registration_latency_seconds` (admission to CONFIRMED), and `http_server_requests_seconds`.
- Gauges (read from Redis at most once per second): `groupevent_stream_length`, `groupevent_stream_lag`, `groupevent_stream_pending`, `groupevent_stream_dlq_length`, `groupevent_perf_fault{mode}`.
- HTTP: `http_server_requests_seconds_{count,sum,bucket}{uri,method,status,outcome}`, `http_server_requests_active_seconds_gcount` (in flight). A request refused with 401 before routing has `uri="UNKNOWN"`.
- JVM / pool: `jvm_memory_*`, `jvm_gc_pause_seconds_*`, `jvm_threads_*`, `process_cpu_usage`, `system_cpu_usage`, `hikaricp_connections_*` (acquire time is a summary), `lettuce_seconds_{count,sum}` (a summary, labelled `db_operation`), `logback_events_total`. **Absent:** `tomcat_threads_*` (no thread-pool panel), container metrics.
- PostgreSQL exporter: `pg_up`, `pg_stat_database_*`, `pg_stat_activity_count`, `pg_locks_count`, `pg_database_size_bytes`, and the lab queries `pg_groupevent_registrations_count{scope,status}`, `pg_groupevent_failed_count{scope,reason}`, `pg_groupevent_events_{events,capacity,seats_taken}{scope,status}`, `pg_groupevent_invariants_{oversold_seats,oversold_events,seats_taken_mismatch_events,duplicate_active_registrations}{scope}`. `scope` is `all` (every event) or `perf_lab` (title starts with `Perf-Lab `).
- Redis exporter: `redis_up`, `redis_memory_used_bytes`, `redis_commands_processed_total`, `redis_connected_clients`, `redis_db_keys`, `redis_stream_length{stream}`, `redis_stream_group_lag`, `redis_stream_group_messages_pending`, `redis_stream_group_consumers`, `redis_key_size{key="groupevent:registrations:dlq"}`.

No metric carries a user, subject or event id label.

## Read-only guarantees and their limits

- PostgreSQL: the exporter uses `perf_ro`: SELECT only, sessions read-only by default, no write privilege on any table. The correctness queries are plain `SELECT`s over `event_registrations` and `group_events`.
- Redis: the demo Redis has no ACL users and the lab does not change it (out of scope), so "read-only" means the exporter only issues `INFO`, `XINFO` and size reads. This is a convention, not an enforced permission.
- Grafana: anonymous access off, sign-up off, telemetry and update checks off, dashboards provisioned with `allowUiUpdates: false`; bound to loopback only. Prometheus is bound to loopback too (it has no authentication).
- The fault switch port (`127.0.0.1:8084`) is loopback only; the endpoint requires the `X-Perf-Lab-Key` header (`PERF_LAB_KEY`) and is not routed by the edge.

## Verified on this machine

Checked against a real, separate scratch Compose project built from the same demo file (see the hand-off report): all four Prometheus targets `up`, Grafana healthy with the datasource answering, four dashboards provisioned, k6 remote write visible in Prometheus, real traffic (join duplicates, `409 FULL`, fulfilment) visible in the panels, the up / down / up cycle idempotent. `python3 deploy/perf-lab/grafana/check_panels.py` re-runs every panel query against Prometheus and prints DATA / EMPTY per panel.

## Known limits

- Application-wide counters (`groupevent_*_total`, `http_server_requests_*`) cover the whole process lifetime and all callers; the per-run verdict comes from the verifier, not from Prometheus.
- Counters reset when activity-service restarts (the up script restarts it once); `increase()` and `rate()` handle the reset.
- Prometheus keeps 2 days; the scrape interval (5 s) bounds time resolution.
- Hardware numbers (RPS, latency) are those of one laptop sharing a Docker VM with a Kubernetes node; they are not a production claim.
