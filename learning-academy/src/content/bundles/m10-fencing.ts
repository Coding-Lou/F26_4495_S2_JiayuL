import type { ContentBundle } from "../schema"

/**
 * Module 10 — Version fencing and cache consistency.
 * Evidence: V4 migration (revision trigger + cache_invalidation_outbox), rc-populate.lua, rc-invalidate.lua,
 * rc-init-fence.lua, CaffeineEventCache watermarks, CacheInvalidationRelay, CacheInvalidationSubscriber,
 * L1Reconciler, readcache tests, docs/MULTI_LAYER_CACHE_DESIGN.md §8–§13, §23, §26,
 * docs/MULTI_LAYER_CACHE_CASE_STUDIES.md cases 2 and 3, perf-lab/recorded C06, C07, C11, C12.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m10-stale-population
    {
      id: "m10-stale-population",
      moduleId: "m10",
      order: 10,
      title: { en: "Stale cache population: the race that “delete on update” does not fix", zh: "陈旧回填：“更新时删除缓存”解决不了的竞态" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m08-four-layer-read-path", "m04-acid-mvcc-isolation"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Reader A misses the cache and loads event X from PostgreSQL: **status OPEN, revision 1**. Before A writes the result into the cache, an admin **cancels** X (revision 2, committed) and the invalidation deletes the cache entry. Then A — slow, maybe paused — writes its OPEN copy into the cache. Now the cache says OPEN for an event that is CANCELLED, and nothing will remove it until the TTL (180 s in Redis). Every textbook “update the DB, then delete the cache” design has this hole.",
        zh: "读者 A 缓存未命中，从 PostgreSQL 加载活动 X：**状态 OPEN、修订号 1**。在 A 把结果写入缓存之前，管理员**取消**了 X（修订号 2，已提交），失效操作删除了缓存条目。然后 A——很慢，也许被暂停了——把它的 OPEN 副本写进缓存。现在缓存显示一个已 CANCELLED 的活动为 OPEN，直到 TTL（Redis 中 180 秒）到期前没有任何东西会移除它。所有教科书式的“先更新数据库、再删除缓存”设计都有这个漏洞。",
      },
      prerequisiteKnowledge: {
        en: "Cache-aside and invalidation (Module 08). MVCC: a statement sees data committed before it started, so a value read *before* a commit is old the moment the commit lands.",
        zh: "Cache-aside 与失效（模块 08）。MVCC：语句只看到它开始前已提交的数据，所以在提交*之前*读到的值，在提交落地的那一刻就已经过时。",
      },
      naive: {
        explanation: {
          en: "Delete the cache entry after every update, and let readers repopulate it unconditionally.",
          zh: "每次更新后删除缓存条目，并让读者无条件地重新填充。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Delete-on-update with unconditional repopulation (not project code)", zh: "更新时删除 + 无条件回填（非项目代码）" },
          code: `// writer
repository.cancel(id);            // commit revision 2
redis.delete("event:" + id);      // invalidate

// reader (started earlier)
EventDetail e = repository.load(id);   // read revision 1 BEFORE the commit
// ... paused ...
redis.set("event:" + id, toJson(e));   // writes revision 1 AFTER the delete -> stale`,
        },
      },
      failure: {
        explanation: {
          en: "The delete and the reader's write are not ordered by anything. A TTL only bounds how long the stale value lives; it does not prevent it. Locking readers and writers together would couple the write path to Redis availability.",
          zh: "删除与读者的写入之间没有任何排序机制。TTL 只限定陈旧值能活多久，并不能阻止它出现。把读者和写者一起加锁，又会让写路径依赖 Redis 的可用性。",
        },
        playgroundId: "f-version-fencing",
        mermaid: `sequenceDiagram
  participant A as Reader A
  participant DB as PostgreSQL
  participant W as Writer (admin cancel)
  participant C as Cache
  A->>DB: SELECT (OPEN, rev 1)
  W->>DB: UPDATE status=CANCELLED (rev 2, commit)
  W->>C: DELETE entry
  A->>C: SET entry = OPEN rev 1
  Note over C: stale until TTL`,
      },
      solution: {
        en: "Make **every write carry a version** and let the cache **refuse older versions atomically**:\n\n1. PostgreSQL keeps a monotonic `revision` per event (a trigger bumps it on metadata changes).\n2. The payload and its revision are read **in one statement**, so a cached copy is always labelled with the revision it really has.\n3. The committed revision reaches Redis as a **fence** (“the highest revision known to be valid”), raised by the invalidation.\n4. Population goes through `rc-populate.lua`, which writes **only if candidate revision ≥ fence** (and not below the cached entry). A's revision-1 write after the fence moved to 2 returns **`STALE_VERSION`** and writes nothing.\n5. L1 is filled **only if L2 accepted**, and L1 keeps its own **watermark**, so the stale value cannot enter Caffeine either.\n\nThis is proven deterministically, not by luck: `EventDetailCacheIntegrationTests.aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine` uses a lab **gate** that pauses reader A after its PostgreSQL load and before its population. Lab **C06** repeats it against two real replicas with a real admin cancel through the API.\n\n**What the fence does *not* remove — the pre-invalidation window.** If A loads revision 1 *before* the commit and populates *before the invalidation arrives* (fence still 1), the write is accepted (`STORED`). The stale entry then lives until the invalidation lands, which deletes it (`rc-invalidate.lua` removes entries older than the committed revision). So staleness is **bounded by invalidation latency** (a few hundred milliseconds when healthy), not eliminated. `aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce` asserts exactly this window.",
        zh: "让**每次写入都携带版本**，并让缓存**原子地拒绝更旧的版本**：\n\n1. PostgreSQL 为每个活动维护单调递增的 `revision`（元数据变化时由触发器提升）。\n2. payload 与其修订号在**同一条语句**中读出，所以缓存副本总是标注着它真实拥有的修订号。\n3. 已提交的修订号作为**栅栏（fence）**到达 Redis（“已知有效的最高修订号”），由失效操作提升。\n4. 写入经过 `rc-populate.lua`，**只有候选修订号 ≥ 栅栏**（且不低于已缓存条目）时才写。栅栏升到 2 之后，A 写修订号 1 会返回 **`STALE_VERSION`** 且什么都不写。\n5. **只有 L2 接受**时才填充 L1，并且 L1 有自己的**水位线**，陈旧值也进不了 Caffeine。\n\n这是确定性地证明的，而不是靠运气：`EventDetailCacheIntegrationTests.aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine` 使用实验 **gate**，让读者 A 在 PostgreSQL 加载之后、写入之前暂停。实验 **C06** 在两个真实副本上、通过 API 发起真实的管理员取消来重复验证。\n\n**栅栏*没有*消除的——失效前窗口。** 如果 A 在提交*之前*加载修订号 1，并在*失效到达之前*写入（栅栏仍为 1），写入会被接受（`STORED`）。陈旧条目会一直存在到失效落地，然后被删除（`rc-invalidate.lua` 删除比已提交修订号更旧的条目）。所以陈旧性**受失效延迟限定**（健康时几百毫秒），而不是被消除。`aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce` 正是断言这个窗口。",
      },
      solutionMermaid: `sequenceDiagram
  participant A as Reader A
  participant DB as PostgreSQL
  participant R as Redis (fence)
  participant L1 as Caffeine
  A->>DB: SELECT payload, revision (1)
  Note over A: paused at the lab gate
  DB->>DB: admin cancel commits rev 2 + outbox row
  DB->>R: relay: rc-invalidate(2) fence = 2
  DB->>L1: relay: invalidate(2) watermark = 2
  A->>R: rc-populate(rev 1) STALE_VERSION
  Note over A,L1: L1 not filled; next read loads rev 2`,
      sourceRefs: [
        {
          ref: "m08.origin-sql",
          note: { en: "One statement returns the payload columns **and** `revision` from the same row: one committed observation. Without this, a payload could be labelled with a revision it does not have, and fencing would be meaningless.", zh: "一条语句从同一行同时返回 payload 各列**和** `revision`：一次已提交的观察。没有这一点，payload 可能被标上它并不拥有的修订号，栅栏就毫无意义。" },
        },
        {
          ref: "m10.populate-lua",
          note: { en: "Lines 36–38: `STALE_VERSION` when candidate < fence. Nothing is written unless the result starts with STORED (comment, line 12).", zh: "第 36–38 行：候选 < 栅栏时返回 `STALE_VERSION`。只有结果以 STORED 开头时才写入（第 12 行注释）。" },
          highlight: [12, 36, 37, 38],
        },
        {
          ref: "m08.rebuild",
          note: { en: "A rejected population never reaches L1: the `if (populate == null || populate.stored() || …)` guard. With the default `max-attempts = 2`, the reader retries once and returns the new version (`withTheDefaultRetryAReaderWhoseRebuildWasRejectedReturnsTheNewVersion`).", zh: "被拒绝的写入永远到不了 L1：`if (populate == null || populate.stored() || …)` 守卫。默认 `max-attempts = 2` 时，读者重试一次并返回新版本（`withTheDefaultRetryAReaderWhoseRebuildWasRejectedReturnsTheNewVersion`）。" },
          highlight: [173, 174, 178, 184, 185, 186],
        },
      ],
      testWalkthroughIds: ["wt.m10.stale-rebuild", "EventDetailCacheIntegrationTests#withTheDefaultRetryAReaderWhoseRebuildWasRejectedReturnsTheNewVersion", "CacheInvalidationIntegrationTests#aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce", "CaffeineEventCacheTests#aDelayedRebuildOfAnOldVersionCannotReplaceNewerStateOrPassTheWatermark"],
      tradeoffs: [
        { option: { en: "TTL only", zh: "只靠 TTL" }, pros: { en: "Zero code.", zh: "零代码。" }, cons: { en: "A stale entry lives the full TTL (180 s).", zh: "陈旧条目活满整个 TTL（180 秒）。" } },
        { option: { en: "Delayed double delete", zh: "延迟双删" }, pros: { en: "Common folk remedy.", zh: "常见的民间方案。" }, cons: { en: "Guesses a delay; a slower reader still wins. Not used here.", zh: "靠猜延迟；更慢的读者仍会赢。本项目未采用。" } },
        { option: { en: "Revision + Redis fence + atomic Lua populate + L1 watermark (chosen)", zh: "修订号 + Redis 栅栏 + 原子 Lua 写入 + L1 水位线（本项目方案）" }, pros: { en: "A monotonic version decides atomically; works for any slowness.", zh: "单调版本原子地裁决；对任何慢速都有效。" }, cons: { en: "Needs a revision column, a trigger, an outbox and fence recovery; leaves the pre-invalidation window.", zh: "需要修订列、触发器、Outbox 与栅栏恢复；仍留有失效前窗口。" } },
      ],
      failureScenarios: [
        { stage: { en: "Reader populates after the fence moved (C06)", zh: "栅栏移动后读者才写入（C06）" }, whatHappens: { en: "Latest run `20261130-223038-c06-abbb` PASS: A loaded revision 1; cancel → revision 2; fence and L1 watermark 2 after 402 ms (592 ms in `…-220758-c06-e0aa`, 409 ms in `…-202923-c06-2921`); `stale_version` = 1; L1 and L2 never held revision 1; the next read on both replicas returned CANCELLED; a join got 409 CANCELLED.", zh: "最新运行 `20261130-223038-c06-abbb` PASS：A 加载修订号 1；取消 → 修订号 2；402 毫秒后栅栏与 L1 水位线为 2（`…-220758-c06-e0aa` 中为 592 毫秒，`…-202923-c06-2921` 中为 409 毫秒）；`stale_version` = 1；L1 和 L2 从未保存修订号 1；两个副本上的下一次读取都返回 CANCELLED；报名得到 409 CANCELLED。" }, recovery: { en: "Nothing to recover — the stale write never happened.", zh: "无需恢复——陈旧写入从未发生。" } },
        { stage: { en: "Reader populates before the invalidation arrives", zh: "失效到达之前读者就写入" }, whatHappens: { en: "Fence still at the old revision → `STORED`: the cache holds the old value.", zh: "栅栏仍是旧修订号 → `STORED`：缓存保存了旧值。" }, recovery: { en: "The invalidation deletes any entry below the committed revision (L2) and raises the watermark (L1).", zh: "失效会删除低于已提交修订号的任何条目（L2）并提升水位线（L1）。" } },
      ],
      recall: [
        { prompt: { en: "Why does “update the DB, then delete the cache” still allow stale data?", zh: "为什么“先更新数据库、再删缓存”仍会出现陈旧数据？" }, answer: { en: "A reader that loaded the old value before the commit can write it into the cache after the delete; nothing orders the delete and that write.", zh: "在提交前加载旧值的读者可能在删除之后才写入缓存；没有任何机制对删除和这次写入排序。" } },
        { prompt: { en: "Which window does the fence not close?", zh: "栅栏关不上哪个窗口？" }, answer: { en: "Load before the commit + populate before the invalidation arrives: the write is accepted and lives until the invalidation deletes it.", zh: "提交前加载 + 失效到达前写入：写入被接受，并一直存在到失效将其删除。" } },
      ],
      quizIds: ["q.m10.delete-race", "q.m10.window-tf", "q.m10.stale-interview"],
      interviewIds: ["q.m10.stale-interview"],
      spoken: {
        s30: "Delete-on-update has a race: a slow reader that loaded the old version can write it back after the delete. We fence it: every cached value carries the database revision, and a Lua script in Redis refuses any population older than the fence, so the stale write is rejected and never reaches Caffeine either.",
        s60: "The classic cache-aside bug is that a reader loads version one, the writer commits version two and deletes the cache, and then the reader writes version one back. Deleting doesn't order anything. We added a revision maintained by a database trigger, read together with the payload, and a fence in Redis that the invalidation raises. Population is a Lua script that refuses a revision below the fence. We proved it deterministically with a gate that pauses the reader between load and write. What it doesn't eliminate is the window before the invalidation arrives — that's bounded to a few hundred milliseconds.",
        s120: "I'd draw the timeline: reader A selects revision one; an admin cancels, committing revision two and an outbox row in the same transaction; the relay raises the Redis fence to two and Caffeine's watermark to two; A resumes and calls rc-populate with revision one, which returns STALE_VERSION and writes nothing; because the population wasn't stored, L1 isn't filled; with the default retry A reloads and returns revision two. We test exactly that order with a lab gate rather than sleeps, and lab C06 repeats it with a real cancel on two replicas: the fence advanced about four hundred milliseconds after the commit, the stale write was rejected once, and sampling every fifteen milliseconds never saw revision one in either layer. I'm careful about the claim, though: if A had populated before the invalidation arrived, the fence would still have been one and the write would be stored — the invalidation then deletes it. So it's bounded staleness, not prevention of every stale read.",
      },
      summary: {
        keyPoints: [
          { en: "Delete-on-update cannot order a slow reader's write; a version can.", zh: "更新时删除无法对慢读者的写入排序；版本可以。" },
          { en: "Payload + revision in one statement; fence in Redis; atomic refusal in Lua.", zh: "payload + 修订号同一条语句；Redis 中的栅栏；Lua 中的原子拒绝。" },
          { en: "Rejected populations never reach L1.", zh: "被拒绝的写入永远到不了 L1。" },
          { en: "The pre-invalidation window remains: bounded, not eliminated.", zh: "失效前窗口依然存在：有界，但未消除。" },
        ],
        misconceptions: [
          { en: "“Delete after update is safe.” — Not against a reader that loaded before the commit.", zh: "“更新后删除就安全。”——对提交前已加载的读者无效。" },
          { en: "“The fence makes the cache strongly consistent.” — It prevents regressions, not the invalidation delay.", zh: "“栅栏让缓存强一致。”——它防止版本回退，但不能消除失效延迟。" },
        ],
      },
      glossary: ["g.version-fence", "g.bounded-staleness"],
      playgrounds: ["f-version-fencing"],
      experiments: ["C06"],
    },

    // ------------------------------------------------------------------ m10-version-fence
    {
      id: "m10-version-fence",
      moduleId: "m10",
      order: 20,
      title: { en: "Revisions and version fences: rc-populate, watermarks, fencing vs ownership tokens", zh: "修订号与版本栅栏：rc-populate、水位线、fencing token 与所有权令牌" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m10-stale-population", "m09-distributed-lock-lease", "m05-lua-scripting-semantics"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The fence idea is simple; the details decide whether it works. Who increments the revision — application code that a native UPDATE might bypass? What if the fence key is evicted from Redis? What if revisions exceed 2^53 and Lua numbers lose precision? What if two invalidations arrive out of order? And how is this different from the lock's ownership token?",
        zh: "栅栏的思想很简单，细节决定成败。谁来递增修订号——可能被原生 UPDATE 绕过的应用代码吗？栅栏 Key 被 Redis 淘汰了怎么办？修订号超过 2^53、Lua 数字丢失精度怎么办？两次失效乱序到达怎么办？它和锁的所有权令牌又有何不同？",
      },
      prerequisiteKnowledge: {
        en: "Database triggers (BEFORE / AFTER, `NEW` / `OLD`); Lua scripts are atomic but have no rollback; `ConcurrentMap.compute` runs atomically per key.",
        zh: "数据库触发器（BEFORE / AFTER，`NEW` / `OLD`）；Lua 脚本原子执行但没有回滚；`ConcurrentMap.compute` 对每个 Key 原子执行。",
      },
      naive: {
        explanation: {
          en: "Use JPA `@Version`, compare revisions with `tonumber` in Lua, give the fence the same TTL as the data, and treat a missing fence as “no constraint”.",
          zh: "使用 JPA `@Version`，在 Lua 中用 `tonumber` 比较修订号，给栅栏与数据相同的 TTL，并把缺失的栅栏当作“没有约束”。",
        },
        code: {
          lang: "lua",
          generic: true,
          caption: { en: "Fragile fence (not project code)", zh: "脆弱的栅栏（非项目代码）" },
          code: `local fence = tonumber(redis.call('GET', KEYS[2]) or '0')   -- missing fence = 0 = "anything goes"
if tonumber(ARGV[1]) < fence then return 'STALE' end           -- doubles: imprecise above 2^53
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
redis.call('PEXPIRE', KEYS[2], ARGV[3])                         -- fence expires with the data`,
        },
      },
      failure: {
        explanation: {
          en: "`@Version` is not incremented by native UPDATEs (`tryCancelEvent`), seeds or manual SQL — a cancel would not bump it. A fence that expires with the data lets a stale rebuild arriving after expiry pass. A missing fence treated as 0 accepts any old payload after a Redis restart. Lua numbers are doubles: two revisions above 2^53 can compare equal.",
          zh: "原生 UPDATE（`tryCancelEvent`）、种子数据或手写 SQL 不会递增 `@Version`——取消操作不会提升它。与数据一起过期的栅栏，会让过期后才到达的陈旧重建通过。把缺失栅栏当作 0，会在 Redis 重启后接受任何旧 payload。Lua 数字是双精度浮点：超过 2^53 的两个修订号可能比较为相等。",
        },
        playgroundId: "f-version-fencing",
      },
      solution: {
        en: "**1. The revision is owned by the database (V4 migration).** `group_events.revision BIGINT NOT NULL DEFAULT 1`. A `BEFORE UPDATE` trigger sets `NEW.revision := OLD.revision + 1` when any metadata column `IS DISTINCT FROM` its old value (organizer, trail, title, description, capacity, starts/ends, status, registration window, created_at), otherwise `NEW.revision := OLD.revision` — so **a statement cannot set it** (`aStatementCannotSetTheRevision`). Because it is a trigger, JPA, the native UPDATEs (`tryReserveSeat`, `tryReleaseSeat`, `tryCancelEvent`), seeds and manual SQL are all covered (ADR-1). The JPA entity maps it `insertable = false, updatable = false`.\n\n**2. The fence key** `…:{id}:fence` holds the highest revision known to be valid. For a real revision (≥ 1) it has **no TTL** — it outlives the data entry, so a stale rebuild that arrives after the data expired is still refused (`theFenceSurvivesTheExpiryOfTheDataEntry`). (Revision-0 fences expire: see *Fence-key growth*.)\n\n**3. `rc-populate.lua`** (KEYS data, fence, lock; ARGV revision, json, ttl, token, requireOwner), atomic, nothing written unless the result starts with STORED:\n1. `requireOwner` and `GET lock ≠ token` → `LOCK_NOT_OWNED`;\n2. fence missing → `FENCE_MISSING` (**missing ≠ valid**, ADR-7);\n3. candidate < fence → `STALE_VERSION`;\n4. candidate < cached `v` → `SUPERSEDED` (never go backwards, even with a reset fence);\n5. `HSET v b`, `PEXPIRE`, and if candidate > fence, `SET fence` → `STORED_ADVANCED`, else `STORED`.\n\n**4. Decimal-string comparison.** `cmp(a, b)` compares lengths first, then lexicographically — exact for any non-negative integer, so no precision loss above 2^53 (ADR-9, `revisionsAbove2Pow53AreComparedExactly`).\n\n**5. Fence recovery.** On `FENCE_MISSING`, `populateWithFenceRecovery` reads the current revision from PostgreSQL (`loadRevision`, through the bulkhead), calls `rc-init-fence.lua` (raise to at least that value) and retries once. Even if the fence is re-initialised to a stale value, step 4 protects a newer entry (`aLostFenceNeverLetsAnOlderPayloadReplaceANewerEntry`).\n\n**6. The L1 watermark.** `CaffeineEventCache` keeps per-key the highest revision seen. `putIfNewer` refuses `revision < watermark` and `old.revision > revision`; `invalidate` raises the watermark first, then removes an older entry. Both run inside `entries.asMap().compute(id, …)` → totally ordered per key (2000-round race test). The watermark is read **once** inside compute (a review fix: a second read could see it expire and NPE).\n\n**Three different numbers — never confuse them** (design doc §7):\n| Concept | What | Protects |\n|---|---|---|\n| Lock ownership token | random UUID in the lock key | only the holder releases / populates under the lock |\n| Resource revision | monotonic bigint in the DB row | “is this payload already stale?” |\n| Monotonic fencing token | a counter incremented on every lock grant | **not used** — the revision plays the fencing role (ADR-6) |\n\nA classic fencing token (Kleppmann) is issued by the lock service and checked by the storage. Here the *data itself* carries a monotonic version, checked by the storage (Redis Lua), so no extra counter is needed.",
        zh: "**1. 修订号由数据库拥有（V4 迁移）。** `group_events.revision BIGINT NOT NULL DEFAULT 1`。`BEFORE UPDATE` 触发器在任何元数据列与旧值 `IS DISTINCT FROM` 时设 `NEW.revision := OLD.revision + 1`（organizer、trail、title、description、capacity、开始/结束时间、status、报名窗口、created_at），否则设 `NEW.revision := OLD.revision`——所以**语句无法设置它**（`aStatementCannotSetTheRevision`）。由于是触发器，JPA、原生 UPDATE（`tryReserveSeat`、`tryReleaseSeat`、`tryCancelEvent`）、种子数据和手写 SQL 全都覆盖（ADR-1）。JPA 实体以 `insertable = false, updatable = false` 映射它。\n\n**2. 栅栏 Key** `…:{id}:fence` 保存已知有效的最高修订号。真实修订号（≥ 1）的栅栏**没有 TTL**——它比数据条目活得更久，所以数据过期后才到达的陈旧重建仍会被拒绝（`theFenceSurvivesTheExpiryOfTheDataEntry`）。（修订号 0 的栅栏会过期：见《栅栏 Key 增长》。）\n\n**3. `rc-populate.lua`**（KEYS：data、fence、lock；ARGV：revision、json、ttl、token、requireOwner），原子执行，结果不以 STORED 开头就不写：\n1. `requireOwner` 且 `GET lock ≠ token` → `LOCK_NOT_OWNED`；\n2. 栅栏缺失 → `FENCE_MISSING`（**缺失 ≠ 有效**，ADR-7）；\n3. 候选 < 栅栏 → `STALE_VERSION`；\n4. 候选 < 已缓存的 `v` → `SUPERSEDED`（绝不回退，即使栅栏被重置）；\n5. `HSET v b`、`PEXPIRE`，若候选 > 栅栏则 `SET fence` → `STORED_ADVANCED`，否则 `STORED`。\n\n**4. 十进制字符串比较。** `cmp(a, b)` 先比较长度，再按字典序比较——对任何非负整数都精确，超过 2^53 也不丢精度（ADR-9，`revisionsAbove2Pow53AreComparedExactly`）。\n\n**5. 栅栏恢复。** 遇到 `FENCE_MISSING` 时，`populateWithFenceRecovery` 从 PostgreSQL 读取当前修订号（`loadRevision`，经过隔板），调用 `rc-init-fence.lua`（至少提升到该值）并重试一次。即使栅栏被重置为陈旧值，第 4 步也会保护更新的条目（`aLostFenceNeverLetsAnOlderPayloadReplaceANewerEntry`）。\n\n**6. L1 水位线。** `CaffeineEventCache` 按 Key 保存见过的最高修订号。`putIfNewer` 拒绝 `revision < watermark` 和 `old.revision > revision`；`invalidate` 先提升水位线，再移除更旧的条目。两者都在 `entries.asMap().compute(id, …)` 内执行 → 按 Key 全序（2000 轮竞态测试）。水位线在 compute 内只读**一次**（评审修复：第二次读取可能看到它过期而 NPE）。\n\n**三个不同的数字——绝不能混淆**（设计文档 §7）：\n| 概念 | 是什么 | 保护什么 |\n|---|---|---|\n| 锁所有权令牌 | 锁 Key 中的随机 UUID | 只有持有者能在锁下释放 / 写入 |\n| 资源修订号 | 数据库行中的单调 bigint | “这个 payload 是否已陈旧？” |\n| 单调 fencing token | 每次授予锁时递增的计数器 | **未使用**——由修订号承担栅栏角色（ADR-6） |\n\n经典的 fencing token（Kleppmann）由锁服务签发、由存储检查。这里由*数据本身*携带单调版本，由存储（Redis Lua）检查，所以不需要额外计数器。",
      },
      sourceRefs: [
        {
          ref: "m10.v4-migration",
          note: { en: "Lines 35–52: the `BEFORE UPDATE` revision function — both branches assign `NEW.revision`, so any value a statement writes is overwritten. Lines 54–62: the `AFTER` trigger writes the outbox row when the revision changed (or on INSERT). Lines 64–70: the trigger definitions.", zh: "第 35–52 行：`BEFORE UPDATE` 修订函数——两个分支都给 `NEW.revision` 赋值，语句写入的任何值都会被覆盖。第 54–62 行：`AFTER` 触发器在修订号变化（或 INSERT）时写 Outbox 行。第 64–70 行：触发器定义。" },
          highlight: [20, 37, 38, 41, 45, 47, 56, 57, 58, 64, 65, 66, 68, 69, 70],
          io: {
            transaction: { en: "Both triggers run inside the writer's transaction: commit ⇒ revision and outbox row exist; rollback ⇒ neither.", zh: "两个触发器都在写者的事务内运行：提交 ⇒ 修订号与 Outbox 行都存在；回滚 ⇒ 都不存在。" },
          },
        },
        {
          ref: "m10.populate-lua",
          note: { en: "The five steps in order. `cmp` (lines 15–23) is the decimal-string comparator. Only lines 45–50 write, after every check passed — the Lua “validate first, write last” rule from Module 05.", zh: "按顺序的五个步骤。`cmp`（第 15–23 行）是十进制字符串比较器。只有第 45–50 行写入，且在所有检查通过之后——这正是模块 05 的 Lua “先校验、后写入”规则。" },
          highlight: [15, 16, 17, 18, 19, 25, 27, 32, 33, 34, 36, 37, 40, 41, 42, 45, 46, 47, 48, 49, 51],
          io: {
            input: { en: "KEYS: data hash, fence, lock. ARGV: candidate revision, envelope JSON, TTL ms, token or '', '1' to require ownership.", zh: "KEYS：data hash、fence、lock。ARGV：候选修订号、envelope JSON、TTL 毫秒、令牌或 ''、'1' 表示要求所有权。" },
            output: { en: "STORED, STORED_ADVANCED, LOCK_NOT_OWNED, FENCE_MISSING, STALE_VERSION or SUPERSEDED.", zh: "STORED、STORED_ADVANCED、LOCK_NOT_OWNED、FENCE_MISSING、STALE_VERSION 或 SUPERSEDED。" },
            sideEffects: { en: "Only on STORED*: HSET data {v, b}, PEXPIRE data, maybe SET fence.", zh: "仅在 STORED* 时：HSET data {v, b}、PEXPIRE data，可能 SET fence。" },
          },
        },
        {
          ref: "m10.fence-recovery",
          note: { en: "`FENCE_MISSING` → `origin.loadRevision(id).orElse(0L)` → `initFence` → retry once. Each outcome increments a fence metric (`fence.accepted`, `fence.rejected{reason}`, `fence.advanced`, `fence.recovery`).", zh: "`FENCE_MISSING` → `origin.loadRevision(id).orElse(0L)` → `initFence` → 重试一次。每种结果都递增一个栅栏指标（`fence.accepted`、`fence.rejected{reason}`、`fence.advanced`、`fence.recovery`）。" },
          highlight: [279, 280, 281, 282, 283, 284],
        },
        {
          ref: "m10.l1-put-if-newer",
          note: { en: "Inside `compute`: read the watermark once (line 90); refuse below it (92); refuse going backwards (95); record a watermark only for revision ≥ 1 (98–102).", zh: "在 `compute` 内：只读一次水位线（第 90 行）；低于它就拒绝（92）；拒绝回退（95）；只为修订号 ≥ 1 记录水位线（98–102）。" },
          highlight: [89, 90, 92, 93, 95, 96, 98, 101],
        },
        {
          ref: "m10.l1-invalidate",
          note: { en: "Raise the watermark first (118–119), then remove an older entry (121–123); a duplicate or older invalidation changes nothing. Line 114 also bumps the list epoch.", zh: "先提升水位线（118–119），再移除更旧的条目（121–123）；重复或更旧的失效什么都不改变。第 114 行还会提升列表 epoch。" },
          highlight: [114, 116, 118, 119, 121, 122, 123],
        },
        {
          ref: "m10.entity-revision",
          note: { en: "`insertable = false, updatable = false`: the application never writes the column; the database default (1) and the trigger own it.", zh: "`insertable = false, updatable = false`：应用从不写这一列；由数据库默认值（1）和触发器拥有它。" },
        },
        {
          ref: "m10.populate-result",
          note: { en: "The Java enum mirrors the script's six results; `stored()` is true for STORED and STORED_ADVANCED only.", zh: "Java 枚举与脚本的六种结果对应；只有 STORED 和 STORED_ADVANCED 的 `stored()` 为 true。" },
        },
      ],
      testWalkthroughIds: ["wt.m10.l1-watermark-2000-rounds", "wt.m10.revision-trigger-seats", "RedisReadCacheIntegrationTests#aPopulationOlderThanTheFenceIsRejectedAndWritesNothing", "RedisReadCacheIntegrationTests#theFenceSurvivesTheExpiryOfTheDataEntry", "RedisReadCacheIntegrationTests#aLostFenceNeverLetsAnOlderPayloadReplaceANewerEntry", "RedisReadCacheIntegrationTests#revisionsAbove2Pow53AreComparedExactly", "EventRevisionTriggerTests#aStatementCannotSetTheRevision", "EventRevisionTriggerTests#theNativeCancelStatementAdvancesTheRevision"],
      tradeoffs: [
        { option: { en: "JPA @Version", zh: "JPA @Version" }, pros: { en: "No SQL.", zh: "无需 SQL。" }, cons: { en: "Native UPDATEs, seeds and manual SQL bypass it.", zh: "原生 UPDATE、种子数据和手写 SQL 会绕过它。" } },
        { option: { en: "DB trigger revision (chosen)", zh: "数据库触发器维护修订号（本项目方案）" }, pros: { en: "Covers every write path; cannot be set by a statement; future edit endpoints need no cache code.", zh: "覆盖所有写路径；语句无法设置；未来的编辑接口无需缓存代码。" }, cons: { en: "PL/pgSQL now runs on every seats_taken update too; its overhead has not been measured (§26.1).", zh: "PL/pgSQL 现在在每次 seats_taken 更新时也会运行；其开销尚未测量（§26.1）。" } },
        { option: { en: "Lock-service fencing token", zh: "锁服务签发的 fencing token" }, pros: { en: "Standard answer for lock-protected storage.", zh: "受锁保护存储的标准答案。" }, cons: { en: "An extra counter; still needs a version for invalidation ordering — the revision already provides both.", zh: "多一个计数器；失效排序仍需要版本——修订号已同时提供两者。" } },
      ],
      failureScenarios: [
        { stage: { en: "Fence evicted or Redis restarted", zh: "栅栏被淘汰或 Redis 重启" }, whatHappens: { en: "Populate → FENCE_MISSING; recovery reads the DB revision, re-initialises the fence, retries once.", zh: "写入 → FENCE_MISSING；恢复流程读取数据库修订号，重新初始化栅栏，重试一次。" }, recovery: { en: "If the recovery query is refused by the bulkhead, the loaded value is returned uncached.", zh: "若恢复查询被隔板拒绝，已加载的值被不缓存地返回。" } },
        { stage: { en: "Invalidations arrive out of order (3 before 2)", zh: "失效乱序到达（3 先于 2）" }, whatHappens: { en: "rc-invalidate(3) → ADVANCED; rc-invalidate(2) → NOOP; duplicate 3 → NOOP.", zh: "rc-invalidate(3) → ADVANCED；rc-invalidate(2) → NOOP；重复的 3 → NOOP。" }, recovery: { en: "Monotonic by design (`invalidationsAreMonotonicDuplicateAndOutOfOrderSafe`).", zh: "设计上单调（`invalidationsAreMonotonicDuplicateAndOutOfOrderSafe`）。" } },
        { stage: { en: "Rebuild slower than watermark retention (10 min)", zh: "重建比水位线保留期（10 分钟）还慢" }, whatHappens: { en: "L1 may accept an old value; the Redis fence still refuses it in L2, and L1 is filled only if L2 accepted.", zh: "L1 可能接受旧值；Redis 栅栏仍会在 L2 拒绝它，而 L1 只在 L2 接受时才填充。" }, recovery: { en: "Accepted limitation; rebuilds are bounded by seconds.", zh: "已接受的局限；重建时间以秒为界。" } },
      ],
      recall: [
        { prompt: { en: "List rc-populate's checks in order.", zh: "按顺序列出 rc-populate 的检查。" }, answer: { en: "Ownership (if required) → fence present → candidate ≥ fence → candidate ≥ cached v → write (+ raise fence if higher).", zh: "所有权（若要求）→ 栅栏存在 → 候选 ≥ 栅栏 → 候选 ≥ 已缓存 v → 写入（若更高则提升栅栏）。" } },
        { prompt: { en: "Why compare revisions as strings?", zh: "为什么把修订号当作字符串比较？" }, answer: { en: "Lua numbers are doubles; length-then-lexicographic comparison of decimal strings is exact for any size.", zh: "Lua 数字是双精度浮点；先比较长度再按字典序比较十进制字符串，对任意大小都精确。" } },
        { prompt: { en: "Ownership token vs revision vs fencing token?", zh: "所有权令牌 vs 修订号 vs fencing token？" }, answer: { en: "Token: random, proves lock ownership. Revision: monotonic DB version, proves freshness. Fencing token: counter per lock grant — not used; the revision plays that role.", zh: "令牌：随机，证明锁所有权。修订号：单调的数据库版本，证明新鲜度。fencing token：每次授锁递增的计数器——未使用；由修订号承担该角色。" } },
      ],
      quizIds: ["q.m10.populate-predict", "q.m10.string-compare", "q.m10.three-numbers", "q.m10.fence-interview"],
      exerciseId: "ex.fenced-populate",
      interviewIds: ["q.m10.fence-interview"],
      spoken: {
        s30: "A database trigger maintains a monotonic revision per event. Redis keeps a fence — the highest valid revision — and every population is a Lua script that refuses anything older than the fence or than the cached entry. Caffeine has the same rule with a per-key watermark.",
        s60: "The revision is owned by the database: a BEFORE UPDATE trigger bumps it only on metadata changes and overwrites any value a statement tries to set, so native SQL is covered too. The fence in Redis has no TTL for real events. rc-populate checks, atomically: lock ownership if required, fence present, candidate not below the fence, not below the cached entry — only then it writes. A missing fence is recovered from the database, never trusted. Revisions are compared as decimal strings so nothing breaks above two to the fifty-three. And the lock token is not the fence: the token proves ownership, the revision proves freshness.",
        s120: "Let me go layer by layer. In PostgreSQL, revision is a bigint with default one; the BEFORE UPDATE trigger compares the metadata columns with IS DISTINCT FROM and sets NEW.revision to old plus one or to old, so a statement can't set it, and the AFTER trigger writes an outbox row when it changes — both in the writer's transaction. JPA's @Version wouldn't cover our native cancel statement. In Redis, the populate script returns one of six results; the important ones are FENCE_MISSING — we reload the revision and re-init the fence, because missing isn't valid — STALE_VERSION, and SUPERSEDED, which protects a newer entry even if the fence was reset low. In Caffeine, put and invalidate both run inside compute for the key, with invalidate raising the watermark before deleting. People often ask about fencing tokens: a classic one is issued per lock grant and checked by storage; here the data already carries a monotonic version checked atomically by storage, so the revision is the fence and the lock token only proves ownership.",
      },
      summary: {
        keyPoints: [
          { en: "Revision owned by a DB trigger; statements cannot set it; covers native SQL.", zh: "修订号由数据库触发器拥有；语句无法设置；覆盖原生 SQL。" },
          { en: "Fence (≥ 1) has no TTL; missing fence → recover from DB, never trust.", zh: "栅栏（≥ 1）没有 TTL；栅栏缺失 → 从数据库恢复，绝不信任。" },
          { en: "rc-populate: owner → fence present → ≥ fence → ≥ cached → write; decimal-string compare.", zh: "rc-populate：所有者 → 栅栏存在 → ≥ 栅栏 → ≥ 已缓存 → 写入；十进制字符串比较。" },
          { en: "L1 watermark rules inside compute; token ≠ revision ≠ fencing token.", zh: "L1 水位线规则在 compute 内执行；令牌 ≠ 修订号 ≠ fencing token。" },
        ],
        misconceptions: [
          { en: "“A missing fence means nothing to protect.” — It means *unknown*; recover it first.", zh: "“栅栏缺失意味着没东西要保护。”——它意味着*未知*；先恢复。" },
          { en: "“The lock token is our fencing token.” — It is random, not monotonic; the revision fences.", zh: "“锁令牌就是我们的 fencing token。”——它是随机的、非单调；由修订号承担栅栏作用。" },
        ],
      },
      glossary: ["g.version-fence", "g.fencing-token", "g.l1-watermark"],
      playgrounds: ["f-version-fencing"],
      experiments: ["C06", "C01"],
    },

    // ------------------------------------------------------------------ m10-invalidation-outbox
    {
      id: "m10-invalidation-outbox",
      moduleId: "m10",
      order: 30,
      title: { en: "Reliable invalidation: the transactional outbox and CacheInvalidationRelay", zh: "可靠失效：事务性 Outbox 与 CacheInvalidationRelay" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m10-version-fence", "m04-transactions-in-spring"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An admin cancels an event. The UPDATE commits. Then the JVM is killed before it tells Redis. If the invalidation was an in-memory “after commit” callback, it is gone: the cache keeps serving OPEN for up to 180 s, and nothing will ever retry. The invalidation intent must be **as durable as the change itself**.",
        zh: "管理员取消了一个活动，UPDATE 已提交。然后 JVM 在通知 Redis 之前被杀掉了。如果失效只是内存中的“提交后”回调，它就丢了：缓存最长 180 秒内继续返回 OPEN，而且永远不会有人重试。失效意图必须**与变更本身一样持久**。",
      },
      prerequisiteKnowledge: {
        en: "Transactions: commit makes all writes of a transaction durable together; `SELECT … FOR UPDATE SKIP LOCKED` skips rows locked by others. Spring `TransactionTemplate`. The dual-write problem (Module 13 covers the domain outbox).",
        zh: "事务：提交让事务中的所有写入一起持久化；`SELECT … FOR UPDATE SKIP LOCKED` 跳过被他人锁住的行。Spring `TransactionTemplate`。双写问题（模块 13 讲领域 Outbox）。",
      },
      naive: {
        explanation: {
          en: "`@TransactionalEventListener(phase = AFTER_COMMIT)` that calls Redis.",
          zh: "用 `@TransactionalEventListener(phase = AFTER_COMMIT)` 调用 Redis。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "After-commit callback (not project code)", zh: "提交后回调（非项目代码）" },
          code: `@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
void onEventChanged(EventChanged e) {
    redis.delete(cacheKey(e.id()));   // crash between commit and here = invalidation lost forever
}`,
        },
      },
      failure: {
        explanation: {
          en: "There is a window between the database commit and the callback. A crash, an OOM kill, a deployment, or Redis being down inside that window loses the invalidation. Retrying in memory does not survive a restart.",
          zh: "数据库提交与回调之间存在窗口。在此窗口内发生崩溃、OOM 被杀、部署，或 Redis 宕机，失效就会丢失。内存中的重试无法跨越重启。",
        },
        mermaid: `sequenceDiagram
  participant App
  participant DB as PostgreSQL
  participant R as Redis
  App->>DB: UPDATE status=CANCELLED; COMMIT
  Note over App: process killed here
  App--xR: invalidate (never sent)
  Note over R: stale OPEN entry until TTL`,
      },
      solution: {
        en: "**Write the intent in the same transaction (ADR-2).** The V4 `AFTER INSERT OR UPDATE` trigger inserts `(resource_type 'event', resource_id, revision)` into `cache_invalidation_outbox` whenever the revision changed (or on INSERT). Commit ⇒ the row exists; rollback ⇒ it does not (`aRolledBackChangeLeavesNoRevisionAndNoOutboxRow`). A trigger, not application code, so every write path is covered.\n\n**Deliver it with a relay.** `CacheInvalidationRelay.poll()` runs every **200 ms** (`@Scheduled(fixedDelay)`). `runOnce()` opens **one database transaction** and:\n1. `SELECT id, resource_id, revision, created_at FROM cache_invalidation_outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED` — several replicas share the rows; no row is processed by two relays at once (`relaysThatShareTheOutboxPublishEveryRowExactlyOnce`).\n2. For each row: **(a) this JVM's L1 `invalidate` first** (the row is committed, so local invalidation is always correct — a review fix); **(b) `rc-invalidate.lua`** raises the Redis fence and deletes an older entry — **throws if Redis is down → the whole batch rolls back**; **(c) publish** `id|revision|commitMillis` on Pub/Sub for the other JVMs; metrics including invalidation lag.\n3. Stops early after a **1 s batch budget** so a slow Redis cannot hold the scheduler thread or the row locks.\n4. `UPDATE … SET published_at = clock_timestamp() WHERE id = ANY(?)` for the rows done; commit.\n\nPublished rows older than **1 h** (`relay.retention`) are deleted every 60 s. Failures are logged at most every 30 s.\n\n**Delivery semantics: at least once.** A row can be applied twice — e.g. Redis and Pub/Sub succeeded but the `published_at` commit failed. That is harmless because **every consumer is monotonic**: `rc-invalidate.lua` only raises the fence and only deletes entries older than the revision; L1 `invalidate` only raises the watermark. Duplicates and reordering change nothing (`duplicateAndOutOfOrderInvalidationsDoNotRegressAWarmCache`). (The test name says “exactly once” about two relays never publishing the same row *concurrently* — `SKIP LOCKED` — not about end-to-end delivery.)\n\n**The commit-to-invalidation window** is the poll delay plus the relay's work while healthy (C07: both replicas cleared ~119 ms after the cancel request in the latest run), and “the outage plus recovery” while Redis is down.\n\n**CDC mode** (Module 12): `activity.read-cache.invalidation.mode` = `OUTBOX_RELAY` (default) | `CDC` | `BOTH`. In CDC mode Debezium delivers the change and the relay does not poll; it only trims the outbox (rows older than the retention, in batches of 1000, ≤ 50 batches per run) so the table cannot grow forever.",
        zh: "**在同一事务中写入意图（ADR-2）。** V4 的 `AFTER INSERT OR UPDATE` 触发器在修订号变化（或 INSERT）时向 `cache_invalidation_outbox` 插入 `(resource_type 'event', resource_id, revision)`。提交 ⇒ 行存在；回滚 ⇒ 行不存在（`aRolledBackChangeLeavesNoRevisionAndNoOutboxRow`）。用触发器而非应用代码，所以覆盖所有写路径。\n\n**用 relay 投递。** `CacheInvalidationRelay.poll()` 每 **200 毫秒**运行一次（`@Scheduled(fixedDelay)`）。`runOnce()` 开启**一个数据库事务**并：\n1. `SELECT id, resource_id, revision, created_at FROM cache_invalidation_outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`——多个副本分摊行；任何一行都不会同时被两个 relay 处理（`relaysThatShareTheOutboxPublishEveryRowExactlyOnce`）。\n2. 对每一行：**(a) 先让本 JVM 的 L1 `invalidate`**（行已提交，本地失效总是正确的——评审修复）；**(b) `rc-invalidate.lua`** 提升 Redis 栅栏并删除更旧的条目——**Redis 宕机时抛异常 → 整批回滚**；**(c) 在 Pub/Sub 上发布** `id|revision|commitMillis` 给其他 JVM；记录包括失效延迟在内的指标。\n3. 超过 **1 秒批处理预算**就提前停止，慢 Redis 无法长期占用调度线程或行锁。\n4. 对已处理的行执行 `UPDATE … SET published_at = clock_timestamp() WHERE id = ANY(?)`；提交。\n\n超过 **1 小时**（`relay.retention`）的已发布行每 60 秒清理一次。失败日志最多每 30 秒一条。\n\n**投递语义：至少一次（At-least-once）。** 一行可能被应用两次——比如 Redis 和 Pub/Sub 已成功但 `published_at` 提交失败。这无害，因为**所有消费者都是单调的**：`rc-invalidate.lua` 只提升栅栏、只删除比该修订号更旧的条目；L1 `invalidate` 只提升水位线。重复和乱序都不会改变任何东西（`duplicateAndOutOfOrderInvalidationsDoNotRegressAWarmCache`）。（测试名中的“exactly once”说的是两个 relay 永远不会*同时*发布同一行——`SKIP LOCKED`——而不是端到端投递。）\n\n**提交到失效的窗口**健康时是轮询延迟加 relay 的处理时间（C07：最新运行中两个副本都在取消请求后约 119 毫秒清除），Redis 宕机时则是“故障时长加恢复时间”。\n\n**CDC 模式**（模块 12）：`activity.read-cache.invalidation.mode` = `OUTBOX_RELAY`（默认）| `CDC` | `BOTH`。CDC 模式下由 Debezium 投递变更，relay 不再轮询；它只清理 Outbox（超过保留期的行，每批 1000 行，每次运行最多 50 批），防止表无限增长。",
      },
      solutionMermaid: `flowchart LR
  W[UPDATE group_events] --> T1[BEFORE trigger: revision + 1]
  T1 --> T2[AFTER trigger: INSERT outbox row, same tx]
  T2 --> C[(COMMIT)]
  C --> R[CacheInvalidationRelay every 200 ms]
  R -->|FOR UPDATE SKIP LOCKED, 1 tx| L[this JVM L1.invalidate]
  L --> I[rc-invalidate.lua: fence up, older entry deleted]
  I --> P[PUBLISH id-revision-commitMillis]
  P --> M[UPDATE published_at; COMMIT]
  I -.->|Redis down: exception| RB[ROLLBACK, retry next tick]`,
      sourceRefs: [
        {
          ref: "m10.v4-migration",
          note: { en: "Lines 13–17 explain the outbox; lines 22–33 the table and its two partial indexes (unpublished by id for the relay, published by time for cleanup); lines 54–62 the AFTER trigger function.", zh: "第 13–17 行解释 Outbox；第 22–33 行是表及其两个部分索引（relay 用的未发布行按 id、清理用的已发布行按时间）；第 54–62 行是 AFTER 触发器函数。" },
          highlight: [13, 14, 15, 16, 17, 22, 32, 33, 56, 57, 58],
        },
        {
          ref: "m10.relay-class-doc",
          note: { en: "The contract in prose: steps 1–4 in one transaction with SKIP LOCKED, at-least-once delivery, monotonic consumers, and the stated window (poll delay + work, default 200 ms).", zh: "用文字写成的契约：步骤 1–4 在一个带 SKIP LOCKED 的事务中、至少一次投递、单调消费者，以及明确的窗口（轮询延迟 + 处理，默认 200 毫秒）。" },
        },
        {
          ref: "m10.relay-run-once",
          note: { en: "L1 first (line 123), then Redis (124, throws → rollback), then publish (126), budget check (130), then mark only the processed rows (135).", zh: "先 L1（第 123 行），再 Redis（124，抛异常 → 回滚），再发布（126），预算检查（130），最后只标记已处理的行（135）。" },
          highlight: [106, 107, 108, 109, 119, 123, 124, 126, 128, 130, 131, 135, 136],
          io: {
            output: { en: "Number of rows published in this batch.", zh: "本批发布的行数。" },
            sideEffects: { en: "L1 invalidations, Redis fence/entry updates, Pub/Sub messages, published_at updates.", zh: "L1 失效、Redis 栅栏/条目更新、Pub/Sub 消息、published_at 更新。" },
            transaction: { en: "One `TransactionTemplate` transaction holding the row locks for the whole batch (≤ 1 s budget).", zh: "一个 `TransactionTemplate` 事务，在整批期间持有行锁（≤ 1 秒预算）。" },
            failure: { en: "Redis failure → exception → rollback; rows stay unpublished and are retried next tick. The local L1 was already invalidated (correct, since the row is committed).", zh: "Redis 故障 → 异常 → 回滚；行保持未发布，下个周期重试。本地 L1 已经失效（正确，因为行已提交）。" },
          },
        },
        {
          ref: "m10.invalidate-lua",
          note: { en: "Idempotent and monotonic: raise the fence only if higher (19–24); delete the entry only if its `v` is lower (26–31). Returns ADVANCED_REMOVED / ADVANCED / REMOVED / NOOP.", zh: "幂等且单调：只在更高时提升栅栏（19–24）；只在条目 `v` 更低时删除（26–31）。返回 ADVANCED_REMOVED / ADVANCED / REMOVED / NOOP。" },
          highlight: [19, 20, 21, 22, 26, 27, 28, 29],
        },
      ],
      testWalkthroughIds: ["wt.m10.crash-delivery", "CacheInvalidationIntegrationTests#whileRedisIsDownTheOutboxKeepsTheIntentAndDeliversItAfterRecovery", "CacheInvalidationIntegrationTests#relaysThatShareTheOutboxPublishEveryRowExactlyOnce", "EventRevisionTriggerTests#aRolledBackChangeLeavesNoRevisionAndNoOutboxRow", "EventRevisionTriggerTests#theOutboxRowIsCommittedAtomicallyWithTheChange", "EventDetailCacheIntegrationTests#duplicateAndOutOfOrderInvalidationsDoNotRegressAWarmCache", "CacheInvalidationRelayModeTests#cdcModeOnlyTrimsOutboxRowsOlderThanTheRetentionWhetherOrNotPublished"],
      tradeoffs: [
        { option: { en: "AFTER_COMMIT listener", zh: "AFTER_COMMIT 监听器" }, pros: { en: "Immediate, no table.", zh: "即时、无需表。" }, cons: { en: "Lost on crash between commit and callback.", zh: "提交与回调之间崩溃即丢失。" } },
        { option: { en: "Trigger-written outbox + polling relay (chosen)", zh: "触发器写 Outbox + 轮询 relay（本项目方案）" }, pros: { en: "Atomic with the change; survives crashes and Redis outages; covers every write path.", zh: "与变更原子；能扛崩溃和 Redis 故障；覆盖所有写路径。" }, cons: { en: "Up to ~200 ms extra latency; a table to clean; at-least-once needs monotonic consumers.", zh: "最多约 200 毫秒额外延迟；需要清理一张表；至少一次投递要求消费者单调。" } },
        { option: { en: "Debezium CDC (Module 12)", zh: "Debezium CDC（模块 12）" }, pros: { en: "No polling; reads the WAL.", zh: "不轮询；读取 WAL。" }, cons: { en: "Kafka + Connect infrastructure; replication slot risk. Available as `CDC` / `BOTH` mode.", zh: "需要 Kafka + Connect 基础设施；复制槽风险。可作为 `CDC` / `BOTH` 模式使用。" } },
      ],
      failureScenarios: [
        { stage: { en: "Process killed right after commit", zh: "提交后进程立即被杀" }, whatHappens: { en: "The outbox row is committed and unpublished.", zh: "Outbox 行已提交且未发布。" }, recovery: { en: "Any running or restarted relay delivers it (`aChangeCommittedJustBeforeACrashIsDeliveredByTheNextInstance`).", zh: "任何运行中或重启的 relay 都会投递它（`aChangeCommittedJustBeforeACrashIsDeliveredByTheNextInstance`）。" } },
        { stage: { en: "Redis down during the relay batch", zh: "relay 批处理期间 Redis 宕机" }, whatHappens: { en: "Local L1 already invalidated; `rc-invalidate` throws; batch rolls back; rows stay.", zh: "本地 L1 已失效；`rc-invalidate` 抛异常；批次回滚；行保留。" }, recovery: { en: "Delivered after Redis recovers; this JVM stopped serving the old value immediately.", zh: "Redis 恢复后投递；本 JVM 立即停止返回旧值。" } },
        { stage: { en: "published_at commit fails after publish", zh: "发布后 published_at 提交失败" }, whatHappens: { en: "Rows are re-delivered next tick: a duplicate invalidation.", zh: "下个周期重新投递：一次重复失效。" }, recovery: { en: "Harmless — monotonic consumers return NOOP.", zh: "无害——单调消费者返回 NOOP。" } },
      ],
      recall: [
        { prompt: { en: "Why is the outbox row written by a trigger instead of an AFTER_COMMIT listener?", zh: "为什么 Outbox 行由触发器写，而不是 AFTER_COMMIT 监听器？" }, answer: { en: "The trigger runs inside the writer's transaction, so a committed change always has a committed invalidation intent; an after-commit callback is lost if the process dies in between.", zh: "触发器在写者的事务内运行，所以已提交的变更总有已提交的失效意图；提交后回调在进程中途死亡时会丢失。" } },
        { prompt: { en: "Why are duplicate invalidations harmless?", zh: "为什么重复失效无害？" }, answer: { en: "rc-invalidate only raises the fence and deletes older entries; L1 invalidate only raises the watermark. Re-applying the same or an older revision is a NOOP.", zh: "rc-invalidate 只提升栅栏并删除更旧的条目；L1 invalidate 只提升水位线。重复应用相同或更旧的修订号就是 NOOP。" } },
        { prompt: { en: "Why does the relay invalidate the local L1 before Redis?", zh: "为什么 relay 先失效本地 L1 再处理 Redis？" }, answer: { en: "The row is committed, so local invalidation is always correct; doing it first keeps this JVM fresh even when the Redis part fails and the batch rolls back.", zh: "行已提交，本地失效总是正确的；先做它可以让本 JVM 在 Redis 部分失败、批次回滚时仍保持新鲜。" } },
      ],
      quizIds: ["q.m10.after-commit-tx", "q.m10.skip-locked", "q.m10.relay-order", "q.m10.outbox-interview"],
      interviewIds: ["q.m10.outbox-interview"],
      spoken: {
        s30: "A database trigger writes a cache-invalidation outbox row in the same transaction as every metadata change, so a committed change always has a committed invalidation. A relay polls every two hundred milliseconds with FOR UPDATE SKIP LOCKED, applies it to Caffeine, Redis and Pub/Sub, and marks it published — at least once, which is safe because every consumer is monotonic.",
        s60: "An after-commit listener loses the invalidation if the process dies between commit and the callback. So the V4 trigger inserts the outbox row inside the writer's transaction. The relay runs every two hundred milliseconds in one transaction: select unpublished rows with FOR UPDATE SKIP LOCKED so replicas share them, invalidate local Caffeine first, run the invalidate Lua script on Redis, publish on Pub/Sub, then set published_at. If Redis is down the batch rolls back and retries. Delivery is at least once; duplicates and reordering are harmless because the fence and watermark only go up.",
        s120: "Two decisions matter. First, where the intent is written: a trigger, in the same transaction, so commit implies an outbox row and rollback implies none — we test both, plus a crash right after commit that a restarted instance delivers. Second, how it's delivered: a polling relay with FOR UPDATE SKIP LOCKED, batch of a hundred, a one-second budget so a slow Redis can't hold the scheduler or the locks. Order inside a row: local L1 first, because the row's committed and that's always correct; then rc-invalidate, which throws if Redis is down and rolls the batch back; then a Pub/Sub publish; then published_at. That's at-least-once, so the consumers are designed to be monotonic — the script raises the fence and deletes only older entries, Caffeine raises the watermark. In the lab, the cancel was visible on both replicas about a hundred twenty milliseconds after the request. And there's a CDC mode with Debezium where the relay stops polling and only trims the table.",
      },
      summary: {
        keyPoints: [
          { en: "Trigger writes the outbox row in the writer's transaction (commit ⇔ intent).", zh: "触发器在写者事务中写 Outbox 行（提交 ⇔ 意图）。" },
          { en: "Relay: 200 ms, FOR UPDATE SKIP LOCKED, L1 → rc-invalidate → publish → published_at, one tx, 1 s budget.", zh: "Relay：200 毫秒、FOR UPDATE SKIP LOCKED、L1 → rc-invalidate → 发布 → published_at、一个事务、1 秒预算。" },
          { en: "At-least-once delivery; monotonic consumers make duplicates/reordering harmless.", zh: "至少一次投递；单调消费者让重复/乱序无害。" },
          { en: "Window ≈ poll delay + work while healthy; outage + recovery while Redis is down.", zh: "窗口 ≈ 健康时轮询延迟 + 处理；Redis 宕机时为故障 + 恢复。" },
        ],
        misconceptions: [
          { en: "“SKIP LOCKED gives exactly-once delivery.” — It prevents concurrent double processing; delivery is at least once.", zh: "“SKIP LOCKED 带来恰好一次投递。”——它防止并发重复处理；投递仍是至少一次。" },
          { en: "“The outbox makes the cache strongly consistent.” — It makes invalidation durable, not instant.", zh: "“Outbox 让缓存强一致。”——它让失效持久，而不是即时。" },
        ],
      },
      glossary: ["g.m10-invalidation-outbox", "g.bounded-staleness"],
      playgrounds: ["g-cross-instance"],
      experiments: ["C07", "C06"],
    },

    // ------------------------------------------------------------------ m10-pubsub-cross-instance
    {
      id: "m10-pubsub-cross-instance",
      moduleId: "m10",
      order: 40,
      title: { en: "Cross-instance L1 invalidation with Redis Pub/Sub", zh: "用 Redis Pub/Sub 实现跨实例 L1 失效" },
      depth: "core",
      estMinutes: 40,
      prereqs: ["m10-invalidation-outbox", "m06-streams-consumer-groups"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Only one replica's relay processes an outbox row. That replica clears its own Caffeine and Redis — but replica 2 still holds the old event in **its** Caffeine for up to 15 s. Every JVM must hear about every invalidation. Which Redis feature broadcasts to all of them, and what happens when one of them is not listening?",
        zh: "只有一个副本的 relay 处理某个 Outbox 行。该副本清除了自己的 Caffeine 和 Redis——但副本 2 的 **Caffeine** 里仍保存旧活动，最长 15 秒。每个 JVM 都必须听到每一次失效。哪个 Redis 功能能广播给所有 JVM？其中一个没在听时又会怎样？",
      },
      prerequisiteKnowledge: {
        en: "Redis Streams consumer groups (Module 06): each entry goes to **one** consumer of the group. Redis Pub/Sub: every subscriber connected at publish time receives the message; nothing is stored.",
        zh: "Redis Streams 消费者组（模块 06）：每条消息只给组内**一个**消费者。Redis Pub/Sub：发布时已连接的所有订阅者都会收到消息；不存储任何东西。",
      },
      naive: {
        explanation: {
          en: "Reuse the registration Streams consumer-group pattern for L1 invalidation.",
          zh: "照搬报名使用的 Streams 消费者组模式来做 L1 失效。",
        },
        code: {
          lang: "text",
          generic: true,
          caption: { en: "Wrong tool (not project code)", zh: "用错工具（非项目代码）" },
          code: `XADD cache-invalidations * id <uuid> revision 2
XREADGROUP GROUP l1-invalidators replica-1 ...   # replica-1 gets it
XREADGROUP GROUP l1-invalidators replica-2 ...   # replica-2 does NOT: the group SHARES entries`,
        },
      },
      failure: {
        explanation: {
          en: "A consumer group load-balances: each entry goes to one replica, so the others never invalidate their L1. That is ideal for work distribution (registrations) and wrong for broadcast (cache invalidation).",
          zh: "消费者组做的是负载均衡：每条消息只给一个副本，其他副本永远不会失效自己的 L1。这对分发工作（报名）很理想，对广播（缓存失效）却是错的。",
        },
        playgroundId: "g-cross-instance",
      },
      solution: {
        en: "**Redis Pub/Sub broadcast (ADR-3).** After `rc-invalidate`, the relay calls `RedisReadCache.publish(id, revision, commitMillis)` → `convertAndSend(\"otc:read-cache:v1:invalidate\", \"id|revision|commitMillis\")`.\n\n**Every instance subscribes.** `ReadCacheConfig` registers a `RedisMessageListenerContainer` on the **primary** connection factory (a subscription is a long-lived connection of its own and must not use the bounded-timeout read-cache connection) with `CacheInvalidationSubscriber` on that channel. `onMessage` parses the body and calls `l1.invalidate(id, revision)`, records `invalidation.processed{source=pubsub}` and the lag from `commitMillis`; an unreadable message is counted (`pubsub_parse`) and ignored.\n\nThe relaying JVM also receives its own message — a duplicate of the invalidation it already applied locally (C07 shows replica 2 with relay 1 and pub/sub 1). Harmless: L1 `invalidate` is monotonic.\n\n**Pub/Sub is fire-and-forget.** A JVM that is down, partitioned or reconnecting at publish time **misses the message**, and Redis does not keep it. The design accepts that and adds two fallbacks: the **anti-entropy sweep** (`L1Reconciler`, ≤ 3 s, next lesson) and the **L1 TTL** (≤ 15 s). A lab switch (`droppingInvalidations`) simulates a missed message (C11).\n\nAll three components (relay, reconciler, subscriber) and the listener container are `@ConditionalOnProperty(activity.read-cache.enabled)`, so they do not run when the cache is disabled (a review fix).",
        zh: "**Redis Pub/Sub 广播（ADR-3）。** 执行 `rc-invalidate` 之后，relay 调用 `RedisReadCache.publish(id, revision, commitMillis)` → `convertAndSend(\"otc:read-cache:v1:invalidate\", \"id|revision|commitMillis\")`。\n\n**每个实例都订阅。** `ReadCacheConfig` 在**主**连接工厂上注册一个 `RedisMessageListenerContainer`（订阅本身是一条长连接，不能使用有界超时的读缓存连接），并把 `CacheInvalidationSubscriber` 挂到该频道。`onMessage` 解析消息体并调用 `l1.invalidate(id, revision)`，记录 `invalidation.processed{source=pubsub}` 以及根据 `commitMillis` 计算的延迟；无法解析的消息会被计数（`pubsub_parse`）并忽略。\n\n执行 relay 的 JVM 也会收到自己的消息——这是它已在本地应用过的失效的重复（C07 显示副本 2 的 relay 为 1、pub/sub 为 1）。无害：L1 `invalidate` 是单调的。\n\n**Pub/Sub 是发后即忘（fire-and-forget）。** 发布时宕机、被分区或正在重连的 JVM 会**错过消息**，Redis 也不会保留它。设计接受这一点，并增加两层兜底：**反熵扫描**（`L1Reconciler`，≤ 3 秒，下一课）和 **L1 TTL**（≤ 15 秒）。实验开关（`droppingInvalidations`）用来模拟丢失消息（C11）。\n\n三个组件（relay、reconciler、subscriber）和监听容器都带 `@ConditionalOnProperty(activity.read-cache.enabled)`，缓存关闭时不会运行（评审修复）。",
      },
      solutionMermaid: `flowchart LR
  R1[Replica 1 relay] -->|L1.invalidate| A1[Replica 1 Caffeine]
  R1 -->|rc-invalidate| RS[(Redis fence + data)]
  R1 -->|PUBLISH otc:read-cache:v1:invalidate| CH((Pub/Sub channel))
  CH --> S1[Replica 1 subscriber: duplicate, NOOP]
  CH --> S2[Replica 2 subscriber]
  S2 --> A2[Replica 2 Caffeine.invalidate]
  CH -.->|missed while disconnected| X[L1Reconciler 3 s / L1 TTL 15 s]`,
      sourceRefs: [
        {
          ref: "m10.subscriber",
          note: { en: "The Javadoc names the limitation and its remedy: fire-and-forget, hence `L1Reconciler` and the L1 TTL. `onMessage`: lab drop switch, parse `id|revision|commitMillis`, monotonic `invalidate`, lag metric, tolerant parsing.", zh: "Javadoc 写明了局限及其补救：发后即忘，因此有 `L1Reconciler` 和 L1 TTL。`onMessage`：实验丢弃开关、解析 `id|revision|commitMillis`、单调 `invalidate`、延迟指标、容错解析。" },
          highlight: [15, 16, 17, 18, 38, 44, 45, 46, 47, 49, 50, 53, 54],
        },
        {
          ref: "m10.listener-container",
          note: { en: "The subscription uses the primary connection factory, and the bean is conditional on the cache being enabled.", zh: "订阅使用主连接工厂，并且该 Bean 仅在缓存启用时创建。" },
        },
        {
          ref: "m10.redis-publish",
          note: { en: "One `convertAndSend` on the read-cache connection — wrapped in `call`, so a Redis failure throws and rolls back the relay batch.", zh: "在读缓存连接上执行一次 `convertAndSend`——包在 `call` 里，所以 Redis 故障会抛异常并回滚 relay 批次。" },
        },
      ],
      testWalkthroughIds: ["CacheInvalidationIntegrationTests#twoInstancesBothDropTheirL1WhenOneRelaysTheInvalidation", "wt.m10.missed-notification", "ReadCacheApiAndAdmissionTests#anAdminCancelIsVisibleInTheCachedDetailOnceTheInvalidationIsDelivered"],
      tradeoffs: [
        { option: { en: "Streams consumer group", zh: "Streams 消费者组" }, pros: { en: "Durable, acknowledged.", zh: "持久、有确认。" }, cons: { en: "Shares entries instead of broadcasting — wrong semantics for L1 invalidation.", zh: "分摊消息而不是广播——对 L1 失效来说语义错误。" } },
        { option: { en: "Pub/Sub + anti-entropy + TTL (chosen)", zh: "Pub/Sub + 反熵 + TTL（本项目方案）" }, pros: { en: "True broadcast, millisecond delivery, no state; misses healed within ~3 s.", zh: "真正的广播、毫秒级投递、无状态；丢失在约 3 秒内被修复。" }, cons: { en: "Lossy by design; needs the sweep and Redis for healing.", zh: "设计上会丢；修复需要扫描和 Redis。" } },
        { option: { en: "One stream per instance, or Redis keyspace notifications", zh: "每实例一个 Stream，或 Redis keyspace 通知" }, pros: { en: "Durable per instance / built-in.", zh: "每实例持久 / 内置。" }, cons: { en: "Membership management, or also fire-and-forget. Not used.", zh: "需要管理成员，或同样是发后即忘。未采用。" } },
      ],
      failureScenarios: [
        { stage: { en: "Replica disconnected during publish", zh: "发布时副本断连" }, whatHappens: { en: "It never receives the message and keeps serving the old L1 entry.", zh: "它永远收不到消息，继续返回旧的 L1 条目。" }, recovery: { en: "`L1Reconciler` compares its L1 with the Redis fence within 3 s; without Redis, the 15 s L1 TTL.", zh: "`L1Reconciler` 在 3 秒内把 L1 与 Redis 栅栏比较；没有 Redis 时依靠 15 秒 L1 TTL。" } },
        { stage: { en: "Malformed message", zh: "格式错误的消息" }, whatHappens: { en: "Counted as `pubsub_parse` and ignored (warning logged).", zh: "计为 `pubsub_parse` 并忽略（记录警告）。" }, recovery: { en: "The sweep heals any effect.", zh: "扫描修复任何影响。" } },
        { stage: { en: "C07 healthy path", zh: "C07 健康路径" }, whatHappens: { en: "Latest run `20261130-223041-c07-3ace` PASS: fence and L2 at revision 2 and both replicas' L1 invalidated 119 ms after the cancel request; next reads CANCELLED on both.", zh: "最新运行 `20261130-223041-c07-3ace` PASS：取消请求后 119 毫秒，栅栏与 L2 为修订号 2，两个副本的 L1 都已失效；两侧下一次读取都是 CANCELLED。" }, recovery: { en: "Earlier run `…-202926-c07-50f8` measured 187 ms.", zh: "较早运行 `…-202926-c07-50f8` 测得 187 毫秒。" } },
      ],
      recall: [
        { prompt: { en: "Why Pub/Sub and not a Streams consumer group for L1 invalidation?", zh: "为什么 L1 失效用 Pub/Sub 而不用 Streams 消费者组？" }, answer: { en: "Every instance must receive every message; a consumer group delivers each entry to only one consumer.", zh: "每个实例都必须收到每条消息；消费者组每条消息只交给一个消费者。" } },
        { prompt: { en: "What happens to a message published while a replica is reconnecting?", zh: "副本重连期间发布的消息会怎样？" }, answer: { en: "It is lost for that replica; the anti-entropy sweep (≤ 3 s) or the L1 TTL (≤ 15 s) heals it.", zh: "对该副本而言就丢了；由反熵扫描（≤ 3 秒）或 L1 TTL（≤ 15 秒）修复。" } },
      ],
      quizIds: ["q.m10.pubsub-decision", "q.m10.pubsub-duplicate-tf", "q.m10.pubsub-interview"],
      interviewIds: ["q.m10.pubsub-interview"],
      spoken: {
        s30: "Each replica has its own Caffeine, so after the relay invalidates Redis it publishes the revision on a Redis Pub/Sub channel and every replica's subscriber invalidates its L1. Pub/Sub can lose messages, so a reconciler and the L1 TTL bound the damage.",
        s60: "Cross-instance invalidation needs broadcast, which is why we use Pub/Sub, not a Streams consumer group — a group would give each message to only one replica. The relay publishes id, revision and commit time; every instance's subscriber calls Caffeine's monotonic invalidate. The publishing replica gets its own message too, which is a harmless duplicate. Pub/Sub is fire-and-forget: a replica that's reconnecting misses messages. So there's an anti-entropy sweep every three seconds that compares L1 with the Redis fences, and the fifteen-second L1 TTL as the last bound.",
        s120: "The key point is choosing semantics: work distribution versus broadcast. Registrations use a Streams consumer group because each admission should be processed once. Cache invalidation is the opposite: every JVM must apply every message. So the relay publishes 'id|revision|commitMillis' on otc:read-cache:v1:invalidate, and each instance has a listener container — on the primary connection, since a subscription is long-lived — that calls invalidate on Caffeine. Because invalidate raises a watermark and only removes older entries, duplicates, including the relay's own echo, and reordering do nothing. The cost is that Pub/Sub has no persistence. We measured both sides in the lab: healthy, both replicas cleared in about a hundred twenty milliseconds; with the message deliberately dropped, the second replica stayed stale for about one second with the sweep and fifteen seconds without it.",
      },
      summary: {
        keyPoints: [
          { en: "Broadcast needed → Pub/Sub; work distribution → Streams consumer groups.", zh: "需要广播 → Pub/Sub；分发工作 → Streams 消费者组。" },
          { en: "Message `id|revision|commitMillis`; subscriber calls monotonic L1 invalidate.", zh: "消息 `id|revision|commitMillis`；订阅者调用单调的 L1 invalidate。" },
          { en: "Fire-and-forget: misses healed by L1Reconciler (≤ 3 s) or L1 TTL (≤ 15 s).", zh: "发后即忘：丢失由 L1Reconciler（≤ 3 秒）或 L1 TTL（≤ 15 秒）修复。" },
          { en: "C07: both replicas cleared ~119 ms after the cancel request (latest run).", zh: "C07：最新运行中两个副本在取消请求后约 119 毫秒清除。" },
        ],
        misconceptions: [
          { en: "“Pub/Sub guarantees delivery.” — Only to subscribers connected at that moment.", zh: "“Pub/Sub 保证投递。”——只对当时已连接的订阅者。" },
          { en: "“A lost message is a bug.” — It is an accepted, bounded case with an explicit fallback.", zh: "“丢消息就是 bug。”——它是被接受的、有界的情况，并有明确的兜底。" },
        ],
      },
      glossary: ["g.m10-pubsub-broadcast", "g.anti-entropy"],
      playgrounds: ["g-cross-instance"],
      experiments: ["C07", "C11"],
    },

    // ------------------------------------------------------------------ m10-anti-entropy-staleness
    {
      id: "m10-anti-entropy-staleness",
      moduleId: "m10",
      order: 50,
      title: { en: "Anti-entropy, bounded staleness and what is (not) guaranteed", zh: "反熵、有界陈旧，以及什么被保证、什么没有" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m10-pubsub-cross-instance"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An interviewer asks: “So is your cache consistent?” “Yes” is wrong; “eventually” is vague. You need a precise contract: which properties always hold, how stale a read can be in each failure situation and why, how a missed invalidation heals, and what the design explicitly does **not** promise — including what happens if Redis is restored from an old snapshot.",
        zh: "面试官问：“那你们的缓存是一致的吗？”回答“是”是错的；回答“最终一致”又太含糊。你需要一份精确的契约：哪些性质永远成立、每种故障情况下读取最多有多旧及原因、丢失的失效如何修复，以及设计明确**不**承诺什么——包括 Redis 从旧快照恢复时会发生什么。",
      },
      prerequisiteKnowledge: {
        en: "Fence, watermark, outbox relay and Pub/Sub (previous lessons). Eventual consistency = replicas converge if updates stop; bounded staleness = convergence within a stated bound under stated assumptions.",
        zh: "栅栏、水位线、Outbox relay 与 Pub/Sub（前几课）。最终一致性 = 更新停止后副本会收敛；有界陈旧 = 在明确假设下于明确上限内收敛。",
      },
      naive: {
        explanation: {
          en: "Rely on Pub/Sub alone and claim “invalidation is immediate”.",
          zh: "只依赖 Pub/Sub，并声称“失效是即时的”。",
        },
      },
      failure: {
        explanation: {
          en: "A replica that missed one message serves the old value for the full 15 s L1 TTL — and you cannot state any bound if you do not know which mechanism provides it. Lab C11 drops one Pub/Sub message on purpose: with the sweep disabled replica 2 stayed stale **15,041 ms** (bounded only by the TTL).",
          zh: "错过一条消息的副本会在整个 15 秒 L1 TTL 内返回旧值——如果你不知道是哪个机制提供了上限，就说不出任何上限。实验 C11 故意丢弃一条 Pub/Sub 消息：关闭扫描时，副本 2 保持陈旧 **15,041 毫秒**（仅由 TTL 限定）。",
        },
        playgroundId: "g-cross-instance",
      },
      solution: {
        en: "**Anti-entropy — `L1Reconciler`.** Every **3 s** (`reconcile.interval-ms`), `sweep()`:\n1. takes up to **500** resident L1 keys (`residentKeys(batchSize)`) — a **rotating window**, so with more than 500 entries every key is checked within ceil(size / 500) sweeps (a review fix: it used to check the same first 500 forever);\n2. reads all their fences with **one `MGET`** (`RedisReadCache.fences`);\n3. for every entry whose revision < fence, calls `l1.invalidate(id, fence)` (`invalidation.processed{source=reconcile}`).\nIt **needs Redis**: when Redis is unavailable it returns 0 and the L1 TTL is the bound.\n\n**Bounded staleness — the contract** (design doc §13, measured where noted):\n\n| Situation | Old value can appear for at most |\n|---|---|\n| Healthy: relay + Pub/Sub | commit → relay poll (≤ 200 ms) + work + Pub/Sub ms — **a few hundred ms** (C07: ~119 ms, C06: fence advanced 402 ms after commit) |\n| One replica missed the Pub/Sub message, sweep on | **+ ≤ 3 s** (C11 latest `20261130-220828-c11-4010`: **990 ms**; earlier `…-203331-c11-fdc4`: 836 ms) |\n| Message missed and sweep off / Redis also down | that L1 entry's TTL, **≤ 15 s** (C11: **15,041 ms**; earlier 14,992 ms) |\n| L2 while Redis is unavailable | not readable; outbox keeps the intent, delivered after recovery |\n| Negative entry covering a newly created event | ≤ 3 s (L1) / 10 s (L2) before the creation's invalidation arrives |\n| `registeredCount` | ≤ 1 s cache + ~1 s persistence lag |\n| Event list page | ≤ 5 s (L1-only list cache) |\n\nThese are **upper bounds under assumptions** — the relay runs, Redis is available within the relay's poll period, clocks are only used for the lag metric — **not SLAs**. Under a network partition no immediate invalidation is claimed.\n\n**Always guaranteed (by code + tests):** PostgreSQL is the only authority; fences and watermarks are monotonic; a population older than the fence or the cached entry is never written; a rejected population never enters L1; duplicate or out-of-order invalidations never regress anything; every committed metadata change has a committed outbox row; **admission never depends on cache freshness**.\n\n**Not guaranteed:** strong consistency or read-your-writes; the **pre-invalidation window** (a reader that loaded the old revision before the commit can populate it before the invalidation arrives — it is then removed); protection beyond the 10-min watermark retention (TTL only); behaviour under partitions; multi-host or Redis Cluster (only standalone Redis and two local Docker replicas were tested).\n\n**Redis snapshot restoration (design doc §23, §26.5).** If Redis is restored from an older RDB/AOF, fences can be **behind** the database, old data entries come back, and outbox rows that were already marked published are **not re-applied**. Old L2 entries then live until their TTL (180 s ± 20 %), and the reconciler cannot heal L1 against a stale fence. The documented mitigation is operational: after any restore or flush, change `activity.read-cache.namespace` from `v1` to `v2` on every instance so old keys are never read (never touching the admission keys `groupevent:*`). That runbook is an accepted **follow-up task, not implemented**; the local demo uses `appendonly yes`, which reduces the risk.",
        zh: "**反熵（Anti-entropy）——`L1Reconciler`。** 每 **3 秒**（`reconcile.interval-ms`），`sweep()`：\n1. 取最多 **500** 个驻留在 L1 的 Key（`residentKeys(batchSize)`）——**轮转窗口**，所以超过 500 个条目时，每个 Key 会在 ceil(size / 500) 次扫描内被检查到（评审修复：以前永远只检查前 500 个）；\n2. 用**一次 `MGET`** 读取它们的全部栅栏（`RedisReadCache.fences`）；\n3. 对每个修订号 < 栅栏的条目调用 `l1.invalidate(id, fence)`（`invalidation.processed{source=reconcile}`）。\n它**需要 Redis**：Redis 不可用时返回 0，此时 L1 TTL 是上限。\n\n**有界陈旧——契约**（设计文档 §13，注明处为实测）：\n\n| 情况 | 旧值最多可能出现多久 |\n|---|---|\n| 健康：relay + Pub/Sub | 提交 → relay 轮询（≤ 200 毫秒）+ 处理 + Pub/Sub 毫秒级——**几百毫秒**（C07：约 119 毫秒；C06：提交后 402 毫秒栅栏推进） |\n| 某副本错过 Pub/Sub 消息，扫描开启 | **+ ≤ 3 秒**（C11 最新 `20261130-220828-c11-4010`：**990 毫秒**；较早 `…-203331-c11-fdc4`：836 毫秒） |\n| 消息丢失且扫描关闭 / Redis 也宕机 | 该 L1 条目的 TTL，**≤ 15 秒**（C11：**15,041 毫秒**；较早 14,992 毫秒） |\n| Redis 不可用时的 L2 | 不可读；Outbox 保留意图，恢复后投递 |\n| 负缓存遮蔽新创建的活动 | 创建的失效到达前 ≤ 3 秒（L1）/ 10 秒（L2） |\n| `registeredCount` | ≤ 1 秒缓存 + 约 1 秒持久化延迟 |\n| 活动列表页 | ≤ 5 秒（仅 L1 的列表缓存） |\n\n这些是**在假设条件下的上限**——relay 在运行、Redis 在 relay 轮询周期内可用、时钟只用于延迟指标——**不是 SLA**。网络分区时不声称即时失效。\n\n**始终保证（由代码 + 测试）：** PostgreSQL 是唯一权威；栅栏和水位线单调；比栅栏或已缓存条目更旧的写入永远不会写入；被拒绝的写入永远进不了 L1；重复或乱序失效永远不会造成回退；每个已提交的元数据变更都有已提交的 Outbox 行；**准入永远不依赖缓存的新鲜度**。\n\n**不保证：** 强一致性或读己之写；**失效前窗口**（提交前加载了旧修订号的读者可能在失效到达前写入——之后会被移除）；超过 10 分钟水位线保留期的保护（只剩 TTL）；分区下的行为；多主机或 Redis Cluster（只测试过单机 Redis 和两个本地 Docker 副本）。\n\n**Redis 快照恢复（设计文档 §23、§26.5）。** 如果 Redis 从较旧的 RDB/AOF 恢复，栅栏可能**落后**于数据库，旧数据条目回来了，而已标记为已发布的 Outbox 行**不会被重新应用**。旧的 L2 条目会一直存在到 TTL（180 秒 ± 20%），而 reconciler 无法根据陈旧的栅栏修复 L1。文档给出的缓解是运维层面的：任何恢复或清空之后，在所有实例上把 `activity.read-cache.namespace` 从 `v1` 改为 `v2`，让旧 Key 永远不被读取（绝不触碰准入 Key `groupevent:*`）。该运行手册是已接受的**后续任务，尚未实现**；本地演示使用 `appendonly yes`，降低了风险。",
      },
      solutionMermaid: `flowchart TB
  C[Commit rev N] --> R[Relay 200 ms]
  R --> F[Redis fence = N]
  R --> P[Pub/Sub]
  P -->|delivered| L1A[Replica L1 invalidated: ms]
  P -.->|missed| SW[L1Reconciler every 3 s: MGET fences, drop rev below fence]
  SW --> L1B[Replica L1 healed: up to 3 s]
  F -.->|Redis down too| TTL[L1 TTL: up to 15 s]`,
      sourceRefs: [
        {
          ref: "m10.reconciler",
          note: { en: "Whole class, 67 lines. `@Scheduled` every 3 s gated by two switches; `sweep()` is public so tests drive it. Redis unavailable → return 0 (TTL is the bound).", zh: "整个类 67 行。`@Scheduled` 每 3 秒执行，受两个开关控制；`sweep()` 是 public，方便测试驱动。Redis 不可用 → 返回 0（TTL 是上限）。" },
          highlight: [13, 14, 15, 16, 37, 39, 46, 52, 53, 54, 59, 60],
        },
        {
          ref: "m10.resident-keys",
          note: { en: "The rotating window: `sweepCursor.getAndAdd(max)` moves the start each call, so every resident key is eventually checked.", zh: "轮转窗口：`sweepCursor.getAndAdd(max)` 每次调用移动起点，最终每个驻留 Key 都会被检查。" },
        },
        {
          ref: "m10.redis-fences-mget",
          note: { en: "One `multiGet` for up to 500 fences — one round trip per sweep, not 500.", zh: "一次 `multiGet` 读取最多 500 个栅栏——每次扫描一次往返，而不是 500 次。" },
        },
      ],
      testWalkthroughIds: ["wt.m10.missed-notification", "CaffeineEventCacheTests#theSweepWindowRotatesSoEveryResidentKeyIsEventuallyChecked", "CacheInvalidationIntegrationTests#aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce", "ReadCacheApiAndAdmissionTests#aCachedOpenEventNeverLetsAnAdmissionThroughAfterTheEventWasCancelled"],
      tradeoffs: [
        { option: { en: "TTL only as the fallback", zh: "只用 TTL 兜底" }, pros: { en: "No extra Redis traffic.", zh: "没有额外 Redis 流量。" }, cons: { en: "A missed message costs up to 15 s of staleness (C11 sweep-off).", zh: "错过一条消息要付出最长 15 秒的陈旧（C11 关闭扫描）。" } },
        { option: { en: "Sweep every 3 s with one MGET (chosen)", zh: "每 3 秒一次 MGET 扫描（本项目方案）" }, pros: { en: "Misses heal in ≤ 3 s; one round trip per sweep.", zh: "丢失在 ≤ 3 秒内修复；每次扫描一次往返。" }, cons: { en: "Needs Redis; >500 entries take several sweeps to cover.", zh: "需要 Redis；超过 500 个条目需要多次扫描才能覆盖。" } },
        { option: { en: "Shorter L1 TTL", zh: "更短的 L1 TTL" }, pros: { en: "Tighter worst case without Redis.", zh: "没有 Redis 时最坏情况更紧。" }, cons: { en: "More L2 traffic and rebuilds on every replica.", zh: "每个副本的 L2 流量与重建更多。" } },
      ],
      failureScenarios: [
        { stage: { en: "C11: one Pub/Sub message dropped on replica 2", zh: "C11：副本 2 丢弃一条 Pub/Sub 消息" }, whatHappens: { en: "Sweep on: fresh after 990 ms with 9 stale reads, reconcile processed 1. Sweep off: fresh after 15,041 ms with 144 stale reads. The healthy replica cleared in 253 / 110 ms.", zh: "扫描开启：990 毫秒后恢复新鲜，期间 9 次陈旧读取，reconcile 处理 1 次。扫描关闭：15,041 毫秒后恢复，期间 144 次陈旧读取。健康副本分别在 253 / 110 毫秒内清除。" }, recovery: { en: "Both bounds hold; one attempt was discarded and re-run by the harness (recorded in the summary).", zh: "两个上限都成立；有一次尝试被测试工具丢弃并重跑（记录在摘要中）。" } },
        { stage: { en: "Redis restored from an old snapshot", zh: "Redis 从旧快照恢复" }, whatHappens: { en: "Fences behind the DB; old entries back; published outbox rows not re-applied; stale L2 up to 216 s.", zh: "栅栏落后于数据库；旧条目回来了；已发布的 Outbox 行不会被重新应用；陈旧的 L2 最长 216 秒。" }, recovery: { en: "Operational: bump the namespace to v2 (runbook = follow-up §26.5, not implemented).", zh: "运维层面：把命名空间升到 v2（运行手册 = 后续任务 §26.5，尚未实现）。" } },
        { stage: { en: "Redis evicts a fence (allkeys-* policy)", zh: "Redis 淘汰了栅栏（allkeys-* 策略）" }, whatHappens: { en: "Next population: FENCE_MISSING → recovered from the DB revision; SUPERSEDED protects a newer entry.", zh: "下一次写入：FENCE_MISSING → 从数据库修订号恢复；SUPERSEDED 保护更新的条目。" }, recovery: { en: "Automatic.", zh: "自动。" } },
      ],
      recall: [
        { prompt: { en: "What does one L1Reconciler sweep do?", zh: "一次 L1Reconciler 扫描做什么？" }, answer: { en: "Takes up to 500 resident keys (rotating window), MGETs their fences, and invalidates every L1 entry whose revision is below its fence.", zh: "取最多 500 个驻留 Key（轮转窗口），MGET 它们的栅栏，并让修订号低于栅栏的每个 L1 条目失效。" } },
        { prompt: { en: "Give the three staleness bounds for L1 and the C11 numbers.", zh: "说出 L1 的三个陈旧上限以及 C11 的数字。" }, answer: { en: "Healthy: a few hundred ms. Missed message with sweep: ≤ 3 s (990 ms measured). Missed message without sweep or Redis: ≤ 15 s TTL (15,041 ms measured).", zh: "健康：几百毫秒。丢消息且有扫描：≤ 3 秒（实测 990 毫秒）。丢消息且无扫描或无 Redis：≤ 15 秒 TTL（实测 15,041 毫秒）。" } },
        { prompt: { en: "Why can a Redis snapshot restore cause staleness the design does not heal automatically?", zh: "为什么 Redis 快照恢复会造成设计无法自动修复的陈旧？" }, answer: { en: "Fences go back behind the DB and already-published outbox rows are not re-applied, so old entries live until their TTL; mitigation is a namespace bump (not yet a runbook).", zh: "栅栏回退到落后于数据库，已发布的 Outbox 行不会被重新应用，旧条目会活到 TTL；缓解措施是升级命名空间（尚未形成运行手册）。" } },
      ],
      quizIds: ["q.m10.staleness-c11", "q.m10.snapshot-recovery", "q.m10.consistency-interview"],
      interviewIds: ["q.m10.consistency-interview"],
      spoken: {
        s30: "It's bounded staleness, not strong consistency. Healthy, a change reaches every cache in a few hundred milliseconds. If a replica misses the Pub/Sub message, a reconciler heals it within three seconds; if Redis is down too, the fifteen-second L1 TTL bounds it. And admission never depends on the cache.",
        s60: "I'd separate invariants from bounds. Invariants: PostgreSQL is the authority, fences and watermarks only go up, an older population is never written, and admission ignores the cache. Bounds: a few hundred milliseconds when the relay and Pub/Sub work; up to three seconds if a message is lost, because a reconciler MGETs the fences of everything in Caffeine every three seconds; up to fifteen seconds if Redis is also unavailable. Lab C11 measured nine hundred ninety milliseconds and fifteen seconds. What's not promised: read-your-writes, the pre-invalidation window, partitions, or a Redis restore from an old snapshot.",
        s120: "My answer is a contract. Always true: the database is the only authority, revisions and fences are monotonic, a stale population is refused atomically in Redis and never reaches Caffeine, duplicate or reordered invalidations are no-ops, every committed change has a committed outbox row, and admission never reads the cache. Bounded, under the assumption the relay runs and Redis is reachable: healthy propagation is a few hundred milliseconds — about a hundred twenty in C07. A lost Pub/Sub message adds at most the three-second sweep; we measured nine hundred ninety milliseconds. Without the sweep or without Redis, the fifteen-second L1 TTL; measured fifteen point oh four seconds. Explicitly not guaranteed: strong consistency, the window where a reader that loaded before the commit populates before the invalidation arrives, behaviour under partitions, and Redis restored from an old snapshot — fences would lag the database and published outbox rows aren't replayed, so the mitigation is bumping the cache namespace, which is a documented follow-up rather than an automated step.",
      },
      summary: {
        keyPoints: [
          { en: "L1Reconciler: every 3 s, ≤ 500 keys (rotating), one MGET, invalidate entries below their fence.", zh: "L1Reconciler：每 3 秒、≤ 500 个 Key（轮转）、一次 MGET、让低于栅栏的条目失效。" },
          { en: "Bounds: few hundred ms healthy; ≤ 3 s missed message; ≤ 15 s without sweep/Redis (C11: 990 / 15,041 ms).", zh: "上限：健康时几百毫秒；丢消息 ≤ 3 秒；无扫描/Redis ≤ 15 秒（C11：990 / 15,041 毫秒）。" },
          { en: "Invariants are guaranteed; bounds hold only under stated assumptions.", zh: "不变量被保证；上限只在明确假设下成立。" },
          { en: "Not guaranteed: strong consistency, pre-invalidation window, partitions, snapshot restore.", zh: "不保证：强一致、失效前窗口、分区、快照恢复。" },
        ],
        misconceptions: [
          { en: "“Eventually consistent” is a complete answer. — State the bounds and the assumptions.", zh: "“最终一致”就是完整答案。——要说明上限和假设。" },
          { en: "“Bounded staleness is an SLA.” — These are measured upper bounds under assumptions, on one laptop.", zh: "“有界陈旧就是 SLA。”——这些是在假设条件下、在一台笔记本上测得的上限。" },
        ],
      },
      glossary: ["g.anti-entropy", "g.bounded-staleness", "g.m10-eventual-consistency"],
      playgrounds: ["g-cross-instance"],
      experiments: ["C11", "C07"],
    },

    // ------------------------------------------------------------------ m10-fence-key-growth
    {
      id: "m10-fence-key-growth",
      moduleId: "m10",
      order: 60,
      title: { en: "Case study: unbounded revision-zero fence keys found by a penetration test", zh: "案例：渗透测试发现修订号为 0 的栅栏 Key 无界增长" },
      depth: "core",
      estMinutes: 40,
      prereqs: ["m10-version-fence", "m08-negative-caching-penetration"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Every component passed its tests: the negative cache expired after 10 s, the fence correctly had no TTL, fence recovery correctly initialised a missing fence from the database. 362 automated tests were green. Then a lab experiment that sent **thousands of distinct random ids** to the public endpoint showed Redis **gaining one permanent key per id**. How can a design be correct for every key and still leak in aggregate?",
        zh: "每个组件都通过了测试：负缓存 10 秒后过期，栅栏正确地没有 TTL，栅栏恢复正确地从数据库初始化缺失的栅栏。362 个自动化测试全绿。然后，一个向公开接口发送**数千个不同随机 id** 的实验显示，Redis **每个 id 都多出一个永久 Key**。一个设计怎么会对每个 Key 都正确，而在总体上却泄漏？",
      },
      prerequisiteKnowledge: {
        en: "Negative caching, fence recovery (`FENCE_MISSING` → `loadRevision` → `initFence`), and that the detail endpoint is public.",
        zh: "空值缓存、栅栏恢复（`FENCE_MISSING` → `loadRevision` → `initFence`），以及详情接口是公开的。",
      },
      naive: {
        explanation: {
          en: "The pre-fix `rc-init-fence.lua` and `RedisReadCache.initFence` wrote the fence with a plain `SET` and no expiry, for every revision — including 0 (“this event does not exist”).",
          zh: "修复前的 `rc-init-fence.lua` 和 `RedisReadCache.initFence` 对所有修订号都用普通 `SET` 写栅栏且不设过期——包括 0（“该活动不存在”）。",
        },
        code: {
          lang: "lua",
          generic: true,
          caption: { en: "Shape of the pre-fix fence initialisation (reconstructed from the case study, not current code)", zh: "修复前栅栏初始化的形态（根据案例研究还原，非当前代码）" },
          code: `local fence = redis.call('GET', KEYS[1])
if (not fence) or cmp(ARGV[1], fence) > 0 then
  redis.call('SET', KEYS[1], ARGV[1])   -- revision 0 for an unknown id: permanent key
  return 1
end
return 0`,
        },
      },
      failure: {
        explanation: {
          en: "A **chain of three individually reasonable decisions**: (1) a population needs a fence, and a missing fence is re-initialised from the database revision; (2) for an id that does not exist, the revision query returns nothing, so the fence becomes `0`; (3) fences have no TTL by design. Combined with a public endpoint that accepts any UUID, this is **unbounded memory growth reachable by any caller**. Tests checked each key's correctness, not the **population of keys over many distinct inputs**.",
          zh: "**三个各自合理的决定组成的链条**：(1) 写入需要栅栏，缺失的栅栏从数据库修订号重新初始化；(2) 对不存在的 id，修订号查询什么都不返回，所以栅栏变成 `0`；(3) 栅栏按设计没有 TTL。再加上一个接受任意 UUID 的公开接口，就成了**任何调用者都能触发的无界内存增长**。测试检查的是每个 Key 的正确性，而不是**大量不同输入下 Key 的总体数量**。",
        },
      },
      solution: {
        en: "**Detection — lab C12.** C12 sends N distinct random UUIDs to `GET /api/group-events/{id}`, waits past the 10 s negative TTL, and compares the Redis key count (invariant `L2_GROWTH_BOUNDED`). Failing runs, kept unchanged as evidence:\n- `20261130-203350-c12-80e9` (1000 ids): 2310 → 3310 → **3312 after the negative TTL: net +1002**;\n- `20261130-203515-c12-12f5` (7000 ids): 3314 → 10312 → **10314: net +7000**.\nInspection: the extra keys were `otc:read-cache:v1:event:{id}:fence` with value `0` and TTL −1. Every other C12 invariant passed (all 404, repeats cost one load, Caffeine bounded at 5000, existing event unaffected).\n\n**Fix — a TTL only on revision-0 fences.**\n- `RedisReadCache.initFence` passes `zeroFenceTtlMs = max(1000, 3 × l2.negative-ttl)` = **30 s** by default.\n- `rc-init-fence.lua` applies `PEXPIRE` when `ARGV[1] == '0'`; real revisions (≥ 1) stay permanent. It also **heals** a zero fence found without a TTL (`PTTL == -1`) whenever it is called for revision 0.\n\n**Why it is safe** (traced by an independent review, case study §3):\n- If the event is created later, its outbox row (revision 1) reaches `rc-invalidate.lua`, which raises the fence with a **plain `SET`** — removing the TTL — and deletes the negative entry; a late negative population is then `STALE_VERSION`.\n- If the zero fence expires first, the next population gets `FENCE_MISSING` and recovers from the database — the same path as a Redis restart. Missing is never trusted.\n\n**After the fix**, on the rebuilt image: `20261130-220848-c12-4131` (1000 ids) **net +2**; `20261130-220948-c12-ece8` (7000 ids) **net +1**; latest reruns `20261130-223052-c12-c949` net **+2** and `20261130-223150-c12-3360` net **+1** — all PASS. The transient rise (e.g. 584 → 8158 right after 7000 ids) is expected: those keys live ≤ 30 s. A direct scan after the fixed runs found no fence with value `0`.\n\nA sibling fix in the same hardening: **negative entries no longer record an L1 watermark**, so a flood of unknown ids cannot evict real watermarks from the 100,000-entry watermark cache.\n\n**Remaining limitations:** each distinct unknown id still costs **two** PostgreSQL statements (latest C12: 2000 application loads / 2076 database scans for 1000 ids; 14,000 / 14,076 for 7000), bounded only by the 8-permit bulkhead; no edge rate limit; `NEW_EVENT_NOT_MASKED` cannot run through the public API (ids are server-generated) and is covered by integration tests instead.\n\n*Analysis note (from the code, not a recorded experiment):* the read path calls `initFence` only after `FENCE_MISSING`, so the heal branch does not proactively sweep zero fences that an older build left permanent; on an upgraded system such keys would need a namespace bump or manual cleanup.",
        zh: "**发现——实验 C12。** C12 向 `GET /api/group-events/{id}` 发送 N 个不同的随机 UUID，等待超过 10 秒负缓存 TTL，然后比较 Redis Key 数量（不变量 `L2_GROWTH_BOUNDED`）。失败的运行作为证据原样保留：\n- `20261130-203350-c12-80e9`（1000 个 id）：2310 → 3310 → **负缓存 TTL 后 3312：净增 +1002**；\n- `20261130-203515-c12-12f5`（7000 个 id）：3314 → 10312 → **10314：净增 +7000**。\n检查发现多出的 Key 是值为 `0`、TTL 为 −1 的 `otc:read-cache:v1:event:{id}:fence`。C12 的其他不变量全部通过（全部 404、重复请求只回源一次、Caffeine 上限 5000、已存在的活动不受影响）。\n\n**修复——只给修订号 0 的栅栏加 TTL。**\n- `RedisReadCache.initFence` 传入 `zeroFenceTtlMs = max(1000, 3 × l2.negative-ttl)`，默认 **30 秒**。\n- `rc-init-fence.lua` 在 `ARGV[1] == '0'` 时执行 `PEXPIRE`；真实修订号（≥ 1）保持永久。每当以修订号 0 调用它时，还会**修复**发现的没有 TTL 的零栅栏（`PTTL == -1`）。\n\n**为什么安全**（由独立评审追踪，案例研究 §3）：\n- 如果活动之后被创建，其 Outbox 行（修订号 1）到达 `rc-invalidate.lua`，用**普通 `SET`** 提升栅栏——从而移除 TTL——并删除负缓存条目；之后迟到的负缓存写入会得到 `STALE_VERSION`。\n- 如果零栅栏先过期，下一次写入得到 `FENCE_MISSING` 并从数据库恢复——与 Redis 重启走同一条路径。缺失永远不被信任。\n\n**修复后**，在重建的镜像上：`20261130-220848-c12-4131`（1000 个 id）**净增 +2**；`20261130-220948-c12-ece8`（7000 个 id）**净增 +1**；最新重跑 `20261130-223052-c12-c949` 净增 **+2**、`20261130-223150-c12-3360` 净增 **+1**——全部 PASS。短暂上升（例如 7000 个 id 后立刻 584 → 8158）是预期的：这些 Key 最多存活 30 秒。修复后的运行结束后直接扫描，没有发现值为 `0` 的栅栏。\n\n同一轮加固中的姊妹修复：**负缓存不再记录 L1 水位线**，所以未知 id 洪泛无法把真实水位线挤出 100,000 条的水位线缓存。\n\n**剩余局限：** 每个不同的未知 id 仍需**两条** PostgreSQL 语句（最新 C12：1000 个 id 对应 2000 次应用回源 / 2076 次数据库扫描；7000 个 id 对应 14,000 / 14,076），只受 8 许可隔板限制；没有边缘限流；`NEW_EVENT_NOT_MASKED` 无法通过公开 API 运行（id 由服务端生成），改由集成测试覆盖。\n\n*分析说明（来自代码，而非录制实验）：* 读路径只在 `FENCE_MISSING` 之后才调用 `initFence`，所以修复分支不会主动清扫旧版本遗留的永久零栅栏；升级后的系统中这类 Key 需要升级命名空间或手动清理。",
      },
      solutionMermaid: `flowchart LR
  U[Unknown id read] --> P1[rc-populate negative: FENCE_MISSING]
  P1 --> Q[loadRevision: empty -> 0]
  Q --> I[rc-init-fence 0: SET + PEXPIRE 30 s]
  I --> P2[rc-populate negative: STORED, TTL 10 s]
  P2 --> E1{later}
  E1 -->|event created: outbox rev 1| INV[rc-invalidate: SET fence 1, TTL removed]
  E1 -->|30 s pass| EXP[zero fence expires: next read recovers from DB]`,
      sourceRefs: [
        {
          ref: "m10.init-fence-lua",
          note: { en: "The fix lives in lines 22–24 (PEXPIRE for revision 0) and 27–29 (heal a zero fence without TTL). The header comment (lines 5–9) records the reasoning and both safe orderings.", zh: "修复位于第 22–24 行（修订号 0 时 PEXPIRE）和第 27–29 行（修复没有 TTL 的零栅栏）。头部注释（第 5–9 行）记录了推理和两种安全顺序。" },
          highlight: [5, 6, 7, 8, 9, 20, 21, 22, 23, 24, 27, 28],
          io: {
            input: { en: "KEYS[1] fence; ARGV revision, zero-fence TTL in ms.", zh: "KEYS[1] 栅栏；ARGV：修订号、零栅栏 TTL（毫秒）。" },
            output: { en: "1 when written, 0 when the fence was already ≥.", zh: "写入时返回 1，栅栏已 ≥ 时返回 0。" },
          },
        },
        {
          ref: "m10.init-fence-java",
          note: { en: "`zeroFenceTtlMs = max(1000, negativeTtl × 3)` — 30 s with the default 10 s negative TTL. The Javadoc states the rule: revision 0 expires, a real revision is permanent.", zh: "`zeroFenceTtlMs = max(1000, negativeTtl × 3)`——默认负缓存 TTL 10 秒时为 30 秒。Javadoc 写明了规则：修订号 0 会过期，真实修订号永久。" },
        },
        {
          ref: "m10.fence-recovery",
          note: { en: "Where the zero comes from: `origin.loadRevision(id).orElse(0L)` for an id with no row.", zh: "零的来源：对没有行的 id，`origin.loadRevision(id).orElse(0L)`。" },
          highlight: [282, 283],
        },
        {
          ref: "m10.invalidate-lua",
          note: { en: "Line 22: a plain `SET` when a creation's revision 1 arrives — this also clears the zero fence's TTL, making the real fence permanent.", zh: "第 22 行：创建的修订号 1 到达时执行普通 `SET`——这也会清除零栅栏的 TTL，使真实栅栏变为永久。" },
          highlight: [21, 22],
        },
        {
          ref: "m10.l1-put-if-newer",
          note: { en: "The sibling fix: `if (envelope.revision() >= 1)` before recording a watermark.", zh: "姊妹修复：记录水位线之前的 `if (envelope.revision() >= 1)`。" },
          highlight: [98, 99, 100, 101],
        },
      ],
      testWalkthroughIds: ["wt.m10.zero-fence-expires", "RedisReadCacheIntegrationTests#creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne", "RedisReadCacheIntegrationTests#anExpiredZeroFenceIsRecoveredNotTrusted", "RedisReadCacheIntegrationTests#creatingAnEventInvalidatesAPreviousNegativeEntry", "CaffeineEventCacheTests#aNegativeEntryRecordsNoWatermarkButARealRevisionDoes"],
      tradeoffs: [
        { option: { en: "No fence for non-existent events", zh: "不为不存在的活动写栅栏" }, pros: { en: "No keys at all.", zh: "完全没有 Key。" }, cons: { en: "Unsafe: a negative entry written without a fence could mask an event created a moment later.", zh: "不安全：没有栅栏的负缓存可能遮蔽片刻后创建的活动。" } },
        { option: { en: "TTL on every fence", zh: "每个栅栏都带 TTL" }, pros: { en: "Correct (missing fences are recovered).", zh: "正确（缺失的栅栏会被恢复）。" }, cons: { en: "An extra DB query each time a real fence expires; weakens the cheap fast path.", zh: "每次真实栅栏过期都多一次数据库查询；削弱了廉价的快速路径。" } },
        { option: { en: "TTL only on revision-0 fences (chosen)", zh: "只给修订号 0 的栅栏加 TTL（本项目方案）" }, pros: { en: "Real fences (bounded by the number of events) stay permanent; unknown ids cannot grow Redis.", zh: "真实栅栏（数量受活动数限制）保持永久；未知 id 无法让 Redis 增长。" }, cons: { en: "Two DB statements per distinct unknown id remain; needs rate limiting for full protection.", zh: "每个不同未知 id 仍需两条数据库语句；完整防护需要限流。" } },
        { option: { en: "Bloom filter / rate limit at the edge", zh: "边缘布隆过滤器 / 限流" }, pros: { en: "Defence in depth.", zh: "纵深防御。" }, cons: { en: "Separate project; not implemented.", zh: "独立项目；尚未实现。" } },
      ],
      failureScenarios: [
        { stage: { en: "Event created while a zero fence (with TTL) exists", zh: "存在带 TTL 的零栅栏时创建活动" }, whatHappens: { en: "rc-invalidate(1): plain SET → fence 1, TTL removed; negative entry deleted.", zh: "rc-invalidate(1)：普通 SET → 栅栏为 1，TTL 被移除；负缓存条目被删除。" }, recovery: { en: "`creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne`.", zh: "`creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne`。" } },
        { stage: { en: "Zero fence expired, negative entry still in L1", zh: "零栅栏已过期，L1 中仍有负缓存" }, whatHappens: { en: "L1 negative entry expires in ≤ 3 s; the next L2 population finds no fence → FENCE_MISSING → recovery.", zh: "L1 负缓存在 ≤ 3 秒内过期；下一次 L2 写入找不到栅栏 → FENCE_MISSING → 恢复。" }, recovery: { en: "`anExpiredZeroFenceIsRecoveredNotTrusted`.", zh: "`anExpiredZeroFenceIsRecoveredNotTrusted`。" } },
      ],
      recall: [
        { prompt: { en: "State the three decisions that combined into the leak.", zh: "说出组合成泄漏的三个决定。" }, answer: { en: "Missing fences are re-initialised from the DB; unknown ids get revision 0; fences had no TTL — on a public endpoint accepting any UUID.", zh: "缺失的栅栏从数据库重新初始化；未知 id 得到修订号 0；栅栏没有 TTL——再加上接受任意 UUID 的公开接口。" } },
        { prompt: { en: "Why is it safe for a zero fence to expire?", zh: "为什么零栅栏过期是安全的？" }, answer: { en: "Creation raises it with a plain SET (removing the TTL); if it expires first, the next population gets FENCE_MISSING and recovers from the DB — missing is never trusted.", zh: "创建会用普通 SET 提升它（移除 TTL）；若它先过期，下一次写入得到 FENCE_MISSING 并从数据库恢复——缺失永远不被信任。" } },
        { prompt: { en: "Why did 362 tests miss it?", zh: "为什么 362 个测试都没发现？" }, answer: { en: "They checked correctness per key; the defect only appears as the count of keys across many distinct inputs.", zh: "它们检查每个 Key 的正确性；缺陷只在大量不同输入下的 Key 总数上显现。" } },
      ],
      quizIds: ["q.m10.growth-findbug", "q.m10.growth-fix-multi", "q.m10.growth-interview"],
      interviewIds: ["q.m10.growth-interview"],
      spoken: {
        s30: "A cache-penetration experiment found that every unknown event id left a permanent Redis fence key with revision zero, because fences had no TTL by design. The fix was a thirty-second TTL only on zero fences; real fences stay permanent. After the fix, seven thousand unknown ids left a net of one key.",
        s60: "Our fence keys deliberately had no TTL. Fence recovery initialised a missing fence from the database, and for an id that doesn't exist that's zero. On a public endpoint, that meant one permanent key per random UUID — lab C12 showed a net of a thousand and two keys for a thousand ids, seven thousand for seven thousand. The fix: rc-init-fence puts a TTL of three times the negative TTL on zero fences only. It's safe because creating the event overwrites the fence with a plain SET, which clears the TTL, and an expired zero fence is recovered from the database. After the fix: net plus two and plus one.",
        s120: "This is my favourite example of a defect that unit tests can't find. Three reasonable decisions: a population needs a fence; a missing fence is rebuilt from the database revision, which is zero for an id that doesn't exist; fences never expire so a late stale write is always refused. Every individual key was correct, three hundred sixty-two tests passed, but on a public endpoint any caller could grow Redis without bound. The penetration scenario, C12, counts Redis keys after sending a thousand and seven thousand random ids and waiting past the negative TTL: net plus one thousand and two and plus seven thousand. We kept those failing runs. The fix is narrow: revision-zero fences get a thirty-second TTL, real ones stay permanent. Creation raises the fence with a plain SET, which removes the TTL, and an expired zero fence leads to FENCE_MISSING and recovery, not trust. Reruns: net plus two and plus one. What remains is cost — two queries per distinct unknown id, capped by the bulkhead — and the fix for that is edge rate limiting, which isn't built.",
      },
      summary: {
        keyPoints: [
          { en: "Defect: permanent fence key (value 0) per distinct unknown id — unbounded Redis growth from a public endpoint.", zh: "缺陷：每个不同的未知 id 产生一个永久栅栏 Key（值 0）——公开接口导致 Redis 无界增长。" },
          { en: "Found by C12 counting keys (net +1002 / +7000); failing runs kept as evidence.", zh: "由 C12 统计 Key 数量发现（净增 +1002 / +7000）；失败运行作为证据保留。" },
          { en: "Fix: PEXPIRE 30 s on revision-0 fences only; creation's plain SET removes it; expiry → recovery.", zh: "修复：只对修订号 0 的栅栏 PEXPIRE 30 秒；创建的普通 SET 会移除它；过期 → 恢复。" },
          { en: "After: net +2 / +1 (four PASS runs). Remaining: 2 DB statements per unknown id, no rate limit.", zh: "修复后：净增 +2 / +1（四次 PASS 运行）。剩余：每个未知 id 2 条数据库语句，无限流。" },
        ],
        misconceptions: [
          { en: "“If every key is correct, the system is correct.” — Count the keys over the input space too.", zh: "“每个 Key 都正确，系统就正确。”——还要统计整个输入空间下的 Key 数量。" },
          { en: "“Just put a TTL on all fences.” — Works, but costs a DB query whenever a real fence expires.", zh: "“给所有栅栏都加 TTL 就行。”——可行，但每次真实栅栏过期都要一次数据库查询。" },
        ],
      },
      glossary: ["g.version-fence", "g.cache-penetration"],
      playgrounds: ["f-version-fencing"],
      experiments: ["C12"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m10.stale-rebuild",
      testId: "EventDetailCacheIntegrationTests#aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine",
      kind: "concurrency",
      guarantee: { en: "A rebuild that read revision 1 and tries to populate after revision 2 was committed and its invalidation applied is rejected by Redis (`STALE_VERSION`) and never enters L1 or L2; the next read returns revision 2.", zh: "读取了修订号 1、在修订号 2 已提交且其失效已应用之后才尝试写入的重建，会被 Redis 拒绝（`STALE_VERSION`），且永远进不了 L1 或 L2；下一次读取返回修订号 2。" },
      withoutImplementation: { en: "Without the fence check in `rc-populate.lua`, Redis would hold the obsolete title “v1”, and L1 would be filled with it.", zh: "如果 `rc-populate.lua` 中没有栅栏检查，Redis 会保存过时的标题 “v1”，L1 也会被它填充。" },
      whyNecessary: { en: "This race depends on one exact interleaving; a stress test that “usually” hits it proves little. The gate forces it every run.", zh: "这个竞态依赖一种精确的交错；“通常”能命中的压力测试证明不了什么。gate 让每次运行都强制出现。" },
      realDeps: { en: "Real PostgreSQL (with the V4 triggers) and Redis via Testcontainers; a full `ReadCacheStack` (L1, L2, origin, relay).", zh: "通过 Testcontainers 使用真实 PostgreSQL（带 V4 触发器）和 Redis；完整的 `ReadCacheStack`（L1、L2、源、relay）。" },
      mockedDeps: { en: "None on the cache path. `CacheLabControls.Gate` is a test hook inside `loadAndPopulate` (`beforePopulate`).", zh: "缓存路径上没有 Mock。`CacheLabControls.Gate` 是 `loadAndPopulate` 内的测试钩子（`beforePopulate`）。" },
      dataSetup: { en: "Event titled “v1”; `maxAttempts = 1` so the rejection itself is observable (no retry); `drain(s)` runs the relay so the fence is 1.", zh: "标题为 “v1” 的活动；`maxAttempts = 1`，让拒绝本身可观察（不重试）；`drain(s)` 运行 relay，使栅栏为 1。" },
      concurrencyControl: { en: "`s.controls.arm(id)` arms a gate; reader A runs async and stops after its origin load (`gate.awaitReached`); the test performs the write and the invalidation; `s.controls.release(id)` resumes A.", zh: "`s.controls.arm(id)` 布置 gate；读者 A 异步运行，在回源后停下（`gate.awaitReached`）；测试执行写入和失效；`s.controls.release(id)` 让 A 继续。" },
      operation: { en: "1) A reads (rev 1) and pauses. 2) `UPDATE … SET title = 'v2'` (trigger → rev 2 + outbox row). 3) `drain(s)` → fence 2, L1 watermark 2. 4) Release A → populate rev 1. 5) Read again.", zh: "1) A 读取（修订号 1）并暂停。2) `UPDATE … SET title = 'v2'`（触发器 → 修订号 2 + Outbox 行）。3) `drain(s)` → 栅栏 2、L1 水位线 2。4) 释放 A → 写入修订号 1。5) 再次读取。" },
      assertions: { en: "While paused: L1 and L2 empty, `loadedRevision` = 1. After the update: DB revision 2, fence 2, watermark 2. After release: A returns “v1” (uncached), `fence.rejected{reason=stale_version}` = 1, L2 empty, L1 empty. Next read: “v2”, L1 revision 2, L2 data revision 2.", zh: "暂停期间：L1 和 L2 为空，`loadedRevision` = 1。更新后：数据库修订号 2、栅栏 2、水位线 2。释放后：A 返回 “v1”（不缓存），`fence.rejected{reason=stale_version}` = 1，L2 为空，L1 为空。下一次读取：“v2”，L1 修订号 2，L2 数据修订号 2。" },
      whyAssertionsProve: { en: "The rejection counter proves Redis refused it; empty L1 and L2 prove neither layer accepted the obsolete payload; the final read proves the system converges to the committed version.", zh: "拒绝计数证明 Redis 拒绝了它；L1 和 L2 为空证明两层都没接受过时 payload；最后一次读取证明系统收敛到已提交的版本。" },
      wouldFailIf: { en: "The `STALE_VERSION` check were removed from rc-populate (design doc exercise 2), or `rebuild` filled L1 regardless of the populate result.", zh: "从 rc-populate 中删除 `STALE_VERSION` 检查（设计文档练习 2），或 `rebuild` 不管写入结果都填充 L1。" },
      doesNotProve: { en: "Every possible interleaving (the Lua atomicity argument covers those) or the pre-invalidation window, where a population before the invalidation is accepted and later removed.", zh: "不能证明所有可能的交错（由 Lua 原子性论证覆盖），也不涉及失效前窗口——失效前的写入会被接受，之后才被移除。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventDetailCacheIntegrationTests#aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine",
      interviewAngle: { en: "“How do you test a race?” — make the interleaving deterministic with a gate, then assert counters and both cache layers.", zh: "“如何测试竞态？”——用 gate 让交错确定化，然后断言计数器和两层缓存。" },
      steps: [
        { label: { en: "A loads revision 1", zh: "A 加载修订号 1" }, detail: { en: "Leader path: L2 miss → lock → origin → gate.", zh: "leader 路径：L2 未命中 → 加锁 → 回源 → gate。" }, expectedState: { en: "L1 ∅, L2 ∅, fence 1", zh: "L1 ∅、L2 ∅、栅栏 1" } },
        { label: { en: "B commits revision 2", zh: "B 提交修订号 2" }, detail: { en: "BEFORE trigger bumps revision; AFTER trigger writes outbox row (2).", zh: "BEFORE 触发器提升修订号；AFTER 触发器写 Outbox 行（2）。" }, expectedState: { en: "DB rev 2, outbox unpublished", zh: "数据库修订号 2，Outbox 未发布" } },
        { label: { en: "Relay applies it", zh: "relay 应用它" }, detail: { en: "L1 invalidate(2), rc-invalidate(2).", zh: "L1 invalidate(2)、rc-invalidate(2)。" }, expectedState: { en: "fence 2, watermark 2", zh: "栅栏 2、水位线 2" } },
        { label: { en: "A resumes", zh: "A 继续" }, detail: { en: "rc-populate(1): 1 < 2 → STALE_VERSION; L1 not filled; maxAttempts = 1 → return “v1” uncached.", zh: "rc-populate(1)：1 < 2 → STALE_VERSION；不填 L1；maxAttempts = 1 → 不缓存地返回 “v1”。" }, expectedState: { en: "L1 ∅, L2 ∅", zh: "L1 ∅、L2 ∅" } },
        { label: { en: "Next read", zh: "下一次读取" }, detail: { en: "Rebuild loads revision 2 → STORED → L1.", zh: "重建加载修订号 2 → STORED → L1。" }, expectedState: { en: "L1 rev 2, L2 rev 2", zh: "L1 修订号 2、L2 修订号 2" } },
      ],
      predict: { question: { en: "Reader A returns “v1”. Is that a correctness bug?", zh: "读者 A 返回 “v1”。这是正确性 bug 吗？" }, answer: { en: "No. It answers with what it read at its read time (it was correct then); it is simply not cached. With the default maxAttempts = 2 it would retry and return “v2”.", zh: "不是。它返回的是读取时刻读到的值（当时是正确的）；只是不被缓存。默认 maxAttempts = 2 时它会重试并返回 “v2”。" } },
      productionRefs: ["m10.populate-lua", "m08.rebuild", "m10.load-and-populate"],
      prereqLessons: ["m10-stale-population"],
    },
    {
      id: "wt.m10.l1-watermark-2000-rounds",
      testId: "CaffeineEventCacheTests#concurrentInvalidationAndPopulationNeverLeaveAnEntryBelowTheWatermark",
      kind: "concurrency",
      guarantee: { en: "However `putIfNewer(rev)` and `invalidate(rev + 1)` interleave, L1 never ends with an entry older than the watermark.", zh: "无论 `putIfNewer(rev)` 与 `invalidate(rev + 1)` 如何交错，L1 最终都不会留下比水位线更旧的条目。" },
      withoutImplementation: { en: "If invalidate deleted first and raised the watermark afterwards (outside compute), a populate could slip in between and leave revision rev in the cache after rev + 1 was announced.", zh: "如果 invalidate 先删除、之后（在 compute 之外）才提升水位线，写入可能插在中间，在 rev + 1 已宣布后仍把修订号 rev 留在缓存中。" },
      whyNecessary: { en: "The ordering argument rests on `compute` being atomic per key; 2000 barrier-synchronised rounds give strong evidence that no window exists.", zh: "排序论证依赖于 `compute` 对每个 Key 原子；2000 轮 barrier 同步的回合为“不存在窗口”提供了有力证据。" },
      realDeps: { en: "Real `CaffeineEventCache` (with a fake ticker), a 2-thread pool.", zh: "真实的 `CaffeineEventCache`（使用假时钟）、2 线程池。" },
      mockedDeps: { en: "None.", zh: "没有。" },
      dataSetup: { en: "A fresh random UUID per round; revision = round number.", zh: "每轮一个新的随机 UUID；修订号 = 轮次编号。" },
      concurrencyControl: { en: "A `CyclicBarrier(2)` per round releases the populate and the invalidate at the same instant.", zh: "每轮一个 `CyclicBarrier(2)`，在同一瞬间放行写入和失效。" },
      operation: { en: "Thread 1: `putIfNewer(positive(id, rev))`. Thread 2: `invalidate(id, rev + 1)`. Then read watermark and entry.", zh: "线程 1：`putIfNewer(positive(id, rev))`。线程 2：`invalidate(id, rev + 1)`。然后读取水位线和条目。" },
      assertions: { en: "For each of 2000 rounds: the entry is absent, or its revision ≥ the watermark.", zh: "2000 轮中每一轮：条目不存在，或其修订号 ≥ 水位线。" },
      whyAssertionsProve: { en: "Either order is legal (populate first → removed by invalidate; invalidate first → populate refused by the watermark); the forbidden state is “entry rev < watermark rev + 1”.", zh: "两种顺序都合法（先写入 → 被失效移除；先失效 → 写入被水位线拒绝）；被禁止的状态是“条目修订号 < 水位线 rev + 1”。" },
      wouldFailIf: { en: "Either operation stopped using `entries.asMap().compute`, or invalidate removed before raising the watermark outside the atomic section (design doc exercise 3).", zh: "任一操作不再使用 `entries.asMap().compute`，或 invalidate 在原子区之外先删除再提升水位线（设计文档练习 3）。" },
      doesNotProve: { en: "Cross-JVM behaviour, or protection beyond the 10-minute watermark retention.", zh: "不能证明跨 JVM 的行为，也不涉及超过 10 分钟水位线保留期后的保护。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=CaffeineEventCacheTests#concurrentInvalidationAndPopulationNeverLeaveAnEntryBelowTheWatermark",
      interviewAngle: { en: "Explain why “raise the watermark, then delete” inside one per-key atomic section closes the window.", zh: "解释为什么在同一个按 Key 的原子区内“先提升水位线、再删除”能关闭窗口。" },
      steps: [
        { label: { en: "Order 1: populate wins", zh: "顺序 1：写入先到" }, detail: { en: "Entry = rev; then invalidate(rev + 1) raises watermark and removes it.", zh: "条目 = rev；随后 invalidate(rev + 1) 提升水位线并移除它。" }, expectedState: { en: "entry ∅, watermark rev + 1", zh: "条目 ∅、水位线 rev + 1" } },
        { label: { en: "Order 2: invalidate wins", zh: "顺序 2：失效先到" }, detail: { en: "Watermark rev + 1; populate(rev) refused (rev < watermark).", zh: "水位线 rev + 1；写入（rev）被拒（rev < 水位线）。" }, expectedState: { en: "entry ∅, watermark rev + 1", zh: "条目 ∅、水位线 rev + 1" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "No round leaves entry rev < watermark.", zh: "没有任何一轮留下 条目修订号 < 水位线。" } },
      ],
      productionRefs: ["m10.l1-put-if-newer", "m10.l1-invalidate"],
      prereqLessons: ["m10-version-fence"],
    },
    {
      id: "wt.m10.revision-trigger-seats",
      testId: "EventRevisionTriggerTests#seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows",
      kind: "integration",
      guarantee: { en: "Reserving a seat, releasing a seat, and touching `updated_at` do not change `revision` and write no `cache_invalidation_outbox` rows.", zh: "预留座位、释放座位以及修改 `updated_at` 都不会改变 `revision`，也不写 `cache_invalidation_outbox` 行。" },
      withoutImplementation: { en: "If `seats_taken` were in the trigger's column list, every registration would bump the revision, write an outbox row and invalidate the metadata cache — the cache would go cold during every rush.", zh: "如果 `seats_taken` 在触发器的列清单中，每次报名都会提升修订号、写 Outbox 行并让元数据缓存失效——缓存会在每次高峰期变冷。" },
      whyNecessary: { en: "The split between metadata and inventory (Module 08) depends entirely on this trigger behaviour on the real native UPDATEs.", zh: "元数据与库存的拆分（模块 08）完全依赖于触发器在真实原生 UPDATE 上的这种行为。" },
      realDeps: { en: "Real PostgreSQL with the V4 migration; the real `GroupEventRepository.tryReserveSeat` / `tryReleaseSeat` native UPDATEs.", zh: "带 V4 迁移的真实 PostgreSQL；真实的 `GroupEventRepository.tryReserveSeat` / `tryReleaseSeat` 原生 UPDATE。" },
      mockedDeps: { en: "None on the database path.", zh: "数据库路径上没有 Mock。" },
      dataSetup: { en: "A new event starting in 30 days, registration window [start − 72 h, start − 1 h); count its outbox rows before.", zh: "一个 30 天后开始的新活动，报名窗口 [start − 72 h, start − 1 h)；先统计其 Outbox 行数。" },
      operation: { en: "`tryReserveSeat(id, now + 28 days)` (inside the window) → 1 row; `tryReleaseSeat(id, now)`; `UPDATE … SET updated_at = now()`.", zh: "`tryReserveSeat(id, now + 28 days)`（在窗口内）→ 1 行；`tryReleaseSeat(id, now)`；`UPDATE … SET updated_at = now()`。" },
      assertions: { en: "Reservation returned 1; revision is still 1; outbox count unchanged.", zh: "预留返回 1；修订号仍为 1；Outbox 行数不变。" },
      whyAssertionsProve: { en: "The reservation really happened (1 row), so the absence of a revision change is meaningful, not a no-op.", zh: "预留确实发生了（1 行），所以修订号不变是有意义的，而不是空操作。" },
      wouldFailIf: { en: "`seats_taken` or `updated_at` were added to the `IS DISTINCT FROM` tuple, or the AFTER trigger wrote a row on every UPDATE.", zh: "把 `seats_taken` 或 `updated_at` 加进 `IS DISTINCT FROM` 元组，或 AFTER 触发器在每次 UPDATE 都写行。" },
      doesNotProve: { en: "The trigger's CPU overhead on the hot write path (not measured, follow-up §26.1).", zh: "不能证明触发器在热写路径上的 CPU 开销（未测量，后续任务 §26.1）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRevisionTriggerTests",
      interviewAngle: { en: "Shows you tested the boundary between “changes the cache” and “does not” on the real native statements.", zh: "展示你在真实原生语句上测试了“会改变缓存”与“不会改变缓存”的边界。" },
      steps: [
        { label: { en: "Reserve", zh: "预留" }, detail: { en: "Native UPDATE seats_taken + 1; BEFORE trigger: metadata unchanged → NEW.revision := OLD.revision.", zh: "原生 UPDATE seats_taken + 1；BEFORE 触发器：元数据未变 → NEW.revision := OLD.revision。" }, expectedState: { en: "revision 1", zh: "修订号 1" } },
        { label: { en: "AFTER trigger", zh: "AFTER 触发器" }, detail: { en: "NEW.revision = OLD.revision → no outbox row.", zh: "NEW.revision = OLD.revision → 不写 Outbox 行。" } },
        { label: { en: "Release and touch updated_at", zh: "释放并修改 updated_at" }, detail: { en: "Same outcome.", zh: "结果相同。" }, expectedState: { en: "revision 1, outbox unchanged", zh: "修订号 1，Outbox 不变" } },
      ],
      productionRefs: ["m10.v4-migration"],
      prereqLessons: ["m08-metadata-vs-inventory", "m10-version-fence"],
    },
    {
      id: "wt.m10.crash-delivery",
      testId: "CacheInvalidationIntegrationTests#aChangeCommittedJustBeforeACrashIsDeliveredByTheNextInstance",
      kind: "fault-injection",
      guarantee: { en: "A change committed just before the application dies is still invalidated: the outbox row survives and the next instance's relay removes the obsolete Redis entry.", zh: "即使在应用死亡前一刻提交的变更也仍会被失效：Outbox 行留存下来，下一个实例的 relay 会移除过时的 Redis 条目。" },
      withoutImplementation: { en: "With an AFTER_COMMIT listener, the invalidation would vanish with the process and Redis would keep revision 1 until its TTL.", zh: "若用 AFTER_COMMIT 监听器，失效会随进程一起消失，Redis 会保留修订号 1 直到 TTL。" },
      whyNecessary: { en: "Durability of the invalidation intent is the reason the outbox exists; this test simulates the crash window directly.", zh: "失效意图的持久性正是 Outbox 存在的理由；本测试直接模拟崩溃窗口。" },
      realDeps: { en: "Real PostgreSQL (triggers, outbox) and Redis; two `ReadCacheStack`s sharing the namespace.", zh: "真实 PostgreSQL（触发器、Outbox）与 Redis；两个共享命名空间的 `ReadCacheStack`。" },
      mockedDeps: { en: "The “crash” is `before.close()`: its in-memory state disappears; no relay of that stack runs again.", zh: "“崩溃”就是 `before.close()`：其内存状态消失；该栈的 relay 不再运行。" },
      dataSetup: { en: "Event “v1”; the first stack drains and reads it, so L2 holds revision 1.", zh: "活动 “v1”；第一个栈 drain 并读取它，于是 L2 保存修订号 1。" },
      operation: { en: "UPDATE title = 'v2' (commit) → close the first stack → create a restarted stack (same namespace) → check L2 → drain → read.", zh: "UPDATE title = 'v2'（提交）→ 关闭第一个栈 → 创建重启的栈（同一命名空间）→ 检查 L2 → drain → 读取。" },
      assertions: { en: "One unpublished outbox row after the crash; before the relay, the restarted stack still sees L2 revision 1; after `drain`, L2 is empty and the read returns “v2”.", zh: "崩溃后有一行未发布的 Outbox；relay 运行前，重启的栈仍看到 L2 修订号 1；`drain` 之后 L2 为空，读取返回 “v2”。" },
      whyAssertionsProve: { en: "The stale entry existed after the crash (the window is real) and was removed only by the recovered outbox row (the mechanism works).", zh: "崩溃后陈旧条目确实存在（窗口是真实的），并且只由恢复的 Outbox 行移除（机制有效）。" },
      wouldFailIf: { en: "The outbox row were written outside the transaction, or the relay skipped rows created by another instance.", zh: "Outbox 行在事务之外写入，或 relay 跳过了其他实例创建的行。" },
      doesNotProve: { en: "A real `kill -9` of a JVM or the delay until a new instance starts; in production any *running* replica's relay delivers the row within ~200 ms.", zh: "不能证明真实地 `kill -9` 一个 JVM，也不涉及新实例启动前的延迟；生产中任何*正在运行*的副本的 relay 都会在约 200 毫秒内投递该行。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=CacheInvalidationIntegrationTests#aChangeCommittedJustBeforeACrashIsDeliveredByTheNextInstance",
      interviewAngle: { en: "“What if the service dies right after commit?” — the intent is in the same transaction; any relay delivers it; here is the test.", zh: "“如果服务刚提交就死了怎么办？”——意图在同一事务中；任何 relay 都会投递；这是测试。" },
      steps: [
        { label: { en: "Warm L2", zh: "预热 L2" }, detail: { en: "Read through the first stack.", zh: "通过第一个栈读取。" }, expectedState: { en: "L2 rev 1", zh: "L2 修订号 1" } },
        { label: { en: "Commit then crash", zh: "提交后崩溃" }, detail: { en: "UPDATE commits rev 2 + outbox row; `before.close()`.", zh: "UPDATE 提交修订号 2 + Outbox 行；`before.close()`。" }, expectedState: { en: "1 unpublished row; L2 still rev 1", zh: "1 行未发布；L2 仍为修订号 1" } },
        { label: { en: "Restarted instance relays", zh: "重启的实例运行 relay" }, detail: { en: "`drain(restarted)`: rc-invalidate(2) deletes rev 1.", zh: "`drain(restarted)`：rc-invalidate(2) 删除修订号 1。" }, expectedState: { en: "L2 ∅, fence 2", zh: "L2 ∅、栅栏 2" } },
        { label: { en: "Read", zh: "读取" }, detail: { en: "Rebuild returns “v2”.", zh: "重建返回 “v2”。" } },
      ],
      productionRefs: ["m10.relay-run-once", "m10.v4-migration", "m10.invalidate-lua"],
      prereqLessons: ["m10-invalidation-outbox"],
    },
    {
      id: "wt.m10.missed-notification",
      testId: "CacheInvalidationIntegrationTests#aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt",
      kind: "integration",
      guarantee: { en: "An instance that missed the Pub/Sub message keeps serving the old value until `L1Reconciler.sweep()` compares its L1 with the Redis fence and removes the entry.", zh: "错过 Pub/Sub 消息的实例会继续返回旧值，直到 `L1Reconciler.sweep()` 把它的 L1 与 Redis 栅栏比较并移除该条目。" },
      withoutImplementation: { en: "Without the sweep, the deaf instance would serve “stale” until its 15 s L1 TTL.", zh: "没有扫描时，失聪的实例会一直返回 “stale”，直到 15 秒 L1 TTL。" },
      whyNecessary: { en: "Pub/Sub is lossy by design; the test shows both the failure (stale read) and the healing mechanism.", zh: "Pub/Sub 设计上会丢消息；测试同时展示了故障（陈旧读取）和修复机制。" },
      realDeps: { en: "Real PostgreSQL and Redis; two stacks — `relaying` and `deaf` (never subscribed).", zh: "真实 PostgreSQL 与 Redis；两个栈——`relaying` 和 `deaf`（从未订阅）。" },
      mockedDeps: { en: "Scheduling is off in tests: `sweep()` is called by hand.", zh: "测试中关闭调度：手动调用 `sweep()`。" },
      dataSetup: { en: "Event “stale”, drained; the deaf instance reads it into its L1.", zh: "活动 “stale”，已 drain；失聪实例把它读入自己的 L1。" },
      operation: { en: "UPDATE title = 'fresh'; drain via the relaying instance; read from deaf; `deaf.reconciler.sweep()`; read again.", zh: "UPDATE title = 'fresh'；通过 relaying 实例 drain；从 deaf 读取；`deaf.reconciler.sweep()`；再次读取。" },
      assertions: { en: "Before the sweep deaf returns “stale”; `sweep()` returns 1; afterwards “fresh”; `invalidation.processed{source=reconcile}` ≥ 1; the sweep took < 1 s.", zh: "扫描前 deaf 返回 “stale”；`sweep()` 返回 1；之后返回 “fresh”；`invalidation.processed{source=reconcile}` ≥ 1；扫描耗时 < 1 秒。" },
      whyAssertionsProve: { en: "The stale read shows the message was really missed; the sweep's return value and the fresh read show the fence comparison healed it.", zh: "陈旧读取表明消息确实丢了；扫描的返回值和新鲜读取表明栅栏比较修复了它。" },
      wouldFailIf: { en: "The reconciler compared with L2 data instead of the fence (L2 was deleted), or skipped entries.", zh: "reconciler 与 L2 数据而不是栅栏比较（L2 已被删除），或跳过了条目。" },
      doesNotProve: { en: "The 3 s schedule itself (the bound is the interval, measured in C11) or behaviour when Redis is also down.", zh: "不能证明 3 秒调度本身（上限即间隔，在 C11 中实测），也不涉及 Redis 同时宕机的情况。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=CacheInvalidationIntegrationTests#aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt",
      interviewAngle: { en: "“Pub/Sub can lose messages — so what?” — show the stale read, the sweep, and the bound.", zh: "“Pub/Sub 会丢消息——那又怎样？”——展示陈旧读取、扫描和上限。" },
      steps: [
        { label: { en: "Warm deaf L1", zh: "预热 deaf 的 L1" }, detail: { en: "deaf reads “stale” (rev 1).", zh: "deaf 读取 “stale”（修订号 1）。" }, expectedState: { en: "deaf L1 rev 1", zh: "deaf L1 修订号 1" } },
        { label: { en: "Change + relay", zh: "变更 + relay" }, detail: { en: "rev 2; relaying instance raises the fence; deaf hears nothing.", zh: "修订号 2；relaying 实例提升栅栏；deaf 什么也没听到。" }, expectedState: { en: "fence 2, deaf L1 rev 1", zh: "栅栏 2、deaf L1 修订号 1" } },
        { label: { en: "Stale read", zh: "陈旧读取" }, detail: { en: "deaf still returns “stale”.", zh: "deaf 仍返回 “stale”。" } },
        { label: { en: "Sweep", zh: "扫描" }, detail: { en: "MGET fences → 1 < 2 → invalidate(2).", zh: "MGET 栅栏 → 1 < 2 → invalidate(2)。" }, expectedState: { en: "deaf L1 ∅, watermark 2", zh: "deaf L1 ∅、水位线 2" } },
        { label: { en: "Fresh read", zh: "新鲜读取" }, detail: { en: "Rebuild returns “fresh”.", zh: "重建返回 “fresh”。" } },
      ],
      productionRefs: ["m10.reconciler", "m10.redis-fences-mget"],
      prereqLessons: ["m10-anti-entropy-staleness"],
    },
    {
      id: "wt.m10.zero-fence-expires",
      testId: "RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent",
      kind: "integration",
      guarantee: { en: "`initFence(unknown, 0)` creates a fence with a positive TTL ≤ 30 s, while `initFence(real, 3)` creates a permanent one (PTTL −1).", zh: "`initFence(unknown, 0)` 创建 TTL 为正且 ≤ 30 秒的栅栏，而 `initFence(real, 3)` 创建永久栅栏（PTTL −1）。" },
      withoutImplementation: { en: "Without the PEXPIRE branch, the zero fence would have PTTL −1 — the C12 defect (one permanent key per unknown id).", zh: "没有 PEXPIRE 分支时，零栅栏的 PTTL 为 −1——即 C12 缺陷（每个未知 id 一个永久 Key）。" },
      whyNecessary: { en: "It pins the fix at the Redis level; C12 found the defect only at the system level.", zh: "它在 Redis 层面固定了修复；C12 只在系统层面发现了缺陷。" },
      realDeps: { en: "Real Redis (Testcontainers), real `rc-init-fence.lua`, a raw `StringRedisTemplate` to read PTTL.", zh: "真实 Redis（Testcontainers）、真实 `rc-init-fence.lua`、读取 PTTL 的原始 `StringRedisTemplate`。" },
      mockedDeps: { en: "None.", zh: "没有。" },
      dataSetup: { en: "Two random ids: unknown and real.", zh: "两个随机 id：unknown 和 real。" },
      operation: { en: "`initFence(unknown, 0)`, `initFence(real, 3)`, then `getExpire` on both fence keys.", zh: "`initFence(unknown, 0)`、`initFence(real, 3)`，然后对两个栅栏 Key 调用 `getExpire`。" },
      assertions: { en: "0 < zero-fence TTL ≤ 30,000 ms; real fence TTL = −1.", zh: "0 < 零栅栏 TTL ≤ 30,000 毫秒；真实栅栏 TTL = −1。" },
      whyAssertionsProve: { en: "Directly observes the two TTL policies on real keys.", zh: "在真实 Key 上直接观察两种 TTL 策略。" },
      wouldFailIf: { en: "The `if ARGV[1] == '0' then PEXPIRE` branch were removed, or Java passed a 0 TTL.", zh: "删除 `if ARGV[1] == '0' then PEXPIRE` 分支，或 Java 传入 0 TTL。" },
      doesNotProve: { en: "System-level growth over thousands of ids — that is C12's job.", zh: "不能证明数千个 id 下的系统级增长——那是 C12 的任务。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent",
      interviewAngle: { en: "Pair it with C12: an experiment found the defect, a focused integration test prevents its return.", zh: "与 C12 配合讲：实验发现缺陷，专门的集成测试防止它回归。" },
      steps: [
        { label: { en: "Zero fence", zh: "零栅栏" }, detail: { en: "SET fence 0 + PEXPIRE 30,000.", zh: "SET fence 0 + PEXPIRE 30,000。" }, expectedState: { en: "PTTL ∈ (0, 30 s]", zh: "PTTL ∈ (0, 30 秒]" } },
        { label: { en: "Real fence", zh: "真实栅栏" }, detail: { en: "SET fence 3, no PEXPIRE.", zh: "SET fence 3，不 PEXPIRE。" }, expectedState: { en: "PTTL −1", zh: "PTTL −1" } },
      ],
      productionRefs: ["m10.init-fence-lua", "m10.init-fence-java"],
      prereqLessons: ["m10-fence-key-growth"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m10.delete-race", category: "version-fencing", difficulty: "intermediate", format: "race", lessonId: "m10-stale-population",
      prompt: { en: "Without version fencing: (1) reader A loads OPEN (rev 1); (2) admin commits CANCELLED (rev 2); (3) the writer deletes the cache key; (4) A writes OPEN into the cache. What does the cache hold, and until when?", zh: "没有版本栅栏时：(1) 读者 A 加载 OPEN（修订号 1）；(2) 管理员提交 CANCELLED（修订号 2）；(3) 写者删除缓存 Key；(4) A 把 OPEN 写入缓存。缓存里是什么？持续到何时？" },
      options: [
        { id: "a", text: { en: "Nothing — step 3 deleted it", zh: "什么都没有——第 3 步删除了它" }, correct: false, why: { en: "Step 4 happens after the delete.", zh: "第 4 步发生在删除之后。" } },
        { id: "b", text: { en: "OPEN (stale) until the entry's TTL expires", zh: "OPEN（陈旧），直到条目 TTL 过期" }, correct: true, why: { en: "Nothing orders the delete and A's write; only the TTL bounds it.", zh: "删除与 A 的写入之间没有排序；只有 TTL 限定它。" } },
        { id: "c", text: { en: "CANCELLED, because the database wins", zh: "CANCELLED，因为数据库优先" }, correct: false, why: { en: "The cache does not consult the database on write.", zh: "缓存在写入时不会查询数据库。" } },
      ],
      hints: [{ en: "What prevents step 4?", zh: "什么能阻止第 4 步？" }],
      explanation: { en: "With the fence, step (3) is replaced by raising the fence to 2, and step (4) returns STALE_VERSION.", zh: "有了栅栏，第 (3) 步变为把栅栏提升到 2，第 (4) 步返回 STALE_VERSION。" },
      refs: ["m10.populate-lua"],
    },
    {
      id: "q.m10.window-tf", category: "version-fencing", difficulty: "l4", format: "truefalse", lessonId: "m10-stale-population",
      prompt: { en: "True or false: with version fencing, a reader can never put an outdated revision into Redis.", zh: "判断：有了版本栅栏，读者永远无法把过时的修订号写进 Redis。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "If it populates before the invalidation raises the fence, the write is accepted.", zh: "如果它在失效提升栅栏之前写入，写入会被接受。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "The pre-invalidation window: STORED with the old fence, later deleted by rc-invalidate.", zh: "失效前窗口：在旧栅栏下 STORED，之后被 rc-invalidate 删除。" } },
      ],
      hints: [{ en: "What is the fence's value before the invalidation arrives?", zh: "失效到达之前栅栏的值是多少？" }],
      explanation: { en: "The fence prevents regressions *after* a revision is known; it cannot know about a commit the relay has not delivered yet. `aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce` asserts the window.", zh: "栅栏防止的是某修订号*已知之后*的回退；它无法知道 relay 尚未投递的提交。`aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce` 断言了这个窗口。" },
      testIds: ["CacheInvalidationIntegrationTests#aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce"],
    },
    {
      id: "q.m10.stale-interview", category: "version-fencing", difficulty: "l4", format: "open", lessonId: "m10-stale-population",
      prompt: { en: "Interview: “In cache-aside, you update the database and then delete the cache. Can stale data still appear? How did you handle it?”", zh: "面试：“在 Cache-aside 中，你先更新数据库再删除缓存。还会出现陈旧数据吗？你们如何处理？”" },
      hints: [{ en: "Timeline, fence, deterministic test, remaining window.", zh: "时间线、栅栏、确定性测试、剩余窗口。" }],
      explanation: { en: "Draw the race, explain the version-based refusal, cite the gate test and C06, then state the window honestly.", zh: "画出竞态，解释基于版本的拒绝，引用 gate 测试和 C06，再诚实说明窗口。" },
      rubric: [
        { en: "Race: slow reader loaded old version before commit and writes after the delete", zh: "竞态：慢读者在提交前加载旧版本，在删除之后写入" },
        { en: "Revision from the DB trigger, read with the payload in one statement", zh: "修订号来自数据库触发器，与 payload 在同一语句中读出" },
        { en: "Fence raised by the invalidation; rc-populate refuses candidate < fence (STALE_VERSION) atomically", zh: "栅栏由失效提升；rc-populate 原子地拒绝 候选 < 栅栏（STALE_VERSION）" },
        { en: "L1 filled only if L2 accepted + watermark", zh: "只有 L2 接受时才填 L1 + 水位线" },
        { en: "Evidence: gate-based integration test, C06; remaining pre-invalidation window", zh: "证据：基于 gate 的集成测试、C06；剩余的失效前窗口" },
      ],
      modelAnswer: {
        en: "“Yes — a reader that loaded version one before the commit can write it after the delete. We made writes conditional on a version. A trigger maintains a revision, read in the same statement as the payload; the invalidation raises a fence in Redis; and population is a Lua script that refuses anything below the fence. Caffeine is only filled if Redis accepted. We test it with a gate that pauses the reader between load and write, and the lab repeated it with a real cancel on two replicas. The remaining window is a reader that populates before the invalidation arrives — that's accepted and then deleted, so staleness is bounded by invalidation latency.”",
        zh: "会——在提交前加载了版本 1 的读者，可能在删除之后写入。我们让写入以版本为条件：触发器维护修订号，与 payload 同一语句读出；失效提升 Redis 中的栅栏；写入是拒绝低于栅栏的 Lua 脚本。只有 Redis 接受时才填 Caffeine。用在加载和写入之间暂停读者的 gate 测试，实验在两个副本上用真实取消重复验证。剩余窗口是失效到达前就写入的读者——被接受后再被删除，所以陈旧性受失效延迟限定。",
      },
      followUps: [{ en: "Why not delayed double delete?", zh: "为什么不用延迟双删？" }],
      refs: ["m10.populate-lua", "m08.origin-sql"],
    },
    {
      id: "q.m10.populate-predict", category: "version-fencing", difficulty: "intermediate", format: "predict", lessonId: "m10-version-fence",
      prompt: { en: "Redis state: fence = \"3\", data hash `v` = \"3\". A population arrives with candidate revision \"2\", no lock required. What does rc-populate.lua return?", zh: "Redis 状态：fence = \"3\"，data hash 的 `v` = \"3\"。一次写入的候选修订号为 \"2\"，不要求锁。rc-populate.lua 返回什么？" },
      options: [
        { id: "a", text: { en: "SUPERSEDED", zh: "SUPERSEDED" }, correct: false, why: { en: "The fence check (step 3) runs before the cached-entry check (step 4).", zh: "栅栏检查（第 3 步）在已缓存条目检查（第 4 步）之前执行。" } },
        { id: "b", text: { en: "STALE_VERSION", zh: "STALE_VERSION" }, correct: true, why: { en: "\"2\" < \"3\" at the fence check.", zh: "在栅栏检查处 \"2\" < \"3\"。" } },
        { id: "c", text: { en: "STORED", zh: "STORED" }, correct: false, why: { en: "Nothing is written for an older candidate.", zh: "更旧的候选不会写入任何东西。" } },
        { id: "d", text: { en: "FENCE_MISSING", zh: "FENCE_MISSING" }, correct: false, why: { en: "The fence exists.", zh: "栅栏存在。" } },
      ],
      hints: [{ en: "Order: owner → fence present → fence compare → entry compare.", zh: "顺序：所有者 → 栅栏存在 → 栅栏比较 → 条目比较。" }],
      explanation: { en: "SUPERSEDED matters when the fence was reset lower than the entry (e.g. recovered to a stale value).", zh: "SUPERSEDED 在栅栏被重置得比条目低时才起作用（例如恢复成陈旧值）。" },
      refs: ["m10.populate-lua"],
      testIds: ["RedisReadCacheIntegrationTests#aPopulationOlderThanTheFenceIsRejectedAndWritesNothing"],
    },
    {
      id: "q.m10.string-compare", category: "version-fencing", difficulty: "l4", format: "single", lessonId: "m10-version-fence",
      prompt: { en: "Why do the read-cache Lua scripts compare revisions with a custom `cmp` on decimal strings instead of `tonumber`?", zh: "为什么读缓存的 Lua 脚本用自定义的十进制字符串 `cmp` 比较修订号，而不用 `tonumber`？" },
      options: [
        { id: "a", text: { en: "Redis cannot convert strings to numbers", zh: "Redis 无法把字符串转换成数字" }, correct: false, why: { en: "`tonumber` exists in Redis Lua.", zh: "Redis Lua 中有 `tonumber`。" } },
        { id: "b", text: { en: "Lua numbers are doubles: integers above 2^53 lose precision; length-then-lexicographic comparison is exact", zh: "Lua 数字是双精度浮点：超过 2^53 的整数会丢精度；先比长度再按字典序比较是精确的" }, correct: true, why: { en: "ADR-9; tested by `revisionsAbove2Pow53AreComparedExactly`.", zh: "ADR-9；由 `revisionsAbove2Pow53AreComparedExactly` 测试。" } },
        { id: "c", text: { en: "String comparison is faster", zh: "字符串比较更快" }, correct: false, why: { en: "Speed is not the reason.", zh: "速度不是原因。" } },
      ],
      hints: [{ en: "What type is a Lua number in Redis 7?", zh: "Redis 7 中 Lua 数字是什么类型？" }],
      explanation: { en: "Comparing lengths first works because revisions are non-negative integers without leading zeros.", zh: "先比较长度之所以可行，是因为修订号是没有前导零的非负整数。" },
      refs: ["m10.populate-lua"],
      testIds: ["RedisReadCacheIntegrationTests#revisionsAbove2Pow53AreComparedExactly"],
    },
    {
      id: "q.m10.three-numbers", category: "version-fencing", difficulty: "l5", format: "multi", lessonId: "m10-version-fence",
      prompt: { en: "Which statements about the lock ownership token, the resource revision and a fencing token are correct in this project? (Select all.)", zh: "关于本项目中的锁所有权令牌、资源修订号和 fencing token，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "The ownership token is a random UUID that only proves who holds the current lease", zh: "所有权令牌是随机 UUID，只证明谁持有当前租约" }, correct: true, why: { en: "Used by rc-unlock and the LOCK_NOT_OWNED check.", zh: "用于 rc-unlock 和 LOCK_NOT_OWNED 检查。" } },
        { id: "b", text: { en: "The revision is monotonic and maintained by a database trigger", zh: "修订号单调递增，由数据库触发器维护" }, correct: true, why: { en: "V4 migration.", zh: "V4 迁移。" } },
        { id: "c", text: { en: "A counter incremented on every lock grant fences Redis writes", zh: "每次授锁递增的计数器为 Redis 写入提供栅栏" }, correct: false, why: { en: "Not implemented; the revision plays the fencing role (ADR-6).", zh: "未实现；由修订号承担栅栏角色（ADR-6）。" } },
        { id: "d", text: { en: "Passing the ownership check is enough for a population to be stored", zh: "通过所有权检查就足以让写入被存储" }, correct: false, why: { en: "It must also pass the fence and the cached-entry checks.", zh: "还必须通过栅栏和已缓存条目检查。" } },
      ],
      hints: [{ en: "Ownership ≠ freshness.", zh: "所有权 ≠ 新鲜度。" }],
      explanation: { en: "Design doc §7 table: token protects release/ownership, revision protects freshness, fencing token not used.", zh: "设计文档 §7 表格：令牌保护释放/所有权，修订号保护新鲜度，fencing token 未使用。" },
      refs: ["m10.populate-lua", "m09.lock-acquire-release"],
    },
    {
      id: "q.m10.fence-interview", category: "version-fencing", difficulty: "l5", format: "open", lessonId: "m10-version-fence",
      prompt: { en: "Interview: “Explain your version fence. What happens if the fence key is lost?”", zh: "面试：“解释你们的版本栅栏。栅栏 Key 丢失会怎样？”" },
      hints: [{ en: "Revision source, fence TTL policy, script steps, FENCE_MISSING recovery, SUPERSEDED.", zh: "修订号来源、栅栏 TTL 策略、脚本步骤、FENCE_MISSING 恢复、SUPERSEDED。" }],
      explanation: { en: "A strong answer covers the normal path and the degraded one, and why missing ≠ valid.", zh: "好的回答涵盖正常路径与降级路径，并说明为什么缺失 ≠ 有效。" },
      rubric: [
        { en: "Revision maintained by a BEFORE UPDATE trigger; statements cannot set it; covers native SQL", zh: "修订号由 BEFORE UPDATE 触发器维护；语句无法设置；覆盖原生 SQL" },
        { en: "Fence = highest valid revision; no TTL for ≥ 1 (survives data expiry)", zh: "栅栏 = 已知有效的最高修订号；≥ 1 时无 TTL（比数据过期活得久）" },
        { en: "rc-populate steps: owner → present → ≥ fence → ≥ cached → write", zh: "rc-populate 步骤：所有者 → 存在 → ≥ 栅栏 → ≥ 已缓存 → 写入" },
        { en: "Lost fence → FENCE_MISSING → loadRevision → initFence → retry once (missing ≠ valid)", zh: "栅栏丢失 → FENCE_MISSING → loadRevision → initFence → 重试一次（缺失 ≠ 有效）" },
        { en: "SUPERSEDED protects a newer entry even if the fence is re-initialised low", zh: "即使栅栏被重新初始化得较低，SUPERSEDED 也保护更新的条目" },
      ],
      modelAnswer: {
        en: "“The database owns a monotonic revision — a trigger bumps it on metadata changes and overwrites anything a statement writes. Redis keeps a fence per event, the highest revision known valid, with no TTL for real events. Every population runs a Lua script: if the lock is required, check the token; if the fence is missing, return FENCE_MISSING; if the candidate is below the fence, STALE_VERSION; if it's below the cached entry, SUPERSEDED; otherwise write. If the fence is lost — a restart or eviction — we never treat that as permission: we read the current revision from PostgreSQL, re-initialise the fence, and retry once. And even if that recovered fence were stale, the entry's own revision stops us from going backwards.”",
        zh: "数据库拥有单调修订号——触发器在元数据变化时提升它，并覆盖语句写入的任何值。Redis 为每个活动保存栅栏，即已知有效的最高修订号，真实活动的栅栏没有 TTL。每次写入执行 Lua 脚本：若要求锁则检查令牌；栅栏缺失返回 FENCE_MISSING；候选低于栅栏返回 STALE_VERSION；低于已缓存条目返回 SUPERSEDED；否则写入。栅栏丢失（重启或淘汰）绝不被当作许可：从 PostgreSQL 读取当前修订号、重新初始化栅栏、重试一次。即使恢复的栅栏是陈旧的，条目自身的修订号也能阻止回退。",
      },
      followUps: [{ en: "Why not JPA @Version?", zh: "为什么不用 JPA @Version？" }, { en: "What about revision 0 fences?", zh: "修订号 0 的栅栏呢？" }],
      refs: ["m10.populate-lua", "m10.fence-recovery", "m10.v4-migration"],
    },
    {
      id: "q.m10.after-commit-tx", category: "outbox", difficulty: "l4", format: "txboundary", lessonId: "m10-invalidation-outbox",
      prompt: { en: "Where must the cache invalidation intent be written so that a crash immediately after the database commit cannot lose it?", zh: "缓存失效意图必须写在哪里，才能让数据库提交后立即崩溃也不会丢失它？" },
      options: [
        { id: "a", text: { en: "In an `@TransactionalEventListener(AFTER_COMMIT)` that calls Redis", zh: "在调用 Redis 的 `@TransactionalEventListener(AFTER_COMMIT)` 中" }, correct: false, why: { en: "Runs after the commit; a crash in between loses it.", zh: "在提交之后运行；中途崩溃就会丢失。" } },
        { id: "b", text: { en: "In an outbox table row inserted inside the same transaction as the change (here, by an AFTER trigger)", zh: "在与变更同一事务中插入的 Outbox 表行里（这里由 AFTER 触发器插入）" }, correct: true, why: { en: "Commit ⇔ intent exists.", zh: "提交 ⇔ 意图存在。" } },
        { id: "c", text: { en: "In a Redis key written before the transaction begins", zh: "在事务开始前写入的 Redis Key 中" }, correct: false, why: { en: "If the transaction rolls back, a phantom invalidation remains; and Redis and Postgres are not atomic together.", zh: "若事务回滚，会留下幽灵失效；且 Redis 与 Postgres 不能共同原子化。" } },
      ],
      hints: [{ en: "Which store participates in the transaction?", zh: "哪个存储参与了事务？" }],
      explanation: { en: "ADR-2. `aRolledBackChangeLeavesNoRevisionAndNoOutboxRow` and `theOutboxRowIsCommittedAtomicallyWithTheChange` pin the boundary.", zh: "ADR-2。`aRolledBackChangeLeavesNoRevisionAndNoOutboxRow` 和 `theOutboxRowIsCommittedAtomicallyWithTheChange` 固定了这个边界。" },
      refs: ["m10.v4-migration"],
      testIds: ["EventRevisionTriggerTests#aRolledBackChangeLeavesNoRevisionAndNoOutboxRow", "EventRevisionTriggerTests#theOutboxRowIsCommittedAtomicallyWithTheChange"],
    },
    {
      id: "q.m10.skip-locked", category: "outbox", difficulty: "intermediate", format: "single", lessonId: "m10-invalidation-outbox",
      prompt: { en: "Two replicas run `CacheInvalidationRelay.runOnce()` at the same time over 40 unpublished rows. What does `FOR UPDATE SKIP LOCKED` achieve?", zh: "两个副本同时对 40 行未发布记录运行 `CacheInvalidationRelay.runOnce()`。`FOR UPDATE SKIP LOCKED` 实现了什么？" },
      options: [
        { id: "a", text: { en: "Each row is processed by at most one relay at a time; together they publish all 40", zh: "每行同一时刻最多被一个 relay 处理；两者合计发布全部 40 行" }, correct: true, why: { en: "`relaysThatShareTheOutboxPublishEveryRowExactlyOnce`.", zh: "`relaysThatShareTheOutboxPublishEveryRowExactlyOnce`。" } },
        { id: "b", text: { en: "Guaranteed exactly-once end-to-end delivery even across failures", zh: "即使跨故障也保证端到端恰好一次投递" }, correct: false, why: { en: "A failure after publishing but before the commit re-delivers: at least once.", zh: "发布后、提交前失败会重新投递：至少一次。" } },
        { id: "c", text: { en: "The second relay blocks until the first commits", zh: "第二个 relay 阻塞直到第一个提交" }, correct: false, why: { en: "That is plain FOR UPDATE; SKIP LOCKED skips instead of waiting.", zh: "那是普通的 FOR UPDATE；SKIP LOCKED 是跳过而不是等待。" } },
      ],
      hints: [{ en: "Skip vs wait.", zh: "跳过 vs 等待。" }],
      explanation: { en: "SKIP LOCKED gives work sharing without concurrent duplicates; monotonic consumers handle the remaining duplicates.", zh: "SKIP LOCKED 实现无并发重复的工作分摊；剩余的重复由单调消费者处理。" },
      refs: ["m10.relay-run-once"],
      testIds: ["CacheInvalidationIntegrationTests#relaysThatShareTheOutboxPublishEveryRowExactlyOnce"],
    },
    {
      id: "q.m10.relay-order", category: "outbox", difficulty: "intermediate", format: "order", lessonId: "m10-invalidation-outbox",
      prompt: { en: "Order the steps of one relay batch, as implemented.", zh: "按实现顺序排列一次 relay 批处理的步骤。" },
      orderItems: [
        { en: "Begin transaction; SELECT unpublished rows ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED", zh: "开启事务；SELECT 未发布行 ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED" },
        { en: "Invalidate this JVM's L1 (watermark up)", zh: "让本 JVM 的 L1 失效（提升水位线）" },
        { en: "rc-invalidate.lua on Redis (fence up, older entry deleted)", zh: "在 Redis 上执行 rc-invalidate.lua（提升栅栏、删除更旧条目）" },
        { en: "Publish id|revision|commitMillis on Pub/Sub", zh: "在 Pub/Sub 上发布 id|revision|commitMillis" },
        { en: "UPDATE published_at for processed rows; commit", zh: "更新已处理行的 published_at；提交" },
      ],
      hints: [{ en: "Local first; mark last.", zh: "本地优先；最后标记。" }],
      explanation: { en: "L1 first is a review fix (correct because the row is committed). Marking last means any earlier failure rolls back and retries.", zh: "先处理 L1 是一项评审修复（因为行已提交，所以正确）。最后标记意味着之前任何失败都会回滚并重试。" },
      refs: ["m10.relay-run-once"],
    },
    {
      id: "q.m10.outbox-interview", category: "outbox", difficulty: "l4", format: "open", lessonId: "m10-invalidation-outbox",
      prompt: { en: "Interview: “How do you make sure a cache invalidation is never lost, and why use FOR UPDATE SKIP LOCKED? What happens on duplicate delivery?”", zh: "面试：“如何确保缓存失效永不丢失？为什么用 FOR UPDATE SKIP LOCKED？重复投递会怎样？”" },
      hints: [{ en: "Trigger in the same tx; relay steps; at-least-once; monotonic consumers.", zh: "同一事务中的触发器；relay 步骤；至少一次；单调消费者。" }],
      explanation: { en: "Durability, delivery, idempotence: three parts of one answer.", zh: "持久性、投递、幂等：一个答案的三部分。" },
      rubric: [
        { en: "AFTER_COMMIT loses invalidations in the crash window", zh: "AFTER_COMMIT 在崩溃窗口中丢失失效" },
        { en: "Trigger writes outbox row in the same transaction (commit ⇔ row)", zh: "触发器在同一事务中写 Outbox 行（提交 ⇔ 行）" },
        { en: "Relay: 200 ms, one tx, SKIP LOCKED for sharing between replicas, rollback on Redis failure", zh: "Relay：200 毫秒、一个事务、SKIP LOCKED 用于副本间分摊、Redis 故障时回滚" },
        { en: "At-least-once; duplicates/reordering harmless because fence and watermark are monotonic", zh: "至少一次；栅栏与水位线单调，所以重复/乱序无害" },
        { en: "Evidence: crash test, Redis-down test, C07 ~119 ms", zh: "证据：崩溃测试、Redis 宕机测试、C07 约 119 毫秒" },
      ],
      modelAnswer: {
        en: "“The intent is written by a database trigger into an outbox table in the same transaction as the change, so commit means the row exists — an after-commit listener would lose it if we crashed in between. A relay polls every two hundred milliseconds in one transaction: it selects unpublished rows with FOR UPDATE SKIP LOCKED, so several replicas share the rows without processing the same row concurrently, applies each one to local Caffeine, Redis and Pub/Sub, and marks them published. If Redis is down the batch rolls back and retries. Delivery is at least once, and duplicates are harmless because the fence and watermark only go up — an old or repeated revision is a no-op.”",
        zh: "意图由数据库触发器在与变更同一事务中写入 Outbox 表，所以提交即意味着行存在——提交后监听器在中途崩溃时会丢失它。relay 每 200 毫秒在一个事务中轮询：用 FOR UPDATE SKIP LOCKED 选取未发布行，多个副本分摊而不会并发处理同一行，把每行应用到本地 Caffeine、Redis 和 Pub/Sub，然后标记已发布。Redis 宕机则回滚重试。投递是至少一次，重复无害，因为栅栏和水位线只增不减——旧的或重复的修订号就是空操作。",
      },
      followUps: [{ en: "How does this compare to Debezium CDC?", zh: "这和 Debezium CDC 相比如何？" }],
      refs: ["m10.relay-run-once", "m10.v4-migration"],
    },
    {
      id: "q.m10.pubsub-decision", category: "caching", difficulty: "intermediate", format: "decision", lessonId: "m10-pubsub-cross-instance",
      prompt: { en: "You need every activity-service replica to drop its Caffeine entry when an event changes. Which Redis mechanism fits, as chosen in this project?", zh: "活动变更时，你需要每个 activity-service 副本都丢弃自己的 Caffeine 条目。本项目选择了哪种 Redis 机制？" },
      options: [
        { id: "a", text: { en: "A Streams consumer group shared by all replicas", zh: "所有副本共享的 Streams 消费者组" }, correct: false, why: { en: "Each entry goes to one consumer — the others never hear it.", zh: "每条消息只给一个消费者——其他副本永远收不到。" } },
        { id: "b", text: { en: "Pub/Sub broadcast, with an anti-entropy sweep for missed messages", zh: "Pub/Sub 广播，并用反熵扫描处理丢失的消息" }, correct: true, why: { en: "ADR-3.", zh: "ADR-3。" } },
        { id: "c", text: { en: "A Redis list each replica pops from", zh: "每个副本从中弹出的 Redis 列表" }, correct: false, why: { en: "Popping also delivers to one replica only.", zh: "弹出同样只投递给一个副本。" } },
      ],
      hints: [{ en: "Broadcast vs work distribution.", zh: "广播 vs 分发工作。" }],
      explanation: { en: "Use consumer groups for work (registrations), Pub/Sub for broadcast (invalidations).", zh: "工作（报名）用消费者组，广播（失效）用 Pub/Sub。" },
      refs: ["m10.subscriber"],
    },
    {
      id: "q.m10.pubsub-duplicate-tf", category: "caching", difficulty: "foundation", format: "truefalse", lessonId: "m10-pubsub-cross-instance",
      prompt: { en: "True or false: the replica whose relay published an invalidation also receives its own Pub/Sub message, and this can wrongly remove a newer L1 entry.", zh: "判断：发布失效的 relay 所在副本也会收到自己的 Pub/Sub 消息，这可能错误地移除更新的 L1 条目。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "It does receive it, but invalidate only removes entries *older* than the revision.", zh: "它确实会收到，但 invalidate 只移除比该修订号*更旧*的条目。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "The echo is a harmless duplicate: monotonic watermark, no removal of newer entries.", zh: "回声是无害的重复：水位线单调，不会移除更新的条目。" } },
      ],
      hints: [{ en: "Read the `old.revision() < revision` condition in invalidate.", zh: "读 invalidate 中的 `old.revision() < revision` 条件。" }],
      explanation: { en: "C07 shows the relaying replica counting relay 1 and pub/sub 1 for one change.", zh: "C07 显示执行 relay 的副本对一次变更计数 relay 1、pub/sub 1。" },
      refs: ["m10.l1-invalidate"],
    },
    {
      id: "q.m10.pubsub-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m10-pubsub-cross-instance",
      prompt: { en: "Interview: “Why is a lost Pub/Sub message not a bug in your design? What is the fallback and its bound?”", zh: "面试：“为什么在你们的设计中丢失 Pub/Sub 消息不算 bug？兜底是什么？上限是多少？”" },
      hints: [{ en: "Fire-and-forget by design, two fallbacks, measured bounds.", zh: "设计上就是发后即忘、两层兜底、实测上限。" }],
      explanation: { en: "Turn a weakness into an explicit, measured, bounded design decision.", zh: "把弱点变成明确、实测、有界的设计决策。" },
      rubric: [
        { en: "Pub/Sub is fire-and-forget; disconnected subscribers miss messages", zh: "Pub/Sub 是发后即忘；断连的订阅者会错过消息" },
        { en: "Chosen for broadcast semantics (consumer groups share)", zh: "因广播语义而选择（消费者组是分摊）" },
        { en: "L1Reconciler: every 3 s, MGET fences, drop entries below fence", zh: "L1Reconciler：每 3 秒、MGET 栅栏、丢弃低于栅栏的条目" },
        { en: "L1 TTL 15 s when Redis is also down", zh: "Redis 也宕机时依靠 15 秒 L1 TTL" },
        { en: "C11: 990 ms with sweep, 15,041 ms without", zh: "C11：有扫描 990 毫秒，无扫描 15,041 毫秒" },
      ],
      modelAnswer: {
        en: "“Because it's an accepted, bounded case. Pub/Sub is fire-and-forget — a replica that's reconnecting just misses the message — but it's the right tool for broadcast. So we added an anti-entropy sweep: every three seconds each replica MGETs the Redis fences of everything in its Caffeine and drops entries below their fence. If Redis is also down, the fifteen-second L1 TTL is the bound. In the lab we dropped a message on purpose: the replica was stale about one second with the sweep and fifteen seconds without it.”",
        zh: "因为这是被接受的、有界的情况。Pub/Sub 是发后即忘——正在重连的副本就会错过消息——但它是广播的正确工具。所以我们加了反熵扫描：每 3 秒每个副本对 Caffeine 中所有条目 MGET Redis 栅栏，丢弃低于栅栏的条目。Redis 也宕机时，15 秒 L1 TTL 是上限。实验中故意丢一条消息：有扫描时副本陈旧约 1 秒，没有时 15 秒。",
      },
      followUps: [{ en: "Why not make the sweep run every 100 ms?", zh: "为什么不让扫描每 100 毫秒运行一次？" }],
      refs: ["m10.subscriber", "m10.reconciler"],
    },
    {
      id: "q.m10.staleness-c11", category: "observability", difficulty: "intermediate", format: "grafana", lessonId: "m10-anti-entropy-staleness",
      prompt: { en: "Lab C11 (latest run) dropped one Pub/Sub message on replica 2. Sweep ON: fresh after 990 ms. Sweep OFF: fresh after 15,041 ms. Which explanation fits both numbers?", zh: "实验 C11（最新运行）在副本 2 上丢弃了一条 Pub/Sub 消息。扫描开启：990 毫秒后恢复新鲜。扫描关闭：15,041 毫秒后恢复。哪个解释同时符合两个数字？" },
      options: [
        { id: "a", text: { en: "ON is bounded by the 3 s sweep interval; OFF by the 15 s L1 TTL (counted from when the entry was written, ~58 ms before the cancel)", zh: "开启时受 3 秒扫描间隔限制；关闭时受 15 秒 L1 TTL 限制（从条目写入时算起，约在取消前 58 毫秒）" }, correct: true, why: { en: "Matches the recorded observations (`FRESH_BY_TTL_SWEEP_OFF`).", zh: "与录制的观察一致（`FRESH_BY_TTL_SWEEP_OFF`）。" } },
        { id: "b", text: { en: "ON is bounded by the 200 ms relay poll", zh: "开启时受 200 毫秒 relay 轮询限制" }, correct: false, why: { en: "The relay ran; the message was dropped — the relay cannot fix replica 2's L1.", zh: "relay 运行了；是消息被丢了——relay 无法修复副本 2 的 L1。" } },
        { id: "c", text: { en: "OFF is bounded by the 180 s Redis TTL", zh: "关闭时受 180 秒 Redis TTL 限制" }, correct: false, why: { en: "Replica 2's stale copy was in L1 (15 s), not L2.", zh: "副本 2 的陈旧副本在 L1（15 秒），而不在 L2。" } },
      ],
      hints: [{ en: "Which mechanism remains when the sweep is off?", zh: "扫描关闭时还剩哪个机制？" }],
      explanation: { en: "Earlier run: 836 ms / 14,992 ms. Both within their bounds.", zh: "较早运行：836 毫秒 / 14,992 毫秒。都在各自上限内。" },
    },
    {
      id: "q.m10.snapshot-recovery", category: "troubleshooting", difficulty: "l5", format: "recovery", lessonId: "m10-anti-entropy-staleness",
      prompt: { en: "Redis was restored from yesterday's RDB snapshot. Fences are behind PostgreSQL and old data entries are back. What is the documented mitigation?", zh: "Redis 从昨天的 RDB 快照恢复。栅栏落后于 PostgreSQL，旧数据条目回来了。文档中的缓解措施是什么？" },
      options: [
        { id: "a", text: { en: "Nothing: the outbox relay re-publishes all rows from yesterday", zh: "不用管：Outbox relay 会重新发布昨天以来的所有行" }, correct: false, why: { en: "Rows already marked published are not re-applied (and published rows are cleaned after 1 h).", zh: "已标记为已发布的行不会被重新应用（且已发布行 1 小时后会被清理）。" } },
        { id: "b", text: { en: "Change activity.read-cache.namespace from v1 to v2 on every instance so old keys are never read; never flush admission keys", zh: "在所有实例上把 activity.read-cache.namespace 从 v1 改为 v2，使旧 Key 永不被读取；绝不清空准入 Key" }, correct: true, why: { en: "Design doc §23 / §26.5 — a follow-up runbook, not yet implemented.", zh: "设计文档 §23 / §26.5——后续运行手册，尚未实现。" } },
        { id: "c", text: { en: "FLUSHALL to clear the stale data", zh: "FLUSHALL 清空陈旧数据" }, correct: false, why: { en: "Redis also holds admission state (`groupevent:*`), which must never be flushed by this procedure.", zh: "Redis 还保存准入状态（`groupevent:*`），此流程绝不能清空它。" } },
      ],
      hints: [{ en: "What does the `v1` in the namespace mean?", zh: "命名空间中的 `v1` 是什么意思？" }],
      explanation: { en: "Without it, stale L2 entries live until their TTL (180 s ± 20 %), and the L1 reconciler compares against stale fences.", zh: "不这样做的话，陈旧 L2 条目会活到 TTL（180 秒 ± 20%），而 L1 reconciler 会与陈旧栅栏比较。" },
    },
    {
      id: "q.m10.consistency-interview", category: "system-design", difficulty: "l5", format: "open", lessonId: "m10-anti-entropy-staleness",
      prompt: { en: "Interview: “Is your cache consistent? State exactly what you guarantee and what you don't.”", zh: "面试：“你们的缓存是一致的吗？准确说出你们保证什么、不保证什么。”" },
      hints: [{ en: "Invariants, bounds with assumptions, explicit non-guarantees.", zh: "不变量、带假设的上限、明确的非保证。" }],
      explanation: { en: "The L5 answer is a contract, not an adjective.", zh: "L5 级的回答是一份契约，而不是一个形容词。" },
      rubric: [
        { en: "Invariants: DB authority, monotonic fence/watermark, stale populate refused, rejected never in L1, duplicates harmless, admission independent", zh: "不变量：数据库权威、栅栏/水位线单调、陈旧写入被拒、被拒写入不进 L1、重复无害、准入独立" },
        { en: "Bounds: few hundred ms healthy; ≤ 3 s missed message; ≤ 15 s no sweep/Redis (C07/C11 numbers)", zh: "上限：健康几百毫秒；丢消息 ≤ 3 秒；无扫描/Redis ≤ 15 秒（C07/C11 数字）" },
        { en: "Assumptions: relay running, Redis reachable; not SLAs", zh: "假设：relay 在运行、Redis 可达；不是 SLA" },
        { en: "Not guaranteed: strong consistency, pre-invalidation window, partitions", zh: "不保证：强一致、失效前窗口、分区" },
        { en: "Snapshot restore limitation and namespace-bump mitigation (not automated)", zh: "快照恢复局限与升级命名空间的缓解（未自动化）" },
      ],
      modelAnswer: {
        en: "“Not strongly consistent — bounded staleness with hard invariants. Invariants: PostgreSQL is the authority; revisions, fences and watermarks only go up; a population older than the fence is refused atomically and never reaches Caffeine; duplicate or reordered invalidations are no-ops; every committed change has a committed outbox row; and admission never reads the cache. Bounds, assuming the relay runs and Redis is reachable: a few hundred milliseconds normally — about a hundred twenty in the lab; up to three seconds if a replica misses the Pub/Sub message — we measured about one second; up to fifteen seconds without the sweep or Redis. Not guaranteed: read-your-writes, the window where a reader loaded before the commit and populates before the invalidation, partitions, and a Redis restore from an old snapshot, where we'd bump the cache namespace — that's a documented follow-up, not automated.”",
        zh: "不是强一致——是带硬性不变量的有界陈旧。不变量：PostgreSQL 是权威；修订号、栅栏和水位线只增不减；比栅栏旧的写入被原子拒绝且永远到不了 Caffeine；重复或乱序失效是空操作；每个已提交变更都有已提交的 Outbox 行；准入从不读缓存。上限（假设 relay 在运行且 Redis 可达）：正常几百毫秒——实验约 120 毫秒；副本丢失 Pub/Sub 消息时最多 3 秒——实测约 1 秒；无扫描或无 Redis 时最多 15 秒。不保证：读己之写、提交前加载且失效前写入的窗口、分区，以及 Redis 从旧快照恢复——那时要升级缓存命名空间，这是已记录的后续任务，未自动化。",
      },
      followUps: [{ en: "How would you add read-your-writes for the admin who just cancelled?", zh: "如何为刚取消活动的管理员实现读己之写？" }],
      refs: ["m10.reconciler", "m10.populate-lua", "m10.relay-run-once"],
    },
    {
      id: "q.m10.growth-findbug", category: "troubleshooting", difficulty: "l4", format: "findbug", lessonId: "m10-fence-key-growth",
      prompt: { en: "This is the shape of the fence initialisation before the fix. Combined with a public endpoint, what goes wrong?", zh: "这是修复前栅栏初始化的形态。结合公开接口，会出什么问题？" },
      code: { lang: "lua", generic: true, code: "-- called after FENCE_MISSING with the DB revision (0 when the event does not exist)\nlocal fence = redis.call('GET', KEYS[1])\nif (not fence) or cmp(ARGV[1], fence) > 0 then\n  redis.call('SET', KEYS[1], ARGV[1])\n  return 1\nend\nreturn 0", caption: { en: "Reconstructed pre-fix shape (not current code)", zh: "还原的修复前形态（非当前代码）" } },
      options: [
        { id: "a", text: { en: "Fences of real events expire too early", zh: "真实活动的栅栏过早过期" }, correct: false, why: { en: "Nothing here expires — that is the problem.", zh: "这里什么都不过期——这正是问题所在。" } },
        { id: "b", text: { en: "Every distinct unknown id leaves a permanent key with value 0: unbounded Redis growth", zh: "每个不同的未知 id 都留下一个值为 0 的永久 Key：Redis 无界增长" }, correct: true, why: { en: "C12: net +1002 for 1000 ids, +7000 for 7000.", zh: "C12：1000 个 id 净增 +1002，7000 个净增 +7000。" } },
        { id: "c", text: { en: "Stale populations can pass the fence", zh: "陈旧写入可以通过栅栏" }, correct: false, why: { en: "Correctness was fine; memory was not.", zh: "正确性没问题；内存有问题。" } },
      ],
      hints: [{ en: "Who can choose the id, and how many ids exist?", zh: "谁能选择 id？有多少个 id？" }],
      explanation: { en: "Fixed by `PEXPIRE` for revision 0 (30 s default) in rc-init-fence.lua and a TTL argument from RedisReadCache.initFence.", zh: "通过在 rc-init-fence.lua 中对修订号 0 执行 `PEXPIRE`（默认 30 秒）以及 RedisReadCache.initFence 传入 TTL 参数修复。" },
      refs: ["m10.init-fence-lua"],
    },
    {
      id: "q.m10.growth-fix-multi", category: "version-fencing", difficulty: "l4", format: "multi", lessonId: "m10-fence-key-growth",
      prompt: { en: "Why is giving only revision-0 fences a 30 s TTL safe? (Select all that apply.)", zh: "为什么只给修订号 0 的栅栏 30 秒 TTL 是安全的？（多选）" },
      options: [
        { id: "a", text: { en: "If the event is created, rc-invalidate raises the fence to 1 with a plain SET, which removes the TTL", zh: "如果活动被创建，rc-invalidate 用普通 SET 把栅栏提升到 1，从而移除 TTL" }, correct: true, why: { en: "`creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne`.", zh: "`creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne`。" } },
        { id: "b", text: { en: "If the zero fence expires first, the next population gets FENCE_MISSING and recovers from the DB", zh: "如果零栅栏先过期，下一次写入得到 FENCE_MISSING 并从数据库恢复" }, correct: true, why: { en: "`anExpiredZeroFenceIsRecoveredNotTrusted`.", zh: "`anExpiredZeroFenceIsRecoveredNotTrusted`。" } },
        { id: "c", text: { en: "A missing fence lets any population through, so expiry is harmless", zh: "缺失的栅栏允许任何写入通过，所以过期无害" }, correct: false, why: { en: "The opposite: missing ≠ valid; FENCE_MISSING blocks the write.", zh: "恰恰相反：缺失 ≠ 有效；FENCE_MISSING 会阻止写入。" } },
        { id: "d", text: { en: "Real fences (revision ≥ 1) stay permanent, bounded by the number of events", zh: "真实栅栏（修订号 ≥ 1）保持永久，数量受活动数限制" }, correct: true, why: { en: "`aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent`.", zh: "`aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent`。" } },
      ],
      hints: [{ en: "Consider both orderings: create-before-expiry and expiry-before-create.", zh: "考虑两种顺序：先创建后过期，先过期后创建。" }],
      explanation: { en: "An independent review traced these orderings and found no stale-write window (case study §3).", zh: "独立评审追踪了这些顺序，没有发现陈旧写入窗口（案例研究 §3）。" },
      refs: ["m10.init-fence-lua", "m10.invalidate-lua"],
    },
    {
      id: "q.m10.growth-interview", category: "project", difficulty: "l5", format: "open", lessonId: "m10-fence-key-growth",
      prompt: { en: "Interview: “Tell me about a bug you found that your tests didn't catch.”", zh: "面试：“讲一个你发现的、测试没抓到的 bug。”" },
      hints: [{ en: "Context, how it was found, root-cause chain, fix, evidence before/after, what remains.", zh: "背景、如何发现、根因链、修复、修复前后证据、剩余问题。" }],
      explanation: { en: "A STAR-shaped story with real run ids and an honest limitation.", zh: "一个 STAR 结构的故事，带真实运行 id 和诚实的局限。" },
      rubric: [
        { en: "Context: public detail endpoint, fences with no TTL by design", zh: "背景：公开详情接口，栅栏按设计无 TTL" },
        { en: "Found by C12 counting Redis keys over 1000/7000 distinct ids (net +1002 / +7000)", zh: "由 C12 在 1000/7000 个不同 id 下统计 Redis Key 发现（净增 +1002 / +7000）" },
        { en: "Root cause: chain of three reasonable decisions; tests checked keys, not key counts", zh: "根因：三个合理决定组成的链；测试检查 Key，而不是 Key 数量" },
        { en: "Fix: TTL only on revision-0 fences; safety argument for both orderings", zh: "修复：只给修订号 0 的栅栏加 TTL；两种顺序的安全论证" },
        { en: "After: net +2 / +1; remaining 2 DB statements per unknown id, no rate limit", zh: "修复后：净增 +2 / +1；每个未知 id 仍需 2 条数据库语句，无限流" },
      ],
      modelAnswer: {
        en: "“In our multi-layer cache, Redis fence keys deliberately had no TTL so a late stale write is always refused. Fence recovery initialises a missing fence from the database, and for an id that doesn't exist that's zero. Every key was correct and over three hundred tests passed. But a penetration experiment sent a thousand and then seven thousand random ids to the public endpoint and counted Redis keys: net plus one thousand and two, then plus seven thousand — one permanent key per id. The fix was narrow: zero fences get a thirty-second TTL; real ones stay permanent. It's safe because creating the event overwrites the fence with a plain SET, removing the TTL, and an expired zero fence is recovered, not trusted. After the fix the same runs showed plus two and plus one. The lesson for me: test aggregates over the input space, not just each key. What's left is two queries per unknown id, which needs rate limiting.”",
        zh: "在多级缓存中，Redis 栅栏 Key 刻意没有 TTL，以便迟到的陈旧写入永远被拒绝。栅栏恢复从数据库初始化缺失的栅栏，对不存在的 id 就是零。每个 Key 都正确，三百多个测试都通过。但渗透实验向公开接口发送 1000、再 7000 个随机 id 并统计 Redis Key：净增 1002，然后 7000——每个 id 一个永久 Key。修复很窄：零栅栏加 30 秒 TTL，真实栅栏保持永久。安全是因为创建活动会用普通 SET 覆盖栅栏并移除 TTL，过期的零栅栏会被恢复而不是被信任。修复后相同运行显示净增 2 和 1。教训：要测试整个输入空间上的总量，而不只是每个 Key。剩下的是每个未知 id 两次查询，需要限流。",
      },
      followUps: [{ en: "Why not put a TTL on every fence?", zh: "为什么不给每个栅栏都加 TTL？" }, { en: "How would you prevent this class of bug in the future?", zh: "将来如何预防这类 bug？" }],
      refs: ["m10.init-fence-lua", "m10.fence-recovery"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m10.populate-results", topic: "version-fencing", front: { en: "The six results of rc-populate.lua, in check order?", zh: "rc-populate.lua 的六种结果（按检查顺序）？" }, back: { en: "LOCK_NOT_OWNED → FENCE_MISSING → STALE_VERSION → SUPERSEDED → STORED / STORED_ADVANCED. Nothing is written unless STORED*.", zh: "LOCK_NOT_OWNED → FENCE_MISSING → STALE_VERSION → SUPERSEDED → STORED / STORED_ADVANCED。只有 STORED* 才写入。" }, ref: "m10.populate-lua" },
    { id: "fc.m10.revision-trigger", topic: "version-fencing", front: { en: "Who maintains group_events.revision and when does it change?", zh: "谁维护 group_events.revision？它何时变化？" }, back: { en: "A BEFORE UPDATE trigger (V4): +1 when a metadata column changes; unchanged for seats_taken/updated_at; a statement cannot set it.", zh: "BEFORE UPDATE 触发器（V4）：元数据列变化时 +1；seats_taken/updated_at 变化时不变；语句无法设置它。" }, ref: "m10.v4-migration" },
    { id: "fc.m10.missing-fence", topic: "version-fencing", front: { en: "What happens when the fence key is missing?", zh: "栅栏 Key 缺失时会怎样？" }, back: { en: "rc-populate returns FENCE_MISSING (missing ≠ valid). populateWithFenceRecovery loads the DB revision, calls initFence, retries once.", zh: "rc-populate 返回 FENCE_MISSING（缺失 ≠ 有效）。populateWithFenceRecovery 加载数据库修订号，调用 initFence，重试一次。" }, ref: "m10.fence-recovery" },
    { id: "fc.m10.three-numbers", topic: "version-fencing", front: { en: "Lock token vs revision vs fencing token?", zh: "锁令牌 vs 修订号 vs fencing token？" }, back: { en: "Token = random UUID, proves lease ownership. Revision = monotonic DB version, proves freshness. Fencing token (per lock grant) = not used; the revision fences.", zh: "令牌 = 随机 UUID，证明租约所有权。修订号 = 单调数据库版本，证明新鲜度。fencing token（每次授锁）= 未使用；由修订号作栅栏。" } },
    { id: "fc.m10.outbox", topic: "outbox", front: { en: "How is a cache invalidation made durable?", zh: "缓存失效如何持久化？" }, back: { en: "An AFTER trigger inserts a cache_invalidation_outbox row in the writer's transaction; CacheInvalidationRelay (200 ms, FOR UPDATE SKIP LOCKED) applies L1 → Redis → Pub/Sub, then marks published. At least once.", zh: "AFTER 触发器在写者事务中插入 cache_invalidation_outbox 行；CacheInvalidationRelay（200 毫秒、FOR UPDATE SKIP LOCKED）依次应用 L1 → Redis → Pub/Sub，然后标记已发布。至少一次。" }, ref: "m10.relay-run-once" },
    { id: "fc.m10.pubsub", topic: "caching", front: { en: "Why Pub/Sub for L1 invalidation, and what if a message is lost?", zh: "为什么用 Pub/Sub 做 L1 失效？消息丢失怎么办？" }, back: { en: "Broadcast to every JVM (consumer groups share). Lost messages are healed by L1Reconciler (≤ 3 s) or the L1 TTL (≤ 15 s).", zh: "广播给每个 JVM（消费者组是分摊）。丢失的消息由 L1Reconciler（≤ 3 秒）或 L1 TTL（≤ 15 秒）修复。" }, ref: "m10.subscriber" },
    { id: "fc.m10.bounds", topic: "caching", front: { en: "Bounded staleness of L1 (and C11 numbers)?", zh: "L1 的有界陈旧（以及 C11 数字）？" }, back: { en: "Healthy: few hundred ms (C07 ~119 ms). Missed message + sweep: ≤ 3 s (990 ms). No sweep / no Redis: ≤ 15 s TTL (15,041 ms).", zh: "健康：几百毫秒（C07 约 119 毫秒）。丢消息 + 扫描：≤ 3 秒（990 毫秒）。无扫描 / 无 Redis：≤ 15 秒 TTL（15,041 毫秒）。" } },
    { id: "fc.m10.zero-fence", topic: "troubleshooting", front: { en: "What was the C12 fence-key defect and its fix?", zh: "C12 栅栏 Key 缺陷是什么？如何修复？" }, back: { en: "Unknown ids left permanent fence keys with value 0 (net +1002 / +7000). Fix: PEXPIRE 30 s only for revision-0 fences; after the fix net +2 / +1.", zh: "未知 id 留下值为 0 的永久栅栏 Key（净增 +1002 / +7000）。修复：只对修订号 0 的栅栏 PEXPIRE 30 秒；修复后净增 +2 / +1。" }, ref: "m10.init-fence-lua" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.version-fence", en: "Version fence", zh: "版本栅栏", definition: { en: "A stored “highest valid version” that a write must not go below; checked atomically with the write.", zh: "存储的“最高有效版本”，写入不能低于它；与写入一起原子检查。" }, projectExample: { en: "otc:read-cache:v1:event:{id}:fence, checked by rc-populate.lua.", zh: "otc:read-cache:v1:event:{id}:fence，由 rc-populate.lua 检查。" }, lessonIds: ["m10-stale-population", "m10-version-fence", "m10-fence-key-growth"] },
    { id: "g.fencing-token", en: "Fencing token", zh: "Fencing token（栅栏令牌）", definition: { en: "A monotonically increasing number issued with each lock grant; storage rejects writes carrying an older token than one it has seen.", zh: "每次授予锁时签发的单调递增数字；存储拒绝携带比已见过的更旧令牌的写入。" }, projectExample: { en: "Not used: the database revision plays the fencing role (ADR-6).", zh: "未使用：由数据库修订号承担栅栏角色（ADR-6）。" }, lessonIds: ["m10-version-fence"] },
    { id: "g.l1-watermark", en: "L1 revision watermark", zh: "L1 修订水位线", definition: { en: "Per-key highest revision a JVM has seen; L1 refuses entries below it.", zh: "某 JVM 按 Key 见过的最高修订号；L1 拒绝低于它的条目。" }, projectExample: { en: "CaffeineEventCache.watermarks, kept 10 min, updated inside compute.", zh: "CaffeineEventCache.watermarks，保留 10 分钟，在 compute 内更新。" }, lessonIds: ["m10-version-fence"] },
    { id: "g.m10-invalidation-outbox", en: "Cache invalidation outbox", zh: "缓存失效 Outbox", definition: { en: "A table row written in the same transaction as a change, recording that caches must be invalidated; a relay delivers it later at least once.", zh: "与变更在同一事务中写入的表行，记录缓存需要失效；之后由 relay 以至少一次的方式投递。" }, projectExample: { en: "cache_invalidation_outbox (V4 trigger) + CacheInvalidationRelay.", zh: "cache_invalidation_outbox（V4 触发器）+ CacheInvalidationRelay。" }, lessonIds: ["m10-invalidation-outbox"] },
    { id: "g.m10-pubsub-broadcast", en: "Pub/Sub broadcast (L1 invalidation)", zh: "Pub/Sub 广播（L1 失效）", definition: { en: "Fire-and-forget message delivery to every currently connected subscriber; nothing is stored.", zh: "向所有当前已连接订阅者的发后即忘式消息投递；不存储任何东西。" }, projectExample: { en: "Channel otc:read-cache:v1:invalidate, message id|revision|commitMillis.", zh: "频道 otc:read-cache:v1:invalidate，消息 id|revision|commitMillis。" }, lessonIds: ["m10-pubsub-cross-instance"] },
    { id: "g.anti-entropy", en: "Anti-entropy", zh: "反熵", definition: { en: "A periodic background comparison that detects and repairs divergence missed by the normal update path.", zh: "周期性的后台比对，用来发现并修复正常更新路径遗漏的分歧。" }, projectExample: { en: "L1Reconciler: every 3 s, MGET fences of resident L1 keys, drop entries below their fence.", zh: "L1Reconciler：每 3 秒，对驻留 L1 Key MGET 栅栏，丢弃低于栅栏的条目。" }, pronunciation: "AN-tee EN-truh-pee", lessonIds: ["m10-anti-entropy-staleness", "m10-pubsub-cross-instance"] },
    { id: "g.bounded-staleness", en: "Bounded staleness", zh: "有界陈旧", definition: { en: "A guarantee that a read is at most a stated time (or versions) behind the source, under stated assumptions.", zh: "在明确假设下，读取最多落后数据源一个明确的时间（或版本数）的保证。" }, projectExample: { en: "Few hundred ms healthy; ≤ 3 s missed message; ≤ 15 s without sweep/Redis (C07, C11).", zh: "健康几百毫秒；丢消息 ≤ 3 秒；无扫描/Redis ≤ 15 秒（C07、C11）。" }, lessonIds: ["m10-anti-entropy-staleness", "m10-stale-population"] },
    { id: "g.m10-eventual-consistency", en: "Eventual consistency (cache)", zh: "最终一致性（缓存）", definition: { en: "If no new updates occur, all copies eventually converge to the source value; says nothing about how long.", zh: "如果不再有新的更新，所有副本最终都会收敛到数据源的值；但不说明需要多久。" }, projectExample: { en: "The read cache converges to PostgreSQL; bounded staleness adds the “how long”.", zh: "读缓存收敛到 PostgreSQL；有界陈旧补充了“多久”。" }, lessonIds: ["m10-anti-entropy-staleness"] },
  ],
}

export default bundle
