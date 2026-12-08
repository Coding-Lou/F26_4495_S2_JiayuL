import { useMemo, useState } from "react"
import { highlightLines } from "../lib/highlight"
import { useLang } from "../i18n/lang"

interface Props {
  code: string
  lang: string
  /** First line number shown (file line number of the first excerpt line). */
  startLine?: number
  /** File line numbers to emphasise. */
  highlight?: number[]
  maxHeight?: number
  label?: string
}

export function CodeView({ code, lang, startLine = 1, highlight = [], maxHeight, label }: Props) {
  const { u } = useLang()
  const [copied, setCopied] = useState(false)
  const lines = useMemo(() => highlightLines(code, lang), [code, lang])
  const hl = useMemo(() => new Set(highlight), [highlight])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard blocked */ }
  }
  return (
    <div className="codeview">
      <div className="codeview-bar">
        <span className="codeview-lang">{label ?? lang}</span>
        <button type="button" className="btn btn-ghost btn-xs" onClick={copy}>{copied ? u("copied") : u("copy")}</button>
      </div>
      <pre className="code" style={maxHeight ? { maxHeight } : undefined} tabIndex={0}>
        <code className="hljs">
          {lines.map((html, i) => {
            const n = startLine + i
            return (
              <span key={i} className={hl.has(n) ? "cl cl-hl" : "cl"} data-line={n}>
                <span className="ln" aria-hidden>{n}</span>
                <span className="lc" dangerouslySetInnerHTML={{ __html: html || " " }} />
                {"\n"}
              </span>
            )
          })}
        </code>
      </pre>
    </div>
  )
}
