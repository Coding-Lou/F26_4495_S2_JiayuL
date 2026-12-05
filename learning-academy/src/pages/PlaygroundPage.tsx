import { Link, useParams } from "react-router-dom"
import { T, U } from "../i18n/lang"
import { Page, useQueryParam } from "../components/common"
import { Playground } from "../components/Playground"
import { simulations } from "../sims/registry"
import { NotFoundPage } from "./NotFoundPage"

export function PlaygroundPage() {
  const { category = "concurrency" } = useParams()
  const [simId, setSimId] = useQueryParam("sim")
  if (category !== "concurrency" && category !== "distributed") return <NotFoundPage />
  const list = simulations.filter((s) => s.category === category)
  const sim = list.find((s) => s.id === simId) ?? list[0]
  return (
    <Page title={category === "concurrency" ? { en: "Concurrency Playground", zh: "并发实验场" } : { en: "Distributed Systems Playground", zh: "分布式实验场" }}
      intro={{ en: "Step-based, controllable simulations driven by explicit state. Use ← / → to step and Space to play. They are educational models; real measurements live in the Performance & Reliability Lab.", zh: "由显式状态驱动、可控的分步模拟。用 ← / → 单步、空格播放。它们是教学模型；真实测量数据在“性能与可靠性实验室”。" }}>
      <div className="toolbar" role="tablist">
        {list.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={s.id === sim?.id} className={`btn ${s.id === sim?.id ? "" : "btn-ghost"} btn-sm`} onClick={() => setSimId(s.id)} data-testid={`sim-tab-${s.letter}`}>
            {s.letter} · <T v={s.title} inline />
          </button>
        ))}
        <Link className="small" to={category === "concurrency" ? "/playground/distributed" : "/playground/concurrency"}>
          {category === "concurrency" ? <U k="navDistributed" /> : <U k="navConcurrency" />} →
        </Link>
      </div>
      {sim ? <Playground key={sim.id} sim={sim} /> : <p className="muted">—</p>}
    </Page>
  )
}
