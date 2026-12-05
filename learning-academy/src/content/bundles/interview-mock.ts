import type { ContentBundle, Difficulty, IncidentScenario, L, MockInterviewSet, Question, QuestionCategory } from "../schema"

/**
 * Mock interviews: a question pool (q.iv.*), six mock sets (A–F) and simulated production incidents.
 * Model answers are grounded in the Group Events code; anything hypothetical is labelled.
 */

const t = (en: string, zh: string): L => ({ en, zh })

interface OpenSpec {
  hints: L[]
  explanation: L
  rubric: L[]
  modelAnswer: L
  commonMistakes: L[]
  followUps: L[]
  refs?: string[]
  testIds?: string[]
  lessonId?: string
}

function openQ(id: string, category: QuestionCategory, difficulty: Difficulty, prompt: L, s: OpenSpec): Question {
  return { id, category, difficulty, format: "open", prompt, ...s }
}

// =============================================================================================
// Mode A — Intermediate Java backend
// =============================================================================================

const modeA: Question[] = [
  openQ("q.iv.a-concurrent-map", "java-concurrency", "intermediate",
    t("What is the difference between `HashMap`, `Collections.synchronizedMap` and `ConcurrentHashMap`? Where would `putIfAbsent` on a `ConcurrentHashMap` be the right tool?",
      "`HashMap`、`Collections.synchronizedMap` 和 `ConcurrentHashMap` 有什么区别？什么场景下 `ConcurrentHashMap` 的 `putIfAbsent` 是正确的工具？"),
    {
      hints: [t("Think about compound actions: check then put.", "想想复合操作：先检查再放入。")],
      explanation: t(
        "`HashMap` is not thread-safe. `synchronizedMap` locks every call but compound actions (check-then-put) still race unless you lock externally. `ConcurrentHashMap` allows concurrent reads/writes and offers atomic compound operations (`putIfAbsent`, `compute`). `LocalSingleFlight` uses `putIfAbsent(key, future)` so exactly one caller becomes the leader.",
        "`HashMap` 不是线程安全的。`synchronizedMap` 对每次调用加锁，但复合操作（先检查再放入）除非外部加锁，否则仍有竞态。`ConcurrentHashMap` 支持并发读写，并提供原子的复合操作（`putIfAbsent`、`compute`）。`LocalSingleFlight` 用 `putIfAbsent(key, future)` 保证只有一个调用者成为 leader。",
      ),
      rubric: [
        t("HashMap is unsafe under concurrent writes.", "HashMap 在并发写入下不安全。"),
        t("synchronizedMap: each call is atomic, compound actions are not.", "synchronizedMap：单次调用原子，复合操作不原子。"),
        t("ConcurrentHashMap provides atomic putIfAbsent/compute without a global lock.", "ConcurrentHashMap 提供原子的 putIfAbsent/compute，且没有全局锁。"),
        t("A concrete use: one leader per key (single-flight) or per-key state transitions (`compute` in `CaffeineEventCache`).", "具体用例：每个 Key 一个 leader（single-flight），或按 Key 的状态转换（`CaffeineEventCache` 中的 `compute`）。"),
      ],
      modelAnswer: t(
        "HashMap isn't thread-safe at all. synchronizedMap makes each method call atomic, but if I do containsKey then put, another thread can slip in between. ConcurrentHashMap gives me atomic compound operations like putIfAbsent and compute without one global lock. In my project, the local single-flight does putIfAbsent of a CompletableFuture: whoever gets null back is the leader and runs the load, everyone else waits on the existing future. The Caffeine cache also uses compute so the watermark check and the put happen together.",
        "要点：区分“单个调用原子”和“复合操作原子”。项目里的例子：`LocalSingleFlight#execute` 用 `putIfAbsent` 选出 leader；`CaffeineEventCache#putIfNewer` 用 `asMap().compute` 把水位检查和写入合成一个原子步骤。",
      ),
      commonMistakes: [
        t("\"ConcurrentHashMap locks the whole map.\" — It doesn't.", "“ConcurrentHashMap 锁整个 Map。”——并不会。"),
        t("Using `get` then `put` on a ConcurrentHashMap and calling it thread-safe.", "在 ConcurrentHashMap 上先 `get` 再 `put` 并称之为线程安全。"),
      ],
      followUps: [t("Why does `LocalSingleFlight` remove the entry with `remove(key, mine)` instead of `remove(key)`?", "为什么 `LocalSingleFlight` 用 `remove(key, mine)` 而不是 `remove(key)` 移除条目？")],
      refs: ["iv.local-single-flight", "iv.caffeine-put-if-newer"],
      testIds: ["LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce"],
      lessonId: "m09-local-single-flight",
    }),
  openQ("q.iv.a-transactional-pitfalls", "spring", "intermediate",
    t("What are common pitfalls with Spring's `@Transactional`? Why might a service use `TransactionTemplate` instead?",
      "Spring `@Transactional` 常见的坑有哪些？为什么某个服务可能改用 `TransactionTemplate`？"),
    {
      hints: [t("Self-invocation and proxies; which exceptions roll back.", "自调用与代理；哪些异常会回滚。")],
      explanation: t(
        "`@Transactional` works through a proxy: calling an annotated method from the same class bypasses it. By default only unchecked exceptions roll back. The boundary is the whole method, which can be too wide. `RegistrationFulfillmentService` uses `TransactionTemplate` to make the boundary explicit: the transaction covers only insert + `tryReserveSeat` + outbox insert, and it handles `DataIntegrityViolationException` outside it.",
        "`@Transactional` 通过代理生效：在同一个类中调用带注解的方法会绕过代理。默认只有非受检异常才回滚。事务边界是整个方法，可能太宽。`RegistrationFulfillmentService` 使用 `TransactionTemplate` 让边界显式化：事务只覆盖插入 + `tryReserveSeat` + outbox 插入，并在事务之外处理 `DataIntegrityViolationException`。",
      ),
      rubric: [
        t("Proxy-based: self-invocation is not transactional.", "基于代理：自调用不会开启事务。"),
        t("Default rollback only on RuntimeException/Error.", "默认只在 RuntimeException/Error 时回滚。"),
        t("Keep transactions short; no remote calls inside.", "事务要短；不要在事务中调用远程服务。"),
        t("TransactionTemplate gives an explicit, narrow boundary and lets you call setRollbackOnly.", "TransactionTemplate 提供显式、窄的边界，并可调用 setRollbackOnly。"),
      ],
      modelAnswer: t(
        "The big ones: it's proxy-based, so calling a transactional method from inside the same class doesn't start a transaction. Only unchecked exceptions roll back by default. And it's easy to make the transaction too wide — for example including a Redis call. In my fulfillment service I used TransactionTemplate so the transaction is exactly: insert the registration, run the conditional update, write the outbox row. If the update returns zero rows I call setRollbackOnly. The unique-violation handling runs outside, in a fresh transaction, to check whether a concurrent fulfillment won.",
        "可以补充：`EventRegistrationService#cancel` 也用 `TransactionTemplate`，并且 Redis 释放刻意放在事务提交之后，避免“Redis 已释放、数据库回滚”。",
      ),
      commonMistakes: [
        t("Putting the Redis call inside the DB transaction and assuming it rolls back.", "把 Redis 调用放进数据库事务里，并假设它会一起回滚。"),
        t("Annotating a private method.", "给 private 方法加注解。"),
      ],
      followUps: [t("Why is the Redis seat release in `cancel` done after the commit and not before?", "为什么 `cancel` 中的 Redis 座位释放放在提交之后而不是之前？")],
      refs: ["iv.fulfill", "iv.reg-cancel"],
      testIds: ["EventRegistrationGateTests#cancellationReleasesRedisOnlyAfterPostgresCommit"],
      lessonId: "m04-transactions-in-spring",
    }),
  openQ("q.iv.a-isolation", "database", "intermediate",
    t("Under READ COMMITTED, why is `UPDATE ... SET seats_taken = seats_taken + 1 WHERE seats_taken < capacity` safe, while `SELECT seats_taken` followed by an `UPDATE` in Java is not?",
      "在 READ COMMITTED 下，为什么 `UPDATE ... SET seats_taken = seats_taken + 1 WHERE seats_taken < capacity` 是安全的，而先 `SELECT seats_taken` 再在 Java 中 `UPDATE` 不安全？"),
    {
      hints: [t("What happens when a second UPDATE waits for the row lock?", "第二个 UPDATE 等待行锁时会发生什么？")],
      explanation: t(
        "The UPDATE takes a row lock; a concurrent UPDATE waits, and in PostgreSQL re-evaluates its WHERE clause against the newly committed row version before applying. So the check and the increment are one atomic step. With SELECT then UPDATE, both transactions can read the same value before either writes (lost update / oversell).",
        "UPDATE 会获取行锁；并发的 UPDATE 需要等待，在 PostgreSQL 中它会针对新提交的行版本重新评估 WHERE 条件后再执行。所以检查和递增是一个原子步骤。先 SELECT 再 UPDATE 时，两个事务可能在任何一方写入前读到同一个值（丢失更新/超卖）。",
      ),
      rubric: [
        t("Row lock serializes concurrent updates of the same row.", "行锁让同一行的并发更新串行化。"),
        t("The waiting UPDATE re-checks the predicate on the latest version.", "等待中的 UPDATE 会在最新版本上重新检查条件。"),
        t("Check the affected-row count (1 vs 0).", "检查影响行数（1 还是 0）。"),
        t("SELECT-then-UPDATE is a check-then-act race unless you lock (FOR UPDATE) or use SERIALIZABLE.", "SELECT 再 UPDATE 是检查再执行竞态，除非加锁（FOR UPDATE）或用 SERIALIZABLE。"),
      ],
      modelAnswer: t(
        "Because the conditional update does the check and the write in one statement under a row lock. If two transactions run it at once, the second waits for the first to commit, then re-evaluates seats_taken less than capacity on the new row before applying. So with one seat left, one gets a row count of one and the other zero. If I select first and decide in Java, both can read the same number before either writes, and I oversell. In the project, tryReserveSeat is exactly this, and the code checks that it returned one.",
        "补充：项目还有 `CHECK (seats_taken >= 0 AND seats_taken <= capacity)` 作为最后一道防线。",
      ),
      commonMistakes: [
        t("\"READ COMMITTED prevents lost updates.\" — Not for read-then-write in application code.", "“READ COMMITTED 防止丢失更新。”——对应用代码中的先读后写不成立。"),
        t("Ignoring the returned row count.", "忽略返回的影响行数。"),
      ],
      followUps: [t("When would you use SELECT ... FOR UPDATE instead?", "什么时候改用 SELECT ... FOR UPDATE？")],
      refs: ["iv.try-reserve", "iv.seats-check"],
      testIds: ["GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing"],
      lessonId: "m04-read-then-update",
    }),
  openQ("q.iv.a-optimistic-pessimistic", "database", "intermediate",
    t("Compare optimistic locking (version column) and pessimistic locking (SELECT ... FOR UPDATE). Which does this project use where?",
      "比较乐观锁（版本列）和悲观锁（SELECT ... FOR UPDATE）。本项目在哪里分别使用了什么？"),
    {
      hints: [t("Look at `lockConfirmedRegistrationId` and the read-cache revision.", "看 `lockConfirmedRegistrationId` 和读缓存的 revision。")],
      explanation: t(
        "Optimistic: no lock, detect conflict at write time and retry; good when conflicts are rare. Pessimistic: lock the row first; good when conflicts are common or a retry is expensive. Here: the seat update is a conditional atomic UPDATE (neither, really — a single-statement guard); `cancel` locks the confirmed row `FOR UPDATE` to name the domain event; the cache uses a revision for fencing, which is an optimistic idea applied to cache writes.",
        "乐观锁：不加锁，写入时检测冲突并重试；适合冲突少的场景。悲观锁：先锁行；适合冲突多或重试代价高的场景。本项目：座位更新是条件原子 UPDATE（严格说两者都不是，而是单语句守卫）；`cancel` 用 `FOR UPDATE` 锁住已确认的行以确定领域事件的聚合 id；缓存用 revision 做 fence，是乐观思想在缓存写入上的应用。",
      ),
      rubric: [
        t("Correct definitions and when each fits.", "正确的定义以及各自适用场景。"),
        t("Mentions retry cost and contention level.", "提到重试成本和争用程度。"),
        t("Maps to concrete project code (FOR UPDATE in cancel, revision fence).", "对应到项目代码（cancel 中的 FOR UPDATE、revision fence）。"),
      ],
      modelAnswer: t(
        "Optimistic locking doesn't lock; you read a version, and the update only succeeds if the version hasn't changed, otherwise you retry. It's great when conflicts are rare. Pessimistic locking takes the row lock up front with FOR UPDATE, which is better under heavy contention. In my project, the cancel path locks the confirmed registration FOR UPDATE so the id I put in the event is the row I cancel. The seat counter uses a single conditional update. And the cache uses a revision number to refuse stale writes — same idea as optimistic locking, applied to the cache.",
        "注意不要把 Hibernate `@Version` 说成项目中用了——项目的 revision 由数据库触发器维护。",
      ),
      commonMistakes: [t("Claiming JPA @Version is used here.", "声称这里使用了 JPA @Version。")],
      followUps: [t("Under a flash crowd, why is optimistic retry a bad fit for the seat counter?", "在抢购场景下，为什么乐观重试不适合座位计数器？")],
      refs: ["iv.reg-cancel", "iv.revision-trigger"],
      lessonId: "m04-locking-strategies",
    }),
  openQ("q.iv.a-partial-index", "database", "intermediate",
    t("Why is the uniqueness rule for registrations a partial unique index and not a plain UNIQUE constraint?",
      "为什么报名的唯一性规则是部分唯一索引，而不是普通的 UNIQUE 约束？"),
    {
      hints: [t("What should happen after a user cancels and joins again?", "用户取消后再次报名应该怎样？")],
      explanation: t(
        "`idx_event_registrations` is unique on `(event_id, participant_subject)` only `WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`. A user may have historical CANCELLED or FAILED rows and still join again; a plain UNIQUE would block that. The index enforces \"at most one active registration\" at the database level, which turns a concurrent duplicate fulfillment into a `DataIntegrityViolationException` that the code maps to ALREADY_ACTIVE.",
        "`idx_event_registrations` 只在 `WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')` 时对 `(event_id, participant_subject)` 唯一。用户可以有历史的 CANCELLED 或 FAILED 记录并再次报名；普通 UNIQUE 会阻止这种情况。该索引在数据库层面保证“最多一条有效报名”，并把并发重复履约转换成 `DataIntegrityViolationException`，代码将其映射为 ALREADY_ACTIVE。",
      ),
      rubric: [
        t("States the predicate (active statuses).", "说出条件（有效状态）。"),
        t("Explains re-join after cancel/failure.", "解释取消/失败后的重新报名。"),
        t("Database as the final guard for concurrent duplicates.", "数据库是并发重复的最终守卫。"),
        t("Mentions how the violation is handled in code.", "提到代码如何处理冲突。"),
      ],
      modelAnswer: t(
        "Because the rule is 'one active registration per user per event', not 'one row ever'. People cancel and join again, and failed attempts are kept as FAILED rows for the status endpoint. So the index only covers active statuses. It's also the last line of defence: if two consumers fulfil the same user at the same time, the second insert hits the index, and the code turns that into ALREADY_ACTIVE instead of an error.",
        "这类问题的关键是说出“业务规则 → 约束形状”的推导。",
      ),
      commonMistakes: [t("Enforcing uniqueness only in Java with a SELECT first.", "只在 Java 中先 SELECT 来保证唯一性。")],
      followUps: [t("Which other query needed its own index because the partial index cannot serve it?", "哪个查询因为部分索引无法支持而需要单独的索引？")],
      refs: ["iv.unique-index", "iv.fulfill"],
      testIds: ["EventRegistrationRepositoryTests#uniqueEventRegistrationTest", "GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration"],
      lessonId: "m04-modeling-constraints-indexes",
    }),
  openQ("q.iv.a-status-codes", "spring", "intermediate",
    t("The join endpoint can return 202, 200, 409 and 503. What does each mean, and why 202 rather than 201?",
      "Join 接口可能返回 202、200、409 和 503。分别是什么意思？为什么是 202 而不是 201？"),
    {
      hints: [t("Is the registration created when the response is sent?", "响应发出时报名记录已经创建了吗？")],
      explanation: t(
        "202 QUEUED: accepted for asynchronous processing — the Postgres row does not exist yet, so 201 Created would be a lie. 200: a duplicate join returns the current state (e.g. CONFIRMED). 409 with a reason (FULL, NOT_OPEN, CLOSED, CANCELLED): rejected at admission, nothing consumed. 503: Redis unavailable; the body carries `outcome` and `Retry-After`, and the client must read the status instead of assuming success or failure.",
        "202 QUEUED：已接受、异步处理——此时 Postgres 记录还不存在，所以 201 Created 不真实。200：重复 Join 返回当前状态（如 CONFIRMED）。409 带原因（FULL、NOT_OPEN、CLOSED、CANCELLED）：在准入时被拒，没有消耗任何资源。503：Redis 不可用；响应体带 `outcome` 和 `Retry-After`，客户端必须读取状态，不能假设成功或失败。",
      ),
      rubric: [
        t("202 = accepted, async; not created yet.", "202 = 已接受、异步；尚未创建。"),
        t("200 for an idempotent duplicate with current state.", "幂等重复时返回 200 和当前状态。"),
        t("409 business rejection with machine-readable reason.", "409 业务拒绝，带机器可读原因。"),
        t("503 = uncertain outcome; status read decides.", "503 = 结果不确定；以状态读取为准。"),
      ],
      modelAnswer: t(
        "202 means we accepted the request and queued it — the registration row doesn't exist yet, so 201 would be wrong. A duplicate join returns 200 with whatever the current state is. 409 is a business rejection with a reason like FULL or CLOSED, and nothing was consumed. 503 means Redis wasn't reachable; that's an unknown outcome, so the client reads the status endpoint rather than retrying or showing an error.",
        "加分点：说明前端从不把 202 显示为“已报名”，只有状态接口返回 CONFIRMED 才显示。",
      ),
      commonMistakes: [t("Returning 500 for a full event.", "活动满员时返回 500。"), t("Returning 201 before the row is committed.", "在记录提交前返回 201。")],
      followUps: [t("How does the client find out the final result?", "客户端如何得知最终结果？")],
      refs: ["iv.reg-join", "iv.reg-status"],
      testIds: ["GroupEventAmbiguousAdmissionTests#unknownOutcomeIsReportedWithRetryAfter"],
      lessonId: "m03-mvc-validation-errors",
    }),
  openQ("q.iv.a-redis-types", "redis", "intermediate",
    t("Which Redis data types does the registration path use, and why each one?", "报名路径使用了哪些 Redis 数据类型？各自为什么？"),
    {
      hints: [t("Counter, membership, event attributes, queue.", "计数器、成员关系、活动属性、队列。")],
      explanation: t(
        "String counter `groupevent:<id>:seats` (DECR/INCR); Set `groupevent:<id>:admitted` (SISMEMBER/SADD/SREM — O(1) duplicate check); Hash `groupevent:<id>:meta` (status, opensAt, closesAt via HMGET); Stream `groupevent:registrations` (XADD, consumer group, pending list, XCLAIM) plus a dead-letter stream capped by MAXLEN.",
        "String 计数器 `groupevent:<id>:seats`（DECR/INCR）；Set `groupevent:<id>:admitted`（SISMEMBER/SADD/SREM——O(1) 重复检查）；Hash `groupevent:<id>:meta`（通过 HMGET 读取 status、opensAt、closesAt）；Stream `groupevent:registrations`（XADD、消费者组、pending 列表、XCLAIM），以及用 MAXLEN 限长的死信 Stream。",
      ),
      rubric: [
        t("Names all four types with their keys.", "说出四种类型及其 Key。"),
        t("Explains why a Set (O(1) membership, idempotency).", "解释为什么用 Set（O(1) 成员检查、幂等）。"),
        t("Explains why a Stream rather than a List (consumer groups, pending entries, ack).", "解释为什么用 Stream 而不是 List（消费者组、pending、ack）。"),
      ],
      modelAnswer: t(
        "Four types. A string counter for remaining seats. A set of admitted user ids, so duplicate checks are O(1) and the release can be guarded by SREM's result. A hash with the event's status and registration window, so eligibility is decided without touching Postgres. And a stream for the queue — I chose a stream over a list because consumer groups give me a pending list, acknowledgements and the ability to claim entries from a dead consumer.",
        "可追问：为什么不用 List + BRPOPLPUSH？——Stream 自带消费者组和投递计数。",
      ),
      commonMistakes: [t("\"A List works the same.\" — No pending tracking or delivery count.", "“List 也一样。”——没有 pending 跟踪和投递计数。")],
      followUps: [t("What grows forever in this layout?", "这个布局中什么会无限增长？")],
      refs: ["iv.seatstore-keys", "iv.admit-lua"],
      lessonId: "m05-redis-data-types",
    }),
  openQ("q.iv.a-exceptions", "java-core", "intermediate",
    t("How are business rejections and infrastructure failures modelled as exceptions in the fulfillment path, and why does that matter?",
      "履约路径中，业务拒绝和基础设施故障是如何用异常建模的？为什么这很重要？"),
    {
      hints: [t("Look at what `resolve` catches.", "看 `resolve` 捕获了什么。")],
      explanation: t(
        "`fulfill` throws `EventRegistrationException` (with an `EventJoinReason`) or `EventNotFoundException` only for permanent business outcomes. `resolve` catches those two and fails permanently (FAILED row + compensation). Every other `RuntimeException` is caught in `handle` and treated as transient (retry by leaving the entry pending). Classification at the source avoids parsing messages and makes the safe default \"retry\".",
        "`fulfill` 只在永久业务结果时抛出 `EventRegistrationException`（带 `EventJoinReason`）或 `EventNotFoundException`。`resolve` 捕获这两种并按永久失败处理（FAILED 记录 + 补偿）。其他所有 `RuntimeException` 在 `handle` 中被捕获并视为暂时性（让消息保持 pending 来重试）。在源头分类避免了解析消息文本，并让安全的默认行为是“重试”。",
      ),
      rubric: [
        t("Typed business exception carries a machine-readable reason.", "类型化的业务异常携带机器可读的原因。"),
        t("Unknown exceptions default to retry.", "未知异常默认重试。"),
        t("Never classify by message text.", "绝不按消息文本分类。"),
      ],
      modelAnswer: t(
        "The fulfillment service only throws two exception types for permanent outcomes — a registration exception with a reason enum, and event-not-found. The consumer catches exactly those as permanent: write FAILED, compensate, acknowledge. Anything else is assumed transient and retried by leaving the entry pending. That way the safe default is retry, and I never parse exception messages, which can also contain user ids.",
        "补充：日志只记录异常类名和 subject 指纹（`SubjectFingerprint`），不记录原始 subject。",
      ),
      commonMistakes: [t("Catching Exception and acknowledging.", "捕获 Exception 后直接确认。")],
      followUps: [t("Why does the poller log only `e.getClass().getSimpleName()`?", "为什么轮询器只记录 `e.getClass().getSimpleName()`？")],
      refs: ["iv.consumer-resolve", "iv.poller"],
      testIds: ["GroupEventRegistrationRecoveryTests#logsNeverContainTheRawSubjectOrExceptionText"],
      lessonId: "m01-exceptions-optional",
    }),
  openQ("q.iv.a-n-plus-one", "database", "intermediate",
    t("\"My registrations\" shows each registration with its event title and dates. How do you avoid N+1 queries?", "“我的报名”页显示每条报名及其活动标题和日期。如何避免 N+1 查询？"),
    {
      hints: [t("JPQL constructor expression with a join.", "带 join 的 JPQL 构造器表达式。")],
      explanation: t(
        "`EventRegistrationRepository#findMineUpcoming` etc. use one JPQL join query with `select new MyEventRegistration(...)` plus one count query per page, never a query per row. The order is fixed in the query and ends in the id so paging is stable.",
        "`EventRegistrationRepository#findMineUpcoming` 等方法使用一条 JPQL join 查询和 `select new MyEventRegistration(...)`，每页再加一条 count 查询，绝不逐行查询。排序写死在查询中并以 id 结尾，保证分页稳定。",
      ),
      rubric: [
        t("Explains N+1 (one query for the list, one per row).", "解释 N+1（列表一条、每行一条）。"),
        t("Join / projection DTO solution.", "Join / 投影 DTO 方案。"),
        t("Stable total ordering for pagination.", "分页需要稳定的全序排序。"),
      ],
      modelAnswer: t(
        "N+1 is when you load the list in one query and then lazily load each event in its own query. I avoided it with a single join query that selects straight into a DTO with a constructor expression, plus one count query for the page. The ORDER BY is in the query and ends with the registration id, so offset pages are stable.",
        "可延伸：offset 分页在大表上的问题，以及项目把 keyset 分页列为未来改进。",
      ),
      commonMistakes: [t("\"Use FetchType.EAGER.\" — Often makes it worse.", "“用 FetchType.EAGER。”——往往更糟。")],
      followUps: [t("When would you switch to keyset pagination?", "什么时候改用 keyset 分页？")],
      lessonId: "m04-modeling-constraints-indexes",
    }),
  {
    id: "q.iv.a-future-timeout",
    category: "java-concurrency",
    difficulty: "intermediate",
    format: "single",
    prompt: t(
      "In `LocalSingleFlight`, a follower calls `leader.get(wait, NANOSECONDS)` and the wait expires. What happens to the leader's load?",
      "在 `LocalSingleFlight` 中，follower 调用 `leader.get(wait, NANOSECONDS)` 并且等待超时。leader 的加载会怎样？",
    ),
    options: [
      { id: "a", text: t("It continues; only this follower gives up and falls back to the origin once.", "继续执行；只有这个 follower 放弃，并回源一次。"), correct: true, why: t("`get` with a timeout throws `TimeoutException` for the caller only; the shared future is never cancelled. `EventDetailCache` then loads through the bulkhead once.", "带超时的 `get` 只对调用者抛出 `TimeoutException`；共享的 future 不会被取消。随后 `EventDetailCache` 经舱壁回源一次。") },
      { id: "b", text: t("The future is cancelled and all followers get CancellationException.", "future 被取消，所有 follower 收到 CancellationException。"), correct: false, why: t("Nothing calls `cancel`; the Javadoc says a follower that times out gives up alone.", "没有任何代码调用 `cancel`；Javadoc 写明超时的 follower 独自放弃。") },
      { id: "c", text: t("The follower becomes the new leader and the old leader stops.", "该 follower 成为新 leader，旧 leader 停止。"), correct: false, why: t("There is no leader hand-over; the old leader keeps running until it completes.", "没有 leader 交接；旧 leader 会一直运行到完成。") },
      { id: "d", text: t("The in-flight entry is removed so the next caller starts a second load immediately.", "进行中的条目被移除，下一个调用者立刻开始第二次加载。"), correct: false, why: t("The entry is removed only in the leader's `finally`.", "条目只在 leader 的 `finally` 中移除。") },
    ],
    hints: [t("Who owns the CompletableFuture?", "CompletableFuture 归谁所有？")],
    explanation: t(
      "Timeout on `get` is local to the waiting thread. Test `aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled` checks exactly this.",
      "`get` 的超时只影响等待中的线程。测试 `aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled` 正是验证这一点。",
    ),
    refs: ["iv.local-single-flight", "iv.detail-resolve"],
    testIds: ["LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled"],
    lessonId: "m02-executors-futures",
  },
  {
    id: "q.iv.a-scheduler-pool",
    category: "spring",
    difficulty: "intermediate",
    format: "decision",
    prompt: t(
      "activity-service has three `@Scheduled` jobs: the registration poller (1 s), the cache invalidation relay (200 ms) and the L1 reconciler (3 s). Spring Boot's default scheduler has one thread. What did the project do, and why?",
      "activity-service 有三个 `@Scheduled` 任务：报名轮询（1 秒）、缓存失效中继（200 ms）、L1 对账（3 秒）。Spring Boot 默认调度器只有一个线程。项目怎么做的？为什么？",
    ),
    options: [
      { id: "a", text: t("Set `spring.task.scheduling.pool.size: 4` so a slow relay batch cannot delay registrations.", "设置 `spring.task.scheduling.pool.size: 4`，避免慢的中继批次拖延报名。"), correct: true, why: t("The comment in `application.yaml` says exactly this: one shared thread would let a slow relay batch delay the registration poller.", "`application.yaml` 中的注释正是这样写的：共享一个线程会让慢的中继批次拖延报名轮询。") },
      { id: "b", text: t("Kept one thread; fixedDelay guarantees each job runs on time.", "保持一个线程；fixedDelay 保证每个任务准时运行。"), correct: false, why: t("fixedDelay only spaces runs of the same job; jobs still queue behind each other on one thread.", "fixedDelay 只控制同一任务两次运行的间隔；在一个线程上不同任务仍会互相排队。") },
      { id: "c", text: t("Moved every job to `@Async` methods.", "把所有任务改成 `@Async` 方法。"), correct: false, why: t("Not what the code does, and it would allow overlapping runs of the same job.", "代码不是这样做的，而且会允许同一任务重叠执行。") },
      { id: "d", text: t("Used Kafka to trigger the jobs.", "用 Kafka 触发这些任务。"), correct: false, why: t("Unrelated to scheduling contention.", "与调度争用无关。") },
    ],
    hints: [t("Read the comment above `pool.size`.", "读 `pool.size` 上方的注释。")],
    explanation: t(
      "Scheduler contention is a real, quiet failure mode: one thread means the slowest job sets the latency of the others. The relay also caps a batch at 1 s (`BATCH_BUDGET`).",
      "调度争用是一个真实而隐蔽的故障模式：只有一个线程时，最慢的任务决定了其他任务的延迟。中继还把每个批次限制在 1 秒内（`BATCH_BUDGET`）。",
    ),
    refs: ["iv.yaml-scheduler", "iv.relay-run-once"],
    lessonId: "m02-scheduler-contention",
  },
  {
    id: "q.iv.a-findbug-read-then-save",
    category: "database",
    difficulty: "intermediate",
    format: "findbug",
    prompt: t("This generic JPA code is meant to reserve a seat. What is the bug?", "这段通用 JPA 代码本意是预留座位。bug 在哪里？"),
    code: {
      lang: "java",
      generic: true,
      code: `@Transactional
public void reserve(UUID eventId) {
    GroupEvent e = repo.findById(eventId).orElseThrow();
    if (e.getSeatsTaken() < e.getCapacity()) {
        e.setSeatsTaken(e.getSeatsTaken() + 1);   // flushed at commit
    } else {
        throw new FullException();
    }
}`,
    },
    options: [
      { id: "a", text: t("Two transactions can read the same seatsTaken and both pass the check (lost update / oversell).", "两个事务可能读到相同的 seatsTaken 并都通过检查（丢失更新/超卖）。"), correct: true, why: t("Under READ COMMITTED both read N, both write N+1; the check was on stale data. Fix: conditional UPDATE, FOR UPDATE, or optimistic @Version + retry.", "在 READ COMMITTED 下两者都读到 N、都写 N+1；检查基于过期数据。修复：条件 UPDATE、FOR UPDATE，或乐观 @Version + 重试。") },
      { id: "b", text: t("`@Transactional` is missing rollbackFor.", "`@Transactional` 缺少 rollbackFor。"), correct: false, why: t("FullException being unchecked or checked does not cause oversell.", "FullException 是否受检与超卖无关。") },
      { id: "c", text: t("`findById` bypasses the transaction.", "`findById` 绕过了事务。"), correct: false, why: t("It runs inside the transaction; the problem is no lock.", "它在事务内运行；问题是没有加锁。") },
      { id: "d", text: t("Nothing — JPA dirty checking makes it atomic.", "没有问题——JPA 脏检查让它原子化。"), correct: false, why: t("Dirty checking writes the new value; it does not re-check the condition.", "脏检查只写入新值，不会重新检查条件。") },
    ],
    hints: [t("Replay two transactions step by step with one seat left.", "在只剩一个座位时，一步步回放两个事务。")],
    explanation: t(
      "Classic read-then-update race. The project's `tryReserveSeat` puts the condition in the UPDATE's WHERE clause and checks the row count.",
      "经典的先读后写竞态。项目的 `tryReserveSeat` 把条件放进 UPDATE 的 WHERE 子句并检查影响行数。",
    ),
    refs: ["iv.try-reserve"],
    lessonId: "m04-read-then-update",
  },
  openQ("q.iv.a-testing-layers", "testing", "intermediate",
    t("How do you decide between a unit test with Mockito and an integration test with Testcontainers? Give one example of each from this project.",
      "你如何在 Mockito 单元测试和 Testcontainers 集成测试之间做选择？各举一个本项目的例子。"),
    {
      hints: [t("Does correctness depend on your code's branching or on another system's semantics?", "正确性取决于你代码的分支，还是另一个系统的语义？")],
      explanation: t(
        "Mock when verifying your own decisions and ordering: `EventRegistrationGateTests#redisConnectionFailureBecomesUnavailableBeforePostgresIsCalled`. Use real infrastructure when correctness depends on its semantics: `GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats` (Lua atomicity), `EventRevisionTriggerTests` (a trigger).",
        "验证自己代码的决策和顺序时用 Mock：`EventRegistrationGateTests#redisConnectionFailureBecomesUnavailableBeforePostgresIsCalled`。正确性依赖外部系统语义时用真实基础设施：`GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats`（Lua 原子性）、`EventRevisionTriggerTests`（触发器）。",
      ),
      rubric: [
        t("Clear criterion (own logic vs external semantics).", "清晰的判断标准（自身逻辑 vs 外部语义）。"),
        t("One correct example of each.", "各一个正确例子。"),
        t("Mentions cost/speed trade-off.", "提到成本/速度的权衡。"),
      ],
      modelAnswer: t(
        "If I'm testing my own branching — like 'if Redis times out, don't touch Postgres' — a mock is perfect and fast. If correctness depends on how Redis or Postgres behaves — Lua atomicity, a partial unique index, a trigger — a mock just repeats my assumptions, so I use Testcontainers. Example: the gate tests mock the seat store; the two-hundred-users test runs against a real Redis.",
        "加分：说明 Testcontainers 慢，所以只在需要时使用。",
      ),
      commonMistakes: [t("Mocking Redis to test a Lua script.", "Mock Redis 来测试 Lua 脚本。")],
      followUps: [t("What can a Testcontainers test still not prove?", "Testcontainers 测试仍然证明不了什么？")],
      testIds: ["EventRegistrationGateTests#redisConnectionFailureBecomesUnavailableBeforePostgresIsCalled", "GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats"],
      lessonId: "m14-testcontainers",
    }),
]

