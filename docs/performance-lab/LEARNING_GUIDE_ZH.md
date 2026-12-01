# 性能与可靠性实验室：学习指南（中文）

这份指南配合 `docs/performance-lab/README.md` 使用。目标：让你能向教授解释"我们测了什么、怎么测、结果说明了什么、哪些事没有证明"。所有数字都来自 `perf-lab/recorded/` 里真实录制的运行（2026-11-30，Apple M4 笔记本，Docker 7.7 GiB），不是估算。

## 0. 先建立整体图

```
浏览器(Lab页面) → 编排器(perf-lab/server) → 真实 API(经 nginx edge :3000)→ Redis Lua + Stream → PostgreSQL
                         ↘ 只读验证器(psql / redis-cli)          activity-service → /actuator/prometheus → Prometheus → Grafana
```

- **Lab 页面**（`perf-lab/ui/`）：配置实验、看实时进度、读"业务不变量表"、导出、回放。
- **编排器**（`perf-lab/server/`，Node，无第三方依赖）：只暴露白名单操作；生成流量；故障注入；验证。
- **Grafana**：运维视角（速率、延迟、积压、JVM）。**验证器**：业务正确性的权威来源（直接读数据库，不信计数器）。

读代码的建议顺序：`docs/performance-lab/SPEC.md` → `perf-lab/server/scenarios/s02.js`（超卖）→ `perf-lab/server/lib/verifier.js`（不变量）→ `Project/Backend/activity-service/src/main/resources/redis/admit-group-event.lua`（原子准入）→ `GroupEventRegistrationConsumer.java`（恢复）→ `deploy/perf-lab/grafana/build_dashboards.py`。

## 1. 测试类型（别混淆）

| 术语 | 含义 | 本项目里的例子 |
|---|---|---|
| 负载测试 (load test) | 在预期范围内施加压力，看是否达标 | S01：20 用户 / 100 座位 |
| 并发测试 (concurrency test) | 很多请求**同时**到达，查正确性 | S02：200 人抢 10 个座位；S03：同一人 100 个并发请求 |
| 压力测试 (stress test) | 超过预期，找极限与失效方式 | S02 的 500/50、1000/100 预设（录制运行：500/50 与 1000/100 均 0 超卖） |
| 故障注入 (fault injection) | 故意制造故障，验证恢复 | S05（消费者停摆）、S06（事件被取消） |
| 恢复验证 (recovery verification) | 故障之后，已接受的工作是否完成且无重复 | S05 的不变量表 |

**关键点**：并发测试不能只把 k6 的 VU 数调大，VU 多不等于"同时"。S02 用"先连接好，再用一个循环一次性写出所有请求"，并记录**实测**峰值在途请求数（1000）和释放时间差（7.7 ms），而不是假设。

## 2. 性能指标

- **吞吐量 (throughput)**：单位时间完成的工作量。**RPS** = 每秒请求数。S02 1000 用户那次：平均 428.5 req/s，峰值 794。
- **延迟 (latency)**：一个请求花多久。看**分位数**而不是平均数：
  - **P50**：一半请求比它快（典型体验）。**P95**：95% 比它快。**P99**：99% 比它快（尾部，最慢的 1%）。
  - 平均值会被少数极慢请求"藏"起来，所以答辩时说 P95/P99。
  - 本实验区分两种延迟：**准入延迟**（发出请求到收到 202/409，毫秒级）和**履约延迟**（收到 202 到数据库里变成 CONFIRMED，秒级，因为是异步的）。
- **虚拟用户 (VU)**：k6 里模拟"同时在线的用户"。**到达率 (arrival rate)**：每秒新到的请求数，与 VU 数是两回事——到达率模型更接近真实网站（用户不会因为上个请求慢就少来）。S04 用 `ramping-arrival-rate`（`perf-lab/k6/s04.js`）。
- **业务拒绝 ≠ 系统错误**：满员返回 409 FULL 是**正确**结果。实验里 409 记为业务拒绝，只有 5xx、超时、连接错误才算基础设施错误。1000 人那次有 3 个 502，如实记为基础设施错误。

