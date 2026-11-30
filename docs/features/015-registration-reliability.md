# FEATURE-015 Registration Reliability (activity-service, stage 1)

Final design of the registration pipeline after stage 1 (registration correctness). Branch `Dev_Capstone_Final`, module `Project/Backend/activity-service`. API-visible changes are mirrored in `015-group-events-api-contract.md`.

## 1. Pipeline

```text
POST join -> EventRegistrationService.join -> Redis admission (Lua, atomic) -> 202 QUEUED
                                                   |  XADD in the same script
                                                   v
                       stream groupevent:registrations  (group group-event-registration)
                                                   |  GroupEventRegistrationConsumer.pollOnce (1 s poller)
                                                   v
                RegistrationFulfillmentService -> Postgres (PENDING -> CONFIRMED, one transaction)
                  success -> XACK            permanent refusal -> FAILED row, then compensate + XACK (one script)
                  infrastructure failure -> stays pending, retried, bounded -> FAILED / PROCESSING_FAILED + DLQ
```

Admission only reserves a place in the queue; Postgres stays authoritative. Anything that changed between admission and fulfillment is caught by `GroupEventRepository.tryReserveSeat` and ends as a recorded, compensated `FAILED`.

## 2. Redis keys

| Key | Type | Content |
|---|---|---|
| `groupevent:{eventId}:seats` | string | remaining seats counter (loaded at event creation; never rebuilt blindly) |
| `groupevent:{eventId}:admitted` | set | subjects admitted and not yet released |
| `groupevent:{eventId}:meta` | hash | `status` (`OPEN`/`CANCELLED`/`COMPLETED`), `opensAt`, `closesAt` as epoch milliseconds |
| `groupevent:registrations` | stream | `eventId`, `participantSubject`; consumer group `group-event-registration` |
| `groupevent:registrations:dlq` | stream | dead letters (see 5), approximately capped at 10000 |

## 3. Admission (`redis/admit-group-event.lua`)

Arguments: keys `seats, admitted, stream, meta`; args `subject, eventId, nowEpochMillis`. `now` is the application's injected `Clock`, the same clock the fulfillment stage compares with Postgres (the lead's suggestion was Redis `TIME`; the application clock was chosen so both stages agree and boundaries are testable; replicas must be NTP-synchronised, and a disagreement is resolved by the Postgres check and compensated).

Order: duplicate, meta, eligibility, counter, full. Every rejection returns before any write.

| Code | `AdmissionResult` | HTTP |
|---|---|---|
| 0 | `ADMITTED` (DECR + SADD + XADD, atomic) | 202 `QUEUED` |
| 1 | `FULL` | 409 `FULL` |
| 2 | `DUPLICATE` | 202 `QUEUED`, or 200 with the active registration |
| 3 | `NOT_READY` (counter missing) | 404 `EVENT_NOT_FOUND` if not in Postgres, else 503 `SEAT_COUNTER_NOT_READY` |
| 4 | `META_MISSING` | meta lazily loaded from Postgres, admission retried once; unknown event 404; still missing 503 `SEAT_COUNTER_NOT_READY` |
| 5 | `NOT_OPEN` (`now < opensAt`, opens inclusive) | 409 `NOT_OPEN` |
| 6 | `CLOSED` (`now >= closesAt`, closes exclusive; `COMPLETED`; unknown status) | 409 `CLOSED` |
| 7 | `CANCELLED` | 409 `CANCELLED` |

Decision: DUPLICATE is checked before eligibility, so an already admitted caller keeps the idempotent answer (and a confirmed one keeps `200 CONFIRMED`) when the event is cancelled or closed later; fulfillment resolves that admission. Millisecond resolution: sub-millisecond differences between the Redis check and Postgres (microseconds) are resolved at fulfillment.

Meta lifecycle: written at event creation (`GroupEventService.create`, before the counter); loaded lazily by `join` when missing (events created before the meta existed, Redis data loss; derived from Postgres, written only if absent so it can never overwrite a newer status); rewritten by `GroupEventService.syncAdmissionMeta(eventId)`, which must be called after any committed change of an event's status or registration window (stage 2 admin cancel); and refreshed by the consumer when a fulfillment fails with `CANCELLED`, `CLOSED` or `NOT_OPEN` (self-healing for a stale meta). Until a change is synchronised, admissions made in the meantime are refused at fulfillment (section 4).

