import { useState } from "react"
import { T, U } from "../i18n/lang"
import { Page, CodeBlockView, LessonLink, TestLink, useQueryParam, Notes } from "../components/common"
import { exercises } from "../content/registry"
import { actions, useProgress } from "../store/progress"

export function ExercisesPage() {
  const p = useProgress()
  const [id, setId] = useQueryParam("ex")
  const ex = exercises.find((e) => e.id === id) ?? exercises[0]
  const [hints, setHints] = useState(0)
  const [sol, setSol] = useState(false)
  if (!ex) return <Page title={{ en: "Independent Coding Exercises", zh: "独立编程练习" }}><p className="muted">—</p></Page>
  return (
    <Page title={{ en: "Independent Coding Exercises", zh: "独立编程练习" }} intro={{ en: "Rebuild simplified versions of the core mechanisms yourself — never by editing production code. Java exercises run locally in `learning-academy/exercises/java` (JUnit, and Testcontainers where real infrastructure is needed); the browser does not execute Java, so results here are always self-reported.", zh: "自己重写核心机制的简化版——绝不修改生产代码。Java 练习在本地 `learning-academy/exercises/java` 中运行（JUnit，需要真实基础设施时用 Testcontainers）；浏览器不会执行 Java，所以这里的结果始终由你自己报告。" }}>
      <div className="split">
        <div className="split-left">
          {exercises.map((e, i) => <button key={e.id} type="button" className={`tree-item ${e.id === ex.id ? "active" : ""}`} onClick={() => { setId(e.id); setHints(0); setSol(false) }}>{i + 1}. <T v={e.title} inline /> {p.exercises[e.id]?.done ? "✅" : ""}<span className="mono">{e.id}</span></button>)}
        </div>
        <div data-testid="exercise">
          <h2 style={{ marginTop: 0 }}><T v={ex.title} inline /></h2>
          {ex.lessonId && <div className="chips"><LessonLink id={ex.lessonId} /></div>}
          <h3><T v={{ en: "Requirements", zh: "需求" }} inline /></h3><T v={ex.requirements} md />
          <h3><T v={{ en: "Constraints", zh: "约束" }} inline /></h3><ul>{ex.constraints.map((c, i) => <li key={i}><T v={c} md inline /></li>)}</ul>
          <div className="grid-2">
            <div className="panel"><h4 style={{ marginTop: 0 }}><T v={{ en: "Example", zh: "示例" }} inline /></h4><T v={ex.example} md /></div>
            <div className="panel"><h4 style={{ marginTop: 0 }}><T v={{ en: "Expected behaviour", zh: "预期行为" }} inline /></h4><T v={ex.expected} md /></div>
          </div>
          <h3><T v={{ en: "Starter code", zh: "起始代码" }} inline /></h3>
          <CodeBlockView block={ex.starter} />
          <h3><T v={{ en: "Run it locally", zh: "本地运行" }} inline /></h3><T v={ex.run} md />
          {ex.localPath && <p className="small muted">📁 learning-academy/{ex.localPath}</p>}
          <div className="row" style={{ margin: "10px 0" }}>
            {hints < ex.hints.length && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHints((h) => h + 1)} data-testid="ex-hint"><U k="hint" /> ({hints}/{ex.hints.length})</button>}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSol((s) => !s)} data-testid="ex-solution">{sol ? <U k="hideSolution" /> : <U k="showSolution" />}</button>
          </div>
          {hints > 0 && <ol className="small">{ex.hints.slice(0, hints).map((h, i) => <li key={i}><T v={h} md inline /></li>)}</ol>}
          {sol && <CodeBlockView block={ex.solution} />}
          <h3><U k="commonMistakes" /></h3><ul>{ex.commonBugs.map((b, i) => <li key={i}><T v={b} md inline /></li>)}</ul>
          {ex.relatedTests && ex.relatedTests.length > 0 && <><h3><T v={{ en: "How the project tests the real thing", zh: "项目如何测试真实实现" }} inline /></h3><div className="chips">{ex.relatedTests.map((t) => <TestLink key={t} id={t} />)}</div></>}
          <label className="check" style={{ fontWeight: 600, marginTop: 12 }}><input type="checkbox" checked={!!p.exercises[ex.id]?.done} onChange={(e) => actions.setExercise(ex.id, e.target.checked)} data-testid="ex-done" /><U k="markImplemented" /></label>
          <Notes k={`exercise:${ex.id}`} />
        </div>
      </div>
    </Page>
  )
}
