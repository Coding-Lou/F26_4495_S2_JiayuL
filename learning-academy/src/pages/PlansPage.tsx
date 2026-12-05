import { Link } from "react-router-dom"
import { T, U } from "../i18n/lang"
import { Page } from "../components/common"
import { plans, lessonById } from "../content/registry"
import { actions, useProgress } from "../store/progress"
import { knowledgeGaps, lessonStatus } from "../store/mastery"
import { schedulePlan } from "../store/plan"
import { useNow } from "../lib/useNow"
import type { Lesson } from "../content/schema"

export function PlansPage() {
  const p = useProgress()
  const now = useNow(60_000)
  const active = plans.find((x) => x.id === p.activePlan) ?? null
  const gaps = new Set(knowledgeGaps(p).map((g) => g.lessonId).filter((x): x is string => !!x))
  const mastered = new Set(Object.keys(p.lessons).filter((id) => lessonById.get(id) && lessonStatus(lessonById.get(id)!, p).mastered))
  const days = active ? schedulePlan(active.lessonIds.map((id) => lessonById.get(id)).filter((l): l is Lesson => !!l), p.dailyHours, { skip: mastered, boost: gaps }) : []
  const dayIndex = p.planStart ? Math.max(0, Math.floor((now - new Date(p.planStart).getTime()) / 86_400_000)) : 0
  return (
    <Page title={{ en: "Personalized Learning Plans", zh: "个性化学习计划" }} intro={{ en: "Pick a plan and your daily study time. The schedule skips lessons you have mastered and pulls lessons with quiz gaps forward. Completing a plan builds skill; it does not guarantee an offer.", zh: "选择计划和每天的学习时间。日程会跳过已掌握的课程，并把测验薄弱的课程提前。完成计划能提升能力，但不保证拿到 offer。" }}>
      <div className="panel row">
        <label className="row"><T v={{ en: "Daily study hours", zh: "每日学习小时数" }} inline />
          <input type="number" min={0.5} max={16} step={0.5} value={p.dailyHours} onChange={(e) => actions.setDailyHours(Number(e.target.value))} style={{ width: 80 }} data-testid="daily-hours" />
        </label>
      </div>
      <div className="grid-2" style={{ marginTop: 14 }}>
        {plans.map((pl) => (
          <div key={pl.id} className="panel" style={p.activePlan === pl.id ? { outline: "2px solid var(--accent)" } : undefined}>
            <div className="eyebrow">Plan {pl.id} · {pl.days} days</div>
            <h3 style={{ marginTop: 2 }}><T v={pl.title} inline /></h3>
            <div className="small"><T v={pl.focus} md /></div>
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => { actions.setPlan(pl.id); actions.setGoal(pl.goal) }} data-testid={`plan-${pl.id}`}>{p.activePlan === pl.id ? "✓ " : ""}<T v={{ en: "Follow this plan", zh: "采用此计划" }} inline /></button>
              <span className="small muted">{pl.lessonIds.length} <U k="lessons" /></span>
            </div>
          </div>
        ))}
      </div>
      {active && (
        <div className="panel" style={{ marginTop: 14 }}>
          <div className="row between">
            <h2 style={{ margin: 0 }}><T v={active.title} inline /></h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.setPlan(null)}><T v={{ en: "Stop following", zh: "停止计划" }} inline /></button>
          </div>
          <p className="small muted"><T v={{ en: `Started ${p.planStart}. Remaining work fits into ${days.length} study days at ${p.dailyHours} h/day (plan length ${active.days} days).`, zh: `开始于 ${p.planStart}。按每天 ${p.dailyHours} 小时，剩余内容需要 ${days.length} 个学习日（计划长度 ${active.days} 天）。` }} inline /></p>
          {days.length > active.days && <p className="disclaimer"><T v={{ en: "At this daily time the plan does not fit its target length — increase hours or accept a longer timeline.", zh: "按当前每日时间，计划无法在目标天数内完成——请增加时间或接受更长的周期。" }} inline /></p>}
          <ol>
            {days.map((d, i) => (
              <li key={i} style={i === dayIndex ? { fontWeight: 600 } : undefined}>
                <T v={{ en: `Day ${i + 1}${i === dayIndex ? " (today)" : ""}`, zh: `第 ${i + 1} 天${i === dayIndex ? "（今天）" : ""}` }} inline />: {d.map((l, j) => <span key={l.id}>{j > 0 && " · "}<Link to={`/lesson/${l.id}`}><T v={l.title} inline /></Link>{gaps.has(l.id) && " ⚠"}</span>)}
                <span className="small muted"> ({d.reduce((s, l) => s + l.estMinutes, 0)} <U k="minutes" />)</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Page>
  )
}
