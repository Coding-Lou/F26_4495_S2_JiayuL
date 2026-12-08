import type { ContentBundle } from "../schema"

/**
 * EXEMPLAR lesson — the quality bar for every core lesson.
 * Lesson m05-lua-admission: the atomic Redis admission script.
 */
const bundle: ContentBundle = {
  lessons: [
    {
      id: "m05-lua-admission",
      moduleId: "m05",
      order: 30,
      title: { en: "Atomic admission with a Redis Lua script", zh: "用 Redis Lua 脚本实现原子准入" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m05-redis-data-types", "m04-read-then-update"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A Group Event has **10 seats left**. Registration opens and **200 people press Join within the same second**. The product must guarantee three things:\n\n1. **No overselling** — never more than 10 admissions.\n2. **No duplicates** — one person pressing Join five times still holds one seat.\n3. **Fast answers** — the user should hear \"you're in the queue\" in milliseconds, without 200 transactions fighting over one PostgreSQL row.\n\nWhere do we decide who gets a seat, and how do we make that decision impossible to interleave?",
        zh: "一个 Group Event 只剩 **10 个座位**。报名一开放，**200 人在同一秒内点击 Join**。产品必须保证三件事：\n\n1. **不超卖（No overselling）**——准入人数绝不超过 10。\n2. **不重复（No duplicates）**——同一个人点五次 Join，也只占一个座位。\n3. **响应快**——用户应在几毫秒内得到“已进入队列”的答复，而不是让 200 个事务去抢 PostgreSQL 里的同一行。\n\n我们在哪里决定谁拿到座位？又如何保证这个决定不会被并发交错打断？",
      },
      prerequisiteKnowledge: {
        en: "You need: Redis String counters (`GET`, `DECR`), Sets (`SISMEMBER`, `SADD`), Hashes (`HMGET`) and Streams (`XADD`) — see *Redis data types*. You also need the idea of a **check-then-act race** from *Read-then-update is unsafe*: if checking and acting are two separate steps, another request can run between them.\n\nOne Redis fact matters most: **Redis executes commands one at a time on its main thread**, and a Lua script runs as **one uninterrupted unit** — no other client command runs while the script is executing.",
        zh: "你需要先掌握：Redis 的 String 计数器（`GET`、`DECR`）、Set（`SISMEMBER`、`SADD`）、Hash（`HMGET`）和 Stream（`XADD`）——见《Redis 数据类型》。还需要理解《先读后写不安全》中的**检查再执行竞态（check-then-act race）**：如果“检查”和“执行”是两步，别的请求就可能插在中间。\n\n最关键的一条 Redis 事实：**Redis 在主线程上一次执行一条命令**，而 Lua 脚本作为**一个不可打断的整体**执行——脚本运行期间不会有其他客户端命令插进来。",
      },
      naive: {
        explanation: {
          en: "A first attempt usually sends separate commands from Java: read the counter, check membership, then decrement and add. Each command is atomic by itself, so it *feels* safe. It is not: the **decision** spans several round trips.",
          zh: "第一反应通常是在 Java 里分别发送多条命令：读计数器、查是否已报名、再扣减和加入集合。每条命令单独看都是原子的，所以“感觉”安全。其实不然：**决策**跨越了多次网络往返（round trip）。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive admission: four round trips, one race", zh: "朴素准入：四次往返，一个竞态" },
          code: `// NOT project code — the version an inexperienced developer might write
Long seats = Long.valueOf(redis.opsForValue().get(seatKey));          // 1. GET
boolean already = redis.opsForSet().isMember(admittedKey, subject);   // 2. SISMEMBER
if (!already && seats > 0) {                                           // decision made on stale data
    redis.opsForValue().decrement(seatKey);                            // 3. DECR
    redis.opsForSet().add(admittedKey, subject);                       // 4. SADD
    return ADMITTED;
}
return seats <= 0 ? FULL : DUPLICATE;`,
        },
      },
      failure: {
        explanation: {
          en: "With 1 seat left, requests A and B both run step 1 and read `seats = 1`. Both pass the `if`. Both `DECR`: the counter becomes **-1** and two people are admitted for one seat. The same gap breaks duplicate protection: two clicks from one user can both see `already = false` before either `SADD` lands. Every single command succeeded — the bug is the **gap between commands**.",
          zh: "只剩 1 个座位时，请求 A 和 B 都执行第 1 步，读到 `seats = 1`，都通过 `if`，都执行 `DECR`：计数器变成 **-1**，一个座位准入了两个人。同样的间隙也会破坏去重：同一用户的两次点击可能都在任何 `SADD` 之前看到 `already = false`。每条命令都成功了——问题出在**命令之间的间隙**。",
        },
        mermaid: `sequenceDiagram
  participant A as Request A
  participant R as Redis
  participant B as Request B
  A->>R: GET seats (=1)
  B->>R: GET seats (=1)
  A->>R: DECR seats (0)
  B->>R: DECR seats (-1)
  Note over R: two admissions, one seat`,
      },
      solution: {
        en: "Move the **whole decision** into Redis as one Lua script (`admit-group-event.lua`). The script checks duplicate membership, reads the event meta (status and registration window), reads the counter and — only if everything passes — runs `DECR`, `SADD` and `XADD` together. Because Redis runs the script as one unit, **no other admission can observe or change the keys halfway through**. The race window disappears without any lock.\n\nThe script also encodes *why* a request was rejected as an integer (0 = ADMITTED … 7 = CANCELLED), and **rejections change no state at all**. Java (`GroupEventSeatStore#admit`) maps the integer to the `AdmissionResult` enum.\n\nAdmission is not the final registration: `XADD` puts the admission on the `groupevent:registrations` stream, and an asynchronous consumer later writes the authoritative PostgreSQL row (Module 06). That is why a successful join returns **202 QUEUED**, not \"registered\".",
        zh: "把**整个决策**挪进 Redis，写成一个 Lua 脚本（`admit-group-event.lua`）。脚本依次检查是否重复、读取活动元数据（状态与报名窗口）、读取计数器——全部通过后才一起执行 `DECR`、`SADD`、`XADD`。由于 Redis 把脚本作为一个整体执行，**其他准入请求不可能在中途看到或修改这些 Key**。竞态窗口消失，而且不需要任何锁。\n\n脚本还用整数表达拒绝原因（0 = ADMITTED … 7 = CANCELLED），并且**拒绝时不修改任何状态**。Java 端（`GroupEventSeatStore#admit`）把整数映射为 `AdmissionResult` 枚举。\n\n准入不等于最终报名：`XADD` 把准入写入 `groupevent:registrations` Stream，随后由异步消费者写入权威的 PostgreSQL 记录（模块 06）。所以成功的 Join 返回 **202 QUEUED**，而不是“已报名”。",
      },
      solutionMermaid: `flowchart LR
  J[Join request] --> S[GroupEventSeatStore.admit]
  S -->|EVALSHA 4 keys, 3 args| L{admit-group-event.lua}
  L -->|SISMEMBER = 1| D[2 DUPLICATE]
  L -->|meta missing| M[4 META_MISSING]
  L -->|CANCELLED / not OPEN / window| X[7 / 6 / 5]
  L -->|counter missing| N[3 NOT_READY]
  L -->|seats <= 0| F[1 FULL]
  L -->|else DECR + SADD + XADD| A[0 ADMITTED]
  A --> Q[(groupevent:registrations stream)]`,
      sourceRefs: [
        {
          ref: "core.admit-lua",
          note: {
            en: "Read the order of the checks. **Duplicate first** (line 17), so a user who is already admitted always gets the idempotent answer, even after the event closes. Then meta and the registration window (opens inclusive, closes exclusive — the same rule as `tryReserveSeat` in PostgreSQL). Then the counter. The three writes (lines 61–63) only run when every check passed, so a rejection leaves Redis untouched.",
            zh: "注意检查顺序。**先查重复**（第 17 行），保证已准入的用户永远拿到幂等答复，哪怕活动已关闭。然后检查元数据和报名窗口（开放时间包含、截止时间不包含——与 PostgreSQL 中 `tryReserveSeat` 的规则一致）。最后才看计数器。三个写操作（第 61–63 行）只有在全部检查通过后才执行，所以拒绝不会改动 Redis。",
          },
          highlight: [17, 18, 48, 49, 50, 57, 58, 61, 62, 63],
          io: {
            input: { en: "KEYS: seats counter, admitted set, registration stream, meta hash. ARGV: participant subject, eventId, now (epoch ms from the application clock).", zh: "KEYS：座位计数器、已准入集合、报名 Stream、元数据 Hash。ARGV：参与者 subject、eventId、当前时间（应用时钟的毫秒时间戳）。" },
            output: { en: "An integer 0–7, or an error reply when the counter or time is not a number.", zh: "整数 0–7；当计数器或时间不是数字时返回错误回复（error reply）。" },
            sideEffects: { en: "Only on 0: DECR seats, SADD subject, XADD one stream entry {eventId, participantSubject}.", zh: "仅在返回 0 时：DECR 座位、SADD subject、XADD 一条 Stream 消息 {eventId, participantSubject}。" },
            transaction: { en: "No database transaction. Atomicity comes from Redis running the script as one unit.", zh: "没有数据库事务。原子性来自 Redis 把脚本作为一个整体执行。" },
            failure: { en: "If Redis is unreachable the Java call throws; nothing was admitted. If a command inside the script failed after an earlier write, earlier writes would stay — Lua scripts do not roll back. This script avoids that by validating everything before the first write.", zh: "Redis 不可达时 Java 调用抛异常，没有任何准入。若脚本中某条写命令在前一条写之后失败，前面的写入会保留——Lua 脚本不会回滚。本脚本通过“先全部校验、再写”来避免这种情况。" },
          },
        },
        {
          ref: "core.seatstore-admit",
          note: {
            en: "Java side. `redis.execute(ADMIT_SCRIPT, keys, args…)` sends the script (Spring uses `EVALSHA`, falling back to `EVAL` when the script is not cached). The `switch` turns the integer contract into `AdmissionResult`; an unknown value fails loudly instead of being guessed.",
            zh: "Java 端。`redis.execute(ADMIT_SCRIPT, keys, args…)` 发送脚本（Spring 使用 `EVALSHA`，脚本未缓存时回退到 `EVAL`）。`switch` 把整数约定转换为 `AdmissionResult`；未知值直接抛异常，而不是猜测。",
          },
          io: {
            input: { en: "eventId, participantSubject (the JWT `sub`), now.", zh: "eventId、participantSubject（JWT 的 `sub`）、now。" },
            output: { en: "AdmissionResult enum.", zh: "AdmissionResult 枚举。" },
            failure: { en: "`IllegalStateException` for a null or unknown result; Redis connection exceptions propagate to EventRegistrationService, which maps them to a 503.", zh: "结果为 null 或未知时抛 `IllegalStateException`；Redis 连接异常向上传给 EventRegistrationService，被映射为 503。" },
          },
        },
        {
          ref: "core.seatstore-keys",
          note: {
            en: "Key design: every per-event key embeds the event id (`groupevent:{id}:seats`, `:admitted`, `:meta`), while the stream is shared. All four keys are passed through `KEYS[]`, never built inside the script — that is the Redis scripting rule. It is necessary but **not sufficient** for Redis Cluster: a script may only touch keys in one hash slot, and these keys have no hash tag and include a shared stream, so this design is **standalone-Redis only** (also listed as a limitation in `docs/features/015-registration-reliability.md`). Supporting Cluster would need hash-tagged keys such as `groupevent:{<id>}:seats` and a per-event or per-slot stream.",
            zh: "Key 设计：每个活动级别的 Key 都包含活动 id（`groupevent:{id}:seats`、`:admitted`、`:meta`），Stream 则是共享的。四个 Key 都通过 `KEYS[]` 传入，而不是在脚本里拼接——这是 Redis 脚本的规范。但它对 Redis Cluster 来说是**必要不充分**的：一个脚本只能访问同一个哈希槽（hash slot）中的 Key，而这些 Key 没有 hash tag，还包含一个共享 Stream，所以该设计**只适用于单机 Redis（standalone）**（`docs/features/015-registration-reliability.md` 也把它列为局限）。要支持 Cluster，需要 `groupevent:{<id>}:seats` 这样带 hash tag 的 Key，以及按活动或按槽划分的 Stream。",
          },
        },
        {
          ref: "core.admission-result",
          note: { en: "The enum mirrors the script's return codes one-to-one.", zh: "该枚举与脚本返回码一一对应。" },
        },
      ],
      testWalkthroughIds: ["wt.seatstore-200-users", "GroupEventSeatStoreTests#sameUserTwentyTimesOnlyGetsOneSeat", "GroupEventSeatStoreTests#fullDuplicateAndNotReadyAddNothingToTheStream"],
      tradeoffs: [
        {
          option: { en: "Conditional UPDATE in PostgreSQL only", zh: "只用 PostgreSQL 条件更新" },
          pros: { en: "One source of truth, transactional, simple to reason about.", zh: "单一数据源、有事务、易于推理。" },
          cons: { en: "Every join takes a row lock on the same hot row and holds a connection; under a burst the pool and the row become the bottleneck.", zh: "每次报名都要锁同一热点行并占用连接；突发流量下连接池和热点行会成为瓶颈。" },
        },
        {
          option: { en: "Redis Lua admission + async fulfillment (chosen)", zh: "Redis Lua 准入 + 异步履约（本项目方案）" },
          pros: { en: "Microsecond decisions in memory, no lock, duplicates and capacity enforced together; PostgreSQL sees only admitted users.", zh: "内存中微秒级决策、无锁，同时保证去重和容量；PostgreSQL 只处理已准入的用户。" },
          cons: { en: "Two stores can disagree; you now need a stream, a consumer, idempotent fulfillment, compensation and recovery (Modules 06–07). The answer is \"queued\", not \"confirmed\".", zh: "两个存储可能不一致；需要 Stream、消费者、幂等履约、补偿与恢复（模块 06–07）。答复是“排队中”，而不是“已确认”。" },
        },
        {
          option: { en: "Distributed lock around the Java check-then-act", zh: "用分布式锁包住 Java 的检查再执行" },
          pros: { en: "Works with any sequence of commands.", zh: "适用于任意命令序列。" },
          cons: { en: "Extra round trips, lease expiry problems, and it serializes the whole event — a Lua script gives the same atomicity for free.", zh: "额外往返、租约过期问题，还会把整个活动串行化——Lua 脚本免费提供同样的原子性。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Redis down before the script runs", zh: "脚本执行前 Redis 宕机" }, whatHappens: { en: "`EventRegistrationService#admit` catches `RedisConnectionFailureException` / `QueryTimeoutException` and throws `RedisAdmissionUnavailableException`, which the API maps to a 503. Its own comment says why the outcome is *unknown*: a timeout or lost connection does not prove the script did not run.", zh: "`EventRegistrationService#admit` 捕获 `RedisConnectionFailureException` / `QueryTimeoutException` 并抛出 `RedisAdmissionUnavailableException`，API 将其映射为 503。代码注释说明了为什么结果是*未知*：超时或断连并不能证明脚本没有执行。" }, recovery: { en: "The client never treats the 503 as success or failure; it reads the registration status endpoint, and a retry is safe because of the DUPLICATE branch.", zh: "客户端不把 503 当作成功或失败，而是读取报名状态接口；由于有 DUPLICATE 分支，重试是安全的。" } },
        { stage: { en: "Script succeeded, response lost (client timeout)", zh: "脚本成功，但响应丢失（客户端超时）" }, whatHappens: { en: "The user *is* admitted but did not hear it. Retrying is safe: the next call returns DUPLICATE (code 2), which the service turns into the current state instead of a second seat.", zh: "用户其实已准入，只是没收到答复。重试是安全的：下一次调用返回 DUPLICATE（代码 2），服务据此返回当前状态，而不是再占一个座位。" }, recovery: { en: "Idempotent retry plus status polling — never treat a timeout as failure.", zh: "幂等重试 + 状态轮询——绝不把超时当作失败。" } },
        { stage: { en: "Seat counter missing (Redis restarted without data)", zh: "座位计数器丢失（Redis 重启后无数据）" }, whatHappens: { en: "The script returns 3 NOT_READY and writes nothing — it never invents a counter. The service answers 404 if the event does not exist, otherwise throws `SeatCounterNotReadyException`. A missing *meta* hash (4 META_MISSING) is different: the service lazily loads the meta from PostgreSQL with `loadEventMetaIfAbsent` and retries the script once.", zh: "脚本返回 3 NOT_READY，不写任何东西——绝不凭空创建计数器。若活动不存在，服务返回 404，否则抛出 `SeatCounterNotReadyException`。缺少*元数据* Hash（4 META_MISSING）则不同：服务用 `loadEventMetaIfAbsent` 从 PostgreSQL 懒加载元数据，然后再执行一次脚本。" }, recovery: { en: "The counter must be restored from the authoritative database by an operator path; the meta is safe to derive automatically because it comes straight from PostgreSQL.", zh: "计数器必须通过运维路径从权威数据库恢复；元数据可以自动推导，因为它直接来自 PostgreSQL。" } },
        { stage: { en: "Admitted, then fulfillment rejects (event cancelled meanwhile)", zh: "已准入，但履约时被拒（期间活动被取消）" }, whatHappens: { en: "PostgreSQL's conditional update returns 0 rows; the consumer records a durable FAILED registration and compensates the Redis seat (Module 07).", zh: "PostgreSQL 条件更新返回 0 行；消费者写入持久的 FAILED 记录，并补偿 Redis 座位（模块 07）。" }, recovery: { en: "Compensation returns the seat exactly once.", zh: "补偿只归还一次座位。" } },
      ],
      recall: [
        { prompt: { en: "Without looking: why is a sequence of individually atomic Redis commands not enough for admission?", zh: "不看答案：为什么“每条都原子”的 Redis 命令序列不足以完成准入？" }, answer: { en: "Because the decision (check counter and membership) and the action (DECR, SADD) are separate round trips. Another client can run between them, so two requests can both see the last seat. Atomicity is needed for the whole check-then-act, not for each command.", zh: "因为决策（检查计数器与成员关系）和动作（DECR、SADD）是分开的往返，其他客户端可以插在中间，两个请求都可能看到最后一个座位。需要原子化的是整个“检查再执行”，而不是单条命令。" } },
        { prompt: { en: "Why does the script check DUPLICATE before checking the event status?", zh: "为什么脚本先检查 DUPLICATE，再检查活动状态？" }, answer: { en: "So an already-admitted user always gets the same idempotent answer, even if the event was cancelled or closed after they were admitted; the fulfillment stage then resolves that admission.", zh: "这样已准入的用户总能拿到相同的幂等答复，即使准入后活动被取消或关闭；后续由履约阶段处理这次准入。" } },
        { prompt: { en: "Does a Redis Lua script roll back if its third command fails?", zh: "如果第三条命令失败，Redis Lua 脚本会回滚吗？" }, answer: { en: "No. Writes already executed stay. Lua gives isolation (no interleaving), not rollback. That is why this script validates everything first and only then performs its writes.", zh: "不会。已经执行的写入会保留。Lua 提供的是隔离（不被交错），不是回滚。所以本脚本先完成所有校验，最后才写。" } },
      ],
      quizIds: ["q.m05.lua-atomic-why", "q.m05.lua-no-rollback", "q.m05.lua-order", "q.m05.lua-return-code", "q.m05.lua-keys-argv"],
      exerciseId: "ex.lua-admission",
      interviewIds: ["q.m05.lua-interview-redis-why", "q.m05.lua-interview-timeout"],
      spoken: {
        s30: "We admit registrations in Redis with one Lua script. It checks whether the user is already admitted, whether the event is open, and whether a seat is left, and only then decrements the counter, adds the user to a set and appends a stream entry. Redis runs the script as one unit, so two requests can never both take the last seat.",
        s60: "The core problem was a burst: hundreds of users joining an event with a few seats left. Doing the check and the update as separate commands creates a race, and doing it all in PostgreSQL makes every request lock the same row. So admission is a single Redis Lua script. It checks duplicates first, then the event status and registration window, then the seat counter. If everything passes it does DECR, SADD and XADD together. Because Redis executes a script atomically, there's no interleaving and no lock. Rejections write nothing. The API then returns 202 Queued, and a consumer writes the real registration to PostgreSQL asynchronously.",
        s120: "Let me walk through it. The invariant is no overselling and no duplicate active registration. A naive version reads the counter, checks membership, then decrements — each command is atomic, but the decision spans round trips, so two requests can both see the last seat. We moved the whole decision into a Lua script with four keys: the seat counter, the admitted set, the registration stream and an event meta hash. The order matters: duplicate first, so a retry always gets the same answer; then status and the registration window, which match the database rule — opens inclusive, closes exclusive; then the counter. Only then do we DECR, SADD and XADD. One subtle point is that Lua isn't transactional — there's no rollback — so the script validates everything before its first write. The trade-off is that Redis is now a second source of truth, so admission only means queued. A consumer group reads the stream and PostgreSQL does a conditional update as the final safeguard; if that fails we record a FAILED registration and compensate the seat. We tested it with Testcontainers Redis: two hundred concurrent users against ten seats gives exactly ten admitted and a counter of zero, and the same user twenty times gets one seat.",
      },
      summary: {
        keyPoints: [
          { en: "Atomicity must cover the whole check-then-act decision, not each command.", zh: "原子性必须覆盖整个“检查再执行”决策，而不是单条命令。" },
          { en: "A Redis Lua script runs as one unit: no interleaving, no lock needed.", zh: "Redis Lua 脚本作为整体执行：不会被交错，不需要锁。" },
          { en: "Lua has no rollback — validate first, write last.", zh: "Lua 没有回滚——先校验，最后写。" },
          { en: "Check order: duplicate → meta/status/window → counter → writes.", zh: "检查顺序：重复 → 元数据/状态/窗口 → 计数器 → 写入。" },
          { en: "Admission means QUEUED (202). PostgreSQL remains authoritative.", zh: "准入意味着 QUEUED（202）。PostgreSQL 仍是权威数据源。" },
        ],
        misconceptions: [
          { en: "\"Redis is single-threaded so my multi-command code is safe.\" — Each command is serialized, but other clients' commands interleave between yours.", zh: "“Redis 是单线程的，所以多命令代码是安全的。”——单条命令是串行的，但别的客户端命令会插在你的命令之间。" },
          { en: "\"A Lua script is a transaction with rollback.\" — It is isolated, not rolled back.", zh: "“Lua 脚本是带回滚的事务。”——它是隔离的，但不会回滚。" },
          { en: "\"ADMITTED means registered.\" — It means queued; fulfillment can still fail and compensate.", zh: "“ADMITTED 就是报名成功。”——它只表示已排队；履约仍可能失败并触发补偿。" },
        ],
      },
      glossary: ["g.atomicity", "g.lua-script", "g.idempotency", "g.check-then-act"],
      playgrounds: ["a-db-concurrency"],
      experiments: ["S02", "S05"],
    },
  ],

  walkthroughs: [
    {
      id: "wt.seatstore-200-users",
      testId: "GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats",
      kind: "concurrency",
      guarantee: { en: "Under real concurrency the admission script admits exactly `capacity` users and never drives the counter below zero.", zh: "在真实并发下，准入脚本准入的人数恰好等于容量，计数器绝不小于零。" },
      withoutImplementation: { en: "With separate GET/DECR commands, several of the 200 threads would read the last seat and the counter could go negative — more than 10 ADMITTED results.", zh: "若使用分开的 GET/DECR 命令，200 个线程中会有多个读到最后一个座位，计数器可能变成负数——ADMITTED 结果多于 10 个。" },
      whyNecessary: { en: "Single-threaded unit tests cannot expose interleavings. Only many concurrent callers against a real Redis exercise the race the script exists to prevent.", zh: "单线程单元测试无法暴露交错。只有大量并发调用真实 Redis，才能触发脚本要防止的竞态。" },
      realDeps: { en: "Real Redis (Testcontainers, via AbstractIntegrationTest), the real Lua script loaded from the classpath, the real Spring `StringRedisTemplate`.", zh: "真实 Redis（Testcontainers，通过 AbstractIntegrationTest）、从 classpath 加载的真实 Lua 脚本、真实的 Spring `StringRedisTemplate`。" },
      mockedDeps: { en: "Nothing on the admission path. PostgreSQL is not involved in this test.", zh: "准入路径上没有任何 Mock。本测试不涉及 PostgreSQL。" },
      dataSetup: { en: "A random event id; `openEvent(eventId, 10)` writes a counter of 10 and an OPEN meta hash with a window that contains now.", zh: "随机活动 id；`openEvent(eventId, 10)` 写入计数器 10，以及一个 OPEN 状态、时间窗口包含当前时间的元数据 Hash。" },
      concurrencyControl: { en: "`admitConcurrently(eventId, 200, …)` submits 200 admissions to a thread pool and releases them together with a `CountDownLatch` start gate, so the calls overlap as much as possible.", zh: "`admitConcurrently(eventId, 200, …)` 把 200 次准入提交到线程池，并用 `CountDownLatch` 起跑门同时放行，使调用尽可能重叠。" },
      operation: { en: "200 distinct users call `seatStore.admit` concurrently.", zh: "200 个不同用户并发调用 `seatStore.admit`。" },
      assertions: { en: "Exactly 10 ADMITTED, exactly 190 FULL, remaining seats = 0, admitted set size = 10.", zh: "恰好 10 个 ADMITTED、恰好 190 个 FULL，剩余座位 = 0，已准入集合大小 = 10。" },
      whyAssertionsProve: { en: "Counting both outcomes (10 + 190 = 200) proves no call was lost or mis-classified; counter = 0 and set size = 10 prove the three writes stayed consistent with each other.", zh: "同时统计两类结果（10 + 190 = 200）证明没有调用丢失或分类错误；计数器 = 0 且集合大小 = 10 证明三个写操作彼此一致。" },
      wouldFailIf: { en: "The script were split into separate commands, the counter check used `< 0` instead of `<= 0`, or SADD/DECR were not executed together.", zh: "脚本被拆成多条命令、计数器判断写成 `< 0` 而不是 `<= 0`，或 SADD/DECR 没有一起执行。" },
      doesNotProve: { en: "Anything about PostgreSQL, the stream consumer, compensation, or behaviour when Redis fails mid-burst. Thread timing on one laptop is also not a proof for every interleaving — the atomicity argument comes from Redis semantics; the test is evidence.", zh: "不能证明 PostgreSQL、Stream 消费者、补偿，或突发中 Redis 故障时的行为。单机上的线程时序也不能覆盖所有交错——原子性的论证来自 Redis 语义，测试只是证据。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats",
      interviewAngle: { en: "\"How do you know your admission is safe under concurrency?\" — Explain the semantic argument first (script atomicity), then this test as evidence, then its limits.", zh: "“你怎么知道准入在并发下是安全的？”——先讲语义论证（脚本原子性），再把这个测试作为证据，最后讲它的局限。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Create a random event id and load 10 seats plus OPEN meta into the real Redis container.", zh: "生成随机活动 id，在真实 Redis 容器中写入 10 个座位和 OPEN 元数据。" }, expectedState: { en: "seats = 10, admitted = {}, stream unchanged", zh: "seats = 10，admitted = {}，Stream 不变" } },
        { label: { en: "Act", zh: "执行（Act）" }, detail: { en: "Release 200 threads at once; each calls `admit` with its own subject.", zh: "同时放行 200 个线程，每个用自己的 subject 调用 `admit`。" }, expectedState: { en: "Redis executes 200 scripts one after another", zh: "Redis 依次执行 200 个脚本" } },
        { label: { en: "Assert outcomes", zh: "断言结果" }, detail: { en: "Count ADMITTED (10) and FULL (190).", zh: "统计 ADMITTED（10）与 FULL（190）。" } },
        { label: { en: "Assert state", zh: "断言状态" }, detail: { en: "Counter 0, set size 10.", zh: "计数器 0，集合大小 10。" }, expectedState: { en: "seats = 0, |admitted| = 10, 10 stream entries", zh: "seats = 0，|admitted| = 10，10 条 Stream 消息" } },
      ],
      predict: { question: { en: "200 users, 10 seats. How many FULL results do you expect, and what is the final counter value?", zh: "200 个用户、10 个座位。你预计有多少个 FULL 结果？计数器最终是多少？" }, answer: { en: "190 FULL and a counter of exactly 0 — never negative, because the script refuses when seats <= 0.", zh: "190 个 FULL，计数器恰好为 0——绝不为负，因为脚本在 seats <= 0 时直接拒绝。" } },
      productionRefs: ["core.admit-lua", "core.seatstore-admit"],
      prereqLessons: ["m05-lua-admission"],
    },
  ],

  questions: [
    {
      id: "q.m05.lua-atomic-why", category: "redis", difficulty: "intermediate", format: "single", lessonId: "m05-lua-admission",
      prompt: { en: "Each of GET, SISMEMBER, DECR and SADD is atomic in Redis. Why can a Java method that calls them one by one still oversell?", zh: "GET、SISMEMBER、DECR、SADD 在 Redis 中各自都是原子的。为什么逐条调用它们的 Java 方法仍可能超卖？" },
      options: [
        { id: "a", text: { en: "Redis executes commands on several threads", zh: "Redis 用多个线程执行命令" }, correct: false, why: { en: "Command execution is single-threaded; that is not the problem.", zh: "命令执行是单线程的，这不是问题所在。" } },
        { id: "b", text: { en: "Other clients' commands can run between the check and the write", zh: "其他客户端的命令可以插在检查和写入之间" }, correct: true, why: { en: "The decision spans round trips, so the check is stale by the time the write lands.", zh: "决策跨越多次往返，写入时检查结果已过期。" } },
        { id: "c", text: { en: "DECR is not atomic", zh: "DECR 不是原子的" }, correct: false, why: { en: "DECR is atomic; the counter can still go negative because nothing checked it at the same moment.", zh: "DECR 是原子的；计数器变负是因为没有在同一时刻检查。" } },
        { id: "d", text: { en: "Sets cannot store user ids", zh: "Set 不能存用户 id" }, correct: false, why: { en: "Sets store strings, including subjects.", zh: "Set 存储字符串，包括 subject。" } },
      ],
      hints: [{ en: "Think about what happens *between* two commands from the same client.", zh: "想一想同一客户端的两条命令*之间*会发生什么。" }],
      explanation: { en: "Atomic commands do not make a multi-command decision atomic. The fix is to execute the decision inside Redis as one script.", zh: "原子命令不能让多命令决策变得原子。解决办法是在 Redis 内用一个脚本执行整个决策。" },
      refs: ["core.admit-lua"],
    },
    {
      id: "q.m05.lua-no-rollback", category: "redis", difficulty: "l4", format: "truefalse", lessonId: "m05-lua-admission",
      prompt: { en: "True or false: if a Redis Lua script fails on its third write command, Redis rolls back the first two writes.", zh: "判断：如果 Redis Lua 脚本在第三个写命令失败，Redis 会回滚前两个写操作。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Redis has no rollback for scripts; executed writes remain.", zh: "Redis 脚本没有回滚，已执行的写入会保留。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Scripts are isolated (no interleaving) but not transactional in the rollback sense.", zh: "脚本是隔离的（不被交错），但不是“可回滚”意义上的事务。" } },
      ],
      hints: [{ en: "Atomic execution and rollback are different properties.", zh: "原子执行和回滚是两种不同的性质。" }],
      explanation: { en: "That is why `admit-group-event.lua` performs every validation before its first write: the only failure points are before any state changes.", zh: "所以 `admit-group-event.lua` 在第一次写之前完成全部校验：所有失败点都在状态改变之前。" },
      refs: ["core.admit-lua"],
    },
    {
      id: "q.m05.lua-order", category: "redis", difficulty: "intermediate", format: "order", lessonId: "m05-lua-admission",
      prompt: { en: "Put the admission script's checks and actions in the order the project executes them.", zh: "按项目实际执行顺序排列准入脚本的检查与动作。" },
      orderItems: [
        { en: "SISMEMBER admitted set → DUPLICATE", zh: "SISMEMBER 已准入集合 → DUPLICATE" },
        { en: "HMGET meta (status, opensAt, closesAt) → META_MISSING", zh: "HMGET 元数据（status、opensAt、closesAt）→ META_MISSING" },
        { en: "Status and registration window → CANCELLED / CLOSED / NOT_OPEN", zh: "状态与报名窗口 → CANCELLED / CLOSED / NOT_OPEN" },
        { en: "GET seats → NOT_READY or FULL", zh: "GET 座位 → NOT_READY 或 FULL" },
        { en: "DECR, SADD, XADD → ADMITTED", zh: "DECR、SADD、XADD → ADMITTED" },
      ],
      hints: [{ en: "Idempotency first, writes last.", zh: "幂等优先，写入最后。" }],
      explanation: { en: "Duplicate first keeps retries idempotent; writes last means rejections change nothing.", zh: "先查重复保证重试幂等；最后写入意味着拒绝不改变任何状态。" },
      refs: ["core.admit-lua"],
    },
    {
      id: "q.m05.lua-return-code", category: "redis", difficulty: "foundation", format: "predict", lessonId: "m05-lua-admission",
      prompt: { en: "The admitted set already contains `user-a`, and the event was cancelled afterwards. What does the script return for `user-a`?", zh: "已准入集合中已有 `user-a`，之后活动被取消。脚本对 `user-a` 返回什么？" },
      code: { lang: "lua", code: "if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then\n    return 2\nend\n-- … meta checks …\nif status == 'CANCELLED' then\n    return 7\nend", caption: { en: "Excerpt (simplified)", zh: "节选（简化）" } },
      options: [
        { id: "a", text: { en: "7 (CANCELLED)", zh: "7（CANCELLED）" }, correct: false, why: { en: "The duplicate check runs first and returns before the status check.", zh: "重复检查先执行，在状态检查之前就返回了。" } },
        { id: "b", text: { en: "2 (DUPLICATE)", zh: "2（DUPLICATE）" }, correct: true, why: { en: "Duplicate is checked first by design.", zh: "设计上先检查重复。" } },
        { id: "c", text: { en: "0 (ADMITTED)", zh: "0（ADMITTED）" }, correct: false, why: { en: "No new admission happens for an existing member.", zh: "已有成员不会产生新的准入。" } },
      ],
      hints: [{ en: "Read the first `if`.", zh: "看第一个 `if`。" }],
      explanation: { en: "An admitted user keeps the idempotent DUPLICATE answer; fulfillment later resolves the admission against the cancelled event.", zh: "已准入用户保持幂等的 DUPLICATE 答复；随后履约阶段会针对已取消的活动处理这次准入。" },
      refs: ["core.admit-lua"],
    },
    {
      id: "q.m05.lua-keys-argv", category: "redis", difficulty: "intermediate", format: "multi", lessonId: "m05-lua-admission",
      prompt: { en: "Which statements about `KEYS` and `ARGV` in this project's admission script are correct? (Select all.)", zh: "关于本项目准入脚本中的 `KEYS` 和 `ARGV`，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "All Redis keys the script touches are passed in KEYS", zh: "脚本访问的所有 Redis Key 都通过 KEYS 传入" }, correct: true, why: { en: "seats, admitted, stream and meta are KEYS[1..4].", zh: "seats、admitted、stream、meta 分别是 KEYS[1..4]。" } },
        { id: "b", text: { en: "The current time comes from the Redis server clock", zh: "当前时间来自 Redis 服务器时钟" }, correct: false, why: { en: "ARGV[3] is the application clock, the same clock fulfillment uses against PostgreSQL.", zh: "ARGV[3] 是应用时钟，与履约阶段访问 PostgreSQL 时用的是同一个时钟。" } },
        { id: "c", text: { en: "The participant subject is ARGV[1]", zh: "参与者 subject 是 ARGV[1]" }, correct: true, why: { en: "Then eventId (ARGV[2]) and now (ARGV[3]).", zh: "接着是 eventId（ARGV[2]）和 now（ARGV[3]）。" } },
        { id: "d", text: { en: "Keys are concatenated inside the Lua script from the event id", zh: "Key 在 Lua 脚本内用活动 id 拼接" }, correct: false, why: { en: "Java builds the keys; the script only receives them.", zh: "Key 由 Java 构建，脚本只是接收。" } },
      ],
      hints: [{ en: "Look at `List.of(seatKey(eventId), admittedKey(eventId), STREAM_KEY, metaKey(eventId))`.", zh: "看 `List.of(seatKey(eventId), admittedKey(eventId), STREAM_KEY, metaKey(eventId))`。" }],
      explanation: { en: "Declaring keys up front is a Redis scripting rule (needed for Cluster routing, though these keys would also need a shared hash tag to run on Cluster — today the design is standalone-only); the application clock keeps admission and the PostgreSQL window check consistent.", zh: "预先声明 Key 是 Redis 脚本规范（Cluster 路由需要它，但这些 Key 还必须共享 hash tag 才能在 Cluster 上运行——目前该设计只支持单机）；使用应用时钟让准入和 PostgreSQL 的窗口检查保持一致。" },
      refs: ["core.seatstore-admit"],
    },
    {
      id: "q.m05.lua-interview-redis-why", category: "project", difficulty: "l4", format: "open", lessonId: "m05-lua-admission",
      prompt: { en: "Interview: \"Why did you put admission in Redis instead of just using a PostgreSQL transaction?\"", zh: "面试：“为什么把准入放在 Redis，而不是直接用 PostgreSQL 事务？”" },
      hints: [{ en: "Name the hot-row problem, then the trade-off you accepted.", zh: "先说热点行问题，再说你接受的代价。" }],
      explanation: { en: "A strong answer names the burst and the hot row, explains Lua atomicity, and admits the cost: two stores and asynchronous fulfillment.", zh: "好的回答要点出突发流量和热点行，解释 Lua 原子性，并承认代价：两个存储和异步履约。" },
      rubric: [
        { en: "Burst of joins on one event → one hot PostgreSQL row, row-lock waits and pool exhaustion", zh: "同一活动的突发报名 → PostgreSQL 单一热点行、行锁等待与连接池耗尽" },
        { en: "Lua script makes check + reserve atomic in memory without locks", zh: "Lua 脚本在内存中无锁地原子化检查 + 预留" },
        { en: "PostgreSQL stays authoritative: conditional update during async fulfillment", zh: "PostgreSQL 仍是权威：异步履约时做条件更新" },
        { en: "Trade-off: two sources of truth, 202 QUEUED instead of immediate confirmation, compensation needed", zh: "代价：两个数据源、返回 202 QUEUED 而非立即确认、需要补偿" },
        { en: "Evidence: concurrency tests and recorded lab runs", zh: "证据：并发测试与录制的实验数据" },
      ],
      commonMistakes: [
        { en: "Claiming Redis is \"faster so it's better\" without naming the contention problem", zh: "只说 Redis“更快所以更好”，不说明争用问题" },
        { en: "Saying Redis is the source of truth", zh: "说 Redis 是权威数据源" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The problem was a burst on a single event. If every join does a conditional update in PostgreSQL, they all queue on the same row lock and hold connections while they wait. So we decide admission in Redis with one Lua script — it checks duplicates, status and seats and reserves in one atomic step, with no lock. PostgreSQL is still the source of truth: a consumer writes the registration with a conditional update, and if that fails we compensate the Redis seat. The cost is complexity — two stores, an asynchronous 202, and recovery logic — which we covered with concurrency and failure tests.\"\n\n**中文要点：** 先讲热点行和连接池，再讲 Lua 原子性，最后承认代价并给出证据。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 问题是单一活动上的突发流量。如果每次报名都在 PostgreSQL 做条件更新，它们会排队等同一行锁，并在等待时占用连接。所以我们用一个 Redis Lua 脚本决定准入——一步原子地完成去重、状态、座位检查和预留，无需加锁。PostgreSQL 仍是权威：消费者用条件更新写入报名，失败则补偿 Redis 座位。代价是复杂度——两个存储、异步 202、恢复逻辑——这些都用并发和故障测试覆盖了。",
      },
      followUps: [
        { en: "What if the Lua script succeeds but the HTTP response times out?", zh: "如果 Lua 脚本成功，但 HTTP 响应超时了怎么办？" },
        { en: "How do Redis and PostgreSQL get back in sync after a Redis restart?", zh: "Redis 重启后，Redis 和 PostgreSQL 如何重新同步？" },
      ],
      refs: ["core.admit-lua", "core.repo-try-reserve"],
    },
    {
      id: "q.m05.lua-interview-timeout", category: "project", difficulty: "l5", format: "open", lessonId: "m05-lua-admission",
      prompt: { en: "Interview follow-up: \"The script admitted the user, but the client timed out and retries. Walk me through what happens.\"", zh: "面试追问：“脚本已准入该用户，但客户端超时后重试。请讲讲会发生什么。”" },
      hints: [{ en: "Which branch does the retry hit first?", zh: "重试首先会进入哪个分支？" }],
      explanation: { en: "The retry hits the DUPLICATE branch; the service answers with the current registration state, never a second seat.", zh: "重试会进入 DUPLICATE 分支；服务返回当前报名状态，绝不会再占一个座位。" },
      rubric: [
        { en: "First call already reserved the seat and wrote a stream entry", zh: "第一次调用已经预留座位并写入 Stream" },
        { en: "Retry returns DUPLICATE — no second DECR/XADD", zh: "重试返回 DUPLICATE——不会再次 DECR/XADD" },
        { en: "Service converts DUPLICATE into the current state (QUEUED or CONFIRMED)", zh: "服务把 DUPLICATE 转换为当前状态（QUEUED 或 CONFIRMED）" },
        { en: "Client must treat timeouts as unknown and poll the status endpoint", zh: "客户端必须把超时视为未知，并轮询状态接口" },
      ],
      modelAnswer: {
        en: "\"The timeout doesn't mean failure — it means unknown. On retry, the script's very first check finds the user in the admitted set and returns DUPLICATE, so nothing is decremented or appended again. The service turns that into the user's current state, queued or confirmed. The frontend also never assumes success or failure from a timeout; it polls the registration status endpoint, which reads PostgreSQL and Redis.\"",
        zh: "超时不代表失败，而是“未知”。重试时，脚本第一步就在已准入集合中找到该用户并返回 DUPLICATE，所以不会再扣减或追加。服务把它转换成用户当前的状态（排队中或已确认）。前端也从不根据超时判断成败，而是轮询报名状态接口，该接口读取 PostgreSQL 和 Redis。",
      },
      refs: ["core.admit-lua"],
    },
  ],

  flashcards: [
    { id: "fc.m05.lua-rollback", topic: "redis", front: { en: "Why can a Redis Lua script fail without rolling back previous writes?", zh: "为什么 Redis Lua 脚本失败时不会回滚之前的写入？" }, back: { en: "Scripts are executed atomically (nothing interleaves) but Redis has no undo log for them; writes already executed stay. Validate before the first write.", zh: "脚本原子执行（不会被交错），但 Redis 没有为脚本提供撤销日志；已执行的写入会保留。应在第一次写之前完成校验。" }, example: { en: "admit-group-event.lua validates duplicate, meta, window and counter before DECR/SADD/XADD.", zh: "admit-group-event.lua 在 DECR/SADD/XADD 之前校验重复、元数据、窗口和计数器。" }, ref: "core.admit-lua", terms: ["atomicity", "rollback"] },
    { id: "fc.m05.admission-codes", topic: "redis", front: { en: "What do admission codes 0, 1, 2 and 3 mean?", zh: "准入返回码 0、1、2、3 分别代表什么？" }, back: { en: "0 ADMITTED, 1 FULL, 2 DUPLICATE, 3 NOT_READY (seat counter missing). 4–7: META_MISSING, NOT_OPEN, CLOSED, CANCELLED.", zh: "0 ADMITTED、1 FULL、2 DUPLICATE、3 NOT_READY（计数器缺失）。4–7：META_MISSING、NOT_OPEN、CLOSED、CANCELLED。" }, ref: "core.admission-result" },
  ],

  exercises: [
    {
      id: "ex.lua-admission",
      title: { en: "Write your own atomic admission script", zh: "自己写一个原子准入脚本" },
      lessonId: "m05-lua-admission",
      requirements: {
        en: "Write a Lua script for a *simplified* event: KEYS[1] = seat counter, KEYS[2] = admitted set. ARGV[1] = user id. Return 0 when admitted, 1 when full, 2 when duplicate, 3 when the counter is missing. Then write the Java call with `StringRedisTemplate` and `DefaultRedisScript<Long>`.",
        zh: "为一个*简化版*活动写 Lua 脚本：KEYS[1] = 座位计数器，KEYS[2] = 已准入集合，ARGV[1] = 用户 id。准入返回 0、已满返回 1、重复返回 2、计数器缺失返回 3。然后用 `StringRedisTemplate` 和 `DefaultRedisScript<Long>` 写出 Java 调用。",
      },
      constraints: [
        { en: "No write may happen on any rejection path.", zh: "任何拒绝路径都不能有写操作。" },
        { en: "Never create the counter inside the script.", zh: "不要在脚本里创建计数器。" },
        { en: "Do not copy the production script; write it from the rules above.", zh: "不要照抄生产脚本，根据上面的规则自己写。" },
      ],
      example: { en: "Counter = 1, set = {}. admit(u1) → 0, admit(u1) → 2, admit(u2) → 1. Counter = 0, set = {u1}.", zh: "计数器 = 1，集合 = {}。admit(u1) → 0，admit(u1) → 2，admit(u2) → 1。最终计数器 = 0，集合 = {u1}。" },
      expected: { en: "Under 200 concurrent calls with 10 seats: exactly 10 zeros, counter 0, set size 10.", zh: "10 个座位、200 次并发调用：恰好 10 个 0，计数器为 0，集合大小为 10。" },
      starter: { lang: "lua", code: "-- KEYS[1] seats, KEYS[2] admitted set, ARGV[1] user\n-- TODO 1: duplicate check\n-- TODO 2: counter missing / not a number\n-- TODO 3: full\n-- TODO 4: writes\nreturn -1" },
      hints: [
        { en: "`redis.call('GET', KEYS[1])` returns `false` (not nil) when the key does not exist.", zh: "Key 不存在时 `redis.call('GET', KEYS[1])` 返回 `false`（不是 nil）。" },
        { en: "Convert with `tonumber()` before comparing.", zh: "比较前先用 `tonumber()` 转换。" },
        { en: "Order: SISMEMBER → GET → compare → DECR + SADD.", zh: "顺序：SISMEMBER → GET → 比较 → DECR + SADD。" },
      ],
      solution: {
        lang: "lua",
        code: "if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then\n  return 2\nend\nlocal seats = redis.call('GET', KEYS[1])\nif seats == false then\n  return 3\nend\nlocal remaining = tonumber(seats)\nif remaining == nil then\n  return redis.error_reply('seat counter is not a number')\nend\nif remaining <= 0 then\n  return 1\nend\nredis.call('DECR', KEYS[1])\nredis.call('SADD', KEYS[2], ARGV[1])\nreturn 0",
        caption: { en: "Reference solution (simplified, not production code)", zh: "参考答案（简化版，非生产代码）" },
      },
      commonBugs: [
        { en: "Checking `seats == nil` — a missing key comes back as `false`.", zh: "判断 `seats == nil`——Key 缺失时返回的是 `false`。" },
        { en: "Using `< 0` instead of `<= 0`, admitting one extra user.", zh: "用 `< 0` 而不是 `<= 0`，多准入一人。" },
        { en: "Running SADD before the full check, leaving a member without a seat.", zh: "在满员检查之前执行 SADD，导致集合里有人却没有座位。" },
      ],
      run: {
        en: "Use the local sandbox: `cd learning-academy/exercises/redis-lua-admission && ./run.sh` (needs Docker; starts a throwaway Redis, loads your script and runs a concurrency check). Or with `redis-cli`: `redis-cli --eval admit.lua seats admitted , u1`.",
        zh: "使用本地沙箱：`cd learning-academy/exercises/redis-lua-admission && ./run.sh`（需要 Docker；启动临时 Redis，加载你的脚本并运行并发检查）。或者用 `redis-cli`：`redis-cli --eval admit.lua seats admitted , u1`。",
      },
      localPath: "exercises/redis-lua-admission",
      relatedTests: ["GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats", "GroupEventSeatStoreTests#sameUserTwentyTimesOnlyGetsOneSeat"],
    },
  ],

  glossary: [
    { id: "g.atomicity", en: "Atomicity", zh: "原子性", definition: { en: "An operation happens completely or not at all, and nobody observes it half-done. In Redis scripting the second half (no interleaving) holds; the first (all-or-nothing on error) does not.", zh: "操作要么完整发生、要么完全不发生，且没人能看到它进行到一半。在 Redis 脚本中，后半条（不被交错）成立；前半条（出错时全有或全无）不成立。" }, projectExample: { en: "admit-group-event.lua reserves a seat atomically.", zh: "admit-group-event.lua 原子地预留座位。" }, pronunciation: "at-uh-MISS-it-ee", lessonIds: ["m05-lua-admission"] },
    { id: "g.lua-script", en: "Lua script (Redis)", zh: "Lua 脚本（Redis）", definition: { en: "A small program executed inside Redis with EVAL/EVALSHA; it runs as one unit, taking keys in KEYS[] and arguments in ARGV[].", zh: "通过 EVAL/EVALSHA 在 Redis 内执行的小程序；作为一个整体运行，Key 通过 KEYS[] 传入，参数通过 ARGV[] 传入。" }, projectExample: { en: "Four scripts in activity-service/src/main/resources/redis plus four read-cache scripts.", zh: "activity-service/src/main/resources/redis 下有四个脚本，另有四个读缓存脚本。" }, pronunciation: "LOO-uh", lessonIds: ["m05-lua-admission"] },
    { id: "g.idempotency", en: "Idempotency", zh: "幂等性", definition: { en: "Doing an operation twice has the same effect as doing it once.", zh: "同一操作执行两次与执行一次的效果相同。" }, projectExample: { en: "A second join from the same user returns DUPLICATE; a redelivered stream entry returns ALREADY_ACTIVE.", zh: "同一用户第二次报名返回 DUPLICATE；重复投递的 Stream 消息返回 ALREADY_ACTIVE。" }, pronunciation: "eye-dem-POH-tent-see", lessonIds: ["m05-lua-admission"] },
    { id: "g.check-then-act", en: "Check-then-act race", zh: "检查再执行竞态", definition: { en: "A bug where a decision is based on a check that may be stale by the time the action runs, because another actor changed the state in between.", zh: "决策基于一次检查，但执行动作时检查结果可能已过期——因为其他参与者在中间改变了状态。" }, projectExample: { en: "Separate GET then DECR on the seat counter.", zh: "对座位计数器先 GET 再 DECR。" }, lessonIds: ["m05-lua-admission"] },
  ],
}

export default bundle
