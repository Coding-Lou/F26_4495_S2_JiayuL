# System Architecture

Outdoor Trip Companion, with FEATURE-015 Group Events in detail. Branch `Dev_Capstone_Final`. This document describes what the repository contains; it is not a proposal, except where a section is explicitly labelled *recommendation* or *future*.

Related documents (not repeated here):

| Topic | Document |
|---|---|
| Wire contract of every Group Events endpoint, error codes, frontend state mapping | `docs/features/015-group-events-api-contract.md` |
| Registration reliability: stages, keys, consumer, recovery, metrics, invariants and tests | `docs/features/015-registration-reliability.md` |
| Read API, authorization, event cancel, index measurements | `docs/features/015-read-api-and-authorization.md` |
| Registration lifecycle, step by step | `docs/features/015-registration-technical-design.md` |
| Running the dev (host process) stack | `docs/features/015-group-events-integration-runbook.md` |
| Packaging, environment variables, Redis assumptions, edge rules, Keycloak role | `docs/deployment.md` |
| One-machine Docker stack | `deploy/local-demo/README.md` |
| Why the system is the way it is | `docs/engineering-decisions.md` |

Contents: 1 services and ports, 2 data ownership, 3 authentication and authorization, 4 edge routing, 5 activity-service PostgreSQL schema, 6 Redis data structures, 7 read path, 8 write path, 9 failure recovery, 10 deployment topology, 11 implemented / tested / limitation matrix, 12 future improvements.

---

## 1. Services and ports

```mermaid
flowchart LR
    subgraph Browser
        SPA["React SPA (Vite dev :5173, static image :8080)"]
    end
    subgraph Edge
        E["Edge: Vite proxy (dev), nginx :3000 (Local Demo), HTTPRoute (kind)"]
    end
    KC["Keycloak (realm outdoor-trip) dev :8180, demo :8181"]
    subgraph Services
        U["user-service :8081"]
        T["trail-service :8082"]
        R["recommendation-service :8083"]
        A["activity-service :8084"]
        M["memory-service :8085"]
        P["plan-service :8086"]
        G["api-gateway :8080 (empty shell, unused)"]
    end
    PG[("PostgreSQL / PostGIS")]
    RD[("Redis 7")]
    SPA -- "same origin /api/*" --> E
    SPA -. "OIDC code + PKCE" .-> KC
    E --> U & T & R & A & M & P
    A -- "trail existence check at event creation" --> T
    R -- "forwards user token" --> T
    R -- "forwards user token" --> U
    M -- "trail check at create" --> T
    P -- "trail check at create" --> T
    U & T & M & P & A --> PG
    A --> RD
    R -.-> OAI["OpenAI, Open-Meteo (external)"]
    U & T & R & A & M & P -. "JWKS (validate JWT)" .-> KC
```

| Service | Port | Responsibility | Source |
|---|---:|---|---|
| `user-service` | 8081 | Local profile from Keycloak claims; owned gear CRUD | `Project/Backend/user-service` |
| `trail-service` | 8082 | Trail search, PostGIS nearby, detail, Daily Trail Activity (public reads) | `Project/Backend/trail-service` |
| `recommendation-service` | 8083 | Planner, intent extraction (OpenAI), Open-Meteo, scoring, packing | `Project/Backend/recommendation-service` |
| `activity-service` | 8084 | **Group Events**: event read APIs, admin create/cancel, registration admission, Redis Stream consumer, registration state | `Project/Backend/activity-service` |
| `memory-service` | 8085 | Memories and photos | `Project/Backend/memory-service` |
| `plan-service` | 8086 | Plans | `Project/Backend/plan-service` |
| `api-gateway` | 8080 | Empty Spring shell: no routes, security or CORS. Not used by any path in this document | `Project/Backend/api-gateway` |
| Keycloak | 8180 (dev, `Project/docker-compose.yml`), 8181 (Local Demo) | Identity provider, realm `outdoor-trip` | `Project/docker-compose.yml`, `deploy/local-demo/keycloak/realm-outdoor-trip.json` |
| PostgreSQL / PostGIS 17 | 5432 (dev) | One server, one database per service | `Project/docker-compose.yml` |
| Redis 7 | 6379 | Group Events admission and stream only | `deploy/local-demo/docker-compose.demo.yml` (`redis`), `Project/k8s/redis.yaml`. **Not** in `Project/docker-compose.yml`: the dev host-process stack runs its own Redis container (`015-group-events-integration-runbook.md`) |

