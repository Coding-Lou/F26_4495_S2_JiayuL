// Allowlisted access to the Kafka CLI tools inside the project's `kafka` container (docker exec, NO shell).
// Every argument is validated against a fixed table before a process is started; the argument vector is passed
// to docker as an array, so nothing is ever interpreted by a shell. The lab can:
//   - read end offsets of a topic                      (kafka-get-offsets.sh)
//   - read records of an allowlisted topic             (kafka-console-consumer.sh, own throw-away consumer, no group)
//   - describe an allowlisted consumer group           (kafka-consumer-groups.sh --describe)
//   - produce SYNTHETIC records to four topics only    (kafka-console-producer.sh)
// Nothing else: no topic creation or deletion, no offset reset, no config change.
import { exec } from "../env.js";

export const READ_TOPICS = Object.freeze(["otc.public.group_events", "otc.public.group_events.DLT", "events.Registration", "events.Registration.DLT", "events.LabDirect", "events.LabOutbox"]);
export const PRODUCE_TOPICS = Object.freeze(["otc.public.group_events", "events.Registration", "events.LabDirect", "events.LabOutbox"]);
export const GROUPS = Object.freeze(["cache-invalidation", "notification-service"]);
export const TOOLS = Object.freeze({
  offsets: "/opt/kafka/bin/kafka-get-offsets.sh",
  consumer: "/opt/kafka/bin/kafka-console-consumer.sh",
  groups: "/opt/kafka/bin/kafka-consumer-groups.sh",
  producer: "/opt/kafka/bin/kafka-console-producer.sh",
});
const BOOTSTRAP = "kafka:9092";
const JVM_ENV = ["-e", "KAFKA_HEAP_OPTS=-Xmx64m -Xms16m", "-e", "KAFKA_JVM_PERFORMANCE_OPTS=-XX:+UseSerialGC -XX:TieredStopAtLevel=1"];
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;
const KEY_RE = /^[A-Za-z0-9._:{}",@ -]{1,200}$/;
const MAX_VALUE = 8192;

const fail = (m) => { throw new Error(`kafka allowlist: ${m}`); };

// ------------------------------------------------------------------------------------------ validation

export function validTopic(topic, list = READ_TOPICS) { if (!list.includes(topic)) fail(`topic not allowed: ${String(topic).slice(0, 60)}`); return topic; }
export function validGroup(g) { if (!GROUPS.includes(g)) fail(`group not allowed: ${String(g).slice(0, 60)}`); return g; }
export function validInt(v, min, max, name) { if (!Number.isInteger(v) || v < min || v > max) fail(`${name} must be an integer in [${min}, ${max}]`); return v; }

/** The argument vector (after the tool path) of a read of one partition. Pure; tested. */
export function consumerArgs({ topic, partition, offset, max, timeoutMs }) {
  validTopic(topic); validInt(partition, 0, 63, "partition"); validInt(offset, 0, Number.MAX_SAFE_INTEGER, "offset");
  validInt(max, 1, 5000, "max"); validInt(timeoutMs, 1000, 120_000, "timeoutMs");
  return ["--bootstrap-server", BOOTSTRAP, "--topic", topic, "--partition", String(partition), "--offset", String(offset), "--max-messages", String(max), "--timeout-ms", String(timeoutMs),
    "--formatter-property", "print.timestamp=true", "--formatter-property", "print.partition=true", "--formatter-property", "print.offset=true", "--formatter-property", "print.headers=true", "--formatter-property", "print.key=true"];
}
export function offsetsArgs(topic) { validTopic(topic); return ["--bootstrap-server", BOOTSTRAP, "--topic", topic]; }
export function groupArgs(group) { validGroup(group); return ["--bootstrap-server", BOOTSTRAP, "--describe", "--group", group]; }
export function producerArgs(topic) {
  validTopic(topic, PRODUCE_TOPICS);
  return ["--bootstrap-server", BOOTSTRAP, "--topic", topic, "--producer-property", "linger.ms=0", "--producer-property", "acks=all",
    "--property", "parse.key=true", "--property", "key.separator=\t", "--property", "parse.headers=true", "--property", "headers.delimiter=\t", "--property", "headers.separator=,", "--property", "headers.key.separator=:"];
}
/** One stdin line of the producer: `x-lab-synthetic:true<TAB>key<TAB>value`. Key and value are validated; the line has no newline. */
export function producerLine(key, value) {
  if (typeof key !== "string" || !KEY_RE.test(key)) fail("record key has characters outside the allowed set");
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_VALUE || /[\t\r\n]/.test(value)) fail("record value must be single-line text of at most 8192 characters");
  try { JSON.parse(value); } catch { fail("record value must be valid JSON"); }
  return `x-lab-synthetic:true\t${key}\t${value}\n`;
}

