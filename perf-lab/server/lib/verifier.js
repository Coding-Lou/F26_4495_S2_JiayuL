// Read-only verification of Group Event invariants. Snapshots come from PostgreSQL and Redis (see pg.js,
// redis.js); evaluation is a pure function of two snapshots so it can be unit-tested with synthetic
// input (the tests are logic tests, separate from experiment data).
//
// Safety invariants (confirmed <= capacity, seats >= 0, no duplicate active registration) hold at any
// moment and are asserted even while work is in flight. Conservation invariants (seatsRedis + confirmed =
// capacity, seats_taken = confirmed, SCARD admitted = active rows) hold only when quiescent (stream
// pending = 0, lag = 0, no transient registration); when the system is not quiescent they are
// INCONCLUSIVE, never PASS.
import { sleep } from "./env.js";

export const SRC = Object.freeze({
  pg: "PostgreSQL verification query",
  redis: "Redis inspection",
  status: "Status API",
  http: "HTTP responses",
});

export async function takeSnapshot({ pg, redis }, events) {
  const ids = events.map((e) => e.id);
  const snap = { at: new Date().toISOString(), redis: { stream: null, events: null }, pg: { events: null, registrations: null, transient: null }, errors: [] };
  const attempt = async (label, fn, assign) => { try { assign(await fn()); } catch (err) { snap.errors.push(`${label}: ${String(err.message).slice(0, 140)}`); } };
  await Promise.all([
    attempt("redis stream", () => redis.stream(), (v) => { snap.redis.stream = v; }),
    attempt("redis events", () => redis.events(ids), (v) => { snap.redis.events = v; }),
    attempt("pg events", () => pg.events(ids), (v) => { snap.pg.events = v; }),
    attempt("pg registrations", () => pg.registrations(ids), (v) => { snap.pg.registrations = v; }),
    attempt("pg transient", () => pg.transient(ids), (v) => { snap.pg.transient = v; }),
  ]);
  return snap;
}

/** Is the snapshot quiescent? Returns { quiescent: true|false|null, reason }. null = cannot tell. */
export function quiescence(snap) {
  const s = snap?.redis?.stream;
  if (!s || s.streamPending === null || !snap.pg.registrations || !snap.redis.events || snap.pg.transient === null) {
    return { quiescent: null, reason: "required reads unavailable" };
  }
  if (s.streamPending !== 0) return { quiescent: false, reason: `stream pending=${s.streamPending}` };
  if (s.streamLag !== null && s.streamLag !== 0) return { quiescent: false, reason: `stream lag=${s.streamLag}` };
  if (snap.pg.transient !== 0) return { quiescent: false, reason: `${snap.pg.transient} registration(s) PENDING/REVIEW/WAITLISTED` };
  for (const [id, r] of Object.entries(snap.pg.registrations)) {
    const a = snap.redis.events[id]?.admitted;
    if (a === null || a === undefined) return { quiescent: null, reason: "admitted set unreadable" };
    if (a !== r.activeRows) return { quiescent: false, reason: `admitted=${a} but active rows=${r.activeRows}` };
  }
  return { quiescent: true, reason: null };
}

/** Bounded polling until quiescent on two consecutive reads. Timeout => { quiescent:false, timedOut:true }. */
export async function waitQuiescent(deps, events, { timeoutMs = 90_000, intervalMs = 750, signal, onTick } = {}) {
  const t0 = Date.now();
  let streak = 0, last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await takeSnapshot(deps, events);
    const q = quiescence(last);
    onTick?.(q, Date.now() - t0);
    if (q.quiescent === true) { if (++streak >= 2) return { quiescent: true, timedOut: false, waitedMs: Date.now() - t0, snapshot: last, reason: null }; }
    else streak = 0;
    if (signal?.aborted) break;
    await sleep(intervalMs, signal);
  }
  const q = last ? quiescence(last) : { quiescent: null, reason: "no snapshot" };
  return { quiescent: false, timedOut: true, waitedMs: Date.now() - t0, snapshot: last, reason: q.reason };
}

