#!/usr/bin/env node
/**
 * Builds the read-only source snapshot and evidence indexes the academy renders.
 *
 *   node scripts/build-index.mjs            rebuild every generated file
 *   node scripts/build-index.mjs --check    resolve again and report changed / broken references
 *                                           against the committed snapshot (exit 1 on broken)
 *   node scripts/build-index.mjs --if-missing   build only when generated files are absent
 *
 * Inputs (all read-only):
 *   content-refs/*.json                        source reference registry (curated anchors)
 *   Project/Backend/<module>/src/test/java      test inventory (every @Test method)
 *   perf-lab/server/test, Project/Frontend/src  JavaScript test inventory (names only + bodies)
 *   perf-lab/recorded/<run>/result.json         recorded experiment evidence
 *   deploy/perf-lab/grafana/dashboards/*.json   Grafana panels and PromQL
 *
 * Outputs: src/generated/{sources,tests,experiments,dashboards,meta}.json
 *
 * Only files named by a reference, a test or a dashboard are read; secrets and local
 * environment files are refused, and every excerpt is scanned for credential patterns.
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, basename, extname } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const ACADEMY = resolve(HERE, "..")
const REPO = resolve(ACADEMY, "..")
const OUT = join(ACADEMY, "src", "generated")
const args = new Set(process.argv.slice(2))
const CHECK = args.has("--check")

const OUTPUTS = ["sources.json", "tests.json", "experiments.json", "dashboards.json", "meta.json"]
if (args.has("--if-missing") && OUTPUTS.every((f) => existsSync(join(OUT, f)))) {
  process.exit(0)
}

const DENY = [/(^|\/)\.env(\.|$)/, /secret/i, /credential/i, /\.pem$/, /\.key$/, /\.p12$/, /\.jks$/, /id_rsa/, /\.local-storage\//, /node_modules\//, /\/target\//]
const SECRET_PATTERNS = [
  /(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?(?!\$\{)(?![A-Z_]+\})[A-Za-z0-9+/_-]{12,}/i,
  /sk-[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /AKIA[0-9A-Z]{16}/,
]

const sha = (s) => createHash("sha256").update(s).digest("hex")
const git = (cmd) => {
  try {
    return execFileSync("git", cmd.split(" "), { cwd: REPO, stdio: ["ignore", "pipe", "ignore"] }).toString().trim()
  } catch {
    return "unknown"
  }
}
const langOf = (p) =>
  ({ ".java": "java", ".lua": "lua", ".sql": "sql", ".yaml": "yaml", ".yml": "yaml", ".json": "json", ".js": "javascript", ".mjs": "javascript", ".ts": "typescript", ".tsx": "typescript", ".sh": "bash", ".properties": "properties", ".md": "markdown", ".conf": "text", ".xml": "xml" })[extname(p)] || "text"

const fileCache = new Map()
function readRepoFile(rel) {
  if (DENY.some((re) => re.test(rel))) throw new Error(`refused (deny-list): ${rel}`)
  const abs = resolve(REPO, rel)
  if (!abs.startsWith(REPO + "/")) throw new Error(`outside repository: ${rel}`)
  if (!existsSync(abs)) throw new Error(`file not found: ${rel}`)
  if (!fileCache.has(rel)) fileCache.set(rel, readFileSync(abs, "utf8"))
  return fileCache.get(rel)
}

/** Java-ish brace matcher that skips strings, chars, text blocks and comments. */
function matchBlockEnd(lines, startIdx) {
  let depth = 0
  let opened = false
  let inBlockComment = false
  let inTextBlock = false
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    for (let j = 0; j < line.length; j++) {
      const c = line[j]
      const two = line.slice(j, j + 2)
      const three = line.slice(j, j + 3)
      if (inBlockComment) {
        if (two === "*/") { inBlockComment = false; j++ }
        continue
      }
      if (inTextBlock) {
        if (three === '"""') { inTextBlock = false; j += 2 }
        continue
      }
      if (two === "//" || (c === "-" && line[j + 1] === "-" && langHint === "lua")) break
      if (two === "/*") { inBlockComment = true; j++; continue }
      if (three === '"""') { inTextBlock = true; j += 2; continue }
      if (c === '"' || c === "'") {
        const q = c
        j++
        while (j < line.length && line[j] !== q) { if (line[j] === "\\") j++; j++ }
        continue
      }
      if (c === "{") { depth++; opened = true }
      else if (c === "}") {
        depth--
        if (opened && depth === 0) return i
      }
    }
    if (!opened && i > startIdx + 12) return -1
  }
  return -1
}
let langHint = "java"