// =============================================================================================
// Mode B — Amazon L4
// =============================================================================================

const modeB: Question[] = [
  openQ("q.iv.b-proud-project", "project", "l4",
    t("Tell me about a technical project you are proud of. (Ownership / Dive Deep)", "讲一个你引以为豪的技术项目。（Ownership / Dive Deep）"),
    {
      hints: [t("STAR: situation, task, action, result — with a real limitation.", "STAR：情境、任务、行动、结果——带一个真实的局限。")],
      explanation: t(
        "Use STAR with concrete actions in first person. Result should be measurable and honest (e.g. 1000-request burst, 0 oversold; 200 → 1 database loads). End with a limitation and what you would do next.",
        "用 STAR 结构，以第一人称讲具体行动。结果要可度量且诚实（例如 1000 请求突发、0 超卖；数据库加载 200 → 1）。最后讲一个局限和下一步。",
      ),
      rubric: [
        t("Clear business problem first.", "先讲清业务问题。"),
        t("\"I\" actions, specific decisions and why.", "以“我”为主语的具体决策及原因。"),
        t("Measured result with context (capstone, laptop).", "带背景的可度量结果（毕业项目、笔记本）。"),
        t("Names a limitation or a mistake.", "说出一个局限或失误。"),
      ],
      modelAnswer: t(
        "For my capstone I built group-event registration where a few seats can get a burst of joins. The task was no overselling, no duplicates, and fast feedback. I moved the admission decision into one Redis Lua script and made the database the final authority with a conditional update. The hard part was failure handling: consumer crashes, timeouts where we don't know if the script ran, and compensations that must not run twice — I used the stream acknowledgement itself as the idempotency token. I tested it against real Redis and Postgres, and in a local burst of a thousand users for a hundred seats we got exactly a hundred registrations. One thing I'd still fix is that a failed Redis release after a cancel leaves a seat unavailable until it's repaired.",
        "要点：Amazon 面试重视 Ownership 和 Dive Deep——要能深入到 XACK 作为幂等令牌这种细节，同时诚实说明毕业项目背景。",
      ),
      commonMistakes: [t("Using \"we\" for everything.", "全程用“我们”。"), t("No numbers, or inflated numbers.", "没有数字，或数字夸大。")],
      followUps: [t("What would you do differently?", "你会有什么不同的做法？"), t("What was the hardest bug?", "最难的 bug 是什么？")],
      refs: ["iv.admit-lua", "iv.release-ack-lua"],
    }),
  openQ("q.iv.b-bug-found", "project", "l4",
    t("Tell me about a bug that was hard to find. How did you find it, and how did you make sure it stays fixed? (Dive Deep)", "讲一个很难发现的 bug。你如何发现它，又如何确保它不再出现？（Dive Deep）"),
    {
      hints: [t("The fence-key growth found by C12.", "C12 发现的 fence Key 增长问题。")],
      explanation: t(
        "C12: each unknown id left a permanent revision-0 fence (net +7000 keys for 7000 ids). Found by an experiment that counted Redis keys across many distinct inputs; fixed by a TTL on zero fences only; regression tests added; re-run showed net +1.",
        "C12：每个未知 id 都留下一个永久的版本 0 fence（7000 个 id 净增 7000 个 Key）。由一个统计大量不同输入下 Redis Key 数的实验发现；只给零 fence 加 TTL 修复；增加回归测试；重跑后净增 1。",
      ),
      rubric: [
        t("Explains why normal tests missed it (each key correct, aggregate unbounded).", "解释为什么常规测试没发现（每个 Key 都正确，总量无界）。"),
        t("Evidence before/after with numbers.", "修复前后的数据证据。"),
        t("Why the fix is safe (creation raises fence, expired zero fence recovered from DB).", "为什么修复是安全的（创建时提升 fence，过期的零 fence 从数据库恢复）。"),
        t("Regression tests and re-run.", "回归测试和重跑。"),
      ],
      modelAnswer: t(
        "In my read cache, every event has a fence key with no TTL, so very late stale writes are still rejected. I ran an experiment that sent seven thousand random event ids to the public endpoint and counted Redis keys afterwards. We'd gained seven thousand permanent keys — for ids that don't exist, we were creating a revision-zero fence. Every key was individually correct, which is why code review and hundreds of tests missed it. I changed it so only revision-zero fences expire, checked the orderings where an event gets created later, added three regression tests, and re-ran the experiment: net one extra key.",
        "这个故事展示：用实验发现聚合层面的缺陷、用数据前后对比、思考修复的安全性。",
      ),
      commonMistakes: [t("Telling a bug story without evidence or a regression test.", "讲 bug 故事但没有证据或回归测试。")],
      followUps: [t("Why not just put a TTL on every fence?", "为什么不给每个 fence 都加 TTL？")],
      refs: ["iv.rc-init-fence-lua"],
      testIds: ["RedisReadCacheIntegrationTests#aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent"],
      lessonId: "m10-fence-key-growth",
    }),
  openQ("q.iv.b-mistake", "project", "l4",
    t("Tell me about a time you were wrong about the cause of a problem. (Earn Trust / Are Right, A Lot)", "讲一次你判断错问题原因的经历。（Earn Trust / Are Right, A Lot）"),
    {
      hints: [t("Case 7: connectors RUNNING, slots inactive.", "案例 7：连接器 RUNNING，复制槽 inactive。")],
      explanation: t(
        "Two E10 runs failed and looked like slow CDC / a product bug. In fact Kafka Connect had rebalanced; connectors reported RUNNING while both replication slots were inactive and no Kafka records existed. Fix: pipeline-streaming preflight (connector, slot active, consumer group members, mode), BLOCKED verdict; still open: product alert for slot inactive.",
        "两次 E10 运行失败，看起来像是 CDC 很慢/产品 bug。实际上 Kafka Connect 发生了再平衡；连接器显示 RUNNING，但两个复制槽都 inactive，且没有任何 Kafka 记录。修复：管道真实流动的预检（连接器、槽 active、消费者组成员、模式），结论改为 BLOCKED；仍未解决：产品侧对槽 inactive 的告警。",
      ),
      rubric: [
        t("Admits the initial wrong conclusion clearly.", "清楚承认最初的错误结论。"),
        t("Explains the evidence that changed the mind (zero Kafka records, slot inactive).", "说明改变判断的证据（0 条 Kafka 记录、槽 inactive）。"),
        t("Systemic fix, not just a restart.", "系统性修复，而不只是重启。"),
        t("States what is still open.", "说明仍未解决的问题。"),
      ],
      modelAnswer: t(
        "During my event-pipeline experiments, two runs failed and the second looked like the CDC path was taking thirty seconds — I first treated it as a product bug. When I checked the data path end to end, there were zero Kafka records at all, and Postgres showed both replication slots inactive, even though Kafka Connect reported everything RUNNING. A rebalance had left the tasks in a bad state. So my conclusion was wrong because I trusted a component's own status. I restarted Connect, then fixed the lab to check that the slot is actually active before and after every run, and to report BLOCKED instead of a misleading FAIL. The matching production alert still isn't written, and I say that openly.",
        "要点：承认错误、讲清证据、做系统性修复、诚实交代未完成部分。",
      ),
      commonMistakes: [t("Picking a fake mistake that is really a strength.", "选一个其实是优点的“假错误”。")],
      followUps: [t("What alert would have caught it?", "什么告警本可以发现它？")],
      refs: ["iv.alerts-wal"],
      lessonId: "m12-wal-retention-incident",
    }),
  openQ("q.iv.b-simpler-solution", "project", "l4",
    t("Tell me about a time you chose not to build something, or chose a simpler option. (Invent and Simplify / Frugality)", "讲一次你选择不构建某个东西或选择更简单方案的经历。（Invent and Simplify / Frugality）"),
    {
      hints: [t("No Redisson; no counter reconciler (D8).", "没有 Redisson；没有计数器对账任务（D8）。")],
      explanation: t(
        "Two good examples: (1) a 6-line compare-and-delete Lua unlock + SET NX PX instead of adding Redisson, because the fence protects writes; (2) deliberately no counter rebuild/reconciler because rebuilding from Postgres would ignore in-flight admissions (D8) — all releases are guarded instead.",
        "两个好例子：(1) 用 6 行比较删除 Lua 解锁 + SET NX PX，而不是引入 Redisson，因为写入由 fence 保护；(2) 刻意不做计数器重建/对账，因为从 Postgres 重建会忽略进行中的准入（D8）——改为所有释放都受保护。",
      ),
      rubric: [
        t("States the option rejected and the reason.", "说明被否决的方案及原因。"),
        t("Shows the risk of the complex option.", "说明复杂方案的风险。"),
        t("Acknowledges the cost of the simpler choice.", "承认简单方案的代价。"),
      ],
      modelAnswer: t(
        "One example: I needed a lock so only one instance rebuilds a cold cache entry. Redisson was the obvious choice, but I only needed best-effort single loading — the version fence already stops a stale write. So I used SET NX with an expiry, a random token, and a tiny compare-and-delete script. Another: I was tempted to add a job that resets the Redis seat counter from Postgres, but that would ignore admissions still in the stream and could oversell. I chose to guard every release instead and documented the remaining gap.",
        "Amazon 喜欢“简单但有理由”的决策，并且能说出代价。",
      ),
      commonMistakes: [t("Framing simplicity as laziness without reasoning.", "把简单说成偷懒，没有理由。")],
      followUps: [t("When would you add Redisson after all?", "什么情况下你最终会引入 Redisson？")],
      refs: ["iv.redis-lock", "iv.rc-unlock-lua"],
      lessonId: "m09-distributed-lock-lease",
    }),
  openQ("q.iv.b-inconclusive", "performance", "l4",
    t("Tell me about a time the data did not support the result you expected. (Are Right, A Lot / Insist on the Highest Standards)", "讲一次数据不支持你预期结果的经历。（Are Right, A Lot / Insist on the Highest Standards）"),
    {
      hints: [t("E15 relay vs CDC; C09 hot-key benchmark.", "E15 中继对比 CDC；C09 热点 Key 基准。")],
      explanation: t(
        "E15: 3 block pairs, 450 updates per mode; p50 110 vs 115 ms; the 95 % CI of the difference [-2.2, 17.3] ms crossed zero → INCONCLUSIVE. Reported honestly: CDC removed ~11.7 scans/s, didn't measurably change latency, added operational surface.",
        "E15：3 组配对、每种模式 450 次更新；p50 110 对 115 ms；差值 95% 置信区间 [-2.2, 17.3] ms 跨过 0 → INCONCLUSIVE。如实报告：CDC 减少了约 11.7 次/秒的表扫描，没有可测的延迟变化，增加了运维面。",
      ),
      rubric: [
        t("States the hypothesis and the method (blocks, n, randomisation).", "说明假设和方法（分组、样本量、随机化）。"),
        t("Reports the inconclusive result without spin.", "不加修饰地报告不确定的结果。"),
        t("Extracts a useful, true conclusion.", "提炼出有用且真实的结论。"),
      ],
      modelAnswer: t(
        "I expected CDC to invalidate the cache faster than my polling relay. I ran both modes in alternating blocks, 450 updates each, with random pauses so updates didn't line up with the poll interval. Median was 110 milliseconds for the relay and 115 for CDC, and the confidence interval of the difference crossed zero. So I recorded it as inconclusive instead of picking the run I liked. The true conclusion was: CDC removed about twelve polling scans a second, it didn't change latency measurably, and it added Kafka and Connect to operate.",
        "这体现高标准：不挑数据、方法清晰、结论克制。",
      ),
      commonMistakes: [t("Re-running until a nice number appears.", "反复运行直到出现好看的数字。")],
      followUps: [t("What would make the experiment conclusive?", "怎样才能让实验得出结论？")],
      lessonId: "m15-k6-benchmark-limits",
    }),
  openQ("q.iv.b-design-reservation-api", "system-design", "l4",
    t("Design an API for reserving a limited number of seats for an event. Focus on the write path and failure cases.", "设计一个为活动预留有限座位的 API。重点讲写路径和失败场景。"),
    {
      hints: [t("Start with requirements and invariants, then the simplest correct design, then scale.", "先讲需求和不变量，再讲最简单的正确设计，然后扩展。")],
      explanation: t(
        "Good L4 answer: clarify (capacity, burst size, one seat per user, cancel?), invariants (no oversell, no duplicate), simplest correct design (conditional UPDATE + partial unique index, idempotent POST), then when it breaks (hot row, pool) and the Redis-gate + async design, with status endpoint, 202, unknown outcomes, compensation.",
        "好的 L4 回答：澄清需求（容量、突发规模、每人一座、是否可取消），不变量（不超卖、不重复），最简单正确设计（条件 UPDATE + 部分唯一索引、幂等 POST），再讲何时失效（热点行、连接池）以及 Redis 闸门 + 异步设计，配合状态接口、202、未知结果和补偿。",
      ),
      rubric: [
        t("Asks clarifying questions and states invariants.", "提出澄清问题并说明不变量。"),
        t("Starts with a simple correct DB design.", "从简单正确的数据库设计开始。"),
        t("Identifies the bottleneck before adding Redis/queues.", "在引入 Redis/队列前先找出瓶颈。"),
        t("Handles retries, timeouts, idempotency and cancellation.", "处理重试、超时、幂等和取消。"),
        t("Mentions observability (pending, failures, latency).", "提到可观测性（pending、失败、延迟）。"),
      ],
      modelAnswer: t(
        "I'd first ask: how many seats, how big a burst, one seat per user, can people cancel? The invariants are no overselling and one active registration per user. The simplest correct version is a POST that runs one conditional update — increment where seats_taken is below capacity — plus a partial unique index, and returns 201 or 409. That's correct; it only struggles when a big burst fights over one row and the connection pool. If we expect that, I'd add a Redis admission gate with a Lua script and process admissions asynchronously from a stream, return 202 with a status endpoint, and keep the database as the authority. Then the failure cases: timeouts mean unknown outcome, retries must be idempotent, a failed fulfillment compensates the Redis seat exactly once, and I'd monitor pending entries and failures.",
        "关键：不要一上来就画 Redis + Kafka；先给出正确的简单方案，再用瓶颈驱动复杂度。",
      ),
      commonMistakes: [t("Jumping to microservices and Kafka without a bottleneck.", "没有瓶颈就跳到微服务和 Kafka。"), t("Ignoring the timeout/unknown-outcome case.", "忽略超时/未知结果的情况。")],
      followUps: [t("How do you add a waitlist?", "如何增加候补名单？"), t("How does the client learn the final result?", "客户端如何得知最终结果？")],
      refs: ["iv.try-reserve", "iv.admit-lua", "iv.reg-status"],
      lessonId: "m17-event-booking-design",
    }),
  openQ("q.iv.b-coding-counter", "java-concurrency", "l4",
    t("Coding discussion: implement an in-memory, thread-safe `tryReserve()` for N seats without `synchronized`. Then explain why this alone is not enough for a multi-instance service.",
      "编码讨论：不用 `synchronized`，实现一个内存中、线程安全的 N 座位 `tryReserve()`。然后解释为什么仅此不足以支撑多实例服务。"),
    {
      hints: [t("AtomicInteger and a CAS loop.", "AtomicInteger 和 CAS 循环。")],
      explanation: t(
        "A CAS loop on `AtomicInteger`: read, if 0 return false, `compareAndSet(cur, cur-1)` else retry. It's correct within one JVM only; several instances need a shared atomic decision (Redis script or DB conditional update), and in-memory state is lost on restart.",
        "在 `AtomicInteger` 上用 CAS 循环：读取，若为 0 返回 false，否则 `compareAndSet(cur, cur-1)`，失败则重试。它只在单个 JVM 内正确；多个实例需要共享的原子决策（Redis 脚本或数据库条件更新），而且内存状态在重启时丢失。",
      ),
      rubric: [
        t("Correct CAS loop that never goes negative.", "正确的 CAS 循环，永不为负。"),
        t("Explains why `decrementAndGet` then check-and-undo is weaker.", "解释为什么先 `decrementAndGet` 再检查回滚更弱。"),
        t("Single-JVM limitation and durability.", "单 JVM 局限与持久性。"),
        t("Maps to the Lua script as the distributed equivalent.", "对应到 Lua 脚本作为分布式等价物。"),
      ],
      modelAnswer: t(
        "I'd use an AtomicInteger and a compare-and-set loop: read the value, return false if it's zero, otherwise try to CAS it from current to current minus one, and loop if someone beat me. That never goes negative. But it only works inside one JVM. With two instances each has its own counter, so you'd sell twice the seats, and a restart loses the state. The distributed version of the same idea is the Redis Lua script — one atomic check-and-decrement in a shared place — with the database as the durable record.",
        "代码思路（通用示例）：`int cur; do { cur = seats.get(); if (cur <= 0) return false; } while (!seats.compareAndSet(cur, cur - 1)); return true;`",
      ),
      commonMistakes: [t("`if (seats.get() > 0) seats.decrementAndGet();` — check-then-act race.", "`if (seats.get() > 0) seats.decrementAndGet();`——检查再执行竞态。")],
      followUps: [t("What is the ABA problem and does it matter here?", "什么是 ABA 问题？这里有影响吗？")],
      lessonId: "m02-locks-atomics",
    }),
  openQ("q.iv.b-coding-lru", "caching", "l4",
    t("Coding discussion: how would you implement a simple LRU cache in Java? What does a production cache like Caffeine add on top?", "编码讨论：如何用 Java 实现一个简单的 LRU 缓存？像 Caffeine 这样的生产级缓存在此基础上增加了什么？"),
    {
      hints: [t("LinkedHashMap with accessOrder and removeEldestEntry; or HashMap + doubly linked list.", "带 accessOrder 和 removeEldestEntry 的 LinkedHashMap；或 HashMap + 双向链表。")],
      explanation: t(
        "LRU: `LinkedHashMap(cap, 0.75f, true)` overriding `removeEldestEntry`, or a HashMap + doubly linked list for O(1) get/put. Not thread-safe. Caffeine adds concurrency, W-TinyLFU admission (better hit rate than LRU), expiry policies (the project uses a custom `Expiry` for positive/negative TTL), size bounds, stats.",
        "LRU：`LinkedHashMap(cap, 0.75f, true)` 并重写 `removeEldestEntry`，或用 HashMap + 双向链表实现 O(1) 读写。非线程安全。Caffeine 增加了并发、W-TinyLFU 准入策略（命中率优于 LRU）、过期策略（项目用自定义 `Expiry` 区分正/负 TTL）、容量上限和统计。",
      ),
      rubric: [
        t("O(1) design with map + list or LinkedHashMap.", "用 Map + 链表或 LinkedHashMap 实现 O(1)。"),
        t("Thread-safety concern.", "线程安全问题。"),
        t("Production concerns: expiry, size, admission policy, metrics.", "生产问题：过期、容量、准入策略、指标。"),
      ],
      modelAnswer: t(
        "The quick version is a LinkedHashMap in access order with removeEldestEntry returning true above capacity. In an interview I'd also sketch a HashMap plus a doubly linked list so get and put are O(1). Neither is thread-safe. Caffeine adds safe concurrency, an admission policy that usually beats plain LRU, per-entry expiry — in my project negative entries expire after three seconds and normal ones after fifteen — size limits and statistics.",
        "可延伸：为什么项目仍在 Caffeine 之外加了版本水位（防止旧重建覆盖新数据）。",
      ),
      commonMistakes: [t("Forgetting to move an entry to the front on get.", "读取时忘记把条目移到最前面。")],
      followUps: [t("Why does the project keep a separate watermark cache next to the entries?", "为什么项目在条目之外还维护一个单独的水位缓存？")],
      refs: ["iv.caffeine-put-if-newer"],
      lessonId: "m08-caffeine-l1",
    }),
  openQ("q.iv.b-correctness", "project", "l4",
    t("How do you convince yourself and your reviewers that concurrent code is correct?", "你如何让自己和评审者相信并发代码是正确的？"),
    {
      hints: [t("Invariants, atomicity argument, then tests as evidence.", "不变量、原子性论证，再用测试作为证据。")],
      explanation: t(
        "State the invariant (capacity never exceeded), identify where it is enforced atomically (Lua script, conditional UPDATE, CHECK, unique index), reason about every interleaving/crash point, then show tests (real infrastructure, start gate, final-state assertions, deterministic gates) and their limits.",
        "说明不变量（容量绝不超出），找出原子地保证它的位置（Lua 脚本、条件 UPDATE、CHECK、唯一索引），推演每种交错/崩溃点，然后展示测试（真实基础设施、起跑门、最终状态断言、确定性闸门）及其局限。",
      ),
      rubric: [
        t("Invariant-first reasoning.", "以不变量为先的推理。"),
        t("Defence in depth (several layers enforce it).", "纵深防御（多层共同保证）。"),
        t("Tests framed as evidence with known limits.", "把测试定位为有已知局限的证据。"),
      ],
      modelAnswer: t(
        "I start from the invariant, say 'never more registrations than capacity', and find exactly where it's enforced atomically — here the Lua script, the conditional update and a check constraint, so it holds even if one layer has a bug. Then I walk through the crash points: before commit, after commit before ack, during compensation. Only then do tests come in, as evidence: real Redis and Postgres, many threads released together, assertions on the final state, and deterministic gates for rare races. And I'm explicit about what the tests don't prove.",
        "这是 L4 级别区分度很高的回答：先论证，再测试。",
      ),
      commonMistakes: [t("\"The tests pass, so it's correct.\"", "“测试通过了，所以是正确的。”")],
      followUps: [t("Which crash point was hardest to get right?", "哪个崩溃点最难处理正确？")],
      refs: ["iv.seats-check", "iv.release-ack-lua"],
      lessonId: "m07-failure-at-every-stage",
    }),
  {
    id: "q.iv.b-unknown-outcome",
    category: "project",
    difficulty: "l4",
    format: "decision",
    prompt: t(
      "A user presses Join and the API returns 503 with outcome UNKNOWN (Redis timed out). What should the frontend do?",
      "用户点击 Join，API 返回 503，outcome 为 UNKNOWN（Redis 超时）。前端应该怎么做？",
    ),
    options: [
      { id: "a", text: t("Read the registration status endpoint (bounded polling) and show what it says; never assume success or failure.", "读取报名状态接口（有限次数轮询），按其结果显示；绝不假设成功或失败。"), correct: true, why: t("A timeout does not prove the script did not run (`realRedisPauseShowsTheTimedOutAdmissionStillExecutes`). The status endpoint answers QUEUED if the user is admitted.", "超时不能证明脚本没有执行（`realRedisPauseShowsTheTimedOutAdmissionStillExecutes`）。如果用户已准入，状态接口会返回 QUEUED。") },
      { id: "b", text: t("Show \"Registration failed, please try again\".", "显示“报名失败，请重试”。"), correct: false, why: t("The user may already hold a seat; telling them it failed is wrong.", "用户可能已经占到座位；告诉他失败是错误的。") },
      { id: "c", text: t("Automatically retry the join in a tight loop until it succeeds.", "在紧密循环中自动重试 Join 直到成功。"), correct: false, why: t("Adds load during an incident; the design never auto-retries a join (D9).", "在故障期间增加负载；设计上从不自动重试 Join（D9）。") },
      { id: "d", text: t("Show \"You're registered\" because the server probably succeeded.", "显示“已报名”，因为服务器很可能成功了。"), correct: false, why: t("Never confirm optimistically; only CONFIRMED from the status read counts.", "绝不乐观确认；只有状态读取返回 CONFIRMED 才算。") },
    ],
    hints: [t("Unknown is a third state, not success or failure.", "未知是第三种状态，既不是成功也不是失败。")],
    explanation: t("Unknown outcomes are resolved by reading authoritative state, not by guessing or blind retry.", "未知结果要通过读取权威状态来解决，而不是猜测或盲目重试。"),
    refs: ["iv.reg-admit", "iv.reg-status"],
    testIds: ["GroupEventAmbiguousAdmissionTests#commandExecutedButClientTimedOutIsQueuedThenConfirmed"],
    lessonId: "m07-unknown-outcomes",
  },
  {
    id: "q.iv.b-consumer-order",
    category: "redis-streams",
    difficulty: "l4",
    format: "order",
    prompt: t("Put the steps of one successful registration in the correct order.", "把一次成功报名的步骤按正确顺序排列。"),
    orderItems: [
      t("Lua script: SISMEMBER, check meta and counter, then DECR + SADD + XADD", "Lua 脚本：SISMEMBER，检查元数据和计数器，然后 DECR + SADD + XADD"),
      t("API returns 202 QUEUED", "API 返回 202 QUEUED"),
      t("Consumer reads the entry with XREADGROUP (now pending)", "消费者用 XREADGROUP 读取消息（此时为 pending）"),
      t("Transaction: insert registration, tryReserveSeat = 1, confirm (+ outbox row if enabled), commit", "事务：插入报名、tryReserveSeat = 1、确认（启用时写 outbox 行）、提交"),
      t("XACK the stream entry", "XACK 该 Stream 消息"),
      t("Status endpoint now returns CONFIRMED", "状态接口此时返回 CONFIRMED"),
    ],
    hints: [t("The acknowledgement comes after the durable effect.", "确认在持久化副作用之后。")],
    explanation: t("Admission → 202 → read → commit → ack → status. Acknowledging before commit would lose registrations on a crash.", "准入 → 202 → 读取 → 提交 → 确认 → 状态。若在提交前确认，崩溃时会丢失报名。"),
    refs: ["iv.admit-lua", "iv.consumer-resolve", "iv.fulfill"],
    lessonId: "m06-consumer-loop",
  },
  openQ("q.iv.b-explain-simply", "caching", "l4",
    t("Explain your caching design to a non-technical product manager in under a minute.", "用不到一分钟向非技术产品经理解释你的缓存设计。"),
    {
      hints: [t("Analogy, user impact, the one trade-off.", "类比、用户影响、一个权衡。")],
      explanation: t("Communication: plain words, user-visible effect, honest trade-off (a few seconds of possible staleness on event descriptions; seats never affected).", "沟通能力：用平实的语言，讲用户可见的效果，诚实说明权衡（活动描述可能有几秒陈旧；座位不受影响）。"),
      rubric: [
        t("No jargon or explains it immediately.", "不用术语，或立即解释术语。"),
        t("States the user benefit.", "说明用户收益。"),
        t("States the trade-off and why it's acceptable.", "说明权衡以及为何可以接受。"),
      ],
      modelAnswer: t(
        "Event pages are read much more often than they change, so we keep a copy close to the servers instead of asking the database every time. When an organiser changes an event, we tell every server to throw its copy away, usually within a fraction of a second, and there's a safety check every few seconds in case a message is lost. The trade-off is that a description might be a few seconds old in a rare failure. Seat availability never comes from this copy, so it can't cause someone to get a seat that doesn't exist.",
        "要点：PM 关心用户影响和风险，不关心 Caffeine 或 Lua。",
      ),
      commonMistakes: [t("Listing L0/L1/L2/L3 to a PM.", "向 PM 罗列 L0/L1/L2/L3。")],
      followUps: [t("What would you tell the PM if the database became slow?", "如果数据库变慢，你会如何告诉 PM？")],
    }),
  openQ("q.iv.b-deliver-limitations", "project", "l4",
    t("You shipped with known limitations. How did you decide what was good enough? (Deliver Results / Bias for Action)", "你在已知局限下交付了。你如何判断什么是“足够好”？（Deliver Results / Bias for Action）"),
    {
      hints: [t("Correctness invariants vs. operational gaps; documented limitations.", "正确性不变量 vs 运维缺口；记录在案的局限。")],
      explanation: t(
        "Separate must-hold invariants (no oversell, no duplicate, no lost registration) from operational gaps that are visible and repairable (seat short after failed release with a metric; no DLQ replay; no counter rebuild). Ship when invariants are enforced and tested, and the gaps are measured, documented, and have a repair path.",
        "区分必须成立的不变量（不超卖、不重复、不丢报名）和可见且可修复的运维缺口（释放失败后少一个座位但有指标；没有 DLQ 重放；没有计数器重建）。当不变量被保证且经过测试、缺口被度量、记录并有修复路径时就交付。",
      ),
      rubric: [
        t("Clear line between invariants and acceptable gaps.", "清晰区分不变量和可接受的缺口。"),
        t("Each gap is observable (metric) and documented.", "每个缺口都可观测（指标）并有文档。"),
        t("A plan for the next step.", "有下一步计划。"),
      ],
      modelAnswer: t(
        "I drew a line between things that must never break and things that can be visible and repaired. Overselling, duplicate registrations and losing a registration were must-never, so those are enforced in several layers and tested. Other gaps I accepted but made visible: if a Redis release after a cancel fails, a metric counts it and the repair is documented; the dead-letter stream has no replay tool yet. All of these are written in the architecture document with the next steps in priority order.",
        "Amazon 重视在不牺牲核心质量的前提下交付，并对剩余风险透明。",
      ),
      commonMistakes: [t("Claiming there were no limitations.", "声称没有任何局限。")],
      followUps: [t("Which limitation would you fix first and why?", "你会先修复哪个局限？为什么？")],
      refs: ["iv.reg-release-redis"],
      lessonId: "m16-incidents-postmortems-adr",
    }),
]

