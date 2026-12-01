# Group Event Read Path: Four-Layer Cache, Single-Flight and Version Fencing

This document explains **what is actually implemented** on the `Dev_MultiLayer_Cache` branch. Every section points to real classes, Lua scripts, SQL, tests and configuration. Anything that is not implemented is explicitly marked "not implemented". Performance numbers are not written by hand here: they come from experiments really recorded in `perf-lab/recorded/` (see section 22).

> Scope: only the **Group Event detail (`GET /api/group-events/{id}`)** goes through the four-layer cache. The registration (admission) write path is **completely unchanged**: Redis Lua admission, Redis Streams, idempotency, compensation and the DLQ remain authoritative, and the cache never takes part in deciding "can this user register".

## 0. The big picture

```mermaid
flowchart LR
  C[HTTP GET /api/group-events/id] --> L0[L0 Request scope<br/>RequestScopedCache]
  L0 -->|miss| L1[L1 Caffeine<br/>CaffeineEventCache]
  L1 -->|miss| SF[Local single-flight<br/>LocalSingleFlight]
  SF --> L2[L2 Redis<br/>RedisReadCache]
  L2 -->|hit| L1
  L2 -.->|Redis unavailable: bounded fallback<br/>no fence, no L2 write| L3
  L2 -->|miss| LK[Distributed lock<br/>SET NX PX + token]
  LK --> L3[(L3 PostgreSQL<br/>EventOriginLoader<br/>bulkhead 8)]
  L3 --> F{{Version fence<br/>rc-populate.lua}}
  F -->|STORED| L2
  F -->|STORED| L1
  F -.->|STALE_VERSION: do NOT fill L1| X[retry, bounded]
```

Write side:

```mermaid
flowchart LR
  W[UPDATE group_events ...] --> T1[trigger: revision + 1<br/>V4 migration]
  T1 --> T2[trigger: INSERT outbox row<br/>same transaction]
  T2 --> R[CacheInvalidationRelay<br/>poll 200 ms, FOR UPDATE SKIP LOCKED]
  R --> I[rc-invalidate.lua<br/>fence up, older entry deleted]
  R --> P[Redis pub/sub]
  R --> LOCAL[this JVM's L1]
  P --> S[CacheInvalidationSubscriber<br/>on every instance]
  S --> L1x[their L1]
  SW[L1Reconciler sweep 3 s] -.->|heals a lost message| L1x
```

Key files:

| Purpose | File |
|---|---|
| Orchestrates the four layers | `activity/readcache/EventDetailCache.java` |
| L0 | `RequestScopedCache.java` |
| L1 | `CaffeineEventCache.java` |
| L2 + lock + Lua | `RedisReadCache.java`, `resources/redis/readcache/rc-*.lua` |
| L3 | `EventOriginLoader.java` |
| local single-flight | `LocalSingleFlight.java` |
| revision + outbox | `resources/db/migration/V4__event_revision_and_cache_outbox.sql` |
| invalidation | `CacheInvalidationRelay.java`, `CacheInvalidationSubscriber.java`, `L1Reconciler.java` |
| Seat count (volatile field) | `SeatCountCache.java` |
| Configuration | `ReadCacheProperties.java` (`activity.read-cache.*`) |
| Metrics | `ReadCacheMetrics.java` |
| Experiment switches (lab only) | `CacheLabControls.java`, `perflab/CacheLabController.java` |
| Integration point | `service/GroupEventQueryService.get(UUID)` |

## 1. Why a four-layer read path

Registration for a Group Event is a **write hot spot**: many people compete for seats at the same time. That path is already solved with atomic Redis Lua admission. But during a ticket rush there is also a **read hot spot**: everyone keeps refreshing the same event detail page. If every read queried PostgreSQL:

- the database connection pool (Hikari default 10) would be filled by read-only requests, **and the registration transaction uses the same pool**;
- event details almost never change, so every read is repeated work;
- at the moment a cache entry expires, all requests go to the origin at once: **cache stampede**.

So the read path must do two things: **most reads must not touch PostgreSQL**, and **when the cache is invalidated only one request goes to the origin**. At the same time it must not break correctness: stale data in the cache must never be used as the basis for "can this user register right now".

## 2. L0: Request-scoped cache

`RequestScopedCache.memoize(Key, Supplier)`. State lives in Spring's request attributes (`RequestContextHolder`), so its lifetime is exactly one HTTP request and it is cleaned up by the container (not by us): there is no `ThreadLocal` of our own, so nothing leaks on reused Tomcat threads (the test `stateIsReleasedWhenTheRequestCompletes` verifies this by triggering `requestCompleted()`).

- At most 64 keys per request (`MAX_ENTRIES`); values must be immutable.
- If the loader throws: **nothing is cached**, the exception propagates unchanged, and later reads in the same request are not poisoned.
- A "does not exist" result is remembered (using an internal `ABSENT` sentinel).
- Outside a request (scheduler threads, plain unit tests): no memoization, the loader is called directly.

**Honest limitation**: `GET /api/group-events/{id}` reads the event only once per request, so in production L0 will almost never hit. We did **not** read twice in the endpoint just to manufacture hits. The value of L0 is demonstrated by `RequestScopedCacheTests` (9 tests: same key loads once, different keys are independent, different requests/users do not share, errors do not poison, release at request end, bounded). If an endpoint that combines several resources is added later (for example detail plus some derived fields of the same event), L0 will take effect directly.

> Pitfall record: Spring's `ServletTestExecutionListener` gives the test thread a request that is "valid for the whole test", so L0 memoized every read in the whole test. That is why `AbstractReadCacheTest` calls `resetRequestAttributes()` in `@BeforeEach`. This actually shows that L0 works correctly.

## 3. L1: Caffeine

`CaffeineEventCache`, one per JVM.

- At most 5000 entries (`l1.max-size`), `expireAfter(Expiry)`: positive 15 s (`l1.ttl`), negative 3 s (`l1.negative-ttl`).
- `recordStats()` + Micrometer `CaffeineCacheMetrics` (`cache_size`, `cache_evictions_total`, `cache_gets_total{cache="otc_event_detail_l1"}`).
- No `refreshAfterWrite`: automatic refresh would introduce the problem of "a stale asynchronous completion overwriting a newer value", and nothing here needs it.
- A `Ticker` can be injected: tests advance time with a fake ticker instead of sleeping for 15 seconds.

### Version-aware population (the most important part of L1)

