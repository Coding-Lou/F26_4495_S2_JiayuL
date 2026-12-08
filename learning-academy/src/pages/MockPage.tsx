import { useState } from "react"
import { T, U } from "../i18n/lang"
import { Page, Timer, RefLink, DataKindTag } from "../components/common"
import { QuestionCard } from "../components/QuestionCard"
import { mockSets, incidents, questionById } from "../content/registry"
import { actions, useProgress } from "../store/progress"
import type { IncidentScenario, MockInterviewSet } from "../content/schema"

const TIMES = [30, 60, 120, 300]

function Session({ set, onExit }: { set: MockInterviewSet; onExit: () => void }) {
  const qs = set.questionIds.map((id) => questionById.get(id)).filter((q): q is NonNullable<typeof q> => !!q)
  const [i, setI] = useState(0)
  const [secs, setSecs] = useState(120)
  const [conf, setConf] = useState(0)
  const q = qs[i]
  if (!q) return <p className="muted">—</p>
  const next = () => {
    actions.logInterview({ mode: `mock-${set.id}`, questionId: q.id, confidence: conf || undefined })
    setConf(0)
    setI((x) => x + 1)
  }
  return (
    <div data-testid="mock-session">
      <div className="row between">
        <span className="small muted">{set.id} · {i + 1} / {qs.length}</span>
        <div className="row">
          <div className="seg" role="group" aria-label="answer time">{TIMES.map((t) => <button key={t} type="button" aria-pressed={secs === t} onClick={() => setSecs(t)}>{t < 60 ? `${t}s` : `${t / 60}m`}</button>)}</div>
          <Timer seconds={secs} onDone={(sec) => actions.logInterview({ mode: `timed-${set.id}`, questionId: q.id, seconds: sec })} />
        </div>
      </div>
      <QuestionCard key={q.id} q={q} />
      <div className="panel">
        <div className="row">
          <strong><U k="confidence" /></strong>
          {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" className={`btn btn-sm ${conf === n ? "" : "btn-ghost"}`} onClick={() => setConf(n)} aria-pressed={conf === n}>{n}</button>)}
          <span className="small muted"><T v={{ en: "1 = could not answer · 5 = would answer this confidently in a real interview", zh: "1＝答不出 · 5＝真实面试中能自信回答" }} inline /></span>
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          {i < qs.length - 1 ? <button type="button" className="btn" onClick={next} data-testid="mock-next"><U k="next" /> →</button> : <button type="button" className="btn" onClick={() => { next(); onExit() }}><T v={{ en: "Finish session", zh: "结束本轮" }} inline /></button>}
          <button type="button" className="btn btn-ghost" onClick={onExit}><T v={{ en: "Exit", zh: "退出" }} inline /></button>
        </div>
      </div>
    </div>
  )
}

function Incident({ inc }: { inc: IncidentScenario }) {
  const [step, setStep] = useState(0)
  const [picked, setPicked] = useState<Record<number, number>>({})
  const done = step >= inc.steps.length
  const st = inc.steps[step]
  return (
    <div className="panel" data-testid="incident">
      <div className="row between"><h3 style={{ margin: 0 }}><T v={inc.title} inline /></h3><DataKindTag kind="simulated" /></div>
      <div className="callout-bad"><strong>ALERT</strong> — <T v={inc.alert} md inline /></div>
      {!done && st && (
        <div className="question">
          <div className="small muted">{step + 1} / {inc.steps.length}</div>
          <T v={st.prompt} md />
          <ul className="options">{st.options.map((o, i) => {
            const chosen = picked[step] === i, answered = picked[step] !== undefined
            return <li key={i}><label className={`option ${answered ? (o.correct ? "correct" : chosen ? "wrong" : "") : ""}`}><input type="radio" name={`${inc.id}-${step}`} disabled={answered} checked={chosen} onChange={() => setPicked((p) => ({ ...p, [step]: i }))} /><span><T v={o.text} md inline />{answered && <div className="why"><T v={o.why} md inline /></div>}</span></label></li>
          })}</ul>
          {picked[step] !== undefined && <button type="button" className="btn btn-sm" onClick={() => setStep((s) => s + 1)}><U k="stepNext" /> →</button>}
        </div>
      )}
      {done && (
        <div>
          <h4><T v={{ en: "Root cause", zh: "根本原因" }} inline /></h4><T v={inc.rootCause} md />
          <h4><T v={{ en: "Fix", zh: "修复" }} inline /></h4><T v={inc.fix} md />
          <h4><T v={{ en: "Prevention", zh: "预防" }} inline /></h4><T v={inc.prevention} md />
          <div className="chips">{inc.refs?.map((r) => <RefLink key={r} id={r} />)}</div>
          <p className="small"><T v={{ en: `Correct first choices: ${Object.entries(picked).filter(([s, i]) => inc.steps[Number(s)].options[i]?.correct).length} / ${inc.steps.length}`, zh: `首次选择正确：${Object.entries(picked).filter(([s, i]) => inc.steps[Number(s)].options[i]?.correct).length} / ${inc.steps.length}` }} inline /></p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { actions.logInterview({ mode: "incident", questionId: inc.id }); setStep(0); setPicked({}) }}><U k="retry" /></button>
        </div>
      )}
    </div>
  )
}

export function MockPage() {
  const p = useProgress()
  const [active, setActive] = useState<MockInterviewSet | null>(null)
  const [incident, setIncident] = useState<string | null>(null)
  return (
    <Page title={{ en: "Mock Interview Simulator", zh: "模拟面试" }} intro={{ en: "Structured sessions without any external AI. Answer out loud against the timer, reveal the model answer, tick the rubric points you actually covered, and rate your confidence. Mode E walks through simulated production incidents step by step.", zh: "不依赖任何外部 AI 的结构化练习。对着计时器大声回答，查看参考答案，勾选你真正讲到的要点，并给自己的信心打分。模式 E 逐步演练模拟的生产事故。" }}>
      {active ? <Session set={active} onExit={() => setActive(null)} /> : (
        <>
          <div className="grid-2">
            {mockSets.map((m) => (
              <div key={m.id} className="panel">
                <div className="eyebrow">Mode {m.id}</div>
                <h3 style={{ marginTop: 2 }}><T v={m.title} inline /></h3>
                <div className="small"><T v={m.focus} md /></div>
                <div className="row" style={{ marginTop: 8 }}>
                  <button type="button" className="btn btn-sm" onClick={() => setActive(m)} disabled={!m.questionIds.length} data-testid={`mock-start-${m.id}`}><U k="start" /> ({m.questionIds.length})</button>
                  <span className="small muted">{p.interviews.filter((r) => r.mode === `mock-${m.id}`).length} <T v={{ en: "answers practised", zh: "次作答" }} inline /></span>
                </div>
              </div>
            ))}
          </div>
          <h2><T v={{ en: "Mode E — Production incident drills", zh: "模式 E — 生产事故演练" }} inline /></h2>
          <div className="toolbar">{incidents.map((i) => <button key={i.id} type="button" className={`btn btn-sm ${incident === i.id ? "" : "btn-ghost"}`} onClick={() => setIncident(i.id)}><T v={i.title} inline /></button>)}</div>
          {incident && incidents.find((i) => i.id === incident) && <Incident key={incident} inc={incidents.find((i) => i.id === incident)!} />}
        </>
      )}
    </Page>
  )
}