// =============================================================================================
// Mode C — L5 stretch
// =============================================================================================

const modeC: Question[] = [
  openQ("q.iv.c-capacity", "system-design", "l5",
    t("Estimate: a popular event gets 200,000 join attempts in 10 seconds for 5,000 seats. Where are the bottlenecks in this design, and what would you measure first?",
      "估算：一个热门活动在 10 秒内收到 20 万次 Join 请求，只有 5000 个座位。本设计的瓶颈在哪里？你会先测量什么？"),
    {
      hints: [t("20k RPS on one Redis key set; 5k DB writes; one consumer at batch 10 per 1 s poll.", "单组 Redis Key 上 2 万 RPS；5000 次数据库写入；一个消费者每 1 秒轮询 10 条。")],
      explanation: t(
        "~20k req/s at the edge. Redis Lua admission per request is small, but all requests for one event hit one key set on a single Redis thread — and auth/JWT and HTTP overhead on the app tier likely dominate. Only 5,000 admissions reach the stream. The consumer is the obvious limiter: batch 10 per 1 s poll per instance means ~10 confirmations/s per instance → 5,000 would take ~8 minutes on one instance. Measure: app CPU and request latency, Redis ops/s and latency, stream pending and fulfillment latency, DB transaction time and pool waits.",
        "边缘约 2 万 req/s。每次 Lua 准入很轻，但同一活动的所有请求都打在单个 Redis 线程的一组 Key 上——而应用层的认证/JWT 和 HTTP 开销可能才是主要成本。只有 5000 个准入进入 Stream。消费者是明显的瓶颈：每个实例每 1 秒轮询 10 条，约每秒 10 个确认 → 单实例确认 5000 个约需 8 分钟。测量：应用 CPU 和请求延迟、Redis ops/s 与延迟、Stream pending 与履约延迟、数据库事务时间和连接池等待。",
      ),
      rubric: [
        t("Does the arithmetic (RPS, admissions, consumer rate).", "做算术（RPS、准入数、消费速率）。"),
        t("Spots the consumer batch/poll limit as the first bottleneck for confirmation latency.", "发现消费者批量/轮询限制是确认延迟的首个瓶颈。"),
        t("Considers single Redis thread and hot keys.", "考虑单 Redis 线程和热点 Key。"),
        t("Proposes measurements before changes.", "在改动前提出测量方案。"),
        t("Separates admission latency from confirmation latency.", "区分准入延迟和确认延迟。"),
      ],
      modelAnswer: t(
        "Twenty thousand requests a second for ten seconds, but only five thousand can be admitted. Admission is one small Lua script, but every request for this event goes to the same keys on one Redis thread, and before that each request pays for HTTP and JWT validation, so I'd expect the app tier to need horizontal scaling first. The bigger surprise is confirmation: the consumer reads ten entries per one-second poll, so one instance confirms about ten a second — five thousand would take around eight minutes. Users would see 'queued' for a long time. I'd measure app CPU and latency, Redis latency, stream pending and admission-to-confirm latency, and database transaction time. Then I'd raise the batch size, use blocking reads instead of a fixed poll, and run several consumers.",
        "L5 关键：能从配置推导出 “10 条/秒/实例” 这一非显然瓶颈，并区分“准入快”与“确认慢”。所有数字是推算，不是测量。",
      ),
      commonMistakes: [t("Assuming Redis is the bottleneck without arithmetic.", "不做算术就假设 Redis 是瓶颈。"), t("Ignoring confirmation latency.", "忽略确认延迟。")],
      followUps: [t("How many consumer instances would you need to confirm 5,000 in under a minute, and what new contention appears?", "要在一分钟内确认 5000 个需要多少消费者实例？会出现什么新的争用？")],
      refs: ["iv.yaml-consumer", "iv.consumer-read"],
      lessonId: "m17-requirements-estimation",
    }),
  openQ("q.iv.c-10x", "system-design", "l5",
    t("Traffic grows 10× across many events. What breaks first, and what is your plan?", "流量在许多活动上增长 10 倍。什么先坏？你的计划是什么？"),
    {
      hints: [t("Single Redis, stream never trimmed, single consumer group throughput, offset pagination, single broker.", "单个 Redis、Stream 从不裁剪、单消费者组吞吐、offset 分页、单 broker。")],
      explanation: t(
        "Likely order: consumer throughput/confirmation latency; Redis memory growth from the untrimmed stream and admitted sets; single Redis CPU; DB connection pool on the fulfillment path; Kafka single broker (if events enabled). Plan: measure, then batch/blocking reads + more consumers, XTRIM/MINID, Redis Cluster with hash tags per event and per-shard streams, read replicas for reads, partition by event.",
        "可能的顺序：消费者吞吐/确认延迟；未裁剪的 Stream 和已准入集合导致 Redis 内存增长；单 Redis CPU；履约路径上的数据库连接池；Kafka 单 broker（如启用事件）。计划：先测量，然后批量/阻塞读取 + 更多消费者、XTRIM/MINID、带每活动 hash tag 和分片 Stream 的 Redis Cluster、读副本、按活动分区。",
      ),
      rubric: [
        t("Prioritised list with reasoning, not a random list.", "有推理的优先级列表，而不是随意罗列。"),
        t("Mentions the untrimmed stream (real limitation).", "提到未裁剪的 Stream（真实局限）。"),
        t("Cluster migration requires hash tags + stream sharding.", "迁移到 Cluster 需要 hash tag + Stream 分片。"),
        t("Measurement-first approach.", "先测量的方法。"),
      ],
      modelAnswer: t(
        "First, confirmation latency, because the consumer is poll-based with small batches. Second, Redis memory: the main stream is never trimmed, so it grows with every admission forever. Third, one Redis node's CPU, since all admissions share it. Then the database pool on the fulfillment path, and Kafka's single broker if events are on. My plan: measure each of those under a step load, then add blocking reads and more consumers, trim acknowledged entries, and move to Redis Cluster — which means hash-tagging each event's keys and sharding the stream, because today's script would fail cross-slot.",
        "L5 要能说出“为什么是这个顺序”以及每一步的代价。",
      ),
      commonMistakes: [t("\"Add more instances\" without identifying the shared bottleneck.", "“加实例”却没找出共享瓶颈。")],
      followUps: [t("How would you shard the registration stream?", "你会如何对报名 Stream 分片？")],
      refs: ["iv.seatstore-keys", "iv.yaml-consumer"],
      lessonId: "m16-sli-slo-capacity",
    }),
  openQ("q.iv.c-redis-cluster", "redis", "l5",
    t("Your admission script must move to Redis Cluster. What has to change?", "你的准入脚本必须迁移到 Redis Cluster。需要改什么？"),
    {
      hints: [t("All KEYS of one script must hash to one slot.", "一个脚本的所有 KEYS 必须落在同一个槽。")],
      explanation: t(
        "Use a hash tag per event, e.g. `groupevent:{<id>}:seats|admitted|meta`, and a per-event (or per-slot-group) stream `groupevent:{<id>}:registrations` so all four keys share a slot. Consumers must then read many streams (or a fixed number of shard streams keyed by hash tag). Hot events still map to one shard — the per-event serialization is inherent. Read-cache scripts (data + fence + lock) need the same treatment.",
        "为每个活动使用 hash tag，例如 `groupevent:{<id>}:seats|admitted|meta`，并使用按活动（或按槽组）的 Stream `groupevent:{<id>}:registrations`，让四个 Key 落在同一槽。消费者随后需要读取多个 Stream（或固定数量、按 hash tag 分片的 Stream）。热门活动仍然映射到一个分片——每活动串行是固有的。读缓存脚本（数据 + fence + 锁）也需要同样处理。",
      ),
      rubric: [
        t("Identifies CROSSSLOT problem with the current keys.", "指出当前 Key 的 CROSSSLOT 问题。"),
        t("Hash tags per event.", "每活动使用 hash tag。"),
        t("Stream sharding and consumer changes.", "Stream 分片和消费者改动。"),
        t("Notes hot events remain single-shard.", "指出热门活动仍是单分片。"),
      ],
      modelAnswer: t(
        "Today the script touches three per-event keys without a hash tag and one shared stream, so on Cluster it would fail with a cross-slot error. I'd put the event id in braces so all of that event's keys share a slot, and give each event — or a fixed set of shard streams — its own stream with the same tag. The consumer then reads from several streams. One thing Cluster doesn't fix: a single hot event still lives on one shard, so its admissions are still serialized on one node. The read-cache scripts need the same hash-tag change.",
        "这是本项目已记录的限制 f，主动提出能体现对局限的掌握。",
      ),
      commonMistakes: [t("\"Cluster just works because keys are in KEYS[].\"", "“因为 Key 在 KEYS[] 中，Cluster 直接可用。”")],
      followUps: [t("How would you handle one event that is too hot for one shard?", "如果某个活动对单分片来说太热，你会怎么处理？")],
      refs: ["iv.seatstore-keys", "iv.admit-lua"],
      lessonId: "m05-key-design-roundtrips",
    }),
  openQ("q.iv.c-queue-alternatives", "system-design", "l5",
    t("Why Redis Streams for the admission queue rather than Kafka or Amazon SQS? When would you switch?", "为什么准入队列用 Redis Streams，而不是 Kafka 或 Amazon SQS？什么时候会切换？"),
    {
      hints: [t("Atomic XADD inside the same Lua script as the seat decision.", "在与座位决策相同的 Lua 脚本中原子地 XADD。")],
      explanation: t(
        "The decisive property: XADD runs in the same atomic script as DECR/SADD, so an admission can never exist without its queue entry. With Kafka/SQS that becomes a dual write (Redis + broker). Trade-offs: Redis Streams has weaker durability (single node, AOF), manual pending recovery, no retention tooling here. Switch when durability/retention/replay or multiple consumers matter more, using an outbox to avoid the dual write.",
        "决定性特性：XADD 与 DECR/SADD 在同一个原子脚本中执行，所以准入永远不会缺少对应的队列消息。用 Kafka/SQS 就会变成双写（Redis + broker）。代价：Redis Streams 持久性较弱（单节点、AOF），需要手动 pending 恢复，这里没有保留期工具。当持久性/保留/重放或多个消费者更重要时切换，并用 outbox 避免双写。",
      ),
      rubric: [
        t("Atomicity of admission + enqueue as the main reason.", "准入 + 入队的原子性是主要理由。"),
        t("Names the dual-write problem with an external broker.", "指出使用外部 broker 的双写问题。"),
        t("Honest durability trade-off.", "诚实的持久性权衡。"),
        t("Clear switching criteria.", "清晰的切换标准。"),
      ],
      modelAnswer: t(
        "The main reason is atomicity: the same Lua script that takes the seat also appends the stream entry, so there's no state where someone holds a seat but has no work item. With Kafka or SQS that's a second system and a dual write. The price is durability — one Redis node with AOF — and I had to build pending recovery myself. I'd switch if we needed long retention, replay, several independent consumers or stronger durability; then I'd write admissions to a database outbox and publish from there, rather than writing to Redis and a broker separately.",
        "L5 强调：选择的理由来自具体不变量，而不是技术偏好。",
      ),
      commonMistakes: [t("\"Kafka is more scalable so it's better.\"", "“Kafka 更可扩展，所以更好。”")],
      followUps: [t("How would you get the same atomicity with SQS?", "用 SQS 如何获得同样的原子性？")],
      refs: ["iv.admit-lua"],
      lessonId: "m11-kafka-vs-redis-streams",
    }),
  openQ("q.iv.c-hot-event", "system-design", "l5",
    t("One event has 100,000 seats and extreme traffic. A single counter key becomes a hot spot. What options do you have?", "某个活动有 10 万个座位且流量极高，单个计数器 Key 成为热点。你有哪些选择？"),
    {
      hints: [t("Sharded counters, pre-allocated tokens, edge rate limiting, virtual waiting room.", "分片计数器、预分配令牌、边缘限流、虚拟等候室。")],
      explanation: t(
        "Options: split the inventory into K sub-counters (shard by user hash) with fallback when a shard empties; pre-allocate seat tokens in a list/set and pop; admission rate limiting / waiting room at the edge to smooth the burst; reject early when sold out (cache a SOLD_OUT flag). Each adds complexity: duplicate checks across shards, uneven depletion, fairness.",
        "选项：把库存拆成 K 个子计数器（按用户哈希分片），某分片耗尽时回退到其他分片；预先在 List/Set 中分配座位令牌并弹出；在边缘做准入限流/等候室平滑突发；售罄后尽早拒绝（缓存 SOLD_OUT 标记）。每种都增加复杂度：跨分片去重、不均匀耗尽、公平性。",
      ),
      rubric: [
        t("At least two concrete techniques.", "至少两种具体技术。"),
        t("Duplicate detection across shards.", "跨分片的重复检测。"),
        t("Fairness / uneven depletion trade-off.", "公平性/不均匀耗尽的权衡。"),
        t("Early sold-out rejection.", "售罄后尽早拒绝。"),
      ],
      modelAnswer: t(
        "A few options. Split the counter into, say, sixteen shards and route each user by hash; when a shard runs out, try another, and keep a global sold-out flag so late requests are rejected cheaply. The catch is duplicates: the admitted set has to stay global or be sharded by the same user hash. Another option is a virtual waiting room in front, which turns a spike into a steady stream the existing design handles. I'd measure the single-key ceiling first — Redis does a lot of small scripts per second — before adding shards.",
        "L5：先质疑“是否真的需要”，再给方案和代价。",
      ),
      commonMistakes: [t("Sharding the counter but forgetting global duplicate checks.", "分片计数器却忘了全局去重。")],
      followUps: [t("How do you keep fairness (first come, first served) with shards?", "分片后如何保持公平（先到先得）？")],
      lessonId: "m17-failure-tradeoffs",
    }),
  openQ("q.iv.c-slo", "observability", "l5",
    t("Define SLIs and SLOs for event registration. How would you alert on them?", "为活动报名定义 SLI 和 SLO。你会如何对其告警？"),
    {
      hints: [t("Admission latency, admission-to-confirm latency, correctness counters.", "准入延迟、准入到确认的延迟、正确性计数器。")],
      explanation: t(
        "SLIs: admission availability (non-5xx share of joins), admission latency (`groupevent.admission` histogram), time from admission to CONFIRMED (`groupevent.registration.latency`), stream pending age, compensation/dead-letter rates, and a correctness invariant (oversold must be 0). Example SLO (proposal, not in repo): 99.9 % of joins non-5xx; 99 % confirmed within 10 s. Alert on burn rate, plus pending age and dead letters. Repository today has no alert rules on these metrics.",
        "SLI：准入可用性（Join 中非 5xx 的比例）、准入延迟（`groupevent.admission` 直方图）、从准入到 CONFIRMED 的时间（`groupevent.registration.latency`）、Stream pending 年龄、补偿/死信比率，以及正确性不变量（超卖必须为 0）。示例 SLO（提议，仓库中没有）：99.9% 的 Join 非 5xx；99% 在 10 秒内确认。按错误预算燃烧速率告警，并对 pending 年龄和死信告警。仓库目前对这些指标没有告警规则。",
      ),
      rubric: [
        t("User-centred SLIs (availability, latency, confirm time).", "以用户为中心的 SLI（可用性、延迟、确认时间）。"),
        t("Uses existing metric names.", "使用已有指标名称。"),
        t("Burn-rate alerting rather than raw thresholds.", "使用燃烧速率告警而不是原始阈值。"),
        t("States these are proposals; no alerts exist today.", "说明这些是提议；目前没有告警。"),
      ],
      modelAnswer: t(
        "I'd pick what users feel: can I join — the share of joins that aren't 5xx; how fast is the answer — admission latency from the existing histogram; and how long until I'm really registered — admission-to-confirmed latency, which the consumer already records. Plus two health signals: oldest pending entry age and dead-letter rate, and a correctness check that overselling is zero. As a starting point I'd propose 99.9 percent non-5xx joins and 99 percent confirmed within ten seconds, and alert on error-budget burn rate. Today the repo has the metrics but no alert rules for them, so this would be new work.",
        "说明这是设计提议，不要说成已实现。",
      ),
      commonMistakes: [t("Using CPU as an SLI.", "把 CPU 当作 SLI。")],
      followUps: [t("Why is pending count alone a weak signal?", "为什么单看 pending 数量是一个弱信号？")],
      refs: ["iv.yaml-metrics"],
      lessonId: "m16-sli-slo-capacity",
    }),
  openQ("q.iv.c-runbook", "troubleshooting", "l5",
    t("Write the outline of an on-call runbook for \"registrations stuck in QUEUED\".", "写出“报名卡在 QUEUED”的值班手册大纲。"),
    {
      hints: [t("Is the consumer running? Is the DB healthy? Are entries pending or never read?", "消费者在运行吗？数据库健康吗？消息是 pending 还是从未被读取？")],
      explanation: t(
        "Check: `groupevent.stream.pending` and stream length; poller enabled log line; scheduler errors; DB health/pool; `groupevent.fulfillment.retries` and `reclaimed`; dead letters. Distinguish: never read (poller off, NOGROUP) vs pending (processing failing → retries with ≥ 30 s backoff). Mitigate: fix DB/Redis; never XACK manually; never reset counters. Verify: pending drains, status CONFIRMED/FAILED. Note: QUEUED could also be the documented leak (admitted with no entry after a failed release).",
        "检查：`groupevent.stream.pending` 和 Stream 长度；轮询器启用日志；调度错误；数据库健康/连接池；`groupevent.fulfillment.retries` 和 `reclaimed`；死信。区分：从未被读取（轮询器关闭、NOGROUP）与 pending（处理失败 → 至少 30 秒退避重试）。缓解：修复数据库/Redis；绝不手动 XACK；绝不重置计数器。验证：pending 消化完，状态变为 CONFIRMED/FAILED。注意：QUEUED 也可能是已记录的泄漏（释放失败后已准入但没有消息）。",
      ),
      rubric: [
        t("Triage signals in order.", "按顺序的分诊信号。"),
        t("Distinguishes unread vs pending entries.", "区分未读与 pending 消息。"),
        t("Lists dangerous actions to avoid.", "列出应避免的危险操作。"),
        t("Verification step and known edge case.", "验证步骤和已知边界情况。"),
      ],
      modelAnswer: t(
        "Step one: is anything being read? Check the pending gauge and stream length, and the startup log that says whether the poller is enabled. Step two: if entries are pending, why do they fail — database down or pool exhausted? Look at the retry and reclaim counters; retries back off by thirty seconds per delivery, so slow progress can be normal. Step three: mitigate the dependency; never acknowledge entries by hand and never reset the seat counter. Step four: verify that pending drains and users move to CONFIRMED or FAILED. Last, remember the known edge case: a user can show QUEUED forever if a Redis release failed after a cancel — that needs the guarded repair.",
        "L5 值班思维：先止血、避免危险操作、验证恢复、记录边界情况。",
      ),
      commonMistakes: [t("\"Restart Redis\" as a first step — loses data.", "第一步就“重启 Redis”——会丢数据。"), t("Manually XACKing stuck entries.", "手动 XACK 卡住的消息。")],
      followUps: [t("What metric is missing that would make this faster?", "缺少什么指标会让排查更快？")],
      refs: ["iv.consumer-recover", "iv.consumer-infra", "iv.reg-status"],
      lessonId: "m16-incidents-postmortems-adr",
    }),
  openQ("q.iv.c-cross-service", "outbox", "l5",
    t("Registration confirmation must trigger a notification in another service. Compare a synchronous call, a saga and the transactional outbox.", "报名确认需要触发另一个服务的通知。比较同步调用、Saga 和事务性 outbox。"),
    {
      hints: [t("Which one keeps registration available when the other service is down?", "哪种方案能在另一个服务宕机时仍保持报名可用？")],
      explanation: t(
        "Sync call: couples availability and latency, dual-write risk. Saga: multi-step business transaction with compensations — overkill when the downstream step can't fail the registration. Outbox: commit the event with the state change, deliver at least once, consumer idempotent (inbox). E17 showed registrations kept working during a messaging outage.",
        "同步调用：可用性和延迟耦合，存在双写风险。Saga：带补偿的多步业务事务——当下游步骤不能让报名失败时属于过度设计。Outbox：事件与状态变更一起提交，至少一次投递，消费者幂等（inbox）。E17 表明消息故障期间报名照常工作。",
      ),
      rubric: [
        t("Coupling/availability analysis for sync.", "同步方案的耦合/可用性分析。"),
        t("When a saga is appropriate (and why not here).", "何时适合 Saga（以及为何此处不适合）。"),
        t("Outbox + idempotent consumer semantics.", "Outbox + 幂等消费者语义。"),
        t("Evidence (E14/E17).", "证据（E14/E17）。"),
      ],
      modelAnswer: t(
        "A synchronous call ties registration to the notification service: if it's slow or down, joins suffer, and if the call succeeds but our commit fails, we notified about nothing. A saga is for multi-step business transactions where a later step can fail and you need compensations — but a notification shouldn't undo a registration, so it's overkill. The outbox fits: write the event in the same transaction, let Debezium deliver it at least once, and make the consumer idempotent with an inbox. In the lab, registrations kept working through a messaging outage and the downstream caught up afterwards.",
        "L5：根据“下游失败是否应影响上游”来选模式。",
      ),
      commonMistakes: [t("Calling any async flow a saga.", "把任何异步流程都叫 Saga。")],
      followUps: [t("What if the notification must be sent within 5 seconds?", "如果通知必须在 5 秒内发出呢？")],
      refs: ["iv.outbox-record", "iv.inbox-apply"],
      lessonId: "m13-dual-write",
    }),
  {
    id: "q.iv.c-cdc-or-relay",
    category: "debezium",
    difficulty: "l5",
    format: "decision",
    prompt: t(
      "A small team runs one PostgreSQL and a few services, no Kafka yet. They need cache invalidation after commits. Based on this project's evidence, what do you recommend?",
      "一个小团队运行一个 PostgreSQL 和几个服务，还没有 Kafka。他们需要在提交后做缓存失效。根据本项目的证据，你推荐什么？",
    ),
    options: [
      { id: "a", text: t("A trigger- or app-written outbox table with a polling relay and a monotonic version fence; consider CDC later if polling load or more consumers justify Kafka.", "触发器或应用写入的 outbox 表 + 轮询中继 + 单调版本 fence；之后如果轮询负载或更多消费者证明 Kafka 值得，再考虑 CDC。"), correct: true, why: t("E15 found no significant latency difference (110 vs 115 ms p50); CDC's main benefit was ~11.7 fewer scans/s at the cost of Kafka, Connect and slots.", "E15 没有发现显著延迟差异（p50 110 对 115 ms）；CDC 的主要收益是每秒少约 11.7 次扫描，代价是 Kafka、Connect 和复制槽。") },
      { id: "b", text: t("Debezium CDC, because it is always faster than polling.", "Debezium CDC，因为它总是比轮询快。"), correct: false, why: t("Not supported by E15.", "E15 不支持该结论。") },
      { id: "c", text: t("Delete the cache key right after the commit in application code; nothing else needed.", "在应用代码中提交后立即删除缓存 Key；其他都不需要。"), correct: false, why: t("A crash between commit and delete loses the invalidation; a slow reader can repopulate stale data.", "提交与删除之间崩溃会丢失失效；慢读者可能写回陈旧数据。") },
      { id: "d", text: t("Short TTLs only.", "只用短 TTL。"), correct: false, why: t("Possible if staleness tolerance is high, but it trades freshness for load and doesn't use the committed-change signal.", "如果能容忍陈旧可以，但它以新鲜度换负载，没有利用提交变更信号。") },
    ],
    hints: [t("What did E15 actually show?", "E15 实际显示了什么？")],
    explanation: t("Choose operational simplicity until there is evidence the extra infrastructure pays off.", "在有证据证明额外基础设施值得之前，选择运维上的简单。"),
    refs: ["iv.relay-run-once", "iv.yaml-invalidation-mode"],
    lessonId: "m12-cdc-cache-invalidation",
  },
  openQ("q.iv.c-ambiguity-waitlist", "system-design", "l5",
    t("The product manager says: \"Add a waitlist.\" That's all. How do you proceed?", "产品经理说：“加一个候补名单。”就这一句。你怎么推进？"),
    {
      hints: [t("Clarify semantics before design; find conflicts with existing invariants.", "设计前先澄清语义；找出与现有不变量的冲突。")],
      explanation: t(
        "Clarify: automatic promotion or offer with expiry? Order (FIFO)? Cap? What happens on event cancel? Notifications? Then map to the system: a cancel currently releases the Redis seat to anyone; with a waitlist the released seat must go to the head of the queue atomically. `WAITLISTED` exists in the schema but has no producer. Also: the PRD forbids presenting technical queue states as a business waitlist.",
        "澄清：自动递补还是带过期时间的邀请？顺序（FIFO）？上限？活动取消时怎么办？通知？然后映射到系统：目前取消会把 Redis 座位释放给任何人；有候补名单时，释放的座位必须原子地给队首。Schema 中有 `WAITLISTED` 但没有生产者。另外：PRD 禁止把技术排队状态当作业务候补名单展示。",
      ),
      rubric: [
        t("Asks the key product questions.", "提出关键产品问题。"),
        t("Identifies interaction with release/compensation paths.", "识别与释放/补偿路径的交互。"),
        t("Proposes a small first slice.", "提出一个小的首个切片。"),
        t("Mentions existing constraints (WAITLISTED unused; no technical-queue-as-waitlist).", "提到已有约束（WAITLISTED 未使用；不把技术队列当候补）。"),
      ],
      modelAnswer: t(
        "I'd start with questions: when a seat frees up, do we register the next person automatically or send them an offer that expires? Strict first come, first served? Is there a cap? What happens if the event is cancelled? Then I'd look at where it touches the system: today every released seat goes back to the general counter, so with a waitlist the release and the promotion must be one atomic step, otherwise a random new join steals the seat. The schema already has a WAITLISTED status with nothing producing it. I'd propose a first slice — FIFO, automatic promotion, no offers — and write down what we're not doing.",
        "L5：把模糊需求转化为清晰问题和最小切片，并识别与现有不变量的冲突。",
      ),
      commonMistakes: [t("Designing a full system before asking a single question.", "一个问题都不问就设计整个系统。")],
      followUps: [t("How would the release script change to promote the head of the waitlist atomically?", "释放脚本要如何修改才能原子地递补候补队首？")],
      refs: ["iv.release-lua", "iv.unique-index"],
      lessonId: "m17-transfer-exercises",
    }),
  openQ("q.iv.c-multi-instance-consumers", "redis-streams", "l5",
    t("You run three activity-service replicas. How do they share the stream work, and what are the operational consequences over months?", "你运行三个 activity-service 副本。它们如何分担 Stream 工作？几个月后会有什么运维后果？"),
    {
      hints: [t("Same consumer group, random consumer names per instance.", "相同消费者组，每个实例随机的消费者名。")],
      explanation: t(
        "All replicas join group `group-event-registration` with names `activity-<uuid>`; XREADGROUP with `>` distributes new entries; recovery lets any replica claim idle pending entries. Consequences: every restart adds a new consumer name (never removed — future improvement 4), the stream grows forever, and per-entry ordering across users is not guaranteed (not needed).",
        "所有副本以 `activity-<uuid>` 的名字加入 `group-event-registration` 组；带 `>` 的 XREADGROUP 分发新消息；恢复机制允许任何副本认领空闲的 pending 消息。后果：每次重启都会增加一个新的消费者名（从不删除——未来改进第 4 条），Stream 永久增长，不同用户之间的处理顺序不保证（也不需要）。",
      ),
      rubric: [
        t("Consumer group semantics.", "消费者组语义。"),
        t("Recovery across replicas.", "跨副本恢复。"),
        t("Idle consumer names and stream growth as operational debt.", "空闲消费者名和 Stream 增长是运维债务。"),
      ],
      modelAnswer: t(
        "They all join one consumer group, each with a random name, so Redis hands each new entry to exactly one of them, and any replica can claim entries a dead one left pending. Over months, two things accumulate: every restart registers a new consumer name that's never deleted, and the stream itself is never trimmed. Both are listed as future work — XTRIM with MINID for acknowledged entries, and XGROUP DELCONSUMER for idle names.",
        "能说出“几个月后”的后果体现运维成熟度。",
      ),
      commonMistakes: [t("\"Each replica processes every entry.\"", "“每个副本处理每条消息。”")],
      followUps: [t("Is it safe to trim entries that are still pending?", "裁剪仍在 pending 的消息安全吗？")],
      refs: ["iv.consumer-read", "iv.consumer-recover"],
      lessonId: "m06-streams-consumer-groups",
    }),
]

