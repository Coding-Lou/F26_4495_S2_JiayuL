import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { T, U, useLang } from "../i18n/lang"
import { exerciseById, glossaryById, lessonById, moduleById, nextLesson, prevLesson, questionById, walkthroughById } from "../content/registry"
import { simById } from "../sims/registry"
import { Mermaid } from "../components/Mermaid"
import { BookmarkButton, CodeBlockView, LessonLink, Notes, Reveal, SourceExcerptView, Speak, TestLink, Timer } from "../components/common"
import { QuestionCard } from "../components/QuestionCard"
import { actions, useProgress } from "../store/progress"
import { lessonStatus } from "../store/mastery"
import { NotFoundPage } from "./NotFoundPage"
import type { L } from "../content/schema"

const STEPS: { id: string; title: L }[] = [
  { id: "s1", title: { en: "Business problem", zh: "业务问题" } },
  { id: "s2", title: { en: "Prerequisites", zh: "前置知识" } },
  { id: "s3", title: { en: "Naive implementation", zh: "朴素实现" } },
  { id: "s4", title: { en: "Failure visualization", zh: "失败可视化" } },
  { id: "s5", title: { en: "Correct solution", zh: "正确方案" } },
  { id: "s6", title: { en: "Real project source", zh: "项目真实源码" } },
  { id: "s7", title: { en: "Test walkthrough", zh: "测试讲解" } },
  { id: "s8", title: { en: "Alternatives & trade-offs", zh: "替代方案与权衡" } },
  { id: "s9", title: { en: "Failure scenarios", zh: "故障场景" } },
  { id: "s10", title: { en: "Active recall", zh: "主动回忆" } },
  { id: "s11", title: { en: "Quiz", zh: "测验" } },
  { id: "s12", title: { en: "Implement it yourself", zh: "独立实现" } },
  { id: "s13", title: { en: "Interview questions", zh: "面试题" } },
  { id: "s14", title: { en: "Spoken English answers", zh: "英语口语回答" } },
  { id: "s15", title: { en: "Summary", zh: "总结" } },
]

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  const st = STEPS[n - 1]
  return (
    <section className="step" id={st.id} aria-labelledby={`${st.id}-h`}>
      <h2 id={`${st.id}-h`}><span className="step-num">{n}</span><T v={st.title} inline /></h2>
      {children}
    </section>
  )
}

function Status({ lessonId }: { lessonId: string }) {
  const p = useProgress()
  const l = lessonById.get(lessonId)!
  const st = lessonStatus(l, p)
  const items: [boolean, Parameters<typeof U>[0]["k"]][] = [[st.viewed, "st_viewed"], [st.understood, "st_understood"], [st.quizPassed, "st_quiz"], [st.implemented, "st_implemented"], [st.english, "st_english"], [st.mastered, "st_mastered"]]
  return (
    <div className="status-row" aria-label="lesson status">
      {items.map(([on, k]) => <span key={k} className={`status-pill ${on ? "on" : ""}`}>{on ? "✓ " : ""}<U k={k} /></span>)}
    </div>
  )
}

function Flag({ lessonId, flag, k }: { lessonId: string; flag: "understood" | "implemented" | "english"; k: "markUnderstood" | "markImplemented" | "markEnglish" }) {
  const p = useProgress()
  const on = !!p.lessons[lessonId]?.[flag]
  return (
    <label className="check" style={{ fontWeight: 600 }}>
      <input type="checkbox" checked={on} onChange={(e) => actions.setLessonFlag(lessonId, flag, e.target.checked)} data-testid={`flag-${flag}`} />
      <U k={k} />
    </label>
  )
}

