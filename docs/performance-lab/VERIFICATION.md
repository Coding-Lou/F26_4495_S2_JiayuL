# Verification methodology

The lab verifies outcomes from the system's own stores, not from the load generator's say-so. Verification is
read-only, uses fixed commands, and never turns a missing reading into a PASS.

## Evidence sources

| Source (as shown next to each invariant) | How it is read |
|---|---|
| PostgreSQL verification query | `docker compose exec -T postgres psql -U $POSTGRES_USER -d activity_db -At -F '|' -c '<fixed SQL>'`, session forced read-only with `PGOPTIONS=-c default_transaction_read_only=on`. Event ids are validated as UUIDs; SQL strings are built inside `perf-lab/server/lib/pg.js` and must start with `select`/`with` and contain no write keyword. |
| Redis inspection | `docker compose exec -T redis redis-cli` with the commands on stdin. Allowlist: `GET, SCARD, XLEN, XPENDING, XINFO, HGETALL, EXISTS, PING`. |
| Status API | `GET /api/group-events/{id}/registrations/me` through the edge, as the participant. |
| HTTP responses | The load generator's own measured responses (202 / 200 / 409 + code / 5xx / timeout). |

The fixed queries (activity-service schema, Flyway V1-V3):

```sql
select id, capacity, seats_taken, status from group_events where id in (<uuids>);
select event_id, status, coalesce(failure_reason,''), count(*) from event_registrations where event_id in (<uuids>) group by 1,2,3;
select event_id, count(distinct participant_subject) from event_registrations where event_id in (<uuids>) group by 1;
select event_id, count(*), count(*) - count(distinct participant_subject) from event_registrations
  where event_id in (<uuids>) and status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW') group by 1;
select count(*) from event_registrations where event_id in (<uuids>) and status in ('PENDING','REVIEW','WAITLISTED');
```

`('CONFIRMED','PENDING','WAITLISTED','REVIEW')` is `RegistrationStatus.ACTIVE_STATUSES` and the predicate of the partial
unique index `idx_event_registrations`. Redis keys follow `GroupEventSeatStore`: `groupevent:{id}:seats` (remaining
counter), `groupevent:{id}:admitted` (SET of subjects), `groupevent:{id}:meta` (HASH), stream `groupevent:registrations`,
group `group-event-registration`, dead letters `groupevent:registrations:dlq`.

## Safety versus conservation

* **Safety** invariants hold at every moment and are asserted even while work is in flight: `confirmed <= capacity` and
  `seats_taken <= capacity` (`NO_OVERSELLING`), no participant with two active registrations (`NO_DUPLICATE_ACTIVE`),
  Redis remaining >= 0 (`REMAINING_NON_NEGATIVE`).
* **Conservation** invariants hold only when the system is **quiescent**: `seatsRedis + confirmed = capacity`
  (`INVENTORY_REDIS`), `seats_taken = confirmed` (`INVENTORY_PG`), `SCARD admitted = active registrations`
  (`ADMITTED_EQUALS_ACTIVE`), every accepted request terminal (`ALL_ACCEPTED_TERMINAL`), no accepted request lost
  (`ACCEPTED_NOT_LOST`: distinct accepted participants = distinct participants with a row).

## Quiescence

After the scenario's traffic ends the orchestrator polls (every 750 ms, bounded: 90 s by default, 240 s for S04, 60 s
for S05/S06, 30 s after a stop) until two consecutive snapshots show: stream pending = 0, stream lag = 0 (or unknown),
no PENDING/REVIEW/WAITLISTED row, and for every event `SCARD admitted = active rows`. If the bound is reached the
conservation invariants are **INCONCLUSIVE** and a measurement gap is recorded; the run never reports PASS on a system
it could not show to be quiet. (Entries from other users of the same stack count: a run during unrelated activity may
be INCONCLUSIVE, which is the honest outcome.)

## Result rules

`PASS` / `FAIL` / `INCONCLUSIVE` per invariant: FAIL needs a reliable reading that violates the rule; INCONCLUSIVE means
the reading was unavailable or the precondition (quiescence) was not met; PASS needs a reading that satisfies the rule.
Run status: any FAIL -> FAIL; else any INCONCLUSIVE or a recorded measurement gap -> INCONCLUSIVE; else PASS.
Outcomes of requests that ended in a timeout or 5xx are not assumed: they are resolved through the Status API and
counted as admitted only when the store says so.

## Business rejection versus infrastructure error

`409` with `FULL`, `CLOSED`, `NOT_OPEN`, `CANCELLED` is a correct business answer decided in the Redis Lua script; it is
counted as a rejection and is never an error. `5xx`, timeouts and connection errors are infrastructure errors. Other
4xx (401, 403, 404, 400) are "unexpected" and reported separately.

## Tests of the lab itself

`cd perf-lab && npm test` (`node --test server/test/`): percentile maths, parameter bounds, invariant evaluation on
**synthetic input snapshots** (PASS / FAIL / INCONCLUSIVE rules; clearly logic tests, never shown as results),
sanitisation of artifacts, the load generator against a loopback test server, Prometheus parsing and the HTTP surface
(host/origin protection, 400 on out-of-bound parameters). They do not need Docker.

## Known blind spots

* PostgreSQL and Redis are read through `docker compose exec`; if the Compose project name is wrong the readings fail
  and runs end INCONCLUSIVE (never PASS).
* The Redis side uses the demo Redis without ACL users; "read-only" is enforced by the command allowlist in the lab.
* Application-wide counters from `/actuator/prometheus` (compensations, reclaimed entries, server latency histogram) are
  differences across the run and also include traffic from anyone else using the stack at the same time.
