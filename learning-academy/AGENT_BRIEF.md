# Content agent brief — Backend Engineering Academy

You are writing content for a standalone, offline, bilingual (Chinese / English) learning website that teaches the
owner of this repository how to understand, explain, implement, test and defend the backend engineering in
**Outdoor Trip Companion**. The learner targets Intermediate Java Backend and Amazon SDE I (L4), with L5 stretch.
They have uneven Java/Spring/DB/concurrency knowledge and some features were built with AI help: **do not assume they
already understand anything just because it is in the repo.** Teach like a patient senior engineer: concrete business
scenario first, then mechanism, then real code, then tests, trade-offs and failure cases.

The app lives in `learning-academy/` (React + TypeScript + Vite). You write **content only**, in your own files.

## Read first (in this order)

1. `learning-academy/src/content/schema.ts` — the exact TypeScript types. Your files must type-check against it.
2. `learning-academy/src/content/bundles/m05-exemplar-lua-admission.ts` — **the quality bar**. Match its depth,
   tone, bilingual style, source-reference notes, failure scenarios, quiz quality and spoken answers.
3. `learning-academy/content-refs/core.json` — how source references are declared.
4. Repository docs relevant to your area (they are secondary evidence; **source code, tests and recorded results are
   primary**): `CLAUDE.md`, `docs/FRONTEND_CONTEXT.md` (§3, §8 Group Events, §11), `docs/architecture.md`,
   `docs/engineering-decisions.md`, `docs/CAPSTONE_LEARNING_GUIDE.md`, `docs/MULTI_LAYER_CACHE_DESIGN.md`,
   `docs/MULTI_LAYER_CACHE_CASE_STUDIES.md`, `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md`,
   `docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md`, `docs/EVENT_DRIVEN_RUNBOOK.md`, `docs/performance-lab/*.md`,
   `docs/features/015-*.md`.

Main code: `Project/Backend/activity-service` (registration, Redis Lua, Redis Streams, multi-layer read cache,
CDC consumer, domain outbox) and `Project/Backend/notification-service` (Kafka consumer, inbox). Infrastructure:
`Project/docker-compose.yml`, `deploy/` (local-demo, perf-lab incl. Kafka/Debezium overlays and Grafana dashboards),
`Project/k8s`, `Project/helm`. Lab: `perf-lab/` (server, scenarios, recorded runs in `perf-lab/recorded/*/result.json`).

## Hard rules

- **Never invent** class names, method names, paths, tests, endpoints, Redis commands, Kafka topic names, metrics,
  incidents, numbers or personal contributions. Open the file and check before you write a claim. If docs and code
  disagree, the code wins — and say so in the lesson ("the design doc says X; the current code does Y").
- Facts already verified by the lead (you may rely on them): the stream consumer uses `XREADGROUP`, `XACK`,
  `XPENDING` (via `opsForStream().pending`) and **`XCLAIM`** (not XAUTOCLAIM); there is **no Redisson** — the
  distributed rebuild lock uses `setIfAbsent` (SET NX PX) plus a Lua compare-and-delete (`rc-unlock.lua`);
  `tryReserveSeat` is a native conditional UPDATE used inside `RegistrationFulfillmentService#fulfill`;
  Kafka is a **single broker** (KRaft) in the lab — never claim broker HA or replication in this project.
- Every repository excerpt is referenced by id from **your own** `learning-academy/content-refs/<your-file>.json`.
  Ref ids are namespaced with your prefix (given in your assignment). Anchor format:
  `{ "id", "path" (repo-relative), "symbol" ("Class#method"), "title"?, "start" (exact substring of the first line),
  "end"? (exact substring of the last line), "mode"? ("block" default when only start: brace-matched Java/JS block;
  "until"; "lines" with "count"; "file" for whole small files), "occurrence"?, "after"?, "withDoc"? (include the
  Javadoc/annotations above) }`. Keep excerpts focused (< 120 lines ideally). Do not reference secrets, `.env*`
  files or credentials.
- After adding refs run `node scripts/build-index.mjs` (from `learning-academy/`). It prints PROBLEM lines for
  anchors that do not resolve; fix them. If you see a JSON parse error, another agent was writing at the same time:
  just run it again.
- Test ids are `SimpleClassName#methodName` exactly as in `src/generated/tests.json` (grep it). For duplicated
  class names the id is `module:Class#method`. Experiment ids are scenario ids (`S01`…`S08`, `C01`…`C12`,
  `E01`…`E18`) that exist in `perf-lab/recorded`.
