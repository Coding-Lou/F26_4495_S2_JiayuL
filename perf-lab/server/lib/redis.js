// Read-only Redis access through `docker compose exec -T redis redis-cli`, commands piped on stdin.
// Only an allowlist of read commands runs; key names follow GroupEventSeatStore
// (groupevent:{id}:seats|admitted|meta, groupevent:registrations, :dlq, group group-event-registration).
import { compose, assertUuid } from "./env.js";

const READ_ONLY = new Set(["GET", "SCARD", "XLEN", "XPENDING", "XINFO", "HGETALL", "EXISTS", "PING", "DBSIZE"]);
export const STREAM = "groupevent:registrations";
export const DLQ = "groupevent:registrations:dlq";
export const GROUP = "group-event-registration";
const SEP = "@@perf-lab-sep@@";

export const keys = {
  seats: (id) => `groupevent:${assertUuid(id)}:seats`,
  admitted: (id) => `groupevent:${assertUuid(id)}:admitted`,
  meta: (id) => `groupevent:${assertUuid(id)}:meta`,
};

const num = (s) => (s === undefined || s === null || s === "" || Number.isNaN(Number(s)) ? null : Number(s));

export function makeRedis(cfg) {
  /** Runs commands in one redis-cli invocation; returns one array of output lines per command. */
  async function batch(commands, timeoutMs = 10_000) {
    for (const c of commands) if (!READ_ONLY.has(String(c[0]).toUpperCase())) throw new Error("refusing non read-only Redis command");
    const input = commands.map((c) => `${c.join(" ")}\nECHO ${SEP}\n`).join("");
    const r = await compose(cfg, ["exec", "-T", "redis", "redis-cli"], { input, timeoutMs });
    if (r.code !== 0) throw new Error(`redis-cli failed: ${r.stderr.split("\n")[0].slice(0, 160)}`);
    const chunks = [[]];
    for (const line of r.stdout.split("\n")) {
      if (line.trim() === SEP) chunks.push([]); else chunks[chunks.length - 1].push(line);
    }
    chunks.pop();
    return chunks.map((c) => (c.length && c[c.length - 1] === "" ? c.slice(0, -1) : c));
  }

  const pairs = (lines) => { const o = {}; for (let i = 0; i + 1 < lines.length; i += 2) o[lines[i]] = lines[i + 1]; return o; };

  /** Parse `XINFO GROUPS` raw output for our group. */
  function parseGroups(lines) {
    // raw output is a flat name/value list; groups are separated by a repeated "name" key.
    const groups = [];
    let cur = null;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      if (lines[i] === "name") { cur = {}; groups.push(cur); }
      if (cur) cur[lines[i]] = lines[i + 1];
    }
    return groups.find((g) => g.name === GROUP) ?? null;
  }

  return {
    /** Number of keys in the database (read-only); used to show whether unknown ids leave keys behind. */
    dbsize: async () => num((await batch([["DBSIZE"]], 5000))[0]?.[0]),
    ping: async () => (await batch([["PING"]], 5000))[0]?.[0] === "PONG",
    batch,

    /** Stream-level facts: length, pending count, undelivered lag, DLQ length. Nulls when unavailable. */
    async stream() {
      const [len, pending, groups, dlq] = await batch([["XLEN", STREAM], ["XPENDING", STREAM, GROUP], ["XINFO", "GROUPS", STREAM], ["XLEN", DLQ]]);
      const g = parseGroups(groups ?? []);
      return {
        streamLen: num(len?.[0]),
        streamPending: num(pending?.[0]),
        streamLag: g ? num(g.lag) : null,
        groupPending: g ? num(g.pending) : null,
        dlqLen: num(dlq?.[0]),
      };
    },

    /** Per-event facts: seats counter, SCARD admitted, meta. */
    async events(ids) {
      const out = {};
      if (!ids.length) return out;
      const cmds = [];
      for (const id of ids) cmds.push(["GET", keys.seats(id)], ["SCARD", keys.admitted(id)], ["HGETALL", keys.meta(id)]);
      const res = await batch(cmds, 20_000);
      ids.forEach((id, i) => {
        const meta = pairs(res[i * 3 + 2] ?? []);
        out[id] = { seats: num(res[i * 3]?.[0]), admitted: num(res[i * 3 + 1]?.[0]), metaStatus: meta.status ?? null };
      });
      return out;
    },

    /** One call for a sample: primary event + stream. */
    async sample(primaryId) {
      const cmds = [["XLEN", STREAM], ["XPENDING", STREAM, GROUP], ["XINFO", "GROUPS", STREAM], ["XLEN", DLQ]];
      if (primaryId) cmds.push(["GET", keys.seats(primaryId)], ["SCARD", keys.admitted(primaryId)]);
      const res = await batch(cmds);
      const g = parseGroups(res[2] ?? []);
      return {
        streamLen: num(res[0]?.[0]), streamPending: num(res[1]?.[0]), streamLag: g ? num(g.lag) : null, dlqLen: num(res[3]?.[0]),
        seats: primaryId ? num(res[4]?.[0]) : null, admitted: primaryId ? num(res[5]?.[0]) : null,
      };
    },
  };
}
