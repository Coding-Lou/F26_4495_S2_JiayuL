import { useEffect, useMemo, useRef, useState } from "react"
import type { Diagram, DiagramNode } from "../content/schema"
import { T, useLang } from "../i18n/lang"
import { QuestionLink, RefLink, TestLink } from "./common"

const W = 160, H = 56

interface Box { id: string; x: number; y: number; w: number; h: number; label: string; node?: DiagramNode; groupId?: string }

function anchor(a: Box, b: Box): [number, number] {
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2
  const bx = b.x + b.w / 2, by = b.y + b.h / 2
  const dx = bx - ax, dy = by - ay
  if (dx === 0 && dy === 0) return [ax, ay]
  const sx = Math.abs(dx) > 0 ? (a.w / 2) / Math.abs(dx) : Infinity
  const sy = Math.abs(dy) > 0 ? (a.h / 2) / Math.abs(dy) : Infinity
  const s = Math.min(sx, sy)
  return [ax + dx * s, ay + dy * s]
}

function wrap(label: string, max = 20): string[] {
  const words = label.split(/\s+/)
  const lines: string[] = []
  let cur = ""
  for (const w of words) {
    if ((cur + " " + w).trim().length > max && cur) { lines.push(cur); cur = w } else cur = (cur + " " + w).trim()
  }
  if (cur) lines.push(cur)
  return lines.slice(0, 3)
}

