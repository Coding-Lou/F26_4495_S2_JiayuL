// Shared pieces of the event-driven experiments (E01-E18).
import { inv } from "../lib/verifier.js";
import { sleep } from "../lib/env.js";
import { partitionFor } from "../lib/events/kafka.js";
import { until, l1Invalidated, fenceOf, iso } from "../lib/events/helpers.js";

export const at = () => new Date().toISOString();
export const CDC_TOPIC = "otc.public.group_events";
export const REG_TOPIC = "events.Registration";

export const SRC = Object.freeze({
  pg: "PostgreSQL (read-only role perf_ro)",
  kafka: "Kafka (kafka-console-consumer / kafka-get-offsets in the broker container)",
  counters: "activity-service lab state and application meters (per-replica before/after delta)",
  state: "Replica lab state endpoint (L1, L2, fence)",
  http: "HTTP responses",
  notif: "notification-service lab endpoint (own counters)",
  notifdb: "PostgreSQL notification_db (read-only role perf_ro)",
  connect: "Kafka Connect REST",
  admission: "Registration API (admission)",
});

const BE = "Project/Backend";
export const FILES = {
  cdcConsumer: `${BE}/activity-service/src/main/java/com/jay/outdoor/activity/cdc/CdcCacheInvalidationConsumer.java`,
  cdcParser: `${BE}/activity-service/src/main/java/com/jay/outdoor/activity/cdc/DebeziumChangeParser.java`,
  invalidateLua: `${BE}/activity-service/src/main/resources/redis/readcache/rc-invalidate.lua`,
  populateLua: `${BE}/activity-service/src/main/resources/redis/readcache/rc-populate.lua`,
  v5: `${BE}/activity-service/src/main/resources/db/migration/V5__registration_domain_outbox.sql`,
  recorder: `${BE}/activity-service/src/main/java/com/jay/outdoor/activity/events/DomainOutboxRecorder.java`,
  labController: `${BE}/activity-service/src/main/java/com/jay/outdoor/activity/perflab/EventsLabController.java`,
  notifListener: `${BE}/notification-service/src/main/java/com/jay/outdoor/notification/consumer/RegistrationEventListener.java`,
  notifLab: `${BE}/notification-service/src/main/java/com/jay/outdoor/notification/lab/EventLabController.java`,
  connectors: "deploy/event-driven/connectors/otc-cache-cdc.json",
  outboxConnector: "deploy/event-driven/connectors/otc-domain-outbox.json",
  l1Reconciler: `${BE}/activity-service/src/main/java/com/jay/outdoor/activity/readcache/L1Reconciler.java`,
  orchestrator: `${BE}/activity-service/src/main/java/com/jay/outdoor/activity/readcache/EventDetailCache.java`,
};
export const TESTS = {
  cdc: `${BE}/activity-service/src/test/java/com/jay/outdoor/activity/cdc`,
  events: `${BE}/activity-service/src/test/java/com/jay/outdoor/activity/events`,
  lab: `${BE}/activity-service/src/test/java/com/jay/outdoor/activity/perflab/EventsLabControllerTests.java`,
  notif: `${BE}/notification-service/src/test`,
};

export const EVENT_LIMITATIONS = [
  "Single-machine run: the lab, the Docker VM, Kafka, Kafka Connect/Debezium, PostgreSQL, Redis, both activity-service replicas and notification-service share one laptop. Numbers characterise this machine, not production scale.",
  "Kafka CLI tools run inside the broker container (a JVM start takes seconds on this host), so Kafka evidence is read after the measured interval, never inside it; Kafka timestamps are record timestamps, not consumer-observed times.",
  "Latencies that combine lab-host timestamps with database or application timestamps are corrected by a measured clock offset (reported with its uncertainty); container-side timestamps share one Docker VM clock. A negative or implausible interval is reported as measured, never clipped.",
  "Other work on the same stack (another lab run, the demo) can add CDC records or registrations during an experiment; counters are therefore compared against the exact expectation of the experiment and an unexplained surplus is INCONCLUSIVE, not PASS.",
  "Synthetic resources only: events with the title prefix ED- created through the real admin API and cancelled at the end; no reset of global data.",
];