`activity-service` is the only service with an asynchronous pipeline. Its packages (`com.jay.outdoor.activity`): `controller` (`GroupEventController`, `GroupEventExceptionHandler`), `service` (`EventRegistrationService`, `RegistrationFulfillmentService`, `GroupEventService`, `GroupEventQueryService`, `GroupEventAdminService`, `ReadQueries`), `redis` (`GroupEventSeatStore`, `GroupEventRegistrationConsumer`, `GroupEventRegistrationPoller`, `RegistrationConsumerProperties`, `AdmissionResult`), `repository` (`GroupEventRepository`, `EventRegistrationRepository`), `entity`, `dto`, `security` (`KeycloakRealmRolesConverter`, `RestAccessDeniedHandler`), `config` (`SecurityConfig`, `ClockConfig`, `TrailClientConfig`), `client` (`TrailCatalogClient`).

---

## 2. Data ownership

```mermaid
flowchart TB
    subgraph PGS["PostgreSQL server (one per environment)"]
        udb[("user_db")]
        tdb[("trail_db, PostGIS")]
        mdb[("memory_db")]
        pdb[("plan_db")]
        adb[("activity_db")]
        kdb[("keycloak_db")]
    end
    user-service --- udb
    trail-service --- tdb
    memory-service --- mdb
    plan-service --- pdb
    activity-service --- adb
    Keycloak --- kdb
    activity-service --- Redis[("Redis: seats, admitted, meta, stream, DLQ")]
    recommendation-service -.- none["no database"]
```

Rules that hold in the repository:

- **One database per service, no cross-database foreign keys.** `activity_db` references trails only by a `trail_id` UUID column; existence is checked over HTTP (`TrailCatalogClient.trailExists`, called by `GroupEventService.create`), never by a join.
- **Flyway owns every schema** (`spring.flyway.enabled: true`, `spring.jpa.hibernate.ddl-auto: validate` in `activity-service/src/main/resources/application.yaml`); a database must exist, but its tables are created by migrations. `Project/docker/postgres/init-databases.sql` and `deploy/local-demo/db/init/01-create-databases.sql` create the empty databases.
- **PostgreSQL is authoritative for events and registrations.** Redis holds the *admission* state: a place in a queue and a seat counter. A registration that was admitted but not yet written exists only in Redis (see section 9 and `docs/deployment.md` section 5 on persistence).
- **Only the token's `sub` identifies a person.** `event_registrations.participant_subject` and `group_events.organizer_subject` store it; no response DTO carries either (`GroupEventSummary`, `GroupEventDetail`, `MyEventRegistration` have no subject field; test: `GroupEventReadApiTests.itemsCarryTheContractFieldsAndNoParticipantOrOrganizerData`).

---

## 3. Authentication and authorization

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (React SPA)
    participant K as Keycloak (realm outdoor-trip)
    participant E as Edge
    participant S as activity-service
    B->>K: Authorization request (response_type=code, code_challenge S256, nonce)
    K-->>B: login / registration page (credentials only on Keycloak)
    B->>K: credentials
    K-->>B: redirect /auth/callback?code=...
    B->>K: token request (code + code_verifier)
    K-->>B: access token (JWT, about 300 s), ID token
    Note over B: tokens live in keycloak-js adapter memory only
    B->>E: GET/POST /api/group-events/... + Authorization: Bearer token
    E->>S: same request (the edge does not authenticate)
    S->>K: JWKS (cached by the resource server)
    S->>S: verify signature, issuer, expiry
    S->>S: KeycloakRealmRolesConverter: realm_access.roles to ROLE_*
    S->>S: SecurityConfig: URL rule, then the controller reads jwt.getSubject()
    S-->>B: response (401 / 403 / 2xx)
