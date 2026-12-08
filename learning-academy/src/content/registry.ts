import type {
  CaseStudy, CoachTopic, ContentBundle, DashboardNote, Diagram, Exercise, ExperimentNote, Flashcard,
  GlossaryEntry, IncidentScenario, LearningPlan, Lesson, MockInterviewSet, Module, Question, ResumeClaim,
  TestWalkthrough, TroubleshootExercise,
} from "./schema"

const files = import.meta.glob<{ default: ContentBundle }>("./bundles/*.ts", { eager: true })

function collect<K extends keyof ContentBundle>(key: K): NonNullable<ContentBundle[K]> {
  const out: unknown[] = []
  for (const path of Object.keys(files).sort()) {
    const list = files[path].default?.[key]
    if (Array.isArray(list)) out.push(...list)
  }
  return out as NonNullable<ContentBundle[K]>
}

/** Which bundle file contributed each id (for validation messages). */
export function bundleSources(): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  for (const path of Object.keys(files)) {
    const b = files[path].default ?? {}
    for (const [k, v] of Object.entries(b)) {
      if (!Array.isArray(v)) continue
      for (const item of v as { id?: string; dashboard?: string }[]) {
        const id = `${k}:${item.id ?? item.dashboard}`
        ;(map[id] ||= []).push(path)
      }
    }
  }
  return map
}

export const modules: Module[] = collect("modules").sort((a, b) => a.order - b.order)
export const lessons: Lesson[] = collect("lessons").sort((a, b) => {
  const ma = modules.find((m) => m.id === a.moduleId)?.order ?? 99
  const mb = modules.find((m) => m.id === b.moduleId)?.order ?? 99
  return ma - mb || a.order - b.order
})
export const questions: Question[] = collect("questions")
export const flashcards: Flashcard[] = collect("flashcards")
export const exercises: Exercise[] = collect("exercises")
export const glossary: GlossaryEntry[] = collect("glossary").sort((a, b) => a.en.localeCompare(b.en))
export const walkthroughs: TestWalkthrough[] = collect("walkthroughs")
export const experimentNotes: ExperimentNote[] = collect("experimentNotes")
export const dashboardNotes: DashboardNote[] = collect("dashboardNotes")
export const troubleshoot: TroubleshootExercise[] = collect("troubleshoot")
export const resumeClaims: ResumeClaim[] = collect("resumeClaims")
export const cases: CaseStudy[] = collect("cases")
export const mockSets: MockInterviewSet[] = collect("mockSets").sort((a, b) => a.id.localeCompare(b.id))
export const incidents: IncidentScenario[] = collect("incidents")
export const coach: CoachTopic[] = collect("coach")
export const diagrams: Diagram[] = collect("diagrams").sort((a, b) => a.order - b.order)
export const plans: LearningPlan[] = collect("plans").sort((a, b) => a.id.localeCompare(b.id))

const index = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]))
export const lessonById = index(lessons)
export const moduleById = index(modules)
export const questionById = index(questions)
export const exerciseById = index(exercises)
export const walkthroughById = index(walkthroughs)
export const glossaryById = index(glossary)
export const flashcardById = index(flashcards)
export const caseById = index(cases)
export const claimById = index(resumeClaims)
export const diagramById = index(diagrams)

export function lessonsOf(moduleId: string): Lesson[] {
  return lessons.filter((l) => l.moduleId === moduleId)
}

export function nextLesson(id: string): Lesson | undefined {
  const i = lessons.findIndex((l) => l.id === id)
  return i >= 0 ? lessons[i + 1] : undefined
}

export function prevLesson(id: string): Lesson | undefined {
  const i = lessons.findIndex((l) => l.id === id)
  return i > 0 ? lessons[i - 1] : undefined
}
