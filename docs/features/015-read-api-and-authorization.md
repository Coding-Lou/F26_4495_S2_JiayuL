# FEATURE-015 Read API and Authorization (activity-service, stage 2)

Branch `Dev_Capstone_Final`, module `Project/Backend/activity-service`. Wire contract: `015-group-events-api-contract.md` (section 2). Registration pipeline: `015-registration-reliability.md`.

## 1. Authorization

| Endpoint | Requirement |
|---|---|
| `POST /api/group-events` (create), `POST /api/group-events/{eventId}/cancel` | valid token **and** realm role `event-admin` |
| every other `/api/group-events/**` endpoint | any valid token |
| `/actuator/health*`, `/actuator/prometheus` | public |

- `SecurityConfig` maps Keycloak `realm_access.roles` to `ROLE_<role>` authorities (`KeycloakRealmRolesConverter`; the default `SCOPE_*` authorities are kept). An absent, non-object, or malformed `realm_access` / `roles` claim, and non-string or blank role entries, yield no role and never an error. Only realm roles count: a `scope`, a `resource_access` client role, or a top-level `roles` claim does not grant admin. Role names are exact and case-sensitive.
- The required role is `activity.security.admin-role` (env `ACTIVITY_ADMIN_ROLE`, default `event-admin`).
- No or invalid token: `401`, unchanged (the resource server's default response). Valid token without the role: `403` from `RestAccessDeniedHandler`, a `ProblemDetail` with `code: "FORBIDDEN"` and a fixed generic `detail`; it names neither the role nor the subject. Authorization runs in the filter chain before any controller code, so a non-admin gets `403` for a cancel of any id, existing or not.
- Creating an event records the admin's `sub` as organizer. Regular users have no write access to events; the only event writes are create and cancel, both admin-only. Registration endpoints stay for any authenticated user.

**Keycloak requirement (not configured by this change).** The realm `outdoor-trip` needs a realm role named `event-admin` (or the name set in `ACTIVITY_ADMIN_ROLE`), assigned to the admin users. The role must appear in the access token as `realm_access.roles`: Keycloak does this by default for realm roles (the built-in `roles` client scope with its realm-roles mapper); a client that removed that scope must have it restored. Until the role exists and is assigned, nobody can create or cancel events (every call is `403`).

## 2. Read path

`GroupEventQueryService`, all in `@Transactional(readOnly = true)`, database only (no Redis, no cache, entities never serialised):

- **List**: three JPQL queries with the order fixed in the query text (a request cannot change it), filtered by `status in (...)` (all statuses when no filter) and by `ends_at` against the injected `Clock`. Spring Data `Page` gives one page query plus at most one count query (skipped when the first page is not full); the controller maps it to `{ items, page, size, totalItems, totalPages }` (`PageResponse`).
- **Detail**: `findById`, `404 EVENT_NOT_FOUND` when absent.
- **My registrations**: one JPQL join `event_registrations r JOIN group_events e ON e.id = r.event_id` with a constructor expression into `MyEventRegistration`, filtered by `r.participant_subject = <token sub>`; plus a count query (without the join for `scope=all`). No entity is loaded and nothing is fetched per row. Test evidence: `GroupEventReadApiTests.myRegistrationsUseAConstantNumberOfStatementsWhateverThePageHolds` (Hibernate statistics: the statement count is equal for 3 and for 20 rows and at most 2; zero entity loads).
- Parameters are parsed in `ReadQueries` as text so that every invalid value is `400 VALIDATION_ERROR` with `errors[]` (not clamped, not Spring's type-mismatch body). Defaults: page 0, size 20 (max 50), scope `upcoming`, no status filter.
- Isolation: the subject comes only from the token; there is no subject parameter, and the DTO has no subject, organizer, or participant field. Tests use two subjects on the same event.

### Indexes: no V4 migration

Measured on a scratch PostgreSQL 17 (40,000 events, 40,000 registrations over 2,000 participants, `ANALYZE`d; container removed afterwards):

- Event list without a new index: sequential scan plus top-N heapsort, about 5.6 ms (upcoming) and 5.9 ms (past, offset 100). With a trial index on `(starts_at, id)`: about 2.5 ms for both (the past query uses an incremental sort over a backward scan), but the upcoming query still reads and discards every already-ended row (19,996 here), because the scope filters on `ends_at`, so the benefit shrinks as past events accumulate. A realistic catalog (tens to hundreds of events) is far below this size. The gain does not justify an index; revisit if the table grows by orders of magnitude (a candidate then is `(starts_at, id)`, and `(ends_at)` for the scope filter).
- My registrations: the plan uses the existing `idx_event_registrations_participant_created_at` (bitmap index scan on `participant_subject`), then the primary key of `group_events` per row; 0.2 ms. A user's registrations are few, so the in-memory sort is negligible. No index needed.

V1 to V3 are unchanged and no migration was added.

## 3. Event cancel

`POST /api/group-events/{eventId}/cancel` (`GroupEventAdminService.cancel`):

1. One transaction: `UPDATE group_events SET status='CANCELLED', updated_at=now WHERE id=? AND status='OPEN'`. If no row changed, the event is read: absent is `404 EVENT_NOT_FOUND`, `COMPLETED` is `409 CLOSED` (rolled back, nothing changes), `CANCELLED` is a success (idempotent, row untouched).
2. **After the commit**, `GroupEventService.syncAdmissionMeta(eventId)` rewrites the Redis meta (`status` `CANCELLED`). From then on joins are refused at admission with `409 CANCELLED` without touching Postgres. The synchronisation also runs for an already cancelled event, so repeating the call repairs a failed first synchronisation.
3. If Redis fails in step 2 the cancel is still committed and the call returns `204` (logged by exception class only, counter `groupevent.admission.meta.sync.failed`). Until it is repaired, joins admitted in the meantime are refused at fulfillment (`FAILED` / `CANCELLED`, seat returned) and the consumer refreshes the meta on that failure (see the reliability doc, sections 3 and 4).

**Registrations are not altered.** Cancelling an event does not cancel, fail, or refund any registration: `CONFIRMED` rows stay `CONFIRMED`, `seats_taken` and the Redis counter and admitted set are unchanged, and the participant keeps the idempotent `200 CONFIRMED` on a repeated join and may still withdraw. The registered user sees `eventStatus: CANCELLED` next to `registrationStatus: CONFIRMED` in `registrations/me` and the event as `CANCELLED` in the list and detail; the UI decides how to present that. Admissions queued but not yet fulfilled end as `FAILED` with reason `CANCELLED`, as before.

Metrics: `groupevent.admin.cancel{result=cancelled|already_cancelled}`, `groupevent.admission.meta.sync.failed`.

## 4. Tests

| Area | Class |
|---|---|
| list (empty, paging, ties, scope, status, validation, max size), detail (all states), my registrations (own only, scopes, ordering, statuses, empty, 401, literal path not shadowed, statement count) | `controller/GroupEventReadApiTests` |
| scope boundary `ends_at == now` with a fixed clock | `service/GroupEventQueryServiceTests` |
| authorization matrix through the real converter (401, 403, 201, 204, absent or malformed role claim), cancel (idempotent, 404, 409, Redis meta, join `409 CANCELLED`, `CONFIRMED` untouched, queued admission ends `FAILED`) | `controller/GroupEventAdminControllerTests` |
| claim mapping | `security/KeycloakRealmRolesConverterTests` |
| configurable role | `config/AdminRoleConfigurationTests` |
| Redis failure after the commit, order of commit and synchronisation | `service/GroupEventAdminServiceTests` |

Existing tests that created events through `POST /api/group-events` as an ordinary user (`GroupEventControllerTests`, 10 requests) now authenticate as an admin via `TestTokens.admin`, because create is admin-only; service-level tests that call `GroupEventService.create` directly are unaffected (the rule is in the filter chain). `AbstractIntegrationTest` enables Hibernate statistics for the statement-count assertion.

## 5. Limitations

- Offset paging: a concurrent insert between two page requests can shift rows (acceptable for a small catalog).
- No text search or date-range filter on the list; no organizer view; no edit or delete.
- `registeredCount` is the persisted confirmed count and lags a just-admitted (`QUEUED`) request by the consumer delay (about 1 s).
- Registrations of a cancelled event stay `CONFIRMED` by design (section 3); there is no mass cancellation or notification.