## 4. Fulfillment and the terminal failure model

`RegistrationFulfillmentService.fulfill(eventId, subject)`:

1. active registration exists: `ALREADY_ACTIVE` (duplicate or redelivered entry; acknowledge only, never release);
2. participant not in the admitted set: `NOT_ADMITTED` (a stale entry after a cancel or compensation; nothing written, acknowledge only);
3. one transaction: insert `PENDING`, `tryReserveSeat`, `CONFIRMED`; on refusal the business reason (`CANCELLED`, `CLOSED` for completed or closed window, `NOT_OPEN`, `FULL`) is thrown as `EventRegistrationException`, an unknown event as `EventNotFoundException`.

A permanent refusal (`RegistrationFulfillmentService.recordFailure`, Flyway `V3__registration_failure_reason.sql`): (a) a durable `FAILED` row with `failure_reason` (refreshed in place if the latest row is already `FAILED`; skipped if an active registration exists; not written for `EVENT_NOT_FOUND` because of the foreign key, the status endpoint answers 404); then (b) and (c) in **one** script, `release-and-ack-group-event.lua`: `XACK` first, and only if it acknowledged something (idempotency token) `SREM` then `INCR` if the subject was a member. Returns 0 already acknowledged (nothing released), 1 released, 2 not admitted, 3 counter missing. Consequences: no crash window between compensation and acknowledgement, no double release for redelivered or concurrently processed entries, and a stale entry can never release a later admission of the same participant.

Status endpoint order: active registration, `QUEUED` (admitted), `FAILED` + `reason` (latest row `FAILED`), `NOT_REGISTERED`.

## 5. Consumer (`GroupEventRegistrationConsumer`)

One `pollOnce` (poller delay `activity.registration.poller.delay-ms`, default 1000 ms) runs `recoverPending` then `readNew`; `NOGROUP` recreates the group and repeats.

- `recoverPending`: `XPENDING` summary (also feeds the `groupevent.stream.pending` gauge); if non-zero, `XPENDING` range (first `pending-scan-size`, any consumer) and select entries idle for at least `min-idle * min(deliveryCount, max-attempts)`; `XCLAIM` them (Redis re-checks `min-idle` atomically, so an entry another consumer just touched is not stolen) up to `batch-size`. This is what recovers entries of a dead consumer, a lost `XREADGROUP` response (the observed 503 window), a restart, and transient failures. `min-idle` must exceed the longest normal processing time (one short transaction).
- `readNew`: `XREADGROUP >` up to `batch-size`.
- Each entry is handled independently (one bad entry never blocks or aborts the others):
  - success: commit, then `XACK`;
  - permanent business refusal: section 4;
  - infrastructure failure (database, Redis, anything else): not acknowledged, retried while `deliveryCount < max-attempts`; the delivery count comes from `XPENDING`/`XCLAIM`;
  - retries exhausted: `FAILED` / `PROCESSING_FAILED`, an entry in the dead-letter stream, compensation + `XACK`. If the database is still down, nothing is acknowledged and the entry stays pending (nothing lost);
  - malformed entry (bad or missing fields): dead-lettered and acknowledged.
- Dead-letter entry fields: `streamEntryId`, `eventId`, `subjectFingerprint` (12 hex chars of SHA-256, never the subject), `attempts`, `lastErrorClass` (class name only), `reason`, `deadLetteredAt` (epoch ms). Logs use the same fingerprint and exception class names only.

Properties (`activity.registration.consumer.*`, class `RegistrationConsumerProperties`):

| Property | Default | Env | Meaning |
|---|---|---|---|
| `batch-size` | 10 | `ACTIVITY_REGISTRATION_BATCH_SIZE` | entries per poll (new and recovered each) |
| `min-idle` | 30s | `ACTIVITY_REGISTRATION_MIN_IDLE` | reclaim threshold and retry backoff unit (linear: `min-idle * deliveryCount`, capped at `max-attempts` factors) |
| `max-attempts` | 5 | `ACTIVITY_REGISTRATION_MAX_ATTEMPTS` | deliveries before `PROCESSING_FAILED` + DLQ (default worst case about 5 minutes of backoff) |
| `pending-scan-size` | 100 | | pending entries inspected per poll |
| `dead-letter-max-length` | 10000 | | DLQ cap |