// ------------------------------------------------------------------------------------------ pure parsers

/** `topic:partition:offset` lines of kafka-get-offsets.sh -> { partition: offset }. */
export function parseOffsets(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z0-9._-]+):(\d+):(\d+)$/);
    if (m) out[Number(m[2])] = Number(m[3]);
  }
  return out;
}

/** Lines of kafka-console-consumer.sh with timestamp, partition, offset, headers, key, value separated by tabs. */
export function parseRecords(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^(CreateTime|LogAppendTime|NoTimestampType):?(-?\d*)\tPartition:(\d+)\tOffset:(\d+)\t(.*)$/);
    if (!m) continue;
    const parts = m[5].split("\t");
    if (parts.length < 3) continue;
    const value = parts.slice(2).join("\t");
    const headers = {};
    if (parts[0] !== "NO_HEADERS") for (const h of parts[0].split(/,(?=[A-Za-z_][A-Za-z0-9_.-]*:)/)) { const i = h.indexOf(":"); if (i > 0) headers[h.slice(0, i)] = h.slice(i + 1); }
    let json = null; try { json = JSON.parse(value); } catch { /* not json */ }
    out.push({ timestampType: m[1], timestamp: m[2] === "" ? null : Number(m[2]), partition: Number(m[3]), offset: Number(m[4]), headers, key: parts[1], value, json });
  }
  return out;
}

/** Table of kafka-consumer-groups.sh --describe -> rows { topic, partition, current, logEnd, lag }. */
export function parseGroup(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6 || !/^\d+$/.test(f[2])) continue;
    const num = (s) => (/^\d+$/.test(s) ? Number(s) : null);
    rows.push({ group: f[0], topic: f[1], partition: Number(f[2]), current: num(f[3]), logEnd: num(f[4]), lag: num(f[5]), consumerId: f[6] ?? null });
  }
  return rows;
}

// Kafka's DefaultPartitioner: toPositive(murmur2(keyBytes)) % numPartitions (key given as bytes).
export function murmur2(data) {
  const seed = 0x9747b28c, m = 0x5bd1e995, r = 24;
  let h = (seed ^ data.length) | 0;
  const len4 = data.length >> 2;
  for (let i = 0; i < len4; i++) {
    const i4 = i * 4;
    let k = (data[i4] & 0xff) | ((data[i4 + 1] & 0xff) << 8) | ((data[i4 + 2] & 0xff) << 16) | ((data[i4 + 3] & 0xff) << 24);
    k = Math.imul(k, m); k ^= k >>> r; k = Math.imul(k, m);
    h = Math.imul(h, m); h ^= k;
  }
  const rem = data.length & 3, base = data.length & ~3;
  if (rem === 3) h ^= (data[base + 2] & 0xff) << 16;
  if (rem >= 2) h ^= (data[base + 1] & 0xff) << 8;
  if (rem >= 1) { h ^= data[base] & 0xff; h = Math.imul(h, m); }
  h ^= h >>> 13; h = Math.imul(h, m); h ^= h >>> 15;
  return h | 0;
}
export const partitionFor = (key, partitions) => ((murmur2(Buffer.from(key, "utf8")) & 0x7fffffff) % partitions);

// ------------------------------------------------------------------------------------------ the client

