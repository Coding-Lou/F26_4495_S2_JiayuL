<div align="center">

# Outdoor Trip Companion

**An AI-assisted outdoor trip planner, with a group-event registration system built to stay correct under concurrency and failure.**

<p>
  <img alt="Status" src="https://img.shields.io/badge/status-capstone%20project-2F6F4E?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-577%20backend%20%C2%B7%20400%20frontend-2F6F4E?style=flat-square" />
  <img alt="E2E" src="https://img.shields.io/badge/real--backend%20E2E-23%2F23-2F6F4E?style=flat-square" />
</p>
<p>
  <img alt="Java" src="https://img.shields.io/badge/Java-21-ED8B00?style=flat-square&logo=openjdk&logoColor=white" />
  <img alt="Spring Boot" src="https://img.shields.io/badge/Spring%20Boot-4.1-6DB33F?style=flat-square&logo=springboot&logoColor=white" />
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL%20%2B%20PostGIS-17-4169E1?style=flat-square&logo=postgresql&logoColor=white" />
  <img alt="Redis" src="https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white" />
  <img alt="Keycloak" src="https://img.shields.io/badge/Keycloak-26-4D4D4D?style=flat-square&logo=keycloak&logoColor=white" />
  <img alt="Flyway" src="https://img.shields.io/badge/Flyway-migrations-CC0200?style=flat-square&logo=flyway&logoColor=white" />
</p>
<p>
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" />
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind%20CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" />
  <img alt="TanStack Query" src="https://img.shields.io/badge/TanStack%20Query-5-FF4154?style=flat-square&logo=reactquery&logoColor=white" />
  <img alt="Three.js" src="https://img.shields.io/badge/Three.js-avatar-000000?style=flat-square&logo=threedotjs&logoColor=white" />
</p>
<p>
  <img alt="Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" />
  <img alt="Prometheus" src="https://img.shields.io/badge/Prometheus-metrics-E6522C?style=flat-square&logo=prometheus&logoColor=white" />
  <img alt="Grafana" src="https://img.shields.io/badge/Grafana-11-F46800?style=flat-square&logo=grafana&logoColor=white" />
  <img alt="k6" src="https://img.shields.io/badge/k6-load%20testing-7D64FF?style=flat-square&logo=k6&logoColor=white" />
</p>

</div>

**Student:** Jiayu Lou \
**Student ID:** 300398003 \
**Course:** CSIS 4495 \
**Section:** Section 2 \
**Instructor:** Padmapriya Arasanipalai Kandhadai \
**Team Lead:** Jiayu Lou — Individual Project \
**Date:** September 2026

---

