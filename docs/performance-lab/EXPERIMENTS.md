# Experiment specifications (S01-S08)

Each experiment is a scenario module in `perf-lab/server/scenarios/`. All of them follow the same lifecycle
(`PREPARING TEST DATA -> WARMING UP -> RUNNING -> VERIFYING -> PASS | FAIL | INCONCLUSIVE | STOPPED | BLOCKED`):

1. **Prepare**: idempotently create `perf-lab-0001..N` in Keycloak (admin API), create the run's events through the
   real admin API (`demo-admin`, title `Perf-Lab <runId>: <label>`), take the **pre** snapshot (PostgreSQL + Redis).
2. **Warm up**: fetch access tokens (password grant on the demo-only client `demo-seeder`; they live 300 s, so this
   happens right before the measured phase), open keep-alive connections. Provisioning is therefore excluded from
   every measurement.
3. **Run**: the scenario's traffic, a 1 Hz sampler of real reads (Redis seats / SCARD / stream length, pending, lag,
   dead letters; PostgreSQL confirmed / failed / active; the generator's HTTP counters).
4. **Verify**: restore the consumer fault mode, wait (bounded) for quiescence, take the **post** snapshot, evaluate
   the invariants (see `VERIFICATION.md`).
5. **Cleanup**: admin-cancel the run's events (idempotent), delete the k6 plan file, restore fault mode `NONE`
   (verified). Users are left in place; no database, volume or Redis key is reset.

Common limits (enforced server side, HTTP 400 otherwise): at most 1000 users, at most 300 s of running time, one run at
a time. Above 500 users the UI asks for confirmation; runs above 500 users only start when Docker has at least 6 GiB
and the services are healthy.

Defaults and bounds are served by `GET /api/scenarios`.

## S01 Baseline
**Question**: does the registration pipeline behave with a modest, well-below-capacity load?
**Setup**: 20 users, 100 seats, one join each, 50 ms apart. **Bounds**: users 1-200, seats 1-1000.
**Checks**: every join answered 202; every accepted request reached a terminal state; no duplicate active
registrations; no overselling; inventory converges (`seatsRedis + confirmed = capacity`, `seats_taken = confirmed`).
**Measures**: admission latency per request; fulfilment latency (join response to first observed CONFIRMED, polling
status every ~150 ms).

## S02 Flash crowd / overselling
**Question**: can the last seat be sold twice when many users arrive at the same instant?
**Setup**: default 200 users, 10 seats; presets 40/10, 100/10, 200/10, 500/50, 1000/100. All tokens are fetched first;
all requests are built and connected, then written in one loop (synchronised burst). The observed peak in-flight count
and the release spread (first to last write, a few milliseconds) are recorded, not assumed.
**Checks**: `confirmed <= capacity`; no duplicate active; remaining >= 0; if at least `capacity` requests were accepted
all seats are used; rejected requests (409 FULL) consumed nothing (no row, not in the admitted set).
**Notes**: the 1000-user preset needs at least 6 GiB of Docker memory and healthy services.

## S03 Duplicate registration
**Question**: what happens when one user's join is sent many times concurrently?
**Setup**: 1 user, 100 concurrent joins (default), capacity 10; afterwards 5 more joins once the registration is CONFIRMED.
**Checks**: exactly one active registration; exactly one net seat (`seats_taken = 1`, Redis remaining = capacity - 1);
one database row; every response is a valid idempotent outcome (202 QUEUED, later 200 with the current state).
Duplicate **requests** (accepted answers beyond the first) are reported separately from duplicate **records** (0).

## S04 High concurrency (k6)
**Question**: how does throughput and latency behave as concurrency grows, and does correctness survive?
**Setup**: 100 / 200 / 500 / 1000 virtual users (distinct accounts and the VU ceiling), 1-10 events, seats per event,
ramp (0-60 s) and hold (5-240 s) with a `ramping-arrival-rate` executor; the rate is sized automatically so each
user joins each event once (successful admissions dominate), or set explicitly (extra requests become idempotent
duplicate joins). k6 (`grafana/k6` pinned by the overlay) runs from the compose service `k6` with a plan file of
tokens (`perf-lab/results/.k6/`, mode 0600, deleted afterwards) and remote-writes to Prometheus when it is up.
**Reports**: requests/s, admission P50/P95/P99/max (k6, client side), status distribution, infrastructure error rate,
dropped iterations (generator saturated), and fulfilment P50/P95/P99 from the server histogram
`groupevent_registration_latency_seconds` (admission to commit, bucket-interpolated, application-wide delta).
**Checks**: no overselling, no duplicates, no accepted request lost, inventory converged after the backlog drains.
**BLOCKED** when the overlay has no `k6` service or Docker cannot run it. **Limits**: ramp + hold <= 240 s (tokens live
300 s). The consumer fulfils about ten registrations per second (1 s poll, batch 10), so large admission counts build a
backlog; the run waits (up to 240 s) for it to drain before verifying.

