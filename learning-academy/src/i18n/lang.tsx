import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react"
import type { L } from "../content/schema"
import { ui, type UiKey } from "./ui"
import { Md } from "../components/Md"

export type LangMode = "zh" | "en" | "bi"
const KEY = "bea.lang"

const listeners = new Set<() => void>()
function readLang(): LangMode {
  try {
    const v = localStorage.getItem(KEY)
    if (v === "zh" || v === "en" || v === "bi") return v
  } catch { /* storage unavailable */ }
  return "bi"
}
let current: LangMode = readLang()
export function setLangMode(m: LangMode) {
  current = m
  try { localStorage.setItem(KEY, m) } catch { /* ignore */ }
  document.documentElement.lang = m === "zh" ? "zh-CN" : "en"
  listeners.forEach((l) => l())
}
/** Test helper. */
export function __resetLang() { current = readLang() }

interface Ctx {
  mode: LangMode
  setMode: (m: LangMode) => void
  /** Plain string for attributes (zh in zh mode, en otherwise; "en / zh" in bi mode when short). */
  s: (v: L) => string
  /** UI label. */
  u: (k: UiKey) => string
}
const LangCtx = createContext<Ctx | null>(null)

export function LangProvider({ children }: { children: ReactNode }) {
  const mode = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => current, () => current)
  const s = useCallback((v: L) => (mode === "zh" ? v.zh : mode === "en" ? v.en : v.en === v.zh ? v.en : `${v.en} · ${v.zh}`), [mode])
  const u = useCallback((k: UiKey) => s(ui[k]), [s])
  const value = useMemo(() => ({ mode, setMode: setLangMode, s, u }), [mode, s, u])
  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>
}

export function useLang(): Ctx {
  const c = useContext(LangCtx)
  if (!c) throw new Error("useLang outside LangProvider")
  return c
}

/**
 * Renders localized content. In bilingual mode the Chinese explanation and the English
 * interview wording are shown side by side (stacked on narrow screens).
 */
export function T({ v, md = false, inline = false }: { v: L; md?: boolean; inline?: boolean }) {
  const { mode } = useLang()
  const render = (text: string, lang: "en" | "zh") =>
    md ? <Md text={text} inline={inline} lang={lang} /> : <span lang={lang === "zh" ? "zh-CN" : "en"}>{text}</span>
  if (mode === "en") return render(v.en, "en")
  if (mode === "zh") return render(v.zh, "zh")
  if (inline || !md) {
    if (v.en === v.zh) return render(v.en, "en")
    return (
      <span className="bi-inline">
        {render(v.zh, "zh")}
        <span className="bi-sep" aria-hidden> · </span>
        <span className="bi-en">{render(v.en, "en")}</span>
      </span>
    )
  }
  return (
    <div className="bi-block">
      <div className="bi-col bi-zh"><div className="bi-tag">中文</div>{render(v.zh, "zh")}</div>
      <div className="bi-col bi-en"><div className="bi-tag">English</div>{render(v.en, "en")}</div>
    </div>
  )
}

/** UI label component. */
export function U({ k }: { k: UiKey }) {
  return <T v={ui[k]} inline />
}