[Overview](#overview) ·
[Highlights](#highlights) ·
[Architecture](#architecture) ·
[Load Testing & Reliability](#load-testing--reliability) ·
[Quick Start](#quick-start) ·
[Project Layout](#project-layout) ·
[Known Limitations](#known-limitations) ·
[Work Date / Hours Log](#5-work-date--hours-log)

## Overview

Outdoor Trip Companion takes a person from *"where should I go this weekend?"* to *"I know the trail, I know what to bring, and I am ready"*, and afterwards to *"I kept the memory."*

**Discover → Plan → Prepare → Finish preparation → saved Plan → Go in real life → Remember → optionally share back to Discover.**

It is a set of **Spring Boot microservices** behind one browser origin, with a **React** front end, **Keycloak** for sign-in, and one flagship distributed-systems feature: **Group Events**, where many people compete for a limited number of seats and the system must stay correct while requests race, services fail and messages are redelivered.

<p align="center">
  <img src="docs/images/homepage-upcoming-adventures.png" alt="The public homepage section Upcoming adventures, showing four event cards with photos, dates, locations, difficulty and registration counts" width="900" />
  <br />
  <sub>The public homepage lists real, backend-created events. Visitors browse without signing in and authenticate only when they press <b>Join event</b>.</sub>
</p>

| Flow | What has to stay correct |
| --- | --- |
| **AI trip planning** | Multi-turn preference extraction, explicit constraints that are respected, weather-aware scoring, honest handling of missing data |
| **Gear and Plans** | Per-user ownership, idempotent plan creation, a real-time 3D avatar that shows only equipped gear |
| **Group Events** | No overselling under a burst, one seat per person, recovery of accepted work after a failure, safe seat release, administrator-only event management |

## Highlights

### Atomic admission, asynchronous fulfilment
A join runs one **Redis Lua script** that checks eligibility (status and registration window), rejects duplicates, takes a seat and appends an entry to a **Redis Stream**, all atomically. The HTTP answer is `202 QUEUED`, which means *accepted for processing*, never *registered*. A consumer group then writes the registration to PostgreSQL in a transaction guarded by a conditional update and a unique index.
→ 200 users racing for 10 seats produce exactly **10 confirmed registrations and 190 `409 FULL`**; 1,000 users for 100 seats produce exactly **100** (see [Load Testing](#load-testing--reliability)).

### Recovery that does not lose accepted work
Entries that were read but not acknowledged are reclaimed with `XPENDING` / `XCLAIM`, retried a bounded number of times, then dead-lettered. A registration that can never complete becomes a durable **`FAILED`** state with a reason, and its seat is returned through an **idempotent, guarded release script**. Delivery is at-least-once; the business effect is idempotent. Exactly-once delivery is not claimed.

### Honest about uncertainty
A timeout or `503` on a join is never treated as proof of failure or success: the response carries an `outcome` (`UNKNOWN` or `NOT_EXECUTED`), a join is never retried automatically, and the front end asks the authoritative status endpoint. The UI never confirms optimistically, recovers its state after a refresh, and polls with a bound.

### Public discovery, protected actions
The event list and one event are public, so visitors can browse before signing in. Joining, registration status, *My events*, and every administrative action stay authenticated, and creating or cancelling an event requires the Keycloak realm role `event-admin`. Only the two read endpoints are public, matched explicitly (the id must be a UUID); security regression tests cover anonymous, normal and administrator callers.

### Real-time 3D only where it matters
The Gear Studio renders a persistent Three.js avatar that shows only the gear the user has equipped. Everything else is a calm 2D interface, and planning, preparation and gear selection work without the avatar.

### A load-testing lab with independent verification
A local **Performance & Reliability Lab** runs eight reproducible experiments against the real stack, then checks the business invariants by reading **PostgreSQL and Redis directly** instead of trusting application counters. Results can be exported and replayed offline.

### Operable on one machine
One command starts the whole product in Docker (`scripts/demo-up.sh`), with its own Compose project, seed data created through the real APIs, and an optional monitoring stack. Kubernetes and Helm manifests exist and are validated against a local API server, but they have not been deployed.

## Architecture

```mermaid
flowchart LR
    B[Browser] --> E[nginx edge<br/>one origin, Ingress role]
    B -. "OIDC code + PKCE" .-> KC[Keycloak]
    E --> FE[React app<br/>static files]

    E -- "/api/users/me/gear" --> US[user-service :8081]
    E -- "/api/trails" --> TR[trail-service :8082]
    E -- "/api/planner<br/>/api/recommendations/pack" --> RC[recommendation-service :8083]
    E -- "/api/group-events" --> AC[activity-service :8084]
    E -- "/api/memories" --> ME[memory-service :8085]
    E -- "/api/plans" --> PL[plan-service :8086]

    US --> UDB[(user_db)]
    TR --> TDB[(trail_db<br/>PostGIS)]
    ME --> MDB[(memory_db)]
    PL --> PDB[(plan_db)]
    AC --> ADB[(activity_db)]
    AC --> RD[(Redis<br/>Lua admission + Stream)]

    RC --> TR
    RC --> US
    RC --> OAI[OpenAI]
    RC --> OM[Open-Meteo]
    ME --> TR
    PL --> TR
    AC --> TR

    US -. "validate JWT" .-> KC
    TR -. "validate JWT" .-> KC
    RC -. "validate JWT" .-> KC
    AC -. "validate JWT" .-> KC
    ME -. "validate JWT" .-> KC
    PL -. "validate JWT" .-> KC

    PR[Prometheus] -- "scrape" --> AC
    PR --> PGX[postgres + redis exporters]
    GF[Grafana] --> PR
    K6["k6 / Lab orchestrator"] -- "load + verify" --> E
```

The browser reaches every service through one origin, so no CORS is needed. In development a Vite proxy plays the edge's role, in the Local Demo an nginx container does, and for a cluster the equivalent is a Gateway/HTTPRoute (see `Project/k8s`). Each service owns its database; there are no cross-database foreign keys.

**Life of a registration**

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as activity-service
    participant R as Redis
    participant W as Stream consumer
    participant P as PostgreSQL

    C->>A: POST /api/group-events/{id}/registrations (JWT)
    A->>R: Lua: eligibility, duplicate check, take a seat, XADD
    alt not open, closed, cancelled or full
        R-->>A: rejected, nothing consumed
        A-->>C: 409 NOT_OPEN / CLOSED / CANCELLED / FULL
    else admitted
        A-->>C: 202 QUEUED (accepted, not registered)
        W->>R: XREADGROUP (and XCLAIM for stuck entries)
        W->>P: one transaction: reserve a seat (conditional UPDATE), insert CONFIRMED
        W->>R: XACK
        Note over W,R: Permanent failure: FAILED + reason, guarded release-and-ack script, dead letter after the retry limit
    end
    loop bounded polling
        C->>A: GET /api/group-events/{id}/registrations/me
        A-->>C: QUEUED, then CONFIRMED (or FAILED with a reason)
    end
```

1. **Admit.** One Lua script decides eligibility, duplicates and seats atomically. A rejected request changes no state.
2. **Accept.** The client gets `202 QUEUED`. Nothing is promised yet.
3. **Fulfil.** A consumer group commits the registration to PostgreSQL. A conditional update and a unique index make the effect idempotent.
4. **Recover.** Unacknowledged entries are reclaimed and retried; a permanent failure becomes `FAILED` and returns its seat exactly once.
5. **Converge.** The status endpoint is the only authority. The UI reads it, with a bound, until the state is terminal.

Details: [`docs/architecture.md`](docs/architecture.md), [`docs/features/015-registration-reliability.md`](docs/features/015-registration-reliability.md), [`docs/engineering-decisions.md`](docs/engineering-decisions.md).

## Load Testing & Reliability

The **Performance & Reliability Lab** (`perf-lab/`, `deploy/perf-lab/`) has two complementary views. **Grafana** shows operational behaviour (rates, latency, stream health, JVM). A **verifier** reads PostgreSQL and Redis after every run and is the authority for correctness. Metrics from Prometheus are never used to prove a database invariant.

> All numbers are from **one laptop** (Apple M4, 10 CPUs, Docker VM about 7.7 GiB) running the load generator, the whole stack and the monitoring together. They show correct behaviour and relative cost. **They are not production capacity claims.**

### Recorded results

Eleven genuine runs are stored in [`perf-lab/recorded/`](perf-lab/recorded/) and can be replayed in the lab or opened offline as `report.html`.

| Scenario | Workload | Result | Admission P95 |
| --- | --- | --- | ---: |
| S01 Baseline | 20 users, 100 seats | 20 / 20 confirmed | 10 ms |
| S02 Flash crowd | 200 users, 10 seats | **10 confirmed, 190 × `409 FULL`, 0 oversold** | 184 ms |
| S02 Flash crowd | 500 users, 50 seats | 50 confirmed, 450 × `409 FULL`, 0 oversold | 1.1 s |
| S02 Flash crowd | 1,000 users, 100 seats | **100 confirmed, 897 × `409 FULL`, 0 oversold**, 3 edge `502` recorded as infrastructure errors | 2.2 s |
| S03 Duplicates | 1 user, 100 concurrent joins | 1 registration, 104 duplicate requests handled idempotently, **0 duplicate records** | 105 ms |
| S04 High concurrency (k6) | 100 virtual users, 2 events | 200 / 200 confirmed, 0 oversold | 11 ms |
| S05 Recovery, case A | consumer paused before reading | 30 admissions kept, all confirmed after recovery in about 4.1 s | 19 ms |
| S05 Recovery, case B | consumer stopped after reading, before acknowledging | **30 pending entries reclaimed**, all confirmed in about 4.4 s, no duplicates | 11 ms |
| S06 Compensation | event cancelled while admissions are queued | all `FAILED` (reason `CANCELLED`), inventory back to 20 / 20, repeated cancel changes nothing | 12 ms |
| S07 Eligibility | not-yet-open, closed, cancelled and full events | correct `409` codes, no admission, no inventory change | 124 ms |
| S08 Cancel and rebook | one seat released while another user waits | the waiting user is confirmed, no double release | 10 ms |

Admission latency is measured client-side and rises with burst size, because a 1,000-request burst also queues inside the generator and the VM. Fulfilment latency (join response to `CONFIRMED`) was about 0.9 s at baseline and P50 5.6 s / P95 10.3 s for the 1,000-user burst: **the consumer commits roughly ten registrations per second per instance** (one poll per second, batch of ten), so a large burst appears as stream lag and fulfilment latency, not as lost work.

### Business invariants, verified independently

After each run the verifier reads PostgreSQL, Redis and the status API and evaluates the invariants. Anything it cannot read is reported as `INCONCLUSIVE`, never `PASS`. This is the table for the 1,000-user flash crowd:

<p align="center">
  <img src="docs/images/perf-lab/lab-s02-1000-invariants.png" alt="Business invariant table for the 1000-user flash crowd: all 10 invariants PASS, with expected values, observed values, evidence sources and timestamps" width="900" />
</p>

### The lab

<p align="center">
  <img src="docs/images/perf-lab/lab-s02-1000-overview.png" alt="Performance Lab replay of a recorded 1000-user flash crowd with the RECORDED TEST RUN banner, environment details and KPI cards" width="900" />
  <br />
  <sub>A recorded run is always labelled <b>RECORDED TEST RUN</b>. It is never presented as a live measurement.</sub>
</p>

<p align="center">
  <img src="docs/images/perf-lab/lab-s02-1000-charts.png" alt="Charts from real samples: requests per second, admission latency percentiles, admission versus fulfilment latency and the HTTP status distribution" width="900" />
  <br />
  <sub>Every series comes from real samples taken during the run. The status chart separates expected business rejections (409) from infrastructure errors (502).</sub>
</p>

### Failure recovery

<p align="center">
  <img src="docs/images/perf-lab/lab-s05-recovery.png" alt="Consumer recovery timeline: the consumer stops after reading, 30 entries stay pending, the mode is restored, the entries are reclaimed and confirmed" width="900" />
  <br />
  <sub>Case B: the consumer stops after reading but before acknowledging. The 30 entries stay pending while the status API says <code>QUEUED</code>, then are reclaimed and confirmed. The fault is a test-only, key-protected switch, not a crash of the JVM.</sub>
</p>

### Grafana dashboards

Four dashboards are provisioned from version-controlled JSON (`deploy/perf-lab/grafana/`).

| Dashboard | Shows |
| --- | --- |
| **Group Event Business Correctness** | PostgreSQL-backed oversold seats, duplicate active registrations and counter mismatches (all 0), plus application-wide counters, clearly labelled as such |
| **Load Test and API Performance** | k6 client-side and Spring server-side latency, rates and status codes, with business `409`s kept apart from infrastructure errors |
| **Redis Streams and Reliability** | Stream length, unread lag, pending entries, reclaimed and dead-lettered entries, fault-mode windows, compensation |
| **Application and Infrastructure** | JVM heap and GC, threads, CPU, HikariCP, PostgreSQL and Redis exporters |

<p align="center">
  <img src="docs/images/perf-lab/grafana-load.png" alt="Grafana dashboard Load Test and API Performance with k6 client-side panels and activity-service server-side latency and status panels" width="900" />
  <br />
  <sub>Load Test and API Performance.</sub>
</p>

<p align="center">
  <img src="docs/images/perf-lab/grafana-streams.png" alt="Grafana dashboard Redis Streams and Reliability showing stream length, unread lag, pending entries, reclaimed entries, fault-mode windows and compensation" width="900" />
  <br />
  <sub>Redis Streams and Reliability: the S05 fault windows, 60 reclaimed entries in total, and compensation activity.</sub>
</p>

<p align="center">
  <img src="docs/images/perf-lab/grafana-business.png" alt="Grafana dashboard Group Event Business Correctness with PostgreSQL oversold seats, duplicate registrations and seat mismatch all at zero" width="900" />
  <br />
  <sub>Group Event Business Correctness. Gaps in the series are real: PostgreSQL restarted several times while this laptop's Docker VM was short of memory.</sub>
</p>

<p align="center">
  <img src="docs/images/perf-lab/grafana-infra.png" alt="Grafana dashboard Application and Infrastructure with JVM, garbage collection, threads, connection pool, PostgreSQL and Redis panels" width="900" />
  <br />
  <sub>Application and Infrastructure.</sub>
</p>

Lab documentation: [`docs/performance-lab/README.md`](docs/performance-lab/README.md) · [experiments](docs/performance-lab/EXPERIMENTS.md) · [metric reference](docs/performance-lab/METRICS.md) · [limitations](docs/performance-lab/LIMITATIONS.md) · [demo runbook](docs/performance-lab/PERFORMANCE_LAB_DEMO.md) · [Chinese learning guide](docs/performance-lab/LEARNING_GUIDE_ZH.md).

### Test results

| Layer | Result |
| --- | --- |
| Backend (JUnit, Testcontainers with real PostgreSQL and Redis) | user 21 · trail 27 · **activity 277** · recommendation 114 · memory 95 · plan 43, 0 failures |
| Frontend (Vitest, Testing Library) | 400 tests, plus type check, lint and production build; `npm audit` reports 0 vulnerabilities |
| Real-backend end-to-end harness | 23 / 23 scenarios (`Project/Frontend/e2e/group-events/`) |
| Local Demo smoke test | 20 / 20 checks through the nginx edge (`scripts/demo-verify.sh`) |
| Browser checks (Chrome) | public homepage, sign-in and return, registration, My events, cancellation, mobile and tablet layouts |

## Quick Start

### Requirements

- Git
- Docker Desktop with Compose v2 (give it **8 GiB or more** of memory; a full Docker VM swaps and everything becomes slow)
- Node.js 22 only if you use the lab orchestrator or the Vite development mode

### Start the complete application

```bash
git clone <repository-url>
cd <repository>
./scripts/demo-up.sh
```

| Command | What it does |
| --- | --- |
| `scripts/demo-up.sh` | Reuses existing images (builds only missing ones), starts everything, adds example data once. It lists each image's build time and warns when source files are newer than their image. |
| `scripts/demo-up.sh --build` | Rebuilds the images. Unchanged layers come from the Docker cache. |
| `scripts/demo-up.sh --dev` | Backends in Docker, the front end on the Vite development server. |
| `scripts/demo-down.sh` | Stops the stack. Data is kept. |
| `scripts/demo-verify.sh` | Smoke test of Group Events through the edge. |
| `scripts/demo-restore.sh` | Puts the Group Event examples back to their starting state between rehearsals. |

| | |
| --- | --- |
| **Application** | http://localhost:3000 |
| **Keycloak admin** | http://localhost:8181/admin (`admin` / `admin-demo`) |
| **Demo accounts** | `demo` / `demo-password` (example gear, Plans, Memories) · `demo2` / `demo-password` (empty account) · `demo-admin` / `demo-password` (Group Events organizer, realm role `event-admin`) |

The credentials above are local demo values for the demo realm only; they protect nothing real.

### A three-minute tour

1. Open http://localhost:3000 signed out. Scroll past the Hero to **Upcoming adventures**, open an event, and press **Join event**.
2. Sign in as `demo2`. You return to the same event. Press **Register**: the panel shows *being processed*, then *registered*.
3. Open **Events → My events** to see it, then cancel it.
4. Sign in as `demo` and walk the planner: describe a hike, choose a trail and date, open Trip Preparation, equip gear in the Gear Studio, and **Finish preparation**.
5. Open **Plans** for the calendar, and **Memories** for the journal.

### Run the load tests

```bash
export COMPOSE_PROJECT_NAME=outdoor-demo   # the Compose project that is running
scripts/perf-lab-up.sh                     # Prometheus, Grafana, exporters; restarts only activity-service
node perf-lab/server/index.js              # the lab at http://127.0.0.1:8099
scripts/perf-smoke.sh                      # a one-minute check
scripts/perf-suite.sh                      # the full suite (add --large for the 1,000-user flash crowd)
scripts/perf-lab-down.sh                   # stop the lab and restore activity-service
```

Grafana is at http://localhost:3001 (user `admin`; the password is generated into the git-ignored `deploy/perf-lab/.env.perf`). Use a **separate Compose project** (for example `COMPOSE_PROJECT_NAME=outdoor-rc`) if you want the experiments' test users and events kept out of your demo data.

### Development

```bash
# Backend (Java 21, Maven multi-module): from Project/Backend
mvn -pl activity-service test
mvn -pl activity-service spring-boot:run

# Frontend: from Project/Frontend
npm ci
npm run dev        # http://localhost:5173 (pinned: Keycloak needs the exact origin)
npm test           # Vitest
npm run lint
npm run build      # tsc -b, then vite build
```

Shared development services (PostgreSQL/PostGIS and Keycloak) start from `Project/` with `docker compose up -d`.

## Project Layout

```text
.
├── Project/
│   ├── Backend/
│   │   ├── user-service            # profile from Keycloak claims; owned gear
│   │   ├── trail-service           # trail search, PostGIS nearby, Daily Trail Activity
│   │   ├── recommendation-service  # planner, scoring, weather, packing
│   │   ├── memory-service          # memories and photos
│   │   ├── plan-service            # saved Plans
│   │   ├── activity-service        # Group Events: Redis Lua admission, Streams, recovery, read + admin APIs
│   │   └── api-gateway             # empty shell (the edge routes instead)
│   ├── Frontend/                   # React app, Vitest tests, real-backend e2e harness
│   ├── k8s/  helm/                 # Kubernetes and Helm manifests (validated, not deployed)
│   └── docker/                     # development PostgreSQL and Keycloak theme
├── deploy/
│   ├── local-demo/                 # whole product in Docker: compose, nginx edge, realm import, seed
│   └── perf-lab/                   # Prometheus, Grafana dashboards, exporters, k6 overlay
├── perf-lab/                       # lab orchestrator, verifier, HTML lab, recorded runs
├── scripts/                        # demo-up/down/verify/restore, perf-lab-up/down, perf-smoke/suite
├── docs/                           # product requirements, architecture, feature specs, runbooks, images
└── .github/workflows/ci.yml        # CI definition (not yet run on GitHub)
```

Key documents: [`docs/PRODUCT_REQUIREMENTS.md`](docs/PRODUCT_REQUIREMENTS.md) · [`docs/FRONTEND_CONTEXT.md`](docs/FRONTEND_CONTEXT.md) · [`docs/architecture.md`](docs/architecture.md) · [`docs/demo-runbook.md`](docs/demo-runbook.md) · [`docs/deployment.md`](docs/deployment.md) · [`docs/engineering-decisions.md`](docs/engineering-decisions.md).

## Known Limitations

- **Single laptop measurements.** All performance figures come from one Apple M4 running everything. They are not production capacity claims.
- **At-least-once, not exactly-once.** Messages can be redelivered; the business effect is idempotent. The consumer commits about ten registrations per second per instance, so a burst becomes stream lag, not lost work.
- **A rare stuck-`QUEUED` case.** If the Redis release fails after a committed cancel, the user can stay `QUEUED` until an operator repairs it. It is documented with its repair steps in [`docs/features/015-registration-reliability.md`](docs/features/015-registration-reliability.md).
- **Cancelling a still-queued request is a no-op.** The registration must be confirmed first.
- **Eventually consistent counts.** `registeredCount` lags by about a second and is never presented as live seats left.
- **Demo data.** Homepage events are demonstration records created through the admin API. Location, difficulty and photographs are shown from a front-end presentation map, because events have no such fields. Photo credits: [`docs/features/homepage-events-image-attribution.md`](docs/features/homepage-events-image-attribution.md).
- **PostgreSQL under emulation on Apple Silicon.** The official PostGIS image is amd64 only, so it runs emulated and can restart when Docker is short of memory. This showed up as gaps in the Grafana series and as runs that ended `INCONCLUSIVE`; those runs are not part of the recorded set.
- **Not verified:** Kubernetes deployment, a GitHub Actions run, anything in a cloud account, Safari and Firefox, real phones and screen readers.
- **Prototype data.** Trails are sample data, disclosed as such in the UI. Activity figures are simulated planning counts, never live presence.

---

## 5. Work Date / Hours Log

**Student Name:** Jiayu Lou

The work log will be updated regularly throughout the project. Each entry will record the actual work completed on that day, together with the time spent and the related project output.

| Date | Number of Hours | Description of Work Done |
|---|---:|---|
| Sep. 22, 2026 | 1 | Reviewed the original invoice project idea and adjusted the project scope. |
| Sep. 22, 2026 | 3 | Worked on the first proposal draft, including the project idea, research questions, architecture, technologies, and evaluation plan. |
| Sep. 23, 2026 | 2 | Discussed the project with the professor and decided to reconsider the original invoice project direction. |
| Sep. 25, 2026 | 3 | Defined the new outdoor trip companion project with Plan, Pack, Explore, and Memory features. Continued writing the proposal. |
| Sep. 26, 2026 | 2 | Set up the backend microservice project structure and local PostgreSQL/PostGIS database using Docker. |
| Sep. 26, 2026 | 2 | Started the User Service implementation, including database migration, user entity, repository, and user profile storage. |
| Sep. 26, 2026 | 1 | Researched Keycloak and set up basic authentication with React and Spring Security. |
| Sep. 26, 2026 | 0.5 | Set up Keycloak with a new realm, React client, PKCE login flow, and test user account. |
| Sep. 26, 2026 | 0.5 | Connected Keycloak authentication with the User Service using Spring Security and JWT validation. Tested protected APIs and automatic user profile creation. |
| Sep. 28, 2026 | 1.5 | Worked on the Gear feature and added APIs to create, view, update, and delete gear items. |
| Sep. 28, 2026 | 0.5 | Added soft delete and made sure users can only manage their own gear. |
| Sep. 28, 2026 | 1 | Improved error handling for invalid requests, authentication, and missing gear items. |
| Sep. 28, 2026 | 1.5 | Added tests for the Gear feature and used Testcontainers with PostgreSQL for integration testing. |
| Sep. 28, 2026 | 0.5 | Fixed some testing issues and checked that all User Service tests passed. |
| Oct. 07, 2026 | 5.5 | Implement trail entity, PostGIS-backed nearby search, filtering, GeoJSON trail details, JWT security, CORS configuration, and demo trail seed data. |
| Oct. 10, 2026 | 3.5 | Implemented a context-aware trail recommendation flow that ranks the top three nearby trails using user intent, weather, gear readiness, scenery preferences, and proximity.|
| Oct. 11, 2026 | 3 | Completed **FEATURE-001 – Public Landing**, building the cinematic landing page with three outdoor video scenes, poster fallbacks, responsive layout, and sequential media loading. |
| Oct. 12, 2026 | 4 | Completed **FEATURE-002 – Authentication**, integrating Keycloak login and registration with PKCE, protected routes, session restoration, logout, and a customized Keycloak login theme. |
| Oct. 13, 2026 | 7 | Completed **FEATURE-003 – Conversational Planner**, implementing the multi-turn AI trail planning flow, preference extraction, no-preference handling, duration modes, trail scoring, weather integration, and recommendation testing. |
| Oct. 14, 2026 | 4 | Completed **FEATURE-004 – Trail Selection & Trip Preparation**, adding Trail Detail, trail selection, preparation recommendations, recommended/owned/missing gear states, and Gear Readiness calculation. |
| Oct. 15, 2026 | 2 | Completed **FEATURE-005 – Pack Customization & 3D Avatar**, building the Gear Studio, connecting equipped gear to a real-time Three.js avatar, creating 3D gear assets, and supporting one equipped item per visual category. |
| Oct. 15, 2026 | 3 | Completed **FEATURE-006 – Public Discover & Trail Activity**, building the MapLibre trail discovery experience with viewport-based nearby search, clustering, trail selection, trail-name search, URL state, and curated/synthetic trail handling. |
| Oct. 16, 2026 | 3.5 | Completed **FEATURE-007 – Gear Inventory**, creating the authenticated My Gear page with add, edit, view, and soft-delete operations using the same persistent gear inventory as Gear Studio. |
| Oct. 16, 2026 | 3 | Completed **FEATURE-008 – Memory Foundation**, creating the Memory Service, PostgreSQL persistence, private/public visibility, owner isolation, photo upload validation, signed photo URLs, soft deletion, and backend integration tests. |
| Oct. 17, 2026 | 5 | Completed **FEATURE-009 – My Memories**, building the authenticated Memory list, create, detail, edit, delete, photo upload/reordering, visibility controls, signed-image refresh, and cross-user cache isolation. |
| Oct. 18, 2026 | 4 | Completed **FEATURE-010 – Community Memories**, adding public trail-level Memory previews and browsing in Discover, including public Memory lists, detail views, pagination, responsive panels, and private/public visibility enforcement. |
| Oct. 19, 2026 | 4.5 | Completed **FEATURE-011 – Plan Foundation & Finish Preparation**, creating the Plan Service and `plan_db`, adding authenticated Plan persistence, soft delete, duplicate protection, owner isolation, and the Finish Preparation workflow in Gear Studio. |
| Oct. 20, 2026 | 3.5 | Completed **FEATURE-012 – Ready-to-Go 3D Completion**, creating a versioned avatar asset with a four-second `ready_to_go` animation, integrating it after successful Plan saves, preserving equipped gear, and adding reduced-motion and animation-failure fallbacks. |
| Oct. 20, 2026 | 2 | Completed **FEATURE-013 – My Plans & Calendar**, building the authenticated `/plans` page with Upcoming/Past Plan lists, monthly calendar, Plan-to-calendar selection, trail details, Review Gear, Plan deletion, pagination handling, account isolation, and the Ready-to-Go → My Plans flow. |
| Oct. 21, 2026 | 4 | Study and learn how to compose a Docker setup for the microservice. |
| Oct. 23, 2026 | 4 | Midterm report |
| Oct. 26, 2026 | 4 | Prepare the aws deployment, learn how to delpoy the k8s |
| Nov. 21, 2026 | 3 | Started the group event part in the Activity Service. Made the event table and the API to create an event. |
| Nov. 22, 2026 | 3 | Added join and cancel for an event, and saved the registrations in PostgreSQL. One user can only join the same event one time. |
| Nov. 23, 2026 | 4 | Wrote tests for events and registrations with Testcontainers. Fixed some bugs in the seat count. |
| Nov. 24, 2026 | 4 | Added Redis for the seat count. Added the API to check my registration status. |
| Nov. 25, 2026 | 3 | Wrote a Redis Lua script, so checking the seat and joining happen in one step. This stops two users from taking the last seat. |
| Nov. 26, 2026 | 5 | Added a Redis Stream and a consumer that saves the registration to the database after the join request. Also fixed the logs showing private database information. |
| Nov. 27, 2026 | 3 | Tested the join flow with the consumer and fixed some small bugs. |
| Nov. 29, 2026 | 4 | Built the frontend for group events: event list, event detail page, My Events, and the join button that checks the status until the result is final. |
| Nov. 29, 2026 | 3 | Tested with the real backend and found some problems. A join did not check the event status and time, and a slow response could still join later. Fixed them, and added a FAILED status and a retry for registrations that get stuck. |
| Nov. 29, 2026 | 2 | Added the APIs to list events and show event details. Event create and cancel can only be done by the event admin role. |
| Nov. 29, 2026 | 1 | Merged the old branches into one branch and ran the tests for all services. |
| Nov. 29, 2026 | 2 | Wrote the architecture notes, the demo steps and a learning guide. |
| Nov. 29, 2026 | 1 | Added Redis and the Activity Service to the Docker demo, and added the Kubernetes files and a CI file. I have not run the CI on GitHub yet. |
| Nov. 30, 2026 | 4 | Made a load test tool with Prometheus, Grafana and k6, and a small web page to run the tests. Tested 200 users for 10 seats, repeated join, and recovery after a failure. All results are saved. |
| Nov. 30, 2026 | 2 | Added an Upcoming adventures section on the homepage. People can see events without login, and need to login only when they join. Added five demo events with photos. |
| Nov. 30, 2026 | 1 | Updated the README with the architecture diagram and the load test screenshots. |
