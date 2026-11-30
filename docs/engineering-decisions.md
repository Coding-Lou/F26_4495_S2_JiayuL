# Engineering Decisions: FEATURE-015 Group Events

Decision records for the significant choices behind Group Events (branch `Dev_Capstone_Final`). Each record is written so the owner can explain it in a presentation or interview: the problem, the alternatives, what was chosen and why, the trade-offs and the limitations, plus where the code and tests are.

**How rationale is sourced.** Reasoning is taken from the repository's own documents and code comments (`docs/features/015-registration-reliability.md`, `015-read-api-and-authorization.md`, `015-group-events-api-contract.md`, `015-group-events.md`, `docs/deployment.md`, SQL and Java comments). Where the repository does not say why an alternative was rejected, the record says **"rationale not recorded"** and states only the observable properties of the choice. Statements about how a technology behaves (for example Redis commands) are marked as such and are not claims about what the author decided.

Index:

| Id | Decision |
|---|---|
| D1 | Eligibility in Redis meta + Lua, using the application `Clock` rather than Redis `TIME` |
| D2 | Duplicate check before eligibility |
| D3 | Redis admission is a gate; PostgreSQL decides (conditional `UPDATE`, `CHECK`, partial unique index) |
| D4 | Pending recovery by `XPENDING` + `XCLAIM` with `min-idle * min(delivery, max-attempts)` backoff |
| D5 | Dead-letter stream design |
| D6 | Guarded release + acknowledge in one Lua script (idempotent compensation) |
| D7 | `FAILED` terminal status with `failure_reason` (V3), not deletion of the registration |
| D8 | No blind `INCR`, no counter rebuild, no reconciler |
| D9 | `503` `outcome` semantics and "never auto-retry a join" |
| D10 | Read APIs on PostgreSQL: offset paging, no Redis cache, no new index (measured) |
| D11 | `registeredCount` semantics |
| D12 | Admin-only event creation through a realm-role converter |
| D13 | Admin cancel does not alter existing registrations |
| D14 | `registrations/me` lists persisted rows only; the frontend merges a session list |
| D15 | Production API adapter versus development fixtures |
| D16 | Same-origin edge, so no CORS |
| D17 | Vitest introduced for the frontend |
| D18 | CI scope: test and build only |

---

## D1. Eligibility in Redis meta and Lua, using the application `Clock` rather than Redis `TIME`

**Problem.** A join to a cancelled, closed or not-yet-open event used to be admitted (consuming a seat and a stream entry) and refused only later at fulfillment, leaving a `QUEUED` request that never completed and a leaked seat (recorded in `015-group-events-integration-runbook.md` section 9, resolved by stage 1). Eligibility must be decided at the front door, atomically with the seat decision.

