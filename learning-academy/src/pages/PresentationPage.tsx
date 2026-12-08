import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { T } from "../i18n/lang"
import { Page, LessonLink, DataKindTag } from "../components/common"
import { mockSets, questionById, plans, lessonById, diagrams } from "../content/registry"
import { loadRuns, latestByScenario, type RunRecord } from "../lib/data"
import { useProgress } from "../store/progress"
import type { L } from "../content/schema"

const OUTLINE: { title: L; points: L; lessons: string[]; diagram?: string; experiments?: string[] }[] = [
  { title: { en: "1. The product and the problem", zh: "1. 产品与问题" }, points: { en: "Outdoor trip planning journey; Group Events with limited seats; why a burst of joins on one event is the core engineering challenge.", zh: "户外出行规划流程；名额有限的 Group Events；为什么同一活动上的突发报名是核心工程挑战。" }, lessons: ["m00-product", "m00-registration-problem"], diagram: "dg-01" },
  { title: { en: "2. Registration: atomic admission", zh: "2. 报名：原子准入" }, points: { en: "Redis Lua admission (duplicate → meta → window → counter → DECR/SADD/XADD); 202 QUEUED, never optimistic confirmation.", zh: "Redis Lua 准入（重复 → 元数据 → 窗口 → 计数器 → DECR/SADD/XADD）；返回 202 QUEUED，绝不乐观确认。" }, lessons: ["m05-lua-admission"], diagram: "dg-04", experiments: ["S02", "S05"] },
  { title: { en: "3. Reliable asynchronous fulfillment", zh: "3. 可靠的异步履约" }, points: { en: "Redis Streams consumer group, idempotent fulfillment with a conditional UPDATE, XCLAIM recovery, dead letters and compensation.", zh: "Redis Streams 消费者组、带条件 UPDATE 的幂等履约、XCLAIM 恢复、死信与补偿。" }, lessons: ["m06-consumer-loop", "m06-pending-recovery", "m07-compensation"], diagram: "dg-05" },
  { title: { en: "4. Multi-layer read path", zh: "4. 多级读路径" }, points: { en: "Request scope → Caffeine → Redis → PostgreSQL; single-flight against stampedes; version fencing against stale populations.", zh: "请求级 → Caffeine → Redis → PostgreSQL；用 single-flight 防击穿；用版本栅栏防过期回填。" }, lessons: ["m08-four-layer-read-path", "m09-local-single-flight", "m10-version-fence"], diagram: "dg-08", experiments: ["C04"] },
  { title: { en: "5. Event-driven architecture", zh: "5. 事件驱动架构" }, points: { en: "Transactional outbox → Debezium → Kafka → notification-service inbox; effectively-once business effects, not exactly-once delivery.", zh: "事务性 Outbox → Debezium → Kafka → notification-service Inbox；业务效果恰好一次，而非投递恰好一次。" }, lessons: ["m13-domain-outbox", "m13-inbox-idempotent-consumer"], diagram: "dg-14", experiments: ["E04"] },
  { title: { en: "6. How we know it works", zh: "6. 我们如何知道它是对的" }, points: { en: "Testcontainers integration tests, deterministic concurrency tests, fault injection, and the Performance & Reliability Lab with recorded runs.", zh: "Testcontainers 集成测试、确定性并发测试、故障注入，以及带录制数据的性能与可靠性实验室。" }, lessons: ["m14-concurrency-tests", "m14-fault-injection"] },
  { title: { en: "7. Limitations and future work", zh: "7. 局限与未来工作" }, points: { en: "Single laptop and single Kafka broker; no maximum capacity claim; config-only Kubernetes; known gaps from the design docs.", zh: "单台笔记本、单个 Kafka Broker；不声称最大容量；Kubernetes 仅有配置；设计文档中记录的已知缺口。" }, lessons: ["m16-sli-slo-capacity", "m15-k6-benchmark-limits"] },
]

