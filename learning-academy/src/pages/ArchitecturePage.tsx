import { T } from "../i18n/lang"
import { Page, useQueryParam } from "../components/common"
import { DiagramView } from "../components/DiagramView"
import { diagrams } from "../content/registry"

export function ArchitecturePage() {
  const [d, setD] = useQueryParam("d")
  const [node] = useQueryParam("node")
  const diagram = diagrams.find((x) => x.id === d) ?? diagrams[0]
  return (
    <Page title={{ en: "Project Architecture Explorer", zh: "项目架构探索器" }} intro={{ en: "Interactive diagrams of the real system. Solid boxes run and are tested in this repository; dashed boxes exist only as configuration; dotted boxes are proposals.", zh: "真实系统的交互式架构图。实线框表示在本仓库中实际运行并有测试；虚线框只存在于配置中；点线框是提议方案。" }}>
      {diagrams.length === 0 ? <p className="muted"><T v={{ en: "No diagrams in this content build.", zh: "当前内容版本中没有架构图。" }} inline /></p> : (
        <>
          <div className="toolbar">
            <label className="row"><T v={{ en: "Diagram", zh: "架构图" }} inline />
              <select value={diagram.id} onChange={(e) => setD(e.target.value)} data-testid="diagram-select">
                {diagrams.map((g) => <option key={g.id} value={g.id}>{g.order}. {g.title.en} · {g.title.zh}</option>)}
              </select>
            </label>
          </div>
          <DiagramView diagram={diagram} initialNode={node} />
        </>
      )}
    </Page>
  )
}