// =============================================================================================
// Mode D — Resume deep dive
// =============================================================================================

const modeD: Question[] = [
  openQ("q.iv.d-defend-a", "project", "l4",
    t("\"Engineered a high-concurrency reservation pipeline using atomic Redis Lua admission, Redis Streams, and PostgreSQL transactional safeguards…\" — Defend every keyword in this bullet in two minutes.",
      "“使用原子 Redis Lua 准入、Redis Streams 和 PostgreSQL 事务保障构建了高并发预留流水线……”——在两分钟内为这条要点中的每个关键词辩护。"),
    {
      hints: [t("Keyword → code → test → number → limitation.", "关键词 → 代码 → 测试 → 数字 → 局限。")],
      explanation: t("See Resume Deep Dive claim A for the subclaims and evidence.", "子论点和证据见 Resume Deep Dive 的 Claim A。"),
      rubric: [
        t("Each keyword tied to a concrete mechanism.", "每个关键词都对应具体机制。"),
        t("At least one recorded number with context.", "至少一个带背景的已记录数字。"),
        t("Mentions \"capstone, one laptop\".", "提到“毕业项目、一台笔记本”。"),
        t("Mentions a real limitation (cluster, cancel-release gap, no reconciler).", "提到真实局限（Cluster、取消释放缺口、无对账）。"),
      ],
      modelAnswer: t(
        "Atomic Lua admission: one script checks duplicate, status and seats and only then decrements, adds and enqueues. Redis Streams: a consumer group with a pending list, so crashed work is reclaimed with XCLAIM. Postgres safeguards: a conditional update, a check constraint and a partial unique index — Postgres is the authority. Idempotent fulfillment: a redelivered entry becomes ALREADY_ACTIVE. Compensation: one script acknowledges first and only then releases, so it can't run twice. Evidence: a thousand-user local burst for a hundred seats gave exactly a hundred registrations. Limits: it's standalone Redis only, and a failed release after a cancel leaves a seat short until repaired.",
        "练习时对照 Claim A 的 follow-up 树逐层深入。",
      ),
      commonMistakes: [t("Saying \"high-concurrency\" without a number or context.", "说“高并发”却没有数字或背景。")],
      followUps: [t("Why Redis instead of Postgres alone?", "为什么用 Redis 而不是只用 Postgres？")],
      refs: ["iv.admit-lua", "iv.fulfill", "iv.release-ack-lua"],
    }),
  openQ("q.iv.d-defend-b", "caching", "l4",
    t("\"Built a four-layer read path… with local and distributed single-flight and version fencing.\" What evidence do you have that it helps, and what don't you know?",
      "“构建了四层读取路径……带本地和分布式 single-flight 与版本 fence。”你有什么证据证明它有用？你不知道什么？"),
    {
      hints: [t("Load counts are robust; latency/throughput are not.", "加载次数是可靠的；延迟/吞吐不是。")],
      explanation: t("C04/C05: 200 or 500 concurrent cold reads → 1 origin load. C09: throughput identical at the offered rate (300 vs 299 req/s), DB load −99.8 %; INCONCLUSIVE. L0 rarely hits.", "C04/C05：200 或 500 个并发冷读 → 1 次回源。C09：在施压速率下吞吐相同（300 对 299 req/s），数据库负载 −99.8%；INCONCLUSIVE。L0 很少命中。"),
      rubric: [
        t("Uses load counts as the main evidence.", "以加载次数作为主要证据。"),
        t("Explicitly says no reliable latency/throughput gain.", "明确说没有可靠的延迟/吞吐收益。"),
        t("Admits L0 is mostly unused.", "承认 L0 基本未被使用。"),
      ],
      modelAnswer: t(
        "The evidence I trust is database load. Two hundred concurrent readers of a cold event caused two hundred Postgres loads without the cache, twenty-three with caching but no coalescing, and one with single-flight. Across two instances, five hundred readers still caused one load. What I don't know is the latency or throughput benefit — the benchmark kept the same offered rate for both, so throughput was identical and it's recorded as inconclusive. And honestly, the request-scoped layer rarely hits on our endpoints.",
        "主动说出“不知道什么”比夸大更能赢得信任。",
      ),
      commonMistakes: [t("Quoting a single latency run as the improvement.", "把单次延迟运行当作提升。")],
      followUps: [t("How would you design a benchmark that shows the benefit?", "你会如何设计能体现收益的基准测试？")],
      refs: ["iv.local-single-flight", "iv.detail-rebuild-lock"],
      testIds: ["EventDetailCacheIntegrationTests#theBaselineStrategiesHitPostgresMoreOftenThanTheCoalescedOne"],
    }),
  openQ("q.iv.d-defend-c", "version-fencing", "l4",
    t("\"Implemented version-fenced cache population, transactional invalidation, cross-instance invalidation, and anti-entropy reconciliation.\" Explain each in one sentence, then name its failure mode.",
      "“实现了版本 fence 缓存写入、事务性失效、跨实例失效和 anti-entropy 对账。”每项用一句话解释，并说出其故障模式。"),
    {
      hints: [t("Each mechanism covers a gap in another.", "每个机制弥补另一个机制的缺口。")],
      explanation: t("Fence: stale rebuild rejected; failure: lost fence → recovered from DB. Outbox: commit implies intent; failure: Redis down → retried. Pub/Sub: fast fan-out; failure: lost message. Anti-entropy: heals L1 every 3 s; failure: needs Redis → TTL bound.", "Fence：拒绝过期重建；故障：fence 丢失 → 从数据库恢复。Outbox：提交即有意图；故障：Redis 宕机 → 重试。Pub/Sub：快速扇出；故障：消息丢失。Anti-entropy：每 3 秒修复 L1；故障：依赖 Redis → 由 TTL 兜底。"),
      rubric: [
        t("Correct one-line definitions.", "正确的一句话定义。"),
        t("A failure mode for each and how it's covered.", "每项的故障模式以及如何被覆盖。"),
        t("States anti-entropy scope (L1 vs Redis fences only).", "说明 anti-entropy 的范围（仅 L1 对 Redis fence）。"),
      ],
      modelAnswer: t(
        "Version fencing: every cache write carries the row revision and Redis refuses anything older than the fence — if the fence is lost, we rebuild it from the database instead of trusting its absence. Transactional invalidation: a trigger writes the invalidation intent in the same transaction, so a crash can't lose it — if Redis is down, the relay just retries. Cross-instance invalidation: Pub/Sub tells every replica to drop its local copy — but Pub/Sub can drop messages. Anti-entropy: every three seconds each replica compares its local entries with the Redis fences and heals what Pub/Sub missed — while Redis is down, only the fifteen-second TTL bounds staleness.",
        "这道题检验你是否理解机制之间的互补关系。",
      ),
      commonMistakes: [t("Claiming anti-entropy reconciles Redis with the database.", "声称 anti-entropy 把 Redis 与数据库对账。")],
      followUps: [t("Which one would you drop first if you had to simplify?", "如果必须简化，你会先去掉哪一个？")],
      refs: ["iv.rc-populate-lua", "iv.relay-run-once", "iv.subscriber", "iv.reconciler-sweep"],
    }),
  openQ("q.iv.d-defend-d", "kafka", "l4",
    t("\"…Debezium CDC and Kafka-based transactional outbox/inbox processing to support reliable event delivery…\" The interviewer asks: \"Reliable how? Is it exactly-once? Is it HA?\"",
      "“……Debezium CDC 和基于 Kafka 的事务性 outbox/inbox 处理，支持可靠事件投递……”面试官问：“怎么个可靠法？是恰好一次吗？高可用吗？”"),
    {
      hints: [t("At-least-once, effectively-once effects, single broker.", "至少一次、有效一次的效果、单 broker。")],
      explanation: t("Reliable = no lost events between commit and consumer effect (outbox + WAL slot + ack after commit), duplicates harmless (inbox + version). Not exactly-once, not HA (single broker, RF 1, lab only, opt-in).", "可靠 = 从提交到消费者效果之间不丢事件（outbox + WAL 槽 + 提交后确认），重复无害（inbox + 版本）。不是恰好一次，不是高可用（单 broker、RF 1、仅实验环境、可选）。"),
      rubric: [
        t("Defines reliable precisely.", "精确定义“可靠”。"),
        t("No exactly-once claim.", "不声称恰好一次。"),
        t("No HA claim; names single broker RF 1.", "不声称高可用；说出单 broker RF 1。"),
        t("Cites E14 / E04 evidence.", "引用 E14 / E04 证据。"),
      ],
      modelAnswer: t(
        "Reliable in a specific sense: an event can't be lost between the database commit and the consumer's effect, because it's written in the same transaction, the replication slot keeps the position, and the consumer acknowledges only after its own commit. Duplicates are expected and made harmless by an inbox table and a version check. So: at-least-once delivery, effectively-once effects — not exactly-once. And not HA: it's a lab with one broker and replication factor one. In a fault-injection run, a direct dual write lost twelve of sixty events and the outbox lost none.",
        "这是最容易被追问夸大的条目，回答必须精确。",
      ),
      commonMistakes: [t("Saying \"guaranteed delivery\" without qualification.", "不加限定地说“保证投递”。")],
      followUps: [t("What happens to WAL if the connector stops for a day?", "如果连接器停一天，WAL 会怎样？")],
      refs: ["iv.outbox-record", "iv.inbox-apply", "iv.create-topics"],
    }),
  {
    id: "q.iv.d-accurate-phrase",
    category: "project",
    difficulty: "l4",
    format: "single",
    prompt: t("Which resume phrase is accurate for this project?", "哪个简历措辞对本项目是准确的？"),
    options: [
      { id: "a", text: t("\"Recovered crashed consumers' work with XPENDING + XCLAIM and idempotent fulfillment.\"", "“用 XPENDING + XCLAIM 和幂等履约恢复崩溃消费者的工作。”"), correct: true, why: t("Matches `recoverPending` and the recovery tests.", "与 `recoverPending` 和恢复测试一致。") },
      { id: "b", text: t("\"Used Redisson distributed locks to prevent overselling.\"", "“使用 Redisson 分布式锁防止超卖。”"), correct: false, why: t("No Redisson; admission uses an atomic Lua script, no lock.", "没有 Redisson；准入使用原子 Lua 脚本，不使用锁。") },
      { id: "c", text: t("\"Recovered pending entries with XAUTOCLAIM.\"", "“用 XAUTOCLAIM 恢复 pending 消息。”"), correct: false, why: t("The code uses XCLAIM.", "代码使用的是 XCLAIM。") },
      { id: "d", text: t("\"Cut read latency by 75 % with a four-layer cache.\"", "“通过四层缓存把读取延迟降低 75%。”"), correct: false, why: t("No recorded run supports a latency percentage; C09 is INCONCLUSIVE.", "没有已记录的运行支持延迟百分比；C09 是 INCONCLUSIVE。") },
    ],
    hints: [t("Grep the code for each term.", "在代码中搜索每个术语。")],
    explanation: t("Only claims that point to code and tests survive a deep dive.", "只有能指向代码和测试的说法才能经受深挖。"),
    refs: ["iv.consumer-recover"],
    testIds: ["GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed"],
  },
  {
    id: "q.iv.d-production-claim",
    category: "project",
    difficulty: "l4",
    format: "truefalse",
    prompt: t("True or false: it is accurate to say this system was deployed to AWS and served real users.", "判断：说这个系统部署在 AWS 上并服务了真实用户是准确的。"),
    options: [
      { id: "t", text: t("True", "正确"), correct: false, why: t("`docs/deployment.md`: the repository contains no AWS infrastructure; the system runs locally (Docker Compose demo, perf lab, local kind cluster).", "`docs/deployment.md`：仓库中没有任何 AWS 基础设施；系统在本地运行（Docker Compose 演示、perf lab、本地 kind 集群）。") },
      { id: "f", text: t("False", "错误"), correct: true, why: t("It is a capstone project with synthetic users on one laptop.", "这是一个在一台笔记本上使用合成用户的毕业项目。") },
    ],
    hints: [t("Check docs/deployment.md.", "查看 docs/deployment.md。")],
    explanation: t("Overstating deployment is the fastest way to lose an interviewer's trust.", "夸大部署情况是最快失去面试官信任的方式。"),
  },
  openQ("q.iv.d-defend-e", "testing", "l4",
    t("\"Developed automated concurrency tests, integration tests, fault-injection experiments, and Prometheus/Grafana monitoring.\" Pick one fault-injection experiment and walk through hypothesis, method, result and limitation.",
      "“开发了自动化并发测试、集成测试、故障注入实验和 Prometheus/Grafana 监控。”挑一个故障注入实验，讲出假设、方法、结果和局限。"),
    {
      hints: [t("E06: kill after commit, before ack.", "E06：提交后、确认前杀进程。")],
      explanation: t("E06: hypothesis — a crash after commit but before ack causes a redelivery that the inbox turns into a no-op. Method: lab fault point after commit, process killed (exit 137), snapshots while down, restart. Result: inbox 1 throughout, after restart duplicate 1, effects 1, crash-to-redelivery 8.4 s. Limitation: one machine, one event, kill only.", "E06：假设——提交后、确认前崩溃会导致重新投递，inbox 会把它变成空操作。方法：在提交后的实验故障点杀进程（exit 137），宕机期间做快照，然后重启。结果：inbox 全程为 1，重启后计 1 次重复、1 个效果，从崩溃到重新投递 8.4 秒。局限：单机、单事件、只测了 kill。"),
      rubric: [
        t("Clear hypothesis.", "清晰的假设。"),
        t("Method with independent verification.", "带独立核验的方法。"),
        t("Recorded result with numbers.", "带数字的已记录结果。"),
        t("Limitation.", "局限。"),
      ],
      modelAnswer: t(
        "Take the crash-after-commit experiment. Hypothesis: if the consumer dies after its database commit but before acknowledging Kafka, the record comes back and the inbox makes it a no-op. Method: a lab fault point right after the commit kills the process with SIGKILL; while it's down we snapshot the inbox and effects tables, then restart. Result: one inbox row the whole time, and after restart the record was redelivered and counted as one duplicate — still one effect. Limitation: one machine, one event, and only a kill, not a network partition.",
        "答题框架：假设 → 方法 → 结果 → 局限。",
      ),
      commonMistakes: [t("Describing a test without saying what it would have caught.", "描述测试却不说它能发现什么。")],
      followUps: [t("What would you monitor in production to see this happening?", "在生产中你会监控什么来发现这种情况？")],
      refs: ["iv.listener-on-record"],
      testIds: ["KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect"],
    }),
]

