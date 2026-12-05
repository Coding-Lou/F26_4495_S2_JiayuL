import type { L } from "../content/schema"
import type { ParamValues, SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-e.css"

/**
 * Playground E — a distributed rebuild lock is a lease, not ownership. Modelled on
 * RedisReadCache#tryLock (SET NX PX), rc-unlock.lua (compare-and-delete) and rc-populate.lua
 * (owner check + version fence), as used by EventDetailCache#rebuildWithDistributedLock.
 */

export const LEASE_S = 5 // activity.read-cache.lock.lease = 5s
const PAUSE_START = 0.1
const PAUSE_END = 7.1
const COMMIT_T = 2.0
const RELAY_T = 2.2 // relay delay-ms 200
const B_START = 5.3

export interface ELeader { id: "A" | "B"; instance: number; token: string; status: string; believesOwner: boolean; loaded: number | null }
export interface EState {
  t: number
  variant: string
  timing: string
  lock: { token: string | null; expiresAt: number | null }
  lockNote: string
  leaders: ELeader[]
  l2: { v: number | null; fence: number }
  pgRevision: number
  scriptResult: string
  cmds: string[]
  events: { t: number; label: string; kind: "lease-a" | "lease-b" | "pause" | "commit" | "write" | "bad" }[]
  staleWrites: number
  foreignDeletes: number
}

function recorder<S>(initial: S) {
  const frames: SimFrame<S>[] = []
  let s: S = structuredClone(initial)
  return {
    get: () => s,
    push(phase: string, caption: L, mut: (d: S) => void, tone: SimFrame<S>["tone"] = "info") {
      const next = structuredClone(s)
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

export function buildE(p: ParamValues): SimFrame<EState>[] {
  const variant = String(p.variant) // unsafe | cas | fenced
  const timing = String(p.timing) // after | before  (B finishes after / before A resumes)
  const bDone = timing === "before" ? 6.5 : 8.0
  const r = recorder<EState>({
    t: 0, variant, timing, lock: { token: null, expiresAt: null }, lockNote: "",
    leaders: [
      { id: "A", instance: 1, token: "tok-A", status: "idle", believesOwner: false, loaded: null },
      { id: "B", instance: 2, token: "tok-B", status: "idle", believesOwner: false, loaded: null },
    ],
    l2: { v: null, fence: 1 }, pgRevision: 1, scriptResult: "", cmds: [], events: [], staleWrites: 0, foreignDeletes: 0,
  })
  const ld = (d: EState, id: "A" | "B") => d.leaders.find((x) => x.id === id)!

  r.push("A locks", {
    en: `t=0.0s Leader A (instance 1) missed L1 and L2. \`tryLock\`: \`SET …:lock tok-A NX PX ${LEASE_S * 1000}\` → OK. The key will vanish at t=${LEASE_S}.0s whatever A is doing: Redis only knows a deadline, not whether A is alive.`,
    zh: `t=0.0s Leader A（实例 1）在 L1 和 L2 都未命中。\`tryLock\`：\`SET …:lock tok-A NX PX ${LEASE_S * 1000}\` → OK。无论 A 在做什么，这个 key 都会在 t=${LEASE_S}.0s 消失：Redis 只知道一个截止时间，不知道 A 是否还活着。`,
  }, (d) => {
    d.lock = { token: "tok-A", expiresAt: LEASE_S }
    Object.assign(ld(d, "A"), { status: "holds lock", believesOwner: true })
    d.events.push({ t: 0, label: "A lease", kind: "lease-a" })
    d.cmds = [`SET otc:read-cache:v1:event:{id}:lock tok-A NX PX ${LEASE_S * 1000} → OK`]
  })
  r.push("A loads r1", {
    en: "t=0.05s A double-checks L2 (miss) and loads PostgreSQL: payload + revision 1 in one statement.",
    zh: "t=0.05s A 再次检查 L2（未命中），然后从 PostgreSQL 读取：一条语句同时读出 payload 和 revision 1。",
  }, (d) => { d.t = 0.05; ld(d, "A").loaded = 1; ld(d, "A").status = "loaded revision 1"; d.cmds = ["HGET …:data b → nil", "SELECT …, revision FROM group_events WHERE id = ? → revision 1"] })
  r.push("A pauses", {
    en: `t=${PAUSE_START}s A's JVM enters a stop-the-world GC pause (${(PAUSE_END - PAUSE_START).toFixed(0)} s, longer than the lease). A cannot run a single instruction — and cannot notice time passing.`,
    zh: `t=${PAUSE_START}s A 所在的 JVM 进入 Stop-the-world GC 停顿（${(PAUSE_END - PAUSE_START).toFixed(0)} 秒，比租约还长）。A 一条指令都执行不了——也察觉不到时间在流逝。`,
  }, (d) => { d.t = PAUSE_START; ld(d, "A").status = "paused (GC)"; d.events.push({ t: PAUSE_START, label: "A paused", kind: "pause" }); d.cmds = [] }, "warn")
  r.push("commit r2", {
    en: `t=${COMMIT_T}s An admin edits the event. The BEFORE UPDATE trigger raises revision to 2; the AFTER trigger writes a cache_invalidation_outbox row in the same transaction. COMMIT. A's loaded copy (revision 1) is now stale.`,
    zh: `t=${COMMIT_T}s 管理员修改活动。BEFORE UPDATE 触发器把 revision 提升到 2；AFTER 触发器在同一事务中写入 cache_invalidation_outbox。提交。A 手里的副本（revision 1）已经过期。`,
  }, (d) => { d.t = COMMIT_T; d.pgRevision = 2; d.events.push({ t: COMMIT_T, label: "rev 2", kind: "commit" }); d.cmds = ["UPDATE group_events SET title = … (trigger: revision 1 → 2, outbox row)", "COMMIT"] })
  r.push("fence → 2", {
    en: `t=${RELAY_T}s The relay publishes the outbox row: \`rc-invalidate.lua\` raises the fence 1 → 2 (no data entry to remove) → ADVANCED, then PUBLISH to the other instances.`,
    zh: `t=${RELAY_T}s relay 发布 outbox 记录：\`rc-invalidate.lua\` 把 fence 从 1 提升到 2（没有数据条目可删）→ ADVANCED，然后 PUBLISH 给其他实例。`,
  }, (d) => { d.t = RELAY_T; d.l2.fence = 2; d.scriptResult = "rc-invalidate → ADVANCED"; d.cmds = ["EVAL rc-invalidate.lua 2 data fence 2 → ADVANCED", "PUBLISH otc:read-cache:v1:invalidate id|2|…"] })
  r.push("lease expires", {
    en: `t=${LEASE_S}.0s The PX deadline passes: Redis deletes the lock key. A is still frozen and still *believes* it owns the lock.`,
    zh: `t=${LEASE_S}.0s PX 截止时间到：Redis 删除锁 key。A 仍然冻结，并且仍然*以为*自己持有锁。`,
  }, (d) => { d.t = LEASE_S; d.lock = { token: null, expiresAt: null }; d.lockNote = "expired"; d.scriptResult = ""; d.cmds = ["(key expired)"] }, "warn")
  r.push("B locks", {
    en: `t=${B_START}s A reader on instance 2 misses L1 and L2. Leader B: \`SET …:lock tok-B NX PX ${LEASE_S * 1000}\` → OK — the key was free. Two processes now think they are "the" leader. B loads revision 2.`,
    zh: `t=${B_START}s 实例 2 上的读请求在 L1 和 L2 都未命中。Leader B：\`SET …:lock tok-B NX PX ${LEASE_S * 1000}\` → OK——key 是空的。现在有两个进程都以为自己是“那个” leader。B 读到 revision 2。`,
  }, (d) => {
    d.t = B_START
    d.lock = { token: "tok-B", expiresAt: B_START + LEASE_S }
    d.lockNote = ""
    Object.assign(ld(d, "B"), { status: "holds lock, loaded revision 2", believesOwner: true, loaded: 2 })
    d.events.push({ t: B_START, label: "B lease", kind: "lease-b" })
    d.cmds = [`SET …:lock tok-B NX PX ${LEASE_S * 1000} → OK`, "SELECT …, revision … → revision 2"]
  }, "warn")

  const bPopulates = (when: number) => {
    r.push("B populates", variant === "fenced"
      ? {
          en: `t=${when}s B: \`rc-populate.lua\` (revision 2, tok-B, ARGV[5]='1') → GET lock = tok-B ✓, 2 ≥ fence 2 ✓ → STORED. Then \`rc-unlock.lua\` with tok-B → 1.`,
          zh: `t=${when}s B：\`rc-populate.lua\`（revision 2，tok-B，ARGV[5]='1'）→ GET lock = tok-B ✓，2 ≥ fence 2 ✓ → STORED。然后用 tok-B 执行 \`rc-unlock.lua\` → 1。`,
        }
      : {
          en: `t=${when}s B writes revision 2 with a plain \`HSET\` and releases with ${variant === "unsafe" ? "`DEL lock`" : "`rc-unlock.lua` (tok-B)"}${r.get().lock.token === "tok-B" ? "" : " — the lock is already gone, so it deletes nothing this time"}.`,
          zh: `t=${when}s B 用普通 \`HSET\` 写入 revision 2，并用 ${variant === "unsafe" ? "`DEL lock`" : "`rc-unlock.lua`（tok-B）"} 释放${r.get().lock.token === "tok-B" ? "" : "——锁已经不在了，这次什么也没删"}。`,
        }, (d) => {
      d.t = when
      const hadLock = d.lock.token === "tok-B"
      d.l2.v = 2
      if (hadLock) d.lock = { token: null, expiresAt: null }
      Object.assign(ld(d, "B"), { status: "done", believesOwner: false })
      d.scriptResult = variant === "fenced" ? "rc-populate → STORED; rc-unlock → 1" : `HSET v=2; ${variant === "unsafe" ? "DEL" : "rc-unlock"} → ${hadLock ? 1 : 0}`
      d.events.push({ t: when, label: "B writes v2", kind: "write" })
      d.cmds = variant === "fenced"
        ? ["EVAL rc-populate.lua 3 data fence lock 2 <json> <ttl> tok-B 1 → STORED", "EVAL rc-unlock.lua 1 lock tok-B → 1"]
        : ["HSET …:data v 2 b <json>   (hypothetical, no checks)", variant === "unsafe" ? `DEL …:lock → ${hadLock ? 1 : 0}` : `EVAL rc-unlock.lua 1 lock tok-B → ${hadLock ? 1 : 0}`]
    }, "ok")
  }

  if (timing === "before") bPopulates(bDone)

  // ---- A resumes
  r.push("A resumes", {
    en: `t=${PAUSE_END}s A's pause ends. From A's point of view no time has passed: it holds "its" lock and a freshly loaded revision 1, and goes on to populate and unlock. Lock now: ${r.get().lock.token ? `held by ${r.get().lock.token}` : "free"}.`,
    zh: `t=${PAUSE_END}s A 的停顿结束。在 A 看来时间根本没有流逝：它持有“自己的”锁和刚读到的 revision 1，于是继续 populate 和 unlock。当前锁：${r.get().lock.token ? `由 ${r.get().lock.token} 持有` : "空闲"}。`,
  }, (d) => { d.t = PAUSE_END; ld(d, "A").status = "resumed — still believes it owns the lock"; d.events.push({ t: PAUSE_END, label: "A resumes", kind: "pause" }); d.cmds = []; d.scriptResult = "" }, "warn")

  if (variant === "unsafe" || variant === "cas") {
    r.push("A writes v1", {
      en: `A writes its revision 1 with a plain \`HSET\` (hypothetical cache without checks). ${timing === "before" ? "It **overwrites B's revision 2**: the stale entry will now be served until the L2 TTL (180 s ± 20 %) or the next change." : "L2 now serves revision 1 although PostgreSQL is at revision 2."} A's lease ended ${(PAUSE_END - LEASE_S).toFixed(1)} s ago — a lease is not ownership.`,
      zh: `A 用普通 \`HSET\` 写入 revision 1（假设的、无任何检查的缓存）。${timing === "before" ? "它**覆盖了 B 写入的 revision 2**：这个过期条目会一直被读到，直到 L2 TTL（180 s ± 20 %）或下一次变更。" : "PostgreSQL 已经是 revision 2，L2 却在提供 revision 1。"}A 的租约在 ${(PAUSE_END - LEASE_S).toFixed(1)} 秒前就结束了——租约（Lease）不等于所有权。`,
    }, (d) => {
      d.l2.v = 1
      d.staleWrites += 1
      d.scriptResult = "HSET v=1 (stale)"
      d.events.push({ t: PAUSE_END, label: "A writes v1", kind: "bad" })
      d.cmds = ["HSET …:data v 1 b <json>   (hypothetical, no checks)"]
    }, "bad")
    if (variant === "unsafe") {
      const foreign = r.get().lock.token === "tok-B"
      r.push("A DEL", {
        en: foreign
          ? "A releases with a plain `DEL …:lock`. The key holds **tok-B**: A just deleted B's lock while B is still rebuilding. Any instance that misses now can become a second concurrent leader."
          : "A releases with a plain `DEL …:lock`. The key is gone already, so nothing happens this time — but had any other instance been rebuilding, A would have deleted its lock.",
        zh: foreign
          ? "A 用普通 `DEL …:lock` 释放。这个 key 里是 **tok-B**：A 刚刚在 B 重建期间删掉了 B 的锁。此时任何未命中的实例都可能成为第二个并发 leader。"
          : "A 用普通 `DEL …:lock` 释放。key 已经不存在，这次没有后果——但如果此时有别的实例在重建，A 就会删掉它的锁。",
      }, (d) => {
        if (d.lock.token === "tok-B") { d.foreignDeletes += 1; d.lock = { token: null, expiresAt: null }; d.lockNote = "deleted by A (not its owner)" }
        Object.assign(ld(d, "A"), { status: "done", believesOwner: false })
        d.scriptResult = `DEL → ${foreign ? 1 : 0}`
        d.cmds = [`DEL …:lock → ${foreign ? 1 : 0}`]
      }, foreign ? "bad" : "warn")
    } else {
      r.push("A rc-unlock", {
        en: `A releases with \`rc-unlock.lua\`: GET lock = ${r.get().lock.token ?? "nil"} ≠ tok-A → returns 0 and deletes nothing (the code counts \`ownershipRejected("release")\`). B's lock is safe — but the stale write already happened. Safe unlock protects the lock, not the data.`,
        zh: `A 用 \`rc-unlock.lua\` 释放：GET lock = ${r.get().lock.token ?? "nil"} ≠ tok-A → 返回 0，什么也不删（代码会记录 \`ownershipRejected("release")\`）。B 的锁是安全的——但过期写入已经发生了。安全解锁保护的是锁，而不是数据。`,
      }, (d) => {
        Object.assign(ld(d, "A"), { status: "done", believesOwner: false })
        d.scriptResult = "rc-unlock → 0"
        d.cmds = ["EVAL rc-unlock.lua 1 lock tok-A → 0"]
      }, "warn")
    }
  } else {
    r.push("LOCK_NOT_OWNED", {
      en: `A calls \`rc-populate.lua\` with revision 1, tok-A and ARGV[5]='1'. Inside the script, atomically: GET lock = ${r.get().lock.token ?? "nil"} ≠ tok-A → **LOCK_NOT_OWNED**. Nothing is written; the result is not put in L1 either.`,
      zh: `A 以 revision 1、tok-A、ARGV[5]='1' 调用 \`rc-populate.lua\`。脚本内部原子地：GET lock = ${r.get().lock.token ?? "nil"} ≠ tok-A → **LOCK_NOT_OWNED**。什么都不写，结果也不会放进 L1。`,
    }, (d) => {
      d.scriptResult = "rc-populate → LOCK_NOT_OWNED"
      d.cmds = ["EVAL rc-populate.lua 3 data fence lock 1 <json> <ttl> tok-A 1 → LOCK_NOT_OWNED"]
    }, "ok")
    r.push("fence would reject", {
      en: `And if A had come through a path without a token (e.g. a follower whose 2 s wait timed out calls \`loadAndPopulate(id, true, null)\`, so ARGV[5]='0'), the owner check is skipped but the fence is not: candidate 1 < fence 2 → **STALE_VERSION**${timing === "before" ? " (and 1 < cached 2 would be SUPERSEDED)" : ""}. The version fence is what finally protects the data.`,
      zh: `即便 A 走的是不带令牌的路径（例如 follower 等待 2 s 超时后调用 \`loadAndPopulate(id, true, null)\`，ARGV[5]='0'），所有权检查被跳过，但 fence 检查不会：候选 1 < fence 2 → **STALE_VERSION**${timing === "before" ? "（而且 1 < 已缓存的 2，也会是 SUPERSEDED）" : ""}。真正保护数据的是版本栅栏（Version Fence）。`,
    }, (d) => {
      d.scriptResult = "rc-populate (no token) → STALE_VERSION"
      d.cmds = ["EVAL rc-populate.lua 3 data fence lock 1 <json> <ttl> '' 0 → STALE_VERSION"]
    }, "ok")
    r.push("A rc-unlock", {
      en: `\`release\` runs \`rc-unlock.lua\` with tok-A → 0: ${r.get().lock.token === "tok-B" ? "B's lock stays" : "nothing to delete"}. Then \`rebuild\` tries again (origin.max-attempts = 2): ${r.get().l2.v === 2 ? "L2 already holds revision 2 → A returns it and fills L1." : "L2 still empty, the lock is B's → A becomes a follower and waits (≤ 2 s) for B's entry."}`,
      zh: `\`release\` 用 tok-A 执行 \`rc-unlock.lua\` → 0：${r.get().lock.token === "tok-B" ? "B 的锁保持不变" : "没有可删除的"}。然后 \`rebuild\` 再试一次（origin.max-attempts = 2）：${r.get().l2.v === 2 ? "L2 已有 revision 2 → A 直接返回它并填充 L1。" : "L2 仍为空，锁属于 B → A 成为 follower，等待（≤ 2 s）B 的条目。"}`,
    }, (d) => {
      Object.assign(ld(d, "A"), { status: d.l2.v === 2 ? "done — returned revision 2" : "follower — waiting for B", believesOwner: false })
      d.scriptResult = "rc-unlock → 0"
      d.cmds = ["EVAL rc-unlock.lua 1 lock tok-A → 0"]
    }, "ok")
  }

  if (timing === "after") {
    bPopulates(bDone)
    if (variant === "fenced") {
      r.push("A served v2", {
        en: "A's next poll sees B's entry: L2 hit (revision 2) → A fills its L1 and answers with fresh data.",
        zh: "A 的下一次轮询看到 B 的条目：L2 命中（revision 2）→ A 填充自己的 L1，返回最新数据。",
      }, (d) => { d.t = bDone + 0.05; ld(d, "A").status = "done — returned revision 2"; d.cmds = ["HGET …:data b → revision 2"] }, "ok")
    }
  }

  const end = r.get()
  const stale = end.l2.v !== null && end.l2.v < end.pgRevision
  r.push("result", {
    en: `End: L2 = revision ${end.l2.v ?? "—"}, PostgreSQL = revision ${end.pgRevision}, fence = ${end.l2.fence}. Stale writes: ${end.staleWrites}. Locks deleted by a non-owner: ${end.foreignDeletes}. ${variant === "fenced" ? "The real design never lets the paused leader write: ownership is checked inside the populate script and the version fence backs it up." : stale ? "L2 is left stale." : "L2 happens to be fresh again, but stale data was served in between."}`,
    zh: `结束：L2 = revision ${end.l2.v ?? "—"}，PostgreSQL = revision ${end.pgRevision}，fence = ${end.l2.fence}。过期写入：${end.staleWrites} 次。被非持有者删除的锁：${end.foreignDeletes} 次。${variant === "fenced" ? "真实设计从不让停顿后的 leader 写入：populate 脚本内部检查所有权，并由版本栅栏兜底。" : stale ? "L2 最终停留在过期数据上。" : "L2 碰巧又变回最新，但中间已经提供过过期数据。"}`,
  }, (d) => { d.t = Math.max(d.t, bDone + 0.1) }, variant === "fenced" ? "ok" : stale ? "bad" : "warn")
  return r.frames
}

function Lanes({ s }: { s: EState }) {
  const max = 11
  const x = (t: number) => 70 + (t / max) * 510
  const now = Math.min(s.t, max)
  const bar = (from: number, to: number, y: number, cls: string, labelText: string) => {
    if (s.t < from) return null
    const end = Math.min(to, now)
    return (
      <g>
        <rect x={x(from)} y={y} width={Math.max(2, x(end) - x(from))} height={12} rx={3} className={cls} />
        <text x={x(from) + 3} y={y + 10} className="sime-barlabel">{labelText}</text>
      </g>
    )
  }
  return (
    <svg className="sime-lanes" viewBox="0 0 600 120" role="img" aria-label="lease and pause timeline">
      <text x={4} y={22} className="sime-label">Leader A</text>
      <text x={4} y={52} className="sime-label">Leader B</text>
      <text x={4} y={82} className="sime-label">DB / fence</text>
      {bar(0, LEASE_S, 12, "sime-lease", "lease A")}
      {bar(PAUSE_START, PAUSE_END, 26, "sime-pause", "GC pause")}
      {bar(B_START, B_START + LEASE_S, 42, "sime-lease-b", "lease B")}
      {s.t >= COMMIT_T && <circle cx={x(COMMIT_T)} cy={78} r={5} className="sime-commit" />}
      {s.t >= RELAY_T && <rect x={x(RELAY_T) - 4} y={73} width={8} height={10} className="sime-fence" />}
      {s.events.filter((e) => e.kind === "bad" || e.kind === "write").map((e, i) => (
        <circle key={i} cx={x(e.t)} cy={e.label.startsWith("A") ? 20 : 50} r={6} className={e.kind === "bad" ? "sime-badwrite" : "sime-write"} />
      ))}
      <line x1={x(now)} y1={6} x2={x(now)} y2={92} className="sime-now" />
      {[0, 2, 4, 6, 8, 10].map((m) => <text key={m} x={x(m)} y={110} textAnchor="middle" className="sime-label">{m}s</text>)}
    </svg>
  )
}

function View({ frame }: { frame: SimFrame<EState> }) {
  const s = frame.state
  const stale = s.l2.v !== null && s.l2.v < s.pgRevision
  return (
    <div className="sime">
      <Lanes s={s} />
      <div className="sim-grid">
        <div className="sim-panel">
          <h4><T v={{ en: "Leaders", zh: "Leader" }} inline /></h4>
          <ul className="sime-leaders">
            {s.leaders.map((l) => (
              <li key={l.id} className={`${l.believesOwner && s.lock.token !== l.token ? "sime-deluded" : ""} ${l.believesOwner && s.lock.token === l.token ? "sime-owner" : ""}`}>
                <strong>{l.id}</strong> <span className="muted">(inst {l.instance}, {l.token})</span><br />
                {l.status}{l.loaded ? ` · loaded r${l.loaded}` : ""}
                {l.believesOwner && s.lock.token !== l.token && <div className="sime-flag"><T v={{ en: "believes it owns the lock — it does not", zh: "以为自己持有锁——其实没有" }} inline /></div>}
              </li>
            ))}
          </ul>
        </div>
        <div className="sim-panel">
          <h4>Redis</h4>
          <table className="sim-table">
            <tbody>
              <tr><th>…:lock</th><td className={s.lockNote.startsWith("deleted") ? "sime-bad" : ""}>{s.lock.token ? `${s.lock.token} (expires t=${s.lock.expiresAt?.toFixed(1)}s)` : `— ${s.lockNote}`}</td></tr>
              <tr><th>…:data</th><td className={stale ? "sime-bad" : ""}>{s.l2.v === null ? "—" : `revision ${s.l2.v}${stale ? " (stale)" : ""}`}</td></tr>
              <tr><th>…:fence</th><td>{s.l2.fence}</td></tr>
            </tbody>
          </table>
          {s.scriptResult && <p className="sime-result"><code>{s.scriptResult}</code></p>}
        </div>
        <div className="sim-panel">
          <h4>PostgreSQL</h4>
          <table className="sim-table"><tbody><tr><th>group_events.revision</th><td>{s.pgRevision}</td></tr></tbody></table>
          {s.cmds.length > 0 && <pre className="code sime-cmds">{s.cmds.join("\n")}</pre>}
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<EState> = {
  id: "e-lock-expiration",
  letter: "E",
  category: "distributed",
  title: { en: "Lock expiration: a lease is not ownership", zh: "锁过期：租约不等于所有权" },
  description: {
    en: "Leader A takes the rebuild lock (SET NX PX 5 s), loads revision 1, then freezes in a GC pause longer than the lease. The lock expires, leader B takes it, the data changes to revision 2, and A wakes up still believing it is the leader. Compare a plain DEL, a compare-and-delete unlock, and the real design (owner check + version fence inside the populate script).",
    zh: "Leader A 拿到重建锁（SET NX PX 5 s），读到 revision 1，然后陷入比租约更长的 GC 停顿。锁过期，Leader B 拿到锁，数据变成 revision 2，A 醒来后仍以为自己是 leader。比较普通 DEL、比较后删除（compare-and-delete）解锁，以及真实设计（populate 脚本内的所有权检查 + 版本栅栏）。",
  },
  params: [
    { kind: "select", id: "variant", label: { en: "Release / write protection", zh: "释放与写入保护" }, default: "unsafe", options: [
      { id: "unsafe", label: { en: "Unsafe DEL + plain write (hypothetical)", zh: "不安全 DEL + 普通写入（假设）" } },
      { id: "cas", label: { en: "Compare-and-delete only (hypothetical)", zh: "仅比较后删除（假设）" } },
      { id: "fenced", label: { en: "Compare-and-delete + owner check + version fence (project)", zh: "比较后删除 + 所有权检查 + 版本栅栏（项目实现）" } },
    ] },
    { kind: "select", id: "timing", label: { en: "Leader B finishes", zh: "Leader B 完成时间" }, default: "after", options: [
      { id: "after", label: { en: "after A resumes", zh: "在 A 恢复之后" } },
      { id: "before", label: { en: "before A resumes", zh: "在 A 恢复之前" } },
    ] },
  ],
  build: buildE,
  View,
  refs: ["s1.try-lock", "s1.unlock-lua", "s1.populate-lua", "s1.detail-distributed-lock", "s1.detail-release", "s1.yaml-read-cache"],
  lessonIds: ["m09-distributed-lock-lease", "m10-version-fence", "m10-stale-population"],
  simplifications: {
    en: "One fixed timeline: lease 5 s (the real `lock.lease`), a 7 s pause, relay 200 ms after the commit, B's rebuild finishing at 6.5 s or 8.0 s. The unsafe and compare-and-delete-only variants are hypothetical code (a plain HSET with no checks); the project never had them. L1 and its per-JVM watermark are left out to keep the focus on L2 and the lock (in the real code a rejected population is never put in L1). The follower's 15–60 ms polling is collapsed into one step. Clock drift between Redis and the JVMs, Redis failover and lock loss on restart are not modelled. Recorded evidence: experiment C10 (lock lease expiry) on the Performance Lab page.",
    zh: "只有一条固定时间线：租约 5 s（真实的 `lock.lease`）、7 s 停顿、提交后 200 ms relay、B 的重建在 6.5 s 或 8.0 s 完成。不安全变体和“仅比较后删除”变体是假设代码（没有任何检查的普通 HSET），项目中从未存在。为了聚焦 L2 和锁，省略了 L1 及其每 JVM 的水位线（真实代码中被拒绝的 populate 永远不会进入 L1）。follower 15–60 ms 的轮询被合并成一步。Redis 与 JVM 之间的时钟漂移、Redis 故障切换和重启后的锁丢失没有建模。录制证据：性能实验室页面上的实验 C10（锁租约过期）。",
  },
}

export default sim
