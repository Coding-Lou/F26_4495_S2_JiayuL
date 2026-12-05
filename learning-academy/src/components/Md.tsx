import { marked } from "marked"
import { useMemo } from "react"
import { highlight } from "../lib/highlight"

marked.use({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      const html = highlight(text, lang || "text")
      return `<pre class="code md-code"><code class="hljs">${html}</code></pre>`
    },
    link({ href, text }) {
      const external = /^https?:/.test(href)
      return `<a href="${href}"${external ? ' target="_blank" rel="noreferrer"' : ""}>${text}</a>`
    },
  },
})

/** Renders trusted, locally bundled Markdown content. */
export function Md({ text, inline = false, lang = "en" }: { text: string; inline?: boolean; lang?: "en" | "zh" }) {
  const html = useMemo(() => (inline ? (marked.parseInline(text) as string) : (marked.parse(text) as string)), [text, inline])
  const Tag = inline ? "span" : "div"
  return <Tag className={inline ? "md md-inline" : "md"} lang={lang === "zh" ? "zh-CN" : "en"} dangerouslySetInnerHTML={{ __html: html }} />
}
