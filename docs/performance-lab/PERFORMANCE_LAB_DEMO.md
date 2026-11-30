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
