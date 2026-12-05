import { useEffect, useRef, useState, type ReactNode } from "react"
import { Link, useSearchParams } from "react-router-dom"
import type { CodeBlock as CodeBlockT, L, SourceRefUse } from "../content/schema"
import { T, U, useLang } from "../i18n/lang"
import { sources, meta } from "../lib/data"
import { CodeView } from "./CodeView"
import { lessonById, questionById, walkthroughById } from "../content/registry"
import { actions, useProgress } from "../store/progress"

export function Page({ title, eyebrow, children, intro }: { title: L; eyebrow?: L; intro?: L; children: ReactNode }) {
  const { s } = useLang()
  useEffect(() => { document.title = `${s(title)} — Backend Engineering Academy` }, [title, s])
  return (
    <div>
      {eyebrow && <div className="eyebrow"><T v={eyebrow} inline /></div>}
      <h1><T v={title} inline /></h1>
      {intro && <div className="muted" style={{ marginBottom: 14 }}><T v={intro} md /></div>}
      {children}
    </div>
  )
}

export function CodeBlockView({ block }: { block: CodeBlockT }) {
  return (
    <div>
      {block.caption && <div className="small muted"><T v={block.caption} inline /></div>}
      {block.generic && <span className="tag tag-warn"><U k="genericExample" /></span>}
      <CodeView code={block.code} lang={block.lang} label={block.generic ? `${block.lang} · generic` : block.lang} />
    </div>
  )
}

/** A real repository excerpt with path, symbol, line range, commit and explanation. */
export function SourceExcerptView({ use, refId, compact = false }: { use?: SourceRefUse; refId?: string; compact?: boolean }) {
  const id = use?.ref ?? refId ?? ""
  const r = sources[id]
  if (!r) return <div className="callout-bad small"><U k="sourceStale" /> <code>{id}</code></div>
  return (
    <div className="source-excerpt" data-ref={id}>
      <div className="src-head">
        <span className="tag tag-accent"><U k="projectSource" /></span>
        {r.symbol && <span className="src-symbol">{r.symbol}</span>}
        <span className="src-path">{r.path}:{r.startLine}–{r.endLine}</span>
        <span title={`file sha256 ${r.fileSha256}`}><U k="commit" /> {meta.shortCommit}{meta.dirty ? "*" : ""}</span>
        {!compact && <Link to={`/source?ref=${encodeURIComponent(id)}`} className="small">↗ <U k="navSource" /></Link>}
      </div>
      {use?.note && <div className="note"><T v={use.note} md /></div>}
      <CodeView code={r.code} lang={r.lang} startLine={r.startLine} highlight={use?.highlight} maxHeight={compact ? 360 : 560} />
      {use?.io && (
        <dl className="io-grid">
          {use.io.input && <><dt><T v={{ en: "Input", zh: "输入" }} inline /></dt><dd><T v={use.io.input} md inline /></dd></>}
          {use.io.output && <><dt><T v={{ en: "Output", zh: "输出" }} inline /></dt><dd><T v={use.io.output} md inline /></dd></>}
          {use.io.sideEffects && <><dt><T v={{ en: "Side effects", zh: "副作用" }} inline /></dt><dd><T v={use.io.sideEffects} md inline /></dd></>}
          {use.io.transaction && <><dt><T v={{ en: "Transaction boundary", zh: "事务边界" }} inline /></dt><dd><T v={use.io.transaction} md inline /></dd></>}
          {use.io.failure && <><dt><T v={{ en: "Failure behaviour", zh: "失败行为" }} inline /></dt><dd><T v={use.io.failure} md inline /></dd></>}
        </dl>
      )}
    </div>
  )
}

export function RefLink({ id }: { id: string }) {
  const r = sources[id]
  return <Link className="tag" to={`/source?ref=${encodeURIComponent(id)}`}>{r ? (r.symbol ?? r.path.split("/").pop()) : id}</Link>
}

export function LessonLink({ id }: { id: string }) {
  const l = lessonById.get(id)
  if (!l) return <span className="tag">{id}</span>
  return <Link className="tag tag-info" to={`/lesson/${id}`}><T v={l.title} inline /></Link>
}

export function TestLink({ id }: { id: string }) {
  const w = walkthroughById.get(id)
  if (w) return <Link className="tag tag-ok" to={`/tests?w=${encodeURIComponent(id)}`}>{w.testId.split("#")[1] ?? w.testId}</Link>
  return <Link className="tag tag-ok" to={`/tests?t=${encodeURIComponent(id)}`}>{id.split("#")[1] ?? id}</Link>
}

export function QuestionLink({ id }: { id: string }) {
  const q = questionById.get(id)
  if (!q) return <span className="tag">{id}</span>
  return <Link className="tag" to={`/questions?q=${encodeURIComponent(id)}`}><T v={q.prompt} inline /></Link>
}

export function Bar({ value, label }: { value: number; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div className="row" style={{ gap: 8 }}>
      <div className="bar" style={{ flex: 1 }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}><span style={{ width: `${pct}%` }} /></div>
      <span className="small muted" style={{ minWidth: 38, textAlign: "right" }}>{pct}%</span>
    </div>
  )
}