export function DiagramView({ diagram, initialNode }: { diagram: Diagram; initialNode?: string | null }) {
  const { s } = useLang()
  const fit = useMemo(() => {
    if (!diagram.nodes.length) return { x: 0, y: 0, w: diagram.width, h: diagram.height }
    const x1 = Math.min(...diagram.nodes.map((n) => n.x)) - 40, y1 = Math.min(...diagram.nodes.map((n) => n.y)) - 40
    const x2 = Math.max(...diagram.nodes.map((n) => n.x + (n.w ?? W))) + 40, y2 = Math.max(...diagram.nodes.map((n) => n.y + (n.h ?? H))) + 40
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
  }, [diagram])
  const [view, setView] = useState(fit)
  const [selected, setSelected] = useState<string | null>(initialNode ?? null)
  const [pathId, setPathId] = useState<string | null>(null)
  const [failure, setFailure] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [full, setFull] = useState(false)
  const svgRef = useRef<SVGSVGElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => { setView(fit); setSelected(initialNode ?? null); setPathId(null); setCollapsed(new Set()) }, [diagram, initialNode, fit])
  useEffect(() => {
    const h = () => setFull(document.fullscreenElement === wrapRef.current)
    document.addEventListener("fullscreenchange", h)
    return () => document.removeEventListener("fullscreenchange", h)
  }, [])

  const boxes = useMemo(() => {
    const map = new Map<string, Box>()
    const groupBoxes = new Map<string, Box>()
    for (const n of diagram.nodes) {
      const b: Box = { id: n.id, x: n.x, y: n.y, w: n.w ?? W, h: n.h ?? H, label: n.label, node: n, groupId: n.group }
      if (n.group && collapsed.has(n.group)) {
        const g = groupBoxes.get(n.group)
        if (!g) groupBoxes.set(n.group, { id: `group:${n.group}`, x: b.x, y: b.y, w: b.w, h: b.h, label: diagram.groups?.find((x) => x.id === n.group)?.label ?? n.group, groupId: n.group })
        else {
          const x2 = Math.max(g.x + g.w, b.x + b.w), y2 = Math.max(g.y + g.h, b.y + b.h)
          g.x = Math.min(g.x, b.x); g.y = Math.min(g.y, b.y); g.w = x2 - g.x; g.h = y2 - g.y
        }
      } else map.set(n.id, b)
    }
    for (const g of groupBoxes.values()) {
      const cx = g.x + g.w / 2, cy = g.y + g.h / 2
      map.set(g.id, { ...g, x: cx - 90, y: cy - 30, w: 180, h: 60 })
    }
    return map
  }, [diagram, collapsed])

  const resolve = (nodeId: string) => {
    const n = diagram.nodes.find((x) => x.id === nodeId)
    if (n?.group && collapsed.has(n.group)) return `group:${n.group}`
    return nodeId
  }

  const activePath = diagram.paths.find((p) => p.id === pathId)
  const pathEdges = new Set(activePath?.edgeIds ?? [])
  const downstream = useMemo(() => {
    if (!failure || !selected) return new Set<string>()
    const out = new Set<string>()
    const stack = [selected]
    while (stack.length) {
      const cur = stack.pop()!
      for (const e of diagram.edges) if (e.from === cur && !out.has(e.id)) { out.add(e.id); stack.push(e.to) }
    }
    return out
  }, [failure, selected, diagram])
  const touched = new Set<string>()
  for (const e of diagram.edges) if (pathEdges.has(e.id)) { touched.add(e.from); touched.add(e.to) }

  const zoom = (f: number, cx?: number, cy?: number) => setView((v) => {
    const nw = Math.min(diagram.width * 3, Math.max(diagram.width / 6, v.w * f))
    const nh = nw * (v.h / v.w)
    const px = cx ?? v.x + v.w / 2, py = cy ?? v.y + v.h / 2
    return { x: px - (px - v.x) * (nw / v.w), y: py - (py - v.y) * (nh / v.h), w: nw, h: nh }
  })
  const toSvg = (clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: view.x + ((clientX - r.left) / r.width) * view.w, y: view.y + ((clientY - r.top) / r.height) * view.h }
  }
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 1) return
    const p = toSvg(e.clientX, e.clientY)
    zoom(e.deltaY > 0 ? 1.12 : 1 / 1.12, p.x, p.y)
  }
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as Element).closest(".arch-node")) return
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    setDragging(true)
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current || !svgRef.current) return
    const r = svgRef.current.getBoundingClientRect()
    const dx = ((e.clientX - drag.current.x) / r.width) * view.w
    const dy = ((e.clientY - drag.current.y) / r.height) * view.h
    setView((v) => ({ ...v, x: drag.current!.vx - dx, y: drag.current!.vy - dy }))
  }
  const onPointerUp = () => { drag.current = null; setDragging(false) }
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen?.()
    else wrapRef.current?.requestFullscreen?.().catch(() => setFull((f) => !f))
  }

  const sel = diagram.nodes.find((n) => n.id === selected)
  const kindLabel: Record<DiagramNode["kind"], string> = { client: "client", service: "service", datastore: "data store", broker: "broker", infra: "infra", external: "external", component: "component", observability: "observability" }

  return (
    <div className="arch-layout">
      <div>
        <div className="toolbar">
          <label className="row small"><T v={{ en: "Highlight path", zh: "高亮路径" }} inline />
            <select value={pathId ?? ""} onChange={(e) => setPathId(e.target.value || null)} data-testid="path-select">
              <option value="">—</option>
              {diagram.paths.map((p) => <option key={p.id} value={p.id}>[{p.kind}] {s(p.label)}</option>)}
            </select>
          </label>
          <label className="check small"><input type="checkbox" checked={failure} onChange={(e) => setFailure(e.target.checked)} data-testid="failure-toggle" /><T v={{ en: "Failure mode (select a component)", zh: "故障模式（选择一个组件）" }} inline /></label>
          {(diagram.groups ?? []).map((g) => (
            <button key={g.id} type="button" className="btn btn-ghost btn-xs" aria-pressed={collapsed.has(g.id)} onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n })}>
              {collapsed.has(g.id) ? "⊞" : "⊟"} {g.label}
            </button>
          ))}
        </div>
        <div ref={wrapRef} className={`arch-canvas ${full ? "fullscreen" : ""}`}>
          <div className="arch-zoom">
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => zoom(1 / 1.25)} aria-label="zoom in">＋</button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => zoom(1.25)} aria-label="zoom out">－</button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setView(fit)} aria-label="reset view">⟲</button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={toggleFull} aria-label="fullscreen" data-testid="fullscreen">⛶</button>
          </div>
          <svg ref={svgRef} viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} className={dragging ? "dragging" : ""} onWheel={onWheel}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp} role="img" aria-label={s(diagram.title)}>
            <defs>
              <marker id={`arrow-${diagram.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--border-strong)" /></marker>
              <marker id={`arrow-hl-${diagram.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--accent)" /></marker>
            </defs>
            {(diagram.groups ?? []).filter((g) => !collapsed.has(g.id)).map((g) => {
              const members = diagram.nodes.filter((n) => n.group === g.id)
              if (!members.length) return null
              const x1 = Math.min(...members.map((n) => n.x)) - 14, y1 = Math.min(...members.map((n) => n.y)) - 24
              const x2 = Math.max(...members.map((n) => n.x + (n.w ?? W))) + 14, y2 = Math.max(...members.map((n) => n.y + (n.h ?? H))) + 14
              return <g key={g.id} className="arch-group"><rect x={x1} y={y1} width={x2 - x1} height={y2 - y1} rx={10} /><text x={x1 + 8} y={y1 + 14}>{g.label}</text></g>
            })}
            {diagram.edges.map((e) => {
              const a = boxes.get(resolve(e.from)), b = boxes.get(resolve(e.to))
              if (!a || !b || a.id === b.id) return null
              const [x1, y1] = anchor(a, b)
              const [x2, y2] = anchor(b, a)
              const hl = pathEdges.has(e.id) || downstream.has(e.id)
              const cls = ["arch-edge", e.async ? "async" : "", hl ? "hl" : "", downstream.has(e.id) ? "hl-failure" : "", hl && activePath?.kind === "read" ? "hl-read" : "", hl && activePath?.kind === "failure" ? "hl-failure" : "", (pathId && !hl) || (failure && selected && !downstream.has(e.id)) ? "dim" : ""].join(" ")
              return (
                <g key={e.id} className={cls} data-edge={e.id}>
                  <path d={`M${x1},${y1} L${x2},${y2}`} markerEnd={`url(#${hl ? "arrow-hl-" : "arrow-"}${diagram.id})`} />
                  {e.label && <text x={(x1 + x2) / 2 + 4} y={(y1 + y2) / 2 - 4}>{e.label.length > 34 ? e.label.slice(0, 33) + "…" : e.label}</text>}
                </g>
              )
            })}
            {[...boxes.values()].map((b) => {
              const n = b.node
              const isGroup = b.id.startsWith("group:")
              const dim = pathId ? !touched.has(b.id) && !isGroup : false
              const cls = ["arch-node", n ? `k-${n.kind} s-${n.status}` : "k-component", selected === b.id ? "selected" : "", failure && selected === b.id ? "failed" : "", dim ? "dim" : ""].join(" ")
              const lines = wrap(b.label)
              return (
                <g key={b.id} className={cls} tabIndex={0} role="button" aria-label={b.label} data-node={b.id}
                  onClick={() => (isGroup ? setCollapsed((c) => { const nn = new Set(c); nn.delete(b.groupId!); return nn }) : setSelected(b.id))}
                  onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); if (isGroup) setCollapsed((c) => { const nn = new Set(c); nn.delete(b.groupId!); return nn }); else setSelected(b.id) } }}>
                  <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={8} />
                  {lines.map((ln, i) => <text key={i} x={b.x + b.w / 2} y={b.y + b.h / 2 + (i - (lines.length - 1) / 2) * 14 + 2} textAnchor="middle">{ln}</text>)}
                  {n && <text className="kind" x={b.x + 6} y={b.y + 11}>{kindLabel[n.kind]}{n.status !== "verified" ? ` · ${n.status}` : ""}</text>}
                  {isGroup && <text className="kind" x={b.x + 6} y={b.y + 11}>group (click to expand)</text>}
                </g>
              )
            })}
          </svg>
          <div className="arch-legend">─ sync · ┄ async · ▭ verified · ┅ config-only · ··· proposed · <T v={{ en: "drag to pan, ctrl/⌘ + wheel to zoom", zh: "拖动平移，Ctrl/⌘ + 滚轮缩放" }} inline /></div>
        </div>
        {activePath && <p className="small muted" style={{ marginTop: 6 }}><T v={activePath.label} inline /></p>}
      </div>
      <aside className="arch-side" aria-live="polite">
        {!sel ? (
          <div>
            <h3 style={{ marginTop: 0 }}><T v={diagram.title} inline /></h3>
            <T v={diagram.description} md />
            <p className="small muted"><T v={{ en: "Click a component to see what it does, why it exists, its inputs and outputs, its owner, source files, failure behaviour, tests and interview questions.", zh: "点击组件，查看它做什么、为什么存在、输入输出、归属服务、源码文件、故障行为、相关测试与面试题。" }} inline /></p>
          </div>
        ) : (
          <div data-testid="node-panel">
            <div className="eyebrow">{kindLabel[sel.kind]} · {sel.info.owner}</div>
            <h3 style={{ marginTop: 2 }}>{sel.label}</h3>
            <span className={`tag ${sel.status === "verified" ? "tag-ok" : sel.status === "config-only" ? "tag-warn" : "tag-info"}`}>{sel.status}</span>
            <h4><T v={{ en: "What it does", zh: "作用" }} inline /></h4><T v={sel.info.what} md />
            <h4><T v={{ en: "Why it exists", zh: "为什么需要" }} inline /></h4><T v={sel.info.why} md />
            <h4><T v={{ en: "Receives", zh: "输入" }} inline /></h4><T v={sel.info.receives} md />
            <h4><T v={{ en: "Produces", zh: "输出" }} inline /></h4><T v={sel.info.produces} md />
            <h4 style={{ color: failure ? "var(--bad)" : undefined }}><T v={{ en: "If it fails", zh: "如果它失败" }} inline /></h4><T v={sel.info.failure} md />
            {!!sel.info.refs?.length && <><h4><T v={{ en: "Source", zh: "源码" }} inline /></h4><div className="chips">{sel.info.refs.map((r) => <RefLink key={r} id={r} />)}</div></>}
            {!!sel.info.testIds?.length && <><h4><T v={{ en: "Tests", zh: "测试" }} inline /></h4><div className="chips">{sel.info.testIds.map((t) => <TestLink key={t} id={t} />)}</div></>}
            {!!sel.info.questionIds?.length && <><h4><T v={{ en: "Interview questions", zh: "面试题" }} inline /></h4><div className="chips">{sel.info.questionIds.map((q) => <QuestionLink key={q} id={q} />)}</div></>}
            <p><button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(null)}><T v={{ en: "Back to overview", zh: "返回概览" }} inline /></button></p>
          </div>
        )}
      </aside>
    </div>
  )
}
