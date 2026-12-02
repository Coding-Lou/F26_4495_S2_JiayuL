"""Event-driven dashboards 07-10 (Kafka pipeline, Debezium CDC and WAL, outbox/inbox, CDC cache consistency).

Imported by build_dashboards.py (python3 deploy/perf-lab/grafana/build_dashboards.py regenerates every dashboard).
Every metric name below was confirmed on the running stack (Prometheus API and /actuator/prometheus); see
docs/performance-lab/DASHBOARDS.md. Gaps are listed there, not invented here.
"""
from build_dashboards import (Board, DS, RATE, GREEN, YELLOW, RED, BLUE, steps, quantiles, zero_when,  # noqa: F401
                              CSEL, INSTANCE_VAR, c_rate, hq)

NSEL = 'application="notification-service"'
# Anchors: a measured 0 is shown only while the exporter/service that owns the metric is up (otherwise N/A).
A_UP = 'sum(up{job="activity-service",instance=~"$instance"})'
N_UP = 'sum(up{job="notification-service"})'
K_UP = 'max(up{job="kafka-exporter"})'
C_UP = 'max(up{job="kafka-connect"})'
PG_UP = 'max(pg_up)'
P_UP = 'max(up{job="prometheus"})'
GROUPS = 'consumergroup=~"cache-invalidation|notification-service"'
TOPICS = 'topic=~"events[.]Registration|otc[.]public[.]group_events"'
RUNNING_MAP = [{"type": "value", "options": {"0": {"text": "NOT RUNNING", "index": 0}, "1": {"text": "RUNNING", "index": 1}}}]
WINDOW = ("**Time window matters.** Every figure covers the time range selected at the top right; the default range mixes "
          "whatever ran in it (idle periods, Lab experiments, injected faults). A whole-range aggregate is NOT a performance "
          "claim. To inspect one experiment open its recorded run in the Lab and press *View in Grafana*: it opens a dashboard "
          "with that run's absolute from/to. Counters are application-wide for the selected replicas; a counter that was "
          "created during the range misses its first increment in `increase()`. A panel shows N/A, never 0, when the "
          "exporter that owns the metric is down.")


def z(expr, anchor):
    return zero_when(expr, anchor)


def inc(metric, sel, anchor, rng="$__range"):
    return z(f"sum(increase({metric}{{{sel}}}[{rng}]))", anchor)


def rate(metric, sel, by="", rng=RATE):
    g = f" by ({by})" if by else ""
    return f"sum{g}(rate({metric}{{{sel}}}[{rng}]))"


def hqs(q, bucket, sel, rng=RATE):
    return f"histogram_quantile({q}, sum by (le) (rate({bucket}{{{sel}}}[{rng}])))"


def qtargets(bucket, sel):
    return [(hqs(q, bucket, sel), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)]


def dbz_rate(metric, ctx="streaming"):
    inner = f'sum by (server) (rate({metric}{{context="{ctx}"}}[{RATE}]))'
    return _dbz_label(inner)


def dbz_val(metric, ctx="streaming", agg="max", cond=""):
    inner = f'{agg} by (server) ({metric}{{context="{ctx}"}}{cond})'
    return _dbz_label(inner)


def _dbz_label(inner):
    # Debezium logical server -> connector name (otc = otc-cache-cdc, otcob = otc-domain-outbox)
    return ('label_replace(label_replace(' + inner + ', "connector", "otc-cache-cdc", "server", "otc"), '
            '"connector", "otc-domain-outbox", "server", "otcob")')


ALERT_TABLE_TX = [{"id": "organize", "options": {"excludeByName": {
    "Time": True, "__name__": True, "job": True, "Value": True, "component": True, "lab_default": True}}}]


def alerts_row(b):
    b.row("Alerts (lab defaults, not production SLOs)")
    b.table("Alerts (lab defaults)", 'ALERTS{component="event-driven"}',
            desc="Prometheus ALERTS series of the rule group otc-event-driven (deploy/event-driven/prometheus/alerts.yml). "
                 "pending = condition true but not for long enough; firing = notified state. Empty means nothing is pending or firing. "
                 "The thresholds are LAB DEFAULTS chosen for a developer laptop, not production SLOs.",
            w=12, h=9, organize=ALERT_TABLE_TX, no_value="No alert is pending or firing")
    b.ts("Alerts over time (lab defaults)",
         [('sum by (alertname, alertstate) (ALERTS{component="event-driven"})', "{{alertname}} {{alertstate}}")], w=12, h=9,
         no_value="No alert was pending or firing in this window",
         desc="Count of pending/firing alert instances per rule. Lab experiments that inject faults (stopping Kafka Connect, pausing "
              "a consumer, poison records) are expected to trip the matching rule; a rule firing in the idle state is a defect or a threshold to re-tune.")


