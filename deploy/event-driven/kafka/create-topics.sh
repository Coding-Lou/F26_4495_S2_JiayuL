#!/usr/bin/env bash
# Creates the event-driven lab's topics. Idempotent: --if-not-exists leaves existing topics (and their
# data) untouched, so running it again never changes partitions or deletes anything. The one exception is the
# CONFIG (not the data) of the CDC topic otc.public.group_events, which is altered in place on every run.
# Runs inside the apache/kafka image (compose service kafka-init); BOOTSTRAP_SERVERS comes from the environment.
set -euo pipefail

BS="${BOOTSTRAP_SERVERS:-kafka:9092}"
TOPICS=/opt/kafka/bin/kafka-topics.sh

DAY=86400000
WEEK=604800000
SEG=16777216      # 16 MiB segments: small enough that retention actually deletes data in a lab

# create <name> <partitions> <config,config,...>
create() {
  local name="$1" partitions="$2" configs="$3"
  local args=(--bootstrap-server "$BS" --create --if-not-exists --topic "$name"
              --partitions "$partitions" --replication-factor 1)
  local IFS=','
  for c in $configs; do args+=(--config "$c"); done
  "$TOPICS" "${args[@]}"
}

# Kafka Connect internal topics (compacted; created here so their partition counts are explicit).
create connect-configs 1 "cleanup.policy=compact"
create connect-offsets 3 "cleanup.policy=compact"
create connect-status  1 "cleanup.policy=compact"

# Pipeline A: raw change records of group_events (keyed by the row id; the cache needs the latest only).
# cleanup.policy=compact,delete: one record per key is enough for cache invalidation, so after a LONG consumer
# outage the gap is bounded by compaction (the latest record of every key survives) instead of data silently
# aging out; records older than retention.ms (7 days) are still deleted. kafka-topics would split the value
# on its comma, so these two configs are applied with kafka-configs, which also works for an EXISTING topic
# (--alter changes configs only; the topic and its data are never deleted or recreated).
CDC_TOPIC=otc.public.group_events
create "$CDC_TOPIC" 3 "segment.bytes=${SEG}"
/opt/kafka/bin/kafka-configs.sh --bootstrap-server "$BS" --alter --entity-type topics --entity-name "$CDC_TOPIC" \
  --add-config "cleanup.policy=[compact,delete],retention.ms=${WEEK}"
create otc.public.group_events.DLT 1 "retention.ms=${WEEK},segment.bytes=${SEG}"

# Pipeline B: domain events (Outbox Event Router routes by aggregatetype to events.<aggregatetype>).
create events.Registration     3 "retention.ms=${WEEK},segment.bytes=${SEG}"
create events.Registration.DLT 1 "retention.ms=${WEEK},segment.bytes=${SEG}"

# Lab topics for the experiments (direct publish versus outbox), short retention.
create events.LabDirect 3 "retention.ms=${DAY},segment.bytes=${SEG}"
create events.LabOutbox 3 "retention.ms=${DAY},segment.bytes=${SEG}"

# Debezium heartbeats (one per connector topic.prefix): tiny, short-lived.
create __debezium-heartbeat.otc   1 "retention.ms=3600000,segment.bytes=${SEG}"
create __debezium-heartbeat.otcob 1 "retention.ms=3600000,segment.bytes=${SEG}"

echo "Topics:"
"$TOPICS" --bootstrap-server "$BS" --list | grep -v '^__consumer_offsets$' | sort
