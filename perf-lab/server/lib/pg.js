// Read-only PostgreSQL access through `docker compose exec -T postgres psql`. Only fixed SQL built in
// this module is ever run; every event id is validated as a UUID first; the session is forced to
// read-only (PGOPTIONS) as a second guard. Nothing here writes to the database.
import { compose, assertUuid } from "./env.js";

const ACTIVE = "('CONFIRMED','PENDING','WAITLISTED','REVIEW')";

function assertReadOnly(sql) {
  if (!/^\s*(select|with)\b/i.test(sql) || /;\s*\S/.test(sql) || /\b(insert|update|delete|drop|truncate|alter|create|grant)\b/i.test(sql.replace(/'[^']*'/g, "''"))) {
    throw new Error("refusing non read-only SQL");
  }
}

export function makePg(cfg) {
  async function psql(sql, timeoutMs = 15_000) {
    assertReadOnly(sql);
    const r = await compose(cfg, [
      "exec", "-T", "-e", "PGOPTIONS=-c default_transaction_read_only=on",
      "postgres", "psql", "-U", cfg.secrets.pgUser, "-d", cfg.db, "-At", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql,
    ], { timeoutMs });
    if (r.code !== 0) throw new Error(`psql failed: ${r.stderr.split("\n")[0].slice(0, 160)}`);
    return r.stdout.trim().split("\n").filter(Boolean).map((l) => l.split("|"));
  }

  const inList = (ids) => ids.map((i) => `'${assertUuid(i)}'`).join(",");

  return {
    ping: async () => (await psql("select 1", 5000))[0]?.[0] === "1",

    /** Per-event persisted facts: capacity, seats_taken, status. */
    async events(ids) {
      if (!ids.length) return {};
      const rows = await psql(`select id, capacity, seats_taken, status from group_events where id in (${inList(ids)})`);
      const out = {};
      for (const [id, cap, taken, status] of rows) out[id] = { capacity: Number(cap), seatsTaken: Number(taken), status };
      return out;
    },

    /** Per-event registration facts from event_registrations. */
    async registrations(ids) {
      const out = {};
      for (const id of ids) out[id] = { byStatus: {}, failedReasons: {}, rows: 0, activeRows: 0, distinctParticipants: 0, duplicateActive: 0 };
      if (!ids.length) return out;
      const list = inList(ids);
      for (const [id, status, reason, n] of await psql(
        `select event_id, status, coalesce(failure_reason,''), count(*) from event_registrations where event_id in (${list}) group by 1,2,3`)) {
        const o = out[id]; if (!o) continue;
        o.byStatus[status] = (o.byStatus[status] ?? 0) + Number(n);
        o.rows += Number(n);
        if (reason) o.failedReasons[reason] = (o.failedReasons[reason] ?? 0) + Number(n);
      }
      for (const [id, n] of await psql(
        `select event_id, count(distinct participant_subject) from event_registrations where event_id in (${list}) group by 1`)) if (out[id]) out[id].distinctParticipants = Number(n);
      for (const [id, active, dup] of await psql(
        `select event_id, count(*), count(*) - count(distinct participant_subject) from event_registrations where event_id in (${list}) and status in ${ACTIVE} group by 1`)) {
        if (out[id]) { out[id].activeRows = Number(active); out[id].duplicateActive = Number(dup); }
      }
      return out;
    },

    /** Cheap per-sample read for the primary event: seats_taken, confirmed, failed, active. */
    async fast(id) {
      const e = assertUuid(id);
      const rows = await psql(
        `select (select seats_taken from group_events where id='${e}'), ` +
        `count(*) filter (where status='CONFIRMED'), count(*) filter (where status='FAILED'), ` +
        `count(*) filter (where status in ${ACTIVE}) from event_registrations where event_id='${e}'`);
      const r = rows[0] ?? [];
      return { seatsTaken: r[0] === "" || r[0] === undefined ? null : Number(r[0]), confirmed: Number(r[1]), failed: Number(r[2]), active: Number(r[3]) };
    },

    /**
     * Cumulative scans of the group_events table (sequential + index) from the PostgreSQL statistics. Every origin
     * load of the read cache (event, seat count, revision) is one statement over this table, so the difference
     * between two readings is a database-side count that does not depend on the application's own counters. (The
     * table has a few dozen rows, so the planner often prefers a sequential scan: both kinds are counted.)
     */
    async tableScans() {
      const rows = await psql("select seq_scan + coalesce(idx_scan, 0) from pg_stat_user_tables where relname = 'group_events'");
      const v = rows[0]?.[0];
      return v === undefined ? null : Number(v);
    },

    /** The committed revision column of one event (independent of every cache). */
    async eventRevision(id) {
      const rows = await psql(`select revision, status from group_events where id='${assertUuid(id)}'`);
      return rows[0] ? { revision: Number(rows[0][0]), status: rows[0][1] } : null;
    },

    /** Count of registrations in transient states across the given events. */
    async transient(ids) {
      if (!ids.length) return 0;
      const rows = await psql(`select count(*) from event_registrations where event_id in (${inList(ids)}) and status in ('PENDING','REVIEW','WAITLISTED')`);
      return Number(rows[0]?.[0] ?? 0);
    },
  };
}