# =============================================================================================
def kafka_pipeline():
    b = Board("otc-kafka-pipeline", "7 - Kafka Event Pipeline Overview",
              "Registration domain events (outbox, Debezium, Kafka, notification-service) and CDC cache invalidation: creation, "
              "consumption, lag, processing, retries, dead letters, consumer health and delivery latency.",
              ["event-driven"], [INSTANCE_VAR])
    b.text("How to read this dashboard",
           "Two pipelines share Kafka. **Domain events**: registration transition committed in PostgreSQL (outbox row) -> Debezium -> "
           "`events.Registration` -> notification-service (inbox + effects). **CDC cache invalidation**: `group_events` change -> Debezium -> "
           "`otc.public.group_events` -> the activity-service replicas (Redis fence, Caffeine).\n\n"
           "**Kafka lag is a backlog (a count of records), not a latency.** It says how many records are waiting; it does not say how long one "
           "record takes to process. **Processing latency** (P50/P95/P99 panels) is the time to handle ONE record once it is being processed; "
           "**end-to-end delivery latency** adds everything before it. Broker-side lag comes from kafka-exporter; client-side lag from the "
           "consumer's own metrics (only notification-service exports those).\n\n"
           "**Backlog recovery time**: read it on *Consumer lag over time* as the time between the lag peak and the point where it returns to 0; "
           "the *drain estimate* panel is only indicative (lag divided by the recent consume rate, assuming no new arrivals). The Lab's recorded "
           "runs hold the measured recovery of each experiment.\n\n" + WINDOW, h=9)

    b.row("Key figures for the SELECTED time range only (mixed workloads unless opened from a Lab run)")
    b.stat("Domain events created (range)", inc("otc_events_outbox_committed_total", CSEL, A_UP), w=4, decimals=0,
           desc="Registration transitions committed with an outbox row (activity-service, selected replicas), over the selected range.")
    b.stat("Events processed by the consumer (range)", inc("otc_consumer_events_total", NSEL + ',outcome="processed"', N_UP), w=4, decimals=0,
           desc="Unique logical events whose business effect was committed by notification-service (outcome=processed). Duplicates are not counted here.")
    b.stat("Backlog now: notification-service", z('sum(kafka_consumergroup_lag_sum{consumergroup="notification-service"})', K_UP), w=4, decimals=0,
           thresholds=steps((None, GREEN), (100, YELLOW), (1000, RED)),
           desc="Records on events.Registration not yet committed by the group, as of the last broker-side read. A backlog, not a latency.")
    b.stat("Backlog now: cache-invalidation", z('sum(kafka_consumergroup_lag_sum{consumergroup="cache-invalidation"})', K_UP), w=4, decimals=0,
           thresholds=steps((None, GREEN), (100, YELLOW), (1000, RED)),
           desc="Records on otc.public.group_events not yet committed by the CDC cache-invalidation group (broker-side).")
    b.stat("Dead-lettered records (range)",
           f'({inc("otc_consumer_events_total", NSEL + ",outcome=" + chr(34) + "dlt" + chr(34), N_UP)}) + ({inc("otc_cdc_dlt_total", CSEL, A_UP)})',
           w=4, decimals=0, thresholds=steps((None, GREEN), (1, RED)),
           desc="Records published to a dead-letter topic by either consumer over the range. Any dead letter needs a human decision.")
    b.stat("Alerts firing now (lab defaults)", f'count(ALERTS{{component="event-driven",alertstate="firing"}}) or ({P_UP} * 0)', w=4, decimals=0,
           thresholds=steps((None, GREEN), (1, RED)), desc="Firing instances of the otc-event-driven rules. Lab defaults, not production SLOs.")

    b.row("Event creation and consumption")
    b.ts("Event creation rate: domain outbox rows committed (/s)", [(rate("otc_events_outbox_committed_total", CSEL, "type"), "{{type}}")],
         unit="ops", w=12, desc="Registration transitions committed together with their domain outbox row, by event type (activity-service). "
         "Counted at commit in the database, before Debezium and Kafka.")
    b.ts("Consumption rate: notification-service (/s by outcome)", [(rate("otc_consumer_events_total", NSEL, "outcome"), "{{outcome}}")],
         unit="ops", w=12, stack=True,
         desc="processed = unique event applied; duplicate = redelivered copy absorbed by the inbox; failed = one failed attempt; dlt = record sent to the DLT; invalid = parser rejection.")
    b.ts("CDC records consumed by cache-invalidation (/s by outcome)", [(rate("otc_cdc_records_total", CSEL, "outcome"), "{{outcome}}")],
         unit="ops", w=12, stack=True,
         desc="applied = Redis fence advanced; noop = fence already at or above that revision (duplicate/older, harmless); irrelevant = update without a revision change (for example seats_taken); tombstone/invalid.")
    b.ts("Processing throughput: business effects committed (/s)", [(rate("otc_consumer_effects_committed_total", NSEL, "effect"), "{{effect}}")],
         unit="ops", w=12, desc="Business effects written by notification-service in the same transaction as the inbox row (projection, notification intent).")
    b.ts("Broker-side: records produced vs committed by consumers (/s)",
         [(f'sum by (topic) (rate(kafka_topic_partition_current_offset{{{TOPICS}}}[{RATE}]))', "produced to {{topic}}"),
          (f'sum by (consumergroup, topic) (rate(kafka_consumergroup_current_offset_sum{{{GROUPS}}}[{RATE}]))', "committed by {{consumergroup}}")],
         unit="ops", w=24, desc="Physical records appended to each topic versus the committed-offset advance of each group (from the broker, via kafka-exporter, "
         "which refreshes offsets about every 30 s, so these rates are coarse). Produced counts physical records, duplicates included.")

    b.row("Lag and backlog (a count of records, NOT a duration)")
    b.ts("Consumer lag over time, broker-side (records)",
         [(f'sum by (consumergroup, topic) (kafka_consumergroup_lag_sum{{{GROUPS}}})', "{{consumergroup}} / {{topic}}")], w=12,
         thresholds=steps((None, GREEN), (1000, RED)),
         desc="Records produced but not yet committed by the group. This is a BACKLOG: it is not the time a record spent waiting or being processed. "
              "Recovery time = time from the lag peak until it returns to 0.")
    b.ts("Consumer lag, client-side (latest per partition, records)",
         [(f'sum by (topic) (kafka_consumer_fetch_manager_records_lag{{{NSEL},{TOPICS}}})', "{{topic}}")], w=12,
         desc="The consumer's own view (kafka_consumer_fetch_manager_records_lag). Only notification-service exports Kafka client metrics; the cache-invalidation group has the broker-side panel only.")
    b.ts("Backlog drain estimate (seconds, indicative)",
         [(f'sum by (consumergroup) (kafka_consumergroup_lag_sum{{{GROUPS}}}) / (sum by (consumergroup) (rate(kafka_consumergroup_current_offset_sum{{{GROUPS}}}[{RATE}])) > 0)',
           "{{consumergroup}}")], unit="s", w=12,
         desc="Current backlog divided by the recent committed-offset rate: how long the backlog would take to drain if no new records arrived. "
              "With producers still active the real recovery is slower. Not a measurement; the Lab records the actual recovery.")
    b.ts("Seconds since the notification-service consumer last polled", [(f'max(kafka_consumer_last_poll_seconds_ago{{{NSEL}}})', "last poll age")],
         unit="s", w=12, desc="A growing value means the consumer thread is stuck or paused (a rebalance follows once max.poll.interval is exceeded).")

    b.row("Processing latency and errors (per record, NOT lag)")
    b.ts("Consumer processing time P50 / P95 / P99 (notification-service)", qtargets("otc_consumer_processing_duration_seconds_bucket", NSEL),
         unit="s", w=12, desc="Duration of one processing attempt, database transaction included (parse excluded). It is independent of Kafka lag: a consumer can be fast per record and still far behind.")
    b.ts("CDC apply time P50 / P95 / P99 (cache-invalidation)", qtargets("otc_cdc_processing_duration_seconds_bucket", CSEL),
         unit="s", w=12, desc="Time spent applying one CDC record (local L1, Redis fence Lua, Pub/Sub publish). Per-record work, not lag.")
    b.ts("Processing error rate (/s)",
         [(z(rate("otc_consumer_events_total", NSEL + ',outcome="failed"'), N_UP), "notification: failed attempts"),
          (z(rate("otc_consumer_events_total", NSEL + ',outcome="invalid"'), N_UP), "notification: invalid records"),
          (rate("otc_cdc_failures_total", CSEL, "stage"), "cache-invalidation failures: {{stage}}"),
          (rate("spring_kafka_listener_seconds_count", 'result="failure"', "application"), "listener exceptions: {{application}}")],
         unit="ops", w=12, thresholds=steps((None, GREEN), (0.05, RED)),
         desc="One failed processing attempt counts once. Series that never occurred have no data (a counter appears on first use).")
    b.ts("Retry rate (/s)", [(z(rate("otc_consumer_retries_total", NSEL), N_UP), "notification-service retries"),
                             (z(rate("otc_cdc_retries_total", CSEL), A_UP), "cache-invalidation retries")], unit="ops", w=12,
         desc="Processing attempts that redeliver a previously failed record (in place, order preserved).")
    b.ts("Dead-letter rate (/s), both consumers", [(z(rate("otc_consumer_events_total", NSEL + ',outcome="dlt"'), N_UP), "notification-service -> events.Registration.DLT"),
                                                  (z(rate("otc_cdc_dlt_total", CSEL), A_UP), "cache-invalidation -> otc.public.group_events.DLT")],
         unit="ops", w=12, thresholds=steps((None, GREEN), (0.0001, RED)), desc="Records published to the dead-letter topics. Should be 0 outside poison-record experiments.")
    b.ts("Records held by the DLT topics (end offset minus oldest offset)",
         [('sum by (topic) (kafka_topic_partition_current_offset{topic=~".*[.]DLT"} - kafka_topic_partition_oldest_offset{topic=~".*[.]DLT"})', "{{topic}}")],
         w=12, desc="Broker-side count of records currently retained on each DLT topic (independent of the application counters).")

    b.row("Consumer health")
    b.stat("CDC consumer running (per replica)", f'otc_cdc_consumer_running{{{CSEL}}}', w=6, legend="{{instance}}", mappings=RUNNING_MAP,
           thresholds=steps((None, RED), (1, GREEN)), desc="otc_cdc_consumer_running: 1 while the CDC listener container of that replica runs. Absent unless the invalidation mode is CDC or BOTH.")
    b.stat("notification-service up", 'up{job="notification-service"}', w=6, legend="{{instance}}",
           mappings=[{"type": "value", "options": {"0": {"text": "DOWN", "index": 0}, "1": {"text": "UP", "index": 1}}}],
           thresholds=steps((None, RED), (1, GREEN)),
           desc="Prometheus scrape of notification-service. There is no dedicated 'listener running' gauge: use group members and assigned partitions for the consumer itself.")
    b.stat("Group members (broker view)", f'kafka_consumergroup_members{{{GROUPS}}}', w=6, legend="{{consumergroup}}", decimals=0,
           thresholds=steps((None, RED), (1, GREEN)), desc="Members the broker sees in each group. 0 means no live consumer.")
    b.stat("Partitions assigned (notification-service)", f'sum(kafka_consumer_coordinator_assigned_partitions{{{NSEL}}})', w=6, decimals=0,
           thresholds=steps((None, RED), (1, GREEN)), desc="events.Registration has 3 partitions; 3 means the single consumer owns all of them.")
    b.ts("Group members over time", [(f'sum by (consumergroup) (kafka_consumergroup_members{{{GROUPS}}})', "{{consumergroup}}")], w=12,
         desc="Membership changes show restarts and rebalances. cache-invalidation has one member per activity-service replica.")

    b.row("Rebalances")
    b.stat("Rebalance callbacks (range)", inc("otc_consumer_rebalances_total", NSEL, N_UP), w=6, decimals=0,
           desc="Partition assign/revoke callbacks of notification-service over the range (the first start counts one assignment).")
    b.stat("Kafka Connect worker rebalances (range)", z("sum(increase(kafka_connect_connect_worker_rebalance_metrics_completed_rebalances[$__range]))", C_UP), w=6, decimals=0,
           desc="Completed rebalances of the Kafka Connect worker group over the range.")
    b.ts("Rebalances, cumulative since process start",
         [(f'sum by (event) (otc_consumer_rebalances_total{{{NSEL}}})', "notification-service {{event}}"),
          ("sum(kafka_connect_connect_worker_rebalance_metrics_completed_rebalances)", "Connect worker completed")], w=12,
         desc="Cumulative counts; a step marks a rebalance. Counters restart from 0 when the process restarts.")

    b.row("End-to-end delivery latency (includes everything before the consumer)")
    b.ts("Domain event: occurredAt to business effect committed (P50 / P95 / P99)", qtargets("otc_consumer_lag_commit_to_effect_seconds_bucket", NSEL),
         unit="s", w=12,
         desc="otc_consumer_lag_commit_to_effect: consumer's database commit time minus the envelope's occurredAt, which is the PRODUCER's application clock. "
              "It spans outbox, WAL, Debezium, Kafka, waiting in any backlog and processing; a lower bound and sensitive to clock skew. Not Kafka lag, not processing time alone.")
    b.ts("CDC record: database commit to consumer received (P50 / P95 / P99)", qtargets("otc_cdc_latency_commit_to_received_seconds_bucket", CSEL),
         unit="s", w=12,
         desc="From the database commit (Debezium source.ts_ms) to the cache-invalidation consumer receiving the record. Replayed records (a new group reading from the earliest offset, or a consumer that was down) carry old commit times and inflate it.")
    alerts_row(b)
    return b.build()


