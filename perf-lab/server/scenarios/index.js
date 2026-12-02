import s01 from "./s01.js";
import s02 from "./s02.js";
import s03 from "./s03.js";
import s04 from "./s04.js";
import s05 from "./s05.js";
import s06 from "./s06.js";
import s07 from "./s07.js";
import s08 from "./s08.js";
import { CACHE_SCENARIOS } from "./cache-scenarios.js";
import { EVENT_SCENARIOS } from "./events-scenarios.js";

export const SCENARIOS = Object.freeze({ S01: s01, S02: s02, S03: s03, S04: s04, S05: s05, S06: s06, S07: s07, S08: s08, ...CACHE_SCENARIOS, ...EVENT_SCENARIOS });

/** The serialisable description served by GET /api/scenarios (no functions). */
export function describe(s) {
  return {
    id: s.id, key: s.key, title: s.title, summary: s.summary, concepts: s.concepts,
    params: s.params, presetSets: s.presetSets ?? [], invariants: s.invariants, sourceFiles: s.sourceFiles,
    tests: s.tests, limitations: s.limitations, kind: s.kind ?? "registration", group: s.group ?? "registration", ...(s.dashboard ? { dashboard: s.dashboard } : {}), ...(s.needReplicas !== undefined ? { needReplicas: s.needReplicas } : {}), ...(s.warnLargeAt ? { warnLargeAt: s.warnLargeAt } : {}),
    ...(s.kind === "events" ? { architecture: s.architecture, pipelines: s.pipelines, architectureHighlight: s.highlight, implemented: s.implemented !== false, streaming: s.streaming ?? [], notRunReason: s.notRunReason ?? null, faults: s.faults ?? [] } : {}),
  };
}