// =============================================================================================
// Mode E — Production incident questions
// =============================================================================================

const modeE: Question[] = [
  {
    id: "q.iv.e-pending-growing",
    category: "troubleshooting",
    difficulty: "l4",
    format: "recovery",
    prompt: t(
      "(Simulated) `groupevent.stream.pending` has been climbing for 10 minutes and `groupevent.fulfillment.retries` is rising. PostgreSQL is refusing connections. What is the right immediate action?",
      "（模拟）`groupevent.stream.pending` 已连续上升 10 分钟，`groupevent.fulfillment.retries` 也在增加。PostgreSQL 拒绝连接。正确的即时行动是什么？",
    ),
    options: [
      { id: "a", text: t("Restore PostgreSQL; leave the entries pending — they are retried with backoff and fail to the DLQ only after 5 deliveries.", "恢复 PostgreSQL；让消息保持 pending——它们会按退避重试，5 次投递后才进入 DLQ。"), correct: true, why: t("Pending is the safe holding state; nothing is lost. After maxAttempts, entries become PROCESSING_FAILED with compensation — so fix the DB quickly.", "Pending 是安全的保持状态；不会丢失。超过 maxAttempts 后消息会变成 PROCESSING_FAILED 并补偿——所以要尽快修复数据库。") },
      { id: "b", text: t("XACK all pending entries to unblock the stream.", "XACK 所有 pending 消息以解除阻塞。"), correct: false, why: t("Loses every queued registration while their seats stay taken in Redis.", "会丢失所有排队中的报名，而它们的座位在 Redis 中仍被占用。") },
      { id: "c", text: t("Reset the Redis seat counter to capacity.", "把 Redis 座位计数器重置为容量。"), correct: false, why: t("Would oversell; in-flight admissions already hold seats.", "会超卖；进行中的准入已经占用了座位。") },
      { id: "d", text: t("Delete the consumer group and recreate it.", "删除消费者组并重建。"), correct: false, why: t("Drops the pending list; recreating from `0` would re-read history.", "会丢弃 pending 列表；从 `0` 重建会重读历史消息。") },
    ],
    hints: [t("What state keeps the work safe?", "什么状态能保证工作安全？")],
    explanation: t("Never acknowledge before the durable effect; fix the dependency and let recovery work. Note the retry clock: ~5 deliveries with `minIdle × count` spacing.", "绝不在持久副作用之前确认；修复依赖，让恢复机制工作。注意重试时钟：约 5 次投递，间隔 `minIdle × 次数`。"),
    refs: ["iv.consumer-infra", "iv.consumer-props"],
    testIds: ["GroupEventRegistrationRecoveryTests#exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten"],
    lessonId: "m06-pending-recovery",
  },
  {
    id: "q.iv.e-redis-down-join",
    category: "troubleshooting",
    difficulty: "intermediate",
    format: "single",
    prompt: t("(Simulated) Redis is unreachable. What do users see?", "（模拟）Redis 不可达。用户会看到什么？"),
    options: [
      { id: "a", text: t("Joins get 503 (outcome UNKNOWN or NOT_EXECUTED); event pages still load from Caffeine or PostgreSQL; confirmed registrations remain readable.", "Join 返回 503（outcome 为 UNKNOWN 或 NOT_EXECUTED）；活动页面仍可从 Caffeine 或 PostgreSQL 加载；已确认的报名仍可读取。"), correct: true, why: t("Admission needs Redis; the read cache falls back; the status endpoint returns a Postgres CONFIRMED row without Redis.", "准入需要 Redis；读缓存会回退；状态接口在不访问 Redis 的情况下返回 Postgres 中的 CONFIRMED 记录。") },
      { id: "b", text: t("Everything returns 500.", "所有请求都返回 500。"), correct: false, why: t("Reads degrade gracefully by design.", "读取按设计优雅降级。") },
      { id: "c", text: t("Joins fall back to a direct PostgreSQL registration.", "Join 回退为直接写 PostgreSQL 报名。"), correct: false, why: t("There is no such fallback — it would bypass admission control.", "没有这样的回退——那会绕过准入控制。") },
      { id: "d", text: t("Joins succeed and are queued in memory.", "Join 成功并在内存中排队。"), correct: false, why: t("No in-memory queue exists.", "不存在内存队列。") },
    ],
    hints: [t("Separate the write path from the read path.", "把写路径和读路径分开看。")],
    explanation: t("Fail closed on writes, degrade gracefully on reads.", "写路径失败即关闭，读路径优雅降级。"),
    refs: ["iv.reg-admit", "iv.reg-status", "iv.redis-call-circuit"],
    testIds: ["EventRegistrationGateTests#searchReturnsConfirmedRegistrationWithoutAccessingRedis"],
  },
  {
    id: "q.iv.e-wal-growing",
    category: "debezium",
    difficulty: "l4",
    format: "recovery",
    prompt: t(
      "(Simulated) `RetainedWalGrowthHigh` is critical (≥ 50 % of `max_slot_wal_keep_size`) for `dbz_outbox_slot`. Kafka Connect reports the connector RUNNING. What do you do?",
      "（模拟）`dbz_outbox_slot` 的 `RetainedWalGrowthHigh` 处于严重级别（≥ `max_slot_wal_keep_size` 的 50%）。Kafka Connect 报告连接器 RUNNING。你怎么做？",
    ),
    options: [
      { id: "a", text: t("Check `pg_replication_slots.active`; if the slot is inactive, restart the Connect worker so the connector resumes from its stored offset; never drop the slot.", "检查 `pg_replication_slots.active`；如果槽 inactive，重启 Connect worker 让连接器从已存储的 offset 恢复；绝不删除复制槽。"), correct: true, why: t("Case 7: RUNNING status can lie; restart resumed from offsets with no snapshot. Dropping the slot loses the position.", "案例 7：RUNNING 状态可能不可信；重启后从 offset 恢复，无需快照。删除复制槽会丢失位置。") },
      { id: "b", text: t("Drop the slot to free the WAL immediately.", "删除复制槽以立即释放 WAL。"), correct: false, why: t("The alert text says never drop the slot as a shortcut: events would be lost and a new snapshot needed.", "告警说明写明不要把删除槽当捷径：事件会丢失，并需要新快照。") },
      { id: "c", text: t("Ignore it — the connector is RUNNING.", "忽略——连接器是 RUNNING。"), correct: false, why: t("Past the cap the slot is invalidated.", "超过上限后复制槽会失效。") },
      { id: "d", text: t("Raise `max_slot_wal_keep_size` and wait.", "调大 `max_slot_wal_keep_size` 并等待。"), correct: false, why: t("Buys time but does not fix the stalled consumer; disk can still fill.", "能争取时间，但没有修复停滞的消费者；磁盘仍可能被写满。") },
    ],
    hints: [t("Trust the end-to-end signal, not the self-reported status.", "相信端到端信号，而不是自报的状态。")],
    explanation: t("WAL retention is driven by the slot's confirmed position; restore the reader.", "WAL 保留由复制槽的确认位置驱动；要恢复读取者。"),
    refs: ["iv.alerts-wal"],
    lessonId: "m12-wal-retention-incident",
  },
  openQ("q.iv.e-stale-title", "troubleshooting", "l4",
    t("(Simulated) An organiser changed an event title. Some users still see the old title for about 15 seconds, only on one replica. How do you investigate?",
      "（模拟）组织者修改了活动标题。部分用户在约 15 秒内仍看到旧标题，且只在某一个副本上出现。你如何排查？"),
    {
      hints: [t("15 s = L1 TTL. Which two mechanisms should have cleared it sooner?", "15 秒 = L1 TTL。哪两个机制本应更早清除它？")],
      explanation: t("15 s matches the L1 TTL, so both Pub/Sub delivery to that replica and the 3 s anti-entropy sweep failed there. Check: that replica's subscriber connection, `invalidationProcessed{reconcile}`, `ACTIVITY_READ_CACHE_RECONCILE_ENABLED`, Redis reachability from that replica, the Redis fence value vs the L1 entry.", "15 秒与 L1 TTL 一致，说明该副本上的 Pub/Sub 投递和 3 秒 anti-entropy 扫描都失效了。检查：该副本的订阅连接、`invalidationProcessed{reconcile}`、`ACTIVITY_READ_CACHE_RECONCILE_ENABLED`、该副本到 Redis 的连通性、Redis fence 值与 L1 条目对比。"),
      rubric: [
        t("Recognises 15 s = L1 TTL.", "识别 15 秒 = L1 TTL。"),
        t("Checks the fence advanced (relay worked).", "检查 fence 是否已提升（中继正常）。"),
        t("Checks subscriber and reconciler on that replica.", "检查该副本上的订阅者和对账器。"),
        t("Proposes an alert/metric to catch it.", "提出能发现它的告警/指标。"),
      ],
      modelAnswer: t(
        "Fifteen seconds is exactly the Caffeine TTL, so on that replica both faster paths failed: the Pub/Sub message and the three-second reconcile sweep. First I'd check the Redis fence for that event — if it moved, the relay did its job. Then on the bad replica: is its Pub/Sub subscription connected, is the reconciler enabled in its config, and can it reach Redis? A replica with reconcile disabled and a dropped subscription would behave exactly like this. I'd add an alert on that replica's reconcile and subscription metrics.",
        "这是 C11 实验的真实情形：关闭扫描时陈旧 15041 ms，开启时 990 ms。",
      ),
      commonMistakes: [t("Flushing all of Redis.", "清空整个 Redis。")],
      followUps: [t("Why didn't the other replica have the problem?", "为什么另一个副本没有问题？")],
      refs: ["iv.subscriber", "iv.reconciler-sweep", "iv.yaml-read-cache"],
      testIds: ["CacheInvalidationIntegrationTests#aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt"],
      lessonId: "m10-anti-entropy-staleness",
    }),
  openQ("q.iv.e-dead-letters", "troubleshooting", "l4",
    t("(Simulated) The registration dead-letter stream received 40 entries overnight. What do they mean for users, and what do you do?",
      "（模拟）报名死信 Stream 一夜之间收到 40 条消息。这对用户意味着什么？你怎么做？"),
    {
      hints: [t("Dead-lettering happens together with FAILED + compensation.", "死信与 FAILED + 补偿同时发生。")],
      explanation: t("Each DLQ entry (except malformed ones) means the registration was marked FAILED with PROCESSING_FAILED, the seat compensated and the entry acknowledged — users see FAILED. Investigate `lastErrorClass` and timing (DB outage?), fix the cause, and tell affected users to join again (seats were returned). There is no replay tool; replaying blindly is unsafe because the seats may now be taken.", "每条 DLQ 消息（格式错误的除外）意味着报名被标记为 FAILED（PROCESSING_FAILED），座位已补偿，消息已确认——用户看到 FAILED。调查 `lastErrorClass` 和时间点（数据库故障？），修复原因，并通知受影响用户重新报名（座位已归还）。没有重放工具；盲目重放不安全，因为座位可能已被占用。"),
      rubric: [
        t("Knows DLQ implies FAILED + compensation already happened.", "知道 DLQ 意味着 FAILED + 补偿已经发生。"),
        t("Uses DLQ context fields (lastErrorClass, attempts, reason).", "使用 DLQ 上下文字段（lastErrorClass、attempts、reason）。"),
        t("No blind replay; user communication.", "不盲目重放；与用户沟通。"),
        t("Mentions missing tooling/alert as follow-up.", "提到缺失的工具/告警作为后续工作。"),
      ],
      modelAnswer: t(
        "A dead-letter entry here isn't a message waiting to be processed — by the time it's written, the registration was already marked FAILED with PROCESSING_FAILED, the seat was given back and the stream entry acknowledged. So forty users saw a failure. I'd read the context fields — error class, attempts, time — to find the cause, probably a database outage longer than the retry window. After fixing it, I wouldn't replay them, because those seats may now belong to other people; I'd tell the affected users they can join again. Then I'd add an alert on dead letters, which doesn't exist yet.",
        "要点：理解本项目 DLQ 的语义（不是“待处理”而是“已失败的记录”）。",
      ),
      commonMistakes: [t("Replaying the DLQ entries into the main stream.", "把 DLQ 消息重放回主 Stream。")],
      followUps: [t("How would you lengthen the retry window safely?", "如何安全地延长重试窗口？")],
      refs: ["iv.consumer-fail", "iv.consumer-infra"],
      testIds: ["GroupEventRegistrationRecoveryTests#retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge"],
      lessonId: "m06-dead-letters",
    }),
  openQ("q.iv.e-postmortem", "troubleshooting", "l5",
    t("Write a short blameless postmortem outline for the lab incident \"connectors RUNNING, replication slots inactive\".", "为实验事故“连接器 RUNNING、复制槽 inactive”写一份简短的无责事后复盘大纲。"),
    {
      hints: [t("Timeline, impact, detection, root cause (and what is inferred), what went well/poorly, actions with owners.", "时间线、影响、发现方式、根因（以及哪些是推断）、做得好/不好的地方、带负责人的行动项。")],
      explanation: t("Summary; impact (no CDC records, WAL retained, two misleading experiment failures); detection (experiment failures, manual slot check); root cause (Connect rebalance under host CPU starvation — inferred, not reproduced); what went poorly (trusted RUNNING status, lab gate auto-released after 30 s); actions (lab preflight done; product alert on slot inactive — open).", "摘要；影响（没有 CDC 记录、WAL 被保留、两次误导性的实验失败）；发现方式（实验失败、手动检查复制槽）；根因（宿主 CPU 饥饿下 Connect 再平衡——推断，未复现）；做得不好的地方（相信了 RUNNING 状态，实验闸门 30 秒后自动放行）；行动项（实验预检已完成；产品侧槽 inactive 告警——未完成）。"),
      rubric: [
        t("Blameless language.", "无责的语言。"),
        t("Separates verified facts from inference.", "区分已验证的事实与推断。"),
        t("Concrete action items, including the open alert.", "具体的行动项，包括未完成的告警。"),
      ],
      modelAnswer: t(
        "Summary: on the lab stack, Kafka Connect rebalanced under CPU pressure and both replication slots went inactive while Connect still reported RUNNING. Impact: no change records were produced, WAL was retained, and two experiments failed in a way that looked like a product bug. Detection: the failures themselves and a manual look at pg_replication_slots. Root cause: a Connect rebalance during host CPU starvation — inferred from metrics and logs, not reproduced. What went poorly: we trusted the component's status and the lab gate released after thirty seconds, hiding the stall. Actions: done — a streaming preflight that checks slot activity and reports BLOCKED; open — a production alert on an inactive slot.",
        "结构清晰、区分事实和推断、诚实列出未完成项。",
      ),
      commonMistakes: [t("Blaming a person or the tool without evidence.", "没有证据就归咎于人或工具。")],
      followUps: [t("Write the PromQL for the missing alert.", "写出缺失告警的 PromQL。")],
      refs: ["iv.alerts-wal"],
      lessonId: "m16-incidents-postmortems-adr",
    }),
]