# =============================================================================================
def cdc_wal():
    b = Board("otc-cdc-wal", "8 - Debezium CDC and PostgreSQL WAL",
              "Debezium connectors on Kafka Connect, their replication slots and the WAL they retain, change-capture rates and "
              "freshness, Connect restarts and rebalances, CDC-to-cache latency and PostgreSQL resource use.",
              ["event-driven"])
    b.text("How to read this dashboard",
           "Two connectors read the PostgreSQL WAL through their own replication slots: `otc-cache-cdc` (Debezium server `otc`, table `group_events`, "
           "topic `otc.public.group_events`) and `otc-domain-outbox` (server `otcob`, table `registration_domain_outbox`, topic `events.Registration`).\n\n"
           "**Replication slot lag is a distance in WAL bytes between the database and the connector. It is NOT the application consumers' Kafka lag** "
           "(records waiting for notification-service or the cache consumer, dashboard 7). A stopped connector grows slot lag and retained WAL; a "
           "stopped consumer grows Kafka lag and leaves the slot untouched. **Retained WAL** is bounded by `max_slot_wal_keep_size` (2 GB here): beyond it the "
           "slot is invalidated and the connector position is lost.\n\n"
           "`MilliSecondsBehindSource` is -1 until the first event and `MilliSecondsSinceLastEvent` grows while nothing changes (idle is not a fault). "
           "Debezium snapshot gauges reset to 0 after a Connect restart (the snapshot is skipped). The WAL growth rate is database-wide, not only the captured tables.\n\n" + WINDOW, h=9)

    b.row("Connector and task status")
    b.stat("Connector status", f'(sum by (connector) (kafka_connect_connector_status{{status="running"}})) or (sum by (connector) (kafka_connect_connector_status) * 0)',
           w=6, legend="{{connector}}", mappings=RUNNING_MAP, thresholds=steps((None, RED), (1, GREEN)),
           desc="1 = the connector reports RUNNING. When Kafka Connect itself is down the series disappear and the panel shows no data; the KafkaConnectorDown alert covers that case.")
    b.stat("Task status", f'(sum by (connector, task) (kafka_connect_task_status{{status="running"}})) or (sum by (connector, task) (kafka_connect_task_status) * 0)',
           w=6, legend="{{connector}} task {{task}}", mappings=RUNNING_MAP, thresholds=steps((None, RED), (1, GREEN)),
           desc="Task state per connector (each connector has one task).")
    b.stat("Failed tasks", z("sum(kafka_connect_connect_worker_metrics_connector_failed_task_count)", C_UP), w=3, decimals=0,
           thresholds=steps((None, GREEN), (1, RED)), desc="Tasks in FAILED state across the worker.")
    b.stat("Debezium connected to PostgreSQL", dbz_val("debezium_postgres_connector_metrics_connected"), w=3, legend="{{connector}}",
           mappings=[{"type": "value", "options": {"0": {"text": "NO", "index": 0}, "1": {"text": "YES", "index": 1}}}],
           thresholds=steps((None, RED), (1, GREEN)), desc="debezium_postgres_connector_metrics_connected (streaming context): the replication connection is open. server otc = otc-cache-cdc, otcob = otc-domain-outbox.")
    b.stat("Snapshot completed", dbz_val("debezium_postgres_connector_metrics_snapshotcompleted", "snapshot"), w=3, legend="{{connector}}",
           mappings=[{"type": "value", "options": {"0": {"text": "no / skipped", "index": 0}, "1": {"text": "completed", "index": 1}}}],
           desc="Snapshot of the current Connect process. 0 is normal after a restart: a previous offset exists, so the snapshot is skipped.")
    b.stat("Snapshot running / aborted", f'({dbz_val("debezium_postgres_connector_metrics_snapshotrunning", "snapshot")}) + ({dbz_val("debezium_postgres_connector_metrics_snapshotaborted", "snapshot")})',
           w=3, legend="{{connector}}", decimals=0, thresholds=steps((None, GREEN), (1, YELLOW)),
           desc="Sum of the snapshot running and aborted flags: 0 when no snapshot is in progress and none failed.")
    b.ts("Connector and task state over time", [('sum by (connector, status) (kafka_connect_task_status)', "task {{connector}}: {{status}}"),
                                                ('sum by (connector, status) (kafka_connect_connector_status)', "connector {{connector}}: {{status}}")],
         w=12, desc="A value of 1 marks the state the connector or task is in at that time. Any state other than running is a fault or a deliberate Lab pause.")
    b.ts("Connectors and tasks by state (worker view)",
         [("sum(kafka_connect_connect_worker_metrics_connector_running_task_count)", "running tasks"),
          ("sum(kafka_connect_connect_worker_metrics_connector_failed_task_count)", "failed tasks"),
          ("sum(kafka_connect_connect_worker_metrics_connector_paused_task_count)", "paused tasks"),
          ("sum(kafka_connect_connect_worker_metrics_connector_unassigned_task_count)", "unassigned tasks"),
          ("sum(kafka_connect_connect_worker_metrics_connector_count)", "connectors")], w=12, desc="Kafka Connect worker metrics.")

    b.row("Change capture throughput and freshness")
    b.ts("CDC events seen by operation (/s)",
         [(dbz_rate("debezium_postgres_connector_metrics_totalnumberofcreateeventsseen"), "create {{connector}}"),
          (dbz_rate("debezium_postgres_connector_metrics_totalnumberofupdateeventsseen"), "update {{connector}}"),
          (dbz_rate("debezium_postgres_connector_metrics_totalnumberofdeleteeventsseen"), "delete {{connector}}")], unit="ops", w=12,
         desc="Change events Debezium read from the WAL, by operation. The outbox publication carries inserts only, so otc-domain-outbox shows creates only. Includes updates that do not change the revision (seats_taken).")
    b.ts("Committed transactions, filtered and erroneous events (/s)",
         [(dbz_rate("debezium_postgres_connector_metrics_numberofcommittedtransactions"), "committed transactions {{connector}}"),
          (dbz_rate("debezium_postgres_connector_metrics_numberofeventsfiltered"), "filtered {{connector}}"),
          (dbz_rate("debezium_postgres_connector_metrics_numberoferroneousevents"), "erroneous {{connector}}")], unit="ops", w=12,
         desc="Erroneous events must stay 0. Filtered events are changes the connector deliberately skipped.")
    b.ts("MilliSecondsBehindSource", [(dbz_val("debezium_postgres_connector_metrics_millisecondsbehindsource", cond=" >= 0"), "{{connector}}")], unit="ms", w=12,
         desc="Distance between the source commit time of the last event and the connector's clock when it processed it. Hidden while -1 (no event yet). Reflects the connector's reading freshness, not the application consumers' lag.")
    b.ts("MilliSecondsSinceLastEvent", [(dbz_val("debezium_postgres_connector_metrics_millisecondssincelastevent", cond=" >= 0"), "{{connector}}")], unit="ms", w=12,
         desc="Time since the connector last saw a change event. It grows while the database is quiet; a large value alone is not a fault.")
    b.ts("Debezium internal queue in use (events waiting to be written to Kafka)",
         [(dbz_val("debezium_postgres_connector_metrics_queuetotalcapacity") + " - " + dbz_val("debezium_postgres_connector_metrics_queueremainingcapacity"), "{{connector}}")],
         w=12, desc="Capacity minus remaining capacity of the streaming queue. A sustained non-zero value means Kafka writes are slower than capture.")
    b.ts("Connect source records: polled and written (/s), in flight",
         [("sum by (connector) (kafka_connect_source_task_metrics_source_record_poll_rate)", "polled {{connector}}"),
          ("sum by (connector) (kafka_connect_source_task_metrics_source_record_write_rate)", "written to Kafka {{connector}}"),
          ("sum by (connector) (kafka_connect_source_task_metrics_source_record_active_count)", "in flight {{connector}}")], unit="ops", w=12,
         desc="Polled = taken from the connector; written = acknowledged by Kafka; in flight = polled and not yet written. Includes heartbeat records.")
    b.ts("Connect task errors and producer errors (/s)",
         [("sum by (connector) (rate(kafka_connect_task_error_metrics_total_record_errors[" + RATE + "]))", "record errors {{connector}}"),
          ("sum by (connector) (rate(kafka_connect_task_error_metrics_total_retries[" + RATE + "]))", "retries {{connector}}"),
          ("sum by (client_id) (kafka_producer_producer_metrics_record_error_rate{client_id=~\"connector-producer-.*\"})", "producer record errors {{client_id}}")],
         unit="ops", w=12, thresholds=steps((None, GREEN), (0.01, RED)), desc="Errors inside Connect and in the connectors' own Kafka producers. Should be 0.")

    b.row("Replication slots and WAL (PostgreSQL view)")
    b.stat("Slot active", "pg_cdc_slot_active", w=4, h=5, legend="{{slot_name}}",
           mappings=[{"type": "value", "options": {"0": {"text": "INACTIVE", "index": 0}, "1": {"text": "ACTIVE", "index": 1}}}],
           thresholds=steps((None, RED), (1, GREEN)), desc="pg_cdc_slot_active: 1 while a connector is attached to the slot.")
    b.table("Slot WAL status", "pg_replication_slot_wal_status == 1", w=8, h=5,
            desc="reserved / extended = healthy; unreserved = at risk; lost = the slot was invalidated beyond max_slot_wal_keep_size.",
            organize=[{"id": "organize", "options": {"excludeByName": {"Time": True, "__name__": True, "job": True, "Value": True, "instance": True, "slot_type": True}}}])
    b.ts("Slot lag: WAL bytes behind (database vs connector)", [("pg_cdc_slot_lag_bytes", "{{slot_name}}")], unit="bytes", w=12,
         desc="pg_current_wal_lsn minus the slot's confirmed_flush_lsn. A DATABASE-to-CONNECTOR distance in bytes. It is NOT the application consumers' Kafka lag. After a Connect restart it stays up until the next real change confirms a flush.")
    b.ts("WAL retained by the slot (bytes)", [("pg_cdc_slot_retained_bytes", "{{slot_name}}")], unit="bytes", w=12,
         thresholds=steps((None, GREEN), (536870912, YELLOW), (1073741824, RED)),
         desc="pg_current_wal_lsn minus the slot's restart_lsn: WAL PostgreSQL must keep for this slot. Threshold lines at 25 % and 50 % of the 2 GB max_slot_wal_keep_size lab setting (the alert rules compute the ratio from pg_settings).")
    b.ts("Retained WAL as % of max_slot_wal_keep_size", [("100 * pg_cdc_slot_retained_bytes / scalar(max(pg_settings_max_slot_wal_keep_size_bytes))", "{{slot_name}}")],
         unit="percent", w=12, minimum=0, thresholds=steps((None, GREEN), (25, YELLOW), (50, RED)),
         desc="100 % would invalidate the slot and lose the connector position (re-snapshot needed). Never drop a slot as a shortcut.")
    b.ts("WAL still available before the cap (safe_wal_size, bytes)", [("pg_cdc_slot_safe_wal_size_bytes", "{{slot_name}}")], unit="bytes", w=12,
         desc="Remaining WAL before the slot is invalidated; -1 means unlimited. Shrinks as retained WAL grows.")
    b.ts("WAL generation rate, whole database (bytes/s)", [("sum(rate(pg_cdc_wal_lsn_bytes[" + RATE + "]))", "WAL bytes/s")], unit="Bps", w=12,
         desc="Rate of pg_current_wal_lsn: all WAL the server writes (not only the captured tables, and including the 10 s Debezium heartbeat messages). A WAL growth that outpaces slot confirmation shows as rising retained WAL.")

    b.row("Kafka Connect worker: restarts and rebalances")
    b.stat("Connect process restarts (range)", z('changes(process_start_time_seconds{job="kafka-connect"}[$__range])', C_UP), w=4, decimals=0,
           desc="Number of times the Kafka Connect JVM started within the range.")
    b.stat("Connector startup attempts (range)", z("sum(increase(kafka_connect_connect_worker_metrics_connector_startup_attempts[$__range]))", C_UP), w=4, decimals=0,
           desc="Connector starts or restarts (including restarts requested through the REST API).")
    b.stat("Startup failures: connector + task (range)",
           z("sum(increase(kafka_connect_connect_worker_metrics_connector_startup_failure[$__range])) + sum(increase(kafka_connect_connect_worker_metrics_task_startup_failure[$__range]))", C_UP),
           w=4, decimals=0, thresholds=steps((None, GREEN), (1, RED)), desc="Failed connector or task start attempts. Should be 0.")
    b.stat("Worker rebalances (range)", z("sum(increase(kafka_connect_connect_worker_rebalance_metrics_completed_rebalances[$__range]))", C_UP), w=4, decimals=0,
           desc="Completed Connect group rebalances. The first start counts.")
    b.ts("Connect process uptime (s)", [('time() - process_start_time_seconds{job="kafka-connect"}', "uptime")], unit="s", w=12,
         desc="Drops to 0 when the Kafka Connect process restarts.")
    b.ts("Rebalancing now and time since last rebalance",
         [("max(kafka_connect_connect_worker_rebalance_metrics_rebalancing)", "rebalancing (1 = in progress)"),
          ("max(kafka_connect_connect_worker_rebalance_metrics_time_since_last_rebalance_ms) / 1000", "seconds since last rebalance")], w=12,
         desc="Two different units on one axis: the first series is 0/1, the second is in seconds.")

    b.row("CDC to cache invalidation latency (the change-capture side of the cache path)")
    b.ts("Database commit to consumer receiving the record (P50 / P95 / P99)", qtargets("otc_cdc_latency_commit_to_received_seconds_bucket", 'application="activity-service"'),
         unit="s", w=12, desc="Debezium source commit time to the cache-invalidation consumer receiving the record. A change-propagation latency, not an API latency.")
    b.ts("Database commit to Redis fence advanced (P50 / P95 / P99)", qtargets("otc_cdc_latency_commit_to_fence_seconds_bucket", 'application="activity-service"'),
         unit="s", w=12, desc="Commit to the Redis fence having advanced (invalidation effective). The clocks of database/connector and application are not corrected for skew. Replayed old records inflate it.")

    b.row("PostgreSQL resource utilization (activity_db, same queries as dashboard 4)")
    pdb = 'datname="activity_db"'
    b.stat("PostgreSQL up", "min(pg_up)", w=3, thresholds=steps((None, RED), (1, GREEN)),
           mappings=[{"type": "value", "options": {"0": {"text": "DOWN", "index": 0}, "1": {"text": "UP", "index": 1}}}], desc="1 when the exporter can connect to PostgreSQL.")
    b.stat("Database size", f"max(pg_database_size_bytes{{{pdb}}})", unit="bytes", w=3, desc="Size of activity_db.")
    b.ts("Connections by state", [(f"sum by (state) (pg_stat_activity_count{{{pdb}}})", "{{state}}"), ("max(pg_settings_max_connections)", "max_connections")], w=9,
         desc="Backends connected to activity_db.")
    b.ts("Transactions per second", [(f"sum(rate(pg_stat_database_xact_commit{{{pdb}}}[{RATE}]))", "commits"),
                                     (f"sum(rate(pg_stat_database_xact_rollback{{{pdb}}}[{RATE}]))", "rollbacks")], unit="ops", w=9, desc="Commit and rollback rate.")
    b.ts("Rows per second", [(f"sum(rate(pg_stat_database_tup_inserted{{{pdb}}}[{RATE}]))", "inserted"),
                             (f"sum(rate(pg_stat_database_tup_updated{{{pdb}}}[{RATE}]))", "updated"),
                             (f"sum(rate(pg_stat_database_tup_fetched{{{pdb}}}[{RATE}]))", "fetched")], unit="ops", w=8, desc="Row activity in activity_db.")
    b.ts("Locks and deadlocks", [(f"sum by (mode) (pg_locks_count{{{pdb}}})", "locks: {{mode}}"),
                                 (f"sum(rate(pg_stat_database_deadlocks{{{pdb}}}[{RATE}]))", "deadlocks/s")], w=8, desc="Held locks by mode and the deadlock rate (must be 0).")
    b.ts("Buffer cache hit ratio", [(f"sum(rate(pg_stat_database_blks_hit{{{pdb}}}[{RATE}])) / clamp_min(sum(rate(pg_stat_database_blks_hit{{{pdb}}}[{RATE}])) + sum(rate(pg_stat_database_blks_read{{{pdb}}}[{RATE}])), 1e-9)", "hit ratio")],
         unit="percentunit", w=8, minimum=0, maximum=1, desc="Share of block reads served from memory.")
    alerts_row(b)
    return b.build()