## 3. 监控：Prometheus、Grafana、Micrometer

- **Micrometer**：Spring Boot 里的指标库，应用里 `meters.counter(...)` 等调用产生指标；`/actuator/prometheus` 把它们按 Prometheus 文本格式暴露（本项目只暴露 `health` 和 `prometheus`，并且 nginx edge **不转发**这个路径）。
- **Prometheus**：定时（本实验 5 秒）去"拉取"(scrape) 指标并存成时间序列。配置：`deploy/perf-lab/prometheus/prometheus.yml`。
- **Grafana**：把 Prometheus 的数据画成面板。四个仪表盘由 `deploy/perf-lab/grafana/build_dashboards.py` 生成 JSON，自动加载（provisioning）。
- 三种指标类型：
  - **Counter（计数器）**：只增不减，例如 `groupevent_admission_total{outcome}`。看速率用 `rate()` / `increase()`。
  - **Gauge（仪表）**：当前状态，可升可降，例如 `groupevent_stream_pending`、`groupevent_stream_lag`。
  - **Histogram（直方图）**：把耗时分到桶里（`_bucket{le=...}`），用 `histogram_quantile(0.95, ...)` 算 P95，例如 `groupevent_registration_latency_seconds`（准入到落库）。
- **低基数 (low cardinality)**：指标标签不能放用户 ID、事件 ID、请求 ID，否则时间序列爆炸。所以"这个事件有没有超卖"不在 Prometheus 里，而由验证器和 PostgreSQL 查询给出。
- 完整指标表：`docs/performance-lab/METRICS.md`。

## 4. Redis Stream、消费者组、积压与 pending

`groupevent:registrations` 是一个 Stream（追加日志）。消费者组 `group-event-registration` 读取它：

- **Stream length**：Stream 里一共多少条（已确认的也不会自动删除）。
- **Lag（积压）**：还**没有交付**给消费者组的条目数。故障 A（读取前暂停）时 lag 会升到 30。
- **Pending entries（待确认条目）**：已经交付给某个消费者、但**还没 XACK** 的条目。故障 B（读完但没确认，模拟崩溃）时 pending 升到 30。
- **恢复**：超过 `min-idle`（实验室里设为 5 秒，应用默认 30 秒）的 pending 条目会被 `XPENDING` + `XCLAIM` 认领并重新处理；多次失败后进入死信流并把座位还回去。认领计数是 `groupevent_fulfillment_reclaimed_total`（S05-B 记录到 30）。
- 交付语义是**至少一次**（at-least-once）：同一条消息可能被处理两次，所以业务效果必须**幂等**（唯一索引 + 状态检查）。**我们没有声称 exactly-once。**

## 5. 业务不变量 (business invariants)

不变量是"无论怎样都必须成立"的规则。验证器（`perf-lab/server/lib/verifier.js`）在每次实验后直接只读查询 PostgreSQL 和 Redis：

1. **不超卖**：CONFIRMED 数 ≤ 容量。主要指标 `oversold = max(0, confirmed − capacity)`（所有记录的运行里都是 0）。
2. **无重复的有效注册**：同一用户同一事件只有一行有效记录。
3. **库存不为负**：Redis 剩余座位 ≥ 0。
4. **守恒（仅在系统静止后）**：`Redis 剩余 + CONFIRMED = 容量`，且 `seats_taken = CONFIRMED`。
   - 处理中途（异步未完成）**不能**断言守恒，否则会把正常的"最终一致"误判为错误。所以验证器先做有界轮询等待静止，超时则返回 **INCONCLUSIVE**。
5. **被接受的请求不丢失**：每个 202 最终是 CONFIRMED 或 FAILED，或被明确标为未完成。
6. **被拒绝的请求不消耗库存**。

