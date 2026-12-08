import type { Simulation } from "./types"

const files = import.meta.glob<{ default: Simulation }>("./sim-*.tsx", { eager: true })
export const simulations: Simulation[] = Object.values(files)
  .map((m) => m.default)
  .filter(Boolean)
  .sort((a, b) => a.letter.localeCompare(b.letter))
export const simById = new Map(simulations.map((s) => [s.id, s]))
