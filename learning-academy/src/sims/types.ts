import type { ComponentType } from "react"
import type { L } from "../content/schema"

export interface NumberParam { kind: "number"; id: string; label: L; min: number; max: number; step?: number; default: number }
export interface SelectParam { kind: "select"; id: string; label: L; options: { id: string; label: L }[]; default: string }
export type ParamDef = NumberParam | SelectParam
export type ParamValues = Record<string, number | string>

export interface SimFrame<S> {
  state: S
  /** What just happened, in both languages. */
  caption: L
  /** Short phase label shown on the timeline, e.g. "T1 reads", "XACK". */
  phase: string
  tone?: "ok" | "warn" | "bad" | "info"
}

/**
 * A deterministic, step-based educational simulation. build() precomputes every frame from
 * the parameters, so previous / next / scrubbing are just index changes and the logic is
 * unit-testable without rendering.
 */
export interface Simulation<S = unknown> {
  id: string // "a-db-concurrency" ... "l-end-to-end"
  letter: string // "A" .. "L"
  category: "concurrency" | "distributed"
  title: L
  description: L
  params: ParamDef[]
  build(params: ParamValues): SimFrame<S>[]
  View: ComponentType<{ frame: SimFrame<S>; index: number; frames: SimFrame<S>[]; params: ParamValues }>
  /** Source reference ids (content-refs) of the real implementation being modelled. */
  refs?: string[]
  lessonIds?: string[]
  /** What the model deliberately simplifies. */
  simplifications: L
}

export function defaults(params: ParamDef[]): ParamValues {
  return Object.fromEntries(params.map((p) => [p.id, p.default]))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySimulation = Simulation<any>