**Alternatives.**
1. Read the event from PostgreSQL on every join and decide in Java. (Rationale for rejecting: not recorded; observable effect: every join, including the thousands that will be refused as full, would hit PostgreSQL.)
2. Keep a small per-event hash in Redis (`groupevent:{id}:meta`: `status`, `opensAt`, `closesAt`) and decide inside the admission script. **Chosen.**
3. Within the script, take "now" from Redis `TIME` (the lead's suggestion, per `015-registration-reliability.md` section 3).

**Chosen.** Option 2 with "now" passed in as `ARGV[3]`, the injected `Clock` (`ClockConfig`: `Clock.systemUTC()`), read by `GroupEventSeatStore.admit`. Boundaries: opens inclusive (`now < opensAt` is `NOT_OPEN`), closes exclusive (`now >= closesAt` is `CLOSED`), the same as `GroupEventRepository.tryReserveSeat`.

**Reasoning (recorded).** The application clock was chosen so that the admission stage and the fulfillment stage compare against the **same** clock and boundaries can be tested with a fixed instant. Millisecond resolution in Redis versus microseconds in PostgreSQL is resolved at fulfillment.

**Trade-offs and limitations.** Replicas must be NTP-synchronised; skew shifts the admission window check by the skew, and a disagreement is decided by PostgreSQL at fulfillment and compensated (a `FAILED` row, seat returned). The meta must be kept in step with PostgreSQL: written at creation (`GroupEventService.create`), rewritten by `syncAdmissionMeta` after an admin cancel, lazily loaded when missing (`load-group-event-meta.lua`, never overwrites), and refreshed by the consumer after a `CANCELLED`/`CLOSED`/`NOT_OPEN` failure. Until synchronised, joins are admitted and then refused at fulfillment.

**Evidence.** `admit-group-event.lua`; `GroupEventAdmissionEligibilityTests` (`openingInstantIsInclusive`, `lastMillisecondBeforeClosingIsStillOpen`, `closingInstantIsExclusiveAndChangesNothing`, `cancelledEventIsRefusedEvenInsideTheWindow`, `unknownStatusFailsClosed`, `missingMetaIsReportedAndChangesNothing`).

---

## D2. Duplicate check before eligibility

**Problem.** If an admitted person presses Register again (a retry after a timeout, a second tab) after the event was cancelled or closed, what should the join answer?

**Alternatives.** Eligibility first (the person would get `409 CANCELLED` while holding an admission), or duplicate first.

**Chosen.** Duplicate first: the script returns `2 DUPLICATE` when the subject is in the admitted set before it looks at status, window or counter. The caller keeps the idempotent answer (`202 QUEUED`, or `200` with the registration), and a confirmed user keeps `200 CONFIRMED`.

**Reasoning (recorded).** The idempotent answer must not change because of something the caller did not do; the fulfillment stage resolves that admission, and the status endpoint reports the outcome. A rejection never changes state.

**Trade-offs.** A person with a pending admission to a since-cancelled event sees `QUEUED` until the consumer turns it into `FAILED / CANCELLED`.

**Evidence.** `GroupEventAdmissionEligibilityTests.alreadyAdmittedParticipantKeepsTheIdempotentAnswerAfterTheEventIsCancelled`; `GroupEventSeatStoreTests.duplicateDoesNotTakeAnotherSeat`, `admittedUserRetryAfterEventFillsIsDuplicate`.

---

## D3. Redis admission is a gate; PostgreSQL decides

**Problem.** Many people press Register for few seats at the same instant. The seat decision must be fast under contention and must never oversell, and the result must be durable.

**Alternatives.** (a) Decide only in PostgreSQL synchronously on every request; (b) decide only in Redis and persist asynchronously with no database check; (c) Redis admission followed by a PostgreSQL conditional claim. The repository does not record why (a) or (b) were rejected. **Chosen: (c).** `015-registration-reliability.md` section 1: "Admission only reserves a place in the queue; Postgres stays authoritative."

**Chosen.** Redis: one Lua script decides duplicate, eligibility, seat and appends the stream entry (D1, D2). PostgreSQL: one transaction in `RegistrationFulfillmentService.fulfill` inserts `PENDING`, claims a seat with `UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = ? AND status = 'OPEN' AND seats_taken < capacity AND registration_opens_at <= ? AND ? < registration_closes_at`, and confirms; the partial unique index `idx_event_registrations` forbids two active rows for one person and event; `CHECK (seats_taken <= capacity)` is a third barrier.

**Reasoning.** Capacity is protected twice by independent mechanisms; a bug or stale Redis cannot oversell, because PostgreSQL refuses (the request ends `FAILED / FULL` with the seat returned). The conditional `UPDATE` is a single read-modify-write, so there is no select-then-update race (PostgreSQL's default `READ COMMITTED` isolation, no override in the code, re-evaluates the `WHERE` after waiting for a concurrent update of the same row).

**Trade-offs.** Two stores must agree; the system accepts eventual consistency between them and repairs by retry and compensation (D4, D6). The user gets `202 QUEUED`, not "registered": the UI and the contract never say registered before the status read says `CONFIRMED`.

**Limitations.** See D8 (counter drift) and `015-registration-technical-design.md` section 7.

**Evidence.** `GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats`; `GroupEventRegistrationConcurrencyTests`; `EventRegistrationServiceTests.concurrentUsersCannotExceedEventCapacity`; `GroupEventServiceTests.secondClaimOnTheLastSeatChangesNothing`; `EventRegistrationRepositoryTests.uniqueEventRegistrationTest`.

---

## D4. Pending recovery by `XPENDING` + `XCLAIM` with growing idle backoff

**Problem.** Redis Streams delivers an entry to one consumer and keeps it in the Pending Entries List until `XACK`. If the consumer crashes, the reply is lost, or the database is down, the entry would stay pending forever. Failed attempts must also not be hammered in a tight loop.

**Alternatives.** `XAUTOCLAIM` (a single Redis command that scans and claims entries idle for at least one `min-idle`); a separate retry queue or delayed set; leaving recovery to operators. The repository does not record why these were not chosen. A fact about Redis (not a recorded decision): `XAUTOCLAIM` takes one `min-idle` for all entries, so a per-entry threshold that depends on the delivery count needs the application to inspect `XPENDING` data anyway.

**Chosen.** `GroupEventRegistrationConsumer.recoverPending`: `XPENDING` summary (feeds the gauge `groupevent.stream.pending`); if non-zero, `XPENDING` range of the first `pending-scan-size` entries (any consumer); select those idle for at least `min-idle * min(deliveryCount, max-attempts)`, up to `batch-size`; `XCLAIM` them with `min-idle` (Redis re-checks the base idle atomically) and handle them with `delivery = deliveryCount + 1`. Each poll runs `recoverPending` first, then `readNew`.

**Reasoning (recorded in code comments).** The grown requirement "spaces retries out (linear backoff without busy loops)", capped at `max-attempts` factors; `min-idle` "must exceed the longest normal processing time of one entry (one short Postgres transaction), otherwise a healthy consumer would be robbed of the entry it is still processing". `XCLAIM`'s atomic idle re-check stops an entry another consumer just touched from being stolen.

**Trade-offs.** A request that meets a database outage takes at least `min-idle` (30 s default) to retry; worst case before `PROCESSING_FAILED` is about 5 minutes (30 + 60 + 90 + 120 s) with defaults. Pending scanning is bounded by `pending-scan-size` (100), so under extreme backlog older entries are inspected first.

**Evidence.** `GroupEventRegistrationRecoveryTests` (`entryDeliveredToADeadConsumerIsReclaimedAndConfirmed`, `restartedConsumerRecoversWhatThePreviousInstanceLeftPending`, `entryIsNotStolenBeforeItHasBeenIdleForMinIdle`, `retryBackoffGrowsWithTheDeliveryCount`, `transientDatabaseFailureIsRetriedThenSucceeds`); `RegistrationConsumerProperties`; `application.yaml` (`activity.registration.consumer`).

---

## D5. Dead-letter stream design

**Problem.** An entry that can never be processed (malformed fields) or fails infrastructure processing `max-attempts` times must not block the group or be retried forever, and must not be silently dropped.

**Alternatives.** Drop and log; keep it pending forever; park it in a database table. Rationale not recorded for the alternatives.

**Chosen.** A second stream `groupevent:registrations:dlq`, approximately capped (`XAddOptions.maxlen(dead-letter-max-length)`, 10000). Fields: `streamEntryId`, `eventId`, `subjectFingerprint`, `attempts`, `lastErrorClass`, `reason`, `deadLetteredAt` (malformed entries carry `streamEntryId`, `attempts`, `reason: MALFORMED_ENTRY`, `deadLetteredAt`). For an exhausted valid entry the order is: durable `FAILED / PROCESSING_FAILED` row, DLQ entry, then compensation + `XACK` in one script. A malformed entry is dead-lettered and acknowledged. If the database or Redis is still down when finalising, the entry stays pending (nothing is lost).

**Reasoning (recorded).** Logs and the DLQ never contain the raw subject (a 12-hex-character SHA-256 prefix, `SubjectFingerprint.of`) or exception text, only the exception class name; exception messages "can contain participant subjects or JDBC parameters" (`GroupEventRegistrationPoller`).

**Trade-offs and limitations.** The DLQ has no consumer, replay tool or alert in the repository. By reading the code (not covered by a test I could find): the DLQ entry is written before the release + acknowledge script, so if that script fails and the entry is finalised again on a later poll, a second DLQ entry for the same stream entry can be written. The DLQ is capped approximately, so very old dead letters are eventually trimmed.

**Evidence.** `retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge`, `malformedEntryIsDeadLetteredAndNeverBlocksValidOnes`, `exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`, `logsNeverContainTheRawSubjectOrExceptionText`.

---

## D6. Guarded release + acknowledge in one Lua script

**Problem.** When a request is permanently refused after admission, the seat taken in Redis must be returned and the stream entry acknowledged. With separate commands, a crash between them either leaks the seat (acknowledged, not released) or double-releases it on redelivery (released, not acknowledged, released again). Redelivered or concurrently processed entries must never release twice, and a stale entry must never release a later admission of the same person.

**Alternatives.** `XACK` then release as two commands; release then `XACK`; `INCR` unconditionally. Each leaves a window or can over-count (rationale for rejection: not recorded; the windows are inherent to two commands).

**Chosen.** `release-and-ack-group-event.lua`: `XACK` first; if it acknowledged nothing, return 0 (already handled: release nothing); otherwise `SREM` the subject from the admitted set and only if it was a member `INCR` the counter; a missing counter is never created. The `XACK` result is the **idempotency token**. The cancel-of-a-confirmed-registration path uses `release-group-event.lua` (`SREM` before `INCR`, only if removed) after the PostgreSQL commit.

**Reasoning (recorded).** No crash window between compensation and acknowledgement; no double release for redelivered or concurrent entries; a stale entry cannot release a later admission because that admission has a different, unacknowledged entry id.

**Trade-offs.** The compensation is tied to a stream entry id, so it can only be used for the failure path; the cancel path needs its own guard and has a residual failure window (D8).

**Evidence.** `compensatingTheSameEntryTwiceReleasesOnlyOnce`, `aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant`, `cancelAndFailureCompensationRaceReleasesExactlyOnce`, `releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter`; `GroupEventSeatStoreTests.releasingTwiceRestoresOnlyOneSeat`, `releasingUserNotInSetDoesNotChangeCounter`.

---

## D7. `FAILED` terminal status with `failure_reason` (V3), not deleting the registration

**Problem.** A queued request that is permanently refused (cancelled, closed, not open, full, processing failed) needs a visible, durable end. Before stage 1 it stayed `QUEUED` indefinitely and leaked a seat.

**Alternatives.** (a) Delete the `PENDING` row and report `NOT_REGISTERED`; (b) keep it `PENDING`; (c) a durable `FAILED` row with a machine-readable `failure_reason`. The repository records (c) and its effect; why (a) was not chosen is **not recorded**. Observable consequence of (a): after compensation the user is neither in the admitted set nor in the table, so the status endpoint could only say `NOT_REGISTERED`, indistinguishable from "never tried".

**Chosen.** (c). `V3__registration_failure_reason.sql` adds `failure_reason` with `CHECK (failure_reason IS NULL OR status = 'FAILED')` and an index for the latest-row lookup. `RegistrationFulfillmentService.recordFailure` writes (or refreshes in place) a `FAILED` row, never for `EVENT_NOT_FOUND` (foreign key), never when an active registration exists. The status endpoint answers active row, `QUEUED`, latest-row-`FAILED` with `reason`, then `NOT_REGISTERED`. The reason is a code, never exception text.

**Reasoning.** `FAILED` is excluded from the partial unique index, so the person can join again; the frontend can show a specific message (`rejected(reason)`) or the neutral "couldn't complete" (`not-completed`). "A queued request now always ends in `CONFIRMED` or `FAILED`" (contract section 3).

**Trade-offs.** History rows accumulate (several rows per person and event are possible and are all returned by `registrations/me`, newest first). Status code `FAILED` appears in `registrations/me` as `registrationStatus: FAILED`; the frontend renders it as "Not completed" and picks the active row.

**Evidence.** `EventRegistrationRepositoryTests.failedRegistrationStoresItsReasonAndIsNotActive`, `latestRegistrationIsTheNewestRow`, `failureReasonIsRejectedOnAnyStatusButFailed`; `GroupEventRegistrationFailureControllerTests.statusReportsFailedWithReasonAfterAPermanentRejectionAndAllowsAnotherAttempt`; frontend `registrationMachine.ts` `stateOfFailure`.

---

## D8. No blind `INCR`, no counter rebuild, no reconciler

**Problem.** Redis can drift from PostgreSQL (a release that never ran, data loss). A tempting fix is to recompute the counter from the database or to `INCR` on every cancel.

**Alternatives.** Blind `INCR` on cancel; periodic reconciler that resets the counter to `capacity - seats_taken`; no repair. Chosen: none of the first two.

**Reasoning (recorded).** "The counter is never reset from Postgres (in-flight admissions make that unsafe)": a rebuilt value would not count admissions that have taken a Redis seat but are not yet in PostgreSQL. A blind `INCR` could create a counter that was lost or raise it above what was taken. All releases are therefore guarded (`SREM` must remove the subject first, `XACK` must acknowledge first). "An admission and its stream entry are written by one script, so 'admitted without an entry' cannot occur", so a reconciler for abandoned admissions has nothing to do: every entry ends confirmed, failed with compensation, or dead-lettered with compensation, and unfinished entries are retried indefinitely from the pending list.

**Limitations (documented, not hidden).** (1) If the Redis release after a committed cancel of a `CONFIRMED` registration fails, the counter is one short until repaired with the guarded release (metric `groupevent.redis.release.failed`). (2) A lost seat counter makes joins answer `503 SEAT_COUNTER_NOT_READY`; no automatic rebuild and no operator procedure exist yet (`docs/deployment.md` section 5). Both are listed in `docs/architecture.md` section 12.

**Evidence.** `EventRegistrationGateTests.redisFailureAfterCancelDoesNotChangeCommittedResult`; `GroupEventSeatStoreTests.missingCounterIsNotReadyAndIsNotCreated`, `releaseWithMissingCounterDoesNotCreateOneOrRemoveUser`.

---

## D9. `503` `outcome` semantics and "never auto-retry a join"

**Problem.** The admission script may run in Redis and then the client gives up (timeout, connection lost). The caller sees a 503 although the person is admitted. A naive retry or a "failed" message would be wrong either way.

**Alternatives.** Return 500; return 503 without detail; return 503 with an `outcome`; retry the admission server-side. The repository records the chosen design; rejection of the others is not recorded.

**Chosen.** `EventRegistrationService.admit` maps `RedisConnectionFailureException | QueryTimeoutException` to `RedisAdmissionUnavailableException`, whose outcome for a join is `UNKNOWN` (the command may have executed). A script rejection of the "counter missing" kind is `SeatCounterNotReadyException`, outcome `NOT_EXECUTED`. `GroupEventExceptionHandler` returns `503` with `code` (`REDIS_ADMISSION_UNAVAILABLE` or `SEAT_COUNTER_NOT_READY`), property `outcome`, and `Retry-After: 2`. A status read that fails has no `outcome` (nothing can have changed). The system fails closed: no admission without Redis.

Frontend (spec decisions D10, D11 in `015-group-events.md`): every `503`, timeout or network error on a join is the state `unknown`; the UI does one automatic **status** read after 2 s (`RECOVERY_DELAY_MS`), then offers **Check status**; Register is offered again only after a status read has succeeded; the join is never repeated automatically and is never aborted by navigation (an abort would make its outcome ambiguous). The client deliberately **ignores** `outcome` for state: both values are uncertain to the UI (documented in `api/registration.ts`).

**Reasoning.** The status endpoint is the single source of truth, and a retried join is idempotent (`DUPLICATE`), so recovery is safe even if the user presses Register again; an entry delivered but never processed is reclaimed by `recoverPending` (D4).

**Trade-offs.** A user may wait up to the retry schedule for an answer after a Redis outage. The `Retry-After` is advisory (the UI does not use it for joins).

**Evidence.** `GroupEventAmbiguousAdmissionTests` (`unknownOutcomeIsReportedWithRetryAfter`, `commandExecutedButClientTimedOutIsQueuedThenConfirmed`, `commandNotExecutedLeavesNotRegistered`, `retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits`, `statusReadFailureReportsNoJoinOutcome`, `missingSeatCounterReportsNotExecuted`, `realRedisPauseShowsTheTimedOutAdmissionStillExecutes`); `registration.integration.test.tsx` "503 on join is unknown: no failure wording, no Register, one automatic read, no second POST".

---

## D10. Read APIs on PostgreSQL: offset paging, no Redis cache, no new index (measured)

**Problem.** The frontend needs an event list, an event detail and "my registrations".

**Alternatives.** Cache lists in Redis; keyset (cursor) paging; add indexes for the list; derive reads from Redis. Chosen: none of those.

**Chosen.** `GroupEventQueryService` in read-only transactions, database only; three JPQL queries per list with the order fixed in the query text so a request cannot change it; Spring Data `Page` (offset); parameters parsed as text (`ReadQueries`) so every invalid value is `400 VALIDATION_ERROR` with `errors[]`, never clamped. "My registrations" is one constructor-expression join, constant statements per page.

**Reasoning (recorded, with the measurement in `015-read-api-and-authorization.md` section 2).** On a scratch PostgreSQL 17 with 40,000 events and 40,000 registrations the unindexed event list took about 5.6 ms (upcoming) and 5.9 ms (past, offset 100); a trial index on `(starts_at, id)` gave about 2.5 ms but still read and discarded every already-ended row for the upcoming scope, so its benefit shrinks as past events accumulate; "my registrations" used the existing participant index, about 0.2 ms. A realistic catalog (tens to hundreds of events) is far below the measured size, so no V4 migration was added. No Redis cache: the read path then does not depend on Redis (an event can be listed while Redis is down) and has no invalidation problem.

**Trade-offs.** Offset paging can shift rows if events are inserted between two page requests; no text search or date-range filter; no organizer view.

**Evidence.** `GroupEventReadApiTests` (including `theEventListUsesAConstantNumberOfStatements`, `myRegistrationsUseAConstantNumberOfStatementsWhateverThePageHolds`, `everyInvalidParameterIsReportedTogether`, `pagesAreSortedByTheContractOrderNotByTheCaller`), `GroupEventQueryServiceTests`.

---

## D11. `registeredCount` semantics

**Problem.** What number should the event list and detail show next to the capacity?

**Alternatives.** The Redis remaining-seat counter (includes queued admissions, can be briefly wrong after a failed admission is compensated); the persisted count.

**Chosen.** `registeredCount` = the persisted `seats_taken` (confirmed seats). It is not the Redis counter and includes no queued admissions (`GroupEventSummary` Javadoc; contract section 2).

**Reasoning.** It keeps the read path database-only (D10) and is the number backed by the authoritative store. (Why the Redis counter was not exposed: rationale not recorded beyond this.)

**Trade-offs.** It lags a just-admitted request by the consumer delay (about 1 s) and is never "live seats left". The frontend states this: the count is never presented as live availability and a full event still offers Register with an honest hint; the server's `409` is the authority (spec D12).

**Evidence.** `GroupEventReadApiTests.itemsCarryTheContractFieldsAndNoParticipantOrOrganizerData`; frontend `events.screens.integration.test.tsx` "a full event still offers Register, with an honest hint".

---

## D12. Admin-only event creation through a realm-role converter

**Problem.** Anyone with a token could create events (the original endpoint). Creating and cancelling events must be restricted to organizers without building a user-management system.

**Alternatives.** OAuth scopes; Keycloak client roles; a separate admin service; method-level security annotations. Rationale for rejecting these: not recorded. **Chosen:** a Keycloak **realm role** `event-admin` mapped to a Spring authority and enforced by URL rules.

**Chosen.** `KeycloakRealmRolesConverter` turns `realm_access.roles` into `ROLE_<role>` (keeping the default `SCOPE_*` authorities); absent or malformed claims give no role and never an error; only realm roles count (a `scope`, a `resource_access` client role, or a top-level `roles` claim does not). `SecurityConfig`: `POST /api/group-events` and `POST /api/group-events/*/cancel` need `hasRole(adminRole)`; the role name is configurable (`activity.security.admin-role`, env `ACTIVITY_ADMIN_ROLE`, default `event-admin`). `RestAccessDeniedHandler` answers `403` with a generic `ProblemDetail` (`code: FORBIDDEN`) that names neither the role nor the subject. Authorization runs in the filter chain before any controller code.

**Reasoning (recorded).** A non-admin gets `403` for a cancel of any id, existing or not, so ids cannot be probed. Creation records the admin's `sub` as organizer. Regular users have no write access to events.

**Trade-offs and limitations.** The role must exist in Keycloak and be assigned to admins; the repository's realm file for the Local Demo defines it (`demo-admin`), a production realm export does not exist. The product has no create form, so events are created through the API or the demo seed.

**Evidence.** `GroupEventAdminControllerTests` (`createByAnOrdinaryUserIs403WithAGenericProblem`, `createWithOtherRolesOrMalformedRoleClaimsIs403`, `aRoleOnlyInAResourceClaimOrScopeDoesNotGrantAdmin`, `cancelByAnOrdinaryUserIs403AndChangesNothing`, `thereIsNoEditOrDeleteOfAnEventForAnyone`), `KeycloakRealmRolesConverterTests`, `AdminRoleConfigurationTests.theConfiguredRoleReplacesTheDefault`.

---

## D13. Admin cancel does not alter existing registrations

**Problem.** When an admin cancels an event, what should happen to people already registered or queued?

**Alternatives.** Cancel all registrations and return seats; leave them. Chosen: leave `CONFIRMED` registrations untouched.

**Chosen.** `GroupEventAdminService.cancel`: one transaction `UPDATE ... WHERE status = 'OPEN'` (already cancelled is a success; `COMPLETED` is `409 CLOSED`; unknown is `404`), then **after the commit** `syncAdmissionMeta` so joins are refused at admission. A Redis failure after the commit does not hide the committed cancel (the call still returns `204`, counter `groupevent.admission.meta.sync.failed`); repeating the idempotent call repairs the meta. `CONFIRMED` rows, `seats_taken`, the Redis counter and admitted set are unchanged; a registered user still sees `registrationStatus: CONFIRMED` beside `eventStatus: CANCELLED` and may still withdraw. Queued admissions end `FAILED / CANCELLED` with the seat returned, as before.

**Reasoning (recorded).** "The UI decides how to present that" (`015-read-api-and-authorization.md` section 3). A mass cancellation or notification is out of scope. (Further rationale: not recorded.)

**Trade-offs and limitations.** No mass cancellation, no notification, no refund concept; between the commit and the meta synchronisation, joins can still be admitted and are refused at fulfillment.

**Evidence.** `GroupEventAdminControllerTests.confirmedRegistrationsAreLeftAsTheyAre`, `anAdmissionQueuedBeforeTheCancelEndsAsFailedCancelledWithItsSeatReturned`, `cancelIsIdempotentAndRepairsAStaleMeta`; `GroupEventAdminServiceTests.theMetaIsSynchronisedOnlyAfterTheCommit`, `aRedisFailureAfterTheCommitDoesNotHideTheCommittedCancel`.

---

## D14. `registrations/me` lists persisted rows only; the frontend merges a session list

**Problem.** "My events" must show a request that was just made. A `QUEUED` admission exists only in Redis; the list endpoint reads PostgreSQL only (D10).

**Alternatives.** Include Redis admissions in the list endpoint (couples the read path to Redis); show only persisted rows (a just-made request would be invisible for about a second); merge on the client.

**Chosen.** The endpoint lists persisted registrations of the token's subject only (`EventRegistrationRepository.findMine*`), several rows per event possible, newest first. The frontend (`model/myEvents.ts`) merges them with ids this user opened or joined in this tab (`storage/eventSession.ts`: `sessionStorage` key `outdoor-trip-companion.events`, `{ v, owner, ids }`, at most 20, bound to the subject, cleared on sign-out; no token, status or title is stored), reading those events' status with three requests at a time; the persisted record wins; a stored event that cannot be read shows "Status unavailable" and is never hidden. The active row per event is the one shown.

**Reasoning (recorded in spec 015 D8, D14).** My events must be honest about what the API cannot list, and never hide an event whose state could not be read.

**Trade-offs.** Registrations made elsewhere and still `QUEUED` are not visible until persisted; at most 20 session ids are read.

**Evidence.** `GroupEventReadApiTests.severalRowsForOneEventAreAllReturnedNewestRegistrationFirst`; frontend `events.screens.integration.test.tsx` ("merges a queued request from this session with the persisted list; the persisted record wins", "never reads more than the 20 stored ids, three at a time, in list order", "ignores another owner's stored list"), `myEvents.test.ts`, `eventSession.test.ts`.

---

## D15. Production API adapter versus development fixtures

**Problem.** The frontend was built while the read endpoints did not exist, so it needed event facts from somewhere, without ever letting fake data reach production or the registration layer.

**Alternatives.** Mock the network in the app; build the UI after the API; an adapter interface with two implementations. **Chosen:** one adapter interface (`EventReads` in `adapters/eventReads.ts`).

**Chosen.** Production = `apiEventReads` (the three real read endpoints; every failure is `EventReadsFailed`, an error state with Try again, never an empty list or fixtures). Development fixtures exist only when `import.meta.env.DEV` **and** `VITE_GROUP_EVENTS_FIXTURES === "true"`, loaded by a dynamic import inside that branch so the fixture module and its strings are absent from the production bundle (`selectEventReads`; a grep of `dist` was recorded as verified in `FRONTEND_CONTEXT.md`). Join, status and cancel always call the real backend in every mode (spec D4); the adapter supplies facts only, never live registration status.

**Reasoning (recorded).** Frontend work could proceed against the contract; the fail-closed rule (never fabricate data) is kept by making fixtures impossible in production.

**Trade-offs.** The fixture adapter is extra code to maintain until removed (still present at the time of writing).

**Evidence.** `adapters/eventReads.test.ts`, `adapters/apiEventReads.test.ts` ("what the adapter never does"), `events.screens.integration.test.tsx` ("/events with development fixtures").

---

## D16. Same-origin edge, so no CORS

**Problem.** Browsers call several services. Enabling CORS on each (and getting wildcard origins wrong) is a security and maintenance risk; `api-gateway` is an empty shell.

**Alternatives.** CORS on every service; a real gateway with CORS; a same-origin reverse proxy. **Chosen:** same-origin path routing (`docs/deployment.md` section 6: "the browser and the API share one origin ... no service enables CORS and none must be opened (no wildcard origins)").

**Chosen.** The Vite dev proxy (`vite.config.ts`), the Local Demo nginx edge (`deploy/local-demo/edge/nginx.conf`) and the Kubernetes `HTTPRoute` for activity-service (`Project/k8s/activity-route.yaml`) implement the same prefix table (`docs/architecture.md` section 4); every other `/api/` path is `404`; `/actuator/**` is never routed. Services validate JWTs themselves, so the edge needs no authentication.

**Trade-offs.** A deployment must provide such an edge; moving the API to another origin would be a design change that needs its own decision. Only trail-service has a development CORS origin (`http://localhost:5173`), irrelevant behind the edge.

**Limitations.** There is no production edge and no Kubernetes routes for the other services in the repository.

---

## D17. Vitest introduced for the frontend

**Problem.** The registration state machine, poller and screens contain the subtle behavior of this feature (never show "registered" for a `202`; never retry a join; bounded polling that pauses when hidden). `CLAUDE.md` still states "There is no test runner" for the earlier features.

**Alternatives.** Manual QA only; Playwright end-to-end only; a unit and component test runner. The repository does not record why this runner was picked; its configuration comment records how it was kept out of production.

**Chosen.** Vitest with jsdom and Testing Library (`Project/Frontend/vitest.config.ts`, `tsconfig.test.json`, `src/test/setup.ts`), `npm test` = `vitest run`. The configuration is separate from `vite.config.ts` "so that nothing of it, and none of the test setup, can reach the production build". The state machine is a pure function (`transition`), so it is tested without a DOM; integration tests render the real screens against a mocked network.

**Trade-offs and limitations.** `FRONTEND_CONTEXT.md` states the boundary: mocked-network tests do not prove real-backend behavior; the real-stack API harness is `Project/Frontend/e2e/group-events/` (see the final verification report for results). Not verified: real screen readers, Safari, phones.

**Evidence.** `registrationMachine.test.ts`, `pollSchedule.test.ts`, `poller.test.ts`, `registrationStore.test.ts`, `registration.test.ts`, `apiEventReads.test.ts`, `registration.integration.test.tsx`, `events.screens.integration.test.tsx`.

---

## D18. CI scope: test and build only

**Problem.** Run the tests on every change without secrets, a registry or a deployment target (none exist in the repository).

**Chosen.** `.github/workflows/ci.yml` (header: "Continuous integration: test and build only. No secrets, no registry login, no image push, no deployment"): backend `mvn -B -ntp test` for all modules (a PostGIS service container with throwaway CI-only credentials for trail-service; the other modules, activity-service included, start their own PostgreSQL and Redis with Testcontainers on the runner's Docker); frontend `npm ci`, `npx tsc -b`, lint, test, build, `npm audit --omit=dev --audit-level=high`; Docker build-only of `activity-service` and the frontend.

**Reasoning (recorded).** No registry or account is part of the repository, so a push or deploy step would have nothing to point at; building the images proves the Dockerfiles.

**Limitations.** The workflow file is untracked in the working tree at the time of writing and `docs/deployment.md` states it has not been executed on GitHub yet; it does not run the real-stack harness, the Local Demo, or any deployment; the Docker-build job covers only two of the seven images.