```

**Client side** (`Project/Frontend/src/features/auth/`, spec `docs/features/002-authentication.md`): public client `outdoor-web`, Authorization Code with PKCE S256, standard flow only (the realm file has `directAccessGrantsEnabled: false` for it). `authSession.ts` is the only importer of `keycloak-js`. Tokens stay in adapter memory; `getAccessToken()` renews before expiry. `authenticatedApiRequest()` (`Project/Frontend/src/services/apiClient.ts`) fetches a token right before each request and attaches it only to paths matching `^/api/`. Group Events requests use it through `src/features/events/api/eventRequest.ts` (`eventRequest`).

**Server side** (`activity-service/src/main/java/com/jay/outdoor/activity/config/SecurityConfig.java`):

| Rule | Where |
|---|---|
| Stateless, CSRF disabled, bearer-token resource server | `SecurityConfig.securityFilterChain` |
| Public: `/actuator/health`, `/actuator/health/**`, `/actuator/prometheus` | same |
| `POST /api/group-events` (create) and `POST /api/group-events/*/cancel` (cancel event) need authority `ROLE_<adminRole>`, role from `activity.security.admin-role` (env `ACTIVITY_ADMIN_ROLE`, default `event-admin`) | same, `hasRole(adminRole)` |
| Everything else: any authenticated user | `anyRequest().authenticated()` |
| `realm_access.roles` to `ROLE_*` authorities; malformed or absent claims give no role and no error; only realm roles count | `KeycloakRealmRolesConverter.jwtAuthenticationConverter`, `realmRoles` |
| 401 for no or invalid token (resource server default); 403 with `ProblemDetail` `code: FORBIDDEN` and a generic text for a valid token without the role | `RestAccessDeniedHandler` |

**Subject-based isolation.** Controllers read the identity only from `@AuthenticationPrincipal Jwt` (`GroupEventController.validate(jwt)` returns `jwt.getSubject()`); a blank subject is `401`. No endpoint accepts a subject, owner or user id. Registration state, "my registrations" and cancel are all keyed by that subject. Tests: `GroupEventReadApiTests.aUserNeverSeesAnotherUsersRegistrations` and `theCallerCannotChooseWhoseRegistrationsAreRead`, `GroupEventAdminControllerTests` (authorization matrix), `KeycloakRealmRolesConverterTests`, `SecurityConfigTests`.

**Role assignment is external.** The realm role `event-admin` must exist in Keycloak and be assigned to admins. The Local Demo realm defines it and a `demo-admin` user (`deploy/local-demo/keycloak/realm-outdoor-trip.json`); a production realm export does not exist in the repository (`docs/deployment.md` section 7). The product UI has no event creation form; the frontend never sends `POST /api/group-events` (test: `registration.test.ts` "never calls the create endpoint", `apiEventReads.test.ts` "never sends anything but GET, and never the create endpoint").

---

## 4. Edge routing

The browser and every API share **one origin**, so no service enables CORS for Group Events. Three implementations of the same rule set exist:

| Environment | Implementation | File |
|---|---|---|
| Development | Vite dev server proxy on `http://localhost:5173` | `Project/Frontend/vite.config.ts` (`server.proxy`) |
| Local Demo (Docker only) | nginx container `edge`, published on `DEMO_WEB_PORT` (default 3000) | `deploy/local-demo/edge/nginx.conf` |
| Kubernetes (local kind path) | Gateway API `Gateway` `outdoor-gateway` plus an `HTTPRoute` for activity-service **only** | `Project/k8s/gateway.yaml`, `Project/k8s/activity-route.yaml` (prefixes `/activity` and `/api/group-events`), chart template `Project/helm/activity-service/templates/httproute.yaml` |

Path prefix to service (identical in the Vite proxy and in `nginx.conf`; `docs/deployment.md` section 6 states it as the deployment rule):

| Path prefix | Service | Port |
|---|---|---:|
| `/api/planner` | recommendation-service | 8083 |
| `/api/recommendations/pack` | recommendation-service | 8083 |
| `/api/trails` | trail-service | 8082 |
| `/api/users/me/gear` | user-service | 8081 |
| `/api/memories` | memory-service | 8085 |
| `/api/plans` | plan-service | 8086 |
| `/api/group-events` | activity-service | 8084 |
| other `/api/` | none; nginx answers `404` (`location /api/ { return 404; }`) | |
| `/` | frontend static files (container port 8080) | 8080 |

Notes:

- The edge does not authenticate and never routes `/actuator/**`.
- nginx uses Docker's resolver and a variable upstream (`set $upstream ...; proxy_pass http://$upstream;`) so the edge starts before the services and answers 502 for one that is down.
- The kind path routes only activity-service: the other services have no Kubernetes manifests in the repository (`docs/deployment.md` section 1).
- The only CORS setting in the repository is trail-service's development origin `http://localhost:5173`, irrelevant behind the edge.

