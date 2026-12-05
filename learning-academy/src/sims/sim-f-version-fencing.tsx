import type { L } from "../content/schema"
import type { ParamValues, SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-f.css"

/**
 * Playground F — the stale-population race and the version fence. Modelled on rc-populate.lua,
 * rc-invalidate.lua, the revision trigger + outbox of V4__event_revision_and_cache_outbox.sql,
 * CacheInvalidationRelay#runOnce, CaffeineEventCache (watermark) and EventDetailCache#rebuild.
 */

const COMMIT_T = 1.0
const RELAY_T = 1.2 // relay delay-ms 200

export interface FInstance { id: "A" | "B"; l1: number | null; watermark: number | null }
export interface FState {
  t: number
  fence: "on" | "off"
  resume: "afterFence" | "beforeFence"
  pg: { revision: number; outbox: { revision: number; published: boolean }[] }
  l2: { v: number | null; fence: number | null }
  lock: string | null
  instances: FInstance[]
  reader: { status: string; loaded: number | null; returned: number | null; attempts: number }
  window: boolean
  scriptResult: string
  cmds: string[]
  rejected: string[]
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

/** rc-populate.lua decision for a candidate revision (owner check omitted: the reader holds the lock here). */
export function populateDecision(candidate: number, fence: number | null, existing: number | null): string {
  if (fence === null) return "FENCE_MISSING"
  if (candidate < fence) return "STALE_VERSION"
  if (existing !== null && candidate < existing) return "SUPERSEDED"
  return candidate > fence ? "STORED_ADVANCED" : "STORED"
}

/** rc-invalidate.lua: raise the fence (never lower it) and delete an older entry. */
export function invalidateDecision(revision: number, fence: number | null, existing: number | null): { fence: number; removed: boolean; result: string } {
  const advanced = fence === null || revision > fence
  const removed = existing !== null && existing < revision
  const result = advanced && removed ? "ADVANCED_REMOVED" : advanced ? "ADVANCED" : removed ? "REMOVED" : "NOOP"
  return { fence: advanced ? revision : (fence as number), removed, result }
}

export function buildF(p: ParamValues): SimFrame<FState>[] {
  const fenced = p.fence !== "off"
  const resume = p.resume === "beforeFence" ? "beforeFence" : "afterFence"
  const resumeT = resume === "beforeFence" ? 1.1 : 1.5
  const r = recorder<FState>({
    t: 0, fence: fenced ? "on" : "off", resume,
    pg: { revision: 1, outbox: [] },
    l2: { v: null, fence: fenced ? 1 : null },
    lock: null,
    instances: [{ id: "A", l1: null, watermark: fenced ? 1 : null }, { id: "B", l1: 1, watermark: fenced ? 1 : null }],
    reader: { status: "idle", loaded: null, returned: null, attempts: 0 },
    window: false, scriptResult: "", cmds: [], rejected: [],
  })
  const inst = (d: FState, id: "A" | "B") => d.instances.find((x) => x.id === id)!

  r.push("start", {
    en: fenced
      ? "PostgreSQL: event at revision 1. L2: the data entry has expired, the fence key (no TTL) still says 1. Instance A's L1 is empty; instance B's L1 holds revision 1. A reader R on instance A misses L1 and L2."
      : "Hypothetical cache without versions: PostgreSQL at revision 1, L2 entry expired, instance B's L1 holds revision 1. Population is a plain SET and invalidation is a plain DEL (classic cache-aside). A reader R on instance A misses.",
    zh: fenced
      ? "PostgreSQL：活动处于 revision 1。L2：数据条目已过期，fence key（无 TTL）仍是 1。实例 A 的 L1 为空；实例 B 的 L1 持有 revision 1。实例 A 上的读请求 R 在 L1 和 L2 都未命中。"
      : "假设的无版本缓存：PostgreSQL 为 revision 1，L2 条目已过期，实例 B 的 L1 持有 revision 1。写缓存是普通 SET，失效是普通 DEL（经典 Cache-aside）。实例 A 上的读请求 R 未命中。",
  }, () => {})
  r.push("R loads r1", {
    en: "t=0.00s R takes the rebuild lock (SET NX PX 5000 → tok-R), double-checks L2 (miss), and loads the row: payload and revision 1 in ONE statement, so the payload can never carry a revision it does not have.",
    zh: "t=0.00s R 拿到重建锁（SET NX PX 5000 → tok-R），再次检查 L2（未命中），然后读取这一行：payload 和 revision 1 在**同一条**语句中读出，所以 payload 永远不会被贴上不属于它的 revision。",
  }, (d) => {
    d.lock = "tok-R"
    d.reader = { status: "loaded revision 1", loaded: 1, returned: null, attempts: 1 }
    d.cmds = ["SET …:lock tok-R NX PX 5000 → OK", "SELECT id, …, status, created_at, revision FROM group_events WHERE id = ? → revision 1"]
  })
  r.push("R pauses", {
    en: `t=0.01s R stops between the load and the populate (a GC pause or a slow network; the lab reproduces it deterministically with the rebuild gate \`CacheLabControls#beforePopulate\`). It will resume at t=${resumeT}s, ${resume === "beforeFence" ? "before" : "after"} the fence advance.`,
    zh: `t=0.01s R 在“读取”和“写缓存”之间停住（GC 停顿或网络变慢；实验室用重建闸门 \`CacheLabControls#beforePopulate\` 确定性地复现）。它将在 t=${resumeT}s 恢复，${resume === "beforeFence" ? "早于" : "晚于"} fence 推进。`,
  }, (d) => { d.t = 0.01; d.reader.status = "paused with revision 1"; d.cmds = [] }, "warn")
  r.push("commit r2", {
    en: `t=${COMMIT_T}s A writer changes the title. Trigger \`group_events_revision\` (BEFORE UPDATE) sets revision = 2 because a metadata column changed; trigger \`group_events_cache_outbox\` (AFTER) inserts ('event', id, 2) into \`cache_invalidation_outbox\` in the SAME transaction. COMMIT. The fence still says 1: **the pre-invalidation window opens**.`,
    zh: `t=${COMMIT_T}s 写入方修改标题。触发器 \`group_events_revision\`（BEFORE UPDATE）因为元数据列变化而把 revision 设为 2；触发器 \`group_events_cache_outbox\`（AFTER）在**同一事务**中向 \`cache_invalidation_outbox\` 插入 ('event', id, 2)。提交。fence 仍是 1：**失效前窗口（Pre-invalidation Window）打开**。`,
  }, (d) => {
    d.t = COMMIT_T
    d.pg.revision = 2
    d.pg.outbox.push({ revision: 2, published: false })
    d.window = true
    d.cmds = ["UPDATE group_events SET title = … WHERE id = ?", "  BEFORE trigger: NEW.revision := OLD.revision + 1 → 2", "  AFTER trigger: INSERT INTO cache_invalidation_outbox ('event', id, 2)", "COMMIT"]
  }, "warn")

  const relay = () => {
    const s = r.get()
    if (fenced) {
      const inv = invalidateDecision(2, s.l2.fence, s.l2.v)
      r.push("relay: fence → 2", {
        en: `t=${RELAY_T}s Relay tick (every 200 ms): \`SELECT … FOR UPDATE SKIP LOCKED\` finds the row. (1) \`l1.invalidate\` on instance A: watermark → 2${s.instances[0].l1 !== null && s.instances[0].l1 < 2 ? ", its revision-1 entry removed" : ""}. (2) \`rc-invalidate.lua\`: fence ${s.l2.fence} → ${inv.fence}${inv.removed ? ", data v=1 is older → DEL" : ""} → **${inv.result}**. (3) PUBLISH; instance B's subscriber invalidates its L1 (watermark 2). (4) \`published_at\` set. The window closes.`,
        zh: `t=${RELAY_T}s relay 轮询（每 200 ms）：\`SELECT … FOR UPDATE SKIP LOCKED\` 找到这一行。(1) 实例 A 上 \`l1.invalidate\`：水位线 → 2${s.instances[0].l1 !== null && s.instances[0].l1 < 2 ? "，删除其 revision 1 条目" : ""}。(2) \`rc-invalidate.lua\`：fence ${s.l2.fence} → ${inv.fence}${inv.removed ? "，数据 v=1 更旧 → DEL" : ""} → **${inv.result}**。(3) PUBLISH；实例 B 的订阅者让自己的 L1 失效（水位线 2）。(4) 设置 \`published_at\`。窗口关闭。`,
      }, (d) => {
        d.t = RELAY_T
        for (const x of d.instances) { x.watermark = Math.max(x.watermark ?? 0, 2); if (x.l1 !== null && x.l1 < 2) x.l1 = null }
        d.l2.fence = inv.fence
        if (inv.removed) d.l2.v = null
        d.pg.outbox[0].published = true
        d.window = false
        d.scriptResult = `rc-invalidate → ${inv.result}`
        d.cmds = ["SELECT id, resource_id, revision, created_at FROM cache_invalidation_outbox WHERE published_at IS NULL ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED", `EVAL rc-invalidate.lua 2 data fence 2 → ${inv.result}`, "PUBLISH otc:read-cache:v1:invalidate id|2|<commitMillis>", "UPDATE cache_invalidation_outbox SET published_at = clock_timestamp() …"]
      }, "ok")
    } else {
      r.push("relay: DEL", {
        en: `t=${RELAY_T}s Naive invalidation after the commit: DEL the L2 key${s.l2.v !== null ? " (removes the revision-1 entry)" : " (nothing there)"} and drop the L1 entries. There is no memory that revision 2 exists — nothing will stop an older value from being written afterwards.`,
        zh: `t=${RELAY_T}s 提交后的朴素失效：DEL 掉 L2 key${s.l2.v !== null ? "（删除 revision 1 条目）" : "（里面没有东西）"}，并清掉 L1 条目。系统没有记住“revision 2 已存在”——之后写入的旧值不会被任何东西拦住。`,
      }, (d) => {
        d.t = RELAY_T
        d.l2.v = null
        for (const x of d.instances) x.l1 = null
        d.pg.outbox[0].published = true
        d.window = false
        d.scriptResult = "DEL data"
        d.cmds = ["DEL otc:read-cache:v1:event:{id}:data", "(L1 entries removed)"]
      }, "info")
    }
  }

  const resumeAndPopulate = () => {
    const s = r.get()
    if (fenced) {
      const decision = populateDecision(1, s.l2.fence, s.l2.v)
      const stored = decision.startsWith("STORED")
      r.push(stored ? "populate r1: STORED" : "populate r1: STALE", stored
        ? {
            en: `t=${resumeT}s R resumes **inside the window**: \`rc-populate.lua\` (candidate 1, tok-R, owner check passes) → fence is still 1, 1 ≥ 1 → **${decision}**. L1 on A accepts it too (watermark 1). R answers with revision 1 — PostgreSQL is already at 2. The fence cannot know about a commit the relay has not delivered yet; this window is bounded by the relay delay (~200 ms while healthy).`,
            zh: `t=${resumeT}s R **在窗口内**恢复：\`rc-populate.lua\`（候选 1，tok-R，所有权检查通过）→ fence 仍是 1，1 ≥ 1 → **${decision}**。实例 A 的 L1 也接受了它（水位线 1）。R 返回 revision 1——而 PostgreSQL 已经是 2。fence 无法知道 relay 还没送达的提交；这个窗口的上限是 relay 延迟（健康时约 200 ms）。`,
          }
        : {
            en: `t=${resumeT}s R resumes after the fence advance. \`rc-populate.lua\` (candidate 1, tok-R): owner check passes (the 5 s lease is still R's), then candidate 1 < fence 2 → **STALE_VERSION**. Nothing is written to L2 and the result is not put in L1 (A's watermark is 2 anyway).`,
            zh: `t=${resumeT}s R 在 fence 推进之后恢复。\`rc-populate.lua\`（候选 1，tok-R）：所有权检查通过（5 s 租约仍属于 R），然后候选 1 < fence 2 → **STALE_VERSION**。不写入 L2，结果也不放进 L1（A 的水位线本来就是 2）。`,
          }, (d) => {
        d.t = resumeT
        d.scriptResult = `rc-populate → ${decision}`
        d.cmds = [`EVAL rc-populate.lua 3 data fence lock 1 <json> <ttl> tok-R 1 → ${decision}`]
        if (stored) {
          d.l2.v = 1
          const a = inst(d, "A")
          if (a.watermark === null || 1 >= a.watermark) { a.l1 = 1; a.watermark = Math.max(a.watermark ?? 0, 1) }
          d.reader.status = "returned revision 1 (stale, inside the window)"
          d.reader.returned = 1
          d.lock = null
          d.cmds.push("EVAL rc-unlock.lua 1 lock tok-R → 1")
        } else {
          d.rejected.push(decision)
          d.reader.status = "population rejected — retrying"
        }
      }, stored ? "warn" : "ok")
      if (!stored) {
        r.push("retry → r2", {
          en: `\`release\` (rc-unlock → 1), then \`EventDetailCache#rebuild\` loops (attempt 2 of origin.max-attempts = 2): L2 miss → lock again → load → revision 2 → \`rc-populate\` → STORED → L1 \`putIfNewer\` accepts 2. R answers with fresh data.`,
          zh: `\`release\`（rc-unlock → 1），然后 \`EventDetailCache#rebuild\` 进入下一轮（origin.max-attempts = 2 中的第 2 次）：L2 未命中 → 再次加锁 → 读取 → revision 2 → \`rc-populate\` → STORED → L1 \`putIfNewer\` 接受 2。R 返回最新数据。`,
        }, (d) => {
          d.t = resumeT + 0.02
          d.l2.v = 2
          inst(d, "A").l1 = 2
          d.reader = { status: "returned revision 2", loaded: 2, returned: 2, attempts: 2 }
          d.lock = null
          d.scriptResult = "rc-populate → STORED"
          d.cmds = ["EVAL rc-unlock.lua 1 lock tok-R → 1", "SET …:lock tok-R2 NX PX 5000 → OK", "SELECT … revision → 2", "EVAL rc-populate.lua 3 data fence lock 2 <json> <ttl> tok-R2 1 → STORED", "EVAL rc-unlock.lua 1 lock tok-R2 → 1"]
        }, "ok")
      }
    } else {
      r.push("SET r1", {
        en: `t=${resumeT}s R resumes and writes its revision 1 with a plain SET${resume === "afterFence" ? " — **after** the invalidation already ran. The stale value now sits in L2 for its whole TTL (180 s ± 20 %) and every instance that misses L1 will read it." : ", inside the window."} A's L1 takes it as well.`,
        zh: `t=${resumeT}s R 恢复，用普通 SET 写入 revision 1${resume === "afterFence" ? "——**在**失效已经执行**之后**。这个过期值会在 L2 中停留整个 TTL（180 s ± 20 %），所有 L1 未命中的实例都会读到它。" : "，发生在窗口内。"}A 的 L1 也存了它。`,
      }, (d) => {
        d.t = resumeT
        d.l2.v = 1
        inst(d, "A").l1 = 1
        d.reader = { ...d.reader, status: "returned revision 1", returned: 1 }
        d.lock = null
        d.scriptResult = "SET data v=1"
        d.cmds = ["HSET …:data v 1 b <json>   (hypothetical, no fence)", "DEL …:lock"]
      }, resume === "afterFence" ? "bad" : "warn")
    }
  }

  if (resume === "beforeFence") { resumeAndPopulate(); relay() } else { relay(); resumeAndPopulate() }

  const end = r.get()
  const l2Stale = end.l2.v !== null && end.l2.v < end.pg.revision
  const l1Stale = end.instances.some((x) => x.l1 !== null && x.l1 < end.pg.revision)
  r.push("result", {
    en: fenced
      ? `End: PostgreSQL revision ${end.pg.revision}, L2 ${end.l2.v === null ? "empty" : `revision ${end.l2.v}`}, fence ${end.l2.fence}; no cached copy older than the database. ${resume === "beforeFence" ? "Protection is not instant: a read between the commit and the fence advance can still be stale, but rc-invalidate removed the stale entry the moment the fence advanced." : "After the fence advanced, a population carrying an older revision can never be stored, however long the writer was paused."}`
      : `End: PostgreSQL revision ${end.pg.revision}, L2 ${end.l2.v === null ? "empty" : `revision ${end.l2.v}`}${l2Stale || l1Stale ? " — **stale**, and nothing will repair it before the TTL" : " — fresh only because the stale SET happened before the DEL"}. Without a version, "delete on change" loses to a slow reader.`,
    zh: fenced
      ? `结束：PostgreSQL revision ${end.pg.revision}，L2 ${end.l2.v === null ? "为空" : `revision ${end.l2.v}`}，fence ${end.l2.fence}；没有任何缓存副本比数据库旧。${resume === "beforeFence" ? "保护不是瞬时的：提交与 fence 推进之间的读取仍可能过期，但 fence 推进的同时 rc-invalidate 就删除了过期条目。" : "fence 推进之后，带着旧 revision 的写缓存永远不会被存储，不论写入方停顿多久。"}`
      : `结束：PostgreSQL revision ${end.pg.revision}，L2 ${end.l2.v === null ? "为空" : `revision ${end.l2.v}`}${l2Stale || l1Stale ? "——**已过期**，在 TTL 到期前没有任何机制会修复它" : "——之所以是新的，只是因为过期的 SET 恰好发生在 DEL 之前"}。没有版本号时，“变更即删除”会输给一个慢读者。`,
  }, (d) => { d.cmds = [] }, fenced ? "ok" : l2Stale || l1Stale ? "bad" : "warn")
  return r.frames
}

function View({ frame }: { frame: SimFrame<FState> }) {
  const s = frame.state
  const rev = s.pg.revision
  const cls = (v: number | null) => (v === null ? "simf-empty" : v < rev ? "simf-stale" : "simf-fresh")
  return (
    <div className="simf">
      <div className={`simf-banner ${s.window ? "open" : ""}`}>
        t = {s.t.toFixed(2)} s · {s.window
          ? <T v={{ en: "pre-invalidation window OPEN: committed, fence not yet advanced", zh: "失效前窗口打开：已提交，fence 尚未推进" }} inline />
          : <T v={{ en: "no invalidation pending", zh: "没有待处理的失效" }} inline />}
      </div>
      <div className="simf-layers">
        <div className="sim-panel">
          <h4>L1 · Caffeine</h4>
          {s.instances.map((x) => (
            <div key={x.id} className={`simf-cell ${cls(x.l1)}`}>
              <strong><T v={{ en: `Instance ${x.id}`, zh: `实例 ${x.id}` }} inline /></strong>: {x.l1 === null ? "—" : `revision ${x.l1}`}
              {s.fence === "on" && <span className="muted"> · watermark {x.watermark ?? "—"}</span>}
            </div>
          ))}
        </div>
        <div className="sim-panel">
          <h4>L2 · Redis</h4>
          <div className={`simf-cell ${cls(s.l2.v)}`}>…:data v = {s.l2.v ?? "—"}</div>
          <div className="simf-cell">…:fence = {s.fence === "on" ? s.l2.fence : <T v={{ en: "(none — fence off)", zh: "（无——fence 关闭）" }} inline />}</div>
          <div className="simf-cell">…:lock = {s.lock ?? "—"}</div>
          {s.scriptResult && <div className="simf-result"><code>{s.scriptResult}</code></div>}
        </div>
        <div className="sim-panel">
          <h4>L3 · PostgreSQL</h4>
          <div className="simf-cell simf-fresh">group_events.revision = {rev}</div>
          {s.pg.outbox.map((o, i) => (
            <div key={i} className="simf-cell">cache_invalidation_outbox: revision {o.revision}, published_at {o.published ? "set" : "NULL"}</div>
          ))}
        </div>
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4><T v={{ en: "Reader R (instance A)", zh: "读请求 R（实例 A）" }} inline /></h4>
          <p>{s.reader.status}</p>
          {s.reader.returned !== null && <p className={s.reader.returned < rev ? "simf-stale-text" : "simf-fresh-text"}><T v={{ en: `answered with revision ${s.reader.returned}`, zh: `返回了 revision ${s.reader.returned}` }} inline /></p>}
          {s.rejected.length > 0 && <p className="muted">rejected: {s.rejected.join(", ")}</p>}
        </div>
        <div className="sim-panel">
          <h4><T v={{ en: "Commands", zh: "命令" }} inline /></h4>
          {s.cmds.length ? <pre className="code simf-cmds">{s.cmds.join("\n")}</pre> : <p className="muted">—</p>}
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<FState> = {
  id: "f-version-fencing",
  letter: "F",
  category: "distributed",
  title: { en: "Version fencing: stopping a stale rebuild", zh: "版本栅栏：拦住过期的重建" },
  description: {
    en: "A reader loads revision 1 and pauses; a writer commits revision 2; the relay advances the fence; the reader wakes up and tries to cache revision 1. Toggle the fence and the resume timing to see STALE_VERSION, the retry that returns revision 2, and the honest limit: the window between the commit and the fence advance.",
    zh: "读请求读到 revision 1 后停住；写入方提交 revision 2；relay 推进 fence；读请求醒来后想把 revision 1 写进缓存。切换 fence 开关和恢复时机，观察 STALE_VERSION、返回 revision 2 的重试，以及诚实的局限：提交与 fence 推进之间的窗口。",
  },
  params: [
    { kind: "select", id: "fence", label: { en: "Version fence", zh: "版本栅栏" }, default: "on", options: [
      { id: "on", label: { en: "On (rc-populate / rc-invalidate, project)", zh: "开启（rc-populate / rc-invalidate，项目实现）" } },
      { id: "off", label: { en: "Off (plain SET + DEL, hypothetical)", zh: "关闭（普通 SET + DEL，假设）" } },
    ] },
    { kind: "select", id: "resume", label: { en: "Reader resumes", zh: "读请求恢复时机" }, default: "afterFence", options: [
      { id: "afterFence", label: { en: "after the fence advance (t=1.5 s)", zh: "fence 推进之后（t=1.5 s）" } },
      { id: "beforeFence", label: { en: "inside the window (t=1.1 s)", zh: "窗口内（t=1.1 s）" } },
    ] },
  ],
  build: buildF,
  View,
  refs: ["s1.populate-lua", "s1.invalidate-lua", "s1.v4-revision-trigger", "s1.relay-run-once", "s1.detail-rebuild", "s1.l1-put-if-newer", "s1.lab-gate"],
  lessonIds: ["m10-stale-population", "m10-version-fence", "m10-invalidation-outbox"],
  simplifications: {
    en: "Two instances, one event, one fixed timeline (commit at 1.0 s, relay tick at 1.2 s from the 200 ms `relay.delay-ms`). The relay is shown running on instance A; in reality any instance may win `FOR UPDATE SKIP LOCKED`. The reader holds the lock throughout, so the owner check in rc-populate passes and the fence is the deciding check. \"Fence off\" is a hypothetical classic cache-aside (SET on read, DEL on change) with no L1 watermark either. Fence recovery (FENCE_MISSING → re-read the revision → rc-init-fence) and Redis outages are not shown. Revisions are compared as decimal strings in the scripts; small integers here. Recorded evidence: experiment C06 (stale rebuild race) on the Performance Lab page.",
    zh: "两个实例、一个活动、一条固定时间线（1.0 s 提交，1.2 s relay 轮询，来自 200 ms 的 `relay.delay-ms`）。relay 被画成在实例 A 上运行；实际上任何实例都可能赢得 `FOR UPDATE SKIP LOCKED`。读请求全程持有锁，所以 rc-populate 中的所有权检查通过，起决定作用的是 fence。“fence 关闭”是假设的经典 Cache-aside（读时 SET、变更时 DEL），也没有 L1 水位线。fence 恢复（FENCE_MISSING → 重新读取 revision → rc-init-fence）和 Redis 故障没有展示。脚本中 revision 以十进制字符串比较；这里用小整数。录制证据：性能实验室页面上的实验 C06（过期重建竞态）。",
  },
}

export default sim