Besides the entries, L1 also keeps a **watermark** per event = the highest revision this JVM has seen. Both mutating operations run inside `ConcurrentMap.compute` for the same key, so they are totally ordered per key:

```java
putIfNewer(envelope):   // inside entries.compute(id, ...)
  if (envelope.revision < watermark) return old;      // stale rebuild result: discard
  if (old != null && old.revision > envelope.revision) return old;   // never go backwards
  watermark = max(watermark, envelope.revision); return envelope;

invalidate(id, revision):   // also inside compute
  watermark = max(watermark, revision);               // raise the watermark first
  if (old != null && old.revision < revision) remove; // then delete the old entry
```

The order matters: raise the watermark first, then delete. A rebuild that started before an invalidation and finishes after it is blocked by the watermark, so it **cannot write a stale version back into L1**. `concurrentInvalidationAndPopulationNeverLeaveAnEntryBelowTheWatermark` runs 2000 concurrent rounds (a barrier synchronizes populate and invalidate) and asserts in every round that "the entry is not below the watermark".

The watermark is kept for 10 minutes (`l1.watermark-retention`). Assumption: one rebuild takes far less than 10 minutes (Redis command timeout 300 ms, query timeout 3 s, bulkhead wait 3 s). Beyond that time, the only remaining protection is the TTL.

## 4. L2: Redis cache-aside

`RedisReadCache`, with keys under the `otc:read-cache:v1:` namespace, **completely disjoint** from the admission `groupevent:*` keys (`readCacheKeysAreDisjointFromTheAdmissionKeys`):

```
otc:read-cache:v1:event:{<id>}:data    hash {v = revision, b = envelope JSON}   has TTL
otc:read-cache:v1:event:{<id>}:fence   string  highest known valid revision     revision >= 1: no TTL; revision 0 (event does not exist): has TTL
otc:read-cache:v1:event:{<id>}:lock    string  ownership token of the rebuild lock   lease
otc:read-cache:v1:invalidate           pub/sub channel  "id|revision|commitMillis"
```

`{<id>}` is a Redis Cluster hash tag: the three keys of one event are in the same slot, so the Lua scripts remain legal on a cluster. The `v1` in the namespace is a schema version: an incompatible deployment changes it to `v2` and never reads the old format.

- **TTL + jitter**: positive 180 s +/- 20 % (`l2.ttl`, `l2.ttl-jitter`), negative 10 s. Jitter prevents a cache avalanche (a batch of entries created at the same time all expiring at the same time). Verified by the `jitteredTtlMillis` unit test and by reading the `PTTL` of 40 entries in a real Redis (`thePositiveTtlIsJitteredWithinTheConfiguredBounds`).
- **Dedicated connection**: `RedisReadCache` builds its own `LettuceConnectionFactory`: `commandTimeout=300ms`, `connectTimeout=500ms`, `DisconnectedBehavior.REJECT_COMMANDS`. The admission path keeps using its original connection with the 2 s timeout, and the two **do not affect each other**.
- **Circuit breaker**: after 3 consecutive failures, Redis is skipped directly for 2 seconds (`circuitOpen`), so that not every request waits for a timeout (retry storm). Test: `anUnreachableRedisFailsFastAndTheCircuitOpensAfterRepeatedFailures`.
- **Redis errors never reach the user**: every Redis failure becomes `CacheRedisUnavailableException` and are **never** thrown to the user as an HTTP error.

## 5. L3: PostgreSQL origin

`EventOriginLoader.loadDetail`: one parameterized SQL statement, DTO projection (no JPA entity is loaded, no N+1), `queryTimeout=3s`:

```sql
SELECT id, trail_id, title, description, capacity, starts_at, ends_at,
       registration_opens_at, registration_closes_at, status, created_at, revision
FROM group_events WHERE id = ?
```

**The payload and the revision come from the same row and the same statement**, so they are one committed observation: a payload in the cache is never labelled with a revision it does not have. This is the precondition of version fencing.

**Bulkhead**: at most 8 concurrent origin loads per JVM (`origin.max-concurrent`, deliberately smaller than the Hikari pool of 10). If no permit is available within 3 s, `CacheOriginSaturatedException` is thrown, which becomes HTTP 503 `EVENT_READ_UNAVAILABLE` + `Retry-After: 2`. This way a Redis failure or a stampede cannot take all the database connections and starve the registration transactions. Tests: `theOriginBulkheadRefusesInsteadOf...`, `ReadCacheSaturationApiTests`.

The metric is counted only when SQL is **actually issued**: `otc.cache.origin.loads{resource}` (`event_detail` / `event_seats` / `event_revision`).

## 6. Local single-flight

`LocalSingleFlight<K,V>`: `ConcurrentHashMap<K, CompletableFuture<V>>`. The first caller is the **leader** (it runs the loader on its own thread); the others are **followers** and wait for the leader's future.

- Different keys never wait for each other (no global lock); the test uses `CyclicBarrier(5)`: if rebuilds were serialized, the barrier would time out (`unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock`).
- `inflight.remove(key, mine)` in a `finally`: it cleans up on both success and failure, and a failure does not poison the next call.
- A follower timeout only makes **the follower itself** give up (`RebuildWaitTimeoutException`); it does **not cancel** the shared future. The caller then takes one bulkhead-limited fallback.
- A leader exception is passed unchanged to every follower.

200 concurrent readers of one cold key: `twoHundredReadersOfOneColdKey...` first lets one leader through and holds it at a gate, waits until all 199 followers have joined (counted with a metric, not with sleep), then releases, and asserts **origin load == 1**, leaders == 1, coalesced == 199.

## 7. Distributed single-flight (Redis lock)

Several activity-service instances each have their own Caffeine but share Redis. With only local single-flight, N instances would each go to the origin once. `EventDetailCache.rebuildWithDistributedLock`:

```mermaid
sequenceDiagram
  participant A as Instance A (leader)
  participant R as Redis
  participant B as Instance B
  participant DB as PostgreSQL
  A->>R: SET lock token NX PX 5000
  R-->>A: OK
  B->>R: SET lock token' NX PX 5000
  R-->>B: nil (contention)
  A->>R: HGET data (double check)
  A->>DB: SELECT ... (one origin load)
  A->>R: EVAL rc-populate (fence + ownership check)
  A->>R: EVAL unlock (compare-and-delete)
  loop bounded backoff + jitter
    B->>R: HGET data
  end
  R-->>B: entry
```