export function makeKafka(cfg) {
  let containerMemo = null;
  let chain = Promise.resolve();
  const serialise = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  async function container() {
    if (containerMemo) return containerMemo;
    const r = await exec("docker", ["ps", "--filter", `label=com.docker.compose.project=${cfg.composeProject}`, "--filter", "label=com.docker.compose.service=kafka", "--format", "{{.Names}}"], { timeoutMs: 180_000 });
    const name = r.stdout.trim().split("\n")[0];
    if (r.code !== 0 || !CONTAINER_RE.test(name ?? "")) throw new Error("the kafka container was not found (is scripts/events-up.sh running?)");
    containerMemo = name;
    return name;
  }
  // Read-only tools run in a JVM inside the broker container and can fail once under host load (docker exec refused or
  // timed out). They are retried a few times; a producer is NEVER retried (a repeated send could duplicate records).
  async function readRetry(fn, attempts = 3, pauseMs = 4000) {
    let last;
    for (let i = 1; i <= attempts; i++) {
      try { return await fn(); } catch (err) { last = err; if (i < attempts) await new Promise((r) => setTimeout(r, pauseMs)); }
    }
    throw last;
  }
  async function run(tool, args, { input, timeoutMs = 300_000 } = {}) {
    if (!Object.values(TOOLS).includes(tool)) fail("tool not allowed");
    const c = await container();
    return exec("docker", ["exec", ...(input !== undefined ? ["-i"] : []), ...JVM_ENV, c, tool, ...args], { input, timeoutMs });
  }

  return {
    available: async () => { try { await container(); return true; } catch { return false; } },

    /** End offsets of every partition: { 0: n, 1: n, 2: n }. */
    endOffsets: (topic) => serialise(() => readRetry(async () => {
      const r = await run(TOOLS.offsets, offsetsArgs(topic), { timeoutMs: 120_000 });
      const o = parseOffsets(r.stdout);
      if (r.code !== 0 || !Object.keys(o).length) throw new Error(`end offsets of ${topic} could not be read (3 attempts)`);
      return o;
    })),

    /** Records of ONE partition from `offset`, at most `max`, waiting at most `timeoutMs` for the last one. */
    readPartition: (topic, partition, offset, { max = 500, timeoutMs = 8000 } = {}) => serialise(() => readRetry(async () => {
      const r = await run(TOOLS.consumer, consumerArgs({ topic, partition, offset, max, timeoutMs }), { timeoutMs: timeoutMs + 120_000 });
      if (r.timedOut) throw new Error(`reading ${topic}/${partition} timed out (3 attempts)`);
      return parseRecords(r.stdout);
    })),

    /** Records of the given partitions from the given start offsets { partition: offset } (sequential JVM runs). */
    async readFrom(topic, starts, opts = {}) {
      const all = [];
      for (const [p, o] of Object.entries(starts)) all.push(...await this.readPartition(topic, Number(p), o, opts));
      return all;
    },

    /** All records between two end-offset maps ({p: start} .. {p: end}), partition by partition, stopping as soon as `end - start` records were read. */
    async readRange(topic, starts, ends, { timeoutMs = 15_000, partitions } = {}) {
      const all = [];
      for (const [p, start] of Object.entries(starts)) {
        if (partitions && !partitions.includes(Number(p))) continue;
        const end = ends[p] ?? start;
        if (end <= start) continue;
        all.push(...await this.readPartition(topic, Number(p), start, { max: Math.min(5000, end - start), timeoutMs }));
      }
      return all;
    },

    describeGroup: (group) => serialise(() => readRetry(async () => {
      const r = await run(TOOLS.groups, groupArgs(group), { timeoutMs: 120_000 });
      if (r.code !== 0) throw new Error(`describing group ${group} failed`);
      return { rows: parseGroup(r.stdout), ok: true };
    }, 2, 3000)),

    /** Produces SYNTHETIC records (header x-lab-synthetic:true is always added). records = [{ key, value }], value a JSON string. */
    produce: (topic, records) => serialise(async () => {
      const args = producerArgs(topic);
      const input = records.map((r) => producerLine(r.key, r.value)).join("");
      const res = await run(TOOLS.producer, args, { input, timeoutMs: 400_000 });
      if (res.code !== 0) throw new Error(`producing to ${topic} failed: ${res.stderr.split("\n")[0].slice(0, 160)}`);
      return { topic, count: records.length };
    }),
  };
}