// =============================================================================================
// Mode F — Capstone professor Q&A
// =============================================================================================

const modeF: Question[] = [
  openQ("q.iv.f-motivation", "project", "foundation",
    t("Why did you build Group Events this way? What problem motivated the design?", "你为什么这样构建 Group Events？是什么问题驱动了这个设计？"),
    {
      hints: [t("Limited seats + bursts + correctness + honest UX.", "有限座位 + 突发流量 + 正确性 + 诚实的用户体验。")],
      explanation: t("Business problem first: limited seats, bursty demand, no overselling, no duplicates, and a UI that never claims success before it is true (202 QUEUED, status polling).", "先讲业务问题：座位有限、需求突发、不能超卖、不能重复，并且 UI 在真正成功前绝不宣称成功（202 QUEUED、状态轮询）。"),
      rubric: [
        t("States the user/business problem.", "说明用户/业务问题。"),
        t("Connects each architectural choice to that problem.", "把每个架构选择与该问题联系起来。"),
        t("Mentions learning goals honestly.", "诚实提到学习目标。"),
      ],
      modelAnswer: t(
        "The product lets people join group outings with limited seats. A popular outing can get many joins at once, and the two things that must never happen are overselling and double registration. I also wanted the interface to be honest: it should never say 'you're in' before the database agrees. That led to a fast atomic admission in Redis, the database as the final authority, and an asynchronous confirmation the user can follow. Part of the motivation was also to learn and measure these patterns properly, so I built a small lab around it.",
        "教授关心：问题是否真实、设计是否由问题驱动、是否诚实。",
      ),
      commonMistakes: [t("Starting with the technology list.", "从技术清单开始讲。")],
      followUps: [t("Would a simpler design have been enough for your expected load?", "对于你预期的负载，更简单的设计是否就够了？")],
    }),
  openQ("q.iv.f-architecture", "project", "foundation",
    t("Draw and explain the architecture of the Group Events backend.", "画出并解释 Group Events 后端的架构。"),
    {
      hints: [t("activity-service (Redis, Postgres, read cache), optional Debezium/Kafka, notification-service.", "activity-service（Redis、Postgres、读缓存）、可选 Debezium/Kafka、notification-service。")],
      explanation: t("Browser → edge → activity-service. Write: Lua admission → stream → consumer → PostgreSQL (+ domain outbox). Read: L0/L1/L2/L3 cache with invalidation outbox relay (or CDC). Events (lab): Debezium → Kafka → notification-service inbox. Observability: Micrometer → Prometheus → Grafana.", "浏览器 → 边缘 → activity-service。写：Lua 准入 → Stream → 消费者 → PostgreSQL（+ 领域 outbox）。读：L0/L1/L2/L3 缓存 + 失效 outbox 中继（或 CDC）。事件（实验）：Debezium → Kafka → notification-service inbox。可观测性：Micrometer → Prometheus → Grafana。"),
      rubric: [
        t("Write path and read path separated.", "分开写路径和读路径。"),
        t("Marks what is default vs optional/lab.", "标出哪些是默认、哪些是可选/实验。"),
        t("Names the source of truth.", "说出权威数据源。"),
      ],
      modelAnswer: t(
        "There's one main service, activity-service. On the write side, a join runs a Lua script in Redis and gets 202; a consumer reads the stream and writes the registration to Postgres, which is the source of truth. On the read side, event details go through Caffeine and Redis before Postgres, and a relay keeps them fresh after each change. Optionally, in the lab, Debezium reads the Postgres log and publishes to Kafka, where a notification service consumes the events idempotently. Metrics go to Prometheus and Grafana.",
        "画图时把“默认运行”和“实验可选”用不同样式标出。",
      ),
      commonMistakes: [t("Presenting the lab-only parts as always on.", "把仅实验部分说成一直运行。")],
      followUps: [t("Which component is the single point of failure?", "哪个组件是单点故障？")],
      refs: ["iv.detail-cache-doc", "iv.consumer-class"],
      lessonId: "m00-architecture-tour",
    }),
  openQ("q.iv.f-tech-choices", "project", "intermediate",
    t("Justify three technology choices and name the alternative you rejected for each.", "为三个技术选择辩护，并说出每个被否决的替代方案。"),
    {
      hints: [t("Redis Lua vs DB-only; Redis Streams vs Kafka for admission; outbox vs dual write.", "Redis Lua vs 仅数据库；准入用 Redis Streams vs Kafka；outbox vs 双写。")],
      explanation: t("Strong answers name the property that decided it (atomic admission + enqueue; burst offload; atomic event with state) and the alternative's specific failure.", "好的回答会说出决定性的特性（准入 + 入队的原子性；分流突发；事件与状态原子化），以及替代方案的具体失效方式。"),
      rubric: [
        t("Three choices with reasons.", "三个选择及理由。"),
        t("Specific rejected alternative each.", "每个都有具体被否决的替代方案。"),
        t("Honest cost of the choice.", "诚实说明选择的代价。"),
      ],
      modelAnswer: t(
        "First, Redis Lua for admission instead of database-only: it rejects the burst in memory, at the cost of a second store that can disagree. Second, Redis Streams instead of Kafka for the admission queue: the enqueue happens inside the same atomic script, so no dual write — the cost is weaker durability. Third, a transactional outbox instead of publishing from the service: the event commits with the state change; in my lab a direct dual write lost twelve of sixty events when publishes failed, the outbox lost none.",
        "每个选择：理由 + 替代方案 + 代价。",
      ),
      commonMistakes: [t("\"It's industry standard.\" as the only reason.", "只说“这是行业标准”。")],
      followUps: [t("Which choice would you reverse with hindsight?", "事后看你会推翻哪个选择？")],
    }),
  openQ("q.iv.f-tests", "testing", "intermediate",
    t("How do you know the system is correct? What is your strongest piece of evidence?", "你怎么知道系统是正确的？你最有力的证据是什么？"),
    {
      hints: [t("Semantic argument + concurrency test against real infrastructure + recorded burst.", "语义论证 + 针对真实基础设施的并发测试 + 已记录的突发实验。")],
      explanation: t("Strongest: the combination — atomicity argument, `GroupEventRegistrationConcurrencyTests` (200 users, 2 consumers, exactly capacity, nothing leaked), S02 (1000 users, 0 oversold). State the limits.", "最有力的是组合：原子性论证、`GroupEventRegistrationConcurrencyTests`（200 用户、2 个消费者、恰好等于容量、无泄漏）、S02（1000 用户、0 超卖）。说明局限。"),
      rubric: [
        t("Argument before tests.", "先论证，再测试。"),
        t("Names a specific test and what it asserts.", "说出具体测试及其断言。"),
        t("Names limits of the evidence.", "说出证据的局限。"),
      ],
      modelAnswer: t(
        "My strongest evidence is a combination. The argument: capacity is enforced atomically in three places — the Lua script, the conditional update and a check constraint. The test: two hundred users join ten seats while two consumers drain the stream concurrently, against real Redis and Postgres, and afterwards there are exactly ten confirmed rows, seats_taken is ten, the Redis counter is zero and nothing is pending. And the lab: a thousand-user burst gave exactly a hundred registrations for a hundred seats. The limit is that it's all on one machine.",
        "教授看重：证据的层次和对局限的认识。",
      ),
      commonMistakes: [t("Citing test count instead of what tests prove.", "引用测试数量而不是测试证明了什么。")],
      followUps: [t("What would make you lose confidence?", "什么会让你失去信心？")],
      testIds: ["GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing"],
      lessonId: "m14-concurrency-tests",
    }),
  openQ("q.iv.f-experiments", "performance", "intermediate",
    t("Describe your experimental method. How did you avoid fooling yourself?", "描述你的实验方法。你如何避免自欺欺人？"),
    {
      hints: [t("Independent verification, verdict rules, keeping failed runs, environment notes.", "独立核验、结论规则、保留失败运行、环境说明。")],
      explanation: t("Each run verifies independently (SQL, Redis, Kafka, HTTP — not only the component's metrics), applies status rules (any FAIL invariant → FAIL; gaps → INCONCLUSIVE; timeout never PASS), records environment notes, keeps failed/inconclusive runs, and uses alternating blocks and randomised pauses where comparing modes (E15).", "每次运行都独立核验（SQL、Redis、Kafka、HTTP——不只看组件自身指标），应用状态规则（任何不变量 FAIL → FAIL；有缺口 → INCONCLUSIVE；超时永不算 PASS），记录环境说明，保留失败/不确定的运行，在比较模式时使用交替分组和随机暂停（E15）。"),
      rubric: [
        t("Independent verification.", "独立核验。"),
        t("Explicit verdict rules incl. INCONCLUSIVE.", "明确的结论规则，包括 INCONCLUSIVE。"),
        t("Keeps negative results.", "保留负面结果。"),
        t("Acknowledges single-machine limits.", "承认单机局限。"),
      ],
      modelAnswer: t(
        "Three habits. Every experiment checks the outcome independently — SQL counts, Redis keys, Kafka offsets — not just the metrics of the component I'm testing. The verdict has rules: any broken invariant is a FAIL, missing data is INCONCLUSIVE, and a timeout is never a pass. And I keep failed and inconclusive runs next to the passing ones. When I compared two modes I alternated blocks and randomised pauses so the updates didn't sync with the poll interval. Every result also records that it ran on one laptop.",
        "强调“负面结果也保留”，这是科学态度。",
      ),
      commonMistakes: [t("Only reporting the best run.", "只报告最好的那次运行。")],
      followUps: [t("Which experiment surprised you most?", "哪个实验最让你意外？")],
      lessonId: "m14-e2e-perf-regression",
    }),
  openQ("q.iv.f-limitations", "project", "foundation",
    t("What are the main limitations of your system?", "你的系统主要有哪些局限？"),
    {
      hints: [t("architecture.md §11–§12.", "architecture.md 第 11–12 节。")],
      explanation: t("Single Redis (standalone only, no hash tags), no counter reconciliation, seat short after a failed cancel release, QUEUED cancel is a no-op, stream never trimmed, DLQ has no replay, recovery ≥ 30 s, single Kafka broker, alerts missing for registration metrics, everything validated on one laptop.", "单个 Redis（只支持单机，没有 hash tag）、没有计数器对账、取消释放失败后少一个座位、取消 QUEUED 是空操作、Stream 从不裁剪、DLQ 没有重放、恢复 ≥ 30 秒、单 Kafka broker、报名指标缺少告警、所有验证都在一台笔记本上。"),
      rubric: [
        t("At least four concrete, true limitations.", "至少四个具体且真实的局限。"),
        t("Impact of each.", "每个局限的影响。"),
        t("Prioritised next steps.", "有优先级的下一步。"),
      ],
      modelAnswer: t(
        "The ones I'd rank first: Redis is a single node and the admission script won't run on Cluster as written. There's no reconciliation of the seat counter — if a Redis release fails after a cancel, one seat stays unavailable until it's repaired by hand, and if Redis loses its data, joins return 503 until someone restores the counter. Cancelling a request that's still queued does nothing. The stream is never trimmed, and the dead-letter stream has no replay tool or alert. On the event side, Kafka is a single broker. And every number I have comes from one laptop.",
        "能主动、具体地说出局限，是答辩中最加分的部分之一。",
      ),
      commonMistakes: [t("Generic limitations (\"could be more scalable\").", "笼统的局限（“可以更可扩展”）。")],
      followUps: [t("Which limitation is a correctness risk and which is operational?", "哪些局限是正确性风险，哪些是运维问题？")],
    }),
  openQ("q.iv.f-future-work", "project", "foundation",
    t("If you had three more months, what would you do?", "如果再有三个月，你会做什么？"),
    {
      hints: [t("Order by value to correctness.", "按对正确性的价值排序。")],
      explanation: t("From architecture.md §12: counter/admitted-set reconciliation procedure, cancel of QUEUED admissions, DLQ tooling + alerts, stream trimming, Redis auth/TLS + persistence choice, keyset paging if needed, gateway routes, notify users on admin cancel, real-time updates, contract tests.", "来自 architecture.md 第 12 节：计数器/已准入集合对账流程、取消 QUEUED 准入、DLQ 工具 + 告警、Stream 裁剪、Redis 认证/TLS + 持久化选择、必要时 keyset 分页、网关路由、管理员取消时通知用户、实时更新、契约测试。"),
      rubric: [
        t("Prioritised by correctness/user impact.", "按正确性/用户影响排序。"),
        t("Concrete design sketch for the top item.", "对首要事项有具体设计草图。"),
        t("Includes measurement (saturation test on real hardware).", "包含测量（在真实硬件上做饱和测试）。"),
      ],
      modelAnswer: t(
        "First, a safe reconciliation procedure for the seat counter: pause admissions for the event, compare Redis with active rows, repair, resume. Second, cancelling a queued request — removing the user and acknowledging the entry atomically, like the compensation script. Third, operations: alerts on pending entries and dead letters, a dead-letter inspection tool, and trimming acknowledged stream entries. Then I'd run a real saturation test on separate hardware, because I still don't know the system's ceiling.",
        "答案按价值排序，并对第一项给出具体步骤。",
      ),
      commonMistakes: [t("Listing new features instead of hardening.", "列新功能而不是加固现有系统。")],
      followUps: [t("How would you make the reconciliation safe with in-flight admissions?", "存在进行中的准入时，如何让对账安全？")],
    }),
  openQ("q.iv.f-ai-use", "project", "foundation",
    t("Some of this code was written with AI assistance. How do you know you understand it, and how did you verify it?", "部分代码借助 AI 编写。你怎么知道自己理解了它？又如何验证它？"),
    {
      hints: [t("Explain-without-notes, tests you can reason about, experiments that found real defects.", "不看笔记能讲清楚、能推理的测试、发现过真实缺陷的实验。")],
      explanation: t("Honest framing: AI generated drafts; verification came from tests against real infrastructure, independent experiments, and being able to explain every decision and failure path (this academy). Example: C12 found a defect that review and tests missed.", "诚实的表述：AI 生成草稿；验证来自针对真实基础设施的测试、独立的实验，以及能够讲清每个决策和故障路径（即本学习站的目的）。例子：C12 发现了审查和测试都漏掉的缺陷。"),
      rubric: [
        t("Honest about AI use.", "诚实说明 AI 的使用。"),
        t("Concrete verification practices.", "具体的验证实践。"),
        t("Can explain a non-trivial detail without notes.", "能不看笔记讲清一个非平凡的细节。"),
      ],
      modelAnswer: t(
        "I used AI tools to draft code and documents, and I treat that output like a colleague's pull request: I don't trust it until I can explain it and it's tested. Concretely, the correctness-critical parts have tests against real Redis, Postgres and Kafka, and I ran independent experiments that check the end state with SQL and Redis queries. One of those experiments found a memory leak in the cache fences that had passed review and the tests. And I can walk you through any piece — for example why the compensation script acknowledges before it releases.",
        "关键是诚实 + 能展示真正的理解。",
      ),
      commonMistakes: [t("Denying any AI use, or being unable to explain a detail.", "否认使用 AI，或讲不清细节。")],
      followUps: [t("Explain why XACK comes first in the compensation script.", "解释为什么补偿脚本中 XACK 在最前面。")],
      refs: ["iv.release-ack-lua"],
    }),
  openQ("q.iv.f-learned", "project", "foundation",
    t("What is the most important engineering lesson you learned from this project?", "你从这个项目学到的最重要的工程经验是什么？"),
    {
      hints: [t("Unknown outcomes; counts vs latency; aggregate defects.", "未知结果；计数 vs 延迟；聚合缺陷。")],
      explanation: t("Good candidates: a timeout is a third outcome (unknown), not failure; idempotency + ack-after-effect beats exactly-once dreams; experiments that vary the input space find aggregate defects; report noise honestly — counts were robust, latency was not.", "好的候选：超时是第三种结果（未知），不是失败；幂等 + 效果后确认胜过对恰好一次的幻想；改变输入空间的实验能发现聚合缺陷；诚实报告噪声——计数稳定，延迟不稳定。"),
      rubric: [
        t("One clear lesson, not a list.", "一个清晰的经验，而不是清单。"),
        t("Concrete story from the project.", "来自项目的具体故事。"),
        t("How it changes future work.", "它如何改变未来的工作。"),
      ],
      modelAnswer: t(
        "That a timeout is not a failure — it's 'I don't know'. When I paused the real Redis container during a join, the request timed out, and a few seconds later the admission had actually executed. If the API had said 'failed', the user would have retried or given up while holding a seat. So now, whenever I design a call across a network, I ask: what does the caller do when the answer is unknown? Usually the answer is idempotent retries plus a way to read the real state.",
        "一个具体、可迁移的经验比一串术语更有说服力。",
      ),
      commonMistakes: [t("\"I learned Redis and Kafka.\" — tools, not lessons.", "“我学会了 Redis 和 Kafka。”——这是工具，不是经验。")],
      followUps: [t("Where else would you apply that lesson?", "你还会在哪里应用这个经验？")],
      testIds: ["GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes"],
      lessonId: "m07-unknown-outcomes",
    }),
]

export const interviewQuestions: Question[] = [...modeA, ...modeB, ...modeC, ...modeD, ...modeE, ...modeF]

// =============================================================================================
// Mock interview sets
// =============================================================================================

const ids = (qs: Question[]) => qs.map((q) => q.id)

