import { useMemo, useState } from "react"
import { T, U, useLang } from "../i18n/lang"
import { Page, RefLink, useQueryParam } from "../components/common"
import { flashcards, flashcardById } from "../content/registry"
import { actions, useProgress } from "../store/progress"
import { useNow } from "../lib/useNow"
import { isDue, prioritize, recentlyForgotten, type Grade } from "../store/srs"

type Mode = "due" | "forgotten" | "all" | "notebook"

export function FlashcardsPage() {
  const p = useProgress()
  const { u } = useLang()
  const [cardParam] = useQueryParam("card")
  const [mode, setMode] = useState<Mode>("due")
  const [topic, setTopic] = useState("all")
  const [revealed, setRevealed] = useState(false)
  const [pinned, setPinned] = useState<string | null>(cardParam)
  const now = useNow(10_000)
  const topics = useMemo(() => [...new Set(flashcards.map((c) => c.topic))].sort(), [])
  const pool = flashcards.filter((c) => topic === "all" || c.topic === topic)
  const queue = mode === "due" ? prioritize(pool, p.cards, now)
    : mode === "forgotten" ? pool.filter((c) => recentlyForgotten(p.cards[c.id], now))
    : mode === "notebook" ? pool.filter((c) => (p.cards[c.id]?.lapses ?? 0) > 0).sort((a, b) => (p.cards[b.id]?.lapses ?? 0) - (p.cards[a.id]?.lapses ?? 0))
    : pool
  const card = (pinned && flashcardById.get(pinned)) || queue[0]
  const grade = (g: Grade) => {
    if (!card) return
    actions.gradeCard(card.id, g)
    setRevealed(false)
    setPinned(null)
  }
  const st = card ? p.cards[card.id] : undefined
  const counts = { due: prioritize(pool, p.cards, now).length, forgotten: pool.filter((c) => recentlyForgotten(p.cards[c.id], now)).length, notebook: pool.filter((c) => (p.cards[c.id]?.lapses ?? 0) > 0).length, all: pool.length }
  return (
    <Page title={{ en: "Flashcards & Spaced Repetition", zh: "记忆卡片与间隔重复" }} intro={{ en: "A simplified SM-2 scheduler: **Again** brings the card back in 10 minutes and counts a lapse; **Hard** grows the interval slowly; **Good** goes 1 day → 3 days → interval × ease; **Easy** jumps further and raises the ease. Cards you lapse on most come first. Review history is stored locally.", zh: "简化版 SM-2 调度：**重来**会在 10 分钟后再次出现并记一次遗忘；**困难**缓慢增加间隔；**良好**为 1 天 → 3 天 → 间隔 × 难度系数；**简单**跳得更远并提高系数。最常遗忘的卡片优先出现。复习记录保存在本地。" }}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="mode">
          {(["due", "forgotten", "notebook", "all"] as Mode[]).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); setRevealed(false); setPinned(null) }} data-testid={`fc-mode-${m}`}>
              {m === "due" ? u("dueToday") : m === "forgotten" ? u("forgotten") : m === "notebook" ? u("wrongQuestions") : u("all")} ({counts[m]})
            </button>
          ))}
        </div>
        <select value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="topic" data-testid="fc-topic"><option value="all">{u("all")}</option>{topics.map((t) => <option key={t}>{t}</option>)}</select>
      </div>
      {!card ? (
        <div className="panel"><T v={{ en: "Nothing to review here right now. 🎉", zh: "当前没有需要复习的卡片。🎉" }} inline /></div>
      ) : (
        <div className="flashcard" data-testid="flashcard" data-card={card.id}>
          <div className="chips"><span className="tag">{card.topic}</span>{st ? <span className="small muted">interval {st.interval}d · ease {st.ease} · lapses {st.lapses} · {isDue(st, now) ? "due" : `next ${new Date(st.due).toLocaleDateString()}`}</span> : <span className="tag tag-info">new</span>}</div>
          <div className="front"><T v={card.front} md /></div>
          {!revealed ? (
            <button type="button" className="btn" onClick={() => setRevealed(true)} data-testid="fc-reveal">{u("showAnswer")}</button>
          ) : (
            <>
              <T v={card.back} md />
              {card.example && <div className="note"><strong><T v={{ en: "In this project:", zh: "在本项目中：" }} inline /></strong> <T v={card.example} md inline /></div>}
              <div className="chips">{card.ref && <RefLink id={card.ref} />}{card.terms?.map((t) => <span key={t} className="tag">{t}</span>)}</div>
              <div className="grade-row">
                <button type="button" className="btn btn-danger" onClick={() => grade("again")} data-testid="fc-again">{u("again")}</button>
                <button type="button" className="btn btn-ghost" onClick={() => grade("hard")} data-testid="fc-hard">{u("hard")}</button>
                <button type="button" className="btn" onClick={() => grade("good")} data-testid="fc-good">{u("good")}</button>
                <button type="button" className="btn btn-ghost" onClick={() => grade("easy")} data-testid="fc-easy">{u("easy")}</button>
              </div>
            </>
          )}
        </div>
      )}
      <p className="small muted" style={{ marginTop: 10 }}>{flashcards.length} <T v={{ en: "cards in total", zh: "张卡片" }} inline /> · <U k="due" />: {counts.due}</p>
    </Page>
  )
}
