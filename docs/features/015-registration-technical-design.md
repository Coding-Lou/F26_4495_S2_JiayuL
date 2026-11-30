# FEATURE-015 Registration: Technical Design

The complete lifecycle of one registration, from the button in the browser to the confirmed row, with the guarantees, the failure windows and the tests that cover them. Branch `Dev_Capstone_Final`. Everything cited exists in the repository; classes are in `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/` unless a path is given.

This document explains *why and how the parts fit*. It does not repeat:

- the wire contract and the error table: `015-group-events-api-contract.md`;
- stage, key, consumer parameter and metric tables, and the invariant-to-test table: `015-registration-reliability.md`;
- the read APIs and authorization: `015-read-api-and-authorization.md`;
- system-level diagrams: `docs/architecture.md`;
- the reasoning behind each decision: `docs/engineering-decisions.md`.

---

## 1. The lifecycle in one picture

```mermaid
sequenceDiagram
    autonumber
    participant UI as Frontend (registrationStore, machine)
    participant Edge as Edge (Vite proxy / nginx)
    participant Ctl as GroupEventController
    participant Svc as EventRegistrationService
    participant Seat as GroupEventSeatStore
    participant R as Redis
    participant Con as GroupEventRegistrationConsumer (1 s poller)
    participant Ful as RegistrationFulfillmentService
    participant PG as PostgreSQL

    UI->>Edge: POST /api/group-events/{id}/registrations (Bearer, no body)
    Edge->>Ctl: forward
    Ctl->>Ctl: validate(jwt) gives the subject
    Ctl->>Svc: join(eventId, subject)
    Svc->>Seat: admit(eventId, subject) with Clock.instant()
    Seat->>R: EVAL admit-group-event.lua (seats, admitted, stream, meta)
    Note over R: atomic: duplicate? meta? status and window? counter? full? then DECR + SADD + XADD
    R-->>Seat: 0 ADMITTED
    Svc-->>Ctl: MyRegistrationStatusResponse.queued()
    Ctl-->>UI: 202 { status: QUEUED }
    UI->>UI: state processing (never "registered")
    loop every 1 s
        Con->>R: XPENDING group (summary); XPENDING range; XCLAIM idle entries
        Con->>R: XREADGROUP group consumer COUNT batch-size
    end
    R-->>Con: entry { eventId, participantSubject }
    Con->>Ful: fulfill(eventId, subject)
    Ful->>PG: active registration exists? (partial unique index lookup)
    Ful->>R: SISMEMBER admitted (still admitted?)
    Ful->>PG: BEGIN (TransactionTemplate)
    Ful->>PG: INSERT event_registrations (PENDING) + flush
    Ful->>PG: UPDATE group_events SET seats_taken+1 WHERE status OPEN AND seats_taken lt capacity AND window
    PG-->>Ful: 1 row
    Ful->>PG: registration.confirm (CONFIRMED) and COMMIT
    Ful-->>Con: CONFIRMED
    Con->>R: XACK (only after the commit)
    loop bounded polling (1 s, then 1.5 s growing to 5 s, 60 s budget)
        UI->>Edge: GET /api/group-events/{id}/registrations/me
        Edge->>Ctl: forward
        Ctl->>Svc: getMyRegistrationStatus
        Svc->>PG: active registration
        PG-->>Svc: CONFIRMED
        Svc-->>UI: 200 { status: CONFIRMED, registration }
    end
    UI->>UI: state confirmed (only now)
```

The central design idea: **admission reserves a place in a queue; PostgreSQL decides.** Redis answers the hot, concurrent question ("is there probably a seat for me, and am I not already in?") in one atomic step and hands the work to a durable queue. The conditional `UPDATE` in PostgreSQL is the authority; anything that changed between the two is caught there and compensated.

---

## 2. Step by step

### Step 1. Frontend: join

| What | Where |
|---|---|
| Button press dispatches `{ type: "register" }` | `Project/Frontend/src/features/events/hooks/useRegistration.ts` (`register`), `components/RegistrationPanel.tsx` |
| One store per (subject, event) shared by all panels, so one join in flight and one poll loop | `state/registrationStore.ts` (`getRegistrationStore`) |
| Pure state machine returns the next model and effects; `register` is accepted only from `canJoinFrom` states; effects `record-id` then `join` | `model/registrationMachine.ts` (`transition`, `canJoinFrom`) |
| Request: `POST /api/group-events/{id}/registrations`, no body, id normalised, never retried by the layer, no `cancel` signal (a join is not abandoned by navigation) | `api/registration.ts` (`joinRegistration`), `api/eventRequest.ts` (`eventRequest`), `src/services/apiClient.ts` (`authenticatedApiRequest`) |

Why a duplicate-submission guard here: a second join is harmless on the server (idempotent), but the UI must not show two competing states. Test: `registration.integration.test.tsx` "sends exactly one POST for a double click and keeps focus on the disabled button"; `registrationMachine.test.ts` "ignores a second press while a join is in flight".

