import { useState } from "react"
import { T, U } from "../i18n/lang"
import { Page, Speak, Timer, LessonLink, useQueryParam } from "../components/common"
import { coach } from "../content/registry"
import { actions, useProgress } from "../store/progress"

export function CoachPage() {
  const p = useProgress()
  const [tid, setTid] = useQueryParam("t")
  const topic = coach.find((c) => c.id === tid) ?? coach[0]
  const [show, setShow] = useState<Record<string, boolean>>({})
  if (!topic) return <Page title={{ en: "English Interview Coach", zh: "英语面试教练" }}><p className="muted">—</p></Page>
  const toggle = (k: string) => setShow((s) => ({ ...s, [k]: !s[k] }))
  const level = p.english[topic.id] ?? 0
  return (
    <Page title={{ en: "English Interview Coach", zh: "英语面试教练" }} intro={{ en: "Concise, natural English for explaining this project in a Canadian interview. Practise each answer with it hidden first. Text-to-speech uses your browser's built-in voices when available; no microphone is needed.", zh: "用简洁自然的英语在加拿大面试中讲解本项目。每个回答先隐藏着练习。朗读功能使用浏览器自带语音（如可用）；不需要麦克风。" }}>
      <div className="split">
        <div className="split-left">
          {coach.map((c) => <button key={c.id} type="button" className={`tree-item ${c.id === topic.id ? "active" : ""}`} onClick={() => { setTid(c.id); setShow({}) }}><T v={c.title} inline />{p.english[c.id] ? <span className="mono">confidence {p.english[c.id]}/5</span> : null}</button>)}
        </div>
        <div>
          <h2 style={{ marginTop: 0 }}><T v={topic.title} inline /></h2>
          <div className="panel"><div className="bi-tag">中文解释</div><div lang="zh-CN">{topic.zhExplanation}</div></div>
          <div className="panel">
            <h4 style={{ marginTop: 0 }}><T v={{ en: "Essential terminology", zh: "核心术语" }} inline /></h4>
            <div className="chips">{topic.terms.map((t) => <span key={t.en} className="tag">{t.en} · {t.zh}</span>)}</div>
          </div>
          <div className="panel">
            <div className="row between"><h4 style={{ margin: 0 }}><T v={{ en: "Interview question", zh: "面试问题" }} inline /></h4><Speak text={topic.question} /></div>
            <p lang="en" style={{ fontSize: "1.05rem" }}>“{topic.question}”</p>
            <div className="row"><Timer seconds={60} onDone={(s) => actions.logInterview({ mode: "coach", questionId: topic.id, seconds: s })} /></div>
          </div>
          {([["simple", "Simple spoken answer", "简单口语回答"], ["intermediate", "Intermediate technical answer", "中级技术回答"], ["deep", "Detailed deep-dive answer", "深入详解回答"], ["followUp", "Likely follow-up question", "可能的追问"]] as const).map(([k, en, zh]) => (
            <div key={k} className="panel">
              <div className="row between">
                <h4 style={{ margin: 0 }}><T v={{ en, zh }} inline /></h4>
                <div className="row"><button type="button" className="btn btn-ghost btn-xs" onClick={() => toggle(k)} data-testid={`coach-${k}`}>{show[k] ? "Hide · 隐藏" : "Show · 显示"}</button><Speak text={topic[k]} /></div>
              </div>
              {show[k] && <p lang="en" className="spoken">{topic[k]}</p>}
            </div>
          ))}
          <div className="panel">
            <h4 style={{ marginTop: 0 }}><U k="commonMistakes" /></h4>
            <ul>{topic.mistakes.map((m, i) => <li key={i}><T v={m} md inline /></li>)}</ul>
            <h4><T v={{ en: "Phrases for trade-offs", zh: "讲权衡的常用句式" }} inline /></h4>
            <ul lang="en">{topic.phrases.map((ph) => <li key={ph}>{ph}</li>)}</ul>
          </div>
          <div className="panel row">
            <strong><U k="confidence" /></strong>
            {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" className={`btn btn-sm ${level === n ? "" : "btn-ghost"}`} aria-pressed={level === n} onClick={() => actions.setEnglish(topic.id, n)}>{n}</button>)}
          </div>
          <div className="chips">{topic.lessonIds?.map((l) => <LessonLink key={l} id={l} />)}</div>
        </div>
      </div>
    </Page>
  )
}
