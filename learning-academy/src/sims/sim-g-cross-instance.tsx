import type { L } from "../content/schema"
import type { ParamValues, SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-g.css"

/**
 * Playground G — cross-instance L1 invalidation: transactional outbox -> relay -> Redis fence ->
 * Pub/Sub -> each JVM's Caffeine, with the L1Reconciler sweep and the L1 TTL as the recovery paths.
 * Modelled on CacheInvalidationRelay#runOnce, CacheInvalidationSubscriber#onMessage,
 * L1Reconciler#sweep and CaffeineEventCache#invalidate.
 */

export const RELAY_MS = 200 // activity.read-cache.relay.delay-ms
export const RECONCILE_MS = 3000 // activity.read-cache.reconcile.interval-ms
export const L1_TTL_S = 15 // activity.read-cache.l1.ttl
const WRITTEN_AT = [-2, -5, -1] // when each replica's L1 entry for revision 1 was written (s)
const NEXT_SWEEP = [1.4, 2.6, 0.9] // phase of each replica's fixed-delay reconciler after the commit (s)

export type GStep = "start" | "commit" | "relay" | "pubsub" | "read" | "sweep" | "ttl" | "done"
export interface GReplica { id: number; l1: number | null; l1ExpiresAt: number | null; watermark: number; missed: boolean; nextSweep: number; staleReads: number; freshReads: number; last: string }
export interface GState {
  t: number
  step: GStep
  replicas: GReplica[]
  l2: { v: number | null; fence: number }
  pgRevision: number
  outbox: { id: number; revision: number; published: boolean }[]
  message: { payload: string; delivered: number[]; missed: number[] } | null
  recovery: string
  cmds: string[]
  staleSince: number | null
  staleUntil: number | null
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

export function buildG(p: ParamValues): SimFrame<GState>[] {
  const n = Math.max(2, Math.min(3, Number(p.replicas)))
  const missed = p.missed === "r2"
  const recovery = p.recovery === "ttl" ? "ttl" : "reconciler"
  const r = recorder<GState>({
    t: 0, step: "start",
    replicas: Array.from({ length: n }, (_, i) => ({ id: i + 1, l1: 1, l1ExpiresAt: WRITTEN_AT[i] + L1_TTL_S, watermark: 1, missed: false, nextSweep: NEXT_SWEEP[i], staleReads: 0, freshReads: 0, last: "" })),
    l2: { v: 1, fence: 1 }, pgRevision: 1, outbox: [], message: null, recovery, cmds: [], staleSince: null, staleUntil: null,
  })
  const rep = (d: GState, id: number) => d.replicas[id - 1]

  /** One read on a replica through L1 -> L2 -> (rebuild). */
  const read = (d: GState, id: number) => {
    const x = rep(d, id)
    if (x.l1 !== null && x.l1ExpiresAt !== null && d.t >= x.l1ExpiresAt) { x.l1 = null; x.l1ExpiresAt = null }
    if (x.l1 !== null) {
      if (x.l1 < d.pgRevision) { x.staleReads += 1; x.last = `L1 hit → revision ${x.l1} (STALE)` } else { x.freshReads += 1; x.last = `L1 hit → revision ${x.l1}` }
      return
    }
    if (d.l2.v !== null) { x.last = `L1 miss → L2 hit → revision ${d.l2.v}` } else { d.l2.v = d.pgRevision; x.last = `L1 miss → L2 miss → rebuild → revision ${d.pgRevision} (STORED)` }
    x.l1 = d.l2.v
    x.l1ExpiresAt = d.t + L1_TTL_S
    x.watermark = Math.max(x.watermark, d.l2.v)
    if (x.l1 < d.pgRevision) x.staleReads += 1; else x.freshReads += 1
  }

  r.push("start", {
    en: `${n} replicas each hold the event in their own Caffeine L1 (revision 1, TTL ${L1_TTL_S} s, written at different times). L2 holds revision 1, fence 1. Nothing is shared between the L1 caches: each JVM must be told about a change.`,
    zh: `${n} 个副本各自在自己的 Caffeine L1 中缓存了这个活动（revision 1，TTL ${L1_TTL_S} s，写入时间不同）。L2 持有 revision 1，fence 1。各 L1 之间不共享任何东西：每个 JVM 都必须被告知变更。`,
  }, () => {})
  r.push("commit", {
    en: "t=0.0s An admin's update is handled by replica 1. In one transaction: the trigger raises revision to 2 and inserts outbox row #101 ('event', id, 2). COMMIT. Every L1 still says revision 1.",
    zh: "t=0.0s 管理员的更新由副本 1 处理。在一个事务里：触发器把 revision 提升到 2，并插入 outbox 行 #101（'event', id, 2）。提交。所有 L1 仍然是 revision 1。",
  }, (d) => {
    d.step = "commit"
    d.pgRevision = 2
    d.outbox.push({ id: 101, revision: 2, published: false })
    d.staleSince = 0
    d.cmds = ["UPDATE group_events SET … (trigger: revision → 2)", "INSERT INTO cache_invalidation_outbox … (trigger, same tx)", "COMMIT"]
  }, "warn")
  r.push("relay", {
    en: `t=${RELAY_MS / 1000}s The relay (fixed delay ${RELAY_MS} ms) on replica 1 wins \`FOR UPDATE SKIP LOCKED\` for row #101: (1) invalidate its own L1 first (watermark 2, entry removed); (2) \`rc-invalidate.lua\` → fence 1 → 2 and the revision-1 L2 entry deleted → ADVANCED_REMOVED; (3) \`PUBLISH otc:read-cache:v1:invalidate "id|2|commitMillis"\`; (4) mark the row published — all in one DB transaction.`,
    zh: `t=${RELAY_MS / 1000}s 副本 1 上的 relay（固定延迟 ${RELAY_MS} ms）用 \`FOR UPDATE SKIP LOCKED\` 拿到 #101：(1) 先让本机 L1 失效（水位线 2，删除条目）；(2) \`rc-invalidate.lua\` → fence 1 → 2，删除 revision 1 的 L2 条目 → ADVANCED_REMOVED；(3) \`PUBLISH otc:read-cache:v1:invalidate "id|2|commitMillis"\`；(4) 标记已发布——都在一个数据库事务内。`,
  }, (d) => {
    d.t = RELAY_MS / 1000
    d.step = "relay"
    const r1 = rep(d, 1)
    r1.l1 = null; r1.l1ExpiresAt = null; r1.watermark = 2
    d.l2 = { v: null, fence: 2 }
    d.outbox[0].published = true
    d.message = { payload: "id|2|commitMillis", delivered: [], missed: [] }
    d.cmds = ["SELECT … FROM cache_invalidation_outbox WHERE published_at IS NULL ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED", "l1.invalidate(id, 2)  (replica 1)", "EVAL rc-invalidate.lua 2 data fence 2 → ADVANCED_REMOVED", "PUBLISH otc:read-cache:v1:invalidate id|2|…", "UPDATE cache_invalidation_outbox SET published_at = clock_timestamp() …"]
  }, "info")
  r.push("pub/sub", {
    en: `t≈0.21s Pub/Sub fans the message out to every subscribed JVM. ${missed ? "**Replica 2 misses it** (its subscription connection was reconnecting — Pub/Sub is fire-and-forget, nothing is queued for it). " : ""}Each receiver runs \`CaffeineEventCache#invalidate(id, 2)\`: watermark → 2, an older entry removed. Replica 1 receives its own message too: a harmless no-op (monotonic).`,
    zh: `t≈0.21s Pub/Sub 把消息扇出给所有订阅的 JVM。${missed ? "**副本 2 错过了它**（它的订阅连接正在重连——Pub/Sub 是发后即忘，不会为它排队保留）。" : ""}每个接收者执行 \`CaffeineEventCache#invalidate(id, 2)\`：水位线 → 2，删除更旧的条目。副本 1 也会收到自己发的消息：无害的空操作（单调）。`,
  }, (d) => {
    d.t = 0.21
    d.step = "pubsub"
    for (const x of d.replicas) {
      if (missed && x.id === 2) { x.missed = true; d.message!.missed.push(2); continue }
      x.watermark = Math.max(x.watermark, 2)
      if (x.l1 !== null && x.l1 < 2) { x.l1 = null; x.l1ExpiresAt = null }
      d.message!.delivered.push(x.id)
    }
    if (!missed) d.staleUntil = 0.21
    d.cmds = d.replicas.map((x) => (missed && x.id === 2 ? `replica 2: (message lost)` : `replica ${x.id}: onMessage → l1.invalidate(id, 2)${x.id === 1 ? " → no-op" : ""}`))
  }, missed ? "bad" : "ok")
  r.push("reads", {
    en: `t=0.5s One read on each replica. ${missed ? "Replica 2 still has revision 1 in L1, and an L1 hit never asks Redis — it serves **stale data**. " : ""}The others miss L1; the first one rebuilds from PostgreSQL (revision 2) into L2, the next one hits L2.`,
    zh: `t=0.5s 每个副本各有一次读取。${missed ? "副本 2 的 L1 里还是 revision 1，而 L1 命中根本不会去问 Redis——它返回了**过期数据**。" : ""}其他副本 L1 未命中；第一个从 PostgreSQL（revision 2）重建到 L2，下一个直接命中 L2。`,
  }, (d) => {
    d.t = 0.5
    d.step = "read"
    for (const x of d.replicas) read(d, x.id)
    d.cmds = d.replicas.map((x) => `replica ${x.id}: ${x.last}`)
  }, missed ? "bad" : "ok")

  if (missed) {
    const r2 = r.get().replicas[1]
    if (recovery === "reconciler") {
      const sweepT = r2.nextSweep
      r.push("still stale", {
        en: `t=1.5s Replica 2 is still serving revision 1. Its L1Reconciler runs on a fixed delay of ${RECONCILE_MS} ms; the next sweep is due at t=${sweepT}s.`,
        zh: `t=1.5s 副本 2 仍在返回 revision 1。它的 L1Reconciler 以 ${RECONCILE_MS} ms 固定延迟运行；下一次扫描在 t=${sweepT}s。`,
      }, (d) => { d.t = 1.5; d.step = "read"; read(d, 2); d.cmds = [`replica 2: ${rep(d, 2).last}`] }, "bad")
      r.push("sweep", {
        en: `t=${sweepT}s Replica 2's \`L1Reconciler#sweep\`: \`residentKeys\` lists the events in its L1, one \`MGET\` reads their fences → fence 2 > entry revision 1 → \`l1.invalidate(id, 2)\` removes it (metric \`invalidationProcessed("reconcile")\`). Healed without any message.`,
        zh: `t=${sweepT}s 副本 2 的 \`L1Reconciler#sweep\`：\`residentKeys\` 列出 L1 中的活动，一次 \`MGET\` 读出它们的 fence → fence 2 > 条目 revision 1 → \`l1.invalidate(id, 2)\` 将其删除（指标 \`invalidationProcessed("reconcile")\`）。无需任何消息就修复了。`,
      }, (d) => {
        d.t = sweepT
        d.step = "sweep"
        const x = rep(d, 2)
        x.l1 = null; x.l1ExpiresAt = null; x.watermark = 2; x.missed = false
        x.last = "swept by the reconciler"
        d.staleUntil = sweepT
        d.cmds = ["MGET otc:read-cache:v1:event:{id}:fence … → 2", "entry revision 1 < fence 2 → l1.invalidate(id, 2)"]
      }, "ok")
      r.push("fresh", {
        en: `t=${(sweepT + 0.1).toFixed(1)}s The next read on replica 2 misses L1, hits L2 → revision 2. Stale window on replica 2: ${(sweepT - 0.21).toFixed(2)} s, bounded by the reconcile interval (${RECONCILE_MS / 1000} s), not by the ${L1_TTL_S} s TTL.`,
        zh: `t=${(sweepT + 0.1).toFixed(1)}s 副本 2 的下一次读取 L1 未命中、L2 命中 → revision 2。副本 2 的过期窗口：${(sweepT - 0.21).toFixed(2)} s，上限是对账间隔（${RECONCILE_MS / 1000} s），而不是 ${L1_TTL_S} s 的 TTL。`,
      }, (d) => { d.t = Number((sweepT + 0.1).toFixed(1)); d.step = "read"; read(d, 2); d.cmds = [`replica 2: ${rep(d, 2).last}`] }, "ok")
    } else {
      const exp = r2.l1ExpiresAt as number
      r.push("still stale", {
        en: `t=5.0s With the reconciler disabled (or Redis unreachable for its MGET, in which case the sweep just returns 0), nothing compares replica 2's L1 with the fence. It keeps serving revision 1.`,
        zh: `t=5.0s 对账器被关闭（或者 MGET 时 Redis 不可达，此时扫描直接返回 0），没有任何东西拿副本 2 的 L1 与 fence 比较。它继续返回 revision 1。`,
      }, (d) => { d.t = 5; d.step = "read"; read(d, 2); d.cmds = [`replica 2: ${rep(d, 2).last}`] }, "bad")
      r.push("TTL expiry", {
        en: `t=${exp}s Replica 2's entry reaches its L1 TTL (${L1_TTL_S} s after it was written at t=${WRITTEN_AT[1]}s) and Caffeine drops it. The next read misses L1, hits L2 → revision 2. Stale window: ${(exp - 0.21).toFixed(2)} s — the TTL is the last line of defence, bounding staleness at ${L1_TTL_S} s.`,
        zh: `t=${exp}s 副本 2 的条目到达 L1 TTL（在 t=${WRITTEN_AT[1]}s 写入后 ${L1_TTL_S} s），Caffeine 把它淘汰。下一次读取 L1 未命中、L2 命中 → revision 2。过期窗口：${(exp - 0.21).toFixed(2)} s——TTL 是最后一道防线，把过期时间限制在 ${L1_TTL_S} s 以内。`,
      }, (d) => {
        d.t = exp
        d.step = "ttl"
        const x = rep(d, 2)
        x.l1 = null; x.l1ExpiresAt = null; x.missed = false
        d.staleUntil = exp
        read(d, 2)
        d.cmds = ["(Caffeine expireAfterCreate: 15 s)", `replica 2: ${x.last}`]
      }, "warn")
    }
  } else {
    r.push("sweeps: nothing to do", {
      en: `t=${Math.max(...NEXT_SWEEP.slice(0, n))}s The reconcilers run on their ${RECONCILE_MS} ms schedule, read the fences (2) and find every resident entry already at revision 2: they remove nothing.`,
      zh: `t=${Math.max(...NEXT_SWEEP.slice(0, n))}s 各对账器按 ${RECONCILE_MS} ms 周期运行，读到 fence（2），发现所有驻留条目都已是 revision 2：什么也不删。`,
    }, (d) => { d.t = Math.max(...NEXT_SWEEP.slice(0, n)); d.step = "sweep"; d.cmds = ["MGET …:fence → 2 (all replicas)", "removed: 0"] }, "ok")
  }

  const end = r.get()
  const window = end.staleUntil !== null && end.staleSince !== null ? end.staleUntil - end.staleSince : 0
  r.push("result", {
    en: `End: every replica's L1 is ${end.replicas.every((x) => x.l1 === null || x.l1 === end.pgRevision) ? "empty or at revision 2" : "NOT consistent"}. Stale reads served: ${end.replicas.reduce((a, x) => a + x.staleReads, 0)}. Longest staleness after the commit: ${window.toFixed(2)} s (relay ${RELAY_MS} ms + Pub/Sub when delivered; reconcile interval ${RECONCILE_MS / 1000} s or TTL ${L1_TTL_S} s when not). The outbox guarantees the change is announced; Pub/Sub is fast but lossy; the sweep and the TTL bound the damage.`,
    zh: `结束：每个副本的 L1 都${end.replicas.every((x) => x.l1 === null || x.l1 === end.pgRevision) ? "为空或已是 revision 2" : "不一致"}。返回的过期读取：${end.replicas.reduce((a, x) => a + x.staleReads, 0)} 次。提交后最长过期时间：${window.toFixed(2)} s（送达时为 relay ${RELAY_MS} ms + Pub/Sub；未送达时为对账间隔 ${RECONCILE_MS / 1000} s 或 TTL ${L1_TTL_S} s）。outbox 保证变更一定会被宣告；Pub/Sub 快但会丢；扫描与 TTL 限定了损害范围。`,
  }, (d) => { d.step = "done"; d.cmds = [] }, missed && recovery === "ttl" ? "warn" : "ok")
  return r.frames
}

const STEPS: { id: GStep; label: string }[] = [
  { id: "commit", label: "DB + outbox" },
  { id: "relay", label: "relay → fence" },
  { id: "pubsub", label: "Pub/Sub" },
  { id: "read", label: "reads" },
  { id: "sweep", label: "reconcile" },
  { id: "ttl", label: "TTL" },
]

function View({ frame }: { frame: SimFrame<GState> }) {
  const s = frame.state
  return (
    <div className="simg">
      <svg className="simg-flow" viewBox="0 0 600 46" role="img" aria-label="invalidation pipeline">
        {STEPS.map((st, i) => {
          const x = 4 + i * 99
          return (
            <g key={st.id}>
              <rect x={x} y={6} width={90} height={30} rx={6} className={`simg-step ${s.step === st.id ? "active" : ""}`} />
              <text x={x + 45} y={25} textAnchor="middle" className="simg-steplabel">{st.label}</text>
              {i < STEPS.length - 1 && <line x1={x + 90} y1={21} x2={x + 99} y2={21} className="simg-arrow" />}
            </g>
          )
        })}
      </svg>
      <div className="simg-clock">t = {s.t.toFixed(2)} s · {s.recovery === "reconciler" ? `reconcile every ${RECONCILE_MS} ms` : "reconciler off → L1 TTL only"}</div>
      <div className="simg-row">
        {s.replicas.map((x) => {
          const stale = x.l1 !== null && x.l1 < s.pgRevision
          return (
            <div key={x.id} className={`sim-panel simg-rep ${stale ? "stale" : ""} ${x.missed ? "missed" : ""}`}>
              <h4><T v={{ en: `Replica ${x.id}`, zh: `副本 ${x.id}` }} inline /></h4>
              <div className="simg-l1">L1: {x.l1 === null ? "—" : `revision ${x.l1}`}{x.l1ExpiresAt !== null ? <span className="muted"> (expires t={x.l1ExpiresAt}s)</span> : null}</div>
              <div className="muted">watermark {x.watermark}{s.recovery === "reconciler" ? ` · next sweep t=${x.nextSweep}s` : ""}</div>
              {x.missed && <div className="simg-flag"><T v={{ en: "missed the Pub/Sub message", zh: "错过了 Pub/Sub 消息" }} inline /></div>}
              {x.last && <div className="simg-last">{x.last}</div>}
              <div className="muted">reads: {x.freshReads} fresh · <span className={x.staleReads ? "simg-bad" : ""}>{x.staleReads} stale</span></div>
            </div>
          )
        })}
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4>PostgreSQL</h4>
          <table className="sim-table"><tbody>
            <tr><th>group_events.revision</th><td>{s.pgRevision}</td></tr>
            {s.outbox.map((o) => <tr key={o.id}><th>outbox #{o.id}</th><td>revision {o.revision}, published_at {o.published ? "set" : "NULL"}</td></tr>)}
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>Redis</h4>
          <table className="sim-table"><tbody>
            <tr><th>…:data</th><td>{s.l2.v === null ? "—" : `revision ${s.l2.v}`}</td></tr>
            <tr><th>…:fence</th><td>{s.l2.fence}</td></tr>
            <tr><th>Pub/Sub</th><td>{s.message ? `"${s.message.payload}" → ${s.message.delivered.map((i) => `r${i}`).join(", ") || "…"}${s.message.missed.length ? ` · lost: ${s.message.missed.map((i) => `r${i}`).join(", ")}` : ""}` : "—"}</td></tr>
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4><T v={{ en: "Commands", zh: "命令" }} inline /></h4>
          {s.cmds.length ? <pre className="code simg-cmds">{s.cmds.join("\n")}</pre> : <p className="muted">—</p>}
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<GState> = {
  id: "g-cross-instance",
  letter: "G",
  category: "distributed",
  title: { en: "Cross-instance invalidation: outbox, Pub/Sub, anti-entropy", zh: "跨实例失效：outbox、Pub/Sub 与反熵" },
  description: {
    en: "Two or three replicas each keep their own Caffeine L1. A committed change travels: outbox row → relay → Redis fence → Pub/Sub → local invalidation. Make one replica miss the Pub/Sub message and watch it serve stale data until the L1Reconciler sweep (every 3 s) or the L1 TTL (15 s) heals it.",
    zh: "两到三个副本各自持有自己的 Caffeine L1。一次已提交的变更这样传播：outbox 行 → relay → Redis fence → Pub/Sub → 本地失效。让某个副本错过 Pub/Sub 消息，观察它返回过期数据，直到 L1Reconciler 扫描（每 3 s）或 L1 TTL（15 s）把它修复。",
  },
  params: [
    { kind: "number", id: "replicas", label: { en: "Replicas", zh: "副本数" }, min: 2, max: 3, default: 3 },
    { kind: "select", id: "missed", label: { en: "Pub/Sub delivery", zh: "Pub/Sub 投递" }, default: "r2", options: [
      { id: "none", label: { en: "Delivered to every replica", zh: "送达所有副本" } },
      { id: "r2", label: { en: "Replica 2 misses the message", zh: "副本 2 错过消息" } },
    ] },
    { kind: "select", id: "recovery", label: { en: "Recovery path", zh: "恢复路径" }, default: "reconciler", options: [
      { id: "reconciler", label: { en: "L1Reconciler sweep (3 s)", zh: "L1Reconciler 扫描（3 s）" } },
      { id: "ttl", label: { en: "TTL only (reconciler off)", zh: "仅 TTL（对账器关闭）" } },
    ] },
  ],
  build: buildG,
  View,
  refs: ["s1.relay-run-once", "s1.subscriber-on-message", "s1.reconciler-sweep", "s1.l1-invalidate", "s1.invalidate-lua", "s1.yaml-read-cache"],
  lessonIds: ["m10-invalidation-outbox", "m10-pubsub-cross-instance", "m10-anti-entropy-staleness"],
  simplifications: {
    en: "Intervals are the real defaults (relay 200 ms, reconcile 3000 ms fixed delay, L1 TTL 15 s), but the phase of each replica's reconciler and the write times of the L1 entries are chosen for illustration; the worst case for a missed message is about one reconcile interval plus one sweep. The relay is shown on replica 1; any replica may win `FOR UPDATE SKIP LOCKED`. A \"missed\" message is modelled like the lab switch `droppingInvalidations` (the subscriber ignores it). One read per replica per step; the event list cache (local epoch) and the CDC invalidation mode (Debezium instead of the relay) are not shown. Recorded evidence: experiments C07 (cross-instance invalidation) and C11 (missed invalidation) on the Performance Lab page.",
    zh: "间隔取真实默认值（relay 200 ms、对账 3000 ms 固定延迟、L1 TTL 15 s），但各副本对账器的相位和 L1 条目的写入时间是为了演示而选的；错过消息时的最坏情况约为一个对账间隔加一次扫描耗时。relay 被画在副本 1 上；任何副本都可能赢得 `FOR UPDATE SKIP LOCKED`。“错过消息”按实验室开关 `droppingInvalidations` 建模（订阅者忽略该消息）。每一步每个副本只读一次；活动列表缓存（本地 epoch）和 CDC 失效模式（用 Debezium 替代 relay）没有展示。录制证据：性能实验室页面上的实验 C07（跨实例失效）与 C11（错过失效）。",
  },
}

export default sim
