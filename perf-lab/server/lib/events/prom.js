// Prometheus HTTP API (loopback), instant queries only, from a fixed template table. The lab never sends a query
// text supplied by a caller.
const TEMPLATES = Object.freeze({
  groupLagSum: 'kafka_consumergroup_lag_sum{consumergroup="%1"}',
  topicEnd: 'sum(kafka_topic_partition_current_offset{topic="%1"})',
  slotLag: 'pg_cdc_slot_lag_bytes{slot_name="%1"}',
  slotRetained: 'pg_cdc_slot_retained_bytes{slot_name="%1"}',
  slotActive: 'pg_cdc_slot_active{slot_name="%1"}',
  connectorState: 'kafka_connect_connector_status{connector="%1"}',
  kafkaBrokers: "kafka_brokers",
  pgUp: "pg_up",
  redisUp: "redis_up",
  outboxRows: "pg_domain_outbox_rows",
  outboxOldest: "pg_domain_outbox_oldest_age_seconds",
  alerts: "ALERTS",
});
const ARG_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function buildQuery(name, arg) {
  if (!Object.hasOwn(TEMPLATES, name)) throw new Error("prometheus allowlist: unknown query");
  const t = TEMPLATES[name];
  if (!t.includes("%1")) return t;
  if (typeof arg !== "string" || !ARG_RE.test(arg)) throw new Error("prometheus allowlist: argument not valid");
  return t.replace("%1", arg);
}

/** Names of the alerting rules of a /api/v1/rules answer. Pure; tested. */
export function alertRuleNames(json) {
  const out = [];
  for (const g of json?.data?.groups ?? []) for (const r of g.rules ?? []) if (r.type === "alerting" || r.alerts !== undefined) out.push(r.name);
  return out;
}

export function makeProm(cfg, { timeoutMs = 4000 } = {}) {
  async function instant(name, arg) {
    const q = buildQuery(name, arg);
    try {
      const res = await fetch(`${cfg.prometheusUrl}/api/v1/query?query=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return null;
      const j = await res.json();
      return j?.status === "success" ? j.data.result : null;
    } catch { return null; }
  }
  const scalar = (r) => (Array.isArray(r) && r.length ? Number(r[0].value[1]) : null);
  return {
    instant, scalar,
    /** The names of the alert rules Prometheus has loaded (null when it cannot be asked). */
    async alertRules() {
      try { const res = await fetch(`${cfg.prometheusUrl}/api/v1/rules?type=alert`, { signal: AbortSignal.timeout(timeoutMs) }); return res.ok ? alertRuleNames(await res.json()) : null; } catch { return null; }
    },
    async alerts() {
      const r = await instant("alerts");
      return r ? r.map((x) => ({ name: x.metric.alertname, state: x.metric.alertstate, severity: x.metric.severity ?? null })) : null;
    },
  };
}