// ----------------------------------------------------------------------------- invariant evaluation

export const inv = (id, name, expected, observed, result, source, at) => ({ id, name, expected, observed, result, source, at });

/** Facts per event, null where unreadable. */
export function factsOf(snap, event) {
  const pgE = snap?.pg?.events?.[event.id] ?? null;
  const reg = snap?.pg?.registrations?.[event.id] ?? null;
  const rd = snap?.redis?.events?.[event.id] ?? null;
  return {
    id: event.id, label: event.label, capacity: pgE?.capacity ?? event.capacity ?? null,
    status: pgE?.status ?? null,
    seatsTaken: pgE?.seatsTaken ?? null,
    confirmed: reg ? (reg.byStatus.CONFIRMED ?? 0) : null,
    failed: reg ? (reg.byStatus.FAILED ?? 0) : null,
    cancelled: reg ? (reg.byStatus.CANCELLED ?? 0) : null,
    rows: reg?.rows ?? null,
    activeRows: reg?.activeRows ?? null,
    distinctParticipants: reg?.distinctParticipants ?? null,
    duplicateActive: reg?.duplicateActive ?? null,
    failedReasons: reg?.failedReasons ?? null,
    seatsRedis: rd?.seats ?? null,
    admitted: rd?.admitted ?? null,
  };
}

const known = (...v) => v.every((x) => x !== null && x !== undefined);

/**
 * Evaluates one per-event predicate over all events. `fn(facts)` returns true / false / null (unknown).
 * Result: FAIL when any known event violates, INCONCLUSIVE when none violates but some are unknown, else PASS.
 */
function perEvent(events, post, fn, describe) {
  let failed = 0, unknown = 0;
  const lines = [];
  for (const e of events) {
    const f = factsOf(post, e);
    const ok = fn(f);
    if (ok === null) { unknown++; lines.push(`${f.label}: not readable`); }
    else { if (!ok) failed++; lines.push(`${f.label}: ${describe(f)}`); }
  }
  const observed = lines.length > 4 ? `${lines.slice(0, 3).join("; ")}; ... (${lines.length} events)` : lines.join("; ");
  return { result: failed ? "FAIL" : unknown ? "INCONCLUSIVE" : "PASS", observed };
}