- Validate **your own files** with `VALIDATE_ONLY=<your-file-substrings> npx vitest run src/content/validate.test.ts`
  (e.g. `VALIDATE_ONLY=m06,m07`). Cross-references to lessons/questions/exercises owned by other agents may be
  reported missing while they are still writing — that is expected **only** for ids listed in the canonical lesson
  plan and exercise list below. Everything else must be clean. Also run `npx tsc -b --pretty false 2>&1 | grep <your file>`
  to make sure your files type-check.
- Write **only** the files you own. Never edit other bundles, the schema, the app code, backend code or docs.
  Never run `git commit`, `git add`, `git stash` or anything that changes git state.
- Language: every `L` has **both** `en` and `zh`. Chinese explains clearly and keeps key English terms in the form
  `幂等性（Idempotency）`, and keeps code identifiers, class/method names, config keys and commands untranslated.
  English is natural North-American interview English. `SpokenAnswers` (`s30`, `s60`, `s120`) are **English only**,
  spoken style, easy to memorise. Non-content files (comments, README) are English.
- Mark generic (non-project) code with `generic: true`. Label hypothetical scenarios explicitly as hypothetical.
  Distinguish: implemented & verified / exists but unverified (config-only) / hypothetical / future improvement.
- Prefer fewer, complete lessons over many shallow ones. `depth: "core"` lessons must fill all 15 steps;
  `depth: "concept"` lessons must at least have businessProblem, solution, recall, quizIds and summary (add more when
  useful — especially real code).
- Questions: precise, unambiguous, independently verified answer keys; every option has a `why`. Mix formats
  (single, multi, truefalse, predict, findbug, complete, order, race, txboundary, recovery, decision, grafana,
  testdesign, open). Interview questions use format `open` with `rubric`, `modelAnswer` (English spoken answer +
  Chinese explanation), `commonMistakes`, `followUps`. Difficulty labels are instructional only.
- Ids: lessons `mXX-slug` (use the canonical ids below), questions `q.mXX.slug`, flashcards `fc.mXX.slug`,
  glossary `g.slug` (check `grep -r '"g\.' src/content/bundles` / `id: "g.` to avoid duplicates of other agents'
  terms — prefix module-specific terms if unsure, e.g. `g.m11-offset`), walkthroughs `wt.mXX.slug`.

## Canonical lesson plan (ids are fixed; titles may be refined)

- m00: `m00-product`, `m00-registration-problem`, `m00-architecture-tour`, `m00-repo-navigation`
- m01: `m01-classes-records-enums`, `m01-generics-collections`, `m01-equals-hashcode`, `m01-exceptions-optional`, `m01-streams-immutability`, `m01-di-oop-patterns`
- m02: `m02-threads-races`, `m02-jmm-visibility`, `m02-locks-atomics`, `m02-executors-futures`, `m02-coordination-primitives`, `m02-scheduler-contention`, `m02-jvm-memory-gc`, `m02-single-vs-multi-instance`
- m03: `m03-ioc-beans`, `m03-mvc-validation-errors`, `m03-security-keycloak-jwt`, `m03-trace-registration-request`, `m03-gateway-routing`
- m04: `m04-modeling-constraints-indexes`, `m04-acid-mvcc-isolation`, `m04-read-then-update`, `m04-locking-strategies`, `m04-transactions-in-spring`, `m04-flyway-migrations`, `m04-database-first-registration`
- m05: `m05-redis-data-types`, `m05-key-design-roundtrips`, `m05-lua-scripting-semantics`, `m05-lua-admission` (exists — exemplar), `m05-release-scripts`
- m06: `m06-sync-vs-async`, `m06-streams-consumer-groups`, `m06-consumer-loop`, `m06-pending-recovery`, `m06-dead-letters`, `m06-status-polling`
- m07: `m07-invariants-idempotency`, `m07-fulfillment-transaction`, `m07-compensation`, `m07-retry-classification`, `m07-unknown-outcomes`, `m07-cancellation-release`, `m07-failure-at-every-stage`
- m08: `m08-why-cache`, `m08-four-layer-read-path`, `m08-caffeine-l1`, `m08-redis-l2`, `m08-negative-caching-penetration`, `m08-breakdown-avalanche-ttl`, `m08-metadata-vs-inventory`
- m09: `m09-cache-stampede`, `m09-local-single-flight`, `m09-distributed-lock-lease`, `m09-bounded-wait-bulkhead`, `m09-singleflight-evidence`
- m10: `m10-stale-population`, `m10-version-fence`, `m10-invalidation-outbox`, `m10-pubsub-cross-instance`, `m10-anti-entropy-staleness`, `m10-fence-key-growth`
- m11: `m11-kafka-core-concepts`, `m11-partitions-keys-ordering`, `m11-consumer-groups-rebalance`, `m11-delivery-semantics`, `m11-retry-dlt-lag`, `m11-kafka-vs-redis-streams`
- m12: `m12-wal-lsn-logical-decoding`, `m12-slots-publications`, `m12-debezium-kafka-connect`, `m12-cdc-cache-invalidation`, `m12-wal-retention-incident`
- m13: `m13-dual-write`, `m13-domain-outbox`, `m13-outbox-event-router`, `m13-inbox-idempotent-consumer`, `m13-crash-windows`, `m13-dlt-replay-ordering`
- m14: `m14-unit-mockito`, `m14-spring-boot-tests`, `m14-testcontainers`, `m14-concurrency-tests`, `m14-fault-injection`, `m14-e2e-perf-regression`
- m15: `m15-metrics-logs-traces`, `m15-micrometer-prometheus-promql`, `m15-percentiles-throughput`, `m15-lag-metrics`, `m15-grafana-dashboards`, `m15-k6-benchmark-limits`
- m16: `m16-sli-slo-capacity`, `m16-timeouts-isolation-degradation`, `m16-cicd-docker-k8s`, `m16-rollouts-migrations`, `m16-incidents-postmortems-adr`
- m17: `m17-requirements-estimation`, `m17-event-booking-design`, `m17-failure-tradeoffs`, `m17-transfer-exercises`

