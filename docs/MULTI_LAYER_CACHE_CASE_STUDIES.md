# Multi-layer cache: three engineering case studies

**What these are.** Three independent engineering experiments run on a developer laptop against the Group Event read cache (`activity-service`, branch `Dev_MultiLayer_Cache`). They are **not historical production incidents**: nothing here happened to real users, there was no outage, and the numbers do not describe production scale. Each case was found, reproduced and fixed (or measured) with the Performance Lab (`perf-lab/`), and every number below is read from a recorded run in `perf-lab/recorded/<run id>/result.json`.

**Environment of every run:** Apple M4, 10 CPUs, Docker with 7.7 GiB, two `activity-service` replicas (Java 21, Spring Boot 4.1.1, Caffeine 3.2.4, Redis 7.4, PostgreSQL 17.5 under amd64 emulation), one machine, one operator. Architecture and vocabulary (L0 to L3, single-flight, fence, outbox) are in `docs/MULTI_LAYER_CACHE_DESIGN.md`.

| # | Case | Experiment | Outcome |
|---|---|---|---|
| 1 | Cache stampede and origin load reduction | C04, C05 | Metadata loads for one cold key: 200 readers cost 200 loads uncached and 1 with single-flight. Latency differences were small and noisy. |
| 2 | Stale in-flight rebuild rejected by version fencing | C06 | A rebuild that read revision 1 after revision 2 was committed was rejected by the fence and never reached Redis or Caffeine. |
| 3 | Unbounded Redis fence-key growth found by a cache-penetration test | C12 | A real defect: one permanent Redis key per distinct unknown id. Fixed; the test passes after the fix. |

---

## Case 1: Cache stampede and origin load reduction

### Problem
When a hot event is not cached (cold start, expiry, invalidation), every concurrent reader finds a miss and loads the same row from PostgreSQL. With N readers that is N identical queries at the moment the cache is least able to help. The cache must turn N concurrent misses into one origin load, inside one JVM and across instances.

### Reproduction
```bash
scripts/perf-lab-up.sh --build --instances 2     # two replicas, monitoring stack
scripts/perf-suite.sh --cache --only C04         # 50, 100, 200, 500 readers, plus 200 readers over 2 replicas
scripts/perf-suite.sh --cache --only C05         # real multi-instance: 200 and 500 readers split over 2 replicas
```
C04 releases all readers in one tight loop (observed peak concurrency equals the reader count, send spread about 1 to 3 ms) against a cold event, for four configurations selected by a lab-only switch: A uncached, B1 caches without coalescing, B2 local single-flight only, C full (local single-flight plus the Redis lock). The orchestrator is bound to localhost and the switches exist only when `activity.perf-lab.enabled=true`.

### Evidence
Final-build run `20261130-220120-c04-0969` (200 readers, one replica, 200 of 200 answered 200 with identical bodies in every configuration):

| Configuration | Metadata loads | All cache statements | DB table scans (database-side) | P50 / P95 / P99 (client) |
|---|---:|---:|---:|---|
| A. Uncached | 200 | 400 (200 metadata + 200 seat) | 412 | 31.5 / 47.9 / 49.1 ms |
| B1. Caches, no coalescing | 23 | 24 | 30 | 37.6 / 39.5 / 40.5 ms |
| B2. Local single-flight | 1 | 2 | 8 | 16.8 / 22.0 / 22.3 ms |
| C. Full | **1** | 2 | 14 | 32.6 / 38.9 / 39.7 ms |

- The full configuration made exactly **one** metadata load at 50, 100, 200 and 500 readers (`...-215652-c04-4845`, `...-215926-c04-f97b`, `...-220120-c04-0969`, `...-220313-c04-df69`), at 200 readers across two replicas (`...-220507-c04-2a54`), and in the real multi-instance runs C05 (`...-220700-c05-2325` for 200, `...-220728-c05-8bd0` for 500 readers: both replicas together, one load).
- The database-side counter (`pg_stat_user_tables`, seq plus index scans, minus a measured background of about 0.6 scans per second) agrees with the application-reported loads for the uncached run (412 scans for 400 statements) and the uncoalesced run (30 for 24). For runs with fewer than 20 loads the lab reports "not evaluated" rather than PASS.

**What the evidence does not show.** The latency columns are *not* a reliable improvement: in this run full (P95 38.9 ms) is only modestly better than uncached (47.9 ms) and slower than local-only (22.0 ms). An earlier recorded run (`...-202240-c04-0406`) showed P95 126 ms uncached against 28 ms full, and its 500-reader uncached baseline had 16 infrastructure errors; the final-build 500-reader run had none. One burst of 200 requests on a noisy laptop cannot rank percentiles. The robust, repeatable result is the origin-load count, not latency.