### Step 2. Edge

Same origin, so no CORS and no preflight. Dev: `vite.config.ts` proxy `/api/group-events` to `http://localhost:8084`; demo: `deploy/local-demo/edge/nginx.conf` `location /api/group-events` to `activity-service:8084`; kind: `Project/k8s/activity-route.yaml`. The edge does not authenticate or buffer business logic; it only forwards.

### Step 3. Controller

`GroupEventController.join` calls `validate(jwt)` (blank subject: `401`) and `EventRegistrationService.join`; it maps `QUEUED` to `202 ACCEPTED` and any other status to `200 OK`. Security (`SecurityConfig`) already required a valid token for `anyRequest()`. The subject never comes from the request.

### Step 4. Admission (`EventRegistrationService.join` -> `admit` -> `GroupEventSeatStore.admit` -> `admit-group-event.lua`)

What the script decides, in this order, with no write before the last three lines:

1. subject already in `groupevent:{id}:admitted` -> `2 DUPLICATE`;
2. meta hash missing or incomplete -> `4 META_MISSING`;
3. `status` `CANCELLED` -> `7`; not `OPEN` (completed or unknown) -> `6`; `now < opensAt` -> `5 NOT_OPEN`; `now >= closesAt` -> `6 CLOSED`;
4. seat counter missing -> `3 NOT_READY`; `remaining <= 0` -> `1 FULL`;
5. otherwise `DECR` seats, `SADD` admitted, `XADD` the stream entry -> `0 ADMITTED`.

**Why a Lua script.** Redis executes a script as one command: no other client can interleave between the check and the three writes. This gives the three guarantees below without locks or transactions (a `WATCH`/`MULTI` loop would retry under contention):

- *atomicity of the admission itself*: the counter, the admitted set and the stream entry change together or not at all (test: `GroupEventSeatStoreTests.admittedAddsOneStreamMessageWithEventIdAndSubject`, `fullDuplicateAndNotReadyAddNothingToTheStream`, `GroupEventAdmissionEligibilityTests.beforeOpeningIsNotOpenAndChangesNothing`);
- *no oversell at admission*: 200 users, 10 seats, exactly 10 admitted and a counter of 0 (`GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats`);
- *no double admission*: one user 20 times gets one seat (`sameUserTwentyTimesOnlyGetsOneSeat`).

**Why the stream entry is written inside the same script.** "Admitted without an entry" cannot exist, so there is nothing to reconcile for that case (this is why no reconciler was built; `engineering-decisions.md` D8).

**Why duplicate is checked before eligibility** (`engineering-decisions.md` D2): a person already admitted keeps the idempotent answer even if the event is cancelled or closed afterwards; fulfillment then resolves the admission.

**Lazy meta load** (`EventRegistrationService.admit`): on `META_MISSING` the service reads the event from PostgreSQL (`findById`, unknown event is `404`), calls `loadEventMetaIfAbsent` (`load-group-event-meta.lua`, which never overwrites an existing meta) and retries once; a still-missing meta is `503 SEAT_COUNTER_NOT_READY`. Tests: `GroupEventAdmissionEligibilityTests.missingMetaIsLoadedFromPostgresOnTheFirstJoin`, `lazyLoadNeverOverwritesAnExistingMeta`; `EventRegistrationGateTests.missingMetaIsLoadedFromPostgresAndAdmissionRetriedOnce`, `metaStillMissingAfterTheLoadIsUnavailable`.

**Admission time.** `GroupEventSeatStore.admit(eventId, subject)` passes `clock.instant().toEpochMilli()` (the injected `Clock`, `ClockConfig`: `Clock.systemUTC()`), the same clock `RegistrationFulfillmentService` hands to PostgreSQL. `engineering-decisions.md` D1.

### Step 5. Responses of the join

| Admission result | HTTP and code | Notes |
|---|---|---|
| `ADMITTED` | `202` `QUEUED` | The only case that created queue state |
| `DUPLICATE` | `200` with the active registration if one exists, else `202 QUEUED` | idempotent |
| `FULL`, `NOT_OPEN`, `CLOSED`, `CANCELLED` | `409` with that code | nothing changed |
| `NOT_READY` | `404 EVENT_NOT_FOUND` if the event is not in PostgreSQL, else `503 SEAT_COUNTER_NOT_READY`, `outcome: NOT_EXECUTED`, `Retry-After: 2` | |
| Redis timeout / connection failure | `503 REDIS_ADMISSION_UNAVAILABLE`, `outcome: UNKNOWN`, `Retry-After: 2` | **may have executed** (section 4, F1) |

Mapping: `EventRegistrationService.join` (the `switch`), `GroupEventExceptionHandler` (`handleJoinConflict`, `handleSeatCounterNotReady`, `handleRedisAdmissionUnavailable`). Tests: `EventRegistrationGateTests` (all rows), `GroupEventRegistrationFailureControllerTests`, `GroupEventRedisUnavailableControllerTests.redisConnectionFailureReturns503WithDistinctCode`.