三种结果：**PASS / FAIL / INCONCLUSIVE**。数据读不到时是 INCONCLUSIVE，绝不是 PASS——这是诚实性要求。

## 6. 八个实验一句话

| 编号 | 问题 | 实测（录制运行） |
|---|---|---|
| S01 | 正常负载是否正确 | 20/20 确认，准入 P95 10 ms，履约 P50 0.9 s |
| S02 | 同时抢座会不会超卖 | 200 人 / 10 座：10 确认、190 个 409、0 超卖；1000 人 / 100 座：100 确认、0 超卖、3 个 502 如实记录 |
| S03 | 同一人重复点击 | 105 个请求、1 个确认、104 个重复请求被幂等处理、0 个重复记录 |
| S04 | 高并发下性能与正确性 | 用 k6；录制运行 200/200 确认、0 超卖；消费者每秒约 10 条的上限使履约延迟随负载上升 |
| S05 | 消费者故障后恢复 | A：暂停读取，约 4.1 s 恢复；B：读后未确认，30 条被认领，约 4.4 s 恢复 |
| S06 | 永久失败后补偿 | 事件被取消 → 全部 FAILED/CANCELLED，库存回到 20/20，重复取消返回 204 且库存不变 |
| S07 | 不符合资格的事件 | 未开放/已关闭/已取消/已满都返回正确的 409，库存不变 |
| S08 | 取消后重新预订 | 释放一个座位，等待者确认，重复取消无效果 |

## 7. 故障注入怎么做才安全

- 故障开关只在 `ACTIVITY_PERF_LAB_ENABLED=true` 且配置了密钥时才存在（`Project/Backend/activity-service/.../perflab/`），默认关闭；nginx 不转发；只绑定本机回环端口；300 秒后自动恢复。
- 编排器总是在 `finally` 里把模式恢复为 `NONE` 并验证。点击 **Stop Experiment** 只会停止流量并恢复故障，**不会**取消已经被接受的注册。
- 它模拟的是"消费者读取/确认中断"，**不是**杀进程或断 Redis。别夸大。

## 8. 常用命令

```bash
export COMPOSE_PROJECT_NAME=outdoor-rc
scripts/demo-up.sh && scripts/perf-lab-up.sh      # 启动（只重启 activity-service）
node perf-lab/server/index.js                      # 打开 http://127.0.0.1:8099
scripts/perf-smoke.sh                              # 约一分钟的快速检查
scripts/perf-suite.sh [--large] [--only S02,S03]   # 全套实验
python3 deploy/perf-lab/grafana/check_panels.py --range 5m   # 每个面板的查询是否真的有数据
scripts/perf-lab-down.sh                           # 只停实验室，并还原 activity-service
```

## 8b. Multi-layer cache experiments (C01-C12)

The read path (L0 request scope -> L1 Caffeine -> L2 Redis -> L3 PostgreSQL) is explained in `docs/MULTI_LAYER_CACHE_DESIGN.md`. The experiments themselves (`perf-lab/server/scenarios/cache-a.js`, `cache-b.js`), the specification (`docs/performance-lab/SPEC.md`, section 5b) and the metrics (`otc_cache_*` in `METRICS.md`) live here. Key points: counters are cumulative since process start, so every number in a result is the **difference** between a before and an after snapshot; C05, C07, C10 and C11 need two replicas (`scripts/perf-lab-up.sh --instances 2`); every fault is simulated at the cache boundary (no process is killed and no network is cut).

## 9. 答辩时要主动说的局限

- 单台笔记本，不代表生产规模。
- PostgreSQL 在 Apple Silicon 上是模拟运行，内存紧张时会崩溃重启；有的运行因此是 INCONCLUSIVE / BLOCKED，我们保留了记录。
- 消费者每秒轮询一次、每批 10 条：约 10 条/秒的履约上限，是真实发现，不是调参。
- 延迟是客户端测量，高并发时包含生成器和 VM 自身的排队。
- 完整列表：`docs/performance-lab/LIMITATIONS.md`。
