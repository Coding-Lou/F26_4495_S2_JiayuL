import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { T, U, useLang } from "../i18n/lang"
import { Page, RefLink, TestLink, LessonLink, Speak, useQueryParam } from "../components/common"
import { resumeClaims } from "../content/registry"
import { actions, useProgress } from "../store/progress"
import type { EvidenceStatus, FollowUpNode, L, ResumeClaim } from "../content/schema"

export const CHECKLIST: { id: string; label: L }[] = [
  { id: "define", label: { en: "Define the technology", zh: "能定义这项技术" } },
  { id: "why", label: { en: "Explain why it is used here", zh: "能解释为什么在这里使用" } },
  { id: "draw", label: { en: "Draw the architecture", zh: "能画出架构" } },
  { id: "locate", label: { en: "Locate the source code", zh: "能找到源码位置" } },
  { id: "algorithm", label: { en: "Explain the algorithm", zh: "能解释算法" } },
  { id: "txboundary", label: { en: "Identify the transaction boundary", zh: "能指出事务边界" } },
  { id: "failure", label: { en: "Explain a realistic failure scenario", zh: "能讲清一个真实的故障场景" } },
  { id: "alternatives", label: { en: "Compare alternatives", zh: "能比较替代方案" } },
  { id: "testing", label: { en: "Explain how it is tested", zh: "能解释如何测试" } },
  { id: "results", label: { en: "Defend the measured results", zh: "能为测量结果辩护" } },
  { id: "limits", label: { en: "Explain the limitations", zh: "能说明局限" } },
  { id: "english", label: { en: "Answer in English", zh: "能用英语回答" } },
]

const STATUS: Record<EvidenceStatus, { cls: string; label: L }> = {
  verified: { cls: "tag-ok", label: { en: "Verified", zh: "已验证" } },
  partial: { cls: "tag-warn", label: { en: "Partially supported", zh: "部分支持" } },
  "not-verified": { cls: "tag-warn", label: { en: "Not verified", zh: "未验证" } },
  "not-implemented": { cls: "tag-bad", label: { en: "Not implemented", zh: "未实现" } },
  outdated: { cls: "tag-bad", label: { en: "Outdated claim", zh: "过时说法" } },
}

function FollowTree({ claim }: { claim: ResumeClaim }) {
  const byId = useMemo(() => new Map(claim.followUps.map((f) => [f.id, f])), [claim])
  const [path, setPath] = useState<string[]>([claim.followUpRoot])
  const [shown, setShown] = useState<Set<string>>(new Set())
  const node = byId.get(path[path.length - 1])
  const reachable = useMemo(() => {
    const seen = new Set<string>()
    const st = [claim.followUpRoot]
    while (st.length) { const id = st.pop()!; if (seen.has(id)) continue; seen.add(id); byId.get(id)?.next?.forEach((n) => st.push(n)) }
    return seen
  }, [claim, byId])
  const orphans = claim.followUps.filter((f) => !reachable.has(f.id))
  const show = (f: FollowUpNode) => setShown((s) => new Set(s).add(f.id))
  if (!node) return null
  return (
    <div className="panel" data-testid="followup-tree">
      <div className="crumbs">{path.map((id, i) => <span key={id + i}><button type="button" className="btn btn-ghost btn-xs" onClick={() => setPath(path.slice(0, i + 1))}>{i === 0 ? "root" : `Q${i + 1}`}</button>{i < path.length - 1 ? " ›" : ""}</span>)}</div>
      <h3 style={{ marginTop: 4 }}>Q{path.length}. <T v={node.question} inline /></h3>
      {!shown.has(node.id) ? (
        <button type="button" className="btn btn-sm" onClick={() => show(node)} data-testid="followup-reveal"><T v={{ en: "I answered out loud — show the model answer", zh: "我已口头回答——显示参考答案" }} inline /></button>
      ) : (
        <div>
          <div className="bi-block" style={{ marginTop: 8 }}>
            <div className="bi-col"><div className="bi-tag">中文解释</div><div lang="zh-CN">{node.answerZh}</div></div>
            <div className="bi-col"><div className="bi-tag">English spoken answer <Speak text={node.answerEn} /></div><div lang="en">{node.answerEn}</div></div>
          </div>
          {node.wrongAnswers.length > 0 && (<><h4><U k="commonMistakes" /></h4><ul>{node.wrongAnswers.map((w, i) => <li key={i}><T v={w} md inline /></li>)}</ul></>)}
          <div className="chips">{node.refs?.map((r) => <RefLink key={r} id={r} />)}</div>
        </div>
      )}
      {node.next && node.next.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted"><T v={{ en: "The interviewer pushes further:", zh: "面试官继续追问：" }} inline /></div>
          <ul className="list-plain">
            {node.next.map((n) => byId.get(n) && <li key={n}><button type="button" className="tree-item" onClick={() => setPath([...path, n])} data-testid="followup-next">→ <T v={byId.get(n)!.question} inline /></button></li>)}
          </ul>
        </div>
      )}
      {orphans.length > 0 && path.length === 1 && (
        <details><summary className="small"><T v={{ en: "Other questions in this set", zh: "本组其他问题" }} inline /> ({orphans.length})</summary>
          <ul className="list-plain">{orphans.map((o) => <li key={o.id}><button type="button" className="tree-item" onClick={() => setPath([claim.followUpRoot, o.id])}><T v={o.question} inline /></button></li>)}</ul>
        </details>
      )}
      <p className="small muted">{claim.followUps.length} <T v={{ en: "questions in this tree", zh: "个问题" }} inline /></p>
    </div>
  )
}