const mockSets: MockInterviewSet[] = [
  {
    id: "A",
    title: t("Intermediate Java Backend", "中级 Java 后端"),
    focus: t("Java concurrency, Spring transactions, SQL and isolation, Redis data types, REST semantics and testing — each grounded in this project's code.", "Java 并发、Spring 事务、SQL 与隔离级别、Redis 数据类型、REST 语义和测试——每题都基于本项目代码。"),
    questionIds: ids(modeA),
  },
  {
    id: "B",
    title: t("Amazon SDE I (L4)", "Amazon SDE I（L4）"),
    focus: t("Leadership-principle stories (Ownership, Dive Deep, Earn Trust, Invent and Simplify), coding fundamentals discussion, correctness reasoning, practical design and clear communication.", "领导力准则故事（Ownership、Dive Deep、Earn Trust、Invent and Simplify）、编码基础讨论、正确性推理、实用设计和清晰沟通。"),
    questionIds: [...ids(modeB), "q.iv.a-isolation", "q.iv.a-status-codes"],
  },
  {
    id: "C",
    title: t("L5 stretch", "L5 进阶"),
    focus: t("Ambiguity, capacity estimation, alternatives and trade-offs, cross-service consistency, operations and SLOs.", "模糊需求、容量估算、替代方案与权衡、跨服务一致性、运维与 SLO。"),
    questionIds: ids(modeC),
  },
  {
    id: "D",
    title: t("Resume deep dive", "简历深挖"),
    focus: t("Defend each resume bullet keyword by keyword: mechanism, test, recorded number, limitation. Pair with the Resume Deep Dive follow-up trees.", "逐词为每条简历要点辩护：机制、测试、已记录数字、局限。配合 Resume Deep Dive 的追问树使用。"),
    questionIds: [...ids(modeD), "q.iv.b-bug-found", "q.iv.b-inconclusive"],
  },
  {
    id: "E",
    title: t("Production incident (simulated)", "生产事故（模拟）"),
    focus: t("Triage and recovery decisions on simulated incidents built on the real failure paths. Use together with the Incident Simulator.", "基于真实故障路径的模拟事故的分诊与恢复决策。配合事故模拟器使用。"),
    questionIds: [...ids(modeE), "q.iv.c-runbook"],
  },
  {
    id: "F",
    title: t("Capstone professor Q&A", "毕业答辩问答"),
    focus: t("Motivation, architecture, technology choices, evidence, experimental method, limitations, future work and honest AI use.", "动机、架构、技术选择、证据、实验方法、局限、未来工作以及诚实使用 AI。"),
    questionIds: ids(modeF),
  },
]

// =============================================================================================
// Simulated incidents
// =============================================================================================