function findLine(lines, needle, fromIdx = 0, occurrence = 1) {
  let seen = 0
  for (let i = fromIdx; i < lines.length; i++) {
    if (lines[i].includes(needle)) {
      seen++
      if (seen === occurrence) return i
    }
  }
  return -1
}

function resolveRef(ref) {
  const text = readRepoFile(ref.path)
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  langHint = langOf(ref.path)
  let s = 0
  let e = lines.length - 1
  const mode = ref.mode || (ref.end ? "until" : ref.start ? "block" : "file")
  if (mode !== "file") {
    const from = ref.after ? findLine(lines, ref.after) : 0
    if (ref.after && from < 0) throw new Error(`'after' anchor not found: ${JSON.stringify(ref.after)}`)
    s = findLine(lines, ref.start, Math.max(from, 0), ref.occurrence || 1)
    if (s < 0) throw new Error(`start anchor not found: ${JSON.stringify(ref.start)}`)
    if (mode === "block") {
      e = matchBlockEnd(lines, s)
      if (e < 0) throw new Error(`no balanced block after: ${JSON.stringify(ref.start)}`)
    } else if (mode === "until") {
      e = findLine(lines, ref.end, s)
      if (e < 0) throw new Error(`end anchor not found: ${JSON.stringify(ref.end)}`)
    } else if (mode === "lines") {
      e = Math.min(lines.length - 1, s + (ref.count || 20) - 1)
    } else {
      throw new Error(`unknown mode ${mode}`)
    }
    if (ref.withDoc) {
      while (s > 0 && /^\s*(@|\*|\/\*\*|\/\/|\*\/)/.test(lines[s - 1])) s--
    }
  }
  if (e - s + 1 > (ref.maxLines || 420)) throw new Error(`excerpt too long (${e - s + 1} lines); narrow the anchors`)
  const code = lines.slice(s, e + 1).join("\n")
  for (const re of SECRET_PATTERNS) {
    if (re.test(code)) throw new Error(`excerpt matches a credential pattern (${re}); refusing to bundle`)
  }
  return {
    id: ref.id,
    path: ref.path,
    title: ref.title || basename(ref.path),
    symbol: ref.symbol || null,
    lang: langOf(ref.path),
    startLine: s + 1,
    endLine: e + 1,
    code,
    fileSha256: sha(text),
    excerptSha256: sha(code),
  }
}

// ---------------------------------------------------------------- sources
function buildSources() {
  const dir = join(ACADEMY, "content-refs")
  const refs = {}
  const problems = []
  const owners = {}
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    let list
    try {
      list = JSON.parse(readFileSync(join(dir, f), "utf8"))
    } catch (err) {
      problems.push({ file: f, id: null, error: `invalid JSON: ${err.message}` })
      continue
    }
    for (const ref of list) {
      if (!ref.id || !ref.path) {
        problems.push({ file: f, id: ref.id ?? null, error: "missing id or path" })
        continue
      }
      if (refs[ref.id]) {
        problems.push({ file: f, id: ref.id, error: `duplicate id (also in ${owners[ref.id]})` })
        continue
      }
      try {
        refs[ref.id] = resolveRef(ref)
        owners[ref.id] = f
      } catch (err) {
        problems.push({ file: f, id: ref.id, path: ref.path, error: err.message })
      }
    }
  }
  return { refs, problems }
}

// ---------------------------------------------------------------- tests
function walk(dir, pred, acc = []) {
  if (!existsSync(dir)) return acc
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "target" || name === "dist" || name.startsWith(".")) continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, pred, acc)
    else if (pred(p)) acc.push(p)
  }
  return acc
}