function BulletEditor() {
  const p = useProgress()
  const { s } = useLang()
  const [text, setText] = useState(() => (p.resumeBullets ?? resumeClaims.map((c) => ({ id: c.id, text: c.text }))).map((b) => b.text).join("\n"))
  const bullets = (p.resumeBullets ?? []).map((b) => {
    const words = b.text.toLowerCase()
    const matches = resumeClaims.map((c) => ({ c, n: c.subclaims.filter((sc) => words.includes(sc.keyword.toLowerCase().split(/[ (/]/)[0])).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)
    return { ...b, matches }
  })
  return (
    <details className="panel">
      <summary><T v={{ en: "Edit your resume bullets (paste a revised resume)", zh: "编辑你的简历要点（粘贴修订后的简历）" }} inline /></summary>
      <p className="small muted"><T v={{ en: "One bullet per line. Saved only in this browser. Each bullet is mapped to the claim pages whose technical keywords it mentions, so you know which learning targets to study.", zh: "每行一条。只保存在本浏览器。每条要点会根据它提到的技术关键词映射到对应的声明页面，让你知道该学习哪些目标。" }} inline /></p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} style={{ minHeight: 150 }} aria-label="resume bullets" placeholder={s({ en: "Paste bullets here", zh: "在这里粘贴要点" })} />
      <div className="row"><button type="button" className="btn btn-sm" onClick={() => actions.setResumeBullets(text.split("\n").map((t) => t.replace(/^[-•*\s]+/, "").trim()).filter(Boolean).map((t, i) => ({ id: `b${i}`, text: t })))} data-testid="save-bullets"><T v={{ en: "Save and map", zh: "保存并映射" }} inline /></button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.setResumeBullets(null)}><T v={{ en: "Reset to candidate claims", zh: "恢复为候选声明" }} inline /></button></div>
      {bullets.length > 0 && (
        <table className="data" style={{ marginTop: 8 }}><tbody>{bullets.map((b) => (
          <tr key={b.id}><td>{b.text}</td><td>{b.matches.length ? b.matches.map((m) => <Link key={m.c.id} className="tag tag-info" to={`/resume?claim=${m.c.id}`}>{m.c.label} ({m.n})</Link>) : <span className="tag tag-warn"><T v={{ en: "no matching claim page — add evidence before using it", zh: "没有匹配的声明页——使用前请先补充证据" }} inline /></span>}</td></tr>
        ))}</tbody></table>
      )}
    </details>
  )
}

export function ResumePage() {
  const p = useProgress()
  const [cid, setCid] = useQueryParam("claim")
  const [kw, setKw] = useState<string | null>(null)
  const [filter, setFilter] = useState<EvidenceStatus | "all">("all")
  const claim = resumeClaims.find((c) => c.id === cid) ?? resumeClaims[0]
  if (!claim) return <Page title={{ en: "Resume Deep Dive", zh: "简历深挖" }}><p className="muted">—</p></Page>
  const sub = claim.subclaims.find((s) => s.id === kw)
  const checks = p.claims[claim.id] ?? {}
  const done = CHECKLIST.filter((c) => checks[c.id]).length
  const shownSubs = claim.subclaims.filter((s) => filter === "all" || s.status === filter)
  return (
    <Page title={{ en: "Resume Deep Dive", zh: "简历深挖" }} intro={{ en: "No resume for this project was found in the repository, so the bullets below are **editable candidate claims**, not confirmed facts. Each one is decomposed into technical claims and mapped to source, tests and recorded experiments, with an honest evidence status. Practise the follow-up tree until you can defend every branch in English.", zh: "仓库中没有找到本项目的简历，所以下面的要点是**可编辑的候选声明**，不是已确认的事实。每条都被拆解为技术声明，并映射到源码、测试和录制实验，给出诚实的证据状态。反复练习追问树，直到你能用英语为每个分支辩护。" }}>
      <BulletEditor />
      <div className="toolbar" role="tablist">
        {resumeClaims.map((c) => {
          const n = CHECKLIST.filter((k) => p.claims[c.id]?.[k.id]).length
          return <button key={c.id} type="button" role="tab" aria-selected={c.id === claim.id} className={`btn btn-sm ${c.id === claim.id ? "" : "btn-ghost"}`} onClick={() => { setCid(c.id); setKw(null) }} data-testid={`claim-${c.id}`}>{c.label} <span className="small">({n}/{CHECKLIST.length})</span></button>
        })}
      </div>
      <div className="panel">
        <div className="eyebrow"><T v={{ en: "Candidate resume sentence", zh: "候选简历语句" }} inline /></div>
        <p style={{ fontSize: "1.05rem" }} lang="en">{claim.text}</p>
        <div className="chips">
          <span className="small muted"><T v={{ en: "Technical claims (click):", zh: "技术声明（点击）：" }} inline /></span>
          {claim.subclaims.map((s) => <button key={s.id} type="button" className={`tag ${STATUS[s.status].cls}`} style={{ cursor: "pointer", outline: kw === s.id ? "2px solid var(--accent)" : undefined }} onClick={() => setKw(kw === s.id ? null : s.id)} data-testid="keyword">{s.keyword}</button>)}
        </div>
        {claim.saferWording && <div className="callout-ok small" style={{ marginTop: 10 }}><strong><T v={{ en: "More defensible wording:", zh: "更站得住的写法：" }} inline /></strong> <span lang="en">{claim.saferWording}</span></div>}
      </div>

      {sub && (
        <div className="panel" data-testid="evidence">
          <div className="row between"><h3 style={{ margin: 0 }}>{sub.keyword}</h3><span className={`tag ${STATUS[sub.status].cls}`}><T v={STATUS[sub.status].label} inline /></span></div>
          <T v={sub.explanation} md />
          {sub.metrics.length > 0 && <><h4><T v={{ en: "Verified metrics", zh: "已验证指标" }} inline /></h4><ul>{sub.metrics.map((m, i) => <li key={i}><T v={m} md inline /></li>)}</ul></>}
          {sub.limitations.length > 0 && <><h4><T v={{ en: "Known limitations", zh: "已知局限" }} inline /></h4><ul>{sub.limitations.map((m, i) => <li key={i}><T v={m} md inline /></li>)}</ul></>}
          <div className="chips">
            {sub.refs.map((r) => <RefLink key={r} id={r} />)}
            {sub.testIds.map((t) => <TestLink key={t} id={t} />)}
            {sub.experiments.map((e) => <Link key={e} className="tag tag-warn" to={`/perf?exp=${e}`}>{e}</Link>)}
            {sub.lessonIds.map((l) => <LessonLink key={l} id={l} />)}
          </div>
        </div>
      )}

      <div className="grid-2" style={{ marginTop: 14 }}>
        <div>
          <h2 style={{ marginTop: 0 }}><T v={{ en: "Evidence map", zh: "证据映射" }} inline /></h2>
          <div className="toolbar">
            <select value={filter} onChange={(e) => setFilter(e.target.value as EvidenceStatus | "all")} aria-label="evidence status" data-testid="evidence-filter">
              <option value="all">all</option>
              {(Object.keys(STATUS) as EvidenceStatus[]).map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </div>
          <table className="data">
            <tbody>
              {shownSubs.map((s) => (
                <tr key={s.id}><td><button type="button" className="tree-item" style={{ padding: 0 }} onClick={() => setKw(s.id)}>{s.keyword}</button></td><td><span className={`tag ${STATUS[s.status].cls}`}><T v={STATUS[s.status].label} inline /></span></td><td className="small">{s.refs.length} src · {s.testIds.length} tests · {s.experiments.length} exp</td></tr>
              ))}
            </tbody>
          </table>
          <h3><T v={{ en: "Claim accuracy", zh: "声明准确性" }} inline /></h3>
          <ul className="list-plain">
            {claim.accuracyFlags.map((f, i) => <li key={i}><span className={`tag ${f.severity === "ok" ? "tag-ok" : f.severity === "caution" ? "tag-warn" : "tag-bad"}`}>{f.severity}</span> <T v={f.text} md inline /></li>)}
          </ul>
        </div>
        <div>
          <h2 style={{ marginTop: 0 }}><T v={{ en: "Resume defence checklist", zh: "简历答辩清单" }} inline /> <span className="small muted">{done}/{CHECKLIST.length}</span></h2>
          <div className="panel">
            {CHECKLIST.map((c) => (
              <label key={c.id} className="check"><input type="checkbox" checked={!!checks[c.id]} onChange={(e) => actions.setClaimCheck(claim.id, c.id, e.target.checked)} data-testid={`check-${c.id}`} /><T v={c.label} inline /></label>
            ))}
          </div>
        </div>
      </div>

      <h2><T v={{ en: "Interview follow-up tree", zh: "面试追问树" }} inline /></h2>
      <FollowTree key={claim.id} claim={claim} />
    </Page>
  )
}
