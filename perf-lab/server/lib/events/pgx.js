// Read-only SQL for the event-driven experiments through the SELECT-only role perf_ro (never the superuser), against
// activity_db and notification_db. FIXED QUERY TEMPLATES ONLY: callers pass identifiers (validated UUIDs or slot
// names from a list), never SQL text. One long-lived `docker exec -i ... psql` per database keeps a query cheap on a
// loaded laptop; the session itself is read-only (PGOPTIONS default_transaction_read_only=on and the role).
import { spawn } from "node:child_process";
import { exec, assertUuid } from "../env.js";

const SEP = "@@perf-lab-end@@";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;
export const DATABASES = Object.freeze(["activity_db", "notification_db"]);
export const SLOTS = Object.freeze(["dbz_cache_slot", "dbz_outbox_slot"]);
const slot = (s) => { if (!SLOTS.includes(s)) throw new Error("pgx allowlist: slot not allowed"); return s; };
const uuids = (ids) => { if (!Array.isArray(ids) || ids.length < 1 || ids.length > 1000) throw new Error("pgx: 1..1000 ids expected"); return ids.map((i) => `'${assertUuid(i)}'`).join(","); };
const VARIANTS = Object.freeze(["DUAL_WRITE", "OUTBOX"]);
const variantOf = (v) => { if (!VARIANTS.includes(v)) throw new Error("pgx allowlist: variant not allowed"); return v; };
const AGGREGATE_TYPES = Object.freeze(["LabOutbox", "Registration"]);
const aggregateTypeOf = (v) => { if (!AGGREGATE_TYPES.includes(v)) throw new Error("pgx allowlist: aggregate type not allowed"); return v; };
const TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;
const timestampText = (t) => { if (typeof t !== "string" || !TS_RE.test(t)) throw new Error("pgx: timestamp not valid"); return t; };
const ms = (c) => `(extract(epoch from ${c})*1000)::bigint`;

