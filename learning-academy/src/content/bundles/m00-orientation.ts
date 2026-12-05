import type { ContentBundle } from "../schema"

/**
 * Module m00 — Project Orientation.
 * The product, the business problem behind Group Event registration, the services, the stack,
 * the architecture evolution (from git history) and how to navigate the repository.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m00-product
    {
      id: "m00-product",
      moduleId: "m00",
      order: 10,
      title: { en: "The product: from \"Where should I go?\" to a real trip", zh: "产品本身：从“去哪儿？”到一次真实的出行" },
      depth: "concept",
      estMinutes: 20,
      prereqs: [],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Before any Redis, Kafka or cache, there is a **person** who wants to go outdoors this weekend. Outdoor Trip Companion is an AI-assisted planner for **real** outdoor trips. Its journey is:\n\n**Discover → Plan → Prepare → Finish preparation → a saved Plan → Go in real life → Remember → optionally share back to Discover.**\n\nGroup Events (FEATURE-015) add one more need: *\"I don't want to go alone — is there an organised outing I can join, and do I actually have a seat?\"* Every backend decision in this academy exists to answer that last question **honestly and correctly** under load.",
        zh: "在 Redis、Kafka、缓存之前，先有一个**人**：他想在这个周末去户外。Outdoor Trip Companion 是一个面向**真实**户外出行的 AI 辅助规划工具。它的用户旅程是：\n\n**Discover → Plan → Prepare → Finish preparation → 保存的 Plan → 线下真实出行 → Remember → 可选地分享回 Discover。**\n\nGroup Events（FEATURE-015）增加了一个新需求：*“我不想一个人去——有没有组织好的活动可以加入？我到底有没有拿到座位？”* 本学院里的每一个后端决策，都是为了在高负载下**诚实且正确地**回答最后这个问题。",
      },
      prerequisiteKnowledge: {
        en: "None. This is the starting lesson. It helps to have opened the app once (Local Demo: `scripts/demo-up.sh`) and clicked **Events**.",
        zh: "无。这是第一课。如果你曾经打开过应用（Local Demo：`scripts/demo-up.sh`）并点过 **Events**，会更容易理解。",
      },
      solution: {
        en: "**Read the product requirements first, the code second.** The PRD (`docs/PRODUCT_REQUIREMENTS.md`) is the highest source of truth in this repository (see `CLAUDE.md`). Three rules from it shape the whole backend:\n\n1. **Backend-owned events.** Only administrators (realm role `event-admin`) create or cancel events, through the backend. The frontend never calls `POST /api/group-events`.\n2. **Public discovery, authenticated action.** Anyone can read the event list and one event; joining, status, *My events* and cancelling need a token.\n3. **Registration is asynchronous and honest.** An accepted request (`202`, `QUEUED`) means *being processed*, never *registered*. The UI never confirms optimistically, never treats a timeout or `503` as proof of anything, and polls a status endpoint that is the single source of truth.\n\nRule 3 is the seed of the whole architecture: if the system may answer \"queued\" instead of \"registered\", it can decide admission very fast and write the durable record a moment later.\n\nOther product facts you should be able to state: seat counts are **persisted registration counts (eventually consistent), never live availability**; the homepage events (Stawamus Chief, Lynn Canyon, …) are **demonstration records** created by the Local Demo seed and labelled *Demo event*; a failed read is an error state with *Try again*, never an empty list or fake data.",
        zh: "**先读产品需求，再读代码。** PRD（`docs/PRODUCT_REQUIREMENTS.md`）是这个仓库里最高级别的事实来源（见 `CLAUDE.md`）。其中三条规则决定了整个后端：\n\n1. **活动由后端管理。** 只有管理员（realm role `event-admin`）能通过后端创建或取消活动。前端从不调用 `POST /api/group-events`。\n2. **公开浏览，登录后操作。** 任何人都能读活动列表和单个活动；报名、查询状态、*My events* 和取消报名都需要 Token。\n3. **报名是异步且诚实的。** 被接受的请求（`202`、`QUEUED`）表示*正在处理*，绝不表示*已报名*。UI 从不乐观确认，从不把超时或 `503` 当成任何结论，而是轮询一个作为唯一事实来源的状态接口。\n\n第 3 条是整个架构的种子：既然系统可以回答“排队中”而不是“已报名”，它就可以非常快地做出准入决定，稍后再写入持久记录。\n\n你还应该能说出这些产品事实：座位数是**已持久化的报名数（最终一致），绝不是实时余量**；首页的活动（Stawamus Chief、Lynn Canyon……）是 Local Demo 种子数据创建的**演示记录**，标有 *Demo event*；读取失败时显示带 *Try again* 的错误状态，绝不显示空列表或假数据。",
      },
      solutionMermaid: `flowchart LR
  D[Discover] --> P[Plan]
  P --> PR[Prepare]
  PR --> F[Finish preparation]
  F --> SP[Saved Plan]
  SP --> G[Go in real life]
  G --> R[Remember]
  R -.optional.-> D
  D -.FEATURE-015.-> E[Group Events: browse, join, status, cancel]`,
      sourceRefs: [
        {
          ref: "m00.prd-journey",
          note: {
            en: "The journey is the product's spine. Notice that \"Go in real life\" is explicitly *not* a software feature: the product prepares people for real trips, it does not simulate them.",
            zh: "用户旅程是产品的主干。注意“Go in real life”被明确说明*不是*软件功能：产品帮助人们为真实出行做准备，而不是模拟出行。",
          },
        },
        {
          ref: "m00.prd-group-events",
          note: {
            en: "Read every bullet as a backend requirement: admin-only creation (authorization), public reads that carry no personal data (security), `202 QUEUED` is not \"registered\" (asynchronous design), `WAITLISTED` only when the backend reports it (honest states), seat counts are eventually consistent (caching).",
            zh: "把每一条都当成后端需求来读：仅管理员可创建（授权）、公开读取不含个人数据（安全）、`202 QUEUED` 不等于“已报名”（异步设计）、只有后端报告时才显示 `WAITLISTED`（诚实的状态）、座位数最终一致（缓存）。",
          },
        },
      ],
      recall: [
        { prompt: { en: "Name the eight stages of the product journey in order.", zh: "按顺序说出产品旅程的八个阶段。" }, answer: { en: "Discover → Plan → Prepare → Finish preparation → saved Plan → Go in real life → Remember → optionally share back to Discover.", zh: "Discover → Plan → Prepare → Finish preparation → 保存的 Plan → 线下真实出行 → Remember → 可选地分享回 Discover。" } },
        { prompt: { en: "What does a `202 QUEUED` answer to a join mean to the user, and what does it NOT mean?", zh: "对报名请求返回 `202 QUEUED`，对用户意味着什么？不意味着什么？" }, answer: { en: "It means the request was accepted and is being processed. It does not mean the person is registered; only the status endpoint reporting `CONFIRMED` means that.", zh: "表示请求已被接受、正在处理。它不表示已报名；只有状态接口返回 `CONFIRMED` 才表示已报名。" } },
        { prompt: { en: "Who can create a Group Event?", zh: "谁可以创建 Group Event？" }, answer: { en: "Only an administrator with realm role `event-admin`, through the backend API. The frontend has no creation UI and never calls the create endpoint.", zh: "只有拥有 realm role `event-admin` 的管理员通过后端 API 创建。前端没有创建界面，也从不调用创建接口。" } },
      ],
      quizIds: ["q.m00.journey-order", "q.m00.group-event-who-creates", "q.m00.queued-meaning"],
      summary: {
        keyPoints: [
          { en: "The PRD is the highest source of truth; code implements it, docs describe it.", zh: "PRD 是最高级别的事实来源；代码实现它，文档描述它。" },
          { en: "Group Events: admin-created, publicly readable, joined by signed-in users.", zh: "Group Events：管理员创建、公开可读、登录用户报名。" },
          { en: "Asynchronous registration: `202 QUEUED` means processing, not registered.", zh: "异步报名：`202 QUEUED` 表示处理中，不是已报名。" },
          { en: "Seat counts are eventually consistent planning figures, not live availability.", zh: "座位数是最终一致的规划数据，不是实时余量。" },
        ],
        misconceptions: [
          { en: "\"The frontend creates events.\" — It never does; creation is an admin-only backend API.", zh: "“前端创建活动。”——从不；创建是仅限管理员的后端 API。" },
          { en: "\"The homepage events are real organised outings.\" — They are labelled demonstration records seeded by the Local Demo.", zh: "“首页的活动是真实组织的出行。”——它们是 Local Demo 种子创建、带标识的演示记录。" },
        ],
      },
      glossary: ["g.m00-group-event", "g.m00-source-of-truth"],
    },

    // ------------------------------------------------------------------ m00-registration-problem (CORE)
    {
      id: "m00-registration-problem",
      moduleId: "m00",
      order: 20,
      title: { en: "The registration problem: limited seats, many people, one honest answer", zh: "报名问题：座位有限、人很多、答案必须诚实" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m00-product"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An organiser publishes a Saturday hike on the Stawamus Chief with **12 seats**. Registration opens at 9:00. By 9:00:01, **200 people** have pressed **Join**. Some press it twice; some lose their mobile connection halfway; one opens two tabs.\n\nThe business needs four guarantees:\n\n1. **Never oversell.** At most 12 people end up registered — not 13, ever.\n2. **One person, one seat.** Pressing Join five times, or from two tabs, still holds one seat.\n3. **Respect the rules.** No joins before registration opens, after it closes, or for a cancelled event.\n4. **Tell the truth.** The person must eventually learn the real outcome — confirmed, rejected (full / closed / cancelled) — and must never be told \"you're in\" when they are not.\n\nAnd one quality requirement: under the burst, the service must keep answering quickly instead of making 200 requests wait on each other.\n\nThis lesson is about the **problem**. The rest of the academy is about how the solution evolved.",
        zh: "组织者发布了一个周六徒步活动：Stawamus Chief，**12 个座位**。报名 9:00 开放。到 9:00:01，已经有 **200 人**点击了 **Join**。有人点了两次；有人手机网络中途断了；有人开了两个标签页。\n\n业务需要四个保证：\n\n1. **绝不超卖。** 最终最多 12 人报名成功——永远不会是 13 人。\n2. **一人一座。** 点五次 Join 或用两个标签页，也只占一个座位。\n3. **遵守规则。** 报名开放前、截止后或活动取消后都不能报名。\n4. **说真话。** 用户最终必须知道真实结果——已确认、被拒绝（满员 / 已截止 / 已取消）——绝不能在没报上时告诉他“你报上了”。\n\n还有一个质量要求：在突发流量下，服务必须持续快速响应，而不是让 200 个请求互相等待。\n\n本课讲的是**问题本身**。学院其余部分讲的是解决方案如何演进。",
      },
      prerequisiteKnowledge: {
        en: "You need the product rules from *The product* (especially: `202 QUEUED` is not \"registered\"). It helps to know what a database row lock is and what a race condition is; both are explained properly in Modules 02 and 04, so a rough idea is enough here: **a race** happens when two actors read the same state, both decide, and both act, so one decision is based on stale data.",
        zh: "你需要先掌握《产品本身》中的产品规则（尤其是：`202 QUEUED` 不等于“已报名”）。了解数据库行锁和竞态条件会有帮助；两者会在模块 02 和 04 详细讲解，这里有个大概印象即可：**竞态（race）**是指两个参与者读到同一个状态、各自做出决定、各自执行，于是其中一个决定基于过期数据。",
      },
      naive: {
        explanation: {
          en: "The first idea most people write is **check, then act**, in application code: read how many seats are taken, compare with capacity, then insert a registration and increment the counter. It reads naturally and passes every single-user test.",
          zh: "大多数人写出的第一个版本是在应用代码里**先检查、再执行**：读取已占座位数，与容量比较，然后插入报名记录并增加计数。代码读起来很自然，所有单用户测试也都能通过。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive registration (NOT project code): check-then-act across two statements", zh: "朴素报名（非项目代码）：跨两条语句的检查再执行" },
          code: `// Hypothetical first draft — the version this project deliberately never shipped
@Transactional
public Registration join(UUID eventId, String subject) {
    GroupEvent event = events.findById(eventId).orElseThrow();      // 1. read seatsTaken = 11
    if (registrations.existsActive(eventId, subject)) {              // 2. duplicate check (also a read)
        return registrations.findActive(eventId, subject);
    }
    if (event.getSeatsTaken() >= event.getCapacity()) {              // 3. decide on what we read
        throw new EventFullException();
    }
    event.setSeatsTaken(event.getSeatsTaken() + 1);                  // 4. write 12
    return registrations.save(new Registration(eventId, subject));   // 5. insert
}`,
        },
      },
      failure: {
        explanation: {
          en: "With 11 of 12 seats taken, requests A and B both execute step 1 and read `seatsTaken = 11`. Both pass step 3. Both write `12` and both insert a registration: **13 people for 12 seats**, and the counter even claims 12 (a *lost update*). The duplicate check has the same gap: two clicks from one user both see \"not registered\" before either insert commits. PostgreSQL's default `READ COMMITTED` isolation does not prevent this, because each statement sees the latest committed data **at the moment it runs**, and nothing ties step 3's decision to step 4's write.\n\nNotice what is *not* the problem: every individual statement is correct. The bug is the **gap between the decision and the action**.",
          zh: "12 个座位已占 11 个时，请求 A 和 B 都执行第 1 步，读到 `seatsTaken = 11`，都通过第 3 步，都写入 `12` 并各插入一条报名：**12 个座位 13 个人**，而且计数器还显示 12（*丢失更新（lost update）*）。去重检查有同样的间隙：同一用户的两次点击在任何插入提交之前都看到“未报名”。PostgreSQL 默认的 `READ COMMITTED` 隔离级别防不住这个问题，因为每条语句只看到**它执行那一刻**已提交的数据，而第 3 步的决定和第 4 步的写入之间没有任何绑定。\n\n注意问题*不在*哪里：每条语句单独看都是正确的。问题在于**决策和执行之间的间隙**。",
        },
        playgroundId: "a-db-concurrency",
        mermaid: `sequenceDiagram
  participant A as Request A
  participant DB as PostgreSQL
  participant B as Request B
  A->>DB: SELECT seats_taken (=11)
  B->>DB: SELECT seats_taken (=11)
  A->>DB: UPDATE seats_taken = 12, INSERT registration
  B->>DB: UPDATE seats_taken = 12, INSERT registration
  Note over DB: 13 registrations, counter says 12`,
      },
      solution: {
        en: "The repository solved this in **stages**, and each stage is visible in git history.\n\n**Stage 1 — database-first, correct but contended (commit `f5198ea`, 2026-11-24).** The decision moved *into* one SQL statement: `UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = ? AND status = 'OPEN' AND seats_taken < capacity AND <window>` (`GroupEventRepository#tryReserveSeat`). PostgreSQL row-locks the event row for that statement and re-checks the `WHERE` after waiting, so it **cannot oversell**: the 13th update returns `0 rows`. A partial unique index stops duplicate active registrations. The join was synchronous: insert `PENDING`, reserve, confirm — all in one transaction.\n\nThe cost is **contention**: every join for one popular event updates the **same row**, so they queue on one row lock while each holds a pooled connection (Hikari's default pool is 10). The repository's decision record (`docs/engineering-decisions.md` D3) honestly states that *why* this alternative was replaced is **not recorded**; the reasoning above is the standard hot-row argument, not a measured incident.\n\n**Stage 2 — Redis gate, PostgreSQL decides (2026-11-25 to 2026-11-29, consolidated in `3b7cd96`).** A Redis Lua script (`admit-group-event.lua`) decides duplicate, eligibility and seat **atomically in memory** and appends the admission to a Redis Stream. The HTTP call returns **`202 QUEUED`** in milliseconds. A background consumer then runs the *same* conditional `UPDATE` in PostgreSQL (`RegistrationFulfillmentService#fulfill`), which stays the **authoritative** barrier. If PostgreSQL refuses, the registration ends `FAILED` with a reason and the Redis seat is compensated.\n\nSo capacity is protected **twice** by independent mechanisms (D3), duplicates are refused by both Redis (`DUPLICATE`) and a unique index, and honesty is guaranteed by the status endpoint (`GET …/registrations/me`) being the only thing allowed to say `CONFIRMED`.\n\nLater stages (multi-layer read cache, Kafka/Debezium, outbox/inbox) did **not** change admission; they made reads cheaper and made registration facts available to other services. See *Architecture tour*.",
        zh: "仓库是**分阶段**解决这个问题的，每个阶段都能在 git 历史中看到。\n\n**阶段 1——数据库优先：正确但有争用（commit `f5198ea`，2026-11-24）。** 决策被挪进了一条 SQL 语句：`UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = ? AND status = 'OPEN' AND seats_taken < capacity AND <时间窗口>`（`GroupEventRepository#tryReserveSeat`）。PostgreSQL 在这条语句执行时对活动行加行锁，并在等待后重新评估 `WHERE`，所以它**不可能超卖**：第 13 次更新返回 `0 rows`。部分唯一索引（partial unique index）阻止重复的有效报名。当时的报名是同步的：插入 `PENDING`、预留座位、确认——都在一个事务里。\n\n代价是**争用（contention）**：同一热门活动的每次报名都更新**同一行**，于是它们在一个行锁上排队，同时每个请求都占着一个连接池连接（Hikari 默认池大小为 10）。仓库的决策记录（`docs/engineering-decisions.md` D3）坦诚地写明：替换这一方案的*原因***没有记录**；上面的推理是标准的热点行论证，而不是实测到的事故。\n\n**阶段 2——Redis 做闸门，PostgreSQL 做决定（2026-11-25 至 2026-11-29，在 `3b7cd96` 中整合）。** 一个 Redis Lua 脚本（`admit-group-event.lua`）在内存中**原子地**判断重复、资格和座位，并把准入写入 Redis Stream。HTTP 调用在几毫秒内返回 **`202 QUEUED`**。随后后台消费者在 PostgreSQL 中执行*同样的*条件 `UPDATE`（`RegistrationFulfillmentService#fulfill`），它仍是**权威**屏障。如果 PostgreSQL 拒绝，报名以带原因的 `FAILED` 结束，并补偿 Redis 座位。\n\n因此容量被两个独立机制**双重**保护（D3），重复由 Redis（`DUPLICATE`）和唯一索引共同拒绝，而诚实性由状态接口（`GET …/registrations/me`）保证——只有它可以说 `CONFIRMED`。\n\n后续阶段（多级读缓存、Kafka/Debezium、outbox/inbox）**没有**改变准入；它们让读取更便宜，并让报名事实可以被其他服务使用。见《架构导览》。",
      },
      solutionMermaid: `flowchart LR
  U[200 users press Join] --> C[GroupEventController.join]
  C --> L{Redis Lua admission}
  L -->|FULL / NOT_OPEN / CLOSED / CANCELLED| R409[409 with reason]
  L -->|ADMITTED| Q[202 QUEUED]
  L -->|DUPLICATE| CUR[current state: 202 QUEUED or 200 CONFIRMED]
  L -->|XADD| S[(Redis Stream)]
  S --> W[Consumer: RegistrationFulfillmentService.fulfill]
  W -->|conditional UPDATE ok| OK[(PostgreSQL CONFIRMED)]
  W -->|0 rows| FAIL[FAILED with reason + compensate Redis seat]
  Q -.poll.-> ST[GET registrations/me = truth]`,
      sourceRefs: [
        {
          ref: "m00.try-reserve-seat",
          note: {
            en: "This one statement *is* the decision: the check (`seats_taken < capacity`, status, window) and the write (`seats_taken + 1`) are the same atomic read-modify-write. It returns the number of rows changed: `1` = seat reserved, `0` = refused. It was the whole join in stage 1, and it is still the authoritative barrier in stage 2.",
            zh: "这一条语句*就是*决策：检查（`seats_taken < capacity`、状态、时间窗口）和写入（`seats_taken + 1`）是同一个原子的“读-改-写”。它返回被修改的行数：`1` = 预留成功，`0` = 被拒绝。在阶段 1 它就是整个报名逻辑，在阶段 2 它仍是权威屏障。",
          },
          io: {
            input: { en: "eventId, now (application clock).", zh: "eventId、now（应用时钟）。" },
            output: { en: "int: rows updated (0 or 1).", zh: "int：更新的行数（0 或 1）。" },
            sideEffects: { en: "seats_taken + 1 and updated_at on success.", zh: "成功时 seats_taken + 1 并更新 updated_at。" },
            transaction: { en: "Runs inside the caller's transaction (fulfill uses a TransactionTemplate); the row lock is held until that transaction ends.", zh: "在调用方事务内执行（fulfill 使用 TransactionTemplate）；行锁一直持有到该事务结束。" },
            failure: { en: "Never oversells: concurrent updates of the same row wait and re-check the WHERE clause under READ COMMITTED.", zh: "绝不超卖：同一行的并发更新会等待，并在 READ COMMITTED 下重新检查 WHERE 条件。" },
          },
        },
        {
          ref: "m00.controller-join",
          note: {
            en: "The HTTP contract of stage 2 in four lines: the identity comes only from the JWT (`validate(jwt)` returns the `sub`), the service decides, and the controller maps `QUEUED` to **202 Accepted** and every other successful state (for example a retry that finds `CONFIRMED`) to **200 OK**. Rejections never reach this line: they are exceptions mapped to 409/404/503 by `GroupEventExceptionHandler` (Module 03).",
            zh: "阶段 2 的 HTTP 契约就在这四行：身份只来自 JWT（`validate(jwt)` 返回 `sub`），由服务做决定，Controller 把 `QUEUED` 映射为 **202 Accepted**，把其他成功状态（例如重试时发现已 `CONFIRMED`）映射为 **200 OK**。拒绝根本不会走到这一行：它们是异常，由 `GroupEventExceptionHandler` 映射为 409/404/503（模块 03）。",
          },
          highlight: [101, 102, 103, 104],
        },
        {
          ref: "m00.prd-group-events",
          note: {
            en: "The requirement that made asynchronous admission acceptable: \"An accepted request (`202`, `QUEUED`) means 'being processed', never 'registered'\". Without this product decision, the system would have to confirm synchronously and could not move the decision off the database's critical path.",
            zh: "让异步准入成为可接受方案的需求：“被接受的请求（`202`、`QUEUED`）表示‘正在处理’，绝不表示‘已报名’”。如果没有这个产品决策，系统就必须同步确认，也就无法把决策从数据库的关键路径上移走。",
          },
        },
      ],
      extraCode: [
        {
          lang: "java",
          caption: { en: "Stage 1 as it was (simplified from `git show f5198ea:…/EventRegistrationService.java`, 2026-11-24) — project history, not current code", zh: "阶段 1 的原样（简化自 `git show f5198ea:…/EventRegistrationService.java`，2026-11-24）——项目历史，不是当前代码" },
          code: `// Historical: synchronous, database-first join (abridged)
Optional<EventRegistration> check = eventRegistrationRepository
    .findByEventIdAndParticipantSubjectAndStatusIn(eventId, participantSubject, ACTIVE_STATUSES);
if (check.isPresent()) return new JoinEventResult(check.get(), false);   // idempotent answer

result = transactionTemplate.execute(status -> {
    EventRegistration r = eventRegistrationRepository.saveAndFlush(
        new EventRegistration(participantSubject, eventId, now));      // PENDING; unique index guards duplicates
    if (groupEventRepository.tryReserveSeat(eventId, now) == 1) {      // atomic conditional UPDATE
        r.confirm(now);                                                 // CONFIRMED in the same transaction
        return new JoinEventResult(r, true);
    }
    status.setRollbackOnly();                                           // no seat: undo the insert
    return null;
});
// result == null -> read the event and throw CANCELLED / CLOSED / NOT_OPEN / FULL (409)`,
        },
      ],
      testWalkthroughIds: [
        "wt.m03.first-join-202",
        "wt.m02.two-consumers-drain",
        "GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats",
        "GroupEventControllerTests#joiningAFullEventReturnsConflict",
        "GroupEventControllerTests#sameUserRegisterForTheSameEventTwice",
      ],
      tradeoffs: [
        {
          option: { en: "Check-then-act in Java (naive)", zh: "在 Java 中先检查再执行（朴素方案）" },
          pros: { en: "Easy to write and read.", zh: "容易编写和阅读。" },
          cons: { en: "Oversells and double-registers under concurrency; wrong, not just slow.", zh: "并发下会超卖和重复报名；这是错误，而不仅是慢。" },
        },
        {
          option: { en: "Stage 1: one conditional UPDATE, synchronous confirmation", zh: "阶段 1：一条条件 UPDATE，同步确认" },
          pros: { en: "Correct, one source of truth, immediate \"confirmed\" answer, no extra infrastructure.", zh: "正确、单一事实来源、立即返回“已确认”、无额外基础设施。" },
          cons: { en: "Every join for a hot event serialises on one row lock while holding a pooled connection; under a burst, the pool and the row are the bottleneck (reasoned, not measured in this repo).", zh: "热门活动的每次报名都在同一行锁上串行，并占用连接池连接；突发流量下连接池和热点行是瓶颈（推理得出，本仓库未实测）。" },
        },
        {
          option: { en: "Stage 2 (current): Redis Lua gate + Streams + PostgreSQL conditional UPDATE", zh: "阶段 2（当前）：Redis Lua 闸门 + Streams + PostgreSQL 条件 UPDATE" },
          pros: { en: "Millisecond admission without database locks; PostgreSQL only sees admitted users; capacity protected twice; idempotent retries.", zh: "毫秒级准入、无数据库锁；PostgreSQL 只处理已准入用户；容量双重保护；重试幂等。" },
          cons: { en: "Two stores that can disagree, an asynchronous `202`, a consumer, recovery, compensation and a status endpoint — far more moving parts (Modules 05–07).", zh: "两个可能不一致的存储、异步 `202`、消费者、恢复、补偿和状态接口——组件多得多（模块 05–07）。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Burst on the last seat", zh: "最后一个座位上的突发" }, whatHappens: { en: "Redis runs admission scripts one at a time; exactly one gets `ADMITTED`, the rest get `FULL` → `409` with code `FULL`. Recorded run S02 (`perf-lab/recorded/20261130-095932-s02-e7a1`): 200 users, 10 seats → 10 × `202`, 190 × `409`, 10 confirmed, oversold 0.", zh: "Redis 逐个执行准入脚本；恰好一个得到 `ADMITTED`，其余得到 `FULL` → `409`，code 为 `FULL`。录制的 S02 运行（`perf-lab/recorded/20261130-095932-s02-e7a1`）：200 个用户、10 个座位 → 10 个 `202`、190 个 `409`、10 个已确认、超卖 0。" }, recovery: { en: "None needed; refusals change no state.", zh: "无需恢复；拒绝不改变任何状态。" } },
        { stage: { en: "Same person presses Join twice", zh: "同一个人点击两次 Join" }, whatHappens: { en: "The second call hits the `DUPLICATE` branch; the service returns the current state (`202 QUEUED` before fulfillment, `200 CONFIRMED` after). No second seat.", zh: "第二次调用进入 `DUPLICATE` 分支；服务返回当前状态（履约前 `202 QUEUED`，履约后 `200 CONFIRMED`）。不会占第二个座位。" }, recovery: { en: "Idempotent by design.", zh: "设计上即幂等。" } },
        { stage: { en: "Admitted, then the event is cancelled before fulfillment", zh: "已准入，但在履约前活动被取消" }, whatHappens: { en: "PostgreSQL's conditional update returns 0 rows (status is not OPEN); the consumer records `FAILED` with reason `CANCELLED` and returns the Redis seat.", zh: "PostgreSQL 条件更新返回 0 行（状态不是 OPEN）；消费者记录原因为 `CANCELLED` 的 `FAILED`，并归还 Redis 座位。" }, recovery: { en: "The status endpoint reports `FAILED / CANCELLED`; the UI shows a rejection, never \"registered\".", zh: "状态接口报告 `FAILED / CANCELLED`；UI 显示被拒绝，绝不显示“已报名”。" } },
        { stage: { en: "Redis times out during the join", zh: "报名时 Redis 超时" }, whatHappens: { en: "The script may have run. The API answers `503` `REDIS_ADMISSION_UNAVAILABLE` with `outcome: UNKNOWN` and `Retry-After: 2`.", zh: "脚本可能已经执行。API 返回 `503` `REDIS_ADMISSION_UNAVAILABLE`，带 `outcome: UNKNOWN` 和 `Retry-After: 2`。" }, recovery: { en: "The client reads the status endpoint; a retried join is safe because of `DUPLICATE` (Module 07).", zh: "客户端读取状态接口；由于有 `DUPLICATE`，重试报名是安全的（模块 07）。" } },
      ],
      recall: [
        { prompt: { en: "State the four business guarantees of Group Event registration.", zh: "说出 Group Event 报名的四个业务保证。" }, answer: { en: "No overselling; one active registration per person and event; registration rules respected (status and window); the person eventually learns the true outcome and is never told they are in when they are not.", zh: "不超卖；每人每个活动只有一个有效报名；遵守报名规则（状态和时间窗口）；用户最终能知道真实结果，且绝不会在没报上时被告知已报上。" } },
        { prompt: { en: "Why could the stage-1 database-first join NOT oversell, and what was its weakness?", zh: "为什么阶段 1 的数据库优先报名不会超卖？它的弱点是什么？" }, answer: { en: "Because the check and the increment were one conditional UPDATE; PostgreSQL row-locks the row and re-evaluates the WHERE, so the 13th update affects 0 rows. Its weakness is contention: all joins for a hot event wait on one row lock while holding pooled connections.", zh: "因为检查和递增是同一条条件 UPDATE；PostgreSQL 锁住该行并重新评估 WHERE，所以第 13 次更新影响 0 行。弱点是争用：热门活动的所有报名都在一个行锁上等待，同时占用连接池连接。" } },
        { prompt: { en: "In the current design, which component is allowed to say CONFIRMED?", zh: "在当前设计中，哪个组件可以说 CONFIRMED？" }, answer: { en: "Only PostgreSQL, after the consumer's transaction committed; the client learns it from `GET /api/group-events/{id}/registrations/me` (or a join retry that finds the confirmed row).", zh: "只有 PostgreSQL，在消费者的事务提交之后；客户端通过 `GET /api/group-events/{id}/registrations/me`（或重试报名时查到已确认的记录）得知。" } },
      ],
      quizIds: ["q.m00.naive-oversell", "q.m00.db-first-correct", "q.m00.sources-of-truth", "q.m00.queued-meaning"],
      interviewIds: ["q.m00.registration-interview"],
      spoken: {
        s30: "Group Events have a fixed number of seats, and registration opens at a known time, so many people join at once. We had to guarantee no overselling, one seat per person, the registration rules, and an honest answer. The first version did it with one conditional update in PostgreSQL. The current version admits in Redis with a Lua script, returns 202 Queued, and lets a consumer confirm in PostgreSQL, which stays the authority.",
        s60: "The business problem is a burst: an event with, say, twelve seats and hundreds of people pressing Join in the same second, some of them twice. The invariants are no overselling, one active registration per person, respecting the event status and registration window, and never telling someone they're in when they aren't. The naive check-then-act in Java oversells. Our first real version moved the decision into one conditional UPDATE, which is correct, but every join on a hot event waits on the same row lock. So the current design admits in Redis with an atomic Lua script, answers 202 Queued, and a stream consumer runs the same conditional update in PostgreSQL. If PostgreSQL refuses, we record a failure and give the Redis seat back. The status endpoint is the only thing that can say Confirmed.",
        s120: "Let me start with the business, not the tech. An organiser publishes a hike with twelve seats; registration opens at nine; two hundred people press Join in the first second. We need four guarantees: never oversell, one active registration per person and event, respect the status and the registration window, and be honest — the user must eventually learn the real result, and we never say 'you're in' prematurely. A naive implementation reads the seat count, compares, then writes — under concurrency two requests both see eleven and we end up with thirteen people. Our first real version, in git as a database-first join, fixed correctness with one conditional UPDATE: seats_taken plus one where seats_taken is below capacity and the event is open and inside its window. That can't oversell, but every join on a popular event queues on the same row lock while holding a connection. I'll be precise here: the repo doesn't record a measured incident that forced the change; it's the standard hot-row argument. The current design makes Redis a gate and PostgreSQL the decider. A Lua script checks duplicate, eligibility and seats atomically and appends to a Redis stream, so the API answers 202 Queued in milliseconds. A consumer then runs the same conditional update in a transaction; if it returns zero rows we record a FAILED registration with a reason and compensate the Redis seat. So capacity is protected twice, retries are idempotent, and the status endpoint is the single source of truth. In a recorded lab run, two hundred users against ten seats gave exactly ten confirmations and zero oversold. The trade-off is complexity: two stores, asynchronous confirmation, recovery and compensation.",
      },
      summary: {
        keyPoints: [
          { en: "Four guarantees: no overselling, one seat per person, rules respected, honest outcome.", zh: "四个保证：不超卖、一人一座、遵守规则、结果诚实。" },
          { en: "Check-then-act across statements is the root bug; the fix is an atomic decision.", zh: "跨语句的检查再执行是根本错误；修复方法是让决策原子化。" },
          { en: "Stage 1 (f5198ea): one conditional UPDATE — correct, but a hot row under bursts.", zh: "阶段 1（f5198ea）：一条条件 UPDATE——正确，但突发时形成热点行。" },
          { en: "Stage 2 (current): Redis Lua gate + Streams; PostgreSQL conditional UPDATE stays authoritative.", zh: "阶段 2（当前）：Redis Lua 闸门 + Streams；PostgreSQL 条件 UPDATE 仍是权威。" },
          { en: "Only the status endpoint (PostgreSQL first) may report CONFIRMED.", zh: "只有状态接口（优先读 PostgreSQL）可以报告 CONFIRMED。" },
        ],
        misconceptions: [
          { en: "\"Redis replaced the database for registrations.\" — Redis admits; PostgreSQL still decides and stores the registration.", zh: "“Redis 取代了数据库来处理报名。”——Redis 负责准入；PostgreSQL 仍然做最终决定并存储报名。" },
          { en: "\"The database-first version was buggy.\" — It was correct; its issue was contention, and the repo records no measured failure.", zh: "“数据库优先的版本有 bug。”——它是正确的；问题在于争用，而且仓库没有记录实测的故障。" },
          { en: "\"READ COMMITTED prevents the naive race.\" — It does not; only an atomic statement, a lock or a constraint does.", zh: "“READ COMMITTED 能防止朴素竞态。”——不能；只有原子语句、锁或约束才行。" },
        ],
      },
      glossary: ["g.m00-overselling", "g.m00-hot-row", "g.m00-admission", "g.check-then-act"],
      playgrounds: ["a-db-concurrency", "b-redis-lua"],
      experiments: ["S02", "S03"],
    },

    // ------------------------------------------------------------------ m00-architecture-tour
    {
      id: "m00-architecture-tour",
      moduleId: "m00",
      order: 30,
      title: { en: "Architecture tour: services, stack and how the design evolved", zh: "架构导览：服务、技术栈与设计演进" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m00-registration-problem"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An interviewer says: *\"Draw your system.\"* You need a picture that is **accurate** (every box exists in the repo), **honest** (you say which parts are verified and which are config-only) and **historical** (you can explain why each piece was added, in order). This lesson gives you that picture.",
        zh: "面试官说：*“画一下你的系统。”* 你需要一张**准确**（每个方框都在仓库里存在）、**诚实**（能说清哪些已验证、哪些只是配置）、**有历史**（能按顺序解释每个组件为什么被加入）的图。本课就给你这张图。",
      },
      prerequisiteKnowledge: {
        en: "*The registration problem* (the four guarantees and the two stages). Basic idea of a microservice: one deployable process that owns one area and its own database.",
        zh: "《报名问题》（四个保证和两个阶段）。了解微服务的基本概念：一个独立部署的进程，负责一块业务和它自己的数据库。",
      },
      solution: {
        en: "**Services (Maven modules under `Project/Backend/`, Java 21, Spring Boot 4.1.1):**\n\n| Module | Port | Owns |\n|---|---:|---|\n| `user-service` | 8081 | profile from Keycloak claims, owned gear |\n| `trail-service` | 8082 | trail search, PostGIS nearby, Daily Trail Activity |\n| `recommendation-service` | 8083 | conversational planner (OpenAI), weather, packing |\n| `activity-service` | 8084 | **Group Events**: reads, admin create/cancel, Redis admission, stream consumer, read cache, CDC consumer, domain outbox |\n| `memory-service` | 8085 | Memories and photos |\n| `plan-service` | 8086 | saved Plans |\n| `notification-service` | 8087 (default `SERVER_PORT`) | consumes registration domain events from Kafka with an idempotent inbox |\n| `api-gateway` | 8080 | **empty Spring shell** — no routes, no security, unused |\n\n**Infrastructure:** PostgreSQL/PostGIS 17 (one database per service, Flyway migrations), Redis 7 (admission, stream, read-cache L2), Keycloak 26 (realm `outdoor-trip`), and — only in the event-driven overlay `deploy/event-driven/` — **one** Kafka broker in KRaft mode plus Kafka Connect with Debezium 3.5. Frontend: React 19 + Vite (`Project/Frontend`). Observability: Micrometer → Prometheus → Grafana.\n\n**Evolution of the Group Events backend (from `git log`):**\n\n1. **2026-11-21 → 11-24 — database-first registration.** Commits `08e1c68` … `f5198ea`: entities, Flyway, synchronous join with `tryReserveSeat`.\n2. **2026-11-25 → 11-29 — Redis Lua admission + Redis Streams.** `9becf0a` (first Lua), `b6426ed` (first stream code), consolidated in `3b7cd96` (eligibility at admission, reliable async fulfillment with XPENDING/XCLAIM recovery and dead letters, read APIs, admin authorization).\n3. **2026-11-30 — public reads, Performance Lab, multi-layer read cache.** `ec9f7c3` made list/detail public; `5df9693` added the lab (S01–S08); `16e46e7` and `ca15e71` added L0/L1 Caffeine/L2 Redis/L3 PostgreSQL, single-flight, version fencing and the invalidation outbox relay.\n4. **2026-12-02 — event-driven phase.** `d7e0038` Kafka + Debezium overlay; `96f71ff` CDC cache invalidation; `fd6c7bb` transactional domain outbox; `e09e349` `notification-service` with an inbox.\n\nThe key insight for interviews: **each stage solved a different problem and did not rewrite the previous one.** Admission (Lua) is still unchanged; Redis Streams remains the *internal* work queue; Kafka is the *cross-service* transport (ADR-1 in `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md`).\n\n**Verified vs config-only:** everything above runs in tests (Testcontainers) and in the Local Demo / lab, except the Kubernetes manifests and Helm chart (`Project/k8s`, `Project/helm`), which exist but have not run on a real cluster, and AWS, which has **no** infrastructure code in the repo (`docs/deployment.md`). Kafka is a single broker: never claim broker replication or HA.",
        zh: "**服务（`Project/Backend/` 下的 Maven 模块，Java 21，Spring Boot 4.1.1）：**\n\n| 模块 | 端口 | 负责 |\n|---|---:|---|\n| `user-service` | 8081 | 来自 Keycloak claims 的用户资料、个人装备 |\n| `trail-service` | 8082 | 步道搜索、PostGIS 附近查询、Daily Trail Activity |\n| `recommendation-service` | 8083 | 对话式规划（OpenAI）、天气、装备建议 |\n| `activity-service` | 8084 | **Group Events**：读取、管理员创建/取消、Redis 准入、Stream 消费者、读缓存、CDC 消费者、领域 Outbox |\n| `memory-service` | 8085 | Memories 与照片 |\n| `plan-service` | 8086 | 保存的 Plan |\n| `notification-service` | 8087（默认 `SERVER_PORT`） | 用幂等 Inbox 消费 Kafka 中的报名领域事件 |\n| `api-gateway` | 8080 | **空的 Spring 壳**——没有路由、没有安全配置、未被使用 |\n\n**基础设施：** PostgreSQL/PostGIS 17（每个服务一个数据库，Flyway 迁移）、Redis 7（准入、Stream、读缓存 L2）、Keycloak 26（realm `outdoor-trip`），以及——仅在事件驱动叠加配置 `deploy/event-driven/` 中——**一个** KRaft 模式的 Kafka Broker 加 Kafka Connect 与 Debezium 3.5。前端：React 19 + Vite（`Project/Frontend`）。可观测性：Micrometer → Prometheus → Grafana。\n\n**Group Events 后端的演进（来自 `git log`）：**\n\n1. **2026-11-21 → 11-24——数据库优先的报名。** Commits `08e1c68` … `f5198ea`：实体、Flyway、使用 `tryReserveSeat` 的同步报名。\n2. **2026-11-25 → 11-29——Redis Lua 准入 + Redis Streams。** `9becf0a`（第一个 Lua）、`b6426ed`（第一段 Stream 代码），在 `3b7cd96` 中整合（准入时校验资格、带 XPENDING/XCLAIM 恢复和死信的可靠异步履约、读取 API、管理员授权）。\n3. **2026-11-30——公开读取、性能实验室、多级读缓存。** `ec9f7c3` 让列表/详情公开；`5df9693` 加入实验室（S01–S08）；`16e46e7` 和 `ca15e71` 加入 L0/L1 Caffeine/L2 Redis/L3 PostgreSQL、single-flight、版本栅栏和失效 outbox relay。\n4. **2026-12-02——事件驱动阶段。** `d7e0038` Kafka + Debezium 叠加配置；`96f71ff` CDC 缓存失效；`fd6c7bb` 事务性领域 Outbox；`e09e349` 带 Inbox 的 `notification-service`。\n\n面试关键洞察：**每个阶段解决不同的问题，而且没有重写前一个阶段。** 准入（Lua）至今未变；Redis Streams 仍是*内部*工作队列；Kafka 是*跨服务*传输（`docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md` 的 ADR-1）。\n\n**已验证 vs 仅配置：** 上述内容都在测试（Testcontainers）和 Local Demo / 实验室中运行过，除了 Kubernetes 清单和 Helm chart（`Project/k8s`、`Project/helm`）——它们存在但未在真实集群上运行过；AWS 在仓库中**没有**任何基础设施代码（`docs/deployment.md`）。Kafka 是单 Broker：绝不要声称 Broker 复制或高可用。",
      },
      solutionMermaid: `flowchart LR
  B[React SPA] -->|same origin /api/*| E[Edge: Vite proxy / nginx]
  B -.OIDC PKCE.-> K[Keycloak]
  E --> A[activity-service :8084]
  E --> O[user / trail / recommendation / memory / plan]
  A --> PG[(PostgreSQL activity_db)]
  A --> R[(Redis: Lua admission, Stream, L2 cache)]
  PG -.WAL.-> DBZ[Debezium on Kafka Connect]
  DBZ --> KF[(Kafka, 1 broker)]
  KF -->|CDC| A
  KF -->|domain events| N[notification-service :8087]
  N --> NDB[(notification_db inbox)]`,
      sourceRefs: [
        {
          ref: "m00.backend-modules",
          note: { en: "The authoritative list of backend services is the parent POM. Eight modules, including the empty `api-gateway` and the newest `notification-service`.", zh: "后端服务的权威列表是父 POM。共八个模块，包括空的 `api-gateway` 和最新的 `notification-service`。" },
        },
        {
          ref: "m00.activity-app",
          note: { en: "The whole Group Events backend starts here. `@EnableScheduling` matters later: it turns on the scheduler that runs the stream poller, the cache relay and the reconciler (Module 02, scheduler contention).", zh: "整个 Group Events 后端从这里启动。`@EnableScheduling` 之后很重要：它启用了运行 Stream poller、缓存 relay 和 reconciler 的调度器（模块 02，调度器争用）。" },
        },
        {
          ref: "m00.event-driven-start",
          note: { en: "The event-driven design document starts by stating what already existed before Kafka: Lua admission, Redis Streams, PostgreSQL as source of truth, the four-layer read cache, and \"Messaging: None\". This is the best one-table summary of stages 1–3.", zh: "事件驱动设计文档一开头就说明了 Kafka 之前已存在的内容：Lua 准入、Redis Streams、PostgreSQL 作为事实来源、四层读缓存，以及“Messaging: None”。这是阶段 1–3 最好的一张总结表。" },
        },
      ],
      tradeoffs: [
        {
          option: { en: "Keep Redis Streams for fulfillment, add Kafka only across services (chosen, ADR-1)", zh: "履约继续用 Redis Streams，只在跨服务时加 Kafka（本项目选择，ADR-1）" },
          pros: { en: "The verified registration pipeline is untouched; Kafka is used where durable, replayable cross-service delivery matters.", zh: "已验证的报名链路保持不变；Kafka 只用在需要持久、可重放跨服务投递的地方。" },
          cons: { en: "Two messaging technologies to operate and explain.", zh: "需要运维和解释两种消息技术。" },
        },
        {
          option: { en: "Replace Redis Streams with Kafka", zh: "用 Kafka 取代 Redis Streams" },
          pros: { en: "One messaging technology.", zh: "只有一种消息技术。" },
          cons: { en: "Rewrites a verified pipeline (recovery, dead letters, compensation) for no functional gain.", zh: "为了没有功能收益的目标重写一条已验证的链路（恢复、死信、补偿）。" },
        },
      ],
      recall: [
        { prompt: { en: "List the four architecture stages of Group Events in order with one sentence each.", zh: "按顺序列出 Group Events 的四个架构阶段，每个用一句话说明。" }, answer: { en: "1) Database-first join with a conditional UPDATE. 2) Redis Lua admission + Redis Streams with async fulfillment in PostgreSQL. 3) Multi-layer read cache (request, Caffeine, Redis, PostgreSQL) with single-flight and version fencing. 4) Kafka + Debezium: CDC cache invalidation and a transactional domain outbox consumed by notification-service through an inbox.", zh: "1）使用条件 UPDATE 的数据库优先报名。2）Redis Lua 准入 + Redis Streams，在 PostgreSQL 中异步履约。3）多级读缓存（请求级、Caffeine、Redis、PostgreSQL），带 single-flight 和版本栅栏。4）Kafka + Debezium：CDC 缓存失效，以及由 notification-service 通过 Inbox 消费的事务性领域 Outbox。" } },
        { prompt: { en: "Which parts of the deployment story are config-only?", zh: "部署相关的哪些部分只是配置？" }, answer: { en: "Kubernetes manifests and the Helm chart (never run on a real cluster) and the api-gateway (empty shell). There is no AWS infrastructure code at all.", zh: "Kubernetes 清单和 Helm chart（从未在真实集群运行）以及 api-gateway（空壳）。完全没有 AWS 基础设施代码。" } },
      ],
      quizIds: ["q.m00.evolution-order", "q.m00.service-port", "q.m00.kafka-scope", "q.m00.gateway-reality"],
      interviewIds: ["q.m00.architecture-interview"],
      spoken: {
        s30: "It's a set of Spring Boot services behind one same-origin edge. Group Events live in activity-service: PostgreSQL is the source of truth, Redis does atomic admission and an internal stream, a four-layer cache serves reads, and Kafka with Debezium carries change data and domain events to a notification service.",
        s60: "The product is a trip planner with seven Spring Boot services on Java 21; the interesting one is activity-service for Group Events. It evolved in four steps. First, a synchronous database-first join with one conditional update. Second, a Redis Lua script for atomic admission, a Redis stream, and a consumer that confirms in PostgreSQL. Third, a four-layer read cache with single-flight and version fencing for the public event pages. Fourth, Kafka and Debezium: CDC to invalidate the cache and a transactional outbox so a notification service can consume registration events through an idempotent inbox. Kubernetes manifests exist but haven't run on a real cluster, and Kafka is a single broker in the lab.",
        s120: "I'll draw it left to right. The React app talks to one origin; in dev that's the Vite proxy, in the Docker demo an nginx edge that routes each /api prefix to its service. Keycloak issues JWTs; every service validates them as a resource server. Behind the edge there are seven Spring Boot services plus an api-gateway module that is honestly an empty shell. Group Events live in activity-service, with its own PostgreSQL database and Redis. Historically it grew in four stages. Stage one was a database-first join: one conditional update reserves a seat, which is correct but makes a popular event a hot row. Stage two moved admission into a Redis Lua script that checks duplicates, eligibility and seats atomically and appends to a Redis stream; a consumer confirms in PostgreSQL with the same conditional update, so PostgreSQL stays authoritative, and there's pending recovery, dead letters and compensation. Stage three added a read cache for the now-public event pages: request scope, Caffeine, Redis, then PostgreSQL, with single-flight against stampedes and revision-based fencing against stale writes. Stage four added Kafka and Debezium: change data capture to invalidate the cache, and a transactional domain outbox routed by Debezium to a notification service that deduplicates with an inbox. Each stage solved a different problem without rewriting the previous one. Limits I'd mention: one Kafka broker, Kubernetes config not run on a real cluster, and no AWS code.",
      },
      summary: {
        keyPoints: [
          { en: "Seven real services + an empty api-gateway; Group Events live in activity-service (8084).", zh: "七个真实服务 + 一个空的 api-gateway；Group Events 在 activity-service（8084）。" },
          { en: "Evolution: DB-first → Redis Lua + Streams → multi-layer cache → Kafka/Debezium/outbox/inbox.", zh: "演进：数据库优先 → Redis Lua + Streams → 多级缓存 → Kafka/Debezium/outbox/inbox。" },
          { en: "Each stage added a capability without rewriting admission.", zh: "每个阶段增加一项能力，而不重写准入逻辑。" },
          { en: "Say what is verified, what is config-only, and what does not exist.", zh: "要说清哪些已验证、哪些仅为配置、哪些根本不存在。" },
        ],
        misconceptions: [
          { en: "\"All traffic goes through api-gateway.\" — It is an empty shell; routing is the Vite proxy or the nginx edge.", zh: "“所有流量都经过 api-gateway。”——它是空壳；路由由 Vite 代理或 nginx edge 完成。" },
          { en: "\"Kafka replaced Redis Streams.\" — Streams still run fulfillment; Kafka is for cross-service events and CDC.", zh: "“Kafka 取代了 Redis Streams。”——Streams 仍负责履约；Kafka 用于跨服务事件和 CDC。" },
          { en: "\"It's deployed on AWS/Kubernetes.\" — Manifests exist; no real cluster run, no AWS code.", zh: "“它部署在 AWS/Kubernetes 上。”——清单存在；没有在真实集群运行过，也没有 AWS 代码。" },
        ],
      },
      glossary: ["g.m00-service-boundary", "g.m00-source-of-truth"],
      playgrounds: ["l-end-to-end"],
    },

    // ------------------------------------------------------------------ m00-repo-navigation
    {
      id: "m00-repo-navigation",
      moduleId: "m00",
      order: 40,
      title: { en: "Navigating the repository: where things live and how to verify a claim", zh: "浏览代码仓库：东西在哪里，以及如何验证一个说法" },
      depth: "concept",
      estMinutes: 25,
      prereqs: ["m00-architecture-tour"],
      goals: ["capstone", "intermediate", "l4", "mastery"],
      businessProblem: {
        en: "Parts of this backend were built with AI help, and the repository has many documents. In an interview you will be asked follow-up questions that no document answers. You need a habit: **find the code, find the test, run the test** — and notice when a document is out of date.",
        zh: "这个后端有一部分是在 AI 帮助下完成的，仓库里文档也很多。面试时你会被问到文档里没有答案的追问。你需要养成一个习惯：**找到代码、找到测试、运行测试**——并且能发现文档何时已经过时。",
      },
      solution: {
        en: "**Map of the repository (paths from the root):**\n\n- `Project/Backend/<module>/src/main/java/com/jay/outdoor/<module>/` — code, by package. For activity-service: `controller/`, `service/`, `redis/` (admission, stream consumer), `readcache/` (L0–L3, single-flight, fencing, relay), `cdc/` (Debezium consumer), `events/` (domain outbox), `repository/`, `entity/`, `dto/`, `security/`, `config/`.\n- `Project/Backend/activity-service/src/main/resources/` — `application.yaml`, Flyway `db/migration/V1…V5`, Lua scripts in `redis/` and `redis/readcache/`.\n- `Project/Backend/<module>/src/test/java/…` — tests; integration tests extend `support/AbstractIntegrationTest` (Testcontainers PostgreSQL + Redis).\n- `Project/Frontend/src/features/events/` — the Group Events UI (state machine, polling).\n- `deploy/local-demo/` (whole product in Docker), `deploy/perf-lab/` (Prometheus/Grafana/k6), `deploy/event-driven/` (Kafka, Connect, Debezium connectors).\n- `perf-lab/` — the lab server, scenarios and **recorded runs** (`perf-lab/recorded/*/result.json`).\n- `docs/` — PRD, `FRONTEND_CONTEXT.md`, `architecture.md`, `engineering-decisions.md`, cache and event-driven designs and case studies, `features/015-*`.\n\n**How to verify a claim:**\n\n1. Search the code: `grep -rn \"tryReserveSeat\" Project/Backend/activity-service/src`.\n2. Find the test by name in this academy's test inventory (`learning-academy/src/generated/tests.json`) or with grep.\n3. Run it: `cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests` (needs Docker for Testcontainers; if `mvn` is not on the PATH, use the Maven under `~/.m2/wrapper/dists/`).\n4. For history: `git log --oneline -- <path>` and `git show <commit>:<path>`.\n\n**Docs that lag behind the code (code wins):**\n\n- `docs/architecture.md` §7 says `GroupEventQueryService` is `@Transactional(readOnly = true)` and \"no cache\". The current code has a four-layer read cache for detail and an L1 list cache, and uses a read-only `TransactionTemplate` (only `myRegistrations` keeps the annotation).\n- `docs/engineering-decisions.md` D10 says \"Read APIs on PostgreSQL … no Redis cache\" — superseded by the multi-layer cache (commit `16e46e7`).\n- `docs/architecture.md` §1 does not list `notification-service` (added on 2026-12-02).",
        zh: "**仓库地图（从根目录开始的路径）：**\n\n- `Project/Backend/<module>/src/main/java/com/jay/outdoor/<module>/`——按包组织的代码。activity-service 中有：`controller/`、`service/`、`redis/`（准入、Stream 消费者）、`readcache/`（L0–L3、single-flight、栅栏、relay）、`cdc/`（Debezium 消费者）、`events/`（领域 Outbox）、`repository/`、`entity/`、`dto/`、`security/`、`config/`。\n- `Project/Backend/activity-service/src/main/resources/`——`application.yaml`、Flyway `db/migration/V1…V5`、`redis/` 和 `redis/readcache/` 下的 Lua 脚本。\n- `Project/Backend/<module>/src/test/java/…`——测试；集成测试继承 `support/AbstractIntegrationTest`（Testcontainers PostgreSQL + Redis）。\n- `Project/Frontend/src/features/events/`——Group Events 前端（状态机、轮询）。\n- `deploy/local-demo/`（Docker 中的完整产品）、`deploy/perf-lab/`（Prometheus/Grafana/k6）、`deploy/event-driven/`（Kafka、Connect、Debezium 连接器）。\n- `perf-lab/`——实验室服务、场景和**录制的运行结果**（`perf-lab/recorded/*/result.json`）。\n- `docs/`——PRD、`FRONTEND_CONTEXT.md`、`architecture.md`、`engineering-decisions.md`、缓存与事件驱动设计及案例研究、`features/015-*`。\n\n**如何验证一个说法：**\n\n1. 搜索代码：`grep -rn \"tryReserveSeat\" Project/Backend/activity-service/src`。\n2. 在本学院的测试清单（`learning-academy/src/generated/tests.json`）中按名称找测试，或用 grep。\n3. 运行它：`cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests`（Testcontainers 需要 Docker；如果 PATH 中没有 `mvn`，使用 `~/.m2/wrapper/dists/` 下的 Maven）。\n4. 查历史：`git log --oneline -- <path>` 和 `git show <commit>:<path>`。\n\n**落后于代码的文档（以代码为准）：**\n\n- `docs/architecture.md` §7 说 `GroupEventQueryService` 是 `@Transactional(readOnly = true)` 且“没有缓存”。当前代码对详情有四层读缓存、对列表有 L1 缓存，并使用只读 `TransactionTemplate`（只有 `myRegistrations` 保留了该注解）。\n- `docs/engineering-decisions.md` D10 说“读取 API 走 PostgreSQL……没有 Redis 缓存”——已被多级缓存（commit `16e46e7`）取代。\n- `docs/architecture.md` §1 没有列出 `notification-service`（2026-12-02 加入）。",
      },
      extraCode: [
        {
          lang: "bash",
          caption: { en: "Daily verification commands (run from the repository root)", zh: "日常验证命令（在仓库根目录运行）" },
          code: `# Where is a symbol used?
grep -rn "tryReserveSeat" Project/Backend/activity-service/src

# Run one test class / one method (Docker must be running for Testcontainers)
cd Project/Backend
mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests
mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats

# When and why did a file change?
git log --oneline -- Project/Backend/activity-service/src/main/resources/application.yaml
git show f5198ea:Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationService.java`,
        },
      ],
      recall: [
        { prompt: { en: "Where are the Lua scripts, and where are the Flyway migrations, of activity-service?", zh: "activity-service 的 Lua 脚本和 Flyway 迁移分别在哪里？" }, answer: { en: "`src/main/resources/redis/` (admission/release) and `redis/readcache/` (cache scripts); migrations in `src/main/resources/db/migration/` (V1–V5).", zh: "`src/main/resources/redis/`（准入/释放）和 `redis/readcache/`（缓存脚本）；迁移在 `src/main/resources/db/migration/`（V1–V5）。" } },
        { prompt: { en: "A design document and the code disagree. Which wins, and what do you do?", zh: "设计文档和代码不一致时，以哪个为准？你会怎么做？" }, answer: { en: "The code wins (then the tests). Say so explicitly: \"the doc says X, the current code does Y\", and cite the commit that changed it.", zh: "以代码为准（其次是测试）。要明确说出来：“文档说 X，当前代码做的是 Y”，并指出改变它的 commit。" } },
      ],
      quizIds: ["q.m00.find-test", "q.m00.doc-vs-code"],
      summary: {
        keyPoints: [
          { en: "Code by package under Project/Backend; tests mirror the packages.", zh: "代码按包放在 Project/Backend 下；测试与包结构对应。" },
          { en: "Verify every claim: grep → test → run → git history.", zh: "验证每个说法：grep → 测试 → 运行 → git 历史。" },
          { en: "Recorded lab runs live in perf-lab/recorded/*/result.json.", zh: "录制的实验运行结果位于 perf-lab/recorded/*/result.json。" },
          { en: "Some docs lag (architecture.md §7, D10); the code wins.", zh: "部分文档已落后（architecture.md §7、D10）；以代码为准。" },
        ],
        misconceptions: [
          { en: "\"If the doc says it, it's true.\" — Docs are secondary evidence; code, tests and recorded results are primary.", zh: "“文档写了就是真的。”——文档是次要证据；代码、测试和录制结果才是主要证据。" },
        ],
      },
      glossary: ["g.m00-testcontainers"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m00.journey-order", category: "project", difficulty: "foundation", format: "order", lessonId: "m00-product",
      prompt: { en: "Put the product journey in order.", zh: "按顺序排列产品旅程。" },
      orderItems: [
        { en: "Discover", zh: "Discover" },
        { en: "Plan", zh: "Plan" },
        { en: "Prepare", zh: "Prepare" },
        { en: "Finish preparation (saved Plan)", zh: "Finish preparation（保存的 Plan）" },
        { en: "Go in real life", zh: "线下真实出行" },
        { en: "Remember", zh: "Remember" },
      ],
      hints: [{ en: "The product prepares people for a real trip, then helps them remember it.", zh: "产品先帮人为真实出行做准备，之后再帮他们回忆。" }],
      explanation: { en: "Discover → Plan → Prepare → Finish preparation → saved Plan → Go in real life → Remember → optionally share back to Discover (PRD §4).", zh: "Discover → Plan → Prepare → Finish preparation → 保存的 Plan → 线下真实出行 → Remember → 可选地分享回 Discover（PRD §4）。" },
      refs: ["m00.prd-journey"],
    },
    {
      id: "q.m00.group-event-who-creates", category: "project", difficulty: "foundation", format: "single", lessonId: "m00-product",
      prompt: { en: "How is a Group Event created in this product?", zh: "在这个产品中，Group Event 是如何创建的？" },
      options: [
        { id: "a", text: { en: "Any signed-in user creates one from the Events page", zh: "任何登录用户都可以在 Events 页面创建" }, correct: false, why: { en: "The frontend has no creation UI and never calls the create endpoint.", zh: "前端没有创建界面，也从不调用创建接口。" } },
        { id: "b", text: { en: "An administrator with realm role `event-admin` calls `POST /api/group-events`", zh: "拥有 realm role `event-admin` 的管理员调用 `POST /api/group-events`" }, correct: true, why: { en: "`SecurityConfig` requires `hasRole(adminRole)` for that endpoint; the Local Demo seed uses this API.", zh: "`SecurityConfig` 要求该接口 `hasRole(adminRole)`；Local Demo 的种子数据就是用这个 API 创建的。" } },
        { id: "c", text: { en: "Events are imported from trail-service", zh: "活动从 trail-service 导入" }, correct: false, why: { en: "trail-service is only asked whether a trail exists at creation time.", zh: "创建时只会询问 trail-service 步道是否存在。" } },
        { id: "d", text: { en: "They are hard-coded in the frontend", zh: "它们被硬编码在前端" }, correct: false, why: { en: "The frontend reads real APIs; only presentation details for seeded demo titles are mapped locally.", zh: "前端读取真实 API；只有种子演示活动的展示细节在本地映射。" } },
      ],
      hints: [{ en: "PRD §26: \"Backend-owned events\".", zh: "PRD §26：“Backend-owned events”。" }],
      explanation: { en: "Creation and cancellation are admin-only backend operations (realm role `event-admin`, enforced server-side).", zh: "创建和取消是仅限管理员的后端操作（realm role `event-admin`，在服务端强制执行）。" },
      refs: ["m00.prd-group-events", "m03.security-config"],
    },
    {
      id: "q.m00.queued-meaning", category: "project", difficulty: "foundation", format: "truefalse", lessonId: "m00-registration-problem",
      prompt: { en: "True or false: when `POST /api/group-events/{id}/registrations` returns `202` with status `QUEUED`, the user is registered.", zh: "判断：当 `POST /api/group-events/{id}/registrations` 返回 `202` 且状态为 `QUEUED` 时，用户已经报名成功。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "QUEUED means admitted in Redis and waiting for fulfillment; PostgreSQL can still refuse (FAILED).", zh: "QUEUED 表示已在 Redis 中准入、等待履约；PostgreSQL 仍可能拒绝（FAILED）。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Only the status endpoint reporting CONFIRMED means registered.", zh: "只有状态接口报告 CONFIRMED 才表示已报名。" } },
      ],
      hints: [{ en: "Which store is authoritative?", zh: "哪个存储是权威的？" }],
      explanation: { en: "The product rule and the backend contract agree: `202 QUEUED` = being processed. The UI polls `GET …/registrations/me` until a terminal state.", zh: "产品规则与后端契约一致：`202 QUEUED` = 处理中。UI 轮询 `GET …/registrations/me` 直到终态。" },
      refs: ["m00.controller-join", "m00.prd-group-events"],
    },
    {
      id: "q.m00.naive-oversell", category: "system-design", difficulty: "intermediate", format: "race", lessonId: "m00-registration-problem",
      prompt: { en: "Capacity 12, 11 seats taken. Requests A and B run the naive code (SELECT seats_taken, compare, UPDATE seats_taken = read + 1, INSERT) at the same time under READ COMMITTED. What is the worst outcome?", zh: "容量 12，已占 11。请求 A 和 B 在 READ COMMITTED 下同时执行朴素代码（SELECT seats_taken、比较、UPDATE seats_taken = 读到的值 + 1、INSERT）。最坏结果是什么？" },
      options: [
        { id: "a", text: { en: "B blocks until A commits, then sees 12 and is refused", zh: "B 阻塞到 A 提交后看到 12，于是被拒绝" }, correct: false, why: { en: "A plain SELECT takes no lock; B does not wait before deciding.", zh: "普通 SELECT 不加锁；B 在做决定前不会等待。" } },
        { id: "b", text: { en: "13 registrations and the counter says 12 (lost update)", zh: "13 条报名，计数器显示 12（丢失更新）" }, correct: true, why: { en: "Both read 11, both pass, both write 12 and both insert.", zh: "两者都读到 11、都通过、都写 12、都插入。" } },
        { id: "c", text: { en: "A deadlock that PostgreSQL resolves by aborting one", zh: "死锁，PostgreSQL 中止其中一个" }, correct: false, why: { en: "Only one row is updated in the same order; no lock cycle.", zh: "只按相同顺序更新同一行，不会形成锁环。" } },
        { id: "d", text: { en: "Exactly 12 registrations, because READ COMMITTED serialises transactions", zh: "恰好 12 条报名，因为 READ COMMITTED 会串行化事务" }, correct: false, why: { en: "READ COMMITTED does not serialise; that would be SERIALIZABLE (which would abort one).", zh: "READ COMMITTED 不会串行化；那是 SERIALIZABLE（会中止其中一个）。" } },
      ],
      hints: [{ en: "Where is the decision made, and what does it read?", zh: "决策在哪里做出？它读的是什么？" }],
      explanation: { en: "The decision uses a stale read. The fix is an atomic conditional UPDATE (`seats_taken < capacity` in the WHERE), a lock, or a constraint.", zh: "决策使用了过期的读取。修复方法是原子的条件 UPDATE（WHERE 中带 `seats_taken < capacity`）、加锁或约束。" },
      refs: ["m00.try-reserve-seat"],
    },
    {
      id: "q.m00.db-first-correct", category: "database", difficulty: "intermediate", format: "single", lessonId: "m00-registration-problem",
      prompt: { en: "The stage-1 join (commit f5198ea) inserted a PENDING row and then called `tryReserveSeat` in one transaction. Could 200 concurrent joins oversell a 12-seat event?", zh: "阶段 1 的报名（commit f5198ea）在一个事务里先插入 PENDING 记录，再调用 `tryReserveSeat`。200 个并发报名会让 12 座的活动超卖吗？" },
      options: [
        { id: "a", text: { en: "Yes, because the read of seats_taken happens before the update", zh: "会，因为 seats_taken 的读取发生在更新之前" }, correct: false, why: { en: "There is no separate read: the comparison is inside the UPDATE's WHERE.", zh: "没有单独的读取：比较就在 UPDATE 的 WHERE 里。" } },
        { id: "b", text: { en: "No: the conditional UPDATE locks the row and re-checks `seats_taken < capacity`; extra updates affect 0 rows and the transaction rolls back", zh: "不会：条件 UPDATE 锁住该行并重新检查 `seats_taken < capacity`；多余的更新影响 0 行，事务回滚" }, correct: true, why: { en: "That is why the weakness was contention, not correctness.", zh: "所以它的弱点是争用，而不是正确性。" } },
        { id: "c", text: { en: "No, but only because of the CHECK constraint", zh: "不会，但仅仅是因为 CHECK 约束" }, correct: false, why: { en: "The CHECK (seats_taken <= capacity) is a third barrier; the conditional UPDATE is the primary one.", zh: "CHECK（seats_taken <= capacity）是第三道屏障；条件 UPDATE 才是主要屏障。" } },
        { id: "d", text: { en: "Yes, unless the isolation level is SERIALIZABLE", zh: "会，除非隔离级别是 SERIALIZABLE" }, correct: false, why: { en: "READ COMMITTED is enough for a single-row conditional update.", zh: "对于单行条件更新，READ COMMITTED 就足够了。" } },
      ],
      hints: [{ en: "Look at the WHERE clause of `tryReserveSeat`.", zh: "看 `tryReserveSeat` 的 WHERE 子句。" }],
      explanation: { en: "A single-statement read-modify-write cannot be interleaved. Waiting updates re-evaluate the WHERE against the newly committed row version.", zh: "单语句的“读-改-写”无法被交错。等待中的更新会针对新提交的行版本重新评估 WHERE。" },
      refs: ["m00.try-reserve-seat"],
    },
    {
      id: "q.m00.sources-of-truth", category: "project", difficulty: "intermediate", format: "multi", lessonId: "m00-registration-problem",
      prompt: { en: "Which statements about the current registration design are correct? (Select all.)", zh: "关于当前报名设计，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "PostgreSQL is authoritative for registrations", zh: "PostgreSQL 是报名的权威数据源" }, correct: true, why: { en: "The consumer's conditional UPDATE and the unique index decide; Redis only admits.", zh: "消费者的条件 UPDATE 和唯一索引做决定；Redis 只负责准入。" } },
        { id: "b", text: { en: "A user admitted in Redis but not yet written to PostgreSQL is reported as QUEUED", zh: "已在 Redis 准入但尚未写入 PostgreSQL 的用户被报告为 QUEUED" }, correct: true, why: { en: "`getMyRegistrationStatus` checks PostgreSQL first, then `isAdmitted` in Redis.", zh: "`getMyRegistrationStatus` 先查 PostgreSQL，再查 Redis 的 `isAdmitted`。" } },
        { id: "c", text: { en: "The read cache is consulted to decide whether a seat is free", zh: "决定是否有空座时会查询读缓存" }, correct: false, why: { en: "Cached data is never used to admit, refuse or compensate (commit 16e46e7 message and design §25).", zh: "缓存数据从不用于准入、拒绝或补偿（commit 16e46e7 说明和设计 §25）。" } },
        { id: "d", text: { en: "Capacity is protected by both the Lua script and the PostgreSQL conditional UPDATE", zh: "容量同时受 Lua 脚本和 PostgreSQL 条件 UPDATE 保护" }, correct: true, why: { en: "Decision record D3: \"capacity is protected twice\".", zh: "决策记录 D3：“容量被双重保护”。" } },
      ],
      hints: [{ en: "Admission ≠ registration.", zh: "准入 ≠ 报名。" }],
      explanation: { en: "Redis is a fast gate, PostgreSQL decides, the cache is display-only.", zh: "Redis 是快速闸门，PostgreSQL 做决定，缓存只用于展示。" },
      refs: ["m01.status-read", "m00.try-reserve-seat"],
    },
    {
      id: "q.m00.registration-interview", category: "project", difficulty: "l4", format: "open", lessonId: "m00-registration-problem",
      prompt: { en: "Interview: \"Tell me about the hardest problem in your project.\" (Answer with the Group Event registration problem.)", zh: "面试：“讲讲你项目里最难的问题。”（用 Group Event 报名问题来回答。）" },
      hints: [{ en: "Business first, then invariants, then the evolution, then evidence and trade-offs.", zh: "先讲业务，再讲不变量，再讲演进，最后讲证据和取舍。" }],
      explanation: { en: "A strong answer is structured: scenario → guarantees → naive failure → stage 1 → stage 2 → evidence → cost.", zh: "好的回答是有结构的：场景 → 保证 → 朴素方案失败 → 阶段 1 → 阶段 2 → 证据 → 代价。" },
      rubric: [
        { en: "Concrete scenario: limited seats, burst at opening, duplicate clicks", zh: "具体场景：座位有限、开放时突发、重复点击" },
        { en: "Names the invariants: no overselling, one active registration per person, rules, honest outcome", zh: "说出不变量：不超卖、每人一个有效报名、遵守规则、结果诚实" },
        { en: "Explains why check-then-act fails", zh: "解释为什么检查再执行会失败" },
        { en: "Describes stage 1 (conditional UPDATE) and its contention cost honestly (not measured)", zh: "描述阶段 1（条件 UPDATE）并诚实说明其争用代价（未实测）" },
        { en: "Describes stage 2: Lua admission, 202 QUEUED, consumer, PostgreSQL authoritative, compensation", zh: "描述阶段 2：Lua 准入、202 QUEUED、消费者、PostgreSQL 权威、补偿" },
        { en: "Gives evidence (tests, S02 recorded run) and the trade-off (complexity, eventual consistency)", zh: "给出证据（测试、S02 录制运行）和取舍（复杂度、最终一致）" },
      ],
      commonMistakes: [
        { en: "Starting with \"I used Redis and Kafka\" instead of the business problem", zh: "一开口就说“我用了 Redis 和 Kafka”，而不是业务问题" },
        { en: "Claiming the database version oversold or that a production incident happened", zh: "声称数据库版本超卖过，或声称发生过生产事故" },
        { en: "Saying 202 means registered", zh: "说 202 就表示已报名" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"The hardest problem was Group Event registration. An event has, say, twelve seats, registration opens at a fixed time, and hundreds of people press Join in the same second — some twice. We had to guarantee no overselling, one active registration per person, the event's status and window, and an honest answer. A naive read-compare-write oversells. Our first version used one conditional UPDATE, which is correct but turns a popular event into a hot row. So we moved admission into an atomic Redis Lua script that answers 202 Queued, and a stream consumer confirms with the same conditional update in PostgreSQL, which stays the authority; if it refuses, we record FAILED and give the Redis seat back. A recorded lab run with 200 users and 10 seats gave exactly 10 confirmations. The cost is complexity and eventual consistency, which we handle with a status endpoint and recovery.\"",
        zh: "**中文解释：** 先讲业务场景（座位少、同时开放、重复点击），再列出四个不变量；说明朴素“读-比较-写”为什么超卖；阶段 1 用条件 UPDATE 保证正确但形成热点行（注意：仓库没有记录实测故障）；阶段 2 用 Redis Lua 原子准入并返回 202 Queued，消费者在 PostgreSQL 中用同样的条件更新确认，PostgreSQL 仍是权威，失败则记录 FAILED 并补偿；最后给出证据（S02：200 人 10 座，恰好 10 个确认）和代价（复杂度、最终一致）。",
      },
      followUps: [
        { en: "Why not just use SELECT … FOR UPDATE?", zh: "为什么不直接用 SELECT … FOR UPDATE？" },
        { en: "What happens if Redis times out during a join?", zh: "如果报名时 Redis 超时会怎样？" },
        { en: "How do you know the two stores agree?", zh: "你怎么知道两个存储是一致的？" },
      ],
      refs: ["m00.try-reserve-seat", "m00.controller-join"],
    },
    {
      id: "q.m00.evolution-order", category: "project", difficulty: "intermediate", format: "order", lessonId: "m00-architecture-tour",
      prompt: { en: "Order the architecture stages of the Group Events backend as they appear in git history.", zh: "按 git 历史中出现的顺序排列 Group Events 后端的架构阶段。" },
      orderItems: [
        { en: "Database-first synchronous join with a conditional UPDATE", zh: "使用条件 UPDATE 的数据库优先同步报名" },
        { en: "Redis Lua admission + Redis Streams + async fulfillment", zh: "Redis Lua 准入 + Redis Streams + 异步履约" },
        { en: "Multi-layer read cache with single-flight and version fencing", zh: "带 single-flight 和版本栅栏的多级读缓存" },
        { en: "Kafka + Debezium CDC, transactional outbox, inbox in notification-service", zh: "Kafka + Debezium CDC、事务性 Outbox、notification-service 中的 Inbox" },
      ],
      hints: [{ en: "Admission came before caching; messaging came last (2026-12-02).", zh: "准入先于缓存；消息系统最后加入（2026-12-02）。" }],
      explanation: { en: "f5198ea (11-24) → 9becf0a…3b7cd96 (11-25..29) → 16e46e7/ca15e71 (11-30) → d7e0038…e09e349 (12-02).", zh: "f5198ea（11-24）→ 9becf0a…3b7cd96（11-25..29）→ 16e46e7/ca15e71（11-30）→ d7e0038…e09e349（12-02）。" },
      refs: ["m00.event-driven-start"],
    },
    {
      id: "q.m00.service-port", category: "project", difficulty: "foundation", format: "single", lessonId: "m00-architecture-tour",
      prompt: { en: "Which service and port own `/api/group-events`?", zh: "哪个服务和端口负责 `/api/group-events`？" },
      options: [
        { id: "a", text: { en: "api-gateway :8080", zh: "api-gateway :8080" }, correct: false, why: { en: "The gateway is an empty shell.", zh: "网关是空壳。" } },
        { id: "b", text: { en: "activity-service :8084", zh: "activity-service :8084" }, correct: true, why: { en: "Vite proxy and nginx both route `/api/group-events` to 8084.", zh: "Vite 代理和 nginx 都把 `/api/group-events` 路由到 8084。" } },
        { id: "c", text: { en: "plan-service :8086", zh: "plan-service :8086" }, correct: false, why: { en: "plan-service owns `/api/plans`.", zh: "plan-service 负责 `/api/plans`。" } },
        { id: "d", text: { en: "notification-service :8087", zh: "notification-service :8087" }, correct: false, why: { en: "It has no public API route; it consumes Kafka.", zh: "它没有公开 API 路由；它消费 Kafka。" } },
      ],
      hints: [{ en: "Check `vite.config.ts` or `nginx.conf`.", zh: "看 `vite.config.ts` 或 `nginx.conf`。" }],
      explanation: { en: "activity-service (8084) owns every Group Events endpoint.", zh: "activity-service（8084）负责所有 Group Events 接口。" },
      refs: ["m03.vite-proxy", "m03.edge-nginx-routes"],
    },
    {
      id: "q.m00.gateway-reality", category: "deployment", difficulty: "foundation", format: "truefalse", lessonId: "m00-architecture-tour",
      prompt: { en: "True or false: the `api-gateway` module routes and authenticates all browser traffic.", zh: "判断：`api-gateway` 模块负责路由并认证所有浏览器流量。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "It contains only a main class and `server.port: 8080`.", zh: "它只有一个 main 类和 `server.port: 8080`。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Routing is done by the Vite proxy (dev) or nginx edge (Local Demo); each service authenticates its own JWTs.", zh: "路由由 Vite 代理（开发）或 nginx edge（Local Demo）完成；每个服务自己验证 JWT。" } },
      ],
      hints: [{ en: "Open `Project/Backend/api-gateway/src`.", zh: "打开 `Project/Backend/api-gateway/src`。" }],
      explanation: { en: "Say this honestly in interviews: the gateway is an unused shell; the edge proxy plays the Ingress role.", zh: "面试时要诚实地说：网关是未使用的空壳；edge 代理扮演 Ingress 角色。" },
      refs: ["m03.gateway-app", "m03.gateway-yaml"],
    },
    {
      id: "q.m00.kafka-scope", category: "kafka", difficulty: "intermediate", format: "single", lessonId: "m00-architecture-tour",
      prompt: { en: "After the event-driven phase, what carries registration fulfillment work inside activity-service?", zh: "事件驱动阶段之后，activity-service 内部的报名履约工作由什么承载？" },
      options: [
        { id: "a", text: { en: "Kafka topics, replacing the Redis stream", zh: "Kafka Topic，取代了 Redis Stream" }, correct: false, why: { en: "ADR-1 kept Redis Streams as the internal work queue.", zh: "ADR-1 保留 Redis Streams 作为内部工作队列。" } },
        { id: "b", text: { en: "The Redis stream `groupevent:registrations` with a consumer group", zh: "带消费者组的 Redis Stream `groupevent:registrations`" }, correct: true, why: { en: "Unchanged since stage 2; Kafka carries CDC and domain events across services.", zh: "自阶段 2 以来未变；Kafka 负责跨服务的 CDC 和领域事件。" } },
        { id: "c", text: { en: "Synchronous calls to notification-service", zh: "同步调用 notification-service" }, correct: false, why: { en: "notification-service consumes asynchronously from Kafka.", zh: "notification-service 从 Kafka 异步消费。" } },
        { id: "d", text: { en: "Debezium writing directly to event_registrations", zh: "Debezium 直接写入 event_registrations" }, correct: false, why: { en: "Debezium only reads the WAL.", zh: "Debezium 只读取 WAL。" } },
      ],
      hints: [{ en: "\"Keep Redis Streams as the internal work queue.\"", zh: "“保留 Redis Streams 作为内部工作队列。”" }],
      explanation: { en: "Two pipelines, two jobs: Redis Streams for internal fulfillment, Kafka for cross-service facts and CDC.", zh: "两条链路，两种职责：Redis Streams 负责内部履约，Kafka 负责跨服务事实和 CDC。" },
      refs: ["m00.event-driven-start"],
    },
    {
      id: "q.m00.architecture-interview", category: "system-design", difficulty: "l4", format: "open", lessonId: "m00-architecture-tour",
      prompt: { en: "Interview: \"Walk me through your system architecture in two minutes.\"", zh: "面试：“用两分钟讲讲你的系统架构。”" },
      hints: [{ en: "Left to right: client, edge, identity, services, stores, async pipelines; then evolution and limits.", zh: "从左到右：客户端、edge、身份、服务、存储、异步链路；然后讲演进和局限。" }],
      explanation: { en: "Accurate boxes, honest status, and the reason for each stage.", zh: "准确的方框、诚实的状态、每个阶段的理由。" },
      rubric: [
        { en: "Same-origin edge (Vite/nginx), Keycloak JWTs validated by each service", zh: "同源 edge（Vite/nginx），每个服务验证 Keycloak JWT" },
        { en: "activity-service with PostgreSQL authoritative and Redis for admission/stream/L2", zh: "activity-service：PostgreSQL 权威，Redis 用于准入/Stream/L2" },
        { en: "Four stages in order with the problem each solved", zh: "按顺序说出四个阶段及其解决的问题" },
        { en: "States limits: empty api-gateway, single Kafka broker, k8s config-only, no AWS", zh: "说明局限：空的 api-gateway、单 Kafka Broker、k8s 仅配置、没有 AWS" },
      ],
      commonMistakes: [
        { en: "Drawing an API gateway that routes everything", zh: "画出一个路由所有请求的 API 网关" },
        { en: "Claiming Kafka replication or production deployment", zh: "声称 Kafka 有副本或已生产部署" },
      ],
      modelAnswer: {
        en: "\"The SPA talks to one origin — a Vite proxy in dev, an nginx edge in the Docker demo — which routes each /api prefix to its Spring Boot service. Keycloak issues JWTs and each service validates them. Group Events live in activity-service: PostgreSQL is the source of truth, Redis handles atomic Lua admission, an internal stream and a cache layer. It evolved from a database-first join, to Redis admission with asynchronous fulfillment, to a four-layer read cache for the public pages, to Kafka and Debezium for cache invalidation and a transactional outbox consumed by a notification service. Limits: the gateway module is empty, Kafka is one broker, and Kubernetes manifests haven't run on a real cluster.\"",
        zh: "按“客户端 → edge → 身份 → 服务 → 存储 → 异步链路”的顺序讲，然后按时间讲四个阶段，最后主动说明局限（空网关、单 Broker、k8s 未在真实集群运行、无 AWS）。",
      },
      followUps: [
        { en: "Why one database per service?", zh: "为什么每个服务一个数据库？" },
        { en: "Why both Redis Streams and Kafka?", zh: "为什么同时有 Redis Streams 和 Kafka？" },
      ],
      refs: ["m00.backend-modules", "m00.event-driven-start"],
    },
    {
      id: "q.m00.find-test", category: "testing", difficulty: "foundation", format: "complete", lessonId: "m00-repo-navigation",
      prompt: { en: "Complete the Maven flag that runs only one test class: `mvn -pl activity-service test ____=GroupEventSeatStoreTests`", zh: "补全只运行一个测试类的 Maven 参数：`mvn -pl activity-service test ____=GroupEventSeatStoreTests`" },
      accepted: ["-Dtest", "-D test"],
      hints: [{ en: "It is a Surefire system property.", zh: "它是一个 Surefire 系统属性。" }],
      explanation: { en: "`-Dtest=Class` or `-Dtest=Class#method` (Surefire). Integration tests need Docker for Testcontainers.", zh: "`-Dtest=Class` 或 `-Dtest=Class#method`（Surefire）。集成测试需要 Docker 来运行 Testcontainers。" },
    },
    {
      id: "q.m00.doc-vs-code", category: "project", difficulty: "intermediate", format: "single", lessonId: "m00-repo-navigation",
      prompt: { en: "`docs/architecture.md` says the event read path is \"database only, no cache\". The code has `EventDetailCache` and `EventListCache`. What should you say in an interview?", zh: "`docs/architecture.md` 说活动读取路径“只走数据库、没有缓存”。代码里却有 `EventDetailCache` 和 `EventListCache`。面试时你该怎么说？" },
      options: [
        { id: "a", text: { en: "Follow the doc; caches are probably disabled", zh: "以文档为准；缓存可能被禁用了" }, correct: false, why: { en: "`activity.read-cache.enabled` defaults to true.", zh: "`activity.read-cache.enabled` 默认为 true。" } },
        { id: "b", text: { en: "The doc predates the cache (commit 16e46e7); the current code reads through L0–L3", zh: "该文档早于缓存（commit 16e46e7）；当前代码通过 L0–L3 读取" }, correct: true, why: { en: "Code is primary evidence; name the change.", zh: "代码是主要证据；要说出是哪个改动。" } },
        { id: "c", text: { en: "Avoid the topic", zh: "回避这个话题" }, correct: false, why: { en: "Interviewers value precision about what changed.", zh: "面试官看重你对变化的准确把握。" } },
      ],
      hints: [{ en: "Which evidence is primary?", zh: "哪种证据是主要的？" }],
      explanation: { en: "\"The doc says X; the current code does Y\" is the honest pattern.", zh: "“文档说 X；当前代码做的是 Y”是诚实的表达方式。" },
      refs: ["m01.query-list-stream"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m00.journey", topic: "project", front: { en: "The product journey in one line?", zh: "一句话说出产品旅程？" }, back: { en: "Discover → Plan → Prepare → Finish preparation → saved Plan → Go in real life → Remember → optionally share back.", zh: "Discover → Plan → Prepare → Finish preparation → 保存的 Plan → 线下真实出行 → Remember → 可选地分享回去。" }, ref: "m00.prd-journey" },
    { id: "fc.m00.four-guarantees", topic: "project", front: { en: "Four guarantees of registration?", zh: "报名的四个保证？" }, back: { en: "No overselling; one active registration per person and event; status/window rules; honest eventual outcome.", zh: "不超卖；每人每活动一个有效报名；状态/时间窗口规则；最终结果诚实。" } },
    { id: "fc.m00.queued", topic: "project", front: { en: "202 QUEUED means…?", zh: "202 QUEUED 表示……？" }, back: { en: "Admitted in Redis, waiting for the consumer to write PostgreSQL. Not registered yet.", zh: "已在 Redis 准入，等待消费者写入 PostgreSQL。还不是已报名。" }, ref: "m00.controller-join" },
    { id: "fc.m00.stage1", topic: "database", front: { en: "Stage 1 (f5198ea) in one sentence?", zh: "一句话说明阶段 1（f5198ea）？" }, back: { en: "Synchronous join: insert PENDING, conditional UPDATE `seats_taken < capacity`, confirm — correct but a hot row.", zh: "同步报名：插入 PENDING、条件 UPDATE `seats_taken < capacity`、确认——正确但形成热点行。" }, ref: "m00.try-reserve-seat" },
    { id: "fc.m00.stage2", topic: "redis", front: { en: "Stage 2 in one sentence?", zh: "一句话说明阶段 2？" }, back: { en: "Redis Lua decides atomically and XADDs; a consumer confirms in PostgreSQL with the same conditional UPDATE; failures compensate.", zh: "Redis Lua 原子决策并 XADD；消费者在 PostgreSQL 中用同样的条件 UPDATE 确认；失败则补偿。" } },
    { id: "fc.m00.ports", topic: "project", front: { en: "Ports: activity, notification, gateway?", zh: "端口：activity、notification、gateway？" }, back: { en: "activity-service 8084, notification-service 8087 (default), api-gateway 8080 (empty shell).", zh: "activity-service 8084、notification-service 8087（默认）、api-gateway 8080（空壳）。" } },
    { id: "fc.m00.kafka-honesty", topic: "kafka", front: { en: "What must you never claim about Kafka here?", zh: "这里绝不能声称 Kafka 有什么？" }, back: { en: "Broker HA or replication: the lab runs a single KRaft broker.", zh: "Broker 高可用或副本：实验室只运行一个 KRaft Broker。" } },
    { id: "fc.m00.verify", topic: "project", front: { en: "How do you verify a claim about the code?", zh: "如何验证关于代码的一个说法？" }, back: { en: "grep the symbol → find its test → run it with -Dtest → check git log/show for history.", zh: "grep 符号 → 找到测试 → 用 -Dtest 运行 → 用 git log/show 查历史。" } },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m00-group-event", en: "Group Event", zh: "团体活动（Group Event）", definition: { en: "A scheduled outing with a limited number of seats, created and managed only by administrators through the backend.", zh: "一次有固定座位数的计划出行，只能由管理员通过后端创建和管理。" }, projectExample: { en: "Table `group_events` in `activity_db`; entity `GroupEvent`.", zh: "`activity_db` 中的 `group_events` 表；实体 `GroupEvent`。" }, lessonIds: ["m00-product"] },
    { id: "g.m00-source-of-truth", en: "Source of truth", zh: "事实来源（Source of truth）", definition: { en: "The store whose data wins when copies disagree.", zh: "当多个副本不一致时，以其数据为准的那个存储。" }, projectExample: { en: "PostgreSQL for registrations; Redis holds admission state and caches.", zh: "报名以 PostgreSQL 为准；Redis 保存准入状态和缓存。" }, lessonIds: ["m00-product", "m00-architecture-tour"] },
    { id: "g.m00-overselling", en: "Overselling", zh: "超卖（Overselling）", definition: { en: "Granting more reservations than capacity allows.", zh: "发放的预订数超过容量。" }, projectExample: { en: "Invariant NO_OVERSELLING in lab run S02: confirmed ≤ capacity.", zh: "实验 S02 中的不变量 NO_OVERSELLING：confirmed ≤ capacity。" }, pronunciation: "oh-ver-SELL-ing", lessonIds: ["m00-registration-problem"] },
    { id: "g.m00-hot-row", en: "Hot row", zh: "热点行（Hot row）", definition: { en: "A single database row updated by many concurrent transactions, so they serialise on its row lock.", zh: "被大量并发事务更新的同一行数据，导致它们在该行锁上串行。" }, projectExample: { en: "The `group_events` row of a popular event under stage-1 joins.", zh: "阶段 1 报名时热门活动在 `group_events` 中的那一行。" }, lessonIds: ["m00-registration-problem"] },
    { id: "g.m00-admission", en: "Admission", zh: "准入（Admission）", definition: { en: "The fast, atomic decision that reserves a place in the processing queue; not yet a registration.", zh: "快速、原子地在处理队列中预留一个位置的决定；还不是报名。" }, projectExample: { en: "`admit-group-event.lua` returning 0 (ADMITTED) and XADDing to `groupevent:registrations`.", zh: "`admit-group-event.lua` 返回 0（ADMITTED）并 XADD 到 `groupevent:registrations`。" }, lessonIds: ["m00-registration-problem"] },
    { id: "g.m00-service-boundary", en: "Service boundary", zh: "服务边界（Service boundary）", definition: { en: "The line around what one service owns: its API, its data and its database; others reach it only through its API.", zh: "一个服务所拥有内容的边界：它的 API、数据和数据库；其他服务只能通过 API 访问。" }, projectExample: { en: "activity_db references trails only by `trail_id`; existence is checked over HTTP (`TrailCatalogClient`).", zh: "activity_db 只通过 `trail_id` 引用步道；存在性通过 HTTP 检查（`TrailCatalogClient`）。" }, lessonIds: ["m00-architecture-tour"] },
    { id: "g.m00-testcontainers", en: "Testcontainers", zh: "Testcontainers", definition: { en: "A library that starts real dependencies (PostgreSQL, Redis, Kafka) in Docker for tests.", zh: "在测试中用 Docker 启动真实依赖（PostgreSQL、Redis、Kafka）的库。" }, projectExample: { en: "`AbstractIntegrationTest` uses `TestPostgres.INSTANCE` and `TestRedis.INSTANCE` with `@ServiceConnection`.", zh: "`AbstractIntegrationTest` 通过 `@ServiceConnection` 使用 `TestPostgres.INSTANCE` 和 `TestRedis.INSTANCE`。" }, lessonIds: ["m00-repo-navigation"] },
  ],
}

export default bundle
