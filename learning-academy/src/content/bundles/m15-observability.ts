import type { ContentBundle } from "../schema"

/**
 * Module 15 — Observability and Performance.
 * Micrometer meters, Prometheus scraping and alert rules, PromQL taken from the real Grafana dashboards,
 * percentiles, throughput vs concurrency, lag metrics, dashboards and the limits of laptop benchmarks.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m15-metrics-logs-traces
    {
      id: "m15-metrics-logs-traces",
      moduleId: "m15",
      order: 10,
      title: { en: "Metrics, logs and traces: what this project has, and what it does not", zh: "指标、日志与链路追踪：本项目有什么、没有什么" },
      depth: "concept",
      estMinutes: 30,
      prereqs: ["m00-architecture-tour"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "During a flash sale a user says \"I pressed Join and nothing happened\". Was the admission rejected (FULL)? Did Redis time out (503 UNKNOWN)? Is the consumer behind so the registration is still QUEUED? Is the Kafka notification pipeline stuck? Without telemetry the only answer is \"let me check the database by hand\". Which signal answers which question?",
        zh: "抢票高峰时，用户说“我点了 Join，什么都没发生”。是准入被拒（FULL）？Redis 超时（503 UNKNOWN）？消费者积压导致报名仍是 QUEUED？还是 Kafka 通知管道卡住了？没有遥测数据，唯一的回答就是“我手动查一下数据库”。哪种信号回答哪种问题？",
      },
      solution: {
        en: "**Metrics** are numbers aggregated over time — cheap, always on, good for *\"how many / how fast / how far behind\"*. Code records them with **Micrometer** (`Counter`, `Gauge`, `Timer`); Spring Boot Actuator exposes them at `/actuator/prometheus` (both activity-service and notification-service include `health, prometheus` in `management.endpoints.web.exposure`); **Prometheus** scrapes them; **Grafana** draws them. Example: `groupevent_admission_total{outcome=\"full\"}` answers \"how many joins were rejected as FULL\".\n\n**Logs** are individual events with context — good for *\"what exactly happened to this one request\"*. The project uses SLF4J/Logback; Grafana's dashboard 04 even plots `logback_events_total` by level. Two privacy rules are enforced in code: metric tags are fixed words (\"never ids or subjects\", in `EventRegistrationService.Meters`), and `GroupEventRegistrationRecoveryTests#logsNeverContainTheRawSubjectOrExceptionText` checks that logs never contain the raw user subject.\n\n**Traces** follow one request across services (span per hop, shared trace id). **This project has no distributed tracing**: there is no Micrometer Tracing or OpenTelemetry dependency. The domain event envelope has a `correlationId` taken from the MDC key `correlationId` (`DomainOutboxRecorder`), but no code in the services puts a value into the MDC, so in practice each event gets a fresh random UUID. That is a **future improvement**, not a capability to claim.\n\n**Cardinality.** Every distinct label combination is a separate time series in Prometheus. `ReadCacheMetrics` documents the rule: labels are only `resource, layer, outcome, source, scope, reason, op, stage` — \"never an event id, a user, a URL or a run id\". A per-user label would create one series per user and exhaust Prometheus memory.\n\n**Unknown is not zero.** `GroupEventStreamMetrics` reports `NaN` before its first successful Redis read, and the perf-lab reports `null`/\"not measured\" — a missing number must never be drawn as a healthy 0.",
        zh: "**指标（metrics）**是随时间聚合的数字——成本低、一直开启，适合回答*“多少 / 多快 / 落后多少”*。代码用 **Micrometer**（`Counter`、`Gauge`、`Timer`）记录；Spring Boot Actuator 在 `/actuator/prometheus` 暴露（activity-service 和 notification-service 的 `management.endpoints.web.exposure` 都包含 `health, prometheus`）；**Prometheus** 抓取；**Grafana** 绘图。例如 `groupevent_admission_total{outcome=\"full\"}` 回答“有多少报名因满员被拒”。\n\n**日志（logs）**是带上下文的单个事件——适合回答*“这一个请求到底发生了什么”*。项目使用 SLF4J/Logback；Grafana 仪表盘 04 甚至按级别绘制 `logback_events_total`。代码中执行了两条隐私规则：指标标签只用固定词（`EventRegistrationService.Meters` 中写明“绝不用 id 或 subject”），`GroupEventRegistrationRecoveryTests#logsNeverContainTheRawSubjectOrExceptionText` 检查日志绝不包含原始用户 subject。\n\n**链路追踪（traces）**跨服务跟踪一个请求（每跳一个 span，共享 trace id）。**本项目没有分布式链路追踪**：没有 Micrometer Tracing 或 OpenTelemetry 依赖。领域事件信封里有一个来自 MDC 键 `correlationId` 的 `correlationId`（`DomainOutboxRecorder`），但服务中没有任何代码往 MDC 里放值，所以实际上每个事件都得到一个新的随机 UUID。这是**未来改进项**，不能当作已有能力宣称。\n\n**基数（cardinality）。** 每个不同的标签组合在 Prometheus 中都是一条独立的时间序列。`ReadCacheMetrics` 写明了规则：标签只有 `resource, layer, outcome, source, scope, reason, op, stage`——“绝不用活动 id、用户、URL 或运行 id”。按用户打标签会为每个用户创建一条序列，耗尽 Prometheus 内存。\n\n**未知不是零。** `GroupEventStreamMetrics` 在第一次成功读取 Redis 之前报告 `NaN`，perf-lab 报告 `null`/“未测量”——缺失的数字绝不能画成健康的 0。",
      },
      sourceRefs: [
        { ref: "m15.registration-meters", note: { en: "The `Meters` record builds counters from fixed tag names and values — the code-level guard against high cardinality.", zh: "`Meters` record 用固定的标签名和值构建计数器——在代码层面防止高基数。" } },
        { ref: "m15.read-cache-metrics", note: { en: "The Javadoc lists the only allowed label keys and shows the Prometheus naming rule (dots → underscores, `_total` on counters).", zh: "Javadoc 列出了唯一允许的标签键，并说明了 Prometheus 命名规则（点 → 下划线，计数器加 `_total`）。" } },
        { ref: "m15.correlation-id", note: { en: "The correlation id comes from the MDC when present, otherwise a new UUID. No filter populates the MDC today, so this is not end-to-end tracing.", zh: "correlation id 存在时取自 MDC，否则生成新 UUID。目前没有过滤器填充 MDC，所以这不是端到端追踪。" } },
      ],
      recall: [
        { prompt: { en: "Which signal would you use to answer \"how many joins were rejected as FULL in the last 5 minutes\", and why not logs?", zh: "回答“过去 5 分钟有多少报名因满员被拒”用哪种信号？为什么不用日志？" }, answer: { en: "A metric: `sum(increase(groupevent_admission_total{outcome=\"full\"}[5m]))`. Logs would require scanning and counting individual lines; metrics are pre-aggregated and cheap.", zh: "用指标：`sum(increase(groupevent_admission_total{outcome=\"full\"}[5m]))`。日志需要逐行扫描计数；指标是预聚合的，成本低。" } },
        { prompt: { en: "Does the project have distributed tracing?", zh: "项目有分布式链路追踪吗？" }, answer: { en: "No. There is no tracing library; the envelope's correlationId is effectively a per-event UUID because nothing fills the MDC.", zh: "没有。没有追踪库；由于没有东西填充 MDC，信封中的 correlationId 实际上是每个事件一个 UUID。" } },
      ],
      quizIds: ["q.m15.cardinality", "q.m15.tracing-truth"],
      summary: {
        keyPoints: [
          { en: "Metrics = aggregated, cheap, \"how many/how fast\"; logs = per-event detail; traces = one request across services.", zh: "指标 = 聚合、便宜、“多少/多快”；日志 = 单事件细节；链路追踪 = 跨服务的一个请求。" },
          { en: "Micrometer → `/actuator/prometheus` → Prometheus → Grafana.", zh: "Micrometer → `/actuator/prometheus` → Prometheus → Grafana。" },
          { en: "Bounded labels only; never ids or subjects in tags or logs.", zh: "只用有界标签；标签和日志中绝不出现 id 或 subject。" },
          { en: "No distributed tracing yet — state it as a future improvement.", zh: "目前没有分布式链路追踪——把它说成未来改进项。" },
        ],
        misconceptions: [
          { en: "\"correlationId means we have tracing.\" — It is not propagated from requests and no tracer exists.", zh: "“有 correlationId 就等于有链路追踪。”——它没有从请求传播，也没有 tracer。" },
          { en: "\"A gauge that cannot be read should show 0.\" — It should be unknown (NaN), never a fake healthy value.", zh: "“读不到的 gauge 应显示 0。”——应显示未知（NaN），绝不能伪装成健康值。" },
        ],
      },
      glossary: ["g.m15-cardinality", "g.m15-micrometer"],
    },

    // ------------------------------------------------------------------ m15-micrometer-prometheus-promql (core)
    {
      id: "m15-micrometer-prometheus-promql",
      moduleId: "m15",
      order: 20,
      title: { en: "Micrometer meters, Prometheus scraping and PromQL from the real dashboards", zh: "Micrometer 指标、Prometheus 抓取与真实仪表盘中的 PromQL" },
      depth: "core",
      estMinutes: 75,
      prereqs: ["m15-metrics-logs-traces"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "You need four numbers on a screen during a load test: **admissions per second by outcome**, **p95 join latency**, **how many stream entries are not yet processed**, and **the infrastructure error rate**. Each needs a different meter type and a different query. Choose the wrong type (a gauge for a count) or the wrong query (an average of p95s) and the screen lies exactly when you need it.",
        zh: "压测时屏幕上需要四个数字：**按结果分类的每秒准入数**、**报名 p95 延迟**、**尚未处理的 Stream 消息数**、**基础设施错误率**。每个都需要不同的指标类型和不同的查询。选错类型（用 gauge 计数）或查询写错（对多个 p95 求平均），屏幕恰恰会在你最需要时撒谎。",
      },
      prerequisiteKnowledge: {
        en: "What a time series is (a metric name + labels + timestamped values). The difference between a monotonic count and a current value. Previous lesson on signals and cardinality.",
        zh: "什么是时间序列（指标名 + 标签 + 带时间戳的值）。单调累计值与当前值的区别。上一课关于信号和基数的内容。",
      },
      naive: {
        explanation: {
          en: "Three typical mistakes: (1) export the number of admissions as a gauge that the code sets — it resets on restart and Prometheus cannot compute a rate over resets; (2) compute latency percentiles per instance in the client and then average them in Grafana; (3) tag a counter with the event id so you can \"drill down\".",
          zh: "三个典型错误：(1) 把准入数导出为代码设置的 gauge——重启时归零，Prometheus 无法跨重启计算速率；(2) 在每个实例客户端计算延迟百分位，然后在 Grafana 里求平均；(3) 给计数器打上活动 id 标签以便“下钻”。",
        },
        code: {
          lang: "promql",
          generic: true,
          caption: { en: "Wrong: averaging per-instance p95 values", zh: "错误：对各实例的 p95 求平均" },
          code: `# NOT a project query — mathematically meaningless
avg(http_server_requests_seconds{quantile="0.95"})
# Instance A: 100 req at p95 20 ms. Instance B: 1 req at p95 900 ms.
# The "average p95" is 460 ms and describes nobody.`,
        },
      },
      failure: {
        explanation: {
          en: "Percentiles do not compose: the p95 of the union is not the mean of the p95s. A gauge-as-counter drops to zero on a pod restart and `rate()` cannot repair it. An `eventId` label creates one series per event per outcome — thousands of series that Prometheus must keep in memory, and dashboards that time out.",
          zh: "百分位不可组合：并集的 p95 不等于各 p95 的平均值。用 gauge 当计数器，在 Pod 重启时会降为零，`rate()` 无法修复。`eventId` 标签会为每个活动、每种结果各建一条序列——成千上万条序列都要保存在 Prometheus 内存中，仪表盘也会超时。",
        },
      },
      solution: {
        en: "**Pick the meter by the question.**\n\n| Meter | Meaning | Project example | Prometheus series |\n|---|---|---|---|\n| `Counter` | monotonic count, only goes up | `groupevent.admission{outcome}`, `otc.consumer.events{outcome}`, `groupevent.fulfillment.reclaimed` | `…_total` |\n| `Gauge` | current value sampled at scrape | `groupevent.stream.lag`, `groupevent.stream.pending`, `otc.events.outbox.rows`, `otc.cache.rebuild.inflight`, `groupevent.perf.fault{mode}` | name as is |\n| `Timer` | count, total time, max, and (with `publishPercentileHistogram()`) histogram buckets | `groupevent.admission` (the Redis call), `groupevent.registration.latency`, `otc.consumer.processing.duration`, `otc.cache.read.duration` | `…_seconds_count`, `_sum`, `_max`, `_bucket{le}` |\n\nNote that `groupevent.admission` is **both** a counter (tag `outcome`) and a timer: Prometheus keeps them apart by suffix — `groupevent_admission_total` vs `groupevent_admission_seconds_bucket`. The scrape test checks both strings. `DistributionSummary` is not used in these services.\n\n**Histograms, not client percentiles.** Timers publish cumulative buckets; `application.yaml` enables them (`percentiles-histogram`) and bounds them (`minimum-expected-value: 1ms`, `maximum-expected-value: 30s`) so the bucket count stays small. Buckets from many instances can be **summed** and the quantile computed afterwards — that is what makes them aggregatable.\n\n**Prometheus pulls.** `deploy/perf-lab/prometheus/prometheus.yml` scrapes activity-service every 5 s at `/actuator/prometheus`, discovering every replica through `dns_sd_configs` (one A record per container → one target with its own `instance` label), plus postgres-exporter, redis-exporter, kafka-exporter, Kafka Connect (JMX exporter) and notification-service.\n\n**PromQL you will see in every dashboard (real queries):**\n\n- `rate(counter[w])` — per-second average increase over window `w`, reset-safe: `sum by (outcome) (rate(groupevent_admission_total[$__rate_interval]))` (dashboard 01, *Admission outcomes per second*).\n- `increase(counter[w])` — total increase over the window (≈ rate × window): `sum(increase(groupevent_fulfillment_dead_lettered_total[$__range]))` (*Dead-lettered (range)*).\n- `sum by (label)` — aggregate across instances, keep only the labels you name.\n- `histogram_quantile(q, sum by (le) (rate(x_bucket[w])))` — **keep `le`** in the `by` clause, sum buckets across instances first, then estimate: `histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{application=\"activity-service\",method=\"POST\",uri=~\"/api/group-events/.*/registrations\"}[$__rate_interval])))` (dashboard 02, *Join latency percentiles*).\n- Mean from a timer: `rate(…_sum[w]) / clamp_min(rate(…_count[w]), 1e-9)` — `clamp_min` avoids division by zero (dashboard 01, *Mean registration latency*).\n- Ratios: `100 * 5xx / clamp_min(total, 1e-9)` (*Infrastructure error rate (range)*).\n- `X or (max(up{…}) * 0)` — show 0 instead of \"No data\" when the series does not exist yet but the target is up.\n- `$__rate_interval` and `$__range` are Grafana variables (a safe rate window; the selected time range).\n\n**Alert rules** (`deploy/event-driven/prometheus/alerts.yml`) are PromQL with a `for:` duration, e.g. `sum by (consumergroup, topic) (kafka_consumergroup_lag_sum{…}) > 1000` for `2m`, or `histogram_quantile(0.95, …otc_cdc_latency_commit_to_fence_seconds_bucket…) > 1` for `5m`. The file states: **\"THESE THRESHOLDS ARE LAB DEFAULTS FOR A DEVELOPER LAPTOP, NOT PRODUCTION SLOs.\"**",
        zh: "**根据问题选择指标类型。**\n\n| 指标 | 含义 | 项目示例 | Prometheus 序列 |\n|---|---|---|---|\n| `Counter` | 单调累计，只增不减 | `groupevent.admission{outcome}`、`otc.consumer.events{outcome}`、`groupevent.fulfillment.reclaimed` | `…_total` |\n| `Gauge` | 抓取时采样的当前值 | `groupevent.stream.lag`、`groupevent.stream.pending`、`otc.events.outbox.rows`、`otc.cache.rebuild.inflight`、`groupevent.perf.fault{mode}` | 原名 |\n| `Timer` | 次数、总时长、最大值，以及（开启 `publishPercentileHistogram()` 后的）直方图桶 | `groupevent.admission`（Redis 调用）、`groupevent.registration.latency`、`otc.consumer.processing.duration`、`otc.cache.read.duration` | `…_seconds_count`、`_sum`、`_max`、`_bucket{le}` |\n\n注意 `groupevent.admission` **同时**是计数器（标签 `outcome`）和计时器：Prometheus 用后缀区分——`groupevent_admission_total` 与 `groupevent_admission_seconds_bucket`。抓取测试检查了这两个字符串。这些服务中没有使用 `DistributionSummary`。\n\n**用直方图，而不是客户端百分位。** Timer 发布累计桶；`application.yaml` 启用它们（`percentiles-histogram`）并限定范围（`minimum-expected-value: 1ms`、`maximum-expected-value: 30s`），让桶数量保持较少。多个实例的桶可以先**求和**再计算分位数——这正是它们可聚合的原因。\n\n**Prometheus 是拉模式。** `deploy/perf-lab/prometheus/prometheus.yml` 每 5 秒在 `/actuator/prometheus` 抓取 activity-service，通过 `dns_sd_configs` 发现每个副本（每个容器一条 A 记录 → 一个带自己 `instance` 标签的目标），另外还抓取 postgres-exporter、redis-exporter、kafka-exporter、Kafka Connect（JMX exporter）和 notification-service。\n\n**每个仪表盘都会出现的 PromQL（真实查询）：**\n\n- `rate(counter[w])`——窗口 `w` 内每秒平均增量，能处理重置：`sum by (outcome) (rate(groupevent_admission_total[$__rate_interval]))`（仪表盘 01，*Admission outcomes per second*）。\n- `increase(counter[w])`——窗口内的总增量（≈ rate × 窗口）：`sum(increase(groupevent_fulfillment_dead_lettered_total[$__range]))`（*Dead-lettered (range)*）。\n- `sum by (label)`——跨实例聚合，只保留指定的标签。\n- `histogram_quantile(q, sum by (le) (rate(x_bucket[w])))`——`by` 子句中**必须保留 `le`**，先跨实例对桶求和，再估算：`histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{application=\"activity-service\",method=\"POST\",uri=~\"/api/group-events/.*/registrations\"}[$__rate_interval])))`（仪表盘 02，*Join latency percentiles*）。\n- Timer 的均值：`rate(…_sum[w]) / clamp_min(rate(…_count[w]), 1e-9)`——`clamp_min` 防止除以零（仪表盘 01，*Mean registration latency*）。\n- 比率：`100 * 5xx / clamp_min(total, 1e-9)`（*Infrastructure error rate (range)*）。\n- `X or (max(up{…}) * 0)`——序列尚不存在但目标在线时显示 0，而不是“No data”。\n- `$__rate_interval` 和 `$__range` 是 Grafana 变量（安全的速率窗口；所选时间范围）。\n\n**告警规则**（`deploy/event-driven/prometheus/alerts.yml`）是带 `for:` 持续时间的 PromQL，例如 `sum by (consumergroup, topic) (kafka_consumergroup_lag_sum{…}) > 1000` 持续 `2m`，或 `histogram_quantile(0.95, …otc_cdc_latency_commit_to_fence_seconds_bucket…) > 1` 持续 `5m`。文件明确写着：**“这些阈值是开发者笔记本上的实验室默认值，不是生产 SLO。”**",
      },
      solutionMermaid: `flowchart LR
  C[Counter groupevent.admission outcome=full] --> A["/actuator/prometheus"]
  T[Timer groupevent.admission + histogram] --> A
  G[Gauge groupevent.stream.lag] --> A
  A -->|scrape every 5 s, dns_sd per replica| P[(Prometheus TSDB)]
  P -->|rate / increase / histogram_quantile| GF[Grafana panels]
  P -->|alerts.yml rules, for: 2m| AL[ALERTS series]
  AL --> GF`,
      sourceRefs: [
        {
          ref: "m15.registration-meters",
          note: { en: "One counter family (`groupevent.admission` with tag `outcome`), one timer with `publishPercentileHistogram()` under the same name, and a compensation counter with tags `result` and `path`. All tag values are fixed words.", zh: "一个计数器族（带 `outcome` 标签的 `groupevent.admission`）、一个同名并开启 `publishPercentileHistogram()` 的计时器，以及带 `result` 和 `path` 标签的补偿计数器。所有标签值都是固定词。" },
          io: { sideEffects: { en: "Registers meters in the `MeterRegistry` at construction.", zh: "在构造时向 `MeterRegistry` 注册指标。" } },
        },
        {
          ref: "m15.admission-timer-use",
          note: { en: "`Timer.Sample` around the admission call; `stop` in `finally`, so failed (503) attempts are timed too. The outcome counter is incremented after the call.", zh: "在准入调用外包裹 `Timer.Sample`；在 `finally` 中 `stop`，所以失败（503）的尝试也会计时。结果计数器在调用后递增。" },
        },
        {
          ref: "m15.consumer-metrics",
          note: { en: "notification-service: an `EnumMap` of counters per outcome (processed, duplicate, failed, dlt, invalid), effect counters, two timers with histograms, and an inbox-rows gauge backed by an `AtomicLong`.", zh: "notification-service：按结果（processed、duplicate、failed、dlt、invalid）的计数器 `EnumMap`、业务效果计数器、两个带直方图的计时器，以及一个基于 `AtomicLong` 的 inbox 行数 gauge。" },
        },
        {
          ref: "m15.stream-metrics",
          note: { en: "Gauges with a callback. The lag comes from a read-only Lua script over `XINFO GROUPS`; values start as `NaN` (unknown) and are cached for 1 s so scrapes never add per-request Redis load.", zh: "带回调的 gauge。lag 来自一个对 `XINFO GROUPS` 只读的 Lua 脚本；值初始为 `NaN`（未知），并缓存 1 秒，因此抓取不会给每个请求增加 Redis 负载。" },
          io: { failure: { en: "A failed Redis read keeps the previous value (logged at debug) — the gauge can therefore be stale during a Redis outage.", zh: "Redis 读取失败时保留上一个值（以 debug 级别记录）——因此 Redis 故障期间 gauge 可能是过期的。" } },
        },
        {
          ref: "m15.stream-refresh",
          note: { en: "A synchronized refresh at most once per second, using an injectable `LongSupplier nanoTime` — which is what lets the test control time.", zh: "每秒最多一次的同步刷新，使用可注入的 `LongSupplier nanoTime`——正是这一点让测试能控制时间。" },
        },
        {
          ref: "m15.activity-management-yaml",
          note: { en: "Exposes `health` and `prometheus`, adds the common tag `application`, and turns on histogram buckets for HTTP requests and the two business timers with a 1 ms – 30 s range.", zh: "暴露 `health` 和 `prometheus`，添加公共标签 `application`，并为 HTTP 请求和两个业务计时器开启 1 毫秒 – 30 秒范围的直方图桶。" },
        },
        {
          ref: "m15.prometheus-yml",
          note: { en: "Pull configuration: 5 s scrapes for the services and exporters, DNS service discovery for activity-service replicas, and `rule_files` for the event-driven alert rules.", zh: "拉取配置：服务和 exporter 每 5 秒抓取一次，activity-service 副本使用 DNS 服务发现，`rule_files` 加载事件驱动告警规则。" },
        },
        {
          ref: "m15.alert-cache-latency",
          note: { en: "An SLO-shaped alert: p95 of a histogram over 5 minutes, sustained for 5 minutes. The annotation stresses it measures invalidation freshness, not API latency, and that clocks are not skew-corrected.", zh: "一个 SLO 形态的告警：直方图 5 分钟窗口的 p95，持续 5 分钟。注释强调它衡量的是失效的新鲜度，而不是 API 延迟，并且时钟未做偏差校正。" },
        },
      ],
      extraCode: [
        {
          lang: "promql",
          caption: { en: "Real queries from deploy/perf-lab/grafana/dashboards (01, 02, 03)", zh: "来自 deploy/perf-lab/grafana/dashboards（01、02、03）的真实查询" },
          code: `# 01 Admission outcomes per second (application-wide)
sum by (outcome) (rate(groupevent_admission_total[$__rate_interval]))

# 02 Join p95 latency (range): increase over the whole range, then quantile
histogram_quantile(0.95, sum by (le) (increase(http_server_requests_seconds_bucket{application="activity-service",method="POST",uri=~"/api/group-events/.*/registrations"}[$__range])))

# 01 Mean registration latency
rate(groupevent_registration_latency_seconds_sum[$__rate_interval]) / clamp_min(rate(groupevent_registration_latency_seconds_count[$__rate_interval]), 1e-9)

# 03 Unread lag (stat)
max(groupevent_stream_lag)`,
        },
      ],
      testWalkthroughIds: ["wt.m15.prometheus-scrape", "GroupEventObservabilityTests#gaugeValuesAreCachedForAboutOneSecondAndRefreshedAfterwards", "GroupEventObservabilityTests#unknownIsNaNBeforeAnyReadAndAFailedReadKeepsThePreviousValue", "GroupEventObservabilityTests#admissionTimerRecordsEachJoinAttempt", "metrics.test.js#delta and latency quantiles from histogram differences"],
      tradeoffs: [
        { option: { en: "Server-side histograms (`publishPercentileHistogram`) — chosen", zh: "服务端直方图（`publishPercentileHistogram`）——本项目方案" }, pros: { en: "Aggregatable across instances; any quantile at query time.", zh: "可跨实例聚合；查询时可算任意分位数。" }, cons: { en: "Quantiles are bucket-interpolated estimates; more series per timer; the top bucket (30 s) caps what you can see.", zh: "分位数是桶内插值的估计；每个计时器序列更多；最高桶（30 秒）限制可见范围。" } },
        { option: { en: "Client-side percentiles (`publishPercentiles(0.95)`)", zh: "客户端百分位（`publishPercentiles(0.95)`）" }, pros: { en: "Exact per instance, few series.", zh: "每个实例精确，序列少。" }, cons: { en: "Cannot be aggregated across instances.", zh: "无法跨实例聚合。" } },
        { option: { en: "Pull (Prometheus scrape)", zh: "拉模式（Prometheus 抓取）" }, pros: { en: "`up` tells you a target is down; services need no push endpoint.", zh: "`up` 告诉你目标宕机；服务不需要推送端点。" }, cons: { en: "Short-lived jobs can finish between scrapes (in the lab, k6 remote-writes its results to Prometheus instead of being scraped).", zh: "短任务可能在两次抓取之间结束（实验室中 k6 通过 remote write 把结果写入 Prometheus，而不是被抓取）。" } },
      ],
      failureScenarios: [
        { stage: { en: "A replica is down", zh: "某个副本宕机" }, whatHappens: { en: "Its target shows `up == 0`; its series stop; `sum` silently covers fewer instances.", zh: "其目标显示 `up == 0`；序列停止；`sum` 悄悄只覆盖了更少的实例。" }, recovery: { en: "Watch `up` (dashboard 04 *Scrape targets*); alert rules use `absent()` for critical series.", zh: "监控 `up`（仪表盘 04 *Scrape targets*）；告警规则对关键序列使用 `absent()`。" } },
        { stage: { en: "Process restart", zh: "进程重启" }, whatHappens: { en: "Counters restart at 0.", zh: "计数器从 0 重新开始。" }, recovery: { en: "`rate()` / `increase()` detect resets; never subtract raw counter values across a restart.", zh: "`rate()` / `increase()` 能检测重置；不要跨重启直接相减计数器原值。" } },
        { stage: { en: "Redis unreachable while scraping stream gauges", zh: "抓取 Stream gauge 时 Redis 不可达" }, whatHappens: { en: "The gauge keeps its previous value — it may look fine while stale.", zh: "gauge 保留上一个值——看起来正常但其实已过期。" }, recovery: { en: "Cross-check with `redis_up` and the Redis exporter panels; NaN only before the first read.", zh: "与 `redis_up` 和 Redis exporter 面板交叉检查；只有首次读取前才是 NaN。" } },
        { stage: { en: "Latency beyond the top bucket", zh: "延迟超过最高桶" }, whatHappens: { en: "Quantiles saturate at 30 s.", zh: "分位数在 30 秒处饱和。" }, recovery: { en: "Read 30 s as \"at least 30 s\" (stated in LIMITATIONS.md); raise `maximum-expected-value` if needed.", zh: "把 30 秒理解为“至少 30 秒”（LIMITATIONS.md 中已说明）；必要时提高 `maximum-expected-value`。" } },
      ],
      recall: [
        { prompt: { en: "Why must `le` stay in `sum by (le)` inside `histogram_quantile`?", zh: "为什么 `histogram_quantile` 中的 `sum by (le)` 必须保留 `le`？" }, answer: { en: "`histogram_quantile` needs the bucket boundaries. Summing away `le` collapses all buckets into one number and the quantile cannot be computed.", zh: "`histogram_quantile` 需要桶边界。把 `le` 聚合掉会把所有桶压成一个数，无法计算分位数。" } },
        { prompt: { en: "When do you use `rate` and when `increase`?", zh: "什么时候用 `rate`，什么时候用 `increase`？" }, answer: { en: "`rate` for per-second speed (time series, RPS); `increase` for a total over a window (stat panels like \"Dead-lettered (range)\"). Both are reset-safe and only for counters.", zh: "`rate` 用于每秒速度（时间序列、RPS）；`increase` 用于窗口内总量（如“Dead-lettered (range)”统计面板）。两者都能处理重置，且只用于计数器。" } },
        { prompt: { en: "How can `groupevent.admission` be a counter and a timer at the same time?", zh: "`groupevent.admission` 怎么能同时是计数器和计时器？" }, answer: { en: "They are different meter types; the Prometheus registry exports `groupevent_admission_total{outcome}` for the counter and `groupevent_admission_seconds_*` for the timer.", zh: "它们是不同的指标类型；Prometheus 注册表把计数器导出为 `groupevent_admission_total{outcome}`，把计时器导出为 `groupevent_admission_seconds_*`。" } },
      ],
      quizIds: ["q.m15.meter-type", "q.m15.grafana-quantile", "q.m15.grafana-error-rate", "q.m15.rate-vs-increase", "q.m15.complete-quantile"],
      interviewIds: ["q.m15.interview-metrics"],
      spoken: {
        s30: "We instrument with Micrometer and scrape with Prometheus. Counters for outcomes like admitted, full and duplicate; gauges for current state like stream lag and outbox rows; timers with histogram buckets for latency. In Grafana we use rate for throughput and histogram_quantile over summed buckets for p95, never averages of percentiles.",
        s60: "Each question gets the right meter. How many joins were full is a counter with an outcome tag, so rate or increase on groupevent_admission_total. How far behind is the consumer is a gauge — groupevent_stream_lag reads XINFO GROUPS, cached for a second and NaN until the first read. Latency is a timer with publishPercentileHistogram, bounded from one millisecond to thirty seconds, so buckets from all replicas can be summed and histogram_quantile gives p95 or p99. Prometheus discovers every replica by DNS and scrapes every five seconds. Labels are fixed words only — never event ids or users — to keep cardinality bounded. The alert thresholds are explicitly lab defaults, not SLOs.",
        s120: "Let me walk through the stack. In the code, Micrometer meters: counters, gauges and timers. Counters are monotonic — admission outcomes, fulfillment results, dead letters — and in PromQL you always wrap them in rate for per-second speed or increase for a total over a window; both handle restarts. Gauges are current values: stream lag from XINFO GROUPS, pending entries, outbox rows, in-flight rebuilds. The stream gauges are lazy and cached for one second so a scrape never adds Redis load, and they're NaN before the first read so unknown never looks like zero. Timers publish histogram buckets; we bound them from one millisecond to thirty seconds. That matters because percentiles don't average: if you want p95 across replicas you sum the bucket rates by le and then call histogram_quantile. Prometheus pulls every five seconds; activity-service replicas are discovered through DNS so each container is its own target. There's a test that scrapes the actual actuator endpoint and asserts the metric names and bucket series exist, and that the lab fault gauge is absent when the lab is disabled. Alerts are PromQL with a for clause, like Kafka consumer lag above a thousand for two minutes; the file says plainly these are laptop defaults, not production SLOs. One limit: quantiles are estimates interpolated inside buckets, and anything above thirty seconds reads as thirty.",
      },
      summary: {
        keyPoints: [
          { en: "Counter = count (rate/increase), Gauge = current value, Timer = latency (+ histogram buckets).", zh: "Counter = 计数（rate/increase），Gauge = 当前值，Timer = 延迟（+ 直方图桶）。" },
          { en: "`histogram_quantile(q, sum by (le) (rate(x_bucket[w])))` — sum buckets first, keep `le`.", zh: "`histogram_quantile(q, sum by (le) (rate(x_bucket[w])))`——先对桶求和，保留 `le`。" },
          { en: "Never average percentiles; never tag with ids.", zh: "绝不对百分位求平均；绝不用 id 做标签。" },
          { en: "Prometheus pulls; DNS discovery makes every replica a target.", zh: "Prometheus 拉取；DNS 发现让每个副本都成为目标。" },
          { en: "Alert thresholds in this repo are lab defaults, not SLOs.", zh: "本仓库的告警阈值是实验室默认值，不是 SLO。" },
        ],
        misconceptions: [
          { en: "\"`rate()` works on gauges.\" — It is for counters; use `deriv`/`delta` or the gauge itself.", zh: "“`rate()` 适用于 gauge。”——它用于计数器；gauge 用 `deriv`/`delta` 或直接看值。" },
          { en: "\"histogram_quantile returns an observed value.\" — It interpolates inside a bucket: an estimate.", zh: "“histogram_quantile 返回的是观测值。”——它在桶内插值：是估计值。" },
        ],
      },
      glossary: ["g.m15-micrometer", "g.m15-histogram-quantile", "g.m15-rate-increase", "g.m15-cardinality"],
      experiments: ["S04"],
    },

    // ------------------------------------------------------------------ m15-percentiles-throughput
    {
      id: "m15-percentiles-throughput",
      moduleId: "m15",
      order: 30,
      title: { en: "p50/p95/p99, throughput, concurrency vs arrival rate, error rate, hit ratio and connection pools", zh: "p50/p95/p99、吞吐量、并发与到达率、错误率、命中率与连接池" },
      depth: "concept",
      estMinutes: 50,
      prereqs: ["m15-micrometer-prometheus-promql"],
      goals: ["capstone", "intermediate", "l4", "l5"],
      businessProblem: {
        en: "The lab's flash-crowd scenario S02 recorded admission p95 of **184.2 ms** with 200 simultaneous users, **1085.9 ms** with 500, and **2162.8 ms** with 1000 (plus three edge `502`s). Baseline S01, one request at a time, had p95 **10.3 ms**. Is the system \"slow\"? Which number would you put in a design review, and what would you say about it?",
        zh: "实验室的瞬时洪峰场景 S02 记录到：200 个并发用户时准入 p95 为 **184.2 ms**，500 个时 **1085.9 ms**，1000 个时 **2162.8 ms**（另有三个边缘 `502`）。基线 S01 一次一个请求，p95 为 **10.3 ms**。系统“慢”吗？设计评审时你会放哪个数字？又会怎么解释它？",
      },
      solution: {
        en: "**Percentiles.** p50 (median) = half the requests were faster. p95 = 95 % were at or below this value; p99 = 99 %. They describe the **tail** that averages hide. With 1000 requests, p99 is roughly the 10th-slowest. The perf-lab uses the **nearest-rank** method on observed samples: rank = ceil(p/100 × n), no interpolation (`stats.js`). Prometheus' `histogram_quantile` instead *interpolates inside a bucket* — an estimate. Always say which one you quote.\n\n**Throughput vs latency vs concurrency.** Throughput = completed requests per second (RPS). Latency = time per request. Concurrency = requests in flight. For a stable system, Little's Law ties them: *in-flight ≈ throughput × latency*. When concurrency rises faster than the system can serve, requests queue and latency grows while throughput flattens — exactly the S02 progression (avg throughput 1061 → 456 → 428.5 RPS; p95 184 → 1086 → 2163 ms).\n\n**Closed vs open load (concurrency vs arrival rate).** S02 is a *closed burst*: N requests released at once (`peakInFlight` = N, release spread 1.4–7.7 ms). S04 uses k6's `ramping-arrival-rate` executor — an *open* model: requests arrive at a target rate whether or not earlier ones finished, and k6 allocates virtual users to keep up (`droppedIterations` reveals when it could not). Arrival rate models real users; a closed loop with few threads hides queueing (each slow response delays the next request — *coordinated omission*).\n\n**Error rate — separate business from infrastructure.** A `409 FULL` is the system *working*. The k6 check passes for every status below 500; dashboard 02's *Infrastructure error rate* counts only `5..` statuses; the lab's result files separate `businessRejections` from `infrastructureErrors` (the 1000-user S02 run: 897 FULL vs 3 × 502).\n\n**Cache hit ratio.** \"Share of reads that did not cause a metadata load\" (cachelab tests). C02 warm cache: 10 000 reads, 0 loads, 100 %; C04 stampede: 200 concurrent reads, 1 load, 99.5 %. Per-layer ratios come from `otc_cache_requests_total{layer, outcome}`.\n\n**Connection pools (HikariCP).** Dashboard 04 plots `hikaricp_connections_active`, `idle`, `pending`, `max` and acquire time. `pending > 0` means threads are waiting for a connection: the pool, not the database, is the bottleneck. The read-cache origin bulkhead is set to 8 concurrent loads, deliberately below the default pool size of 10 (`application.yaml` comment), so cache rebuilds cannot take every connection.\n\n**Fulfilment throughput is bounded by design**: the stream consumer polls once per second with batch size 10 (≈ 10 confirmations/s per instance). In the 1000-user S02 run fulfilment p95 was 10.3 s — the backlog draining, reported rather than tuned away.",
        zh: "**百分位。** p50（中位数）= 一半请求更快。p95 = 95% 的请求不超过该值；p99 = 99%。它们描述平均值掩盖的**尾部**。1000 个请求时，p99 大约是第 10 慢的那个。perf-lab 对观测样本使用**最近秩（nearest-rank）**方法：rank = ceil(p/100 × n)，不插值（`stats.js`）。Prometheus 的 `histogram_quantile` 则*在桶内插值*——是估计值。引用时务必说明是哪一种。\n\n**吞吐量、延迟与并发。** 吞吐量 = 每秒完成的请求数（RPS）。延迟 = 每个请求的耗时。并发 = 正在处理的请求数。对稳定系统，利特尔法则（Little's Law）把它们联系起来：*在途请求数 ≈ 吞吐量 × 延迟*。当并发增长快于系统处理能力时，请求排队，延迟上升而吞吐量趋平——正是 S02 的变化（平均吞吐 1061 → 456 → 428.5 RPS；p95 184 → 1086 → 2163 ms）。\n\n**闭环与开环负载（并发与到达率）。** S02 是*闭环突发*：N 个请求同时放出（`peakInFlight` = N，放行间隔 1.4–7.7 ms）。S04 使用 k6 的 `ramping-arrival-rate` 执行器——一种*开环*模型：请求按目标速率到达，不管之前的是否完成，k6 分配虚拟用户来跟上（`droppedIterations` 显示跟不上的情况）。到达率更接近真实用户；线程很少的闭环会掩盖排队（每个慢响应都会推迟下一个请求——*协同遗漏（coordinated omission）*）。\n\n**错误率——区分业务与基础设施。** `409 FULL` 说明系统*在正常工作*。k6 的 check 对所有低于 500 的状态码都判定通过；仪表盘 02 的 *Infrastructure error rate* 只统计 `5..` 状态；实验结果文件把 `businessRejections` 与 `infrastructureErrors` 分开（1000 用户的 S02：897 个 FULL 对 3 个 502）。\n\n**缓存命中率。** “未导致元数据加载的读取占比”（cachelab 测试）。C02 热缓存：10 000 次读取、0 次加载、100%；C04 击穿：200 次并发读取、1 次加载、99.5%。各层命中率来自 `otc_cache_requests_total{layer, outcome}`。\n\n**连接池（HikariCP）。** 仪表盘 04 绘制 `hikaricp_connections_active`、`idle`、`pending`、`max` 和获取时间。`pending > 0` 表示线程在等连接：瓶颈是连接池，不是数据库。读缓存的回源舱壁（bulkhead）设为 8 个并发加载，有意低于默认连接池大小 10（`application.yaml` 注释），这样缓存重建不会占满所有连接。\n\n**履约吞吐量按设计有上限**：Stream 消费者每秒轮询一次、批量 10 条（每实例约每秒 10 个确认）。在 1000 用户的 S02 中，履约 p95 为 10.3 秒——这是积压在排空，如实报告而非调优掩盖。",
      },
      sourceRefs: [
        { ref: "m15.stats-js", note: { en: "Nearest-rank percentiles and a Prometheus-style `bucketQuantile` side by side: one observes, the other estimates. Empty input returns `null`, never 0.", zh: "最近秩百分位与 Prometheus 风格的 `bucketQuantile` 并列：一个是观测，一个是估计。空输入返回 `null`，绝不返回 0。" } },
        { ref: "m15.k6-s04-check", note: { en: "Classification at the source: 2xx and business 409s pass the check; only status 0 (timeout/connection error) and 5xx fail. Duplicate joins are counted separately.", zh: "在源头分类：2xx 和业务 409 通过 check；只有状态 0（超时/连接错误）和 5xx 失败。重复报名单独计数。" } },
        { ref: "m16.read-cache-yaml", note: { en: "`origin.max-concurrent: 8` — \"keep it below the connection pool size (10)\".", zh: "`origin.max-concurrent: 8`——“保持低于连接池大小（10）”。" } },
      ],
      testWalkthroughIds: ["stats.test.js#nearest-rank percentiles", "load.test.js#timeouts and refused connections are infrastructure errors with null latency (never 0)"],
      recall: [
        { prompt: { en: "What does \"p99 = 2326 ms\" mean for the 1000-user S02 run?", zh: "1000 用户的 S02 中“p99 = 2326 ms”是什么意思？" }, answer: { en: "99 % of the 1000 admission requests completed within 2326 ms (nearest-rank over client-side samples); the 10 slowest requests were above it. It describes this laptop under a synchronised burst, not production.", zh: "1000 个准入请求中 99% 在 2326 ms 内完成（基于客户端样本的最近秩）；最慢的 10 个请求高于它。它描述的是这台笔记本在同步突发下的情况，不是生产。" } },
        { prompt: { en: "Why is a 409 FULL not counted in the infrastructure error rate?", zh: "为什么 409 FULL 不计入基础设施错误率？" }, answer: { en: "It is a correct business answer — the event is full. Mixing it with 5xx would make a successful sell-out look like an outage.", zh: "它是正确的业务答复——活动满了。把它和 5xx 混在一起，会让成功售罄看起来像故障。" } },
        { prompt: { en: "What does `hikaricp_connections_pending > 0` tell you?", zh: "`hikaricp_connections_pending > 0` 说明什么？" }, answer: { en: "Threads are waiting to borrow a connection: the pool is saturated, so latency includes queueing for the pool.", zh: "有线程在等待借用连接：连接池已饱和，延迟中包含了等待连接池的排队时间。" } },
      ],
      quizIds: ["q.m15.p99-meaning", "q.m15.closed-open", "q.m15.grafana-hikari"],
      interviewIds: ["q.m15.interview-latency"],
      summary: {
        keyPoints: [
          { en: "Quote percentiles with their method: nearest-rank (observed) vs histogram (estimated).", zh: "引用百分位时说明方法：最近秩（观测）vs 直方图（估计）。" },
          { en: "Latency rises when concurrency exceeds capacity; throughput flattens (S02: 184 → 1086 → 2163 ms p95).", zh: "并发超过容量时延迟上升、吞吐趋平（S02：p95 184 → 1086 → 2163 ms）。" },
          { en: "Arrival-rate (open) load reveals queueing that closed loops hide.", zh: "到达率（开环）负载能揭示闭环掩盖的排队。" },
          { en: "Separate business rejections from infrastructure errors.", zh: "区分业务拒绝与基础设施错误。" },
          { en: "Pool pending > 0 = waiting for connections; bulkhead 8 < pool 10 by design.", zh: "连接池 pending > 0 = 在等连接；舱壁 8 < 连接池 10 是有意设计。" },
        ],
        misconceptions: [
          { en: "\"The average latency is the user experience.\" — Users feel the tail (p95/p99).", zh: "“平均延迟就是用户体验。”——用户感受到的是尾部（p95/p99）。" },
          { en: "\"More virtual users = more load.\" — With a closed loop, slow responses reduce the request rate.", zh: "“虚拟用户越多负载越大。”——在闭环中，响应变慢会降低请求速率。" },
        ],
      },
      glossary: ["g.m15-percentile", "g.m15-arrival-rate", "g.m15-hit-ratio"],
      experiments: ["S01", "S02", "S04", "C02", "C04"],
    },

    // ------------------------------------------------------------------ m15-lag-metrics
    {
      id: "m15-lag-metrics",
      moduleId: "m15",
      order: 40,
      title: { en: "Lag metrics: stream lag vs pending, Kafka consumer lag, replication slot lag and retained WAL", zh: "Lag 指标：Stream lag 与 pending、Kafka 消费者 lag、复制槽 lag 与保留的 WAL" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m15-micrometer-prometheus-promql", "m06-pending-recovery", "m12-slots-publications"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "\"The consumer is lagging\" can mean five different things in this system, each with a different cause and fix: Redis entries never delivered, Redis entries delivered but not acknowledged, Kafka records not yet committed by a group, PostgreSQL WAL not yet confirmed by Debezium, or simply a slow end-to-end time. Mixing them up sends the on-call engineer to the wrong component.",
        zh: "在这个系统里，“消费者落后了”可能指五种不同的情况，原因和修复都不同：Redis 消息从未投递、Redis 消息已投递未确认、Kafka 消息尚未被消费者组提交、PostgreSQL WAL 尚未被 Debezium 确认，或者只是端到端耗时变长。把它们混为一谈会让值班工程师找错组件。",
      },
      solution: {
        en: "| Metric | What it counts | Source |\n|---|---|---|\n| `groupevent_stream_lag` | Redis stream entries **not yet delivered** to the consumer group (`XINFO GROUPS` → `lag`) | `GroupEventStreamMetrics` (gauge, 1 s cache) |\n| `groupevent_stream_pending` | entries **delivered but not acknowledged** (`XPENDING` total) | `GroupEventRegistrationConsumer` gauge |\n| `kafka_consumergroup_lag_sum` | records produced but **not committed** by the group (broker view) | kafka-exporter |\n| `kafka_consumer_fetch_manager_records_lag` | the same, from the client's fetcher | Kafka client metrics bound to Micrometer in notification-service |\n| `pg_cdc_slot_lag_bytes` | WAL bytes between the current write position and the slot's `confirmed_flush_lsn` | postgres-exporter custom query |\n| `pg_cdc_slot_retained_bytes` | WAL PostgreSQL must **keep** for the slot (current position − `restart_lsn`) | postgres-exporter |\n| `otc_consumer_lag_commit_to_effect_seconds`, `otc_cdc_latency_commit_to_fence_seconds` | **time**, not count: occurredAt → business effect; DB commit → Redis fence | application timers |\n\n**Lag vs pending** is the key Redis distinction, and the tests prove it: with `PAUSED_BEFORE_READ`, three joins give *lag 3, pending 0*; with `STOP_AFTER_READ`, two joins give *lag 0, pending 2* (`PerfLabConsumerFaultTests`). Lag = the consumer is not reading; pending = it read and did not finish (crash, stuck, or slow) — recovered by `XPENDING` + `XCLAIM`.\n\n**Record lag is backlog, not latency.** The alert `KafkaConsumerLagSustained` says so in its description. Convert with the drain estimate panel: `lag / rate(committed offsets)` (dashboard 07, *Backlog drain estimate*). Recorded E07: 200 events peak lag 200, drained in 0.6 s; 2000 events peak lag 2000, drained in 120.6 s (16.6 events/s). The recorded result does not by itself explain the difference — a single drain rate is a property of one run, not a capacity number.\n\n**Slot lag vs retained WAL.** When Debezium stops reading, the slot pins WAL: `retained_bytes` grows and `safe_wal_size` shrinks toward `max_slot_wal_keep_size` (2 GB in the lab); at the cap PostgreSQL invalidates the slot and the connector's position is lost. Alerts: `ReplicationSlotLagHigh` (> 32 MiB for 2 m), `RetainedWalGrowthHigh` at 25 % (warning) and 50 % (critical) of the cap. Recorded E08: Kafka Connect stopped 62 s → retained WAL peak 1188 KiB, alert fired and resolved, WAL released after recovery.\n\n**Time-based lag needs clock care.** `otc.consumer.lag.commit_to_effect` uses the producer's `occurredAt`: \"a lower bound… affected by clock skew between hosts (clamped at 0)\".",
        zh: "| 指标 | 统计内容 | 来源 |\n|---|---|---|\n| `groupevent_stream_lag` | Redis Stream 中**尚未投递**给消费者组的消息（`XINFO GROUPS` → `lag`） | `GroupEventStreamMetrics`（gauge，1 秒缓存） |\n| `groupevent_stream_pending` | **已投递但未确认**的消息（`XPENDING` 总数） | `GroupEventRegistrationConsumer` 的 gauge |\n| `kafka_consumergroup_lag_sum` | 已生产但消费者组**尚未提交**的消息（broker 视角） | kafka-exporter |\n| `kafka_consumer_fetch_manager_records_lag` | 同上，来自客户端 fetcher | notification-service 中绑定到 Micrometer 的 Kafka 客户端指标 |\n| `pg_cdc_slot_lag_bytes` | 当前写入位置与复制槽 `confirmed_flush_lsn` 之间的 WAL 字节数 | postgres-exporter 自定义查询 |\n| `pg_cdc_slot_retained_bytes` | PostgreSQL 必须为复制槽**保留**的 WAL（当前位置 − `restart_lsn`） | postgres-exporter |\n| `otc_consumer_lag_commit_to_effect_seconds`、`otc_cdc_latency_commit_to_fence_seconds` | **时间**而不是数量：occurredAt → 业务效果；数据库提交 → Redis fence | 应用计时器 |\n\n**lag 与 pending** 是 Redis 中的关键区别，测试证明了这一点：`PAUSED_BEFORE_READ` 下三次报名得到 *lag 3、pending 0*；`STOP_AFTER_READ` 下两次报名得到 *lag 0、pending 2*（`PerfLabConsumerFaultTests`）。lag = 消费者没在读；pending = 读了但没完成（崩溃、卡住或慢）——通过 `XPENDING` + `XCLAIM` 恢复。\n\n**消息 lag 是积压，不是延迟。** 告警 `KafkaConsumerLagSustained` 的描述里就这样写。用排空估算面板换算：`lag / rate(已提交位点)`（仪表盘 07，*Backlog drain estimate*）。录制的 E07：200 个事件峰值 lag 200，0.6 秒排空；2000 个事件峰值 lag 2000，120.6 秒排空（16.6 事件/秒）。录制结果本身没有解释这一差异——单次排空速率只是那一次运行的属性，不是容量数字。\n\n**复制槽 lag 与保留的 WAL。** Debezium 停止读取时，复制槽会钉住 WAL：`retained_bytes` 增长，`safe_wal_size` 向 `max_slot_wal_keep_size`（实验室为 2 GB）收缩；到达上限时 PostgreSQL 会让复制槽失效，连接器的位置丢失。告警：`ReplicationSlotLagHigh`（> 32 MiB 持续 2 分钟），`RetainedWalGrowthHigh` 在上限的 25%（警告）和 50%（严重）。录制的 E08：Kafka Connect 停止 62 秒 → 保留 WAL 峰值 1188 KiB，告警触发后恢复，恢复后 WAL 被释放。\n\n**基于时间的 lag 需要注意时钟。** `otc.consumer.lag.commit_to_effect` 使用生产者的 `occurredAt`：“是一个下界……受主机间时钟偏差影响（下限截断为 0）”。",
      },
      sourceRefs: [
        { ref: "m15.stream-metrics", note: { en: "The read-only `XINFO GROUPS` script returns the group's `lag`, -1 when Redis reports nil, -2 when the stream or group does not exist — the gauge only updates on a real number.", zh: "只读的 `XINFO GROUPS` 脚本返回消费者组的 `lag`，Redis 返回 nil 时为 -1，Stream 或组不存在时为 -2——gauge 只在拿到真实数字时更新。" } },
        { ref: "m15.pg-slot-query", note: { en: "Two different distances from `pg_replication_slots`: `confirmed_flush_lsn` (lag) and `restart_lsn` (retained WAL).", zh: "来自 `pg_replication_slots` 的两种距离：`confirmed_flush_lsn`（lag）和 `restart_lsn`（保留的 WAL）。" } },
        { ref: "m15.alert-consumer-lag", note: { en: "Broker-side lag over 1000 records for 2 minutes; the description warns that a backlog is not a latency.", zh: "broker 视角 lag 超过 1000 条持续 2 分钟；描述中提醒积压不是延迟。" } },
        { ref: "m15.alert-slot-lag", note: { en: "Slot lag and retained-WAL alerts expressed as a fraction of `max_slot_wal_keep_size` — the safety cap that prevents a stuck slot from filling the disk.", zh: "复制槽 lag 和保留 WAL 告警，以 `max_slot_wal_keep_size` 的比例表示——这是防止卡住的复制槽写满磁盘的安全上限。" } },
      ],
      testWalkthroughIds: ["PerfLabConsumerFaultTests#pausedBeforeReadAccumulatesLagAndRecoversWithoutLoss", "wt.m14.stop-after-read", "GroupEventObservabilityTests#unknownIsNaNBeforeAnyReadAndAFailedReadKeepsThePreviousValue"],
      recall: [
        { prompt: { en: "Redis shows lag 0 and pending 2. What is happening?", zh: "Redis 显示 lag 0、pending 2。发生了什么？" }, answer: { en: "Two entries were delivered to a consumer but never acknowledged — it crashed, is stuck or still processing. Recovery is `XPENDING` + `XCLAIM` after min-idle.", zh: "两条消息已投递给消费者但从未确认——消费者崩溃、卡住或仍在处理。在 min-idle 之后通过 `XPENDING` + `XCLAIM` 恢复。" } },
        { prompt: { en: "Why does a stopped Debezium connector threaten PostgreSQL itself?", zh: "为什么停止的 Debezium 连接器会威胁到 PostgreSQL 本身？" }, answer: { en: "Its replication slot pins WAL, so retained WAL keeps growing until `max_slot_wal_keep_size`, after which the slot is invalidated (or, without a cap, the disk fills).", zh: "它的复制槽钉住 WAL，保留的 WAL 不断增长直到 `max_slot_wal_keep_size`，之后复制槽失效（若没有上限，磁盘会被写满）。" } },
      ],
      quizIds: ["q.m15.lag-vs-pending", "q.m15.grafana-slot"],
      summary: {
        keyPoints: [
          { en: "Stream lag = not delivered; pending = delivered, not acknowledged.", zh: "Stream lag = 未投递；pending = 已投递未确认。" },
          { en: "Kafka lag (records) is backlog; divide by consumption rate for a drain estimate.", zh: "Kafka lag（条数）是积压；除以消费速率得到排空估算。" },
          { en: "Slot lag (confirmed_flush_lsn) ≠ retained WAL (restart_lsn); the cap protects the database.", zh: "复制槽 lag（confirmed_flush_lsn）≠ 保留 WAL（restart_lsn）；上限保护数据库。" },
          { en: "Time lags depend on clocks: treat cross-host times as bounds.", zh: "时间类 lag 依赖时钟：跨主机时间应视为界限。" },
        ],
        misconceptions: [
          { en: "\"Lag 0 means everything is processed.\" — Pending entries can still be stuck.", zh: "“lag 为 0 就是都处理完了。”——pending 消息仍可能卡住。" },
          { en: "\"Replication slot lag is the application's Kafka lag.\" — It is the database-to-Debezium distance in bytes.", zh: "“复制槽 lag 就是应用的 Kafka lag。”——它是数据库到 Debezium 的字节距离。" },
        ],
      },
      glossary: ["g.m15-consumer-lag", "g.m15-retained-wal"],
      playgrounds: ["c-stream-recovery", "k-debezium-outage"],
      experiments: ["E07", "E08", "S05"],
    },

    // ------------------------------------------------------------------ m15-grafana-dashboards
    {
      id: "m15-grafana-dashboards",
      moduleId: "m15",
      order: 50,
      title: { en: "The ten Grafana dashboards: which one answers which question", zh: "十个 Grafana 仪表盘：哪个回答哪个问题" },
      depth: "concept",
      estMinutes: 30,
      prereqs: ["m15-micrometer-prometheus-promql"],
      goals: ["capstone", "l4", "mastery"],
      businessProblem: {
        en: "An alert fires during a demo. There are ten dashboards and hundreds of panels. Where do you look first, and how do you avoid reading a panel wrongly?",
        zh: "演示中告警触发了。有十个仪表盘、上百个面板。先看哪里？如何避免读错面板？",
      },
      solution: {
        en: "The dashboards live in `deploy/perf-lab/grafana/dashboards/` (provisioned from `grafana/provisioning/`, generated by `build_dashboards.py` and checked by `check_panels.py`). Each starts with a *How to read this dashboard* text panel.\n\n| # | Dashboard | First question it answers |\n|---|---|---|\n| 01 | Group Event Business Correctness | Are the invariants holding? (`Oversold seats`, `Duplicate active registrations`, `Events: seats_taken != CONFIRMED` — all should be 0, from PostgreSQL via postgres-exporter) |\n| 02 | Load Test and API Performance | What load arrived and how fast did we answer? (k6 series + server-side `http_server_requests_*`) |\n| 03 | Redis Streams and Reliability | Is fulfilment keeping up? (lag, pending, DLQ, reclaimed, fault switch) |\n| 04 | Application and Infrastructure | Is the JVM / pool / database / Redis healthy? (heap, GC, threads, Hikari, locks, Redis memory, scrape targets) |\n| 05 | Multi-Layer Cache Performance | Is the cache protecting PostgreSQL? (hit ratios per layer, origin loads, bulkhead refusals) |\n| 06 | Cache Reliability and Consistency | Single-flight, locks, fences, invalidation lag |\n| 07 | Kafka Event Pipeline | Produced vs consumed, lag, DLT, rebalances, alerts |\n| 08 | Debezium CDC and PostgreSQL WAL | Connector/task state, slot lag, retained WAL |\n| 09 | Outbox and Inbox Reliability | Committed vs processed, duplicates absorbed, oldest outbox row |\n| 10 | CDC Cache Consistency | Applied vs noop vs irrelevant records, commit-to-fence latency, amplification |\n\n**Reading rules.** (1) Check the panel's unit and whether it is a *rate* (/s), a *range total*, or a *current value*. (2) \"(application-wide)\" panels sum all replicas; `instance=~\"$instance\"` panels can be filtered. (3) Business invariants come from the database, not from application counters — the counters can be reset by a restart, the rows cannot. (4) A stat that shows 0 because of `or (... * 0)` means \"target up, no events\", while \"No data\" means the series or target is missing. (5) Alert panels are titled \"(lab defaults)\".\n\nDetailed per-panel notes (measures, normal vs abnormal, how to investigate) are in the dashboard notes of this academy.",
        zh: "仪表盘位于 `deploy/perf-lab/grafana/dashboards/`（由 `grafana/provisioning/` 自动加载，用 `build_dashboards.py` 生成、`check_panels.py` 检查）。每个仪表盘都以一个 *How to read this dashboard* 文本面板开头。\n\n| # | 仪表盘 | 首先回答的问题 |\n|---|---|---|\n| 01 | Group Event Business Correctness | 不变量是否成立？（`Oversold seats`、`Duplicate active registrations`、`Events: seats_taken != CONFIRMED`——都应为 0，经 postgres-exporter 来自 PostgreSQL） |\n| 02 | Load Test and API Performance | 来了多少负载、我们响应多快？（k6 序列 + 服务端 `http_server_requests_*`） |\n| 03 | Redis Streams and Reliability | 履约跟得上吗？（lag、pending、DLQ、reclaimed、故障开关） |\n| 04 | Application and Infrastructure | JVM / 连接池 / 数据库 / Redis 是否健康？（堆、GC、线程、Hikari、锁、Redis 内存、抓取目标） |\n| 05 | Multi-Layer Cache Performance | 缓存是否在保护 PostgreSQL？（各层命中率、回源加载、舱壁拒绝） |\n| 06 | Cache Reliability and Consistency | single-flight、锁、fence、失效延迟 |\n| 07 | Kafka Event Pipeline | 生产与消费、lag、DLT、再平衡、告警 |\n| 08 | Debezium CDC and PostgreSQL WAL | 连接器/任务状态、复制槽 lag、保留的 WAL |\n| 09 | Outbox and Inbox Reliability | 已提交与已处理、吸收的重复、最旧的 outbox 行 |\n| 10 | CDC Cache Consistency | applied / noop / irrelevant 记录、提交到 fence 的延迟、放大效应 |\n\n**阅读规则。** (1) 看清面板的单位，以及它是*速率*（/s）、*区间总量*还是*当前值*。(2) 标注“(application-wide)”的面板是所有副本求和；带 `instance=~\"$instance\"` 的面板可筛选。(3) 业务不变量来自数据库，而不是应用计数器——计数器会因重启归零，数据库行不会。(4) 因 `or (... * 0)` 显示 0 的统计面板表示“目标在线、没有事件”，而“No data”表示序列或目标缺失。(5) 告警面板标题带“(lab defaults)”。\n\n逐面板的详细说明（测量什么、正常与异常、如何排查）见本学院的仪表盘笔记。",
      },
      extraCode: [
        { lang: "promql", caption: { en: "Dashboard 01: invariant stat (real query)", zh: "仪表盘 01：不变量统计面板（真实查询）" }, code: `sum(pg_groupevent_invariants_oversold_seats{scope="$scope"}) or (max(pg_up) == 1) * 0` },
      ],
      recall: [
        { prompt: { en: "Why do business-correctness panels read PostgreSQL instead of application counters?", zh: "为什么业务正确性面板读的是 PostgreSQL 而不是应用计数器？" }, answer: { en: "PostgreSQL is the source of truth and its rows survive restarts; counters are per process, reset on restart and can be double-counted across replicas.", zh: "PostgreSQL 是权威数据源，其记录在重启后仍在；计数器是进程级的，重启会归零，跨副本还可能重复计算。" } },
      ],
      quizIds: ["q.m15.dashboard-pick"],
      summary: {
        keyPoints: [
          { en: "01 invariants, 02 load/latency, 03 streams, 04 infra, 05–06 cache, 07–10 event pipeline.", zh: "01 不变量，02 负载/延迟，03 Stream，04 基础设施，05–06 缓存，07–10 事件管道。" },
          { en: "Read units and panel kind (rate, range total, current) before the number.", zh: "先看单位和面板类型（速率、区间总量、当前值），再看数字。" },
          { en: "\"0\" vs \"No data\" mean different things.", zh: "“0”与“No data”含义不同。" },
        ],
        misconceptions: [
          { en: "\"A green dashboard means correct.\" — Correctness is checked by invariant queries on the database, which can show non-zero while everything looks fast.", zh: "“仪表盘全绿就是正确。”——正确性由数据库上的不变量查询检查，可能在一切看起来很快时显示非零。" },
        ],
      },
      glossary: ["g.m15-dashboard"],
    },

    // ------------------------------------------------------------------ m15-k6-benchmark-limits
    {
      id: "m15-k6-benchmark-limits",
      moduleId: "m15",
      order: 60,
      title: { en: "k6 and the limits of a laptop benchmark", zh: "k6 与笔记本基准测试的局限" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m15-percentiles-throughput"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "An interviewer reads \"p95 11 ms\" on your résumé and asks: \"On what hardware, with which load model, and can I extrapolate it to 10× the traffic?\" If you cannot answer, the number hurts you more than it helps.",
        zh: "面试官在你的简历上看到“p95 11 ms”，问：“在什么硬件上？用什么负载模型？能外推到 10 倍流量吗？”如果答不上来，这个数字对你的伤害大于帮助。",
      },
      solution: {
        en: "**The k6 script** (`perf-lab/k6/s04.js`) uses `executor: \"ramping-arrival-rate\"` — requests per second are the input; `preAllocatedVUs = min(MAX_VUS, max(20, ceil(RATE * 3)))` (\"enough pre-allocated VUs for ~3 s of response time\"), `maxVUs`, and `summaryTrendStats` including `p(95)` and `p(99)`. Custom counters separate `join_accepted`, `join_rejected_full`, `join_infra_error`, duplicates. Tokens come from a plan file written with mode 0600 and deleted after the run; the script never prints a token.\n\n**What the recorded S04 run says about its environment** (from `result.json`):\n\n> \"Single-machine Docker Desktop stack; load generator and system under test share the same hardware. Results characterise this laptop, not production scale.\" — Apple M4, 10 CPUs, 16 GiB, Docker VM 7.7 GiB.\n\nIts summary: 200/200 confirmed, admission p95 11 ms, avg throughput 8.2 RPS, 0 infrastructure errors, 0 dropped iterations. Its listed limitations include: k6 runs in a container on the same machine; access tokens live 300 s so ramp + hold is capped at 240 s; fulfilment is bounded by the consumer poll cycle (one poll per second, batch of 10).\n\n**More limits from `docs/performance-lab/LIMITATIONS.md`:** PostgreSQL's PostGIS image runs under amd64 emulation on Apple Silicon (and crashed under memory pressure during the work; affected runs are not in the recorded set); the services run with `-Xmx512m -XX:+UseSerialGC -XX:TieredStopAtLevel=1`; two replicas on one host make lock and pub/sub latencies a best case; recorded runs carry `git.dirty = true`.\n\n**A benchmark can measure the load generator instead of the system.** C09 (hot-key reads at a configured rate of 600/s): \"median 596 req/s multi-layer vs 592 uncached; database load reduction 99.9 % (measured)\" — verdict INCONCLUSIVE. Both configurations delivered what was offered, so throughput could not separate them; the meaningful measured effect was the database load reduction. The lesson: if the offered rate is below capacity, throughput is a property of the generator.\n\n**How to quote numbers honestly:** scenario + load model + size + hardware + percentile method + what was not measured. E.g. *\"On one M4 laptop running everything in Docker, a k6 arrival-rate test of 200 joins gave admission p95 of 11 ms client-side; it is not a capacity claim.\"*",
        zh: "**k6 脚本**（`perf-lab/k6/s04.js`）使用 `executor: \"ramping-arrival-rate\"`——输入是每秒请求数；`preAllocatedVUs = min(MAX_VUS, max(20, ceil(RATE * 3)))`（“足以覆盖约 3 秒响应时间的预分配 VU”）、`maxVUs`，以及包含 `p(95)` 和 `p(99)` 的 `summaryTrendStats`。自定义计数器区分 `join_accepted`、`join_rejected_full`、`join_infra_error` 和重复报名。令牌来自以 0600 权限写入、运行后删除的计划文件；脚本从不打印令牌。\n\n**录制的 S04 运行对其环境的描述**（来自 `result.json`）：\n\n> “Single-machine Docker Desktop stack; load generator and system under test share the same hardware. Results characterise this laptop, not production scale.”——Apple M4、10 个 CPU、16 GiB、Docker VM 7.7 GiB。\n\n其摘要：200/200 确认，准入 p95 11 ms，平均吞吐 8.2 RPS，0 个基础设施错误，0 个丢弃迭代。列出的局限包括：k6 在同一台机器的容器中运行；访问令牌有效期 300 秒，所以爬坡 + 保持被限制在 240 秒；履约受消费者轮询周期限制（每秒一次、批量 10）。\n\n**`docs/performance-lab/LIMITATIONS.md` 中的更多局限：** PostGIS 镜像在 Apple Silicon 上以 amd64 模拟运行（工作期间曾在内存压力下崩溃；受影响的运行不在录制集中）；服务以 `-Xmx512m -XX:+UseSerialGC -XX:TieredStopAtLevel=1` 运行；两个副本在同一主机上，锁和 pub/sub 延迟是最好情况；录制的运行带有 `git.dirty = true`。\n\n**基准测试可能测的是压测工具而不是系统。** C09（配置速率 600/s 的热点 key 读取）：“median 596 req/s multi-layer vs 592 uncached; database load reduction 99.9 % (measured)”——结论为 INCONCLUSIVE。两种配置都交付了全部施加的负载，所以吞吐量无法区分它们；有意义的测量效果是数据库负载的降低。教训：如果施加的速率低于容量，吞吐量就是压测工具的属性。\n\n**如何诚实地引用数字：** 场景 + 负载模型 + 规模 + 硬件 + 百分位方法 + 没测什么。例如：*“在一台把所有组件都跑在 Docker 里的 M4 笔记本上，k6 到达率测试 200 次报名得到客户端准入 p95 为 11 ms；这不是容量论断。”*",
      },
      sourceRefs: [
        { ref: "m15.k6-s04", note: { en: "Open-model executor, VU pre-allocation rule and the trend statistics k6 reports.", zh: "开环模型执行器、VU 预分配规则，以及 k6 报告的趋势统计。" } },
        { ref: "m15.k6-s04-check", note: { en: "Only 5xx and status 0 fail the check: expected business rejections are not failures.", zh: "只有 5xx 和状态 0 会使 check 失败：预期的业务拒绝不算失败。" } },
      ],
      recall: [
        { prompt: { en: "Give three reasons the S04 p95 cannot be extrapolated to production.", zh: "说出 S04 的 p95 不能外推到生产的三个原因。" }, answer: { en: "Load generator and system share one laptop; PostgreSQL runs emulated and the JVMs are deliberately small (512 MB heap, SerialGC, C1 only); single Kafka/Redis/PostgreSQL with no network latency — plus a short 240 s cap from token lifetime.", zh: "压测工具与系统共用一台笔记本；PostgreSQL 在模拟下运行，JVM 被刻意设小（512 MB 堆、SerialGC、仅 C1）；单个 Kafka/Redis/PostgreSQL 且没有网络延迟——另外令牌有效期使测试被限制在 240 秒。" } },
        { prompt: { en: "Why was C09 INCONCLUSIVE although the database load dropped by 99.9 %?", zh: "为什么 C09 的数据库负载降低了 99.9%，结论却是 INCONCLUSIVE？" }, answer: { en: "Both configurations served the full offered rate (≈600/s), so throughput could not distinguish them; the measured benefit was database load, not request throughput.", zh: "两种配置都处理了全部施加的速率（约 600/s），吞吐量无法区分它们；测得的收益是数据库负载，而不是请求吞吐。" } },
      ],
      quizIds: ["q.m15.k6-executor", "q.m15.benchmark-claim"],
      summary: {
        keyPoints: [
          { en: "k6 `ramping-arrival-rate` = open model; watch `droppedIterations`.", zh: "k6 `ramping-arrival-rate` = 开环模型；关注 `droppedIterations`。" },
          { en: "Every recorded run states: one laptop, not production scale.", zh: "每个录制运行都声明：一台笔记本，不代表生产规模。" },
          { en: "If offered load < capacity, throughput measures the generator.", zh: "如果施加负载 < 容量，吞吐量测的是压测工具。" },
          { en: "Quote: scenario, load model, size, hardware, method, gaps.", zh: "引用时说明：场景、负载模型、规模、硬件、方法、缺口。" },
        ],
        misconceptions: [
          { en: "\"p95 11 ms means the system handles any load at 11 ms.\" — It is one load level on one machine.", zh: "“p95 11 ms 意味着系统在任何负载下都是 11 ms。”——这只是一台机器上的一个负载水平。" },
        ],
      },
      glossary: ["g.m15-arrival-rate", "g.m15-coordinated-omission"],
      experiments: ["S04", "C09", "S02"],
    },
  ],

  // ======================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m15.prometheus-scrape",
      testId: "GroupEventObservabilityTests#prometheusScrapeExportsTheLabMetricNamesWithBuckets",
      kind: "integration",
      guarantee: { en: "The real `/actuator/prometheus` endpoint exports every metric name the dashboards and the lab depend on, including histogram bucket series, and does not export the lab fault gauge when the lab is disabled.", zh: "真实的 `/actuator/prometheus` 端点导出了仪表盘和实验室依赖的所有指标名，包括直方图桶序列；在实验室关闭时不导出实验室故障 gauge。" },
      withoutImplementation: { en: "Renaming a meter, removing `publishPercentileHistogram()` or the yaml histogram switch would silently break dashboard panels (\"No data\") with no compile error.", zh: "重命名指标、删除 `publishPercentileHistogram()` 或 yaml 中的直方图开关，会悄悄让仪表盘面板显示“No data”，且没有编译错误。" },
      whyNecessary: { en: "Dashboards and alert rules are string contracts on metric names; only a scrape test pins them.", zh: "仪表盘和告警规则是基于指标名字符串的契约；只有抓取测试能固定它们。" },
      realDeps: { en: "Full Spring context with Actuator and the Prometheus registry, real Redis and PostgreSQL containers, the real consumer.", zh: "带 Actuator 和 Prometheus 注册表的完整 Spring 上下文、真实 Redis 和 PostgreSQL 容器、真实消费者。" },
      mockedDeps: { en: "`JwtDecoder`, `TrailCatalogClient` (base class).", zh: "`JwtDecoder`、`TrailCatalogClient`（基类）。" },
      dataSetup: { en: "One event, one join, one `pollOnce()` and `streamMetrics.refreshNow()` so every meter has at least one value.", zh: "一个活动、一次报名、一次 `pollOnce()` 和 `streamMetrics.refreshNow()`，让每个指标至少有一个值。" },
      operation: { en: "MockMvc `GET /actuator/prometheus`.", zh: "MockMvc `GET /actuator/prometheus`。" },
      assertions: { en: "Body contains `groupevent_stream_length `, `_lag `, `_dlq_length `, `groupevent_stream_pending `, `groupevent_fulfillment_reclaimed_total `, `groupevent_admission_seconds_bucket{`, `groupevent_admission_seconds_count{`, `groupevent_registration_latency_seconds_bucket{`, `groupevent_admission_total{`; and does NOT contain `groupevent_perf_fault`.", zh: "响应体包含 `groupevent_stream_length `、`_lag `、`_dlq_length `、`groupevent_stream_pending `、`groupevent_fulfillment_reclaimed_total `、`groupevent_admission_seconds_bucket{`、`groupevent_admission_seconds_count{`、`groupevent_registration_latency_seconds_bucket{`、`groupevent_admission_total{`；且*不*包含 `groupevent_perf_fault`。" },
      whyAssertionsProve: { en: "`_bucket{` proves histograms are on; both `groupevent_admission_total{` and `groupevent_admission_seconds_*` prove the counter and the timer coexist under one meter name; the absence check proves the lab bean is really conditional.", zh: "`_bucket{` 证明直方图已开启；同时存在 `groupevent_admission_total{` 和 `groupevent_admission_seconds_*` 证明计数器和计时器在同一指标名下共存；缺失检查证明实验室 Bean 确实是有条件的。" },
      wouldFailIf: { en: "A meter were renamed, histograms disabled, the prometheus endpoint not exposed, or `PerfLabFaultSwitch` lost its `@ConditionalOnProperty`.", zh: "指标被重命名、直方图被关闭、prometheus 端点未暴露，或 `PerfLabFaultSwitch` 丢了 `@ConditionalOnProperty`。" },
      doesNotProve: { en: "That Prometheus actually scrapes it in a deployment, that dashboard queries are correct, or that values are accurate under load.", zh: "不能证明部署中 Prometheus 真的在抓取、仪表盘查询正确，或负载下数值准确。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventObservabilityTests#prometheusScrapeExportsTheLabMetricNamesWithBuckets",
      interviewAngle: { en: "\"How do you keep dashboards from silently breaking?\" — Contract-test the metric names at the scrape endpoint.", zh: "“如何防止仪表盘悄悄失效？”——在抓取端点对指标名做契约测试。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Create an event, join once, poll once, refresh stream gauges.", zh: "创建活动、报名一次、轮询一次、刷新 Stream gauge。" } },
        { label: { en: "Act", zh: "执行（Act）" }, detail: { en: "Scrape `/actuator/prometheus` (optionally write it to `perflab.scrape.out`).", zh: "抓取 `/actuator/prometheus`（可选写入 `perflab.scrape.out`）。" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "Every required name present; fault gauge absent.", zh: "所有必需的名称都存在；故障 gauge 不存在。" } },
      ],
      predict: { question: { en: "Which Prometheus series names does the Micrometer timer `groupevent.admission` produce?", zh: "Micrometer 计时器 `groupevent.admission` 会产生哪些 Prometheus 序列名？" }, answer: { en: "`groupevent_admission_seconds_count`, `_sum`, `_max`, and (histogram on) `groupevent_admission_seconds_bucket{le=…}`.", zh: "`groupevent_admission_seconds_count`、`_sum`、`_max`，以及（开启直方图时）`groupevent_admission_seconds_bucket{le=…}`。" } },
      productionRefs: ["m15.registration-meters", "m15.activity-management-yaml"],
      prereqLessons: ["m15-micrometer-prometheus-promql"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m15.cardinality", category: "observability", difficulty: "intermediate", format: "single", lessonId: "m15-metrics-logs-traces",
      prompt: { en: "A teammate proposes adding the tag `eventId` to `groupevent.admission` to debug one event. What is the main problem?", zh: "同事建议给 `groupevent.admission` 加上 `eventId` 标签以便调试某个活动。主要问题是什么？" },
      options: [
        { id: "a", text: { en: "Micrometer does not support tags", zh: "Micrometer 不支持标签" }, correct: false, why: { en: "It does; the meter already has `outcome`.", zh: "支持；该指标已有 `outcome` 标签。" } },
        { id: "b", text: { en: "Each event × outcome becomes a new time series: unbounded cardinality in Prometheus", zh: "每个活动 × 结果都会成为新的时间序列：Prometheus 中基数无界" }, correct: true, why: { en: "The project explicitly forbids ids and subjects as labels.", zh: "项目明确禁止把 id 和 subject 用作标签。" } },
        { id: "c", text: { en: "It would make the counter non-monotonic", zh: "会让计数器变得非单调" }, correct: false, why: { en: "Each series stays monotonic; the problem is how many there are.", zh: "每条序列仍是单调的；问题在于序列数量。" } },
      ],
      hints: [{ en: "How many distinct label combinations exist?", zh: "会有多少种不同的标签组合？" }],
      explanation: { en: "Use logs (without raw subjects) or database queries for per-event debugging; keep metric labels bounded.", zh: "按活动调试应使用日志（不含原始 subject）或数据库查询；指标标签保持有界。" },
      refs: ["m15.read-cache-metrics", "m15.registration-meters"],
    },
    {
      id: "q.m15.tracing-truth", category: "observability", difficulty: "foundation", format: "truefalse", lessonId: "m15-metrics-logs-traces",
      prompt: { en: "True or false: because the domain event envelope has a `correlationId`, a request can be traced end to end from the HTTP join to the notification intent.", zh: "判断：因为领域事件信封带有 `correlationId`，所以可以从 HTTP 报名到通知意图端到端追踪一个请求。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Nothing fills the MDC key, so the id is a fresh UUID per event, and no tracer exists.", zh: "没有东西填充 MDC 键，所以 id 是每个事件新生成的 UUID，也没有 tracer。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Distributed tracing is a future improvement.", zh: "分布式链路追踪是未来改进项。" } },
      ],
      hints: [{ en: "Search the services for `MDC.put`.", zh: "在服务中搜索 `MDC.put`。" }],
      explanation: { en: "Claim only what exists: per-event correlation ids, metrics and logs — not traces.", zh: "只宣称存在的东西：每事件 correlation id、指标和日志——没有链路追踪。" },
      refs: ["m15.correlation-id"],
    },
    {
      id: "q.m15.meter-type", category: "observability", difficulty: "foundation", format: "single", lessonId: "m15-micrometer-prometheus-promql",
      prompt: { en: "Which meter type is `groupevent.stream.lag`, and why?", zh: "`groupevent.stream.lag` 是哪种指标类型？为什么？" },
      options: [
        { id: "a", text: { en: "Counter — it counts entries", zh: "Counter——它计数消息" }, correct: false, why: { en: "Lag goes up and down; counters only increase.", zh: "lag 会升也会降；计数器只增不减。" } },
        { id: "b", text: { en: "Gauge — it is a current value that can rise and fall", zh: "Gauge——它是可升可降的当前值" }, correct: true, why: { en: "Registered with `Gauge.builder(...)` and sampled at scrape time.", zh: "用 `Gauge.builder(...)` 注册，在抓取时采样。" } },
        { id: "c", text: { en: "Timer — lag is a duration", zh: "Timer——lag 是一段时长" }, correct: false, why: { en: "This lag is a count of undelivered entries, not time.", zh: "这里的 lag 是未投递消息的数量，不是时间。" } },
      ],
      hints: [{ en: "Can the value go down?", zh: "这个值会下降吗？" }],
      explanation: { en: "Use `max(groupevent_stream_lag)` directly; never `rate()` a gauge.", zh: "直接用 `max(groupevent_stream_lag)`；绝不对 gauge 用 `rate()`。" },
      refs: ["m15.stream-metrics"],
    },
    {
      id: "q.m15.grafana-quantile", category: "observability", difficulty: "l4", format: "grafana", lessonId: "m15-micrometer-prometheus-promql",
      prompt: { en: "Dashboard 02, panel *Join latency percentiles (server side)*, uses:\n\n`histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{application=\"activity-service\",method=\"POST\",uri=~\"/api/group-events/.*/registrations\"}[$__rate_interval])))`\n\nWith two replicas running, what does the line show?", zh: "仪表盘 02 的 *Join latency percentiles (server side)* 面板使用：\n\n`histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{application=\"activity-service\",method=\"POST\",uri=~\"/api/group-events/.*/registrations\"}[$__rate_interval])))`\n\n在两个副本运行时，这条线显示什么？" },
      options: [
        { id: "a", text: { en: "The average of the two replicas' p95", zh: "两个副本 p95 的平均值" }, correct: false, why: { en: "Buckets are summed first; no averaging of quantiles.", zh: "先对桶求和；没有对分位数求平均。" } },
        { id: "b", text: { en: "An estimate of the p95 server-side join latency across both replicas combined, per rate window", zh: "两个副本合并后，每个速率窗口内服务端报名延迟 p95 的估计值" }, correct: true, why: { en: "`sum by (le)` merges both replicas' bucket rates, then the quantile is interpolated.", zh: "`sum by (le)` 合并两个副本的桶速率，然后插值计算分位数。" } },
        { id: "c", text: { en: "The exact 95th slowest request", zh: "精确的第 95 慢请求" }, correct: false, why: { en: "It is bucket-interpolated, not an observed sample.", zh: "它是桶内插值，不是观测样本。" } },
        { id: "d", text: { en: "Client-side latency including the edge proxy", zh: "包括边缘代理在内的客户端延迟" }, correct: false, why: { en: "`http_server_requests` is measured inside the Spring service.", zh: "`http_server_requests` 是在 Spring 服务内部测量的。" } },
      ],
      hints: [{ en: "What does `sum by (le)` remove, and what does it keep?", zh: "`sum by (le)` 去掉了什么、保留了什么？" }],
      explanation: { en: "Correct aggregation of percentiles: sum bucket rates across instances keeping `le`, then estimate. It is server-side time, so it excludes nginx and network time that k6 sees.", zh: "正确的百分位聚合：跨实例对桶速率求和并保留 `le`，再估算。它是服务端时间，不包括 k6 看到的 nginx 和网络时间。" },
      refs: ["m15.activity-management-yaml"],
    },
    {
      id: "q.m15.grafana-error-rate", category: "observability", difficulty: "l4", format: "grafana", lessonId: "m15-micrometer-prometheus-promql",
      prompt: { en: "During a sell-out, dashboard 02 shows *Business rejections (409), range* = 897 and *Infrastructure error rate (range)* = 0.3 %. The infrastructure panel computes 100 × 5xx ÷ all `/api/group-events.*` requests. How do you read this?", zh: "售罄期间，仪表盘 02 显示 *Business rejections (409), range* = 897，*Infrastructure error rate (range)* = 0.3%。基础设施面板计算的是 100 × 5xx ÷ 所有 `/api/group-events.*` 请求。如何解读？" },
      options: [
        { id: "a", text: { en: "The system failed 89.7 % of requests", zh: "系统有 89.7% 的请求失败" }, correct: false, why: { en: "409 FULL is a correct business answer, not a failure.", zh: "409 FULL 是正确的业务答复，不是失败。" } },
        { id: "b", text: { en: "Most users were correctly told the event is full; about 0.3 % of requests hit a server/infrastructure error worth investigating", zh: "大多数用户被正确告知活动已满；约 0.3% 的请求遇到值得调查的服务器/基础设施错误" }, correct: true, why: { en: "Business and infrastructure outcomes are deliberately separated.", zh: "业务结果和基础设施结果被有意分开。" } },
        { id: "c", text: { en: "Everything is fine; 0.3 % is noise", zh: "一切正常；0.3% 是噪声" }, correct: false, why: { en: "5xx (e.g. edge 502s) always deserve a look, even when invariants held.", zh: "5xx（如边缘 502）总值得查看，即使不变量成立。" } },
      ],
      hints: [{ en: "Compare with the 1000-user S02 run: 897 FULL and 3 × 502.", zh: "对照 1000 用户的 S02：897 个 FULL 和 3 个 502。" }],
      explanation: { en: "Never mix business rejections into an error rate. Note that panel 02 counts server-side 5xx; a 502 from the edge proxy is only visible client-side (k6 / the lab result file).", zh: "绝不把业务拒绝混入错误率。注意面板 02 统计的是服务端 5xx；边缘代理返回的 502 只在客户端可见（k6 / 实验结果文件）。" },
    },
    {
      id: "q.m15.rate-vs-increase", category: "observability", difficulty: "intermediate", format: "decision", lessonId: "m15-micrometer-prometheus-promql",
      prompt: { en: "You need a stat panel: \"How many registrations were dead-lettered during the selected time range?\" Which query fits?", zh: "你需要一个统计面板：“所选时间范围内有多少报名进入了死信？”哪个查询合适？" },
      options: [
        { id: "a", text: { en: "`sum(increase(groupevent_fulfillment_dead_lettered_total[$__range]))`", zh: "`sum(increase(groupevent_fulfillment_dead_lettered_total[$__range]))`" }, correct: true, why: { en: "A total over the range, reset-safe — the real dashboard 01 query.", zh: "区间内总量，能处理重置——这正是仪表盘 01 的真实查询。" } },
        { id: "b", text: { en: "`sum(rate(groupevent_fulfillment_dead_lettered_total[$__rate_interval]))`", zh: "`sum(rate(groupevent_fulfillment_dead_lettered_total[$__rate_interval]))`" }, correct: false, why: { en: "That is a per-second speed, not a total.", zh: "这是每秒速度，不是总量。" } },
        { id: "c", text: { en: "`max(groupevent_fulfillment_dead_lettered_total)`", zh: "`max(groupevent_fulfillment_dead_lettered_total)`" }, correct: false, why: { en: "A raw counter value since process start, broken by restarts and not range-specific.", zh: "这是进程启动以来的原始计数器值，会被重启打断，且与时间范围无关。" } },
      ],
      hints: [{ en: "Total over a window, or speed?", zh: "窗口内总量，还是速度？" }],
      explanation: { en: "`increase` = total over a window; `rate` = per-second average. Both only for counters.", zh: "`increase` = 窗口内总量；`rate` = 每秒平均。两者都只用于计数器。" },
    },
    {
      id: "q.m15.complete-quantile", category: "observability", difficulty: "intermediate", format: "complete", lessonId: "m15-micrometer-prometheus-promql",
      prompt: { en: "Complete the p99 query for the admission timer across all replicas: `histogram_quantile(0.99, sum by (____) (rate(groupevent_admission_seconds_bucket[$__rate_interval])))`. What goes in the blank?", zh: "补全所有副本上准入计时器的 p99 查询：`histogram_quantile(0.99, sum by (____) (rate(groupevent_admission_seconds_bucket[$__rate_interval])))`。空白处填什么？" },
      accepted: ["le"],
      hints: [{ en: "The label that holds the bucket upper bound.", zh: "存放桶上界的那个标签。" }],
      explanation: { en: "`le` (\"less than or equal\") is the bucket boundary label; it must survive the aggregation.", zh: "`le`（“小于等于”）是桶边界标签；聚合后必须保留。" },
    },
    {
      id: "q.m15.interview-metrics", category: "observability", difficulty: "l4", format: "open", lessonId: "m15-micrometer-prometheus-promql",
      prompt: { en: "Interview: \"How did you monitor the registration pipeline? Walk me through one metric from code to dashboard.\"", zh: "面试：“你们如何监控报名管道？带我走一遍一个指标从代码到仪表盘的过程。”" },
      hints: [{ en: "Pick `groupevent.admission`: counter + timer, export, scrape, query, alert.", zh: "选 `groupevent.admission`：计数器 + 计时器、导出、抓取、查询、告警。" }],
      explanation: { en: "A strong answer follows one metric end to end and mentions cardinality, histogram aggregation, testing and lab-default thresholds.", zh: "好的回答会端到端跟踪一个指标，并提到基数、直方图聚合、测试和实验室默认阈值。" },
      rubric: [
        { en: "Micrometer in code: counter with fixed `outcome` tag + timer with histogram around the Redis admission call", zh: "代码中的 Micrometer：带固定 `outcome` 标签的计数器 + 包裹 Redis 准入调用的直方图计时器" },
        { en: "Actuator `/actuator/prometheus`; Prometheus pulls every 5 s, DNS discovery per replica", zh: "Actuator `/actuator/prometheus`；Prometheus 每 5 秒拉取，每个副本通过 DNS 发现" },
        { en: "PromQL: rate/increase for outcomes, histogram_quantile over `sum by (le)` for p95/p99", zh: "PromQL：结果用 rate/increase，p95/p99 用基于 `sum by (le)` 的 histogram_quantile" },
        { en: "Bounded labels; unknown as NaN; scrape contract test", zh: "有界标签；未知为 NaN；抓取契约测试" },
        { en: "Alerts with `for:`; thresholds are lab defaults, not SLOs; no tracing yet", zh: "带 `for:` 的告警；阈值是实验室默认值，不是 SLO；尚无链路追踪" },
      ],
      commonMistakes: [
        { en: "Averaging percentiles across instances", zh: "跨实例对百分位求平均" },
        { en: "Presenting lab alert thresholds as production SLOs", zh: "把实验室告警阈值说成生产 SLO" },
      ],
      modelAnswer: {
        en: "\"Take admissions. In EventRegistrationService we register a Micrometer counter, groupevent.admission, tagged only with a fixed outcome word — admitted, full, duplicate, unavailable — and a timer with the same name around the Redis Lua call, with percentile histograms bounded from one millisecond to thirty seconds. Actuator exposes them at /actuator/prometheus as groupevent_admission_total and groupevent_admission_seconds_bucket. Prometheus discovers each replica through DNS and scrapes every five seconds. In Grafana, outcomes per second is sum by outcome of rate of the counter, and p95 is histogram_quantile over the bucket rates summed by le, so it aggregates replicas correctly. We have a test that scrapes the real endpoint and checks those names exist. Alerts are PromQL with a for clause, and I'd be upfront that the thresholds are laptop defaults, and that we don't have distributed tracing yet.\"",
        zh: "以准入为例。在 EventRegistrationService 中注册 Micrometer 计数器 groupevent.admission，只用固定的 outcome 词打标签——admitted、full、duplicate、unavailable——并在 Redis Lua 调用外包裹同名计时器，开启 1 毫秒到 30 秒范围的百分位直方图。Actuator 在 /actuator/prometheus 以 groupevent_admission_total 和 groupevent_admission_seconds_bucket 暴露。Prometheus 通过 DNS 发现每个副本，每 5 秒抓取一次。在 Grafana 中，每秒结果数是按 outcome 对计数器 rate 求和；p95 是对按 le 求和的桶速率做 histogram_quantile，因此能正确聚合多个副本。有测试抓取真实端点并检查这些名称存在。告警是带 for 子句的 PromQL，要坦白阈值是笔记本默认值，且目前没有分布式链路追踪。",
      },
      followUps: [
        { en: "How would you turn this into an SLO with an error budget?", zh: "你会如何把它变成带错误预算的 SLO？" },
        { en: "What happens to your p99 when latency exceeds the top bucket?", zh: "延迟超过最高桶时，你的 p99 会怎样？" },
      ],
      refs: ["m15.registration-meters", "m15.prometheus-yml"],
      testIds: ["GroupEventObservabilityTests#prometheusScrapeExportsTheLabMetricNamesWithBuckets"],
    },
    {
      id: "q.m15.p99-meaning", category: "performance", difficulty: "foundation", format: "single", lessonId: "m15-percentiles-throughput",
      prompt: { en: "Using the perf-lab's nearest-rank method on 1000 samples, which sample is p99?", zh: "用 perf-lab 的最近秩方法处理 1000 个样本，p99 是哪个样本？" },
      options: [
        { id: "a", text: { en: "The 990th fastest (rank ceil(0.99 × 1000) = 990)", zh: "第 990 快的样本（rank ceil(0.99 × 1000) = 990）" }, correct: true, why: { en: "rank = ceil(p/100 × n), no interpolation.", zh: "rank = ceil(p/100 × n)，不插值。" } },
        { id: "b", text: { en: "The average of the slowest 10", zh: "最慢 10 个样本的平均值" }, correct: false, why: { en: "Percentiles are not averages.", zh: "百分位不是平均值。" } },
        { id: "c", text: { en: "An interpolation between the 989th and 990th", zh: "第 989 和第 990 个之间的插值" }, correct: false, why: { en: "That is another method; `stats.js` does not interpolate.", zh: "那是另一种方法；`stats.js` 不插值。" } },
      ],
      hints: [{ en: "Read the comment at the top of `stats.js`.", zh: "看 `stats.js` 顶部的注释。" }],
      explanation: { en: "Nearest-rank returns an observed sample; Prometheus' histogram_quantile returns an interpolated estimate.", zh: "最近秩返回观测样本；Prometheus 的 histogram_quantile 返回插值估计。" },
      refs: ["m15.stats-js"], testIds: ["stats.test.js#nearest-rank percentiles"],
    },
    {
      id: "q.m15.closed-open", category: "performance", difficulty: "l4", format: "multi", lessonId: "m15-percentiles-throughput",
      prompt: { en: "Which statements about S02 (synchronised burst) and S04 (k6 `ramping-arrival-rate`) are correct? (Select all.)", zh: "关于 S02（同步突发）和 S04（k6 `ramping-arrival-rate`），哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "S02 controls concurrency: N requests released at once", zh: "S02 控制的是并发：N 个请求同时放出" }, correct: true, why: { en: "Recorded `peakInFlight` equals the number of users.", zh: "记录的 `peakInFlight` 等于用户数。" } },
        { id: "b", text: { en: "S04 controls the arrival rate; k6 adds virtual users as needed", zh: "S04 控制的是到达率；k6 按需增加虚拟用户" }, correct: true, why: { en: "Open model; `droppedIterations` shows when VUs ran out.", zh: "开环模型；`droppedIterations` 显示 VU 何时不够用。" } },
        { id: "c", text: { en: "Higher S02 latency at 1000 users proves Redis is slow", zh: "S02 在 1000 用户时延迟更高，证明 Redis 慢" }, correct: false, why: { en: "Requests also queue in the generator, the VM and the edge on one laptop.", zh: "请求还会在同一台笔记本上的压测工具、虚拟机和边缘代理中排队。" } },
        { id: "d", text: { en: "A closed loop with few threads can hide queueing delay", zh: "线程很少的闭环会掩盖排队延迟" }, correct: true, why: { en: "Coordinated omission: slow responses delay the next request.", zh: "协同遗漏：慢响应推迟了下一个请求。" } },
      ],
      hints: [{ en: "Which input is fixed in each model?", zh: "每种模型中哪个输入是固定的？" }],
      explanation: { en: "Know which variable your load model fixes before you interpret latency.", zh: "解读延迟前，先弄清你的负载模型固定了哪个变量。" },
      refs: ["m15.k6-s04"],
    },
    {
      id: "q.m15.grafana-hikari", category: "performance", difficulty: "l4", format: "grafana", lessonId: "m15-percentiles-throughput",
      prompt: { en: "Dashboard 04, *Connections* (`hikaricp_connections_active`, `idle`, `pending`, `max`): during a read burst you see active = 10, idle = 0, pending = 25, max = 10. What is the most accurate reading?", zh: "仪表盘 04 的 *Connections*（`hikaricp_connections_active`、`idle`、`pending`、`max`）：读突发期间看到 active = 10、idle = 0、pending = 25、max = 10。最准确的解读是什么？" },
      options: [
        { id: "a", text: { en: "PostgreSQL is down", zh: "PostgreSQL 宕机了" }, correct: false, why: { en: "All 10 connections are active, so the database is answering.", zh: "10 个连接都处于活跃状态，说明数据库在响应。" } },
        { id: "b", text: { en: "The pool is saturated: 25 threads are waiting for a connection, so latency includes pool queueing", zh: "连接池已饱和：25 个线程在等连接，因此延迟中包含连接池排队时间" }, correct: true, why: { en: "`pending` counts threads waiting to borrow.", zh: "`pending` 统计等待借用连接的线程数。" } },
        { id: "c", text: { en: "Hikari is leaking connections", zh: "Hikari 在泄漏连接" }, correct: false, why: { en: "Possible, but nothing here shows connections never returned.", zh: "有可能，但这里没有任何迹象表明连接没有归还。" } },
      ],
      hints: [{ en: "What does `pending` measure?", zh: "`pending` 衡量的是什么？" }],
      explanation: { en: "Next step: check *Connection acquire time and timeouts*, and whether reads bypass the cache (origin loads). The cache's origin bulkhead (8 < 10) exists to stop rebuilds from taking every connection.", zh: "下一步：查看 *Connection acquire time and timeouts*，以及读取是否绕过了缓存（回源加载）。缓存的回源舱壁（8 < 10）正是为了防止重建占满所有连接。" },
      refs: ["m16.read-cache-yaml"],
    },
    {
      id: "q.m15.interview-latency", category: "performance", difficulty: "l5", format: "open", lessonId: "m15-percentiles-throughput",
      prompt: { en: "Interview: \"Your flash-crowd test shows p95 of 2.16 s at 1000 users. Is that acceptable, and what would you do?\"", zh: "面试：“你的瞬时洪峰测试在 1000 用户时 p95 为 2.16 秒。这能接受吗？你会怎么做？”" },
      hints: [{ en: "Context of the number, what it measures, correctness vs latency, next experiments.", zh: "数字的背景、它测的是什么、正确性与延迟、下一步实验。" }],
      explanation: { en: "Strong answers interpret before judging: client-side, synchronised burst, one laptop, invariants held, 3 × 502; then propose a measurement plan.", zh: "好的回答先解读再判断：客户端测量、同步突发、一台笔记本、不变量成立、3 个 502；然后提出测量计划。" },
      rubric: [
        { en: "Explain what was measured: client-side admission latency, nearest-rank, 1000 requests released within 7.7 ms", zh: "说明测了什么：客户端准入延迟、最近秩、1000 个请求在 7.7 ms 内放出" },
        { en: "Environment: one laptop, generator + SUT share CPU, emulated PostgreSQL, small JVMs", zh: "环境：一台笔记本、压测工具与被测系统共享 CPU、模拟运行的 PostgreSQL、小 JVM" },
        { en: "Correctness held (no oversell, 897 FULL), 3 edge 502s recorded as infrastructure errors", zh: "正确性成立（无超卖、897 个 FULL），3 个边缘 502 记为基础设施错误" },
        { en: "Compare with S01 baseline p95 10.3 ms and the 200/500 runs; queueing explains growth", zh: "与 S01 基线 p95 10.3 ms 以及 200/500 用户运行对比；排队解释了增长" },
        { en: "Next: separate generator from SUT, server-side histograms, arrival-rate tests, define an SLO before judging", zh: "下一步：分离压测工具与被测系统、服务端直方图、到达率测试、先定义 SLO 再判断" },
      ],
      commonMistakes: [
        { en: "Declaring it acceptable or unacceptable without an SLO", zh: "没有 SLO 就判定可接受或不可接受" },
        { en: "Ignoring that the load generator shares the machine", zh: "忽略压测工具与系统共用机器" },
      ],
      modelAnswer: {
        en: "\"First I'd say what it is: client-side latency for a thousand joins released within about eight milliseconds, on one laptop where the generator, Docker, PostgreSQL under emulation and two JVMs share the CPU. Correctness held — a hundred confirmed, 897 correctly rejected as full, no oversell — with three edge 502s that I'd investigate. The growth from 184 milliseconds at 200 users to 2.16 seconds at 1000 is queueing, not slow Redis: the baseline is about 10 milliseconds. Whether it's acceptable depends on an SLO we haven't defined. Next steps: run the generator on separate hardware, read server-side histograms to split service time from queueing, and use arrival-rate tests at realistic rates rather than one synchronised burst.\"",
        zh: "先说明这是什么：在一台笔记本上，约 8 毫秒内放出的 1000 次报名的客户端延迟，压测工具、Docker、模拟运行的 PostgreSQL 和两个 JVM 共用 CPU。正确性成立——100 个确认、897 个被正确拒绝为满员、无超卖——另有 3 个边缘 502 需要调查。从 200 用户的 184 毫秒增长到 1000 用户的 2.16 秒是排队造成的，不是 Redis 慢：基线约 10 毫秒。能否接受取决于尚未定义的 SLO。下一步：把压测工具放到独立硬件上，读取服务端直方图以区分服务时间和排队时间，并用真实速率的到达率测试替代一次同步突发。",
      },
      followUps: [
        { en: "How would Little's Law help you sanity-check these numbers?", zh: "利特尔法则如何帮助你检查这些数字是否合理？" },
        { en: "Where would you put a queue or rate limiter in front of admission?", zh: "你会在准入前的哪里放置队列或限流器？" },
      ],
    },
    {
      id: "q.m15.lag-vs-pending", category: "observability", difficulty: "intermediate", format: "predict", lessonId: "m15-lag-metrics",
      prompt: { en: "The lab sets `STOP_AFTER_READ`, then two users join and the consumer polls once. Predict `groupevent_stream_lag` and `groupevent_stream_pending`.", zh: "实验室设置 `STOP_AFTER_READ`，两个用户报名，消费者轮询一次。预测 `groupevent_stream_lag` 和 `groupevent_stream_pending`。" },
      options: [
        { id: "a", text: { en: "lag 2, pending 0", zh: "lag 2，pending 0" }, correct: false, why: { en: "That is `PAUSED_BEFORE_READ` (nothing read).", zh: "那是 `PAUSED_BEFORE_READ`（什么都没读）。" } },
        { id: "b", text: { en: "lag 0, pending 2", zh: "lag 0，pending 2" }, correct: true, why: { en: "`XREADGROUP` delivered both (lag 0) but nothing was acknowledged (pending 2).", zh: "`XREADGROUP` 投递了两条（lag 0），但都没确认（pending 2）。" } },
        { id: "c", text: { en: "lag 0, pending 0", zh: "lag 0，pending 0" }, correct: false, why: { en: "Nothing was processed or acknowledged.", zh: "什么都没被处理或确认。" } },
      ],
      hints: [{ en: "Delivered vs acknowledged.", zh: "已投递 vs 已确认。" }],
      explanation: { en: "`PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce` asserts exactly these values.", zh: "`PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce` 正是断言这些值。" },
      refs: ["m14.stop-after-read-test"], testIds: ["PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce"],
    },
    {
      id: "q.m15.grafana-slot", category: "debezium", difficulty: "l5", format: "grafana", lessonId: "m15-lag-metrics",
      prompt: { en: "Dashboard 08: *Retained WAL as % of max_slot_wal_keep_size* (`100 * pg_cdc_slot_retained_bytes / scalar(max(pg_settings_max_slot_wal_keep_size_bytes))`) climbs steadily for `dbz_cache_slot` and *Slot active* shows 0. Registrations still succeed. What is the right action?", zh: "仪表盘 08：`dbz_cache_slot` 的 *Retained WAL as % of max_slot_wal_keep_size*（`100 * pg_cdc_slot_retained_bytes / scalar(max(pg_settings_max_slot_wal_keep_size_bytes))`）持续上升，*Slot active* 显示 0。报名仍然成功。正确的做法是什么？" },
      options: [
        { id: "a", text: { en: "Drop the slot to free WAL immediately", zh: "立即删除复制槽以释放 WAL" }, correct: false, why: { en: "The alert text says never drop the slot as a shortcut — its position is lost.", zh: "告警文本明确说绝不要把删除复制槽当捷径——其位置会丢失。" } },
        { id: "b", text: { en: "Restore the Debezium connector (Kafka Connect) before retained WAL reaches the cap; the slot will release WAL once it is read", zh: "在保留 WAL 达到上限前恢复 Debezium 连接器（Kafka Connect）；复制槽被读取后会释放 WAL" }, correct: true, why: { en: "No reader on the slot is the cause; E08 shows WAL released after recovery.", zh: "复制槽没有读取者是原因；E08 显示恢复后 WAL 被释放。" } },
        { id: "c", text: { en: "Nothing — registrations still work", zh: "什么都不做——报名仍能工作" }, correct: false, why: { en: "At the cap the slot is invalidated and CDC needs a new snapshot.", zh: "达到上限后复制槽失效，CDC 需要重新快照。" } },
      ],
      hints: [{ en: "Read the annotations of `RetainedWalGrowthHigh`.", zh: "看 `RetainedWalGrowthHigh` 的注释。" }],
      explanation: { en: "Registrations do not depend on CDC (the domain outbox keeps rows), which is why the business path stays green while the pipeline is at risk.", zh: "报名不依赖 CDC（领域 outbox 保留了记录），所以业务路径保持正常，而管道处于风险中。" },
      refs: ["m15.alert-slot-lag", "m15.pg-slot-query"],
    },
    {
      id: "q.m15.dashboard-pick", category: "observability", difficulty: "foundation", format: "single", lessonId: "m15-grafana-dashboards",
      prompt: { en: "You suspect overselling. Which dashboard and panel give the authoritative answer?", zh: "你怀疑出现了超卖。哪个仪表盘、哪个面板给出权威答案？" },
      options: [
        { id: "a", text: { en: "02 — Join requests (range)", zh: "02——Join requests (range)" }, correct: false, why: { en: "Counts requests, not seats.", zh: "统计请求，而不是座位。" } },
        { id: "b", text: { en: "01 — Oversold seats (from PostgreSQL)", zh: "01——Oversold seats（来自 PostgreSQL）" }, correct: true, why: { en: "Invariant query on the source of truth; must be 0.", zh: "在权威数据源上的不变量查询；必须为 0。" } },
        { id: "c", text: { en: "05 — L1 hit ratio", zh: "05——L1 hit ratio" }, correct: false, why: { en: "Cache metrics say nothing about seats.", zh: "缓存指标与座位无关。" } },
      ],
      hints: [{ en: "Which store is authoritative?", zh: "哪个存储是权威的？" }],
      explanation: { en: "Business invariants are checked on PostgreSQL via postgres-exporter custom queries.", zh: "业务不变量通过 postgres-exporter 自定义查询在 PostgreSQL 上检查。" },
    },
    {
      id: "q.m15.k6-executor", category: "performance", difficulty: "intermediate", format: "truefalse", lessonId: "m15-k6-benchmark-limits",
      prompt: { en: "True or false: in `s04.js`, a `409 FULL` response fails the k6 check `no infrastructure error (5xx / timeout)`.", zh: "判断：在 `s04.js` 中，`409 FULL` 响应会让 k6 的 check `no infrastructure error (5xx / timeout)` 失败。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "The check is `r.status > 0 && r.status < 500`.", zh: "check 条件是 `r.status > 0 && r.status < 500`。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Expected business rejections pass; they are counted in `join_rejected_full`.", zh: "预期的业务拒绝会通过；它们计入 `join_rejected_full`。" } },
      ],
      hints: [{ en: "Read the comment above the check.", zh: "看 check 上方的注释。" }],
      explanation: { en: "\"Expected rejections are not failures\" — the same rule as the dashboards' error rate.", zh: "“预期的拒绝不是失败”——与仪表盘错误率的规则相同。" },
      refs: ["m15.k6-s04-check"],
    },
    {
      id: "q.m15.benchmark-claim", category: "performance", difficulty: "l4", format: "decision", lessonId: "m15-k6-benchmark-limits",
      prompt: { en: "Which résumé sentence is accurate for the recorded S04 run?", zh: "对于录制的 S04 运行，哪句简历描述是准确的？" },
      options: [
        { id: "a", text: { en: "\"Handles production traffic with 11 ms p95.\"", zh: "“以 11 ms p95 处理生产流量。”" }, correct: false, why: { en: "No production; one laptop.", zh: "没有生产环境；只是一台笔记本。" } },
        { id: "b", text: { en: "\"In a single-laptop Docker lab, a k6 arrival-rate test of 200 joins showed 11 ms client-side admission p95 with zero oversell.\"", zh: "“在单台笔记本的 Docker 实验室中，200 次报名的 k6 到达率测试显示客户端准入 p95 为 11 ms，零超卖。”" }, correct: true, why: { en: "States environment, load model, size and what was measured.", zh: "说明了环境、负载模型、规模和测量内容。" } },
        { id: "c", text: { en: "\"Scales linearly to 10× traffic.\"", zh: "“可线性扩展到 10 倍流量。”" }, correct: false, why: { en: "Nothing measured supports extrapolation; S02 shows latency growing with burst size.", zh: "没有任何测量支持外推；S02 显示延迟随突发规模增长。" } },
      ],
      hints: [{ en: "Read the `environment.note` in result.json.", zh: "看 result.json 中的 `environment.note`。" }],
      explanation: { en: "Honest wording survives follow-up questions; inflated wording collapses at the first one.", zh: "诚实的措辞经得起追问；夸大的措辞在第一个追问时就会崩塌。" },
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m15.p99", topic: "performance", front: { en: "What does P99 latency mean?", zh: "P99 延迟是什么意思？" }, back: { en: "99 % of requests completed within this time; 1 % were slower. It describes the tail that averages hide.", zh: "99% 的请求在此时间内完成；1% 更慢。它描述平均值掩盖的尾部。" }, example: { en: "S02, 1000 users: admission p99 2326.1 ms (nearest-rank, client side).", zh: "S02，1000 用户：准入 p99 为 2326.1 ms（最近秩，客户端）。" } },
    { id: "fc.m15.meter-types", topic: "observability", front: { en: "Counter vs Gauge vs Timer?", zh: "Counter、Gauge、Timer 的区别？" }, back: { en: "Counter: monotonic count (query with rate/increase). Gauge: current value (query directly). Timer: count + sum + max + optional histogram buckets for latency.", zh: "Counter：单调计数（用 rate/increase 查询）。Gauge：当前值（直接查询）。Timer：次数 + 总和 + 最大值 + 可选直方图桶，用于延迟。" }, ref: "m15.registration-meters" },
    { id: "fc.m15.histogram-quantile", topic: "observability", front: { en: "How do you compute p95 across replicas in PromQL?", zh: "PromQL 中如何跨副本计算 p95？" }, back: { en: "`histogram_quantile(0.95, sum by (le) (rate(x_seconds_bucket[w])))` — sum buckets first, keep `le`.", zh: "`histogram_quantile(0.95, sum by (le) (rate(x_seconds_bucket[w])))`——先对桶求和，保留 `le`。" } },
    { id: "fc.m15.rate-increase", topic: "observability", front: { en: "rate vs increase?", zh: "rate 与 increase 的区别？" }, back: { en: "`rate` = per-second average increase of a counter over a window; `increase` = total increase over the window. Both handle counter resets.", zh: "`rate` = 计数器在窗口内的每秒平均增量；`increase` = 窗口内的总增量。两者都能处理计数器重置。" } },
    { id: "fc.m15.lag-pending", topic: "redis-streams", front: { en: "Stream lag vs pending?", zh: "Stream lag 与 pending 的区别？" }, back: { en: "Lag: entries not yet delivered to the group. Pending: delivered but not acknowledged (recovered with XPENDING + XCLAIM).", zh: "lag：尚未投递给消费者组的消息。pending：已投递但未确认（用 XPENDING + XCLAIM 恢复）。" } },
    { id: "fc.m15.retained-wal", topic: "debezium", front: { en: "Why is retained WAL dangerous?", zh: "为什么保留的 WAL 很危险？" }, back: { en: "An unread replication slot pins WAL; it grows until `max_slot_wal_keep_size`, then the slot is invalidated (or, uncapped, the disk fills).", zh: "未被读取的复制槽钉住 WAL；它会一直增长到 `max_slot_wal_keep_size`，然后复制槽失效（若无上限则磁盘写满）。" } },
    { id: "fc.m15.arrival-rate", topic: "performance", front: { en: "Concurrency vs arrival rate in load tests?", zh: "压测中的并发与到达率？" }, back: { en: "Closed model fixes concurrency (N users loop); open model fixes arrival rate (requests/s regardless of responses). Open models reveal queueing.", zh: "闭环模型固定并发（N 个用户循环）；开环模型固定到达率（不论响应，按每秒请求数发送）。开环模型能揭示排队。" } },
    { id: "fc.m15.cardinality", topic: "observability", front: { en: "What is metric cardinality and why limit it?", zh: "什么是指标基数？为什么要限制？" }, back: { en: "The number of distinct label combinations = time series. Ids or user labels create unbounded series and exhaust Prometheus.", zh: "不同标签组合的数量 = 时间序列数。id 或用户标签会产生无界序列，耗尽 Prometheus。" }, ref: "m15.read-cache-metrics" },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m15-micrometer", en: "Micrometer", zh: "Micrometer", definition: { en: "The JVM metrics facade used by Spring Boot; code records meters once and a registry exports them (here: Prometheus).", zh: "Spring Boot 使用的 JVM 指标门面；代码记录一次指标，由注册表导出（这里是 Prometheus）。" }, projectExample: { en: "`Timer.builder(\"groupevent.admission\").publishPercentileHistogram()`.", zh: "`Timer.builder(\"groupevent.admission\").publishPercentileHistogram()`。" }, pronunciation: "my-CROM-it-er", lessonIds: ["m15-metrics-logs-traces", "m15-micrometer-prometheus-promql"] },
    { id: "g.m15-cardinality", en: "Cardinality (metrics)", zh: "基数（指标）", definition: { en: "The number of distinct time series a metric produces, i.e. distinct label-value combinations.", zh: "一个指标产生的不同时间序列数，即不同的标签值组合数。" }, projectExample: { en: "Labels limited to fixed words such as `outcome`, `layer`, `reason`.", zh: "标签限定为固定词，如 `outcome`、`layer`、`reason`。" }, lessonIds: ["m15-metrics-logs-traces"] },
    { id: "g.m15-histogram-quantile", en: "histogram_quantile", zh: "histogram_quantile", definition: { en: "PromQL function that estimates a quantile from cumulative bucket counters by linear interpolation inside a bucket.", zh: "PromQL 函数，通过在桶内线性插值，从累计桶计数器估算分位数。" }, projectExample: { en: "Join p95/p99 panels in dashboard 02.", zh: "仪表盘 02 中的报名 p95/p99 面板。" }, lessonIds: ["m15-micrometer-prometheus-promql"] },
    { id: "g.m15-rate-increase", en: "rate / increase", zh: "rate / increase", definition: { en: "PromQL functions over counters: per-second average increase, and total increase over a window; both handle resets.", zh: "作用于计数器的 PromQL 函数：每秒平均增量，以及窗口内总增量；两者都能处理重置。" }, projectExample: { en: "`sum by (outcome) (rate(groupevent_admission_total[$__rate_interval]))`.", zh: "`sum by (outcome) (rate(groupevent_admission_total[$__rate_interval]))`。" }, lessonIds: ["m15-micrometer-prometheus-promql"] },
    { id: "g.m15-percentile", en: "Percentile (p50/p95/p99)", zh: "百分位（p50/p95/p99）", definition: { en: "The value below which a given percentage of observations fall.", zh: "给定比例的观测值都不超过的那个值。" }, projectExample: { en: "Nearest-rank in `perf-lab/server/lib/stats.js`.", zh: "`perf-lab/server/lib/stats.js` 中的最近秩方法。" }, lessonIds: ["m15-percentiles-throughput"] },
    { id: "g.m15-arrival-rate", en: "Arrival rate (open model)", zh: "到达率（开环模型）", definition: { en: "A load model that sends requests at a fixed rate independent of response times.", zh: "一种与响应时间无关、按固定速率发送请求的负载模型。" }, projectExample: { en: "k6 `ramping-arrival-rate` in `perf-lab/k6/s04.js`.", zh: "`perf-lab/k6/s04.js` 中的 k6 `ramping-arrival-rate`。" }, lessonIds: ["m15-percentiles-throughput", "m15-k6-benchmark-limits"] },
    { id: "g.m15-hit-ratio", en: "Cache hit ratio", zh: "缓存命中率", definition: { en: "The share of reads served without going to the origin.", zh: "无需回源即可服务的读取占比。" }, projectExample: { en: "C04: 200 reads, 1 metadata load, 99.5 %.", zh: "C04：200 次读取、1 次元数据加载、99.5%。" }, lessonIds: ["m15-percentiles-throughput"] },
    { id: "g.m15-consumer-lag", en: "Consumer lag", zh: "消费者 lag", definition: { en: "How far a consumer is behind the producer, in records (backlog) or time.", zh: "消费者落后生产者的程度，以条数（积压）或时间衡量。" }, projectExample: { en: "`kafka_consumergroup_lag_sum`, `groupevent_stream_lag`.", zh: "`kafka_consumergroup_lag_sum`、`groupevent_stream_lag`。" }, lessonIds: ["m15-lag-metrics"] },
    { id: "g.m15-retained-wal", en: "Retained WAL", zh: "保留的 WAL", definition: { en: "Write-ahead log that PostgreSQL must keep because a replication slot has not yet consumed it.", zh: "因复制槽尚未消费而必须由 PostgreSQL 保留的预写日志。" }, projectExample: { en: "`pg_cdc_slot_retained_bytes`; E08 peak 1188 KiB.", zh: "`pg_cdc_slot_retained_bytes`；E08 峰值 1188 KiB。" }, lessonIds: ["m15-lag-metrics"] },
    { id: "g.m15-dashboard", en: "Grafana dashboard", zh: "Grafana 仪表盘", definition: { en: "A set of panels, each a PromQL query rendered as a time series, stat, table or heatmap.", zh: "一组面板，每个面板是一个渲染为时间序列、统计值、表格或热力图的 PromQL 查询。" }, projectExample: { en: "Ten provisioned dashboards in `deploy/perf-lab/grafana/dashboards/`.", zh: "`deploy/perf-lab/grafana/dashboards/` 中自动加载的十个仪表盘。" }, lessonIds: ["m15-grafana-dashboards"] },
    { id: "g.m15-coordinated-omission", en: "Coordinated omission", zh: "协同遗漏", definition: { en: "A measurement bias where a closed-loop generator sends fewer requests while the system is slow, hiding the latency real users would see.", zh: "一种测量偏差：闭环压测工具在系统变慢时发送更少请求，从而掩盖真实用户会看到的延迟。" }, projectExample: { en: "Avoided in S04 by k6's arrival-rate executor.", zh: "S04 通过 k6 的到达率执行器避免。" }, lessonIds: ["m15-k6-benchmark-limits"] },
  ],
}

export default bundle
