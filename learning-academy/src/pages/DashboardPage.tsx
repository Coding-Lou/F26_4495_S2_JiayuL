import { Link } from "react-router-dom"
import { T, U, useLang } from "../i18n/lang"
import { Page, Bar } from "../components/common"
import { flashcards, lessonById, lessons, moduleById, modules, questionById, resumeClaims } from "../content/registry"
import { actions, useProgress } from "../store/progress"
import { currentStage, knowledgeGaps, lessonStatus, moduleMastery, overall, recommend, remainingMinutes, wrongQuestionIds } from "../store/mastery"
import { isDue } from "../store/srs"
import type { Goal } from "../content/schema"
import { CHECKLIST } from "./ResumePage"
import { useNow } from "../lib/useNow"

const GOALS: Goal[] = ["capstone", "intermediate", "l4", "l5", "mastery"]

export function DashboardPage() {
  const p = useProgress()
  const { u } = useLang()
  const rec = recommend(p, 3)
  const stage = currentStage(p)
  const gaps = knowledgeGaps(p).slice(0, 6)
  const wrong = wrongQuestionIds(p).slice(0, 6)
  const now = useNow()
  const due = flashcards.filter((c) => isDue(p.cards[c.id], now)).length
  const seenCards = flashcards.filter((c) => p.cards[c.id] && isDue(p.cards[c.id], now)).length
  const remain = remainingMinutes(p, p.goal)
  const resumeItems = resumeClaims.length * CHECKLIST.length
  const resumeDone = resumeClaims.reduce((n, c) => n + CHECKLIST.filter((k) => p.claims[c.id]?.[k.id]).length, 0)
  const counts = { viewed: 0, understood: 0, quiz: 0, implemented: 0, english: 0, mastered: 0 }
  for (const l of lessons) {
    const s = lessonStatus(l, p)
    if (s.viewed) counts.viewed++
    if (s.understood) counts.understood++
    if (s.quizPassed && Object.keys(p.quiz).some((q) => l.quizIds.includes(q))) counts.quiz++
    if (s.implemented && l.exerciseId) counts.implemented++
    if (s.english) counts.english++
    if (s.mastered) counts.mastered++
  }
  return (
    <Page title={{ en: "Learning Dashboard", zh: "学习仪表盘" }} eyebrow={{ en: "Backend Engineering Academy — Outdoor Trip Companion", zh: "后端工程学院 — Outdoor Trip Companion" }}
      intro={{ en: "Everything here is built from this repository's real source, tests and recorded experiments. Progress is personal and stored only in this browser; the readiness numbers measure what you have demonstrated here, not hiring outcomes.", zh: "这里的所有内容都来自本仓库的真实源码、测试和录制的实验。进度是个人的，只保存在本浏览器中；准备度只衡量你在这里展示过的能力，不代表招聘结果。" }}>
      <div className="panel">
        <div className="row between">
          <label className="row"><strong><U k="objective" /></strong>
            <select value={p.goal} onChange={(e) => actions.setGoal(e.target.value as Goal)} data-testid="goal-select">
              {GOALS.map((g) => <option key={g} value={g}>{u(`goal_${g}` as never)}</option>)}
            </select>
          </label>
          <span className="small muted"><T v={{ en: "Changes priorities only — the full curriculum stays available.", zh: "只改变优先级——完整课程仍然可用。" }} inline /></span>
        </div>
      </div>

      <div className="grid-3" style={{ marginTop: 14 }}>
        <div className="panel"><div className="stat-label"><U k="overall" /></div><div className="stat">{Math.round(overall(p) * 100)}%</div><Bar value={overall(p)} label="overall" /></div>
        <div className="panel"><div className="stat-label"><U k="stage" /></div><div className="stat" style={{ fontSize: "1.1rem" }}>{stage.moduleId ? <Link to={`/module/${stage.moduleId}`}>{stage.moduleId.toUpperCase()} · <T v={moduleById.get(stage.moduleId)!.title} inline /></Link> : "—"}</div></div>
        <div className="panel"><div className="stat-label"><U k="remaining" /></div><div className="stat">{Math.round(remain / 60)} h</div><div className="small muted"><T v={{ en: `for priority-1/2 modules of your objective, at ${p.dailyHours} h/day ≈ ${Math.ceil(remain / 60 / p.dailyHours)} days`, zh: `针对目标的 1/2 级优先模块，每天 ${p.dailyHours} 小时约需 ${Math.ceil(remain / 60 / p.dailyHours)} 天` }} inline /></div></div>
      </div>

      <div className="panel" style={{ marginTop: 14 }}>
        <h3><T v={{ en: "Mastery levels across lessons", zh: "各课程的掌握层级" }} inline /></h3>
        <div className="chips">
          <span className="tag"><U k="st_viewed" />: {counts.viewed}</span>
          <span className="tag"><U k="st_understood" />: {counts.understood}</span>
          <span className="tag"><U k="st_quiz" />: {counts.quiz}</span>
          <span className="tag"><U k="st_implemented" />: {counts.implemented}</span>
          <span className="tag"><U k="st_english" />: {counts.english}</span>
          <span className="tag tag-ok"><U k="st_mastered" />: {counts.mastered}</span>
          <span className="muted small">/ {lessons.length} <U k="lessons" /></span>
        </div>
      </div>

      <div className="grid-2" style={{ marginTop: 14 }}>
        <div className="panel">
          <h3><U k="recommended" /></h3>
          <ol>
            {rec.map((l) => <li key={l.id}><Link to={`/lesson/${l.id}`} data-testid="recommended-lesson"><T v={l.title} inline /></Link> <span className="small muted">{l.moduleId.toUpperCase()} · {l.estMinutes} <U k="minutes" /></span></li>)}
          </ol>
        </div>
        <div className="panel">
          <h3><U k="recent" /></h3>
          {p.recent.length === 0 ? <p className="muted small"><T v={{ en: "Nothing yet. Start with Module 00.", zh: "还没有学习记录。从模块 00 开始。" }} inline /></p> : (
            <ul>{p.recent.slice(0, 6).map((id) => lessonById.get(id) && <li key={id}><Link to={`/lesson/${id}`}><T v={lessonById.get(id)!.title} inline /></Link></li>)}</ul>
          )}
        </div>
        <div className="panel">
          <h3><U k="gaps" /></h3>
          {gaps.length === 0 ? <p className="muted small"><T v={{ en: "No gaps detected yet — gaps appear after quiz attempts.", zh: "暂未发现薄弱点——做过测验后才会显示。" }} inline /></p> : (
            <ul>{gaps.map((g, i) => <li key={i}>{g.lessonId ? <Link to={`/lesson/${g.lessonId}`}><T v={lessonById.get(g.lessonId)!.title} inline /></Link> : <Link to={`/questions?cat=${g.category}`}>{g.category}</Link>} <span className="small muted">{g.reason} {g.detail}</span></li>)}</ul>
          )}
        </div>
        <div className="panel">
          <h3><U k="wrongQuestions" /></h3>
          {wrong.length === 0 ? <p className="muted small">—</p> : <ul>{wrong.map((id) => questionById.get(id) && <li key={id}><Link to={`/questions?q=${id}`}><T v={questionById.get(id)!.prompt} inline /></Link></li>)}</ul>}
          <Link to="/questions?wrong=1" className="small"><T v={{ en: "Open the incorrect-answer notebook", zh: "打开错题本" }} inline /> →</Link>
        </div>
        <div className="panel">
          <h3><U k="due" /></h3>
          <div className="stat">{due}</div>
          <div className="small muted"><T v={{ en: `${seenCards} reviewed cards due, ${due - seenCards} new`, zh: `${seenCards} 张已复习卡片到期，${due - seenCards} 张新卡片` }} inline /></div>
          <Link to="/flashcards" className="small"><U k="navFlashcards" /> →</Link>
        </div>
        <div className="panel">
          <h3><U k="resumeReadiness" /></h3>
          <Bar value={resumeItems ? resumeDone / resumeItems : 0} label="resume" />
          <div className="small muted">{resumeDone} / {resumeItems} <T v={{ en: "defence checklist items", zh: "项答辩清单" }} inline /></div>
          <Link to="/resume" className="small"><U k="navResume" /> →</Link>
        </div>
      </div>

      <div className="panel" style={{ marginTop: 14 }}>
        <h3><U k="moduleMastery" /></h3>
        <table className="data">
          <tbody>
            {modules.map((m) => {
              const mm = moduleMastery(m.id, p)
              return (
                <tr key={m.id}>
                  <td style={{ width: "45%" }}><Link to={`/module/${m.id}`}>{m.id.toUpperCase()} · <T v={m.title} inline /></Link> {m.priority[p.goal] === 1 && <span className="tag tag-accent">P1</span>}</td>
                  <td><Bar value={mm.score} label={m.id} /></td>
                  <td className="small muted" style={{ width: 90 }}>{mm.mastered}/{mm.total}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="panel" style={{ marginTop: 14 }}>
        <h3><U k="interviewHistory" /></h3>
        {p.interviews.length === 0 ? <p className="muted small"><T v={{ en: "No practice recorded yet. Try the Mock Interview or a lesson's spoken-answer timer.", zh: "暂无练习记录。试试模拟面试或课程中的口语计时。" }} inline /></p> : (
          <ul className="small">{p.interviews.slice(-8).reverse().map((r, i) => <li key={i}>{new Date(r.at).toLocaleString()} — {r.mode}{r.questionId ? ` · ${r.questionId}` : ""}{r.selfScore !== undefined ? ` · self ${Math.round(r.selfScore * 100)}%` : ""}{r.confidence ? ` · confidence ${r.confidence}/5` : ""}{r.seconds ? ` · ${r.seconds}s` : ""}</li>)}</ul>
        )}
      </div>
    </Page>
  )
}
