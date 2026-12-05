/**
 * Content schema for the Backend Engineering Academy.
 *
 * Every content file in src/content/bundles/*.ts default-exports one ContentBundle.
 * The registry (registry.ts) merges all bundles; validate.test.ts checks the merged result.
 *
 * Rules every bundle must follow (enforced by validate.test.ts):
 *  - Every L value has a non-empty `en` AND `zh`. Text may contain Markdown.
 *    Chinese text keeps key English terms, e.g. "幂等性（Idempotency）".
 *    Never translate class names, method names, config keys, commands or code.
 *  - Ids are stable, lowercase, dot/dash separated and globally unique per kind.
 *  - Every `ref` id exists in content-refs/*.json (resolved by scripts/build-index.mjs
 *    against the real repository). Every `testId` exists in the generated test inventory
 *    ("<SimpleClassName>#<methodName>"). Every experiment id exists in perf-lab/recorded.
 *  - Generic (non-project) Java examples go in `code` blocks with `generic: true`.
 */

/** Localized text. Markdown allowed. */
export interface L {
  en: string
  zh: string
}

export type Goal = "capstone" | "intermediate" | "l4" | "l5" | "mastery"

export type Difficulty = "foundation" | "intermediate" | "l4" | "l5"

export type QuestionCategory =
  | "java-core"
  | "java-concurrency"
  | "spring"
  | "database"
  | "redis"
  | "redis-streams"
  | "caching"
  | "distributed-locks"
  | "version-fencing"
  | "kafka"
  | "debezium"
  | "outbox"
  | "inbox"
  | "testing"
  | "performance"
  | "observability"
  | "deployment"
  | "system-design"
  | "project"
  | "troubleshooting"

/** A pointer to a resolved source excerpt (content-refs/*.json id) with an explanation. */
export interface SourceRefUse {
  ref: string
  /** What to notice in this excerpt. */
  note: L
  /** Optional 1-based line numbers *within the file* to highlight. */
  highlight?: number[]
  /** Method input/output, side effects, transaction boundary, failure behaviour. */
  io?: {
    input?: L
    output?: L
    sideEffects?: L
    transaction?: L
    failure?: L
  }
}

/** Inline code that is NOT a repository excerpt (naive versions, generic Java, pseudo-code). */
export interface CodeBlock {
  lang: "java" | "lua" | "sql" | "yaml" | "json" | "bash" | "text" | "typescript" | "properties" | "promql"
  code: string
  /** Caption shown above the block. */
  caption?: L
  /** true = generic teaching example, not project code (rendered with a "Generic example" label). */
  generic?: boolean
}

export interface FailureScenario {
  stage: L
  whatHappens: L
  recovery: L
}

export interface SpokenAnswers {
  /** English only: these are spoken interview answers. */
  s30: string
  s60: string
  s120: string
}

export interface LessonSummary {
  keyPoints: L[]
  misconceptions: L[]
}

/**
 * The 15-step lesson. `depth: "core"` lessons must fill every step; `depth: "concept"`
 * lessons (foundational topics) must fill at least businessProblem, solution, recall,
 * quizIds and summary.
 */
export interface Lesson {
  id: string
  moduleId: string
  order: number
  title: L
  depth: "core" | "concept"
  estMinutes: number
  /** Lessons that should be studied first (ids). */
  prereqs: string[]
  /** Learning goals this lesson is especially relevant for. */
  goals: Goal[]
  /** Step 1 */
  businessProblem: L
  /** Step 2 — what you must already know; link lessons in prereqs. */
  prerequisiteKnowledge?: L
  /** Step 3 */
  naive?: { explanation: L; code?: CodeBlock }
  /** Step 4 */
  failure?: { explanation: L; playgroundId?: string; mermaid?: string }
  /** Step 5 */
  solution: L
  /** Optional diagram for the solution (Mermaid source; labels in English). */
  solutionMermaid?: string
  /** Step 6 — real repository excerpts. */
  sourceRefs?: SourceRefUse[]
  /** Extra teaching code (generic or simplified, always labelled). */
  extraCode?: CodeBlock[]
  /** Step 7 — test walkthrough ids (TestWalkthrough.id) or raw test ids. */
  testWalkthroughIds?: string[]
  /** Step 8 */
  tradeoffs?: { option: L; pros: L; cons: L }[]
  /** Step 9 */
  failureScenarios?: FailureScenario[]
  /** Step 10 — prompts the learner answers without looking; with a model answer. */
  recall: { prompt: L; answer: L }[]
  /** Step 11 — Question ids. */
  quizIds: string[]
  /** Step 12 — Exercise id. */
  exerciseId?: string
  /** Step 13 — Question ids (format "open") for interview practice. */
  interviewIds?: string[]
  /** Step 14 */
  spoken?: SpokenAnswers
  /** Step 15 */
  summary: LessonSummary
  /** Glossary term ids used in this lesson. */
  glossary?: string[]
  /** Playground ids related to this lesson. */
  playgrounds?: string[]
  /** Experiment ids (e.g. "C04", "E04"). */
  experiments?: string[]
}

