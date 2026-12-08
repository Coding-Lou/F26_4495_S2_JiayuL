// GET /api/events/live: the state of the event-driven components as the lab can OBSERVE it right now. Every field is
// { value, status: "observed" | "unavailable", source, note? }: a component is never reported healthy because its
// container is running, and a value that could not be read is "unavailable", never zero. No Docker calls: Connect
// REST, Prometheus (scrape-delayed, said so in `source`) and the services' own lab endpoints.
import { CONNECTORS } from "./connect.js";
import { SLOTS } from "./pgx.js";
import { GROUPS } from "./kafka.js";
import { replicaRunning as replicaRunningAt } from "./helpers.js";
const replicaRunning = (port) => replicaRunningAt(`http://127.0.0.1:${port}`, 1800);

const obs = (value, source, note) => ({ value, status: "observed", source, ...(note ? { note } : {}) });
const na = (source, note) => ({ value: null, status: "unavailable", source, ...(note ? { note } : {}) });
const orNa = (v, source, note) => (v === null || v === undefined || Number.isNaN(v) ? na(source, note) : obs(v, source, note));
const PROM = "Prometheus (scrape-delayed, up to ~15 s)";
const DLT_TOPICS = ["otc.public.group_events.DLT", "events.Registration.DLT"];

async function replicaState(cfg, port, key) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/internal/perf-lab/events/cdc/state`, { headers: { "X-Perf-Lab-Key": key }, signal: AbortSignal.timeout(1800) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

export async function collectLive({ cfg, connect, prom, notif }) {
  const base = new URL(cfg.activityBase);
  const p0 = Number(base.port || 8084);
  const [brokers, connectors, notifState, replicas, running, alerts, slotLags, slotRet, slotAct, groupLags, outRows, outOld, pgUp, redisUp, dltEnds] = await Promise.all([
    prom.instant("kafkaBrokers"),
    Promise.all(CONNECTORS.map(async (n) => [n, await connect.status(n, 1800)])),
    notif.configured ? notif.state(1800) : Promise.resolve({ status: 0 }),
    Promise.all([0, 1].map((i) => replicaState(cfg, p0 + i, cfg.faultKey))),
    Promise.all([0, 1].map((i) => replicaRunning(p0 + i))),
    prom.alerts(),
    Promise.all(SLOTS.map((s) => prom.instant("slotLag", s))),
    Promise.all(SLOTS.map((s) => prom.instant("slotRetained", s))),
    Promise.all(SLOTS.map((s) => prom.instant("slotActive", s))),
    Promise.all(GROUPS.map((g) => prom.instant("groupLagSum", g))),
    prom.instant("outboxRows"),
    prom.instant("outboxOldest"),
    prom.instant("pgUp"),
    prom.instant("redisUp"),
    Promise.all(DLT_TOPICS.map((t) => prom.instant("topicEnd", t))),
  ]);
  const sc = prom.scalar;
  const connectorMap = {};
  for (const [n, st] of connectors) connectorMap[n] = st ? obs({ state: st.state, tasks: st.tasks }, "Kafka Connect REST /connectors/{name}/status") : na("Kafka Connect REST", "Connect REST did not answer");
  return {
    at: new Date().toISOString(),
    postgres: { reachable: orNa(sc(pgUp) === null ? null : sc(pgUp) === 1, `postgres-exporter pg_up via ${PROM}`, "the exporter's own connection to PostgreSQL as perf_ro") },
    redis: { reachable: orNa(sc(redisUp) === null ? null : sc(redisUp) === 1, `redis-exporter redis_up via ${PROM}`, "the exporter's own PING of Redis") },
    dlt: Object.fromEntries(DLT_TOPICS.map((t, i) => [t, orNa(sc(dltEnds[i]), `kafka_topic_partition_current_offset (sum of partitions) via ${PROM}`, "records ever written to the topic (end offset), not the unresolved count")])),
    kafka: { brokers: orNa(sc(brokers), `kafka-exporter via ${PROM}`, "number of brokers the exporter currently sees") },
    connect: { reachable: obs(connectors.some(([, s]) => s), "Kafka Connect REST"), connectors: connectorMap },
    slots: Object.fromEntries(SLOTS.map((s, i) => [s, {
      active: orNa(sc(slotAct[i]) === null ? null : sc(slotAct[i]) === 1, `postgres-exporter pg_cdc_slot_active via ${PROM}`),
      lagBytes: orNa(sc(slotLags[i]), `pg_cdc_slot_lag_bytes via ${PROM}`),
      retainedWalBytes: orNa(sc(slotRet[i]), `pg_cdc_slot_retained_bytes via ${PROM}`),
    }])),
    consumerGroups: Object.fromEntries(GROUPS.map((g, i) => [g, orNa(Array.isArray(groupLags[i]) ? groupLags[i].reduce((a, r) => a + Number(r.value[1]), 0) : null, `kafka_consumergroup_lag_sum via ${PROM}`, "a group without committed offsets does not appear")])),
    notificationService: notifState.status === 200
      ? { listener: obs(notifState.json.listener, "notification-service /internal/perf-lab/events/state"), strategy: obs(notifState.json.strategy, "notification-service lab state"), tables: obs(notifState.json.tables, "notification-service lab state (database counts)") }
      : { listener: na("notification-service lab endpoint", notif.configured ? `HTTP ${notifState.status || "no answer"}` : "lab key not configured"), strategy: na("notification-service lab endpoint"), tables: na("notification-service lab endpoint") },
    outbox: { rows: orNa(sc(outRows), `pg_domain_outbox_rows via ${PROM}`), oldestAgeSeconds: orNa(sc(outOld), `pg_domain_outbox_oldest_age_seconds via ${PROM}`) },
    replicas: replicas.map((r, i) => ({ name: `replica-${i + 1}`, port: p0 + i, invalidationMode: r ? obs(r.invalidationMode, "activity-service /internal/perf-lab/events/cdc/state") : na("activity-service lab endpoint", "no answer"), cdcConsumer: { present: r ? obs(r.consumerPresent, "activity-service /internal/perf-lab/events/cdc/state (the CDC consumer bean exists in this mode)") : na("activity-service lab endpoint", "no answer"), running: running[i] === null ? na("otc_cdc_consumer_running gauge on the replica's actuator", "no answer or gauge absent") : obs(running[i], "otc_cdc_consumer_running gauge (listener container running)"), counters: r ? obs(r.counters ?? null, "activity-service lab state") : na("activity-service lab endpoint") } })),
    alerts: alerts === null ? na(`Prometheus /api/v1/alerts via ALERTS`) : obs(alerts, "Prometheus ALERTS series"),
  };
}