Existing: `activity.registration.poller.enabled` (`ACTIVITY_REGISTRATION_POLLER_ENABLED`), `activity.registration.poller.delay-ms`.

## 6. Ambiguous join outcome

Window (reproduced by `GroupEventAmbiguousAdmissionTests.realRedisPauseShowsTheTimedOutAdmissionStillExecutes` with a real `docker pause`): the admission script runs in Redis, then the client gives up (timeout, connection lost); the caller gets 503 although the user is admitted. Now: join 503 `REDIS_ADMISSION_UNAVAILABLE` carries `outcome: "UNKNOWN"` and `Retry-After: 2` (`SEAT_COUNTER_NOT_READY`: `outcome: "NOT_EXECUTED"`); the status endpoint reports the truth (`QUEUED` if admitted, then `CONFIRMED` or `FAILED`); a retried join is idempotent (`DUPLICATE`). Entries delivered but never processed are recovered by `recoverPending`.

## 7. Cancel and compensation paths

All Redis releases are guarded (`SREM` before `INCR`, only if removed; counter never created or incremented beyond what was taken): cancel of a `CONFIRMED` registration (`release-group-event.lua`, after the Postgres commit), permanent failure, retries exhausted (`release-and-ack-group-event.lua`).

Cancel of a `QUEUED` admission is **not** implemented (`DELETE` returns 204 and changes nothing, as before; the frontend does not offer it). It is safe: the admission completes as `CONFIRMED` or `FAILED` with no leaked seat, and the cancel call never claims success for it (`204` proves nothing).

Abandoned admissions: no scheduled reconciler. An admission and its stream entry are written by one script, so an admission itself never leaves "admitted without an entry"; every entry ends confirmed, failed with compensation, or dead-lettered with compensation, and unfinished entries are retried indefinitely from the pending list. The counter is never reset from Postgres (in-flight admissions make that unsafe). Residual leak: if the Redis release **after** a committed cancel of a `CONFIRMED` registration fails (Redis unavailable; metric `groupevent.redis.release.failed`), the subject stays in the admitted set and the seat counter is one short until repaired with the guarded release. Residual leaks (found in the release-candidate review, confirmed by reading the code, not reproduced): (a) in that same case the caller is also left admitted with no stream entry, so their status and any new join answer `QUEUED` indefinitely, and a join that lands between the committed cancel and the Redis release is silently lost; repair is the guarded release for that subject (`SREM groupevent:{id}:admitted <sub>` then `INCR groupevent:{id}:seats`, one at a time, after checking the database has no active row); (b) if the counter write fails when an event is created, or Redis is flushed, joins answer `503 SEAT_COUNTER_NOT_READY` until the counter is set (the meta, but not the counter, is reloaded lazily), and a flushed admitted set with a surviving counter can double-count a re-join; (c) the registration window is judged again when the entry is fulfilled, so an admission just before closing can end `FAILED/CLOSED` if the queue is behind; (d) the main stream keeps raw token subjects and acknowledged entries (never trimmed, no TTL); (e) a Redis reply error that is not a timeout or connection failure (for example OOM) on join answers a plain 500 without `outcome`; (f) per-event keys have no hash tag, so the admission script works on standalone Redis only, not Redis Cluster.

## 8. Metrics (Micrometer, no ids or subjects as tags)

`groupevent.admission{outcome}` (`admitted`, `full`, `duplicate`, `not_ready`, `meta_missing`, `not_open`, `closed`, `cancelled`, `unavailable`); `groupevent.fulfillment{result}` (`confirmed`, `already_active`, `not_admitted`); `groupevent.fulfillment.failed{reason}`; `groupevent.fulfillment.retries`; `groupevent.fulfillment.dead_lettered`; `groupevent.compensation{result=applied|skipped, path=cancel|failure|retries_exhausted}`; `groupevent.registration.latency` (timer, stream entry to commit); `groupevent.stream.pending` (gauge, updated each poll); existing `groupevent.redis.release.failed`.

## 9. Invariants and the tests that prove them