Mark as `core` at least: m00-registration-problem, m02-scheduler-contention, m03-trace-registration-request,
m04-read-then-update, m04-locking-strategies, m04-transactions-in-spring, m04-database-first-registration, all of m05–m13
except purely introductory ones (m06-sync-vs-async, m08-why-cache, m11-kafka-core-concepts, m12-wal-lsn-logical-decoding
may be concept), m14-concurrency-tests, m14-testcontainers, m14-fault-injection, m17-event-booking-design.

## Canonical exercise ids (owned by the exercises agent; reference them from lessons)

`ex.seat-reservation-java` (m02-locks-atomics), `ex.pg-conditional-update` (m04-read-then-update),
`ex.composite-unique` (m04-modeling-constraints-indexes), `ex.lua-admission` (m05-lua-admission, exists),
`ex.stream-consumer` (m06-consumer-loop), `ex.idempotent-processing` (m07-invariants-idempotency),
`ex.retry-compensation` (m07-compensation), `ex.local-single-flight` (m09-local-single-flight),
`ex.lock-ownership` (m09-distributed-lock-lease), `ex.fenced-populate` (m10-version-fence),
`ex.transactional-outbox` (m13-domain-outbox), `ex.transactional-inbox` (m13-inbox-idempotent-consumer),
`ex.kafka-consumer` (m11-delivery-semantics), `ex.deterministic-concurrency-test` (m14-concurrency-tests),
`ex.consumer-crash-test` (m14-fault-injection).

## Canonical playground ids (owned by the simulation agents; reference them from lessons)

`a-db-concurrency` (exists), `b-redis-lua`, `c-stream-recovery`, `d-cache-stampede`, `e-lock-expiration`,
`f-version-fencing`, `g-cross-instance`, `h-kafka-partitions`, `i-dual-write-outbox`, `j-inbox`,
`k-debezium-outage`, `l-end-to-end`.

## Quantity targets per module agent

Per module: the lessons above; ~12 questions (≥ 3 per core lesson, including ≥ 1 open interview question per core
lesson; at least 4 different formats per module); ~8 flashcards; ~6 glossary terms; walkthroughs for the key tests
of core lessons (raw test ids are acceptable in `testWalkthroughIds`, but give at least one full `TestWalkthrough`
per core lesson where a meaningful test exists). Depth beats count.

## When you finish

Report back (concisely): files written, counts (lessons core/concept, questions, flashcards, glossary,
walkthroughs, refs), validation output for your scope, any doc-vs-code discrepancies you found, and anything you could
not verify (say so rather than guessing).
