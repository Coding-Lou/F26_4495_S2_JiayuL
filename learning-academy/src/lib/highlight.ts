import hljs from "highlight.js/lib/core"
import java from "highlight.js/lib/languages/java"
import lua from "highlight.js/lib/languages/lua"
import sql from "highlight.js/lib/languages/sql"
import yaml from "highlight.js/lib/languages/yaml"
import json from "highlight.js/lib/languages/json"
import bash from "highlight.js/lib/languages/bash"
import javascript from "highlight.js/lib/languages/javascript"
import typescript from "highlight.js/lib/languages/typescript"
import properties from "highlight.js/lib/languages/properties"
import xml from "highlight.js/lib/languages/xml"
import markdown from "highlight.js/lib/languages/markdown"

hljs.registerLanguage("java", java)
hljs.registerLanguage("lua", lua)
hljs.registerLanguage("sql", sql)
hljs.registerLanguage("yaml", yaml)
hljs.registerLanguage("json", json)
hljs.registerLanguage("bash", bash)
hljs.registerLanguage("javascript", javascript)
hljs.registerLanguage("typescript", typescript)
hljs.registerLanguage("properties", properties)
hljs.registerLanguage("xml", xml)
hljs.registerLanguage("markdown", markdown)

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

export function highlight(code: string, lang: string): string {
  const l = lang === "promql" ? "text" : lang
  if (l && hljs.getLanguage(l)) {
    try {
      return hljs.highlight(code, { language: l, ignoreIllegals: true }).value
    } catch { /* fall through */ }
  }
  return escape(code)
}

/** Highlight per line while keeping multi-line spans balanced. */
export function highlightLines(code: string, lang: string): string[] {
  const html = highlight(code, lang)
  const out: string[] = []
  const open: string[] = []
  for (const raw of html.split("\n")) {
    const prefix = open.join("")
    const tags = raw.match(/<span[^>]*>|<\/span>/g) || []
    for (const t of tags) {
      if (t.startsWith("</")) open.pop()
      else open.push(t)
    }
    out.push(prefix + raw + "</span>".repeat(open.length))
  }
  return out
}
