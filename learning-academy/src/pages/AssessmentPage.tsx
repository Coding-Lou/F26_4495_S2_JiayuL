import { useRef, useState } from "react"
import { Link } from "react-router-dom"
import { T, U, useLang } from "../i18n/lang"
import { Page, Bar } from "../components/common"
import { lessons, modules, questionById, resumeClaims, lessonById } from "../content/registry"
import { actions, useProgress } from "../store/progress"
import { knowledgeGaps, lessonStatus, moduleMastery, overall } from "../store/mastery"
import { CHECKLIST } from "./ResumePage"

function download(name: string, text: string, type = "application/json") {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function AssessmentPage() {
  const p = useProgress()
  const { u } = useLang()
  const file = useRef<HTMLInputElement>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [confirm, setConfirm] = useState("")
  const gaps = knowledgeGaps(p)
  const exportGaps = () => {
    const lines = ["# Knowledge gaps", "", `Exported ${new Date().toISOString()}`, ""]
    for (const g of gaps) lines.push(`- ${g.lessonId ? `${lessonById.get(g.lessonId)?.title.en} (${g.lessonId})` : `category ${g.category}`}: ${g.reason} ${g.detail}`)
    lines.push("", "## Incorrect questions", "")
    for (const [id, r] of Object.entries(p.quiz)) if (!r.lastCorrect && questionById.get(id)) lines.push(`- ${questionById.get(id)!.prompt.en} (${id}, wrong ${r.wrong}×)`)
    download("knowledge-gaps.md", lines.join("\n"), "text/markdown")
  }
  const exportChecklist = () => {
    const lines = ["# Interview revision checklist", ""]
    for (const c of resumeClaims) {
      lines.push(`## ${c.label}`, "", `> ${c.text}`, "")
      for (const k of CHECKLIST) lines.push(`- [${p.claims[c.id]?.[k.id] ? "x" : " "}] ${k.label.en}`)
      lines.push("")
    }
    lines.push("## Lessons not yet explainable in English", "")
    for (const l of lessons) if (!lessonStatus(l, p).english && l.spoken) lines.push(`- [ ] ${l.title.en} (${l.id})`)
    download("interview-checklist.md", lines.join("\n"), "text/markdown")
  }
  return (
    <Page title={{ en: "Personal Knowledge Assessment", zh: "个人知识评估" }} intro={{ en: "Your demonstrated readiness, measured against a documented rubric. It reflects what you have shown in this academy only and does not predict any interview outcome.", zh: "按照公开的评分规则衡量你已展示的准备度。它只反映你在本学院中的表现，不预测任何面试结果。" }}>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}><T v={{ en: "Readiness rubric", zh: "准备度评分规则" }} inline /></h3>
        <table className="data">
          <tbody>
            <tr><th>10%</th><td><U k="st_viewed" /> — <T v={{ en: "you opened the lesson", zh: "打开过课程" }} inline /></td></tr>
            <tr><th>20%</th><td><U k="st_understood" /> — <T v={{ en: "you answered the active-recall prompts and marked the lesson understood", zh: "完成主动回忆并标记为已理解" }} inline /></td></tr>
            <tr><th>30%</th><td><U k="st_quiz" /> — <T v={{ en: "latest attempt correct on ≥ 80% of the lesson's objective questions", zh: "课程客观题最近一次正确率 ≥ 80%" }} inline /></td></tr>
            <tr><th>20%</th><td><U k="st_implemented" /> — <T v={{ en: "you completed the coding exercise yourself (auto when a lesson has none)", zh: "独立完成编程练习（无练习的课程自动满足）" }} inline /></td></tr>
            <tr><th>20%</th><td><U k="st_english" /> — <T v={{ en: "you practised the spoken answers and can explain it in English", zh: "练习过口语回答，能用英语讲解" }} inline /></td></tr>
            <tr><th>=</th><td><U k="st_mastered" /> — <T v={{ en: "all five levels; reading alone never marks a topic mastered", zh: "五个层级全部满足；只阅读永远不会标记为已掌握" }} inline /></td></tr>
          </tbody>
        </table>
        <p className="small muted"><T v={{ en: "Self-marked levels depend on your honesty; the quiz level is the only automatically graded one.", zh: "自我标记的层级取决于你的诚实；只有测验层级是自动评分的。" }} inline /></p>
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}><U k="overall" />: {Math.round(overall(p) * 100)}%</h3>
        <table className="data"><tbody>{modules.map((m) => { const mm = moduleMastery(m.id, p); return <tr key={m.id}><td style={{ width: "45%" }}><Link to={`/module/${m.id}`}>{m.id.toUpperCase()} · <T v={m.title} inline /></Link></td><td><Bar value={mm.score} label={m.id} /></td><td className="small">{mm.mastered}/{mm.total}</td></tr> })}</tbody></table>
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}><U k="gaps" /> ({gaps.length})</h3>
        {gaps.length === 0 ? <p className="small muted">—</p> : <ul>{gaps.map((g, i) => <li key={i}>{g.lessonId ? <Link to={`/lesson/${g.lessonId}`}><T v={lessonById.get(g.lessonId)!.title} inline /></Link> : g.category} <span className="small muted">{g.reason} {g.detail}</span></li>)}</ul>}
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}><T v={{ en: "Your data", zh: "你的数据" }} inline /></h3>
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => download("academy-progress.json", actions.exportJson())} data-testid="export-json">{u("exportJson")}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => file.current?.click()}>{u("importJson")}</button>
          <input ref={file} type="file" accept="application/json,.json" hidden data-testid="import-file" onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            const r = actions.importJson(await f.text())
            setMsg(r.ok ? "Imported ✓ / 导入成功" : `Import failed / 导入失败: ${r.error}`)
            e.target.value = ""
          }} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportGaps}>{u("exportGaps")}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportChecklist}>{u("exportChecklist")}</button>
        </div>
        {msg && <p className="small" role="status">{msg}</p>}
        <hr />
        <p className="small">{u("resetConfirm")}</p>
        <div className="row">
          <input type="text" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="type RESET" data-testid="reset-input" />
          <button type="button" className="btn btn-danger btn-sm" disabled={confirm !== "RESET"} onClick={() => { actions.reset(); setConfirm(""); setMsg("Reset ✓ / 已重置") }} data-testid="reset-btn">{u("resetProgress")}</button>
        </div>
      </div>
    </Page>
  )
}
