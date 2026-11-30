// Server-side parameter validation. UI limits are never trusted: every declared parameter is checked
// against its type and bounds, unknown parameters are rejected, and missing ones take the default.
export const COMMON_LIMITS = Object.freeze({ maxUsers: 1000, maxDurationSec: 300 });

export function validateParams(scenario, input) {
  const errors = [];
  const values = {};
  const given = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  if (input !== undefined && input !== null && given !== input) errors.push("params must be an object");
  const declared = new Map(scenario.params.map((p) => [p.name, p]));
  for (const k of Object.keys(given)) if (!declared.has(k)) errors.push(`unknown parameter "${k}"`);
  for (const p of scenario.params) {
    let v = given[p.name];
    if (v === undefined || v === null || v === "") v = p.default;
    if (p.type === "number") {
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if (typeof n !== "number" || !Number.isFinite(n)) { errors.push(`${p.name} must be a number`); continue; }
      if (n < p.min || n > p.max) { errors.push(`${p.name} must be between ${p.min} and ${p.max}`); continue; }
      if ((p.step ?? 1) >= 1 && !Number.isInteger(n)) { errors.push(`${p.name} must be an integer`); continue; }
      values[p.name] = n;
    } else if (p.type === "select") {
      if (!p.options.includes(v)) { errors.push(`${p.name} must be one of ${p.options.join(", ")}`); continue; }
      values[p.name] = v;
    } else if (p.type === "boolean") {
      if (typeof v !== "boolean") { errors.push(`${p.name} must be true or false`); continue; }
      values[p.name] = v;
    }
  }
  if (!errors.length && scenario.crossCheck) errors.push(...scenario.crossCheck(values));
  return { ok: errors.length === 0, errors, values };
}

export const num = (name, label, def, min, max, extra = {}) => ({ name, label, type: "number", default: def, min, max, step: 1, ...extra });
