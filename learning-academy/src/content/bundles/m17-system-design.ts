import type { ContentBundle } from "../schema"

/**
 * Module 17 — System Design and Interview Preparation.
 * The Event Booking System is derived step by step (questions before answers), grounded in what
 * activity-service really does, then transferred to seven neighbouring problems.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m17-requirements-estimation
    {
      id: "m17-requirements-estimation",
      moduleId: "m17",
      order: 10,
      title: { en: "Requirements clarification and back-of-the-envelope estimation", zh: "需求澄清与粗略估算" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m00-registration-problem"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "The interviewer says: **\"Design a system where users register for group events with limited seats.\"** and stops talking. Candidates who start drawing boxes immediately usually design the wrong system. What do you ask in the first five minutes, and which numbers do you compute before choosing any technology?",
        zh: "面试官说：**“设计一个用户报名名额有限的团体活动的系统。”**然后就不说话了。马上开始画框的候选人通常会设计错系统。前五分钟你问什么？选择任何技术之前，你要先算哪些数字？",
      },
      solution: {
        en: "**Step 1 — Clarify the functional scope (ask, then write down).**\n- *Who* creates events? (Here: admins only, role `event-admin`.) *Who* registers? (Signed-in users.)\n- *What is a seat?* Interchangeable (a count) or specific (seat 14B)? (Here: a count.)\n- *One seat per user?* (Yes: one active registration per user and event.)\n- *Cancel?* (Yes, by the user; the seat returns.) *Waitlist?* (Status exists, no producer yet.)\n- *Registration window?* (Opens/closes timestamps; opens inclusive, closes exclusive.)\n- *Payment?* (No — this changes the design a lot; see transfer exercises.)\n- *What must the user see right after pressing Join?* (A fast answer; final confirmation may follow.)\n\n**Step 2 — Non-functional requirements, ranked.**\n1. **Correctness**: never oversell, never two active registrations for one user — *hard invariants*.\n2. **Availability under bursts**: a sell-out is the normal peak, not an anomaly.\n3. **Latency**: Join answers in well under a second; confirmation within seconds.\n4. **Durability**: an accepted registration is never silently lost.\n5. **Read scalability**: event pages are read far more than written.\n6. **Privacy**: no user identity in public reads, metrics or logs.\n\n**Step 3 — Estimate** *[hypothetical numbers — state your assumptions aloud]*:\n- 1 M monthly users, 10 000 events/month, average capacity 50 → 500 000 seats/month ≈ 0.2 registrations/s on average — trivial.\n- **The peak is what matters**: a popular event of 500 seats with 20 000 people pressing Join in the first 10 s → **2 000 join requests/s** at one event, **one hot row**.\n- Reads: 100× writes during the peak (people refreshing) → ~200 000 reads in that window; the event page must come from a cache.\n- Storage: a registration row ≈ 200 B → 500 000/month ≈ 100 MB/month — storage is not the problem.\n- Fulfilment: if one consumer confirms ~10/s (this project's poll-1-s / batch-10 design), 500 seats take ~50 s; to confirm within 10 s you need ~5 consumers or bigger batches.\n\n**Conclusion before any box is drawn:** the problem is *contention on one counter during a burst*, not volume. That points to an atomic admission step in memory, asynchronous durable fulfilment, idempotency everywhere, and cached reads.",
        zh: "**第 1 步——澄清功能范围（先问，再写下来）。**\n- *谁*创建活动？（这里：只有管理员，角色 `event-admin`。）*谁*报名？（已登录用户。）\n- *座位是什么？* 可互换（一个计数）还是具体的（14B 号座）？（这里：一个计数。）\n- *每人一个座位？*（是：每个用户每个活动只有一条活跃报名。）\n- *能取消吗？*（能，由用户取消；座位归还。）*有候补吗？*（有状态值，但还没有生产者。）\n- *报名窗口？*（开放/截止时间戳；开放时间包含，截止时间不包含。）\n- *需要支付吗？*（不需要——这会大幅改变设计；见迁移练习。）\n- *用户点击 Join 后立刻看到什么？*（快速答复；最终确认可以随后到达。）\n\n**第 2 步——非功能需求，按优先级排序。**\n1. **正确性**：绝不超卖，同一用户绝不出现两条活跃报名——*硬不变量*。\n2. **突发下的可用性**：售罄是正常峰值，不是异常。\n3. **延迟**：Join 在远低于一秒内答复；确认在几秒内完成。\n4. **持久性**：被接受的报名绝不会悄悄丢失。\n5. **读扩展性**：活动页面的读远多于写。\n6. **隐私**：公开读取、指标、日志中不出现用户身份。\n\n**第 3 步——估算** *[假设数字——大声说出你的假设]*：\n- 每月 100 万用户、1 万个活动、平均容量 50 → 每月 50 万个座位 ≈ 平均每秒 0.2 次报名——微不足道。\n- **关键是峰值**：一个 500 座的热门活动，前 10 秒有 2 万人点击 Join → 单个活动**每秒 2 000 次报名请求**，**一个热点行**。\n- 读取：峰值期间是写的 100 倍（大家都在刷新）→ 该窗口约 20 万次读取；活动页面必须来自缓存。\n- 存储：一条报名记录约 200 B → 每月 50 万条 ≈ 100 MB——存储不是问题。\n- 履约：如果一个消费者每秒确认约 10 个（本项目每秒轮询一次 / 每批 10 条的设计），500 个座位需要约 50 秒；要在 10 秒内确认，需要约 5 个消费者或更大的批量。\n\n**画任何框之前的结论：** 问题是*突发期间对单个计数器的争用*，而不是数据量。这指向：内存中的原子准入步骤、异步持久化履约、处处幂等，以及缓存读取。",
      },
      extraCode: [
        { lang: "text", generic: true, caption: { en: "Estimation sheet (hypothetical assumptions)", zh: "估算表（假设）" }, code: `peak joins      = 20,000 people / 10 s           = 2,000 req/s on ONE event
seats           = 500                             -> 19,500 correct "FULL" answers
reads at peak   = ~100x writes                    -> cache the event page
row size        = ~200 B  x 500k/month           = ~100 MB/month
fulfilment      = 10 confirmations/s per consumer -> 500 seats ~ 50 s (1 consumer)` },
      ],
      recall: [
        { prompt: { en: "Why is average throughput the wrong number for this system?", zh: "为什么平均吞吐量对这个系统来说是错误的数字？" }, answer: { en: "Because load arrives in bursts on one event: 0.2 registrations/s on average but thousands per second on one hot counter at opening time. Design for the peak contention.", zh: "因为负载以突发形式集中在一个活动上：平均每秒 0.2 次，但开放瞬间单个热点计数器上每秒数千次。要为峰值争用而设计。" } },
        { prompt: { en: "Name three clarifying questions that change the design most.", zh: "说出三个最能改变设计的澄清问题。" }, answer: { en: "Interchangeable vs specific seats; payment or not (holds with expiry); one seat per user or quantities; plus whether an asynchronous confirmation is acceptable.", zh: "座位可互换还是具体的；是否需要支付（带过期的占座）；每人一个座位还是可买多张；以及是否接受异步确认。" } },
      ],
      quizIds: ["q.m17.estimate-peak", "q.m17.nfr-rank"],
      summary: {
        keyPoints: [
          { en: "Clarify scope first: seat model, one-per-user, cancel, window, payment, expected UX.", zh: "先澄清范围：座位模型、每人一个、取消、窗口、支付、预期体验。" },
          { en: "Rank NFRs: correctness invariants above latency.", zh: "给非功能需求排序：正确性不变量高于延迟。" },
          { en: "Estimate the burst on one key, not the monthly average.", zh: "估算单个 key 上的突发，而不是月平均值。" },
        ],
        misconceptions: [
          { en: "\"Big system = sharding first.\" — Here the data is small; the hard part is one hot row.", zh: "“大系统 = 先分片。”——这里数据量很小；难点是一个热点行。" },
        ],
      },
      glossary: ["g.m17-nfr", "g.m17-hot-key"],
    },

    // ------------------------------------------------------------------ m17-event-booking-design (core)
    {
      id: "m17-event-booking-design",
      moduleId: "m17",
      order: 20,
      title: { en: "Designing the Event Booking System step by step", zh: "一步步设计活动预订系统" },
      depth: "core",
      estMinutes: 90,
      prereqs: ["m17-requirements-estimation", "m05-lua-admission", "m07-fulfillment-transaction"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "From the requirements: 500 seats, 2 000 joins per second at opening, never oversell, one active registration per user, fast answer, durable result, cancellable. **Derive** the API, the data model, the high-level and low-level design — answering each question yourself before reading the answer below it.",
        zh: "根据需求：500 个座位，开放时每秒 2 000 次报名，绝不超卖，每个用户一条活跃报名，快速答复，结果持久，可取消。**推导**出 API、数据模型、高层设计和底层设计——先自己回答每个问题，再看下面的答案。",
      },
      prerequisiteKnowledge: {
        en: "Check-then-act races and conditional UPDATE (Module 04), Redis Lua atomicity (Module 05), streams and consumer groups (Module 06), idempotency and compensation (Module 07), caching (Module 08).",
        zh: "检查再执行竞态与条件 UPDATE（模块 04）、Redis Lua 原子性（模块 05）、Stream 与消费者组（模块 06）、幂等与补偿（模块 07）、缓存（模块 08）。",
      },
      naive: {
        explanation: {
          en: "**Q1: What is the simplest design?** One service, one database: `SELECT seats_taken FROM events …; if (seats_taken < capacity) { INSERT registration; UPDATE events SET seats_taken = seats_taken + 1 }`.\n\n**Q2: What breaks at 2 000 joins/s?** Two problems. Correctness: read-then-write lets two transactions see the last seat (check-then-act). Capacity: even with a correct conditional UPDATE, every join takes a row lock on the **same** event row and holds a pooled connection while waiting — the hot row and the pool become the bottleneck, and 19 500 of those requests were going to be told \"full\" anyway.",
          zh: "**Q1：最简单的设计是什么？** 一个服务、一个数据库：`SELECT seats_taken FROM events …; if (seats_taken < capacity) { INSERT registration; UPDATE events SET seats_taken = seats_taken + 1 }`。\n\n**Q2：每秒 2 000 次报名时什么会坏？** 两个问题。正确性：先读后写会让两个事务都看到最后一个座位（检查再执行）。容量：即使用正确的条件 UPDATE，每次报名都要锁**同一**活动行，并在等待时占用池中的连接——热点行和连接池成为瓶颈，而这些请求中有 19 500 个本来就会被告知“满员”。",
        },
        code: {
          lang: "sql", generic: true, caption: { en: "Naive: read, decide, write", zh: "朴素做法：读、判断、写" },
          code: `-- NOT project code
SELECT seats_taken, capacity FROM group_events WHERE id = :id;      -- both see 499 / 500
-- (application decides "a seat is left")
INSERT INTO event_registrations (...) VALUES (...);
UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = :id; -- 501 / 500`,
        },
      },
      failure: {
        explanation: {
          en: "Under a burst the naive design either oversells (check-then-act) or, once fixed with a conditional UPDATE, serialises thousands of requests on one row lock: latency explodes, connections run out, and reads of the event page (which share the pool) start failing too.",
          zh: "在突发下，朴素设计要么超卖（检查再执行），要么在用条件 UPDATE 修好之后，把成千上万个请求串行化在一个行锁上：延迟暴涨、连接耗尽，连共享连接池的活动页面读取也开始失败。",
        },
        playgroundId: "a-db-concurrency",
      },
      solution: {
        en: "**Q3: Where should the seat decision happen so that it is atomic *and* fast?** In memory, in one indivisible step. **A:** a Redis Lua script (`admit-group-event.lua`) checks duplicate → event meta/status/window → counter, and only then runs `DECR`, `SADD` and `XADD`. Redis runs the script as one unit: no race, no lock. Rejections write nothing.\n\n**Q4: What does the API return after admission?** **A:** not \"registered\" — the durable write has not happened yet. `POST /api/group-events/{id}/registrations` → **202 QUEUED** (or 200 with the current state for a duplicate, 409 FULL/NOT_OPEN/CLOSED/CANCELLED decided at admission). `GET /api/group-events/{id}/registrations/me` returns the authoritative status (`CONFIRMED | PENDING | QUEUED | … | NOT_REGISTERED | FAILED`). `DELETE …/registrations` cancels (204). Event creation/cancel are admin-only endpoints. Identity comes **only** from the JWT `sub` — never from the request body.\n\n**Q5: How does the admission become durable?** **A:** the script appends to a Redis Stream; a consumer group reads it (`XREADGROUP`), and `RegistrationFulfillmentService#fulfill` inserts the registration and runs `tryReserveSeat` — a conditional UPDATE (`seats_taken < capacity` and the window and status checks) — in one PostgreSQL transaction, then `XACK`. PostgreSQL stays the **source of truth**; Redis is a gate.\n\n**Q6: What is the data model?** **A:** `group_events(id, capacity, seats_taken, status, registration_opens_at, registration_closes_at, revision, …)` with `CHECK (seats_taken >= 0 AND seats_taken <= capacity)`; `event_registrations(id, event_id, participant_subject, status, failure_reason, …)` with a **partial unique index** on `(event_id, participant_subject) WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`. Database constraints are the last line of defence even if every layer above has a bug.\n\n**Q7: What if a step fails halfway?** **A:** every step is idempotent and every unknown is recoverable:\n- Redis timeout on join → 503 `outcome=UNKNOWN`; the status endpoint tells the truth; a retry hits the DUPLICATE branch.\n- Consumer dies before `XACK` → entry stays pending → `XPENDING` + `XCLAIM` after min-idle; fulfilment sees `ALREADY_ACTIVE`.\n- Fulfilment rejects (event cancelled/closed meanwhile) → durable `FAILED(reason)` row + compensation that returns the Redis seat exactly once (release-and-ack Lua).\n- Poison entry → dead-letter stream after `max-attempts`.\n\n**Q8: How do reads scale?** **A:** a multi-layer cache for event detail (request scope → Caffeine L1 → Redis L2 → PostgreSQL) with single-flight, a version fence and invalidation via an outbox — while **admission never reads the cache**. Seat counts on pages are \"eventually consistent planning figures\", not live inventory.\n\n**Q9: How do other systems learn about registrations?** **A:** a domain outbox row in the *same* transaction as the confirmation; Debezium publishes it to Kafka; notification-service consumes with an inbox for idempotent effects. Registration never waits for Kafka.\n\n**Q10: How do we know it works?** **A:** metrics (admission outcomes, fulfilment results, stream lag/pending, registration latency histogram), invariant queries (oversold = 0, duplicate active = 0), concurrency and fault-injection tests, and recorded lab runs — with the honest limit that they ran on one laptop.",
        zh: "**Q3：座位决策应该在哪里做，才能既原子*又*快速？** 在内存中，用一个不可分割的步骤。**答：** 一个 Redis Lua 脚本（`admit-group-event.lua`）依次检查重复 → 活动元数据/状态/窗口 → 计数器，然后才执行 `DECR`、`SADD` 和 `XADD`。Redis 把脚本作为一个整体执行：没有竞态、没有锁。拒绝时不写任何东西。\n\n**Q4：准入之后 API 返回什么？** **答：** 不是“已报名”——持久写入还没发生。`POST /api/group-events/{id}/registrations` → **202 QUEUED**（重复请求返回 200 和当前状态，准入时决定的 409 FULL/NOT_OPEN/CLOSED/CANCELLED）。`GET /api/group-events/{id}/registrations/me` 返回权威状态（`CONFIRMED | PENDING | QUEUED | … | NOT_REGISTERED | FAILED`）。`DELETE …/registrations` 取消（204）。活动创建/取消是仅管理员可用的端点。身份**只**来自 JWT 的 `sub`——绝不来自请求体。\n\n**Q5：准入如何变得持久？** **答：** 脚本追加到 Redis Stream；消费者组读取（`XREADGROUP`），`RegistrationFulfillmentService#fulfill` 在一个 PostgreSQL 事务中插入报名并执行 `tryReserveSeat`——一个条件 UPDATE（`seats_taken < capacity` 以及窗口和状态检查），然后 `XACK`。PostgreSQL 仍是**权威数据源**；Redis 只是闸门。\n\n**Q6：数据模型是什么？** **答：** `group_events(id, capacity, seats_taken, status, registration_opens_at, registration_closes_at, revision, …)`，带 `CHECK (seats_taken >= 0 AND seats_taken <= capacity)`；`event_registrations(id, event_id, participant_subject, status, failure_reason, …)`，在 `(event_id, participant_subject) WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')` 上有**部分唯一索引**。即使上层每一层都有 bug，数据库约束也是最后防线。\n\n**Q7：某一步中途失败怎么办？** **答：** 每一步都幂等，每个未知都可恢复：\n- 报名时 Redis 超时 → 503 `outcome=UNKNOWN`；状态接口说出真相；重试进入 DUPLICATE 分支。\n- 消费者在 `XACK` 之前死掉 → 消息保持 pending → min-idle 后 `XPENDING` + `XCLAIM`；履约看到 `ALREADY_ACTIVE`。\n- 履约拒绝（期间活动被取消/关闭）→ 持久的 `FAILED(reason)` 记录 + 只归还一次 Redis 座位的补偿（release-and-ack Lua）。\n- 毒消息 → 达到 `max-attempts` 后进入死信 Stream。\n\n**Q8：读取如何扩展？** **答：** 活动详情使用多层缓存（请求作用域 → Caffeine L1 → Redis L2 → PostgreSQL），带 single-flight、版本 fence 和基于 outbox 的失效——而**准入从不读缓存**。页面上的座位数是“最终一致的规划数字”，不是实时库存。\n\n**Q9：其他系统如何得知报名？** **答：** 在确认的*同一*事务中写入领域 outbox 行；Debezium 把它发布到 Kafka；notification-service 用 inbox 消费，实现幂等效果。报名绝不等待 Kafka。\n\n**Q10：怎么知道它能工作？** **答：** 指标（准入结果、履约结果、Stream lag/pending、报名延迟直方图）、不变量查询（超卖 = 0、重复活跃 = 0）、并发与故障注入测试，以及录制的实验室运行——并诚实说明它们是在一台笔记本上运行的。",
      },
      solutionMermaid: `flowchart LR
  U[User] -->|POST join, JWT sub| API[activity-service]
  API -->|EVALSHA admit| R[(Redis: seats, admitted set, meta)]
  R -->|XADD| S[(Stream groupevent:registrations)]
  API -->|202 QUEUED| U
  S -->|XREADGROUP| C[Consumer group]
  C -->|INSERT + tryReserveSeat + outbox, one tx| PG[(PostgreSQL: source of truth)]
  C -->|XACK / release-and-ack on failure| S
  U -->|GET registrations/me| API
  API --> PG
  PG -->|Debezium CDC| K[(Kafka)]
  K --> N[notification-service + inbox]
  U -->|GET event| CACHE[L0/L1/L2 cache] --> PG`,
      sourceRefs: [
        { ref: "core.admit-lua", note: { en: "Q3's answer in code: every check before the first write; writes only on success.", zh: "Q3 答案的代码：第一次写之前完成所有检查；只在成功时写入。" } },
        { ref: "m17.join", note: { en: "Q4's answer: validation, timed admission, then a `switch` that maps each admission result to 202, 409, 404 or 503 — DUPLICATE returns the current state.", zh: "Q4 的答案：校验、计时的准入，然后用 `switch` 把每种准入结果映射为 202、409、404 或 503——DUPLICATE 返回当前状态。" } },
        { ref: "core.fulfill", note: { en: "Q5's answer: idempotency check, an admitted-set guard, then insert + conditional UPDATE + outbox in one transaction; a unique-index violation is resolved as ALREADY_ACTIVE.", zh: "Q5 的答案：幂等检查、已准入集合守卫，然后在一个事务中插入 + 条件 UPDATE + outbox；唯一索引冲突被解析为 ALREADY_ACTIVE。" } },
        { ref: "core.repo-try-reserve", note: { en: "The database-side gate: status, capacity and window in one statement; returns 1 or 0 rows.", zh: "数据库侧的闸门：状态、容量、窗口在一条语句中；返回 1 行或 0 行。" } },
        { ref: "m17.v1-group-events", note: { en: "Q6: the event table with CHECK constraints on capacity, time range and status.", zh: "Q6：带容量、时间范围和状态 CHECK 约束的活动表。" } },
        { ref: "m17.v2-registrations", note: { en: "Q6: the partial unique index is what makes \"one active registration per user\" a database guarantee while allowing re-registration after cancel or failure.", zh: "Q6：部分唯一索引让“每个用户一条活跃报名”成为数据库保证，同时允许在取消或失败后重新报名。" } },
      ],
      testWalkthroughIds: ["GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing", "GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats", "GroupEventAmbiguousAdmissionTests#retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits", "GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed", "wt.m14.two-consumers-drain"],
      tradeoffs: [
        { option: { en: "PostgreSQL only (conditional UPDATE per join)", zh: "只用 PostgreSQL（每次报名一个条件 UPDATE）" }, pros: { en: "One source of truth, synchronous \"confirmed\", simplest to operate.", zh: "单一数据源、同步“已确认”、最易运维。" }, cons: { en: "Hot-row lock queue and pool exhaustion under bursts; reads suffer too.", zh: "突发下热点行锁排队、连接池耗尽；读取也受影响。" } },
        { option: { en: "Redis Lua gate + async durable fulfilment (this project)", zh: "Redis Lua 闸门 + 异步持久化履约（本项目）" }, pros: { en: "Microsecond atomic decisions, cheap rejections, PostgreSQL sees only admitted users.", zh: "微秒级原子决策、廉价的拒绝、PostgreSQL 只处理已准入用户。" }, cons: { en: "Two stores, 202 instead of confirmed, stream/consumer/recovery/compensation complexity, Redis must be durable and single-shard.", zh: "两个存储、返回 202 而非已确认、Stream/消费者/恢复/补偿的复杂度，Redis 必须持久且单分片。" } },
        { option: { en: "Queue everything (Kafka) and decide in the consumer", zh: "全部入队（Kafka），在消费者中决策" }, pros: { en: "Absorbs any burst; ordering per partition.", zh: "能吸收任何突发；分区内有序。" }, cons: { en: "Every user waits for the queue even when the event is full; no fast rejection.", zh: "即使活动已满，每个用户也要等队列；没有快速拒绝。" } },
      ],
      failureScenarios: [
        { stage: { en: "Redis loses data (restart without persistence)", zh: "Redis 丢失数据（未持久化重启）" }, whatHappens: { en: "Queued admissions are lost and the counter is missing: joins answer 503 SEAT_COUNTER_NOT_READY (the script never invents a counter).", zh: "排队中的准入丢失，计数器缺失：报名返回 503 SEAT_COUNTER_NOT_READY（脚本绝不凭空创建计数器）。" }, recovery: { en: "Run Redis with AOF; the counter-repair procedure from PostgreSQL is a documented gap.", zh: "以 AOF 运行 Redis；从 PostgreSQL 修复计数器的流程是有记录的缺口。" } },
        { stage: { en: "Consumer crash between commit and XACK", zh: "消费者在提交与 XACK 之间崩溃" }, whatHappens: { en: "The entry stays pending; redelivery after min-idle.", zh: "消息保持 pending；min-idle 后重新投递。" }, recovery: { en: "Fulfilment is idempotent (`ALREADY_ACTIVE`), unique index as backstop.", zh: "履约幂等（`ALREADY_ACTIVE`），唯一索引兜底。" } },
        { stage: { en: "Event cancelled while admissions are queued", zh: "准入排队期间活动被取消" }, whatHappens: { en: "`tryReserveSeat` returns 0 rows.", zh: "`tryReserveSeat` 返回 0 行。" }, recovery: { en: "FAILED(CANCELLED) row + seat compensation exactly once.", zh: "FAILED(CANCELLED) 记录 + 只补偿一次座位。" } },
        { stage: { en: "Kafka or Debezium down", zh: "Kafka 或 Debezium 宕机" }, whatHappens: { en: "Notifications and CDC invalidation stall.", zh: "通知和 CDC 失效停滞。" }, recovery: { en: "Registration unaffected; outbox rows wait; cache staleness bounded by TTLs and the reconciler.", zh: "报名不受影响；outbox 记录等待；缓存陈旧度受 TTL 和协调器约束。" } },
      ],
      recall: [
        { prompt: { en: "Why does the join return 202 and not 201?", zh: "为什么报名返回 202 而不是 201？" }, answer: { en: "Admission only reserved a place in Redis and queued it; the authoritative PostgreSQL registration is written asynchronously and can still fail and be compensated.", zh: "准入只是在 Redis 中预留并入队；权威的 PostgreSQL 报名是异步写入的，仍可能失败并被补偿。" } },
        { prompt: { en: "List the layers that each enforce \"no overselling\".", zh: "列出各自保证“不超卖”的层。" }, answer: { en: "Redis Lua admission (counter), the conditional UPDATE `tryReserveSeat` (seats_taken < capacity), and the CHECK constraint `seats_taken <= capacity`.", zh: "Redis Lua 准入（计数器）、条件 UPDATE `tryReserveSeat`（seats_taken < capacity），以及 CHECK 约束 `seats_taken <= capacity`。" } },
        { prompt: { en: "Why must identity come only from the JWT subject?", zh: "为什么身份只能来自 JWT subject？" }, answer: { en: "Otherwise a client could register or cancel for someone else; the server's view of the token is the only trustworthy identity.", zh: "否则客户端可以替别人报名或取消；服务端对令牌的解析是唯一可信的身份。" } },
      ],
      quizIds: ["q.m17.api-status", "q.m17.defence-layers", "q.m17.txboundary", "q.m17.design-order", "q.m17.cache-admission"],
      interviewIds: ["q.m17.interview-design", "q.m17.interview-tradeoff"],
      spoken: {
        s30: "The hard part of event booking is a burst on one hot counter, not volume. So the seat decision is one atomic Redis Lua script — duplicate, window, capacity, then decrement, add and enqueue. The API returns 202 queued, a consumer group writes the registration to PostgreSQL with a conditional update and a partial unique index, and the client polls an authoritative status endpoint.",
        s60: "I'd start from the requirements: never oversell, one active registration per user, a fast answer during a sell-out, and a durable result. The naive design reads and then updates in PostgreSQL, which either oversells or serialises everyone on one row lock. So I split admission from fulfilment. Admission is a Redis Lua script that checks duplicates, the registration window and the counter atomically and enqueues to a stream; most of the burst gets a fast 409 full. A consumer group then writes the registration in PostgreSQL with a conditional update, inside one transaction with an outbox row, and acknowledges. PostgreSQL is the source of truth, with a check constraint and a partial unique index as the last line of defence. Every failure is either retried idempotently, recovered from the pending list, or compensated exactly once.",
        s120: "Let me derive it. Functional scope: admins create events with a capacity and a registration window; users join, check status and cancel; one active registration per user. Non-functional: correctness first, then availability under bursts, then latency. The estimate shows the issue: on average almost nothing, but at opening a popular event gets thousands of joins per second against one counter. A synchronous PostgreSQL design either races or queues on one row lock and exhausts the pool. So the decision moves into memory: one Lua script checks duplicate first for idempotency, then status and window, then seats, and only then decrements, adds to the admitted set and appends to a stream. Rejections are free and write nothing. The API answers 202 queued, because the durable write hasn't happened. A consumer group reads the stream and, in one transaction, inserts the registration, runs a conditional update on seats taken with the same window rules, and writes an outbox row; then it acknowledges. If it crashes, the entry stays pending and is reclaimed with XCLAIM; if the event was cancelled meanwhile, it writes a FAILED row and returns the Redis seat exactly once. The status endpoint is the truth for the client, so a timeout is unknown, not failure, and a retry is idempotent. Reads go through a multi-layer cache that admission never touches, and downstream systems get events through the outbox and Kafka without registration ever waiting for them. The trade-offs are two stores, asynchronous confirmation, and a Redis that must be durable and single-shard.",
      },
      summary: {
        keyPoints: [
          { en: "Clarify → estimate the burst → find the hot counter.", zh: "澄清 → 估算突发 → 找到热点计数器。" },
          { en: "Atomic admission in Redis (Lua), durable fulfilment in PostgreSQL, 202 + status polling.", zh: "Redis 中原子准入（Lua），PostgreSQL 中持久化履约，202 + 状态轮询。" },
          { en: "Defence in depth: Lua counter, conditional UPDATE, CHECK, partial unique index.", zh: "纵深防御：Lua 计数器、条件 UPDATE、CHECK、部分唯一索引。" },
          { en: "Every step idempotent; unknowns recovered; failures compensated exactly once.", zh: "每一步幂等；未知可恢复；失败只补偿一次。" },
          { en: "Reads cached and separated from admission; events via outbox, never blocking registration.", zh: "读取有缓存且与准入分离；事件经 outbox 传播，绝不阻塞报名。" },
        ],
        misconceptions: [
          { en: "\"Use a distributed lock around the booking.\" — It serialises the whole event and adds lease problems; an atomic script or conditional update is enough.", zh: "“在预订外加分布式锁。”——它会串行化整个活动并带来租约问题；原子脚本或条件更新就够了。" },
          { en: "\"Redis is the source of truth for registrations.\" — It is the gate; PostgreSQL decides.", zh: "“Redis 是报名的权威数据源。”——它是闸门；PostgreSQL 做最终决定。" },
        ],
      },
      glossary: ["g.m17-hld-lld", "g.m17-defence-in-depth", "g.m17-hot-key"],
      playgrounds: ["l-end-to-end", "a-db-concurrency", "b-redis-lua"],
      experiments: ["S02", "S04", "S06"],
    },

    // ------------------------------------------------------------------ m17-failure-tradeoffs
    {
      id: "m17-failure-tradeoffs",
      moduleId: "m17",
      order: 30,
      title: { en: "Failure modes, consistency choices, bottlenecks and observability in the design", zh: "设计中的故障模式、一致性选择、瓶颈与可观测性" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m17-event-booking-design"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "After you present the design, the interviewer starts pulling threads: \"What if Redis dies? What does the user see if the consumer is slow? Which data can be stale? Where is the next bottleneck at 10× traffic?\" Strong candidates have a table ready, weak ones improvise.",
        zh: "你讲完设计后，面试官开始追问：“Redis 挂了怎么办？消费者慢的时候用户看到什么？哪些数据可以陈旧？流量涨 10 倍时下一个瓶颈在哪？”强的候选人准备好了一张表，弱的候选人临场发挥。",
      },
      solution: {
        en: "**Failure-mode table (component → effect → response).**\n\n| Failure | User-visible effect | Designed response |\n|---|---|---|\n| Redis unreachable | Join → 503 `outcome=UNKNOWN`, Retry-After 2 | Fail closed; status endpoint; idempotent retry |\n| Redis data loss | 503 SEAT_COUNTER_NOT_READY | AOF persistence; repair procedure (gap) |\n| Consumer slow / down | Stays QUEUED longer | Stream lag alert; more consumers; pending recovery |\n| Consumer crash mid-entry | Delay of ≥ min-idle | XPENDING + XCLAIM; idempotent fulfilment |\n| PostgreSQL down | Joins may still be admitted; confirmations stall | Retries with growing backoff; an exhausted entry stays pending while even its failure record cannot be written (`exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`) |\n| Event cancelled while queued | FAILED(CANCELLED) | Compensation exactly once |\n| Kafka/Debezium down | Notifications delayed | Outbox retains events; registration unaffected |\n| Cache Redis down | Reads slower | Fallback to PostgreSQL through a bulkhead; 503 if saturated |\n\n**Consistency choices — say them explicitly.**\n- *Strong* for the invariants (seat count, one active registration): atomic script + transactional conditional UPDATE + constraints.\n- *Eventual* for the user's confirmation (QUEUED → CONFIRMED in seconds), for `registeredCount` on event pages (the read cache adds up to about 1 s on detail and 5 s on lists), and for downstream notifications.\n- *Read-your-writes* for the user's own status via the status endpoint, which checks PostgreSQL then Redis.\n\n**Bottlenecks at 10×** *[analysis]*: (1) fulfilment throughput — about 10/s per consumer by design; add consumers or batch more, then (2) the hot event row in PostgreSQL (conditional UPDATE on one row) — batching several registrations per transaction or sharding seats into buckets *[hypothetical]*; (3) single-shard Redis CPU — the admission script is O(1), so one Redis core handles a lot, but all events share one stream key; partitioning streams by event hash would be the next step *[hypothetical]*; (4) the connection pool shared with reads — keep the bulkhead.\n\n**Observability built into the design:** admission outcome counters, admission and registration-latency histograms, stream length/lag/pending/DLQ gauges, fulfilment result and compensation counters, and invariant queries on PostgreSQL — the four dashboards 01–04 map onto these questions.",
        zh: "**故障模式表（组件 → 影响 → 应对）。**\n\n| 故障 | 用户可见影响 | 设计中的应对 |\n|---|---|---|\n| Redis 不可达 | 报名 → 503 `outcome=UNKNOWN`，Retry-After 2 | 关闭式失败；状态接口；幂等重试 |\n| Redis 数据丢失 | 503 SEAT_COUNTER_NOT_READY | AOF 持久化；修复流程（缺口） |\n| 消费者慢 / 宕机 | 更长时间停留在 QUEUED | Stream lag 告警；增加消费者；pending 恢复 |\n| 消费者处理中途崩溃 | 延迟 ≥ min-idle | XPENDING + XCLAIM；幂等履约 |\n| PostgreSQL 宕机 | 报名仍可能被准入；确认停滞 | 退避递增的重试；连失败记录都写不进去时，耗尽次数的消息保持 pending（`exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`） |\n| 排队期间活动被取消 | FAILED(CANCELLED) | 只补偿一次 |\n| Kafka/Debezium 宕机 | 通知延迟 | outbox 保留事件；报名不受影响 |\n| 缓存用 Redis 宕机 | 读取变慢 | 经舱壁回退到 PostgreSQL；饱和时 503 |\n\n**一致性选择——要明确说出来。**\n- 不变量（座位数、一条活跃报名）用*强一致*：原子脚本 + 事务性条件 UPDATE + 约束。\n- 用户的确认（几秒内 QUEUED → CONFIRMED）、活动页上的 `registeredCount`（读缓存在详情上最多增加约 1 秒、列表上约 5 秒）以及下游通知用*最终一致*。\n- 用户查看自己的状态通过状态接口实现*读己之写*，它先查 PostgreSQL 再查 Redis。\n\n**10 倍流量时的瓶颈** *[分析]*：(1) 履约吞吐——按设计每个消费者约 10/s；增加消费者或加大批量，然后 (2) PostgreSQL 中的热点活动行（单行上的条件 UPDATE）——每个事务批量处理多个报名，或把座位拆成多个桶 *[假设]*；(3) 单分片 Redis 的 CPU——准入脚本是 O(1)，一个 Redis 核心能处理很多，但所有活动共用一个 Stream key；下一步是按活动哈希拆分 Stream *[假设]*；(4) 与读取共享的连接池——保留舱壁。\n\n**设计中内置的可观测性：** 准入结果计数器、准入和报名延迟直方图、Stream 长度/lag/pending/DLQ gauge、履约结果和补偿计数器，以及 PostgreSQL 上的不变量查询——仪表盘 01–04 正好对应这些问题。",
      },
      sourceRefs: [
        { ref: "m16.handler-503", note: { en: "Each failure has a distinct, machine-readable code — the API makes failure modes explicit.", zh: "每种故障都有独立的机器可读代码——API 把故障模式显式化。" } },
        { ref: "m15.stream-metrics", note: { en: "Observability designed in: lag, length and dead-letter gauges for the fulfilment queue.", zh: "设计中内置的可观测性：履约队列的 lag、长度和死信 gauge。" } },
      ],
      recall: [
        { prompt: { en: "Which parts of the system are strongly consistent and which eventually consistent?", zh: "系统中哪些部分强一致，哪些最终一致？" }, answer: { en: "Strong: seat invariants and one-active-registration. Eventual: confirmation after admission, registeredCount on pages, notifications and cache invalidation.", zh: "强一致：座位不变量和唯一活跃报名。最终一致：准入后的确认、页面上的 registeredCount、通知和缓存失效。" } },
        { prompt: { en: "What is the first bottleneck at 10× and how would you address it?", zh: "10 倍流量时第一个瓶颈是什么？怎么解决？" }, answer: { en: "Fulfilment throughput (≈10/s per consumer): add consumers or larger batches; next the hot PostgreSQL row.", zh: "履约吞吐（每个消费者约 10/s）：增加消费者或加大批量；接下来是 PostgreSQL 热点行。" } },
      ],
      quizIds: ["q.m17.failure-redis", "q.m17.bottleneck"],
      summary: {
        keyPoints: [
          { en: "Have a failure table: component, user effect, response.", zh: "准备一张故障表：组件、用户影响、应对。" },
          { en: "Strong consistency for invariants, eventual for confirmations and views.", zh: "不变量强一致，确认和视图最终一致。" },
          { en: "Bottlenecks in order: consumers, hot row, single Redis stream, shared pool.", zh: "瓶颈顺序：消费者、热点行、单一 Redis Stream、共享连接池。" },
        ],
        misconceptions: [
          { en: "\"Eventual consistency means anything can be wrong for a while.\" — Only explicitly chosen views are eventual; invariants never are.", zh: "“最终一致意味着任何东西都可以暂时出错。”——只有明确选择的视图是最终一致的；不变量从来不是。" },
        ],
      },
      glossary: ["g.m17-consistency-model"],
      playgrounds: ["l-end-to-end"],
    },

    // ------------------------------------------------------------------ m17-transfer-exercises
    {
      id: "m17-transfer-exercises",
      moduleId: "m17",
      order: 40,
      title: { en: "Transfer exercises: seven neighbouring designs — what changes, what stays", zh: "迁移练习：七个相邻设计——什么变了，什么不变" },
      depth: "concept",
      estMinutes: 60,
      prereqs: ["m17-failure-tradeoffs"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "Interviewers rarely ask the exact system you built. They ask a flash sale, a ticket site, a doctor's appointment app, a coupon campaign, a notification service or a task queue. If you understand *why* each part of the event design exists, you can re-derive any of them in minutes. For each, try to answer *\"what stays, what changes\"* before reading.",
        zh: "面试官很少问你做过的那个系统。他们会问秒杀、票务网站、医生预约、优惠券活动、通知服务或任务队列。如果你理解活动设计中每个部分*为什么*存在，就能在几分钟内重新推导任意一个。每个题目都先试着回答*“什么不变、什么变了”*，再看答案。",
      },
      solution: {
        en: "**1. Flash sale (limited stock, one per user).** *Stays:* atomic in-memory admission (Lua: duplicate → window → stock → decrement + enqueue), async durable order creation, idempotency key per user, fast \"sold out\". *Changes:* **payment** — admission becomes a *hold* with a TTL; unpaid holds expire and return stock (a scheduled release, like compensation); bot protection and rate limiting at the edge; per-user quantity limits.\n\n**2. Ticket reservation (specific seats).** *Changes:* inventory is not a counter but a **set of seat ids**: reserve seat 14B with `SET seat:14B user NX PX 600000` or a conditional UPDATE `WHERE seat_id = ? AND status = 'AVAILABLE'`; a seat map read model; hold-then-pay with expiry; contention is per seat, so it spreads naturally. *Stays:* idempotency, source of truth in the database (unique constraint on `(event_id, seat_id)` for active tickets), compensation on payment failure.\n\n**3. Appointment booking.** *Changes:* inventory is a **time slot per provider**; capacity is usually 1; uniqueness constraint on `(provider_id, slot_start)` for active bookings does most of the work; low contention, so a plain conditional UPDATE / unique index is enough — **no Redis gate needed**; time zones, rescheduling (cancel + book atomically), reminders. *Stays:* idempotent create, cancel releases the slot, the database as final arbiter.\n\n**4. Limited inventory ordering (e-commerce).** *Changes:* many SKUs and quantities per order; reserve stock for several items atomically (all or nothing) — a Lua script over several keys in one slot, or a transaction with `stock >= qty` conditions; saga across payment, inventory and shipping; oversell tolerance may be a business decision (backorder). *Stays:* reserve → confirm → compensate pattern, outbox for downstream events.\n\n**5. Coupon allocation.** Almost identical to Group Events: a finite pool, one per user. *Stays:* Lua admission with a duplicate set and a counter; durable grant via a queue. *Changes:* coupons may be pre-generated codes — pop a code from a list/set (`SPOP`/`LPOP`) instead of decrementing a counter; expiry; redemption is a second, separately idempotent step.\n\n**6. Notification system.** *Changes:* no scarce inventory — the problem is **fan-out, delivery and duplicates**: at-least-once consumption with an **inbox** (dedupe by event id), per-channel retries with backoff, dead-letter topic, user preferences, rate limits per provider (email/SMS), ordering per user via partition key. *Stays:* outbox at the producer (no dual write), idempotent consumer, DLT replay, lag metrics — exactly notification-service's design.\n\n**7. Distributed task queue.** *Changes:* the queue *is* the product: visibility timeout / lease = Redis Streams pending + `XCLAIM` after min-idle; retries with growing backoff and max attempts → dead letter; priorities and delayed tasks (sorted sets by run-at time); worker heartbeats. *Stays:* **tasks must be idempotent** because delivery is at-least-once; ack after the effect is committed; poison messages isolated.\n\n**The transferable core:** find the invariant → put the decision where it can be atomic → make every step idempotent → keep one source of truth → turn unknown outcomes into readable state → compensate exactly once → measure lag and invariants.",
        zh: "**1. 秒杀（库存有限、每人一件）。** *不变：*内存中的原子准入（Lua：重复 → 窗口 → 库存 → 扣减 + 入队）、异步持久化创建订单、每个用户一个幂等键、快速返回“售罄”。*变化：***支付**——准入变成带 TTL 的*占用（hold）*；未支付的占用过期并归还库存（定时释放，类似补偿）；边缘层的防机器人和限流；每人限购数量。\n\n**2. 票务预订（具体座位）。** *变化：*库存不是计数器，而是**座位 id 集合**：用 `SET seat:14B user NX PX 600000` 或条件 UPDATE `WHERE seat_id = ? AND status = 'AVAILABLE'` 预留 14B 号座；座位图读模型；先占座后支付并带过期；争用按座位分散，天然分流。*不变：*幂等、数据库作为权威数据源（对活跃票在 `(event_id, seat_id)` 上加唯一约束）、支付失败时补偿。\n\n**3. 预约挂号。** *变化：*库存是**每个服务提供者的时间段**；容量通常为 1；在 `(provider_id, slot_start)` 上对活跃预约加唯一约束就完成大部分工作；争用低，普通条件 UPDATE / 唯一索引就够了——**不需要 Redis 闸门**；时区、改约（原子地取消 + 预约）、提醒。*不变：*幂等创建、取消释放时间段、数据库作为最终裁决者。\n\n**4. 有限库存下单（电商）。** *变化：*一个订单含多个 SKU 和数量；原子地为多个商品预留库存（全有或全无）——在同一哈希槽内对多个 key 执行 Lua 脚本，或在事务中使用 `stock >= qty` 条件；跨支付、库存、物流的 saga；是否容忍超卖可能是业务决策（缺货预订）。*不变：*预留 → 确认 → 补偿模式，用 outbox 通知下游。\n\n**5. 优惠券发放。** 几乎和 Group Events 一样：有限的池子，每人一张。*不变：*带重复集合和计数器的 Lua 准入；通过队列持久化发放。*变化：*优惠券可能是预生成的码——从 list/set 中弹出一个码（`SPOP`/`LPOP`）而不是扣减计数器；有效期；核销是第二个、单独幂等的步骤。\n\n**6. 通知系统。** *变化：*没有稀缺库存——问题是**扇出、投递和重复**：至少一次消费配合 **inbox**（按事件 id 去重）、按渠道带退避的重试、死信主题、用户偏好、按服务商（邮件/短信）限流、用分区键保证单用户内有序。*不变：*生产端 outbox（无双写）、幂等消费者、DLT 重放、lag 指标——正是 notification-service 的设计。\n\n**7. 分布式任务队列。** *变化：*队列*本身*就是产品：可见性超时 / 租约 = Redis Streams 的 pending + min-idle 后 `XCLAIM`；带递增退避和最大次数的重试 → 死信；优先级和延迟任务（按执行时间排序的有序集合）；worker 心跳。*不变：*因为投递是至少一次，**任务必须幂等**；效果提交后再确认；隔离毒消息。\n\n**可迁移的核心：** 找到不变量 → 把决策放在能原子执行的地方 → 让每一步幂等 → 保持单一权威数据源 → 把未知结果变成可读状态 → 只补偿一次 → 度量 lag 和不变量。",
      },
      recall: [
        { prompt: { en: "Why does appointment booking usually not need the Redis gate?", zh: "为什么预约挂号通常不需要 Redis 闸门？" }, answer: { en: "Contention is low and spread across many provider/slot rows; a unique constraint or conditional UPDATE on the slot handles it without a hot counter.", zh: "争用低且分散在许多“提供者/时段”行上；时段上的唯一约束或条件 UPDATE 就能处理，没有热点计数器。" } },
        { prompt: { en: "What does payment add to a flash sale design?", zh: "支付给秒杀设计增加了什么？" }, answer: { en: "A hold with an expiry: stock is reserved, then confirmed on payment or returned by a scheduled release — another compensation path that must run exactly once.", zh: "一个带过期时间的占用：先预留库存，支付成功则确认，否则由定时释放归还——又一条必须只执行一次的补偿路径。" } },
        { prompt: { en: "Map Redis Streams concepts onto a task queue.", zh: "把 Redis Streams 的概念映射到任务队列。" }, answer: { en: "Pending entries = leased tasks; min-idle + XCLAIM = visibility timeout; delivery count + max attempts = retry limit; dead-letter stream = DLQ; XACK = task completed.", zh: "pending 消息 = 已租出的任务；min-idle + XCLAIM = 可见性超时；投递次数 + 最大次数 = 重试上限；死信 Stream = DLQ；XACK = 任务完成。" } },
      ],
      quizIds: ["q.m17.transfer-ticket", "q.m17.transfer-queue"],
      interviewIds: ["q.m17.interview-flash-sale"],
      summary: {
        keyPoints: [
          { en: "Counter inventory (events, coupons, flash sale) vs identity inventory (seats, slots).", zh: "计数型库存（活动、优惠券、秒杀）vs 身份型库存（座位、时段）。" },
          { en: "Payment introduces holds with expiry and another compensation path.", zh: "支付引入带过期的占用和另一条补偿路径。" },
          { en: "Low contention → database constraints alone; hot key → atomic in-memory gate.", zh: "低争用 → 只用数据库约束；热点 key → 原子内存闸门。" },
          { en: "Notifications and task queues reuse outbox/inbox, idempotency, retries, DLQ and lag metrics.", zh: "通知和任务队列复用 outbox/inbox、幂等、重试、DLQ 和 lag 指标。" },
        ],
        misconceptions: [
          { en: "\"Every booking system needs Redis and Kafka.\" — Use them where contention or decoupling demands it.", zh: "“所有预订系统都需要 Redis 和 Kafka。”——只在争用或解耦需要时使用。" },
        ],
      },
      glossary: ["g.m17-hold-expiry"],
      playgrounds: ["l-end-to-end"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m17.estimate-peak", category: "system-design", difficulty: "intermediate", format: "complete", lessonId: "m17-requirements-estimation",
      prompt: { en: "20 000 people press Join within the first 10 seconds of one event. What is the peak request rate in requests per second? (Number only.)", zh: "某个活动开放后前 10 秒内有 20 000 人点击 Join。峰值请求速率是每秒多少次？（只写数字。）" },
      accepted: ["2000", "2,000", "2000 req/s"],
      hints: [{ en: "Requests ÷ seconds.", zh: "请求数 ÷ 秒数。" }],
      explanation: { en: "2 000 req/s on a single event — the hot-key burst, not the monthly average, drives the design.", zh: "单个活动每秒 2 000 次——驱动设计的是热点 key 突发，而不是月平均值。" },
    },
    {
      id: "q.m17.nfr-rank", category: "system-design", difficulty: "foundation", format: "single", lessonId: "m17-requirements-estimation",
      prompt: { en: "Which non-functional requirement should win when it conflicts with latency in event booking?", zh: "在活动预订中，当与延迟冲突时，哪个非功能需求应优先？" },
      options: [
        { id: "a", text: { en: "Never oversell and never create two active registrations per user", zh: "绝不超卖，也绝不为同一用户创建两条活跃报名" }, correct: true, why: { en: "Correctness invariants are promises to real people; latency can degrade.", zh: "正确性不变量是对真实用户的承诺；延迟可以降级。" } },
        { id: "b", text: { en: "Always answer within 50 ms", zh: "始终在 50 毫秒内答复" }, correct: false, why: { en: "A fast wrong answer is worse than a slower correct or explicit-503 one.", zh: "快速的错误答复比慢一点的正确答复或明确的 503 更糟。" } },
        { id: "c", text: { en: "Show live seat counts", zh: "显示实时座位数" }, correct: false, why: { en: "Seat counts on pages are allowed to be eventually consistent.", zh: "页面上的座位数允许最终一致。" } },
      ],
      hints: [{ en: "What can never be undone for the user?", zh: "对用户来说什么无法挽回？" }],
      explanation: { en: "That is why admission fails closed when Redis is unavailable.", zh: "这就是 Redis 不可用时准入关闭式失败的原因。" },
    },
    {
      id: "q.m17.api-status", category: "system-design", difficulty: "intermediate", format: "single", lessonId: "m17-event-booking-design",
      prompt: { en: "Why does `POST …/registrations` return **202 Accepted** with `QUEUED` instead of 201 Created?", zh: "为什么 `POST …/registrations` 返回 **202 Accepted** 和 `QUEUED`，而不是 201 Created？" },
      options: [
        { id: "a", text: { en: "Because the authoritative registration is created asynchronously by the consumer and can still fail", zh: "因为权威报名由消费者异步创建，仍可能失败" }, correct: true, why: { en: "Admission is a gate; PostgreSQL decides later.", zh: "准入只是闸门；PostgreSQL 随后才做决定。" } },
        { id: "b", text: { en: "Because 201 is only for admins", zh: "因为 201 只给管理员用" }, correct: false, why: { en: "Status codes describe the result, not the role.", zh: "状态码描述结果，而不是角色。" } },
        { id: "c", text: { en: "Because Redis cannot return 201", zh: "因为 Redis 不能返回 201" }, correct: false, why: { en: "The HTTP status is chosen by the service.", zh: "HTTP 状态码由服务决定。" } },
      ],
      hints: [{ en: "When is the registration row written?", zh: "报名记录什么时候写入？" }],
      explanation: { en: "202 tells the client to read the status endpoint for the final outcome.", zh: "202 告诉客户端去状态接口读取最终结果。" },
      refs: ["m17.join"],
    },
    {
      id: "q.m17.defence-layers", category: "system-design", difficulty: "l4", format: "multi", lessonId: "m17-event-booking-design",
      prompt: { en: "Which mechanisms in this design independently prevent overselling? (Select all.)", zh: "此设计中哪些机制各自独立地防止超卖？（多选）" },
      options: [
        { id: "a", text: { en: "The Redis Lua admission counter", zh: "Redis Lua 准入计数器" }, correct: true, why: { en: "Refuses when seats <= 0, atomically.", zh: "seats <= 0 时原子地拒绝。" } },
        { id: "b", text: { en: "The conditional UPDATE `tryReserveSeat` (`seats_taken < capacity`)", zh: "条件 UPDATE `tryReserveSeat`（`seats_taken < capacity`）" }, correct: true, why: { en: "Returns 0 rows when full.", zh: "满员时返回 0 行。" } },
        { id: "c", text: { en: "`CHECK (seats_taken >= 0 AND seats_taken <= capacity)`", zh: "`CHECK (seats_taken >= 0 AND seats_taken <= capacity)`" }, correct: true, why: { en: "The database refuses any write that breaks it.", zh: "数据库拒绝任何违反它的写入。" } },
        { id: "d", text: { en: "The Caffeine L1 cache", zh: "Caffeine L1 缓存" }, correct: false, why: { en: "Admission never reads the cache.", zh: "准入从不读取缓存。" } },
      ],
      hints: [{ en: "Three layers, from memory to constraint.", zh: "三层，从内存到约束。" }],
      explanation: { en: "Defence in depth: if one layer has a bug, the next still holds the invariant.", zh: "纵深防御：即使某一层有 bug，下一层仍守住不变量。" },
      refs: ["core.admit-lua", "core.repo-try-reserve", "m17.v1-group-events"],
    },
    {
      id: "q.m17.txboundary", category: "system-design", difficulty: "l4", format: "txboundary", lessonId: "m17-event-booking-design",
      prompt: { en: "Which operations does `RegistrationFulfillmentService#fulfill` put inside **one** PostgreSQL transaction on the success path?", zh: "在成功路径上，`RegistrationFulfillmentService#fulfill` 把哪些操作放在**同一个** PostgreSQL 事务中？" },
      options: [
        { id: "a", text: { en: "INSERT registration, `tryReserveSeat`, confirm, record the domain outbox event", zh: "INSERT 报名、`tryReserveSeat`、确认、记录领域 outbox 事件" }, correct: true, why: { en: "All inside the `transactionTemplate.execute` callback.", zh: "全部在 `transactionTemplate.execute` 回调中。" } },
        { id: "b", text: { en: "INSERT registration and `XACK` of the stream entry", zh: "INSERT 报名以及对 Stream 消息执行 `XACK`" }, correct: false, why: { en: "Redis cannot join a PostgreSQL transaction; the ack happens after the commit.", zh: "Redis 不能参与 PostgreSQL 事务；确认发生在提交之后。" } },
        { id: "c", text: { en: "Only the INSERT; the seat UPDATE runs in a separate transaction", zh: "只有 INSERT；座位 UPDATE 在另一个事务中" }, correct: false, why: { en: "Then a crash between them could leave a row without a seat.", zh: "那样两者之间崩溃可能留下一条没有座位的记录。" } },
      ],
      hints: [{ en: "Read the lambda passed to `transactionTemplate.execute`.", zh: "看传给 `transactionTemplate.execute` 的 lambda。" }],
      explanation: { en: "Atomic within PostgreSQL; the cross-store step (XACK) is made safe by idempotency and pending recovery instead.", zh: "在 PostgreSQL 内原子；跨存储的步骤（XACK）则靠幂等和 pending 恢复保证安全。" },
      refs: ["core.fulfill"],
    },
    {
      id: "q.m17.design-order", category: "system-design", difficulty: "intermediate", format: "order", lessonId: "m17-event-booking-design",
      prompt: { en: "Put the steps of a successful join in order, from click to confirmation.", zh: "把一次成功报名的步骤按顺序排列，从点击到确认。" },
      orderItems: [
        { en: "JWT validated; subject taken from the token", zh: "校验 JWT；从令牌中取出 subject" },
        { en: "Lua script admits: DECR, SADD, XADD", zh: "Lua 脚本准入：DECR、SADD、XADD" },
        { en: "API answers 202 QUEUED", zh: "API 返回 202 QUEUED" },
        { en: "Consumer reads the entry with XREADGROUP", zh: "消费者用 XREADGROUP 读取消息" },
        { en: "Transaction: INSERT + tryReserveSeat + outbox, COMMIT", zh: "事务：INSERT + tryReserveSeat + outbox，COMMIT" },
        { en: "XACK; status endpoint now reports CONFIRMED", zh: "XACK；状态接口现在报告 CONFIRMED" },
      ],
      hints: [{ en: "The user's answer comes before the durable write.", zh: "用户得到答复早于持久化写入。" }],
      explanation: { en: "Fast answer first, durable confirmation second, acknowledgment last.", zh: "先快速答复，再持久确认，最后确认消息。" },
    },
    {
      id: "q.m17.cache-admission", category: "system-design", difficulty: "l4", format: "decision", lessonId: "m17-event-booking-design",
      prompt: { en: "A teammate suggests checking the cached `registeredCount` before calling the Lua script \"to save Redis calls when the event is full\". Decide.", zh: "同事建议在调用 Lua 脚本前先检查缓存中的 `registeredCount`，“活动满时可以省掉 Redis 调用”。请决定。" },
      options: [
        { id: "a", text: { en: "Reject: cached counts are eventually consistent; admission must never depend on the read cache", zh: "拒绝：缓存计数是最终一致的；准入绝不能依赖读缓存" }, correct: true, why: { en: "A stale \"full\" would wrongly reject users after a cancellation; the script is already O(1).", zh: "陈旧的“满员”会在有人取消后错误拒绝用户；脚本本身已是 O(1)。" } },
        { id: "b", text: { en: "Accept: fewer Redis calls is always better", zh: "接受：Redis 调用越少越好" }, correct: false, why: { en: "Correctness of the decision beats a micro-optimisation.", zh: "决策的正确性胜过微优化。" } },
        { id: "c", text: { en: "Accept, but only for the L1 cache", zh: "接受，但只用 L1 缓存" }, correct: false, why: { en: "L1 is the most stale layer.", zh: "L1 是最可能陈旧的层。" } },
      ],
      hints: [{ en: "What does the application.yaml comment say about admission and the read cache?", zh: "application.yaml 的注释对准入与读缓存说了什么？" }],
      explanation: { en: "\"Registration admission never reads this cache.\" — keep decisions on authoritative state.", zh: "“报名准入从不读取此缓存。”——决策要基于权威状态。" },
      refs: ["m16.read-cache-yaml"],
    },
    {
      id: "q.m17.interview-design", category: "system-design", difficulty: "l5", format: "open", lessonId: "m17-event-booking-design",
      prompt: { en: "Interview: \"Design a registration system for events with limited seats that survives a sell-out burst.\" (45 minutes, whiteboard.)", zh: "面试：“设计一个名额有限、能扛住售罄突发的活动报名系统。”（45 分钟，白板。）" },
      hints: [{ en: "Requirements → estimate → naive → atomic gate → durable fulfilment → failures → reads → observability → trade-offs.", zh: "需求 → 估算 → 朴素方案 → 原子闸门 → 持久化履约 → 故障 → 读取 → 可观测性 → 权衡。" }],
      explanation: { en: "Evaluated on structure, the identification of the hot-counter problem, correctness reasoning, failure handling and honest trade-offs.", zh: "评估结构、对热点计数器问题的识别、正确性推理、故障处理和诚实的权衡。" },
      rubric: [
        { en: "Clarifies requirements (seat model, one per user, cancel, window, payment) and ranks NFRs with correctness first", zh: "澄清需求（座位模型、每人一个、取消、窗口、支付），并把正确性放在非功能需求首位" },
        { en: "Estimates the per-event burst and identifies the hot counter / row as the core problem", zh: "估算单活动突发，指出热点计数器 / 热点行是核心问题" },
        { en: "Atomic admission (Lua or equivalent) with duplicate check first; 202 + status endpoint; identity from token", zh: "原子准入（Lua 或等价方案），先检查重复；202 + 状态接口；身份来自令牌" },
        { en: "Durable fulfilment: consumer group, one transaction with conditional UPDATE, unique index, outbox; ack after commit", zh: "持久化履约：消费者组、带条件 UPDATE 的单个事务、唯一索引、outbox；提交后确认" },
        { en: "Failure modes: unknown outcomes, pending recovery, compensation exactly once, DLQ; strong vs eventual consistency stated", zh: "故障模式：未知结果、pending 恢复、只补偿一次、DLQ；说明强一致与最终一致" },
        { en: "Reads via cache separate from admission; metrics for lag/outcomes/invariants; bottlenecks at 10×", zh: "读取经缓存且与准入分离；lag/结果/不变量的指标；10 倍流量时的瓶颈" },
      ],
      commonMistakes: [
        { en: "Jumping to Kafka/sharding before identifying the hot-key problem", zh: "还没识别热点 key 问题就跳到 Kafka/分片" },
        { en: "A distributed lock around the whole booking", zh: "在整个预订外面加分布式锁" },
        { en: "Returning \"registered\" before the durable write", zh: "在持久化写入之前就返回“已报名”" },
      ],
      modelAnswer: {
        en: "\"Let me clarify first: interchangeable seats, one active registration per user, cancellable, a registration window, no payment, and an asynchronous confirmation is acceptable if the first answer is fast. Correctness first: never oversell, no duplicates. The average load is tiny, but at opening one event can get two thousand joins a second, so the problem is one hot counter. A synchronous read-then-update races; a conditional update is correct but queues everyone on one row lock. So admission is one atomic Redis Lua script: duplicate check first so retries are idempotent, then status and window, then the counter, then decrement, add to an admitted set and append to a stream. Most of the burst gets a fast 409. The API returns 202 queued, identity from the JWT. A consumer group writes the registration in PostgreSQL — insert, conditional update on seats taken, and an outbox row in one transaction — then acknowledges. PostgreSQL is the source of truth with a check constraint and a partial unique index. Failures: a Redis timeout is unknown, the status endpoint tells the truth and retries hit the duplicate branch; a crash leaves the entry pending and XCLAIM recovers it; if the event was cancelled meanwhile we write FAILED and return the seat exactly once. Reads go through a cache that admission never uses. I'd monitor admission outcomes, stream lag and pending, confirmation latency, and invariant queries. Trade-offs: two stores, asynchronous confirmation, Redis must be durable and single-shard; next bottleneck is consumer throughput, then the hot row.\"",
        zh: "先澄清：座位可互换、每个用户一条活跃报名、可取消、有报名窗口、无支付，只要首次答复快，异步确认可以接受。正确性优先：绝不超卖、无重复。平均负载很小，但开放时单个活动每秒可能有 2 000 次报名，所以问题是一个热点计数器。同步先读后写会竞态；条件更新虽然正确，但会让所有人在一个行锁上排队。所以准入是一个原子 Redis Lua 脚本：先检查重复让重试幂等，再检查状态和窗口，然后是计数器，最后扣减、加入已准入集合并追加到 Stream。大部分突发请求快速得到 409。API 返回 202 queued，身份来自 JWT。消费者组在 PostgreSQL 中写入报名——在一个事务中插入、对 seats_taken 条件更新、写 outbox 行——然后确认。PostgreSQL 是权威数据源，带 CHECK 约束和部分唯一索引。故障：Redis 超时是未知，状态接口说出真相，重试进入重复分支；崩溃让消息保持 pending，由 XCLAIM 恢复；如果期间活动被取消，写入 FAILED 并只归还一次座位。读取经由准入从不使用的缓存。监控准入结果、Stream lag 与 pending、确认延迟和不变量查询。权衡：两个存储、异步确认、Redis 必须持久且单分片；下一个瓶颈是消费者吞吐，然后是热点行。",
      },
      followUps: [
        { en: "How would you add payment with a 10-minute hold?", zh: "如何加入带 10 分钟占座的支付？" },
        { en: "How do you rebuild Redis counters after data loss while joins continue?", zh: "在报名持续进行时，Redis 数据丢失后如何重建计数器？" },
        { en: "What changes if seats are specific (14B)?", zh: "如果座位是具体的（14B），会有什么变化？" },
      ],
      refs: ["core.admit-lua", "core.fulfill", "m17.v2-registrations"],
    },
    {
      id: "q.m17.interview-tradeoff", category: "system-design", difficulty: "l5", format: "open", lessonId: "m17-event-booking-design",
      prompt: { en: "Interview follow-up: \"Why not just use PostgreSQL with SELECT … FOR UPDATE? Isn't Redis over-engineering?\"", zh: "面试追问：“为什么不直接用 PostgreSQL 的 SELECT … FOR UPDATE？用 Redis 是不是过度设计？”" },
      hints: [{ en: "Admit when PostgreSQL alone is right; quantify the burst; name the cost you accepted.", zh: "承认什么情况下只用 PostgreSQL 是对的；量化突发；说出你接受的代价。" }],
      explanation: { en: "A mature answer defends the choice with the workload, not with fashion, and concedes the cost.", zh: "成熟的回答用工作负载而不是潮流来为选择辩护，并承认代价。" },
      rubric: [
        { en: "Concedes PostgreSQL alone is correct and simpler for low contention (appointments, most events)", zh: "承认在低争用场景（预约、大多数活动）只用 PostgreSQL 正确且更简单" },
        { en: "Explains the burst: one row lock queue, held connections, pool exhaustion affecting reads", zh: "解释突发：单行锁排队、占用连接、连接池耗尽影响读取" },
        { en: "Redis Lua gives atomic O(1) decisions and cheap rejections; PostgreSQL still decides", zh: "Redis Lua 提供原子 O(1) 决策和廉价拒绝；PostgreSQL 仍做最终决定" },
        { en: "Cost: two stores, async confirmation, recovery/compensation code, durable single-shard Redis", zh: "代价：两个存储、异步确认、恢复/补偿代码、持久的单分片 Redis" },
        { en: "Evidence and limits: concurrency tests, lab runs on one laptop", zh: "证据与局限：并发测试、在一台笔记本上的实验室运行" },
      ],
      commonMistakes: [
        { en: "Claiming PostgreSQL \"can't handle it\" without numbers", zh: "没有数字就声称 PostgreSQL“扛不住”" },
        { en: "Hiding the added complexity", zh: "隐藏增加的复杂度" },
      ],
      modelAnswer: {
        en: "\"For most events PostgreSQL alone would be fine, and simpler — a conditional update or FOR UPDATE is correct. The design targets the sell-out case: thousands of joins per second on the same row. Every one of them takes that row lock and holds a pooled connection while it waits, so the pool drains and even event-page reads start failing — and most of those requests end as 'full' anyway. The Lua script decides in memory in one atomic step and rejects the overflow for almost nothing, so PostgreSQL only sees admitted users, and it still has the final say through the conditional update and constraints. The price is real: a second store that has to be durable and single-shard, a 202 instead of an immediate confirmation, and recovery and compensation logic, which is why we test it with concurrency and fault-injection tests.\"",
        zh: "对大多数活动来说只用 PostgreSQL 就够了，而且更简单——条件更新或 FOR UPDATE 是正确的。这个设计针对售罄场景：同一行上每秒数千次报名。每个请求都要拿这把行锁，等待时还占用池中的连接，于是连接池被耗尽，连活动页面读取都开始失败——而这些请求大多最终都是“满员”。Lua 脚本在内存中一步原子决策，几乎零成本地拒绝溢出请求，所以 PostgreSQL 只处理已准入用户，并且仍通过条件更新和约束拥有最终决定权。代价是真实的：一个必须持久且单分片的第二存储、返回 202 而不是立即确认、恢复与补偿逻辑——这也是我们用并发和故障注入测试来验证它的原因。",
      },
      followUps: [
        { en: "At what traffic level would you switch from PostgreSQL-only to the Redis gate?", zh: "在什么流量水平你会从只用 PostgreSQL 切换到 Redis 闸门？" },
      ],
      refs: ["core.repo-try-reserve", "core.admit-lua"],
    },
    {
      id: "q.m17.failure-redis", category: "system-design", difficulty: "intermediate", format: "recovery", lessonId: "m17-failure-tradeoffs",
      prompt: { en: "Redis restarts **without persistence** in the middle of a sale. What does the next join for an existing event return in this design?", zh: "抢票中途 Redis **在没有持久化的情况下**重启。按此设计，对已存在活动的下一次报名返回什么？" },
      options: [
        { id: "a", text: { en: "202 — the script recreates the counter from capacity", zh: "202——脚本根据容量重建计数器" }, correct: false, why: { en: "The script never invents a counter; that could oversell.", zh: "脚本绝不凭空创建计数器；那可能超卖。" } },
        { id: "b", text: { en: "503 SEAT_COUNTER_NOT_READY (outcome NOT_EXECUTED)", zh: "503 SEAT_COUNTER_NOT_READY（outcome NOT_EXECUTED）" }, correct: true, why: { en: "NOT_READY for an existing event maps to SeatCounterNotReadyException.", zh: "已存在活动的 NOT_READY 被映射为 SeatCounterNotReadyException。" } },
        { id: "c", text: { en: "409 FULL", zh: "409 FULL" }, correct: false, why: { en: "Unknown capacity is not \"full\".", zh: "容量未知不等于“满员”。" } },
      ],
      hints: [{ en: "What does the script return when the counter key is missing?", zh: "计数器 key 缺失时脚本返回什么？" }],
      explanation: { en: "Queued admissions are also lost; hence AOF persistence and the (documented, missing) repair procedure.", zh: "排队中的准入也会丢失；因此需要 AOF 持久化和（已记录但缺失的）修复流程。" },
      refs: ["m17.join", "m16.handler-503"],
    },
    {
      id: "q.m17.bottleneck", category: "system-design", difficulty: "l4", format: "single", lessonId: "m17-failure-tradeoffs",
      prompt: { en: "Traffic grows 10× and users now wait about a minute in QUEUED during sell-outs, while admission latency is still low. What is the most likely bottleneck?", zh: "流量增长 10 倍，售罄时用户在 QUEUED 状态等待约一分钟，而准入延迟仍然很低。最可能的瓶颈是什么？" },
      options: [
        { id: "a", text: { en: "Fulfilment throughput: ~10 confirmations/s per consumer instance", zh: "履约吞吐：每个消费者实例约每秒 10 个确认" }, correct: true, why: { en: "Poll every second, batch of 10; stream lag grows.", zh: "每秒轮询一次、每批 10 条；Stream lag 增长。" } },
        { id: "b", text: { en: "The Lua script", zh: "Lua 脚本" }, correct: false, why: { en: "Admission latency is still low.", zh: "准入延迟仍然很低。" } },
        { id: "c", text: { en: "The read cache", zh: "读缓存" }, correct: false, why: { en: "Reads are not on the confirmation path.", zh: "读取不在确认路径上。" } },
      ],
      hints: [{ en: "Which dashboard panel would show it? (03: Unread lag.)", zh: "哪个仪表盘面板能显示它？（03：Unread lag。）" }],
      explanation: { en: "Add consumer instances or larger batches; watch the hot PostgreSQL row next.", zh: "增加消费者实例或加大批量；接下来关注 PostgreSQL 热点行。" },
    },
    {
      id: "q.m17.transfer-ticket", category: "system-design", difficulty: "l4", format: "decision", lessonId: "m17-transfer-exercises",
      prompt: { en: "A ticket site sells **specific** seats (row 14, seat B) with a 10-minute payment window. Which change to the event design is essential?", zh: "一个票务网站出售**具体**座位（14 排 B 座），支付窗口 10 分钟。对活动设计而言，哪个改动是必需的？" },
      options: [
        { id: "a", text: { en: "Replace the counter with per-seat reservations that expire (e.g. SET NX PX or a conditional UPDATE on the seat row) and release unpaid holds", zh: "把计数器换成会过期的按座位预留（如 SET NX PX 或对座位行的条件 UPDATE），并释放未支付的占座" }, correct: true, why: { en: "Inventory is identity-based and holds need expiry.", zh: "库存基于身份，占座需要过期。" } },
        { id: "b", text: { en: "Keep the single seat counter", zh: "保留单个座位计数器" }, correct: false, why: { en: "A counter cannot tell which seat is taken.", zh: "计数器无法区分哪个座位被占。" } },
        { id: "c", text: { en: "Remove idempotency because seats are unique", zh: "因为座位唯一，去掉幂等" }, correct: false, why: { en: "Retries still happen; idempotency stays.", zh: "重试仍会发生；幂等必须保留。" } },
      ],
      hints: [{ en: "Counter inventory vs identity inventory.", zh: "计数型库存 vs 身份型库存。" }],
      explanation: { en: "Contention spreads per seat; the database keeps a unique constraint on active (event, seat) tickets.", zh: "争用按座位分散；数据库对活跃的（活动、座位）票保留唯一约束。" },
    },
    {
      id: "q.m17.transfer-queue", category: "system-design", difficulty: "intermediate", format: "multi", lessonId: "m17-transfer-exercises",
      prompt: { en: "Designing a distributed task queue on Redis Streams: which mappings are correct? (Select all.)", zh: "基于 Redis Streams 设计分布式任务队列：哪些映射正确？（多选）" },
      options: [
        { id: "a", text: { en: "Pending entry list ≈ tasks currently leased to a worker", zh: "pending 列表 ≈ 当前租给 worker 的任务" }, correct: true, why: { en: "Delivered, not yet acknowledged.", zh: "已投递、尚未确认。" } },
        { id: "b", text: { en: "min-idle + XCLAIM ≈ visibility timeout / lease expiry", zh: "min-idle + XCLAIM ≈ 可见性超时 / 租约过期" }, correct: true, why: { en: "An idle task is reclaimed by another worker.", zh: "空闲任务被另一个 worker 回收。" } },
        { id: "c", text: { en: "XACK before running the task makes it exactly-once", zh: "执行任务前 XACK 就能实现恰好一次" }, correct: false, why: { en: "That makes it at-most-once: a crash loses the task.", zh: "那是至多一次：崩溃会丢任务。" } },
        { id: "d", text: { en: "Tasks must be idempotent because delivery is at-least-once", zh: "因为投递是至少一次，任务必须幂等" }, correct: true, why: { en: "Reclaimed tasks may run twice.", zh: "被回收的任务可能执行两次。" } },
      ],
      hints: [{ en: "When should the ack happen?", zh: "确认应在什么时候发生？" }],
      explanation: { en: "The same rules as the registration consumer: ack after the effect, idempotent effects, dead letter after max attempts.", zh: "与报名消费者相同的规则：效果完成后确认、效果幂等、超过最大次数进入死信。" },
    },
    {
      id: "q.m17.interview-flash-sale", category: "system-design", difficulty: "l5", format: "open", lessonId: "m17-transfer-exercises",
      prompt: { en: "Interview: \"Design a flash sale: 1 000 units of a phone, one per customer, payment within 5 minutes.\" Explain what you reuse from your event system and what you change.", zh: "面试：“设计一次秒杀：1 000 台手机，每人限购一台，5 分钟内付款。”说明你从活动系统中复用了什么、改了什么。" },
      hints: [{ en: "Same gate, plus holds with expiry and payment saga.", zh: "相同的闸门，加上带过期的占用和支付 saga。" }],
      explanation: { en: "Strong answers reuse the atomic gate and idempotency, and add holds, expiry, payment idempotency and edge protection.", zh: "好的回答复用原子闸门和幂等，并加入占用、过期、支付幂等和边缘防护。" },
      rubric: [
        { en: "Reuse: atomic Lua admission (duplicate → window → stock → decrement + enqueue), fast sold-out answer, async durable order", zh: "复用：原子 Lua 准入（重复 → 窗口 → 库存 → 扣减 + 入队）、快速售罄答复、异步持久化订单" },
        { en: "Change: admission creates a HOLD with an expiry; unpaid holds are released exactly once by a scheduler (compensation)", zh: "改动：准入创建带过期时间的占用（HOLD）；未支付的占用由调度器只释放一次（补偿）" },
        { en: "Payment: idempotency key, webhook handling, order state machine HELD → PAID / EXPIRED", zh: "支付：幂等键、webhook 处理、订单状态机 HELD → PAID / EXPIRED" },
        { en: "Edge: rate limiting, bot protection, queue/waiting room for extreme bursts", zh: "边缘：限流、防机器人、极端突发时的排队/候场室" },
        { en: "Database constraints and invariants (stock ≥ 0, one active order per user) + metrics", zh: "数据库约束与不变量（库存 ≥ 0、每用户一个活跃订单）+ 指标" },
      ],
      commonMistakes: [
        { en: "Decrementing stock only after payment (everyone pays, most get refunds)", zh: "只在付款后扣库存（所有人都付款，大多数人被退款）" },
        { en: "Forgetting that hold expiry and payment success can race", zh: "忘记占用过期与支付成功可能发生竞争" },
      ],
      modelAnswer: {
        en: "\"I'd keep the core of my event system: one atomic Lua script decides — duplicate first, sale window, stock — and only then decrements, records the customer and enqueues, so most of the burst gets an instant sold-out and Redis does the contention. What changes is payment. Admission now creates a hold with a five-minute expiry instead of a confirmed registration; the order goes HELD, then PAID or EXPIRED. A scheduler releases expired holds and returns the unit exactly once — the same compensation idea as my release-and-ack script — and the payment callback and the expiry must race safely, so both are conditional updates on the order state. Payments carry an idempotency key. At the edge I'd add rate limiting and bot protection. The database still has the last word: stock can't go below zero and one active order per customer.\"",
        zh: "我会保留活动系统的核心：一个原子 Lua 脚本做决策——先查重复，再查销售窗口和库存——然后才扣减、记录客户并入队，这样大部分突发请求立即得到售罄答复，争用由 Redis 承担。变化在于支付。准入现在创建一个 5 分钟过期的占用，而不是已确认的报名；订单经历 HELD，然后 PAID 或 EXPIRED。调度器释放过期的占用并只归还一次库存——与我的 release-and-ack 脚本是同一补偿思想——支付回调与过期必须安全竞争，所以两者都是对订单状态的条件更新。支付带幂等键。边缘层加限流和防机器人。数据库仍有最终决定权：库存不能低于零，每个客户只有一个活跃订单。",
      },
      followUps: [
        { en: "The payment succeeds one second after the hold expired. What happens?", zh: "支付在占用过期一秒后成功了。会发生什么？" },
        { en: "How do you show a fair waiting room to 1 million users?", zh: "如何为 100 万用户提供公平的候场室？" },
      ],
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m17.first-five", topic: "system-design", front: { en: "First five minutes of a design interview?", zh: "设计面试的前五分钟做什么？" }, back: { en: "Clarify functional scope, rank non-functional requirements, estimate the peak, and state the core problem before drawing boxes.", zh: "澄清功能范围、给非功能需求排序、估算峰值，并在画框之前说出核心问题。" } },
    { id: "fc.m17.hot-key", topic: "system-design", front: { en: "What is the core problem of event booking?", zh: "活动预订的核心问题是什么？" }, back: { en: "A burst of requests on one counter / row (hot key), not data volume.", zh: "单个计数器 / 行上的请求突发（热点 key），而不是数据量。" } },
    { id: "fc.m17.202", topic: "system-design", front: { en: "Why 202 QUEUED for a join?", zh: "为什么报名返回 202 QUEUED？" }, back: { en: "Admission is a fast gate; the authoritative registration is written asynchronously and can still fail. The client polls the status endpoint.", zh: "准入是快速闸门；权威报名异步写入，仍可能失败。客户端轮询状态接口。" }, ref: "m17.join" },
    { id: "fc.m17.defence", topic: "system-design", front: { en: "Defence in depth against overselling?", zh: "防超卖的纵深防御？" }, back: { en: "Lua counter → conditional UPDATE `seats_taken < capacity` → CHECK constraint; plus the partial unique index for duplicates.", zh: "Lua 计数器 → 条件 UPDATE `seats_taken < capacity` → CHECK 约束；另有部分唯一索引防重复。" }, ref: "core.repo-try-reserve" },
    { id: "fc.m17.consistency", topic: "system-design", front: { en: "Strong vs eventual in this design?", zh: "此设计中的强一致与最终一致？" }, back: { en: "Strong: seat and uniqueness invariants. Eventual: QUEUED → CONFIRMED, registeredCount on pages, notifications, cache.", zh: "强一致：座位与唯一性不变量。最终一致：QUEUED → CONFIRMED、页面 registeredCount、通知、缓存。" } },
    { id: "fc.m17.counter-vs-identity", topic: "system-design", front: { en: "Counter inventory vs identity inventory?", zh: "计数型库存 vs 身份型库存？" }, back: { en: "Counter: interchangeable units (events, coupons, flash sale). Identity: specific units (seat 14B, 10:00 slot) — reserve per item, contention spreads.", zh: "计数型：可互换单位（活动、优惠券、秒杀）。身份型：具体单位（14B 座、10:00 时段）——按项预留，争用分散。" } },
    { id: "fc.m17.hold", topic: "system-design", front: { en: "What does payment add to booking?", zh: "支付给预订增加了什么？" }, back: { en: "A hold with expiry, an order state machine, idempotent payment callbacks and exactly-once release of expired holds.", zh: "带过期的占用、订单状态机、幂等的支付回调，以及对过期占用的只释放一次。" } },
    { id: "fc.m17.task-queue", topic: "system-design", front: { en: "Task-queue lease in Redis Streams terms?", zh: "用 Redis Streams 术语描述任务队列租约？" }, back: { en: "Pending entry = leased task; min-idle + XCLAIM = visibility timeout; XACK = done; max attempts → dead letter.", zh: "pending 消息 = 已租出任务；min-idle + XCLAIM = 可见性超时；XACK = 完成；超过最大次数 → 死信。" } },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m17-nfr", en: "Non-functional requirement (NFR)", zh: "非功能需求", definition: { en: "A quality the system must have (correctness, availability, latency, durability, privacy) rather than a feature.", zh: "系统必须具备的质量属性（正确性、可用性、延迟、持久性、隐私），而不是功能。" }, projectExample: { en: "\"Never oversell\" ranks above \"answer in 50 ms\".", zh: "“绝不超卖”优先于“50 毫秒内答复”。" }, lessonIds: ["m17-requirements-estimation"] },
    { id: "g.m17-hot-key", en: "Hot key / hot row", zh: "热点 key / 热点行", definition: { en: "A single key or row that receives a disproportionate share of writes, serialising requests.", zh: "承受不成比例写入、导致请求串行化的单个 key 或行。" }, projectExample: { en: "`groupevent:{id}:seats` and the event's `group_events` row during a sell-out.", zh: "售罄期间的 `groupevent:{id}:seats` 和该活动的 `group_events` 行。" }, lessonIds: ["m17-requirements-estimation", "m17-event-booking-design"] },
    { id: "g.m17-hld-lld", en: "HLD / LLD", zh: "高层设计 / 底层设计", definition: { en: "High-level design: components and data flow. Low-level design: APIs, schemas, algorithms, transaction boundaries.", zh: "高层设计：组件与数据流。底层设计：API、表结构、算法、事务边界。" }, projectExample: { en: "HLD: API → Redis gate → stream → consumer → PostgreSQL. LLD: the Lua checks order, `tryReserveSeat`, the partial unique index.", zh: "HLD：API → Redis 闸门 → Stream → 消费者 → PostgreSQL。LLD：Lua 检查顺序、`tryReserveSeat`、部分唯一索引。" }, lessonIds: ["m17-event-booking-design"] },
    { id: "g.m17-defence-in-depth", en: "Defence in depth", zh: "纵深防御", definition: { en: "Enforcing one invariant at several independent layers so a bug in one does not break it.", zh: "在多个独立层面执行同一不变量，使某一层的 bug 不会破坏它。" }, projectExample: { en: "Lua counter, conditional UPDATE and CHECK constraint all prevent overselling.", zh: "Lua 计数器、条件 UPDATE 和 CHECK 约束都防止超卖。" }, lessonIds: ["m17-event-booking-design"] },
    { id: "g.m17-consistency-model", en: "Strong vs eventual consistency", zh: "强一致与最终一致", definition: { en: "Strong: every read reflects the latest committed write. Eventual: replicas or views converge after a delay.", zh: "强一致：每次读取都反映最新提交的写入。最终一致：副本或视图在延迟后收敛。" }, projectExample: { en: "Seat invariants strong; registeredCount on pages eventual (about 1–5 s).", zh: "座位不变量强一致；页面上的 registeredCount 最终一致（约 1–5 秒）。" }, lessonIds: ["m17-failure-tradeoffs"] },
    { id: "g.m17-hold-expiry", en: "Hold with expiry", zh: "带过期的占用", definition: { en: "A temporary reservation that becomes final on confirmation (e.g. payment) or is released automatically after a timeout.", zh: "一种临时预留：确认（如支付）后成为最终结果，超时后自动释放。" }, projectExample: { en: "Not in this project (no payment); used in the flash-sale and ticket transfer exercises.", zh: "本项目中没有（无支付）；用于秒杀和票务迁移练习。" }, lessonIds: ["m17-transfer-exercises"] },
  ],
}

export default bundle
