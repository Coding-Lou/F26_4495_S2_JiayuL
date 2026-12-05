import type { ContentBundle } from "../schema"

/**
 * Module 08 — Multi-layer cache.
 * Evidence: activity-service readcache/*, rc-*.lua, V4 migration, readcache tests,
 * docs/MULTI_LAYER_CACHE_DESIGN.md, perf-lab/recorded C01, C02, C03, C08, C09, C12.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m08-why-cache
    {
      id: "m08-why-cache",
      moduleId: "m08",
      order: 10,
      title: { en: "Why the database becomes the bottleneck, and what cache-aside is", zh: "为什么数据库会成为瓶颈，以及什么是 Cache-aside" },
      depth: "concept",
      estMinutes: 30,
      prereqs: ["m04-modeling-constraints-indexes"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Registration for a popular Group Event opens at 10:00. The write path is already protected by Redis Lua admission (Module 05). But at 09:59 **thousands of people keep refreshing the same event detail page** (`GET /api/group-events/{id}`). Every refresh asks PostgreSQL for the same row.\n\nThe row barely changes — title, time, capacity and status are fixed once the event is created. So why is this a problem?\n\n- activity-service has **one HikariCP pool of 10 connections**, and the **registration consumer writes through the same pool**. If read-only detail requests occupy the connections, the registration transactions wait.\n- Every read repeats identical work: parse, plan, scan, serialise — for data that did not change.\n- When a cached copy expires at the wrong moment, all readers hit the database at once (a *stampede*, Module 09).",
        zh: "热门 Group Event 的报名在 10:00 开放。写路径已经由 Redis Lua 准入保护（模块 05）。但在 09:59，**成千上万的人不停刷新同一个活动详情页**（`GET /api/group-events/{id}`），每次刷新都去 PostgreSQL 读同一行。\n\n这一行几乎不变——活动创建后，标题、时间、容量和状态都固定了。那问题在哪？\n\n- activity-service 只有**一个 10 连接的 HikariCP 连接池**，而**报名消费者也通过同一个池写库**。只读的详情请求占满连接，报名事务就得等待。\n- 每次读都在重复同样的工作：解析、计划、扫描、序列化——而数据根本没变。\n- 缓存副本在错误的时刻过期，所有读者会同时打到数据库（*缓存击穿/踩踏*，模块 09）。",
      },
      prerequisiteKnowledge: {
        en: "You should know what a connection pool is (a fixed number of open database connections shared by all threads) and that a SQL query costs CPU, I/O and a connection for its whole duration.",
        zh: "你需要知道什么是连接池（所有线程共享的固定数量数据库连接），以及一次 SQL 查询在执行期间会占用 CPU、I/O 和一个连接。",
      },
      naive: {
        explanation: {
          en: "The simplest read is a JPA `findById` on every request. Correct, but each call borrows a pooled connection. Under a refresh storm the pool becomes the queue.",
          zh: "最简单的读法是每次请求都调用 JPA `findById`。结果正确，但每次调用都要借一个连接。刷新风暴下，连接池本身就变成了排队点。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Uncached read (what the service does when the cache is disabled)", zh: "无缓存读取（关闭缓存时服务的行为）" },
          code: `// GroupEventQueryService#get with activity.read-cache.enabled=false (simplified)
return events.findById(eventId)                  // one pooled connection per read
        .map(GroupEventDetail::from)
        .orElseThrow(EventNotFoundException::new);`,
        },
      },
      solution: {
        en: "**Cache-aside** (also called lazy loading): the application, not the database, owns the cache.\n\n1. Read the cache. **Hit** → return.\n2. **Miss** → load from the database (the *origin*), put the value in the cache, return it.\n3. On a write, the database is updated and the cached copy is **invalidated** (deleted or marked stale) so the next reader reloads it.\n\nThe cache is a *copy*. The database remains the **source of truth**. A cache never makes data more correct; it makes repeated reads cheaper, at the price of possible staleness.\n\n**Hit ratio** measures how well it works, but define the denominator. The design doc (§16) uses two:\n- *Conditional hit ratio per layer* = hits / (hits + misses) counted only for requests that reached that layer (L2 only sees L1 misses).\n- *End-to-end effective ratio* = 1 − origin reads / all logical reads (coalesced followers count as “did not go to the origin”).\n\nWhy not Spring's `@Cacheable`? The design doc answers it directly: it gives **no single-flight, no version fence and no handling of out-of-order invalidations** — the three problems the rest of Modules 08–10 solve.",
        zh: "**Cache-aside**（旁路缓存，也叫懒加载）：由应用而不是数据库来管理缓存。\n\n1. 先读缓存。**命中（Hit）** → 直接返回。\n2. **未命中（Miss）** → 从数据库（*源，origin*）加载，写入缓存，再返回。\n3. 写操作时更新数据库，并让缓存副本**失效（Invalidate）**（删除或标记过期），下一个读者重新加载。\n\n缓存只是*副本*，数据库仍是**权威数据源（Source of truth）**。缓存不会让数据更正确，只会让重复读取更便宜，代价是可能读到旧数据。\n\n**命中率（Hit ratio）**衡量效果，但一定要说清分母。设计文档（§16）用了两种：\n- *每层条件命中率* = 命中 / (命中 + 未命中)，只统计到达该层的请求（L2 只看到 L1 的未命中）。\n- *端到端有效命中率* = 1 − 回源次数 / 全部逻辑读（被合并的 follower 算作“没有回源”）。\n\n为什么不用 Spring 的 `@Cacheable`？设计文档直接回答：它**没有 single-flight、没有版本栅栏、也不处理乱序失效**——这正是模块 08–10 要解决的三个问题。",
      },
      solutionMermaid: `flowchart LR
  R[Read request] --> C{Cache hit?}
  C -->|yes| OUT[Return cached copy]
  C -->|no| DB[(PostgreSQL origin)]
  DB --> P[Put copy in cache]
  P --> OUT
  W[Write] --> DB2[(PostgreSQL commit)]
  DB2 --> INV[Invalidate cached copy]`,
      sourceRefs: [
        {
          ref: "m08.query-service-get",
          note: {
            en: "The integration point. With the cache disabled it is exactly the naive `findById`. With it enabled, metadata comes from `detailCache` and `registeredCount` from `seatCache` — the HTTP response shape is unchanged. Note the Javadoc: *a cache hit touches no connection*.",
            zh: "集成点。关闭缓存时就是朴素的 `findById`；开启后，元数据来自 `detailCache`，`registeredCount` 来自 `seatCache`——HTTP 响应结构不变。注意 Javadoc：*缓存命中不占用任何连接*。",
          },
        },
      ],
      tradeoffs: [
        { option: { en: "No cache", zh: "不加缓存" }, pros: { en: "Always fresh, nothing to invalidate.", zh: "永远最新，不用失效。" }, cons: { en: "Read storms compete with registration writes for the same 10 connections.", zh: "读风暴与报名写入争抢同样的 10 个连接。" } },
        { option: { en: "Cache-aside (chosen)", zh: "Cache-aside（本项目方案）" }, pros: { en: "Simple, the database stays authoritative, works with any store.", zh: "简单、数据库仍是权威、适用于任何存储。" }, cons: { en: "Staleness windows, stampedes on misses, and invalidation becomes your job.", zh: "存在陈旧窗口、未命中时的踩踏，失效逻辑由你负责。" } },
        { option: { en: "Read replica", zh: "只读副本" }, pros: { en: "No application cache code.", zh: "不需要应用层缓存代码。" }, cons: { en: "Still a query per read, plus replication lag; not used in this project.", zh: "每次读仍是一次查询，还有复制延迟；本项目未采用。" } },
      ],
      recall: [
        { prompt: { en: "Why is a read hot spot dangerous for *registration* in this service?", zh: "为什么读热点对本服务的*报名*有危险？" }, answer: { en: "Detail reads and the registration consumer share one HikariCP pool (10 connections). Read storms can occupy the connections that registration transactions need.", zh: "详情读取与报名消费者共享一个 HikariCP 连接池（10 个连接）。读风暴会占满报名事务需要的连接。" } },
        { prompt: { en: "State the two hit-ratio denominators the project distinguishes.", zh: "说出项目区分的两种命中率分母。" }, answer: { en: "Per-layer conditional ratio (hits / requests that reached that layer) and end-to-end effective ratio (1 − origin reads / all logical reads).", zh: "每层条件命中率（命中 / 到达该层的请求）与端到端有效命中率（1 − 回源次数 / 全部逻辑读）。" } },
      ],
      quizIds: ["q.m08.why-cache-pool", "q.m08.hit-ratio-denominator"],
      summary: {
        keyPoints: [
          { en: "The database is the source of truth; a cache is a cheaper, possibly stale copy.", zh: "数据库是权威数据源；缓存是更便宜、可能陈旧的副本。" },
          { en: "Here the danger of read storms is pool starvation of the registration write path.", zh: "这里读风暴的危险在于饿死报名写路径的连接池。" },
          { en: "Always state the hit-ratio denominator.", zh: "永远说清命中率的分母。" },
        ],
        misconceptions: [
          { en: "“Caching makes the system more correct.” — It makes reads cheaper and introduces staleness you must bound.", zh: "“缓存让系统更正确。”——它让读更便宜，但引入了必须限定的陈旧性。" },
          { en: "“@Cacheable is enough.” — No single-flight, no version fence, no out-of-order invalidation handling.", zh: "“@Cacheable 就够了。”——没有 single-flight、没有版本栅栏、不处理乱序失效。" },
        ],
      },
      glossary: ["g.cache-aside", "g.m08-hit-ratio"],
      experiments: ["C09"],
    },

    // ------------------------------------------------------------------ m08-four-layer-read-path
    {
      id: "m08-four-layer-read-path",
      moduleId: "m08",
      order: 20,
      title: { en: "The four-layer read path: three caches and one authority", zh: "四层读路径：三层缓存 + 一个权威数据库" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m08-why-cache"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Two activity-service replicas serve the event detail page. Each replica should answer most reads from memory, the replicas should share work so that one replica's database load helps the other, and **nothing in the cache may ever decide whether a user can register**. How many layers do we need, and what does each one buy?",
        zh: "两个 activity-service 副本提供活动详情页。每个副本应尽量从内存回答读请求；副本之间应共享成果，一个副本回源的结果能被另一个复用；并且**缓存中的任何东西都绝不能决定用户能否报名**。我们需要几层？每层带来什么？",
      },
      prerequisiteKnowledge: {
        en: "Cache-aside (*Why the database becomes the bottleneck*). A JVM-local cache is a map in one process; Redis is a network service shared by all processes.",
        zh: "Cache-aside（见《为什么数据库会成为瓶颈》）。JVM 本地缓存是单个进程内的 Map；Redis 是所有进程共享的网络服务。",
      },
      naive: {
        explanation: {
          en: "A first design is one Redis cache in front of PostgreSQL. Every read then pays a network round trip, and when Redis is unavailable every read falls through to the database at once.",
          zh: "第一版设计通常是在 PostgreSQL 前放一个 Redis。这样每次读都要一次网络往返；Redis 不可用时，所有读同时落到数据库。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Single-layer cache-aside (not project code)", zh: "单层 Cache-aside（非项目代码）" },
          code: `String json = redis.opsForValue().get("event:" + id);   // network hop on EVERY read
if (json != null) return parse(json);
EventDetail e = repository.findById(id).orElseThrow();  // every miss = one query, no coordination
redis.opsForValue().set("event:" + id, toJson(e), Duration.ofMinutes(3));
return e;`,
        },
      },
      failure: {
        explanation: {
          en: "Three problems remain: (1) every hit costs a network round trip; (2) a Redis outage turns into a database storm; (3) nothing stops 200 concurrent misses from becoming 200 queries, and nothing stops a slow reader from writing an old version after an update. Modules 09 and 10 handle (3); this lesson shows how the layer structure handles (1) and (2).",
          zh: "仍有三个问题：(1) 每次命中都要网络往返；(2) Redis 故障会变成数据库风暴；(3) 没有任何机制阻止 200 个并发未命中变成 200 次查询，也没有阻止慢读者在更新后写回旧版本。模块 09、10 处理 (3)；本课讲分层结构如何处理 (1) 和 (2)。",
        },
      },
      solution: {
        en: "`EventDetailCache` implements **a four-layer read path with three caching layers and one authoritative database**:\n\n| Layer | Class | Scope | What it saves |\n|---|---|---|---|\n| **L0** request scope | `RequestScopedCache` | one HTTP request | a second read of the same resource inside one request |\n| **L1** Caffeine | `CaffeineEventCache` | one JVM | the network hop to Redis (nanoseconds instead of a round trip) |\n| **L2** Redis | `RedisReadCache` | all replicas | the database query; one replica's load warms the other |\n| **L3** PostgreSQL | `EventOriginLoader` | authoritative | — it *is* the truth |\n\nWhy “three caches + one authority” and not “four caches”: L0–L2 hold **copies** that may be missing, expired or stale and can be thrown away at any time; L3 is the only layer that is **never bypassed for correctness** and whose rows the fence and revisions are derived from. The cache is also **never consulted by admission**: Redis Lua admission and PostgreSQL guarded UPDATEs decide registration (`ReadCacheApiAndAdmissionTests`).\n\n**Read flow** (`get` → `resolveThroughLayers` → `rebuild`):\n1. L0 `memoize`; inside it, L1 lookup. Hit → done.\n2. L1 miss → join the **local single-flight** for that key (one leader per JVM, Module 09).\n3. The leader reads L2. Hit → `l1.putIfNewer` and done.\n4. L2 miss → **distributed lock**, double-check L2, load PostgreSQL, **fenced populate** of L2 (Module 10).\n5. L1 is filled only if L2 accepted the population (or Redis was unavailable) **and** the L1 watermark allows it.\n\n**Redis failure never fails a read**: `CacheRedisUnavailableException` makes the caller load PostgreSQL through the origin bulkhead instead.\n\n**Honest scope**: only `GET /api/group-events/{id}` uses the four layers. The list endpoint has a separate L1-only cache (`EventListCache`). L0 rarely hits in production because the detail endpoint reads the event once per request; the class Javadoc says so explicitly and its value is shown by focused tests (C03).",
        zh: "`EventDetailCache` 实现了**一条四层读路径：三层缓存 + 一个权威数据库**：\n\n| 层 | 类 | 作用域 | 节省了什么 |\n|---|---|---|---|\n| **L0** 请求级 | `RequestScopedCache` | 一次 HTTP 请求 | 同一请求内对同一资源的第二次读取 |\n| **L1** Caffeine | `CaffeineEventCache` | 一个 JVM | 访问 Redis 的网络往返（纳秒级而非一次往返） |\n| **L2** Redis | `RedisReadCache` | 所有副本 | 数据库查询；一个副本回源后，另一个副本可直接复用 |\n| **L3** PostgreSQL | `EventOriginLoader` | 权威 | ——它*就是*真相 |\n\n为什么说“三层缓存 + 一个权威”，而不是“四层缓存”：L0–L2 保存的是**副本**，可能缺失、过期或陈旧，随时可丢弃；L3 是唯一**为了正确性永远不能绕过**的层，栅栏和修订号都从它的行派生。缓存也**从不被准入逻辑读取**：报名由 Redis Lua 准入和 PostgreSQL 条件 UPDATE 决定（`ReadCacheApiAndAdmissionTests`）。\n\n**读流程**（`get` → `resolveThroughLayers` → `rebuild`）：\n1. L0 `memoize`；其内部查 L1。命中 → 结束。\n2. L1 未命中 → 加入该 Key 的**本地 single-flight**（每个 JVM 一个 leader，模块 09）。\n3. leader 读 L2。命中 → `l1.putIfNewer` 并结束。\n4. L2 未命中 → **分布式锁**、锁内再次检查 L2、加载 PostgreSQL、对 L2 做**栅栏写入**（模块 10）。\n5. 只有当 L2 接受了写入（或 Redis 不可用）**且** L1 水位线允许时，才填充 L1。\n\n**Redis 故障绝不会让读失败**：`CacheRedisUnavailableException` 会让调用方改为经过源头隔板（bulkhead）读取 PostgreSQL。\n\n**诚实的范围说明**：只有 `GET /api/group-events/{id}` 走四层。列表接口有单独的、仅 L1 的缓存（`EventListCache`）。生产中 L0 很少命中，因为详情接口每个请求只读一次活动；类的 Javadoc 明确写了这一点，其价值由专门的测试证明（C03）。",
      },
      solutionMermaid: `flowchart LR
  C[GET /api/group-events/id] --> L0[L0 RequestScopedCache]
  L0 -->|miss| L1[L1 CaffeineEventCache]
  L1 -->|miss| SF[LocalSingleFlight leader]
  SF --> L2[L2 RedisReadCache]
  L2 -->|hit| FILL[l1.putIfNewer]
  L2 -->|miss| LK[SET NX PX lock + double check]
  LK --> L3[(L3 PostgreSQL via EventOriginLoader)]
  L3 --> F{rc-populate.lua fence}
  F -->|STORED| FILL
  F -.->|STALE_VERSION: L1 not filled| RETRY[bounded retry]
  L2 -.->|Redis unavailable| L3`,
      sourceRefs: [
        {
          ref: "m08.detail-class-doc",
          note: { en: "The class Javadoc is the contract: the ASCII path `L0 → L1 → L2 → L3 (authoritative)`, the six read steps, and the last sentence — nothing here admits, refuses or compensates a registration.", zh: "类 Javadoc 就是契约：ASCII 路径 `L0 → L1 → L2 → L3 (authoritative)`、六个读步骤，以及最后一句——这里的任何东西都不参与准入、拒绝或补偿。" },
        },
        {
          ref: "m08.detail-get",
          note: { en: "Entry point. `UNCACHED` is a lab-only strategy (baseline experiments). Otherwise `l0.memoize` wraps `resolveThroughLayers`; the `loaded[0]` flag tells whether L0 answered (metric source `l0`). A negative envelope becomes `Optional.empty()`, which the query service turns into 404.", zh: "入口。`UNCACHED` 是仅用于实验室的策略（基线实验）。否则 `l0.memoize` 包住 `resolveThroughLayers`；`loaded[0]` 标志表示是否由 L0 回答（指标 source 为 `l0`）。负缓存 envelope 变成 `Optional.empty()`，查询服务再把它转成 404。" },
          io: {
            input: { en: "Event id (UUID).", zh: "活动 id（UUID）。" },
            output: { en: "`Optional<EventDetailStatic>` — the cacheable metadata, without `registeredCount`.", zh: "`Optional<EventDetailStatic>`——可缓存的元数据，不含 `registeredCount`。" },
            transaction: { en: "None here. A cache hit opens no transaction and borrows no connection.", zh: "这里没有事务。缓存命中不开启事务、不借连接。" },
            failure: { en: "Redis errors are absorbed; `CacheOriginSaturatedException` (bulkhead full) propagates and becomes 503.", zh: "Redis 错误被吸收；`CacheOriginSaturatedException`（隔板已满）向上抛出并变成 503。" },
          },
        },
        {
          ref: "m08.resolve-layers",
          note: { en: "L1 hit ends the read. On a miss the caller goes through `flights.execute` (local single-flight). A follower that waited longer than `origin.local-follower-wait` (5 s) gets `RebuildWaitTimeoutException` and reads the origin once itself — through the bulkhead.", zh: "L1 命中即结束。未命中时调用方经过 `flights.execute`（本地 single-flight）。等待超过 `origin.local-follower-wait`（5 秒）的 follower 会得到 `RebuildWaitTimeoutException`，然后自己回源一次——仍经过隔板。" },
        },
        {
          ref: "m08.rebuild",
          note: { en: "The leader's loop. L2 hit → fill L1. Redis down → load without populating. `FULL` strategy → distributed lock. Then the key rule: **L1 is filled only when `populate == null` (Redis down), `populate.stored()`, or the value came from L2**. A rejected population is retried up to `origin.max-attempts` (2) and then returned *uncached*.", zh: "leader 的循环。L2 命中 → 填 L1。Redis 故障 → 只加载不写缓存。`FULL` 策略 → 分布式锁。关键规则：**只有 `populate == null`（Redis 故障）、`populate.stored()` 或值来自 L2 时才填 L1**。被拒绝的写入最多重试 `origin.max-attempts`（2）次，之后*不缓存*地返回。" },
          highlight: [172, 173, 174, 184, 185, 186],
        },
        {
          ref: "m08.request-scoped",
          note: { en: "L0 stores its map in Spring request attributes, so the container drops it at request end — no ThreadLocal of ours that could leak across pooled Tomcat threads. Exceptions are not remembered; absent results are (`ABSENT` sentinel). At most 64 entries.", zh: "L0 把 Map 存在 Spring 的请求属性中，请求结束时由容器丢弃——没有我们自己的 ThreadLocal，不会在复用的 Tomcat 线程间泄漏。异常不会被记住；“不存在”会被记住（`ABSENT` 哨兵）。最多 64 条。" },
          highlight: [47, 48, 49, 55, 63, 64, 65],
        },
      ],
      testWalkthroughIds: ["wt.m08.l0-error-not-poisoned", "EventDetailCacheIntegrationTests#aColdReadLoadsPostgresOnceAndWarmReadsNeverTouchIt", "EventDetailCacheIntegrationTests#anL1MissIsServedFromRedisWithoutPostgres", "ReadCacheApiAndAdmissionTests#aCachedOpenEventNeverLetsAnAdmissionThroughAfterTheEventWasCancelled"],
      tradeoffs: [
        { option: { en: "Redis only", zh: "只用 Redis" }, pros: { en: "One shared copy, simple invalidation.", zh: "只有一个共享副本，失效简单。" }, cons: { en: "Network hop per read; Redis outage = database storm.", zh: "每次读一次网络往返；Redis 故障 = 数据库风暴。" } },
        { option: { en: "Caffeine only", zh: "只用 Caffeine" }, pros: { en: "Fastest hits, no network.", zh: "命中最快，无网络。" }, cons: { en: "Each replica loads the database separately; cross-instance invalidation still needed.", zh: "每个副本各自回源；仍需跨实例失效。" } },
        { option: { en: "L0 + L1 + L2 + PostgreSQL (chosen)", zh: "L0 + L1 + L2 + PostgreSQL（本项目方案）" }, pros: { en: "Memory-speed hits, shared rebuilds, survives Redis outages from L1.", zh: "内存级命中、共享重建、Redis 故障时 L1 继续服务。" }, cons: { en: "Two cache layers to keep consistent (watermarks, fences, pub/sub, anti-entropy — Module 10).", zh: "需要保持两层缓存一致（水位线、栅栏、Pub/Sub、反熵——模块 10）。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis unreachable", zh: "Redis 不可达" }, whatHappens: { en: "Warm L1 entries keep being served; a cold key goes through one local leader and one bulkhead-limited origin load (`fallback.origin{reason=redis_unavailable}`), without populating L2.", zh: "L1 中的热数据继续服务；冷 Key 经过一个本地 leader 和一次受隔板限制的回源（`fallback.origin{reason=redis_unavailable}`），不写 L2。" }, recovery: { en: "After Redis returns (circuit closes after 2 s), the next miss reads L2 again. Verified by `whenRedisIsUnavailableWarmReadsStayInL1...` and lab C08.", zh: "Redis 恢复后（断路器 2 秒后关闭），下一次未命中会重新读 L2。由 `whenRedisIsUnavailableWarmReadsStayInL1...` 和实验 C08 验证。" } },
        { stage: { en: "Event cancelled, cache still says OPEN", zh: "活动已取消，但缓存仍显示 OPEN" }, whatHappens: { en: "The detail page may show OPEN for the commit-to-invalidation window. A join is still refused 409 CANCELLED, because admission never reads the read cache.", zh: "在“提交到失效”的窗口内，详情页可能仍显示 OPEN。但报名仍会被 409 CANCELLED 拒绝，因为准入从不读取读缓存。" }, recovery: { en: "The outbox relay invalidates within a few hundred milliseconds (Module 10).", zh: "Outbox relay 在几百毫秒内完成失效（模块 10）。" } },
        { stage: { en: "PostgreSQL slow or saturated", zh: "PostgreSQL 变慢或饱和" }, whatHappens: { en: "Cached reads are unaffected. Misses wait for one of 8 bulkhead permits for at most 3 s, then get 503 `EVENT_READ_UNAVAILABLE` with `Retry-After: 2`.", zh: "缓存命中不受影响。未命中最多等待 3 秒获取 8 个隔板许可之一，然后返回 503 `EVENT_READ_UNAVAILABLE` 并带 `Retry-After: 2`。" }, recovery: { en: "Clients retry; the registration path keeps its 2 spare connections.", zh: "客户端重试；报名路径保留其余 2 个连接。" } },
      ],
      recall: [
        { prompt: { en: "Explain “four-layer read path with three caching layers and one authoritative database”.", zh: "解释“四层读路径：三层缓存 + 一个权威数据库”。" }, answer: { en: "L0 (request), L1 (Caffeine, per JVM) and L2 (Redis, shared) are disposable copies; L3 PostgreSQL is the only authority, the source of revisions, and the only layer correctness depends on. Admission never reads any of the caches.", zh: "L0（请求级）、L1（Caffeine，每 JVM）和 L2（Redis，共享）都是可丢弃的副本；L3 PostgreSQL 是唯一权威、修订号的来源，也是正确性唯一依赖的层。准入从不读取任何缓存。" } },
        { prompt: { en: "When is L1 filled after a rebuild?", zh: "重建后什么时候填充 L1？" }, answer: { en: "Only if L2 accepted the population (STORED / STORED_ADVANCED), or the value came from L2, or Redis was unavailable — and the L1 watermark does not reject it.", zh: "只有当 L2 接受了写入（STORED / STORED_ADVANCED）、或值来自 L2、或 Redis 不可用时——并且 L1 水位线没有拒绝。" } },
        { prompt: { en: "Why does L0 rarely hit in production?", zh: "为什么 L0 在生产中很少命中？" }, answer: { en: "The detail endpoint reads the event once per request. L0 only helps request compositions that read the same resource twice; the team did not add an artificial second read.", zh: "详情接口每个请求只读一次活动。L0 只对同一请求内读两次同一资源的场景有用；团队没有为了制造命中而人为增加第二次读取。" } },
      ],
      quizIds: ["q.m08.layers-order", "q.m08.three-caches-one-authority", "q.m08.l0-scope", "q.m08.four-layer-interview"],
      interviewIds: ["q.m08.four-layer-interview"],
      spoken: {
        s30: "Event detail reads go through four layers: a request-scoped memo, a Caffeine cache in each JVM, a shared Redis cache, and PostgreSQL. The first three are disposable copies; PostgreSQL is the only authority, and registration never reads the cache at all.",
        s60: "We had a read hot spot on the event detail page during registration rushes, and the reads share a ten-connection pool with the registration consumer. So reads go through three caches before PostgreSQL. L0 is per request, L1 is Caffeine per JVM so hits cost no network, L2 is Redis so one replica's database load warms the other. On a miss there's local single-flight, then a Redis lock, then one PostgreSQL load and a version-fenced write into Redis. If Redis is down, reads fall back to PostgreSQL through a bulkhead. And none of this is used for admission — that's Redis Lua and guarded updates.",
        s120: "Let me frame it as three caches and one authority. L0 is a request-scoped memo in Spring's request attributes, so it can't leak across pooled threads — honestly, it rarely hits on this endpoint and I don't oversell it. L1 is Caffeine per JVM: bounded at five thousand entries, fifteen-second TTL, three seconds for negative entries. L2 is Redis, shared by the replicas, with a hundred-eighty-second TTL plus or minus twenty percent jitter, on its own connection with a three-hundred-millisecond timeout and a small circuit breaker. L3 is PostgreSQL: one projection query that returns the payload and its revision together. The read flow is: L1, then local single-flight so only one thread per JVM rebuilds, then L2, then a SET NX PX lock so only one replica loads the database, then a Lua script that writes Redis only if the revision isn't older than the fence. L1 is filled only if Redis accepted. The important design boundary is that the cache is display-only: admission uses the Redis Lua counter and PostgreSQL conditional updates, and we have a test where the cache still says OPEN but the join is refused with 409 CANCELLED.",
      },
      summary: {
        keyPoints: [
          { en: "L0 request, L1 Caffeine, L2 Redis are copies; L3 PostgreSQL is the authority.", zh: "L0 请求级、L1 Caffeine、L2 Redis 都是副本；L3 PostgreSQL 是权威。" },
          { en: "L1 is filled only after Redis accepts (or Redis is down) and the watermark allows.", zh: "只有 Redis 接受（或 Redis 故障）且水位线允许时才填 L1。" },
          { en: "Redis failure degrades to bounded origin loads, never to an error.", zh: "Redis 故障退化为受限回源，绝不变成错误。" },
          { en: "Only the detail endpoint uses all four layers; the cache never affects admission.", zh: "只有详情接口走四层；缓存从不影响准入。" },
        ],
        misconceptions: [
          { en: "“Four layers means four caches.” — Three caches plus the authoritative origin.", zh: "“四层就是四个缓存。”——三层缓存加一个权威源。" },
          { en: "“L0 makes production reads faster.” — It rarely hits on this endpoint; it is demonstrated by focused tests.", zh: "“L0 让生产读取更快。”——它在这个接口上很少命中，其作用由专门测试展示。" },
        ],
      },
      glossary: ["g.cache-aside", "g.m08-hit-ratio"],
      playgrounds: ["d-cache-stampede"],
      experiments: ["C01", "C02", "C03"],
    },

    // ------------------------------------------------------------------ m08-caffeine-l1
    {
      id: "m08-caffeine-l1",
      moduleId: "m08",
      order: 30,
      title: { en: "L1: Caffeine — size bound, variable TTL and eviction", zh: "L1：Caffeine——容量上限、可变 TTL 与淘汰" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m08-four-layer-read-path"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A JVM-local cache answers in nanoseconds, but memory is finite and anyone on the internet can request random event ids. The local cache must stay bounded, expire positive and negative answers on different schedules, be testable without sleeping 15 seconds, and never let a slow rebuild overwrite a newer value.",
        zh: "JVM 本地缓存可以纳秒级应答，但内存有限，而且互联网上任何人都能请求随机的活动 id。本地缓存必须有上限、对“存在”和“不存在”的答案使用不同的过期时间、不用睡 15 秒就能测试，还绝不能让慢重建覆盖更新的值。",
      },
      prerequisiteKnowledge: {
        en: "`ConcurrentHashMap` and its atomic `compute` (Module 02). TTL = time to live. Eviction = removing entries to respect a size bound.",
        zh: "`ConcurrentHashMap` 及其原子方法 `compute`（模块 02）。TTL = 存活时间（time to live）。淘汰（Eviction）= 为遵守容量上限而移除条目。",
      },
      naive: {
        explanation: {
          en: "A hand-rolled `ConcurrentHashMap<UUID, Event>` has no size bound and no expiry. A flood of random ids fills the heap; a deleted or changed event is served forever.",
          zh: "手写的 `ConcurrentHashMap<UUID, Event>` 没有容量上限、没有过期。大量随机 id 会撑爆堆内存；被修改的活动会被永远返回。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Unbounded local map (not project code)", zh: "无界本地 Map（非项目代码）" },
          code: `private final Map<UUID, EventDetail> cache = new ConcurrentHashMap<>();   // grows forever

EventDetail get(UUID id) {
    return cache.computeIfAbsent(id, repository::load);   // never expires, no negative TTL
}`,
        },
      },
      failure: {
        explanation: {
          en: "Memory grows with every distinct id, staleness is unbounded, and the only way to test expiry is to sleep. The project also needs a second structure next to the entries (the revision watermark) so that invalidations and populations are ordered per key.",
          zh: "内存随每个不同的 id 增长，陈旧性无上限，测试过期只能 sleep。项目还需要在条目旁边维护第二个结构（修订水位线），让失效和写入按 Key 排序。",
        },
      },
      solution: {
        en: "`CaffeineEventCache` builds two Caffeine caches:\n\n**Entries** (`Cache<UUID, CacheEnvelope>`):\n- `maximumSize(l1.max-size)` = **5000** — Caffeine evicts by its own frequency/recency policy when the bound is exceeded (`theMaximumSizeIsEnforced`).\n- `expireAfter(Expiry)` — a **variable TTL per entry**: positive envelopes live **15 s** (`l1.ttl`), negative ones **3 s** (`l1.negative-ttl`). `expireAfterRead` returns `current`, so **reads do not extend the lifetime**: an entry created at t=0 is gone at t=15 s however often it is read.\n- `recordStats()` + `CaffeineCacheMetrics.monitor(registry, entries, \"otc_event_detail_l1\")` → `cache_gets_total`, `cache_evictions_total`, `cache_size`.\n- A `Ticker` constructor parameter: tests advance a fake clock instead of sleeping (`aHitIsServedUntilTheTtlThenTheEntryIsGone`).\n- **No `refreshAfterWrite`** (design doc §3): an asynchronous refresh could complete with an old value after a newer one was written — exactly the stale-overwrite race Module 10 fights.\n\n**Watermarks** (`Cache<UUID, Long>`, `expireAfterWrite(10 min)`, max 100,000): the highest revision this JVM has seen per event. `putIfNewer` and `invalidate` both run inside `entries.asMap().compute(id, …)`, so they are totally ordered per key. Details are in *Version fencing* (Module 10); remember here that **L1 is version-aware, not just a map with a TTL**.\n\nOne hardening detail: a negative envelope (revision 0) **records no watermark**, so a flood of unknown ids cannot evict the watermarks of real events (`aNegativeEntryRecordsNoWatermarkButARealRevisionDoes`).",
        zh: "`CaffeineEventCache` 构建了两个 Caffeine 缓存：\n\n**条目缓存**（`Cache<UUID, CacheEnvelope>`）：\n- `maximumSize(l1.max-size)` = **5000**——超过上限时 Caffeine 按自身的频率/新近度策略淘汰（`theMaximumSizeIsEnforced`）。\n- `expireAfter(Expiry)`——**每个条目可变 TTL**：正向 envelope 存活 **15 秒**（`l1.ttl`），负向 **3 秒**（`l1.negative-ttl`）。`expireAfterRead` 返回 `current`，所以**读取不会延长寿命**：t=0 创建的条目在 t=15 秒消失，无论被读了多少次。\n- `recordStats()` + `CaffeineCacheMetrics.monitor(registry, entries, \"otc_event_detail_l1\")` → `cache_gets_total`、`cache_evictions_total`、`cache_size`。\n- 构造函数接收 `Ticker`：测试推进假时钟而不是 sleep（`aHitIsServedUntilTheTtlThenTheEntryIsGone`）。\n- **不用 `refreshAfterWrite`**（设计文档 §3）：异步刷新可能在新值写入后才带着旧值完成——正是模块 10 要对付的“旧值覆盖”竞态。\n\n**水位线**（`Cache<UUID, Long>`，`expireAfterWrite(10 min)`，上限 100,000）：本 JVM 见过的每个活动的最高修订号。`putIfNewer` 和 `invalidate` 都在 `entries.asMap().compute(id, …)` 内执行，因此按 Key 全序。细节在《版本栅栏》（模块 10）；这里先记住：**L1 是感知版本的，不只是一个带 TTL 的 Map**。\n\n一个加固细节：负向 envelope（修订号 0）**不记录水位线**，这样大量未知 id 就不会把真实活动的水位线挤出去（`aNegativeEntryRecordsNoWatermarkButARealRevisionDoes`）。",
      },
      sourceRefs: [
        {
          ref: "m08.caffeine-builder",
          note: { en: "Read the `Expiry`: create and update choose 3 s or 15 s by `value.negative()`; read returns `current` (no sliding expiry). The watermark cache has a separate retention and size bound. Both use the injected `ticker`.", zh: "看 `Expiry`：创建和更新根据 `value.negative()` 选择 3 秒或 15 秒；读取返回 `current`（不滑动过期）。水位线缓存有独立的保留时间和容量上限。两者都使用注入的 `ticker`。" },
          highlight: [50, 51, 52, 53, 57, 62, 67, 71, 72, 73, 76],
          io: {
            input: { en: "`ReadCacheProperties.l1()`, a `Ticker`, a `MeterRegistry`.", zh: "`ReadCacheProperties.l1()`、一个 `Ticker`、一个 `MeterRegistry`。" },
            sideEffects: { en: "Registers Caffeine metrics under the cache name `otc_event_detail_l1`.", zh: "以缓存名 `otc_event_detail_l1` 注册 Caffeine 指标。" },
          },
        },
        {
          ref: "m08.props-l1-l2",
          note: { en: "Defaults are records with `@DefaultValue`: L1 5000 / 15 s / 3 s / watermark 10 min / 100,000. Every value is overridable by environment variable (relaxed binding), and the Javadoc calls them *initial experimental defaults*.", zh: "默认值是带 `@DefaultValue` 的 record：L1 5000 / 15 秒 / 3 秒 / 水位线 10 分钟 / 100,000。所有值都能通过环境变量覆盖（宽松绑定），Javadoc 称它们为*初始实验默认值*。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Generic Caffeine variable-expiry pattern (teaching example)", zh: "通用 Caffeine 可变过期写法（教学示例）" },
          code: `Cache<K, V> cache = Caffeine.newBuilder()
    .maximumSize(5_000)                       // size-based eviction
    .expireAfter(new Expiry<K, V>() {
        public long expireAfterCreate(K k, V v, long now)               { return ttlFor(v); }
        public long expireAfterUpdate(K k, V v, long now, long current) { return ttlFor(v); }
        public long expireAfterRead(K k, V v, long now, long current)   { return current; } // reads don't extend
    })
    .recordStats()
    .build();`,
        },
      ],
      testWalkthroughIds: ["CaffeineEventCacheTests#aHitIsServedUntilTheTtlThenTheEntryIsGone", "CaffeineEventCacheTests#aNegativeEntryHasItsOwnShorterTtl", "CaffeineEventCacheTests#theMaximumSizeIsEnforced", "CaffeineEventCacheTests#aNegativeEntryRecordsNoWatermarkButARealRevisionDoes", "wt.m10.l1-watermark-2000-rounds"],
      tradeoffs: [
        { option: { en: "expireAfterWrite (fixed TTL)", zh: "expireAfterWrite（固定 TTL）" }, pros: { en: "Simplest.", zh: "最简单。" }, cons: { en: "Positive and negative answers would share one lifetime.", zh: "“存在”和“不存在”的答案只能共用一个寿命。" } },
        { option: { en: "expireAfter(Expiry), reads don't extend (chosen)", zh: "expireAfter(Expiry)，读取不延长（本项目方案）" }, pros: { en: "Per-entry TTL; a hot entry still expires, bounding staleness.", zh: "每条目独立 TTL；热点条目照样过期，从而限定陈旧性。" }, cons: { en: "Hot entries expire on schedule and must be rebuilt (single-flight handles it).", zh: "热点条目按时过期需要重建（由 single-flight 处理）。" } },
        { option: { en: "refreshAfterWrite", zh: "refreshAfterWrite" }, pros: { en: "Hides rebuild latency.", zh: "隐藏重建延迟。" }, cons: { en: "An async refresh can land an older value after a newer one — rejected in this design.", zh: "异步刷新可能让旧值晚于新值落地——本设计不采用。" } },
      ],
      failureScenarios: [
        { stage: { en: "Flood of random ids", zh: "大量随机 id" }, whatHappens: { en: "Negative entries fill L1 up to 5000 and Caffeine evicts; real watermarks are untouched because revision 0 records none.", zh: "负向条目把 L1 填到 5000 后 Caffeine 开始淘汰；真实水位线不受影响，因为修订号 0 不记录水位线。" }, recovery: { en: "Bounded by design (C12: 7000 ids → estimated size 5000).", zh: "设计上有界（C12：7000 个 id → 估计大小 5000）。" } },
        { stage: { en: "JVM restart", zh: "JVM 重启" }, whatHappens: { en: "L1 and watermarks are empty; the first reads go to L2.", zh: "L1 和水位线为空；最初的读取走 L2。" }, recovery: { en: "Nothing to repair — L1 is a disposable copy.", zh: "无需修复——L1 是可丢弃副本。" } },
        { stage: { en: "Rebuild longer than watermark retention (10 min)", zh: "重建时间超过水位线保留期（10 分钟）" }, whatHappens: { en: "The watermark may be gone; protection falls back to the TTL and the Redis fence.", zh: "水位线可能已消失；保护退化为 TTL 与 Redis 栅栏。" }, recovery: { en: "Accepted limitation: rebuilds are bounded by 300 ms Redis timeouts and 3 s query timeouts.", zh: "已接受的局限：重建受 300 毫秒 Redis 超时和 3 秒查询超时约束。" } },
      ],
      recall: [
        { prompt: { en: "Why does `expireAfterRead` return `current`?", zh: "为什么 `expireAfterRead` 返回 `current`？" }, answer: { en: "So reading an entry never extends its lifetime. A hot entry still expires after 15 s, which bounds how long a missed invalidation can be served.", zh: "这样读取永远不会延长条目寿命。热点条目 15 秒后照样过期，从而限定错过失效时旧值能被返回多久。" } },
        { prompt: { en: "Why no `refreshAfterWrite`?", zh: "为什么不用 `refreshAfterWrite`？" }, answer: { en: "An asynchronous refresh can complete with an older value after a newer one has been stored — a stale overwrite.", zh: "异步刷新可能在新值写入后才带着旧值完成——造成旧值覆盖。" } },
      ],
      quizIds: ["q.m08.caffeine-expire-read", "q.m08.caffeine-no-refresh", "q.m08.caffeine-interview"],
      interviewIds: ["q.m08.caffeine-interview"],
      spoken: {
        s30: "L1 is Caffeine in each JVM: five thousand entries max, fifteen seconds for real events and three seconds for not-found answers, and reads don't extend the TTL. It also keeps a revision watermark per event so a slow rebuild can't put an old version back.",
        s60: "For L1 we use Caffeine with a size bound of five thousand and a variable expiry: fifteen seconds for positive entries, three for negative ones, and reading doesn't slide the expiry, so even a hot entry is bounded to fifteen seconds of staleness. We inject a Ticker so tests advance a fake clock. We deliberately don't use refreshAfterWrite, because an async refresh can land an older value after a newer one. Next to the entries there's a watermark cache — the highest revision seen per event — and both put and invalidate run inside the map's atomic compute for that key.",
        s120: "The interesting part of L1 isn't Caffeine itself, it's the version awareness. Caffeine gives us the size bound — five thousand — its eviction policy, a per-entry Expiry so not-found answers live three seconds and real ones fifteen, and stats wired into Micrometer. Reads return the current expiry, so it's not sliding. Then there's a second Caffeine cache of watermarks, kept ten minutes. putIfNewer refuses an envelope below the watermark or older than the current entry; invalidate raises the watermark first and then removes an older entry. Because both run inside ConcurrentMap.compute for the same key, they're totally ordered — there's a test that races them two thousand times. One review finding we fixed: negative entries used to record a watermark of zero, so a flood of random ids could evict real watermarks; now only revisions of one or more are recorded.",
      },
      summary: {
        keyPoints: [
          { en: "Bounded: 5000 entries; variable TTL 15 s / 3 s; reads do not extend it.", zh: "有界：5000 条；可变 TTL 15 秒 / 3 秒；读取不延长。" },
          { en: "Injected Ticker makes expiry testable without sleeps.", zh: "注入的 Ticker 让过期可测试，无需 sleep。" },
          { en: "No refreshAfterWrite, to avoid stale async overwrites.", zh: "不使用 refreshAfterWrite，避免异步旧值覆盖。" },
          { en: "A per-key watermark makes L1 version-aware (Module 10).", zh: "按 Key 的水位线让 L1 感知版本（模块 10）。" },
        ],
        misconceptions: [
          { en: "“A frequently read entry stays cached forever.” — Not here: expiry is not sliding.", zh: "“频繁读取的条目会永远留在缓存里。”——这里不会：过期不是滑动的。" },
          { en: "“Size eviction is LRU.” — Caffeine uses its own frequency-and-recency policy; do not claim plain LRU.", zh: "“容量淘汰就是 LRU。”——Caffeine 使用自己的频率+新近度策略，不要说成简单 LRU。" },
        ],
      },
      glossary: ["g.cache-aside", "g.negative-caching"],
      experiments: ["C02"],
    },

    // ------------------------------------------------------------------ m08-redis-l2
    {
      id: "m08-redis-l2",
      moduleId: "m08",
      order: 40,
      title: { en: "L2: Redis — keys, TTL, serialization and failure isolation", zh: "L2：Redis——Key、TTL、序列化与故障隔离" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m08-caffeine-l1", "m05-key-design-roundtrips"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Replica A just loaded event X from PostgreSQL. Replica B should not repeat that query. A shared Redis copy solves it — but Redis is also the **admission** store. A slow or broken read cache must never slow down or break registration, a Redis value must never be able to instantiate arbitrary classes, and an incompatible deployment must never read old entries.",
        zh: "副本 A 刚从 PostgreSQL 加载了活动 X，副本 B 不该再查一次。共享的 Redis 副本能解决——但 Redis 同时也是**准入**存储。慢的或坏掉的读缓存绝不能拖慢或破坏报名；Redis 中的值绝不能实例化任意类；不兼容的新部署绝不能读到旧条目。",
      },
      prerequisiteKnowledge: {
        en: "Redis hashes and `PEXPIRE` (Module 05), Lua scripts run atomically, Lettuce is the Redis client Spring Data Redis uses.",
        zh: "Redis Hash 与 `PEXPIRE`（模块 05）、Lua 脚本原子执行、Lettuce 是 Spring Data Redis 使用的 Redis 客户端。",
      },
      naive: {
        explanation: {
          en: "Reuse the admission `StringRedisTemplate`, store the JPA entity with Jackson default typing, use one fixed TTL. Each choice hides a failure: shared timeouts, deserialization gadgets, synchronized expiry.",
          zh: "复用准入用的 `StringRedisTemplate`，用开启默认类型的 Jackson 存 JPA 实体，用一个固定 TTL。每个选择都藏着故障：共享超时、反序列化 gadget、同步过期。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Risky L2 (not project code)", zh: "有风险的 L2（非项目代码）" },
          code: `mapper.activateDefaultTyping(ptv, DefaultTyping.EVERYTHING);   // the JSON chooses the class!
admissionRedis.opsForValue().set("event:" + id,                // shares the 2 s admission timeouts
        mapper.writeValueAsString(entity), Duration.ofSeconds(180)); // every entry expires together`,
        },
      },
      failure: {
        explanation: {
          en: "(1) If the read cache's Redis calls hang, they consume the same connection and timeout budget as admission. (2) With default typing, a crafted value like `{\"@class\":\"java.lang.ProcessBuilder\",…}` asks Jackson to instantiate a dangerous class. (3) Entries written in the same burst expire in the same second (an avalanche, next lessons). (4) A new deployment with a different payload shape reads old JSON and fails.",
          zh: "(1) 如果读缓存的 Redis 调用卡住，会消耗与准入相同的连接和超时预算。(2) 开启默认类型时，精心构造的值如 `{\"@class\":\"java.lang.ProcessBuilder\",…}` 会让 Jackson 实例化危险类。(3) 同一批写入的条目会在同一秒过期（雪崩，见后续课程）。(4) 新部署的负载结构不同，读到旧 JSON 就会失败。",
        },
      },
      solution: {
        en: "**Key layout** (`CacheKeys`), namespace `otc:read-cache:v1`, disjoint from admission's `groupevent:*`:\n```\notc:read-cache:v1:event:{<id>}:data    hash {v = revision, b = envelope JSON}  (TTL)\notc:read-cache:v1:event:{<id>}:fence   string, highest valid revision           (Module 10)\notc:read-cache:v1:event:{<id>}:lock    string, rebuild lock token (lease)        (Module 09)\notc:read-cache:v1:invalidate           pub/sub channel\n```\nThe `{<id>}` braces are a Redis Cluster **hash tag**: the three keys of one event share a slot, so one Lua script may touch all three. (Only standalone Redis has been tested.) The `v1` is a **schema version**: an incompatible deployment moves to `v2` and never reads old entries.\n\n**TTL**: positive 180 s, negative 10 s, both **±20 % jitter** (`jitteredTtlMillis`), set by `PEXPIRE` inside `rc-populate.lua`.\n\n**Serialization** (`EnvelopeCodec`): one concrete record type `CacheEnvelope {schema, resource, key, revision, createdAtMillis, negative, payload}`, **no default typing, no polymorphic deserialization**. A value that does not parse, or has another `schema`, `resource` or `key`, or is internally inconsistent (negative with a payload), is **a miss and a counted `redis_errors{op=deserialize}`**, never an error to the caller.\n\n**Failure isolation** (`RedisReadCache` constructor and `call`):\n- Its **own** `LettuceConnectionFactory`: command timeout **300 ms**, connect timeout **500 ms**, `DisconnectedBehavior.REJECT_COMMANDS` (fail fast instead of buffering while reconnecting). It copies host, port, database, password, username (ACL) and the TLS flag from the primary connection. Admission keeps its own connection.\n- A small **circuit breaker**: after **3** consecutive failures Redis is skipped for **2 s** (`circuit_open`), so an outage does not make every request wait for a timeout.\n- Every failure becomes `CacheRedisUnavailableException`, which `EventDetailCache` turns into a bounded origin fallback.",
        zh: "**Key 布局**（`CacheKeys`），命名空间 `otc:read-cache:v1`，与准入的 `groupevent:*` 不相交：\n```\notc:read-cache:v1:event:{<id>}:data    hash {v = revision, b = envelope JSON}  (TTL)\notc:read-cache:v1:event:{<id>}:fence   string, highest valid revision           (Module 10)\notc:read-cache:v1:event:{<id>}:lock    string, rebuild lock token (lease)        (Module 09)\notc:read-cache:v1:invalidate           pub/sub channel\n```\n`{<id>}` 花括号是 Redis Cluster 的 **hash tag**：同一活动的三个 Key 落在同一个槽，所以一个 Lua 脚本可以同时访问三者。（只在单机 Redis 上测试过。）`v1` 是**结构版本**：不兼容的部署切到 `v2`，永远不会读旧条目。\n\n**TTL**：正向 180 秒，负向 10 秒，都带 **±20% 抖动**（`jitteredTtlMillis`），由 `rc-populate.lua` 内的 `PEXPIRE` 设置。\n\n**序列化**（`EnvelopeCodec`）：只有一个具体 record 类型 `CacheEnvelope {schema, resource, key, revision, createdAtMillis, negative, payload}`，**不开默认类型、不做多态反序列化**。无法解析的值、`schema`/`resource`/`key` 不匹配的值、或自相矛盾的值（负向却带 payload），都是**一次未命中 + 计数 `redis_errors{op=deserialize}`**，绝不会变成调用方的错误。\n\n**故障隔离**（`RedisReadCache` 构造函数与 `call`）：\n- **独立的** `LettuceConnectionFactory`：命令超时 **300 毫秒**、连接超时 **500 毫秒**、`DisconnectedBehavior.REJECT_COMMANDS`（重连期间快速失败而不是缓冲命令）。它从主连接复制主机、端口、数据库、密码、用户名（ACL）和 TLS 标志。准入保留自己的连接。\n- 一个小**断路器（Circuit breaker）**：连续 **3** 次失败后，**2 秒**内直接跳过 Redis（`circuit_open`），避免故障时每个请求都等超时。\n- 所有失败都变成 `CacheRedisUnavailableException`，`EventDetailCache` 把它转为受限回源。",
      },
      sourceRefs: [
        {
          ref: "m08.cache-keys",
          note: { en: "Hash tags in braces and a namespace that carries the schema version. The Javadoc states the keys are disjoint from admission keys — a test asserts it (`readCacheKeysAreDisjointFromTheAdmissionKeys`).", zh: "花括号里的 hash tag，以及携带结构版本的命名空间。Javadoc 说明这些 Key 与准入 Key 不相交——有测试断言（`readCacheKeysAreDisjointFromTheAdmissionKeys`）。" },
        },
        {
          ref: "m08.redis-constructor",
          note: { en: "The dedicated connection: copies the primary's coordinates (including ACL username and TLS) and applies 300 ms / 500 ms / REJECT_COMMANDS. If the primary factory is not standalone Lettuce, it falls back to the primary factory (Sentinel/Cluster are not supported, design doc §25).", zh: "独立连接：复制主连接的坐标（包括 ACL 用户名和 TLS），并应用 300 毫秒 / 500 毫秒 / REJECT_COMMANDS。若主连接不是单机 Lettuce，则退回使用主连接（不支持 Sentinel/Cluster，设计文档 §25）。" },
          highlight: [77, 80, 81, 84, 86, 87, 94],
        },
        {
          ref: "m08.redis-call",
          note: { en: "Every Redis operation goes through `call`: lab fault switch, open circuit → fail immediately, success resets the failure count, a failure increments it and opens the circuit at the threshold.", zh: "所有 Redis 操作都经过 `call`：实验室故障开关、断路器打开 → 立即失败；成功会重置失败计数；失败会累加，到达阈值时打开断路器。" },
          io: { failure: { en: "Always `CacheRedisUnavailableException`; callers never see Lettuce exceptions.", zh: "总是 `CacheRedisUnavailableException`；调用方永远看不到 Lettuce 异常。" } },
        },
        {
          ref: "m08.codec",
          note: { en: "The whole codec is 54 lines. `readValue(json, CacheEnvelope.class)` names the type in code, not in the data. Four validity checks, then a miss on any mismatch.", zh: "整个编解码器只有 54 行。`readValue(json, CacheEnvelope.class)` 在代码里而不是数据里指定类型。四项有效性检查，任何不匹配都是未命中。" },
          highlight: [39, 40, 41, 42, 43, 44, 45],
        },
        {
          ref: "m08.envelope",
          note: { en: "The envelope: typed, versioned, immutable. A negative envelope has revision 0 — below every real revision, which start at 1.", zh: "envelope：有类型、有版本、不可变。负向 envelope 的修订号为 0——低于所有真实修订号（从 1 开始）。" },
        },
        {
          ref: "m08.redis-populate",
          note: { en: "The Java side of the fenced write: computes a jittered TTL (negative or positive base), serialises once, and calls `rc-populate.lua` with three keys (data, fence, lock). An unknown result string is treated as a Redis failure rather than guessed.", zh: "栅栏写入的 Java 端：计算带抖动的 TTL（负向或正向基准），序列化一次，用三个 Key（data、fence、lock）调用 `rc-populate.lua`。未知结果字符串被当作 Redis 故障，而不是猜测。" },
        },
      ],
      testWalkthroughIds: ["RedisReadCacheIntegrationTests#populateThenGetRoundTripsTheEnvelope", "RedisReadCacheIntegrationTests#anUnreachableRedisFailsFastAndTheCircuitOpensAfterRepeatedFailures", "RedisReadCacheIntegrationTests#readCacheKeysAreDisjointFromTheAdmissionKeys", "EnvelopeCodecTests#aPayloadThatNamesAClassIsNeverInstantiated", "EnvelopeCodecTests#anotherSchemaResourceOrKeyIsAMiss", "EventDetailCacheIntegrationTests#aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards"],
      tradeoffs: [
        { option: { en: "Share the admission connection", zh: "共享准入连接" }, pros: { en: "One connection pool to configure.", zh: "只配置一个连接池。" }, cons: { en: "Read-cache trouble would change admission's timeout behaviour.", zh: "读缓存的问题会改变准入的超时行为。" } },
        { option: { en: "Dedicated 300 ms connection + circuit breaker (chosen)", zh: "独立 300 毫秒连接 + 断路器（本项目方案）" }, pros: { en: "A Redis problem costs a read at most 300 ms, then nothing while the circuit is open.", zh: "Redis 出问题时，一次读最多损失 300 毫秒；断路器打开期间几乎零损失。" }, cons: { en: "More connections; the breaker is simple (count-based, no half-open probe).", zh: "连接更多；断路器很简单（基于计数，没有半开探测）。" } },
        { option: { en: "Java serialization / default typing", zh: "Java 序列化 / 默认类型" }, pros: { en: "Stores any object graph.", zh: "能存任意对象图。" }, cons: { en: "Data chooses the class — a deserialization attack surface.", zh: "由数据选择类——反序列化攻击面。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis paused (docker pause)", zh: "Redis 被暂停（docker pause）" }, whatHappens: { en: "Calls time out after 300 ms; after 3 failures the circuit opens for 2 s and calls fail in microseconds. Warm reads come from L1, cold reads from one bulkhead-limited origin load.", zh: "调用在 300 毫秒后超时；3 次失败后断路器打开 2 秒，调用在微秒内失败。热读来自 L1，冷读走一次受隔板限制的回源。" }, recovery: { en: "`aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards` unpauses and checks recovery.", zh: "`aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards` 取消暂停并检查恢复。" } },
        { stage: { en: "Corrupt or foreign value in the data hash", zh: "data hash 中出现损坏或异类的值" }, whatHappens: { en: "`EnvelopeCodec.read` returns empty and counts `deserialize`; the read proceeds as a miss and the next population overwrites it if its revision allows.", zh: "`EnvelopeCodec.read` 返回空并计数 `deserialize`；读取按未命中继续，下一次写入若修订号允许会覆盖它。" }, recovery: { en: "Self-healing; a schema change uses a new namespace instead.", zh: "自愈；结构变化则使用新命名空间。" } },
        { stage: { en: "Lab C08: Redis fault for 60 s", zh: "实验 C08：Redis 故障 60 秒" }, whatHappens: { en: "Final run `20261130-220803-c08-568a` PASS: 300 warm reads served from L1 with 0 loads; 50 cold readers → 1 load; 300 distinct cold keys answered (285.8 ms, 0 bulkhead refusals); a join during the fault went 202 → CONFIRMED. Two earlier runs FAILED on harness connection resets (`…-210602-c08-7324`, `…-210709-c08-3014`), fixed in the load helper, not in the service.", zh: "最终运行 `20261130-220803-c08-568a` PASS：300 次热读由 L1 服务、0 次回源；50 个冷读者 → 1 次回源；300 个不同冷 Key 全部应答（285.8 毫秒，0 次隔板拒绝）；故障期间的报名 202 → CONFIRMED。之前两次运行因测试工具连接重置而 FAIL（`…-210602-c08-7324`、`…-210709-c08-3014`），修复在压测工具中，而非服务。" }, recovery: { en: "After clearing the fault, L2 hits return with 0 loads (`RECOVERY_RESTORES_L2`).", zh: "清除故障后，L2 命中恢复且 0 次回源（`RECOVERY_RESTORES_L2`）。" } },
      ],
      recall: [
        { prompt: { en: "What three keys does one event use in L2, and why are they in braces?", zh: "一个活动在 L2 用哪三个 Key？为什么用花括号？" }, answer: { en: "`…:{id}:data`, `…:{id}:fence`, `…:{id}:lock`. The braces are a hash tag so all three land in one Cluster slot and a Lua script may touch them together.", zh: "`…:{id}:data`、`…:{id}:fence`、`…:{id}:lock`。花括号是 hash tag，让三者落在同一 Cluster 槽，一个 Lua 脚本可以同时访问。" } },
        { prompt: { en: "What does EnvelopeCodec do with a value it cannot trust?", zh: "EnvelopeCodec 如何处理不可信的值？" }, answer: { en: "Returns empty (a miss) and counts a deserialize error. It never lets the data choose a class.", zh: "返回空（未命中）并计数反序列化错误；绝不让数据选择类。" } },
        { prompt: { en: "Why a separate Lettuce connection?", zh: "为什么要独立的 Lettuce 连接？" }, answer: { en: "Bounded 300 ms timeouts and fail-fast while disconnected, without changing admission's connection and its 2 s timeout semantics.", zh: "有界的 300 毫秒超时、断连时快速失败，同时不改变准入连接及其 2 秒超时语义。" } },
      ],
      quizIds: ["q.m08.codec-findbug", "q.m08.redis-failure-recovery", "q.m08.l2-interview"],
      interviewIds: ["q.m08.l2-interview"],
      spoken: {
        s30: "L2 is Redis, shared by the replicas. Each event has a data hash, a fence and a lock key with a hash tag. Entries live 180 seconds with plus or minus twenty percent jitter, and the read cache has its own Redis connection with a 300-millisecond timeout and a circuit breaker, so it can never slow down admission.",
        s60: "L2 stores a small versioned envelope in a Redis hash — revision plus JSON. Serialization is one concrete record type with no default typing, so a Redis value can't choose a class; anything unexpected is a miss. TTLs are 180 seconds for events and 10 for not-found, both jittered. The key thing is isolation: Redis is also our admission store, so the read cache has a dedicated Lettuce connection with a 300-millisecond command timeout, reject-while-disconnected, and a breaker that skips Redis for two seconds after three failures. Any failure becomes a bounded PostgreSQL read, never an error.",
        s120: "Three design points on L2. First, key design: everything's under otc:read-cache:v1, separate from the admission keys, with the event id in a hash tag so data, fence and lock share a slot for the Lua scripts; the v1 is a schema version, so an incompatible release moves to v2 rather than parsing old entries. Second, serialization: a record envelope with schema, resource kind, key, revision, timestamp, a negative flag and the payload. We read it with a fixed class, no polymorphic typing, and validate schema, resource, key and consistency; there's a test that feeds it a ProcessBuilder gadget and asserts it's just a miss. Third, failure isolation: a dedicated connection with 300-millisecond command and 500-millisecond connect timeouts and REJECT_COMMANDS, plus a count-based breaker. In lab C08 we disabled the read-cache Redis for a minute: warm reads stayed on L1, fifty cold readers caused one database load, and a registration during the fault still confirmed. Two earlier C08 runs failed on harness connection resets, which I mention because the records are kept.",
      },
      summary: {
        keyPoints: [
          { en: "Namespace with a schema version; hash-tagged per-event keys disjoint from admission.", zh: "带结构版本的命名空间；按活动带 hash tag 的 Key，与准入不相交。" },
          { en: "TTL 180 s / 10 s with ±20 % jitter, set inside the populate script.", zh: "TTL 180 秒 / 10 秒，±20% 抖动，在写入脚本内设置。" },
          { en: "One concrete envelope type; untrusted values are misses.", zh: "单一具体 envelope 类型；不可信的值即未命中。" },
          { en: "Own connection (300 ms), REJECT_COMMANDS, 3-failure / 2 s breaker.", zh: "独立连接（300 毫秒）、REJECT_COMMANDS、3 次失败 / 2 秒断路器。" },
        ],
        misconceptions: [
          { en: "“A Redis outage is a read outage.” — Reads degrade to L1 and bounded origin loads.", zh: "“Redis 故障就是读故障。”——读会退化到 L1 和受限回源。" },
          { en: "“The hash tag means we run on Redis Cluster.” — It keeps scripts cluster-compatible; only standalone Redis was tested.", zh: "“有 hash tag 就说明跑在 Redis Cluster 上。”——它只是让脚本兼容集群；只测试过单机 Redis。" },
        ],
      },
      glossary: ["g.ttl-jitter", "g.m08-circuit-breaker"],
      experiments: ["C08"],
    },

    // ------------------------------------------------------------------ m08-negative-caching-penetration
    {
      id: "m08-negative-caching-penetration",
      moduleId: "m08",
      order: 50,
      title: { en: "Negative caching and cache penetration", zh: "空值缓存与缓存穿透" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m08-redis-l2"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "`GET /api/group-events/{id}` is **public** (FEATURE-015 addendum). Anyone can send random UUIDs. A cache that only stores *found* events misses on every unknown id, so each one reaches PostgreSQL — **cache penetration** (缓存穿透). At the same time, if we remember “not found”, an event created a second later must not stay hidden.",
        zh: "`GET /api/group-events/{id}` 是**公开**的（FEATURE-015 补充）。任何人都能发送随机 UUID。只缓存*存在*的活动，对每个未知 id 都会未命中，每一个都打到 PostgreSQL——这就是**缓存穿透（Cache penetration）**。同时，如果我们记住“不存在”，一秒后创建的活动也不能被一直隐藏。",
      },
      prerequisiteKnowledge: {
        en: "The envelope and TTLs from *L2: Redis*. The idea of an outbox row written on INSERT (preview of Module 10).",
        zh: "《L2：Redis》中的 envelope 和 TTL。INSERT 时写入 Outbox 行的概念（模块 10 预告）。",
      },
      naive: {
        explanation: {
          en: "Cache only hits: `if (event != null) cache.put(id, event)`. Unknown ids are never cached, so every repeat request queries the database.",
          zh: "只缓存命中：`if (event != null) cache.put(id, event)`。未知 id 永远不缓存，每次重复请求都查数据库。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Penetration-prone cache (not project code)", zh: "容易被穿透的缓存（非项目代码）" },
          code: `EventDetail e = cache.get(id);
if (e == null) {
    e = repository.findById(id).orElse(null);  // unknown id → query EVERY time
    if (e != null) cache.put(id, e);            // "not found" is never remembered
}`,
        },
      },
      failure: {
        explanation: {
          en: "A script that loops over one unknown id makes one query per request; a script with N distinct ids makes N queries and can hold the database permits. Caching “not found” forever would hide newly created events.",
          zh: "循环请求同一个未知 id 的脚本，每个请求都会产生一次查询；用 N 个不同 id 则产生 N 次查询，并可能占满数据库许可。若永久缓存“不存在”，新创建的活动会被隐藏。",
        },
      },
      solution: {
        en: "**Negative entries.** When the origin query returns no row, `EventOriginLoader.loadDetail` returns `CacheEnvelope.negative(id, now)`: `negative = true`, `payload = null`, **revision 0**. It is cached at every layer with **short** lifetimes:\n- L0: remembered for the rest of the request (`ABSENT` sentinel).\n- L1: **3 s** (`l1.negative-ttl`), bounded by the 5000-entry size limit; **no watermark recorded**.\n- L2: **10 s** (`l2.negative-ttl`), jittered.\n\nOnly a definite “the row does not exist” produces a negative entry. Authorization failures, infrastructure errors or arbitrary HTTP errors are never cached as negative (design doc §14). `SeatCountCache` does **not** cache an absent event at all (its loader returns `null`).\n\n**A new event is not masked for long.** Creating an event INSERTs a row with revision 1, and the V4 trigger writes an outbox row `(id, 1)` in the same transaction. The relay runs `rc-invalidate.lua`, which raises the fence to 1 and deletes the cached entry whose `v` is `\"0\"` (< `\"1\"`); L1 `invalidate` raises the watermark to 1 and removes the negative entry. Until that invalidation arrives, the negative entry can still answer (≤ 3 s in L1, ≤ 10 s in L2; asserted in `anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated`).\n\n**What penetration still costs.** Repeats of *one* unknown id cost one load (C12 `REPEATS_COST_ONE_LOAD`: 21 reads → 1 load). But each *distinct* unknown id costs **two** PostgreSQL statements: the metadata load, then `loadRevision` for fence recovery (the fence does not exist yet; Module 10). C12 recorded 2000 application loads for 1000 ids and 14,000 for 7000. This is bounded only by the origin **bulkhead** (8 permits per JVM); there is **no edge rate limit and no Bloom filter** — both are listed as follow-up work (design doc §26.3), not implemented.",
        zh: "**负缓存条目（Negative entry）。** 当源查询没有返回行时，`EventOriginLoader.loadDetail` 返回 `CacheEnvelope.negative(id, now)`：`negative = true`、`payload = null`、**修订号 0**。它在每一层都以**很短**的寿命被缓存：\n- L0：在请求剩余时间内记住（`ABSENT` 哨兵）。\n- L1：**3 秒**（`l1.negative-ttl`），受 5000 条容量上限约束；**不记录水位线**。\n- L2：**10 秒**（`l2.negative-ttl`），带抖动。\n\n只有明确的“该行不存在”才会产生负缓存。授权失败、基础设施错误或任意 HTTP 错误绝不会被当作负缓存（设计文档 §14）。`SeatCountCache` 则**完全不缓存**不存在的活动（其 loader 返回 `null`）。\n\n**新活动不会被长时间遮蔽。** 创建活动时插入修订号为 1 的行，V4 触发器在同一事务中写入 Outbox 行 `(id, 1)`。Relay 执行 `rc-invalidate.lua`，把栅栏提升到 1，并删除 `v` 为 `\"0\"`（< `\"1\"`）的缓存条目；L1 的 `invalidate` 把水位线提升到 1 并移除负缓存。在失效到达之前，负缓存仍可能应答（L1 ≤ 3 秒，L2 ≤ 10 秒；由 `anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated` 断言）。\n\n**穿透仍有的代价。** 重复请求*同一个*未知 id 只花一次回源（C12 `REPEATS_COST_ONE_LOAD`：21 次读 → 1 次回源）。但每个*不同的*未知 id 要花**两条** PostgreSQL 语句：元数据查询，以及为恢复栅栏而执行的 `loadRevision`（此时栅栏尚不存在；模块 10）。C12 记录到 1000 个 id 产生 2000 次应用侧回源，7000 个 id 产生 14,000 次。这只受源头**隔板**（每 JVM 8 个许可）限制；**没有边缘限流，也没有布隆过滤器（Bloom filter）**——两者都列为后续工作（设计文档 §26.3），尚未实现。",
      },
      solutionMermaid: `sequenceDiagram
  participant U as Caller (unknown id)
  participant C as EventDetailCache
  participant DB as PostgreSQL
  participant R as Redis
  U->>C: GET id (1st)
  C->>DB: SELECT ... WHERE id = ? (no row)
  C->>R: rc-populate negative, rev 0 -> FENCE_MISSING
  C->>DB: SELECT revision (empty)
  C->>R: rc-init-fence 0 with TTL 30 s
  C->>R: rc-populate negative -> STORED (TTL 10 s)
  U->>C: GET id (2nd..21st)
  C-->>U: 404 from L1 negative entry (3 s)`,
      sourceRefs: [
        {
          ref: "m08.origin-load-detail",
          note: { en: "`rs.next()` decides positive or negative — the only place a negative envelope is born, and only from a completed query. The revision is read in the same statement as the payload.", zh: "`rs.next()` 决定正向还是负向——负缓存唯一的诞生地，而且只来自一次完成的查询。修订号与 payload 在同一条语句中读出。" },
          highlight: [63, 64, 65, 66, 67],
        },
        {
          ref: "m08.envelope",
          note: { en: "`negative(…)` fixes revision 0 and a null payload. Because real revisions start at 1, any real invalidation is newer than a negative entry.", zh: "`negative(…)` 固定修订号 0 和空 payload。由于真实修订号从 1 开始，任何真实失效都比负缓存更新。" },
          highlight: [32, 33, 34, 35],
        },
        {
          ref: "m08.request-scoped",
          note: { en: "L0 remembers an absent result with the `ABSENT` sentinel, because `ConcurrentHashMap` cannot store `null`.", zh: "L0 用 `ABSENT` 哨兵记住“不存在”，因为 `ConcurrentHashMap` 不能存 `null`。" },
          highlight: [31, 60, 65],
        },
        {
          ref: "m08.seat-cache",
          note: { en: "Contrast: the seat cache's loader returns `null` for an absent event, and Caffeine does not store `null` — so seat counts are never negatively cached.", zh: "对比：座位缓存的 loader 对不存在的活动返回 `null`，而 Caffeine 不存储 `null`——所以座位数永远不会被负缓存。" },
          highlight: [64],
        },
      ],
      testWalkthroughIds: ["EventDetailCacheIntegrationTests#anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated", "EventDetailCacheIntegrationTests#manyDistinctUnknownIdsCannotGrowCaffeineBeyondItsBound", "CaffeineEventCacheTests#aNegativeEntryCannotMaskAnEventAfterItsCreationWasInvalidated", "RedisReadCacheIntegrationTests#creatingAnEventInvalidatesAPreviousNegativeEntry", "RedisReadCacheIntegrationTests#aNegativeEntryUsesTheShortNegativeTtl"],
      tradeoffs: [
        { option: { en: "No negative caching", zh: "不做空值缓存" }, pros: { en: "New events visible immediately.", zh: "新活动立即可见。" }, cons: { en: "Every repeat of an unknown id is a query.", zh: "未知 id 的每次重复都是一次查询。" } },
        { option: { en: "Short negative TTL + invalidation on create (chosen)", zh: "短负缓存 TTL + 创建时失效（本项目方案）" }, pros: { en: "Repeats cost one load; creation clears it through the same outbox path.", zh: "重复请求只花一次回源；创建通过同一 Outbox 路径清除它。" }, cons: { en: "Distinct ids still cost 2 statements each; transient Redis keys (data + 30 s zero fence).", zh: "不同 id 仍各需 2 条语句；产生短暂的 Redis Key（data + 30 秒零栅栏）。" } },
        { option: { en: "Bloom filter / edge rate limit", zh: "布隆过滤器 / 边缘限流" }, pros: { en: "Stops random ids before the bulkhead.", zh: "在隔板之前挡住随机 id。" }, cons: { en: "Not implemented here; a Bloom filter must be maintained on every create.", zh: "本项目未实现；布隆过滤器需在每次创建时维护。" } },
      ],
      failureScenarios: [
        { stage: { en: "Event created right after a negative entry", zh: "负缓存写入后立刻创建活动" }, whatHappens: { en: "The negative entry answers 404 inside the commit-to-invalidation window.", zh: "在“提交到失效”窗口内，负缓存仍返回 404。" }, recovery: { en: "The creation's outbox row (revision 1) removes it from L2 and L1; any late negative population is then rejected as STALE_VERSION by the fence.", zh: "创建产生的 Outbox 行（修订号 1）把它从 L2 和 L1 移除；之后任何迟到的负缓存写入都会被栅栏以 STALE_VERSION 拒绝。" } },
        { stage: { en: "Random-id flood", zh: "随机 id 洪泛" }, whatHappens: { en: "2 statements per distinct id; the 8-permit bulkhead caps concurrency; excess uncached reads get 503 `EVENT_READ_UNAVAILABLE`; a cached event's seat count falls back to its last known value for up to 60 s.", zh: "每个不同 id 两条语句；8 许可隔板限制并发；多余的未缓存读返回 503 `EVENT_READ_UNAVAILABLE`；已缓存活动的座位数退回到最近已知值，最长 60 秒。" }, recovery: { en: "Proposed, not built: edge rate limiting (design doc §26.3).", zh: "已提议但未实现：边缘限流（设计文档 §26.3）。" } },
      ],
      recall: [
        { prompt: { en: "What exactly produces a negative entry?", zh: "到底什么会产生负缓存？" }, answer: { en: "Only a completed origin query that found no row. Errors, timeouts and authorization failures never do.", zh: "只有完成的源查询且确实没有找到行。错误、超时和授权失败都不会。" } },
        { prompt: { en: "Why can a negative entry not hide a created event forever?", zh: "为什么负缓存不会永远隐藏一个已创建的活动？" }, answer: { en: "It has a short TTL, and the creation's outbox row (revision 1) is newer than the negative entry's revision 0, so invalidation removes it from L2 and L1.", zh: "它的 TTL 很短，而且创建产生的 Outbox 行（修订号 1）比负缓存的修订号 0 更新，失效会把它从 L2 和 L1 移除。" } },
        { prompt: { en: "How many PostgreSQL statements does a new distinct unknown id cost, and why?", zh: "一个新的、不同的未知 id 要花几条 PostgreSQL 语句？为什么？" }, answer: { en: "Two: the metadata query, then a revision query to re-initialise the missing fence (to 0, with a TTL).", zh: "两条：元数据查询，以及为重新初始化缺失栅栏（设为 0 并带 TTL）而执行的修订号查询。" } },
      ],
      quizIds: ["q.m08.negative-what", "q.m08.negative-new-event", "q.m08.penetration-interview"],
      interviewIds: ["q.m08.penetration-interview"],
      spoken: {
        s30: "To stop cache penetration on our public detail endpoint, a definite not-found is cached as a negative entry: three seconds in Caffeine, ten in Redis. Creating the event writes an outbox row with revision one, which removes the negative entry, so new events aren't hidden for long.",
        s60: "The detail endpoint is public, so random ids are a real risk. When PostgreSQL returns no row we cache a negative envelope with revision zero — three seconds in L1, ten in L2 — so repeats of one unknown id cost one load; C12 showed twenty-one reads, one load. Only a real not-found is cached, never an error. A creation inserts revision one and writes an outbox row, which deletes the zero entry. What's not solved: each distinct unknown id still costs two queries, bounded only by an eight-permit bulkhead. Rate limiting at the edge is a documented follow-up.",
        s120: "Negative caching has two risks: it can mask a newly created resource, and it can grow memory. For masking, the negative entry is revision zero, and real revisions start at one. Creation inserts a row and the trigger writes an outbox row with revision one in the same transaction; the relay's invalidate script deletes any entry whose revision is below one and raises the fence, and Caffeine raises its watermark and drops the negative entry. Until then the window is at most three seconds locally and ten in Redis. For memory, L1 is size-bounded at five thousand, negative entries don't create watermarks, and the zero fence in Redis expires after thirty seconds — that was a real bug we found in C12 and I can talk about it. What remains is cost: each distinct unknown id is two statements, the metadata query and a fence recovery query. The bulkhead caps it at eight concurrent loads, and beyond that the client gets a 503 with Retry-After. A Bloom filter or edge rate limit would be the next step; I'd say it's not built.",
      },
      summary: {
        keyPoints: [
          { en: "Negative envelope = revision 0, null payload; only from a definite not-found.", zh: "负缓存 envelope = 修订号 0、空 payload；只来自明确的不存在。" },
          { en: "Short lifetimes: L1 3 s, L2 10 s; L1 size-bounded and no watermark.", zh: "寿命很短：L1 3 秒、L2 10 秒；L1 有容量上限且不记水位线。" },
          { en: "Creation (revision 1) invalidates the negative entry through the outbox.", zh: "创建（修订号 1）通过 Outbox 让负缓存失效。" },
          { en: "Distinct unknown ids still cost 2 statements each; no rate limit or Bloom filter yet.", zh: "不同未知 id 仍各需 2 条语句；尚无限流或布隆过滤器。" },
        ],
        misconceptions: [
          { en: "“Negative caching solves penetration completely.” — It solves repeats, not distinct-id floods.", zh: "“空值缓存彻底解决穿透。”——它解决重复请求，解决不了不同 id 的洪泛。" },
          { en: "“Cache errors as negative to protect the DB.” — That would turn an outage into false 404s.", zh: "“把错误也当负缓存来保护数据库。”——这会把故障变成错误的 404。" },
        ],
      },
      glossary: ["g.negative-caching", "g.cache-penetration"],
      experiments: ["C12"],
    },

    // ------------------------------------------------------------------ m08-breakdown-avalanche-ttl
    {
      id: "m08-breakdown-avalanche-ttl",
      moduleId: "m08",
      order: 60,
      title: { en: "Breakdown, avalanche, TTL and jitter — which mitigations exist here", zh: "击穿、雪崩、TTL 与抖动——本项目有哪些防护" },
      depth: "core",
      estMinutes: 40,
      prereqs: ["m08-negative-caching-penetration"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Interviewers love the trio **penetration / breakdown / avalanche** (穿透 / 击穿 / 雪崩). You must name each one precisely, say which mitigation *this* project implements, show the code, and admit what is not implemented. Mixing them up, or claiming mitigations that do not exist, is the fastest way to lose credibility.",
        zh: "面试官很爱问**穿透 / 击穿 / 雪崩**三件套。你必须准确定义每一个，说出*本项目*实现了哪种防护，展示代码，并承认哪些没有实现。混淆概念或声称不存在的防护，是最快失去可信度的方式。",
      },
      prerequisiteKnowledge: {
        en: "Negative caching (previous lesson). TTL. The idea that many identical misses at the same moment can all reach the database.",
        zh: "空值缓存（上一课）。TTL。以及“同一时刻大量相同未命中会全部打到数据库”的概念。",
      },
      naive: {
        explanation: {
          en: "All entries get the same fixed TTL (say exactly 180 s). Entries filled by the same burst — for example right after a deployment or a Redis restart — all expire in the same second.",
          zh: "所有条目使用相同的固定 TTL（比如恰好 180 秒）。同一批填充的条目——例如部署后或 Redis 重启后——会在同一秒全部过期。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Fixed TTL for everything (not project code)", zh: "所有条目固定 TTL（非项目代码）" },
          code: `redis.opsForValue().set(key, json, Duration.ofSeconds(180));   // same expiry second for a whole batch`,
        },
      },
      failure: {
        explanation: {
          en: "**Avalanche** (雪崩): many keys expire together (or the whole cache disappears, e.g. Redis down), and the database receives the combined miss traffic. **Breakdown** (击穿): *one* very hot key expires and many concurrent readers miss it at once. **Penetration** (穿透): keys that never exist always miss.",
          zh: "**雪崩（Avalanche）**：大量 Key 同时过期（或整个缓存消失，比如 Redis 宕机），数据库承受合并后的未命中流量。**击穿（Breakdown）**：*一个*极热的 Key 过期，大量并发读者同时未命中。**穿透（Penetration）**：根本不存在的 Key 永远未命中。",
        },
      },
      solution: {
        en: "Map each problem to what the code actually does (design doc §14, verified in code):\n\n| Problem | Mitigation here | Code |\n|---|---|---|\n| **Penetration** | negative entries L1 3 s / L2 10 s; size-bounded L1; zero fence with TTL | `CacheEnvelope.negative`, `rc-init-fence.lua` |\n| **Breakdown / stampede** | local single-flight + Redis lock + double-check (Module 09) | `LocalSingleFlight`, `rebuildWithDistributedLock` |\n| **Avalanche (mass expiry)** | **±20 % jitter on L2 TTLs** (positive *and* negative) | `RedisReadCache.jitteredTtlMillis` |\n| **Avalanche (cache gone: Redis down)** | L1 keeps serving; single-flight still coalesces; 300 ms timeout + circuit breaker | `RedisReadCache.call`, C08 |\n| **Database overwhelmed** | origin **bulkhead**: 8 permits, 3 s acquire, then 503 | `EventOriginLoader.withPermit` |\n\n**How the jitter works.** `jitteredTtlMillis(base, jitter, r)` with `r` uniform in [0, 1): `factor = 1 + jitter × (2r − 1)` → a TTL uniformly in [base × 0.8, base × 1.2). For 180 s that is 144,000–216,000 ms; the real-Redis test samples 40 `PTTL`s and asserts the range and a spread > 5 s.\n\n**What is NOT implemented** (say so in an interview):\n- No jitter on **L1** (Caffeine uses fixed 15 s / 3 s). L1 entries of one JVM are filled on demand, and L1 misses are protected by single-flight.\n- No refresh-ahead, no probabilistic early expiration (XFetch), no hot-key replication.\n- No edge rate limiting.\n\n**Why short L1 + long L2?** L1 is per JVM and its invalidation can be missed (pub/sub is fire-and-forget), so its TTL is the hard staleness bound (15 s). L2 is invalidated by a durable outbox and fenced, so it can live longer (180 s) and absorb most rebuilds.",
        zh: "把每个问题映射到代码实际做了什么（设计文档 §14，已在代码中核实）：\n\n| 问题 | 本项目的防护 | 代码 |\n|---|---|---|\n| **穿透** | 负缓存 L1 3 秒 / L2 10 秒；L1 有容量上限；零栅栏带 TTL | `CacheEnvelope.negative`、`rc-init-fence.lua` |\n| **击穿 / 踩踏** | 本地 single-flight + Redis 锁 + 双重检查（模块 09） | `LocalSingleFlight`、`rebuildWithDistributedLock` |\n| **雪崩（集中过期）** | **L2 TTL ±20% 抖动**（正向*和*负向） | `RedisReadCache.jitteredTtlMillis` |\n| **雪崩（缓存消失：Redis 宕机）** | L1 继续服务；single-flight 仍在合并；300 毫秒超时 + 断路器 | `RedisReadCache.call`、C08 |\n| **数据库被压垮** | 源头**隔板（Bulkhead）**：8 个许可、3 秒获取，之后 503 | `EventOriginLoader.withPermit` |\n\n**抖动如何工作。** `jitteredTtlMillis(base, jitter, r)`，`r` 在 [0, 1) 均匀分布：`factor = 1 + jitter × (2r − 1)` → TTL 在 [base × 0.8, base × 1.2) 均匀分布。180 秒即 144,000–216,000 毫秒；真实 Redis 测试采样 40 个 `PTTL`，断言范围和大于 5 秒的分散度。\n\n**没有实现的**（面试中要说明）：\n- **L1** 没有抖动（Caffeine 固定 15 秒 / 3 秒）。单个 JVM 的 L1 条目按需填充，L1 未命中由 single-flight 保护。\n- 没有提前刷新（refresh-ahead）、没有概率性提前过期（XFetch）、没有热点 Key 复制。\n- 没有边缘限流。\n\n**为什么 L1 短、L2 长？** L1 是每 JVM 的，它的失效可能丢失（Pub/Sub 是发后即忘），所以它的 TTL 是陈旧性的硬上限（15 秒）。L2 由持久化 Outbox 失效并有栅栏保护，可以活得更久（180 秒），吸收大部分重建。",
      },
      sourceRefs: [
        {
          ref: "m08.ttl-jitter",
          note: { en: "Five lines. `r` maps [0,1) to a factor in [1 − jitter, 1 + jitter). `Math.max(1L, …)` prevents a zero or negative PEXPIRE. It is package-visible static so the unit test can pass fixed `r` values (0.0 → 144 s, 0.5 → 180 s, 1.0 → 216 s).", zh: "五行代码。`r` 把 [0,1) 映射到 [1 − jitter, 1 + jitter) 的系数。`Math.max(1L, …)` 防止 PEXPIRE 为零或负数。它是包可见的静态方法，单元测试可以传入固定的 `r`（0.0 → 144 秒，0.5 → 180 秒，1.0 → 216 秒）。" },
        },
        {
          ref: "m08.redis-populate",
          note: { en: "The jitter is applied to **both** bases: `envelope.negative() ? negativeTtl : ttl`. The random number comes from `ThreadLocalRandom`.", zh: "抖动同时作用于**两种**基准：`envelope.negative() ? negativeTtl : ttl`。随机数来自 `ThreadLocalRandom`。" },
          highlight: [121, 122],
        },
        {
          ref: "m08.redis-call",
          note: { en: "The “cache gone” avalanche: the circuit breaker turns a dead Redis into instant failures, and `EventDetailCache` turns those into L1 hits or one bulkhead-limited load per key.", zh: "“缓存消失”型雪崩：断路器把宕机的 Redis 变成即时失败，`EventDetailCache` 再把它们变成 L1 命中或每个 Key 一次受隔板限制的回源。" },
        },
      ],
      testWalkthroughIds: ["RedisReadCacheIntegrationTests#thePositiveTtlIsJitteredWithinTheConfiguredBounds", "EventDetailCacheIntegrationTests#whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad", "EventDetailCacheIntegrationTests#theOriginBulkheadRefusesInsteadOfLettingFallbackLoadsPileUpOnTheDatabase"],
      tradeoffs: [
        { option: { en: "Fixed TTL", zh: "固定 TTL" }, pros: { en: "Predictable.", zh: "可预测。" }, cons: { en: "Synchronized expiry of whole batches.", zh: "整批同步过期。" } },
        { option: { en: "Uniform ±20 % jitter (chosen for L2)", zh: "±20% 均匀抖动（L2 采用）" }, pros: { en: "Spreads expiries across 72 s for a 180 s base; one line of math.", zh: "180 秒基准下把过期分散到 72 秒范围；只需一行数学。" }, cons: { en: "Staleness bound for a missed invalidation becomes up to 216 s (but L2 invalidation is durable).", zh: "错过失效时的陈旧上限变为最长 216 秒（但 L2 失效是持久化的）。" } },
        { option: { en: "Refresh-ahead / early probabilistic expiry", zh: "提前刷新 / 概率性提前过期" }, pros: { en: "Rebuild before expiry; fewer visible misses.", zh: "过期前重建；可见的未命中更少。" }, cons: { en: "Not implemented; refresh-ahead brings the stale-overwrite risk.", zh: "未实现；提前刷新带来旧值覆盖风险。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis restart empties L2 (cache avalanche)", zh: "Redis 重启清空 L2（缓存雪崩）" }, whatHappens: { en: "L1 entries continue for up to 15 s; misses rebuild through single-flight and the lock; fences are missing and are recovered from PostgreSQL (`FENCE_MISSING` → `loadRevision` → `initFence`).", zh: "L1 条目最多继续服务 15 秒；未命中经 single-flight 和锁重建；栅栏缺失，从 PostgreSQL 恢复（`FENCE_MISSING` → `loadRevision` → `initFence`）。" }, recovery: { en: "Each event costs at most one rebuild (plus one revision query) per cluster, not one per reader.", zh: "每个活动在整个集群内最多花一次重建（加一次修订号查询），而不是每个读者一次。" } },
        { stage: { en: "Hot key expires during a rush (breakdown)", zh: "高峰期热点 Key 过期（击穿）" }, whatHappens: { en: "One leader per JVM, one lock holder across JVMs; followers wait boundedly.", zh: "每个 JVM 一个 leader，跨 JVM 一个锁持有者；follower 有界等待。" }, recovery: { en: "C04/C05: one metadata load for 50–500 concurrent readers (Module 09).", zh: "C04/C05：50–500 个并发读者只产生一次元数据回源（模块 09）。" } },
      ],
      recall: [
        { prompt: { en: "Define penetration, breakdown and avalanche in one sentence each.", zh: "各用一句话定义穿透、击穿和雪崩。" }, answer: { en: "Penetration: requests for keys that never exist always miss. Breakdown: one hot key expires and many concurrent readers miss together. Avalanche: many keys expire together or the cache disappears, so the database gets the combined misses.", zh: "穿透：请求永远不存在的 Key，每次都未命中。击穿：一个热点 Key 过期，大量并发读者同时未命中。雪崩：大量 Key 同时过期或缓存消失，数据库承受合并后的未命中。" } },
        { prompt: { en: "Which layers have TTL jitter?", zh: "哪些层有 TTL 抖动？" }, answer: { en: "Only L2 Redis (positive and negative TTLs, ±20 %). L1 Caffeine uses fixed 15 s / 3 s.", zh: "只有 L2 Redis（正向和负向 TTL，±20%）。L1 Caffeine 使用固定的 15 秒 / 3 秒。" } },
      ],
      quizIds: ["q.m08.jitter-calc", "q.m08.avalanche-mitigation", "q.m08.breakdown-interview"],
      interviewIds: ["q.m08.breakdown-interview"],
      spoken: {
        s30: "Penetration is unknown keys, breakdown is one hot key expiring, avalanche is many keys expiring or the cache going away. We handle them with negative entries, single-flight plus a Redis lock, and plus-or-minus twenty percent TTL jitter in Redis, with a database bulkhead behind everything.",
        s60: "I keep the three apart. Penetration — ids that don't exist — we cache negative answers for three seconds locally and ten in Redis. Breakdown — one hot key expiring — local single-flight and a SET NX PX lock mean one database load per key. Avalanche — mass expiry — the Redis TTL is jittered plus or minus twenty percent, and if Redis itself is gone, L1 keeps serving and single-flight still coalesces. Behind all of it, an eight-permit bulkhead caps concurrent database loads. What we don't have: jitter on L1, refresh-ahead, or edge rate limiting.",
        s120: "The way I'd answer is a table. Penetration: negative envelope with revision zero, three seconds in Caffeine, ten in Redis, and the zero fence expires after thirty seconds; repeats of one id cost one load in C12, but distinct ids still cost two queries each. Breakdown or stampede: one leader per key per JVM using a ConcurrentHashMap of CompletableFutures, then a Redis lock with an ownership token so one replica rebuilds; C04 shows one load for two hundred concurrent readers. Avalanche: jitter — the factor is one plus point-two times two-r-minus-one, so a hundred-eighty-second TTL lands between a hundred forty-four and two hundred sixteen seconds; we verified it by sampling PTTL in a real Redis. The other avalanche is Redis disappearing, and there the dedicated connection's three-hundred-millisecond timeout, the breaker and L1 keep it bounded — C08 showed fifty cold readers causing one load. Then the bulkhead: eight permits, three-second wait, 503 with Retry-After. I'd also say what's missing: no L1 jitter, no refresh-ahead, no rate limiting.",
      },
      summary: {
        keyPoints: [
          { en: "Penetration → negative entries; breakdown → single-flight + lock; avalanche → L2 jitter + L1 survival.", zh: "穿透 → 负缓存；击穿 → single-flight + 锁；雪崩 → L2 抖动 + L1 兜底。" },
          { en: "Jitter: factor = 1 + 0.2 × (2r − 1), applied to positive and negative L2 TTLs.", zh: "抖动：factor = 1 + 0.2 × (2r − 1)，作用于 L2 正向与负向 TTL。" },
          { en: "The bulkhead protects the database whatever the cause.", zh: "无论什么原因，隔板都保护数据库。" },
          { en: "Not implemented: L1 jitter, refresh-ahead, rate limiting.", zh: "未实现：L1 抖动、提前刷新、限流。" },
        ],
        misconceptions: [
          { en: "“Jitter prevents stampedes on one key.” — Jitter spreads *many* keys; one hot key needs single-flight.", zh: "“抖动能防止单 Key 踩踏。”——抖动分散的是*大量* Key；单个热点 Key 需要 single-flight。" },
          { en: "“Penetration and breakdown are the same.” — One is non-existent keys, the other is a hot existing key expiring.", zh: "“穿透和击穿是一回事。”——一个是不存在的 Key，另一个是存在的热点 Key 过期。" },
        ],
      },
      glossary: ["g.cache-avalanche", "g.cache-breakdown", "g.ttl-jitter", "g.cache-penetration"],
      playgrounds: ["d-cache-stampede"],
      experiments: ["C04", "C08"],
    },

    // ------------------------------------------------------------------ m08-metadata-vs-inventory
    {
      id: "m08-metadata-vs-inventory",
      moduleId: "m08",
      order: 70,
      title: { en: "Metadata vs inventory: why the seat count is cached separately", zh: "元数据 vs 库存：为什么座位数单独缓存" },
      depth: "core",
      estMinutes: 35,
      prereqs: ["m08-four-layer-read-path"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The detail response has 12 fields. Eleven of them (title, times, capacity, status…) change almost never. One — `registeredCount` — changes on **every** registration and cancellation. If all 12 are cached together, a registration rush invalidates the event entry hundreds of times per second, the cache never stays warm, and every invalidation is a rebuild. How do you cache data with two very different change rates?",
        zh: "详情响应有 12 个字段。其中 11 个（标题、时间、容量、状态……）几乎不变。只有一个——`registeredCount`——在**每次**报名和取消时都会变。如果 12 个字段一起缓存，报名高峰期活动条目每秒被失效数百次，缓存永远热不起来，每次失效都是一次重建。如何缓存变化频率差异巨大的数据？",
      },
      prerequisiteKnowledge: {
        en: "The four-layer path. That `seats_taken` is updated by the registration consumer's guarded UPDATE (Module 07) and lags admission by about a second.",
        zh: "四层读路径。`seats_taken` 由报名消费者的条件 UPDATE 更新（模块 07），比准入滞后约一秒。",
      },
      naive: {
        explanation: {
          en: "Cache the whole `GroupEventDetail` and invalidate it whenever `seats_taken` changes.",
          zh: "缓存整个 `GroupEventDetail`，每当 `seats_taken` 变化就让它失效。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "One entry, two change rates (not project code)", zh: "一个条目，两种变化频率（非项目代码）" },
          code: `// after every successful registration:
cache.evict(eventId);    // throws away title, times, capacity... just to update one number`,
        },
      },
      failure: {
        explanation: {
          en: "During the rush the hot entry is evicted continuously; hit ratio collapses exactly when the cache is needed; each eviction is a stampede candidate; and every seat change would have to bump the revision and write an outbox row on the hottest write path.",
          zh: "高峰期热点条目被不停驱逐；命中率恰好在最需要缓存时崩塌；每次驱逐都可能引发踩踏；而且每次座位变化都得提升修订号并在最热的写路径上写 Outbox 行。",
        },
      },
      solution: {
        en: "**Split by change rate.**\n\n1. **Metadata** = `EventDetailStatic` (11 fields, *no* `registeredCount`) goes through the four layers, protected by the revision. The V4 trigger bumps `revision` only when a metadata column changes; **changing only `seats_taken` or `updated_at` does not bump it and writes no outbox row** (`seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows`).\n2. **Inventory display** = `registeredCount` goes through `SeatCountCache`:\n   - **JVM-local only** (Caffeine), **1 s TTL** (`seats.ttl`), max 5000, **no Redis, no revision, no fence**. Its freshness bound is the TTL alone.\n   - `cache.get(id, loader)` — Caffeine's atomic compute-if-absent — coalesces concurrent loads of one key inside the JVM.\n   - An absent event is not cached (loader returns `null`).\n   - **Stale-while-saturated**: a second cache `lastKnown` (60 s) keeps the last good count; if the origin bulkhead refuses a fresh load, the last known count is shown (`otc.cache.seats.stale.served`) instead of turning a cached detail into a 503. Without a last known value, the refusal stands.\n3. `GroupEventQueryService#get` composes them: `metadata.toDetail(registered)`. The HTTP shape is unchanged (`theCachedResponseIsIdenticalToTheDatabaseResponse`).\n\n**Freshness of the number** = about 1 s asynchronous persistence lag (consumer) + up to 1 s cache. It is **display only**: admission uses the Redis counter and PostgreSQL's guarded UPDATE, never this value (`admissionStillStopsAtCapacityWhileTheEventDetailIsCached`).\n\nThe same reasoning explains the **list cache** (`EventListCache`): list pages contain `registeredCount`, so they are L1-only with a 5 s TTL, at most 200 keys, pages ≤ 9, and every event invalidation bumps a local epoch that makes all cached pages obsolete at once (no key scanning).",
        zh: "**按变化频率拆分。**\n\n1. **元数据** = `EventDetailStatic`（11 个字段，*不含* `registeredCount`）走四层，受修订号保护。V4 触发器只在元数据列变化时提升 `revision`；**只改 `seats_taken` 或 `updated_at` 不会提升修订号，也不写 Outbox 行**（`seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows`）。\n2. **库存展示** = `registeredCount` 走 `SeatCountCache`：\n   - **仅 JVM 本地**（Caffeine），**1 秒 TTL**（`seats.ttl`），上限 5000，**没有 Redis、没有修订号、没有栅栏**。新鲜度上限只靠 TTL。\n   - `cache.get(id, loader)`——Caffeine 的原子 compute-if-absent——在 JVM 内合并同一 Key 的并发加载。\n   - 不存在的活动不缓存（loader 返回 `null`）。\n   - **饱和时返回旧值（stale-while-saturated）**：第二个缓存 `lastKnown`（60 秒）保存最近一次成功的计数；如果源头隔板拒绝新加载，就显示最近已知值（`otc.cache.seats.stale.served`），而不是让已缓存的详情变成 503。没有已知值时，拒绝照旧。\n3. `GroupEventQueryService#get` 组合二者：`metadata.toDetail(registered)`。HTTP 结构不变（`theCachedResponseIsIdenticalToTheDatabaseResponse`）。\n\n**该数字的新鲜度** = 约 1 秒异步持久化延迟（消费者）+ 最多 1 秒缓存。它**只用于展示**：准入使用 Redis 计数器和 PostgreSQL 条件 UPDATE，从不使用这个值（`admissionStillStopsAtCapacityWhileTheEventDetailIsCached`）。\n\n同样的道理也解释了**列表缓存**（`EventListCache`）：列表页包含 `registeredCount`，所以只有 L1、TTL 5 秒、最多 200 个 Key、页码 ≤ 9，任何活动失效都会提升本地 epoch，让所有缓存页一次性过期（无需扫描 Key）。",
      },
      solutionMermaid: `flowchart LR
  Q[GroupEventQueryService.get] --> M[EventDetailCache: 11 metadata fields]
  Q --> S[SeatCountCache: registeredCount]
  M --> L4[L0/L1/L2/L3, revision + fence]
  S --> C1[Caffeine 1 s, no Redis, no fence]
  C1 -->|bulkhead refused| LK[lastKnown up to 60 s]
  M --> D[metadata.toDetail registered]
  S --> D`,
      sourceRefs: [
        {
          ref: "m08.seat-cache",
          note: { en: "The Javadoc states the contract: separate, local, 1 s, no Redis/revision/fence, display-only. The `catch (CacheOriginSaturatedException)` branch is the stale-while-saturated fallback.", zh: "Javadoc 写明了契约：独立、本地、1 秒、没有 Redis/修订号/栅栏、只用于展示。`catch (CacheOriginSaturatedException)` 分支就是饱和时返回旧值的兜底。" },
          highlight: [13, 14, 15, 16, 17, 19, 20, 41, 59, 64, 66, 70, 71, 72, 75],
          io: {
            input: { en: "Event id.", zh: "活动 id。" },
            output: { en: "`OptionalInt` — empty when the event does not exist.", zh: "`OptionalInt`——活动不存在时为空。" },
            failure: { en: "`CacheOriginSaturatedException` only when the bulkhead refuses AND no last known count exists.", zh: "只有当隔板拒绝且没有最近已知值时才抛 `CacheOriginSaturatedException`。" },
          },
        },
        {
          ref: "m08.detail-static",
          note: { en: "The cacheable record: everything except `registeredCount`; `toDetail(int)` adds the volatile number back. The Javadoc ties it to the revision columns of V4.", zh: "可缓存的 record：除 `registeredCount` 之外的一切；`toDetail(int)` 把易变的数字加回去。Javadoc 把它与 V4 的修订列关联起来。" },
        },
        {
          ref: "m10.v4-migration",
          note: { en: "Lines 37–48: the trigger compares only metadata columns with `IS DISTINCT FROM`; `seats_taken` is deliberately absent, so a registration keeps `NEW.revision := OLD.revision`.", zh: "第 37–48 行：触发器只用 `IS DISTINCT FROM` 比较元数据列；刻意不包含 `seats_taken`，所以报名时保持 `NEW.revision := OLD.revision`。" },
          highlight: [8, 9, 10, 38, 39, 40, 41, 42, 43, 44, 45, 47],
        },
        {
          ref: "m08.list-cache-get",
          note: { en: "List pages: epoch read before the lookup, an entry is valid only if built under the current epoch, and a page loaded while the epoch moved is returned but **not stored**.", zh: "列表页：查找前读取 epoch；条目只有在当前 epoch 下构建才有效；加载期间 epoch 变化的页会被返回但**不存储**。" },
          highlight: [77, 79, 86, 88, 89],
        },
      ],
      testWalkthroughIds: ["wt.m10.revision-trigger-seats", "EventDetailCacheIntegrationTests#theSeatCountIsCachedSeparatelyAndNeverInvalidatesTheMetadata", "EventDetailCacheIntegrationTests#aSaturatedDatabaseShowsTheLastKnownSeatCountInsteadOfFailingACachedRead", "ReadCacheApiAndAdmissionTests#admissionStillStopsAtCapacityWhileTheEventDetailIsCached", "EventListCacheIntegrationTests#aPageLoadedWhileAnInvalidationArrivesIsNotStored"],
      tradeoffs: [
        { option: { en: "Cache all 12 fields together", zh: "12 个字段一起缓存" }, pros: { en: "One entry, one lookup.", zh: "一个条目、一次查找。" }, cons: { en: "Every registration invalidates it; revision bumps and outbox rows on the hot write path.", zh: "每次报名都让它失效；最热写路径上要提升修订号并写 Outbox 行。" } },
        { option: { en: "Metadata four-layer + local 1 s seat cache (chosen)", zh: "元数据四层 + 本地 1 秒座位缓存（本项目方案）" }, pros: { en: "Metadata stays warm through the rush; seat reads cost at most one query per event per JVM per second.", zh: "元数据在高峰期保持热；座位读取每个活动每 JVM 每秒最多一次查询。" }, cons: { en: "Two lookups per detail read; the number can be ~2 s behind.", zh: "每次详情读两次查找；数字可能落后约 2 秒。" } },
        { option: { en: "Read the seat count live from Redis admission counter", zh: "直接从 Redis 准入计数器读座位数" }, pros: { en: "Fresher.", zh: "更新鲜。" }, cons: { en: "Couples display to admission internals; not what the code does.", zh: "让展示与准入内部实现耦合；代码并非如此。" } },
      ],
      failureScenarios: [
        { stage: { en: "Random-id flood saturates the bulkhead", zh: "随机 id 洪泛占满隔板" }, whatHappens: { en: "A cached event's metadata is served from L1/L2; its seat count load is refused, so the last known count (≤ 60 s old) is shown.", zh: "已缓存活动的元数据由 L1/L2 提供；其座位数加载被拒，于是显示最近已知值（≤ 60 秒）。" }, recovery: { en: "When permits free up, the next 1 s expiry reloads a fresh count.", zh: "许可释放后，下一次 1 秒过期就会加载新计数。" } },
        { stage: { en: "Event cancelled during the rush", zh: "高峰期活动被取消" }, whatHappens: { en: "Status is metadata: revision bumps, outbox row, invalidation within ~200 ms. Seat count is unaffected.", zh: "状态属于元数据：修订号提升、写 Outbox 行、约 200 毫秒内失效。座位数不受影响。" }, recovery: { en: "Admission refuses joins regardless (409 CANCELLED).", zh: "无论如何准入都会拒绝报名（409 CANCELLED）。" } },
      ],
      recall: [
        { prompt: { en: "Which column changes do not advance the revision?", zh: "哪些列的变化不会提升修订号？" }, answer: { en: "`seats_taken` and `updated_at` only.", zh: "只有 `seats_taken` 和 `updated_at`。" } },
        { prompt: { en: "What is the freshness bound of `registeredCount` in the detail response?", zh: "详情响应中 `registeredCount` 的新鲜度上限是多少？" }, answer: { en: "About 1 s persistence lag plus up to 1 s seat-cache TTL; up to 60 s only when the bulkhead refuses a reload.", zh: "约 1 秒持久化延迟加最多 1 秒座位缓存 TTL；只有隔板拒绝重新加载时才可能最长 60 秒。" } },
      ],
      quizIds: ["q.m08.seat-separate", "q.m08.seat-staleness", "q.m08.metadata-interview"],
      interviewIds: ["q.m08.metadata-interview"],
      spoken: {
        s30: "We split the event detail by change rate. The metadata, which almost never changes, goes through the four-layer cache with a revision. The seat count changes on every registration, so it has its own local one-second cache with no Redis and no fence, and it's display-only.",
        s60: "If you cache registeredCount with the metadata, every registration invalidates the entry, so the cache goes cold exactly during the rush. So the trigger that maintains the revision ignores seats_taken, and the metadata stays warm. The count comes from a separate Caffeine cache with a one-second TTL; Caffeine's get-with-loader coalesces concurrent loads. If the database bulkhead is full, we show the last known count for up to sixty seconds rather than failing a cached page. And nothing uses this number for admission.",
        s120: "This is really a data-modelling decision for caches: separate fields by volatility. The detail is eleven static fields plus one counter. The static part is a record, EventDetailStatic, cached in L0 to L2 with a revision maintained by a trigger that bumps only on metadata columns — there's a test that reserves and releases a seat and asserts no revision change and no outbox row. The counter is SeatCountCache: JVM-local, one second, five thousand entries, no fence, because its freshness bound is just the TTL on top of the roughly one-second lag of the async consumer. One review finding was that a random-id flood could saturate the bulkhead and turn even cached details into 503s, just for the seat number, so we added a sixty-second last-known fallback. The list endpoint follows the same logic: it includes the count, so it's L1-only with a five-second TTL and an epoch counter for invalidation without scanning keys.",
      },
      summary: {
        keyPoints: [
          { en: "Cache by change rate: static metadata vs volatile inventory.", zh: "按变化频率缓存：静态元数据 vs 易变库存。" },
          { en: "The revision ignores `seats_taken`; seat changes write no outbox rows.", zh: "修订号忽略 `seats_taken`；座位变化不写 Outbox 行。" },
          { en: "SeatCountCache: local, 1 s, no fence, last-known fallback up to 60 s when saturated.", zh: "SeatCountCache：本地、1 秒、无栅栏，饱和时最近已知值兜底最长 60 秒。" },
          { en: "Display only — admission never reads it.", zh: "只用于展示——准入从不读取它。" },
        ],
        misconceptions: [
          { en: "“registeredCount shows live availability.” — It is a persisted, eventually consistent display figure.", zh: "“registeredCount 显示实时余位。”——它是持久化的、最终一致的展示数字。" },
          { en: "“Every cached value needs a fence.” — The seat count is bounded by a 1 s TTL instead.", zh: "“所有缓存值都需要栅栏。”——座位数改由 1 秒 TTL 限定。" },
        ],
      },
      glossary: ["g.cache-aside", "g.negative-caching"],
      experiments: ["C02"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m08.l0-error-not-poisoned",
      testId: "RequestScopedCacheTests#anErrorIsPropagatedAndDoesNotPoisonTheRestOfTheRequest",
      kind: "unit",
      guarantee: { en: "A loader exception inside L0 is propagated unchanged and is NOT remembered — neither for the rest of the request nor for the next request.", zh: "L0 中 loader 抛出的异常原样向上传播，并且**不会**被记住——无论是同一请求的剩余部分还是下一个请求。" },
      withoutImplementation: { en: "If `memoize` cached the failure (or wrote a placeholder before calling the loader), one transient database error would make every later read in that request fail too.", zh: "如果 `memoize` 缓存了失败（或在调用 loader 之前写了占位值），一次瞬时数据库错误就会让该请求后续的所有读取都失败。" },
      whyNecessary: { en: "Memoization that remembers errors turns transient failures into sticky ones; this is a classic caching bug.", zh: "会记住错误的记忆化会把瞬时故障变成持久故障；这是经典的缓存 bug。" },
      realDeps: { en: "The real `RequestScopedCache`, real Spring `RequestContextHolder` / `ServletRequestAttributes` around a mock servlet request, a real `ReadCacheMetrics` on a `SimpleMeterRegistry`.", zh: "真实的 `RequestScopedCache`、包裹模拟 servlet 请求的真实 Spring `RequestContextHolder` / `ServletRequestAttributes`、基于 `SimpleMeterRegistry` 的真实 `ReadCacheMetrics`。" },
      mockedDeps: { en: "No database or Redis: the loader is a lambda.", zh: "没有数据库或 Redis：loader 只是一个 lambda。" },
      dataSetup: { en: "`newRequest(\"alice\")` binds request attributes to the test thread.", zh: "`newRequest(\"alice\")` 把请求属性绑定到测试线程。" },
      operation: { en: "Call `memoize(key(\"e1\"), …)` with a loader that throws; then call again with a loader returning \"recovered\"; then start a new request and call with \"fresh\".", zh: "用会抛异常的 loader 调用 `memoize(key(\"e1\"), …)`；再用返回 \"recovered\" 的 loader 调用；然后开启新请求并用 \"fresh\" 调用。" },
      assertions: { en: "`assertThrows(IllegalStateException)`; the second call returns \"recovered\"; the new request returns \"fresh\".", zh: "`assertThrows(IllegalStateException)`；第二次调用返回 \"recovered\"；新请求返回 \"fresh\"。" },
      whyAssertionsProve: { en: "If the failure had been memoized, the second call would throw or return a placeholder instead of running its loader.", zh: "如果失败被记忆化，第二次调用会抛异常或返回占位值，而不会执行它的 loader。" },
      wouldFailIf: { en: "`map.put` happened before `loader.get()`, or a catch block stored an error marker.", zh: "`map.put` 发生在 `loader.get()` 之前，或 catch 块存储了错误标记。" },
      doesNotProve: { en: "Anything about the production endpoint hitting L0 (it rarely does) or about L1/L2 error handling.", zh: "不能证明生产接口会命中 L0（它很少命中），也不涉及 L1/L2 的错误处理。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=RequestScopedCacheTests",
      interviewAngle: { en: "“What should a memoizing cache do with exceptions?” — propagate, don't remember; remember only real absent results.", zh: "“记忆化缓存应如何处理异常？”——传播，不要记住；只记住真实的“不存在”结果。" },
      steps: [
        { label: { en: "Arrange", zh: "准备" }, detail: { en: "Bind a fresh request for user alice.", zh: "为用户 alice 绑定一个新请求。" }, expectedState: { en: "No L0 map yet.", zh: "尚无 L0 Map。" } },
        { label: { en: "Act 1: failing loader", zh: "执行 1：失败的 loader" }, detail: { en: "The loader throws `IllegalStateException(\"origin failed\")`; line 63 runs the loader before any `put`.", zh: "loader 抛出 `IllegalStateException(\"origin failed\")`；第 63 行先执行 loader，再进行任何 `put`。" }, expectedState: { en: "Map exists but has no entry for e1.", zh: "Map 已存在但没有 e1 条目。" } },
        { label: { en: "Act 2: same request, healthy loader", zh: "执行 2：同一请求、正常 loader" }, detail: { en: "The second call misses and runs its loader.", zh: "第二次调用未命中并执行它的 loader。" }, expectedState: { en: "e1 → \"recovered\".", zh: "e1 → \"recovered\"。" } },
        { label: { en: "Act 3: new request", zh: "执行 3：新请求" }, detail: { en: "Reset and bind a new request: its map is new.", zh: "重置并绑定新请求：它的 Map 是新的。" }, expectedState: { en: "e1 → \"fresh\".", zh: "e1 → \"fresh\"。" } },
      ],
      predict: { question: { en: "After the failing call, what does the second `memoize` in the same request return?", zh: "失败调用之后，同一请求中的第二次 `memoize` 返回什么？" }, answer: { en: "\"recovered\" — the failure was not stored, so the second loader runs.", zh: "\"recovered\"——失败没有被存储，所以第二个 loader 会执行。" } },
      productionRefs: ["m08.request-scoped"],
      prereqLessons: ["m08-four-layer-read-path"],
    },
    {
      id: "wt.m08.saturation-503",
      testId: "ReadCacheSaturationApiTests#aSaturatedOriginIsAnExplicit503AndRecoversWhenThePermitIsFree",
      kind: "integration",
      guarantee: { en: "When the origin bulkhead is full, an uncached detail read is answered over HTTP with 503, `Retry-After: 2` and code `EVENT_READ_UNAVAILABLE` — and succeeds again once a permit is free.", zh: "当源头隔板已满时，未缓存的详情读取会通过 HTTP 返回 503、`Retry-After: 2` 和错误码 `EVENT_READ_UNAVAILABLE`——许可释放后再次成功。" },
      withoutImplementation: { en: "Without the semaphore, every miss would queue on HikariCP for up to its 30 s connection timeout and starve the registration consumer.", zh: "没有信号量时，每次未命中都会在 HikariCP 上排队最长 30 秒（连接超时），饿死报名消费者。" },
      whyNecessary: { en: "Unit tests prove the semaphore; only an API test proves the exception handler's status, header and problem code are what the frontend expects.", zh: "单元测试能证明信号量；只有 API 测试能证明异常处理器返回的状态码、响应头和问题码符合前端预期。" },
      realDeps: { en: "Spring Boot context with MockMvc, real PostgreSQL and Redis (Testcontainers via AbstractReadCacheTest), the real `EventOriginLoader` with `max-concurrent=1` and `acquire-timeout=100ms`.", zh: "带 MockMvc 的 Spring Boot 上下文、真实 PostgreSQL 和 Redis（通过 AbstractReadCacheTest 使用 Testcontainers）、真实 `EventOriginLoader`，配置 `max-concurrent=1`、`acquire-timeout=100ms`。" },
      mockedDeps: { en: "`JwtDecoder` and `TrailCatalogClient` are `@MockitoBean`s (the detail endpoint is public).", zh: "`JwtDecoder` 和 `TrailCatalogClient` 是 `@MockitoBean`（详情接口是公开的）。" },
      dataSetup: { en: "One new event; its cache is cold.", zh: "一个新活动；它的缓存是冷的。" },
      concurrencyControl: { en: "A background task holds the only permit via `origin.withPermit(...)` and waits on a `CountDownLatch release`; the test proceeds only after `holding` counts down.", zh: "后台任务通过 `origin.withPermit(...)` 占住唯一许可并等待 `CountDownLatch release`；测试在 `holding` 计数归零后才继续。" },
      operation: { en: "GET `/api/group-events/{id}` while the permit is held; release; wait until `activeLoads() == 0`; GET again.", zh: "许可被占用时 GET `/api/group-events/{id}`；释放；等待 `activeLoads() == 0`；再次 GET。" },
      assertions: { en: "First: 503, header `Retry-After` = \"2\", `$.code` = `EVENT_READ_UNAVAILABLE`. Second: 200.", zh: "第一次：503，响应头 `Retry-After` = \"2\"，`$.code` = `EVENT_READ_UNAVAILABLE`。第二次：200。" },
      whyAssertionsProve: { en: "The refusal happened without a statement (no permit), was mapped by `GroupEventExceptionHandler`, and was not cached as a negative or error — the second read succeeds.", zh: "拒绝发生时没有发送语句（无许可），由 `GroupEventExceptionHandler` 映射，并且没有被缓存为负缓存或错误——第二次读取成功。" },
      wouldFailIf: { en: "`withPermit` used blocking `acquire()`, the handler returned 500, or a refused read was negatively cached.", zh: "`withPermit` 使用阻塞的 `acquire()`、处理器返回 500，或被拒绝的读取被负缓存。" },
      doesNotProve: { en: "Behaviour under real connection-pool exhaustion (Hikari's 30 s timeout is a documented gap) or with 8 permits under load.", zh: "不能证明真实连接池耗尽时的行为（Hikari 30 秒超时是已记录的缺口），也不涉及 8 个许可在负载下的表现。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=ReadCacheSaturationApiTests",
      interviewAngle: { en: "“How do you stop a cache miss storm from taking down your database?” — bulkhead, fail fast with 503 + Retry-After, and an API test that pins the contract.", zh: "“如何防止未命中风暴拖垮数据库？”——隔板、用 503 + Retry-After 快速失败，并用 API 测试固定契约。" },
      steps: [
        { label: { en: "Occupy the permit", zh: "占住许可" }, detail: { en: "Background `withPermit` holds the single permit.", zh: "后台 `withPermit` 占住唯一许可。" }, expectedState: { en: "availablePermits = 0", zh: "availablePermits = 0" } },
        { label: { en: "Read while saturated", zh: "饱和时读取" }, detail: { en: "L0/L1/L2 miss → `loadDetail` → `tryAcquire(100 ms)` fails → `CacheOriginSaturatedException` → handler.", zh: "L0/L1/L2 未命中 → `loadDetail` → `tryAcquire(100 ms)` 失败 → `CacheOriginSaturatedException` → 处理器。" }, expectedState: { en: "503, Retry-After 2", zh: "503，Retry-After 2" } },
        { label: { en: "Release", zh: "释放" }, detail: { en: "Count down `release`; wait for `activeLoads() == 0`.", zh: "让 `release` 计数归零；等待 `activeLoads() == 0`。" } },
        { label: { en: "Read again", zh: "再次读取" }, detail: { en: "A normal rebuild.", zh: "正常重建。" }, expectedState: { en: "200", zh: "200" } },
      ],
      predict: { question: { en: "Does the saturated read send any SQL statement?", zh: "饱和时的读取会发送 SQL 语句吗？" }, answer: { en: "No. The permit is acquired before the statement; without a permit, nothing reaches PostgreSQL (metrics count only real statements).", zh: "不会。许可在语句之前获取；没有许可，就没有任何东西到达 PostgreSQL（指标只统计真实语句）。" } },
      productionRefs: ["m09.bulkhead", "m09.saturated-handler"],
      prereqLessons: ["m09-bounded-wait-bulkhead"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m08.why-cache-pool", category: "caching", difficulty: "foundation", format: "single", lessonId: "m08-why-cache",
      prompt: { en: "Why does a read hot spot on the event detail page threaten *registration* in activity-service?", zh: "为什么活动详情页的读热点会威胁 activity-service 的*报名*？" },
      options: [
        { id: "a", text: { en: "Reads lock the `group_events` row", zh: "读取会锁住 `group_events` 行" }, correct: false, why: { en: "Plain SELECTs under MVCC take no row locks that block writers.", zh: "MVCC 下的普通 SELECT 不会加阻塞写入的行锁。" } },
        { id: "b", text: { en: "Reads and the registration consumer share the same 10-connection HikariCP pool", zh: "读取与报名消费者共享同一个 10 连接的 HikariCP 连接池" }, correct: true, why: { en: "Pool starvation, not locking, is the risk the design doc names.", zh: "设计文档指出的风险是连接池饥饿，而不是锁。" } },
        { id: "c", text: { en: "Redis admission reads the detail cache", zh: "Redis 准入会读取详情缓存" }, correct: false, why: { en: "Admission never reads the read cache.", zh: "准入从不读取读缓存。" } },
        { id: "d", text: { en: "PostgreSQL limits SELECTs per second", zh: "PostgreSQL 限制每秒 SELECT 次数" }, correct: false, why: { en: "There is no such limit; the bottleneck is connections and work.", zh: "没有这种限制；瓶颈是连接和工作量。" } },
      ],
      hints: [{ en: "What resource do reads and writes both borrow?", zh: "读和写都要借用什么资源？" }],
      explanation: { en: "The design doc §1: the Hikari pool (default 10) would be filled by read-only requests, and the registration transaction uses the same pool.", zh: "设计文档 §1：Hikari 连接池（默认 10）会被只读请求占满，而报名事务使用同一个池。" },
      refs: ["m08.query-service-get"],
    },
    {
      id: "q.m08.hit-ratio-denominator", category: "caching", difficulty: "intermediate", format: "single", lessonId: "m08-why-cache",
      prompt: { en: "In 1000 logical reads, L1 hits 900. Of the 100 L1 misses, L2 hits 60; 40 reach the leader path, and single-flight coalesces them into 2 PostgreSQL loads. What is L2's *conditional* hit ratio, and the *end-to-end effective* ratio?", zh: "1000 次逻辑读中 L1 命中 900。100 次 L1 未命中里 L2 命中 60；40 次进入 leader 路径，single-flight 把它们合并成 2 次 PostgreSQL 回源。L2 的*条件*命中率和*端到端有效*命中率分别是多少？" },
      options: [
        { id: "a", text: { en: "6 % and 96 %", zh: "6% 和 96%" }, correct: false, why: { en: "6 % uses all reads as L2's denominator; L2 only sees L1 misses.", zh: "6% 把所有读当作 L2 的分母；L2 只看到 L1 的未命中。" } },
        { id: "b", text: { en: "60 % and 99.8 %", zh: "60% 和 99.8%" }, correct: true, why: { en: "L2: 60 / 100. End-to-end: 1 − 2 / 1000 = 99.8 % (coalesced followers did not go to the origin).", zh: "L2：60 / 100。端到端：1 − 2 / 1000 = 99.8%（被合并的 follower 没有回源）。" } },
        { id: "c", text: { en: "60 % and 96 %", zh: "60% 和 96%" }, correct: false, why: { en: "96 % counts all 40 leader-path reads as origin reads, ignoring coalescing.", zh: "96% 把 40 次 leader 路径读都算作回源，忽略了合并。" } },
      ],
      hints: [{ en: "Conditional = hits / requests that *reached* the layer.", zh: "条件命中率 = 命中 / *到达*该层的请求。" }],
      explanation: { en: "Design doc §16: never mix denominators. Per-layer conditional ratios and the end-to-end effective ratio answer different questions.", zh: "设计文档 §16：不要混用分母。每层条件命中率和端到端有效命中率回答的是不同的问题。" },
    },
    {
      id: "q.m08.layers-order", category: "caching", difficulty: "intermediate", format: "order", lessonId: "m08-four-layer-read-path",
      prompt: { en: "Order the steps of a cold read of one event on a replica with an empty L1 and empty L2 (FULL strategy).", zh: "按顺序排列某副本上 L1、L2 均为空时冷读一个活动的步骤（FULL 策略）。" },
      orderItems: [
        { en: "L0 memoize → L1 lookup misses", zh: "L0 memoize → L1 查找未命中" },
        { en: "Join the local single-flight as leader", zh: "作为 leader 加入本地 single-flight" },
        { en: "Read L2 → miss", zh: "读 L2 → 未命中" },
        { en: "SET NX PX lock, then double-check L2", zh: "SET NX PX 加锁，然后再次检查 L2" },
        { en: "Load PostgreSQL (payload + revision in one statement)", zh: "加载 PostgreSQL（payload 与修订号在同一语句）" },
        { en: "rc-populate.lua fenced write → STORED", zh: "rc-populate.lua 栅栏写入 → STORED" },
        { en: "l1.putIfNewer, release lock with compare-and-delete", zh: "l1.putIfNewer，用比较后删除释放锁" },
      ],
      hints: [{ en: "Local coordination comes before Redis coordination.", zh: "本地协调先于 Redis 协调。" }],
      explanation: { en: "`resolveThroughLayers` → `flights.execute` → `rebuild` → `rebuildWithDistributedLock` → `loadAndPopulate` → back in `rebuild`, L1 is filled because the population was stored; the `finally` in the lock method releases. (Strictly, the release in `finally` runs before `rebuild` fills L1; the order of those last two does not affect correctness.)", zh: "`resolveThroughLayers` → `flights.execute` → `rebuild` → `rebuildWithDistributedLock` → `loadAndPopulate` → 回到 `rebuild`，因写入被接受而填充 L1；锁方法中的 `finally` 负责释放。（严格来说，`finally` 中的释放发生在 `rebuild` 填充 L1 之前；最后两步的先后不影响正确性。）" },
      refs: ["m08.resolve-layers", "m08.rebuild", "m09.rebuild-with-lock"],
    },
    {
      id: "q.m08.three-caches-one-authority", category: "caching", difficulty: "foundation", format: "multi", lessonId: "m08-four-layer-read-path",
      prompt: { en: "Which statements about the four-layer read path are correct? (Select all.)", zh: "关于四层读路径，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "L0, L1 and L2 hold disposable copies", zh: "L0、L1、L2 保存可丢弃的副本" }, correct: true, why: { en: "They may be missing, expired or stale and are rebuilt from L3.", zh: "它们可能缺失、过期或陈旧，可从 L3 重建。" } },
        { id: "b", text: { en: "PostgreSQL is the only authority and the source of revisions", zh: "PostgreSQL 是唯一权威，也是修订号来源" }, correct: true, why: { en: "Revisions are maintained by the V4 trigger in the database.", zh: "修订号由数据库中的 V4 触发器维护。" } },
        { id: "c", text: { en: "Admission checks the cached status before running the Lua script", zh: "准入在执行 Lua 脚本前检查缓存的状态" }, correct: false, why: { en: "Admission never reads the read cache (ReadCacheApiAndAdmissionTests).", zh: "准入从不读取读缓存（ReadCacheApiAndAdmissionTests）。" } },
        { id: "d", text: { en: "The event list uses the same four layers", zh: "活动列表也走同样的四层" }, correct: false, why: { en: "The list has an L1-only EventListCache with a 5 s TTL.", zh: "列表只有 L1 的 EventListCache，TTL 5 秒。" } },
      ],
      hints: [{ en: "Which layer can you delete without losing data?", zh: "删除哪些层不会丢数据？" }],
      explanation: { en: "Three caching layers + one authoritative database, used only for display reads of the event detail.", zh: "三层缓存 + 一个权威数据库，只用于活动详情的展示读取。" },
      refs: ["m08.detail-class-doc"],
    },
    {
      id: "q.m08.l0-scope", category: "caching", difficulty: "foundation", format: "truefalse", lessonId: "m08-four-layer-read-path",
      prompt: { en: "True or false: `RequestScopedCache` can serve user A's memoized value to user B if both requests run on the same pooled Tomcat thread one after another.", zh: "判断：如果两个请求先后在同一个池化 Tomcat 线程上运行，`RequestScopedCache` 可能把用户 A 记忆的值返回给用户 B。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "State lives in request attributes, not a ThreadLocal of the class; the container drops it at request end.", zh: "状态存在请求属性中，而不是类自己的 ThreadLocal；请求结束时由容器丢弃。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "A destruction callback clears the map; tests `differentRequestsNeverShareState` and `stateIsReleasedWhenTheRequestCompletes` cover it.", zh: "销毁回调会清空 Map；测试 `differentRequestsNeverShareState` 和 `stateIsReleasedWhenTheRequestCompletes` 覆盖了这一点。" } },
      ],
      hints: [{ en: "Where does `memoize` store its map?", zh: "`memoize` 把 Map 存在哪里？" }],
      explanation: { en: "`RequestContextHolder.getRequestAttributes()` + `SCOPE_REQUEST` + `registerDestructionCallback`.", zh: "`RequestContextHolder.getRequestAttributes()` + `SCOPE_REQUEST` + `registerDestructionCallback`。" },
      refs: ["m08.request-scoped"],
      testIds: ["RequestScopedCacheTests#differentRequestsNeverShareState", "RequestScopedCacheTests#stateIsReleasedWhenTheRequestCompletes"],
    },
    {
      id: "q.m08.four-layer-interview", category: "project", difficulty: "l4", format: "open", lessonId: "m08-four-layer-read-path",
      prompt: { en: "Interview: “Walk me through your event read path. Why so many layers?”", zh: "面试：“讲讲你们的活动读路径。为什么要这么多层？”" },
      hints: [{ en: "One sentence per layer: what it saves, its scope, and who is the authority.", zh: "每层一句话：节省了什么、作用域、谁是权威。" }],
      explanation: { en: "A strong answer frames it as three disposable caches and one authority, gives the read flow, and states the admission boundary.", zh: "好的回答把它表述为三层可丢弃缓存加一个权威，讲清读流程，并说明与准入的边界。" },
      rubric: [
        { en: "L0 request / L1 Caffeine per JVM / L2 Redis shared / L3 PostgreSQL authoritative", zh: "L0 请求级 / L1 每 JVM 的 Caffeine / L2 共享 Redis / L3 权威 PostgreSQL" },
        { en: "What each layer saves (second read, network hop, DB query)", zh: "每层节省了什么（二次读取、网络往返、数据库查询）" },
        { en: "Miss path: local single-flight → L2 → lock → origin → fenced populate → L1 only if accepted", zh: "未命中路径：本地 single-flight → L2 → 锁 → 回源 → 栅栏写入 → 仅在被接受时填 L1" },
        { en: "Redis failure degrades to bounded origin loads", zh: "Redis 故障退化为受限回源" },
        { en: "The cache never decides admission; honest about L0 rarely hitting", zh: "缓存从不决定准入；诚实说明 L0 很少命中" },
      ],
      commonMistakes: [
        { en: "Calling PostgreSQL “the fourth cache”", zh: "把 PostgreSQL 称为“第四层缓存”" },
        { en: "Claiming L0 speeds up production reads", zh: "声称 L0 加速了生产读取" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** “It's three caches and one authority. L0 is a request-scoped memo, L1 is Caffeine per JVM so hits cost no network, L2 is Redis so one replica's database load serves the others, and PostgreSQL is the only source of truth. On a miss, one thread per JVM rebuilds, then one replica takes a Redis lock, loads PostgreSQL once, and writes Redis through a version-fenced Lua script; L1 is only filled if Redis accepted. If Redis is down we fall back to PostgreSQL through a bulkhead. And the cache is display-only — admission never reads it. Honestly, L0 rarely hits on this endpoint.”",
        zh: "**中文解释：** 三层缓存加一个权威：L0 请求级记忆、L1 每 JVM 的 Caffeine（无网络）、L2 共享 Redis（一个副本回源、其他副本复用）、PostgreSQL 唯一真相。未命中时每 JVM 一个线程重建，跨副本一个锁持有者回源一次，用带版本栅栏的 Lua 写 Redis，只有 Redis 接受才填 L1。Redis 故障时经隔板回源。缓存只用于展示，准入从不读它。并诚实说明 L0 在该接口很少命中。",
      },
      followUps: [
        { en: "What happens if Redis is down for a minute?", zh: "如果 Redis 宕机一分钟会怎样？" },
        { en: "Why is L1 only filled after Redis accepts the population?", zh: "为什么只有 Redis 接受写入后才填 L1？" },
      ],
      refs: ["m08.detail-class-doc", "m08.rebuild"],
    },
    {
      id: "q.m08.caffeine-expire-read", category: "caching", difficulty: "intermediate", format: "predict", lessonId: "m08-caffeine-l1",
      prompt: { en: "A positive envelope is put into L1 at t = 0 (default config). It is read at t = 5 s, 10 s and 14 s. Is it still present at t = 16 s?", zh: "一个正向 envelope 在 t = 0 放入 L1（默认配置）。在 t = 5、10、14 秒被读取。t = 16 秒时它还在吗？" },
      code: { lang: "java", code: "public long expireAfterRead(UUID key, CacheEnvelope value, long now, long current) {\n    return current;\n}", caption: { en: "From CaffeineEventCache", zh: "摘自 CaffeineEventCache" } },
      options: [
        { id: "a", text: { en: "Yes — each read restarts the 15 s timer", zh: "在——每次读取都会重启 15 秒计时" }, correct: false, why: { en: "That would be sliding expiry; returning `current` keeps the remaining time unchanged.", zh: "那是滑动过期；返回 `current` 保持剩余时间不变。" } },
        { id: "b", text: { en: "No — it expired at t = 15 s regardless of reads", zh: "不在——无论是否读取，它在 t = 15 秒过期" }, correct: true, why: { en: "Reads do not extend the lifetime.", zh: "读取不会延长寿命。" } },
        { id: "c", text: { en: "No — it expired at t = 3 s", zh: "不在——它在 t = 3 秒过期" }, correct: false, why: { en: "3 s is the negative TTL.", zh: "3 秒是负缓存 TTL。" } },
      ],
      hints: [{ en: "What does returning `current` mean for the remaining duration?", zh: "返回 `current` 对剩余时长意味着什么？" }],
      explanation: { en: "`aHitIsServedUntilTheTtlThenTheEntryIsGone` advances a fake ticker 14 s (present) then 2 s more (gone).", zh: "`aHitIsServedUntilTheTtlThenTheEntryIsGone` 把假时钟推进 14 秒（仍在），再推进 2 秒（消失）。" },
      refs: ["m08.caffeine-builder"],
      testIds: ["CaffeineEventCacheTests#aHitIsServedUntilTheTtlThenTheEntryIsGone"],
    },
    {
      id: "q.m08.caffeine-no-refresh", category: "caching", difficulty: "l4", format: "single", lessonId: "m08-caffeine-l1",
      prompt: { en: "Why does `CaffeineEventCache` deliberately not use `refreshAfterWrite`?", zh: "为什么 `CaffeineEventCache` 刻意不使用 `refreshAfterWrite`？" },
      options: [
        { id: "a", text: { en: "Caffeine does not support it with a custom Expiry", zh: "Caffeine 在自定义 Expiry 时不支持它" }, correct: false, why: { en: "Not the reason given; the design doc names a correctness risk.", zh: "不是给出的理由；设计文档说的是正确性风险。" } },
        { id: "b", text: { en: "An asynchronous refresh could complete with an older value after a newer one was stored", zh: "异步刷新可能在新值写入后，带着旧值完成" }, correct: true, why: { en: "That is the stale-overwrite race the watermark and fence exist to prevent.", zh: "这正是水位线和栅栏要防止的旧值覆盖竞态。" } },
        { id: "c", text: { en: "Refreshing would double Redis memory", zh: "刷新会让 Redis 内存翻倍" }, correct: false, why: { en: "L1 refresh does not affect Redis memory.", zh: "L1 刷新不影响 Redis 内存。" } },
      ],
      hints: [{ en: "Think about two writes to the same key finishing out of order.", zh: "想想同一 Key 的两次写入乱序完成。" }],
      explanation: { en: "Design doc §3: “automatic refresh would introduce the problem of a stale asynchronous completion overwriting a newer value, and nothing here needs it.”", zh: "设计文档 §3：“自动刷新会引入‘旧的异步完成覆盖新值’的问题，而这里并不需要它。”" },
    },
    {
      id: "q.m08.caffeine-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m08-caffeine-l1",
      prompt: { en: "Interview: “How did you configure your local cache, and how do you test expiry?”", zh: "面试：“你们的本地缓存怎么配置的？怎么测试过期？”" },
      hints: [{ en: "Size, two TTLs, non-sliding expiry, Ticker, stats, and why no refresh.", zh: "容量、两个 TTL、非滑动过期、Ticker、统计，以及为什么不刷新。" }],
      explanation: { en: "Concrete numbers plus the testing technique and one design decision show real ownership.", zh: "具体数字加测试手段加一个设计决策，体现真正的掌握。" },
      rubric: [
        { en: "maximumSize 5000; Caffeine evicts by its own policy", zh: "maximumSize 5000；Caffeine 按自身策略淘汰" },
        { en: "Variable Expiry: 15 s positive, 3 s negative; reads do not extend", zh: "可变 Expiry：正向 15 秒、负向 3 秒；读取不延长" },
        { en: "Injected Ticker → fake clock in tests, no sleeps", zh: "注入 Ticker → 测试用假时钟、不 sleep" },
        { en: "recordStats + Micrometer CaffeineCacheMetrics", zh: "recordStats + Micrometer CaffeineCacheMetrics" },
        { en: "No refreshAfterWrite; watermark for version awareness", zh: "不用 refreshAfterWrite；用水位线感知版本" },
      ],
      modelAnswer: {
        en: "“Caffeine, bounded at five thousand entries, with a custom Expiry: fifteen seconds for real events, three for not-found, and reads return the current expiry so it isn't sliding — that keeps the staleness bound at fifteen seconds. The constructor takes a Ticker, so tests advance a fake clock: put, advance fourteen seconds, still there, advance two, gone. Stats go to Micrometer. We avoided refreshAfterWrite because an async refresh can land an old value after a new one, and we keep a per-key revision watermark next to the entries.”",
        zh: "Caffeine，上限 5000，自定义 Expiry：真实活动 15 秒、不存在 3 秒；读取返回当前过期时间，不滑动，从而把陈旧上限保持在 15 秒。构造函数接收 Ticker，测试推进假时钟：放入、推进 14 秒仍在、再推进 2 秒消失。统计接入 Micrometer。不用 refreshAfterWrite，因为异步刷新可能让旧值晚于新值落地；条目旁还维护按 Key 的修订水位线。",
      },
      followUps: [{ en: "What eviction policy does Caffeine use?", zh: "Caffeine 用什么淘汰策略？" }, { en: "Why don't negative entries create watermarks?", zh: "为什么负缓存不创建水位线？" }],
      refs: ["m08.caffeine-builder"],
    },
    {
      id: "q.m08.codec-findbug", category: "caching", difficulty: "l4", format: "findbug", lessonId: "m08-redis-l2",
      prompt: { en: "A teammate proposes this codec for the Redis read cache. What is the most serious problem?", zh: "同事为 Redis 读缓存提议了下面的编解码器。最严重的问题是什么？" },
      code: { lang: "java", generic: true, code: "ObjectMapper mapper = new ObjectMapper();\nmapper.activateDefaultTyping(LaissezFaireSubTypeValidator.instance,\n        ObjectMapper.DefaultTyping.EVERYTHING);\nObject value = mapper.readValue(redisValue, Object.class);", caption: { en: "Proposed (not project code)", zh: "提议（非项目代码）" } },
      options: [
        { id: "a", text: { en: "It is slower than Java serialization", zh: "它比 Java 序列化慢" }, correct: false, why: { en: "Performance is not the serious issue.", zh: "性能不是严重问题。" } },
        { id: "b", text: { en: "The Redis value chooses which class Jackson instantiates — a deserialization attack surface", zh: "由 Redis 中的值决定 Jackson 实例化哪个类——反序列化攻击面" }, correct: true, why: { en: "`EnvelopeCodec` reads one concrete record type; `aPayloadThatNamesAClassIsNeverInstantiated` feeds a ProcessBuilder gadget and expects a miss.", zh: "`EnvelopeCodec` 只读取一个具体 record 类型；`aPayloadThatNamesAClassIsNeverInstantiated` 输入 ProcessBuilder gadget 并期望未命中。" } },
        { id: "c", text: { en: "It cannot serialize records", zh: "它无法序列化 record" }, correct: false, why: { en: "Jackson handles records.", zh: "Jackson 支持 record。" } },
      ],
      hints: [{ en: "Who controls the type name in the JSON?", zh: "JSON 里的类型名由谁控制？" }],
      explanation: { en: "Anything that can write to Redis could then trigger gadget chains in the service. The project's codec: no default typing, fixed `CacheEnvelope.class`, schema/resource/key checks, mismatch = counted miss.", zh: "任何能写 Redis 的人都可能触发服务中的 gadget 链。项目的编解码器：不开默认类型、固定 `CacheEnvelope.class`、检查 schema/resource/key，不匹配即计数的未命中。" },
      refs: ["m08.codec"],
      testIds: ["EnvelopeCodecTests#aPayloadThatNamesAClassIsNeverInstantiated"],
    },
    {
      id: "q.m08.redis-failure-recovery", category: "caching", difficulty: "intermediate", format: "recovery", lessonId: "m08-redis-l2",
      prompt: { en: "The read-cache Redis becomes unreachable. Event X is warm in L1; event Y is cold everywhere and 100 readers request it at once on one replica. What happens?", zh: "读缓存的 Redis 变得不可达。活动 X 在 L1 中是热的；活动 Y 处处都冷，100 个读者在同一副本上同时请求它。会发生什么？" },
      options: [
        { id: "a", text: { en: "Both X and Y return 503 until Redis recovers", zh: "X 和 Y 都返回 503，直到 Redis 恢复" }, correct: false, why: { en: "Redis errors never fail the read.", zh: "Redis 错误绝不会让读失败。" } },
        { id: "b", text: { en: "X is served from L1; Y causes one PostgreSQL load (local single-flight), not populated into Redis", zh: "X 由 L1 提供；Y 只产生一次 PostgreSQL 回源（本地 single-flight），且不写入 Redis" }, correct: true, why: { en: "Exactly `whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad`.", zh: "正是 `whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad`。" } },
        { id: "c", text: { en: "Y causes 100 PostgreSQL loads because the lock is in Redis", zh: "Y 产生 100 次回源，因为锁在 Redis 里" }, correct: false, why: { en: "Local single-flight does not need Redis.", zh: "本地 single-flight 不需要 Redis。" } },
      ],
      hints: [{ en: "Which coordination layer lives inside the JVM?", zh: "哪个协调层位于 JVM 内部？" }],
      explanation: { en: "The test asserts `loads + 1` and `fallback.origin{reason=redis_unavailable}` = 1; after recovery the entry written earlier is served from L2.", zh: "测试断言 `loads + 1` 且 `fallback.origin{reason=redis_unavailable}` = 1；恢复后，之前写入的条目从 L2 提供。" },
      testIds: ["EventDetailCacheIntegrationTests#whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad"],
      refs: ["m08.rebuild"],
    },
    {
      id: "q.m08.l2-interview", category: "caching", difficulty: "l5", format: "open", lessonId: "m08-redis-l2",
      prompt: { en: "Interview: “Redis is both your admission store and your read cache. How do you keep a read-cache problem from hurting registration?”", zh: "面试：“Redis 既是准入存储又是读缓存。如何防止读缓存的问题伤害报名？”" },
      hints: [{ en: "Connections, timeouts, key space, breaker, and the semantic boundary.", zh: "连接、超时、Key 空间、断路器，以及语义边界。" }],
      explanation: { en: "Isolation at every level: connection, timeouts, keys, failure handling and semantics.", zh: "每个层面的隔离：连接、超时、Key、故障处理与语义。" },
      rubric: [
        { en: "Dedicated Lettuce connection: 300 ms command, 500 ms connect, REJECT_COMMANDS", zh: "独立 Lettuce 连接：命令 300 毫秒、连接 500 毫秒、REJECT_COMMANDS" },
        { en: "Admission keeps its own connection and 2 s semantics", zh: "准入保留自己的连接与 2 秒语义" },
        { en: "Disjoint namespace `otc:read-cache:v1` vs `groupevent:*` (tested)", zh: "命名空间 `otc:read-cache:v1` 与 `groupevent:*` 不相交（有测试）" },
        { en: "Circuit breaker: 3 failures → skip 2 s; failures become fallbacks, not errors", zh: "断路器：3 次失败 → 跳过 2 秒；失败变成兜底而非错误" },
        { en: "Admission never reads the cache; C08: join confirmed during the fault", zh: "准入从不读缓存；C08：故障期间报名仍被确认" },
      ],
      modelAnswer: {
        en: "“Separate everything. The read cache builds its own Lettuce connection with a three-hundred-millisecond command timeout and rejects commands while disconnected; admission keeps its own connection. Keys live under otc:read-cache:v1, disjoint from groupevent keys — there's a test. A count-based breaker skips Redis for two seconds after three failures, and every failure becomes a bounded PostgreSQL read. Semantically, admission never reads the cache. In lab C08 we disabled the read-cache Redis for a minute and a registration still went from 202 to CONFIRMED.”",
        zh: "全面分离：读缓存自建 Lettuce 连接，命令超时 300 毫秒，断连时拒绝命令；准入保留自己的连接。Key 在 otc:read-cache:v1 下，与 groupevent 不相交（有测试）。计数型断路器在 3 次失败后跳过 Redis 2 秒，失败都变成受限回源。语义上准入从不读缓存。C08 中禁用读缓存 Redis 一分钟，报名仍从 202 变为 CONFIRMED。",
      },
      followUps: [{ en: "Your breaker has no half-open state. Is that a problem?", zh: "你的断路器没有半开状态，有问题吗？" }, { en: "What if Redis is slow but not failing?", zh: "如果 Redis 只是慢而没有失败呢？" }],
      refs: ["m08.redis-constructor", "m08.redis-call"],
    },
    {
      id: "q.m08.negative-what", category: "caching", difficulty: "intermediate", format: "multi", lessonId: "m08-negative-caching-penetration",
      prompt: { en: "Which of these can produce a negative (`negative = true`) entry in the event detail cache? (Select all.)", zh: "以下哪些会在活动详情缓存中产生负缓存（`negative = true`）条目？（多选）" },
      options: [
        { id: "a", text: { en: "The origin query completed and returned no row", zh: "源查询完成且没有返回行" }, correct: true, why: { en: "`rs.next()` false → `CacheEnvelope.negative`.", zh: "`rs.next()` 为 false → `CacheEnvelope.negative`。" } },
        { id: "b", text: { en: "The query timed out after 3 s", zh: "查询 3 秒后超时" }, correct: false, why: { en: "An exception propagates; nothing is cached.", zh: "异常向上传播；什么都不缓存。" } },
        { id: "c", text: { en: "The bulkhead refused the load", zh: "隔板拒绝了加载" }, correct: false, why: { en: "`CacheOriginSaturatedException` → 503, not cached.", zh: "`CacheOriginSaturatedException` → 503，不缓存。" } },
        { id: "d", text: { en: "Redis was unreachable", zh: "Redis 不可达" }, correct: false, why: { en: "Redis failure only means “load from origin”.", zh: "Redis 故障只意味着“回源”。" } },
      ],
      hints: [{ en: "Only a definite answer from the authority counts.", zh: "只有来自权威的明确答案才算。" }],
      explanation: { en: "Design doc §14: a negative is produced only when the origin explicitly says the row does not exist.", zh: "设计文档 §14：只有源明确说该行不存在时才产生负缓存。" },
      refs: ["m08.origin-load-detail"],
    },
    {
      id: "q.m08.negative-new-event", category: "caching", difficulty: "l4", format: "race", lessonId: "m08-negative-caching-penetration",
      prompt: { en: "Id X is unknown; a read caches a negative entry (revision 0) in L1 and L2. Then an admin creates event X. Before the relay runs, a reader asks for X. After the relay runs, another reader asks. What do they see?", zh: "id X 未知；一次读在 L1 和 L2 中缓存了负缓存（修订号 0）。随后管理员创建活动 X。relay 运行前有读者请求 X；relay 运行后又有读者请求。他们分别看到什么？" },
      options: [
        { id: "a", text: { en: "Both see the new event: INSERT deletes cache keys", zh: "两者都看到新活动：INSERT 会删除缓存 Key" }, correct: false, why: { en: "The database cannot touch Redis; the relay does.", zh: "数据库无法操作 Redis；由 relay 来做。" } },
        { id: "b", text: { en: "First 404 (inside the window), second the event (invalidation removed revision 0)", zh: "第一个 404（在窗口内），第二个看到活动（失效移除了修订号 0）" }, correct: true, why: { en: "rc-invalidate with revision 1 deletes the entry with v=\"0\"; L1 invalidate raises the watermark to 1.", zh: "带修订号 1 的 rc-invalidate 删除 v=\"0\" 的条目；L1 invalidate 把水位线提升到 1。" } },
        { id: "c", text: { en: "Both see 404 until the 10 s negative TTL expires", zh: "两者都看到 404，直到 10 秒负缓存 TTL 过期" }, correct: false, why: { en: "Invalidation does not wait for the TTL.", zh: "失效不会等待 TTL。" } },
      ],
      hints: [{ en: "Compare the outbox revision of a creation with the negative entry's revision.", zh: "比较创建产生的 Outbox 修订号与负缓存的修订号。" }],
      explanation: { en: "`anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated` asserts both halves.", zh: "`anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated` 断言了两部分。" },
      testIds: ["EventDetailCacheIntegrationTests#anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated"],
      refs: ["m10.invalidate-lua", "m10.v4-migration"],
    },
    {
      id: "q.m08.penetration-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m08-negative-caching-penetration",
      prompt: { en: "Interview: “Your detail endpoint is public. What happens if someone sends a million random UUIDs?”", zh: "面试：“你们的详情接口是公开的。如果有人发送一百万个随机 UUID 会怎样？”" },
      hints: [{ en: "Repeats vs distinct ids; memory bounds; database bounds; what is missing.", zh: "重复 vs 不同 id；内存上限；数据库上限；缺什么。" }],
      explanation: { en: "An honest answer separates what is protected (memory, DB concurrency) from what is not (DB work per distinct id, no rate limit).", zh: "诚实的回答要区分受保护的（内存、数据库并发）与不受保护的（每个不同 id 的数据库工作、无限流）。" },
      rubric: [
        { en: "Negative entries make repeats cheap (C12: 21 reads → 1 load)", zh: "负缓存让重复请求很便宜（C12：21 次读 → 1 次回源）" },
        { en: "Memory bounded: L1 5000; no watermark for revision 0; zero fence TTL 30 s", zh: "内存有界：L1 5000；修订号 0 不记水位线；零栅栏 TTL 30 秒" },
        { en: "Each distinct id costs 2 statements (metadata + fence recovery)", zh: "每个不同 id 花 2 条语句（元数据 + 栅栏恢复）" },
        { en: "Bulkhead 8 permits → 503 + Retry-After; cached details keep last-known seat counts", zh: "隔板 8 个许可 → 503 + Retry-After；已缓存详情保留最近已知座位数" },
        { en: "Not implemented: edge rate limit, Bloom filter", zh: "未实现：边缘限流、布隆过滤器" },
      ],
      commonMistakes: [{ en: "Saying negative caching “solves” it", zh: "说负缓存“解决了”这个问题" }, { en: "Forgetting the fence-recovery query", zh: "忘记栅栏恢复查询" }],
      modelAnswer: {
        en: "“Repeats are cheap: a not-found is cached three seconds locally and ten in Redis, so twenty-one reads of one id cost one load. Memory is bounded — Caffeine caps at five thousand, and the zero fence in Redis expires after thirty seconds; that one was a real bug we fixed. But a million distinct ids still means two queries each, the metadata and a fence-recovery revision query. The eight-permit bulkhead keeps that from exhausting the pool; overflow gets a 503 with Retry-After. What we'd add is edge rate limiting, maybe a Bloom filter — not built yet.”",
        zh: "重复请求便宜：不存在的结果本地缓存 3 秒、Redis 10 秒，同一 id 21 次读只回源一次。内存有界：Caffeine 上限 5000，Redis 中的零栅栏 30 秒过期（这是我们修过的真实 bug）。但一百万个不同 id 仍然各需两次查询：元数据和栅栏恢复的修订号查询。8 许可隔板防止耗尽连接池，溢出返回 503 + Retry-After。要补的是边缘限流、可能再加布隆过滤器——尚未实现。",
      },
      followUps: [{ en: "Why not skip the fence for unknown ids?", zh: "为什么不对未知 id 跳过栅栏？" }],
      refs: ["m08.origin-load-detail", "m10.init-fence-lua"],
    },
    {
      id: "q.m08.jitter-calc", category: "caching", difficulty: "intermediate", format: "complete", lessonId: "m08-breakdown-avalanche-ttl",
      prompt: { en: "`jitteredTtlMillis(Duration.ofSeconds(180), 0.2, r)` with `r = 0.25`. What value (in milliseconds) does it return?", zh: "`jitteredTtlMillis(Duration.ofSeconds(180), 0.2, r)`，其中 `r = 0.25`。返回多少毫秒？" },
      code: { lang: "java", code: "double factor = 1.0 + jitter * (2.0 * r - 1.0);\nreturn Math.max(1L, Math.round(base.toMillis() * factor));", caption: { en: "RedisReadCache#jitteredTtlMillis", zh: "RedisReadCache#jitteredTtlMillis" } },
      accepted: ["162000", "162000 ms", "162000ms", "162,000"],
      hints: [{ en: "2 × 0.25 − 1 = −0.5.", zh: "2 × 0.25 − 1 = −0.5。" }, { en: "factor = 1 + 0.2 × (−0.5) = 0.9.", zh: "factor = 1 + 0.2 × (−0.5) = 0.9。" }],
      explanation: { en: "180,000 × 0.9 = 162,000 ms. The full range for r ∈ [0,1) is 144,000 … 216,000 ms.", zh: "180,000 × 0.9 = 162,000 毫秒。r ∈ [0,1) 时完整范围是 144,000 … 216,000 毫秒。" },
      refs: ["m08.ttl-jitter"],
      testIds: ["RedisReadCacheIntegrationTests#thePositiveTtlIsJitteredWithinTheConfiguredBounds"],
    },
    {
      id: "q.m08.avalanche-mitigation", category: "caching", difficulty: "intermediate", format: "decision", lessonId: "m08-breakdown-avalanche-ttl",
      prompt: { en: "After a deployment, 2000 events are cached in Redis within the same minute. Which mechanism in this project keeps them from all expiring in the same second?", zh: "部署后，2000 个活动在同一分钟内被缓存进 Redis。本项目中哪个机制防止它们在同一秒全部过期？" },
      options: [
        { id: "a", text: { en: "Local single-flight", zh: "本地 single-flight" }, correct: false, why: { en: "It coalesces concurrent misses of one key; it does not change expiry times.", zh: "它合并同一 Key 的并发未命中；不改变过期时间。" } },
        { id: "b", text: { en: "±20 % TTL jitter in rc-populate's PEXPIRE", zh: "rc-populate 中 PEXPIRE 的 ±20% TTL 抖动" }, correct: true, why: { en: "Spreads expiries over 144–216 s.", zh: "把过期分散到 144–216 秒。" } },
        { id: "c", text: { en: "Caffeine's watermark", zh: "Caffeine 的水位线" }, correct: false, why: { en: "Watermarks order versions; they do not affect Redis TTLs.", zh: "水位线用于排序版本；不影响 Redis TTL。" } },
        { id: "d", text: { en: "The anti-entropy sweep", zh: "反熵扫描" }, correct: false, why: { en: "It heals L1 against fences; unrelated to expiry spread.", zh: "它根据栅栏修复 L1；与过期分散无关。" } },
      ],
      hints: [{ en: "Mass expiry is a timing problem, not a coordination problem.", zh: "集中过期是时间问题，而不是协调问题。" }],
      explanation: { en: "Avalanche → jitter. Breakdown → single-flight. Keep them apart.", zh: "雪崩 → 抖动。击穿 → single-flight。别混淆。" },
      refs: ["m08.ttl-jitter"],
    },
    {
      id: "q.m08.breakdown-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m08-breakdown-avalanche-ttl",
      prompt: { en: "Interview: “Explain cache penetration, breakdown and avalanche, and how your project handles each.”", zh: "面试：“解释缓存穿透、击穿和雪崩，以及你们项目如何处理每一个。”" },
      hints: [{ en: "Use a three-row table and finish with what is NOT implemented.", zh: "用三行表格回答，最后说明未实现的部分。" }],
      explanation: { en: "Precision plus honesty: one mechanism per problem, with code names and the gaps.", zh: "准确加诚实：每个问题一个机制，给出代码名称和缺口。" },
      rubric: [
        { en: "Penetration = non-existent keys → negative entries (3 s / 10 s), bounded", zh: "穿透 = 不存在的 Key → 负缓存（3 秒 / 10 秒），有界" },
        { en: "Breakdown = one hot key expiring → local single-flight + SET NX PX lock + double-check", zh: "击穿 = 单个热点 Key 过期 → 本地 single-flight + SET NX PX 锁 + 双重检查" },
        { en: "Avalanche = mass expiry or cache loss → ±20 % L2 jitter; L1 + breaker when Redis is gone", zh: "雪崩 = 集中过期或缓存丢失 → L2 ±20% 抖动；Redis 消失时依靠 L1 + 断路器" },
        { en: "Bulkhead (8 permits) behind all of them", zh: "所有问题背后都有隔板（8 个许可）" },
        { en: "Gaps: no L1 jitter, no refresh-ahead, no rate limit", zh: "缺口：无 L1 抖动、无提前刷新、无限流" },
      ],
      modelAnswer: {
        en: "“Penetration is ids that don't exist — we cache a negative answer, three seconds in Caffeine and ten in Redis. Breakdown is a hot key expiring — one leader per JVM via single-flight, and a Redis SET NX PX lock so one replica loads; C04 shows one load for two hundred readers. Avalanche is mass expiry — Redis TTLs are jittered plus or minus twenty percent — or Redis disappearing, where L1, the breaker and single-flight keep it bounded. An eight-permit bulkhead sits in front of PostgreSQL. We don't have L1 jitter, refresh-ahead or rate limiting.”",
        zh: "穿透是不存在的 id——缓存负结果，Caffeine 3 秒、Redis 10 秒。击穿是热点 Key 过期——single-flight 每 JVM 一个 leader，再用 Redis SET NX PX 锁让一个副本回源；C04 显示 200 个读者只回源一次。雪崩是集中过期——Redis TTL ±20% 抖动——或 Redis 消失，此时 L1、断路器和 single-flight 保持有界。PostgreSQL 前有 8 许可隔板。没有 L1 抖动、提前刷新或限流。",
      },
      followUps: [{ en: "Would you add jitter to L1 too?", zh: "你会给 L1 也加抖动吗？" }],
      refs: ["m08.ttl-jitter", "m09.single-flight"],
    },
    {
      id: "q.m08.seat-separate", category: "caching", difficulty: "foundation", format: "single", lessonId: "m08-metadata-vs-inventory",
      prompt: { en: "Why is `registeredCount` not part of the cached `EventDetailStatic`?", zh: "为什么 `registeredCount` 不属于缓存的 `EventDetailStatic`？" },
      options: [
        { id: "a", text: { en: "It is private data", zh: "它是隐私数据" }, correct: false, why: { en: "It is shown publicly; privacy is not the reason.", zh: "它是公开展示的；隐私不是原因。" } },
        { id: "b", text: { en: "It changes on every registration, so caching it with metadata would invalidate the entry constantly", zh: "它在每次报名时都会变，和元数据一起缓存会让条目不停失效" }, correct: true, why: { en: "Design doc §9 / ADR-4.", zh: "设计文档 §9 / ADR-4。" } },
        { id: "c", text: { en: "Redis cannot store integers", zh: "Redis 不能存整数" }, correct: false, why: { en: "It can; the issue is change rate.", zh: "可以存；问题在于变化频率。" } },
      ],
      hints: [{ en: "Compare how often title and seats_taken change.", zh: "比较标题和 seats_taken 的变化频率。" }],
      explanation: { en: "The revision trigger ignores `seats_taken`, so metadata stays warm through a rush; the count has its own 1 s local cache.", zh: "修订触发器忽略 `seats_taken`，元数据在高峰期保持热；计数有自己的 1 秒本地缓存。" },
      refs: ["m08.detail-static", "m08.seat-cache"],
    },
    {
      id: "q.m08.seat-staleness", category: "caching", difficulty: "intermediate", format: "predict", lessonId: "m08-metadata-vs-inventory",
      prompt: { en: "A registration is admitted in Redis at t = 0. Roughly when can the detail page's `registeredCount` reflect it, under normal conditions?", zh: "一次报名在 t = 0 于 Redis 中被准入。正常情况下，详情页的 `registeredCount` 大约何时能反映它？" },
      options: [
        { id: "a", text: { en: "Immediately — it reads the Redis admission counter", zh: "立即——它读取 Redis 准入计数器" }, correct: false, why: { en: "It reads `seats_taken` from PostgreSQL through SeatCountCache.", zh: "它通过 SeatCountCache 从 PostgreSQL 读取 `seats_taken`。" } },
        { id: "b", text: { en: "Within about 2 s: ~1 s persistence lag + up to 1 s seat-cache TTL", zh: "约 2 秒内：约 1 秒持久化延迟 + 最多 1 秒座位缓存 TTL" }, correct: true, why: { en: "Design doc §9 and §13.", zh: "设计文档 §9 和 §13。" } },
        { id: "c", text: { en: "After the 15 s L1 TTL", zh: "15 秒 L1 TTL 之后" }, correct: false, why: { en: "The count is not in the metadata L1.", zh: "计数不在元数据 L1 中。" } },
        { id: "d", text: { en: "Only after an outbox invalidation", zh: "只有在 Outbox 失效之后" }, correct: false, why: { en: "Seat changes write no outbox rows.", zh: "座位变化不写 Outbox 行。" } },
      ],
      hints: [{ en: "Two delays add up: the consumer, then the cache.", zh: "两段延迟相加：消费者，然后缓存。" }],
      explanation: { en: "And up to 60 s only if the bulkhead refuses a reload and the last-known value is shown.", zh: "只有隔板拒绝重新加载并显示最近已知值时，才可能长达 60 秒。" },
      refs: ["m08.seat-cache"],
    },
    {
      id: "q.m08.metadata-interview", category: "caching", difficulty: "l4", format: "open", lessonId: "m08-metadata-vs-inventory",
      prompt: { en: "Interview: “How do you cache an object where one field changes constantly and the rest almost never?”", zh: "面试：“一个对象中有一个字段经常变、其余几乎不变，你怎么缓存？”" },
      hints: [{ en: "Split; explain how the version ignores the volatile field; give the freshness bound.", zh: "拆分；说明版本如何忽略易变字段；给出新鲜度上限。" }],
      explanation: { en: "Split by volatility, give each part its own consistency mechanism, and keep the volatile part out of decisions.", zh: "按易变性拆分，每部分有自己的一致性机制，并让易变部分不参与决策。" },
      rubric: [
        { en: "Split metadata (EventDetailStatic) from registeredCount", zh: "把元数据（EventDetailStatic）与 registeredCount 拆开" },
        { en: "Trigger revision ignores seats_taken/updated_at; no outbox row on seat changes (tested)", zh: "触发器修订号忽略 seats_taken/updated_at；座位变化不写 Outbox 行（有测试）" },
        { en: "SeatCountCache: local, 1 s, no fence; Caffeine get-with-loader coalesces", zh: "SeatCountCache：本地、1 秒、无栅栏；Caffeine get-with-loader 合并加载" },
        { en: "Last-known fallback up to 60 s when the bulkhead refuses", zh: "隔板拒绝时最近已知值兜底最长 60 秒" },
        { en: "Display-only; admission uses Redis + guarded UPDATE", zh: "只用于展示；准入使用 Redis + 条件 UPDATE" },
      ],
      modelAnswer: {
        en: "“I split it. The event's eleven static fields are a record cached in all layers with a revision; the database trigger bumps the revision only on those columns, so a registration doesn't invalidate anything. The seat count has its own Caffeine cache, one second, local, no fence — its freshness is about two seconds including the consumer lag. If the database bulkhead is saturated, we show the last known count for up to a minute rather than fail. The count is display-only; admission never uses it.”",
        zh: "拆开。活动的 11 个静态字段是一个 record，在各层缓存并带修订号；数据库触发器只在这些列变化时提升修订号，所以报名不会让任何东西失效。座位数有自己的 Caffeine 缓存：1 秒、本地、无栅栏，含消费者延迟在内新鲜度约 2 秒。数据库隔板饱和时，显示最近已知值最长一分钟而不是失败。这个数字只用于展示，准入从不使用。",
      },
      followUps: [{ en: "Why not put the count in Redis too?", zh: "为什么不把计数也放进 Redis？" }],
      refs: ["m08.seat-cache", "m10.v4-migration"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m08.four-layers", topic: "caching", front: { en: "Name the four layers of the event read path and which one is authoritative.", zh: "说出活动读路径的四层，以及哪一层是权威。" }, back: { en: "L0 RequestScopedCache (request), L1 CaffeineEventCache (JVM), L2 RedisReadCache (shared), L3 PostgreSQL via EventOriginLoader — the only authority. Three caches + one authority.", zh: "L0 RequestScopedCache（请求）、L1 CaffeineEventCache（JVM）、L2 RedisReadCache（共享）、L3 经 EventOriginLoader 的 PostgreSQL——唯一权威。三层缓存 + 一个权威。" }, ref: "m08.detail-class-doc", terms: ["cache-aside"] },
    { id: "fc.m08.l1-config", topic: "caching", front: { en: "L1 Caffeine defaults?", zh: "L1 Caffeine 的默认值？" }, back: { en: "maxSize 5000, positive TTL 15 s, negative TTL 3 s, reads do not extend, watermark retention 10 min.", zh: "maxSize 5000、正向 TTL 15 秒、负向 TTL 3 秒、读取不延长、水位线保留 10 分钟。" }, ref: "m08.props-l1-l2" },
    { id: "fc.m08.l2-config", topic: "caching", front: { en: "L2 Redis TTLs and connection limits?", zh: "L2 Redis 的 TTL 和连接限制？" }, back: { en: "Positive 180 s, negative 10 s, both ±20 % jitter; dedicated connection: 300 ms command, 500 ms connect, REJECT_COMMANDS; breaker 3 failures → 2 s open.", zh: "正向 180 秒、负向 10 秒，均 ±20% 抖动；独立连接：命令 300 毫秒、连接 500 毫秒、REJECT_COMMANDS；断路器 3 次失败 → 打开 2 秒。" }, ref: "m08.props-l1-l2" },
    { id: "fc.m08.negative", topic: "caching", front: { en: "What is a negative cache entry here, and what produces it?", zh: "这里的负缓存条目是什么？由什么产生？" }, back: { en: "A CacheEnvelope with negative = true, payload null, revision 0 — produced only when the origin query completed and found no row.", zh: "negative = true、payload 为空、修订号 0 的 CacheEnvelope——只有源查询完成且没找到行时才产生。" }, ref: "m08.envelope", terms: ["negative caching"] },
    { id: "fc.m08.trio", topic: "caching", front: { en: "Penetration vs breakdown vs avalanche — one mitigation each in this project?", zh: "穿透 vs 击穿 vs 雪崩——本项目各一个防护？" }, back: { en: "Penetration → negative entries. Breakdown → single-flight + Redis lock. Avalanche → ±20 % L2 TTL jitter (and L1 survival when Redis is gone).", zh: "穿透 → 负缓存。击穿 → single-flight + Redis 锁。雪崩 → L2 TTL ±20% 抖动（Redis 消失时依靠 L1）。" } },
    { id: "fc.m08.jitter-formula", topic: "caching", front: { en: "The jitter formula and range for a 180 s base?", zh: "抖动公式以及 180 秒基准下的范围？" }, back: { en: "factor = 1 + 0.2 × (2r − 1), r ∈ [0,1) → 144,000 … 216,000 ms.", zh: "factor = 1 + 0.2 × (2r − 1)，r ∈ [0,1) → 144,000 … 216,000 毫秒。" }, ref: "m08.ttl-jitter", terms: ["TTL jitter"] },
    { id: "fc.m08.seat-cache", topic: "caching", front: { en: "Why is the seat count cached separately, and how?", zh: "座位数为什么单独缓存？怎么缓存？" }, back: { en: "It changes on every registration. SeatCountCache: JVM-local Caffeine, 1 s TTL, no Redis/revision/fence, last-known fallback up to 60 s when the bulkhead refuses; display-only.", zh: "它每次报名都会变。SeatCountCache：JVM 本地 Caffeine、1 秒 TTL、无 Redis/修订号/栅栏，隔板拒绝时最近已知值兜底最长 60 秒；只用于展示。" }, ref: "m08.seat-cache" },
    { id: "fc.m08.codec", topic: "caching", front: { en: "How does EnvelopeCodec treat an untrusted Redis value?", zh: "EnvelopeCodec 如何对待不可信的 Redis 值？" }, back: { en: "Reads one fixed record type (no default typing). Unparseable, other schema/resource/key, or inconsistent → empty (a miss) + counted deserialize error.", zh: "只读取一个固定的 record 类型（不开默认类型）。无法解析、schema/resource/key 不同或自相矛盾 → 空（未命中）+ 计数反序列化错误。" }, ref: "m08.codec" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.cache-aside", en: "Cache-aside", zh: "旁路缓存", definition: { en: "The application reads the cache, loads the origin on a miss, stores the copy, and invalidates it on writes. The database stays authoritative.", zh: "应用先读缓存，未命中时回源加载并存储副本，写入时使其失效。数据库仍是权威。" }, projectExample: { en: "EventDetailCache: L0 → L1 → L2 → PostgreSQL, invalidated through the outbox relay.", zh: "EventDetailCache：L0 → L1 → L2 → PostgreSQL，通过 Outbox relay 失效。" }, pronunciation: "cash-uh-SIDE", lessonIds: ["m08-why-cache", "m08-four-layer-read-path"] },
    { id: "g.m08-hit-ratio", en: "Hit ratio (conditional vs end-to-end)", zh: "命中率（条件 vs 端到端）", definition: { en: "Conditional per layer = hits / requests that reached that layer. End-to-end effective = 1 − origin reads / all logical reads.", zh: "每层条件命中率 = 命中 / 到达该层的请求。端到端有效命中率 = 1 − 回源次数 / 全部逻辑读。" }, projectExample: { en: "C04 full config, 200 readers: 1 origin load → 99.5 % effective hit ratio.", zh: "C04 完整配置、200 个读者：1 次回源 → 有效命中率 99.5%。" }, lessonIds: ["m08-why-cache"] },
    { id: "g.negative-caching", en: "Negative caching", zh: "空值缓存（负缓存）", definition: { en: "Caching the answer “this does not exist” for a short time, so repeated lookups of a missing key do not reach the origin.", zh: "短时间缓存“该数据不存在”的答案，使对缺失 Key 的重复查询不再回源。" }, projectExample: { en: "CacheEnvelope.negative: revision 0, L1 3 s, L2 10 s.", zh: "CacheEnvelope.negative：修订号 0、L1 3 秒、L2 10 秒。" }, lessonIds: ["m08-negative-caching-penetration"] },
    { id: "g.cache-penetration", en: "Cache penetration", zh: "缓存穿透", definition: { en: "Requests for keys that never exist always miss the cache and reach the database.", zh: "请求永远不存在的 Key，每次都绕过缓存打到数据库。" }, projectExample: { en: "Lab C12 sends 1000 and 7000 random UUIDs to the public detail endpoint.", zh: "实验 C12 向公开详情接口发送 1000 和 7000 个随机 UUID。" }, lessonIds: ["m08-negative-caching-penetration", "m08-breakdown-avalanche-ttl"] },
    { id: "g.cache-breakdown", en: "Cache breakdown", zh: "缓存击穿", definition: { en: "One very hot key expires and many concurrent readers miss it at the same moment. Close to “stampede” / “thundering herd”.", zh: "一个极热的 Key 过期，大量并发读者在同一时刻未命中。与“踩踏 / 惊群”相近。" }, projectExample: { en: "Handled by LocalSingleFlight and the Redis rebuild lock (C04, C05).", zh: "由 LocalSingleFlight 与 Redis 重建锁处理（C04、C05）。" }, lessonIds: ["m08-breakdown-avalanche-ttl"] },
    { id: "g.cache-avalanche", en: "Cache avalanche", zh: "缓存雪崩", definition: { en: "Many keys expire at the same time, or the cache becomes unavailable, so the database receives the combined miss traffic.", zh: "大量 Key 同时过期，或缓存整体不可用，数据库承受合并后的未命中流量。" }, projectExample: { en: "±20 % jitter on L2 TTLs; L1 + circuit breaker + single-flight when Redis is down (C08).", zh: "L2 TTL ±20% 抖动；Redis 宕机时依靠 L1 + 断路器 + single-flight（C08）。" }, lessonIds: ["m08-breakdown-avalanche-ttl"] },
    { id: "g.ttl-jitter", en: "TTL jitter", zh: "TTL 抖动", definition: { en: "Adding a random offset to each entry's lifetime so entries written together do not expire together.", zh: "给每个条目的寿命加上随机偏移，使一起写入的条目不会一起过期。" }, projectExample: { en: "RedisReadCache.jitteredTtlMillis: 180 s ± 20 %.", zh: "RedisReadCache.jitteredTtlMillis：180 秒 ± 20%。" }, pronunciation: "JIT-er", lessonIds: ["m08-breakdown-avalanche-ttl", "m08-redis-l2"] },
    { id: "g.m08-circuit-breaker", en: "Circuit breaker (read-cache Redis)", zh: "断路器（读缓存 Redis）", definition: { en: "After repeated failures, skip a dependency for a while and fail immediately instead of waiting for timeouts.", zh: "连续失败后，暂时跳过某个依赖并立即失败，而不是等待超时。" }, projectExample: { en: "RedisReadCache.call: 3 consecutive failures → Redis skipped for 2 s (`circuit_open`).", zh: "RedisReadCache.call：连续 3 次失败 → 跳过 Redis 2 秒（`circuit_open`）。" }, lessonIds: ["m08-redis-l2"] },
  ],
}

export default bundle
