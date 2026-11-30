# Performance Lab: activity-service metric reference

Exact Prometheus names as exported at `/actuator/prometheus` (Micrometer, `micrometer-registry-prometheus`), derived from the code and from a real scrape of the Spring Boot test context against Testcontainers Redis 7 and PostgreSQL 17. Every series carries the constant label `application="activity-service"` (`management.metrics.tags.application`); it is omitted from the "Labels" column. No metric carries a user, subject, event or entry label.

Scope: **application-wide** = cumulative since the JVM started, across all events and all runs (use `increase()`/`rate()` or a before/after delta for one run); **gauge** = instantaneous. Authoritative per-run outcomes come from the verifier (PostgreSQL / Redis queries), not from these counters.

## Registration pipeline (`groupevent_*`)

| Prometheus name | Type | Labels | Unit | Meaning | Scope |
|---|---|---|---|---|---|
| `groupevent_admission_total` | counter | `outcome` = `admitted`, `duplicate`, `full`, `not_open`, `closed`, `cancelled`, `not_ready`, `meta_missing`, `unavailable` | count | Result of each Redis admission call. `unavailable` = Redis timeout or connection failure (outcome unknown, HTTP 503). Business rejections are `full`, `not_open`, `closed`, `cancelled`. Existing. | application-wide |
| `groupevent_admission_seconds` (`_bucket{le}`, `_count`, `_sum`) | histogram (timer) | `le` on buckets | seconds | **New.** Duration of the admission call inside `EventRegistrationService.join` (Redis Lua admit, plus the lazy event-meta load when Redis has no meta). It excludes HTTP, JWT validation and the PostgreSQL status read on a duplicate, so it is the server-side admission cost, not the client-observed latency. It is recorded for every call, including ones that end in a 409 or in a Redis timeout. Buckets 1 ms to 30 s (69 bucket boundaries) plus `+Inf`. | application-wide |
| `groupevent_admission_seconds_max` | gauge | none | seconds | Micrometer decaying maximum of the same timer (not a bucket). | application-wide |
| `groupevent_registration_latency_seconds` (`_bucket{le}`, `_count`, `_sum`) | histogram (timer) | `le` on buckets | seconds | Admission-to-terminal: time from the stream entry id (millisecond timestamp assigned by Redis at admission) to a committed CONFIRMED registration, recorded by the consumer. Only CONFIRMED results are recorded (failures and already-active duplicates are not). Histogram buckets were already enabled in code (`publishPercentileHistogram`); 1 ms to 30 s bounds are now explicit in `application.yaml`. The clock of the entry id is Redis's, `clock.millis()` is the app's: they share one host in the lab. | application-wide |
| `groupevent_registration_latency_seconds_max` | gauge | none | seconds | Decaying maximum of the timer above. | application-wide |
| `groupevent_fulfillment_total` | counter | `result` = `confirmed`, `already_active`, `not_admitted` | count | Entries successfully resolved by the consumer (acknowledged). Existing. | application-wide |
| `groupevent_fulfillment_retries_total` | counter | none | count | Entries left pending after a transient infrastructure failure, to be retried. Existing. | application-wide |
| `groupevent_fulfillment_failed_total` | counter | `reason` = `cancelled`, `not_open`, `closed`, `full`, `event_not_found`, `processing_failed` | count | Permanent failures (FAILED row written). Existing; a series appears on first occurrence. | application-wide |
| `groupevent_fulfillment_dead_lettered_total` | counter | none | count | Entries copied to the dead-letter stream (retries exhausted or malformed). Existing. | application-wide |
| `groupevent_fulfillment_reclaimed_total` | counter | none | count | **New.** Pending entries actually claimed by the XPENDING/XCLAIM recovery path (the XCLAIM result size). First deliveries are not counted. One entry reclaimed twice counts twice. | application-wide |
| `groupevent_compensation_total` | counter | `result` = `applied`, `skipped`; `path` = `failure`, `retries_exhausted`, `cancel` | count | Redis seat releases (compensation). Existing; a series appears on first occurrence. | application-wide |
| `groupevent_redis_release_failed_total` | counter | none | count | A Redis seat release after a committed cancel failed or removed no user. Existing. | application-wide |
| `groupevent_stream_pending` | gauge | none | entries | Pending (delivered, not acknowledged) entries of the group. Existing: set at the start of each recovery pass (about once per second). **Changed only for the lab fault `STOP_AFTER_READ`:** the poll also refreshes it, because recovery is skipped in that mode. | gauge |
| `groupevent_stream_length` | gauge | none | entries | **New.** `XLEN groupevent:registrations` (the stream is not trimmed, so it grows with admissions). Reads Redis at most once per second (cached; shared by the three new stream gauges). | gauge |
| `groupevent_stream_lag` | gauge | none | entries | **New.** `lag` of group `group-event-registration` from `XINFO GROUPS`: entries not yet delivered to the group (unread backlog). Not updated (previous value kept, or `NaN` if never read) when Redis reports `lag` as nil, which happens on Redis before 7.0 and after entries were deleted from the middle of the stream. It never reports a fake 0. | gauge |
| `groupevent_stream_dlq_length` | gauge | none | entries | **New.** `XLEN groupevent:registrations:dlq`. | gauge |
| `groupevent_perf_fault` | gauge | `mode` = `PAUSED_BEFORE_READ`, `STOP_AFTER_READ` | 0/1 | **New, lab only.** 1 while that fault is active. The series do not exist unless `activity.perf-lab.enabled=true`. `NONE` has no series (both are 0). | gauge |

