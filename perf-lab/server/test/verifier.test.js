// Invariant evaluation on SYNTHETIC input snapshots. These are logic tests of the PASS / FAIL / INCONCLUSIVE
// rules; they contain no experiment data and are not shown as results anywhere.
import test from "node:test";
import assert from "node:assert/strict";
import { commonInvariants, quiescence, overallStatus, acceptedAccounted } from "../lib/verifier.js";

const ev = { id: "11111111-1111-1111-1111-111111111111", label: "E", capacity: 10 };
const snap = ({ capacity = 10, seatsTaken = 10, confirmed = 10, seatsRedis = 0, admitted = 10, activeRows = 10, dup = 0, pending = 0, lag = 0, transient = 0, rows = 10, distinct = 10 } = {}) => ({
  at: "2026-01-01T00:00:00.000Z",
  redis: { stream: { streamLen: 10, streamPending: pending, streamLag: lag, dlqLen: 0 }, events: { [ev.id]: { seats: seatsRedis, admitted, metaStatus: "OPEN" } } },
  pg: { events: { [ev.id]: { capacity, seatsTaken, status: "OPEN" } }, transient, registrations: { [ev.id]: { byStatus: { CONFIRMED: confirmed }, failedReasons: {}, rows, activeRows, distinctParticipants: distinct, duplicateActive: dup } } },
  errors: [],
});
const run = (s) => { const quiet = quiescence(s); return { quiet, inv: commonInvariants({ events: [ev], post: s, quiet, fulfilment: { unresolved: 0, tracked: 10 }, accepted: 10 }) }; };
const by = (list, id) => list.find((i) => i.id === id);

test("a converged quiescent snapshot passes every invariant", () => {
  const { quiet, inv } = run(snap());
  assert.equal(quiet.quiescent, true);
  for (const i of inv) assert.equal(i.result, "PASS", `${i.id}: ${i.observed}`);
  assert.equal(overallStatus(inv), "PASS");
});

test("overselling and duplicates are FAIL even while in flight", () => {
  const { inv } = run(snap({ confirmed: 11, seatsTaken: 11, pending: 3 }));
  assert.equal(by(inv, "NO_OVERSELLING").result, "FAIL");
  assert.equal(by(inv, "INVENTORY_REDIS").result, "INCONCLUSIVE"); // not quiescent: conservation is not asserted
  assert.equal(overallStatus(inv), "FAIL");
  assert.equal(by(run(snap({ dup: 1 })).inv, "NO_DUPLICATE_ACTIVE").result, "FAIL");
  assert.equal(by(run(snap({ seatsRedis: -1 })).inv, "REMAINING_NON_NEGATIVE").result, "FAIL");
});

test("conservation violations are FAIL when quiescent", () => {
  assert.equal(by(run(snap({ seatsRedis: 2 })).inv, "INVENTORY_REDIS").result, "FAIL"); // 2 + 10 != 10
  assert.equal(by(run(snap({ seatsTaken: 9 })).inv, "INVENTORY_PG").result, "FAIL");
});

test("not quiescent or unreadable data is INCONCLUSIVE, never PASS", () => {
  const busy = run(snap({ pending: 2 }));
  assert.equal(busy.quiet.quiescent, false);
  assert.equal(by(busy.inv, "ALL_ACCEPTED_TERMINAL").result, "INCONCLUSIVE");
  assert.equal(overallStatus(busy.inv), "INCONCLUSIVE");
  const unreadable = snap(); unreadable.redis.stream = null;
  const r = run(unreadable);
  assert.equal(r.quiet.quiescent, null);
  assert.equal(overallStatus(r.inv), "INCONCLUSIVE");
  const noPg = snap(); noPg.pg.registrations = null;
  assert.equal(by(run(noPg).inv, "NO_OVERSELLING").result, "INCONCLUSIVE");
});

test("lag and an admitted set that differs from active rows prevent quiescence", () => {
  assert.equal(quiescence(snap({ lag: 4 })).quiescent, false);
  assert.equal(quiescence(snap({ transient: 1 })).quiescent, false);
  assert.equal(quiescence(snap({ admitted: 11 })).quiescent, false);
  assert.equal(quiescence(snap({ lag: null })).quiescent, true); // lag unknown but pending = 0
});

test("unresolved tracked participants fail ALL_ACCEPTED_TERMINAL", () => {
  const s = snap(); const quiet = quiescence(s);
  const inv = commonInvariants({ events: [ev], post: s, quiet, fulfilment: { unresolved: 2, tracked: 10 }, accepted: 10 });
  assert.equal(by(inv, "ALL_ACCEPTED_TERMINAL").result, "FAIL");
});

test("accepted requests must match persisted participants", () => {
  const s = snap({ distinct: 9 }); const quiet = quiescence(s);
  assert.equal(acceptedAccounted({ events: [ev], post: s, acceptedByEvent: { [ev.id]: 10 }, quiet }).result, "FAIL");
  assert.equal(acceptedAccounted({ events: [ev], post: snap(), acceptedByEvent: { [ev.id]: 10 }, quiet: quiescence(snap()) }).result, "PASS");
});

test("overall status rule: FAIL > INCONCLUSIVE (also for measurement gaps) > PASS", () => {
  const mk = (r) => ({ id: "x", result: r });
  assert.equal(overallStatus([mk("PASS"), mk("FAIL"), mk("INCONCLUSIVE")]), "FAIL");
  assert.equal(overallStatus([mk("PASS"), mk("INCONCLUSIVE")]), "INCONCLUSIVE");
  assert.equal(overallStatus([mk("PASS")], ["a measurement could not be collected"]), "INCONCLUSIVE");
  assert.equal(overallStatus([mk("PASS"), mk("PASS")]), "PASS");
  assert.equal(overallStatus([]), "INCONCLUSIVE");
});