### Root cause
Cache-aside has no built-in coordination: the miss check and the load are separate steps, so concurrent callers all observe the miss before any of them has filled the cache. B1 shows the herd directly: even with L1 and L2 enabled, 23 of 200 readers loaded PostgreSQL because they missed in the gap before the first fill.

### Design alternatives
| Alternative | Why not (or why partly) |
|---|---|
| Rely on Caffeine's `get(key, loader)` only | Coalesces inside one JVM, not across instances: N instances still load N times. Used inside the local single-flight idea, not alone. |
| Redisson or another lock library | A small `SET NX PX` + ownership token + compare-and-delete protocol is enough here; no new dependency. |
| Longer TTL or refresh-ahead | Reduces how often a miss happens, not what one miss costs; refresh-ahead adds the stale-overwrite problem of case 2. |
| Probabilistic early expiry | Spreads rebuilds in time but does not coalesce simultaneous ones. |
| Rate-limit the endpoint | Protects the database by refusing readers instead of serving them. |
| **Chosen: local single-flight, then a distributed Redis lock with double-check** | One leader per key per JVM; across instances one lock holder loads; followers wait boundedly and then fall back through the bulkhead. |

### Remediation (what the code does)
`LocalSingleFlight` (one leader per key, followers wait, a follower timeout does not cancel the leader, leader failure reaches all followers and poisons nothing), then `EventDetailCache.rebuildWithDistributedLock` (lock with random ownership token, double-check of L2 after acquiring it, jittered bounded follower wait, bounded fallback `fallback.origin{reason="lock_timeout"}`), then a database bulkhead of 8 permits so even fallback loads cannot exhaust the connection pool.

### Regression tests
`LocalSingleFlightTests` (200 concurrent callers run the loader once; unrelated keys do not block each other; leader failure; follower timeout), `EventDetailCacheIntegrationTests.twoHundredReadersOfOneColdKeyCauseOneOriginLoadWhenTheyAllArriveWhileTheLeaderRebuilds`, `twoHundredSimultaneousReadersStillCauseOneOriginLoad`, `theBaselineStrategiesHitPostgresMoreOftenThanTheCoalescedOne`, `twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad`, `aFollowerThatCannotGetTheLockInTimeFallsBackThroughTheBulkheadOnce`; lab scenarios C04 and C05.

### Remaining limitations
- Single laptop, one burst per run; percentiles are indicative only (see above).
- The lock is a lease, not a guarantee: when a holder stalls past its lease, a second load happens (bounded, not exactly-once; see C10, `...-220819-c10-4b80`: 2 loads in total).
- Registration admission does not use this cache, so none of this changes how seats are granted.

---

## Case 2: A stale in-flight rebuild rejected by version fencing

### Problem
A reader misses the cache and loads the event (revision 1). Before it writes the result into the cache, an administrator cancels the event (revision 2, committed). If the slow reader then writes its revision-1 result, the cache holds an OPEN event that is CANCELLED in the database. Deleting the cache entry on update does not help, because the delete happens *before* the stale write.

### Reproduction
```bash
scripts/perf-suite.sh --cache --only C06
```
C06 uses a lab-only gate that pauses the first rebuild of one event after its PostgreSQL load and before its Redis population, so the interleaving is deterministic rather than a lucky race: reader A loads revision 1 and is paused; an administrator cancels the event through the real API (the database trigger bumps `revision` to 2 and writes an outbox row in the same transaction); the relay raises the Redis fence; A is released.

### Evidence
Final-build run `20261130-220758-c06-e0aa`, status PASS, every invariant PASS:
- `A_LOADED_V1`: the gate was reached, A loaded revision 1, and while paused nothing was in L1 or L2.
- `B_COMMITTED_V2`: cancel returned 204; PostgreSQL revision 2, status CANCELLED.
- `FENCE_ADVANCED`: Redis fence 2 and L1 watermark 2, 592 ms after the commit (409 ms in the earlier run `...-202923-c06-2921`).
- `STALE_POPULATION_REJECTED`: `fence.rejected{reason="stale_version"}` = 1.
- `OBSOLETE_NEVER_CACHED`: sampling L1 and L2 about every 15 ms, revision 1 never appeared in either; only revision 2.
- `NEXT_READ_V2`: reader A's retry and the next read on both replicas returned CANCELLED, revision 2.
- `ADMISSION_AUTHORITATIVE`: a registration join returned 409 CANCELLED (admission never consults the cache).