export interface Module {
  id: string // "m00" .. "m17"
  order: number
  title: L
  summary: L
  /** Priority 1 (highest) .. 3 per goal. */
  priority: Record<Goal, 1 | 2 | 3>
}

export type QuestionFormat =
  | "single"
  | "multi"
  | "truefalse"
  | "predict"
  | "findbug"
  | "complete"
  | "order"
  | "race"
  | "txboundary"
  | "recovery"
  | "decision"
  | "grafana"
  | "testdesign"
  | "open"

export interface Question {
  id: string
  category: QuestionCategory
  difficulty: Difficulty
  format: QuestionFormat
  /** Optional lesson the question belongs to. */
  lessonId?: string
  prompt: L
  /** Optional code shown with the prompt (predict / findbug / complete). */
  code?: CodeBlock
  /**
   * Objective formats (single, multi, truefalse, predict, findbug, race, txboundary,
   * recovery, decision, grafana): options with `correct` flags and per-option explanations.
   * truefalse: exactly two options (True, False).
   */
  options?: { id: string; text: L; correct: boolean; why: L }[]
  /** "order": the items in the CORRECT order; the UI shuffles them. */
  orderItems?: L[]
  /** "complete": accepted answers (compared trimmed, case-insensitive, whitespace-collapsed). */
  accepted?: string[]
  /** Progressive hints, revealed one at a time. */
  hints: L[]
  /** Full explanation shown after submit / reveal. */
  explanation: L
  /** Open / interview formats: the points a strong answer must contain (self-assessment rubric). */
  rubric?: L[]
  /** Common wrong answers or mistakes for open questions. */
  commonMistakes?: L[]
  /** Model answer for open questions (English spoken answer + Chinese explanation). */
  modelAnswer?: L
  followUps?: L[]
  refs?: string[]
  testIds?: string[]
}

export interface Flashcard {
  id: string
  topic: QuestionCategory
  front: L
  back: L
  example?: L
  ref?: string
  terms?: string[]
}

export interface Exercise {
  id: string
  title: L
  lessonId?: string
  requirements: L
  constraints: L[]
  example: L
  expected: L
  starter: CodeBlock
  hints: L[]
  solution: CodeBlock
  commonBugs: L[]
  /** Local, honest run instructions (the browser never executes Java). */
  run: L
  /** Optional relative path of a local exercise directory under learning-academy/exercises/. */
  localPath?: string
  relatedTests?: string[]
}

export interface GlossaryEntry {
  id: string
  en: string
  zh: string
  definition: L
  projectExample: L
  /** Pronunciation-friendly hint, e.g. "eye-DEM-po-tent". */
  pronunciation?: string
  lessonIds?: string[]
}

export interface TestWalkthrough {
  id: string
  /** "<SimpleClassName>#<methodName>" from the generated inventory. */
  testId: string
  kind: "unit" | "integration" | "concurrency" | "fault-injection" | "e2e" | "contract" | "security"
  guarantee: L
  withoutImplementation: L
  whyNecessary: L
  realDeps: L
  mockedDeps: L
  dataSetup: L
  concurrencyControl?: L
  operation: L
  assertions: L
  whyAssertionsProve: L
  wouldFailIf: L
  doesNotProve: L
  run: string
  interviewAngle: L
  /** Steps for the step-by-step walkthrough. */
  steps: { label: L; detail: L; expectedState?: L }[]
  /** Predict mode: question asked before the result is revealed. */
  predict?: { question: L; answer: L }
  productionRefs?: string[]
  prereqLessons?: string[]
}

export interface ExperimentNote {
  /** Scenario id, e.g. "S01", "C04", "E04". */
  id: string
  problem: L
  hypothesis: L
  architecture: L
  procedure: L
  metrics: L
  interpretation: L
  tradeoffs: L
  limitations: L
  refs?: string[]
  testIds?: string[]
  dashboards?: string[]
  interviewIds?: string[]
}

export interface DashboardNote {
  /** Dashboard file basename without .json, e.g. "05-multi-layer-cache-performance". */
  dashboard: string
  summary: L
  /** Panel titles exactly as in the dashboard JSON. */
  panels: {
    title: string
    measures: L
    whyItMatters: L
    metricType: L
    units: L
    normal: L
    abnormal: L
    investigate: L
    experiments?: string[]
    refs?: string[]
  }[]
}

