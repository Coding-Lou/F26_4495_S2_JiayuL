import type { ContentBundle } from "../schema"

/**
 * Module m04: PostgreSQL and Transactions.
 * Every project claim was checked against Project/Backend/activity-service (working tree) or,
 * for history, against the named git commit. History excerpts are CodeBlocks (not refs) because
 * refs resolve against the working tree.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m04-modeling-constraints-indexes
    {
      id: "m04-modeling-constraints-indexes",
      moduleId: "m04",
      order: 10,
      title: { en: "Modelling, constraints and indexes: let the database refuse bad states", zh: "建模、约束与索引：让数据库拒绝非法状态" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m00-registration-problem"],
      goals: ["capstone", "intermediate", "l4", "l5"],
      businessProblem: {
        en: "Two rules must hold for every Group Event, forever, no matter which code path writes the data — the HTTP API, the stream consumer, an admin script, a migration, or a bug introduced next year:\n\n1. **Never more confirmed people than seats.**\n2. **One person holds at most one active registration per event** (they may have older `CANCELLED` or `FAILED` rows).\n\nIf these rules live only in Java `if` statements, any path that forgets them breaks them. Which rules can PostgreSQL itself enforce, and how?",
        zh: "对每个 Group Event，有两条规则必须永远成立——不管是哪条代码路径写入数据：HTTP API、Stream 消费者、管理员脚本、迁移脚本，或者明年引入的某个 bug：\n\n1. **已确认的人数永远不超过座位数。**\n2. **同一个人在同一个活动中最多只有一条活跃报名**（可以有更早的 `CANCELLED` 或 `FAILED` 记录）。\n\n如果这些规则只存在于 Java 的 `if` 语句里，任何忘记它们的路径都会破坏它们。哪些规则可以交给 PostgreSQL 自己强制执行？怎么做？",
      },
      prerequisiteKnowledge: {
        en: "Basic SQL (`CREATE TABLE`, `INSERT`, `UPDATE`), what a primary key is, and what an index is used for (finding rows without scanning the table). No PostgreSQL internals needed yet.",
        zh: "基础 SQL（`CREATE TABLE`、`INSERT`、`UPDATE`），知道主键（primary key）是什么、索引（index）用来做什么（不扫全表就能找到行）。暂时不需要 PostgreSQL 内部原理。",
      },
      naive: {
        explanation: {
          en: "The naive model stores rows and trusts the service: \"we check for an existing registration before inserting, so duplicates cannot happen\". The check and the insert are two statements, so two concurrent requests can both pass the check (the check-then-act race from Module 02). Nothing in the schema stops the second insert.",
          zh: "朴素做法只存数据、信任服务层：“我们插入前会先查有没有报名，所以不会重复”。可检查和插入是两条语句，两个并发请求都能通过检查（模块 02 的检查再执行竞态）。表结构里没有任何东西阻止第二条插入。",
        },
        code: {
          lang: "sql",
          generic: true,
          caption: { en: "Naive schema: no rule is enforced by the database", zh: "朴素表结构：数据库不强制任何规则" },
          code: `-- NOT project code
CREATE TABLE event_registrations (
    id                  UUID PRIMARY KEY,
    event_id            UUID NOT NULL,          -- no foreign key: can point at nothing
    participant_subject VARCHAR(255) NOT NULL,
    status              VARCHAR(16) NOT NULL    -- any string accepted, e.g. 'CONFRIMED'
);
-- no unique rule: two active rows for the same person are legal`,
        },
      },
      failure: {
        explanation: {
          en: "Request A and request B (the same user double-clicking) both run `SELECT ... WHERE event_id = ? AND participant_subject = ?`, both see nothing, both `INSERT`. The table now has two active rows. Later, a typo in a status string (`'CONFRIMED'`) is stored without complaint and silently excluded from every query. Each bug is invisible until a customer notices.",
          zh: "请求 A 和请求 B（同一用户双击）都执行 `SELECT ... WHERE event_id = ? AND participant_subject = ?`，都没查到，于是都 `INSERT`。表里出现两条活跃记录。之后状态字符串的拼写错误（`'CONFRIMED'`）也被默默存下，并从所有查询中悄悄消失。每个 bug 都要等到客户发现才暴露。",
        },
      },
      solution: {
        en: "The project moves every rule that can be expressed declaratively into the schema (Flyway migrations V1–V5):\n\n- **Primary keys** (`UUID PRIMARY KEY`) on every table.\n- **Foreign key** `fk_event_registrations_event`: a registration cannot point at a missing event. (This is why `recordFailure` writes no row for `EVENT_NOT_FOUND`.)\n- **CHECK constraints**: `capacity > 0`, `ends_at > starts_at`, status lists, `seats_taken >= 0 AND seats_taken <= capacity`, a valid registration window, and `failure_reason IS NULL OR status = 'FAILED'`.\n- **Partial unique index** `idx_event_registrations ON event_registrations (event_id, participant_subject) WHERE status in ('CONFIRMED', 'PENDING', 'WAITLISTED', 'REVIEW')`: one *active* row per person and event, while any number of `CANCELLED`/`FAILED` history rows are allowed. The status list matches `RegistrationStatus.ACTIVE_STATUSES` exactly.\n- **Query indexes** sized for real queries: a partial index for open events by trail, `(participant_subject, created_at DESC)` for \"my registrations\", and `(event_id, participant_subject, created_at DESC)` for the latest-row lookup, which the partial unique index cannot serve because it excludes FAILED rows (V3 says so in a comment).\n\nThe `CHECK (seats_taken <= capacity)` is a **last barrier**: even if a future bug removed `seats_taken < capacity` from `tryReserveSeat`, PostgreSQL would raise a constraint violation instead of overselling.",
        zh: "本项目把所有能声明式表达的规则都放进了表结构（Flyway 迁移 V1–V5）：\n\n- **主键**：每张表都有 `UUID PRIMARY KEY`。\n- **外键** `fk_event_registrations_event`：报名不能指向不存在的活动。（这也是 `recordFailure` 在 `EVENT_NOT_FOUND` 时不写行的原因。）\n- **CHECK 约束**：`capacity > 0`、`ends_at > starts_at`、状态枚举、`seats_taken >= 0 AND seats_taken <= capacity`、合法的报名窗口，以及 `failure_reason IS NULL OR status = 'FAILED'`。\n- **部分唯一索引（Partial unique index）** `idx_event_registrations ON event_registrations (event_id, participant_subject) WHERE status in ('CONFIRMED', 'PENDING', 'WAITLISTED', 'REVIEW')`：每人每活动只能有一条*活跃*记录，但 `CANCELLED`/`FAILED` 历史记录可以有任意多条。状态列表与 `RegistrationStatus.ACTIVE_STATUSES` 完全一致。\n- **按真实查询设计的索引**：按步道查开放活动的部分索引、用于“我的报名”的 `(participant_subject, created_at DESC)`，以及用于查最新一行的 `(event_id, participant_subject, created_at DESC)`——部分唯一索引排除了 FAILED 行，无法服务这个查询（V3 的注释写明了这一点）。\n\n`CHECK (seats_taken <= capacity)` 是**最后一道屏障**：即使将来有 bug 把 `seats_taken < capacity` 从 `tryReserveSeat` 中删掉，PostgreSQL 也会报约束违反，而不是超卖。",
      },
      solutionMermaid: `erDiagram
  group_events ||--o{ event_registrations : "fk_event_registrations_event"
  group_events {
    UUID id PK
    int capacity "CHECK capacity > 0"
    int seats_taken "CHECK 0..capacity"
    varchar status "CHECK OPEN/CANCELLED/COMPLETED"
    timestamptz registration_opens_at
    timestamptz registration_closes_at
    bigint revision "trigger-owned (V4)"
  }
  event_registrations {
    UUID id PK
    UUID event_id FK
    varchar participant_subject
    varchar status "CHECK list"
    varchar failure_reason "only when FAILED"
  }`,
      sourceRefs: [
        {
          ref: "m04.v2-registrations",
          note: {
            en: "The heart of the model. Lines 13–14: the capacity CHECK. Lines 37–39: the **partial unique index** — note the `WHERE status in (...)` clause; without it, a user who cancelled could never register again. Also notice the safe migration pattern in lines 1–12: add the columns nullable, backfill with `UPDATE`, then `SET NOT NULL`.",
            zh: "模型的核心。第 13–14 行：容量 CHECK。第 37–39 行：**部分唯一索引**——注意 `WHERE status in (...)` 子句；没有它，取消过报名的用户就再也无法报名。另外注意第 1–12 行的安全迁移模式：先加可空列，用 `UPDATE` 回填，再 `SET NOT NULL`。",
          },
          highlight: [13, 14, 30, 31, 37, 38, 39],
        },
        {
          ref: "m04.v1-group-events",
          note: {
            en: "CHECK constraints guard capacity, time range and status. `idx_group_events_trail_start` is itself partial (`WHERE status = 'OPEN'`): it only indexes rows that the trail query can return, so it stays small.",
            zh: "CHECK 约束保护容量、时间范围和状态。`idx_group_events_trail_start` 本身也是部分索引（`WHERE status = 'OPEN'`）：只索引查询可能返回的行，因此体积小。",
          },
          highlight: [14, 15, 16, 19, 20, 21],
        },
        {
          ref: "m04.v3-failure-reason",
          note: {
            en: "A cross-column CHECK (`failure_reason IS NULL OR status = 'FAILED'`) makes an inconsistent row impossible. The comment on lines 13–14 explains why a second, non-unique index was needed: the partial unique index cannot answer \"latest row of this person, whatever its status\".",
            zh: "跨列 CHECK（`failure_reason IS NULL OR status = 'FAILED'`）让不一致的行无法存在。第 13–14 行的注释解释了为什么还需要第二个非唯一索引：部分唯一索引回答不了“此人最新一行，不论状态”。",
          },
        },
        {
          ref: "m04.registration-status",
          note: {
            en: "`ACTIVE_STATUSES` is the Java mirror of the index predicate. If someone added a new active status in Java but not in the index (or the reverse), duplicates could slip through — keep them in sync.",
            zh: "`ACTIVE_STATUSES` 是索引谓词在 Java 中的镜像。如果有人只在 Java 里加了新的活跃状态而没改索引（或反过来），重复报名就可能漏过——两者必须保持同步。",
          },
        },
        {
          ref: "m04.v5-domain-outbox",
          note: {
            en: "The same idea in a later table: `UNIQUE (aggregatetype, aggregateid, aggregate_version)` guarantees one logical event per registration state transition, so a retried transaction cannot add a second event (details in Module 13).",
            zh: "后来的表沿用同一思路：`UNIQUE (aggregatetype, aggregateid, aggregate_version)` 保证每次报名状态转换只有一个逻辑事件，重试的事务无法再加一条（详见模块 13）。",
          },
          highlight: [26, 27],
        },
      ],
      extraCode: [
        {
          lang: "sql",
          generic: true,
          caption: { en: "How the partial unique index behaves (try it in psql)", zh: "部分唯一索引的行为（可以在 psql 里试）" },
          code: `-- event e1, user u1
INSERT INTO event_registrations VALUES (gen_random_uuid(), 'u1', 'e1', 'CONFIRMED', now(), now(), NULL); -- ok
INSERT INTO event_registrations VALUES (gen_random_uuid(), 'u1', 'e1', 'PENDING',   now(), now(), NULL);
-- ERROR: duplicate key value violates unique constraint "idx_event_registrations"
UPDATE event_registrations SET status = 'CANCELLED' WHERE participant_subject = 'u1';  -- leaves the index
INSERT INTO event_registrations VALUES (gen_random_uuid(), 'u1', 'e1', 'PENDING',   now(), now(), NULL); -- ok again
INSERT INTO event_registrations VALUES (gen_random_uuid(), 'u1', 'e1', 'FAILED',    now(), now(), 'FULL'); -- ok: FAILED is not indexed`,
        },
      ],
      testWalkthroughIds: ["wt.m04.unique-active", "EventRegistrationRepositoryTests#failedRegistrationStoresItsReasonAndIsNotActive", "EventRegistrationRepositoryTests#failureReasonIsRejectedOnAnyStatusButFailed", "EventRegistrationRepositoryTests#latestRegistrationIsTheNewestRow"],
      tradeoffs: [
        {
          option: { en: "Rules only in Java", zh: "规则只写在 Java 中" },
          pros: { en: "Easy to change, readable error messages.", zh: "易于修改，错误信息友好。" },
          cons: { en: "Every write path must remember every rule; concurrency defeats check-then-insert.", zh: "每条写路径都要记得每条规则；并发会击穿“先查再插”。" },
        },
        {
          option: { en: "Constraints in the schema + friendly handling in Java (chosen)", zh: "表结构约束 + Java 中友好处理（本项目方案）" },
          pros: { en: "Correct under any concurrency and any client; documents the model.", zh: "在任何并发、任何客户端下都正确；本身就是模型文档。" },
          cons: { en: "Violations arrive as `DataIntegrityViolationException`, which the service must translate (see `fulfill`). Changing a rule needs a migration.", zh: "违反约束时以 `DataIntegrityViolationException` 抛出，服务必须翻译它（见 `fulfill`）。修改规则需要迁移。" },
        },
        {
          option: { en: "Full unique constraint on (event_id, participant_subject)", zh: "对 (event_id, participant_subject) 建完整唯一约束" },
          pros: { en: "Simplest possible uniqueness.", zh: "最简单的唯一性。" },
          cons: { en: "A user could never register again after a cancellation or a FAILED attempt, and FAILED history could not be kept.", zh: "用户取消或失败一次后就永远无法再报名，也无法保留 FAILED 历史。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Two concurrent inserts for the same person", zh: "同一人的两条并发插入" }, whatHappens: { en: "The second `INSERT` waits for the first transaction (PostgreSQL waits on an uncommitted conflicting key), then fails with a unique violation once the first commits. Spring translates it to `DataIntegrityViolationException`.", zh: "第二条 `INSERT` 会等待第一个事务（PostgreSQL 遇到未提交的冲突键时会等待），第一个提交后它以唯一约束冲突失败，Spring 将其翻译为 `DataIntegrityViolationException`。" }, recovery: { en: "`fulfill` catches it, reads in a new transaction, and returns `ALREADY_ACTIVE`.", zh: "`fulfill` 捕获后在新事务中读取，返回 `ALREADY_ACTIVE`。" } },
        { stage: { en: "Registration for an event that does not exist", zh: "为不存在的活动报名" }, whatHappens: { en: "The foreign key rejects the insert.", zh: "外键拒绝插入。" }, recovery: { en: "`fulfill` checks `findById` and throws `EventNotFoundException`; `recordFailure` returns `NOT_APPLICABLE` because there is nothing to attach a row to.", zh: "`fulfill` 用 `findById` 检查并抛出 `EventNotFoundException`；`recordFailure` 返回 `NOT_APPLICABLE`，因为没有可关联的行。" } },
      ],
      recall: [
        { prompt: { en: "Why is the unique index on event_registrations *partial*?", zh: "为什么 event_registrations 上的唯一索引是*部分*索引？" }, answer: { en: "So uniqueness applies only to active statuses (CONFIRMED, PENDING, WAITLISTED, REVIEW). CANCELLED and FAILED rows are history; a person can have many of them and still register again.", zh: "让唯一性只作用于活跃状态（CONFIRMED、PENDING、WAITLISTED、REVIEW）。CANCELLED 和 FAILED 是历史记录，一个人可以有多条，并且仍能再次报名。" } },
        { prompt: { en: "Name the three independent barriers against overselling in this project.", zh: "说出本项目防止超卖的三道独立屏障。" }, answer: { en: "The Redis Lua admission (seat counter), the conditional UPDATE `tryReserveSeat` (`seats_taken < capacity`), and the CHECK constraint `seats_taken <= capacity`.", zh: "Redis Lua 准入（座位计数器）、条件更新 `tryReserveSeat`（`seats_taken < capacity`）、以及 CHECK 约束 `seats_taken <= capacity`。" } },
      ],
      quizIds: ["q.m04.partial-index-statuses", "q.m04.check-constraint-predict", "q.m04.fk-failed-row"],
      exerciseId: "ex.composite-unique",
      summary: {
        keyPoints: [
          { en: "Put every declarative rule in the schema: PK, FK, CHECK, UNIQUE.", zh: "所有能声明的规则都放进表结构：主键、外键、CHECK、唯一约束。" },
          { en: "A partial unique index enforces \"one active row\" while keeping history.", zh: "部分唯一索引实现“只有一条活跃记录”，同时保留历史。" },
          { en: "`CHECK (seats_taken <= capacity)` is the last barrier against overselling.", zh: "`CHECK (seats_taken <= capacity)` 是防超卖的最后屏障。" },
          { en: "Design indexes for the queries you actually run; a partial index cannot serve rows it excludes.", zh: "按实际查询设计索引；部分索引无法服务它排除的行。" },
        ],
        misconceptions: [
          { en: "\"We check in Java first, so a unique constraint is redundant.\" — The check and the insert can interleave.", zh: "“Java 里已经先查过了，唯一约束是多余的。”——检查和插入可能被交错。" },
          { en: "\"An index is only for speed.\" — A UNIQUE index is also a correctness rule.", zh: "“索引只是为了快。”——唯一索引同时是正确性规则。" },
        ],
      },
      glossary: ["g.m04-partial-unique-index", "g.m04-check-constraint"],
    },

    // ------------------------------------------------------------------ m04-acid-mvcc-isolation
    {
      id: "m04-acid-mvcc-isolation",
      moduleId: "m04",
      order: 20,
      title: { en: "ACID, MVCC and isolation levels (what PostgreSQL really guarantees)", zh: "ACID、MVCC 与隔离级别（PostgreSQL 到底保证什么）" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m04-modeling-constraints-indexes"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "During a flash sale, hundreds of fulfillment transactions touch the same `group_events` row while readers load the event page. We need to know exactly what each transaction can see and when it must wait — otherwise we cannot reason about whether `seats_taken` can ever be wrong.",
        zh: "抢票高峰时，数百个履约事务同时修改同一行 `group_events`，同时还有读者在加载活动页面。我们必须清楚每个事务能看到什么、何时必须等待——否则无法论证 `seats_taken` 是否可能出错。",
      },
      prerequisiteKnowledge: {
        en: "What a transaction is (`BEGIN … COMMIT/ROLLBACK`) and the previous lesson's constraints.",
        zh: "事务是什么（`BEGIN … COMMIT/ROLLBACK`），以及上一课的约束。",
      },
      naive: {
        explanation: {
          en: "A common belief: \"inside a transaction I am alone; what I read stays true until I commit\". In PostgreSQL's default isolation level, **READ COMMITTED**, that is false: each *statement* sees a fresh snapshot of committed data, so a value you read in statement 1 may already be outdated in statement 2.",
          zh: "常见误解：“在事务里我是独占的，读到的值在提交前一直有效”。在 PostgreSQL 默认隔离级别 **READ COMMITTED** 下，这是错的：每条*语句*看到的是一个新的已提交数据快照，第 1 条语句读到的值到第 2 条语句时可能已经过期。",
        },
        code: {
          lang: "sql",
          generic: true,
          caption: { en: "Two sessions, READ COMMITTED", zh: "两个会话，READ COMMITTED" },
          code: `-- Session A                                   -- Session B
BEGIN;
SELECT seats_taken FROM group_events WHERE id='e1';  -- 9 (capacity 10)
                                                BEGIN;
                                                UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id='e1';
                                                COMMIT;                 -- now 10
-- A still believes 9 and decides "one seat left"
UPDATE group_events SET seats_taken = 10 WHERE id='e1';  -- writes an absolute value: lost update
COMMIT;`,
        },
      },
      failure: {
        explanation: {
          en: "Session A acted on a stale read. Its absolute write (`SET seats_taken = 10`) overwrote B's increment: two people booked, the counter says one — a **lost update**. Nothing failed, no error was raised. Isolation level alone did not protect A, because the decision was made in application logic between two statements.",
          zh: "会话 A 基于过期读取做了决定。它的绝对值写入（`SET seats_taken = 10`）覆盖了 B 的自增：两个人订了座，计数器只记了一个——这就是**丢失更新（lost update）**。没有任何报错。隔离级别本身没能保护 A，因为决策是在两条语句之间的应用逻辑中做出的。",
        },
        playgroundId: "a-db-concurrency",
      },
      solution: {
        en: "**ACID** in one line each: *Atomicity* — all statements of a transaction commit or none do (rollback undoes them). *Consistency* — constraints hold at commit. *Isolation* — concurrent transactions interfere only in ways the isolation level allows. *Durability* — a committed transaction survives a crash (WAL).\n\n**MVCC (multi-version concurrency control):** an `UPDATE` writes a *new row version*; readers keep seeing the version that was committed when their snapshot was taken. Consequence: **readers never block writers and writers never block readers**. Writers of the *same row* do block each other: an `UPDATE` takes a row lock held until commit.\n\n**Isolation levels in PostgreSQL:**\n- `READ COMMITTED` (default, and the project never overrides it): each statement gets a new snapshot. If an `UPDATE` finds its target row locked by another transaction, it waits; when that transaction commits, PostgreSQL **re-evaluates the `WHERE` clause against the newly committed row version** and updates only if it still matches.\n- `REPEATABLE READ`: one snapshot for the whole transaction. In the same situation the second `UPDATE` fails with *could not serialize access due to concurrent update* — the application must retry.\n- `SERIALIZABLE`: like REPEATABLE READ plus detection of read/write dependency cycles; more serialization failures, more retries.\n\nThis re-check in READ COMMITTED is exactly why the project's single-statement conditional update (`tryReserveSeat`, next lesson) is safe without any explicit lock or retry loop.",
        zh: "**ACID** 一句话版：*原子性（Atomicity）*——事务的所有语句要么全部提交，要么全部不生效（回滚撤销它们）。*一致性（Consistency）*——提交时约束成立。*隔离性（Isolation）*——并发事务只按隔离级别允许的方式相互影响。*持久性（Durability）*——已提交的事务在崩溃后仍然存在（WAL）。\n\n**MVCC（多版本并发控制）**：`UPDATE` 会写出一个*新的行版本*；读者继续看到自己快照建立时已提交的版本。结果是：**读不阻塞写，写不阻塞读**。但写*同一行*的写者会互相阻塞：`UPDATE` 会持有行锁直到提交。\n\n**PostgreSQL 的隔离级别：**\n- `READ COMMITTED`（默认，本项目从未覆盖）：每条语句一个新快照。如果 `UPDATE` 发现目标行被其他事务锁住，它会等待；那个事务提交后，PostgreSQL 会**基于新提交的行版本重新评估 `WHERE` 条件**，仍然满足才更新。\n- `REPEATABLE READ`：整个事务一个快照。同样情况下第二个 `UPDATE` 会以 *could not serialize access due to concurrent update* 失败——应用必须重试。\n- `SERIALIZABLE`：在 REPEATABLE READ 基础上检测读写依赖环；序列化失败更多、重试更多。\n\nREAD COMMITTED 下的这次“重新检查”，正是项目中单条语句的条件更新（`tryReserveSeat`，下一课）无需显式加锁、无需重试循环也安全的原因。",
      },
      solutionMermaid: `sequenceDiagram
  participant T1 as Tx 1
  participant PG as group_events row (9/10)
  participant T2 as Tx 2
  T1->>PG: UPDATE ... WHERE seats_taken < capacity (locks row, 10/10 uncommitted)
  T2->>PG: UPDATE ... same WHERE
  Note over T2: waits for the row lock
  T1->>PG: COMMIT
  PG-->>T2: re-check WHERE on new version: 10 < 10 is false
  T2-->>T2: 0 rows updated`,
      sourceRefs: [
        {
          ref: "core.repo-try-reserve",
          note: {
            en: "No isolation level is set anywhere in activity-service (searched: no `isolation`, no `@Lock`, no `@Version`). This statement therefore runs under PostgreSQL's default READ COMMITTED, and its safety relies on the WHERE re-check described above.",
            zh: "activity-service 中没有任何地方设置隔离级别（已搜索：没有 `isolation`、`@Lock`、`@Version`）。所以这条语句运行在 PostgreSQL 默认的 READ COMMITTED 下，它的安全性依赖上面描述的 WHERE 重新检查。",
          },
          highlight: [20, 21, 22, 23, 24, 25, 26, 27, 28],
        },
      ],
      tradeoffs: [
        {
          option: { en: "READ COMMITTED + single-statement conditional writes (project)", zh: "READ COMMITTED + 单语句条件写（本项目）" },
          pros: { en: "No serialization failures to retry; row waits are short.", zh: "没有需要重试的序列化失败；行等待时间短。" },
          cons: { en: "Multi-statement read-then-write logic is NOT protected; you must design every decision as one statement or lock explicitly.", zh: "多语句的先读后写逻辑不受保护；每个决策都必须设计成一条语句，或显式加锁。" },
        },
        {
          option: { en: "SERIALIZABLE everywhere", zh: "全部使用 SERIALIZABLE" },
          pros: { en: "Read-then-write logic becomes safe by construction.", zh: "先读后写逻辑天然安全。" },
          cons: { en: "Under a hot row many transactions abort and must be retried; retry code is mandatory.", zh: "热点行下大量事务被中止，必须重试；重试代码不可省略。" },
        },
      ],
      recall: [
        { prompt: { en: "In READ COMMITTED, what happens when an UPDATE hits a row locked by another transaction that then commits?", zh: "在 READ COMMITTED 下，UPDATE 碰到被另一个事务锁住、随后提交的行时会发生什么？" }, answer: { en: "It waits for the lock, then re-evaluates its WHERE clause against the newly committed row version, and updates only if the row still matches (otherwise 0 rows).", zh: "它等待锁，然后基于新提交的行版本重新评估 WHERE 条件，只有仍然匹配才更新（否则影响 0 行）。" } },
        { prompt: { en: "Does MVCC mean writers never wait?", zh: "MVCC 是否意味着写者永远不等待？" }, answer: { en: "No. Readers and writers do not block each other, but two writers of the same row do: the second waits for the first's row lock until commit or rollback.", zh: "不是。读写互不阻塞，但同一行的两个写者会：第二个要等第一个的行锁，直到提交或回滚。" } },
      ],
      quizIds: ["q.m04.read-committed-recheck", "q.m04.mvcc-readers", "q.m04.isolation-choice"],
      summary: {
        keyPoints: [
          { en: "PostgreSQL default is READ COMMITTED; the project never changes it.", zh: "PostgreSQL 默认 READ COMMITTED；本项目从未修改。" },
          { en: "MVCC: readers and writers don't block each other; writers of one row do.", zh: "MVCC：读写互不阻塞；同一行的写者互相阻塞。" },
          { en: "READ COMMITTED re-checks an UPDATE's WHERE after waiting for a row lock.", zh: "READ COMMITTED 在等待行锁后会重新检查 UPDATE 的 WHERE。" },
          { en: "Isolation does not save a decision made in Java between two statements.", zh: "隔离级别救不了在两条语句之间由 Java 做出的决策。" },
        ],
        misconceptions: [
          { en: "\"A transaction sees a frozen copy of the database.\" — Only in REPEATABLE READ / SERIALIZABLE.", zh: "“事务看到的是数据库的冻结副本。”——只有 REPEATABLE READ / SERIALIZABLE 才是。" },
          { en: "\"Higher isolation is always better.\" — It trades anomalies for aborts and retries.", zh: "“隔离级别越高越好。”——它是用中止和重试换取更少的异常。" },
        ],
      },
      glossary: ["g.m04-mvcc", "g.m04-read-committed"],
      playgrounds: ["a-db-concurrency"],
    },

    // ------------------------------------------------------------------ m04-read-then-update
    {
      id: "m04-read-then-update",
      moduleId: "m04",
      order: 30,
      title: { en: "Read-then-update is unsafe; the conditional UPDATE is the fix", zh: "先读后写不安全；条件更新才是解法" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m04-acid-mvcc-isolation"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An event has **one seat left** (`seats_taken = 9`, `capacity = 10`). Two fulfillment transactions for two different people run at the same moment. Exactly one must get the seat, the other must be told *full*, and `seats_taken` must end at exactly 10 — never 11, never a lost increment.",
        zh: "一个活动**只剩一个座位**（`seats_taken = 9`，`capacity = 10`）。两个人的履约事务同时运行。必须恰好一人拿到座位，另一人得到“已满”，而且 `seats_taken` 最终必须恰好是 10——不能是 11，也不能丢掉一次自增。",
      },
      prerequisiteKnowledge: {
        en: "READ COMMITTED and the WHERE re-check (previous lesson); the check-then-act race (`m02-threads-races`). You should also know that JPA loads a row into a Java object (an *entity*) and writes it back on `save`/commit.",
        zh: "READ COMMITTED 与 WHERE 重新检查（上一课）；检查再执行竞态（`m02-threads-races`）。还需要知道 JPA 会把一行加载成 Java 对象（*实体*），并在 `save`/提交时写回。",
      },
      naive: {
        explanation: {
          en: "The textbook JPA version reads the entity, checks the count in Java and writes it back. Every line looks correct; the bug is the time between the read and the write.",
          zh: "教科书式的 JPA 写法：读实体，在 Java 里检查数量，再写回。每一行看起来都对；bug 出在读和写之间的时间差。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "UNSAFE read-then-update (not project code)", zh: "不安全的先读后写（非项目代码）" },
          code: `@Transactional
public boolean reserve(UUID eventId) {
    GroupEvent e = repository.findById(eventId).orElseThrow();   // SELECT ... (seats_taken = 9)
    if (e.getSeatsTaken() >= e.getCapacity()) {                  // decision on a snapshot
        return false;
    }
    e.setSeatsTaken(e.getSeatsTaken() + 1);                      // 9 + 1 computed in Java
    return true;                                                 // UPDATE ... SET seats_taken = 10 at commit
}`,
        },
      },
      failure: {
        explanation: {
          en: "T1 and T2 both `SELECT` and both see 9. Both pass the check. Both compute 10 in Java. T1 commits `seats_taken = 10`; T2 waits for T1's row lock, then — because its UPDATE is `SET seats_taken = 10 WHERE id = ?` (an absolute value with no condition) — re-checks a WHERE that still matches and writes 10 again. **Two registrations, counter 10: a lost update and an oversold event.** If the code instead wrote `seats_taken + 1` in SQL but kept the Java check, both would commit and the counter would reach 11 (here the CHECK constraint would reject the second, turning an oversell into an unexplained error).",
          zh: "T1 和 T2 都 `SELECT`，都看到 9，都通过检查，都在 Java 中算出 10。T1 提交 `seats_taken = 10`；T2 等待 T1 的行锁，然后——因为它的 UPDATE 是 `SET seats_taken = 10 WHERE id = ?`（绝对值、没有条件）——重新检查的 WHERE 仍然匹配，于是再次写入 10。**两条报名，计数器却是 10：丢失更新 + 超卖。** 如果代码在 SQL 里写 `seats_taken + 1` 但保留 Java 检查，两者都会提交，计数器变成 11（本项目的 CHECK 约束会拒绝第二个，把超卖变成一个莫名其妙的错误）。",
        },
        playgroundId: "a-db-concurrency",
        mermaid: `sequenceDiagram
  participant T1
  participant DB as group_events (9/10)
  participant T2
  T1->>DB: SELECT seats_taken -> 9
  T2->>DB: SELECT seats_taken -> 9
  T1->>DB: UPDATE SET seats_taken = 10
  T2->>DB: UPDATE SET seats_taken = 10 (waits)
  T1->>DB: COMMIT
  T2->>DB: WHERE id = ? still matches -> writes 10
  Note over DB: 2 people, counter 10: lost update`,
      },
      solution: {
        en: "Make the **check and the write one statement**, so the database evaluates the condition on the row it is about to change, under the row lock:\n\n```sql\nUPDATE group_events\nSET seats_taken = seats_taken + 1, updated_at = :now\nWHERE id = :eventId\n  AND status = 'OPEN'\n  AND seats_taken < capacity\n  AND registration_opens_at <= :now\n  AND :now < registration_closes_at\n```\n\nThe method returns the **number of affected rows**: `1` = seat reserved, `0` = refused. With one seat left, T1 updates (9 → 10, row locked). T2's UPDATE waits; after T1 commits, READ COMMITTED re-evaluates the WHERE on the new version: `10 < 10` is false, so T2 updates **0 rows**. No lost update, no oversell, no explicit lock, no retry loop.\n\nThree details make the project version robust:\n1. **The arithmetic is in SQL** (`seats_taken + 1`), never computed in Java.\n2. **Every eligibility rule is in the same WHERE** (status, window), so a cancellation or a closed window between admission and fulfillment is also caught atomically.\n3. **The entity cannot write `seats_taken`**: `GroupEvent` maps it `insertable = false, updatable = false`, so a stale entity saved later cannot overwrite the counter (proved by `GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken`).\n\nA `0` does not say *why*. `RegistrationFulfillmentService#fulfill` therefore rolls back, then reads the event once to pick a business reason (CANCELLED, CLOSED, NOT_OPEN, FULL). That diagnosis read only labels the outcome — correctness was already decided by the UPDATE.",
        zh: "把**检查和写入合成一条语句**，让数据库在持有行锁时，对即将修改的那一行评估条件：\n\n```sql\nUPDATE group_events\nSET seats_taken = seats_taken + 1, updated_at = :now\nWHERE id = :eventId\n  AND status = 'OPEN'\n  AND seats_taken < capacity\n  AND registration_opens_at <= :now\n  AND :now < registration_closes_at\n```\n\n方法返回**受影响行数**：`1` = 预留成功，`0` = 被拒绝。只剩一个座位时，T1 更新（9 → 10，行被锁）。T2 的 UPDATE 等待；T1 提交后，READ COMMITTED 基于新版本重新评估 WHERE：`10 < 10` 为假，于是 T2 更新 **0 行**。没有丢失更新、没有超卖、没有显式锁、没有重试循环。\n\n项目版本有三个让它更健壮的细节：\n1. **算术在 SQL 里**（`seats_taken + 1`），绝不在 Java 中计算。\n2. **所有资格规则都在同一个 WHERE 里**（状态、报名窗口），所以准入与履约之间发生的取消或窗口关闭也会被原子地拦住。\n3. **实体无法写 `seats_taken`**：`GroupEvent` 把它映射为 `insertable = false, updatable = false`，之后保存的过期实体无法覆盖计数器（由 `GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken` 证明）。\n\n`0` 并不说明*原因*。所以 `RegistrationFulfillmentService#fulfill` 先回滚，再读一次活动来选择业务原因（CANCELLED、CLOSED、NOT_OPEN、FULL）。这次诊断读取只是给结果贴标签——正确性已经由 UPDATE 决定。",
      },
      solutionMermaid: `sequenceDiagram
  participant T1
  participant DB as group_events (9/10)
  participant T2
  T1->>DB: UPDATE ... WHERE seats_taken < capacity
  Note over DB: 10/10, row locked by T1
  T2->>DB: same UPDATE (waits for lock)
  T1->>DB: COMMIT -> returns 1
  DB-->>T2: re-check: 10 < 10 false -> returns 0
  T2->>T2: setRollbackOnly, report FULL`,
      sourceRefs: [
        {
          ref: "core.repo-try-reserve",
          note: {
            en: "The whole decision is one native `UPDATE`. `@Modifying` tells Spring Data this query changes data and returns an `int` row count. Read the WHERE as the complete business rule: open, not full, inside the window (opens inclusive `<=`, closes exclusive `<`) — the same boundaries the Redis Lua script uses.",
            zh: "整个决策就是一条原生 `UPDATE`。`@Modifying` 告诉 Spring Data 这条查询会修改数据并返回 `int` 行数。把 WHERE 当作完整的业务规则来读：开放、未满、在窗口内（开放时间包含 `<=`，截止时间不包含 `<`）——与 Redis Lua 脚本的边界相同。",
          },
          highlight: [21, 22, 25, 26, 27, 28],
          io: {
            input: { en: "eventId, now (the application Clock).", zh: "eventId、now（应用 Clock）。" },
            output: { en: "1 = seat reserved, 0 = refused (missing event, not OPEN, full, or outside the window).", zh: "1 = 已预留，0 = 被拒（活动不存在、非 OPEN、已满或不在窗口内）。" },
            sideEffects: { en: "seats_taken + 1 and updated_at; takes the row lock until the surrounding transaction ends. Does not advance `revision` (V4 trigger ignores seats_taken).", zh: "seats_taken + 1 并更新 updated_at；持有行锁直到外层事务结束。不会推进 `revision`（V4 触发器忽略 seats_taken）。" },
            transaction: { en: "`@Transactional` (REQUIRED): joins the caller's transaction (TransactionTemplate in `fulfill`), or opens its own when called alone (as tests do).", zh: "`@Transactional`（REQUIRED）：加入调用方事务（`fulfill` 中的 TransactionTemplate），单独调用时（如测试）自己开启事务。" },
            failure: { en: "A concurrent writer makes it wait, never fail; 0 rows is a normal business answer, not an exception.", zh: "并发写者只会让它等待，不会让它失败；0 行是正常的业务答案，不是异常。" },
          },
        },
        {
          ref: "m04.repo-try-release",
          note: {
            en: "The mirror image for cancellation: `seats_taken - 1` guarded by `seats_taken > 0`, so the counter can never go negative even if cancel logic ran twice.",
            zh: "取消时的镜像操作：`seats_taken - 1`，由 `seats_taken > 0` 保护，即使取消逻辑运行两次，计数器也不会变成负数。",
          },
        },
        {
          ref: "m04.group-event-columns",
          note: {
            en: "`seats_taken` is `insertable = false, updatable = false`: Hibernate never includes it in an INSERT or UPDATE. Only the two native statements change it. This closes the lost-update door from the naive version.",
            zh: "`seats_taken` 是 `insertable = false, updatable = false`：Hibernate 的 INSERT/UPDATE 永远不包含它，只有两条原生语句能修改它。这关上了朴素版本中“丢失更新”的门。",
          },
        },
        {
          ref: "core.fulfill",
          note: {
            en: "Lines 102–110: `== 1` confirms; anything else calls `status.setRollbackOnly()`. Lines 129–145 run **after** the rollback and only translate the refusal into an `EventJoinReason`. Notice line 142: if seats look free in this later read, the message is \"Could not reserve a seat; please try again\" — the read is not atomic with the UPDATE, so the code does not pretend it is.",
            zh: "第 102–110 行：`== 1` 才确认，否则调用 `status.setRollbackOnly()`。第 129–145 行在回滚**之后**运行，只负责把拒绝翻译成 `EventJoinReason`。注意第 142 行：如果这次后续读取看起来还有空位，提示是 “Could not reserve a seat; please try again”——这次读取和 UPDATE 不是原子的，代码没有假装它是。",
          },
          highlight: [102, 103, 109, 129, 142, 143],
        },
      ],
      extraCode: [
        {
          lang: "sql",
          generic: true,
          caption: { en: "Reproduce it yourself in two psql windows", zh: "在两个 psql 窗口里亲手复现" },
          code: `-- Window A
BEGIN;
UPDATE group_events SET seats_taken = seats_taken + 1
 WHERE id = 'e1' AND seats_taken < capacity;   -- UPDATE 1 (now 10/10, uncommitted)

-- Window B (blocks here)
BEGIN;
UPDATE group_events SET seats_taken = seats_taken + 1
 WHERE id = 'e1' AND seats_taken < capacity;

-- Window A
COMMIT;
-- Window B now prints: UPDATE 0   <- the WHERE was re-checked on the committed row`,
        },
      ],
      testWalkthroughIds: ["wt.m04.last-seat", "wt.m04.stale-entity", "GroupEventServiceTests#claimExactlyWhenRegistrationOpensChangesOneRow", "GroupEventServiceTests#claimExactlyWhenRegistrationClosesChangesNothing", "GroupEventServiceTests#seatChangesUpdateTheEventTimestamp"],
      tradeoffs: [
        {
          option: { en: "Conditional UPDATE (project)", zh: "条件更新（本项目）" },
          pros: { en: "One round trip, atomic, no retry loop, no explicit lock, works under READ COMMITTED.", zh: "一次往返、原子、无重试循环、无显式锁、在 READ COMMITTED 下有效。" },
          cons: { en: "Returns only a row count: the reason must be diagnosed separately. Every writer still queues on the hot row's lock.", zh: "只返回行数：原因需另行诊断。所有写者仍会在热点行锁上排队。" },
        },
        {
          option: { en: "SELECT ... FOR UPDATE then check then UPDATE", zh: "SELECT ... FOR UPDATE 后检查再 UPDATE" },
          pros: { en: "Rich decision logic in Java with the row locked; the reason is known immediately.", zh: "在行被锁时用 Java 做复杂决策；原因立刻可知。" },
          cons: { en: "Two round trips while holding the lock, longer lock time; easy to forget FOR UPDATE.", zh: "持锁期间两次往返，锁持有更久；容易忘记加 FOR UPDATE。" },
        },
        {
          option: { en: "Optimistic @Version", zh: "乐观锁 @Version" },
          pros: { en: "No lock held while thinking; good for low contention.", zh: "思考期间不持锁；适合低争用。" },
          cons: { en: "On a hot row most transactions fail and retry — the worst case of a flash sale.", zh: "热点行上大多数事务失败并重试——正是抢票的最坏情况。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Event cancelled between admission and fulfillment", zh: "准入与履约之间活动被取消" }, whatHappens: { en: "`status = 'OPEN'` is false → 0 rows → rollback → diagnosis finds CANCELLED → `EventRegistrationException(CANCELLED)`.", zh: "`status = 'OPEN'` 为假 → 0 行 → 回滚 → 诊断发现 CANCELLED → `EventRegistrationException(CANCELLED)`。" }, recovery: { en: "The consumer records FAILED/CANCELLED and compensates the Redis seat (Module 07).", zh: "消费者写入 FAILED/CANCELLED 并补偿 Redis 座位（模块 07）。" } },
        { stage: { en: "Redis allowed an admission but PostgreSQL is full (drift)", zh: "Redis 准入了，但 PostgreSQL 已满（漂移）" }, whatHappens: { en: "`seats_taken < capacity` is false → 0 rows → FULL.", zh: "`seats_taken < capacity` 为假 → 0 行 → FULL。" }, recovery: { en: "PostgreSQL wins; tested by `GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated`.", zh: "以 PostgreSQL 为准；由 `GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated` 测试。" } },
        { stage: { en: "Transaction rolls back after the UPDATE returned 1", zh: "UPDATE 返回 1 后事务回滚" }, whatHappens: { en: "The increment disappears with the rollback (atomicity), and the row lock is released.", zh: "自增随回滚一起消失（原子性），行锁释放。" }, recovery: { en: "Nothing to repair in PostgreSQL; the stream entry is retried.", zh: "PostgreSQL 无需修复；Stream 消息会重试。" } },
      ],
      recall: [
        { prompt: { en: "Why does a conditional UPDATE not oversell under READ COMMITTED?", zh: "为什么条件更新在 READ COMMITTED 下不会超卖？" }, answer: { en: "Check and write are one statement on a locked row. A concurrent UPDATE waits for the lock and then re-evaluates the WHERE on the committed version, so the second sees `seats_taken < capacity` as false and updates 0 rows.", zh: "检查和写入是对已锁行的一条语句。并发 UPDATE 等锁后基于已提交版本重新评估 WHERE，于是第二个看到 `seats_taken < capacity` 为假，更新 0 行。" } },
        { prompt: { en: "What does 0 affected rows mean, and how does the project find out why?", zh: "影响 0 行代表什么？项目如何得知原因？" }, answer: { en: "Some WHERE condition failed (missing, not OPEN, full, outside window). After rolling back, `fulfill` reads the event once and maps status/window/seats to CANCELLED, CLOSED, NOT_OPEN or FULL.", zh: "某个 WHERE 条件不满足（不存在、非 OPEN、已满、不在窗口）。回滚后 `fulfill` 读一次活动，按状态/窗口/座位映射为 CANCELLED、CLOSED、NOT_OPEN 或 FULL。" } },
        { prompt: { en: "Why is `seats_taken` mapped as not insertable and not updatable?", zh: "为什么 `seats_taken` 映射为不可插入、不可更新？" }, answer: { en: "So a stale JPA entity can never write an old counter back; only the atomic native UPDATEs change it.", zh: "这样过期的 JPA 实体永远无法把旧计数器写回；只有原子的原生 UPDATE 能修改它。" } },
      ],
      quizIds: ["q.m04.rtu-findbug", "q.m04.rtu-race", "q.m04.rtu-zero-rows", "q.m04.rtu-interview"],
      exerciseId: "ex.pg-conditional-update",
      interviewIds: ["q.m04.rtu-interview"],
      spoken: {
        s30: "Reading the seat count, checking it in Java and writing it back is a race: two transactions can both read nine of ten and both book. We do the check and the increment in one conditional UPDATE — set seats_taken plus one where seats_taken is below capacity and the event is open. It returns one or zero rows, and Postgres guarantees only one transaction gets the last seat.",
        s60: "The classic bug is read-then-update: you load the event, check seats in Java, and save. Two transactions read the same value and both pass. Our fix is a single conditional UPDATE in GroupEventRepository, tryReserveSeat: increment seats_taken where the event is open, not full and inside the registration window. Under Postgres's default READ COMMITTED, a second UPDATE on the same row waits for the lock and then re-checks the WHERE against the committed version, so it updates zero rows. A zero means refused; the service rolls back and does one read just to choose the reason — cancelled, closed, not open or full. We also map seats_taken as not updatable in JPA so a stale entity can't overwrite it.",
        s120: "Let me explain with one seat left. In the naive version both transactions select, both see nine of ten, both increment in Java and save — you get a lost update or an oversell, and no error. We collapsed the decision into one statement: update group_events set seats_taken = seats_taken + 1 where id matches, status is OPEN, seats_taken is less than capacity and now is inside the registration window. The method returns the affected row count. Why is that safe? The first UPDATE takes a row lock. The second waits, and when the first commits, READ COMMITTED re-evaluates the WHERE on the new row version — ten is not less than ten — so it returns zero. No retry loop, no explicit lock, one round trip. Two supporting details: the arithmetic is in SQL, and the entity maps seats_taken as insertable false and updatable false, so JPA can never write a stale value — there's a test that saves a stale entity and checks the counter survives. And there's a CHECK constraint seats_taken <= capacity as a last barrier. The trade-off is that zero rows doesn't tell you why, so after rolling back we read the event once purely to label the failure, and every writer still serializes on the hot row — which is exactly why admission is done in Redis first.",
      },
      summary: {
        keyPoints: [
          { en: "Never decide in Java between a SELECT and an UPDATE on contended data.", zh: "在争用数据上，绝不在 SELECT 和 UPDATE 之间用 Java 做决策。" },
          { en: "Put the whole rule in one UPDATE's WHERE and use the row count as the answer.", zh: "把整个规则放进一个 UPDATE 的 WHERE，用行数作为答案。" },
          { en: "Arithmetic in SQL; counters not writable from the entity.", zh: "算术放在 SQL 中；计数器不可通过实体写入。" },
          { en: "0 rows is a business answer; diagnose the reason afterwards without pretending it is atomic.", zh: "0 行是业务答案；事后诊断原因，但不要假装诊断是原子的。" },
        ],
        misconceptions: [
          { en: "\"@Transactional makes read-then-update safe.\" — Not under READ COMMITTED.", zh: "“@Transactional 让先读后写变安全。”——在 READ COMMITTED 下不会。" },
          { en: "\"The conditional UPDATE avoids locks.\" — It takes a row lock; it avoids *explicit* locking and retries.", zh: "“条件更新不加锁。”——它会加行锁；它避免的是*显式*加锁和重试。" },
        ],
      },
      glossary: ["g.m04-conditional-update", "g.m04-read-committed", "g.check-then-act"],
      playgrounds: ["a-db-concurrency"],
      experiments: ["S02"],
    },

    // ------------------------------------------------------------------ m04-locking-strategies
    {
      id: "m04-locking-strategies",
      moduleId: "m04",
      order: 40,
      title: { en: "Locking strategies: optimistic, pessimistic, and the atomic statement", zh: "锁策略：乐观锁、悲观锁与原子语句" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m04-read-then-update"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Not every concurrent change fits in one UPDATE. Cancelling a registration must flip the registration row to CANCELLED **and** give the seat back, and with the domain outbox enabled it must also record the id of the exact row it cancelled. Twenty concurrent cancel clicks from one user must release **exactly one** seat. Which locking strategy fits which problem?",
        zh: "不是所有并发修改都能塞进一条 UPDATE。取消报名必须把报名行改为 CANCELLED **并且**归还座位；启用领域 outbox 时，还必须记录被取消那一行的确切 id。同一用户 20 次并发点击取消，必须**恰好**只释放一个座位。哪种锁策略适合哪种问题？",
      },
      prerequisiteKnowledge: {
        en: "Row locks taken by UPDATE, READ COMMITTED re-check, and the conditional UPDATE from the previous lesson.",
        zh: "UPDATE 加的行锁、READ COMMITTED 的重新检查，以及上一课的条件更新。",
      },
      naive: {
        explanation: {
          en: "A naive cancel reads the registration, checks `status == CONFIRMED` in Java, sets CANCELLED and decrements the seat. Twenty concurrent calls can all read CONFIRMED before any of them writes, and all decrement.",
          zh: "朴素的取消逻辑：读报名，在 Java 中检查 `status == CONFIRMED`，改成 CANCELLED 并减座位。20 个并发调用可能在任何一个写入之前都读到 CONFIRMED，于是全部减座位。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "UNSAFE cancel (not project code)", zh: "不安全的取消（非项目代码）" },
          code: `@Transactional
public boolean cancel(UUID eventId, String subject) {
    EventRegistration r = repo.findActive(eventId, subject).orElse(null); // 20 threads: all CONFIRMED
    if (r == null || r.getStatus() != CONFIRMED) return false;
    r.setStatus(CANCELLED);
    events.decrementSeats(eventId);                                         // 20 decrements
    return true;
}`,
        },
      },
      failure: {
        explanation: {
          en: "Every thread passes the Java check on its own snapshot. The registration ends CANCELLED (the last writer wins, harmless), but `seats_taken` is decremented up to twenty times — releasing seats that belong to other people. With a guard like `seats_taken > 0` you avoid negatives but still steal other people's seats.",
          zh: "每个线程都在自己的快照上通过了 Java 检查。报名最终是 CANCELLED（最后写者胜出，无害），但 `seats_taken` 最多被减了 20 次——释放了属于别人的座位。即使有 `seats_taken > 0` 这样的保护避免了负数，仍然在偷别人的座位。",
        },
        playgroundId: "a-db-concurrency",
      },
      solution: {
        en: "Three families of strategies, and where the project uses each:\n\n**1. Atomic conditional statement (the default choice).** Express the state transition as `UPDATE ... WHERE <expected current state>` and read the row count. `tryCancelRegistration` does `SET status = 'CANCELLED' WHERE event_id = ? AND participant_subject = ? AND status = 'CONFIRMED'`. Of twenty concurrent cancels, the first updates 1 row; the others wait for its row lock, re-check `status = 'CONFIRMED'` on the committed version, and update 0 rows. Only the transaction that got `1` calls `tryReleaseSeat` — so exactly one seat comes back. The two statements run in **one transaction** (`TransactionTemplate` in `EventRegistrationService#cancel`), and if the release returns anything but 1 the code throws and the cancellation rolls back too.\n\n**2. Pessimistic lock (`SELECT ... FOR UPDATE`).** Lock first, think, then write. The project uses it in exactly one place: `lockConfirmedRegistrationId` reads the id of the CONFIRMED row `FOR UPDATE` so the domain event names *the row that the following UPDATE cancels* (only when the domain outbox is enabled). It also appears as `FOR UPDATE SKIP LOCKED` in `DomainOutboxMaintenance`'s cleanup query (Module 13).\n\n**3. Optimistic lock (`@Version`).** Read without locking, write `WHERE version = :seen`, retry on conflict. **The project does not use `@Version` anywhere** (verified by search). For a flash-sale hot row it would make most writers fail and retry; it fits low-contention edits such as a profile form.\n\nAbove all three sits a fourth option the project chose for the burst itself: **don't contend in PostgreSQL at all** — the Redis Lua admission (Module 05) filters the crowd so only admitted users ever reach the hot row.",
        zh: "三类策略，以及项目在哪里使用它们：\n\n**1. 原子条件语句（默认选择）。** 把状态转换写成 `UPDATE ... WHERE <期望的当前状态>` 并读取行数。`tryCancelRegistration` 执行 `SET status = 'CANCELLED' WHERE event_id = ? AND participant_subject = ? AND status = 'CONFIRMED'`。20 个并发取消中，第一个更新 1 行；其他的等待它的行锁，在已提交版本上重新检查 `status = 'CONFIRMED'`，更新 0 行。只有拿到 `1` 的事务才调用 `tryReleaseSeat`——所以恰好归还一个座位。两条语句在**同一个事务**中运行（`EventRegistrationService#cancel` 里的 `TransactionTemplate`），如果释放返回的不是 1，代码会抛异常，取消也随之回滚。\n\n**2. 悲观锁（`SELECT ... FOR UPDATE`）。** 先加锁，再思考，再写。项目只在一处使用：`lockConfirmedRegistrationId` 以 `FOR UPDATE` 读取 CONFIRMED 行的 id，确保领域事件命名的正是接下来 UPDATE 取消的那一行（仅在启用领域 outbox 时）。另外在 `DomainOutboxMaintenance` 的清理查询中以 `FOR UPDATE SKIP LOCKED` 出现（模块 13）。\n\n**3. 乐观锁（`@Version`）。** 读时不加锁，写时 `WHERE version = :seen`，冲突就重试。**项目里没有任何地方使用 `@Version`**（已搜索确认）。对抢票热点行，它会让大多数写者失败重试；它适合低争用的编辑，例如个人资料表单。\n\n在这三者之上，项目为突发流量本身选择了第四种：**根本不在 PostgreSQL 里争抢**——Redis Lua 准入（模块 05）先过滤人群，只有被准入的用户才会碰到热点行。",
      },
      solutionMermaid: `flowchart TD
  Q{Can the whole transition be one UPDATE with the expected state in WHERE?}
  Q -->|yes| A[Atomic conditional UPDATE - tryReserveSeat, tryCancelRegistration, tryCancelEvent]
  Q -->|no, need to read then decide| C{Contention high?}
  C -->|high / must not fail| P[Pessimistic SELECT ... FOR UPDATE - lockConfirmedRegistrationId]
  C -->|low, retries acceptable| O[Optimistic @Version - not used in this project]
  A --> H{Burst on one hot row?}
  H -->|yes| R[Filter first: Redis Lua admission]`,
      sourceRefs: [
        {
          ref: "m04.reg-repo-cancel",
          note: {
            en: "The expected current state (`status = 'CONFIRMED'`) is part of the WHERE. That single condition makes concurrent cancels mutually exclusive.",
            zh: "期望的当前状态（`status = 'CONFIRMED'`）是 WHERE 的一部分。这一个条件就让并发取消互斥。",
          },
        },
        {
          ref: "m04.reg-cancel",
          note: {
            en: "One transaction, two conditional statements. `cancelled == 0` → nothing to do (returns false, no Redis release). If the seat release does not return exactly 1, `IllegalStateException` rolls back the cancellation as well — the two rows never disagree. The Redis release happens **after** the commit (`releaseRedisSeat`, Module 07).",
            zh: "一个事务，两条条件语句。`cancelled == 0` → 无事可做（返回 false，不释放 Redis）。如果座位释放返回的不是恰好 1，`IllegalStateException` 会把取消也一起回滚——两行数据永远不会不一致。Redis 释放在提交**之后**进行（`releaseRedisSeat`，模块 07）。",
          },
          io: {
            transaction: { en: "TransactionTemplate (REQUIRED); repository methods join it.", zh: "TransactionTemplate（REQUIRED）；仓库方法加入该事务。" },
            failure: { en: "A RuntimeException inside the callback rolls back both UPDATEs and is rethrown.", zh: "回调中的 RuntimeException 会回滚两个 UPDATE 并重新抛出。" },
          },
        },
        {
          ref: "m04.reg-repo-lock",
          note: {
            en: "The only explicit pessimistic lock on the registration path. Its Javadoc says why: the id read here must be the row cancelled in the same transaction, so the outbox event names the right aggregate. It must run inside a transaction — `FOR UPDATE` outside one would release the lock immediately.",
            zh: "报名路径上唯一的显式悲观锁。它的 Javadoc 说明了原因：这里读到的 id 必须就是同一事务中被取消的那一行，这样 outbox 事件才能命名正确的聚合。它必须在事务内运行——在事务外 `FOR UPDATE` 会立刻释放锁。",
          },
        },
        {
          ref: "m04.repo-try-cancel-event",
          note: {
            en: "Admin cancel uses the same pattern: `WHERE status = 'OPEN'`. A second admin cancel updates 0 rows and is treated as idempotent success.",
            zh: "管理员取消活动用的是同一模式：`WHERE status = 'OPEN'`。第二次取消更新 0 行，被当作幂等成功。",
          },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "For comparison only: optimistic locking with JPA (NOT used in this project)", zh: "仅供对比：JPA 乐观锁（本项目未使用）" },
          code: `@Entity
class Profile {
    @Id UUID id;
    @Version long version;          // Hibernate adds: WHERE id = ? AND version = ?
    String displayName;
}

// On a concurrent change Hibernate throws ObjectOptimisticLockingFailureException;
// the caller reloads and retries (or reports a conflict to the user).
for (int attempt = 1; ; attempt++) {
    try { service.rename(id, name); break; }
    catch (ObjectOptimisticLockingFailureException e) { if (attempt == 3) throw e; }
}`,
        },
      ],
      testWalkthroughIds: ["wt.m04.concurrent-cancels", "EventRegistrationServiceTests#cancellingTwiceDoesNotReleaseTwoSeats", "GroupEventAdminServiceTests#anAlreadyCancelledEventIsASuccessAndRepairsTheMeta"],
      tradeoffs: [
        {
          option: { en: "Atomic conditional UPDATE", zh: "原子条件 UPDATE" },
          pros: { en: "Shortest lock time (one statement), no retry code, no deadlock-prone lock ordering.", zh: "锁时间最短（一条语句）、无重试代码、不易产生因加锁顺序导致的死锁。" },
          cons: { en: "Only works when the decision can be written as SQL conditions.", zh: "只适用于决策能写成 SQL 条件的场景。" },
        },
        {
          option: { en: "Pessimistic FOR UPDATE", zh: "悲观锁 FOR UPDATE" },
          pros: { en: "Arbitrary Java logic on locked data; never fails due to a conflict.", zh: "可以在已锁数据上执行任意 Java 逻辑；不会因冲突失败。" },
          cons: { en: "Holds the lock across round trips; risk of deadlocks when locking several rows in different orders; blocks other writers.", zh: "跨多次往返持锁；以不同顺序锁多行时有死锁风险；阻塞其他写者。" },
        },
        {
          option: { en: "Optimistic @Version", zh: "乐观锁 @Version" },
          pros: { en: "No locks while the user thinks; great for long edit sessions with rare conflicts.", zh: "用户思考时不持锁；适合冲突罕见的长编辑会话。" },
          cons: { en: "Retry storms on hot rows; every caller needs conflict handling.", zh: "热点行上会出现重试风暴；每个调用方都要处理冲突。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Seat release returns 0 after the registration was cancelled", zh: "报名已取消，但座位释放返回 0" }, whatHappens: { en: "Data drift (seats_taken already 0). `cancel` throws IllegalStateException; the transaction rolls back, the registration stays CONFIRMED.", zh: "数据漂移（seats_taken 已为 0）。`cancel` 抛出 IllegalStateException；事务回滚，报名保持 CONFIRMED。" }, recovery: { en: "Proved by `EventRegistrationServiceTests#failingToReleaseSeatRollsBackCancellation`; an operator must investigate the drift.", zh: "由 `EventRegistrationServiceTests#failingToReleaseSeatRollsBackCancellation` 证明；需运维人员排查漂移。" } },
        { stage: { en: "Deadlock between two transactions locking rows in opposite order (generic)", zh: "两个事务以相反顺序锁行导致死锁（通用场景）" }, whatHappens: { en: "PostgreSQL detects it and aborts one transaction with a deadlock error.", zh: "PostgreSQL 检测到后中止其中一个事务并报死锁错误。" }, recovery: { en: "Lock in a consistent order, or prefer single-statement transitions. The project's cancel touches event_registrations then group_events in a fixed order.", zh: "以一致顺序加锁，或优先使用单语句转换。项目的取消总是先 event_registrations 后 group_events，顺序固定。" } },
      ],
      recall: [
        { prompt: { en: "How do twenty concurrent cancels release exactly one seat?", zh: "20 个并发取消如何恰好只释放一个座位？" }, answer: { en: "`tryCancelRegistration` has `status = 'CONFIRMED'` in its WHERE; only one transaction updates 1 row, the rest re-check after the lock and get 0. Only the one that got 1 calls `tryReleaseSeat`, in the same transaction.", zh: "`tryCancelRegistration` 的 WHERE 含 `status = 'CONFIRMED'`；只有一个事务更新到 1 行，其余等锁后重新检查得到 0。只有拿到 1 的那个在同一事务中调用 `tryReleaseSeat`。" } },
        { prompt: { en: "Where does the project use SELECT ... FOR UPDATE, and why there?", zh: "项目在哪里使用了 SELECT ... FOR UPDATE？为什么在那里？" }, answer: { en: "`lockConfirmedRegistrationId`, during cancel when the domain outbox is enabled, so the event's aggregate id is exactly the row being cancelled. (Also `FOR UPDATE SKIP LOCKED` in outbox cleanup.)", zh: "`lockConfirmedRegistrationId`，在启用领域 outbox 的取消流程中，确保事件的聚合 id 正是被取消的那一行。（另外 outbox 清理中有 `FOR UPDATE SKIP LOCKED`。）" } },
        { prompt: { en: "Why is optimistic locking a poor fit for the seat counter?", zh: "为什么乐观锁不适合座位计数器？" }, answer: { en: "Under a burst almost every writer sees a changed version and must retry, multiplying load exactly when the system is busiest.", zh: "突发时几乎每个写者都会遇到版本变化而必须重试，在系统最忙时成倍放大负载。" } },
      ],
      quizIds: ["q.m04.lock-decision", "q.m04.lock-hot-row", "q.m04.lock-cancel-race", "q.m04.lock-interview"],
      interviewIds: ["q.m04.lock-interview"],
      spoken: {
        s30: "We mostly avoid explicit locks by making each state transition a conditional UPDATE that includes the expected current state, like status equals CONFIRMED for a cancel. Postgres's row lock plus the re-check means only one concurrent caller wins. We use SELECT FOR UPDATE in one place, and no optimistic version columns, because the seat row is hot.",
        s60: "There are three options. Optimistic locking with a version column is great for low contention but causes retry storms on a hot row, so we don't use it. Pessimistic SELECT FOR UPDATE holds a lock while you run Java logic — we use it once, to read the exact registration id we're about to cancel so the outbox event names the right row. Our default is an atomic conditional UPDATE: cancel sets CANCELLED where status is CONFIRMED, and only the transaction that gets one row back releases the seat, in the same transaction. Twenty concurrent cancels release exactly one seat — there's a test for that. And for the burst itself we don't contend in Postgres at all; Redis admits first.",
        s120: "I think about locking as a decision tree. First: can the whole transition be one UPDATE with the expected current state in the WHERE? If yes, that's the best option — the lock lasts one statement, there's no retry code and no lock ordering to get wrong. In our project, reserving a seat, cancelling a registration and cancelling an event are all written that way. For cancel, the first transaction flips CONFIRMED to CANCELLED and gets one row; nineteen concurrent ones wait for the row lock, re-check the WHERE and get zero, so only one calls tryReleaseSeat, and if that release doesn't return exactly one we throw and roll back both changes. If you need to read and decide in code, use SELECT FOR UPDATE when contention is high — we do that to lock the confirmed registration id for the domain outbox event. Optimistic version columns are for low contention, like editing a profile; on a flash-sale row nearly everyone would retry. The last layer is architectural: under a burst, the cheapest lock is the one you never take, so Redis admission filters the crowd and only admitted users reach Postgres.",
      },
      summary: {
        keyPoints: [
          { en: "Default: one conditional UPDATE with the expected state in the WHERE; read the row count.", zh: "默认方案：一条在 WHERE 中包含期望状态的条件 UPDATE；读取行数。" },
          { en: "Pessimistic FOR UPDATE when you must read, decide in code and write the same rows.", zh: "必须读取、在代码中决策、再写同一行时，使用悲观锁 FOR UPDATE。" },
          { en: "Optimistic @Version only for low contention; the project does not use it.", zh: "乐观锁 @Version 只适合低争用；本项目未使用。" },
          { en: "Under a burst, avoid contending in the database at all.", zh: "突发流量下，干脆避免在数据库中争抢。" },
        ],
        misconceptions: [
          { en: "\"No explicit lock means no locking.\" — Every UPDATE takes a row lock.", zh: "“没有显式锁就是没有锁。”——每个 UPDATE 都会加行锁。" },
          { en: "\"FOR UPDATE works anywhere.\" — Outside a transaction the lock ends immediately.", zh: "“FOR UPDATE 在哪都有效。”——在事务外锁会立即结束。" },
        ],
      },
      glossary: ["g.m04-conditional-update", "g.m04-read-committed"],
      playgrounds: ["a-db-concurrency"],
      experiments: ["S08"],
    },

    // ------------------------------------------------------------------ m04-transactions-in-spring
    {
      id: "m04-transactions-in-spring",
      moduleId: "m04",
      order: 50,
      title: { en: "Transactions in Spring: TransactionTemplate, propagation, rollback and flush", zh: "Spring 中的事务：TransactionTemplate、传播、回滚与 flush" },
      depth: "core",
      estMinutes: 65,
      prereqs: ["m04-read-then-update", "m03-ioc-beans"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Fulfilling one admission must do three things **atomically**: insert a registration, reserve a seat, and confirm the registration (plus, optionally, an outbox row). If the seat cannot be reserved, *nothing* may remain — no orphan PENDING row. If a concurrent fulfillment of the same person wins the unique index, the code must recognise that and answer \"already active\" instead of crashing. Where exactly does the transaction start and end, and what happens to it after an error?",
        zh: "履约一次准入必须**原子地**完成三件事：插入报名、预留座位、确认报名（可选再加一条 outbox 记录）。如果座位预留失败，*什么都*不能留下——不能有孤儿 PENDING 行。如果同一人的并发履约抢先占了唯一索引，代码必须识别出来并回答“已活跃”，而不是崩溃。事务到底从哪里开始、在哪里结束？出错后事务会怎样？",
      },
      prerequisiteKnowledge: {
        en: "Spring beans and proxies (`m03-ioc-beans`), ACID, and the conditional UPDATE. Know that JPA keeps loaded/saved entities in a **persistence context** (first-level cache) and writes changes at **flush** time.",
        zh: "Spring Bean 与代理（`m03-ioc-beans`）、ACID、条件更新。需要知道 JPA 会把加载/保存的实体放在**持久化上下文（persistence context，一级缓存）**中，并在 **flush** 时写出修改。",
      },
      naive: {
        explanation: {
          en: "The naive version annotates the whole service method with `@Transactional`, calls `save` (not `saveAndFlush`), and catches the unique violation in the same method.",
          zh: "朴素版本给整个服务方法加 `@Transactional`，调用 `save`（而不是 `saveAndFlush`），并在同一方法里捕获唯一约束冲突。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Looks fine, fails in three ways (not project code)", zh: "看似没问题，却有三处失败（非项目代码）" },
          code: `@Transactional
public Fulfillment fulfill(UUID eventId, String subject) {
    try {
        EventRegistration r = repo.save(new EventRegistration(subject, eventId, now)); // INSERT deferred!
        if (events.tryReserveSeat(eventId, now) == 0) {
            throw new FullException();          // rollback by exception: fine
        }
        r.confirm(now);
        return CONFIRMED;
    } catch (DataIntegrityViolationException e) {
        // still INSIDE the same, now broken, transaction
        return repo.findActive(eventId, subject).isPresent() ? ALREADY_ACTIVE : FAILED;
    }
}`,
        },
      },
      failure: {
        explanation: {
          en: "(1) With `save`, Hibernate may defer the INSERT until flush/commit, so the unique violation surfaces **after** the method returned — outside the `try`, as a commit failure. (2) Even when it is caught inside, PostgreSQL has marked the transaction as failed (*current transaction is aborted, commands ignored until end of transaction block*), so the follow-up `findActive` cannot run in it, and Spring marks the transaction rollback-only — the method can end in `UnexpectedRollbackException`. (3) The Redis `isAdmitted` check (if placed inside) would hold a database connection while talking to Redis.",
          zh: "(1) 用 `save` 时，Hibernate 可能把 INSERT 推迟到 flush/提交，唯一约束冲突会在方法返回**之后**才出现——在 `try` 之外，表现为提交失败。(2) 即使在内部捕获到，PostgreSQL 也已把事务标记为失败（*current transaction is aborted, commands ignored until end of transaction block*），后续 `findActive` 无法在其中运行；Spring 也会把事务标记为只能回滚——方法可能以 `UnexpectedRollbackException` 结束。(3) 如果把 Redis 的 `isAdmitted` 检查放在里面，会在与 Redis 通信时占用数据库连接。",
        },
      },
      solution: {
        en: "`RegistrationFulfillmentService` builds a **`TransactionTemplate`** in its constructor and draws the boundary in code (the repository does not record why this style was chosen; these are its effects):\n\n1. **Outside any transaction:** the active-registration check and the Redis `isAdmitted` guard. No connection is held during the Redis call.\n2. **`transactionTemplate.execute(status -> { ... })`** — one transaction (defaults: propagation REQUIRED, the database's default isolation, READ COMMITTED here):\n   - `saveAndFlush(registration)` sends the `INSERT` (status PENDING) **now**, so a unique-index or foreign-key violation is thrown inside the `try`, before any seat is touched.\n   - `tryReserveSeat` carries its own `@Transactional`; with propagation **REQUIRED** it **joins** the template's transaction instead of starting a new one. (When a test calls it directly, it starts and commits its own.)\n   - `registration.confirm(now)` only changes a **managed** entity in the persistence context. No `save` is needed: Hibernate's dirty checking issues the `UPDATE ... SET status = 'CONFIRMED'` at flush, just before commit.\n   - On `0` rows: `status.setRollbackOnly()` and return `false`. The template **rolls back instead of committing** — the PENDING insert vanishes — and no exception is thrown.\n3. **`catch (DataIntegrityViolationException e)`** runs **after** the template has already rolled back. A **new** `transactionTemplate.execute` reads whether an active registration exists (the concurrent winner has committed) → `ALREADY_ACTIVE`; otherwise `findById` turns a foreign-key failure into `EventNotFoundException`; anything else is rethrown as infrastructure.\n4. **After the transaction:** the diagnosis read and the business exception.\n\nFlush vs commit: **flush** sends pending SQL to the database inside the transaction (other transactions still cannot see it); **commit** makes it durable and visible. `saveAndFlush` is a flush, not a commit.\n\nThe same pattern appears in `EventRegistrationService#cancel` (rollback by throwing) and `GroupEventAdminService#cancel`, where Redis is touched only **after** the commit.",
        zh: "`RegistrationFulfillmentService` 在构造函数中创建 **`TransactionTemplate`**，在代码里画出事务边界（仓库没有记录选择这种写法的原因；以下是它带来的效果）：\n\n1. **在任何事务之外**：活跃报名检查和 Redis `isAdmitted` 守卫。调用 Redis 期间不占用数据库连接。\n2. **`transactionTemplate.execute(status -> { ... })`**——一个事务（默认值：传播行为 REQUIRED、数据库默认隔离级别，这里是 READ COMMITTED）：\n   - `saveAndFlush(registration)` **立即**发送 `INSERT`（状态 PENDING），所以唯一索引或外键冲突会在 `try` 内、在碰座位之前抛出。\n   - `tryReserveSeat` 自带 `@Transactional`；传播行为为 **REQUIRED** 时，它**加入**模板的事务，而不是新开一个。（测试中直接调用时，它会自己开启并提交事务。）\n   - `registration.confirm(now)` 只修改持久化上下文中的**托管（managed）**实体，无需 `save`：Hibernate 的脏检查（dirty checking）会在提交前 flush 时发出 `UPDATE ... SET status = 'CONFIRMED'`。\n   - 返回 `0` 行时：`status.setRollbackOnly()` 并返回 `false`。模板**回滚而不是提交**——PENDING 插入消失——并且不抛异常。\n3. **`catch (DataIntegrityViolationException e)`** 在模板**已经回滚之后**运行。用一个**新的** `transactionTemplate.execute` 读取是否存在活跃报名（并发胜者已提交）→ `ALREADY_ACTIVE`；否则 `findById` 把外键失败转换为 `EventNotFoundException`；其他情况作为基础设施错误重新抛出。\n4. **事务之后**：诊断读取并抛出业务异常。\n\nflush 与 commit：**flush** 在事务内把待执行的 SQL 发给数据库（其他事务仍看不到）；**commit** 让它持久并可见。`saveAndFlush` 是 flush，不是 commit。\n\n同样的模式出现在 `EventRegistrationService#cancel`（通过抛异常回滚）和 `GroupEventAdminService#cancel` 中，Redis 只在提交**之后**才被访问。",
      },
      solutionMermaid: `flowchart TD
  A[fulfill] --> B{active registration?}
  B -->|yes| AA[ALREADY_ACTIVE]
  B -->|no| C{Redis isAdmitted?}
  C -->|no| NA[NOT_ADMITTED]
  C -->|yes| T[TransactionTemplate.execute]
  subgraph TX [one PostgreSQL transaction]
    T --> I[saveAndFlush: INSERT PENDING]
    I --> U{tryReserveSeat == 1? joins tx}
    U -->|yes| K[confirm: dirty check UPDATE + outbox row] --> CM[COMMIT]
    U -->|no| RB[setRollbackOnly -> ROLLBACK]
  end
  I -.->|unique / FK violation| X[catch DataIntegrityViolationException after rollback]
  X --> N[NEW transaction: active row?]
  CM --> CF[CONFIRMED]
  RB --> D[diagnosis read -> EventRegistrationException]`,
      sourceRefs: [
        {
          ref: "core.fulfill",
          note: {
            en: "Follow the boundaries: lines 81–93 run outside a transaction; lines 98–111 are the transaction; line 100 forces the INSERT; line 102 joins the transaction; line 103 relies on dirty checking; line 109 rolls back without an exception; lines 112–123 handle the violation **after** rollback and open a fresh transaction on line 115.",
            zh: "沿着边界读：第 81–93 行在事务外；第 98–111 行是事务；第 100 行强制 INSERT；第 102 行加入事务；第 103 行依赖脏检查；第 109 行不抛异常地回滚；第 112–123 行在回滚**之后**处理冲突，并在第 115 行开启新事务。",
          },
          highlight: [91, 98, 100, 102, 103, 109, 112, 115, 121, 122],
          io: {
            input: { en: "eventId and participantSubject from one stream entry.", zh: "来自一条 Stream 消息的 eventId 和 participantSubject。" },
            output: { en: "Fulfillment.CONFIRMED / ALREADY_ACTIVE / NOT_ADMITTED, or an exception.", zh: "Fulfillment.CONFIRMED / ALREADY_ACTIVE / NOT_ADMITTED，或抛出异常。" },
            sideEffects: { en: "On CONFIRMED: one registration row, seats_taken + 1, optionally one outbox row — all committed together.", zh: "CONFIRMED 时：一条报名、seats_taken + 1、可选一条 outbox 记录——一起提交。" },
            transaction: { en: "Exactly one write transaction; a second read-only-in-practice transaction only after a constraint violation.", zh: "恰好一个写事务；仅在约束冲突后再开一个实际只读的事务。" },
            failure: { en: "EventRegistrationException (permanent business), EventNotFoundException, or any other RuntimeException (infrastructure, retried by the consumer).", zh: "EventRegistrationException（永久业务拒绝）、EventNotFoundException，或其他 RuntimeException（基础设施错误，由消费者重试）。" },
          },
        },
        {
          ref: "m04.fulfill-ctor",
          note: {
            en: "`new TransactionTemplate(transactionManager)` with default settings: PROPAGATION_REQUIRED, ISOLATION_DEFAULT, not read-only, no timeout.",
            zh: "`new TransactionTemplate(transactionManager)`，使用默认设置：PROPAGATION_REQUIRED、ISOLATION_DEFAULT、非只读、无超时。",
          },
        },
        {
          ref: "core.repo-try-reserve",
          note: {
            en: "`@Transactional` on a repository method: default propagation REQUIRED. Inside the template it joins; alone it opens and commits its own transaction. A `@Modifying` query must run in a transaction, which is why the annotation is there.",
            zh: "仓库方法上的 `@Transactional`：默认传播 REQUIRED。在模板中它加入；单独调用时自己开启并提交事务。`@Modifying` 查询必须在事务中运行，所以这里加了注解。",
          },
        },
        {
          ref: "m04.registration-entity",
          note: {
            en: "`confirm` is a plain state change with a guard (`PENDING` only). Persisting it is Hibernate's job at flush. `failed(...)` and `failAgain(...)` serve `recordFailure`.",
            zh: "`confirm` 只是一次带守卫（仅 `PENDING`）的状态修改，持久化由 Hibernate 在 flush 时完成。`failed(...)` 和 `failAgain(...)` 供 `recordFailure` 使用。",
          },
        },
        {
          ref: "m04.record-failure",
          note: {
            en: "Another TransactionTemplate: check active → refresh the latest FAILED row in place (dirty checking again, `failAgain`) or insert a new FAILED row with `saveAndFlush`. A foreign-key violation (event vanished) is caught after rollback and mapped to `NOT_APPLICABLE`.",
            zh: "又一个 TransactionTemplate：检查活跃 → 原地刷新最新的 FAILED 行（同样靠脏检查，`failAgain`），或用 `saveAndFlush` 插入新的 FAILED 行。外键冲突（活动消失）在回滚后被捕获并映射为 `NOT_APPLICABLE`。",
          },
        },
        {
          ref: "m04.admin-cancel",
          note: {
            en: "The rule \"external side effects after commit\": the Postgres cancel runs in a TransactionTemplate; only afterwards is the Redis meta synchronised, and a Redis failure there is logged and counted, never allowed to hide the committed cancel.",
            zh: "“外部副作用在提交之后”的规则：Postgres 取消在 TransactionTemplate 中运行；之后才同步 Redis 元数据，那里的 Redis 失败只记录日志和计数，绝不掩盖已提交的取消。",
          },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Hypothetical: what REQUIRES_NEW on tryReserveSeat would break", zh: "假设：如果 tryReserveSeat 用 REQUIRES_NEW 会出什么问题" },
          code: `// HYPOTHETICAL — not project code
@Modifying
@Transactional(propagation = Propagation.REQUIRES_NEW)   // suspends the outer tx, commits on its own
int tryReserveSeat(UUID eventId, Instant now);

// fulfill(): INSERT PENDING (outer tx) -> tryReserveSeat COMMITS seats_taken+1 (inner tx)
// -> confirm() -> outer tx fails at commit (e.g. outbox constraint) -> outer ROLLBACK
// Result: seats_taken was incremented and stays incremented, but no registration exists. A leaked seat.`,
        },
        {
          lang: "java",
          generic: true,
          caption: { en: "Generic pitfall: self-invocation bypasses @Transactional", zh: "通用陷阱：自调用会绕过 @Transactional" },
          code: `@Service
class Example {
    public void outer() { inner(); }            // plain Java call on 'this': no proxy, no transaction
    @Transactional public void inner() { ... }
}
// TransactionTemplate has no such trap: the boundary is the execute(...) call itself.`,
        },
      ],
      testWalkthroughIds: ["wt.m04.cancel-rollback", "EventRegistrationGateTests#cancellationReleasesRedisOnlyAfterPostgresCommit", "GroupEventAdminServiceTests#theMetaIsSynchronisedOnlyAfterTheCommit", "GroupEventRegistrationRecoveryTests#repeatedFailureRefreshesTheFailedRecordInsteadOfDuplicatingIt"],
      tradeoffs: [
        {
          option: { en: "TransactionTemplate (programmatic, project)", zh: "TransactionTemplate（编程式，本项目）" },
          pros: { en: "Boundary visible in code; pre-checks and post-rollback handling live outside the transaction; no proxy/self-invocation traps; easy to open a fresh transaction after a failure.", zh: "边界在代码中可见；预检查与回滚后的处理都在事务外；没有代理/自调用陷阱；失败后容易新开事务。" },
          cons: { en: "More verbose; boundaries must be maintained by hand.", zh: "更啰嗦；边界需要手工维护。" },
        },
        {
          option: { en: "@Transactional on the service method (declarative)", zh: "服务方法上的 @Transactional（声明式）" },
          pros: { en: "Concise, standard, easy to read for simple CRUD.", zh: "简洁、标准，简单 CRUD 易读。" },
          cons: { en: "Whole method is one transaction (including Redis calls); catching a constraint violation inside leaves an aborted transaction; self-invocation silently disables it.", zh: "整个方法就是一个事务（包括 Redis 调用）；在内部捕获约束冲突会留下已中止的事务；自调用会悄悄让它失效。" },
        },
        {
          option: { en: "save vs saveAndFlush", zh: "save 与 saveAndFlush" },
          pros: { en: "`save` lets Hibernate batch statements.", zh: "`save` 允许 Hibernate 批量执行语句。" },
          cons: { en: "Constraint errors appear at commit, far from the code that caused them; `saveAndFlush` surfaces them at the call site, which `fulfill` depends on.", zh: "约束错误在提交时才出现，远离引发它的代码；`saveAndFlush` 让它们在调用点暴露，`fulfill` 正依赖这一点。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Unique violation during saveAndFlush", zh: "saveAndFlush 时唯一约束冲突" }, whatHappens: { en: "The template rolls back and rethrows `DataIntegrityViolationException`; the catch opens a new transaction and finds the winner's row.", zh: "模板回滚并重新抛出 `DataIntegrityViolationException`；catch 中新开事务，找到胜者的行。" }, recovery: { en: "`ALREADY_ACTIVE`; the consumer acknowledges the entry without releasing anything.", zh: "`ALREADY_ACTIVE`；消费者确认消息，不释放任何东西。" } },
        { stage: { en: "Database connection lost mid-transaction", zh: "事务中途数据库连接断开" }, whatHappens: { en: "A `DataAccessException` (e.g. `DataAccessResourceFailureException`) propagates; nothing committed.", zh: "抛出 `DataAccessException`（例如 `DataAccessResourceFailureException`）；没有任何提交。" }, recovery: { en: "The consumer leaves the entry pending and retries it later (Module 06).", zh: "消费者让消息保持 pending，稍后重试（模块 06）。" } },
        { stage: { en: "Crash after COMMIT, before the caller sees the result", zh: "COMMIT 之后、调用方看到结果之前崩溃" }, whatHappens: { en: "The registration is durable but the stream entry was not acknowledged.", zh: "报名已持久化，但 Stream 消息未被确认。" }, recovery: { en: "Redelivery hits the first check (`ALREADY_ACTIVE`) and acknowledges — `commitBeforeAcknowledgeIsHarmlessOnRedelivery`.", zh: "重新投递时命中第一个检查（`ALREADY_ACTIVE`）并确认——`commitBeforeAcknowledgeIsHarmlessOnRedelivery`。" } },
      ],
      recall: [
        { prompt: { en: "Why does fulfill call saveAndFlush instead of save?", zh: "为什么 fulfill 调用 saveAndFlush 而不是 save？" }, answer: { en: "To execute the INSERT immediately, so a unique-index or foreign-key violation is thrown inside the try block, before the seat UPDATE, instead of at commit.", zh: "为了立即执行 INSERT，让唯一索引或外键冲突在 try 块内、座位 UPDATE 之前抛出，而不是在提交时。" } },
        { prompt: { en: "What does status.setRollbackOnly() do, and why not throw an exception?", zh: "status.setRollbackOnly() 做了什么？为什么不抛异常？" }, answer: { en: "It tells the template to roll back instead of commit when the callback returns. Returning false lets fulfill continue normally to the diagnosis step without using exceptions for control flow inside the transaction.", zh: "它告诉模板在回调返回时回滚而不是提交。返回 false 让 fulfill 正常进入诊断步骤，而不在事务内用异常做流程控制。" } },
        { prompt: { en: "Why must the follow-up read after a DataIntegrityViolationException run in a new transaction?", zh: "为什么 DataIntegrityViolationException 之后的读取必须在新事务中进行？" }, answer: { en: "The failed transaction is aborted in PostgreSQL and already rolled back by the template; a new transaction gets a fresh snapshot that includes the concurrent winner's committed row.", zh: "失败的事务在 PostgreSQL 中已中止，并已被模板回滚；新事务拿到新快照，其中包含并发胜者已提交的行。" } },
        { prompt: { en: "How is confirm(now) persisted without a save call?", zh: "confirm(now) 没有调用 save，如何被持久化？" }, answer: { en: "The entity is managed in the persistence context; Hibernate dirty-checks it at flush before commit and issues the UPDATE.", zh: "实体在持久化上下文中处于托管状态；Hibernate 在提交前 flush 时做脏检查并发出 UPDATE。" } },
      ],
      quizIds: ["q.m04.tx-boundary", "q.m04.tx-saveandflush", "q.m04.tx-requires-new", "q.m04.tx-complete", "q.m04.tx-interview"],
      interviewIds: ["q.m04.tx-interview"],
      spoken: {
        s30: "Fulfillment uses a TransactionTemplate: inside one transaction we insert a PENDING registration with saveAndFlush, run the conditional seat update, and confirm the entity. If the update returns zero we call setRollbackOnly so nothing remains. A unique violation is caught after the rollback and checked in a fresh transaction.",
        s60: "We draw transaction boundaries explicitly with TransactionTemplate. The Redis admission check runs outside the transaction so we don't hold a connection. Inside, saveAndFlush sends the INSERT immediately, so a unique-index or foreign-key violation surfaces right there. tryReserveSeat has its own @Transactional with REQUIRED propagation, so it joins our transaction. confirm just mutates a managed entity — dirty checking writes it at flush. If the seat update returns zero, setRollbackOnly rolls back the PENDING row without an exception. If we get a DataIntegrityViolationException, the transaction is already rolled back, so we open a new one to see whether a concurrent fulfillment won — that's ALREADY_ACTIVE.",
        s120: "There are four things I'd point out in that code. First, the boundary: the active-registration check and the Redis isAdmitted guard run outside any transaction, then one TransactionTemplate.execute contains insert, seat reservation and confirm. Second, saveAndFlush instead of save: flush sends the INSERT now, inside the transaction, so a unique-index violation — a duplicate fulfillment — is thrown inside our try before we touch the hot seat row, rather than at commit. Flush isn't commit; nobody else can see the row yet. Third, propagation: the repository's tryReserveSeat is @Transactional with the default REQUIRED, so it joins. If someone changed it to REQUIRES_NEW, the seat increment would commit independently and an outer rollback would leak a seat. Fourth, rollback: on zero rows we call setRollbackOnly and return false, so the PENDING row disappears. On a constraint violation, Postgres has aborted the transaction and the template has rolled it back, so the catch opens a brand-new transaction to read the winner's committed row and return ALREADY_ACTIVE, or maps a foreign-key failure to EventNotFound. The same rule shows up in cancel and admin cancel: Redis is touched only after the commit. The repo doesn't document why TransactionTemplate was chosen over @Transactional, but those are the concrete benefits.",
      },
      summary: {
        keyPoints: [
          { en: "TransactionTemplate makes the boundary explicit; keep remote calls (Redis) outside it.", zh: "TransactionTemplate 让边界显式化；把远程调用（Redis）放在边界外。" },
          { en: "REQUIRED joins; REQUIRES_NEW would commit independently and could leak seats.", zh: "REQUIRED 会加入；REQUIRES_NEW 会独立提交，可能泄漏座位。" },
          { en: "saveAndFlush surfaces constraint errors at the call site; flush ≠ commit.", zh: "saveAndFlush 让约束错误在调用点暴露；flush ≠ commit。" },
          { en: "setRollbackOnly rolls back without exceptions; a failed transaction is never reused.", zh: "setRollbackOnly 不抛异常地回滚；失败的事务绝不复用。" },
          { en: "External side effects (Redis) happen after the commit.", zh: "外部副作用（Redis）在提交之后发生。" },
        ],
        misconceptions: [
          { en: "\"saveAndFlush commits.\" — It only flushes inside the transaction.", zh: "“saveAndFlush 会提交。”——它只在事务内 flush。" },
          { en: "\"I can catch the constraint error and keep using the transaction.\" — PostgreSQL has aborted it.", zh: "“我可以捕获约束错误继续用这个事务。”——PostgreSQL 已经中止了它。" },
          { en: "\"@Transactional on a repository method always starts a new transaction.\" — REQUIRED joins an existing one.", zh: "“仓库方法上的 @Transactional 总是新开事务。”——REQUIRED 会加入已有事务。" },
        ],
      },
      glossary: ["g.m04-persistence-context", "g.m04-propagation"],
    },

    // ------------------------------------------------------------------ m04-flyway-migrations
    {
      id: "m04-flyway-migrations",
      moduleId: "m04",
      order: 60,
      title: { en: "Flyway migrations V1–V5 and database triggers", zh: "Flyway 迁移 V1–V5 与数据库触发器" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m04-modeling-constraints-indexes"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "The schema changed five times in a month: events, then registrations and seats, then failure reasons, then cache revisions, then a domain outbox. Every developer laptop, every test container and every deployment must end with exactly the same schema, in the same order, without anyone running SQL by hand.",
        zh: "表结构在一个月内改了五次：先是活动，然后是报名与座位、失败原因、缓存 revision、领域 outbox。每台开发机、每个测试容器、每次部署都必须得到完全相同、顺序一致的表结构，而且不需要任何人手工执行 SQL。",
      },
      naive: {
        explanation: {
          en: "Letting Hibernate generate the schema (`ddl-auto: update`) or editing an already-applied migration file. Hibernate cannot create partial indexes, CHECK constraints across columns or triggers reliably, and editing an applied file makes environments diverge silently.",
          zh: "让 Hibernate 生成表结构（`ddl-auto: update`），或修改已经执行过的迁移文件。Hibernate 无法可靠地创建部分索引、跨列 CHECK 约束或触发器；修改已执行的文件会让各环境悄悄分叉。",
        },
      },
      failure: {
        explanation: {
          en: "If someone edits V2 after it ran, Flyway's checksum for V2 no longer matches the `flyway_schema_history` table and startup fails with a validation error — or, worse, if validation is disabled, old databases keep the old V2 while new ones get the new V2.",
          zh: "如果有人在 V2 执行后修改它，V2 的校验和就与 `flyway_schema_history` 表不一致，启动时会校验失败——更糟的是，如果关掉了校验，旧数据库保留旧 V2，新数据库得到新 V2。",
        },
      },
      solution: {
        en: "Flyway runs `db/migration/V<n>__<name>.sql` files once each, in version order, and records them (with a checksum) in `flyway_schema_history`. activity-service sets `spring.flyway.enabled: true` and `spring.jpa.hibernate.ddl-auto: validate` — Hibernate only *checks* that entities match the schema; it never changes it.\n\nThe five migrations tell the story of the feature:\n- **V1** `group_events` with CHECKs and a partial index for open events.\n- **V2** registrations: adds `seats_taken` and the registration window to existing rows safely (add nullable → backfill with `UPDATE` → `SET NOT NULL` → add CHECKs), creates `event_registrations` with the FK and the partial unique index.\n- **V3** `failure_reason` with a cross-column CHECK and the latest-row index.\n- **V4** `revision` plus two **triggers**: a `BEFORE UPDATE` trigger that advances `revision` only when a cacheable metadata column changes (and overwrites any value a statement tries to set), and an `AFTER INSERT OR UPDATE` trigger that inserts a `cache_invalidation_outbox` row in the **same transaction**. The header explains why a trigger and not Java: every write path is covered — JPA, the native UPDATEs, seeds and manual SQL. `seats_taken` changes deliberately do not advance the revision.\n- **V5** `registration_domain_outbox` with a uniqueness rule per state transition, and `ALTER TABLE group_events REPLICA IDENTITY FULL` for change data capture (Module 12; the cost is measured in experiment E18).\n\nApplied migrations are immutable: a fix is always a new `V6__...` file.",
        zh: "Flyway 按版本顺序把每个 `db/migration/V<n>__<name>.sql` 文件执行一次，并把它们（连同校验和）记录在 `flyway_schema_history` 中。activity-service 设置了 `spring.flyway.enabled: true` 和 `spring.jpa.hibernate.ddl-auto: validate`——Hibernate 只*检查*实体与表结构是否一致，从不修改表结构。\n\n五个迁移讲述了这个功能的演进：\n- **V1** `group_events`，带 CHECK 约束和开放活动的部分索引。\n- **V2** 报名：安全地给已有行加上 `seats_taken` 和报名窗口（先加可空列 → 用 `UPDATE` 回填 → `SET NOT NULL` → 加 CHECK），创建带外键和部分唯一索引的 `event_registrations`。\n- **V3** 带跨列 CHECK 的 `failure_reason`，以及查最新一行的索引。\n- **V4** `revision` 加两个**触发器**：`BEFORE UPDATE` 触发器只在可缓存的元数据列变化时推进 `revision`（并覆盖语句试图写入的任何值）；`AFTER INSERT OR UPDATE` 触发器在**同一事务**中插入一条 `cache_invalidation_outbox` 记录。文件头解释了为什么用触发器而不是 Java：覆盖所有写路径——JPA、原生 UPDATE、种子数据和手工 SQL。`seats_taken` 的变化被刻意设计为不推进 revision。\n- **V5** `registration_domain_outbox`，每次状态转换一条的唯一性规则，以及为变更数据捕获（CDC，模块 12）执行的 `ALTER TABLE group_events REPLICA IDENTITY FULL`（代价在实验 E18 中测量）。\n\n已执行的迁移不可修改：修复永远是新增一个 `V6__...` 文件。",
      },
      sourceRefs: [
        { ref: "m04.yaml-jpa-flyway", note: { en: "`ddl-auto: validate` + Flyway enabled: the schema is owned by migrations, Hibernate only validates.", zh: "`ddl-auto: validate` + 启用 Flyway：表结构归迁移管理，Hibernate 只做校验。" } },
        { ref: "m04.v4-header", note: { en: "Read the comment block: it states the trigger's contract (what advances the revision, what does not, and that a statement cannot set it) and why the outbox row is written in the same transaction.", zh: "读注释块：它写明了触发器的契约（什么会推进 revision、什么不会、语句无法直接设置它），以及为什么 outbox 行在同一事务中写入。" } },
        { ref: "m04.v4-revision-trigger", note: { en: "`IS DISTINCT FROM` compares row tuples null-safely. Line 47 (`NEW.revision := OLD.revision`) is what makes `UPDATE ... SET revision = 99` ineffective. `RETURN NULL` in an AFTER trigger is fine because the row is already written.", zh: "`IS DISTINCT FROM` 以 null 安全的方式比较行元组。第 47 行（`NEW.revision := OLD.revision`）让 `UPDATE ... SET revision = 99` 无效。AFTER 触发器中 `RETURN NULL` 没问题，因为行已经写入。" }, highlight: [38, 41, 45, 47, 56, 57] },
        { ref: "m04.v5-domain-outbox", note: { en: "The last line changes replica identity for CDC; the comment admits the cost (larger WAL records) and names the experiment that measures it.", zh: "最后一行为 CDC 修改了 replica identity；注释承认了代价（WAL 记录更大）并指出测量它的实验。" } },
      ],
      testWalkthroughIds: ["wt.m04.revision-trigger", "EventRevisionTriggerTests#seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows", "EventRevisionTriggerTests#aRolledBackChangeLeavesNoRevisionAndNoOutboxRow", "EventRevisionTriggerTests#theNativeCancelStatementAdvancesTheRevision"],
      recall: [
        { prompt: { en: "You need to change a column added by V3, which is already deployed. What do you do?", zh: "需要修改 V3 已加入且已部署的列，你怎么做？" }, answer: { en: "Write a new migration (V6__...). Never edit V3: its checksum is recorded and other environments already ran it.", zh: "写一个新迁移（V6__...）。绝不修改 V3：它的校验和已被记录，其他环境已经执行过。" } },
        { prompt: { en: "Why is the revision maintained by a trigger rather than by Java code?", zh: "为什么 revision 由触发器维护，而不是 Java 代码？" }, answer: { en: "So every write path (JPA, native UPDATEs, seed data, manual SQL) advances it, and no statement can set it to an arbitrary value.", zh: "这样所有写路径（JPA、原生 UPDATE、种子数据、手工 SQL）都会推进它，且没有语句能把它设成任意值。" } },
      ],
      quizIds: ["q.m04.flyway-edit-applied", "q.m04.flyway-trigger-predict", "q.m04.flyway-backfill-order"],
      summary: {
        keyPoints: [
          { en: "Flyway owns the schema; Hibernate only validates.", zh: "Flyway 管理表结构；Hibernate 只校验。" },
          { en: "Applied migrations are immutable; fix forward with a new version.", zh: "已执行的迁移不可变；用新版本向前修复。" },
          { en: "Add NOT NULL columns to existing data in three steps: nullable, backfill, NOT NULL.", zh: "给已有数据加 NOT NULL 列分三步：可空、回填、NOT NULL。" },
          { en: "Triggers enforce rules that must hold for every write path.", zh: "触发器用于强制必须对所有写路径成立的规则。" },
        ],
        misconceptions: [
          { en: "\"ddl-auto: update is fine for production.\" — It cannot express partial indexes, triggers or safe backfills.", zh: "“生产环境用 ddl-auto: update 没问题。”——它表达不了部分索引、触发器或安全回填。" },
        ],
      },
      glossary: ["g.m04-flyway"],
      experiments: ["E18"],
    },

    // ------------------------------------------------------------------ m04-database-first-registration
    {
      id: "m04-database-first-registration",
      moduleId: "m04",
      order: 70,
      title: { en: "The original database-first registration (and why it evolved)", zh: "最初的数据库优先报名实现（以及它为何演进）" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m04-transactions-in-spring", "m04-locking-strategies"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Before Redis existed in this project, joining an event was a single synchronous call: the HTTP request itself wrote the registration and reserved the seat in PostgreSQL, and the user got the final answer immediately. That design is correct — its core still runs today inside the stream consumer. To defend the current architecture in an interview you must be able to explain the original one, prove it was safe, and say precisely what problem made it evolve.",
        zh: "在本项目引入 Redis 之前，报名是一次同步调用：HTTP 请求本身在 PostgreSQL 中写入报名并预留座位，用户立刻得到最终答案。这个设计是正确的——它的核心至今仍在 Stream 消费者中运行。要在面试中为当前架构辩护，你必须能讲清最初的设计、证明它安全，并准确说出是什么问题促使它演进。",
      },
      prerequisiteKnowledge: {
        en: "The conditional UPDATE, the partial unique index, TransactionTemplate, saveAndFlush and setRollbackOnly (previous lessons). You will read old code from git history — commit hashes are given so you can run `git show <hash>:<path>` yourself.",
        zh: "条件更新、部分唯一索引、TransactionTemplate、saveAndFlush 与 setRollbackOnly（前几课）。你会读到 git 历史中的旧代码——给出了提交哈希，你可以自己执行 `git show <hash>:<path>`。",
      },
      naive: {
        explanation: {
          en: "Before the database-first design there was no registration at all; the naive alternative a beginner would write is the read-then-update join from lesson m04-read-then-update. The original implementation avoided that mistake from its first commit: commit `268d12c` (2026-11-22) introduced `tryReserveSeat` as a conditional UPDATE together with the partial unique index (`V2`).",
          zh: "在数据库优先设计之前根本没有报名功能；初学者会写的朴素版本就是 m04-read-then-update 那课里的先读后写报名。最初的实现从第一次提交起就避开了这个错误：提交 `268d12c`（2026-11-22）同时引入了作为条件更新的 `tryReserveSeat` 和部分唯一索引（`V2`）。",
        },
        code: {
          lang: "java",
          caption: { en: "HISTORY — commit 268d12c (2026-11-22), GroupEventRepository#tryReserveSeat, first version", zh: "历史——提交 268d12c（2026-11-22），GroupEventRepository#tryReserveSeat 第一版" },
          code: `// git show 268d12c:Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/repository/GroupEventRepository.java
@Modifying
@Transactional
@Query(value = """
    UPDATE group_events
    SET seats_taken = seats_taken + 1
    WHERE id = :eventId
      AND status = 'OPEN'
      AND seats_taken < capacity
      AND registration_opens_at <= :now
      AND :now < registration_closes_at
    """, nativeQuery = true)
int tryReserveSeat(@Param("eventId") UUID eventId,
                   @Param("now") Instant now);
// f5198ea (2026-11-24) later added "updated_at = :now" to the SET clause.`,
        },
      },
      failure: {
        explanation: {
          en: "The database-first design was **correct but contention-bound**. Every join, including the 190 of 200 that will be refused, opened a transaction, inserted a PENDING row, then queued on the **same `group_events` row lock** while holding a pooled connection (HikariCP's default pool is 10 connections; the read-cache config comment in `application.yaml` refers to that size). Under a burst the hot row and the pool become the bottleneck and request latency grows with the queue — and every refusal still costs an INSERT plus a rollback. The data never went wrong; the throughput and tail latency did. (Be precise in an interview: the decision record `docs/engineering-decisions.md` D3 states the problem as \"the seat decision must be fast under contention\" but says the repository does not record why the database-only alternative was rejected. The hot-row analysis above is the standard engineering reasoning, not a measured result: the recorded lab runs in Module 15 measure the current architecture, not the old one.)",
          zh: "数据库优先设计**正确，但受限于争用**。每一次报名——包括 200 人中注定被拒的 190 人——都要开事务、插入 PENDING 行，然后在**同一行 `group_events` 的行锁**上排队，同时占着连接池中的连接（HikariCP 默认池大小为 10；`application.yaml` 中读缓存配置的注释提到了这个大小）。突发流量下热点行和连接池成为瓶颈，请求延迟随队列增长——而每次拒绝仍要付出一次 INSERT 加一次回滚。数据从未出错；出问题的是吞吐量和尾延迟。（面试时要准确：决策记录 `docs/engineering-decisions.md` D3 把问题表述为“座位决策在争用下必须快”，但明确说仓库没有记录为何放弃纯数据库方案。上面的热点行分析是标准的工程推理，而不是测量结果：模块 15 中录制的实验测量的是当前架构，而不是旧架构。）",
        },
        mermaid: `sequenceDiagram
  participant U as 200 HTTP requests
  participant S as EventRegistrationService.join (2026-11-24)
  participant PG as PostgreSQL (one hot row)
  U->>S: join x200 at once
  S->>PG: 200 x BEGIN, INSERT PENDING
  S->>PG: 200 x UPDATE group_events ... (same row)
  Note over PG: row lock queue; pool of connections held while waiting
  PG-->>S: 10 x 1 row, 190 x 0 rows
  S-->>U: 10 confirmed, 190 FULL (after rollback + diagnosis read)`,
      },
      solution: {
        en: "**The original join (commit `f5198ea`, 2026-11-24, `EventRegistrationService#join`)** — read it in the code block below. Step by step:\n\n1. **Validate input** (`eventId`, `participantSubject`).\n2. **Fast idempotent path:** `findByEventIdAndParticipantSubjectAndStatusIn(..., ACTIVE_STATUSES)`. If an active row exists, return it with `created = false`. This is an *optimisation*, not the guarantee — two concurrent requests can both miss it.\n3. **One `TransactionTemplate` transaction:** `saveAndFlush(new EventRegistration(...))` inserts PENDING; `tryReserveSeat(eventId, now)`; on `1` → `confirm(now)` and return `JoinEventResult(registration, true)`; otherwise `setRollbackOnly()` and return `null`.\n4. **`catch (DataIntegrityViolationException)`** — the **real** duplicate guarantee. The partial unique index made the second concurrent INSERT wait and then fail; a new transaction re-reads the active row → return it with `created = false`. If no active row exists, `findById` distinguishes a missing event (foreign key) → `EventNotFoundException`, else rethrow.\n5. **`result == null`** (seat refused) → read the event once and map to `CANCELLED`, `CLOSED`, `NOT_OPEN` or `FULL` (`EventRegistrationException`).\n\n**Why it was safe:** capacity by the conditional UPDATE (plus the CHECK), uniqueness by the partial unique index, atomicity by one transaction with rollback. Its tests at that commit (`concurrentUsersCannotExceedEventCapacity`: 200 threads, 1 `CountDownLatch`; `sameUserJoiningConcurrentlyCreatesOneRegistration`: 20 threads) asserted exactly one success per seat and one row per person.\n\n**How it evolved** (all hashes on this branch's history):\n- `627b20d`–`d5515c8` (2026-11-26): a **Redis gate in front of the same synchronous PostgreSQL write** — `GroupEventSeatStore.admit` first; on ADMITTED call the old logic (renamed `joinInPostgres`), and if PostgreSQL refused, **release** the Redis seat (`releaseRedisSeat`). Still synchronous, now with compensation.\n- `b6426ed` / `42bedf7` (2026-11-26/27): the Lua script also `XADD`s to a stream; a consumer and a 1 s poller write PostgreSQL asynchronously; join returns **202 QUEUED**.\n- `3b7cd96` (2026-11-29): eligibility checked inside the Lua script, reliable fulfillment (pending recovery, FAILED records, atomic compensate-and-ack, dead letters).\n\nThe database-first transaction **survives almost verbatim** as `RegistrationFulfillmentService#fulfill` — compare the two. PostgreSQL went from *the gate* to *the final authority behind a fast gate*.",
        zh: "**最初的报名（提交 `f5198ea`，2026-11-24，`EventRegistrationService#join`）**——见下方代码块。逐步说明：\n\n1. **校验输入**（`eventId`、`participantSubject`）。\n2. **快速幂等路径**：`findByEventIdAndParticipantSubjectAndStatusIn(..., ACTIVE_STATUSES)`。若已有活跃行，返回它且 `created = false`。这只是*优化*，不是保证——两个并发请求可能都没查到。\n3. **一个 `TransactionTemplate` 事务**：`saveAndFlush(new EventRegistration(...))` 插入 PENDING；`tryReserveSeat(eventId, now)`；返回 `1` → `confirm(now)` 并返回 `JoinEventResult(registration, true)`；否则 `setRollbackOnly()` 并返回 `null`。\n4. **`catch (DataIntegrityViolationException)`**——这才是去重的**真正**保证。部分唯一索引让第二个并发 INSERT 等待后失败；新事务重新读取活跃行 → 返回它且 `created = false`。如果没有活跃行，`findById` 区分活动不存在（外键）→ `EventNotFoundException`，否则重新抛出。\n5. **`result == null`**（座位被拒）→ 读一次活动，映射为 `CANCELLED`、`CLOSED`、`NOT_OPEN` 或 `FULL`（`EventRegistrationException`）。\n\n**为什么它是安全的**：容量由条件更新保证（外加 CHECK），唯一性由部分唯一索引保证，原子性由带回滚的单一事务保证。该提交时的测试（`concurrentUsersCannotExceedEventCapacity`：200 个线程、1 个 `CountDownLatch`；`sameUserJoiningConcurrentlyCreatesOneRegistration`：20 个线程）断言了每个座位恰好一次成功、每人恰好一行。\n\n**它如何演进**（哈希均来自本分支历史）：\n- `627b20d`–`d5515c8`（2026-11-26）：**在同样的同步 PostgreSQL 写入前加了 Redis 闸门**——先 `GroupEventSeatStore.admit`；ADMITTED 时调用旧逻辑（改名为 `joinInPostgres`），若 PostgreSQL 拒绝则**释放** Redis 座位（`releaseRedisSeat`）。仍是同步的，但多了补偿。\n- `b6426ed` / `42bedf7`（2026-11-26/27）：Lua 脚本同时 `XADD` 到 Stream；消费者和 1 秒轮询器异步写 PostgreSQL；报名返回 **202 QUEUED**。\n- `3b7cd96`（2026-11-29）：资格检查移入 Lua 脚本，可靠履约（pending 恢复、FAILED 记录、原子补偿并确认、死信）。\n\n数据库优先的事务**几乎原样保留**在 `RegistrationFulfillmentService#fulfill` 中——对比一下两者。PostgreSQL 从*闸门*变成了*快速闸门背后的最终权威*。",
      },
      solutionMermaid: `flowchart LR
  A["268d12c..f5198ea (Nov 22-24)<br/>DB-first, synchronous<br/>201 created / 200 existing / 409"] --> B["627b20d..d5515c8 (Nov 26)<br/>Redis gate + sync Postgres<br/>release on refusal"]
  B --> C["b6426ed/42bedf7 (Nov 26-27)<br/>Lua XADD + stream consumer<br/>202 QUEUED"]
  C --> D["3b7cd96 (Nov 29)<br/>eligibility in Lua, recovery,<br/>FAILED records, atomic compensate+ack"]
  A -. "same transaction body" .-> E[RegistrationFulfillmentService.fulfill today]`,
      sourceRefs: [
        {
          ref: "core.fulfill",
          note: {
            en: "Today's version of the database-first transaction. Lines 98–111 are the old `join` body almost line for line; lines 112–123 are the old catch; lines 129–145 are the old diagnosis. What is new: the pre-checks on lines 81–93 (an active row → `ALREADY_ACTIVE`; not admitted in Redis → `NOT_ADMITTED`), the outbox call on line 106, and the result type (`Fulfillment` instead of `JoinEventResult`).",
            zh: "数据库优先事务的现今版本。第 98–111 行几乎逐行对应旧 `join` 的主体；第 112–123 行是旧的 catch；第 129–145 行是旧的诊断。新增的部分：第 81–93 行的前置检查（已有活跃行 → `ALREADY_ACTIVE`；Redis 中未准入 → `NOT_ADMITTED`）、第 106 行的 outbox 调用，以及返回类型（`Fulfillment` 取代 `JoinEventResult`）。",
          },
          highlight: [81, 91, 98, 100, 102, 106, 109, 112],
        },
        {
          ref: "core.repo-try-reserve",
          note: {
            en: "Unchanged since `f5198ea` added `updated_at`: the conditional UPDATE was right from day one.",
            zh: "自 `f5198ea` 加入 `updated_at` 后再未改动：条件更新从第一天起就是对的。",
          },
        },
        {
          ref: "m04.v2-registrations",
          note: {
            en: "Added in commit `08e1c68` (2026-11-21) and adjusted in `268d12c`; the partial unique index is the guarantee the old `catch (DataIntegrityViolationException)` relied on.",
            zh: "在提交 `08e1c68`（2026-11-21）中加入，`268d12c` 中调整；旧代码的 `catch (DataIntegrityViolationException)` 依赖的正是这个部分唯一索引。",
          },
        },
      ],
      extraCode: [
        {
          lang: "java",
          caption: { en: "HISTORY — commit f5198ea (2026-11-24), EventRegistrationService#join: the database-first registration", zh: "历史——提交 f5198ea（2026-11-24），EventRegistrationService#join：数据库优先报名" },
          code: `// git show f5198ea:Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationService.java
public JoinEventResult join(UUID eventId, String participantSubject) {

    if (eventId == null) {
        throw new EventRegistrationValidationException("eventId", "Event id is null");
    }

    if (participantSubject == null) {
        throw new EventRegistrationValidationException("participantSubject", "Participant subject is null");
    }

    Optional<EventRegistration> check = eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn( eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES );
    if (check.isPresent()) {
        return new JoinEventResult(check.get(), false);
    }

    Instant now = clock.instant();
    JoinEventResult result;
    try {
        result = transactionTemplate.execute( status -> {
            EventRegistration eventRegistration = new EventRegistration(participantSubject, eventId, now);
            eventRegistration = eventRegistrationRepository.saveAndFlush(eventRegistration);

            int updatedRows = groupEventRepository.tryReserveSeat(eventId, now);

            if (updatedRows == 1) {
                eventRegistration.confirm(now);
                return new JoinEventResult(eventRegistration, true);
            }
            status.setRollbackOnly();
            return null;

        });
    } catch (DataIntegrityViolationException e) {
        check = transactionTemplate.execute(status ->
                eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn(
                        eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES
                )
        );

        if (check != null && check.isPresent()) {
            return new JoinEventResult(check.get(), false);
        }
        groupEventRepository.findById(eventId).orElseThrow(EventNotFoundException::new);
        throw e;
    }

    if (result == null) {
        GroupEvent groupEvent = groupEventRepository.findById(eventId).orElseThrow(EventNotFoundException::new);
        if (groupEvent.getStatus() == GroupEventStatus.CANCELLED) {
            throw new EventRegistrationException(EventJoinReason.CANCELLED, "Event was cancelled");
        }
        if (groupEvent.getStatus() == GroupEventStatus.COMPLETED) {
            throw new EventRegistrationException(EventJoinReason.CLOSED, "Event has completed");
        }
        if (now.isBefore( groupEvent.getRegistrationOpensAt() )) {
            throw new EventRegistrationException(EventJoinReason.NOT_OPEN, "Event not open for registration");
        }
        if (!now.isBefore( groupEvent.getRegistrationClosesAt() )) {
            throw new EventRegistrationException(EventJoinReason.CLOSED, "Event has been closed for registration");
        }
        if (groupEvent.getSeatsTaken() < groupEvent.getCapacity()) {
            throw new EventRegistrationException(EventJoinReason.FULL, "Could not reserve a seat; please try again");
        }
        throw new EventRegistrationException(EventJoinReason.FULL, "Event is full");
    }
    return result;

}`,
        },
        {
          lang: "java",
          caption: { en: "HISTORY — commit f5198ea, EventRegistrationServiceTests#sameUserJoiningConcurrentlyCreatesOneRegistration (excerpt)", zh: "历史——提交 f5198ea，EventRegistrationServiceTests#sameUserJoiningConcurrentlyCreatesOneRegistration（节选）" },
          code: `// git show f5198ea:Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/service/EventRegistrationServiceTests.java
CountDownLatch countDownLatch = new CountDownLatch(1);
ExecutorService pool = Executors.newFixedThreadPool(20);
...
for (int i = 0; i < 20; i++) {
    Future<JoinEventResult> cur =  pool.submit( () -> {
        countDownLatch.await();                                  // all 20 wait at the gate
        return eventRegistrationService.join(event.getId(), "user-a");
    });
    futures.add(cur);
}
countDownLatch.countDown();                                       // release them together
...
assertEquals(19, repeated);          // created == false
assertEquals(1, success);            // created == true
assertEquals(1, registrationIds.size());
// plus: exactly 1 row in event_registrations and seats_taken == 1`,
        },
        {
          lang: "java",
          caption: { en: "HISTORY — commit d5515c8 (2026-11-26): the intermediate 'Redis gate + synchronous Postgres' join (excerpt)", zh: "历史——提交 d5515c8（2026-11-26）：中间阶段“Redis 闸门 + 同步 Postgres”的报名（节选）" },
          code: `// git show d5515c8:Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationService.java
case ADMITTED -> {
    JoinEventResult result;
    try {
        result = joinInPostgres(eventId, participantSubject);   // the old database-first logic
    } catch (RuntimeException e) {
        releaseRedisSeat(eventId, participantSubject);          // compensate on any failure
        throw e;
    }
    if (!result.created()) {
        releaseRedisSeat(eventId, participantSubject);
    }
    yield result;
}`,
        },
      ],
      testWalkthroughIds: ["EventRegistrationServiceTests#concurrentUsersCannotExceedEventCapacity", "EventRegistrationServiceTests#sameUserJoiningConcurrentlyCreatesOneRegistration", "GroupEventServiceTests#secondClaimOnTheLastSeatChangesNothing", "wt.m04.last-seat"],
      tradeoffs: [
        {
          option: { en: "Database-first synchronous join (Nov 22–24)", zh: "数据库优先同步报名（11 月 22–24 日）" },
          pros: { en: "One source of truth; final answer immediately (201/200 or 409); simplest to test and reason about.", zh: "单一数据源；立刻给出最终答案（201/200 或 409）；最容易测试和推理。" },
          cons: { en: "Every request — even doomed ones — holds a connection and queues on one row lock; throughput is bounded by that row.", zh: "每个请求——即使注定失败——都占用连接并在同一行锁上排队；吞吐量被这一行限制。" },
        },
        {
          option: { en: "Redis gate + synchronous Postgres (Nov 26)", zh: "Redis 闸门 + 同步 Postgres（11 月 26 日）" },
          pros: { en: "Refusals (FULL, duplicates) answered in Redis without touching Postgres.", zh: "拒绝（FULL、重复）在 Redis 中回答，不碰 Postgres。" },
          cons: { en: "Admitted requests still wait for Postgres inside the HTTP call; a crash between Redis admit and the release leaks a seat.", zh: "被准入的请求仍在 HTTP 调用中等待 Postgres；Redis 准入与释放之间崩溃会泄漏座位。" },
        },
        {
          option: { en: "Redis gate + async stream fulfillment (current)", zh: "Redis 闸门 + 异步 Stream 履约（当前）" },
          pros: { en: "HTTP latency independent of Postgres; durable work queue with recovery; Postgres still decides.", zh: "HTTP 延迟与 Postgres 无关；带恢复能力的持久工作队列；最终仍由 Postgres 决定。" },
          cons: { en: "202 QUEUED instead of a final answer; status polling, compensation, dead letters and two stores to keep consistent.", zh: "返回 202 QUEUED 而非最终答案；需要状态轮询、补偿、死信，以及维护两个存储的一致性。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "DB-first: two concurrent joins of one user", zh: "数据库优先：同一用户的两个并发报名" }, whatHappens: { en: "Both miss the fast check; the second INSERT waits on the unique index and fails after the first commits.", zh: "两者都没命中快速检查；第二个 INSERT 在唯一索引上等待，第一个提交后失败。" }, recovery: { en: "Catch → new transaction → return the existing row (`created = false`).", zh: "捕获 → 新事务 → 返回已有行（`created = false`）。" } },
        { stage: { en: "DB-first: database unavailable", zh: "数据库优先：数据库不可用" }, whatHappens: { en: "The HTTP request fails (5xx); nothing written.", zh: "HTTP 请求失败（5xx）；什么都没写。" }, recovery: { en: "The user retries; there is no queue to absorb the outage — one motivation for the stream.", zh: "用户重试；没有队列吸收故障——这是引入 Stream 的动机之一。" } },
        { stage: { en: "Gate stage (d5515c8): process dies after Redis admitted, before Postgres", zh: "闸门阶段（d5515c8）：Redis 准入后、写 Postgres 前进程崩溃" }, whatHappens: { en: "Redis holds the seat and the subject; Postgres has nothing; no one releases it.", zh: "Redis 占着座位和 subject；Postgres 什么都没有；没人释放。" }, recovery: { en: "None in that version — fixed by writing the stream entry in the same Lua script so every admission becomes a durable work item.", zh: "那个版本没有恢复手段——后来通过在同一 Lua 脚本中写 Stream 消息解决，让每次准入都成为持久的工作项。" } },
      ],
      recall: [
        { prompt: { en: "In the database-first join, which mechanism actually guarantees one active registration per user — the initial find check or something else?", zh: "在数据库优先的报名中，真正保证每人一条活跃报名的是开头的查询检查，还是别的？" }, answer: { en: "The partial unique index. The initial check is only a fast path; concurrent requests can both miss it, and the second INSERT then fails with DataIntegrityViolationException, which is handled.", zh: "部分唯一索引。开头的检查只是快速路径；并发请求可能都没命中，第二个 INSERT 随后以 DataIntegrityViolationException 失败，并被处理。" } },
        { prompt: { en: "What was the problem with the database-first design, if it was correct?", zh: "既然数据库优先的设计是正确的，它的问题是什么？" }, answer: { en: "Contention: every request held a connection and queued on the same group_events row lock, so throughput and tail latency degraded under a burst, and refusals still cost an insert and a rollback.", zh: "争用：每个请求都占着连接，并在同一行 group_events 的行锁上排队，突发时吞吐和尾延迟恶化，而拒绝仍需一次插入和回滚。" } },
        { prompt: { en: "Where does the database-first transaction live today?", zh: "数据库优先的事务如今在哪里？" }, answer: { en: "In RegistrationFulfillmentService#fulfill, called by the stream consumer, with extra pre-checks (ALREADY_ACTIVE, NOT_ADMITTED) and the outbox call.", zh: "在 RegistrationFulfillmentService#fulfill 中，由 Stream 消费者调用，增加了前置检查（ALREADY_ACTIVE、NOT_ADMITTED）和 outbox 调用。" } },
      ],
      quizIds: ["q.m04.dbfirst-evolution", "q.m04.dbfirst-real-guarantee", "q.m04.dbfirst-limits", "q.m04.dbfirst-interview"],
      interviewIds: ["q.m04.dbfirst-interview"],
      spoken: {
        s30: "The first version was database-first: the HTTP request inserted a PENDING registration, ran a conditional UPDATE on the seat count and confirmed, all in one transaction, with a partial unique index preventing duplicates. It was correct, but every request queued on one hot row, so we put a Redis admission gate in front and moved the Postgres write to an async consumer.",
        s60: "Originally, join was fully synchronous in Postgres. One TransactionTemplate transaction did saveAndFlush of a PENDING row, then tryReserveSeat — a conditional UPDATE — and confirmed on one row, or rolled back on zero. The partial unique index was the real duplicate guarantee; a DataIntegrityViolationException meant a concurrent duplicate, which we resolved in a fresh transaction. Concurrency tests with 200 threads proved no overselling. The weakness was contention, not correctness: every request, even doomed ones, held a connection and waited on the same row lock. So we added Redis admission, first in front of the synchronous write, then with a stream and an async consumer. That same transaction now lives in RegistrationFulfillmentService.fulfill.",
        s120: "I like to explain the architecture as an evolution. Version one, around November 22nd to 24th, was database-first. The join validated input, did a quick lookup for an active registration as a fast idempotent path, then in one TransactionTemplate transaction inserted a PENDING row with saveAndFlush, ran tryReserveSeat — update seats_taken plus one where open, not full and inside the window — and confirmed on one row or called setRollbackOnly on zero. The partial unique index on event and subject for active statuses was the true guarantee: the second concurrent insert waits, then fails, and we caught DataIntegrityViolationException and returned the existing row from a new transaction. Tests released 200 threads with a CountDownLatch and asserted exactly capacity successes. It was correct, but every request held a pooled connection and queued on one hot row lock, and every refusal still paid for an insert and a rollback. Version two put a Redis Lua gate in front but still wrote Postgres synchronously and released the Redis seat on refusal — which had a crash window. Version three wrote the stream entry inside the same Lua script, so every admission became a durable work item, and a consumer ran the old transaction asynchronously. The nice part is that the database-first transaction survives almost verbatim as RegistrationFulfillmentService.fulfill — Postgres went from being the gate to being the final authority behind a fast gate.",
      },
      summary: {
        keyPoints: [
          { en: "The original join: one transaction — INSERT PENDING, conditional UPDATE, confirm or setRollbackOnly.", zh: "最初的报名：一个事务——INSERT PENDING、条件更新、确认或 setRollbackOnly。" },
          { en: "The partial unique index, not the initial lookup, guaranteed uniqueness.", zh: "保证唯一性的是部分唯一索引，而不是开头的查询。" },
          { en: "It was correct but contention-bound: one hot row, pooled connections held while waiting.", zh: "它正确但受争用限制：一行热点数据，等待时占用连接。" },
          { en: "Evolution: Redis gate (sync) → Lua + stream + async consumer → eligibility in Lua + reliable fulfillment.", zh: "演进：Redis 闸门（同步）→ Lua + Stream + 异步消费者 → 资格检查入 Lua + 可靠履约。" },
          { en: "The same transaction now runs as RegistrationFulfillmentService#fulfill.", zh: "同一个事务如今作为 RegistrationFulfillmentService#fulfill 运行。" },
        ],
        misconceptions: [
          { en: "\"Redis was added because Postgres oversold.\" — Postgres never oversold; Redis was added for contention and latency.", zh: "“引入 Redis 是因为 Postgres 超卖了。”——Postgres 从未超卖；引入 Redis 是为了争用与延迟。" },
          { en: "\"The async design replaced the database logic.\" — It moved it behind a queue; Postgres is still the final authority.", zh: "“异步设计取代了数据库逻辑。”——它只是把数据库逻辑移到了队列后面；Postgres 仍是最终权威。" },
        ],
      },
      glossary: ["g.m04-conditional-update", "g.m04-partial-unique-index"],
      playgrounds: ["a-db-concurrency"],
      experiments: ["S02", "S03"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m04.last-seat",
      testId: "GroupEventServiceTests#secondClaimOnTheLastSeatChangesNothing",
      kind: "integration",
      guarantee: { en: "On an event with capacity 1, the first `tryReserveSeat` returns 1 and a second returns 0; `seats_taken` stays 1.", zh: "容量为 1 的活动上，第一次 `tryReserveSeat` 返回 1，第二次返回 0；`seats_taken` 保持为 1。" },
      withoutImplementation: { en: "If the WHERE lacked `seats_taken < capacity`, the second call would return 1 and try to write 2 — the CHECK constraint would then throw instead of returning a clean 0.", zh: "如果 WHERE 缺少 `seats_taken < capacity`，第二次调用会返回 1 并试图写入 2——CHECK 约束会抛异常，而不是干净地返回 0。" },
      whyNecessary: { en: "It pins the contract the whole pipeline depends on: the row count is the answer, and a full event answers 0 without an exception.", zh: "它钉住了整个流程依赖的契约：行数就是答案，满员活动返回 0 且不抛异常。" },
      realDeps: { en: "Real PostgreSQL (Testcontainers via AbstractIntegrationTest) with Flyway migrations, the real repository and `GroupEventService.create`.", zh: "真实 PostgreSQL（通过 AbstractIntegrationTest 使用 Testcontainers），运行 Flyway 迁移，真实仓库与 `GroupEventService.create`。" },
      mockedDeps: { en: "`TrailCatalogClient` (always says the trail exists) and `JwtDecoder` from the base class. Redis is real but irrelevant here.", zh: "基类中的 `TrailCatalogClient`（总是说步道存在）和 `JwtDecoder`。Redis 是真实的，但这里无关。" },
      dataSetup: { en: "An event with capacity 1, registration window from start−48 h to start−24 h; the claims use `now = start − 36 h` (inside the window).", zh: "容量为 1 的活动，报名窗口为开始前 48 小时到开始前 24 小时；预留时使用 `now = start − 36 h`（在窗口内）。" },
      operation: { en: "Call `repository.tryReserveSeat(eventId, now)` twice in a row, each in its own transaction (the repository's @Transactional).", zh: "连续调用两次 `repository.tryReserveSeat(eventId, now)`，各自在自己的事务中（仓库的 @Transactional）。" },
      assertions: { en: "`first == 1`, `second == 0`, `seats_taken == 1` read via JdbcTemplate.", zh: "`first == 1`、`second == 0`，通过 JdbcTemplate 读到 `seats_taken == 1`。" },
      whyAssertionsProve: { en: "Reading `seats_taken` with plain SQL (not through JPA) proves the committed database state, not a cached entity.", zh: "用原生 SQL（而非 JPA）读取 `seats_taken`，证明的是已提交的数据库状态，而不是缓存的实体。" },
      wouldFailIf: { en: "The capacity condition were removed or written as `<=`, or the arithmetic moved to Java.", zh: "删除了容量条件、写成了 `<=`，或把算术移到了 Java 中。" },
      doesNotProve: { en: "Concurrency: the two calls are sequential. The concurrent guarantee comes from PostgreSQL's row lock + WHERE re-check, and is exercised by the concurrent service tests (e.g. `EventRegistrationServiceTests#concurrentUsersCannotExceedEventCapacity`).", zh: "并发：两次调用是串行的。并发保证来自 PostgreSQL 的行锁 + WHERE 重新检查，由并发服务测试覆盖（例如 `EventRegistrationServiceTests#concurrentUsersCannotExceedEventCapacity`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventServiceTests#secondClaimOnTheLastSeatChangesNothing",
      interviewAngle: { en: "Use it to show you test the *contract* of a primitive (row count semantics) separately from the concurrency proof.", zh: "用它说明你会把原语的*契约*（行数语义）与并发证明分开测试。" },
      steps: [
        { label: { en: "Arrange", zh: "准备" }, detail: { en: "Create an event with capacity 1 through the service (Flyway schema, real CHECKs).", zh: "通过服务创建容量为 1 的活动（Flyway 表结构、真实 CHECK）。" }, expectedState: { en: "seats_taken = 0", zh: "seats_taken = 0" } },
        { label: { en: "First claim", zh: "第一次预留" }, detail: { en: "UPDATE matches (OPEN, 0 < 1, inside window).", zh: "UPDATE 匹配（OPEN、0 < 1、在窗口内）。" }, expectedState: { en: "returns 1, seats_taken = 1", zh: "返回 1，seats_taken = 1" } },
        { label: { en: "Second claim", zh: "第二次预留" }, detail: { en: "`1 < 1` is false: no row matches.", zh: "`1 < 1` 为假：没有行匹配。" }, expectedState: { en: "returns 0, seats_taken = 1", zh: "返回 0，seats_taken = 1" } },
      ],
      predict: { question: { en: "What does the second call return, and does it throw?", zh: "第二次调用返回什么？会抛异常吗？" }, answer: { en: "It returns 0 and does not throw — refusal is a normal row count.", zh: "返回 0，不抛异常——拒绝只是正常的行数。" } },
      productionRefs: ["core.repo-try-reserve"],
      prereqLessons: ["m04-read-then-update"],
    },
    {
      id: "wt.m04.stale-entity",
      testId: "GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken",
      kind: "integration",
      guarantee: { en: "Saving a stale `GroupEvent` entity never overwrites `seats_taken`.", zh: "保存过期的 `GroupEvent` 实体永远不会覆盖 `seats_taken`。" },
      withoutImplementation: { en: "Without `insertable = false, updatable = false`, Hibernate would include `seats_taken = 0` in the UPDATE and silently erase a reservation.", zh: "如果没有 `insertable = false, updatable = false`，Hibernate 会在 UPDATE 中带上 `seats_taken = 0`，悄悄抹掉一次预留。" },
      whyNecessary: { en: "It guards the classic lost-update path of JPA: load, someone else changes the row, save the old object.", zh: "它防住了 JPA 典型的丢失更新路径：加载、别人改了这一行、保存旧对象。" },
      realDeps: { en: "Real PostgreSQL and the real JPA mapping of `GroupEvent`.", zh: "真实 PostgreSQL 与 `GroupEvent` 的真实 JPA 映射。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder (base class).", zh: "TrailCatalogClient、JwtDecoder（基类）。" },
      dataSetup: { en: "Create an event (entity in memory has seatsTaken = 0); then `UPDATE group_events SET seats_taken = 1` directly with JdbcTemplate.", zh: "创建活动（内存中的实体 seatsTaken = 0）；然后用 JdbcTemplate 直接执行 `UPDATE group_events SET seats_taken = 1`。" },
      operation: { en: "`repository.save(event)` with the stale object, then reload.", zh: "用过期对象调用 `repository.save(event)`，然后重新加载。" },
      assertions: { en: "Reloaded `seatsTaken` is still 1.", zh: "重新加载后 `seatsTaken` 仍为 1。" },
      whyAssertionsProve: { en: "The only way the value survives is if Hibernate left the column out of the UPDATE.", zh: "值能保留下来的唯一原因，是 Hibernate 在 UPDATE 中略去了这一列。" },
      wouldFailIf: { en: "The column mapping became writable again.", zh: "该列的映射重新变为可写。" },
      doesNotProve: { en: "That other columns are safe from lost updates (there is no `@Version`); it only covers the counter.", zh: "其他列不会丢失更新（没有 `@Version`）；它只覆盖计数器。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken",
      interviewAngle: { en: "\"How do you prevent lost updates with JPA?\" — Mention atomic SQL for counters and non-updatable mappings, then @Version for user-edited fields.", zh: "“如何用 JPA 防止丢失更新？”——先讲计数器用原子 SQL 和不可更新映射，再讲用户可编辑字段用 @Version。" },
      steps: [
        { label: { en: "Stale object", zh: "过期对象" }, detail: { en: "Entity says 0, database says 1.", zh: "实体是 0，数据库是 1。" } },
        { label: { en: "Save", zh: "保存" }, detail: { en: "Hibernate's UPDATE omits seats_taken.", zh: "Hibernate 的 UPDATE 不包含 seats_taken。" }, expectedState: { en: "seats_taken = 1", zh: "seats_taken = 1" } },
      ],
      productionRefs: ["m04.group-event-columns"],
      prereqLessons: ["m04-read-then-update"],
    },
    {
      id: "wt.m04.unique-active",
      testId: "EventRegistrationRepositoryTests#uniqueEventRegistrationTest",
      kind: "integration",
      guarantee: { en: "PostgreSQL rejects a second active (PENDING) registration for the same event and subject.", zh: "PostgreSQL 拒绝同一活动、同一 subject 的第二条活跃（PENDING）报名。" },
      withoutImplementation: { en: "Without `idx_event_registrations`, both rows would be stored and every duplicate-protection argument in fulfillment would collapse.", zh: "没有 `idx_event_registrations`，两行都会被存下，履约中所有防重复的论证都会崩塌。" },
      whyNecessary: { en: "The partial unique index is the final guarantee behind `fulfill`'s `catch (DataIntegrityViolationException)`; this test proves the index exists and covers PENDING.", zh: "部分唯一索引是 `fulfill` 中 `catch (DataIntegrityViolationException)` 背后的最终保证；本测试证明索引存在且覆盖 PENDING。" },
      realDeps: { en: "Real PostgreSQL with the V2 migration; real Spring Data repository and exception translation.", zh: "运行了 V2 迁移的真实 PostgreSQL；真实的 Spring Data 仓库与异常翻译。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "One event; two `new EventRegistration(\"user-a\", eventId, now)` objects (both PENDING, different ids).", zh: "一个活动；两个 `new EventRegistration(\"user-a\", eventId, now)` 对象（都是 PENDING，id 不同）。" },
      operation: { en: "`saveAndFlush(first)`, then `saveAndFlush(second)`.", zh: "先 `saveAndFlush(first)`，再 `saveAndFlush(second)`。" },
      assertions: { en: "The second call throws `DataIntegrityViolationException`; `findAll().size() == 1`.", zh: "第二次调用抛出 `DataIntegrityViolationException`；`findAll().size() == 1`。" },
      whyAssertionsProve: { en: "`saveAndFlush` forces the INSERT, so the exception is the database's unique violation translated by Spring — not a Java check.", zh: "`saveAndFlush` 强制执行 INSERT，所以异常是数据库唯一约束冲突经 Spring 翻译的结果——不是 Java 检查。" },
      wouldFailIf: { en: "The index were dropped, made non-unique, or its WHERE excluded PENDING.", zh: "索引被删除、改为非唯一，或其 WHERE 排除了 PENDING。" },
      doesNotProve: { en: "Concurrent behaviour (sequential here) or that FAILED/CANCELLED rows are allowed (see `failedRegistrationStoresItsReasonAndIsNotActive`).", zh: "并发行为（这里是串行的），以及 FAILED/CANCELLED 行被允许（见 `failedRegistrationStoresItsReasonAndIsNotActive`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRegistrationRepositoryTests",
      interviewAngle: { en: "Shows you rely on the database for invariants and test the constraint itself, not only the service logic.", zh: "说明你依靠数据库保证不变量，并且测试约束本身，而不只是服务逻辑。" },
      steps: [
        { label: { en: "First insert", zh: "第一次插入" }, detail: { en: "PENDING row stored; it occupies the active slot.", zh: "存入 PENDING 行；它占据了活跃名额。" } },
        { label: { en: "Second insert", zh: "第二次插入" }, detail: { en: "Unique violation on `idx_event_registrations`.", zh: "在 `idx_event_registrations` 上发生唯一约束冲突。" }, expectedState: { en: "1 row", zh: "1 行" } },
      ],
      productionRefs: ["m04.v2-registrations", "core.fulfill"],
      prereqLessons: ["m04-modeling-constraints-indexes"],
    },
    {
      id: "wt.m04.cancel-rollback",
      testId: "EventRegistrationServiceTests#failingToReleaseSeatRollsBackCancellation",
      kind: "integration",
      guarantee: { en: "If the seat cannot be released, the cancellation is rolled back: the registration stays CONFIRMED and Redis is not touched.", zh: "如果座位无法释放，取消会被回滚：报名保持 CONFIRMED，Redis 不被修改。" },
      withoutImplementation: { en: "If `tryCancelRegistration` committed on its own (e.g. REQUIRES_NEW or no surrounding transaction), the registration would be CANCELLED while the seat count stayed wrong — two rows disagreeing.", zh: "如果 `tryCancelRegistration` 独立提交（例如 REQUIRES_NEW 或没有外层事务），报名会变成 CANCELLED 而座位数仍然错误——两行数据不一致。" },
      whyNecessary: { en: "It proves the two repository calls share one transaction (REQUIRED propagation) and that an exception rolls both back.", zh: "它证明两次仓库调用共享一个事务（REQUIRED 传播），并且异常会把两者一起回滚。" },
      realDeps: { en: "Real PostgreSQL, real Redis, real consumer (drained by hand), real TransactionTemplate.", zh: "真实 PostgreSQL、真实 Redis、真实消费者（手动 drain）、真实 TransactionTemplate。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "Join and drain so user-a is CONFIRMED (seats_taken 1); then force drift: `UPDATE group_events SET seats_taken = 0`.", zh: "报名并 drain，使 user-a 变为 CONFIRMED（seats_taken 1）；然后制造漂移：`UPDATE group_events SET seats_taken = 0`。" },
      operation: { en: "`cancel(eventId, \"user-a\")`: tryCancelRegistration returns 1, tryReleaseSeat returns 0 (guard `seats_taken > 0`), the code throws IllegalStateException.", zh: "`cancel(eventId, \"user-a\")`：tryCancelRegistration 返回 1，tryReleaseSeat 返回 0（守卫 `seats_taken > 0`），代码抛出 IllegalStateException。" },
      assertions: { en: "IllegalStateException thrown; registration status still CONFIRMED; seats_taken still 0; Redis remaining seats still capacity−1 and user-a still in the admitted set.", zh: "抛出 IllegalStateException；报名状态仍为 CONFIRMED；seats_taken 仍为 0；Redis 剩余座位仍为容量−1，user-a 仍在已准入集合中。" },
      whyAssertionsProve: { en: "CONFIRMED after a successful `UPDATE ... SET status = 'CANCELLED'` can only mean that UPDATE was rolled back; untouched Redis proves the release happens only after a commit.", zh: "成功执行 `UPDATE ... SET status = 'CANCELLED'` 后仍是 CONFIRMED，只能说明该 UPDATE 被回滚；Redis 未变证明释放只在提交后发生。" },
      wouldFailIf: { en: "The two calls ran in separate transactions, or the Redis release moved inside/before the transaction.", zh: "两次调用在不同事务中运行，或 Redis 释放被移到事务内/事务前。" },
      doesNotProve: { en: "Behaviour when Redis fails after a successful commit (see `EventRegistrationGateTests#redisFailureAfterCancelDoesNotChangeCommittedResult`).", zh: "提交成功后 Redis 失败时的行为（见 `EventRegistrationGateTests#redisFailureAfterCancelDoesNotChangeCommittedResult`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRegistrationServiceTests#failingToReleaseSeatRollsBackCancellation",
      interviewAngle: { en: "A concrete way to explain propagation: \"the repository's @Transactional joins the template's transaction, so one exception undoes both updates\".", zh: "解释传播行为的具体例子：“仓库的 @Transactional 加入模板事务，所以一个异常撤销两次更新”。" },
      steps: [
        { label: { en: "Arrange drift", zh: "制造漂移" }, detail: { en: "CONFIRMED row but seats_taken forced to 0.", zh: "存在 CONFIRMED 行，但 seats_taken 被强制为 0。" } },
        { label: { en: "Cancel", zh: "取消" }, detail: { en: "UPDATE registration → 1 row; UPDATE seats → 0 rows; throw.", zh: "UPDATE 报名 → 1 行；UPDATE 座位 → 0 行；抛异常。" } },
        { label: { en: "Rollback", zh: "回滚" }, detail: { en: "TransactionTemplate rolls back on RuntimeException and rethrows.", zh: "TransactionTemplate 遇到 RuntimeException 回滚并重新抛出。" }, expectedState: { en: "status CONFIRMED, Redis unchanged", zh: "状态 CONFIRMED，Redis 不变" } },
      ],
      predict: { question: { en: "After the exception, what is the registration's status?", zh: "异常之后，报名状态是什么？" }, answer: { en: "CONFIRMED — the CANCELLED update was rolled back with the transaction.", zh: "CONFIRMED——CANCELLED 更新随事务一起回滚了。" } },
      productionRefs: ["m04.reg-cancel", "m04.reg-repo-cancel", "m04.repo-try-release"],
      prereqLessons: ["m04-transactions-in-spring"],
    },
    {
      id: "wt.m04.concurrent-cancels",
      testId: "EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat",
      kind: "concurrency",
      guarantee: { en: "Twenty concurrent cancels of the same confirmed registration release exactly one seat and report success exactly once.", zh: "对同一条已确认报名的 20 次并发取消，恰好释放一个座位，恰好报告一次成功。" },
      withoutImplementation: { en: "With a read-check-write cancel, several threads would see CONFIRMED and each decrement seats_taken.", zh: "如果取消是“读-检查-写”，多个线程会看到 CONFIRMED 并各自减少 seats_taken。" },
      whyNecessary: { en: "Double clicks and retries make concurrent cancels realistic; only real threads against a real database exercise the row-lock behaviour.", zh: "双击和重试让并发取消很现实；只有真实线程对真实数据库才能触发行锁行为。" },
      realDeps: { en: "Real PostgreSQL and Redis (Testcontainers), the real service and repositories.", zh: "真实 PostgreSQL 和 Redis（Testcontainers）、真实服务与仓库。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "Join user-a and drain the consumer so the registration is CONFIRMED.", zh: "user-a 报名并 drain 消费者，使报名变为 CONFIRMED。" },
      concurrencyControl: { en: "A fixed pool of 20 threads; each task first blocks on `gate.await()` (a `CountDownLatch(1)`), then `gate.countDown()` releases them together so the cancels overlap. Results are collected with `future.get(30, SECONDS)`; `finally` counts down again and calls `shutdownNow()` so a failure never leaves threads blocked.", zh: "固定 20 线程的线程池；每个任务先阻塞在 `gate.await()`（一个 `CountDownLatch(1)`）上，然后 `gate.countDown()` 同时放行，让取消尽量重叠。用 `future.get(30, SECONDS)` 收集结果；`finally` 再次 countDown 并调用 `shutdownNow()`，确保失败时不会留下阻塞的线程。" },
      operation: { en: "20 × `eventRegistrationService.cancel(eventId, \"user-a\")`.", zh: "20 次 `eventRegistrationService.cancel(eventId, \"user-a\")`。" },
      assertions: { en: "Exactly 1 call returned true; seats_taken = 0; status CANCELLED; exactly 1 registration row for the event.", zh: "恰好 1 次调用返回 true；seats_taken = 0；状态 CANCELLED；该活动恰好 1 条报名行。" },
      whyAssertionsProve: { en: "One `true` means only one transaction got `1` from the conditional cancel; seats_taken = 0 (not negative, not unchanged) proves exactly one release.", zh: "只有一个 `true` 说明只有一个事务从条件取消中得到 `1`；seats_taken = 0（不是负数，也没有不变）证明恰好释放一次。" },
      wouldFailIf: { en: "`status = 'CONFIRMED'` were removed from the cancel's WHERE, or the release ran outside the transaction that cancelled.", zh: "取消语句的 WHERE 中删掉了 `status = 'CONFIRMED'`，或释放在执行取消的事务之外运行。" },
      doesNotProve: { en: "Every possible interleaving (thread timing on one machine); the argument rests on PostgreSQL's row lock + re-check semantics.", zh: "所有可能的交错（单机线程时序）；论证依赖 PostgreSQL 行锁 + 重新检查的语义。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat",
      interviewAngle: { en: "Explain the start-gate pattern (latch) and why you assert both the count of successes and the final state.", zh: "解释起跑门模式（latch），以及为什么既断言成功次数也断言最终状态。" },
      steps: [
        { label: { en: "Arrange", zh: "准备" }, detail: { en: "user-a CONFIRMED, seats_taken 1.", zh: "user-a 为 CONFIRMED，seats_taken 1。" } },
        { label: { en: "Release the gate", zh: "放开起跑门" }, detail: { en: "20 cancels hit `UPDATE ... WHERE status = 'CONFIRMED'` together.", zh: "20 个取消同时执行 `UPDATE ... WHERE status = 'CONFIRMED'`。" } },
        { label: { en: "Row lock", zh: "行锁" }, detail: { en: "One wins (1 row) and releases the seat; 19 re-check and get 0.", zh: "一个胜出（1 行）并释放座位；19 个重新检查得到 0。" }, expectedState: { en: "1 × true, 19 × false, seats_taken 0", zh: "1 次 true，19 次 false，seats_taken 0" } },
      ],
      productionRefs: ["m04.reg-cancel", "m04.reg-repo-cancel"],
      prereqLessons: ["m04-locking-strategies"],
    },
    {
      id: "wt.m04.revision-trigger",
      testId: "EventRevisionTriggerTests#aStatementCannotSetTheRevision",
      kind: "integration",
      guarantee: { en: "Only the V4 trigger can change `group_events.revision`; a statement that sets it is overridden.", zh: "只有 V4 触发器能修改 `group_events.revision`；试图设置它的语句会被覆盖。" },
      withoutImplementation: { en: "A manual or buggy `UPDATE ... SET revision = 99` would break the monotonic version the read cache's fencing relies on (Module 10).", zh: "手工或有 bug 的 `UPDATE ... SET revision = 99` 会破坏读缓存版本栅栏所依赖的单调版本（模块 10）。" },
      whyNecessary: { en: "Triggers are invisible from Java; only a database-level test proves they exist and behave.", zh: "触发器在 Java 中不可见；只有数据库层的测试才能证明它们存在且行为正确。" },
      realDeps: { en: "Real PostgreSQL with migrations (AbstractReadCacheTest).", zh: "运行了迁移的真实 PostgreSQL（AbstractReadCacheTest）。" },
      mockedDeps: { en: "None relevant.", zh: "无相关 Mock。" },
      dataSetup: { en: "One new event (revision 1).", zh: "一个新活动（revision 1）。" },
      operation: { en: "`UPDATE group_events SET revision = 99`; then `UPDATE ... SET title = 'x', revision = 1`.", zh: "`UPDATE group_events SET revision = 99`；然后 `UPDATE ... SET title = 'x', revision = 1`。" },
      assertions: { en: "Revision stays 1 after the first statement; becomes 2 after the title change.", zh: "第一条语句后 revision 仍为 1；修改标题后变为 2。" },
      whyAssertionsProve: { en: "The trigger ignores the written value and derives the revision from whether metadata changed.", zh: "触发器忽略写入的值，只根据元数据是否变化推导 revision。" },
      wouldFailIf: { en: "The BEFORE UPDATE trigger were dropped or the ELSE branch removed.", zh: "删除了 BEFORE UPDATE 触发器，或删除了 ELSE 分支。" },
      doesNotProve: { en: "How the cache uses the revision (Modules 08–10).", zh: "缓存如何使用 revision（模块 08–10）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRevisionTriggerTests",
      interviewAngle: { en: "When asked \"business logic in the database?\", give this as a justified case: an invariant that must hold for every writer.", zh: "被问到“业务逻辑放在数据库里？”时，拿它作为合理案例：一个必须对所有写者成立的不变量。" },
      steps: [
        { label: { en: "Forced write", zh: "强制写入" }, detail: { en: "SET revision = 99 → trigger sets NEW.revision := OLD.revision.", zh: "SET revision = 99 → 触发器设置 NEW.revision := OLD.revision。" }, expectedState: { en: "revision 1", zh: "revision 1" } },
        { label: { en: "Real change", zh: "真实修改" }, detail: { en: "Title changes → OLD.revision + 1.", zh: "标题变化 → OLD.revision + 1。" }, expectedState: { en: "revision 2", zh: "revision 2" } },
      ],
      productionRefs: ["m04.v4-revision-trigger"],
      prereqLessons: ["m04-flyway-migrations"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m04.partial-index-statuses", category: "database", difficulty: "intermediate", format: "multi", lessonId: "m04-modeling-constraints-indexes",
      prompt: { en: "Which rows does `idx_event_registrations` (V2) constrain? Select all statuses that participate in the uniqueness rule.", zh: "`idx_event_registrations`（V2）约束哪些行？选出所有参与唯一性规则的状态。" },
      options: [
        { id: "a", text: { en: "CONFIRMED", zh: "CONFIRMED" }, correct: true, why: { en: "Active: in the index predicate.", zh: "活跃状态：在索引谓词中。" } },
        { id: "b", text: { en: "PENDING", zh: "PENDING" }, correct: true, why: { en: "Active: the row inserted at the start of fulfillment occupies the slot.", zh: "活跃状态：履约开始时插入的行占据名额。" } },
        { id: "c", text: { en: "CANCELLED", zh: "CANCELLED" }, correct: false, why: { en: "History; excluded so a user can register again.", zh: "历史记录；被排除，以便用户可以再次报名。" } },
        { id: "d", text: { en: "FAILED", zh: "FAILED" }, correct: false, why: { en: "History; excluded, so a FAILED attempt does not block a new one.", zh: "历史记录；被排除，失败的尝试不会阻止新的尝试。" } },
        { id: "e", text: { en: "WAITLISTED and REVIEW", zh: "WAITLISTED 和 REVIEW" }, correct: true, why: { en: "Both active, even though nothing produces them yet.", zh: "两者都是活跃状态，尽管目前还没有代码产生它们。" } },
      ],
      hints: [{ en: "Compare with `RegistrationStatus.ACTIVE_STATUSES`.", zh: "对照 `RegistrationStatus.ACTIVE_STATUSES`。" }],
      explanation: { en: "The predicate is `WHERE status in ('CONFIRMED', 'PENDING', 'WAITLISTED', 'REVIEW')` — exactly the Java active list.", zh: "谓词是 `WHERE status in ('CONFIRMED', 'PENDING', 'WAITLISTED', 'REVIEW')`——与 Java 中的活跃列表完全一致。" },
      refs: ["m04.v2-registrations", "m04.registration-status"],
    },
    {
      id: "q.m04.check-constraint-predict", category: "database", difficulty: "intermediate", format: "predict", lessonId: "m04-modeling-constraints-indexes",
      prompt: { en: "A hypothetical bug removes `AND seats_taken < capacity` from `tryReserveSeat`. The event has capacity 10 and seats_taken 10. What happens when the UPDATE runs?", zh: "假设有个 bug 把 `AND seats_taken < capacity` 从 `tryReserveSeat` 中删掉了。活动容量 10，seats_taken 为 10。UPDATE 执行时会发生什么？" },
      options: [
        { id: "a", text: { en: "seats_taken becomes 11 silently", zh: "seats_taken 悄悄变成 11" }, correct: false, why: { en: "V2's CHECK forbids it.", zh: "V2 的 CHECK 禁止这样。" } },
        { id: "b", text: { en: "The statement fails with a check-constraint violation (chk_group_events_seats_taken)", zh: "语句因 CHECK 约束冲突（chk_group_events_seats_taken）而失败" }, correct: true, why: { en: "`seats_taken <= capacity` is enforced at write time.", zh: "`seats_taken <= capacity` 在写入时强制执行。" } },
        { id: "c", text: { en: "It returns 0 rows", zh: "返回 0 行" }, correct: false, why: { en: "The WHERE would match; the constraint rejects the new value instead.", zh: "WHERE 会匹配；是约束拒绝了新值。" } },
      ],
      hints: [{ en: "Look at V2 lines 13–14.", zh: "看 V2 第 13–14 行。" }],
      explanation: { en: "The CHECK is the last barrier: it turns a would-be oversell into an exception (which the consumer would treat as an infrastructure failure and eventually dead-letter). Correctness survives even this bug.", zh: "CHECK 是最后屏障：它把本会发生的超卖变成异常（消费者会把它当作基础设施错误，最终进入死信）。即使有这个 bug，正确性依然保住。" },
      refs: ["m04.v2-registrations"],
    },
    {
      id: "q.m04.fk-failed-row", category: "database", difficulty: "foundation", format: "single", lessonId: "m04-modeling-constraints-indexes",
      prompt: { en: "Why does `recordFailure` return `NOT_APPLICABLE` (and write no FAILED row) for `EVENT_NOT_FOUND`?", zh: "为什么 `recordFailure` 对 `EVENT_NOT_FOUND` 返回 `NOT_APPLICABLE`（不写 FAILED 行）？" },
      options: [
        { id: "a", text: { en: "The foreign key to group_events would reject a row for a missing event", zh: "指向 group_events 的外键会拒绝为不存在的活动写行" }, correct: true, why: { en: "There is nothing to attach the row to; the status endpoint answers 404 instead.", zh: "没有可关联的行；状态接口改为返回 404。" } },
        { id: "b", text: { en: "FAILED rows are not allowed by the status CHECK", zh: "状态 CHECK 不允许 FAILED" }, correct: false, why: { en: "FAILED is in the allowed list.", zh: "FAILED 在允许列表中。" } },
        { id: "c", text: { en: "To save disk space", zh: "为了节省磁盘空间" }, correct: false, why: { en: "Not a correctness reason.", zh: "这不是正确性原因。" } },
      ],
      hints: [{ en: "`fk_event_registrations_event`.", zh: "`fk_event_registrations_event`。" }],
      explanation: { en: "Referential integrity makes such a row impossible; the code acknowledges it explicitly.", zh: "引用完整性让这种行不可能存在；代码明确承认了这一点。" },
      refs: ["m04.record-failure", "m04.v2-registrations"],
    },
    {
      id: "q.m04.read-committed-recheck", category: "database", difficulty: "l4", format: "race", lessonId: "m04-acid-mvcc-isolation",
      prompt: { en: "READ COMMITTED, seats 9/10. T1 runs `UPDATE ... SET seats_taken = seats_taken + 1 WHERE id = ? AND seats_taken < capacity` (not yet committed). T2 runs the same statement and blocks. T1 commits. What does T2 do?", zh: "READ COMMITTED，座位 9/10。T1 执行 `UPDATE ... SET seats_taken = seats_taken + 1 WHERE id = ? AND seats_taken < capacity`（未提交）。T2 执行同样语句并阻塞。T1 提交。T2 会怎样？" },
      options: [
        { id: "a", text: { en: "Updates 1 row using its original snapshot (9 → 10)", zh: "用原快照更新 1 行（9 → 10）" }, correct: false, why: { en: "After waiting, PostgreSQL uses the newly committed row version.", zh: "等待之后，PostgreSQL 使用新提交的行版本。" } },
        { id: "b", text: { en: "Re-evaluates the WHERE on the committed row (10 < 10 false) and updates 0 rows", zh: "在已提交行上重新评估 WHERE（10 < 10 为假），更新 0 行" }, correct: true, why: { en: "This re-check is READ COMMITTED's behaviour for UPDATE on a concurrently updated row.", zh: "这是 READ COMMITTED 下 UPDATE 遇到并发更新行时的行为。" } },
        { id: "c", text: { en: "Fails with a serialization error", zh: "以序列化错误失败" }, correct: false, why: { en: "That is REPEATABLE READ / SERIALIZABLE behaviour.", zh: "那是 REPEATABLE READ / SERIALIZABLE 的行为。" } },
        { id: "d", text: { en: "Deadlocks with T1", zh: "与 T1 死锁" }, correct: false, why: { en: "One row, one waiter: no cycle.", zh: "一行、一个等待者：没有环。" } },
      ],
      hints: [{ en: "The WHERE is checked again after the lock is acquired.", zh: "获得锁之后 WHERE 会被再次检查。" }],
      explanation: { en: "That is why the project's conditional updates need neither explicit locks nor retries.", zh: "这就是项目中的条件更新既不需要显式锁也不需要重试的原因。" },
      refs: ["core.repo-try-reserve"],
    },
    {
      id: "q.m04.mvcc-readers", category: "database", difficulty: "foundation", format: "truefalse", lessonId: "m04-acid-mvcc-isolation",
      prompt: { en: "True or false: in PostgreSQL, a long fulfillment transaction that has updated a group_events row blocks plain SELECTs of that row until it commits.", zh: "判断：在 PostgreSQL 中，一个已更新某行 group_events 的长履约事务，会阻塞对该行的普通 SELECT 直到提交。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "MVCC: readers see the last committed version without waiting.", zh: "MVCC：读者无需等待即可看到最后提交的版本。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Only other writers (UPDATE/DELETE/SELECT FOR UPDATE) of that row wait.", zh: "只有该行的其他写者（UPDATE/DELETE/SELECT FOR UPDATE）需要等待。" } },
      ],
      hints: [{ en: "Readers and writers don't block each other.", zh: "读写互不阻塞。" }],
      explanation: { en: "Plain reads never take row locks in PostgreSQL; they read a snapshot.", zh: "在 PostgreSQL 中普通读取从不加行锁；它们读取快照。" },
    },
    {
      id: "q.m04.isolation-choice", category: "database", difficulty: "l4", format: "single", lessonId: "m04-acid-mvcc-isolation",
      prompt: { en: "If fulfillment ran under REPEATABLE READ instead of READ COMMITTED, what would change for two transactions racing for the last seat?", zh: "如果履约运行在 REPEATABLE READ 而不是 READ COMMITTED 下，两个事务抢最后一个座位时会有什么变化？" },
      options: [
        { id: "a", text: { en: "Nothing", zh: "没有变化" }, correct: false, why: { en: "The loser's behaviour changes.", zh: "失败者的行为会变化。" } },
        { id: "b", text: { en: "The loser gets a serialization failure (could not serialize access due to concurrent update) instead of 0 rows, so the code would need a retry or a new error mapping", zh: "失败者得到序列化失败（could not serialize access due to concurrent update），而不是 0 行，所以代码需要重试或新的错误映射" }, correct: true, why: { en: "REPEATABLE READ cannot update a row changed after its snapshot.", zh: "REPEATABLE READ 无法更新在其快照之后被修改的行。" } },
        { id: "c", text: { en: "Both would succeed and oversell", zh: "两者都会成功并超卖" }, correct: false, why: { en: "Higher isolation never allows more anomalies.", zh: "更高的隔离级别不会允许更多异常。" } },
      ],
      hints: [{ en: "Snapshot per transaction vs per statement.", zh: "每事务快照 vs 每语句快照。" }],
      explanation: { en: "Under REPEATABLE READ the consumer would see a `RuntimeException`, retry the entry later, and eventually resolve it — correct but noisier. READ COMMITTED gives a clean 0.", zh: "在 REPEATABLE READ 下消费者会看到 `RuntimeException`，稍后重试该消息并最终解决——正确但更嘈杂。READ COMMITTED 给出干净的 0。" },
    },
    {
      id: "q.m04.rtu-findbug", category: "database", difficulty: "intermediate", format: "findbug", lessonId: "m04-read-then-update",
      prompt: { en: "Find the bug in this reservation method.", zh: "找出这个预留方法中的 bug。" },
      code: { lang: "java", generic: true, code: "@Transactional\npublic boolean reserve(UUID id) {\n    GroupEvent e = repository.findById(id).orElseThrow();\n    if (e.getSeatsTaken() >= e.getCapacity()) return false;\n    jdbc.update(\"UPDATE group_events SET seats_taken = ? WHERE id = ?\", e.getSeatsTaken() + 1, id);\n    return true;\n}", caption: { en: "Not project code", zh: "非项目代码" } },
      options: [
        { id: "a", text: { en: "Missing @Transactional", zh: "缺少 @Transactional" }, correct: false, why: { en: "It has one; the transaction does not prevent the race under READ COMMITTED.", zh: "它有；在 READ COMMITTED 下事务无法阻止竞态。" } },
        { id: "b", text: { en: "The decision uses a stale read and writes an absolute value computed in Java, so two callers can both write the same count (lost update / oversell)", zh: "决策基于过期读取，并写入在 Java 中算出的绝对值，两个调用方可能写入相同计数（丢失更新/超卖）" }, correct: true, why: { en: "Check and write are separate statements with no condition in the UPDATE.", zh: "检查和写入是分开的语句，UPDATE 中没有条件。" } },
        { id: "c", text: { en: "findById should be getReferenceById", zh: "findById 应改为 getReferenceById" }, correct: false, why: { en: "Irrelevant to the race.", zh: "与竞态无关。" } },
      ],
      hints: [{ en: "What does the UPDATE's WHERE check?", zh: "UPDATE 的 WHERE 检查了什么？" }],
      explanation: { en: "Fix: `UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = ? AND seats_taken < capacity` and use the row count.", zh: "修复：`UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = ? AND seats_taken < capacity` 并使用行数。" },
      refs: ["core.repo-try-reserve"],
    },
    {
      id: "q.m04.rtu-race", category: "database", difficulty: "l4", format: "race", lessonId: "m04-read-then-update",
      prompt: { en: "Two fulfillments (users A and B) run `fulfill` for the last seat. Both inserted their PENDING row. A's `tryReserveSeat` returns 1 and A commits. What happens to B?", zh: "两个履约（用户 A 和 B）为最后一个座位运行 `fulfill`。两者都已插入 PENDING 行。A 的 `tryReserveSeat` 返回 1 并提交。B 会怎样？" },
      options: [
        { id: "a", text: { en: "B's tryReserveSeat returns 0, B calls setRollbackOnly (its PENDING row disappears), then the diagnosis read throws EventRegistrationException(FULL)", zh: "B 的 tryReserveSeat 返回 0，B 调用 setRollbackOnly（其 PENDING 行消失），然后诊断读取抛出 EventRegistrationException(FULL)" }, correct: true, why: { en: "Exactly the 0-row path.", zh: "正是 0 行路径。" } },
        { id: "b", text: { en: "B gets a unique violation", zh: "B 遇到唯一约束冲突" }, correct: false, why: { en: "Different users: the unique index is per (event, subject).", zh: "不同用户：唯一索引按 (event, subject) 区分。" } },
        { id: "c", text: { en: "B confirms too, and the CHECK constraint rolls back A", zh: "B 也确认了，CHECK 约束回滚了 A" }, correct: false, why: { en: "A already committed; B's WHERE fails first.", zh: "A 已提交；B 的 WHERE 先失败。" } },
      ],
      hints: [{ en: "Different subjects → only the seat row is contended.", zh: "不同 subject → 只有座位行被争用。" }],
      explanation: { en: "The consumer then records FAILED/FULL for B and compensates B's Redis seat (Module 07).", zh: "随后消费者为 B 写入 FAILED/FULL 并补偿 B 的 Redis 座位（模块 07）。" },
      refs: ["core.fulfill", "core.repo-try-reserve"],
    },
    {
      id: "q.m04.rtu-zero-rows", category: "database", difficulty: "intermediate", format: "single", lessonId: "m04-read-then-update",
      prompt: { en: "`tryReserveSeat` returned 0. The diagnosis read in `fulfill` then sees `seatsTaken < capacity`. What does the code report, and why?", zh: "`tryReserveSeat` 返回 0。随后 `fulfill` 的诊断读取看到 `seatsTaken < capacity`。代码报告什么？为什么？" },
      options: [
        { id: "a", text: { en: "CONFIRMED, because a seat is free now", zh: "CONFIRMED，因为现在有空位" }, correct: false, why: { en: "The transaction already rolled back; the diagnosis never confirms.", zh: "事务已回滚；诊断永远不会确认。" } },
        { id: "b", text: { en: "FULL with \"Could not reserve a seat; please try again\": the diagnosis read is not atomic with the UPDATE, so a seat may have been released in between", zh: "FULL，提示 “Could not reserve a seat; please try again”：诊断读取与 UPDATE 不是原子的，期间可能有座位被释放" }, correct: true, why: { en: "The code is honest about the race between the two statements.", zh: "代码诚实地面对两条语句之间的竞态。" } },
        { id: "c", text: { en: "It retries the UPDATE in a loop", zh: "循环重试 UPDATE" }, correct: false, why: { en: "There is no retry loop in fulfill.", zh: "fulfill 中没有重试循环。" } },
      ],
      hints: [{ en: "Read the last two branches of fulfill.", zh: "看 fulfill 的最后两个分支。" }],
      explanation: { en: "Correctness is decided by the UPDATE; the later read only chooses a label. The consumer records FAILED/FULL and compensates; the user may try again.", zh: "正确性由 UPDATE 决定；之后的读取只选择标签。消费者写入 FAILED/FULL 并补偿；用户可以再试。" },
      refs: ["core.fulfill"],
    },
    {
      id: "q.m04.rtu-interview", category: "database", difficulty: "l4", format: "open", lessonId: "m04-read-then-update",
      prompt: { en: "Interview: \"How do you guarantee you never sell more seats than capacity in the database, under concurrency?\"", zh: "面试：“在并发下，你如何保证数据库中卖出的座位永远不超过容量？”" },
      hints: [{ en: "Start with the race, then the single statement, then the isolation-level reason.", zh: "先讲竞态，再讲单条语句，然后讲隔离级别的原因。" }],
      explanation: { en: "A strong answer explains why read-then-update fails, shows the conditional UPDATE, explains READ COMMITTED's re-check, and mentions defence in depth (CHECK, non-updatable mapping).", zh: "好的回答要解释先读后写为何失败、展示条件更新、解释 READ COMMITTED 的重新检查，并提到纵深防御（CHECK、不可更新映射）。" },
      rubric: [
        { en: "Names the check-then-act / lost-update race of SELECT-then-UPDATE", zh: "指出 SELECT 后 UPDATE 的检查再执行/丢失更新竞态" },
        { en: "Single conditional UPDATE with the rule in the WHERE; row count as the answer", zh: "单条条件 UPDATE，规则在 WHERE 中；用行数作为答案" },
        { en: "Explains row lock + READ COMMITTED WHERE re-check (no explicit lock, no retry)", zh: "解释行锁 + READ COMMITTED 的 WHERE 重新检查（无显式锁、无重试）" },
        { en: "Defence in depth: CHECK (seats_taken <= capacity), seats_taken not updatable through JPA", zh: "纵深防御：CHECK (seats_taken <= capacity)，seats_taken 不可通过 JPA 更新" },
        { en: "Mentions the hot-row limit and why Redis admission sits in front", zh: "提到热点行的局限，以及为何前面有 Redis 准入" },
      ],
      commonMistakes: [
        { en: "\"Use @Transactional\" as the whole answer", zh: "把“用 @Transactional”当作全部答案" },
        { en: "Proposing SERIALIZABLE without mentioning retries", zh: "提出 SERIALIZABLE 却不提重试" },
        { en: "Using synchronized in Java (does not work across instances)", zh: "用 Java 的 synchronized（多实例下无效）" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The naive approach — select the count, check it in code, update — races: two transactions read nine of ten and both book. We make the decision a single statement: update seats_taken = seats_taken + 1 where the event is open, seats_taken is below capacity and we're inside the registration window, and we use the affected row count. In Postgres's default READ COMMITTED, a concurrent update of the same row waits for the lock and then re-evaluates the WHERE on the committed version, so the loser gets zero rows — no explicit lock, no retry loop. Behind that we have a CHECK constraint seats_taken <= capacity, and the JPA mapping makes seats_taken non-updatable so a stale entity can't overwrite it. The remaining limit is contention on one hot row, which is why we admit in Redis first.\"\n\n**中文要点：** 竞态 → 单条条件更新 → READ COMMITTED 重新检查 → 纵深防御 → 热点行局限。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 朴素做法（先查数量、代码里检查、再更新）有竞态：两个事务都读到 9/10 并都预订。我们把决策变成一条语句：在活动开放、seats_taken 小于容量且在报名窗口内时执行 seats_taken = seats_taken + 1，并使用受影响行数。在 PostgreSQL 默认的 READ COMMITTED 下，对同一行的并发更新会等锁，然后基于已提交版本重新评估 WHERE，失败者得到 0 行——无需显式锁和重试。其后还有 CHECK 约束 seats_taken <= capacity，JPA 映射也让 seats_taken 不可更新。剩下的局限是单一热点行的争用，所以我们先在 Redis 中准入。",
      },
      followUps: [
        { en: "What would change under REPEATABLE READ?", zh: "在 REPEATABLE READ 下会有什么变化？" },
        { en: "How do you know *why* the update returned zero?", zh: "你怎么知道更新*为什么*返回 0？" },
      ],
      refs: ["core.repo-try-reserve", "m04.group-event-columns", "m04.v2-registrations"],
      testIds: ["GroupEventServiceTests#secondClaimOnTheLastSeatChangesNothing", "GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken"],
    },
    {
      id: "q.m04.lock-decision", category: "database", difficulty: "l4", format: "decision", lessonId: "m04-locking-strategies",
      prompt: { en: "You must cancel a registration, release its seat, and write an outbox event whose aggregate id is the cancelled row's id. Which approach does the project take for reading that id?", zh: "你要取消一条报名、释放座位，并写一条以被取消行的 id 为聚合 id 的 outbox 事件。项目读取该 id 用的是哪种方式？" },
      options: [
        { id: "a", text: { en: "Optimistic @Version on EventRegistration", zh: "在 EventRegistration 上使用乐观锁 @Version" }, correct: false, why: { en: "There is no @Version in the project.", zh: "项目中没有 @Version。" } },
        { id: "b", text: { en: "SELECT id ... FOR UPDATE in the same transaction, then the conditional cancel UPDATE", zh: "在同一事务中 SELECT id ... FOR UPDATE，然后执行条件取消 UPDATE" }, correct: true, why: { en: "`lockConfirmedRegistrationId`: the locked id is exactly the row cancelled next.", zh: "`lockConfirmedRegistrationId`：被锁住的 id 正是接下来被取消的那一行。" } },
        { id: "c", text: { en: "A Redis distributed lock", zh: "Redis 分布式锁" }, correct: false, why: { en: "Not used on the registration path.", zh: "报名路径上未使用。" } },
        { id: "d", text: { en: "Read the id without a lock, after the UPDATE commits", zh: "在 UPDATE 提交后无锁读取 id" }, correct: false, why: { en: "The event must be written in the same transaction as the transition.", zh: "事件必须与状态转换在同一事务中写入。" } },
      ],
      hints: [{ en: "Search EventRegistrationRepository for FOR UPDATE.", zh: "在 EventRegistrationRepository 中搜索 FOR UPDATE。" }],
      explanation: { en: "A pessimistic lock is the right tool when you need to read a value and then act on the same row within one transaction.", zh: "当你需要在一个事务中读取某个值、然后对同一行执行操作时，悲观锁是合适的工具。" },
      refs: ["m04.reg-repo-lock", "m04.reg-cancel"],
    },
    {
      id: "q.m04.lock-hot-row", category: "database", difficulty: "l4", format: "multi", lessonId: "m04-locking-strategies",
      prompt: { en: "Why is optimistic locking (@Version) a poor fit for the group_events seat counter during a flash sale? (Select all.)", zh: "为什么乐观锁（@Version）不适合抢票期间的 group_events 座位计数器？（多选）" },
      options: [
        { id: "a", text: { en: "Most concurrent writers would see a changed version and fail", zh: "大多数并发写者会遇到版本变化而失败" }, correct: true, why: { en: "Every successful booking bumps the version.", zh: "每次成功预订都会提升版本。" } },
        { id: "b", text: { en: "Failures must be retried, multiplying load at peak", zh: "失败必须重试，在峰值时成倍放大负载" }, correct: true, why: { en: "Retry storms on a hot row.", zh: "热点行上的重试风暴。" } },
        { id: "c", text: { en: "PostgreSQL does not support optimistic locking", zh: "PostgreSQL 不支持乐观锁" }, correct: false, why: { en: "It is an application pattern; it works on any database.", zh: "这是应用层模式，任何数据库都可用。" } },
        { id: "d", text: { en: "A conditional UPDATE already gives atomicity without retries", zh: "条件 UPDATE 已经在无重试的情况下提供原子性" }, correct: true, why: { en: "Waiters re-check instead of failing.", zh: "等待者重新检查，而不是失败。" } },
      ],
      hints: [{ en: "Think about what happens to the version after each booking.", zh: "想想每次预订后版本会怎样。" }],
      explanation: { en: "Optimistic locking shines when conflicts are rare; a flash sale is the opposite.", zh: "乐观锁在冲突罕见时才好用；抢票恰恰相反。" },
    },
    {
      id: "q.m04.lock-cancel-race", category: "database", difficulty: "intermediate", format: "race", lessonId: "m04-locking-strategies",
      prompt: { en: "20 threads call `EventRegistrationService#cancel` for the same CONFIRMED registration at once. How many times does `tryReleaseSeat` run?", zh: "20 个线程同时对同一条 CONFIRMED 报名调用 `EventRegistrationService#cancel`。`tryReleaseSeat` 执行几次？" },
      options: [
        { id: "a", text: { en: "20", zh: "20 次" }, correct: false, why: { en: "Only callers with `cancelled == 1` reach it.", zh: "只有 `cancelled == 1` 的调用方才会执行到它。" } },
        { id: "b", text: { en: "Exactly 1", zh: "恰好 1 次" }, correct: true, why: { en: "`status = 'CONFIRMED'` lets only one UPDATE match; the others re-check and get 0, then return false early.", zh: "`status = 'CONFIRMED'` 只让一个 UPDATE 匹配；其他重新检查得到 0，提前返回 false。" } },
        { id: "c", text: { en: "0 — they deadlock", zh: "0 次——它们死锁" }, correct: false, why: { en: "Same lock order; no cycle.", zh: "加锁顺序相同；没有环。" } },
      ],
      hints: [{ en: "Look at `if (cancelled == 0) return false;`.", zh: "看 `if (cancelled == 0) return false;`。" }],
      explanation: { en: "Proven by `EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat`.", zh: "由 `EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat` 证明。" },
      refs: ["m04.reg-cancel"],
      testIds: ["EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat"],
    },
    {
      id: "q.m04.lock-interview", category: "database", difficulty: "l5", format: "open", lessonId: "m04-locking-strategies",
      prompt: { en: "Interview: \"Optimistic vs pessimistic locking — which did you use and why?\"", zh: "面试：“乐观锁 vs 悲观锁——你用了哪个？为什么？”" },
      hints: [{ en: "The honest answer: mostly neither — atomic conditional statements.", zh: "诚实的答案：大多两者都不是——而是原子条件语句。" }],
      explanation: { en: "The strongest answer reframes the choice around contention and shows the project's actual usage, including what it does not use.", zh: "最强的回答围绕争用重新定义问题，并展示项目的真实用法，包括没有使用的部分。" },
      rubric: [
        { en: "Defines optimistic (version check, retry) and pessimistic (lock first) correctly", zh: "正确定义乐观锁（版本检查、重试）与悲观锁（先加锁）" },
        { en: "States the project uses atomic conditional UPDATEs by default (reserve, cancel registration, cancel event)", zh: "说明项目默认使用原子条件 UPDATE（预留、取消报名、取消活动）" },
        { en: "Names the one FOR UPDATE use and why (outbox aggregate id)", zh: "说出唯一一处 FOR UPDATE 及原因（outbox 聚合 id）" },
        { en: "Honestly says @Version is not used, and why it would be bad on a hot row", zh: "诚实说明未使用 @Version，以及为何它在热点行上很糟" },
        { en: "Mentions avoiding contention entirely with Redis admission", zh: "提到用 Redis 准入彻底避免争用" },
      ],
      commonMistakes: [
        { en: "Claiming optimistic locking is used because the system 'is fast'", zh: "因为系统“很快”就声称用了乐观锁" },
        { en: "Ignoring that every UPDATE takes a row lock", zh: "忽略每个 UPDATE 都会加行锁" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Honestly, mostly neither in the textbook sense. Our default is an atomic conditional UPDATE that includes the expected state — reserve a seat where seats_taken is below capacity, cancel a registration where status is CONFIRMED. Postgres's row lock plus the WHERE re-check gives us mutual exclusion without retries. We use one pessimistic lock: during cancel, when the domain outbox is on, we SELECT the confirmed registration id FOR UPDATE so the event names exactly the row we cancel. We don't use @Version — on a flash-sale row almost every writer would conflict and retry. And the real answer to contention is upstream: Redis admits users first, so Postgres only sees the winners.\"\n\n**中文要点：** 默认原子条件更新；一处 FOR UPDATE；没有 @Version；用 Redis 规避争用。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 说实话，按教科书意义两者都不是主力。我们的默认方案是包含期望状态的原子条件 UPDATE——座位未满时预留、状态为 CONFIRMED 时取消。PostgreSQL 的行锁加 WHERE 重新检查提供了无需重试的互斥。只有一处悲观锁：启用领域 outbox 时，取消流程用 FOR UPDATE 读取已确认报名的 id，保证事件命名的正是被取消的那一行。我们没用 @Version——在抢票热点行上几乎每个写者都会冲突重试。真正解决争用的是上游：Redis 先准入，PostgreSQL 只看到胜出者。",
      },
      followUps: [
        { en: "When would you choose @Version?", zh: "什么时候你会选择 @Version？" },
        { en: "What deadlock risks does FOR UPDATE introduce?", zh: "FOR UPDATE 会带来哪些死锁风险？" },
      ],
      refs: ["m04.reg-repo-lock", "m04.reg-repo-cancel", "core.repo-try-reserve"],
    },
    {
      id: "q.m04.tx-boundary", category: "spring", difficulty: "l4", format: "txboundary", lessonId: "m04-transactions-in-spring",
      prompt: { en: "In `RegistrationFulfillmentService#fulfill`, which operation runs OUTSIDE the PostgreSQL write transaction?", zh: "在 `RegistrationFulfillmentService#fulfill` 中，哪个操作运行在 PostgreSQL 写事务之外？" },
      options: [
        { id: "a", text: { en: "saveAndFlush of the PENDING registration", zh: "PENDING 报名的 saveAndFlush" }, correct: false, why: { en: "Inside the template.", zh: "在模板内。" } },
        { id: "b", text: { en: "tryReserveSeat", zh: "tryReserveSeat" }, correct: false, why: { en: "Joins the template's transaction (REQUIRED).", zh: "加入模板事务（REQUIRED）。" } },
        { id: "c", text: { en: "seatStore.isAdmitted (Redis SISMEMBER)", zh: "seatStore.isAdmitted（Redis SISMEMBER）" }, correct: true, why: { en: "It runs before execute(...), so no database connection is held during the Redis call.", zh: "它在 execute(...) 之前运行，调用 Redis 时不占用数据库连接。" } },
        { id: "d", text: { en: "domainOutbox.recordConfirmed", zh: "domainOutbox.recordConfirmed" }, correct: false, why: { en: "Inside, so the event commits or rolls back with the transition.", zh: "在内部，事件与状态转换一起提交或回滚。" } },
      ],
      hints: [{ en: "Find the line `transactionTemplate.execute(`.", zh: "找到 `transactionTemplate.execute(` 这一行。" }],
      explanation: { en: "Keep remote calls outside transactions; keep everything that must be atomic inside.", zh: "远程调用放在事务外；必须原子的都放在事务内。" },
      refs: ["core.fulfill"],
    },
    {
      id: "q.m04.tx-saveandflush", category: "spring", difficulty: "intermediate", format: "single", lessonId: "m04-transactions-in-spring",
      prompt: { en: "What is the main reason `fulfill` uses `saveAndFlush` instead of `save`?", zh: "`fulfill` 使用 `saveAndFlush` 而非 `save` 的主要原因是什么？" },
      options: [
        { id: "a", text: { en: "To commit the registration immediately", zh: "为了立即提交报名" }, correct: false, why: { en: "Flush is not commit; the row is still invisible to others.", zh: "flush 不是提交；其他人仍看不到该行。" } },
        { id: "b", text: { en: "To execute the INSERT now, so unique/foreign-key violations are thrown inside the try block before the seat UPDATE", zh: "为了现在就执行 INSERT，让唯一/外键冲突在 try 块内、座位 UPDATE 之前抛出" }, correct: true, why: { en: "Errors surface at the call site, where they are handled.", zh: "错误在调用点暴露，在那里被处理。" } },
        { id: "c", text: { en: "Because save does not work with UUID ids", zh: "因为 save 不支持 UUID 主键" }, correct: false, why: { en: "It does.", zh: "它支持。" } },
      ],
      hints: [{ en: "When would Hibernate otherwise send the INSERT?", zh: "否则 Hibernate 会在什么时候发送 INSERT？" }],
      explanation: { en: "Without the flush, the violation could appear at commit, outside the try, as an unexpected failure.", zh: "如果不 flush，冲突可能在提交时出现在 try 之外，表现为意外失败。" },
      refs: ["core.fulfill"],
    },
    {
      id: "q.m04.tx-requires-new", category: "spring", difficulty: "l5", format: "txboundary", lessonId: "m04-transactions-in-spring",
      prompt: { en: "Hypothetical: `tryReserveSeat` is changed to `@Transactional(propagation = REQUIRES_NEW)`. During `fulfill`, it returns 1, and then the outer transaction fails at commit. What is the state afterwards?", zh: "假设：`tryReserveSeat` 改为 `@Transactional(propagation = REQUIRES_NEW)`。在 `fulfill` 中它返回 1，之后外层事务在提交时失败。之后的状态是什么？" },
      options: [
        { id: "a", text: { en: "Nothing changed: everything rolled back together", zh: "什么都没变：全部一起回滚" }, correct: false, why: { en: "REQUIRES_NEW commits independently.", zh: "REQUIRES_NEW 独立提交。" } },
        { id: "b", text: { en: "seats_taken was incremented and stays incremented, but no registration row exists — a leaked seat", zh: "seats_taken 已自增并保持，但没有报名行——座位泄漏" }, correct: true, why: { en: "The inner transaction committed before the outer one failed.", zh: "内层事务在外层失败前已提交。" } },
        { id: "c", text: { en: "A CONFIRMED registration exists without a seat", zh: "存在一条没有座位的 CONFIRMED 报名" }, correct: false, why: { en: "The registration was in the outer, rolled-back transaction.", zh: "报名在外层已回滚的事务中。" } },
      ],
      hints: [{ en: "REQUIRES_NEW suspends the caller's transaction.", zh: "REQUIRES_NEW 会挂起调用方事务。" }],
      explanation: { en: "With the actual REQUIRED propagation the increment is part of the outer transaction and rolls back with it.", zh: "在实际的 REQUIRED 传播下，自增属于外层事务，会随之回滚。" },
      refs: ["core.repo-try-reserve", "core.fulfill"],
    },
    {
      id: "q.m04.tx-complete", category: "spring", difficulty: "foundation", format: "complete", lessonId: "m04-transactions-in-spring",
      prompt: { en: "Complete the call that makes the TransactionTemplate roll back without throwing: `status.________();`", zh: "补全让 TransactionTemplate 不抛异常即回滚的调用：`status.________();`" },
      code: { lang: "java", code: "confirmed = transactionTemplate.execute(status -> {\n    ...\n    if (groupEventRepository.tryReserveSeat(eventId, now) == 1) { ... return true; }\n    status.________();\n    return false;\n});", caption: { en: "From RegistrationFulfillmentService#fulfill", zh: "摘自 RegistrationFulfillmentService#fulfill" } },
      accepted: ["setRollbackOnly"],
      hints: [{ en: "It marks the transaction status.", zh: "它标记事务状态。" }],
      explanation: { en: "`setRollbackOnly()` marks the transaction; when the callback returns, the template rolls back instead of committing.", zh: "`setRollbackOnly()` 标记事务；回调返回时，模板回滚而不是提交。" },
      refs: ["core.fulfill"],
    },
    {
      id: "q.m04.tx-interview", category: "spring", difficulty: "l5", format: "open", lessonId: "m04-transactions-in-spring",
      prompt: { en: "Interview: \"Walk me through the transaction boundaries in your fulfillment code. What happens on a duplicate?\"", zh: "面试：“带我过一遍你履约代码中的事务边界。遇到重复时会发生什么？”" },
      hints: [{ en: "Outside → inside → after rollback → new transaction.", zh: "事务外 → 事务内 → 回滚后 → 新事务。" }],
      explanation: { en: "A strong answer is precise about where the transaction starts and ends and what state the database is in at each step.", zh: "好的回答要精确说明事务何时开始、何时结束，以及每一步数据库处于什么状态。" },
      rubric: [
        { en: "Pre-checks (active row, Redis isAdmitted) outside the transaction", zh: "前置检查（活跃行、Redis isAdmitted）在事务外" },
        { en: "saveAndFlush → conditional UPDATE (joins via REQUIRED) → confirm via dirty checking, one commit", zh: "saveAndFlush → 条件 UPDATE（通过 REQUIRED 加入）→ 通过脏检查确认，一次提交" },
        { en: "0 rows → setRollbackOnly, PENDING row disappears, diagnosis read afterwards", zh: "0 行 → setRollbackOnly，PENDING 行消失，之后诊断读取" },
        { en: "Duplicate → unique violation → template already rolled back → new transaction reads the winner → ALREADY_ACTIVE", zh: "重复 → 唯一约束冲突 → 模板已回滚 → 新事务读到胜者 → ALREADY_ACTIVE" },
        { en: "Flush vs commit distinction; aborted transactions are never reused", zh: "区分 flush 与 commit；已中止的事务绝不复用" },
      ],
      commonMistakes: [
        { en: "Saying saveAndFlush commits", zh: "说 saveAndFlush 会提交" },
        { en: "Querying inside the failed transaction after catching the exception", zh: "捕获异常后在失败的事务内继续查询" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Two checks run outside any transaction: is there already an active registration, and is the user still admitted in Redis. Then one TransactionTemplate transaction: saveAndFlush inserts a PENDING row immediately, so constraint errors surface right there; tryReserveSeat joins the same transaction because it's REQUIRED; on one row we call confirm, which Hibernate flushes as an UPDATE at commit. On zero rows we call setRollbackOnly and the PENDING row vanishes. For a duplicate, the second insert waits on the partial unique index and then fails; the template has already rolled back when we catch DataIntegrityViolationException, so we open a fresh transaction, see the winner's committed row, and return ALREADY_ACTIVE — the consumer just acknowledges.\"\n\n**中文要点：** 事务外两项检查；事务内插入—条件更新—确认；0 行回滚；重复冲突后新事务读取胜者。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 两项检查在事务外执行：是否已有活跃报名、用户是否仍在 Redis 中被准入。然后是一个 TransactionTemplate 事务：saveAndFlush 立即插入 PENDING 行，让约束错误当场暴露；tryReserveSeat 因为是 REQUIRED 而加入同一事务；返回 1 行时调用 confirm，Hibernate 在提交时把它 flush 成 UPDATE。返回 0 行时 setRollbackOnly，PENDING 行消失。遇到重复时，第二个插入在部分唯一索引上等待后失败；捕获 DataIntegrityViolationException 时模板已经回滚，于是我们开新事务、看到胜者已提交的行、返回 ALREADY_ACTIVE——消费者只需确认。",
      },
      followUps: [
        { en: "Why not just put @Transactional on fulfill?", zh: "为什么不直接在 fulfill 上加 @Transactional？" },
        { en: "Where is the outbox row written, and why there?", zh: "outbox 行在哪里写入？为什么在那里？" },
      ],
      refs: ["core.fulfill", "m04.fulfill-ctor"],
      testIds: ["GroupEventRegistrationConcurrencyTests#duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing"],
    },
    {
      id: "q.m04.flyway-edit-applied", category: "database", difficulty: "foundation", format: "single", lessonId: "m04-flyway-migrations",
      prompt: { en: "V3 is deployed everywhere. You find a typo in its index name. What is the correct fix?", zh: "V3 已在所有环境部署。你发现其中索引名有拼写错误。正确的修复方式是什么？" },
      options: [
        { id: "a", text: { en: "Edit V3 and redeploy", zh: "修改 V3 后重新部署" }, correct: false, why: { en: "Checksum mismatch; environments diverge.", zh: "校验和不匹配；各环境分叉。" } },
        { id: "b", text: { en: "Add a new migration (e.g. V6__rename_index.sql) with ALTER INDEX ... RENAME", zh: "新增迁移（例如 V6__rename_index.sql），执行 ALTER INDEX ... RENAME" }, correct: true, why: { en: "Fix forward; history stays immutable.", zh: "向前修复；历史保持不变。" } },
        { id: "c", text: { en: "Switch ddl-auto to update", zh: "把 ddl-auto 改为 update" }, correct: false, why: { en: "Hibernate does not manage indexes this way; validate is deliberate.", zh: "Hibernate 不会这样管理索引；validate 是刻意的选择。" } },
      ],
      hints: [{ en: "flyway_schema_history stores checksums.", zh: "flyway_schema_history 存储了校验和。" }],
      explanation: { en: "Applied migrations are immutable; every change is a new version.", zh: "已执行的迁移不可变；每次变更都是一个新版本。" },
      refs: ["m04.yaml-jpa-flyway"],
    },
    {
      id: "q.m04.flyway-trigger-predict", category: "database", difficulty: "intermediate", format: "predict", lessonId: "m04-flyway-migrations",
      prompt: { en: "A fulfillment commits `tryReserveSeat` (seats_taken 3 → 4) on an event with revision 5. What is the revision afterwards, and is a cache_invalidation_outbox row written?", zh: "一次履约在 revision 为 5 的活动上提交了 `tryReserveSeat`（seats_taken 3 → 4）。之后 revision 是多少？会写入 cache_invalidation_outbox 行吗？" },
      options: [
        { id: "a", text: { en: "6, and one outbox row", zh: "6，并写入一条 outbox 行" }, correct: false, why: { en: "seats_taken and updated_at are excluded from the comparison.", zh: "seats_taken 和 updated_at 被排除在比较之外。" } },
        { id: "b", text: { en: "5, and no outbox row", zh: "5，不写 outbox 行" }, correct: true, why: { en: "The tuple of metadata columns is not distinct, so NEW.revision := OLD.revision, and the AFTER trigger only inserts when the revision changed.", zh: "元数据列元组没有变化，所以 NEW.revision := OLD.revision，AFTER 触发器只在 revision 变化时插入。" } },
        { id: "c", text: { en: "5, but one outbox row", zh: "5，但写入一条 outbox 行" }, correct: false, why: { en: "`NEW.revision <> OLD.revision` is false.", zh: "`NEW.revision <> OLD.revision` 为假。" } },
      ],
      hints: [{ en: "Which columns are in the IS DISTINCT FROM tuple?", zh: "IS DISTINCT FROM 元组中有哪些列？" }],
      explanation: { en: "Every registration changes seats_taken; advancing the revision on each would flood cache invalidations. The seat count is cached separately and briefly (Module 08).", zh: "每次报名都会改 seats_taken；如果每次都推进 revision，会让缓存失效泛滥。座位数单独、短暂地缓存（模块 08）。" },
      refs: ["m04.v4-revision-trigger"],
      testIds: ["EventRevisionTriggerTests#seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows"],
    },
    {
      id: "q.m04.flyway-backfill-order", category: "database", difficulty: "intermediate", format: "order", lessonId: "m04-flyway-migrations",
      prompt: { en: "Order the steps V2 uses to add NOT NULL registration-window columns to a table that may already contain events.", zh: "排列 V2 给可能已有活动数据的表添加 NOT NULL 报名窗口列的步骤。" },
      orderItems: [
        { en: "ADD COLUMN registration_opens_at / closes_at (nullable)", zh: "ADD COLUMN registration_opens_at / closes_at（可空）" },
        { en: "UPDATE existing rows: opens = created_at, closes = starts_at", zh: "UPDATE 已有行：opens = created_at，closes = starts_at" },
        { en: "ALTER COLUMN ... SET NOT NULL", zh: "ALTER COLUMN ... SET NOT NULL" },
        { en: "ADD CONSTRAINT chk_group_events_registration_window", zh: "ADD CONSTRAINT chk_group_events_registration_window" },
      ],
      hints: [{ en: "You cannot set NOT NULL while rows hold NULL.", zh: "表中还有 NULL 时无法设置 NOT NULL。" }],
      explanation: { en: "Add, backfill, tighten: the standard safe pattern for schema changes on existing data.", zh: "添加、回填、收紧：对已有数据做表结构变更的标准安全模式。" },
      refs: ["m04.v2-registrations"],
    },
    {
      id: "q.m04.dbfirst-evolution", category: "project", difficulty: "intermediate", format: "order", lessonId: "m04-database-first-registration",
      prompt: { en: "Order the stages of the registration design as they appear in git history.", zh: "按 git 历史中的出现顺序排列报名设计的各个阶段。" },
      orderItems: [
        { en: "Database-first synchronous join: INSERT PENDING + tryReserveSeat in one transaction (268d12c–f5198ea)", zh: "数据库优先同步报名：一个事务中 INSERT PENDING + tryReserveSeat（268d12c–f5198ea）" },
        { en: "Redis Lua gate in front of the synchronous Postgres write, release on refusal (627b20d–d5515c8)", zh: "同步 Postgres 写入前的 Redis Lua 闸门，拒绝时释放（627b20d–d5515c8）" },
        { en: "XADD in the script, stream consumer and poller, 202 QUEUED (b6426ed–42bedf7)", zh: "脚本中 XADD，Stream 消费者与轮询器，202 QUEUED（b6426ed–42bedf7）" },
        { en: "Eligibility in Lua, pending recovery, FAILED records, atomic compensate+ack (3b7cd96)", zh: "资格检查入 Lua、pending 恢复、FAILED 记录、原子补偿并确认（3b7cd96）" },
      ],
      hints: [{ en: "Synchronous → gate → async → reliable.", zh: "同步 → 闸门 → 异步 → 可靠。" }],
      explanation: { en: "Each stage kept the previous stage's guarantees and added throughput or reliability.", zh: "每个阶段都保留了前一阶段的保证，并增加了吞吐或可靠性。" },
    },
    {
      id: "q.m04.dbfirst-real-guarantee", category: "database", difficulty: "intermediate", format: "single", lessonId: "m04-database-first-registration",
      prompt: { en: "In the database-first `join` (f5198ea), the method first calls `findByEventIdAndParticipantSubjectAndStatusIn`. What role does that call play?", zh: "在数据库优先的 `join`（f5198ea）中，方法首先调用 `findByEventIdAndParticipantSubjectAndStatusIn`。这次调用起什么作用？" },
      options: [
        { id: "a", text: { en: "It is the guarantee against duplicates", zh: "它是防重复的保证" }, correct: false, why: { en: "Two concurrent requests can both miss it.", zh: "两个并发请求可能都没查到。" } },
        { id: "b", text: { en: "A fast idempotent path; the partial unique index + DataIntegrityViolationException handling is the real guarantee", zh: "快速幂等路径；真正的保证是部分唯一索引 + DataIntegrityViolationException 处理" }, correct: true, why: { en: "Check-then-insert races; the index does not.", zh: "先查再插会竞态；索引不会。" } },
        { id: "c", text: { en: "It locks the row", zh: "它锁住了行" }, correct: false, why: { en: "A plain SELECT takes no lock.", zh: "普通 SELECT 不加锁。" } },
      ],
      hints: [{ en: "What happens when 20 threads call it at the same time?", zh: "20 个线程同时调用时会怎样？" }],
      explanation: { en: "The historical test with 20 concurrent joins of one user asserted 1 created + 19 existing: several of those 19 went through the catch path.", zh: "历史测试中同一用户 20 次并发报名断言 1 次创建 + 19 次已存在：这 19 次中有若干次走的是 catch 路径。" },
    },
    {
      id: "q.m04.dbfirst-limits", category: "system-design", difficulty: "l4", format: "multi", lessonId: "m04-database-first-registration",
      prompt: { en: "Which statements describe real limitations of the database-first design under a burst? (Select all.)", zh: "哪些说法描述了数据库优先设计在突发流量下的真实局限？（多选）" },
      options: [
        { id: "a", text: { en: "It could oversell under concurrency", zh: "在并发下可能超卖" }, correct: false, why: { en: "The conditional UPDATE and CHECK prevented that; its tests proved capacity was respected.", zh: "条件更新和 CHECK 防止了超卖；测试证明容量被遵守。" } },
        { id: "b", text: { en: "Every request, including doomed ones, held a pooled connection and queued on one row lock", zh: "每个请求（包括注定失败的）都占用连接池连接并在同一行锁上排队" }, correct: true, why: { en: "The hot-row bottleneck.", zh: "热点行瓶颈。" } },
        { id: "c", text: { en: "Each refusal still cost an INSERT plus a rollback", zh: "每次拒绝仍要付出一次 INSERT 加一次回滚" }, correct: true, why: { en: "PENDING is inserted before the seat check.", zh: "PENDING 在座位检查之前插入。" } },
        { id: "d", text: { en: "A database outage failed the HTTP request with no queue to absorb it", zh: "数据库故障会让 HTTP 请求失败，没有队列吸收" }, correct: true, why: { en: "Synchronous design.", zh: "同步设计。" } },
      ],
      hints: [{ en: "Correctness was fine; think about resources and availability.", zh: "正确性没问题；想想资源与可用性。" }],
      explanation: { en: "The evolution was about contention, latency and availability — never about correctness.", zh: "演进是为了争用、延迟和可用性——从来不是为了正确性。" },
    },
    {
      id: "q.m04.dbfirst-interview", category: "project", difficulty: "l5", format: "open", lessonId: "m04-database-first-registration",
      prompt: { en: "Interview: \"Your first version was just a Postgres transaction. Why didn't you keep it?\"", zh: "面试：“你的第一版只是一个 Postgres 事务。为什么没有保留它？”" },
      hints: [{ en: "Defend the first version's correctness before explaining its limits.", zh: "先为第一版的正确性辩护，再解释它的局限。" }],
      explanation: { en: "A strong answer shows you understand both designs and that the change was a deliberate trade-off.", zh: "好的回答表明你理解两种设计，并且这次改变是一个有意识的权衡。" },
      rubric: [
        { en: "Describes the original transaction precisely (PENDING insert, conditional UPDATE, confirm/rollback, unique index)", zh: "准确描述原始事务（插入 PENDING、条件更新、确认/回滚、唯一索引）" },
        { en: "States it was correct and how that was tested (200-thread latch test)", zh: "说明它是正确的以及如何测试（200 线程 latch 测试）" },
        { en: "Names the limit: one hot row, connection pool, latency under burst, refusals cost writes, no buffering of outages", zh: "指出局限：单一热点行、连接池、突发下的延迟、拒绝也有写入成本、无法缓冲故障" },
        { en: "Explains the staged evolution and the crash window of the intermediate design", zh: "解释分阶段演进以及中间设计的崩溃窗口" },
        { en: "Notes the same transaction still runs in fulfill: Postgres remains the authority", zh: "指出同一事务仍在 fulfill 中运行：Postgres 仍是权威" },
      ],
      commonMistakes: [
        { en: "Saying the first version was buggy or oversold", zh: "说第一版有 bug 或会超卖" },
        { en: "Claiming specific throughput numbers for the old version (none were recorded)", zh: "给出旧版本的具体吞吐数字（并没有记录）" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The first version was correct: one transaction inserted a PENDING row, ran a conditional UPDATE on seats_taken and confirmed or rolled back, and a partial unique index caught concurrent duplicates. Our 200-thread tests proved it never exceeded capacity. What it couldn't do well was a burst: every request, even the ones that would be refused, held a connection and queued on the same row lock, and each refusal still cost an insert and a rollback. So we added a Redis Lua admission gate. The first gate version still wrote Postgres synchronously and released the Redis seat on failure, which had a crash window, so we moved to writing a stream entry inside the same script and fulfilling asynchronously. The original transaction is still there, in RegistrationFulfillmentService.fulfill — Postgres is still the final authority. I don't have recorded numbers for the old version; our lab measured the current one.\"\n\n**中文要点：** 先肯定正确性与测试，再讲热点行与资源局限，最后讲演进与仍保留的事务；不编造旧版本数据。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 第一版是正确的：一个事务插入 PENDING 行，对 seats_taken 执行条件更新，然后确认或回滚，部分唯一索引拦住并发重复。200 线程测试证明它从未超过容量。它不擅长的是突发：每个请求（包括会被拒绝的）都占着连接、在同一行锁上排队，每次拒绝还要付出插入和回滚的代价。所以我们加了 Redis Lua 准入闸门。第一个闸门版本仍同步写 Postgres、失败时释放 Redis 座位，存在崩溃窗口，于是改为在同一脚本中写 Stream 消息并异步履约。原始事务仍在 RegistrationFulfillmentService.fulfill 中——Postgres 仍是最终权威。旧版本没有录制的性能数据；实验测的是当前版本。",
      },
      followUps: [
        { en: "What was the crash window in the intermediate Redis-gate version?", zh: "中间的 Redis 闸门版本有什么崩溃窗口？" },
        { en: "Would you ever go back to synchronous for a small event?", zh: "对于小型活动，你会回到同步方案吗？" },
      ],
      refs: ["core.fulfill", "core.repo-try-reserve"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m04.partial-unique", topic: "database", front: { en: "What does `idx_event_registrations` enforce?", zh: "`idx_event_registrations` 强制什么？" }, back: { en: "At most one row per (event_id, participant_subject) whose status is CONFIRMED, PENDING, WAITLISTED or REVIEW. CANCELLED/FAILED rows are not indexed, so history is kept and re-registration works.", zh: "每个 (event_id, participant_subject) 最多一行状态为 CONFIRMED、PENDING、WAITLISTED 或 REVIEW 的记录。CANCELLED/FAILED 不进索引，所以能保留历史并允许再次报名。" }, ref: "m04.v2-registrations", terms: ["partial unique index"] },
    { id: "fc.m04.conditional-update", topic: "database", front: { en: "What does `tryReserveSeat` return, and what does each value mean?", zh: "`tryReserveSeat` 返回什么？每个值代表什么？" }, back: { en: "An int row count: 1 = seat reserved (open, not full, inside window); 0 = refused for some reason (diagnosed afterwards).", zh: "int 行数：1 = 已预留（开放、未满、在窗口内）；0 = 因某种原因被拒（事后诊断）。" }, ref: "core.repo-try-reserve" },
    { id: "fc.m04.read-committed", topic: "database", front: { en: "READ COMMITTED: what happens when an UPDATE waits for a row lock?", zh: "READ COMMITTED：UPDATE 等待行锁时会发生什么？" }, back: { en: "After the holder commits, the WHERE clause is re-evaluated on the newly committed row version; the update proceeds only if it still matches.", zh: "持有者提交后，WHERE 子句基于新提交的行版本重新评估；仍匹配才继续更新。" } },
    { id: "fc.m04.saveandflush", topic: "spring", front: { en: "saveAndFlush vs save — and is flush a commit?", zh: "saveAndFlush 与 save 的区别——flush 是提交吗？" }, back: { en: "saveAndFlush sends the SQL now (errors surface at the call site); save may defer it to flush/commit. Flush is NOT commit: the row is invisible to others until commit.", zh: "saveAndFlush 立刻发送 SQL（错误在调用点暴露）；save 可能推迟到 flush/提交。flush 不是提交：提交前其他人看不到这行。" }, ref: "core.fulfill" },
    { id: "fc.m04.setrollbackonly", topic: "spring", front: { en: "What does `status.setRollbackOnly()` do inside TransactionTemplate.execute?", zh: "在 TransactionTemplate.execute 中 `status.setRollbackOnly()` 做什么？" }, back: { en: "Marks the transaction so the template rolls back instead of committing when the callback returns — no exception needed.", zh: "标记事务，使模板在回调返回时回滚而不是提交——无需抛异常。" }, ref: "core.fulfill" },
    { id: "fc.m04.propagation", topic: "spring", front: { en: "REQUIRED vs REQUIRES_NEW?", zh: "REQUIRED 与 REQUIRES_NEW？" }, back: { en: "REQUIRED joins an existing transaction (or starts one). REQUIRES_NEW suspends the caller's and commits independently — dangerous for steps that must roll back together.", zh: "REQUIRED 加入已有事务（或新开一个）。REQUIRES_NEW 挂起调用方事务并独立提交——对必须一起回滚的步骤很危险。" } },
    { id: "fc.m04.seats-not-updatable", topic: "database", front: { en: "Why is GroupEvent.seatsTaken `insertable = false, updatable = false`?", zh: "为什么 GroupEvent.seatsTaken 是 `insertable = false, updatable = false`？" }, back: { en: "So JPA never writes it; only the atomic native UPDATEs change it, and a stale entity cannot overwrite the counter.", zh: "这样 JPA 永远不写它；只有原子的原生 UPDATE 能修改，过期实体无法覆盖计数器。" }, ref: "m04.group-event-columns" },
    { id: "fc.m04.flyway-immutable", topic: "database", front: { en: "Can you edit an applied Flyway migration?", zh: "能修改已执行的 Flyway 迁移吗？" }, back: { en: "No. Its checksum is in flyway_schema_history; fix forward with a new version.", zh: "不能。它的校验和存在 flyway_schema_history 中；用新版本向前修复。" }, ref: "m04.yaml-jpa-flyway" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m04-partial-unique-index", en: "Partial unique index", zh: "部分唯一索引", definition: { en: "A UNIQUE index with a WHERE clause: uniqueness applies only to rows matching the predicate.", zh: "带 WHERE 子句的唯一索引：唯一性只作用于满足谓词的行。" }, projectExample: { en: "`idx_event_registrations ... WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`.", zh: "`idx_event_registrations ... WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`。" }, lessonIds: ["m04-modeling-constraints-indexes", "m04-database-first-registration"] },
    { id: "g.m04-check-constraint", en: "CHECK constraint", zh: "CHECK 约束", definition: { en: "A boolean condition the database verifies on every INSERT/UPDATE of a row.", zh: "数据库在每次 INSERT/UPDATE 一行时校验的布尔条件。" }, projectExample: { en: "`chk_group_events_seats_taken CHECK (seats_taken >= 0 AND seats_taken <= capacity)`.", zh: "`chk_group_events_seats_taken CHECK (seats_taken >= 0 AND seats_taken <= capacity)`。" }, lessonIds: ["m04-modeling-constraints-indexes"] },
    { id: "g.m04-mvcc", en: "MVCC (multi-version concurrency control)", zh: "MVCC（多版本并发控制）", definition: { en: "Writes create new row versions; readers see a consistent snapshot without blocking writers.", zh: "写入创建新的行版本；读者看到一致的快照，且不阻塞写者。" }, projectExample: { en: "Event page reads are not blocked by a fulfillment transaction updating seats_taken.", zh: "活动页面的读取不会被正在更新 seats_taken 的履约事务阻塞。" }, pronunciation: "em-vee-see-see", lessonIds: ["m04-acid-mvcc-isolation"] },
    { id: "g.m04-read-committed", en: "READ COMMITTED", zh: "读已提交（READ COMMITTED）", definition: { en: "PostgreSQL's default isolation level: each statement sees data committed before it began; an UPDATE that waited for a row lock re-checks its WHERE.", zh: "PostgreSQL 的默认隔离级别：每条语句看到其开始前已提交的数据；等待过行锁的 UPDATE 会重新检查 WHERE。" }, projectExample: { en: "Never overridden in activity-service; the conditional UPDATEs rely on it.", zh: "activity-service 从未覆盖；条件更新依赖它。" }, lessonIds: ["m04-acid-mvcc-isolation", "m04-read-then-update"] },
    { id: "g.m04-conditional-update", en: "Conditional update", zh: "条件更新", definition: { en: "An UPDATE whose WHERE encodes the expected current state, so check and write are one atomic statement; the row count is the answer.", zh: "WHERE 中编码了期望当前状态的 UPDATE，检查和写入是一条原子语句；行数就是答案。" }, projectExample: { en: "`tryReserveSeat`, `tryReleaseSeat`, `tryCancelRegistration`, `tryCancelEvent`.", zh: "`tryReserveSeat`、`tryReleaseSeat`、`tryCancelRegistration`、`tryCancelEvent`。" }, lessonIds: ["m04-read-then-update", "m04-locking-strategies"] },
    { id: "g.m04-persistence-context", en: "Persistence context", zh: "持久化上下文", definition: { en: "JPA's per-transaction set of managed entities (first-level cache); changes to managed entities are written at flush by dirty checking.", zh: "JPA 每个事务中托管实体的集合（一级缓存）；托管实体的修改在 flush 时通过脏检查写出。" }, projectExample: { en: "`registration.confirm(now)` in fulfill is persisted without a save call.", zh: "fulfill 中的 `registration.confirm(now)` 无需调用 save 即被持久化。" }, lessonIds: ["m04-transactions-in-spring"] },
    { id: "g.m04-propagation", en: "Transaction propagation", zh: "事务传播行为", definition: { en: "How a transactional method behaves when called inside an existing transaction (REQUIRED joins, REQUIRES_NEW suspends and starts a new one, ...).", zh: "事务方法在已有事务中被调用时的行为（REQUIRED 加入，REQUIRES_NEW 挂起并新开，……）。" }, projectExample: { en: "Repository `@Transactional` methods join the TransactionTemplate's transaction (REQUIRED).", zh: "仓库的 `@Transactional` 方法加入 TransactionTemplate 的事务（REQUIRED）。" }, lessonIds: ["m04-transactions-in-spring"] },
    { id: "g.m04-flyway", en: "Flyway migration", zh: "Flyway 迁移", definition: { en: "A versioned SQL file applied once, in order, and recorded with a checksum in flyway_schema_history.", zh: "按版本顺序只执行一次的 SQL 文件，并连同校验和记录在 flyway_schema_history 中。" }, projectExample: { en: "V1–V5 in activity-service/src/main/resources/db/migration.", zh: "activity-service/src/main/resources/db/migration 下的 V1–V5。" }, lessonIds: ["m04-flyway-migrations"] },
  ],
}

export default bundle
