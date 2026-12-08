# Backend Engineering Academy — Outdoor Trip Companion

*From Source Code to Interview Mastery.*

A standalone, offline, bilingual (Chinese / English / side-by-side) learning website that teaches the backend
engineering in this repository: Redis Lua admission, Redis Streams fulfillment, registration reliability, the
multi-layer read cache, single-flight, version fencing, Kafka, Debezium CDC, the transactional outbox and inbox,
testing, observability and production engineering — and how to defend all of it in an interview.

It is built **from the repository itself**: every code excerpt is resolved from the real source by anchor text,
the test inventory is discovered from the real test sources, and the Performance Lab pages read the recorded
`perf-lab/recorded/*/result.json` files. Nothing here talks to PostgreSQL, Redis, Kafka or any paid API.

## What is inside (generated counts: see `COVERAGE.md`)

18 modules · 104 lessons (60 core lessons with all 15 steps) · 406 questions (119 open interview questions with
rubrics and model answers) · 147 flashcards · 161 glossary terms · 98 test walkthroughs over 1,179 indexed tests ·
733 resolved source excerpts · 38 experiment notes over 148 recorded runs · 10 Grafana dashboards explained ·
7 troubleshooting drills · 15 case studies · 6 resume claims with 101 follow-up questions · 6 mock-interview modes ·
11 incident drills · 17 English-coach topics · 19 interactive architecture diagrams · 12 step-based simulations ·
15 coding exercises (local sandbox, reference solutions verified with `mvn -Psolutions test`) · 4 learning plans.

Fifteen sections: Dashboard, Architecture Explorer, Guided Learning Path, Source Code Explorer, Concurrency and
Distributed Systems Playgrounds, Test Case Academy, Performance & Reliability Lab (experiments, Grafana, drills),
Production Engineering, Resume Deep Dive, Question Bank, Mock Interview (+ English Coach), Flashcards, Knowledge
Assessment and Presentation Prep — plus Coding Exercises, Learning Plans and the Glossary.

## Start studying

```bash
cd learning-academy
npm install
npm run dev          # http://127.0.0.1:5199
```

Port 5199 avoids the product frontend (5173), Grafana (3000/3001/13000), Prometheus (9090/9091/19090) and the
Performance Lab (8099). The backend does not need to be running.

## Static build

```bash
npm run build        # type-check, then build to dist/ (relative asset paths, hash routing)
npm run preview      # http://127.0.0.1:5198
```

`dist/` is fully static: open it from any static file server (it uses hash routing, so no server rewrites are
needed). After `npm install` no network access is required — Mermaid, highlight.js and all content are bundled.

## Quality gates

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript (app, content bundles, simulations) |
| `npm run lint` | ESLint |
| `npm test` | Vitest: logic (quiz grading, spaced repetition, persistence, plan scheduling, mastery rubric), UI (navigation, language switching, quiz, playground stepping, source navigation), every simulation's invariants, and content validation |
| `npm run validate` | Content validation only (translations, source refs, test ids, experiment ids, answer keys, cross-links) |
| `npm run e2e` | Playwright against the production build: every section renders, language persistence, quiz persistence, architecture explorer, every playground, Mermaid offline rendering, flashcards, resume tree, mobile layout |
| `npm run index:check` | Re-resolves every source reference against the working tree and reports `BROKEN` / `CHANGED` / `MOVED` / `NEW` |

## Refreshing the learning content after code changes

```bash
npm run index:check   # what moved or broke since the committed snapshot?
npm run index         # rebuild src/generated/* (sources, tests, experiments, dashboards, meta)
npm run validate      # confirm every reference still resolves and every cross-link is valid
```

- `content-refs/*.json` — the source-reference registry. Each entry names a file and an anchor
  (`start` / `end` substrings, `mode: block|until|lines|file`); the indexer finds the current line range, records
  the commit and SHA-256 of the file and excerpt, and refuses deny-listed paths (`.env*`, keys, credentials) and
  excerpts that look like secrets.
- `src/generated/` — produced by `scripts/build-index.mjs`; committed so a static build works from a clean
  checkout. `tests.json` lists every JUnit / node:test / Vitest test; `experiments.json` summarises every recorded
  run (failed and inconclusive runs included); `dashboards.json` holds every Grafana panel and its PromQL.
- `src/content/bundles/*.ts` — curriculum content (`src/content/schema.ts` defines the types). Each bundle is
  independent; `src/content/registry.ts` merges them.
- `src/sims/sim-*.tsx` — deterministic, step-based simulations (each has a `*.test.ts` with invariant checks).
- `exercises/` — local coding sandbox (JUnit / Testcontainers). The browser never runs Java; see `exercises/README.md`.

## Adding or changing content

`AGENT_BRIEF.md` is the content style guide used to write the curriculum (accuracy rules, reference anchors,
bilingual conventions, id scheme, canonical lesson plan). Follow it for new bundles, then run `npm run index` and
`npm run validate`. Regenerate the coverage matrix with `WRITE_COVERAGE=1 npx vitest run src/content/coverage.test.ts`.

## Progress and privacy

All progress (lesson levels, quiz attempts, flashcard history, interview practice, resume checklist, notes,
bookmarks, edited resume bullets) lives in `localStorage` under `bea.progress.v1`. Export / import JSON, export
knowledge gaps and an interview checklist, or reset (type `RESET`) from **Knowledge Assessment**. Lesson, question
and card ids are stable, so content updates do not wipe progress.

The readiness rubric (viewed → understood → quiz passed → implemented → can explain in English → mastered) measures
what you demonstrate here; it does not predict hiring outcomes. Reading a lesson never marks it mastered.

## Labels you will see

- **Project source** — a real, resolved excerpt (path, line range, commit).
- **Generic example** — teaching code that is not from this project.
- **Recorded measurement** — numbers read from `perf-lab/recorded`.
- **Simulated / educational model** — deterministic teaching simulations or illustrative incident data.
- **Hypothetical scenario** — enterprise practice scenarios; never presented as real incidents or work history.
- Architecture nodes: **verified** (runs and is tested here), **config-only** (exists, never run for real),
  **proposed** (not built).
