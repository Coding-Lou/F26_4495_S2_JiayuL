import { useMemo, useState } from "react"
import type { Question } from "../content/schema"
import { T, U, useLang } from "../i18n/lang"
import { grade, isOpen, shuffledOrder } from "../lib/quiz"
import { actions, useProgress } from "../store/progress"
import { CodeBlockView, LessonLink, RefLink, TestLink } from "./common"

const ONE = new Set(["single", "predict", "findbug", "race", "txboundary", "recovery", "decision", "grafana", "truefalse"])

export function QuestionCard({ q, showMeta = true, onAnswered }: { q: Question; showMeta?: boolean; onAnswered?: (correct: boolean | null) => void }) {
  const { u, s } = useLang()
  const p = useProgress()
  const rec = p.quiz[q.id]
  const [chosen, setChosen] = useState<string[]>([])
  const [order, setOrder] = useState<number[]>(() => (q.orderItems ? shuffledOrder(q.orderItems.length, q.id) : []))
  const [text, setText] = useState("")
  const [submitted, setSubmitted] = useState<boolean | null | undefined>(undefined)
  const [revealed, setRevealed] = useState(false)
  const [hints, setHints] = useState(0)
  const [rubricChecked, setRubricChecked] = useState<boolean[]>(() => (q.rubric ?? []).map(() => false))
  const open = isOpen(q)
  const done = submitted !== undefined || revealed

  const submit = () => {
    if (open) {
      setRevealed(true)
      return
    }
    const answer = q.format === "order" ? { kind: "order" as const, order } : q.format === "complete" ? { kind: "text" as const, text } : { kind: "choice" as const, ids: chosen }
    const ok = grade(q, answer)
    setSubmitted(ok)
    if (ok !== null) actions.recordAnswer(q.id, ok)
    onAnswered?.(ok)
  }
  const reset = () => { setSubmitted(undefined); setRevealed(false); setChosen([]); setText(""); setHints(0); if (q.orderItems) setOrder(shuffledOrder(q.orderItems.length, q.id + Date.now())) }
  const move = (i: number, d: -1 | 1) => setOrder((o) => { const n = [...o]; const j = i + d; if (j < 0 || j >= n.length) return o; [n[i], n[j]] = [n[j], n[i]]; return n })
  const selfScore = useMemo(() => (q.rubric?.length ? rubricChecked.filter(Boolean).length / q.rubric.length : 0), [rubricChecked, q.rubric])

  return (
    <article className="question" data-qid={q.id} aria-label={s(q.prompt).slice(0, 80)}>
      {showMeta && (
        <div className="question-head">
          <span className="tag tag-accent">{q.format}</span>
          <span className="tag">{u(`diff_${q.difficulty}` as never)}</span>
          <span className="tag">{q.category}</span>
          {rec && <span className={`tag ${rec.lastCorrect ? "tag-ok" : "tag-bad"}`}>{rec.lastCorrect ? "✓" : "✗"} {rec.correct}/{rec.attempts}</span>}
        </div>
      )}
      <div className="question-prompt"><T v={q.prompt} md /></div>
      {q.code && <CodeBlockView block={q.code} />}

      {q.options && !open && (
        <ul className="options" role={ONE.has(q.format) ? "radiogroup" : "group"}>
          {q.options.map((o) => {
            const sel = chosen.includes(o.id)
            const cls = done ? (o.correct ? "correct" : sel ? "wrong" : "") : ""
            return (
              <li key={o.id}>
                <label className={`option ${cls}`}>
                  <input type={ONE.has(q.format) ? "radio" : "checkbox"} name={q.id} checked={sel} disabled={done}
                    onChange={() => setChosen((c) => (ONE.has(q.format) ? [o.id] : c.includes(o.id) ? c.filter((x) => x !== o.id) : [...c, o.id]))} />
                  <span>
                    <T v={o.text} md inline />
                    {done && <div className="why"><T v={o.why} md inline /></div>}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}

      {q.format === "order" && q.orderItems && (
        <ol className="order-list">
          {order.map((idx, i) => (
            <li key={idx} className={done ? (idx === i ? "option correct" : "option wrong") : ""}>
              <span className="grow"><T v={q.orderItems![idx]} md inline /></span>
              {!done && (
                <>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => move(i, -1)} aria-label="move up" disabled={i === 0}>↑</button>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => move(i, 1)} aria-label="move down" disabled={i === order.length - 1}>↓</button>
                </>
              )}
            </li>
          ))}
        </ol>
      )}

      {q.format === "complete" && (
        <input type="text" value={text} onChange={(e) => setText(e.target.value)} disabled={done} aria-label="answer" style={{ width: "100%", fontFamily: "var(--mono)" }} />
      )}

      {open && !revealed && (
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={s({ en: "Answer out loud or type your answer first, then reveal the model answer.", zh: "先大声回答或写下你的答案，再查看参考答案。" })} aria-label="your answer" />
      )}

      <div className="row" style={{ marginTop: 8 }}>
        {!done && <button type="button" className="btn" onClick={submit} disabled={!open && q.format !== "order" && q.format !== "complete" && chosen.length === 0} data-testid="q-submit">{open ? u("reveal") : u("submit")}</button>}
        {!done && hints < q.hints.length && <button type="button" className="btn btn-ghost" onClick={() => setHints((h) => h + 1)} data-testid="q-hint">{u("hint")} ({hints}/{q.hints.length})</button>}
        {!done && !open && <button type="button" className="btn btn-ghost" onClick={() => setRevealed(true)} data-testid="q-reveal">{u("reveal")}</button>}
        {done && <button type="button" className="btn btn-ghost" onClick={reset}>{u("retry")}</button>}
      </div>
      {hints > 0 && !done && (
        <ol className="small" style={{ marginTop: 8 }}>
          {q.hints.slice(0, hints).map((h, i) => <li key={i}><T v={h} md inline /></li>)}
        </ol>
      )}

      {submitted !== undefined && submitted !== null && (
        <div className={`result ${submitted ? "ok" : "bad"}`} role="status" data-testid="q-result">{submitted ? u("correct") : u("incorrect")}</div>
      )}

      {done && (
        <div style={{ marginTop: 10 }}>
          <h4><U k="explanation" /></h4>
          <T v={q.explanation} md />
          {open && q.modelAnswer && (<><h4><U k="modelAnswer" /></h4><T v={q.modelAnswer} md /></>)}
          {open && q.rubric && (
            <>
              <h4><U k="rubric" /></h4>
              {q.rubric.map((r, i) => (
                <label key={i} className="check"><input type="checkbox" checked={rubricChecked[i]} onChange={() => setRubricChecked((c) => c.map((x, j) => (j === i ? !x : x)))} /><T v={r} md inline /></label>
              ))}
              <div className="row small">
                <span className="muted"><T v={{ en: "Self-assessed coverage (your judgement, not automatic grading):", zh: "自评覆盖率（你自己的判断，不是自动评分）：" }} inline /> {Math.round(selfScore * 100)}%</span>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => actions.logInterview({ mode: "question", questionId: q.id, selfScore })}><T v={{ en: "Save practice", zh: "保存练习记录" }} inline /></button>
              </div>
            </>
          )}
          {q.commonMistakes && q.commonMistakes.length > 0 && (<><h4><U k="commonMistakes" /></h4><ul>{q.commonMistakes.map((m, i) => <li key={i}><T v={m} md inline /></li>)}</ul></>)}
          {q.followUps && q.followUps.length > 0 && (<><h4><U k="followUps" /></h4><ul>{q.followUps.map((m, i) => <li key={i}><T v={m} md inline /></li>)}</ul></>)}
          {(q.refs?.length || q.testIds?.length || q.lessonId) && (
            <div className="chips" style={{ marginTop: 8 }}>
              <span className="small muted"><U k="related" />:</span>
              {q.lessonId && <LessonLink id={q.lessonId} />}
              {q.refs?.map((r) => <RefLink key={r} id={r} />)}
              {q.testIds?.map((t) => <TestLink key={t} id={t} />)}
            </div>
          )}
        </div>
      )}
    </article>
  )
}