### Root cause
Cache-aside has a read-repopulate race: the value a reader computes is only valid as of the moment it was read, but the write into the cache happens later. Neither "delete on write" nor a TTL orders the two events.

### Design alternatives
| Alternative | Why not |
|---|---|
| TTL only | Bounds staleness but does not prevent it; a stale entry lives for the full TTL (180 s). |
| Delete the cache entry on update | The classic race remains: the stale reader writes after the delete. |
| Lock writers and readers together | Couples the write path to the cache and Redis availability. |
| Compare versions in application memory | Not atomic with the Redis write. |
| Change data capture (Debezium, Kafka) | Out of scope for this phase and a heavier dependency. |
| **Chosen: database `revision` + Redis fence + atomic Lua population** | A monotonic version decides, atomically, whether a write is allowed. |

### Remediation (what the code does)
- Migration `V4__event_revision_and_cache_outbox.sql`: `group_events.revision` is maintained by a `BEFORE UPDATE` trigger that bumps it only when cacheable metadata changes (not for seat counts), and cannot be set by a statement. An `AFTER INSERT OR UPDATE` trigger writes a `cache_invalidation_outbox` row in the same transaction.
- `CacheInvalidationRelay` applies each committed row (Redis `rc-invalidate.lua` raises the fence and removes older entries; the local Caffeine; a pub/sub message to every other instance). Rows are marked published only after all three succeed, so a failure rolls back and is retried.
- `rc-populate.lua` performs the write only if the candidate revision is not below the fence and not below the cached entry; revisions are compared as decimal strings, so there is no precision loss above 2^53. A missing fence returns `FENCE_MISSING` and is recovered from the database, never trusted.
- Caffeine keeps a per-key watermark so a stale result cannot enter L1 either.

### Regression tests
`EventRevisionTriggerTests` (revision bumps on metadata changes only; the statement cannot set it; a rolled-back change leaves no outbox row), `RedisReadCacheIntegrationTests` (`theFenceSurvivesTheExpiryOfTheDataEntry`, `aLostFenceNeverLetsAnOlderPayloadReplaceANewerEntry`, `revisionsAbove2Pow53AreComparedExactly`), `EventDetailCacheIntegrationTests.aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine` and `withTheDefaultRetryAReaderWhoseRebuildWasRejectedReturnsTheNewVersion`, `CacheInvalidationIntegrationTests`; lab scenario C06.

### Remaining limitations
- **Bounded staleness, not strong consistency.** Between the database commit and the invalidation reaching an instance, that instance can still serve the old value: about 0.2 to 0.6 s with a healthy relay in these runs; at most 15 s (the L1 TTL) if the pub/sub message is lost (C11, `...-220828-c11-4010`: the replica was stale for 990 ms with the anti-entropy sweep on and 15,041 ms with it off).
- If Redis is restored from an older snapshot, a fence behind the database can let stale entries live until their TTL (180 s, plus or minus 20 %); the mitigation is to move the key namespace to `v2` after a restore.
- The Lab gate is a controlled interleaving of one specific race, not a proof that every interleaving is safe; the Lua script's atomic refusal is what protects the cache, and it is covered by the integration tests.

---

## Case 3: Unbounded Redis fence-key growth found by a cache-penetration test

### Problem
The negative cache protects PostgreSQL from repeated reads of ids that do not exist, and it expires after 10 s. The fence key of the version-fencing scheme was designed to have **no TTL**, so that an old rebuild arriving long after the data entry expired is still rejected. That is correct for real events (their number is bounded) but it was applied unconditionally, including to ids that do not exist.

### Reproduction
This defect is fixed; to see it again, remove the zero-fence TTL from `rc-init-fence.lua` (the `PEXPIRE` lines) and from `RedisReadCache.initFence`, rebuild the image, and run:
```bash
scripts/perf-lab-up.sh --build --instances 2
scripts/perf-suite.sh --cache --only C12     # 1000 unknown ids, then 7000
```
C12 sends N distinct random UUIDs to the public `GET /api/group-events/{id}`, waits past the negative TTL, and compares the Redis key count before and after.

### Evidence
Failing runs, kept unchanged (status FAIL, invariant `L2_GROWTH_BOUNDED`):
- `20261130-203350-c12-80e9`: keys 2310 before, 3310 right after 1000 unknown ids, 3312 after the 10 s negative TTL: **net +1002**.
- `20261130-203515-c12-12f5`: keys 3314 before, 10312 right after 7000 unknown ids, 10314 after the negative TTL: **net +7000**.