# =============================================================================================
def outbox_inbox():
    b = Board("otc-outbox-inbox", "9 - Outbox and Inbox Reliability",
              "Transactional domain outbox (activity-service) and inbox (notification-service): committed events, retention, "
              "duplicate delivery, deduplication, effects, failures, retries, dead letters and delivery latency.",
              ["event-driven"], [INSTANCE_VAR])
    b.text("How to read this dashboard",
           "**Delivery is at-least-once; business effects are effectively once.** The outbox, Debezium and Kafka may each deliver a record more than once; the "
           "inbox primary key `(consumer, event_id)` makes the effect happen once. So this dashboard separates **physical event delivery** "
           "(listener invocations, records on the topic: duplicates and retries included) from **unique logical events processed** (outcome=processed).\n\n"
           "**Retained outbox rows are NOT unpublished events.** Rows stay in `registration_domain_outbox` until the retention cleanup (24 h) whatever their "
           "publication state, and the table has no 'published' flag: publication status cannot be known from it. The signal that something is NOT yet "
           "published is the outbox replication slot lag (dashboard 8) and the Kafka-side backlog (dashboard 7).\n\n"
           "The *reconciliation* panels compare counts over the SAME window and are approximate: counters reset on restarts, events committed before the window "
           "are processed inside it, and a paused or lagging consumer shows a gap that closes later. Treat a gap as a question, not a verdict; the Lab's verifier holds the exact counts.\n\n" + WINDOW, h=10)

    b.row("Key figures for the SELECTED time range only")
    b.stat("Outbox events committed (range)", inc("otc_events_outbox_committed_total", CSEL, A_UP), w=4, decimals=0, desc="Domain outbox rows committed with their registration transition.")
    b.stat("Unique logical events processed (range)", inc("otc_consumer_events_total", NSEL + ',outcome="processed"', N_UP), w=4, decimals=0,
           desc="Events whose business effect was committed once (outcome=processed).")
    b.stat("Duplicate deliveries absorbed (range)", inc("otc_consumer_events_total", NSEL + ',outcome="duplicate"', N_UP), w=4, decimals=0,
           desc="Redelivered copies recognised by the inbox primary key; no second effect was produced.")
    b.stat("Outbox rows retained now", z("max(otc_events_outbox_rows{" + CSEL + "})", A_UP), w=4, decimals=0,
           desc="Rows currently in the outbox table (refreshed every 15 s). RETAINED, not unpublished: rows are kept up to 24 h after publication. Max over replicas because every replica reads the same table.")
    b.stat("Oldest retained outbox row", z("max(otc_events_outbox_oldest_age_seconds{" + CSEL + "})", A_UP), w=4, unit="s",
           desc="Age of the oldest row still in the table. It reflects the retention window, not a delivery delay.")
    b.stat("Inbox rows", z("max(otc_consumer_inbox_rows{" + NSEL + "})", N_UP), w=4, decimals=0, desc="Rows in the inbox table (one per unique event processed; cleaned after 7 days).")

    b.row("Outbox (activity-service, producer side)")
    b.ts("Committed domain outbox events by type (/s)", [(rate("otc_events_outbox_committed_total", CSEL, "type"), "{{type}}")], unit="ops", w=12,
         desc="RegistrationConfirmed and RegistrationCancelled, counted at commit.")
    b.ts("Retained outbox rows and oldest retained age",
         [("max(otc_events_outbox_rows{" + CSEL + "})", "rows retained (application gauge)"),
          ("max(pg_domain_outbox_rows)", "rows retained (PostgreSQL exporter)")], w=12,
         desc="RETAINED rows, NOT unpublished events: the table keeps rows until the 24 h cleanup and has no publication flag. Two independent readings (application and exporter) for cross-checking.")
    b.ts("Oldest retained row age (s)", [("max(otc_events_outbox_oldest_age_seconds{" + CSEL + "})", "application gauge"),
                                         ("max(pg_domain_outbox_oldest_age_seconds)", "PostgreSQL exporter")], unit="s", w=12,
         desc="Grows until the retention cleanup deletes old rows. Not a measure of undelivered events.")
    b.ts("Where an UNPUBLISHED event would show: outbox slot lag (bytes)", [('pg_cdc_slot_lag_bytes{slot_name="dbz_outbox_slot"}', "dbz_outbox_slot lag"),
                                                                         ("sum(kafka_connect_source_task_metrics_source_record_active_count{connector=\"otc-domain-outbox\"})", "records in flight inside Connect")],
         w=12, desc="A WAL distance (bytes) and Connect's in-flight records for the outbox connector. These, not the row count, indicate events committed but not yet in Kafka.")
    b.ts("Outbox insert failures and cleanup (/s)",
         [(z(rate("otc_events_outbox_insert_failures_total", CSEL), A_UP), "insert failures (the registration transition rolled back)"),
          (z(rate("otc_events_outbox_cleanup_deleted_total", CSEL), A_UP), "rows deleted by the retention cleanup")], unit="ops", w=12,
         thresholds=steps((None, GREEN), (0.01, RED)), desc="An insert failure rolls back the registration with it (the outbox is transactional). Cleanup deletes are expected once rows pass the retention age.")

    b.row("Delivery versus unique logical events (physical vs logical)")
    b.ts("Physical deliveries vs unique events processed (/s)",
         [(rate("spring_kafka_listener_seconds_count", NSEL + ',name="registration-listener-0"'), "physical deliveries: listener invocations (retries and duplicates included)"),
          (rate("otc_consumer_events_total", NSEL + ',outcome="processed"'), "unique logical events processed"),
          (rate("otc_consumer_events_total", NSEL + ',outcome="duplicate"'), "duplicates absorbed"),
          (f'sum(rate(kafka_topic_partition_current_offset{{topic="events.Registration"}}[{RATE}]))', "physical records produced to events.Registration (broker-side)")],
         unit="ops", w=24,
         desc="Physical delivery counts every record handed to the listener, including redelivery after a failure or a crash. Unique logical events counts each event once. "
              "More physical than unique means redelivery, which the inbox absorbs. Do not read either as 'events per second delivered'.")
    b.ts("Inbox deduplication", [(rate("otc_consumer_events_total", NSEL, "outcome"), "{{outcome}}")], unit="ops", w=12, stack=True,
         desc="duplicate = the inbox insert hit the primary key and the effect was skipped. A duplicate is an absorbed redelivery, not an error.")
    b.ts("Inbox size and effects committed",
         [("max(otc_consumer_inbox_rows{" + NSEL + "})", "inbox rows"),
          (f'sum by (effect) (otc_consumer_effects_committed_total{{{NSEL}}})', "effects committed (cumulative): {{effect}}")], w=12,
         desc="With one projection and one intent per unique event, inbox rows, projection effects and intent effects stay equal; a divergence points to the Lab's unsafe baseline or a reset.")

    b.row("Failures, retries and dead letters (consumer transaction)")
    b.ts("Consumer transaction failures and retries (/s)",
         [(z(rate("otc_consumer_events_total", NSEL + ',outcome="failed"'), N_UP), "failed attempts"),
          (z(rate("otc_consumer_retries_total", NSEL), N_UP), "retries (redelivery of a failed record)"),
          (z(rate("otc_consumer_events_total", NSEL + ',outcome="invalid"'), N_UP), "invalid records")], unit="ops", w=12,
         thresholds=steps((None, GREEN), (0.05, RED)), desc="A failed attempt rolled back the inbox row and the effects together, so a retry starts clean.")
    b.ts("Dead letters (/s)", [(z(rate("otc_consumer_events_total", NSEL + ',outcome="dlt"'), N_UP), "dead-lettered")], unit="ops", w=12,
         thresholds=steps((None, GREEN), (0.0001, RED)), desc="Records published to events.Registration.DLT. Should be 0 outside poison-record experiments.")

    b.row("End-to-end fulfillment latency")
    b.ts("Domain event: occurredAt to effect committed (P50 / P95 / P99)", qtargets("otc_consumer_lag_commit_to_effect_seconds_bucket", NSEL), unit="s", w=24,
         desc="Consumer database commit minus the envelope's occurredAt (the PRODUCER's application clock): a lower bound, skew-sensitive. Includes outbox, WAL, Debezium, Kafka, any backlog wait and processing. Not Kafka lag.")

    b.row("Reconciliation indicators (approximate; same window; read the caveats)")
    b.stat("Committed minus processed (range, approximate)",
           f'({inc("otc_events_outbox_committed_total", CSEL, A_UP)}) - ({inc("otc_consumer_events_total", NSEL + ",outcome=" + chr(34) + "processed" + chr(34), N_UP)})',
           w=6, decimals=0, thresholds=steps((None, BLUE)),
           desc="Outbox events committed minus unique events processed over the SAME range. APPROXIMATE: a lagging or paused consumer, events committed before the range, other event sources "
                "(Lab publishes directly to the consumer) and counter resets all move it. A persistent non-zero value after the backlog drained is the thing to investigate with the Lab verifier.")
    b.ts("Committed vs processed per 5 minutes (approximate)",
         [(f'sum(increase(otc_events_outbox_committed_total{{{CSEL}}}[5m]))', "outbox events committed"),
          (f'sum(increase(otc_consumer_events_total{{{NSEL},outcome="processed"}}[5m]))', "unique events processed"),
          (f'sum(increase(otc_consumer_effects_committed_total{{{NSEL},effect="projection"}}[5m]))', "projection effects committed")], w=18,
         desc="The same 5-minute window for both sides; the processed line trails the committed line by the delivery latency. Labelled approximate: a window edge splits an event between two points.")
    return b.build()


