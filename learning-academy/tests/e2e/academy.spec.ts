import { expect, test } from "@playwright/test"

const ROUTES = ["/", "/architecture", "/path", "/source", "/playground/concurrency", "/playground/distributed", "/tests", "/perf", "/production", "/resume", "/questions", "/mock", "/coach", "/flashcards", "/assessment", "/presentation", "/glossary", "/exercises", "/plans"]

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => { throw e })
})

test("every section renders a heading without runtime errors", async ({ page }) => {
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()) })
  for (const r of ROUTES) {
    await page.goto(`/#${r}`)
    await expect(page.locator("h1").first()).toBeVisible()
  }
  expect(errors).toEqual([])
})

test("language switch is global and persists across reloads", async ({ page }) => {
  await page.goto("/#/lesson/m05-lua-admission")
  await page.getByTestId("lang-en").click()
  await expect(page.locator("h1")).toHaveText("Atomic admission with a Redis Lua script")
  await page.getByTestId("lang-zh").click()
  await expect(page.locator("h1")).toHaveText("用 Redis Lua 脚本实现原子准入")
  await page.reload()
  await expect(page.locator("h1")).toHaveText("用 Redis Lua 脚本实现原子准入")
  await page.goto("/#/questions")
  await expect(page.locator("h1")).toHaveText("面试题库")
})

test("quiz progress persists after a page refresh", async ({ page }) => {
  await page.goto("/#/questions?q=q.m05.lua-no-rollback")
  await page.getByTestId("lang-en").click()
  const card = page.locator('[data-qid="q.m05.lua-no-rollback"]').first()
  await card.getByText("False", { exact: true }).click()
  await card.getByTestId("q-submit").click()
  await expect(card.getByTestId("q-result")).toHaveText("Correct")
  await page.reload()
  await expect(page.locator('[data-qid="q.m05.lua-no-rollback"]').first().locator(".tag-ok")).toContainText("1/1")
})

test("architecture explorer: select a component, highlight a path, zoom", async ({ page, isMobile }) => {
  await page.goto("/#/architecture")
  const node = page.locator(".arch-node").first()
  await node.click()
  await expect(page.getByTestId("node-panel")).toBeVisible()
  const sel = page.getByTestId("path-select")
  const options = await sel.locator("option").count()
  if (options > 1) {
    await sel.selectOption({ index: 1 })
    await expect(page.locator(".arch-edge.hl").first()).toBeVisible()
  }
  const before = await page.locator(".arch-canvas svg").getAttribute("viewBox")
  await page.getByRole("button", { name: "zoom in" }).click()
  expect(await page.locator(".arch-canvas svg").getAttribute("viewBox")).not.toBe(before)
  if (!isMobile) await page.screenshot({ path: "test-results/architecture.png" })
})

test("playgrounds step through state and every simulation renders", async ({ page }) => {
  for (const cat of ["concurrency", "distributed"]) {
    await page.goto(`/#/playground/${cat}`)
    const tabs = page.locator('[data-testid^="sim-tab-"]')
    const n = await tabs.count()
    expect(n).toBeGreaterThan(0)
    for (let i = 0; i < n; i++) {
      await tabs.nth(i).click()
      await expect(page.getByTestId("pg-counter")).toContainText("1 /")
      await page.getByTestId("pg-next").click()
      await expect(page.getByTestId("pg-counter")).toContainText("2 /")
      await expect(page.locator(".pg-stage")).not.toBeEmpty()
    }
  }
})

test("mermaid diagrams render to SVG offline", async ({ page }) => {
  await page.goto("/#/lesson/m05-lua-admission")
  await expect(page.locator(".mermaid-host svg").first()).toBeVisible({ timeout: 15_000 })
})

test("flashcards: reveal and grade schedules the card", async ({ page }) => {
  await page.goto("/#/flashcards")
  const card = page.getByTestId("flashcard")
  const id = await card.getAttribute("data-card")
  await page.getByTestId("fc-reveal").click()
  await page.getByTestId("fc-good").click()
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("bea.progress.v1") || "{}"))
  expect(stored.cards[id!].reps).toBe(1)
})

test("resume deep dive: evidence and follow-up tree", async ({ page }) => {
  await page.goto("/#/resume")
  await page.getByTestId("keyword").first().click()
  await expect(page.getByTestId("evidence")).toBeVisible()
  await page.getByTestId("followup-reveal").click()
  await expect(page.getByTestId("followup-tree")).toContainText("English spoken answer")
})

test("mobile layout keeps content within the viewport", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile only")
  for (const r of [...ROUTES, "/lesson/m05-lua-admission", "/lesson/m07-failure-at-every-stage"]) {
    await page.goto(`/#${r}`)
    await expect(page.locator("h1").first()).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, r).toBeLessThanOrEqual(2)
  }
  await page.goto("/#/lesson/m05-lua-admission")
  await page.getByRole("button", { name: "menu" }).click()
  await expect(page.locator(".sidebar.open")).toBeVisible()
  await page.screenshot({ path: "test-results/mobile-menu.png" })
})
