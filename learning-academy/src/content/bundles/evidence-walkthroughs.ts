import type { ContentBundle, L, TestWalkthrough } from "../schema"

/**
 * Evidence: Test Case Academy walkthroughs (cross-cutting).
 * Every walkthrough was written after reading the test source and its support classes
 * (AbstractIntegrationTest, AbstractReadCacheTest, ReadCacheStack, AbstractKafkaTest, AbstractCdcKafkaTest,
 * RegistrationStreamTestSupport, TestHalterConfig) and the production code it exercises.
 */
const l = (en: string, zh: string): L => ({ en, zh })

const ACT = "cd Project/Backend && mvn -pl activity-service test -Dtest="
const NOTIF = "cd Project/Backend && mvn -pl notification-service test -Dtest="

const walkthroughs: TestWalkthrough[] = [
  // ------------------------------------------------------------------ 1. concurrent registration
  {
    id: "wt.reg-200-users-two-consumers",
    testId: "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
    kind: "concurrency",
    guarantee: l(
      "With 200 users joining a 10-seat event **while two stream consumers are fulfilling at the same time**, exactly 10 registrations are confirmed, `seats_taken` is 10, Redis has 0 seats left and 10 admitted users, and nothing is left pending.",
      "当 200 个用户同时报名一个 10 座活动，**并且两个 Stream 消费者同时在履约（fulfillment）**时，恰好 10 条报名被确认，`seats_taken` 为 10，Redis 剩余座位为 0、已准入用户为 10，且没有任何消息停留在 pending。"
    ),
    withoutImplementation: l(
      "Without the atomic Lua admission, more than 10 joins could be QUEUED; without the conditional `tryReserveSeat` UPDATE and the unique index, two consumers handling overlapping entries could each insert and confirm, so PostgreSQL could hold more CONFIRMED rows than capacity.",
      "如果没有原子的 Lua 准入，QUEUED 的请求可能超过 10 个；如果没有条件更新 `tryReserveSeat` 和唯一索引，两个消费者处理重叠的消息时可能各自插入并确认，PostgreSQL 中 CONFIRMED 行数就可能超过容量。"
    ),
    whyNecessary: l(
      "The exemplar `twoHundredUsersCompeteForTenSeats` proves the Redis script alone. This test proves the **whole pipeline** — HTTP-level service call, Lua admission, stream, two concurrent consumers, PostgreSQL transaction — keeps the capacity invariant end to end. Two consumers in one test is the closest a unit-level suite gets to two application instances.",
      "示例测试 `twoHundredUsersCompeteForTenSeats` 只证明 Redis 脚本本身。本测试证明**整条管道**——服务调用、Lua 准入、Stream、两个并发消费者、PostgreSQL 事务——端到端保持容量不变式。一个测试里放两个消费者，是测试套件里最接近“两个应用实例”的做法。"
    ),
    realDeps: l(
      "Real PostgreSQL and Redis (Testcontainers via `AbstractIntegrationTest`), the real `EventRegistrationService.join`, the real `GroupEventRegistrationConsumer` (a second instance built with the same constructor), the real `RegistrationFulfillmentService`.",
      "真实 PostgreSQL 与 Redis（通过 `AbstractIntegrationTest` 使用 Testcontainers）、真实的 `EventRegistrationService.join`、真实的 `GroupEventRegistrationConsumer`（第二个实例用同样的构造函数创建）、真实的 `RegistrationFulfillmentService`。"
    ),
    mockedDeps: l(
      "Only `JwtDecoder` and `TrailCatalogClient` (the trail always exists). The scheduled poller is disabled (`activity.registration.poller.enabled=false`); the test drives `pollOnce()` itself.",
      "只 Mock 了 `JwtDecoder` 和 `TrailCatalogClient`（路线总是存在）。定时轮询器被关闭（`activity.registration.poller.enabled=false`），由测试自己调用 `pollOnce()`。"
    ),
    dataSetup: l(
      "`@BeforeEach` deletes registrations and events and recreates the stream group. `newEvent(10)` creates an OPEN event with 10 seats through `GroupEventService.create`, which also loads the Redis counter and meta hash.",
      "`@BeforeEach` 删除报名和活动，并重建 Stream 消费组。`newEvent(10)` 通过 `GroupEventService.create` 创建一个 10 座、OPEN 状态的活动，同时写入 Redis 计数器和元数据 Hash。"
    ),
    concurrencyControl: l(
      "A 2-thread pool runs two consumers in a loop (`while (joining.get() || pending() > 0) pollOnce()`). The helper `concurrently(...)` submits 200 join callables that all wait on one `CountDownLatch` gate, then releases them together.",
      "一个 2 线程的线程池循环运行两个消费者（`while (joining.get() || pending() > 0) pollOnce()`）。辅助方法 `concurrently(...)` 提交 200 个报名任务，它们都在同一个 `CountDownLatch` 起跑门上等待，然后一起放行。"
    ),
    operation: l(
      "200 distinct users call `registrationService.join(eventId, user)` at once; each outcome is `QUEUED` or the rejection reason. After the joins, the consumers drain the stream and stop; one final `pollOnce()` runs.",
      "200 个不同用户同时调用 `registrationService.join(eventId, user)`；每个结果是 `QUEUED` 或拒绝原因。报名结束后消费者把 Stream 消费完并停止，最后再执行一次 `pollOnce()`。"
    ),
    assertions: l(
      "10 `QUEUED` and 190 `FULL`; 10 CONFIRMED rows; `seats_taken = 10`; 0 non-CONFIRMED rows; Redis remaining 0; admitted set size 10; pending 0.",
      "10 个 `QUEUED`、190 个 `FULL`；10 条 CONFIRMED 行；`seats_taken = 10`；0 条非 CONFIRMED 行；Redis 剩余 0；已准入集合大小 10；pending 为 0。"
    ),
    whyAssertionsProve: l(
      "The assertions cross-check three stores: Redis (counter + set), PostgreSQL (rows + `seats_taken`) and the stream (pending). Agreement between all of them is the convergence invariant; `0 non-CONFIRMED` proves no admitted user ended FAILED (no lost seat), and `pending 0` proves no entry was stranded between the two consumers.",
      "断言交叉检查了三个存储：Redis（计数器 + 集合）、PostgreSQL（行 + `seats_taken`）和 Stream（pending）。三者一致就是收敛不变式；`0 条非 CONFIRMED` 证明没有被准入的用户以 FAILED 结束（没有丢座位），`pending 0` 证明没有消息卡在两个消费者之间。"
    ),
    wouldFailIf: l(
      "The admission were split into GET/DECR, `tryReserveSeat` lost its `seats_taken < capacity` guard, a consumer acknowledged before committing, or a duplicate delivery could confirm twice.",
      "准入被拆成 GET/DECR、`tryReserveSeat` 丢掉 `seats_taken < capacity` 条件、消费者在提交前就确认（ACK），或重复投递能确认两次。"
    ),
    doesNotProve: l(
      "Behaviour across real separate JVMs or hosts, under Redis or PostgreSQL failure, or at production concurrency. Thread scheduling on one machine does not enumerate every interleaving; the safety argument rests on Lua atomicity and the conditional UPDATE.",
      "不能证明跨真实独立 JVM 或主机的行为、Redis 或 PostgreSQL 故障时的行为，也不能代表生产级并发。单机上的线程调度不能穷举所有交错；安全性的论证依赖 Lua 原子性和条件更新。"
    ),
    run: ACT + "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
    interviewAngle: l(
      "\"How do you prove no overselling end to end?\" — Name the two guards (Redis Lua admission as the fast gate, PostgreSQL conditional UPDATE as the authoritative gate), then this test as evidence that both stay consistent with two consumers racing.",
      "“你如何端到端证明不会超卖？”——先说两道防线（Redis Lua 准入是快速闸门，PostgreSQL 条件更新是权威闸门），再用这个测试作为证据：两个消费者竞争时两者仍保持一致。"
    ),
    steps: [
      { label: l("Arrange", "准备（Arrange）"), detail: l("Create a 10-seat event; start two consumer threads that poll until joining stops and pending is 0.", "创建 10 座活动；启动两个消费者线程，循环轮询直到报名停止且 pending 为 0。"), expectedState: l("Redis seats = 10, stream empty", "Redis 座位 = 10，Stream 为空") },
      { label: l("Act: burst", "执行：突发"), detail: l("Release 200 joins through one latch.", "通过一个 latch 同时放行 200 个报名。"), expectedState: l("10 admitted, 190 FULL, 10 stream entries", "10 个准入、190 个 FULL、10 条 Stream 消息") },
      { label: l("Drain", "消费完"), detail: l("Consumers fulfil the 10 entries concurrently; each runs `fulfill` (insert PENDING, `tryReserveSeat`, confirm, commit) then XACK.", "消费者并发履约 10 条消息；每条执行 `fulfill`（插入 PENDING、`tryReserveSeat`、确认、提交），然后 XACK。"), expectedState: l("10 CONFIRMED, seats_taken 10", "10 条 CONFIRMED，seats_taken 10") },
      { label: l("Assert all stores", "断言所有存储"), detail: l("Compare Redis, PostgreSQL and stream state.", "对比 Redis、PostgreSQL 与 Stream 状态。"), expectedState: l("remaining 0, |admitted| 10, pending 0", "剩余 0，|admitted| 10，pending 0") },
    ],
    predict: {
      question: l("Two consumers might read overlapping entries. Can `seats_taken` end at 11?", "两个消费者可能读到重叠的消息。`seats_taken` 可能变成 11 吗？"),
      answer: l("No. Each entry is delivered to one consumer in the group, a duplicate is caught by the active-registration check and the partial unique index, and `tryReserveSeat` refuses when `seats_taken >= capacity`. The test asserts exactly 10.", "不会。消费组中每条消息只投递给一个消费者；重复消息会被活跃报名检查和部分唯一索引拦住；`tryReserveSeat` 在 `seats_taken >= capacity` 时拒绝。测试断言恰好为 10。"),
    },
    productionRefs: ["ev.admit-lua", "ev.fulfill", "ev.try-reserve-seat"],
    prereqLessons: ["m05-lua-admission", "m07-fulfillment-transaction"],
  },

  // ------------------------------------------------------------------ 2. duplicate registration
  {
    id: "wt.reg-same-user-twenty",
    testId: "GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration",
    kind: "concurrency",
    guarantee: l(
      "Twenty simultaneous joins by the **same** user, while a consumer is polling, create exactly one active registration and take exactly one seat in both Redis and PostgreSQL.",
      "同一个用户同时发出 20 次报名、且消费者正在轮询时，只会产生一条活跃报名，并且在 Redis 和 PostgreSQL 中都只占用一个座位。"
    ),
    withoutImplementation: l(
      "Without the `SISMEMBER` check at the top of the admission script, each of the 20 calls would decrement the counter (20 seats gone for one person). Without the active-registration check and partial unique index, redelivered entries could insert several rows.",
      "如果准入脚本开头没有 `SISMEMBER` 检查，20 次调用都会扣减计数器（一个人占掉 20 个座位）。如果没有活跃报名检查和部分唯一索引，重复投递的消息可能插入多行。"
    ),
    whyNecessary: l(
      "Double-clicks, client retries after timeouts and mobile reconnects are normal. Idempotency must hold **under concurrency**, not only for sequential repeats, because the duplicate calls overlap in Redis and in the consumer.",
      "双击、超时后的客户端重试、移动端重连都很常见。幂等性（Idempotency）必须在**并发**下成立，而不仅是顺序重复时成立，因为重复调用会在 Redis 和消费者中重叠。"
    ),
    realDeps: l("Real Redis, PostgreSQL, admission script, consumer and fulfillment service (Testcontainers).", "真实的 Redis、PostgreSQL、准入脚本、消费者和履约服务（Testcontainers）。"),
    mockedDeps: l("`JwtDecoder`, `TrailCatalogClient`. No mock on the registration path.", "`JwtDecoder`、`TrailCatalogClient`。报名路径上没有 Mock。"),
    dataSetup: l("A 10-seat OPEN event; stream group recreated.", "一个 10 座 OPEN 活动；重建 Stream 消费组。"),
    concurrencyControl: l("A single-thread executor polls continuously; 20 join callables are released by the `concurrently` latch helper.", "一个单线程执行器持续轮询；20 个报名任务由 `concurrently` latch 辅助方法同时放行。"),
    operation: l("20 concurrent `join(eventId, \"user-a\")` calls, then a final `pollOnce()`.", "20 次并发的 `join(eventId, \"user-a\")` 调用，然后最后执行一次 `pollOnce()`。"),
    assertions: l("1 row with an active status (CONFIRMED, PENDING, WAITLISTED or REVIEW); `seats_taken = 1`; Redis remaining 9; admitted set size 1; pending 0.", "活跃状态（CONFIRMED、PENDING、WAITLISTED 或 REVIEW）的行恰好 1 条；`seats_taken = 1`；Redis 剩余 9；已准入集合大小 1；pending 为 0。"),
    whyAssertionsProve: l("Counting active rows across all active statuses (not just CONFIRMED) catches a duplicate that is stuck PENDING. Remaining 9 proves the counter moved once; set size 1 proves the subject is the idempotency key.", "统计所有活跃状态的行（不只 CONFIRMED）可以发现卡在 PENDING 的重复行。剩余 9 证明计数器只动了一次；集合大小 1 证明 subject 就是幂等键。"),
    wouldFailIf: l("The DUPLICATE branch moved below the counter check, or fulfillment skipped the `ALREADY_ACTIVE` check and the unique index were dropped.", "DUPLICATE 分支被移到计数器检查之后，或履约跳过 `ALREADY_ACTIVE` 检查且唯一索引被删除。"),
    doesNotProve: l("What the HTTP layer answers (202 vs 200) — that is covered by controller tests and lab S03. Nor duplicates from different accounts of the same person (identity is the token subject).", "不能证明 HTTP 层返回什么（202 还是 200）——那由 Controller 测试和实验 S03 覆盖。也不能处理同一个人用不同账号的情况（身份就是令牌 subject）。"),
    run: ACT + "GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration",
    interviewAngle: l("\"How is your registration idempotent?\" — Two layers: SISMEMBER in the atomic script (no second seat) and the partial unique index plus `ALREADY_ACTIVE` check in fulfillment (no second row).", "“你的报名如何做到幂等？”——两层：原子脚本中的 SISMEMBER（不会占第二个座位），以及履约中的部分唯一索引加 `ALREADY_ACTIVE` 检查（不会有第二行）。"),
    steps: [
      { label: l("Arrange", "准备"), detail: l("10-seat event, consumer thread polling.", "10 座活动，消费者线程在轮询。") },
      { label: l("Act", "执行"), detail: l("20 joins of user-a released together.", "同时放行 user-a 的 20 次报名。"), expectedState: l("1 ADMITTED, 19 DUPLICATE; 1 stream entry", "1 次 ADMITTED、19 次 DUPLICATE；1 条 Stream 消息") },
      { label: l("Fulfil", "履约"), detail: l("Consumer confirms the single entry.", "消费者确认这一条消息。"), expectedState: l("1 CONFIRMED row", "1 条 CONFIRMED 行") },
      { label: l("Assert", "断言"), detail: l("Rows, seats, set size, pending.", "行数、座位、集合大小、pending。"), expectedState: l("remaining 9, seats_taken 1", "剩余 9，seats_taken 1") },
    ],
    predict: {
      question: l("How many stream entries does the burst produce?", "这次突发会产生多少条 Stream 消息？"),
      answer: l("One. Only the ADMITTED branch runs XADD; the 19 DUPLICATE answers change no state at all.", "一条。只有 ADMITTED 分支执行 XADD；19 次 DUPLICATE 不改变任何状态。"),
    },
    productionRefs: ["ev.admit-lua", "ev.fulfill"],
    prereqLessons: ["m05-lua-admission", "m07-invariants-idempotency"],
  },

  // ------------------------------------------------------------------ 3. transaction rollback
  {
    id: "wt.outbox-rollback-branch",
    testId: "DomainOutboxIntegrationTests#theRollbackBranchWritesNothing",
    kind: "integration",
    guarantee: l(
      "When fulfillment cannot reserve a seat in PostgreSQL, the transaction rolls back completely: **no registration row and no domain outbox row** are left behind, and the outbox insert-failure counter does not move.",
      "当履约无法在 PostgreSQL 中预留座位时，事务完全回滚：**既不留下报名行，也不留下领域 Outbox 行**，Outbox 插入失败计数器也不变化。"
    ),
    withoutImplementation: l(
      "If the outbox row were written outside the transaction, or before `tryReserveSeat` decided, a `RegistrationConfirmed` event could be published for a registration that never committed (a phantom confirmation).",
      "如果 Outbox 行写在事务之外，或者在 `tryReserveSeat` 决定之前就写入，就可能为一条从未提交的报名发布 `RegistrationConfirmed` 事件（幽灵确认）。"
    ),
    whyNecessary: l("The outbox pattern is only correct if the event and the state change share one commit. This test checks the negative branch, which is where a refactor most easily breaks atomicity.", "Outbox 模式只有在事件与状态变更共享同一次提交时才正确。本测试检查失败分支，这是重构时最容易破坏原子性的地方。"),
    realDeps: l("Real PostgreSQL (with Flyway migrations incl. `registration_domain_outbox`) and Redis; domain outbox enabled by `@TestPropertySource(activity.events.domain-outbox.enabled=true)`.", "真实 PostgreSQL（含 `registration_domain_outbox` 的 Flyway 迁移）和 Redis；通过 `@TestPropertySource(activity.events.domain-outbox.enabled=true)` 打开领域 Outbox。"),
    mockedDeps: l("`JwtDecoder`, `TrailCatalogClient`. No Kafka: the test checks the table, not delivery.", "`JwtDecoder`、`TrailCatalogClient`。没有 Kafka：测试检查的是表，而不是投递。"),
    dataSetup: l("Admit user-a in Redis directly (`seatStore.admit`), then force PostgreSQL to full with `UPDATE group_events SET seats_taken = capacity` — Redis and PostgreSQL deliberately disagree.", "直接在 Redis 中准入 user-a（`seatStore.admit`），然后用 `UPDATE group_events SET seats_taken = capacity` 强制 PostgreSQL 已满——故意让 Redis 与 PostgreSQL 不一致。"),
    operation: l("Call `fulfillment.fulfill(eventId, \"user-a\")` directly.", "直接调用 `fulfillment.fulfill(eventId, \"user-a\")`。"),
    assertions: l("It throws `EventRegistrationException`; `registration_domain_outbox` has 0 rows; `event_registrations` has 0 rows; `otc.events.outbox.insert.failures` unchanged.", "抛出 `EventRegistrationException`；`registration_domain_outbox` 为 0 行；`event_registrations` 为 0 行；`otc.events.outbox.insert.failures` 不变。"),
    whyAssertionsProve: l("0 registration rows proves `status.setRollbackOnly()` undid the PENDING insert; 0 outbox rows proves `recordConfirmed` is only reached on the success branch; the unchanged failure counter proves nothing was attempted and swallowed.", "0 条报名行证明 `status.setRollbackOnly()` 撤销了 PENDING 插入；0 条 Outbox 行证明只有成功分支才会调用 `recordConfirmed`；失败计数器不变证明没有“尝试后被吞掉”的写入。"),
    wouldFailIf: l("`recordConfirmed` moved above the `tryReserveSeat` check, the PENDING row were saved in a separate transaction, or the outbox writer used `REQUIRES_NEW`.", "`recordConfirmed` 被移到 `tryReserveSeat` 判断之前、PENDING 行在独立事务中保存，或 Outbox 写入器使用 `REQUIRES_NEW`。"),
    doesNotProve: l("That Debezium never publishes a rolled-back change — that is lab E02 (`20261201-114042-e02-ece0`: 0 outbox rows, 0 Kafka records for the rolled-back change). Nor anything about Redis compensation, which the consumer does afterwards.", "不能证明 Debezium 绝不发布回滚的变更——那是实验 E02（`20261201-114042-e02-ece0`：回滚变更的 Outbox 行 0、Kafka 记录 0）。也不涉及之后由消费者完成的 Redis 补偿。"),
    run: ACT + "DomainOutboxIntegrationTests#theRollbackBranchWritesNothing",
    interviewAngle: l("\"What happens to the event if the transaction rolls back?\" — It disappears with the transaction because it is a row in the same transaction; then point to E02 as runtime evidence.", "“如果事务回滚，事件会怎样？”——它随事务一起消失，因为它是同一事务中的一行；再引用 E02 作为运行时证据。"),
    steps: [
      { label: l("Arrange the disagreement", "制造不一致"), detail: l("Redis admits user-a; PostgreSQL is marked full.", "Redis 准入 user-a；PostgreSQL 被标记为已满。"), expectedState: l("Redis: admitted; PG: seats_taken = capacity", "Redis：已准入；PG：seats_taken = capacity") },
      { label: l("Act", "执行"), detail: l("`fulfill` inserts PENDING, `tryReserveSeat` returns 0, the template is marked rollback-only.", "`fulfill` 插入 PENDING，`tryReserveSeat` 返回 0，事务模板被标记为 rollback-only。") },
      { label: l("Classify", "分类"), detail: l("After rollback, `fulfill` reads the event and throws FULL.", "回滚后，`fulfill` 读取活动并抛出 FULL。"), expectedState: l("exception, nothing committed", "抛出异常，没有任何提交") },
      { label: l("Assert", "断言"), detail: l("Both tables empty, failure counter unchanged.", "两张表都为空，失败计数器不变。") },
    ],
    predict: {
      question: l("The PENDING row was flushed (`saveAndFlush`) before the UPDATE. Is it in the table after the call?", "PENDING 行在 UPDATE 之前已经 `saveAndFlush`。调用结束后它还在表里吗？"),
      answer: l("No. Flush sends SQL inside the open transaction; rollback-only discards it at the end. Flushed is not committed.", "不在。flush 只是在未提交的事务中发送 SQL；rollback-only 会在结束时丢弃它。已 flush 不等于已提交。"),
    },
    productionRefs: ["ev.fulfill", "ev.domain-outbox-recorder"],
    prereqLessons: ["m04-transactions-in-spring", "m13-domain-outbox"],
  },

  // ------------------------------------------------------------------ 4. capacity enforcement
  {
    id: "wt.capacity-full-at-fulfillment",
    testId: "GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated",
    kind: "fault-injection",
    guarantee: l(
      "PostgreSQL is the authoritative capacity gate: if Redis admitted a user but PostgreSQL is already full, the registration ends **FAILED with reason FULL**, the Redis seat is returned, the user leaves the admitted set and the entry is acknowledged.",
      "PostgreSQL 是权威的容量闸门：如果 Redis 已准入某用户而 PostgreSQL 已满，报名以 **FAILED（原因 FULL）**结束，Redis 座位被归还，用户移出已准入集合，消息被确认。"
    ),
    withoutImplementation: l("If fulfillment trusted Redis and inserted CONFIRMED unconditionally, a drifted counter (manual correction, restored snapshot) would oversell. If it failed without compensating, the Redis seat would leak forever.", "如果履约信任 Redis 并无条件插入 CONFIRMED，计数器漂移（人工修正、快照恢复）就会导致超卖。如果失败时不补偿，Redis 座位会永久泄漏。"),
    whyNecessary: l("Redis is a fast admission filter, not the source of truth. This test injects exactly the drift the design worries about and checks both the business answer and the inventory repair.", "Redis 是快速准入过滤器，而不是事实来源。本测试注入的正是设计所担心的漂移，并同时检查业务结果和库存修复。"),
    realDeps: l("Real Redis, PostgreSQL, consumer, `release-and-ack-group-event.lua`.", "真实 Redis、PostgreSQL、消费者、`release-and-ack-group-event.lua`。"),
    mockedDeps: l("`RegistrationFulfillmentService` is a `@MockitoSpyBean` in this class but uses its real methods here; plus `JwtDecoder` and `TrailCatalogClient`.", "本类中 `RegistrationFulfillmentService` 是 `@MockitoSpyBean`，但本测试调用真实方法；另外 Mock 了 `JwtDecoder` 和 `TrailCatalogClient`。"),
    dataSetup: l("Event with capacity 12; user-a joins (Redis 11 left); then `UPDATE group_events SET seats_taken = capacity`.", "容量 12 的活动；user-a 报名（Redis 剩 11）；然后执行 `UPDATE group_events SET seats_taken = capacity`。"),
    operation: l("One `consumer.pollOnce()`.", "执行一次 `consumer.pollOnce()`。"),
    assertions: l("Failure reason of user-a is `FULL`; `assertSettled(event, 12, 0)`: Redis remaining 12, admitted set 0, pending 0.", "user-a 的失败原因是 `FULL`；`assertSettled(event, 12, 0)`：Redis 剩余 12、已准入集合 0、pending 0。"),
    whyAssertionsProve: l("Remaining back to 12 proves the compensation ran once; admitted 0 proves SREM ran; pending 0 proves the XACK happened in the same Lua call, so no redelivery can release again.", "剩余回到 12 证明补偿只执行了一次；已准入 0 证明执行了 SREM；pending 0 证明 XACK 在同一个 Lua 调用中完成，因此重复投递不会再次释放。"),
    wouldFailIf: l("`tryReserveSeat` lost its `seats_taken < capacity` condition, `fail()` skipped `releaseAndAcknowledge`, or the reason mapping changed.", "`tryReserveSeat` 丢掉 `seats_taken < capacity` 条件、`fail()` 跳过 `releaseAndAcknowledge`，或原因映射被改变。"),
    doesNotProve: l("How the drift happened or how to detect it in production (dashboard 01 panel \"Events: seats_taken != CONFIRMED\" and the lab invariants do that).", "不能说明漂移如何发生，也不能说明生产中如何发现（仪表盘 01 的 \"Events: seats_taken != CONFIRMED\" 面板和实验不变式负责这一点）。"),
    run: ACT + "GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated",
    interviewAngle: l("\"Why keep a database check if Redis already counts seats?\" — Redis can drift or be restored; the conditional UPDATE is the invariant, Redis is an optimization. This test proves the system self-corrects.", "“Redis 已经在计数，为什么还要数据库检查？”——Redis 可能漂移或被恢复；条件更新才是不变式，Redis 只是优化。本测试证明系统能自我纠正。"),
    steps: [
      { label: l("Admit", "准入"), detail: l("user-a joins; Redis 11 left; one stream entry.", "user-a 报名；Redis 剩 11；一条 Stream 消息。") },
      { label: l("Inject drift", "注入漂移"), detail: l("PostgreSQL forced full.", "强制 PostgreSQL 已满。"), expectedState: l("Redis thinks 11 free, PG thinks 0 free", "Redis 认为剩 11，PG 认为剩 0") },
      { label: l("Fulfil", "履约"), detail: l("`tryReserveSeat` returns 0 → FULL → `fail()` → `recordFailure` → `releaseAndAcknowledge`.", "`tryReserveSeat` 返回 0 → FULL → `fail()` → `recordFailure` → `releaseAndAcknowledge`。") },
      { label: l("Assert settled", "断言已结算"), detail: l("Reason FULL, remaining 12, admitted 0, pending 0.", "原因 FULL，剩余 12，已准入 0，pending 0。") },
    ],
    predict: {
      question: l("After the poll, how many seats does Redis report?", "轮询后 Redis 显示多少座位？"),
      answer: l("12 — the admission's seat is returned by the release-and-ack script.", "12——准入占用的座位被 release-and-ack 脚本归还。"),
    },
    productionRefs: ["ev.try-reserve-seat", "ev.consumer-fail", "ev.release-and-ack-lua"],
    prereqLessons: ["m04-read-then-update", "m07-compensation"],
  },

  // ------------------------------------------------------------------ 5. Redis admission, unknown outcome
  {
    id: "wt.admission-unknown-outcome-retry",
    testId: "GroupEventAmbiguousAdmissionTests#retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits",
    kind: "fault-injection",
    guarantee: l(
      "If the admission script **ran in Redis but the client timed out** (HTTP 503 with an unknown outcome), blind retries are safe: they answer 202 QUEUED, the user holds exactly one seat and one stream entry, and after fulfillment the retry answers 200 CONFIRMED.",
      "如果准入脚本**已在 Redis 中执行、但客户端超时**（HTTP 503，结果未知），盲目重试也是安全的：重试返回 202 QUEUED，用户只占一个座位、只有一条 Stream 消息，履约后重试返回 200 CONFIRMED。"
    ),
    withoutImplementation: l("A non-idempotent admission would treat the retry as a new admission and take a second seat; a service that mapped the timeout to 'failed' would mislead the user into thinking they are not registered.", "非幂等的准入会把重试当作新准入，占第二个座位；把超时映射成“失败”的服务会误导用户以为自己没报上。"),
    whyNecessary: l("Timeouts are not failures: the command may have executed. This is the classic unknown-outcome window of any remote write; only a test that executes the real command and then throws reproduces it deterministically.", "超时不等于失败：命令可能已经执行。这是任何远程写操作都有的“未知结果”窗口；只有先执行真实命令再抛异常的测试才能确定性地复现它。"),
    realDeps: l("Real Redis, PostgreSQL, MockMvc against the real controller and exception handler.", "真实 Redis、PostgreSQL，以及针对真实 Controller 与异常处理器的 MockMvc。"),
    mockedDeps: l("`GroupEventSeatStore` is a `@MockitoSpyBean`: `executeThenTimeOut` makes the first `admit` call the real method and then throw `QueryTimeoutException`; later calls are real. JWT via `jwt()` request post-processor.", "`GroupEventSeatStore` 是 `@MockitoSpyBean`：`executeThenTimeOut` 让第一次 `admit` 先调用真实方法再抛出 `QueryTimeoutException`；之后的调用都是真实的。JWT 通过 `jwt()` 请求后处理器提供。"),
    dataSetup: l("A 12-seat event; stream group recreated.", "一个 12 座活动；重建 Stream 消费组。"),
    operation: l("POST join → 503; POST join again (no status check first) → 202; again → 202; `pollOnce()`; POST join → 200.", "POST 报名 → 503；不先查状态，再次 POST → 202；再一次 → 202；`pollOnce()`；再 POST → 200。"),
    assertions: l("Redis remaining 11; admitted set size 1; stream entries for this event 1; after fulfillment `$.status = CONFIRMED`; exactly 1 registration; remaining still 11.", "Redis 剩余 11；已准入集合大小 1；该活动的 Stream 消息 1 条；履约后 `$.status = CONFIRMED`；报名恰好 1 条；剩余仍为 11。"),
    whyAssertionsProve: l("Counting stream entries for the event proves no second work item was enqueued by the retries; remaining 11 before and after fulfillment proves exactly one seat moved in total.", "按活动统计 Stream 消息，证明重试没有入队第二个工作项；履约前后剩余都是 11，证明总共只动了一个座位。"),
    wouldFailIf: l("The DUPLICATE branch were removed from the Lua script, or the 503 handler retried the admission automatically with a new identity.", "Lua 脚本中的 DUPLICATE 分支被删除，或 503 处理器用新身份自动重试准入。"),
    doesNotProve: l("That a real network timeout behaves identically — the sibling test `realRedisPauseShowsTheTimedOutAdmissionStillExecutes` pauses the Redis container for that. Nor client behaviour (the frontend reads the status endpoint before deciding).", "不能证明真实网络超时的行为完全一致——同类测试 `realRedisPauseShowsTheTimedOutAdmissionStillExecutes` 通过暂停 Redis 容器来验证。也不涉及客户端行为（前端在判断前会读取状态接口）。"),
    run: ACT + "GroupEventAmbiguousAdmissionTests#retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits",
    interviewAngle: l("\"What does your API return on a Redis timeout, and is a retry safe?\" — 503 with `outcome: UNKNOWN` and `Retry-After`; the status endpoint tells the truth; retries are idempotent because the subject is in the admitted set.", "“Redis 超时时 API 返回什么？重试安全吗？”——返回 503，带 `outcome: UNKNOWN` 和 `Retry-After`；状态接口给出真实结果；因为 subject 已在已准入集合中，所以重试是幂等的。"),
    steps: [
      { label: l("Execute then time out", "执行后超时"), detail: l("Spy runs the real script, then throws.", "Spy 先执行真实脚本，然后抛异常。"), expectedState: l("Redis: admitted, 11 left; client: 503", "Redis：已准入，剩 11；客户端：503") },
      { label: l("Blind retries", "盲目重试"), detail: l("Two more POSTs hit the DUPLICATE branch.", "再两次 POST 命中 DUPLICATE 分支。"), expectedState: l("202 QUEUED, no state change", "202 QUEUED，状态不变") },
      { label: l("Fulfil", "履约"), detail: l("One poll confirms the single entry.", "一次轮询确认唯一的消息。") },
      { label: l("Retry after confirm", "确认后重试"), detail: l("POST returns 200 CONFIRMED.", "POST 返回 200 CONFIRMED。"), expectedState: l("1 row, remaining 11", "1 行，剩余 11") },
    ],
    predict: {
      question: l("The first call returned 503. What does the second blind POST return, and why not 409?", "第一次调用返回 503。第二次盲目 POST 返回什么？为什么不是 409？"),
      answer: l("202 QUEUED. The script returns DUPLICATE because the subject is already admitted; the service maps an unconfirmed DUPLICATE to QUEUED, not to a rejection.", "202 QUEUED。脚本返回 DUPLICATE，因为 subject 已被准入；服务把尚未确认的 DUPLICATE 映射为 QUEUED，而不是拒绝。"),
    },
    productionRefs: ["ev.admit-lua"],
    prereqLessons: ["m07-unknown-outcomes", "m05-lua-admission"],
  },

  // ------------------------------------------------------------------ 6. real Redis pause
  {
    id: "wt.admission-real-redis-pause",
    testId: "GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes",
    kind: "fault-injection",
    guarantee: l(
      "With the Redis container **really paused** (`docker pause`), a join fails with `RedisAdmissionUnavailableException` whose outcome is `UNKNOWN`; after unpause the buffered command executes, the status becomes QUEUED, fulfillment confirms it, and a retry is idempotent — one seat in total.",
      "当 Redis 容器被**真实暂停**（`docker pause`）时，报名以 `RedisAdmissionUnavailableException` 失败，结果为 `UNKNOWN`；恢复后被缓冲的命令执行，状态变为 QUEUED，履约确认，重试保持幂等——总共只占一个座位。"
    ),
    withoutImplementation: l("Reporting the timeout as NOT_REGISTERED would be wrong: the command was sitting in the client's buffer and ran later. A system that assumed failure and let the user re-register under different handling could double-count.", "把超时报告为 NOT_REGISTERED 是错误的：命令还在客户端缓冲区中，之后会执行。如果系统假定失败并让用户以其他方式重新报名，可能会重复计数。"),
    whyNecessary: l("Mocked exceptions show the logic; only a real pause shows what Lettuce actually does with an in-flight command — it is delivered when the server resumes. This is why the design says 'unknown', not 'failed'.", "Mock 的异常只展示逻辑；只有真实暂停才能展示 Lettuce 对在途命令的真实处理——服务端恢复后命令会被送达。这就是设计中说“未知”而不是“失败”的原因。"),
    realDeps: l("Real Redis container paused/unpaused via the Docker client (`DockerClientFactory`), real PostgreSQL, real service and consumer.", "通过 Docker 客户端（`DockerClientFactory`）真实暂停/恢复的 Redis 容器、真实 PostgreSQL、真实服务和消费者。"),
    mockedDeps: l("`Mockito.reset(seatStore)` first, so the spy behaves exactly like the real bean.", "先执行 `Mockito.reset(seatStore)`，让 Spy 行为与真实 Bean 完全一致。"),
    dataSetup: l("A 12-seat event.", "一个 12 座活动。"),
    concurrencyControl: l("`await(...)` polls the status for up to 15 s, tolerating exceptions while the connection recovers.", "`await(...)` 最多轮询 15 秒状态，在连接恢复期间容忍异常。"),
    operation: l("Pause Redis → join (expect exception, outcome UNKNOWN) → unpause → wait for QUEUED → poll once → join again.", "暂停 Redis → 报名（预期异常，结果 UNKNOWN）→ 恢复 → 等待 QUEUED → 轮询一次 → 再报名。"),
    assertions: l("Outcome `UNKNOWN`; status eventually `QUEUED`; remaining 11; after poll status `CONFIRMED`; 1 registration; retry answers CONFIRMED; remaining still 11.", "结果 `UNKNOWN`；状态最终为 `QUEUED`；剩余 11；轮询后状态 `CONFIRMED`；1 条报名；重试返回 CONFIRMED；剩余仍为 11。"),
    whyAssertionsProve: l("QUEUED after unpause proves the 'failed' call actually executed; remaining 11 at every checkpoint proves one execution only.", "恢复后变成 QUEUED 证明那次“失败”的调用其实执行了；每个检查点剩余都是 11，证明只执行了一次。"),
    wouldFailIf: l("The service retried the admission automatically on timeout without idempotency, or the client were configured to drop buffered commands.", "服务在超时后无幂等地自动重试准入，或客户端被配置成丢弃缓冲命令。"),
    doesNotProve: l("Behaviour after a Redis **restart with data loss** (counters gone → `SEAT_COUNTER_NOT_READY`); a pause preserves memory.", "不能证明 Redis **重启并丢失数据**后的行为（计数器丢失 → `SEAT_COUNTER_NOT_READY`）；暂停会保留内存。"),
    run: ACT + "GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes",
    interviewAngle: l("Use it to show you test real failure modes, not only mocks: 'I paused the container and observed that the timed-out command still executed, which is why the API says UNKNOWN.'", "用它说明你测试的是真实故障模式而不只是 Mock：“我暂停了容器，观察到超时的命令仍然执行了，所以 API 返回 UNKNOWN。”"),
    steps: [
      { label: l("Pause", "暂停"), detail: l("`docker pause` the Redis container.", "`docker pause` Redis 容器。") },
      { label: l("Join times out", "报名超时"), detail: l("Command timeout → `RedisAdmissionUnavailableException(UNKNOWN)`.", "命令超时 → `RedisAdmissionUnavailableException(UNKNOWN)`。"), expectedState: l("command buffered in the client", "命令缓冲在客户端") },
      { label: l("Unpause", "恢复"), detail: l("The buffered EVALSHA runs.", "缓冲的 EVALSHA 执行。"), expectedState: l("admitted, 11 left, status QUEUED", "已准入，剩 11，状态 QUEUED") },
      { label: l("Fulfil and retry", "履约并重试"), detail: l("Poll confirms; retry answers CONFIRMED.", "轮询确认；重试返回 CONFIRMED。") },
    ],
    predict: {
      question: l("The join threw an exception. After unpausing, what will the status endpoint show?", "报名抛出了异常。恢复后状态接口会显示什么？"),
      answer: l("QUEUED — the command executed late. That is exactly why a timeout must be reported as an unknown outcome.", "QUEUED——命令延迟执行了。这正是超时必须报告为未知结果的原因。"),
    },
    productionRefs: ["ev.admit-lua"],
    prereqLessons: ["m07-unknown-outcomes", "m14-fault-injection"],
  },

  // ------------------------------------------------------------------ 7. consumer recovery
  {
    id: "wt.stream-dead-consumer-reclaimed",
    testId: "GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed",
    kind: "fault-injection",
    guarantee: l(
      "An entry that was delivered to a consumer which then died (never processed, never acknowledged) stays in the Pending Entries List and is **reclaimed with XCLAIM** by a live consumer, which confirms the registration.",
      "一条消息被投递给某个随后崩溃的消费者（未处理、未确认）后，会留在 Pending Entries List 中，并被存活的消费者**用 XCLAIM 认领**，然后确认报名。"
    ),
    withoutImplementation: l("A consumer that only reads `>` (new entries) would never see that entry again: the user stays QUEUED forever while holding a Redis seat.", "只读取 `>`（新消息）的消费者永远不会再看到那条消息：用户会一直停留在 QUEUED，同时占着 Redis 座位。"),
    whyNecessary: l("Crashes between read and ack are the main reliability risk of Redis Streams. This test simulates the crash precisely by reading with a different consumer name that never acks.", "读取与确认之间的崩溃是 Redis Streams 的主要可靠性风险。本测试通过用另一个从不 ACK 的消费者名读取来精确模拟崩溃。"),
    realDeps: l("Real Redis Streams (XREADGROUP, XPENDING, XCLAIM, XACK), PostgreSQL, consumer.", "真实 Redis Streams（XREADGROUP、XPENDING、XCLAIM、XACK）、PostgreSQL、消费者。"),
    mockedDeps: l("`JwtDecoder`, `TrailCatalogClient`; `minIdle` set to zero so the entry is claimable at once.", "`JwtDecoder`、`TrailCatalogClient`；`minIdle` 设为 0，消息可立即被认领。"),
    dataSetup: l("12-seat event, user-a joins; `deliverToDeadConsumer()` reads all new entries as consumer `dead-consumer`.", "12 座活动，user-a 报名；`deliverToDeadConsumer()` 以 `dead-consumer` 的身份读取所有新消息。"),
    operation: l("One `consumer.pollOnce()` (recover pending first, then read new).", "执行一次 `consumer.pollOnce()`（先恢复 pending，再读新消息）。"),
    assertions: l("Before: pending 1, 0 CONFIRMED. After: 1 CONFIRMED; settled with 11 seats, 1 admitted, pending 0.", "之前：pending 1、0 条 CONFIRMED。之后：1 条 CONFIRMED；结算为剩余 11、已准入 1、pending 0。"),
    whyAssertionsProve: l("The 'before' assertions prove the fault really happened (entry pending, nothing persisted); the 'after' ones prove the recovery path processed it and acknowledged it.", "“之前”的断言证明故障确实发生（消息 pending、未持久化）；“之后”的断言证明恢复路径处理并确认了它。"),
    wouldFailIf: l("`recoverPending()` were removed from `cycle()`, or the XCLAIM min-idle were larger than the entry's idle time without the test adjusting it.", "`recoverPending()` 被从 `cycle()` 中删除，或 XCLAIM 的 min-idle 大于消息的空闲时间且测试没有相应调整。"),
    doesNotProve: l("Recovery timing in production (min-idle 30 s by default; the lab overlay uses 5 s, S05 recovered 30 entries in 4.4 s). Nor claiming across separate JVMs.", "不能证明生产环境中的恢复时间（默认 min-idle 为 30 秒；实验覆盖配置使用 5 秒，S05 在 4.4 秒内恢复了 30 条）。也不涉及跨 JVM 认领。"),
    run: ACT + "GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed",
    interviewAngle: l("\"What if your consumer crashes after reading?\" — The entry stays in the PEL; XPENDING finds idle entries; XCLAIM re-checks idleness atomically and transfers ownership; processing is idempotent.", "“如果消费者读取后崩溃怎么办？”——消息留在 PEL；XPENDING 找到空闲消息；XCLAIM 原子地复查空闲时间并转移所有权；处理是幂等的。"),
    steps: [
      { label: l("Join", "报名"), detail: l("One stream entry.", "一条 Stream 消息。") },
      { label: l("Simulate crash", "模拟崩溃"), detail: l("`dead-consumer` reads and disappears.", "`dead-consumer` 读取后消失。"), expectedState: l("PEL: 1 entry owned by dead-consumer", "PEL：1 条消息归 dead-consumer 所有") },
      { label: l("Recover", "恢复"), detail: l("`recoverPending` → XPENDING → XCLAIM → `handle` → `fulfill` → XACK.", "`recoverPending` → XPENDING → XCLAIM → `handle` → `fulfill` → XACK。") },
      { label: l("Assert", "断言"), detail: l("1 CONFIRMED, pending 0.", "1 条 CONFIRMED，pending 0。") },
    ],
    predict: {
      question: l("Would a plain `XREADGROUP ... >` by the live consumer pick this entry up?", "存活消费者执行普通的 `XREADGROUP ... >` 能拿到这条消息吗？"),
      answer: l("No. `>` returns only never-delivered entries. Delivered-but-unacked entries must be found with XPENDING and taken with XCLAIM.", "不能。`>` 只返回从未投递过的消息。已投递未确认的消息必须用 XPENDING 找到、用 XCLAIM 认领。"),
    },
    productionRefs: ["ev.consumer-recover-pending", "ev.consumer-resolve"],
    prereqLessons: ["m06-pending-recovery"],
  },

  // ------------------------------------------------------------------ 8. idempotent fulfillment
  {
    id: "wt.stream-commit-before-ack",
    testId: "GroupEventRegistrationRecoveryTests#commitBeforeAcknowledgeIsHarmlessOnRedelivery",
    kind: "fault-injection",
    guarantee: l(
      "If a consumer **committed the registration and died before XACK**, the redelivered entry is harmless: still one CONFIRMED row, `seats_taken` 1, the user keeps the seat, and the entry is acknowledged.",
      "如果消费者**已提交报名但在 XACK 前崩溃**，重新投递的消息是无害的：仍只有 1 条 CONFIRMED 行，`seats_taken` 为 1，用户保留座位，消息被确认。"
    ),
    withoutImplementation: l("A naive redelivery handler would either insert a second registration, or — worse — treat the unique violation as a failure and compensate, releasing the seat of a confirmed user (an oversell later).", "朴素的重投处理器要么插入第二条报名，要么——更糟——把唯一约束冲突当作失败去补偿，释放已确认用户的座位（之后导致超卖）。"),
    whyNecessary: l("At-least-once delivery guarantees this window exists. The commit and the XACK are two systems; the only defence is an idempotent `fulfill` that recognises its own previous success.", "至少一次投递（At-least-once）保证这个窗口一定存在。提交和 XACK 属于两个系统；唯一的防线是能识别自己先前成功结果的幂等 `fulfill`。"),
    realDeps: l("Real Redis Streams, PostgreSQL, consumer, fulfillment service.", "真实 Redis Streams、PostgreSQL、消费者、履约服务。"),
    mockedDeps: l("`JwtDecoder`, `TrailCatalogClient`.", "`JwtDecoder`、`TrailCatalogClient`。"),
    dataSetup: l("user-a joins; the entry is delivered to `dead-consumer`; then `fulfillment.fulfill(event, user-a)` is called directly — exactly the state after 'commit, then crash before ack'.", "user-a 报名；消息投递给 `dead-consumer`；然后直接调用 `fulfillment.fulfill(event, user-a)`——正是“已提交、ACK 前崩溃”之后的状态。"),
    operation: l("`consumer.pollOnce()` reclaims and handles the pending entry.", "`consumer.pollOnce()` 认领并处理 pending 消息。"),
    assertions: l("Before: 1 CONFIRMED, pending 1. After: still 1 CONFIRMED; `seats_taken` 1; user-a still admitted; settled 11 / 1 / pending 0.", "之前：1 条 CONFIRMED，pending 1。之后：仍为 1 条 CONFIRMED；`seats_taken` 1；user-a 仍在已准入集合；结算为 11 / 1 / pending 0。"),
    whyAssertionsProve: l("`admitted` still true is the key assertion: it proves the redelivery was classified as `ALREADY_ACTIVE` (acknowledge only), not as a failure that compensates.", "“仍在已准入集合”是关键断言：它证明重投被分类为 `ALREADY_ACTIVE`（只确认），而不是触发补偿的失败。"),
    wouldFailIf: l("The `ALREADY_ACTIVE` early return in `fulfill` were removed, or `fail()` stopped checking `FailureRecord.ALREADY_ACTIVE` before compensating.", "删除 `fulfill` 中 `ALREADY_ACTIVE` 的提前返回，或 `fail()` 在补偿前不再检查 `FailureRecord.ALREADY_ACTIVE`。"),
    doesNotProve: l("The same property for the Kafka consumer — see `KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect` and lab E06.", "不能证明 Kafka 消费者也有同样性质——见 `KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect` 和实验 E06。"),
    run: ACT + "GroupEventRegistrationRecoveryTests#commitBeforeAcknowledgeIsHarmlessOnRedelivery",
    interviewAngle: l("A strong answer to \"exactly-once?\": 'At-least-once delivery plus an idempotent effect. This test reproduces the commit-then-crash window and shows the duplicate is acknowledged without touching inventory.'", "回答“能否做到恰好一次”的好答案：“至少一次投递加幂等效果。这个测试复现了提交后崩溃的窗口，证明重复消息只被确认，不触碰库存。”"),
    steps: [
      { label: l("Deliver to dead consumer", "投递给已死消费者"), detail: l("Entry pending.", "消息 pending。") },
      { label: l("Commit out of band", "单独提交"), detail: l("`fulfill` confirms the registration (the work the dead consumer did).", "`fulfill` 确认报名（已死消费者完成的工作）。"), expectedState: l("1 CONFIRMED, pending 1", "1 条 CONFIRMED，pending 1") },
      { label: l("Redeliver", "重新投递"), detail: l("Live consumer claims; `fulfill` returns `ALREADY_ACTIVE`; XACK.", "存活消费者认领；`fulfill` 返回 `ALREADY_ACTIVE`；XACK。") },
      { label: l("Assert", "断言"), detail: l("Nothing changed except pending → 0.", "除 pending 变为 0 外没有任何变化。") },
    ],
    predict: {
      question: l("On redelivery, does the consumer run the release-and-ack Lua script?", "重新投递时，消费者会执行 release-and-ack Lua 脚本吗？"),
      answer: l("No. `fulfill` returns `ALREADY_ACTIVE` before any insert, `resolve` simply XACKs. Compensation only runs on permanent failures.", "不会。`fulfill` 在插入之前就返回 `ALREADY_ACTIVE`，`resolve` 只执行 XACK。补偿只在永久失败时执行。"),
    },
    productionRefs: ["ev.fulfill", "ev.consumer-resolve"],
    prereqLessons: ["m07-invariants-idempotency", "m06-pending-recovery"],
  },

  // ------------------------------------------------------------------ 9. compensation idempotent
  {
    id: "wt.compensation-twice-once",
    testId: "GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce",
    kind: "integration",
    guarantee: l(
      "Calling `releaseAndAcknowledge` twice for the **same stream entry** releases the seat only once: the first call returns `RELEASED`, the second `ALREADY_ACKNOWLEDGED`.",
      "对**同一条 Stream 消息**调用两次 `releaseAndAcknowledge` 只会释放一次座位：第一次返回 `RELEASED`，第二次返回 `ALREADY_ACKNOWLEDGED`。"
    ),
    withoutImplementation: l("A compensation of SREM + INCR without the XACK guard would INCR twice if the failure path ran twice (redelivery after a crash between compensation and ack) — inventory would grow beyond capacity (an oversell later).", "如果补偿只有 SREM + INCR、没有 XACK 守卫，失败路径执行两次（补偿与 ACK 之间崩溃后重投）就会 INCR 两次——库存超过容量（之后导致超卖）。"),
    whyNecessary: l("Compensation is itself a write that can be retried. The script uses the XACK result (1 only for the first caller) as an idempotency token, and does all steps atomically so no crash can fall between them.", "补偿本身也是会被重试的写操作。脚本把 XACK 的结果（只有第一个调用者得到 1）作为幂等令牌，并原子地执行所有步骤，崩溃不可能落在中间。"),
    realDeps: l("Real Redis with the real `release-and-ack-group-event.lua`.", "真实 Redis 与真实的 `release-and-ack-group-event.lua`。"),
    mockedDeps: l("None on this path.", "此路径上没有 Mock。"),
    dataSetup: l("`seatStore.admit` user-a directly (11 left), deliver the entry to `dead-consumer`, read its entry id.", "直接 `seatStore.admit` user-a（剩 11），把消息投递给 `dead-consumer`，读取其消息 id。"),
    operation: l("Call `releaseAndAcknowledge(event, user-a, GROUP, entryId)` twice.", "调用两次 `releaseAndAcknowledge(event, user-a, GROUP, entryId)`。"),
    assertions: l("First `RELEASED`, second `ALREADY_ACKNOWLEDGED`; settled 12 seats, 0 admitted, pending 0.", "第一次 `RELEASED`，第二次 `ALREADY_ACKNOWLEDGED`；结算为 12 座、0 已准入、pending 0。"),
    whyAssertionsProve: l("Remaining exactly 12 (not 13) proves the second INCR never ran.", "剩余恰好是 12（而不是 13），证明第二次 INCR 从未执行。"),
    wouldFailIf: l("The script checked SREM before XACK, or split into separate commands from Java.", "脚本先检查 SREM 再 XACK，或在 Java 中拆成多个独立命令。"),
    doesNotProve: l("Release on the **cancel** path (no stream entry, uses `release-group-event.lua` and the admitted set as the guard) — see `cancelAndFailureCompensationRaceReleasesExactlyOnce`.", "不能证明**取消**路径上的释放（没有 Stream 消息，使用 `release-group-event.lua` 和已准入集合作为守卫）——见 `cancelAndFailureCompensationRaceReleasesExactlyOnce`。"),
    run: ACT + "GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce",
    interviewAngle: l("\"Is your compensation idempotent?\" — 'Yes, the acknowledgement is the token: XACK returns 1 once per entry, and the script releases only after that inside one atomic call.'", "“你的补偿是幂等的吗？”——“是的，确认本身就是令牌：每条消息 XACK 只返回一次 1，脚本在同一个原子调用中只在那之后释放。”"),
    steps: [
      { label: l("Admit and strand", "准入并搁置"), detail: l("Entry pending under dead-consumer.", "消息挂在 dead-consumer 下 pending。"), expectedState: l("11 left, admitted {user-a}", "剩 11，已准入 {user-a}") },
      { label: l("Compensate #1", "补偿 #1"), detail: l("XACK = 1 → SREM = 1 → INCR.", "XACK = 1 → SREM = 1 → INCR。"), expectedState: l("RELEASED, 12 left", "RELEASED，剩 12") },
      { label: l("Compensate #2", "补偿 #2"), detail: l("XACK = 0 → return immediately.", "XACK = 0 → 立即返回。"), expectedState: l("ALREADY_ACKNOWLEDGED, 12 left", "ALREADY_ACKNOWLEDGED，剩 12") },
    ],
    predict: {
      question: l("What does the second call return, and what is the seat count?", "第二次调用返回什么？座位数是多少？"),
      answer: l("`ALREADY_ACKNOWLEDGED` (script code 0) and 12 — never 13.", "`ALREADY_ACKNOWLEDGED`（脚本返回码 0），座位数 12——绝不会是 13。"),
    },
    productionRefs: ["ev.release-and-ack-lua", "ev.consumer-fail"],
    prereqLessons: ["m07-compensation", "m05-release-scripts"],
  },

  // ------------------------------------------------------------------ 10. compensation race
  {
    id: "wt.compensation-cancel-race",
    testId: "GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce",
    kind: "integration",
    guarantee: l(
      "When the **cancel path** and the **failure-compensation path** both try to release the same admission, the seat is released exactly once: cancel releases, compensation answers `NOT_ADMITTED` and only acknowledges.",
      "当**取消路径**和**失败补偿路径**都试图释放同一个准入时，座位只释放一次：取消负责释放，补偿返回 `NOT_ADMITTED` 并只做确认。"
    ),
    withoutImplementation: l("Two independent releases would both INCR, creating a phantom seat.", "两个独立的释放都会 INCR，凭空多出一个座位。"),
    whyNecessary: l("Two different code paths touch the same inventory; the shared guard is membership in the admitted set (SREM returns 1 for only one caller).", "两条不同的代码路径触碰同一份库存；共享的守卫是已准入集合中的成员资格（SREM 只对一个调用者返回 1）。"),
    realDeps: l("Real Redis, both real Lua scripts.", "真实 Redis，两个真实 Lua 脚本。"),
    mockedDeps: l("None on this path.", "此路径上没有 Mock。"),
    dataSetup: l("Admit user-a, strand the entry under `dead-consumer`.", "准入 user-a，把消息搁置在 `dead-consumer` 下。"),
    operation: l("`seatStore.release(event, user-a)` (cancel), then `releaseAndAcknowledge(...)` (failure path).", "先 `seatStore.release(event, user-a)`（取消），再 `releaseAndAcknowledge(...)`（失败路径）。"),
    assertions: l("Release returns true; compensation returns `NOT_ADMITTED`; settled 12 / 0 / pending 0.", "release 返回 true；补偿返回 `NOT_ADMITTED`；结算为 12 / 0 / pending 0。"),
    whyAssertionsProve: l("12 proves one INCR; pending 0 proves the failure path still acknowledged the entry, so it will not be redelivered forever.", "12 证明只 INCR 了一次；pending 0 证明失败路径仍确认了消息，不会被无限重投。"),
    wouldFailIf: l("Either script incremented without first removing the subject from the admitted set.", "任一脚本在没有先从已准入集合移除 subject 的情况下就递增计数。"),
    doesNotProve: l("True parallel timing (the calls are sequential); atomicity of each script is what makes the parallel case safe.", "不能证明真正的并行时序（这两个调用是顺序的）；使并行情况安全的是每个脚本的原子性。"),
    run: ACT + "GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce",
    interviewAngle: l("Shows you thought about cross-path races, not just retries of one path.", "说明你考虑过跨路径竞态，而不仅是单一路径的重试。"),
    steps: [
      { label: l("Cancel path", "取消路径"), detail: l("SREM 1 → INCR.", "SREM 1 → INCR。"), expectedState: l("12 left, admitted {}", "剩 12，已准入 {}") },
      { label: l("Failure path", "失败路径"), detail: l("XACK 1 → SREM 0 → return 2 (NOT_ADMITTED).", "XACK 1 → SREM 0 → 返回 2（NOT_ADMITTED）。"), expectedState: l("still 12, pending 0", "仍为 12，pending 0") },
    ],
    predict: {
      question: l("Which return code does the release-and-ack script give here?", "这里 release-and-ack 脚本返回哪个码？"),
      answer: l("2 — acknowledged, the participant was not admitted, nothing released.", "2——已确认，参与者不在已准入集合，没有释放任何东西。"),
    },
    productionRefs: ["ev.release-and-ack-lua"],
    prereqLessons: ["m07-cancellation-release"],
  },

  // ------------------------------------------------------------------ 11. negative caching
  {
    id: "wt.negative-cache-unknown-id",
    testId: "EventDetailCacheIntegrationTests#anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated",
    kind: "integration",
    guarantee: l(
      "21 reads of a non-existent event cost **one** PostgreSQL load (20 negative hits in L1), and once the event is created and its invalidation delivered, the negative entry no longer masks it.",
      "对不存在的活动读取 21 次只产生**一次** PostgreSQL 加载（L1 中 20 次负缓存命中）；一旦活动被创建且失效消息送达，负缓存条目就不再遮挡它。"
    ),
    withoutImplementation: l("Without negative caching every miss for an unknown id hits PostgreSQL (cache penetration). With a careless negative cache, a newly created event could stay invisible until the negative TTL expires.", "没有负缓存时，每次对未知 id 的未命中都会打到 PostgreSQL（缓存穿透）。负缓存若设计不当，新创建的活动可能在负缓存 TTL 到期前一直不可见。"),
    whyNecessary: l("It checks both sides of the trade-off: protection (one load) and correctness (creation visible after invalidation).", "它同时检查权衡的两面：保护（只加载一次）与正确性（失效后能看到新创建的活动）。"),
    realDeps: l("Real PostgreSQL and Redis; a `ReadCacheStack` (real L1 Caffeine, L2 `RedisReadCache`, `EventOriginLoader`, relay).", "真实 PostgreSQL 和 Redis；一个 `ReadCacheStack`（真实 L1 Caffeine、L2 `RedisReadCache`、`EventOriginLoader`、relay）。"),
    mockedDeps: l("None on the read path. The background relay is off; the test calls `drain(s)` to deliver the outbox row deterministically.", "读路径上没有 Mock。后台 relay 关闭；测试调用 `drain(s)` 确定性地投递 Outbox 行。"),
    dataSetup: l("A random UUID; L1 negative TTL set to 30 s so the negative entry outlives the test.", "一个随机 UUID；L1 负缓存 TTL 设为 30 秒，使负缓存条目存活到测试结束。"),
    operation: l("Read 21 times → insert the event with that id (trigger writes revision 1 and an outbox row) → read (still empty) → `drain` → read.", "读取 21 次 → 用该 id 插入活动（触发器写入 revision 1 和一条 Outbox 行）→ 读取（仍为空）→ `drain` → 读取。"),
    assertions: l("`originLoads() == 1`; `otc.cache.negative.hits{layer=l1} == 20`; empty inside the commit-to-invalidation window; title visible after drain.", "`originLoads() == 1`；`otc.cache.negative.hits{layer=l1} == 20`；在提交到失效的窗口内仍为空；drain 后能看到标题。"),
    whyAssertionsProve: l("The explicit 'still empty before drain' assertion documents bounded staleness honestly; the final read proves the invalidation removes the negative entry (fence raised to revision 1, so a late negative write is refused).", "明确断言“drain 前仍为空”，诚实地记录了有界陈旧；最后的读取证明失效会移除负缓存条目（fence 提升到 revision 1，迟到的负缓存写入会被拒绝）。"),
    wouldFailIf: l("Negative results were not cached, or the invalidation path ignored negative entries.", "负结果没有被缓存，或失效路径忽略了负缓存条目。"),
    doesNotProve: l("Bounded Redis key growth under many distinct unknown ids — that defect was found by lab C12 and is covered by `RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent`.", "不能证明在大量不同未知 id 下 Redis key 数量有界——那个缺陷由实验 C12 发现，由 `RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent` 覆盖。"),
    run: ACT + "EventDetailCacheIntegrationTests#anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated",
    interviewAngle: l("\"How do you handle cache penetration?\" — Negative caching with a short TTL, invalidated by the creation event; mention that each layer is bounded and that the zero fence now expires.", "“如何处理缓存穿透？”——短 TTL 的负缓存，并由创建事件使其失效；补充说明每一层都有上限，零 fence 现在会过期。"),
    steps: [
      { label: l("Miss once", "首次未命中"), detail: l("Origin load returns nothing; negative entry stored.", "源加载返回空；写入负缓存条目。"), expectedState: l("origin loads 1", "源加载 1") },
      { label: l("20 more reads", "再读 20 次"), detail: l("Served by the L1 negative entry.", "由 L1 负缓存条目返回。"), expectedState: l("negative hits 20", "负缓存命中 20") },
      { label: l("Create", "创建"), detail: l("Insert commits; outbox row waits.", "插入提交；Outbox 行等待处理。"), expectedState: l("read still empty (window)", "读取仍为空（窗口期）") },
      { label: l("Deliver", "投递"), detail: l("`drain` runs the relay: fence → 1, L1/L2 invalidated.", "`drain` 运行 relay：fence → 1，L1/L2 失效。"), expectedState: l("read returns the event", "读取返回活动") },
    ],
    predict: {
      question: l("Right after the insert commits but before `drain`, what does the read return?", "插入提交后、`drain` 之前，读取返回什么？"),
      answer: l("Empty — the negative entry still answers. The cache is eventually consistent; the test asserts that window on purpose.", "空——负缓存条目仍在返回。缓存是最终一致的；测试故意断言这个窗口。"),
    },
    productionRefs: ["ev.populate-fence-recovery", "ev.relay-run-once"],
    prereqLessons: ["m08-negative-caching-penetration"],
  },

  // ------------------------------------------------------------------ 12. local single-flight
  {
    id: "wt.local-single-flight-200",
    testId: "LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
    kind: "concurrency",
    guarantee: l(
      "200 concurrent callers for one cold key inside one JVM run the loader **once**: 1 leader, 199 followers, all get the same value, and the in-flight map is empty afterwards.",
      "同一 JVM 内 200 个并发调用者请求同一个冷 key，加载器只执行**一次**：1 个 leader、199 个 follower，全部拿到同一个值，之后在途映射为空。"
    ),
    withoutImplementation: l("Each of the 200 callers would run its own load (a local stampede).", "200 个调用者各自执行一次加载（本地缓存击穿/惊群）。"),
    whyNecessary: l("The test forces the worst case deterministically: the leader is parked inside the loader (latch) until the metric shows 199 followers waiting, so every follower truly overlaps the load.", "测试确定性地制造最坏情况：leader 被 latch 卡在加载器内部，直到指标显示 199 个 follower 在等待，因此每个 follower 都真正与加载重叠。"),
    realDeps: l("The real `LocalSingleFlight` and `ReadCacheMetrics` (a meter registry).", "真实的 `LocalSingleFlight` 和 `ReadCacheMetrics`（一个指标注册表）。"),
    mockedDeps: l("No infrastructure at all — a pure in-JVM concurrency test.", "完全没有基础设施——纯 JVM 内并发测试。"),
    dataSetup: l("A random key; an `AtomicInteger` counting loader executions; two latches (`leaderRunning`, `release`).", "一个随机 key；一个统计加载执行次数的 `AtomicInteger`；两个 latch（`leaderRunning`、`release`）。"),
    concurrencyControl: l("Submit the leader first and wait until it is inside the loader; submit 199 callers; spin until `otc.cache.rebuild.followers` = 199; then release the leader.", "先提交 leader，等待它进入加载器；再提交 199 个调用者；自旋等待 `otc.cache.rebuild.followers` = 199；然后放行 leader。"),
    operation: l("`flights.execute(key, 10s, loader)` from 200 threads.", "200 个线程调用 `flights.execute(key, 10s, loader)`。"),
    assertions: l("loader count 1; 1 LEADER, 199 FOLLOWER roles; every value `\"value\"`; `inflightCount() == 0`; `metrics.inflight() == 0`.", "加载次数 1；1 个 LEADER、199 个 FOLLOWER 角色；所有值为 `\"value\"`；`inflightCount() == 0`；`metrics.inflight() == 0`。"),
    whyAssertionsProve: l("The follower loaders return a different string; seeing only `\"value\"` proves no follower ran its own loader. Empty in-flight map proves the leader cleaned up (no leak, the next miss can lead).", "follower 的加载器返回不同的字符串；只看到 `\"value\"` 证明没有 follower 执行自己的加载器。在途映射为空证明 leader 做了清理（无泄漏，下次未命中可以成为新的 leader）。"),
    wouldFailIf: l("The map used `put` instead of an atomic `putIfAbsent`/`computeIfAbsent`, or the leader forgot to remove its future in `finally`.", "映射用 `put` 而不是原子的 `putIfAbsent`/`computeIfAbsent`，或 leader 忘记在 `finally` 中移除自己的 future。"),
    doesNotProve: l("Coalescing across instances (that is the distributed lock, next walkthrough), or behaviour when the loader fails (separate test `aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall`).", "不能证明跨实例合并（那是分布式锁，见下一个讲解），也不能证明加载失败时的行为（单独测试 `aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall`）。"),
    run: ACT + "LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
    interviewAngle: l("Explain single-flight with a `ConcurrentHashMap<K, CompletableFuture<V>>`: the first caller installs a future and loads; others wait with a bounded timeout; a follower timeout does not cancel the leader.", "用 `ConcurrentHashMap<K, CompletableFuture<V>>` 解释 single-flight：第一个调用者放入 future 并加载；其他人带超时等待；follower 超时不会取消 leader。"),
    steps: [
      { label: l("Park the leader", "卡住 leader"), detail: l("Leader enters the loader and blocks on `release`.", "leader 进入加载器并阻塞在 `release` 上。"), expectedState: l("in-flight: 1 future", "在途：1 个 future") },
      { label: l("Pile up followers", "堆积 follower"), detail: l("199 callers find the future and wait.", "199 个调用者找到 future 并等待。"), expectedState: l("followers counter 199", "follower 计数 199") },
      { label: l("Release", "放行"), detail: l("Leader completes the future.", "leader 完成 future。"), expectedState: l("200 results, loader ran once", "200 个结果，加载器只运行一次") },
    ],
    predict: {
      question: l("Why does the test wait for the followers metric to reach 199 before releasing the leader?", "为什么测试要等 follower 指标达到 199 才放行 leader？"),
      answer: l("Otherwise some callers might arrive after the leader finished and simply hit a fresh result or start a new flight; the test would pass without proving coalescing under overlap.", "否则有些调用者可能在 leader 完成后才到达，直接拿到新结果或开启新一轮加载；测试即使通过也证明不了重叠下的合并。"),
    },
    productionRefs: ["ev.local-single-flight"],
    prereqLessons: ["m09-local-single-flight"],
  },

  // ------------------------------------------------------------------ 13. distributed single-flight
  {
    id: "wt.distributed-single-flight-two-instances",
    testId: "EventDetailCacheIntegrationTests#twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad",
    kind: "concurrency",
    guarantee: l(
      "Two application instances sharing Redis rebuild one cold key with **exactly one PostgreSQL load in total**: instance 2 meets the lock, waits, and is served from L2; each instance ends with its own L1 entry.",
      "共享 Redis 的两个应用实例重建同一个冷 key，**总共只有一次 PostgreSQL 加载**：实例 2 遇到锁后等待，并从 L2 获得数据；两个实例最终各有自己的 L1 条目。"
    ),
    withoutImplementation: l("Local single-flight alone coalesces per JVM: N instances would still load N times.", "仅有本地 single-flight 只能按 JVM 合并：N 个实例仍会加载 N 次。"),
    whyNecessary: l("It uses the lab gate to pause instance 1 **while it holds the lock**, so instance 2 is guaranteed to hit contention — no reliance on timing luck.", "它使用实验闸门在实例 1 **持有锁时**暂停它，因此实例 2 必然遇到锁竞争——不依赖时序运气。"),
    realDeps: l("Real PostgreSQL and Redis; two `ReadCacheStack`s with the same namespace (shared L2, lock and fence; separate L1 and meter registries).", "真实 PostgreSQL 和 Redis；两个使用相同命名空间的 `ReadCacheStack`（共享 L2、锁和 fence；各自独立的 L1 和指标注册表）。"),
    mockedDeps: l("None. `CacheLabControls.arm(id)` is the lab-only rebuild gate.", "没有 Mock。`CacheLabControls.arm(id)` 是仅用于实验的重建闸门。"),
    dataSetup: l("One event; gate armed on instance 1.", "一个活动；在实例 1 上布置闸门。"),
    concurrencyControl: l("`gate.awaitReached` (instance 1 holds the lock and is paused) → start instance 2 → `await` until its `otc.cache.lock.contention` ≥ 1 → release the gate.", "`gate.awaitReached`（实例 1 持锁并暂停）→ 启动实例 2 → `await` 直到其 `otc.cache.lock.contention` ≥ 1 → 释放闸门。"),
    operation: l("Both instances read the title of the cold event.", "两个实例都读取冷活动的标题。"),
    assertions: l("Both return the title; `s1.originLoads() + s2.originLoads() == 1`; `s2.originLoads() == 0`; s2 has one read with `source=l2`; both L1s hold the entry; the L1 objects differ.", "两者都返回标题；`s1.originLoads() + s2.originLoads() == 1`；`s2.originLoads() == 0`；s2 有一次 `source=l2` 的读取；两个 L1 都有条目；两个 L1 对象不同。"),
    whyAssertionsProve: l("Per-instance meter registries make the 'zero loads on instance 2' claim precise; `source=l2` proves the follower took the double-checked L2 path after the leader populated.", "每个实例独立的指标注册表使“实例 2 零加载”的结论精确；`source=l2` 证明 follower 在 leader 写入后走了双重检查的 L2 路径。"),
    wouldFailIf: l("The lock were not acquired with SET NX PX, the follower did not re-check L2, or followers fell back to PostgreSQL immediately.", "锁不是用 SET NX PX 获取、follower 不复查 L2，或 follower 立即回退到 PostgreSQL。"),
    doesNotProve: l("Behaviour when the leader stalls past its lease (next walkthrough), or across real hosts (lab C05 used two Docker replicas on one machine: 500 readers, 1 metadata load).", "不能证明 leader 超过租约仍卡住时的行为（见下一个讲解），也不能证明跨真实主机的行为（实验 C05 在一台机器上使用两个 Docker 副本：500 个读者，1 次元数据加载）。"),
    run: ACT + "EventDetailCacheIntegrationTests#twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad",
    interviewAngle: l("Describe the two-level coalescing: local single-flight per JVM, then a Redis lock (SET NX PX + token) with double-check, bounded follower wait, and fallback through a bulkhead. No Redisson.", "描述两级合并：每个 JVM 的本地 single-flight，然后是 Redis 锁（SET NX PX + token）加双重检查、有界的 follower 等待，以及通过舱壁（bulkhead）回退。没有使用 Redisson。"),
    steps: [
      { label: l("Instance 1 leads", "实例 1 成为 leader"), detail: l("Acquires the lock, loads PostgreSQL, pauses at the gate before populating.", "获取锁、加载 PostgreSQL，在写入前停在闸门处。"), expectedState: l("lock held, L2 empty", "锁被持有，L2 为空") },
      { label: l("Instance 2 follows", "实例 2 跟随"), detail: l("`tryLock` fails → contention → jittered polling of L2.", "`tryLock` 失败 → 竞争 → 带抖动地轮询 L2。") },
      { label: l("Release", "放行"), detail: l("Instance 1 populates L2 and unlocks.", "实例 1 写入 L2 并解锁。"), expectedState: l("L2 holds revision 1", "L2 持有 revision 1") },
      { label: l("Instance 2 served", "实例 2 得到数据"), detail: l("Its next L2 poll hits.", "它下一次 L2 轮询命中。"), expectedState: l("loads: s1 = 1, s2 = 0", "加载：s1 = 1，s2 = 0") },
    ],
    predict: {
      question: l("How many PostgreSQL loads does instance 2 make?", "实例 2 会进行多少次 PostgreSQL 加载？"),
      answer: l("Zero. It waits for the lock holder and reads the populated L2 entry.", "零次。它等待持锁者，然后读取已写入的 L2 条目。"),
    },
    productionRefs: ["ev.rebuild-distributed-lock", "ev.rc-unlock-lua"],
    prereqLessons: ["m09-distributed-lock-lease"],
  },

  // ------------------------------------------------------------------ 14. version fencing
  {
    id: "wt.version-fence-stale-rebuild",
    testId: "EventDetailCacheIntegrationTests#aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine",
    kind: "concurrency",
    guarantee: l(
      "A rebuild that read revision 1 before revision 2 was committed and invalidated is **rejected by the Redis fence** and never reaches L2 or Caffeine; the reader answers with what it read (uncached), and the next read gets revision 2.",
      "一个在 revision 2 提交并失效之前读取了 revision 1 的重建，会被 **Redis fence 拒绝**，绝不进入 L2 或 Caffeine；该读者返回它读到的数据（不缓存），下一次读取得到 revision 2。"
    ),
    withoutImplementation: l("Delete-on-invalidate cache-aside: the stale reader writes revision 1 **after** the delete, and the cache serves OPEN for an event that is CANCELLED in the database for the whole TTL (180 s).", "失效时删除的 cache-aside：陈旧的读者在删除**之后**写入 revision 1，缓存在整个 TTL（180 秒）内为数据库中已 CANCELLED 的活动返回 OPEN。"),
    whyNecessary: l("The race window is tiny in practice; only a gate between 'load' and 'populate' makes it reproducible. The test walks through the exact numbered steps of the race in comments.", "这个竞态窗口在实践中很小；只有在“加载”和“写入”之间设置闸门才能复现。测试注释中按编号逐步走完竞态。"),
    realDeps: l("Real PostgreSQL (revision trigger from migration V4), real Redis with `rc-populate.lua`, real Caffeine watermark.", "真实 PostgreSQL（迁移 V4 中的 revision 触发器）、带 `rc-populate.lua` 的真实 Redis、真实 Caffeine 水位线（watermark）。"),
    mockedDeps: l("None. `maxAttempts = 1` so the rejection itself is observed (the default 2 would retry and return v2 — covered by a sibling test).", "没有 Mock。`maxAttempts = 1`，以便观察拒绝本身（默认值 2 会重试并返回 v2——由同类测试覆盖）。"),
    dataSetup: l("Event 'v1'; `drain` so the fence is 1.", "活动 'v1'；`drain` 使 fence 为 1。"),
    concurrencyControl: l("Gate armed; reader A runs async and parks after its load; the test then performs the write and invalidation on the main thread before releasing A.", "布置闸门；读者 A 异步运行并在加载后停住；测试在主线程完成写入和失效后再放行 A。"),
    operation: l("A loads v1 (paused) → `UPDATE ... title='v2'` (revision 2) → `drain` (fence 2, L1 watermark 2) → release A → read again.", "A 加载 v1（暂停）→ `UPDATE ... title='v2'`（revision 2）→ `drain`（fence 2，L1 水位线 2）→ 放行 A → 再读一次。"),
    assertions: l("A returns 'v1'; `otc.cache.fence.rejected{reason=stale_version} == 1`; L2 empty; L1 empty; next read 'v2' with L1 and L2 revision 2.", "A 返回 'v1'；`otc.cache.fence.rejected{reason=stale_version} == 1`；L2 为空；L1 为空；下一次读取得到 'v2'，L1 和 L2 的 revision 为 2。"),
    whyAssertionsProve: l("L1 empty after the rejection is the subtle point: Caffeine is populated only after Redis accepted, and its watermark (2) would also refuse revision 1.", "拒绝后 L1 为空是关键细节：只有 Redis 接受后才写 Caffeine，而且它的水位线（2）也会拒绝 revision 1。"),
    wouldFailIf: l("`rc-populate.lua` compared against the data entry only (not the fence), the invalidation deleted without raising the fence, or L1 were written before L2's verdict.", "`rc-populate.lua` 只与数据条目比较（不比 fence）、失效时只删除不提升 fence，或在 L2 结论之前写入 L1。"),
    doesNotProve: l("Strong consistency: between commit and invalidation the old value is served (bounded staleness). Lab C06 and E10 reproduce the same race on the running stack.", "不能证明强一致：在提交到失效之间仍会返回旧值（有界陈旧）。实验 C06 和 E10 在运行中的系统上复现了同样的竞态。"),
    run: ACT + "EventDetailCacheIntegrationTests#aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine",
    interviewAngle: l("Draw the timeline (read v1 → write v2 → invalidate → stale write) and say why delete-on-write fails; then the monotonic fence compared atomically in Lua.", "画出时间线（读 v1 → 写 v2 → 失效 → 陈旧写入），说明为什么写时删除会失败；然后讲在 Lua 中原子比较的单调 fence。"),
    steps: [
      { label: l("1–2 Reader A loads v1 and pauses", "1–2 读者 A 加载 v1 并暂停"), detail: l("Gate reached; loaded revision 1.", "到达闸门；加载的 revision 为 1。"), expectedState: l("L1, L2 empty; fence 1", "L1、L2 为空；fence 1") },
      { label: l("3 Writer B commits v2", "3 写者 B 提交 v2"), detail: l("Trigger bumps revision to 2, writes outbox row.", "触发器把 revision 提升到 2，写入 Outbox 行。") },
      { label: l("4 Invalidation", "4 失效"), detail: l("Relay raises fence and L1 watermark to 2.", "relay 把 fence 和 L1 水位线提升到 2。"), expectedState: l("fence 2", "fence 2") },
      { label: l("5–7 A populates v1", "5–7 A 写入 v1"), detail: l("Lua returns STALE_VERSION; nothing written; L1 skipped.", "Lua 返回 STALE_VERSION；不写入任何内容；跳过 L1。"), expectedState: l("rejected stale 1", "陈旧拒绝 1") },
      { label: l("8 Next read", "8 下一次读取"), detail: l("Loads v2 and caches it.", "加载 v2 并缓存。"), expectedState: l("L1 = L2 = revision 2", "L1 = L2 = revision 2") },
    ],
    predict: {
      question: l("Reader A is released after the fence moved to 2. What does A return to its caller?", "fence 变为 2 后读者 A 被放行。A 返回给调用者什么？"),
      answer: l("'v1' — it answers with what it read (it was correct when read), but the value is not cached. With the default retry it would return 'v2'.", "'v1'——它返回自己读到的内容（读取时是正确的），但这个值不会被缓存。在默认重试下它会返回 'v2'。"),
    },
    productionRefs: ["ev.rc-populate-lua", "ev.populate-fence-recovery"],
    prereqLessons: ["m10-version-fence", "m10-stale-population"],
  },

  // ------------------------------------------------------------------ 15. lock lease expiry
  {
    id: "wt.lock-lease-expiry",
    testId: "EventDetailCacheIntegrationTests#whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease",
    kind: "fault-injection",
    guarantee: l(
      "When a lock holder stalls past its 400 ms lease, a successor rebuilds; when the old owner wakes up it **can neither overwrite the successor's entry nor delete the successor's lock**. The cost is one bounded duplicate load.",
      "当持锁者卡住超过 400 毫秒租约时，继任者会重建；旧持有者醒来后**既不能覆盖继任者的条目，也不能删除继任者的锁**。代价是一次有界的重复加载。"
    ),
    withoutImplementation: l("A plain `DEL` unlock would delete the successor's lock; a populate without ownership check would overwrite fresher data with the old owner's result.", "普通的 `DEL` 解锁会删除继任者的锁；没有所有权检查的写入会用旧持有者的结果覆盖更新的数据。"),
    whyNecessary: l("Leases trade safety for liveness. This test proves the safety half survives a GC-pause-like stall: ownership tokens checked in Lua at populate (`LOCK_NOT_OWNED`) and at unlock (`rc-unlock.lua` compare-and-delete).", "租约是用安全性换活性。本测试证明在类似 GC 停顿的卡顿下安全性那一半仍然成立：写入时（`LOCK_NOT_OWNED`）和解锁时（`rc-unlock.lua` 比较并删除）都在 Lua 中检查所有权令牌。"),
    realDeps: l("Real Redis lock keys with real PX expiry, two `ReadCacheStack`s, real PostgreSQL.", "带真实 PX 过期的真实 Redis 锁 key、两个 `ReadCacheStack`、真实 PostgreSQL。"),
    mockedDeps: l("None; the stall is the lab gate.", "没有 Mock；卡顿由实验闸门模拟。"),
    dataSetup: l("`lockLease = 400ms`, `followerWait = 5s`; gate armed on instance 1.", "`lockLease = 400ms`，`followerWait = 5s`；在实例 1 上布置闸门。"),
    concurrencyControl: l("Instance 1 reaches the gate holding the lock; instance 2 waits until the lease expires and acquires the lock itself.", "实例 1 持锁到达闸门；实例 2 等到租约过期后自己获取锁。"),
    operation: l("Instance 2 completes its read; then the gate releases instance 1.", "实例 2 完成读取；然后闸门放行实例 1。"),
    assertions: l("Successor returns the title and made 1 load; old owner: `fence.rejected{reason=not_owner} = 1`, `lock.ownership.rejected{where=populate} = 1`, `{where=release} = 1`; successor's entry `createdAtMillis` unchanged; total loads 2 (one duplicate).", "继任者返回标题且加载 1 次；旧持有者：`fence.rejected{reason=not_owner} = 1`、`lock.ownership.rejected{where=populate} = 1`、`{where=release} = 1`；继任者条目的 `createdAtMillis` 不变；总加载 2 次（一次重复）。"),
    whyAssertionsProve: l("The unchanged `createdAtMillis` is direct evidence of no overwrite; the release rejection proves the unlock is compare-and-delete.", "`createdAtMillis` 不变是没有被覆盖的直接证据；释放被拒证明解锁是比较并删除。"),
    wouldFailIf: l("Unlock used DEL, or `rc-populate.lua` were called without the ownership flag for lock holders.", "解锁使用 DEL，或持锁者调用 `rc-populate.lua` 时没有带所有权标志。"),
    doesNotProve: l("Exactly-once loading — explicitly not a goal; lab C10 shows the same (2 loads, old owner rejected). Nor fencing against PostgreSQL writes (this lock only guards cache rebuilds).", "不能证明恰好一次加载——这明确不是目标；实验 C10 显示同样结果（2 次加载，旧持有者被拒）。也不防护 PostgreSQL 写入（这个锁只保护缓存重建）。"),
    run: ACT + "EventDetailCacheIntegrationTests#whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease",
    interviewAngle: l("\"What if the lock expires while the holder is still working?\" — Expect duplicates, prevent damage: token-checked populate and compare-and-delete unlock; plus the version fence as a second line.", "“如果持锁者还在工作时锁过期了怎么办？”——接受重复，防止破坏：带令牌检查的写入和比较并删除的解锁；再加上版本 fence 作为第二道防线。"),
    steps: [
      { label: l("Old owner stalls", "旧持有者卡住"), detail: l("Holds token A, paused.", "持有令牌 A，暂停。") },
      { label: l("Lease expires", "租约过期"), detail: l("Redis deletes the lock key after 400 ms.", "400 毫秒后 Redis 删除锁 key。") },
      { label: l("Successor", "继任者"), detail: l("Gets token B, loads, populates, unlocks.", "获得令牌 B，加载、写入、解锁。"), expectedState: l("L2 written by B", "L2 由 B 写入") },
      { label: l("Old owner wakes", "旧持有者醒来"), detail: l("populate → LOCK_NOT_OWNED; unlock → 0.", "写入 → LOCK_NOT_OWNED；解锁 → 0。"), expectedState: l("entry unchanged", "条目不变") },
    ],
    predict: {
      question: l("How many origin loads happen in total?", "总共发生多少次源加载？"),
      answer: l("Two — one per owner. The duplicate is accepted; the corruption is not.", "两次——每个持有者一次。重复可以接受；破坏不行。"),
    },
    productionRefs: ["ev.rebuild-distributed-lock", "ev.rc-unlock-lua", "ev.rc-populate-lua"],
    prereqLessons: ["m09-distributed-lock-lease"],
  },

  // ------------------------------------------------------------------ 16. cross-instance invalidation
  {
    id: "wt.cross-instance-pubsub",
    testId: "CacheInvalidationIntegrationTests#twoInstancesBothDropTheirL1WhenOneRelaysTheInvalidation",
    kind: "integration",
    guarantee: l(
      "When only instance 1 runs the outbox relay, instance 2 still drops its Caffeine entry through **Redis Pub/Sub** within 3 s, and both instances then serve the new title with L1 watermark 2.",
      "即使只有实例 1 运行 Outbox relay，实例 2 也会通过 **Redis Pub/Sub** 在 3 秒内丢弃自己的 Caffeine 条目，之后两个实例都返回新标题，L1 水位线为 2。"
    ),
    withoutImplementation: l("L1 is per JVM. Invalidating Redis alone leaves instance 2 serving its stale local copy until the L1 TTL (15 s).", "L1 是按 JVM 的。只让 Redis 失效会让实例 2 在 L1 TTL（15 秒）内继续返回本地的陈旧副本。"),
    whyNecessary: l("A multi-layer cache is only as fresh as its most local layer. The test isolates the cross-instance path by letting only one stack relay.", "多层缓存的新鲜度取决于最本地的那一层。测试只让一个栈运行 relay，从而隔离跨实例路径。"),
    realDeps: l("Real Redis Pub/Sub (`RedisMessageListenerContainer` + `CacheInvalidationSubscriber` in each stack), real PostgreSQL trigger and outbox, real relay.", "真实 Redis Pub/Sub（每个栈中的 `RedisMessageListenerContainer` + `CacheInvalidationSubscriber`）、真实 PostgreSQL 触发器与 Outbox、真实 relay。"),
    mockedDeps: l("None.", "没有 Mock。"),
    dataSetup: l("Two subscribed stacks; `awaitSubscribers(s1, 2)`; both read 'before' so both L1s are warm.", "两个已订阅的栈；`awaitSubscribers(s1, 2)`；两者都读取 'before'，使两个 L1 都是热的。"),
    operation: l("`UPDATE title='after'`, then `drain(s1)` only.", "执行 `UPDATE title='after'`，然后只 `drain(s1)`。"),
    assertions: l("Instance 2's L1 entry disappears (awaited); propagation < 3000 ms; both read 'after'; `invalidation.processed{source=pubsub} >= 1` on s2; s2 L1 watermark 2.", "实例 2 的 L1 条目消失（await）；传播 < 3000 毫秒；两者都读到 'after'；s2 上 `invalidation.processed{source=pubsub} >= 1`；s2 的 L1 水位线为 2。"),
    whyAssertionsProve: l("The `source=pubsub` counter on the instance that did not relay proves the mechanism, not just the outcome.", "未运行 relay 的实例上的 `source=pubsub` 计数器证明了机制本身，而不仅是结果。"),
    wouldFailIf: l("The relay stopped publishing after invalidating Redis, or the subscriber ignored messages for revisions above its watermark.", "relay 在使 Redis 失效后不再发布消息，或订阅者忽略高于其水位线的消息。"),
    doesNotProve: l("Delivery when Pub/Sub drops a message (fire-and-forget) — that is `aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt` and labs C11 / E11 (healed in 990 ms with the sweep, 15,041 ms without).", "不能证明 Pub/Sub 丢消息时的投递（发后即忘）——那是 `aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt` 以及实验 C11 / E11（有清扫时 990 毫秒修复，无清扫时 15,041 毫秒）。"),
    run: ACT + "CacheInvalidationIntegrationTests#twoInstancesBothDropTheirL1WhenOneRelaysTheInvalidation",
    interviewAngle: l("Explain the three invalidation layers: durable outbox (at-least-once) → Redis fence/L2 → Pub/Sub for L1 (best effort) → anti-entropy sweep and TTL as the safety net.", "解释三层失效机制：持久化 Outbox（至少一次）→ Redis fence/L2 → Pub/Sub 通知 L1（尽力而为）→ 反熵清扫与 TTL 作为安全网。"),
    steps: [
      { label: l("Warm both", "两边预热"), detail: l("Both L1s hold revision 1.", "两个 L1 都持有 revision 1。") },
      { label: l("Commit", "提交"), detail: l("Trigger: revision 2 + outbox row.", "触发器：revision 2 + Outbox 行。") },
      { label: l("Relay on s1", "s1 运行 relay"), detail: l("L1(s1) invalidated, fence 2, PUBLISH.", "L1(s1) 失效，fence 2，PUBLISH。") },
      { label: l("Subscriber on s2", "s2 的订阅者"), detail: l("Receives message → L1(s2) invalidated.", "收到消息 → L1(s2) 失效。"), expectedState: l("both read 'after'", "两边都读到 'after'") },
    ],
    predict: {
      question: l("If Pub/Sub dropped the message, how long could instance 2 be stale at most?", "如果 Pub/Sub 丢了消息，实例 2 最多会陈旧多久？"),
      answer: l("Until the anti-entropy sweep notices (about a second in C11) or, with the sweep off, the 15 s L1 TTL (C11 measured 15,041 ms).", "直到反熵清扫发现（C11 中约 1 秒），或在关闭清扫时直到 15 秒 L1 TTL（C11 测得 15,041 毫秒）。"),
    },
    productionRefs: ["ev.relay-run-once"],
    prereqLessons: ["m10-pubsub-cross-instance"],
  },

  // ------------------------------------------------------------------ 17. Redis degradation
  {
    id: "wt.redis-degradation-l1-fallback",
    testId: "EventDetailCacheIntegrationTests#whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad",
    kind: "fault-injection",
    guarantee: l(
      "With the read-cache Redis client failing: warm reads are served from L1 with **no** extra loads; 100 simultaneous cold reads fall back to PostgreSQL with **one** load (`fallback.origin{reason=redis_unavailable} = 1`); after recovery L2 serves again.",
      "当读缓存的 Redis 客户端故障时：热读由 L1 提供，**不**产生额外加载；100 个同时的冷读回退到 PostgreSQL 时只有**一次**加载（`fallback.origin{reason=redis_unavailable} = 1`）；恢复后 L2 重新提供服务。"
    ),
    withoutImplementation: l("A cache that treats Redis errors as misses for every caller would send all 100 cold reads to PostgreSQL at the worst moment (Redis down) — a self-inflicted stampede.", "如果缓存把 Redis 错误对每个调用者都当作未命中，就会在最糟糕的时刻（Redis 故障）把 100 个冷读全部发往 PostgreSQL——自己制造的惊群。"),
    whyNecessary: l("Graceful degradation must be bounded, not just 'working'. The barrier makes the 100 cold reads truly simultaneous.", "优雅降级必须是有界的，而不只是“能工作”。屏障（barrier）让 100 个冷读真正同时发生。"),
    realDeps: l("Real PostgreSQL and Redis; the fault is injected in the client by `controls.failRedisReads(30s)`.", "真实 PostgreSQL 和 Redis；故障通过 `controls.failRedisReads(30s)` 注入到客户端。"),
    mockedDeps: l("None; Redis itself stays up (the client is made to throw).", "没有 Mock；Redis 本身保持运行（让客户端抛异常）。"),
    dataSetup: l("One event, drained and read once (L1 and L2 warm).", "一个活动，drain 后读一次（L1 与 L2 都是热的）。"),
    concurrencyControl: l("`CyclicBarrier(100)` releases 100 async readers together after `l1.evict(id)`.", "在 `l1.evict(id)` 之后，`CyclicBarrier(100)` 同时放行 100 个异步读者。"),
    operation: l("20 warm reads during the fault → evict L1 → 100 cold reads → clear fault, reset circuit, evict L1 → one read.", "故障期间 20 次热读 → 驱逐 L1 → 100 次冷读 → 清除故障、重置熔断、驱逐 L1 → 再读一次。"),
    assertions: l("Warm phase: loads unchanged. Cold phase: all 100 return the title; loads +1; `fallback.origin{reason=redis_unavailable} == 1`. Recovery: loads still +1; one read with `source=l2`.", "热读阶段：加载次数不变。冷读阶段：100 个都返回标题；加载 +1；`fallback.origin{reason=redis_unavailable} == 1`。恢复阶段：加载仍为 +1；一次 `source=l2` 的读取。"),
    whyAssertionsProve: l("+1 across 100 readers proves local single-flight still coalesces when the distributed layer is gone; the recovery read proves the earlier L2 entry survived.", "100 个读者只 +1，证明分布式层失效时本地 single-flight 仍在合并；恢复后的读取证明之前的 L2 条目仍在。"),
    wouldFailIf: l("The fallback bypassed `LocalSingleFlight`, or the circuit never reopened.", "回退绕过了 `LocalSingleFlight`，或熔断器从不重新闭合。"),
    doesNotProve: l("A real Redis outage (see `aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards`), or that admission still works (admission uses a separate Redis connection; lab C08 showed join 202 → CONFIRMED during the read-cache fault).", "不能证明真实 Redis 故障（见 `aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards`），也不能证明准入仍可用（准入使用独立的 Redis 连接；实验 C08 显示读缓存故障期间报名 202 → CONFIRMED）。"),
    run: ACT + "EventDetailCacheIntegrationTests#whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad",
    interviewAngle: l("\"What happens when your cache is down?\" — Reads degrade to L1 then a bounded origin load (single-flight + bulkhead of 8 permits); writes and admission are unaffected because the cache never authorizes anything.", "“缓存挂了会怎样？”——读取降级到 L1，然后是有界的源加载（single-flight + 8 个许可的舱壁）；写入和准入不受影响，因为缓存从不授权任何操作。"),
    steps: [
      { label: l("Fault on", "开启故障"), detail: l("Read-cache client throws.", "读缓存客户端抛异常。") },
      { label: l("Warm reads", "热读"), detail: l("L1 hit, Redis never called.", "L1 命中，从不调用 Redis。"), expectedState: l("loads +0", "加载 +0") },
      { label: l("Cold burst", "冷读突发"), detail: l("100 readers → one leader → fallback load.", "100 个读者 → 一个 leader → 回退加载。"), expectedState: l("loads +1", "加载 +1") },
      { label: l("Recover", "恢复"), detail: l("Clear fault; L2 serves.", "清除故障；L2 提供服务。"), expectedState: l("source l2", "来源 l2") },
    ],
    predict: {
      question: l("How many PostgreSQL loads do the 100 simultaneous cold reads cause while Redis is unavailable?", "Redis 不可用时，100 个同时的冷读会导致多少次 PostgreSQL 加载？"),
      answer: l("One. Local single-flight elects one leader; the other 99 wait for its result.", "一次。本地 single-flight 选出一个 leader；其余 99 个等待它的结果。"),
    },
    productionRefs: ["ev.rebuild-distributed-lock", "ev.local-single-flight"],
    prereqLessons: ["m16-timeouts-isolation-degradation", "m09-bounded-wait-bulkhead"],
  },

  // ------------------------------------------------------------------ 18. cache penetration / fence growth
  {
    id: "wt.penetration-zero-fence-ttl",
    testId: "RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent",
    kind: "integration",
    guarantee: l(
      "A fence initialised to revision 0 (an id that does not exist) gets a TTL of at most 30 s, while a real fence (revision ≥ 1) has no TTL (`PTTL = -1`).",
      "初始化为 revision 0 的 fence（不存在的 id）会获得最多 30 秒的 TTL，而真实 fence（revision ≥ 1）没有 TTL（`PTTL = -1`）。"
    ),
    withoutImplementation: l("This is the regression test of a real defect: before the fix, every distinct unknown id left one permanent key (`...:fence` = 0). Lab C12 measured net +1002 keys for 1000 ids and +7000 for 7000 ids (runs `20261130-203350-c12-80e9`, `20261130-203515-c12-12f5`).", "这是一个真实缺陷的回归测试：修复前，每个不同的未知 id 都会留下一个永久 key（`...:fence` = 0）。实验 C12 测得 1000 个 id 净增 1002 个 key、7000 个 id 净增 7000 个（运行 `20261130-203350-c12-80e9`、`20261130-203515-c12-12f5`）。"),
    whyNecessary: l("The defect passed 362 tests because each key was individually correct; the leak was only visible in aggregate. This test pins the exact property that bounds the aggregate.", "这个缺陷通过了 362 个测试，因为每个 key 单独看都是正确的；泄漏只在总体上可见。本测试锁定了限制总量的那个性质。"),
    realDeps: l("Real Redis with `rc-init-fence.lua`; a raw `StringRedisTemplate` reads `PTTL`.", "带 `rc-init-fence.lua` 的真实 Redis；用原始 `StringRedisTemplate` 读取 `PTTL`。"),
    mockedDeps: l("None.", "没有 Mock。"),
    dataSetup: l("Two random UUIDs: `unknown` and `real`.", "两个随机 UUID：`unknown` 与 `real`。"),
    operation: l("`initFence(unknown, 0)`; `initFence(real, 3)`.", "`initFence(unknown, 0)`；`initFence(real, 3)`。"),
    assertions: l("`0 < PTTL(unknown fence) <= 30000`; `PTTL(real fence) == -1`.", "`0 < PTTL(unknown fence) <= 30000`；`PTTL(real fence) == -1`。"),
    whyAssertionsProve: l("The upper bound ties the TTL to 3 × the 10 s negative TTL; -1 proves real fences keep their protection against late stale writes.", "上限把 TTL 绑定为负缓存 TTL 10 秒的 3 倍；-1 证明真实 fence 仍保持对迟到陈旧写入的防护。"),
    wouldFailIf: l("The `PEXPIRE` lines were removed from `rc-init-fence.lua` (exactly the pre-fix state) or a TTL were put on every fence.", "从 `rc-init-fence.lua` 中删除 `PEXPIRE` 行（正是修复前的状态），或给所有 fence 都加 TTL。"),
    doesNotProve: l("That an expired zero fence is safe — sibling tests `anExpiredZeroFenceIsRecoveredNotTrusted` and `creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne` cover that. Nor protection from the two PostgreSQL statements each unknown id still costs (no edge rate limit).", "不能证明过期的零 fence 是安全的——同类测试 `anExpiredZeroFenceIsRecoveredNotTrusted` 和 `creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne` 覆盖了这点。也不防护每个未知 id 仍需的两条 PostgreSQL 语句（没有边缘限流）。"),
    run: ACT + "RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent",
    interviewAngle: l("A great 'bug I found' story: correct per key, unbounded in aggregate, found by an experiment that varied the input space and counted keys; fixed with a TTL only on revision-0 fences.", "一个很好的“我发现的 bug”故事：单个 key 正确，总量无界；通过改变输入空间并统计 key 数的实验发现；只给 revision-0 的 fence 加 TTL 修复。"),
    steps: [
      { label: l("Init zero fence", "初始化零 fence"), detail: l("SET 0 then PEXPIRE ttl.", "SET 0，然后 PEXPIRE ttl。"), expectedState: l("PTTL in (0, 30000]", "PTTL 在 (0, 30000]") },
      { label: l("Init real fence", "初始化真实 fence"), detail: l("SET 3, no expiry.", "SET 3，不过期。"), expectedState: l("PTTL = -1", "PTTL = -1") },
    ],
    predict: {
      question: l("If the event for the zero fence is created later, does its fence keep the TTL?", "如果零 fence 对应的活动之后被创建，它的 fence 还保留 TTL 吗？"),
      answer: l("No. `rc-invalidate.lua` raises it with a plain SET (revision ≥ 1), which removes the TTL.", "不会。`rc-invalidate.lua` 用普通 SET 把它提升（revision ≥ 1），这会移除 TTL。"),
    },
    productionRefs: ["ev.rc-init-fence-lua", "ev.populate-fence-recovery"],
    prereqLessons: ["m10-fence-key-growth", "m08-negative-caching-penetration"],
  },

  // ------------------------------------------------------------------ 19. transactional outbox
  {
    id: "wt.outbox-confirmed-row",
    testId: "DomainOutboxIntegrationTests#aConfirmedRegistrationWritesExactlyOneRegistrationConfirmedRowAtomically",
    kind: "contract",
    guarantee: l(
      "A confirmed registration writes **exactly one** `RegistrationConfirmed` row to `registration_domain_outbox` in the same transaction, with the contracted envelope (10 fields, payload of 4 fields, aggregate version 1, schema version 1, the MDC correlation id), and the committed counter moves only after commit.",
      "一次确认的报名在同一事务中向 `registration_domain_outbox` 写入**恰好一条** `RegistrationConfirmed` 行，带约定的信封（10 个字段、4 个字段的 payload、aggregate version 1、schema version 1、MDC 关联 id），且已提交计数器只在提交后增加。"
    ),
    withoutImplementation: l("A dual write (commit, then publish to Kafka) loses events when the process dies between the two — lab E14: 60 committed, 48 delivered, 12 missing for the direct variant vs 0 missing with the outbox.", "双写（先提交再发布到 Kafka）在两步之间进程崩溃时会丢事件——实验 E14：直接双写提交 60、送达 48、丢失 12；Outbox 方式丢失 0。"),
    whyNecessary: l("The outbox row is a public contract consumed by Debezium's Outbox Event Router and notification-service; a field rename would break consumers silently. This test pins both atomicity and shape.", "Outbox 行是一个公共契约，被 Debezium 的 Outbox Event Router 和 notification-service 消费；字段改名会悄无声息地破坏消费者。本测试同时锁定原子性和结构。"),
    realDeps: l("Real PostgreSQL (JSONB payload), Redis, the real join → consumer → fulfill path.", "真实 PostgreSQL（JSONB payload）、Redis，以及真实的 报名 → 消费者 → 履约 路径。"),
    mockedDeps: l("`JwtDecoder`, `TrailCatalogClient`; no Kafka or Debezium.", "`JwtDecoder`、`TrailCatalogClient`；没有 Kafka 或 Debezium。"),
    dataSetup: l("`MDC.put(correlationId, \"corr-42\")`; one event; user-a joins.", "`MDC.put(correlationId, \"corr-42\")`；一个活动；user-a 报名。"),
    operation: l("`RegistrationStreamTestSupport.pollOnce(consumer)` fulfils the registration.", "`RegistrationStreamTestSupport.pollOnce(consumer)` 完成报名履约。"),
    assertions: l("1 outbox row; columns aggregatetype `Registration`, aggregateid = registration id, type `RegistrationConfirmed`, aggregate_version 1, schema_version 1, correlation `corr-42`, causation null; payload JSON identical to the columns; envelope size 10, payload size 4; committed counter +1.", "1 条 Outbox 行；列 aggregatetype `Registration`、aggregateid = 报名 id、type `RegistrationConfirmed`、aggregate_version 1、schema_version 1、correlation `corr-42`、causation 为 null；payload JSON 与各列一致；信封 10 个字段，payload 4 个字段；已提交计数器 +1。"),
    whyAssertionsProve: l("Exact field counts make the contract closed (no accidental extra field such as an email); 'counted after the commit' proves the metric uses a transaction synchronization, not the insert.", "精确的字段数让契约封闭（不会意外多出 email 等字段）；“提交后计数”证明指标使用事务同步回调，而不是在插入时计数。"),
    wouldFailIf: l("`recordConfirmed` were called outside the fulfillment transaction, the envelope gained or lost a field, or the counter were incremented on insert.", "`recordConfirmed` 在履约事务之外被调用、信封增减了字段，或计数器在插入时就递增。"),
    doesNotProve: l("Delivery to Kafka (Debezium) and consumption — lab E03: 20 confirmed → 20 outbox → 20 Kafka → 20 inbox → 20 intents with equal id sets.", "不能证明投递到 Kafka（Debezium）和被消费——实验 E03：20 次确认 → 20 条 Outbox → 20 条 Kafka → 20 条 inbox → 20 个 intent，id 集合相等。"),
    run: ACT + "DomainOutboxIntegrationTests#aConfirmedRegistrationWritesExactlyOneRegistrationConfirmedRowAtomically",
    interviewAngle: l("Explain the outbox as 'turning a distributed write into a local one': the event is a row in the same transaction; delivery becomes at-least-once via CDC; consumers de-duplicate.", "把 Outbox 解释为“把分布式写变成本地写”：事件是同一事务中的一行；通过 CDC 变成至少一次投递；消费者负责去重。"),
    steps: [
      { label: l("Join + poll", "报名 + 轮询"), detail: l("Fulfillment transaction: insert, reserve, confirm, outbox insert, commit.", "履约事务：插入、预留、确认、插入 Outbox、提交。") },
      { label: l("Check columns", "检查列"), detail: l("Routing columns used by the Outbox Event Router.", "Outbox Event Router 使用的路由列。") },
      { label: l("Check envelope", "检查信封"), detail: l("Payload JSON equals the columns; closed field sets.", "payload JSON 与各列一致；字段集封闭。") },
      { label: l("Check metric", "检查指标"), detail: l("+1 after commit.", "提交后 +1。") },
    ],
    predict: {
      question: l("What `aggregate_version` does a cancellation of this registration get?", "这条报名被取消时 `aggregate_version` 是多少？"),
      answer: l("2 — see `aCancellationWritesRegistrationCancelledWithVersionTwoOnlyOnARealTransition`; the unique constraint on (aggregatetype, aggregateid, aggregate_version) prevents a second event for the same transition.", "2——见 `aCancellationWritesRegistrationCancelledWithVersionTwoOnlyOnARealTransition`；(aggregatetype, aggregateid, aggregate_version) 上的唯一约束防止同一状态转换产生第二个事件。"),
    },
    productionRefs: ["ev.domain-outbox-recorder", "ev.fulfill"],
    prereqLessons: ["m13-domain-outbox", "m13-dual-write"],
  },

  // ------------------------------------------------------------------ 20. outbox redelivery
  {
    id: "wt.outbox-redelivered-work-item",
    testId: "DomainOutboxIntegrationTests#aRedeliveredWorkItemYieldsNoSecondLogicalEvent",
    kind: "integration",
    guarantee: l("A redelivered stream work item for an already-confirmed registration produces **no second outbox row** and no second seat.", "已确认报名的 Stream 工作项被重新投递时，**不会产生第二条 Outbox 行**，也不会占第二个座位。"),
    withoutImplementation: l("If the event were emitted on every fulfillment attempt instead of only on the real transition, every redelivery would announce a second confirmation downstream.", "如果每次履约尝试都发出事件，而不是只在真实状态转换时发出，每次重投都会向下游宣布第二次确认。"),
    whyNecessary: l("Idempotency at the producer reduces duplicates at the source; the inbox at the consumer is the second line.", "生产者端的幂等从源头减少重复；消费者端的 inbox 是第二道防线。"),
    realDeps: l("Real Redis stream, PostgreSQL, consumer.", "真实 Redis Stream、PostgreSQL、消费者。"),
    mockedDeps: l("`JwtDecoder`, `TrailCatalogClient`.", "`JwtDecoder`、`TrailCatalogClient`。"),
    dataSetup: l("user-a joins and is confirmed (1 outbox row).", "user-a 报名并被确认（1 条 Outbox 行）。"),
    operation: l("`addWorkItem` adds a duplicate entry for (event, user-a); `pollOnce`.", "`addWorkItem` 为 (event, user-a) 添加一条重复消息；`pollOnce`。"),
    assertions: l("Outbox rows still 1; `seats_taken` 1.", "Outbox 行仍为 1；`seats_taken` 为 1。"),
    whyAssertionsProve: l("The duplicate reached `fulfill`, which returned `ALREADY_ACTIVE` before the transaction that writes the outbox row.", "重复消息到达 `fulfill`，它在写 Outbox 行的事务之前就返回了 `ALREADY_ACTIVE`。"),
    wouldFailIf: l("The outbox insert moved to `resolve` (after any fulfillment result).", "Outbox 插入被移到 `resolve` 中（在任意履约结果之后）。"),
    doesNotProve: l("Duplicates introduced later by Debezium or Kafka — handled by the inbox (lab E04: 810 duplicates, 0 extra effects).", "不能防止之后由 Debezium 或 Kafka 引入的重复——由 inbox 处理（实验 E04：810 次重复，0 个额外效果）。"),
    run: ACT + "DomainOutboxIntegrationTests#aRedeliveredWorkItemYieldsNoSecondLogicalEvent",
    interviewAngle: l("Shows you de-duplicate at both ends: events only on real state transitions, and an inbox on the consumer.", "说明你在两端都去重：只在真实状态转换时发事件，消费者端有 inbox。"),
    steps: [
      { label: l("Confirm once", "确认一次"), detail: l("1 outbox row.", "1 条 Outbox 行。") },
      { label: l("Duplicate work item", "重复工作项"), detail: l("Same (event, subject) re-added.", "重新添加相同的 (event, subject)。") },
      { label: l("Poll", "轮询"), detail: l("`ALREADY_ACTIVE` → XACK only.", "`ALREADY_ACTIVE` → 只 XACK。"), expectedState: l("still 1 row, seats 1", "仍为 1 行，座位 1") },
    ],
    predict: {
      question: l("Does the duplicate cause any SQL write?", "重复消息会导致任何 SQL 写入吗？"),
      answer: l("No; the active-registration lookup returns early before the transaction.", "不会；活跃报名查询在事务之前就提前返回。"),
    },
    productionRefs: ["ev.fulfill"],
    prereqLessons: ["m13-domain-outbox"],
  },

  // ------------------------------------------------------------------ 21. transactional inbox
  {
    id: "wt.inbox-fifty-concurrent",
    testId: "InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect",
    kind: "concurrency",
    guarantee: l(
      "50 threads processing the **same event id at the same instant** produce exactly 1 fresh result and 49 duplicates, and exactly one inbox row, one projection row and one notification intent.",
      "50 个线程在**同一时刻处理同一个事件 id**，只产生 1 个新结果和 49 个重复结果，并且恰好有 1 条 inbox 行、1 条投影行和 1 个通知 intent。"
    ),
    withoutImplementation: l("A check-then-insert inbox (`SELECT` then `INSERT`) lets several threads see 'not processed' and all apply the effect. The lab-only `UNSAFE_NO_INBOX` mode shows the duplicates (`theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot`).", "先查后插的 inbox（先 `SELECT` 再 `INSERT`）会让多个线程都看到“未处理”并全部执行效果。仅用于实验的 `UNSAFE_NO_INBOX` 模式展示了重复（`theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot`）。"),
    whyNecessary: l("Lab E04 used concurrency 1 (sequential duplicates); this is the test that proves the **concurrent** insert race is closed by the database primary key itself.", "实验 E04 使用并发度 1（顺序重复）；本测试证明**并发**插入竞态由数据库主键本身关闭。"),
    realDeps: l("Real PostgreSQL (notification_db schema via Flyway), the real `InboxEventProcessor` with its `TransactionTemplate`.", "真实 PostgreSQL（Flyway 建立的 notification_db 结构）、带 `TransactionTemplate` 的真实 `InboxEventProcessor`。"),
    mockedDeps: l("No Kafka: the processor is called directly; the halter is replaced by `TestHalterConfig` (not triggered here).", "没有 Kafka：直接调用处理器；halter 被 `TestHalterConfig` 替换（此处不触发）。"),
    dataSetup: l("One `RegistrationConfirmed` envelope (version 1) built by `Events.confirmed`.", "由 `Events.confirmed` 构造一个 `RegistrationConfirmed` 信封（version 1）。"),
    concurrencyControl: l("50 threads count down `ready`, wait on `go`, then call `processor.process(e)` together.", "50 个线程对 `ready` 倒数，在 `go` 上等待，然后一起调用 `processor.process(e)`。"),
    operation: l("50 concurrent `process(e)` calls.", "50 次并发的 `process(e)` 调用。"),
    assertions: l("fresh = 1, duplicates = 49; `inbox_events` 1; `registration_projection` 1; `notification_intents` 1.", "新结果 = 1，重复 = 49；`inbox_events` 1；`registration_projection` 1；`notification_intents` 1。"),
    whyAssertionsProve: l("Counting results (1 + 49 = 50) proves every thread finished cleanly; the losing inserts waited on the winner's row lock and then saw the conflict (`ON CONFLICT DO NOTHING` returns 0 rows) — no exception, no second effect.", "统计结果（1 + 49 = 50）证明每个线程都正常结束；失败的插入等待赢家的行锁，然后看到冲突（`ON CONFLICT DO NOTHING` 返回 0 行）——没有异常，也没有第二个效果。"),
    wouldFailIf: l("The inbox insert were not the first statement of the transaction, or used a separate transaction, or the unique key on (consumer, event_id) were missing.", "inbox 插入不是事务的第一条语句、使用了独立事务，或缺少 (consumer, event_id) 唯一键。"),
    doesNotProve: l("Behaviour after the 7-day inbox retention (a very late duplicate would be applied again, then guarded by `aggregate_version` and the intent's unique `source_event_id`).", "不能证明 7 天 inbox 保留期之后的行为（极晚的重复会被再次应用，然后由 `aggregate_version` 和 intent 的唯一 `source_event_id` 防护）。"),
    run: NOTIF + "InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect",
    interviewAngle: l("\"How does your consumer stay idempotent under concurrent redelivery?\" — Inbox row and effect in one transaction; the primary key decides; zero-row insert = duplicate; ack after commit.", "“并发重投下你的消费者如何保持幂等？”——inbox 行与效果在同一事务中；由主键决定；插入 0 行 = 重复；提交后再 ack。"),
    steps: [
      { label: l("Line up 50 threads", "50 个线程就位"), detail: l("All blocked on `go`.", "全部阻塞在 `go` 上。") },
      { label: l("Race the insert", "竞争插入"), detail: l("One transaction inserts the inbox row; the others block on its key.", "一个事务插入 inbox 行；其他事务在它的 key 上阻塞。") },
      { label: l("Winner commits", "赢家提交"), detail: l("Projection + intent committed with the inbox row.", "投影 + intent 与 inbox 行一起提交。"), expectedState: l("1/1/1 rows", "1/1/1 行") },
      { label: l("Losers resolve", "失败者结束"), detail: l("`ON CONFLICT DO NOTHING` → 0 rows → duplicate result.", "`ON CONFLICT DO NOTHING` → 0 行 → 重复结果。"), expectedState: l("49 duplicates", "49 个重复") },
    ],
    predict: {
      question: l("Do the 49 losing threads throw a unique-violation exception?", "49 个失败线程会抛唯一约束冲突异常吗？"),
      answer: l("No. `ON CONFLICT (consumer, event_id) DO NOTHING` turns the conflict into '0 rows inserted', which the processor reports as a duplicate.", "不会。`ON CONFLICT (consumer, event_id) DO NOTHING` 把冲突变成“插入 0 行”，处理器把它报告为重复。"),
    },
    productionRefs: ["ev.inbox-process"],
    prereqLessons: ["m13-inbox-idempotent-consumer"],
  },

  // ------------------------------------------------------------------ 22. duplicate Kafka delivery
  {
    id: "wt.kafka-ten-copies",
    testId: "KafkaConsumerIntegrationTest#tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates",
    kind: "integration",
    guarantee: l("Ten byte-identical records of one event on a **real Kafka topic** give one effect: `processed` +1, `duplicate` +9, one inbox row, one intent.", "在**真实 Kafka 主题**上同一事件的 10 条字节完全相同的记录只产生一个效果：`processed` +1、`duplicate` +9、1 条 inbox 行、1 个 intent。"),
    withoutImplementation: l("Each physical record would create a notification intent (10 notifications for one confirmation).", "每条物理记录都会创建一个通知 intent（一次确认发 10 条通知）。"),
    whyNecessary: l("Exercises the real listener container, deserialization, `MANUAL_IMMEDIATE` acks and metrics — the same path lab E04 drove with 810 duplicates on the running stack.", "覆盖真实的监听容器、反序列化、`MANUAL_IMMEDIATE` ack 和指标——正是实验 E04 在运行系统上用 810 次重复驱动的路径。"),
    realDeps: l("Real Kafka broker (`apache/kafka:4.2.2` Testcontainer), real PostgreSQL, real listener and processor.", "真实 Kafka broker（`apache/kafka:4.2.2` Testcontainer）、真实 PostgreSQL、真实监听器与处理器。"),
    mockedDeps: l("Spies on `FaultInjector`, `DltRecoverer`, `InboxEventProcessor` (real behaviour); lab endpoints enabled with a test key.", "对 `FaultInjector`、`DltRecoverer`、`InboxEventProcessor` 使用 Spy（真实行为）；实验接口用测试 key 启用。"),
    dataSetup: l("`@BeforeEach` waits until committed offsets reach the end offsets of all 3 partitions; `publisher.publishConfirmations(1, 9, 1)` publishes 1 event + 9 copies.", "`@BeforeEach` 等到 3 个分区的已提交 offset 都到达末尾 offset；`publisher.publishConfirmations(1, 9, 1)` 发布 1 个事件 + 9 个副本。"),
    operation: l("Wait until the duplicate counter rose by ≥ 9.", "等待重复计数器增加 ≥ 9。"),
    assertions: l("10 physical records; processed +1; inbox rows for the id 1; intents 1.", "10 条物理记录；processed +1；该 id 的 inbox 行 1；intent 1。"),
    whyAssertionsProve: l("Reading counters as deltas avoids interference from earlier tests that share the Spring context; matching physical copies to counters proves duplicates were **absorbed**, not simply absent.", "以增量方式读取计数器，避免共享 Spring 上下文的先前测试干扰；物理副本数与计数器匹配，证明重复是被**吸收**的，而不是根本没出现。"),
    wouldFailIf: l("The consumer ran in `UNSAFE_NO_INBOX` mode or the inbox insert were skipped.", "消费者运行在 `UNSAFE_NO_INBOX` 模式，或跳过了 inbox 插入。"),
    doesNotProve: l("Concurrency of duplicates (listener concurrency is 1) — see the 50-thread inbox test.", "不能证明重复的并发处理（监听器并发度为 1）——见 50 线程 inbox 测试。"),
    run: NOTIF + "KafkaConsumerIntegrationTest#tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates",
    interviewAngle: l("Pair it with E04's numbers: '810 duplicate deliveries produced 0 extra effects, and the duplicate counter equalled the physical copies.'", "与 E04 的数字搭配：“810 次重复投递产生 0 个额外效果，重复计数器等于物理副本数。”"),
    steps: [
      { label: l("Publish 10 copies", "发布 10 个副本"), detail: l("Same key, same bytes.", "相同 key、相同字节。") },
      { label: l("First copy", "第一个副本"), detail: l("Inbox row + effects; ack.", "inbox 行 + 效果；ack。"), expectedState: l("processed +1", "processed +1") },
      { label: l("9 copies", "9 个副本"), detail: l("0-row inbox insert → duplicate; ack.", "inbox 插入 0 行 → 重复；ack。"), expectedState: l("duplicate +9", "duplicate +9") },
    ],
    predict: {
      question: l("Are the 9 duplicate records acknowledged?", "这 9 条重复记录会被 ack 吗？"),
      answer: l("Yes — a duplicate is a successful no-op; acknowledging it lets the partition move on.", "会——重复是成功的空操作；ack 之后分区才能继续前进。"),
    },
    productionRefs: ["ev.listener-ack", "ev.inbox-process"],
    prereqLessons: ["m11-delivery-semantics", "m13-inbox-idempotent-consumer"],
  },

  // ------------------------------------------------------------------ 23. consumer crash after commit
  {
    id: "wt.kafka-crash-after-commit",
    testId: "KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
    kind: "fault-injection",
    guarantee: l("If the consumer **dies after the database commit but before the Kafka acknowledgment**, the restarted consumer receives the record again, counts it as a duplicate, and the effect exists exactly once.", "如果消费者**在数据库提交后、Kafka ack 前崩溃**，重启后的消费者会再次收到该记录，把它计为重复，效果恰好存在一次。"),
    withoutImplementation: l("Without the inbox the redelivery would create a second intent; with ack-before-commit a crash would lose the event instead.", "没有 inbox 时，重投会创建第二个 intent；如果先 ack 后提交，崩溃会导致事件丢失。"),
    whyNecessary: l("This is the canonical at-least-once window. The test uses the real fault hook placed exactly between commit and `acknowledgment.acknowledge()`.", "这是典型的至少一次窗口。测试使用恰好放在提交与 `acknowledgment.acknowledge()` 之间的真实故障钩子。"),
    realDeps: l("Real Kafka broker, PostgreSQL, listener container (stopped and restarted).", "真实 Kafka broker、PostgreSQL、监听容器（停止并重启）。"),
    mockedDeps: l("`ProcessHalter` replaced by `TestHalterConfig`: instead of `Runtime.halt(137)` it counts and throws `SimulatedHalt`, which stops the container. In the lab (E06) the real halt with exit 137 is used.", "`ProcessHalter` 被 `TestHalterConfig` 替换：它不调用 `Runtime.halt(137)`，而是计数并抛出 `SimulatedHalt`，从而停止容器。在实验 E06 中使用真实的 exit 137 halt。"),
    dataSetup: l("`faults.arm(CRASH_AFTER_COMMIT, 1)`; record counters.", "`faults.arm(CRASH_AFTER_COMMIT, 1)`；记录计数器。"),
    operation: l("Publish one event → wait for the halt, the committed inbox row, and the container stop → assert not acknowledged → `container().start()`.", "发布一个事件 → 等待 halt、已提交的 inbox 行和容器停止 → 断言未 ack → `container().start()`。"),
    assertions: l("Not acknowledged before restart; afterwards acknowledged; inbox 1; intents 1; processed +1; duplicate +1.", "重启前未 ack；之后已 ack；inbox 1；intent 1；processed +1；duplicate +1。"),
    whyAssertionsProve: l("`duplicate +1` proves a real redelivery happened (the record came back) and that it was absorbed.", "`duplicate +1` 证明真实发生了重投（记录回来了），并且被吸收了。"),
    wouldFailIf: l("The ack moved before the transaction, or the inbox row were committed separately from the effects.", "ack 被移到事务之前，或 inbox 行与效果分开提交。"),
    doesNotProve: l("Real process death timing — lab E06 (`20261201-120935-e06-4b61`): exit 137, 6 snapshots with the effect already committed while down, restarted process counted processed 0 / duplicate 1, redelivery 8.4 s.", "不能证明真实进程死亡的时序——实验 E06（`20261201-120935-e06-4b61`）：exit 137，宕机期间 6 次快照显示效果已提交，重启后的进程计数 processed 0 / duplicate 1，重投用时 8.4 秒。"),
    run: NOTIF + "KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
    interviewAngle: l("Walk the two crash points: before commit (nothing happened, redelivery applies once) and after commit (redelivery is a duplicate). Both end with one effect.", "讲两个崩溃点：提交前（什么都没发生，重投时应用一次）和提交后（重投是重复）。两者都以一个效果结束。"),
    steps: [
      { label: l("Arm fault", "布置故障"), detail: l("CRASH_AFTER_COMMIT once.", "CRASH_AFTER_COMMIT 一次。") },
      { label: l("Process", "处理"), detail: l("Transaction commits; `afterCommit()` halts.", "事务提交；`afterCommit()` halt。"), expectedState: l("inbox 1, offset not committed", "inbox 1，offset 未提交") },
      { label: l("Restart", "重启"), detail: l("Container starts; record redelivered.", "容器启动；记录被重投。") },
      { label: l("Absorb", "吸收"), detail: l("Inbox 0-row insert → duplicate → ack.", "inbox 插入 0 行 → 重复 → ack。"), expectedState: l("1 effect, duplicate +1", "1 个效果，duplicate +1") },
    ],
    predict: {
      question: l("After the restart, what do `processed` and `duplicate` increase by?", "重启后 `processed` 和 `duplicate` 分别增加多少？"),
      answer: l("processed +1 (the original attempt, counted after its commit) and duplicate +1 (the redelivery).", "processed +1（原始尝试，在提交后计数）和 duplicate +1（重投）。"),
    },
    productionRefs: ["ev.listener-ack", "ev.inbox-process"],
    prereqLessons: ["m13-crash-windows"],
  },

  // ------------------------------------------------------------------ 24. consumer crash before commit
  {
    id: "wt.inbox-crash-before-commit",
    testId: "InboxEventProcessorTest#aFailureAfterTheStatementsRollsEverythingBack",
    kind: "fault-injection",
    guarantee: l("A crash after the inbox, projection and intent statements but **before commit** leaves no row in any of the three tables, and the redelivered event is treated as a **first-time** event, not a duplicate.", "在 inbox、投影和 intent 语句之后、**提交之前**崩溃，三张表都不留任何行，重投的事件被当作**首次**事件，而不是重复。"),
    withoutImplementation: l("If the inbox row were committed in its own transaction first, the crash would leave 'processed' marked with no effect — the redelivery would be skipped as a duplicate and the effect lost forever.", "如果 inbox 行先在独立事务中提交，崩溃会留下“已处理”标记但没有效果——重投会被当作重复跳过，效果永远丢失。"),
    whyNecessary: l("The inbox is only correct if it shares the effect's transaction. This test is the negative proof of that coupling.", "inbox 只有与效果共享事务时才正确。本测试是这种耦合的反向证明。"),
    realDeps: l("Real PostgreSQL, real processor and transaction.", "真实 PostgreSQL、真实处理器与事务。"),
    mockedDeps: l("The halter throws `SimulatedHalt` (test config) at `beforeCommit()`.", "halter 在 `beforeCommit()` 处抛出 `SimulatedHalt`（测试配置）。"),
    dataSetup: l("`faults.arm(CRASH_BEFORE_COMMIT, 1)`; one confirmed envelope.", "`faults.arm(CRASH_BEFORE_COMMIT, 1)`；一个确认信封。"),
    operation: l("`process(e)` (throws), then `process(e)` again.", "`process(e)`（抛异常），然后再次 `process(e)`。"),
    assertions: l("First call throws `SimulatedHalt`; inbox, projection, intents all 0; retry `duplicate() == false`; inbox 1; intents 1.", "第一次调用抛出 `SimulatedHalt`；inbox、投影、intent 都为 0；重试 `duplicate() == false`；inbox 1；intent 1。"),
    whyAssertionsProve: l("'Not a duplicate' on retry is the key: it proves the first attempt left no trace at all.", "重试“不是重复”是关键：证明第一次尝试完全没有留下痕迹。"),
    wouldFailIf: l("The inbox insert used `REQUIRES_NEW` or autocommit.", "inbox 插入使用了 `REQUIRES_NEW` 或自动提交。"),
    doesNotProve: l("Process death (lab E05, `20261201-120912-e05-a044`: exit 137, 8 reads while down all showed inbox 0 / intents 0 / projections 0, then exactly one effect after restart, crash-to-effect 9.3 s).", "不能证明真实进程死亡（实验 E05，`20261201-120912-e05-a044`：exit 137，宕机期间 8 次读取都显示 inbox 0 / intent 0 / 投影 0，重启后恰好一个效果，从崩溃到效果 9.3 秒）。"),
    run: NOTIF + "InboxEventProcessorTest#aFailureAfterTheStatementsRollsEverythingBack",
    interviewAngle: l("\"Why not mark processed first?\" — because a crash would then lose the effect; the mark and the effect must commit together.", "“为什么不先标记已处理？”——因为那样崩溃会丢失效果；标记与效果必须一起提交。"),
    steps: [
      { label: l("Statements run", "执行语句"), detail: l("inbox, projection, intent inside the transaction.", "在事务中写入 inbox、投影、intent。") },
      { label: l("Crash before commit", "提交前崩溃"), detail: l("`SimulatedHalt` aborts; rollback.", "`SimulatedHalt` 中止；回滚。"), expectedState: l("0 / 0 / 0", "0 / 0 / 0") },
      { label: l("Redelivery", "重投"), detail: l("Processed as new.", "按新事件处理。"), expectedState: l("1 / 1 / 1, not duplicate", "1 / 1 / 1，不是重复") },
    ],
    predict: {
      question: l("Will the retry be reported as a duplicate?", "重试会被报告为重复吗？"),
      answer: l("No — the inbox row was rolled back with the effect.", "不会——inbox 行与效果一起被回滚了。"),
    },
    productionRefs: ["ev.inbox-process"],
    prereqLessons: ["m13-crash-windows", "m13-inbox-idempotent-consumer"],
  },

  // ------------------------------------------------------------------ 25. CDC outage and recovery
  {
    id: "wt.cdc-restart-during-outage",
    testId: "CdcKafkaConsumerTests#aRestartDuringAnOutageRedeliversTheRecordBecauseItsOffsetWasNeverCommitted",
    kind: "fault-injection",
    guarantee: l("When the CDC cache-invalidation consumer cannot apply a record (Redis failing) and the instance **stops mid-retry**, the offset was never committed, so a new consumer resumes from it and applies the record (fence 1 → 2) before committing.", "当 CDC 缓存失效消费者无法应用某条记录（Redis 故障）且实例**在重试中途停止**时，offset 从未提交，因此新的消费者从该位置恢复并应用记录（fence 1 → 2），然后再提交。"),
    withoutImplementation: l("With auto-commit or ack-on-receive, the invalidation would be lost; the cache would serve the old revision until TTLs and the reconciler caught up.", "如果自动提交或收到即 ack，失效消息会丢失；缓存会一直返回旧 revision，直到 TTL 和对账器追上。"),
    whyNecessary: l("Invalidations must be at-least-once like business events. This test combines an outage (Redis) with a restart — the realistic 'deploy during an incident' case.", "失效消息必须像业务事件一样至少一次。本测试把故障（Redis）与重启结合——现实中的“事故期间部署”场景。"),
    realDeps: l("Real Kafka broker, Redis, PostgreSQL; real `CdcCacheInvalidationConsumer`, health indicator.", "真实 Kafka broker、Redis、PostgreSQL；真实的 `CdcCacheInvalidationConsumer` 和健康指示器。"),
    mockedDeps: l("Redis failure simulated in the client by `controls.failRedisReads(60s)`; records built by `DebeziumRecords.updated(id, 1, 2)` in the real Debezium envelope shape.", "Redis 故障通过 `controls.failRedisReads(60s)` 在客户端模拟；记录由 `DebeziumRecords.updated(id, 1, 2)` 按真实 Debezium 信封结构构造。"),
    dataSetup: l("A warm event (L1, L2 at revision 1); an observer stack reading Redis directly.", "一个热活动（L1、L2 为 revision 1）；一个直接读取 Redis 的观察者栈。"),
    operation: l("Fault on → send the record → wait for ≥ 2 retries → stop container → clear fault → start container.", "开启故障 → 发送记录 → 等待 ≥ 2 次重试 → 停止容器 → 清除故障 → 启动容器。"),
    assertions: l("Not committed during retries; health UP with state STOPPED (informational, never makes the app unready); observer fence still 1; after restart fence 2, committed, state RUNNING.", "重试期间未提交；健康状态 UP、state 为 STOPPED（仅提示，绝不使应用不就绪）；观察者看到 fence 仍为 1；重启后 fence 2、已提交、state 为 RUNNING。"),
    whyAssertionsProve: l("The observer stack bypasses the simulated fault, so 'fence still 1' is a true reading of Redis, proving nothing partial was applied.", "观察者栈绕过模拟故障，因此“fence 仍为 1”是对 Redis 的真实读取，证明没有应用任何部分结果。"),
    wouldFailIf: l("`acknowledgment.acknowledge()` ran before `handle`, or the error handler skipped the record after a number of retries for Redis failures.", "`acknowledgment.acknowledge()` 在 `handle` 之前执行，或错误处理器在 Redis 故障若干次重试后跳过记录。"),
    doesNotProve: l("A Debezium/Kafka Connect outage — the record is produced directly to Kafka here. Lab E08 (`20261201-122025-e08-6eb4`) stopped Kafka Connect for 62 s: 0 downstream changes during, retained WAL peak 1188 KiB, alert fired 39 s after start, everything converged (51/51) afterwards.", "不能证明 Debezium/Kafka Connect 故障——这里记录是直接生产到 Kafka 的。实验 E08（`20261201-122025-e08-6eb4`）停止 Kafka Connect 62 秒：期间下游 0 变化，保留 WAL 峰值 1188 KiB，告警在开始后 39 秒触发，之后全部收敛（51/51）。"),
    run: ACT + "CdcKafkaConsumerTests#aRestartDuringAnOutageRedeliversTheRecordBecauseItsOffsetWasNeverCommitted",
    interviewAngle: l("\"What happens if Redis is down when an invalidation arrives?\" — L1 is cleared locally, the record is retried and the partition waits; the offset is committed only after success; a restart resumes from the uncommitted offset.", "“失效消息到达时 Redis 挂了怎么办？”——本地 L1 被清除，记录重试、分区等待；只有成功后才提交 offset；重启从未提交的 offset 恢复。"),
    steps: [
      { label: l("Redis failing", "Redis 故障"), detail: l("Apply throws `CacheRedisUnavailableException`; retries.", "应用时抛出 `CacheRedisUnavailableException`；重试。"), expectedState: l("offset not committed", "offset 未提交") },
      { label: l("Instance stops", "实例停止"), detail: l("Container stopped mid-retry.", "容器在重试中途停止。"), expectedState: l("fence still 1", "fence 仍为 1") },
      { label: l("Recover and restart", "恢复并重启"), detail: l("New consumer resumes at the committed offset.", "新的消费者从已提交 offset 处恢复。") },
      { label: l("Apply and commit", "应用并提交"), detail: l("fence 2 → ack.", "fence 2 → ack。"), expectedState: l("committed, RUNNING", "已提交，RUNNING") },
    ],
    predict: {
      question: l("Why must the record behind the stuck one wait (partition stall) instead of being processed?", "为什么卡住记录后面的记录必须等待（分区停滞），而不是被处理？"),
      answer: l("Committing a later offset would implicitly commit the stuck record too and lose it; Kafka offsets are per-partition positions, not per-record acks.", "提交后面的 offset 会隐式地把卡住的记录一起提交并丢失；Kafka offset 是按分区的位置，而不是按记录的 ack。"),
    },
    productionRefs: ["ev.cdc-consumer-apply"],
    prereqLessons: ["m12-cdc-cache-invalidation", "m11-retry-dlt-lag"],
  },

  // ------------------------------------------------------------------ 26. CDC reordering
  {
    id: "wt.cdc-reordered-revisions",
    testId: "CdcKafkaConsumerTests#duplicatesAndReorderedRevisionsEndAtTheHighestAndNeverLowerTheFence",
    kind: "integration",
    guarantee: l("Six CDC records with duplicated and out-of-order revisions (10, 12, 11, 12, 13, 11 as 'after' revisions) end with fence = 13 and L1 watermark = 13; nothing older is ever cached.", "6 条 revision 重复且乱序的 CDC 记录（after revision 依次为 10、12、11、12、13、11）最终 fence = 13、L1 水位线 = 13；任何更旧的值都不会被缓存。"),
    withoutImplementation: l("An invalidation that simply SET the fence to the record's revision would move it backwards on an old record, re-opening the stale-write window.", "如果失效操作只是把 fence SET 为记录的 revision，旧记录会让它倒退，重新打开陈旧写入窗口。"),
    whyNecessary: l("Debezium restarts replay changes and producers can duplicate; Kafka orders within a partition but the fence must also tolerate duplicates and replays.", "Debezium 重启会重放变更，生产者也可能重复；Kafka 只在分区内保序，fence 还必须容忍重复和重放。"),
    realDeps: l("Real Kafka, Redis (`rc-invalidate.lua`), Caffeine.", "真实 Kafka、Redis（`rc-invalidate.lua`）、Caffeine。"),
    mockedDeps: l("Synthetic Debezium envelopes (`DebeziumRecords.updated`).", "合成的 Debezium 信封（`DebeziumRecords.updated`）。"),
    dataSetup: l("A warm event at revision 1.", "一个 revision 为 1 的热活动。"),
    operation: l("Send the six records; wait until the last offset is committed.", "发送 6 条记录；等待最后一个 offset 被提交。"),
    assertions: l("fence 13; L1 watermark 13; L1 and L2 data empty.", "fence 13；L1 水位线 13；L1 与 L2 数据为空。"),
    whyAssertionsProve: l("The final 11 arriving after 13 left the fence at 13: the invalidation is a monotonic max, idempotent and order-insensitive.", "最后一条 11 在 13 之后到达，fence 仍为 13：失效是单调取最大值，幂等且与顺序无关。"),
    wouldFailIf: l("`rc-invalidate.lua` overwrote instead of comparing.", "`rc-invalidate.lua` 直接覆盖而不是比较。"),
    doesNotProve: l("Latency of convergence (lab E09 reproduces the 10, 12, 11, 12, 13 sequence on the stack: fence 10, 12, 12, 12, 13; 4 stale rebuild rejections).", "不能证明收敛延迟（实验 E09 在运行系统上复现 10、12、11、12、13 序列：fence 10、12、12、12、13；4 次陈旧重建被拒）。"),
    run: ACT + "CdcKafkaConsumerTests#duplicatesAndReorderedRevisionsEndAtTheHighestAndNeverLowerTheFence",
    interviewAngle: l("Version numbers turn 'exactly once, in order' into 'at least once, any order' — the fence makes invalidation a commutative max.", "版本号把“恰好一次、有序”变成“至少一次、任意顺序”——fence 让失效成为可交换的取最大值操作。"),
    steps: [
      { label: l("10, 12", "10、12"), detail: l("Applied; fence 12.", "被应用；fence 12。") },
      { label: l("11, 12", "11、12"), detail: l("NOOP; fence stays 12.", "NOOP；fence 保持 12。") },
      { label: l("13", "13"), detail: l("Applied; fence 13.", "被应用；fence 13。") },
      { label: l("11", "11"), detail: l("NOOP.", "NOOP。"), expectedState: l("fence 13", "fence 13") },
    ],
    predict: {
      question: l("What is the fence after the last record (revision 11)?", "最后一条记录（revision 11）之后 fence 是多少？"),
      answer: l("13 — the fence never decreases.", "13——fence 从不下降。"),
    },
    productionRefs: ["ev.cdc-consumer-apply"],
    prereqLessons: ["m12-cdc-cache-invalidation", "m10-version-fence"],
  },
]

const bundle: ContentBundle = { walkthroughs }

export default bundle