function classify(src, cls, path) {
  const tags = new Set()
  if (/@SpringBootTest/.test(src)) tags.add("spring-boot")
  if (/@WebMvcTest/.test(src)) tags.add("web-mvc")
  if (/@DataJpaTest/.test(src)) tags.add("data-jpa")
  if (/Testcontainers|PostgreSQLContainer|GenericContainer|TestPostgres|TestRedis|TestKafka|AbstractIntegrationTest|AbstractReadCacheTest|AbstractCdcKafkaTest|AbstractDatabaseTest|AbstractKafkaTest/.test(src)) tags.add("real-infrastructure")
  if (/Mockito|@Mock\b|@MockitoBean|mock\(/.test(src)) tags.add("mocks")
  if (/CountDownLatch|CyclicBarrier|ExecutorService|Executors\.|CompletableFuture|Phaser|Thread\(/.test(src)) tags.add("concurrency")
  if (/fault|Fault|halt|Halt|kill|Unavailable|outage/.test(src + cls)) tags.add("fault-injection")
  if (/Security|Token|Jwt|jwt|Authorization/.test(cls)) tags.add("security")
  if (/e2e|EndToEnd/i.test(path + cls)) tags.add("e2e")
  return [...tags]
}

function buildTests() {
  const tests = []
  const backend = join(REPO, "Project", "Backend")
  const javaFiles = walk(backend, (p) => p.includes("/src/test/java/") && p.endsWith(".java"))
  for (const abs of javaFiles) {
    const rel = relative(REPO, abs)
    const src = readFileSync(abs, "utf8")
    const lines = src.split("\n")
    const module = rel.split("/")[2]
    const cls = basename(abs, ".java")
    const pkg = (src.match(/^package\s+([\w.]+);/m) || [])[1] || ""
    const classTags = classify(src, cls, rel)
    const classDisplay = (src.match(/@DisplayName\("([^"]+)"\)\s*\n\s*(?:@[\w.()"= ,]+\s*\n\s*)*(?:public\s+|final\s+|abstract\s+)*class/) || [])[1] || null
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*@(Test|ParameterizedTest|RepeatedTest)\b/.test(lines[i])) continue
      // find the method signature line
      let j = i
      let display = null
      while (j < lines.length && !/\b(void|public|private|protected)\b[^;=]*\(/.test(lines[j]) || /^\s*@/.test(lines[j])) {
        const d = lines[j].match(/@DisplayName\("([^"]+)"\)/)
        if (d) display = d[1]
        j++
        if (j - i > 15) break
      }
      for (let k = Math.max(0, i - 4); k < i; k++) {
        const d = lines[k].match(/@DisplayName\("([^"]+)"\)/)
        if (d) display = d[1]
      }
      const m = (lines[j] || "").match(/(\w+)\s*\(/)
      if (!m) continue
      langHint = "java"
      let start = i
      while (start > 0 && /^\s*(@|\/\/)/.test(lines[start - 1])) start--
      const end = matchBlockEnd(lines, j)
      const body = lines.slice(start, (end < 0 ? j : end) + 1).join("\n")
      tests.push({
        id: `${cls}#${m[1]}`,
        module,
        className: cls,
        package: pkg,
        method: m[1],
        displayName: display,
        classDisplayName: classDisplay,
        path: rel,
        startLine: start + 1,
        endLine: (end < 0 ? j : end) + 1,
        lang: "java",
        tags: classTags,
        code: body.split("\n").slice(0, 220).join("\n"),
      })
    }
  }
  // JavaScript tests (perf-lab node:test, frontend vitest)
  const jsRoots = [join(REPO, "perf-lab", "server", "test"), join(REPO, "Project", "Frontend", "src")]
  for (const root of jsRoots) {
    for (const abs of walk(root, (p) => /\.test\.(m?js|tsx?)$/.test(p))) {
      const rel = relative(REPO, abs)
      const src = readFileSync(abs, "utf8")
      const lines = src.split("\n")
      const file = basename(abs)
      const module = rel.startsWith("perf-lab") ? "perf-lab" : "frontend"
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^\s*(?:test|it)\(\s*(["'`])(.+?)\1/)
        if (!m) continue
        langHint = "typescript"
        const end = matchBlockEnd(lines, i)
        tests.push({
          id: `${file}#${m[2]}`,
          module,
          className: file,
          package: "",
          method: m[2],
          displayName: m[2],
          classDisplayName: null,
          path: rel,
          startLine: i + 1,
          endLine: (end < 0 ? i : end) + 1,
          lang: abs.endsWith(".ts") || abs.endsWith(".tsx") ? "typescript" : "javascript",
          tags: classify(src, file, rel),
          code: lines.slice(i, (end < 0 ? i : end) + 1).slice(0, 160).join("\n"),
        })
      }
    }
  }
  // disambiguate duplicate ids
  const count = {}
  for (const t of tests) count[t.id] = (count[t.id] || 0) + 1
  for (const t of tests) if (count[t.id] > 1) t.id = `${t.module}:${t.id}`
  return tests
}

// ---------------------------------------------------------------- experiments
function trimSeries(v, max = 160) {
  if (Array.isArray(v)) {
    if (v.length > max) {
      const step = Math.ceil(v.length / max)
      return v.filter((_, i) => i % step === 0).map((x) => trimSeries(x, max))
    }
    return v.map((x) => trimSeries(x, max))
  }
  if (v && typeof v === "object") {
    const o = {}
    for (const [k, x] of Object.entries(v)) o[k] = trimSeries(x, max)
    return o
  }
  if (typeof v === "string" && v.length > 1200) return v.slice(0, 1200) + "…"
  return v
}

function buildExperiments() {
  const dir = join(REPO, "perf-lab", "recorded")
  const runs = []
  for (const d of readdirSync(dir).sort()) {
    const f = join(dir, d, "result.json")
    if (!existsSync(f)) continue
    let r
    try {
      r = JSON.parse(readFileSync(f, "utf8"))
    } catch {
      continue
    }
    const ev = r.events && !Array.isArray(r.events) ? r.events : null
    runs.push(
      trimSeries({
        runId: r.runId,
        dir: `perf-lab/recorded/${d}`,
        kind: r.kind || "registration",
        scenario: r.scenario,
        status: r.status,
        verdict: r.verdict,
        blocked: r.blocked,
        startedAt: r.startedAt,
        durationMs: r.durationMs,
        git: r.git ? { commit: r.git.commit, branch: r.git.branch, dirty: r.git.dirty } : null,
        environmentNote: r.environment?.note ?? null,
        config: r.config ? { ...r.config, effectiveLimits: undefined } : null,
        http: r.http
          ? { total: r.http.total, byStatus: r.http.byStatus, infrastructureErrors: r.http.infrastructureErrors, businessRejections: r.http.businessRejections, throughputRps: r.http.throughputRps, observedConcurrency: r.http.observedConcurrency }
          : null,
        latency: r.latency ?? null,
        kpis: r.kpis ?? ev?.kpis ?? null,
        invariants: (r.invariants || ev?.invariants || []).map((x) => ({ id: x.id, name: x.name, expected: x.expected, observed: x.observed, result: x.result, source: x.source })),
        summary: r.summary ?? null,
        limitations: r.limitations ?? null,
        measurementGaps: r.measurementGaps ?? null,
        recovery: r.recovery ?? null,
        observations: r.observations ?? null,
        comparison: ev?.comparison ?? null,
        expectedVsObserved: ev?.expectedVsObserved ?? null,
        faultInjection: ev?.faultInjection ?? null,
        latencyMs: ev?.latencyMs ?? null,
        notes: ev?.notes ?? null,
        series: ev?.series ?? null,
        timeline: r.timeline ?? null,
        error: r.error ?? null,
      }),
    )
  }
  return runs
}

// ---------------------------------------------------------------- dashboards
function buildDashboards() {
  const dir = join(REPO, "deploy", "perf-lab", "grafana", "dashboards")
  const out = []
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const d = JSON.parse(readFileSync(join(dir, f), "utf8"))
    const panels = []
    const visit = (list, row) => {
      for (const p of list || []) {
        if (p.type === "row") {
          visit(p.panels, p.title)
          if (!p.panels?.length) row = p.title
          continue
        }
        panels.push({
          title: p.title,
          type: p.type,
          row: row || null,
          description: p.description || null,
          unit: p.fieldConfig?.defaults?.unit || null,
          targets: (p.targets || []).map((t) => ({ expr: t.expr || t.rawSql || null, legend: t.legendFormat || null })).filter((t) => t.expr),
        })
      }
    }
    let currentRow = null
    for (const p of d.panels || []) {
      if (p.type === "row") {
        currentRow = p.title
        if (p.panels?.length) visit(p.panels, p.title)
      } else visit([p], currentRow)
    }
    out.push({ file: `deploy/perf-lab/grafana/dashboards/${f}`, id: basename(f, ".json"), title: d.title, uid: d.uid, description: d.description || null, panels })
  }
  return out
}

