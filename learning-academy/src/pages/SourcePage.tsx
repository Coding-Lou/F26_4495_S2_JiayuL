import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { T, U, useLang } from "../i18n/lang"
import { Page, SourceExcerptView, TestLink, QuestionLink, useQueryParam } from "../components/common"
import { sources, sourceProblems, meta, type SourceExcerpt } from "../lib/data"
import { flows } from "../content/flows"
import { lessons, questions, walkthroughs, diagrams } from "../content/registry"
import { simulations } from "../sims/registry"

type Cat = "all" | "controller" | "service" | "repository" | "sql" | "lua" | "consumer" | "config" | "test" | "other"
export function categoryOf(r: SourceExcerpt): Cat {
  const p = r.path
  if (p.includes("/src/test/")) return "test"
  if (p.endsWith(".lua")) return "lua"
  if (p.endsWith(".sql")) return "sql"
  if (/\/controller\//.test(p)) return "controller"
  if (/\/repository\//.test(p)) return "repository"
  if (/Consumer|Listener|Poller|InboxEventProcessor|\/consumer\//.test(p)) return "consumer"
  if (/\/config\/|\.ya?ml$|\.json$|\.properties$|\.conf$|Dockerfile|docker-compose|compose\.ya?ml/.test(p)) return "config"
  if (/\/service\/|\/readcache\/|\/events\/|\/cdc\/|\/redis\//.test(p)) return "service"
  return "other"
}
const CATS: Cat[] = ["all", "controller", "service", "repository", "sql", "lua", "consumer", "config", "test", "other"]

export function SourcePage() {
  const { s } = useLang()
  const [refId, setRef] = useQueryParam("ref")
  const [flowId, setFlow] = useQueryParam("flow")
  const [cat, setCat] = useState<Cat>("all")
  const [q, setQ] = useState("")
  const all = useMemo(() => Object.values(sources).sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine), [])
  const list = all.filter((r) => (cat === "all" || categoryOf(r) === cat) && (!q || `${r.path} ${r.symbol ?? ""} ${r.title}`.toLowerCase().includes(q.toLowerCase())))
  const flow = flows.find((f) => f.id === flowId)
  const current = refId && sources[refId] ? refId : flow ? flow.steps[0]?.ref : list[0]?.id
  const usedIn = !current ? null : {
      lessons: lessons.filter((l) => l.sourceRefs?.some((u) => u.ref === current)),
      uses: lessons.flatMap((l) => (l.sourceRefs ?? []).filter((u) => u.ref === current).map((u) => ({ lesson: l, use: u }))),
      questions: questions.filter((x) => x.refs?.includes(current)),
      walks: walkthroughs.filter((w) => w.productionRefs?.includes(current)),
      nodes: diagrams.flatMap((d) => d.nodes.filter((n) => n.info.refs?.includes(current)).map((n) => ({ d, n }))),
      sims: simulations.filter((x) => x.refs?.includes(current)),
    }
  const firstUse = usedIn?.uses[0]?.use

  return (
    <Page title={{ en: "Source Code Explorer", zh: "源码浏览器" }} intro={{ en: `A sanitized, read-only snapshot of the excerpts this academy teaches from (commit ${meta.shortCommit}${meta.dirty ? ", working tree with uncommitted changes" : ""}). Every excerpt was resolved from the repository by anchor text; \`npm run index:check\` reports moved, changed or broken references.`, zh: `本学院所用源码片段的只读、已清理快照（提交 ${meta.shortCommit}${meta.dirty ? "，工作区含未提交改动" : ""}）。每个片段都通过锚点文本从仓库中解析；\`npm run index:check\` 会报告移动、变化或失效的引用。` }}>
      {sourceProblems.length > 0 && <div className="callout-bad small">{sourceProblems.length} broken references in this snapshot.</div>}
      <div className="split">
        <div className="split-left">
          <h3 style={{ marginTop: 0 }}><T v={{ en: "Execution paths", zh: "执行路径" }} inline /></h3>
          {flows.map((f) => (
            <div key={f.id}>
              <button type="button" className={`tree-item ${flowId === f.id ? "active" : ""}`} onClick={() => { setFlow(f.id); setRef(f.steps[0]?.ref ?? null) }}><T v={f.title} inline /></button>
              {flowId === f.id && (
                <ol className="path-steps">
                  {f.steps.map((st) => <li key={st.ref}><button type="button" className={`tree-item ${current === st.ref ? "active" : ""}`} onClick={() => setRef(st.ref)} data-testid="flow-step"><T v={st.label} inline /><span className="mono">{sources[st.ref]?.symbol ?? st.ref}</span></button></li>)}
                </ol>
              )}
            </div>
          ))}
          <h3><T v={{ en: "All excerpts", zh: "全部片段" }} inline /> <span className="small muted">({list.length})</span></h3>
          <div className="chips" style={{ marginBottom: 6 }}>
            {CATS.map((c) => <button key={c} type="button" className={`btn btn-xs ${cat === c ? "" : "btn-ghost"}`} onClick={() => setCat(c)}>{c}</button>)}
          </div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={s({ en: "Filter by class, method or path", zh: "按类名、方法或路径筛选" })} style={{ width: "100%", marginBottom: 6 }} aria-label="filter excerpts" />
          {list.map((r) => (
            <button key={r.id} type="button" className={`tree-item ${current === r.id ? "active" : ""}`} onClick={() => { setRef(r.id); setFlow(null) }}>
              {r.symbol ?? r.title}<span className="mono">{r.path.replace(/^Project\/Backend\//, "").replace(/src\/main\/(java\/com\/jay\/outdoor\/)?/, "…/")}:{r.startLine}</span>
            </button>
          ))}
        </div>
        <div>
          {current ? (
            <>
              <SourceExcerptView use={firstUse ? { ...firstUse, ref: current } : undefined} refId={current} compact />
              {usedIn && (
                <div className="panel">
                  <h3><T v={{ en: "Where this code is taught and tested", zh: "这段代码在哪里讲解与测试" }} inline /></h3>
                  {usedIn.uses.length > 1 && usedIn.uses.slice(1).map(({ lesson, use }) => (
                    <div key={lesson.id} className="note"><strong><T v={lesson.title} inline />:</strong> <T v={use.note} md inline /></div>
                  ))}
                  <div className="chips">
                    {usedIn.lessons.map((l) => <Link key={l.id} className="tag tag-info" to={`/lesson/${l.id}#s6`}><T v={l.title} inline /></Link>)}
                    {usedIn.walks.map((w) => <TestLink key={w.id} id={w.id} />)}
                    {usedIn.questions.map((x) => <QuestionLink key={x.id} id={x.id} />)}
                    {usedIn.nodes.map(({ d, n }) => <Link key={d.id + n.id} className="tag" to={`/architecture?d=${d.id}&node=${n.id}`}>{d.id} · {n.label}</Link>)}
                    {usedIn.sims.map((x) => <Link key={x.id} className="tag tag-accent" to={`/playground/${x.category}?sim=${x.id}`}>▶ {x.letter}</Link>)}
                  </div>
                  {!usedIn.lessons.length && !usedIn.walks.length && !usedIn.questions.length && !usedIn.nodes.length && <p className="small muted">—</p>}
                </div>
              )}
              {flow && (
                <div className="row between" style={{ marginTop: 10 }}>
                  {(() => {
                    const i = flow.steps.findIndex((x) => x.ref === current)
                    return (
                      <>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={i <= 0} onClick={() => setRef(flow.steps[i - 1].ref)}>← <U k="stepPrev" /></button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={i < 0 || i >= flow.steps.length - 1} onClick={() => setRef(flow.steps[i + 1].ref)}><U k="stepNext" /> →</button>
                      </>
                    )
                  })()}
                </div>
              )}
            </>
          ) : <p className="muted">—</p>}
        </div>
      </div>
    </Page>
  )
}