Inspection showed the extra keys were `otc:read-cache:v1:event:{id}:fence` with value `0` and TTL -1 (no expiry). Everything else in C12 passed in those runs: all answers were 404 `EVENT_NOT_FOUND`; repeated reads of one unknown id cost one load; Caffeine stayed bounded (5000 for 7000 ids); an existing event was unaffected.

After the fix, on the rebuilt image:
- `20261130-220848-c12-4131` (1000 ids): keys 526 before, 1532 right after, 528 after the negative TTL: **net +2**.
- `20261130-220948-c12-ece8` (7000 ids): keys 529 before, 8069 right after, 530 after the negative TTL: **net +1**.
- A direct Redis scan afterwards found no fence key with value `0`.

The transient rise (8069 right after 7000 ids) is expected: the keys live for at most 30 s.

### Root cause
A chain of three individually reasonable decisions:
1. A population needs a fence; if the fence is missing it is re-initialised from the database revision (`EventDetailCache.populateWithFenceRecovery`).
2. For an event that does not exist the revision query returns nothing, so the fence is initialised to `0`.
3. Fences have no TTL by design.

Combined with a public endpoint that accepts any UUID, this is unbounded memory growth reachable by any caller. It passed code review and 362 automated tests because the tests looked at correctness of each key, not at the population of keys over a large number of distinct inputs. Only an experiment that deliberately varied the input space and counted Redis keys exposed it.

### Design alternatives
| Alternative | Assessment |
|---|---|
| Do not write a fence for non-existent events | Unsafe: a negative entry written without a fence could mask an event created a moment later. |
| Put a TTL on every fence | A missing fence is already recovered from the database, so this is correct, but it adds a database query each time a real fence expires and weakens the cheap fast path. |
| Rely on Redis `maxmemory` eviction | Not an application-level bound; evicting fences is allowed (recovery handles it) but eviction policy is deployment configuration. |
| Rate-limit or add a Bloom filter at the edge | Useful defence in depth; a separate project, and a Bloom filter needs maintenance when events are created. |
| Stop negative-caching in Redis | Gives up the penetration protection that the negative entry provides. |
| **Chosen: a TTL only on revision-0 fences** | Real fences (revision >= 1, bounded by the number of events) stay permanent. |

### Remediation (what the code does)
`rc-init-fence.lua` applies `PEXPIRE` when the revision is `0`; `RedisReadCache.initFence` passes a TTL of three times the negative-entry TTL (30 s by default). Why it is safe:
- If the event is created later, `rc-invalidate.lua` raises the fence with a plain `SET` (revision >= 1), which also removes the TTL; any late negative entry is then refused as stale.
- If the zero fence expires first, the next population finds the fence missing and recovers it from the database, which is the same path as a Redis restart.
- An independent code review traced these orderings (including a negative entry that outlives its fence) and found no stale-write window.

### Regression tests
`RedisReadCacheIntegrationTests`: `aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent`, `creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne`, `anExpiredZeroFenceIsRecoveredNotTrusted`; existing `creatingAnEventInvalidatesAPreviousNegativeEntry` and `anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated`; lab scenario C12 (both sizes) now PASS.

### Remaining limitations
- Each distinct unknown id still costs **two** PostgreSQL statements, one metadata load and one revision query for the fence recovery (C12: 2000 application loads and 2038 database-side scans for 1000 ids; 14,000 and 14,076 for 7000). Both are limited by the database bulkhead (8 permits per JVM).
- There is no edge rate limit. A flood of random ids can hold the bulkhead permits and make uncached reads answer `503 EVENT_READ_UNAVAILABLE`; the seat count of an already cached event is served from its last known value for up to 60 seconds instead of failing the read.
- The lab case `NEW_EVENT_NOT_MASKED` cannot be run through the public API (event ids are server generated) and is covered by an integration test instead.

---

## Cross-cutting lessons
1. **Counts of distinct inputs matter as much as correctness of one input.** The fence worked perfectly for every single key and still leaked in aggregate. Experiments that vary the input space (C12) find a different class of defect than unit tests.
2. **Deterministic interleavings beat luck.** C06 and the matching integration test use a gate to force the race; a stress test that "usually" hits the window proves little.
3. **Report the noise.** The latency numbers of case 1 moved between runs; the load counts did not. The write-up says which is which.
4. **Failed and inconclusive runs stay in `perf-lab/recorded/`**: C12's two failures, C08's two harness-related failures (connection resets of Docker Desktop's published port, fixed in the load helper by warming connections before the burst), and the C09 benchmark (INCONCLUSIVE, not re-run in this phase) are kept next to the passing runs.