### Step 6. The stream and the consumer

`GroupEventRegistrationPoller.poll` (`@Scheduled(fixedDelayString = "${activity.registration.poller.delay-ms:1000}")`, conditional on `activity.registration.poller.enabled`) calls `GroupEventRegistrationConsumer.pollOnce`, which runs `cycle()` = `recoverPending()` then `readNew()`. `NOGROUP` (the group was lost, for example after a Redis data loss) recreates the group at `0` and repeats (`ensureGroup`; test `GroupEventRegistrationConsumerTests.lostStreamGroupIsRecreatedBeforeNextMessage`). `fixedDelay` means a slow poll never overlaps itself in one process; several replicas (or several consumers in tests) are safe because each entry is delivered to one consumer of the group at a time and processing is idempotent.

**A stream and a consumer group** rather than a plain list or a synchronous database call (what the choice buys; the alternatives considered are not recorded): the stream keeps delivered-but-unacknowledged entries in the Pending Entries List (PEL) with a delivery count and idle time, which is exactly the information needed to recover from a crash, and acknowledgement is explicit (`XACK`). A synchronous call would have put the PostgreSQL write on the contention path of the join and given no recovery record if the process died mid-way.

### Step 7. Fulfillment (`RegistrationFulfillmentService.fulfill`)

Before the transaction, two cheap guards, both read-only:

1. an active registration exists -> `ALREADY_ACTIVE` (a duplicate or redelivered entry). The consumer acknowledges and **never releases**: that seat is held by a real registration. Tests: `GroupEventRegistrationConsumerTests.redeliveredMessageIsAcknowledgedWithoutReleasingTheSeat`, `GroupEventRegistrationRecoveryTests.redeliveredEntryOfAConfirmedUserNeverReleasesTheSeat`.
2. the participant is no longer in the admitted set (`seatStore.isAdmitted`) -> `NOT_ADMITTED`, nothing written. A stale entry after a cancel or compensation must not create a registration, because that would bypass admission control and desynchronise the counter. Test: `GroupEventRegistrationRecoveryTests.entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing`.

**The transaction** (`TransactionTemplate`, programmatic, one short transaction; `PlatformTransactionManager` injected):

```java
            confirmed = transactionTemplate.execute(status -> {
                EventRegistration registration = new EventRegistration(participantSubject, eventId, now);
                registration = eventRegistrationRepository.saveAndFlush(registration);

                if (groupEventRepository.tryReserveSeat(eventId, now) == 1) {
                    registration.confirm(now);
                    return true;
                }
                status.setRollbackOnly();
                return false;
            });
```

(`RegistrationFulfillmentService.fulfill`, quoted verbatim. `saveAndFlush` inserts the `PENDING` row at once; `tryReserveSeat` is the conditional `UPDATE`; `confirm` makes it `CONFIRMED`; `setRollbackOnly` removes the `PENDING` row when the claim is refused.)

Why this shape:

- **`TransactionTemplate` instead of `@Transactional` on a method** (the code does not record why; this is the observable consequence). The service must act on the *outcome* of the transaction (commit, rollback, a constraint violation) and then run more logic, including a second, separate transaction after a `DataIntegrityViolationException`. With annotations that would need self-invocation workarounds; with `TransactionTemplate` the boundary is explicit and local. `EventRegistrationService.cancel` uses the same pattern.
- **Conditional `UPDATE` seat claim** (`GroupEventRepository.tryReserveSeat`): `UPDATE group_events SET seats_taken = seats_taken + 1 ... WHERE id = :eventId AND status = 'OPEN' AND seats_taken < capacity AND registration_opens_at <= :now AND :now < registration_closes_at`. The result (1 or 0 rows) is the decision. Under PostgreSQL's default `READ COMMITTED` isolation (no isolation override exists in the code), a concurrent claim on the same row waits for the first transaction's lock and then re-evaluates the `WHERE` clause on the updated row, so two transactions cannot both take the last seat. It is a single atomic read-modify-write; no read-then-write race exists. The `CHECK (seats_taken <= capacity)` constraint (V2) is a second, independent barrier. Tests: `GroupEventServiceTests.secondClaimOnTheLastSeatChangesNothing`, `claimBeforeRegistrationOpensChangesNothing`, `claimExactlyWhenRegistrationOpensChangesOneRow`, `claimExactlyWhenRegistrationClosesChangesNothing`, `EventRegistrationServiceTests.concurrentUsersCannotExceedEventCapacity`.
- **Partial unique index** `idx_event_registrations (event_id, participant_subject) WHERE status IN ('CONFIRMED','PENDING','WAITLISTED','REVIEW')` (V2): the INSERT of a second active row for the same person and event fails with a unique violation, whatever application code did. Because `saveAndFlush` flushes the INSERT immediately, the violation surfaces before the seat is claimed. `catch (DataIntegrityViolationException)` then checks in a *new* transaction whether an active row exists (-> `ALREADY_ACTIVE`), and otherwise whether the event exists (`EventNotFoundException`, the foreign key case) before rethrowing. Test: `GroupEventRegistrationConcurrencyTests.duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing`.
- **Insert `PENDING` first, then claim** (order as implemented; the code does not state the reason, this is its effect). The insert is what the unique index serialises per person; the claim is what serialises per event. If the claim refuses, `setRollbackOnly` removes the inserted row, so a refusal leaves no `PENDING` residue (a `FAILED` record is written afterwards, separately, by `recordFailure`).
- `seats_taken` is never written through JPA (`GroupEvent.seatsTaken` is `insertable = false, updatable = false`), so a stale entity can never overwrite it (`GroupEventServiceTests.savingStaleEventShouldNotOverwriteSeatsTaken`).

