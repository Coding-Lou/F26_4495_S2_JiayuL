// Shared pieces of the scenario definitions.
import { inv, SRC, factsOf } from "../lib/verifier.js";

export const SOURCE_FILES = {
  admission: "Project/Backend/activity-service/src/main/resources/redis/admit-group-event.lua",
  seatStore: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventSeatStore.java",
  consumer: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventRegistrationConsumer.java",
  fulfilment: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/RegistrationFulfillmentService.java",
  registration: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationService.java",
  releaseAck: "Project/Backend/activity-service/src/main/resources/redis/release-and-ack-group-event.lua",
  release: "Project/Backend/activity-service/src/main/resources/redis/release-group-event.lua",
  repo: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/repository/GroupEventRepository.java",
  migration: "Project/Backend/activity-service/src/main/resources/db/migration/V2__event_registrations.sql",
  admin: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/GroupEventAdminService.java",
};

export const COMMON_LIMITATIONS = [
  "Single-machine run: the load generator, the Docker VM and the system under test share the same CPU and memory; numbers characterise this laptop and are not a claim about production scale.",
  "Percentiles are nearest-rank values over the observed client-side samples (no interpolation).",
  "Admission latency is the time from writing a request to receiving the complete response, measured in the Node load generator (includes edge proxy and Keycloak-token validation).",
];

export const at = () => new Date().toISOString();

/** Counts of join outcomes grouped for invariants. */
export function joinSummary(ctx, ev) {
  const rs = ctx.joins.filter((j) => !ev || j.ev.id === ev.id);
  const by = {};
  for (const j of rs) { const k = j.kind === "rejection" ? `409:${j.code ?? "?"}` : `${j.status || "ERR"}`; by[k] = (by[k] ?? 0) + 1; }
  return { total: rs.length, by, accepted: rs.filter((j) => j.kind === "accepted").length, rejected: rs.filter((j) => j.kind === "rejection").length, infra: rs.filter((j) => j.kind === "infra").length, unexpected: rs.filter((j) => j.kind === "unexpected").length };
}

/** Invariant: no unexpected errors (5xx / timeout / unexpected 4xx) among the measured requests. */
export function noUnexpectedErrors(ctx) {
  const s = ctx.stats;
  const bad = s.infra + s.unexpected;
  return inv("NO_UNEXPECTED_ERRORS", "No infrastructure errors", "0 responses of 5xx, timeouts or unexpected 4xx",
    `${s.infra} infrastructure error(s), ${s.unexpected} unexpected 4xx of ${s.total} requests`, bad === 0 ? "PASS" : "FAIL", SRC.http, at());
}

export { inv, SRC, factsOf };

/** Thrown when a scenario cannot run in this environment (missing k6, no fault switch...). The run ends BLOCKED. */
export class Blocked extends Error {
  constructor(reason) { super(reason); this.name = "Blocked"; this.reason = reason; }
}