export function PresentationPage() {
  useProgress()
  const [runs, setRuns] = useState<Map<string, RunRecord> | null>(null)
  useEffect(() => { loadRuns().then((r) => setRuns(latestByScenario(r))) }, [])
  const planA = plans.find((p) => p.id === "A")
  const profQs = (mockSets.find((m) => m.id === "F")?.questionIds ?? []).map((id) => questionById.get(id)).filter(Boolean)
  return (
    <Page title={{ en: "Capstone Presentation Preparation", zh: "毕业项目答辩准备" }} intro={{ en: "A talk outline tied to lessons, diagrams and recorded evidence, a demo checklist, and the professor Q&A set.", zh: "与课程、架构图和录制证据关联的演讲提纲、演示清单，以及教授问答题集。" }}>
      <h2><T v={{ en: "Talk outline", zh: "演讲提纲" }} inline /></h2>
      {OUTLINE.map((s, i) => (
        <div key={i} className="panel">
          <h3 style={{ marginTop: 0 }}><T v={s.title} inline /></h3>
          <T v={s.points} md />
          <div className="chips">
            {s.lessons.filter((l) => lessonById.has(l)).map((l) => <LessonLink key={l} id={l} />)}
            {s.diagram && diagrams.some((d) => d.id === s.diagram) && <Link className="tag" to={`/architecture?d=${s.diagram}`}>📐 {s.diagram}</Link>}
            {s.experiments?.map((e) => { const r = runs?.get(e); return <Link key={e} className={`tag ${r?.status === "PASS" ? "tag-ok" : r ? "tag-warn" : ""}`} to={`/perf?exp=${e}`}>{e}{r ? ` · ${r.status}` : ""}</Link> })}
            {s.experiments && <DataKindTag kind="recorded" />}
          </div>
        </div>
      ))}
      <h2><T v={{ en: "Demo checklist", zh: "演示清单" }} inline /></h2>
      <div className="panel">
        <ol className="small">
          <li><T v={{ en: "Start the Local Demo: `scripts/demo-up.sh` (separate Compose project `outdoor-demo`; see `deploy/local-demo/README.md`).", zh: "启动本地演示：`scripts/demo-up.sh`（独立的 Compose 项目 `outdoor-demo`；见 `deploy/local-demo/README.md`）。" }} md inline /></li>
          <li><T v={{ en: "Show the homepage Upcoming adventures and an event detail without signing in; then Join → sign in → Register explicitly.", zh: "未登录时展示首页 Upcoming adventures 和活动详情；然后 Join → 登录 → 主动点击 Register。" }} md inline /></li>
          <li><T v={{ en: "Open the Performance Lab and run or show a recorded registration scenario; point at the invariants table, not only latency.", zh: "打开性能实验室，运行或展示一个已录制的报名场景；重点讲不变量表，而不只是延迟。" }} md inline /></li>
          <li><T v={{ en: "Have the Grafana registration-correctness dashboard ready; explain one panel's PromQL.", zh: "准备好 Grafana 报名正确性仪表盘；能讲清一个面板的 PromQL。" }} md inline /></li>
          <li><T v={{ en: "Prepare a fallback: screenshots of recorded runs in case Docker misbehaves during the demo.", zh: "准备备用方案：录制运行的截图，以防演示时 Docker 出问题。" }} md inline /></li>
          <li><T v={{ en: "State limitations proactively: one laptop, one broker, no production deployment.", zh: "主动说明局限：一台笔记本、一个 Broker、没有生产部署。" }} md inline /></li>
        </ol>
      </div>
      {planA && <p><Link className="btn btn-sm" to="/plans">📅 <T v={planA.title} inline /></Link></p>}
      <h2><T v={{ en: "Professor Q&A practice", zh: "教授问答练习" }} inline /></h2>
      <div className="panel">
        {profQs.length ? <ol>{profQs.map((q) => <li key={q!.id}><Link to={`/questions?q=${q!.id}`}><T v={q!.prompt} inline /></Link></li>)}</ol> : <p className="small muted">—</p>}
        <Link className="btn btn-sm" to="/mock"><T v={{ en: "Run mode F in the Mock Interview", zh: "在模拟面试中进行模式 F" }} inline /></Link>
      </div>
    </Page>
  )
}