---

## 5. PostgreSQL schema of activity-service

Migrations (`activity-service/src/main/resources/db/migration/`):

| Migration | Adds |
|---|---|
| `V1__create_group_events.sql` | `group_events`, its constraints and two indexes |
| `V2__event_registrations.sql` | `seats_taken`, `registration_opens_at`, `registration_closes_at` (existing rows backfilled from `created_at` and `starts_at`), the window and seats constraints, table `event_registrations`, the partial unique index and the participant index |
| `V3__registration_failure_reason.sql` | `event_registrations.failure_reason` and its check constraint; the index for the latest-row lookup |

```mermaid
erDiagram
    group_events ||--o{ event_registrations : "event_id (FK fk_event_registrations_event)"
    group_events {
        uuid id PK
        varchar organizer_subject
        uuid trail_id "no FK: other database"
        varchar title "160"
        text description
        int capacity "CHECK capacity gt 0"
        timestamptz starts_at
        timestamptz ends_at "CHECK ends_at gt starts_at"
        varchar status "OPEN, CANCELLED, COMPLETED"
        int seats_taken "CHECK 0 le seats_taken le capacity"
        timestamptz registration_opens_at
        timestamptz registration_closes_at "CHECK opens lt closes le starts_at"
        timestamptz created_at
        timestamptz updated_at
    }
    event_registrations {
        uuid id PK
        varchar participant_subject
        uuid event_id FK
        varchar status "CONFIRMED CANCELLED WAITLISTED PENDING FAILED REVIEW"
        varchar failure_reason "only when FAILED"
        timestamptz created_at
        timestamptz updated_at
    }
```

Constraints that carry correctness (all from the migrations):

| Constraint | Purpose |
|---|---|
| `chk_group_events_seats_taken CHECK (seats_taken >= 0 AND seats_taken <= capacity)` | The database itself refuses an oversold event, whatever any application code does |
| `chk_group_events_registration_window` | `registration_opens_at < registration_closes_at <= starts_at` |
| `chk_group_events_status`, `chk_event_registrations` | Closed value sets |
| `chk_event_registrations_failure_reason CHECK (failure_reason IS NULL OR status = 'FAILED')` | A reason exists only on a `FAILED` row (test: `EventRegistrationRepositoryTests.failureReasonIsRejectedOnAnyStatusButFailed`) |
| `idx_event_registrations` **partial unique** on `(event_id, participant_subject) WHERE status IN ('CONFIRMED','PENDING','WAITLISTED','REVIEW')` | At most one *active* registration per person and event, while `CANCELLED` / `FAILED` history rows are unlimited (tests: `uniqueEventRegistrationTest`, `finderIgnoresCancelledRegistrations`) |
| `fk_event_registrations_event` | A registration cannot reference a missing event (why `EVENT_NOT_FOUND` failures write no row: `RegistrationFulfillmentService.recordFailure`) |

Indexes:

| Index | Serves |
|---|---|
| `idx_group_events_trail_start (trail_id, starts_at, id) WHERE status = 'OPEN'` (V1) | created in V1; no current query depends on it (rationale not recorded) |
| `idx_group_events_organizer_start (organizer_subject, starts_at DESC, id)` (V1) | created in V1; no current query depends on it (rationale not recorded) |
| `idx_event_registrations` (V2, partial unique) | the uniqueness rule and the active-registration lookup `findByEventIdAndParticipantSubjectAndStatusIn` |
| `idx_event_registrations_participant_created_at (participant_subject, created_at DESC)` (V2) | "my registrations" (measured plan in `015-read-api-and-authorization.md` section 2) |
| `idx_event_registrations_event_participant_created_at (event_id, participant_subject, created_at DESC)` (V3) | latest-row lookup for the `FAILED` status (`findFirstByEventIdAndParticipantSubjectOrderByCreatedAtDescUpdatedAtDescIdDesc`) |

No V4 migration exists: the event list was measured without an index (`015-read-api-and-authorization.md`, "Indexes: no V4 migration").