function SpokenPractice({ spoken }: { spoken: { s30: string; s60: string; s120: string } }) {
  const [hidden, setHidden] = useState(true)
  const [len, setLen] = useState<"s30" | "s60" | "s120">("s30")
  const secs = { s30: 30, s60: 60, s120: 120 }[len]
  return (
    <div className="panel">
      <div className="row between">
        <div className="seg" role="group" aria-label="answer length">
          {(["s30", "s60", "s120"] as const).map((k) => <button key={k} type="button" aria-pressed={len === k} onClick={() => setLen(k)}>{k === "s120" ? "2 min" : k.slice(1) + " s"}</button>)}
        </div>
        <Timer seconds={secs} onDone={(sec) => actions.logInterview({ mode: "spoken", seconds: sec })} />
      </div>
      <p className="small muted"><T v={{ en: "Practise out loud first with the answer hidden, then compare.", zh: "先隐藏答案、大声练习，再对照参考答案。" }} inline /></p>
      <div className="row">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHidden((h) => !h)}>{hidden ? <T v={{ en: "Show model answer", zh: "显示参考回答" }} inline /> : <T v={{ en: "Hide model answer", zh: "隐藏参考回答" }} inline />}</button>
        <Speak text={spoken[len]} />
      </div>
      {!hidden && <p className="spoken" lang="en">{spoken[len]}</p>}
    </div>
  )
}

