import { Link, useParams } from "react-router-dom"
import { T, U } from "../i18n/lang"
import { Page, Bar } from "../components/common"
import { lessonsOf, moduleById, modules } from "../content/registry"
import { useProgress } from "../store/progress"
import { lessonStatus, moduleMastery } from "../store/mastery"
import { NotFoundPage } from "./NotFoundPage"

export function PathPage() {
  const p = useProgress()
  return (
    <Page title={{ en: "Guided Learning Path", zh: "学习路径" }} intro={{ en: "Eighteen modules in dependency order. Each core lesson follows the same 15 steps: business problem → prerequisites → naive version → failure → solution → real source → tests → trade-offs → failure scenarios → recall → quiz → exercise → interview → spoken English → summary.", zh: "十八个模块按依赖顺序排列。每节核心课都遵循同样的 15 步：业务问题 → 前置知识 → 朴素实现 → 失败 → 正确方案 → 真实源码 → 测试 → 权衡 → 故障场景 → 回忆 → 测验 → 练习 → 面试 → 英语口语 → 总结。" }}>
      <p className="small"><Link to="/plans"><U k="navPlans" /> →</Link></p>
      {modules.map((m) => {
        const mm = moduleMastery(m.id, p)
        const ls = lessonsOf(m.id)
        return (
          <section key={m.id} className="panel">
            <div className="row between">
              <h2 style={{ margin: 0 }}><Link to={`/module/${m.id}`}>{m.id.toUpperCase()} · <T v={m.title} inline /></Link></h2>
              <span className="small muted">{ls.length} <U k="lessons" /> · {ls.reduce((s, l) => s + l.estMinutes, 0)} <U k="minutes" /></span>
            </div>
            <div className="muted small"><T v={m.summary} md /></div>
            <Bar value={mm.score} label={m.id} />
            <ol className="small" style={{ columns: 2, columnGap: 28, marginTop: 8 }}>
              {ls.map((l) => {
                const st = lessonStatus(l, p)
                return <li key={l.id}><Link to={`/lesson/${l.id}`}><T v={l.title} inline /></Link> {st.mastered ? "✅" : st.viewed ? "·" : ""} {l.depth === "core" && <span className="tag tag-accent">core</span>}</li>
              })}
            </ol>
          </section>
        )
      })}
    </Page>
  )
}

export function ModulePage() {
  const { id = "" } = useParams()
  const p = useProgress()
  const m = moduleById.get(id)
  if (!m) return <NotFoundPage />
  const ls = lessonsOf(m.id)
  return (
    <Page title={m.title} eyebrow={{ en: `Module ${m.id.slice(1)}`, zh: `模块 ${m.id.slice(1)}` }} intro={m.summary}>
      <nav className="crumbs"><Link to="/path"><U k="navPath" /></Link> › {m.id.toUpperCase()}</nav>
      <ul className="list-plain">
        {ls.map((l, i) => {
          const st = lessonStatus(l, p)
          return (
            <li key={l.id}>
              <div className="row between">
                <Link to={`/lesson/${l.id}`}><strong>{i + 1}. <T v={l.title} inline /></strong></Link>
                <span className="chips">
                  <span className="tag">{l.depth}</span>
                  <span className="tag">{l.estMinutes} <U k="minutes" /></span>
                  {st.mastered ? <span className="tag tag-ok"><U k="st_mastered" /></span> : st.understood ? <span className="tag tag-info"><U k="st_understood" /></span> : st.viewed ? <span className="tag"><U k="st_viewed" /></span> : null}
                </span>
              </div>
              <div className="small muted"><T v={l.businessProblem} md /></div>
            </li>
          )
        })}
      </ul>
      {ls.length === 0 && <p className="muted"><T v={{ en: "This module has no lessons in the current content build.", zh: "当前内容版本中该模块还没有课程。" }} inline /></p>}
    </Page>
  )
}
