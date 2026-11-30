// Parameter validation: bounds are enforced server side; unknown parameters are rejected.
import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, describe } from "../scenarios/index.js";
import { validateParams, COMMON_LIMITS } from "../lib/params.js";

test("every scenario accepts its own defaults and declares the full contract", () => {
  for (const s of Object.values(SCENARIOS)) {
    const d = describe(s);
    for (const k of ["id", "key", "title", "summary", "concepts", "params", "invariants", "sourceFiles", "tests", "limitations"]) assert.ok(d[k] !== undefined, `${s.id}.${k}`);
    const r = validateParams(s, {});
    assert.ok(r.ok, `${s.id}: ${r.errors.join("; ")}`);
    for (const p of s.params.filter((x) => x.type === "number")) assert.ok(p.max <= (p.name.toLowerCase().includes("user") ? COMMON_LIMITS.maxUsers : Infinity));
    for (const set of d.presetSets) assert.ok(validateParams(s, set.params).ok, `${s.id} preset ${set.label}`);
  }
  assert.equal(JSON.stringify(Object.values(SCENARIOS).map(describe)).includes("function"), false);
});

test("out-of-range, wrongly typed and unknown parameters are rejected", () => {
  const s = SCENARIOS.S02;
  assert.equal(validateParams(s, { users: 1001 }).ok, false);
  assert.equal(validateParams(s, { users: 1 }).ok, false);
  assert.equal(validateParams(s, { users: 20.5 }).ok, false);
  assert.equal(validateParams(s, { users: "abc" }).ok, false);
  assert.equal(validateParams(s, { users: 10, capacity: 0 }).ok, false);
  const unknown = validateParams(s, { users: 10, sql: "drop table x" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.errors.join(" "), /unknown parameter/);
  assert.equal(validateParams(s, "nope").ok, false);
  assert.equal(validateParams(s, { users: "40", capacity: 10 }).values.users, 40);
});

test("select parameters and cross checks", () => {
  assert.equal(validateParams(SCENARIOS.S05, { case: "C" }).ok, false);
  assert.equal(validateParams(SCENARIOS.S05, { case: "B" }).values.case, "B");
  assert.equal(validateParams(SCENARIOS.S04, { rampSec: 60, durationSec: 240 }).ok, false); // 300 s > token life
  assert.equal(validateParams(SCENARIOS.S08, { capacity: 4, raceRounds: 4 }).ok, false);
  assert.equal(validateParams(SCENARIOS.S08, { capacity: 4, raceRounds: 3 }).ok, true);
});