- **Acquire**: `SET NX PX`, the value is a random UUID token (`RedisReadCache.tryLock`). Lease 5 s (`lock.lease`).
- **Double-check**: after obtaining the lock, read L2 once more, because someone else may have just finished writing.
- **Release**: `rc-unlock.lua`, `if GET == token then DEL`. It **never** does an unconditional `DEL`.
- **Follower**: waits at most `lock.follower-wait` (2 s), reading L2 every 15-60 ms (`lock.poll-min` / `lock.poll-max`, with jitter); on each iteration it also tries to take the lock again (the holder may have finished or crashed). On timeout: `otc.cache.lock.timeout` + one bulkhead-limited origin load (`fallback.origin{reason="lock_timeout"}`).
- Redisson was not introduced: the protocol is tiny and a few dozen lines are enough.

### Lock ownership token != resource version != fencing token

These three concepts are often confused:

| Concept | What it is | What it protects |
|---|---|---|
| **Lock ownership token** | A random UUID stored in the lock key | Only the holder can release; populate can check "do I still hold the lock" |
| **Resource version (revision)** | A monotonically increasing bigint in the database row | "Is this payload already stale" |
| **Monotonic fencing token** | A number incremented every time the lock is granted | This implementation does **not** use it: the revision plays the fencing role |

A lease lock **cannot** guarantee that a former holder no longer executes (GC pause, being suspended). So the lock alone is not enough. Protection comes from two layers:

1. `rc-populate.lua` checks `GET lock == token` at write time; if the lock is no longer held -> `LOCK_NOT_OWNED`, nothing is written;
2. even if the lock check passes or there is no lock, the **revision must be >= fence** and not lower than the revision of the already cached entry.

We **do not claim exactly-once**. When the lock holder crashes or the lease expires, a **duplicate origin load** occurs (the test explicitly asserts `1 + 1 = 2` loads, and not more). Correctness comes from "writing safely", not from "reading only once".

## 8. Resource versioning

`group_events.revision BIGINT NOT NULL DEFAULT 1`, maintained by a **database trigger** (`V4`), not by application code:

- when any of these columns changes, `revision = OLD.revision + 1`: organizer, trail, title, description, capacity, starts_at, ends_at, status, the registration window, created_at;
- **changing only `seats_taken` / `updated_at` does not change it** (every registration changes seats_taken);
- a statement cannot set the revision itself: the trigger overrides it (`aStatementCannotSetTheRevision`);
- because it is a trigger, JPA, the three native UPDATEs in `GroupEventRepository` (`tryReserveSeat`, `tryReleaseSeat`, `tryCancelEvent`), the demo seed and hand-written SQL are all covered. JPA's `@Version` does not cover native SQL, so it is not used.

**The fields covered by revision** = the list above = all fields of `EventDetailStatic`. `registeredCount` (= `seats_taken`) is **not** part of the revision.

In the current product, the only write operations that can change cached fields are: creating an event (INSERT, revision 1) and admin cancel (`status` OPEN->CANCELLED, revision 2). There is no edit endpoint. Because the trigger is designed this way, adding an edit endpoint later requires no further cache code changes.

## 9. Volatile field: the seat count is cached separately

`GroupEventDetail.registeredCount` changes with every registration. If it were put into the event cache, every successful registration would have to invalidate the whole entry. So:

- the metadata (`EventDetailStatic`) goes through the four layers, protected by the revision;
- `registeredCount` goes through `SeatCountCache`: **JVM-local only**, TTL 1 s (`seats.ttl`), no revision, no fence; Caffeine's atomic `get(key, loader)` coalesces concurrent loads.

Freshness = the existing "persisted count lags by about 1 s" (the consumer persists asynchronously) + at most 1 s of cache. **It is used for display only** and never for admission, compensation or cancellation decisions: those decisions use the Redis admission counter and PostgreSQL's guarded `UPDATE`. The shape of the HTTP response has not changed (`GroupEventDetail` still has the same 12 fields, and the `parity` test asserts that the cached response equals the database response).

## 10. Version fencing

`rc-populate.lua` (atomic):

```
KEYS: data, fence, lock     ARGV: revision, envelope, ttlMs, token, requireOwner
1. if requireOwner and GET lock ~= token  -> LOCK_NOT_OWNED
2. fence = GET fence; if absent            -> FENCE_MISSING   (the caller rebuilds the fence from the database revision)
3. if revision <  fence                    -> STALE_VERSION
4. if revision <  HGET data v              -> SUPERSEDED
5. HSET data v/b; PEXPIRE ttl; if revision > fence then SET fence revision
   -> STORED / STORED_ADVANCED
```

- **The fence of a real revision has no TTL**: the fence is still there after the data entry expires, so a stale rebuild arriving after the expiry is still rejected (`theFenceSurvivesTheExpiryOfTheDataEntry`).
- **The fence of revision 0 ("this event does not exist") must have a TTL** (3 x the negative TTL, default 30 s). Reason: anyone can call the public endpoint with a non-existent id, and if such fences were kept forever, Redis would grow without bound. This was a real defect found by Lab scenario C12 (1000 unknown ids left 1002 permanent keys, 7000 left 7000), and the fix is in `rc-init-fence.lua`: `PEXPIRE` when revision is 0; when the event is created later, `rc-invalidate.lua` raises the fence to 1 with a plain `SET`, which also removes the TTL; if the 0-fence expires first, the next populate gets `FENCE_MISSING` and recovers from the database. Tests: `aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent`, `creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne`, `anExpiredZeroFenceIsRecoveredNotTrusted`. After the fix, C12 needs to be rerun in the Lab (see the status in section 22).
- **The revision comparison is a decimal string comparison** (length first, then lexicographic), not a Lua number, so values above 2^53 are still exact (`revisionsAbove2Pow53AreComparedExactly`).
- **Fence lost** (Redis restart/eviction): the script returns `FENCE_MISSING` and does **not** treat it as "everything is valid". `EventDetailCache.populateWithFenceRecovery` reads the current revision from the database, rebuilds the fence and retries once, counted by `otc.cache.fence.recovery`. Even if the fence is reset to a stale value, the revision of the entry itself (step 4) prevents going backwards (`aLostFenceNeverLetsAnOlderPayloadReplaceANewerEntry`).
- All errors are handled in the Java layer; the script only uses `GET/HGET/HSET/PEXPIRE/SET`, with fixed types and no partial writes.

### Deterministic stale rebuild test (J4 in the spec)

`EventDetailCacheIntegrationTests.aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine`, using the gate in `CacheLabControls` (not `sleep`):

