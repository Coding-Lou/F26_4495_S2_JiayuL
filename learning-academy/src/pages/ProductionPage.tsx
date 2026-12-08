import { useState } from "react"
import { Link } from "react-router-dom"
import { T, U } from "../i18n/lang"
import { Page, DataKindTag, RefLink, TestLink, useQueryParam } from "../components/common"
import { cases, lessonsOf } from "../content/registry"
import type { CaseStudy } from "../content/schema"

function Case({ c }: { c: CaseStudy }) {
  const [reveal, setReveal] = useState(false)
  const rows = [["context", "Context", "背景"], ["symptoms", "Symptoms", "症状"], ["impact", "Impact", "影响"], ["detection", "Detection", "发现方式"], ["investigation", "Investigation", "排查过程"], ["evidence", "Evidence", "证据"]] as const
  const after = [["mitigation", "Temporary mitigation", "临时缓解"], ["remediation", "Permanent remediation", "永久修复"], ["regressionTests", "Regression tests", "回归测试"], ["limitations", "Remaining limitations", "遗留局限"]] as const
  return (
    <div data-testid="case">
      <div className="chips">
        {c.kind === "hypothetical" ? <DataKindTag kind="hypothetical" /> : <span className="tag tag-ok"><T v={{ en: "Project case", zh: "项目真实案例" }} inline /></span>}
        {c.kind === "project" && !c.verified && <span className="tag tag-warn"><T v={{ en: "partially verified", zh: "部分验证" }} inline /></span>}
        {c.sourceDoc && <span className="small muted">{c.sourceDoc}</span>}
      </div>
      {c.kind === "hypothetical" && <p className="disclaimer"><T v={{ en: "Hypothetical enterprise scenario for practice — not a real incident and not a description of professional work.", zh: "用于练习的假设企业场景——不是真实事故，也不代表职业工作经历。" }} inline /></p>}
      <table className="data"><tbody>{rows.map(([k, en, zh]) => <tr key={k}><th style={{ width: 170 }}><T v={{ en, zh }} inline /></th><td><T v={c[k]} md /></td></tr>)}</tbody></table>
      <p className="small muted"><T v={{ en: "Form your own hypothesis before revealing the root cause.", zh: "先形成你自己的假设，再查看根本原因。" }} inline /></p>
      <button type="button" className="btn btn-sm" onClick={() => setReveal((r) => !r)} data-testid="case-reveal"><U k="revealRootCause" /></button>
      {reveal && (
        <>
          <div className="callout-ok" style={{ marginTop: 8 }}><strong><T v={{ en: "Root cause", zh: "根本原因" }} inline />:</strong> <T v={c.rootCause} md /></div>
          <table className="data"><tbody>{after.map(([k, en, zh]) => <tr key={k}><th style={{ width: 170 }}><T v={{ en, zh }} inline /></th><td><T v={c[k]} md /></td></tr>)}</tbody></table>
        </>
      )}
      <div className="chips" style={{ marginTop: 8 }}>
        {c.refs?.map((r) => <RefLink key={r} id={r} />)}
        {c.testIds?.map((t) => <TestLink key={t} id={t} />)}
        {c.experiments?.map((e) => <Link key={e} className="tag tag-warn" to={`/perf?exp=${e}`}>{e}</Link>)}
      </div>
    </div>
  )
}

export function ProductionPage() {
  const [id, setId] = useQueryParam("case")
  const project = cases.filter((c) => c.kind === "project")
  const hypo = cases.filter((c) => c.kind === "hypothetical")
  const current = cases.find((c) => c.id === id) ?? project[0] ?? hypo[0]
  return (
    <Page title={{ en: "Production Engineering Academy", zh: "生产工程学院" }} intro={{ en: "Real defects and experiments from this project turned into case studies, plus clearly labelled hypothetical enterprise scenarios. Legend: **verified** = implemented and tested here · **config-only** = exists but never run for real · **hypothetical** = practice scenario · **future** = recommended improvement.", zh: "把本项目真实的缺陷与实验整理成案例，并附上明确标注的假设企业场景。图例：**verified**＝已实现并测试 · **config-only**＝只存在于配置、未真实运行 · **hypothetical**＝练习场景 · **future**＝建议的改进。" }}>
      <div className="split">
        <div className="split-left">
          <div className="nav-group"><T v={{ en: "Project case studies", zh: "项目案例" }} inline /></div>
          {project.map((c) => <button key={c.id} type="button" className={`tree-item ${current?.id === c.id ? "active" : ""}`} onClick={() => setId(c.id)}><T v={c.title} inline /></button>)}
          <div className="nav-group"><T v={{ en: "Hypothetical scenarios", zh: "假设场景" }} inline /></div>
          {hypo.map((c) => <button key={c.id} type="button" className={`tree-item ${current?.id === c.id ? "active" : ""}`} onClick={() => setId(c.id)}><T v={c.title} inline /></button>)}
          <div className="nav-group"><T v={{ en: "Module 16 lessons", zh: "模块 16 课程" }} inline /></div>
          {lessonsOf("m16").map((l) => <Link key={l.id} className="tree-item" to={`/lesson/${l.id}`}><T v={l.title} inline /></Link>)}
        </div>
        <div>{current ? <><h2 style={{ marginTop: 0 }}><T v={current.title} inline /></h2><Case key={current.id} c={current} /></> : <p className="muted">—</p>}</div>
      </div>
    </Page>
  )
}