/** Browser text-to-speech with graceful fallback (no microphone, no network). */
export function Speak({ text, lang = "en-US" }: { text: string; lang?: string }) {
  const { u } = useLang()
  const supported = typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance !== "undefined"
  if (!supported) return <span className="small muted" title={u("speakUnsupported")}>🔇</span>
  return (
    <button type="button" className="btn btn-ghost btn-xs" onClick={() => {
      window.speechSynthesis.cancel()
      const ut = new SpeechSynthesisUtterance(text.replace(/[*_`#>]/g, ""))
      ut.lang = lang
      ut.rate = 0.95
      window.speechSynthesis.speak(ut)
    }}>🔊 {u("speak")}</button>
  )
}

export function Timer({ seconds, onDone }: { seconds: number; onDone?: (elapsed: number) => void }) {
  const { u } = useLang()
  const [left, setLeft] = useState(seconds)
  const [running, setRunning] = useState(false)
  const started = useRef(0)
  useEffect(() => { setLeft(seconds); setRunning(false) }, [seconds])
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setLeft((l) => {
      if (l <= 1) { setRunning(false); onDone?.(seconds); return 0 }
      return l - 1
    }), 1000)
    return () => clearInterval(t)
  }, [running, onDone, seconds])
  const fmt = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
  return (
    <span className="row" style={{ gap: 6 }}>
      <span className={`timer ${left === 0 ? "muted" : ""}`} aria-live="polite">{fmt}</span>
      {!running ? (
        <button type="button" className="btn btn-sm" onClick={() => { if (left === 0) setLeft(seconds); started.current = Date.now(); setRunning(true) }}>{u("start")}</button>
      ) : (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRunning(false); onDone?.(Math.round((Date.now() - started.current) / 1000)) }}>{u("stop")}</button>
      )}
    </span>
  )
}

export function Notes({ k }: { k: string }) {
  const p = useProgress()
  const { u } = useLang()
  const [v, setV] = useState(p.notes[k] ?? "")
  useEffect(() => { setV(p.notes[k] ?? "") }, [k]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <details className="panel" open={!!p.notes[k]}>
      <summary>{u("notes")}</summary>
      <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={() => actions.setNote(k, v)} aria-label={u("notes")} />
    </details>
  )
}

export function BookmarkButton({ k }: { k: string }) {
  const p = useProgress()
  const { u } = useLang()
  const on = p.bookmarks.includes(k)
  return <button type="button" className="btn btn-ghost btn-sm" aria-pressed={on} onClick={() => actions.toggleBookmark(k)}>{on ? "★ " + u("bookmarked") : "☆ " + u("bookmark")}</button>
}

export function Reveal({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid={testId}>{label}</button>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  )
}

export function DataKindTag({ kind }: { kind: "recorded" | "simulated" | "hypothetical" }) {
  if (kind === "recorded") return <span className="tag tag-ok"><U k="recordedLabel" /></span>
  if (kind === "simulated") return <span className="tag tag-warn"><U k="simulatedLabel" /></span>
  return <span className="tag tag-info"><U k="hypotheticalLabel" /></span>
}

/** Small dependency-free line chart for recorded or simulated series. */
export function LineChart({ series, height = 180, unit }: { series: { label: string; points: number[] }[]; height?: number; unit?: string }) {
  const w = 640, h = height, pad = 36
  const all = series.flatMap((s) => s.points)
  if (!all.length) return null
  const max = Math.max(...all, 1), min = Math.min(0, ...all)
  const n = Math.max(...series.map((s) => s.points.length))
  const x = (i: number) => pad + (i / Math.max(1, n - 1)) * (w - pad - 10)
  const y = (v: number) => h - 22 - ((v - min) / (max - min || 1)) * (h - 40)
  const colors = ["var(--accent)", "var(--blue)", "var(--warn)", "var(--bad)", "var(--muted)"]
  return (
    <figure style={{ margin: "8px 0" }}>
      <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={series.map((s) => s.label).join(", ")}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line className="gridline" x1={pad} x2={w - 10} y1={y(min + f * (max - min))} y2={y(min + f * (max - min))} />
            <text x={4} y={y(min + f * (max - min)) + 3}>{+(min + f * (max - min)).toFixed(2)}</text>
          </g>
        ))}
        <line className="axis" x1={pad} x2={w - 10} y1={h - 22} y2={h - 22} />
        {series.map((s, si) => (
          <polyline key={s.label} className="series" stroke={colors[si % colors.length]} points={s.points.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
        ))}
      </svg>
      <figcaption className="chips small">
        {series.map((s, si) => <span key={s.label}><span style={{ color: colors[si % colors.length] }}>■</span> {s.label}</span>)}
        {unit && <span className="muted">({unit})</span>}
      </figcaption>
    </figure>
  )
}

export function BarChart({ data, unit }: { data: { label: string; value: number }[]; unit?: string }) {
  const max = Math.max(...data.map((d) => d.value), 1)
  return (
    <div role="img" aria-label="bar chart" style={{ margin: "8px 0" }}>
      {data.map((d) => (
        <div key={d.label} className="row" style={{ gap: 8, margin: "4px 0", flexWrap: "nowrap" }}>
          <span className="small" style={{ width: 200, flex: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={d.label}>{d.label}</span>
          <div className="bar" style={{ flex: 1, height: 14 }}><span style={{ width: `${(d.value / max) * 100}%` }} /></div>
          <span className="small" style={{ fontFamily: "var(--mono)", minWidth: 70, textAlign: "right" }}>{d.value}{unit ? ` ${unit}` : ""}</span>
        </div>
      ))}
    </div>
  )
}

export function useQueryParam(name: string): [string | null, (v: string | null) => void] {
  const [sp, setSp] = useSearchParams()
  const v = sp.get(name)
  const set = (nv: string | null) => {
    setSp((prev) => {
      const next = new URLSearchParams(prev)
      if (nv === null) next.delete(name)
      else next.set(name, nv)
      return next
    }, { replace: true })
  }
  return [v, set]
}