When the claim returns 0, `fulfill` reads the event and throws the *business* reason as `EventRegistrationException`: `CANCELLED`, `CLOSED` (completed or window closed), `NOT_OPEN`, or `FULL`. A missing event is `EventNotFoundException`. Anything else (database down, etc.) propagates as a plain runtime exception, which the consumer treats as infrastructure (step 8).

### Step 8. Acknowledgement and failure handling (`GroupEventRegistrationConsumer`)

`handle` -> `resolve`:

| Outcome of `fulfill` | Consumer action | Why |
|---|---|---|
| returns `CONFIRMED` / `ALREADY_ACTIVE` / `NOT_ADMITTED` | `XACK` (`acknowledge`), counter `groupevent.fulfillment{result}` | The durable effect (or the absence of any need) is already committed. `XACK` after commit, never before |
| `EventRegistrationException` (business refusal) | `fail(...)` | permanent: retrying cannot help |
| `EventNotFoundException` | `fail(... EVENT_NOT_FOUND ...)` | permanent, no row can be written (foreign key) |
| any other `RuntimeException` | `handleInfrastructureFailure`: not acknowledged; retried while `delivery < max-attempts` | transient: database or Redis trouble |
| entry cannot be parsed | `quarantineMalformed`: dead-letter and `XACK` | poison message, must not block the group |

`fail(entryId, eventId, subject, reason, attempts, errorClass, deadLetter)`:

1. `fulfillment.recordFailure(...)` (own transaction): writes a durable `FAILED` row with `failure_reason` (or refreshes the latest `FAILED` row in place; writes nothing if an active registration exists -> `ALREADY_ACTIVE`, in which case the entry is acknowledged as a duplicate and **nothing is released**; `EVENT_NOT_FOUND` writes no row).
2. If dead-lettering (retries exhausted): `addToDeadLetterStream` with the fields listed in `docs/architecture.md` section 6. The raw subject is replaced by `SubjectFingerprint.of(subject)` and only the exception *class name* is kept.
3. `seatStore.releaseAndAcknowledge(...)`: `release-and-ack-group-event.lua`. `XACK` first; only if it returned 1 does the script `SREM` the subject and, if it was a member, `INCR` the counter. **The `XACK` result is the idempotency token**: for a given stream entry exactly one caller ever sees 1, so a redelivered or concurrently processed entry cannot release a seat twice, and there is no window between "release" and "acknowledge" in which a crash could lose or duplicate the compensation. A stale entry cannot release a later admission of the same participant, because that admission has a different entry id which is not yet acknowledged.
4. For `CANCELLED`, `CLOSED`, `NOT_OPEN` failures, `refreshMetaQuietly` calls `GroupEventService.syncAdmissionMeta` so a stale Redis meta stops admitting further users.

Order matters: the `FAILED` row is durable **before** compensation and acknowledgement. A crash between them leaves the entry pending; the redelivery repeats the idempotent record and then compensates. Tests: `GroupEventRegistrationConsumerTests.cancelledEventIsFailedCompensatedAndAcknowledged`, `GroupEventRegistrationRecoveryTests.closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated`, `fullAtFulfillmentIsFailedWithReasonFullAndCompensated`, `repeatedFailureRefreshesTheFailedRecordInsteadOfDuplicatingIt`, `compensatingTheSameEntryTwiceReleasesOnlyOnce`, `aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant`, `cancelAndFailureCompensationRaceReleasesExactlyOnce`, `releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter`, `GroupEventSeatStoreTests.releaseWithMissingCounterDoesNotCreateOneOrRemoveUser`.

### Step 9. Pending recovery (`recoverPending`)

```mermaid
flowchart TD
    A["XPENDING summary: total pending (gauge groupevent.stream.pending)"] --> B{"total = 0?"}
    B -- yes --> Z["return"]
    B -- no --> C["XPENDING range, first pending-scan-size entries, any consumer"]
    C --> D["for each entry: required idle = min-idle x min(deliveryCount, max-attempts)"]
    D --> E{"idle >= required?"}
    E -- no --> F["skip: it is still backing off or another consumer is working on it"]
    E -- yes --> G["collect, up to batch-size"]
    G --> H["XCLAIM ids with min-idle (Redis re-checks the base min-idle atomically)"]
    H --> I["handle(record, deliveryCount + 1)"]
```