Gauge caching and failure behaviour: the three new stream gauges are evaluated on scrape; a read happens only if the cached value is older than 1 s, so any scrape rate costs at most one Redis round trip set per second, never per request. A Redis failure keeps the previous value (debug log only). Before the first successful read a gauge is `NaN`, which Prometheus stores as a stale-looking sample rather than 0.

## Pre-existing, unchanged

| Prometheus name | Type | Notes |
|---|---|---|
| `http_server_requests_seconds_bucket/_count/_sum` (+ `_max`) | histogram | Labels `method`, `uri`, `status`, `outcome`, `exception`, `error`. Histogram buckets enabled in `application.yaml`. Use `uri` = the route template (for example `/api/group-events/{eventId}/registrations`). 409 business rejections are `status="409"`, `outcome="CLIENT_ERROR"`; infrastructure errors are 5xx. |
| `http_server_requests_active_seconds*` | histogram/gauges | In-flight server requests. |
| `jvm_*`, `process_*`, `system_*`, `disk_*`, `executor_*`, `logback_events_total` | various | Standard Micrometer binders. |
| `hikaricp_connections*`, `jdbc_connections_*` | gauge/summary | PostgreSQL pool. |
| `lettuce_seconds*`, `lettuce_active_seconds*` | summary | Lettuce Redis command timers. |

## Configuration

- `management.metrics.distribution.percentiles-histogram`: `http.server.requests`, `groupevent.admission`, `groupevent.registration.latency` = true.
- `minimum-expected-value` 1 ms and `maximum-expected-value` 30 s for the two group-event timers (a sample above 30 s lands only in `+Inf`).
- Fault switch (test-only): `activity.perf-lab.enabled` (env `ACTIVITY_PERF_LAB_ENABLED`, default false), `activity.perf-lab.key` (env `ACTIVITY_PERF_LAB_KEY`, no default), `activity.perf-lab.auto-reset` (env `ACTIVITY_PERF_LAB_AUTO_RESET`, default `300s`).

## What the scrape did not cover

- `groupevent_fulfillment_failed_total`, `groupevent_compensation_total`, `groupevent_fulfillment_retries_total` and the `groupevent_perf_fault` series were verified by tests and code, not seen in the scrape sample (their series exist only after the first event of that kind). The gauges `groupevent_perf_fault{mode}` were read through the `MeterRegistry` in the fault tests.
- The scrape was taken from the Spring test context, not from a running container; the lead should confirm the same names on `http://127.0.0.1:8084/actuator/prometheus` once the lab overlay is up.