/** The query templates: name -> { db, sql(args) }. The only SQL this module can run. */
export const QUERIES = Object.freeze({
  groupEvent: { db: "activity_db", sql: ({ id }) => `select revision, status, seats_taken, capacity, title from group_events where id='${assertUuid(id)}'` },
  registrationCounts: { db: "activity_db", sql: ({ id }) => `select count(*) filter (where status='CONFIRMED'), count(*) filter (where status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')), count(*) filter (where status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')) - count(distinct participant_subject) filter (where status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')) from event_registrations where event_id='${assertUuid(id)}'` },
  outboxByGroupEvent: { db: "activity_db", sql: ({ id }) => `select id, type, aggregateid, aggregate_version, ${ms("created_at")} from registration_domain_outbox where aggregatetype='Registration' and payload->'payload'->>'groupEventId'='${assertUuid(id)}' order by created_at, id` },
  outboxByAggregate: { db: "activity_db", sql: ({ aggregateId }) => `select count(*) from registration_domain_outbox where aggregateid='${assertUuid(aggregateId)}'` },
  outboxStats: { db: "activity_db", sql: () => `select count(*), coalesce(extract(epoch from (now()-min(created_at))),0) from registration_domain_outbox` },
  cacheOutboxByEvent: { db: "activity_db", sql: ({ id }) => `select count(*), coalesce(max(revision),0) from cache_invalidation_outbox where resource_id='${assertUuid(id)}'` },
  slotState: { db: "activity_db", sql: ({ name }) => `select active, wal_status, pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)::bigint, pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint from pg_replication_slots where slot_name='${slot(name)}'` },
  currentLsn: { db: "activity_db", sql: () => "select pg_current_wal_lsn()::text" },
  inboxByGroupEvent: { db: "notification_db", sql: ({ id }) => `select i.event_id, ${ms("i.received_at")}, coalesce(${ms("i.processed_at")},0) from inbox_events i join notification_intents n on n.source_event_id=i.event_id where n.group_event_id='${assertUuid(id)}' order by i.received_at, i.event_id` },
  intentsByGroupEvent: { db: "notification_db", sql: ({ id }) => `select count(*), count(distinct source_event_id) from notification_intents where group_event_id='${assertUuid(id)}'` },
  projectionByGroupEvent: { db: "notification_db", sql: ({ id }) => `select registration_id, status, aggregate_version from registration_projection where group_event_id='${assertUuid(id)}' order by registration_id` },
  inboxByEventIds: { db: "notification_db", sql: ({ ids }) => `select count(*), count(distinct event_id) from inbox_events where event_id in (${uuids(ids)})` },
  intentByEventId: { db: "notification_db", sql: ({ id }) => `select source_event_id, group_event_id, intent_type from notification_intents where source_event_id='${assertUuid(id)}'` },
  effectsByEventIds: { db: "notification_db", sql: ({ ids }) => `select (select count(*) from notification_intents where source_event_id in (${uuids(ids)})), (select count(distinct source_event_id) from notification_intents where source_event_id in (${uuids(ids)})), (select count(*) from registration_projection where group_event_id in (select group_event_id from notification_intents where source_event_id in (${uuids(ids)})))` },
  inboxTimesByEventIds: { db: "notification_db", sql: ({ ids }) => `select count(*), count(distinct event_id), coalesce(min(${ms("received_at")}),0), coalesce(max(${ms("processed_at")}),0) from inbox_events where event_id in (${uuids(ids)})` },
  e14Baseline: { db: "activity_db", sql: () => "select coalesce(max(created_at)::text,'1970-01-01 00:00:00+00') from perflab_e14_business" },
  e14Rows: { db: "activity_db", sql: ({ variant, since }) => `select id from perflab_e14_business where variant='${variantOf(variant)}' and created_at > '${timestampText(since)}'::timestamptz order by created_at, id` },
  outboxByAggregateIds: { db: "activity_db", sql: ({ ids, aggregateType }) => `select aggregateid, id from registration_domain_outbox where aggregatetype='${aggregateTypeOf(aggregateType)}' and aggregateid in (${uuids(ids)})` },
  cacheOutboxUnpublished: { db: "activity_db", sql: () => "select count(*) filter (where published_at is null), count(*) from cache_invalidation_outbox" },
  cacheOutboxTable: { db: "activity_db", sql: () => "select t.seq_scan, coalesce(t.idx_scan,0), t.n_tup_ins, t.n_tup_upd, t.n_tup_del, coalesce((select sum(idx_scan) from pg_stat_user_indexes i where i.relid = t.relid),0), (extract(epoch from now())*1000)::bigint from pg_stat_user_tables t where t.relname='cache_invalidation_outbox'" },
  dbStats: { db: "activity_db", sql: () => "select xact_commit, xact_rollback, tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted, (extract(epoch from now())*1000)::bigint from pg_stat_database where datname='activity_db'" },
  walStat: { db: "activity_db", sql: () => "select wal_records, wal_fpi, wal_bytes::bigint, pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::bigint, (extract(epoch from now())*1000)::bigint from pg_stat_wal" },
  tableOids: { db: "activity_db", sql: () => "select (select relreplident::text from pg_class where oid='public.group_events'::regclass), (select count(*) from pg_trigger where tgrelid='public.group_events'::regclass and not tgisinternal and tgenabled='O'), (select to_regnamespace('perflab_e18') is not null)" },
  groupEventsMany: { db: "activity_db", sql: ({ ids }) => `select id, revision, seats_taken, status from group_events where id in (${uuids(ids)})` },
  regCountsMany: { db: "activity_db", sql: ({ ids }) => `select count(*) filter (where status='CONFIRMED'), count(*) filter (where status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')) - count(distinct (event_id, participant_subject)) filter (where status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')), count(*) filter (where status in ('PENDING','WAITLISTED','REVIEW')), count(*) filter (where status='FAILED') from event_registrations where event_id in (${uuids(ids)})` },
  outboxByGroupEvents: { db: "activity_db", sql: ({ ids }) => `select id, ${ms("created_at")} from registration_domain_outbox where aggregatetype='Registration' and payload->'payload'->>'groupEventId' in (${uuids(ids)})` },
  cacheOutboxByEvents: { db: "activity_db", sql: ({ ids }) => `select count(*), coalesce(max(revision),0) from cache_invalidation_outbox where resource_id in (${uuids(ids)})` },
  inboxRowsByEventIds: { db: "notification_db", sql: ({ ids }) => `select event_id, ${ms("received_at")}, coalesce(${ms("processed_at")},0) from inbox_events where event_id in (${uuids(ids)})` },
  intentGroupEvents: { db: "notification_db", sql: ({ ids }) => `select distinct group_event_id from notification_intents where source_event_id in (${uuids(ids)})` },
  projectionCountByGroups: { db: "notification_db", sql: ({ ids }) => `select count(*) from registration_projection where group_event_id in (${uuids(ids)})` },
  tableCounts: { db: "notification_db", sql: () => "select (select count(*) from inbox_events), (select count(*) from registration_projection), (select count(*) from notification_intents)" },
});

