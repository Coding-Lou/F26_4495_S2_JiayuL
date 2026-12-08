import type { ContentBundle } from "../schema"

/**
 * Module m05: Redis Fundamentals and Atomic Admission (every lesson except m05-lua-admission,
 * which lives in m05-exemplar-lua-admission.ts). Facts verified against activity-service sources,
 * application.yaml, deploy/local-demo, Project/k8s/redis.yaml and the Spring Data Redis 4.1.1 jar.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m05-redis-data-types
    {
      id: "m05-redis-data-types",
      moduleId: "m05",
      order: 10,
      title: { en: "Redis architecture and the data types this project uses", zh: "Redis 架构与本项目用到的数据类型" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m04-read-then-update"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "Admission must answer in milliseconds for hundreds of simultaneous requests, remember who already holds a place, know whether the event is open, and hand every admitted person to a background worker. Which Redis data structure fits each of those four jobs — and what does Redis guarantee about running commands concurrently?",
        zh: "准入必须在几毫秒内回应数百个同时到达的请求，记住谁已经占了位置，知道活动是否开放，并把每个被准入的人交给后台工作者。这四件事分别适合哪种 Redis 数据结构？Redis 对并发执行命令又有什么保证？",
      },
      prerequisiteKnowledge: {
        en: "Key-value thinking (a key maps to a value) and the check-then-act race. No Redis experience needed.",
        zh: "键值思维（一个 key 对应一个值）以及检查再执行竞态。不需要 Redis 经验。",
      },
      naive: {
        explanation: {
          en: "A beginner stores everything as JSON strings: one key per event holding `{\"seats\": 10, \"admitted\": [...], \"status\": \"OPEN\"}`. Every admission must GET the JSON, parse it in Java, modify it and SET it back — a read-modify-write over the network, exactly the race Module 04 warned about, plus a growing blob.",
          zh: "初学者把一切都存成 JSON 字符串：每个活动一个 key，值为 `{\"seats\": 10, \"admitted\": [...], \"status\": \"OPEN\"}`。每次准入都要 GET JSON、在 Java 中解析修改、再 SET 回去——跨网络的读-改-写，正是模块 04 警告过的竞态，而且数据块还会越长越大。",
        },
      },
      solution: {
        en: "**Architecture in three facts.** (1) Redis keeps data in memory and executes commands **one at a time on its main thread**, so every single command is atomic. (2) Durability is configured, not automatic: the Local Demo (`deploy/local-demo/docker-compose.demo.yml`) and `Project/k8s/redis.yaml` both start `redis-server --appendonly yes` (AOF persistence), and `docs/deployment.md` warns that losing Redis loses queued admissions and counters. (3) The project uses a **single, non-cluster** Redis (`docs/deployment.md` §5).\n\n**One data type per job** (key layout from `GroupEventSeatStore`):\n\n| Job | Key | Type | Commands used by the project |\n|---|---|---|---|\n| Seats left | `groupevent:<eventId>:seats` | **String** holding an integer | `GET`, `SET` (`setRemainingSeats`), `DECR` (admit), `INCR` (release), `EXISTS` |\n| Who is admitted | `groupevent:<eventId>:admitted` | **Set** of subjects | `SISMEMBER` (admit, `isAdmitted`), `SADD` (admit), `SREM` (release) |\n| Is the event open | `groupevent:<eventId>:meta` | **Hash** `status`, `opensAt`, `closesAt` | `HMGET` (admit), `HSET` (`setEventMeta`, lazy load), `EXISTS` |\n| Work for the consumer | `groupevent:registrations` | **Stream** | `XADD`, `XGROUP CREATE … MKSTREAM`, `XREADGROUP`, `XACK`, `XPENDING`, `XCLAIM` (Module 06) |\n| Failed work | `groupevent:registrations:dlq` | **Stream** | `XADD` with `MAXLEN` |\n\n**Not used on the registration path:** List (e.g. `LPUSH`/`BRPOP` queues) and Sorted Set (e.g. leaderboards, delay queues by score). A Stream replaced what a List-based queue would do, adding consumer groups and acknowledgements.\n\n**TTL:** no registration key has an expiry (there is no `expire` call in the `redis` package). That is deliberate: if the counter or the admitted set expired, admission would answer `NOT_READY` or forget who holds a seat. TTLs are used by the read cache (Module 08), where losing a key only costs a cache miss.",
        zh: "**三条架构事实。** (1) Redis 把数据放在内存中，并**在主线程上一次执行一条命令**，所以每条命令都是原子的。(2) 持久化需要配置，而不是自动的：本地演示（`deploy/local-demo/docker-compose.demo.yml`）和 `Project/k8s/redis.yaml` 都以 `redis-server --appendonly yes`（AOF 持久化）启动，`docs/deployment.md` 警告丢失 Redis 会丢失排队中的准入和计数器。(3) 项目使用**单实例、非集群**的 Redis（`docs/deployment.md` §5）。\n\n**每项工作一种数据类型**（Key 布局来自 `GroupEventSeatStore`）：\n\n| 工作 | Key | 类型 | 项目使用的命令 |\n|---|---|---|---|\n| 剩余座位 | `groupevent:<eventId>:seats` | 存整数的 **String** | `GET`、`SET`（`setRemainingSeats`）、`DECR`（准入）、`INCR`（释放）、`EXISTS` |\n| 谁已被准入 | `groupevent:<eventId>:admitted` | subject 的 **Set** | `SISMEMBER`（准入、`isAdmitted`）、`SADD`（准入）、`SREM`（释放） |\n| 活动是否开放 | `groupevent:<eventId>:meta` | **Hash**：`status`、`opensAt`、`closesAt` | `HMGET`（准入）、`HSET`（`setEventMeta`、懒加载）、`EXISTS` |\n| 消费者的工作 | `groupevent:registrations` | **Stream** | `XADD`、`XGROUP CREATE … MKSTREAM`、`XREADGROUP`、`XACK`、`XPENDING`、`XCLAIM`（模块 06） |\n| 失败的工作 | `groupevent:registrations:dlq` | **Stream** | 带 `MAXLEN` 的 `XADD` |\n\n**报名路径上没有使用**：List（例如 `LPUSH`/`BRPOP` 队列）和 Sorted Set（例如排行榜、按分数的延时队列）。Stream 替代了基于 List 的队列，并增加了消费者组和确认机制。\n\n**TTL**：报名相关的 key 都没有过期时间（`redis` 包中没有任何 `expire` 调用）。这是刻意的：如果计数器或已准入集合过期，准入会返回 `NOT_READY` 或忘记谁占着座位。TTL 用在读缓存中（模块 08），那里丢失 key 只是一次缓存未命中。",
      },
      sourceRefs: [
        { ref: "core.seatstore-keys", note: { en: "The class Javadoc is the key-layout contract. Note: the Javadoc writes `{id}` as a placeholder; the real keys contain the bare UUID (see `eventKey`), so there is no Redis Cluster hash tag.", zh: "类的 Javadoc 就是 Key 布局契约。注意：Javadoc 中的 `{id}` 只是占位符；真实的 key 直接包含 UUID（见 `eventKey`），所以没有 Redis Cluster 的 hash tag。" } },
        { ref: "m05.seatstore-counter", note: { en: "The counter is a plain String holding digits. `setRemainingSeats` refuses negatives; `getRemainingSeats` returns `null` for a missing key — missing and zero are different states.", zh: "计数器是存数字的普通 String。`setRemainingSeats` 拒绝负数；key 不存在时 `getRemainingSeats` 返回 `null`——不存在和为零是两种不同状态。" } },
        { ref: "m05.seatstore-meta", note: { en: "A Hash with three fields; times are stored as epoch milliseconds strings so Lua can compare numbers.", zh: "一个三字段的 Hash；时间以毫秒时间戳字符串存储，方便 Lua 做数值比较。" } },
        { ref: "m05.seatstore-is-admitted", note: { en: "`SISMEMBER` through `opsForSet().isMember`. A `null` reply is treated as an error, never as \"not admitted\".", zh: "通过 `opsForSet().isMember` 执行 `SISMEMBER`。`null` 回复被当作错误，绝不当作“未准入”。" } },
      ],
      extraCode: [
        {
          lang: "bash",
          generic: true,
          caption: { en: "Try the four types in redis-cli (local sandbox)", zh: "在 redis-cli 中试试这四种类型（本地沙箱）" },
          code: `SET groupevent:e1:seats 2          # String counter
DECR groupevent:e1:seats           # -> 1 (atomic)
SADD groupevent:e1:admitted u1     # -> 1 (added)
SADD groupevent:e1:admitted u1     # -> 0 (already a member)
SISMEMBER groupevent:e1:admitted u1  # -> 1
HSET groupevent:e1:meta status OPEN opensAt 1700000000000 closesAt 1900000000000
HMGET groupevent:e1:meta status opensAt closesAt
XADD groupevent:registrations '*' eventId e1 participantSubject u1   # -> 1700000000123-0
TTL groupevent:e1:seats            # -> -1 (no expiry, by design)`,
        },
      ],
      testWalkthroughIds: ["GroupEventSeatStoreTests#takesThreeSeatsFromTen", "GroupEventSeatStoreTests#admittedAddsOneStreamMessageWithEventIdAndSubject"],
      recall: [
        { prompt: { en: "Map each registration job to its Redis type.", zh: "把每项报名工作对应到它的 Redis 类型。" }, answer: { en: "Seats left → String (DECR/INCR). Admitted subjects → Set (SISMEMBER/SADD/SREM). Event status and window → Hash (HMGET/HSET). Work queue and dead letters → Streams.", zh: "剩余座位 → String（DECR/INCR）。已准入 subject → Set（SISMEMBER/SADD/SREM）。活动状态与窗口 → Hash（HMGET/HSET）。工作队列与死信 → Stream。" } },
        { prompt: { en: "Why do registration keys have no TTL?", zh: "为什么报名相关的 key 没有 TTL？" }, answer: { en: "They are state, not cache. An expired counter would make admission NOT_READY; an expired admitted set would forget seat holders and allow double admission.", zh: "它们是状态，不是缓存。计数器过期会让准入返回 NOT_READY；已准入集合过期会忘记占座者，导致重复准入。" } },
      ],
      quizIds: ["q.m05.types-match", "q.m05.no-ttl", "q.m05.single-thread"],
      summary: {
        keyPoints: [
          { en: "Redis runs commands one at a time: each command is atomic, sequences are not.", zh: "Redis 一次执行一条命令：单条命令原子，命令序列不是。" },
          { en: "String counter, Set of admitted subjects, Hash of event meta, Streams for work and dead letters.", zh: "String 计数器、已准入 subject 的 Set、活动元数据 Hash、工作与死信 Stream。" },
          { en: "Registration keys never expire; durability comes from AOF (appendonly yes).", zh: "报名 key 永不过期；持久性来自 AOF（appendonly yes）。" },
          { en: "Single non-cluster Redis is a documented requirement.", zh: "单实例非集群 Redis 是有文档记录的要求。" },
        ],
        misconceptions: [
          { en: "\"Redis is a cache, so data loss is fine.\" — Here Redis holds queued admissions that exist nowhere else yet.", zh: "“Redis 是缓存，丢数据没关系。”——这里 Redis 保存着尚未写入其他地方的排队准入。" },
          { en: "\"Missing counter means zero seats.\" — Missing is NOT_READY; zero is FULL.", zh: "“计数器不存在就是零座位。”——不存在是 NOT_READY；零是 FULL。" },
        ],
      },
      glossary: ["g.m05-redis-set", "g.m05-redis-hash", "g.m05-ttl"],
      playgrounds: ["b-redis-lua"],
    },

    // ------------------------------------------------------------------ m05-key-design-roundtrips
    {
      id: "m05-key-design-roundtrips",
      moduleId: "m05",
      order: 20,
      title: { en: "Key design, round trips and timeouts", zh: "Key 设计、网络往返与超时" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m05-redis-data-types"],
      goals: ["capstone", "intermediate", "l4", "l5"],
      businessProblem: {
        en: "Each admission touches four keys. If Java sends one command per step, a join costs four network round trips — each one a chance for another client to interleave and for a timeout to strike. The key names must also let us find, inspect and repair one event's state, and keep events independent of each other. How should the keys be named, and how many round trips does a join cost?",
        zh: "每次准入要访问四个 key。如果 Java 每一步发一条命令，一次报名就要四次网络往返——每次往返都给了其他客户端插入的机会，也都可能超时。Key 的命名还必须让我们能查找、检查和修复某个活动的状态，并让各个活动互不影响。Key 应该怎么命名？一次报名需要几次往返？",
      },
      prerequisiteKnowledge: {
        en: "The data types of the previous lesson; what a network round trip (RTT) is: request travels to Redis, reply travels back — usually far slower than the command itself.",
        zh: "上一课的数据类型；什么是网络往返（RTT）：请求到达 Redis、回复返回——通常比命令本身慢得多。",
      },
      naive: {
        explanation: {
          en: "Two naive choices: (1) one Java call per command (GET, SISMEMBER, DECR, SADD, XADD — five round trips), and (2) building key names *inside* a Lua script from an event id (`'groupevent:' .. ARGV[1] .. ':seats'`).",
          zh: "两个朴素选择：(1) 每条命令一次 Java 调用（GET、SISMEMBER、DECR、SADD、XADD——五次往返）；(2) 在 Lua 脚本*内部*用活动 id 拼接 key 名（`'groupevent:' .. ARGV[1] .. ':seats'`）。",
        },
        code: {
          lang: "lua",
          generic: true,
          caption: { en: "Naive: keys built inside the script (NOT project code)", zh: "朴素做法：在脚本内拼接 key（非项目代码）" },
          code: `-- Redis cannot know which keys this script touches before running it
local seats = 'groupevent:' .. ARGV[1] .. ':seats'
local admitted = 'groupevent:' .. ARGV[1] .. ':admitted'
if redis.call('SISMEMBER', admitted, ARGV[2]) == 1 then return 2 end`,
        },
      },
      failure: {
        explanation: {
          en: "Five round trips multiply latency (5 × RTT) and open four gaps where other admissions interleave — the overselling race. Keys built inside a script break a Redis scripting rule: all keys must be passed in `KEYS[]` so the server (and a Redis Cluster router) knows which keys a script touches. A further trap is a key layout with one giant shared key per feature, which turns every event into one hot key and makes cleanup of a single event impossible.",
          zh: "五次往返让延迟成倍增加（5 × RTT），并打开四个让其他准入插入的缺口——即超卖竞态。在脚本内拼接 key 违反了 Redis 脚本规则：所有 key 都必须通过 `KEYS[]` 传入，这样服务器（以及 Redis Cluster 路由）才知道脚本访问哪些 key。另一个陷阱是整个功能共用一个巨大的 key，让所有活动变成同一个热点 key，也无法单独清理某个活动。",
        },
      },
      solution: {
        en: "**Key layout** (`GroupEventSeatStore`): a namespace, the entity id, and a role — `groupevent:<eventId>:seats`, `:admitted`, `:meta` — plus two shared streams `groupevent:registrations` and `groupevent:registrations:dlq`. Java builds every name in one place (`eventKey(eventId, suffix)`), so the layout cannot drift between call sites. Per-event keys keep events independent: one event's burst never touches another event's keys, and an operator can inspect one event with three `redis-cli` commands. The stream is shared so a single consumer group serves all events.\n\n**One round trip per decision.** `admit` sends one `EVALSHA` carrying 4 keys and 3 arguments; the whole check-and-reserve runs inside Redis. Compensation (`releaseAndAcknowledge`) is also one script. Reads that do not decide anything stay single commands: `isAdmitted` (one `SISMEMBER`) in fulfillment and in the status endpoint.\n\n**KEYS[] discipline and its limit.** Every script receives its keys in `KEYS[]`, never builds them. That is *necessary* for Redis Cluster but **not sufficient**: the keys have no hash tag, and the admission script touches per-event keys *and* the global stream in one call, so in a cluster they would live in different slots and Redis would refuse the script (CROSSSLOT). The repository says so explicitly — `015-registration-reliability.md` §7 lists it as limitation (f), and `docs/deployment.md` §5 requires a single-shard Redis.\n\n**Timeouts.** `application.yaml` sets `connect-timeout: 1s` and command `timeout: 2s` (overridable by `ACTIVITY_REDIS_*`). A timeout is not proof that a command failed — Module 07 builds on this.\n\n**Creation order.** `GroupEventService.create` writes the meta **before** the counter (\"an event with a counter but no meta would only be refused as not ready\"), each in its own try/catch so a Redis failure never hides the saved event. A missing meta is reloaded lazily on the first join; a missing counter is not (joins answer `503 SEAT_COUNTER_NOT_READY` until an operator sets it).",
        zh: "**Key 布局**（`GroupEventSeatStore`）：命名空间 + 实体 id + 角色——`groupevent:<eventId>:seats`、`:admitted`、`:meta`——外加两个共享 Stream：`groupevent:registrations` 和 `groupevent:registrations:dlq`。Java 在一个地方（`eventKey(eventId, suffix)`）构建所有名字，因此各调用点之间不会出现布局漂移。按活动划分的 key 让活动互不影响：一个活动的突发流量不会碰到其他活动的 key，运维人员用三条 `redis-cli` 命令就能检查一个活动。Stream 是共享的，这样一个消费者组就能服务所有活动。\n\n**每个决策一次往返。** `admit` 发送一条携带 4 个 key 和 3 个参数的 `EVALSHA`；整个“检查并预留”在 Redis 内部完成。补偿（`releaseAndAcknowledge`）同样是一个脚本。不做决策的读取保持单条命令：履约和状态接口中的 `isAdmitted`（一条 `SISMEMBER`）。\n\n**KEYS[] 规范及其局限。** 每个脚本都通过 `KEYS[]` 接收 key，从不自己拼接。这对 Redis Cluster 是*必要*的，但**并不充分**：这些 key 没有 hash tag，准入脚本在一次调用中既访问按活动的 key *又*访问全局 Stream，在集群中它们会落在不同槽位，Redis 会拒绝执行脚本（CROSSSLOT）。仓库明确写了这一点——`015-registration-reliability.md` §7 把它列为局限 (f)，`docs/deployment.md` §5 要求单分片 Redis。\n\n**超时。** `application.yaml` 设置 `connect-timeout: 1s` 和命令 `timeout: 2s`（可用 `ACTIVITY_REDIS_*` 覆盖）。超时并不能证明命令失败——模块 07 会在此基础上展开。\n\n**创建顺序。** `GroupEventService.create` 先写元数据**再**写计数器（“只有计数器没有元数据的活动只会被当作未就绪而拒绝”），各自放在独立的 try/catch 中，Redis 失败绝不会掩盖已保存的活动。缺失的元数据会在第一次报名时懒加载；缺失的计数器不会（在运维人员设置之前，报名返回 `503 SEAT_COUNTER_NOT_READY`）。",
      },
      solutionMermaid: `flowchart LR
  J[EventRegistrationService.join] -->|1 round trip: EVALSHA 4 keys 3 args| R[(Redis)]
  subgraph per-event keys
    S["groupevent:<id>:seats (String)"]
    A["groupevent:<id>:admitted (Set)"]
    M["groupevent:<id>:meta (Hash)"]
  end
  subgraph shared
    ST["groupevent:registrations (Stream)"]
    DL["groupevent:registrations:dlq (Stream)"]
  end
  R --- S
  R --- A
  R --- M
  R --- ST`,
      sourceRefs: [
        {
          ref: "m05.seatstore-keyfns",
          note: {
            en: "All names come from `eventKey`: `\"groupevent:\" + eventId + \":\" + suffix`. No braces, so no hash tag — the `{id}` in the class Javadoc is only a placeholder. Package-private accessors (`admittedKey`, `metaKey`, `streamKey`, `deadLetterKey`) exist so tests can inspect state without duplicating the layout.",
            zh: "所有名字都来自 `eventKey`：`\"groupevent:\" + eventId + \":\" + suffix`。没有花括号，因此没有 hash tag——类 Javadoc 中的 `{id}` 只是占位符。包级访问方法（`admittedKey`、`metaKey`、`streamKey`、`deadLetterKey`）的存在，是为了让测试能检查状态而不重复定义布局。",
          },
        },
        {
          ref: "core.seatstore-admit",
          note: {
            en: "One `redis.execute(ADMIT_SCRIPT, List.of(4 keys), 3 args)` call = one round trip for the entire decision.",
            zh: "一次 `redis.execute(ADMIT_SCRIPT, List.of(4 个 key), 3 个参数)` 调用 = 整个决策只需一次往返。",
          },
        },
        {
          ref: "m05.yaml-redis",
          note: {
            en: "1 s to connect, 2 s per command. After 2 s the client gives up — but Redis may still execute a command it already received.",
            zh: "连接 1 秒，每条命令 2 秒。2 秒后客户端放弃——但 Redis 可能仍会执行它已经收到的命令。",
          },
        },
        {
          ref: "m05.create-loads-redis",
          note: {
            en: "PostgreSQL first, then Redis meta, then the counter, each Redis write guarded by its own `catch (DataAccessException)` with a warning. The comment explains the order and points at the lazy repair.",
            zh: "先 PostgreSQL，再写 Redis 元数据，再写计数器，每次 Redis 写入都由独立的 `catch (DataAccessException)` 保护并记录警告。注释解释了顺序，并指出懒修复机制。",
          },
        },
      ],
      extraCode: [
        {
          lang: "bash",
          generic: true,
          caption: { en: "Inspecting one event in production-like Redis (operator view)", zh: "在类生产 Redis 中检查一个活动（运维视角）" },
          code: `redis-cli GET      groupevent:6f1c...:seats
redis-cli SCARD    groupevent:6f1c...:admitted
redis-cli HGETALL  groupevent:6f1c...:meta
redis-cli XINFO GROUPS groupevent:registrations   # lag, pending, last-delivered-id`,
        },
      ],
      testWalkthroughIds: ["wt.m05.missing-counter", "GroupEventAdmissionEligibilityTests#creatingAnEventLoadsItsMetaAndCounter", "GroupEventServiceRedisFailureTests#redisLoadFailureDoesNotHideTheSavedEvent", "GroupEventAdmissionEligibilityTests#missingMetaIsLoadedFromPostgresOnTheFirstJoin"],
      tradeoffs: [
        {
          option: { en: "Per-event keys + one shared stream (project)", zh: "按活动划分的 key + 一个共享 Stream（本项目）" },
          pros: { en: "Events isolated, easy to inspect; one consumer group for all events.", zh: "活动相互隔离、易于检查；一个消费者组服务所有活动。" },
          cons: { en: "The script mixes per-event keys with a global key: incompatible with Redis Cluster without redesign (e.g. hash-tagged keys and a stream per slot).", zh: "脚本混用按活动 key 与全局 key：不重新设计就无法兼容 Redis Cluster（例如带 hash tag 的 key 和按槽位划分的 Stream）。" },
        },
        {
          option: { en: "Pipelining separate commands", zh: "用 pipeline 发送多条命令" },
          pros: { en: "One round trip without scripting.", zh: "不写脚本也只需一次往返。" },
          cons: { en: "Commands are not atomic as a group and cannot depend on each other's results — useless for check-then-act.", zh: "整组命令不是原子的，也不能依赖彼此的结果——对“检查再执行”毫无用处。" },
        },
        {
          option: { en: "MULTI/EXEC with WATCH", zh: "MULTI/EXEC 配合 WATCH" },
          pros: { en: "Optimistic transaction built into Redis.", zh: "Redis 内置的乐观事务。" },
          cons: { en: "Under a burst the WATCHed key changes constantly, so most transactions abort and retry; extra round trips.", zh: "突发时被 WATCH 的 key 不断变化，大多数事务会中止重试；而且有额外往返。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Counter write fails at event creation", zh: "创建活动时计数器写入失败" }, whatHappens: { en: "The event is saved; meta may exist; the counter does not. Admission returns NOT_READY (3) → `SeatCounterNotReadyException` → 503 `SEAT_COUNTER_NOT_READY` with `outcome: NOT_EXECUTED`.", zh: "活动已保存；元数据可能存在；计数器不存在。准入返回 NOT_READY（3）→ `SeatCounterNotReadyException` → 503 `SEAT_COUNTER_NOT_READY`，`outcome: NOT_EXECUTED`。" }, recovery: { en: "No automatic rebuild by design (in-flight admissions make a rebuild unsafe); an operator must set the counter (doc limitation (b)).", zh: "按设计不自动重建（在途准入让重建不安全）；需运维人员设置计数器（文档局限 (b)）。" } },
        { stage: { en: "Meta missing (Redis data loss or an older event)", zh: "元数据缺失（Redis 数据丢失或旧活动）" }, whatHappens: { en: "Admission returns META_MISSING (4); `join` loads the meta from PostgreSQL with `loadEventMetaIfAbsent` and retries once.", zh: "准入返回 META_MISSING（4）；`join` 用 `loadEventMetaIfAbsent` 从 PostgreSQL 加载元数据并重试一次。" }, recovery: { en: "Safe because the meta is derived from the authoritative database and written only if absent.", zh: "安全，因为元数据来自权威数据库，且只在不存在时写入。" } },
        { stage: { en: "Redis command times out after 2 s", zh: "Redis 命令 2 秒后超时" }, whatHappens: { en: "`QueryTimeoutException`; the script may or may not have run.", zh: "`QueryTimeoutException`；脚本可能执行了，也可能没有。" }, recovery: { en: "503 with `outcome: UNKNOWN`; the status endpoint tells the truth (Module 07).", zh: "返回 503，`outcome: UNKNOWN`；由状态接口说明真相（模块 07）。" } },
      ],
      recall: [
        { prompt: { en: "How many round trips does one admission cost, and why does it matter beyond latency?", zh: "一次准入需要几次往返？除了延迟，为什么这很重要？" }, answer: { en: "One (a single EVALSHA). Besides latency, fewer round trips mean no gaps where other clients can interleave between check and write.", zh: "一次（一条 EVALSHA）。除了延迟，往返少意味着检查与写入之间没有让其他客户端插入的缺口。" } },
        { prompt: { en: "Is the admission script Redis Cluster compatible because it uses KEYS[]?", zh: "准入脚本因为使用了 KEYS[] 就兼容 Redis Cluster 吗？" }, answer: { en: "No. KEYS[] is necessary but not sufficient: the keys have no common hash tag and include the global stream, so they map to different slots and Cluster would refuse the script. The docs require single-shard Redis.", zh: "不。KEYS[] 是必要但不充分的：这些 key 没有共同的 hash tag，还包含全局 Stream，因此会映射到不同槽位，集群会拒绝该脚本。文档要求单分片 Redis。" } },
        { prompt: { en: "Why is the meta written before the counter at creation?", zh: "为什么创建时先写元数据再写计数器？" }, answer: { en: "A counter without meta would be refused as not ready; meta without counter is also refused, but the meta can be repaired lazily while the counter cannot. Writing meta first minimises the broken window, and each write fails independently without hiding the saved event.", zh: "只有计数器没有元数据会被当作未就绪拒绝；只有元数据没有计数器也会被拒绝，但元数据可以懒修复，计数器不行。先写元数据能缩小异常窗口，且每次写入独立失败，不掩盖已保存的活动。" } },
      ],
      quizIds: ["q.m05.keys-cluster", "q.m05.roundtrips-predict", "q.m05.missing-counter-response", "q.m05.keys-interview"],
      interviewIds: ["q.m05.keys-interview"],
      spoken: {
        s30: "Each event has three keys — seats, admitted and meta — named groupevent, event id, role, and there's one shared registration stream. Admission is one EVALSHA call with all four keys passed in KEYS, so it's one round trip and atomic. One honest limit: the keys have no hash tag, so this needs a single non-cluster Redis.",
        s60: "Key design: a namespace, the event id and a role — seats is a String counter, admitted is a Set of subjects, meta is a Hash with status and the registration window — and a shared stream that one consumer group drains. Java builds every name in one helper, and scripts always receive keys through KEYS, never build them. The whole admission is one round trip, which matters for latency and because there's no gap for other clients to interleave. Timeouts are one second to connect and two seconds per command. And I'd be upfront that passing keys in KEYS isn't enough for Redis Cluster: the script mixes per-event keys with the global stream, so the deployment docs require a single-shard Redis.",
        s120: "I'd describe it at three levels. Naming: groupevent colon event id colon role, built in one helper method, so the seats counter, the admitted set and the meta hash for an event are always together and easy to inspect, and one event's burst never touches another's keys. The stream groupevent:registrations is shared so one consumer group serves every event, with a separate dead-letter stream. Round trips: the decision is one EVALSHA with four keys and three arguments; compensation is also one script; only non-deciding reads like isAdmitted are plain commands. With a two-second command timeout, fewer round trips also means fewer places to hit an ambiguous timeout. Operations: at creation we write the meta before the counter, each in its own try-catch so a Redis outage never hides the saved event; a missing meta is reloaded lazily from Postgres, but a missing counter is deliberately not rebuilt automatically because in-flight admissions would make the number wrong, so joins answer 503 SEAT_COUNTER_NOT_READY with outcome NOT_EXECUTED. The limitation I'd call out: no hash tags plus a global stream key in the same script means it would fail with CROSSSLOT on Redis Cluster; the docs require single-shard Redis, and moving to Cluster would mean hash-tagged keys and per-slot streams.",
      },
      summary: {
        keyPoints: [
          { en: "namespace:id:role keys built in one helper; per-event keys + shared stream.", zh: "namespace:id:role 形式的 key 由一个辅助方法构建；按活动 key + 共享 Stream。" },
          { en: "One script = one round trip = no interleaving gap.", zh: "一个脚本 = 一次往返 = 没有交错缺口。" },
          { en: "Pass every key via KEYS[]; still not Cluster-safe without hash tags — single-shard Redis required.", zh: "所有 key 通过 KEYS[] 传入；没有 hash tag 仍不兼容集群——要求单分片 Redis。" },
          { en: "Timeouts (1 s connect, 2 s command) produce unknown outcomes, not failures.", zh: "超时（连接 1 秒、命令 2 秒）产生的是未知结果，不是失败。" },
        ],
        misconceptions: [
          { en: "\"Using KEYS[] makes my script cluster-ready.\" — Only if all keys hash to one slot.", zh: "“用了 KEYS[] 脚本就支持集群了。”——只有所有 key 落在同一槽位才行。" },
          { en: "\"Pipelining is the same as a script.\" — Pipelines save round trips but are not atomic and cannot branch.", zh: "“pipeline 和脚本一样。”——pipeline 节省往返，但不原子、也不能分支。" },
        ],
      },
      glossary: ["g.m05-round-trip", "g.m05-hash-tag"],
      playgrounds: ["b-redis-lua"],
    },

    // ------------------------------------------------------------------ m05-lua-scripting-semantics
    {
      id: "m05-lua-scripting-semantics",
      moduleId: "m05",
      order: 25,
      title: { en: "Lua scripting semantics: KEYS/ARGV, call vs pcall, errors, no rollback, EVALSHA", zh: "Lua 脚本语义：KEYS/ARGV、call 与 pcall、错误、无回滚、EVALSHA" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m05-key-design-roundtrips"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Four scripts carry the correctness of registration. A subtle misunderstanding of how Redis runs them — what a missing key returns, what happens when a command errors halfway, how Spring sends them — can silently admit too many people or leave half-written state. You must know the rules precisely before reading the admission and release scripts.",
        zh: "四个脚本承载着报名的正确性。对 Redis 如何执行它们的细微误解——不存在的 key 返回什么、命令中途出错会怎样、Spring 如何发送脚本——都可能悄悄地多准入人数，或留下写了一半的状态。在阅读准入和释放脚本之前，必须准确掌握这些规则。",
      },
      prerequisiteKnowledge: {
        en: "Redis data types and round trips; basic Lua syntax (`local`, `if ... then ... end`, `==`, `~=` for not-equal, `..` for concatenation, tables indexed from 1).",
        zh: "Redis 数据类型与往返；基础 Lua 语法（`local`、`if ... then ... end`、`==`、表示不等于的 `~=`、表示拼接的 `..`、从 1 开始索引的 table）。",
      },
      naive: {
        explanation: {
          en: "Three intuitive but wrong assumptions: (1) `redis.call('GET', missing)` returns `nil`; (2) if a script fails on its last command, Redis undoes the earlier writes; (3) a long script is fine because it runs \"in the background\".",
          zh: "三个直觉上合理但错误的假设：(1) `redis.call('GET', missing)` 返回 `nil`；(2) 脚本在最后一条命令失败时，Redis 会撤销之前的写入；(3) 长脚本没问题，因为它在“后台”运行。",
        },
        code: {
          lang: "lua",
          generic: true,
          caption: { en: "Three bugs in six lines (NOT project code)", zh: "六行代码三个 bug（非项目代码）" },
          code: `local seats = redis.call('GET', KEYS[1])
if seats == nil then return 3 end              -- bug 1: a missing key is false, not nil
redis.call('DECR', KEYS[1])                    -- write happens first...
redis.call('SADD', KEYS[2], ARGV[1])
redis.call('XADD', KEYS[3], 'bad-id', 'f', 'v') -- bug 2: errors here, DECR/SADD are NOT undone
for i = 1, 1000000 do end                      -- bug 3: blocks every other client meanwhile`,
        },
      },
      failure: {
        explanation: {
          en: "Bug 1: the `nil` check never matches, so the script continues with `false` and `tonumber(false)` is `nil` — logic falls through unpredictably. Bug 2: `redis.call` raises a Lua error on the bad `XADD`; the script stops and the client gets an error reply, **but the DECR and SADD stay applied** — a seat is taken and a subject admitted with no stream entry, so no consumer will ever process it. Bug 3: while a script runs, Redis serves nobody else; a slow script is a global outage.",
          zh: "Bug 1：`nil` 判断永远不成立，脚本带着 `false` 继续执行，`tonumber(false)` 是 `nil`——逻辑不可预测地往下走。Bug 2：错误的 `XADD` 让 `redis.call` 抛出 Lua 错误；脚本停止，客户端收到错误回复，**但 DECR 和 SADD 已经生效**——座位被占、subject 被准入，却没有 Stream 消息，永远不会有消费者处理它。Bug 3：脚本运行期间 Redis 不服务任何其他客户端；慢脚本就是全局故障。",
        },
        playgroundId: "b-redis-lua",
      },
      solution: {
        en: "**The rules the project's scripts follow:**\n\n1. **Atomic, isolated, not transactional.** A script runs as one unit; no other command interleaves. But there is **no rollback**: writes executed before an error remain. Therefore: *validate everything first, write last* — every project script returns all its rejection codes before its first write.\n2. **KEYS and ARGV.** `KEYS[n]` are key names, `ARGV[n]` are plain values, both 1-indexed strings. Numbers arrive as strings: convert with `tonumber()` and treat `nil` as invalid input.\n3. **Type conversion.** A missing key (`GET`, `HMGET` field) comes back to Lua as **`false`**, not `nil`. Integer replies become Lua numbers. A Lua number returned by the script becomes an integer reply, which `DefaultRedisScript<Long>` maps to `Long`.\n4. **`redis.call` vs `redis.pcall`.** `redis.call` raises an error that aborts the script and becomes an error reply. `redis.pcall` catches it and returns an error table the script can inspect. The project uses only `redis.call`, because every expected situation is checked beforehand and returned as a code.\n5. **`redis.error_reply(msg)`.** Returns an error to the client on purpose, without throwing in Lua. `admit-group-event.lua` uses it for corrupted input (\"Seat counter is not a number\", \"Admission time is not a number\"); Spring surfaces it as an exception, never as a code.\n6. **Keep scripts short and deterministic.** No loops over large data. Time comes from `ARGV` (the application clock), not from Redis `TIME`, so the Redis check and the PostgreSQL check use the same clock (a documented choice in `015-registration-reliability.md` §3).\n7. **EVALSHA via `DefaultRedisScript`.** `GroupEventSeatStore` builds each script once (`setLocation`, `setResultType(Long.class)`). Spring's `DefaultScriptExecutor` sends `EVALSHA <sha1>` and, if Redis answers `NOSCRIPT` (e.g. after a restart flushed the script cache), falls back to `EVAL` with the full source (verified in the Spring Data Redis 4.1.1 classes).\n\n**`load-group-event-meta.lua` line by line** (write-if-absent): `EXISTS KEYS[1]` → if 1, `return 0` (an explicit `setEventMeta` always wins, so a lazy load can never overwrite a newer status such as CANCELLED); otherwise one `HSET` with three field/value pairs and `return 1`. Because the script is atomic, no `setEventMeta` can slip in between the check and the write.",
        zh: "**项目脚本遵循的规则：**\n\n1. **原子、隔离，但不是事务。** 脚本作为一个整体执行，不会被其他命令插入。但**没有回滚**：出错前已执行的写入会保留。因此：*先全部校验，最后写入*——每个项目脚本都在第一次写入之前返回所有拒绝码。\n2. **KEYS 与 ARGV。** `KEYS[n]` 是 key 名，`ARGV[n]` 是普通值，都是从 1 开始索引的字符串。数字以字符串形式到达：用 `tonumber()` 转换，并把 `nil` 当作非法输入。\n3. **类型转换。** 不存在的 key（`GET`、`HMGET` 的字段）在 Lua 中是 **`false`**，不是 `nil`。整数回复变成 Lua 数字。脚本返回的 Lua 数字变成整数回复，`DefaultRedisScript<Long>` 把它映射为 `Long`。\n4. **`redis.call` 与 `redis.pcall`。** `redis.call` 抛出的错误会中止脚本并成为错误回复。`redis.pcall` 会捕获错误并返回一个可检查的错误 table。项目只用 `redis.call`，因为所有预期情况都提前检查并以返回码表达。\n5. **`redis.error_reply(msg)`。** 有意向客户端返回错误，而不在 Lua 中抛出。`admit-group-event.lua` 用它处理损坏的输入（“Seat counter is not a number”、“Admission time is not a number”）；Spring 把它表现为异常，绝不当作返回码。\n6. **保持脚本简短、确定。** 不对大数据做循环。时间来自 `ARGV`（应用时钟），而不是 Redis 的 `TIME`，这样 Redis 检查和 PostgreSQL 检查使用同一个时钟（`015-registration-reliability.md` §3 中记录的选择）。\n7. **通过 `DefaultRedisScript` 使用 EVALSHA。** `GroupEventSeatStore` 为每个脚本构建一次对象（`setLocation`、`setResultType(Long.class)`）。Spring 的 `DefaultScriptExecutor` 发送 `EVALSHA <sha1>`，如果 Redis 回复 `NOSCRIPT`（例如重启清空了脚本缓存），就回退为携带完整源码的 `EVAL`（已在 Spring Data Redis 4.1.1 的类中验证）。\n\n**逐行解读 `load-group-event-meta.lua`**（不存在才写）：`EXISTS KEYS[1]` → 若为 1，`return 0`（显式的 `setEventMeta` 永远优先，懒加载绝不会覆盖更新的状态，例如 CANCELLED）；否则一条 `HSET` 写入三对字段/值并 `return 1`。由于脚本是原子的，不会有 `setEventMeta` 插在检查与写入之间。",
      },
      solutionMermaid: `sequenceDiagram
  participant J as GroupEventSeatStore
  participant S as DefaultScriptExecutor
  participant R as Redis
  J->>S: execute(script, keys, args)
  S->>R: EVALSHA sha1 numkeys keys args
  alt script cached
    R-->>S: integer reply
  else NOSCRIPT
    R-->>S: NOSCRIPT error
    S->>R: EVAL full-source numkeys keys args
    R-->>S: integer reply
  end
  S-->>J: Long`,
      sourceRefs: [
        {
          ref: "core.seatstore-script",
          note: {
            en: "The script object: a classpath location and a `Long` result type. Built once (static final), so the SHA1 is computed once and reused for every `EVALSHA`.",
            zh: "脚本对象：classpath 位置和 `Long` 结果类型。只构建一次（static final），因此 SHA1 只计算一次，每次 `EVALSHA` 复用。",
          },
        },
        {
          ref: "m05.load-meta-lua",
          note: {
            en: "Six effective lines: a guard, one write, two return codes. `EXISTS` on the whole hash (not per field) means \"any explicit meta wins\".",
            zh: "实际只有六行：一个守卫、一次写入、两个返回码。对整个 hash（而不是单个字段）执行 `EXISTS`，意味着“任何显式写入的元数据都优先”。",
          },
          highlight: [7, 8, 10, 11],
          io: {
            input: { en: "KEYS[1] meta hash; ARGV status, opensAt, closesAt (epoch ms).", zh: "KEYS[1] 元数据 hash；ARGV 为 status、opensAt、closesAt（毫秒时间戳）。" },
            output: { en: "1 written, 0 already present.", zh: "1 已写入，0 已存在。" },
            sideEffects: { en: "At most one HSET.", zh: "最多一次 HSET。" },
          },
        },
        {
          ref: "m05.seatstore-load-meta",
          note: {
            en: "Java side: values derived from the PostgreSQL entity; `true` only when the script wrote.",
            zh: "Java 端：值来自 PostgreSQL 实体；只有脚本写入时才返回 `true`。",
          },
        },
        {
          ref: "core.admit-lua",
          note: {
            en: "Spot the rules in the admission script: `false` check on line 49; `tonumber` + `nil` checks on lines 23–25, 29–30, 53–54; `redis.error_reply` on lines 31 and 55; every `return` code before the first write on line 61.",
            zh: "在准入脚本中找出这些规则：第 49 行的 `false` 判断；第 23–25、29–30、53–54 行的 `tonumber` + `nil` 检查；第 31 和 55 行的 `redis.error_reply`；所有返回码都在第 61 行第一次写入之前。",
          },
          highlight: [23, 25, 31, 49, 53, 55, 61],
        },
      ],
      extraCode: [
        {
          lang: "lua",
          generic: true,
          caption: { en: "call vs pcall (generic illustration)", zh: "call 与 pcall（通用示例）" },
          code: `-- redis.call: a wrong-type error aborts the script; the client receives the error
redis.call('INCR', KEYS[1])          -- if KEYS[1] holds a hash -> WRONGTYPE, script stops here

-- redis.pcall: the error is returned as a table; the script decides what to do
local r = redis.pcall('INCR', KEYS[1])
if type(r) == 'table' and r.err then
  return redis.error_reply('counter corrupted: ' .. r.err)
end
return r`,
        },
      ],
      testWalkthroughIds: ["wt.m05.lazy-meta", "wt.m05.eligibility-boundary", "GroupEventSeatStoreTests#missingCounterIsNotReadyAndIsNotCreated", "GroupEventAdmissionEligibilityTests#unknownStatusFailsClosed"],
      tradeoffs: [
        {
          option: { en: "Validate-then-write scripts with redis.call (project)", zh: "先校验再写入的脚本 + redis.call（本项目）" },
          pros: { en: "Simple, every expected outcome is a code; partial writes impossible for expected cases.", zh: "简单，每个预期结果都是返回码；预期情况下不可能部分写入。" },
          cons: { en: "An unexpected error after the first write (e.g. out of memory) can still leave partial state.", zh: "第一次写入后的意外错误（例如内存不足）仍可能留下部分状态。" },
        },
        {
          option: { en: "MULTI/EXEC transaction", zh: "MULTI/EXEC 事务" },
          pros: { en: "No Lua to maintain.", zh: "无需维护 Lua。" },
          cons: { en: "Cannot branch on a read inside the transaction; also no rollback on runtime errors.", zh: "事务内无法根据读取结果分支；运行时错误同样不回滚。" },
        },
        {
          option: { en: "Redis Functions (FUNCTION LOAD, Redis 7)", zh: "Redis Functions（FUNCTION LOAD，Redis 7）" },
          pros: { en: "Named, persistent server-side code; no NOSCRIPT fallback needed.", zh: "具名、持久的服务端代码；不需要 NOSCRIPT 回退。" },
          cons: { en: "Deployment step to load libraries; not used by this project (hypothetical alternative).", zh: "需要加载库的部署步骤；本项目未使用（假设的替代方案）。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Redis restarted and lost its script cache", zh: "Redis 重启后丢失脚本缓存" }, whatHappens: { en: "The first EVALSHA gets NOSCRIPT.", zh: "第一条 EVALSHA 得到 NOSCRIPT。" }, recovery: { en: "Spring retries with EVAL automatically; the application sees nothing.", zh: "Spring 自动用 EVAL 重试；应用无感知。" } },
        { stage: { en: "Seat counter corrupted (non-numeric)", zh: "座位计数器损坏（非数字）" }, whatHappens: { en: "`redis.error_reply('Seat counter is not a number')` → an exception in Java; nothing written.", zh: "`redis.error_reply('Seat counter is not a number')` → Java 中抛异常；什么都不写。" }, recovery: { en: "The join fails loudly (not a business code); an operator must fix the key.", zh: "报名明确失败（不是业务码）；需运维人员修复该 key。" } },
        { stage: { en: "Unknown status string in meta", zh: "元数据中出现未知状态字符串" }, whatHappens: { en: "`status ~= 'OPEN'` → 6 CLOSED: fail closed.", zh: "`status ~= 'OPEN'` → 6 CLOSED：失败即关闭（fail closed）。" }, recovery: { en: "Tested by `GroupEventAdmissionEligibilityTests#unknownStatusFailsClosed`.", zh: "由 `GroupEventAdmissionEligibilityTests#unknownStatusFailsClosed` 测试。" } },
      ],
      recall: [
        { prompt: { en: "What does `redis.call('GET', 'missing-key')` return inside Lua?", zh: "在 Lua 中 `redis.call('GET', 'missing-key')` 返回什么？" }, answer: { en: "`false` (a nil bulk reply is converted to Lua false).", zh: "`false`（nil 批量回复被转换为 Lua 的 false）。" } },
        { prompt: { en: "redis.call vs redis.pcall?", zh: "redis.call 与 redis.pcall 的区别？" }, answer: { en: "call raises on error and aborts the script (error reply to the client); pcall returns the error as a table so the script can handle it. Neither undoes earlier writes.", zh: "call 出错时抛出并中止脚本（向客户端返回错误回复）；pcall 把错误作为 table 返回，脚本可以处理。两者都不会撤销之前的写入。" } },
        { prompt: { en: "What does Spring do when EVALSHA returns NOSCRIPT?", zh: "EVALSHA 返回 NOSCRIPT 时 Spring 怎么做？" }, answer: { en: "DefaultScriptExecutor retries with EVAL and the full script source.", zh: "DefaultScriptExecutor 用 EVAL 携带完整脚本源码重试。" } },
        { prompt: { en: "Why does the admission script take `now` as ARGV instead of calling TIME?", zh: "为什么准入脚本把 `now` 作为 ARGV 传入，而不是调用 TIME？" }, answer: { en: "So the Redis window check and the PostgreSQL window check (tryReserveSeat) use the same application clock, and boundaries are testable with a fixed instant.", zh: "这样 Redis 的窗口检查和 PostgreSQL 的窗口检查（tryReserveSeat）使用同一个应用时钟，边界也能用固定时刻测试。" } },
      ],
      quizIds: ["q.m05.script-false-nil", "q.m05.script-call-pcall", "q.m05.script-evalsha", "q.m05.script-error-reply", "q.m05.script-interview"],
      interviewIds: ["q.m05.script-interview"],
      spoken: {
        s30: "A Redis Lua script runs atomically — nothing interleaves — but it isn't a transaction: there's no rollback. So our scripts validate everything first and write last. Keys come in KEYS, values in ARGV, a missing key reads as false, and Spring sends EVALSHA and falls back to EVAL if the script isn't cached.",
        s60: "The rules I rely on: one, a script is isolated but has no rollback, so every project script returns all its rejection codes before its first write. Two, keys are passed in KEYS and values in ARGV as strings, so we tonumber everything and treat nil as bad input. Three, a missing key comes back as false, not nil — a classic bug. Four, redis.call aborts on error while pcall returns the error; we only use call because expected cases are codes, and we use redis.error_reply for corrupted data. Five, scripts block the server, so they're tiny. And Spring's DefaultRedisScript sends EVALSHA, falling back to EVAL on NOSCRIPT. The time comes from ARGV so Redis and Postgres use the same clock.",
        s120: "I'll go through the semantics and tie each to our code. Atomicity: Redis executes a script as one unit, so no other client sees intermediate state — that's what makes check-then-reserve safe. But it's not ACID: if a command fails after earlier writes, those writes stay. Our rule is validate first, write last; in the admission script every return code comes before DECR, SADD and XADD. Inputs: KEYS for key names, ARGV for values, all strings, so we tonumber the counter, the window and now, and return redis.error_reply when data is corrupted — that becomes an exception in Java, never a business code. Conversion gotcha: a missing key is false in Lua, so the script checks seats == false for NOT_READY. call versus pcall: call aborts the script with an error reply; pcall lets you inspect the error; we don't need pcall because nothing expected is an error. Performance: Redis is single-threaded for commands, so a script must be short — ours are a handful of O(1) commands. Determinism: we pass the application clock as ARGV instead of calling TIME, so the Redis window check matches the Postgres check. Finally delivery: DefaultRedisScript computes the SHA once; Spring sends EVALSHA and transparently retries with EVAL if Redis replies NOSCRIPT after a restart. The meta loader is a nice small example: EXISTS then HSET, atomic, so a lazy load can never overwrite an explicit CANCELLED.",
      },
      summary: {
        keyPoints: [
          { en: "Scripts are isolated, not rolled back: validate first, write last.", zh: "脚本隔离但不回滚：先校验，后写入。" },
          { en: "Missing key → false; convert numbers with tonumber and reject nil.", zh: "不存在的 key → false；用 tonumber 转换数字并拒绝 nil。" },
          { en: "redis.call aborts on error; pcall returns it; error_reply signals corruption deliberately.", zh: "redis.call 出错即中止；pcall 返回错误；error_reply 有意表示数据损坏。" },
          { en: "DefaultRedisScript: EVALSHA with automatic EVAL fallback on NOSCRIPT.", zh: "DefaultRedisScript：EVALSHA，遇 NOSCRIPT 自动回退 EVAL。" },
          { en: "Short, deterministic scripts; time passed in ARGV.", zh: "脚本简短、确定；时间通过 ARGV 传入。" },
        ],
        misconceptions: [
          { en: "\"A Lua error rolls back the script.\" — Earlier writes remain.", zh: "“Lua 出错会回滚脚本。”——之前的写入会保留。" },
          { en: "\"Missing values are nil in Lua scripts.\" — Redis nil becomes false.", zh: "“Lua 脚本中缺失的值是 nil。”——Redis 的 nil 会变成 false。" },
        ],
      },
      glossary: ["g.m05-evalsha", "g.lua-script", "g.atomicity"],
      playgrounds: ["b-redis-lua"],
    },

    // ------------------------------------------------------------------ m05-release-scripts
    {
      id: "m05-release-scripts",
      moduleId: "m05",
      order: 40,
      title: { en: "Release scripts: guarded release and atomic compensate-and-acknowledge", zh: "释放脚本：受保护的释放与原子的“补偿并确认”" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m05-lua-admission", "m05-lua-scripting-semantics"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Seats must come back to Redis in two situations: a confirmed participant **cancels**, or an admitted participant is **permanently rejected** at fulfillment (event cancelled, window closed, PostgreSQL full). Both paths can run twice — a retried HTTP call, a redelivered stream entry, two consumers, a crash and restart — and they can race each other. A seat must come back **exactly once**, never twice (that would oversell later) and never zero times (that would leak a seat forever). And a replay of an *old* entry must never release a *new* admission of the same person.",
        zh: "有两种情况需要把座位还给 Redis：已确认的参与者**取消**，或已准入的参与者在履约时被**永久拒绝**（活动取消、窗口关闭、PostgreSQL 已满）。两条路径都可能执行两次——重试的 HTTP 调用、重复投递的 Stream 消息、两个消费者、崩溃后重启——而且可能互相竞争。座位必须**恰好归还一次**：不能两次（之后会超卖），也不能零次（座位永久泄漏）。而且*旧*消息的重放绝不能释放同一个人的*新*准入。",
      },
      prerequisiteKnowledge: {
        en: "The admission script (m05-lua-admission), Lua semantics (no rollback, `false` for missing), and the idea of a consumer group acknowledging an entry with `XACK` (introduced properly in Module 06: an unacknowledged entry stays in the group's pending list; `XACK` removes it and returns how many entries it removed).",
        zh: "准入脚本（m05-lua-admission）、Lua 语义（无回滚、缺失为 `false`），以及消费者组用 `XACK` 确认消息的概念（模块 06 正式介绍：未确认的消息留在组的 pending 列表中；`XACK` 把它移除并返回移除的条数）。",
      },
      naive: {
        explanation: {
          en: "The naive release is a blind `INCR` of the counter, called from Java after deciding the user should get their seat back; the naive compensation does the release, then a separate `XACK`.",
          zh: "朴素的释放是在 Java 判断用户应归还座位后，对计数器盲目执行 `INCR`；朴素的补偿是先释放，再单独执行 `XACK`。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive release and compensation (NOT project code)", zh: "朴素的释放与补偿（非项目代码）" },
          code: `void release(UUID eventId, String subject) {
    redis.opsForValue().increment(seatKey(eventId));               // blind INCR
    redis.opsForSet().remove(admittedKey(eventId), subject);
}

void compensate(UUID eventId, String subject, String entryId) {
    release(eventId, subject);                                    // 1. give the seat back
    redis.opsForStream().acknowledge(STREAM, GROUP, entryId);     // 2. separate XACK
}`,
        },
      },
      failure: {
        explanation: {
          en: "**Double release:** the cancel path runs twice (or cancel races a failure compensation) → two INCRs for one seat → the counter exceeds what was taken and the event later oversells in Redis (PostgreSQL would still refuse, but people get 202 then FAILED). **Missing counter:** a blind INCR on a deleted key creates it with value 1 — a phantom seat. **Crash between release and XACK:** the entry stays pending, is redelivered, and is compensated again → double release. **Stale entry:** user A is rejected (entry E1 compensated), joins again (entry E2, admitted), then E1 is replayed: the naive code removes A from the set and INCRs again — A's *new* admission loses its seat while A still has a queued entry.",
          zh: "**重复释放**：取消路径执行两次（或取消与失败补偿竞争）→ 一个座位两次 INCR → 计数器超过实际占用，Redis 之后会超卖（PostgreSQL 仍会拒绝，但用户先拿到 202 再变成 FAILED）。**计数器缺失**：对已删除的 key 盲目 INCR 会创建一个值为 1 的 key——幽灵座位。**释放与 XACK 之间崩溃**：消息仍处于 pending，被重新投递并再次补偿 → 重复释放。**过期消息**：用户 A 被拒（消息 E1 已补偿），再次报名（消息 E2，已准入），之后 E1 被重放：朴素代码把 A 从集合中移除并再次 INCR——A 的*新*准入丢了座位，而 A 仍有一条排队中的消息。",
        },
        playgroundId: "b-redis-lua",
        mermaid: `sequenceDiagram
  participant C1 as Compensation (entry E1)
  participant R as Redis
  participant C2 as Redelivery of E1
  C1->>R: INCR seats (release)
  Note over C1: crash before XACK
  C2->>R: INCR seats again
  C2->>R: XACK E1
  Note over R: one seat returned twice`,
      },
      solution: {
        en: "**`release-group-event.lua` — guarded release (cancel of a CONFIRMED registration).** Line by line:\n1. `EXISTS KEYS[1]` (counter) == 0 → `return 2`: never create a counter.\n2. `removed = SREM KEYS[2] ARGV[1]` — try to remove the subject from the admitted set.\n3. `removed == 0` → `return 0`: the subject did not hold a seat (already released, or never admitted) — **no INCR**.\n4. `INCR KEYS[1]`, `return 1`.\n\nThe set membership is the **proof of a held seat**: SREM succeeds once, so INCR happens at most once per admission, however many times the release is called. Java (`release`) maps 1 → `true`, 0 → `false` (counted as a skipped compensation and logged), 2 → `IllegalStateException`.\n\n**`release-and-ack-group-event.lua` — compensate and acknowledge in one step (permanent failure path).** Line by line:\n1. `XACK KEYS[3] ARGV[2] ARGV[3]` == 0 → `return 0` (**ALREADY_ACKNOWLEDGED**). The XACK result is the **idempotency token**: only the first caller for a given stream entry removes it from the pending list and sees 1.\n2. `EXISTS KEYS[1]` == 0 → `return 3` (**COUNTER_MISSING**): acknowledged, nothing released, counter not created.\n3. `SREM` == 0 → `return 2` (**NOT_ADMITTED**): acknowledged; the seat was already returned (e.g. by a cancel).\n4. `INCR`, `return 1` (**RELEASED**).\n\nWhat this buys:\n- **No crash window** between compensation and acknowledgement — they are one atomic script.\n- **No double release** for a redelivered or concurrently processed entry — the second caller's XACK returns 0.\n- **A stale entry cannot release a later admission** of the same participant: entry E1 was already acknowledged, so its replay stops at step 1 even though the subject is back in the set because of E2.\n- **Cancel vs failure race:** whichever SREM runs first wins; the other sees 0 and returns 0 / NOT_ADMITTED.\n\nNote the subtle order difference: `release-group-event.lua` checks the counter first; `release-and-ack` acknowledges first, so even with a missing counter the entry is finished (and the subject deliberately stays in the admitted set, see `releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter`). Also note `XACK` returns 0 for an entry that was never delivered to the group; in the consumer, compensation only runs for entries it has read or claimed, so they are always pending.",
        zh: "**`release-group-event.lua`——受保护的释放（取消 CONFIRMED 报名）。** 逐行解读：\n1. `EXISTS KEYS[1]`（计数器）== 0 → `return 2`：绝不创建计数器。\n2. `removed = SREM KEYS[2] ARGV[1]`——尝试把 subject 从已准入集合中移除。\n3. `removed == 0` → `return 0`：该 subject 没占座（已释放过，或从未准入）——**不 INCR**。\n4. `INCR KEYS[1]`，`return 1`。\n\n集合成员资格就是**占座的证明**：SREM 只会成功一次，所以无论释放被调用多少次，每次准入最多 INCR 一次。Java（`release`）把 1 → `true`，0 → `false`（计为跳过的补偿并记录日志），2 → `IllegalStateException`。\n\n**`release-and-ack-group-event.lua`——一步完成补偿并确认（永久失败路径）。** 逐行解读：\n1. `XACK KEYS[3] ARGV[2] ARGV[3]` == 0 → `return 0`（**ALREADY_ACKNOWLEDGED**）。XACK 的结果就是**幂等令牌**：对同一条 Stream 消息，只有第一个调用者能把它从 pending 列表中移除并得到 1。\n2. `EXISTS KEYS[1]` == 0 → `return 3`（**COUNTER_MISSING**）：已确认，不释放，不创建计数器。\n3. `SREM` == 0 → `return 2`（**NOT_ADMITTED**）：已确认；座位早已归还（例如被取消路径归还）。\n4. `INCR`，`return 1`（**RELEASED**）。\n\n这带来了：\n- 补偿与确认之间**没有崩溃窗口**——它们是一个原子脚本。\n- 重复投递或被并发处理的消息**不会重复释放**——第二个调用者的 XACK 返回 0。\n- **过期消息无法释放同一参与者之后的准入**：E1 已被确认，即使因为 E2 该 subject 又回到了集合中，E1 的重放也会在第 1 步停止。\n- **取消与失败补偿竞争**：谁先执行 SREM 谁赢；另一个看到 0，返回 0 / NOT_ADMITTED。\n\n注意细微的顺序差异：`release-group-event.lua` 先检查计数器；`release-and-ack` 先确认，所以即使计数器缺失，消息也会被结束（且 subject 被刻意留在已准入集合中，见 `releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter`）。另外，对从未投递给该组的消息，`XACK` 返回 0；在消费者中，补偿只针对它读取或认领过的消息，所以这些消息总是处于 pending 状态。",
      },
      solutionMermaid: `flowchart TD
  subgraph release-group-event.lua
    A1{EXISTS seats?} -->|0| A2[return 2 counter missing]
    A1 -->|1| A3{SREM admitted subject}
    A3 -->|0| A4[return 0 not admitted - no INCR]
    A3 -->|1| A5[INCR seats, return 1]
  end
  subgraph release-and-ack-group-event.lua
    B1{XACK stream group entry} -->|0| B2[return 0 ALREADY_ACKNOWLEDGED]
    B1 -->|1| B3{EXISTS seats?}
    B3 -->|0| B4[return 3 COUNTER_MISSING]
    B3 -->|1| B5{SREM admitted subject}
    B5 -->|0| B6[return 2 NOT_ADMITTED]
    B5 -->|1| B7[INCR seats, return 1 RELEASED]
  end`,
      sourceRefs: [
        {
          ref: "m05.release-lua",
          note: {
            en: "Guard order: counter exists → SREM → INCR only if removed. The only write that can happen without a successful SREM is none.",
            zh: "守卫顺序：计数器存在 → SREM → 仅当移除成功才 INCR。没有成功 SREM 就不会有任何写入。",
          },
          highlight: [6, 7, 10, 11, 12, 15],
          io: {
            input: { en: "KEYS seats, admitted; ARGV subject.", zh: "KEYS 为 seats、admitted；ARGV 为 subject。" },
            output: { en: "1 released, 0 not admitted, 2 counter missing.", zh: "1 已释放，0 未准入，2 计数器缺失。" },
            sideEffects: { en: "On 1 only: SREM + INCR.", zh: "仅在 1 时：SREM + INCR。" },
            failure: { en: "Idempotent: a second call returns 0 and changes nothing.", zh: "幂等：第二次调用返回 0，不做任何修改。" },
          },
        },
        {
          ref: "m05.release-ack-lua",
          note: {
            en: "The header comment states the design: the XACK result is the idempotency token, and one script removes the crash window. Read the four return codes against `GroupEventSeatStore.Compensation`.",
            zh: "头部注释说明了设计：XACK 结果是幂等令牌，一个脚本消除崩溃窗口。对照 `GroupEventSeatStore.Compensation` 阅读四个返回码。",
          },
          highlight: [14, 15, 17, 18, 20, 21, 23],
          io: {
            input: { en: "KEYS seats, admitted, registration stream; ARGV subject, consumer group, stream entry id.", zh: "KEYS 为 seats、admitted、报名 Stream；ARGV 为 subject、消费者组、Stream 消息 id。" },
            output: { en: "0 ALREADY_ACKNOWLEDGED, 1 RELEASED, 2 NOT_ADMITTED, 3 COUNTER_MISSING.", zh: "0 ALREADY_ACKNOWLEDGED，1 RELEASED，2 NOT_ADMITTED，3 COUNTER_MISSING。" },
            sideEffects: { en: "XACK on 1, 2, 3; SREM + INCR only on 1.", zh: "1、2、3 时执行 XACK；仅 1 时 SREM + INCR。" },
            transaction: { en: "One atomic script; no PostgreSQL involved (the FAILED row is written before it, in `recordFailure`).", zh: "一个原子脚本；不涉及 PostgreSQL（FAILED 行在此之前由 `recordFailure` 写入）。" },
          },
        },
        {
          ref: "m05.seatstore-release",
          note: {
            en: "Unknown or missing results throw: the code never guesses.",
            zh: "未知或缺失的结果会抛异常：代码从不猜测。",
          },
        },
        {
          ref: "m05.seatstore-release-ack",
          note: {
            en: "Keys passed: seats, admitted and the stream (three KEYS); the group and entry id are ARGV.",
            zh: "传入的 key：seats、admitted 和 Stream（三个 KEYS）；组名和消息 id 是 ARGV。",
          },
        },
        {
          ref: "m05.seatstore-compensation",
          note: {
            en: "`applied()` is true only for RELEASED; the consumer tags its compensation metric `applied` or `skipped` from it.",
            zh: "只有 RELEASED 时 `applied()` 才为 true；消费者据此把补偿指标标记为 `applied` 或 `skipped`。",
          },
        },
        {
          ref: "m07.release-redis-seat",
          note: {
            en: "The cancel path's caller: runs after the PostgreSQL commit; `false` and exceptions are counted (`groupevent.redis.release.failed`) and logged with a subject fingerprint, never thrown back to the user.",
            zh: "取消路径的调用方：在 PostgreSQL 提交后运行；`false` 与异常都会被计数（`groupevent.redis.release.failed`）并以 subject 指纹记录日志，绝不抛回给用户。",
          },
        },
      ],
      testWalkthroughIds: ["wt.m05.release-twice", "wt.m05.compensate-twice", "wt.m05.stale-entry", "GroupEventSeatStoreTests#releaseWithMissingCounterDoesNotCreateOneOrRemoveUser", "GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce", "GroupEventRegistrationRecoveryTests#releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter"],
      tradeoffs: [
        {
          option: { en: "Membership-guarded release (SREM then INCR)", zh: "以成员资格保护的释放（先 SREM 再 INCR）" },
          pros: { en: "Idempotent by construction; cannot inflate the counter.", zh: "天然幂等；不会让计数器膨胀。" },
          cons: { en: "Relies on the admitted set being accurate; if the set were lost but the counter kept, releases would silently do nothing (seats leak instead of oversell — the safe direction).", zh: "依赖已准入集合准确；如果集合丢失而计数器还在，释放会悄悄什么都不做（座位泄漏而不是超卖——更安全的方向）。" },
        },
        {
          option: { en: "XACK as idempotency token inside the compensation script", zh: "在补偿脚本内把 XACK 作为幂等令牌" },
          pros: { en: "Per-entry exactly-once compensation without any extra bookkeeping key.", zh: "无需额外记账 key，即可按消息实现恰好一次的补偿。" },
          cons: { en: "Couples compensation to the stream; requires the entry to be pending in that group.", zh: "补偿与 Stream 耦合；要求消息在该组中处于 pending 状态。" },
        },
        {
          option: { en: "Separate release + XACK calls", zh: "分开调用释放与 XACK" },
          pros: { en: "Simpler code.", zh: "代码更简单。" },
          cons: { en: "Crash window → double release on redelivery; stale replay can steal a later admission's seat.", zh: "存在崩溃窗口 → 重新投递时重复释放；过期重放可能偷走之后准入的座位。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Consumer crashes after the FAILED row, before the compensation script", zh: "消费者在写完 FAILED 行后、执行补偿脚本前崩溃" }, whatHappens: { en: "The entry stays pending; the seat is still held in Redis.", zh: "消息仍处于 pending；座位在 Redis 中仍被占用。" }, recovery: { en: "Redelivery repeats `recordFailure` (idempotent: refreshes the FAILED row) and then compensates once.", zh: "重新投递时重复 `recordFailure`（幂等：刷新 FAILED 行），然后补偿一次。" } },
        { stage: { en: "Two consumers compensate the same entry", zh: "两个消费者补偿同一条消息" }, whatHappens: { en: "The first script XACKs (1) and releases; the second XACKs (0).", zh: "第一个脚本 XACK（1）并释放；第二个 XACK（0）。" }, recovery: { en: "ALREADY_ACKNOWLEDGED: nothing released twice.", zh: "ALREADY_ACKNOWLEDGED：不会重复释放。" } },
        { stage: { en: "Redis release fails after a committed cancel", zh: "已提交的取消之后 Redis 释放失败" }, whatHappens: { en: "PostgreSQL says CANCELLED; the subject stays in the admitted set; the counter is one short.", zh: "PostgreSQL 显示 CANCELLED；subject 仍在已准入集合中；计数器少一个。" }, recovery: { en: "A known residual leak (doc §7): metric `groupevent.redis.release.failed`; repair is the guarded release for that subject, run by an operator. No automatic reconciler exists.", zh: "已知的残留泄漏（文档 §7）：指标 `groupevent.redis.release.failed`；修复方式是由运维人员对该 subject 执行受保护的释放。没有自动对账程序。" } },
      ],
      recall: [
        { prompt: { en: "Why does the release script SREM before INCR?", zh: "为什么释放脚本先 SREM 再 INCR？" }, answer: { en: "Membership proves the subject holds a seat. SREM succeeds only once, so INCR happens at most once per admission; a repeated or racing release sees 0 and does nothing.", zh: "成员资格证明该 subject 占着座位。SREM 只会成功一次，所以每次准入最多 INCR 一次；重复或竞争的释放看到 0，什么都不做。" } },
        { prompt: { en: "What does return code 0 of release-and-ack-group-event.lua mean, and why is XACK first?", zh: "release-and-ack-group-event.lua 的返回码 0 是什么意思？为什么 XACK 放在最前？" }, answer: { en: "ALREADY_ACKNOWLEDGED: someone already finished this entry, so nothing is released. XACK first makes it the idempotency token: only the first caller for an entry gets 1 and may release.", zh: "ALREADY_ACKNOWLEDGED：有人已经完成了这条消息，所以不释放任何东西。XACK 放在最前使它成为幂等令牌：每条消息只有第一个调用者得到 1 并可以释放。" } },
        { prompt: { en: "How does the design prevent a stale entry from releasing a newer admission?", zh: "设计如何防止过期消息释放更新的准入？" }, answer: { en: "The stale entry was already acknowledged when it was first compensated, so its replay's XACK returns 0 and the script stops before SREM.", zh: "过期消息在第一次补偿时已被确认，所以它重放时 XACK 返回 0，脚本在 SREM 之前就停止了。" } },
      ],
      quizIds: ["q.m05.release-order", "q.m05.release-predict", "q.m05.release-ack-race", "q.m05.release-findbug", "q.m05.release-interview"],
      interviewIds: ["q.m05.release-interview"],
      spoken: {
        s30: "Releases are guarded: the script removes the user from the admitted set first and only increments the seat counter if the removal succeeded, so a repeated release does nothing. For permanent failures, one script acknowledges the stream entry first and only releases if that acknowledgement succeeded — the XACK result is our idempotency token.",
        s60: "We have two release scripts. The cancel path uses a guarded release: if the counter is missing, return two; SREM the subject; if that removed nothing, return zero without touching the counter; otherwise INCR. Set membership is the proof of a held seat, so it's idempotent. The failure path uses release-and-ack: XACK first — if it returns zero, someone already handled this entry, so we return ALREADY_ACKNOWLEDGED and release nothing. Then the same guarded release. Because acknowledgement and compensation are one atomic script, there's no crash window between them, a redelivered entry can't release twice, and a stale entry can't steal the seat of the same user's later admission.",
        s120: "The goal is exactly-once seat return with at-least-once execution. Two risks: double release and lost release. For cancel of a confirmed registration, release-group-event.lua checks the counter exists — we never create one — then SREMs the subject and INCRs only if SREM returned one. Twenty retries produce one INCR. For permanent fulfillment failures, release-and-ack-group-event.lua starts with XACK on the stream entry. XACK returns how many pending entries it removed, so only the first caller for that entry sees one; everyone else gets ALREADY_ACKNOWLEDGED and stops. Then: missing counter returns three — acknowledged but nothing created; SREM zero returns two — the seat was already returned, for example by a cancel; otherwise INCR and return one. Three properties follow. No crash window between compensating and acknowledging, because it's one script. No double release for redeliveries or two consumers. And the subtle one: if a user was rejected, joined again and got a new entry, replaying the old entry can't remove their new admission, because the old entry was already acknowledged. We have tests for each: releasing twice, compensating twice, the stale entry, and a cancel racing a failure compensation. The known residual is a Redis failure right after a committed cancel, which leaves one seat short until an operator runs the guarded release — there's no automatic reconciler.",
      },
      summary: {
        keyPoints: [
          { en: "Guarded release: EXISTS counter → SREM → INCR only if removed.", zh: "受保护的释放：EXISTS 计数器 → SREM → 仅当移除成功才 INCR。" },
          { en: "Compensation: XACK first as the idempotency token, then the guarded release, all in one script.", zh: "补偿：先 XACK 作为幂等令牌，再执行受保护的释放，全部在一个脚本中。" },
          { en: "Codes: release 1/0/2; release-and-ack 0 ALREADY_ACKNOWLEDGED, 1 RELEASED, 2 NOT_ADMITTED, 3 COUNTER_MISSING.", zh: "返回码：release 1/0/2；release-and-ack 0 ALREADY_ACKNOWLEDGED、1 RELEASED、2 NOT_ADMITTED、3 COUNTER_MISSING。" },
          { en: "Never create a counter; never INCR without proof of a held seat.", zh: "绝不创建计数器；没有占座证明绝不 INCR。" },
        ],
        misconceptions: [
          { en: "\"INCR is atomic, so release is safe.\" — Atomic is not idempotent.", zh: "“INCR 是原子的，所以释放安全。”——原子不等于幂等。" },
          { en: "\"XACK 0 means an error.\" — It means the entry was already acknowledged (or never pending): a normal, safe answer.", zh: "“XACK 返回 0 表示出错。”——它表示消息已被确认（或从未 pending）：正常且安全的答案。" },
        ],
      },
      glossary: ["g.m05-guarded-release", "g.idempotency"],
      playgrounds: ["b-redis-lua"],
      experiments: ["S06", "S08"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m05.missing-counter",
      testId: "GroupEventSeatStoreTests#missingCounterIsNotReadyAndIsNotCreated",
      kind: "integration",
      guarantee: { en: "With meta present but no counter, admission returns NOT_READY, creates no counter and admits nobody.", zh: "元数据存在但计数器缺失时，准入返回 NOT_READY，不创建计数器，也不准入任何人。" },
      withoutImplementation: { en: "A script that treated a missing counter as 0 would return FULL (wrong message); one that used a blind DECR would create the key at -1.", zh: "把缺失计数器当作 0 的脚本会返回 FULL（错误信息）；盲目 DECR 的脚本会把 key 创建为 -1。" },
      whyNecessary: { en: "After Redis data loss, the worst outcome is a fabricated counter. This test pins \"missing is not zero, and never invented\".", zh: "Redis 数据丢失后，最糟的结果是凭空捏造计数器。本测试钉住“缺失不是零，也绝不凭空创建”。" },
      realDeps: { en: "Real Redis (Testcontainers) and the real admission script.", zh: "真实 Redis（Testcontainers）与真实准入脚本。" },
      mockedDeps: { en: "None on this path.", zh: "此路径上无 Mock。" },
      dataSetup: { en: "A random event id with only the OPEN meta (`openMetaOnly`).", zh: "一个随机活动 id，只有 OPEN 元数据（`openMetaOnly`）。" },
      operation: { en: "`seatStore.admit(eventId, \"user-1\")`.", zh: "`seatStore.admit(eventId, \"user-1\")`。" },
      assertions: { en: "Result NOT_READY; `getRemainingSeats` is null; the admitted key does not exist.", zh: "结果为 NOT_READY；`getRemainingSeats` 为 null；已准入 key 不存在。" },
      whyAssertionsProve: { en: "`null` (not 0, not -1) proves the script never wrote the counter; a missing set key proves no SADD ran.", zh: "`null`（不是 0、不是 -1）证明脚本从未写计数器；集合 key 不存在证明没执行 SADD。" },
      wouldFailIf: { en: "The counter check moved after DECR, or `seats == false` were replaced by a nil check.", zh: "计数器检查被移到 DECR 之后，或 `seats == false` 被改为 nil 判断。" },
      doesNotProve: { en: "How the HTTP layer answers (see `GroupEventAmbiguousAdmissionTests#missingSeatCounterReportsNotExecuted`: 503 SEAT_COUNTER_NOT_READY, outcome NOT_EXECUTED).", zh: "HTTP 层如何回应（见 `GroupEventAmbiguousAdmissionTests#missingSeatCounterReportsNotExecuted`：503 SEAT_COUNTER_NOT_READY，outcome NOT_EXECUTED）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests#missingCounterIsNotReadyAndIsNotCreated",
      interviewAngle: { en: "\"What happens if Redis loses data?\" — Start here: the system refuses rather than invents.", zh: "“Redis 丢数据会怎样？”——从这里讲起：系统宁可拒绝也不捏造。" },
      steps: [
        { label: { en: "Arrange", zh: "准备" }, detail: { en: "Meta present, counter absent.", zh: "元数据存在，计数器不存在。" } },
        { label: { en: "Act", zh: "执行" }, detail: { en: "Script passes duplicate and meta checks, then `GET` returns false → return 3.", zh: "脚本通过重复与元数据检查，然后 `GET` 返回 false → return 3。" }, expectedState: { en: "no writes", zh: "无写入" } },
      ],
      productionRefs: ["core.admit-lua", "core.seatstore-admit"],
      prereqLessons: ["m05-key-design-roundtrips"],
    },
    {
      id: "wt.m05.lazy-meta",
      testId: "GroupEventAdmissionEligibilityTests#lazyLoadNeverOverwritesAnExistingMeta",
      kind: "integration",
      guarantee: { en: "The lazy meta loader never overwrites an existing meta, so an explicit CANCELLED survives and joins are refused.", zh: "懒加载器绝不覆盖已有元数据，因此显式写入的 CANCELLED 得以保留，报名被拒绝。" },
      withoutImplementation: { en: "An unconditional HSET from PostgreSQL could overwrite a newer CANCELLED with a stale OPEN read (a race between admin cancel and a lazy load), reopening admissions.", zh: "从 PostgreSQL 无条件 HSET 可能用过期的 OPEN 读取覆盖更新的 CANCELLED（管理员取消与懒加载竞争），重新打开准入。" },
      whyNecessary: { en: "It pins the write-if-absent contract of load-group-event-meta.lua.", zh: "它钉住了 load-group-event-meta.lua 的“不存在才写”契约。" },
      realDeps: { en: "Real Redis, real PostgreSQL, real services.", zh: "真实 Redis、真实 PostgreSQL、真实服务。" },
      mockedDeps: { en: "TrailCatalogClient, JwtDecoder.", zh: "TrailCatalogClient、JwtDecoder。" },
      dataSetup: { en: "An OPEN event in PostgreSQL; Redis meta explicitly set to CANCELLED.", zh: "PostgreSQL 中一个 OPEN 活动；Redis 元数据被显式设为 CANCELLED。" },
      operation: { en: "`loadEventMetaIfAbsent(event)`, then `join`.", zh: "`loadEventMetaIfAbsent(event)`，然后 `join`。" },
      assertions: { en: "Loader returns false; join is refused with CANCELLED.", zh: "加载器返回 false；报名以 CANCELLED 被拒绝。" },
      whyAssertionsProve: { en: "PostgreSQL says OPEN, yet the join is refused: the Redis meta was not replaced.", zh: "PostgreSQL 显示 OPEN，报名却被拒绝：Redis 元数据没有被替换。" },
      wouldFailIf: { en: "The `EXISTS` guard were removed from the script.", zh: "脚本中删除了 `EXISTS` 守卫。" },
      doesNotProve: { en: "That an explicit sync after a real cancel works (see `GroupEventAdminServiceTests#theMetaIsSynchronisedOnlyAfterTheCommit`).", zh: "真实取消后的显式同步是否有效（见 `GroupEventAdminServiceTests#theMetaIsSynchronisedOnlyAfterTheCommit`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAdmissionEligibilityTests#lazyLoadNeverOverwritesAnExistingMeta",
      interviewAngle: { en: "Shows reasoning about ordering between a lazy repair path and an authoritative update path.", zh: "展示对懒修复路径与权威更新路径之间顺序的推理。" },
      steps: [
        { label: { en: "Explicit meta", zh: "显式元数据" }, detail: { en: "Redis meta = CANCELLED.", zh: "Redis 元数据 = CANCELLED。" } },
        { label: { en: "Lazy load", zh: "懒加载" }, detail: { en: "EXISTS = 1 → return 0, no HSET.", zh: "EXISTS = 1 → return 0，不执行 HSET。" } },
        { label: { en: "Join", zh: "报名" }, detail: { en: "Admission returns 7 → 409 CANCELLED.", zh: "准入返回 7 → 409 CANCELLED。" } },
      ],
      productionRefs: ["m05.load-meta-lua", "m05.seatstore-load-meta"],
      prereqLessons: ["m05-lua-scripting-semantics"],
    },
    {
      id: "wt.m05.eligibility-boundary",
      testId: "GroupEventAdmissionEligibilityTests#closingInstantIsExclusiveAndChangesNothing",
      kind: "integration",
      guarantee: { en: "At exactly `closesAt` (and after), admission returns CLOSED and changes nothing — the same exclusive boundary as `tryReserveSeat`.", zh: "恰好在 `closesAt`（及之后），准入返回 CLOSED 且不做任何修改——与 `tryReserveSeat` 相同的不包含边界。" },
      withoutImplementation: { en: "With `now > closesAt` in Lua but `:now < registration_closes_at` in SQL, a join at the exact instant would be admitted by Redis and then rejected by PostgreSQL (FAILED + compensation) — inconsistent behaviour.", zh: "如果 Lua 用 `now > closesAt` 而 SQL 用 `:now < registration_closes_at`，恰好在那一刻的报名会被 Redis 准入然后被 PostgreSQL 拒绝（FAILED + 补偿）——行为不一致。" },
      whyNecessary: { en: "Boundary bugs are invisible with `Instant.now()`; injecting `now` makes the millisecond testable.", zh: "用 `Instant.now()` 看不到边界 bug；注入 `now` 让毫秒级边界可测。" },
      realDeps: { en: "Real Redis and the real script.", zh: "真实 Redis 与真实脚本。" },
      mockedDeps: { en: "None.", zh: "无。" },
      dataSetup: { en: "Fixed window OPENS 2030-01-01T10:00Z, CLOSES 12:00Z; 5 seats; OPEN meta.", zh: "固定窗口 OPENS 2030-01-01T10:00Z、CLOSES 12:00Z；5 个座位；OPEN 元数据。" },
      operation: { en: "`admit(eventId, user-a, CLOSES)` and `admit(eventId, user-b, CLOSES + 60 s)`.", zh: "`admit(eventId, user-a, CLOSES)` 与 `admit(eventId, user-b, CLOSES + 60 s)`。" },
      assertions: { en: "Both CLOSED; counter still 5, admitted set empty, no stream entry for the event.", zh: "两者都为 CLOSED；计数器仍为 5，已准入集合为空，该活动没有 Stream 消息。" },
      whyAssertionsProve: { en: "`assertNothingChanged` checks all three keys the script could write.", zh: "`assertNothingChanged` 检查了脚本可能写入的全部三个 key。" },
      wouldFailIf: { en: "`now >= closesAt` became `now > closesAt`, or a write moved before the window check.", zh: "`now >= closesAt` 变成 `now > closesAt`，或写入被移到窗口检查之前。" },
      doesNotProve: { en: "Clock skew between replicas (documented limitation: PostgreSQL decides at fulfillment).", zh: "副本之间的时钟偏差（已记录的局限：由 PostgreSQL 在履约时决定）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAdmissionEligibilityTests",
      interviewAngle: { en: "Mention that you made both stores use the same clock and the same inclusive/exclusive rule, and tested the exact instants.", zh: "提到你让两个存储使用同一时钟、同一包含/不包含规则，并测试了精确时刻。" },
      steps: [
        { label: { en: "At CLOSES", zh: "恰好 CLOSES" }, detail: { en: "`now >= closesAt` → 6.", zh: "`now >= closesAt` → 6。" } },
        { label: { en: "After CLOSES", zh: "CLOSES 之后" }, detail: { en: "Same branch.", zh: "同一分支。" }, expectedState: { en: "seats 5, set empty, stream unchanged", zh: "座位 5，集合为空，Stream 不变" } },
      ],
      productionRefs: ["core.admit-lua", "core.repo-try-reserve"],
      prereqLessons: ["m05-lua-scripting-semantics"],
    },
    {
      id: "wt.m05.release-twice",
      testId: "GroupEventSeatStoreTests#releasingTwiceRestoresOnlyOneSeat",
      kind: "integration",
      guarantee: { en: "Releasing the same admitted subject twice returns the seat once.", zh: "对同一已准入 subject 释放两次，只归还一次座位。" },
      withoutImplementation: { en: "A blind INCR would make the counter 11 of 10 after the second release.", zh: "盲目 INCR 会在第二次释放后让计数器变成 11（容量 10）。" },
      whyNecessary: { en: "Cancel retries and races are normal; the counter must stay honest.", zh: "取消重试与竞争很正常；计数器必须保持准确。" },
      realDeps: { en: "Real Redis, real admit and release scripts.", zh: "真实 Redis，真实准入与释放脚本。" },
      mockedDeps: { en: "None.", zh: "无。" },
      dataSetup: { en: "10 seats, OPEN meta; user-1 admitted (counter 9).", zh: "10 个座位，OPEN 元数据；user-1 已准入（计数器 9）。" },
      operation: { en: "`release(eventId, \"user-1\")` twice.", zh: "调用两次 `release(eventId, \"user-1\")`。" },
      assertions: { en: "First true, second false; counter 10; user-1 not a member.", zh: "第一次 true，第二次 false；计数器 10；user-1 不是成员。" },
      whyAssertionsProve: { en: "`false` on the second call shows SREM returned 0 and the script skipped INCR; the counter value confirms it.", zh: "第二次 `false` 说明 SREM 返回 0、脚本跳过了 INCR；计数器的值证实了这一点。" },
      wouldFailIf: { en: "INCR ran before or regardless of SREM.", zh: "INCR 在 SREM 之前执行，或不论 SREM 结果都执行。" },
      doesNotProve: { en: "The stream-entry idempotency of the failure path (see `wt.m05.compensate-twice`).", zh: "失败路径中按 Stream 消息的幂等性（见 `wt.m05.compensate-twice`）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventSeatStoreTests#releasingTwiceRestoresOnlyOneSeat",
      interviewAngle: { en: "\"Atomic is not idempotent\" — use this test to explain the difference.", zh: "“原子不等于幂等”——用这个测试解释两者的区别。" },
      steps: [
        { label: { en: "First release", zh: "第一次释放" }, detail: { en: "SREM 1 → INCR.", zh: "SREM 1 → INCR。" }, expectedState: { en: "counter 10, set {}", zh: "计数器 10，集合 {}" } },
        { label: { en: "Second release", zh: "第二次释放" }, detail: { en: "SREM 0 → return 0.", zh: "SREM 0 → return 0。" }, expectedState: { en: "counter 10", zh: "计数器 10" } },
      ],
      predict: { question: { en: "What does the second release return, and what is the counter?", zh: "第二次释放返回什么？计数器是多少？" }, answer: { en: "false, and 10 — not 11.", zh: "false，计数器 10——不是 11。" } },
      productionRefs: ["m05.release-lua", "m05.seatstore-release"],
      prereqLessons: ["m05-release-scripts"],
    },
    {
      id: "wt.m05.compensate-twice",
      testId: "GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce",
      kind: "integration",
      guarantee: { en: "Running the compensate-and-acknowledge script twice for one stream entry releases the seat once; the second call is ALREADY_ACKNOWLEDGED.", zh: "对同一条 Stream 消息执行两次“补偿并确认”脚本，只释放一次座位；第二次为 ALREADY_ACKNOWLEDGED。" },
      withoutImplementation: { en: "Without the XACK guard, a redelivered entry would run the release again; with separate release and XACK, a crash between them would cause the same.", zh: "没有 XACK 守卫时，重新投递的消息会再次释放；释放与 XACK 分开时，两者之间崩溃也会导致同样问题。" },
      whyNecessary: { en: "Redelivery is the normal recovery mechanism of the consumer; compensation must tolerate it.", zh: "重新投递是消费者的正常恢复机制；补偿必须能容忍它。" },
      realDeps: { en: "Real Redis with the real stream, group and scripts.", zh: "真实 Redis，真实 Stream、消费者组与脚本。" },
      mockedDeps: { en: "`RegistrationFulfillmentService` is a spy in this class but is not involved here.", zh: "该测试类中 `RegistrationFulfillmentService` 是 spy，但这里不涉及。" },
      dataSetup: { en: "One admission (counter capacity−1); the entry is delivered to a \"dead\" consumer so it is pending; its id is read with XRANGE.", zh: "一次准入（计数器为容量−1）；把消息投递给一个“死”消费者使其处于 pending；用 XRANGE 读取其 id。" },
      operation: { en: "`releaseAndAcknowledge(event, user-a, GROUP, entryId)` twice.", zh: "调用两次 `releaseAndAcknowledge(event, user-a, GROUP, entryId)`。" },
      assertions: { en: "RELEASED then ALREADY_ACKNOWLEDGED; counter = capacity; admitted set empty; 0 pending.", zh: "先 RELEASED 后 ALREADY_ACKNOWLEDGED；计数器 = 容量；已准入集合为空；pending 为 0。" },
      whyAssertionsProve: { en: "The counter returning to capacity (not capacity+1) and 0 pending prove one release and one acknowledgement.", zh: "计数器回到容量（而不是容量+1）且 pending 为 0，证明恰好一次释放、一次确认。" },
      wouldFailIf: { en: "XACK were moved after the release or removed.", zh: "XACK 被移到释放之后或被删除。" },
      doesNotProve: { en: "Behaviour across a real process crash (simulated by calling twice).", zh: "真实进程崩溃下的行为（这里用调用两次来模拟）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce",
      interviewAngle: { en: "Explain how you turned at-least-once processing into exactly-once compensation with a natural idempotency token.", zh: "解释你如何用天然的幂等令牌，把至少一次处理变成恰好一次补偿。" },
      steps: [
        { label: { en: "Pending entry", zh: "pending 消息" }, detail: { en: "Entry delivered, not acknowledged.", zh: "消息已投递、未确认。" } },
        { label: { en: "Compensate #1", zh: "补偿 #1" }, detail: { en: "XACK 1 → SREM 1 → INCR.", zh: "XACK 1 → SREM 1 → INCR。" }, expectedState: { en: "RELEASED", zh: "RELEASED" } },
        { label: { en: "Compensate #2", zh: "补偿 #2" }, detail: { en: "XACK 0 → stop.", zh: "XACK 0 → 停止。" }, expectedState: { en: "ALREADY_ACKNOWLEDGED", zh: "ALREADY_ACKNOWLEDGED" } },
      ],
      productionRefs: ["m05.release-ack-lua", "m05.seatstore-release-ack"],
      prereqLessons: ["m05-release-scripts"],
    },
    {
      id: "wt.m05.stale-entry",
      testId: "GroupEventRegistrationRecoveryTests#aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant",
      kind: "integration",
      guarantee: { en: "Replaying the compensation of an old entry never touches a newer admission of the same participant.", zh: "重放旧消息的补偿永远不会碰到同一参与者的新准入。" },
      withoutImplementation: { en: "A membership-only guard (SREM then INCR, no XACK token) would see the subject in the set again (because of the new admission), remove it and release its seat.", zh: "只用成员资格守卫（先 SREM 再 INCR，没有 XACK 令牌）会再次看到该 subject 在集合中（因为新准入），把它移除并释放座位。" },
      whyNecessary: { en: "Subjects are reused across attempts; entry ids are not. Idempotency must key on the entry.", zh: "subject 在多次尝试间被复用；消息 id 不会。幂等必须以消息为键。" },
      realDeps: { en: "Real Redis, scripts, stream and group.", zh: "真实 Redis、脚本、Stream 与消费者组。" },
      mockedDeps: { en: "None relevant.", zh: "无相关 Mock。" },
      dataSetup: { en: "user-a admitted (entry E1, pending), E1 compensated (RELEASED); user-a admitted again (entry E2).", zh: "user-a 已准入（消息 E1，pending），E1 已补偿（RELEASED）；user-a 再次准入（消息 E2）。" },
      operation: { en: "Replay `releaseAndAcknowledge` for E1.", zh: "对 E1 重放 `releaseAndAcknowledge`。" },
      assertions: { en: "ALREADY_ACKNOWLEDGED; counter capacity−1; user-a still admitted.", zh: "ALREADY_ACKNOWLEDGED；计数器为容量−1；user-a 仍被准入。" },
      whyAssertionsProve: { en: "The new admission's seat and membership are intact although the subject matched.", zh: "虽然 subject 匹配，新准入的座位和成员资格完好无损。" },
      wouldFailIf: { en: "The script checked membership before XACK.", zh: "脚本在 XACK 之前检查成员资格。" },
      doesNotProve: { en: "The analogous guarantee for the cancel path, which has no stream entry (it relies on PostgreSQL CONFIRMED + SREM).", zh: "取消路径的类似保证——它没有 Stream 消息（依靠 PostgreSQL CONFIRMED + SREM）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationRecoveryTests#aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant",
      interviewAngle: { en: "A strong L5 detail: choosing the right idempotency key (the work item, not the user).", zh: "很有分量的 L5 细节：选对幂等键（工作项，而不是用户）。" },
      steps: [
        { label: { en: "E1 compensated", zh: "E1 已补偿" }, detail: { en: "Counter back to capacity; E1 acknowledged.", zh: "计数器回到容量；E1 已确认。" } },
        { label: { en: "Re-join", zh: "再次报名" }, detail: { en: "E2 admitted; subject in set again.", zh: "E2 已准入；subject 再次在集合中。" } },
        { label: { en: "Replay E1", zh: "重放 E1" }, detail: { en: "XACK 0 → stop before SREM.", zh: "XACK 0 → 在 SREM 前停止。" }, expectedState: { en: "user-a still admitted, counter capacity−1", zh: "user-a 仍被准入，计数器为容量−1" } },
      ],
      productionRefs: ["m05.release-ack-lua"],
      prereqLessons: ["m05-release-scripts"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m05.types-match", category: "redis", difficulty: "foundation", format: "single", lessonId: "m05-redis-data-types",
      prompt: { en: "Which Redis type holds the set of participants currently admitted to an event?", zh: "哪种 Redis 类型保存当前被准入某活动的参与者集合？" },
      options: [
        { id: "a", text: { en: "A String with a JSON array", zh: "存 JSON 数组的 String" }, correct: false, why: { en: "Would require read-modify-write in Java.", zh: "需要在 Java 中读-改-写。" } },
        { id: "b", text: { en: "A Set: `groupevent:<id>:admitted`", zh: "Set：`groupevent:<id>:admitted`" }, correct: true, why: { en: "SISMEMBER/SADD/SREM give O(1) membership operations.", zh: "SISMEMBER/SADD/SREM 提供 O(1) 成员操作。" } },
        { id: "c", text: { en: "A Sorted Set by join time", zh: "按报名时间排序的 Sorted Set" }, correct: false, why: { en: "No Sorted Set is used on the registration path.", zh: "报名路径上没有使用 Sorted Set。" } },
        { id: "d", text: { en: "A List", zh: "List" }, correct: false, why: { en: "Lists have O(n) membership checks and allow duplicates.", zh: "List 的成员检查是 O(n)，且允许重复。" } },
      ],
      hints: [{ en: "You need fast \"is X in it?\" and no duplicates.", zh: "你需要快速的“X 在不在里面？”且无重复。" }],
      explanation: { en: "The Set is also the proof of a held seat used by the release scripts.", zh: "这个 Set 同时也是释放脚本使用的占座证明。" },
      refs: ["core.seatstore-keys"],
    },
    {
      id: "q.m05.no-ttl", category: "redis", difficulty: "intermediate", format: "single", lessonId: "m05-redis-data-types",
      prompt: { en: "A teammate proposes adding a 24-hour TTL to `groupevent:<id>:admitted` \"to save memory\". What is the main risk?", zh: "队友建议给 `groupevent:<id>:admitted` 加 24 小时 TTL “以节省内存”。主要风险是什么？" },
      options: [
        { id: "a", text: { en: "None; Redis would rebuild it", zh: "没有风险；Redis 会重建它" }, correct: false, why: { en: "Nothing rebuilds the set.", zh: "没有任何东西会重建这个集合。" } },
        { id: "b", text: { en: "When it expires, admitted users are forgotten: a retry is admitted again (double DECR) and releases find no member (seats leak)", zh: "过期后已准入用户被遗忘：重试会再次被准入（重复 DECR），释放找不到成员（座位泄漏）" }, correct: true, why: { en: "The set is state, not cache.", zh: "这个集合是状态，不是缓存。" } },
        { id: "c", text: { en: "Redis does not support TTL on sets", zh: "Redis 不支持给 Set 设置 TTL" }, correct: false, why: { en: "TTL applies to any key.", zh: "TTL 适用于任何 key。" } },
      ],
      hints: [{ en: "What does the DUPLICATE branch rely on?", zh: "DUPLICATE 分支依赖什么？" }],
      explanation: { en: "Registration keys intentionally have no expiry; durability comes from AOF. TTLs belong to the read cache.", zh: "报名 key 刻意不设过期时间；持久性来自 AOF。TTL 属于读缓存。" },
    },
    {
      id: "q.m05.single-thread", category: "redis", difficulty: "foundation", format: "truefalse", lessonId: "m05-redis-data-types",
      prompt: { en: "True or false: because Redis executes commands on one thread, two clients can never interleave their commands.", zh: "判断：因为 Redis 在一个线程上执行命令，两个客户端的命令永远不会交错。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Each command is atomic, but commands from different clients interleave between each other.", zh: "单条命令是原子的，但不同客户端的命令会彼此交错。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Only a script (or MULTI/EXEC) makes a group of commands run without interleaving.", zh: "只有脚本（或 MULTI/EXEC）能让一组命令不被交错地执行。" } },
      ],
      hints: [{ en: "Atomic command ≠ atomic sequence.", zh: "原子命令 ≠ 原子序列。" }],
      explanation: { en: "This is the key insight behind the admission script.", zh: "这是准入脚本背后的关键洞察。" },
    },
    {
      id: "q.m05.keys-cluster", category: "redis", difficulty: "l5", format: "single", lessonId: "m05-key-design-roundtrips",
      prompt: { en: "The team wants to move to Redis Cluster. What happens to `admit-group-event.lua` as written?", zh: "团队想迁移到 Redis Cluster。按现在的写法，`admit-group-event.lua` 会怎样？" },
      options: [
        { id: "a", text: { en: "Works unchanged because all keys are passed in KEYS[]", zh: "无需修改即可工作，因为所有 key 都通过 KEYS[] 传入" }, correct: false, why: { en: "KEYS[] is necessary, not sufficient.", zh: "KEYS[] 是必要的，但不充分。" } },
        { id: "b", text: { en: "Fails with CROSSSLOT: per-event keys have no hash tag and the global stream key lives in another slot", zh: "以 CROSSSLOT 失败：按活动的 key 没有 hash tag，全局 Stream key 在另一个槽位" }, correct: true, why: { en: "A script must touch keys in one slot; docs require single-shard Redis.", zh: "脚本只能访问同一槽位的 key；文档要求单分片 Redis。" } },
        { id: "c", text: { en: "Works but slower", zh: "可以工作，只是更慢" }, correct: false, why: { en: "Cluster refuses multi-slot scripts.", zh: "集群会拒绝跨槽位的脚本。" } },
      ],
      hints: [{ en: "Look at `eventKey` and STREAM_KEY.", zh: "看 `eventKey` 和 STREAM_KEY。" }],
      explanation: { en: "Documented as limitation (f) in 015-registration-reliability.md and in docs/deployment.md §5. A Cluster design would need e.g. `groupevent:{<id>}:...` keys and a stream per hash tag.", zh: "在 015-registration-reliability.md 中作为局限 (f) 记录，也写在 docs/deployment.md §5。集群设计需要例如 `groupevent:{<id>}:...` 形式的 key，以及按 hash tag 划分的 Stream。" },
      refs: ["m05.seatstore-keyfns", "core.seatstore-admit"],
    },
    {
      id: "q.m05.roundtrips-predict", category: "redis", difficulty: "intermediate", format: "predict", lessonId: "m05-key-design-roundtrips",
      prompt: { en: "How many network round trips to Redis does a successful first-time join (`EventRegistrationService#join`, meta present) make?", zh: "一次成功的首次报名（`EventRegistrationService#join`，元数据存在）向 Redis 发起几次网络往返？" },
      options: [
        { id: "a", text: { en: "1 (one EVALSHA)", zh: "1 次（一条 EVALSHA）" }, correct: true, why: { en: "ADMITTED returns queued() without further Redis calls.", zh: "ADMITTED 直接返回 queued()，不再调用 Redis。" } },
        { id: "b", text: { en: "5 (GET, SISMEMBER, DECR, SADD, XADD)", zh: "5 次（GET、SISMEMBER、DECR、SADD、XADD）" }, correct: false, why: { en: "Those run inside the script.", zh: "这些都在脚本内执行。" } },
        { id: "c", text: { en: "2 (EVALSHA, then SISMEMBER to verify)", zh: "2 次（EVALSHA，再用 SISMEMBER 验证）" }, correct: false, why: { en: "No verification call on ADMITTED.", zh: "ADMITTED 时没有验证调用。" } },
      ],
      hints: [{ en: "Read the ADMITTED branch of join.", zh: "看 join 的 ADMITTED 分支。" }],
      explanation: { en: "With META_MISSING the service adds a PostgreSQL read, one `load-group-event-meta.lua` call and a second admit — three Redis calls in that rare path. (A first call after a Redis restart may also cost an extra EVAL after NOSCRIPT.)", zh: "遇到 META_MISSING 时，服务会增加一次 PostgreSQL 读取、一次 `load-group-event-meta.lua` 调用和第二次准入——这条少见路径共三次 Redis 调用。（Redis 重启后的首次调用也可能因 NOSCRIPT 多一次 EVAL。）" },
      refs: ["m07.join", "core.reg-admit"],
    },
    {
      id: "q.m05.missing-counter-response", category: "redis", difficulty: "intermediate", format: "single", lessonId: "m05-key-design-roundtrips",
      prompt: { en: "An event exists in PostgreSQL, its Redis meta exists, but its counter is missing. What does POST join return?", zh: "活动在 PostgreSQL 中存在，Redis 元数据存在，但计数器缺失。POST join 返回什么？" },
      options: [
        { id: "a", text: { en: "409 FULL", zh: "409 FULL" }, correct: false, why: { en: "Missing is not zero.", zh: "缺失不等于零。" } },
        { id: "b", text: { en: "503 SEAT_COUNTER_NOT_READY with outcome NOT_EXECUTED and Retry-After: 2", zh: "503 SEAT_COUNTER_NOT_READY，outcome 为 NOT_EXECUTED，Retry-After: 2" }, correct: true, why: { en: "NOT_READY + event exists → SeatCounterNotReadyException.", zh: "NOT_READY + 活动存在 → SeatCounterNotReadyException。" } },
        { id: "c", text: { en: "202 QUEUED after the service recreates the counter", zh: "服务重建计数器后返回 202 QUEUED" }, correct: false, why: { en: "Counters are never rebuilt automatically.", zh: "计数器从不自动重建。" } },
        { id: "d", text: { en: "404 EVENT_NOT_FOUND", zh: "404 EVENT_NOT_FOUND" }, correct: false, why: { en: "Only when the event is also missing in PostgreSQL.", zh: "只有活动在 PostgreSQL 中也不存在时才是。" } },
      ],
      hints: [{ en: "join's NOT_READY branch checks existsById.", zh: "join 的 NOT_READY 分支会检查 existsById。" }],
      explanation: { en: "NOT_EXECUTED is honest: the script refused before any write, so the client may simply retry later.", zh: "NOT_EXECUTED 是诚实的：脚本在任何写入之前就拒绝了，客户端可以稍后直接重试。" },
      refs: ["m07.join", "m07.seat-not-ready-ex", "m07.handler-503"],
      testIds: ["GroupEventAmbiguousAdmissionTests#missingSeatCounterReportsNotExecuted"],
    },
    {
      id: "q.m05.keys-interview", category: "redis", difficulty: "l4", format: "open", lessonId: "m05-key-design-roundtrips",
      prompt: { en: "Interview: \"Walk me through your Redis key design for registration. What would you change for Redis Cluster?\"", zh: "面试：“讲讲你们报名的 Redis key 设计。如果要上 Redis Cluster，你会改什么？”" },
      hints: [{ en: "Layout, round trips, limits, then the cluster redesign.", zh: "布局、往返、局限，然后是集群重设计。" }],
      explanation: { en: "A strong answer is concrete about names and types and honest about the cluster limitation.", zh: "好的回答对名称和类型要具体，并诚实说明集群局限。" },
      rubric: [
        { en: "Names the keys and types: seats String, admitted Set, meta Hash, shared registration stream, DLQ stream", zh: "说出 key 与类型：seats String、admitted Set、meta Hash、共享报名 Stream、DLQ Stream" },
        { en: "One EVALSHA per decision, keys via KEYS[]", zh: "每个决策一条 EVALSHA，key 通过 KEYS[] 传入" },
        { en: "No TTL on state keys; AOF persistence", zh: "状态 key 无 TTL；AOF 持久化" },
        { en: "Cluster: no hash tag + global stream → CROSSSLOT; docs require single shard", zh: "集群：没有 hash tag + 全局 Stream → CROSSSLOT；文档要求单分片" },
        { en: "Redesign: hash-tag per event `{<id>}` and a stream per tag/shard with a consumer per stream (hypothetical)", zh: "重设计：每个活动用 hash tag `{<id>}`，按 tag/分片划分 Stream，每个 Stream 一个消费者（假设方案）" },
      ],
      commonMistakes: [
        { en: "Claiming the current design already works on Cluster", zh: "声称当前设计已经能在集群上运行" },
        { en: "Forgetting the global stream key in the slot analysis", zh: "在槽位分析中漏掉全局 Stream key" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Per event we keep three keys: groupevent:id:seats is a String counter, :admitted is a Set of subjects, :meta is a Hash with status and the registration window. Admitted users go onto one shared stream, groupevent:registrations, with a dead-letter stream next to it. Admission is one EVALSHA with all four keys passed in KEYS, so it's a single atomic round trip. State keys have no TTL and Redis runs with append-only persistence. For Cluster, the current script won't work — the keys have no hash tag and the stream is global, so they'd be in different slots and Redis would reject it with CROSSSLOT; our deployment doc requires a single shard. To shard, I'd hash-tag the per-event keys and give each shard its own stream and consumer.\"\n\n**中文要点：** 三个按活动 key + 共享 Stream；一次 EVALSHA；无 TTL、AOF；集群不兼容及重设计思路。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 每个活动三个 key：seats 是 String 计数器，admitted 是 subject 的 Set，meta 是存状态与报名窗口的 Hash。被准入用户进入共享 Stream groupevent:registrations，旁边还有死信 Stream。准入是一条 EVALSHA，四个 key 全部通过 KEYS 传入，所以是一次原子往返。状态 key 无 TTL，Redis 开启 AOF。至于集群：当前脚本不行——key 没有 hash tag、Stream 是全局的，它们会落在不同槽位，Redis 会以 CROSSSLOT 拒绝；部署文档要求单分片。要分片的话，我会给按活动 key 加 hash tag，并让每个分片有自己的 Stream 和消费者。",
      },
      followUps: [
        { en: "How would consumer groups work with one stream per shard?", zh: "每个分片一个 Stream 时，消费者组怎么工作？" },
        { en: "What is lost if Redis restarts without AOF?", zh: "如果 Redis 在没有 AOF 的情况下重启，会丢失什么？" },
      ],
      refs: ["m05.seatstore-keyfns", "core.seatstore-keys"],
    },
    {
      id: "q.m05.script-false-nil", category: "redis", difficulty: "intermediate", format: "predict", lessonId: "m05-lua-scripting-semantics",
      prompt: { en: "The counter key does not exist. What does this snippet return?", zh: "计数器 key 不存在。这段代码返回什么？" },
      code: { lang: "lua", generic: true, code: "local seats = redis.call('GET', KEYS[1])\nif seats == nil then\n  return 3\nend\nif tonumber(seats) == nil then\n  return redis.error_reply('not a number')\nend\nreturn 0", caption: { en: "A variant of the admission check (not project code)", zh: "准入检查的一个变体（非项目代码）" } },
      options: [
        { id: "a", text: { en: "3", zh: "3" }, correct: false, why: { en: "`seats` is false, not nil, so the first branch is skipped.", zh: "`seats` 是 false 而不是 nil，第一个分支被跳过。" } },
        { id: "b", text: { en: "An error reply \"not a number\"", zh: "错误回复 “not a number”" }, correct: true, why: { en: "`tonumber(false)` is nil.", zh: "`tonumber(false)` 为 nil。" } },
        { id: "c", text: { en: "0", zh: "0" }, correct: false, why: { en: "The second check catches it first.", zh: "第二个检查先捕获了它。" } },
      ],
      hints: [{ en: "Redis nil bulk reply → Lua ?", zh: "Redis 的 nil 批量回复 → Lua 中是？" }],
      explanation: { en: "That is why the project script checks `seats == false` for NOT_READY.", zh: "这就是项目脚本用 `seats == false` 判断 NOT_READY 的原因。" },
      refs: ["core.admit-lua"],
    },
    {
      id: "q.m05.script-call-pcall", category: "redis", difficulty: "intermediate", format: "single", lessonId: "m05-lua-scripting-semantics",
      prompt: { en: "Inside a script, `redis.call('INCR', KEYS[1])` hits a WRONGTYPE error after an earlier `SADD` succeeded. What is the final state?", zh: "脚本内，在之前的 `SADD` 成功之后，`redis.call('INCR', KEYS[1])` 遇到 WRONGTYPE 错误。最终状态是什么？" },
      options: [
        { id: "a", text: { en: "Both undone; the client gets an error", zh: "两者都被撤销；客户端收到错误" }, correct: false, why: { en: "No rollback in Redis scripts.", zh: "Redis 脚本没有回滚。" } },
        { id: "b", text: { en: "The SADD stays applied; the script aborts and the client receives an error reply", zh: "SADD 保持生效；脚本中止，客户端收到错误回复" }, correct: true, why: { en: "redis.call raises; earlier writes remain.", zh: "redis.call 抛出错误；之前的写入保留。" } },
        { id: "c", text: { en: "The script continues with the next command", zh: "脚本继续执行下一条命令" }, correct: false, why: { en: "That would be redis.pcall (if the script handled the returned error).", zh: "那是 redis.pcall 的行为（且脚本需处理返回的错误）。" } },
      ],
      hints: [{ en: "Isolation ≠ rollback.", zh: "隔离 ≠ 回滚。" }],
      explanation: { en: "Hence validate first, write last.", zh: "所以要先校验、后写入。" },
    },
    {
      id: "q.m05.script-evalsha", category: "redis", difficulty: "intermediate", format: "single", lessonId: "m05-lua-scripting-semantics",
      prompt: { en: "Redis restarts and its script cache is empty. The next `redis.execute(ADMIT_SCRIPT, ...)` call:", zh: "Redis 重启后脚本缓存为空。下一次 `redis.execute(ADMIT_SCRIPT, ...)` 调用会：" },
      options: [
        { id: "a", text: { en: "Fails with NOSCRIPT and the join returns 503", zh: "以 NOSCRIPT 失败，报名返回 503" }, correct: false, why: { en: "Spring handles NOSCRIPT.", zh: "Spring 会处理 NOSCRIPT。" } },
        { id: "b", text: { en: "Gets NOSCRIPT for EVALSHA, then Spring re-sends the script with EVAL transparently", zh: "EVALSHA 得到 NOSCRIPT，然后 Spring 透明地用 EVAL 重新发送脚本" }, correct: true, why: { en: "DefaultScriptExecutor's fallback.", zh: "DefaultScriptExecutor 的回退机制。" } },
        { id: "c", text: { en: "Requires the application to call SCRIPT LOAD at startup", zh: "需要应用在启动时调用 SCRIPT LOAD" }, correct: false, why: { en: "The project does not, and does not need to.", zh: "项目没有这样做，也不需要。" } },
      ],
      hints: [{ en: "DefaultRedisScript + DefaultScriptExecutor.", zh: "DefaultRedisScript + DefaultScriptExecutor。" }],
      explanation: { en: "The extra EVAL costs one more round trip only on the first call after the cache was lost.", zh: "额外的 EVAL 只在缓存丢失后的第一次调用多花一次往返。" },
      refs: ["core.seatstore-script"],
    },
    {
      id: "q.m05.script-error-reply", category: "redis", difficulty: "l4", format: "truefalse", lessonId: "m05-lua-scripting-semantics",
      prompt: { en: "True or false: when `admit-group-event.lua` finds a non-numeric seat counter, it returns code 3 (NOT_READY) so the join answers 503 SEAT_COUNTER_NOT_READY.", zh: "判断：当 `admit-group-event.lua` 发现座位计数器不是数字时，它返回 3（NOT_READY），因此报名返回 503 SEAT_COUNTER_NOT_READY。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "It returns `redis.error_reply('Seat counter is not a number')`.", zh: "它返回 `redis.error_reply('Seat counter is not a number')`。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Corruption is an error reply → an exception in Java, not a business code. Code 3 is only for a missing counter.", zh: "数据损坏是错误回复 → Java 中的异常，而不是业务码。返回码 3 只表示计数器缺失。" } },
      ],
      hints: [{ en: "Read lines 53–56 of the script.", zh: "看脚本第 53–56 行。" }],
      explanation: { en: "Separating 'missing' (expected after data loss) from 'corrupt' (a bug) keeps signals honest. The corrupt case is not one of the exceptions EventRegistrationService maps to 503 (it catches connection failures and timeouts), so the reliability doc notes it surfaces as a plain error.", zh: "把“缺失”（数据丢失后可预期）与“损坏”（bug）分开，能保持信号诚实。损坏情况不属于 EventRegistrationService 映射为 503 的异常（它只捕获连接失败和超时），因此可靠性文档指出它会以普通错误出现。" },
      refs: ["core.admit-lua", "core.reg-admit"],
    },
    {
      id: "q.m05.script-interview", category: "redis", difficulty: "l4", format: "open", lessonId: "m05-lua-scripting-semantics",
      prompt: { en: "Interview: \"Is a Redis Lua script a transaction? What guarantees does it give you?\"", zh: "面试：“Redis Lua 脚本是事务吗？它能给你什么保证？”" },
      hints: [{ en: "Isolation yes, rollback no — and what you do about it.", zh: "隔离有，回滚无——以及你如何应对。" }],
      explanation: { en: "A strong answer separates isolation from atomic rollback and shows the coding discipline that follows.", zh: "好的回答会把隔离与原子回滚分开，并展示由此而来的编码纪律。" },
      rubric: [
        { en: "Script runs as one unit: no interleaving (isolation)", zh: "脚本作为整体运行：不被交错（隔离）" },
        { en: "No rollback: earlier writes stay on error", zh: "没有回滚：出错时之前的写入保留" },
        { en: "Discipline: validate first, write last; codes for expected outcomes; error_reply for corruption", zh: "纪律：先校验后写入；预期结果用返回码；数据损坏用 error_reply" },
        { en: "Practical details: KEYS/ARGV, false for missing, EVALSHA + EVAL fallback, short scripts block the server", zh: "实践细节：KEYS/ARGV、缺失为 false、EVALSHA + EVAL 回退、脚本要短因为会阻塞服务器" },
      ],
      commonMistakes: [
        { en: "Calling it ACID", zh: "称它为 ACID" },
        { en: "Thinking a long script runs concurrently with other commands", zh: "以为长脚本会与其他命令并发执行" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"It's atomic in the isolation sense — Redis runs the whole script before serving anyone else, so no one sees intermediate state. But it's not a transaction with rollback: if a command fails halfway, earlier writes stay. So we write scripts that do every check first and every write last, return integer codes for expected outcomes, and use redis.error_reply only for corrupted data. Other details: keys go in KEYS, values in ARGV as strings, a missing key comes back as false, scripts must be short because they block the server, and Spring sends EVALSHA with an automatic EVAL fallback.\"\n\n**中文要点：** 隔离有、回滚无；先校验后写；返回码与 error_reply；KEYS/ARGV、false、短脚本、EVALSHA。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 它在隔离意义上是原子的——Redis 执行完整个脚本才服务其他客户端，没人能看到中间状态。但它不是带回滚的事务：中途某条命令失败，之前的写入会保留。所以我们的脚本先做所有检查、最后才写，预期结果返回整数码，只在数据损坏时用 redis.error_reply。其他细节：key 放 KEYS、值放 ARGV 且都是字符串，缺失的 key 是 false，脚本要短因为会阻塞服务器，Spring 发送 EVALSHA 并自动回退 EVAL。",
      },
      followUps: [
        { en: "How is this different from MULTI/EXEC?", zh: "这与 MULTI/EXEC 有什么不同？" },
        { en: "What could still leave partial state in your scripts?", zh: "什么情况下你的脚本仍可能留下部分状态？" },
      ],
      refs: ["core.admit-lua", "core.seatstore-script"],
    },
    {
      id: "q.m05.release-order", category: "redis", difficulty: "intermediate", format: "order", lessonId: "m05-release-scripts",
      prompt: { en: "Order the steps of `release-and-ack-group-event.lua`.", zh: "排列 `release-and-ack-group-event.lua` 的步骤。" },
      orderItems: [
        { en: "XACK the stream entry; 0 → return 0 ALREADY_ACKNOWLEDGED", zh: "XACK Stream 消息；0 → return 0 ALREADY_ACKNOWLEDGED" },
        { en: "EXISTS seat counter; 0 → return 3 COUNTER_MISSING", zh: "EXISTS 座位计数器；0 → return 3 COUNTER_MISSING" },
        { en: "SREM subject from the admitted set; 0 → return 2 NOT_ADMITTED", zh: "从已准入集合 SREM subject；0 → return 2 NOT_ADMITTED" },
        { en: "INCR seat counter; return 1 RELEASED", zh: "INCR 座位计数器；return 1 RELEASED" },
      ],
      hints: [{ en: "The idempotency token comes first.", zh: "幂等令牌在最前。" }],
      explanation: { en: "XACK first makes compensation exactly-once per entry; the guarded release follows.", zh: "先 XACK 让补偿对每条消息恰好一次；随后是受保护的释放。" },
      refs: ["m05.release-ack-lua"],
    },
    {
      id: "q.m05.release-predict", category: "redis", difficulty: "foundation", format: "predict", lessonId: "m05-release-scripts",
      prompt: { en: "`release-group-event.lua` is called for a subject who is NOT in the admitted set; the counter is 7. What is returned and what is the counter afterwards?", zh: "对一个不在已准入集合中的 subject 调用 `release-group-event.lua`；计数器为 7。返回什么？之后计数器是多少？" },
      options: [
        { id: "a", text: { en: "1, counter 8", zh: "1，计数器 8" }, correct: false, why: { en: "INCR only after a successful SREM.", zh: "只有 SREM 成功后才 INCR。" } },
        { id: "b", text: { en: "0, counter 7", zh: "0，计数器 7" }, correct: true, why: { en: "SREM returns 0 → return 0.", zh: "SREM 返回 0 → return 0。" } },
        { id: "c", text: { en: "2, counter 7", zh: "2，计数器 7" }, correct: false, why: { en: "2 means the counter is missing.", zh: "2 表示计数器缺失。" } },
      ],
      hints: [{ en: "Membership is the proof of a held seat.", zh: "成员资格是占座的证明。" }],
      explanation: { en: "Java maps 0 to `false`; the cancel path counts it as a skipped compensation and logs it.", zh: "Java 把 0 映射为 `false`；取消路径把它计为跳过的补偿并记录日志。" },
      refs: ["m05.release-lua", "m07.release-redis-seat"],
      testIds: ["GroupEventSeatStoreTests#releasingUserNotInSetDoesNotChangeCounter"],
    },
    {
      id: "q.m05.release-ack-race", category: "redis", difficulty: "l4", format: "race", lessonId: "m05-release-scripts",
      prompt: { en: "An admitted user's entry E is pending. At the same moment, the cancel path calls `release` for that user and the failure path calls `releaseAndAcknowledge` for E. Which outcome is guaranteed?", zh: "某已准入用户的消息 E 处于 pending。同一时刻，取消路径对该用户调用 `release`，失败路径对 E 调用 `releaseAndAcknowledge`。哪个结果是有保证的？" },
      options: [
        { id: "a", text: { en: "Two INCRs: both paths return the seat", zh: "两次 INCR：两条路径都归还座位" }, correct: false, why: { en: "Both scripts guard with SREM.", zh: "两个脚本都用 SREM 守卫。" } },
        { id: "b", text: { en: "Exactly one INCR; E is acknowledged either way (RELEASED or NOT_ADMITTED)", zh: "恰好一次 INCR；E 无论如何都会被确认（RELEASED 或 NOT_ADMITTED）" }, correct: true, why: { en: "Scripts run one at a time; whichever SREM runs second sees 0.", zh: "脚本逐个执行；后执行 SREM 的那个看到 0。" } },
        { id: "c", text: { en: "Zero INCRs: they cancel each other out", zh: "零次 INCR：两者互相抵消" }, correct: false, why: { en: "The first SREM succeeds and increments.", zh: "第一个 SREM 成功并自增。" } },
      ],
      hints: [{ en: "Redis serialises the two scripts.", zh: "Redis 会串行执行这两个脚本。" }],
      explanation: { en: "Proven by `GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce`.", zh: "由 `GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce` 证明。" },
      refs: ["m05.release-lua", "m05.release-ack-lua"],
      testIds: ["GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce"],
    },
    {
      id: "q.m05.release-findbug", category: "redis", difficulty: "intermediate", format: "findbug", lessonId: "m05-release-scripts",
      prompt: { en: "What is wrong with this release script?", zh: "这个释放脚本有什么问题？" },
      code: { lang: "lua", generic: true, code: "redis.call('INCR', KEYS[1])\nif redis.call('SREM', KEYS[2], ARGV[1]) == 0 then\n  return 0\nend\nreturn 1", caption: { en: "Not project code", zh: "非项目代码" } },
      options: [
        { id: "a", text: { en: "INCR runs before the membership check, so repeated calls inflate the counter (and create it if missing)", zh: "INCR 在成员检查之前执行，重复调用会让计数器膨胀（缺失时还会创建它）" }, correct: true, why: { en: "Every call increments even when SREM returns 0.", zh: "即使 SREM 返回 0，每次调用都会自增。" } },
        { id: "b", text: { en: "SREM cannot be used inside scripts", zh: "脚本中不能使用 SREM" }, correct: false, why: { en: "It can.", zh: "可以使用。" } },
        { id: "c", text: { en: "It should use DECR", zh: "应该使用 DECR" }, correct: false, why: { en: "Releasing returns a seat: INCR is right, the order is wrong.", zh: "释放是归还座位：INCR 是对的，顺序错了。" } },
      ],
      hints: [{ en: "What happens on the second call?", zh: "第二次调用会怎样？" }],
      explanation: { en: "Correct order: EXISTS counter → SREM → INCR only if removed.", zh: "正确顺序：EXISTS 计数器 → SREM → 仅当移除成功才 INCR。" },
      refs: ["m05.release-lua"],
    },
    {
      id: "q.m05.release-interview", category: "redis", difficulty: "l5", format: "open", lessonId: "m05-release-scripts",
      prompt: { en: "Interview: \"Your consumer can process the same message twice. How do you make sure a rejected registration returns its seat exactly once?\"", zh: "面试：“你的消费者可能把同一条消息处理两次。你如何保证被拒绝的报名恰好归还一次座位？”" },
      hints: [{ en: "Name the idempotency token and the crash window it removes.", zh: "说出幂等令牌以及它消除的崩溃窗口。" }],
      explanation: { en: "The best answers identify the right idempotency key (the stream entry) and combine it with the release in one atomic step.", zh: "最好的回答能找出正确的幂等键（Stream 消息），并把它与释放合并成一个原子步骤。" },
      rubric: [
        { en: "Acknowledges at-least-once delivery (redelivery, two consumers, crash)", zh: "承认至少一次投递（重新投递、两个消费者、崩溃）" },
        { en: "XACK first inside the script as idempotency token; only first caller releases", zh: "在脚本内先 XACK 作为幂等令牌；只有第一个调用者释放" },
        { en: "Guarded release SREM→INCR; never creates the counter", zh: "受保护的释放 SREM→INCR；绝不创建计数器" },
        { en: "One script removes the crash window between compensate and acknowledge", zh: "一个脚本消除补偿与确认之间的崩溃窗口" },
        { en: "Stale entry cannot release a later admission; FAILED row written first and idempotent", zh: "过期消息无法释放之后的准入；FAILED 行先写入且幂等" },
      ],
      commonMistakes: [
        { en: "Using the user id as the idempotency key", zh: "用用户 id 作为幂等键" },
        { en: "Releasing then acknowledging in two calls", zh: "分两次调用先释放再确认" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"We accept at-least-once processing and make compensation idempotent per stream entry. First the consumer writes a durable FAILED row, which is itself idempotent. Then one Lua script does XACK on the entry and only continues if XACK returned one — so only the first processor of that entry can release anything. Then it's a guarded release: if the counter's missing, stop; SREM the subject; INCR only if SREM removed it. Because acknowledge and release are one atomic script there's no crash window between them, a redelivery returns ALREADY_ACKNOWLEDGED, and an old entry can't steal the seat of the same user's newer admission. Each case has an integration test against real Redis.\"\n\n**中文要点：** 至少一次处理 + 以消息为键的幂等补偿：先写 FAILED，再一个脚本 XACK→EXISTS→SREM→INCR。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 我们接受至少一次处理，并让补偿按 Stream 消息幂等。消费者先写一条持久的 FAILED 记录（本身幂等）。然后一个 Lua 脚本对该消息执行 XACK，只有 XACK 返回 1 才继续——所以只有该消息的第一个处理者能释放。接着是受保护的释放：计数器缺失则停止；SREM subject；只有 SREM 移除成功才 INCR。确认与释放是一个原子脚本，两者之间没有崩溃窗口；重新投递返回 ALREADY_ACKNOWLEDGED；旧消息无法偷走同一用户新准入的座位。每种情况都有基于真实 Redis 的集成测试。",
      },
      followUps: [
        { en: "What if the counter key is missing at compensation time?", zh: "补偿时计数器 key 缺失怎么办？" },
        { en: "What if the FAILED row cannot be written because PostgreSQL is down?", zh: "如果 PostgreSQL 宕机无法写入 FAILED 行怎么办？" },
      ],
      refs: ["m05.release-ack-lua", "m06.consumer-fail"],
      testIds: ["GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce", "GroupEventRegistrationRecoveryTests#aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m05.key-layout", topic: "redis", front: { en: "Name the registration keys in Redis and their types.", zh: "说出 Redis 中的报名 key 及其类型。" }, back: { en: "groupevent:<id>:seats (String), groupevent:<id>:admitted (Set), groupevent:<id>:meta (Hash), groupevent:registrations (Stream), groupevent:registrations:dlq (Stream).", zh: "groupevent:<id>:seats（String）、groupevent:<id>:admitted（Set）、groupevent:<id>:meta（Hash）、groupevent:registrations（Stream）、groupevent:registrations:dlq（Stream）。" }, ref: "core.seatstore-keys" },
    { id: "fc.m05.no-ttl", topic: "redis", front: { en: "Do registration keys expire?", zh: "报名相关的 key 会过期吗？" }, back: { en: "No. They are state (counter, admitted set, meta, streams), persisted with AOF. TTLs are only for the read cache.", zh: "不会。它们是状态（计数器、已准入集合、元数据、Stream），用 AOF 持久化。TTL 只用于读缓存。" } },
    { id: "fc.m05.evalsha", topic: "redis", front: { en: "How does Spring send a DefaultRedisScript?", zh: "Spring 如何发送 DefaultRedisScript？" }, back: { en: "EVALSHA with the script's SHA1; on NOSCRIPT it falls back to EVAL with the full source.", zh: "用脚本 SHA1 发送 EVALSHA；遇 NOSCRIPT 时回退为携带完整源码的 EVAL。" }, ref: "core.seatstore-script" },
    { id: "fc.m05.call-pcall", topic: "redis", front: { en: "redis.call vs redis.pcall?", zh: "redis.call 与 redis.pcall？" }, back: { en: "call aborts the script on error (error reply to the client); pcall returns the error as a table. Neither rolls back earlier writes.", zh: "call 出错时中止脚本（向客户端返回错误）；pcall 把错误作为 table 返回。两者都不回滚之前的写入。" } },
    { id: "fc.m05.false-not-nil", topic: "redis", front: { en: "In Lua, what does a missing key's GET return?", zh: "在 Lua 中，对缺失 key 执行 GET 返回什么？" }, back: { en: "false (not nil).", zh: "false（不是 nil）。" }, ref: "core.admit-lua" },
    { id: "fc.m05.release-codes", topic: "redis", front: { en: "release-group-event.lua return codes?", zh: "release-group-event.lua 的返回码？" }, back: { en: "1 released (SREM + INCR), 0 subject not admitted (nothing changed), 2 counter missing (nothing changed; Java throws).", zh: "1 已释放（SREM + INCR），0 subject 未准入（无变化），2 计数器缺失（无变化；Java 抛异常）。" }, ref: "m05.release-lua" },
    { id: "fc.m05.release-ack-codes", topic: "redis", front: { en: "release-and-ack-group-event.lua return codes?", zh: "release-and-ack-group-event.lua 的返回码？" }, back: { en: "0 ALREADY_ACKNOWLEDGED (nothing released), 1 RELEASED, 2 NOT_ADMITTED, 3 COUNTER_MISSING — 1, 2 and 3 all acknowledge the entry.", zh: "0 ALREADY_ACKNOWLEDGED（未释放）、1 RELEASED、2 NOT_ADMITTED、3 COUNTER_MISSING——1、2、3 都会确认该消息。" }, ref: "m05.release-ack-lua" },
    { id: "fc.m05.xack-token", topic: "redis-streams", front: { en: "Why is XACK the first command of the compensation script?", zh: "为什么 XACK 是补偿脚本的第一条命令？" }, back: { en: "Its return value (number of entries removed from the pending list) is 1 only for the first caller: it is the idempotency token that makes compensation exactly-once per entry.", zh: "它的返回值（从 pending 列表移除的条数）只对第一个调用者为 1：它是让每条消息的补偿恰好一次的幂等令牌。" }, ref: "m05.release-ack-lua" },
    { id: "fc.m05.cluster", topic: "redis", front: { en: "Can the admission script run on Redis Cluster as is?", zh: "准入脚本能原样运行在 Redis Cluster 上吗？" }, back: { en: "No. Keys lack a hash tag and include the global stream → different slots → CROSSSLOT. A single-shard Redis is required (docs/deployment.md §5).", zh: "不能。key 没有 hash tag 且包含全局 Stream → 不同槽位 → CROSSSLOT。需要单分片 Redis（docs/deployment.md §5）。" }, ref: "m05.seatstore-keyfns" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m05-redis-set", en: "Redis Set", zh: "Redis 集合（Set）", definition: { en: "An unordered collection of unique strings with O(1) SADD, SREM and SISMEMBER.", zh: "无序、元素唯一的字符串集合，SADD、SREM、SISMEMBER 均为 O(1)。" }, projectExample: { en: "`groupevent:<id>:admitted` — membership is the proof of a held seat.", zh: "`groupevent:<id>:admitted`——成员资格就是占座的证明。" }, lessonIds: ["m05-redis-data-types", "m05-release-scripts"] },
    { id: "g.m05-redis-hash", en: "Redis Hash", zh: "Redis 哈希（Hash）", definition: { en: "A key holding field/value pairs, read with HGET/HMGET and written with HSET.", zh: "存放字段/值对的 key，用 HGET/HMGET 读取，用 HSET 写入。" }, projectExample: { en: "`groupevent:<id>:meta` with status, opensAt, closesAt.", zh: "`groupevent:<id>:meta`，字段为 status、opensAt、closesAt。" }, lessonIds: ["m05-redis-data-types"] },
    { id: "g.m05-ttl", en: "TTL (time to live)", zh: "TTL（生存时间）", definition: { en: "An expiry set on a key (EXPIRE, SET ... PX); the key disappears when it elapses.", zh: "设置在 key 上的过期时间（EXPIRE、SET ... PX）；到期后 key 消失。" }, projectExample: { en: "Not used on registration keys (state); used by the read cache (Module 08).", zh: "报名 key（状态）不使用；读缓存使用（模块 08）。" }, lessonIds: ["m05-redis-data-types"] },
    { id: "g.m05-round-trip", en: "Round trip (RTT)", zh: "网络往返（RTT）", definition: { en: "One request to the server and its reply; usually dominates the cost of a single Redis command.", zh: "一次发往服务器的请求及其回复；通常是单条 Redis 命令开销的主要部分。" }, projectExample: { en: "Admission is one EVALSHA round trip instead of five separate commands.", zh: "准入是一次 EVALSHA 往返，而不是五条独立命令。" }, lessonIds: ["m05-key-design-roundtrips"] },
    { id: "g.m05-hash-tag", en: "Hash tag (Redis Cluster)", zh: "Hash tag（Redis Cluster）", definition: { en: "The `{...}` part of a key name; Cluster hashes only that part, so keys sharing a tag land in the same slot and can be used together in one script.", zh: "key 名中的 `{...}` 部分；集群只对这一部分求哈希，共享同一 tag 的 key 落在同一槽位，可在一个脚本中一起使用。" }, projectExample: { en: "Not used: the keys contain the bare UUID, so the project requires single-shard Redis.", zh: "未使用：key 直接包含 UUID，所以项目要求单分片 Redis。" }, lessonIds: ["m05-key-design-roundtrips"] },
    { id: "g.m05-evalsha", en: "EVALSHA", zh: "EVALSHA", definition: { en: "Runs a script already cached on the server by its SHA1; NOSCRIPT if absent, then the client sends EVAL.", zh: "按 SHA1 执行服务器上已缓存的脚本；不存在时返回 NOSCRIPT，客户端随后发送 EVAL。" }, projectExample: { en: "Every `redis.execute(SCRIPT, ...)` in GroupEventSeatStore.", zh: "GroupEventSeatStore 中的每个 `redis.execute(SCRIPT, ...)`。" }, pronunciation: "eval-shah", lessonIds: ["m05-lua-scripting-semantics"] },
    { id: "g.m05-guarded-release", en: "Guarded release", zh: "受保护的释放", definition: { en: "Returning a resource only after proving it was held (here: SREM succeeded), which makes the release idempotent.", zh: "只有证明资源确实被占用（这里：SREM 成功）后才归还，从而让释放幂等。" }, projectExample: { en: "release-group-event.lua and the second half of release-and-ack-group-event.lua.", zh: "release-group-event.lua 以及 release-and-ack-group-event.lua 的后半部分。" }, lessonIds: ["m05-release-scripts"] },
  ],
}

export default bundle
