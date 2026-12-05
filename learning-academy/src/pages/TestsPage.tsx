import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { T, U, useLang } from "../i18n/lang"
import { Page, Reveal, RefLink, LessonLink, useQueryParam, Notes } from "../components/common"
import { CodeView } from "../components/CodeView"
import { walkthroughs, walkthroughById, lessons } from "../content/registry"
import { loadTests, type TestEntry } from "../lib/data"
import type { TestWalkthrough } from "../content/schema"

export function runCommand(t: TestEntry): string {
  if (t.lang === "java") return `cd Project/Backend && mvn -pl ${t.module} test -Dtest=${t.className}#${t.method}`
  if (t.module === "perf-lab") return `cd perf-lab && node --test ${t.path.replace(/^perf-lab\//, "")} --test-name-pattern="${t.method.replace(/"/g, '\\"')}"`
  return `cd Project/Frontend && npx vitest run ${t.path.replace(/^Project\/Frontend\//, "")} -t "${t.method.replace(/"/g, '\\"')}"`
}

function assertLines(t: TestEntry): number[] {
  return t.code.split("\n").map((l, i) => (/assert|expect\(|verify\(|assertThat|Eventually/.test(l) ? t.startLine + i : -1)).filter((n) => n > 0)
}

function useTests() {
  const [tests, setTests] = useState<TestEntry[] | null>(null)
  useEffect(() => { loadTests().then(setTests) }, [])
  return tests
}

function Walkthrough({ w, test }: { w: TestWalkthrough; test?: TestEntry }) {
  const [step, setStep] = useState(0)
  const [predicted, setPredicted] = useState(false)
  const [guess, setGuess] = useState("")
  const relatedLessons = lessons.filter((l) => l.testWalkthroughIds?.includes(w.id))
  const rows: [string, string, typeof w.guarantee][] = [
    ["1", "What business guarantee is verified?", w.guarantee],
    ["2", "What could go wrong without the implementation?", w.withoutImplementation],
    ["3", "Why is this test necessary?", w.whyNecessary],
    ["5", "Real dependencies", w.realDeps],
    ["6", "Mocked dependencies", w.mockedDeps],
    ["7", "Test data preparation", w.dataSetup],
    ...(w.concurrencyControl ? [["8", "Concurrency control", w.concurrencyControl] as [string, string, typeof w.guarantee]] : []),
    ["9", "Operation executed", w.operation],
    ["10", "Assertions", w.assertions],
    ["11", "Why the assertions prove the claim", w.whyAssertionsProve],
    ["12", "What would make it fail", w.wouldFailIf],
    ["13", "What it does NOT prove", w.doesNotProve],
    ["15", "Interview angle", w.interviewAngle],
  ]
  const zh: Record<string, string> = { "1": "验证了什么业务保证？", "2": "没有该实现会出什么问题？", "3": "为什么需要这个测试？", "5": "真实依赖", "6": "Mock 的依赖", "7": "测试数据准备", "8": "并发控制", "9": "执行的操作", "10": "断言", "11": "为什么这些断言能证明结论", "12": "什么情况会让它失败", "13": "它不能证明什么", "15": "面试角度" }
  return (
    <div data-testid="walkthrough">
      <div className="chips">
        <span className="tag tag-accent">{w.kind}</span>
        {test?.tags.map((t) => <span key={t} className="tag">{t}</span>)}
        {test && <span className="small muted">{test.path}:{test.startLine}</span>}
      </div>
      {w.predict && (
        <div className="panel" style={{ marginTop: 10 }}>
          <h3 style={{ marginTop: 0 }}><T v={{ en: "Predict the test result", zh: "预测测试结果" }} inline /></h3>
          <T v={w.predict.question} md />
          {!predicted ? (
            <>
              <textarea value={guess} onChange={(e) => setGuess(e.target.value)} aria-label="prediction" placeholder="…" />
              <button type="button" className="btn btn-sm" onClick={() => setPredicted(true)} data-testid="predict-reveal"><T v={{ en: "Lock in my prediction and reveal", zh: "确定预测并显示答案" }} inline /></button>
            </>
          ) : (
            <div className="callout-ok"><T v={w.predict.answer} md /></div>
          )}
        </div>
      )}
      <div className="panel">
        <h3 style={{ marginTop: 0 }}><T v={{ en: "Step-by-step execution", zh: "逐步执行" }} inline /></h3>
        <div className="row">
          <button type="button" className="btn btn-ghost btn-sm" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>← <U k="stepPrev" /></button>
          <span className="small muted">{step + 1} / {w.steps.length}</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={step >= w.steps.length - 1} onClick={() => setStep((s) => s + 1)}><U k="stepNext" /> →</button>
        </div>
        <ol className="small">
          {w.steps.map((st, i) => (
            <li key={i} style={{ opacity: i <= step ? 1 : 0.4, fontWeight: i === step ? 600 : 400 }}>
              <T v={st.label} inline />: <T v={st.detail} md inline />
              {i <= step && st.expectedState && <div className="note" style={{ fontWeight: 400 }}><T v={{ en: "Expected state: ", zh: "预期状态：" }} inline /><T v={st.expectedState} md inline /></div>}
            </li>
          ))}
        </ol>
      </div>
      {test && (
        <>
          <h3><T v={{ en: "Test source (assertions highlighted)", zh: "测试源码（断言已高亮）" }} inline /></h3>
          <CodeView code={test.code} lang={test.lang} startLine={test.startLine} highlight={assertLines(test)} />
        </>
      )}
      <table className="data" style={{ marginTop: 10 }}>
        <tbody>
          {rows.map(([n, en, v]) => (
            <tr key={n}><th style={{ width: 230 }}>{n}. <T v={{ en, zh: zh[n] }} inline /></th><td><T v={v} md /></td></tr>
          ))}
          <tr><th>14. <T v={{ en: "How to run it", zh: "如何运行" }} inline /></th><td><code>{w.run}</code></td></tr>
        </tbody>
      </table>
      <div className="chips" style={{ marginTop: 8 }}>
        {w.productionRefs?.map((r) => <RefLink key={r} id={r} />)}
        {w.prereqLessons?.map((l) => <LessonLink key={l} id={l} />)}
        {relatedLessons.map((l) => <LessonLink key={l.id} id={l.id} />)}
      </div>
      <Notes k={`test:${w.id}`} />
    </div>
  )
}

function WriteMissingTest({ tests }: { tests: TestEntry[] }) {
  const pool = walkthroughs.filter((w) => tests.some((t) => t.id === w.testId))
  const [i, setI] = useState(0)
  const [draft, setDraft] = useState("")
  if (!pool.length) return <p className="muted">—</p>
  const w = pool[i % pool.length]
  const t = tests.find((x) => x.id === w.testId)!
  return (
    <div className="panel">
      <p className="small muted"><T v={{ en: "You get the business invariant. Write (or outline) the test that proves it — Arrange, Act, Assert — then compare with the project's real test. This is self-assessed: the browser does not run Java.", zh: "给出业务不变量，请写出（或列出提纲）证明它的测试——Arrange、Act、Assert——再与项目中的真实测试对比。自我评估：浏览器不会运行 Java。" }} inline /></p>
      <h3><T v={{ en: "Invariant", zh: "不变量" }} inline /></h3>
      <T v={w.guarantee} md />
      <p className="small"><strong><T v={{ en: "Real dependencies available:", zh: "可用的真实依赖：" }} inline /></strong> <T v={w.realDeps} md inline /></p>
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} style={{ minHeight: 180, fontFamily: "var(--mono)" }} aria-label="your test" placeholder={"@Test\nvoid ...() {\n  // Arrange\n  // Act\n  // Assert\n}"} />
      <Reveal label={<T v={{ en: "Compare with the real test", zh: "与真实测试对比" }} inline />}>
        <CodeView code={t.code} lang={t.lang} startLine={t.startLine} highlight={assertLines(t)} />
        <T v={w.assertions} md />
      </Reveal>
      <div className="row" style={{ marginTop: 8 }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setI((x) => x + 1); setDraft("") }}><T v={{ en: "Next invariant", zh: "下一个不变量" }} inline /> →</button>
        <span className="small muted">{(i % pool.length) + 1} / {pool.length}</span>
      </div>
    </div>
  )
}