export function LessonPage() {
  const { id = "" } = useParams()
  const { s } = useLang()
  const lesson = lessonById.get(id)
  useEffect(() => { if (lesson) actions.viewLesson(lesson.id) }, [lesson])
  useEffect(() => { if (lesson) document.title = `${s(lesson.title)} — Backend Engineering Academy` }, [lesson, s])
  if (!lesson) return <NotFoundPage />
  const mod = moduleById.get(lesson.moduleId)
  const prev = prevLesson(lesson.id)
  const next = nextLesson(lesson.id)
  const quiz = lesson.quizIds.map((q) => questionById.get(q)).filter(Boolean)
  const interview = (lesson.interviewIds ?? []).map((q) => questionById.get(q)).filter(Boolean)
  const exercise = lesson.exerciseId ? exerciseById.get(lesson.exerciseId) : undefined
  const has = {
    s2: !!lesson.prerequisiteKnowledge || lesson.prereqs.length > 0,
    s3: !!lesson.naive,
    s4: !!lesson.failure,
    s6: !!lesson.sourceRefs?.length || !!lesson.extraCode?.length,
    s7: !!lesson.testWalkthroughIds?.length,
    s8: !!lesson.tradeoffs?.length,
    s9: !!lesson.failureScenarios?.length,
    s12: !!exercise,
    s13: interview.length > 0,
    s14: !!lesson.spoken,
  }
  const visible = STEPS.filter((st) => (has as Record<string, boolean>)[st.id] !== false)

  return (
    <article>
      <nav className="crumbs" aria-label="breadcrumb">
        <Link to="/path"><U k="navPath" /></Link> ›
        {mod && <Link to={`/module/${mod.id}`}>{mod.id.toUpperCase()} · <T v={mod.title} inline /></Link>} ›
        <span><T v={lesson.title} inline /></span>
      </nav>
      <header className="lesson-head">
        <h1><T v={lesson.title} inline /></h1>
        <div className="chips">
          <span className="tag">{lesson.depth === "core" ? "Core lesson · 核心课" : "Concept · 概念课"}</span>
          <span className="tag">⏱ {lesson.estMinutes} <U k="minutes" /></span>
          {lesson.experiments?.map((e) => <Link key={e} className="tag tag-warn" to={`/perf?exp=${e}`}>{e}</Link>)}
          <BookmarkButton k={`lesson:${lesson.id}`} />
        </div>
        <Status lessonId={lesson.id} />
      </header>
      <nav className="lesson-steps" aria-label="steps">
        {visible.map((st) => <a key={st.id} href={`#${st.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(st.id)?.scrollIntoView({ behavior: "smooth" }) }}>{STEPS.indexOf(st) + 1}. <T v={st.title} inline /></a>)}
      </nav>

      <Step n={1}><T v={lesson.businessProblem} md /></Step>

      {has.s2 && (
        <Step n={2}>
          {lesson.prerequisiteKnowledge && <T v={lesson.prerequisiteKnowledge} md />}
          {lesson.prereqs.length > 0 && <div className="chips"><span className="small muted"><T v={{ en: "Study first:", zh: "先学习：" }} inline /></span>{lesson.prereqs.map((p) => <LessonLink key={p} id={p} />)}</div>}
          {lesson.glossary && lesson.glossary.length > 0 && (
            <div className="chips" style={{ marginTop: 6 }}>
              <span className="small muted"><U k="navGlossary" />:</span>
              {lesson.glossary.map((g) => { const e = glossaryById.get(g); return e ? <Link key={g} className="tag" to={`/glossary?t=${g}`}>{e.en} · {e.zh}</Link> : null })}
            </div>
          )}
        </Step>
      )}

      {lesson.naive && (
        <Step n={3}>
          <T v={lesson.naive.explanation} md />
          {lesson.naive.code && <CodeBlockView block={lesson.naive.code} />}
        </Step>
      )}

      {lesson.failure && (
        <Step n={4}>
          <T v={lesson.failure.explanation} md />
          {lesson.failure.mermaid && <Mermaid source={lesson.failure.mermaid} />}
          {lesson.failure.playgroundId && simById.get(lesson.failure.playgroundId) && (
            <p><Link className="btn btn-sm" to={`/playground/${simById.get(lesson.failure.playgroundId)!.category}?sim=${lesson.failure.playgroundId}`}>▶ <T v={simById.get(lesson.failure.playgroundId)!.title} inline /></Link></p>
          )}
        </Step>
      )}

      <Step n={5}>
        <T v={lesson.solution} md />
        {lesson.solutionMermaid && <Mermaid source={lesson.solutionMermaid} />}
        {lesson.playgrounds && lesson.playgrounds.length > 0 && (
          <div className="chips">
            <span className="small muted"><T v={{ en: "Interactive:", zh: "交互演示：" }} inline /></span>
            {lesson.playgrounds.filter((p) => simById.has(p)).map((p) => { const sim = simById.get(p)!; return <Link key={p} className="tag tag-accent" to={`/playground/${sim.category}?sim=${p}`}>▶ {sim.letter} · <T v={sim.title} inline /></Link> })}
          </div>
        )}
      </Step>

      {has.s6 && (
        <Step n={6}>
          {lesson.sourceRefs?.map((u) => <SourceExcerptView key={u.ref} use={u} />)}
          {lesson.extraCode?.map((c, i) => <CodeBlockView key={i} block={c} />)}
        </Step>
      )}

      {has.s7 && (
        <Step n={7}>
          <p className="small muted"><T v={{ en: "Open a test to walk through Arrange → Act → Assert, predict the result, and see what it does not prove.", zh: "打开测试，按 Arrange → Act → Assert 逐步讲解，先预测结果，再看它不能证明什么。" }} inline /></p>
          <ul className="list-plain">
            {lesson.testWalkthroughIds!.map((t) => {
              const w = walkthroughById.get(t)
              return (
                <li key={t}>
                  <TestLink id={t} /> {w && <span className="small"><T v={w.guarantee} md inline /></span>}
                </li>
              )
            })}
          </ul>
        </Step>
      )}

      {has.s8 && (
        <Step n={8}>
          <div className="tradeoff small muted" aria-hidden><strong><T v={{ en: "Option", zh: "方案" }} inline /></strong><strong><T v={{ en: "Pros", zh: "优点" }} inline /></strong><strong><T v={{ en: "Cons", zh: "缺点" }} inline /></strong></div>
          {lesson.tradeoffs!.map((t, i) => (
            <div key={i} className="tradeoff">
              <div><strong><T v={t.option} md inline /></strong></div>
              <div><T v={t.pros} md /></div>
              <div><T v={t.cons} md /></div>
            </div>
          ))}
        </Step>
      )}

      {has.s9 && (
        <Step n={9}>
          <table className="data">
            <thead><tr><th><T v={{ en: "Stage", zh: "阶段" }} inline /></th><th><T v={{ en: "What happens", zh: "会发生什么" }} inline /></th><th><T v={{ en: "Recovery", zh: "恢复" }} inline /></th></tr></thead>
            <tbody>
              {lesson.failureScenarios!.map((f, i) => (
                <tr key={i}><td><T v={f.stage} md inline /></td><td><T v={f.whatHappens} md /></td><td><T v={f.recovery} md /></td></tr>
              ))}
            </tbody>
          </table>
        </Step>
      )}

      <Step n={10}>
        {lesson.recall.map((r, i) => (
          <div key={i} className="panel">
            <div><strong>Q{i + 1}.</strong> <T v={r.prompt} md inline /></div>
            <Reveal label={<T v={{ en: "I answered — show the model answer", zh: "我答完了——显示参考答案" }} inline />}>
              <div className="recall-answer"><T v={r.answer} md /></div>
            </Reveal>
          </div>
        ))}
        <Flag lessonId={lesson.id} flag="understood" k="markUnderstood" />
      </Step>

      <Step n={11}>
        {quiz.length === 0 && <p className="muted">—</p>}
        {quiz.map((q) => <QuestionCard key={q!.id} q={q!} />)}
      </Step>

      {exercise && (
        <Step n={12}>
          <h3><T v={exercise.title} inline /></h3>
          <T v={exercise.requirements} md />
          <p><Link className="btn btn-sm" to={`/exercises?ex=${exercise.id}`}><T v={{ en: "Open the exercise", zh: "打开练习" }} inline /></Link></p>
          <Flag lessonId={lesson.id} flag="implemented" k="markImplemented" />
        </Step>
      )}

      {interview.length > 0 && (
        <Step n={13}>
          {interview.map((q) => <QuestionCard key={q!.id} q={q!} />)}
        </Step>
      )}

      {lesson.spoken && (
        <Step n={14}>
          <SpokenPractice spoken={lesson.spoken} />
          <Flag lessonId={lesson.id} flag="english" k="markEnglish" />
        </Step>
      )}

      <Step n={15}>
        <div className="grid-2">
          <div className="panel">
            <h3><T v={{ en: "Key points", zh: "要点" }} inline /></h3>
            <ul>{lesson.summary.keyPoints.map((k, i) => <li key={i}><T v={k} md inline /></li>)}</ul>
          </div>
          <div className="panel">
            <h3><T v={{ en: "Common misconceptions", zh: "常见误区" }} inline /></h3>
            <ul>{lesson.summary.misconceptions.map((k, i) => <li key={i}><T v={k} md inline /></li>)}</ul>
          </div>
        </div>
        {(lesson.sourceRefs?.length || lesson.testWalkthroughIds?.length) && (
          <div className="chips" style={{ marginTop: 10 }}>
            <span className="small muted"><T v={{ en: "Sources & tests:", zh: "源码与测试：" }} inline /></span>
            {lesson.sourceRefs?.map((r) => <Link key={r.ref} className="tag" to={`/source?ref=${r.ref}`}>{r.ref}</Link>)}
            {lesson.testWalkthroughIds?.map((t) => <TestLink key={t} id={t} />)}
          </div>
        )}
        <Notes k={`lesson:${lesson.id}`} />
      </Step>

      <nav className="pager" aria-label="lesson navigation">
        {prev ? <Link to={`/lesson/${prev.id}`}>← <U k="prev" />: <T v={prev.title} inline /></Link> : <span />}
        {next ? <Link to={`/lesson/${next.id}`} data-testid="next-lesson"><U k="next" />: <T v={next.title} inline /> →</Link> : <span />}
      </nav>
    </article>
  )
}
