import type { ContentBundle } from "../schema"

/**
 * Module m07: Registration Reliability. Facts verified against activity-service (working tree),
 * its tests, docs/features/015-registration-reliability.md, docs/engineering-decisions.md (D8)
 * and docs/FRONTEND_CONTEXT.md §11. Where docs and code differ, the lesson says so.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m07-invariants-idempotency
    {
      id: "m07-invariants-idempotency",
      moduleId: "m07",
      order: 10,
      title: { en: "Invariants and idempotency at every layer", zh: "不变量与每一层的幂等性" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m05-release-scripts", "m06-consumer-loop"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A registration crosses an HTTP call, a Redis script, a stream, a consumer, a PostgreSQL transaction and an acknowledgement. Any step can be repeated: a double click, a client retry after a timeout, a redelivered stream entry, two consumers claiming the same entry. Which facts must stay true no matter how often each step runs — and what makes every step safe to repeat?",
        zh: "一次报名会经过 HTTP 调用、Redis 脚本、Stream、消费者、PostgreSQL 事务和确认。任何一步都可能重复：双击、超时后客户端重试、Stream 消息重新投递、两个消费者认领同一条消息。无论每一步执行多少次，哪些事实必须始终成立？又是什么让每一步都能安全地重复？",
      },
      prerequisiteKnowledge: {
        en: "The admission and release scripts (Module 05), the consumer loop (Module 06), and the partial unique index (Module 04).",
        zh: "准入与释放脚本（模块 05）、消费者循环（模块 06）、部分唯一索引（模块 04）。",
      },
      naive: {
        explanation: {
          en: "Rely on \"it only runs once\": the client is told not to retry, the consumer is assumed not to crash, and duplicates are detected with a `SELECT` before acting.",
          zh: "依赖“它只会执行一次”：告诉客户端不要重试、假定消费者不会崩溃、在操作前用 `SELECT` 检测重复。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Duplicate detection by query (not project code)", zh: "用查询检测重复（非项目代码）" },
          code: `if (registrations.findActive(eventId, subject).isEmpty()) {   // two redeliveries both see empty
    registrations.save(new EventRegistration(subject, eventId, now));
    events.incrementSeats(eventId);
}`,
        },
      },
      failure: {
        explanation: {
          en: "Networks time out, users double-click and at-least-once queues redeliver by design. A query-then-insert duplicate check races exactly like read-then-update. The result is two active registrations for one person, two seats taken, or a seat released twice.",
          zh: "网络会超时，用户会双击，至少一次的队列按设计就会重新投递。“先查询再插入”的去重和先读后写一样会竞态。结果是同一人两条活跃报名、占两个座位，或一个座位被释放两次。",
        },
        playgroundId: "c-stream-recovery",
      },
      solution: {
        en: "**State the invariants explicitly, then give each one a mechanism that holds under repetition and concurrency:**\n\n| Invariant | Enforced by |\n|---|---|\n| I1 No overselling: CONFIRMED ≤ capacity | Redis Lua counter (`remaining <= 0` → FULL); PostgreSQL `tryReserveSeat` (`seats_taken < capacity`); `CHECK (seats_taken <= capacity)` |\n| I2 At most one active registration per (event, subject) | Partial unique index **`idx_event_registrations`** `ON event_registrations (event_id, participant_subject) WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')` (V2); Redis admitted Set (DUPLICATE) |\n| I3 Every admission ends in exactly one recorded outcome | XADD in the admission script (no admission without an entry); XACK only after CONFIRMED or a durable FAILED; PEL recovery for the rest |\n| I4 A seat returns to Redis exactly once | Guarded release (SREM before INCR); XACK as token in compensation |\n| I5 Rejections change nothing | Lua: every rejection returns before the first write; PostgreSQL: `setRollbackOnly` |\n| Derived (Redis): `seats + |admitted| = capacity` while every change goes through the scripts | DECR+SADD together, SREM+INCR together — the concurrency tests assert e.g. counter 0 and set size 10 for capacity 10 |\n\n**Idempotency per layer** — each repeated step returns the same effect:\n- **Join:** the script checks `SISMEMBER` first → DUPLICATE → the service answers with the current state (202 QUEUED, or 200 with the active registration). No second DECR or XADD.\n- **Fulfill:** active row → `ALREADY_ACTIVE`; not admitted → `NOT_ADMITTED`; a concurrent duplicate loses on the unique index → caught → `ALREADY_ACTIVE`.\n- **Failure record:** `recordFailure` refreshes the latest FAILED row (`failAgain`) instead of inserting another.\n- **Compensation:** XACK returns 1 only once per entry.\n- **Cancel:** `UPDATE ... WHERE status = 'CONFIRMED'` succeeds once; the Redis release is guarded.\n- **Admin cancel:** `WHERE status = 'OPEN'`; an already-cancelled event is a success and re-syncs the meta.\n- **Lazy meta load:** write-if-absent.\n\nThe common shape: **the idempotency key is a natural identity** — the subject in the admitted set, (event, subject) in the unique index, the stream entry id in XACK, the expected state in a conditional UPDATE. No extra idempotency-key table is needed.",
        zh: "**明确写出不变量，然后为每一条提供在重复和并发下都成立的机制：**\n\n| 不变量 | 由谁保证 |\n|---|---|\n| I1 不超卖：CONFIRMED ≤ 容量 | Redis Lua 计数器（`remaining <= 0` → FULL）；PostgreSQL `tryReserveSeat`（`seats_taken < capacity`）；`CHECK (seats_taken <= capacity)` |\n| I2 每个 (活动, subject) 最多一条活跃报名 | 部分唯一索引 **`idx_event_registrations`** `ON event_registrations (event_id, participant_subject) WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`（V2）；Redis 已准入 Set（DUPLICATE） |\n| I3 每次准入恰好有一个记录在案的结局 | 准入脚本中的 XADD（没有消息就没有准入）；只在 CONFIRMED 或持久的 FAILED 之后 XACK；其余靠 PEL 恢复 |\n| I4 座位恰好归还 Redis 一次 | 受保护的释放（先 SREM 后 INCR）；补偿中以 XACK 为令牌 |\n| I5 拒绝不改变任何东西 | Lua：所有拒绝都在第一次写之前返回；PostgreSQL：`setRollbackOnly` |\n| 推导（Redis）：只要所有修改都经过脚本，`seats + |admitted| = capacity` | DECR+SADD 一起、SREM+INCR 一起——并发测试会断言例如容量 10 时计数器 0、集合大小 10 |\n\n**每一层的幂等性**——重复执行的步骤产生相同效果：\n- **报名**：脚本先 `SISMEMBER` → DUPLICATE → 服务返回当前状态（202 QUEUED，或 200 加活跃报名）。不会再次 DECR 或 XADD。\n- **履约**：已有活跃行 → `ALREADY_ACTIVE`；未被准入 → `NOT_ADMITTED`；并发重复在唯一索引上失败 → 被捕获 → `ALREADY_ACTIVE`。\n- **失败记录**：`recordFailure` 刷新最新的 FAILED 行（`failAgain`），而不是再插一条。\n- **补偿**：XACK 对每条消息只返回一次 1。\n- **取消**：`UPDATE ... WHERE status = 'CONFIRMED'` 只成功一次；Redis 释放受保护。\n- **管理员取消**：`WHERE status = 'OPEN'`；已取消的活动视为成功，并重新同步元数据。\n- **元数据懒加载**：不存在才写。\n\n共同的形状：**幂等键就是天然身份**——已准入集合中的 subject、唯一索引中的 (活动, subject)、XACK 中的 Stream 消息 id、条件 UPDATE 中的期望状态。不需要额外的幂等键表。",
      },
      solutionMermaid: `flowchart LR
  J[join x N] -->|SISMEMBER first| D[DUPLICATE: current state]
  E[entry delivered x N] -->|active row?| AA[ALREADY_ACTIVE + XACK]
  E -->|not admitted?| NA[NOT_ADMITTED + XACK]
  E -->|concurrent insert| UI[unique index -> ALREADY_ACTIVE]
  F[failure x N] --> RF[recordFailure refreshes FAILED row]
  RF --> C[release-and-ack: XACK = 1 only once]
  X[cancel x N] --> CU[UPDATE WHERE status = CONFIRMED: 1 once]`,
      sourceRefs: [
        { ref: "m04.v2-registrations", note: { en: "Lines 37–39: the unique index that enforces I2. It is named like a plain index (`idx_event_registrations`) but it is `CREATE UNIQUE INDEX`.", zh: "第 37–39 行：保证 I2 的唯一索引。它的名字像普通索引（`idx_event_registrations`），但实际是 `CREATE UNIQUE INDEX`。" }, highlight: [37, 38, 39] },
        { ref: "m07.join", note: { en: "The DUPLICATE branch (lines 133–141): an existing active row → that registration (HTTP 200), otherwise QUEUED (HTTP 202). A retry never creates a second admission.", zh: "DUPLICATE 分支（第 133–141 行）：已有活跃行 → 返回该报名（HTTP 200），否则 QUEUED（HTTP 202）。重试永远不会产生第二次准入。" }, highlight: [133, 134, 137, 138, 140, 142] },
        { ref: "m04.fulfill-enums", note: { en: "The result vocabulary makes idempotent outcomes explicit: ALREADY_ACTIVE and NOT_ADMITTED are normal, acknowledged results — not errors.", zh: "结果词汇让幂等结果显式化：ALREADY_ACTIVE 和 NOT_ADMITTED 是正常、会被确认的结果——不是错误。" } },
        { ref: "m04.record-failure", note: { en: "Idempotent failure recording: active → ALREADY_ACTIVE (nothing written); latest FAILED → refreshed; else insert.", zh: "幂等的失败记录：活跃 → ALREADY_ACTIVE（不写）；最新为 FAILED → 刷新；否则插入。" } },
        { ref: "m05.release-ack-lua", note: { en: "Idempotency key = stream entry id, via XACK's return value.", zh: "幂等键 = Stream 消息 id，通过 XACK 的返回值实现。" } },
      ],
      testWalkthroughIds: ["wt.m07.same-user-twenty", "wt.m07.duplicate-two-consumers", "GroupEventSeatStoreTests#sameUserTwentyTimesOnlyGetsOneSeat", "GroupEventRegistrationRecoveryTests#repeatedFailureRefreshesTheFailedRecordInsteadOfDuplicatingIt"],
      tradeoffs: [
        { option: { en: "Natural idempotency keys (project)", zh: "天然幂等键（本项目）" }, pros: { en: "No extra storage; the key is the business identity; enforced by the stores themselves.", zh: "无额外存储；键即业务身份；由存储自身强制。" }, cons: { en: "One active registration per person per event is a product rule baked into the key; a future \"register a friend\" feature would need a new key.", zh: "“每人每活动一条活跃报名”这一产品规则被固化在键中；将来的“替朋友报名”功能需要新的键。" } },
        { option: { en: "Client-supplied Idempotency-Key header + stored responses", zh: "客户端提供 Idempotency-Key 头 + 存储响应" }, pros: { en: "Generic, replays the exact earlier response.", zh: "通用，可重放先前的确切响应。" }, cons: { en: "Extra table/TTL, clients must generate keys; still needs the uniqueness rule underneath.", zh: "需要额外的表/TTL，客户端必须生成键；底层仍需唯一性规则。" } },
      ],
      failureScenarios: [
        { stage: { en: "Same user, 20 concurrent joins while consumers run", zh: "同一用户 20 次并发报名，消费者同时运行" }, whatHappens: { en: "One ADMITTED, 19 DUPLICATE; one entry; one CONFIRMED row.", zh: "一次 ADMITTED，19 次 DUPLICATE；一条消息；一行 CONFIRMED。" }, recovery: { en: "Nothing to recover — verified by `sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration`.", zh: "无需恢复——由 `sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration` 验证。" } },
        { stage: { en: "Ten copies of one entry processed by two consumers at once", zh: "两个消费者同时处理同一条消息的十个副本" }, whatHappens: { en: "One CONFIRMED; the rest ALREADY_ACTIVE (or unique-index losers mapped to it).", zh: "一条 CONFIRMED；其余 ALREADY_ACTIVE（或被唯一索引拒绝后映射为它）。" }, recovery: { en: "All acknowledged, nothing released — `duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing`.", zh: "全部确认，不释放任何东西——`duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing`。" } },
      ],
      recall: [
        { prompt: { en: "Which index enforces \"no duplicate active registration\"?", zh: "哪个索引保证“没有重复的活跃报名”？" }, answer: { en: "`idx_event_registrations`, a partial UNIQUE index on (event_id, participant_subject) for CONFIRMED, PENDING, WAITLISTED, REVIEW (V2).", zh: "`idx_event_registrations`，对 (event_id, participant_subject) 在 CONFIRMED、PENDING、WAITLISTED、REVIEW 状态上的部分唯一索引（V2）。" } },
        { prompt: { en: "Name the idempotency key used by each of: join, fulfill, compensation, cancel.", zh: "说出以下各步骤使用的幂等键：报名、履约、补偿、取消。" }, answer: { en: "Join: subject in the admitted set. Fulfill: (event, subject) active row / unique index. Compensation: stream entry id via XACK. Cancel: expected state CONFIRMED in the conditional UPDATE (+ SREM for Redis).", zh: "报名：已准入集合中的 subject。履约：(活动, subject) 活跃行 / 唯一索引。补偿：通过 XACK 的 Stream 消息 id。取消：条件 UPDATE 中的期望状态 CONFIRMED（Redis 用 SREM）。" } },
      ],
      quizIds: ["q.m07.inv-unique-index", "q.m07.idem-layers", "q.m07.inv-race", "q.m07.inv-interview"],
      exerciseId: "ex.idempotent-processing",
      interviewIds: ["q.m07.inv-interview"],
      spoken: {
        s30: "Our invariants are: never more confirmed than capacity, at most one active registration per person and event, every admission ends in exactly one recorded outcome, and a seat comes back exactly once. Each has a mechanism that survives retries — the Lua counter and a conditional UPDATE plus a CHECK for capacity, a partial unique index for duplicates, ack-after-commit for outcomes, and guarded, XACK-tokened releases.",
        s60: "I start from invariants. No overselling is enforced three times: the Redis counter, the conditional UPDATE, and a CHECK constraint. No duplicate active registration is the partial unique index idx_event_registrations on event and subject for active statuses. Every admission ends in one outcome because the stream entry is written in the same script and we only ack after a durable result. Then I make every step idempotent with a natural key: join checks the admitted set first and returns the current state; fulfill returns ALREADY_ACTIVE or NOT_ADMITTED; failure recording refreshes the existing FAILED row; compensation uses XACK's return value; cancel is a conditional update on CONFIRMED.",
        s120: "The way I designed it was to write the invariants down first and then ask, for every step, what happens if it runs twice or concurrently. Invariant one, no overselling: Redis refuses at zero, Postgres refuses with seats_taken less than capacity in the UPDATE, and a CHECK constraint is the last barrier. Invariant two, one active registration per person per event: a partial unique index over CONFIRMED, PENDING, WAITLISTED and REVIEW, so cancelled and failed history doesn't block a new attempt. Invariant three, every admission ends in exactly one recorded outcome: XADD is in the admission script, and we only XACK after a commit or a durable FAILED row; anything else stays pending and is recovered. Invariant four, seats return exactly once: releases SREM before INCR, and compensation XACKs first so only the first processor of an entry releases. For idempotency I used natural keys instead of an idempotency-key table: the subject in the admitted set for join retries, the event-subject pair in the unique index for duplicate deliveries, the stream entry id for compensation, and the expected state in conditional updates for cancels. The concurrency tests then check the invariants directly — two hundred users with two consumers end with exactly ten confirmed, counter zero, ten in the set and nothing pending.",
      },
      summary: {
        keyPoints: [
          { en: "Write invariants first; give each a mechanism that tolerates repetition and concurrency.", zh: "先写不变量；为每一条提供能容忍重复与并发的机制。" },
          { en: "No duplicate active registration = partial unique index idx_event_registrations.", zh: "无重复活跃报名 = 部分唯一索引 idx_event_registrations。" },
          { en: "Every layer is idempotent with a natural key.", zh: "每一层都用天然键实现幂等。" },
          { en: "ALREADY_ACTIVE / NOT_ADMITTED / DUPLICATE are normal outcomes, not errors.", zh: "ALREADY_ACTIVE / NOT_ADMITTED / DUPLICATE 是正常结果，不是错误。" },
        ],
        misconceptions: [
          { en: "\"Idempotency means checking before acting.\" — The check must be atomic with the act or enforced by a constraint.", zh: "“幂等就是先检查再执行。”——检查必须与执行原子化，或由约束强制。" },
          { en: "\"Exactly-once delivery solves it.\" — Delivery is at-least-once; effects are made exactly-once by idempotency.", zh: "“恰好一次投递就能解决。”——投递是至少一次；效果靠幂等实现恰好一次。" },
        ],
      },
      glossary: ["g.m07-invariant", "g.idempotency"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S02", "S03"],
    },

    // ------------------------------------------------------------------ m07-fulfillment-transaction
    {
      id: "m07-fulfillment-transaction",
      moduleId: "m07",
      order: 20,
      title: { en: "The fulfillment transaction: PostgreSQL as the final authority", zh: "履约事务：PostgreSQL 作为最终权威" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m07-invariants-idempotency", "m04-transactions-in-spring"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Redis said \"yes\" seconds ago, but the world may have changed: the event was cancelled, the window closed, an operator corrected seats_taken, or the user already cancelled and this entry is a stale redelivery. Fulfillment must turn Redis's tentative yes into PostgreSQL's final answer without ever bypassing admission control or leaving the two stores out of step.",
        zh: "几秒前 Redis 说了“可以”，但世界可能已经变了：活动被取消、窗口关闭、运维修正了 seats_taken，或者用户已经取消、这条消息只是过期的重新投递。履约必须把 Redis 暂定的“可以”变成 PostgreSQL 的最终答案，同时绝不绕过准入控制，也不让两个存储失步。",
      },
      prerequisiteKnowledge: { en: "fulfill's transaction mechanics (Module 04) and the consumer loop (Module 06).", zh: "fulfill 的事务机制（模块 04）与消费者循环（模块 06）。" },
      naive: {
        explanation: {
          en: "Trust Redis: if an entry exists, insert a CONFIRMED row and increment seats_taken unconditionally.",
          zh: "信任 Redis：只要有消息，就无条件插入 CONFIRMED 行并增加 seats_taken。",
        },
      },
      failure: {
        explanation: {
          en: "A stale entry (user cancelled, seat already returned) would create a registration nobody admitted — bypassing the Redis counter and leaving Redis showing a free seat that PostgreSQL has filled. A cancelled event would gain registrations. Drift between the stores would become overselling.",
          zh: "过期的消息（用户已取消、座位已归还）会创建一条没人准入过的报名——绕过 Redis 计数器，让 Redis 显示一个其实已被 PostgreSQL 占用的空位。已取消的活动会多出报名。存储之间的漂移会变成超卖。",
        },
      },
      solution: {
        en: "`fulfill` treats the stream entry as a **request to try**, and re-decides everything in PostgreSQL:\n\n1. **Active row exists → `ALREADY_ACTIVE`.** Duplicate or redelivery; acknowledged, never released.\n2. **Subject no longer in the admitted set → `NOT_ADMITTED`.** The code comment explains: an entry whose participant was cancelled or compensated must not create a registration, \"that would bypass admission control and leave the Redis seat counter out of step with Postgres\". Nothing is written; the entry is acknowledged.\n3. **One transaction:** INSERT PENDING → `tryReserveSeat` re-checks status, window and capacity atomically → CONFIRMED (+ domain outbox row when enabled, committed or rolled back with the transition) — or rollback and a business reason.\n\n**Two-store consistency model.** Redis is the fast gate; PostgreSQL is authoritative. After the pipeline settles, the expected relation is: Redis admitted set = CONFIRMED rows (plus entries still in flight), Redis counter = capacity − |admitted|, PostgreSQL seats_taken = CONFIRMED rows. When the stores disagree, PostgreSQL wins (FULL/CANCELLED/CLOSED at fulfillment) and the Redis side is compensated. The concurrency tests assert this relation at the end of every scenario.\n\n**Documented residual window** (`015-registration-reliability.md` §10): a stale redelivery racing a cancel of the same participant — within microseconds after the PostgreSQL cancel commit and before the Redis release — could pass the `NOT_ADMITTED` guard and re-create a registration. The guard narrows the window; it does not close it.",
        zh: "`fulfill` 把 Stream 消息当作**一次尝试请求**，并在 PostgreSQL 中重新决定一切：\n\n1. **已有活跃行 → `ALREADY_ACTIVE`。** 重复或重新投递；确认，绝不释放。\n2. **subject 已不在已准入集合中 → `NOT_ADMITTED`。** 代码注释解释：参与者已取消或已补偿的消息不能创建报名，“那会绕过准入控制，并让 Redis 座位计数器与 Postgres 失步”。什么都不写；消息被确认。\n3. **一个事务**：INSERT PENDING → `tryReserveSeat` 原子地重新检查状态、窗口和容量 → CONFIRMED（启用时加一条领域 outbox 行，随状态转换一起提交或回滚）——或回滚并给出业务原因。\n\n**双存储一致性模型。** Redis 是快速闸门；PostgreSQL 是权威。流程结清后，期望的关系是：Redis 已准入集合 = CONFIRMED 行（加上仍在途的消息），Redis 计数器 = 容量 − |已准入|，PostgreSQL seats_taken = CONFIRMED 行数。两个存储不一致时以 PostgreSQL 为准（履约时 FULL/CANCELLED/CLOSED），并补偿 Redis 一侧。并发测试在每个场景结束时都会断言这一关系。\n\n**已记录的残留窗口**（`015-registration-reliability.md` §10）：同一参与者的过期重新投递与取消竞争——在 PostgreSQL 取消提交后、Redis 释放前的几微秒内——可能通过 `NOT_ADMITTED` 守卫并重新创建报名。守卫缩小了窗口，但没有关闭它。",
      },
      solutionMermaid: `flowchart TD
  E[stream entry] --> A{active row?}
  A -->|yes| AA[ALREADY_ACTIVE -> XACK]
  A -->|no| B{SISMEMBER admitted?}
  B -->|no| NA[NOT_ADMITTED -> XACK, nothing written]
  B -->|yes| T[TX: INSERT PENDING, tryReserveSeat]
  T -->|1 row| C[CONFIRMED + outbox row, COMMIT -> XACK]
  T -->|0 rows| R[ROLLBACK -> reason from PostgreSQL -> FAILED + compensate]`,
      sourceRefs: [
        { ref: "core.fulfill", note: { en: "Lines 84–93: the two guards and the comment explaining NOT_ADMITTED. Line 106: the outbox row is written only on the CONFIRMED branch, inside the transaction.", zh: "第 84–93 行：两个守卫，以及解释 NOT_ADMITTED 的注释。第 106 行：outbox 行只在 CONFIRMED 分支、在事务内写入。" }, highlight: [84, 85, 88, 89, 90, 91, 92, 104, 105, 106] },
        { ref: "core.repo-try-reserve", note: { en: "PostgreSQL's independent re-check of every admission rule.", zh: "PostgreSQL 对每一条准入规则的独立重新检查。" } },
        { ref: "m05.seatstore-is-admitted", note: { en: "The guard's Redis read. A null reply throws (treated as infrastructure → retry), never as \"not admitted\".", zh: "守卫的 Redis 读取。null 回复会抛异常（作为基础设施错误 → 重试），绝不当作“未准入”。" } },
      ],
      testWalkthroughIds: ["wt.m07.two-hundred-two-consumers", "GroupEventRegistrationRecoveryTests#entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing", "GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated", "GroupEventRegistrationRecoveryTests#unknownEventAtFulfillmentIsCompensatedAndAcknowledgedWithoutARow"],
      tradeoffs: [
        { option: { en: "Re-decide in PostgreSQL (project)", zh: "在 PostgreSQL 中重新决定（本项目）" }, pros: { en: "Stale Redis can never oversell; one authority.", zh: "过期的 Redis 永远无法导致超卖；单一权威。" }, cons: { en: "A user can get 202 and later FAILED; needs compensation and a FAILED state.", zh: "用户可能先拿到 202、之后变成 FAILED；需要补偿和 FAILED 状态。" } },
        { option: { en: "Trust Redis, write blindly", zh: "信任 Redis，盲目写入" }, pros: { en: "Simpler consumer.", zh: "消费者更简单。" }, cons: { en: "Any Redis drift or stale entry becomes a wrong registration.", zh: "任何 Redis 漂移或过期消息都会变成错误的报名。" } },
      ],
      failureScenarios: [
        { stage: { en: "Operator set seats_taken = capacity while Redis still had seats", zh: "运维把 seats_taken 设为容量，而 Redis 仍有座位" }, whatHappens: { en: "tryReserveSeat 0 → FULL → FAILED/FULL, seat compensated.", zh: "tryReserveSeat 0 → FULL → FAILED/FULL，座位被补偿。" }, recovery: { en: "PostgreSQL wins; Redis counter returns to its value.", zh: "以 PostgreSQL 为准；Redis 计数器恢复原值。" } },
        { stage: { en: "Event deleted / never existed (ghost meta in Redis)", zh: "活动被删除/从未存在（Redis 中有幽灵元数据）" }, whatHappens: { en: "Foreign key / findById → EventNotFoundException → EVENT_NOT_FOUND, no row.", zh: "外键 / findById → EventNotFoundException → EVENT_NOT_FOUND，不写行。" }, recovery: { en: "Compensated and acknowledged; status endpoint answers 404.", zh: "已补偿并确认；状态接口返回 404。" } },
        { stage: { en: "Stale redelivery after the user's cancel completed", zh: "用户取消完成后的过期重新投递" }, whatHappens: { en: "SISMEMBER 0 → NOT_ADMITTED.", zh: "SISMEMBER 0 → NOT_ADMITTED。" }, recovery: { en: "Nothing written; acknowledged.", zh: "不写任何东西；确认。" } },
      ],
      recall: [
        { prompt: { en: "Why does fulfill check the Redis admitted set before writing?", zh: "为什么 fulfill 在写入前检查 Redis 已准入集合？" }, answer: { en: "A stale entry whose participant was cancelled or compensated must not create a registration: it would bypass admission control and put Redis and PostgreSQL out of step.", zh: "参与者已取消或已补偿的过期消息不能创建报名：那会绕过准入控制，让 Redis 与 PostgreSQL 失步。" } },
        { prompt: { en: "When Redis and PostgreSQL disagree about a seat, who wins?", zh: "Redis 与 PostgreSQL 对座位的看法不一致时，谁说了算？" }, answer: { en: "PostgreSQL: the conditional UPDATE decides; the Redis side is compensated.", zh: "PostgreSQL：由条件 UPDATE 决定；Redis 一侧被补偿。" } },
      ],
      quizIds: ["q.m07.ful-not-admitted", "q.m07.ful-two-stores", "q.m07.ful-outbox-boundary", "q.m07.ful-interview"],
      interviewIds: ["q.m07.ful-interview"],
      spoken: {
        s30: "The consumer treats each stream entry as a request to try. fulfill first returns ALREADY_ACTIVE if a row exists, NOT_ADMITTED if the user is no longer in the Redis admitted set, and otherwise runs one transaction where a conditional UPDATE re-checks status, window and capacity. Postgres is the authority; if it says no, we record FAILED and compensate Redis.",
        s60: "Redis admission is a tentative yes; Postgres makes the final decision. fulfill has two guards before its transaction: an existing active row means a duplicate, so ALREADY_ACTIVE; and if the subject is no longer in the admitted set, the entry is stale — the user cancelled or was compensated — so we write nothing, otherwise we'd bypass admission and desync the counter. Then one transaction inserts PENDING and runs tryReserveSeat, which re-checks open, window and capacity. On one row we confirm and, if enabled, write the outbox event in the same transaction. On zero we roll back, pick a reason, record FAILED and compensate. Tests end every scenario by checking both stores agree.",
        s120: "The key mental model is that Redis and Postgres each have a job. Redis answers fast and filters the crowd; Postgres is authoritative. Between admission and fulfillment the world can change, so fulfill never trusts the entry. Guard one: an active registration already exists — duplicate or redelivery — return ALREADY_ACTIVE and just acknowledge. Guard two: the subject isn't in the admitted set anymore — the user cancelled or the admission was compensated — return NOT_ADMITTED and write nothing, because creating a row would bypass admission control and leave the counter out of step. Then the transaction: insert PENDING, run the conditional UPDATE that re-checks status, registration window and capacity, confirm, and write the domain outbox row only on that branch so the event commits or rolls back with the transition. If the UPDATE returns zero, Postgres wins: we roll back, diagnose CANCELLED, CLOSED, NOT_OPEN or FULL, record FAILED and run the compensate-and-ack script. After everything settles, the admitted set matches confirmed rows, the counter is capacity minus the set size, and seats_taken matches confirmed rows; our concurrency tests assert exactly that. The doc admits one residual race: a stale redelivery within microseconds of a cancel commit, before the Redis release, could slip past the guard.",
      },
      summary: {
        keyPoints: [
          { en: "Two guards before the transaction: ALREADY_ACTIVE, NOT_ADMITTED.", zh: "事务前两个守卫：ALREADY_ACTIVE、NOT_ADMITTED。" },
          { en: "PostgreSQL re-decides every rule; Redis is compensated when they disagree.", zh: "PostgreSQL 重新决定每条规则；不一致时补偿 Redis。" },
          { en: "Settled relation: admitted = confirmed, counter = capacity − admitted, seats_taken = confirmed.", zh: "结清后的关系：已准入 = 已确认，计数器 = 容量 − 已准入，seats_taken = 已确认。" },
          { en: "A documented microsecond race between stale redelivery and cancel remains.", zh: "仍存在一个已记录的、过期重新投递与取消之间的微秒级竞态。" },
        ],
        misconceptions: [
          { en: "\"Admitted in Redis means the seat is ours.\" — Only a CONFIRMED row means that.", zh: "“在 Redis 中被准入就意味着座位是我们的。”——只有 CONFIRMED 行才意味着这一点。" },
        ],
      },
      glossary: ["g.m07-invariant"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S02", "S06"],
    },

    // ------------------------------------------------------------------ m07-compensation
    {
      id: "m07-compensation",
      moduleId: "m07",
      order: 30,
      title: { en: "Compensation and reconciliation: undoing across two stores", zh: "补偿与对账：跨两个存储的撤销" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m07-fulfillment-transaction", "m05-release-scripts"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Redis and PostgreSQL cannot share a transaction. When PostgreSQL refuses an admission that Redis already granted, the Redis side must be *undone by another action* — a compensation — and the user must get a durable explanation. And when compensation itself cannot run (Redis down), something must eventually repair the drift — or we must be honest that nothing does.",
        zh: "Redis 和 PostgreSQL 无法共享事务。当 PostgreSQL 拒绝了 Redis 已经批准的准入时，Redis 一侧必须*通过另一个动作撤销*——即补偿——并且用户必须得到持久的解释。当补偿本身无法执行（Redis 宕机）时，必须最终有东西修复漂移——或者我们必须诚实地承认没有。",
      },
      prerequisiteKnowledge: { en: "Release scripts, the consumer's `fail` method, and dead letters.", zh: "释放脚本、消费者的 `fail` 方法与死信。" },
      naive: {
        explanation: {
          en: "Release the Redis seat first, then try to write the FAILED row; if anything fails, log it.",
          zh: "先释放 Redis 座位，再尝试写 FAILED 行；任何失败都只记日志。",
        },
      },
      failure: {
        explanation: {
          en: "If the FAILED write fails after the release, the user's status flips from QUEUED to NOT_REGISTERED with no reason; if the process dies between the release and the acknowledgement, the redelivered entry releases a second time. Logging is not recovery.",
          zh: "如果在释放之后 FAILED 写入失败，用户状态会从 QUEUED 变成没有原因的 NOT_REGISTERED；如果进程在释放和确认之间崩溃，重新投递的消息会再次释放。记日志不等于恢复。",
        },
        playgroundId: "c-stream-recovery",
      },
      solution: {
        en: "**Fulfillment-failure compensation** (`GroupEventRegistrationConsumer#fail`), in this order:\n1. `recordFailure(event, subject, reason)` — durable FAILED row with reason (idempotent). If an active registration exists instead → acknowledge only (the entry was a duplicate).\n2. (Retries exhausted only) a dead-letter record.\n3. `releaseAndAcknowledge` — XACK + guarded release in **one script** (codes RELEASED / NOT_ADMITTED / COUNTER_MISSING / ALREADY_ACKNOWLEDGED; metric `groupevent.compensation{result=applied|skipped, path=failure|retries_exhausted}`).\n4. For CANCELLED, CLOSED or NOT_OPEN: `refreshMetaQuietly` → `syncAdmissionMeta` so the next joins are refused at the Redis edge (self-healing of a stale meta).\nA crash anywhere before step 3 leaves the entry pending; the redelivery repeats the idempotent steps and compensates once.\n\n**Cancel compensation** (`EventRegistrationService#cancel`): PostgreSQL cancel + seat release commit first; then `releaseRedisSeat` (guarded release). A Redis failure there is counted (`groupevent.redis.release.failed`) and logged with a subject fingerprint; the committed cancel is never reported as failed.\n\n**Reconciliation — what exists:** PEL recovery (every unfinished entry is retried); lazy meta reload on META_MISSING; meta refresh after status-related failures; idempotent admin cancel that re-syncs the meta when repeated.\n**What does not exist** (`docs/engineering-decisions.md` D8, `015-registration-reliability.md` §7/§10, `FRONTEND_CONTEXT.md` §11): **no scheduled reconciler, no counter rebuild, no blind INCR.** The recorded reasoning: rebuilding the counter from PostgreSQL would ignore admissions that hold a Redis seat but are not yet written. Known residual leak: if the Redis release after a committed cancel fails, the subject stays admitted and the counter is one short — the user's status even reads QUEUED indefinitely — until an operator runs the guarded release (`SREM` then `INCR`, after checking PostgreSQL has no active row).",
        zh: "**履约失败补偿**（`GroupEventRegistrationConsumer#fail`），按以下顺序：\n1. `recordFailure(event, subject, reason)`——带原因的持久 FAILED 行（幂等）。若反而存在活跃报名 → 只确认（这条消息是重复的）。\n2. （仅重试耗尽时）一条死信记录。\n3. `releaseAndAcknowledge`——XACK + 受保护的释放，在**一个脚本**中（返回码 RELEASED / NOT_ADMITTED / COUNTER_MISSING / ALREADY_ACKNOWLEDGED；指标 `groupevent.compensation{result=applied|skipped, path=failure|retries_exhausted}`）。\n4. 对 CANCELLED、CLOSED 或 NOT_OPEN：`refreshMetaQuietly` → `syncAdmissionMeta`，让之后的报名在 Redis 边缘就被拒绝（过期元数据的自愈）。\n第 3 步之前任何地方崩溃，消息都保持 pending；重新投递会重复这些幂等步骤并只补偿一次。\n\n**取消补偿**（`EventRegistrationService#cancel`）：PostgreSQL 的取消与座位释放先提交；然后 `releaseRedisSeat`（受保护的释放）。这里的 Redis 失败会被计数（`groupevent.redis.release.failed`）并以 subject 指纹记录日志；已提交的取消绝不会被报告为失败。\n\n**对账——已有的：** PEL 恢复（每条未完成的消息都会重试）；META_MISSING 时懒加载元数据；与状态相关的失败后刷新元数据；幂等的管理员取消，重复调用时会重新同步元数据。\n**没有的**（`docs/engineering-decisions.md` D8、`015-registration-reliability.md` §7/§10、`FRONTEND_CONTEXT.md` §11）：**没有定时对账程序、没有计数器重建、没有盲目 INCR。** 记录的理由：从 PostgreSQL 重建计数器会忽略那些已占 Redis 座位但尚未写入的准入。已知残留泄漏：已提交的取消之后 Redis 释放失败，subject 仍在已准入集合中，计数器少一个——用户状态甚至会无限期显示 QUEUED——直到运维人员执行受保护的释放（确认 PostgreSQL 没有活跃行后，先 `SREM` 再 `INCR`）。",
      },
      solutionMermaid: `sequenceDiagram
  participant C as Consumer.fail
  participant PG as PostgreSQL
  participant R as Redis
  C->>PG: recordFailure (FAILED + reason, idempotent)
  opt retries exhausted
    C->>R: XADD dlq
  end
  C->>R: release-and-ack (XACK, EXISTS, SREM, INCR) atomic
  opt CANCELLED / CLOSED / NOT_OPEN
    C->>PG: findById
    C->>R: setEventMeta (syncAdmissionMeta)
  end`,
      sourceRefs: [
        { ref: "m06.consumer-fail", note: { en: "The Javadoc states the ordering rule: durable FAILED first, then compensation + acknowledgement; a crash between leaves the entry pending and the redelivery repeats the idempotent record first.", zh: "Javadoc 写明了顺序规则：先持久 FAILED，再补偿 + 确认；两者之间崩溃会让消息保持 pending，重新投递时先重复幂等的记录。" } },
        { ref: "m05.release-ack-lua", note: { en: "The compensation itself: atomic, idempotent per entry.", zh: "补偿本身：原子、按消息幂等。" } },
        { ref: "m07.release-redis-seat", note: { en: "Cancel-path compensation after the commit: success → metric applied; skipped or exception → `groupevent.redis.release.failed` + an error log with a fingerprint. No retry, no repair job.", zh: "提交后的取消路径补偿：成功 → applied 指标；跳过或异常 → `groupevent.redis.release.failed` + 带指纹的错误日志。没有重试，也没有修复任务。" } },
        { ref: "m05.sync-meta", note: { en: "The self-healing step: rewrites the Redis meta from PostgreSQL. Called by admin cancel after its commit and by the consumer after status-related failures.", zh: "自愈步骤：用 PostgreSQL 重写 Redis 元数据。由管理员取消在提交后调用，也由消费者在与状态相关的失败后调用。" } },
      ],
      testWalkthroughIds: ["wt.m07.cancelled-no-leak", "wt.m05.compensate-twice", "GroupEventRegistrationRecoveryTests#metricsCountFulfillmentFailureCompensationAndLatency", "EventRegistrationGateTests#redisFailureAfterCancelDoesNotChangeCommittedResult"],
      tradeoffs: [
        { option: { en: "Forward compensation, no reconciler (project)", zh: "前向补偿、无对账程序（本项目）" }, pros: { en: "Every compensation is idempotent and tested; no risky blind rebuild while admissions are in flight.", zh: "每次补偿都幂等且经过测试；不会在准入在途时冒险盲目重建。" }, cons: { en: "A failed release after a committed cancel needs a human; drift can persist silently except for a metric.", zh: "已提交取消后的释放失败需要人工处理；除了一个指标外，漂移可能悄无声息地持续。" } },
        { option: { en: "Periodic reconciler (hypothetical future)", zh: "周期性对账程序（假设的未来方案）" }, pros: { en: "Automatic repair of leaks.", zh: "自动修复泄漏。" }, cons: { en: "Must account for in-flight admissions (stream entries and pending), or it will oversell; needs a safe snapshot and locking strategy.", zh: "必须考虑在途准入（Stream 消息与 pending），否则会超卖；需要安全的快照与加锁策略。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis down when compensation runs", zh: "执行补偿时 Redis 宕机" }, whatHappens: { en: "releaseAndAcknowledge throws → the entry is not acknowledged → infrastructure path.", zh: "releaseAndAcknowledge 抛异常 → 消息未被确认 → 基础设施路径。" }, recovery: { en: "Redelivery re-runs fulfill (still refused), recordFailure (refresh) and compensation once Redis is back.", zh: "Redis 恢复后重新投递，重新执行 fulfill（仍被拒）、recordFailure（刷新）与补偿。" } },
        { stage: { en: "Counter missing at compensation", zh: "补偿时计数器缺失" }, whatHappens: { en: "COUNTER_MISSING: entry acknowledged, nothing created, subject stays admitted.", zh: "COUNTER_MISSING：消息被确认，不创建任何东西，subject 仍被准入。" }, recovery: { en: "Operator must restore the counter (no automatic rebuild).", zh: "需运维人员恢复计数器（不自动重建）。" } },
        { stage: { en: "Redis release fails after a committed cancel", zh: "已提交的取消之后 Redis 释放失败" }, whatHappens: { en: "One seat short; subject stays admitted; status QUEUED indefinitely; a join in that state answers QUEUED and is silently lost (doc residual leak (a)).", zh: "少一个座位；subject 仍被准入；状态无限期 QUEUED；此时的报名回答 QUEUED 却被悄悄丢失（文档残留泄漏 (a)）。" }, recovery: { en: "Manual guarded release; alert on `groupevent.redis.release.failed`.", zh: "手动执行受保护的释放；对 `groupevent.redis.release.failed` 告警。" } },
      ],
      recall: [
        { prompt: { en: "In what order does `fail` work, and why?", zh: "`fail` 按什么顺序工作？为什么？" }, answer: { en: "FAILED row first (the user's durable answer), optional DLQ, then compensate + ack atomically, then refresh the meta for status reasons. Durable record before side effects; atomic compensate+ack removes the double-release window.", zh: "先 FAILED 行（用户的持久答案），可选 DLQ，然后原子地补偿 + 确认，最后针对状态类原因刷新元数据。先持久记录再副作用；原子补偿+确认消除了重复释放窗口。" } },
        { prompt: { en: "Why is there no reconciler that resets the counter from PostgreSQL?", zh: "为什么没有从 PostgreSQL 重置计数器的对账程序？" }, answer: { en: "In-flight admissions hold Redis seats but are not yet in PostgreSQL; a rebuilt counter would hand those seats out again and oversell.", zh: "在途准入占着 Redis 座位但尚未写入 PostgreSQL；重建的计数器会把这些座位再发一次，导致超卖。" } },
      ],
      quizIds: ["q.m07.comp-order", "q.m07.comp-reconcile", "q.m07.comp-meta-refresh", "q.m07.comp-interview"],
      exerciseId: "ex.retry-compensation",
      interviewIds: ["q.m07.comp-interview"],
      spoken: {
        s30: "Redis and Postgres can't share a transaction, so when Postgres refuses an admission we compensate: first a durable FAILED row with a reason, then one Lua script that acknowledges the stream entry and returns the seat only if that acknowledgement succeeded. There's no automatic reconciler — rebuilding the counter while admissions are in flight would oversell — so the one known leak needs an operator.",
        s60: "Compensation is ordered for safety. The consumer writes a FAILED row with the reason, idempotently. If retries were exhausted it adds a dead-letter record. Then release-and-ack runs XACK, and only if that returned one, SREMs the subject and INCRs the counter — atomically, so there's no window for a double release. For cancelled, closed or not-open reasons it also refreshes the Redis meta so new joins are refused at the edge. On the cancel path, the Redis release runs after the Postgres commit and a failure is only counted and logged. We deliberately have no scheduled reconciler or counter rebuild.",
        s120: "I'd describe it as a small saga with one forward step and one compensating step. The forward step is the Redis admission; if Postgres later refuses, the compensating step must undo it, and both sides must survive crashes. So fail is ordered: durable FAILED row first — that's the user's answer and it's idempotent, refreshing the existing FAILED row on repeats — then, only for exhausted retries, a privacy-safe dead-letter record, then the release-and-ack Lua script, where XACK is the idempotency token and the release is guarded. A crash anywhere before the script leaves the entry pending, and the redelivery redoes the idempotent steps. For status-related reasons we also re-sync the Redis meta, which is our self-healing for a stale meta. Reconciliation is where I'm careful to be honest: pending recovery, lazy meta reload and admin-cancel re-sync exist; a scheduled reconciler does not, by decision D8, because rebuilding the counter from Postgres would ignore admissions that are in Redis but not yet written. The known residual is a Redis failure right after a committed cancel: one seat short, the user stuck reading QUEUED, and a metric plus a manual guarded release to fix it.",
      },
      summary: {
        keyPoints: [
          { en: "fail: FAILED row → (DLQ) → atomic compensate+ack → meta refresh.", zh: "fail：FAILED 行 →（DLQ）→ 原子补偿+确认 → 刷新元数据。" },
          { en: "Cancel: Redis release only after the PostgreSQL commit; failures counted, not hidden.", zh: "取消：只在 PostgreSQL 提交后释放 Redis；失败被计数，而非隐藏。" },
          { en: "Reconciliation exists only as pending recovery + meta repair; no counter rebuild (D8).", zh: "对账只以 pending 恢复 + 元数据修复的形式存在；不重建计数器（D8）。" },
          { en: "Known residual leak after a failed Redis release needs an operator.", zh: "Redis 释放失败后的已知残留泄漏需要运维人员处理。" },
        ],
        misconceptions: [
          { en: "\"Compensation is a rollback.\" — It is a new, forward action that must itself be idempotent.", zh: "“补偿就是回滚。”——它是一个新的前向动作，本身也必须幂等。" },
          { en: "\"There's a reconciler fixing drift.\" — There isn't; say so.", zh: "“有对账程序在修复漂移。”——没有；要直说。" },
        ],
      },
      glossary: ["g.m07-compensation", "g.m07-reconciliation"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S06", "S08"],
    },

    // ------------------------------------------------------------------ m07-retry-classification
    {
      id: "m07-retry-classification",
      moduleId: "m07",
      order: 40,
      title: { en: "Retry classification: permanent business rejection vs infrastructure retry", zh: "重试分类：永久业务拒绝 vs 基础设施重试" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m07-compensation"],
      goals: ["capstone", "l4", "l5"],
      businessProblem: {
        en: "\"The event is full\" will still be true in 30 seconds; \"the database connection was reset\" probably will not. Retrying the first wastes work and delays the user's answer; giving up on the second loses registrations. The consumer must classify every failure correctly, record permanent ones durably with a machine-readable reason, and expose them honestly to the user.",
        zh: "“活动已满”在 30 秒后仍然成立；“数据库连接被重置”大概不会。重试前者浪费工作并拖延用户的答复；放弃后者会丢失报名。消费者必须正确分类每一次失败，持久地记录永久失败并附上机器可读的原因，并诚实地展示给用户。",
      },
      prerequisiteKnowledge: { en: "fulfill's exception contract and the consumer's `resolve`/`handleInfrastructureFailure`.", zh: "fulfill 的异常契约以及消费者的 `resolve`/`handleInfrastructureFailure`。" },
      naive: {
        explanation: {
          en: "Catch `Exception`, retry everything N times, then store the exception message as the failure reason.",
          zh: "捕获 `Exception`，所有错误都重试 N 次，然后把异常消息存为失败原因。",
        },
      },
      failure: {
        explanation: {
          en: "A cancelled-event entry is retried for minutes while the user waits; the stored message may contain SQL, hostnames or secrets and is useless to a frontend that needs a stable code; transient errors that outlast N quick retries become permanent failures.",
          zh: "取消活动的消息被重试数分钟而用户在等待；存储的消息可能包含 SQL、主机名或机密，对需要稳定代码的前端毫无用处；持续时间超过 N 次快速重试的暂时错误会变成永久失败。",
        },
      },
      solution: {
        en: "**Classification by exception type** (fulfill's Javadoc is the contract):\n\n| Thrown by fulfill | Class | Consumer action | Stored | Status endpoint |\n|---|---|---|---|---|\n| `EventRegistrationException(reason)` with `EventJoinReason` CANCELLED / NOT_OPEN / CLOSED / FULL | permanent business | `fail` immediately (no retry) | FAILED + `RegistrationFailureReason.from(reason)` | `FAILED` + same reason |\n| `EventNotFoundException` | permanent | `fail` (EVENT_NOT_FOUND) | no row (foreign key) | 404 |\n| any other `RuntimeException` (DB down, Redis timeout, an unexplained `DataIntegrityViolationException` rethrown by fulfill, …) | infrastructure | leave pending; retry with backoff while `delivery < maxAttempts` | at the limit FAILED + `PROCESSING_FAILED` + DLQ | `FAILED` + `PROCESSING_FAILED` |\n| unparseable entry | poison | DLQ `MALFORMED_ENTRY` + XACK | nothing | unaffected |\n\nThe reason is an **enum**, never exception text: the V3 comment says so, `RegistrationFailureReason`'s Javadoc says so, and `MyRegistrationStatusResponse.failed` defaults to PROCESSING_FAILED if the reason is null. `recordFailure` refreshes an existing FAILED row (`failAgain`) instead of inserting duplicates, and FAILED is not an active status, so the user can join again.\n\n**Frontend mapping** (`registrationMachine.ts`): FULL, NOT_OPEN, CLOSED, CANCELLED → \"rejected\" with that reason; EVENT_NOT_FOUND, PROCESSING_FAILED → neutral \"not completed\". Register/Try again is offered from `not-completed` and from `rejected` only for FULL and NOT_OPEN.\n\nNote the two vocabularies: `EventJoinReason` (4 values) is what the *synchronous* join refuses with (HTTP 409, code = reason) and what fulfill throws; `RegistrationFailureReason` (6 values) adds EVENT_NOT_FOUND and PROCESSING_FAILED for *asynchronous* outcomes.",
        zh: "**按异常类型分类**（fulfill 的 Javadoc 就是契约）：\n\n| fulfill 抛出 | 类别 | 消费者动作 | 存储内容 | 状态接口 |\n|---|---|---|---|---|\n| `EventRegistrationException(reason)`，`EventJoinReason` 为 CANCELLED / NOT_OPEN / CLOSED / FULL | 永久业务 | 立即 `fail`（不重试） | FAILED + `RegistrationFailureReason.from(reason)` | `FAILED` + 相同原因 |\n| `EventNotFoundException` | 永久 | `fail`（EVENT_NOT_FOUND） | 不写行（外键） | 404 |\n| 其他任何 `RuntimeException`（数据库宕机、Redis 超时、fulfill 重新抛出的无法解释的 `DataIntegrityViolationException`……） | 基础设施 | 保持 pending；在 `delivery < maxAttempts` 时按退避重试 | 达到上限时 FAILED + `PROCESSING_FAILED` + DLQ | `FAILED` + `PROCESSING_FAILED` |\n| 无法解析的消息 | 有毒 | DLQ `MALFORMED_ENTRY` + XACK | 无 | 不受影响 |\n\n原因是**枚举**，绝不是异常文本：V3 的注释这样说，`RegistrationFailureReason` 的 Javadoc 这样说，`MyRegistrationStatusResponse.failed` 在原因为 null 时默认为 PROCESSING_FAILED。`recordFailure` 会刷新已有的 FAILED 行（`failAgain`），而不是插入重复行；FAILED 不是活跃状态，所以用户可以再次报名。\n\n**前端映射**（`registrationMachine.ts`）：FULL、NOT_OPEN、CLOSED、CANCELLED → 带该原因的“被拒绝”；EVENT_NOT_FOUND、PROCESSING_FAILED → 中性的“未完成”。“报名/重试”只在 `not-completed` 时，以及 `rejected` 中仅 FULL 和 NOT_OPEN 时提供。\n\n注意两套词汇：`EventJoinReason`（4 个值）是*同步*报名拒绝时使用的（HTTP 409，code = 原因），也是 fulfill 抛出的；`RegistrationFailureReason`（6 个值）为*异步*结果增加了 EVENT_NOT_FOUND 和 PROCESSING_FAILED。",
      },
      solutionMermaid: `flowchart TD
  X[exception from fulfill] --> A{type}
  A -->|EventRegistrationException| P[permanent: FAILED + reason, compensate, ack]
  A -->|EventNotFoundException| N[permanent: no row, compensate, ack]
  A -->|other RuntimeException| I{delivery < maxAttempts?}
  I -->|yes| W[pending, backoff retry]
  I -->|no| PF[FAILED PROCESSING_FAILED + DLQ + compensate + ack]`,
      sourceRefs: [
        { ref: "m06.consumer-resolve", note: { en: "The classification point: two catch clauses for permanent exceptions; everything else escapes to the infrastructure path.", zh: "分类点：两个 catch 子句处理永久异常；其他一切逃逸到基础设施路径。" } },
        { ref: "m07.failure-reason", note: { en: "Six reasons and the total mapping from the four `EventJoinReason` values (an exhaustive switch: adding a join reason without a failure reason will not compile).", zh: "六个原因，以及从四个 `EventJoinReason` 值出发的全映射（穷尽的 switch：新增报名原因而不加失败原因将无法编译）。" } },
        { ref: "m07.join-reason", note: { en: "The synchronous refusal vocabulary.", zh: "同步拒绝的词汇。" } },
        { ref: "m07.handler-409", note: { en: "Synchronous refusals become `409` with `code` = the EventJoinReason name.", zh: "同步拒绝变成 `409`，`code` = EventJoinReason 名称。" } },
        { ref: "m04.v3-failure-reason", note: { en: "The column, the CHECK that allows a reason only on FAILED rows, and the comment: \"The reason is never an exception message.\"", zh: "该列、只允许 FAILED 行带原因的 CHECK，以及注释：“The reason is never an exception message.”" } },
      ],
      testWalkthroughIds: ["wt.m07.failed-rejoin", "GroupEventRegistrationRecoveryTests#transientDatabaseFailureIsRetriedThenSucceeds", "GroupEventRegistrationRecoveryTests#closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated", "GroupEventRegistrationRecoveryTests#notYetOpenWindowAtFulfillmentIsFailedWithReasonNotOpen", "registrationMachine.test.ts#offers another join after FULL and NOT_OPEN only"],
      tradeoffs: [
        { option: { en: "Classify by exception type (project)", zh: "按异常类型分类（本项目）" }, pros: { en: "Simple, explicit contract; business reasons immediate.", zh: "简单、明确的契约；业务原因立即可知。" }, cons: { en: "Unknown bugs (e.g. a constraint violation) are retried as infrastructure and end as PROCESSING_FAILED after minutes.", zh: "未知 bug（例如约束冲突）会被当作基础设施错误重试，数分钟后以 PROCESSING_FAILED 结束。" } },
        { option: { en: "Retry everything", zh: "全部重试" }, pros: { en: "No classification code.", zh: "无需分类代码。" }, cons: { en: "Slow answers for permanent refusals; wasted load.", zh: "永久拒绝的答复很慢；浪费负载。" } },
      ],
      failureScenarios: [
        { stage: { en: "Window closed between admission and fulfillment (queue behind)", zh: "准入与履约之间窗口关闭（队列落后）" }, whatHappens: { en: "CLOSED is permanent → FAILED/CLOSED, compensated, meta refreshed.", zh: "CLOSED 是永久的 → FAILED/CLOSED，已补偿，元数据已刷新。" }, recovery: { en: "None needed; a documented consequence (limitation (c)): an admission just before closing can end FAILED/CLOSED.", zh: "无需恢复；已记录的后果（局限 (c)）：临近截止前的准入可能以 FAILED/CLOSED 结束。" } },
        { stage: { en: "Database blip for 2 seconds", zh: "数据库抖动 2 秒" }, whatHappens: { en: "Infrastructure → pending → retried after min-idle.", zh: "基础设施错误 → pending → min-idle 后重试。" }, recovery: { en: "Confirmed on the retry (`transientDatabaseFailureIsRetriedThenSucceeds`).", zh: "重试时确认（`transientDatabaseFailureIsRetriedThenSucceeds`）。" } },
      ],
      recall: [
        { prompt: { en: "Which exceptions from fulfill are permanent?", zh: "fulfill 抛出的哪些异常是永久的？" }, answer: { en: "EventRegistrationException (CANCELLED, NOT_OPEN, CLOSED, FULL) and EventNotFoundException. Everything else is infrastructure.", zh: "EventRegistrationException（CANCELLED、NOT_OPEN、CLOSED、FULL）和 EventNotFoundException。其他都是基础设施错误。" } },
        { prompt: { en: "Why store an enum reason instead of the exception message?", zh: "为什么存储枚举原因，而不是异常消息？" }, answer: { en: "Stable machine-readable codes for the frontend, and no leakage of SQL, hosts or secrets; the CHECK constraint ties the reason to FAILED rows.", zh: "为前端提供稳定的机器可读代码，且不泄露 SQL、主机或机密；CHECK 约束把原因绑定到 FAILED 行。" } },
      ],
      quizIds: ["q.m07.retry-classify", "q.m07.retry-mapping", "q.m07.retry-failed-shape", "q.m07.retry-interview"],
      interviewIds: ["q.m07.retry-interview"],
      spoken: {
        s30: "We classify by exception type. A business rejection from fulfill — cancelled, not open, closed or full — is permanent: we record FAILED with that reason right away and compensate. A missing event is permanent too. Anything else is infrastructure: we leave the entry pending and retry with backoff, and after five deliveries record PROCESSING_FAILED and dead-letter it.",
        s60: "fulfill has an explicit exception contract. EventRegistrationException carries an EventJoinReason, and the consumer maps it with RegistrationFailureReason.from to a durable FAILED row — no retries, because it won't change. EventNotFoundException is permanent but writes no row because of the foreign key; the status endpoint returns 404. Every other runtime exception is treated as infrastructure and retried with linear backoff, up to five deliveries; then PROCESSING_FAILED plus a dead letter. Reasons are enums, never exception text — the migration even has a CHECK that only FAILED rows carry a reason. The frontend shows the four business reasons as rejections and the other two as a neutral 'couldn't complete'.",
        s120: "Retry policy only works if you classify correctly, so we made it a contract on fulfill. Permanent business rejections are EventRegistrationException with one of four EventJoinReasons — cancelled, not open, closed, full — which are the same values the synchronous join returns as 409 codes. The consumer turns them into a FAILED row with RegistrationFailureReason.from, compensates, and acknowledges immediately; retrying 'full' just wastes a minute of the user's time. EventNotFoundException is permanent too, but there's no row to write because event_id is a foreign key. Everything else — database down, Redis timeouts, even a constraint violation fulfill couldn't explain — is infrastructure: leave it in the PEL and retry with backoff, then PROCESSING_FAILED and a dead letter at the fifth delivery. Malformed entries are poison and go straight to the DLQ. Reasons are enums in a column guarded by a CHECK, recordFailure refreshes rather than duplicates, and FAILED isn't active so the user can rejoin. One honest trade-off: an unexpected bug looks like infrastructure, so it takes minutes to surface as PROCESSING_FAILED — the retry and dead-letter metrics are how you'd notice.",
      },
      summary: {
        keyPoints: [
          { en: "Permanent: EventRegistrationException, EventNotFoundException → fail now.", zh: "永久：EventRegistrationException、EventNotFoundException → 立即 fail。" },
          { en: "Infrastructure: everything else → pending, backoff, PROCESSING_FAILED + DLQ at the limit.", zh: "基础设施：其他一切 → pending、退避，达到上限时 PROCESSING_FAILED + DLQ。" },
          { en: "Reasons are enums (6), never exception text; FAILED does not block a new attempt.", zh: "原因是枚举（6 个），绝不是异常文本；FAILED 不阻止新的尝试。" },
        ],
        misconceptions: [
          { en: "\"FAILED means the user can never register.\" — FAILED is per attempt; joining again is allowed.", zh: "“FAILED 意味着用户再也不能报名。”——FAILED 针对单次尝试；可以再次报名。" },
        ],
      },
      glossary: ["g.m07-permanent-failure", "g.m07-durable-failure"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S07"],
    },

    // ------------------------------------------------------------------ m07-unknown-outcomes
    {
      id: "m07-unknown-outcomes",
      moduleId: "m07",
      order: 50,
      title: { en: "Unknown outcomes: 503, outcome UNKNOWN / NOT_EXECUTED and Retry-After", zh: "未知结果：503、outcome UNKNOWN / NOT_EXECUTED 与 Retry-After" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m07-invariants-idempotency", "m05-key-design-roundtrips"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A join times out after 2 seconds. Did Redis run the admission script or not? The server genuinely does not know: the command may have been executed and only the reply lost. If the API says \"failed\", the user may give up a seat they hold; if it says \"queued\", it may be lying. What should an honest API answer, and what should the client do next?",
        zh: "一次报名在 2 秒后超时。Redis 到底执行了准入脚本没有？服务器确实不知道：命令可能已执行，只是回复丢了。如果 API 说“失败”，用户可能放弃一个已占的座位；如果说“排队中”，可能是在撒谎。诚实的 API 应该怎么回答？客户端接下来该做什么？",
      },
      prerequisiteKnowledge: { en: "Redis timeouts (Module 05) and the idempotent DUPLICATE path.", zh: "Redis 超时（模块 05）与幂等的 DUPLICATE 路径。" },
      naive: {
        explanation: {
          en: "Map every Redis exception to \"registration failed, please try again\" (or a generic 500).",
          zh: "把所有 Redis 异常都映射为“报名失败，请重试”（或通用的 500）。",
        },
      },
      failure: {
        explanation: {
          en: "The repository reproduced the window for real: `realRedisPauseShowsTheTimedOutAdmissionStillExecutes` freezes the Redis container with `docker pause`, the join times out, Redis is resumed, and the buffered admission executes — the user is admitted although the caller was told 503. A \"failed\" message would be false.",
          zh: "仓库真实地复现了这个窗口：`realRedisPauseShowsTheTimedOutAdmissionStillExecutes` 用 `docker pause` 冻结 Redis 容器，报名超时，Redis 恢复后缓冲的准入命令被执行——用户已被准入，而调用方得到的是 503。“失败”的提示是错误的。",
        },
      },
      solution: {
        en: "**Server: say what you know.** `EventRegistrationService#admit` catches `RedisConnectionFailureException` and `QueryTimeoutException` and throws `RedisAdmissionUnavailableException` (comment: \"A timeout or a lost connection does not prove the command did not execute\"). The handler answers **`503`, `code: REDIS_ADMISSION_UNAVAILABLE`, `outcome: UNKNOWN`, header `Retry-After: 2`**.\n- `outcome: NOT_EXECUTED` is used only when the script provably refused before writing: `SeatCounterNotReadyException` (counter missing, or meta still missing after the lazy load) → `503 SEAT_COUNTER_NOT_READY`.\n- A status read that fails on Redis → 503 with **no** `outcome` (a read changes nothing).\n- Conservative choice worth noticing: even a connection *refused* is reported as UNKNOWN (`commandNotExecutedLeavesNotRegistered` expects `outcome: UNKNOWN` although nothing ran) — the service does not try to prove non-execution.\n- Not covered: a Redis error reply that is neither a timeout nor a connection failure (e.g. OOM) answers a plain 500 without `outcome` (limitation (e)).\n\n**Truth afterwards:** the status endpoint reports QUEUED if the admission executed (then CONFIRMED/FAILED), NOT_REGISTERED if it did not.\n**Safe retry:** a retried join hits DUPLICATE and never double-admits (`retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits`).\n**Client:** per FRONTEND_CONTEXT, the UI ignores `outcome` and treats every 503/timeout as uncertain: it **never auto-retries the join**, makes one recovery status read after 2 s, and lets the status read decide.",
        zh: "**服务器：说出你知道的。** `EventRegistrationService#admit` 捕获 `RedisConnectionFailureException` 和 `QueryTimeoutException`，抛出 `RedisAdmissionUnavailableException`（注释：“超时或连接丢失并不能证明命令没有执行”）。处理器返回 **`503`、`code: REDIS_ADMISSION_UNAVAILABLE`、`outcome: UNKNOWN`、响应头 `Retry-After: 2`**。\n- `outcome: NOT_EXECUTED` 只用于脚本能被证明在写入前就拒绝的情况：`SeatCounterNotReadyException`（计数器缺失，或懒加载后元数据仍缺失）→ `503 SEAT_COUNTER_NOT_READY`。\n- 在 Redis 上失败的状态读取 → 503，**不带** `outcome`（读取不改变任何东西）。\n- 值得注意的保守选择：即使连接被*拒绝*也报告为 UNKNOWN（`commandNotExecutedLeavesNotRegistered` 期望 `outcome: UNKNOWN`，尽管什么都没执行）——服务不试图证明未执行。\n- 未覆盖：既不是超时也不是连接失败的 Redis 错误回复（例如 OOM）会返回不带 `outcome` 的普通 500（局限 (e)）。\n\n**事后的真相**：若准入已执行，状态接口报告 QUEUED（然后 CONFIRMED/FAILED）；若未执行，报告 NOT_REGISTERED。\n**安全重试**：重试的报名命中 DUPLICATE，绝不会重复准入（`retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits`）。\n**客户端**：根据 FRONTEND_CONTEXT，UI 忽略 `outcome`，把所有 503/超时视为不确定：**绝不自动重试报名**，2 秒后做一次恢复性状态读取，由状态读取决定。",
      },
      solutionMermaid: `sequenceDiagram
  participant U as Client
  participant A as activity-service
  participant R as Redis
  U->>A: POST join
  A->>R: EVALSHA admit
  Note over R: executes (DECR, SADD, XADD)
  R--xA: reply lost / 2 s timeout
  A-->>U: 503 outcome UNKNOWN, Retry-After 2
  U->>A: (2 s later) GET registrations/me
  A->>R: SISMEMBER -> 1
  A-->>U: 200 QUEUED
  U->>A: (optional) POST join again
  A->>R: EVALSHA -> DUPLICATE
  A-->>U: 202 QUEUED (no second seat)`,
      sourceRefs: [
        { ref: "core.reg-admit", note: { en: "The catch and its comment are the whole philosophy: failure to hear back ≠ failure to execute.", zh: "catch 及其注释就是全部理念：没收到回复 ≠ 没有执行。" } },
        { ref: "m07.redis-unavailable-ex", note: { en: "Join → UNKNOWN; `forRead` → null outcome.", zh: "报名 → UNKNOWN；`forRead` → outcome 为 null。" } },
        { ref: "m07.admission-outcome", note: { en: "The two values and their meaning in Javadoc.", zh: "两个值及其在 Javadoc 中的含义。" } },
        { ref: "m07.seat-not-ready-ex", note: { en: "The only NOT_EXECUTED source.", zh: "NOT_EXECUTED 的唯一来源。" } },
        { ref: "m07.handler-503", note: { en: "Both 503 handlers set `outcome` only when present and add `Retry-After: 2` through `unavailable(...)`.", zh: "两个 503 处理器只在存在时设置 `outcome`，并通过 `unavailable(...)` 添加 `Retry-After: 2`。" } },
      ],
      testWalkthroughIds: ["wt.m07.unknown-executed", "wt.m07.real-pause", "GroupEventAmbiguousAdmissionTests#commandNotExecutedLeavesNotRegistered", "GroupEventAmbiguousAdmissionTests#retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits", "GroupEventAmbiguousAdmissionTests#missingSeatCounterReportsNotExecuted", "registrationMachine.test.ts#after an uncertain join, the automatic read maps the answer"],
      tradeoffs: [
        { option: { en: "UNKNOWN + status endpoint + idempotent retry (project)", zh: "UNKNOWN + 状态接口 + 幂等重试（本项目）" }, pros: { en: "Never lies; retries safe; works for any network failure.", zh: "从不撒谎；重试安全；适用于任何网络故障。" }, cons: { en: "Client logic is more complex; users see \"we're checking\" instead of a clean answer.", zh: "客户端逻辑更复杂；用户看到的是“正在确认”而不是干净的答案。" } },
        { option: { en: "Server retries the script itself until it gets a reply", zh: "服务器自己重试脚本直到收到回复" }, pros: { en: "Client sees fewer 503s.", zh: "客户端看到的 503 更少。" }, cons: { en: "Holds request threads during an outage; still needs DUPLICATE for safety.", zh: "故障期间占用请求线程；为了安全仍需 DUPLICATE。" } },
      ],
      failureScenarios: [
        { stage: { en: "Script executed, reply lost", zh: "脚本已执行，回复丢失" }, whatHappens: { en: "503 UNKNOWN; user is admitted.", zh: "503 UNKNOWN；用户已被准入。" }, recovery: { en: "Status read → QUEUED → CONFIRMED; retry → DUPLICATE.", zh: "状态读取 → QUEUED → CONFIRMED；重试 → DUPLICATE。" } },
        { stage: { en: "Connection refused (not executed)", zh: "连接被拒绝（未执行）" }, whatHappens: { en: "503 UNKNOWN (conservative); nothing changed.", zh: "503 UNKNOWN（保守）；什么都没变。" }, recovery: { en: "Status read → NOT_REGISTERED; the user may join again (admitted once).", zh: "状态读取 → NOT_REGISTERED；用户可以再次报名（只会准入一次）。" } },
        { stage: { en: "Seat counter missing", zh: "座位计数器缺失" }, whatHappens: { en: "503 SEAT_COUNTER_NOT_READY, NOT_EXECUTED.", zh: "503 SEAT_COUNTER_NOT_READY，NOT_EXECUTED。" }, recovery: { en: "Retry later; operator must restore the counter.", zh: "稍后重试；需运维人员恢复计数器。" } },
      ],
      recall: [
        { prompt: { en: "When is `outcome: NOT_EXECUTED` returned, and when UNKNOWN?", zh: "什么时候返回 `outcome: NOT_EXECUTED`，什么时候返回 UNKNOWN？" }, answer: { en: "NOT_EXECUTED only for SEAT_COUNTER_NOT_READY (the script refused before any write). UNKNOWN for every Redis connection failure or timeout on join. Status reads carry no outcome.", zh: "NOT_EXECUTED 只用于 SEAT_COUNTER_NOT_READY（脚本在任何写入前拒绝）。报名时所有 Redis 连接失败或超时都是 UNKNOWN。状态读取不带 outcome。" } },
        { prompt: { en: "Why is a blind retry after UNKNOWN safe?", zh: "为什么 UNKNOWN 之后盲目重试是安全的？" }, answer: { en: "The script checks SISMEMBER first: if the first call executed, the retry returns DUPLICATE and the service answers with the current state; no second seat or entry.", zh: "脚本先检查 SISMEMBER：如果第一次调用已执行，重试返回 DUPLICATE，服务返回当前状态；不会有第二个座位或消息。" } },
      ],
      quizIds: ["q.m07.unk-outcome-codes", "q.m07.unk-timeout-meaning", "q.m07.unk-client-recovery", "q.m07.unk-interview"],
      interviewIds: ["q.m07.unk-interview"],
      spoken: {
        s30: "A timeout doesn't mean the Redis script didn't run — we proved that with a docker pause test. So a join that fails on Redis returns 503 with outcome UNKNOWN and Retry-After two seconds. The client never auto-retries; it reads the status endpoint, which says QUEUED if the admission ran, and a retried join is idempotent anyway.",
        s60: "We treat ambiguous outcomes explicitly. When the admission call hits a connection failure or a timeout, the service throws RedisAdmissionUnavailableException and the API returns 503 REDIS_ADMISSION_UNAVAILABLE with outcome UNKNOWN and Retry-After: 2. Only a missing seat counter is NOT_EXECUTED, because the script refused before writing. Status reads that fail have no outcome at all. Afterwards the status endpoint tells the truth — QUEUED then CONFIRMED, or NOT_REGISTERED — and a retried join returns DUPLICATE instead of a second seat. The frontend never retries the join automatically; it does one status read two seconds later.",
        s120: "This is the classic two-generals problem at the edge of the system. The admission script can execute in Redis and the reply can still be lost, so the server genuinely doesn't know. We have a test that literally pauses the Redis container, lets the join time out, unpauses it, and shows the buffered admission executes — the user is queued although the caller got a 503. So the contract is honest: join failures on connection loss or timeout return 503 with outcome UNKNOWN and Retry-After two; we even report a refused connection as UNKNOWN rather than trying to prove nothing ran. NOT_EXECUTED is reserved for SEAT_COUNTER_NOT_READY, where the script itself refused before any write. A failing status read has no outcome because reads change nothing. Resolution comes from two properties: the status endpoint reads the real state — QUEUED if the subject is in the admitted set, then CONFIRMED or FAILED — and the join is idempotent through the DUPLICATE branch, so even a blind retry can't double-admit. The client follows the rule 'uncertain is not failure': it doesn't retry the join, it reads status once after two seconds and shows the answer. One gap the docs admit: other Redis error replies like OOM still produce a plain 500 without an outcome.",
      },
      summary: {
        keyPoints: [
          { en: "Timeout or lost connection ≠ not executed.", zh: "超时或连接丢失 ≠ 未执行。" },
          { en: "Join: 503 REDIS_ADMISSION_UNAVAILABLE, outcome UNKNOWN, Retry-After 2.", zh: "报名：503 REDIS_ADMISSION_UNAVAILABLE，outcome UNKNOWN，Retry-After 2。" },
          { en: "NOT_EXECUTED only for SEAT_COUNTER_NOT_READY; reads carry no outcome.", zh: "NOT_EXECUTED 只用于 SEAT_COUNTER_NOT_READY；读取不带 outcome。" },
          { en: "Truth from the status endpoint; retries safe via DUPLICATE; client never auto-retries join.", zh: "真相来自状态接口；通过 DUPLICATE 保证重试安全；客户端绝不自动重试报名。" },
        ],
        misconceptions: [
          { en: "\"503 means it failed.\" — Here it means unknown.", zh: "“503 就是失败。”——这里它表示未知。" },
          { en: "\"Connection refused proves nothing ran, so NOT_EXECUTED.\" — The code still reports UNKNOWN, deliberately conservative.", zh: "“连接被拒绝证明什么都没执行，所以是 NOT_EXECUTED。”——代码仍报告 UNKNOWN，有意保守。" },
        ],
      },
      glossary: ["g.m07-unknown-outcome"],
      playgrounds: ["c-stream-recovery"],
    },

    // ------------------------------------------------------------------ m07-cancellation-release
    {
      id: "m07-cancellation-release",
      moduleId: "m07",
      order: 60,
      title: { en: "Cancellation and capacity release", zh: "取消与容量释放" },
      depth: "core",
      estMinutes: 45,
      prereqs: ["m07-compensation", "m04-locking-strategies"],
      goals: ["capstone", "l4", "l5"],
      businessProblem: {
        en: "A confirmed participant cancels; the seat must become available again in both PostgreSQL and Redis, exactly once, even under repeated clicks. And what about a user who clicks cancel while still QUEUED — or after their attempt FAILED? The API must never claim a cancellation that did not happen.",
        zh: "一位已确认的参与者取消报名；座位必须在 PostgreSQL 和 Redis 中都重新可用，而且即使重复点击也只释放一次。那么仍在 QUEUED 时点击取消的用户——或尝试已经 FAILED 之后点取消的用户呢？API 绝不能声称发生了并未发生的取消。",
      },
      prerequisiteKnowledge: { en: "Conditional updates and concurrent cancels (Module 04), guarded release (Module 05).", zh: "条件更新与并发取消（模块 04）、受保护的释放（模块 05）。" },
      naive: {
        explanation: {
          en: "Release the Redis seat first, then update PostgreSQL; return 200 \"cancelled\" whenever the request succeeds.",
          zh: "先释放 Redis 座位，再更新 PostgreSQL；只要请求成功就返回 200“已取消”。",
        },
      },
      failure: {
        explanation: {
          en: "If PostgreSQL then fails, Redis has handed out a seat that PostgreSQL still considers taken — the next admission will be refused at fulfillment (FULL), or worse, drift accumulates. Returning \"cancelled\" for a QUEUED request lies: the admission continues and becomes CONFIRMED.",
          zh: "如果之后 PostgreSQL 失败，Redis 已经把一个 PostgreSQL 仍认为被占用的座位发了出去——下一个准入会在履约时被拒（FULL），或者更糟，漂移不断累积。对 QUEUED 请求返回“已取消”是在撒谎：准入会继续并变成 CONFIRMED。",
        },
      },
      solution: {
        en: "**`DELETE /api/group-events/{id}/registrations` → always `204 No Content`.** It deliberately proves nothing; the client must read the status afterwards.\n\n**Cancel of a CONFIRMED registration** (`EventRegistrationService#cancel`), one TransactionTemplate:\n1. `findById` (404 if the event is missing).\n2. If the domain outbox is enabled: `lockConfirmedRegistrationId` (`SELECT … FOR UPDATE`).\n3. `tryCancelRegistration`: `UPDATE … SET status = 'CANCELLED' WHERE … AND status = 'CONFIRMED'` → 0 means nothing to cancel (return false).\n4. `tryReleaseSeat` must return exactly 1, else `IllegalStateException` rolls back everything.\n5. Outbox `RegistrationCancelled` (when enabled).\n**After the commit:** `releaseRedisSeat` → guarded `release-group-event.lua`. Redis failure → metric + log, the committed cancel stands.\n\n**Cancel of a QUEUED admission: not implemented — a no-op.** No CONFIRMED row exists, so `tryCancelRegistration` returns 0 and nothing changes; the admission completes as CONFIRMED (or FAILED) and the user can cancel then (`cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat`). The frontend does not offer cancel while processing; cancel is offered only from `confirmed`.\n**Cancel after FAILED:** 204, FAILED row untouched, no seat released (`cancellingAfterAFailureDoesNotTouchTheFailedRecord`).\n**After cancel, status reads** `NOT_REGISTERED` (CANCELLED is not active, not admitted, latest row is not FAILED); the user may join again — a new row, since CANCELLED history does not occupy the unique slot.\n**Admin cancels the event:** existing registrations are **not** touched (no rows cancelled, no seats released); queued admissions fail at fulfillment with CANCELLED.",
        zh: "**`DELETE /api/group-events/{id}/registrations` → 总是 `204 No Content`。** 它刻意不证明任何事；客户端之后必须读取状态。\n\n**取消 CONFIRMED 报名**（`EventRegistrationService#cancel`），一个 TransactionTemplate：\n1. `findById`（活动不存在则 404）。\n2. 若启用领域 outbox：`lockConfirmedRegistrationId`（`SELECT … FOR UPDATE`）。\n3. `tryCancelRegistration`：`UPDATE … SET status = 'CANCELLED' WHERE … AND status = 'CONFIRMED'` → 0 表示无可取消（返回 false）。\n4. `tryReleaseSeat` 必须恰好返回 1，否则 `IllegalStateException` 回滚一切。\n5. outbox `RegistrationCancelled`（启用时）。\n**提交之后**：`releaseRedisSeat` → 受保护的 `release-group-event.lua`。Redis 失败 → 指标 + 日志，已提交的取消依然有效。\n\n**取消 QUEUED 准入：未实现——空操作。** 不存在 CONFIRMED 行，所以 `tryCancelRegistration` 返回 0，什么都不变；准入会完成为 CONFIRMED（或 FAILED），用户届时可以取消（`cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat`）。前端在处理中不提供取消；只在 `confirmed` 时提供。\n**FAILED 之后取消**：204，FAILED 行不变，不释放座位（`cancellingAfterAFailureDoesNotTouchTheFailedRecord`）。\n**取消后状态读取**为 `NOT_REGISTERED`（CANCELLED 不是活跃状态、未被准入、最新行不是 FAILED）；用户可以再次报名——会产生新行，因为 CANCELLED 历史不占唯一名额。\n**管理员取消活动**：已有报名**不受影响**（不取消任何行、不释放座位）；排队中的准入会在履约时以 CANCELLED 失败。",
      },
      solutionMermaid: `sequenceDiagram
  participant U as Client
  participant S as EventRegistrationService.cancel
  participant PG as PostgreSQL
  participant R as Redis
  U->>S: DELETE /registrations
  S->>PG: BEGIN; UPDATE status=CANCELLED WHERE status=CONFIRMED
  alt 1 row
    S->>PG: tryReleaseSeat (must be 1); outbox; COMMIT
    S->>R: release-group-event.lua (SREM, INCR)
  else 0 rows (QUEUED, FAILED, nothing)
    S->>PG: COMMIT (no change)
  end
  S-->>U: 204 (proves nothing)
  U->>S: GET registrations/me -> NOT_REGISTERED or CONFIRMED`,
      sourceRefs: [
        { ref: "m04.reg-cancel", note: { en: "Transaction first, Redis release only when `result` is true, after the commit.", zh: "先事务，只有 `result` 为 true 时才在提交后释放 Redis。" }, highlight: [197, 204, 205, 208, 218, 219] },
        { ref: "m06.controller-registration", note: { en: "`cancel` ignores the boolean and always returns 204.", zh: "`cancel` 忽略布尔值，总是返回 204。" } },
        { ref: "m05.release-lua", note: { en: "The guarded release used after commit.", zh: "提交后使用的受保护释放。" } },
        { ref: "m04.admin-cancel", note: { en: "Admin cancel's Javadoc: existing registrations are not touched; queued admissions are refused at fulfillment.", zh: "管理员取消的 Javadoc：已有报名不受影响；排队中的准入在履约时被拒。" } },
      ],
      testWalkthroughIds: ["wt.m07.queued-cancel-noop", "wt.m07.cancel-after-commit", "wt.m04.concurrent-cancels", "GroupEventRegistrationFailureControllerTests#cancellingAfterAFailureDoesNotTouchTheFailedRecord", "registrationMachine.test.ts#a 204 alone proves nothing: a status read decides", "EventRegistrationServiceTests#cancelledUserCanJoinAgain"],
      tradeoffs: [
        { option: { en: "QUEUED cancel as a no-op (project)", zh: "QUEUED 取消为空操作（本项目）" }, pros: { en: "No race between a cancel and the consumer; never leaks a seat.", zh: "取消与消费者之间没有竞态；绝不泄漏座位。" }, cons: { en: "The user must wait until CONFIRMED to cancel.", zh: "用户必须等到 CONFIRMED 才能取消。" } },
        { option: { en: "Support cancelling a QUEUED admission (future)", zh: "支持取消 QUEUED 准入（未来）" }, pros: { en: "Better UX.", zh: "更好的体验。" }, cons: { en: "Needs a guarded Redis release plus coordination with an in-flight fulfill (NOT_ADMITTED guard helps, residual race remains).", zh: "需要受保护的 Redis 释放，并与在途的 fulfill 协调（NOT_ADMITTED 守卫有帮助，但仍有残留竞态）。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis down after the cancel commit", zh: "取消提交后 Redis 宕机" }, whatHappens: { en: "PostgreSQL CANCELLED, Redis still counts the seat and keeps the subject; status for that user reads QUEUED (admitted set) indefinitely.", zh: "PostgreSQL 为 CANCELLED，Redis 仍计着座位并保留 subject；该用户状态无限期显示 QUEUED（已准入集合）。" }, recovery: { en: "Metric `groupevent.redis.release.failed`; manual guarded release. A new join meanwhile answers QUEUED and is silently lost (documented).", zh: "指标 `groupevent.redis.release.failed`；手动受保护释放。期间新的报名回答 QUEUED 却被悄悄丢失（已记录）。" } },
        { stage: { en: "Seat drift makes tryReleaseSeat return 0", zh: "座位漂移使 tryReleaseSeat 返回 0" }, whatHappens: { en: "IllegalStateException; the whole cancel rolls back.", zh: "IllegalStateException；整个取消回滚。" }, recovery: { en: "Stays CONFIRMED; investigate the drift.", zh: "保持 CONFIRMED；排查漂移。" } },
      ],
      recall: [
        { prompt: { en: "What does DELETE registrations return for a QUEUED admission, and what happens to it?", zh: "对 QUEUED 准入执行 DELETE registrations 返回什么？它会怎样？" }, answer: { en: "204; nothing changes; the admission continues to CONFIRMED (or FAILED). The client's status read reveals the real state.", zh: "204；什么都不变；准入继续直到 CONFIRMED（或 FAILED）。客户端的状态读取会显示真实状态。" } },
        { prompt: { en: "Why is the Redis release after the PostgreSQL commit?", zh: "为什么 Redis 释放在 PostgreSQL 提交之后？" }, answer: { en: "So Redis never hands out a seat PostgreSQL still holds; if the transaction rolls back, Redis is untouched. The cost is a possible leak if the release fails after commit.", zh: "这样 Redis 永远不会发出 PostgreSQL 仍占用的座位；若事务回滚，Redis 不受影响。代价是提交后释放失败时可能泄漏。" } },
      ],
      quizIds: ["q.m07.cancel-204", "q.m07.cancel-queued", "q.m07.cancel-redis-fail", "q.m07.cancel-interview"],
      interviewIds: ["q.m07.cancel-interview"],
      spoken: {
        s30: "Cancel is a Postgres transaction first: flip CONFIRMED to CANCELLED with a conditional update and release one seat, or roll back. Only after the commit do we run the guarded Redis release. The endpoint always returns 204, which proves nothing, so the client reads the status. Cancelling a queued admission is a no-op.",
        s60: "DELETE always returns 204 and the client decides from a status read. For a confirmed registration, one transaction runs the conditional UPDATE on CONFIRMED, then tryReleaseSeat must return exactly one or we throw and roll back; with the outbox on we also lock the row id and write a RegistrationCancelled event. After the commit we run the guarded Redis release; if Redis fails we count it and log, but the cancel stands. A QUEUED admission can't be cancelled yet — the update finds no CONFIRMED row — so it completes normally and never leaks a seat. And when an admin cancels an event, existing registrations are left alone.",
        s120: "Cancellation has to be correct in both stores and honest in the API. Honesty first: DELETE returns 204 no matter what, because cancelling something that doesn't exist also returns 204; the frontend therefore always does a status read afterwards and only shows 'cancelled' when the status no longer says CONFIRMED. Correctness: one transaction does the conditional update — status CANCELLED where status is CONFIRMED — so concurrent cancels release exactly one seat; then tryReleaseSeat must return one, otherwise an IllegalStateException rolls back the cancellation too. If the domain outbox is on, we SELECT the registration id FOR UPDATE beforehand so the event names the right row. Only after the commit do we run the guarded Redis release, so Redis never hands out a seat Postgres still holds. The price is a known leak: if that release fails, the counter is one short and the subject stays in the admitted set — the status even reads QUEUED — until an operator runs the guarded release; there's a metric for it. Two scope decisions: cancelling a QUEUED admission isn't implemented, it's a safe no-op, and an admin cancelling an event doesn't touch existing registrations — queued ones fail at fulfillment.",
      },
      summary: {
        keyPoints: [
          { en: "DELETE → 204 always; a status read decides.", zh: "DELETE → 总是 204；由状态读取决定。" },
          { en: "Postgres: conditional cancel + exactly-one seat release in one transaction; Redis release after commit.", zh: "Postgres：一个事务中条件取消 + 恰好一次座位释放；提交后释放 Redis。" },
          { en: "QUEUED cancel and post-FAILED cancel are no-ops.", zh: "QUEUED 取消与 FAILED 之后的取消都是空操作。" },
          { en: "Known leak if the Redis release fails after commit.", zh: "提交后 Redis 释放失败时存在已知泄漏。" },
        ],
        misconceptions: [
          { en: "\"204 means cancelled.\" — It means the request was processed.", zh: "“204 表示已取消。”——它表示请求已处理。" },
        ],
      },
      glossary: ["g.m07-compensation"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S08"],
    },

    // ------------------------------------------------------------------ m07-failure-at-every-stage
    {
      id: "m07-failure-at-every-stage",
      moduleId: "m07",
      order: 70,
      title: { en: "Failure at every stage: a stage-by-stage table", zh: "每个阶段的失败：逐阶段对照表" },
      depth: "core",
      estMinutes: 70,
      prereqs: ["m07-unknown-outcomes", "m07-retry-classification", "m07-cancellation-release", "m06-pending-recovery"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The interviewer's favourite question: \"What happens if X dies right here?\" — asked for every arrow in the diagram. You need one mental table: for each stage, what fails, what state the user and both stores are left in, and what brings the system back. And you need to name the states precisely, using the project's real enums.",
        zh: "面试官最爱的问题：“如果 X 恰好在这里挂掉会怎样？”——针对图中的每一个箭头都问一遍。你需要一张心中的表：每个阶段什么会失败、用户和两个存储处于什么状态、什么能让系统恢复。还需要用项目真实的枚举准确地命名这些状态。",
      },
      prerequisiteKnowledge: { en: "All previous m07 lessons, the consumer loop and pending recovery.", zh: "m07 之前所有课程、消费者循环与 pending 恢复。" },
      naive: {
        explanation: {
          en: "\"We use Redis and a queue, so it's reliable.\" — no stage-by-stage reasoning, no distinction between accepted, queued, confirmed and failed.",
          zh: "“我们用了 Redis 和队列，所以很可靠。”——没有逐阶段推理，也不区分已接受、排队中、已确认和失败。",
        },
      },
      failure: {
        explanation: {
          en: "Hand-waving fails the first follow-up: \"what if the process dies after the database commit but before the acknowledgement?\" Without the table you either claim exactly-once delivery (false) or admit you don't know.",
          zh: "含糊其辞在第一个追问就会失败：“如果进程在数据库提交之后、确认之前挂掉呢？”没有这张表，你要么声称恰好一次投递（错误），要么承认不知道。",
        },
        playgroundId: "c-stream-recovery",
      },
      solution: {
        en: "**First, name the states precisely** (they are different things):\n- **Accepted** — HTTP `202 Accepted` from join (`MyRegistrationStatusResponse.Status.QUEUED`). A transport-level promise to process.\n- **QUEUED** — status endpoint value: subject in the Redis admitted set, no active PostgreSQL row.\n- **CONFIRMED** — `RegistrationStatus.CONFIRMED` row in PostgreSQL; seats_taken counted. The only \"registered\".\n- **FAILED** — `RegistrationStatus.FAILED` row with a `RegistrationFailureReason` (CANCELLED, NOT_OPEN, CLOSED, FULL, PROCESSING_FAILED; EVENT_NOT_FOUND has no row and answers 404).\n- **Refused synchronously** — HTTP 409 with an `EventJoinReason` code (FULL, NOT_OPEN, CLOSED, CANCELLED); nothing stored anywhere.\n- **Cancelled** — `RegistrationStatus.CANCELLED` row; the status endpoint then reads `NOT_REGISTERED`.\n- (PENDING exists only inside the fulfillment transaction; REVIEW and WAITLISTED have no producers yet.)\n\n**Then the table** (A = activity-service, R = Redis, PG = PostgreSQL):\n\n| # | Stage | Failure | State left | Recovery |\n|---|---|---|---|---|\n| 1 | Before the script | R down / connection refused | Nothing changed | 503 UNKNOWN (conservative); status → NOT_REGISTERED; join again |\n| 1b | Script refuses: counter missing | — | Nothing changed | 503 SEAT_COUNTER_NOT_READY, NOT_EXECUTED; operator restores counter |\n| 2 | After the script, before the response | reply lost / 2 s timeout / A crashes | Seat taken, subject admitted, entry in stream (atomic) | 503 UNKNOWN or connection error; status → QUEUED → CONFIRMED; retry → DUPLICATE |\n| 3 | After XADD, before consume | consumer paused / all instances down | Entry unread (lag), user QUEUED | Next poll on any instance reads it (S05 case A) |\n| 4 | After XREADGROUP, before fulfill | consumer crash | Entry pending (PEL) | XCLAIM after min-idle (S05 case B) |\n| 5 | During the fulfill transaction | PG down / A crash | PG rolls back the uncommitted transaction; entry pending | Retry with backoff; confirm when PG is back (a full PG outage cannot end FAILED because the FAILED row needs PG too) |\n| 5b | Inside fulfill: business refusal | — (not a fault) | Rolled back | FAILED + reason, compensate + ack |\n| 6 | After commit, before XACK | A crash | CONFIRMED row; entry pending | Redelivery → ALREADY_ACTIVE → XACK; seat untouched |\n| 7 | During compensation | A crash after the FAILED row; R down | FAILED row; seat still held; entry pending | Redelivery repeats recordFailure (refresh) and compensates once (XACK token); the script itself is atomic |\n| 8 | Retries exhausted | persistent non-PG error | — | FAILED/PROCESSING_FAILED + DLQ + compensate; if PG also down → stays pending |\n| 9 | Cancel, after PG commit | R down | PG CANCELLED; R one seat short, subject admitted | Metric; manual guarded release (documented leak) |\n| 10 | R data loss (no AOF / flush) | — | Counters, sets, queued entries gone | Joins 503 SEAT_COUNTER_NOT_READY until restored; queued admissions lost → users see NOT_REGISTERED and must rejoin (documented risk; no automatic rebuild) |\n\nThe through-line: **every stage either changes nothing, or leaves a durable item (stream entry, PEL entry, FAILED row) from which an idempotent step can finish the job.** The exceptions are stage 9 and stage 10, which the project documents instead of hiding.",
        zh: "**首先，准确命名状态**（它们是不同的东西）：\n- **Accepted（已接受）**——报名返回 HTTP `202 Accepted`（`MyRegistrationStatusResponse.Status.QUEUED`）。传输层面的“将会处理”承诺。\n- **QUEUED**——状态接口的值：subject 在 Redis 已准入集合中，PostgreSQL 中没有活跃行。\n- **CONFIRMED**——PostgreSQL 中的 `RegistrationStatus.CONFIRMED` 行；seats_taken 已计入。唯一的“已报名”。\n- **FAILED**——带 `RegistrationFailureReason`（CANCELLED、NOT_OPEN、CLOSED、FULL、PROCESSING_FAILED；EVENT_NOT_FOUND 没有行，返回 404）的 `RegistrationStatus.FAILED` 行。\n- **同步拒绝**——带 `EventJoinReason` 代码（FULL、NOT_OPEN、CLOSED、CANCELLED）的 HTTP 409；任何地方都不存储。\n- **Cancelled（已取消）**——`RegistrationStatus.CANCELLED` 行；之后状态接口显示 `NOT_REGISTERED`。\n- （PENDING 只存在于履约事务内部；REVIEW 和 WAITLISTED 目前没有产生者。）\n\n**然后是这张表**（A = activity-service，R = Redis，PG = PostgreSQL）：\n\n| # | 阶段 | 故障 | 留下的状态 | 恢复 |\n|---|---|---|---|---|\n| 1 | 脚本之前 | R 宕机 / 连接被拒 | 无变化 | 503 UNKNOWN（保守）；状态 → NOT_REGISTERED；再次报名 |\n| 1b | 脚本拒绝：计数器缺失 | — | 无变化 | 503 SEAT_COUNTER_NOT_READY，NOT_EXECUTED；运维恢复计数器 |\n| 2 | 脚本之后、响应之前 | 回复丢失 / 2 秒超时 / A 崩溃 | 座位已占、subject 已准入、消息在 Stream 中（原子） | 503 UNKNOWN 或连接错误；状态 → QUEUED → CONFIRMED；重试 → DUPLICATE |\n| 3 | XADD 之后、消费之前 | 消费者暂停 / 所有实例宕机 | 消息未读（积压），用户 QUEUED | 任何实例的下一次轮询读取它（S05 情况 A） |\n| 4 | XREADGROUP 之后、fulfill 之前 | 消费者崩溃 | 消息 pending（PEL） | min-idle 后 XCLAIM（S05 情况 B） |\n| 5 | fulfill 事务中 | PG 宕机 / A 崩溃 | PG 回滚未提交事务；消息 pending | 按退避重试；PG 恢复后确认（PG 完全宕机不会以 FAILED 结束，因为写 FAILED 行也需要 PG） |\n| 5b | fulfill 内：业务拒绝 | —（不是故障） | 已回滚 | FAILED + 原因，补偿 + 确认 |\n| 6 | 提交之后、XACK 之前 | A 崩溃 | CONFIRMED 行；消息 pending | 重新投递 → ALREADY_ACTIVE → XACK；座位不变 |\n| 7 | 补偿过程中 | 写完 FAILED 行后 A 崩溃；R 宕机 | FAILED 行；座位仍被占；消息 pending | 重新投递重复 recordFailure（刷新）并只补偿一次（XACK 令牌）；脚本本身是原子的 |\n| 8 | 重试耗尽 | 持续的非 PG 错误 | — | FAILED/PROCESSING_FAILED + DLQ + 补偿；若 PG 也宕机 → 保持 pending |\n| 9 | 取消，PG 提交之后 | R 宕机 | PG 为 CANCELLED；R 少一个座位、subject 仍被准入 | 指标；手动受保护释放（已记录的泄漏） |\n| 10 | R 数据丢失（无 AOF / 被清空） | — | 计数器、集合、排队消息消失 | 恢复前报名返回 503 SEAT_COUNTER_NOT_READY；排队中的准入丢失 → 用户看到 NOT_REGISTERED，必须重新报名（已记录的风险；不自动重建） |\n\n贯穿始终的原则：**每个阶段要么什么都不改变，要么留下一个持久项（Stream 消息、PEL 条目、FAILED 行），由某个幂等步骤据此完成工作。** 例外是第 9 和第 10 阶段，项目选择把它们记录下来，而不是掩盖。",
      },
      solutionMermaid: `flowchart LR
  S1[1 before script] --> S2[2 script done, reply lost]
  S2 --> S3[3 entry unread]
  S3 --> S4[4 delivered, not processed]
  S4 --> S5[5 inside fulfill tx]
  S5 --> S6[6 committed, not acked]
  S5 --> S7[7 failed, compensating]
  S6 --> DONE[acked]
  S7 --> DONE
  S1 -.->|nothing changed| N1[503 UNKNOWN]
  S2 -.->|admission + entry atomic| N2[status QUEUED]
  S3 -.-> N3[next poll]
  S4 -.-> N4[XCLAIM]
  S5 -.-> N5[rollback + retry]
  S6 -.-> N6[ALREADY_ACTIVE]
  S7 -.-> N7[XACK token]`,
      sourceRefs: [
        { ref: "m04.registration-status", note: { en: "The six persisted statuses and the active subset.", zh: "六个持久化状态及活跃子集。" } },
        { ref: "m06.status-dto", note: { en: "The API vocabulary: CONFIRMED, PENDING, QUEUED, REVIEW, WAITLISTED, NOT_REGISTERED, FAILED (+reason). QUEUED and NOT_REGISTERED exist only in the API, not as rows.", zh: "API 词汇：CONFIRMED、PENDING、QUEUED、REVIEW、WAITLISTED、NOT_REGISTERED、FAILED（+原因）。QUEUED 和 NOT_REGISTERED 只存在于 API 中，不是数据库行。" } },
        { ref: "m07.failure-reason", note: { en: "The six failure reasons.", zh: "六个失败原因。" } },
        { ref: "m07.join-reason", note: { en: "The four synchronous refusal codes.", zh: "四个同步拒绝代码。" } },
        { ref: "m06.consumer-doc", note: { en: "The consumer's promise that underlies stages 3–8: every entry ends committed+acked, failed+compensated, dead-lettered, or pending; never acknowledged before its durable effect.", zh: "第 3–8 阶段背后的消费者承诺：每条消息要么提交并确认、要么失败并补偿、要么进入死信、要么保持 pending；绝不在持久效果之前确认。" } },
      ],
      extraCode: [
        {
          lang: "text",
          caption: { en: "Revision card: one line per stage (memorise)", zh: "复习卡：每阶段一行（背下来）" },
          code: `1  before script ............ nothing changed        -> 503 UNKNOWN, rejoin
2  script ran, reply lost ... admitted + entry       -> status QUEUED, retry = DUPLICATE
3  entry unread ............. lag                    -> next poll
4  read, not processed ...... pending                -> XCLAIM after min-idle
5  inside fulfill tx ........ rolled back, pending   -> retry with backoff
6  committed, not acked ..... CONFIRMED, pending     -> ALREADY_ACTIVE + XACK
7  compensating ............. FAILED row, pending    -> redo record, XACK token
8  retries exhausted ........ PROCESSING_FAILED+DLQ  -> user rejoins
9  cancel, Redis release fails  seat short (leak)    -> metric + manual guarded release
10 Redis data lost .......... counters/queue gone    -> 503 NOT_READY, operator, users rejoin`,
        },
      ],
      testWalkthroughIds: ["wt.m07.cancelled-no-leak", "wt.m07.real-pause", "wt.m06.commit-before-ack", "wt.m06.dead-consumer", "wt.m06.exhausted-db-down", "PerfLabConsumerFaultTests#pausedBeforeReadAccumulatesLagAndRecoversWithoutLoss", "PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce", "GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce"],
      tradeoffs: [
        { option: { en: "Durable item at every stage + idempotent finishers (project)", zh: "每阶段留下持久项 + 幂等的收尾步骤（本项目）" }, pros: { en: "Crash-safe without distributed transactions; each stage independently testable.", zh: "无需分布式事务即可抗崩溃；每个阶段可独立测试。" }, cons: { en: "Two residual gaps (failed release after cancel, Redis data loss) rely on operators; eventual consistency visible to users.", zh: "两个残留缺口（取消后释放失败、Redis 数据丢失）依赖运维；用户能感知最终一致性。" } },
        { option: { en: "Distributed transaction / 2PC across Redis and PostgreSQL", zh: "跨 Redis 与 PostgreSQL 的分布式事务 / 两阶段提交" }, pros: { en: "Conceptually atomic.", zh: "概念上是原子的。" }, cons: { en: "Redis does not participate in XA; blocking coordinator; not practical here.", zh: "Redis 不参与 XA；协调者会阻塞；这里不现实。" } },
      ],
      failureScenarios: [
        { stage: { en: "Stage 2: app crashes after the script, before responding", zh: "阶段 2：脚本之后、响应之前应用崩溃" }, whatHappens: { en: "Client sees a connection error; seat, membership and entry exist together.", zh: "客户端看到连接错误；座位、成员资格和消息同时存在。" }, recovery: { en: "Any instance consumes the entry; status QUEUED → CONFIRMED.", zh: "任何实例消费该消息；状态 QUEUED → CONFIRMED。" } },
        { stage: { en: "Stage 3: all consumers paused while 30 users join", zh: "阶段 3：30 名用户报名时所有消费者暂停" }, whatHappens: { en: "202 for all; lag 30, pending 0; status QUEUED.", zh: "全部 202；积压 30、pending 0；状态 QUEUED。" }, recovery: { en: "Resume → all 30 confirmed (lab S05 case A, recovery ≈ 4.1 s).", zh: "恢复 → 30 条全部确认（实验 S05 情况 A，恢复约 4.1 秒）。" } },
        { stage: { en: "Stage 6: crash between commit and XACK", zh: "阶段 6：提交与 XACK 之间崩溃" }, whatHappens: { en: "CONFIRMED + pending entry.", zh: "CONFIRMED + pending 消息。" }, recovery: { en: "ALREADY_ACTIVE + XACK; no double seat.", zh: "ALREADY_ACTIVE + XACK；不会重复占座。" } },
        { stage: { en: "Stage 10: Redis restarted without persistence", zh: "阶段 10：Redis 在无持久化的情况下重启" }, whatHappens: { en: "Counters, sets and queued entries lost.", zh: "计数器、集合与排队消息丢失。" }, recovery: { en: "Documented in docs/deployment.md §5: run with AOF; no automatic rebuild procedure exists yet.", zh: "记录在 docs/deployment.md §5：开启 AOF 运行；目前还没有自动重建流程。" } },
      ],
      recall: [
        { prompt: { en: "What happens if the consumer dies after the PostgreSQL commit but before XACK?", zh: "如果消费者在 PostgreSQL 提交之后、XACK 之前挂掉会怎样？" }, answer: { en: "The entry stays pending; another consumer reclaims it after min-idle; fulfill returns ALREADY_ACTIVE; it is acknowledged; the seat is untouched.", zh: "消息保持 pending；另一个消费者在 min-idle 后认领；fulfill 返回 ALREADY_ACTIVE；消息被确认；座位不变。" } },
        { prompt: { en: "Distinguish accepted, QUEUED, CONFIRMED and FAILED.", zh: "区分 accepted、QUEUED、CONFIRMED 与 FAILED。" }, answer: { en: "Accepted = 202 response; QUEUED = admitted in Redis, no PostgreSQL row (status value); CONFIRMED = PostgreSQL row, registered; FAILED = PostgreSQL row with a reason, attempt over.", zh: "Accepted = 202 响应；QUEUED = 在 Redis 中被准入、PostgreSQL 无行（状态值）；CONFIRMED = PostgreSQL 行，已报名；FAILED = 带原因的 PostgreSQL 行，本次尝试结束。" } },
        { prompt: { en: "Which two stages rely on an operator?", zh: "哪两个阶段依赖运维人员？" }, answer: { en: "A failed Redis release after a committed cancel, and Redis data loss (counter restore; queued admissions lost).", zh: "已提交取消后的 Redis 释放失败，以及 Redis 数据丢失（恢复计数器；排队准入丢失）。" } },
      ],
      quizIds: ["q.m07.stage-after-commit", "q.m07.stage-states", "q.m07.stage-redis-loss", "q.m07.stage-pg-outage", "q.m07.stage-interview"],
      interviewIds: ["q.m07.stage-interview"],
      spoken: {
        s30: "At every stage either nothing has changed, or there's a durable item — the stream entry, a pending entry, or a FAILED row — that an idempotent step can finish from. A crash before the script changes nothing; after it, admission and entry exist together; after the commit but before the ack, the redelivery is ALREADY_ACTIVE. The two gaps we document are a failed Redis release after cancel and Redis data loss.",
        s60: "I'd walk the pipeline. Before the script: nothing changed, the client gets 503 UNKNOWN and can rejoin. After the script but before the response: the seat, the set membership and the stream entry were written atomically, so status says QUEUED and a retry is a DUPLICATE. After XADD but before consumption: just lag, the next poll reads it. After reading but before fulfill: the entry is pending and gets XCLAIMed. During the transaction: Postgres rolls back and we retry with backoff. After commit but before XACK: redelivery is ALREADY_ACTIVE. During compensation: the FAILED row is idempotent and XACK makes the release happen once. The honest gaps are a Redis failure after a committed cancel, and Redis losing its data.",
        s120: "First I'd separate the states: 202 accepted is just a promise; QUEUED means admitted in Redis with no Postgres row; CONFIRMED is the Postgres row and the only 'registered'; FAILED is a row with a reason like FULL or PROCESSING_FAILED; a synchronous 409 stores nothing; a cancelled row reads as NOT_REGISTERED. Then stage by stage. One, Redis is down before the script: nothing changed, 503 with outcome UNKNOWN, the user can rejoin. Two, the script ran but the reply was lost: admission and stream entry are atomic, so status shows QUEUED and a retry hits DUPLICATE — we proved this with a docker pause test. Three, entries not yet consumed: lag; the lab paused consumers with thirty users and all thirty confirmed on resume. Four, read but not processed: pending, reclaimed with XCLAIM after min-idle; the lab's stop-after-read case reclaimed thirty exactly once. Five, inside the fulfill transaction: Postgres rolls back, we retry with backoff — and a full Postgres outage can't end in FAILED because writing FAILED needs Postgres too, so entries wait and then confirm. Six, after commit before XACK: ALREADY_ACTIVE on redelivery. Seven, during compensation: FAILED row first, then an atomic XACK-and-release, so a crash means a redo without double release. Eight, exhausted retries: PROCESSING_FAILED, dead letter, seat returned. And the two documented gaps: a Redis release that fails after a committed cancel leaves a seat short until an operator fixes it, and Redis data loss drops counters and queued admissions — which is why we run AOF and why deployment docs call out the missing restore procedure.",
      },
      summary: {
        keyPoints: [
          { en: "States: accepted (202) ≠ QUEUED (Redis) ≠ CONFIRMED (PG row) ≠ FAILED (PG row + reason) ≠ refused (409, nothing stored) ≠ cancelled (row, reads NOT_REGISTERED).", zh: "状态：accepted（202）≠ QUEUED（Redis）≠ CONFIRMED（PG 行）≠ FAILED（PG 行 + 原因）≠ 被拒（409，不存储）≠ cancelled（行，读作 NOT_REGISTERED）。" },
          { en: "Each stage: nothing changed, or a durable item + idempotent finisher.", zh: "每个阶段：要么无变化，要么有持久项 + 幂等的收尾步骤。" },
          { en: "Commit-before-ack crash → ALREADY_ACTIVE; compensation crash → XACK token.", zh: "提交后确认前崩溃 → ALREADY_ACTIVE；补偿中崩溃 → XACK 令牌。" },
          { en: "Two documented operator-dependent gaps: release failure after cancel, Redis data loss.", zh: "两个已记录、依赖运维的缺口：取消后的释放失败、Redis 数据丢失。" },
        ],
        misconceptions: [
          { en: "\"A queue makes it exactly-once.\" — It is at-least-once; idempotency makes effects exactly-once.", zh: "“有了队列就是恰好一次。”——它是至少一次；幂等让效果恰好一次。" },
          { en: "\"A long DB outage fails everyone.\" — Entries wait; FAILED needs the DB too.", zh: "“长时间数据库故障会让所有人失败。”——消息会等待；写 FAILED 也需要数据库。" },
        ],
      },
      glossary: ["g.m07-unknown-outcome", "g.m07-durable-failure", "g.m06-at-least-once"],
      playgrounds: ["c-stream-recovery"],
      experiments: ["S05", "S06", "E17"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m07.two-hundred-two-consumers",
      testId: "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
      kind: "concurrency",
      guarantee: { en: "With 200 concurrent joins for 10 seats while two consumers drain the stream at the same time, exactly 10 are queued and confirmed, 190 are FULL, and both stores agree at the end with nothing pending.", zh: "10 个座位、200 次并发报名、同时两个消费者消费 Stream 时，恰好 10 个排队并确认、190 个 FULL，结束时两个存储一致、没有 pending。" },
      withoutImplementation: { en: "A non-atomic admission would queue more than 10; a non-idempotent fulfill with two consumers could double-insert or double-count; a misordered ack could leave entries pending.", zh: "非原子的准入会让超过 10 个排队；两个消费者加非幂等的 fulfill 可能重复插入或重复计数；确认顺序错误会让消息留在 pending。" },
      whyNecessary: { en: "It is the end-to-end invariant test: admission, stream, two concurrent consumers and PostgreSQL in one scenario.", zh: "这是端到端的不变量测试：准入、Stream、两个并发消费者与 PostgreSQL 在同一场景中。" },
      realDeps: { en: "Real Redis and PostgreSQL (Testcontainers), real services, two real consumer instances (the second built with `new GroupEventRegistrationConsumer(...)` and its own random name).", zh: "真实 Redis 与 PostgreSQL（Testcontainers）、真实服务、两个真实消费者实例（第二个用 `new GroupEventRegistrationConsumer(...)` 构建，有自己的随机名）。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder. The scheduled poller is off; the test drives `pollOnce`.", zh: "TrailCatalogClient、JwtDecoder。定时轮询器关闭；测试驱动 `pollOnce`。" },
      dataSetup: { en: "Clean tables, cleared stream + group; event with capacity 10.", zh: "清空表、清空 Stream + 组；容量为 10 的活动。" },
      concurrencyControl: { en: "A 2-thread executor runs both consumers in loops `while (joining || pending() > 0) pollOnce()` controlled by an `AtomicBoolean joining`. The 200 joins go through `concurrently(...)`: a pool sized to the task count, each task blocked on a `CountDownLatch(1)` gate, released together by `gate.countDown()`, results via `future.get(60, SECONDS)`, `finally` → countDown + `shutdownNow()`. Then `joining.set(false)`, `consumers.shutdown()` and `awaitTermination(60 s)` asserted true; a final `pollOnce` drains leftovers.", zh: "一个 2 线程执行器让两个消费者循环执行 `while (joining || pending() > 0) pollOnce()`，由 `AtomicBoolean joining` 控制。200 次报名通过 `concurrently(...)` 发出：线程池大小等于任务数，每个任务阻塞在 `CountDownLatch(1)` 起跑门上，由 `gate.countDown()` 同时放行，用 `future.get(60, SECONDS)` 取结果，`finally` → countDown + `shutdownNow()`。然后 `joining.set(false)`、`consumers.shutdown()`，并断言 `awaitTermination(60 s)` 为 true；最后一次 `pollOnce` 清理剩余消息。" },
      operation: { en: "200 distinct users join concurrently while two consumers poll.", zh: "200 个不同用户并发报名，同时两个消费者轮询。" },
      assertions: { en: "10 QUEUED, 190 FULL; 10 CONFIRMED rows; seats_taken 10; 0 non-CONFIRMED rows; Redis remaining 0; admitted set size 10; 0 pending.", zh: "10 个 QUEUED、190 个 FULL；10 行 CONFIRMED；seats_taken 10；0 行非 CONFIRMED；Redis 剩余 0；已准入集合大小 10；pending 0。" },
      whyAssertionsProve: { en: "They check every invariant on both stores at once: capacity (10/10/10), no stray PENDING or FAILED rows, Redis counter + set consistent, and every entry acknowledged.", zh: "它们同时在两个存储上检查每个不变量：容量（10/10/10）、没有多余的 PENDING 或 FAILED 行、Redis 计数器与集合一致、每条消息都已确认。" },
      wouldFailIf: { en: "Admission were split into separate commands, ack moved before commit, or fulfill lost its idempotency under two consumers.", zh: "准入被拆成多条命令、确认被移到提交之前，或 fulfill 在两个消费者下失去幂等性。" },
      doesNotProve: { en: "Behaviour under faults (no crash injected), multiple JVMs, or production scale; thread timing on one machine is evidence, not proof.", zh: "故障下的行为（未注入崩溃）、多个 JVM、或生产规模；单机线程时序是证据，不是证明。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConcurrencyTests",
      interviewAngle: { en: "Explain how you coordinated producers and consumers in a test (latch, AtomicBoolean, pending-based loop termination) and why you assert both stores.", zh: "解释你如何在测试中协调生产者与消费者（latch、AtomicBoolean、基于 pending 的循环终止），以及为什么断言两个存储。" },
      steps: [
        { label: { en: "Start consumers", zh: "启动消费者" }, detail: { en: "Two consumer loops poll continuously.", zh: "两个消费者循环持续轮询。" } },
        { label: { en: "Burst", zh: "突发" }, detail: { en: "200 joins released by the latch; Lua admits 10.", zh: "latch 放行 200 次报名；Lua 准入 10 个。" }, expectedState: { en: "10 entries, counter 0", zh: "10 条消息，计数器 0" } },
        { label: { en: "Drain", zh: "消化" }, detail: { en: "Consumers fulfill and ack; loops end when joining is false and pending is 0.", zh: "消费者履约并确认；joining 为 false 且 pending 为 0 时循环结束。" } },
        { label: { en: "Assert both stores", zh: "断言两个存储" }, detail: { en: "PG 10 CONFIRMED/seats 10; Redis counter 0/set 10; PEL empty.", zh: "PG 10 条 CONFIRMED/座位 10；Redis 计数器 0/集合 10；PEL 为空。" } },
      ],
      predict: { question: { en: "How many rows with a status other than CONFIRMED do you expect?", zh: "你预计有多少行状态不是 CONFIRMED？" }, answer: { en: "Zero: the 190 refusals were synchronous FULL in Redis — they never reached PostgreSQL.", zh: "零：190 次拒绝是 Redis 中同步的 FULL——它们从未到达 PostgreSQL。" } },
      productionRefs: ["core.admit-lua", "core.fulfill", "m06.consumer-resolve"],
      prereqLessons: ["m07-fulfillment-transaction"],
    },
    {
      id: "wt.m07.same-user-twenty",
      testId: "GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration",
      kind: "concurrency",
      guarantee: { en: "Twenty concurrent joins by one user, while a consumer polls, produce exactly one active registration and take exactly one seat in each store.", zh: "同一用户 20 次并发报名、同时消费者在轮询，结果恰好一条活跃报名，每个存储恰好占用一个座位。" },
      withoutImplementation: { en: "Without SISMEMBER-first in the script, several joins would DECR; without the unique index, a duplicate entry could insert a second row.", zh: "脚本中没有先 SISMEMBER 时，多次报名会 DECR；没有唯一索引时，重复消息可能插入第二行。" },
      whyNecessary: { en: "Double clicks and retries are the most common duplicates; this exercises them with a live consumer.", zh: "双击与重试是最常见的重复；本测试在消费者运行时触发它们。" },
      realDeps: { en: "Real Redis, PostgreSQL, service, consumer.", zh: "真实 Redis、PostgreSQL、服务、消费者。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "Event with 10 seats.", zh: "10 座的活动。" },
      concurrencyControl: { en: "A single-thread executor polls `while (joining)`; 20 joins run through the latch-gated `concurrently` helper; afterwards `joining=false`, shutdown and await, plus a final `pollOnce`.", zh: "单线程执行器 `while (joining)` 轮询；20 次报名通过带 latch 起跑门的 `concurrently` 辅助方法执行；之后 `joining=false`、关闭并等待，再做一次最终 `pollOnce`。" },
      operation: { en: "20 × join(\"user-a\").", zh: "20 次 join(\"user-a\")。" },
      assertions: { en: "1 active row (CONFIRMED/PENDING/WAITLISTED/REVIEW); seats_taken 1; Redis remaining 9; admitted size 1; 0 pending.", zh: "1 行活跃（CONFIRMED/PENDING/WAITLISTED/REVIEW）；seats_taken 1；Redis 剩余 9；已准入数量 1；pending 0。" },
      whyAssertionsProve: { en: "Counting all active statuses (not only CONFIRMED) is exactly the unique-index predicate; counter 9 proves one DECR.", zh: "统计所有活跃状态（不只是 CONFIRMED）正好对应唯一索引的谓词；计数器 9 证明只有一次 DECR。" },
      wouldFailIf: { en: "The duplicate check moved after DECR or the partial unique index were dropped.", zh: "重复检查被移到 DECR 之后，或部分唯一索引被删除。" },
      doesNotProve: { en: "Cross-instance behaviour beyond one JVM.", zh: "超出单个 JVM 的跨实例行为。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration",
      interviewAngle: { en: "Show two layers of duplicate protection (Redis set, PostgreSQL unique index) and test both together.", zh: "展示两层去重保护（Redis 集合、PostgreSQL 唯一索引），并一起测试。" },
      steps: [
        { label: { en: "Burst of one user", zh: "同一用户的突发" }, detail: { en: "1 ADMITTED, 19 DUPLICATE → all QUEUED answers.", zh: "1 次 ADMITTED，19 次 DUPLICATE → 全部回答 QUEUED。" } },
        { label: { en: "Consume", zh: "消费" }, detail: { en: "One entry → one CONFIRMED.", zh: "一条消息 → 一条 CONFIRMED。" }, expectedState: { en: "1 row, counter 9", zh: "1 行，计数器 9" } },
      ],
      productionRefs: ["core.admit-lua", "m04.v2-registrations"],
      prereqLessons: ["m07-invariants-idempotency"],
    },
    {
      id: "wt.m07.duplicate-two-consumers",
      testId: "GroupEventRegistrationConcurrencyTests#duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing",
      kind: "concurrency",
      guarantee: { en: "Ten stream entries for the same admitted user, processed by two consumers at the same moment, produce one CONFIRMED row, one row in total, and release nothing.", zh: "同一已准入用户的十条 Stream 消息由两个消费者同时处理，结果一行 CONFIRMED、总共一行，且不释放任何东西。" },
      withoutImplementation: { en: "Treating a unique-index loss as a failure would compensate and release the confirmed user's seat; a naive fulfill would insert multiple rows.", zh: "把唯一索引失败当作失败会触发补偿并释放已确认用户的座位；朴素的 fulfill 会插入多行。" },
      whyNecessary: { en: "This is the worst case of at-least-once delivery: duplicates processed truly in parallel.", zh: "这是至少一次投递的最坏情况：重复消息真正并行处理。" },
      realDeps: { en: "Real Redis, PostgreSQL, two consumers.", zh: "真实 Redis、PostgreSQL、两个消费者。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "user-a joins (1 entry, admitted); 9 extra entries for user-a appended with XADD.", zh: "user-a 报名（1 条消息，已准入）；用 XADD 追加 9 条 user-a 的额外消息。" },
      concurrencyControl: { en: "`concurrently(List.of(consumer::pollOnce, other::pollOnce))` releases both polls through a latch so they read and fulfill overlapping entries; then `await(\"every duplicate entry is acknowledged\", …)` polls until pending is 0.", zh: "`concurrently(List.of(consumer::pollOnce, other::pollOnce))` 通过 latch 同时放行两次轮询，让它们读取并履约重叠的消息；然后 `await(\"every duplicate entry is acknowledged\", …)` 反复轮询直到 pending 为 0。" },
      operation: { en: "Two concurrent pollOnce calls.", zh: "两次并发的 pollOnce 调用。" },
      assertions: { en: "1 CONFIRMED; 1 row total; seats_taken 1; Redis remaining 9; admitted size 1.", zh: "1 条 CONFIRMED；总共 1 行；seats_taken 1；Redis 剩余 9；已准入数量 1。" },
      whyAssertionsProve: { en: "Redis untouched (9, size 1) proves no compensation ran; one row proves the unique index and ALREADY_ACTIVE handling.", zh: "Redis 未变（9、数量 1）证明没有执行补偿；一行证明了唯一索引与 ALREADY_ACTIVE 的处理。" },
      wouldFailIf: { en: "DataIntegrityViolationException were treated as a business failure, or the active check removed.", zh: "DataIntegrityViolationException 被当作业务失败，或删除了活跃检查。" },
      doesNotProve: { en: "Duplicates for different users (that is just normal capacity contention).", zh: "不同用户的重复（那只是正常的容量争用）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConcurrencyTests#duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing",
      interviewAngle: { en: "\"Your consumer is at-least-once — prove duplicates are harmless.\" This is the proof.", zh: "“你的消费者是至少一次的——证明重复无害。”这就是证明。" },
      steps: [
        { label: { en: "Ten copies", zh: "十个副本" }, detail: { en: "1 real + 9 injected entries.", zh: "1 条真实 + 9 条注入的消息。" } },
        { label: { en: "Parallel fulfill", zh: "并行履约" }, detail: { en: "One wins the INSERT; losers get ALREADY_ACTIVE (pre-check or unique violation).", zh: "一个赢得 INSERT；失败者得到 ALREADY_ACTIVE（预检查或唯一约束冲突）。" } },
        { label: { en: "All acked", zh: "全部确认" }, detail: { en: "No compensation.", zh: "没有补偿。" }, expectedState: { en: "1 row, Redis 9/1, 0 pending", zh: "1 行，Redis 9/1，pending 0" } },
      ],
      productionRefs: ["core.fulfill"],
      prereqLessons: ["m07-invariants-idempotency"],
    },
    {
      id: "wt.m07.cancelled-no-leak",
      testId: "GroupEventRegistrationConcurrencyTests#everyAdmittedUserOfACancelledEventEndsFailedAndNoSeatLeaks",
      kind: "concurrency",
      guarantee: { en: "If an event is cancelled after 10 users were admitted (from a 200-user burst), all 10 end FAILED/CANCELLED and every Redis seat comes back.", zh: "如果在 200 人突发中有 10 人被准入后活动被取消，这 10 人最终都为 FAILED/CANCELLED，每个 Redis 座位都被归还。" },
      withoutImplementation: { en: "Without compensation, 10 seats would leak (counter 0 for a cancelled event); without FAILED rows, users would see NOT_REGISTERED with no reason.", zh: "没有补偿时会泄漏 10 个座位（已取消活动的计数器为 0）；没有 FAILED 行时，用户会看到没有原因的 NOT_REGISTERED。" },
      whyNecessary: { en: "It proves compensation is complete and leak-free at scale, not just for one entry.", zh: "它证明补偿在规模化时也完整无泄漏，而不只针对一条消息。" },
      realDeps: { en: "Real Redis, PostgreSQL, consumer.", zh: "真实 Redis、PostgreSQL、消费者。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "Capacity 10; 200 concurrent joins (latch) → 10 admitted; then `UPDATE group_events SET status = 'CANCELLED'` directly (Redis meta not refreshed).", zh: "容量 10；200 次并发报名（latch）→ 10 人被准入；然后直接 `UPDATE group_events SET status = 'CANCELLED'`（Redis 元数据未刷新）。" },
      concurrencyControl: { en: "Joins via the latch-gated `concurrently`; then `await(\"all admissions are resolved\", …)` repeatedly calls pollOnce until pending is 0 and the admitted set is empty.", zh: "报名通过带 latch 的 `concurrently`；然后 `await(\"all admissions are resolved\", …)` 反复调用 pollOnce，直到 pending 为 0 且已准入集合为空。" },
      operation: { en: "Drain the 10 entries for a cancelled event.", zh: "消化已取消活动的 10 条消息。" },
      assertions: { en: "10 FAILED rows with reason CANCELLED; 0 other rows; seats_taken 0; Redis remaining 10 (\"no leaked seat\"); admitted set 0.", zh: "10 行 FAILED，原因 CANCELLED；0 行其他状态；seats_taken 0；Redis 剩余 10（“无座位泄漏”）；已准入集合 0。" },
      whyAssertionsProve: { en: "Counter back to capacity and empty set mean exactly 10 RELEASED compensations, no more, no less.", zh: "计数器回到容量且集合为空，意味着恰好 10 次 RELEASED 补偿，不多不少。" },
      wouldFailIf: { en: "Compensation were skipped, done twice, or the FAILED write were missing.", zh: "补偿被跳过、执行两次，或缺少 FAILED 写入。" },
      doesNotProve: { en: "What happens to already-CONFIRMED registrations when an admin cancels (they are deliberately untouched).", zh: "管理员取消时已 CONFIRMED 的报名会怎样（它们被刻意保持不变）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConcurrencyTests#everyAdmittedUserOfACancelledEventEndsFailedAndNoSeatLeaks",
      interviewAngle: { en: "Compensation needs a \"no leak\" assertion, not just \"no error\".", zh: "补偿需要“无泄漏”断言，而不只是“无错误”。" },
      steps: [
        { label: { en: "Admit 10", zh: "准入 10 人" }, detail: { en: "Burst; counter 0.", zh: "突发；计数器 0。" } },
        { label: { en: "Cancel behind Redis's back", zh: "在 Redis 不知情时取消" }, detail: { en: "Postgres CANCELLED, meta stale.", zh: "Postgres CANCELLED，元数据过期。" } },
        { label: { en: "Drain", zh: "消化" }, detail: { en: "Each: FAILED/CANCELLED + release-and-ack; meta refreshed after the first.", zh: "每条：FAILED/CANCELLED + release-and-ack；第一条后元数据被刷新。" }, expectedState: { en: "counter 10, set 0, 10 FAILED", zh: "计数器 10，集合 0，10 行 FAILED" } },
      ],
      productionRefs: ["m06.consumer-fail", "m05.release-ack-lua"],
      prereqLessons: ["m07-compensation"],
    },
    {
      id: "wt.m07.unknown-executed",
      testId: "GroupEventAmbiguousAdmissionTests#commandExecutedButClientTimedOutIsQueuedThenConfirmed",
      kind: "fault-injection",
      guarantee: { en: "When the admission script runs but the client times out, the join answers 503, yet the status endpoint reports QUEUED and then CONFIRMED after fulfillment.", zh: "当准入脚本已执行但客户端超时时，报名返回 503，但状态接口报告 QUEUED，履约后报告 CONFIRMED。" },
      withoutImplementation: { en: "If the 503 were treated as failure (by the server releasing, or the client giving up), the user would lose or abandon a seat they actually hold.", zh: "如果 503 被当作失败（服务器释放，或客户端放弃），用户会失去或放弃一个实际已占的座位。" },
      whyNecessary: { en: "It reproduces the exact production window deterministically.", zh: "它确定性地复现了生产中的那个窗口。" },
      realDeps: { en: "MockMvc + real controller, security, services, Redis, PostgreSQL, consumer.", zh: "MockMvc + 真实控制器、安全、服务、Redis、PostgreSQL、消费者。" },
      mockedDeps: { en: "`GroupEventSeatStore` is a `@MockitoSpyBean`: `doAnswer(call -> { call.callRealMethod(); throw new QueryTimeoutException(...); })` — the real script runs, then the call fails.", zh: "`GroupEventSeatStore` 是 `@MockitoSpyBean`：`doAnswer(call -> { call.callRealMethod(); throw new QueryTimeoutException(...); })`——真实脚本执行后调用失败。" },
      dataSetup: { en: "Event with 12 seats; spy configured for user-a's first admit.", zh: "12 座的活动；spy 针对 user-a 的第一次准入。" },
      operation: { en: "POST join → GET status → pollOnce → GET status.", zh: "POST 报名 → GET 状态 → pollOnce → GET 状态。" },
      assertions: { en: "503; status QUEUED; Redis remaining 11; after poll status CONFIRMED with a registration id.", zh: "503；状态 QUEUED；Redis 剩余 11；轮询后状态 CONFIRMED，带报名 id。" },
      whyAssertionsProve: { en: "Remaining 11 proves the script executed despite the 503; QUEUED proves the status endpoint reveals it.", zh: "剩余 11 证明脚本在 503 的情况下仍已执行；QUEUED 证明状态接口揭示了这一点。" },
      wouldFailIf: { en: "The service compensated on timeout, or the status endpoint ignored the Redis admitted set.", zh: "服务在超时时进行补偿，或状态接口忽略 Redis 已准入集合。" },
      doesNotProve: { en: "That a real network timeout behaves the same — see `realRedisPauseShowsTheTimedOutAdmissionStillExecutes`.", zh: "真实网络超时的行为是否相同——见 `realRedisPauseShowsTheTimedOutAdmissionStillExecutes`。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAmbiguousAdmissionTests",
      interviewAngle: { en: "Show how a spy with callRealMethod + throw simulates \"executed but reply lost\".", zh: "展示 spy 如何用 callRealMethod + throw 模拟“已执行但回复丢失”。" },
      steps: [
        { label: { en: "Join", zh: "报名" }, detail: { en: "Script runs (DECR, SADD, XADD), then QueryTimeoutException → 503 UNKNOWN.", zh: "脚本执行（DECR、SADD、XADD），然后 QueryTimeoutException → 503 UNKNOWN。" } },
        { label: { en: "Status", zh: "状态" }, detail: { en: "No row, SISMEMBER 1 → QUEUED.", zh: "无行，SISMEMBER 1 → QUEUED。" } },
        { label: { en: "Poll + status", zh: "轮询 + 状态" }, detail: { en: "fulfill → CONFIRMED.", zh: "fulfill → CONFIRMED。" } },
      ],
      productionRefs: ["core.reg-admit", "m07.handler-503", "m06.status-service"],
      prereqLessons: ["m07-unknown-outcomes"],
    },
    {
      id: "wt.m07.real-pause",
      testId: "GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes",
      kind: "fault-injection",
      guarantee: { en: "With no test double at all: a join against a frozen Redis times out with outcome UNKNOWN, and after Redis resumes the buffered admission executes — the user is QUEUED, then CONFIRMED, and a retry is idempotent.", zh: "完全不用测试替身：对冻结的 Redis 报名会以 outcome UNKNOWN 超时；Redis 恢复后缓冲的准入执行——用户变为 QUEUED，然后 CONFIRMED，重试是幂等的。" },
      withoutImplementation: { en: "Without this test the UNKNOWN design would rest on an argument; this shows the window is real on real infrastructure.", zh: "没有这个测试，UNKNOWN 设计只是一个论证；它证明这个窗口在真实基础设施上是真实存在的。" },
      whyNecessary: { en: "Mocks can only simulate what you already believe; a real pause demonstrates it.", zh: "Mock 只能模拟你已经相信的东西；真实暂停才能证明它。" },
      realDeps: { en: "Real Redis container paused/unpaused through the Docker client (`DockerClientFactory`), real everything else.", zh: "通过 Docker 客户端（`DockerClientFactory`）暂停/恢复的真实 Redis 容器，其余全部真实。" },
      mockedDeps: { en: "None on this path (`Mockito.reset(seatStore)` restores real behaviour of the spy).", zh: "此路径上无 Mock（`Mockito.reset(seatStore)` 恢复 spy 的真实行为）。" },
      dataSetup: { en: "Event with 12 seats.", zh: "12 座的活动。" },
      concurrencyControl: { en: "No threads: `docker pause` freezes Redis; the 2 s command timeout fires; `finally` always unpauses. Then `await(..., 15 s, …)` polls the status until QUEUED (ignoring exceptions while the connection recovers).", zh: "没有多线程：`docker pause` 冻结 Redis；2 秒命令超时触发；`finally` 总会恢复容器。然后 `await(..., 15 s, …)` 轮询状态直到 QUEUED（连接恢复期间忽略异常）。" },
      operation: { en: "join while paused; unpause; read status; pollOnce; read status; join again.", zh: "暂停时报名；恢复；读状态；pollOnce；读状态；再次报名。" },
      assertions: { en: "RedisAdmissionUnavailableException with outcome UNKNOWN; later QUEUED; remaining 11; CONFIRMED after poll; exactly 1 registration; retry returns CONFIRMED and remaining stays 11.", zh: "RedisAdmissionUnavailableException，outcome 为 UNKNOWN；之后 QUEUED；剩余 11；轮询后 CONFIRMED；恰好 1 条报名；重试返回 CONFIRMED，剩余仍为 11。" },
      whyAssertionsProve: { en: "The command was sent before the freeze and executed after it; the client had already given up.", zh: "命令在冻结前已发出、在冻结后执行；客户端早已放弃。" },
      wouldFailIf: { en: "The client or service treated the timeout as a definite failure and compensated.", zh: "客户端或服务把超时当作确定的失败并进行补偿。" },
      doesNotProve: { en: "Every network failure mode (packet loss, partitions); one well-chosen mode.", zh: "所有网络故障模式（丢包、分区）；只是一个精心挑选的模式。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes",
      interviewAngle: { en: "A memorable story: \"we paused the Redis container mid-request and proved the user was admitted although we returned 503\".", zh: "一个令人难忘的故事：“我们在请求中途暂停 Redis 容器，证明了虽然返回 503，用户其实已被准入”。" },
      steps: [
        { label: { en: "Pause", zh: "暂停" }, detail: { en: "docker pause Redis; join → 2 s timeout → UNKNOWN.", zh: "docker pause Redis；报名 → 2 秒超时 → UNKNOWN。" } },
        { label: { en: "Unpause", zh: "恢复" }, detail: { en: "Buffered EVALSHA executes.", zh: "缓冲的 EVALSHA 执行。" }, expectedState: { en: "QUEUED, remaining 11", zh: "QUEUED，剩余 11" } },
        { label: { en: "Fulfill + retry", zh: "履约 + 重试" }, detail: { en: "CONFIRMED; retry → DUPLICATE → 200 CONFIRMED.", zh: "CONFIRMED；重试 → DUPLICATE → 200 CONFIRMED。" } },
      ],
      predict: { question: { en: "After unpausing, is the user registered, queued or nothing?", zh: "恢复后，用户是已报名、排队中，还是什么都不是？" }, answer: { en: "Queued — the admission executed after Redis resumed; fulfillment then confirms it.", zh: "排队中——准入在 Redis 恢复后执行；随后履约确认它。" } },
      productionRefs: ["core.reg-admit", "m07.redis-unavailable-ex"],
      prereqLessons: ["m07-unknown-outcomes"],
    },
    {
      id: "wt.m07.failed-rejoin",
      testId: "GroupEventRegistrationFailureControllerTests#statusReportsFailedWithReasonAfterAPermanentRejectionAndAllowsAnotherAttempt",
      kind: "integration",
      guarantee: { en: "After a permanent rejection at fulfillment the status JSON is exactly `{status: FAILED, registration: null, reason: FULL}`, the seat is returned, other users are unaffected, and the same user can join again and be CONFIRMED (with no reason field).", zh: "履约时被永久拒绝后，状态 JSON 恰好为 `{status: FAILED, registration: null, reason: FULL}`，座位被归还，其他用户不受影响，同一用户可以再次报名并被 CONFIRMED（不带 reason 字段）。" },
      withoutImplementation: { en: "Without the FAILED row the user would see NOT_REGISTERED with no explanation; if FAILED occupied the unique slot, the user could never rejoin.", zh: "没有 FAILED 行，用户会看到毫无解释的 NOT_REGISTERED；如果 FAILED 占据唯一名额，用户将永远无法再报名。" },
      whyNecessary: { en: "It pins the public contract of the FAILED state end to end over HTTP.", zh: "它通过 HTTP 端到端地钉住了 FAILED 状态的公开契约。" },
      realDeps: { en: "MockMvc, real controller and security, services, Redis, PostgreSQL, consumer.", zh: "MockMvc、真实控制器与安全、服务、Redis、PostgreSQL、消费者。" },
      mockedDeps: { en: "JwtDecoder (tokens via `jwt()`), TrailCatalogClient.", zh: "JwtDecoder（通过 `jwt()` 生成 token）、TrailCatalogClient。" },
      dataSetup: { en: "Event with 12 seats; join → 202; force drift: `UPDATE group_events SET seats_taken = capacity`.", zh: "12 座的活动；报名 → 202；制造漂移：`UPDATE group_events SET seats_taken = capacity`。" },
      operation: { en: "status (QUEUED) → pollOnce → status → other user's status → reset seats_taken → join again → status → pollOnce → status.", zh: "状态（QUEUED）→ pollOnce → 状态 → 其他用户状态 → 重置 seats_taken → 再次报名 → 状态 → pollOnce → 状态。" },
      assertions: { en: "Exact JSON `{\"status\":\"FAILED\",\"registration\":null,\"reason\":\"FULL\"}` (strict); remaining 12; user-b NOT_REGISTERED; rejoin 202, QUEUED with no reason, then CONFIRMED with no reason; remaining 11.", zh: "精确 JSON `{\"status\":\"FAILED\",\"registration\":null,\"reason\":\"FULL\"}`（严格比较）；剩余 12；user-b 为 NOT_REGISTERED；再次报名 202，QUEUED 且无 reason，然后 CONFIRMED 且无 reason；剩余 11。" },
      whyAssertionsProve: { en: "Strict JSON comparison guards the contract shape; the rejoin proves FAILED is non-active and the seat was really returned.", zh: "严格 JSON 比较守护契约结构；再次报名证明 FAILED 非活跃，且座位确实已归还。" },
      wouldFailIf: { en: "The reason were exception text, `reason` appeared on other statuses, or FAILED were added to the unique index predicate.", zh: "原因是异常文本、`reason` 出现在其他状态上，或 FAILED 被加入唯一索引谓词。" },
      doesNotProve: { en: "Frontend rendering of the reason (covered by Vitest tests of the state machine).", zh: "前端如何渲染原因（由状态机的 Vitest 测试覆盖）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationFailureControllerTests",
      interviewAngle: { en: "Shows durable failure records with stable codes and a retry path — product thinking, not just backend plumbing.", zh: "展示带稳定代码的持久失败记录与重试路径——产品思维，而不只是后端管道。" },
      steps: [
        { label: { en: "Drift", zh: "漂移" }, detail: { en: "Postgres full, Redis not.", zh: "Postgres 已满，Redis 未满。" } },
        { label: { en: "Fulfill", zh: "履约" }, detail: { en: "FULL → FAILED/FULL + compensation.", zh: "FULL → FAILED/FULL + 补偿。" }, expectedState: { en: "FAILED + reason FULL, remaining 12", zh: "FAILED + 原因 FULL，剩余 12" } },
        { label: { en: "Rejoin", zh: "再次报名" }, detail: { en: "New PENDING allowed (FAILED not indexed) → CONFIRMED.", zh: "允许新的 PENDING（FAILED 不在索引中）→ CONFIRMED。" } },
      ],
      productionRefs: ["m06.status-dto", "m04.record-failure", "m07.failure-reason"],
      prereqLessons: ["m07-retry-classification"],
    },
    {
      id: "wt.m07.queued-cancel-noop",
      testId: "GroupEventRegistrationRecoveryTests#cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat",
      kind: "integration",
      guarantee: { en: "Cancelling while QUEUED returns false and changes nothing; the admission completes as CONFIRMED; a later cancel releases the seat in both stores.", zh: "QUEUED 时取消返回 false、什么都不变；准入完成为 CONFIRMED；之后的取消在两个存储中都释放座位。" },
      withoutImplementation: { en: "A cancel that released the Redis seat for a queued admission would let the consumer then confirm a registration without a Redis seat (counter drift), unless the NOT_ADMITTED guard caught it in time.", zh: "如果对排队中的准入取消时释放了 Redis 座位，消费者随后可能确认一条没有 Redis 座位的报名（计数器漂移），除非 NOT_ADMITTED 守卫及时拦住。" },
      whyNecessary: { en: "It documents and pins a deliberate scope decision with its safety property.", zh: "它记录并钉住了一个刻意的范围决定及其安全属性。" },
      realDeps: { en: "Real Redis, PostgreSQL, service, consumer.", zh: "真实 Redis、PostgreSQL、服务、消费者。" },
      mockedDeps: { en: "Spy on fulfillment (real methods).", zh: "履约服务的 spy（真实方法）。" },
      dataSetup: { en: "user-a joined (QUEUED).", zh: "user-a 已报名（QUEUED）。" },
      operation: { en: "cancel → pollOnce → cancel.", zh: "取消 → pollOnce → 取消。" },
      assertions: { en: "First cancel false, still admitted; after poll 1 CONFIRMED and settled at capacity−1; second cancel true and settled at capacity, 0 admitted.", zh: "第一次取消 false，仍被准入；轮询后 1 条 CONFIRMED，结清于容量−1；第二次取消 true，结清于容量、已准入 0。" },
      whyAssertionsProve: { en: "The no-op leaves both stores consistent; the real cancel works afterwards.", zh: "空操作让两个存储保持一致；之后的真实取消有效。" },
      wouldFailIf: { en: "Cancel released Redis without a CONFIRMED row.", zh: "在没有 CONFIRMED 行时取消释放了 Redis。" },
      doesNotProve: { en: "How the frontend hides cancel while processing (frontend tests).", zh: "前端在处理中如何隐藏取消按钮（前端测试）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat",
      interviewAngle: { en: "Shows you can say \"not supported, and here's why it's safe\" instead of over-building.", zh: "展示你能说“不支持，以及为什么这样是安全的”，而不是过度构建。" },
      steps: [
        { label: { en: "Cancel while queued", zh: "排队中取消" }, detail: { en: "tryCancelRegistration 0 → false; no Redis call.", zh: "tryCancelRegistration 0 → false；不调用 Redis。" } },
        { label: { en: "Fulfill", zh: "履约" }, detail: { en: "CONFIRMED.", zh: "CONFIRMED。" } },
        { label: { en: "Cancel confirmed", zh: "取消已确认" }, detail: { en: "1 row → seat release → commit → guarded Redis release.", zh: "1 行 → 座位释放 → 提交 → 受保护的 Redis 释放。" }, expectedState: { en: "capacity, 0 admitted", zh: "容量，已准入 0" } },
      ],
      productionRefs: ["m04.reg-cancel"],
      prereqLessons: ["m07-cancellation-release"],
    },
    {
      id: "wt.m07.cancel-after-commit",
      testId: "EventRegistrationGateTests#cancellationReleasesRedisOnlyAfterPostgresCommit",
      kind: "unit",
      guarantee: { en: "The Redis release of a cancel happens strictly after the PostgreSQL transaction commits.", zh: "取消时的 Redis 释放严格发生在 PostgreSQL 事务提交之后。" },
      withoutImplementation: { en: "Releasing inside or before the transaction would return a Redis seat even if the transaction later rolled back.", zh: "在事务内或事务前释放，会在事务之后回滚时仍归还 Redis 座位。" },
      whyNecessary: { en: "Ordering between two systems is invisible in integration assertions on final state; a mock-based order check pins it cheaply.", zh: "两个系统之间的顺序在最终状态的集成断言中不可见；基于 Mock 的顺序检查能廉价地钉住它。" },
      realDeps: { en: "The real EventRegistrationService and a real TransactionTemplate built on a mocked transaction manager.", zh: "真实的 EventRegistrationService，以及基于 Mock 事务管理器构建的真实 TransactionTemplate。" },
      mockedDeps: { en: "Repositories, GroupEventSeatStore and PlatformTransactionManager are Mockito mocks; `SimpleMeterRegistry` for metrics.", zh: "仓库、GroupEventSeatStore 与 PlatformTransactionManager 都是 Mockito Mock；指标用 `SimpleMeterRegistry`。" },
      dataSetup: { en: "`getTransaction` returns a mock status; tryCancelRegistration and tryReleaseSeat return 1; release returns true.", zh: "`getTransaction` 返回 Mock 状态；tryCancelRegistration 与 tryReleaseSeat 返回 1；release 返回 true。" },
      operation: { en: "`service.cancel(eventId, subject)`.", zh: "`service.cancel(eventId, subject)`。" },
      assertions: { en: "Returns true; `inOrder(transactionManager, seats)`: `commit(...)` verified before `release(...)`.", zh: "返回 true；`inOrder(transactionManager, seats)`：先验证 `commit(...)`，再验证 `release(...)`。" },
      whyAssertionsProve: { en: "Mockito's InOrder verifies the actual call sequence across the two collaborators.", zh: "Mockito 的 InOrder 验证了两个协作者之间的实际调用顺序。" },
      wouldFailIf: { en: "releaseRedisSeat were called inside the TransactionTemplate callback.", zh: "releaseRedisSeat 在 TransactionTemplate 回调内被调用。" },
      doesNotProve: { en: "Real database behaviour (see `EventRegistrationServiceTests#failingToReleaseSeatRollsBackCancellation`).", zh: "真实数据库行为（见 `EventRegistrationServiceTests#failingToReleaseSeatRollsBackCancellation`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRegistrationGateTests",
      interviewAngle: { en: "Use the right test level: an ordering contract is a unit test with InOrder; invariants are integration tests.", zh: "选对测试层级：顺序契约用 InOrder 的单元测试；不变量用集成测试。" },
      steps: [
        { label: { en: "Transaction", zh: "事务" }, detail: { en: "cancel + seat release inside the template.", zh: "模板内执行取消 + 座位释放。" } },
        { label: { en: "Commit", zh: "提交" }, detail: { en: "transactionManager.commit.", zh: "transactionManager.commit。" } },
        { label: { en: "Release", zh: "释放" }, detail: { en: "seats.release after commit.", zh: "提交后 seats.release。" } },
      ],
      productionRefs: ["m04.reg-cancel", "m07.release-redis-seat"],
      prereqLessons: ["m07-cancellation-release"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m07.inv-unique-index", category: "database", difficulty: "intermediate", format: "single", lessonId: "m07-invariants-idempotency",
      prompt: { en: "Which database object guarantees that one participant never has two active registrations for the same event?", zh: "哪个数据库对象保证同一参与者在同一活动中永远不会有两条活跃报名？" },
      options: [
        { id: "a", text: { en: "The primary key on event_registrations.id", zh: "event_registrations.id 上的主键" }, correct: false, why: { en: "Each row has a random UUID.", zh: "每行都有随机 UUID。" } },
        { id: "b", text: { en: "The partial unique index idx_event_registrations on (event_id, participant_subject) for active statuses", zh: "对活跃状态的 (event_id, participant_subject) 部分唯一索引 idx_event_registrations" }, correct: true, why: { en: "Created in V2.", zh: "在 V2 中创建。" } },
        { id: "c", text: { en: "idx_event_registrations_event_participant_created_at", zh: "idx_event_registrations_event_participant_created_at" }, correct: false, why: { en: "A non-unique lookup index from V3.", zh: "V3 中的非唯一查询索引。" } },
        { id: "d", text: { en: "The foreign key fk_event_registrations_event", zh: "外键 fk_event_registrations_event" }, correct: false, why: { en: "It only guarantees the event exists.", zh: "它只保证活动存在。" } },
      ],
      hints: [{ en: "Look for CREATE UNIQUE INDEX.", zh: "找 CREATE UNIQUE INDEX。" }],
      explanation: { en: "The Redis admitted set also blocks duplicates at admission, but the database index is the final guarantee.", zh: "Redis 已准入集合也在准入时阻止重复，但数据库索引才是最终保证。" },
      refs: ["m04.v2-registrations"],
    },
    {
      id: "q.m07.idem-layers", category: "system-design", difficulty: "l4", format: "multi", lessonId: "m07-invariants-idempotency",
      prompt: { en: "Match correctly: which statements about idempotency keys in this project are true? (Select all.)", zh: "以下关于本项目幂等键的说法，哪些正确？（多选）" },
      options: [
        { id: "a", text: { en: "Compensation is idempotent per stream entry id, via XACK's return value", zh: "补偿按 Stream 消息 id 幂等，通过 XACK 的返回值实现" }, correct: true, why: { en: "release-and-ack-group-event.lua.", zh: "release-and-ack-group-event.lua。" } },
        { id: "b", text: { en: "Join retries are idempotent because the client sends an Idempotency-Key header", zh: "报名重试幂等，是因为客户端发送了 Idempotency-Key 头" }, correct: false, why: { en: "No such header; the subject in the admitted set is the key.", zh: "没有这样的头；已准入集合中的 subject 才是键。" } },
        { id: "c", text: { en: "Fulfill duplicates are absorbed by the active-row check and the partial unique index", zh: "履约的重复由活跃行检查与部分唯一索引吸收" }, correct: true, why: { en: "ALREADY_ACTIVE.", zh: "ALREADY_ACTIVE。" } },
        { id: "d", text: { en: "Repeated failure records refresh the latest FAILED row", zh: "重复的失败记录会刷新最新的 FAILED 行" }, correct: true, why: { en: "`failAgain`.", zh: "`failAgain`。" } },
      ],
      hints: [{ en: "Natural keys, no extra table.", zh: "天然键，无额外表。" }],
      explanation: { en: "Every step uses a natural identity as its idempotency key.", zh: "每一步都用天然身份作为幂等键。" },
      refs: ["m05.release-ack-lua", "m04.record-failure", "core.fulfill"],
    },
    {
      id: "q.m07.inv-race", category: "java-concurrency", difficulty: "l4", format: "race", lessonId: "m07-invariants-idempotency",
      prompt: { en: "user-a fires 20 concurrent joins while a consumer polls continuously. Final state?", zh: "user-a 发出 20 次并发报名，同时消费者持续轮询。最终状态是什么？" },
      options: [
        { id: "a", text: { en: "1 active row, seats_taken 1, Redis remaining capacity−1, admitted size 1, 0 pending", zh: "1 行活跃，seats_taken 1，Redis 剩余为容量−1，已准入数量 1，pending 0" }, correct: true, why: { en: "One ADMITTED, 19 DUPLICATE; one entry; one CONFIRMED.", zh: "一次 ADMITTED，19 次 DUPLICATE；一条消息；一条 CONFIRMED。" } },
        { id: "b", text: { en: "1 active row but Redis remaining capacity−20", zh: "1 行活跃，但 Redis 剩余为容量−20" }, correct: false, why: { en: "DUPLICATE never DECRs.", zh: "DUPLICATE 从不 DECR。" } },
        { id: "c", text: { en: "Several FAILED rows from unique violations", zh: "因唯一约束冲突产生多行 FAILED" }, correct: false, why: { en: "Unique violations map to ALREADY_ACTIVE, never FAILED.", zh: "唯一约束冲突映射为 ALREADY_ACTIVE，绝不是 FAILED。" } },
      ],
      hints: [{ en: "Which check runs first in the script?", zh: "脚本中最先运行的是哪个检查？" }],
      explanation: { en: "Verified by `sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration`.", zh: "由 `sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration` 验证。" },
      testIds: ["GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration"],
    },
    {
      id: "q.m07.inv-interview", category: "system-design", difficulty: "l5", format: "open", lessonId: "m07-invariants-idempotency",
      prompt: { en: "Interview: \"What invariants does your registration system guarantee, and how do you enforce each one?\"", zh: "面试：“你的报名系统保证哪些不变量？每一条如何强制执行？”" },
      hints: [{ en: "Name 4 invariants and their mechanisms, then the tests.", zh: "说出 4 条不变量及其机制，再说测试。" }],
      explanation: { en: "A strong answer lists invariants crisply and maps each to a store-enforced mechanism.", zh: "好的回答清晰列出不变量，并把每条映射到由存储强制的机制。" },
      rubric: [
        { en: "No overselling: Lua counter + conditional UPDATE + CHECK", zh: "不超卖：Lua 计数器 + 条件 UPDATE + CHECK" },
        { en: "No duplicate active registration: partial unique index idx_event_registrations (+ Redis set)", zh: "无重复活跃报名：部分唯一索引 idx_event_registrations（+ Redis 集合）" },
        { en: "Every admission resolved: XADD in script, ack after durable effect, PEL recovery", zh: "每次准入都有结局：脚本中 XADD、持久效果后确认、PEL 恢复" },
        { en: "Seat returned exactly once: SREM-before-INCR, XACK token", zh: "座位恰好归还一次：先 SREM 后 INCR、XACK 令牌" },
        { en: "Idempotency by natural keys at every layer; tests assert invariants on both stores", zh: "每一层用天然键实现幂等；测试在两个存储上断言不变量" },
      ],
      commonMistakes: [
        { en: "Listing features instead of invariants", zh: "列举功能而不是不变量" },
        { en: "Claiming exactly-once delivery", zh: "声称恰好一次投递" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Four. No overselling — Redis refuses at zero, Postgres's conditional UPDATE refuses at capacity, and a CHECK constraint backs it up. No duplicate active registration — a partial unique index on event and subject for active statuses, plus the Redis admitted set. Every admission ends in exactly one recorded outcome — the stream entry is written in the admission script and we only acknowledge after a commit or a durable FAILED row. And seats come back exactly once — releases remove the subject before incrementing, and compensation uses XACK as the token. Every step is idempotent with a natural key, and our concurrency tests check all four on both stores at the end of each scenario.\"\n\n**中文要点：** 四条不变量 + 各自机制 + 天然键幂等 + 双存储断言。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 四条。不超卖——Redis 在零时拒绝，Postgres 条件更新在满员时拒绝，CHECK 约束兜底。无重复活跃报名——对活跃状态的 (活动, subject) 部分唯一索引，外加 Redis 已准入集合。每次准入恰好一个记录在案的结局——Stream 消息在准入脚本中写入，只在提交或持久的 FAILED 行之后确认。座位恰好归还一次——释放先移除 subject 再自增，补偿以 XACK 为令牌。每一步都以天然键实现幂等，并发测试在每个场景结束时在两个存储上检查这四条。",
      },
      followUps: [
        { en: "Which invariant is weakest, and when can it be violated?", zh: "哪条不变量最弱？什么时候可能被违反？" },
      ],
      refs: ["m04.v2-registrations", "core.repo-try-reserve", "m05.release-ack-lua"],
    },
    {
      id: "q.m07.ful-not-admitted", category: "redis-streams", difficulty: "l4", format: "predict", lessonId: "m07-fulfillment-transaction",
      prompt: { en: "An entry for user-a arrives, but user-a is not in the admitted set (e.g. a stale redelivery after a cancel) and has no active row. What does fulfill do?", zh: "一条 user-a 的消息到达，但 user-a 不在已准入集合中（例如取消后的过期重新投递），也没有活跃行。fulfill 会怎么做？" },
      options: [
        { id: "a", text: { en: "Creates a CONFIRMED registration", zh: "创建一条 CONFIRMED 报名" }, correct: false, why: { en: "That would bypass admission control.", zh: "那会绕过准入控制。" } },
        { id: "b", text: { en: "Returns NOT_ADMITTED, writes nothing; the consumer acknowledges", zh: "返回 NOT_ADMITTED，不写任何东西；消费者确认" }, correct: true, why: { en: "The guard before the transaction.", zh: "事务前的守卫。" } },
        { id: "c", text: { en: "Records FAILED/CANCELLED and compensates", zh: "记录 FAILED/CANCELLED 并补偿" }, correct: false, why: { en: "Nothing to compensate; not a failure.", zh: "无可补偿；这不是失败。" } },
      ],
      hints: [{ en: "Read lines 88–93 of fulfill.", zh: "看 fulfill 第 88–93 行。" }],
      explanation: { en: "Tested by `entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing`.", zh: "由 `entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing` 测试。" },
      refs: ["core.fulfill"],
      testIds: ["GroupEventRegistrationRecoveryTests#entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing"],
    },
    {
      id: "q.m07.ful-two-stores", category: "system-design", difficulty: "intermediate", format: "single", lessonId: "m07-fulfillment-transaction",
      prompt: { en: "Redis admitted user-a (a seat was free there), but in PostgreSQL seats_taken already equals capacity. What is the final outcome for user-a?", zh: "Redis 准入了 user-a（那里还有空位），但在 PostgreSQL 中 seats_taken 已等于容量。user-a 的最终结果是什么？" },
      options: [
        { id: "a", text: { en: "CONFIRMED, because Redis admitted", zh: "CONFIRMED，因为 Redis 已准入" }, correct: false, why: { en: "Redis is only the gate.", zh: "Redis 只是闸门。" } },
        { id: "b", text: { en: "FAILED with reason FULL; the Redis seat and membership are compensated", zh: "FAILED，原因 FULL；Redis 座位与成员资格被补偿" }, correct: true, why: { en: "PostgreSQL is authoritative.", zh: "PostgreSQL 是权威。" } },
        { id: "c", text: { en: "The entry is retried until a seat frees up", zh: "消息被重试直到有座位空出" }, correct: false, why: { en: "FULL is a permanent business refusal.", zh: "FULL 是永久业务拒绝。" } },
      ],
      hints: [{ en: "Who wins when the stores disagree?", zh: "存储不一致时谁说了算？" }],
      explanation: { en: "Tested by `fullAtFulfillmentIsFailedWithReasonFullAndCompensated`.", zh: "由 `fullAtFulfillmentIsFailedWithReasonFullAndCompensated` 测试。" },
      testIds: ["GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated"],
    },
    {
      id: "q.m07.ful-outbox-boundary", category: "outbox", difficulty: "l4", format: "txboundary", lessonId: "m07-fulfillment-transaction",
      prompt: { en: "With the domain outbox enabled, where is the RegistrationConfirmed event written?", zh: "启用领域 outbox 时，RegistrationConfirmed 事件写在哪里？" },
      options: [
        { id: "a", text: { en: "After the commit, before XACK", zh: "提交之后、XACK 之前" }, correct: false, why: { en: "That would be a dual write.", zh: "那会是双写。" } },
        { id: "b", text: { en: "Inside the fulfill transaction, only on the branch where tryReserveSeat returned 1", zh: "在 fulfill 事务内，仅在 tryReserveSeat 返回 1 的分支" }, correct: true, why: { en: "Committed or rolled back with the transition.", zh: "随状态转换一起提交或回滚。" } },
        { id: "c", text: { en: "In the admission Lua script", zh: "在准入 Lua 脚本中" }, correct: false, why: { en: "Admission is not a confirmed registration.", zh: "准入不是已确认的报名。" } },
      ],
      hints: [{ en: "Line 106 of fulfill.", zh: "fulfill 第 106 行。" }],
      explanation: { en: "Details of the outbox are in Module 13; here it matters that rollback paths never emit an event.", zh: "outbox 的细节见模块 13；这里重要的是回滚路径永远不会发出事件。" },
      refs: ["core.fulfill"],
    },
    {
      id: "q.m07.ful-interview", category: "project", difficulty: "l5", format: "open", lessonId: "m07-fulfillment-transaction",
      prompt: { en: "Interview: \"Redis and Postgres can disagree. How do you keep them consistent?\"", zh: "面试：“Redis 和 Postgres 可能不一致。你如何保持它们一致？”" },
      hints: [{ en: "Roles, guards, re-decision, compensation, residuals.", zh: "角色、守卫、重新决定、补偿、残留。" }],
      explanation: { en: "A strong answer is explicit that consistency is eventual and asymmetric (PostgreSQL wins) and names the residual gaps.", zh: "好的回答明确说明一致性是最终且不对称的（PostgreSQL 为准），并说出残留缺口。" },
      rubric: [
        { en: "Roles: Redis fast gate, PostgreSQL authoritative", zh: "角色：Redis 快速闸门，PostgreSQL 权威" },
        { en: "fulfill re-decides with the conditional UPDATE; NOT_ADMITTED and ALREADY_ACTIVE guards", zh: "fulfill 用条件更新重新决定；NOT_ADMITTED 与 ALREADY_ACTIVE 守卫" },
        { en: "Disagreement → FAILED + compensation; meta self-heals", zh: "不一致 → FAILED + 补偿；元数据自愈" },
        { en: "Settled relation checked by tests (admitted = confirmed, counter = capacity − admitted)", zh: "测试检查结清关系（已准入 = 已确认，计数器 = 容量 − 已准入）" },
        { en: "Residuals: release failure after cancel, Redis data loss, microsecond stale-redelivery race; no reconciler", zh: "残留：取消后释放失败、Redis 数据丢失、微秒级过期重投竞态；没有对账程序" },
      ],
      commonMistakes: [
        { en: "Claiming strong consistency between the stores", zh: "声称两个存储之间强一致" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"They're eventually consistent, and asymmetric: Postgres wins. Redis admission is a fast tentative yes. The consumer's fulfill refuses to write for a user who's no longer admitted, short-circuits duplicates, and then re-checks every rule in a conditional UPDATE. If Postgres says no, we record FAILED and compensate Redis atomically, and refresh the Redis meta so the next joins are refused at the edge. Tests assert the settled state on both stores. What we don't have is a reconciler; the documented gaps are a failed Redis release after a cancel and Redis data loss, which need an operator.\"\n\n**中文要点：** 最终一致、不对称；守卫 + 重新决定 + 补偿 + 自愈；测试断言；诚实说明缺口。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 它们是最终一致的，而且不对称：以 Postgres 为准。Redis 准入是快速的暂定“可以”。消费者的 fulfill 拒绝为已不再被准入的用户写入、对重复直接短路，然后在条件更新中重新检查每条规则。若 Postgres 拒绝，我们记录 FAILED 并原子地补偿 Redis，同时刷新 Redis 元数据，让后续报名在边缘被拒。测试断言两个存储的结清状态。我们没有对账程序；已记录的缺口是取消后的 Redis 释放失败和 Redis 数据丢失，需要运维人员处理。",
      },
      followUps: [
        { en: "How would you design a safe reconciler?", zh: "你会如何设计一个安全的对账程序？" },
      ],
      refs: ["core.fulfill", "m06.consumer-fail"],
    },
    {
      id: "q.m07.comp-order", category: "redis-streams", difficulty: "intermediate", format: "order", lessonId: "m07-compensation",
      prompt: { en: "Order the steps of `GroupEventRegistrationConsumer#fail` for a retries-exhausted entry.", zh: "排列重试耗尽消息在 `GroupEventRegistrationConsumer#fail` 中的步骤。" },
      orderItems: [
        { en: "recordFailure: durable FAILED row with reason PROCESSING_FAILED", zh: "recordFailure：原因为 PROCESSING_FAILED 的持久 FAILED 行" },
        { en: "deadLetter: XADD to groupevent:registrations:dlq", zh: "deadLetter：XADD 到 groupevent:registrations:dlq" },
        { en: "releaseAndAcknowledge: XACK + guarded release in one script", zh: "releaseAndAcknowledge：一个脚本中 XACK + 受保护的释放" },
        { en: "Metrics and warning log (fingerprint only)", zh: "指标与警告日志（仅指纹）" },
      ],
      hints: [{ en: "Durable record first.", zh: "先持久记录。" }],
      explanation: { en: "Meta refresh follows only for CANCELLED, CLOSED or NOT_OPEN, not for PROCESSING_FAILED.", zh: "只有 CANCELLED、CLOSED 或 NOT_OPEN 才随后刷新元数据，PROCESSING_FAILED 不会。" },
      refs: ["m06.consumer-fail"],
    },
    {
      id: "q.m07.comp-reconcile", category: "system-design", difficulty: "l4", format: "multi", lessonId: "m07-compensation",
      prompt: { en: "Which repair mechanisms actually exist in the codebase today? (Select all.)", zh: "代码库中目前实际存在哪些修复机制？（多选）" },
      options: [
        { id: "a", text: { en: "Pending-entry recovery (XPENDING + XCLAIM)", zh: "pending 消息恢复（XPENDING + XCLAIM）" }, correct: true, why: { en: "recoverPending.", zh: "recoverPending。" } },
        { id: "b", text: { en: "A scheduled job that resets the seat counter from seats_taken", zh: "根据 seats_taken 重置座位计数器的定时任务" }, correct: false, why: { en: "Deliberately absent (D8).", zh: "刻意不存在（D8）。" } },
        { id: "c", text: { en: "Lazy reload of a missing event meta on join", zh: "报名时懒加载缺失的活动元数据" }, correct: true, why: { en: "loadEventMetaIfAbsent.", zh: "loadEventMetaIfAbsent。" } },
        { id: "d", text: { en: "Meta refresh after CANCELLED/CLOSED/NOT_OPEN failures", zh: "CANCELLED/CLOSED/NOT_OPEN 失败后刷新元数据" }, correct: true, why: { en: "refreshMetaQuietly.", zh: "refreshMetaQuietly。" } },
        { id: "e", text: { en: "Automatic retry of a failed Redis release after cancel", zh: "取消后 Redis 释放失败的自动重试" }, correct: false, why: { en: "Only a metric and a log.", zh: "只有指标和日志。" } },
      ],
      hints: [{ en: "engineering-decisions D8.", zh: "engineering-decisions D8。" }],
      explanation: { en: "The absence of a reconciler is a recorded decision: a rebuilt counter would ignore in-flight admissions.", zh: "没有对账程序是一个有记录的决定：重建的计数器会忽略在途准入。" },
      refs: ["m06.consumer-recover", "m05.seatstore-load-meta", "m07.release-redis-seat"],
    },
    {
      id: "q.m07.comp-meta-refresh", category: "redis", difficulty: "intermediate", format: "single", lessonId: "m07-compensation",
      prompt: { en: "Why does the consumer call `refreshMetaQuietly` after a CANCELLED failure?", zh: "为什么消费者在 CANCELLED 失败后调用 `refreshMetaQuietly`？" },
      options: [
        { id: "a", text: { en: "To release the seat", zh: "为了释放座位" }, correct: false, why: { en: "The compensation script did that.", zh: "补偿脚本已经做了。" } },
        { id: "b", text: { en: "The Redis meta was evidently stale; rewriting it from PostgreSQL makes the next joins fail at admission instead of being admitted and failed later", zh: "Redis 元数据显然已过期；从 PostgreSQL 重写它，让后续报名在准入时就失败，而不是被准入后再失败" }, correct: true, why: { en: "Self-healing edge.", zh: "边缘自愈。" } },
        { id: "c", text: { en: "To cancel other users' registrations", zh: "为了取消其他用户的报名" }, correct: false, why: { en: "Registrations are never touched by it.", zh: "它从不碰报名。" } },
      ],
      hints: [{ en: "How was the user admitted to a cancelled event in the first place?", zh: "用户最初是怎么被准入一个已取消活动的？" }],
      explanation: { en: "Verified in `cancelledEventIsFailedCompensatedAndAcknowledged`: the next admit for user-b returns CANCELLED.", zh: "在 `cancelledEventIsFailedCompensatedAndAcknowledged` 中验证：user-b 的下一次准入返回 CANCELLED。" },
      refs: ["m05.sync-meta", "m06.consumer-fail"],
    },
    {
      id: "q.m07.comp-interview", category: "system-design", difficulty: "l5", format: "open", lessonId: "m07-compensation",
      prompt: { en: "Interview: \"You can't have a transaction across Redis and Postgres. How do you undo a Redis reservation when Postgres refuses?\"", zh: "面试：“Redis 和 Postgres 之间不能有事务。Postgres 拒绝时，你如何撤销 Redis 中的预留？”" },
      hints: [{ en: "Compensation ordering + idempotency + what's missing.", zh: "补偿顺序 + 幂等 + 缺失的东西。" }],
      explanation: { en: "A strong answer frames it as a compensating action, orders it safely, makes it idempotent and is honest about reconciliation.", zh: "好的回答把它定位为补偿动作，安全地排序、使其幂等，并诚实说明对账情况。" },
      rubric: [
        { en: "Compensation = new forward action, not rollback", zh: "补偿 = 新的前向动作，而不是回滚" },
        { en: "Durable FAILED first, then atomic XACK+release", zh: "先持久 FAILED，再原子 XACK+释放" },
        { en: "Crash at any point → pending → idempotent redo", zh: "任何点崩溃 → pending → 幂等重做" },
        { en: "Cancel path: release after commit, failures counted", zh: "取消路径：提交后释放，失败被计数" },
        { en: "No reconciler by decision (in-flight admissions); residual leak handled by operator", zh: "按决定不设对账程序（在途准入）；残留泄漏由运维处理" },
      ],
      commonMistakes: [
        { en: "Proposing 2PC across Redis and Postgres", zh: "提出跨 Redis 与 Postgres 的两阶段提交" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"I treat it as a compensating action. When fulfill refuses, the consumer first writes a durable FAILED row with the reason, so the user's answer survives a crash. Then one Lua script acknowledges the stream entry and, only if that acknowledgement succeeded, removes the subject from the admitted set and increments the counter. A crash before the script leaves the entry pending, and the redelivery repeats the idempotent record and compensates exactly once. For cancellations, Redis is released after the Postgres commit and a failure is counted. We decided against an automatic reconciler, because rebuilding the counter from Postgres would ignore admissions still in flight — so the one leak case is an operator procedure with a metric.\"\n\n**中文要点：** 补偿动作；先记录后补偿；崩溃即重做；取消提交后释放；不设对账程序的理由。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 我把它当作补偿动作。fulfill 拒绝时，消费者先写入带原因的持久 FAILED 行，让用户的答案能扛过崩溃。然后一个 Lua 脚本确认 Stream 消息，只有确认成功时才把 subject 从已准入集合中移除并自增计数器。脚本前崩溃会让消息保持 pending，重新投递时重复幂等的记录并恰好补偿一次。取消时，Redis 在 Postgres 提交后释放，失败会被计数。我们决定不做自动对账，因为从 Postgres 重建计数器会忽略仍在途的准入——所以那个泄漏场景是带指标的运维流程。",
      },
      followUps: [
        { en: "What would a safe reconciler have to account for?", zh: "一个安全的对账程序必须考虑什么？" },
      ],
      refs: ["m06.consumer-fail", "m05.release-ack-lua", "m07.release-redis-seat"],
    },
    {
      id: "q.m07.retry-classify", category: "troubleshooting", difficulty: "l4", format: "decision", lessonId: "m07-retry-classification",
      prompt: { en: "fulfill catches a DataIntegrityViolationException, finds no active registration, the event exists, and rethrows. How does the consumer classify it?", zh: "fulfill 捕获了 DataIntegrityViolationException，没找到活跃报名，活动存在，于是重新抛出。消费者如何分类？" },
      options: [
        { id: "a", text: { en: "Permanent business failure → FAILED/FULL immediately", zh: "永久业务失败 → 立即 FAILED/FULL" }, correct: false, why: { en: "It is not an EventRegistrationException.", zh: "它不是 EventRegistrationException。" } },
        { id: "b", text: { en: "Infrastructure → retried with backoff; PROCESSING_FAILED + DLQ at max attempts", zh: "基础设施 → 按退避重试；达到最大次数时 PROCESSING_FAILED + DLQ" }, correct: true, why: { en: "Any other RuntimeException is infrastructure.", zh: "其他任何 RuntimeException 都是基础设施错误。" } },
        { id: "c", text: { en: "Acknowledged as ALREADY_ACTIVE", zh: "作为 ALREADY_ACTIVE 确认" }, correct: false, why: { en: "No active row was found.", zh: "没有找到活跃行。" } },
      ],
      hints: [{ en: "Only two exception types are permanent.", zh: "只有两种异常类型是永久的。" }],
      explanation: { en: "An unexplained constraint violation (e.g. the CHECK on seats_taken after a bug) is surfaced via retries, metrics and the DLQ rather than guessed.", zh: "无法解释的约束冲突（例如 bug 后 seats_taken 上的 CHECK）通过重试、指标和 DLQ 暴露出来，而不是被猜测。" },
      refs: ["core.fulfill", "m06.consumer-resolve"],
    },
    {
      id: "q.m07.retry-mapping", category: "project", difficulty: "foundation", format: "single", lessonId: "m07-retry-classification",
      prompt: { en: "Which RegistrationFailureReason values have no corresponding EventJoinReason?", zh: "哪些 RegistrationFailureReason 值没有对应的 EventJoinReason？" },
      options: [
        { id: "a", text: { en: "FULL and CLOSED", zh: "FULL 和 CLOSED" }, correct: false, why: { en: "Both map one-to-one.", zh: "两者一一对应。" } },
        { id: "b", text: { en: "EVENT_NOT_FOUND and PROCESSING_FAILED", zh: "EVENT_NOT_FOUND 和 PROCESSING_FAILED" }, correct: true, why: { en: "They exist only for asynchronous outcomes.", zh: "它们只用于异步结果。" } },
        { id: "c", text: { en: "CANCELLED and NOT_OPEN", zh: "CANCELLED 和 NOT_OPEN" }, correct: false, why: { en: "Both map one-to-one.", zh: "两者一一对应。" } },
      ],
      hints: [{ en: "Look at `RegistrationFailureReason.from`.", zh: "看 `RegistrationFailureReason.from`。" }],
      explanation: { en: "EVENT_NOT_FOUND writes no row (FK) and answers 404; PROCESSING_FAILED is the retries-exhausted outcome.", zh: "EVENT_NOT_FOUND 不写行（外键）并返回 404；PROCESSING_FAILED 是重试耗尽的结果。" },
      refs: ["m07.failure-reason", "m07.join-reason"],
    },
    {
      id: "q.m07.retry-failed-shape", category: "project", difficulty: "intermediate", format: "predict", lessonId: "m07-retry-classification",
      prompt: { en: "A queued registration was rejected at fulfillment because the window closed. What exactly does `GET /registrations/me` return?", zh: "一个排队中的报名因窗口关闭在履约时被拒绝。`GET /registrations/me` 究竟返回什么？" },
      options: [
        { id: "a", text: { en: "{\"status\":\"FAILED\",\"registration\":null,\"reason\":\"CLOSED\"}", zh: "{\"status\":\"FAILED\",\"registration\":null,\"reason\":\"CLOSED\"}" }, correct: true, why: { en: "Latest row FAILED with reason CLOSED.", zh: "最新一行为 FAILED，原因 CLOSED。" } },
        { id: "b", text: { en: "{\"status\":\"NOT_REGISTERED\",\"registration\":null}", zh: "{\"status\":\"NOT_REGISTERED\",\"registration\":null}" }, correct: false, why: { en: "FAILED takes precedence when the latest row is FAILED.", zh: "最新一行为 FAILED 时，优先返回 FAILED。" } },
        { id: "c", text: { en: "409 CLOSED", zh: "409 CLOSED" }, correct: false, why: { en: "The status endpoint always answers 200 for an existing event.", zh: "对已存在的活动，状态接口总是返回 200。" } },
      ],
      hints: [{ en: "Status resolution step 4.", zh: "状态判定第 4 步。" }],
      explanation: { en: "Tested by `closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated`.", zh: "由 `closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated` 测试。" },
      refs: ["m06.status-service", "m06.status-dto"],
      testIds: ["GroupEventRegistrationRecoveryTests#closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated"],
    },
    {
      id: "q.m07.retry-interview", category: "system-design", difficulty: "l4", format: "open", lessonId: "m07-retry-classification",
      prompt: { en: "Interview: \"How do you decide whether to retry a failed message?\"", zh: "面试：“你如何决定是否重试一条失败的消息？”" },
      hints: [{ en: "Exception contract, backoff, limit, durable reason.", zh: "异常契约、退避、上限、持久原因。" }],
      explanation: { en: "A strong answer gives the explicit contract and the consequences of misclassification.", zh: "好的回答给出明确的契约，以及分类错误的后果。" },
      rubric: [
        { en: "Business refusals (EventRegistrationException) and missing event → permanent, fail now", zh: "业务拒绝（EventRegistrationException）与活动不存在 → 永久，立即失败" },
        { en: "Everything else → infrastructure → backoff retries, limit 5", zh: "其他一切 → 基础设施 → 退避重试，上限 5" },
        { en: "Poison (malformed) → DLQ immediately", zh: "有毒（格式错误）→ 立即 DLQ" },
        { en: "Durable enum reason, never exception text; user can rejoin", zh: "持久的枚举原因，绝不是异常文本；用户可以再次报名" },
      ],
      commonMistakes: [
        { en: "Retrying business refusals", zh: "重试业务拒绝" },
        { en: "Storing exception messages as reasons", zh: "把异常消息存为原因" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"We made it a contract on the fulfillment method. If it throws EventRegistrationException — cancelled, not open, closed or full — or EventNotFoundException, that's permanent: retrying can't change it, so we record FAILED with an enum reason immediately and compensate. Anything else is treated as infrastructure: leave it pending and retry with linear backoff up to five deliveries, then record PROCESSING_FAILED and dead-letter it. Unparseable entries are poison and go straight to the dead-letter stream. Reasons are stable codes, never exception text, and FAILED doesn't block a new attempt.\"\n\n**中文要点：** 异常契约；永久立即失败；基础设施退避重试；有毒直接死信；枚举原因。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 我们把它做成履约方法上的契约。如果抛出 EventRegistrationException（取消、未开放、已关闭或已满）或 EventNotFoundException，就是永久的：重试改变不了，所以立即记录带枚举原因的 FAILED 并补偿。其他一切都当作基础设施错误：保持 pending，按线性退避重试最多五次投递，然后记录 PROCESSING_FAILED 并进入死信。无法解析的消息是有毒的，直接进入死信 Stream。原因是稳定代码，绝不是异常文本，FAILED 不阻止新的尝试。",
      },
      followUps: [
        { en: "What if a bug causes a permanent error that looks like infrastructure?", zh: "如果某个 bug 引发的永久错误看起来像基础设施错误怎么办？" },
      ],
      refs: ["m06.consumer-resolve", "m07.failure-reason"],
    },
    {
      id: "q.m07.unk-outcome-codes", category: "project", difficulty: "intermediate", format: "multi", lessonId: "m07-unknown-outcomes",
      prompt: { en: "Which statements about the `outcome` property are true? (Select all.)", zh: "关于 `outcome` 属性，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "A join that hits a Redis timeout returns 503 with outcome UNKNOWN and Retry-After: 2", zh: "遇到 Redis 超时的报名返回 503，outcome 为 UNKNOWN，Retry-After: 2" }, correct: true, why: { en: "RedisAdmissionUnavailableException.", zh: "RedisAdmissionUnavailableException。" } },
        { id: "b", text: { en: "A missing seat counter returns 503 SEAT_COUNTER_NOT_READY with outcome NOT_EXECUTED", zh: "缺失座位计数器返回 503 SEAT_COUNTER_NOT_READY，outcome 为 NOT_EXECUTED" }, correct: true, why: { en: "The script refused before writing.", zh: "脚本在写入前拒绝。" } },
        { id: "c", text: { en: "A connection refused on join returns outcome NOT_EXECUTED", zh: "报名时连接被拒绝返回 outcome NOT_EXECUTED" }, correct: false, why: { en: "Reported as UNKNOWN (conservative).", zh: "报告为 UNKNOWN（保守）。" } },
        { id: "d", text: { en: "A failed status read returns 503 without outcome", zh: "失败的状态读取返回 503，不带 outcome" }, correct: true, why: { en: "`forRead`.", zh: "`forRead`。" } },
      ],
      hints: [{ en: "Only one source of NOT_EXECUTED.", zh: "NOT_EXECUTED 只有一个来源。" }],
      explanation: { en: "See GroupEventAmbiguousAdmissionTests for each case.", zh: "每种情况见 GroupEventAmbiguousAdmissionTests。" },
      refs: ["m07.redis-unavailable-ex", "m07.seat-not-ready-ex", "m07.handler-503"],
      testIds: ["GroupEventAmbiguousAdmissionTests#commandNotExecutedLeavesNotRegistered", "GroupEventAmbiguousAdmissionTests#missingSeatCounterReportsNotExecuted"],
    },
    {
      id: "q.m07.unk-timeout-meaning", category: "redis", difficulty: "foundation", format: "truefalse", lessonId: "m07-unknown-outcomes",
      prompt: { en: "True or false: if the Redis call for admission times out after 2 seconds, the user was certainly not admitted.", zh: "判断：如果准入的 Redis 调用在 2 秒后超时，用户肯定没有被准入。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "The real docker-pause test shows the buffered command executes later.", zh: "真实的 docker pause 测试显示缓冲的命令之后会执行。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "A timeout means the reply was not received in time; the command may have run.", zh: "超时意味着没有及时收到回复；命令可能已执行。" } },
      ],
      hints: [{ en: "Client timeout vs server execution.", zh: "客户端超时 vs 服务器执行。" }],
      explanation: { en: "Hence outcome UNKNOWN and the status endpoint.", zh: "因此有 outcome UNKNOWN 与状态接口。" },
      testIds: ["GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes"],
    },
    {
      id: "q.m07.unk-client-recovery", category: "project", difficulty: "l4", format: "recovery", lessonId: "m07-unknown-outcomes",
      prompt: { en: "The browser receives 503 `outcome: UNKNOWN` for a join. What does the frontend state machine do?", zh: "浏览器收到报名的 503 `outcome: UNKNOWN`。前端状态机会怎么做？" },
      options: [
        { id: "a", text: { en: "Retries the join automatically after Retry-After", zh: "在 Retry-After 后自动重试报名" }, correct: false, why: { en: "The join is never auto-retried.", zh: "报名绝不会自动重试。" } },
        { id: "b", text: { en: "Shows \"registration failed\"", zh: "显示“报名失败”" }, correct: false, why: { en: "Uncertain is never failure.", zh: "不确定永远不是失败。" } },
        { id: "c", text: { en: "Enters an uncertain state and makes one automatic status read after 2 s; the read decides", zh: "进入不确定状态，2 秒后自动读取一次状态；由读取结果决定" }, correct: true, why: { en: "RECOVERY_DELAY_MS = 2000.", zh: "RECOVERY_DELAY_MS = 2000。" } },
      ],
      hints: [{ en: "registrationMachine.ts: toUnknown + schedule-recovery.", zh: "registrationMachine.ts：toUnknown + schedule-recovery。" }],
      explanation: { en: "The UI also ignores the `outcome` field: every 503/timeout is treated the same way.", zh: "UI 还会忽略 `outcome` 字段：所有 503/超时都同样处理。" },
      refs: ["m06.machine-limits"],
      testIds: ["registrationMachine.test.ts#after an uncertain join, the automatic read maps the answer"],
    },
    {
      id: "q.m07.unk-interview", category: "system-design", difficulty: "l5", format: "open", lessonId: "m07-unknown-outcomes",
      prompt: { en: "Interview: \"Your request to Redis timed out. Did the registration happen? What does your API tell the user?\"", zh: "面试：“你发给 Redis 的请求超时了。报名发生了吗？你的 API 告诉用户什么？”" },
      hints: [{ en: "Unknown, evidence, status endpoint, idempotent retry.", zh: "未知、证据、状态接口、幂等重试。" }],
      explanation: { en: "A strong answer refuses to guess and shows how the system resolves the ambiguity.", zh: "好的回答拒绝猜测，并展示系统如何消除歧义。" },
      rubric: [
        { en: "We don't know: executed-but-reply-lost is possible (docker pause test)", zh: "我们不知道：已执行但回复丢失是可能的（docker pause 测试）" },
        { en: "503 + outcome UNKNOWN + Retry-After 2; NOT_EXECUTED only when provable", zh: "503 + outcome UNKNOWN + Retry-After 2；只有可证明时才 NOT_EXECUTED" },
        { en: "Status endpoint reveals QUEUED/CONFIRMED/NOT_REGISTERED", zh: "状态接口揭示 QUEUED/CONFIRMED/NOT_REGISTERED" },
        { en: "Retry safe via DUPLICATE; client never auto-retries join, one recovery read", zh: "通过 DUPLICATE 保证重试安全；客户端绝不自动重试报名，只做一次恢复读取" },
      ],
      commonMistakes: [
        { en: "Saying 'it failed, ask the user to retry'", zh: "说“失败了，让用户重试”" },
        { en: "Compensating on timeout", zh: "超时时进行补偿" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Honestly, we don't know — the script may have run and only the reply was lost. We reproduced that by pausing the Redis container: the client timed out, Redis resumed, and the user was admitted. So the API returns 503 with outcome UNKNOWN and Retry-After two seconds; we only say NOT_EXECUTED when the script itself refused before writing. The truth comes from the status endpoint, which reports QUEUED if the admission ran. And a retry is safe because the script checks membership first and returns DUPLICATE. The frontend never retries the join automatically; it does one status read after two seconds.\"\n\n**中文要点：** 未知；可证明才 NOT_EXECUTED；状态接口揭示真相；幂等重试；前端不自动重试。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 说实话，我们不知道——脚本可能已执行，只是回复丢了。我们通过暂停 Redis 容器复现过：客户端超时，Redis 恢复，用户已被准入。所以 API 返回 503、outcome UNKNOWN、Retry-After 两秒；只有脚本本身在写入前拒绝时才说 NOT_EXECUTED。真相来自状态接口：若准入已执行，它报告 QUEUED。重试是安全的，因为脚本先检查成员资格并返回 DUPLICATE。前端绝不自动重试报名，而是两秒后读取一次状态。",
      },
      followUps: [
        { en: "Why report UNKNOWN even for a refused connection?", zh: "为什么连接被拒绝也报告 UNKNOWN？" },
      ],
      refs: ["core.reg-admit", "m07.handler-503"],
      testIds: ["GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes"],
    },
    {
      id: "q.m07.cancel-204", category: "project", difficulty: "foundation", format: "single", lessonId: "m07-cancellation-release",
      prompt: { en: "Why does the frontend never treat `204` from DELETE registrations as proof of cancellation?", zh: "为什么前端从不把 DELETE registrations 返回的 `204` 当作取消的证明？" },
      options: [
        { id: "a", text: { en: "Because 204 has no body", zh: "因为 204 没有响应体" }, correct: false, why: { en: "Not the reason.", zh: "不是原因。" } },
        { id: "b", text: { en: "Because the endpoint returns 204 whether or not anything was cancelled (QUEUED, FAILED, nothing)", zh: "因为无论是否真的取消了什么（QUEUED、FAILED、什么都没有），接口都返回 204" }, correct: true, why: { en: "`cancel`'s boolean is ignored by the controller.", zh: "控制器忽略 `cancel` 的布尔值。" } },
        { id: "c", text: { en: "Because cancellations are asynchronous", zh: "因为取消是异步的" }, correct: false, why: { en: "Cancel is a synchronous transaction.", zh: "取消是同步事务。" } },
      ],
      hints: [{ en: "Read GroupEventController#cancel.", zh: "看 GroupEventController#cancel。" }],
      explanation: { en: "A status read decides (frontend test: \"a 204 alone proves nothing: a status read decides\").", zh: "由状态读取决定（前端测试：“a 204 alone proves nothing: a status read decides”）。" },
      refs: ["m06.controller-registration"],
      testIds: ["registrationMachine.test.ts#a 204 alone proves nothing: a status read decides"],
    },
    {
      id: "q.m07.cancel-queued", category: "project", difficulty: "intermediate", format: "predict", lessonId: "m07-cancellation-release",
      prompt: { en: "user-a is QUEUED and calls DELETE. Then the consumer runs. What is user-a's status afterwards?", zh: "user-a 处于 QUEUED 并调用 DELETE。之后消费者运行。user-a 的状态是什么？" },
      options: [
        { id: "a", text: { en: "NOT_REGISTERED (the cancel worked)", zh: "NOT_REGISTERED（取消生效了）" }, correct: false, why: { en: "Cancel of a QUEUED admission is a no-op.", zh: "取消 QUEUED 准入是空操作。" } },
        { id: "b", text: { en: "CONFIRMED", zh: "CONFIRMED" }, correct: true, why: { en: "The admission was untouched and fulfillment confirmed it.", zh: "准入未受影响，履约确认了它。" } },
        { id: "c", text: { en: "FAILED with reason CANCELLED", zh: "FAILED，原因 CANCELLED" }, correct: false, why: { en: "That reason is for a cancelled event, not a user cancel.", zh: "这个原因针对活动被取消，不是用户取消。" } },
      ],
      hints: [{ en: "tryCancelRegistration needs a CONFIRMED row.", zh: "tryCancelRegistration 需要一条 CONFIRMED 行。" }],
      explanation: { en: "Tested by `cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat`.", zh: "由 `cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat` 测试。" },
      refs: ["m04.reg-cancel"],
      testIds: ["GroupEventRegistrationRecoveryTests#cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat"],
    },
    {
      id: "q.m07.cancel-redis-fail", category: "troubleshooting", difficulty: "l4", format: "recovery", lessonId: "m07-cancellation-release",
      prompt: { en: "A cancel committed in PostgreSQL, but the Redis release threw (Redis down). What is the state and the repair?", zh: "一次取消已在 PostgreSQL 中提交，但 Redis 释放抛出异常（Redis 宕机）。状态是什么？如何修复？" },
      options: [
        { id: "a", text: { en: "The cancel is rolled back automatically", zh: "取消被自动回滚" }, correct: false, why: { en: "The commit already happened.", zh: "提交已经发生。" } },
        { id: "b", text: { en: "PostgreSQL CANCELLED; Redis one seat short and subject still admitted (status reads QUEUED); metric groupevent.redis.release.failed; an operator runs the guarded release", zh: "PostgreSQL 为 CANCELLED；Redis 少一个座位且 subject 仍被准入（状态显示 QUEUED）；指标 groupevent.redis.release.failed；运维执行受保护的释放" }, correct: true, why: { en: "The documented residual leak.", zh: "已记录的残留泄漏。" } },
        { id: "c", text: { en: "A background reconciler fixes it within a minute", zh: "后台对账程序在一分钟内修复" }, correct: false, why: { en: "No reconciler exists.", zh: "不存在对账程序。" } },
      ],
      hints: [{ en: "FRONTEND_CONTEXT §11 and the reliability doc §7.", zh: "FRONTEND_CONTEXT §11 与可靠性文档 §7。" }],
      explanation: { en: "`redisFailureAfterCancelDoesNotChangeCommittedResult` proves the API still reports the committed cancel and increments the metric.", zh: "`redisFailureAfterCancelDoesNotChangeCommittedResult` 证明 API 仍报告已提交的取消并增加指标。" },
      refs: ["m07.release-redis-seat"],
      testIds: ["EventRegistrationGateTests#redisFailureAfterCancelDoesNotChangeCommittedResult"],
    },
    {
      id: "q.m07.cancel-interview", category: "project", difficulty: "l4", format: "open", lessonId: "m07-cancellation-release",
      prompt: { en: "Interview: \"Walk me through cancelling a registration. What can go wrong?\"", zh: "面试：“带我过一遍取消报名的流程。可能出什么问题？”" },
      hints: [{ en: "204, transaction, after-commit release, queued no-op, leak.", zh: "204、事务、提交后释放、排队空操作、泄漏。" }],
      explanation: { en: "A strong answer covers both stores, concurrency and the API contract.", zh: "好的回答覆盖两个存储、并发以及 API 契约。" },
      rubric: [
        { en: "204 always; status read decides", zh: "总是 204；由状态读取决定" },
        { en: "One transaction: conditional CANCELLED on CONFIRMED + exactly-one seat release, else rollback", zh: "一个事务：对 CONFIRMED 条件更新为 CANCELLED + 恰好一次座位释放，否则回滚" },
        { en: "Redis guarded release after commit; failure counted", zh: "提交后受保护地释放 Redis；失败被计数" },
        { en: "QUEUED cancel no-op; admin event cancel leaves registrations", zh: "QUEUED 取消为空操作；管理员取消活动不影响报名" },
        { en: "Residual leak and its repair", zh: "残留泄漏及其修复" },
      ],
      commonMistakes: [
        { en: "Releasing Redis before the database commit", zh: "在数据库提交前释放 Redis" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"DELETE always returns 204, so the client reads the status afterwards. Server-side, one transaction flips the registration from CONFIRMED to CANCELLED with a conditional update — twenty concurrent cancels release exactly one seat — then tryReleaseSeat must return one or we roll everything back. After the commit we run the guarded Redis release. If Redis fails there, the cancel stands, we count it, and the seat is one short in Redis until an operator runs the guarded release. Cancelling while still queued is a no-op by design, and an admin cancelling the event doesn't touch existing registrations.\"\n\n**中文要点：** 204 + 状态读取；事务内条件取消与释放；提交后释放 Redis；排队空操作；泄漏与修复。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** DELETE 总是返回 204，所以客户端之后读取状态。服务端用一个事务通过条件更新把报名从 CONFIRMED 改为 CANCELLED——20 次并发取消只释放一个座位——然后 tryReleaseSeat 必须返回 1，否则全部回滚。提交后执行受保护的 Redis 释放。如果那里 Redis 失败，取消依然有效，我们会计数，Redis 中少一个座位，直到运维执行受保护的释放。仍在排队时取消按设计是空操作，管理员取消活动也不影响已有报名。",
      },
      followUps: [
        { en: "How would you support cancelling a queued admission safely?", zh: "你会如何安全地支持取消排队中的准入？" },
      ],
      refs: ["m04.reg-cancel", "m07.release-redis-seat"],
    },
    {
      id: "q.m07.stage-after-commit", category: "redis-streams", difficulty: "l4", format: "recovery", lessonId: "m07-failure-at-every-stage",
      prompt: { en: "The consumer commits a CONFIRMED registration and the JVM is killed before XACK. What happens next?", zh: "消费者提交了 CONFIRMED 报名，JVM 在 XACK 之前被杀。接下来会发生什么？" },
      options: [
        { id: "a", text: { en: "The registration is lost", zh: "报名丢失" }, correct: false, why: { en: "It was committed.", zh: "它已经提交了。" } },
        { id: "b", text: { en: "After min-idle another consumer XCLAIMs the entry, fulfill returns ALREADY_ACTIVE, the entry is acknowledged, nothing else changes", zh: "min-idle 后另一个消费者 XCLAIM 该消息，fulfill 返回 ALREADY_ACTIVE，消息被确认，其他不变" }, correct: true, why: { en: "Commit-before-ack is safe by idempotency.", zh: "先提交后确认因幂等而安全。" } },
        { id: "c", text: { en: "A second registration is created and the CHECK constraint stops the seat", zh: "创建第二条报名，CHECK 约束阻止占座" }, correct: false, why: { en: "The active-row check runs first.", zh: "活跃行检查先执行。" } },
        { id: "d", text: { en: "The entry is compensated and the seat released", zh: "消息被补偿，座位被释放" }, correct: false, why: { en: "ALREADY_ACTIVE never compensates.", zh: "ALREADY_ACTIVE 从不补偿。" } },
      ],
      hints: [{ en: "fulfill's first check.", zh: "fulfill 的第一个检查。" }],
      explanation: { en: "`commitBeforeAcknowledgeIsHarmlessOnRedelivery`.", zh: "`commitBeforeAcknowledgeIsHarmlessOnRedelivery`。" },
      testIds: ["GroupEventRegistrationRecoveryTests#commitBeforeAcknowledgeIsHarmlessOnRedelivery"],
    },
    {
      id: "q.m07.stage-states", category: "project", difficulty: "intermediate", format: "multi", lessonId: "m07-failure-at-every-stage",
      prompt: { en: "Which statements about registration states are correct? (Select all.)", zh: "关于报名状态，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "QUEUED is never stored as a row; it means admitted in Redis without an active PostgreSQL row", zh: "QUEUED 从不作为数据库行存储；它表示在 Redis 中已准入、PostgreSQL 中无活跃行" }, correct: true, why: { en: "It exists only in MyRegistrationStatusResponse.Status.", zh: "它只存在于 MyRegistrationStatusResponse.Status 中。" } },
        { id: "b", text: { en: "A 409 FULL on join leaves a FAILED row", zh: "报名时 409 FULL 会留下一行 FAILED" }, correct: false, why: { en: "Synchronous refusals store nothing.", zh: "同步拒绝不存储任何东西。" } },
        { id: "c", text: { en: "After a user cancels, the status endpoint reports NOT_REGISTERED", zh: "用户取消后，状态接口报告 NOT_REGISTERED" }, correct: true, why: { en: "CANCELLED is not active and the latest row is not FAILED.", zh: "CANCELLED 不是活跃状态，最新一行也不是 FAILED。" } },
        { id: "d", text: { en: "202 Accepted means a CONFIRMED row exists", zh: "202 Accepted 表示已有一条 CONFIRMED 行" }, correct: false, why: { en: "It means queued for processing.", zh: "它表示已排队等待处理。" } },
        { id: "e", text: { en: "FAILED rows carry a RegistrationFailureReason; EVENT_NOT_FOUND has no row", zh: "FAILED 行带有 RegistrationFailureReason；EVENT_NOT_FOUND 没有行" }, correct: true, why: { en: "Foreign key.", zh: "外键。" } },
      ],
      hints: [{ en: "API states vs persisted states.", zh: "API 状态 vs 持久化状态。" }],
      explanation: { en: "Keeping these apart is what makes stage-by-stage answers precise.", zh: "把这些区分开，才能让逐阶段的回答精确。" },
      refs: ["m04.registration-status", "m06.status-dto"],
      testIds: ["EventRegistrationGateTests#latestCancelledRegistrationIsNotReportedAsFailed"],
    },
    {
      id: "q.m07.stage-redis-loss", category: "troubleshooting", difficulty: "l5", format: "recovery", lessonId: "m07-failure-at-every-stage",
      prompt: { en: "Redis restarts without persistence during a sale. What is the correct description of the consequences?", zh: "抢票期间 Redis 在没有持久化的情况下重启。对后果的正确描述是什么？" },
      options: [
        { id: "a", text: { en: "The service rebuilds counters from PostgreSQL automatically and nothing is lost", zh: "服务自动从 PostgreSQL 重建计数器，什么都不丢" }, correct: false, why: { en: "No automatic rebuild exists.", zh: "不存在自动重建。" } },
        { id: "b", text: { en: "Queued admissions not yet fulfilled are lost (users see NOT_REGISTERED), joins return 503 SEAT_COUNTER_NOT_READY until an operator restores counters; meta is lazily reloaded", zh: "尚未履约的排队准入丢失（用户看到 NOT_REGISTERED），在运维恢复计数器之前报名返回 503 SEAT_COUNTER_NOT_READY；元数据会懒加载" }, correct: true, why: { en: "Documented in docs/deployment.md §5.", zh: "记录在 docs/deployment.md §5。" } },
        { id: "c", text: { en: "Confirmed registrations are lost", zh: "已确认的报名丢失" }, correct: false, why: { en: "They are in PostgreSQL.", zh: "它们在 PostgreSQL 中。" } },
      ],
      hints: [{ en: "What lives only in Redis?", zh: "什么只存在于 Redis 中？" }],
      explanation: { en: "That is why the demo and k8s manifests run Redis with appendonly yes, and why the docs call out the missing restore procedure.", zh: "这就是演示与 k8s 清单以 appendonly yes 运行 Redis 的原因，也是文档指出缺少恢复流程的原因。" },
    },
    {
      id: "q.m07.stage-pg-outage", category: "troubleshooting", difficulty: "l5", format: "predict", lessonId: "m07-failure-at-every-stage",
      prompt: { en: "PostgreSQL is completely down for 10 minutes while 30 users are QUEUED (max-attempts 5, min-idle 30 s). What happens to them?", zh: "30 名用户处于 QUEUED 时 PostgreSQL 完全宕机 10 分钟（max-attempts 5，min-idle 30 秒）。他们会怎样？" },
      options: [
        { id: "a", text: { en: "After ~5 minutes all 30 become FAILED/PROCESSING_FAILED", zh: "约 5 分钟后 30 人都变成 FAILED/PROCESSING_FAILED" }, correct: false, why: { en: "Writing FAILED also needs PostgreSQL; finalization fails and the entries stay pending.", zh: "写 FAILED 也需要 PostgreSQL；结束流程失败，消息保持 pending。" } },
        { id: "b", text: { en: "They stay pending (status QUEUED); when PostgreSQL returns, the next reclaim runs fulfill first and confirms them", zh: "他们保持 pending（状态 QUEUED）；PostgreSQL 恢复后，下一次认领先运行 fulfill 并确认他们" }, correct: true, why: { en: "`handle` always tries fulfill before checking attempts.", zh: "`handle` 总是在检查次数前先尝试 fulfill。" } },
        { id: "c", text: { en: "Their Redis seats are released immediately", zh: "他们的 Redis 座位立即被释放" }, correct: false, why: { en: "No compensation without a durable FAILED record.", zh: "没有持久的 FAILED 记录就不补偿。" } },
      ],
      hints: [{ en: "Read `handle` and `handleInfrastructureFailure` together.", zh: "把 `handle` 和 `handleInfrastructureFailure` 一起读。" }],
      explanation: { en: "PROCESSING_FAILED happens when fulfill keeps failing while PostgreSQL still accepts the FAILED write (or an intermittent failure).", zh: "当 fulfill 持续失败而 PostgreSQL 仍接受 FAILED 写入（或间歇性故障）时，才会出现 PROCESSING_FAILED。" },
      refs: ["m06.consumer-handle", "m06.consumer-infra"],
      testIds: ["GroupEventRegistrationRecoveryTests#exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten"],
    },
    {
      id: "q.m07.stage-interview", category: "system-design", difficulty: "l5", format: "open", lessonId: "m07-failure-at-every-stage",
      prompt: { en: "Interview: \"Pick any point in your registration flow. What happens if something crashes exactly there?\"", zh: "面试：“在你的报名流程中任选一点。如果恰好在那里崩溃会怎样？”" },
      hints: [{ en: "Use the 10-row table; name the durable item at each stage.", zh: "用那张 10 行的表；说出每个阶段的持久项。" }],
      explanation: { en: "The strongest answers generalise: every stage leaves nothing or a durable item plus an idempotent finisher — and they name the exceptions.", zh: "最强的回答会归纳：每个阶段要么什么都不留，要么留下持久项加幂等的收尾步骤——并说出例外。" },
      rubric: [
        { en: "Distinguishes accepted / QUEUED / CONFIRMED / FAILED / refused / cancelled", zh: "区分 accepted / QUEUED / CONFIRMED / FAILED / 被拒 / cancelled" },
        { en: "Before/after script: nothing vs atomic admission+entry; UNKNOWN + status + DUPLICATE", zh: "脚本前/后：无变化 vs 原子的准入+消息；UNKNOWN + 状态 + DUPLICATE" },
        { en: "Unread / pending entries: next poll / XCLAIM", zh: "未读 / pending 消息：下一次轮询 / XCLAIM" },
        { en: "Inside tx: rollback + retry; after commit before ack: ALREADY_ACTIVE; compensation: XACK token", zh: "事务内：回滚 + 重试；提交后确认前：ALREADY_ACTIVE；补偿：XACK 令牌" },
        { en: "Names the two documented operator-dependent gaps", zh: "说出两个已记录、依赖运维的缺口" },
      ],
      commonMistakes: [
        { en: "Claiming exactly-once", zh: "声称恰好一次" },
        { en: "Forgetting that a full DB outage keeps entries pending rather than failing them", zh: "忘了数据库完全宕机时消息保持 pending 而不是失败" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The rule is that every stage either changed nothing or left a durable item an idempotent step can finish from. Crash before the Lua script: nothing changed, 503 UNKNOWN, rejoin. After the script: the seat, membership and stream entry were written atomically, so the status says QUEUED and a retry is DUPLICATE. Entry unread: it's lag, the next poll gets it. Read but not processed: it's in the pending list and gets XCLAIMed. Inside the Postgres transaction: rollback and retry with backoff. After commit but before XACK: the redelivery is ALREADY_ACTIVE. During compensation: the FAILED row is idempotent and XACK makes the release happen once. The two gaps I'd name are a Redis release failing after a committed cancel, and Redis losing its data — both documented, both need an operator.\"\n\n**中文要点：** 每阶段“无变化或持久项 + 幂等收尾”；逐阶段说明；点名两个缺口。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 规则是：每个阶段要么什么都没改变，要么留下一个持久项，可由幂等步骤据此完成。Lua 脚本前崩溃：无变化，503 UNKNOWN，重新报名。脚本后：座位、成员资格与 Stream 消息原子写入，状态为 QUEUED，重试为 DUPLICATE。消息未读：只是积压，下一次轮询会读到。已读未处理：在 pending 列表中，会被 XCLAIM。Postgres 事务中：回滚并按退避重试。提交后确认前：重新投递为 ALREADY_ACTIVE。补偿中：FAILED 行幂等，XACK 让释放只发生一次。我会点名的两个缺口：已提交取消后 Redis 释放失败，以及 Redis 数据丢失——都有记录，都需要运维人员。",
      },
      followUps: [
        { en: "Which of these did you actually test with real infrastructure?", zh: "其中哪些你真正用真实基础设施测试过？" },
        { en: "How would you close the Redis data-loss gap?", zh: "你会如何弥补 Redis 数据丢失这个缺口？" },
      ],
      refs: ["m06.consumer-doc", "core.fulfill", "m05.release-ack-lua"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m07.invariants", topic: "system-design", front: { en: "The four registration invariants?", zh: "报名的四条不变量？" }, back: { en: "No overselling; ≤ 1 active registration per (event, subject); every admission ends in exactly one recorded outcome; a seat returns exactly once.", zh: "不超卖；每个 (活动, subject) 至多 1 条活跃报名；每次准入恰好一个记录在案的结局；座位恰好归还一次。" } },
    { id: "fc.m07.unique-index", topic: "database", front: { en: "What prevents duplicate active registrations?", zh: "什么防止重复的活跃报名？" }, back: { en: "The partial unique index idx_event_registrations ON (event_id, participant_subject) WHERE status IN (CONFIRMED, PENDING, WAITLISTED, REVIEW).", zh: "部分唯一索引 idx_event_registrations ON (event_id, participant_subject) WHERE status IN (CONFIRMED, PENDING, WAITLISTED, REVIEW)。" }, ref: "m04.v2-registrations" },
    { id: "fc.m07.not-admitted", topic: "redis-streams", front: { en: "What is Fulfillment.NOT_ADMITTED?", zh: "Fulfillment.NOT_ADMITTED 是什么？" }, back: { en: "The entry's subject is no longer in the admitted set (cancelled or compensated): nothing is written, the entry is acknowledged.", zh: "消息的 subject 已不在已准入集合中（已取消或已补偿）：不写任何东西，确认该消息。" }, ref: "core.fulfill" },
    { id: "fc.m07.outcome", topic: "project", front: { en: "outcome UNKNOWN vs NOT_EXECUTED?", zh: "outcome UNKNOWN 与 NOT_EXECUTED？" }, back: { en: "UNKNOWN: join hit a Redis timeout/connection failure — the script may have run. NOT_EXECUTED: SEAT_COUNTER_NOT_READY — refused before any write. Both 503 + Retry-After: 2.", zh: "UNKNOWN：报名遇到 Redis 超时/连接失败——脚本可能已执行。NOT_EXECUTED：SEAT_COUNTER_NOT_READY——在任何写入前拒绝。两者都是 503 + Retry-After: 2。" }, ref: "m07.admission-outcome" },
    { id: "fc.m07.permanent", topic: "redis-streams", front: { en: "Which fulfill exceptions are permanent?", zh: "fulfill 的哪些异常是永久的？" }, back: { en: "EventRegistrationException (CANCELLED/NOT_OPEN/CLOSED/FULL) and EventNotFoundException. Everything else is infrastructure and retried.", zh: "EventRegistrationException（CANCELLED/NOT_OPEN/CLOSED/FULL）和 EventNotFoundException。其他一切都是基础设施错误，会被重试。" }, ref: "m06.consumer-resolve" },
    { id: "fc.m07.reasons", topic: "project", front: { en: "The six RegistrationFailureReason values?", zh: "RegistrationFailureReason 的六个值？" }, back: { en: "CANCELLED, NOT_OPEN, CLOSED, FULL, EVENT_NOT_FOUND, PROCESSING_FAILED.", zh: "CANCELLED、NOT_OPEN、CLOSED、FULL、EVENT_NOT_FOUND、PROCESSING_FAILED。" }, ref: "m07.failure-reason" },
    { id: "fc.m07.cancel-queued", topic: "project", front: { en: "What does cancelling a QUEUED admission do?", zh: "取消 QUEUED 准入会怎样？" }, back: { en: "Nothing (204). The admission completes; the user can cancel once CONFIRMED.", zh: "什么都不做（204）。准入会完成；用户在 CONFIRMED 后可以取消。" }, ref: "m04.reg-cancel" },
    { id: "fc.m07.no-reconciler", topic: "system-design", front: { en: "Is there a reconciler that repairs Redis counters?", zh: "有修复 Redis 计数器的对账程序吗？" }, back: { en: "No (decision D8): rebuilding from PostgreSQL would ignore in-flight admissions. Repairs are pending recovery, lazy meta reload, meta refresh, and manual guarded release.", zh: "没有（决定 D8）：从 PostgreSQL 重建会忽略在途准入。修复手段是 pending 恢复、元数据懒加载、元数据刷新与手动受保护释放。" } },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m07-invariant", en: "Invariant", zh: "不变量", definition: { en: "A condition that must hold in every reachable state of the system, regardless of concurrency, retries or failures.", zh: "无论并发、重试或故障，系统在每个可达状态下都必须成立的条件。" }, projectExample: { en: "CONFIRMED registrations ≤ capacity; at most one active registration per (event, subject).", zh: "CONFIRMED 报名 ≤ 容量；每个 (活动, subject) 至多一条活跃报名。" }, pronunciation: "in-VAIR-ee-unt", lessonIds: ["m07-invariants-idempotency", "m07-fulfillment-transaction"] },
    { id: "g.m07-compensation", en: "Compensation (compensating action)", zh: "补偿（补偿动作）", definition: { en: "A new forward action that semantically undoes an earlier step in another system when no shared transaction exists.", zh: "在没有共享事务时，从语义上撤销另一系统中先前步骤的新前向动作。" }, projectExample: { en: "release-and-ack-group-event.lua returns a Redis seat after PostgreSQL refused the admission.", zh: "PostgreSQL 拒绝准入后，release-and-ack-group-event.lua 归还 Redis 座位。" }, lessonIds: ["m07-compensation", "m07-cancellation-release"] },
    { id: "g.m07-reconciliation", en: "Reconciliation", zh: "对账", definition: { en: "A process that compares two stores and repairs differences after the fact.", zh: "事后比较两个存储并修复差异的过程。" }, projectExample: { en: "Not implemented as a job (D8); only pending recovery and meta repair exist.", zh: "未作为任务实现（D8）；只有 pending 恢复与元数据修复。" }, lessonIds: ["m07-compensation"] },
    { id: "g.m07-unknown-outcome", en: "Unknown outcome", zh: "未知结果", definition: { en: "A request whose effect cannot be determined by the caller because the reply was lost or timed out after the command may have executed.", zh: "调用方无法确定其效果的请求：命令可能已执行，但回复丢失或超时。" }, projectExample: { en: "503 REDIS_ADMISSION_UNAVAILABLE with outcome UNKNOWN.", zh: "503 REDIS_ADMISSION_UNAVAILABLE，outcome 为 UNKNOWN。" }, lessonIds: ["m07-unknown-outcomes", "m07-failure-at-every-stage"] },
    { id: "g.m07-permanent-failure", en: "Permanent vs transient failure", zh: "永久失败与暂时失败", definition: { en: "Permanent failures will not change on retry (business rules); transient ones may succeed later (infrastructure).", zh: "永久失败重试也不会改变（业务规则）；暂时失败之后可能成功（基础设施）。" }, projectExample: { en: "EventRegistrationException = permanent; DataAccessResourceFailureException = transient.", zh: "EventRegistrationException = 永久；DataAccessResourceFailureException = 暂时。" }, lessonIds: ["m07-retry-classification"] },
    { id: "g.m07-durable-failure", en: "Durable failure record", zh: "持久的失败记录", definition: { en: "A persisted, machine-readable record that an attempt ended in failure and why, written before any side effect is undone.", zh: "一条持久化、机器可读的记录，说明某次尝试以失败结束及其原因，在撤销任何副作用之前写入。" }, projectExample: { en: "event_registrations row with status FAILED and failure_reason (V3).", zh: "状态为 FAILED 且带 failure_reason 的 event_registrations 行（V3）。" }, lessonIds: ["m07-retry-classification", "m07-failure-at-every-stage"] },
  ],
}

export default bundle
