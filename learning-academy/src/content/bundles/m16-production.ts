import type { ContentBundle } from "../schema"

/**
 * Module 16 — Production Engineering.
 * Every statement is labelled: [Implemented & verified] / [Config-only, unverified] / [Hypothetical] /
 * [Future improvement]. Nothing here was deployed to a cloud; docs/deployment.md says so explicitly.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m16-sli-slo-capacity
    {
      id: "m16-sli-slo-capacity",
      moduleId: "m16",
      order: 10,
      title: { en: "SLIs, SLOs, SLAs and capacity planning for Group Events", zh: "Group Events 的 SLI、SLO、SLA 与容量规划" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m15-percentiles-throughput"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "A product manager asks: \"Can we promise organisers that registration works during a sell-out, and how many seats per minute can we confirm?\" You have dashboards and lab numbers, but no definition of \"works\" and no capacity model. What would you write down, and what can you honestly claim today?",
        zh: "产品经理问：“我们能否向组织者承诺售罄期间报名正常？每分钟能确认多少个座位？”你有仪表盘和实验室数据，但没有“正常”的定义，也没有容量模型。你会写下什么？今天能诚实宣称什么？",
      },
      solution: {
        en: "**Definitions.** An **SLI** (indicator) is a measured ratio or value, e.g. *share of join requests not answered with 5xx*. An **SLO** (objective) is a target for an SLI over a window, e.g. *99.9 % over 30 days*. The **error budget** is what the SLO allows to fail (0.1 % of 30 days ≈ 43.2 minutes of full outage-equivalent). An **SLA** is a contract with consequences (credits, penalties) — usually looser than the internal SLO.\n\n**What exists today.** *[Implemented & verified]* the raw signals: `http_server_requests_seconds_*` with histograms, `groupevent_admission_total{outcome}`, `groupevent_registration_latency_seconds_*` (admission → CONFIRMED), invariant queries in dashboard 01. *[Fact]* **No SLO or SLA is defined anywhere in the repository**; the alert file says its thresholds are \"LAB DEFAULTS FOR A DEVELOPER LAPTOP, NOT PRODUCTION SLOs\".\n\n**Proposed SLIs** *[Hypothetical]*:\n1. *Join availability* = non-5xx join responses ÷ all join responses (409 business rejections count as **good**).\n2. *Join latency* = server-side p95 of `POST …/registrations` (`histogram_quantile` over `http_server_requests_seconds_bucket`).\n3. *Fulfilment freshness* = share of admissions confirmed within N seconds (`groupevent_registration_latency_seconds_bucket`).\n4. *Correctness* = oversold seats = 0 and duplicate active registrations = 0 — not a ratio with a budget: any violation is an incident.\n\n**Capacity facts you can stand on.** *[Implemented & verified]* The stream consumer polls once per second with `batch-size: 10`, so one instance confirms about **10 registrations per second**; `docs/performance-lab/LIMITATIONS.md` records the 1000-user burst draining with fulfilment p95 10.3 s. Several replicas share the consumer group, so fulfilment scales with instances. Admission itself is one Lua call per join on a **single-shard Redis** — `docs/deployment.md`: the script touches per-event keys and the global stream key in one call, \"which Redis Cluster refuses across hash slots\". The read-cache origin bulkhead (8) is sized below the connection pool (10).\n\n**Back-of-envelope** *[Hypothetical]*: 5 000 seats released at once → admissions finish in seconds (Redis), confirmations take ~5 000 / (10 × replicas) seconds: 500 s with one replica, ~100 s with five. If organisers need confirmations within 60 s, you need ≥ 9 consumers *or* a larger batch / shorter poll — and PostgreSQL must absorb that many conditional UPDATEs on one hot row.\n\n**Autoscaling.** *[Config-only, unverified]* `Project/k8s/activity-hpa.yaml` scales 1–5 replicas on **CPU 60 %**. *[Future improvement]* CPU does not track the real bottleneck (stream lag); scaling on `groupevent_stream_lag` would need a custom/external metrics adapter, which does not exist here.",
        zh: "**定义。** **SLI**（指标）是测得的比率或数值，例如*未返回 5xx 的报名请求占比*。**SLO**（目标）是某个 SLI 在一个时间窗口内的目标，例如*30 天内 99.9%*。**错误预算（error budget）**是 SLO 允许失败的部分（30 天的 0.1% ≈ 43.2 分钟的完全宕机等效时间）。**SLA** 是带后果（赔付、罚款）的合同——通常比内部 SLO 宽松。\n\n**今天已有的。** *[已实现并验证]* 原始信号：带直方图的 `http_server_requests_seconds_*`、`groupevent_admission_total{outcome}`、`groupevent_registration_latency_seconds_*`（准入 → CONFIRMED）、仪表盘 01 中的不变量查询。*[事实]* **仓库中任何地方都没有定义 SLO 或 SLA**；告警文件写明其阈值是“开发者笔记本上的实验室默认值，不是生产 SLO”。\n\n**建议的 SLI** *[假设]*：\n1. *报名可用性* = 非 5xx 报名响应 ÷ 全部报名响应（409 业务拒绝计为**好**）。\n2. *报名延迟* = `POST …/registrations` 的服务端 p95（对 `http_server_requests_seconds_bucket` 做 `histogram_quantile`）。\n3. *履约新鲜度* = 在 N 秒内被确认的准入占比（`groupevent_registration_latency_seconds_bucket`）。\n4. *正确性* = 超卖座位 = 0 且重复活跃报名 = 0——不是带预算的比率：任何违反都是事故。\n\n**可以依靠的容量事实。** *[已实现并验证]* Stream 消费者每秒轮询一次、`batch-size: 10`，所以一个实例每秒约确认 **10 个报名**；`docs/performance-lab/LIMITATIONS.md` 记录了 1000 用户突发排空时履约 p95 为 10.3 秒。多个副本共享消费者组，因此履约能力随实例数扩展。准入本身是每次报名一次 Lua 调用，运行在**单分片 Redis** 上——`docs/deployment.md`：脚本在一次调用中访问活动级 Key 和全局 Stream Key，“Redis Cluster 拒绝跨哈希槽”。读缓存回源舱壁（8）小于连接池（10）。\n\n**粗略估算** *[假设]*：一次放出 5 000 个座位 → 准入几秒内完成（Redis），确认需要约 5 000 / (10 × 副本数) 秒：一个副本 500 秒，五个约 100 秒。如果组织者要求 60 秒内确认，需要 ≥ 9 个消费者，*或*更大的批量 / 更短的轮询间隔——而且 PostgreSQL 必须承受在同一热点行上这么多条件 UPDATE。\n\n**自动扩缩容。** *[仅配置，未验证]* `Project/k8s/activity-hpa.yaml` 按 **CPU 60%** 在 1–5 个副本之间扩缩。*[未来改进]* CPU 并不反映真正的瓶颈（Stream lag）；按 `groupevent_stream_lag` 扩缩需要自定义/外部指标适配器，这里不存在。",
      },
      sourceRefs: [
        { ref: "m16.k8s-hpa", note: { en: "Config-only: CPU-based HPA, 1–5 replicas. The trailing `status` block looks exported from a cluster, but no verified cluster run is recorded.", zh: "仅配置：基于 CPU 的 HPA，1–5 个副本。末尾的 `status` 块看起来是从集群导出的，但没有记录经过验证的集群运行。" } },
        { ref: "m15.alert-consumer-lag", note: { en: "The closest thing to an objective in the repo — explicitly a lab default, not an SLO.", zh: "仓库中最接近目标的东西——明确是实验室默认值，不是 SLO。" } },
      ],
      recall: [
        { prompt: { en: "Should a 409 FULL count against the join availability SLI?", zh: "409 FULL 应该计入报名可用性 SLI 的失败吗？" }, answer: { en: "No — it is a correct answer. Only 5xx/timeouts consume the error budget.", zh: "不应该——它是正确答复。只有 5xx/超时消耗错误预算。" } },
        { prompt: { en: "Roughly how long does one activity-service instance need to confirm 1 000 admissions, and why?", zh: "一个 activity-service 实例确认 1 000 个准入大约需要多久？为什么？" }, answer: { en: "About 100 s: one poll per second with a batch of 10 ≈ 10 confirmations/s.", zh: "约 100 秒：每秒轮询一次、每批 10 条 ≈ 每秒 10 个确认。" } },
      ],
      quizIds: ["q.m16.slo-def", "q.m16.error-budget"],
      summary: {
        keyPoints: [
          { en: "SLI = measurement, SLO = internal target, SLA = contract; error budget = 1 − SLO.", zh: "SLI = 测量，SLO = 内部目标，SLA = 合同；错误预算 = 1 − SLO。" },
          { en: "No SLO/SLA exists in this repo; signals do.", zh: "本仓库没有 SLO/SLA；只有信号。" },
          { en: "Fulfilment ≈ 10/s per instance by design; admission needs a single-shard Redis.", zh: "按设计每实例履约约 10/s；准入需要单分片 Redis。" },
          { en: "HPA on CPU is config-only and does not track stream lag.", zh: "基于 CPU 的 HPA 仅为配置，且不反映 Stream lag。" },
        ],
        misconceptions: [
          { en: "\"Alert thresholds are our SLOs.\" — They are laptop defaults.", zh: "“告警阈值就是我们的 SLO。”——它们是笔记本默认值。" },
          { en: "\"Correctness can have an error budget.\" — Overselling is never an acceptable budget spend.", zh: "“正确性也可以有错误预算。”——超卖永远不是可接受的预算消耗。" },
        ],
      },
      glossary: ["g.m16-slo", "g.m16-error-budget"],
      experiments: ["S02", "S04"],
    },

    // ------------------------------------------------------------------ m16-timeouts-isolation-degradation
    {
      id: "m16-timeouts-isolation-degradation",
      moduleId: "m16",
      order: 20,
      title: { en: "Timeout budgets, resource isolation and graceful degradation — what the code really does", zh: "超时预算、资源隔离与优雅降级——代码实际做了什么" },
      depth: "concept",
      estMinutes: 50,
      prereqs: ["m07-unknown-outcomes", "m09-bounded-wait-bulkhead"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Redis hangs for 30 seconds. Without limits, every join thread waits, Tomcat runs out of threads, and even reads of event pages time out — one slow dependency takes down the whole service. What should each path do when Redis, PostgreSQL or Kafka is slow or gone?",
        zh: "Redis 卡住 30 秒。如果没有限制，每个报名线程都在等，Tomcat 线程耗尽，连活动页面的读取也会超时——一个慢依赖拖垮整个服务。当 Redis、PostgreSQL 或 Kafka 变慢或不可用时，每条路径应该怎么做？",
      },
      solution: {
        en: "**Timeout budgets** *[Implemented & verified as configuration]*. Inner timeouts must be shorter than outer ones, so the caller gets a decision before *its* caller gives up:\n\n| Layer | Value | Where |\n|---|---|---|\n| Redis connect / command (admission) | 1 s / 2 s | `spring.data.redis` in activity `application.yaml` |\n| Read-cache L2 Redis command | 300 ms | `activity.read-cache.l2.command-timeout` |\n| Rebuild lock lease / follower wait | 5 s / 2 s | `read-cache.lock` |\n| Origin bulkhead acquire | 3 s | `ReadCacheProperties` default |\n| notification DB connection | 5 s (Hikari default 30 s) | notification `application.yaml` |\n| Kafka session timeout | 10 s (default 45 s) | notification `application.yaml` |\n| Frontend request / polling read | 20 s / 10 s | `FRONTEND_CONTEXT.md` §8 |\n\nThe recorded live E2E run saw \"503 answers after about 2.0 s (Redis timeout)\" — the 2 s command timeout working as designed.\n\n**Resource isolation** *[Implemented & verified]*. (1) **Scheduler pool of 4** instead of Spring's default 1 — \"A slow relay batch must never delay registrations.\" (2) **Origin bulkhead**: a `Semaphore` of 8 permits for cache-miss loads; `tryAcquire(3 s)` or throw `CacheOriginSaturatedException` → `503 EVENT_READ_UNAVAILABLE` with `Retry-After: 2` (`ReadCacheSaturationApiTests`). (3) Admission never reads the read cache.\n\n**Graceful degradation — what actually happens** *[Implemented & verified unless marked]*:\n\n- **Redis down, join** → fails **closed**: `RedisConnectionFailureException | QueryTimeoutException` become `503 REDIS_ADMISSION_UNAVAILABLE`, `outcome = UNKNOWN`, `Retry-After: 2`. No admission without Redis (no fallback to PostgreSQL-only admission, which would break the counter).\n- **Redis down, status read** → a CONFIRMED registration is still answered **200** from PostgreSQL; otherwise 503 (`GroupEventRedisUnavailableControllerTests`).\n- **Redis down, event reads** → the cache falls back to PostgreSQL through the bulkhead (`otc.cache.fallback.origin{reason=\"redis_unavailable\"}`); if the bulkhead is full → explicit 503.\n- **Kafka down** → activity-service in the default `OUTBOX_RELAY` mode \"creates no Kafka client\"; registrations continue and domain events wait in `registration_domain_outbox` (E17: 30 outbox rows during the outage, 30/30 delivered after). notification-service stays **live and ready** (`KafkaUnavailableTest`; readiness includes only `readinessState, db`). *[Untested]* a full **broker** outage was \"not exercised by an experiment (only Connect and the consumer were)\" — runbook §4.7.\n- **Debezium/CDC down** → registration unaffected; cache staleness bounded by L1 TTL 15 s / L2 TTL ~180 s plus the reconciler (ADR-8); WAL retention guarded by `max_slot_wal_keep_size` and alerts.\n\n**Why fail closed for admission but open for reads?** A wrong read is temporary staleness; a wrong admission is an oversold seat. Degrade where the damage is bounded; refuse where it is not.",
        zh: "**超时预算** *[作为配置已实现并验证]*。内层超时必须短于外层，这样调用方能在*它的*调用方放弃之前得到结论：\n\n| 层 | 值 | 位置 |\n|---|---|---|\n| Redis 连接 / 命令（准入） | 1 秒 / 2 秒 | activity `application.yaml` 的 `spring.data.redis` |\n| 读缓存 L2 Redis 命令 | 300 毫秒 | `activity.read-cache.l2.command-timeout` |\n| 重建锁租约 / follower 等待 | 5 秒 / 2 秒 | `read-cache.lock` |\n| 回源舱壁获取 | 3 秒 | `ReadCacheProperties` 默认值 |\n| notification 数据库连接 | 5 秒（Hikari 默认 30 秒） | notification `application.yaml` |\n| Kafka 会话超时 | 10 秒（默认 45 秒） | notification `application.yaml` |\n| 前端请求 / 轮询读取 | 20 秒 / 10 秒 | `FRONTEND_CONTEXT.md` §8 |\n\n录制的真实环境 E2E 运行观察到“约 2.0 秒后返回 503（Redis 超时）”——2 秒命令超时按设计生效。\n\n**资源隔离** *[已实现并验证]*。(1) **调度线程池为 4**，而不是 Spring 默认的 1——“慢的 relay 批次绝不能延迟报名”。(2) **回源舱壁**：缓存未命中加载使用 8 个许可的 `Semaphore`；`tryAcquire(3 s)` 失败则抛出 `CacheOriginSaturatedException` → `503 EVENT_READ_UNAVAILABLE`，带 `Retry-After: 2`（`ReadCacheSaturationApiTests`）。(3) 准入从不读取读缓存。\n\n**优雅降级——实际发生什么** *[除特别标注外均已实现并验证]*：\n\n- **Redis 宕机，报名** → **关闭式失败（fail closed）**：`RedisConnectionFailureException | QueryTimeoutException` 变成 `503 REDIS_ADMISSION_UNAVAILABLE`，`outcome = UNKNOWN`，`Retry-After: 2`。没有 Redis 就不准入（不会回退到只用 PostgreSQL 准入，否则会破坏计数器）。\n- **Redis 宕机，状态读取** → CONFIRMED 的报名仍从 PostgreSQL 返回 **200**；否则 503（`GroupEventRedisUnavailableControllerTests`）。\n- **Redis 宕机，活动读取** → 缓存经舱壁回退到 PostgreSQL（`otc.cache.fallback.origin{reason=\"redis_unavailable\"}`）；舱壁满时 → 明确的 503。\n- **Kafka 宕机** → 默认 `OUTBOX_RELAY` 模式下 activity-service “不创建 Kafka 客户端”；报名继续，领域事件在 `registration_domain_outbox` 中等待（E17：故障期间 30 条 outbox 记录，恢复后 30/30 送达）。notification-service 保持**存活且就绪**（`KafkaUnavailableTest`；就绪检查只包含 `readinessState, db`）。*[未测试]* 完整的 **broker** 宕机“没有被实验执行过（只测了 Connect 和消费者）”——运行手册 §4.7。\n- **Debezium/CDC 宕机** → 报名不受影响；缓存陈旧度受 L1 TTL 15 秒 / L2 TTL 约 180 秒和协调器约束（ADR-8）；WAL 保留受 `max_slot_wal_keep_size` 和告警保护。\n\n**为什么准入关闭式失败，读取却开放降级？** 读错只是暂时陈旧；准入错就是超卖座位。在损害有界的地方降级；在损害无界的地方拒绝。",
      },
      sourceRefs: [
        { ref: "m16.redis-timeouts", note: { en: "1 s connect, 2 s command timeout for the admission connection — the reason live 503s arrived after ~2 s.", zh: "准入连接 1 秒连接超时、2 秒命令超时——这就是真实环境 503 在约 2 秒后到达的原因。" } },
        { ref: "m16.scheduler-pool", note: { en: "Isolation by thread pool: the poller, the relay and the reconciler no longer share one scheduler thread.", zh: "用线程池隔离：轮询器、relay 和协调器不再共用一个调度线程。" } },
        { ref: "m16.origin-bulkhead", note: { en: "Bounded wait, then fail fast: the bulkhead protects PostgreSQL and keeps the pool for other work.", zh: "有界等待，然后快速失败：舱壁保护 PostgreSQL，并为其他工作保留连接池。" } },
        { ref: "m16.handler-503", note: { en: "Every 503 carries a machine-readable `code`, an `outcome` where meaningful, and `Retry-After: 2`.", zh: "每个 503 都带机器可读的 `code`、有意义时带 `outcome`，以及 `Retry-After: 2`。" } },
        { ref: "core.reg-admit", note: { en: "Fail closed: a timeout \"does not prove the command did not execute\", so the outcome is UNKNOWN, never \"failed\".", zh: "关闭式失败：超时“不能证明命令没有执行”，所以结果是 UNKNOWN，绝不是“失败”。" } },
        { ref: "m16.notif-kafka-yaml", note: { en: "Kafka must never stop startup (`fail-fast: false`), DB outages surface in 5 s, and the session timeout is shortened to 10 s for faster recovery.", zh: "Kafka 绝不能阻止启动（`fail-fast: false`），数据库故障在 5 秒内暴露，会话超时缩短为 10 秒以加快恢复。" } },
        { ref: "m16.kafka-unavailable-test", note: { en: "Verified: live, ready and healthy with the broker address pointing at nothing.", zh: "已验证：broker 地址指向空时仍然存活、就绪、健康。" } },
      ],
      testWalkthroughIds: ["GroupEventRedisUnavailableControllerTests#redisConnectionFailureReturns503WithDistinctCode", "GroupEventRedisUnavailableControllerTests#statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable", "ReadCacheSaturationApiTests#aSaturatedOriginIsAnExplicit503AndRecoversWhenThePermitIsFree", "KafkaUnavailableTest#theServiceIsLiveAndReadyWithoutAKafkaBroker", "GroupEventAmbiguousAdmissionTests#unknownOutcomeIsReportedWithRetryAfter"],
      recall: [
        { prompt: { en: "Why does admission fail closed while event reads fall back to PostgreSQL?", zh: "为什么准入关闭式失败，而活动读取回退到 PostgreSQL？" }, answer: { en: "A degraded read is bounded staleness; a degraded admission could oversell. The read fallback is itself bounded by the bulkhead.", zh: "降级读取只是有界的陈旧；降级准入可能超卖。读取回退本身也受舱壁限制。" } },
        { prompt: { en: "What happens to registrations while Kafka is down?", zh: "Kafka 宕机时报名会怎样？" }, answer: { en: "They continue; domain events stay in the outbox table and are delivered after recovery (E17). A full broker outage itself was not exercised.", zh: "继续进行；领域事件留在 outbox 表中，恢复后送达（E17）。完整的 broker 宕机本身没有被测试过。" } },
      ],
      quizIds: ["q.m16.timeout-budget", "q.m16.degrade-redis", "q.m16.kafka-down"],
      summary: {
        keyPoints: [
          { en: "Inner timeouts < outer timeouts; 2 s Redis command timeout on admission.", zh: "内层超时 < 外层超时；准入的 Redis 命令超时为 2 秒。" },
          { en: "Isolation: 4 scheduler threads, an 8-permit origin bulkhead below a 10-connection pool.", zh: "隔离：4 个调度线程、8 许可的回源舱壁（低于 10 个连接的连接池）。" },
          { en: "Admission fails closed (503 UNKNOWN); reads degrade to PostgreSQL; Kafka/CDC outages never block registration.", zh: "准入关闭式失败（503 UNKNOWN）；读取降级到 PostgreSQL；Kafka/CDC 故障绝不阻塞报名。" },
          { en: "A broker outage is documented but untested.", zh: "broker 宕机有文档但未测试。" },
        ],
        misconceptions: [
          { en: "\"Graceful degradation means always answering 200.\" — Sometimes the safe answer is an explicit 503.", zh: "“优雅降级就是永远返回 200。”——有时安全的答复是明确的 503。" },
          { en: "\"Readiness should include every dependency.\" — notification-service deliberately excludes Kafka so a broker outage does not remove all pods.", zh: "“就绪检查应包含所有依赖。”——notification-service 有意排除 Kafka，避免 broker 宕机时所有 Pod 被摘除。" },
        ],
      },
      glossary: ["g.m16-timeout-budget", "g.m16-fail-closed"],
      experiments: ["E17", "C08"],
    },

    // ------------------------------------------------------------------ m16-cicd-docker-k8s
    {
      id: "m16-cicd-docker-k8s",
      moduleId: "m16",
      order: 30,
      title: { en: "CI/CD, Docker images, Kubernetes manifests and AWS: what exists vs what is only planned", zh: "CI/CD、Docker 镜像、Kubernetes 清单与 AWS：已有的与仅计划的" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m16-timeouts-isolation-degradation"],
      goals: ["capstone", "l4", "l5"],
      businessProblem: {
        en: "An interviewer asks: \"How is this deployed? Do you have CI/CD? Is it on AWS?\" The repository contains a workflow file, Dockerfiles, Kubernetes manifests, Helm charts and a deployment guide — but none of it ran in a cloud. Saying \"deployed on EKS\" would be false; saying \"nothing\" undersells real work.",
        zh: "面试官问：“怎么部署的？有 CI/CD 吗？在 AWS 上吗？”仓库里有工作流文件、Dockerfile、Kubernetes 清单、Helm chart 和部署指南——但都没在云上运行过。说“部署在 EKS 上”是假的；说“什么都没有”又低估了真实工作。",
      },
      solution: {
        en: "**CI** — `.github/workflows/ci.yml` *[Exists; config-only — \"It has not been executed on GitHub yet\" (docs/deployment.md)]*: on pull requests and pushes to `Dev_Capstone_Final` and `main`: backend `mvn -B -ntp test` for all modules (Testcontainers on the runner's Docker; trail-service uses a PostGIS service container with throwaway CI-only credentials); frontend `npm ci`, `tsc -b`, lint, test, build, `npm audit --omit=dev --audit-level=high`; Docker **build-only** of activity-service and the frontend. `permissions: contents: read`, `concurrency` cancels superseded runs. **No CD**: no registry login, no push, no deploy (ADR D18: \"a push or deploy step would have nothing to point at\"). Not covered: notification-service image build, the live E2E harness, the perf-lab tests.\n\n**Docker** *[Implemented; used by the Local Demo]*: activity-service is a two-stage build — `maven:3.9-eclipse-temurin-21` with a cache mount, then `eclipse-temurin:21-jre-alpine` running `java -jar app.jar` (observation: no `USER` line, so it runs as root — a hardening gap). The frontend builds static files on the build platform and serves them from `nginxinc/nginx-unprivileged` (non-root, port 8080); Keycloak settings are written at container start by `runtime-config.sh`, so **one image serves every environment**. Every service has a Dockerfile, including notification-service.\n\n**Kubernetes** — `Project/k8s` *[Config-only, targets a local kind cluster]*: activity-service Deployment (1 replica) with **startupProbe** (`/actuator/health/liveness`, 36 × 5 s), **livenessProbe** and **readinessProbe** (`/actuator/health/readiness`), resource requests/limits (100m/128Mi → 500m/384Mi), secrets referenced from a Secret created outside the repo, an HPA, a Gateway API `HTTPRoute`, a Redis StatefulSet (local only) and **no PostgreSQL workload**. `Project/helm` holds generated chart skeletons; the activity chart is configured with probes and a ServiceMonitor. `docs/FRONTEND_CONTEXT.md` §11 says services have no health endpoint — for activity-service and notification-service that is **outdated**: both enable actuator `health` with liveness/readiness probes (verified in `application.yaml` and `KafkaUnavailableTest`).\n\n**AWS** *[Not implemented]*: \"The repository contains no AWS infrastructure: no Terraform, CDK, CloudFormation, ECS, EKS, ECR, RDS, ElastiCache, or API Gateway definition.\" The guide's AWS mapping (ECR, ECS/EKS, RDS with PostGIS, durable Redis such as MemoryDB, S3, ALB path rules) is labelled *recommendation*.\n\n**Safe wording:** *\"I containerised the services, wrote Kubernetes manifests with health probes for a local kind cluster and a test-and-build CI workflow; cloud deployment is designed but not provisioned.\"*",
        zh: "**CI**——`.github/workflows/ci.yml` *[存在；仅配置——“尚未在 GitHub 上执行过”（docs/deployment.md）]*：在 pull request 以及推送到 `Dev_Capstone_Final` 和 `main` 时运行：后端对所有模块执行 `mvn -B -ntp test`（Testcontainers 使用 runner 的 Docker；trail-service 使用带一次性 CI 凭据的 PostGIS 服务容器）；前端执行 `npm ci`、`tsc -b`、lint、test、build、`npm audit --omit=dev --audit-level=high`；对 activity-service 和前端只做 Docker **构建**。`permissions: contents: read`，`concurrency` 取消被取代的运行。**没有 CD**：没有登录镜像仓库、没有推送、没有部署（ADR D18：“推送或部署步骤没有目标可指向”）。未覆盖：notification-service 镜像构建、真实环境 E2E 脚本、perf-lab 测试。\n\n**Docker** *[已实现；Local Demo 使用]*：activity-service 是两阶段构建——带缓存挂载的 `maven:3.9-eclipse-temurin-21`，然后 `eclipse-temurin:21-jre-alpine` 运行 `java -jar app.jar`（观察：没有 `USER` 行，因此以 root 运行——一个加固缺口）。前端在构建平台上生成静态文件，由 `nginxinc/nginx-unprivileged`（非 root，端口 8080）提供；Keycloak 设置在容器启动时由 `runtime-config.sh` 写入，因此**一个镜像服务所有环境**。每个服务都有 Dockerfile，包括 notification-service。\n\n**Kubernetes**——`Project/k8s` *[仅配置，面向本地 kind 集群]*：activity-service Deployment（1 个副本），带 **startupProbe**（`/actuator/health/liveness`，36 × 5 秒）、**livenessProbe** 和 **readinessProbe**（`/actuator/health/readiness`），资源 requests/limits（100m/128Mi → 500m/384Mi），密钥引用仓库外创建的 Secret，一个 HPA、一个 Gateway API `HTTPRoute`、一个 Redis StatefulSet（仅本地），**没有 PostgreSQL 工作负载**。`Project/helm` 是生成的 chart 骨架；activity chart 配置了探针和 ServiceMonitor。`docs/FRONTEND_CONTEXT.md` §11 说服务没有健康端点——对 activity-service 和 notification-service 来说这已**过时**：两者都启用了带存活/就绪探针的 actuator `health`（已在 `application.yaml` 和 `KafkaUnavailableTest` 中确认）。\n\n**AWS** *[未实现]*：“仓库不包含任何 AWS 基础设施：没有 Terraform、CDK、CloudFormation、ECS、EKS、ECR、RDS、ElastiCache 或 API Gateway 定义。”指南中的 AWS 映射（ECR、ECS/EKS、带 PostGIS 的 RDS、MemoryDB 等持久 Redis、S3、ALB 路径规则）被标注为*建议*。\n\n**安全的表述：** *“我把服务容器化，为本地 kind 集群编写了带健康探针的 Kubernetes 清单，以及一个测试和构建的 CI 工作流；云部署已设计但未开通。”*",
      },
      sourceRefs: [
        { ref: "m16.ci-yml", note: { en: "Test and build only. Read the header comment: no secrets, no registry login, no image push, no deployment.", zh: "只测试和构建。看头部注释：没有密钥、没有登录镜像仓库、没有推送镜像、没有部署。" } },
        { ref: "m16.adr-d18", note: { en: "The ADR records the reasoning and the limitations, including \"covers only two of the seven images\".", zh: "该 ADR 记录了理由和局限，包括“只覆盖了七个镜像中的两个”。" } },
        { ref: "m16.activity-dockerfile", note: { en: "Multi-stage, JRE-only runtime image; note the missing non-root `USER`.", zh: "多阶段构建、只含 JRE 的运行镜像；注意缺少非 root 的 `USER`。" } },
        { ref: "m16.frontend-dockerfile", note: { en: "One image for every environment: no environment values baked in, non-root nginx.", zh: "一个镜像服务所有环境：不内置环境值，非 root 的 nginx。" } },
        { ref: "m16.k8s-deployment", note: { en: "Startup, liveness and readiness probes on actuator endpoints; requests and limits; secrets referenced, not committed.", zh: "基于 actuator 端点的启动、存活和就绪探针；requests 和 limits；密钥被引用而不是提交。" } },
        { ref: "m15.notification-management-yaml", note: { en: "Readiness includes only `readinessState, db`: Kafka unavailable must not make the service unready.", zh: "就绪检查只包含 `readinessState, db`：Kafka 不可用不能让服务变为未就绪。" } },
      ],
      recall: [
        { prompt: { en: "Is there CI/CD in this repository?", zh: "这个仓库有 CI/CD 吗？" }, answer: { en: "CI yes (a test-and-build GitHub Actions workflow, not yet executed on GitHub per the docs); CD no.", zh: "有 CI（一个测试和构建的 GitHub Actions 工作流，据文档尚未在 GitHub 上执行）；没有 CD。" } },
        { prompt: { en: "Why is the readiness probe separate from liveness?", zh: "为什么就绪探针与存活探针分开？" }, answer: { en: "Liveness failure restarts the container; readiness failure only removes it from load balancing. A temporarily unavailable dependency should affect readiness (or nothing), never trigger restart loops.", zh: "存活失败会重启容器；就绪失败只会把它从负载均衡中摘除。暂时不可用的依赖应影响就绪（或完全不影响），绝不能触发重启循环。" } },
      ],
      quizIds: ["q.m16.ci-truth", "q.m16.status-labels", "q.m16.probe"],
      summary: {
        keyPoints: [
          { en: "CI: config-only test-and-build workflow; no CD.", zh: "CI：仅配置的测试和构建工作流；没有 CD。" },
          { en: "Docker images exist for every service; frontend image is environment-agnostic.", zh: "每个服务都有 Docker 镜像；前端镜像与环境无关。" },
          { en: "Kubernetes and Helm: config-only for a local kind cluster, with probes on actuator.", zh: "Kubernetes 和 Helm：仅为本地 kind 集群的配置，探针基于 actuator。" },
          { en: "AWS: recommendations only, no infrastructure code.", zh: "AWS：只有建议，没有基础设施代码。" },
        ],
        misconceptions: [
          { en: "\"Having manifests means it is deployed.\" — Nothing was applied to a real cluster or cloud.", zh: "“有清单就等于已部署。”——没有应用到任何真实集群或云上。" },
          { en: "\"Services have no health endpoints.\" — Outdated for activity- and notification-service.", zh: "“服务没有健康端点。”——对 activity 和 notification 服务来说已过时。" },
        ],
      },
      glossary: ["g.m16-probe", "g.m16-ci-cd"],
    },

    // ------------------------------------------------------------------ m16-rollouts-migrations
    {
      id: "m16-rollouts-migrations",
      moduleId: "m16",
      order: 40,
      title: { en: "Rolling, canary and rollback — and backward-compatible Flyway migrations", zh: "滚动发布、金丝雀与回滚——以及向后兼容的 Flyway 迁移" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m04-flyway-migrations", "m16-cicd-docker-k8s"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "You release a version that adds a column. During a rolling update, old and new pods run side by side against **one** database for minutes. If the migration breaks the old code, half your traffic fails mid-sale; if the new code is bad, you must roll back — but the schema already changed. How do you change a schema without downtime?",
        zh: "你发布了一个新增列的版本。滚动更新期间，新旧 Pod 会在**同一个**数据库上并存好几分钟。如果迁移破坏了旧代码，抢票中途一半流量会失败；如果新代码有问题，你必须回滚——但 schema 已经变了。怎样在不停机的情况下变更 schema？",
      },
      solution: {
        en: "**Rollout strategies.** *Rolling update* replaces pods gradually; readiness probes gate traffic to new pods (the activity Deployment specifies no `strategy`, so Kubernetes' default RollingUpdate applies) *[Config-only]*. *Canary* sends a small share of traffic to the new version and watches SLIs before continuing *[Hypothetical — no traffic splitting exists]*. *Blue/green* switches all traffic between two full environments *[Hypothetical]*. *Rollback* = redeploy the previous image; it only works if images are immutable (the manifests still use the mutable tag `outdoor/activity-service:metrics-v1`; `docs/deployment.md` recommends the commit hash) and if the old code still works on the new schema.\n\n**Feature switches as rollback.** *[Implemented & verified in the lab]* `ACTIVITY_READ_CACHE_INVALIDATION_MODE` switches cache invalidation between `OUTBOX_RELAY`, `CDC` and `BOTH` (\"duplicates are harmless\", monotonic fence); the runbook's §4.6 documents rolling back from CDC to the relay by configuration. `ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED=false` stops writing new domain events. Rolling back a behaviour without rolling back a schema is the cheapest rollback.\n\n**Flyway in this project.** Migrations `V1`–`V5` run at application start (`spring.flyway.enabled: true`) and JPA uses `ddl-auto: validate`, so new code refuses to start against a schema it does not match. In a rolling deploy the first new pod migrates the shared database while old pods are still serving.\n\n**Expand / contract** — make every step compatible with the version before and after it:\n1. **Expand**: add nullable columns / new tables / new indexes (old code ignores them).\n2. **Migrate code**: deploy code that writes both and reads new-with-fallback.\n3. **Backfill** data in batches.\n4. **Contract**: add `NOT NULL`/constraints, drop old columns — only after no running version needs the old shape.\n\n**The repo's migrations, judged** *[analysis]*:\n- `V3` adds a **nullable** `failure_reason` plus a CHECK that only constrains new FAILED rows and a new index — a clean *expand* step.\n- `V4` adds `revision BIGINT NOT NULL DEFAULT 1` — safe for old code because of the default (old INSERTs omit it), and a trigger maintains it.\n- `V2` does **add → backfill → SET NOT NULL** for the registration window in *one* migration. That is fine for a stop-and-start deploy (how this project runs), but in a rolling deploy any old pod that inserts `group_events` without `registration_opens_at` would fail as soon as V2 committed. Expand/contract would split it across two releases.\n\n**Large tables** *[Hypothetical]*: build indexes `CONCURRENTLY` (outside a transaction), backfill in batches, and avoid long `ACCESS EXCLUSIVE` locks.",
        zh: "**发布策略。** *滚动更新*逐步替换 Pod；就绪探针控制流量何时进入新 Pod（activity Deployment 没有指定 `strategy`，因此使用 Kubernetes 默认的 RollingUpdate）*[仅配置]*。*金丝雀*把少量流量导向新版本，观察 SLI 后再继续 *[假设——不存在流量切分]*。*蓝绿*在两套完整环境之间切换全部流量 *[假设]*。*回滚* = 重新部署上一个镜像；前提是镜像不可变（清单仍使用可变标签 `outdoor/activity-service:metrics-v1`；`docs/deployment.md` 建议用提交哈希），且旧代码在新 schema 上仍能工作。\n\n**功能开关作为回滚手段。** *[已在实验室实现并验证]* `ACTIVITY_READ_CACHE_INVALIDATION_MODE` 在 `OUTBOX_RELAY`、`CDC` 和 `BOTH` 之间切换缓存失效方式（“重复无害”，单调 fence）；运行手册 §4.6 记录了通过配置从 CDC 回滚到 relay。`ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED=false` 停止写入新的领域事件。不回滚 schema、只回滚行为，是成本最低的回滚。\n\n**本项目中的 Flyway。** 迁移 `V1`–`V5` 在应用启动时运行（`spring.flyway.enabled: true`），JPA 使用 `ddl-auto: validate`，所以新代码遇到不匹配的 schema 会拒绝启动。滚动部署时，第一个新 Pod 会在旧 Pod 仍在服务时迁移共享数据库。\n\n**扩展 / 收缩（expand / contract）**——让每一步都兼容前后两个版本：\n1. **扩展**：新增可空列 / 新表 / 新索引（旧代码忽略它们）。\n2. **迁移代码**：部署同时写新旧字段、读新字段并带回退的代码。\n3. **回填**：分批回填数据。\n4. **收缩**：加 `NOT NULL`/约束、删除旧列——仅在没有运行中的版本需要旧结构之后。\n\n**评估仓库中的迁移** *[分析]*：\n- `V3` 新增**可空**的 `failure_reason`，加一个只约束新 FAILED 行的 CHECK 和一个新索引——干净的*扩展*步骤。\n- `V4` 新增 `revision BIGINT NOT NULL DEFAULT 1`——因为有默认值，对旧代码安全（旧 INSERT 不写它），由触发器维护。\n- `V2` 在*一个*迁移中对报名窗口执行**新增 → 回填 → SET NOT NULL**。对于停机重启式部署（本项目的运行方式）没问题，但在滚动部署中，只要 V2 提交，任何插入 `group_events` 时不带 `registration_opens_at` 的旧 Pod 都会失败。扩展/收缩会把它拆到两个版本中。\n\n**大表** *[假设]*：用 `CONCURRENTLY` 建索引（在事务外）、分批回填、避免长时间持有 `ACCESS EXCLUSIVE` 锁。",
      },
      sourceRefs: [
        { ref: "m16.v2-migration", note: { en: "Add, backfill and constrain in one script: correct for a stop-the-world deploy, not expand/contract-safe for a rolling one.", zh: "在一个脚本里新增、回填并加约束：对停机部署正确，对滚动部署而言不符合扩展/收缩安全原则。" } },
        { ref: "m16.v3-migration", note: { en: "A model expand step: nullable column, a CHECK that old rows already satisfy, an additive index.", zh: "一个标准的扩展步骤：可空列、旧行已满足的 CHECK、新增索引。" } },
        { ref: "m16.v4-revision", note: { en: "`NOT NULL DEFAULT 1` keeps old INSERTs valid.", zh: "`NOT NULL DEFAULT 1` 让旧的 INSERT 依然有效。" } },
        { ref: "m16.runbook-rollback", note: { en: "Rollback by configuration, with the staleness it costs stated explicitly; and an honest note that a Kafka broker outage is untested.", zh: "通过配置回滚，并明确说明其代价（陈旧度）；以及诚实说明 Kafka broker 宕机未经测试。" } },
      ],
      recall: [
        { prompt: { en: "Why is V2 unsafe in a rolling deployment but fine in this project's deployments?", zh: "为什么 V2 在滚动部署中不安全，但在本项目的部署中没问题？" }, answer: { en: "It sets NOT NULL in the same release that introduces the columns, so old pods that do not write them would fail. The project restarts everything together, so no old code runs after the migration.", zh: "它在引入新列的同一版本中设置 NOT NULL，不写这些列的旧 Pod 会失败。本项目所有组件一起重启，迁移后不再有旧代码运行。" } },
        { prompt: { en: "Name a rollback in this project that needs no redeploy of code or schema.", zh: "说出本项目中一种无需重新部署代码或 schema 的回滚。" }, answer: { en: "Switching `ACTIVITY_READ_CACHE_INVALIDATION_MODE` from CDC back to OUTBOX_RELAY (runbook §4.6).", zh: "把 `ACTIVITY_READ_CACHE_INVALIDATION_MODE` 从 CDC 切回 OUTBOX_RELAY（运行手册 §4.6）。" } },
      ],
      quizIds: ["q.m16.migration-findbug", "q.m16.expand-contract-order"],
      summary: {
        keyPoints: [
          { en: "Rolling (config-only default), canary/blue-green (hypothetical), rollback needs immutable images.", zh: "滚动（仅配置的默认值）、金丝雀/蓝绿（假设）、回滚需要不可变镜像。" },
          { en: "Config switches (invalidation mode, outbox flag) are the cheapest rollback.", zh: "配置开关（失效模式、outbox 标志）是成本最低的回滚。" },
          { en: "Expand → migrate code → backfill → contract.", zh: "扩展 → 迁移代码 → 回填 → 收缩。" },
          { en: "V3/V4 are expand-safe; V2 is not rolling-safe.", zh: "V3/V4 对扩展安全；V2 对滚动部署不安全。" },
        ],
        misconceptions: [
          { en: "\"Rollback undoes the migration.\" — Flyway migrations are forward-only here; the old code must tolerate the new schema.", zh: "“回滚会撤销迁移。”——这里的 Flyway 迁移只向前；旧代码必须能容忍新 schema。" },
        ],
      },
      glossary: ["g.m16-expand-contract", "g.m16-canary"],
    },

    // ------------------------------------------------------------------ m16-incidents-postmortems-adr
    {
      id: "m16-incidents-postmortems-adr",
      moduleId: "m16",
      order: 50,
      title: { en: "Incidents, on-call, RCA, blameless postmortems, ADRs and ownership", zh: "事故、值班、根因分析、无责复盘、ADR 与所有权" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m16-sli-slo-capacity"],
      goals: ["l4", "l5", "mastery"],
      businessProblem: {
        en: "Amazon-style interviews ask \"Tell me about a time something broke\" and \"How do you make decisions?\". This project has no production users, so it had no production incidents — but it has real defects found in the lab, a runbook, recorded case studies and eighteen decision records. How do you talk about operations honestly and still show ownership?",
        zh: "亚马逊风格的面试会问“讲一次东西出故障的经历”和“你如何做决策？”。本项目没有生产用户，所以没有生产事故——但有实验室中发现的真实缺陷、一份运行手册、记录的案例研究和十八条决策记录。怎样诚实地谈运维，同时展示主人翁意识（ownership）？",
      },
      solution: {
        en: "**Incident severity** *[Hypothetical scheme]*: SEV1 = correctness or total outage (oversold seats, all joins 5xx); SEV2 = major degradation (confirmations delayed minutes, notification pipeline stuck); SEV3 = minor (one dashboard broken, cache staleness within bounds). Severity is chosen by **business impact**, not by which component failed.\n\n**On-call loop**: alert → acknowledge → mitigate first (stop the bleeding: switch invalidation mode, restore Connect, pause a bad deploy) → communicate → resolve → postmortem. The repository's `docs/EVENT_DRIVEN_RUNBOOK.md` *[Exists]* has a failure playbook for exactly these alerts: slot inactive, connector FAILED/PAUSED, WAL growing, consumer lag, dead letters, rollback to the polling relay, Kafka down, PostgreSQL crash recovery — and is honest where a path is untested.\n\n**RCA**: ask \"why\" until you reach a cause you can change (often a process or design gap, not a person); separate *trigger* (what happened) from *root cause* (why it could cause harm) and *contributing factors*. The case studies in `docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md` use this shape: Problem, Reproduction, Evidence, Root cause (of the risk), Design alternatives, Remediation, Regression tests, Remaining limitations.\n\n**Blameless postmortem**: describe the system and the decisions that seemed reasonable at the time; action items have owners and dates; the goal is to make the failure impossible or cheap next time.\n\n**Real project findings you can cite** *[Verified in recorded results]*: C12 *Cache penetration* has recorded FAIL runs, and `docs/performance-lab/LIMITATIONS.md` says \"a FAIL there is a finding about the implementation, not a lab artefact\"; E10 had FAIL runs before PASS runs; S02 at 1000 users recorded three edge 502s inside a PASS. Present them as *lab findings*, never as production incidents.\n\n**ADRs** — `docs/engineering-decisions.md` *[Exists]*: D1–D18, each with Problem, Alternatives, Chosen, Reasoning, Trade-offs, Limitations and Evidence (tests), and the rule *\"Where the repository does not say why an alternative was rejected, the record says 'rationale not recorded'\"*. `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md` adds ADR-1…ADR-10.\n\n**Ownership and business impact**: tie every technical choice to a user outcome — \"fail closed on admission because an oversold seat is a broken promise to a real person\", \"Kafka outage must not block registration because notifications are secondary\".",
        zh: "**事故等级** *[假设方案]*：SEV1 = 正确性问题或完全宕机（座位超卖、所有报名 5xx）；SEV2 = 严重降级（确认延迟数分钟、通知管道卡住）；SEV3 = 轻微（某个仪表盘坏了、缓存陈旧在界限内）。等级由**业务影响**决定，而不是由哪个组件出故障决定。\n\n**值班循环**：告警 → 确认 → 先止血（切换失效模式、恢复 Connect、暂停有问题的发布）→ 沟通 → 解决 → 复盘。仓库的 `docs/EVENT_DRIVEN_RUNBOOK.md` *[存在]* 针对这些告警有一份故障处理手册：复制槽不活跃、连接器 FAILED/PAUSED、WAL 增长、消费者 lag、死信、回滚到轮询 relay、Kafka 宕机、PostgreSQL 崩溃恢复——并且在路径未经测试处诚实标注。\n\n**根因分析（RCA）**：不断追问“为什么”，直到找到可以改变的原因（往往是流程或设计缺口，而不是某个人）；区分*触发因素*（发生了什么）、*根因*（为什么能造成伤害）和*促成因素*。`docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md` 中的案例研究使用这种结构：问题、复现、证据、（风险的）根因、设计备选、修复、回归测试、剩余局限。\n\n**无责复盘（blameless postmortem）**：描述系统以及当时看起来合理的决定；行动项要有负责人和日期；目标是让故障下次不可能发生或代价很低。\n\n**可引用的真实项目发现** *[已在录制结果中验证]*：C12 *缓存穿透*有录制的 FAIL 运行，`docs/performance-lab/LIMITATIONS.md` 写道“那里的 FAIL 是关于实现的发现，不是实验室假象”；E10 在 PASS 之前有 FAIL 运行；S02 的 1000 用户运行在 PASS 中记录了三个边缘 502。把它们作为*实验室发现*来讲，绝不说成生产事故。\n\n**ADR**——`docs/engineering-decisions.md` *[存在]*：D1–D18，每条都有问题、备选、选择、理由、权衡、局限和证据（测试），并遵循规则*“仓库没有说明为何拒绝某个备选时，记录写‘rationale not recorded’”*。`docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md` 另有 ADR-1…ADR-10。\n\n**所有权与业务影响**：把每个技术选择都和用户结果联系起来——“准入关闭式失败，因为超卖座位是对真实用户的违约”，“Kafka 故障不能阻塞报名，因为通知是次要的”。",
      },
      sourceRefs: [
        { ref: "m16.adr-d9", note: { en: "A full decision record: problem, alternatives (with \"rejection not recorded\"), chosen design, reasoning, trade-offs, evidence tests.", zh: "一条完整的决策记录：问题、备选（含“拒绝原因未记录”）、选定设计、理由、权衡、证据测试。" } },
        { ref: "m16.adr8-design", note: { en: "An availability decision stated as a business rule: registration never waits for Kafka or Debezium.", zh: "以业务规则形式表述的可用性决策：报名绝不等待 Kafka 或 Debezium。" } },
        { ref: "m16.runbook-rollback", note: { en: "Runbook entries are operational: the command, the cost, and what is untested.", zh: "运行手册条目是可操作的：命令、代价，以及未测试的部分。" } },
      ],
      recall: [
        { prompt: { en: "How do you answer \"tell me about an incident\" for this project without inventing one?", zh: "在不编造的前提下，如何为本项目回答“讲一次事故”？" }, answer: { en: "Say there were no production incidents (no production), then present a lab finding — e.g. a FAIL result or a crash-window risk — with reproduction, evidence, root cause, fix and regression test.", zh: "说明没有生产事故（没有生产环境），然后讲一个实验室发现——如某次 FAIL 结果或崩溃窗口风险——包含复现、证据、根因、修复和回归测试。" } },
      ],
      quizIds: ["q.m16.postmortem", "q.m16.severity"],
      interviewIds: ["q.m16.interview-production", "q.m16.interview-incident"],
      summary: {
        keyPoints: [
          { en: "Severity by business impact; mitigate before root-causing.", zh: "按业务影响定级；先止血再查根因。" },
          { en: "RCA separates trigger, root cause and contributing factors; postmortems are blameless with owned actions.", zh: "RCA 区分触发因素、根因和促成因素；复盘无责且行动项有负责人。" },
          { en: "The repo has a runbook, case studies and 18 + 10 decision records.", zh: "仓库有运行手册、案例研究和 18 + 10 条决策记录。" },
          { en: "Lab findings are evidence of engineering, not production incidents.", zh: "实验室发现是工程能力的证据，不是生产事故。" },
        ],
        misconceptions: [
          { en: "\"Blameless means no accountability.\" — Actions have owners; blame is replaced by system fixes.", zh: "“无责就是没人负责。”——行动项有负责人；用系统修复取代指责。" },
        ],
      },
      glossary: ["g.m16-postmortem", "g.m16-adr"],
      experiments: ["C12", "S02"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m16.slo-def", category: "deployment", difficulty: "foundation", format: "single", lessonId: "m16-sli-slo-capacity",
      prompt: { en: "Which statement is an SLO (not an SLI or SLA)?", zh: "哪句话是 SLO（而不是 SLI 或 SLA）？" },
      options: [
        { id: "a", text: { en: "\"Share of join responses that are not 5xx.\"", zh: "“非 5xx 报名响应的占比。”" }, correct: false, why: { en: "That is the indicator (SLI).", zh: "那是指标（SLI）。" } },
        { id: "b", text: { en: "\"99.9 % of join responses over 30 days are not 5xx.\"", zh: "“30 天内 99.9% 的报名响应不是 5xx。”" }, correct: true, why: { en: "A target for an SLI over a window.", zh: "某个 SLI 在一个窗口内的目标。" } },
        { id: "c", text: { en: "\"If availability drops below 99.5 % the customer gets a 10 % credit.\"", zh: "“若可用性低于 99.5%，客户获得 10% 赔付。”" }, correct: false, why: { en: "A contract with consequences: SLA.", zh: "带后果的合同：SLA。" } },
      ],
      hints: [{ en: "Measurement, target, contract.", zh: "测量、目标、合同。" }],
      explanation: { en: "None of these are defined in the repository; they are hypothetical proposals.", zh: "仓库中都没有定义这些；它们是假设性建议。" },
    },
    {
      id: "q.m16.error-budget", category: "deployment", difficulty: "intermediate", format: "complete", lessonId: "m16-sli-slo-capacity",
      prompt: { en: "An SLO of 99.9 % over 30 days allows how many minutes of full-outage-equivalent? (Number only, one decimal.)", zh: "30 天 99.9% 的 SLO 允许多少分钟的完全宕机等效时间？（只写数字，保留一位小数。）" },
      accepted: ["43.2", "43.2 minutes", "43.2 min"],
      hints: [{ en: "30 × 24 × 60 × 0.001.", zh: "30 × 24 × 60 × 0.001。" }],
      explanation: { en: "43 200 minutes × 0.1 % = 43.2 minutes.", zh: "43 200 分钟 × 0.1% = 43.2 分钟。" },
    },
    {
      id: "q.m16.timeout-budget", category: "deployment", difficulty: "l4", format: "decision", lessonId: "m16-timeouts-isolation-degradation",
      prompt: { en: "The edge proxy times out requests after 60 s and the browser after 20 s. Which Redis command timeout for admission makes sense?", zh: "边缘代理 60 秒超时，浏览器 20 秒超时。准入的 Redis 命令超时设多少合理？" },
      options: [
        { id: "a", text: { en: "2 s (the project's value)", zh: "2 秒（项目的值）" }, correct: true, why: { en: "Well inside every outer timeout, so the service can answer 503 UNKNOWN before callers give up.", zh: "远小于所有外层超时，服务能在调用方放弃前回答 503 UNKNOWN。" } },
        { id: "b", text: { en: "30 s, to give Redis time to recover", zh: "30 秒，给 Redis 恢复时间" }, correct: false, why: { en: "The browser gives up at 20 s while the thread is still blocked: wasted threads, no answer.", zh: "浏览器在 20 秒时放弃，而线程仍在阻塞：浪费线程且无答复。" } },
        { id: "c", text: { en: "No timeout", zh: "不设超时" }, correct: false, why: { en: "A hung Redis would exhaust the server's threads.", zh: "Redis 挂起会耗尽服务器线程。" } },
      ],
      hints: [{ en: "Inner < outer.", zh: "内层 < 外层。" }],
      explanation: { en: "The live E2E recorded 503s after about 2.0 s — the budget working.", zh: "真实环境 E2E 记录到约 2.0 秒后返回 503——预算在生效。" },
      refs: ["m16.redis-timeouts"],
    },
    {
      id: "q.m16.degrade-redis", category: "deployment", difficulty: "intermediate", format: "recovery", lessonId: "m16-timeouts-isolation-degradation",
      prompt: { en: "Redis becomes unreachable. A user with a CONFIRMED registration opens the status endpoint. What does the code do?", zh: "Redis 不可达。一个已 CONFIRMED 报名的用户打开状态接口。代码会怎么做？" },
      options: [
        { id: "a", text: { en: "503 REDIS_ADMISSION_UNAVAILABLE", zh: "503 REDIS_ADMISSION_UNAVAILABLE" }, correct: false, why: { en: "Only when PostgreSQL has no active row.", zh: "只有当 PostgreSQL 中没有活跃记录时才这样。" } },
        { id: "b", text: { en: "200 CONFIRMED, read from PostgreSQL without touching Redis", zh: "200 CONFIRMED，从 PostgreSQL 读取，不访问 Redis" }, correct: true, why: { en: "Verified by `statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable`.", zh: "由 `statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable` 验证。" } },
        { id: "c", text: { en: "200 NOT_REGISTERED", zh: "200 NOT_REGISTERED" }, correct: false, why: { en: "That would be a lie: unknown is never reported as absent.", zh: "那是撒谎：未知绝不会被报告为不存在。" } },
      ],
      hints: [{ en: "PostgreSQL is checked first.", zh: "先查 PostgreSQL。" }],
      explanation: { en: "Degrade where the answer is still certain; refuse where it is not.", zh: "在答案仍确定时降级；不确定时拒绝。" },
      testIds: ["GroupEventRedisUnavailableControllerTests#statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable"],
    },
    {
      id: "q.m16.kafka-down", category: "deployment", difficulty: "intermediate", format: "truefalse", lessonId: "m16-timeouts-isolation-degradation",
      prompt: { en: "True or false: the behaviour of the whole system during a Kafka **broker** outage has been verified by a recorded experiment.", zh: "判断：整个系统在 Kafka **broker** 宕机期间的行为已由录制的实验验证。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Runbook §4.7: only Connect and the consumer outages were exercised; treat the broker path as untested.", zh: "运行手册 §4.7：只测试了 Connect 和消费者故障；broker 路径应视为未测试。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "`KafkaUnavailableTest` verifies notification-service readiness without a broker, and E17 covers Connect/consumer outages — not a broker outage end to end.", zh: "`KafkaUnavailableTest` 验证了无 broker 时 notification-service 的就绪性，E17 覆盖 Connect/消费者故障——不是端到端的 broker 宕机。" } },
      ],
      hints: [{ en: "Read runbook §4.7 carefully.", zh: "仔细读运行手册 §4.7。" }],
      explanation: { en: "Precision about what was exercised is part of production engineering.", zh: "准确说明测试过什么，是生产工程的一部分。" },
      refs: ["m16.runbook-rollback"],
    },
    {
      id: "q.m16.ci-truth", category: "deployment", difficulty: "foundation", format: "single", lessonId: "m16-cicd-docker-k8s",
      prompt: { en: "Which description of CI/CD in this repository is accurate?", zh: "关于本仓库的 CI/CD，哪种描述准确？" },
      options: [
        { id: "a", text: { en: "Full CI/CD: tests, image push to ECR and deploy to EKS", zh: "完整 CI/CD：测试、推送镜像到 ECR、部署到 EKS" }, correct: false, why: { en: "No push, no registry, no deploy, no AWS.", zh: "没有推送、没有镜像仓库、没有部署、没有 AWS。" } },
        { id: "b", text: { en: "A test-and-build GitHub Actions workflow (not yet executed on GitHub per the docs); no CD", zh: "一个测试和构建的 GitHub Actions 工作流（据文档尚未在 GitHub 上执行）；没有 CD" }, correct: true, why: { en: "Matches `ci.yml` and `docs/deployment.md` §8.", zh: "与 `ci.yml` 和 `docs/deployment.md` §8 一致。" } },
        { id: "c", text: { en: "No CI at all", zh: "完全没有 CI" }, correct: false, why: { en: "`.github/workflows/ci.yml` exists.", zh: "`.github/workflows/ci.yml` 存在。" } },
      ],
      hints: [{ en: "Read the header of `ci.yml`.", zh: "看 `ci.yml` 的头部。" }],
      explanation: { en: "Config exists; execution on GitHub is not recorded.", zh: "配置存在；在 GitHub 上的执行没有记录。" },
      refs: ["m16.ci-yml"],
    },
    {
      id: "q.m16.status-labels", category: "deployment", difficulty: "l4", format: "multi", lessonId: "m16-cicd-docker-k8s",
      prompt: { en: "Which items are **config-only / not run in a real cluster or cloud**? (Select all.)", zh: "哪些项目是**仅配置 / 未在真实集群或云中运行**？（多选）" },
      options: [
        { id: "a", text: { en: "The activity-service HPA (CPU 60 %, 1–5 replicas)", zh: "activity-service 的 HPA（CPU 60%，1–5 副本）" }, correct: true, why: { en: "Manifest for a local kind cluster; not verified at scale.", zh: "面向本地 kind 集群的清单；未在规模上验证。" } },
        { id: "b", text: { en: "Helm charts for activity-service and user-service", zh: "activity-service 和 user-service 的 Helm chart" }, correct: true, why: { en: "Generated skeletons, never deployed to a real cluster.", zh: "生成的骨架，从未部署到真实集群。" } },
        { id: "c", text: { en: "Testcontainers integration tests", zh: "Testcontainers 集成测试" }, correct: false, why: { en: "They run in every local `mvn test`.", zh: "每次本地 `mvn test` 都会运行。" } },
        { id: "d", text: { en: "The AWS mapping in docs/deployment.md", zh: "docs/deployment.md 中的 AWS 映射" }, correct: true, why: { en: "Labelled recommendation; no infrastructure code exists.", zh: "标注为建议；不存在基础设施代码。" } },
      ],
      hints: [{ en: "What did docs/deployment.md say was built or applied?", zh: "docs/deployment.md 说构建或应用了什么？" }],
      explanation: { en: "Label claims: verified, config-only, hypothetical, future.", zh: "给论断打标签：已验证、仅配置、假设、未来。" },
      refs: ["m16.k8s-hpa"],
    },
    {
      id: "q.m16.probe", category: "deployment", difficulty: "l4", format: "predict", lessonId: "m16-cicd-docker-k8s",
      prompt: { en: "notification-service's readiness group includes only `readinessState, db`. Kafka goes down for 10 minutes. What happens to its pods in Kubernetes?", zh: "notification-service 的就绪组只包含 `readinessState, db`。Kafka 宕机 10 分钟。它在 Kubernetes 中的 Pod 会怎样？" },
      options: [
        { id: "a", text: { en: "They stay ready and are not restarted; the consumer retries until Kafka returns", zh: "保持就绪且不被重启；消费者持续重试直到 Kafka 恢复" }, correct: true, why: { en: "Kafka is not part of readiness or liveness (verified by `KafkaUnavailableTest`).", zh: "Kafka 不属于就绪或存活检查（由 `KafkaUnavailableTest` 验证）。" } },
        { id: "b", text: { en: "They are restarted in a loop by the liveness probe", zh: "被存活探针循环重启" }, correct: false, why: { en: "Liveness includes only `livenessState`.", zh: "存活检查只包含 `livenessState`。" } },
        { id: "c", text: { en: "They become unready and stop receiving traffic", zh: "变为未就绪并停止接收流量" }, correct: false, why: { en: "That would happen only if Kafka were in the readiness group.", zh: "只有 Kafka 在就绪组中才会这样。" } },
      ],
      hints: [{ en: "Read the management section of the notification yaml.", zh: "看 notification yaml 的 management 部分。" }],
      explanation: { en: "Note: no notification-service Kubernetes manifest exists; this predicts behaviour from the probe configuration and the test.", zh: "注意：不存在 notification-service 的 Kubernetes 清单；这是根据探针配置和测试做出的推断。" },
      refs: ["m15.notification-management-yaml", "m16.kafka-unavailable-test"],
      testIds: ["KafkaUnavailableTest#theServiceIsLiveAndReadyWithoutAKafkaBroker"],
    },
    {
      id: "q.m16.migration-findbug", category: "database", difficulty: "l5", format: "findbug", lessonId: "m16-rollouts-migrations",
      prompt: { en: "This migration (V2, abridged) is deployed with a **rolling update** while old pods (which do not know the new columns) keep creating events. What breaks?", zh: "这个迁移（V2，节选）以**滚动更新**方式部署，同时旧 Pod（不知道新列）继续创建活动。什么会出问题？" },
      code: { lang: "sql", caption: { en: "V2__event_registrations.sql (abridged)", zh: "V2__event_registrations.sql（节选）" }, code: "ALTER TABLE group_events ADD COLUMN registration_opens_at TIMESTAMPTZ, ADD COLUMN registration_closes_at TIMESTAMPTZ;\nUPDATE group_events SET registration_opens_at = created_at, registration_closes_at = starts_at;\nALTER TABLE group_events ALTER COLUMN registration_opens_at SET NOT NULL, ALTER COLUMN registration_closes_at SET NOT NULL;" },
      options: [
        { id: "a", text: { en: "Old pods' INSERTs omit the new columns and fail the NOT NULL constraint", zh: "旧 Pod 的 INSERT 不写新列，违反 NOT NULL 约束而失败" }, correct: true, why: { en: "Contract happened in the same release as expand.", zh: "收缩与扩展发生在同一个版本中。" } },
        { id: "b", text: { en: "The UPDATE deletes rows", zh: "UPDATE 会删除行" }, correct: false, why: { en: "It only backfills values.", zh: "它只回填值。" } },
        { id: "c", text: { en: "Nothing; NOT NULL never affects old code", zh: "没问题；NOT NULL 从不影响旧代码" }, correct: false, why: { en: "It affects every INSERT that does not supply the column.", zh: "它影响所有不提供该列的 INSERT。" } },
      ],
      hints: [{ en: "Which step is the contract?", zh: "哪一步是收缩？" }],
      explanation: { en: "Split it: release 1 adds nullable columns and new code writes them; backfill; release 2 adds NOT NULL. In this project everything restarts together, so V2 was fine in practice.", zh: "拆开：版本 1 新增可空列，新代码写入；回填；版本 2 加 NOT NULL。本项目所有组件一起重启，所以 V2 实际上没问题。" },
      refs: ["m16.v2-migration"],
    },
    {
      id: "q.m16.expand-contract-order", category: "database", difficulty: "intermediate", format: "order", lessonId: "m16-rollouts-migrations",
      prompt: { en: "Order the steps of a zero-downtime column change (expand/contract).", zh: "排列零停机列变更（扩展/收缩）的步骤。" },
      orderItems: [
        { en: "Add the new column as nullable (expand)", zh: "以可空方式新增列（扩展）" },
        { en: "Deploy code that writes both old and new and reads new with fallback", zh: "部署同时写新旧、读新并带回退的代码" },
        { en: "Backfill existing rows in batches", zh: "分批回填已有行" },
        { en: "Deploy code that uses only the new column", zh: "部署只使用新列的代码" },
        { en: "Add NOT NULL / drop the old column (contract)", zh: "加 NOT NULL / 删除旧列（收缩）" },
      ],
      hints: [{ en: "Constraints come last.", zh: "约束放最后。" }],
      explanation: { en: "Every intermediate state works with both the previous and the next code version.", zh: "每个中间状态都能同时与前一个和后一个代码版本工作。" },
    },
    {
      id: "q.m16.postmortem", category: "deployment", difficulty: "foundation", format: "single", lessonId: "m16-incidents-postmortems-adr",
      prompt: { en: "Which action item belongs in a blameless postmortem?", zh: "哪个行动项属于无责复盘？" },
      options: [
        { id: "a", text: { en: "\"Engineer X must be more careful with migrations.\"", zh: "“工程师 X 做迁移时必须更小心。”" }, correct: false, why: { en: "Blames a person, changes nothing in the system.", zh: "指责个人，系统没有任何改变。" } },
        { id: "b", text: { en: "\"Add a CI check that rejects migrations adding NOT NULL to existing columns in the same release (owner, date).\"", zh: "“增加 CI 检查，拒绝在同一版本中给已有列加 NOT NULL 的迁移（负责人、日期）。”" }, correct: true, why: { en: "A system change with an owner and a date.", zh: "有负责人和日期的系统改进。" } },
        { id: "c", text: { en: "\"Be faster to respond next time.\"", zh: "“下次响应快一点。”" }, correct: false, why: { en: "Not actionable or measurable.", zh: "不可执行，也无法衡量。" } },
      ],
      hints: [{ en: "Blameless + actionable.", zh: "无责 + 可执行。" }],
      explanation: { en: "Replace blame with mechanisms.", zh: "用机制取代指责。" },
    },
    {
      id: "q.m16.severity", category: "deployment", difficulty: "intermediate", format: "decision", lessonId: "m16-incidents-postmortems-adr",
      prompt: { en: "During a sale, dashboard 01 shows *Oversold seats* = 2 while latency and error rate look normal. Which severity fits (hypothetical scheme)?", zh: "抢票期间，仪表盘 01 显示 *Oversold seats* = 2，而延迟和错误率看起来正常。（假设的分级方案下）应定为什么等级？" },
      options: [
        { id: "a", text: { en: "SEV3 — the service is fast and available", zh: "SEV3——服务又快又可用" }, correct: false, why: { en: "Speed does not matter when promises to real users are broken.", zh: "对真实用户违约时，速度无关紧要。" } },
        { id: "b", text: { en: "SEV1 — a correctness invariant is violated", zh: "SEV1——违反了正确性不变量" }, correct: true, why: { en: "Overselling is the core guarantee; severity follows business impact.", zh: "不超卖是核心保证；等级取决于业务影响。" } },
        { id: "c", text: { en: "No incident — two seats is noise", zh: "不算事故——两个座位是噪声" }, correct: false, why: { en: "The invariant must be exactly 0.", zh: "该不变量必须恰好为 0。" } },
      ],
      hints: [{ en: "What does the business promise?", zh: "业务承诺的是什么？" }],
      explanation: { en: "Mitigate first (e.g. close registration for the event via admin cancel), then investigate.", zh: "先止血（例如通过管理员取消关闭该活动的报名），再调查。" },
    },
    {
      id: "q.m16.interview-production", category: "deployment", difficulty: "l5", format: "open", lessonId: "m16-incidents-postmortems-adr",
      prompt: { en: "Interview: \"How would you take this system to production? What's missing today?\"", zh: "面试：“你会如何把这个系统推向生产？今天还缺什么？”" },
      hints: [{ en: "Separate exists / config-only / missing; prioritise by risk.", zh: "区分已有 / 仅配置 / 缺失；按风险排序。" }],
      explanation: { en: "A strong answer is honest about state and prioritises correctness and operability over shiny infrastructure.", zh: "好的回答诚实说明现状，并把正确性和可运维性放在花哨的基础设施之前。" },
      rubric: [
        { en: "Exists: Docker images, actuator health/probes, metrics, alerts (lab defaults), runbook, CI workflow (not yet run on GitHub)", zh: "已有：Docker 镜像、actuator 健康检查/探针、指标、告警（实验室默认值）、运行手册、CI 工作流（尚未在 GitHub 运行）" },
        { en: "Missing: infrastructure as code, registry + CD, durable single-shard Redis (AOF / MemoryDB), managed PostgreSQL with PostGIS, secrets management, TLS/auth for Redis", zh: "缺失：基础设施即代码、镜像仓库 + CD、持久单分片 Redis（AOF / MemoryDB）、带 PostGIS 的托管 PostgreSQL、密钥管理、Redis 的 TLS/认证" },
        { en: "Operational gaps: no Redis counter-repair procedure, SLOs undefined, HPA on CPU not lag, broker outage untested", zh: "运维缺口：没有 Redis 计数器修复流程、SLO 未定义、HPA 基于 CPU 而非 lag、broker 宕机未测试" },
        { en: "Plan: define SLOs → IaC + immutable images + CD with canary on SLIs → expand/contract migrations → game days for Redis/Kafka failures", zh: "计划：定义 SLO → IaC + 不可变镜像 + 基于 SLI 的金丝雀 CD → 扩展/收缩迁移 → 针对 Redis/Kafka 故障的演练日" },
        { en: "Hardening: non-root activity image, no actuator through the edge, remove trail-service stack traces", zh: "加固：activity 镜像改为非 root、不经边缘暴露 actuator、去掉 trail-service 的堆栈跟踪" },
      ],
      commonMistakes: [
        { en: "Claiming it already runs on AWS/EKS", zh: "声称它已经运行在 AWS/EKS 上" },
        { en: "Listing tools without priorities or risks", zh: "只罗列工具，没有优先级或风险" },
      ],
      modelAnswer: {
        en: "\"Today it runs as a Docker Compose demo on one machine. What exists: images for every service, actuator health with liveness and readiness probes, Prometheus metrics and lab alert rules, a runbook, Kubernetes manifests for a local kind cluster, and a test-and-build CI workflow that hasn't run on GitHub yet. To go to production I'd start with the risks: Redis holds queued admissions, so it needs persistence — AOF or something like MemoryDB — and a single shard, because the Lua script touches keys in different slots; and we need the missing counter-repair procedure. Then define SLOs for join availability, latency and confirmation time, so alerts mean something. Then infrastructure as code, immutable image tags, a registry and CD with a canary gated on those SLIs, plus expand-and-contract migrations. Finally hardening and game days for Redis and Kafka failures, since a broker outage is still untested.\"",
        zh: "今天它以 Docker Compose 演示在一台机器上运行。已有：每个服务的镜像、带存活和就绪探针的 actuator 健康检查、Prometheus 指标和实验室告警规则、运行手册、面向本地 kind 集群的 Kubernetes 清单，以及一个尚未在 GitHub 运行的测试和构建 CI 工作流。走向生产，我会从风险开始：Redis 保存着排队中的准入，需要持久化——AOF 或类似 MemoryDB——且必须单分片，因为 Lua 脚本访问不同哈希槽的 Key；还需要补上计数器修复流程。然后为报名可用性、延迟和确认时间定义 SLO，让告警有意义。接着是基础设施即代码、不可变镜像标签、镜像仓库和基于这些 SLI 门控的金丝雀 CD，以及扩展/收缩迁移。最后是加固，以及针对 Redis 和 Kafka 故障的演练，因为 broker 宕机仍未测试。",
      },
      followUps: [
        { en: "How would you restore Redis seat counters after data loss?", zh: "Redis 数据丢失后你会如何恢复座位计数器？" },
        { en: "What would you scale on instead of CPU?", zh: "你会用什么替代 CPU 作为扩缩容依据？" },
      ],
      refs: ["m16.ci-yml", "m16.k8s-deployment"],
    },
    {
      id: "q.m16.interview-incident", category: "troubleshooting", difficulty: "l4", format: "open", lessonId: "m16-incidents-postmortems-adr",
      prompt: { en: "Interview (behavioural): \"Tell me about a time you found a serious reliability problem.\"", zh: "面试（行为题）：“讲一次你发现严重可靠性问题的经历。”" },
      hints: [{ en: "STAR, with a real lab finding — never invent production impact.", zh: "STAR 结构，用真实的实验室发现——绝不编造生产影响。" }],
      explanation: { en: "Use a real, verifiable case: e.g. the crash-after-commit window, with reproduction, evidence, fix and regression test.", zh: "使用真实可验证的案例：例如提交后崩溃窗口，包含复现、证据、修复和回归测试。" },
      rubric: [
        { en: "Situation framed honestly: capstone lab, no production users", zh: "诚实交代情境：毕业项目实验室，没有生产用户" },
        { en: "A concrete risk window (e.g. DB committed but Kafka offset not acknowledged → duplicate effect)", zh: "具体的风险窗口（例如数据库已提交但 Kafka 位点未确认 → 重复效果）" },
        { en: "Reproduction: fault hook + simulated halt in tests; real halt(137) in lab E05/E06", zh: "复现：测试中的故障钩子 + 模拟终止；实验 E05/E06 中的真实 halt(137)" },
        { en: "Fix: inbox in the same transaction, ack after commit; regression tests named after the window", zh: "修复：inbox 与业务在同一事务中、提交后再确认；以窗口命名的回归测试" },
        { en: "Result + learning, with limits stated", zh: "结果 + 收获，并说明局限" },
      ],
      commonMistakes: [
        { en: "Inventing user impact or production numbers", zh: "编造用户影响或生产数字" },
        { en: "Describing the technology without your own decisions", zh: "只描述技术，不讲自己的决策" },
      ],
      modelAnswer: {
        en: "\"In my capstone there were no production users, so this is a lab finding. The notification consumer commits to PostgreSQL and then acknowledges the Kafka offset. If the process dies between those two steps, Kafka redelivers and the effect could happen twice. I reproduced it on purpose: a fault hook right after the commit calls a halter — Runtime.halt in the lab, a simulated Error in unit tests — then I restarted the consumer. The fix is an inbox table written in the same transaction as the effects, so the redelivery is detected as a duplicate. The regression test asserts one inbox row, one intent and one counted duplicate, and the lab run with a real exit 137 confirmed it. What I learned is to look for the window between two durable steps, and to say clearly that we have at-least-once delivery with idempotent effects, not exactly-once.\"",
        zh: "我的毕业项目没有生产用户，所以这是实验室发现。通知消费者先提交到 PostgreSQL，再确认 Kafka 位点。如果进程在两步之间死掉，Kafka 会重新投递，效果可能发生两次。我有意复现了它：在提交之后的故障钩子调用 halter——实验室中是 Runtime.halt，单元测试中是模拟的 Error——然后重启消费者。修复是让 inbox 表与业务效果在同一事务中写入，于是重新投递被识别为重复。回归测试断言一条 inbox、一条 intent、一次被计数的重复，使用真实退出码 137 的实验室运行也确认了这一点。收获是：要寻找两个持久化步骤之间的窗口，并明确说明我们是至少一次投递加幂等效果，而不是恰好一次。",
      },
      followUps: [
        { en: "What would have happened without the inbox?", zh: "如果没有 inbox 会发生什么？" },
        { en: "How did you know the fix works in a real crash, not only in a test?", zh: "你怎么知道修复在真实崩溃中有效，而不只是在测试中？" },
      ],
      testIds: ["KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect"],
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m16.sli-slo-sla", topic: "deployment", front: { en: "SLI vs SLO vs SLA?", zh: "SLI、SLO、SLA 的区别？" }, back: { en: "SLI = measurement; SLO = internal target over a window; SLA = external contract with consequences.", zh: "SLI = 测量；SLO = 窗口内的内部目标；SLA = 带后果的外部合同。" } },
    { id: "fc.m16.error-budget", topic: "deployment", front: { en: "What is an error budget?", zh: "什么是错误预算？" }, back: { en: "1 − SLO over the window (99.9 % / 30 days ≈ 43.2 min). Spend it on releases and risk; freeze when exhausted.", zh: "窗口内的 1 − SLO（99.9% / 30 天 ≈ 43.2 分钟）。用于发布和冒险；耗尽时冻结变更。" } },
    { id: "fc.m16.fail-closed", topic: "deployment", front: { en: "Why does admission fail closed when Redis is down?", zh: "为什么 Redis 宕机时准入关闭式失败？" }, back: { en: "Admitting without the atomic counter could oversell; a 503 UNKNOWN is safe and recoverable via the status endpoint.", zh: "没有原子计数器就准入可能超卖；503 UNKNOWN 是安全的，可通过状态接口恢复。" }, ref: "core.reg-admit" },
    { id: "fc.m16.timeout-budget", topic: "deployment", front: { en: "What is a timeout budget?", zh: "什么是超时预算？" }, back: { en: "Inner timeouts shorter than outer ones, so each layer can answer before its caller gives up (Redis 2 s < browser 20 s).", zh: "内层超时短于外层，使每一层都能在调用方放弃前给出答复（Redis 2 秒 < 浏览器 20 秒）。" }, ref: "m16.redis-timeouts" },
    { id: "fc.m16.readiness-liveness", topic: "deployment", front: { en: "Readiness vs liveness probe?", zh: "就绪探针与存活探针的区别？" }, back: { en: "Liveness failure restarts the container; readiness failure only removes it from traffic. Do not put flaky dependencies in liveness.", zh: "存活失败会重启容器；就绪失败只会把它从流量中摘除。不要把不稳定的依赖放进存活检查。" }, ref: "m16.k8s-deployment" },
    { id: "fc.m16.expand-contract", topic: "database", front: { en: "Expand/contract migration?", zh: "扩展/收缩迁移？" }, back: { en: "Add compatible structures first, migrate code and data, and only then add constraints or drop old structures — every step works with old and new code.", zh: "先新增兼容结构，迁移代码和数据，最后才加约束或删除旧结构——每一步都兼容新旧代码。" } },
    { id: "fc.m16.ci-state", topic: "deployment", front: { en: "What is the true CI/CD state of this repo?", zh: "本仓库真实的 CI/CD 状态？" }, back: { en: "CI workflow (test + build, Docker build-only for two images) exists but was not executed on GitHub per the docs; no CD; no AWS infrastructure.", zh: "存在 CI 工作流（测试 + 构建，两个镜像只做 Docker 构建），但据文档未在 GitHub 执行；没有 CD；没有 AWS 基础设施。" }, ref: "m16.ci-yml" },
    { id: "fc.m16.blameless", topic: "deployment", front: { en: "What makes a postmortem blameless?", zh: "什么让复盘成为无责复盘？" }, back: { en: "It explains why decisions seemed reasonable, fixes the system instead of the person, and assigns owned, dated actions.", zh: "它解释为什么当时的决定看起来合理，修复系统而非指责个人，并分配有负责人和日期的行动项。" } },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m16-slo", en: "SLO (Service Level Objective)", zh: "服务水平目标（SLO）", definition: { en: "An internal target for a service level indicator over a time window.", zh: "某个服务水平指标在一个时间窗口内的内部目标。" }, projectExample: { en: "None defined; proposed: 99.9 % non-5xx joins over 30 days (hypothetical).", zh: "未定义；建议：30 天内 99.9% 的报名非 5xx（假设）。" }, lessonIds: ["m16-sli-slo-capacity"] },
    { id: "g.m16-error-budget", en: "Error budget", zh: "错误预算", definition: { en: "The amount of unreliability an SLO permits; used to balance releases against reliability.", zh: "SLO 允许的不可靠程度；用于在发布与可靠性之间取得平衡。" }, projectExample: { en: "99.9 % over 30 days ≈ 43.2 minutes.", zh: "30 天 99.9% ≈ 43.2 分钟。" }, lessonIds: ["m16-sli-slo-capacity"] },
    { id: "g.m16-timeout-budget", en: "Timeout budget", zh: "超时预算", definition: { en: "Allocating time limits so inner calls always time out before outer callers do.", zh: "分配时间限制，使内层调用总在外层调用方之前超时。" }, projectExample: { en: "Redis command 2 s, L2 read 300 ms, frontend 20 s.", zh: "Redis 命令 2 秒、L2 读取 300 毫秒、前端 20 秒。" }, lessonIds: ["m16-timeouts-isolation-degradation"] },
    { id: "g.m16-fail-closed", en: "Fail closed / fail open", zh: "关闭式失败 / 开放式失败", definition: { en: "On dependency failure, refuse the operation (closed) or continue with a degraded answer (open).", zh: "依赖故障时，拒绝操作（关闭）或以降级答复继续（开放）。" }, projectExample: { en: "Admission fails closed (503); event reads fail open to PostgreSQL through a bulkhead.", zh: "准入关闭式失败（503）；活动读取经舱壁开放式降级到 PostgreSQL。" }, lessonIds: ["m16-timeouts-isolation-degradation"] },
    { id: "g.m16-probe", en: "Liveness / readiness / startup probe", zh: "存活 / 就绪 / 启动探针", definition: { en: "Kubernetes health checks: restart if not alive, route traffic only when ready, delay other probes until started.", zh: "Kubernetes 健康检查：不存活则重启，就绪才导入流量，启动完成前推迟其他探针。" }, projectExample: { en: "`/actuator/health/liveness` and `/actuator/health/readiness` in `activity-deployment.yaml`.", zh: "`activity-deployment.yaml` 中的 `/actuator/health/liveness` 和 `/actuator/health/readiness`。" }, lessonIds: ["m16-cicd-docker-k8s"] },
    { id: "g.m16-ci-cd", en: "CI / CD", zh: "持续集成 / 持续交付", definition: { en: "CI builds and tests every change automatically; CD automatically releases built artefacts to environments.", zh: "CI 自动构建并测试每次变更；CD 自动把构建产物发布到各环境。" }, projectExample: { en: "CI workflow exists (not yet run on GitHub); no CD.", zh: "存在 CI 工作流（尚未在 GitHub 运行）；没有 CD。" }, lessonIds: ["m16-cicd-docker-k8s"] },
    { id: "g.m16-expand-contract", en: "Expand/contract migration", zh: "扩展/收缩迁移", definition: { en: "A schema change split into backward-compatible steps so old and new code can run together.", zh: "把 schema 变更拆成向后兼容的步骤，让新旧代码能同时运行。" }, projectExample: { en: "V3 is a clean expand step; V2 combines expand and contract.", zh: "V3 是干净的扩展步骤；V2 把扩展与收缩合在一起。" }, lessonIds: ["m16-rollouts-migrations"] },
    { id: "g.m16-canary", en: "Canary release", zh: "金丝雀发布", definition: { en: "Releasing to a small share of traffic first and promoting only if SLIs stay healthy.", zh: "先发布给一小部分流量，只有 SLI 保持健康时才推广。" }, projectExample: { en: "Hypothetical here: no traffic splitting exists.", zh: "这里是假设：不存在流量切分。" }, lessonIds: ["m16-rollouts-migrations"] },
    { id: "g.m16-postmortem", en: "Blameless postmortem", zh: "无责复盘", definition: { en: "A written analysis of an incident focused on system causes and owned follow-up actions, not on blame.", zh: "关注系统原因和有负责人的后续行动、而非指责的书面事故分析。" }, projectExample: { en: "Case-study structure in `docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md`.", zh: "`docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md` 中的案例研究结构。" }, lessonIds: ["m16-incidents-postmortems-adr"] },
    { id: "g.m16-adr", en: "ADR (Architecture Decision Record)", zh: "架构决策记录（ADR）", definition: { en: "A short document recording a decision, its context, alternatives, consequences and evidence.", zh: "记录一项决策及其背景、备选方案、后果和证据的简短文档。" }, projectExample: { en: "D1–D18 in `docs/engineering-decisions.md`; ADR-1…10 in the event-driven design.", zh: "`docs/engineering-decisions.md` 中的 D1–D18；事件驱动设计中的 ADR-1…10。" }, lessonIds: ["m16-incidents-postmortems-adr"] },
  ],
}

export default bundle
