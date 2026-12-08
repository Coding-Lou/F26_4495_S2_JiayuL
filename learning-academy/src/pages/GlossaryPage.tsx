import { useState } from "react"
import { T, U, useLang } from "../i18n/lang"
import { Page, Speak, LessonLink, useQueryParam } from "../components/common"
import { glossary } from "../content/registry"

export function GlossaryPage() {
  const { u } = useLang()
  const [t] = useQueryParam("t")
  const [q, setQ] = useState("")
  const list = glossary.filter((g) => !q || `${g.en} ${g.zh} ${g.definition.en} ${g.definition.zh}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <Page title={{ en: "Glossary", zh: "术语表" }} intro={{ en: `${glossary.length} terms with Chinese definitions, English interview terminology, project examples and pronunciation hints.`, zh: `${glossary.length} 个术语，包含中文定义、英文面试术语、项目示例和发音提示。` }}>
      <div className="toolbar"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={u("search")} aria-label="search glossary" data-testid="glossary-search" /><span className="small muted">{list.length}</span></div>
      <dl>
        {list.map((g) => (
          <div key={g.id} id={g.id} className="panel" style={g.id === t ? { outline: "2px solid var(--accent)" } : undefined} ref={(el) => { if (el && g.id === t) el.scrollIntoView({ block: "center" }) }}>
            <dt className="row between"><span><strong lang="en">{g.en}</strong> · <span lang="zh-CN">{g.zh}</span>{g.pronunciation && <span className="small muted"> /{g.pronunciation}/</span>}</span><Speak text={g.en} /></dt>
            <dd style={{ margin: "6px 0 0" }}>
              <T v={g.definition} md />
              <div className="note"><strong><T v={{ en: "In this project:", zh: "在本项目中：" }} inline /></strong> <T v={g.projectExample} md inline /></div>
              <div className="chips">{g.lessonIds?.map((l) => <LessonLink key={l} id={l} />)}</div>
            </dd>
          </div>
        ))}
      </dl>
      {list.length === 0 && <p className="muted"><U k="noResults" /></p>}
    </Page>
  )
}