const incidents: IncidentScenario[] = [
  {
    id: "inc.db-pool-exhaustion",
    title: t("Database connection pool exhaustion after a config change", "配置变更后数据库连接池耗尽"),
    dataKind: "simulated",
    alert: t(
      "SIMULATED. After a deploy, event detail reads answer slowly, registrations stay QUEUED, and the consumer logs `PROCESSING` retries. Hikari shows 10 active connections and many threads waiting. The deploy changed `ACTIVITY_READ_CACHE_ORIGIN_MAX_CONCURRENT` from 8 to 50 and bumped the cache namespace to v2 (cold L2).",
      "模拟。一次部署后，活动详情读取变慢，报名一直处于 QUEUED，消费者日志显示重试。Hikari 显示 10 个活跃连接和大量等待线程。此次部署把 `ACTIVITY_READ_CACHE_ORIGIN_MAX_CONCURRENT` 从 8 改为 50，并把缓存命名空间升级到 v2（L2 变冷）。",
    ),
    steps: [
      {
        prompt: t("What do you look at first?", "你首先看什么？"),
        options: [
          { text: t("Connection-pool metrics (active, pending, acquire time) next to the deploy timeline.", "把连接池指标（活跃、等待、获取时间）与部署时间线对照。"), correct: true, why: t("Symptoms across reads and writes point to a shared resource; the pool is shared by both.", "读写两侧同时出现症状，指向共享资源；连接池被两者共享。") },
          { text: t("Redis memory.", "Redis 内存。"), correct: false, why: t("Nothing suggests Redis; admissions still succeed.", "没有迹象指向 Redis；准入仍然成功。") },
          { text: t("Kafka consumer lag.", "Kafka 消费者滞后。"), correct: false, why: t("The registration consumer is Redis Streams; Kafka is downstream and optional.", "报名消费者用的是 Redis Streams；Kafka 在下游且是可选的。") },
        ],
      },
      {
        prompt: t("Why did the config change matter?", "为什么这个配置变更很关键？"),
        options: [
          { text: t("The origin bulkhead must stay below the pool size (10). At 50 permits, cold-cache origin loads could take every connection, starving fulfillment transactions.", "回源舱壁必须小于连接池大小（10）。设为 50 个许可后，冷缓存回源可能占满所有连接，饿死履约事务。"), correct: true, why: t("`application.yaml`: keep `origin.max-concurrent` below the connection pool size (10).", "`application.yaml`：要让 `origin.max-concurrent` 小于连接池大小（10）。") },
          { text: t("50 makes Caffeine evict entries.", "50 会让 Caffeine 淘汰条目。"), correct: false, why: t("The setting is a semaphore for database loads, unrelated to Caffeine size.", "该设置是数据库加载的信号量，与 Caffeine 容量无关。") },
          { text: t("It disables single-flight.", "它禁用了 single-flight。"), correct: false, why: t("Single-flight still coalesces per key, but many distinct cold keys still need loads.", "single-flight 仍按 Key 合并，但大量不同的冷 Key 仍需加载。") },
        ],
      },
      {
        prompt: t("Best immediate mitigation?", "最佳的即时缓解措施？"),
        options: [
          { text: t("Revert `max-concurrent` to 8 (below the pool) and let L2 warm; reads beyond the bulkhead get an explicit 503 instead of starving writes.", "把 `max-concurrent` 回滚为 8（小于连接池），让 L2 预热；超出舱壁的读取明确返回 503，而不是饿死写入。"), correct: true, why: t("Protects the write path; `ReadCacheSaturationApiTests` shows saturation becomes an explicit 503 that recovers.", "保护写路径；`ReadCacheSaturationApiTests` 表明饱和会变成可恢复的明确 503。") },
          { text: t("Raise the Hikari pool to 200.", "把 Hikari 连接池调到 200。"), correct: false, why: t("Moves the bottleneck into PostgreSQL (connections are expensive) and hides the cause.", "把瓶颈转移到 PostgreSQL（连接很昂贵），并掩盖了原因。") },
          { text: t("XACK the pending registrations.", "XACK 待处理的报名。"), correct: false, why: t("Loses registrations.", "会丢失报名。") },
        ],
      },
    ],
    rootCause: t("A configuration change let read-path origin loads take more connections than the pool has, so registration fulfillment transactions waited for connections and kept retrying.", "配置变更让读路径回源占用的连接数超过连接池容量，导致报名履约事务等待连接并不断重试。"),
    fix: t("Revert the bulkhead to below the pool size; let the cache warm.", "把舱壁回滚到小于连接池大小；让缓存预热。"),
    prevention: t("Validate at startup that `origin.max-concurrent < pool size`; alert on pool pending threads; consider a separate pool for the consumer.", "启动时校验 `origin.max-concurrent < 连接池大小`；对连接池等待线程告警；考虑为消费者使用独立连接池。"),
    refs: ["iv.origin-bulkhead", "iv.yaml-read-cache"],
  },
  {
    id: "inc.redis-outage",
    title: t("Redis outage during registration", "报名期间 Redis 故障"),
    dataKind: "simulated",
    alert: t("SIMULATED. Join error rate jumps: 503 with `outcome: UNKNOWN`. Event pages still load. `groupevent.admission{outcome=unavailable}` rising.", "模拟。Join 错误率骤升：503，`outcome: UNKNOWN`。活动页面仍能加载。`groupevent.admission{outcome=unavailable}` 上升。"),
    steps: [
      {
        prompt: t("What is the user impact?", "用户影响是什么？"),
        options: [
          { text: t("New joins can't be admitted; some timed-out joins may actually have been admitted; reads and confirmed registrations still work.", "新的 Join 无法准入；部分超时的 Join 实际上可能已准入；读取和已确认的报名仍正常。"), correct: true, why: t("A timeout does not prove the script did not run; reads fall back.", "超时不能证明脚本没有执行；读取会回退。") },
          { text: t("All joins in the last minute are lost.", "最近一分钟的所有 Join 都丢失了。"), correct: false, why: t("Admitted ones are in Redis (if it survives) and will be processed.", "已准入的在 Redis 中（如果数据还在），会被处理。") },
          { text: t("Overselling is likely.", "很可能会超卖。"), correct: false, why: t("Fail-closed: no admission without Redis; Postgres still guards capacity.", "失败即关闭：没有 Redis 就不准入；Postgres 仍然守卫容量。") },
        ],
      },
      {
        prompt: t("Should clients retry joins automatically?", "客户端应该自动重试 Join 吗？"),
        options: [
          { text: t("No — read the status endpoint; retries are safe at the data level but add load during the incident.", "不——读取状态接口；重试在数据层面是安全的，但会在故障期间增加负载。"), correct: true, why: t("Decision D9: never auto-retry a join; DUPLICATE protects data if the user retries manually.", "决策 D9：绝不自动重试 Join；用户手动重试时 DUPLICATE 保护数据。") },
          { text: t("Yes, in a tight loop.", "是的，在紧密循环中重试。"), correct: false, why: t("Retry storm.", "重试风暴。") },
          { text: t("Yes, but only by directly inserting into PostgreSQL.", "是的，但只能直接插入 PostgreSQL。"), correct: false, why: t("Bypasses admission control.", "绕过准入控制。") },
        ],
      },
      {
        prompt: t("Redis is back but every join returns `503 SEAT_COUNTER_NOT_READY`. Why?", "Redis 恢复了，但每次 Join 都返回 `503 SEAT_COUNTER_NOT_READY`。为什么？"),
        options: [
          { text: t("Redis came back without data; the script never invents a counter (NOT_READY). The meta reloads lazily, the counter does not.", "Redis 恢复时没有数据；脚本绝不凭空创建计数器（NOT_READY）。元数据会懒加载，计数器不会。"), correct: true, why: t("`missingCounterIsNotReadyAndIsNotCreated`; no automated counter rebuild exists (D8).", "`missingCounterIsNotReadyAndIsNotCreated`；不存在自动计数器重建（D8）。") },
          { text: t("The consumer group is missing.", "消费者组丢失了。"), correct: false, why: t("The consumer recreates the group on NOGROUP; that does not affect joins.", "消费者在遇到 NOGROUP 时会重建组；这不影响 Join。") },
          { text: t("Caffeine still holds old data.", "Caffeine 还保存着旧数据。"), correct: false, why: t("Admission never reads the read cache.", "准入从不读取读缓存。") },
        ],
      },
    ],
    rootCause: t("Redis unavailable (simulated). Admission correctly fails closed; after a data-losing restart, counters are missing and there is no automated rebuild.", "Redis 不可用（模拟）。准入正确地失败即关闭；在丢失数据的重启后计数器缺失，且没有自动重建。"),
    fix: t("Restore Redis. For lost counters: pause admissions per event, rebuild counter = capacity − active registrations and the admitted set from active rows, then reopen (manual procedure; not in the repo).", "恢复 Redis。对于丢失的计数器：按活动暂停准入，重建 计数器 = 容量 − 有效报名数，并从有效记录重建已准入集合，然后重新开放（人工流程；仓库中没有）。"),
    prevention: t("Redis persistence and replication choice; a documented, tested counter-rebuild procedure; alerts on admission `unavailable`.", "选择 Redis 持久化和复制方案；有文档且经过测试的计数器重建流程；对准入 `unavailable` 告警。"),
    refs: ["iv.reg-admit", "iv.admit-lua", "iv.redis-call-circuit"],
  },
  {
    id: "inc.cache-stampede",
    title: t("Cache stampede after a namespace bump", "命名空间升级后的缓存惊群"),
    dataKind: "simulated",
    alert: t("SIMULATED. After deploying with a new cache namespace (cold L2) on 6 replicas, PostgreSQL CPU spikes. Metrics: `lockAcquired` high, `ownershipRejected{populate}` and `fenceRejected{not_owner}` climbing, origin loads per key ≫ 1. The deploy also set `ACTIVITY_READ_CACHE_LOCK_LEASE=50ms`.", "模拟。在 6 个副本上部署新的缓存命名空间（L2 变冷）后，PostgreSQL CPU 飙升。指标：`lockAcquired` 很高，`ownershipRejected{populate}` 和 `fenceRejected{not_owner}` 上升，每个 Key 的回源次数远大于 1。此次部署还设置了 `ACTIVITY_READ_CACHE_LOCK_LEASE=50ms`。"),
    steps: [
      {
        prompt: t("Which metric pattern explains the many loads per key?", "哪种指标模式解释了每个 Key 的多次加载？"),
        options: [
          { text: t("Locks expire before the holder finishes loading (owner rejected at populate), so successors take the lock and load again.", "锁在持有者完成加载前过期（写入时持有者被拒），因此后继者拿到锁并再次加载。"), correct: true, why: t("`rc-populate.lua` returns LOCK_NOT_OWNED when the token changed; C10 shows the same pattern for a stalled holder.", "token 变化时 `rc-populate.lua` 返回 LOCK_NOT_OWNED；C10 在持有者卡住时显示同样模式。") },
          { text: t("Local single-flight is broken.", "本地 single-flight 坏了。"), correct: false, why: t("Local coalescing limits loads to one per key per JVM; the excess is across lease expiries.", "本地合并把加载限制为每 JVM 每 Key 一次；多出来的来自租约过期。") },
          { text: t("Negative caching is off.", "负缓存关闭了。"), correct: false, why: t("These are existing events.", "这些都是存在的活动。") },
        ],
      },
      {
        prompt: t("Is any stale data being served?", "有陈旧数据被返回吗？"),
        options: [
          { text: t("No — late writers are refused by the owner check and the fence; the cost is extra load, not wrong data.", "没有——迟到的写入者被持有者检查和 fence 拒绝；代价是额外负载，而不是错误数据。"), correct: true, why: t("Safety comes from the fence, not the lock.", "安全性来自 fence，而不是锁。") },
          { text: t("Yes, the last writer wins.", "有，最后写入者胜出。"), correct: false, why: t("Population is fenced; older revisions are rejected.", "写入有 fence；旧版本会被拒绝。") },
          { text: t("Yes, Caffeine keeps the old namespace.", "有，Caffeine 保留了旧命名空间。"), correct: false, why: t("L1 entries are revision-checked and expire in 15 s.", "L1 条目经过版本检查，15 秒过期。") },
        ],
      },
      {
        prompt: t("Fix?", "如何修复？"),
        options: [
          { text: t("Restore the lease to well above the normal load time (default 5 s).", "把租约恢复到远大于正常加载时间（默认 5 秒）。"), correct: true, why: t("Lease must exceed the load; followers wait up to 2 s then fall back via the bulkhead.", "租约必须大于加载时间；follower 最多等 2 秒然后经舱壁回源。") },
          { text: t("Switch to Redisson.", "换成 Redisson。"), correct: false, why: t("Doesn't address the misconfiguration.", "没有解决配置错误。") },
          { text: t("Disable the cache.", "关闭缓存。"), correct: false, why: t("Every read would hit PostgreSQL.", "每次读取都会打到 PostgreSQL。") },
        ],
      },
    ],
    rootCause: t("A lease shorter than the load time turned the distributed single-flight into repeated rebuilds during a cold start.", "租约短于加载时间，使分布式 single-flight 在冷启动期间变成反复重建。"),
    fix: t("Restore `lock.lease` (5 s default).", "恢复 `lock.lease`（默认 5 秒）。"),
    prevention: t("Validate `lease > typical load time`; warm L2 before a namespace switch; alert on `ownershipRejected`.", "校验 `租约 > 典型加载时间`；切换命名空间前预热 L2；对 `ownershipRejected` 告警。"),
    refs: ["iv.detail-rebuild-lock", "iv.rc-populate-lua", "iv.yaml-read-cache"],
  },
  {
    id: "inc.consumer-backlog",
    title: t("Registrations stuck in QUEUED (consumer backlog)", "报名卡在 QUEUED（消费者积压）"),
    dataKind: "simulated",
    alert: t("SIMULATED. Users report \"Processing…\" for minutes. Stream length grows; `groupevent.stream.pending` is flat at 0; `groupevent.fulfillment` counters are flat. A new environment file was rolled out.", "模拟。用户反馈“处理中…”持续数分钟。Stream 长度增长；`groupevent.stream.pending` 稳定为 0；`groupevent.fulfillment` 计数器不变。新的环境变量文件已上线。"),
    steps: [
      {
        prompt: t("Pending is 0 but the stream grows. What does that tell you?", "Pending 为 0 但 Stream 在增长。这说明什么？"),
        options: [
          { text: t("Nobody is reading new entries at all (they would become pending when read).", "根本没有人在读取新消息（被读取后它们会变成 pending）。"), correct: true, why: t("XREADGROUP moves entries into the pending list; flat pending + growing length = no reads.", "XREADGROUP 会把消息移入 pending 列表；pending 不变 + 长度增长 = 没有读取。") },
          { text: t("Processing is failing and retrying.", "处理失败并在重试。"), correct: false, why: t("Then pending would grow and retries would count.", "那样 pending 会增长，重试计数也会增加。") },
          { text: t("PostgreSQL is down.", "PostgreSQL 宕机。"), correct: false, why: t("Entries would still be read and become pending.", "消息仍会被读取并变成 pending。") },
        ],
      },
      {
        prompt: t("Where do you look next?", "下一步看哪里？"),
        options: [
          { text: t("The startup log \"Group event registration poller enabled: …\" and `ACTIVITY_REGISTRATION_POLLER_ENABLED`.", "启动日志 “Group event registration poller enabled: …” 以及 `ACTIVITY_REGISTRATION_POLLER_ENABLED`。"), correct: true, why: t("The poller bean only exists when the property is true.", "只有该属性为 true 时轮询器 Bean 才存在。") },
          { text: t("Redis Cluster slot map.", "Redis Cluster 槽映射。"), correct: false, why: t("Standalone Redis.", "单机 Redis。") },
          { text: t("Kafka consumer group.", "Kafka 消费者组。"), correct: false, why: t("Not involved.", "不相关。") },
        ],
      },
      {
        prompt: t("After re-enabling the poller, what happens to the backlog?", "重新启用轮询器后，积压会怎样？"),
        options: [
          { text: t("XREADGROUP with `>` (lastConsumed) delivers the unread entries in order; each is fulfilled normally (batch 10 per poll).", "带 `>`（lastConsumed）的 XREADGROUP 会按顺序投递未读消息；每条正常履约（每次轮询 10 条）。"), correct: true, why: t("The group's last-delivered id did not move; nothing is lost.", "组的 last-delivered id 没有移动；什么都不会丢。") },
          { text: t("They are lost; users must join again.", "它们丢失了；用户必须重新报名。"), correct: false, why: t("Entries stay in the stream.", "消息仍留在 Stream 中。") },
          { text: t("They are processed only after min-idle (30 s).", "要等 min-idle（30 秒）之后才处理。"), correct: false, why: t("min-idle applies to pending entries, not unread ones.", "min-idle 适用于 pending 消息，不适用于未读消息。") },
        ],
      },
    ],
    rootCause: t("The registration poller was disabled by configuration, so no consumer read the stream.", "报名轮询器被配置禁用，没有消费者读取 Stream。"),
    fix: t("Re-enable the poller; the backlog drains at batch-size per poll per instance.", "重新启用轮询器；积压按每实例每次轮询一个批次的速度消化。"),
    prevention: t("Alert on stream length minus acknowledged growth / oldest unread age, not only on pending; config review for safety-critical flags.", "对 Stream 长度减去已确认的增长/最老未读年龄告警，而不只看 pending；对安全关键开关做配置审查。"),
    refs: ["iv.poller", "iv.consumer-read", "iv.yaml-consumer"],
  },
  {
    id: "inc.stale-cache",
    title: t("Stale event details on one replica", "某个副本上的活动详情陈旧"),
    dataKind: "simulated",
    alert: t("SIMULATED. After an admin cancels an event, replica-2 keeps showing it as OPEN for ~15 s; replica-1 updates within 200 ms. Joins are correctly refused everywhere.", "模拟。管理员取消活动后，replica-2 在约 15 秒内仍显示为 OPEN；replica-1 在 200 ms 内更新。所有副本上的 Join 都被正确拒绝。"),
    steps: [
      {
        prompt: t("Why are joins correct even though replica-2's page is stale?", "为什么 replica-2 页面陈旧，但 Join 仍然正确？"),
        options: [
          { text: t("Admission uses the Redis meta hash and the Lua script, never the read cache; the meta was synced after the cancel commit.", "准入使用 Redis 元数据 Hash 和 Lua 脚本，从不读取读缓存；元数据在取消提交后已同步。"), correct: true, why: t("`readCacheKeysAreDisjointFromTheAdmissionKeys`; `syncAdmissionMeta` after the commit.", "`readCacheKeysAreDisjointFromTheAdmissionKeys`；提交后调用 `syncAdmissionMeta`。") },
          { text: t("Caffeine is bypassed for admins.", "管理员会绕过 Caffeine。"), correct: false, why: t("Not a thing.", "没有这回事。") },
          { text: t("Luck.", "运气。"), correct: false, why: t("It's by design.", "这是设计使然。") },
        ],
      },
      {
        prompt: t("~15 s on one replica most likely means…", "单个副本约 15 秒，最可能意味着……"),
        options: [
          { text: t("That replica missed the Pub/Sub message and its reconcile sweep isn't running, so only the L1 TTL expired the entry.", "该副本错过了 Pub/Sub 消息，并且它的对账扫描没有运行，所以只有 L1 TTL 让条目过期。"), correct: true, why: t("C11: sweep ON 990 ms vs OFF 15041 ms.", "C11：扫描开启 990 ms，关闭 15041 ms。") },
          { text: t("The relay is down.", "中继宕了。"), correct: false, why: t("Replica-1 updated quickly, so the fence and publish happened.", "replica-1 很快更新，说明 fence 和发布都已发生。") },
          { text: t("The revision trigger didn't fire.", "版本触发器没有触发。"), correct: false, why: t("Then neither replica would update quickly.", "那样两个副本都不会快速更新。") },
        ],
      },
      {
        prompt: t("Fix and prevention?", "修复与预防？"),
        options: [
          { text: t("Enable the reconciler on replica-2 (`ACTIVITY_READ_CACHE_RECONCILE_ENABLED=true`), check its Redis subscription, and alert on per-replica reconcile activity.", "在 replica-2 上启用对账器（`ACTIVITY_READ_CACHE_RECONCILE_ENABLED=true`），检查其 Redis 订阅，并对每个副本的对账活动告警。"), correct: true, why: t("Restores the second line of defence.", "恢复第二道防线。") },
          { text: t("Lower the L2 TTL to 1 s.", "把 L2 TTL 降到 1 秒。"), correct: false, why: t("Doesn't fix L1 on replica-2 and multiplies load.", "没有修复 replica-2 的 L1，还会成倍增加负载。") },
          { text: t("Disable Caffeine.", "禁用 Caffeine。"), correct: false, why: t("Overreaction; the mechanisms exist, one was off.", "反应过度；机制都在，只是有一个被关掉了。") },
        ],
      },
    ],
    rootCause: t("A missed Pub/Sub message on one replica combined with a disabled anti-entropy sweep left staleness bounded only by the L1 TTL.", "某副本错过 Pub/Sub 消息，加上 anti-entropy 扫描被禁用，使陈旧只能靠 L1 TTL 兜底。"),
    fix: t("Re-enable reconciliation; verify the subscription.", "重新启用对账；验证订阅。"),
    prevention: t("Per-replica alerts on reconcile and subscriber health; config parity checks across replicas.", "对每个副本的对账和订阅健康告警；跨副本配置一致性检查。"),
    refs: ["iv.subscriber", "iv.reconciler-sweep", "iv.caffeine-invalidate"],
  },
  {
    id: "inc.kafka-consumer-crash",
    title: t("Notification consumer crash loop", "通知消费者崩溃循环"),
    dataKind: "simulated",
    alert: t("SIMULATED. notification-service restarts every few minutes (OOMKilled). `KafkaConsumerLagSustained` fires for `events.Registration` partition 1 only. Other partitions are at lag 0.", "模拟。notification-service 每隔几分钟重启一次（OOMKilled）。`KafkaConsumerLagSustained` 只对 `events.Registration` 的分区 1 触发。其他分区滞后为 0。"),
    steps: [
      {
        prompt: t("Are events being lost?", "事件在丢失吗？"),
        options: [
          { text: t("No — offsets are acknowledged only after the DB commit, so the record is redelivered after each restart.", "没有——offset 只在数据库提交后才确认，所以每次重启后都会重新投递该记录。"), correct: true, why: t("MANUAL_IMMEDIATE ack as the last statement.", "MANUAL_IMMEDIATE 确认是最后一条语句。") },
          { text: t("Yes, auto-commit skipped them.", "是的，自动提交跳过了它们。"), correct: false, why: t("Manual acknowledgment is used.", "使用的是手动确认。") },
          { text: t("Yes, the DLT took them.", "是的，DLT 拿走了它们。"), correct: false, why: t("A process crash never reaches the error handler.", "进程崩溃永远不会到达错误处理器。") },
        ],
      },
      {
        prompt: t("Why only one partition, and why doesn't the DLT help?", "为什么只有一个分区？为什么 DLT 帮不上忙？"),
        options: [
          { text: t("One record on that partition kills the JVM (OOM) before any exception is thrown, so the container's error handler never dead-letters it; the partition is stuck at that offset.", "该分区上的一条记录在抛出任何异常之前就让 JVM OOM，所以容器的错误处理器永远无法把它送进死信；该分区卡在这个 offset。"), correct: true, why: t("DLT routing needs an exception; a crash is not one. Order is preserved per partition, so later records wait.", "DLT 路由需要异常；崩溃不是异常。每个分区内保持顺序，所以后续记录在等待。") },
          { text: t("The inbox table is full.", "inbox 表满了。"), correct: false, why: t("Would be an exception, not an OOM.", "那会是异常，不是 OOM。") },
          { text: t("Rebalancing.", "再平衡。"), correct: false, why: t("A symptom, not the cause.", "是症状，不是原因。") },
        ],
      },
      {
        prompt: t("Will duplicates be created when it finally succeeds?", "最终成功时会产生重复吗？"),
        options: [
          { text: t("No — the inbox `ON CONFLICT DO NOTHING` makes repeated deliveries one effect.", "不会——inbox 的 `ON CONFLICT DO NOTHING` 让重复投递只产生一个效果。"), correct: true, why: t("E06 / `commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect`.", "E06 / `commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect`。") },
          { text: t("Yes, one per restart.", "会，每次重启一个。"), correct: false, why: t("Inbox prevents that.", "inbox 能防止。") },
          { text: t("Only if the version is older.", "只有版本更旧时才会。"), correct: false, why: t("Version guard prevents regression, inbox prevents duplicates.", "版本守卫防止回退，inbox 防止重复。") },
        ],
      },
    ],
    rootCause: t("A poison record that crashes the process instead of throwing; at-least-once + manual ack keep redelivering it.", "一条毒消息让进程崩溃而不是抛异常；至少一次 + 手动确认让它不断被重新投递。"),
    fix: t("Raise memory or fix the parsing path so it throws instead of exhausting memory; if needed, manually move that record to the DLT and advance the offset with a runbook step.", "增加内存或修复解析路径，让它抛异常而不是耗尽内存；必要时按手册步骤手动把该记录移入 DLT 并推进 offset。"),
    prevention: t("Enforce `max.message.bytes`/size checks before parsing; alert on restart counts and per-partition lag.", "在解析前强制 `max.message.bytes`/大小检查；对重启次数和分区级滞后告警。"),
    refs: ["iv.listener-on-record", "iv.kafka-error-handler", "iv.inbox-sql"],
  },
  {
    id: "inc.debezium-outage",
    title: t("Debezium / Kafka Connect outage", "Debezium / Kafka Connect 故障"),
    dataKind: "simulated",
    alert: t("SIMULATED. `KafkaConnectorDown` fires. Notification projection stops changing. Registrations continue normally. `pg_cdc_slot_retained_bytes` rising.", "模拟。`KafkaConnectorDown` 触发。通知投影不再变化。报名照常进行。`pg_cdc_slot_retained_bytes` 上升。"),
    steps: [
      {
        prompt: t("Are registrations affected?", "报名受影响吗？"),
        options: [
          { text: t("No — the outbox row commits with the registration; only downstream delivery is delayed.", "不受影响——outbox 行与报名一起提交；只有下游投递被延迟。"), correct: true, why: t("E17: registrations kept working during a messaging outage.", "E17：消息故障期间报名照常工作。") },
          { text: t("Yes, the outbox insert fails.", "受影响，outbox 插入失败。"), correct: false, why: t("The insert is a local table write.", "插入只是本地表写入。") },
          { text: t("Yes, the Lua script needs Kafka.", "受影响，Lua 脚本需要 Kafka。"), correct: false, why: t("No relation.", "没有关系。") },
        ],
      },
      {
        prompt: t("What is the main risk while Connect is down?", "Connect 宕机期间主要风险是什么？"),
        options: [
          { text: t("WAL accumulates for the slot; past `max_slot_wal_keep_size` the slot is invalidated and the position lost.", "WAL 为复制槽累积；超过 `max_slot_wal_keep_size` 后槽失效，位置丢失。"), correct: true, why: t("E08 measured retained WAL rising during a 62 s stop.", "E08 测得在 62 秒停止期间保留的 WAL 上升。") },
          { text: t("Duplicate registrations.", "重复报名。"), correct: false, why: t("Registration path unaffected.", "报名路径不受影响。") },
          { text: t("Redis memory.", "Redis 内存。"), correct: false, why: t("Unrelated.", "无关。") },
        ],
      },
      {
        prompt: t("Recovery?", "如何恢复？"),
        options: [
          { text: t("Restart Connect; the connector resumes from stored offsets (no snapshot); verify inbox count catches up with outbox count and WAL is released.", "重启 Connect；连接器从已存储的 offset 恢复（无需快照）；验证 inbox 数量追上 outbox 数量且 WAL 被释放。"), correct: true, why: t("E08: after recovery inbox 51/51, WAL released.", "E08：恢复后 inbox 51/51，WAL 被释放。") },
          { text: t("Re-snapshot from scratch.", "从头重新快照。"), correct: false, why: t("Unneeded while the slot is valid; creates duplicates.", "在槽仍有效时没必要；会产生重复。") },
          { text: t("Replay all outbox rows by hand.", "手动重放所有 outbox 行。"), correct: false, why: t("Debezium does this from the slot position.", "Debezium 会从槽的位置自动完成。") },
        ],
      },
    ],
    rootCause: t("The CDC reader stopped; the slot retained WAL; downstream lagged.", "CDC 读取者停止；复制槽保留 WAL；下游滞后。"),
    fix: t("Restore Connect and verify catch-up.", "恢复 Connect 并验证追平。"),
    prevention: t("Alerts on connector state, slot activity, retained WAL; capacity headroom under `max_slot_wal_keep_size`.", "对连接器状态、复制槽活动、保留 WAL 告警；在 `max_slot_wal_keep_size` 下留足余量。"),
    refs: ["iv.outbox-connector", "iv.alerts-wal", "iv.outbox-record"],
  },
  {
    id: "inc.wal-retention",
    title: t("WAL retention with connectors reporting RUNNING", "连接器显示 RUNNING 时的 WAL 保留"),
    dataKind: "simulated",
    alert: t("SIMULATED (modelled on the real lab case 7). `RetainedWalGrowthHigh` (critical) fires. Connect REST: both connectors and tasks RUNNING. No new records on `events.Registration` for 20 minutes.", "模拟（以真实实验案例 7 为原型）。`RetainedWalGrowthHigh`（严重）触发。Connect REST：两个连接器及任务都是 RUNNING。`events.Registration` 已 20 分钟没有新记录。"),
    steps: [
      {
        prompt: t("Which signal do you trust?", "你相信哪个信号？"),
        options: [
          { text: t("The end-to-end ones: `pg_replication_slots.active` and whether Kafka offsets move — not the connector's self-reported status.", "端到端的信号：`pg_replication_slots.active` 以及 Kafka offset 是否移动——而不是连接器自报的状态。"), correct: true, why: t("In case 7, RUNNING coexisted with inactive slots and zero records.", "在案例 7 中，RUNNING 与 inactive 的槽和零记录同时存在。") },
          { text: t("Connect REST — it says RUNNING.", "Connect REST——它说 RUNNING。"), correct: false, why: t("That is exactly what misled the lab.", "这正是误导实验的原因。") },
          { text: t("CPU usage of PostgreSQL.", "PostgreSQL 的 CPU 使用率。"), correct: false, why: t("Not diagnostic for slot consumption.", "不能诊断复制槽消费情况。") },
        ],
      },
      {
        prompt: t("The slots are inactive. What do you do?", "复制槽是 inactive。你怎么做？"),
        options: [
          { text: t("Restart the Connect worker; connectors resume from offsets; confirm the slots become active and WAL drops.", "重启 Connect worker；连接器从 offset 恢复；确认槽变为 active 且 WAL 下降。"), correct: true, why: t("Case 7 recovery: `docker restart` of Connect, no slot dropped, no snapshot.", "案例 7 的恢复：`docker restart` Connect，不删除槽，不做快照。") },
          { text: t("Drop and recreate the slots.", "删除并重建复制槽。"), correct: false, why: t("Loses the position — events committed meanwhile would never be published.", "会丢失位置——期间提交的事件将永远不会被发布。") },
          { text: t("Pause registrations.", "暂停报名。"), correct: false, why: t("Unnecessary; the outbox keeps them durable.", "没必要；outbox 让它们持久化。") },
        ],
      },
      {
        prompt: t("What prevents a repeat of the detection gap?", "什么能防止发现盲点再次出现？"),
        options: [
          { text: t("An alert on `pg_cdc_slot_active == 0` (for N minutes) regardless of connector status — the data is exported, the rule is not written yet.", "对 `pg_cdc_slot_active == 0`（持续 N 分钟）告警，不论连接器状态如何——数据已导出，规则尚未编写。"), correct: true, why: t("Documented open item in case 7.", "案例 7 中已记录的未完成事项。") },
          { text: t("A larger `max_slot_wal_keep_size`.", "更大的 `max_slot_wal_keep_size`。"), correct: false, why: t("Delays the damage, doesn't detect.", "推迟损害，但无法发现问题。") },
          { text: t("Restart Connect every hour.", "每小时重启一次 Connect。"), correct: false, why: t("Hides problems.", "掩盖问题。") },
        ],
      },
    ],
    rootCause: t("A Connect rebalance left tasks reporting RUNNING while not reading the slots (root trigger inferred: CPU starvation of Kafka on the host).", "Connect 再平衡后任务显示 RUNNING 但并未读取复制槽（根本触发因素为推断：宿主上 Kafka 的 CPU 饥饿）。"),
    fix: t("Restart the Connect worker.", "重启 Connect worker。"),
    prevention: t("Slot-activity alert; streaming preflight in the lab (done).", "复制槽活动告警；实验中的流动预检（已完成）。"),
    refs: ["iv.alerts-wal"],
  },
  {
    id: "inc.duplicate-processing",
    title: t("Duplicate notification intents", "重复的通知意图"),
    dataKind: "simulated",
    alert: t("SIMULATED. An analyst finds several registrations with more than one notification-like row in a lab table after a replay. The notification-service strategy endpoint was used during an experiment yesterday.", "模拟。分析师在一次重放后发现若干报名在一张实验表中有多于一行类似通知的记录。昨天的实验中使用过 notification-service 的策略接口。"),
    steps: [
      {
        prompt: t("In the default INBOX mode, can the same event id produce two intents?", "在默认 INBOX 模式下，同一事件 id 会产生两个意图吗？"),
        options: [
          { text: t("No — inbox PK `(consumer, event_id)` plus `notification_intents.source_event_id UNIQUE`.", "不会——inbox 主键 `(consumer, event_id)` 加上 `notification_intents.source_event_id UNIQUE`。"), correct: true, why: t("Two database-enforced guards.", "两道数据库强制的守卫。") },
          { text: t("Yes, under concurrency.", "会，在并发下。"), correct: false, why: t("`fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect`.", "`fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect`。") },
          { text: t("Yes, after a rebalance.", "会，在再平衡后。"), correct: false, why: t("Rebalance causes redelivery, which the inbox absorbs.", "再平衡导致重新投递，由 inbox 吸收。") },
        ],
      },
      {
        prompt: t("So where do the duplicates come from?", "那重复从哪里来？"),
        options: [
          { text: t("The lab-only `UNSAFE_NO_INBOX` strategy was left on; it deliberately writes unprotected rows to show the failure.", "仅实验用的 `UNSAFE_NO_INBOX` 策略没有关掉；它刻意写入无保护的行来演示故障。"), correct: true, why: t("`theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot`.", "`theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot`。") },
          { text: t("Debezium produced duplicates.", "Debezium 产生了重复。"), correct: false, why: t("Possible (at-least-once), but the inbox would absorb them in INBOX mode.", "可能（至少一次），但在 INBOX 模式下 inbox 会吸收它们。") },
          { text: t("PostgreSQL unique index is broken.", "PostgreSQL 唯一索引坏了。"), correct: false, why: t("No evidence; check configuration first.", "没有证据；先检查配置。") },
        ],
      },
      {
        prompt: t("Fix and prevention?", "修复与预防？"),
        options: [
          { text: t("Switch back to INBOX, clean the lab table, and keep lab endpoints disabled outside the lab (they require a property and a key).", "切换回 INBOX，清理实验表，并在实验环境之外保持实验接口禁用（它们需要配置开关和密钥）。"), correct: true, why: t("Lab switches are off by default (`LabDisabledTest`, `LabWithoutKeyTest`).", "实验开关默认关闭（`LabDisabledTest`、`LabWithoutKeyTest`）。") },
          { text: t("Add an in-memory dedupe set.", "增加一个内存去重集合。"), correct: false, why: t("Weaker than the database guarantee.", "比数据库保证更弱。") },
          { text: t("Disable retries.", "禁用重试。"), correct: false, why: t("Would risk lost events.", "会带来事件丢失的风险。") },
        ],
      },
    ],
    rootCause: t("A deliberately unsafe lab baseline left enabled after an experiment.", "实验结束后一个刻意不安全的实验基线没有关闭。"),
    fix: t("Restore INBOX mode; clean up.", "恢复 INBOX 模式；清理。"),
    prevention: t("Auto-reset lab switches; never enable the lab property outside the lab stack.", "实验开关自动重置；绝不在实验栈以外启用实验配置。"),
    refs: ["iv.consumer-mode", "iv.inbox-apply", "iv.inbox-schema"],
  },
  {
    id: "inc.failed-deployment",
    title: t("Failed deployment: migration breaks startup", "部署失败：迁移导致启动失败"),
    dataKind: "simulated",
    alert: t("SIMULATED / HYPOTHETICAL. A new activity-service version with a hypothetical migration `V6` (adds a NOT NULL column without a default to `event_registrations`) is rolling out. New pods crash-loop; old pods still serve. Flyway logs an error.", "模拟 / 假设。一个新的 activity-service 版本带有假设的迁移 `V6`（给 `event_registrations` 添加一个没有默认值的 NOT NULL 列）正在滚动发布。新 Pod 崩溃循环；旧 Pod 仍在服务。Flyway 记录了错误。"),
    steps: [
      {
        prompt: t("What most likely failed?", "最可能是什么失败了？"),
        options: [
          { text: t("The migration: adding a NOT NULL column without a default fails on a table with rows.", "迁移：在已有数据的表上添加没有默认值的 NOT NULL 列会失败。"), correct: true, why: t("PostgreSQL cannot fill existing rows.", "PostgreSQL 无法为已有行填值。") },
          { text: t("Redis connection.", "Redis 连接。"), correct: false, why: t("The Flyway error points to the schema.", "Flyway 错误指向 schema。") },
          { text: t("Keycloak.", "Keycloak。"), correct: false, why: t("Unrelated to Flyway.", "与 Flyway 无关。") },
        ],
      },
      {
        prompt: t("How should the change have been written?", "这个变更应该怎么写？"),
        options: [
          { text: t("Expand → backfill → contract: add the column nullable, backfill, then add NOT NULL — like the project's own V2 migration for the registration window.", "扩展 → 回填 → 收缩：先添加可空列，回填，再加 NOT NULL——就像项目自己 V2 迁移中报名窗口列的做法。"), correct: true, why: t("V2 adds `registration_opens_at` nullable, UPDATEs, then SET NOT NULL.", "V2 先添加可空的 `registration_opens_at`，执行 UPDATE，再 SET NOT NULL。") },
          { text: t("Use `ddl-auto: update`.", "使用 `ddl-auto: update`。"), correct: false, why: t("The project uses `validate` with Flyway on purpose.", "项目刻意使用 `validate` 配合 Flyway。") },
          { text: t("Drop and recreate the table.", "删除并重建表。"), correct: false, why: t("Data loss.", "数据丢失。") },
        ],
      },
      {
        prompt: t("Immediate action?", "即时行动？"),
        options: [
          { text: t("Halt the rollout and keep the old version serving; since the failed migration's transaction rolled back, fix forward with a corrected V6.", "暂停发布并让旧版本继续服务；由于失败迁移的事务已回滚，用修正后的 V6 向前修复。"), correct: true, why: t("PostgreSQL DDL is transactional; Flyway records the failure; old pods are compatible with the unchanged schema.", "PostgreSQL 的 DDL 是事务性的；Flyway 记录了失败；旧 Pod 与未改变的 schema 兼容。") },
          { text: t("Delete the Flyway history table.", "删除 Flyway 历史表。"), correct: false, why: t("Breaks migration tracking.", "会破坏迁移跟踪。") },
          { text: t("Scale the new pods up.", "扩容新 Pod。"), correct: false, why: t("They all fail the same way.", "它们都会以同样方式失败。") },
        ],
      },
    ],
    rootCause: t("A non-backward-compatible schema change written as a single step (hypothetical).", "一个非向后兼容的 schema 变更被写成单步（假设）。"),
    fix: t("Stop the rollout; ship a corrected expand/backfill/contract migration.", "停止发布；发布修正后的扩展/回填/收缩迁移。"),
    prevention: t("Run migrations against a production-like copy in CI; review migrations for backward compatibility; rolling updates keep old pods serving.", "在 CI 中针对类生产副本运行迁移；审查迁移的向后兼容性；滚动更新让旧 Pod 继续服务。"),
    refs: ["iv.v2-backfill"],
  },
  {
    id: "inc.release-failed",
    title: t("Seat short after a failed Redis release", "Redis 释放失败后少一个座位"),
    dataKind: "simulated",
    alert: t("SIMULATED (a documented real limitation). `groupevent_redis_release_failed_total` increased by 3 during a 20-second Redis blip. Organisers report a sold-out event that shows 3 free seats in PostgreSQL (`capacity - seats_taken = 3`).", "模拟（一个已记录的真实局限）。在 20 秒的 Redis 抖动期间，`groupevent_redis_release_failed_total` 增加了 3。组织者报告一个已售罄的活动在 PostgreSQL 中显示有 3 个空位（`capacity - seats_taken = 3`）。"),
    steps: [
      {
        prompt: t("What happened?", "发生了什么？"),
        options: [
          { text: t("Three cancels committed in PostgreSQL, but the Redis release after the commit failed, so the counter is 3 short and those subjects are still in the admitted set.", "三次取消已在 PostgreSQL 中提交，但提交后的 Redis 释放失败，所以计数器少 3，而这些 subject 仍在已准入集合中。"), correct: true, why: t("`cancel` releases Redis only after commit; a failure is logged and counted but not retried.", "`cancel` 只在提交后释放 Redis；失败会记录日志并计数，但不会重试。") },
          { text: t("The cancels were lost.", "取消丢失了。"), correct: false, why: t("They committed (`redisFailureAfterCancelDoesNotChangeCommittedResult`).", "它们已提交（`redisFailureAfterCancelDoesNotChangeCommittedResult`）。") },
          { text: t("Overselling.", "超卖。"), correct: false, why: t("The opposite: seats are under-offered.", "恰恰相反：座位少放了。") },
        ],
      },
      {
        prompt: t("Safe repair?", "安全的修复方式？"),
        options: [
          { text: t("For each affected subject, confirm PostgreSQL has no active row, then run the guarded release (SREM; INCR only if removed) — one at a time.", "对每个受影响的 subject，确认 PostgreSQL 中没有有效记录，然后执行受保护的释放（SREM；仅在移除成功时 INCR）——一次一个。"), correct: true, why: t("This is the documented repair; the guard prevents double release.", "这是已记录的修复方式；守卫防止重复释放。") },
          { text: t("SET the counter to capacity − seats_taken.", "把计数器 SET 为 容量 − seats_taken。"), correct: false, why: t("Ignores in-flight admissions (D8) and can oversell.", "忽略进行中的准入（D8），可能超卖。") },
          { text: t("INCR the counter by 3.", "把计数器 INCR 3。"), correct: false, why: t("Leaves the subjects in the admitted set; their re-joins would answer QUEUED forever.", "subject 仍留在已准入集合中；他们重新报名会永远返回 QUEUED。") },
        ],
      },
      {
        prompt: t("Which user-visible side effect should you also check?", "还应检查哪个用户可见的副作用？"),
        options: [
          { text: t("Those users' status may show QUEUED indefinitely and a re-join could be silently lost until the guarded release runs.", "这些用户的状态可能一直显示 QUEUED，在受保护释放执行前，他们的重新报名可能被静默丢失。"), correct: true, why: t("Documented residual leak (a) in `015-registration-reliability.md`.", "`015-registration-reliability.md` 中记录的残留泄漏 (a)。") },
          { text: t("Their CONFIRMED rows reappear.", "他们的 CONFIRMED 记录重新出现。"), correct: false, why: t("The cancel committed.", "取消已提交。") },
          { text: t("Nothing visible.", "没有可见影响。"), correct: false, why: t("Status reads consult the admitted set.", "状态读取会查询已准入集合。") },
        ],
      },
    ],
    rootCause: t("Post-commit Redis release is best-effort with no retry or reconciler (documented limitation).", "提交后的 Redis 释放是尽力而为，没有重试或对账（已记录的局限）。"),
    fix: t("Guarded per-subject repair after verifying PostgreSQL.", "在验证 PostgreSQL 后按 subject 做受保护的修复。"),
    prevention: t("Alert on `groupevent.redis.release.failed > 0`; add a retried, guarded release job (future improvement 1).", "对 `groupevent.redis.release.failed > 0` 告警；增加带重试的受保护释放任务（未来改进第 1 条）。"),
    refs: ["iv.reg-cancel", "iv.reg-release-redis", "iv.release-lua"],
  },
]

const bundle: ContentBundle = { questions: interviewQuestions, mockSets, incidents }
export default bundle