| Invariant | Tests |
|---|---|
| Rejected admission changes nothing (counter, set, stream); boundaries opens inclusive, closes exclusive, cancelled, completed, unknown status, missing meta, duplicate-first | `GroupEventAdmissionEligibilityTests` (store matrix and service level), `GroupEventRegistrationFailureControllerTests` (HTTP 409/404) |
| Meta written at creation, lazily loaded, never overwritten, synchronised on status change | `GroupEventAdmissionEligibilityTests` (`creatingAnEventLoadsItsMetaAndCounter`, `missingMetaIsLoadedFromPostgresOnTheFirstJoin`, `lazyLoadNeverOverwritesAnExistingMeta`) |
| Capacity never exceeded; counter 0; no leak after all rejected users are compensated | `GroupEventRegistrationConcurrencyTests`, `EventRegistrationServiceTests.concurrentUsersCannotExceedEventCapacity`, `GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats` |
| One active registration for the same user (20 concurrent joins, duplicate entries on two consumers) | `EventRegistrationServiceTests.sameUserJoiningConcurrentlyCreatesOneRegistration`, `GroupEventRegistrationConcurrencyTests` |
| Permanent failure: FAILED row, compensation, acknowledgement; status `FAILED` + `reason`; rejoin possible | `GroupEventRegistrationConsumerTests.cancelledEventIsFailedCompensatedAndAcknowledged`, `GroupEventRegistrationRecoveryTests` (closed, not open, full, completed, unknown event), `GroupEventRegistrationFailureControllerTests` |
| Pending recovery: dead consumer, restart, idle threshold, backoff | `GroupEventRegistrationRecoveryTests` (`entryDeliveredToADeadConsumer...`, `restartedConsumer...`, `entryIsNotStolen...`, `retryBackoffGrows...`) |
| Commit-before-ACK and duplicate delivery are harmless and never release a confirmed seat | `commitBeforeAcknowledgeIsHarmlessOnRedelivery`, `redeliveredEntryOfAConfirmedUserNeverReleasesTheSeat`, `duplicateEntriesProcessedByTwoConsumersAtOnce...`, `GroupEventRegistrationConsumerTests.redeliveredMessageIsAcknowledgedWithoutReleasingTheSeat` |
| Transient failure retried; exhaustion fails, dead-letters, compensates, acknowledges; nothing acknowledged before the durable record | `transientDatabaseFailureIsRetriedThenSucceeds`, `retriesExhaustedFail...`, `exhaustedEntryStaysPendingWhile...`, `oneFailingEntryDoesNotBlockTheOthers`, `malformedEntryIsDeadLettered...` |
| Compensation idempotent; stale entry cannot release a later admission; cancel and failure race releases once | `compensatingTheSameEntryTwice...`, `aStaleEntryCannotRelease...`, `cancelAndFailureCompensationRace...`, `releaseWithAMissingCounter...`, `GroupEventSeatStoreTests` release tests |
| Ambiguous outcome: executed-but-timed-out is QUEUED then CONFIRMED; not executed is NOT_REGISTERED; retry never double-admits; `outcome` and `Retry-After` | `GroupEventAmbiguousAdmissionTests` (spy and real `docker pause`) |
| Logs and DLQ never contain raw subjects or exception text | `logsNeverContainTheRawSubjectOrExceptionText`, `retriesExhaustedFail...` |
| Scheduled poller works end to end | `GroupEventPollerEndToEndTests` |
| Migration constraint and latest-row lookup | `EventRegistrationRepositoryTests` |

## 10. Remaining limitations

- `DELETE` of a `QUEUED` admission is a no-op (section 7); a failed Redis release after a committed cancel leaves one seat short until repaired; no scheduled reconciler.
- The acknowledged entries are never trimmed from `groupevent:registrations` (growth); idle consumer names of earlier processes remain in the group (`XINFO CONSUMERS`); both are operational clean-ups, not correctness issues.
- Between a status change in Postgres and `syncAdmissionMeta`, joins are still admitted and then fail at fulfillment (`FAILED`, seat returned). The admin cancel endpoint (stage 2, `015-read-api-and-authorization.md`) calls `syncAdmissionMeta` after its commit.
- A stale redelivery racing a cancel of the same participant within microseconds of the Postgres commit and before the Redis release could re-create a registration (the `NOT_ADMITTED` guard narrows this to that window).
- Retry delay is at least `min-idle` (30 s default), so a request hitting a database outage takes at least that long to resolve.
- Clock skew between application replicas shifts the admission window check by the skew; Postgres decides at fulfillment.
