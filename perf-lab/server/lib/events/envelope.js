// Pure builders of SYNTHETIC registration envelopes: the JSON contract of events.Registration that
// notification-service consumes (see EventParser). Used by the fault experiments to produce records through the
// allowlisted Kafka producer with ids the lab controls (fresh UUIDs, never a real registration).
import { randomUUID } from "node:crypto";

export const TYPES = Object.freeze({ confirmed: "RegistrationConfirmed", cancelled: "RegistrationCancelled" });
export const statusOf = (type) => (type === TYPES.cancelled ? "CANCELLED" : "CONFIRMED");

/** A valid envelope object (schemaVersion 1 unless told otherwise). */
export function envelope({ eventId = randomUUID(), registrationId = randomUUID(), groupEventId = randomUUID(), type = TYPES.confirmed, aggregateVersion = 1, schemaVersion = 1, participantRef = "lab-user", occurredAt = new Date().toISOString() } = {}) {
  return {
    eventId, eventType: type, aggregateType: "Registration", aggregateId: registrationId, aggregateVersion, occurredAt, schemaVersion,
    correlationId: randomUUID(), causationId: null,
    payload: { registrationId, groupEventId, participantRef, status: statusOf(type) },
  };
}

/** An additive evolution: the same envelope plus fields a v1 reader has never heard of (tolerant reader). */
export function additiveV2(env) {
  return { ...env, schemaVersion: 2, producer: { service: "lab", build: "e13" }, trace: { traceId: randomUUID(), sampled: true }, payload: { ...env.payload, locale: "en-CA", source: "lab-additive-field" } };
}

/** The same envelope with a required field removed ("eventId", "payload.groupEventId", ...). */
export function without(env, path) {
  const copy = JSON.parse(JSON.stringify(env));
  const parts = path.split(".");
  let node = copy;
  for (const p of parts.slice(0, -1)) node = node[p];
  delete node[parts.at(-1)];
  return copy;
}

/** The producer record of an envelope: key = registration id (the real routing key), value = single-line JSON. */
export const toRecord = (env) => ({ key: env.aggregateId, value: JSON.stringify(env) });

/** The required fields the parser rejects when missing, cycled by the E13 experiment. */
export const REQUIRED_FIELDS = Object.freeze(["eventId", "payload.groupEventId", "aggregateVersion", "payload.participantRef", "eventType"]);