export const meta = (rows) => rows.map(([id, name, expected]) => ({ id, name, expected }));
export const I = (id, name, expected, observed, result, source) => inv(id, name, expected, observed, result, source, at());
export const verdict = (ok, unknown = false) => (unknown ? "INCONCLUSIVE" : ok ? "PASS" : "FAIL");
export const eov = (ctx, id, expected, observed) => ctx.ed.rec.expectedVsObserved.push({ id, expected, observed: String(observed) });

/** To the activity JVM's clock from a lab-host timestamp. */
export const toServer = (ctx, localMs) => (ctx.ed.clock ? localMs + ctx.ed.clock.offsetMs : null);

/** POST /touch/{id} on one replica; returns the commit bounds in the SERVER clock plus the revision. */
export async function touch(ctx, replica, id) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${replica.url}/internal/perf-lab/events/touch/${id}`, { method: "POST", headers: { "X-Perf-Lab-Key": ctx.cfg.faultKey }, signal: AbortSignal.timeout(20_000) });
    const t1 = Date.now();
    const j = res.ok ? await res.json() : null;
    return j ? { ok: true, revision: j.revision, statementClockMs: j.statementClockMs, afterCommitMs: j.afterCommitMs, serverNowMs: j.serverNowMs, sentLocalMs: t0, recvLocalMs: t1 } : { ok: false, status: res.status };
  } catch (err) { return { ok: false, status: 0, error: err.name }; }
}

/**
 * After a commit of `revision`: polls every active replica's lab state until each has invalidated its L1 and the Redis
 * fence reached `revision`. Returns per-replica first-observation times (SERVER clock, mid-point of the request) or nulls.
 */
export async function observeConvergence(ctx, id, revision, { timeoutMs = 20_000, everyMs = 25 } = {}) {
  const reps = ctx.cl.active();
  const seen = { fenceAt: null, l1At: Object.fromEntries(reps.map((r) => [r.name, null])), first: {} };
  const t0 = Date.now();
  const res = await until(async () => {
    const polls = await Promise.all(reps.map(async (r) => { const a = Date.now(); const s = await ctx.cl.state(r, id); const b = Date.now(); return { r, s, mid: (a + b) / 2 }; }));
    for (const { r, s, mid } of polls) {
      const srv = toServer(ctx, mid);
      if (seen.fenceAt === null && (fenceOf(s) ?? 0) >= revision) seen.fenceAt = srv;
      if (seen.l1At[r.name] === null && (fenceOf(s) ?? 0) >= revision && l1Invalidated(s, revision)) seen.l1At[r.name] = srv;
    }
    return seen.fenceAt !== null && Object.values(seen.l1At).every((v) => v !== null);
  }, { timeoutMs, everyMs, signal: ctx.signal });
  seen.converged = res !== null;
  seen.observedMs = Date.now() - t0;
  return seen;
}

/** Reads the CDC records of one event key from `starts` to the current end of its partition. */
export async function cdcRecordsFor(ctx, id, starts) {
  const ends = await ctx.ed.kafka.endOffsets(CDC_TOPIC);
  const parts = Object.keys(ends).length;
  const p = partitionFor(JSON.stringify({ id }), parts);
  let recs = await ctx.ed.kafka.readRange(CDC_TOPIC, starts, ends, { partitions: [p] });
  let mine = recs.filter((r) => r.json && r.key.includes(id));
  return { ends, partition: p, predicted: true, records: mine, readCount: recs.length };
}

/** after.revision of a Debezium envelope record, else null. */
export const afterRevision = (r) => r.json?.after?.revision ?? r.json?.payload?.after?.revision ?? null;
export const envelope = (r) => r.json?.payload && r.json?.payload.op ? r.json.payload : r.json;

export const handledTotal = (st) => (st?.counters ? ["applied", "noop", "irrelevant", "tombstones", "invalid"].reduce((a, k) => a + (st.counters[k] ?? 0), 0) : null);

export { sleep, iso };

/** Fetches `n` access tokens with retries (a loaded Keycloak can exceed the 20 s request bound once); returns the participants. */
export async function fetchParticipantsRetry(ctx, n, attempts = 3) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try { ctx.participants.length = 0; return await ctx.fetchParticipants(n); }
    catch (err) { last = err; ctx.log("warn", `token fetch attempt ${i}/${attempts} failed: ${String(err.message).slice(0, 80)}`); if (i < attempts) await sleep(6000, ctx.signal).catch(() => {}); }
  }
  throw last;
}