1. Reader A reads revision 1 and **stops before populate** (gate).
2. Writer B commits `UPDATE ... title='v2'`, and the revision becomes 2.
3. A versioned invalidation is executed (`relay.runOnce()`): fence = 2, L1 watermark = 2.
4. A is released. A tries to populate with revision 1 -> `STALE_VERSION`.
5. Assertions: `otc.cache.fence.rejected{reason="stale_version"} == 1`; L2 has no revision 1; **L1 has no revision 1**; the next read returns v2 (the L1/L2 revision is 2).

## 11. Reliable invalidation: transactional outbox

The problem: an `AFTER_COMMIT` event is **not enough**: if the process crashes after the commit but before sending to Redis, the invalidation is lost.

The solution: an outbox. The `group_events_cache_outbox` trigger writes `(resource_id, revision)` into `cache_invalidation_outbox` in the **same transaction**:

- commit => the outbox row definitely exists; rollback => it definitely does not exist (`aRolledBackChangeLeavesNoRevisionAndNoOutboxRow`).
- `CacheInvalidationRelay` (`@Scheduled`, 200 ms) in **one database transaction**: `SELECT ... WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED` -> for each row: `rc-invalidate.lua`, this JVM's L1 `invalidate`, pub/sub publish -> `UPDATE published_at`. Redis failure => an exception is thrown => the whole batch is rolled back => the rows are still there and are retried next time (`whileRedisIsDownTheOutboxKeepsTheIntentAndDeliversItAfterRecovery`).
- `SKIP LOCKED`: the relays of several instances share the rows, and no row is published by two relays at the same time (`relaysThatShareTheOutboxPublishEveryRowExactlyOnce`).
- Published rows are kept for 1 hour and then cleaned up (`relay.retention`).
- **At-least-once** delivery. Duplicates and reordering are harmless because every consumer is **monotonic** (`rc-invalidate.lua` only raises the fence and only deletes older entries; L1 `invalidate` only raises the watermark). Tests: `duplicateAndOutOfOrderInvalidationsDoNotRegressAWarmCache`, and at the Redis level `invalidationsAreMonotonicDuplicateAndOutOfOrderSafe` (version 3 arrives before 2).
- **The window between commit and invalidation**: transaction commit -> the next relay poll (<= 200 ms + processing time). Within this window the cache may still return the old value (the test `aCommittedChangeIsVisibleOnlyAfter...` asserts this explicitly).

**The process crashes right after commit**: the outbox row has already been committed, and the relay of the next started instance / of any running instance delivers it (`aChangeCommittedJustBeforeACrashIsDeliveredByTheNextInstance`).

## 12. Cross-instance Caffeine invalidation

We chose **Redis pub/sub** (not Streams): every instance must receive every message. A Streams consumer group **shares** messages among consumers instead of broadcasting them; using it for L1 invalidation would deliver each message to only one instance. We do not have this problem because we use pub/sub.

- The relay publishes `"id|revision|commitMillis"`; each instance's `CacheInvalidationSubscriber` (`RedisMessageListenerContainer`, using the primary connection) calls `l1.invalidate` when it receives one.
- pub/sub **does not guarantee delivery**: messages are lost while an instance is down, disconnected or reconnecting. So there are two fallback layers:
  1. **`L1Reconciler` (anti-entropy)**: every 3 s, one `MGET` reads the fences of up to 500 keys in this JVM's L1, and deletes every entry whose revision < fence (`otc.cache.invalidation.processed{source="reconcile"}`). Losing one pub/sub message means serving the old value for about 3 s more at most.
  2. **L1 TTL 15 s**: the final upper bound when Redis is also unavailable.
- Tests: `twoInstancesBothDropTheirL1WhenOneRelaysTheInvalidation` (two instances, only one runs the relay, the other receives via pub/sub), `aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt` (one instance is not subscribed and still returns the old value until the sweep).
- In real Docker: `scripts/perf-lab-up.sh --instances 2` starts two replicas (same service, same image, same configuration).

## 13. Bounded staleness (what we actually guarantee)

**This is not strong consistency.** The contract:

- PostgreSQL is the only authority.
- The fence is monotonic; a populate with an old revision is rejected; the L1 watermark is monotonic; out-of-order/duplicate invalidations do not regress anything.
- Admission correctness **never** depends on the freshness of the read cache.

Time bounds (healthy system, default configuration):

| Situation | How long the old value can still appear at most |
|---|---|
| Normal: relay and pub/sub both work | commit -> relay (<= 200 ms poll) -> pub/sub (milliseconds). **Order of magnitude: a few hundred milliseconds** (measured in C07) |
| An instance lost a pub/sub message, sweep enabled | + <= 3 s (`reconcile.interval-ms`) (measured in C11) |
| Message lost and sweep disabled / Redis also unavailable | The TTL of that instance's L1 entry, <= 15 s (measured in C11) |
| L2 while Redis is unavailable | Not readable; after Redis recovers the outbox keeps delivering and nothing is lost |
| A negative entry covers a newly created event | <= 3 s (L1) / 10 s (L2) before the invalidation arrives; creation produces an outbox row with revision 1, and the relay clears the negative entry |
| `registeredCount` | <= 1 s cache + about 1 s asynchronous persistence lag |

These are not promised SLAs but **upper bounds under these assumptions**: the relay is running, Redis is available within the relay's poll period, and the process clock does not drift significantly (it is used only for the lag metric, not for correctness). **Under a network partition we do not claim immediate invalidation.**

Known windows (listed honestly):

1. A reader reads revision N before the commit and populates L2/L1 **before the invalidation arrives** -> until the invalidation arrives it is "the latest known". After the invalidation arrives it is deleted (the fence is raised). This is the commit-to-invalidation window.
2. The watermark is kept for 10 minutes; a rebuild longer than that is protected only by the TTL.
3. The fence of a real event has no TTL: every existing event leaves one small key (count = number of events, bounded). The fence of a non-existent id has a TTL. If Redis is configured with `allkeys-*` eviction, a fence may be evicted; for the recovery strategy see section 10.
4. If an edit endpoint is added later, the revision trigger already covers it. The event **list** cache (P1) is an L1-only short-TTL cache, see section 24.

## 14. Cache stampede, penetration, avalanche

