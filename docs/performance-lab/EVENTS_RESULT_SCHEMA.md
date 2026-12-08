# Event-driven experiments: result extension (contract between experiments and the Lab UI)

Experiments E01 to E18 produce the same `result.json` as every other Lab run (see `perf-lab/server/lib/artifacts.js`, `report.js`, `report-cache.js`: `schemaVersion`, `kind`, `runId`, `scenario`, `startedAt`, `endedAt`, `status`, `invariants[]`, `grafana{from,to}`, `limitations[]`, `measurementGaps[]`, `environment`, `config`, `log`), with `kind: "events"` and one extra top-level object, `events`, described here. The UI renders only what is present; a missing or `null` value is shown as **not measured**, never as zero and never invented.

Rules that apply to every field:
1. **Only measured values.** A timestamp must come from an observation the lab actually made (a Kafka record timestamp, a Debezium `source.ts_ms`, a database row timestamp, an HTTP poll, a counter read). If a stage was not observed, set `at: null` and `source: "unavailable"` (and say why in `note`).
2. **Distinguish counts.** `kpis` keeps HTTP-accepted, Redis-admitted, confirmed registrations, committed outbox rows, physical Kafka records, unique logical events, inbox rows and persisted effects as separate numbers.
3. **No cardinality in labels.** Event ids and run ids appear in the JSON, never in Prometheus labels.
4. **Status.** `PASS`, `FAIL`, `INCONCLUSIVE`, `BLOCKED`, `NOT RUN`, as in the existing Lab. An experiment that exceeds its deadline is never PASS merely because something is still running.

## `events` object

```jsonc
{
  "events": {
    "experiment": "E06",                       // E01..E18
    "pipelines": ["cdc-cache", "domain-outbox"], // any of: "cdc-cache", "domain-outbox", "both-modes"
    "architectureHighlight": ["postgres", "wal", "debezium", "kafka", "consumer", "inbox", "redis", "caffeine"], // components involved (UI highlights them)
    "variant": "default",                       // "default" or a named variant (for comparison runs)
    "kpis": {                                   // every value number or null (null = not measured)
      "httpAccepted": null, "redisAdmitted": null, "confirmedRegistrations": null,
      "expectedLogicalEvents": 100, "committedOutboxRows": 100, "physicalKafkaRecords": 104,
      "uniqueLogicalEvents": 100, "inboxRows": 100, "businessEffects": 100,
      "duplicateDeliveries": 4, "missingEvents": 0, "dltRecords": 0,
      "peakConsumerLag": null, "recoverySeconds": null, "cdcCapturedEvents": null,
      "fenceAdvancements": null, "staleRejected": null
    },
    "latencyMs": {                              // each entry {n, p50, p95, p99, max} or null
      "commitToCdc": null, "cdcToKafka": null, "kafkaToConsumer": null,
      "consumerToEffect": null, "commitToFence": null, "endToEnd": null,
      "semantics": "short text stating exactly which timestamps bound each interval and the clock-skew caveat"
    },
    "trace": [                                  // selected synthetic events; one entry per traced event
      { "label": "event-1", "eventId": "uuid", "notes": "",
        "stages": [
          { "stage": "business_tx_commit", "at": "ISO-8601 or null", "source": "PostgreSQL row timestamp / unavailable", "note": "" },
          { "stage": "outbox_row", "at": null, "source": "unavailable", "note": "" },
          { "stage": "cdc_captured", "at": null, "source": "Debezium source.ts_ms", "note": "" },
          { "stage": "kafka_record", "at": null, "source": "Kafka record timestamp", "note": "" },
          { "stage": "consumer_received", "at": null, "source": "unavailable", "note": "" },
          { "stage": "inbox_tx", "at": null, "source": "inbox_events.received_at", "note": "" },
          { "stage": "effect_committed", "at": null, "source": "inbox_events.processed_at", "note": "" },
          { "stage": "offset_ack", "at": null, "source": "unavailable", "note": "" },
          { "stage": "duplicate_rejected", "at": null, "source": "counter delta", "note": "count in note" },
          { "stage": "fence_advanced", "at": null, "source": "Redis fence poll", "note": "" },
          { "stage": "l1_invalidated", "replica": "replica-1", "at": null, "source": "state endpoint poll", "note": "" }
        ] }
    ],
    "components": [                             // observed component states over time (fault injection)
      { "component": "debezium|kafka|consumer|redis|postgres",
        "timeline": [ { "at": "ISO", "state": "running|paused|stopped|degraded|recovered|unknown", "observedBy": "Connect REST connector status | docker inspect | /actuator/health | Redis PING" } ],
        "note": "state is what was OBSERVED, never inferred from the container being up" }
    ],
    "series": [                                 // optional small time series sampled by the lab
      { "name": "consumerLag", "unit": "records", "points": [ ["ISO", 0] ], "source": "kafka-consumer-groups" },
      { "name": "retainedWalBytes", "unit": "bytes", "points": [], "source": "pg_replication_slots" }
    ],
    "comparison": null,                         // or {
                                                //   "title": "Direct dual write vs transactional outbox",
                                                //   "variants": [ { "name": "direct-dual-write", "unsafeBaseline": true,
                                                //                   "metrics": { "committedBusinessChanges": 100, "downstreamEvents": 94, "missing": 6 } },
                                                //                 { "name": "outbox+debezium", "unsafeBaseline": false, "metrics": {...} } ],
                                                //   "verdictNote": "…" }
    "expectedVsObserved": [                     // expected correctness is separate from observed correctness
      { "id": "EVT_COUNT", "expected": "…", "observed": "…" }
    ],
    "faultInjection": [ { "component": "consumer", "action": "kill -9 after commit before ack", "at": "ISO", "mechanism": "Runtime.halt(137) via lab endpoint", "recoveredAt": "ISO or null" } ],
    "observationWindow": { "seconds": 30, "reason": "bounded wait for E02 (nothing should appear)" },
    "alerts": [ { "name": "KafkaConnectorDown", "firedAt": "ISO or null", "resolvedAt": "ISO or null", "source": "Prometheus /api/v1/alerts" } ],
    "notes": []
  }
}
```

Invariant entries (`invariants[]`) keep the existing shape (`id, name, expected, observed, result, source, at`). The core invariant ids of the brief are reused where they apply: `NO_OVERSELL`, `NO_DUPLICATE_ACTIVE`, `OUTBOX_EVENT_FOR_EVERY_COMMIT`, `NO_EVENT_FOR_ROLLBACK`, `NO_DUPLICATE_EFFECT`, `NO_STATE_REGRESSION`, `FENCE_MONOTONIC`, `UNRESOLVED_EVENTS_IDENTIFIABLE`, `BACKLOG_DRAINED_NO_LOSS`.

## Dashboards (Grafana deep links)

`grafana: {from, to}` (epoch milliseconds, run start minus 5 s, run end plus 15 s). The UI maps a scenario to a dashboard key: `kafka` (Dashboard 07, uid `otc-kafka-pipeline`), `cdc` (08, `otc-cdc-wal`), `outbox` (09, `otc-outbox-inbox`), `cachecdc` (10, `otc-cdc-cache-consistency`).

## Files written per run

Same as other Lab runs: `result.json`, `report.html` (self-contained evidence report), plus `samples.csv` and `summary.csv` where the existing writers produce them. JSON and CSV export from the UI uses these files.