/** Builds the SQL of a template (throws for an unknown name or an invalid argument). Pure; tested. */
export function buildSql(name, args = {}) {
  if (!Object.hasOwn(QUERIES, name)) throw new Error("pgx allowlist: unknown query");
  return QUERIES[name].sql(args);
}

/** True for the messages psql prints when the server restarted or dropped the session (the read-only query can simply be repeated). Pure; tested. */
export const isConnectionLoss = (msg) => /terminating connection|server closed the connection|psql session ended|connection to server|could not connect|is in recovery mode|not yet accepting connections|the database system is (starting up|shutting down)/i.test(String(msg ?? ""));

export const chunk = (arr, size) => { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; };

export function makePgx(cfg) {
  let containerMemo = null;
  const sessions = new Map();

  async function container() {
    if (containerMemo) return containerMemo;
    const r = await exec("docker", ["ps", "--filter", `label=com.docker.compose.project=${cfg.composeProject}`, "--filter", "label=com.docker.compose.service=postgres", "--format", "{{.Names}}"], { timeoutMs: 180_000 });
    const n = r.stdout.trim().split("\n")[0];
    if (r.code !== 0 || !NAME_RE.test(n ?? "")) throw new Error("the postgres container was not found");
    containerMemo = n;
    return n;
  }

  async function openSession(db) {
    if (!DATABASES.includes(db)) throw new Error("pgx allowlist: database not allowed");
    const c = await container();
    const child = spawn("docker", ["exec", "-i", "-e", "PGOPTIONS=-c default_transaction_read_only=on", c, "psql", "-U", "perf_ro", "-d", db, "-At", "-F", "|", "-q"], { stdio: ["pipe", "pipe", "pipe"] });
    const s = { child, buf: "", err: "", waiting: null, dead: false, queue: Promise.resolve() };
    child.stdout.on("data", (d) => {
      s.buf += d;
      const i = s.buf.indexOf(SEP);
      if (i >= 0 && s.waiting) { const out = s.buf.slice(0, i); s.buf = s.buf.slice(i + SEP.length).replace(/^\r?\n/, ""); const w = s.waiting; s.waiting = null; w.resolve(out); }
    });
    child.stderr.on("data", (d) => { s.err += d; });
    child.on("close", () => { s.dead = true; if (s.waiting) { s.waiting.reject(new Error("psql session ended")); s.waiting = null; } sessions.delete(db); });
    child.on("error", () => { s.dead = true; });
    child.stdin.on("error", () => {});
    sessions.set(db, s);
    return s;
  }

  // A PostgreSQL crash recovery (observed twice on this host under load) ends the long-lived read-only session. The query is
  // a SELECT, so it is repeated on a fresh session, up to three attempts, 4 s apart, and only for connection-loss messages.
  async function run(db, sql, timeoutMs = 180_000) {
    for (let attempt = 1; ; attempt++) {
      try { return await runOnce(db, sql, timeoutMs); }
      catch (err) {
        if (attempt >= 3 || !isConnectionLoss(err.message)) throw err;
        const dead = sessions.get(db); if (dead) { try { dead.child.kill("SIGTERM"); } catch { /* gone */ } sessions.delete(db); }
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  async function runOnce(db, sql, timeoutMs) {
    let s = sessions.get(db);
    if (!s || s.dead) s = await openSession(db);
    const job = s.queue.then(() => new Promise((resolve, reject) => {
      s.err = "";
      const timer = setTimeout(() => { s.waiting = null; s.child.kill("SIGKILL"); reject(new Error("psql query timed out")); }, timeoutMs);
      s.waiting = { resolve: (o) => { clearTimeout(timer); resolve(o); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      s.child.stdin.write(`${sql};\n\\echo ${SEP}\n`);
    }));
    s.queue = job.catch(() => {});
    const out = await job;
    if (s.err.trim()) throw new Error(`psql: ${s.err.split("\n")[0].slice(0, 160)}`);
    return out.trim().split("\n").filter(Boolean).map((l) => l.split("|"));
  }

  const q = (name, args, timeoutMs) => run(QUERIES[name].db, buildSql(name, args), timeoutMs);
  const n = (v) => (v === undefined || v === "" || v === null ? null : Number(v));

  return {
    run: q,
    close() { for (const s of sessions.values()) { try { s.child.stdin.end(); s.child.kill("SIGTERM"); } catch { /* gone */ } } sessions.clear(); },
    async groupEvent(id) { const r = (await q("groupEvent", { id }))[0]; return r ? { revision: n(r[0]), status: r[1], seatsTaken: n(r[2]), capacity: n(r[3]), title: r[4] } : null; },
    async registrationCounts(id) { const r = (await q("registrationCounts", { id }))[0] ?? []; return { confirmed: n(r[0]) ?? 0, active: n(r[1]) ?? 0, duplicateActive: n(r[2]) ?? 0 }; },
    async outboxByGroupEvent(id) { return (await q("outboxByGroupEvent", { id })).map((r) => ({ id: r[0], type: r[1], aggregateId: r[2], aggregateVersion: n(r[3]), createdAtMs: n(r[4]) })); },
    async outboxCountForAggregate(aggregateId) { return n((await q("outboxByAggregate", { aggregateId }))[0]?.[0]) ?? 0; },
    async outboxStats() { const r = (await q("outboxStats"))[0]; return r ? { rows: n(r[0]), oldestAgeSeconds: n(r[1]) } : null; },
    async slot(name, timeoutMs) { const r = (await q("slotState", { name }, timeoutMs))[0]; return r ? { active: r[0] === "t", walStatus: r[1], lagBytes: n(r[2]), retainedBytes: n(r[3]) } : null; },
    async currentLsn(timeoutMs) { return (await q("currentLsn", {}, timeoutMs))[0]?.[0] ?? null; },
    async inboxByGroupEvent(id) { return (await q("inboxByGroupEvent", { id })).map((r) => ({ eventId: r[0], receivedAtMs: n(r[1]), processedAtMs: n(r[2]) || null })); },
    async intentsByGroupEvent(id) { const r = (await q("intentsByGroupEvent", { id }))[0] ?? []; return { rows: n(r[0]) ?? 0, distinct: n(r[1]) ?? 0 }; },
    async projectionByGroupEvent(id) { return (await q("projectionByGroupEvent", { id })).map((r) => ({ registrationId: r[0], status: r[1], aggregateVersion: n(r[2]) })); },
    async intentByEventId(id) { const r = (await q("intentByEventId", { id }))[0]; return r ? { eventId: r[0], groupEventId: r[1], type: r[2] } : null; },
    async inboxByEventIds(ids) { const r = (await q("inboxByEventIds", { ids }))[0] ?? []; return { rows: n(r[0]) ?? 0, distinct: n(r[1]) ?? 0 }; },
    async effectsByEventIds(ids) { const r = (await q("effectsByEventIds", { ids }))[0] ?? []; return { intents: n(r[0]) ?? 0, distinctIntents: n(r[1]) ?? 0, projections: n(r[2]) ?? 0 }; },
    async tableCounts() { const r = (await q("tableCounts"))[0] ?? []; return { inboxRows: n(r[0]), projectionRows: n(r[1]), intents: n(r[2]) }; },
    /** Count, distinct ids, first received_at and last processed_at (ms, database clock) of the inbox rows of the given event ids (chunked). */
    async inboxTimes(ids) {
      let rows = 0, distinct = 0, first = null, last = null;
      for (const part of chunk(ids, 500)) {
        const r = (await q("inboxTimesByEventIds", { ids: part }))[0] ?? [];
        rows += n(r[0]) ?? 0; distinct += n(r[1]) ?? 0;
        const a = n(r[2]) || null, b = n(r[3]) || null;
        if (a !== null) first = first === null ? a : Math.min(first, a);
        if (b !== null) last = last === null ? b : Math.max(last, b);
      }
      return { rows, distinct, firstReceivedMs: first, lastProcessedMs: last };
    },
    /** Inbox rows and effects of any number of event ids (chunked into queries of at most 500). */
    async inboxCount(ids) { let rows = 0, distinct = 0; for (const part of chunk(ids, 500)) { const r = await this.inboxByEventIds(part); rows += r.rows; distinct += r.distinct; } return { rows, distinct }; },
    /**
     * Intents, distinct intents and projection rows of the given event ids. The ids are chunked (500 per query), and a group event can
     * span chunks, so the projections are counted ONCE over the distinct group events of all chunks (summing per-chunk counts
     * double-counted them: found when a 600-registration unit reported 800 projection rows; SQL confirmed 600).
     */
    async effectsCount(ids) {
      let intents = 0, distinctIntents = 0; const groups = new Set();
      for (const part of chunk(ids, 500)) {
        const r = (await q("effectsByEventIds", { ids: part }))[0] ?? [];
        intents += n(r[0]) ?? 0; distinctIntents += n(r[1]) ?? 0;
        for (const g of await q("intentGroupEvents", { ids: part })) groups.add(g[0]);
      }
      let projections = 0;
      for (const part of chunk([...groups], 500)) projections += n((await q("projectionCountByGroups", { ids: part }))[0]?.[0]) ?? 0;
      return { intents, distinctIntents, projections };
    },
    /** The newest created_at of the E14 lab table as database text ('' baseline when the table does not exist yet). */
    async e14Baseline() { try { return (await q("e14Baseline"))[0]?.[0] ?? "1970-01-01 00:00:00+00"; } catch (err) { if (/does not exist/.test(String(err.message))) return "1970-01-01 00:00:00+00"; throw err; } },
    async e14Rows(variant, since) { return (await q("e14Rows", { variant, since })).map((r) => r[0]); },
    /** Outbox rows (aggregate id -> outbox id) of the given aggregate ids for one aggregate type, chunked. */
    async outboxByAggregateIds(aggregateType, ids) { const out = new Map(); for (const part of chunk(ids, 500)) for (const r of await q("outboxByAggregateIds", { ids: part, aggregateType })) out.set(r[0], r[1]); return out; },
    /** Unpublished and total rows of cache_invalidation_outbox (the polling relay's work queue). */
    async cacheOutboxUnpublished() { const r = (await q("cacheOutboxUnpublished"))[0] ?? []; return { unpublished: n(r[0]), total: n(r[1]) }; },
    /** Cumulative statistics of cache_invalidation_outbox: scans (sequential + index) as PostgreSQL counted them, row counters, and the database clock (ms). */
    async cacheOutboxTable() { const r = (await q("cacheOutboxTable"))[0]; return r ? { seqScan: n(r[0]), idxScan: n(r[1]), scans: n(r[0]) + n(r[1]), tupIns: n(r[2]), tupUpd: n(r[3]), tupDel: n(r[4]), indexScans: n(r[5]), dbClockMs: n(r[6]) } : null; },
    /** pg_stat_database counters of activity_db (transactions committed / rolled back, tuple counters) and the database clock (ms). */
    async dbStats() { const r = (await q("dbStats"))[0]; return r ? { xactCommit: n(r[0]), xactRollback: n(r[1]), tupReturned: n(r[2]), tupFetched: n(r[3]), tupInserted: n(r[4]), tupUpdated: n(r[5]), tupDeleted: n(r[6]), dbClockMs: n(r[7]) } : null; },
    /** pg_stat_wal (records, full-page images, bytes) and the current WAL position in bytes, with the database clock (ms). */
    async walStat() { const r = (await q("walStat"))[0]; return r ? { records: n(r[0]), fpi: n(r[1]), bytes: n(r[2]), lsnBytes: n(r[3]), dbClockMs: n(r[4]) } : null; },
    /** Live facts for E18's safety check: replica identity of group_events, enabled user triggers, whether the scratch schema exists. */
    async tableOids() { const r = (await q("tableOids"))[0] ?? []; return { replicaIdentity: r[0] ?? null, enabledTriggers: n(r[1]), scratchSchema: r[2] === "t" }; },
    async groupEventsMany(ids) { const out = new Map(); for (const part of chunk(ids, 500)) for (const r of await q("groupEventsMany", { ids: part })) out.set(r[0], { revision: n(r[1]), seatsTaken: n(r[2]), status: r[3] }); return out; },
    async regCountsMany(ids) { let confirmed = 0, duplicateActive = 0, transient = 0, failed = 0; for (const part of chunk(ids, 500)) { const r = (await q("regCountsMany", { ids: part }))[0] ?? []; confirmed += n(r[0]) ?? 0; duplicateActive += n(r[1]) ?? 0; transient += n(r[2]) ?? 0; failed += n(r[3]) ?? 0; } return { confirmed, duplicateActive, transient, failed }; },
    /** Domain outbox rows of the given group events: Map(outbox id -> created_at ms, database clock). */
    async outboxByGroupEvents(ids) { const out = new Map(); for (const part of chunk(ids, 500)) for (const r of await q("outboxByGroupEvents", { ids: part })) out.set(r[0], n(r[1])); return out; },
    async cacheOutboxByEvents(ids) { let rows = 0, maxRevision = 0; for (const part of chunk(ids, 500)) { const r = (await q("cacheOutboxByEvents", { ids: part }))[0] ?? []; rows += n(r[0]) ?? 0; maxRevision = Math.max(maxRevision, n(r[1]) ?? 0); } return { rows, maxRevision }; },
    /** Inbox rows of the given event ids: Map(event id -> { receivedAtMs, processedAtMs }) (notification_db clock = the same server's). */
    async inboxRows(ids) { const out = new Map(); for (const part of chunk(ids, 500)) for (const r of await q("inboxRowsByEventIds", { ids: part })) out.set(r[0], { receivedAtMs: n(r[1]), processedAtMs: n(r[2]) || null }); return out; },
    async cacheOutboxByEvent(id) { const r = (await q("cacheOutboxByEvent", { id }))[0] ?? []; return { rows: n(r[0]) ?? 0, maxRevision: n(r[1]) ?? 0 }; },
  };
}