**`seats_taken` is written only by two native `UPDATE`s** in `GroupEventRepository` (`tryReserveSeat`, `tryReleaseSeat`). The JPA mapping `GroupEvent.seatsTaken` is `insertable = false, updatable = false`, so saving an entity can never overwrite it (test: `GroupEventServiceTests.savingStaleEventShouldNotOverwriteSeatsTaken`).

---

## 6. Redis data structures

All keys are produced by `GroupEventSeatStore` (`seatKey`, `admittedKey`, `metaKey`, `STREAM_KEY`, `DEAD_LETTER_KEY`).

```mermaid
flowchart LR
    subgraph perEvent["Per event (id = event UUID)"]
        S["groupevent:id:seats (string, remaining seats)"]
        AD["groupevent:id:admitted (set of subjects)"]
        ME["groupevent:id:meta (hash: status, opensAt, closesAt epoch ms)"]
    end
    subgraph global["Global"]
        ST["groupevent:registrations (stream; consumer group group-event-registration)"]
        DLQ["groupevent:registrations:dlq (stream, MAXLEN about 10000)"]
    end
    LA["admit-group-event.lua"] -->|"reads/writes"| S & AD & ME & ST
    LR["release-group-event.lua"] --> S & AD
    LRA["release-and-ack-group-event.lua"] --> S & AD & ST
    LM["load-group-event-meta.lua"] --> ME
    C["GroupEventRegistrationConsumer"] -->|"XADD (dead letter)"| DLQ
    C -->|"XREADGROUP, XPENDING, XCLAIM, XACK"| ST
```

| Key | Type | Written by | Content |
|---|---|---|---|
| `groupevent:{id}:seats` | string | `GroupEventService.create` (`setRemainingSeats`), `DECR` in admit, `INCR` in both release scripts | remaining seats; never rebuilt blindly |
| `groupevent:{id}:admitted` | set | `SADD` in admit, `SREM` in both release scripts | subjects admitted and not yet released |
| `groupevent:{id}:meta` | hash | `GroupEventSeatStore.setEventMeta` (create, `GroupEventService.syncAdmissionMeta`), `load-group-event-meta.lua` (only if absent) | `status`, `opensAt`, `closesAt` as epoch milliseconds |
| `groupevent:registrations` | stream | `XADD` inside `admit-group-event.lua` | fields `eventId`, `participantSubject` |
| group `group-event-registration` | consumer group on that stream | `GroupEventRegistrationConsumer.ensureGroup` (`XGROUP CREATE ... 0`, `BUSYGROUP` tolerated; recreated after `NOGROUP`) | Pending Entries List per consumer; consumer name `activity-<uuid>` per process |
| `groupevent:registrations:dlq` | stream | `GroupEventRegistrationConsumer.addToDeadLetterStream` | `streamEntryId`, `eventId`, `subjectFingerprint`, `attempts`, `lastErrorClass`, `reason`, `deadLetteredAt`; `XAddOptions.maxlen(deadLetterMaxLength)` |

Lua scripts (`activity-service/src/main/resources/redis/`):

| Script | Called from | Result codes | Atomic effect |
|---|---|---|---|
| `admit-group-event.lua` | `GroupEventSeatStore.admit` | 0 ADMITTED, 1 FULL, 2 DUPLICATE, 3 NOT_READY, 4 META_MISSING, 5 NOT_OPEN, 6 CLOSED, 7 CANCELLED (`AdmissionResult`) | Order: duplicate, meta, status and window, counter, full; admit does `DECR` + `SADD` + `XADD` as one unit; every rejection returns before any write |
| `load-group-event-meta.lua` | `loadEventMetaIfAbsent` | 1 written, 0 present | `HSET` only if the key does not exist |
| `release-group-event.lua` | `GroupEventSeatStore.release` (cancel of a `CONFIRMED` registration) | 1 released, 0 not admitted, 2 counter missing | `SREM` first, `INCR` only if something was removed |
| `release-and-ack-group-event.lua` | `releaseAndAcknowledge` (permanent failure, retries exhausted) | 0 already acknowledged, 1 released, 2 not admitted, 3 counter missing | `XACK` first; only if it acknowledged something, `SREM` then `INCR` |

Redis runs scripts single-threaded, so each script is atomic with respect to every other command. The admission time is passed in (`ARGV[3]`, the application `Clock`); see `docs/engineering-decisions.md` D1.

---

