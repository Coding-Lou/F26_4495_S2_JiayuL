import type { ContentBundle } from "../schema"

/**
 * Module 09 — Single-flight and distributed locking.
 * Evidence: LocalSingleFlight, EventDetailCache#rebuildWithDistributedLock, RedisReadCache#tryLock/#unlock,
 * rc-unlock.lua, rc-populate.lua (ownership check), EventOriginLoader#withPermit, readcache tests,
 * perf-lab/recorded C04, C05, C08, C10.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m09-cache-stampede
    {
      id: "m09-cache-stampede",
      moduleId: "m09",
      order: 10,
      title: { en: "Cache stampede: why N concurrent misses become N queries", zh: "缓存踩踏：为什么 N 个并发未命中会变成 N 次查询" },
      depth: "core",
      estMinutes: 35,
      prereqs: ["m08-four-layer-read-path", "m02-threads-races"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An admin cancels a popular event; its cache entry is invalidated. In the next 50 ms, **200 people refresh the page**. Every one of them finds an empty cache. If each reader “helpfully” loads PostgreSQL and fills the cache, the database receives 200 identical queries at the exact moment the cache cannot help. This is a **cache stampede** (also *thundering herd*, close to 缓存击穿).",
        zh: "管理员取消了一个热门活动，其缓存条目被失效。接下来的 50 毫秒里，**200 人刷新了页面**，每个人都看到空缓存。如果每个读者都“好心”地去加载 PostgreSQL 并填充缓存，数据库会在缓存最帮不上忙的时刻收到 200 次相同的查询。这就是**缓存踩踏（Cache stampede）**（也叫*惊群*，接近缓存击穿）。",
      },
      prerequisiteKnowledge: {
        en: "Check-then-act races (Module 02/04): “check the cache” and “fill the cache” are two steps, and other threads run in between.",
        zh: "检查再执行竞态（模块 02/04）：“查缓存”和“填缓存”是两步，中间会有其他线程运行。",
      },
      naive: {
        explanation: {
          en: "Plain cache-aside. Each thread checks, misses, loads and fills. Nothing tells thread #2 that thread #1 is already loading the same key.",
          zh: "朴素的 Cache-aside。每个线程检查、未命中、加载、填充。没有任何机制告诉 2 号线程：1 号线程已经在加载同一个 Key。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Uncoordinated rebuild (not project code)", zh: "无协调的重建（非项目代码）" },
          code: `EventDetail get(UUID id) {
    EventDetail cached = cache.getIfPresent(id);   // 200 threads all see null...
    if (cached != null) return cached;
    EventDetail loaded = repository.load(id);      // ...and all 200 query PostgreSQL
    cache.put(id, loaded);
    return loaded;
}`,
        },
      },
      failure: {
        explanation: {
          en: "The lab measures it directly. Configuration **B1 “caches, no coalescing”** (`CacheLabControls.Strategy.UNCOALESCED`) keeps L1 and L2 but removes single-flight and the lock. In the final 200-reader run (`20261130-220120-c04-0969`) **23 of 200** readers loaded PostgreSQL; in other runs 14–65. They all missed in the gap before the first fill landed. Without any cache (A) it is 200 of 200.",
          zh: "实验直接测量了它。配置 **B1“有缓存、无合并”**（`CacheLabControls.Strategy.UNCOALESCED`）保留 L1 和 L2，但去掉 single-flight 和锁。在最终的 200 读者运行（`20261130-220120-c04-0969`）中，**200 个读者里有 23 个**回源了 PostgreSQL；其他运行中是 14–65 个。它们都在第一次填充落地之前的间隙中未命中。完全没有缓存（A）时是 200/200。",
        },
        playgroundId: "d-cache-stampede",
        mermaid: `sequenceDiagram
  participant T1 as Reader 1
  participant T2 as Reader 2..200
  participant C as Cache
  participant DB as PostgreSQL
  T1->>C: get (miss)
  T2->>C: get (miss)
  T1->>DB: SELECT
  T2->>DB: SELECT (x many)
  T1->>C: put
  T2->>C: put (x many)`,
      },
      solution: {
        en: "Turn N concurrent misses of one key into **one** rebuild, in two scopes:\n\n1. **Inside one JVM — local single-flight** (`LocalSingleFlight`): the first caller of a key becomes the **leader** and runs the loader; callers that arrive while it runs are **followers** and wait for the leader's result.\n2. **Across JVMs — distributed single-flight**: the local leader takes a Redis lock (`SET NX PX` with an ownership token); only the lock holder loads PostgreSQL; other replicas' leaders poll L2 with jittered backoff until the entry appears.\n\nTwo supporting rules:\n- **Double-check**: after getting the lock, read L2 again — someone may have just filled it.\n- **Bounded everything**: followers wait at most 5 s (local) / 2 s (distributed), then fall back to one origin load through the **bulkhead**, which caps concurrent loads at 8 per JVM.\n\nThe lab exposes four configurations through `CacheLabControls.Strategy`: `UNCACHED` (A), `UNCOALESCED` (B1), `LOCAL_SINGLE_FLIGHT` (B2) and `FULL` (C, production behaviour). The switches exist only when `activity.perf-lab.enabled=true`.",
        zh: "把同一 Key 的 N 个并发未命中变成**一次**重建，分两个范围：\n\n1. **JVM 内——本地 single-flight**（`LocalSingleFlight`）：某个 Key 的第一个调用者成为 **leader** 并执行 loader；它执行期间到达的调用者是 **follower**，等待 leader 的结果。\n2. **跨 JVM——分布式 single-flight**：本地 leader 获取 Redis 锁（`SET NX PX` + 所有权令牌）；只有持锁者加载 PostgreSQL；其他副本的 leader 以带抖动的退避轮询 L2，直到条目出现。\n\n两条配套规则：\n- **双重检查（Double-check）**：拿到锁后再读一次 L2——可能刚有人填好了。\n- **一切有界**：follower 最多等 5 秒（本地）/ 2 秒（分布式），然后经**隔板**回源一次；隔板把每 JVM 并发回源限制在 8 次。\n\n实验通过 `CacheLabControls.Strategy` 暴露四种配置：`UNCACHED`（A）、`UNCOALESCED`（B1）、`LOCAL_SINGLE_FLIGHT`（B2）和 `FULL`（C，生产行为）。这些开关只在 `activity.perf-lab.enabled=true` 时存在。",
      },
      solutionMermaid: `flowchart TB
  M[200 concurrent L1 misses] --> SF{LocalSingleFlight}
  SF -->|1 leader| L2[read L2]
  SF -->|199 followers| W[wait for leader future, max 5 s]
  L2 -->|miss| LK{SET NX PX lock}
  LK -->|holder| DB[(1 PostgreSQL load)]
  LK -->|other replica| P[poll L2 15-60 ms jitter, max 2 s]
  DB --> POP[fenced populate]
  POP --> W
  P --> POP`,
      sourceRefs: [
        {
          ref: "m08.resolve-layers",
          note: { en: "The `UNCOALESCED` branch skips `flights.execute` — that is the lab's herd baseline. Every other mode goes through the local single-flight.", zh: "`UNCOALESCED` 分支跳过 `flights.execute`——这就是实验的踩踏基线。其他模式都经过本地 single-flight。" },
          highlight: [118, 119, 120, 122, 123],
        },
        {
          ref: "m08.rebuild",
          note: { en: "`FULL` adds the distributed lock; `LOCAL_SINGLE_FLIGHT` (and `UNCOALESCED`) call `loadAndPopulate` directly after the L2 miss.", zh: "`FULL` 增加分布式锁；`LOCAL_SINGLE_FLIGHT`（以及 `UNCOALESCED`）在 L2 未命中后直接调用 `loadAndPopulate`。" },
          highlight: [166, 167, 168, 169],
        },
      ],
      testWalkthroughIds: ["EventDetailCacheIntegrationTests#theBaselineStrategiesHitPostgresMoreOftenThanTheCoalescedOne", "wt.m09.sf-200-callers", "EventDetailCacheIntegrationTests#twoHundredSimultaneousReadersStillCauseOneOriginLoad"],
      tradeoffs: [
        { option: { en: "Accept the herd", zh: "接受踩踏" }, pros: { en: "No coordination code.", zh: "没有协调代码。" }, cons: { en: "B1: 14–65 loads per 200-reader burst in the recorded runs.", zh: "B1：录制运行中每次 200 读者突发产生 14–65 次回源。" } },
        { option: { en: "Local single-flight only", zh: "只用本地 single-flight" }, pros: { en: "No Redis dependency; 1 load per JVM.", zh: "不依赖 Redis；每 JVM 一次回源。" }, cons: { en: "N replicas → N loads (2 replicas → 2 loads, C04 two-replica runs).", zh: "N 个副本 → N 次回源（2 副本 → 2 次，C04 双副本运行）。" } },
        { option: { en: "Local + distributed (chosen)", zh: "本地 + 分布式（本项目方案）" }, pros: { en: "1 load per cluster in the recorded runs.", zh: "录制运行中整个集群只回源一次。" }, cons: { en: "Lock leases, polling, fallbacks — Module 09's remaining lessons.", zh: "锁租约、轮询、兜底——本模块其余课程的内容。" } },
      ],
      failureScenarios: [
        { stage: { en: "Leader is slow", zh: "leader 很慢" }, whatHappens: { en: "Followers wait up to `origin.local-follower-wait` (5 s), then each falls back to one origin load through the bulkhead.", zh: "follower 最多等待 `origin.local-follower-wait`（5 秒），然后各自经隔板回源一次。" }, recovery: { en: "The bulkhead (8 permits) caps the resulting database work.", zh: "隔板（8 个许可）限制由此产生的数据库工作量。" } },
        { stage: { en: "Leader throws", zh: "leader 抛异常" }, whatHappens: { en: "Every follower receives the same exception; the in-flight entry is removed.", zh: "每个 follower 收到相同的异常；在途条目被移除。" }, recovery: { en: "The next caller becomes a fresh leader (`aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall`).", zh: "下一个调用者成为新的 leader（`aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall`）。" } },
      ],
      recall: [
        { prompt: { en: "Why does cache-aside alone not prevent a stampede?", zh: "为什么单靠 Cache-aside 防不住踩踏？" }, answer: { en: "Checking the cache and filling it are separate steps; all concurrent callers observe the miss before any of them fills the cache.", zh: "查缓存和填缓存是分开的两步；所有并发调用者在任何一个填充之前都已观察到未命中。" } },
        { prompt: { en: "Name the four lab strategies.", zh: "说出四种实验策略。" }, answer: { en: "UNCACHED (A), UNCOALESCED (B1), LOCAL_SINGLE_FLIGHT (B2), FULL (C).", zh: "UNCACHED（A）、UNCOALESCED（B1）、LOCAL_SINGLE_FLIGHT（B2）、FULL（C）。" } },
      ],
      quizIds: ["q.m09.stampede-why", "q.m09.b1-predict", "q.m09.stampede-interview"],
      interviewIds: ["q.m09.stampede-interview"],
      spoken: {
        s30: "A stampede is when a hot key is missing and every concurrent reader loads the database. We collapse that to one load: single-flight inside each JVM, then a Redis lock across replicas, with bounded waits and a database bulkhead.",
        s60: "Cache-aside has a gap between seeing a miss and filling the cache, so concurrent readers all miss. Our lab shows it: with caching but no coalescing, two hundred readers still caused twenty-three database loads in the final run. The fix is two-level single-flight. In each JVM the first caller leads and the rest wait on its future. Across JVMs the leader takes a SET NX PX lock, double-checks Redis and loads once; other replicas poll Redis with jitter. Everything's bounded — five seconds locally, two for the lock — and fallbacks go through an eight-permit bulkhead.",
        s120: "I'd describe it with the lab's four configurations. Uncached: two hundred readers, two hundred metadata loads. Caches without coalescing: still twenty-three in the final run, between fourteen and sixty-five across runs, because they all miss before the first fill. Local single-flight: one per JVM, so two with two replicas. Full — local plus the Redis lock: one, at fifty, a hundred, two hundred and five hundred readers, and across two replicas. The local part is a ConcurrentHashMap of CompletableFutures with putIfAbsent; the distributed part is SET NX PX with a random token and compare-and-delete. Followers wait boundedly and then fall back through a semaphore bulkhead. The robust result is the load count; latency differences between runs were noisy and I don't claim them.",
      },
      summary: {
        keyPoints: [
          { en: "Stampede = many concurrent misses of one key → many identical origin loads.", zh: "踩踏 = 同一 Key 的大量并发未命中 → 大量相同回源。" },
          { en: "B1 (caches, no coalescing) still loaded PostgreSQL 14–65 times per 200-reader burst.", zh: "B1（有缓存、无合并）每次 200 读者突发仍回源 14–65 次。" },
          { en: "Fix: local single-flight + distributed lock + double-check + bounded waits + bulkhead.", zh: "解决：本地 single-flight + 分布式锁 + 双重检查 + 有界等待 + 隔板。" },
        ],
        misconceptions: [
          { en: "“Having a cache means no herd.” — The herd happens exactly when the cache is empty.", zh: "“有缓存就不会踩踏。”——踩踏恰恰发生在缓存为空时。" },
          { en: "“TTL jitter fixes stampedes.” — Jitter spreads many keys; one hot key needs coalescing.", zh: "“TTL 抖动能解决踩踏。”——抖动分散多个 Key；单个热点 Key 需要合并。" },
        ],
      },
      glossary: ["g.cache-stampede", "g.single-flight"],
      playgrounds: ["d-cache-stampede"],
      experiments: ["C04"],
    },

    // ------------------------------------------------------------------ m09-local-single-flight
    {
      id: "m09-local-single-flight",
      moduleId: "m09",
      order: 20,
      title: { en: "Local single-flight: one leader per key with ConcurrentHashMap and CompletableFuture", zh: "本地 single-flight：用 ConcurrentHashMap 与 CompletableFuture 实现每 Key 一个 leader" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m09-cache-stampede", "m02-executors-futures", "m02-locks-atomics"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Inside one activity-service JVM, 200 request threads miss L1 for the same event at the same time. Exactly one of them should rebuild; the other 199 should get its result. Different events must not wait for each other. A failed rebuild must not poison later calls. A follower must not wait forever, and a follower giving up must not cancel the work the others are waiting for.",
        zh: "在一个 activity-service JVM 内，200 个请求线程同时在 L1 中未命中同一个活动。应该恰好一个线程重建，其余 199 个拿到它的结果。不同活动之间不能互相等待。失败的重建不能污染后续调用。follower 不能无限等待，而某个 follower 放弃时也不能取消其他人正在等待的工作。",
      },
      prerequisiteKnowledge: {
        en: "`ConcurrentHashMap.putIfAbsent` is atomic per key; `CompletableFuture.complete/completeExceptionally/get(timeout)`; `try/finally`; the difference between checked and unchecked exceptions.",
        zh: "`ConcurrentHashMap.putIfAbsent` 对每个 Key 是原子的；`CompletableFuture.complete/completeExceptionally/get(timeout)`；`try/finally`；受检与非受检异常的区别。",
      },
      naive: {
        explanation: {
          en: "Two common wrong versions: (1) `get` then `put` on a map — two threads both see `null` and both lead; (2) a single `synchronized` method — correct, but every key waits for every other key (a global lock).",
          zh: "两种常见错误写法：(1) 对 Map 先 `get` 再 `put`——两个线程都看到 `null`，都成为 leader；(2) 一个 `synchronized` 方法——正确，但每个 Key 都要等其他 Key（全局锁）。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Two broken coalescers (not project code)", zh: "两个错误的合并器（非项目代码）" },
          code: `// (1) check-then-act: two leaders
CompletableFuture<V> f = inflight.get(key);
if (f == null) { f = new CompletableFuture<>(); inflight.put(key, f); lead(f); }  // race between get and put

// (2) global lock: correct but serialises ALL keys
synchronized V load(K key) { ... }`,
        },
      },
      failure: {
        explanation: {
          en: "Version (1) leaks extra leaders under exactly the concurrency it is meant for. Version (2) makes an unrelated slow event block every other event's rebuild. Other subtle bugs: removing the in-flight entry only on success (a failure poisons the key forever); calling `future.cancel()` when one follower times out (every other follower fails); unconditional `remove(key)` (may delete a *newer* flight started after this one finished).",
          zh: "写法 (1) 恰好在它要应对的并发下产生多余的 leader。写法 (2) 让一个无关的慢活动阻塞所有其他活动的重建。其他隐蔽 bug：只在成功时移除在途条目（失败会永久污染该 Key）；某个 follower 超时就调用 `future.cancel()`（其他 follower 全部失败）；无条件 `remove(key)`（可能删掉在本次结束后才开始的*更新*的 flight）。",
        },
      },
      solution: {
        en: "`LocalSingleFlight<K, V>` — 100 lines, the exact mechanism:\n\n1. **Claim atomically.** Each caller creates its own `CompletableFuture mine` and calls `inflight.putIfAbsent(key, mine)`. `ConcurrentHashMap` guarantees that for one key exactly one `putIfAbsent` sees `null`: that caller is the **LEADER**. Everyone else gets the existing future back and is a **FOLLOWER**. No global lock: different keys live in different bins.\n2. **The leader runs the loader on its own thread** (no executor hop): `V value = loader.get(); mine.complete(value);` On any `Throwable` it calls `mine.completeExceptionally(t)` and rethrows the same throwable to its own caller.\n3. **`finally { inflight.remove(key, mine); }`** — the **two-argument** remove deletes the entry only if it is still *this* leader's future. It runs after success *and* failure, so a failed rebuild never poisons the key and the map only holds running rebuilds.\n4. **Followers block on `leader.get(wait, NANOSECONDS)`**:\n   - success → `Flight(value, FOLLOWER)`;\n   - `ExecutionException` → unwrap: rethrow the cause if it is a `RuntimeException` or `Error`, otherwise wrap in `IllegalStateException` — so every follower sees **the same exception** as the leader;\n   - `TimeoutException` → `RebuildWaitTimeoutException` — **only this follower** gives up; the shared future is **never cancelled**;\n   - `InterruptedException` → restore the interrupt flag, then `RebuildWaitTimeoutException`.\n5. Metrics: leaders/followers/failures per `scope` (`local` for detail, `local_list` for the list cache), an `inflight` gauge that must return to 0, rebuild and wait durations.\n\nIn `EventDetailCache`, a follower timeout (5 s) is caught and that follower reads the origin once **through the bulkhead** (`fallback.origin{reason=local_wait_timeout}`).\n\nA subtle consequence worth knowing: a caller that checked L1 just before the leader filled it, and calls `execute` just after the leader's `finally`, becomes a **new leader**. It then finds the entry in **L2** (the first leader populated it), so it causes no second database load — the L2 read is effectively the double-check.",
        zh: "`LocalSingleFlight<K, V>`——100 行，精确机制如下：\n\n1. **原子认领。** 每个调用者创建自己的 `CompletableFuture mine`，调用 `inflight.putIfAbsent(key, mine)`。`ConcurrentHashMap` 保证同一个 Key 只有一个 `putIfAbsent` 看到 `null`：该调用者就是 **LEADER**。其他人拿回已存在的 future，成为 **FOLLOWER**。没有全局锁：不同 Key 位于不同的桶（bin）。\n2. **leader 在自己的线程上执行 loader**（不切换线程池）：`V value = loader.get(); mine.complete(value);` 遇到任何 `Throwable` 时调用 `mine.completeExceptionally(t)`，并把同一个异常重新抛给自己的调用方。\n3. **`finally { inflight.remove(key, mine); }`**——**两参数** remove 只在条目仍是*本 leader 的* future 时才删除。成功*和*失败都会执行，所以失败的重建绝不会污染 Key，Map 里只保留正在运行的重建。\n4. **follower 阻塞在 `leader.get(wait, NANOSECONDS)`**：\n   - 成功 → `Flight(value, FOLLOWER)`；\n   - `ExecutionException` → 解包：若原因是 `RuntimeException` 或 `Error` 则原样抛出，否则包装为 `IllegalStateException`——每个 follower 看到与 leader **相同的异常**；\n   - `TimeoutException` → `RebuildWaitTimeoutException`——**只有该 follower** 放弃；共享 future **永不取消**；\n   - `InterruptedException` → 恢复中断标志，然后抛 `RebuildWaitTimeoutException`。\n5. 指标：按 `scope`（详情为 `local`，列表缓存为 `local_list`）统计 leader/follower/失败次数，`inflight` gauge 必须回到 0，以及重建和等待时长。\n\n在 `EventDetailCache` 中，follower 超时（5 秒）会被捕获，该 follower **经隔板**自己回源一次（`fallback.origin{reason=local_wait_timeout}`）。\n\n一个值得知道的细微后果：某个调用者在 leader 填充 L1 前一刻检查了 L1，又在 leader 的 `finally` 之后调用 `execute`，它会成为**新的 leader**。然后它会在 **L2** 中找到条目（第一个 leader 已写入），所以不会产生第二次数据库回源——L2 读取实际上起到了双重检查的作用。",
      },
      solutionMermaid: `sequenceDiagram
  participant A as Thread A
  participant M as inflight map
  participant B as Thread B
  A->>M: putIfAbsent(k, fA) returns null
  Note over A: LEADER runs loader on its own thread
  B->>M: putIfAbsent(k, fB) returns fA
  Note over B: FOLLOWER: fA.get(5 s)
  A->>A: fA.complete(value)
  B-->>B: value (role FOLLOWER)
  A->>M: finally remove(k, fA)`,
      sourceRefs: [
        {
          ref: "m09.single-flight",
          note: { en: "Line 46 is the whole coordination: `putIfAbsent`. Lines 63–64 and 68 complete the shared future; line 69 rethrows to the leader's caller; line 71 is the two-argument remove in `finally`. Lines 81–95: the follower's four outcomes. Nothing ever calls `cancel`.", zh: "第 46 行就是全部协调：`putIfAbsent`。第 63–64 行和第 68 行完成共享 future；第 69 行把异常重新抛给 leader 的调用方；第 71 行是 `finally` 中的两参数 remove。第 81–95 行：follower 的四种结果。代码从不调用 `cancel`。" },
          highlight: [30, 45, 46, 47, 48, 50, 63, 64, 68, 69, 71, 81, 83, 86, 87, 92, 94, 95],
          io: {
            input: { en: "key, `followerWait` (Duration), `loader` (Supplier).", zh: "key、`followerWait`（Duration）、`loader`（Supplier）。" },
            output: { en: "`Flight(value, role)` — LEADER or FOLLOWER.", zh: "`Flight(value, role)`——LEADER 或 FOLLOWER。" },
            sideEffects: { en: "In-flight map entry for the duration of one rebuild; metrics.", zh: "一次重建期间存在的在途 Map 条目；指标。" },
            failure: { en: "Leader: rethrows the loader's throwable. Follower: same exception unwrapped, or `RebuildWaitTimeoutException` on timeout/interrupt.", zh: "leader：重新抛出 loader 的异常。follower：解包后的同一异常；超时/中断时为 `RebuildWaitTimeoutException`。" },
          },
        },
        {
          ref: "m08.resolve-layers",
          note: { en: "The caller side: `flights.execute(id, localFollowerWait, () -> rebuild(id, mode))`; a FOLLOWER result is relabelled `coalesced`; a `RebuildWaitTimeoutException` becomes one origin load through the bulkhead.", zh: "调用方：`flights.execute(id, localFollowerWait, () -> rebuild(id, mode))`；FOLLOWER 结果被标记为 `coalesced`；`RebuildWaitTimeoutException` 变成一次经隔板的回源。" },
          highlight: [122, 123, 124, 125, 126, 129, 132, 133],
        },
        {
          ref: "m09.wait-timeout-exception",
          note: { en: "Its Javadoc is the rule: the leader's work is NOT cancelled.", zh: "它的 Javadoc 就是规则：leader 的工作**不会**被取消。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Why `throw t` compiles with `catch (Throwable t)`: precise rethrow", zh: "为什么 `catch (Throwable t)` 中 `throw t` 能编译：精确重抛" },
          code: `// Since Java 7 the compiler knows the try block can only throw what loader.get() throws:
// Supplier.get() declares no checked exceptions, so 't' can only be a RuntimeException or Error.
try {
    V value = loader.get();
    ...
} catch (Throwable t) {
    mine.completeExceptionally(t);   // followers see it
    throw t;                         // leader's caller sees it — no wrapping needed
}`,
        },
      ],
      testWalkthroughIds: ["wt.m09.sf-200-callers", "wt.m09.sf-follower-timeout", "LocalSingleFlightTests#aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall", "LocalSingleFlightTests#unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock", "EventDetailCacheIntegrationTests#anOriginFailureReachesEveryCallerAndLeavesNothingInFlight"],
      tradeoffs: [
        { option: { en: "Caffeine `cache.get(key, loader)`", zh: "Caffeine `cache.get(key, loader)`" }, pros: { en: "Built in; coalesces per key (used by SeatCountCache).", zh: "内置；按 Key 合并（SeatCountCache 使用它）。" }, cons: { en: "The loader runs inside the map's compute; no per-follower timeout; the result is stored before the fence can reject it.", zh: "loader 在 Map 的 compute 内运行；没有每个 follower 的超时；结果会在栅栏拒绝之前就被存储。" } },
        { option: { en: "ConcurrentHashMap + CompletableFuture (chosen)", zh: "ConcurrentHashMap + CompletableFuture（本项目方案）" }, pros: { en: "Per-key, bounded follower waits, explicit roles for metrics, caller decides what to cache.", zh: "按 Key、follower 有界等待、显式角色便于指标、由调用方决定缓存什么。" }, cons: { en: "Hand-written; must get `finally` and two-argument remove right.", zh: "手写；必须正确处理 `finally` 和两参数 remove。" } },
        { option: { en: "Global `synchronized`", zh: "全局 `synchronized`" }, pros: { en: "Trivially correct.", zh: "显然正确。" }, cons: { en: "Unrelated keys serialise; one slow event blocks all.", zh: "无关 Key 被串行化；一个慢活动阻塞全部。" } },
      ],
      failureScenarios: [
        { stage: { en: "Leader's loader throws", zh: "leader 的 loader 抛异常" }, whatHappens: { en: "`completeExceptionally(t)`; all followers get the same root cause; `finally` removes the entry; `rebuild.failures` +1.", zh: "`completeExceptionally(t)`；所有 follower 得到相同的根因；`finally` 移除条目；`rebuild.failures` +1。" }, recovery: { en: "Next call is a fresh LEADER.", zh: "下一次调用是新的 LEADER。" } },
        { stage: { en: "A follower times out", zh: "某个 follower 超时" }, whatHappens: { en: "`RebuildWaitTimeoutException` for that follower only.", zh: "只有该 follower 得到 `RebuildWaitTimeoutException`。" }, recovery: { en: "It reads the origin once via the bulkhead; the leader and other followers continue.", zh: "它经隔板回源一次；leader 和其他 follower 继续。" } },
        { stage: { en: "Request thread interrupted while following", zh: "follower 等待时请求线程被中断" }, whatHappens: { en: "Interrupt flag restored, `RebuildWaitTimeoutException` thrown.", zh: "恢复中断标志，抛出 `RebuildWaitTimeoutException`。" }, recovery: { en: "Interruption is not swallowed; shutdown logic can still see it.", zh: "中断没有被吞掉；关闭逻辑仍能看到它。" } },
      ],
      recall: [
        { prompt: { en: "Which single call decides who is the leader, and why is it safe?", zh: "哪一个调用决定谁是 leader？为什么安全？" }, answer: { en: "`inflight.putIfAbsent(key, mine)`. ConcurrentHashMap makes it atomic per key: exactly one caller sees null.", zh: "`inflight.putIfAbsent(key, mine)`。ConcurrentHashMap 让它对每个 Key 原子化：只有一个调用者看到 null。" } },
        { prompt: { en: "Why `remove(key, mine)` instead of `remove(key)`?", zh: "为什么用 `remove(key, mine)` 而不是 `remove(key)`？" }, answer: { en: "It removes only this leader's future; an unconditional remove could delete a newer flight for the same key.", zh: "它只移除本 leader 的 future；无条件 remove 可能删掉同一 Key 的更新的 flight。" } },
        { prompt: { en: "What happens to the shared work when a follower times out?", zh: "follower 超时时，共享工作会怎样？" }, answer: { en: "Nothing: the future is never cancelled; only that follower gives up and falls back through the bulkhead.", zh: "什么都不会：future 永不取消；只有该 follower 放弃，并经隔板兜底。" } },
      ],
      quizIds: ["q.m09.putifabsent-findbug", "q.m09.remove-two-arg", "q.m09.follower-timeout-tf", "q.m09.sf-interview"],
      exerciseId: "ex.local-single-flight",
      interviewIds: ["q.m09.sf-interview"],
      spoken: {
        s30: "Local single-flight is a ConcurrentHashMap from key to CompletableFuture. putIfAbsent decides the leader atomically; the leader runs the loader and completes the future; followers wait on it with a timeout; and a finally block removes the entry with the two-argument remove.",
        s60: "Each caller creates a future and does putIfAbsent. Exactly one sees null — that's the leader, and it runs the loader on its own thread, then completes the future, or completes it exceptionally and rethrows. Everyone else waits on the leader's future with a timeout. In a finally, the leader calls remove with both key and its own future, so a failure doesn't poison the key and it can't delete a newer flight. A follower that times out gives up alone — we never cancel the shared future — and reads the database once through the bulkhead. There's no global lock, so unrelated keys rebuild in parallel.",
        s120: "The mechanism is small but every line matters. putIfAbsent on a ConcurrentHashMap of CompletableFutures is the atomic claim — no synchronized, no global lock, so different keys don't wait for each other; there's a test with a CyclicBarrier of five that would time out if they were serialised. The leader runs the supplier on its own thread; on success it completes the future, on any throwable it completes exceptionally and rethrows — that compiles because of Java's precise rethrow, since Supplier can't throw checked exceptions. The finally uses remove(key, mine), which matters if a new flight started. Followers call get with a timeout: execution exceptions are unwrapped so they see the leader's exact exception, timeouts become RebuildWaitTimeoutException, and interrupts restore the flag. The test I like: hold the leader at a latch, wait until the follower metric reads one hundred ninety-nine, release, and assert one load, one leader, one ninety-nine followers and an empty map.",
      },
      summary: {
        keyPoints: [
          { en: "`putIfAbsent(key, myFuture)` = atomic leader election per key; no global lock.", zh: "`putIfAbsent(key, myFuture)` = 按 Key 的原子 leader 选举；无全局锁。" },
          { en: "Leader runs the loader on its own thread and completes / completes exceptionally.", zh: "leader 在自己的线程上执行 loader，并 complete / completeExceptionally。" },
          { en: "`finally remove(key, mine)` — after success and failure, only its own entry.", zh: "`finally remove(key, mine)`——成功和失败后都执行，只删自己的条目。" },
          { en: "Followers: bounded `get`, same exception as leader, timeout never cancels shared work.", zh: "follower：有界 `get`、与 leader 相同的异常、超时绝不取消共享工作。" },
        ],
        misconceptions: [
          { en: "“A follower timeout should cancel the future.” — That would fail all other followers.", zh: "“follower 超时应该取消 future。”——这会让其他所有 follower 失败。" },
          { en: "“Single-flight guarantees exactly one load forever.” — Only while a flight is in progress; a late caller can lead again (then hits L2).", zh: "“single-flight 保证永远只回源一次。”——只在 flight 进行期间成立；迟到的调用者可能再次成为 leader（随后命中 L2）。" },
        ],
      },
      glossary: ["g.single-flight", "g.cache-stampede"],
      playgrounds: ["d-cache-stampede"],
      experiments: ["C04"],
    },

    // ------------------------------------------------------------------ m09-distributed-lock-lease
    {
      id: "m09-distributed-lock-lease",
      moduleId: "m09",
      order: 30,
      title: { en: "The distributed rebuild lock is a lease: SET NX PX, ownership tokens and compare-and-delete", zh: "分布式重建锁是租约：SET NX PX、所有权令牌与比较后删除" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m09-local-single-flight", "m05-lua-scripting-semantics"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Two replicas each have a local leader for the same cold event. Only one should load PostgreSQL. A Redis lock solves it — but the lock holder can **pause** (a long GC, a stalled container, a network hiccup) while its lock silently **expires**. A second replica then takes the lock and rebuilds. When the first one wakes up, it must not delete the second one's lock, and it must not overwrite what the second one wrote.",
        zh: "两个副本对同一个冷活动各有一个本地 leader。只应有一个去加载 PostgreSQL。Redis 锁能解决——但持锁者可能**暂停**（长时间 GC、容器卡住、网络抖动），而它的锁会悄悄**过期**。于是第二个副本拿到锁并重建。第一个醒来时，既不能删除第二个的锁，也不能覆盖第二个写入的数据。",
      },
      prerequisiteKnowledge: {
        en: "`SET key value NX PX ms` sets only if absent, with an expiry in milliseconds, atomically. Lua scripts run atomically (Module 05).",
        zh: "`SET key value NX PX ms` 仅在 Key 不存在时设置，并带毫秒级过期，整体原子。Lua 脚本原子执行（模块 05）。",
      },
      naive: {
        explanation: {
          en: "`SETNX lock 1`, then `EXPIRE lock 5`, then work, then `DEL lock`. Three bugs: SETNX + EXPIRE are two commands (a crash between them leaves a lock that never expires); the value carries no owner; `DEL` deletes whoever holds the lock now.",
          zh: "`SETNX lock 1`，然后 `EXPIRE lock 5`，然后干活，然后 `DEL lock`。三个 bug：SETNX + EXPIRE 是两条命令（两者之间崩溃会留下永不过期的锁）；值不携带所有者；`DEL` 会删掉当前的任何持有者。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Broken lock (not project code)", zh: "错误的锁（非项目代码）" },
          code: `if (redis.opsForValue().setIfAbsent("lock", "1")) {     // no expiry yet
    redis.expire("lock", Duration.ofSeconds(5));          // crash here = lock forever
    try { rebuild(); }
    finally { redis.delete("lock"); }                      // may delete SOMEONE ELSE's lock
}`,
        },
      },
      failure: {
        explanation: {
          en: "Timeline with the naive `DEL`: A takes the lock (lease 5 s) → A pauses 6 s → the lease expires → B takes the lock → A wakes and runs `DEL lock` → **B's lock is gone** → C takes the lock while B still works. Now two rebuilders run, and the “lock” protects nothing.",
          zh: "使用朴素 `DEL` 的时间线：A 拿锁（租约 5 秒）→ A 暂停 6 秒 → 租约过期 → B 拿锁 → A 醒来执行 `DEL lock` → **B 的锁没了** → C 在 B 仍在工作时拿到锁。此时两个重建者同时运行，“锁”什么都没保护。",
        },
        playgroundId: "e-lock-expiration",
        mermaid: `sequenceDiagram
  participant A as Holder A
  participant R as Redis
  participant B as Replica B
  A->>R: SET lock tA NX PX 5000 (OK)
  Note over A: GC pause 6 s
  Note over R: lease expires
  B->>R: SET lock tB NX PX 5000 (OK)
  A->>R: DEL lock (naive) deletes tB!
  Note over R: lock free while B still rebuilds`,
      },
      solution: {
        en: "**Acquire** — `RedisReadCache.tryLock`: `setIfAbsent(lockKey, randomUUID, lease)` = one atomic `SET … NX PX`. Lease **5 s** (`lock.lease`). The value is a random **ownership token**; empty result = someone else holds it.\n\n**Double-check** — the new holder reads L2 again before loading (another holder may have just finished).\n\n**Release** — `rc-unlock.lua`: `if GET(lock) == token then DEL(lock) end`. Atomic **compare-and-delete**; it never deletes a lock it does not own and returns 0 in that case (metric `lock.ownership.rejected{where=release}`). There is **no unconditional `DEL`** anywhere.\n\n**Write with an ownership check** — `rc-populate.lua` receives the token and, when `ARGV[5] == '1'`, refuses with `LOCK_NOT_OWNED` unless `GET(lock) == token` — checked **in the same atomic script as the write**, so there is no gap between “I still own it” and “I write”.\n\n**Why a lock is a lease, not permanent ownership.** The lock is a key with a timer. Redis cannot know whether the holder is alive; when the timer fires, the lock is free, whatever the holder believes. A process can pause for longer than any lease (GC, container freeze, network partition), so **holding the token does not prove you still own the lock** — only a check *at write time* can. The project has **no lease renewal / watchdog** (no Redisson).\n\n**What the lock is for here — efficiency, not correctness.** It removes duplicate origin loads in the common case. When the lease expires mid-rebuild, a **second load happens** (C10: exactly 2), and correctness still holds because (1) the old owner's population is refused (`LOCK_NOT_OWNED`) and its release deletes nothing, and (2) even a write that passes the lock check must pass the **version fence** (Module 10). The design doc: *“Correctness comes from writing safely, not from reading only once.”*\n\n**Defaults interplay** (derived from config, not a recorded experiment): followers wait 2 s (`lock.follower-wait`) but the lease is 5 s. If a holder dies, local followers on other replicas usually time out first and fall back to one bulkhead-limited load each; a successor takes over the lock only once the lease has expired.",
        zh: "**获取**——`RedisReadCache.tryLock`：`setIfAbsent(lockKey, randomUUID, lease)` = 一条原子的 `SET … NX PX`。租约 **5 秒**（`lock.lease`）。值是随机的**所有权令牌**；结果为空 = 别人持有。\n\n**双重检查**——新持有者在加载前再读一次 L2（可能另一个持有者刚完成）。\n\n**释放**——`rc-unlock.lua`：`if GET(lock) == token then DEL(lock) end`。原子的**比较后删除（compare-and-delete）**；绝不删除不属于自己的锁，此时返回 0（指标 `lock.ownership.rejected{where=release}`）。代码中**没有任何无条件 `DEL`**。\n\n**带所有权检查的写入**——`rc-populate.lua` 接收令牌，当 `ARGV[5] == '1'` 时，除非 `GET(lock) == token`，否则以 `LOCK_NOT_OWNED` 拒绝——检查与写入**在同一个原子脚本中**，“我仍持有”和“我写入”之间没有间隙。\n\n**为什么锁是租约而不是永久所有权。** 锁只是一个带计时器的 Key。Redis 无法知道持有者是否还活着；计时器一到，锁就空闲了，不管持有者怎么认为。进程可能暂停得比任何租约都久（GC、容器冻结、网络分区），所以**手里有令牌并不能证明你仍持有锁**——只有*写入时*的检查才能证明。本项目**没有租约续期 / 看门狗**（没有 Redisson）。\n\n**这里的锁是为了效率，不是正确性。** 它在常见情况下消除重复回源。当租约在重建中途过期时，会**发生第二次回源**（C10：恰好 2 次），而正确性仍然成立，因为 (1) 旧持有者的写入被拒绝（`LOCK_NOT_OWNED`）且它的释放什么都不删；(2) 即使通过了锁检查，写入还必须通过**版本栅栏**（模块 10）。设计文档原话：*“正确性来自安全地写，而不是只读一次。”*\n\n**默认值之间的相互作用**（由配置推导，并非录制实验）：follower 等待 2 秒（`lock.follower-wait`），而租约是 5 秒。若持有者死亡，其他副本上的本地 follower 通常会先超时，各自经隔板回源一次；只有租约过期后，后继者才会接管锁。",
      },
      solutionMermaid: `sequenceDiagram
  participant A as Holder A (stalls)
  participant R as Redis
  participant B as Replica B
  A->>R: SET lock tA NX PX 5000
  Note over A: paused past the lease
  B->>R: SET lock tB NX PX 5000 (OK after expiry)
  B->>R: HGET data (double check, miss)
  B->>R: rc-populate(token tB) STORED
  A->>R: rc-populate(token tA) LOCK_NOT_OWNED
  A->>R: rc-unlock(tA) returns 0
  B->>R: rc-unlock(tB) returns 1`,
      sourceRefs: [
        {
          ref: "m09.lock-acquire-release",
          note: { en: "`tryLock`: a fresh `UUID.randomUUID()` per attempt and `setIfAbsent(key, token, lease)` — one atomic SET NX PX. `unlock`: the Lua compare-and-delete returns 1 only when it deleted the caller's own lock.", zh: "`tryLock`：每次尝试生成新的 `UUID.randomUUID()`，`setIfAbsent(key, token, lease)`——一条原子 SET NX PX。`unlock`：Lua 比较后删除只有在删除了调用方自己的锁时才返回 1。" },
          highlight: [194, 195, 196, 197, 198, 202, 203, 204],
          io: {
            input: { en: "Event id (and the token for unlock).", zh: "活动 id（释放时还需令牌）。" },
            output: { en: "`Optional<String>` token, or `boolean` released.", zh: "`Optional<String>` 令牌，或 `boolean` 是否释放。" },
            failure: { en: "Redis errors → `CacheRedisUnavailableException`; the caller falls back to an origin load without populating.", zh: "Redis 错误 → `CacheRedisUnavailableException`；调用方回源但不写缓存。" },
          },
        },
        {
          ref: "m09.unlock-lua",
          note: { en: "Six lines. GET and DEL inside one script: nothing can change the lock between the comparison and the delete.", zh: "六行。GET 和 DEL 在同一个脚本中：比较和删除之间没有任何东西能改变锁。" },
        },
        {
          ref: "m10.populate-lua",
          note: { en: "Lines 25–30: the ownership check happens first, in the same atomic script as `HSET`/`PEXPIRE`. A former owner gets `LOCK_NOT_OWNED` and writes nothing.", zh: "第 25–30 行：所有权检查最先执行，并与 `HSET`/`PEXPIRE` 在同一个原子脚本中。旧持有者得到 `LOCK_NOT_OWNED`，什么都不写。" },
          highlight: [25, 26, 27, 28, 29, 30],
        },
        {
          ref: "m09.rebuild-with-lock",
          note: { en: "The whole protocol: try the lock; if contended, poll L2 with `sleepJitter`, retrying `tryLock` each round, until `lock.follower-wait`; if acquired, double-check L2, `loadAndPopulate(id, true, ownership)`, and `release` in `finally`.", zh: "完整协议：尝试加锁；若被占用，用 `sleepJitter` 轮询 L2，每轮重试 `tryLock`，直到 `lock.follower-wait`；若获得锁，再次检查 L2，调用 `loadAndPopulate(id, true, ownership)`，并在 `finally` 中 `release`。" },
          highlight: [213, 219, 223, 225, 227, 232, 241, 245, 256, 257, 260, 268],
        },
        {
          ref: "m09.release",
          note: { en: "A failed compare-and-delete is not an error — it is counted (`ownership.rejected{where=release}`): the lease expired and someone else owns it. A Redis error during release is logged at debug: the lease will expire anyway.", zh: "比较后删除失败不是错误——它被计数（`ownership.rejected{where=release}`）：租约已过期、别人持有。释放时的 Redis 错误以 debug 级别记录：租约总会过期。" },
        },
        {
          ref: "m09.props-lock-origin",
          note: { en: "`Lock`: lease 5 s, follower wait 2 s, poll 15–60 ms. The record's Javadoc says it plainly: *A lease, not a guarantee: see the fence.*", zh: "`Lock`：租约 5 秒、follower 等待 2 秒、轮询 15–60 毫秒。record 的 Javadoc 直言：*租约，不是保证：见栅栏。*" },
        },
      ],
      testWalkthroughIds: ["wt.m09.expired-owner-cannot-release", "wt.m09.lease-expiry-successor", "RedisReadCacheIntegrationTests#aLockHasOneOwnerAndOnlyTheOwnerCanReleaseIt", "RedisReadCacheIntegrationTests#anOwnerThatLostItsLeaseCannotPopulateEvenWithAValidRevision", "EventDetailCacheIntegrationTests#twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad"],
      tradeoffs: [
        { option: { en: "Redisson RLock with watchdog renewal", zh: "带看门狗续期的 Redisson RLock" }, pros: { en: "Lease renewal while alive; reentrancy; mature library.", zh: "存活时续租；可重入；成熟的库。" }, cons: { en: "A new dependency; renewal still cannot stop a paused process from acting after expiry — you still need a write-time check.", zh: "新增依赖；续租仍阻止不了暂停的进程在过期后继续操作——仍需要写入时检查。" } },
        { option: { en: "SET NX PX + token + Lua compare-and-delete (chosen)", zh: "SET NX PX + 令牌 + Lua 比较后删除（本项目方案）" }, pros: { en: "A few dozen lines; ownership checked atomically at write and release.", zh: "几十行代码；写入和释放时原子地检查所有权。" }, cons: { en: "No renewal: a rebuild longer than 5 s loses the lease (a bounded duplicate load).", zh: "没有续租：超过 5 秒的重建会失去租约（产生有界的重复回源）。" } },
        { option: { en: "Redlock across several Redis nodes", zh: "跨多个 Redis 节点的 Redlock" }, pros: { en: "Survives one Redis node failing.", zh: "能容忍单个 Redis 节点故障。" }, cons: { en: "Not used; still timing-based; overkill for an efficiency lock.", zh: "未采用；仍基于时间；对效率型锁来说过度设计。" } },
      ],
      failureScenarios: [
        { stage: { en: "Holder stalls past its lease (C10)", zh: "持有者停顿超过租约（C10）" }, whatHappens: { en: "Latest run `20261130-223043-c10-aa3c` PASS: lock free after 6.5 s; replica 2 rebuilt (1 load); replica 1's populate refused (`not_owner` 1) and its release deleted nothing (`ownership.rejected release` 1); total loads 2.", zh: "最新运行 `20261130-223043-c10-aa3c` PASS：6.5 秒后锁已空闲；副本 2 重建（1 次回源）；副本 1 的写入被拒（`not_owner` 1），其释放未删除任何东西（`ownership.rejected release` 1）；总回源 2 次。" }, recovery: { en: "No invalid state: L1 and L2 at revision 1, lock released.", zh: "无非法状态：L1、L2 均为修订号 1，锁已释放。" } },
        { stage: { en: "Holder process crashes", zh: "持有者进程崩溃" }, whatHappens: { en: "Its `finally` never runs; the lock lives until the lease (5 s) expires.", zh: "它的 `finally` 不会执行；锁一直存在到租约（5 秒）过期。" }, recovery: { en: "Followers time out (2 s) and fall back through the bulkhead; after expiry the next caller acquires normally.", zh: "follower 超时（2 秒）并经隔板兜底；过期后下一个调用者正常获取。" } },
        { stage: { en: "Redis unavailable while trying to lock", zh: "加锁时 Redis 不可用" }, whatHappens: { en: "`CacheRedisUnavailableException` → `loadAndPopulate(id, false, null)`: load without populating.", zh: "`CacheRedisUnavailableException` → `loadAndPopulate(id, false, null)`：只加载不写缓存。" }, recovery: { en: "Local single-flight still limits it to one load per JVM.", zh: "本地 single-flight 仍限制为每 JVM 一次回源。" } },
      ],
      recall: [
        { prompt: { en: "What happens when a distributed lock lease expires while the holder is still working?", zh: "持有者仍在工作时分布式锁租约过期，会发生什么？" }, answer: { en: "The lock becomes free; another caller can acquire it and do the same work (a duplicate load). The old holder still believes it owns the lock, so every later action must check ownership atomically: its populate gets LOCK_NOT_OWNED and its release deletes nothing.", zh: "锁变为空闲；另一个调用者可以获取并做同样的工作（重复回源）。旧持有者仍以为自己持有锁，所以之后的每个动作都必须原子地检查所有权：它的写入得到 LOCK_NOT_OWNED，释放什么都不删。" } },
        { prompt: { en: "Why is the token random per acquisition?", zh: "为什么每次获取的令牌都是随机的？" }, answer: { en: "So each lease has a unique owner identity; a holder can only prove it is *this* lease's owner, never confuse itself with a successor.", zh: "让每个租约有唯一的所有者身份；持有者只能证明自己是*这一个*租约的所有者，不会与后继者混淆。" } },
        { prompt: { en: "Is the lock needed for correctness here?", zh: "这里的锁是正确性所必需的吗？" }, answer: { en: "No — it is an efficiency measure. Correctness comes from the atomic ownership check at write and, above all, the version fence.", zh: "不是——它是效率手段。正确性来自写入时的原子所有权检查，尤其是版本栅栏。" } },
      ],
      quizIds: ["q.m09.unlock-findbug", "q.m09.lease-race", "q.m09.lock-interview"],
      exerciseId: "ex.lock-ownership",
      interviewIds: ["q.m09.lock-interview"],
      spoken: {
        s30: "The rebuild lock is SET NX PX with a random token and a five-second lease, released by a Lua compare-and-delete. It's a lease, not ownership: if the holder pauses past five seconds, someone else can take it, so the old holder's write and release are both checked against the token atomically.",
        s60: "We take the lock with setIfAbsent and a random UUID, five-second lease. After acquiring we double-check Redis, load PostgreSQL once and populate through a Lua script that first checks the lock still holds our token. Release is compare-and-delete in Lua, never a plain DEL. Why? A lock is just a key with a timer — if the holder stalls in a GC pause, the lease expires and another replica takes over. When the old holder wakes up, its populate returns LOCK_NOT_OWNED and its unlock deletes nothing. We measured it in C10: two loads total, no invalid state. And the lock is only for efficiency; the version fence is what makes writes safe.",
        s120: "The way I think about it: a distributed lock is a lease. Redis can't tell whether the holder is alive, so when the timer fires the lock is free regardless of what the holder believes. That means holding the token doesn't prove ownership; only a check at the moment you act does. So we have three things. Acquire is one atomic SET NX PX with a random token per attempt. Every write that relies on the lock goes through rc-populate, which compares the lock value with our token inside the same script as the HSET. Release is rc-unlock, GET-compare-DEL in Lua. We don't renew leases — no Redisson — so a rebuild longer than five seconds loses the lock and causes a duplicate load. We accept that: the test asserts one plus one equals two loads, not more, and lab C10 reproduced it across two real replicas. The final safety net is the revision fence, because even a legitimate owner could be writing an old version.",
      },
      summary: {
        keyPoints: [
          { en: "Acquire: one atomic SET NX PX with a random per-acquisition token, lease 5 s.", zh: "获取：一条原子 SET NX PX，每次获取随机令牌，租约 5 秒。" },
          { en: "Release: Lua compare-and-delete; never an unconditional DEL.", zh: "释放：Lua 比较后删除；绝不无条件 DEL。" },
          { en: "Ownership is re-checked atomically at write time (LOCK_NOT_OWNED).", zh: "写入时原子地再次检查所有权（LOCK_NOT_OWNED）。" },
          { en: "A lease can expire under a live holder → bounded duplicate load; the fence keeps writes safe.", zh: "租约可能在持有者存活时过期 → 有界重复回源；栅栏保证写入安全。" },
        ],
        misconceptions: [
          { en: "“I hold the token, so I own the lock.” — Only until the lease expires, which you cannot observe.", zh: "“我有令牌，所以我持有锁。”——只到租约过期为止，而你无法观察到它过期。" },
          { en: "“A distributed lock gives exactly-once.” — Here it gives at-most-a-few loads; correctness comes from the fence.", zh: "“分布式锁带来恰好一次。”——这里它只保证最多少数几次回源；正确性来自栅栏。" },
        ],
      },
      glossary: ["g.lease-lock", "g.ownership-token", "g.compare-and-delete"],
      playgrounds: ["e-lock-expiration"],
      experiments: ["C10", "C05"],
    },

    // ------------------------------------------------------------------ m09-bounded-wait-bulkhead
    {
      id: "m09-bounded-wait-bulkhead",
      moduleId: "m09",
      order: 40,
      title: { en: "Bounded waiting, jitter and the database bulkhead", zh: "有界等待、抖动与数据库隔板" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m09-distributed-lock-lease", "m02-coordination-primitives"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Coalescing makes followers **wait**. Waiting is dangerous: a stuck leader or lock holder can pile up request threads; a fallback (“just read the database myself”) after a timeout can recreate the stampede; and when Redis is down, *every* miss becomes a fallback. The read path needs a hard ceiling on how long anyone waits and on how much database work the read cache may ever cause.",
        zh: "合并让 follower **等待**。等待是危险的：卡住的 leader 或持锁者会让请求线程堆积；超时后的兜底（“我自己去读数据库”）可能重新制造踩踏；而 Redis 宕机时，*每一次*未命中都变成兜底。读路径需要对“任何人等多久”以及“读缓存最多能造成多少数据库工作”设置硬上限。",
      },
      prerequisiteKnowledge: {
        en: "`java.util.concurrent.Semaphore` (`tryAcquire(timeout)`, `release()`), timeouts, and the HTTP meaning of 503 + `Retry-After`.",
        zh: "`java.util.concurrent.Semaphore`（`tryAcquire(timeout)`、`release()`）、超时，以及 HTTP 503 + `Retry-After` 的含义。",
      },
      naive: {
        explanation: {
          en: "Followers wait without a timeout, or poll Redis in a tight fixed-interval loop, and fallbacks call the database directly.",
          zh: "follower 无超时地等待，或以固定间隔紧密轮询 Redis，兜底直接访问数据库。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Unbounded waiting and fallback (not project code)", zh: "无界等待与兜底（非项目代码）" },
          code: `V v = leaderFuture.get();                       // waits forever if the leader hangs
while (redis.get(key) == null) Thread.sleep(10); // every follower polls in lockstep
return repository.load(id);                      // fallback: unbounded DB concurrency`,
        },
      },
      failure: {
        explanation: {
          en: "A hung leader holds 199 Tomcat threads; synchronized polling hits Redis in waves; and when Redis is down, hundreds of fallbacks take all 10 Hikari connections, starving the registration consumer that shares the pool.",
          zh: "卡住的 leader 占住 199 个 Tomcat 线程；同步轮询以波浪形式冲击 Redis；Redis 宕机时，数百个兜底占满全部 10 个 Hikari 连接，饿死共享连接池的报名消费者。",
        },
      },
      solution: {
        en: "**Every wait has a ceiling** (`ReadCacheProperties`):\n\n| Wait | Bound | On expiry |\n|---|---|---|\n| Local follower on the leader's future | `origin.local-follower-wait` **5 s** | `RebuildWaitTimeoutException` → one origin load (`fallback.origin{reason=local_wait_timeout}`) |\n| Distributed follower polling L2 | `lock.follower-wait` **2 s**, sleeping **15–60 ms random** per round | `lock.timeout` + one origin load (`reason=lock_timeout`) |\n| Redis command | **300 ms**, circuit opens after 3 failures for 2 s | fallback, no populate (`reason=redis_unavailable`) |\n| Bulkhead permit | `origin.acquire-timeout` **3 s** | `CacheOriginSaturatedException` → **503** |\n| SQL statement | `origin.query-timeout` **3 s** | exception propagates |\n| Population rejected as stale | `origin.max-attempts` **2** | value returned uncached |\n\n**Jitter in polling.** `sleepJitter()` sleeps `ThreadLocalRandom.nextLong(pollMin, pollMax)` — 15 to 60 ms — so followers from many threads and replicas do not poll Redis in lockstep. Each round also retries `tryLock` (the holder may have finished or died).\n\n**The bulkhead** (`EventOriginLoader.withPermit`) is the backstop for *all* paths, leaders and fallbacks alike: a `Semaphore(origin.max-concurrent = 8)` per JVM — deliberately **below the Hikari pool of 10**, leaving connections for registration. `tryAcquire(3 s)`; on failure `fallback.rejected` is counted and `CacheOriginSaturatedException` is thrown, which `GroupEventExceptionHandler` maps to **503 `EVENT_READ_UNAVAILABLE` with `Retry-After: 2`**. The permit is released in `finally`. Metrics count an origin load **only when a statement was really sent**.\n\n**Graceful refusals.** A fence-recovery query refused by the bulkhead does not fail a read whose payload was already loaded: it is returned uncached (`aFenceRecoveryRefusedByTheBulkheadStillReturnsTheLoadedEventUncached`). A refused seat-count load shows the last known count (≤ 60 s).\n\n**Known gap** (design doc §23, §26.4): HikariCP's `connection-timeout` defaults to **30 s** and is *not* bounded by the 3 s permit wait — a thread holding a permit may wait up to 30 s for a connection if the pool is exhausted (at most 8 such threads). The “3 s” refers to permit acquisition only.",
        zh: "**每种等待都有上限**（`ReadCacheProperties`）：\n\n| 等待 | 上限 | 到期后 |\n|---|---|---|\n| 本地 follower 等待 leader 的 future | `origin.local-follower-wait` **5 秒** | `RebuildWaitTimeoutException` → 回源一次（`fallback.origin{reason=local_wait_timeout}`） |\n| 分布式 follower 轮询 L2 | `lock.follower-wait` **2 秒**，每轮随机睡眠 **15–60 毫秒** | `lock.timeout` + 回源一次（`reason=lock_timeout`） |\n| Redis 命令 | **300 毫秒**，3 次失败后断路器打开 2 秒 | 兜底、不写缓存（`reason=redis_unavailable`） |\n| 隔板许可 | `origin.acquire-timeout` **3 秒** | `CacheOriginSaturatedException` → **503** |\n| SQL 语句 | `origin.query-timeout` **3 秒** | 异常向上传播 |\n| 写入因陈旧被拒 | `origin.max-attempts` **2** | 不缓存地返回值 |\n\n**轮询中的抖动。** `sleepJitter()` 睡眠 `ThreadLocalRandom.nextLong(pollMin, pollMax)`——15 到 60 毫秒——让来自多个线程和副本的 follower 不会步调一致地轮询 Redis。每轮还会重试 `tryLock`（持有者可能已完成或已死）。\n\n**隔板**（`EventOriginLoader.withPermit`）是*所有*路径的最后防线，leader 和兜底都一样：每 JVM 一个 `Semaphore(origin.max-concurrent = 8)`——刻意**小于 Hikari 连接池的 10**，给报名留出连接。`tryAcquire(3 s)`；失败时计数 `fallback.rejected` 并抛出 `CacheOriginSaturatedException`，由 `GroupEventExceptionHandler` 映射为 **503 `EVENT_READ_UNAVAILABLE` 并带 `Retry-After: 2`**。许可在 `finally` 中释放。指标**只在真正发送语句时**才计一次回源。\n\n**优雅的拒绝。** 若栅栏恢复查询被隔板拒绝，已加载好 payload 的读取不会失败：它被不缓存地返回（`aFenceRecoveryRefusedByTheBulkheadStillReturnsTheLoadedEventUncached`）。座位数加载被拒时显示最近已知值（≤ 60 秒）。\n\n**已知缺口**（设计文档 §23、§26.4）：HikariCP 的 `connection-timeout` 默认 **30 秒**，*不受* 3 秒许可等待约束——连接池耗尽时，持有许可的线程可能等待连接长达 30 秒（最多 8 个这样的线程）。“3 秒”只指许可获取。",
      },
      sourceRefs: [
        {
          ref: "m09.bulkhead",
          note: { en: "`tryAcquire(acquireTimeout)` — never the blocking `acquire()`. Interrupted or not acquired → count and throw; acquired → run the load and **always** `release()` in `finally`.", zh: "`tryAcquire(acquireTimeout)`——绝不用阻塞的 `acquire()`。被中断或未获取 → 计数并抛出；获取成功 → 执行加载，并在 `finally` 中**总是** `release()`。" },
          highlight: [104, 106, 107, 108, 110, 111, 112, 115, 117],
          io: {
            input: { en: "A `Supplier` that issues one statement.", zh: "一个发出一条语句的 `Supplier`。" },
            output: { en: "The supplier's result.", zh: "supplier 的结果。" },
            failure: { en: "`CacheOriginSaturatedException` after 3 s without a permit (or on interrupt, with the flag restored).", zh: "3 秒内未获得许可（或被中断，并恢复中断标志）时抛 `CacheOriginSaturatedException`。" },
          },
        },
        {
          ref: "m09.origin-class-doc",
          note: { en: "The Javadoc states the purpose: a per-JVM bulkhead *deliberately below the connection pool size*, so a Redis outage or a stampede cannot take every connection from the registration path.", zh: "Javadoc 说明了目的：每 JVM 的隔板*刻意小于连接池大小*，让 Redis 故障或踩踏无法夺走报名路径的所有连接。" },
        },
        {
          ref: "m09.saturated-handler",
          note: { en: "503 + `Retry-After: 2` + problem code `EVENT_READ_UNAVAILABLE`.", zh: "503 + `Retry-After: 2` + 问题码 `EVENT_READ_UNAVAILABLE`。" },
        },
        {
          ref: "m09.sleep-jitter",
          note: { en: "Uniform random sleep in [pollMin, pollMax); `max(min + 1, …)` guards against an empty range. Interrupt is restored, and the loop in `rebuildWithDistributedLock` checks `isInterrupted()` to stop waiting.", zh: "在 [pollMin, pollMax) 中均匀随机睡眠；`max(min + 1, …)` 防止范围为空。中断标志会被恢复，`rebuildWithDistributedLock` 的循环检查 `isInterrupted()` 以停止等待。" },
        },
        {
          ref: "m09.props-lock-origin",
          note: { en: "All the ceilings in one place: lease 5 s, follower wait 2 s, poll 15–60 ms, max concurrent 8, acquire 3 s, query 3 s, local follower wait 5 s, max attempts 2.", zh: "所有上限集中在一处：租约 5 秒、follower 等待 2 秒、轮询 15–60 毫秒、最大并发 8、获取 3 秒、查询 3 秒、本地 follower 等待 5 秒、最多尝试 2 次。" },
        },
        {
          ref: "m10.load-and-populate",
          note: { en: "`catch (CacheOriginSaturatedException)` around the population: the envelope was loaded correctly, so it is returned with `FENCE_MISSING` (not cached) instead of becoming a 503.", zh: "包住写入的 `catch (CacheOriginSaturatedException)`：envelope 已正确加载，因此以 `FENCE_MISSING` 返回（不缓存），而不是变成 503。" },
          highlight: [202, 203, 204, 205, 206],
        },
      ],
      testWalkthroughIds: ["wt.m08.saturation-503", "EventDetailCacheIntegrationTests#theOriginBulkheadRefusesInsteadOfLettingFallbackLoadsPileUpOnTheDatabase", "EventDetailCacheIntegrationTests#aFollowerThatCannotGetTheLockInTimeFallsBackThroughTheBulkheadOnce", "EventDetailCacheIntegrationTests#aFenceRecoveryRefusedByTheBulkheadStillReturnsTheLoadedEventUncached"],
      tradeoffs: [
        { option: { en: "Queue on the connection pool", zh: "在连接池上排队" }, pros: { en: "No extra code.", zh: "没有额外代码。" }, cons: { en: "Reads and registration share the queue; 30 s Hikari waits.", zh: "读和报名共享队列；Hikari 等待 30 秒。" } },
        { option: { en: "Semaphore bulkhead below pool size + 503 (chosen)", zh: "小于连接池的信号量隔板 + 503（本项目方案）" }, pros: { en: "Read-cache load can never take more than 8 of 10 connections; fast explicit failure.", zh: "读缓存最多占用 10 个连接中的 8 个；快速、明确的失败。" }, cons: { en: "Under a random-id flood, uncached reads see 503s; per-JVM only, not cluster-wide.", zh: "随机 id 洪泛时，未缓存读会看到 503；仅按 JVM，而非整个集群。" } },
        { option: { en: "Fixed-interval polling", zh: "固定间隔轮询" }, pros: { en: "Simple.", zh: "简单。" }, cons: { en: "Followers synchronise and hit Redis in waves; jitter (chosen) spreads them.", zh: "follower 同步，以波浪形式冲击 Redis；抖动（本项目方案）把它们分散开。" } },
      ],
      failureScenarios: [
        { stage: { en: "Lock holder stuck longer than 2 s", zh: "持锁者卡住超过 2 秒" }, whatHappens: { en: "The other replica's follower times out, counts `lock.timeout`, and makes exactly one load through the bulkhead.", zh: "另一副本的 follower 超时，计数 `lock.timeout`，并经隔板恰好回源一次。" }, recovery: { en: "`aFollowerThatCannotGetTheLockInTimeFallsBackThroughTheBulkheadOnce`: 1 load, not a retry storm.", zh: "`aFollowerThatCannotGetTheLockInTimeFallsBackThroughTheBulkheadOnce`：1 次回源，不是重试风暴。" } },
        { stage: { en: "All 8 permits busy", zh: "8 个许可全部被占" }, whatHappens: { en: "New misses wait up to 3 s, then 503 with Retry-After 2; no statement is sent.", zh: "新的未命中最多等待 3 秒，然后返回 503 并带 Retry-After 2；不发送语句。" }, recovery: { en: "Permits free → next read succeeds (`ReadCacheSaturationApiTests`).", zh: "许可释放 → 下一次读成功（`ReadCacheSaturationApiTests`）。" } },
        { stage: { en: "Connection pool exhausted while holding a permit", zh: "持有许可时连接池耗尽" }, whatHappens: { en: "The thread can wait up to Hikari's 30 s connection timeout — not bounded by the 3 s permit timeout.", zh: "线程可能等待 Hikari 的 30 秒连接超时——不受 3 秒许可超时约束。" }, recovery: { en: "Documented follow-up §26.4: align the timeout budgets; not implemented.", zh: "已记录的后续任务 §26.4：统一超时预算；尚未实现。" } },
      ],
      recall: [
        { prompt: { en: "Why is `origin.max-concurrent` 8 and not 10?", zh: "为什么 `origin.max-concurrent` 是 8 而不是 10？" }, answer: { en: "It must stay below the Hikari pool size (10) so read-cache loads can never take every connection from the registration consumer.", zh: "必须小于 Hikari 连接池大小（10），让读缓存回源永远无法夺走报名消费者的全部连接。" } },
        { prompt: { en: "Why sleep a random 15–60 ms instead of a fixed 30 ms?", zh: "为什么随机睡眠 15–60 毫秒，而不是固定 30 毫秒？" }, answer: { en: "To desynchronise followers so they do not poll Redis in waves.", zh: "让 follower 去同步化，避免以波浪形式轮询 Redis。" } },
        { prompt: { en: "What HTTP response does a saturated bulkhead produce?", zh: "隔板饱和时产生什么 HTTP 响应？" }, answer: { en: "503 with `Retry-After: 2` and code `EVENT_READ_UNAVAILABLE`.", zh: "503，带 `Retry-After: 2` 和错误码 `EVENT_READ_UNAVAILABLE`。" } },
      ],
      quizIds: ["q.m09.bulkhead-predict", "q.m09.waits-decision", "q.m09.bulkhead-interview"],
      interviewIds: ["q.m09.bulkhead-interview"],
      spoken: {
        s30: "Every wait in the read path is bounded: five seconds for a local follower, two seconds for a lock follower polling Redis with fifteen-to-sixty-millisecond jitter. Behind everything is an eight-permit semaphore bulkhead, below the ten-connection pool, that returns 503 with Retry-After instead of queueing on the database.",
        s60: "Coalescing means waiting, so we bound every wait. Local followers wait five seconds on the leader's future; followers on another replica poll Redis for at most two seconds with random fifteen-to-sixty-millisecond sleeps, retrying the lock each round. When a wait expires, the caller makes one database load itself — but through a semaphore of eight permits per JVM, deliberately below the Hikari pool of ten, so registration always has connections. If no permit frees up in three seconds we return 503 with Retry-After two. A refused fence-recovery query doesn't fail a read we already loaded; we just don't cache it.",
        s120: "I'd walk through the ceilings. Redis commands: three hundred milliseconds, and a breaker after three failures. Local followers: five seconds on the CompletableFuture, then RebuildWaitTimeoutException and one fallback load. Distributed followers: two seconds of jittered polling, then lock_timeout and one fallback load. Stale populations: at most two attempts. And the bulkhead: tryAcquire with three seconds on a semaphore of eight. The reason it's eight is the pool of ten shared with the registration consumer — the read cache can never take the last two connections. Refusals are explicit: 503, EVENT_READ_UNAVAILABLE, Retry-After two, and there's an API test that pins that contract. I'd also be upfront about a gap from the review: Hikari's connection timeout is still thirty seconds, so a thread holding a permit could wait longer than three seconds if the pool were exhausted. That's a documented follow-up, not fixed.",
      },
      summary: {
        keyPoints: [
          { en: "Bounded waits: local 5 s, distributed 2 s with 15–60 ms jittered polling, Redis 300 ms.", zh: "有界等待：本地 5 秒、分布式 2 秒（15–60 毫秒抖动轮询）、Redis 300 毫秒。" },
          { en: "Bulkhead: Semaphore(8) < Hikari 10, tryAcquire(3 s), 503 + Retry-After 2.", zh: "隔板：Semaphore(8) < Hikari 10，tryAcquire(3 s)，503 + Retry-After 2。" },
          { en: "Every fallback goes through the bulkhead — fallbacks cannot recreate a stampede.", zh: "所有兜底都经过隔板——兜底不会重新制造踩踏。" },
          { en: "Gap: Hikari 30 s connection timeout is not aligned with the 3 s permit wait.", zh: "缺口：Hikari 30 秒连接超时与 3 秒许可等待未对齐。" },
        ],
        misconceptions: [
          { en: "“A timeout fallback is free.” — Without a bulkhead, fallbacks are the new stampede.", zh: "“超时兜底没有代价。”——没有隔板，兜底就是新的踩踏。" },
          { en: "“The bulkhead is cluster-wide.” — It is per JVM; two replicas allow up to 16 concurrent loads.", zh: "“隔板是全集群的。”——它是每 JVM 的；两个副本最多允许 16 个并发回源。" },
        ],
      },
      glossary: ["g.m09-bulkhead", "g.single-flight"],
      playgrounds: ["d-cache-stampede"],
      experiments: ["C08", "C12"],
    },

    // ------------------------------------------------------------------ m09-singleflight-evidence
    {
      id: "m09-singleflight-evidence",
      moduleId: "m09",
      order: 50,
      title: { en: "Evidence: uncached vs no coalescing vs local vs full single-flight", zh: "证据：无缓存 vs 无合并 vs 本地 vs 完整 single-flight" },
      depth: "core",
      estMinutes: 40,
      prereqs: ["m09-local-single-flight", "m09-distributed-lock-lease"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "You will say in an interview: “200 concurrent readers caused 200 metadata origin loads without caching and one with single-flight.” Is that true? Under which configuration, with how many replicas, in which run, and what does the evidence **not** show? An interviewer who asks one follow-up will expose a claim you have not checked.",
        zh: "你会在面试中说：“200 个并发读者在无缓存时造成 200 次元数据回源，有 single-flight 时只有 1 次。”这是真的吗？在哪种配置下、几个副本、哪次运行？证据**不能**说明什么？面试官一个追问就会暴露你没核实过的说法。",
      },
      prerequisiteKnowledge: {
        en: "The four strategies (A UNCACHED, B1 UNCOALESCED, B2 LOCAL_SINGLE_FLIGHT, C FULL). The difference between a *metadata* load and *all* cache statements (metadata + seat count + revision).",
        zh: "四种策略（A UNCACHED、B1 UNCOALESCED、B2 LOCAL_SINGLE_FLIGHT、C FULL）。区分*元数据*回源与*全部*缓存语句（元数据 + 座位数 + 修订号）。",
      },
      naive: {
        explanation: {
          en: "Quote the best-looking number from one run, mix metadata loads with total statements, and present latency differences as improvements.",
          zh: "引用某次运行中最好看的数字，混淆元数据回源与总语句数，并把延迟差异当作改进来展示。",
        },
      },
      failure: {
        explanation: {
          en: "The recorded runs contradict a naive story in three places: (1) with **2 replicas**, *local* single-flight gives **2** loads, not 1 — only the full configuration gives 1; (2) the uncached configuration also loads the seat count, so its **total** statements are ~400, not 200; (3) latency rankings **flip between runs** (in the final run full P95 38.9 ms was slower than local-only 22.0 ms).",
          zh: "录制的运行在三处与朴素说法矛盾：(1) **2 个副本**时，*本地* single-flight 给出 **2** 次回源，不是 1 次——只有完整配置才是 1 次；(2) 无缓存配置还会加载座位数，所以它的**总**语句约 400，而不是 200；(3) 延迟排名**在不同运行之间翻转**（最终运行中完整配置 P95 38.9 毫秒，慢于仅本地的 22.0 毫秒）。",
        },
      },
      solution: {
        en: "**C04 — one cold event, readers released in one tight loop** (peak in flight = reader count, send spread ≈ 1–3 ms). Metadata origin loads (application counters, before/after delta):\n\n| Run | Readers / replicas | A uncached | B1 no coalescing | B2 local | C full |\n|---|---|---:|---:|---:|---:|\n| `20261130-220120-c04-0969` (final build) | 200 / 1 | **200** | 23 | 1 | **1** |\n| `20261130-202240-c04-0406` (earlier) | 200 / 1 | 200 | 25 | 1 | 1 |\n| `20261130-220507-c04-2a54` | 200 / **2** | 200 (100 + 100) | 65 (23 + 42) | **2** (1 + 1) | **1** |\n| `20261130-202628-c04-3a1a` | 200 / **2** | 200 (100 + 100) | 14 (11 + 3) | **2** (1 + 1) | **1** |\n| `20261130-220313-c04-df69` | 500 / 1 | 500 | 12 | 1 | 1 |\n| `20261130-202432-c04-2317` | 500 / 1 | 484 + **16 ECONNRESET** | 14 | 1 | 1 |\n| `…-215652-c04-4845`, `…-215926-c04-f97b` | 50, 100 / 1 | 50, 100 | 35, 41 | 1, 1 | 1, 1 |\n\n**C05 — real multi-instance**, readers split over 2 replicas, full configuration: **1** metadata load for 200 readers (`20261130-220700-c05-2325`) and for 500 readers (`20261130-220728-c05-8bd0`).\n\n**Verdict on the claim.** “200 readers → 200 metadata loads uncached, 1 with single-flight” is **true for metadata loads** in every recorded 200-reader run, *provided* “single-flight” means the **full** configuration when there are several replicas (local-only gives one per JVM). In the uncached run the application also made 200 seat loads (400 statements), and the database-side counter agreed: **412 `group_events` table scans for 400 statements** (`pg_stat_user_tables`, minus a measured background, `DB_EVIDENCE` PASS). For runs with fewer than 20 loads, the lab reports the database check as *not evaluated*, never PASS.\n\n**Latency — not claimed.** Final run P95: A 47.9, B1 39.5, B2 22.0, C 38.9 ms. Earlier run P95: A 126.3, B1 72.8, B2 29.5, C 27.7 ms (A P99 1052.6 ms). The counts reproduce; the latency ranking does not. One burst of 200 requests on a laptop cannot rank percentiles.\n\n**Latest C04 runs are INCONCLUSIVE.** The two most recent C04 runs (`20261130-222845-c04-1bf3`, `20261130-223434-c04-ef1e`, 50 readers) passed every application invariant (A 50, B1 21/23, B2 1, C 1) but the **database cross-check** was INCONCLUSIVE because PostgreSQL's background scan rate on `group_events` had risen (≈47 scans per window instead of ≈11) from an unidentified source (design doc §26.6). Report it that way; do not hide it.\n\n**Unit/integration evidence**: `twoHundredReadersOfOneColdKeyCauseOneOriginLoadWhenTheyAllArriveWhileTheLeaderRebuilds` (deterministic: 1 load, 1 leader, 199 coalesced), `twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad` (two in-process stacks, one load).",
        zh: "**C04——一个冷活动，读者在一个紧密循环中同时放出**（峰值在途 = 读者数，发送间隔约 1–3 毫秒）。元数据回源次数（应用计数器前后差值）：\n\n| 运行 | 读者 / 副本 | A 无缓存 | B1 无合并 | B2 本地 | C 完整 |\n|---|---|---:|---:|---:|---:|\n| `20261130-220120-c04-0969`（最终构建） | 200 / 1 | **200** | 23 | 1 | **1** |\n| `20261130-202240-c04-0406`（较早） | 200 / 1 | 200 | 25 | 1 | 1 |\n| `20261130-220507-c04-2a54` | 200 / **2** | 200（100 + 100） | 65（23 + 42） | **2**（1 + 1） | **1** |\n| `20261130-202628-c04-3a1a` | 200 / **2** | 200（100 + 100） | 14（11 + 3） | **2**（1 + 1） | **1** |\n| `20261130-220313-c04-df69` | 500 / 1 | 500 | 12 | 1 | 1 |\n| `20261130-202432-c04-2317` | 500 / 1 | 484 + **16 ECONNRESET** | 14 | 1 | 1 |\n| `…-215652-c04-4845`、`…-215926-c04-f97b` | 50、100 / 1 | 50、100 | 35、41 | 1、1 | 1、1 |\n\n**C05——真实多实例**，读者分布在 2 个副本上，完整配置：200 个读者（`20261130-220700-c05-2325`）和 500 个读者（`20261130-220728-c05-8bd0`）都只有 **1** 次元数据回源。\n\n**对该说法的结论。** “200 个读者 → 无缓存 200 次元数据回源，single-flight 1 次”对**元数据回源**而言在每次录制的 200 读者运行中都**成立**，*前提是*多副本时“single-flight”指的是**完整**配置（仅本地时每 JVM 一次）。无缓存运行中应用还做了 200 次座位数加载（共 400 条语句），数据库侧计数器也吻合：**400 条语句对应 412 次 `group_events` 表扫描**（`pg_stat_user_tables`，减去测得的背景值，`DB_EVIDENCE` PASS）。回源少于 20 次的运行，实验把数据库核对报告为*未评估*，绝不报 PASS。\n\n**延迟——不作声明。** 最终运行 P95：A 47.9、B1 39.5、B2 22.0、C 38.9 毫秒。较早运行 P95：A 126.3、B1 72.8、B2 29.5、C 27.7 毫秒（A 的 P99 为 1052.6 毫秒）。次数可复现，延迟排名不可复现。笔记本上一次 200 请求的突发无法给百分位排名。\n\n**最新的 C04 运行是 INCONCLUSIVE。** 最近两次 C04 运行（`20261130-222845-c04-1bf3`、`20261130-223434-c04-ef1e`，50 个读者）通过了所有应用侧不变量（A 50、B1 21/23、B2 1、C 1），但**数据库交叉核对**为 INCONCLUSIVE，因为 PostgreSQL 在 `group_events` 上的背景扫描率升高（每个窗口约 47 次而非约 11 次），来源未查明（设计文档 §26.6）。要如实报告，不要隐藏。\n\n**单元/集成测试证据**：`twoHundredReadersOfOneColdKeyCauseOneOriginLoadWhenTheyAllArriveWhileTheLeaderRebuilds`（确定性：1 次回源、1 个 leader、199 个合并）、`twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad`（两个进程内栈，一次回源）。",
      },
      sourceRefs: [
        {
          ref: "m09.single-flight",
          note: { en: "B2 = this class alone (one leader per JVM). That is why two replicas give two loads in B2.", zh: "B2 = 只有这个类（每 JVM 一个 leader）。这就是 B2 中两个副本产生两次回源的原因。" },
        },
        {
          ref: "m09.rebuild-with-lock",
          note: { en: "C = B2 plus this method: the lock makes the second replica's leader poll L2 instead of loading (C04 two-replica runs: 1 + 0).", zh: "C = B2 加上这个方法：锁让第二个副本的 leader 轮询 L2 而不是回源（C04 双副本运行：1 + 0）。" },
        },
      ],
      testWalkthroughIds: ["EventDetailCacheIntegrationTests#twoHundredReadersOfOneColdKeyCauseOneOriginLoadWhenTheyAllArriveWhileTheLeaderRebuilds", "EventDetailCacheIntegrationTests#twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad", "EventDetailCacheIntegrationTests#theBaselineStrategiesHitPostgresMoreOftenThanTheCoalescedOne"],
      tradeoffs: [
        { option: { en: "Report load counts (chosen)", zh: "报告回源次数（本项目做法）" }, pros: { en: "Deterministic, reproduced across 13 runs, cross-checked by the database.", zh: "确定性、跨 13 次运行可复现、经数据库交叉核对。" }, cons: { en: "Less impressive than a latency percentage.", zh: "不如延迟百分比好看。" } },
        { option: { en: "Report latency improvements", zh: "报告延迟改进" }, pros: { en: "Sounds better.", zh: "听起来更好。" }, cons: { en: "Not reproducible on this laptop; rankings flipped between runs.", zh: "在这台笔记本上不可复现；排名在运行间翻转。" } },
      ],
      failureScenarios: [
        { stage: { en: "Interviewer: “And with two instances?”", zh: "面试官：“那两个实例呢？”" }, whatHappens: { en: "Local-only: 2 loads (one per JVM). Full: 1 load (C04 two-replica runs, C05).", zh: "仅本地：2 次（每 JVM 一次）。完整：1 次（C04 双副本运行、C05）。" }, recovery: { en: "Name the configuration whenever you quote “one”.", zh: "每次说“一次”时都要说明配置。" } },
        { stage: { en: "Interviewer: “Did it get faster?”", zh: "面试官：“变快了吗？”" }, whatHappens: { en: "Not provably from these bursts; the 1200 req/s sustained benchmark C09 was INCONCLUSIVE (dropped iterations), though its direction matched.", zh: "无法从这些突发中证明；1200 req/s 持续基准 C09 为 INCONCLUSIVE（压测丢失迭代），尽管方向一致。" }, recovery: { en: "Say what is robust (load counts) and what is noisy (latency).", zh: "说明什么是稳健的（回源次数）、什么是有噪声的（延迟）。" } },
      ],
      recall: [
        { prompt: { en: "Final-build 200-reader C04 metadata loads for A / B1 / B2 / C?", zh: "最终构建 200 读者 C04 的 A / B1 / B2 / C 元数据回源次数？" }, answer: { en: "200 / 23 / 1 / 1 (run 20261130-220120-c04-0969).", zh: "200 / 23 / 1 / 1（运行 20261130-220120-c04-0969）。" } },
        { prompt: { en: "With two replicas, how many loads does local-only single-flight cause, and full?", zh: "两个副本时，仅本地 single-flight 和完整配置分别回源几次？" }, answer: { en: "Local-only 2 (1 per replica); full 1.", zh: "仅本地 2 次（每副本 1 次）；完整 1 次。" } },
        { prompt: { en: "Why are the latest C04 runs INCONCLUSIVE?", zh: "为什么最新的 C04 运行是 INCONCLUSIVE？" }, answer: { en: "Application invariants passed, but the database cross-check was unresolvable: PostgreSQL's background scan rate on group_events had risen from an unidentified source.", zh: "应用不变量通过，但数据库交叉核对无法判定：PostgreSQL 在 group_events 上的背景扫描率因不明来源而升高。" } },
      ],
      quizIds: ["q.m09.evidence-multi", "q.m09.two-replica-predict", "q.m09.evidence-interview"],
      interviewIds: ["q.m09.evidence-interview"],
      spoken: {
        s30: "In our lab, two hundred concurrent readers of a cold event caused two hundred metadata loads without a cache, twenty-three with caching but no coalescing, and one with full single-flight — including across two replicas. I don't claim latency gains; those numbers were noisy.",
        s60: "We ran a stampede scenario with four configurations. Uncached: two hundred metadata loads, plus two hundred seat loads, and PostgreSQL's own counters agreed — four hundred twelve table scans. Caching without coalescing: twenty-three. Local single-flight: one per JVM, so two with two replicas. Full, with the Redis lock: one, at fifty to five hundred readers and across two replicas. What I don't claim is latency: in the final run the full configuration's P95 was slower than local-only, so one burst on a laptop can't rank percentiles.",
        s120: "The claim I'm comfortable with is about origin load, and I can cite runs. Final build, two hundred readers, one replica: two hundred, twenty-three, one, one for uncached, no coalescing, local, and full. The same scenario on two replicas: two hundred split a hundred-a-hundred, sixty-five, two — one per JVM — and one. The multi-instance scenario C05 gave one load for two hundred and five hundred readers. In the uncached run the database's pg_stat counters showed four hundred twelve scans for four hundred statements, so the application counters aren't lying. Things I volunteer: an earlier five-hundred-reader uncached run had sixteen connection resets; latency rankings flipped between runs, so I don't claim a percentage; and the two most recent fifty-reader runs are recorded as inconclusive because the database's background scan rate jumped and we never found the source — every application invariant still passed.",
      },
      summary: {
        keyPoints: [
          { en: "200 readers: A 200, B1 23 (14–65 across runs), B2 1 per JVM, C 1 per cluster.", zh: "200 个读者：A 200、B1 23（各运行 14–65）、B2 每 JVM 1、C 整个集群 1。" },
          { en: "Two replicas: local-only = 2, full = 1; C05 confirms 1 at 200 and 500 readers.", zh: "两个副本：仅本地 = 2、完整 = 1；C05 确认 200 和 500 读者都是 1。" },
          { en: "Database cross-check: 412 scans for 400 uncached statements.", zh: "数据库交叉核对：无缓存 400 条语句对应 412 次扫描。" },
          { en: "Latency not claimed; latest C04 runs INCONCLUSIVE on the DB cross-check.", zh: "不声明延迟改进；最新 C04 运行的数据库核对为 INCONCLUSIVE。" },
        ],
        misconceptions: [
          { en: "“Local single-flight gives one load in a cluster.” — One per JVM.", zh: "“本地 single-flight 在集群中只回源一次。”——是每 JVM 一次。" },
          { en: "“Uncached = 200 statements.” — 200 metadata + 200 seat loads.", zh: "“无缓存 = 200 条语句。”——200 次元数据 + 200 次座位数加载。" },
        ],
      },
      glossary: ["g.single-flight", "g.cache-stampede"],
      playgrounds: ["d-cache-stampede"],
      experiments: ["C04", "C05", "C09"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m09.sf-200-callers",
      testId: "LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
      kind: "concurrency",
      guarantee: { en: "While one leader is inside the loader, 199 concurrent callers of the same key become followers, the loader runs exactly once, everyone gets the same value, and the in-flight map and gauge return to zero.", zh: "当一个 leader 在 loader 内部时，同一 Key 的 199 个并发调用者成为 follower，loader 恰好执行一次，所有人得到相同的值，在途 Map 与 gauge 回到零。" },
      withoutImplementation: { en: "A get-then-put coalescer would create several leaders; a missing `finally remove` would leave the key in flight forever.", zh: "先 get 再 put 的合并器会产生多个 leader；缺少 `finally remove` 会让 Key 永远处于在途状态。" },
      whyNecessary: { en: "The guarantee is about interleavings; it must be forced deterministically rather than hoped for.", zh: "这个保证关乎交错执行；必须被确定性地强制出来，而不是靠运气。" },
      realDeps: { en: "The real `LocalSingleFlight` and `ReadCacheMetrics` on a `SimpleMeterRegistry`; a real 200-thread pool.", zh: "真实的 `LocalSingleFlight` 与基于 `SimpleMeterRegistry` 的 `ReadCacheMetrics`；真实的 200 线程池。" },
      mockedDeps: { en: "None. No database: the loader is a lambda counting invocations.", zh: "没有。没有数据库：loader 是一个计数调用次数的 lambda。" },
      dataSetup: { en: "A random UUID key, an `AtomicInteger loads`, two latches: `leaderRunning` and `release`.", zh: "一个随机 UUID Key、`AtomicInteger loads`、两个 latch：`leaderRunning` 与 `release`。" },
      concurrencyControl: { en: "The leader is submitted first and blocks inside the loader on `release`. The test waits on `leaderRunning`, submits 199 callers, then polls the `otc.cache.rebuild.followers` counter until it reads 199 — a metric count, not a sleep-and-hope — before releasing.", zh: "leader 最先提交，在 loader 内阻塞于 `release`。测试等待 `leaderRunning`，提交 199 个调用者，然后轮询 `otc.cache.rebuild.followers` 计数器直到读到 199——依靠指标计数，而不是 sleep 碰运气——再释放。" },
      operation: { en: "199 calls to `flights.execute(key, 10 s, loader)` whose loader would return \"second loader must never run\".", zh: "199 次调用 `flights.execute(key, 10 s, loader)`，其 loader 若执行会返回 \"second loader must never run\"。" },
      assertions: { en: "All 200 values are \"value\"; loads = 1; leaders = 1; followers = 199; `inflightCount()` = 0; `metrics.inflight()` = 0.", zh: "200 个值都是 \"value\"；loads = 1；leaders = 1；followers = 199；`inflightCount()` = 0；`metrics.inflight()` = 0。" },
      whyAssertionsProve: { en: "If any follower had run its own loader, `loads` would exceed 1 and that caller's value would be the “must never run” string. Zero in-flight proves cleanup.", zh: "若有任何 follower 执行了自己的 loader，`loads` 会大于 1，且该调用者的值会是 “must never run” 字符串。在途为零证明已清理。" },
      wouldFailIf: { en: "`putIfAbsent` were replaced by `get` + `put`, or `remove` were skipped on the success path.", zh: "`putIfAbsent` 被替换为 `get` + `put`，或成功路径跳过了 `remove`。" },
      doesNotProve: { en: "Cross-JVM coalescing (that needs the Redis lock), or behaviour when callers arrive *after* the leader finished (they lead again).", zh: "不能证明跨 JVM 合并（那需要 Redis 锁），也不涉及 leader 完成*之后*才到达的调用者（它们会再次成为 leader）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
      interviewAngle: { en: "Shows how to test concurrency deterministically: hold the critical section open with a latch and synchronise on observable state (a counter) instead of sleeps.", zh: "展示如何确定性地测试并发：用 latch 让临界区保持打开，并在可观察状态（计数器）上同步，而不是 sleep。" },
      steps: [
        { label: { en: "Leader enters", zh: "leader 进入" }, detail: { en: "Submit the leader; it increments `loads` and parks on `release`.", zh: "提交 leader；它递增 `loads` 并停在 `release`。" }, expectedState: { en: "inflight = {key → fLeader}, loads = 1", zh: "inflight = {key → fLeader}，loads = 1" } },
        { label: { en: "Followers join", zh: "follower 加入" }, detail: { en: "199 callers' `putIfAbsent` return fLeader; each blocks in `get(10 s)`.", zh: "199 个调用者的 `putIfAbsent` 返回 fLeader；各自阻塞在 `get(10 s)`。" }, expectedState: { en: "followers counter = 199", zh: "follower 计数 = 199" } },
        { label: { en: "Release", zh: "释放" }, detail: { en: "Leader returns \"value\", completes fLeader, `finally` removes the entry.", zh: "leader 返回 \"value\"，完成 fLeader，`finally` 移除条目。" }, expectedState: { en: "inflight = {}", zh: "inflight = {}" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "Count roles and loads.", zh: "统计角色与加载次数。" }, expectedState: { en: "1 leader, 199 followers, 1 load", zh: "1 个 leader、199 个 follower、1 次加载" } },
      ],
      predict: { question: { en: "Why does the test wait for the follower counter to reach 199 before releasing the leader?", zh: "为什么测试要等 follower 计数达到 199 才释放 leader？" }, answer: { en: "If the leader finished first, late callers would find no in-flight entry and become new leaders, running the loader again — the test would then measure timing, not the mechanism.", zh: "如果 leader 先完成，迟到的调用者找不到在途条目，会成为新的 leader 并再次执行 loader——测试就变成了测时序，而不是测机制。" } },
      productionRefs: ["m09.single-flight"],
      prereqLessons: ["m09-local-single-flight"],
    },
    {
      id: "wt.m09.sf-follower-timeout",
      testId: "LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled",
      kind: "concurrency",
      guarantee: { en: "A follower whose wait expires gets `RebuildWaitTimeoutException`, while the leader and a patient follower still receive the result.", zh: "等待超时的 follower 得到 `RebuildWaitTimeoutException`，而 leader 和耐心等待的 follower 仍能拿到结果。" },
      withoutImplementation: { en: "If a timeout called `future.cancel(true)`, the patient follower would get a `CancellationException` and the leader's `complete` would be ignored.", zh: "如果超时调用 `future.cancel(true)`，耐心的 follower 会得到 `CancellationException`，leader 的 `complete` 也会被忽略。" },
      whyNecessary: { en: "One impatient caller must never fail everyone else — a classic shared-future bug.", zh: "一个没耐心的调用者绝不能让其他所有人失败——经典的共享 future bug。" },
      realDeps: { en: "Real `LocalSingleFlight`, a 3-thread pool.", zh: "真实的 `LocalSingleFlight`，3 线程池。" },
      mockedDeps: { en: "None.", zh: "没有。" },
      dataSetup: { en: "One key; latches `leaderRunning` and `release`.", zh: "一个 Key；latch `leaderRunning` 与 `release`。" },
      concurrencyControl: { en: "Leader parked on `release`; a patient follower (10 s wait) joins and the test waits until the followers counter is 1; then the impatient call (50 ms wait) runs on the test thread.", zh: "leader 停在 `release`；耐心的 follower（等 10 秒）加入，测试等待 follower 计数为 1；然后不耐心的调用（等 50 毫秒）在测试线程上执行。" },
      operation: { en: "`flights.execute(key, Duration.ofMillis(50), …)` while the leader is parked; then release.", zh: "leader 停住时调用 `flights.execute(key, Duration.ofMillis(50), …)`；然后释放。" },
      assertions: { en: "The impatient call throws `RebuildWaitTimeoutException`; the leader and the patient follower both return \"done\"; `inflightCount()` = 0.", zh: "不耐心的调用抛出 `RebuildWaitTimeoutException`；leader 和耐心的 follower 都返回 \"done\"；`inflightCount()` = 0。" },
      whyAssertionsProve: { en: "The patient follower shares the same future as the timed-out one; it receiving \"done\" proves the future was not cancelled.", zh: "耐心的 follower 与超时的 follower 共享同一个 future；它收到 \"done\" 证明 future 没有被取消。" },
      wouldFailIf: { en: "The `TimeoutException` branch cancelled the future, or removed the in-flight entry.", zh: "`TimeoutException` 分支取消了 future，或移除了在途条目。" },
      doesNotProve: { en: "What the caller does after the timeout — in `EventDetailCache` it reads the origin through the bulkhead, covered by other tests.", zh: "不能证明超时后调用方做什么——在 `EventDetailCache` 中它经隔板回源，由其他测试覆盖。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled",
      interviewAngle: { en: "“What happens when one waiter times out?” — it gives up alone; shared work is never cancelled by a waiter.", zh: "“某个等待者超时会怎样？”——它独自放弃；等待者绝不会取消共享工作。" },
      steps: [
        { label: { en: "Park the leader", zh: "让 leader 停住" }, detail: { en: "Leader in loader, waiting for `release`.", zh: "leader 在 loader 内，等待 `release`。" } },
        { label: { en: "Patient follower", zh: "耐心的 follower" }, detail: { en: "Joins with a 10 s wait.", zh: "以 10 秒等待加入。" }, expectedState: { en: "followers = 1", zh: "followers = 1" } },
        { label: { en: "Impatient follower", zh: "不耐心的 follower" }, detail: { en: "`get(50 ms)` → `TimeoutException` → `RebuildWaitTimeoutException`.", zh: "`get(50 ms)` → `TimeoutException` → `RebuildWaitTimeoutException`。" } },
        { label: { en: "Release and assert", zh: "释放并断言" }, detail: { en: "Leader completes; both remaining callers get \"done\".", zh: "leader 完成；剩下的两个调用者都得到 \"done\"。" }, expectedState: { en: "inflight = {}", zh: "inflight = {}" } },
      ],
      productionRefs: ["m09.single-flight", "m09.wait-timeout-exception"],
      prereqLessons: ["m09-local-single-flight"],
    },
    {
      id: "wt.m09.expired-owner-cannot-release",
      testId: "RedisReadCacheIntegrationTests#anExpiredOwnerCannotReleaseTheSuccessorsLock",
      kind: "integration",
      guarantee: { en: "An owner whose lease expired cannot delete the successor's lock: `rc-unlock.lua` compares tokens and returns false.", zh: "租约已过期的持有者无法删除后继者的锁：`rc-unlock.lua` 比较令牌并返回 false。" },
      withoutImplementation: { en: "With a plain `DEL`, the woken first owner would delete the second owner's lock, letting a third caller in while the second still works.", zh: "若用普通 `DEL`，醒来的第一个持有者会删掉第二个持有者的锁，让第三个调用者在第二个仍在工作时进入。" },
      whyNecessary: { en: "This is the canonical distributed-lock bug; only a real Redis with a real expiry exercises it.", zh: "这是典型的分布式锁 bug；只有带真实过期的真实 Redis 才能触发。" },
      realDeps: { en: "Real Redis (Testcontainers), real `RedisReadCache` and Lua scripts.", zh: "真实 Redis（Testcontainers）、真实 `RedisReadCache` 与 Lua 脚本。" },
      mockedDeps: { en: "None on this path.", zh: "此路径上没有 Mock。" },
      dataSetup: { en: "Lease shortened to 300 ms via `ReadCacheTestProps`.", zh: "通过 `ReadCacheTestProps` 把租约缩短到 300 毫秒。" },
      concurrencyControl: { en: "Sequential: `Thread.sleep(450)` simulates the first owner's pause past the 300 ms lease (the only sleep, used for a real Redis expiry).", zh: "顺序执行：`Thread.sleep(450)` 模拟第一个持有者暂停超过 300 毫秒租约（唯一的 sleep，用于真实的 Redis 过期）。" },
      operation: { en: "first = tryLock; sleep 450 ms; second = tryLock; unlock(first); unlock(second).", zh: "first = tryLock；sleep 450 毫秒；second = tryLock；unlock(first)；unlock(second)。" },
      assertions: { en: "`unlock(first)` is false; `lockOwner` is still `second`; `unlock(second)` is true.", zh: "`unlock(first)` 为 false；`lockOwner` 仍是 `second`；`unlock(second)` 为 true。" },
      whyAssertionsProve: { en: "The lock value survived the stale release and only the matching token could delete it.", zh: "锁的值在过期持有者的释放后依然存在，只有匹配的令牌才能删除它。" },
      wouldFailIf: { en: "`unlock` used `redis.delete(key)` or the token were a constant.", zh: "`unlock` 使用 `redis.delete(key)`，或令牌是常量。" },
      doesNotProve: { en: "That the old owner's *write* is refused — see `anOwnerThatLostItsLeaseCannotPopulateEvenWithAValidRevision`.", zh: "不能证明旧持有者的*写入*被拒绝——见 `anOwnerThatLostItsLeaseCannotPopulateEvenWithAValidRevision`。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=RedisReadCacheIntegrationTests#anExpiredOwnerCannotReleaseTheSuccessorsLock",
      interviewAngle: { en: "“Why compare-and-delete?” — draw the expired-owner timeline, then show this test.", zh: "“为什么要比较后删除？”——画出过期持有者的时间线，然后展示这个测试。" },
      steps: [
        { label: { en: "Acquire", zh: "获取" }, detail: { en: "SET lock tA NX PX 300.", zh: "SET lock tA NX PX 300。" }, expectedState: { en: "lock = tA", zh: "lock = tA" } },
        { label: { en: "Pause past the lease", zh: "暂停超过租约" }, detail: { en: "450 ms; Redis expires the key.", zh: "450 毫秒；Redis 让 Key 过期。" }, expectedState: { en: "lock absent", zh: "lock 不存在" } },
        { label: { en: "Successor acquires", zh: "后继者获取" }, detail: { en: "SET lock tB NX PX 300 succeeds.", zh: "SET lock tB NX PX 300 成功。" }, expectedState: { en: "lock = tB", zh: "lock = tB" } },
        { label: { en: "Stale release", zh: "过期释放" }, detail: { en: "rc-unlock(tA): GET = tB ≠ tA → return 0.", zh: "rc-unlock(tA)：GET = tB ≠ tA → 返回 0。" }, expectedState: { en: "lock = tB (unchanged)", zh: "lock = tB（未变）" } },
      ],
      predict: { question: { en: "What does `unlock(id, first)` return, and who owns the lock afterwards?", zh: "`unlock(id, first)` 返回什么？之后谁持有锁？" }, answer: { en: "false; the successor (`second`) still owns it.", zh: "false；后继者（`second`）仍持有。" } },
      productionRefs: ["m09.unlock-lua", "m09.lock-acquire-release"],
      prereqLessons: ["m09-distributed-lock-lease"],
    },
    {
      id: "wt.m09.lease-expiry-successor",
      testId: "EventDetailCacheIntegrationTests#whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease",
      kind: "concurrency",
      guarantee: { en: "End to end through `EventDetailCache`: when a lock holder stalls past its lease, a successor on another instance rebuilds; the old owner's population is refused and its release deletes nothing; exactly one duplicate origin load occurs.", zh: "通过 `EventDetailCache` 端到端验证：持锁者停顿超过租约时，另一实例上的后继者重建；旧持有者的写入被拒、释放不删除任何东西；恰好发生一次重复回源。" },
      withoutImplementation: { en: "Without the ownership check in `rc-populate.lua`, the old owner would overwrite the successor's entry; without compare-and-delete it would release the successor's lock.", zh: "若 `rc-populate.lua` 中没有所有权检查，旧持有者会覆盖后继者的条目；若没有比较后删除，它会释放后继者的锁。" },
      whyNecessary: { en: "It proves the lock's failure mode is a bounded duplicate load, not corruption — the honest claim for a lease-based lock.", zh: "它证明锁的失效模式是有界的重复回源，而不是数据损坏——这是对基于租约的锁的诚实声明。" },
      realDeps: { en: "Real PostgreSQL and Redis (Testcontainers); two `ReadCacheStack`s = two simulated instances with their own Caffeine and metrics, sharing Redis and PostgreSQL.", zh: "真实 PostgreSQL 和 Redis（Testcontainers）；两个 `ReadCacheStack` = 两个模拟实例，各有自己的 Caffeine 和指标，共享 Redis 与 PostgreSQL。" },
      mockedDeps: { en: "No mocks on the read path; the lab `CacheLabControls.Gate` pauses instance 1 after its origin load.", zh: "读路径上没有 Mock；实验用的 `CacheLabControls.Gate` 让实例 1 在回源后暂停。" },
      dataSetup: { en: "A new event; lease 400 ms; follower wait 5 s (so the successor waits past the lease instead of falling back).", zh: "一个新活动；租约 400 毫秒；follower 等待 5 秒（让后继者等到租约过期，而不是兜底）。" },
      concurrencyControl: { en: "The gate (`arm(id)`, `awaitReached`, `release(id)`) makes the interleaving deterministic: instance 1 holds the lock, loads, and stops before populating.", zh: "gate（`arm(id)`、`awaitReached`、`release(id)`）使交错确定：实例 1 持锁、回源，并在写入前停下。" },
      operation: { en: "Instance 2 reads the same id (waits, lease expires, takes the lock, loads, populates). Then instance 1 is released.", zh: "实例 2 读取同一 id（等待、租约过期、拿锁、回源、写入）。然后释放实例 1。" },
      assertions: { en: "Successor returns \"lease\" with 1 load; old owner returns \"lease\"; `fence.rejected{reason=not_owner}` = 1; `ownership.rejected{where=populate}` = 1 and `{where=release}` = 1; the L2 entry's `createdAtMillis` is still the successor's; total loads − 1 = 1.", zh: "后继者以 1 次回源返回 \"lease\"；旧持有者返回 \"lease\"；`fence.rejected{reason=not_owner}` = 1；`ownership.rejected{where=populate}` = 1 且 `{where=release}` = 1；L2 条目的 `createdAtMillis` 仍是后继者的；总回源 − 1 = 1。" },
      whyAssertionsProve: { en: "The unchanged `createdAtMillis` proves no overwrite; the two ownership counters prove both the write and the release were checked; the load arithmetic bounds the duplicate.", zh: "未变的 `createdAtMillis` 证明没有覆盖；两个所有权计数器证明写入和释放都被检查；回源算式限定了重复次数。" },
      wouldFailIf: { en: "`loadAndPopulate` passed `null` instead of the token (no ownership check), or `release` used DEL.", zh: "`loadAndPopulate` 传入 `null` 而不是令牌（不检查所有权），或 `release` 使用 DEL。" },
      doesNotProve: { en: "Real separate JVMs or real GC pauses — the lab scenario C10 repeats it on two Docker replicas.", zh: "不能证明真实的独立 JVM 或真实 GC 暂停——实验场景 C10 在两个 Docker 副本上重复了它。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventDetailCacheIntegrationTests#whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease",
      interviewAngle: { en: "“What happens if your lock holder pauses for 10 seconds?” — successor rebuilds, old owner refused at write and release, one duplicate load, and the fence as the final guard.", zh: "“如果持锁者暂停 10 秒会怎样？”——后继者重建，旧持有者在写入和释放时被拒，一次重复回源，栅栏作为最终防线。" },
      steps: [
        { label: { en: "Instance 1 stalls", zh: "实例 1 停顿" }, detail: { en: "Takes the lock (400 ms), loads revision 1, stops at the gate.", zh: "拿锁（400 毫秒），加载修订号 1，停在 gate。" }, expectedState: { en: "lock = t1, L2 empty", zh: "lock = t1，L2 为空" } },
        { label: { en: "Lease expires", zh: "租约过期" }, detail: { en: "Instance 2's follower loop retries `tryLock` and wins.", zh: "实例 2 的 follower 循环重试 `tryLock` 并成功。" }, expectedState: { en: "lock = t2", zh: "lock = t2" } },
        { label: { en: "Successor rebuilds", zh: "后继者重建" }, detail: { en: "Double-check miss → load → populate with t2 → STORED → release(t2).", zh: "双重检查未命中 → 回源 → 用 t2 写入 → STORED → release(t2)。" }, expectedState: { en: "L2 = rev 1 (created by instance 2)", zh: "L2 = 修订号 1（由实例 2 创建）" } },
        { label: { en: "Old owner wakes", zh: "旧持有者醒来" }, detail: { en: "populate(t1) → LOCK_NOT_OWNED; release(t1) → 0.", zh: "populate(t1) → LOCK_NOT_OWNED；release(t1) → 0。" }, expectedState: { en: "L2 unchanged; 2 loads total", zh: "L2 未变；总共 2 次回源" } },
      ],
      predict: { question: { en: "How many PostgreSQL loads in total, and is that a bug?", zh: "总共多少次 PostgreSQL 回源？这是 bug 吗？" }, answer: { en: "Two. Not a bug: a lease-based lock cannot prevent a duplicate after expiry; the design bounds it to one extra and keeps writes safe.", zh: "两次。不是 bug：基于租约的锁无法阻止过期后的重复；设计把它限制为多一次，并保证写入安全。" } },
      productionRefs: ["m09.rebuild-with-lock", "m10.populate-lua", "m09.release"],
      prereqLessons: ["m09-distributed-lock-lease"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m09.stampede-why", category: "caching", difficulty: "foundation", format: "single", lessonId: "m09-cache-stampede",
      prompt: { en: "In configuration B1 (L1 and L2 enabled, no coalescing), 200 concurrent readers of a cold event caused 23 PostgreSQL loads in the final run. Why not 1?", zh: "在 B1 配置（启用 L1 和 L2、无合并）下，200 个并发读者读取冷活动，在最终运行中造成 23 次 PostgreSQL 回源。为什么不是 1 次？" },
      options: [
        { id: "a", text: { en: "Redis was too slow to store the entry", zh: "Redis 太慢，来不及存储条目" }, correct: false, why: { en: "Even an instant store happens after the first load completes.", zh: "即便瞬间存储，也发生在第一次回源完成之后。" } },
        { id: "b", text: { en: "Readers that checked the cache before the first fill landed all observed a miss", zh: "在第一次填充落地前检查缓存的读者都看到了未命中" }, correct: true, why: { en: "Check and fill are separate steps; nothing coordinates concurrent missers.", zh: "检查与填充是分开的两步；没有任何机制协调并发未命中者。" } },
        { id: "c", text: { en: "Caffeine evicted the entry", zh: "Caffeine 淘汰了条目" }, correct: false, why: { en: "There is no size pressure with one event.", zh: "只有一个活动，没有容量压力。" } },
      ],
      hints: [{ en: "When does the first reader's value become visible to the others?", zh: "第一个读者的值何时对其他人可见？" }],
      explanation: { en: "The case study's root cause: cache-aside has no built-in coordination, so concurrent callers all observe the miss before any of them fills the cache.", zh: "案例研究的根因：Cache-aside 没有内置协调，所以并发调用者在任何人填充缓存前都观察到未命中。" },
    },
    {
      id: "q.m09.b1-predict", category: "caching", difficulty: "intermediate", format: "predict", lessonId: "m09-cache-stampede",
      prompt: { en: "Two replicas, 200 readers split evenly, configuration B2 (local single-flight only, no Redis lock). How many metadata origin loads do you expect?", zh: "两个副本，200 个读者平均分配，B2 配置（只有本地 single-flight，没有 Redis 锁）。你预计多少次元数据回源？" },
      options: [
        { id: "a", text: { en: "1", zh: "1" }, correct: false, why: { en: "Nothing coordinates the two JVMs in B2.", zh: "B2 中没有任何东西协调两个 JVM。" } },
        { id: "b", text: { en: "2 — one leader per JVM", zh: "2——每 JVM 一个 leader" }, correct: true, why: { en: "Recorded: `…-220507-c04-2a54` and `…-202628-c04-3a1a` both show 1 + 1.", zh: "录制结果：`…-220507-c04-2a54` 和 `…-202628-c04-3a1a` 都是 1 + 1。" } },
        { id: "c", text: { en: "100", zh: "100" }, correct: false, why: { en: "Each JVM coalesces its 100 readers.", zh: "每个 JVM 合并了自己的 100 个读者。" } },
      ],
      hints: [{ en: "Where does `LocalSingleFlight` keep its map?", zh: "`LocalSingleFlight` 把 Map 存在哪里？" }],
      explanation: { en: "Only the full configuration (with the SET NX PX lock) reached 1 across two replicas.", zh: "只有完整配置（带 SET NX PX 锁）在两个副本上达到 1 次。" },
    },
    {
      id: "q.m09.stampede-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m09-cache-stampede",
      prompt: { en: "Interview: “What is a cache stampede and how did you prevent it?”", zh: "面试：“什么是缓存踩踏？你们怎么防止的？”" },
      hints: [{ en: "Define it, show the measured herd, then the two-level fix and the bounds.", zh: "先定义，再给出测得的踩踏数据，然后是两级方案和各种上限。" }],
      explanation: { en: "Define → measure → fix → bound → evidence.", zh: "定义 → 测量 → 解决 → 限界 → 证据。" },
      rubric: [
        { en: "Definition: concurrent misses of one key → identical origin loads", zh: "定义：同一 Key 的并发未命中 → 相同的回源" },
        { en: "Measured herd: B1 still 23 loads for 200 readers", zh: "测得的踩踏：B1 200 个读者仍有 23 次回源" },
        { en: "Local single-flight (leader/followers) + Redis lock + double-check", zh: "本地 single-flight（leader/follower）+ Redis 锁 + 双重检查" },
        { en: "Bounded waits and bulkhead for fallbacks", zh: "有界等待，兜底经过隔板" },
        { en: "Evidence: 1 load in full config across 50–500 readers and 2 replicas", zh: "证据：完整配置下 50–500 个读者、2 个副本都只有 1 次回源" },
      ],
      modelAnswer: {
        en: "“A stampede is when a hot key is missing and every concurrent reader goes to the database. Even with two cache layers, our lab saw twenty-three loads for two hundred readers without coalescing. We added a per-JVM single-flight — the first caller leads, the rest wait on its future — and a Redis SET NX PX lock so only one replica loads, with a double-check after acquiring. Waits are bounded and fallbacks go through an eight-permit bulkhead. Result: one metadata load from fifty to five hundred readers, including across two replicas.”",
        zh: "踩踏是热点 Key 缺失时每个并发读者都去数据库。即使有两层缓存，实验中无合并时 200 个读者仍有 23 次回源。我们加了每 JVM 的 single-flight——首个调用者领头，其余等它的 future——以及 Redis SET NX PX 锁让只有一个副本回源，拿锁后双重检查。等待有界，兜底经过 8 许可隔板。结果：50 到 500 个读者、包括两个副本，都只有 1 次元数据回源。",
      },
      followUps: [{ en: "Why not just use Caffeine's get(key, loader)?", zh: "为什么不直接用 Caffeine 的 get(key, loader)？" }],
      refs: ["m09.single-flight", "m09.rebuild-with-lock"],
    },
    {
      id: "q.m09.putifabsent-findbug", category: "java-concurrency", difficulty: "intermediate", format: "findbug", lessonId: "m09-local-single-flight",
      prompt: { en: "What is wrong with this single-flight `execute`?", zh: "这个 single-flight 的 `execute` 有什么问题？" },
      code: { lang: "java", generic: true, code: "CompletableFuture<V> existing = inflight.get(key);\nif (existing == null) {\n    CompletableFuture<V> mine = new CompletableFuture<>();\n    inflight.put(key, mine);\n    return lead(key, mine, loader);\n}\nreturn follow(existing, wait);", caption: { en: "Variant (not project code)", zh: "变体（非项目代码）" } },
      options: [
        { id: "a", text: { en: "Two threads can both see null and both lead", zh: "两个线程可能都看到 null，都成为 leader" }, correct: true, why: { en: "`get` then `put` is check-then-act; the project uses atomic `putIfAbsent`.", zh: "先 `get` 再 `put` 是检查再执行；项目使用原子的 `putIfAbsent`。" } },
        { id: "b", text: { en: "ConcurrentHashMap cannot hold CompletableFuture values", zh: "ConcurrentHashMap 不能存 CompletableFuture" }, correct: false, why: { en: "It can hold any non-null value.", zh: "它可以存任何非空值。" } },
        { id: "c", text: { en: "Followers should call `join()` instead", zh: "follower 应该改用 `join()`" }, correct: false, why: { en: "`join()` has no timeout — worse, not a fix.", zh: "`join()` 没有超时——更糟，而不是修复。" } },
      ],
      hints: [{ en: "Each call is thread-safe; is the pair?", zh: "每个调用都是线程安全的；那这一对呢？" }],
      explanation: { en: "Line 46 of LocalSingleFlight: `inflight.putIfAbsent(key, mine)` makes the claim atomic per key.", zh: "LocalSingleFlight 第 46 行：`inflight.putIfAbsent(key, mine)` 让认领对每个 Key 原子化。" },
      refs: ["m09.single-flight"],
    },
    {
      id: "q.m09.remove-two-arg", category: "java-concurrency", difficulty: "l4", format: "single", lessonId: "m09-local-single-flight",
      prompt: { en: "The leader's `finally` calls `inflight.remove(key, mine)`. Which bug does the two-argument form prevent compared to `inflight.remove(key)`?", zh: "leader 的 `finally` 调用 `inflight.remove(key, mine)`。与 `inflight.remove(key)` 相比，两参数形式防止了哪个 bug？" },
      options: [
        { id: "a", text: { en: "A NullPointerException when the key is missing", zh: "Key 不存在时的 NullPointerException" }, correct: false, why: { en: "`remove(key)` on a missing key just returns null.", zh: "对不存在的 Key 调用 `remove(key)` 只是返回 null。" } },
        { id: "b", text: { en: "Deleting a different (newer) flight's entry for the same key", zh: "删除同一 Key 的另一个（更新的）flight 条目" }, correct: true, why: { en: "It removes only if the mapping is still this leader's future.", zh: "只有当映射仍是本 leader 的 future 时才删除。" } },
        { id: "c", text: { en: "Followers missing the result", zh: "follower 拿不到结果" }, correct: false, why: { en: "Followers already hold a reference to the future.", zh: "follower 已持有该 future 的引用。" } },
      ],
      hints: [{ en: "Think of a defensive guarantee: “remove only what I put”.", zh: "想一个防御性保证：“只删我放进去的”。" }],
      explanation: { en: "Under normal flow nobody replaces a leader's entry, but the conditional remove makes the invariant explicit and safe regardless of future changes.", zh: "正常流程下没人会替换 leader 的条目，但条件 remove 让不变量显式化，并且无论未来如何修改都安全。" },
      refs: ["m09.single-flight"],
    },
    {
      id: "q.m09.follower-timeout-tf", category: "java-concurrency", difficulty: "intermediate", format: "truefalse", lessonId: "m09-local-single-flight",
      prompt: { en: "True or false: when a local follower times out, `LocalSingleFlight` cancels the shared future so the leader stops working.", zh: "判断：本地 follower 超时时，`LocalSingleFlight` 会取消共享 future，让 leader 停止工作。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Nothing calls cancel; that would fail every other follower.", zh: "没有任何地方调用 cancel；那会让其他所有 follower 失败。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "The follower throws `RebuildWaitTimeoutException` alone; the work continues for the others.", zh: "follower 独自抛出 `RebuildWaitTimeoutException`；工作为其他人继续。" } },
      ],
      hints: [{ en: "Read the Javadoc of RebuildWaitTimeoutException.", zh: "读 RebuildWaitTimeoutException 的 Javadoc。" }],
      explanation: { en: "Covered by `aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled`.", zh: "由 `aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled` 覆盖。" },
      refs: ["m09.wait-timeout-exception"],
      testIds: ["LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled"],
    },
    {
      id: "q.m09.sf-interview", category: "java-concurrency", difficulty: "l4", format: "open", lessonId: "m09-local-single-flight",
      prompt: { en: "Interview: “Implement request coalescing for a cache. Walk me through your data structure and the failure cases.”", zh: "面试：“为缓存实现请求合并。讲讲你的数据结构和失败场景。”" },
      hints: [{ en: "putIfAbsent, who runs the loader, finally, exceptions, timeouts, no global lock.", zh: "putIfAbsent、谁执行 loader、finally、异常、超时、无全局锁。" }],
      explanation: { en: "Interviewers probe the exact concurrency mechanism and the edge cases, not the idea.", zh: "面试官考察的是精确的并发机制和边界情况，而不是思路。" },
      rubric: [
        { en: "ConcurrentHashMap<K, CompletableFuture<V>>; putIfAbsent decides the leader atomically", zh: "ConcurrentHashMap<K, CompletableFuture<V>>；putIfAbsent 原子地决定 leader" },
        { en: "Leader runs loader on its own thread; complete / completeExceptionally + rethrow", zh: "leader 在自己的线程上执行 loader；complete / completeExceptionally + 重抛" },
        { en: "finally remove(key, mine): no poisoning after failure", zh: "finally remove(key, mine)：失败后不污染" },
        { en: "Followers: get(timeout), unwrap ExecutionException, timeout = give up alone, restore interrupt", zh: "follower：get(timeout)、解包 ExecutionException、超时 = 独自放弃、恢复中断" },
        { en: "No global lock (per-key); tests with latches/barriers, not sleeps", zh: "无全局锁（按 Key）；用 latch/barrier 测试，而不是 sleep" },
      ],
      modelAnswer: {
        en: "“A ConcurrentHashMap from key to CompletableFuture. Each caller creates a future and calls putIfAbsent; whoever gets null is the leader. The leader runs the loader on its own thread and completes the future, or completes it exceptionally and rethrows. A finally removes the entry with remove(key, myFuture), so failures don't poison the key. Followers call get with a timeout; execution exceptions are unwrapped so they see the leader's exception; a timeout means that follower gives up — we never cancel the shared future — and an interrupt restores the flag. It's per key, so unrelated keys run in parallel. We tested it with latches and a metric count: two hundred callers, one load.”",
        zh: "用 ConcurrentHashMap 把 Key 映射到 CompletableFuture。每个调用者创建 future 并 putIfAbsent，拿到 null 的是 leader。leader 在自己的线程上执行 loader 并 complete，或 completeExceptionally 后重抛。finally 中用 remove(key, myFuture) 移除，失败不会污染 Key。follower 带超时调用 get；ExecutionException 被解包，看到与 leader 相同的异常；超时则该 follower 放弃——绝不取消共享 future——中断会恢复标志。按 Key 隔离，无关 Key 并行。用 latch 和指标计数测试：200 个调用者，1 次加载。",
      },
      followUps: [{ en: "What if a caller arrives right after the leader finished?", zh: "如果调用者恰好在 leader 完成后到达呢？" }, { en: "Why not Caffeine's AsyncCache?", zh: "为什么不用 Caffeine 的 AsyncCache？" }],
      refs: ["m09.single-flight"],
      testIds: ["LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce"],
    },
    {
      id: "q.m09.unlock-findbug", category: "distributed-locks", difficulty: "intermediate", format: "findbug", lessonId: "m09-distributed-lock-lease",
      prompt: { en: "Find the bug in this lock release.", zh: "找出这个锁释放中的 bug。" },
      code: { lang: "java", generic: true, code: "String token = UUID.randomUUID().toString();\nif (Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(lockKey, token, Duration.ofSeconds(5)))) {\n    try {\n        rebuild();\n    } finally {\n        if (token.equals(redis.opsForValue().get(lockKey))) {\n            redis.delete(lockKey);\n        }\n    }\n}", caption: { en: "Variant (not project code)", zh: "变体（非项目代码）" } },
      options: [
        { id: "a", text: { en: "setIfAbsent with a Duration is not atomic", zh: "带 Duration 的 setIfAbsent 不是原子的" }, correct: false, why: { en: "It maps to one SET NX PX command.", zh: "它对应一条 SET NX PX 命令。" } },
        { id: "b", text: { en: "GET and DEL are two commands: the lease can expire and a successor can acquire between them, and DEL removes the successor's lock", zh: "GET 和 DEL 是两条命令：两者之间租约可能过期、后继者可能获取锁，DEL 会删掉后继者的锁" }, correct: true, why: { en: "The comparison must be atomic with the delete — `rc-unlock.lua`.", zh: "比较必须与删除原子化——`rc-unlock.lua`。" } },
        { id: "c", text: { en: "The token should be a constant per service", zh: "令牌应该是每个服务一个常量" }, correct: false, why: { en: "A constant token cannot distinguish owners.", zh: "常量令牌无法区分所有者。" } },
      ],
      hints: [{ en: "Count the round trips between the check and the delete.", zh: "数一数检查与删除之间有几次往返。" }],
      explanation: { en: "A check in Java followed by a delete is still check-then-act. Put both in one Lua script.", zh: "Java 中先检查再删除仍是检查再执行。把两者放进一个 Lua 脚本。" },
      refs: ["m09.unlock-lua"],
    },
    {
      id: "q.m09.lease-race", category: "distributed-locks", difficulty: "l4", format: "race", lessonId: "m09-distributed-lock-lease",
      prompt: { en: "Replica A holds the rebuild lock (lease 5 s), loads revision 1, then pauses for 7 s. Replica B acquires the lock after expiry, loads revision 1 and populates L2. A wakes up and calls populate with its token, then unlock. What is the outcome?", zh: "副本 A 持有重建锁（租约 5 秒），加载修订号 1 后暂停 7 秒。副本 B 在过期后获得锁，加载修订号 1 并写入 L2。A 醒来，用它的令牌调用 populate，然后 unlock。结果是什么？" },
      options: [
        { id: "a", text: { en: "A overwrites B's entry (same revision), then deletes B's lock", zh: "A 覆盖 B 的条目（相同修订号），然后删除 B 的锁" }, correct: false, why: { en: "The ownership check runs before the fence check in rc-populate.", zh: "rc-populate 中所有权检查先于栅栏检查执行。" } },
        { id: "b", text: { en: "A's populate returns LOCK_NOT_OWNED and writes nothing; its unlock returns 0; total 2 loads", zh: "A 的 populate 返回 LOCK_NOT_OWNED 且不写入；unlock 返回 0；总共 2 次回源" }, correct: true, why: { en: "Exactly the C10 / integration test outcome.", zh: "正是 C10 / 集成测试的结果。" } },
        { id: "c", text: { en: "B's populate fails because A still holds the token", zh: "B 的 populate 失败，因为 A 仍持有令牌" }, correct: false, why: { en: "Holding a token proves nothing after expiry; the lock key now holds B's token.", zh: "过期后持有令牌什么都证明不了；锁 Key 现在保存的是 B 的令牌。" } },
      ],
      hints: [{ en: "What value does the lock key contain when A wakes up?", zh: "A 醒来时锁 Key 里是什么值？" }],
      explanation: { en: "Lease semantics: ownership is decided by the current key value at the moment of each atomic action.", zh: "租约语义：所有权由每次原子操作时 Key 的当前值决定。" },
      refs: ["m10.populate-lua", "m09.unlock-lua"],
      testIds: ["EventDetailCacheIntegrationTests#whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease"],
    },
    {
      id: "q.m09.lock-interview", category: "distributed-locks", difficulty: "l5", format: "open", lessonId: "m09-distributed-lock-lease",
      prompt: { en: "Interview: “What happens when a distributed lock lease expires while the holder is still working? Why is your lock a lease and not ownership?”", zh: "面试：“持有者仍在工作时分布式锁租约过期，会发生什么？为什么说你的锁是租约而不是所有权？”" },
      hints: [{ en: "Timeline, then the three protections, then what correctness really depends on.", zh: "先画时间线，再讲三重保护，最后讲正确性真正依赖什么。" }],
      explanation: { en: "The L5 answer separates efficiency locks from correctness and names fencing.", zh: "L5 级回答会区分效率型锁与正确性，并点出栅栏。" },
      rubric: [
        { en: "Lock = key with a timer; Redis cannot see whether the holder is alive", zh: "锁 = 带计时器的 Key；Redis 看不到持有者是否存活" },
        { en: "Pause (GC, freeze, partition) > lease → successor acquires → duplicate work", zh: "暂停（GC、冻结、分区）> 租约 → 后继者获取 → 重复工作" },
        { en: "Random token per acquisition; ownership checked atomically at write (LOCK_NOT_OWNED) and release (compare-and-delete)", zh: "每次获取随机令牌；写入（LOCK_NOT_OWNED）与释放（比较后删除）时原子检查所有权" },
        { en: "No renewal (no Redisson); duplicate bounded: C10 = 2 loads", zh: "无续租（无 Redisson）；重复有界：C10 = 2 次回源" },
        { en: "Correctness from the version fence, not the lock (lock = efficiency)", zh: "正确性来自版本栅栏，而不是锁（锁 = 效率）" },
      ],
      commonMistakes: [{ en: "Claiming a watchdog/renewal makes the lock safe", zh: "声称看门狗/续租让锁变安全" }, { en: "Saying the lock guarantees exactly-once loading", zh: "说锁保证恰好一次加载" }],
      modelAnswer: {
        en: "“A Redis lock is just a key with a TTL, and Redis can't know if I'm alive. If I stall past five seconds — a GC pause, a frozen container — the key expires and another replica takes the lock and rebuilds. When I wake up I still think I own it, so every action has to re-check ownership atomically: our populate script compares the lock value with my token in the same script as the write and returns LOCK_NOT_OWNED, and release is compare-and-delete. The cost is a duplicate load — C10 measured exactly two. And the lock is only an efficiency tool; what keeps the cache correct is the revision fence, because even a legitimate holder could be writing an old version.”",
        zh: "Redis 锁只是带 TTL 的 Key，Redis 不知道我是否活着。如果我停顿超过 5 秒——GC 暂停、容器冻结——Key 过期，另一个副本拿锁重建。我醒来时仍以为自己持有，所以每个动作都必须原子地重新检查所有权：写入脚本在同一脚本内把锁的值与我的令牌比较，返回 LOCK_NOT_OWNED；释放是比较后删除。代价是一次重复回源——C10 测得恰好两次。锁只是效率工具；让缓存正确的是修订栅栏，因为即使合法持有者也可能在写旧版本。",
      },
      followUps: [{ en: "Would Redisson's watchdog fix it?", zh: "Redisson 的看门狗能解决吗？" }, { en: "What is a fencing token and how is yours different?", zh: "什么是 fencing token？你们的有何不同？" }],
      refs: ["m09.lock-acquire-release", "m09.unlock-lua", "m10.populate-lua"],
    },
    {
      id: "q.m09.bulkhead-predict", category: "caching", difficulty: "intermediate", format: "predict", lessonId: "m09-bounded-wait-bulkhead",
      prompt: { en: "`origin.max-concurrent = 8`, `acquire-timeout = 3 s`. Eight origin loads are each stuck on a slow query. A ninth cold read arrives. What does the client receive, and does PostgreSQL see a ninth query?", zh: "`origin.max-concurrent = 8`，`acquire-timeout = 3 s`。8 个回源都卡在慢查询上。第 9 个冷读到达。客户端收到什么？PostgreSQL 会看到第 9 条查询吗？" },
      options: [
        { id: "a", text: { en: "It waits for a Hikari connection up to 30 s, then 500", zh: "它等待 Hikari 连接最长 30 秒，然后 500" }, correct: false, why: { en: "It never reaches Hikari without a permit.", zh: "没有许可就到不了 Hikari。" } },
        { id: "b", text: { en: "After ~3 s: 503, Retry-After 2, EVENT_READ_UNAVAILABLE; no ninth query", zh: "约 3 秒后：503、Retry-After 2、EVENT_READ_UNAVAILABLE；没有第 9 条查询" }, correct: true, why: { en: "`tryAcquire(3 s)` fails → `CacheOriginSaturatedException` → handler.", zh: "`tryAcquire(3 s)` 失败 → `CacheOriginSaturatedException` → 处理器。" } },
        { id: "c", text: { en: "A 404 cached as negative", zh: "被负缓存的 404" }, correct: false, why: { en: "Refusals are never negative entries.", zh: "拒绝永远不会成为负缓存。" } },
      ],
      hints: [{ en: "The permit is taken before the statement.", zh: "许可在语句之前获取。" }],
      explanation: { en: "The bulkhead converts overload into an explicit, retryable refusal before touching the database.", zh: "隔板在接触数据库之前，把过载转换为明确、可重试的拒绝。" },
      refs: ["m09.bulkhead", "m09.saturated-handler"],
      testIds: ["ReadCacheSaturationApiTests#aSaturatedOriginIsAnExplicit503AndRecoversWhenThePermitIsFree"],
    },
    {
      id: "q.m09.waits-decision", category: "caching", difficulty: "l4", format: "decision", lessonId: "m09-bounded-wait-bulkhead",
      prompt: { en: "A teammate proposes raising `origin.max-concurrent` from 8 to 20 “to reduce 503s during floods”. The Hikari pool is 10. What is the best response?", zh: "同事提议把 `origin.max-concurrent` 从 8 提到 20，“以减少洪泛时的 503”。Hikari 连接池是 10。最佳回应是什么？" },
      options: [
        { id: "a", text: { en: "Accept: more permits, more throughput", zh: "接受：许可越多，吞吐越高" }, correct: false, why: { en: "Permits beyond the pool size just queue on Hikari and can take every connection from registration.", zh: "超过连接池大小的许可只会在 Hikari 上排队，并可能夺走报名的所有连接。" } },
        { id: "b", text: { en: "Reject: the bulkhead must stay below the shared pool so registration keeps connections; address floods with rate limiting instead", zh: "拒绝：隔板必须小于共享连接池，让报名保留连接；改用限流应对洪泛" }, correct: true, why: { en: "That is the documented intent and the §26.3 follow-up.", zh: "这正是文档中的设计意图和 §26.3 后续任务。" } },
        { id: "c", text: { en: "Remove the bulkhead and rely on the query timeout", zh: "移除隔板，依赖查询超时" }, correct: false, why: { en: "A 3 s query timeout does not limit concurrency.", zh: "3 秒查询超时并不限制并发。" } },
      ],
      hints: [{ en: "Who else borrows from the same pool?", zh: "还有谁从同一个池借连接？" }],
      explanation: { en: "The bulkhead's purpose is isolation of the registration write path, not throughput.", zh: "隔板的目的是隔离报名写路径，而不是吞吐。" },
      refs: ["m09.origin-class-doc"],
    },
    {
      id: "q.m09.bulkhead-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m09-bounded-wait-bulkhead",
      prompt: { en: "Interview: “Your followers wait for a leader. What stops a slow leader or a Redis outage from exhausting threads or the database?”", zh: "面试：“你们的 follower 会等待 leader。是什么防止慢 leader 或 Redis 故障耗尽线程或数据库？”" },
      hints: [{ en: "List each wait with its bound, then the bulkhead, then a gap.", zh: "列出每种等待及其上限，再讲隔板，最后讲一个缺口。" }],
      explanation: { en: "Concrete bounds plus an honest gap is what an L4/L5 answer sounds like.", zh: "具体的上限加诚实的缺口，就是 L4/L5 级回答的样子。" },
      rubric: [
        { en: "Local follower 5 s → RebuildWaitTimeoutException → one fallback", zh: "本地 follower 5 秒 → RebuildWaitTimeoutException → 一次兜底" },
        { en: "Lock follower 2 s, jittered 15–60 ms polling, retries tryLock", zh: "锁 follower 2 秒，15–60 毫秒抖动轮询，重试 tryLock" },
        { en: "Redis 300 ms + breaker", zh: "Redis 300 毫秒 + 断路器" },
        { en: "Semaphore(8) < pool 10, tryAcquire 3 s → 503 Retry-After 2", zh: "Semaphore(8) < 连接池 10，tryAcquire 3 秒 → 503 Retry-After 2" },
        { en: "Gap: Hikari 30 s connection timeout not aligned", zh: "缺口：Hikari 30 秒连接超时未对齐" },
      ],
      modelAnswer: {
        en: "“Every wait is bounded. Local followers wait five seconds on the leader's future, then do one fallback load. Followers on another replica poll Redis for two seconds with random fifteen-to-sixty-millisecond sleeps, retrying the lock, then fall back once. Redis calls time out at three hundred milliseconds with a breaker. And every database load — leader or fallback — needs one of eight semaphore permits, below our ten-connection pool, or it gets a 503 with Retry-After after three seconds. One honest gap: Hikari's connection timeout is still thirty seconds, so the budgets aren't fully aligned.”",
        zh: "每种等待都有上限。本地 follower 在 leader 的 future 上等 5 秒，然后兜底回源一次。其他副本的 follower 以 15–60 毫秒随机睡眠轮询 Redis 2 秒并重试加锁，然后兜底一次。Redis 调用 300 毫秒超时并有断路器。每次数据库回源——leader 或兜底——都需要 8 个信号量许可之一（小于 10 连接的池），否则 3 秒后返回 503 + Retry-After。诚实的缺口：Hikari 连接超时仍是 30 秒，预算未完全对齐。",
      },
      followUps: [{ en: "Is the bulkhead fair? Does it matter?", zh: "隔板是公平的吗？这重要吗？" }],
      refs: ["m09.bulkhead", "m09.sleep-jitter"],
    },
    {
      id: "q.m09.evidence-multi", category: "performance", difficulty: "intermediate", format: "multi", lessonId: "m09-singleflight-evidence",
      prompt: { en: "Which statements are supported by the recorded C04/C05 runs? (Select all.)", zh: "哪些说法得到录制的 C04/C05 运行支持？（多选）" },
      options: [
        { id: "a", text: { en: "200 readers, uncached: 200 metadata loads (plus 200 seat loads)", zh: "200 个读者、无缓存：200 次元数据回源（另加 200 次座位数加载）" }, correct: true, why: { en: "`…-220120-c04-0969`: 200 + 200, DB counted 412 scans.", zh: "`…-220120-c04-0969`：200 + 200，数据库统计 412 次扫描。" } },
        { id: "b", text: { en: "Full single-flight: 1 metadata load across two replicas", zh: "完整 single-flight：两个副本合计 1 次元数据回源" }, correct: true, why: { en: "`…-220507-c04-2a54`, `…-202628-c04-3a1a`, C05 runs.", zh: "`…-220507-c04-2a54`、`…-202628-c04-3a1a`、C05 运行。" } },
        { id: "c", text: { en: "Full single-flight consistently lowered P95 versus local-only", zh: "完整 single-flight 相比仅本地始终降低了 P95" }, correct: false, why: { en: "Final run: full 38.9 ms vs local 22.0 ms.", zh: "最终运行：完整 38.9 毫秒 vs 本地 22.0 毫秒。" } },
        { id: "d", text: { en: "Local-only single-flight: 1 load per replica", zh: "仅本地 single-flight：每副本 1 次回源" }, correct: true, why: { en: "Two-replica B2: 1 + 1.", zh: "双副本 B2：1 + 1。" } },
      ],
      hints: [{ en: "Counts reproduce; latency does not.", zh: "次数可复现；延迟不可复现。" }],
      explanation: { en: "Robust: load counts. Noisy: percentiles.", zh: "稳健：回源次数。有噪声：百分位。" },
    },
    {
      id: "q.m09.two-replica-predict", category: "performance", difficulty: "intermediate", format: "single", lessonId: "m09-singleflight-evidence",
      prompt: { en: "In run `20261130-220507-c04-2a54` (200 readers, 2 replicas), B1 (no coalescing) recorded 65 metadata loads while the single-replica final run recorded 23. What is the most defensible reading?", zh: "在运行 `20261130-220507-c04-2a54`（200 个读者、2 个副本）中，B1（无合并）记录了 65 次元数据回源，而单副本最终运行记录了 23 次。最站得住脚的解读是什么？" },
      options: [
        { id: "a", text: { en: "Two replicas always triple the herd", zh: "两个副本总会让踩踏变成三倍" }, correct: false, why: { en: "The other two-replica run had 14. One run cannot establish a ratio.", zh: "另一次双副本运行是 14 次。一次运行无法确立比例。" } },
        { id: "b", text: { en: "Uncoordinated herd size depends on timing and varies run to run (14–65); only coordinated configurations give stable counts", zh: "无协调踩踏的规模取决于时序，在运行间变化（14–65）；只有协调配置才给出稳定次数" }, correct: true, why: { en: "B1 is a timing-dependent baseline; B2/C are deterministic.", zh: "B1 是依赖时序的基线；B2/C 是确定性的。" } },
        { id: "c", text: { en: "Redis was misconfigured in that run", zh: "那次运行 Redis 配置错误" }, correct: false, why: { en: "Every invariant passed; no evidence of misconfiguration.", zh: "所有不变量通过；没有配置错误的证据。" } },
      ],
      hints: [{ en: "Look at the spread of B1 across all runs.", zh: "看 B1 在所有运行中的分布。" }],
      explanation: { en: "Report the range, not a ratio.", zh: "报告范围，而不是比例。" },
    },
    {
      id: "q.m09.evidence-interview", category: "project", difficulty: "l5", format: "open", lessonId: "m09-singleflight-evidence",
      prompt: { en: "Interview: “You say single-flight reduced database load. Show me the evidence, and tell me what it doesn't prove.”", zh: "面试：“你说 single-flight 降低了数据库负载。给我看证据，并告诉我它不能证明什么。”" },
      hints: [{ en: "Four configurations, two replicas, database cross-check, latency caveat, inconclusive runs.", zh: "四种配置、两个副本、数据库交叉核对、延迟警示、不确定的运行。" }],
      explanation: { en: "Evidence-driven answers name runs and limits.", zh: "以证据为基础的回答会点出具体运行和局限。" },
      rubric: [
        { en: "A/B1/B2/C = 200/23/1/1 at 200 readers (final build)", zh: "200 个读者（最终构建）：A/B1/B2/C = 200/23/1/1" },
        { en: "Two replicas: B2 = 2, C = 1; C05 = 1 at 200 and 500", zh: "两个副本：B2 = 2、C = 1；C05 在 200 和 500 读者时为 1" },
        { en: "Database-side pg_stat cross-check (412 scans for 400 statements)", zh: "数据库侧 pg_stat 交叉核对（400 条语句对应 412 次扫描）" },
        { en: "Latency not claimed (rankings flipped); single laptop", zh: "不声明延迟（排名翻转）；单台笔记本" },
        { en: "Latest C04 runs INCONCLUSIVE on DB cross-check; integration test as deterministic proof", zh: "最新 C04 运行数据库核对为 INCONCLUSIVE；集成测试作为确定性证明" },
      ],
      modelAnswer: {
        en: "“We had four configurations in the lab. At two hundred concurrent readers on the final build: uncached two hundred metadata loads, caching without coalescing twenty-three, local single-flight one, full one. With two replicas, local-only gives two — one per JVM — and the full configuration gives one; the multi-instance scenario confirmed one at two hundred and five hundred readers. PostgreSQL's own scan counter matched the uncached run. What it doesn't prove: latency — the rankings flipped between runs — or production scale, since it's one laptop. And the latest two runs are recorded inconclusive because the database's background scans rose; the application numbers were the same.”",
        zh: "实验有四种配置。最终构建、200 个并发读者：无缓存 200 次元数据回源、有缓存无合并 23、本地 single-flight 1、完整 1。两个副本时，仅本地为 2（每 JVM 一次），完整为 1；多实例场景在 200 和 500 读者时确认为 1。PostgreSQL 自己的扫描计数与无缓存运行吻合。不能证明的：延迟——排名在运行间翻转——以及生产规模，因为只有一台笔记本。最近两次运行因数据库背景扫描升高被记录为不确定；应用侧数字相同。",
      },
      followUps: [{ en: "How did the lab make sure the readers were really concurrent?", zh: "实验如何确保读者真的是并发的？" }],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m09.lease-expires", topic: "distributed-locks", front: { en: "What happens when a distributed lock lease expires?", zh: "分布式锁租约过期时会发生什么？" }, back: { en: "The key disappears and the lock is free, whatever the holder believes. Another caller can acquire and do the same work (a duplicate). The old holder must re-check ownership atomically at write (LOCK_NOT_OWNED) and release (compare-and-delete). C10: 2 loads total, no invalid state.", zh: "Key 消失，锁变为空闲，不管持有者怎么认为。另一个调用者可以获取并做同样的工作（重复）。旧持有者必须在写入（LOCK_NOT_OWNED）和释放（比较后删除）时原子地重新检查所有权。C10：共 2 次回源，无非法状态。" }, ref: "m09.rebuild-with-lock", terms: ["lease", "ownership token"] },
    { id: "fc.m09.putifabsent", topic: "java-concurrency", front: { en: "Which call elects the single-flight leader?", zh: "哪个调用选出 single-flight 的 leader？" }, back: { en: "`inflight.putIfAbsent(key, mine)` — atomic per key; the caller that sees null leads.", zh: "`inflight.putIfAbsent(key, mine)`——按 Key 原子；看到 null 的调用者领头。" }, ref: "m09.single-flight" },
    { id: "fc.m09.finally-remove", topic: "java-concurrency", front: { en: "Why `finally { inflight.remove(key, mine); }`?", zh: "为什么是 `finally { inflight.remove(key, mine); }`？" }, back: { en: "Runs after success and failure (no poisoning); two-argument form removes only this leader's entry.", zh: "成功和失败后都执行（不污染）；两参数形式只删除本 leader 的条目。" }, ref: "m09.single-flight" },
    { id: "fc.m09.follower-timeout", topic: "java-concurrency", front: { en: "What does a follower timeout do to the shared rebuild?", zh: "follower 超时对共享重建有何影响？" }, back: { en: "Nothing. Only that follower throws RebuildWaitTimeoutException and falls back once through the bulkhead; the future is never cancelled.", zh: "没有影响。只有该 follower 抛出 RebuildWaitTimeoutException 并经隔板兜底一次；future 永不取消。" }, ref: "m09.wait-timeout-exception" },
    { id: "fc.m09.compare-delete", topic: "distributed-locks", front: { en: "What does rc-unlock.lua do and why not DEL?", zh: "rc-unlock.lua 做什么？为什么不用 DEL？" }, back: { en: "`if GET(lock) == token then DEL`. A plain DEL by an expired owner would delete the successor's lock.", zh: "`if GET(lock) == token then DEL`。过期持有者的普通 DEL 会删掉后继者的锁。" }, ref: "m09.unlock-lua", terms: ["compare-and-delete"] },
    { id: "fc.m09.bulkhead", topic: "caching", front: { en: "Bulkhead numbers and response?", zh: "隔板的数字与响应？" }, back: { en: "Semaphore(8) per JVM (< Hikari 10), tryAcquire 3 s; refusal → 503 EVENT_READ_UNAVAILABLE, Retry-After 2; no statement sent.", zh: "每 JVM Semaphore(8)（< Hikari 10），tryAcquire 3 秒；拒绝 → 503 EVENT_READ_UNAVAILABLE、Retry-After 2；不发送语句。" }, ref: "m09.bulkhead" },
    { id: "fc.m09.waits", topic: "caching", front: { en: "The bounded waits of the read path?", zh: "读路径的有界等待有哪些？" }, back: { en: "Local follower 5 s; lock follower 2 s with 15–60 ms jittered polls; Redis command 300 ms; permit 3 s; query 3 s; stale retries 2.", zh: "本地 follower 5 秒；锁 follower 2 秒（15–60 毫秒抖动轮询）；Redis 命令 300 毫秒；许可 3 秒；查询 3 秒；陈旧重试 2 次。" }, ref: "m09.props-lock-origin" },
    { id: "fc.m09.evidence", topic: "performance", front: { en: "C04 final-build 200-reader metadata loads?", zh: "C04 最终构建 200 读者的元数据回源次数？" }, back: { en: "Uncached 200, no coalescing 23, local 1, full 1. Two replicas: local 2, full 1. Latency not claimed.", zh: "无缓存 200、无合并 23、本地 1、完整 1。两个副本：本地 2、完整 1。不声明延迟。" } },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.cache-stampede", en: "Cache stampede (thundering herd)", zh: "缓存踩踏（惊群）", definition: { en: "Many concurrent requests miss the same key and all load the origin at once.", zh: "大量并发请求在同一 Key 上未命中，并同时回源。" }, projectExample: { en: "C04 B1: 200 readers → 23 PostgreSQL loads without coalescing.", zh: "C04 B1：无合并时 200 个读者 → 23 次 PostgreSQL 回源。" }, lessonIds: ["m09-cache-stampede"] },
    { id: "g.single-flight", en: "Single-flight (request coalescing)", zh: "Single-flight（请求合并）", definition: { en: "Concurrent requests for the same key share one in-flight computation: one leader executes, followers wait for its result.", zh: "同一 Key 的并发请求共享一次在途计算：一个 leader 执行，follower 等待其结果。" }, projectExample: { en: "LocalSingleFlight (ConcurrentHashMap + CompletableFuture); distributed via the Redis rebuild lock.", zh: "LocalSingleFlight（ConcurrentHashMap + CompletableFuture）；分布式部分通过 Redis 重建锁。" }, lessonIds: ["m09-local-single-flight", "m09-cache-stampede"] },
    { id: "g.lease-lock", en: "Lease (time-bounded lock)", zh: "租约（有时限的锁）", definition: { en: "A lock that expires after a fixed time whether or not the holder is finished; ownership is never permanent.", zh: "无论持有者是否完成，都会在固定时间后过期的锁；所有权从不是永久的。" }, projectExample: { en: "SET NX PX with lock.lease = 5 s; no renewal.", zh: "SET NX PX，lock.lease = 5 秒；不续租。" }, pronunciation: "LEESS", lessonIds: ["m09-distributed-lock-lease"] },
    { id: "g.ownership-token", en: "Lock ownership token", zh: "锁所有权令牌", definition: { en: "A unique random value stored in the lock key so the holder can prove it owns *this* lease when it releases or writes.", zh: "存储在锁 Key 中的唯一随机值，让持有者在释放或写入时证明自己拥有*这一个*租约。" }, projectExample: { en: "UUID.randomUUID() in RedisReadCache.tryLock; checked by rc-unlock.lua and rc-populate.lua.", zh: "RedisReadCache.tryLock 中的 UUID.randomUUID()；由 rc-unlock.lua 和 rc-populate.lua 检查。" }, lessonIds: ["m09-distributed-lock-lease"] },
    { id: "g.compare-and-delete", en: "Compare-and-delete", zh: "比较后删除", definition: { en: "Delete a key only if its value still equals an expected value, atomically.", zh: "仅当 Key 的值仍等于期望值时才删除，整体原子。" }, projectExample: { en: "rc-unlock.lua: if GET == token then DEL.", zh: "rc-unlock.lua：if GET == token then DEL。" }, lessonIds: ["m09-distributed-lock-lease"] },
    { id: "g.m09-bulkhead", en: "Bulkhead (origin load limiter)", zh: "隔板（回源限流器）", definition: { en: "A fixed number of permits that isolates one kind of work so it cannot consume a shared resource completely.", zh: "固定数量的许可，用来隔离某类工作，使其无法耗尽共享资源。" }, projectExample: { en: "EventOriginLoader: Semaphore(8) < Hikari pool 10, tryAcquire 3 s, then 503.", zh: "EventOriginLoader：Semaphore(8) < Hikari 连接池 10，tryAcquire 3 秒，之后 503。" }, pronunciation: "BULK-hed", lessonIds: ["m09-bounded-wait-bulkhead"] },
  ],
}

export default bundle