// ---------------------------------------------------------------- main
const sources = buildSources()
const commit = git("rev-parse HEAD")
const meta = {
  commit,
  shortCommit: commit.slice(0, 7),
  branch: git("rev-parse --abbrev-ref HEAD"),
  dirty: git("status --porcelain -- Project perf-lab deploy") !== "",
  generatedAt: new Date().toISOString(),
}

if (CHECK) {
  const prevPath = join(OUT, "sources.json")
  const prev = existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, "utf8")) : { refs: {} }
  const changed = []
  const moved = []
  for (const [id, r] of Object.entries(sources.refs)) {
    const p = prev.refs[id]
    if (!p) continue
    if (p.excerptSha256 !== r.excerptSha256) changed.push(`${id}  ${r.path}:${r.startLine}-${r.endLine}`)
    else if (p.startLine !== r.startLine) moved.push(`${id}  ${p.startLine} -> ${r.startLine}`)
  }
  const added = Object.keys(sources.refs).filter((id) => !prev.refs[id])
  console.log(`Snapshot commit ${prev.meta?.shortCommit ?? "?"} -> working tree ${meta.shortCommit}${meta.dirty ? " (dirty)" : ""}`)
  console.log(`Resolved: ${Object.keys(sources.refs).length}  broken: ${sources.problems.length}  changed: ${changed.length}  moved: ${moved.length}  new: ${added.length}`)
  for (const p of sources.problems) console.log(`BROKEN  ${p.id}  (${p.file}) ${p.path ?? ""}: ${p.error}`)
  for (const c of changed) console.log(`CHANGED ${c}`)
  for (const m of moved) console.log(`MOVED   ${m}`)
  for (const a of added) console.log(`NEW     ${a}`)
  process.exit(sources.problems.length ? 1 : 0)
}