## 7. Read path

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as GroupEventController
    participant Q as GroupEventQueryService (readOnly tx)
    participant DB as PostgreSQL
    B->>C: GET /api/group-events?page&size&scope&status (Bearer)
    C->>C: ReadQueries.eventList parses text params, invalid gives 400 VALIDATION_ERROR
    C->>Q: list(EventList)
    Q->>DB: JPQL page query (order fixed in query text) + at most one count query
    DB-->>Q: Page of GroupEvent
    Q-->>C: PageResponse of GroupEventSummary (DTO)
    C-->>B: 200 { items, page, size, totalItems, totalPages }
```

- Three endpoints read: `GET /api/group-events`, `GET /api/group-events/{eventId}`, `GET /api/group-events/registrations/me` (`GroupEventController.list`, `get`, `myRegistrations`; the literal path is not shadowed by `/{eventId}`, test `GroupEventReadApiTests.theLiteralPathIsNotShadowedByTheEventIdRoutes`).
- **Database only**: `GroupEventQueryService` is `@Transactional(readOnly = true)` and never touches Redis; no cache; entities are mapped to DTOs. `registeredCount` is the persisted `seats_taken` (it lags a just-admitted request by the consumer delay, about 1 s).
- **Offset paging, fixed order** in the query text (`GroupEventRepository.findUpcoming`, `findPast`, `findEvery`; `EventRegistrationRepository.findMineUpcoming`, `findMinePast`, `findMineEvery`). "My registrations" is one JPQL constructor-expression join, so the statement count is constant per page (`GroupEventReadApiTests.myRegistrationsUseAConstantNumberOfStatementsWhateverThePageHolds`, `theEventListUsesAConstantNumberOfStatements`).
- **Registration state is a different read**: `GET /api/group-events/{eventId}/registrations/me` is `EventRegistrationService.getMyRegistrationStatus`: active row in PostgreSQL, else `isAdmitted` in Redis (`QUEUED`), else latest row `FAILED` (with `reason`), else `NOT_REGISTERED`. A caller who already has a database row is answered without Redis (test: `GroupEventRedisUnavailableControllerTests.statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable`).
- **Frontend**: `Project/Frontend/src/features/events/adapters/apiEventReads.ts` (`apiEventReads`, selected by `selectEventReads()` in `adapters/eventReads.ts`; fixtures only when `import.meta.env.DEV` and `VITE_GROUP_EVENTS_FIXTURES === "true"`). "My events" merges the persisted list with session ids (`model/myEvents.ts`), because a `QUEUED` admission has no row yet.

---

## 8. Write path (registration)

Overview; the full sequence with failure windows is in `docs/features/015-registration-technical-design.md`.

```mermaid
flowchart LR
    J["POST join"] --> ADM["EventRegistrationService.join: admit()"]
    ADM -->|"Lua: DECR, SADD, XADD"| ST[("Redis stream + admitted set")]
    ADM -->|"202 QUEUED"| B["Browser polls GET registrations/me"]
    ST --> CON["GroupEventRegistrationConsumer.pollOnce (every 1 s)"]
    CON --> FUL["RegistrationFulfillmentService.fulfill"]
    FUL -->|"one transaction: INSERT PENDING, UPDATE seats_taken, CONFIRMED"| PG[("PostgreSQL")]
    CON -->|"after commit: XACK"| ST
    FUL -->|"permanent refusal"| FAIL["recordFailure (FAILED row) then release-and-ack Lua"]
    B --> STAT["getMyRegistrationStatus"] --> PG
    STAT --> ST
