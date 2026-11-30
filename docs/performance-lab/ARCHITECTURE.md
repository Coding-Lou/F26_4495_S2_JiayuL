# Architecture of the Performance Lab

```
 Browser (professor's screen)
   |  http://127.0.0.1:8099      (loopback only)
   v
 Interactive HTML Lab  (perf-lab/ui, static; SSE for live progress)
   |  allowlisted JSON API
   v
 Orchestrator (perf-lab/server, Node 22)                                  Grafana :3001 <- Prometheus :9091
   |      |           |            |                                          ^   ^    ^
   |      |           |            +--> k6 container (S04) --remote write----+   |    |
   |      |           |                                                         |    |
   |      |           +--> read-only verifier --docker compose exec--> PostgreSQL  | postgres-exporter
   |      |                                                        --> Redis      | redis-exporter
   |      +--> Keycloak (admin API: lab users; password grant: tokens)            |
   |                                                                              |
   +--> product API through the demo edge (nginx :3000) --> activity-service --scrape /actuator/prometheus
                                      |                           |
                                      |                           +--> Redis: Lua admission, stream, consumer group
                                      +--- /internal/perf-lab/consumer (key, loopback :8084) <-- fault control
                                                                  +--> PostgreSQL activity_db: registrations
```

Two independent views of correctness, on purpose:

1. **Grafana** (operational visibility): application-wide counters, rates, latency histograms, stream health, JVM,
   connection pool, exporters. Prometheus counters are **not** used to prove database invariants.
2. **The verifier** (authoritative): after every run it reads PostgreSQL (`group_events`, `event_registrations`), Redis
   (seat counter, admitted set, stream, pending entries, dead letters) and the status API, evaluates the invariants
   (`VERIFICATION.md`), and writes the evidence into `result.json`. Unreadable data gives INCONCLUSIVE, never PASS.

## What each scenario exercises

| Scenario | Components highlighted in the UI diagram |
|---|---|
| S02 overselling | Redis Lua admission (atomic seat decrement) and the PostgreSQL conditional update / unique index |
| S03 duplicates | Lua duplicate check (admitted set), partial unique index on active registrations |
| S05 recovery | Redis Stream, consumer group, pending entries list, XCLAIM after min-idle, acknowledgement |
| S06 compensation | Fulfilment failure transition (FAILED + reason), guarded release-and-ack script, seat counter |

Source files and tests per scenario are listed by the lab itself (`GET /api/scenarios`) and in `EXPERIMENTS.md`.

## What was changed in the application (and nothing else)

`Project/Backend/activity-service` only: gauges for stream length, lag and dead-letter length; a reclaimed-entries counter;
an admission timer with histogram buckets; a property-gated fault gate in the consumer (`perflab` package, default off).
Registration logic, API contracts and database schema are untouched. Metric names: `METRICS.md`.
