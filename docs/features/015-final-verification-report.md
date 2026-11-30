# FEATURE-015 Group Events: Final Implementation and Verification Report

Branch `Dev_Capstone_Final` (HEAD `8b08540`, same commit as `main`, `Dev`, `Dev_Frontend`, `Dev_activity-service`). All delivery work below is UNCOMMITTED in the working tree (73 modified, 53 new files). Date: 2026-11-29 to 2026-12-01.

## 1. Executive summary
Registration correctness defects found after consolidation were fixed; the missing read APIs and administrator-only authorization were implemented; the frontend now uses real read APIs; the whole stack was run and tested against the real backend; deployment configuration and CI were prepared (static validation only); documentation and a Chinese learning guide were written.

## 2. Acceptance matrix
| Item | Status | Evidence |
|---|---|---|
| P0-1 eligibility at admission (409 NOT_OPEN/CLOSED/CANCELLED, no inventory consumed) | PASS | `GroupEventAdmissionEligibilityTests` (19), harness S5/S6 real |
| P0-2 ambiguous 503 (`outcome`, Retry-After, status truth, idempotent retry) | PASS | `GroupEventAmbiguousAdmissionTests` incl. real `docker pause`; harness S9/S9c/R8 real |
| P0-3 compensation, 3 disabled tests enabled | PASS | 0 skipped in activity-service |
| P0-4 async recovery (PEL recovery, retries, DLQ, FAILED model) | PASS (unit/integration); live reclaim path NOT OBSERVED | `GroupEventRegistrationRecoveryTests` (25); no live run needed more than ~1.4 s |
| Event discovery / detail / my registrations APIs | PASS | `GroupEventReadApiTests` (45), harness R1 real |
| Admin-only create + admin cancel | PASS | `GroupEventAdminControllerTests` (20), harness R2 real |
| Frontend on real APIs, fixtures excluded from production build | PASS | 333 tests; grep of `dist` = 0 |
| Real-backend E2E (23 scenarios, 260 checks) | PASS (3 runs: two by the integration agent, one by the lead) | `e2e/group-events/run.mjs` |
| Concurrency: capacity 10 with 40 distinct users | PASS (real) | exactly 10 CONFIRMED, 30 FULL, counters consistent |
| Browser QA on the real stack | PASS, 4 low findings (3 fixed, 1 spec tension left) | 79 screenshots in the QA scratchpad |
| Real 503/timeout, 60 s `processing-delayed`, token expiry, real screen reader, Safari, phone | NOT RUN / NOT VERIFIED | see section 7 |
| Local Demo (Docker) stack with activity-service | NOT RUN | config validated statically only |
| CI workflow | NOT RUN on GitHub | syntax-checked only |
| Cloud (AWS) deployment | BLOCKED / not applicable | repo contains no AWS infrastructure; no resources provisioned |
| Dependency vulnerabilities | PASS | `npm audit` and `--omit=dev`: 0 (was 9 moderate + 1 high, all dev-only) |

## 3. Test results (commands and outcomes, run by the lead)
- Backend, from `Project/Backend` with `POSTGRES_*` exported: `mvn -B -fae test`: BUILD SUCCESS. Per module: api-gateway 1 test file group, user-service 21, trail-service 27, activity-service 250, recommendation-service 114, memory-service 95, plan-service 43 (0 failures, 0 errors, 0 skipped).
- Frontend, from `Project/Frontend`: `npx tsc -b` clean; `npm run lint` clean; `npm test` 14 files / 333 tests passed; `npm run build` passes.
- E2E: `node e2e/group-events/run.mjs` (see the integration runbook for environment): 23/23 PASS.

## 4. Changes
- **Backend (`Project/Backend/activity-service`):** Redis event-meta hash + new Lua admission codes; `RegistrationFulfillmentService`; guarded `release-and-ack` Lua; consumer with XPENDING+XCLAIM recovery, bounded retries, DLQ; FAILED status with `reason`; V3 migration `registration_failure_reason`; read APIs (list, detail, my registrations); realm-role converter, admin-only create and `POST .../cancel`; metrics. No change to existing paths or success shapes (FAILED/`reason`/`outcome` additive).
- **Frontend (`Project/Frontend/src/features/events`):** real adapter, paging, filters, My events merge, FAILED mapping, count refresh, live-region fixes; Vitest runner; E2E harness `e2e/group-events/`.
- **Deployment:** `deploy/local-demo` (redis, activity-service, nginx route, realm role `event-admin`, `demo-admin`, event seed), `Project/k8s`, `Project/helm`, `.github/workflows/ci.yml`, `docs/deployment.md`.
- **Docs:** `docs/architecture.md`, `docs/features/015-*.md` (spec, contract, reliability, read API, technical design, runbook, this report), `docs/demo-runbook.md`, `docs/CAPSTONE_LEARNING_GUIDE.md`, `docs/engineering-decisions.md`; PRD §26, FRONTEND_CONTEXT, CLAUDE.md updated.
- **Local dev Keycloak change (not in git):** realm role `event-admin` and throwaway user `otc-qa-admin-92bea0` (plus throwaway `otc-qa-*` users) in realm `outdoor-trip`.

## 5. Suggested commits
1. `feat(activity-service): enforce eligibility at admission and add failure recovery` (Lua, consumer, V3, fulfillment, tests)
2. `feat(activity-service): add group event read APIs and admin-only creation` (read APIs, security, admin cancel, tests)
3. `feat(frontend): integrate real group event read APIs` (events feature, tests, lockfile)
4. `test(e2e): add real-backend group event harness` (`Project/Frontend/e2e`)
5. `chore(deploy): add activity-service, redis and routing to demo, k8s, helm and CI`
6. `docs: group events architecture, runbooks, learning guide and decisions`

## 6. Known limitations (documented, not hidden)
Cancelling a QUEUED admission is a no-op; a Redis release failure after a committed cancel leaves a seat short and the caller stuck `QUEUED` (cannot re-join) until repaired (metered; see `015-registration-reliability.md` "Residual leaks" for this and the other review findings: counter not rebuilt lazily, window re-judged at fulfilment, raw subjects kept in the stream, non-timeout Redis errors on join answer 500, standalone Redis only); a finalising-script failure can duplicate a DLQ diagnostic entry (code reading only, untested); `registeredCount` lags about 1 s and `registrations/me` omits requests still QUEUED; admission uses the application clock (replicas must be NTP-synced); no event completion/edit endpoint (the completed-event seed used one labelled SQL update); admin cancel does not alter existing registrations; acknowledged stream entries are never trimmed.

## 7. Unverified
Real 503/timeouts in the browser (intercepted only), a live stuck-QUEUED 60 s `processing-delayed` run, token expiry, real screen reader/Safari/phone, Docker demo stack, GitHub Actions run, the live pending-entry reclaim after `min-idle`, multi-replica deployment, and anything in a cloud account.