## S05 Consumer recovery
**Question**: if the stream consumer fails, is any accepted registration lost or applied twice?
**Setup** (test-only fault switch in activity-service, loopback + key; selectable case):
* **A `PAUSED_BEFORE_READ`**: the consumer never reads; admissions pile up as unread lag.
* **B `STOP_AFTER_READ`**: the consumer reads but never processes or acknowledges (a crash between read and ack);
  entries become pending with delivery count 1.
Users join while the fault is on (all 202 QUEUED), the fault is held (default 8 s) and evidence is taken (stream lag /
pending, no row in PostgreSQL, status API still QUEUED), then mode `NONE` is restored and verified. Recovery time is
measured from the restore to "all accepted CONFIRMED, pending 0, lag 0"; reclaimed entries are the delta of
`groupevent_fulfillment_reclaimed_total` (the overlay shortens min-idle to 5 s).
**Checks**: the fault had its expected effect; no accepted request lost; all recovered; no duplicate effect
(`seats_taken = confirmed = accepted`, one row per participant); no overselling; fault restored. The result states which
case ran. **BLOCKED** when the fault endpoint is not reachable.

## S06 Inventory compensation
**Question**: when an admitted registration fails permanently, is the reserved seat returned exactly once?
**Failure path used**: *the event is cancelled between admission and fulfilment*. With the consumer paused, N users are
admitted (Redis remaining = capacity - N, nothing in PostgreSQL); an administrator cancels the event; the consumer is
restored. `RegistrationFulfillmentService.fulfill` runs `tryReserveSeat`, which fails on a cancelled event; the consumer
throws `EventRegistrationException(CANCELLED)`, `fail()` writes a FAILED/CANCELLED row (`recordFailure`) and runs the Lua
script `release-and-ack-group-event.lua` (XACK first; SREM + INCR only if this is the first acknowledgement). This is
the real permanent-failure path that releases inventory.
**Checks**: seats were reserved but not persisted while paused; a late join gets 409 CANCELLED; every admission ends
FAILED with reason CANCELLED (PostgreSQL rows and status API); Redis remaining returns to capacity, admitted set empty,
`seats_taken = 0`, compensation counter delta = N; a participant `DELETE` afterwards answers 204 and changes nothing.
**Limit**: a permanent failure always correlates with an event that cannot take admissions (cancelled, closed, not
open), so re-use of released capacity on the same event is not possible; re-use is demonstrated by S08.

## S07 Eligibility
**Question**: are ineligible joins refused cleanly?
**Setup**: four events (not yet open, registration closed - a real ~3 s window that has passed, cancelled, full with a
confirmed filler); every user joins every event concurrently.
**Checks**: each event answers its own 409 code (NOT_OPEN, CLOSED, CANCELLED, FULL); no one was admitted (admitted set
unchanged); Redis remaining and `seats_taken` unchanged; no new registration rows; the status API shows NOT_REGISTERED.
COMPLETED events cannot be produced through any API, so that branch is not exercised.

## S08 Cancellation and rebooking
**Question**: is a cancelled seat released exactly once and can it be taken again?
**Setup**: capacity N (10): N users join and are confirmed; one more is refused (409 FULL); participant 1 cancels
(DELETE); then a waiting user joins; the cancel is repeated three times; finally R races (default 3) where one cancel and
one new join are released at the same moment.
**Checks**: the cancel answers 204 and PostgreSQL (`seats_taken = N-1`) and Redis (remaining 1) both reflect one
released seat; the waiting user is admitted and CONFIRMED (remaining 0); repeated DELETE answers 204 with no inventory
change; races end in valid outcomes (cancel 204; join 202/200 or 409 FULL) and never oversell.
**Documented, unchanged**: cancelling a registration that is still QUEUED is a no-op in the product; S08 cancels
CONFIRMED registrations only.


# Cache experiments (C01-C12)

The specifications of C01-C12 (what each measures, the lab-only controls, the replica requirement, the database cross-check
and the result schema) are in [SPEC section 5b](SPEC.md); their invariants and evidence are listed in each scenario
definition (`perf-lab/server/scenarios/cache-a.js`, `cache-b.js`) and shown by the lab's UI. Design background:
`docs/MULTI_LAYER_CACHE_DESIGN.md`.