| Problem | Protection | Where |
|---|---|---|
| **Stampede** (a hot key expires and many requests go to the origin at once) | local single-flight + Redis distributed lock + double-check | `LocalSingleFlight`, `EventDetailCache.rebuildWithDistributedLock` |
| **Penetration** (repeated lookups of non-existent ids) | negative entry: L1 3 s / L2 10 s, **also size-bounded**; creating an event invalidates it through the outbox | `CacheEnvelope.negative`, tests `anUnknownIdIsNegativelyCached...`, `manyDistinctUnknownIds...` |
| **Avalanche** (many entries expiring at the same time) | TTL jitter +/- 20 % | `RedisReadCache.jitteredTtlMillis` |
| **Database overwhelmed** | origin bulkhead (8), Redis circuit breaker | `EventOriginLoader`, `RedisReadCache` |

Authorization failures, infrastructure errors or arbitrary HTTP responses are not cached as negative: a negative is produced only when "the origin explicitly says this row does not exist".

## 15. Redis degradation

- Redis unavailable: valid entries in L1 continue to be served; a cold key goes through **one** bulkhead-limited origin load (local single-flight still works: 100 concurrent readers -> 1 origin load, `whenRedisIsUnavailable...`).
- Bounded timeouts: 300 ms command timeout; circuit breaker.
- A test with a real `docker pause` of Redis: `aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards`.
- **The admission path is unchanged**: it uses its own connection and the original `RedisAdmissionUnavailableException` semantics. A read-cache failure does not bypass admission safety (`ReadCacheApiAndAdmissionTests`: while the event cache still says OPEN, the admin has already cancelled -> registration is still rejected with 409 CANCELLED; for an event with capacity 2 that is cached, the 3rd registration is still 409 FULL).

## 16. Metrics (Prometheus names)

All are in `ReadCacheMetrics`. The only labels are `resource / layer / outcome / source / scope / reason / op / stage / where`; there is **no** user id, event id or URL.

| Prometheus | Meaning |
|---|---|
| `otc_cache_requests_total{layer,outcome}` | Lookup per layer: hit / miss / error |
| `otc_cache_reads_total{source}` | Who finally served each logical read: l0 / l1 / l2 / origin / coalesced |
| `otc_cache_origin_loads_total{resource}` | Statements actually sent to PostgreSQL |
| `otc_cache_origin_load_duration_seconds` | Origin load duration histogram |
| `otc_cache_rebuild_leaders_total`, `_followers_total`, `_failures_total{scope}` | single-flight |
| `otc_cache_rebuild_inflight` | gauge: must return to 0 |
| `otc_cache_lock_acquired_total`, `_contention_total`, `_timeout_total`, `_ownership_rejected_total{where}` | distributed lock |
| `otc_cache_fence_accepted_total`, `_rejected_total{reason}`, `_advanced_total`, `_recovery_total` | version fence |
| `otc_cache_invalidation_published_total`, `_processed_total{source}`, `_failed_total{stage}`, `_lag_seconds` | invalidation |
| `otc_cache_redis_errors_total{op}`, `_redis_latency_seconds{op}`, `_fallback_origin_total{reason}`, `_fallback_rejected_total` | degradation |
| `cache_size / cache_gets_total / cache_evictions_total{cache="otc_event_detail_l1"}` | Caffeine native statistics |

**The denominator of the hit rate**: the conditional hit rate of each layer = hits / (hits + misses), counting only requests that reach that layer (L2 sees only L1 misses); the end-to-end effective rate = 1 - origin reads / all logical reads (coalesced followers count as "did not go to the origin"). Do not mix them.

## 17. Grafana

Generated by `deploy/perf-lab/grafana/build_dashboards.py` (the JSON is committed in `dashboards/`):

- `05-multi-layer-cache-performance.json` (uid `otc-cache-performance`): KPIs, hits per layer, origin load, P50/95/99, rebuild duration, Redis latency, Caffeine size/eviction, degradation.
- `06-cache-reliability-and-consistency.json` (uid `otc-cache-reliability`): single-flight, lock, fence, invalidation and lag, degradation, negative.
- The variable `instance` filters replicas. Panels without data show N/A and never draw 0. `check_panels.py` runs the query of every panel and reports DATA/EMPTY/ERROR.
- **Experiment-level results** (PASS/FAIL) are not Prometheus series, so the dashboards do not show them (see the note at the bottom of dashboard 6): they are in the Lab's recorded runs.

## 18. Concurrency test list

None of them depend on `sleep` timing (they use latches, barriers, gates and metric counts):

- `LocalSingleFlightTests`: 200 concurrent, parallel multiple keys, leader failure, follower timeout, cleanup.
- `CaffeineEventCacheTests`: TTL (fake ticker), size limit, a stale rebuild cannot overwrite, concurrent populate/invalidate for 2000 rounds.
- `RedisReadCacheIntegrationTests` (real Redis): fence, monotonic invalidation, lock, lease expiry, fence loss, large numbers, TTL jitter, circuit.
- `EventDetailCacheIntegrationTests`: cold/warm reads, stampede, two instances, lease expiry, lock timeout, Redis failure, bulkhead, origin failure, version race.
- `CacheInvalidationIntegrationTests`, `EventRevisionTriggerTests`, `ReadCacheApiAndAdmissionTests`, `ReadCacheSaturationApiTests`, `CacheLabControllerTests`.
- Regression: the complete activity-service suite (registration, recovery, DLQ, compensation, admin, security, etc.) still passes in full, and **no existing assertion was deleted or loosened**.

> The tests with two "instances" use `ReadCacheStack`: all the objects one instance needs (its own Caffeine, its own metrics, its own Redis connection), sharing PostgreSQL and Redis. This is a simulation inside one process; real two-JVM runs are in the Docker lab (C05, C07, C10, C11).

## 19. Design trade-offs (Engineering decision records)

| # | Decision | Alternative | Why |
|---|---|---|---|
| ADR-1 | The revision is maintained by a DB trigger | JPA `@Version` | Native SQL (`tryCancelEvent`), seeds and hand-written SQL do not trigger `@Version` |
| ADR-2 | The outbox row is also written by a trigger | `@TransactionalEventListener(AFTER_COMMIT)` in the application | AFTER_COMMIT loses the invalidation in the crash window; the trigger is atomic with the change |
| ADR-3 | Redis pub/sub broadcasts L1 invalidation + anti-entropy sweep | Streams consumer group | A consumer group shares messages instead of broadcasting; lost pub/sub messages are covered by the sweep |
| ADR-4 | Seat count separate, local, 1 s | Put the seat count into the event cache | Every registration would invalidate the event cache |
| ADR-5 | Write our own ~60-line lock protocol | Redisson | Only SET NX PX + compare-and-delete is needed |
| ADR-6 | The revision is the fence; the lock token is only for ownership | A monotonic fencing token | The data itself carries a monotonic version, so no extra counter is needed |
| ADR-7 | Rebuild from the DB when the fence is lost | Let it pass when missing | Missing != valid |
| ADR-8 | Dedicated Redis connection, 300 ms timeout | Reuse the admission connection | A read-cache failure must not affect the timeout semantics of admission |
| ADR-9 | Compare the revision as a string in Lua | `tonumber` | Still exact above 2^53 |

