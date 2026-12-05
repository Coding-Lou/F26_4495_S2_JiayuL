import { useMemo, useState } from "react"
import { T, U, useLang } from "../i18n/lang"
import { Page, useQueryParam } from "../components/common"
import { QuestionCard } from "../components/QuestionCard"
import { questions, questionById } from "../content/registry"
import { useProgress } from "../store/progress"
import type { Difficulty, QuestionCategory, QuestionFormat } from "../content/schema"

const PAGE = 15

export function QuestionsPage() {
  const p = useProgress()
  const { u, s } = useLang()
  const [qid, setQid] = useQueryParam("q")
  const [catParam] = useQueryParam("cat")
  const [wrongParam] = useQueryParam("wrong")
  const [cat, setCat] = useState<QuestionCategory | "all">((catParam as QuestionCategory) ?? "all")
  const [diff, setDiff] = useState<Difficulty | "all">("all")
  const [fmt, setFmt] = useState<QuestionFormat | "all">("all")
  const [wrongOnly, setWrongOnly] = useState(wrongParam === "1")
  const [unanswered, setUnanswered] = useState(false)
  const [text, setText] = useState("")
  const [page, setPage] = useState(0)
  const cats = useMemo(() => [...new Set(questions.map((q) => q.category))].sort(), [])
  const fmts = useMemo(() => [...new Set(questions.map((q) => q.format))].sort(), [])
  const list = questions.filter((q) =>
    (cat === "all" || q.category === cat) && (diff === "all" || q.difficulty === diff) && (fmt === "all" || q.format === fmt) &&
    (!wrongOnly || (p.quiz[q.id] && !p.quiz[q.id].lastCorrect)) && (!unanswered || !p.quiz[q.id]) &&
    (!text || `${q.prompt.en} ${q.prompt.zh} ${q.id}`.toLowerCase().includes(text.toLowerCase())))
  const single = qid ? questionById.get(qid) : undefined
  const answered = Object.keys(p.quiz).filter((k) => questionById.has(k)).length
  const correct = Object.entries(p.quiz).filter(([k, r]) => questionById.has(k) && r.lastCorrect).length
  return (
    <Page title={{ en: "Interview Question Bank", zh: "面试题库" }} intro={{ en: `${questions.length} questions across the curriculum. Answers stay hidden until you submit or explicitly reveal them. Objective questions are graded deterministically; open interview questions use a self-assessment rubric — a keyword matcher cannot grade a technical interview answer, so this site does not pretend to.`, zh: `覆盖整个课程的 ${questions.length} 道题。答案在你提交或主动查看前一直隐藏。客观题确定性评分；开放式面试题用自评要点——关键词匹配无法真正评判技术面试回答，所以本站不假装能做到。` }}>
      <p className="small muted"><U k="diffNote" /> · <T v={{ en: `Answered ${answered}, latest attempt correct ${correct}.`, zh: `已答 ${answered} 题，最近一次正确 ${correct} 题。` }} inline /></p>
      {single && (
        <div>
          <QuestionCard key={single.id} q={single} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQid(null)}><T v={{ en: "Back to the bank", zh: "返回题库" }} inline /></button>
          <hr />
        </div>
      )}
      <div className="toolbar">
        <input type="search" value={text} onChange={(e) => { setText(e.target.value); setPage(0) }} placeholder={u("search")} aria-label="search questions" />
        <select value={cat} onChange={(e) => { setCat(e.target.value as QuestionCategory | "all"); setPage(0) }} aria-label={u("category")} data-testid="filter-category"><option value="all">{u("category")}: {u("all")}</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <select value={diff} onChange={(e) => { setDiff(e.target.value as Difficulty | "all"); setPage(0) }} aria-label={u("difficulty")}><option value="all">{u("difficulty")}: {u("all")}</option>{(["foundation", "intermediate", "l4", "l5"] as const).map((d) => <option key={d} value={d}>{u(`diff_${d}`)}</option>)}</select>
        <select value={fmt} onChange={(e) => { setFmt(e.target.value as QuestionFormat | "all"); setPage(0) }} aria-label={u("format")}><option value="all">{u("format")}: {u("all")}</option>{fmts.map((f) => <option key={f} value={f}>{f}</option>)}</select>
        <label className="check small"><input type="checkbox" checked={wrongOnly} onChange={(e) => { setWrongOnly(e.target.checked); setPage(0) }} data-testid="filter-wrong" />{s({ en: "Incorrect-answer notebook", zh: "错题本" })}</label>
        <label className="check small"><input type="checkbox" checked={unanswered} onChange={(e) => { setUnanswered(e.target.checked); setPage(0) }} />{s({ en: "Unanswered only", zh: "只看未答" })}</label>
        <span className="small muted" data-testid="question-count">{list.length}</span>
      </div>
      {list.slice(page * PAGE, page * PAGE + PAGE).map((q) => <QuestionCard key={q.id} q={q} />)}
      {list.length === 0 && <p className="muted">{u("noResults")}</p>}
      {list.length > PAGE && (
        <div className="row">
          <button type="button" className="btn btn-ghost btn-sm" disabled={page === 0} onClick={() => setPage((x) => x - 1)}>←</button>
          <span className="small">{page + 1} / {Math.ceil(list.length / PAGE)}</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={(page + 1) * PAGE >= list.length} onClick={() => setPage((x) => x + 1)}>→</button>
        </div>
      )}
    </Page>
  )
}
