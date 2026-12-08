import { useEffect, useRef, useState } from "react"
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom"
import { T, U, useLang, type LangMode } from "../i18n/lang"
import type { UiKey } from "../i18n/ui"
import { actions, useProgress } from "../store/progress"
import { search, type SearchHit } from "../lib/search"
import { meta } from "../lib/data"

interface NavItem { to: string; k: UiKey; n?: string }
const NAV: { group: { en: string; zh: string }; items: NavItem[] }[] = [
  { group: { en: "Learn", zh: "学习" }, items: [
    { to: "/", k: "navDashboard", n: "01" },
    { to: "/architecture", k: "navArchitecture", n: "02" },
    { to: "/path", k: "navPath", n: "03" },
    { to: "/source", k: "navSource", n: "04" },
  ] },
  { group: { en: "Practice", zh: "实践" }, items: [
    { to: "/playground/concurrency", k: "navConcurrency", n: "05" },
    { to: "/playground/distributed", k: "navDistributed", n: "06" },
    { to: "/tests", k: "navTests", n: "07" },
    { to: "/perf", k: "navPerf", n: "08" },
    { to: "/production", k: "navProd", n: "09" },
    { to: "/exercises", k: "navExercises" },
  ] },
  { group: { en: "Interview", zh: "面试" }, items: [
    { to: "/resume", k: "navResume", n: "10" },
    { to: "/questions", k: "navQuestions", n: "11" },
    { to: "/mock", k: "navMock", n: "12" },
    { to: "/coach", k: "navCoach" },
  ] },
  { group: { en: "Review", zh: "复习" }, items: [
    { to: "/flashcards", k: "navFlashcards", n: "13" },
    { to: "/assessment", k: "navAssessment", n: "14" },
    { to: "/presentation", k: "navPresentation", n: "15" },
    { to: "/plans", k: "navPlans" },
    { to: "/glossary", k: "navGlossary" },
  ] },
]

function useTheme() {
  const p = useProgress()
  const system = typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  const theme = p.theme ?? system
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  return theme
}

function SearchBox() {
  const { u, s } = useLang()
  const [q, setQ] = useState("")
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState(0)
  const nav = useNavigate()
  const hits: SearchHit[] = open ? search(q, s) : []
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement))) {
        e.preventDefault()
        ref.current?.focus()
      }
    }
    window.addEventListener("keydown", h)
    return () => window.removeEventListener("keydown", h)
  }, [])
  const go = (h: SearchHit) => { nav(h.to); setOpen(false); setQ("") }
  return (
    <div className="search-box" role="search">
      <input ref={ref} type="search" value={q} placeholder={u("searchPlaceholder")} aria-label={u("search")}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setSel(0) }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { setSel((x) => Math.min(hits.length - 1, x + 1)); e.preventDefault() }
          if (e.key === "ArrowUp") { setSel((x) => Math.max(0, x - 1)); e.preventDefault() }
          if (e.key === "Enter" && hits[sel]) go(hits[sel])
          if (e.key === "Escape") setOpen(false)
        }}
        role="combobox" aria-expanded={open && hits.length > 0} aria-controls="search-results" />
      {open && q.trim().length >= 2 && (
        <div className="search-results" id="search-results" role="listbox">
          {hits.length === 0 ? <div className="muted small" style={{ padding: 8 }}>{u("noResults")}</div> : hits.map((h, i) => (
            <a key={h.to + i} href={`#${h.to}`} role="option" aria-selected={i === sel} onMouseDown={(e) => { e.preventDefault(); go(h) }}>
              <span className="search-kind">{h.kind}</span>{h.title}{h.sub && <span className="muted small"> — {h.sub}</span>}
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

export function Layout() {
  const { mode, setMode, u } = useLang()
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => { setOpen(false); window.scrollTo?.(0, 0) }, [loc.pathname])
  const wide = loc.pathname.startsWith("/architecture") || loc.pathname.startsWith("/source") || loc.pathname.startsWith("/playground")
  const modes: [LangMode, UiKey][] = [["zh", "langZh"], ["en", "langEn"], ["bi", "langBi"]]
  return (
    <div className="app">
      <a href="#main" className="sr-only">Skip to content</a>
      <aside className={`sidebar ${open ? "open" : ""}`} aria-label="primary">
        <div className="brand">
          <div className="brand-mark" aria-hidden>
            <svg width="18" height="18" viewBox="0 0 32 32"><path d="M4 26 13 9l6 10 4-6 7 13z" fill="currentColor" /></svg>
          </div>
          <div>
            <div className="brand-name"><U k="appName" /></div>
            <div className="brand-sub">Outdoor Trip Companion · <U k="appSubtitle" /></div>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((g) => (
            <div key={g.group.en}>
              <div className="nav-group"><T v={g.group} inline /></div>
              {g.items.map((it) => (
                <NavLink key={it.to} to={it.to} end={it.to === "/"} className={({ isActive }) => (isActive ? "active" : "")}>
                  <span className="nav-num">{it.n ?? "·"}</span>
                  <span>{u(it.k)}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <button type="button" className="btn btn-ghost btn-sm menu-btn" aria-label="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>☰</button>
          <SearchBox />
          <div className="spacer" />
          <div className="seg" role="group" aria-label="language">
            {modes.map(([m, k]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} data-testid={`lang-${m}`}>{u(k)}</button>
            ))}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.setTheme(theme === "dark" ? "light" : "dark")} aria-label="theme" data-testid="theme-toggle">
            {theme === "dark" ? u("themeLight") : u("themeDark")}
          </button>
        </header>
        <main id="main" className={`content ${wide ? "wide" : ""}`}>
          <Outlet />
        </main>
        <footer className="footer">
          <T v={{ en: `Source snapshot ${meta.shortCommit} on ${meta.branch}${meta.dirty ? " (working tree had uncommitted changes)" : ""}, indexed ${meta.generatedAt.slice(0, 10)} · ${meta.counts.refs} source references · ${meta.counts.tests} tests indexed · ${meta.counts.runs} recorded runs. All progress is stored only in this browser.`, zh: `源码快照 ${meta.shortCommit}（分支 ${meta.branch}${meta.dirty ? "，工作区有未提交改动" : ""}），索引于 ${meta.generatedAt.slice(0, 10)} · ${meta.counts.refs} 个源码引用 · ${meta.counts.tests} 个测试 · ${meta.counts.runs} 次录制实验。所有进度只保存在本浏览器中。` }} inline />
        </footer>
      </div>
    </div>
  )
}
