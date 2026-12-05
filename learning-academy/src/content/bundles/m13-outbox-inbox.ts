import type { ContentBundle } from "../schema"

/**
 * Module m13 — Transactional Outbox and Inbox.
 * Evidence: activity-service events/* + V5, RegistrationFulfillmentService, EventRegistrationService#cancel,
 * otc-domain-outbox.json (Outbox Event Router), notification-service consumer/* + V1, lab/DltReplayService,
 * EventsLabController (E14), recorded runs E02–E07, E12–E14, E17.
 * Verified numbers: E14 20261201-120741-e14-c601 direct committed 60 / delivered 48 / missing 12, outbox 60 / 60 / 0.
 * E04 20261201-114134-e04-8885: 23 logical events, 833 physical records, 810 duplicates, 23 effects.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m13-dual-write
    {
      id: "m13-dual-write",
      moduleId: "m13",
      order: 10,
      title: { en: "The dual-write problem", zh: "双写问题" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m11-delivery-semantics", "m04-transactions-in-spring"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "When a registration is confirmed, two things must happen: the PostgreSQL row becomes CONFIRMED, and `notification-service` must hear about it. The obvious code commits the transaction and then calls `kafkaTemplate.send(...)`. What happens when the process dies, or Kafka times out, between those two lines? And what if you swap them and publish first?",
        zh: "报名被确认时必须发生两件事：PostgreSQL 中的记录变为 CONFIRMED，并且 `notification-service` 必须得知这件事。显而易见的代码是先提交事务，再调用 `kafkaTemplate.send(...)`。如果进程在这两行之间死掉，或者 Kafka 超时，会怎样？如果把顺序反过来、先发布呢？",
      },
      prerequisiteKnowledge: {
        en: "A database transaction is atomic only inside one database (m04). Kafka delivery semantics (m11). Logical decoding emits only committed changes (m12).",
        zh: "数据库事务只在单个数据库内是原子的（m04）。Kafka 投递语义（m11）。逻辑解码只输出已提交的变更（m12）。",
      },
      naive: {
        explanation: {
          en: "Write to the database, then publish. Each call is correct on its own; together they are two writes to two systems with no shared commit.",
          zh: "先写数据库，再发布。每个调用单独看都是正确的；合在一起却是对两个系统的两次写入，没有共同的提交。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Dual write: commit, then publish", zh: "双写：先提交，再发布" },
          code: `// NOT project code
transactionTemplate.executeWithoutResult(s -> {
    registration.confirm(now);
    repository.save(registration);
});                                                     // committed
kafkaTemplate.send("events.Registration", id, json);   // crash or timeout here = event lost forever`,
        },
      },
      failure: {
        explanation: {
          en: "**Commit then publish**: a crash or broker error after the commit leaves a confirmed registration that nobody downstream ever hears about — silently. **Publish then commit**: a later rollback (seat no longer available, constraint violation) means you announced a confirmation that never happened. Retrying the publish does not help when the process itself is gone.\n\nExperiment **E14** (`20261201-120741-e14-c601`, PASS) demonstrates the first case. The lab-only UNSAFE baseline committed 60 rows and, for every 5th row, **skipped the send** to simulate a crash between commit and publish. Result: **committed 60, delivered 48, missing 12** — and the missing ids are exactly the skipped ones. The outbox variant, with the same simulated failure after commit: **committed 60, delivered 60, missing 0**. Be precise in interviews: the failure is injected deterministically, so E14 shows the *mechanism*, not a real-world loss rate.",
          zh: "**先提交再发布**：提交后崩溃或 Broker 出错，会留下一个已确认却永远没有下游知道的报名——悄无声息。**先发布再提交**：之后若回滚（座位已无、约束冲突），你就宣布了一个从未发生的确认。当进程本身已经没了，重试发布也无济于事。\n\n实验 **E14**（`20261201-120741-e14-c601`，PASS）演示了第一种情况。仅限实验的 UNSAFE 基线提交了 60 行，并对每第 5 行**跳过发送**，以模拟提交与发布之间的崩溃。结果：**提交 60、送达 48、缺失 12**——缺失的 id 恰好就是被跳过的那些。outbox 变体在提交后注入同样的失败：**提交 60、送达 60、缺失 0**。面试时要准确：失败是确定性注入的，所以 E14 展示的是*机制*，而不是真实世界的丢失率。",
        },
        playgroundId: "i-dual-write-outbox",
        mermaid: `sequenceDiagram
  participant S as Service
  participant DB as PostgreSQL
  participant K as Kafka
  S->>DB: COMMIT registration CONFIRMED
  Note over S: crash / broker timeout
  S--xK: send never happens
  Note over DB,K: DB says confirmed, Kafka never knows`,
      },
      solution: {
        en: "**Make the event part of the same transaction as the state change, and let something else deliver it.** That is the transactional outbox: insert a row describing the event into an outbox table **in the business transaction**; a separate process (here Debezium reading the WAL) publishes committed rows. Now the database commit decides both: committed transition ⇔ committed event row. Delivery becomes at-least-once (the reader can replay), which the consumer handles with an inbox (lesson 4).\n\nAlternatives rejected (case study 5): publish after commit (silent loss, E14), publish before commit (announces rollbacks), Kafka transactions + XA (Kafka transactions do not include PostgreSQL; heavy). Raw CDC on the business table (pipeline A) avoids the dual write too, but leaks table structure and cannot express intent — that is why domain events use an explicit outbox (lesson 3).\n\nThe same property was checked on the real registration path: **E02** — a rolled-back transaction left 0 outbox rows, 0 Kafka records, 0 effects; **E03** — 20 confirmed registrations gave 20 outbox rows = 20 Kafka records = 20 inbox rows = 20 intents with equal id sets; **E17** — while Connect and the consumer were down, 20/20 registrations still confirmed and 30 outbox rows waited, then 30/30 arrived after recovery.",
        zh: "**让事件成为与状态变更同一个事务的一部分，再由别的东西负责投递。** 这就是事务性 outbox：在**业务事务中**向 outbox 表插入一行描述该事件的数据；由独立的进程（这里是读取 WAL 的 Debezium）发布已提交的行。于是数据库提交同时决定了两者：转换已提交 ⇔ 事件行已提交。投递变为至少一次（读者可能重放），由消费者用 inbox 处理（第 4 课）。\n\n被否决的替代方案（案例研究 5）：提交后发布（静默丢失，E14）、提交前发布（会宣布被回滚的事）、Kafka 事务 + XA（Kafka 事务不包含 PostgreSQL；而且很重）。对业务表做原始 CDC（管道 A）也能避免双写，但会泄露表结构、无法表达意图——这就是领域事件使用显式 outbox 的原因（第 3 课）。\n\n在真实的报名路径上也检查过同样的性质：**E02**——回滚的事务留下 0 行 outbox、0 条 Kafka 记录、0 个效果；**E03**——20 笔已确认报名产生 20 行 outbox = 20 条 Kafka 记录 = 20 行 inbox = 20 条意图，id 集合完全相同；**E17**——在 Connect 与消费者宕机期间，20/20 笔报名依然确认成功，30 行 outbox 在等待，恢复后 30/30 全部到达。",
      },
      solutionMermaid: `flowchart LR
  subgraph TX[one PostgreSQL transaction]
    R[registration CONFIRMED + seat reserved]
    O[registration_domain_outbox row]
  end
  TX -->|COMMIT| WAL[(WAL)]
  WAL --> D[Debezium Outbox Event Router]
  D --> K[[events.Registration]]
  K --> N[notification-service inbox]`,
      sourceRefs: [
        {
          ref: "m13.e14-dual-write",
          note: {
            en: "The E14 UNSAFE baseline (lab-only, key-protected): commit the business row, then send to `events.LabDirect`; every K-th row `continue`s before the send — the simulated crash between commit and publish. The response reports `committedButNeverSent`.",
            zh: "E14 的 UNSAFE 基线（仅限实验、受密钥保护）：先提交业务行，再发送到 `events.LabDirect`；每第 K 行在发送前 `continue`——模拟提交与发布之间的崩溃。响应中报告 `committedButNeverSent`。",
          },
        },
        {
          ref: "m13.e14-outbox-variant",
          note: {
            en: "The safe variant: the business row and the outbox row (aggregate type `LabOutbox`, routed to `events.LabOutbox`) are inserted in one `tx.executeWithoutResult`. The same simulated failure after commit does nothing harmful: \"delivery belongs to Debezium, not to this code\".",
            zh: "安全变体：业务行与 outbox 行（聚合类型 `LabOutbox`，路由到 `events.LabOutbox`）在同一个 `tx.executeWithoutResult` 中插入。提交后的同样模拟失败不会造成任何伤害：“投递属于 Debezium，而不是这段代码”。",
          },
        },
        {
          ref: "m13.fulfill-outbox",
          note: {
            en: "The production version of the same idea: `domainOutbox.recordConfirmed(...)` is called inside the seat-reservation transaction, on the branch where `tryReserveSeat == 1` (line 106).",
            zh: "同一思路的生产版本：`domainOutbox.recordConfirmed(...)` 在预留座位的事务内、`tryReserveSeat == 1` 的分支上调用（第 106 行）。",
          },
          highlight: [102, 106, 109],
        },
      ],
      testWalkthroughIds: [
        "EventsLabControllerTests#theDualWriteBaselineCommitsRowsThatAreNeverPublishedWhenTheCrashHitsBetweenCommitAndSend",
        "EventsLabControllerTests#theOutboxVariantCommitsEveryRowTogetherWithItsOutboxRowEvenWhenTheSimulatedFailureHits",
        "wt.m13.outbox-ambient-tx",
      ],
      tradeoffs: [
        {
          option: { en: "Publish after commit", zh: "提交后发布" },
          pros: { en: "Simple, low latency.", zh: "简单、延迟低。" },
          cons: { en: "Silent loss on crash or broker failure (E14: 12 of 60 under injected failures).", zh: "崩溃或 Broker 故障时静默丢失（E14：注入失败下 60 个丢 12 个）。" },
        },
        {
          option: { en: "Transactional outbox + CDC (chosen)", zh: "事务性 outbox + CDC（本项目方案）" },
          pros: { en: "Atomic by construction; registration does not depend on Kafka (E17).", zh: "天然原子；报名不依赖 Kafka（E17）。" },
          cons: { en: "One extra insert (~1008 B WAL, +0.18 ms in E18), an outbox table with retention, a connector to operate, at-least-once delivery.", zh: "多一次插入（E18 中约 1008 B WAL、+0.18 ms），一张需要保留策略的 outbox 表，一个要运维的连接器，至少一次投递。" },
        },
        {
          option: { en: "Kafka transactions / XA", zh: "Kafka 事务 / XA" },
          pros: { en: "In theory one commit across systems.", zh: "理论上跨系统一次提交。" },
          cons: { en: "Kafka transactions do not include PostgreSQL; XA is heavy and not supported by this stack.", zh: "Kafka 事务不包含 PostgreSQL；XA 很重，而且这个技术栈不支持。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Crash right after the business commit", zh: "业务提交后立刻崩溃" }, whatHappens: { en: "The outbox row is committed with the transition; Debezium publishes it later.", zh: "outbox 行已随转换一起提交；Debezium 稍后发布它。" }, recovery: { en: "None needed.", zh: "无需处理。" } },
        { stage: { en: "Transaction rolls back", zh: "事务回滚" }, whatHappens: { en: "The outbox row disappears with it; nothing is published (E02).", zh: "outbox 行随之消失；什么都不发布（E02）。" }, recovery: { en: "None needed.", zh: "无需处理。" } },
        { stage: { en: "Kafka or Connect down for minutes", zh: "Kafka 或 Connect 宕机数分钟" }, whatHappens: { en: "Registrations keep confirming; outbox rows wait; the slot retains WAL.", zh: "报名继续确认；outbox 行等待；复制槽保留 WAL。" }, recovery: { en: "Events flow after recovery (E17: catch-up 18–130 s).", zh: "恢复后事件流动（E17：追平用时 18–130 秒）。" } },
      ],
      recall: [
        { prompt: { en: "State the dual-write problem in one sentence.", zh: "用一句话说明双写问题。" }, answer: { en: "Two writes to two systems cannot commit atomically, so a failure between them leaves one done and the other not — silently.", zh: "对两个系统的两次写入无法原子提交，所以两者之间的失败会让一个完成、另一个没完成——而且悄无声息。" } },
        { prompt: { en: "What exactly did E14 measure, and what is its limit?", zh: "E14 到底测量了什么？它的局限是什么？" }, answer: { en: "With every 5th publish skipped after commit: direct committed 60 / delivered 48 / missing 12; outbox 60 / 60 / 0. The failure is injected deterministically, so it demonstrates the mechanism, not a probability.", zh: "在提交后每第 5 次发布被跳过的情况下：直接发布 提交 60 / 送达 48 / 缺失 12；outbox 60 / 60 / 0。失败是确定性注入的，所以它展示的是机制，而不是概率。" } },
      ],
      quizIds: ["q.m13.dual-txboundary", "q.m13.dual-e14-numbers", "q.m13.dual-interview"],
      interviewIds: ["q.m13.dual-interview"],
      spoken: {
        s30: "Committing to the database and then publishing to Kafka is a dual write: if the process dies in between, the event is lost silently. We write an outbox row in the same transaction as the registration, and Debezium publishes it from the WAL. In our lab, with every fifth publish failing, the direct approach lost twelve of sixty events; the outbox lost none.",
        s60: "The dual-write problem is that a database commit and a Kafka send are two writes to two systems with no shared commit. Publish after commit and a crash loses the event; publish before and a rollback announces something that never happened. So the registration transaction inserts a row into registration_domain_outbox, and Debezium's outbox router publishes committed rows. The commit now decides both. We demonstrated it with an injected failure: direct publishing committed sixty and delivered forty-eight; the outbox delivered all sixty. The trade-off is at-least-once delivery, which the consumer handles with an inbox.",
        s120: "Here's how I'd explain it. Confirming a registration and telling another service are two writes: PostgreSQL and Kafka. No protocol we use makes them atomic. If we commit and then send, a crash or broker timeout in between leaves a confirmed registration nobody hears about. If we send first, a rollback — say the seat was gone — announces a fake confirmation. Kafka transactions don't include PostgreSQL. So we use a transactional outbox: inside the same transaction that reserves the seat and confirms the registration, we insert an event row. Debezium reads committed rows from the WAL and publishes them; a rolled-back transaction produces nothing. We measured both sides in the lab: a deliberately unsafe baseline skipped every fifth send after commit and lost exactly those twelve of sixty; the outbox variant with the same injected failure lost none. To be fair, that failure was injected deterministically, so it shows the mechanism, not a loss rate. On the real path, twenty confirmed registrations produced exactly twenty outbox rows, twenty Kafka records and twenty inbox rows, and registration kept working while Kafka Connect was down. The cost is one extra insert per transition and at-least-once delivery.",
      },
      summary: {
        keyPoints: [
          { en: "DB commit + broker send = two writes, no shared commit.", zh: "数据库提交 + Broker 发送 = 两次写入，没有共同的提交。" },
          { en: "Outbox: event row in the business transaction; a separate reader publishes.", zh: "Outbox：事件行在业务事务中；由独立的读者发布。" },
          { en: "E14: direct 60/48/12 missing vs outbox 60/60/0 (injected failure).", zh: "E14：直接发布 60/48/缺 12，outbox 60/60/0（注入失败）。" },
          { en: "Delivery becomes at-least-once → consumer needs an inbox.", zh: "投递变为至少一次 → 消费者需要 inbox。" },
        ],
        misconceptions: [
          { en: "\"Just retry the send.\" — Not if the process is gone.", zh: "“重试发送就好了。”——进程没了就重试不了。" },
          { en: "\"E14 proves 20 % of events are lost in production.\" — The loss was injected.", zh: "“E14 证明生产中会丢 20 % 的事件。”——丢失是注入的。" },
        ],
      },
      glossary: ["g.m13-dual-write", "g.m13-transactional-outbox"],
      playgrounds: ["i-dual-write-outbox"],
      experiments: ["E14", "E02", "E03", "E17"],
    },

    // ------------------------------------------------------------------ m13-domain-outbox
    {
      id: "m13-domain-outbox",
      moduleId: "m13",
      order: 20,
      title: { en: "The domain outbox in the registration transaction", zh: "报名事务中的领域 Outbox" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m13-dual-write", "m07-fulfillment-transaction"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Fulfillment can run more than once for the same participant (a reclaimed stream entry, a retry), it can roll back (Postgres says the event is full), it can compensate, and cancellation can race with it. The outbox must contain **exactly one event per real state transition** — never an event for a rollback, a compensation, a duplicate or a failure record, and never two events for one transition. Where exactly do you put the insert, and what enforces \"exactly one\"?",
        zh: "同一参与者的履约可能执行不止一次（被回收的 Stream 条目、重试），可能回滚（Postgres 显示活动已满），可能触发补偿，取消也可能与它并发。outbox 必须**对每次真实的状态转换恰好有一个事件**——回滚、补偿、重复或失败记录都不能产生事件，一次转换也绝不能产生两个事件。insert 到底该放在哪里？又由什么来保证“恰好一个”？",
      },
      prerequisiteKnowledge: {
        en: "`RegistrationFulfillmentService#fulfill` and `tryReserveSeat` (m07); Spring `TransactionTemplate` and transaction synchronization (m04).",
        zh: "`RegistrationFulfillmentService#fulfill` 与 `tryReserveSeat`（m07）；Spring `TransactionTemplate` 与事务同步（m04）。",
      },
      naive: {
        explanation: {
          en: "Naive placements: record the event in the stream consumer after `fulfill` returns (outside the transaction — a dual write again); or at the top of `fulfill` before the seat check (an event for a transition that may roll back); and catch `DuplicateKeyException` on the outbox insert \"to be idempotent\".",
          zh: "朴素的放置方式：在 `fulfill` 返回后、在 Stream 消费者中记录事件（在事务之外——又是双写）；或在 `fulfill` 开头、座位检查之前记录（为一个可能回滚的转换产生事件）；以及对 outbox 插入捕获 `DuplicateKeyException`“以实现幂等”。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: outside the transaction, swallow duplicates", zh: "朴素做法：放在事务外，吞掉重复" },
          code: `// NOT project code
Fulfillment f = fulfillment.fulfill(eventId, subject);   // transaction already committed
if (f == Fulfillment.CONFIRMED) {
    try {
        outbox.insert(confirmedEvent(...));                  // separate transaction: crash before = lost event
    } catch (DuplicateKeyException ignored) { }            // hides a real bug
}`,
        },
      },
      failure: {
        explanation: {
          en: "Outside the transaction, a crash between `fulfill` and the insert loses the event — the dual write is back. Before the seat check, a FULL rollback would still leave an event if the insert ran in another transaction, or the event would describe a state that never existed. Swallowing a unique violation hides the case where a transition was recorded twice — which the callers' guards make impossible, so it can only be a bug.",
          zh: "放在事务外，`fulfill` 与插入之间的崩溃会丢失事件——双写又回来了。放在座位检查之前，若插入在另一个事务中执行，FULL 回滚后仍会留下事件，或者事件描述了一个从未存在过的状态。吞掉唯一约束冲突会掩盖“一次转换被记录了两次”的情况——而调用方的守卫让这种情况不可能发生，所以它只能是缺陷。",
        },
      },
      solution: {
        en: "**`DomainOutboxRecorder` is called inside the transition's transaction, only on the branch where the transition happened.**\n\n- **Confirm**: in `RegistrationFulfillmentService#fulfill`, inside `transactionTemplate.execute`, after `saveAndFlush` and only when `tryReserveSeat(eventId, now) == 1`: `registration.confirm(now); domainOutbox.recordConfirmed(...)`. The FULL branch calls `status.setRollbackOnly()`, so neither the registration nor an event survives. An already-active participant returns `ALREADY_ACTIVE` before the transaction; a participant no longer admitted returns `NOT_ADMITTED` — no transaction, no event.\n- **Cancel**: in `EventRegistrationService#cancel`, inside one transaction: lock the CONFIRMED row (`lockConfirmedRegistrationId`, only when the outbox is enabled), `tryCancelRegistration == 1`, `tryReleaseSeat == 1` (otherwise throw → rollback), then `recordCancelled`. A failed seat release rolls back the cancellation *and* its event.\n- **Writer** (`DomainOutboxWriter`): plain `JdbcTemplate` insert that uses the **ambient** transaction's connection; it **refuses to run without an active transaction**.\n- **Uniqueness**: `UNIQUE (aggregatetype, aggregateid, aggregate_version)` — one logical event per transition. A violation is **not swallowed**: it fails the whole transition (counted in `otc.events.outbox.insert.failures`).\n- **Event identity**: `eventId` is a random UUID created at the transition and stored once (the row's primary key); `aggregateId` = registration id; `aggregateVersion` 1 (confirmed) or 2 (cancelled); `schemaVersion` 1; `correlationId` from MDC or a new UUID; `causationId` not used yet.\n- **Metrics after commit**: `countWhenCommitted` registers a `TransactionSynchronization.afterCommit`, so a rolled-back transaction never moves `otc.events.outbox.committed`.\n- **Feature flag**: `activity.events.domain-outbox.enabled` defaults to **false** (every method returns immediately); the events overlay sets it to true.\n- **Retention**: `DomainOutboxMaintenance` deletes rows older than 24 h in batches of 500 with `FOR UPDATE SKIP LOCKED` (max 20 batches per run). There is no \"published\" flag — publication state lives in the slot and Kafka.",
        zh: "**`DomainOutboxRecorder` 在转换所在的事务中调用，且只在转换真正发生的分支上调用。**\n\n- **确认**：在 `RegistrationFulfillmentService#fulfill` 中，`transactionTemplate.execute` 内部，`saveAndFlush` 之后，且仅当 `tryReserveSeat(eventId, now) == 1` 时：`registration.confirm(now); domainOutbox.recordConfirmed(...)`。FULL 分支调用 `status.setRollbackOnly()`，所以报名和事件都不会留下。已有有效报名的参与者在事务前返回 `ALREADY_ACTIVE`；不再处于准入状态的参与者返回 `NOT_ADMITTED`——没有事务，没有事件。\n- **取消**：在 `EventRegistrationService#cancel` 中，一个事务内：锁住 CONFIRMED 行（`lockConfirmedRegistrationId`，仅在 outbox 开启时），`tryCancelRegistration == 1`，`tryReleaseSeat == 1`（否则抛异常 → 回滚），然后 `recordCancelled`。座位释放失败会同时回滚取消*及其*事件。\n- **写入器**（`DomainOutboxWriter`）：使用**当前环境事务（ambient transaction）**连接的普通 `JdbcTemplate` 插入；**没有活动事务时拒绝执行**。\n- **唯一性**：`UNIQUE (aggregatetype, aggregateid, aggregate_version)`——每次转换一个逻辑事件。冲突**不会被吞掉**：它让整个转换失败（计入 `otc.events.outbox.insert.failures`）。\n- **事件标识**：`eventId` 是在转换时生成的随机 UUID，只存储一次（行的主键）；`aggregateId` = registration id；`aggregateVersion` 为 1（确认）或 2（取消）；`schemaVersion` 为 1；`correlationId` 来自 MDC 或新 UUID；`causationId` 暂未使用。\n- **提交后计数**：`countWhenCommitted` 注册一个 `TransactionSynchronization.afterCommit`，所以回滚的事务绝不会推动 `otc.events.outbox.committed`。\n- **功能开关**：`activity.events.domain-outbox.enabled` 默认为 **false**（每个方法立刻返回）；events 叠加配置把它设为 true。\n- **保留**：`DomainOutboxMaintenance` 以每批 500 行、`FOR UPDATE SKIP LOCKED` 删除超过 24 小时的行（每次最多 20 批）。没有“已发布”标志——发布状态存在于复制槽和 Kafka 中。",
      },
      solutionMermaid: `flowchart TD
  F[fulfill] --> A{active registration?}
  A -->|yes| AA[ALREADY_ACTIVE, no tx, no event]
  A -->|no| AD{still admitted in Redis?}
  AD -->|no| NA[NOT_ADMITTED, no event]
  AD -->|yes| TX[BEGIN: saveAndFlush registration]
  TX --> R{tryReserveSeat == 1?}
  R -->|yes| C[confirm + recordConfirmed: outbox row] --> CM[COMMIT: both or neither]
  R -->|no| RB[setRollbackOnly: no row, no event]`,
      sourceRefs: [
        {
          ref: "m13.fulfill-outbox",
          note: {
            en: "The transaction boundary: the outbox insert is between `registration.confirm(now)` and `return true`, inside `transactionTemplate.execute`. The comment says why only this branch.",
            zh: "事务边界：outbox 插入位于 `registration.confirm(now)` 与 `return true` 之间，在 `transactionTemplate.execute` 内部。注释说明了为什么只在这个分支。",
          },
          io: {
            transaction: { en: "One TransactionTemplate transaction: insert registration, conditional seat update, confirm, outbox insert.", zh: "一个 TransactionTemplate 事务：插入报名、条件更新座位、确认、插入 outbox。" },
            failure: { en: "Any exception (including an outbox unique violation) rolls everything back; `DataIntegrityViolationException` is then interpreted by the caller.", zh: "任何异常（包括 outbox 唯一约束冲突）都会回滚全部；之后由调用方解读 `DataIntegrityViolationException`。" },
          },
        },
        {
          ref: "m13.cancel-outbox",
          note: {
            en: "Cancel: the row is locked first (only when the outbox is on) so the id read is the row cancelled; `cancelled == 0` returns false (no transition, no event); a failed seat release throws → rollback of cancellation and event; the Redis seat is released only after the commit.",
            zh: "取消：先锁行（仅在 outbox 开启时），保证读到的 id 就是被取消的那一行；`cancelled == 0` 返回 false（无转换、无事件）；座位释放失败则抛异常 → 回滚取消及事件；Redis 座位只在提交后释放。",
          },
        },
        {
          ref: "m13.recorder-record",
          note: {
            en: "Microsecond truncation keeps payload and column identical; correlation id from MDC; the envelope is serialized and inserted; a failed insert is counted and rethrown; the committed counter moves only in `afterCommit`.",
            zh: "截断到微秒，让 payload 与列值一致；correlation id 来自 MDC；信封被序列化并插入；插入失败会被计数并重新抛出；已提交计数器只在 `afterCommit` 中前进。",
          },
        },
        {
          ref: "m13.writer",
          note: {
            en: "`isActualTransactionActive()` guard: an outbox row outside the transition's transaction \"would defeat the purpose\". The Javadoc explains why a unique violation must fail the transition.",
            zh: "`isActualTransactionActive()` 守卫：在转换事务之外写 outbox 行“会违背初衷”。Javadoc 解释了为什么唯一约束冲突必须让转换失败。",
          },
        },
        {
          ref: "m13.v5-table",
          note: {
            en: "Column names `id, aggregatetype, aggregateid, type, payload` are the Outbox Event Router defaults. `UNIQUE (aggregatetype, aggregateid, aggregate_version)` is the producer-side idempotency boundary.",
            zh: "列名 `id, aggregatetype, aggregateid, type, payload` 是 Outbox Event Router 的默认值。`UNIQUE (aggregatetype, aggregateid, aggregate_version)` 是生产者一侧的幂等边界。",
          },
        },
        {
          ref: "m13.outbox-maintenance",
          note: {
            en: "Bounded, concurrent-safe cleanup: `ORDER BY created_at LIMIT ? FOR UPDATE SKIP LOCKED`. The publication is INSERT-only, so these DELETEs never reach Debezium.",
            zh: "有界且并发安全的清理：`ORDER BY created_at LIMIT ? FOR UPDATE SKIP LOCKED`。publication 只含 INSERT，所以这些 DELETE 永远不会到达 Debezium。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m13.outbox-ambient-tx",
        "wt.m13.redelivered-work-item",
        "DomainOutboxIntegrationTests#theRollbackBranchWritesNothing",
        "DomainOutboxIntegrationTests#aUniqueViolationOnTheTransitionIsNotSwallowedAndFailsTheWholeTransaction",
        "DomainOutboxIntegrationTests#aFailedSeatReleaseRollsBackTheCancellationAndItsEvent",
        "DomainOutboxDisabledTests#confirmationAndCancellationWriteNoRowsAndRegisterNoMeters",
      ],
      tradeoffs: [
        {
          option: { en: "Record inside the transition branch (chosen)", zh: "在转换分支内记录（本项目方案）" },
          pros: { en: "Event ⇔ committed transition; rollbacks and duplicates produce nothing.", zh: "事件 ⇔ 已提交转换；回滚和重复不产生任何东西。" },
          cons: { en: "Business code must call the recorder at the right line; easy to forget on a new transition.", zh: "业务代码必须在正确的那一行调用记录器；新增转换时容易遗漏。" },
        },
        {
          option: { en: "Fail on unique violation (chosen) vs swallow it", zh: "唯一约束冲突时失败（本项目方案）vs 吞掉它" },
          pros: { en: "A double recording surfaces as a bug instead of hiding.", zh: "重复记录会以缺陷形式暴露，而不是被隐藏。" },
          cons: { en: "A buggy caller fails the whole registration transaction.", zh: "有缺陷的调用方会让整个报名事务失败。" },
        },
        {
          option: { en: "Retention delete (chosen) vs a published flag", zh: "按保留期删除（本项目方案）vs 已发布标志" },
          pros: { en: "Append-only, no UPDATE traffic, nothing for Debezium to filter.", zh: "只追加，没有 UPDATE 流量，Debezium 无需过滤。" },
          cons: { en: "No per-row \"published\" truth; lag is read from the slot and Kafka.", zh: "没有逐行的“已发布”事实；lag 要从复制槽和 Kafka 读取。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Postgres says FULL inside fulfill", zh: "fulfill 内 Postgres 显示 FULL" }, whatHappens: { en: "`setRollbackOnly`: no registration, no outbox row; the consumer records FAILED and compensates — still no event.", zh: "`setRollbackOnly`：没有报名、没有 outbox 行；消费者记录 FAILED 并补偿——仍然没有事件。" }, recovery: { en: "Tested: `compensationAfterAFullEventNeverPublishesAConfirmation`.", zh: "已测试：`compensationAfterAFullEventNeverPublishesAConfirmation`。" } },
        { stage: { en: "Same work item delivered twice", zh: "同一工作项投递两次" }, whatHappens: { en: "Second fulfill returns ALREADY_ACTIVE before the transaction; one outbox row, seats_taken 1.", zh: "第二次 fulfill 在事务前返回 ALREADY_ACTIVE；一行 outbox，seats_taken 为 1。" }, recovery: { en: "Nothing to do.", zh: "无需处理。" } },
        { stage: { en: "Outbox insert fails (e.g. constraint)", zh: "outbox 插入失败（如约束冲突）" }, whatHappens: { en: "The whole transition rolls back; failure counted.", zh: "整个转换回滚；失败被计数。" }, recovery: { en: "Caller retries per its own classification; a repeated violation is a bug to fix.", zh: "调用方按自己的分类重试；反复冲突是需要修复的缺陷。" } },
        { stage: { en: "Participant cancels and joins again", zh: "参与者取消后再次报名" }, whatHappens: { en: "A new registration id → a new aggregate with its own version 1.", zh: "新的 registration id → 一个新的聚合，有它自己的版本 1。" }, recovery: { en: "Tested: `aCancelledParticipantWhoJoinsAgainGetsANewAggregate`.", zh: "已测试：`aCancelledParticipantWhoJoinsAgainGetsANewAggregate`。" } },
      ],
      recall: [
        { prompt: { en: "On which exact branch is `recordConfirmed` called?", zh: "`recordConfirmed` 到底在哪个分支上调用？" }, answer: { en: "Inside the fulfill transaction, after `saveAndFlush`, when `tryReserveSeat(eventId, now) == 1`, right after `registration.confirm(now)`.", zh: "在 fulfill 事务内、`saveAndFlush` 之后、`tryReserveSeat(eventId, now) == 1` 时，紧接在 `registration.confirm(now)` 之后。" } },
        { prompt: { en: "Why is the committed counter incremented in afterCommit?", zh: "为什么已提交计数器在 afterCommit 中增加？" }, answer: { en: "So a transaction that inserts the row and then rolls back never counts as a committed event.", zh: "这样插入了行又回滚的事务永远不会被计为已提交事件。" } },
        { prompt: { en: "What happens if the outbox insert hits the unique constraint?", zh: "如果 outbox 插入撞上唯一约束会怎样？" }, answer: { en: "`DataIntegrityViolationException` propagates, the transition rolls back, `otc.events.outbox.insert.failures` +1. It is never swallowed because the callers' guards make it impossible unless there is a bug.", zh: "`DataIntegrityViolationException` 向上抛出，转换回滚，`otc.events.outbox.insert.failures` +1。它绝不会被吞掉，因为除非有缺陷，否则调用方的守卫让它不可能发生。" } },
      ],
      quizIds: ["q.m13.outbox-txboundary", "q.m13.outbox-findbug", "q.m13.outbox-counter", "q.m13.outbox-interview"],
      exerciseId: "ex.transactional-outbox",
      interviewIds: ["q.m13.outbox-interview"],
      spoken: {
        s30: "The outbox insert happens inside the same transaction that reserves the seat, and only on the branch where the seat was actually reserved. A unique constraint on aggregate type, aggregate id and version means one event per transition, and the writer refuses to run without a transaction.",
        s60: "In fulfill, one TransactionTemplate inserts the registration, runs the conditional seat update, and only if that updated one row confirms the registration and records RegistrationConfirmed in the outbox. If the event is full we set rollback-only, so there's neither a registration nor an event. Duplicates return before the transaction. Cancellation does the same with version two, after the seat release succeeds. The writer uses the ambient transaction's connection and throws if there's none, a unique constraint on the transition guarantees one logical event, and the metric is counted only after commit. The feature is off by default and enabled by the events overlay.",
        s120: "The goal is exactly one event per real transition. So the recorder lives inside the transition, not around it. For confirmation: fulfill first returns early for an already-active or no-longer-admitted participant — no transaction, no event. Then one transaction inserts the registration and runs tryReserveSeat; only if it returns one do we confirm and call recordConfirmed. Otherwise we mark rollback-only, and the compensation path that follows records FAILED but never an event. For cancellation, we lock the confirmed row, cancel, release the seat — if that fails we throw and roll back the event too — and record version two. The writer is a JdbcTemplate insert on the ambient connection and refuses to run outside a transaction. The outbox table has a unique constraint on aggregate type, id and version; we don't swallow a violation, because our guards make it impossible, so a violation means a bug and should fail loudly. The event id is a random UUID created once at the transition, the payload is the full versioned envelope, and the committed metric uses an after-commit hook. Integration tests cover rollback, redelivery, compensation, cancellation and the unique violation. Cost in the lab: about a kilobyte of extra WAL and a fifth of a millisecond per registration.",
      },
      summary: {
        keyPoints: [
          { en: "recordConfirmed: inside fulfill's transaction, only when tryReserveSeat == 1.", zh: "recordConfirmed：在 fulfill 的事务内，仅当 tryReserveSeat == 1。" },
          { en: "Writer requires an active transaction; uniqueness per (type, id, version) never swallowed.", zh: "写入器要求有活动事务；(type, id, version) 唯一性冲突绝不吞掉。" },
          { en: "Metrics after commit; feature flag off by default.", zh: "提交后才计数；功能开关默认关闭。" },
          { en: "Retention cleanup in bounded SKIP LOCKED batches; no published flag.", zh: "以有界的 SKIP LOCKED 批次做保留清理；没有已发布标志。" },
        ],
        misconceptions: [
          { en: "\"Insert the event after the service call returns.\" — That is a dual write again.", zh: "“在服务调用返回后插入事件。”——那又是双写。" },
          { en: "\"Catch DuplicateKeyException to be idempotent.\" — Idempotency comes from the guards; a violation is a bug.", zh: "“捕获 DuplicateKeyException 实现幂等。”——幂等来自守卫；冲突就是缺陷。" },
        ],
      },
      glossary: ["g.m13-transactional-outbox", "g.m13-event-id"],
      playgrounds: ["i-dual-write-outbox"],
      experiments: ["E03", "E02", "E18"],
    },

    // ------------------------------------------------------------------ m13-outbox-event-router
    {
      id: "m13-outbox-event-router",
      moduleId: "m13",
      order: 30,
      title: { en: "Debezium Outbox Event Router and the event contract", zh: "Debezium Outbox Event Router 与事件契约" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m13-domain-outbox", "m12-debezium-kafka-connect"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An outbox row in PostgreSQL is not yet a useful Kafka message. Debezium's raw output would be a change envelope (`before`/`after`/`op`) of the outbox table, on a topic named after the table — consumers would depend on the table layout. We want a clean domain event on `events.Registration`, keyed by registration id, whose value is the versioned envelope — and a consumer that keeps working when the producer adds a field.",
        zh: "PostgreSQL 中的一行 outbox 还不是有用的 Kafka 消息。Debezium 的原始输出会是 outbox 表的变更信封（`before`/`after`/`op`），落在以表名命名的 Topic 上——消费者会依赖表结构。我们想要的是 `events.Registration` 上一个干净的领域事件，以 registration id 为 key，value 是带版本的信封——并且生产者新增字段时消费者依然能工作。",
      },
      prerequisiteKnowledge: {
        en: "The outbox table (previous lesson); Debezium connectors and converters (m12); partition keys (m11).",
        zh: "outbox 表（上一课）；Debezium 连接器与转换器（m12）；分区键（m11）。",
      },
      naive: {
        explanation: {
          en: "Naive: capture the outbox table with a plain CDC connector and let consumers read `after.payload` from Debezium envelopes on `otcob.public.registration_domain_outbox`; or skip the outbox and let consumers read raw CDC of `event_registrations`.",
          zh: "朴素做法：用普通 CDC 连接器捕获 outbox 表，让消费者从 `otcob.public.registration_domain_outbox` 上的 Debezium 信封中读取 `after.payload`；或者干脆不要 outbox，让消费者读取 `event_registrations` 的原始 CDC。",
        },
      },
      failure: {
        explanation: {
          en: "Raw CDC of a business table leaks its schema to every consumer: renaming a column breaks another team, and a row update (\"status changed\") cannot say *why* (confirmed? compensated? admin fix?). Reading Debezium envelopes of the outbox table couples consumers to Debezium's format, the topic name to the table name, and the key to the outbox primary key (event id) — losing per-registration ordering.",
          zh: "业务表的原始 CDC 会把表结构泄露给每个消费者：改个列名就会搞坏别的团队；而一次行更新（“状态变了”）无法说明*原因*（确认？补偿？管理员修正？）。读取 outbox 表的 Debezium 信封则会让消费者耦合于 Debezium 的格式、Topic 名耦合于表名、key 耦合于 outbox 主键（事件 id）——失去按报名的顺序。",
        },
      },
      solution: {
        en: "**The Outbox Event Router SMT** (`io.debezium.transforms.outbox.EventRouter`) in `otc-domain-outbox.json` reshapes each inserted outbox row:\n\n| Setting | Value | Effect |\n|---|---|---|\n| `route.by.field` + `route.topic.replacement` | `aggregatetype` → `events.${routedByValue}` | `Registration` → topic **`events.Registration`** (the lab's E14 rows with `LabOutbox` go to `events.LabOutbox`) |\n| `table.field.event.key` | `aggregateid` | Kafka key = registration id (per-registration order) |\n| `table.field.event.id` / `event.type` / `event.payload` | `id` / `type` / `payload` | default column mapping |\n| `table.expand.json.payload` | `true` | value is the JSON envelope object, not a string |\n| `table.fields.additional.placement` | `id:header:eventId, type:header:eventType, schema_version:header:schemaVersion, aggregate_version:header:aggregateVersion, occurred_at:header:occurredAt, correlation_id:header:correlationId` | observability headers |\n| `route.tombstone.on.empty.payload` | `false` | no tombstones |\n\nPlus `skipped.operations: t,u,d` and the INSERT-only publication: only inserts become events; retention deletes are invisible. Key converter `StringConverter`.\n\n**Explicit domain events vs raw CDC (ADR-3)**: the cache needs \"row X now has revision R\" → raw CDC of `group_events` (pipeline A). Downstream business processing needs \"registration R was confirmed\" → an explicit, versioned contract chosen by the application (pipeline B), stable across table refactors.\n\n**The contract** (`RegistrationEventEnvelope`, schema version 1): `eventId, eventType, aggregateType, aggregateId, aggregateVersion, occurredAt, schemaVersion, correlationId, causationId, payload{registrationId, groupEventId, participantRef, status}`. `participantRef` is a pseudonymous subject — no name, e-mail or token.\n\n**Compatibility (ADR-10)**: `EventParser` is a tolerant reader — accepts `schemaVersion` 1 and the additive 2, ignores unknown fields, unwraps a JSON-string-wrapped value once, treats a missing optional field as null (the captured sample shows the router omits a null `causationId`). Any other version → `UnsupportedSchemaException`; any other violation (missing field, status not matching type, `aggregateId ≠ payload.registrationId`, version < 1) → `InvalidEventException`. Both are non-retryable → DLT. Rollout rule from the runbook: **deploy the consumer first, then the producer.** No schema registry (one producer, one consumer).",
        zh: "`otc-domain-outbox.json` 中的 **Outbox Event Router SMT**（`io.debezium.transforms.outbox.EventRouter`）对每行插入的 outbox 数据重新塑形：\n\n| 配置 | 值 | 效果 |\n|---|---|---|\n| `route.by.field` + `route.topic.replacement` | `aggregatetype` → `events.${routedByValue}` | `Registration` → Topic **`events.Registration`**（实验 E14 中 `LabOutbox` 的行去往 `events.LabOutbox`） |\n| `table.field.event.key` | `aggregateid` | Kafka key = registration id（按报名有序） |\n| `table.field.event.id` / `event.type` / `event.payload` | `id` / `type` / `payload` | 默认列映射 |\n| `table.expand.json.payload` | `true` | value 是 JSON 信封对象，而不是字符串 |\n| `table.fields.additional.placement` | `id:header:eventId, type:header:eventType, schema_version:header:schemaVersion, aggregate_version:header:aggregateVersion, occurred_at:header:occurredAt, correlation_id:header:correlationId` | 用于可观测性的 headers |\n| `route.tombstone.on.empty.payload` | `false` | 不产生墓碑 |\n\n再加上 `skipped.operations: t,u,d` 和只含 INSERT 的 publication：只有插入会变成事件；保留期删除不可见。key 转换器为 `StringConverter`。\n\n**显式领域事件 vs 原始 CDC（ADR-3）**：缓存需要“X 行现在的修订号是 R” → `group_events` 的原始 CDC（管道 A）。下游业务处理需要“报名 R 已确认” → 由应用选定的、显式且带版本的契约（管道 B），在表重构时保持稳定。\n\n**契约**（`RegistrationEventEnvelope`，schema 版本 1）：`eventId, eventType, aggregateType, aggregateId, aggregateVersion, occurredAt, schemaVersion, correlationId, causationId, payload{registrationId, groupEventId, participantRef, status}`。`participantRef` 是假名化的 subject——不含姓名、邮箱或令牌。\n\n**兼容性（ADR-10）**：`EventParser` 是宽容读者——接受 `schemaVersion` 1 与追加式的 2，忽略未知字段，对被包装成 JSON 字符串的 value 拆包一次，把缺失的可选字段当作 null（捕获的样本显示 router 会省略 null 的 `causationId`）。其他版本 → `UnsupportedSchemaException`；其他违规（缺字段、status 与类型不符、`aggregateId ≠ payload.registrationId`、版本 < 1）→ `InvalidEventException`。两者都不可重试 → DLT。runbook 中的发布规则：**先部署消费者，再部署生产者。** 没有 schema registry（一个生产者、一个消费者）。",
      },
      solutionMermaid: `flowchart LR
  ROW[(outbox row: id, aggregatetype=Registration, aggregateid=R, type, payload jsonb)] --> SMT[EventRouter SMT]
  SMT -->|topic events.Registration| K[[Kafka]]
  SMT -->|key = R StringConverter| K
  SMT -->|value = expanded payload envelope| K
  SMT -->|headers eventId, eventType, schemaVersion, ...| K
  K --> P[EventParser: v1, v2 ok; others -> DLT]`,
      sourceRefs: [
        {
          ref: "m13.outbox-router",
          note: {
            en: "Every router setting in one place. Note `route.topic.replacement: events.${routedByValue}` and `table.expand.json.payload: true`.",
            zh: "所有 router 配置都在这里。注意 `route.topic.replacement: events.${routedByValue}` 与 `table.expand.json.payload: true`。",
          },
        },
        {
          ref: "m12.connector-outbox",
          note: {
            en: "The rest of the connector: its own slot `dbz_outbox_slot`, publication `dbz_outbox_pub`, `skipped.operations: t,u,d`, `tombstones.on.delete: false`.",
            zh: "连接器的其余部分：自己的复制槽 `dbz_outbox_slot`、publication `dbz_outbox_pub`、`skipped.operations: t,u,d`、`tombstones.on.delete: false`。",
          },
        },
        {
          ref: "m13.sample-outbox-message",
          note: {
            en: "A synthetic capture of what the router emits: string key, headers, expanded value. Its note warns that a null `causationId` is omitted from the value, so consumers must read a missing field as null.",
            zh: "router 输出内容的合成捕获：字符串 key、headers、展开的 value。其说明提醒：null 的 `causationId` 会被从 value 中省略，所以消费者必须把缺失字段当作 null。",
          },
        },
        {
          ref: "m13.envelope",
          note: { en: "The producer-side record of the contract, schema version 1.", zh: "契约在生产者一侧的 record，schema 版本 1。" },
        },
        {
          ref: "m13.parser-parse-node",
          note: {
            en: "The consumer-side contract checks: supported versions, required fields, `eventType.status().equals(status)`, `aggregateId.equals(registrationId)`, `aggregateVersion >= 1`. Optional fields via `optionalText` (missing or null → null).",
            zh: "消费者一侧的契约检查：支持的版本、必填字段、`eventType.status().equals(status)`、`aggregateId.equals(registrationId)`、`aggregateVersion >= 1`。可选字段通过 `optionalText` 读取（缺失或 null → null）。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m13.envelope-contract",
        "EventParserTest#rejectsAnUnsupportedSchemaVersionWithoutRetryableSemantics",
        "EventParserTest#acceptsAdditiveSchemaVersion2AndIgnoresUnknownFields",
        "EventParserTest#unwrapsAJsonStringWrapper",
        "KafkaConsumerIntegrationTest#anAdditiveSchemaVersion2EventIsProcessedLikeVersion1",
        "KafkaConsumerIntegrationTest#anUnsupportedSchemaVersionAndAMissingFieldAreDeadLetteredWithoutRetry",
      ],
      tradeoffs: [
        {
          option: { en: "Explicit domain outbox + router (chosen for business events)", zh: "显式领域 outbox + router（业务事件采用）" },
          pros: { en: "Stable versioned contract, intent expressed, key and topic chosen by the domain.", zh: "稳定且带版本的契约，表达了意图，key 和 Topic 由领域决定。" },
          cons: { en: "Extra insert and table; the application must remember to record events.", zh: "多一次插入和一张表；应用必须记得记录事件。" },
        },
        {
          option: { en: "Raw table CDC (chosen only for cache invalidation)", zh: "原始表 CDC（仅缓存失效采用）" },
          pros: { en: "Zero application code; every committed change captured.", zh: "零应用代码；每次已提交变更都被捕获。" },
          cons: { en: "Leaks schema, no intent, every row update is an event.", zh: "泄露表结构，没有意图，每次行更新都是一个事件。" },
        },
        {
          option: { en: "schemaVersion in the envelope (chosen) vs schema registry", zh: "在信封中放 schemaVersion（本项目方案）vs schema registry" },
          pros: { en: "No extra infrastructure for one producer and one consumer.", zh: "一个生产者一个消费者时不需要额外基础设施。" },
          cons: { en: "Compatibility is enforced by convention and tests, not by a central registry.", zh: "兼容性靠约定和测试保证，而不是中心化的 registry。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Producer deployed with schemaVersion 3 before the consumer", zh: "生产者先于消费者部署了 schemaVersion 3" }, whatHappens: { en: "`UnsupportedSchemaException` → every event to the DLT (E13: v99 → 5 dead letters).", zh: "`UnsupportedSchemaException` → 每个事件都进入 DLT（E13：v99 → 5 条死信）。" }, recovery: { en: "Deploy the consumer first; republish dead letters after the fix.", zh: "先部署消费者；修复后重新发布死信。" } },
        { stage: { en: "Producer adds an optional field (v2, additive)", zh: "生产者新增一个可选字段（v2，追加式）" }, whatHappens: { en: "Ignored by the tolerant reader; processed like v1 (E13: 5 + 5 applied).", zh: "被宽容读者忽略；按 v1 处理（E13：5 + 5 条被应用）。" }, recovery: { en: "None.", zh: "无需处理。" } },
        { stage: { en: "Null causationId omitted by the router", zh: "router 省略了 null 的 causationId" }, whatHappens: { en: "`optionalText` returns null for a missing field.", zh: "`optionalText` 对缺失字段返回 null。" }, recovery: { en: "Nothing breaks.", zh: "不会出问题。" } },
      ],
      recall: [
        { prompt: { en: "Which setting turns aggregatetype `Registration` into topic `events.Registration`?", zh: "哪个配置把 aggregatetype `Registration` 变成 Topic `events.Registration`？" }, answer: { en: "`transforms.outbox.route.by.field: aggregatetype` with `route.topic.replacement: events.${routedByValue}`.", zh: "`transforms.outbox.route.by.field: aggregatetype` 配合 `route.topic.replacement: events.${routedByValue}`。" } },
        { prompt: { en: "Why use raw CDC for the cache but an outbox for registration events?", zh: "为什么缓存用原始 CDC，而报名事件用 outbox？" }, answer: { en: "The cache only needs \"row changed, revision R\"; downstream services need an intentful, versioned fact that survives table refactors.", zh: "缓存只需要“行变了，修订号 R”；下游服务需要一个有意图、带版本、能扛住表重构的事实。" } },
        { prompt: { en: "What is the deployment order for a schema change?", zh: "schema 变更的部署顺序是什么？" }, answer: { en: "Consumer first (accepts the new version), then producer.", zh: "先部署消费者（接受新版本），再部署生产者。" } },
      ],
      quizIds: ["q.m13.router-topic", "q.m13.router-cdc-vs-outbox", "q.m13.router-interview"],
      interviewIds: ["q.m13.router-interview"],
      spoken: {
        s30: "Debezium's outbox event router turns each inserted outbox row into a domain event: the aggregate type picks the topic, events.Registration; the aggregate id is the key; and the JSON payload column becomes the message value. Consumers see a versioned contract, not our table.",
        s60: "We capture only the outbox table, inserts only, and apply Debezium's EventRouter transform. aggregatetype routes to events dot the value, so Registration goes to events.Registration; aggregateid becomes the key, so one registration stays ordered; the payload column is expanded into the value, and the event id, type and schema version are copied into headers. The envelope carries schemaVersion; the consumer accepts versions one and two and ignores unknown fields, and anything else is dead-lettered — so we deploy consumers before producers. We use raw CDC only for cache invalidation, where 'the row changed' is exactly what's needed.",
        s120: "There are two different abstractions in our system. For the cache, a raw change record of group_events is perfect — it only needs the id and revision. For downstream business processing, a raw row change is the wrong thing: it leaks the schema and can't say why something changed. So registration transitions write an explicit envelope into the outbox, and the outbox connector uses Debezium's EventRouter. It routes by aggregatetype with the replacement events dot routed value, giving events.Registration; it takes the key from aggregateid, the registration id, so partition order is per registration; it expands the JSON payload into the value; and it puts event id, type, schema version, aggregate version, occurred-at and correlation id into headers. Only inserts are captured, so retention deletes never become events. The envelope has a schemaVersion; the consumer's parser is a tolerant reader — v1 and additive v2, unknown fields ignored, a missing optional field read as null — and an unsupported version or a contract violation like a status that doesn't match the event type is non-retryable and goes to the DLT. A contract test on the producer side checks the envelope satisfies exactly those consumer rules. No schema registry, because it's one producer and one consumer.",
      },
      summary: {
        keyPoints: [
          { en: "EventRouter: aggregatetype → topic, aggregateid → key, payload → value, columns → headers.", zh: "EventRouter：aggregatetype → Topic，aggregateid → key，payload → value，列 → headers。" },
          { en: "Only inserts are events (publication + skipped.operations).", zh: "只有插入才是事件（publication + skipped.operations）。" },
          { en: "Explicit domain events for business, raw CDC for the cache (ADR-3).", zh: "业务用显式领域事件，缓存用原始 CDC（ADR-3）。" },
          { en: "schemaVersion 1/2 accepted, others → DLT; consumer deploys first.", zh: "接受 schemaVersion 1/2，其他 → DLT；消费者先部署。" },
        ],
        misconceptions: [
          { en: "\"The topic is named after the outbox table.\" — The router routes by aggregatetype.", zh: "“Topic 以 outbox 表命名。”——router 按 aggregatetype 路由。" },
          { en: "\"The key is the event id.\" — It is the aggregate (registration) id.", zh: "“key 是事件 id。”——它是聚合（报名）id。" },
        ],
      },
      glossary: ["g.m13-outbox-event-router", "g.m13-schema-version"],
      playgrounds: ["i-dual-write-outbox", "l-end-to-end"],
      experiments: ["E13", "E03"],
    },

    // ------------------------------------------------------------------ m13-inbox-idempotent-consumer
    {
      id: "m13-inbox-idempotent-consumer",
      moduleId: "m13",
      order: 40,
      title: { en: "The transactional inbox: an idempotent consumer", zh: "事务性 Inbox：幂等消费者" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m13-outbox-event-router", "m11-delivery-semantics", "m07-invariants-idempotency"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Delivery is at-least-once at every hop: Debezium replays after a restart, a rebalance redelivers uncommitted offsets, a crash between commit and ack redelivers, an operator republishes a dead letter. The same `RegistrationConfirmed` may arrive 2, 10 or 500 times — sometimes concurrently on different threads. The participant must still get **one** notification intent and the projection must be correct. How does the consumer recognise a duplicate safely?",
        zh: "每一跳都是至少一次投递：Debezium 重启后重放，Rebalance 重新投递未提交的 offset，提交与 ack 之间崩溃会重新投递，运维人员会重新发布死信。同一个 `RegistrationConfirmed` 可能到达 2 次、10 次或 500 次——有时还在不同线程上并发到达。参与者仍然只能得到**一条**通知意图，投影也必须正确。消费者如何安全地识别重复？",
      },
      prerequisiteKnowledge: {
        en: "At-least-once and ack-after-commit (m11); unique constraints and how PostgreSQL handles concurrent inserts of the same key (m04); idempotency (m07).",
        zh: "至少一次与提交后 ack（m11）；唯一约束以及 PostgreSQL 如何处理相同 key 的并发插入（m04）；幂等性（m07）。",
      },
      naive: {
        explanation: {
          en: "Naive deduplication: `SELECT` whether the event id was seen, and if not, process and insert it — or keep a `Set<UUID>` in memory, or in Redis.",
          zh: "朴素的去重：先 `SELECT` 看这个事件 id 是否见过，没见过就处理并插入——或者在内存里维护一个 `Set<UUID>`，或者放在 Redis 里。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Check-then-insert dedup", zh: "先查后插的去重" },
          code: `// NOT project code
if (jdbc.queryForObject("SELECT count(*) FROM seen WHERE event_id = ?", Long.class, id) == 0) {
    insertIntent(event);                                   // two threads can both get here
    jdbc.update("INSERT INTO seen (event_id) VALUES (?)", id);
}`,
        },
      },
      failure: {
        explanation: {
          en: "Two deliveries of the same event on two threads both read count 0 and both insert an intent: a **check-then-act race**. An in-memory set is lost on restart (exactly when redeliveries happen) and is per-instance. A Redis set is a second store that can fail independently of the database commit — the dedup mark and the effect are again a dual write.",
          zh: "同一事件在两个线程上的两次投递都读到 count 为 0，都插入了意图：**先检查后执行的竞态**。内存中的集合在重启时丢失（恰恰是重新投递发生的时候），而且只属于单个实例。Redis 集合是第二个存储，可能独立于数据库提交而失败——去重标记与效果又成了双写。",
        },
        playgroundId: "j-inbox",
      },
      solution: {
        en: "**Let a PostgreSQL primary key decide, in the same transaction as the effect** (`InboxEventProcessor`, ADR-5):\n\n```\nBEGIN\n  INSERT INTO inbox_events (consumer, event_id) ... ON CONFLICT (consumer, event_id) DO NOTHING\n     -- 0 rows -> duplicate: return, no effect\n  upsert registration_projection ... WHERE stored aggregate_version < new\n  INSERT INTO notification_intents ... ON CONFLICT (source_event_id) DO NOTHING   -- only if the projection changed\n  UPDATE inbox_events SET processed_at = clock_timestamp()\nCOMMIT\nacknowledge the offset\n```\n\n- **No check-then-insert, no lock, no cache.** A concurrent inserter of the same key waits for the first transaction (unique-index behaviour) and then inserts nothing. 50 concurrent deliveries of one event id from 50 threads → 1 fresh, 49 duplicates, 1 inbox row, 1 intent (`InboxEventProcessorTest`).\n- **Why the inbox row must share the transaction with the effect**: if the inbox row committed and the effect did not, the event would be marked seen without effect (loss); if the effect committed without the inbox row, a redelivery would apply it again (duplicate). One transaction makes \"seen\" and \"done\" the same fact.\n- **Second lines of defence**: `notification_intents.source_event_id UNIQUE` and the version guard on the projection.\n- **Key is `(consumer, event_id)`** so another consumer identity can process the same event independently.\n- **Retention**: `InboxMaintenance` deletes rows older than 7 days (≥ the Kafka topic retention, so the record cannot be redelivered from Kafka anymore); the version guard and the intent unique index still protect older events. Counters (`otc.consumer.events{outcome}`) move only after the commit.\n- **Lab baseline**: `UNSAFE_NO_INBOX` (refused unless `notification.perf-lab.enabled=true`) visibly duplicates effects, so experiments can tell \"no duplicates arrived\" from \"duplicates were absorbed\".\n\n**Evidence — E04** (`20261201-114134-e04-8885`, PASS): one event with 10, 100 and 500 extra copies → 1 inbox row each, duplicate counter +10/+100/+500; a burst of 20 events with **200 extra copies in total** → 20 inbox rows, 20 projections, 20 intents. Totals: **23 logical events, 833 physical Kafka records, 810 duplicate deliveries, 23 business effects — zero additional effects.** (The case-study text says \"200 interleaved copies each\"; the recorded config is `burstDuplicates: 200` in total, which is what makes 610 + 200 = 810.)",
        zh: "**让 PostgreSQL 主键来决定，并且与效果放在同一事务中**（`InboxEventProcessor`，ADR-5）：\n\n```\nBEGIN\n  INSERT INTO inbox_events (consumer, event_id) ... ON CONFLICT (consumer, event_id) DO NOTHING\n     -- 0 行 -> 重复：返回，不产生效果\n  upsert registration_projection ... WHERE 已存 aggregate_version < 新版本\n  INSERT INTO notification_intents ... ON CONFLICT (source_event_id) DO NOTHING   -- 仅当投影发生变化\n  UPDATE inbox_events SET processed_at = clock_timestamp()\nCOMMIT\n确认 offset\n```\n\n- **不先查后插，不加锁，不用缓存。** 相同 key 的并发插入者会等待第一个事务（唯一索引的行为），然后什么都不插入。50 个线程并发投递同一事件 id → 1 次新处理、49 次重复、1 行 inbox、1 条意图（`InboxEventProcessorTest`）。\n- **为什么 inbox 行必须与效果共享事务**：如果 inbox 行提交了而效果没有，事件就被标记为“已见”却没有效果（丢失）；如果效果提交了而 inbox 行没有，重新投递会再次应用它（重复）。一个事务让“已见”与“已做”成为同一个事实。\n- **第二道防线**：`notification_intents.source_event_id UNIQUE` 以及投影上的版本守卫。\n- **主键是 `(consumer, event_id)`**，因此另一个消费者身份可以独立处理同一事件。\n- **保留**：`InboxMaintenance` 删除超过 7 天的行（≥ Kafka Topic 的保留期，此后 Kafka 已无法再投递该记录）；版本守卫和意图唯一索引仍保护更旧的事件。计数器（`otc.consumer.events{outcome}`）只在提交后才变化。\n- **实验基线**：`UNSAFE_NO_INBOX`（除非 `notification.perf-lab.enabled=true`，否则被拒绝）会明显地重复产生效果，这样实验就能区分“没有重复到达”和“重复被吸收了”。\n\n**证据——E04**（`20261201-114134-e04-8885`，PASS）：一个事件分别带 10、100、500 份额外副本 → 每次 1 行 inbox，重复计数器 +10/+100/+500；20 个事件的突发**共带 200 份额外副本** → 20 行 inbox、20 条投影、20 条意图。合计：**23 个逻辑事件、833 条物理 Kafka 记录、810 次重复投递、23 个业务效果——零额外效果。**（案例研究正文写的是“每个 200 份交错副本”；录制的配置是总共 `burstDuplicates: 200`，这样才有 610 + 200 = 810。）",
      },
      solutionMermaid: `sequenceDiagram
  participant T1 as delivery 1
  participant T2 as delivery 2 (same event id)
  participant DB as notification_db
  T1->>DB: BEGIN; INSERT inbox ON CONFLICT DO NOTHING (1 row)
  T2->>DB: BEGIN; INSERT inbox ... (waits on the unique index)
  T1->>DB: projection upsert, intent insert, COMMIT
  DB-->>T2: conflict resolved: 0 rows
  T2->>DB: COMMIT (no effect), counted duplicate`,
      sourceRefs: [
        {
          ref: "m13.inbox-doc",
          note: {
            en: "The Javadoc states the boundary: \"PostgreSQL uniqueness is the correctness boundary: there is no in-memory set, no cache and no check-then-insert\". Read the four SQL constants.",
            zh: "Javadoc 写明了边界：“PostgreSQL 唯一性是正确性的边界：没有内存集合、没有缓存、没有先查后插”。读四个 SQL 常量。",
          },
        },
        {
          ref: "m13.inbox-apply",
          note: {
            en: "`inserted == 0` → `duplicateEvent()` before any effect (line 98). The intent is inserted only when `projectionRows == 1` (line 109). `faults.beforeCommit()` marks the crash point (line 119).",
            zh: "`inserted == 0` → 在任何效果之前返回 `duplicateEvent()`（第 98 行）。只有 `projectionRows == 1` 时才插入意图（第 109 行）。`faults.beforeCommit()` 标出崩溃点（第 119 行）。",
          },
          highlight: [97, 98, 109, 119, 121],
          io: {
            transaction: { en: "Runs inside `transaction.execute` (timeout 15 s) in `process`.", zh: "在 `process` 中的 `transaction.execute`（超时 15 秒）内运行。" },
            output: { en: "`ProcessingResult(duplicate, projectionRows, intentRows)`.", zh: "`ProcessingResult(duplicate, projectionRows, intentRows)`。" },
          },
        },
        {
          ref: "m13.inbox-process",
          note: {
            en: "Counters are touched only after the transaction returned, so a rolled-back attempt is never counted.",
            zh: "计数器只在事务返回后才变化，所以回滚的尝试永远不会被计数。",
          },
        },
        {
          ref: "m13.inbox-migration",
          note: {
            en: "`PRIMARY KEY (consumer, event_id)`, `source_event_id UNIQUE`, and the comment: \"Nothing is ever sent to anybody; the row is the observable downstream business effect.\"",
            zh: "`PRIMARY KEY (consumer, event_id)`、`source_event_id UNIQUE`，以及注释：“从不向任何人发送任何东西；这一行就是可观测的下游业务效果。”",
          },
        },
        {
          ref: "m13.inbox-maintenance-doc",
          note: {
            en: "Why deleting inbox rows is acceptable: retention ≥ the Kafka topic retention, plus the version guard and the intent unique index for already-applied events.",
            zh: "为什么删除 inbox 行是可接受的：保留期 ≥ Kafka Topic 的保留期，再加上对已应用事件的版本守卫和意图唯一索引。",
          },
        },
        {
          ref: "m13.consumer-strategy",
          note: {
            en: "`UNSAFE_NO_INBOX` cannot be selected unless the lab flag is on — at startup and at runtime.",
            zh: "除非开启实验开关，否则无论启动时还是运行时都无法选择 `UNSAFE_NO_INBOX`。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m13.inbox-50",
        "InboxEventProcessorTest#theSameEventIdTwiceIsOneEffect",
        "InboxEventProcessorTest#theDatabaseEnforcesTheUniquenessItself",
        "InboxEventProcessorTest#theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot",
        "KafkaConsumerIntegrationTest#tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates",
      ],
      tradeoffs: [
        {
          option: { en: "Inbox PK in the effect's transaction (chosen)", zh: "inbox 主键与效果同事务（本项目方案）" },
          pros: { en: "Correct under concurrency and crashes; no second store.", zh: "并发和崩溃下都正确；没有第二个存储。" },
          cons: { en: "One extra insert and update per event; table needs retention.", zh: "每个事件多一次插入和更新；表需要保留策略。" },
        },
        {
          option: { en: "Unique index on the intent only", zh: "只在意图上加唯一索引" },
          pros: { en: "Fewer writes.", zh: "写入更少。" },
          cons: { en: "Protects one effect; a second effect added later (or the projection) would be unprotected. Case study 2 rejects it as the single gate.", zh: "只保护一个效果；以后新增的第二个效果（或投影）不受保护。案例研究 2 否决了把它作为唯一闸门。" },
        },
        {
          option: { en: "Redis / in-memory seen-set", zh: "Redis / 内存“已见”集合" },
          pros: { en: "Fast.", zh: "快。" },
          cons: { en: "Lost on restart or Redis failure; not atomic with the DB effect.", zh: "重启或 Redis 故障时丢失；与数据库效果不原子。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Same event concurrently on two threads", zh: "同一事件在两个线程上并发" }, whatHappens: { en: "Second insert waits on the unique index, then inserts 0 rows → duplicate.", zh: "第二次插入在唯一索引上等待，然后插入 0 行 → 重复。" }, recovery: { en: "Automatic.", zh: "自动。" } },
        { stage: { en: "Duplicate after inbox retention (> 7 days)", zh: "inbox 保留期之后的重复（> 7 天）" }, whatHappens: { en: "Inbox no longer recognises it; but the projection's version guard refuses an older/equal version and the intent unique index refuses a second intent for the same event id.", zh: "inbox 已不再认识它；但投影的版本守卫会拒绝旧/相同的版本，意图唯一索引会拒绝同一事件 id 的第二条意图。" }, recovery: { en: "Documented limitation; retention chosen ≥ topic retention.", zh: "已记录的局限；保留期选择 ≥ Topic 保留期。" } },
        { stage: { en: "Database down during processing", zh: "处理期间数据库宕机" }, whatHappens: { en: "Transaction fails; no inbox row; INFRASTRUCTURE retry forever.", zh: "事务失败；没有 inbox 行；INFRASTRUCTURE 无限重试。" }, recovery: { en: "Applied once the DB returns.", zh: "数据库恢复后被应用一次。" } },
      ],
      recall: [
        { prompt: { en: "Why must the inbox row share a transaction with the side effect?", zh: "为什么 inbox 行必须与副作用共享一个事务？" }, answer: { en: "So \"seen\" and \"applied\" commit together: inbox without effect = lost event; effect without inbox = duplicate on redelivery.", zh: "让“已见”与“已应用”一起提交：有 inbox 没效果 = 事件丢失；有效果没 inbox = 重新投递时重复。" } },
        { prompt: { en: "What do the E04 totals show?", zh: "E04 的总数说明了什么？" }, answer: { en: "23 logical events delivered as 833 physical records (810 duplicates) produced exactly 23 inbox rows and 23 effects — no additional effect.", zh: "23 个逻辑事件以 833 条物理记录投递（810 次重复），恰好产生 23 行 inbox 和 23 个效果——没有额外效果。" } },
        { prompt: { en: "Why is there no SELECT before the inbox insert?", zh: "为什么 inbox 插入之前没有 SELECT？" }, answer: { en: "A SELECT-then-INSERT is a check-then-act race; `INSERT … ON CONFLICT DO NOTHING` lets the unique index decide atomically.", zh: "先 SELECT 后 INSERT 是先检查后执行的竞态；`INSERT … ON CONFLICT DO NOTHING` 让唯一索引原子地决定。" } },
      ],
      quizIds: ["q.m13.inbox-race", "q.m13.inbox-e04", "q.m13.inbox-same-tx", "q.m13.inbox-interview"],
      exerciseId: "ex.transactional-inbox",
      interviewIds: ["q.m13.inbox-interview"],
      spoken: {
        s30: "Our consumer inserts the event id into an inbox table with on-conflict-do-nothing, in the same transaction as the business effect. Zero rows inserted means duplicate, so nothing else happens. The primary key is the correctness boundary — no locks, no caches. In the lab, 810 duplicate deliveries produced zero extra effects.",
        s60: "Every hop is at-least-once, so the consumer has to be idempotent. In one transaction we insert consumer and event id into inbox_events with on conflict do nothing; if that inserts zero rows, it's a duplicate and we return. Otherwise we upsert the projection only if the aggregate version is newer, insert the notification intent only if the projection changed, mark the inbox row processed, commit, and then ack. Concurrent duplicates are serialized by the unique index — fifty threads delivering the same event give one effect. The inbox row has to be in the same transaction as the effect, otherwise you either lose or duplicate.",
        s120: "The problem is that duplicates are guaranteed: Debezium replays, rebalances redeliver, and a crash after commit but before ack redelivers. A check-then-insert has a race, an in-memory set dies with the process, and Redis would be a second store that isn't atomic with the database. So the inbox is a table with primary key consumer and event id, and the insert uses on conflict do nothing in the same transaction as the effects. Zero rows means we've seen it — return without effects. One row means first time: upsert the projection with a version guard, insert an intent only if the projection actually changed — so a stale event can't announce an old state — and mark processed. Commit, then acknowledge the offset. If two threads race on the same id, the second waits on the unique index and then inserts nothing. We tested fifty concurrent deliveries from fifty threads: one effect. In the lab, we published one event with ten, a hundred and five hundred extra copies, and a burst of twenty events with two hundred extra copies — eight hundred and ten duplicates, twenty-three logical events, twenty-three effects. And a lab-only unsafe mode without the inbox shows the duplicates appearing, so we know the test can detect them.",
      },
      summary: {
        keyPoints: [
          { en: "INSERT … ON CONFLICT DO NOTHING on (consumer, event_id); 0 rows = duplicate.", zh: "对 (consumer, event_id) 执行 INSERT … ON CONFLICT DO NOTHING；0 行 = 重复。" },
          { en: "Inbox row, projection and intent in one transaction; ack after commit.", zh: "inbox 行、投影和意图在一个事务中；提交后 ack。" },
          { en: "Unique index serializes concurrent duplicates; no locks or caches.", zh: "唯一索引让并发重复串行化；不需要锁或缓存。" },
          { en: "E04: 810 duplicates, 0 additional effects.", zh: "E04：810 次重复，0 个额外效果。" },
        ],
        misconceptions: [
          { en: "\"SELECT first, then insert, is fine with a transaction.\" — Not under READ COMMITTED concurrency.", zh: "“有事务就可以先 SELECT 再插入。”——在 READ COMMITTED 并发下不行。" },
          { en: "\"The inbox makes delivery exactly-once.\" — It makes the effect effectively once; delivery stays at-least-once.", zh: "“inbox 让投递变成恰好一次。”——它让效果恰好一次；投递仍是至少一次。" },
        ],
      },
      glossary: ["g.m13-transactional-inbox", "g.m13-effectively-once", "g.idempotency"],
      playgrounds: ["j-inbox"],
      experiments: ["E04", "E03"],
    },

    // ------------------------------------------------------------------ m13-crash-windows
    {
      id: "m13-crash-windows",
      moduleId: "m13",
      order: 50,
      title: { en: "Crash windows: before commit, after commit before ack", zh: "崩溃窗口：提交前、提交后 ack 前" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m13-inbox-idempotent-consumer"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "\"What if the process dies right here?\" is the question behind every reliability review. For the event pipeline there are several \"heres\": after the business commit but before Debezium reads it; after Debezium wrote to Kafka but before its offset flush; inside the consumer transaction before commit; after the consumer commit before the Kafka ack; while dead-lettering. For each, you must be able to say what state exists and why the end result is still exactly one effect.",
        zh: "“如果进程恰好在这里死掉会怎样？”是每次可靠性评审背后的问题。对于事件管道，有好几个“这里”：业务提交后、Debezium 读取前；Debezium 写入 Kafka 后、刷新 offset 前；消费者事务内、提交前；消费者提交后、Kafka ack 前；送死信的过程中。对每一个窗口，你都必须能说出当时存在什么状态，以及为什么最终结果仍是恰好一次效果。",
      },
      prerequisiteKnowledge: {
        en: "Outbox (lessons 1–2), inbox (lesson 4), ack-after-commit (m11), Connect offsets (m12).",
        zh: "Outbox（第 1–2 课）、inbox（第 4 课）、提交后 ack（m11）、Connect offset（m12）。",
      },
      naive: {
        explanation: {
          en: "The naive approach tests only the happy path, or simulates a crash by throwing an exception that the framework catches and retries — which is not what a dead process does (no `finally`, no rollback hook, connection simply gone).",
          zh: "朴素的做法只测正常路径，或者用抛异常来模拟崩溃——而异常会被框架捕获并重试——这与进程死亡完全不同（没有 `finally`、没有回滚钩子，连接直接消失）。",
        },
      },
      failure: {
        explanation: {
          en: "Without real crash tests, \"we ack after commit\" is a belief. Two windows matter most on the consumer: **before commit** — must leave no trace; **after commit, before ack** — Kafka *will* redeliver an event whose effect exists, and only the inbox prevents a second effect.",
          zh: "没有真实的崩溃测试，“我们提交后才 ack”只是一种信念。消费者上最关键的两个窗口：**提交前**——必须不留任何痕迹；**提交后、ack 前**——Kafka *一定会*重新投递一个效果已存在的事件，只有 inbox 能阻止第二次效果。",
        },
        playgroundId: "j-inbox",
      },
      solution: {
        en: "**Name every window, inject a real crash at the two consumer windows, and verify the end state.**\n\n| Window | State at crash | After restart |\n|---|---|---|\n| Business commit done, Debezium not yet read | outbox row committed in WAL; slot retains it | Debezium publishes it (E08, E17) |\n| Debezium wrote to Kafka, offset not flushed (≤ 5 s) | record in Kafka, offset behind | record emitted again → inbox duplicate |\n| Consumer: statements ran, **before commit** (E05) | connection lost → PostgreSQL rolls back; offset not committed | redelivered, applied once |\n| Consumer: **after commit, before ack** (E06) | effect committed; offset not committed | redelivered → inbox 0 rows → duplicate, no second effect |\n| Dead-lettering fails | record not recovered, not committed | redelivered, dead-lettered once it succeeds |\n\nThe hooks: `FaultInjector#beforeCommit` sits inside `InboxEventProcessor#apply` after the effect statements; `FaultInjector#afterCommit` sits in the listener between `processor.process` and `acknowledge()`. In the lab they call `Runtime.halt(137)` (a real exit 137, restarted by Docker `on-failure`); in tests a `SimulatedHalt` **Error** (not an Exception, so retry logic cannot catch it) stops the consumer thread and the container is restarted.\n\n**Evidence (both PASS):**\n- **E05** `20261201-120912-e05-a044`: exit 137 observed; 8 snapshots while down: inbox 0, intents 0, projections 0; after restart inbox 1, intents 1, counters processed 1 / duplicate 0; crash-to-effect 9.3 s.\n- **E06** `20261201-120935-e06-4b61`: 6 snapshots while down: inbox 1, intent 1, projection 1 (already committed); after restart processed 0 / duplicate 1; crash-to-redelivery 8.4 s.\n\nHonest limits: `Runtime.halt` is not a power loss or disk fault; one replica at concurrency 1 against a single broker; the first E05 run FAILED because of a lab scenario bug (`until()` returned `{value, ms}`), not a product bug.",
        zh: "**给每个窗口命名，在两个消费者窗口注入真实崩溃，并验证最终状态。**\n\n| 窗口 | 崩溃时的状态 | 重启后 |\n|---|---|---|\n| 业务已提交，Debezium 尚未读取 | outbox 行已提交在 WAL 中；复制槽保留它 | Debezium 发布它（E08、E17） |\n| Debezium 已写入 Kafka，offset 未刷新（≤ 5 秒） | 记录在 Kafka 中，offset 落后 | 记录被再次输出 → inbox 判为重复 |\n| 消费者：语句已执行，**提交前**（E05） | 连接丢失 → PostgreSQL 回滚；offset 未提交 | 重新投递，只应用一次 |\n| 消费者：**提交后、ack 前**（E06） | 效果已提交；offset 未提交 | 重新投递 → inbox 0 行 → 重复，没有第二次效果 |\n| 送死信失败 | 记录未恢复、未提交 | 重新投递，成功后只送一次死信 |\n\n钩子：`FaultInjector#beforeCommit` 位于 `InboxEventProcessor#apply` 中效果语句之后；`FaultInjector#afterCommit` 位于监听器中 `processor.process` 与 `acknowledge()` 之间。实验中它们调用 `Runtime.halt(137)`（真实的 exit 137，由 Docker `on-failure` 重启）；测试中用一个 `SimulatedHalt` **Error**（不是 Exception，所以重试逻辑捕获不到）结束消费线程，然后重启容器。\n\n**证据（均为 PASS）：**\n- **E05** `20261201-120912-e05-a044`：观察到 exit 137；宕机期间 8 次快照：inbox 0、意图 0、投影 0；重启后 inbox 1、意图 1，计数器 processed 1 / duplicate 0；崩溃到生效 9.3 秒。\n- **E06** `20261201-120935-e06-4b61`：宕机期间 6 次快照：inbox 1、意图 1、投影 1（已提交）；重启后 processed 0 / duplicate 1；崩溃到重新投递 8.4 秒。\n\n诚实的局限：`Runtime.halt` 不是断电或磁盘故障；只有一个副本、并发度 1、单个 Broker；第一次 E05 运行 FAIL 是因为实验场景的缺陷（`until()` 返回 `{value, ms}`），而不是产品缺陷。",
      },
      solutionMermaid: `sequenceDiagram
  participant K as Kafka
  participant L as Listener
  participant DB as notification_db
  K->>L: record E
  L->>DB: BEGIN, inbox, projection, intent
  Note over L,DB: E05 crash here -> rollback, redeliver, apply once
  L->>DB: COMMIT
  Note over L,K: E06 crash here -> redeliver, inbox says duplicate
  L->>K: acknowledge`,
      sourceRefs: [
        {
          ref: "m13.fault-hooks",
          note: {
            en: "Both crash hooks and `crashIf`: a crash fault is consumed once and cleared before `halter.halt(137)`.",
            zh: "两个崩溃钩子以及 `crashIf`：崩溃故障只被消费一次，并在 `halter.halt(137)` 之前清除。",
          },
        },
        {
          ref: "m13.inbox-apply",
          note: {
            en: "`faults.beforeCommit()` is after the inbox, projection and intent statements and before `MARK_PROCESSED` and the commit — the E05 window.",
            zh: "`faults.beforeCommit()` 位于 inbox、投影和意图语句之后、`MARK_PROCESSED` 与提交之前——即 E05 窗口。",
          },
          highlight: [119],
        },
        {
          ref: "m11.listener-onrecord",
          note: {
            en: "`faults.afterCommit()` then `acknowledgment.acknowledge()` (lines 85–86) — the E06 window; the comment explains that a crash here loses only the acknowledgment.",
            zh: "`faults.afterCommit()` 之后是 `acknowledgment.acknowledge()`（第 85–86 行）——即 E06 窗口；注释解释了在这里崩溃只会丢失确认本身。",
          },
          highlight: [85, 86],
        },
      ],
      testWalkthroughIds: [
        "wt.m13.crash-after-commit",
        "wt.m13.crash-before-commit",
        "KafkaConsumerIntegrationTest#aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce",
        "FaultInjectorTest#crashAfterCommitHaltsOnlyAfterCommit",
      ],
      tradeoffs: [
        {
          option: { en: "Real halt in the lab (chosen)", zh: "实验中真实 halt（本项目方案）" },
          pros: { en: "A real exit 137 and container restart; no framework cleanup runs.", zh: "真实的 exit 137 与容器重启；不会执行任何框架清理。" },
          cons: { en: "Slower (5–9 s recovery), needs Docker and orchestration.", zh: "更慢（5–9 秒恢复），需要 Docker 与编排。" },
        },
        {
          option: { en: "SimulatedHalt Error in tests (chosen)", zh: "测试中的 SimulatedHalt Error（本项目方案）" },
          pros: { en: "Fast, deterministic, cannot be swallowed by retry logic.", zh: "快、确定、不会被重试逻辑吞掉。" },
          cons: { en: "Still in-process; complements but does not replace E05/E06.", zh: "仍在进程内；是 E05/E06 的补充而非替代。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Crash before commit", zh: "提交前崩溃" }, whatHappens: { en: "No inbox row, no effect, offset unchanged.", zh: "没有 inbox 行，没有效果，offset 不变。" }, recovery: { en: "Redelivery applies it once (E05).", zh: "重新投递后应用一次（E05）。" } },
        { stage: { en: "Crash after commit, before ack", zh: "提交后、ack 前崩溃" }, whatHappens: { en: "Effect exists; offset behind.", zh: "效果已存在；offset 落后。" }, recovery: { en: "Redelivery is a counted duplicate (E06).", zh: "重新投递被计为一次重复（E06）。" } },
        { stage: { en: "Connect crash after write, before offset flush", zh: "Connect 写入后、offset 刷新前崩溃" }, whatHappens: { en: "Same record published twice.", zh: "同一记录被发布两次。" }, recovery: { en: "Inbox absorbs the duplicate.", zh: "inbox 吸收重复。" } },
      ],
      recall: [
        { prompt: { en: "Why is `SimulatedHalt` an Error rather than an Exception?", zh: "为什么 `SimulatedHalt` 是 Error 而不是 Exception？" }, answer: { en: "Like a process death it must not be caught by retry or rollback-and-continue logic; it ends the consumer thread, and the transaction template rolls the open transaction back as a lost connection would.", zh: "就像进程死亡一样，它不能被重试或“回滚后继续”的逻辑捕获；它结束消费线程，事务模板会像连接丢失那样回滚未完成的事务。" } },
        { prompt: { en: "E06 after restart: which counter moved?", zh: "E06 重启后：哪个计数器变化了？" }, answer: { en: "duplicate +1, processed 0 — the effect was already committed before the crash.", zh: "duplicate +1，processed 0——效果在崩溃前已经提交。" } },
      ],
      quizIds: ["q.m13.crash-predict", "q.m13.crash-order", "q.m13.crash-interview"],
      interviewIds: ["q.m13.crash-interview"],
      spoken: {
        s30: "We killed the consumer for real at the two dangerous points. Before the commit, nothing was visible while it was down and the restart applied the event once. After the commit but before the ack, the effect already existed, Kafka redelivered, and the inbox counted it as a duplicate. Both ended with exactly one effect.",
        s60: "There are two consumer crash windows. Inside the transaction before commit: the lost connection rolls everything back and the offset wasn't committed, so the event is redelivered and applied once. After commit but before ack: the effect is durable, the offset isn't, so Kafka redelivers, and the inbox insert returns zero rows. We tested both with a real exit 137 in the lab — the database showed zero rows while the first one was down, and one row already present in the second — and in integration tests with a simulated halt that's an Error so retries can't catch it.",
        s120: "I walk through every window. On the producer side, after the business commit the event row is in the WAL and the slot retains it, so even if Debezium is down it's published later. If Debezium crashes after writing to Kafka but before its five-second offset flush, the record is emitted again — a duplicate the inbox absorbs. On the consumer side there are two windows. Before commit: we inject a halt after the inbox, projection and intent statements ran; the transaction never commits, the offset never moves, and after restart the event is applied once. In the lab that was a real exit 137, and eight database reads while the container was down showed zero rows; recovery took about nine seconds. After commit, before ack: the effect is committed, so while it was down the database already showed one inbox row and one intent; after restart Kafka redelivered, the processed counter didn't move and the duplicate counter went up by one. In tests we simulate the halt with an Error so no retry logic can swallow it, then restart the listener container. The limits: halt isn't a power failure, and it's one consumer on one broker.",
      },
      summary: {
        keyPoints: [
          { en: "Before commit → rollback → redeliver → once (E05).", zh: "提交前 → 回滚 → 重新投递 → 一次（E05）。" },
          { en: "After commit, before ack → redeliver → inbox duplicate (E06).", zh: "提交后、ack 前 → 重新投递 → inbox 判重（E06）。" },
          { en: "Producer windows are covered by the slot (WAL retention) and the inbox.", zh: "生产者侧窗口由复制槽（WAL 保留）和 inbox 覆盖。" },
          { en: "Real exit 137 in the lab; SimulatedHalt Error in tests.", zh: "实验中是真实的 exit 137；测试中是 SimulatedHalt Error。" },
        ],
        misconceptions: [
          { en: "\"Throwing an exception simulates a crash.\" — The framework catches and retries it.", zh: "“抛异常就能模拟崩溃。”——框架会捕获并重试它。" },
          { en: "\"Acking right after commit closes the window.\" — It shrinks it; it never disappears.", zh: "“提交后立刻 ack 就消除了窗口。”——只是缩小了；窗口永远不会消失。" },
        ],
      },
      glossary: ["g.m13-crash-window", "g.m13-effectively-once"],
      playgrounds: ["j-inbox", "l-end-to-end"],
      experiments: ["E05", "E06", "E08", "E17"],
    },

    // ------------------------------------------------------------------ m13-dlt-replay-ordering
    {
      id: "m13-dlt-replay-ordering",
      moduleId: "m13",
      order: 60,
      title: { en: "Dead letters, controlled replay, ordering — and why not global exactly-once", zh: "死信、受控重放、顺序——以及为什么不是全局 exactly-once" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m13-crash-windows", "m11-retry-dlt-lag", "m11-partitions-keys-ordering"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A `RegistrationConfirmed` was dead-lettered because of a business error; the bug is fixed. Putting it back is tempting — but by now the participant may have **cancelled** (version 2 already applied), the replay lands at the end of the partition after newer events, and a careless replay tool could re-inject real events without a human decision or replay the same record twice. Then an interviewer asks: \"So is your system exactly-once?\"",
        zh: "一条 `RegistrationConfirmed` 因业务错误进入了死信；缺陷已修复。把它放回去很诱人——但此时参与者可能已经**取消**（版本 2 已应用），重放的记录落在分区末尾、排在更新的事件之后，而一个粗心的重放工具可能在没有人工决定的情况下重新注入真实事件，或把同一条记录重放两次。然后面试官问：“那你的系统是 exactly-once 的吗？”",
      },
      prerequisiteKnowledge: {
        en: "DLT mechanics (m11), the version guard (m11), the inbox (lesson 4).",
        zh: "DLT 机制（m11）、版本守卫（m11）、inbox（第 4 课）。",
      },
      naive: {
        explanation: {
          en: "Naive replay: a script that consumes the whole DLT and republishes everything to the source topic automatically, and a consumer that overwrites the projection with whatever arrives.",
          zh: "朴素的重放：一个脚本自动消费整个 DLT 并把所有内容重新发布到源 Topic，再配上一个对到达的任何东西都覆盖投影的消费者。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive bulk replay", zh: "朴素的批量重放" },
          code: `// NOT project code
for (ConsumerRecord<String, byte[]> r : readAll("events.Registration.DLT")) {
    producer.send(new ProducerRecord<>("events.Registration", r.key(), r.value()));  // every record, no decision
}`,
        },
      },
      failure: {
        explanation: {
          en: "The replayed Confirmed v1 arrives after Cancelled v2: a blind overwrite makes the projection CONFIRMED again and creates a confirmation intent for a cancelled registration. Bulk replay also re-injects records that are poison by nature (bad schema) and duplicates anything replayed twice.",
          zh: "重放的 Confirmed v1 在 Cancelled v2 之后到达：盲目覆盖会让投影重新变为 CONFIRMED，并为一个已取消的报名创建确认意图。批量重放还会重新注入本质上就是毒数据的记录（错误的 schema），并让重放两次的记录产生重复。",
        },
      },
      solution: {
        en: "**Ordering**: per-partition order (key = registration id) plus the projection's version guard; and since review fix M2, an intent is created **only when the projection row changed** — a stale event is recorded in the inbox but changes nothing and notifies no one.\n\n**Controlled replay** (`DltReplayService`, lab-only, `notification.perf-lab.enabled=true`): replays **one** record addressed by DLT partition and offset (nothing else can be named), **only if it carries `x-lab-synthetic: true`**; keeps key and value bytes, adds `x-lab-replayed-from`, drops the dead-letter exception headers, sends to `events.Registration` and waits for the ack. Nothing is replayed automatically. Replay is at-least-once like every delivery; a second replay of an already processed event is an inbox duplicate. **Real** dead letters are deliberately a manual operator action (runbook 4.5: republish the original value once the cause is fixed and rely on the inbox) — the `FailureClassifier` Javadoc states the same. E12 (`20261201-120650-e12-6869`, PASS): replay of the permanent-error record → HTTP 200 and one effect; a second replay → duplicate +1, still one effect; a missing offset → HTTP 422.\n\n**Why not global exactly-once?** Delivery is at-least-once at every hop — Debezium (offset flush), Kafka redelivery (rebalance, crash before ack), DLT recovery, replay — and the effect is a PostgreSQL write that no Kafka transaction can include. What the design provides is **effectively-once business effects per consumer**: the inbox key `(consumer, event_id)` plus version guards make duplicates and reorderings harmless *for this consumer's database*. Two more honesty points: ordering is per registration, not global; and the notification intents are never actually sent — a real e-mail sender would be an external side effect needing its own idempotency key with the provider (hypothetical, not built).",
        zh: "**顺序**：按分区的顺序（key = registration id）加上投影的版本守卫；自审查修复 M2 起，**只有当投影行发生变化时**才创建意图——过期事件会被记入 inbox，但不改变任何东西，也不通知任何人。\n\n**受控重放**（`DltReplayService`，仅限实验，`notification.perf-lab.enabled=true`）：按 DLT 分区和 offset 重放**一条**记录（无法指定其他任何东西），**且只有当它带有 `x-lab-synthetic: true` 时**才重放；保留 key 和 value 字节，添加 `x-lab-replayed-from`，丢弃死信异常 headers，发送到 `events.Registration` 并等待确认。不会自动重放任何东西。重放与所有投递一样是至少一次；对已处理事件的第二次重放会被 inbox 判为重复。**真实**的死信刻意设计为运维人员的手动操作（runbook 4.5：在原因修复后重新发布原始 value，依靠 inbox 保证幂等）——`FailureClassifier` 的 Javadoc 也这样写。E12（`20261201-120650-e12-6869`，PASS）：重放永久错误记录 → HTTP 200、一个效果；第二次重放 → duplicate +1，仍然一个效果；不存在的 offset → HTTP 422。\n\n**为什么不是全局 exactly-once？** 每一跳的投递都是至少一次——Debezium（offset 刷新）、Kafka 重新投递（Rebalance、ack 前崩溃）、DLT 恢复、重放——而效果是 PostgreSQL 写入，任何 Kafka 事务都无法包含它。设计提供的是**每个消费者的业务效果恰好一次（effectively-once）**：inbox 主键 `(consumer, event_id)` 加上版本守卫，让重复和乱序*对这个消费者的数据库*无害。还有两点诚实说明：顺序是按报名的，不是全局的；通知意图从未真正发送——真实的邮件发送器会是一个外部副作用，需要与服务商之间有自己的幂等键（假设场景，未实现）。",
      },
      solutionMermaid: `flowchart TD
  D[(events.Registration.DLT)] -->|operator picks partition+offset| R{x-lab-synthetic = true?}
  R -->|no| X[ReplayRefusedException: real records are manual]
  R -->|yes| P[republish key + bytes to events.Registration]
  P --> C[consumer]
  C --> I{inbox insert}
  I -->|0 rows| DUP[duplicate, no effect]
  I -->|1 row| V{version newer?}
  V -->|no| ST[stale: inbox row only, no intent]
  V -->|yes| EF[projection + intent]`,
      sourceRefs: [
        {
          ref: "m11.dlt-replay",
          note: {
            en: "Guard order: non-negative coordinates, fetch exactly that record with a group-less consumer, refuse unless the synthetic header is `true`, then republish with `x-lab-replayed-from` and wait 30 s for the ack.",
            zh: "守卫顺序：坐标非负，用无组的消费者精确读取那条记录，除非合成 header 为 `true` 否则拒绝，然后带上 `x-lab-replayed-from` 重新发布并等待 30 秒确认。",
          },
        },
        {
          ref: "m11.dlt-replay-doc",
          note: { en: "\"Nothing is ever replayed automatically and nothing real can be replayed through this method.\"", zh: "“绝不自动重放任何东西，也无法通过此方法重放任何真实记录。”" },
        },
        {
          ref: "m13.inbox-apply",
          note: {
            en: "`projectionRows == 1 ? insertIntent : 0` — the stale-event rule that keeps a late replay from notifying anyone.",
            zh: "`projectionRows == 1 ? insertIntent : 0`——让迟到的重放不会通知任何人的过期事件规则。",
          },
          highlight: [109],
        },
        {
          ref: "m11.failure-classifier-doc",
          note: { en: "The last paragraph: replay of real dead letters is intentionally a manual operator action.", zh: "最后一段：真实死信的重放刻意设计为运维人员的手动操作。" },
        },
      ],
      testWalkthroughIds: [
        "wt.m13.stale-version",
        "wt.m13.replay",
        "KafkaConsumerIntegrationTest#aRecordThatIsNotMarkedSyntheticCannotBeReplayed",
        "InboxEventProcessorTest#concurrentDistinctEventsOfOneRegistrationNeverRegress",
      ],
      tradeoffs: [
        {
          option: { en: "Manual replay of real dead letters (chosen)", zh: "真实死信手动重放（本项目方案）" },
          pros: { en: "A human decides; poison or obsolete events are not re-injected blindly.", zh: "由人决定；毒数据或过时事件不会被盲目重新注入。" },
          cons: { en: "Slower recovery; requires runbook discipline.", zh: "恢复更慢；需要遵守 runbook 的纪律。" },
        },
        {
          option: { en: "Automatic DLT reprocessing", zh: "自动重新处理 DLT" },
          pros: { en: "No operator needed.", zh: "不需要运维人员。" },
          cons: { en: "Re-injects permanent failures in loops; can apply stale business facts.", zh: "会循环地重新注入永久失败；可能应用过时的业务事实。" },
        },
        {
          option: { en: "Claim effectively-once effects (chosen) vs claim exactly-once", zh: "声称效果恰好一次（本项目方案）vs 声称 exactly-once" },
          pros: { en: "Accurate and defensible with E04/E05/E06.", zh: "准确，且有 E04/E05/E06 支撑。" },
          cons: { en: "Requires explaining the difference — which is the point.", zh: "需要解释其中区别——而这正是重点。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Replayed v1 after v2 applied", zh: "v2 已应用后重放 v1" }, whatHappens: { en: "Inbox row inserted (new event id or not), projection unchanged, no intent.", zh: "插入 inbox 行（无论事件 id 是否新），投影不变，没有意图。" }, recovery: { en: "Nothing to do.", zh: "无需处理。" } },
        { stage: { en: "Same record replayed twice", zh: "同一记录重放两次" }, whatHappens: { en: "Second replay is an inbox duplicate.", zh: "第二次重放被 inbox 判为重复。" }, recovery: { en: "Nothing to do (E12).", zh: "无需处理（E12）。" } },
        { stage: { en: "Replay of a non-synthetic record via the lab endpoint", zh: "通过实验端点重放非合成记录" }, whatHappens: { en: "`ReplayRefusedException`.", zh: "`ReplayRefusedException`。" }, recovery: { en: "Follow the runbook's manual procedure.", zh: "按 runbook 的手动流程处理。" } },
      ],
      recall: [
        { prompt: { en: "Which conditions must hold for DltReplayService to replay a record?", zh: "DltReplayService 重放一条记录必须满足哪些条件？" }, answer: { en: "Lab flag on; a valid DLT partition and offset that exists; the record carries `x-lab-synthetic: true`. One record per call.", zh: "实验开关开启；DLT 分区与 offset 有效且存在；记录带有 `x-lab-synthetic: true`。每次调用一条记录。" } },
        { prompt: { en: "Give three reasons the system is not globally exactly-once.", zh: "给出系统不是全局 exactly-once 的三个原因。" }, answer: { en: "Debezium re-emits after restarts; Kafka redelivers uncommitted offsets (rebalance, crash before ack); replay and DLT recovery are at-least-once — and the PostgreSQL effect cannot be in a Kafka transaction. Effects are effectively-once per consumer via the inbox.", zh: "Debezium 重启后重新输出；Kafka 重新投递未提交的 offset（Rebalance、ack 前崩溃）；重放与 DLT 恢复都是至少一次——而且 PostgreSQL 效果无法放进 Kafka 事务。效果通过 inbox 在每个消费者上恰好一次。" } },
      ],
      quizIds: ["q.m13.replay-synthetic", "q.m13.eo-multi", "q.m13.replay-stale-predict", "q.m13.eo-interview"],
      interviewIds: ["q.m13.eo-interview"],
      spoken: {
        s30: "Dead letters need a human decision. Our lab replay tool republishes exactly one record by partition and offset, and only synthetic lab records; real ones are replayed manually. A replay can't do harm: the inbox makes a second replay a duplicate, and the version guard stops an older event from overwriting or notifying.",
        s60: "Replay lands at the end of the partition, so it can come after newer events. That's why the projection only updates on a strictly newer aggregate version, and an intent is created only if the projection changed. The replay service is deliberately narrow: one record, addressed by DLT partition and offset, only if it carries the synthetic lab header; real dead letters are a manual runbook action. And no, the system isn't exactly-once: every hop is at-least-once. What we guarantee is that each business effect happens once per consumer, because the inbox and the version guard make duplicates and reordering harmless.",
        s120: "Three parts. Ordering: events are keyed by registration id, so they're ordered per registration within a partition, but retries, redeliveries and replays can still bring an older event later. The projection upsert only applies a strictly newer version, and since a review fix, an intent is only created when the projection changed, so a stale confirmation can't notify anyone. Replay: dead letters need a decision. The lab's replay service takes a DLT partition and offset, fetches exactly that record, refuses unless it carries the synthetic lab header, and republishes the original key and bytes with a replayed-from header. It never runs automatically. Real dead letters are replayed by an operator following the runbook, relying on the inbox. In the retry experiment, a replay produced one effect and a second replay was counted as a duplicate. Exactly-once: I'd say no, deliberately. Debezium can re-emit after a restart, Kafka redelivers anything not committed, and replay is at-least-once; the effect is in PostgreSQL, outside any Kafka transaction. What we have is effectively-once effects per consumer. And if we ever actually sent emails, that external call would need its own idempotency key — our intents are just rows today.",
      },
      summary: {
        keyPoints: [
          { en: "Replay appends at the end: version guard + intent-only-on-change keep effects correct.", zh: "重放追加在末尾：版本守卫 + 仅在变化时创建意图，让效果保持正确。" },
          { en: "DltReplayService: one synthetic record by partition/offset; real records manual.", zh: "DltReplayService：按分区/offset 重放一条合成记录；真实记录手动处理。" },
          { en: "Not global exactly-once: at-least-once hops, PostgreSQL effect outside Kafka transactions.", zh: "不是全局 exactly-once：每跳至少一次，PostgreSQL 效果在 Kafka 事务之外。" },
          { en: "Effectively-once effects per consumer; external side effects would need their own idempotency.", zh: "每个消费者的效果恰好一次；外部副作用需要各自的幂等。" },
        ],
        misconceptions: [
          { en: "\"Replaying a DLT is always safe.\" — Only with idempotent, version-guarded consumers and a human decision.", zh: "“重放 DLT 总是安全的。”——只有在消费者幂等、带版本守卫，且由人决定时才安全。" },
          { en: "\"Inbox = exactly-once delivery.\"", zh: "“inbox = 恰好一次投递。”" },
        ],
      },
      glossary: ["g.m13-controlled-replay", "g.m13-effectively-once", "g.m11-dead-letter-topic"],
      playgrounds: ["j-inbox", "l-end-to-end"],
      experiments: ["E12", "E09"],
    },
  ],

  // ======================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m13.outbox-ambient-tx",
      testId: "DomainOutboxIntegrationTests#theOutboxInsertJoinsTheAmbientTransaction",
      kind: "integration",
      guarantee: { en: "An outbox row written by the recorder commits or rolls back with the surrounding transaction, and the committed counter moves only on commit.", zh: "记录器写入的 outbox 行与外围事务一起提交或回滚，已提交计数器只在提交时变化。" },
      withoutImplementation: { en: "If the writer opened its own transaction (or autocommitted), the row would survive the rollback — an event for a transition that never happened.", zh: "如果写入器开启了自己的事务（或自动提交），这一行会在回滚后依然存在——为一个从未发生的转换留下事件。" },
      whyNecessary: { en: "It is the atomicity claim of the whole outbox pattern, tested directly.", zh: "它直接测试了整个 outbox 模式的原子性主张。" },
      realDeps: { en: "Real PostgreSQL (Testcontainers), the real JPA transaction manager, real recorder and writer.", zh: "真实 PostgreSQL（Testcontainers）、真实 JPA 事务管理器、真实记录器与写入器。" },
      mockedDeps: { en: "None.", zh: "无。" },
      dataSetup: { en: "Empty outbox; `activity.events.domain-outbox.enabled=true`.", zh: "空的 outbox；`activity.events.domain-outbox.enabled=true`。" },
      operation: { en: "In a TransactionTemplate: recordConfirmed, check the row is visible inside, setRollbackOnly. Then a second transaction that records and commits.", zh: "在一个 TransactionTemplate 中：recordConfirmed，检查行在事务内可见，setRollbackOnly。然后第二个事务记录并提交。" },
      assertions: { en: "Inside: 1 row; after rollback: 0 rows; after the committed transaction: 1 row and `otc.events.outbox.committed{type=RegistrationConfirmed}` +1.", zh: "事务内：1 行；回滚后：0 行；提交事务后：1 行，`otc.events.outbox.committed{type=RegistrationConfirmed}` +1。" },
      whyAssertionsProve: { en: "Visible-inside-then-gone proves the insert used the ambient connection; the counter proves `afterCommit` counting.", zh: "“事务内可见、之后消失”证明插入使用了环境事务的连接；计数器证明是在 `afterCommit` 中计数。" },
      wouldFailIf: { en: "The writer used `REQUIRES_NEW`, a separate DataSource connection, or counted before commit.", zh: "写入器使用 `REQUIRES_NEW`、独立的 DataSource 连接，或在提交前计数。" },
      doesNotProve: { en: "That Debezium publishes the row (E03) or that callers invoke the recorder on the right branch (other tests in the class).", zh: "不能证明 Debezium 会发布该行（E03），也不能证明调用方在正确的分支上调用记录器（由该类中的其他测试覆盖）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=DomainOutboxIntegrationTests#theOutboxInsertJoinsTheAmbientTransaction",
      interviewAngle: { en: "\"How do you know the outbox row is atomic with the business change?\"", zh: "“你怎么知道 outbox 行与业务变更是原子的？”" },
      steps: [
        { label: { en: "Rollback transaction", zh: "回滚的事务" }, detail: { en: "Record, see 1 row, setRollbackOnly.", zh: "记录，看到 1 行，setRollbackOnly。" }, expectedState: { en: "0 rows after", zh: "之后 0 行" } },
        { label: { en: "Committed transaction", zh: "提交的事务" }, detail: { en: "Record and commit.", zh: "记录并提交。" }, expectedState: { en: "1 row, counter +1", zh: "1 行，计数器 +1" } },
      ],
      productionRefs: ["m13.writer", "m13.recorder-record"],
      prereqLessons: ["m13-domain-outbox"],
    },
    {
      id: "wt.m13.redelivered-work-item",
      testId: "DomainOutboxIntegrationTests#aRedeliveredWorkItemYieldsNoSecondLogicalEvent",
      kind: "integration",
      guarantee: { en: "Delivering the same registration work item twice through the real stream consumer produces one outbox row and one reserved seat.", zh: "通过真实的 Stream 消费者把同一个报名工作项投递两次，只产生一行 outbox 和一个已预留座位。" },
      withoutImplementation: { en: "Without the ALREADY_ACTIVE check before the transaction (and the unique transition constraint as backstop), a reclaimed entry would confirm again and emit a second event.", zh: "如果事务前没有 ALREADY_ACTIVE 检查（以及作为兜底的唯一转换约束），被回收的条目会再次确认并发出第二个事件。" },
      whyNecessary: { en: "Redis Streams redelivery (XCLAIM) is normal; the outbox must stay one-per-transition across it.", zh: "Redis Streams 的重新投递（XCLAIM）是正常现象；outbox 在此情况下必须保持每次转换一个。" },
      realDeps: { en: "Real Redis, PostgreSQL, the registration service, stream consumer and fulfillment service.", zh: "真实 Redis、PostgreSQL、报名服务、Stream 消费者与履约服务。" },
      mockedDeps: { en: "None; the duplicate is injected with `RegistrationStreamTestSupport.addWorkItem`.", zh: "无；重复通过 `RegistrationStreamTestSupport.addWorkItem` 注入。" },
      dataSetup: { en: "A new event with capacity; user-a joins and is fulfilled once.", zh: "一个有容量的新活动；user-a 报名并被履约一次。" },
      operation: { en: "Add the same work item again and poll the consumer.", zh: "再次添加同一工作项并拉取消费者。" },
      assertions: { en: "Outbox rows 1, `seats_taken` 1.", zh: "outbox 行数 1，`seats_taken` 为 1。" },
      whyAssertionsProve: { en: "Both the event stream and the seat counter saw exactly one transition.", zh: "事件流和座位计数器都只看到恰好一次转换。" },
      wouldFailIf: { en: "fulfill skipped its active-registration check, or the recorder were called outside the reserve branch.", zh: "fulfill 跳过了有效报名检查，或记录器在预留分支之外被调用。" },
      doesNotProve: { en: "Behaviour of concurrent duplicate fulfillments (covered by fulfillment tests and the unique index path).", zh: "并发重复履约的行为（由履约测试和唯一索引路径覆盖）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=DomainOutboxIntegrationTests#aRedeliveredWorkItemYieldsNoSecondLogicalEvent",
      interviewAngle: { en: "Connects m06/m07 (stream redelivery, idempotent fulfillment) to m13 (one event per transition).", zh: "把 m06/m07（Stream 重新投递、幂等履约）与 m13（每次转换一个事件）连接起来。" },
      steps: [
        { label: { en: "First delivery", zh: "第一次投递" }, detail: { en: "CONFIRMED, 1 outbox row.", zh: "CONFIRMED，1 行 outbox。" } },
        { label: { en: "Redelivery", zh: "重新投递" }, detail: { en: "fulfill returns ALREADY_ACTIVE before any transaction.", zh: "fulfill 在任何事务之前返回 ALREADY_ACTIVE。" }, expectedState: { en: "still 1 row, seats 1", zh: "仍为 1 行，座位 1" } },
      ],
      productionRefs: ["m13.fulfill-outbox", "m13.v5-table"],
      prereqLessons: ["m13-domain-outbox", "m07-fulfillment-transaction"],
    },
    {
      id: "wt.m13.envelope-contract",
      testId: "RegistrationEnvelopeContractTests#registrationConfirmedSatisfiesTheDownstreamRules",
      kind: "contract",
      guarantee: { en: "The envelope the producer writes satisfies every rule the downstream `EventParser` enforces: type/status match, aggregateId = payload.registrationId, aggregateType Registration, version 1, schemaVersion 1, UUID event id, ISO-8601 occurredAt, explicit null causationId.", zh: "生产者写入的信封满足下游 `EventParser` 强制的每一条规则：类型/状态一致、aggregateId = payload.registrationId、aggregateType 为 Registration、版本 1、schemaVersion 1、UUID 事件 id、ISO-8601 的 occurredAt、显式 null 的 causationId。" },
      withoutImplementation: { en: "A producer change (e.g. aggregateId as the group event id) would only be found when every event lands in the DLT.", zh: "生产者的改动（例如把 aggregateId 设成活动 id）只有在每个事件都进入 DLT 时才会被发现。" },
      whyNecessary: { en: "Producer and consumer live in different services with duplicated DTOs; a contract test is the cheap guard.", zh: "生产者与消费者位于不同服务、DTO 重复定义；契约测试是低成本的守卫。" },
      realDeps: { en: "The real `DomainOutboxRecorder` serialization (Jackson).", zh: "真实的 `DomainOutboxRecorder` 序列化（Jackson）。" },
      mockedDeps: { en: "`DomainOutboxWriter` is a Mockito mock; an `ArgumentCaptor` captures the JSON.", zh: "`DomainOutboxWriter` 是 Mockito mock；用 `ArgumentCaptor` 捕获 JSON。" },
      dataSetup: { en: "Enabled properties, random registration and group event ids, subject `user-sub`.", zh: "启用的配置、随机的报名 id 与活动 id、subject `user-sub`。" },
      operation: { en: "`recordConfirmed(ids…)` and parse the captured JSON.", zh: "`recordConfirmed(ids…)` 并解析捕获的 JSON。" },
      assertions: { en: "Every field of the consumer contract, including the string types of eventId, occurredAt and aggregateId.", zh: "消费者契约的每个字段，包括 eventId、occurredAt 和 aggregateId 的字符串类型。" },
      whyAssertionsProve: { en: "The assertions mirror the checks in `EventParser#parseNode` one by one.", zh: "这些断言与 `EventParser#parseNode` 中的检查逐一对应。" },
      wouldFailIf: { en: "A field were renamed, `aggregateId` changed meaning, or the status mapping in `RegistrationEventType` drifted.", zh: "字段被重命名、`aggregateId` 含义改变，或 `RegistrationEventType` 中的状态映射发生漂移。" },
      doesNotProve: { en: "That the Outbox Event Router delivers the payload unchanged (E03 and the captured sample cover that), or consumer behaviour.", zh: "不能证明 Outbox Event Router 原样投递 payload（由 E03 与捕获样本覆盖），也不能证明消费者行为。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=RegistrationEnvelopeContractTests",
      interviewAngle: { en: "\"How do you keep producer and consumer schemas in sync without a registry?\"", zh: "“没有 registry 时你如何保持生产者与消费者的 schema 同步？”" },
      steps: [
        { label: { en: "Record", zh: "记录" }, detail: { en: "Recorder builds and serializes the envelope; mock writer captures it.", zh: "记录器构建并序列化信封；mock 写入器捕获它。" } },
        { label: { en: "Assert contract", zh: "断言契约" }, detail: { en: "Same rules as the downstream parser.", zh: "与下游解析器相同的规则。" } },
      ],
      productionRefs: ["m13.recorder-record", "m13.envelope", "m13.parser-parse-node"],
      prereqLessons: ["m13-outbox-event-router"],
    },
    {
      id: "wt.m13.inbox-50",
      testId: "InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect",
      kind: "concurrency",
      guarantee: { en: "Fifty concurrent deliveries of one event id produce exactly one fresh result, 49 duplicates, one inbox row, one projection row and one intent.", zh: "同一事件 id 的 50 次并发投递恰好产生 1 次新处理、49 次重复、1 行 inbox、1 行投影和 1 条意图。" },
      withoutImplementation: { en: "With a SELECT-then-INSERT check, several threads would see \"not seen\" and insert several intents.", zh: "使用先 SELECT 后 INSERT 的检查时，会有多个线程看到“未见过”并插入多条意图。" },
      whyNecessary: { en: "Concurrent duplicates happen (two consumers during a rebalance, a replay racing a redelivery); only real concurrency exercises the unique-index wait.", zh: "并发重复确实会发生（Rebalance 期间的两个消费者、重放与重新投递竞争）；只有真实并发才能触发唯一索引上的等待。" },
      realDeps: { en: "Real PostgreSQL, the real processor and transaction template.", zh: "真实 PostgreSQL、真实处理器与事务模板。" },
      mockedDeps: { en: "No Kafka: `processor.process(e)` is called directly from 50 threads.", zh: "没有 Kafka：从 50 个线程直接调用 `processor.process(e)`。" },
      dataSetup: { en: "One confirmed envelope (version 1); clean tables.", zh: "一个确认信封（版本 1）；干净的表。" },
      concurrencyControl: { en: "A fixed pool of 50 threads; a `ready` latch waits until all are started, a `go` latch releases them together.", zh: "50 个线程的固定线程池；`ready` 闩锁等待所有线程启动，`go` 闩锁同时放行。" },
      operation: { en: "All 50 call `process(e)` with the same event.", zh: "50 个线程都用同一个事件调用 `process(e)`。" },
      assertions: { en: "fresh = 1, duplicates = 49; inbox 1, projection 1, intents 1.", zh: "新处理 = 1，重复 = 49；inbox 1、投影 1、意图 1。" },
      whyAssertionsProve: { en: "Counting both outcomes proves every call was classified; the row counts prove the effects were not duplicated even transiently committed.", zh: "统计两类结果证明每次调用都被分类；行数证明效果没有被重复，哪怕是短暂地提交。" },
      wouldFailIf: { en: "`ON CONFLICT DO NOTHING` were replaced by a pre-check, or the inbox insert ran in a separate transaction.", zh: "`ON CONFLICT DO NOTHING` 被预检查替代，或 inbox 插入在独立事务中执行。" },
      doesNotProve: { en: "Kafka-level redelivery (see `tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates`) or behaviour under a different isolation level.", zh: "Kafka 层面的重新投递（见 `tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates`），以及不同隔离级别下的行为。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect",
      interviewAngle: { en: "Explain *why* it works: the second inserter blocks on the unique index until the first commits, then inserts nothing.", zh: "解释它*为什么*有效：第二个插入者在唯一索引上阻塞，直到第一个提交，然后什么都不插入。" },
      steps: [
        { label: { en: "Start gate", zh: "起跑门" }, detail: { en: "50 threads ready.", zh: "50 个线程就绪。" } },
        { label: { en: "Race", zh: "竞争" }, detail: { en: "One wins the inbox insert; the others wait, then get 0 rows.", zh: "一个赢得 inbox 插入；其他线程等待，然后得到 0 行。" }, expectedState: { en: "1 inbox row", zh: "1 行 inbox" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "1 fresh, 49 duplicates, 1 effect of each kind.", zh: "1 次新处理、49 次重复，每种效果 1 个。" } },
      ],
      predict: { question: { en: "How many notification intents after 50 concurrent deliveries?", zh: "50 次并发投递后有几条通知意图？" }, answer: { en: "Exactly one.", zh: "恰好一条。" } },
      productionRefs: ["m13.inbox-apply", "m13.inbox-migration"],
      prereqLessons: ["m13-inbox-idempotent-consumer"],
    },
    {
      id: "wt.m13.crash-after-commit",
      testId: "KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
      kind: "fault-injection",
      guarantee: { en: "A crash after the database commit but before the Kafka acknowledgment leads, after restart, to a redelivery that is counted as a duplicate: one effect, offset finally committed.", zh: "在数据库提交之后、Kafka 确认之前崩溃，重启后会重新投递并被计为重复：一个效果，offset 最终被提交。" },
      withoutImplementation: { en: "Without the inbox the redelivery would insert a second intent; with an early ack there would be no redelivery to test.", zh: "没有 inbox 时重新投递会插入第二条意图；若过早 ack 就根本不会有重新投递可测。" },
      whyNecessary: { en: "This window can never be closed, only made harmless; it is the core reason for the inbox.", zh: "这个窗口永远无法关闭，只能让它无害；这是 inbox 存在的根本原因。" },
      realDeps: { en: "Real Kafka and PostgreSQL; the real listener container is stopped and restarted.", zh: "真实 Kafka 与 PostgreSQL；真实的监听器容器被停止后重启。" },
      mockedDeps: { en: "`ProcessHalter` is replaced by `TestHalterConfig`: it throws `SimulatedHalt` (an Error) instead of `Runtime.halt(137)`.", zh: "`ProcessHalter` 被 `TestHalterConfig` 替换：它抛出 `SimulatedHalt`（一个 Error），而不是 `Runtime.halt(137)`。" },
      dataSetup: { en: "One new event; `faults.arm(CRASH_AFTER_COMMIT, 1)`.", zh: "一个新事件；`faults.arm(CRASH_AFTER_COMMIT, 1)`。" },
      operation: { en: "Publish; wait for the halt, the committed inbox row and the stopped container; then `container().start()`.", zh: "发布；等待 halt、已提交的 inbox 行以及容器停止；然后 `container().start()`。" },
      assertions: { en: "Before restart: not acknowledged. After: acknowledged, inbox 1, intents 1, processed +1, duplicate +1.", zh: "重启前：未确认。重启后：已确认、inbox 1、意图 1、processed +1、duplicate +1。" },
      whyAssertionsProve: { en: "processed +1 and duplicate +1 across the crash means the record was handled twice and applied once.", zh: "跨崩溃的 processed +1 与 duplicate +1 意味着记录被处理了两次、只应用了一次。" },
      wouldFailIf: { en: "The inbox insert lacked `ON CONFLICT DO NOTHING`, or the ack moved before `faults.afterCommit()`.", zh: "inbox 插入缺少 `ON CONFLICT DO NOTHING`，或 ack 被移到 `faults.afterCommit()` 之前。" },
      doesNotProve: { en: "A real process death (that is E06 with exit 137) or multi-replica takeover.", zh: "真实进程死亡（那是带 exit 137 的 E06）或多副本接管。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
      interviewAngle: { en: "The classic \"what if it crashes between commit and ack\" question, with evidence at two levels (test + E06).", zh: "经典的“提交与 ack 之间崩溃会怎样”问题，有两个层次的证据（测试 + E06）。" },
      steps: [
        { label: { en: "Arm", zh: "布置故障" }, detail: { en: "CRASH_AFTER_COMMIT once.", zh: "CRASH_AFTER_COMMIT 一次。" } },
        { label: { en: "Crash", zh: "崩溃" }, detail: { en: "Effect committed, SimulatedHalt stops the container.", zh: "效果已提交，SimulatedHalt 停止容器。" }, expectedState: { en: "inbox 1, offset not committed", zh: "inbox 1，offset 未提交" } },
        { label: { en: "Restart", zh: "重启" }, detail: { en: "Redelivery → inbox 0 rows → duplicate → ack.", zh: "重新投递 → inbox 0 行 → 重复 → ack。" }, expectedState: { en: "1 effect, offset committed", zh: "1 个效果，offset 已提交" } },
      ],
      predict: { question: { en: "After the restart, by how much do `processed` and `duplicate` change in total?", zh: "重启后，`processed` 与 `duplicate` 总共分别变化多少？" }, answer: { en: "processed +1 (the original commit, counted after it), duplicate +1 (the redelivery).", zh: "processed +1（最初的提交，在提交后计数），duplicate +1（重新投递）。" } },
      productionRefs: ["m11.listener-onrecord", "m13.fault-hooks", "m13.inbox-apply"],
      prereqLessons: ["m13-crash-windows"],
    },
    {
      id: "wt.m13.crash-before-commit",
      testId: "InboxEventProcessorTest#aFailureAfterTheStatementsRollsEverythingBack",
      kind: "fault-injection",
      guarantee: { en: "A crash after the inbox/projection/intent statements but before the commit leaves no row at all, and the next processing of the same event is a first-time event, not a duplicate.", zh: "在 inbox/投影/意图语句之后、提交之前崩溃，不会留下任何行；同一事件的下一次处理是首次处理，而不是重复。" },
      withoutImplementation: { en: "If the inbox insert committed separately, the event would be \"seen\" with no effect, and the redelivery would be wrongly skipped as a duplicate — a lost event.", zh: "如果 inbox 插入单独提交，事件会被标记为“已见”却没有效果，重新投递会被错误地当作重复跳过——事件丢失。" },
      whyNecessary: { en: "It proves the inbox and the effects share one transaction.", zh: "它证明了 inbox 与效果共享同一个事务。" },
      realDeps: { en: "Real PostgreSQL, real processor.", zh: "真实 PostgreSQL、真实处理器。" },
      mockedDeps: { en: "Test halter throws `SimulatedHalt`.", zh: "测试用 halter 抛出 `SimulatedHalt`。" },
      dataSetup: { en: "One confirmed envelope; `CRASH_BEFORE_COMMIT` armed once.", zh: "一个确认信封；布置一次 `CRASH_BEFORE_COMMIT`。" },
      operation: { en: "`process(e)` throws SimulatedHalt; then `process(e)` again.", zh: "`process(e)` 抛出 SimulatedHalt；然后再次 `process(e)`。" },
      assertions: { en: "After the halt: inbox 0, projection 0, intents 0. Retry: not duplicate; inbox 1, intents 1.", zh: "halt 之后：inbox 0、投影 0、意图 0。重试：不是重复；inbox 1、意图 1。" },
      whyAssertionsProve: { en: "Zero inbox rows after the crash shows the inbox insert rolled back with the effects.", zh: "崩溃后 inbox 为 0 行，说明 inbox 插入与效果一起回滚了。" },
      wouldFailIf: { en: "The inbox insert were autocommitted or in `REQUIRES_NEW`.", zh: "inbox 插入被自动提交或使用 `REQUIRES_NEW`。" },
      doesNotProve: { en: "Offset handling (see `aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce`) or a real exit (E05).", zh: "offset 处理（见 `aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce`）或真实退出（E05）。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=InboxEventProcessorTest#aFailureAfterTheStatementsRollsEverythingBack",
      interviewAngle: { en: "Answers \"why can't the dedup mark be written separately?\"", zh: "回答“为什么去重标记不能单独写？”" },
      steps: [
        { label: { en: "Crash", zh: "崩溃" }, detail: { en: "Statements ran; halt before commit.", zh: "语句已执行；提交前 halt。" }, expectedState: { en: "all tables 0", zh: "所有表 0 行" } },
        { label: { en: "Retry", zh: "重试" }, detail: { en: "Treated as new; applied once.", zh: "被当作新事件；应用一次。" }, expectedState: { en: "inbox 1, intent 1", zh: "inbox 1，意图 1" } },
      ],
      productionRefs: ["m13.inbox-apply", "m13.fault-hooks"],
      prereqLessons: ["m13-crash-windows"],
    },
    {
      id: "wt.m13.stale-version",
      testId: "InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater",
      kind: "integration",
      guarantee: { en: "An older event arriving after a newer one changes no projection row and creates no notification intent, but is still recorded in the inbox.", zh: "在较新事件之后到达的较旧事件不会改变投影行、不会创建通知意图，但仍会被记入 inbox。" },
      withoutImplementation: { en: "A blind upsert would make a cancelled registration CONFIRMED again; the pre-M2 code also created a confirmation intent for it.", zh: "盲目 upsert 会让已取消的报名重新变为 CONFIRMED；M2 修复之前的代码还会为它创建确认意图。" },
      whyNecessary: { en: "Replays and redeliveries reorder; this is the guarantee that makes controlled replay safe.", zh: "重放与重新投递会造成乱序；这条保证让受控重放变得安全。" },
      realDeps: { en: "Real PostgreSQL, real processor.", zh: "真实 PostgreSQL、真实处理器。" },
      mockedDeps: { en: "None.", zh: "无。" },
      dataSetup: { en: "Cancelled v2 and Confirmed v1 for the same registration.", zh: "同一报名的 Cancelled v2 与 Confirmed v1。" },
      operation: { en: "Process v2, then v1.", zh: "先处理 v2，再处理 v1。" },
      assertions: { en: "Projection CANCELLED:2; late result not duplicate, projectionRows 0, intentRows 0; one intent in total (the cancellation); v1 has an inbox row; participation confirmed 0, cancelled 1.", zh: "投影为 CANCELLED:2；迟到的结果不是重复、projectionRows 为 0、intentRows 为 0；总共一条意图（取消）；v1 有 inbox 行；参与统计 confirmed 0、cancelled 1。" },
      whyAssertionsProve: { en: "The event was handled (inbox row) but had no effect — exactly the intended semantics of a stale event.", zh: "事件被处理了（有 inbox 行）却没有效果——正是过期事件预期的语义。" },
      wouldFailIf: { en: "The `WHERE … aggregate_version < EXCLUDED.aggregate_version` clause or the `projectionRows == 1` condition were removed.", zh: "移除 `WHERE … aggregate_version < EXCLUDED.aggregate_version` 子句或 `projectionRows == 1` 条件。" },
      doesNotProve: { en: "Ordering through Kafka (see `eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion`).", zh: "经过 Kafka 的顺序（见 `eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion`）。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater",
      interviewAngle: { en: "Shows a review-driven behaviour change (M2) and why notifying on a stale event is wrong.", zh: "展示一次由代码审查推动的行为变更（M2），以及为什么对过期事件发通知是错误的。" },
      steps: [
        { label: { en: "Newer first", zh: "先到较新的" }, detail: { en: "Cancelled v2 applied, cancellation intent created.", zh: "应用 Cancelled v2，创建取消意图。" } },
        { label: { en: "Older later", zh: "后到较旧的" }, detail: { en: "Confirmed v1: inbox row, 0 projection rows, 0 intents.", zh: "Confirmed v1：inbox 行、0 行投影、0 条意图。" }, expectedState: { en: "CANCELLED:2, 1 intent", zh: "CANCELLED:2，1 条意图" } },
      ],
      productionRefs: ["m13.inbox-apply", "m13.inbox-doc"],
      prereqLessons: ["m13-dlt-replay-ordering"],
    },
    {
      id: "wt.m13.replay",
      testId: "KafkaConsumerIntegrationTest#aBusinessPermanentFailureIsDeadLetteredAndASyntheticOneCanBeReplayed",
      kind: "integration",
      guarantee: { en: "A business-permanent failure is dead-lettered with the lab marker intact; replaying that synthetic dead letter once applies it; replaying again is a counted duplicate with still one intent.", zh: "永久业务失败会带着完整的实验标记进入死信；重放这条合成死信一次就会应用它；再次重放被计为重复，意图仍然只有一条。" },
      withoutImplementation: { en: "Without the inbox a second replay would create a second intent; without the synthetic-header check, real events could be re-injected through a lab endpoint.", zh: "没有 inbox 时第二次重放会创建第二条意图；没有合成 header 检查时，真实事件可能通过实验端点被重新注入。" },
      whyNecessary: { en: "Replay is where operators intervene; it must be narrow and idempotent.", zh: "重放是运维人员介入的地方；它必须范围窄且幂等。" },
      realDeps: { en: "Real Kafka (source and DLT), PostgreSQL, `DltReplayService`, `SyntheticEventPublisher`.", zh: "真实 Kafka（源 Topic 与 DLT）、PostgreSQL、`DltReplayService`、`SyntheticEventPublisher`。" },
      mockedDeps: { en: "The permanent failure is injected with `faults.arm(PERMANENT_ERROR, 1)` (permanent-error-retries 0).", zh: "永久失败通过 `faults.arm(PERMANENT_ERROR, 1)` 注入（permanent-error-retries 为 0）。" },
      dataSetup: { en: "One synthetic confirmation (carries `x-lab-synthetic: true`).", zh: "一个合成确认（带有 `x-lab-synthetic: true`）。" },
      operation: { en: "Publish → dead-lettered; `replay(partition, offset)`; wait; replay again.", zh: "发布 → 进入死信；`replay(partition, offset)`；等待；再次重放。" },
      assertions: { en: "DLT +1, inbox 0, marker header survives; after replay inbox 1, intent 1; after second replay duplicate +1, intent still 1.", zh: "DLT +1、inbox 0、标记 header 保留；重放后 inbox 1、意图 1；第二次重放后 duplicate +1，意图仍为 1。" },
      whyAssertionsProve: { en: "The fault was used up, so the replay succeeds; the second replay proves replay is at-least-once and the inbox absorbs it.", zh: "故障已被用尽，所以重放成功；第二次重放证明重放是至少一次，且 inbox 吸收了它。" },
      wouldFailIf: { en: "The DLT dropped headers, replay changed the value bytes, or the inbox were bypassed.", zh: "DLT 丢失了 headers、重放改变了 value 字节，或绕过了 inbox。" },
      doesNotProve: { en: "The manual replay of real records (runbook only, not automated).", zh: "真实记录的手动重放（只有 runbook，没有自动化）。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaConsumerIntegrationTest#aBusinessPermanentFailureIsDeadLetteredAndASyntheticOneCanBeReplayed",
      interviewAngle: { en: "\"How do you reprocess dead letters safely?\"", zh: "“你如何安全地重新处理死信？”" },
      steps: [
        { label: { en: "Dead-letter", zh: "进入死信" }, detail: { en: "Permanent failure, 0 retries → DLT with marker.", zh: "永久失败，0 次重试 → 带标记进入 DLT。" } },
        { label: { en: "Replay 1", zh: "重放 1" }, detail: { en: "Original bytes republished → applied.", zh: "原始字节被重新发布 → 被应用。" }, expectedState: { en: "inbox 1, intent 1", zh: "inbox 1，意图 1" } },
        { label: { en: "Replay 2", zh: "重放 2" }, detail: { en: "Inbox duplicate.", zh: "inbox 判为重复。" }, expectedState: { en: "intent still 1", zh: "意图仍为 1" } },
      ],
      productionRefs: ["m11.dlt-replay", "m11.dlt-recoverer", "m13.inbox-apply"],
      prereqLessons: ["m13-dlt-replay-ordering"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m13.dual-txboundary", category: "outbox", difficulty: "intermediate", format: "txboundary", lessonId: "m13-dual-write",
      prompt: { en: "Which placement guarantees that a confirmed registration always produces its event and a rolled-back one never does?", zh: "哪种放置方式能保证已确认的报名总会产生事件，而回滚的报名永远不会？" },
      options: [
        { id: "a", text: { en: "`kafkaTemplate.send` after the transaction commits", zh: "事务提交后 `kafkaTemplate.send`" }, correct: false, why: { en: "A crash after commit loses the event (E14 baseline).", zh: "提交后崩溃会丢失事件（E14 基线）。" } },
        { id: "b", text: { en: "`kafkaTemplate.send` inside the transaction, before commit", zh: "在事务内、提交前 `kafkaTemplate.send`" }, correct: false, why: { en: "A later rollback has already been announced.", zh: "之后的回滚已经被宣布出去了。" } },
        { id: "c", text: { en: "Insert an outbox row inside the transaction; Debezium publishes committed rows", zh: "在事务内插入 outbox 行；由 Debezium 发布已提交的行" }, correct: true, why: { en: "Commit decides both; logical decoding sees only committed rows (E02, E03).", zh: "提交同时决定两者；逻辑解码只看到已提交的行（E02、E03）。" } },
        { id: "d", text: { en: "Insert the outbox row in a REQUIRES_NEW transaction", zh: "在 REQUIRES_NEW 事务中插入 outbox 行" }, correct: false, why: { en: "Commits independently of the business transaction — a dual write inside one database.", zh: "独立于业务事务提交——这是单个数据库内部的双写。" } },
      ],
      hints: [{ en: "One commit must decide both facts.", zh: "必须由一次提交决定两个事实。" }],
      explanation: { en: "Only a write in the same transaction is atomic with the transition. `DomainOutboxWriter` even refuses to run without an active transaction.", zh: "只有同一事务中的写入才与转换原子。`DomainOutboxWriter` 甚至在没有活动事务时拒绝执行。" },
      refs: ["m13.fulfill-outbox", "m13.writer"],
    },
    {
      id: "q.m13.dual-e14-numbers", category: "outbox", difficulty: "foundation", format: "single", lessonId: "m13-dual-write",
      prompt: { en: "E14 ran 60 registrations with every 5th publish failing after commit. What did the recorded run show?", zh: "E14 运行了 60 笔报名，每第 5 次发布在提交后失败。录制的运行结果是什么？" },
      options: [
        { id: "a", text: { en: "Direct: 60 committed, 48 delivered, 12 missing; outbox: 60 committed, 60 delivered, 0 missing", zh: "直接：提交 60、送达 48、缺失 12；outbox：提交 60、送达 60、缺失 0" }, correct: true, why: { en: "Run `20261201-120741-e14-c601`; the missing ids equal the skipped ones.", zh: "运行 `20261201-120741-e14-c601`；缺失的 id 等于被跳过的 id。" } },
        { id: "b", text: { en: "Direct lost 20 %, outbox lost 1 event", zh: "直接丢了 20 %，outbox 丢了 1 个事件" }, correct: false, why: { en: "Outbox lost none.", zh: "outbox 一个都没丢。" } },
        { id: "c", text: { en: "Both lost 12 events", zh: "两者都丢了 12 个事件" }, correct: false, why: { en: "The outbox row is committed with the business row; delivery is Debezium's job.", zh: "outbox 行与业务行一起提交；投递是 Debezium 的事。" } },
      ],
      hints: [{ en: "60 / 5 = 12.", zh: "60 / 5 = 12。" }],
      explanation: { en: "The failure is deterministic and injected, so the experiment demonstrates the mechanism, not a production loss rate.", zh: "失败是确定性注入的，所以实验展示的是机制，而不是生产环境的丢失率。" },
      refs: ["m13.e14-dual-write", "m13.e14-outbox-variant"],
    },
    {
      id: "q.m13.dual-interview", category: "outbox", difficulty: "l4", format: "open", lessonId: "m13-dual-write",
      prompt: { en: "Interview: \"After saving an order you publish an event to Kafka. What's wrong with that, and how did you solve it?\"", zh: "面试：“保存订单后你向 Kafka 发布一个事件。这有什么问题？你是怎么解决的？”" },
      hints: [{ en: "Two systems, no shared commit.", zh: "两个系统，没有共同的提交。" }],
      explanation: { en: "Name both orderings' failure, the outbox, CDC delivery, the evidence and the trade-off.", zh: "说出两种顺序各自的失败、outbox、CDC 投递、证据以及取舍。" },
      rubric: [
        { en: "Dual write: two systems cannot commit atomically", zh: "双写：两个系统无法原子提交" },
        { en: "Commit-then-publish loses; publish-then-commit announces rollbacks", zh: "先提交后发布会丢失；先发布后提交会宣布被回滚的事" },
        { en: "Outbox row in the same transaction; Debezium publishes committed rows from the WAL", zh: "outbox 行在同一事务中；Debezium 从 WAL 发布已提交的行" },
        { en: "Evidence: E14 (direct 12 of 60 missing vs 0), E02/E03/E17", zh: "证据：E14（直接 60 缺 12 对 0）、E02/E03/E17" },
        { en: "Trade-off: at-least-once delivery → inbox; extra insert; operating Connect", zh: "取舍：至少一次投递 → inbox；多一次插入；运维 Connect" },
      ],
      commonMistakes: [
        { en: "\"Wrap both in @Transactional\"", zh: "“把两者都包进 @Transactional”" },
        { en: "Claiming E14 measured a real-world loss rate", zh: "声称 E14 测量了真实世界的丢失率" },
      ],
      modelAnswer: {
        en: "\"It's a dual write: the database commit and the Kafka send are two systems, and nothing makes them atomic. Publish after commit and a crash or broker timeout loses the event silently; publish before and a rollback announces something that didn't happen. We write an outbox row inside the same transaction that confirms the registration, and Debezium's outbox router publishes committed rows from the WAL. In the lab, with every fifth publish failing, the direct version lost twelve of sixty and the outbox lost none — that failure was injected, so it shows the mechanism. Delivery is now at-least-once, so the consumer has an inbox. And registration doesn't depend on Kafka anymore.\"",
        zh: "这是双写：数据库提交和 Kafka 发送是两个系统，没有任何东西让它们原子。先提交后发布，崩溃或 Broker 超时会静默丢失事件；先发布，回滚会宣布一个没发生的事。我们在确认报名的同一事务中写 outbox 行，由 Debezium 的 outbox router 从 WAL 发布已提交的行。实验中每第 5 次发布失败，直接方式 60 个丢 12 个，outbox 一个没丢——失败是注入的，所以展示的是机制。投递现在是至少一次，所以消费者有 inbox。并且报名不再依赖 Kafka。",
      },
      followUps: [
        { en: "Why not a polling publisher instead of Debezium?", zh: "为什么不用轮询发布器代替 Debezium？" },
        { en: "How big does the outbox table get?", zh: "outbox 表会变多大？" },
      ],
      refs: ["m13.fulfill-outbox", "m13.e14-dual-write", "m13.outbox-router"],
    },
    {
      id: "q.m13.outbox-txboundary", category: "outbox", difficulty: "l4", format: "txboundary", lessonId: "m13-domain-outbox",
      prompt: { en: "Inside `fulfill`'s transaction: (1) `saveAndFlush(registration)`, (2) `tryReserveSeat(...)`, (3) `registration.confirm(now)`, (4) `status.setRollbackOnly()` on the else-branch. Where is `recordConfirmed` called?", zh: "在 `fulfill` 的事务内：(1) `saveAndFlush(registration)`，(2) `tryReserveSeat(...)`，(3) `registration.confirm(now)`，(4) else 分支上 `status.setRollbackOnly()`。`recordConfirmed` 在哪里调用？" },
      options: [
        { id: "a", text: { en: "Before (1), so the event exists as early as possible", zh: "在 (1) 之前，让事件尽早存在" }, correct: false, why: { en: "The seat may not be reserved; the event would describe nothing real (it would roll back, but it is the wrong branch).", zh: "座位可能未被预留；事件将描述一个不存在的东西（会回滚，但分支错了）。" } },
        { id: "b", text: { en: "After (3), only when tryReserveSeat returned 1", zh: "在 (3) 之后，仅当 tryReserveSeat 返回 1" }, correct: true, why: { en: "Only the branch where the transition happened records it.", zh: "只有转换真正发生的分支才记录它。" } },
        { id: "c", text: { en: "After the transaction, when fulfill returns CONFIRMED", zh: "在事务之后，当 fulfill 返回 CONFIRMED 时" }, correct: false, why: { en: "Outside the transaction: a dual write.", zh: "在事务之外：双写。" } },
        { id: "d", text: { en: "On the else-branch together with setRollbackOnly", zh: "在 else 分支上与 setRollbackOnly 一起" }, correct: false, why: { en: "That branch is the failure; no event.", zh: "那个分支是失败情况；不产生事件。" } },
      ],
      hints: [{ en: "Find the line with the comment \"Only this branch\".", zh: "找到带有注释“Only this branch”的那一行。" }],
      explanation: { en: "Line 106 of RegistrationFulfillmentService, between `confirm` and `return true`.", zh: "RegistrationFulfillmentService 的第 106 行，位于 `confirm` 与 `return true` 之间。" },
      refs: ["m13.fulfill-outbox"],
    },
    {
      id: "q.m13.outbox-findbug", category: "outbox", difficulty: "l4", format: "findbug", lessonId: "m13-domain-outbox",
      prompt: { en: "A colleague proposes this change to `DomainOutboxRecorder`. What is wrong with it?", zh: "一位同事提议对 `DomainOutboxRecorder` 做如下修改。它有什么问题？" },
      code: { lang: "java", generic: true, code: "try {\n    writer.insert(envelope, json);\n} catch (DuplicateKeyException e) {\n    log.debug(\"transition already recorded, ignoring\");   // \"idempotent\"\n}\ncountWhenCommitted(type);", caption: { en: "Hypothetical change (not project code)", zh: "假设的修改（非项目代码）" } },
      options: [
        { id: "a", text: { en: "Nothing; it makes the recorder idempotent", zh: "没问题；它让记录器幂等了" }, correct: false, why: { en: "Idempotency comes from the callers' guards; a violation means a bug.", zh: "幂等来自调用方的守卫；冲突意味着缺陷。" } },
        { id: "b", text: { en: "It hides a double recording (a bug) and, in PostgreSQL, the failed statement aborts the transaction anyway", zh: "它掩盖了重复记录（一个缺陷），而且在 PostgreSQL 中失败的语句无论如何都会让事务中止" }, correct: true, why: { en: "After an error PostgreSQL rejects further statements until rollback, and the project deliberately lets the violation fail the transition.", zh: "出错后 PostgreSQL 会拒绝后续语句直到回滚，项目刻意让冲突使转换失败。" } },
        { id: "c", text: { en: "It should catch DataIntegrityViolationException instead", zh: "应该改为捕获 DataIntegrityViolationException" }, correct: false, why: { en: "Same problem with a broader type.", zh: "换成更宽的类型，问题依旧。" } },
      ],
      hints: [{ en: "What does the writer's Javadoc say about a unique violation?", zh: "写入器的 Javadoc 关于唯一约束冲突是怎么说的？" }],
      explanation: { en: "`aUniqueViolationOnTheTransitionIsNotSwallowedAndFailsTheWholeTransaction` locks this behaviour in.", zh: "`aUniqueViolationOnTheTransitionIsNotSwallowedAndFailsTheWholeTransaction` 锁定了这一行为。" },
      refs: ["m13.writer", "m13.recorder-record"],
      testIds: ["DomainOutboxIntegrationTests#aUniqueViolationOnTheTransitionIsNotSwallowedAndFailsTheWholeTransaction"],
    },
    {
      id: "q.m13.outbox-counter", category: "observability", difficulty: "intermediate", format: "single", lessonId: "m13-domain-outbox",
      prompt: { en: "Why does `DomainOutboxRecorder` increment `otc.events.outbox.committed` in a `TransactionSynchronization.afterCommit` callback?", zh: "为什么 `DomainOutboxRecorder` 在 `TransactionSynchronization.afterCommit` 回调中增加 `otc.events.outbox.committed`？" },
      options: [
        { id: "a", text: { en: "Micrometer counters are not thread-safe", zh: "Micrometer 计数器不是线程安全的" }, correct: false, why: { en: "They are.", zh: "它们是线程安全的。" } },
        { id: "b", text: { en: "So a transaction that inserts the row and then rolls back is never counted", zh: "这样插入了行又回滚的事务永远不会被计数" }, correct: true, why: { en: "`aRolledBackTransactionDoesNotMoveTheCommittedCounter`.", zh: "见 `aRolledBackTransactionDoesNotMoveTheCommittedCounter`。" } },
        { id: "c", text: { en: "To make the counter part of the database transaction", zh: "为了让计数器成为数据库事务的一部分" }, correct: false, why: { en: "Metrics are never transactional; deferring is the workaround.", zh: "指标从来不是事务性的；推迟到提交后是变通办法。" } },
      ],
      hints: [{ en: "Dashboard 09 compares committed with processed.", zh: "仪表盘 09 会比较已提交与已处理。" }],
      explanation: { en: "Counting before commit would inflate \"committed events\" and break reconciliation against consumer counts.", zh: "提交前计数会虚增“已提交事件”，破坏与消费者计数的对账。" },
      refs: ["m13.recorder-record"],
      testIds: ["DomainOutboxIntegrationTests#aRolledBackTransactionDoesNotMoveTheCommittedCounter"],
    },
    {
      id: "q.m13.outbox-interview", category: "outbox", difficulty: "l5", format: "open", lessonId: "m13-domain-outbox",
      prompt: { en: "Interview: \"How do you guarantee exactly one event per state transition on the producer side?\"", zh: "面试：“在生产者一侧，你如何保证每次状态转换恰好一个事件？”" },
      hints: [{ en: "Branch placement, transaction, guards, unique constraint.", zh: "分支位置、事务、守卫、唯一约束。" }],
      explanation: { en: "Name the exact branch, the ambient transaction, the early returns, the unique (type, id, version) and the not-swallowed policy.", zh: "说出确切的分支、环境事务、提前返回、唯一 (type, id, version) 以及不吞异常的策略。" },
      rubric: [
        { en: "Recorder called inside the transition's transaction, only on the success branch", zh: "记录器在转换事务内、仅在成功分支上调用" },
        { en: "Duplicates return before the transaction (ALREADY_ACTIVE, NOT_ADMITTED); FULL → rollback", zh: "重复在事务前返回（ALREADY_ACTIVE、NOT_ADMITTED）；FULL → 回滚" },
        { en: "Writer requires an active transaction", zh: "写入器要求活动事务" },
        { en: "UNIQUE (aggregatetype, aggregateid, aggregate_version), violation fails the transition", zh: "UNIQUE (aggregatetype, aggregateid, aggregate_version)，冲突让转换失败" },
        { en: "Tests: rollback, redelivery, compensation, cancellation, unique violation", zh: "测试：回滚、重新投递、补偿、取消、唯一约束冲突" },
      ],
      commonMistakes: [
        { en: "Relying on the consumer inbox to fix producer duplicates", zh: "依靠消费者 inbox 修复生产者的重复" },
        { en: "Swallowing the unique violation", zh: "吞掉唯一约束冲突" },
      ],
      modelAnswer: {
        en: "\"Two layers. First, placement: the recorder is called inside the same transaction as the transition and only on the branch where it happened — after the conditional seat update returned one and the registration was confirmed. Already-active or no-longer-admitted participants return before any transaction, and a full event marks the transaction rollback-only, so nothing is recorded. Cancellation records version two only after the cancel and the seat release both succeed. Second, a database guarantee: a unique constraint on aggregate type, aggregate id and aggregate version, so one transition can produce at most one row. We don't swallow a violation — our guards make it impossible, so it would be a bug and should fail loudly. The writer also refuses to run without an active transaction.\"",
        zh: "两层。第一层是位置：记录器在与转换相同的事务中、仅在转换发生的分支上调用——在条件座位更新返回 1 且报名被确认之后。已有有效报名或不再准入的参与者在任何事务之前就返回，活动已满时事务被标记为仅回滚，所以什么都不记录。取消只在取消与座位释放都成功后才记录版本 2。第二层是数据库保证：aggregate type、aggregate id、aggregate version 上的唯一约束，让一次转换最多产生一行。我们不吞掉冲突——我们的守卫让它不可能发生，所以它会是缺陷，应当明确失败。写入器在没有活动事务时也拒绝执行。",
      },
      followUps: [
        { en: "What if two fulfillments of the same participant run concurrently?", zh: "如果同一参与者的两次履约并发执行会怎样？" },
      ],
      refs: ["m13.fulfill-outbox", "m13.cancel-outbox", "m13.v5-table", "m13.writer"],
    },
    {
      id: "q.m13.router-topic", category: "debezium", difficulty: "foundation", format: "complete", lessonId: "m13-outbox-event-router",
      prompt: { en: "Complete: with `route.by.field: aggregatetype` and `route.topic.replacement: events.${routedByValue}`, an outbox row whose aggregatetype is `Registration` is published to topic ______.", zh: "填空：在 `route.by.field: aggregatetype` 与 `route.topic.replacement: events.${routedByValue}` 下，aggregatetype 为 `Registration` 的 outbox 行会被发布到 Topic ______。" },
      accepted: ["events.Registration"],
      hints: [{ en: "Substitute the routed value.", zh: "代入被路由的值。" }],
      explanation: { en: "The E14 lab rows with aggregatetype `LabOutbox` go to `events.LabOutbox` by the same rule.", zh: "E14 实验中 aggregatetype 为 `LabOutbox` 的行按同一规则去往 `events.LabOutbox`。" },
      refs: ["m13.outbox-router"],
    },
    {
      id: "q.m13.router-cdc-vs-outbox", category: "system-design", difficulty: "l4", format: "decision", lessonId: "m13-outbox-event-router",
      prompt: { en: "A new team wants to react to \"registration confirmed\". Which source should they consume?", zh: "一个新团队想响应“报名已确认”。他们应该消费哪个来源？" },
      options: [
        { id: "a", text: { en: "Raw Debezium CDC of `event_registrations`", zh: "`event_registrations` 的原始 Debezium CDC" }, correct: false, why: { en: "Leaks the table schema and cannot tell confirmation from compensation or failure records.", zh: "会泄露表结构，且无法区分确认与补偿或失败记录。" } },
        { id: "b", text: { en: "`events.Registration` — the explicit, versioned domain event from the outbox", zh: "`events.Registration`——来自 outbox 的显式、带版本的领域事件" }, correct: true, why: { en: "ADR-3: a business fact with a contract and a schemaVersion.", zh: "ADR-3：带契约与 schemaVersion 的业务事实。" } },
        { id: "c", text: { en: "`otc.public.group_events`", zh: "`otc.public.group_events`" }, correct: false, why: { en: "That is cache-invalidation CDC of events, not registrations.", zh: "那是活动表的缓存失效 CDC，不是报名。" } },
        { id: "d", text: { en: "Poll `registration_domain_outbox` directly", zh: "直接轮询 `registration_domain_outbox`" }, correct: false, why: { en: "Couples them to another service's database; rows are deleted after 24 h.", zh: "会让他们耦合到另一个服务的数据库；行在 24 小时后被删除。" } },
      ],
      hints: [{ en: "Which source expresses intent?", zh: "哪个来源表达了意图？" }],
      explanation: { en: "Raw CDC is right when the consumer needs \"the row changed\" (the cache); business consumers need the domain event.", zh: "当消费者需要“行变了”（缓存）时原始 CDC 是对的；业务消费者需要领域事件。" },
      refs: ["m13.outbox-router", "m13.envelope"],
    },
    {
      id: "q.m13.router-interview", category: "debezium", difficulty: "l5", format: "open", lessonId: "m13-outbox-event-router",
      prompt: { en: "Interview: \"How do you evolve your event schema without breaking consumers?\"", zh: "面试：“你如何在不破坏消费者的前提下演进事件 schema？”" },
      hints: [{ en: "schemaVersion, tolerant reader, deploy order, DLT, contract test.", zh: "schemaVersion、宽容读者、部署顺序、DLT、契约测试。" }],
      explanation: { en: "ADR-10 plus the evidence (E13, contract test).", zh: "ADR-10 加上证据（E13、契约测试）。" },
      rubric: [
        { en: "schemaVersion in every envelope", zh: "每个信封都有 schemaVersion" },
        { en: "Tolerant reader: v1 and additive v2, unknown fields ignored, missing optional = null", zh: "宽容读者：v1 与追加式 v2，忽略未知字段，缺失的可选字段 = null" },
        { en: "Unsupported version → non-retryable → DLT, never silently dropped", zh: "不支持的版本 → 不可重试 → DLT，绝不静默丢弃" },
        { en: "Deploy the consumer first, then the producer", zh: "先部署消费者，再部署生产者" },
        { en: "Producer contract test mirrors consumer rules; E13: v1/v2 applied, v99 and missing field dead-lettered", zh: "生产者契约测试与消费者规则对应；E13：v1/v2 被应用，v99 与缺字段进入死信" },
      ],
      commonMistakes: [
        { en: "Renaming fields in place", zh: "原地重命名字段" },
        { en: "Rejecting unknown fields (strict reader)", zh: "拒绝未知字段（严格读者）" },
      ],
      modelAnswer: {
        en: "\"Every envelope carries a schemaVersion. Changes are additive, and the consumer is a tolerant reader: it accepts versions one and two, ignores unknown fields, and treats a missing optional field as null — which matters because the outbox router drops null fields. Anything else, like an unknown version or a broken contract, is non-retryable and goes to the dead-letter topic, so nothing disappears silently. We deploy consumers before producers. A contract test on the producer side asserts the envelope satisfies exactly the parser's rules, and in the lab version one and two were applied while version ninety-nine and a missing field were dead-lettered. With one producer and one consumer we didn't need a schema registry.\"",
        zh: "每个信封都带有 schemaVersion。变更是追加式的，消费者是宽容读者：接受版本 1 和 2，忽略未知字段，把缺失的可选字段当作 null——这一点很重要，因为 outbox router 会丢掉 null 字段。其他情况，比如未知版本或破坏契约，都不可重试、进入死信 Topic，所以没有东西会静默消失。我们先部署消费者再部署生产者。生产者一侧的契约测试断言信封恰好满足解析器的规则；实验中版本 1 和 2 被应用，版本 99 和缺字段的记录进入死信。一个生产者一个消费者，我们不需要 schema registry。",
      },
      followUps: [
        { en: "When would you introduce a schema registry?", zh: "什么时候你会引入 schema registry？" },
      ],
      refs: ["m13.parser-parse-node", "m13.parser-doc", "m13.sample-outbox-message"],
      testIds: ["RegistrationEnvelopeContractTests#registrationConfirmedSatisfiesTheDownstreamRules", "EventParserTest#acceptsAdditiveSchemaVersion2AndIgnoresUnknownFields"],
    },
    {
      id: "q.m13.inbox-race", category: "inbox", difficulty: "l4", format: "race", lessonId: "m13-inbox-idempotent-consumer",
      prompt: { en: "Two threads process the same event id concurrently with `INSERT INTO inbox_events … ON CONFLICT (consumer, event_id) DO NOTHING` as the first statement of their transactions. What happens?", zh: "两个线程并发处理同一事件 id，各自事务的第一条语句是 `INSERT INTO inbox_events … ON CONFLICT (consumer, event_id) DO NOTHING`。会发生什么？" },
      options: [
        { id: "a", text: { en: "Both insert a row; the second commit fails later", zh: "两者都插入一行；第二个提交随后失败" }, correct: false, why: { en: "ON CONFLICT is resolved at insert time by the unique index.", zh: "ON CONFLICT 在插入时由唯一索引解决。" } },
        { id: "b", text: { en: "The second waits for the first transaction; when it commits, the second inserts 0 rows and skips the effects", zh: "第二个等待第一个事务；第一个提交后，第二个插入 0 行并跳过效果" }, correct: true, why: { en: "Unique-index behaviour; 50 threads → 1 effect in the test.", zh: "唯一索引的行为；测试中 50 个线程 → 1 个效果。" } },
        { id: "c", text: { en: "Both see 0 rows and neither applies the event", zh: "两者都看到 0 行，都不应用事件" }, correct: false, why: { en: "The first inserts 1 row.", zh: "第一个会插入 1 行。" } },
        { id: "d", text: { en: "A deadlock is guaranteed", zh: "必然发生死锁" }, correct: false, why: { en: "One key, one waiter: no cycle.", zh: "一个 key、一个等待者：没有环。" } },
      ],
      hints: [{ en: "What does a unique index do with an uncommitted conflicting insert?", zh: "唯一索引如何处理一个未提交的冲突插入？" }],
      explanation: { en: "If the first transaction rolled back instead, the second would insert its row and apply the event — exactly right.", zh: "如果第一个事务回滚了，第二个会插入自己的行并应用事件——恰好正确。" },
      refs: ["m13.inbox-apply", "m13.inbox-doc"],
      testIds: ["InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect"],
    },
    {
      id: "q.m13.inbox-e04", category: "inbox", difficulty: "intermediate", format: "single", lessonId: "m13-inbox-idempotent-consumer",
      prompt: { en: "E04 published one event with 10, 100 and 500 extra copies, then 20 events with 200 extra copies in total. What did the recorded run report?", zh: "E04 发布了一个事件，分别带 10、100、500 份额外副本，然后 20 个事件共带 200 份额外副本。录制的运行报告了什么？" },
      options: [
        { id: "a", text: { en: "23 logical events, 833 physical records, 810 duplicates, 23 effects", zh: "23 个逻辑事件、833 条物理记录、810 次重复、23 个效果" }, correct: true, why: { en: "Run `20261201-114134-e04-8885`: 610 + 200 = 810 duplicates; 23 + 810 = 833.", zh: "运行 `20261201-114134-e04-8885`：610 + 200 = 810 次重复；23 + 810 = 833。" } },
        { id: "b", text: { en: "4,000 duplicates in the burst alone", zh: "仅突发部分就有 4000 次重复" }, correct: false, why: { en: "The config is `burstDuplicates: 200` in total, not per event (the case-study wording \"each\" is misleading).", zh: "配置是总共 `burstDuplicates: 200`，而不是每个事件（案例研究中“each”的措辞有误导）。" } },
        { id: "c", text: { en: "810 effects, deduplicated later", zh: "810 个效果，之后再去重" }, correct: false, why: { en: "Duplicates produced no effect at all.", zh: "重复根本没有产生效果。" } },
      ],
      hints: [{ en: "10 + 100 + 500 = 610.", zh: "10 + 100 + 500 = 610。" }],
      explanation: { en: "The duplicate counter equalled the physical copies read back from Kafka, and inbox rows = effects = distinct events.", zh: "重复计数器等于从 Kafka 读回的物理副本数，inbox 行数 = 效果数 = 不同事件数。" },
      refs: ["m13.inbox-apply"],
    },
    {
      id: "q.m13.inbox-same-tx", category: "inbox", difficulty: "l4", format: "txboundary", lessonId: "m13-inbox-idempotent-consumer",
      prompt: { en: "Which boundary is correct for the inbox row, the projection upsert, the intent insert and the Kafka ack?", zh: "inbox 行、投影 upsert、意图插入与 Kafka ack 的哪种边界是正确的？" },
      options: [
        { id: "a", text: { en: "Tx1: inbox insert, COMMIT; Tx2: projection + intent, COMMIT; ack", zh: "Tx1：插入 inbox，COMMIT；Tx2：投影 + 意图，COMMIT；ack" }, correct: false, why: { en: "A crash between Tx1 and Tx2 marks the event seen with no effect — loss.", zh: "Tx1 与 Tx2 之间崩溃会把事件标记为已见却没有效果——丢失。" } },
        { id: "b", text: { en: "One tx: inbox, projection, intent, COMMIT; then ack", zh: "一个事务：inbox、投影、意图，COMMIT；然后 ack" }, correct: true, why: { en: "\"Seen\" and \"applied\" commit together; ack last.", zh: "“已见”与“已应用”一起提交；最后 ack。" } },
        { id: "c", text: { en: "Ack; then one tx: inbox, projection, intent", zh: "先 ack；然后一个事务：inbox、投影、意图" }, correct: false, why: { en: "At-most-once: a crash loses the event.", zh: "至多一次：崩溃会丢失事件。" } },
        { id: "d", text: { en: "One tx: projection, intent, COMMIT; then inbox insert; ack", zh: "一个事务：投影、意图，COMMIT；然后插入 inbox；ack" }, correct: false, why: { en: "A crash before the inbox insert makes the redelivery apply the effect twice.", zh: "在插入 inbox 之前崩溃，会让重新投递把效果应用两次。" } },
      ],
      hints: [{ en: "Seen ⇔ applied.", zh: "已见 ⇔ 已应用。" }],
      explanation: { en: "That is exactly `InboxEventProcessor#apply` inside `transaction.execute`, followed by `acknowledge()` in the listener.", zh: "这正是 `transaction.execute` 中的 `InboxEventProcessor#apply`，随后在监听器中 `acknowledge()`。" },
      refs: ["m13.inbox-apply", "m11.listener-onrecord"],
    },
    {
      id: "q.m13.inbox-interview", category: "inbox", difficulty: "l4", format: "open", lessonId: "m13-inbox-idempotent-consumer",
      prompt: { en: "Interview: \"How does your consumer handle duplicate messages?\"", zh: "面试：“你的消费者如何处理重复消息？”" },
      hints: [{ en: "Where duplicates come from, the inbox, the transaction, the evidence.", zh: "重复从哪来、inbox、事务、证据。" }],
      explanation: { en: "A strong answer is concrete about the SQL, the transaction and the concurrency behaviour.", zh: "好的回答要具体说明 SQL、事务与并发行为。" },
      rubric: [
        { en: "Sources of duplicates: Debezium replay, rebalance, crash before ack, replay", zh: "重复的来源：Debezium 重放、Rebalance、ack 前崩溃、重放" },
        { en: "INSERT … ON CONFLICT DO NOTHING on (consumer, event_id); 0 rows = duplicate", zh: "对 (consumer, event_id) 执行 INSERT … ON CONFLICT DO NOTHING；0 行 = 重复" },
        { en: "Same transaction as the effects; ack after commit", zh: "与效果同一事务；提交后 ack" },
        { en: "No check-then-insert; unique index serializes concurrent duplicates", zh: "不先查后插；唯一索引让并发重复串行化" },
        { en: "Evidence: 50 threads → 1 effect; E04 810 duplicates → 0 extra effects", zh: "证据：50 个线程 → 1 个效果；E04 810 次重复 → 0 个额外效果" },
      ],
      commonMistakes: [
        { en: "Redis SETNX as the dedup store", zh: "用 Redis SETNX 作为去重存储" },
        { en: "Saying duplicates cannot happen because offsets are committed", zh: "说因为提交了 offset 所以不会有重复" },
      ],
      modelAnswer: {
        en: "\"Duplicates are expected: Debezium replays a few seconds after a restart, a rebalance redelivers anything uncommitted, and a crash between our commit and the ack redelivers. So the first statement of the processing transaction is an insert into inbox_events with primary key consumer and event id, on conflict do nothing. Zero rows means we've already handled it and we return without touching anything. The projection and the notification intent are written in the same transaction, and we acknowledge only after the commit. There's no select-then-insert: two concurrent copies serialize on the unique index. Fifty concurrent deliveries in a test give one effect, and in the lab 810 duplicate deliveries gave no extra effects.\"",
        zh: "重复是预期内的：Debezium 重启后会重放几秒，Rebalance 会重新投递未提交的内容，我们提交与 ack 之间崩溃也会重新投递。所以处理事务的第一条语句是向 inbox_events 插入，主键为 consumer + event id，on conflict do nothing。0 行意味着我们已处理过，直接返回、不碰任何东西。投影和通知意图在同一事务中写入，提交后才 ack。没有先查后插：两个并发副本在唯一索引上串行化。测试中 50 次并发投递产生一个效果，实验中 810 次重复投递没有产生额外效果。",
      },
      followUps: [
        { en: "What happens after the inbox retention deletes a row?", zh: "inbox 保留期删除一行后会发生什么？" },
        { en: "Why not dedupe in Redis?", zh: "为什么不在 Redis 里去重？" },
      ],
      refs: ["m13.inbox-apply", "m13.inbox-migration", "m13.inbox-maintenance-doc"],
      testIds: ["InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect"],
    },
    {
      id: "q.m13.crash-predict", category: "inbox", difficulty: "intermediate", format: "predict", lessonId: "m13-crash-windows",
      prompt: { en: "E06: the consumer halts (exit 137) after the commit, before the ack. While it is down the lab reads the database; after restart it reads the counters. What do you expect?", zh: "E06：消费者在提交后、ack 前 halt（exit 137）。宕机期间实验读取数据库；重启后读取计数器。你预期会看到什么？" },
      options: [
        { id: "a", text: { en: "Down: inbox 0. After: processed 1, duplicate 0", zh: "宕机时：inbox 0。之后：processed 1、duplicate 0" }, correct: false, why: { en: "That is E05 (crash before commit).", zh: "那是 E05（提交前崩溃）。" } },
        { id: "b", text: { en: "Down: inbox 1, intent 1. After: processed 0, duplicate 1", zh: "宕机时：inbox 1、意图 1。之后：processed 0、duplicate 1" }, correct: true, why: { en: "Recorded run `20261201-120935-e06-4b61`.", zh: "录制的运行 `20261201-120935-e06-4b61`。" } },
        { id: "c", text: { en: "Down: inbox 1. After: two intents", zh: "宕机时：inbox 1。之后：两条意图" }, correct: false, why: { en: "The inbox turns the redelivery into a duplicate.", zh: "inbox 把重新投递变成重复。" } },
      ],
      hints: [{ en: "What was already committed when it died?", zh: "它死的时候什么已经提交了？" }],
      explanation: { en: "Counters after restart are per process; the committed effect from before the crash is visible in the database, and the redelivery counts only as a duplicate. Crash-to-redelivery was 8.4 s.", zh: "重启后的计数器属于新进程；崩溃前已提交的效果在数据库中可见，重新投递只计为一次重复。崩溃到重新投递为 8.4 秒。" },
      refs: ["m13.fault-hooks", "m11.listener-onrecord"],
    },
    {
      id: "q.m13.crash-order", category: "inbox", difficulty: "intermediate", format: "order", lessonId: "m13-crash-windows",
      prompt: { en: "Order the events of E05 (crash before commit).", zh: "按顺序排列 E05（提交前崩溃）中发生的事件。" },
      orderItems: [
        { en: "Lab arms CRASH_BEFORE_COMMIT through the key-protected endpoint", zh: "实验通过受密钥保护的端点布置 CRASH_BEFORE_COMMIT" },
        { en: "Inbox, projection and intent statements run inside the transaction", zh: "inbox、投影与意图语句在事务内执行" },
        { en: "`faults.beforeCommit()` calls Runtime.halt(137)", zh: "`faults.beforeCommit()` 调用 Runtime.halt(137)" },
        { en: "PostgreSQL rolls back the open transaction (connection lost); reads show 0 rows", zh: "PostgreSQL 回滚未完成的事务（连接丢失）；读取显示 0 行" },
        { en: "Docker restarts the container; the group redelivers the uncommitted record", zh: "Docker 重启容器；消费者组重新投递未提交的记录" },
        { en: "The event is applied once: inbox 1, intent 1, processed 1", zh: "事件被应用一次：inbox 1、意图 1、processed 1" },
      ],
      hints: [{ en: "Statements before the crash, rollback after.", zh: "崩溃前执行语句，之后回滚。" }],
      explanation: { en: "Recorded run `20261201-120912-e05-a044`: 8 snapshots while down with 0 rows, crash-to-effect 9.3 s.", zh: "录制的运行 `20261201-120912-e05-a044`：宕机期间 8 次快照都是 0 行，崩溃到生效 9.3 秒。" },
      refs: ["m13.fault-hooks", "m13.inbox-apply"],
    },
    {
      id: "q.m13.crash-interview", category: "inbox", difficulty: "l5", format: "open", lessonId: "m13-crash-windows",
      prompt: { en: "Interview: \"Walk me through every place your event pipeline can crash and why the result is still one effect.\"", zh: "面试：“讲讲你的事件管道中每个可能崩溃的地方，以及为什么结果仍是一个效果。”" },
      hints: [{ en: "Producer side, Connect, consumer before/after commit, DLT.", zh: "生产者侧、Connect、消费者提交前/后、DLT。" }],
      explanation: { en: "Window table plus evidence and limits.", zh: "窗口表，加上证据与局限。" },
      rubric: [
        { en: "After business commit: outbox row in WAL, slot retains it", zh: "业务提交后：outbox 行在 WAL 中，复制槽保留它" },
        { en: "Connect before offset flush: duplicate → inbox", zh: "Connect 刷新 offset 前：重复 → inbox" },
        { en: "Consumer before commit: rollback, redeliver, once (E05)", zh: "消费者提交前：回滚、重新投递、一次（E05）" },
        { en: "Consumer after commit before ack: redeliver, inbox duplicate (E06)", zh: "消费者提交后、ack 前：重新投递、inbox 判重（E06）" },
        { en: "Limits: halt ≠ power loss; single consumer, single broker", zh: "局限：halt ≠ 断电；单消费者、单 Broker" },
      ],
      commonMistakes: [
        { en: "Forgetting the producer side", zh: "忘了生产者一侧" },
        { en: "Testing with exceptions instead of real crashes", zh: "用异常而不是真实崩溃来测试" },
      ],
      modelAnswer: {
        en: "\"Start at the producer: once the registration commits, the outbox row is in the WAL and the slot keeps it, so a Debezium outage only delays it — we saw fifty-one of fifty-one events after a one-minute outage. If Connect dies after writing to Kafka but before its five-second offset flush, the record comes again, and the inbox absorbs it. On the consumer, a crash before commit rolls everything back and the offset never moved, so the redelivery applies it once — in the lab with a real exit 137, the database showed nothing while it was down. A crash after commit but before the ack leaves the effect in place, Kafka redelivers, and the inbox insert returns zero rows. Both cases had exactly one effect. The honest limits are that halt isn't a power failure and we ran one consumer on one broker.\"",
        zh: "从生产者开始：报名一提交，outbox 行就在 WAL 中，复制槽保留它，所以 Debezium 故障只会延迟它——一分钟故障后我们看到 51/51 个事件。如果 Connect 在写入 Kafka 后、5 秒 offset 刷新前死掉，记录会再来一次，inbox 吸收它。在消费者一侧，提交前崩溃会回滚一切且 offset 从未移动，所以重新投递只应用一次——实验中用真实的 exit 137，宕机期间数据库什么都没有。提交后、ack 前崩溃会让效果留在原处，Kafka 重新投递，inbox 插入返回 0 行。两种情况都恰好一个效果。诚实的局限是：halt 不是断电，我们只在一个 Broker 上运行了一个消费者。",
      },
      followUps: [
        { en: "How long did recovery take and what bounds it?", zh: "恢复花了多久？由什么决定上限？" },
      ],
      refs: ["m13.fault-hooks", "m13.inbox-apply", "m11.listener-onrecord"],
      testIds: ["KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect", "KafkaConsumerIntegrationTest#aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce"],
    },
    {
      id: "q.m13.replay-synthetic", category: "inbox", difficulty: "foundation", format: "truefalse", lessonId: "m13-dlt-replay-ordering",
      prompt: { en: "True or false: `DltReplayService` can replay any dead-lettered record from `events.Registration.DLT`, as long as the lab flag is on.", zh: "判断：只要实验开关开启，`DltReplayService` 就能重放 `events.Registration.DLT` 中的任意死信。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "It refuses any record without `x-lab-synthetic: true`.", zh: "它拒绝任何不带 `x-lab-synthetic: true` 的记录。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Real records are replayed manually by an operator (runbook 4.5).", zh: "真实记录由运维人员手动重放（runbook 4.5）。" } },
      ],
      hints: [{ en: "Read the guard after `fetch(partition, offset)`.", zh: "看 `fetch(partition, offset)` 之后的守卫。" }],
      explanation: { en: "`aRecordThatIsNotMarkedSyntheticCannotBeReplayed` also checks missing offsets, unknown partitions and negative coordinates.", zh: "`aRecordThatIsNotMarkedSyntheticCannotBeReplayed` 还检查了不存在的 offset、未知分区和负坐标。" },
      refs: ["m11.dlt-replay"],
      testIds: ["KafkaConsumerIntegrationTest#aRecordThatIsNotMarkedSyntheticCannotBeReplayed"],
    },
    {
      id: "q.m13.eo-multi", category: "system-design", difficulty: "l4", format: "multi", lessonId: "m13-dlt-replay-ordering",
      prompt: { en: "Which statements about this system's guarantees are accurate? (Select all.)", zh: "关于本系统的保证，哪些说法是准确的？（多选）" },
      options: [
        { id: "a", text: { en: "Delivery is at-least-once end to end", zh: "端到端投递是至少一次" }, correct: true, why: { en: "Debezium, Kafka redelivery, DLT recovery and replay can all repeat.", zh: "Debezium、Kafka 重新投递、DLT 恢复与重放都可能重复。" } },
        { id: "b", text: { en: "Business effects are effectively once per consumer", zh: "每个消费者的业务效果恰好一次" }, correct: true, why: { en: "Inbox (consumer, event_id) + version guard + intent uniqueness.", zh: "inbox (consumer, event_id) + 版本守卫 + 意图唯一性。" } },
        { id: "c", text: { en: "Events are globally ordered", zh: "事件全局有序" }, correct: false, why: { en: "Ordered per registration (partition key) only.", zh: "只按报名（分区键）有序。" } },
        { id: "d", text: { en: "Kafka exactly-once transactions cover the PostgreSQL effect", zh: "Kafka exactly-once 事务覆盖了 PostgreSQL 中的效果" }, correct: false, why: { en: "They cannot include a database write.", zh: "它们无法包含数据库写入。" } },
        { id: "e", text: { en: "Kafka is highly available in this lab", zh: "本实验中 Kafka 是高可用的" }, correct: false, why: { en: "Single KRaft broker, replication factor 1.", zh: "单个 KRaft Broker，副本因子 1。" } },
      ],
      hints: [{ en: "Delivery vs effect; partition vs global.", zh: "投递 vs 效果；分区 vs 全局。" }],
      explanation: { en: "ADR-6 and ADR-7 state exactly (a) and (b) and refuse (c), (d); the single broker refutes (e).", zh: "ADR-6 与 ADR-7 恰好陈述了 (a) 与 (b)，并否定了 (c)、(d)；单 Broker 否定了 (e)。" },
      refs: ["m13.inbox-doc", "m11.compose-kafka"],
    },
    {
      id: "q.m13.replay-stale-predict", category: "inbox", difficulty: "l4", format: "predict", lessonId: "m13-dlt-replay-ordering",
      prompt: { en: "A Confirmed v1 for registration R was dead-lettered; meanwhile Cancelled v2 for R was applied. An operator replays v1 (it had never been processed). What is the result?", zh: "报名 R 的 Confirmed v1 进入了死信；与此同时 R 的 Cancelled v2 已被应用。运维人员重放 v1（它从未被处理过）。结果是什么？" },
      options: [
        { id: "a", text: { en: "Projection CONFIRMED:1 and a confirmation intent", zh: "投影 CONFIRMED:1，以及一条确认意图" }, correct: false, why: { en: "The version guard refuses an older version.", zh: "版本守卫会拒绝更旧的版本。" } },
        { id: "b", text: { en: "Inbox row for v1, projection stays CANCELLED:2, no new intent", zh: "v1 有 inbox 行，投影保持 CANCELLED:2，没有新意图" }, correct: true, why: { en: "New event id → inbox insert succeeds; projectionRows 0 → intentRows 0.", zh: "新事件 id → inbox 插入成功；projectionRows 为 0 → intentRows 为 0。" } },
        { id: "c", text: { en: "Counted as a duplicate", zh: "被计为重复" }, correct: false, why: { en: "It was never processed, so its event id is new to the inbox.", zh: "它从未被处理过，所以它的事件 id 对 inbox 来说是新的。" } },
      ],
      hints: [{ en: "Inbox decides duplicates; the version decides effects.", zh: "inbox 判断重复；版本决定效果。" }],
      explanation: { en: "Same as `anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater`: handled, no effect, no notification.", zh: "与 `anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater` 相同：已处理、无效果、无通知。" },
      refs: ["m13.inbox-apply"],
      testIds: ["InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater"],
    },
    {
      id: "q.m13.eo-interview", category: "system-design", difficulty: "l5", format: "open", lessonId: "m13-dlt-replay-ordering",
      prompt: { en: "Interview: \"Does your event-driven pipeline provide exactly-once delivery? Defend your answer.\"", zh: "面试：“你的事件驱动管道提供 exactly-once 投递吗？为你的回答辩护。”" },
      hints: [{ en: "Say no, then say what you do guarantee and how you proved it.", zh: "先说不是，再说你保证了什么以及如何证明。" }],
      explanation: { en: "The best answer separates delivery from effect, names every at-least-once hop, and shows evidence and limits.", zh: "最好的回答把投递与效果分开，说出每个至少一次的环节，并给出证据与局限。" },
      rubric: [
        { en: "No global exactly-once delivery; every hop at-least-once (Debezium, Kafka, DLT, replay)", zh: "没有全局 exactly-once 投递；每一跳都是至少一次（Debezium、Kafka、DLT、重放）" },
        { en: "The effect is in PostgreSQL — outside any Kafka transaction", zh: "效果在 PostgreSQL 中——在任何 Kafka 事务之外" },
        { en: "Producer: outbox makes the event exist iff the transition committed; unique per transition", zh: "生产者：outbox 让事件当且仅当转换提交时存在；每次转换唯一" },
        { en: "Consumer: inbox in the same transaction + version guard → effectively-once effects", zh: "消费者：同一事务中的 inbox + 版本守卫 → 效果恰好一次" },
        { en: "Evidence E04/E05/E06/E12/E14; limits: per-registration ordering, single broker, external side effects need their own idempotency", zh: "证据 E04/E05/E06/E12/E14；局限：按报名的顺序、单 Broker、外部副作用需要自己的幂等" },
      ],
      commonMistakes: [
        { en: "Saying yes because of enable.idempotence or Kafka transactions", zh: "因为 enable.idempotence 或 Kafka 事务就说是" },
        { en: "Saying no without explaining what is guaranteed instead", zh: "只说不是，却不解释保证了什么" },
      ],
      modelAnswer: {
        en: "\"No — and I think claiming it would be wrong. Every hop is at-least-once: Debezium re-emits after a restart, Kafka redelivers anything not committed, dead-letter recovery and replay can repeat. And the effect we care about is a PostgreSQL write, which no Kafka transaction can include. What we guarantee is narrower and provable. On the producer side, the outbox row is in the same transaction as the transition, with a unique constraint per transition, so an event exists if and only if the transition committed. On the consumer side, the inbox insert shares a transaction with the effect and a version guard handles reordering, so each business effect happens once per consumer. The evidence: 810 duplicate deliveries with zero extra effects, real crashes before and after commit with one effect each, and the dual-write baseline losing twelve of sixty where the outbox lost none. Ordering is per registration, and if we ever sent real emails, that call would need its own idempotency key.\"",
        zh: "不是——而且我认为这样声称是错的。每一跳都是至少一次：Debezium 重启后会重新输出，Kafka 会重新投递未提交的内容，死信恢复与重放都可能重复。而我们关心的效果是 PostgreSQL 写入，任何 Kafka 事务都无法包含它。我们保证的东西更窄但可证明。在生产者一侧，outbox 行与转换在同一事务中，每次转换有唯一约束，所以事件当且仅当转换提交时存在。在消费者一侧，inbox 插入与效果共享事务，版本守卫处理乱序，所以每个业务效果在每个消费者上只发生一次。证据：810 次重复投递零额外效果，提交前后的真实崩溃各一个效果，双写基线 60 丢 12 而 outbox 一个不丢。顺序是按报名的；如果将来真的发送邮件，那个调用需要自己的幂等键。",
      },
      followUps: [
        { en: "How would you make an email send idempotent?", zh: "你会如何让邮件发送幂等？" },
        { en: "What changes with several consumer replicas?", zh: "有多个消费者副本时会有什么变化？" },
      ],
      refs: ["m13.inbox-doc", "m13.v5-table", "m13.e14-dual-write"],
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m13.inbox-same-tx", topic: "inbox", front: { en: "Why must the inbox row share a transaction with the side effect?", zh: "为什么 inbox 行必须与副作用共享一个事务？" }, back: { en: "So \"seen\" and \"applied\" commit together. Inbox without effect = lost event; effect without inbox = duplicate on redelivery.", zh: "让“已见”与“已应用”一起提交。有 inbox 没效果 = 事件丢失；有效果没 inbox = 重新投递时重复。" }, ref: "m13.inbox-apply", terms: ["inbox"] },
    { id: "fc.m13.dual-write", topic: "outbox", front: { en: "What is the dual-write problem?", zh: "什么是双写问题？" }, back: { en: "Writing to two systems (DB + broker) without a shared commit: a failure between them leaves one done and one not, silently. E14: direct 12 of 60 missing vs outbox 0.", zh: "在没有共同提交的情况下写入两个系统（数据库 + Broker）：两者之间的失败会让一个完成、一个没完成，而且悄无声息。E14：直接方式 60 缺 12，outbox 缺 0。" }, ref: "m13.e14-dual-write" },
    { id: "fc.m13.record-branch", topic: "outbox", front: { en: "Where is recordConfirmed called?", zh: "recordConfirmed 在哪里调用？" }, back: { en: "Inside fulfill's TransactionTemplate, only when tryReserveSeat == 1, right after registration.confirm(now).", zh: "在 fulfill 的 TransactionTemplate 内，仅当 tryReserveSeat == 1，紧接 registration.confirm(now) 之后。" }, ref: "m13.fulfill-outbox" },
    { id: "fc.m13.outbox-unique", topic: "outbox", front: { en: "What makes \"one event per transition\" a database guarantee?", zh: "什么让“每次转换一个事件”成为数据库层面的保证？" }, back: { en: "UNIQUE (aggregatetype, aggregateid, aggregate_version) on registration_domain_outbox; a violation fails the transition and is never swallowed.", zh: "registration_domain_outbox 上的 UNIQUE (aggregatetype, aggregateid, aggregate_version)；冲突让转换失败，绝不被吞掉。" }, ref: "m13.v5-table" },
    { id: "fc.m13.router-mapping", topic: "debezium", front: { en: "Outbox Event Router: where do topic, key and value come from?", zh: "Outbox Event Router：Topic、key、value 分别来自哪里？" }, back: { en: "Topic: events.${routedByValue} from aggregatetype. Key: aggregateid. Value: payload (expanded JSON). Headers: eventId, eventType, schemaVersion, aggregateVersion, occurredAt, correlationId.", zh: "Topic：由 aggregatetype 得到 events.${routedByValue}。Key：aggregateid。Value：payload（展开的 JSON）。Headers：eventId、eventType、schemaVersion、aggregateVersion、occurredAt、correlationId。" }, ref: "m13.outbox-router" },
    { id: "fc.m13.e04", topic: "inbox", front: { en: "E04 in one line", zh: "一句话说 E04" }, back: { en: "23 logical events as 833 physical records: 810 duplicates absorbed, 23 effects — zero additional effects.", zh: "23 个逻辑事件以 833 条物理记录投递：吸收了 810 次重复，23 个效果——零额外效果。" } },
    { id: "fc.m13.two-crash-windows", topic: "inbox", front: { en: "Consumer crash windows and outcomes", zh: "消费者崩溃窗口及其结果" }, back: { en: "Before commit → rollback, redeliver, applied once (E05). After commit, before ack → redeliver, inbox duplicate (E06). Both: one effect.", zh: "提交前 → 回滚、重新投递、应用一次（E05）。提交后、ack 前 → 重新投递、inbox 判重（E06）。两者：一个效果。" }, ref: "m13.fault-hooks" },
    { id: "fc.m13.no-global-eo", topic: "system-design", front: { en: "Why not global exactly-once?", zh: "为什么不是全局 exactly-once？" }, back: { en: "Every hop is at-least-once and the effect is a PostgreSQL write outside Kafka transactions. Guarantee instead: effectively-once effects per consumer (inbox + version guard).", zh: "每一跳都是至少一次，而效果是 Kafka 事务之外的 PostgreSQL 写入。转而保证：每个消费者的效果恰好一次（inbox + 版本守卫）。" }, ref: "m13.inbox-doc" },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m13-dual-write", en: "Dual write", zh: "双写", definition: { en: "Writing the same fact to two systems without a shared commit, so a failure between the writes leaves them inconsistent.", zh: "在没有共同提交的情况下把同一事实写入两个系统，导致写入之间的失败使它们不一致。" }, projectExample: { en: "E14 baseline: commit then send to `events.LabDirect`; 12 of 60 missing.", zh: "E14 基线：先提交再发送到 `events.LabDirect`；60 个缺 12 个。" }, lessonIds: ["m13-dual-write"] },
    { id: "g.m13-transactional-outbox", en: "Transactional outbox", zh: "事务性 Outbox", definition: { en: "Pattern: write an event row in the same transaction as the state change; a separate process publishes committed rows.", zh: "模式：在与状态变更同一事务中写入一行事件；由独立进程发布已提交的行。" }, projectExample: { en: "`registration_domain_outbox`, published by Debezium's Outbox Event Router.", zh: "`registration_domain_outbox`，由 Debezium 的 Outbox Event Router 发布。" }, lessonIds: ["m13-dual-write", "m13-domain-outbox"] },
    { id: "g.m13-event-id", en: "Event id", zh: "事件 id", definition: { en: "A unique identifier of one logical event, created once at the transition; consumers deduplicate on it.", zh: "一个逻辑事件的唯一标识，在转换时生成一次；消费者据此去重。" }, projectExample: { en: "Random UUID in DomainOutboxRecorder; outbox primary key `id`; inbox key `(consumer, event_id)`.", zh: "DomainOutboxRecorder 中的随机 UUID；outbox 主键 `id`；inbox 主键 `(consumer, event_id)`。" }, lessonIds: ["m13-domain-outbox"] },
    { id: "g.m13-outbox-event-router", en: "Outbox Event Router (Debezium SMT)", zh: "Outbox Event Router（Debezium SMT）", definition: { en: "A Debezium single message transform that turns outbox-table inserts into domain events, routing by a column and using another column as key.", zh: "Debezium 的单消息转换（SMT），把 outbox 表的插入变成领域事件，按某一列路由，并用另一列作为 key。" }, projectExample: { en: "`otc-domain-outbox.json`: aggregatetype → `events.Registration`, aggregateid → key.", zh: "`otc-domain-outbox.json`：aggregatetype → `events.Registration`，aggregateid → key。" }, lessonIds: ["m13-outbox-event-router"] },
    { id: "g.m13-schema-version", en: "Schema version (event)", zh: "Schema 版本（事件）", definition: { en: "A field in the envelope identifying its contract version, so consumers can accept, adapt or reject it explicitly.", zh: "信封中标识其契约版本的字段，让消费者能显式地接受、适配或拒绝。" }, projectExample: { en: "`schemaVersion` 1 written; parser accepts 1 and 2, others → DLT.", zh: "写入 `schemaVersion` 1；解析器接受 1 和 2，其他 → DLT。" }, lessonIds: ["m13-outbox-event-router"] },
    { id: "g.m13-transactional-inbox", en: "Transactional inbox", zh: "事务性 Inbox", definition: { en: "Pattern: record a processed event id under a unique key in the same transaction as the effect; a conflict means duplicate.", zh: "模式：在与效果同一事务中，以唯一键记录已处理的事件 id；冲突即表示重复。" }, projectExample: { en: "`inbox_events PRIMARY KEY (consumer, event_id)` in notification-service.", zh: "notification-service 中的 `inbox_events PRIMARY KEY (consumer, event_id)`。" }, lessonIds: ["m13-inbox-idempotent-consumer"] },
    { id: "g.m13-effectively-once", en: "Effectively-once (business effect)", zh: "业务效果恰好一次（effectively-once）", definition: { en: "Delivery may repeat, but the observable effect happens once because processing is idempotent.", zh: "投递可能重复，但由于处理是幂等的，可观测的效果只发生一次。" }, projectExample: { en: "E04: 810 duplicate deliveries, 0 additional intents.", zh: "E04：810 次重复投递，0 条额外意图。" }, lessonIds: ["m13-inbox-idempotent-consumer", "m13-crash-windows", "m13-dlt-replay-ordering"] },
    { id: "g.m13-crash-window", en: "Crash window", zh: "崩溃窗口", definition: { en: "The interval between two non-atomic steps in which a process death leaves a specific intermediate state.", zh: "两个非原子步骤之间的时间段，在此期间进程死亡会留下特定的中间状态。" }, projectExample: { en: "Between DB commit and Kafka ack (E06).", zh: "数据库提交与 Kafka ack 之间（E06）。" }, lessonIds: ["m13-crash-windows"] },
    { id: "g.m13-controlled-replay", en: "Controlled replay", zh: "受控重放", definition: { en: "Re-publishing a specific dead-lettered record after a human decision, relying on idempotent consumers.", zh: "经人工决定后重新发布某条特定的死信记录，依赖幂等的消费者。" }, projectExample: { en: "`DltReplayService.replay(partition, offset)` for synthetic lab records only.", zh: "`DltReplayService.replay(partition, offset)`，仅用于合成的实验记录。" }, lessonIds: ["m13-dlt-replay-ordering"] },
  ],
}

export default bundle