export function TestsPage() {
  const tests = useTests()
  const { s } = useLang()
  const [wId, setW] = useQueryParam("w")
  const [tId, setT] = useQueryParam("t")
  const [tab, setTab] = useState<"walk" | "inventory" | "write" | "basics">(tId ? "inventory" : "walk")
  const [q, setQ] = useState("")
  const [mod, setMod] = useState("all")
  const [tag, setTag] = useState("all")
  const byId = useMemo(() => new Map((tests ?? []).map((t) => [t.id, t])), [tests])
  const modules = useMemo(() => [...new Set((tests ?? []).map((t) => t.module))].sort(), [tests])
  const tags = useMemo(() => [...new Set((tests ?? []).flatMap((t) => t.tags))].sort(), [tests])
  const filtered = (tests ?? []).filter((t) => (mod === "all" || t.module === mod) && (tag === "all" || t.tags.includes(tag)) && (!q || `${t.id} ${t.displayName ?? ""}`.toLowerCase().includes(q.toLowerCase())))
  const w = wId ? walkthroughById.get(wId) : walkthroughs[0]
  const raw = tId ? byId.get(tId) : undefined
  const rawWalk = tId ? walkthroughs.find((x) => x.testId === tId) : undefined

  return (
    <Page title={{ en: "Test Case Academy", zh: "测试用例学院" }} intro={{ en: "How we prove the code works. Every test listed here was discovered in the repository; walkthroughs explain the guarantee, the setup, the assertions, and — just as important — what the test does not prove.", zh: "我们如何证明代码是对的。这里列出的每个测试都来自仓库；讲解会说明保证、准备、断言，以及同样重要的——测试不能证明什么。" }}>
      <div className="toolbar" role="tablist">
        {([["walk", { en: `Walkthroughs (${walkthroughs.length})`, zh: `测试讲解（${walkthroughs.length}）` }], ["inventory", { en: `Inventory (${tests?.length ?? "…"})`, zh: `测试清单（${tests?.length ?? "…"}）` }], ["write", { en: "Write the missing test", zh: "补写测试" }], ["basics", { en: "AAA & Testcontainers", zh: "AAA 与 Testcontainers" }]] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`btn btn-sm ${tab === k ? "" : "btn-ghost"}`} onClick={() => setTab(k)}><T v={label} inline /></button>
        ))}
      </div>
      {!tests && <p className="muted"><U k="loading" /></p>}

      {tests && tab === "walk" && (
        <div className="split">
          <div className="split-left">
            {walkthroughs.map((x) => (
              <button key={x.id} type="button" className={`tree-item ${w?.id === x.id ? "active" : ""}`} onClick={() => setW(x.id)}>
                {x.testId.split("#")[1] ?? x.testId}<span className="mono">{x.testId.split("#")[0]} · {x.kind}</span>
              </button>
            ))}
          </div>
          <div>{w ? <><h2 style={{ marginTop: 0, wordBreak: "break-word" }}>{w.testId}</h2><Walkthrough key={w.id} w={w} test={byId.get(w.testId)} /></> : <p className="muted">—</p>}</div>
        </div>
      )}

      {tests && tab === "inventory" && (
        <div>
          <div className="toolbar">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={s({ en: "Search test class or method", zh: "搜索测试类或方法" })} aria-label="search tests" />
            <select value={mod} onChange={(e) => setMod(e.target.value)} aria-label="module"><option value="all">all modules</option>{modules.map((m) => <option key={m}>{m}</option>)}</select>
            <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="tag"><option value="all">all kinds</option>{tags.map((m) => <option key={m}>{m}</option>)}</select>
            <span className="small muted">{filtered.length}</span>
          </div>
          {raw && (
            <div className="panel" data-testid="test-detail">
              <h3 style={{ marginTop: 0, wordBreak: "break-word" }}>{raw.id}</h3>
              <div className="chips">{raw.tags.map((t) => <span key={t} className="tag">{t}</span>)}<span className="small muted">{raw.path}:{raw.startLine}-{raw.endLine}</span></div>
              {raw.displayName && <p className="small">{raw.displayName}</p>}
              {rawWalk && <p><button type="button" className="btn btn-sm" onClick={() => { setW(rawWalk.id); setT(null); setTab("walk") }}><T v={{ en: "Open the full walkthrough", zh: "打开完整讲解" }} inline /></button></p>}
              <CodeView code={raw.code} lang={raw.lang} startLine={raw.startLine} highlight={assertLines(raw)} />
              <p className="small"><U k="runLocally" />: <code>{runCommand(raw)}</code></p>
            </div>
          )}
          <table className="data">
            <thead><tr><th>Test</th><th>module</th><th>kind</th></tr></thead>
            <tbody>
              {filtered.slice(0, 300).map((t) => (
                <tr key={t.id}>
                  <td><button type="button" className="tree-item" style={{ padding: 0 }} onClick={() => setT(t.id)}>{t.className}#<strong>{t.method}</strong></button></td>
                  <td className="small">{t.module}</td>
                  <td className="small">{t.tags.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length > 300 && <p className="small muted"><T v={{ en: "Showing the first 300 — refine the search.", zh: "只显示前 300 条——请缩小搜索范围。" }} inline /></p>}
        </div>
      )}

      {tests && tab === "write" && <WriteMissingTest tests={tests} />}

      {tab === "basics" && (
        <div className="grid-2">
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Arrange – Act – Assert</h3>
            <T md v={{ en: "**Arrange** puts the system in a known state (create an event, load 10 seats into Redis). **Act** performs exactly the behaviour under test (200 threads call `admit`). **Assert** checks observable outcomes *and* state (10 ADMITTED, counter 0, set size 10). Keep one behaviour per test, and assert both the result and the side effects — a correct return value with a corrupted counter is still a bug.", zh: "**Arrange（准备）**把系统置于已知状态（创建活动、向 Redis 写入 10 个座位）。**Act（执行）**只执行被测行为（200 个线程调用 `admit`）。**Assert（断言）**检查可观察结果*和*状态（10 个 ADMITTED、计数器为 0、集合大小为 10）。一个测试只测一个行为，并同时断言结果和副作用——返回值正确但计数器被破坏，仍然是 bug。" }} />
          </div>
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Testcontainers</h3>
            <T md v={{ en: "Integration tests start **real** PostgreSQL, Redis and Kafka in Docker containers (see `support/TestPostgres`, `TestRedis`, `TestKafka`, `AbstractIntegrationTest`). Real infrastructure matters because the guarantees we test *are* infrastructure semantics: Lua atomicity, unique-index violations, row locks, consumer-group redelivery. A mock would simply return what we told it to. Cost: Docker is required and tests are slower; containers are usually started once and shared, so tests must isolate data (random event ids) instead of relying on a fresh database.", zh: "集成测试在 Docker 容器中启动**真实的** PostgreSQL、Redis 和 Kafka（见 `support/TestPostgres`、`TestRedis`、`TestKafka`、`AbstractIntegrationTest`）。真实基础设施很重要，因为我们测试的保证*本身*就是基础设施语义：Lua 原子性、唯一索引冲突、行锁、消费者组重投。Mock 只会返回我们让它返回的东西。代价：需要 Docker、测试更慢；容器通常只启动一次并共享，所以测试必须隔离数据（随机活动 id），而不能依赖全新数据库。" }} />
            <p className="small"><Link to="/lesson/m14-testcontainers"><T v={{ en: "Full lesson →", zh: "完整课程 →" }} inline /></Link></p>
          </div>
        </div>
      )}
    </Page>
  )
}