## 20. Questions that may come up in an interview

1. Why not use `@Cacheable`? (It provides no single-flight, no version fence, and does not handle out-of-order invalidation.)
2. In cache-aside, why can stale data still appear with "update the database first, then delete the cache"? How does your design handle it?
3. Why is a lease lock **not enough**? What happens when a holder that paused for 10 seconds in a GC pause comes back?
4. What is the difference between a lock token, a resource version and a fencing token?
5. Why is a lost pub/sub message not a bug? What is the fallback mechanism and what is its upper bound?
6. Why does the outbox use `FOR UPDATE SKIP LOCKED`? What happens on duplicate delivery?
7. Why can `registeredCount` not be cached together with the metadata?
8. Why can this cache **not** be used to decide "can this user still register"?
9. How does the negative cache avoid covering a newly created event?
10. What if the Redis fence is evicted?

## 21. Hands-on exercises

1. Change `lock.lease` to 200 ms, run `EventDetailCacheIntegrationTests`, and observe which metrics change.
2. Temporarily remove the fence check from `rc-populate.lua`, run `aStaleRebuildIsRejected...`, see how it fails, then restore it.
3. In `CaffeineEventCache.invalidate`, **delete the entry first and then raise the watermark**, run the concurrency tests, and see whether an entry below the watermark appears.
4. Add an "edit title" endpoint (on the exercise branch only), change no cache code, and verify that the revision and the outbox take effect automatically.
5. Start two replicas with `scripts/perf-lab-up.sh --instances 2`, run C07 in the Lab, then turn `reconcile` off and run C11.

## 22. Benchmark method and results

All numbers come from the Lab's recorded runs (`perf-lab/recorded/*c0*`), generated by `perf-lab/server/scenarios/c*.js`; each run records the git commit, configuration, time, environment and limitations. The method is in `docs/performance-lab/README.md`:

- Same payload, same hardware, same request rate and duration; warm up first, then measure >=3 times; report the median and min..max;
- Distinguish cache hits from origin reads; distinguish throughput from concurrency;
- The database side independently cross-checks the origin read count reported by the application: the `group_events` table is small, so PostgreSQL uses a sequential scan and the primary-key index counter does not move; therefore the Lab reads `seq_scan + idx_scan` from `pg_stat_user_tables`, first waits for an 11.5 s quiet period (idle backends refresh statistics only about every 10 s), then subtracts the measured background (about 0.6 per second, postgres exporter); when fewer than 20 loads occur it reports NOT RUN rather than PASS;
- A single laptop (Apple Silicon, Docker VM), **not representative of production scale**.

### 22.1 Recorded results (a single Apple M4 laptop, Docker with 2 activity-service replicas)

The complete data is in `perf-lab/recorded/<run id>/`; here we only cite it, with the run id.

| Scenario | Status | Evidence |
|---|---|---|
| C01 cold | PASS | `…-201648-c01-a7e8`: 10 events, L0/L1/L2 each miss 10 times, 10 metadata loads; the revision in L1, L2, the fence and PostgreSQL is 1 |
| C02 warm | PASS | `…-201749-c02-3551`: 0 metadata loads; 3000 reads, P50/P95/P99 = 3.7/10.9/20.1 ms |
| C03 request scope | PASS (focused unit test, not the production request path) | `…-201851-c03-b3b4`, 9/9 |
| C04 stampede, 200 concurrent | PASS | `…-202240-c04-0406`, see the table below |
| C05 multi-instance | PASS | Read requests 100/100 (200 concurrent) and 250/250 (500 concurrent); the two replicas together made 1 metadata load |
| C06 stale rebuild race | PASS | `…-202923-c06-2921`: A read revision 1, PostgreSQL was already at 2; the fence advanced 409 ms after the commit; `fence.rejected{stale_version}` = 1; L1/L2 never contained revision 1 |
| C07 invalidation | PASS | `…-202926-c07-50f8`: the L1 of both replicas was cleared within 187 ms after the cancel request |
| C08 Redis failure | PASS | `…-202927-c08-8bc0`: warm reads kept being served from L1; 300 distinct cold keys all returned (129 ms, 0 bulkhead rejections); during the failure join 202 -> CONFIRMED |
| C10 lease expiry | PASS | `…-203322-c10-4de2`: `not_owner` +1, 2 loads in total |
| C11 invalidation lost | PASS | `…-203331-c11-fdc4`: with reconcile enabled replica 2 was stale for 836 ms; with it disabled 14,992 ms (bounded by the 15 s L1 TTL) |
| C09 benchmark | **INCONCLUSIVE** (1 FAIL, 4 INCONCLUSIVE, all 5 runs kept) | See below |
| C12 negative/penetration | Two FAILs before the fix (they found the permanent 0-fence defect described above), PASS after it | failing: `…-203350-c12-80e9`, `…-203515-c12-12f5`; passing on the final build: `…-220848-c12-4131`, `…-220948-c12-ece8` (section 22.2) |

C04, 200 concurrent reads of the same event (`…-202240-c04-0406`):

| Configuration | metadata loads | DB table scans | P95 | P99 |
|---|---:|---:|---:|---:|
| No cache | 200 | 414 | 126 ms | 1053 ms |
| Cache, no coalescing | 25 | 33 | 73 ms | 73 ms |
| local single-flight | 1 | 9 | 30 ms | 31 ms |
| Full (local + Redis lock) | 1 | 16 | 28 ms | 28 ms |

The same experiment on the final hardened build (`…-220120-c04-0969`): metadata loads 200 / 23 / 1 / 1 and P95 47.9 / 39.5 / 22.0 / 38.9 ms for the same four configurations. The load counts reproduce; the **latency differences do not** (the full configuration was slower than local-only in this run, and only modestly faster than uncached), so no latency improvement is claimed from a single 200-request burst on a laptop.

At 500 concurrent, the no-cache baseline had 16 infrastructure errors, and the full path had 0.