```

Cancel of a registration (`DELETE .../registrations`, `EventRegistrationService.cancel`): one transaction (`tryCancelRegistration` then `tryReleaseSeat`), and only after the commit the Redis release (`release-group-event.lua`). Cancel of a `QUEUED` admission is **not** implemented: `DELETE` answers 204 and changes nothing.

Admin: `POST /api/group-events` (`GroupEventService.create`: validate, trail check over HTTP, `save`, then Redis meta and counter, each in its own try/catch so a Redis failure never hides the saved event) and `POST /api/group-events/{id}/cancel` (`GroupEventAdminService.cancel`: conditional `UPDATE ... WHERE status='OPEN'` in a transaction, then `syncAdmissionMeta` after the commit).

---

## 9. Failure recovery overview

Detail, with the tests, is in `015-registration-reliability.md` sections 4 to 7 and `015-registration-technical-design.md` section 4.

```mermaid
flowchart TB
    subgraph W["Failure window"]
        W1["Redis answers after client timeout (ambiguous join)"]
        W2["Consumer crash after XREADGROUP, before commit"]
        W3["Commit succeeded, XACK did not happen"]
        W4["Database unavailable during fulfillment"]
        W5["Business refusal at fulfillment (cancelled, closed, full)"]
        W6["Redis release after committed cancel fails"]
        W7["Redis data lost (counter or meta missing)"]
    end
    subgraph R["Recovery"]
        R1["503 outcome UNKNOWN, status endpoint tells the truth, join is idempotent (DUPLICATE)"]
        R2["recoverPending: XPENDING + XCLAIM after min-idle"]
        R3["Redelivery: fulfill returns ALREADY_ACTIVE, ack only, never release"]
        R4["Retry with backoff, then FAILED PROCESSING_FAILED + DLQ + compensation"]
        R5["FAILED row with reason, then release-and-ack Lua"]
        R6["Documented limitation: one seat short until repaired (metric groupevent.redis.release.failed)"]
        R7["Meta lazily reloaded from PostgreSQL; counter NOT rebuilt: 503 SEAT_COUNTER_NOT_READY (no operator procedure yet)"]
    end
    W1 --> R1
    W2 --> R2
    W3 --> R3
    W4 --> R4
    W5 --> R5
    W6 --> R6
    W7 --> R7
```

The system guarantees **effectively-once business effects** (at most one active registration per person and event, never more confirmed than capacity), built on **at-least-once** stream delivery plus idempotent processing. It does not claim exactly-once delivery.

---

## 10. Deployment topology

Exactly what exists, versus what is only a recommendation (consistent with `docs/deployment.md`; no cloud resource was created for this document).

### 10.1 Exists in the repository

```mermaid
flowchart TB
    subgraph LD["Local Demo: deploy/local-demo/docker-compose.demo.yml (one machine, Docker only)"]
        edge["edge (nginx) :3000"]
        fe["frontend (static)"]
        svcs["user, trail, recommendation, memory, plan, activity services"]
        mock["external-mocks (OpenAI stand-in)"]
        pg[("postgres PostGIS")]
        rd[("redis, appendonly, volume redis-data")]
        kc["keycloak :8181 (realm import)"]
        seed["demo-seed (profile seed)"]
        edge --> fe & svcs
        svcs --> pg
        svcs --> rd
        svcs --> mock
    end
    subgraph DEV["Dev host-process stack"]
        vite["Vite :5173 proxy"]
        mvn["mvn spring-boot:run per service"]
        dpg[("outdoor-postgres container")]
        dkc["outdoor-keycloak :8180"]
        drd[("a Redis container run by the developer")]
    end
    subgraph K8S["Kubernetes, local kind path: Project/k8s, Project/helm"]
        gw["Gateway outdoor-gateway (cloud-provider-kind)"]
        act["activity-service Deployment + Service + HPA + HTTPRoute"]
        rdk["redis StatefulSet, 1 replica, appendonly"]
        pgs["postgres Service + init ConfigMap only (no workload)"]
        mon["kube-prometheus-stack values, ServiceMonitor"]
        gw --> act --> rdk
    end
