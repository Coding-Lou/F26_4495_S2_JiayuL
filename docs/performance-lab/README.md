# Performance & Reliability Lab

A local, reproducible tool that **measures** how Group Event registration behaves (correctness under concurrency,
latency, throughput, recovery from failure) and **verifies** the business invariants independently of the application's
own counters. It is an engineering demonstration tool, not a product feature, and it never runs against anything
except the isolated Local Demo Docker stack.

## What is in it

| Part | Where | Role |
|---|---|---|
| Interactive HTML lab | `perf-lab/ui/` (served at http://127.0.0.1:8099/) | Configure an experiment, watch it run live, read the invariant table, export, replay a recorded run |
| Orchestrator + verifier | `perf-lab/server/` (Node 22, no dependencies) | Allowlisted experiment API, load generation, fault control, read-only PostgreSQL/Redis verification, result artifacts |
| k6 load script | `perf-lab/k6/s04.js` | Sustained / high-concurrency load (scenario S04), remote-writes to Prometheus |
| Monitoring stack | `deploy/perf-lab/` | Prometheus, Grafana (4 provisioned dashboards), postgres/redis exporters, k6 service |
| Application metrics | `Project/Backend/activity-service` | Micrometer metrics and a property-gated, test-only consumer fault switch |
| Scripts | `scripts/perf-lab-up.sh`, `perf-lab-down.sh`, `perf-smoke.sh`, `perf-suite.sh` | Start/stop, short check, full suite |

Documents: [ARCHITECTURE](ARCHITECTURE.md), [EXPERIMENTS](EXPERIMENTS.md), [METRICS](METRICS.md),
[MONITORING](MONITORING.md), [DASHBOARDS](DASHBOARDS.md), [ARTIFACTS](ARTIFACTS.md), [VERIFICATION](VERIFICATION.md),
[UI](UI.md), [KNOWN LIMITATIONS](LIMITATIONS.md), [professor demo runbook](PERFORMANCE_LAB_DEMO.md),
[Chinese learning guide](LEARNING_GUIDE_ZH.md), and the build contract [SPEC](SPEC.md).

## Start (exact commands)

Prerequisites: Docker Desktop (give it 8 GiB or more; stop other heavy containers), Node 22. The demo stack must run:

```bash
export COMPOSE_PROJECT_NAME=outdoor-rc          # or leave unset to use the default project outdoor-demo
scripts/demo-up.sh                               # reuses existing images; first run builds them (several minutes)
scripts/perf-lab-up.sh                           # Prometheus, Grafana, exporters; restarts ONLY activity-service
                                                 # (published on 127.0.0.1:8084, fault switch on, stream min-idle 5 s)
node perf-lab/server/index.js                    # the orchestrator, http://127.0.0.1:8099/  (loopback only)
```

Open **http://127.0.0.1:8099/** (the lab) and **http://localhost:3001** (Grafana, user `admin`, password in
`deploy/perf-lab/.env.perf`, which is git-ignored and never printed).

Short checks: `scripts/perf-smoke.sh` (about a minute). Full suite: `scripts/perf-suite.sh` (add `--large` for the
1000-user flash crowd, `--only S02,S03` to select).

## Stop (exact commands)

```bash
# Ctrl-C the orchestrator, then:
scripts/perf-lab-down.sh      # removes only the lab containers, restores activity-service to the plain demo config
scripts/demo-down.sh          # (optional) stops the demo itself; data volumes are kept
```

Nothing deletes volumes. Lab data is scoped by name: Keycloak users `perf-lab-NNNN`, events titled
`Perf-Lab <runId>: ...` (cancelled at the end of each run). Remove the lab users later, after confirming the list:
`KEYCLOAK_ADMIN=... KEYCLOAK_ADMIN_PASSWORD=... node Project/Frontend/e2e/group-events/cleanup-qa-users.mjs --prefix=perf-lab-`
(lists only; add `--delete` to delete) or use the Keycloak admin console (demo Keycloak: http://localhost:8181/admin).

## Safety model

- The browser talks only to the orchestrator. The orchestrator exposes a fixed list of operations (list scenarios, start a
  bounded run, stop, read results, export). No endpoint accepts SQL, shell, URLs or file paths; parameters are validated
  server-side; foreign `Host`/`Origin` headers are refused; it binds `127.0.0.1`.
- Database and Redis are read only (fixed SQL and commands); the only writes are product API calls (event creation as the
  demo organizer, joins and cancels as lab users) and the key-protected consumer fault switch.
- The fault switch (`/internal/perf-lab/consumer`) exists only when `ACTIVITY_PERF_LAB_ENABLED=true` and a key is
  configured; the lab overlay sets both, the edge never routes it, defaults are off, and a forgotten fault resets itself
  after 300 s.
- Tokens, passwords and Authorization headers are never written to artifacts; the Grafana password and the lab key live in
  `deploy/perf-lab/.env.perf` (mode 600, git-ignored).
