import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import type { AnySimulation, ParamValues } from "../sims/types"
import { defaults } from "../sims/types"
import { T, U, useLang } from "../i18n/lang"
import { actions } from "../store/progress"
import { sources } from "../lib/data"
import { lessonById } from "../content/registry"

const SPEEDS = [0.5, 1, 2, 4]

export function usePrefersReducedMotion() {
  const [r, setR] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
  useEffect(() => {
    const m = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    if (!m) return
    const h = () => setR(m.matches)
    m.addEventListener?.("change", h)
    return () => m.removeEventListener?.("change", h)
  }, [])
  return r
}

export function Playground({ sim }: { sim: AnySimulation }) {
  const { u, s } = useLang()
  const [params, setParams] = useState<ParamValues>(() => defaults(sim.params))
  const frames = useMemo(() => sim.build(params), [sim, params])
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const reduced = usePrefersReducedMotion()

  useEffect(() => { actions.visitPlayground(sim.id) }, [sim.id])
  useEffect(() => { setIndex(0); setPlaying(false) }, [frames])
  useEffect(() => {
    if (!playing) return
    if (index >= frames.length - 1) { setPlaying(false); return }
    const t = setTimeout(() => setIndex((i) => Math.min(frames.length - 1, i + 1)), 1400 / speed)
    return () => clearTimeout(t)
  }, [playing, index, frames.length, speed])

  const frame = frames[Math.min(index, frames.length - 1)]
  const View = sim.View
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
    if (e.key === "ArrowRight") { setIndex((i) => Math.min(frames.length - 1, i + 1)); e.preventDefault() }
    if (e.key === "ArrowLeft") { setIndex((i) => Math.max(0, i - 1)); e.preventDefault() }
    if (e.key === " ") { setPlaying((p) => !p); e.preventDefault() }
  }

  return (
    <section className={`playground ${reduced ? "reduced" : ""}`} aria-label={s(sim.title)} onKeyDown={onKey}>
      <header className="pg-head">
        <div>
          <div className="eyebrow">Playground {sim.letter}</div>
          <h2><T v={sim.title} inline /></h2>
          <div className="muted"><T v={sim.description} md /></div>
        </div>
      </header>
      <p className="disclaimer" role="note"><U k="simDisclaimer" /></p>

      {sim.params.length > 0 && (
        <div className="pg-params">
          {sim.params.map((p) => (
            <label key={p.id} className="pg-param">
              <span><T v={p.label} inline /></span>
              {p.kind === "number" ? (
                <span className="pg-num">
                  <input type="range" min={p.min} max={p.max} step={p.step ?? 1} value={Number(params[p.id])}
                    onChange={(e) => setParams((v) => ({ ...v, [p.id]: Number(e.target.value) }))} aria-label={s(p.label)} />
                  <output>{String(params[p.id])}</output>
                </span>
              ) : (
                <select value={String(params[p.id])} onChange={(e) => setParams((v) => ({ ...v, [p.id]: e.target.value }))} aria-label={s(p.label)}>
                  {p.options.map((o) => <option key={o.id} value={o.id}>{s(o.label)}</option>)}
                </select>
              )}
            </label>
          ))}
        </div>
      )}

      <div className="pg-controls" role="toolbar" aria-label="playback">
        <button type="button" className="btn" onClick={() => { if (index >= frames.length - 1) setIndex(0); setPlaying((p) => !p) }} data-testid="pg-play">
          {playing ? u("pause") : u("play")}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => { setIndex(0); setPlaying(false) }} data-testid="pg-restart">{u("restart")}</button>
        <button type="button" className="btn btn-ghost" disabled={index === 0} onClick={() => setIndex((i) => Math.max(0, i - 1))} data-testid="pg-prev">◀ {u("stepPrev")}</button>
        <button type="button" className="btn btn-ghost" disabled={index >= frames.length - 1} onClick={() => setIndex((i) => Math.min(frames.length - 1, i + 1))} data-testid="pg-next">{u("stepNext")} ▶</button>
        <label className="pg-speed">{u("speed")}
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {SPEEDS.map((x) => <option key={x} value={x}>{x}×</option>)}
          </select>
        </label>
        <span className="pg-counter" data-testid="pg-counter">{index + 1} / {frames.length}</span>
      </div>
      <input className="pg-scrub" type="range" min={0} max={frames.length - 1} value={index} onChange={(e) => { setIndex(Number(e.target.value)); setPlaying(false) }} aria-label="timeline" />
      <ol className="pg-timeline">
        {frames.map((f, i) => (
          <li key={i}>
            <button type="button" className={`pg-chip tone-${f.tone ?? "info"} ${i === index ? "active" : ""} ${i < index ? "past" : ""}`} onClick={() => { setIndex(i); setPlaying(false) }} title={s(f.caption).slice(0, 120)}>
              {f.phase}
            </button>
          </li>
        ))}
      </ol>

      <div className={`pg-caption tone-${frame.tone ?? "info"}`} aria-live="polite" data-testid="pg-caption">
        <strong>{frame.phase}</strong> — <T v={frame.caption} md inline />
      </div>
      <div className="pg-stage">
        <View frame={frame} index={index} frames={frames} params={params} />
      </div>

      <details className="pg-notes">
        <summary><T v={{ en: "What this model simplifies, and the real code it models", zh: "模型简化了什么，以及对应的真实代码" }} inline /></summary>
        <T v={sim.simplifications} md />
        {sim.refs && sim.refs.length > 0 && (
          <ul className="ref-list">
            {sim.refs.map((r) => (
              <li key={r}><Link to={`/source?ref=${encodeURIComponent(r)}`}>{sources[r] ? `${sources[r].path.split("/").pop()}:${sources[r].startLine}-${sources[r].endLine}` : r}</Link>{sources[r]?.symbol ? ` — ${sources[r].symbol}` : ""}</li>
            ))}
          </ul>
        )}
        {sim.lessonIds && sim.lessonIds.length > 0 && (
          <p>{sim.lessonIds.filter((id) => lessonById.has(id)).map((id) => <Link key={id} className="tag" to={`/lesson/${id}`}><T v={lessonById.get(id)!.title} inline /></Link>)}</p>
        )}
      </details>
    </section>
  )
}