```

| Artifact | Path |
|---|---|
| Service images | `Project/Backend/<service>/Dockerfile`, `Project/Frontend/Dockerfile` |
| Local Demo start/stop | `scripts/demo-up.sh`, `scripts/demo-down.sh` |
| Kubernetes manifests (activity only, plus Redis, Gateway, config) | `Project/k8s/` |
| Helm charts (generated skeletons) | `Project/helm/activity-service/`, `Project/helm/user-service/` |
| Prometheus / Grafana (host) | `Project/observability/` |
| CI (test and build only, no deploy) | `.github/workflows/ci.yml` |

There is no AWS infrastructure in the repository (no Terraform, CDK, CloudFormation, ECS, EKS, RDS, ElastiCache). `api-gateway` is an unused shell.

### 10.2 Recommendation (not built, not designed in detail)

Per `docs/deployment.md` section 2: one HTTPS origin in front (ALB, Ingress or CloudFront) with the path table of section 4; services on ECS Fargate or EKS; RDS PostgreSQL with PostGIS; **a Redis with durability** (check ElastiCache versus MemoryDB at provisioning time; single shard, because `admit-group-event.lua` touches per-event keys and the global stream key in one call, which Redis Cluster refuses across slots); S3 for Memory photos; Keycloak as its own service. Several activity-service replicas are safe by design (consumer group), with NTP-synchronised clocks.

---

## 11. Implemented, tested, documented limitation

| Capability | Implemented | Automated tests | Limitation or caveat |
|---|---|---|---|
| Atomic admission, capacity never exceeded | Yes (`admit-group-event.lua`, `tryReserveSeat`) | Yes (real Redis and PostgreSQL via Testcontainers: `GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats`, `GroupEventRegistrationConcurrencyTests`, `EventRegistrationServiceTests.concurrentUsersCannotExceedEventCapacity`) | Real-stack E2E results: see the final verification report |
| Eligibility at the edge of the pipeline (status, window) | Yes | Yes (`GroupEventAdmissionEligibilityTests`) | Replica clock skew shifts the admission window check; PostgreSQL decides at fulfillment |
| Pending recovery, retries, DLQ | Yes (`recoverPending`, `handleInfrastructureFailure`) | Yes (`GroupEventRegistrationRecoveryTests`) | Retry delay is at least `min-idle` (30 s default); the DLQ has no consumer or replay tool |
| Idempotent compensation | Yes (`release-and-ack-group-event.lua`) | Yes | Release after a committed cancel of `CONFIRMED` can fail: one seat short until repaired |
| Read APIs, admin create/cancel, RBAC | Yes | Yes (`GroupEventReadApiTests`, `GroupEventAdminControllerTests`) | Offset paging; no search; no edit/delete |
| Cancel of a `QUEUED` admission | **No** (no-op) | Yes, as a documented no-op (`GroupEventRegistrationRecoveryTests.cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat`) | Frontend hides cancel while processing |
| Metrics | Yes (`groupevent.*`) | Yes (`metricsCountFulfillmentFailureCompensationAndLatency`) | A Grafana dashboard exists in `Project/observability/` (HTTP join metrics and `groupevent_redis_release_failed_total`); it has no panels for the other `groupevent.*` metrics, and no alert rules for them exist in the repository |
| Frontend registration state machine | Yes (`registrationMachine.ts`) | Yes (Vitest) | Not verified in real screen readers or Safari |
| Production routing, CORS-free single origin | Edge rules documented and implemented for dev, demo, kind (activity only) | No automated test of the edge files | No production edge exists |
| Redis durability | AOF in demo and kind manifests | Not tested (a Redis restart is not part of the automated suite) | Loss of Redis loses queued admissions and counters; no counter repair procedure |

---

## 12. Future improvements

None of these is implemented; they are the known next steps, in the order of value to correctness.

1. **Counter and admitted-set reconciliation** procedure or job (compare `seats_taken` and active registrations with Redis, repair a counter that is one short, rebuild a lost counter safely). Currently deliberately absent (`engineering-decisions.md` D8).
2. **Cancel of a `QUEUED` admission** (remove from the admitted set and acknowledge the stream entry atomically with a guard, similar to `release-and-ack-group-event.lua`).
3. **Dead-letter tooling**: a replay or inspect command and an alert on `groupevent.fulfillment.dead_lettered` and `groupevent.stream.pending`.
4. **Stream trimming** of acknowledged entries (`XTRIM` / `MINID`) and removal of idle consumer names.
5. **Redis authentication and TLS properties** in `application.yaml` (not defined today) and a production persistence choice.
6. **Cursor (keyset) paging** and indexes `(starts_at, id)` and `(ends_at)` if the event table grows by orders of magnitude (measured, not needed today).
7. **Gateway or Ingress routes for every service**, production Keycloak realm export, secrets management, and a deployment pipeline (CI currently builds and tests only).
8. **Notify registered users** when an admin cancels an event (today their `CONFIRMED` rows are left unchanged by design) and an event edit/delete flow.
9. **Real-time updates** (Server-Sent Events or WebSocket) instead of bounded polling. The module already declares `spring-boot-starter-websocket` in `pom.xml`, but no WebSocket code uses it.
10. **Contract tests** between services (DTOs are duplicated across services).
