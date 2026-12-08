import type { ContentBundle } from "../schema"

/**
 * Module m06: Redis Streams and Async Fulfillment.
 * Redis commands named here are the ones the code issues through Spring Data Redis
 * (verified in GroupEventRegistrationConsumer and the Spring Data Redis 4.1.1 jar):
 * XGROUP CREATE ... MKSTREAM, XREADGROUP (no BLOCK), XPENDING (summary + extended), XCLAIM, XACK,
 * XADD (admission script; DLQ with MAXLEN). XAUTOCLAIM is NOT used.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m06-sync-vs-async
    {
      id: "m06-sync-vs-async",
      moduleId: "m06",
      order: 10,
      title: { en: "Synchronous vs asynchronous registration: why join returns 202 QUEUED", zh: "同步与异步报名：为什么报名返回 202 QUEUED" },
      depth: "concept",
      estMinutes: 30,
      prereqs: ["m05-lua-admission", "m04-database-first-registration"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "After Redis admits a user, someone still has to write the authoritative PostgreSQL row. If the HTTP request waits for that write, the request is only as fast and as available as the hottest row in the database. If it does not wait, the user gets an answer before the registration exists. Which promise should the API make?",
        zh: "Redis 准入用户之后，仍需有人写入权威的 PostgreSQL 记录。如果 HTTP 请求等待这次写入，它的速度和可用性就受限于数据库中最热的那一行。如果不等，用户会在报名真正存在之前就拿到答复。API 应该做出怎样的承诺？",
      },
      prerequisiteKnowledge: {
        en: "The admission script (it already `XADD`s a stream entry) and the database-first transaction that now runs in `fulfill`.",
        zh: "准入脚本（它已经会 `XADD` 一条 Stream 消息），以及如今在 `fulfill` 中运行的数据库优先事务。",
      },
      naive: {
        explanation: {
          en: "Answer \"registered\" as soon as Redis admits, and write PostgreSQL later in a fire-and-forget thread. If the thread dies or PostgreSQL refuses (event cancelled meanwhile), the user was told something false and nobody repairs it.",
          zh: "Redis 一准入就回答“已报名”，再用一个“发出即忘”的线程稍后写 PostgreSQL。如果线程挂掉或 PostgreSQL 拒绝（期间活动被取消），用户就被告知了错误信息，且没人修复。",
        },
      },
      solution: {
        en: "The project splits registration into a **producer** and a **consumer** connected by a durable queue:\n\n- **Producer:** the admission script appends `{eventId, participantSubject}` to the stream `groupevent:registrations` *in the same atomic step* as the seat reservation. The HTTP answer is **`202 Accepted` with `status: QUEUED`** — \"your request is being processed\", never \"registered\".\n- **Consumer:** `GroupEventRegistrationConsumer`, driven every second by `GroupEventRegistrationPoller`, reads entries and calls `RegistrationFulfillmentService#fulfill`, which writes PostgreSQL. Only then is the entry acknowledged.\n- **Truth for the client:** `GET /api/group-events/{id}/registrations/me` reports `QUEUED`, then `CONFIRMED` or `FAILED` with a reason. The frontend polls it with a bounded schedule.\n\nWhat async buys: the HTTP latency depends on Redis only; PostgreSQL sees a smooth, rate-limited flow (10 entries per poll per instance) instead of a burst; and a PostgreSQL outage delays confirmations instead of failing joins (experiment E17 shows registrations accepted and confirmed while Kafka/Debezium components were down — those are other pipelines, the stream path was unaffected). What it costs: eventual consistency (the S02 recording on one laptop — 200 users, 10 seats — shows admission p95 ≈ 184 ms but time-to-confirmation p95 ≈ 1.2 s), a status API, polling, and failure handling for every stage (Module 07).",
        zh: "项目把报名拆成由持久队列连接的**生产者**和**消费者**：\n\n- **生产者**：准入脚本在预留座位的*同一个原子步骤*中，把 `{eventId, participantSubject}` 追加到 Stream `groupevent:registrations`。HTTP 答复是 **`202 Accepted`，`status: QUEUED`**——“你的请求正在处理”，绝不是“已报名”。\n- **消费者**：`GroupEventRegistrationConsumer` 由 `GroupEventRegistrationPoller` 每秒驱动一次，读取消息并调用 `RegistrationFulfillmentService#fulfill` 写入 PostgreSQL。之后才确认消息。\n- **客户端的真相来源**：`GET /api/group-events/{id}/registrations/me` 先报告 `QUEUED`，然后是 `CONFIRMED` 或带原因的 `FAILED`。前端按有界的计划轮询它。\n\n异步带来的好处：HTTP 延迟只取决于 Redis；PostgreSQL 看到的是平滑、限速的流量（每个实例每次轮询 10 条），而不是突发；PostgreSQL 故障只会延迟确认，而不会让报名失败（实验 E17 显示 Kafka/Debezium 组件宕机时报名仍被接受并确认——那些是其他管道，Stream 路径不受影响）。代价：最终一致性（单台笔记本上的 S02 录制——200 用户、10 个座位——准入 p95 ≈ 184 ms，而到确认的时间 p95 ≈ 1.2 s）、状态 API、轮询，以及每个阶段的失败处理（模块 07）。",
      },
      solutionMermaid: `sequenceDiagram
  participant U as Browser
  participant API as activity-service (join)
  participant R as Redis
  participant C as Consumer (1 s poller)
  participant PG as PostgreSQL
  U->>API: POST /registrations
  API->>R: EVALSHA admit (DECR, SADD, XADD)
  API-->>U: 202 {status: QUEUED}
  C->>R: XREADGROUP
  C->>PG: fulfill (INSERT, tryReserveSeat, CONFIRMED) COMMIT
  C->>R: XACK
  U->>API: GET /registrations/me (poll)
  API-->>U: 200 {status: CONFIRMED}`,
      sourceRefs: [
        { ref: "m06.controller-registration", note: { en: "`QUEUED` → 202 ACCEPTED, anything else (an existing active registration on a duplicate) → 200. The status endpoint always answers 200 with the current state.", zh: "`QUEUED` → 202 ACCEPTED，其他情况（重复报名时已有活跃报名）→ 200。状态接口总是以 200 返回当前状态。" } },
        { ref: "m06.poller", note: { en: "A plain `@Scheduled(fixedDelay)` loop, enabled by `activity.registration.poller.enabled` (disabled in integration tests, which call `pollOnce` by hand). Failures are logged by class name only.", zh: "一个普通的 `@Scheduled(fixedDelay)` 循环，由 `activity.registration.poller.enabled` 启用（集成测试中禁用，测试手动调用 `pollOnce`）。失败只按类名记录日志。" } },
      ],
      testWalkthroughIds: ["GroupEventPollerEndToEndTests#scheduledPollerConfirmsAJoinWithoutHelp", "EventRegistrationGateTests#admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat"],
      tradeoffs: [
        { option: { en: "Synchronous (wait for PostgreSQL)", zh: "同步（等待 PostgreSQL）" }, pros: { en: "Final answer in the response.", zh: "响应中给出最终答案。" }, cons: { en: "Latency and availability tied to the hot row and the pool.", zh: "延迟与可用性受制于热点行和连接池。" } },
        { option: { en: "Async with a durable stream (project)", zh: "带持久 Stream 的异步（本项目）" }, pros: { en: "Fast, burst-absorbing, survives a database outage.", zh: "快速、能吸收突发、可扛过数据库故障。" }, cons: { en: "202 + polling, eventual consistency, more failure modes to handle.", zh: "202 + 轮询、最终一致、需要处理更多失败模式。" } },
      ],
      recall: [
        { prompt: { en: "What exactly does 202 QUEUED promise?", zh: "202 QUEUED 到底承诺了什么？" }, answer: { en: "That the admission was accepted and a work item exists; not that a registration exists. Only the status endpoint saying CONFIRMED means registered.", zh: "准入已被接受且存在一个工作项；并不表示报名已存在。只有状态接口返回 CONFIRMED 才表示已报名。" } },
        { prompt: { en: "Why is the stream entry written inside the admission script rather than by Java afterwards?", zh: "为什么 Stream 消息在准入脚本中写入，而不是之后由 Java 写入？" }, answer: { en: "So an admission can never exist without its work item: seat, membership and entry are written atomically.", zh: "这样准入永远不会在没有工作项的情况下存在：座位、成员资格和消息原子地一起写入。" } },
      ],
      quizIds: ["q.m06.async-202", "q.m06.async-tradeoff"],
      summary: {
        keyPoints: [
          { en: "Producer = admission script (XADD); consumer = poller + fulfill.", zh: "生产者 = 准入脚本（XADD）；消费者 = 轮询器 + fulfill。" },
          { en: "202 QUEUED means accepted for processing, not registered.", zh: "202 QUEUED 表示已接受处理，不是已报名。" },
          { en: "The status endpoint is the source of truth for the client.", zh: "状态接口是客户端的真相来源。" },
        ],
        misconceptions: [
          { en: "\"Async means fire-and-forget.\" — The queue is durable and every entry ends in a recorded outcome.", zh: "“异步就是发出即忘。”——队列是持久的，每条消息都有记录在案的结局。" },
        ],
      },
      glossary: ["g.m06-at-least-once"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S02", "E17"],
    },

    // ------------------------------------------------------------------ m06-streams-consumer-groups
    {
      id: "m06-streams-consumer-groups",
      moduleId: "m06",
      order: 20,
      title: { en: "Redis Streams, consumer groups and the pending entries list", zh: "Redis Streams、消费者组与 Pending Entries List" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m06-sync-vs-async"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Several activity-service instances run at once. Every admitted user must be fulfilled **by exactly one of them at a time**, an instance that crashes mid-way must not lose the work, and we must be able to see how much work is waiting. A plain list (`LPUSH`/`BRPOP`) loses an item the moment a worker pops it and then crashes. What does a Redis Stream with a consumer group give us instead?",
        zh: "同时运行着多个 activity-service 实例。每个被准入的用户必须**在同一时间只由其中一个实例**履约；中途崩溃的实例不能丢失工作；我们还必须能看到有多少工作在等待。普通列表（`LPUSH`/`BRPOP`）在工作者弹出元素后一旦崩溃，元素就丢了。带消费者组的 Redis Stream 能给我们什么？",
      },
      prerequisiteKnowledge: {
        en: "Redis data types (Module 05) and the producer/consumer split of the previous lesson.",
        zh: "Redis 数据类型（模块 05）以及上一课的生产者/消费者拆分。",
      },
      naive: {
        explanation: {
          en: "A List as a queue: the producer `LPUSH`es, workers `BRPOP`. Popping removes the item immediately. If the worker crashes before writing PostgreSQL, the item is gone; there is no record of who took what and no redelivery.",
          zh: "把 List 当队列：生产者 `LPUSH`，工作者 `BRPOP`。弹出会立即移除元素。如果工作者在写 PostgreSQL 之前崩溃，元素就没了；没有谁拿了什么的记录，也没有重新投递。",
        },
        code: {
          lang: "bash",
          generic: true,
          caption: { en: "List queue: the item disappears on pop (not project code)", zh: "List 队列：弹出即消失（非项目代码）" },
          code: `LPUSH registrations '{"eventId":"e1","subject":"u1"}'
BRPOP registrations 0        # worker takes it -> removed from Redis
# worker crashes here -> the registration is lost forever`,
        },
      },
      failure: {
        explanation: {
          en: "With a List, delivery and deletion are one step, so the only choices are at-most-once (lose work on a crash) or building your own \"processing\" list and recovery logic. You also cannot replay, inspect lag, or know which worker holds which item.",
          zh: "用 List 时，投递和删除是一步，只能选择至多一次（崩溃即丢工作），或者自己构建“处理中”列表和恢复逻辑。你也无法重放、查看积压，或知道哪个工作者持有哪个元素。",
        },
        playgroundId: "c-stream-recovery",
      },
      solution: {
        en: "A **Stream** is an append-only log of entries. Each entry has an id `<ms>-<seq>` (the admission time in milliseconds plus a sequence) and field/value pairs — here `eventId` and `participantSubject`. Reading does **not** delete.\n\nA **consumer group** (`group-event-registration`) adds shared consumption on top:\n- The group remembers its **last-delivered-id**; `XREADGROUP ... STREAMS key >` hands each *new* entry to exactly one consumer of the group.\n- Every delivered entry goes into the group's **PEL (pending entries list)** with its owner consumer, the time since its last delivery (idle time) and a **delivery count**.\n- **`XACK`** removes an entry from the PEL: \"done\". Unacknowledged entries stay pending, visible through **`XPENDING`**, and can be taken over by another consumer with **`XCLAIM`** once idle long enough.\n\nThat yields **at-least-once** processing: an entry leaves the PEL only after the consumer has made its effect durable; a crash leaves it pending for someone else.\n\n**Exactly the calls this project makes** (via Spring `opsForStream()`):\n| Purpose | Redis command | Where |\n|---|---|---|\n| Produce | `XADD groupevent:registrations * eventId … participantSubject …` | inside `admit-group-event.lua` |\n| Create group | `XGROUP CREATE groupevent:registrations group-event-registration 0 MKSTREAM` (BUSYGROUP ignored) | `ensureGroup`, at startup and on `NOGROUP` |\n| Read new | `XREADGROUP GROUP group-event-registration activity-<uuid> COUNT 10 STREAMS groupevent:registrations >` (no `BLOCK`) | `readNew` |\n| Inspect | `XPENDING key group` (summary) and `XPENDING key group - + 100` (details) | `recoverPending`, gauge |\n| Take over | `XCLAIM key group activity-<uuid> <minIdle ms> <ids…>` | `recoverPending` |\n| Done | `XACK key group <id>` | `acknowledge`, and inside `release-and-ack-group-event.lua` |\n| Dead letter | `XADD groupevent:registrations:dlq MAXLEN 10000 * …` | `addToDeadLetterStream` |\n\n**Not used:** `XAUTOCLAIM`, `BLOCK`, `XTRIM`/`XDEL` on the main stream (acknowledged entries are never trimmed — documented in `015-registration-reliability.md` §10).",
        zh: "**Stream** 是只追加的消息日志。每条消息有一个 id `<ms>-<seq>`（准入时刻的毫秒数加序号）和若干字段/值——这里是 `eventId` 和 `participantSubject`。读取**不会**删除消息。\n\n**消费者组**（`group-event-registration`）在其上增加共享消费：\n- 组会记住自己的 **last-delivered-id**；`XREADGROUP ... STREAMS key >` 把每条*新*消息只交给组内一个消费者。\n- 每条已投递的消息进入组的 **PEL（Pending Entries List，待处理列表）**，记录所属消费者、距上次投递的时间（空闲时间）和**投递次数**。\n- **`XACK`** 把消息从 PEL 中移除：“完成”。未确认的消息保持 pending，可通过 **`XPENDING`** 查看，空闲足够久后可被其他消费者用 **`XCLAIM`** 接管。\n\n这就是**至少一次（at-least-once）**处理：只有消费者让效果持久化之后，消息才离开 PEL；崩溃会让它保持 pending，留给其他人。\n\n**本项目实际发出的调用**（通过 Spring `opsForStream()`）：\n| 用途 | Redis 命令 | 位置 |\n|---|---|---|\n| 生产 | `XADD groupevent:registrations * eventId … participantSubject …` | `admit-group-event.lua` 内 |\n| 创建组 | `XGROUP CREATE groupevent:registrations group-event-registration 0 MKSTREAM`（忽略 BUSYGROUP） | `ensureGroup`，启动时及遇到 `NOGROUP` 时 |\n| 读取新消息 | `XREADGROUP GROUP group-event-registration activity-<uuid> COUNT 10 STREAMS groupevent:registrations >`（无 `BLOCK`） | `readNew` |\n| 检查 | `XPENDING key group`（汇总）和 `XPENDING key group - + 100`（明细） | `recoverPending`、gauge |\n| 接管 | `XCLAIM key group activity-<uuid> <minIdle 毫秒> <ids…>` | `recoverPending` |\n| 完成 | `XACK key group <id>` | `acknowledge`，以及 `release-and-ack-group-event.lua` 内 |\n| 死信 | `XADD groupevent:registrations:dlq MAXLEN 10000 * …` | `addToDeadLetterStream` |\n\n**未使用**：`XAUTOCLAIM`、`BLOCK`、对主 Stream 的 `XTRIM`/`XDEL`（已确认的消息从不修剪——见 `015-registration-reliability.md` §10）。",
      },
      solutionMermaid: `flowchart LR
  P[admit-group-event.lua XADD] --> S[(groupevent:registrations)]
  S -->|"XREADGROUP > (new)"| C1[consumer activity-uuid-1]
  S -->|"XREADGROUP > (new)"| C2[consumer activity-uuid-2]
  C1 --> PEL{{PEL: id, owner, idle, deliveries}}
  C2 --> PEL
  PEL -->|XACK after commit| D[done]
  PEL -->|"idle >= minIdle x deliveries: XCLAIM"| C2`,
      sourceRefs: [
        { ref: "m06.consumer-doc", note: { en: "The class contract in one paragraph: recover pending entries, then read new ones; every entry ends committed+acknowledged, failed (FAILED row + atomic compensation and ack), dead-lettered, or left pending. \"An entry is never acknowledged before its durable side effect.\" The consumer name is `activity-` + a random UUID per process.", zh: "一段话的类契约：先恢复 pending 消息，再读新消息；每条消息最终要么提交并确认，要么失败（FAILED 行 + 原子补偿并确认），要么进入死信，要么保持 pending。“消息绝不会在其持久副作用之前被确认。”消费者名称是 `activity-` 加每个进程一个随机 UUID。" } },
        { ref: "m06.consumer-ensure-group", note: { en: "`createGroup(key, ReadOffset.from(\"0\"), GROUP)`: start from the beginning of the stream, so entries appended before the group existed are not skipped. Spring passes MKSTREAM, so it works on an empty Redis. `BUSYGROUP` (already exists) is swallowed; anything else propagates.", zh: "`createGroup(key, ReadOffset.from(\"0\"), GROUP)`：从 Stream 开头开始，组创建前追加的消息不会被跳过。Spring 会带上 MKSTREAM，所以在空 Redis 上也能工作。`BUSYGROUP`（已存在）被吞掉；其他错误向上传播。" } },
        { ref: "m06.consumer-read-new", note: { en: "`ReadOffset.lastConsumed()` is the `>` id: only never-delivered entries. `count(batchSize)` without `block` → a non-blocking read; the 1 s poller provides the rhythm.", zh: "`ReadOffset.lastConsumed()` 就是 `>` id：只读从未投递过的消息。`count(batchSize)` 且没有 `block` → 非阻塞读取；节奏由 1 秒轮询器提供。" } },
        { ref: "m06.consumer-dead-letter", note: { en: "`acknowledge` = XACK. The DLQ append uses `XAddOptions.maxlen(...)`. Note a small doc-vs-code difference: the property comment says \"approximate cap\", but in Spring Data Redis 4.1.1 `XAddOptions.maxlen` builds an EXACT trim (no `~`).", zh: "`acknowledge` 即 XACK。死信追加使用 `XAddOptions.maxlen(...)`。注意一个文档与代码的小差异：属性注释说是“近似上限”，但在 Spring Data Redis 4.1.1 中 `XAddOptions.maxlen` 构建的是 EXACT 修剪（没有 `~`）。" } },
      ],
      extraCode: [
        {
          lang: "bash",
          generic: true,
          caption: { en: "Watch a consumer group by hand (local sandbox)", zh: "手动观察消费者组（本地沙箱）" },
          code: `XGROUP CREATE groupevent:registrations group-event-registration 0 MKSTREAM
XADD groupevent:registrations '*' eventId e1 participantSubject u1      # 1733400000000-0
XREADGROUP GROUP group-event-registration c1 COUNT 10 STREAMS groupevent:registrations '>'
XPENDING groupevent:registrations group-event-registration               # 1 pending, owner c1
XPENDING groupevent:registrations group-event-registration - + 10        # id, c1, idle ms, deliveries=1
XCLAIM groupevent:registrations group-event-registration c2 0 1733400000000-0   # deliveries=2, owner c2
XACK groupevent:registrations group-event-registration 1733400000000-0  # 1
XACK groupevent:registrations group-event-registration 1733400000000-0  # 0 (already acknowledged)`,
        },
      ],
      testWalkthroughIds: ["wt.m06.dead-consumer", "GroupEventRegistrationConsumerTests#creatingConsumerGroupTwiceIsSafe", "GroupEventRegistrationConsumerTests#lostStreamGroupIsRecreatedBeforeNextMessage", "GroupEventSeatStoreTests#createGroupTwiceStreamExperiment"],
      tradeoffs: [
        { option: { en: "Redis Stream + consumer group (project)", zh: "Redis Stream + 消费者组（本项目）" }, pros: { en: "Written atomically with the admission in the same Redis; PEL gives at-least-once and recovery; no extra infrastructure.", zh: "与准入在同一个 Redis 中原子写入；PEL 提供至少一次与恢复；无需额外基础设施。" }, cons: { en: "Durability bounded by Redis persistence; manual recovery code (XPENDING/XCLAIM); stream never trimmed today.", zh: "持久性受限于 Redis 持久化；需要手写恢复代码（XPENDING/XCLAIM）；目前 Stream 从不修剪。" } },
        { option: { en: "Redis List queue", zh: "Redis List 队列" }, pros: { en: "Simplest.", zh: "最简单。" }, cons: { en: "No acknowledgement, no redelivery, no lag visibility.", zh: "没有确认、没有重新投递、看不到积压。" } },
        { option: { en: "Kafka topic (Module 11)", zh: "Kafka topic（模块 11）" }, pros: { en: "Partitioned, replicated (in a real cluster), long retention.", zh: "分区、（在真实集群中）可复制、长保留期。" }, cons: { en: "Cannot be written in the same atomic step as the Redis admission; another system to operate.", zh: "无法与 Redis 准入在同一个原子步骤中写入；又一个需要运维的系统。" } },
      ],
      failureScenarios: [
        { stage: { en: "Stream key deleted (or Redis flushed) while running", zh: "运行时 Stream key 被删除（或 Redis 被清空）" }, whatHappens: { en: "The next XREADGROUP fails with NOGROUP.", zh: "下一次 XREADGROUP 以 NOGROUP 失败。" }, recovery: { en: "`pollOnce` catches it, calls `ensureGroup` (MKSTREAM) and repeats the cycle — `lostStreamGroupIsRecreatedBeforeNextMessage`.", zh: "`pollOnce` 捕获它，调用 `ensureGroup`（MKSTREAM）并重复本轮——`lostStreamGroupIsRecreatedBeforeNextMessage`。" } },
        { stage: { en: "Consumer crashes after XREADGROUP", zh: "消费者在 XREADGROUP 之后崩溃" }, whatHappens: { en: "Entries are in the PEL under the dead consumer's name.", zh: "消息以已死消费者的名义留在 PEL 中。" }, recovery: { en: "Any live consumer XCLAIMs them after min-idle (next lesson).", zh: "任何存活的消费者在 min-idle 之后用 XCLAIM 接管（下一课）。" } },
      ],
      recall: [
        { prompt: { en: "What is the PEL and what removes an entry from it?", zh: "PEL 是什么？什么会把消息从中移除？" }, answer: { en: "The pending entries list of a consumer group: delivered but unacknowledged entries with owner, idle time and delivery count. XACK removes an entry.", zh: "消费者组的待处理列表：已投递但未确认的消息，记录所属者、空闲时间和投递次数。XACK 移除消息。" } },
        { prompt: { en: "What does the id `>` mean in XREADGROUP?", zh: "XREADGROUP 中的 id `>` 是什么意思？" }, answer: { en: "Give me entries never delivered to any consumer of this group (after the group's last-delivered-id).", zh: "给我从未投递给该组任何消费者的消息（在组的 last-delivered-id 之后）。" } },
        { prompt: { en: "Why does ensureGroup start the group at offset 0?", zh: "为什么 ensureGroup 从偏移 0 开始创建组？" }, answer: { en: "So admissions appended before the group was (re)created are still delivered rather than skipped.", zh: "这样在组（重新）创建之前追加的准入消息仍会被投递，而不是被跳过。" } },
      ],
      quizIds: ["q.m06.cg-commands-order", "q.m06.cg-pel", "q.m06.cg-offset", "q.m06.cg-interview"],
      interviewIds: ["q.m06.cg-interview"],
      spoken: {
        s30: "Admissions go onto a Redis Stream, and a consumer group reads it. Each new entry is delivered to one consumer and sits in the pending entries list until it's acknowledged with XACK, which we only do after the Postgres commit. If a consumer dies, the entry stays pending and another consumer claims it with XCLAIM. So we get at-least-once processing.",
        s60: "A stream is an append-only log; reading doesn't delete. Our consumer group, group-event-registration, tracks the last delivered id, and XREADGROUP with the special id greater-than gives each new entry to exactly one consumer. Delivered entries go into the PEL with their owner, idle time and delivery count. We XACK only after the registration is committed in Postgres. If an instance crashes, its entries stay pending; the next poll on any instance runs XPENDING, picks entries idle long enough and XCLAIMs them. That's at-least-once delivery, so processing must be idempotent. We create the group from offset zero with MKSTREAM and recreate it on NOGROUP.",
        s120: "Compared with a list queue, where popping deletes the item and a crash loses it, a stream separates delivery from completion. The producer is our admission Lua script: it XADDs eventId and participantSubject in the same atomic step as reserving the seat, so there is never an admission without a work item. On the consumer side we have one group; each process joins with a random consumer name. XREADGROUP with greater-than, count ten, no block, delivers new entries and records them in the PEL with an owner, idle time and delivery count. The PEL is the safety net: XACK removes an entry only after fulfill has committed, or after a durable FAILED row plus compensation. Anything else stays pending, and recoverPending uses XPENDING to find entries idle long enough and XCLAIM to take them over — XCLAIM re-checks the idle time atomically so we don't steal from a healthy consumer. We don't use XAUTOCLAIM, because our idle threshold grows with the delivery count, which needs the XPENDING details anyway. Two operational gaps the docs admit: acknowledged entries are never trimmed, and old consumer names stay in the group. Durability is Redis AOF, not replication.",
      },
      summary: {
        keyPoints: [
          { en: "Stream = append-only log; reading does not delete.", zh: "Stream = 只追加日志；读取不删除。" },
          { en: "Consumer group: `>` delivers each new entry to one consumer; PEL tracks owner, idle, deliveries.", zh: "消费者组：`>` 把每条新消息交给一个消费者；PEL 记录所属者、空闲时间、投递次数。" },
          { en: "XACK only after the durable effect → at-least-once.", zh: "只在持久效果之后 XACK → 至少一次。" },
          { en: "Commands used: XADD, XGROUP CREATE MKSTREAM, XREADGROUP, XPENDING, XCLAIM, XACK. Not XAUTOCLAIM.", zh: "使用的命令：XADD、XGROUP CREATE MKSTREAM、XREADGROUP、XPENDING、XCLAIM、XACK。不用 XAUTOCLAIM。" },
        ],
        misconceptions: [
          { en: "\"XREADGROUP removes the entry.\" — It only moves it into the PEL.", zh: "“XREADGROUP 会移除消息。”——它只是把消息移入 PEL。" },
          { en: "\"XACK deletes the entry from the stream.\" — It removes it from the PEL; the entry stays in the stream.", zh: "“XACK 会从 Stream 中删除消息。”——它只从 PEL 移除；消息仍留在 Stream 中。" },
        ],
      },
      glossary: ["g.m06-consumer-group", "g.m06-pel", "g.m06-xack", "g.m06-at-least-once"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S05"],
    },

    // ------------------------------------------------------------------ m06-consumer-loop
    {
      id: "m06-consumer-loop",
      moduleId: "m06",
      order: 30,
      title: { en: "The consumer loop: from stream entry to PostgreSQL commit to XACK", zh: "消费者循环：从 Stream 消息到 PostgreSQL 提交再到 XACK" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m06-streams-consumer-groups", "m04-transactions-in-spring"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Every poll handles up to 10 recovered and 10 new entries. Each must end in a clear state — confirmed, permanently failed, retried later, or dead-lettered — and one bad entry (a database hiccup for one event, a malformed record) must never block or abort the others. In what exact order do read, fulfill, record and acknowledge happen?",
        zh: "每次轮询最多处理 10 条恢复消息和 10 条新消息。每条都必须有明确的结局——已确认、永久失败、稍后重试或进入死信——而且一条坏消息（某个活动的数据库抖动、格式错误的记录）绝不能阻塞或中止其他消息。读取、履约、记录和确认究竟按什么顺序发生？",
      },
      prerequisiteKnowledge: {
        en: "Consumer groups and the PEL; `RegistrationFulfillmentService#fulfill` and its `Fulfillment` results (Module 04).",
        zh: "消费者组与 PEL；`RegistrationFulfillmentService#fulfill` 及其 `Fulfillment` 结果（模块 04）。",
      },
      naive: {
        explanation: {
          en: "Acknowledge first, then process — or process the whole batch inside one try/catch so the first exception aborts the loop.",
          zh: "先确认再处理——或者把整个批次放在一个 try/catch 里，第一个异常就中止循环。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Two classic consumer bugs (not project code)", zh: "两个经典消费者 bug（非项目代码）" },
          code: `List<MapRecord<String, String, String>> records = ops.read(consumer, options, offset);
for (var r : records) {
    ops.acknowledge(STREAM, GROUP, r.getId());   // bug 1: ACK before the effect -> lost on crash
    fulfillment.fulfill(eventIdOf(r), subjectOf(r)); // bug 2: one exception aborts the whole batch
}`,
        },
      },
      failure: {
        explanation: {
          en: "Bug 1 turns at-least-once into at-most-once: a crash after XACK and before the commit loses the registration while Redis still holds the seat (a leak no one will ever fix). Bug 2 makes one poisoned entry stop every later entry in the batch; in an earlier version of this project, a test literally asserted that a cancelled-event entry \"stays pending forever\" and leaked its seat — the replacement test's Javadoc records that defect.",
          zh: "Bug 1 把至少一次变成至多一次：XACK 之后、提交之前崩溃会丢失报名，而 Redis 仍占着座位（一个没人会修复的泄漏）。Bug 2 让一条有毒消息阻止批次中后面的所有消息；本项目早期版本中，确实有个测试断言取消活动的消息“永远保持 pending”并泄漏座位——替代测试的 Javadoc 记录了这个缺陷。",
        },
        playgroundId: "c-stream-recovery",
      },
      solution: {
        en: "**One poll** (`pollOnce`): if a lab fault says pause, return; else run `cycle` → `recoverPending()` then `readNew(true)`. A `NOGROUP` error recreates the group and repeats the cycle once.\n\n**Per entry** (`handle(record, delivery)`):\n1. **Parse** `eventId` (UUID) and `participantSubject`. Unparseable → `quarantineMalformed`: XADD to the DLQ, XACK, done.\n2. **`resolve`** inside a `try`:\n   - `fulfill(eventId, subject)` returns `CONFIRMED`, `ALREADY_ACTIVE` or `NOT_ADMITTED` → **then** `acknowledge(entryId)` (XACK), count `groupevent.fulfillment{result}`, and record latency for CONFIRMED (entry id timestamp → now).\n   - `EventRegistrationException` (permanent business refusal) → `fail(..., RegistrationFailureReason.from(reason))`.\n   - `EventNotFoundException` → `fail(..., EVENT_NOT_FOUND)`.\n3. **Any other `RuntimeException`** → `handleInfrastructureFailure`: no XACK while `delivery < maxAttempts` (the entry stays pending and is retried by recovery); at the limit → `fail(..., PROCESSING_FAILED, deadLetter = true)`; if even that fails, the entry stays pending (\"nothing is lost\").\n\nEach entry has its own try/catch, so one failure never affects the next. Order inside the happy path is **commit → XACK**: if the process dies between them, the entry is redelivered and `fulfill` returns `ALREADY_ACTIVE` (first check), which is acknowledged without touching the seat.\n\n**The complete chain**, end to end: `POST join` → `EventRegistrationService.join` → `GroupEventSeatStore.admit` (EVALSHA: SISMEMBER, HMGET, GET, DECR, SADD, **XADD**) → 202 → poller (`@Scheduled`, 1 s fixed delay, scheduler pool of 4) → `pollOnce` → `XREADGROUP` → `handle` → `fulfill` (TransactionTemplate: INSERT PENDING, `tryReserveSeat`, CONFIRMED, optional outbox row, **COMMIT**) → **`XACK`**.",
        zh: "**一次轮询**（`pollOnce`）：如果实验故障开关要求暂停就返回；否则执行 `cycle` → 先 `recoverPending()` 再 `readNew(true)`。遇到 `NOGROUP` 错误会重建组并重复一次本轮。\n\n**每条消息**（`handle(record, delivery)`）：\n1. **解析** `eventId`（UUID）和 `participantSubject`。无法解析 → `quarantineMalformed`：XADD 到 DLQ，XACK，结束。\n2. 在 `try` 中执行 **`resolve`**：\n   - `fulfill(eventId, subject)` 返回 `CONFIRMED`、`ALREADY_ACTIVE` 或 `NOT_ADMITTED` → **然后** `acknowledge(entryId)`（XACK），记录 `groupevent.fulfillment{result}` 计数，CONFIRMED 时记录延迟（消息 id 时间戳 → 现在）。\n   - `EventRegistrationException`（永久业务拒绝）→ `fail(..., RegistrationFailureReason.from(reason))`。\n   - `EventNotFoundException` → `fail(..., EVENT_NOT_FOUND)`。\n3. **其他任何 `RuntimeException`** → `handleInfrastructureFailure`：在 `delivery < maxAttempts` 时不 XACK（消息保持 pending，由恢复流程重试）；达到上限 → `fail(..., PROCESSING_FAILED, deadLetter = true)`；如果这也失败，消息保持 pending（“不丢任何东西”）。\n\n每条消息都有自己的 try/catch，一次失败绝不影响下一条。正常路径的顺序是**提交 → XACK**：如果进程在两者之间崩溃，消息会被重新投递，`fulfill` 返回 `ALREADY_ACTIVE`（第一个检查），随后被确认且不碰座位。\n\n**完整链路**：`POST join` → `EventRegistrationService.join` → `GroupEventSeatStore.admit`（EVALSHA：SISMEMBER、HMGET、GET、DECR、SADD、**XADD**）→ 202 → 轮询器（`@Scheduled`，固定延迟 1 秒，调度线程池 4）→ `pollOnce` → `XREADGROUP` → `handle` → `fulfill`（TransactionTemplate：INSERT PENDING、`tryReserveSeat`、CONFIRMED、可选 outbox 行、**COMMIT**）→ **`XACK`**。",
      },
      solutionMermaid: `flowchart TD
  P[pollOnce] --> RP[recoverPending: XPENDING, XCLAIM]
  RP --> RN[readNew: XREADGROUP >]
  RN --> H[handle each entry independently]
  H -->|malformed| Q[DLQ XADD + XACK]
  H --> F{fulfill}
  F -->|CONFIRMED / ALREADY_ACTIVE / NOT_ADMITTED| A[XACK]
  F -->|EventRegistrationException / EventNotFound| FL[fail: FAILED row, then release-and-ack script]
  F -->|other RuntimeException| I{delivery < maxAttempts?}
  I -->|yes| PEND[leave pending - retried later]
  I -->|no| DL[fail PROCESSING_FAILED + DLQ + release-and-ack]`,
      sourceRefs: [
        { ref: "m06.consumer-poll-once", note: { en: "Lab fault modes (only when the Performance Lab switch bean exists) and the NOGROUP self-repair. Any other Redis error propagates to the poller, which logs its class name.", zh: "实验故障模式（仅当性能实验开关 Bean 存在时）以及 NOGROUP 自我修复。其他 Redis 错误向上传给轮询器，轮询器只记录类名。" } },
        { ref: "m06.consumer-cycle", note: { en: "Recovery runs **before** new reads, so old work is not starved by a stream of new admissions.", zh: "恢复在读取新消息**之前**运行，所以旧工作不会被源源不断的新准入饿死。" } },
        { ref: "m06.consumer-handle", note: { en: "Parse errors are separated from processing errors: malformed entries can never succeed, so they are quarantined immediately instead of being retried.", zh: "解析错误与处理错误分开：格式错误的消息永远不会成功，所以立即隔离，而不是重试。" } },
        { ref: "m06.consumer-resolve", note: { en: "XACK strictly after `fulfill` returns. All three `Fulfillment` values are acknowledged: CONFIRMED (new row), ALREADY_ACTIVE (duplicate or redelivery), NOT_ADMITTED (stale entry, nothing written).", zh: "XACK 严格在 `fulfill` 返回之后。三种 `Fulfillment` 值都会被确认：CONFIRMED（新行）、ALREADY_ACTIVE（重复或重新投递）、NOT_ADMITTED（过期消息，未写入）。" }, io: { transaction: { en: "The PostgreSQL transaction is inside `fulfill`; XACK runs after it committed (no distributed transaction).", zh: "PostgreSQL 事务在 `fulfill` 内；XACK 在提交之后执行（没有分布式事务）。" }, failure: { en: "Business exceptions → `fail`; anything else escapes to `handle`'s catch → infrastructure path.", zh: "业务异常 → `fail`；其他异常逃逸到 `handle` 的 catch → 基础设施路径。" } } },
        { ref: "m06.consumer-infra", note: { en: "The retry decision uses the delivery number computed from XPENDING (`count + 1` for claimed entries, 1 for new ones).", zh: "重试决策使用根据 XPENDING 计算出的投递序号（认领的消息为 `count + 1`，新消息为 1）。" } },
        { ref: "core.fulfill", note: { en: "What the consumer calls. Its Javadoc states the exception contract the consumer relies on: EventRegistrationException = permanent, EventNotFoundException = event missing, any other RuntimeException = infrastructure, retried by the caller.", zh: "消费者调用的方法。其 Javadoc 写明了消费者依赖的异常契约：EventRegistrationException = 永久，EventNotFoundException = 活动不存在，其他 RuntimeException = 基础设施，由调用方重试。" } },
        { ref: "m06.yaml-scheduler", note: { en: "Four scheduler threads: the comment says the default single thread was shared with the cache relay and reconciler, and a slow relay must never delay registrations.", zh: "四个调度线程：注释说明默认的单线程会与缓存中继、对账器共享，而慢的中继绝不能延误报名。" } },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Minimal correct consumer skeleton (generic, for the exercise)", zh: "最小正确消费者骨架（通用，供练习）" },
          code: `for (var r : records) {
    try {
        process(r);                               // durable effect first (idempotent!)
        ops.acknowledge(STREAM, GROUP, r.getId()); // then ACK
    } catch (PermanentException e) {
        recordFailureDurably(r, e);               // then compensate + ACK atomically
    } catch (RuntimeException e) {
        // leave pending: recovery will retry with backoff, up to max attempts
    }
}`,
        },
      ],
      testWalkthroughIds: ["wt.m06.cancelled-compensated", "GroupEventRegistrationConsumerTests#admittedMessageCreatesConfirmedRegistrationAndIsAcknowledged", "GroupEventRegistrationConsumerTests#redeliveredMessageIsAcknowledgedWithoutReleasingTheSeat", "GroupEventRegistrationRecoveryTests#oneFailingEntryDoesNotBlockTheOthers", "GroupEventPollerEndToEndTests#scheduledPollerConfirmsAJoinWithoutHelp"],
      tradeoffs: [
        { option: { en: "Polling with fixed delay + non-blocking XREADGROUP (project)", zh: "固定延迟轮询 + 非阻塞 XREADGROUP（本项目）" }, pros: { en: "Simple, one code path for recovery and new work, easy to test by calling pollOnce.", zh: "简单，恢复与新工作同一条代码路径，调用 pollOnce 即可测试。" }, cons: { en: "Adds up to ~1 s latency; empty polls cost a few commands per second per instance.", zh: "增加最多约 1 秒延迟；空轮询每个实例每秒也有几条命令的开销。" } },
        { option: { en: "Blocking XREADGROUP BLOCK n in a dedicated thread / StreamMessageListenerContainer", zh: "专用线程中阻塞的 XREADGROUP BLOCK n / StreamMessageListenerContainer" }, pros: { en: "Lower latency, no empty polls.", zh: "延迟更低，没有空轮询。" }, cons: { en: "Holds a connection per consumer; recovery still needs a separate path.", zh: "每个消费者占一个连接；恢复仍需单独路径。" } },
      ],
      failureScenarios: [
        { stage: { en: "Crash after COMMIT, before XACK", zh: "COMMIT 之后、XACK 之前崩溃" }, whatHappens: { en: "Registration is CONFIRMED; the entry is still pending.", zh: "报名已 CONFIRMED；消息仍 pending。" }, recovery: { en: "Reclaimed later; `fulfill` returns ALREADY_ACTIVE; XACK; seat untouched (`commitBeforeAcknowledgeIsHarmlessOnRedelivery`).", zh: "稍后被认领；`fulfill` 返回 ALREADY_ACTIVE；XACK；座位不变（`commitBeforeAcknowledgeIsHarmlessOnRedelivery`）。" } },
        { stage: { en: "PostgreSQL down during fulfill", zh: "fulfill 时 PostgreSQL 宕机" }, whatHappens: { en: "`DataAccessException` → infrastructure path → no XACK.", zh: "`DataAccessException` → 基础设施路径 → 不 XACK。" }, recovery: { en: "Retried with growing idle threshold; succeeds when the DB returns (`transientDatabaseFailureIsRetriedThenSucceeds`).", zh: "按递增的空闲阈值重试；数据库恢复后成功（`transientDatabaseFailureIsRetriedThenSucceeds`）。" } },
        { stage: { en: "Malformed entry", zh: "格式错误的消息" }, whatHappens: { en: "Parsing fails.", zh: "解析失败。" }, recovery: { en: "Dead-lettered and acknowledged immediately; valid entries in the same batch proceed.", zh: "立即进入死信并确认；同批次的有效消息继续处理。" } },
      ],
      recall: [
        { prompt: { en: "Why is XACK after the commit and not before?", zh: "为什么 XACK 在提交之后而不是之前？" }, answer: { en: "XACK before the commit would lose the work on a crash (at-most-once). After the commit, a crash only causes a redelivery, which fulfill handles idempotently (ALREADY_ACTIVE).", zh: "提交前 XACK 会在崩溃时丢失工作（至多一次）。提交后 XACK，崩溃只会导致重新投递，fulfill 会幂等处理（ALREADY_ACTIVE）。" } },
        { prompt: { en: "Which Fulfillment results are acknowledged?", zh: "哪些 Fulfillment 结果会被确认？" }, answer: { en: "All three: CONFIRMED, ALREADY_ACTIVE, NOT_ADMITTED. None of them releases a seat.", zh: "全部三种：CONFIRMED、ALREADY_ACTIVE、NOT_ADMITTED。它们都不释放座位。" } },
        { prompt: { en: "How does the loop keep one bad entry from blocking the batch?", zh: "循环如何防止一条坏消息阻塞整个批次？" }, answer: { en: "Each entry has its own try/catch; infrastructure failures leave only that entry pending; malformed entries are quarantined.", zh: "每条消息有自己的 try/catch；基础设施失败只让那一条保持 pending；格式错误的消息被隔离。" } },
      ],
      quizIds: ["q.m06.loop-ack-after-commit", "q.m06.loop-one-bad-entry", "q.m06.loop-commands", "q.m06.loop-interview"],
      exerciseId: "ex.stream-consumer",
      interviewIds: ["q.m06.loop-interview"],
      spoken: {
        s30: "Every second a poller runs one cycle: recover pending entries, then read new ones. For each entry we call fulfill, which commits the registration in Postgres, and only then XACK. Business refusals get a durable FAILED row plus an atomic compensate-and-ack; infrastructure errors leave the entry pending to be retried.",
        s60: "The chain is: join runs the Lua admission, which XADDs to the stream, and returns 202. A scheduled poller calls pollOnce every second; it first reclaims stale pending entries, then does an XREADGROUP for up to ten new ones. Each entry is handled in its own try-catch. We parse it, call fulfill — one Postgres transaction — and XACK after it returns, whether the result is CONFIRMED, ALREADY_ACTIVE or NOT_ADMITTED. A business exception becomes a FAILED row and a compensate-and-ack script. Any other exception is treated as infrastructure: we don't acknowledge, and the entry is retried later until max attempts, then dead-lettered. Malformed entries go straight to the dead-letter stream.",
        s120: "Let me trace one registration. The user's POST runs EventRegistrationService.join, which calls GroupEventSeatStore.admit — one EVALSHA that checks duplicate, meta and seats, then DECRs, SADDs and XADDs. The API answers 202 QUEUED. On every instance a @Scheduled poller with a one-second fixed delay calls pollOnce; we gave the scheduler four threads so cache jobs can't delay it. pollOnce runs recoverPending first, so old work isn't starved, then XREADGROUP with the greater-than id and count ten, non-blocking. Each entry is independent. Parse errors go to the dead-letter stream and are acknowledged. Otherwise resolve calls fulfill, which in one TransactionTemplate inserts PENDING, runs the conditional seat update and confirms; after it commits, we XACK. If we crash between commit and XACK, the redelivery hits the active-registration check and is acknowledged without touching the seat. EventRegistrationException and EventNotFound are permanent: we write a FAILED row and run the compensate-and-ack Lua script. Every other RuntimeException is infrastructure: no ack, so it stays in the PEL and recovery retries it with a growing idle threshold, up to five deliveries, then PROCESSING_FAILED plus dead letter. The invariant is that nothing is acknowledged before its durable effect.",
      },
      summary: {
        keyPoints: [
          { en: "pollOnce = recoverPending, then readNew; NOGROUP → recreate group.", zh: "pollOnce = 先 recoverPending，再 readNew；NOGROUP → 重建组。" },
          { en: "Per entry: parse → fulfill (commit) → XACK; permanent → fail; infra → stay pending.", zh: "每条消息：解析 → fulfill（提交）→ XACK；永久失败 → fail；基础设施错误 → 保持 pending。" },
          { en: "Never XACK before the durable effect.", zh: "绝不在持久效果之前 XACK。" },
          { en: "Each entry isolated by its own try/catch.", zh: "每条消息由自己的 try/catch 隔离。" },
        ],
        misconceptions: [
          { en: "\"The commit and the XACK are atomic.\" — They are two systems; the gap is made safe by idempotent fulfill.", zh: "“提交与 XACK 是原子的。”——它们属于两个系统；缺口靠幂等的 fulfill 保证安全。" },
        ],
      },
      glossary: ["g.m06-xack", "g.m06-at-least-once"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S05"],
    },

    // ------------------------------------------------------------------ m06-pending-recovery
    {
      id: "m06-pending-recovery",
      moduleId: "m06",
      order: 40,
      title: { en: "Pending recovery: XPENDING, XCLAIM, delivery counts and backoff", zh: "Pending 恢复：XPENDING、XCLAIM、投递次数与退避" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m06-consumer-loop"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An instance is killed mid-batch; another loses the reply to its `XREADGROUP`; PostgreSQL is down for two minutes. In each case entries sit in the PEL, unacknowledged. They must be retried — but not instantly in a tight loop, not stolen from a consumer that is still working on them, and not forever.",
        zh: "某个实例在处理批次时被杀；另一个丢失了 `XREADGROUP` 的回复；PostgreSQL 宕机两分钟。每种情况下都有消息停在 PEL 中未被确认。它们必须被重试——但不能在紧密循环里立即重试，不能从仍在处理的消费者手中抢走，也不能无限重试。",
      },
      prerequisiteKnowledge: {
        en: "PEL fields (owner, idle time, delivery count) and the consumer loop.",
        zh: "PEL 字段（所属者、空闲时间、投递次数）以及消费者循环。",
      },
      naive: {
        explanation: {
          en: "Re-read pending entries of *this* consumer only (`XREADGROUP ... 0`) on every poll and retry immediately.",
          zh: "每次轮询只重读*本*消费者的 pending 消息（`XREADGROUP ... 0`），并立即重试。",
        },
      },
      failure: {
        explanation: {
          en: "Entries owned by a dead consumer are never retried (each process has a new random name). Immediate retries hammer a database that is down and burn through any attempt limit in seconds. And without an idle threshold, two consumers could process the same entry concurrently all the time.",
          zh: "已死消费者拥有的消息永远不会被重试（每个进程都有新的随机名称）。立即重试会猛击已宕机的数据库，几秒内就耗尽尝试次数上限。没有空闲阈值时，两个消费者会经常并发处理同一条消息。",
        },
        playgroundId: "c-stream-recovery",
      },
      solution: {
        en: "`recoverPending()` runs at the start of every poll, for **any** consumer's entries:\n1. `XPENDING key group` (summary) → total pending; also sets the `groupevent.stream.pending` gauge. Zero → return.\n2. `XPENDING key group - + 100` (`pending-scan-size`) → per-entry delivery count and idle time.\n3. For each entry: `factor = min(deliveryCount, maxAttempts)`, `required = minIdle × factor`. Select it if `idle >= required`, up to `batch-size` entries, remembering `deliveryCount + 1` as its next delivery number.\n4. `XCLAIM key group <me> <minIdle> <ids>` — Redis **re-checks the idle time atomically**, so an entry another consumer touched in the meantime is not stolen. XCLAIM also increments the delivery count.\n5. `handle(record, delivery)` for each claimed entry (counter `groupevent.fulfillment.reclaimed`).\n\n**Backoff is linear**: with defaults `min-idle = 30s`, `max-attempts = 5`, an entry whose first delivery failed waits ≥ 30 s, then ≥ 60 s, ≥ 90 s, ≥ 120 s; the 5th delivery that fails ends in `PROCESSING_FAILED` + DLQ (the reliability doc estimates about 5 minutes worst case). `min-idle` must exceed the longest normal processing time of one entry, otherwise a healthy consumer is robbed of its work.\n\nWhy not `XAUTOCLAIM`? The repository does not record the reason (`docs/engineering-decisions.md` D4). A fact about Redis: XAUTOCLAIM applies one `min-idle` to all entries, while this backoff needs a per-entry threshold based on the delivery count, which requires the XPENDING details anyway.\n\nRecovery is what handles: a dead consumer, a restarted instance (new consumer name, same group), a lost XREADGROUP reply, and transient failures.",
        zh: "`recoverPending()` 在每次轮询开始时运行，处理**任何**消费者的消息：\n1. `XPENDING key group`（汇总）→ pending 总数；同时设置 `groupevent.stream.pending` gauge。为零 → 返回。\n2. `XPENDING key group - + 100`（`pending-scan-size`）→ 每条消息的投递次数和空闲时间。\n3. 对每条消息：`factor = min(deliveryCount, maxAttempts)`，`required = minIdle × factor`。若 `idle >= required` 则选中，最多 `batch-size` 条，并记下 `deliveryCount + 1` 作为下一次投递序号。\n4. `XCLAIM key group <me> <minIdle> <ids>`——Redis 会**原子地重新检查空闲时间**，期间被其他消费者碰过的消息不会被抢走。XCLAIM 还会让投递次数加一。\n5. 对每条认领到的消息调用 `handle(record, delivery)`（计数器 `groupevent.fulfillment.reclaimed`）。\n\n**退避是线性的**：默认 `min-idle = 30s`、`max-attempts = 5` 时，第一次投递失败的消息要等 ≥ 30 秒，然后 ≥ 60 秒、≥ 90 秒、≥ 120 秒；第 5 次投递再失败就以 `PROCESSING_FAILED` + DLQ 结束（可靠性文档估计最坏约 5 分钟）。`min-idle` 必须大于单条消息最长的正常处理时间，否则健康的消费者会被抢走工作。\n\n为什么不用 `XAUTOCLAIM`？仓库没有记录原因（`docs/engineering-decisions.md` D4）。关于 Redis 的事实：XAUTOCLAIM 对所有消息使用同一个 `min-idle`，而这里的退避需要基于投递次数的按消息阈值，这本来就需要 XPENDING 的明细。\n\n恢复流程负责处理：已死的消费者、重启的实例（新消费者名、同一个组）、丢失的 XREADGROUP 回复，以及暂时性故障。",
      },
      solutionMermaid: `sequenceDiagram
  participant C as consumer (any instance)
  participant R as Redis
  C->>R: XPENDING key group (summary)
  R-->>C: total = 3
  C->>R: XPENDING key group - + 100
  R-->>C: [id, owner, idle, deliveries] x3
  Note over C: select idle >= minIdle x min(deliveries, maxAttempts)
  C->>R: XCLAIM key group me minIdle ids
  R-->>C: entries (deliveries + 1, owner = me)
  C->>C: handle(entry, delivery)`,
      sourceRefs: [
        { ref: "m06.consumer-recover", note: { en: "Read the Javadoc first (linear backoff, capped at maxAttempts × minIdle). Lines 200–202 compute the per-entry threshold; line 217 is the XCLAIM with the *base* minIdle — the atomic safety check — while the growing factor is enforced in Java from the XPENDING data.", zh: "先读 Javadoc（线性退避，上限为 maxAttempts × minIdle）。第 200–202 行计算按消息的阈值；第 217 行是使用*基础* minIdle 的 XCLAIM——原子安全检查——而递增的因子由 Java 根据 XPENDING 数据执行。" }, highlight: [189, 196, 200, 201, 202, 203, 217, 218] },
        { ref: "m06.props", note: { en: "The four tuning knobs with their reasoning in Javadoc. The class is mutable on purpose so tests can change values on the running bean (e.g. `setMinIdle(Duration.ZERO)`).", zh: "四个调优参数，Javadoc 中写明了理由。该类有意设计为可变，便于测试修改运行中 Bean 的值（例如 `setMinIdle(Duration.ZERO)`）。" } },
        { ref: "m06.yaml-consumer", note: { en: "Defaults and environment overrides: batch 10, min-idle 30s, max-attempts 5, scan 100, DLQ 10000; poller delay 1000 ms.", zh: "默认值与环境变量覆盖：批量 10、min-idle 30 秒、max-attempts 5、扫描 100、DLQ 10000；轮询延迟 1000 毫秒。" } },
      ],
      testWalkthroughIds: ["wt.m06.dead-consumer", "wt.m06.commit-before-ack", "GroupEventRegistrationRecoveryTests#restartedConsumerRecoversWhatThePreviousInstanceLeftPending", "GroupEventRegistrationRecoveryTests#entryIsNotStolenBeforeItHasBeenIdleForMinIdle", "GroupEventRegistrationRecoveryTests#retryBackoffGrowsWithTheDeliveryCount", "PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce"],
      tradeoffs: [
        { option: { en: "XPENDING + XCLAIM with per-entry linear backoff (project)", zh: "XPENDING + XCLAIM，按消息线性退避（本项目）" }, pros: { en: "Backoff without timers or extra keys; recovery shared by all instances.", zh: "无需定时器或额外 key 的退避；所有实例共享恢复。" }, cons: { en: "Two extra commands per poll when entries are pending; scans only the first 100 pending entries per poll.", zh: "有 pending 时每次轮询多两条命令；每次只扫描前 100 条 pending 消息。" } },
        { option: { en: "XAUTOCLAIM", zh: "XAUTOCLAIM" }, pros: { en: "One command scans and claims with a cursor.", zh: "一条命令用游标扫描并认领。" }, cons: { en: "Single min-idle for all entries: no per-delivery backoff.", zh: "所有消息同一个 min-idle：没有按投递次数的退避。" } },
        { option: { en: "Separate retry queue / delayed sorted set", zh: "单独的重试队列 / 延时有序集合" }, pros: { en: "Exponential or exact retry times.", zh: "可实现指数或精确的重试时间。" }, cons: { en: "More keys and moving parts; must keep it consistent with the PEL.", zh: "更多 key 和组件；必须与 PEL 保持一致。" } },
      ],
      failureScenarios: [
        { stage: { en: "Instance killed after XREADGROUP, before processing", zh: "实例在 XREADGROUP 之后、处理之前被杀" }, whatHappens: { en: "Entries pending under a name that will never return.", zh: "消息挂在一个永远不会回来的名字下。" }, recovery: { en: "Another instance XCLAIMs them after 30 s (lab S05 case B: 30 pending, 30 reclaimed, recovery ≈ 4.4 s with the lab's settings).", zh: "另一个实例在 30 秒后用 XCLAIM 接管（实验 S05 情况 B：30 条 pending、30 条被认领，在实验配置下恢复约 4.4 秒）。" } },
        { stage: { en: "Processing slower than min-idle", zh: "处理时间超过 min-idle" }, whatHappens: { en: "Another consumer may claim and process the same entry concurrently.", zh: "另一个消费者可能认领并并发处理同一条消息。" }, recovery: { en: "Safe because fulfill and compensation are idempotent — but it wastes work; keep min-idle well above one transaction.", zh: "因为 fulfill 和补偿是幂等的，所以安全——但浪费工作；min-idle 要远大于一个事务的耗时。" } },
        { stage: { en: "More than 100 pending entries", zh: "pending 消息超过 100 条" }, whatHappens: { en: "Each poll inspects only the first 100 (oldest ids first) and claims up to 10.", zh: "每次轮询只检查前 100 条（id 最旧的优先），最多认领 10 条。" }, recovery: { en: "Drains over several polls; the pending gauge shows the backlog.", zh: "经过多次轮询逐步消化；pending gauge 显示积压量。" } },
      ],
      recall: [
        { prompt: { en: "With min-idle 30 s and max-attempts 5, how long must an entry with delivery count 3 be idle before it is reclaimed?", zh: "min-idle 30 秒、max-attempts 5 时，投递次数为 3 的消息要空闲多久才会被认领？" }, answer: { en: "30 s × min(3, 5) = 90 s.", zh: "30 秒 × min(3, 5) = 90 秒。" } },
        { prompt: { en: "Why pass min-idle to XCLAIM if Java already filtered by idle time?", zh: "既然 Java 已经按空闲时间过滤，为什么还要给 XCLAIM 传 min-idle？" }, answer: { en: "Time passes between XPENDING and XCLAIM; Redis re-checks atomically so an entry another consumer just touched is not stolen.", zh: "XPENDING 与 XCLAIM 之间有时间差；Redis 原子地重新检查，刚被其他消费者碰过的消息不会被抢走。" } },
        { prompt: { en: "How does a restarted instance recover its predecessor's entries?", zh: "重启的实例如何恢复前任的消息？" }, answer: { en: "It has a new consumer name, but recoverPending scans all pending entries of the group and XCLAIMs any that are idle long enough.", zh: "它有新的消费者名，但 recoverPending 会扫描组内所有 pending 消息，并认领空闲足够久的。" } },
      ],
      quizIds: ["q.m06.rec-backoff", "q.m06.rec-xclaim-race", "q.m06.rec-restart", "q.m06.rec-interview"],
      interviewIds: ["q.m06.rec-interview"],
      spoken: {
        s30: "Every poll starts with recovery: XPENDING finds unacknowledged entries from any consumer, we pick the ones idle longer than min-idle times their delivery count, and XCLAIM them — Redis re-checks idle time so we don't steal live work. That gives linear backoff and recovers crashed or restarted consumers; after five deliveries the entry is failed and dead-lettered.",
        s60: "Recovery is a few lines but it's the safety net. On each poll we run an XPENDING summary — that also feeds a pending gauge — and if anything is pending, an extended XPENDING for up to a hundred entries with idle time and delivery count. The required idle is min-idle times the delivery count, capped at max attempts, so retries space out: thirty seconds, sixty, ninety, a hundred and twenty. We XCLAIM the selected ids with the base min-idle, which Redis checks atomically. That covers a dead consumer, a restart with a new consumer name, a lost read reply and transient database failures. We don't use XAUTOCLAIM; the repo doesn't record why, but it only supports one idle threshold for everything.",
        s120: "Think about three failures: a consumer that crashes after reading, a lost XREADGROUP reply, and Postgres being down. In all three the entry sits in the PEL. Our consumer names are random per process, so we can't just re-read our own pending list — recovery must work across consumers. recoverPending runs before reading new entries. It does XPENDING to get the count, then the extended form with a scan size of a hundred to get each entry's idle time and delivery count. For each, required idle is min-idle times min of delivery count and max attempts — with defaults that's thirty, sixty, ninety, a hundred-twenty seconds — so a database outage doesn't burn through attempts in seconds. We XCLAIM up to the batch size, passing the base min-idle so Redis atomically refuses entries someone else just touched; XCLAIM bumps the delivery count, and we pass the expected delivery number into handle. The infrastructure path then retries while delivery is below max attempts, and at the limit writes PROCESSING_FAILED, dead-letters and compensates. The trade-off is that min-idle must exceed normal processing time; if processing were slower, two consumers could run the same entry — still correct because fulfill and compensation are idempotent, just wasteful. Tests cover a dead consumer, a restart, not stealing before min-idle and the growing backoff, and lab S05 shows thirty stuck entries reclaimed and confirmed exactly once.",
      },
      summary: {
        keyPoints: [
          { en: "Recovery scans the whole group's PEL, not one consumer's.", zh: "恢复扫描整个组的 PEL，而不是单个消费者的。" },
          { en: "Required idle = minIdle × min(deliveries, maxAttempts): linear backoff.", zh: "所需空闲时间 = minIdle × min(投递次数, maxAttempts)：线性退避。" },
          { en: "XCLAIM re-checks idle atomically and increments deliveries.", zh: "XCLAIM 原子地重新检查空闲时间并增加投递次数。" },
          { en: "min-idle > longest normal processing time.", zh: "min-idle > 最长正常处理时间。" },
        ],
        misconceptions: [
          { en: "\"A restarted consumer re-reads its own pending entries.\" — Names are random per process; recovery is group-wide.", zh: "“重启的消费者会重读自己的 pending 消息。”——名字每个进程随机；恢复是整个组范围的。" },
          { en: "\"XCLAIM guarantees no duplicate processing.\" — It reduces it; idempotency guarantees correctness.", zh: "“XCLAIM 保证不会重复处理。”——它只是减少重复；正确性靠幂等保证。" },
        ],
      },
      glossary: ["g.m06-xclaim", "g.m06-pel"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S05"],
    },

    // ------------------------------------------------------------------ m06-dead-letters
    {
      id: "m06-dead-letters",
      moduleId: "m06",
      order: 50,
      title: { en: "Dead letters: when to stop retrying, and what to keep", zh: "死信：何时停止重试，保留什么" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m06-pending-recovery"],
      goals: ["capstone", "l4", "l5"],
      businessProblem: {
        en: "Some entries will never succeed: a record with a garbage event id, or one that keeps failing for an unknown reason. Retrying them forever fills the PEL, wastes work every poll and hides real problems. But giving up must still leave the user with an honest answer, the seat returned, and enough evidence for an engineer — without leaking personal data.",
        zh: "有些消息永远不会成功：活动 id 是乱码的记录，或者因未知原因不断失败的记录。无限重试会塞满 PEL、每次轮询都浪费工作，并掩盖真实问题。但放弃时仍必须给用户一个诚实的答复、归还座位，并为工程师留下足够的证据——同时不泄露个人数据。",
      },
      prerequisiteKnowledge: { en: "Pending recovery and delivery counts; the compensate-and-ack script.", zh: "pending 恢复与投递次数；补偿并确认脚本。" },
      naive: {
        explanation: {
          en: "After N failures just XACK and log the full exception and payload.",
          zh: "失败 N 次后直接 XACK，并在日志中记录完整的异常和消息内容。",
        },
      },
      failure: {
        explanation: {
          en: "The user stays \"QUEUED\" forever (or sees nothing), the Redis seat leaks because nobody compensated, and the logs now contain raw token subjects and possibly JDBC URLs or passwords from exception messages.",
          zh: "用户永远停在“QUEUED”（或什么也看不到），Redis 座位因无人补偿而泄漏，日志中还留下原始 token subject，以及异常消息中可能包含的 JDBC URL 或密码。",
        },
      },
      solution: {
        en: "Two dead-letter paths, both into the stream `groupevent:registrations:dlq` (`XADD ... MAXLEN 10000`):\n\n**1. Retries exhausted** (`handleInfrastructureFailure` at `delivery >= maxAttempts`) → `fail(..., PROCESSING_FAILED, attempts, errorClass, deadLetter = true)`:\n   1. `recordFailure` → a durable FAILED row with reason `PROCESSING_FAILED` (or `ALREADY_ACTIVE` → just acknowledge: it was a duplicate after all).\n   2. `deadLetter` → DLQ entry with `streamEntryId`, `eventId`, `subjectFingerprint` (first 12 hex chars of SHA-256 of the subject, never the subject), `attempts`, `lastErrorClass` (class name only), `reason`, `deadLetteredAt`.\n   3. `releaseAndAcknowledge` → seat returned and entry acknowledged in one script.\n   If any of these throws (database still down), the entry **stays pending** — \"nothing may be acknowledged before the durable FAILED record exists\".\n\n**2. Malformed entry** (`quarantineMalformed`): no event or subject to record, so DLQ entry `{streamEntryId, attempts, reason: MALFORMED_ENTRY, deadLetteredAt}` and XACK.\n\nThe user's status becomes `FAILED` with `reason: PROCESSING_FAILED`; the frontend shows a neutral \"couldn't complete\" and may join again (FAILED is not an active status). Logs and the DLQ never contain the raw subject or exception text (tests check both).\n\n**What does not exist:** no replay endpoint for this registration DLQ in activity-service — the DLQ is evidence for an operator. (The lab's dead-letter replay endpoints in Module 13/14 concern the Kafka pipelines.) Also note a small window: the DLQ `XADD` happens before the compensate-and-ack script; a crash between them leaves the entry pending, and the retry would write a second DLQ record for the same entry.",
        zh: "两条死信路径，都写入 Stream `groupevent:registrations:dlq`（`XADD ... MAXLEN 10000`）：\n\n**1. 重试耗尽**（`handleInfrastructureFailure` 在 `delivery >= maxAttempts` 时）→ `fail(..., PROCESSING_FAILED, attempts, errorClass, deadLetter = true)`：\n   1. `recordFailure` → 一条持久的 FAILED 行，原因 `PROCESSING_FAILED`（或返回 `ALREADY_ACTIVE` → 只确认：说到底它是个重复）。\n   2. `deadLetter` → DLQ 消息，含 `streamEntryId`、`eventId`、`subjectFingerprint`（subject 的 SHA-256 前 12 个十六进制字符，绝不是 subject 本身）、`attempts`、`lastErrorClass`（仅类名）、`reason`、`deadLetteredAt`。\n   3. `releaseAndAcknowledge` → 在一个脚本中归还座位并确认消息。\n   如果其中任何一步抛异常（数据库仍宕机），消息**保持 pending**——“在持久的 FAILED 记录存在之前，什么都不能确认”。\n\n**2. 格式错误的消息**（`quarantineMalformed`）：没有活动或 subject 可记录，所以写 DLQ 消息 `{streamEntryId, attempts, reason: MALFORMED_ENTRY, deadLetteredAt}` 并 XACK。\n\n用户状态变为 `FAILED`，`reason: PROCESSING_FAILED`；前端显示中性的“无法完成”，用户可以再次报名（FAILED 不是活跃状态）。日志和 DLQ 永远不包含原始 subject 或异常文本（测试检查了两者）。\n\n**不存在的东西**：activity-service 中没有针对这个报名 DLQ 的重放接口——DLQ 是给运维人员的证据。（模块 13/14 中实验室的死信重放接口针对的是 Kafka 管道。）还要注意一个小窗口：DLQ 的 `XADD` 发生在补偿并确认脚本之前；两者之间崩溃会让消息保持 pending，重试时会为同一条消息再写一条 DLQ 记录。",
      },
      sourceRefs: [
        { ref: "m06.consumer-fail", note: { en: "Order: durable FAILED record → (optional) dead letter → atomic compensate + ack → metrics → meta refresh for status-related reasons. `ALREADY_ACTIVE` short-circuits to a plain acknowledge.", zh: "顺序：持久的 FAILED 记录 → （可选）死信 → 原子补偿 + 确认 → 指标 → 与状态相关的原因时刷新元数据。`ALREADY_ACTIVE` 直接走普通确认。" } },
        { ref: "m06.consumer-infra", note: { en: "Below the limit: count a retry and return (no ack). At the limit: try to finalize; if finalizing throws, log and keep the entry pending.", zh: "未达上限：计一次重试并返回（不确认）。达到上限：尝试结束；若结束过程抛异常，记录日志并保持 pending。" } },
        { ref: "m06.consumer-quarantine", note: { en: "A malformed entry carries no trustworthy data, so only its id and the attempt count are kept. If even the DLQ write fails, the entry stays pending.", zh: "格式错误的消息不含可信数据，因此只保留其 id 和尝试次数。即使 DLQ 写入失败，消息也保持 pending。" } },
        { ref: "m06.consumer-dead-letter", note: { en: "The DLQ record shape. Every value is a low-sensitivity string; the subject is only a fingerprint.", zh: "DLQ 记录的结构。每个值都是低敏感度字符串；subject 只是一个指纹。" } },
      ],
      testWalkthroughIds: ["wt.m06.retries-exhausted", "wt.m06.exhausted-db-down", "GroupEventRegistrationRecoveryTests#malformedEntryIsDeadLetteredAndNeverBlocksValidOnes", "GroupEventRegistrationRecoveryTests#logsNeverContainTheRawSubjectOrExceptionText"],
      tradeoffs: [
        { option: { en: "Bounded retries + DLQ + FAILED row (project)", zh: "有界重试 + DLQ + FAILED 行（本项目）" }, pros: { en: "User gets an answer, seat returned, evidence kept, PEL stays small.", zh: "用户得到答复、座位归还、证据保留、PEL 保持精简。" }, cons: { en: "A persistent failure that breaks fulfill but not the FAILED write (or an intermittent one) ends in FAILED after five deliveries and the user must join again; no automatic replay. (During a complete PostgreSQL outage the FAILED write fails too, so entries simply stay pending and are confirmed when the database returns — `handle` always tries `fulfill` first.)", zh: "如果持续性故障让 fulfill 失败但 FAILED 写入仍能成功（或故障时有时无），五次投递后会以 FAILED 结束，用户必须重新报名；没有自动重放。（PostgreSQL 完全宕机时 FAILED 写入也会失败，消息只会保持 pending，数据库恢复后被确认——`handle` 总是先尝试 `fulfill`。）" } },
        { option: { en: "Retry forever", zh: "无限重试" }, pros: { en: "Nothing is ever failed by infrastructure.", zh: "基础设施问题永远不会导致失败。" }, cons: { en: "Poison entries never leave; users wait indefinitely.", zh: "有毒消息永远不离开；用户无限等待。" } },
      ],
      failureScenarios: [
        { stage: { en: "Retries exhausted while PostgreSQL is still down", zh: "重试耗尽时 PostgreSQL 仍宕机" }, whatHappens: { en: "recordFailure throws → nothing acknowledged, no DLQ record, seat still held.", zh: "recordFailure 抛异常 → 不确认、无 DLQ 记录、座位仍被占用。" }, recovery: { en: "Next eligible poll retries the finalization; succeeds once the DB returns (`exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`).", zh: "下一次符合条件的轮询重试结束流程；数据库恢复后成功（`exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`）。" } },
        { stage: { en: "Crash after DLQ XADD, before compensate-and-ack", zh: "DLQ XADD 之后、补偿并确认之前崩溃" }, whatHappens: { en: "FAILED row and DLQ record exist; entry still pending; seat held.", zh: "FAILED 行和 DLQ 记录存在；消息仍 pending；座位仍被占用。" }, recovery: { en: "Redelivery repeats recordFailure (refresh), writes a second DLQ record, then compensates once (XACK token).", zh: "重新投递时重复 recordFailure（刷新），再写一条 DLQ 记录，然后补偿一次（XACK 令牌）。" } },
      ],
      recall: [
        { prompt: { en: "List the DLQ fields for a retries-exhausted entry.", zh: "列出重试耗尽消息的 DLQ 字段。" }, answer: { en: "streamEntryId, eventId, subjectFingerprint, attempts, lastErrorClass, reason (PROCESSING_FAILED), deadLetteredAt.", zh: "streamEntryId、eventId、subjectFingerprint、attempts、lastErrorClass、reason（PROCESSING_FAILED）、deadLetteredAt。" } },
        { prompt: { en: "What happens when the entry is exhausted but the FAILED row cannot be written?", zh: "消息重试耗尽但 FAILED 行无法写入时会怎样？" }, answer: { en: "Nothing is acknowledged or compensated; it stays pending and is finalized on a later poll.", zh: "不确认也不补偿；消息保持 pending，在之后的轮询中结束。" } },
      ],
      quizIds: ["q.m06.dlq-fields", "q.m06.dlq-db-down", "q.m06.dlq-malformed", "q.m06.dlq-interview"],
      interviewIds: ["q.m06.dlq-interview"],
      spoken: {
        s30: "After five deliveries an entry that keeps failing for infrastructure reasons is finalized: we write a FAILED row with reason PROCESSING_FAILED, add a record to a dead-letter stream with only a subject fingerprint and the error class, and run the compensate-and-ack script. If even the FAILED row can't be written, we keep the entry pending. Malformed entries are dead-lettered immediately.",
        s60: "Dead-lettering has to do three jobs: give the user an honest answer, return the seat, and leave evidence. So at max attempts the consumer first writes a durable FAILED row with reason PROCESSING_FAILED, then XADDs to groupevent:registrations:dlq with the entry id, event id, a twelve-character SHA-256 fingerprint of the subject, attempts, the exception class name and a timestamp, and then runs the atomic compensate-and-ack. The rule is nothing is acknowledged before the durable record exists, so if Postgres is still down the entry just stays pending. Malformed entries can never succeed, so they're quarantined right away. The status endpoint then reports FAILED and the user can try again.",
        s120: "I separate poison from transient failures. Malformed entries — no valid event id or subject — are dead-lettered and acknowledged immediately, keeping only the stream entry id and attempt count. Infrastructure failures are retried with linear backoff, and on the fifth delivery we finalize. Finalizing is ordered for safety: first recordFailure writes or refreshes a FAILED row with PROCESSING_FAILED — if an active registration exists instead, it was a duplicate and we just ack. Then the DLQ record: entry id, event id, subject fingerprint, attempts, last error class, reason and timestamp — never the raw subject or exception message, and tests check logs and the DLQ for that. Then one Lua script acknowledges and releases the seat. If any step throws, the entry stays pending and we try again later, so nothing is lost. Honest limits: a failure that keeps breaking fulfill while Postgres still accepts the FAILED write ends as FAILED after about five minutes and the user must rejoin — during a full Postgres outage entries just wait and get confirmed later; there's no replay tool for this DLQ; and a crash between the DLQ write and the compensation could produce a duplicate DLQ record.",
      },
      summary: {
        keyPoints: [
          { en: "Two DLQ paths: retries exhausted (PROCESSING_FAILED) and malformed (MALFORMED_ENTRY).", zh: "两条 DLQ 路径：重试耗尽（PROCESSING_FAILED）和格式错误（MALFORMED_ENTRY）。" },
          { en: "Order: FAILED row → DLQ record → compensate + ack; failure anywhere keeps the entry pending.", zh: "顺序：FAILED 行 → DLQ 记录 → 补偿 + 确认；任何一步失败都保持 pending。" },
          { en: "No raw subjects or exception text in logs or the DLQ.", zh: "日志与 DLQ 中没有原始 subject 或异常文本。" },
        ],
        misconceptions: [
          { en: "\"Dead-lettering means acknowledging and forgetting.\" — The user gets FAILED, the seat comes back, evidence is kept.", zh: "“进入死信就是确认后遗忘。”——用户得到 FAILED，座位被归还，证据被保留。" },
        ],
      },
      glossary: ["g.m06-dead-letter"],
      playgrounds: ["c-stream-recovery"],
    },

    // ------------------------------------------------------------------ m06-status-polling
    {
      id: "m06-status-polling",
      moduleId: "m06",
      order: 60,
      title: { en: "Registration status polling: the client side of async fulfillment", zh: "报名状态轮询：异步履约的客户端一侧" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m06-consumer-loop"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "After `202 QUEUED`, the user is waiting for \"registered\" or \"sorry\". The browser must find out reasonably fast, must not hammer the API during a flash sale (thousands of tabs polling), must survive a refresh or a lost response, and must never show \"registered\" before the backend says so.",
        zh: "收到 `202 QUEUED` 后，用户在等“已报名”或“抱歉”。浏览器必须相当快地得知结果，不能在抢票时猛击 API（成千上万个标签页在轮询），必须能扛过刷新或丢失的响应，而且在后端确认之前绝不能显示“已报名”。",
      },
      prerequisiteKnowledge: { en: "The consumer loop and the registration states; basic React/TypeScript reading.", zh: "消费者循环与报名状态；能读懂基础的 React/TypeScript。" },
      naive: {
        explanation: {
          en: "Poll every 200 ms until a terminal answer, show \"You're registered!\" optimistically on 202, and treat a 503 or timeout as \"failed\".",
          zh: "每 200 毫秒轮询直到得到终态，收到 202 时乐观地显示“你已报名！”，把 503 或超时当作“失败”。",
        },
      },
      failure: {
        explanation: {
          en: "Thousands of tabs × 5 requests/s is a self-inflicted DDoS on exactly the service that is busiest. The optimistic message is false whenever fulfillment fails (cancelled event, drift). Treating 503 as failure is false when the admission did execute (Module 07), so the user retries a join they already hold — or gives up a seat they hold.",
          zh: "成千上万个标签页 × 每秒 5 次请求，正是对最忙服务的自我 DDoS。只要履约失败（活动取消、数据漂移），乐观提示就是错的。当准入实际已执行时（模块 07），把 503 当失败也是错的，用户会重试一个已经占有的报名——或者放弃一个已经占有的座位。",
        },
      },
      solution: {
        en: "**Server side — `GET /api/group-events/{id}/registrations/me`** (`getMyRegistrationStatus`), identity only from the JWT subject. Resolution order:\n1. Event missing → 404 `EVENT_NOT_FOUND`.\n2. Active row in PostgreSQL → its status (`CONFIRMED`, `PENDING`, `REVIEW`, `WAITLISTED`) with the registration. (In the current code a PENDING row is never committed — it becomes CONFIRMED or is rolled back in one transaction — so readers in practice see CONFIRMED.)\n3. Subject in the Redis admitted set → `QUEUED` (Redis down here → 503 `REDIS_ADMISSION_UNAVAILABLE` **without** an `outcome`, because a read changes nothing).\n4. Latest row is FAILED → `FAILED` + `reason`.\n5. Otherwise `NOT_REGISTERED`.\nConfirmed registrations stay readable when Redis is down (step 2 never touches Redis).\n\n**Client side — `pollSchedule.ts` + `registrationMachine.ts`:**\n- Polling only while the registration is *processing*; first read after **1.0 s**, then waits of **1.5, 2.0 … 4.5 s**, then **5.0 s** repeated; a **60 s** budget of *visible* time (paused while the tab is hidden); the final read when the budget ends. If every read were instant that is about 16 reads per minute at most, instead of 300.\n- **Three consecutive failed reads** → `unknown` (`POLL_FAILURE_LIMIT = 3`); a still-QUEUED final read → \"processing-delayed\", never failure.\n- After an uncertain join (503/timeout/network) the join is **never repeated automatically**; one recovery read after `RECOVERY_DELAY_MS = 2000`.\n- `202 QUEUED` maps to *processing*, never *registered*; `WAITLISTED` only when the backend says so.",
        zh: "**服务端——`GET /api/group-events/{id}/registrations/me`**（`getMyRegistrationStatus`），身份只来自 JWT subject。判定顺序：\n1. 活动不存在 → 404 `EVENT_NOT_FOUND`。\n2. PostgreSQL 中有活跃行 → 返回其状态（`CONFIRMED`、`PENDING`、`REVIEW`、`WAITLISTED`）及报名信息。（在当前代码中 PENDING 行从不会被提交——它在同一事务中变成 CONFIRMED 或被回滚——所以读者实际看到的是 CONFIRMED。）\n3. subject 在 Redis 已准入集合中 → `QUEUED`（此时 Redis 宕机 → 503 `REDIS_ADMISSION_UNAVAILABLE`，**不带** `outcome`，因为读取不改变任何东西）。\n4. 最新一行是 FAILED → `FAILED` + `reason`。\n5. 否则 `NOT_REGISTERED`。\nRedis 宕机时已确认的报名仍可读（第 2 步不碰 Redis）。\n\n**客户端——`pollSchedule.ts` + `registrationMachine.ts`：**\n- 只在报名*处理中*时轮询；**1.0 秒**后第一次读取，然后等待 **1.5、2.0 … 4.5 秒**，之后重复 **5.0 秒**；**60 秒**的*可见*时间预算（标签页隐藏时暂停）；预算结束时做最后一次读取。如果每次读取瞬间完成，每分钟最多约 16 次读取，而不是 300 次。\n- **连续三次读取失败** → `unknown`（`POLL_FAILURE_LIMIT = 3`）；最后一次读取仍为 QUEUED → “处理延迟”，绝不是失败。\n- 不确定的报名（503/超时/网络）**绝不自动重复报名**；在 `RECOVERY_DELAY_MS = 2000` 后做一次恢复读取。\n- `202 QUEUED` 映射为*处理中*，绝不是*已报名*；只有后端返回 `WAITLISTED` 时才显示候补。",
      },
      solutionMermaid: `flowchart TD
  A{event exists?} -->|no| N404[404 EVENT_NOT_FOUND]
  A -->|yes| B{active row in PostgreSQL?}
  B -->|yes| C[CONFIRMED / PENDING / REVIEW / WAITLISTED + registration]
  B -->|no| D{SISMEMBER admitted?}
  D -->|Redis down| E[503 REDIS_ADMISSION_UNAVAILABLE, no outcome]
  D -->|yes| Q[QUEUED]
  D -->|no| F{latest row FAILED?}
  F -->|yes| FA[FAILED + reason]
  F -->|no| NR[NOT_REGISTERED]`,
      sourceRefs: [
        { ref: "m06.status-service", note: { en: "The five-step resolution. PostgreSQL first: an authoritative answer never depends on Redis. `forRead` builds a 503 exception with a null outcome.", zh: "五步判定。PostgreSQL 优先：权威答案从不依赖 Redis。`forRead` 构建 outcome 为 null 的 503 异常。" }, highlight: [232, 236, 239, 244, 248, 252, 255, 259] },
        { ref: "m06.status-dto", note: { en: "The response contract: `status`, `registration` (null unless active), and `reason` only for FAILED (`@JsonInclude(NON_NULL)`), so older statuses keep their exact shape.", zh: "响应契约：`status`、`registration`（非活跃时为 null），以及只在 FAILED 时出现的 `reason`（`@JsonInclude(NON_NULL)`），其他状态保持原有结构。" } },
        { ref: "m06.poll-schedule", note: { en: "Pure functions: `pollDelayMs(index)` and `nextPollStep(index, visibleElapsedMs)`; the last step is shortened to end exactly at the 60 s budget and marked final.", zh: "纯函数：`pollDelayMs(index)` 和 `nextPollStep(index, visibleElapsedMs)`；最后一步被缩短，恰好在 60 秒预算处结束并标记为最后一次。" } },
        { ref: "m06.machine-limits", note: { en: "One automatic recovery read 2 s after an uncertain outcome; three consecutive polling failures end in `unknown`.", zh: "不确定结果后 2 秒做一次自动恢复读取；连续三次轮询失败以 `unknown` 结束。" } },
      ],
      testWalkthroughIds: ["wt.m06.status-queued-confirmed", "pollSchedule.test.ts#reads at 1.0 s, then waits 1.5 to 4.5 s in half-second steps, then 5.0 s", "pollSchedule.test.ts#the whole run is 60 s of visible time", "registrationMachine.test.ts#three consecutive failed reads end in unknown with processing as last known", "registrationMachine.test.ts#202 QUEUED is processing, never registered", "GroupEventRedisUnavailableControllerTests#statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable"],
      tradeoffs: [
        { option: { en: "Bounded growing-interval polling (project)", zh: "有界、间隔递增的轮询（本项目）" }, pros: { en: "Simple HTTP, cache-free, survives refreshes (state is re-read), bounded load.", zh: "简单的 HTTP、无缓存、能扛过刷新（状态会被重新读取）、负载有界。" }, cons: { en: "Up to seconds of extra latency; still N requests per waiting user.", zh: "最多多出几秒延迟；每个等待用户仍有 N 次请求。" } },
        { option: { en: "Server push (WebSocket/SSE)", zh: "服务端推送（WebSocket/SSE）" }, pros: { en: "Instant notification, no polling load.", zh: "即时通知，无轮询负载。" }, cons: { en: "Connection state per user, harder with multiple instances; product requirements exclude WebSocket presence.", zh: "每个用户的连接状态，多实例下更难；产品需求排除了 WebSocket。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis down while a confirmed user checks status", zh: "已确认用户查询状态时 Redis 宕机" }, whatHappens: { en: "Step 2 answers CONFIRMED from PostgreSQL.", zh: "第 2 步从 PostgreSQL 返回 CONFIRMED。" }, recovery: { en: "No impact (`statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable`).", zh: "无影响（`statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable`）。" } },
        { stage: { en: "Redis down while a queued user checks status", zh: "排队用户查询状态时 Redis 宕机" }, whatHappens: { en: "503 without outcome.", zh: "503，不带 outcome。" }, recovery: { en: "The frontend counts a failed read; after three it shows unknown with a manual check.", zh: "前端计为一次读取失败；三次后显示 unknown 并提供手动检查。" } },
        { stage: { en: "Consumer far behind (backlog)", zh: "消费者严重落后（积压）" }, whatHappens: { en: "Status stays QUEUED past the 60 s budget.", zh: "超过 60 秒预算状态仍是 QUEUED。" }, recovery: { en: "\"processing-delayed\", never failure; the user can check again.", zh: "“处理延迟”，绝不是失败；用户可以再次检查。" } },
      ],
      recall: [
        { prompt: { en: "In what order does the status endpoint consult its sources?", zh: "状态接口按什么顺序查询数据源？" }, answer: { en: "Event exists → active PostgreSQL row → Redis admitted set (QUEUED) → latest FAILED row → NOT_REGISTERED.", zh: "活动是否存在 → PostgreSQL 活跃行 → Redis 已准入集合（QUEUED）→ 最新 FAILED 行 → NOT_REGISTERED。" } },
        { prompt: { en: "Describe the frontend poll schedule.", zh: "描述前端的轮询计划。" }, answer: { en: "First read at 1.0 s, then 1.5 to 4.5 s in 0.5 s steps, then 5 s; 60 s visible budget, paused when hidden; three consecutive failures → unknown.", zh: "1.0 秒首次读取，然后以 0.5 秒步长从 1.5 到 4.5 秒，之后 5 秒；60 秒可见预算，隐藏时暂停；连续三次失败 → unknown。" } },
      ],
      quizIds: ["q.m06.poll-schedule", "q.m06.poll-status-order", "q.m06.poll-read-503", "q.m06.poll-interview"],
      interviewIds: ["q.m06.poll-interview"],
      spoken: {
        s30: "After a 202, the frontend polls the status endpoint with a growing interval — one second, then one and a half up to five — for at most sixty seconds of visible time. The backend answers from Postgres first, then the Redis admitted set for QUEUED, then a FAILED row with a reason. The UI never shows registered until the backend says CONFIRMED.",
        s60: "The status endpoint resolves in a fixed order: does the event exist; is there an active row in Postgres — that's CONFIRMED; is the subject in the Redis admitted set — that's QUEUED; is the latest row FAILED — then FAILED with a reason; otherwise NOT_REGISTERED. Confirmed users never depend on Redis. On the client, polling only happens while processing: first read after one second, then 1.5, 2, up to 4.5, then every five seconds, with a sixty-second visible budget that pauses in hidden tabs. Three failed reads in a row mean unknown, and a join is never retried automatically — after an uncertain join we do one status read two seconds later.",
        s120: "Async fulfillment moves complexity to the client, so the contract matters. Server side, getMyRegistrationStatus uses only the token subject and checks, in order: event exists, else 404; active Postgres row — CONFIRMED, PENDING, REVIEW or WAITLISTED with the registration; Redis SISMEMBER — QUEUED; latest row FAILED — FAILED plus a machine-readable reason; else NOT_REGISTERED. Two subtle points: confirmed registrations are answered without touching Redis, so a Redis outage doesn't hide them; and if Redis fails on the QUEUED check, we return 503 without an outcome field, because a read can't have changed anything. Client side, the poll schedule is a pure function — 1 second, then 1.5 to 4.5 in half-second steps, then 5 — bounded by sixty seconds of visible time, so a flash sale doesn't turn into a polling storm. Three consecutive failed reads produce unknown, a final still-queued read produces processing-delayed rather than failure, 202 is shown as processing, and the join itself is never auto-retried; an uncertain join gets one recovery read after two seconds. Both sides are tested — controller tests for each status and Vitest tests for the schedule and the state machine.",
      },
      summary: {
        keyPoints: [
          { en: "Status order: event → PostgreSQL active row → Redis QUEUED → FAILED + reason → NOT_REGISTERED.", zh: "状态顺序：活动 → PostgreSQL 活跃行 → Redis QUEUED → FAILED + 原因 → NOT_REGISTERED。" },
          { en: "Read-side 503 has no outcome; confirmed answers never need Redis.", zh: "读取侧 503 没有 outcome；已确认的答案从不需要 Redis。" },
          { en: "Bounded polling: 1 s, 1.5…4.5 s, 5 s; 60 s visible budget; 3 failures → unknown.", zh: "有界轮询：1 秒、1.5…4.5 秒、5 秒；60 秒可见预算；3 次失败 → unknown。" },
          { en: "Never optimistic, never auto-retry a join.", zh: "绝不乐观显示，绝不自动重试报名。" },
        ],
        misconceptions: [
          { en: "\"QUEUED is a waitlist.\" — It is a technical processing state; WAITLISTED is shown only when the backend reports it.", zh: "“QUEUED 就是候补。”——它是技术上的处理状态；只有后端报告 WAITLISTED 时才显示候补。" },
        ],
      },
      glossary: ["g.m06-at-least-once"],
      playgrounds: ["c-stream-recovery"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m06.cancelled-compensated",
      testId: "GroupEventRegistrationConsumerTests#cancelledEventIsFailedCompensatedAndAcknowledged",
      kind: "integration",
      guarantee: { en: "An entry for an event cancelled after admission ends as FAILED/CANCELLED, its Redis seat and membership are returned, the entry is acknowledged, and the stale meta is refreshed so the next join is refused at the edge.", zh: "准入后被取消的活动的消息，最终为 FAILED/CANCELLED，其 Redis 座位与成员资格被归还，消息被确认，过期的元数据被刷新，下一次报名在边缘即被拒绝。" },
      withoutImplementation: { en: "The test's Javadoc records the old defect: the exception aborted the poll, the entry stayed pending forever, the user stayed admitted and the seat leaked.", zh: "测试的 Javadoc 记录了旧缺陷：异常中止了轮询，消息永远 pending，用户一直被准入，座位泄漏。" },
      whyNecessary: { en: "It proves the full permanent-failure path across both stores in one scenario.", zh: "它在一个场景中证明了横跨两个存储的完整永久失败路径。" },
      realDeps: { en: "Real PostgreSQL, real Redis, real consumer, fulfillment service and scripts.", zh: "真实 PostgreSQL、真实 Redis、真实消费者、履约服务与脚本。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder (base class). The scheduled poller is disabled; the test calls pollOnce.", zh: "TrailCatalogClient、JwtDecoder（基类）。定时轮询器被禁用；测试调用 pollOnce。" },
      dataSetup: { en: "An event with 12 seats; `UPDATE group_events SET status = 'CANCELLED'` directly in SQL so the Redis meta is stale; user-a is admitted (counter 11).", zh: "一个 12 座的活动；直接用 SQL `UPDATE group_events SET status = 'CANCELLED'`，使 Redis 元数据过期；user-a 被准入（计数器 11）。" },
      operation: { en: "`consumer.pollOnce()`.", zh: "`consumer.pollOnce()`。" },
      assertions: { en: "No exception; counter back to 12; user-a not a member; seats_taken 0; row status FAILED with failure_reason CANCELLED; 0 pending; a new admit for user-b returns CANCELLED.", zh: "不抛异常；计数器回到 12；user-a 不是成员；seats_taken 为 0；行状态 FAILED，failure_reason 为 CANCELLED；pending 为 0；user-b 的新准入返回 CANCELLED。" },
      whyAssertionsProve: { en: "Each assertion checks one step of `fail`: durable record, compensation, acknowledgement, meta refresh.", zh: "每个断言检查 `fail` 的一个步骤：持久记录、补偿、确认、元数据刷新。" },
      wouldFailIf: { en: "Permanent exceptions were treated as infrastructure (entry left pending), compensation ran before the FAILED row, or refreshMetaQuietly were removed.", zh: "永久异常被当作基础设施错误（消息保持 pending）、补偿先于 FAILED 行执行，或删除了 refreshMetaQuietly。" },
      doesNotProve: { en: "Concurrency between many such entries (see `GroupEventRegistrationConcurrencyTests#everyAdmittedUserOfACancelledEventEndsFailedAndNoSeatLeaks`).", zh: "多条此类消息之间的并发（见 `GroupEventRegistrationConcurrencyTests#everyAdmittedUserOfACancelledEventEndsFailedAndNoSeatLeaks`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConsumerTests#cancelledEventIsFailedCompensatedAndAcknowledged",
      interviewAngle: { en: "A story: \"we had a test asserting a bug; we replaced it with the invariant\" — shows test-driven correction.", zh: "一个故事：“我们曾有测试在断言一个 bug；我们把它换成了断言不变量”——展示测试驱动的修正。" },
      steps: [
        { label: { en: "Stale meta", zh: "过期元数据" }, detail: { en: "Postgres CANCELLED, Redis meta still OPEN → admission succeeds.", zh: "Postgres 为 CANCELLED，Redis 元数据仍为 OPEN → 准入成功。" }, expectedState: { en: "seats 11, admitted {user-a}, 1 entry", zh: "座位 11，已准入 {user-a}，1 条消息" } },
        { label: { en: "fulfill", zh: "fulfill" }, detail: { en: "tryReserveSeat 0 → rollback → CANCELLED exception.", zh: "tryReserveSeat 0 → 回滚 → CANCELLED 异常。" } },
        { label: { en: "fail", zh: "fail" }, detail: { en: "FAILED/CANCELLED row → release-and-ack (XACK 1, SREM 1, INCR) → meta refresh.", zh: "FAILED/CANCELLED 行 → release-and-ack（XACK 1、SREM 1、INCR）→ 刷新元数据。" }, expectedState: { en: "seats 12, admitted {}, 0 pending, meta CANCELLED", zh: "座位 12，已准入 {}，pending 0，元数据 CANCELLED" } },
      ],
      productionRefs: ["m06.consumer-resolve", "m06.consumer-fail", "m05.release-ack-lua"],
      prereqLessons: ["m06-consumer-loop"],
    },
    {
      id: "wt.m06.dead-consumer",
      testId: "GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed",
      kind: "fault-injection",
      guarantee: { en: "An entry delivered to a consumer that never processes it is reclaimed by another consumer and confirmed.", zh: "投递给一个从不处理它的消费者的消息，会被另一个消费者认领并确认。" },
      withoutImplementation: { en: "Without recoverPending, `XREADGROUP >` never returns that entry again; the user stays QUEUED forever and the seat is held.", zh: "没有 recoverPending 时，`XREADGROUP >` 再也不会返回那条消息；用户永远 QUEUED，座位被占用。" },
      whyNecessary: { en: "Crashes after a read are the main reason the PEL exists.", zh: "读取后崩溃正是 PEL 存在的主要原因。" },
      realDeps: { en: "Real Redis stream and group, PostgreSQL, consumer.", zh: "真实 Redis Stream 与组、PostgreSQL、消费者。" },
      mockedDeps: { en: "RegistrationFulfillmentService is a Mockito spy that calls the real method here.", zh: "RegistrationFulfillmentService 是 Mockito spy，这里调用真实方法。" },
      dataSetup: { en: "Join user-a; `deliverToDeadConsumer()` runs XREADGROUP as consumer \"dead-consumer\" and never acknowledges; min-idle is 0.", zh: "user-a 报名；`deliverToDeadConsumer()` 以消费者 “dead-consumer” 执行 XREADGROUP 且永不确认；min-idle 为 0。" },
      operation: { en: "The real consumer's `pollOnce()`.", zh: "真实消费者的 `pollOnce()`。" },
      assertions: { en: "Before: 1 pending, 0 CONFIRMED. After: 1 CONFIRMED, counter capacity−1, admitted size 1, 0 pending.", zh: "之前：pending 1、CONFIRMED 0。之后：CONFIRMED 1、计数器为容量−1、已准入数量 1、pending 0。" },
      whyAssertionsProve: { en: "The entry could only be confirmed via XCLAIM: `>` would not redeliver it.", zh: "只有通过 XCLAIM 才能确认这条消息：`>` 不会重新投递它。" },
      wouldFailIf: { en: "recoverPending scanned only the current consumer's entries or were removed.", zh: "recoverPending 只扫描当前消费者的消息，或被删除。" },
      doesNotProve: { en: "Timing with the production 30 s min-idle (see `entryIsNotStolenBeforeItHasBeenIdleForMinIdle`).", zh: "生产环境 30 秒 min-idle 下的时序（见 `entryIsNotStolenBeforeItHasBeenIdleForMinIdle`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed",
      interviewAngle: { en: "How you simulate a crash deterministically: deliver to a named consumer that never acks.", zh: "如何确定性地模拟崩溃：投递给一个从不确认的具名消费者。" },
      steps: [
        { label: { en: "Dead delivery", zh: "投递给死消费者" }, detail: { en: "Entry pending, owner dead-consumer, deliveries 1.", zh: "消息 pending，所属 dead-consumer，投递次数 1。" } },
        { label: { en: "Recover", zh: "恢复" }, detail: { en: "XPENDING → idle ≥ 0 × 1 → XCLAIM → handle(delivery 2) → fulfill → XACK.", zh: "XPENDING → 空闲 ≥ 0 × 1 → XCLAIM → handle(投递 2) → fulfill → XACK。" }, expectedState: { en: "CONFIRMED, 0 pending", zh: "CONFIRMED，pending 0" } },
      ],
      productionRefs: ["m06.consumer-recover"],
      prereqLessons: ["m06-pending-recovery"],
    },
    {
      id: "wt.m06.commit-before-ack",
      testId: "GroupEventRegistrationRecoveryTests#commitBeforeAcknowledgeIsHarmlessOnRedelivery",
      kind: "fault-injection",
      guarantee: { en: "If the registration was committed but the entry was never acknowledged, redelivery confirms nothing new, releases nothing, and acknowledges.", zh: "如果报名已提交但消息未被确认，重新投递不会新增任何确认、不释放任何东西，并完成确认。" },
      withoutImplementation: { en: "A non-idempotent fulfill would insert a second row (blocked by the unique index → infrastructure error loop) or, worse, treat it as a failure and release the confirmed user's seat.", zh: "非幂等的 fulfill 会插入第二行（被唯一索引阻止 → 基础设施错误循环），或者更糟，把它当作失败并释放已确认用户的座位。" },
      whyNecessary: { en: "This is THE crash window of at-least-once processing.", zh: "这正是至少一次处理的那个崩溃窗口。" },
      realDeps: { en: "Real Redis, PostgreSQL, consumer, fulfillment.", zh: "真实 Redis、PostgreSQL、消费者、履约服务。" },
      mockedDeps: { en: "Spy on fulfillment (real methods).", zh: "履约服务的 spy（真实方法）。" },
      dataSetup: { en: "Join user-a; deliver the entry to a dead consumer; call `fulfillment.fulfill` directly (commit happens, no XACK).", zh: "user-a 报名；把消息投递给死消费者；直接调用 `fulfillment.fulfill`（发生提交，没有 XACK）。" },
      operation: { en: "`consumer.pollOnce()` reclaims and handles the entry.", zh: "`consumer.pollOnce()` 认领并处理该消息。" },
      assertions: { en: "Still 1 CONFIRMED; seats_taken 1; user-a still admitted; counter capacity−1; 0 pending.", zh: "仍为 1 条 CONFIRMED；seats_taken 1；user-a 仍被准入；计数器为容量−1；pending 0。" },
      whyAssertionsProve: { en: "Unchanged PostgreSQL and Redis state plus an empty PEL prove the redelivery hit ALREADY_ACTIVE and was only acknowledged.", zh: "PostgreSQL 与 Redis 状态不变、PEL 为空，证明重新投递命中 ALREADY_ACTIVE 并只被确认。" },
      wouldFailIf: { en: "The active-registration check were removed from fulfill, or ALREADY_ACTIVE triggered compensation.", zh: "从 fulfill 中删除了活跃报名检查，或 ALREADY_ACTIVE 触发了补偿。" },
      doesNotProve: { en: "A redelivery racing a concurrent cancel (documented residual window).", zh: "重新投递与并发取消的竞争（已记录的残留窗口）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#commitBeforeAcknowledgeIsHarmlessOnRedelivery",
      interviewAngle: { en: "Answer to \"what if you crash between the DB commit and the ack?\" with a test, not a hope.", zh: "用测试而不是侥幸来回答“如果在数据库提交和确认之间崩溃怎么办？”。" },
      steps: [
        { label: { en: "Simulated crash", zh: "模拟崩溃" }, detail: { en: "Committed row, pending entry.", zh: "已提交的行，pending 的消息。" } },
        { label: { en: "Redelivery", zh: "重新投递" }, detail: { en: "fulfill → ALREADY_ACTIVE → XACK.", zh: "fulfill → ALREADY_ACTIVE → XACK。" }, expectedState: { en: "state unchanged, 0 pending", zh: "状态不变，pending 0" } },
      ],
      predict: { question: { en: "Does the redelivery release user-a's Redis seat?", zh: "重新投递会释放 user-a 的 Redis 座位吗？" }, answer: { en: "No. ALREADY_ACTIVE is acknowledged without compensation.", zh: "不会。ALREADY_ACTIVE 只确认，不补偿。" } },
      productionRefs: ["core.fulfill", "m06.consumer-resolve"],
      prereqLessons: ["m06-pending-recovery"],
    },
    {
      id: "wt.m06.retries-exhausted",
      testId: "GroupEventRegistrationRecoveryTests#retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge",
      kind: "fault-injection",
      guarantee: { en: "After max-attempts infrastructure failures, the registration is FAILED/PROCESSING_FAILED, the seat is returned, one privacy-safe DLQ record exists, the entry is acknowledged, and the user can join again successfully.", zh: "基础设施失败达到 max-attempts 后，报名为 FAILED/PROCESSING_FAILED，座位被归还，存在一条隐私安全的 DLQ 记录，消息被确认，用户可以再次成功报名。" },
      withoutImplementation: { en: "Without a limit the entry would retry forever; without the FAILED row the user would stay QUEUED; without compensation the seat would leak.", zh: "没有上限消息会无限重试；没有 FAILED 行用户会一直 QUEUED；没有补偿座位会泄漏。" },
      whyNecessary: { en: "It covers the whole end-of-life path of an entry, including privacy of the evidence.", zh: "它覆盖了消息生命终点的完整路径，包括证据的隐私性。" },
      realDeps: { en: "Real Redis (stream, DLQ, scripts), real PostgreSQL.", zh: "真实 Redis（Stream、DLQ、脚本）、真实 PostgreSQL。" },
      mockedDeps: { en: "`fulfill` stubbed via the spy to throw `DataAccessResourceFailureException(\"password=secret db down\")`.", zh: "通过 spy 让 `fulfill` 抛出 `DataAccessResourceFailureException(\"password=secret db down\")`。" },
      dataSetup: { en: "max-attempts set to 3, min-idle 0; user-a joined.", zh: "max-attempts 设为 3，min-idle 为 0；user-a 已报名。" },
      operation: { en: "Three `pollOnce()` calls: delivery 1 (read), 2 and 3 (XCLAIM). Then restore the real method, join again, poll.", zh: "三次 `pollOnce()`：投递 1（读取）、2 和 3（XCLAIM）。然后恢复真实方法、再次报名、轮询。" },
      assertions: { en: "Still pending after two polls; then status FAILED, reason PROCESSING_FAILED, user not admitted, counter = capacity, 0 pending; one DLQ record with eventId, fingerprint, attempts \"3\", lastErrorClass, reason, and no raw subject or \"secret\"; afterwards status FAILED → join QUEUED → CONFIRMED.", zh: "两次轮询后仍 pending；之后状态 FAILED、原因 PROCESSING_FAILED、用户未被准入、计数器 = 容量、pending 0；一条 DLQ 记录含 eventId、指纹、attempts \"3\"、lastErrorClass、reason，且没有原始 subject 或 \"secret\"；之后状态 FAILED → 报名 QUEUED → CONFIRMED。" },
      whyAssertionsProve: { en: "attempts \"3\" proves the delivery counting; the re-join proves FAILED does not block the unique slot and the seat really returned.", zh: "attempts \"3\" 证明了投递计数；再次报名证明 FAILED 不占唯一名额，座位确实已归还。" },
      wouldFailIf: { en: "Delivery numbers were miscounted, the DLQ stored the raw subject or exception message, or compensation were skipped.", zh: "投递序号计算错误、DLQ 存储了原始 subject 或异常消息，或跳过了补偿。" },
      doesNotProve: { en: "Production timing (with min-idle 30 s this takes minutes).", zh: "生产环境的时序（min-idle 为 30 秒时需要数分钟）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge",
      interviewAngle: { en: "Shows bounded retries, user-facing honesty, compensation and data-privacy in one answer.", zh: "在一个回答中展示有界重试、对用户的诚实、补偿与数据隐私。" },
      steps: [
        { label: { en: "Delivery 1", zh: "投递 1" }, detail: { en: "Read, fails, 1 < 3 → retry.", zh: "读取，失败，1 < 3 → 重试。" } },
        { label: { en: "Delivery 2", zh: "投递 2" }, detail: { en: "XCLAIM, fails, 2 < 3 → retry.", zh: "XCLAIM，失败，2 < 3 → 重试。" } },
        { label: { en: "Delivery 3", zh: "投递 3" }, detail: { en: "XCLAIM, fails, 3 ≥ 3 → FAILED row, DLQ, release-and-ack.", zh: "XCLAIM，失败，3 ≥ 3 → FAILED 行、DLQ、release-and-ack。" }, expectedState: { en: "seats = capacity, 0 pending, 1 DLQ record", zh: "座位 = 容量，pending 0，1 条 DLQ 记录" } },
        { label: { en: "Re-join", zh: "再次报名" }, detail: { en: "Real fulfill restored; join → QUEUED → poll → CONFIRMED.", zh: "恢复真实 fulfill；报名 → QUEUED → 轮询 → CONFIRMED。" } },
      ],
      productionRefs: ["m06.consumer-infra", "m06.consumer-fail", "m06.consumer-dead-letter"],
      prereqLessons: ["m06-dead-letters"],
    },
    {
      id: "wt.m06.exhausted-db-down",
      testId: "GroupEventRegistrationRecoveryTests#exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten",
      kind: "fault-injection",
      guarantee: { en: "Nothing is acknowledged, compensated or dead-lettered before the durable FAILED record exists.", zh: "在持久的 FAILED 记录存在之前，什么都不会被确认、补偿或写入死信。" },
      withoutImplementation: { en: "Compensating first would return the seat while the user's status is still QUEUED-then-NOT_REGISTERED with no explanation; acknowledging first would lose the entry.", zh: "先补偿会归还座位，而用户状态仍是 QUEUED 然后变成 NOT_REGISTERED，毫无解释；先确认会丢失消息。" },
      whyNecessary: { en: "Proves the ordering rule under the worst case: the database is down at the moment of giving up.", zh: "在最坏情况下证明顺序规则：放弃的那一刻数据库宕机。" },
      realDeps: { en: "Real Redis and PostgreSQL.", zh: "真实 Redis 与 PostgreSQL。" },
      mockedDeps: { en: "Spy: both `fulfill` and `recordFailure` throw `DataAccessResourceFailureException`.", zh: "spy：`fulfill` 和 `recordFailure` 都抛出 `DataAccessResourceFailureException`。" },
      dataSetup: { en: "max-attempts 1 (the first failure is already the last).", zh: "max-attempts 为 1（第一次失败就是最后一次）。" },
      operation: { en: "pollOnce with both failing; then restore recordFailure and pollOnce again.", zh: "两者都失败时 pollOnce；然后恢复 recordFailure 再 pollOnce。" },
      assertions: { en: "After the first poll: 1 pending, user admitted, counter capacity−1, DLQ empty. After the second: 1 FAILED row, settled (counter capacity, 0 admitted, 0 pending), DLQ size 1.", zh: "第一次轮询后：pending 1、用户已准入、计数器为容量−1、DLQ 为空。第二次之后：1 条 FAILED 行，已结清（计数器为容量、已准入 0、pending 0），DLQ 数量 1。" },
      whyAssertionsProve: { en: "The empty DLQ and held seat after the first poll show the finalization stopped at its first step.", zh: "第一次轮询后 DLQ 为空、座位仍被占用，说明结束流程在第一步就停止了。" },
      wouldFailIf: { en: "The order inside `fail` changed, or the catch in handleInfrastructureFailure acknowledged.", zh: "`fail` 内的顺序被改变，或 handleInfrastructureFailure 的 catch 中做了确认。" },
      doesNotProve: { en: "A Redis outage during finalization (the same catch covers it, but this test fails PostgreSQL).", zh: "结束流程中 Redis 故障（同一个 catch 覆盖，但本测试让 PostgreSQL 失败）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten",
      interviewAngle: { en: "\"Durable record first, side effects after\" — a principle you can generalise to any saga step.", zh: "“先持久记录，后副作用”——可以推广到任何 saga 步骤的原则。" },
      steps: [
        { label: { en: "Give up while DB down", zh: "数据库宕机时放弃" }, detail: { en: "recordFailure throws → caught → logged → entry stays pending.", zh: "recordFailure 抛异常 → 被捕获 → 记录日志 → 消息保持 pending。" } },
        { label: { en: "DB back", zh: "数据库恢复" }, detail: { en: "Next poll: FAILED row → DLQ → release-and-ack.", zh: "下一次轮询：FAILED 行 → DLQ → release-and-ack。" }, expectedState: { en: "settled", zh: "已结清" } },
      ],
      productionRefs: ["m06.consumer-infra", "m06.consumer-fail"],
      prereqLessons: ["m06-dead-letters"],
    },
    {
      id: "wt.m06.status-queued-confirmed",
      testId: "GroupEventRegistrationStatusControllerTests#statusShowsOnlyTheCurrentUsersQueuedAdmissionThenConfirmedRegistration",
      kind: "integration",
      guarantee: { en: "The status endpoint shows QUEUED to the admitted user only (another user sees NOT_REGISTERED), then CONFIRMED with registration details after fulfillment.", zh: "状态接口只向被准入的用户显示 QUEUED（其他用户看到 NOT_REGISTERED），履约后显示带报名详情的 CONFIRMED。" },
      withoutImplementation: { en: "Without the Redis check, an admitted user would see NOT_REGISTERED until the consumer ran and might join again; without subject scoping, users could see each other's state.", zh: "没有 Redis 检查时，被准入的用户在消费者运行前会看到 NOT_REGISTERED，可能再次报名；没有按 subject 隔离，用户能看到彼此的状态。" },
      whyNecessary: { en: "It is the HTTP contract the frontend polls.", zh: "这是前端轮询的 HTTP 契约。" },
      realDeps: { en: "MockMvc with the real controller, security filter (JWT post-processor), services, Redis and PostgreSQL.", zh: "MockMvc 配合真实控制器、安全过滤器（JWT 后处理器）、服务、Redis 与 PostgreSQL。" },
      mockedDeps: { en: "JwtDecoder (tokens built by `jwt()`), TrailCatalogClient.", zh: "JwtDecoder（用 `jwt()` 构建 token）、TrailCatalogClient。" },
      dataSetup: { en: "One event; user-a admitted directly through the seat store.", zh: "一个活动；user-a 直接通过座位存储被准入。" },
      operation: { en: "GET status as user-b, as user-a, pollOnce, GET as user-a again.", zh: "以 user-b 身份 GET 状态，再以 user-a，pollOnce，再以 user-a GET。" },
      assertions: { en: "user-b NOT_REGISTERED with null registration; user-a QUEUED with null registration; after poll user-a CONFIRMED with id, eventId and status CONFIRMED; exactly 1 row.", zh: "user-b 为 NOT_REGISTERED、registration 为 null；user-a 为 QUEUED、registration 为 null；轮询后 user-a 为 CONFIRMED，含 id、eventId 和状态 CONFIRMED；恰好 1 行。" },
      whyAssertionsProve: { en: "Same event, two subjects, two answers: identity comes only from the token.", zh: "同一活动、两个 subject、两个答案：身份只来自 token。" },
      wouldFailIf: { en: "The endpoint accepted a subject parameter, or skipped the Redis step.", zh: "接口接受 subject 参数，或跳过 Redis 步骤。" },
      doesNotProve: { en: "FAILED and Redis-down answers (other tests in the failure and Redis-unavailable controller classes).", zh: "FAILED 与 Redis 宕机时的答复（失败类与 Redis 不可用控制器类中的其他测试）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationStatusControllerTests",
      interviewAngle: { en: "Connect async design to API design: the status endpoint is part of the correctness story.", zh: "把异步设计与 API 设计联系起来：状态接口是正确性故事的一部分。" },
      steps: [
        { label: { en: "Other user", zh: "其他用户" }, detail: { en: "Not admitted, no row → NOT_REGISTERED.", zh: "未准入、无记录 → NOT_REGISTERED。" } },
        { label: { en: "Admitted user", zh: "被准入用户" }, detail: { en: "No row, SISMEMBER 1 → QUEUED.", zh: "无记录，SISMEMBER 1 → QUEUED。" } },
        { label: { en: "After poll", zh: "轮询后" }, detail: { en: "Active row → CONFIRMED.", zh: "活跃行 → CONFIRMED。" } },
      ],
      productionRefs: ["m06.status-service", "m06.status-dto"],
      prereqLessons: ["m06-status-polling"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m06.async-202", category: "redis-streams", difficulty: "foundation", format: "single", lessonId: "m06-sync-vs-async",
      prompt: { en: "A join returns `202 {\"status\":\"QUEUED\",\"registration\":null}`. What should the UI show?", zh: "报名返回 `202 {\"status\":\"QUEUED\",\"registration\":null}`。UI 应该显示什么？" },
      options: [
        { id: "a", text: { en: "\"You're registered\"", zh: "“你已报名”" }, correct: false, why: { en: "Fulfillment can still fail.", zh: "履约仍可能失败。" } },
        { id: "b", text: { en: "\"Processing your registration\" and poll the status endpoint", zh: "“正在处理你的报名”，并轮询状态接口" }, correct: true, why: { en: "Only CONFIRMED from the status read means registered.", zh: "只有状态读取返回 CONFIRMED 才表示已报名。" } },
        { id: "c", text: { en: "\"You're on the waitlist\"", zh: "“你在候补名单上”" }, correct: false, why: { en: "QUEUED is a technical state, not a business waitlist.", zh: "QUEUED 是技术状态，不是业务候补。" } },
      ],
      hints: [{ en: "What does 202 Accepted mean in HTTP?", zh: "HTTP 中 202 Accepted 是什么意思？" }],
      explanation: { en: "202 = accepted for processing. The frontend maps QUEUED to processing (tested: \"202 QUEUED is processing, never registered\").", zh: "202 = 已接受处理。前端把 QUEUED 映射为处理中（有测试：“202 QUEUED is processing, never registered”）。" },
      refs: ["m06.controller-registration"],
      testIds: ["registrationMachine.test.ts#202 QUEUED is processing, never registered"],
    },
    {
      id: "q.m06.async-tradeoff", category: "system-design", difficulty: "intermediate", format: "multi", lessonId: "m06-sync-vs-async",
      prompt: { en: "Which are real costs of moving the PostgreSQL write behind a stream? (Select all.)", zh: "把 PostgreSQL 写入移到 Stream 之后，哪些是真实的代价？（多选）" },
      options: [
        { id: "a", text: { en: "Users get an eventual answer and the client must poll", zh: "用户得到的是最终答案，客户端必须轮询" }, correct: true, why: { en: "202 + status endpoint.", zh: "202 + 状态接口。" } },
        { id: "b", text: { en: "New failure modes: consumer crash, redelivery, compensation, dead letters", zh: "新的失败模式：消费者崩溃、重新投递、补偿、死信" }, correct: true, why: { en: "Modules 06–07 exist because of them.", zh: "模块 06–07 正是为此存在。" } },
        { id: "c", text: { en: "PostgreSQL can now oversell", zh: "PostgreSQL 现在可能超卖" }, correct: false, why: { en: "The conditional UPDATE still decides.", zh: "仍由条件更新决定。" } },
        { id: "d", text: { en: "Two stores can temporarily disagree", zh: "两个存储可能暂时不一致" }, correct: true, why: { en: "Redis admitted, PostgreSQL not yet written.", zh: "Redis 已准入，PostgreSQL 尚未写入。" } },
      ],
      hints: [{ en: "Correctness is preserved; simplicity is not.", zh: "正确性保住了；简单性没有。" }],
      explanation: { en: "Async trades immediacy and simplicity for throughput and resilience.", zh: "异步用即时性和简单性换取吞吐与韧性。" },
    },
    {
      id: "q.m06.cg-commands-order", category: "redis-streams", difficulty: "intermediate", format: "order", lessonId: "m06-streams-consumer-groups",
      prompt: { en: "Order the Redis commands one successful registration goes through, from admission to completion.", zh: "按顺序排列一次成功报名经历的 Redis 命令，从准入到完成。" },
      orderItems: [
        { en: "XADD groupevent:registrations (inside the admission script)", zh: "XADD groupevent:registrations（在准入脚本内）" },
        { en: "XREADGROUP ... STREAMS groupevent:registrations > (consumer reads)", zh: "XREADGROUP ... STREAMS groupevent:registrations >（消费者读取）" },
        { en: "SISMEMBER groupevent:<id>:admitted (fulfill's NOT_ADMITTED guard)", zh: "SISMEMBER groupevent:<id>:admitted（fulfill 的 NOT_ADMITTED 守卫）" },
        { en: "XACK after the PostgreSQL commit", zh: "PostgreSQL 提交后 XACK" },
      ],
      hints: [{ en: "fulfill checks admission before its transaction.", zh: "fulfill 在其事务之前检查准入。" }],
      explanation: { en: "The PostgreSQL transaction sits between the SISMEMBER and the XACK.", zh: "PostgreSQL 事务位于 SISMEMBER 与 XACK 之间。" },
      refs: ["m06.consumer-read-new", "core.fulfill", "m06.consumer-resolve"],
    },
    {
      id: "q.m06.cg-pel", category: "redis-streams", difficulty: "foundation", format: "truefalse", lessonId: "m06-streams-consumer-groups",
      prompt: { en: "True or false: XACK deletes the entry from the stream `groupevent:registrations`.", zh: "判断：XACK 会把消息从 Stream `groupevent:registrations` 中删除。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "XACK only removes it from the group's PEL.", zh: "XACK 只把它从组的 PEL 中移除。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "The entry stays in the stream; this project never trims the main stream (documented limitation).", zh: "消息仍留在 Stream 中；本项目从不修剪主 Stream（已记录的局限）。" } },
      ],
      hints: [{ en: "Stream vs PEL.", zh: "Stream 与 PEL。" }],
      explanation: { en: "Deleting needs XDEL or trimming (XTRIM / MAXLEN), which the main stream does not use.", zh: "删除需要 XDEL 或修剪（XTRIM / MAXLEN），主 Stream 都没有使用。" },
    },
    {
      id: "q.m06.cg-offset", category: "redis-streams", difficulty: "intermediate", format: "single", lessonId: "m06-streams-consumer-groups",
      prompt: { en: "`ensureGroup` creates the group with `ReadOffset.from(\"0\")`. What would change with `ReadOffset.latest()` (`$`)?", zh: "`ensureGroup` 用 `ReadOffset.from(\"0\")` 创建组。如果改用 `ReadOffset.latest()`（`$`）会有什么变化？" },
      options: [
        { id: "a", text: { en: "Nothing", zh: "没有变化" }, correct: false, why: { en: "The starting point differs.", zh: "起点不同。" } },
        { id: "b", text: { en: "Entries already in the stream when the group is (re)created would never be delivered — admissions lost", zh: "组（重新）创建时已在 Stream 中的消息永远不会被投递——准入丢失" }, correct: true, why: { en: "$ means only entries added after creation.", zh: "$ 表示只读创建之后新增的消息。" } },
        { id: "c", text: { en: "Every entry would be delivered twice", zh: "每条消息都会被投递两次" }, correct: false, why: { en: "Offsets do not duplicate deliveries.", zh: "偏移量不会导致重复投递。" } },
      ],
      hints: [{ en: "NOGROUP recovery recreates the group while entries may already exist.", zh: "NOGROUP 恢复会在可能已有消息时重建组。" }],
      explanation: { en: "Starting from 0 is the safe choice; idempotent fulfillment makes re-delivery of old, already-processed entries harmless.", zh: "从 0 开始是安全的选择；幂等的履约让重新投递旧的已处理消息无害。" },
      refs: ["m06.consumer-ensure-group"],
    },
    {
      id: "q.m06.cg-interview", category: "redis-streams", difficulty: "l4", format: "open", lessonId: "m06-streams-consumer-groups",
      prompt: { en: "Interview: \"Why Redis Streams with consumer groups instead of a Redis list or Kafka for this queue?\"", zh: "面试：“为什么这个队列用带消费者组的 Redis Streams，而不是 Redis List 或 Kafka？”" },
      hints: [{ en: "Atomic with admission; PEL; operational cost.", zh: "与准入原子写入；PEL；运维成本。" }],
      explanation: { en: "A strong answer ties the choice to the atomic XADD inside the admission script and to the PEL's recovery semantics, and names the limits.", zh: "好的回答把选择与准入脚本内的原子 XADD、PEL 的恢复语义联系起来，并说明局限。" },
      rubric: [
        { en: "XADD in the same Lua script as DECR/SADD: no admission without a work item", zh: "XADD 与 DECR/SADD 在同一 Lua 脚本：没有工作项就没有准入" },
        { en: "List pop deletes → at-most-once; Stream PEL + XACK → at-least-once with recovery (XPENDING/XCLAIM)", zh: "List 弹出即删除 → 至多一次；Stream PEL + XACK → 带恢复的至少一次（XPENDING/XCLAIM）" },
        { en: "Kafka cannot be written atomically with the Redis admission; extra system", zh: "Kafka 无法与 Redis 准入原子写入；多一个系统" },
        { en: "Limits: durability = Redis AOF, single instance, no trimming, manual recovery code", zh: "局限：持久性 = Redis AOF、单实例、不修剪、手写恢复代码" },
      ],
      commonMistakes: [
        { en: "Claiming Streams give exactly-once delivery", zh: "声称 Streams 提供恰好一次投递" },
        { en: "Claiming Redis is replicated/HA in this project", zh: "声称本项目的 Redis 有复制/高可用" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The deciding factor is atomicity with admission: the Lua script that takes the seat also XADDs the work item, so an admission can never exist without a queued job. A list would lose an item if a worker crashed after popping it; a stream keeps it in the consumer group's pending list until we XACK, which we do only after the Postgres commit, and XPENDING plus XCLAIM let any instance recover it. Kafka is a fine queue but it can't be written in the same atomic step as the Redis admission. The trade-offs are that durability is only as good as Redis AOF on a single instance, we wrote recovery code ourselves, and we don't trim the stream yet.\"\n\n**中文要点：** 与准入原子写入；PEL 提供至少一次与恢复；Kafka 无法原子；诚实说明局限。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 决定性因素是与准入的原子性：占座的 Lua 脚本同时 XADD 工作项，因此准入永远不会在没有排队任务的情况下存在。List 在工作者弹出后崩溃会丢失元素；Stream 会把它留在消费者组的 pending 列表中直到 XACK——我们只在 Postgres 提交后才 XACK——XPENDING 加 XCLAIM 让任何实例都能恢复它。Kafka 是很好的队列，但无法与 Redis 准入在同一原子步骤中写入。代价是：持久性只取决于单实例 Redis 的 AOF，恢复代码是我们自己写的，Stream 目前还不修剪。",
      },
      followUps: [
        { en: "How would you trim the stream safely?", zh: "你会如何安全地修剪 Stream？" },
        { en: "What happens to queued admissions if Redis loses data?", zh: "如果 Redis 丢数据，排队中的准入会怎样？" },
      ],
      refs: ["core.admit-lua", "m06.consumer-doc"],
    },
    {
      id: "q.m06.loop-ack-after-commit", category: "redis-streams", difficulty: "l4", format: "txboundary", lessonId: "m06-consumer-loop",
      prompt: { en: "Where exactly does the consumer call XACK for a successfully confirmed registration?", zh: "对一个成功确认的报名，消费者究竟在哪里调用 XACK？" },
      options: [
        { id: "a", text: { en: "Inside the TransactionTemplate callback, before commit", zh: "在 TransactionTemplate 回调内、提交之前" }, correct: false, why: { en: "A rollback after XACK would lose the work.", zh: "XACK 之后若回滚会丢失工作。" } },
        { id: "b", text: { en: "In `resolve`, after `fulfill` returned (i.e. after the commit)", zh: "在 `resolve` 中，`fulfill` 返回之后（即提交之后）" }, correct: true, why: { en: "Durable effect first, then acknowledgement.", zh: "先持久效果，后确认。" } },
        { id: "c", text: { en: "In `readNew`, right after XREADGROUP", zh: "在 `readNew` 中，紧跟 XREADGROUP 之后" }, correct: false, why: { en: "That is at-most-once.", zh: "那是至多一次。" } },
      ],
      hints: [{ en: "Read `resolve`.", zh: "看 `resolve`。" }],
      explanation: { en: "The gap between commit and XACK is safe because a redelivery returns ALREADY_ACTIVE.", zh: "提交与 XACK 之间的缺口是安全的，因为重新投递会返回 ALREADY_ACTIVE。" },
      refs: ["m06.consumer-resolve"],
    },
    {
      id: "q.m06.loop-one-bad-entry", category: "redis-streams", difficulty: "intermediate", format: "predict", lessonId: "m06-consumer-loop",
      prompt: { en: "A poll reads 3 new entries. `fulfill` throws `DataAccessResourceFailureException` only for the first one (user-bad). What is the state after this poll?", zh: "一次轮询读到 3 条新消息。`fulfill` 只对第一条（user-bad）抛出 `DataAccessResourceFailureException`。这次轮询后的状态是什么？" },
      options: [
        { id: "a", text: { en: "0 confirmed, 3 pending", zh: "0 条确认，3 条 pending" }, correct: false, why: { en: "Entries are handled independently.", zh: "消息被独立处理。" } },
        { id: "b", text: { en: "2 confirmed, 1 pending", zh: "2 条确认，1 条 pending" }, correct: true, why: { en: "Infrastructure failure leaves only that entry pending.", zh: "基础设施失败只让那一条保持 pending。" } },
        { id: "c", text: { en: "2 confirmed, user-bad FAILED", zh: "2 条确认，user-bad 为 FAILED" }, correct: false, why: { en: "First delivery is below max-attempts: retried, not failed.", zh: "第一次投递低于 max-attempts：重试而不是失败。" } },
      ],
      hints: [{ en: "Each entry has its own try/catch.", zh: "每条消息都有自己的 try/catch。" }],
      explanation: { en: "Tested by `GroupEventRegistrationRecoveryTests#oneFailingEntryDoesNotBlockTheOthers`.", zh: "由 `GroupEventRegistrationRecoveryTests#oneFailingEntryDoesNotBlockTheOthers` 测试。" },
      refs: ["m06.consumer-handle", "m06.consumer-infra"],
      testIds: ["GroupEventRegistrationRecoveryTests#oneFailingEntryDoesNotBlockTheOthers"],
    },
    {
      id: "q.m06.loop-commands", category: "redis-streams", difficulty: "intermediate", format: "multi", lessonId: "m06-consumer-loop",
      prompt: { en: "Which stream commands does GroupEventRegistrationConsumer actually issue? (Select all.)", zh: "GroupEventRegistrationConsumer 实际发出了哪些 Stream 命令？（多选）" },
      options: [
        { id: "a", text: { en: "XREADGROUP", zh: "XREADGROUP" }, correct: true, why: { en: "readNew.", zh: "readNew。" } },
        { id: "b", text: { en: "XAUTOCLAIM", zh: "XAUTOCLAIM" }, correct: false, why: { en: "Not used; XPENDING + XCLAIM instead.", zh: "未使用；改用 XPENDING + XCLAIM。" } },
        { id: "c", text: { en: "XPENDING and XCLAIM", zh: "XPENDING 与 XCLAIM" }, correct: true, why: { en: "recoverPending.", zh: "recoverPending。" } },
        { id: "d", text: { en: "XACK", zh: "XACK" }, correct: true, why: { en: "acknowledge (and inside the compensation script).", zh: "acknowledge（以及补偿脚本内）。" } },
        { id: "e", text: { en: "XTRIM on the main stream", zh: "对主 Stream 执行 XTRIM" }, correct: false, why: { en: "The main stream is never trimmed.", zh: "主 Stream 从不修剪。" } },
      ],
      hints: [{ en: "Search the class for opsForStream().", zh: "在类中搜索 opsForStream()。" }],
      explanation: { en: "Also XGROUP CREATE (ensureGroup) and XADD with MAXLEN to the DLQ.", zh: "另外还有 XGROUP CREATE（ensureGroup）以及带 MAXLEN 写入 DLQ 的 XADD。" },
      refs: ["m06.consumer-recover", "m06.consumer-read-new"],
    },
    {
      id: "q.m06.loop-interview", category: "redis-streams", difficulty: "l4", format: "open", lessonId: "m06-consumer-loop",
      prompt: { en: "Interview: \"Trace one registration end to end, from the HTTP request to the moment the queue entry is done.\"", zh: "面试：“端到端追踪一次报名：从 HTTP 请求到队列消息完成。”" },
      hints: [{ en: "Name classes, commands and the commit/ack order.", zh: "说出类名、命令以及提交/确认的顺序。" }],
      explanation: { en: "A strong answer names each hop precisely and states where durability is reached.", zh: "好的回答准确说出每一跳，并指出在哪里达到持久性。" },
      rubric: [
        { en: "join → GroupEventSeatStore.admit → EVALSHA (SISMEMBER, HMGET, GET, DECR, SADD, XADD) → 202 QUEUED", zh: "join → GroupEventSeatStore.admit → EVALSHA（SISMEMBER、HMGET、GET、DECR、SADD、XADD）→ 202 QUEUED" },
        { en: "@Scheduled poller (1 s) → pollOnce → recoverPending → XREADGROUP >", zh: "@Scheduled 轮询器（1 秒）→ pollOnce → recoverPending → XREADGROUP >" },
        { en: "handle → fulfill: checks, then one transaction INSERT/tryReserveSeat/CONFIRMED → COMMIT", zh: "handle → fulfill：检查，然后一个事务 INSERT/tryReserveSeat/CONFIRMED → COMMIT" },
        { en: "XACK after commit; crash between is harmless (ALREADY_ACTIVE)", zh: "提交后 XACK；两者之间崩溃无害（ALREADY_ACTIVE）" },
        { en: "Failure branches: permanent → FAILED + release-and-ack; infra → pending/retry/DLQ", zh: "失败分支：永久 → FAILED + release-and-ack；基础设施 → pending/重试/DLQ" },
      ],
      commonMistakes: [
        { en: "Saying the HTTP request writes PostgreSQL", zh: "说 HTTP 请求会写 PostgreSQL" },
        { en: "Acknowledging before committing", zh: "在提交前确认" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The POST hits EventRegistrationService.join, which calls GroupEventSeatStore.admit — one EVALSHA that checks duplicate, meta and seats, then DECRs, SADDs and XADDs to groupevent:registrations — and we return 202 QUEUED. A scheduled poller runs pollOnce every second: recover pending entries, then XREADGROUP for new ones. For each entry, fulfill checks for an active row and that the user is still admitted, then in one transaction inserts PENDING, runs the conditional seat update and confirms; after commit we XACK. If we crash before the XACK, the redelivery sees the active row and just acknowledges. Business refusals become a FAILED row plus an atomic compensate-and-ack; infrastructure errors stay pending and are retried, then dead-lettered.\"\n\n**中文要点：** 准入脚本 → 202 → 轮询器 → 恢复 + 读取 → fulfill 事务 → 提交后 XACK → 失败分支。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** POST 进入 EventRegistrationService.join，它调用 GroupEventSeatStore.admit——一条 EVALSHA，检查重复、元数据和座位，然后 DECR、SADD 并 XADD 到 groupevent:registrations——返回 202 QUEUED。定时轮询器每秒执行 pollOnce：先恢复 pending，再 XREADGROUP 读新消息。每条消息由 fulfill 检查是否已有活跃行、用户是否仍被准入，然后在一个事务中插入 PENDING、执行条件更新并确认；提交后 XACK。如果在 XACK 前崩溃，重新投递会看到活跃行并只做确认。业务拒绝变成 FAILED 行加原子的补偿并确认；基础设施错误保持 pending 并重试，最终进入死信。",
      },
      followUps: [
        { en: "Why is recovery run before reading new entries?", zh: "为什么在读取新消息之前先做恢复？" },
        { en: "What latency does the 1 s poller add?", zh: "1 秒轮询器会增加多少延迟？" },
      ],
      refs: ["m07.join", "m06.consumer-resolve", "core.fulfill"],
    },
    {
      id: "q.m06.rec-backoff", category: "redis-streams", difficulty: "l4", format: "predict", lessonId: "m06-pending-recovery",
      prompt: { en: "Defaults: min-idle 30 s, max-attempts 5. An entry's XPENDING record shows delivery count 3 and idle time 75 s. Is it claimed in this poll?", zh: "默认值：min-idle 30 秒，max-attempts 5。某消息的 XPENDING 记录显示投递次数 3、空闲时间 75 秒。本次轮询会认领它吗？" },
      options: [
        { id: "a", text: { en: "Yes, 75 s ≥ 30 s", zh: "会，75 秒 ≥ 30 秒" }, correct: false, why: { en: "The threshold grows with the delivery count.", zh: "阈值随投递次数增长。" } },
        { id: "b", text: { en: "No: it needs 30 s × min(3, 5) = 90 s", zh: "不会：需要 30 秒 × min(3, 5) = 90 秒" }, correct: true, why: { en: "Linear backoff.", zh: "线性退避。" } },
        { id: "c", text: { en: "No: it is dead-lettered instead", zh: "不会：它会被转入死信" }, correct: false, why: { en: "Dead-lettering happens only when a delivery ≥ max-attempts fails.", zh: "只有投递次数 ≥ max-attempts 且失败时才进入死信。" } },
      ],
      hints: [{ en: "`properties.getMinIdle().multipliedBy(factor)`.", zh: "`properties.getMinIdle().multipliedBy(factor)`。" }],
      explanation: { en: "When claimed (at ≥ 90 s idle), it is handled as delivery 4.", zh: "当被认领时（空闲 ≥ 90 秒），它作为第 4 次投递处理。" },
      refs: ["m06.consumer-recover"],
      testIds: ["GroupEventRegistrationRecoveryTests#retryBackoffGrowsWithTheDeliveryCount"],
    },
    {
      id: "q.m06.rec-xclaim-race", category: "redis-streams", difficulty: "l5", format: "race", lessonId: "m06-pending-recovery",
      prompt: { en: "Consumer A read entry E 31 s ago and is still inside fulfill (a slow transaction). Consumer B's recovery sees E idle 31 s (≥ 30 s) and XCLAIMs it. What protects correctness?", zh: "消费者 A 在 31 秒前读到消息 E，仍在 fulfill 中（慢事务）。消费者 B 的恢复看到 E 空闲 31 秒（≥ 30 秒）并 XCLAIM 它。什么保护了正确性？" },
      options: [
        { id: "a", text: { en: "XCLAIM prevents A from finishing", zh: "XCLAIM 会阻止 A 完成" }, correct: false, why: { en: "A keeps running; it doesn't know it lost ownership.", zh: "A 继续运行；它不知道自己失去了所有权。" } },
        { id: "b", text: { en: "Idempotency: the partial unique index / ALREADY_ACTIVE make the second fulfill a no-op, and XACK is harmless twice", zh: "幂等：部分唯一索引 / ALREADY_ACTIVE 让第二次 fulfill 成为空操作，两次 XACK 也无害" }, correct: true, why: { en: "Duplicate processing is tolerated, not prevented.", zh: "重复处理是被容忍的，而不是被阻止的。" } },
        { id: "c", text: { en: "Nothing: two registrations are created", zh: "什么都没有：会创建两条报名" }, correct: false, why: { en: "The unique index forbids two active rows.", zh: "唯一索引禁止两条活跃行。" } },
      ],
      hints: [{ en: "min-idle reduces this case; it cannot eliminate it.", zh: "min-idle 能减少这种情况，但无法消除。" }],
      explanation: { en: "That is why min-idle must exceed normal processing time, and why idempotent fulfillment is mandatory. Tested by `duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing`.", zh: "所以 min-idle 必须大于正常处理时间，而幂等的履约是必需的。由 `duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing` 测试。" },
      refs: ["m06.consumer-recover", "core.fulfill"],
    },
    {
      id: "q.m06.rec-restart", category: "redis-streams", difficulty: "intermediate", format: "recovery", lessonId: "m06-pending-recovery",
      prompt: { en: "Instance 1 read two entries while PostgreSQL was down and left them pending. It is restarted (new consumer name). PostgreSQL is back. What happens on the new instance's first poll (min-idle elapsed)?", zh: "实例 1 在 PostgreSQL 宕机时读到两条消息并让它们保持 pending。实例被重启（新消费者名）。PostgreSQL 已恢复。新实例的第一次轮询（min-idle 已过）会发生什么？" },
      options: [
        { id: "a", text: { en: "Nothing; the entries belong to the old consumer name", zh: "什么都不会发生；消息属于旧消费者名" }, correct: false, why: { en: "Recovery is group-wide.", zh: "恢复是整个组范围的。" } },
        { id: "b", text: { en: "recoverPending XCLAIMs both, fulfill confirms both, both are acknowledged", zh: "recoverPending XCLAIM 两条，fulfill 确认两条，两条都被确认" }, correct: true, why: { en: "Tested by restartedConsumerRecoversWhatThePreviousInstanceLeftPending.", zh: "由 restartedConsumerRecoversWhatThePreviousInstanceLeftPending 测试。" } },
        { id: "c", text: { en: "Both are dead-lettered", zh: "两条都进入死信" }, correct: false, why: { en: "Only after max-attempts deliveries fail.", zh: "只有达到 max-attempts 次投递失败后才会。" } },
      ],
      hints: [{ en: "XPENDING without a consumer filter.", zh: "不带消费者过滤的 XPENDING。" }],
      explanation: { en: "The old consumer name stays registered in the group (an operational clean-up item, not a correctness issue).", zh: "旧消费者名仍登记在组中（运维清理事项，不是正确性问题）。" },
      testIds: ["GroupEventRegistrationRecoveryTests#restartedConsumerRecoversWhatThePreviousInstanceLeftPending"],
    },
    {
      id: "q.m06.rec-interview", category: "redis-streams", difficulty: "l5", format: "open", lessonId: "m06-pending-recovery",
      prompt: { en: "Interview: \"How do you handle a consumer that crashes in the middle of processing? How do you avoid hot retry loops?\"", zh: "面试：“消费者在处理中途崩溃时你怎么处理？如何避免高频重试循环？”" },
      hints: [{ en: "PEL, XPENDING, XCLAIM, idle × deliveries, idempotency.", zh: "PEL、XPENDING、XCLAIM、空闲时间 × 投递次数、幂等。" }],
      explanation: { en: "The best answers combine the mechanism with the safety argument and the tuning constraint.", zh: "最好的回答把机制、安全论证与调优约束结合起来。" },
      rubric: [
        { en: "Unacked entries stay in the PEL; ack only after commit", zh: "未确认消息留在 PEL；只在提交后确认" },
        { en: "Group-wide XPENDING scan; XCLAIM with min-idle checked atomically", zh: "全组范围的 XPENDING 扫描；XCLAIM 原子地检查 min-idle" },
        { en: "Linear backoff: minIdle × min(deliveries, maxAttempts); then PROCESSING_FAILED + DLQ", zh: "线性退避：minIdle × min(投递次数, maxAttempts)；之后 PROCESSING_FAILED + DLQ" },
        { en: "min-idle > processing time; duplicates tolerated by idempotent fulfill/compensation", zh: "min-idle > 处理时间；重复由幂等的 fulfill/补偿容忍" },
        { en: "Evidence: recovery tests and lab S05", zh: "证据：恢复测试与实验 S05" },
      ],
      commonMistakes: [
        { en: "Relying on the same consumer name after restart", zh: "依赖重启后的同一消费者名" },
        { en: "Retrying immediately on each poll", zh: "每次轮询都立即重试" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"We never acknowledge before the Postgres commit, so a crash just leaves the entry in the consumer group's pending list. Every poll on every instance starts with recovery: XPENDING for the whole group, then XCLAIM for entries idle at least min-idle times their delivery count — thirty, sixty, ninety seconds and so on — which gives linear backoff without timers. XCLAIM re-checks the idle time atomically so we don't steal from a healthy consumer. After five deliveries we write PROCESSING_FAILED, dead-letter and compensate. Because duplicates can still happen if processing is slow, fulfill and compensation are idempotent. Tests cover a dead consumer, a restart and the backoff, and lab S05 recovered thirty stuck entries exactly once.\"\n\n**中文要点：** 提交后才确认；全组 XPENDING + XCLAIM；线性退避；上限后死信；幂等兜底；测试与实验证据。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 我们从不在 Postgres 提交前确认，所以崩溃只会让消息留在消费者组的 pending 列表中。每个实例的每次轮询都先做恢复：对全组执行 XPENDING，然后对空闲至少 min-idle 乘以投递次数（30、60、90 秒……）的消息执行 XCLAIM——无需定时器的线性退避。XCLAIM 原子地重新检查空闲时间，不会抢走健康消费者的工作。五次投递后写入 PROCESSING_FAILED、进入死信并补偿。处理慢时仍可能重复，因此 fulfill 和补偿都是幂等的。测试覆盖了死消费者、重启和退避，实验 S05 恰好一次地恢复了 30 条卡住的消息。",
      },
      followUps: [
        { en: "How would you choose min-idle in production?", zh: "生产环境中你会如何选择 min-idle？" },
        { en: "Why not XAUTOCLAIM?", zh: "为什么不用 XAUTOCLAIM？" },
      ],
      refs: ["m06.consumer-recover", "m06.props"],
      testIds: ["GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed"],
    },
    {
      id: "q.m06.dlq-fields", category: "redis-streams", difficulty: "intermediate", format: "multi", lessonId: "m06-dead-letters",
      prompt: { en: "Which fields does a retries-exhausted DLQ record contain? (Select all.)", zh: "重试耗尽的 DLQ 记录包含哪些字段？（多选）" },
      options: [
        { id: "a", text: { en: "participantSubject (raw)", zh: "participantSubject（原始）" }, correct: false, why: { en: "Only a fingerprint is stored.", zh: "只存储指纹。" } },
        { id: "b", text: { en: "subjectFingerprint", zh: "subjectFingerprint" }, correct: true, why: { en: "12 hex chars of SHA-256.", zh: "SHA-256 的 12 个十六进制字符。" } },
        { id: "c", text: { en: "lastErrorClass", zh: "lastErrorClass" }, correct: true, why: { en: "Class name only.", zh: "仅类名。" } },
        { id: "d", text: { en: "the exception message", zh: "异常消息" }, correct: false, why: { en: "Could leak secrets; never stored.", zh: "可能泄露机密；从不存储。" } },
        { id: "e", text: { en: "streamEntryId, eventId, attempts, reason, deadLetteredAt", zh: "streamEntryId、eventId、attempts、reason、deadLetteredAt" }, correct: true, why: { en: "The rest of the record.", zh: "记录的其余字段。" } },
      ],
      hints: [{ en: "Read `deadLetter`.", zh: "看 `deadLetter`。" }],
      explanation: { en: "The test asserts the record contains neither the subject nor the word \"secret\" from the exception.", zh: "测试断言记录中既没有 subject，也没有异常中的 “secret” 一词。" },
      refs: ["m06.consumer-dead-letter"],
    },
    {
      id: "q.m06.dlq-db-down", category: "redis-streams", difficulty: "l4", format: "recovery", lessonId: "m06-dead-letters",
      prompt: { en: "An entry reaches max-attempts while PostgreSQL is still down, so `recordFailure` throws. What does the consumer do?", zh: "某消息达到 max-attempts 时 PostgreSQL 仍宕机，于是 `recordFailure` 抛异常。消费者会怎么做？" },
      options: [
        { id: "a", text: { en: "Dead-letters and acknowledges anyway", zh: "仍然写死信并确认" }, correct: false, why: { en: "That would acknowledge without a durable record.", zh: "那会在没有持久记录的情况下确认。" } },
        { id: "b", text: { en: "Releases the seat and acknowledges", zh: "释放座位并确认" }, correct: false, why: { en: "Compensation comes after the record.", zh: "补偿在记录之后。" } },
        { id: "c", text: { en: "Logs the error class and leaves the entry pending; a later poll finalizes it", zh: "记录错误类名并让消息保持 pending；之后的轮询完成结束流程" }, correct: true, why: { en: "The catch in handleInfrastructureFailure.", zh: "handleInfrastructureFailure 中的 catch。" } },
      ],
      hints: [{ en: "\"Nothing may be acknowledged before the durable FAILED record exists.\"", zh: "“在持久的 FAILED 记录存在之前，什么都不能确认。”" }],
      explanation: { en: "Tested by `exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`.", zh: "由 `exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten` 测试。" },
      refs: ["m06.consumer-infra"],
      testIds: ["GroupEventRegistrationRecoveryTests#exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten"],
    },
    {
      id: "q.m06.dlq-malformed", category: "redis-streams", difficulty: "foundation", format: "single", lessonId: "m06-dead-letters",
      prompt: { en: "An entry has `eventId = \"not-a-uuid\"`. How is it handled?", zh: "某消息的 `eventId = \"not-a-uuid\"`。它如何被处理？" },
      options: [
        { id: "a", text: { en: "Retried up to max-attempts", zh: "重试直到 max-attempts" }, correct: false, why: { en: "It can never succeed.", zh: "它永远不会成功。" } },
        { id: "b", text: { en: "Dead-lettered with reason MALFORMED_ENTRY and acknowledged immediately; other entries continue", zh: "以 MALFORMED_ENTRY 原因立即写入死信并确认；其他消息继续" }, correct: true, why: { en: "quarantineMalformed.", zh: "quarantineMalformed。" } },
        { id: "c", text: { en: "A FAILED row is written", zh: "写入一条 FAILED 行" }, correct: false, why: { en: "No valid event to attach it to.", zh: "没有有效的活动可关联。" } },
      ],
      hints: [{ en: "Parsing happens before resolve.", zh: "解析发生在 resolve 之前。" }],
      explanation: { en: "Tested by `malformedEntryIsDeadLetteredAndNeverBlocksValidOnes` (2 malformed entries → 2 DLQ records, the valid one confirmed).", zh: "由 `malformedEntryIsDeadLetteredAndNeverBlocksValidOnes` 测试（2 条格式错误 → 2 条 DLQ 记录，有效的那条被确认）。" },
      refs: ["m06.consumer-quarantine"],
    },
    {
      id: "q.m06.dlq-interview", category: "redis-streams", difficulty: "l4", format: "open", lessonId: "m06-dead-letters",
      prompt: { en: "Interview: \"When do you give up on a message, and what do you do when you give up?\"", zh: "面试：“你什么时候放弃一条消息？放弃时做什么？”" },
      hints: [{ en: "Poison vs transient; user, seat, evidence, privacy.", zh: "有毒 vs 暂时；用户、座位、证据、隐私。" }],
      explanation: { en: "A strong answer distinguishes poison from transient failures and covers user-facing state, resources and evidence.", zh: "好的回答区分有毒与暂时失败，并覆盖面向用户的状态、资源与证据。" },
      rubric: [
        { en: "Malformed → immediate DLQ; transient → bounded retries (5 deliveries, linear backoff)", zh: "格式错误 → 立即死信；暂时 → 有界重试（5 次投递、线性退避）" },
        { en: "Give up = FAILED/PROCESSING_FAILED row first, then DLQ, then atomic compensate + ack", zh: "放弃 = 先 FAILED/PROCESSING_FAILED 行，再 DLQ，再原子补偿 + 确认" },
        { en: "If the record can't be written, keep pending", zh: "记录写不进去时保持 pending" },
        { en: "Privacy: fingerprint + class name only; tests check logs and DLQ", zh: "隐私：只存指纹 + 类名；测试检查日志与 DLQ" },
        { en: "Limits: no replay tool, persistent non-database failures end as FAILED (a full DB outage just waits), possible duplicate DLQ record", zh: "局限：没有重放工具、持续的非数据库故障会以 FAILED 结束（数据库完全宕机时只是等待）、可能有重复的 DLQ 记录" },
      ],
      commonMistakes: [
        { en: "Dead-lettering without telling the user or returning the seat", zh: "写死信却不告知用户也不归还座位" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Malformed entries can never succeed, so they go to the dead-letter stream immediately. Infrastructure failures get five deliveries with linear backoff. When we give up we do three things in order: write a FAILED row with reason PROCESSING_FAILED so the user's status is honest, add a dead-letter record with a subject fingerprint and the error class — never the raw subject or message — and run the compensate-and-ack script so the seat comes back. If the database is still down we don't acknowledge anything; the entry stays pending. The gaps: no replay tool yet, and a persistent failure outside the database ends as FAILED, so users have to rejoin — a full database outage just leaves entries pending until it recovers.\"\n\n**中文要点：** 有毒立即死信；暂时有界重试；放弃时按顺序做三件事；记录失败则保持 pending；诚实说明缺口。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 格式错误的消息永远不会成功，所以立即进入死信 Stream。基础设施失败有五次投递、线性退避。放弃时按顺序做三件事：写入原因为 PROCESSING_FAILED 的 FAILED 行，让用户状态诚实；写一条带 subject 指纹和错误类名的死信记录——绝不含原始 subject 或消息；执行补偿并确认脚本，归还座位。如果数据库仍宕机，我们什么都不确认，消息保持 pending。缺口：还没有重放工具；数据库之外的持续性故障会以 FAILED 结束，用户需要重新报名——数据库完全宕机时消息只会保持 pending，直到恢复。",
      },
      followUps: [
        { en: "How would you build a safe replay for this DLQ?", zh: "你会如何为这个 DLQ 构建安全的重放？" },
      ],
      refs: ["m06.consumer-fail", "m06.consumer-dead-letter"],
    },
    {
      id: "q.m06.poll-schedule", category: "project", difficulty: "intermediate", format: "predict", lessonId: "m06-status-polling",
      prompt: { en: "Using `pollDelayMs(index)`, what are the waits before reads 0, 1, 2 and 9?", zh: "根据 `pollDelayMs(index)`，第 0、1、2、9 次读取之前分别等待多久？" },
      options: [
        { id: "a", text: { en: "1000, 1500, 2000, 5000 ms", zh: "1000、1500、2000、5000 毫秒" }, correct: true, why: { en: "index 0 → first delay; then the step list, last value repeats.", zh: "index 0 → 首次延迟；之后按步长列表，最后一个值重复。" } },
        { id: "b", text: { en: "1000, 1000, 1000, 1000 ms", zh: "1000、1000、1000、1000 毫秒" }, correct: false, why: { en: "The interval grows.", zh: "间隔会增长。" } },
        { id: "c", text: { en: "1000, 2000, 4000, 512000 ms (exponential)", zh: "1000、2000、4000、512000 毫秒（指数）" }, correct: false, why: { en: "Linear 0.5 s steps capped at 5 s.", zh: "以 0.5 秒线性递增，上限 5 秒。" } },
      ],
      hints: [{ en: "POLL_STEP_DELAYS_MS has 8 entries.", zh: "POLL_STEP_DELAYS_MS 有 8 个元素。" }],
      explanation: { en: "index 9 → min(8, 7) → the last step, 5000 ms. The 60 s visible budget ends the run with a final read.", zh: "index 9 → min(8, 7) → 最后一步，5000 毫秒。60 秒可见预算以一次最终读取结束轮询。" },
      refs: ["m06.poll-schedule"],
      testIds: ["pollSchedule.test.ts#reads at 1.0 s, then waits 1.5 to 4.5 s in half-second steps, then 5.0 s"],
    },
    {
      id: "q.m06.poll-status-order", category: "project", difficulty: "intermediate", format: "order", lessonId: "m06-status-polling",
      prompt: { en: "Order the checks in `getMyRegistrationStatus`.", zh: "排列 `getMyRegistrationStatus` 中的检查顺序。" },
      orderItems: [
        { en: "Event exists? (else 404)", zh: "活动存在吗？（否则 404）" },
        { en: "Active registration row in PostgreSQL? → its status", zh: "PostgreSQL 中有活跃报名行？→ 其状态" },
        { en: "Subject in the Redis admitted set? → QUEUED", zh: "subject 在 Redis 已准入集合中？→ QUEUED" },
        { en: "Latest row FAILED? → FAILED + reason", zh: "最新一行为 FAILED？→ FAILED + 原因" },
        { en: "Otherwise NOT_REGISTERED", zh: "否则 NOT_REGISTERED" },
      ],
      hints: [{ en: "Authoritative store first.", zh: "权威存储优先。" }],
      explanation: { en: "PostgreSQL first means a confirmed user never depends on Redis availability.", zh: "PostgreSQL 优先意味着已确认用户从不依赖 Redis 的可用性。" },
      refs: ["m06.status-service"],
    },
    {
      id: "q.m06.poll-read-503", category: "project", difficulty: "l4", format: "single", lessonId: "m06-status-polling",
      prompt: { en: "Why does a 503 from the status endpoint carry no `outcome` property, while a 503 from join carries `outcome: UNKNOWN`?", zh: "为什么状态接口的 503 不带 `outcome` 属性，而报名的 503 带 `outcome: UNKNOWN`？" },
      options: [
        { id: "a", text: { en: "Oversight in the exception handler", zh: "异常处理器的疏忽" }, correct: false, why: { en: "It is deliberate: `forRead` passes null.", zh: "这是有意的：`forRead` 传入 null。" } },
        { id: "b", text: { en: "A read changes no state, so there is no join outcome to report", zh: "读取不改变状态，因此没有报名结果可报告" }, correct: true, why: { en: "outcome describes whether a join may have executed.", zh: "outcome 描述的是报名是否可能已执行。" } },
        { id: "c", text: { en: "Reads are always retried by the server", zh: "读取总会由服务器重试" }, correct: false, why: { en: "No server-side retry exists.", zh: "不存在服务端重试。" } },
      ],
      hints: [{ en: "Look at `RedisAdmissionUnavailableException.forRead`.", zh: "看 `RedisAdmissionUnavailableException.forRead`。" }],
      explanation: { en: "Tested by `GroupEventAmbiguousAdmissionTests#statusReadFailureReportsNoJoinOutcome`.", zh: "由 `GroupEventAmbiguousAdmissionTests#statusReadFailureReportsNoJoinOutcome` 测试。" },
      refs: ["m07.redis-unavailable-ex", "m06.status-service"],
      testIds: ["GroupEventAmbiguousAdmissionTests#statusReadFailureReportsNoJoinOutcome"],
    },
    {
      id: "q.m06.poll-interview", category: "project", difficulty: "l4", format: "open", lessonId: "m06-status-polling",
      prompt: { en: "Interview: \"Your API returns 202. How does the client find out the result without overloading you during a flash sale?\"", zh: "面试：“你的 API 返回 202。客户端如何在抢票期间不压垮你的情况下得知结果？”" },
      hints: [{ en: "Server resolution order + client schedule + uncertainty rules.", zh: "服务端判定顺序 + 客户端计划 + 不确定性规则。" }],
      explanation: { en: "A strong answer covers both sides of the contract and the honesty rules.", zh: "好的回答覆盖契约的两端以及诚实规则。" },
      rubric: [
        { en: "Status endpoint keyed by token subject; Postgres → Redis QUEUED → FAILED + reason → NOT_REGISTERED", zh: "以 token subject 为键的状态接口；Postgres → Redis QUEUED → FAILED + 原因 → NOT_REGISTERED" },
        { en: "Bounded growing schedule (1 s, 1.5–4.5 s, 5 s; 60 s visible; paused when hidden)", zh: "有界递增计划（1 秒、1.5–4.5 秒、5 秒；60 秒可见；隐藏时暂停）" },
        { en: "Never optimistic; QUEUED ≠ waitlist; final still-queued = delayed, not failed", zh: "绝不乐观；QUEUED ≠ 候补；最终仍排队 = 延迟，不是失败" },
        { en: "Uncertain join: no auto-retry, one recovery read; 3 failed reads → unknown", zh: "不确定的报名：不自动重试，一次恢复读取；3 次读取失败 → unknown" },
      ],
      commonMistakes: [
        { en: "Fixed fast polling with no budget", zh: "固定的高频轮询且没有预算" },
        { en: "Treating 503 as failure", zh: "把 503 当作失败" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The client polls a status endpoint that only uses the token's subject. It answers from Postgres first — CONFIRMED — then QUEUED if Redis still has the admission, then FAILED with a reason, else NOT_REGISTERED. Polling is bounded: first read after one second, then the interval grows by half a second up to five, for sixty seconds of visible time, paused in background tabs — so at most around sixteen reads instead of hundreds. We never show registered before CONFIRMED, a still-queued final read is 'taking longer', three failed reads become 'unknown, check again', and a join is never auto-retried.\"\n\n**中文要点：** 服务端判定顺序；有界递增轮询；不乐观；不确定时不自动重试。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 客户端轮询一个只使用 token subject 的状态接口。它先从 Postgres 回答（CONFIRMED），若 Redis 仍有准入则 QUEUED，再是带原因的 FAILED，否则 NOT_REGISTERED。轮询有界：1 秒后首次读取，之后间隔每次增加 0.5 秒直到 5 秒，共 60 秒可见时间，后台标签页暂停——最多约 16 次读取而不是数百次。CONFIRMED 之前绝不显示已报名，最终仍排队显示“需要更久”，连续三次读取失败显示“未知，请再检查”，报名绝不自动重试。",
      },
      followUps: [
        { en: "Would you add server push? What would it cost?", zh: "你会加服务端推送吗？代价是什么？" },
      ],
      refs: ["m06.status-service", "m06.poll-schedule"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m06.xack", topic: "redis-streams", front: { en: "What does XACK do, and what does it return?", zh: "XACK 做什么？返回什么？" }, back: { en: "Removes entries from a consumer group's PEL (marks them done). Returns how many were removed: 0 if already acknowledged or never pending. It does not delete the entry from the stream.", zh: "把消息从消费者组的 PEL 中移除（标记为完成）。返回移除的条数：已确认或从未 pending 时为 0。它不会从 Stream 中删除消息。" }, ref: "m06.consumer-dead-letter" },
    { id: "fc.m06.pel", topic: "redis-streams", front: { en: "What is in the PEL for each entry?", zh: "PEL 中每条消息记录了什么？" }, back: { en: "Entry id, owner consumer, idle time since last delivery, delivery count.", zh: "消息 id、所属消费者、距上次投递的空闲时间、投递次数。" } },
    { id: "fc.m06.gt", topic: "redis-streams", front: { en: "XREADGROUP with id `>` vs `0`?", zh: "XREADGROUP 使用 id `>` 与 `0` 的区别？" }, back: { en: "`>` = new entries never delivered to the group; `0` = this consumer's own pending entries. The project uses `>` and recovers pending entries with XPENDING + XCLAIM.", zh: "`>` = 从未投递给该组的新消息；`0` = 本消费者自己的 pending 消息。项目使用 `>`，并用 XPENDING + XCLAIM 恢复 pending 消息。" }, ref: "m06.consumer-read-new" },
    { id: "fc.m06.backoff", topic: "redis-streams", front: { en: "Retry backoff formula of the consumer?", zh: "消费者的重试退避公式？" }, back: { en: "Required idle = min-idle × min(deliveryCount, maxAttempts). Defaults 30 s and 5 → 30, 60, 90, 120 s, then PROCESSING_FAILED + DLQ.", zh: "所需空闲时间 = min-idle × min(deliveryCount, maxAttempts)。默认 30 秒和 5 → 30、60、90、120 秒，然后 PROCESSING_FAILED + DLQ。" }, ref: "m06.consumer-recover" },
    { id: "fc.m06.order", topic: "redis-streams", front: { en: "Commit or XACK first?", zh: "先提交还是先 XACK？" }, back: { en: "Commit first, then XACK. A crash in between causes a redelivery, which fulfill answers with ALREADY_ACTIVE.", zh: "先提交，再 XACK。两者之间崩溃会导致重新投递，fulfill 以 ALREADY_ACTIVE 回应。" }, ref: "m06.consumer-resolve" },
    { id: "fc.m06.dlq", topic: "redis-streams", front: { en: "What goes into groupevent:registrations:dlq?", zh: "groupevent:registrations:dlq 里放什么？" }, back: { en: "Retries-exhausted entries (eventId, subjectFingerprint, attempts, lastErrorClass, reason PROCESSING_FAILED, …) and malformed entries (reason MALFORMED_ENTRY). Never raw subjects or exception text.", zh: "重试耗尽的消息（eventId、subjectFingerprint、attempts、lastErrorClass、reason PROCESSING_FAILED……）和格式错误的消息（reason MALFORMED_ENTRY）。绝不含原始 subject 或异常文本。" }, ref: "m06.consumer-dead-letter" },
    { id: "fc.m06.status-order", topic: "project", front: { en: "Status endpoint resolution order?", zh: "状态接口的判定顺序？" }, back: { en: "Event exists → active PostgreSQL row → Redis admitted (QUEUED) → latest FAILED (+reason) → NOT_REGISTERED.", zh: "活动存在 → PostgreSQL 活跃行 → Redis 已准入（QUEUED）→ 最新 FAILED（+原因）→ NOT_REGISTERED。" }, ref: "m06.status-service" },
    { id: "fc.m06.poll", topic: "project", front: { en: "Frontend poll schedule?", zh: "前端轮询计划？" }, back: { en: "1.0 s, then 1.5…4.5 s, then 5 s; 60 s visible budget; 3 consecutive failed reads → unknown; join never auto-retried.", zh: "1.0 秒，然后 1.5…4.5 秒，之后 5 秒；60 秒可见预算；连续 3 次读取失败 → unknown；报名绝不自动重试。" }, ref: "m06.poll-schedule" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m06-consumer-group", en: "Consumer group", zh: "消费者组", definition: { en: "A named cursor over a stream that delivers each new entry to one of its consumers and tracks unacknowledged entries in a PEL.", zh: "Stream 上的具名游标，把每条新消息交给组内一个消费者，并在 PEL 中跟踪未确认消息。" }, projectExample: { en: "`group-event-registration` on `groupevent:registrations`.", zh: "`groupevent:registrations` 上的 `group-event-registration`。" }, lessonIds: ["m06-streams-consumer-groups"] },
    { id: "g.m06-pel", en: "PEL (pending entries list)", zh: "PEL（待处理消息列表）", definition: { en: "Per-group list of delivered but unacknowledged entries with owner, idle time and delivery count.", zh: "每个组中已投递未确认消息的列表，含所属者、空闲时间与投递次数。" }, projectExample: { en: "Read by `recoverPending` (XPENDING) and exposed as the gauge `groupevent.stream.pending`.", zh: "由 `recoverPending`（XPENDING）读取，并以 gauge `groupevent.stream.pending` 暴露。" }, pronunciation: "pee-ee-el", lessonIds: ["m06-streams-consumer-groups", "m06-pending-recovery"] },
    { id: "g.m06-xack", en: "XACK", zh: "XACK", definition: { en: "Acknowledges entries for a group, removing them from its PEL; returns the number removed.", zh: "为某组确认消息，把它们从 PEL 中移除；返回移除的条数。" }, projectExample: { en: "After the PostgreSQL commit, and as the idempotency token in release-and-ack-group-event.lua.", zh: "在 PostgreSQL 提交之后；以及在 release-and-ack-group-event.lua 中作为幂等令牌。" }, pronunciation: "ex-ack", lessonIds: ["m06-streams-consumer-groups", "m06-consumer-loop"] },
    { id: "g.m06-xclaim", en: "XCLAIM", zh: "XCLAIM", definition: { en: "Transfers ownership of pending entries to another consumer if they have been idle at least min-idle; increments the delivery count.", zh: "若 pending 消息空闲至少 min-idle，则把其所有权转给另一个消费者；并增加投递次数。" }, projectExample: { en: "`recoverPending` claims entries idle ≥ minIdle × deliveries.", zh: "`recoverPending` 认领空闲 ≥ minIdle × 投递次数的消息。" }, pronunciation: "ex-claim", lessonIds: ["m06-pending-recovery"] },
    { id: "g.m06-dead-letter", en: "Dead-letter queue (DLQ)", zh: "死信队列（DLQ）", definition: { en: "Where messages go when processing is abandoned, to keep evidence without blocking the main queue.", zh: "放弃处理时消息的去处，在不阻塞主队列的前提下保留证据。" }, projectExample: { en: "`groupevent:registrations:dlq` (MAXLEN 10000).", zh: "`groupevent:registrations:dlq`（MAXLEN 10000）。" }, lessonIds: ["m06-dead-letters"] },
    { id: "g.m06-at-least-once", en: "At-least-once delivery", zh: "至少一次投递", definition: { en: "Every message is processed one or more times; duplicates are possible, losses are not — so processing must be idempotent.", zh: "每条消息会被处理一次或多次；可能重复，不会丢失——因此处理必须幂等。" }, projectExample: { en: "Ack after commit + idempotent fulfill and compensation.", zh: "提交后确认 + 幂等的 fulfill 与补偿。" }, lessonIds: ["m06-sync-vs-async", "m06-streams-consumer-groups", "m06-consumer-loop", "m06-status-polling"] },
  ],
}

export default bundle
