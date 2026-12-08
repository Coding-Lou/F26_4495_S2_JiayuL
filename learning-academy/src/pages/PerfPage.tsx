import { useEffect, useMemo, useState } from "react"
import { T, U, useLang } from "../i18n/lang"
import { Page, DataKindTag, LineChart, BarChart, RefLink, TestLink, QuestionLink, useQueryParam } from "../components/common"
import { CodeView } from "../components/CodeView"
import { experimentNotes, dashboardNotes, troubleshoot } from "../content/registry"
import { loadDashboards, loadRuns, latestByScenario, type DashboardRecord, type RunRecord } from "../lib/data"
import type { TroubleshootExercise } from "../content/schema"

const statusTag = (s: string) => (s === "PASS" ? "tag-ok" : s === "FAIL" ? "tag-bad" : s === "INCONCLUSIVE" ? "tag-warn" : "tag")

function KV({ obj }: { obj: Record<string, unknown> | null | undefined }) {
  if (!obj) return null
  const rows = Object.entries(obj).filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
  const nested = Object.entries(obj).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v))
  if (!rows.length && !nested.length) return null
  return (
    <table className="data">
      <tbody>
        {rows.map(([k, v]) => <tr key={k}><th style={{ width: "40%" }}>{k}</th><td style={{ fontFamily: "var(--mono)" }}>{String(v)}</td></tr>)}
        {nested.map(([k, v]) => <tr key={k}><th>{k}</th><td style={{ fontFamily: "var(--mono)", fontSize: "0.8rem" }}>{Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x !== "object" || x === null).map(([a, b]) => `${a}=${b}`).join("  ")}</td></tr>)}
      </tbody>
    </table>
  )
}

/** Finds numeric series inside a recorded `series` / `timeline` blob (defensive: shapes vary per lab). */
function extractSeries(blob: unknown): { label: string; points: number[] }[] {
  const out: { label: string; points: number[] }[] = []
  const visit = (v: unknown, label: string, depth: number) => {
    if (out.length >= 4 || depth > 3 || !v) return
    if (Array.isArray(v)) {
      if (v.length >= 3 && v.every((x) => typeof x === "number")) { out.push({ label, points: v as number[] }); return }
      if (v.length >= 3 && v.every((x) => x && typeof x === "object")) {
        const keys = Object.keys(v[0] as object).filter((k) => typeof (v[0] as Record<string, unknown>)[k] === "number" && !/^(t|ts|time|at|elapsed|elapsedMs|second)$/i.test(k))
        for (const k of keys.slice(0, 4 - out.length)) out.push({ label: `${label}.${k}`, points: (v as Record<string, number>[]).map((x) => Number(x[k]) || 0) })
      }
      return
    }
    if (typeof v === "object") for (const [k, x] of Object.entries(v as object)) visit(x, label ? `${label}.${k}` : k, depth + 1)
  }
  visit(blob, "", 0)
  return out
}

