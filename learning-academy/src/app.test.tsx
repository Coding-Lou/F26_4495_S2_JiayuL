import { describe, expect, it, beforeEach } from "vitest"
import { render, screen, fireEvent, within, act } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { LangProvider, setLangMode } from "./i18n/lang"
import { AppRoutes } from "./App"
import { __reloadProgress, getProgress } from "./store/progress"
import { questionById } from "./content/registry"
import { QuestionCard } from "./components/QuestionCard"
import { Playground } from "./components/Playground"
import simA from "./sims/sim-a-db-concurrency"

function renderAt(path: string) {
  return render(
    <LangProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </LangProvider>,
  )
}

beforeEach(() => { localStorage.clear(); __reloadProgress(); act(() => setLangMode("en")) })

describe("navigation", () => {
  const routes: [string, RegExp][] = [
    ["/", /Learning Dashboard/], ["/architecture", /Architecture Explorer/], ["/path", /Guided Learning Path/], ["/source", /Source Code Explorer/],
    ["/playground/concurrency", /Concurrency Playground/], ["/playground/distributed", /Distributed Systems Playground/], ["/tests", /Test Case Academy/],
    ["/perf", /Performance & Reliability Lab/], ["/production", /Production Engineering/], ["/resume", /Resume Deep Dive/], ["/questions", /Interview Question Bank/],
    ["/mock", /Mock Interview/], ["/coach", /English Interview Coach/], ["/flashcards", /Flashcards/], ["/assessment", /Knowledge Assessment/],
    ["/presentation", /Presentation/], ["/glossary", /Glossary/], ["/exercises", /Coding Exercises/], ["/plans", /Learning Plans/], ["/lesson/m05-lua-admission", /Atomic admission/],
    ["/no-such-page", /Page not found/],
  ]
  for (const [path, re] of routes) {
    it(`renders ${path}`, () => {
      renderAt(path)
      expect(screen.getAllByRole("heading", { level: 1 })[0].textContent).toMatch(re)
    })
  }
})

describe("language switching", () => {
  it("switches between Chinese, English and bilingual globally", () => {
    renderAt("/lesson/m05-lua-admission")
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Atomic admission with a Redis Lua script")
    fireEvent.click(screen.getByTestId("lang-zh"))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("用 Redis Lua 脚本实现原子准入")
    expect(document.documentElement.lang).toBe("zh-CN")
    fireEvent.click(screen.getByTestId("lang-bi"))
    const h = screen.getByRole("heading", { level: 1 }).textContent!
    expect(h).toContain("用 Redis Lua 脚本实现原子准入")
    expect(h).toContain("Atomic admission with a Redis Lua script")
    expect(localStorage.getItem("bea.lang")).toBe("bi")
  })
})

describe("lesson progress", () => {
  it("records a view and lets the learner mark understanding without auto-mastering", () => {
    renderAt("/lesson/m05-lua-admission")
    expect(getProgress().lessons["m05-lua-admission"].viewedAt).toBeTruthy()
    fireEvent.click(screen.getByTestId("flag-understood"))
    expect(getProgress().lessons["m05-lua-admission"].understood).toBe(true)
    expect(screen.queryByText(/✓ Mastered/)).toBeNull()
  })
})

describe("question card", () => {
  it("hides the answer until submit, scores and persists the attempt", () => {
    const q = questionById.get("q.m05.lua-atomic-why")!
    render(<LangProvider><MemoryRouter><QuestionCard q={q} /></MemoryRouter></LangProvider>)
    expect(screen.queryByText(/The decision spans round trips/)).toBeNull()
    fireEvent.click(screen.getByText("Redis executes commands on several threads"))
    fireEvent.click(screen.getByTestId("q-submit"))
    expect(screen.getByTestId("q-result").textContent).toBe("Not quite")
    expect(getProgress().quiz[q.id]).toMatchObject({ attempts: 1, correct: 0, lastCorrect: false })
    expect(screen.getByText(/The decision spans round trips/)).toBeInTheDocument()
  })
  it("reveals hints progressively", () => {
    const q = questionById.get("q.m05.lua-no-rollback")!
    render(<LangProvider><MemoryRouter><QuestionCard q={q} /></MemoryRouter></LangProvider>)
    fireEvent.click(screen.getByTestId("q-hint"))
    expect(screen.getByText(/different properties/)).toBeInTheDocument()
  })
})

describe("playground", () => {
  it("steps forward and back, restarts, and resets when parameters change", () => {
    render(<LangProvider><MemoryRouter><Playground sim={simA} /></MemoryRouter></LangProvider>)
    const counter = () => screen.getByTestId("pg-counter").textContent
    expect(counter()).toMatch(/^1 \//)
    fireEvent.click(screen.getByTestId("pg-next"))
    fireEvent.click(screen.getByTestId("pg-next"))
    expect(counter()).toMatch(/^3 \//)
    fireEvent.click(screen.getByTestId("pg-prev"))
    expect(counter()).toMatch(/^2 \//)
    fireEvent.click(screen.getByTestId("pg-restart"))
    expect(counter()).toMatch(/^1 \//)
    fireEvent.click(screen.getByTestId("pg-next"))
    const select = screen.getByLabelText("Strategy")
    fireEvent.change(select, { target: { value: "conditional" } })
    expect(counter()).toMatch(/^1 \//)
    expect(screen.getByTestId("pg-caption").textContent).toMatch(/transactions want a seat/)
  })
})

describe("source navigation", () => {
  it("opens a referenced excerpt with its real path and line range", () => {
    renderAt("/source?ref=core.admit-lua")
    const ex = document.querySelector('[data-ref="core.admit-lua"]') as HTMLElement
    expect(ex).toBeTruthy()
    expect(within(ex).getByText(/admit-group-event\.lua:1–\d+/)).toBeInTheDocument()
  })
})

describe("assessment", () => {
  it("only resets after typing RESET", () => {
    renderAt("/assessment")
    const btn = screen.getByTestId("reset-btn")
    expect(btn).toBeDisabled()
    fireEvent.change(screen.getByTestId("reset-input"), { target: { value: "RESET" } })
    expect(btn).not.toBeDisabled()
  })
})
