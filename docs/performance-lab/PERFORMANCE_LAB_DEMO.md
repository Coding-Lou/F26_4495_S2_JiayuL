# Professor demonstration runbook (5 to 8 minutes)

All numbers below are from real runs recorded on 30 Nov 2026 on an Apple M4 (10 CPUs, Docker 7.7 GiB), see
`perf-lab/recorded/`. Say it first: **this is a laptop, not a production benchmark**, and **the system gives at-least-once
delivery with idempotent effects, not exactly-once delivery**.

## Before the session (10 minutes, not during)
```bash
export COMPOSE_PROJECT_NAME=outdoor-rc     # or your project name
scripts/demo-up.sh && scripts/perf-lab-up.sh
node perf-lab/server/index.js &            # http://127.0.0.1:8099
scripts/perf-smoke.sh                      # must print PASS before you start
```
Open three tabs: the lab (http://127.0.0.1:8099), Grafana (http://localhost:3001, dashboards folder "Performance Lab") and the
demo app (http://localhost:3000). Stop other heavy Docker containers first. After the talk: `scripts/perf-lab-down.sh`.

**Offline fallback:** if anything is unhealthy, use the lab's *Test History / Replay Recorded Run* (the amber RECORDED TEST
RUN banner is shown, never styled as live), or open an exported `perf-lab/recorded/<run>/report.html` in a browser with no
network. Say plainly that these are recorded.

## 1. Architecture (60 s)
Show **Architecture** in the lab. Redis Lua decides admission atomically (seat counter, admitted set, duplicate check,
eligibility). It appends an entry to a Redis Stream. A consumer group fulfils it asynchronously into PostgreSQL
(transaction, unique index). Failures are retried, recovered from the pending list, dead-lettered, or turned into FAILED
with idempotent compensation.

## 2. Overselling prevention (90 s): S02, 200 users, 10 seats
Run **Overselling Prevention** with the default. Point at: all 200 requests released together (observed 200 in flight, 4 ms
spread), HTTP 202 x10 and 409 FULL x190, **Oversold seats = 0**, the invariant table (confirmed 10 <= capacity 10, no
duplicates, Redis remaining 0, PostgreSQL seats_taken 10). Recorded run: 10 confirmed, 190 rejected, admission P95 184 ms.
For scale, replay the recorded 1000-user / 100-seat run: 100 confirmed, 897 rejected, 0 oversold; 3 edge 502s are shown as
infrastructure errors, and admission P95 rose to 2.2 s: the latency price of a 1000-request burst on one laptop.

## 3. Idempotency (60 s): S03, 100 concurrent joins from one user
**Duplicate Registration**: 105 requests, 1 confirmed, 104 duplicate requests answered 202/200 (idempotent), **0 duplicate
records**, exactly one net seat (seats_taken 1). Explain the difference between duplicate *requests* and duplicate *records*
(Lua duplicate check + unique index on active registrations).

## 4. Failure recovery (90 s): S05 cases A and B
Run **Consumer Recovery**, case B (stopped after read, before acknowledgement): 30 admissions accepted, then 30 **pending**
entries while the fault is active (status API says QUEUED, zero rows in PostgreSQL), then recovery: **30 reclaimed**
(XCLAIM after the 5 s min-idle used by the lab), all 30 confirmed, no duplicates, about 4.4 s to recover. Case A (consumer
paused before reading): lag 30, reclaimed 0 (the entries were never read), recovery about 4.1 s. State which case you ran.
The fault is a test-only switch (property-gated, key-protected, loopback, auto-resets), not a crash of the JVM.

## 5. Compensation (60 s): S06
10 users admitted while fulfilment is paused; the event is cancelled; on resume every registration becomes **FAILED with
reason CANCELLED**, the seat counter returns to 20/20, compensation counter +10, and repeating the cancel (DELETE) returns 204
with no inventory change (idempotent). Reuse of a released seat is S08: after one cancellation a waiting user is confirmed
and a repeated cancel changes nothing.

## 6. Operational visibility (90 s): Grafana
Use **View in Grafana** (time range of the run). Business Correctness (PostgreSQL oversold / duplicates / mismatch all 0);
Load & API (RPS, admission P50/P95/P99, 409 business rejections shown apart from 5xx); Redis Streams & Reliability (lag and
pending spike during S05, reclaimed total 60, fault-mode windows, compensation); Application & Infrastructure (JVM heap, GC,
threads, Hikari, PostgreSQL, Redis). Explain that application-wide counters include every run, and the lab's verifier is the
authority for per-run outcomes.

## 7. Conclusion (60 s)
Verified here: no overselling under 40 to 1000 simultaneous users, idempotent joins, recovery of accepted-but-unfinished work,
compensation without double release, correct business rejections. Not verified: production scale, multi-instance consumers,
real JVM/Redis/network crashes, long soak tests. Mention the real finding: fulfilment is bounded at about 10 registrations
per second per consumer instance (poll once per second, batch 10), so bursts appear as stream lag and fulfilment latency, not
as lost work.

## Speaking notes per experiment (one sentence each)
- S01: "A normal load: every request is admitted in about 10 ms (P95) and confirmed in about 1 s; the invariants hold."
- S02: "The hard case: 200 people want 10 seats at once; exactly 10 win and the database agrees."
- S03: "One person clicking 100 times consumes one seat."
- S04: "k6 pushes sustained load; correctness holds, and the consumer's 10-per-second ceiling shows up as backlog."
- S05: "We kill the consumer's progress, not the data: pending entries are reclaimed and finished exactly once in effect."
- S06: "A permanent failure gives the seat back, once."
- S07: "Closed, not-yet-open, cancelled and full events refuse politely and change nothing."
- S08: "A freed seat can be taken by the next person, and freeing it twice does nothing."


# Cache demonstration (3 to 5 minutes, English)

All numbers are from real runs recorded on 1 Dec 2026 (UTC) on an Apple M4 laptop (10 CPUs, Docker 7.7 GiB) with TWO activity-service replicas (Java 21.0.13, Spring Boot 4.1.1, Caffeine 3.2.4, Redis 7.4.12, PostgreSQL 17.5 under amd64 emulation), see `perf-lab/recorded/*-c0*/` and `*-c1*/`. Say first: **a laptop, not production; PostgreSQL stays the source of truth; admission never reads this cache.** Start with `scripts/perf-lab-up.sh --instances 2` and open the lab group *Cache Performance and Consistency* (Grafana dashboards `otc-cache-performance` and `otc-cache-reliability`). Offline fallback: Test History, Replay Recorded Run (the amber RECORDED banner), or the exported `report.html` of the runs named below.

## Part 1: the four-layer path (30 s)
Open **C04** and look at the *Four-layer read path* panel (boxes are an illustrative diagram; the numbers inside are measured counter differences). Request scope L0, Caffeine L1 per JVM, Redis L2 shared, PostgreSQL L3 authoritative. Cache-aside; every population into Redis is version-fenced.

## Part 2: cold versus warm (45 s): C01 and C02
- **C01 cold, 10 events** (`20261130-201648-c01-a7e8`): every read missed L0, L1 and L2 (10 each), PostgreSQL was loaded exactly once per event (10 metadata loads), and L1, L2, the Redis fence and PostgreSQL all hold revision 1. The database counted 30 `group_events` scans for the window (about 12 of them background), consistent with the 20 loads. First read 46 ms (JIT), then 2 to 7 ms.
- **C02 warm** (`20261130-201749-c02-3551`): 3000 reads, 50 readers: **0 metadata loads**, all 3000 served by L1, 10,819 requests/s, P50 3.7 ms, P95 10.9 ms, P99 20.1 ms (client side). With both replicas and 3 events (`20261130-201819-c02-2862`): 10,000 reads, 0 metadata loads, P95 25 ms.

## Part 3: stampede protection (90 s): C04
Run **C04** with 200 readers released at once at one cold key (`20261130-202240-c04-0406`). Four configurations on equivalent events:

| Configuration | PostgreSQL metadata loads (application) | Database table scans | P95 | P99 |
|---|---:|---:|---:|---:|
| A. Uncached | 200 | 414 | 126 ms | 1053 ms |
| B1. Caches, no coalescing | 25 | 33 | 73 ms | 73 ms |
| B2. Local single-flight | 1 | 9 | 30 ms | 31 ms |
| C. Full (local + Redis lock) | **1** | 16 | 28 ms | 28 ms |

The same experiment at 50, 100, 500 readers and 200 readers across two replicas (`...-d854`, `...-5c41`, `...-2317`, `...-3a1a`) gave **exactly one metadata load in the full configuration every time**; the uncached baseline at 500 readers produced 16 infrastructure errors (the origin bulkhead and connection pool saturating) while the full path had none. Say that the percentiles belong to a one-burst test on a noisy laptop, and say it plainly: in the final-build run (`20261130-220120-c04-0969`) the full configuration's P95 was 38.9 ms against 47.9 ms uncached and 22.0 ms for local-only, so the latency difference is small and not reliable; the repeatable result is the load: 200 readers cost 200 metadata loads uncached and 1 with single-flight.

## Part 4: version fencing (60 s): C06
Run **C06** (`20261130-202923-c06-2921`) and read the timeline: reader A loaded revision 1 and was paused before populating; writer B committed revision 2 (PostgreSQL says so); the Redis fence advanced to 2 (409 ms after the commit); A resumed and its population of revision 1 was **rejected** (`fence.rejected{stale_version}` = 1); L1 and L2 never held revision 1 (sampled every ~15 ms); A's retry and the next read returned revision 2 (CANCELLED). The pause is a lab-only gate; the rejection itself is the Lua script's atomic refusal.

## Part 5: failures and bounds (45 s)
- **C10** lock lease expiry (`...-203322-c10-4de2`): the stalled leader lost its lease; replica 2 rebuilt; the old owner's population was refused (`not_owner` +1), its release deleted nothing, total origin loads 2 (a bounded duplicate under failure, not exactly-once).
- **C11** missed invalidation (`...-203331-c11-fdc4`): replica 2 loses the pub/sub message. With the anti-entropy sweep it served stale data for 836 ms; without the sweep for 14,992 ms, bounded by the 15 s L1 TTL. Staleness is **bounded, not zero**.
- **C08** Redis client failure (`...-202927-c08-8bc0`): warm reads kept being served by L1 (300 reads, 0 loads); a cold burst of 50 cost ONE PostgreSQL load; 300 distinct cold keys were all answered (300 x 404) within 129 ms with the bulkhead never refusing; a registration join still returned 202 and CONFIRMED; after recovery the next read was an L2 hit.

## Part 6: Grafana (30 s)
Open `otc-cache-performance` and `otc-cache-reliability` with the run's time range (the lab's *View in Grafana* button): hit ratios per layer, origin load rate, rebuild and lock panels, fence rejections, invalidation activity. These are application counters; the lab's invariant table is the per-run authority.