C09 (1200 req/s, 10 s, 3 interleaved trials, median, `…-203649-c09-e1dc`): P50 0.75 -> 0.22 ms, P95 30.8 -> 1.0 ms, P99 174 -> 14 ms, CPU 44.9 % -> 14.5 % of one core, Hikari active (max) 7 -> 0, DB table scans per trial 22,509 -> 17. **But this run is INCONCLUSIVE**: the load generator dropped iterations in some trials (the laptop is noisy), so by the equivalence rule defined in advance it cannot count as a clean PASS; the P99 of the no-cache trials fluctuated between 8.9 and 487 ms across trials. Throughput is the same because the arrival rate is the cap. The direction is consistent with the other C09 runs (the 300 / 600 req/s runs are also INCONCLUSIVE), but it must not be used as an exact improvement percentage.

### 22.2 C12 rerun after the fix

After the fix, reruns on a rebuilt two-replica stack: 1000 unknown ids (`20261130-210150-c12-ee84`) and 7000 unknown ids (`20261130-210316-c12-7948`) are both **PASS**, and `L2_GROWTH_BOUNDED` holds. They were repeated on the final hardened build (`20261130-220848-c12-4131`: net +2 keys for 1000 ids; `20261130-220948-c12-ece8`: net +1 key for 7000 ids), both PASS. A direct scan of Redis afterwards: 90 fence keys in total, of which 0 have the value `0` (before the fix, one experiment would leave 1000 to 7000). The two failed older runs (`…-203350-c12-80e9`, `…-203515-c12-12f5`) are kept unchanged as evidence of the defect. Each unknown id still costs one extra `event_revision` PostgreSQL query (for fence recovery), i.e. two statements per unknown id; this is a known cost, limited by the origin bulkhead. See `docs/MULTI_LAYER_CACHE_CASE_STUDIES.md` for the full write-up.

## 23. Consistency limitations that remain

- Not strongly consistent; for the bounds see section 13, and they assume the relay and Redis are healthy.
- Within the commit-to-invalidation window, the cache may return a stale value (and may even refill the stale value into L2 until the invalidation arrives).
- `registeredCount` is an approximate value for display.
- The event **list** has only an L1 (per JVM) cache with a 5 s TTL (section 24): `registeredCount` in the list can be up to 5 s old, and there is no Redis layer and no fence; the invalidation of any event invalidates all cached pages of this JVM at once.
- Only standalone Redis is supported; the Cluster hash tag is reserved but has not been tested on a Cluster.
- Real multi-JVM verification was done only with two local Docker replicas, not on multiple hosts.
- The three Mermaid diagrams were parsed and rendered with Mermaid 10.9.1 in headless Chrome without errors. Parsing proves syntax, not accuracy; they were also checked by hand against the code, which found and fixed two inaccuracies (the follower poll interval, and a missing L2-hit and Redis-fallback path in the overview).
- The C09 benchmark is INCONCLUSIVE on this laptop, not a clean PASS.
- **Redis rolled back to an old snapshot/AOF**: if Redis recovers to a state where the fence lags behind the database and the data entries are old, outbox rows that were already published are not applied again, and old L2 entries live until their TTL (180 s +/-20 %). The local demo uses `appendonly yes`, so the risk is small; as a practice, bump the namespace to `v2` after a restore or flush.
- **Hikari's `connection-timeout` defaults to 30 s** and is not bounded by the 3 s bulkhead `acquire-timeout`: a thread holding a permit may wait up to 30 s when the connection pool is exhausted (at most 8 threads). The "3 s" in this document refers to permit acquisition, not connection acquisition.
- **The V4 trigger** now also runs a small piece of plpgsql on every `seats_taken` update (registration consumer, cancellation) (it does not increment the revision and does not write an outbox row). The semantics are unchanged, but the extra overhead of this write path has **not been measured separately**.
- Flooding the public endpoint with random non-existent ids: after the 0-fence expires, each unknown id needs 2 PostgreSQL queries (metadata + fence recovery), throttled by the origin bulkhead (8), and 503 is returned when it is full; a cached event detail whose seat-count entry has expired shows the last known seat count (up to 60 s, `otc.cache.seats.stale.served`) instead of turning into a 503. There is no edge rate limiting.

## 24. Event list cache (P1)

The list at `GET /api/group-events` now has an **L1-only** cache (`EventListCache`):

- key = (scope, status, page, size); `page` > `list.max-page` (9) is not cached, at most 200 keys, TTL 5 s (`list.*`).
- **No Redis layer, no fence**: a list page contains `registeredCount`, which is not suitable for long-term storage.
- **Local invalidation epoch**: every `CaffeineEventCache.invalidate` (an outbox row, pub/sub or reconcile for any event) increments the epoch by 1, and all cached pages are invalidated immediately, without scanning keys. A page whose epoch changed during loading is **not written into the cache** (`aPageLoadedWhileAnInvalidationArrivesIsNotStored`).
- Concurrent misses for the same key go through local single-flight (scope `local_list`): 100 concurrent identical requests execute only 1 query.
- Transactions: the load runs in a read-only `TransactionTemplate` (`@Transactional` does not take effect on self-invocation).
- Metrics: `otc.cache.requests{resource="event_list"}`, `otc.cache.origin.loads{resource="event_list"}`.
- Tests: `EventListCacheIntegrationTests` (9 tests).
- Consistency: a newly created/cancelled event appears in the list after the invalidation reaches this JVM; `registeredCount` is up to 5 s old.

## 25. Release hardening (changes after the independent code review)

An independent, read-only code review found no HIGH-severity defect and no path by which cached data could influence admission. After checking each finding against the code, these were fixed:

| Finding | Change |
|---|---|
| The relay, the reconciler and the registration poller shared Spring's default single-threaded scheduler; a slow relay batch (Redis slow but not timed out) would stall the registration consumer | `spring.task.scheduling.pool.size: 4`; each relay batch takes at most 1 s (`BATCH_BUDGET`), the rest is left to the next tick, and only the rows that were processed are marked |
| The relay wrote Redis first and then cleared the local L1: while Redis is down, the local copy stays stale until the L1 TTL | Clear the local L1 first (the row is already committed, so local invalidation is always correct), then write Redis; while Redis is down this JVM immediately stops serving the old value (the assertion in `whileRedisIsDownTheOutboxKeepsTheIntent…` was therefore changed to `"b"`, it was `"a"`) |
| While Redis is down, the relay logged one WARN every 200 ms | At most one every 30 s |
| With `activity.read-cache.enabled=false`, the relay, reconciler and subscriber still ran | All three and the listener container now have `@ConditionalOnProperty(enabled)` |
| The reconciler scanned only the same first 500 keys every time | A rotating window over `residentKeys` (`theSweepWindowRotatesSoEveryResidentKeyIsEventuallyChecked`) |
| `putIfNewer` read the watermark twice, and the second read could throw an NPE | Read only once |
| A negative entry also wrote a watermark (revision 0), so a flood of unknown ids could push out the watermarks of real events | Only record watermarks with revision >= 1 |
| When the revision query of fence recovery was refused by the bulkhead, data that had already been read also turned into a 503 | Return the data already loaded, but do not cache it (`aFenceRecoveryRefusedByTheBulkhead…`) |
| Seat-count loading shared the bulkhead with detail: a flood would make even cached details return 503 | When the bulkhead refuses, show the last known seat count for up to 60 s; when there is no known value it is still 503 (`aSaturatedDatabaseShowsTheLastKnownSeatCount…`) |
| The dedicated L2 connection copied only host/port/db/password | Also copy the username (ACL) and the TLS flag; Sentinel/Cluster are still not supported |
| The `CacheLabControls` comment said "loopback only", but the code had no loopback check | Changed to the actual protection: `activity.perf-lab.enabled` (default false), a shared key, no ingress route, and compose publishes only on 127.0.0.1 |

Recommendations that were not changed (listed as limitations in section 23): recovery after a Redis rollback, the Hikari 30 s connection timeout, edge rate limiting.

## 26. Follow-up engineering tasks (accepted limitations of this release)

These limitations were reviewed and are **accepted for the current release**. None is implemented here. Each is recorded as a task with the reason it matters, a suggested approach, and what "done" means. Kafka and Debezium are out of scope.

### 26.1 Measure the V4 trigger overhead on the registration write path
- **Why.** The V4 `BEFORE UPDATE` and `AFTER INSERT OR UPDATE` triggers now also run on every `seats_taken` update made by the registration consumer and by cancellations. They add no revision bump and no outbox row for those updates (covered by `seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows`), but the extra PL/pgSQL cost on the hottest write path was never measured.
- **Approach.** Run the registration scenarios (S02 flash crowd, S03, S04 sustained k6) with the triggers present and with them temporarily disabled on a throw-away database, same hardware, interleaved trials, and compare fulfilment latency and throughput. Consider restricting the trigger with a `WHEN (OLD.* IS DISTINCT FROM NEW.*)`-style column condition or `UPDATE OF <metadata columns>` so seat-only updates skip it entirely.
- **Done when.** A recorded run set states the measured overhead (or its absence) with the noise level, and the decision to keep or narrow the triggers is documented.

### 26.2 Review which writes bump the metadata revision
- **Why.** Cache correctness depends on `revision` changing exactly when cacheable metadata changes. Today `seats_taken` and `updated_at` do not bump it and the listed metadata columns do; every code path that writes `group_events` (registration consumer, compensation, cancel, admin create) should be confirmed against that rule, and any future edit endpoint must keep it.
- **Approach.** Enumerate all writers of `group_events`; for each, add or confirm a test in `EventRevisionTriggerTests` for "bumps" or "does not bump" and the matching outbox row.
- **Done when.** Every writer is listed with its expected revision behaviour and a test; a missed bump or an unneeded bump is a failing test.

### 26.3 Add rate limiting to the public read API
- **Why.** `GET /api/group-events` and `GET /api/group-events/{id}` are public. A flood of random UUIDs costs two PostgreSQL statements per id after its zero fence expires (C12: about 2000 database loads for 1000 ids), is bounded only by the origin bulkhead (8 permits per JVM), and can make uncached reads answer `503 EVENT_READ_UNAVAILABLE`.
- **Approach.** Per-client limits at the edge or gateway (the gateway is currently an empty shell, so the edge proxy in `deploy/local-demo/edge/nginx.conf` and the cluster ingress are the candidates), with a stricter limit for ids that miss. Optionally a Bloom filter of existing ids.
- **Done when.** A lab experiment shows a random-id flood is rejected at the edge with 429 before it reaches the bulkhead, and normal reads are unaffected.

### 26.4 Review the Hikari connection timeout and the timeout budgets
- **Why.** Hikari's `connection-timeout` defaults to 30 s and is not bounded by the 3 s bulkhead `acquire-timeout`, the 3 s query timeout, or the 300 ms Redis command timeout. A thread holding a bulkhead permit can wait up to 30 s for a pooled connection (at most 8 threads), far above the documented 3 s.
- **Approach.** Write one end-to-end budget for a read (client, edge, servlet, bulkhead, pool, query, Redis), then set `spring.datasource.hikari.connection-timeout` and the other timeouts consistently, and add a test or lab case with an exhausted pool.
- **Done when.** The worst-case latency of a saturated read is documented and tested, and no layer waits longer than the layer above it.

### 26.5 Document Redis snapshot restoration and cache namespace rotation
- **Why.** If Redis is restored from an older snapshot or AOF, a fence behind the database can let stale L2 entries live until their TTL (180 s, plus or minus 20 %), and already-published outbox rows are not re-applied.
- **Approach.** A short runbook: after any restore, flush, or incompatible schema change, change `activity.read-cache.namespace` from `otc:read-cache:v1` to `v2` on every instance (rolling restart), let the old keys expire, and verify with the lab that a cold read rebuilds from PostgreSQL. State that the admission keys (`groupevent:*`) must never be flushed by this procedure.
- **Done when.** The runbook exists in the operations documentation and has been rehearsed once on the local stack.

### 26.6 Repeat sustained benchmarks in a more stable environment
- **Why.** C09 is INCONCLUSIVE: on a shared laptop the load generator dropped iterations, and latency percentiles moved between runs (for example the C04 P95 of the full configuration versus uncached differed between runs). During integration the independent database cross-check also reported INCONCLUSIVE for C01 (`20261130-222745-c01-c9ce`) and twice for C04-50 (`20261130-222845-c04-1bf3`, `20261130-223434-c04-ef1e`) because the database's own background scan rate had risen from about 0.6 to about 3.8 scans per second on `group_events`. Stopping a replica did not change that rate, so it did not come from the activity replicas, and its source was not identified. Every application-side invariant passed in those runs.
- **Approach.** A dedicated host (or a cloud VM only if separately authorised), no other workload, longer trials (at least 60 s after warm-up), at least five interleaved trials, and the acceptance criteria already written in the C09 scenario. Identify and silence the background source before relying on the database cross-check.
- **Done when.** C09 yields a result under its documented criteria (PASS or FAIL, not INCONCLUSIVE) and the report states the environment.