# =============================================================================================
def cdc_cache():
    RG = CSEL + ',method="POST",uri=~"/api/group-events/.*/registrations"'
    RD = CSEL + ',method="GET",uri="/api/group-events/{eventId}"'
    CDC_ALL = f"sum(rate(otc_cdc_records_total{{{CSEL}}}[{RATE}]))"
    APPLIED = f'sum(rate(otc_cdc_records_total{{{CSEL},outcome="applied"}}[{RATE}]))'
    b = Board("otc-cdc-cache-consistency", "10 - CDC Cache Consistency",
              "Cache invalidation driven by Debezium CDC of group_events: revision changes, invalidation throughput and lag, Redis fence "
              "advances, stale rejections, cross-instance invalidation, anti-entropy, Redis failures and write-path regression indicators.",
              ["event-driven", "cache"], [INSTANCE_VAR])
    b.text("How to read this dashboard",
           "In mode CDC (or BOTH) a change of `group_events` becomes a Debezium record; the cache-invalidation consumer advances the Redis fence (monotonic Lua), "
           "removes the L2 entry, publishes on Pub/Sub, and every replica clears its own Caffeine. `otc_cdc_records{op,outcome}`: **applied** = the fence advanced, "
           "**noop** = the fence was already at or above that revision (a duplicate or older delivery, harmless by design), **irrelevant** = an update that did not change "
           "the revision (for example `seats_taken`, one per registration), **tombstone** = ignored. op `r` is a snapshot read (initial snapshot or replay).\n\n"
           "**Cache invalidation latency is a freshness measurement** (database commit to Redis fence or to the consumer); it is NOT ordinary API latency "
           "(a request's own response time, shown only for contrast in the last row). `otc_cache_fence_advanced` counts fences advanced by a cache POPULATION, not by an invalidation; invalidation advances are the CDC *applied* records.\n\n"
           "The write-path regression panels are INDICATORS, not proof: they show whether the registration endpoint or the outbox/trigger work moved, but only the Lab's overhead experiment (E18) measures the cost with a controlled comparison.\n\n" + WINDOW, h=10)

    b.row("Key figures for the SELECTED time range only")
    b.stat("Revision changes applied (range, excl. snapshot reads)", inc("otc_cdc_records_total", CSEL + ',outcome="applied",op!="r"', A_UP), w=4, decimals=0,
           desc="CDC records that advanced the Redis fence for a create, update or delete.")
    b.stat("Duplicate / older (noop, range)", inc("otc_cdc_records_total", CSEL + ',outcome="noop"', A_UP), w=4, decimals=0,
           desc="Records whose revision the fence already covered. Includes snapshot reads replayed over existing fences.")
    b.stat("Irrelevant changes (range)", inc("otc_cdc_records_total", CSEL + ',outcome="irrelevant"', A_UP), w=4, decimals=0,
           desc="Updates with an unchanged revision, skipped by design.")
    b.stat("Stale-version rejections (range)", inc("otc_cache_fence_rejected_total", CSEL, A_UP), w=4, decimals=0,
           desc="Cache populations refused because an older revision arrived after a newer one (reasons: stale_version, superseded, not_owner).")
    b.stat("Commit to fence P95 (range)", hqs(0.95, "otc_cdc_latency_commit_to_fence_seconds_bucket", CSEL, "$__range"), w=4, unit="s", decimals=3,
           desc="95th percentile over the whole selected range of database commit to Redis fence advanced. Replayed records inflate it (a consumer that was stopped and started again reads the records committed meanwhile, which can be tens of seconds old), and the histogram's top bucket is 1 minute, so 1.000 min means 'at least a minute', not a measured value. Use the Lab run's own commit-to-fence figures for an experiment.")
    b.stat("CDC consumers running", z(f"sum(otc_cdc_consumer_running{{{CSEL}}})", A_UP), w=4, decimals=0, thresholds=steps((None, RED), (1, GREEN)),
           desc="Replicas whose CDC listener container is running.")

    b.row("Metadata revision changes and CDC throughput")
    b.ts("Metadata revision changes applied (/s) by operation", [(rate("otc_cdc_records_total", CSEL + ',outcome="applied"', "op"), "{{op}}")], unit="ops", w=12,
         desc="c create, u update with a higher revision, d delete (fence moved past the deleted revision), r snapshot read.")
    b.ts("CDC invalidation throughput by outcome (/s)", [(rate("otc_cdc_records_total", CSEL, "outcome"), "{{outcome}}")], unit="ops", w=12, stack=True,
         desc="Every record the consumer handled. applied is the useful work; the rest is absorbed by design.")
    b.ts("Duplicate, older and irrelevant records (/s)",
         [(rate("otc_cdc_records_total", CSEL + ',outcome="noop"', "op"), "noop (duplicate or older) op={{op}}"),
          (rate("otc_cdc_records_total", CSEL + ',outcome="irrelevant"', "op"), "irrelevant (revision unchanged) op={{op}}"),
          (rate("otc_cdc_records_total", CSEL + ',outcome=~"tombstone|invalid"', "outcome"), "{{outcome}}")], unit="ops", w=12,
         desc="Records that did not move a fence. Duplicates and older revisions are harmless because the fence never goes down.")
    b.ts("Consumer failures, retries and dead letters (/s)",
         [(z(rate("otc_cdc_failures_total", CSEL), A_UP), "failures (all stages)"),
          (rate("otc_cdc_failures_total", CSEL, "stage"), "failure stage={{stage}}"),
          (z(rate("otc_cdc_retries_total", CSEL), A_UP), "retries"),
          (z(rate("otc_cdc_dlt_total", CSEL), A_UP), "dead letters")], unit="ops", w=12, thresholds=steps((None, GREEN), (0.01, RED)),
         desc="Stages: parse, redis, publish, unexpected, dlt. A Redis outage is retried forever with capped backoff (the partition stalls by design).")

    b.row("Cache invalidation lag (freshness; NOT API latency)")
    b.ts("Database commit to Redis fence advanced (P50 / P95 / P99)", qtargets("otc_cdc_latency_commit_to_fence_seconds_bucket", CSEL), unit="s", w=12,
         desc="Time until the invalidation was effective in Redis. After this point a populate from an older revision is rejected.")
    b.ts("Database commit to consumer received (P50 / P95 / P99)", qtargets("otc_cdc_latency_commit_to_received_seconds_bucket", CSEL), unit="s", w=12,
         desc="Debezium plus Kafka transit to this consumer. Commit-to-fence minus this is the consumer's own work.")
    b.ts("Relay-era invalidation lag, commit to applied in each JVM (P50 / P95 / P99)", [(hq(q, "otc_cache_invalidation_lag_seconds_bucket"), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)],
         unit="s", w=12, desc="The existing histogram of dashboard 6 (polling relay and Pub/Sub), for comparison: commit time to a JVM applying the invalidation to its own L1. In CDC mode the commit time travels in the Pub/Sub message.")
    b.ts("CDC record apply time (P50 / P95 / P99)", qtargets("otc_cdc_processing_duration_seconds_bucket", CSEL), unit="s", w=12,
         desc="Time the consumer spends applying one record (Lua, publish). Processing time, not freshness.")

    b.row("Redis fence")
    b.ts("Fence advances (/s): by invalidation vs by cache population",
         [(z(APPLIED, A_UP), "by CDC invalidation (applied records)"),
          (z(rate("otc_cache_fence_advanced_total", CSEL), A_UP), "by cache population (otc_cache_fence_advanced)"),
          (z(rate("otc_cache_fence_accepted_total", CSEL), A_UP), "populations accepted")], unit="ops", w=12,
         desc="Two different ways a fence moves. otc_cache_fence_advanced is the population path (a rebuilt entry carried a higher revision), not an invalidation.")
    b.ts("Stale-version rejections by reason (/s)", [(z(rate("otc_cache_fence_rejected_total", CSEL), A_UP), "all reasons"),
                                                     (rate("otc_cache_fence_rejected_total", CSEL, "reason"), "{{reason}}")], unit="ops", w=12,
         desc="stale_version: an older rebuild result arrived after a newer revision; superseded: Redis already holds a newer entry; not_owner: lock lease lost. Rejections are the fence doing its job.")
    b.ts("Fence recoveries (/s)", [(z(rate("otc_cache_fence_recovery_total", CSEL), A_UP), "fence re-initialised from PostgreSQL")], unit="ops", w=12,
         desc="A missing fence (Redis restart or eviction) is rebuilt from the database revision, never trusted.")
    b.ts("Metadata origin loads (/s)", [(rate("otc_cache_origin_loads_total", CSEL, "resource"), "{{resource}}")], unit="ops", w=12,
         desc="Statements the cache sent to PostgreSQL. After an invalidation the next read of that event is one origin load (event_detail) plus a fence check (event_revision).")

    b.row("Cross-instance invalidation (Caffeine L1) and anti-entropy")
    b.ts("Invalidations processed by source (/s)", [(rate("otc_cache_invalidation_processed_total", CSEL, "source"), "{{source}}")], unit="ops", w=12,
         desc="cdc = applied by the consuming instance; pubsub = received from another instance; relay = polling outbox relay; reconcile = removed by the anti-entropy sweep (a missed message was healed).")
    b.ts("Anti-entropy reconciliation and invalidation failures (/s)",
         [(z(rate("otc_cache_invalidation_processed_total", CSEL + ',source="reconcile"'), A_UP), "reconcile removals (healed misses)"),
          (rate("otc_cache_invalidation_failed_total", CSEL, "stage"), "invalidation failures: {{stage}}")], unit="ops", w=12,
         desc="Reconcile removals mean a Pub/Sub message was missed and healed within seconds; they should be rare.")
    b.ts("Redis failures (/s)",
         [(rate("otc_cache_redis_errors_total", CSEL, "op"), "read-cache Redis errors: {{op}}"),
          (z(rate("otc_cdc_failures_total", CSEL + ',stage="redis"'), A_UP), "CDC consumer Redis failures"),
          (rate("otc_cache_fallback_origin_total", CSEL, "reason"), "fallback origin loads: {{reason}}")], unit="ops", w=12,
         thresholds=steps((None, GREEN), (0.01, RED)), desc="Redis trouble seen by the cache and by the CDC consumer; reads fall back to PostgreSQL within a bounded budget.")

    b.row("Invalidation amplification")
    b.ts("CDC records per applied invalidation", [(f"{CDC_ALL} / ({APPLIED} > 0)", "records / applied")], w=8,
         desc="How many Kafka records the consumer reads for each one that moves a fence. High because every registration (a seats_taken update) is captured and then dropped as irrelevant (REPLICA IDENTITY FULL).")
    b.ts("Irrelevant share of CDC records (%)", [(f'100 * sum(rate(otc_cdc_records_total{{{CSEL},outcome="irrelevant"}}[{RATE}])) / ({CDC_ALL} > 0)', "irrelevant %")],
         unit="percent", w=8, minimum=0, maximum=100, desc="Share of records that carried no revision change.")
    b.ts("Pub/Sub deliveries per CDC apply", [(f'sum(rate(otc_cache_invalidation_processed_total{{{CSEL},source="pubsub"}}[{RATE}])) / (sum(rate(otc_cache_invalidation_processed_total{{{CSEL},source="cdc"}}[{RATE}])) > 0)', "pubsub / cdc")],
         w=8, desc="Fan-out of one applied invalidation to the other instances' Caffeine; with one consuming instance per record it tends to the number of replicas.")

    b.row("Registration write-path regression indicators (indicators, NOT proof; E18 measures the overhead)")
    b.ts("Registration endpoint latency (P50 / P95 / P99)", qtargets("http_server_requests_seconds_bucket", RG), unit="s", w=12,
         no_value="No registration requests in this window",
         desc="POST /api/group-events/{id}/registrations as seen by Spring MVC. An INDICATOR: compare windows with the domain outbox and CDC on and off; load, Redis and PostgreSQL all move it.")
    b.ts("Registration requests/s", [(f'sum(rate(http_server_requests_seconds_count{{{RG}}}[{RATE}]))', "registration POST /s")], unit="reqps", w=12,
         desc="Read it next to the latency panel: latency only compares between equal request rates.")
    b.ts("Domain outbox commits and insert failures (/s)",
         [(z(rate("otc_events_outbox_committed_total", CSEL), A_UP), "outbox rows committed"),
          (z(rate("otc_events_outbox_insert_failures_total", CSEL), A_UP), "outbox insert failures")], unit="ops", w=12,
         desc="Extra insert in each registration transaction. A failure rolls the registration back.")
    b.ts("Database-wide cost indicators: WAL bytes/s and commits/s",
         [(f"sum(rate(pg_cdc_wal_lsn_bytes[{RATE}]))", "WAL bytes/s"),
          (f'sum(rate(pg_stat_database_xact_commit{{datname="activity_db"}}[{RATE}]))', "activity_db commits/s")], w=12,
         desc="Different units on one axis (bytes/s and transactions/s). Logical decoding, the outbox row and the trigger raise WAL volume per registration; compare only equal workloads.")
    b.ts("CDC records per confirmed registration (approx)",
         [(f'sum(rate(otc_cdc_records_total{{{CSEL},op="u",outcome="irrelevant"}}[{RATE}])) / (sum(rate(groupevent_fulfillment_total{{result="confirmed"}}[{RATE}])) > 0)', "irrelevant updates / confirmed")], w=12,
         no_value="No registrations were confirmed in this window",
         desc="Roughly one seats_taken update per confirmed registration reaches the consumer and is dropped. A ratio far from 1 means other updates or a lag between the two counters.")
    b.ts("Event detail GET latency (ordinary API latency, for contrast)", qtargets("http_server_requests_seconds_bucket", RD), unit="s", w=12,
         desc="An ordinary request's response time. Unrelated to how fast an invalidation propagates: a fast API says nothing about freshness, and a slow invalidation does not slow a cached read.")
    return b.build()


BOARDS = [("07-kafka-event-pipeline.json", kafka_pipeline), ("08-debezium-cdc-wal.json", cdc_wal),
          ("09-outbox-inbox-reliability.json", outbox_inbox), ("10-cdc-cache-consistency.json", cdc_cache)]
