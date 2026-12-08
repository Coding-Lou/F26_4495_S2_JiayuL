import type { ContentBundle } from "../schema"

/**
 * Module m02 — Java Concurrency and the JVM.
 * Real code: LocalSingleFlight (CompletableFuture + ConcurrentHashMap), EventOriginLoader (Semaphore),
 * GroupEventStreamMetrics (synchronized + volatile), CacheInvalidationRelay (AtomicLong CAS, batch budget),
 * test start gates (CountDownLatch), and the scheduler-contention finding of the cache release hardening.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m02-threads-races
    {
      id: "m02-threads-races",
      moduleId: "m02",
      order: 10,
      title: { en: "Threads in activity-service and why races happen", zh: "activity-service 中的线程，以及竞态为何发生" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m00-registration-problem", "m01-streams-immutability"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "When 200 people press Join, activity-service does not handle them one after another: many **threads** run the same code at the same time. If that code reads and writes shared memory without care, it produces wrong answers that never appear in a single-user test. Before you can reason about Redis or PostgreSQL concurrency, you must know which threads exist **inside one JVM** and what they share.",
        zh: "当 200 人点击 Join 时，activity-service 不是一个接一个地处理：许多**线程**同时执行同一段代码。如果这段代码不加小心地读写共享内存，就会产生单用户测试中永远不会出现的错误结果。在推理 Redis 或 PostgreSQL 的并发之前，你必须知道**一个 JVM 内部**有哪些线程、它们共享什么。",
      },
      prerequisiteKnowledge: {
        en: "*The registration problem* (check-then-act). Basic Java objects and fields. Immutability from Module 01.",
        zh: "《报名问题》（检查再执行）。Java 对象与字段基础。模块 01 的不可变性。",
      },
      naive: {
        explanation: {
          en: "The classic shared-counter bug: `count++` looks like one operation but is three (read, add, write). Two threads can read the same value and both write `value + 1`.",
          zh: "经典的共享计数器 bug：`count++` 看起来是一个操作，实际是三个（读、加、写）。两个线程可能读到同一个值，然后都写入 `value + 1`。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "A lost update in plain Java (NOT project code)", zh: "纯 Java 中的丢失更新（非项目代码）" },
          code: `class SeatCounter {
    private int remaining = 10;
    boolean tryTake() {
        if (remaining > 0) {      // read
            remaining--;          // read, subtract, write — not atomic
            return true;
        }
        return false;
    }
}
// 200 threads calling tryTake() can return true more than 10 times,
// and "remaining" can end negative or at a wrong value.`,
        },
      },
      failure: {
        explanation: {
          en: "Two failures hide in that code: **atomicity** (check and decrement are separate, so two threads both pass `remaining > 0`) and **visibility** (without synchronization a thread may keep using a stale value of `remaining` from its CPU cache or a compiler optimisation). Both are invisible in single-threaded tests and appear only under load.",
          zh: "这段代码中隐藏了两种失败：**原子性**（检查和递减是分开的，两个线程都能通过 `remaining > 0`）和**可见性**（没有同步时，一个线程可能一直使用 CPU 缓存或编译器优化中 `remaining` 的过期值）。两者在单线程测试中都看不见，只在负载下出现。",
        },
        playgroundId: "a-db-concurrency",
      },
      solution: {
        en: "**Threads that exist in a running activity-service (one JVM):**\n\n- **HTTP request threads** — Spring Boot's embedded Tomcat serves each request on a pooled thread (Tomcat's default maximum is 200). `GroupEventController.join` runs on them, many at once. Controllers and services are **singletons** shared by all of them, which is why they hold only `final` collaborators and no per-request mutable fields.\n- **Scheduler threads** — `@EnableScheduling` on `ActivityServiceApplication` runs `@Scheduled` methods: the registration stream poller, the cache invalidation relay, the L1 reconciler, and (when enabled) the domain-outbox maintenance. Their pool size is the subject of *Scheduler contention*.\n- **Kafka listener container thread** — `CdcCacheInvalidationConsumer.onRecord` with `concurrency = \"1\"` (only in CDC/BOTH invalidation mode).\n- **Redis client I/O threads** (Lettuce, Spring Boot's default client) and the **Redis Pub/Sub listener container** (`RedisMessageListenerContainer` for cache invalidation messages).\n- **Prometheus scrape** — gauge callbacks such as `GroupEventStreamMetrics` run on whatever thread serves `/actuator/prometheus`.\n\n**What they share** is heap objects: `LocalSingleFlight`'s map, Caffeine caches, metric counters, lab switches. Each shared mutable object in this code base uses a concurrency tool — `ConcurrentHashMap`, `CompletableFuture`, `Semaphore`, `AtomicLong`, `volatile`, `synchronized` — taught in the next lessons.\n\n**The most important design decision is to avoid shared mutable state for the business invariant at all.** The seat counter does **not** live in a Java field: it lives in Redis (atomic Lua) and PostgreSQL (atomic conditional UPDATE), because a Java lock protects only one JVM and the service may run several instances (see *Single JVM vs many instances*).",
        zh: "**一个运行中的 activity-service（一个 JVM）里有哪些线程：**\n\n- **HTTP 请求线程**——Spring Boot 内嵌的 Tomcat 用线程池中的线程处理每个请求（Tomcat 默认最大 200 个）。`GroupEventController.join` 在这些线程上同时运行。Controller 和 Service 是被所有线程共享的**单例**，所以它们只持有 `final` 协作者，没有按请求变化的可变字段。\n- **调度线程**——`ActivityServiceApplication` 上的 `@EnableScheduling` 运行 `@Scheduled` 方法：报名 Stream poller、缓存失效 relay、L1 reconciler，以及（启用时）领域 Outbox 维护任务。它们的线程池大小就是《调度器争用》的主题。\n- **Kafka 监听容器线程**——`CdcCacheInvalidationConsumer.onRecord`，`concurrency = \"1\"`（仅在 CDC/BOTH 失效模式下）。\n- **Redis 客户端 I/O 线程**（Lettuce，Spring Boot 默认客户端）和 **Redis Pub/Sub 监听容器**（用于缓存失效消息的 `RedisMessageListenerContainer`）。\n- **Prometheus 抓取**——像 `GroupEventStreamMetrics` 这样的 gauge 回调，运行在处理 `/actuator/prometheus` 的线程上。\n\n**它们共享**的是堆上的对象：`LocalSingleFlight` 的 Map、Caffeine 缓存、指标计数器、实验室开关。代码库中每个共享的可变对象都使用了某种并发工具——`ConcurrentHashMap`、`CompletableFuture`、`Semaphore`、`AtomicLong`、`volatile`、`synchronized`——后续课程会讲。\n\n**最重要的设计决策是：业务不变量根本不放在共享可变状态里。** 座位计数器**不**存在 Java 字段中：它存在 Redis（原子 Lua）和 PostgreSQL（原子条件 UPDATE）中，因为 Java 锁只保护一个 JVM，而服务可能运行多个实例（见《单 JVM vs 多实例》）。",
      },
      sourceRefs: [
        { ref: "m00.activity-app", note: { en: "`@EnableScheduling` creates the scheduler threads that run every `@Scheduled` method in this service.", zh: "`@EnableScheduling` 创建了运行本服务中所有 `@Scheduled` 方法的调度线程。" } },
        { ref: "m02.cdc-listener", note: { en: "`concurrency = \"1\"`: one Kafka consumer thread per JVM for CDC records; the acknowledgement happens only after the effect succeeded.", zh: "`concurrency = \"1\"`：每个 JVM 一个 Kafka 消费线程处理 CDC 记录；只有在效果成功后才确认。" } },
        { ref: "m02.seatstore-test-gate", note: { en: "Tests create real races on purpose: a fixed pool of up to 32 threads, all blocked on one `CountDownLatch` until `start.countDown()` releases them together.", zh: "测试故意制造真实竞态：一个最多 32 个线程的固定线程池，所有线程都阻塞在一个 `CountDownLatch` 上，直到 `start.countDown()` 同时放行。" } },
      ],
      recall: [
        { prompt: { en: "Name four kinds of threads that run code in activity-service.", zh: "说出 activity-service 中运行代码的四类线程。" }, answer: { en: "Tomcat request threads, scheduler threads (@Scheduled), the Kafka listener container thread (CDC mode), Redis client/pub-sub listener threads (and the Prometheus scrape thread for gauges).", zh: "Tomcat 请求线程、调度线程（@Scheduled）、Kafka 监听容器线程（CDC 模式）、Redis 客户端/Pub-Sub 监听线程（以及 gauge 的 Prometheus 抓取线程）。" } },
        { prompt: { en: "Why is the seat counter not a Java field protected by a lock?", zh: "为什么座位计数器不是一个用锁保护的 Java 字段？" }, answer: { en: "A Java lock works only inside one JVM; with several instances each would have its own counter. Redis Lua and PostgreSQL provide atomicity shared by all instances.", zh: "Java 锁只在一个 JVM 内有效；多个实例时每个实例都有自己的计数器。Redis Lua 和 PostgreSQL 提供所有实例共享的原子性。" } },
      ],
      quizIds: ["q.m02.count-plus-plus", "q.m02.which-threads"],
      summary: {
        keyPoints: [
          { en: "Races need two ingredients: shared mutable state and non-atomic or invisible access.", zh: "竞态需要两个条件：共享可变状态，以及非原子或不可见的访问。" },
          { en: "Singleton services are shared by all request threads: keep them stateless.", zh: "单例服务被所有请求线程共享：保持无状态。" },
          { en: "The business invariant lives in Redis/PostgreSQL, not in a Java field.", zh: "业务不变量存在 Redis/PostgreSQL 中，而不是 Java 字段。" },
        ],
        misconceptions: [
          { en: "\"Each request has its own service object.\" — Spring beans are singletons by default.", zh: "“每个请求都有自己的 service 对象。”——Spring Bean 默认是单例。" },
        ],
      },
      glossary: ["g.m02-race-condition", "g.m02-thread-pool"],
      playgrounds: ["a-db-concurrency"],
    },

    // ------------------------------------------------------------------ m02-jmm-visibility
    {
      id: "m02-jmm-visibility",
      moduleId: "m02",
      order: 20,
      title: { en: "The Java Memory Model: visibility, volatile and happens-before", zh: "Java 内存模型：可见性、volatile 与 happens-before" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m02-threads-races"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "The Performance Lab can flip a switch (`CacheLabControls.reconcileEnabled = false`) on one HTTP thread while the reconciler reads it on a scheduler thread. If the reader never *sees* the new value, the experiment measures the wrong thing. In general: **when one thread writes, when is another thread guaranteed to see it?** The Java Memory Model (JMM) answers that.",
        zh: "性能实验室可以在一个 HTTP 线程上翻转开关（`CacheLabControls.reconcileEnabled = false`），而 reconciler 在调度线程上读取它。如果读取方永远*看不到*新值，实验测量的就是错误的东西。一般地说：**一个线程写入后，另一个线程何时一定能看到？** Java 内存模型（JMM）回答了这个问题。",
      },
      prerequisiteKnowledge: {
        en: "*Threads and races.* CPUs have caches and compilers reorder instructions; without rules, a write may sit in a core's cache or be reordered.",
        zh: "《线程与竞态》。CPU 有缓存，编译器会重排指令；没有规则时，写入可能停留在某个核心的缓存中或被重排。",
      },
      solution: {
        en: "**Happens-before** is the JMM's guarantee: if action A *happens-before* B, then B sees A's effects. Without a happens-before edge, a thread may see stale values or writes in a surprising order. The edges you will use most:\n\n1. **Program order** within one thread.\n2. **Monitor lock**: unlocking a `synchronized` block happens-before a later lock of the same monitor.\n3. **`volatile`**: a write to a volatile field happens-before every later read of it.\n4. **Thread start/join**, **`Future.get` / `CompletableFuture.complete` → `get`**, **`CountDownLatch.countDown` → `await` returning**, and **putting into a `ConcurrentHashMap` → a later get of that key**.\n\nEdges are transitive, which is how values *published* through one of these become visible together with everything written before.\n\n**In the project:**\n\n- `CacheLabControls` stores its switches (`strategy`, `redisFaultUntilMillis`, `reconcileEnabled`, …) in **`volatile`** fields: written by a lab HTTP request, read by request and scheduler threads. Each is an independent flag, so visibility is all that is needed.\n- `GroupEventStreamMetrics` writes `length`, `lag`, `dlqLength` **inside** `synchronized (lock)` but declares them `volatile`, so `Gauge` readers can read the latest value **without** taking the lock; `lastRefreshNanos` and `everRefreshed` are only touched under the lock, so they need no `volatile`.\n- `LocalSingleFlight`: the leader's `mine.complete(value)` happens-before every follower's `leader.get(...)` returning, so followers see a fully built value.\n- Tests: `leaderRunning.countDown()` happens-before `leaderRunning.await()` returns, so the test thread knows the leader is inside the loader.\n\n**What `volatile` does NOT do:** it does not make `count++` atomic. Visibility ≠ atomicity. For compound actions use a lock or an atomic class (next lesson).",
        zh: "**Happens-before** 是 JMM 的保证：如果操作 A *happens-before* B，那么 B 能看到 A 的效果。没有 happens-before 关系时，一个线程可能看到过期值，或以意外顺序看到写入。最常用的关系：\n\n1. 同一线程内的**程序顺序**。\n2. **监视器锁**：释放 `synchronized` 块 happens-before 之后对同一监视器的加锁。\n3. **`volatile`**：对 volatile 字段的写 happens-before 之后对它的每一次读。\n4. **线程 start/join**、**`Future.get` / `CompletableFuture.complete` → `get`**、**`CountDownLatch.countDown` → `await` 返回**，以及**放入 `ConcurrentHashMap` → 之后对该 Key 的 get**。\n\n这些关系具有传递性，所以通过其中之一*发布*的值，会连同其之前写入的所有内容一起变得可见。\n\n**在项目中：**\n\n- `CacheLabControls` 把开关（`strategy`、`redisFaultUntilMillis`、`reconcileEnabled`……）存在 **`volatile`** 字段中：由实验室 HTTP 请求写入，由请求线程和调度线程读取。每个都是独立标志，所以只需要可见性。\n- `GroupEventStreamMetrics` 在 `synchronized (lock)` **内部**写入 `length`、`lag`、`dlqLength`，但把它们声明为 `volatile`，这样 `Gauge` 读取方**无需**加锁就能读到最新值；`lastRefreshNanos` 和 `everRefreshed` 只在锁内访问，所以不需要 `volatile`。\n- `LocalSingleFlight`：leader 的 `mine.complete(value)` happens-before 每个 follower 的 `leader.get(...)` 返回，所以 follower 看到的是完整构建好的值。\n- 测试：`leaderRunning.countDown()` happens-before `leaderRunning.await()` 返回，所以测试线程知道 leader 已在 loader 内部。\n\n**`volatile` 做不到的事：**它不能让 `count++` 变成原子的。可见性 ≠ 原子性。复合操作要用锁或原子类（下一课）。",
      },
      sourceRefs: [
        { ref: "m02.lab-controls-volatile", note: { en: "Independent flags written by one thread and read by others: `volatile` is the right, cheapest tool. Nothing reads two of them and expects them to be consistent with each other.", zh: "由一个线程写、多个线程读的独立标志：`volatile` 是正确且成本最低的工具。没有代码同时读取其中两个并期望它们彼此一致。" } },
        { ref: "m02.stream-metrics-fields", note: { en: "A mixed pattern: a private lock object for the refresh, `volatile` for the values that gauges read lock-free. Fields used only under the lock are plain.", zh: "混合模式：刷新时使用私有锁对象，gauge 无锁读取的值用 `volatile`。只在锁内使用的字段是普通字段。" } },
        { ref: "m02.stream-metrics-refresh", note: { en: "Check-then-act done safely: the staleness check and the refresh happen in one `synchronized` block, so two concurrent scrapes cannot both refresh.", zh: "安全的检查再执行：过期检查和刷新在同一个 `synchronized` 块中，所以两个并发抓取不会都去刷新。" } },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "The classic visibility bug (NOT project code)", zh: "经典可见性 bug（非项目代码）" },
          code: `class Worker implements Runnable {
    private boolean stop;            // missing volatile
    public void run() { while (!stop) { /* work */ } }   // may loop forever: JIT can hoist the read
    void requestStop() { stop = true; }
}
// Fix: private volatile boolean stop;  (a volatile write happens-before the next volatile read)`,
        },
      ],
      recall: [
        { prompt: { en: "Define happens-before in one sentence.", zh: "用一句话定义 happens-before。" }, answer: { en: "A JMM ordering guarantee: if A happens-before B, B is guaranteed to see A's writes.", zh: "JMM 的顺序保证：如果 A happens-before B，B 一定能看到 A 的写入。" } },
        { prompt: { en: "Why are the gauge values in GroupEventStreamMetrics volatile even though they are written under a lock?", zh: "为什么 GroupEventStreamMetrics 中 gauge 的值在锁内写入，却还要声明为 volatile？" }, answer: { en: "Because readers access them without the lock; volatile gives those lock-free reads a happens-before edge from the write.", zh: "因为读取方不加锁访问它们；volatile 为这些无锁读取提供了来自写入的 happens-before 关系。" } },
      ],
      quizIds: ["q.m02.volatile-atomic", "q.m02.happens-before-future"],
      summary: {
        keyPoints: [
          { en: "Visibility needs a happens-before edge: lock, volatile, start/join, futures, latches, concurrent collections.", zh: "可见性需要 happens-before 关系：锁、volatile、start/join、Future、Latch、并发集合。" },
          { en: "volatile = visibility and ordering for one variable; not atomicity.", zh: "volatile = 单个变量的可见性和有序性；不是原子性。" },
        ],
        misconceptions: [
          { en: "\"volatile makes increments safe.\" — It does not; use AtomicLong or a lock.", zh: "“volatile 让自增变安全。”——不会；要用 AtomicLong 或锁。" },
        ],
      },
      glossary: ["g.m02-happens-before", "g.m02-volatile"],
    },

    // ------------------------------------------------------------------ m02-locks-atomics
    {
      id: "m02-locks-atomics",
      moduleId: "m02",
      order: 30,
      title: { en: "synchronized, atomics and compare-and-set", zh: "synchronized、原子类与比较并设置（CAS）" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m02-jmm-visibility"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "While Redis is down, the cache relay fails every 200 ms. Logging a WARN every time would flood the logs (the release hardening found exactly this: \"While Redis is down, the relay logged one WARN every 200 ms\"). The fix — *at most one warning every 30 s* — is a tiny concurrency problem: several threads may fail at once, and exactly one should log. How do you make such a decision without a heavyweight lock?",
        zh: "Redis 宕机期间，缓存 relay 每 200 ms 失败一次。每次都记一条 WARN 会淹没日志（发布加固时正好发现了这个问题：“Redis 宕机时，relay 每 200 ms 记一条 WARN”）。修复——*每 30 秒最多一条警告*——是一个小小的并发问题：可能有多个线程同时失败，只能有一个去记日志。如何在不用重量级锁的情况下做出这样的决定？",
      },
      prerequisiteKnowledge: {
        en: "*The Java Memory Model* (happens-before, volatile is not atomic).",
        zh: "《Java 内存模型》（happens-before、volatile 不是原子的）。",
      },
      solution: {
        en: "**`synchronized`** gives mutual exclusion *and* visibility: only one thread runs the block per monitor, and the unlock happens-before the next lock. `GroupEventStreamMetrics` uses a **private lock object** (`private final Object lock = new Object()`), not `this`, so no outside code can accidentally lock on it. Use it when an invariant spans several fields or a check-then-act must be atomic (the staleness check + refresh).\n\n**Atomic classes** (`AtomicInteger`, `AtomicLong`, …) give lock-free atomic operations on one variable using the CPU's **compare-and-set (CAS)** instruction: `compareAndSet(expected, new)` succeeds only if the current value is still `expected`.\n\nThe relay's warning limiter is a textbook CAS use:\n\n```java\nlong now = System.nanoTime();\nlong last = lastWarnNanos.get();\nif (now - last > WARN_EVERY.toNanos() && lastWarnNanos.compareAndSet(last, now)) {\n    log.warn(...);\n}\n```\n\nIf two threads both see that 30 s have passed, both try `compareAndSet(last, now)`; only the first succeeds, the second sees a changed value and skips logging. No lock, no blocking.\n\nOther atomics in the code: `ReadCacheMetrics` keeps `AtomicInteger inflightLocal` and `AtomicLong outboxPending` as gauge sources; `RedisReadCache` stores the circuit-breaker deadline in an `AtomicLong circuitOpenUntilNanos`; tests count loader executions with `AtomicInteger loads`.\n\n**Limits:** CAS works for one variable; under heavy contention many threads retry (spin). `LongAdder` scales better for pure counters. And **none of these work across JVMs** — that is why seat reservation is a Redis Lua script and a PostgreSQL conditional UPDATE, not an `AtomicInteger`. Build the in-JVM version yourself in the exercise to see both sides.",
        zh: "**`synchronized`** 同时提供互斥*和*可见性：每个监视器同一时间只有一个线程执行该块，且释放锁 happens-before 下一次加锁。`GroupEventStreamMetrics` 使用**私有锁对象**（`private final Object lock = new Object()`）而不是 `this`，这样外部代码不会意外地在它上面加锁。当不变量跨越多个字段，或检查再执行必须原子时使用它（过期检查 + 刷新）。\n\n**原子类**（`AtomicInteger`、`AtomicLong`……）利用 CPU 的**比较并设置（CAS）**指令，对单个变量提供无锁的原子操作：`compareAndSet(expected, new)` 只有在当前值仍等于 `expected` 时才成功。\n\nrelay 的警告限流器是 CAS 的教科书用法：\n\n```java\nlong now = System.nanoTime();\nlong last = lastWarnNanos.get();\nif (now - last > WARN_EVERY.toNanos() && lastWarnNanos.compareAndSet(last, now)) {\n    log.warn(...);\n}\n```\n\n如果两个线程都看到已过 30 秒，两者都尝试 `compareAndSet(last, now)`；只有第一个成功，第二个看到值已变化，就跳过记日志。没有锁，也不阻塞。\n\n代码中其他原子类：`ReadCacheMetrics` 用 `AtomicInteger inflightLocal` 和 `AtomicLong outboxPending` 作为 gauge 数据源；`RedisReadCache` 把熔断器截止时间存在 `AtomicLong circuitOpenUntilNanos` 中；测试用 `AtomicInteger loads` 统计 loader 执行次数。\n\n**局限：**CAS 只适用于单个变量；高争用时大量线程会重试（自旋）。纯计数器用 `LongAdder` 扩展性更好。而且**这些都不能跨 JVM**——这就是座位预留用 Redis Lua 脚本和 PostgreSQL 条件 UPDATE，而不是 `AtomicInteger` 的原因。在练习中自己实现 JVM 内版本，就能看到两面。",
      },
      sourceRefs: [
        { ref: "m02.relay-poll", note: { en: "The rate-limited warning: `compareAndSet(last, now)` elects exactly one logger per 30 s window. The comment-free elegance is the point: no lock, no extra thread.", zh: "限流的警告：`compareAndSet(last, now)` 在每个 30 秒窗口中恰好选出一个记日志者。重点在于简洁：没有锁，没有额外线程。" }, highlight: [96, 97, 98, 99] },
        { ref: "m02.stream-metrics-refresh", note: { en: "`synchronized (lock)` makes \"is it stale? then refresh\" atomic, so concurrent scrapes do not all hit Redis.", zh: "`synchronized (lock)` 让“是否过期？过期就刷新”成为原子操作，所以并发抓取不会都去访问 Redis。" } },
        { ref: "m02.relay-budget", note: { en: "The `AtomicLong` initial value `System.nanoTime() - WARN_EVERY.toNanos() - 1` makes the very first failure log immediately.", zh: "`AtomicLong` 的初始值 `System.nanoTime() - WARN_EVERY.toNanos() - 1` 让第一次失败立即记日志。" } },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Two correct in-JVM seat counters (NOT project code — the project uses Redis/PostgreSQL)", zh: "两个正确的 JVM 内座位计数器（非项目代码——项目使用 Redis/PostgreSQL）" },
          code: `// 1) synchronized: simple, blocks under contention
class LockedSeats {
    private int remaining;
    LockedSeats(int capacity) { remaining = capacity; }
    synchronized boolean tryTake() {
        if (remaining <= 0) return false;
        remaining--;
        return true;
    }
}

// 2) CAS loop: lock-free
class AtomicSeats {
    private final AtomicInteger remaining;
    AtomicSeats(int capacity) { remaining = new AtomicInteger(capacity); }
    boolean tryTake() {
        while (true) {
            int current = remaining.get();
            if (current <= 0) return false;                       // never below zero
            if (remaining.compareAndSet(current, current - 1)) return true;
            // lost the race: another thread changed it, retry with the new value
        }
    }
}
// Both are correct inside ONE JVM and useless across two instances.`,
        },
      ],
      recall: [
        { prompt: { en: "Explain how the relay ensures only one WARN per 30 s even if several threads fail together.", zh: "解释 relay 如何保证即使多个线程同时失败，每 30 秒也只有一条 WARN。" }, answer: { en: "Each reads `last`, checks the elapsed time, and calls `compareAndSet(last, now)`; only one CAS succeeds for that `last`, so only that thread logs.", zh: "每个线程读取 `last`，检查经过的时间，然后调用 `compareAndSet(last, now)`；对同一个 `last` 只有一个 CAS 会成功，所以只有该线程记日志。" } },
        { prompt: { en: "Why lock on a private object instead of `this`?", zh: "为什么在私有对象上加锁，而不是 `this`？" }, answer: { en: "Outside code cannot synchronize on it, so no accidental contention or deadlock with unrelated code.", zh: "外部代码无法在它上面同步，因此不会与无关代码产生意外争用或死锁。" } },
      ],
      quizIds: ["q.m02.cas-warn", "q.m02.sync-vs-atomic"],
      exerciseId: "ex.seat-reservation-java",
      summary: {
        keyPoints: [
          { en: "synchronized: mutual exclusion + visibility, for multi-field invariants.", zh: "synchronized：互斥 + 可见性，用于多字段不变量。" },
          { en: "Atomics: lock-free single-variable updates via CAS.", zh: "原子类：通过 CAS 对单变量做无锁更新。" },
          { en: "Real CAS use: the relay's once-per-30-s WARN limiter.", zh: "真实 CAS 用法：relay 每 30 秒一次的 WARN 限流器。" },
          { en: "In-JVM tools never protect a cross-instance invariant.", zh: "JVM 内工具永远保护不了跨实例的不变量。" },
        ],
        misconceptions: [
          { en: "\"CAS never fails.\" — It fails whenever another thread changed the value; you must retry or give up.", zh: "“CAS 永远不会失败。”——只要其他线程改了值它就会失败；必须重试或放弃。" },
        ],
      },
      glossary: ["g.m02-cas"],
    },

    // ------------------------------------------------------------------ m02-executors-futures
    {
      id: "m02-executors-futures",
      moduleId: "m02",
      order: 40,
      title: { en: "ExecutorService, thread pools and CompletableFuture", zh: "ExecutorService、线程池与 CompletableFuture" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m02-locks-atomics"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "When the cache entry for a popular event expires, 200 requests may miss at the same moment. Only **one** should load from PostgreSQL; the other 199 should **wait for that result**. That needs a way to say \"here is a value that will exist later, and many threads can wait for it\" — a **future**. The tests that prove it need a way to run 200 tasks on threads and collect their results — an **executor**.",
        zh: "热门活动的缓存条目过期时，200 个请求可能同时未命中。只应有**一个**去 PostgreSQL 加载；其余 199 个应**等待这个结果**。这需要一种表达“这里有一个以后才会存在的值，许多线程可以等它”的方式——**Future**。证明这一点的测试则需要把 200 个任务放到线程上运行并收集结果——**Executor**。",
      },
      prerequisiteKnowledge: {
        en: "*synchronized and atomics*; happens-before for futures.",
        zh: "《synchronized 与原子类》；Future 的 happens-before 关系。",
      },
      solution: {
        en: "**ExecutorService** separates *what* to run from *which thread* runs it. The tests use `Executors.newFixedThreadPool(n)` (n reusable threads, an unbounded task queue), `submit(Callable)` returning a `Future<T>`, `future.get(60, TimeUnit.SECONDS)` (block with a timeout so a broken test fails instead of hanging), and `shutdownNow()` in `finally` (interrupt and stop the threads). Note `GroupEventSeatStoreTests.admitConcurrently` uses `Math.min(count, 32)` threads: 200 tasks, but at most 32 run at the same instant; the rest wait in the queue.\n\n**Thread-pool sizing** (generic rule of thumb): CPU-bound work ≈ number of cores; I/O-bound work more, because threads spend time waiting. Every pool needs a bound somewhere (threads or queue), or overload turns into memory growth.\n\n**CompletableFuture in `LocalSingleFlight`:**\n\n1. `CompletableFuture<V> mine = new CompletableFuture<>()` — an empty promise.\n2. `inflight.putIfAbsent(key, mine)` — atomic: if nobody is loading this key, `mine` is registered and this thread is the **leader**; otherwise the existing future is returned and this thread is a **follower**.\n3. The leader runs the loader **on its own thread** (no extra pool), then `mine.complete(value)` or `mine.completeExceptionally(t)`, and in `finally` `inflight.remove(key, mine)` — the two-argument remove only removes *its own* entry.\n4. Followers call `leader.get(wait, NANOSECONDS)`: a `TimeoutException` becomes `RebuildWaitTimeoutException` (that follower gives up alone; the shared future is **not** cancelled); an `ExecutionException` is unwrapped so every follower sees the leader's original `RuntimeException`; an `InterruptedException` **restores the interrupt flag** (`Thread.currentThread().interrupt()`) before giving up.\n\nThis uses `CompletableFuture` as a **synchronisation primitive** (complete / get), not for async pipelines (`thenApply`, `supplyAsync`), which the project does not use here.",
        zh: "**ExecutorService** 把*要运行什么*与*由哪个线程运行*分开。测试使用 `Executors.newFixedThreadPool(n)`（n 个可复用线程、无界任务队列）、返回 `Future<T>` 的 `submit(Callable)`、`future.get(60, TimeUnit.SECONDS)`（带超时阻塞，测试出错时会失败而不是挂起），以及在 `finally` 中调用 `shutdownNow()`（中断并停止线程）。注意 `GroupEventSeatStoreTests.admitConcurrently` 使用 `Math.min(count, 32)` 个线程：200 个任务，但同一时刻最多运行 32 个；其余在队列中等待。\n\n**线程池大小**（通用经验）：CPU 密集型工作 ≈ 核心数；I/O 密集型更多，因为线程会花时间等待。每个线程池都需要在某处设置上限（线程数或队列），否则过载会变成内存增长。\n\n**`LocalSingleFlight` 中的 CompletableFuture：**\n\n1. `CompletableFuture<V> mine = new CompletableFuture<>()`——一个空的承诺。\n2. `inflight.putIfAbsent(key, mine)`——原子操作：如果没人在加载这个 Key，就登记 `mine`，当前线程是 **leader**；否则返回已存在的 Future，当前线程是 **follower**。\n3. leader **在自己的线程上**运行 loader（没有额外线程池），然后 `mine.complete(value)` 或 `mine.completeExceptionally(t)`，并在 `finally` 中 `inflight.remove(key, mine)`——两参数的 remove 只删除*自己的*条目。\n4. follower 调用 `leader.get(wait, NANOSECONDS)`：`TimeoutException` 变成 `RebuildWaitTimeoutException`（该 follower 单独放弃；共享 Future **不会**被取消）；`ExecutionException` 被解包，让每个 follower 看到 leader 原始的 `RuntimeException`；`InterruptedException` 在放弃前**恢复中断标志**（`Thread.currentThread().interrupt()`）。\n\n这里把 `CompletableFuture` 当作**同步原语**（complete / get）使用，而不是用于异步管道（`thenApply`、`supplyAsync`），项目在这里没有使用后者。",
      },
      sourceRefs: [
        {
          ref: "m02.single-flight",
          note: { en: "Read `execute` (line 44), `lead` (58) and `follow` (77). Line 46 is the atomic leader election; line 71 removes only this flight's own entry, after success **and** failure, so a failed rebuild never poisons later calls.", zh: "读 `execute`（第 44 行）、`lead`（58）和 `follow`（77）。第 46 行是原子 leader 选举；第 71 行在成功**和**失败后都只删除本次 flight 自己的条目，所以失败的重建不会污染后续调用。" },
          highlight: [46, 64, 68, 71, 81, 83, 86, 94],
          io: {
            input: { en: "key, follower wait duration, loader Supplier.", zh: "key、follower 等待时长、loader Supplier。" },
            output: { en: "Flight(value, LEADER|FOLLOWER).", zh: "Flight(value, LEADER|FOLLOWER)。" },
            sideEffects: { en: "Metrics (leader/follower counts, in-flight gauge, rebuild duration and wait).", zh: "指标（leader/follower 计数、进行中 gauge、重建时长与等待时长）。" },
            failure: { en: "Leader failure propagates to all followers; follower timeout → RebuildWaitTimeoutException for that follower only.", zh: "leader 失败传播给所有 follower；follower 超时 → 仅该 follower 收到 RebuildWaitTimeoutException。" },
          },
        },
        { ref: "m02.concurrency-gate", note: { en: "A reusable test helper: one thread per task, all waiting on a `CountDownLatch` gate, then `future.get(60, SECONDS)` for each result; `shutdownNow()` in `finally`.", zh: "可复用的测试辅助方法：每个任务一个线程，全部等待一个 `CountDownLatch` 闸门，然后对每个结果调用 `future.get(60, SECONDS)`；在 `finally` 中 `shutdownNow()`。" } },
      ],
      testWalkthroughIds: ["wt.m02.single-flight-failure", "LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce"],
      recall: [
        { prompt: { en: "How does LocalSingleFlight decide who is the leader?", zh: "LocalSingleFlight 如何决定谁是 leader？" }, answer: { en: "`ConcurrentHashMap.putIfAbsent(key, mine)`: null return means this thread registered its future and leads; otherwise it follows the existing future.", zh: "`ConcurrentHashMap.putIfAbsent(key, mine)`：返回 null 表示当前线程登记了自己的 Future 并成为 leader；否则跟随已有的 Future。" } },
        { prompt: { en: "Why `inflight.remove(key, mine)` instead of `remove(key)`?", zh: "为什么用 `inflight.remove(key, mine)` 而不是 `remove(key)`？" }, answer: { en: "It removes the entry only if it is still this flight's future, so it never deletes a newer flight registered by someone else.", zh: "只有当条目仍是本次 flight 的 Future 时才删除，所以绝不会删掉别人新登记的 flight。" } },
        { prompt: { en: "What must you do when catching InterruptedException and not rethrowing it?", zh: "捕获 InterruptedException 但不重新抛出时必须做什么？" }, answer: { en: "Restore the flag with `Thread.currentThread().interrupt()` so callers can still see the interruption.", zh: "用 `Thread.currentThread().interrupt()` 恢复中断标志，让调用方仍能看到中断。" } },
      ],
      quizIds: ["q.m02.singleflight-order", "q.m02.follower-timeout"],
      summary: {
        keyPoints: [
          { en: "Executors decouple tasks from threads; always bound waits (get with timeout) and shut pools down.", zh: "Executor 把任务与线程解耦；等待总要设上限（带超时的 get），并关闭线程池。" },
          { en: "CompletableFuture as a promise: complete / completeExceptionally / get(timeout).", zh: "把 CompletableFuture 当作承诺：complete / completeExceptionally / get(timeout)。" },
          { en: "putIfAbsent = atomic leader election; remove(key, value) = remove only your own entry.", zh: "putIfAbsent = 原子 leader 选举；remove(key, value) = 只删自己的条目。" },
        ],
        misconceptions: [
          { en: "\"A follower timeout cancels the rebuild.\" — The shared future is never cancelled.", zh: "“follower 超时会取消重建。”——共享 Future 从不被取消。" },
        ],
      },
      glossary: ["g.m02-completable-future"],
      playgrounds: ["d-cache-stampede"],
    },

    // ------------------------------------------------------------------ m02-coordination-primitives
    {
      id: "m02-coordination-primitives",
      moduleId: "m02",
      order: 50,
      title: { en: "Coordination primitives: Semaphore, CountDownLatch, CyclicBarrier, ConcurrentHashMap", zh: "协调原语：Semaphore、CountDownLatch、CyclicBarrier、ConcurrentHashMap" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m02-executors-futures"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "PostgreSQL has a connection pool of 10 (Hikari's default). If a flood of cache misses for unknown event ids sends 200 concurrent loads to the database, the pool is exhausted and **even registrations** wait for connections. The read cache must **cap** how many origin loads run at once and refuse the rest quickly. Separately, the tests must start 200 threads **at the same instant** to create real contention.",
        zh: "PostgreSQL 的连接池大小是 10（Hikari 默认值）。如果大量对未知活动 id 的缓存未命中把 200 个并发加载发到数据库，连接池就会被耗尽，**连报名**都要等连接。读缓存必须**限制**同时运行的源加载数量，并快速拒绝其余请求。另外，测试必须让 200 个线程**在同一时刻**启动，才能制造真实的争用。",
      },
      prerequisiteKnowledge: { en: "*Executors and futures.*", zh: "《Executor 与 Future》。" },
      solution: {
        en: "**Semaphore = bulkhead.** `EventOriginLoader` creates `new Semaphore(properties.origin().maxConcurrent())` (default **8**, deliberately below the pool size of 10). Every origin load runs inside `withPermit`: `bulkhead.tryAcquire(acquireTimeout, MILLISECONDS)` (bounded wait, default 3 s); if no permit, it throws `CacheOriginSaturatedException`, which `GroupEventExceptionHandler` maps to **503 `EVENT_READ_UNAVAILABLE` with `Retry-After`**; if acquired, the load runs and `bulkhead.release()` is in `finally`. Interrupted while waiting → restore the flag and refuse. This keeps at least two connections free for the write path.\n\n**CountDownLatch = start gate / signal.** `GroupEventRegistrationConcurrencyTests.concurrently` submits all tasks, each first doing `gate.await()`; then `gate.countDown()` releases them together. `LocalSingleFlightTests` uses latches as signals: `leaderRunning` (\"the leader is inside the loader\") and `release` (\"now let it finish\"), replacing fragile `Thread.sleep` timing. A latch is **one-shot**.\n\n**CyclicBarrier = all parties meet.** `LocalSingleFlightTests.unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock` uses `new CyclicBarrier(5)`: the 5 leaders (one per key) must all be inside their loaders simultaneously; if rebuilds were serialised by a global lock, `await(5, SECONDS)` would time out and the test would fail. A barrier is **reusable**.\n\n**ConcurrentHashMap as a coordination tool.** `putIfAbsent` is an atomic \"claim\" (leader election in `LocalSingleFlight`); `remove(key, value)` is an atomic conditional delete; `RequestScopedCache` uses one per request; `CacheLabControls` keeps per-event gates in one.\n\n**Blocking vs non-blocking.** `Semaphore.tryAcquire(timeout)`, `latch.await()`, `future.get()` block the calling thread; `compareAndSet` and `putIfAbsent` never block. The registration consumer's `XREADGROUP` is issued **without `BLOCK`** (`StreamReadOptions.empty().count(batchSize)`), so `pollOnce` returns immediately when the stream is empty and the scheduler calls it again after 1 s — a polling design rather than a blocking read.",
        zh: "**Semaphore = 舱壁（bulkhead）。** `EventOriginLoader` 创建 `new Semaphore(properties.origin().maxConcurrent())`（默认 **8**，故意低于连接池大小 10）。每次源加载都在 `withPermit` 中运行：`bulkhead.tryAcquire(acquireTimeout, MILLISECONDS)`（有界等待，默认 3 秒）；拿不到许可就抛出 `CacheOriginSaturatedException`，由 `GroupEventExceptionHandler` 映射为 **503 `EVENT_READ_UNAVAILABLE` 并带 `Retry-After`**；拿到许可则执行加载，并在 `finally` 中 `bulkhead.release()`。等待时被中断 → 恢复标志并拒绝。这样至少为写路径保留两个连接。\n\n**CountDownLatch = 起跑门 / 信号。** `GroupEventRegistrationConcurrencyTests.concurrently` 提交所有任务，每个任务先执行 `gate.await()`；然后 `gate.countDown()` 同时放行。`LocalSingleFlightTests` 把 Latch 用作信号：`leaderRunning`（“leader 已进入 loader”）和 `release`（“现在让它完成”），取代脆弱的 `Thread.sleep` 计时。Latch 是**一次性**的。\n\n**CyclicBarrier = 所有参与者会合。** `LocalSingleFlightTests.unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock` 使用 `new CyclicBarrier(5)`：5 个 leader（每个 Key 一个）必须同时位于各自的 loader 中；如果重建被全局锁串行化，`await(5, SECONDS)` 就会超时，测试失败。Barrier 是**可复用**的。\n\n**ConcurrentHashMap 作为协调工具。** `putIfAbsent` 是原子的“认领”（`LocalSingleFlight` 中的 leader 选举）；`remove(key, value)` 是原子的条件删除；`RequestScopedCache` 每个请求一个；`CacheLabControls` 用它保存每个活动的 gate。\n\n**阻塞 vs 非阻塞。** `Semaphore.tryAcquire(timeout)`、`latch.await()`、`future.get()` 会阻塞调用线程；`compareAndSet` 和 `putIfAbsent` 从不阻塞。报名消费者的 `XREADGROUP` **不带 `BLOCK`**（`StreamReadOptions.empty().count(batchSize)`），所以 Stream 为空时 `pollOnce` 立即返回，调度器在 1 秒后再次调用——这是轮询设计，而不是阻塞读取。",
      },
      sourceRefs: [
        { ref: "m02.origin-bulkhead", note: { en: "The bulkhead: bounded `tryAcquire`, refusal as a typed exception (→ 503), `release()` in `finally`, interrupt flag restored. Forgetting the `finally` would leak permits until every read is refused.", zh: "舱壁：有界的 `tryAcquire`、以有类型异常拒绝（→ 503）、在 `finally` 中 `release()`、恢复中断标志。如果忘了 `finally`，许可会泄漏，直到所有读取都被拒绝。" } },
        { ref: "m02.consumer-read", note: { en: "`XREADGROUP` with `count(batchSize)` and no block option: a non-blocking read, repeated by the scheduler.", zh: "带 `count(batchSize)`、没有 block 选项的 `XREADGROUP`：非阻塞读取，由调度器重复执行。" } },
        { ref: "m02.concurrency-gate", note: { en: "The CountDownLatch start gate. Note `gate.countDown()` also in `finally`, so a failure while submitting never leaves threads waiting forever.", zh: "CountDownLatch 起跑门。注意 `finally` 中也有 `gate.countDown()`，这样提交时出错也不会让线程永远等待。" } },
      ],
      testWalkthroughIds: ["ReadCacheSaturationApiTests#aSaturatedOriginIsAnExplicit503AndRecoversWhenThePermitIsFree", "LocalSingleFlightTests#unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock"],
      recall: [
        { prompt: { en: "Why is the origin bulkhead 8 when the connection pool is 10?", zh: "为什么连接池是 10，而源舱壁是 8？" }, answer: { en: "So read-cache misses can never take every connection; registrations and other writes keep at least two.", zh: "这样读缓存未命中永远不会占满所有连接；报名和其他写操作至少保留两个。" } },
        { prompt: { en: "CountDownLatch vs CyclicBarrier?", zh: "CountDownLatch 与 CyclicBarrier 的区别？" }, answer: { en: "Latch: one-shot, some threads wait until a count reaches zero (start gate, signal). Barrier: reusable, N parties wait for each other.", zh: "Latch：一次性，一些线程等待计数归零（起跑门、信号）。Barrier：可复用，N 个参与者互相等待。" } },
      ],
      quizIds: ["q.m02.semaphore-503", "q.m02.bulkhead-finally"],
      summary: {
        keyPoints: [
          { en: "Semaphore bulkhead caps concurrent origin loads (8 < pool 10); refusal = 503 + Retry-After.", zh: "Semaphore 舱壁限制并发源加载（8 < 连接池 10）；拒绝 = 503 + Retry-After。" },
          { en: "Latches for start gates and signals; barriers to prove parallelism.", zh: "Latch 用于起跑门和信号；Barrier 用于证明并行。" },
          { en: "XREADGROUP without BLOCK + scheduler = polling, not blocking.", zh: "不带 BLOCK 的 XREADGROUP + 调度器 = 轮询，而非阻塞。" },
        ],
        misconceptions: [
          { en: "\"A semaphore is a lock.\" — It counts permits; several holders at once.", zh: "“Semaphore 就是锁。”——它计数许可；可以同时有多个持有者。" },
        ],
      },
      glossary: ["g.m02-bulkhead", "g.m02-countdownlatch"],
    },

    // ------------------------------------------------------------------ m02-scheduler-contention (CORE)
    {
      id: "m02-scheduler-contention",
      moduleId: "m02",
      order: 60,
      title: { en: "Scheduler contention: one thread, three jobs, and a stalled registration pipeline", zh: "调度器争用：一个线程、三个任务，以及停滞的报名链路" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m02-coordination-primitives"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A user presses Join and gets `202 QUEUED`. The UI starts polling the status. Normally the registration is `CONFIRMED` about one second later, because a background poller reads the Redis stream every second and writes PostgreSQL.\n\nNow imagine Redis is **slow but not down** — every command takes a few hundred milliseconds, just under its timeout. The read cache's invalidation relay is working through a batch of 100 outbox rows, calling Redis for each. During that time, **nobody confirms registrations**: users stay `QUEUED` for many seconds, the UI eventually says it cannot confirm, admins see a growing stream backlog — and the admission endpoint itself is perfectly healthy.\n\nWhy would a *cache* job delay *registrations*? Because both run on the **same scheduler thread**. This was found by an independent code review during the cache release hardening (`docs/MULTI_LAYER_CACHE_DESIGN.md` §25).",
        zh: "用户点击 Join，得到 `202 QUEUED`。UI 开始轮询状态。正常情况下大约一秒后报名就会变为 `CONFIRMED`，因为后台 poller 每秒读取一次 Redis Stream 并写入 PostgreSQL。\n\n现在想象 Redis **很慢但没有宕机**——每条命令耗时几百毫秒，刚好低于超时时间。读缓存的失效 relay 正在处理一批 100 行 outbox 记录，每行都要调用 Redis。在这期间，**没有人确认报名**：用户停留在 `QUEUED` 状态很多秒，UI 最终提示无法确认，管理员看到 Stream 积压不断增长——而准入接口本身完全健康。\n\n为什么一个*缓存*任务会拖慢*报名*？因为两者运行在**同一个调度线程**上。这是在缓存发布加固期间由一次独立代码审查发现的（`docs/MULTI_LAYER_CACHE_DESIGN.md` §25）。",
      },
      prerequisiteKnowledge: {
        en: "*Executors and thread pools* (a pool has a fixed number of threads; extra tasks wait). *Coordination primitives* (blocking vs non-blocking). From Module 00: the consumer confirms registrations asynchronously after `202 QUEUED`. You do not need cache internals: it is enough to know that `CacheInvalidationRelay` reads rows from a PostgreSQL outbox table and, for each row, calls Redis (`rc-invalidate.lua`, then a Pub/Sub publish).\n\n**`@Scheduled` facts you need:** `@EnableScheduling` makes Spring run every `@Scheduled` method on a `TaskScheduler`. Spring Boot auto-configures a `ThreadPoolTaskScheduler` whose size is `spring.task.scheduling.pool.size`, **default 1**. With `fixedDelay`, the next run of a task starts a fixed delay **after the previous run finished**, so one task never overlaps itself — but tasks compete for the pool's threads.",
        zh: "《Executor 与线程池》（线程池线程数固定；多出的任务要等待）。《协调原语》（阻塞 vs 非阻塞）。来自模块 00：消费者在 `202 QUEUED` 之后异步确认报名。你不需要了解缓存内部：只需知道 `CacheInvalidationRelay` 从 PostgreSQL 的 outbox 表读取记录，并对每一行调用 Redis（`rc-invalidate.lua`，然后 Pub/Sub publish）。\n\n**你需要知道的 `@Scheduled` 事实：**`@EnableScheduling` 让 Spring 在一个 `TaskScheduler` 上运行所有 `@Scheduled` 方法。Spring Boot 自动配置一个 `ThreadPoolTaskScheduler`，大小为 `spring.task.scheduling.pool.size`，**默认 1**。使用 `fixedDelay` 时，任务的下一次执行在**上一次执行结束后**再等待固定延迟才开始，所以同一任务不会与自己重叠——但不同任务会争抢线程池中的线程。",
      },
      naive: {
        explanation: {
          en: "The naive configuration is **no configuration**: add `@Scheduled` methods wherever you need background work and rely on Spring Boot's defaults. Each method looks independent in the code, so it *feels* as if each has its own thread.",
          zh: "朴素的配置就是**不配置**：哪里需要后台任务就加一个 `@Scheduled` 方法，依赖 Spring Boot 的默认值。代码中每个方法看起来都是独立的，所以*感觉*上每个都有自己的线程。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Three @Scheduled methods with default settings (simplified from the project's classes; pool size left at the default of 1)", zh: "使用默认设置的三个 @Scheduled 方法（从项目类简化；线程池大小保持默认值 1）" },
          code: `// GroupEventRegistrationPoller
@Scheduled(fixedDelayString = "\${activity.registration.poller.delay-ms:1000}")
void poll() { consumer.pollOnce(); }            // confirms registrations

// CacheInvalidationRelay
@Scheduled(fixedDelayString = "\${activity.read-cache.relay.delay-ms:200}")
void poll() { runOnce(); }                       // up to 100 rows, Redis calls per row

// L1Reconciler
@Scheduled(fixedDelayString = "\${activity.read-cache.reconcile.interval-ms:3000}")
void scheduled() { sweep(); }                    // reads Redis fences

// application.yaml: nothing under spring.task.scheduling
// => ONE thread ("scheduling-1") runs all three, one at a time.`,
        },
      },
      failure: {
        explanation: {
          en: "With one scheduler thread, the three jobs are **serialised**. Before the hardening, one relay batch processed every selected row (up to `batchSize` 100) before returning. Each row needs Redis calls on the cache's dedicated client, whose command timeout is 300 ms. If Redis answers in, say, 250 ms (slow, but no timeout, so no exception and no early exit), one batch can hold the thread for roughly 100 × 2 × 250 ms ≈ **50 s** *(illustrative arithmetic, not a measured run)*. For those 50 s the registration poller cannot run, so:\n\n- `202 QUEUED` users are not confirmed; the frontend's 60 s polling budget can run out and show \"we couldn't confirm\".\n- Stream lag (`groupevent.stream.lag`) and admission-to-commit latency (`groupevent.registration.latency`) grow.\n- Admission still works (it runs on HTTP threads), so new joins keep piling into the stream.\n\nNothing is **lost** — entries stay in the stream and are processed later — but the system breaks its *latency* promise, and the failure mode is confusing because the slow component (cache invalidation) is not the one whose symptom you see (registration).",
          zh: "只有一个调度线程时，三个任务会被**串行化**。加固之前，relay 的一批会处理所有选中的行（最多 `batchSize` 100）才返回。每一行都需要通过缓存专用客户端调用 Redis，该客户端的命令超时是 300 ms。如果 Redis 每次耗时比如 250 ms（慢，但不超时，所以不会抛异常、也不会提前退出），一批就可能占用线程大约 100 × 2 × 250 ms ≈ **50 秒**（*示意性计算，不是实测数据*）。在这 50 秒内报名 poller 无法运行，于是：\n\n- `202 QUEUED` 的用户得不到确认；前端 60 秒的轮询预算可能耗尽，显示“无法确认”。\n- Stream 积压（`groupevent.stream.lag`）和准入到提交的延迟（`groupevent.registration.latency`）增长。\n- 准入仍然正常（它在 HTTP 线程上运行），所以新的报名不断堆进 Stream。\n\n没有任何东西**丢失**——消息留在 Stream 中，之后会被处理——但系统违背了*延迟*承诺，而且故障表现令人困惑，因为变慢的组件（缓存失效）不是你看到症状的那个（报名）。",
        },
        mermaid: `sequenceDiagram
  participant S as scheduling-1 (the only thread)
  participant R as CacheInvalidationRelay
  participant P as GroupEventRegistrationPoller
  participant X as Redis (slow, under timeout)
  S->>R: poll() at t=0
  loop 100 outbox rows
    R->>X: rc-invalidate + publish (about 250 ms each)
  end
  Note over P: due at t=1 s, waits for the thread
  R-->>S: batch done at about t=50 s
  S->>P: poll() finally runs, QUEUED users confirmed late`,
      },
      solution: {
        en: "The release hardening applied **two complementary fixes**, recorded in `docs/MULTI_LAYER_CACHE_DESIGN.md` §25 and visible in the code:\n\n1. **Isolation by pool size:** `spring.task.scheduling.pool.size: 4` in `activity-service/src/main/resources/application.yaml`, with a comment that states the reason: *\"Spring Boot's default is ONE scheduler thread, shared by the registration poller, the cache invalidation relay and the L1 reconciler. A slow relay batch must never delay registrations.\"* With four threads, a slow relay occupies one thread while the poller runs on another.\n2. **Bounding the work per tick:** `CacheInvalidationRelay.BATCH_BUDGET = Duration.ofSeconds(1)` — *\"One batch never holds the scheduler thread or the row locks longer than this\"*. `runOnce` computes a deadline, processes rows, and `break`s once the deadline has passed; **only the rows actually processed** are marked `published_at`, and the rest are picked up at the next tick (they were selected `FOR UPDATE SKIP LOCKED` in the same transaction, so their locks are released at commit).\n\nWhy both? The pool size isolates jobs from each other; the budget keeps any single job from monopolising a thread *or* holding PostgreSQL row locks for long. Either alone leaves a gap: a bigger pool with an unbounded batch still holds locks for 50 s; a budget with one thread still delays the poller by about a second per relay tick.\n\n**Honest assessment of what remains:**\n\n- The jobs still **share one pool**; it is not a dedicated thread per job. Today activity-service has 3 scheduled methods by default and 5 when the domain outbox is enabled (`DomainOutboxMaintenance` adds cleanup and stats) — still within 4 threads only because the extra two are infrequent (60 s, 15 s). Adding more scheduled jobs reopens the question.\n- The budget is checked **after** each row, so a batch can exceed 1 s by up to one row's duration.\n- **No automated test asserts the pool size or the budget.** `GroupEventPollerEndToEndTests` proves the scheduled poller confirms a join on its own, but it runs with the read cache disabled (`AbstractIntegrationTest` sets `activity.read-cache.enabled=false`), so the relay is not even present. The fix is supported by code review and configuration, not by a regression test; the case-study document does not list it as a case.\n- `notification-service` independently sets `spring.task.scheduling.pool.size: 2` for its own two maintenance jobs.\n\n**How you would detect it in production:** `groupevent.registration.latency` (admission → committed registration) and `groupevent.stream.lag` rise while admission latency (`groupevent.admission`) stays flat; a thread dump shows the `scheduling-*` thread(s) inside the relay's Redis call.",
        zh: "发布加固做了**两个互补的修复**，记录在 `docs/MULTI_LAYER_CACHE_DESIGN.md` §25，并且在代码中可见：\n\n1. **通过线程池大小隔离：**在 `activity-service/src/main/resources/application.yaml` 中设置 `spring.task.scheduling.pool.size: 4`，注释写明了原因：*“Spring Boot 默认只有一个调度线程，由报名 poller、缓存失效 relay 和 L1 reconciler 共享。慢的 relay 批次绝不能拖慢报名。”* 有四个线程后，慢的 relay 占用一个线程，poller 在另一个线程上运行。\n2. **限制每次 tick 的工作量：**`CacheInvalidationRelay.BATCH_BUDGET = Duration.ofSeconds(1)`——*“一批占用调度线程或行锁的时间绝不超过这个值”*。`runOnce` 计算一个截止时间，逐行处理，过了截止时间就 `break`；**只有实际处理过的行**才被标记 `published_at`，其余行在下一次 tick 处理（它们在同一事务中以 `FOR UPDATE SKIP LOCKED` 选出，所以提交时锁就释放了）。\n\n为什么两个都要？线程池大小让任务彼此隔离；时间预算防止任何单个任务独占线程*或*长时间持有 PostgreSQL 行锁。只用其一都有漏洞：线程池变大但批次无界，仍会持有锁 50 秒；有预算但只有一个线程，每次 relay tick 仍会让 poller 延迟约一秒。\n\n**对遗留问题的诚实评估：**\n\n- 这些任务仍然**共享一个线程池**；不是每个任务一个专用线程。目前 activity-service 默认有 3 个调度方法，启用领域 Outbox 时有 5 个（`DomainOutboxMaintenance` 增加了清理和统计）——仍能在 4 个线程内运行，只是因为额外的两个执行不频繁（60 秒、15 秒）。再增加调度任务就会重新面对这个问题。\n- 预算是在**每行之后**检查的，所以一批最多可能超出 1 秒一行的处理时间。\n- **没有自动化测试断言线程池大小或预算。** `GroupEventPollerEndToEndTests` 证明了调度 poller 能独立确认报名，但它在禁用读缓存的情况下运行（`AbstractIntegrationTest` 设置了 `activity.read-cache.enabled=false`），所以 relay 根本不存在。这个修复由代码审查和配置支撑，而不是回归测试；案例研究文档也没有把它列为案例。\n- `notification-service` 为它自己的两个维护任务独立设置了 `spring.task.scheduling.pool.size: 2`。\n\n**在生产中如何发现：**`groupevent.registration.latency`（准入 → 已提交报名）和 `groupevent.stream.lag` 上升，而准入延迟（`groupevent.admission`）保持平稳；线程转储显示 `scheduling-*` 线程停在 relay 的 Redis 调用里。",
      },
      solutionMermaid: `flowchart LR
  subgraph Pool["ThreadPoolTaskScheduler, pool.size = 4"]
    T1[scheduling-1]
    T2[scheduling-2]
    T3[scheduling-3]
    T4[scheduling-4]
  end
  T1 --> R["CacheInvalidationRelay.poll, at most about 1 s per batch (BATCH_BUDGET)"]
  T2 --> P["GroupEventRegistrationPoller.poll, every 1 s"]
  T3 --> L["L1Reconciler.scheduled, every 3 s"]
  T4 --> D["DomainOutboxMaintenance, when enabled"]
  P --> OK[QUEUED users confirmed on time]`,
      sourceRefs: [
        {
          ref: "m02.scheduling-yaml",
          note: { en: "The fix and its reason, side by side. The comment names the three jobs that shared the default single thread and states the rule: a slow relay batch must never delay registrations.", zh: "修复与原因并排放在一起。注释点出了共享默认单线程的三个任务，并说明了规则：慢的 relay 批次绝不能拖慢报名。" },
          io: {
            input: { en: "Spring Boot property `spring.task.scheduling.pool.size` (default 1).", zh: "Spring Boot 属性 `spring.task.scheduling.pool.size`（默认 1）。" },
            output: { en: "The auto-configured ThreadPoolTaskScheduler gets 4 threads.", zh: "自动配置的 ThreadPoolTaskScheduler 获得 4 个线程。" },
            failure: { en: "Still a shared pool: if 4 jobs block at once, the 5th waits.", zh: "仍是共享线程池：如果 4 个任务同时阻塞，第 5 个要等待。" },
          },
        },
        {
          ref: "m02.relay-run-once",
          note: { en: "The deadline loop: `deadline = System.nanoTime() + BATCH_BUDGET.toNanos()`, `break` when exceeded, then mark only `done` rows. Also note the L1-first order (local invalidation cannot fail, so this JVM stops serving stale data even if Redis throws and the batch rolls back) — another hardening item.", zh: "截止时间循环：`deadline = System.nanoTime() + BATCH_BUDGET.toNanos()`，超时就 `break`，然后只标记 `done` 中的行。还要注意先清 L1 的顺序（本地失效不会失败，所以即使 Redis 抛异常、批次回滚，本 JVM 也会停止提供过期数据）——这也是加固项之一。" },
          io: {
            input: { en: "Up to `relay.batchSize` (100) unpublished outbox rows, locked FOR UPDATE SKIP LOCKED.", zh: "最多 `relay.batchSize`（100）行未发布的 outbox 记录，以 FOR UPDATE SKIP LOCKED 锁定。" },
            output: { en: "Number of rows published in this tick.", zh: "本次 tick 发布的行数。" },
            sideEffects: { en: "L1 invalidation, Redis rc-invalidate + publish per row, UPDATE published_at for processed rows.", zh: "每行做 L1 失效、Redis rc-invalidate + publish，对已处理的行 UPDATE published_at。" },
            transaction: { en: "One TransactionTemplate around select + Redis calls + update; the budget bounds how long row locks are held.", zh: "一个 TransactionTemplate 包住 select + Redis 调用 + update；预算限制了行锁的持有时间。" },
            failure: { en: "Redis throws → the whole batch rolls back and is retried next tick.", zh: "Redis 抛异常 → 整批回滚，下一次 tick 重试。" },
          },
        },
        { ref: "m02.relay-budget", note: { en: "The constant and its comment: \"One batch never holds the scheduler thread or the row locks longer than this (a slow Redis, a big reseed).\"", zh: "常量及其注释：“一批占用调度线程或行锁的时间绝不超过这个值（Redis 慢、大规模重建时）。”" } },
        { ref: "m02.poller", note: { en: "The registration poller: a `@Scheduled(fixedDelay…)` wrapper around `consumer.pollOnce()`. It catches `RuntimeException` so one failed poll never kills future runs, and logs only the exception class (no participant data).", zh: "报名 poller：对 `consumer.pollOnce()` 的 `@Scheduled(fixedDelay…)` 包装。它捕获 `RuntimeException`，这样一次失败的轮询不会终止后续执行，并且只记录异常类名（不含参与者数据）。" } },
        { ref: "m02.reconciler-scheduled", note: { en: "The third job sharing the scheduler. It is light (a fences read per sweep), but it still needs a thread.", zh: "共享调度器的第三个任务。它很轻（每次扫描读取一次 fence），但仍然需要一个线程。" } },
        { ref: "m02.cache-hardening-doc", note: { en: "The primary written evidence: the first finding in the hardening table, and its change. The document also says the review was independent and read-only and found no HIGH-severity defect.", zh: "主要书面证据：加固表中的第一条发现及其修改。文档还说明这次审查是独立且只读的，没有发现高严重级别的缺陷。" } },
        { ref: "m02.notification-scheduling", note: { en: "The same lesson applied in notification-service: an explicit pool of 2 for its cleanup and metrics-refresh jobs.", zh: "notification-service 中应用了同样的经验：为清理和指标刷新任务显式设置大小为 2 的线程池。" } },
      ],
      testWalkthroughIds: ["wt.m02.scheduled-poller", "GroupEventRegistrationPollerTests#logsOnlyFailureClassWithoutLeakingTheParticipant"],
      tradeoffs: [
        {
          option: { en: "Bigger shared pool + per-batch time budget (chosen)", zh: "更大的共享线程池 + 每批时间预算（本项目选择）" },
          pros: { en: "Two lines of change; keeps Spring's simple `@Scheduled` model; bounds row-lock time too.", zh: "改动只有两处；保留 Spring 简单的 `@Scheduled` 模型；还限制了行锁时间。" },
          cons: { en: "Isolation is statistical, not guaranteed: a shared pool can still be exhausted if jobs multiply or several block at once.", zh: "隔离是统计意义上的，不是保证：如果任务增多或多个同时阻塞，共享线程池仍可能耗尽。" },
        },
        {
          option: { en: "Dedicated executor per critical job (e.g. a single-thread scheduler only for the registration poller via `SchedulingConfigurer` or a `ScheduledExecutorService`)", zh: "每个关键任务一个专用执行器（例如通过 `SchedulingConfigurer` 或 `ScheduledExecutorService` 为报名 poller 单独配一个单线程调度器）" },
          pros: { en: "Hard isolation: no other job can ever delay fulfillment.", zh: "强隔离：任何其他任务都不可能拖慢履约。" },
          cons: { en: "More wiring and lifecycle code (shutdown, naming, metrics); not implemented here.", zh: "更多装配和生命周期代码（关闭、命名、指标）；本项目未实现。" },
        },
        {
          option: { en: "Blocking consumer loop on its own thread (`XREADGROUP … BLOCK`)", zh: "在独立线程上运行阻塞式消费循环（`XREADGROUP … BLOCK`）" },
          pros: { en: "Lower latency than 1 s polling, independent of the scheduler.", zh: "比 1 秒轮询延迟更低，与调度器无关。" },
          cons: { en: "A long-lived blocking connection per consumer and a custom thread lifecycle; the project chose polling (hypothetical alternative).", zh: "每个消费者需要一个长期阻塞的连接和自定义线程生命周期；项目选择了轮询（假设的替代方案）。" },
        },
        {
          option: { en: "Only shrink the batch size", zh: "只减小批次大小" },
          pros: { en: "Trivial.", zh: "非常简单。" },
          cons: { en: "Slowness is per command, not per row count; a smaller batch still has no time bound and lowers throughput when Redis is healthy.", zh: "慢是按命令计的，不是按行数；更小的批次仍没有时间上限，而且在 Redis 健康时降低吞吐。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Redis slow (under the 300 ms command timeout) during a relay batch", zh: "relay 批次期间 Redis 变慢（低于 300 ms 命令超时）" }, whatHappens: { en: "The relay thread works for at most about 1 s per tick (budget) on one of 4 threads; the poller keeps confirming registrations on another thread.", zh: "relay 线程每次 tick 最多工作约 1 秒（预算），占用 4 个线程中的一个；poller 在另一个线程上继续确认报名。" }, recovery: { en: "Unprocessed rows stay unpublished and are taken at the next tick; L1 was already invalidated locally for processed rows.", zh: "未处理的行保持未发布状态，在下一次 tick 处理；已处理行的 L1 已在本地失效。" } },
        { stage: { en: "Redis down during a relay batch", zh: "relay 批次期间 Redis 宕机" }, whatHappens: { en: "`l2.invalidate` throws, the batch transaction rolls back, the relay logs at most one WARN per 30 s (CAS limiter), and the scheduler thread is released quickly.", zh: "`l2.invalidate` 抛异常，批次事务回滚，relay 每 30 秒最多记一条 WARN（CAS 限流器），调度线程很快被释放。" }, recovery: { en: "Rows stay in the outbox and are delivered after Redis recovers (`whileRedisIsDownTheOutboxKeepsTheIntentAndDeliversItAfterRecovery`).", zh: "行留在 outbox 中，Redis 恢复后投递（`whileRedisIsDownTheOutboxKeepsTheIntentAndDeliversItAfterRecovery`）。" } },
        { stage: { en: "A poll throws (PostgreSQL error)", zh: "一次轮询抛异常（PostgreSQL 错误）" }, whatHappens: { en: "`GroupEventRegistrationPoller.poll` catches `RuntimeException` and logs only the class name; the next run is scheduled normally.", zh: "`GroupEventRegistrationPoller.poll` 捕获 `RuntimeException`，只记录类名；下一次执行照常调度。" }, recovery: { en: "Unacknowledged entries are reclaimed later by the pending-recovery path (Module 06).", zh: "未确认的消息稍后由 pending 恢复路径重新认领（模块 06）。" } },
        { stage: { en: "More scheduled jobs added in the future", zh: "将来增加更多调度任务" }, whatHappens: { en: "With more than 4 long-running jobs, contention can return (hypothetical).", zh: "如果有超过 4 个长时间运行的任务，争用可能再次出现（假设）。" }, recovery: { en: "Re-evaluate: dedicated executor for the poller, or raise the pool with a documented budget per job.", zh: "重新评估：为 poller 配专用执行器，或在每个任务都有明确预算的前提下增大线程池。" } },
      ],
      recall: [
        { prompt: { en: "What is Spring Boot's default scheduler pool size, and which three jobs shared it in activity-service?", zh: "Spring Boot 默认的调度线程池大小是多少？activity-service 中哪三个任务共享它？" }, answer: { en: "1 thread. The registration stream poller, the cache invalidation relay and the L1 reconciler.", zh: "1 个线程。报名 Stream poller、缓存失效 relay 和 L1 reconciler。" } },
        { prompt: { en: "Name the two fixes and what each protects against.", zh: "说出两个修复以及各自防范的问题。" }, answer: { en: "`spring.task.scheduling.pool.size: 4` isolates jobs from each other; `BATCH_BUDGET` (1 s) stops one relay batch from monopolising a thread and holding row locks.", zh: "`spring.task.scheduling.pool.size: 4` 让任务彼此隔离；`BATCH_BUDGET`（1 秒）防止单个 relay 批次独占线程并持有行锁。" } },
        { prompt: { en: "Is the fix covered by an automated regression test?", zh: "这个修复有自动化回归测试覆盖吗？" }, answer: { en: "No. It is supported by the review finding, the configuration and the code; GroupEventPollerEndToEndTests runs without the relay.", zh: "没有。它由审查发现、配置和代码支撑；GroupEventPollerEndToEndTests 运行时没有 relay。" } },
        { prompt: { en: "Which metrics would show the problem?", zh: "哪些指标会暴露这个问题？" }, answer: { en: "`groupevent.registration.latency` and `groupevent.stream.lag` rise while `groupevent.admission` stays normal.", zh: "`groupevent.registration.latency` 和 `groupevent.stream.lag` 上升，而 `groupevent.admission` 保持正常。" } },
      ],
      quizIds: ["q.m02.default-pool", "q.m02.fixed-delay", "q.m02.contention-fix-decision", "q.m02.contention-symptom"],
      interviewIds: ["q.m02.scheduler-interview", "q.m02.scheduler-testdesign"],
      spoken: {
        s30: "During the cache release hardening a code review found that the registration poller, the cache invalidation relay and the reconciler all ran on Spring's default single scheduler thread. A slow Redis could keep the relay busy and stall registration confirmations. We raised the scheduler pool to four and gave each relay batch a one-second budget.",
        s60: "Registrations are confirmed asynchronously by a scheduled poller that reads the Redis stream every second. When we added the read cache, we also added a scheduled invalidation relay and a reconciler. Spring Boot's default scheduler has one thread, so all three were serialised. A code review pointed out that if Redis is slow but not timing out, one relay batch of a hundred rows could hold that thread for a long time, and users would stay 'queued' even though admission was fine. We fixed it twice: the scheduler pool is now four threads, and each relay batch stops after one second and marks only the rows it processed, so it also stops holding row locks. Honestly, there's no automated test for the pool size; it's backed by config and review.",
        s120: "This one is a good example of a non-obvious coupling. Registration confirmation is asynchronous: the API returns 202 Queued and a scheduled poller drains the Redis stream every second and writes PostgreSQL. Later we added a read cache, and with it two more scheduled jobs: an outbox relay every 200 milliseconds that invalidates Redis and publishes on Pub/Sub, and a reconciler every three seconds. All of them used Spring Boot's auto-configured scheduler, whose default pool size is one. An independent review during release hardening flagged it: if Redis is slow but under its 300-millisecond timeout, a relay batch of up to a hundred rows, with Redis calls per row, can occupy the only thread for tens of seconds. During that time nobody confirms registrations, stream lag grows, and the frontend's polling budget can run out — while the admission endpoint looks perfectly healthy, which makes it confusing to debug. We applied two fixes. First, spring.task.scheduling.pool.size is four, with a comment explaining why. Second, the relay has a one-second batch budget: it breaks out of the loop after the deadline and only marks the rows it actually processed, so the rest go to the next tick and row locks aren't held for long. The trade-off is that it's still a shared pool, so it's isolation by headroom, not a guarantee; a dedicated executor for the poller would be the stronger fix. And to be precise about evidence: it came from code review, it's in the design doc's hardening table, and there's no regression test asserting the pool size. To detect it in production, I'd watch registration latency and stream lag rising while admission latency stays flat.",
      },
      summary: {
        keyPoints: [
          { en: "@Scheduled methods share one TaskScheduler; Spring Boot's default pool size is 1.", zh: "@Scheduled 方法共享一个 TaskScheduler；Spring Boot 默认线程池大小为 1。" },
          { en: "A slow-but-not-failing dependency in one job delays every other job on the same thread.", zh: "一个任务中“慢但不失败”的依赖会拖慢同一线程上的所有其他任务。" },
          { en: "Fix 1: pool.size 4 (isolation). Fix 2: 1 s BATCH_BUDGET, mark only processed rows (bounded work and locks).", zh: "修复 1：pool.size 4（隔离）。修复 2：1 秒 BATCH_BUDGET，只标记已处理行（有界的工作量和锁）。" },
          { en: "Evidence = review finding + config + code; no regression test. Say so.", zh: "证据 = 审查发现 + 配置 + 代码；没有回归测试。要如实说明。" },
          { en: "Symptom: registration latency and stream lag up, admission latency flat.", zh: "症状：报名延迟和 Stream 积压上升，准入延迟平稳。" },
        ],
        misconceptions: [
          { en: "\"Each @Scheduled method has its own thread.\" — They share the scheduler's pool.", zh: "“每个 @Scheduled 方法都有自己的线程。”——它们共享调度器的线程池。" },
          { en: "\"fixedDelay tasks can overlap themselves.\" — A fixedDelay task waits for its previous run; the problem is different tasks competing.", zh: "“fixedDelay 任务会与自己重叠。”——fixedDelay 任务会等待上一次执行结束；问题在于不同任务的争抢。" },
          { en: "\"Timeouts protect us.\" — A slow dependency under its timeout never throws; only a time budget bounds the total.", zh: "“超时能保护我们。”——低于超时时间的慢依赖永远不会抛异常；只有时间预算能限制总时长。" },
          { en: "\"This was a production incident.\" — It was a code-review finding of a latent risk.", zh: "“这是一次生产事故。”——这是代码审查发现的潜在风险。" },
        ],
      },
      glossary: ["g.m02-task-scheduler", "g.m02-time-budget", "g.m02-thread-pool"],
    },

    // ------------------------------------------------------------------ m02-jvm-memory-gc
    {
      id: "m02-jvm-memory-gc",
      moduleId: "m02",
      order: 70,
      title: { en: "JVM memory and garbage collection, with the project's real settings", zh: "JVM 内存与垃圾回收，结合项目的真实配置" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m02-threads-races"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The Local Demo runs six Spring Boot JVMs, PostgreSQL, Redis and Keycloak inside one Docker VM on a laptop. Without limits, each JVM sizes its heap from the VM's memory, the VM starts swapping, and everything slows down. And inside each JVM, caches (Caffeine L1, the list cache, the per-request L0 map) hold objects on the heap: unbounded, they become memory leaks.",
        zh: "Local Demo 在笔记本电脑上的一个 Docker 虚拟机里运行六个 Spring Boot JVM、PostgreSQL、Redis 和 Keycloak。如果不加限制，每个 JVM 都会根据虚拟机内存决定堆大小，虚拟机开始交换内存，一切都变慢。而在每个 JVM 内部，缓存（Caffeine L1、列表缓存、每请求的 L0 Map）在堆上保存对象：如果无界，就会变成内存泄漏。",
      },
      prerequisiteKnowledge: { en: "*Threads and races* (each thread has its own stack).", zh: "《线程与竞态》（每个线程有自己的栈）。" },
      solution: {
        en: "**JVM memory areas (generic):**\n\n- **Heap** — all objects (entities, DTOs, cache entries, futures). Shared by all threads; managed by the garbage collector. Max size `-Xmx`.\n- **Thread stacks** — one per thread: local variables and call frames. Size per thread `-Xss`. Deep recursion → `StackOverflowError`; many threads × stack size = native memory.\n- **Metaspace** — class metadata (Spring loads many classes); native memory.\n- Code cache, direct buffers (Netty/Lettuce), GC structures — also native, outside `-Xmx`.\n\n**Garbage collection (generic):** objects unreachable from GC roots (thread stacks, static fields) are reclaimed. Most collectors are **generational** (young objects die fast). **Serial GC**: single-threaded, stop-the-world, smallest footprint — good for small heaps. **G1** (the usual default on server-class machines): region-based, aims for pause targets. A GC pause stops application threads, so it shows up as latency spikes in p99.\n\n**The project's real settings:**\n\n- Local Demo (`deploy/local-demo/docker-compose.demo.yml`): `JAVA_TOOL_OPTIONS: -Xmx512m -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k` for every service (memory-service gets `-Xmx1g`). The comment explains: six JVMs share the VM; *\"Without a cap each may grow to 60 % of the VM's RAM … Serial GC and C1-only JIT: smaller and quicker to start, ample for a demo.\"* `TieredStopAtLevel=1` stops the JIT at the C1 compiler: faster startup, lower peak throughput. `-Xss512k` halves the usual default thread stack.\n- Kubernetes manifest (`Project/k8s/activity-deployment.yaml`, config-only): `requests: cpu 100m, memory 128Mi; limits: cpu 500m, memory 384Mi`, with **no** `-Xmx`. Modern JVMs are container-aware and by default use 25 % of the container limit as max heap (`MaxRAMPercentage`) — about 96 MiB here. That is a generic JVM default, not something measured in this repo; it would deserve a deliberate setting before real use.\n- Event-driven overlay: Kafka broker `KAFKA_HEAP_OPTS: -Xms256m -Xmx384m`.\n\n**Bounding heap usage in code:** Caffeine L1 has `maximumSize` (`activity.read-cache.l1.max-size`, default 5000) and TTLs; `EventListCache` holds at most `list.max-size` keys (200) and only pages ≤ `list.max-page`; `RequestScopedCache` caps 64 entries per request and lives in request attributes (dropped by the container when the request ends — the code comment notes there is no `ThreadLocal` of its own that could leak across reused server threads).",
        zh: "**JVM 内存区域（通用知识）：**\n\n- **堆（Heap）**——所有对象（实体、DTO、缓存条目、Future）。被所有线程共享；由垃圾回收器管理。最大值 `-Xmx`。\n- **线程栈**——每个线程一个：局部变量和调用帧。每线程大小 `-Xss`。递归太深 → `StackOverflowError`；线程数 × 栈大小 = 本地内存。\n- **元空间（Metaspace）**——类元数据（Spring 加载很多类）；本地内存。\n- 代码缓存、直接缓冲区（Netty/Lettuce）、GC 数据结构——同样是本地内存，在 `-Xmx` 之外。\n\n**垃圾回收（通用知识）：**从 GC Root（线程栈、静态字段）不可达的对象会被回收。大多数回收器是**分代**的（年轻对象很快死亡）。**Serial GC**：单线程、Stop-the-world、占用最小——适合小堆。**G1**（服务器级机器上通常的默认值）：基于 Region，以停顿目标为导向。GC 停顿会暂停应用线程，所以表现为 p99 的延迟尖刺。\n\n**项目的真实配置：**\n\n- Local Demo（`deploy/local-demo/docker-compose.demo.yml`）：每个服务都是 `JAVA_TOOL_OPTIONS: -Xmx512m -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k`（memory-service 是 `-Xmx1g`）。注释解释说：六个 JVM 共享虚拟机；*“如果不设上限，每个都可能增长到虚拟机内存的 60%……Serial GC 和只用 C1 的 JIT：更小、启动更快，对演示来说足够。”* `TieredStopAtLevel=1` 让 JIT 停在 C1 编译器：启动更快，峰值吞吐更低。`-Xss512k` 把通常的默认线程栈减半。\n- Kubernetes 清单（`Project/k8s/activity-deployment.yaml`，仅配置）：`requests: cpu 100m, memory 128Mi; limits: cpu 500m, memory 384Mi`，**没有** `-Xmx`。现代 JVM 能感知容器，默认使用容器限制的 25% 作为最大堆（`MaxRAMPercentage`）——这里约 96 MiB。这是通用的 JVM 默认行为，不是本仓库实测的结果；真正使用前应该明确设置。\n- 事件驱动叠加配置：Kafka Broker `KAFKA_HEAP_OPTS: -Xms256m -Xmx384m`。\n\n**在代码中限制堆使用：**Caffeine L1 有 `maximumSize`（`activity.read-cache.l1.max-size`，默认 5000）和 TTL；`EventListCache` 最多保存 `list.max-size` 个 Key（200），并且只缓存 ≤ `list.max-page` 的页；`RequestScopedCache` 每个请求最多 64 个条目，并存放在请求属性中（请求结束时由容器丢弃——代码注释指出它没有自己的 `ThreadLocal`，因此不会在复用的服务器线程间泄漏）。",
      },
      sourceRefs: [
        { ref: "m02.demo-jvm-opts", note: { en: "Real JVM flags with the reason in the comment: bounded heap, Serial GC, C1-only JIT, smaller thread stacks — tuned for many JVMs on one laptop, not for production throughput.", zh: "真实的 JVM 参数，注释中写明原因：有界堆、Serial GC、仅 C1 JIT、更小的线程栈——针对一台笔记本上的多个 JVM 调优，而不是生产吞吐。" } },
        { ref: "m02.k8s-resources", note: { en: "Container limits without explicit heap flags: the JVM will derive its heap from the 384Mi limit. Config-only; never run on a real cluster.", zh: "有容器限制但没有显式堆参数：JVM 会根据 384Mi 限制推导堆大小。仅为配置；从未在真实集群运行。" } },
        { ref: "m01.request-scoped-key", note: { en: "A per-request map capped at `MAX_ENTRIES` and stored in request attributes, so its memory is released with the request.", zh: "每请求的 Map，上限为 `MAX_ENTRIES`，存放在请求属性中，因此内存随请求释放。" } },
      ],
      recall: [
        { prompt: { en: "What lives on the heap and what lives on a thread stack?", zh: "什么存放在堆上？什么存放在线程栈上？" }, answer: { en: "Heap: all objects, shared. Stack: per-thread frames and local variables (references to heap objects).", zh: "堆：所有对象，共享。栈：每个线程的调用帧和局部变量（指向堆对象的引用）。" } },
        { prompt: { en: "Why does the Local Demo use Serial GC and -Xmx512m?", zh: "为什么 Local Demo 使用 Serial GC 和 -Xmx512m？" }, answer: { en: "Six JVMs share one Docker VM; bounded heaps avoid swapping, and Serial GC has the smallest footprint for small heaps.", zh: "六个 JVM 共享一个 Docker 虚拟机；有界堆避免内存交换，Serial GC 对小堆的占用最小。" } },
      ],
      quizIds: ["q.m02.heap-stack", "q.m02.jvm-flags"],
      summary: {
        keyPoints: [
          { en: "Heap (objects, GC), stacks (per thread, -Xss), metaspace and native memory outside -Xmx.", zh: "堆（对象、GC）、栈（每线程，-Xss）、元空间以及 -Xmx 之外的本地内存。" },
          { en: "Demo: -Xmx512m, SerialGC, C1-only, -Xss512k — chosen for a laptop.", zh: "演示环境：-Xmx512m、SerialGC、仅 C1、-Xss512k——为笔记本选择。" },
          { en: "Every in-JVM cache is bounded (size, TTL, per-request cap).", zh: "每个 JVM 内缓存都有界（大小、TTL、每请求上限）。" },
        ],
        misconceptions: [
          { en: "\"-Xmx limits the whole process memory.\" — Stacks, metaspace and direct buffers are outside it.", zh: "“-Xmx 限制整个进程的内存。”——栈、元空间和直接缓冲区都在它之外。" },
        ],
      },
      glossary: ["g.m02-heap", "g.m02-gc"],
    },

    // ------------------------------------------------------------------ m02-single-vs-multi-instance
    {
      id: "m02-single-vs-multi-instance",
      moduleId: "m02",
      order: 80,
      title: { en: "Concurrency in one JVM vs across instances", zh: "单 JVM 内的并发 vs 跨实例的并发" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m02-coordination-primitives"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The Kubernetes manifest includes an HPA for activity-service, and the Performance Lab ran **two local Docker replicas** for cross-instance experiments. As soon as there are two JVMs, every `synchronized`, `AtomicInteger` and `ConcurrentHashMap` exists **twice**, and they know nothing about each other. Which guarantees survive, and which silently break?",
        zh: "Kubernetes 清单中包含 activity-service 的 HPA，性能实验室也运行过**两个本地 Docker 副本**做跨实例实验。只要有两个 JVM，每个 `synchronized`、`AtomicInteger` 和 `ConcurrentHashMap` 都会存在**两份**，而且彼此一无所知。哪些保证仍然成立？哪些会悄然失效？",
      },
      prerequisiteKnowledge: { en: "All earlier m02 lessons. *Architecture tour* (Redis and PostgreSQL are shared by all instances).", zh: "m02 之前的所有课程。《架构导览》（Redis 和 PostgreSQL 由所有实例共享）。" },
      solution: {
        en: "**Rule:** in-JVM primitives coordinate threads **inside one process**. Anything that must hold across instances needs a **shared** arbiter: Redis (single-threaded command execution, Lua atomicity, `SET NX PX`), PostgreSQL (row locks, conditional updates, unique indexes, `FOR UPDATE SKIP LOCKED`), or a broker's consumer group.\n\n**Mapping the project:**\n\n| Concern | In-JVM tool | Cross-instance tool |\n|---|---|---|\n| Seat capacity, duplicates | — (never in Java) | Redis Lua admission + PostgreSQL conditional UPDATE + unique index |\n| One cache rebuild per key | `LocalSingleFlight` (`ConcurrentHashMap` + `CompletableFuture`) | Distributed lock `SET NX PX` + Lua compare-and-delete (`rc-unlock.lua`) — Module 09 |\n| Stale cache writes | — | Version fence in Redis (`rc-populate.lua`) — Module 10 |\n| L1 invalidation | Caffeine `invalidate` | Redis Pub/Sub + outbox relay + anti-entropy reconciler |\n| Fulfilling stream entries once | — | Redis consumer group: each JVM uses a unique consumer name `\"activity-\" + UUID.randomUUID()`; an entry is delivered to one consumer; idempotent fulfillment handles redelivery |\n| Relay rows processed once | — | `SELECT … FOR UPDATE SKIP LOCKED` splits rows between relays |\n| Origin load cap | `Semaphore` (8 **per JVM**) | none — N instances allow 8 × N loads |\n\n**Scheduled jobs run on every instance.** Each JVM runs its own poller, relay and reconciler. That is safe here *by design*: pollers are consumers in one group; relays use `SKIP LOCKED` (test `relaysThatShareTheOutboxPublishEveryRowExactlyOnce`: two relays, 40 rows, published exactly 40 times in total); the reconciler only touches its own L1. A job that must run **once per cluster** (none exists here) would need leader election or a lock.\n\n**Per-JVM limits multiply.** The bulkhead of 8 is per instance: with 3 instances, PostgreSQL can see 24 concurrent origin loads, and Hikari pools multiply too. Capacity planning must use totals.\n\n**Evidence:** `GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing` (two consumer objects in one JVM, the closest unit-test stand-in for two instances); lab runs C05 (multi-instance single-flight) and C07 (cross-instance invalidation) with two local Docker replicas — \"not on multiple hosts\" (`docs/MULTI_LAYER_CACHE_DESIGN.md` limitations).",
        zh: "**规则：**JVM 内原语只能协调**一个进程内部**的线程。任何必须跨实例成立的东西都需要一个**共享的**仲裁者：Redis（单线程执行命令、Lua 原子性、`SET NX PX`）、PostgreSQL（行锁、条件更新、唯一索引、`FOR UPDATE SKIP LOCKED`），或消息代理的消费者组。\n\n**对应到项目：**\n\n| 关注点 | JVM 内工具 | 跨实例工具 |\n|---|---|---|\n| 座位容量、重复 | ——（从不在 Java 中） | Redis Lua 准入 + PostgreSQL 条件 UPDATE + 唯一索引 |\n| 每个 Key 只重建一次缓存 | `LocalSingleFlight`（`ConcurrentHashMap` + `CompletableFuture`） | 分布式锁 `SET NX PX` + Lua 比较后删除（`rc-unlock.lua`）——模块 09 |\n| 过期缓存写入 | — | Redis 中的版本栅栏（`rc-populate.lua`）——模块 10 |\n| L1 失效 | Caffeine `invalidate` | Redis Pub/Sub + outbox relay + 反熵 reconciler |\n| Stream 消息只履约一次 | — | Redis 消费者组：每个 JVM 使用唯一的消费者名 `\"activity-\" + UUID.randomUUID()`；一条消息只投递给一个消费者；幂等履约处理重投 |\n| relay 行只处理一次 | — | `SELECT … FOR UPDATE SKIP LOCKED` 在多个 relay 之间分配行 |\n| 源加载上限 | `Semaphore`（**每个 JVM** 8 个） | 无——N 个实例允许 8 × N 个加载 |\n\n**调度任务在每个实例上都运行。** 每个 JVM 都运行自己的 poller、relay 和 reconciler。在这里这是*设计上*安全的：poller 是同一组里的消费者；relay 使用 `SKIP LOCKED`（测试 `relaysThatShareTheOutboxPublishEveryRowExactlyOnce`：两个 relay、40 行，总共恰好发布 40 次）；reconciler 只操作自己的 L1。必须**整个集群只运行一次**的任务（这里没有）则需要 leader 选举或锁。\n\n**每个 JVM 的限制会相乘。** 舱壁 8 是每个实例的：3 个实例时，PostgreSQL 可能看到 24 个并发源加载，Hikari 连接池也会相乘。容量规划必须用总量。\n\n**证据：**`GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing`（在一个 JVM 中使用两个消费者对象，是单元测试中最接近两个实例的替身）；实验 C05（多实例 single-flight）和 C07（跨实例失效）使用了两个本地 Docker 副本——“不是在多台主机上”（`docs/MULTI_LAYER_CACHE_DESIGN.md` 局限性章节）。",
      },
      solutionMermaid: `flowchart TB
  subgraph JVM1[activity-service instance 1]
    SF1[LocalSingleFlight]
    B1[Semaphore 8]
    C1[consumer activity-uuid1]
  end
  subgraph JVM2[activity-service instance 2]
    SF2[LocalSingleFlight]
    B2[Semaphore 8]
    C2[consumer activity-uuid2]
  end
  R[(Redis: Lua admission, SET NX PX lock, fences, consumer group)]
  PG[(PostgreSQL: conditional UPDATE, unique index, SKIP LOCKED)]
  JVM1 --> R
  JVM2 --> R
  JVM1 --> PG
  JVM2 --> PG`,
      sourceRefs: [
        { ref: "m02.consumer-name", note: { en: "One group for all instances, a random consumer name per JVM: Redis distributes entries across instances and tracks pending entries per consumer.", zh: "所有实例共用一个组，每个 JVM 使用随机的消费者名：Redis 在实例之间分发消息，并按消费者跟踪 pending 消息。" } },
        { ref: "m02.two-consumers-test", note: { en: "Two `GroupEventRegistrationConsumer` objects poll the same group concurrently while 200 joins race: exactly 10 CONFIRMED, `seats_taken` 10, Redis remaining 0, admitted set 10, pending 0.", zh: "两个 `GroupEventRegistrationConsumer` 对象并发轮询同一个组，同时 200 个报名竞争：恰好 10 个 CONFIRMED、`seats_taken` 为 10、Redis 剩余 0、已准入集合 10、pending 0。" } },
        { ref: "m02.single-flight", note: { en: "Per-JVM only: the class comment says \"Per-key request coalescing inside one JVM\". Across instances the distributed lock (Module 09) takes over.", zh: "只在单个 JVM 内：类注释写着“一个 JVM 内按 Key 的请求合并”。跨实例时由分布式锁（模块 09）接管。" } },
      ],
      testWalkthroughIds: ["wt.m02.two-consumers-drain", "CacheInvalidationIntegrationTests#relaysThatShareTheOutboxPublishEveryRowExactlyOnce", "CacheInvalidationIntegrationTests#twoInstancesBothDropTheirL1WhenOneRelaysTheInvalidation"],
      recall: [
        { prompt: { en: "Give two project guarantees that must hold across instances and the shared mechanism behind each.", zh: "说出两个必须跨实例成立的项目保证，以及各自背后的共享机制。" }, answer: { en: "Capacity: Redis Lua + PostgreSQL conditional UPDATE. One rebuild per key cluster-wide: Redis SET NX PX lock with compare-and-delete (also: SKIP LOCKED for relay rows, consumer group for stream entries).", zh: "容量：Redis Lua + PostgreSQL 条件 UPDATE。全集群每个 Key 只重建一次：Redis SET NX PX 锁 + 比较后删除（另外：relay 行用 SKIP LOCKED，Stream 消息用消费者组）。" } },
        { prompt: { en: "Why is it safe that every instance runs the relay?", zh: "为什么每个实例都运行 relay 是安全的？" }, answer: { en: "FOR UPDATE SKIP LOCKED gives each row to one relay at a time; a test shows two relays publish 40 rows exactly 40 times.", zh: "FOR UPDATE SKIP LOCKED 让每一行同一时间只属于一个 relay；测试表明两个 relay 发布 40 行，总共恰好 40 次。" } },
      ],
      quizIds: ["q.m02.multi-instance-break", "q.m02.bulkhead-multiply"],
      interviewIds: ["q.m02.multi-instance-interview"],
      summary: {
        keyPoints: [
          { en: "In-JVM tools coordinate threads; cross-instance guarantees need Redis, PostgreSQL or a broker.", zh: "JVM 内工具协调线程；跨实例保证需要 Redis、PostgreSQL 或消息代理。" },
          { en: "Scheduled jobs run on every instance: design them to be safe in parallel.", zh: "调度任务在每个实例上运行：要设计成可以并行运行而安全。" },
          { en: "Per-JVM limits (bulkhead, pools) multiply with instance count.", zh: "每个 JVM 的限制（舱壁、连接池）会随实例数相乘。" },
          { en: "Multi-instance evidence: two local replicas, not multiple hosts.", zh: "多实例证据：两个本地副本，不是多台主机。" },
        ],
        misconceptions: [
          { en: "\"synchronized on the service makes registration safe.\" — Only within one JVM.", zh: "“在 service 上加 synchronized 就能让报名安全。”——只在一个 JVM 内有效。" },
          { en: "\"Local single-flight guarantees one database load cluster-wide.\" — One per JVM; the distributed lock covers the cluster.", zh: "“本地 single-flight 保证全集群只加载一次数据库。”——每个 JVM 一次；全集群由分布式锁覆盖。" },
        ],
      },
      glossary: ["g.m02-consumer-group-instance"],
      playgrounds: ["g-cross-instance", "e-lock-expiration"],
      experiments: ["C05", "C07"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m02.two-consumers-drain",
      testId: "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
      kind: "concurrency",
      guarantee: { en: "With 200 concurrent joins and two consumers draining the same stream group at the same time, exactly `capacity` registrations are confirmed and Redis and PostgreSQL agree, with no pending entries left.", zh: "在 200 个并发报名、两个消费者同时消费同一个 Stream 组的情况下，恰好确认 `capacity` 个报名，Redis 与 PostgreSQL 一致，且没有遗留 pending 消息。" },
      withoutImplementation: { en: "Without the Lua admission, more than 10 joins could be QUEUED; without the conditional UPDATE and unique index, two consumers could confirm the same person or exceed capacity; without proper acknowledgement, pending entries would remain.", zh: "没有 Lua 准入，可能有超过 10 个报名被 QUEUED；没有条件 UPDATE 和唯一索引，两个消费者可能确认同一个人或超出容量；没有正确确认，会遗留 pending 消息。" },
      whyNecessary: { en: "It exercises the whole asynchronous pipeline under contention on both ends — producers racing in Redis and two consumers racing in PostgreSQL — which no single-threaded test can do.", zh: "它在两端同时制造争用来检验整条异步链路——生产者在 Redis 中竞争、两个消费者在 PostgreSQL 中竞争——这是单线程测试做不到的。" },
      realDeps: { en: "Real PostgreSQL and Redis (Testcontainers via AbstractIntegrationTest), real Lua script, real consumer group, real `RegistrationFulfillmentService` transactions.", zh: "真实的 PostgreSQL 和 Redis（通过 AbstractIntegrationTest 使用 Testcontainers）、真实的 Lua 脚本、真实的消费者组、真实的 `RegistrationFulfillmentService` 事务。" },
      mockedDeps: { en: "`TrailCatalogClient` (always returns true) and `JwtDecoder` from the test base; nothing on the registration path.", zh: "测试基类中的 `TrailCatalogClient`（总是返回 true）和 `JwtDecoder`；报名路径上没有 Mock。" },
      dataSetup: { en: "Tables and stream cleared; an event with capacity 10 created through `GroupEventService.create` (which also writes the Redis meta and counter). The scheduled poller is disabled (`activity.registration.poller.enabled=false`) so the test controls consumption.", zh: "清空表和 Stream；通过 `GroupEventService.create` 创建容量为 10 的活动（同时写入 Redis 元数据和计数器）。调度 poller 被禁用（`activity.registration.poller.enabled=false`），由测试控制消费。" },
      concurrencyControl: { en: "A 2-thread pool runs two consumer objects in a loop (`while (joining.get() || pending() > 0) pollOnce()`); the 200 joins run through `concurrently(...)`, a 200-thread pool released by one `CountDownLatch` gate. An `AtomicBoolean joining` tells the consumers when producers are done.", zh: "一个 2 线程的线程池循环运行两个消费者对象（`while (joining.get() || pending() > 0) pollOnce()`）；200 个报名通过 `concurrently(...)` 运行，即由一个 `CountDownLatch` 闸门放行的 200 线程线程池。`AtomicBoolean joining` 告诉消费者生产者何时结束。" },
      operation: { en: "200 distinct users call `EventRegistrationService.join` at once while both consumers poll.", zh: "200 个不同用户同时调用 `EventRegistrationService.join`，同时两个消费者在轮询。" },
      assertions: { en: "10 QUEUED and 190 FULL outcomes; 10 CONFIRMED rows; `seats_taken` = 10; 0 non-CONFIRMED rows; Redis remaining = 0; admitted set size = 10; pending = 0.", zh: "10 个 QUEUED、190 个 FULL；10 行 CONFIRMED；`seats_taken` = 10；0 行非 CONFIRMED；Redis 剩余 = 0；已准入集合大小 = 10；pending = 0。" },
      whyAssertionsProve: { en: "They check every store against the invariant at once: the HTTP-level outcomes, the PostgreSQL rows and counter, the Redis counter and set, and the stream's pending list. Any leak (a seat taken in Redis but not PostgreSQL, a stuck entry) breaks one of them.", zh: "它们同时检查每个存储是否满足不变量：服务层结果、PostgreSQL 行和计数器、Redis 计数器和集合，以及 Stream 的 pending 列表。任何泄漏（Redis 占了座位而 PostgreSQL 没有、消息卡住）都会破坏其中一项。" },
      wouldFailIf: { en: "Admission were split into separate Redis commands; the consumer acknowledged before committing; `tryReserveSeat` lost its `seats_taken < capacity` condition; or the unique index were dropped and two consumers both inserted.", zh: "准入被拆成多条 Redis 命令；消费者在提交前就确认；`tryReserveSeat` 丢失了 `seats_taken < capacity` 条件；或唯一索引被删除导致两个消费者都插入。" },
      doesNotProve: { en: "Behaviour with two separate JVMs or hosts (both consumers share one JVM and one Spring context), consumer crashes, Redis or PostgreSQL failures, or performance. Thread timing on one machine is evidence, not proof of every interleaving.", zh: "不能证明两个独立 JVM 或主机下的行为（两个消费者共享一个 JVM 和一个 Spring 上下文）、消费者崩溃、Redis 或 PostgreSQL 故障，或性能。单机上的线程时序是证据，不是对所有交错的证明。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
      interviewAngle: { en: "\"How did you test concurrency end to end?\" — Describe the start gate, the two consumers, and that the assertions cover Redis, the stream and PostgreSQL together; then say what it does not cover (separate JVMs).", zh: "“你是如何端到端测试并发的？”——描述起跑门、两个消费者，以及断言同时覆盖 Redis、Stream 和 PostgreSQL；然后说明它没有覆盖的（独立 JVM）。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Clear state, create an event with 10 seats, build a second consumer object with its own random consumer name.", zh: "清空状态，创建 10 座的活动，构建第二个消费者对象（有自己的随机消费者名）。" }, expectedState: { en: "Redis seats = 10, stream group ready, no rows.", zh: "Redis seats = 10，Stream 组就绪，没有行。" } },
        { label: { en: "Start consumers", zh: "启动消费者" }, detail: { en: "Two threads loop `pollOnce()` until producers finish and nothing is pending.", zh: "两个线程循环 `pollOnce()`，直到生产者结束且没有 pending。" } },
        { label: { en: "Race the joins", zh: "并发报名" }, detail: { en: "200 threads wait on the latch, then call `join` together; FULL rejections are collected as strings.", zh: "200 个线程等待 Latch，然后一起调用 `join`；FULL 拒绝被收集为字符串。" }, expectedState: { en: "10 QUEUED, 190 FULL.", zh: "10 个 QUEUED、190 个 FULL。" } },
        { label: { en: "Drain and stop", zh: "消费完并停止" }, detail: { en: "Set `joining=false`, await consumer termination, run one final `pollOnce()`.", zh: "设置 `joining=false`，等待消费者结束，再执行一次 `pollOnce()`。" } },
        { label: { en: "Assert every store", zh: "断言每个存储" }, detail: { en: "PostgreSQL rows and counter, Redis counter and set, pending list.", zh: "PostgreSQL 行和计数器、Redis 计数器和集合、pending 列表。" }, expectedState: { en: "10 / 10 / 0 / 10 / 0.", zh: "10 / 10 / 0 / 10 / 0。" } },
      ],
      predict: { question: { en: "Two consumers race to fulfil the same 10 admissions. How many CONFIRMED rows do you expect, and why can't a person be confirmed twice?", zh: "两个消费者竞争履约同样的 10 个准入。你预计有多少行 CONFIRMED？为什么一个人不会被确认两次？" }, answer: { en: "Exactly 10. Each stream entry is delivered to one consumer, and even on redelivery `fulfill` returns ALREADY_ACTIVE (pre-check plus the partial unique index), so a second row cannot be committed.", zh: "恰好 10 行。每条 Stream 消息只投递给一个消费者，即使重投，`fulfill` 也会返回 ALREADY_ACTIVE（预检查加部分唯一索引），所以第二行无法提交。" } },
      productionRefs: ["m02.consumer-name", "m03.fulfill", "m00.try-reserve-seat"],
      prereqLessons: ["m02-coordination-primitives", "m00-registration-problem"],
    },
    {
      id: "wt.m02.single-flight-failure",
      testId: "LocalSingleFlightTests#aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall",
      kind: "concurrency",
      guarantee: { en: "If the leader's load fails, every waiting follower receives the same exception, the in-flight entry is removed, and the next call becomes a fresh leader that can succeed.", zh: "如果 leader 的加载失败，所有等待的 follower 都会收到同一个异常，进行中条目被移除，下一次调用成为新的 leader 并可以成功。" },
      withoutImplementation: { en: "Without `completeExceptionally`, followers would hang until their timeout; without `remove(key, mine)` in `finally`, the failed future would stay in the map and every later call would fail instantly (a poisoned key).", zh: "没有 `completeExceptionally`，follower 会一直挂到超时；如果 `finally` 中没有 `remove(key, mine)`，失败的 Future 会留在 Map 中，之后每次调用都会立即失败（被污染的 Key）。" },
      whyNecessary: { en: "Failure paths in concurrent code are where hangs and poisoned state hide; a happy-path test would never reveal them.", zh: "并发代码的失败路径正是挂起和污染状态藏身之处；正常路径的测试永远发现不了。" },
      realDeps: { en: "The real `LocalSingleFlight` and real `ReadCacheMetrics` on a `SimpleMeterRegistry`. No Spring context, no Redis, no database.", zh: "真实的 `LocalSingleFlight` 和基于 `SimpleMeterRegistry` 的真实 `ReadCacheMetrics`。没有 Spring 上下文、没有 Redis、没有数据库。" },
      mockedDeps: { en: "None — the loader is a lambda that waits on a latch and then throws `IllegalStateException(\"origin down\")`.", zh: "无——loader 是一个等待 Latch 然后抛出 `IllegalStateException(\"origin down\")` 的 lambda。" },
      dataSetup: { en: "A random UUID key; a 21-thread pool; two latches `leaderRunning` and `release`.", zh: "一个随机 UUID Key；一个 21 线程的线程池；两个 Latch：`leaderRunning` 和 `release`。" },
      concurrencyControl: { en: "The leader signals `leaderRunning` from inside the loader, so the test knows it holds the in-flight slot; 20 followers are then submitted, and the test waits until the follower metric reaches 20 before counting down `release`. No sleeps decide the order.", zh: "leader 在 loader 内部触发 `leaderRunning`，于是测试知道它占据了进行中位置；然后提交 20 个 follower，测试等到 follower 指标达到 20 才对 `release` 倒数。顺序不靠 sleep 决定。" },
      operation: { en: "Release the leader, which throws.", zh: "放行 leader，它抛出异常。" },
      assertions: { en: "Leader and all 20 followers fail with root message \"origin down\"; `inflightCount()` is 0; the failure counter is 1; a new `execute` returns \"recovered\" with role LEADER.", zh: "leader 和全部 20 个 follower 都以根消息 \"origin down\" 失败；`inflightCount()` 为 0；失败计数为 1；新的 `execute` 返回 \"recovered\"，角色为 LEADER。" },
      whyAssertionsProve: { en: "They cover the three failure-path properties: propagation to all waiters, cleanup of shared state, and recovery on the next call.", zh: "它们覆盖了失败路径的三个性质：传播给所有等待者、清理共享状态、下一次调用能恢复。" },
      wouldFailIf: { en: "`finally` used `remove(key)` incorrectly or not at all; followers did not unwrap `ExecutionException`; or the leader swallowed the exception instead of rethrowing.", zh: "`finally` 中错误地使用 `remove(key)` 或根本没有删除；follower 没有解包 `ExecutionException`；或 leader 吞掉异常而没有重新抛出。" },
      doesNotProve: { en: "Anything across JVMs (that is the distributed lock's job), behaviour with real Redis/PostgreSQL loaders, or timeouts (a separate test covers the follower timeout).", zh: "不能证明任何跨 JVM 的行为（那是分布式锁的职责）、使用真实 Redis/PostgreSQL loader 时的行为，或超时（另有测试覆盖 follower 超时）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=LocalSingleFlightTests#aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall",
      interviewAngle: { en: "\"What happens to waiting requests if the one doing the work fails?\" — Explain completeExceptionally, unwrapping, and remove-in-finally; mention the latches that make the test deterministic.", zh: "“如果干活的那个请求失败了，等待的请求会怎样？”——解释 completeExceptionally、解包和在 finally 中删除；并提到让测试确定的 Latch。" },
      steps: [
        { label: { en: "Leader enters", zh: "leader 进入" }, detail: { en: "Submit the leader; await `leaderRunning`.", zh: "提交 leader；等待 `leaderRunning`。" }, expectedState: { en: "inflight = {key → future}", zh: "inflight = {key → future}" } },
        { label: { en: "Followers attach", zh: "follower 附着" }, detail: { en: "Submit 20 callers; wait until the follower counter is 20.", zh: "提交 20 个调用者；等待 follower 计数达到 20。" } },
        { label: { en: "Leader fails", zh: "leader 失败" }, detail: { en: "Count down `release`; the loader throws; `completeExceptionally` wakes all followers.", zh: "对 `release` 倒数；loader 抛异常；`completeExceptionally` 唤醒所有 follower。" }, expectedState: { en: "inflight = {}", zh: "inflight = {}" } },
        { label: { en: "Recover", zh: "恢复" }, detail: { en: "A new call leads and returns \"recovered\".", zh: "新调用成为 leader 并返回 \"recovered\"。" } },
      ],
      predict: { question: { en: "After the failure, is the next call for the same key a LEADER or a FOLLOWER?", zh: "失败之后，同一 Key 的下一次调用是 LEADER 还是 FOLLOWER？" }, answer: { en: "LEADER — the failed future was removed in `finally`, so nothing is in flight.", zh: "LEADER——失败的 Future 已在 `finally` 中被移除，没有进行中的 flight。" } },
      productionRefs: ["m02.single-flight"],
      prereqLessons: ["m02-executors-futures"],
    },
    {
      id: "wt.m02.scheduled-poller",
      testId: "GroupEventPollerEndToEndTests#scheduledPollerConfirmsAJoinWithoutHelp",
      kind: "e2e",
      guarantee: { en: "With the real `@Scheduled` poller enabled, a join that returned QUEUED becomes CONFIRMED without the test calling `pollOnce()`.", zh: "启用真实的 `@Scheduled` poller 后，返回 QUEUED 的报名会变为 CONFIRMED，而测试无需调用 `pollOnce()`。" },
      withoutImplementation: { en: "If `@EnableScheduling` were missing, the poller bean disabled by its property, or the poller swallowed its own scheduling, the registration would stay QUEUED and the await would time out.", zh: "如果缺少 `@EnableScheduling`、poller Bean 被属性禁用，或 poller 自身调度出问题，报名会一直停留在 QUEUED，await 会超时。" },
      whyNecessary: { en: "Every other integration test disables the scheduled poller and drives `pollOnce()` by hand for determinism. This is the one test proving the scheduling wiring itself works.", zh: "其他所有集成测试为了确定性都禁用了调度 poller，并手动调用 `pollOnce()`。这是唯一证明调度装配本身正常工作的测试。" },
      realDeps: { en: "Full Spring context with the scheduler, real PostgreSQL and Redis containers, real consumer.", zh: "包含调度器的完整 Spring 上下文、真实的 PostgreSQL 和 Redis 容器、真实的消费者。" },
      mockedDeps: { en: "`TrailCatalogClient` and `JwtDecoder` (test base). The read cache is disabled by the test base, so the relay and reconciler beans do not exist in this context.", zh: "`TrailCatalogClient` 和 `JwtDecoder`（测试基类）。测试基类禁用了读缓存，所以这个上下文中不存在 relay 和 reconciler Bean。" },
      dataSetup: { en: "`@TestPropertySource`: `poller.enabled=true`, `poller.delay-ms=100`. `@DirtiesContext` discards the context so its poller cannot consume entries of other test classes.", zh: "`@TestPropertySource`：`poller.enabled=true`、`poller.delay-ms=100`。`@DirtiesContext` 丢弃上下文，防止它的 poller 消费其他测试类的消息。" },
      concurrencyControl: { en: "No manual threads: the scheduler thread does the work; the test uses a bounded `Eventually.await` instead of sleeping a fixed time.", zh: "没有手动线程：由调度线程完成工作；测试使用有界的 `Eventually.await`，而不是固定时间的 sleep。" },
      operation: { en: "Create an event, join as user-a, then wait.", zh: "创建活动，以 user-a 报名，然后等待。" },
      assertions: { en: "The join returns QUEUED; eventually the status endpoint returns CONFIRMED.", zh: "报名返回 QUEUED；最终状态接口返回 CONFIRMED。" },
      whyAssertionsProve: { en: "Only a scheduled `pollOnce()` can move the state from QUEUED to CONFIRMED in this test.", zh: "在这个测试中，只有调度执行的 `pollOnce()` 能把状态从 QUEUED 变为 CONFIRMED。" },
      wouldFailIf: { en: "Scheduling were not enabled, the poller's `@ConditionalOnProperty` did not match, or the consumer could not read the group.", zh: "调度没有启用、poller 的 `@ConditionalOnProperty` 不匹配，或消费者无法读取消费者组。" },
      doesNotProve: { en: "Anything about scheduler contention: the relay and reconciler are absent (read cache disabled), the pool size is not asserted, and no slow Redis is simulated. It is the closest existing test to the scheduler topic, not a regression test for the contention fix.", zh: "不能证明任何关于调度器争用的事：relay 和 reconciler 不存在（读缓存被禁用），没有断言线程池大小，也没有模拟慢 Redis。它是现有测试中最接近调度主题的，但不是争用修复的回归测试。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventPollerEndToEndTests",
      interviewAngle: { en: "Use it to show you understand test scope: \"this proves the scheduling wiring; it does not prove isolation from the cache relay — that is covered by configuration and review, and here's the test I'd add.\"", zh: "用它展示你理解测试范围：“这证明了调度装配；它不能证明与缓存 relay 的隔离——那由配置和审查覆盖，而这是我会补充的测试。”" },
      steps: [
        { label: { en: "Context", zh: "上下文" }, detail: { en: "Spring starts with the poller enabled at 100 ms.", zh: "Spring 启动，poller 以 100 ms 间隔启用。" } },
        { label: { en: "Join", zh: "报名" }, detail: { en: "`registrations.join(event, \"user-a\")` returns QUEUED.", zh: "`registrations.join(event, \"user-a\")` 返回 QUEUED。" }, expectedState: { en: "Admitted in Redis, no row in PostgreSQL.", zh: "已在 Redis 准入，PostgreSQL 中没有行。" } },
        { label: { en: "Wait", zh: "等待" }, detail: { en: "`await(...)` polls the status until CONFIRMED or the bound expires.", zh: "`await(...)` 轮询状态，直到 CONFIRMED 或超出上限。" }, expectedState: { en: "CONFIRMED row committed by the scheduler thread.", zh: "调度线程提交了 CONFIRMED 行。" } },
      ],
      productionRefs: ["m02.poller", "m00.activity-app"],
      prereqLessons: ["m02-scheduler-contention"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m02.count-plus-plus", category: "java-concurrency", difficulty: "foundation", format: "race", lessonId: "m02-threads-races",
      prompt: { en: "Two threads each run `counter++` 1,000 times on a shared plain `int` that starts at 0. What final values are possible?", zh: "两个线程各自对一个初始为 0 的共享普通 `int` 执行 1,000 次 `counter++`。最终可能是哪些值？" },
      options: [
        { id: "a", text: { en: "Always exactly 2000", zh: "总是恰好 2000" }, correct: false, why: { en: "`++` is read-add-write; updates can be lost.", zh: "`++` 是读-加-写；更新可能丢失。" } },
        { id: "b", text: { en: "Any value up to 2000 (typically less), because increments can be lost", zh: "不超过 2000 的值（通常更少），因为自增可能丢失" }, correct: true, why: { en: "Interleaved read-modify-write loses updates.", zh: "交错的读-改-写会丢失更新。" } },
        { id: "c", text: { en: "More than 2000 is possible", zh: "可能超过 2000" }, correct: false, why: { en: "Each successful write is at most +1 over some earlier value.", zh: "每次成功写入最多比某个更早的值 +1。" } },
      ],
      hints: [{ en: "Count the machine-level steps of `++`.", zh: "数一数 `++` 在机器层面的步骤。" }],
      explanation: { en: "Fix with `AtomicInteger.incrementAndGet()`, a lock, or — for the business invariant — a shared atomic store.", zh: "用 `AtomicInteger.incrementAndGet()`、锁，或者——对于业务不变量——共享的原子存储来修复。" },
    },
    {
      id: "q.m02.which-threads", category: "java-concurrency", difficulty: "intermediate", format: "multi", lessonId: "m02-threads-races",
      prompt: { en: "Which of these run on threads other than the HTTP request thread? (Select all.)", zh: "以下哪些运行在 HTTP 请求线程之外的线程上？（多选）" },
      options: [
        { id: "a", text: { en: "`GroupEventRegistrationPoller.poll`", zh: "`GroupEventRegistrationPoller.poll`" }, correct: true, why: { en: "A @Scheduled method on the scheduler pool.", zh: "调度线程池上的 @Scheduled 方法。" } },
        { id: "b", text: { en: "`CacheInvalidationRelay.poll`", zh: "`CacheInvalidationRelay.poll`" }, correct: true, why: { en: "Also @Scheduled.", zh: "同样是 @Scheduled。" } },
        { id: "c", text: { en: "`CdcCacheInvalidationConsumer.onRecord`", zh: "`CdcCacheInvalidationConsumer.onRecord`" }, correct: true, why: { en: "Kafka listener container thread (CDC mode).", zh: "Kafka 监听容器线程（CDC 模式）。" } },
        { id: "d", text: { en: "`GroupEventController.join`", zh: "`GroupEventController.join`" }, correct: false, why: { en: "Runs on the Tomcat request thread.", zh: "运行在 Tomcat 请求线程上。" } },
      ],
      hints: [{ en: "Look for @Scheduled and @KafkaListener.", zh: "找 @Scheduled 和 @KafkaListener。" }],
      explanation: { en: "Background work runs on scheduler and listener threads; controllers run on request threads.", zh: "后台工作运行在调度线程和监听线程上；Controller 运行在请求线程上。" },
      refs: ["m02.poller", "m02.cdc-listener"],
    },
    {
      id: "q.m02.volatile-atomic", category: "java-concurrency", difficulty: "intermediate", format: "truefalse", lessonId: "m02-jmm-visibility",
      prompt: { en: "True or false: declaring a counter `volatile` makes `counter++` thread-safe.", zh: "判断：把计数器声明为 `volatile` 就能让 `counter++` 线程安全。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "volatile gives visibility, not atomicity of read-modify-write.", zh: "volatile 提供可见性，不提供读-改-写的原子性。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Use AtomicInteger/AtomicLong or a lock.", zh: "要用 AtomicInteger/AtomicLong 或锁。" } },
      ],
      hints: [{ en: "Visibility ≠ atomicity.", zh: "可见性 ≠ 原子性。" }],
      explanation: { en: "The project uses volatile only for independent flags (CacheLabControls) and lock-free reads of values written under a lock (GroupEventStreamMetrics).", zh: "项目只把 volatile 用于独立标志（CacheLabControls）以及对锁内写入值的无锁读取（GroupEventStreamMetrics）。" },
      refs: ["m02.lab-controls-volatile"],
    },
    {
      id: "q.m02.happens-before-future", category: "java-concurrency", difficulty: "l4", format: "single", lessonId: "m02-jmm-visibility",
      prompt: { en: "In LocalSingleFlight, why does a follower see a fully built value after `leader.get(...)` returns, with no `volatile` or lock in the class?", zh: "在 LocalSingleFlight 中，为什么 follower 在 `leader.get(...)` 返回后能看到完整构建的值，而类中并没有 `volatile` 或锁？" },
      options: [
        { id: "a", text: { en: "Because Java objects are always visible to all threads", zh: "因为 Java 对象总是对所有线程可见" }, correct: false, why: { en: "Without happens-before, they are not.", zh: "没有 happens-before 就不是。" } },
        { id: "b", text: { en: "`complete(value)` happens-before a `get()` that returns that value", zh: "`complete(value)` happens-before 返回该值的 `get()`" }, correct: true, why: { en: "CompletableFuture provides that memory-consistency guarantee.", zh: "CompletableFuture 提供了这种内存一致性保证。" } },
        { id: "c", text: { en: "Because the loader runs on the follower's thread", zh: "因为 loader 运行在 follower 的线程上" }, correct: false, why: { en: "It runs on the leader's thread.", zh: "它运行在 leader 的线程上。" } },
      ],
      hints: [{ en: "Concurrency utilities document memory-consistency effects.", zh: "并发工具类会说明其内存一致性效果。" }],
      explanation: { en: "The same applies to ConcurrentHashMap put→get and CountDownLatch countDown→await.", zh: "ConcurrentHashMap 的 put→get 和 CountDownLatch 的 countDown→await 同理。" },
      refs: ["m02.single-flight"],
    },
    {
      id: "q.m02.cas-warn", category: "java-concurrency", difficulty: "intermediate", format: "predict", lessonId: "m02-locks-atomics",
      prompt: { en: "Redis is down. Three relay invocations fail within the same millisecond, 31 s after the last WARN. How many WARN lines are logged?", zh: "Redis 宕机。距上次 WARN 31 秒后，三次 relay 调用在同一毫秒内失败。会记录几条 WARN？" },
      code: { lang: "java", code: "long now = System.nanoTime();\nlong last = lastWarnNanos.get();\nif (now - last > WARN_EVERY.toNanos() && lastWarnNanos.compareAndSet(last, now)) {\n    log.warn(...);\n}", caption: { en: "CacheInvalidationRelay#poll (excerpt)", zh: "CacheInvalidationRelay#poll（节选）" } },
      options: [
        { id: "a", text: { en: "3", zh: "3" }, correct: false, why: { en: "Only one CAS from the same `last` can succeed.", zh: "从同一个 `last` 出发只有一个 CAS 能成功。" } },
        { id: "b", text: { en: "1", zh: "1" }, correct: true, why: { en: "The first CAS wins; the others see a changed value.", zh: "第一个 CAS 胜出；其他的看到值已改变。" } },
        { id: "c", text: { en: "0", zh: "0" }, correct: false, why: { en: "31 s > 30 s, so one logs.", zh: "31 秒 > 30 秒，所以会有一条。" } },
      ],
      hints: [{ en: "compareAndSet(expected, new) succeeds only if the value is still expected.", zh: "compareAndSet(expected, new) 只有在值仍为 expected 时才成功。" }],
      explanation: { en: "(In practice the relay runs on one scheduled task, but the code is written to be correct even if called concurrently.)", zh: "（实际上 relay 只在一个调度任务中运行，但代码写得即使被并发调用也正确。）" },
      refs: ["m02.relay-poll"],
    },
    {
      id: "q.m02.sync-vs-atomic", category: "java-concurrency", difficulty: "intermediate", format: "decision", lessonId: "m02-locks-atomics",
      prompt: { en: "GroupEventStreamMetrics must refresh three values from Redis at most once per interval, even if several scrapes arrive together. Which tool fits best?", zh: "GroupEventStreamMetrics 必须在每个间隔内最多从 Redis 刷新三个值一次，即使多个抓取同时到来。哪种工具最合适？" },
      options: [
        { id: "a", text: { en: "Three AtomicLongs", zh: "三个 AtomicLong" }, correct: false, why: { en: "The decision \"stale? then refresh all three\" spans several variables and an I/O call.", zh: "“是否过期？过期则刷新三个”这个决定跨越多个变量和一次 I/O 调用。" } },
        { id: "b", text: { en: "A synchronized block on a private lock, with volatile result fields for lock-free reads", zh: "在私有锁上的 synchronized 块，结果字段用 volatile 以便无锁读取" }, correct: true, why: { en: "That is exactly what the class does.", zh: "这正是该类的做法。" } },
        { id: "c", text: { en: "A Redis distributed lock", zh: "Redis 分布式锁" }, correct: false, why: { en: "The metric is per JVM; no cross-instance coordination is needed.", zh: "指标是每个 JVM 的；不需要跨实例协调。" } },
      ],
      hints: [{ en: "Multi-variable check-then-act inside one JVM.", zh: "一个 JVM 内的多变量检查再执行。" }],
      explanation: { en: "Locks for compound invariants; atomics for single variables; distributed tools only for cross-instance needs.", zh: "复合不变量用锁；单变量用原子类；只有跨实例需求才用分布式工具。" },
      refs: ["m02.stream-metrics-refresh"],
    },
    {
      id: "q.m02.singleflight-order", category: "java-concurrency", difficulty: "intermediate", format: "order", lessonId: "m02-executors-futures",
      prompt: { en: "Order the steps a LEADER goes through in `LocalSingleFlight.execute`.", zh: "按顺序排列 LEADER 在 `LocalSingleFlight.execute` 中经历的步骤。" },
      orderItems: [
        { en: "Create an empty CompletableFuture `mine`", zh: "创建空的 CompletableFuture `mine`" },
        { en: "`putIfAbsent(key, mine)` returns null", zh: "`putIfAbsent(key, mine)` 返回 null" },
        { en: "Run the loader on the current thread", zh: "在当前线程上运行 loader" },
        { en: "`mine.complete(value)` (or `completeExceptionally`)", zh: "`mine.complete(value)`（或 `completeExceptionally`）" },
        { en: "`inflight.remove(key, mine)` in finally", zh: "在 finally 中 `inflight.remove(key, mine)`" },
      ],
      hints: [{ en: "Register first, clean up last.", zh: "先登记，最后清理。" }],
      explanation: { en: "Followers that arrive between steps 2 and 5 wait on `mine`.", zh: "在第 2 步和第 5 步之间到达的 follower 会等待 `mine`。" },
      refs: ["m02.single-flight"],
    },
    {
      id: "q.m02.follower-timeout", category: "java-concurrency", difficulty: "l4", format: "single", lessonId: "m02-executors-futures",
      prompt: { en: "A follower's `get(50 ms)` times out while the leader is still loading. What happens to the leader's work?", zh: "leader 还在加载时，一个 follower 的 `get(50 ms)` 超时了。leader 的工作会怎样？" },
      options: [
        { id: "a", text: { en: "It is cancelled for everyone", zh: "对所有人取消" }, correct: false, why: { en: "The shared future is never cancelled.", zh: "共享 Future 从不被取消。" } },
        { id: "b", text: { en: "It continues; only that follower gets RebuildWaitTimeoutException; other followers still receive the value", zh: "继续进行；只有该 follower 收到 RebuildWaitTimeoutException；其他 follower 仍然拿到值" }, correct: true, why: { en: "Test `aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled`.", zh: "测试 `aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled`。" } },
        { id: "c", text: { en: "The follower becomes the new leader", zh: "该 follower 成为新的 leader" }, correct: false, why: { en: "It simply gives up.", zh: "它只是放弃。" } },
      ],
      hints: [{ en: "Read the class Javadoc bullets.", zh: "读类 Javadoc 中的要点。" }],
      explanation: { en: "Cancelling shared work because one waiter is impatient would punish everyone else.", zh: "因为一个等待者不耐烦就取消共享工作，会惩罚其他所有人。" },
      refs: ["m02.single-flight"],
      testIds: ["LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled"],
    },
    {
      id: "q.m02.semaphore-503", category: "java-concurrency", difficulty: "intermediate", format: "predict", lessonId: "m02-coordination-primitives",
      prompt: { en: "All 8 origin permits are held by slow loads. A new cache miss for event detail waits `acquire-timeout` and still gets no permit. What does the client receive?", zh: "8 个源许可都被慢加载占用。一个新的活动详情缓存未命中等待了 `acquire-timeout` 仍拿不到许可。客户端收到什么？" },
      options: [
        { id: "a", text: { en: "It waits indefinitely", zh: "无限期等待" }, correct: false, why: { en: "tryAcquire has a timeout.", zh: "tryAcquire 有超时。" } },
        { id: "b", text: { en: "503 `EVENT_READ_UNAVAILABLE` with Retry-After", zh: "503 `EVENT_READ_UNAVAILABLE` 并带 Retry-After" }, correct: true, why: { en: "CacheOriginSaturatedException is mapped by GroupEventExceptionHandler.", zh: "CacheOriginSaturatedException 由 GroupEventExceptionHandler 映射。" } },
        { id: "c", text: { en: "500", zh: "500" }, correct: false, why: { en: "It is a typed, mapped exception.", zh: "它是有类型且已映射的异常。" } },
        { id: "d", text: { en: "An empty event", zh: "一个空活动" }, correct: false, why: { en: "Never fabricate data.", zh: "绝不编造数据。" } },
      ],
      hints: [{ en: "Look at withPermit and the exception handler.", zh: "看 withPermit 和异常处理器。" }],
      explanation: { en: "Fail fast and explicitly to protect the database; tested by ReadCacheSaturationApiTests.", zh: "快速而明确地失败以保护数据库；由 ReadCacheSaturationApiTests 测试。" },
      refs: ["m02.origin-bulkhead"],
      testIds: ["ReadCacheSaturationApiTests#aSaturatedOriginIsAnExplicit503AndRecoversWhenThePermitIsFree"],
    },
    {
      id: "q.m02.bulkhead-finally", category: "java-concurrency", difficulty: "intermediate", format: "findbug", lessonId: "m02-coordination-primitives",
      prompt: { en: "Find the bug in this rewrite of `withPermit`.", zh: "找出这个 `withPermit` 改写中的 bug。" },
      code: { lang: "java", generic: true, code: "public <T> T withPermit(Supplier<T> load) throws InterruptedException {\n    if (!bulkhead.tryAcquire(3000, TimeUnit.MILLISECONDS)) {\n        throw new CacheOriginSaturatedException();\n    }\n    T result = load.get();\n    bulkhead.release();\n    return result;\n}" },
      options: [
        { id: "a", text: { en: "tryAcquire should be acquire", zh: "tryAcquire 应该改为 acquire" }, correct: false, why: { en: "A bounded wait is intended.", zh: "有界等待是有意为之。" } },
        { id: "b", text: { en: "If `load.get()` throws, the permit is never released; after 8 failures every read is refused", zh: "如果 `load.get()` 抛异常，许可永远不会被释放；8 次失败后所有读取都被拒绝" }, correct: true, why: { en: "release() must be in finally.", zh: "release() 必须放在 finally 中。" } },
        { id: "c", text: { en: "The timeout is too short", zh: "超时太短" }, correct: false, why: { en: "A tuning choice, not a bug.", zh: "这是调优选择，不是 bug。" } },
      ],
      hints: [{ en: "What if the database query throws?", zh: "如果数据库查询抛异常会怎样？" }],
      explanation: { en: "The project's version releases in `finally` and restores the interrupt flag instead of declaring InterruptedException.", zh: "项目的版本在 `finally` 中释放，并恢复中断标志而不是声明 InterruptedException。" },
      refs: ["m02.origin-bulkhead"],
    },
    {
      id: "q.m02.default-pool", category: "java-concurrency", difficulty: "intermediate", format: "single", lessonId: "m02-scheduler-contention",
      prompt: { en: "With `@EnableScheduling` and no `spring.task.scheduling.pool.size`, how many threads run all `@Scheduled` methods in a Spring Boot service?", zh: "启用 `@EnableScheduling` 且未设置 `spring.task.scheduling.pool.size` 时，Spring Boot 服务中有多少个线程运行所有 `@Scheduled` 方法？" },
      options: [
        { id: "a", text: { en: "One per @Scheduled method", zh: "每个 @Scheduled 方法一个" }, correct: false, why: { en: "They share one TaskScheduler.", zh: "它们共享一个 TaskScheduler。" } },
        { id: "b", text: { en: "1", zh: "1" }, correct: true, why: { en: "The auto-configured ThreadPoolTaskScheduler defaults to pool size 1 — the root of the contention.", zh: "自动配置的 ThreadPoolTaskScheduler 默认线程池大小为 1——这正是争用的根源。" } },
        { id: "c", text: { en: "The number of CPU cores", zh: "CPU 核心数" }, correct: false, why: { en: "Not for the scheduler.", zh: "调度器不是这样。" } },
        { id: "d", text: { en: "200, like Tomcat", zh: "200，和 Tomcat 一样" }, correct: false, why: { en: "That is the request thread pool.", zh: "那是请求线程池。" } },
      ],
      hints: [{ en: "Read the comment in activity-service application.yaml.", zh: "读 activity-service application.yaml 中的注释。" }],
      explanation: { en: "\"Spring Boot's default is ONE scheduler thread\" — hence `pool.size: 4`.", zh: "“Spring Boot 默认只有一个调度线程”——因此设置 `pool.size: 4`。" },
      refs: ["m02.scheduling-yaml"],
    },
    {
      id: "q.m02.fixed-delay", category: "java-concurrency", difficulty: "intermediate", format: "truefalse", lessonId: "m02-scheduler-contention",
      prompt: { en: "True or false: with `fixedDelay = 200 ms`, if one relay run takes 5 s, Spring starts overlapping relay runs every 200 ms on extra threads.", zh: "判断：使用 `fixedDelay = 200 ms` 时，如果一次 relay 执行耗时 5 秒，Spring 会每 200 ms 在额外线程上启动重叠的 relay 执行。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "fixedDelay schedules the next run 200 ms after the previous one finishes.", zh: "fixedDelay 在上一次结束 200 ms 后才调度下一次。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "A task never overlaps itself; the issue is that it can block *other* tasks.", zh: "任务不会与自己重叠；问题在于它会阻塞*其他*任务。" } },
      ],
      hints: [{ en: "fixedDelay vs fixedRate.", zh: "fixedDelay 与 fixedRate 的区别。" }],
      explanation: { en: "Contention here is between different jobs on a shared pool.", zh: "这里的争用发生在共享线程池上的不同任务之间。" },
      refs: ["m02.relay-poll"],
    },
    {
      id: "q.m02.contention-fix-decision", category: "java-concurrency", difficulty: "l4", format: "decision", lessonId: "m02-scheduler-contention",
      prompt: { en: "You must stop a slow cache relay from delaying registration confirmations AND stop it from holding PostgreSQL row locks for long. Which change set achieves both?", zh: "你必须阻止慢的缓存 relay 拖慢报名确认，并且阻止它长时间持有 PostgreSQL 行锁。哪组改动能同时做到？" },
      options: [
        { id: "a", text: { en: "Only raise `spring.task.scheduling.pool.size`", zh: "只增大 `spring.task.scheduling.pool.size`" }, correct: false, why: { en: "Isolation, but one batch can still hold row locks for tens of seconds.", zh: "有了隔离，但一批仍可能持有行锁几十秒。" } },
        { id: "b", text: { en: "Only add a per-batch time budget", zh: "只增加每批时间预算" }, correct: false, why: { en: "Locks bounded, but with one thread the poller still waits behind every relay tick.", zh: "锁有界了，但只有一个线程时 poller 仍要排在每次 relay tick 之后。" } },
        { id: "c", text: { en: "Raise the pool size AND add a per-batch time budget that marks only processed rows", zh: "增大线程池 并且 增加只标记已处理行的每批时间预算" }, correct: true, why: { en: "Exactly the two hardening changes.", zh: "正是那两项加固改动。" } },
        { id: "d", text: { en: "Lower the Redis command timeout to 10 ms", zh: "把 Redis 命令超时降到 10 ms" }, correct: false, why: { en: "Healthy-but-busy Redis would then fail spuriously; it does not isolate jobs.", zh: "健康但繁忙的 Redis 会频繁误报失败；也不能隔离任务。" } },
      ],
      hints: [{ en: "Two different resources: threads and row locks.", zh: "两种不同的资源：线程和行锁。" }],
      explanation: { en: "`pool.size: 4` + `BATCH_BUDGET = 1 s` (MULTI_LAYER_CACHE_DESIGN §25).", zh: "`pool.size: 4` + `BATCH_BUDGET = 1 s`（MULTI_LAYER_CACHE_DESIGN §25）。" },
      refs: ["m02.scheduling-yaml", "m02.relay-run-once", "m02.cache-hardening-doc"],
    },
    {
      id: "q.m02.contention-symptom", category: "troubleshooting", difficulty: "l4", format: "grafana",
      lessonId: "m02-scheduler-contention",
      prompt: { en: "On a dashboard you see: `groupevent.admission` p95 flat at ~5 ms, `groupevent.stream.lag` climbing, `groupevent.registration.latency` p95 rising from ~1 s to 40 s, Redis command latency elevated but no errors. What is the most likely cause?", zh: "仪表盘上你看到：`groupevent.admission` p95 稳定在约 5 ms，`groupevent.stream.lag` 不断上升，`groupevent.registration.latency` p95 从约 1 秒升到 40 秒，Redis 命令延迟升高但没有错误。最可能的原因是什么？" },
      options: [
        { id: "a", text: { en: "Overselling in the Lua script", zh: "Lua 脚本超卖" }, correct: false, why: { en: "Admission is healthy and fast.", zh: "准入健康且快速。" } },
        { id: "b", text: { en: "The fulfillment poller is starved of scheduler time (e.g. sharing a thread with a slow job)", zh: "履约 poller 得不到调度时间（例如与慢任务共享线程）" }, correct: true, why: { en: "Admission fine, consumption slow, slow-but-not-failing dependency: the contention signature.", zh: "准入正常、消费变慢、依赖慢但不失败：这是争用的特征。" } },
        { id: "c", text: { en: "Keycloak is down", zh: "Keycloak 宕机" }, correct: false, why: { en: "Admission requests would fail with 401s.", zh: "准入请求会以 401 失败。" } },
        { id: "d", text: { en: "PostgreSQL rejected all registrations", zh: "PostgreSQL 拒绝了所有报名" }, correct: false, why: { en: "That would produce FAILED results and compensations, not a growing lag.", zh: "那会产生 FAILED 结果和补偿，而不是不断增长的积压。" } },
      ],
      hints: [{ en: "Which stage is slow, and which is not?", zh: "哪个阶段慢，哪个不慢？" }],
      explanation: { en: "(Simulated teaching scenario.) Confirm with a thread dump of `scheduling-*` threads.", zh: "（模拟的教学场景。）用 `scheduling-*` 线程的线程转储确认。" },
    },
    {
      id: "q.m02.scheduler-interview", category: "java-concurrency", difficulty: "l5", format: "open", lessonId: "m02-scheduler-contention",
      prompt: { en: "Interview: \"Tell me about a concurrency issue you found and how you fixed it.\"", zh: "面试：“讲一个你发现的并发问题，以及你是如何修复的。”" },
      hints: [{ en: "Context → mechanism → symptom → two fixes → evidence and limits.", zh: "背景 → 机制 → 症状 → 两个修复 → 证据与局限。" }],
      explanation: { en: "The scheduler contention story, told precisely and honestly.", zh: "准确而诚实地讲调度器争用的故事。" },
      rubric: [
        { en: "Context: async fulfillment via a @Scheduled poller; cache added relay + reconciler", zh: "背景：通过 @Scheduled poller 异步履约；缓存加入了 relay + reconciler" },
        { en: "Mechanism: Spring Boot's default scheduler pool is 1, so jobs serialise", zh: "机制：Spring Boot 默认调度线程池为 1，任务被串行化" },
        { en: "Trigger: slow Redis under timeout → long relay batch → QUEUED users not confirmed", zh: "触发：Redis 慢但不超时 → relay 批次很长 → QUEUED 用户得不到确认" },
        { en: "Fixes: pool.size 4 and a 1 s batch budget marking only processed rows (also bounds row locks)", zh: "修复：pool.size 4，以及只标记已处理行的 1 秒批次预算（同时限制行锁）" },
        { en: "Honesty: found by code review, no regression test; shared pool remains; dedicated executor as stronger option", zh: "诚实：由代码审查发现，没有回归测试；仍是共享线程池；专用执行器是更强的方案" },
        { en: "Detection: registration latency and stream lag up, admission latency flat", zh: "检测：报名延迟和 Stream 积压上升，准入延迟平稳" },
      ],
      commonMistakes: [
        { en: "Calling it a production outage", zh: "把它说成生产故障" },
        { en: "Claiming fixedDelay tasks overlap", zh: "声称 fixedDelay 任务会重叠" },
        { en: "Only mentioning the pool size and missing the row-lock aspect", zh: "只提线程池大小，漏掉行锁方面" },
      ],
      modelAnswer: {
        en: "\"In our event service, registrations are confirmed by a scheduled poller that drains a Redis stream every second. When I added a read cache, I also added a scheduled invalidation relay and a reconciler. A review during release hardening pointed out that Spring Boot's scheduler has one thread by default, so all three shared it. If Redis got slow but stayed under its timeout, a relay batch of a hundred rows could hold that thread for tens of seconds, and queued users wouldn't be confirmed — even though the join endpoint looked healthy. I fixed it in two ways: the scheduler pool is now four threads, and each relay batch has a one-second budget and only marks the rows it processed, which also stops it from holding row locks. It's still a shared pool, so a dedicated executor for the poller would be stronger, and I'd add a test that slows Redis and asserts registration latency. To spot it in production you'd see stream lag and registration latency rise with flat admission latency.\"",
        zh: "按“背景（异步履约 poller）→ 机制（默认调度线程只有 1 个）→ 触发（Redis 慢但不超时导致 relay 批次很长）→ 症状（QUEUED 用户得不到确认，准入看起来健康）→ 两个修复（pool.size 4、1 秒批次预算只标记已处理行并限制行锁）→ 诚实局限（代码审查发现、无回归测试、仍是共享线程池）→ 检测方法”的顺序讲。",
      },
      followUps: [
        { en: "Why not a dedicated thread for the poller?", zh: "为什么不给 poller 一个专用线程？" },
        { en: "How would you write a regression test for this?", zh: "你会如何为此写回归测试？" },
        { en: "What happens with three instances of the service?", zh: "服务有三个实例时会怎样？" },
      ],
      refs: ["m02.scheduling-yaml", "m02.relay-run-once"],
    },
    {
      id: "q.m02.scheduler-testdesign", category: "testing", difficulty: "l5", format: "testdesign", lessonId: "m02-scheduler-contention",
      prompt: { en: "Design a regression test that would fail if someone removed `spring.task.scheduling.pool.size: 4` or the relay's batch budget.", zh: "设计一个回归测试：如果有人删除了 `spring.task.scheduling.pool.size: 4` 或 relay 的批次预算，测试就会失败。" },
      hints: [{ en: "You need the relay present, a slow Redis, and a latency assertion on registration.", zh: "需要 relay 存在、Redis 变慢，以及对报名延迟的断言。" }],
      explanation: { en: "A good design makes the slow dependency deterministic and asserts on the registration pipeline, not on thread counts alone.", zh: "好的设计让慢依赖变得确定，并对报名链路做断言，而不仅仅是线程数。" },
      rubric: [
        { en: "Context with read cache enabled and the real scheduled poller enabled (like GroupEventPollerEndToEndTests, but without disabling the cache)", zh: "启用读缓存和真实调度 poller 的上下文（类似 GroupEventPollerEndToEndTests，但不禁用缓存）" },
        { en: "Deterministic slowness: e.g. a spy/stub on RedisReadCache.invalidate that blocks on a latch, plus many outbox rows", zh: "确定的慢：例如对 RedisReadCache.invalidate 打桩或 Spy，让它阻塞在 Latch 上，并准备大量 outbox 行" },
        { en: "Act: join while the relay is blocked; assert CONFIRMED within a bound (e.g. 3 s)", zh: "执行：在 relay 被阻塞时报名；断言在有限时间内（如 3 秒）变为 CONFIRMED" },
        { en: "Separate unit-level check that runOnce returns within ~budget and marks only processed rows", zh: "单独的单元级检查：runOnce 在约预算时间内返回，并只标记已处理的行" },
        { en: "States limits: timing-based assertions need generous bounds; one JVM only", zh: "说明局限：基于时间的断言需要宽松的上限；只覆盖一个 JVM" },
      ],
      modelAnswer: {
        en: "\"I'd start a context with the cache and the scheduled poller both enabled. I'd make the relay deterministically slow by spying on the Redis invalidation and blocking it on a latch, and insert enough outbox rows. Then I'd join and assert the registration becomes CONFIRMED within a few seconds while the relay is still blocked — with a pool size of one, that assertion fails. Separately, I'd unit-test runOnce with a slow fake to check it returns after roughly the one-second budget and only marks the rows it processed. I'd keep the time bounds generous to avoid flakiness.\"",
        zh: "启用缓存和调度 poller；通过 Spy 让 Redis 失效调用阻塞在 Latch 上制造确定的慢；插入足够多的 outbox 行；报名并断言在 relay 仍被阻塞时几秒内变为 CONFIRMED（线程池为 1 时会失败）；另外单元测试 runOnce 在约 1 秒预算后返回且只标记已处理行；时间上限要宽松以避免不稳定。",
      },
      refs: ["m02.relay-run-once", "m02.poller"],
      testIds: ["GroupEventPollerEndToEndTests#scheduledPollerConfirmsAJoinWithoutHelp"],
    },
    {
      id: "q.m02.heap-stack", category: "java-concurrency", difficulty: "foundation", format: "single", lessonId: "m02-jvm-memory-gc",
      prompt: { en: "Where does a `CacheEnvelope` stored in Caffeine L1 live?", zh: "存放在 Caffeine L1 中的 `CacheEnvelope` 位于哪里？" },
      options: [
        { id: "a", text: { en: "On the stack of the thread that created it", zh: "在创建它的线程的栈上" }, correct: false, why: { en: "Stacks hold frames and references, not shared objects.", zh: "栈保存调用帧和引用，不保存共享对象。" } },
        { id: "b", text: { en: "On the heap, shared by all threads", zh: "在堆上，被所有线程共享" }, correct: true, why: { en: "All objects live on the heap.", zh: "所有对象都在堆上。" } },
        { id: "c", text: { en: "In metaspace", zh: "在元空间" }, correct: false, why: { en: "Metaspace holds class metadata.", zh: "元空间保存类元数据。" } },
      ],
      hints: [{ en: "Objects vs frames.", zh: "对象 vs 调用帧。" }],
      explanation: { en: "That is why the cache is bounded by maximumSize and TTL.", zh: "所以缓存要用 maximumSize 和 TTL 限制。" },
    },
    {
      id: "q.m02.jvm-flags", category: "deployment", difficulty: "intermediate", format: "multi", lessonId: "m02-jvm-memory-gc",
      prompt: { en: "Which statements about the Local Demo's `-Xmx512m -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k` are correct? (Select all.)", zh: "关于 Local Demo 的 `-Xmx512m -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k`，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "-Xmx512m caps the heap, not total process memory", zh: "-Xmx512m 限制的是堆，不是进程总内存" }, correct: true, why: { en: "Stacks, metaspace, direct buffers are extra.", zh: "栈、元空间、直接缓冲区另算。" } },
        { id: "b", text: { en: "SerialGC uses one GC thread and stops the application during collection", zh: "SerialGC 使用一个 GC 线程，回收时暂停应用" }, correct: true, why: { en: "Small footprint, fine for small heaps.", zh: "占用小，适合小堆。" } },
        { id: "c", text: { en: "TieredStopAtLevel=1 maximises peak throughput", zh: "TieredStopAtLevel=1 让峰值吞吐最大化" }, correct: false, why: { en: "It stops at C1: faster startup, lower peak performance.", zh: "它停在 C1：启动更快，峰值性能更低。" } },
        { id: "d", text: { en: "-Xss512k sets each thread's stack size", zh: "-Xss512k 设置每个线程的栈大小" }, correct: true, why: { en: "Smaller stacks for many threads.", zh: "为大量线程使用更小的栈。" } },
      ],
      hints: [{ en: "The compose comment explains the goal: many JVMs on one laptop.", zh: "compose 注释说明了目标：一台笔记本上运行很多 JVM。" }],
      explanation: { en: "Demo-oriented settings, not production tuning.", zh: "面向演示的设置，不是生产调优。" },
      refs: ["m02.demo-jvm-opts"],
    },
    {
      id: "q.m02.multi-instance-break", category: "system-design", difficulty: "l4", format: "multi", lessonId: "m02-single-vs-multi-instance",
      prompt: { en: "activity-service now runs as 3 instances. Which guarantees still hold cluster-wide WITHOUT extra work? (Select all.)", zh: "activity-service 现在运行 3 个实例。哪些保证无需额外工作仍在全集群成立？（多选）" },
      options: [
        { id: "a", text: { en: "No overselling", zh: "不超卖" }, correct: true, why: { en: "Redis Lua + PostgreSQL conditional UPDATE are shared.", zh: "Redis Lua + PostgreSQL 条件 UPDATE 是共享的。" } },
        { id: "b", text: { en: "Each relay row published exactly once", zh: "每个 relay 行恰好发布一次" }, correct: true, why: { en: "FOR UPDATE SKIP LOCKED.", zh: "FOR UPDATE SKIP LOCKED。" } },
        { id: "c", text: { en: "At most 8 concurrent origin loads to PostgreSQL in total", zh: "总共最多 8 个并发源加载到 PostgreSQL" }, correct: false, why: { en: "8 per JVM → 24.", zh: "每个 JVM 8 个 → 24 个。" } },
        { id: "d", text: { en: "LocalSingleFlight alone ensures one rebuild per key in the whole cluster", zh: "仅靠 LocalSingleFlight 就能保证全集群每个 Key 只重建一次" }, correct: false, why: { en: "One per JVM; the distributed lock handles the cluster.", zh: "每个 JVM 一次；全集群由分布式锁处理。" } },
      ],
      hints: [{ en: "Which tools live in Redis/PostgreSQL and which in the JVM?", zh: "哪些工具位于 Redis/PostgreSQL，哪些位于 JVM 内？" }],
      explanation: { en: "Shared stores carry cluster-wide guarantees; per-JVM limits multiply.", zh: "共享存储承载全集群保证；每个 JVM 的限制会相乘。" },
      refs: ["m02.origin-bulkhead", "m02.single-flight"],
    },
    {
      id: "q.m02.bulkhead-multiply", category: "performance", difficulty: "intermediate", format: "complete", lessonId: "m02-single-vs-multi-instance",
      prompt: { en: "With `max-concurrent: 8` per JVM and 3 instances, the database can see up to ____ concurrent origin loads from the read cache.", zh: "每个 JVM `max-concurrent: 8`、共 3 个实例时，数据库最多可能看到来自读缓存的 ____ 个并发源加载。" },
      accepted: ["24"],
      hints: [{ en: "Semaphores are per process.", zh: "Semaphore 是按进程的。" }],
      explanation: { en: "8 × 3 = 24 — capacity planning must use totals (and Hikari pools multiply too).", zh: "8 × 3 = 24——容量规划必须使用总量（Hikari 连接池也会相乘）。" },
      refs: ["m02.origin-bulkhead"],
    },
    {
      id: "q.m02.multi-instance-interview", category: "system-design", difficulty: "l4", format: "open", lessonId: "m02-single-vs-multi-instance",
      prompt: { en: "Interview: \"Your service uses ConcurrentHashMap and CompletableFuture to prevent duplicate work. What happens when you scale to several instances?\"", zh: "面试：“你的服务用 ConcurrentHashMap 和 CompletableFuture 防止重复工作。扩展到多个实例时会怎样？”" },
      hints: [{ en: "Separate per-JVM optimisation from cluster-wide correctness.", zh: "把单 JVM 优化与全集群正确性分开。" }],
      explanation: { en: "Local single-flight is an optimisation per JVM; cluster-wide guarantees come from Redis and PostgreSQL.", zh: "本地 single-flight 是每个 JVM 的优化；全集群保证来自 Redis 和 PostgreSQL。" },
      rubric: [
        { en: "In-JVM coordination only: each instance has its own map, so N instances → up to N leaders", zh: "只是 JVM 内协调：每个实例有自己的 Map，所以 N 个实例 → 最多 N 个 leader" },
        { en: "Cluster-wide: Redis SET NX PX lock with token + compare-and-delete; fencing for stale writes", zh: "全集群：Redis SET NX PX 锁 + 令牌 + 比较后删除；用栅栏防止过期写入" },
        { en: "Correctness invariants never rely on JVM state (seats in Redis Lua + PostgreSQL)", zh: "正确性不变量从不依赖 JVM 状态（座位在 Redis Lua + PostgreSQL 中）" },
        { en: "Scheduled jobs run everywhere and are safe by design (consumer group, SKIP LOCKED)", zh: "调度任务在每个实例运行，且设计上安全（消费者组、SKIP LOCKED）" },
        { en: "Per-JVM limits multiply; evidence from two local replicas only", zh: "每个 JVM 的限制会相乘；证据只来自两个本地副本" },
      ],
      modelAnswer: {
        en: "\"The local single-flight only coalesces requests inside one JVM, so with three instances you could get three database loads for the same key. That's fine as an optimisation, and for the cluster we added a Redis lock — SET NX PX with a random token and a Lua compare-and-delete — plus version fencing so a slow rebuild can't overwrite newer data. More importantly, no correctness rule lives in JVM memory: seats are decided by a Redis Lua script and a PostgreSQL conditional update. Scheduled jobs run on every instance, which is safe because consumers share a group and the relay uses SKIP LOCKED. One thing to watch is that per-JVM limits like our 8-permit bulkhead multiply with instances. We verified the cross-instance behaviour with two local replicas, not multiple hosts.\"",
        zh: "本地 single-flight 只在一个 JVM 内合并请求；全集群用 Redis 锁（SET NX PX + 随机令牌 + Lua 比较后删除）和版本栅栏；正确性规则不放在 JVM 内存中；调度任务在每个实例运行但设计上安全；每个 JVM 的限制会相乘；证据来自两个本地副本。",
      },
      refs: ["m02.single-flight", "m02.consumer-name"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m02.default-scheduler", topic: "java-concurrency", front: { en: "Spring Boot's default @Scheduled pool size?", zh: "Spring Boot 默认的 @Scheduled 线程池大小？" }, back: { en: "1 thread (`spring.task.scheduling.pool.size`). activity-service sets 4; notification-service 2.", zh: "1 个线程（`spring.task.scheduling.pool.size`）。activity-service 设为 4；notification-service 设为 2。" }, ref: "m02.scheduling-yaml" },
    { id: "fc.m02.batch-budget", topic: "java-concurrency", front: { en: "What is BATCH_BUDGET and why?", zh: "BATCH_BUDGET 是什么？为什么需要？" }, back: { en: "1 s cap per relay batch; break after the deadline, mark only processed rows — bounds thread time and row locks.", zh: "每个 relay 批次 1 秒上限；过了截止时间就 break，只标记已处理行——限制线程时间和行锁。" }, ref: "m02.relay-budget" },
    { id: "fc.m02.happens-before", topic: "java-concurrency", front: { en: "Name four happens-before edges.", zh: "说出四种 happens-before 关系。" }, back: { en: "Monitor unlock→lock, volatile write→read, Thread start/join, future complete→get (also latch countDown→await, CHM put→get).", zh: "监视器释放→加锁、volatile 写→读、线程 start/join、Future complete→get（还有 Latch countDown→await、CHM put→get）。" } },
    { id: "fc.m02.cas", topic: "java-concurrency", front: { en: "Real CAS use in the project?", zh: "项目中真实的 CAS 用法？" }, back: { en: "`lastWarnNanos.compareAndSet(last, now)` in CacheInvalidationRelay: at most one WARN per 30 s.", zh: "CacheInvalidationRelay 中的 `lastWarnNanos.compareAndSet(last, now)`：每 30 秒最多一条 WARN。" }, ref: "m02.relay-poll" },
    { id: "fc.m02.singleflight", topic: "java-concurrency", front: { en: "LocalSingleFlight in one sentence?", zh: "一句话说明 LocalSingleFlight？" }, back: { en: "putIfAbsent a CompletableFuture per key: leader loads and completes, followers get(timeout), remove(key, mine) in finally.", zh: "每个 Key putIfAbsent 一个 CompletableFuture：leader 加载并 complete，follower get(timeout)，在 finally 中 remove(key, mine)。" }, ref: "m02.single-flight" },
    { id: "fc.m02.bulkhead", topic: "java-concurrency", front: { en: "Origin bulkhead size and refusal?", zh: "源舱壁大小和拒绝方式？" }, back: { en: "Semaphore(8) per JVM, tryAcquire with timeout; refused → 503 EVENT_READ_UNAVAILABLE + Retry-After.", zh: "每个 JVM Semaphore(8)，带超时的 tryAcquire；拒绝 → 503 EVENT_READ_UNAVAILABLE + Retry-After。" }, ref: "m02.origin-bulkhead" },
    { id: "fc.m02.latch-gate", topic: "testing", front: { en: "How do the tests start 200 calls at once?", zh: "测试如何同时启动 200 个调用？" }, back: { en: "Submit all tasks to a pool; each awaits one CountDownLatch; countDown() releases them together.", zh: "把所有任务提交到线程池；每个都等待同一个 CountDownLatch；countDown() 同时放行。" }, ref: "m02.concurrency-gate" },
    { id: "fc.m02.multi-instance", topic: "system-design", front: { en: "Which project tools work across instances?", zh: "项目中哪些工具能跨实例工作？" }, back: { en: "Redis Lua, SET NX PX + compare-and-delete, version fences, consumer group, PostgreSQL conditional UPDATE / unique index / SKIP LOCKED.", zh: "Redis Lua、SET NX PX + 比较后删除、版本栅栏、消费者组、PostgreSQL 条件 UPDATE / 唯一索引 / SKIP LOCKED。" } },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m02-race-condition", en: "Race condition", zh: "竞态条件（Race condition）", definition: { en: "A bug where the result depends on the timing of concurrent operations on shared state.", zh: "结果取决于对共享状态的并发操作时序的 bug。" }, projectExample: { en: "Check-then-act on a seat counter; avoided by Lua and conditional UPDATE.", zh: "对座位计数器的检查再执行；由 Lua 和条件 UPDATE 避免。" }, lessonIds: ["m02-threads-races"] },
    { id: "g.m02-thread-pool", en: "Thread pool", zh: "线程池（Thread pool）", definition: { en: "A fixed or bounded set of reusable threads that execute submitted tasks; extra tasks wait in a queue.", zh: "一组固定或有界的可复用线程，执行提交的任务；多出的任务在队列中等待。" }, projectExample: { en: "Spring's scheduler pool (size 4 in activity-service); fixed pools in concurrency tests.", zh: "Spring 的调度线程池（activity-service 中为 4）；并发测试中的固定线程池。" }, lessonIds: ["m02-threads-races", "m02-scheduler-contention"] },
    { id: "g.m02-happens-before", en: "Happens-before", zh: "Happens-before 关系", definition: { en: "The Java Memory Model's ordering rule: if A happens-before B, B sees A's effects.", zh: "Java 内存模型的顺序规则：如果 A happens-before B，B 能看到 A 的效果。" }, projectExample: { en: "`CompletableFuture.complete` → follower `get` in LocalSingleFlight.", zh: "LocalSingleFlight 中 `CompletableFuture.complete` → follower 的 `get`。" }, lessonIds: ["m02-jmm-visibility"] },
    { id: "g.m02-volatile", en: "volatile", zh: "volatile", definition: { en: "A field modifier guaranteeing visibility and ordering of reads/writes to that field; not atomicity of compound actions.", zh: "字段修饰符，保证对该字段读写的可见性和有序性；不保证复合操作的原子性。" }, projectExample: { en: "Lab switches in CacheLabControls.", zh: "CacheLabControls 中的实验开关。" }, lessonIds: ["m02-jmm-visibility"] },
    { id: "g.m02-cas", en: "Compare-and-set (CAS)", zh: "比较并设置（CAS）", definition: { en: "An atomic CPU operation: set a new value only if the current value equals the expected one.", zh: "CPU 原子操作：只有当前值等于预期值时才设置新值。" }, projectExample: { en: "The relay's once-per-30-s warning limiter.", zh: "relay 每 30 秒一次的警告限流器。" }, lessonIds: ["m02-locks-atomics"] },
    { id: "g.m02-completable-future", en: "CompletableFuture", zh: "CompletableFuture", definition: { en: "A future that can be completed explicitly by any thread; others block on get or attach callbacks.", zh: "可以被任何线程显式完成的 Future；其他线程可以阻塞在 get 上或附加回调。" }, projectExample: { en: "The shared result of a cache rebuild in LocalSingleFlight.", zh: "LocalSingleFlight 中缓存重建的共享结果。" }, lessonIds: ["m02-executors-futures"] },
    { id: "g.m02-bulkhead", en: "Bulkhead", zh: "舱壁（Bulkhead）", definition: { en: "A cap on concurrent use of a resource so that one workload cannot exhaust it for others.", zh: "对资源并发使用量的上限，防止一种负载耗尽资源而影响其他负载。" }, projectExample: { en: "`Semaphore(8)` in EventOriginLoader, below the Hikari pool of 10.", zh: "EventOriginLoader 中的 `Semaphore(8)`，低于 Hikari 连接池的 10。" }, lessonIds: ["m02-coordination-primitives"] },
    { id: "g.m02-countdownlatch", en: "CountDownLatch", zh: "CountDownLatch", definition: { en: "A one-shot gate: threads await until the count reaches zero.", zh: "一次性闸门：线程等待直到计数归零。" }, projectExample: { en: "The start gate in `GroupEventRegistrationConcurrencyTests.concurrently`.", zh: "`GroupEventRegistrationConcurrencyTests.concurrently` 中的起跑门。" }, lessonIds: ["m02-coordination-primitives"] },
    { id: "g.m02-task-scheduler", en: "TaskScheduler (@Scheduled)", zh: "TaskScheduler（@Scheduled）", definition: { en: "Spring's executor for scheduled methods; Spring Boot auto-configures a ThreadPoolTaskScheduler with pool size 1 by default.", zh: "Spring 用于调度方法的执行器；Spring Boot 默认自动配置线程池大小为 1 的 ThreadPoolTaskScheduler。" }, projectExample: { en: "Runs the registration poller, cache relay, reconciler and outbox maintenance.", zh: "运行报名 poller、缓存 relay、reconciler 和 outbox 维护任务。" }, lessonIds: ["m02-scheduler-contention"] },
    { id: "g.m02-time-budget", en: "Time budget", zh: "时间预算（Time budget）", definition: { en: "A cap on how long one unit of work may run before yielding the rest to a later run.", zh: "对一个工作单元运行时长的上限，超过后把剩余部分留给之后的执行。" }, projectExample: { en: "`CacheInvalidationRelay.BATCH_BUDGET = 1 s`.", zh: "`CacheInvalidationRelay.BATCH_BUDGET = 1 s`。" }, lessonIds: ["m02-scheduler-contention"] },
    { id: "g.m02-heap", en: "Heap", zh: "堆（Heap）", definition: { en: "JVM memory for all objects, shared by threads and managed by the garbage collector.", zh: "存放所有对象的 JVM 内存，被线程共享并由垃圾回收器管理。" }, projectExample: { en: "Caffeine L1 entries; capped with -Xmx512m in the Local Demo.", zh: "Caffeine L1 条目；Local Demo 中用 -Xmx512m 限制。" }, lessonIds: ["m02-jvm-memory-gc"] },
    { id: "g.m02-gc", en: "Garbage collection", zh: "垃圾回收（Garbage collection）", definition: { en: "Automatic reclamation of unreachable objects; pauses can add tail latency.", zh: "自动回收不可达对象；停顿会增加尾延迟。" }, projectExample: { en: "SerialGC in the Local Demo.", zh: "Local Demo 中的 SerialGC。" }, lessonIds: ["m02-jvm-memory-gc"] },
    { id: "g.m02-consumer-group-instance", en: "Consumer per instance", zh: "每实例一个消费者", definition: { en: "Each process joins the same consumer group under its own name, so the broker or stream divides work among instances.", zh: "每个进程以自己的名字加入同一个消费者组，由 broker 或 Stream 在实例间分配工作。" }, projectExample: { en: "`\"activity-\" + UUID.randomUUID()` in GroupEventRegistrationConsumer.", zh: "GroupEventRegistrationConsumer 中的 `\"activity-\" + UUID.randomUUID()`。" }, lessonIds: ["m02-single-vs-multi-instance"] },
  ],
}

export default bundle
