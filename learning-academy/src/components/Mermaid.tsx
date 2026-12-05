import { useEffect, useId, useRef, useState } from "react"

let mermaidPromise: Promise<typeof import("mermaid").default> | null = null
function loadMermaid() {
  mermaidPromise ||= import("mermaid").then((m) => {
    m.default.initialize({ startOnLoad: false, securityLevel: "strict", fontFamily: "inherit" })
    return m.default
  })
  return mermaidPromise
}

function useDocTheme(): string {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "light")
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(document.documentElement.dataset.theme ?? "light"))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
    return () => obs.disconnect()
  }, [])
  return theme
}

/**
 * Mermaid treats ";" as a statement separator, so a sequence message such as
 * "BEGIN; INSERT ..." would end early. Escape semicolons in message / note text as #59;.
 */
export function sanitizeMermaid(src: string): string {
  if (!/^\s*sequenceDiagram/m.test(src)) return src
  return src.split("\n").map((line) => {
    const i = line.indexOf(":")
    if (i < 0) return line
    return line.slice(0, i + 1) + line.slice(i + 1).replace(/;/g, "#59;")
  }).join("\n")
}

/** Renders a Mermaid diagram from locally bundled source (no network); follows the light/dark theme. */
export function Mermaid({ source, caption }: { source: string; caption?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "")
  const ref = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const theme = useDocTheme()
  useEffect(() => {
    let cancelled = false
    setError(null)
    if (ref.current) ref.current.innerHTML = ""
    const directive = `%%{init: {"theme": "${theme === "dark" ? "dark" : "neutral"}"}}%%\n`
    loadMermaid()
      .then((m) => m.render(`mmd${id}${theme}`, directive + sanitizeMermaid(source)))
      .then(({ svg }) => {
        if (!cancelled && ref.current) ref.current.innerHTML = svg
      })
      .catch((e) => !cancelled && setError(String(e?.message ?? e)))
    return () => { cancelled = true }
  }, [id, source, theme])
  return (
    <figure className="mermaid-fig" data-error={error ?? undefined}>
      {error ? <pre className="code">{source}</pre> : <div ref={ref} className="mermaid-host" role="img" aria-label={caption ?? "diagram"} />}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  )
}