export interface TroubleshootExercise {
  id: string
  title: L
  /** "recorded" uses real recorded numbers; "simulated" is a clearly labelled teaching incident. */
  dataKind: "recorded" | "simulated"
  symptom: L
  series?: { label: string; unit: string; points: number[] }[]
  steps: { question: L; options: { text: L; correct: boolean; why: L }[] }[]
  rootCause: L
  correlationNote: L
}

export type EvidenceStatus = "verified" | "partial" | "not-verified" | "not-implemented" | "outdated"

export interface FollowUpNode {
  id: string
  question: L
  /** Chinese explanation + English spoken answer. */
  answerZh: string
  answerEn: string
  wrongAnswers: L[]
  refs?: string[]
  /** Child node ids (deeper follow-ups). */
  next?: string[]
}

export interface ResumeClaim {
  id: string
  label: string
  /** The candidate resume sentence (editable by the user in the UI). */
  text: string
  subclaims: {
    id: string
    keyword: string
    explanation: L
    status: EvidenceStatus
    refs: string[]
    testIds: string[]
    experiments: string[]
    metrics: L[]
    limitations: L[]
    lessonIds: string[]
  }[]
  followUps: FollowUpNode[]
  /** Root node id of the follow-up tree. */
  followUpRoot: string
  accuracyFlags: { severity: "ok" | "caution" | "overstated"; text: L }[]
  saferWording?: string
}

export interface CaseStudy {
  id: string
  title: L
  verified: boolean
  /** "project" (real defect / experiment) or "hypothetical" (labelled enterprise scenario). */
  kind: "project" | "hypothetical"
  context: L
  symptoms: L
  impact: L
  detection: L
  investigation: L
  evidence: L
  /** Hidden until the learner chooses to reveal. */
  rootCause: L
  mitigation: L
  remediation: L
  regressionTests: L
  limitations: L
  refs?: string[]
  testIds?: string[]
  experiments?: string[]
  sourceDoc?: string
}

export interface MockInterviewSet {
  id: "A" | "B" | "C" | "D" | "E" | "F"
  title: L
  focus: L
  questionIds: string[]
}

export interface IncidentScenario {
  id: string
  title: L
  dataKind: "simulated"
  alert: L
  steps: { prompt: L; options: { text: L; correct: boolean; why: L }[] }[]
  rootCause: L
  fix: L
  prevention: L
  refs?: string[]
}

export interface CoachTopic {
  id: string
  title: L
  zhExplanation: string
  terms: { en: string; zh: string }[]
  question: string
  simple: string
  intermediate: string
  deep: string
  followUp: string
  mistakes: L[]
  phrases: string[]
  lessonIds?: string[]
}

export interface DiagramNode {
  id: string
  label: string
  x: number
  y: number
  w?: number
  h?: number
  kind: "client" | "service" | "datastore" | "broker" | "infra" | "external" | "component" | "observability"
  /** verified = runs and is tested in this repo; config-only = exists but not run for real; proposed = not built. */
  status: "verified" | "config-only" | "proposed"
  group?: string
  info: {
    what: L
    why: L
    receives: L
    produces: L
    owner: string
    failure: L
    refs?: string[]
    testIds?: string[]
    questionIds?: string[]
  }
}

export interface Diagram {
  id: string
  order: number
  title: L
  description: L
  width: number
  height: number
  nodes: DiagramNode[]
  edges: { id: string; from: string; to: string; label?: string; async?: boolean }[]
  /** Highlightable paths (e.g. "read", "write", "failure"). */
  paths: { id: string; label: L; edgeIds: string[]; kind: "read" | "write" | "failure" | "flow" }[]
  groups?: { id: string; label: string }[]
}

export interface LearningPlan {
  id: "A" | "B" | "C" | "D"
  title: L
  goal: Goal
  days: number
  focus: L
  /** Lessons in suggested order; the scheduler spreads them across days by estMinutes and daily hours. */
  lessonIds: string[]
}

export interface ContentBundle {
  modules?: Module[]
  lessons?: Lesson[]
  questions?: Question[]
  flashcards?: Flashcard[]
  exercises?: Exercise[]
  glossary?: GlossaryEntry[]
  walkthroughs?: TestWalkthrough[]
  experimentNotes?: ExperimentNote[]
  dashboardNotes?: DashboardNote[]
  troubleshoot?: TroubleshootExercise[]
  resumeClaims?: ResumeClaim[]
  cases?: CaseStudy[]
  mockSets?: MockInterviewSet[]
  incidents?: IncidentScenario[]
  coach?: CoachTopic[]
  diagrams?: Diagram[]
  plans?: LearningPlan[]
}