function Experiments() {
  const [runs, setRuns] = useState<RunRecord[] | null>(null)
  const [exp, setExp] = useQueryParam("exp")
  useEffect(() => { loadRuns().then(setRuns) }, [])
  const latest = useMemo(() => (runs ? latestByScenario(runs) : new Map<string, RunRecord>()), [runs])
  if (!runs) return <p className="muted"><U k="loading" /></p>
  const G = "SCE"
  const ids = [...latest.keys()].sort((a, b) => G.indexOf(a[0]) - G.indexOf(b[0]) || Number(a.slice(1)) - Number(b.slice(1)))
  const current = exp && latest.has(exp) ? exp : ids[0]
  const run = latest.get(current)!
  const history = runs.filter((r) => r.scenario.id === current)
  const note = experimentNotes.find((n) => n.id === current)
  const series = extractSeries(run.series ?? run.timeline)
  const lat = run.latency as Record<string, Record<string, number>> | null
  const groups: [string, string][] = [["S", "Registration lab (S-series)"], ["C", "Cache lab (C-series)"], ["E", "Event pipeline lab (E-series)"]]
  return (
    <div className="split">
      <div className="split-left">
        {groups.map(([g, label]) => (
          <div key={g}>
            <div className="nav-group">{label}</div>
            {ids.filter((i) => i.startsWith(g)).map((i) => {
              const r = latest.get(i)!
              return (
                <button key={i} type="button" className={`tree-item ${i === current ? "active" : ""}`} onClick={() => setExp(i)} data-testid={`exp-${i}`}>
                  {i} · {r.scenario.title} <span className={`tag ${statusTag(r.status)}`}>{r.status}</span>
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <div>
        <h2 style={{ marginTop: 0 }}>{current} · {run.scenario.title}</h2>
        <div className="chips">
          <DataKindTag kind="recorded" />
          <span className={`tag ${statusTag(run.status)}`}>status {run.status}</span>
          <span className="tag">verdict {run.verdict}</span>
          <span className="small muted">run {run.runId} · {run.startedAt?.slice(0, 19).replace("T", " ")} · commit {run.git?.commit} ({run.git?.branch}{run.git?.dirty ? ", dirty" : ""})</span>
        </div>
        {run.environmentNote && <p className="disclaimer">{run.environmentNote}</p>}
        {note ? (
          <div className="panel">
            {([["problem", "Business problem", "业务问题"], ["hypothesis", "Hypothesis", "假设"], ["architecture", "Architecture under test", "被测架构"], ["procedure", "Procedure", "执行过程"], ["metrics", "Metrics", "指标"], ["interpretation", "Interpretation", "解读"], ["tradeoffs", "Trade-offs", "权衡"], ["limitations", "Limitations", "局限"]] as const).map(([k, en, zh]) => (
              <div key={k}><h4><T v={{ en, zh }} inline /></h4><T v={note[k]} md /></div>
            ))}
            <div className="chips">
              {note.refs?.map((r) => <RefLink key={r} id={r} />)}
              {note.testIds?.map((t) => <TestLink key={t} id={t} />)}
              {note.interviewIds?.map((q) => <QuestionLink key={q} id={q} />)}
              {note.dashboards?.map((d) => <span key={d} className="tag tag-info">📊 {d}</span>)}
            </div>
          </div>
        ) : <p className="small muted"><T v={{ en: "No written interpretation for this scenario yet — the recorded data below is shown as-is.", zh: "该场景暂无文字解读——下方按原样展示录制数据。" }} inline /></p>}

        <h3><T v={{ en: "Correctness invariants (recorded)", zh: "正确性不变量（录制数据）" }} inline /></h3>
        {run.invariants.length ? (
          <table className="data">
            <thead><tr><th>invariant</th><th>expected</th><th>observed</th><th>result</th></tr></thead>
            <tbody>{run.invariants.map((i) => <tr key={i.id}><td>{i.name}</td><td className="small">{i.expected}</td><td className="small">{i.observed}</td><td><span className={`tag ${statusTag(i.result)}`}>{i.result}</span></td></tr>)}</tbody>
          </table>
        ) : <p className="small muted">—</p>}

        {run.kpis && <><h3>KPIs</h3><KV obj={run.kpis} /></>}
        {lat && (
          <>
            <h3><T v={{ en: "Latency (ms, recorded)", zh: "延迟（毫秒，录制数据）" }} inline /></h3>
            {Object.entries(lat).filter(([, v]) => v && typeof v === "object").map(([k, v]) => (
              <div key={k}><div className="small"><strong>{k}</strong></div><BarChart data={Object.entries(v).filter(([, x]) => typeof x === "number").map(([p, x]) => ({ label: p, value: x as number }))} unit="ms" /></div>
            ))}
          </>
        )}
        {series.length > 0 && <><h3><T v={{ en: "Recorded series", zh: "录制的时间序列" }} inline /></h3><LineChart series={series} /></>}
        {run.http && <><h3>HTTP</h3><KV obj={run.http} /></>}
        {run.config && <><h3><T v={{ en: "Parameters", zh: "参数" }} inline /></h3><KV obj={run.config} /></>}
        {!!(run.limitations || run.measurementGaps) && (
          <><h3><T v={{ en: "Limitations recorded by the lab", zh: "实验室记录的局限" }} inline /></h3>
            <ul className="small">{([] as unknown[]).concat(run.limitations ?? [], run.measurementGaps ?? []).map((x, i) => <li key={i}>{typeof x === "string" ? x : JSON.stringify(x)}</li>)}</ul></>
        )}
        <h3><T v={{ en: "Run history (failed and inconclusive runs are kept)", zh: "运行历史（保留失败与不确定的运行）" }} inline /></h3>
        <table className="data"><tbody>{history.map((h) => <tr key={h.runId}><td className="small" style={{ fontFamily: "var(--mono)" }}>{h.runId}</td><td><span className={`tag ${statusTag(h.status)}`}>{h.status}</span></td><td className="small">{h.dir}</td></tr>)}</tbody></table>
      </div>
    </div>
  )
}

function Grafana() {
  const [dash, setDash] = useState<DashboardRecord[] | null>(null)
  const [id, setId] = useQueryParam("dash")
  useEffect(() => { loadDashboards().then(setDash) }, [])
  if (!dash) return <p className="muted"><U k="loading" /></p>
  const d = dash.find((x) => x.id === id) ?? dash[0]
  const note = dashboardNotes.find((n) => n.dashboard === d.id)
  return (
    <div>
      <div className="toolbar">
        <select value={d.id} onChange={(e) => setId(e.target.value)} aria-label="dashboard" data-testid="dashboard-select">{dash.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
        <span className="small muted">{d.file} · {d.panels.length} panels</span>
      </div>
      {note && <div className="panel"><T v={note.summary} md /></div>}
      {d.panels.map((p) => {
        const n = note?.panels.find((x) => x.title === p.title)
        return (
          <details key={p.title + p.row} className="panel" open={!!n}>
            <summary>{p.title} <span className="small muted">({p.type}{p.unit ? `, ${p.unit}` : ""}{p.row ? ` · ${p.row}` : ""})</span> {n && <span className="tag tag-accent">explained</span>}</summary>
            {p.description && <p className="small muted">{p.description}</p>}
            {p.targets.map((t, i) => <CodeView key={i} code={t.expr} lang="promql" label={`PromQL${t.legend ? ` · ${t.legend}` : ""}`} />)}
            {n && (
              <table className="data">
                <tbody>
                  {([["measures", "What it measures", "测量什么"], ["whyItMatters", "Why it matters", "为什么重要"], ["metricType", "Metric type", "指标类型"], ["units", "Units", "单位"], ["normal", "Normal", "正常表现"], ["abnormal", "Abnormal", "异常表现"], ["investigate", "How to investigate", "如何排查"]] as const).map(([k, en, zh]) => (
                    <tr key={k}><th style={{ width: 170 }}><T v={{ en, zh }} inline /></th><td><T v={n[k]} md /></td></tr>
                  ))}
                </tbody>
              </table>
            )}
            {n && <div className="chips">{n.refs?.map((r) => <RefLink key={r} id={r} />)}{n.experiments?.map((e) => <span key={e} className="tag tag-warn">{e}</span>)}</div>}
          </details>
        )
      })}
    </div>
  )
}

function Troubleshoot({ ex }: { ex: TroubleshootExercise }) {
  const { s } = useLang()
  const [step, setStep] = useState(0)
  const [picked, setPicked] = useState<Record<number, number>>({})
  const [reveal, setReveal] = useState(false)
  const st = ex.steps[step]
  return (
    <div className="panel" data-testid="troubleshoot">
      <div className="row between"><h3 style={{ margin: 0 }}><T v={ex.title} inline /></h3><DataKindTag kind={ex.dataKind} /></div>
      <T v={ex.symptom} md />
      {ex.series && <LineChart series={ex.series.map((x) => ({ label: `${x.label} (${x.unit})`, points: x.points }))} />}
      {st && (
        <div className="question">
          <div className="small muted">{step + 1} / {ex.steps.length}</div>
          <T v={st.question} md />
          <ul className="options">
            {st.options.map((o, i) => {
              const chosen = picked[step] === i
              const done = picked[step] !== undefined
              return (
                <li key={i}>
                  <label className={`option ${done ? (o.correct ? "correct" : chosen ? "wrong" : "") : ""}`}>
                    <input type="radio" name={`${ex.id}-${step}`} disabled={done} checked={chosen} onChange={() => setPicked((p) => ({ ...p, [step]: i }))} aria-label={s(o.text)} />
                    <span><T v={o.text} md inline />{done && <div className="why"><T v={o.why} md inline /></div>}</span>
                  </label>
                </li>
              )
            })}
          </ul>
          {picked[step] !== undefined && step < ex.steps.length - 1 && <button type="button" className="btn btn-sm" onClick={() => setStep((x) => x + 1)}><U k="stepNext" /> →</button>}
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReveal((r) => !r)}><U k="revealRootCause" /></button>
      {reveal && <div className="callout-ok"><T v={ex.rootCause} md /><p className="small"><strong><T v={{ en: "Correlation vs root cause:", zh: "相关性与根因：" }} inline /></strong> <T v={ex.correlationNote} md inline /></p></div>}
    </div>
  )
}

export function PerfPage() {
  const [tab, setTab] = useQueryParam("tab")
  const t = tab ?? "experiments"
  return (
    <Page title={{ en: "Performance & Reliability Lab", zh: "性能与可靠性实验室" }} intro={{ en: "Recorded evidence from `perf-lab/recorded` (final run per scenario, with the full history), the real Grafana dashboards and their PromQL, and troubleshooting drills. Recorded measurements, educational simulations and hypothetical estimates are always labelled.", zh: "来自 `perf-lab/recorded` 的录制证据（每个场景的最终运行及完整历史）、真实的 Grafana 仪表盘及其 PromQL，以及排障练习。录制数据、教学模拟与假设估算都有明确标注。" }}>
      <div className="toolbar" role="tablist">
        {([["experiments", { en: "Experiments", zh: "实验" }], ["grafana", { en: "Grafana academy", zh: "Grafana 学习" }], ["troubleshoot", { en: `Troubleshoot the dashboard (${troubleshoot.length})`, zh: `仪表盘排障（${troubleshoot.length}）` }]] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={t === k} className={`btn btn-sm ${t === k ? "" : "btn-ghost"}`} onClick={() => setTab(k)}><T v={l} inline /></button>
        ))}
      </div>
      {t === "experiments" && <Experiments />}
      {t === "grafana" && <Grafana />}
      {t === "troubleshoot" && (troubleshoot.length ? troubleshoot.map((x) => <Troubleshoot key={x.id} ex={x} />) : <p className="muted">—</p>)}
    </Page>
  )
}