export function commonInvariants({ events, post, quiet, fulfilment, accepted }) {
  const at = post?.at ?? new Date().toISOString();
  const out = [];
  const q = quiet ?? { quiescent: null, reason: "not checked" };

  let r = perEvent(events, post,
    (f) => (known(f.confirmed, f.capacity, f.seatsTaken) ? f.confirmed <= f.capacity && f.seatsTaken <= f.capacity : null),
    (f) => `confirmed=${f.confirmed} seats_taken=${f.seatsTaken} capacity=${f.capacity} oversold=${Math.max(0, f.confirmed - f.capacity)}`);
  out.push(inv("NO_OVERSELLING", "No overselling (confirmed <= capacity)", "confirmed <= capacity and seats_taken <= capacity", r.observed, r.result, SRC.pg, at));

  r = perEvent(events, post, (f) => (known(f.duplicateActive) ? f.duplicateActive === 0 : null), (f) => `duplicate active rows=${f.duplicateActive}`);
  out.push(inv("NO_DUPLICATE_ACTIVE", "No duplicate active registrations", "0 participants with more than one active registration per event", r.observed, r.result, SRC.pg, at));

  r = perEvent(events, post, (f) => (known(f.seatsRedis) ? f.seatsRedis >= 0 : null), (f) => `redis remaining=${f.seatsRedis}`);
  out.push(inv("REMAINING_NON_NEGATIVE", "Remaining inventory never negative", "redis seats counter >= 0", r.observed, r.result, SRC.redis, at));

  const quiescentOnly = (id, name, expected, source, fn, describe) => {
    if (q.quiescent !== true) {
      out.push(inv(id, name, expected, `not evaluated: system not quiescent (${q.reason})`, "INCONCLUSIVE", source, at));
      return;
    }
    const res = perEvent(events, post, fn, describe);
    out.push(inv(id, name, expected, res.observed, res.result, source, at));
  };
  quiescentOnly("INVENTORY_REDIS", "Redis inventory converged", "seatsRedis + confirmed = capacity", SRC.redis,
    (f) => (known(f.seatsRedis, f.confirmed, f.capacity) ? f.seatsRedis + f.confirmed === f.capacity : null),
    (f) => `${f.seatsRedis} + ${f.confirmed} ${f.seatsRedis + f.confirmed === f.capacity ? "=" : "!="} ${f.capacity}`);
  quiescentOnly("INVENTORY_PG", "PostgreSQL inventory converged", "seats_taken = confirmed registrations", SRC.pg,
    (f) => (known(f.seatsTaken, f.confirmed) ? f.seatsTaken === f.confirmed : null),
    (f) => `seats_taken=${f.seatsTaken} confirmed=${f.confirmed}`);
  quiescentOnly("ADMITTED_EQUALS_ACTIVE", "Admitted set matches active registrations", "SCARD admitted = active registrations", SRC.redis,
    (f) => (known(f.admitted, f.activeRows) ? f.admitted === f.activeRows : null),
    (f) => `admitted=${f.admitted} active=${f.activeRows}`);

  // Every accepted admission reached a terminal state.
  if (fulfilment || accepted !== undefined) {
    const unresolved = fulfilment?.unresolved ?? 0;
    if (q.quiescent !== true) {
      out.push(inv("ALL_ACCEPTED_TERMINAL", "Every accepted request reached a terminal state", "no QUEUED/PENDING work remains; stream pending = 0",
        `not evaluated: system not quiescent (${q.reason})`, "INCONCLUSIVE", SRC.status, at));
    } else {
      out.push(inv("ALL_ACCEPTED_TERMINAL", "Every accepted request reached a terminal state", "no QUEUED/PENDING work remains; stream pending = 0",
        `stream pending=0, lag=0, no transient rows; ${unresolved} tracked participant(s) unresolved${fulfilment ? ` of ${fulfilment.tracked}` : ""}`,
        unresolved === 0 ? "PASS" : "FAIL", SRC.status, at));
    }
  }
  return out;
}

/** accepted participants per event vs distinct participants with a persisted row (no accepted request lost). */
export function acceptedAccounted({ events, post, acceptedByEvent, quiet }) {
  const at = post?.at ?? new Date().toISOString();
  if (quiet?.quiescent !== true) return inv("ACCEPTED_NOT_LOST", "No accepted request lost", "distinct accepted participants = distinct participants with a registration row", `not evaluated: system not quiescent (${quiet?.reason ?? "unknown"})`, "INCONCLUSIVE", SRC.pg, at);
  const r = perEvent(events, post,
    (f) => (known(f.distinctParticipants) && acceptedByEvent[f.id] !== undefined ? f.distinctParticipants === acceptedByEvent[f.id] : null),
    (f) => `accepted=${acceptedByEvent[f.id]} participants with a row=${f.distinctParticipants}`);
  return inv("ACCEPTED_NOT_LOST", "No accepted request lost", "distinct accepted participants = distinct participants with a registration row", r.observed, r.result, SRC.pg, at);
}

/** Final status rule (SPEC section 2): any FAIL -> FAIL; else any INCONCLUSIVE or a measurement gap -> INCONCLUSIVE; else PASS. */
export function overallStatus(invariants, gaps = []) {
  if (invariants.some((i) => i.result === "FAIL")) return "FAIL";
  if (invariants.some((i) => i.result === "INCONCLUSIVE") || gaps.length > 0) return "INCONCLUSIVE";
  if (invariants.length === 0) return "INCONCLUSIVE";
  return "PASS";
}