mkdirSync(OUT, { recursive: true })
const tests = buildTests()
const experiments = buildExperiments()
const dashboards = buildDashboards()
writeFileSync(join(OUT, "sources.json"), JSON.stringify({ meta, refs: sources.refs, problems: sources.problems }, null, 1))
writeFileSync(join(OUT, "tests.json"), JSON.stringify({ meta, tests }))
writeFileSync(join(OUT, "experiments.json"), JSON.stringify({ meta, runs: experiments }))
writeFileSync(join(OUT, "dashboards.json"), JSON.stringify({ meta, dashboards }, null, 1))
writeFileSync(
  join(OUT, "meta.json"),
  JSON.stringify(
    {
      ...meta,
      counts: { refs: Object.keys(sources.refs).length, refProblems: sources.problems.length, tests: tests.length, runs: experiments.length, dashboards: dashboards.length, panels: dashboards.reduce((n, d) => n + d.panels.length, 0) },
    },
    null,
    1,
  ),
)
console.log(
  `sources: ${Object.keys(sources.refs).length} refs (${sources.problems.length} problems) | tests: ${tests.length} | runs: ${experiments.length} | dashboards: ${dashboards.length}`,
)
for (const p of sources.problems) console.log(`PROBLEM ${p.id} (${p.file}): ${p.error}`)