## Part 7: the benchmark and an honest finding (45 s): C09 and C12
- **C09** (`20261130-203649-c09-e1dc`, 1200 requests/s for 10 s, 3 interleaved trials per configuration after a 5 s warm-up; status INCONCLUSIVE because the load generator dropped iterations in some trials, shown in the table): medians uncached versus multi-layer: P50 0.75 versus 0.22 ms, P95 30.8 versus 1.0 ms, P99 174 versus 14 ms, container CPU 45 % versus 14.5 % of a core, Hikari connections in use (max) 7 versus 0, group_events table scans 22,509 versus 17 per trial, **0 metadata loads versus about 12,000**. Throughput was equal because the arrival rate was the limit. At 300 and 600 requests/s (`20261130-204957-c09-be59`, `20261130-204640-c09-d4b5`) the same direction appears with more noise. Variability is large on this laptop (P99 ranged 8.9 to 487 ms between uncached trials); say so.
- **C12** found a real defect, then confirmed the fix. Before the fix (`20261130-203350-c12-80e9`, 1000 ids; `20261130-203515-c12-12f5`, 7000 ids) every answer was a correct 404 and Caffeine stayed bounded, **but the runs FAILED their Redis-growth invariant: every distinct unknown id left a permanent `...:fence` key (net +1002 and +7000 keys, no TTL)**. The fence of a non-existent event now expires (30 s); the final-build runs `20261130-220848-c12-4131` (1000 ids, net +2 keys) and `20261130-220948-c12-ece8` (7000 ids, net +1 key) PASS. The two failing runs are kept. Remaining cost: each unknown id still costs two PostgreSQL statements, and there is no edge rate limit. Full write-up: `docs/MULTI_LAYER_CACHE_CASE_STUDIES.md`.

## Conclusion (20 s)
Read path: a warm hit costs nothing at PostgreSQL; a cold stampede costs one load. Write path: untouched, still decided by Redis Lua and PostgreSQL guards (C06 and C08 show admission refusing a cancelled event and admitting during a cache outage). Guarantees hold in a healthy system; under failure duplicate loads are bounded and staleness is bounded by the sweep interval or the 15 s TTL.