This is manual `XPENDING` + `XCLAIM`, not `XAUTOCLAIM` (`engineering-decisions.md` D4): the retry delay has to grow with the delivery count, which a single `min-idle` argument cannot express. It recovers entries of a dead consumer, a lost `XREADGROUP` reply (the ambiguous-503 window), a restart (a restarted process has a new consumer name `activity-<uuid>`, and its predecessor's entries are claimed from it), and transient failures. Nuance, stated precisely: the grown threshold is checked by the application against the `XPENDING` idle time; the `XCLAIM` command itself re-checks only the base `min-idle` atomically, which is what stops two consumers from stealing an entry just touched.

Tests: `GroupEventRegistrationRecoveryTests.entryDeliveredToADeadConsumerIsReclaimedAndConfirmed`, `restartedConsumerRecoversWhatThePreviousInstanceLeftPending`, `entryIsNotStolenBeforeItHasBeenIdleForMinIdle`, `retryBackoffGrowsWithTheDeliveryCount`, `transientDatabaseFailureIsRetriedThenSucceeds`, `retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge`, `exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`, `oneFailingEntryDoesNotBlockTheOthers`, `malformedEntryIsDeadLetteredAndNeverBlocksValidOnes`. Scheduled operation end to end: `GroupEventPollerEndToEndTests.scheduledPollerConfirmsAJoinWithoutHelp`.

Defaults (`RegistrationConsumerProperties`, `application.yaml`): `batch-size` 10, `min-idle` 30 s, `max-attempts` 5, `pending-scan-size` 100, `dead-letter-max-length` 10000. Worst case before `PROCESSING_FAILED` is about 5 minutes (30 + 60 + 90 + 120 s of idle between five deliveries).

### Step 10. The status endpoint

`EventRegistrationService.getMyRegistrationStatus`: event must exist (`404` otherwise); then in this order: an active registration row -> its status; the subject in the Redis admitted set -> `QUEUED`; the latest row is `FAILED` -> `FAILED` + `reason`; else `NOT_REGISTERED`. A Redis failure during the admitted-set check is `503 REDIS_ADMISSION_UNAVAILABLE` **without** an `outcome` (a read changes nothing). A caller who already has an active row is answered from PostgreSQL even if Redis is down. Tests: `EventRegistrationGateTests` (`searchReturnsConfirmedRegistrationWithoutAccessingRedis`, `searchReturnsQueuedWhenRedisHasAdmissionButPostgresHasNoRow`, `latestFailedRegistrationIsReportedAsFailedWithItsReason`, `latestCancelledRegistrationIsNotReportedAsFailed`), `GroupEventRegistrationStatusControllerTests.statusShowsOnlyTheCurrentUsersQueuedAdmissionThenConfirmedRegistration`.

### Step 11. Frontend confirmation

After `202`, the machine enters `processing`, which emits the effect `start-poll`. `state/poller.ts` (`createPoller`) with `model/pollSchedule.ts` reads `GET .../registrations/me` at 1.0 s, then waits 1.5, 2.0, ... 5.0 s (`POLL_FIRST_DELAY_MS`, `POLL_STEP_DELAYS_MS`), with a budget of 60 s of *visible* time (`POLL_BUDGET_MS`), paused while the tab is hidden, one read in flight at a time, aborted on stop. A `CONFIRMED` answer moves the machine to `confirmed`; that is the only way the UI says "registered". Section 6 lists the full mapping.

---

## 3. Mechanisms by purpose

### 3.1 Idempotency

| Layer | Mechanism | Test |
|---|---|---|
| Join request | Lua `DUPLICATE` (admitted set); `200` with the existing registration when one exists | `GroupEventSeatStoreTests.duplicateDoesNotTakeAnotherSeat`, `EventRegistrationServiceTests.sameUserJoinEventTwice` |
| Fulfillment | `ALREADY_ACTIVE` pre-check, partial unique index, violation handler | `GroupEventRegistrationConcurrencyTests.sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration` |
| Redelivery | commit-before-`XACK` plus `ALREADY_ACTIVE` -> ack, never release | `commitBeforeAcknowledgeIsHarmlessOnRedelivery` |
| Failure record | refresh the latest `FAILED` row instead of inserting another | `repeatedFailureRefreshesTheFailedRecordInsteadOfDuplicatingIt` |
| Compensation | `XACK` result as token inside `release-and-ack-group-event.lua` | `compensatingTheSameEntryTwiceReleasesOnlyOnce` |
| Cancel of a registration | `UPDATE ... WHERE status = 'CONFIRMED'` returns 0 the second time; release guarded by `SREM` | `EventRegistrationServiceTests.cancellingTwiceDoesNotReleaseTwoSeats`, `concurrentCancelsReleaseExactlyOneSeat` |
| Event cancel | `UPDATE ... WHERE status = 'OPEN'`; an already cancelled event is a success | `GroupEventAdminControllerTests.cancelIsIdempotentAndRepairsAStaleMeta` |

### 3.2 Concurrency protection

| Contention | Serialised by |
|---|---|
| Many people, same event, admission | Redis single-threaded script (`admit-group-event.lua`) |
| Many people, same event, database | the row lock taken by the conditional `UPDATE` on `group_events` + `CHECK (seats_taken <= capacity)` |
| Same person, same event | admitted set (Redis) and the partial unique index (PostgreSQL) |
| Two consumers, same entry | consumer group delivers once; `XCLAIM` min-idle re-check; unique index; `XACK` token |
| Cancel racing a failure compensation | the guarded scripts (`SREM` must remove before `INCR`; `XACK` must acknowledge before releasing) |
| Stale `seats_taken` write from JPA | column is not insertable or updatable from the entity |

### 3.3 Atomicity and transaction boundaries

| Unit | Boundary | Atomic parts |
|---|---|---|
| Admission | one Lua script | `DECR` + `SADD` + `XADD` |
| Fulfillment | one `TransactionTemplate` transaction | insert `PENDING` + `seats_taken + 1` + `CONFIRMED` |
| Failure record | its own transaction (`recordFailure`) | one `FAILED` row |
| Compensation | one Lua script | `XACK` + `SREM` + `INCR` |
| Registration cancel | one transaction, then a Redis script after the commit | `CANCELLED` + `seats_taken - 1`; then `SREM` + `INCR` |
| Event cancel | one transaction, then `syncAdmissionMeta` after the commit | `status = CANCELLED` |

There is **no distributed transaction** between PostgreSQL and Redis. Every cross-store step is ordered so the failure window is covered by a retry or a documented limitation (section 4).

---

## 4. Failure windows and what recovers each

| # | Window | What happens | Recovery | Test |
|---|---|---|---|---|
| F1 | Admission script ran in Redis, the client then timed out | caller gets `503 outcome UNKNOWN` although the user is admitted | the status endpoint reports `QUEUED`, then `CONFIRMED`/`FAILED`; a retried join is `DUPLICATE`; the delivered-but-unprocessed entry is reclaimed by `recoverPending`. The frontend never auto-retries a join: state `unknown`, one automatic status read after 2 s (`RECOVERY_DELAY_MS`) | `GroupEventAmbiguousAdmissionTests.commandExecutedButClientTimedOutIsQueuedThenConfirmed`, `retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits`, `realRedisPauseShowsTheTimedOutAdmissionStillExecutes` (pauses the Redis container through the Docker client), `registration.integration.test.tsx` "503 on join is unknown..." |
| F2 | Admission script rejected (not executed) | `503 SEAT_COUNTER_NOT_READY`, `outcome NOT_EXECUTED` | nothing to repair; join may be retried later | `GroupEventAmbiguousAdmissionTests.missingSeatCounterReportsNotExecuted`, `commandNotExecutedLeavesNotRegistered` |
| F3 | Consumer crashes after `XREADGROUP`, before commit | entry stays in the PEL | reclaimed after the idle threshold by any consumer | `entryDeliveredToADeadConsumerIsReclaimedAndConfirmed`, `restartedConsumerRecoversWhatThePreviousInstanceLeftPending` |
| F4 | Commit succeeded, `XACK` did not happen (crash or Redis error) | entry stays pending; registration exists | redelivery: `fulfill` returns `ALREADY_ACTIVE`, acknowledge only, no release. Even at `max-attempts`, `recordFailure` sees the active row and the entry is acknowledged as a duplicate | `commitBeforeAcknowledgeIsHarmlessOnRedelivery`, `redeliveredEntryOfAConfirmedUserNeverReleasesTheSeat` |
| F5 | PostgreSQL unavailable during fulfillment | exception, no ack | retry with growing idle threshold; after `max-attempts`, `FAILED PROCESSING_FAILED` + DLQ + compensation. If PostgreSQL is *still* down at that point, nothing is acknowledged and the entry stays pending (nothing is lost) | `transientDatabaseFailureIsRetriedThenSucceeds`, `retriesExhaustedFail...`, `exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten` |
| F6 | Business refusal at fulfillment (event cancelled or window closed between admission and processing, `FULL`) | transaction rolled back, `EventRegistrationException` | durable `FAILED` + `reason`, compensation + ack in one script; status shows `FAILED`; the user may join again | `cancelledEventIsFailedCompensatedAndAcknowledged`, `GroupEventRegistrationFailureControllerTests.statusReportsFailedWithReasonAfterAPermanentRejectionAndAllowsAnotherAttempt`, `GroupEventAdminControllerTests.anAdmissionQueuedBeforeTheCancelEndsAsFailedCancelledWithItsSeatReturned` |
| F7 | Poison entry (bad fields) | cannot be parsed | dead-lettered (`reason: MALFORMED_ENTRY`) and acknowledged; does not block others | `malformedEntryIsDeadLetteredAndNeverBlocksValidOnes` |
| F8 | Redis release after a committed cancel of a `CONFIRMED` registration fails | database says cancelled; admitted set and counter still hold the seat | **no automatic repair**: counter one short, metric `groupevent.redis.release.failed`; operator repair with the guarded release | `EventRegistrationGateTests.redisFailureAfterCancelDoesNotChangeCommittedResult`, `cancellationReleasesRedisOnlyAfterPostgresCommit` |
| F9 | Event cancelled by an admin, Redis meta not synchronised | joins are still admitted | refused at fulfillment (`FAILED CANCELLED`, seat returned); the consumer refreshes the meta on that failure; repeating the idempotent admin cancel repairs it | `GroupEventAdminServiceTests.aRedisFailureAfterTheCommitDoesNotHideTheCommittedCancel`, `anAlreadyCancelledEventIsASuccessAndRepairsTheMeta` |
| F10 | Redis meta lost | joins answer `META_MISSING` | meta reloaded from PostgreSQL on the next join (never overwrites a newer meta) | `missingMetaIsLoadedFromPostgresOnTheFirstJoin` |
| F11 | Redis seat counter lost | joins answer `503 SEAT_COUNTER_NOT_READY` | **no automatic repair**: the counter is deliberately never rebuilt from PostgreSQL while admissions may be in flight; an operator procedure does not exist yet | `EventRegistrationGateTests.missingCounterForExistingEventIsUnavailable` |
| F12 | Stream group lost (`NOGROUP`) | read fails | group recreated at `0` and the cycle repeated | `lostStreamGroupIsRecreatedBeforeNextMessage` |

---

## 5. Consistency model and trade-offs

- **Effectively-once business effects, not exactly-once delivery.** Redis Streams with a consumer group give *at-least-once* delivery: an entry can be delivered more than once (F3, F4). The system does not try to prevent redelivery; it makes redelivery harmless (section 3.1). The invariants: at most one active registration per person and event; confirmed registrations never exceed capacity; no seat is released twice; no seat is released for a person who holds a registration.
- **Eventual consistency, bounded.** After `202 QUEUED` the registration appears within about the poller delay (1 s) in the normal case; a database outage extends it to the retry schedule (at least `min-idle`, 30 s by default, then up to about 5 minutes) before `PROCESSING_FAILED`. `registeredCount` in the read APIs is the persisted count and lags a just-admitted request by that delay.
- **Redis is a gate, PostgreSQL is the truth.** An admission can be refused later (F6) and a `FAILED` row records it; a refusal at admission changes nothing. Capacity is enforced twice: by the counter and by `tryReserveSeat` plus the `CHECK` constraint.
- **Fail closed.** Redis unreachable means `503`, never "admit without Redis". An unknown event status in the meta is treated as closed (`admit-group-event.lua`: anything not `OPEN` returns 6).
- **No automatic repair of the Redis counter** (F8, F11): the price of never corrupting a counter during in-flight admissions. Detection is by metric and by comparing `seats_taken` with the counter.
- **Clock.** Admission and fulfillment use the same injected application `Clock`; replicas must be NTP-synchronised, and a disagreement is decided by PostgreSQL at fulfillment (F6).

## 6. Frontend state machine mapping

State is **always derived from the last authoritative backend response**; a request outcome alone never produces `confirmed` (`registrationMachine.ts` header comment). Files: `Project/Frontend/src/features/events/model/registrationMachine.ts` (`transition`, `onJoinResult`, `onReadResult`, `onReadStatus`, `onCancelResult`, `stateOfStatus`, `stateOfFailure`), `state/registrationStore.ts` (effect runner), `state/poller.ts`, `model/pollSchedule.ts`, `api/registration.ts` (result types `JoinResult`, `ReadResult`, `CancelResult`).

| Backend signal | Machine state (`RegistrationState.kind`) | Function | Test (`registrationMachine.test.ts` unless noted) |
|---|---|---|---|
| (initial) | `checking`, one `read` effect (origin `first`) | `initialModel`, `visit` | "starts in checking and requests one read" |
| status `CONFIRMED` | `confirmed` | `stateOfStatus` | `registration.integration.test.tsx` "join -> processing -> confirmed, only after a response says CONFIRMED" |
| join `202`, or status `QUEUED` / `PENDING` | `processing` (+ `start-poll`) | `onJoinResult` `queued`; `stateOfStatus` | "202 QUEUED is processing, never registered"; "never shows 'registered' for a 202 while the status response is held" |
| status `REVIEW` / `WAITLISTED` | `review` / `waitlisted`, no polling | `stateOfStatus` | "starts polling for QUEUED and PENDING only, never for review or waitlisted" |
| status `NOT_REGISTERED` (first read or after cancel) | `not-registered` | `stateOfStatus(.., false)` | |
| `NOT_REGISTERED` after polling a queued request | `not-completed` | `stateOfStatus(.., true)` | "NOT_REGISTERED after a queued request is not-completed, with Try again" |
| status `FAILED` + `FULL`/`NOT_OPEN`/`CLOSED`/`CANCELLED` | `rejected(reason)` | `stateOfFailure` | `registration.integration.test.tsx` FAILED cases |
| status `FAILED` + `EVENT_NOT_FOUND`/`PROCESSING_FAILED` (or an unknown reason, read as `PROCESSING_FAILED`) | `not-completed` | `stateOfFailure`; `readStatusReadBody` in `api/registration.ts` | `registration.test.ts` "a reason this client does not know is the neutral PROCESSING_FAILED" |
| join `409` `FULL`/`NOT_OPEN`/`CLOSED`/`CANCELLED` | `rejected(reason)` | `onJoinResult` `refused` | "offers another join after FULL and NOT_OPEN only" |
| `404 EVENT_NOT_FOUND` (join, status, cancel) | `event-not-found` (+ `forget-id`) | `notFound` | "404 EVENT_NOT_FOUND is event-not-found and forgets the id" |
| join `503` (either code), timeout, network error | `unknown(origin: join)` + one `schedule-recovery` (2 s) read; never a second join | `onJoinResult` `uncertain`, `toUnknown` | `registration.integration.test.tsx` "503 on join is unknown: no failure wording, no Register, one automatic read, no second POST" |
| first status read fails | `status-unavailable` (no Register offered) | `onReadFailed` `first` | "a failed first read is status-unavailable, not unknown, and offers no Register" |
| 3 consecutive failed poll reads (`POLL_FAILURE_LIMIT`) | `unknown(origin: poll, lastKnown: processing)` | `onReadFailed` `poll` | "three consecutive failed reads end in unknown with processing as last known" |
| 60 s budget spent, still `QUEUED` | `processing-delayed`; **Check again** starts a new bounded run | `onReadStatus` `poll-final` | "the final read, still queued, is processing-delayed (never failure)"; "Check again after the budget starts a new bounded poll when still queued" |
| cancel: confirm -> one `DELETE` -> status read | `cancelling-confirm` -> `cancelling` -> decided by the read: `not-registered` (cancelled) or `confirmed` with `notCancelled` | `onCancelResult`, `onReadStatus` | "a 204 alone proves nothing: a status read decides"; "CONFIRMED after the read means the cancel did not apply" |

Rules enforced in the machine and the store: Register is offered only from `not-registered`, `not-completed`, `rejected` with `FULL` or `NOT_OPEN` (`canJoinFrom`); cancel only from `confirmed`; a result arriving in a state that no longer wants it is dropped (`accepted` in `onReadResult`); a join or cancel is never aborted by navigation (store `inFlight`), so a visit that begins while one is in flight shows it as it settles; sign-out ends every store, loop, snapshot and the session list (`endRegistrationSessions`, test `registrationStore.test.ts` "sign-out ends loops, snapshots, the session list, and the stores"). The session list of event ids (`storage/eventSession.ts`, key `outdoor-trip-companion.events`, `sessionStorage`, bound to the subject) exists only so "My events" can show a `QUEUED` request that `registrations/me` does not list yet (`model/myEvents.ts`).

---

## 7. Remaining limitations (copied from the reliability and read-API documents, kept accurate)

- `DELETE .../registrations` of a `QUEUED` admission is a no-op returning `204`; the request later ends `CONFIRMED` or `FAILED` with no leaked seat. The frontend does not offer cancel while processing. (`015-registration-reliability.md` section 7.)
- If the Redis release **after** a committed cancel of a `CONFIRMED` registration fails, the subject stays in the admitted set and the counter is one short until repaired. No reconciler exists.
- A lost Redis seat counter is not rebuilt automatically (`503 SEAT_COUNTER_NOT_READY` until an operator acts; no procedure exists).
- Between a status change in PostgreSQL and `syncAdmissionMeta`, joins are still admitted and then fail at fulfillment (`FAILED`, seat returned).
- A stale redelivery racing a cancel of the same participant within microseconds of the PostgreSQL commit and before the Redis release could re-create a registration; the `NOT_ADMITTED` guard narrows the window but does not close it.
- Retry delay is at least `min-idle` (30 s default), so a request that meets a database outage takes at least that long to resolve.
- Acknowledged entries are never trimmed from `groupevent:registrations`; idle consumer names remain in the group. The dead-letter stream has no consumer or replay tool.
- `registeredCount` is eventually consistent (persisted count, lags `QUEUED`). `GET /registrations/me` excludes `QUEUED` admissions (no row yet).
- Cancelling an event does not cancel, notify or refund its registrations (the registered user sees `eventStatus: CANCELLED` beside `registrationStatus: CONFIRMED`).
- Offset paging on the read APIs can shift rows if events are inserted between two page requests.
- Real-stack end-to-end results are not part of this document: see the final verification report.
