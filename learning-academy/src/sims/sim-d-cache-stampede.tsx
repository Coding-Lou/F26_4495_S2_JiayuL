import type { L } from "../content/schema"
import type { ParamValues, SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-d.css"

/**
 * Playground D — cache stampede on one hot event, modelled on EventDetailCache
 * (resolveThroughLayers -> LocalSingleFlight -> rebuild -> rebuildWithDistributedLock) and the
 * four lab strategies of CacheLabControls.Strategy.
 */

export const BULKHEAD = 8 // activity.read-cache.origin.max-concurrent (per JVM)
const LEASE_MS = 5000 // activity.read-cache.lock.lease
const FOLLOWER_WAIT_MS = 2000 // activity.read-cache.lock.follower-wait
const LOCAL_FOLLOWER_WAIT_MS = 5000 // ReadCacheProperties.Origin.localFollowerWait default
const ACQUIRE_TIMEOUT_MS = 3000 // ReadCacheProperties.Origin.acquireTimeout default
const POLL_MAX_MS = 60 // ReadCacheProperties.Lock.pollMax default
const REV = 7

export type DRole = "idle" | "l1-hit" | "rebuilding" | "local-leader" | "dist-leader" | "dist-follower" | "done"
export interface DInstance {
  id: number
  readers: number
  l1: "empty" | "expired" | "v7"
  role: DRole
  localFollowers: number
  waiting: string
  served: { l1: number; l2: number; origin: number; coalesced: number }
}
export interface DState {
  variant: string
  cacheState: string
  t: number
  instances: DInstance[]
  redis: { data: "empty" | "expired" | "v7"; fence: number; lock: string | null }
  originLoads: number
  l2Gets: number
  populates: string[]
  expected: number
  cmds: string[]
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

/** Readers spread round-robin over the instances (a load balancer). */
export function split(readers: number, instances: number): number[] {
  return Array.from({ length: instances }, (_, i) => Math.floor(readers / instances) + (i < readers % instances ? 1 : 0))
}

/** The number of PostgreSQL origin loads each strategy needs for one burst on one key. */
export function expectedOriginLoads(variant: string, cacheState: string, readers: number, instances: number): number {
  const used = split(readers, instances).filter((n) => n > 0).length
  if (variant === "uncached") return readers
  if (cacheState !== "cold") return 0
  if (variant === "uncoalesced") return readers
  if (variant === "local") return used
  return 1
}

export function buildD(p: ParamValues): SimFrame<DState>[] {
  const variant = String(p.variant)
  const cacheState = String(p.cacheState)
  const readers = Math.max(1, Math.min(200, Number(p.readers)))
  const instancesN = Math.max(1, Math.min(3, Number(p.instances)))
  const delay = Math.max(20, Math.min(1000, Number(p.delay)))
  const per = split(readers, instancesN)
  const l1Init: DInstance["l1"] = cacheState === "warm" ? "v7" : cacheState === "expired" ? "expired" : "empty"
  const l2Init: DState["redis"]["data"] = cacheState === "cold" ? "empty" : "v7"
  const expected = expectedOriginLoads(variant, cacheState, readers, instancesN)
  const r = recorder<DState>({
    variant, cacheState, t: 0,
    instances: per.map((n, i) => ({ id: i + 1, readers: n, l1: l1Init, role: "idle", localFollowers: 0, waiting: "", served: { l1: 0, l2: 0, origin: 0, coalesced: 0 } })),
    redis: { data: l2Init, fence: REV, lock: null }, originLoads: 0, l2Gets: 0, populates: [], expected, cmds: [],
  })
  const active = (d: DState) => d.instances.filter((x) => x.readers > 0)
  const waves = (n: number) => Math.ceil(n / BULKHEAD)

  const stateText: Record<string, L> = {
    cold: { en: "cold: L1 and L2 hold no entry (after a deploy or an eviction); the fence key still says revision 7", zh: "冷缓存：L1 和 L2 都没有条目（部署或淘汰之后）；fence 仍记录 revision 7" },
    warm: { en: "warm: every instance's L1 holds revision 7", zh: "热缓存：每个实例的 L1 都持有 revision 7" },
    expired: { en: "expired: L1 entries passed their 15 s TTL, the L2 entry (180 s ± 20 %) is still valid", zh: "已过期：L1 条目超过 15 s TTL，L2 条目（180 s ± 20 %）仍有效" },
  }
  r.push("burst", {
    en: `${readers} readers ask for the same event at the same moment, spread over ${instancesN} instance(s): ${per.join(" / ")}. Cache state — ${stateText[cacheState].en}. Model only: the counters are what the strategy implies, not a measurement.`,
    zh: `${readers} 个读请求在同一时刻请求同一个活动，分布在 ${instancesN} 个实例上：${per.join(" / ")}。缓存状态——${stateText[cacheState].zh}。这只是模型：计数是由策略推导出来的，不是测量结果。`,
  }, () => {})

  // ---- UNCACHED: every read is an origin load through the bulkhead
  if (variant === "uncached") {
    const maxWaves = Math.max(...per.map(waves))
    r.push("origin ×" + readers, {
      en: `Strategy UNCACHED: every read calls \`origin.loadDetail\`. The per-JVM bulkhead lets ${BULKHEAD} run at a time, so the busiest instance needs ${maxWaves} wave(s) ≈ ${maxWaves * delay} ms.${maxWaves * delay > ACQUIRE_TIMEOUT_MS ? ` That exceeds the 3 s acquire-timeout: in the real code the late ones would be refused (CacheOriginSaturatedException) — this model still counts them as requests.` : ""}`,
      zh: `策略 UNCACHED：每次读取都调用 \`origin.loadDetail\`。每个 JVM 的隔板（Bulkhead）一次只放行 ${BULKHEAD} 个，所以最忙的实例需要 ${maxWaves} 波 ≈ ${maxWaves * delay} ms。${maxWaves * delay > ACQUIRE_TIMEOUT_MS ? "这超过了 3 s 的 acquire-timeout：真实代码中靠后的请求会被拒绝（CacheOriginSaturatedException）——本模型仍把它们计为请求。" : ""}`,
    }, (d) => {
      d.t = maxWaves * delay
      d.originLoads = readers
      for (const x of active(d)) { x.role = "rebuilding"; x.served.origin = x.readers; x.waiting = `${waves(x.readers)} wave(s) of ≤ ${BULKHEAD}` }
      d.cmds = ["SELECT id, …, revision FROM group_events WHERE id = ?   × " + readers]
    }, "bad")
    r.push("result", {
      en: `Origin loads = ${readers} = readers. Nothing is shared between requests; the database pays for every read.`,
      zh: `源加载次数 = ${readers} = 读请求数。请求之间什么也不共享；数据库为每一次读取买单。`,
    }, (d) => { for (const x of active(d)) { x.role = "done"; x.waiting = "" } d.cmds = [] }, "bad")
    return r.frames
  }

  // ---- L0/L1
  if (cacheState === "warm") {
    r.push("L1 hit", {
      en: "Each reader checks L0 (request scope), then L1 (Caffeine): hit. Served from local memory, no network call at all.",
      zh: "每个读请求先查 L0（请求作用域），再查 L1（Caffeine）：命中。直接从本地内存返回，不需要任何网络调用。",
    }, (d) => { d.t = 0; for (const x of active(d)) { x.role = "l1-hit"; x.served.l1 = x.readers } }, "ok")
    r.push("result", {
      en: `Origin loads = 0, L2 reads = 0, whatever the strategy (${variant}). Coalescing only matters on a miss.`,
      zh: `源加载 = 0，L2 读取 = 0，与策略（${variant}）无关。合并请求只在未命中时才有意义。`,
    }, (d) => { for (const x of active(d)) x.role = "done" }, "ok")
    return r.frames
  }
  r.push("L1 miss", {
    en: `L0 empty, L1 ${cacheState === "expired" ? "entry expired" : "empty"} on every instance → miss for all ${readers} readers.`,
    zh: `L0 为空，每个实例的 L1 ${cacheState === "expired" ? "条目已过期" : "为空"} → ${readers} 个读请求全部未命中。`,
  }, (d) => { d.t = 1; for (const x of active(d)) x.l1 = "empty" }, "warn")

  // ---- UNCOALESCED: every reader rebuilds on its own
  if (variant === "uncoalesced") {
    r.push(`L2 GET ×${readers}`, {
      en: `Strategy UNCOALESCED: no single-flight, so every reader runs \`rebuild\` itself: ${readers} \`HGET data b\` calls. ${cacheState === "expired" ? "L2 hits: each reader fills L1 (putIfNewer)." : "All miss."}`,
      zh: `策略 UNCOALESCED：没有单飞（Single-flight），每个读请求自己执行 \`rebuild\`：${readers} 次 \`HGET data b\`。${cacheState === "expired" ? "L2 命中：每个请求都去填充 L1（putIfNewer）。" : "全部未命中。"}`,
    }, (d) => {
      d.t = 2
      d.l2Gets = readers
      for (const x of active(d)) {
        x.role = "rebuilding"
        if (cacheState === "expired") { x.served.l2 = x.readers; x.l1 = "v7" }
      }
      d.cmds = [`HGET otc:read-cache:v1:event:{id}:data b   × ${readers}`]
    }, cacheState === "expired" ? "warn" : "bad")
    if (cacheState === "cold") {
      const maxWaves = Math.max(...per.map(waves))
      r.push(`origin ×${readers}`, {
        en: `Each of the ${readers} readers calls \`loadAndPopulate\` → \`origin.loadDetail\`: ${readers} identical SELECTs for the same row — the thundering herd. Per instance only ${BULKHEAD} run at once (bulkhead), so the rest queue: ~${maxWaves} wave(s) ≈ ${maxWaves * delay} ms.${maxWaves * delay > ACQUIRE_TIMEOUT_MS ? " Waits beyond the 3 s acquire-timeout would be refused in the real code (not modelled)." : ""}`,
        zh: `${readers} 个读请求各自调用 \`loadAndPopulate\` → \`origin.loadDetail\`：对同一行发出 ${readers} 条相同的 SELECT——惊群效应（Thundering Herd）。每个实例最多同时 ${BULKHEAD} 个（隔板），其余排队：约 ${maxWaves} 波 ≈ ${maxWaves * delay} ms。${maxWaves * delay > ACQUIRE_TIMEOUT_MS ? "超过 3 s acquire-timeout 的等待在真实代码中会被拒绝（未建模）。" : ""}`,
      }, (d) => {
        d.t = 2 + maxWaves * delay
        d.originLoads = readers
        for (const x of active(d)) x.served.origin = x.readers
        d.cmds = [`SELECT …, revision FROM group_events WHERE id = ?   × ${readers}`]
      }, "bad")
      r.push(`populate ×${readers}`, {
        en: `${readers} \`rc-populate.lua\` calls without a lock token: the first returns STORED, the others STORED too (same revision ${REV}: not lower than the fence, not lower than the cached entry). Correct, but ${readers - 1} of them were wasted work.`,
        zh: `${readers} 次不带锁令牌的 \`rc-populate.lua\`：第一次返回 STORED，其余也都是 STORED（同为 revision ${REV}：不低于 fence，也不低于已缓存条目）。结果正确，但其中 ${readers - 1} 次是白做的。`,
      }, (d) => {
        d.t += 1
        d.redis.data = "v7"
        d.populates = [`STORED × ${readers}`]
        for (const x of active(d)) x.l1 = "v7"
        d.cmds = [`EVAL rc-populate.lua 3 data fence lock ${REV} <json> <ttl> '' 0   × ${readers}`]
      }, "warn")
    }
    r.push("result", {
      en: `Origin loads = ${r.get().originLoads} (expected ${expected}${cacheState === "cold" ? " = readers" : ""}); L2 reads = ${r.get().l2Gets}. Caching alone does not protect the database from a burst of misses on one key.`,
      zh: `源加载 = ${r.get().originLoads}（预期 ${expected}${cacheState === "cold" ? " = 读请求数" : ""}）；L2 读取 = ${r.get().l2Gets}。仅有缓存并不能在同一个 key 的一波未命中中保护数据库。`,
    }, (d) => { for (const x of active(d)) x.role = "done" }, cacheState === "cold" ? "bad" : "warn")
    return r.frames
  }

  // ---- LOCAL single-flight (both "local" and "distributed")
  const used = per.filter((n) => n > 0).length
  r.push("local single-flight", {
    en: `\`LocalSingleFlight#execute\`: per instance the first caller \`putIfAbsent\`s a CompletableFuture and becomes the LEADER; the other ${readers - used} caller(s) find it and become FOLLOWERS, waiting on that future (bounded by the 5 s local follower wait). ${used} leader(s) in total.`,
    zh: `\`LocalSingleFlight#execute\`：每个实例中第一个调用者用 \`putIfAbsent\` 放入 CompletableFuture，成为 LEADER；其余 ${readers - used} 个调用者发现它，成为 FOLLOWER，在这个 future 上等待（上限为 5 s 的本地等待）。共 ${used} 个 leader。`,
  }, (d) => {
    d.t = 1
    for (const x of active(d)) { x.role = "local-leader"; x.localFollowers = x.readers - 1; x.waiting = x.readers > 1 ? `${x.readers - 1} local follower(s) wait ≤ ${LOCAL_FOLLOWER_WAIT_MS} ms` : "" }
  }, "info")
  r.push(`L2 GET ×${used}`, {
    en: `Only the ${used} leader(s) read L2 (\`HGET data b\`). ${cacheState === "expired" ? "Hit: each leader fills its L1, its followers share the value. Done." : "Miss."}`,
    zh: `只有 ${used} 个 leader 读取 L2（\`HGET data b\`）。${cacheState === "expired" ? "命中：每个 leader 填充自己的 L1，follower 共享结果。结束。" : "未命中。"}`,
  }, (d) => {
    d.t = 2
    d.l2Gets = used
    d.cmds = [`HGET otc:read-cache:v1:event:{id}:data b   × ${used}`]
    if (cacheState === "expired") for (const x of active(d)) { x.l1 = "v7"; x.served.l2 = 1; x.served.coalesced = x.readers - 1; x.waiting = ""; x.localFollowers = 0 }
  }, cacheState === "expired" ? "ok" : "warn")

  if (cacheState === "cold" && variant === "local") {
    r.push(`origin ×${used}`, {
      en: `Strategy LOCAL_SINGLE_FLIGHT has no distributed lock: each instance's leader runs \`loadAndPopulate\` → ${used} origin load(s), one per instance, not one per reader.`,
      zh: `策略 LOCAL_SINGLE_FLIGHT 没有分布式锁：每个实例的 leader 执行 \`loadAndPopulate\` → ${used} 次源加载，每个实例一次，而不是每个请求一次。`,
    }, (d) => { d.t = 3 + delay; d.originLoads = used; for (const x of active(d)) x.served.origin = 1; d.cmds = [`SELECT …, revision FROM group_events WHERE id = ?   × ${used}`] }, used > 1 ? "warn" : "ok")
    r.push(`populate ×${used}`, {
      en: `${used} tokenless \`rc-populate.lua\` call(s): STORED${used > 1 ? " each (same revision)" : ""}. Each leader fills its L1 and completes its future; the local followers wake up with the value.`,
      zh: `${used} 次不带令牌的 \`rc-populate.lua\`：${used > 1 ? "每次都" : ""} STORED（同一 revision）。每个 leader 填充自己的 L1 并完成 future；本地 follower 被唤醒并拿到结果。`,
    }, (d) => {
      d.t += 1
      d.redis.data = "v7"
      d.populates = [`STORED × ${used}`]
      for (const x of active(d)) { x.l1 = "v7"; x.served.coalesced = x.readers - 1; x.localFollowers = 0; x.waiting = "" }
      d.cmds = [`EVAL rc-populate.lua … '' 0   × ${used}`]
    }, "ok")
  }

  if (cacheState === "cold" && variant === "distributed") {
    const followers = used - 1
    r.push("SET NX PX", {
      en: `Strategy FULL: each leader calls \`tryLock\` = \`SET lock <random token> NX PX ${LEASE_MS}\`. Instance 1 wins and becomes the distributed leader.${followers ? ` The other ${followers} leader(s) get nil and become distributed followers: they poll L2 every 15–60 ms (jitter) for at most ${FOLLOWER_WAIT_MS} ms, retrying the lock in case the holder died.` : ""}`,
      zh: `策略 FULL：每个 leader 调用 \`tryLock\` = \`SET lock <随机令牌> NX PX ${LEASE_MS}\`。实例 1 抢到锁，成为分布式 leader。${followers ? `其余 ${followers} 个 leader 得到 nil，成为分布式 follower：每 15–60 ms（带抖动）轮询一次 L2，最多等 ${FOLLOWER_WAIT_MS} ms，同时重试加锁，以防持锁者已经死掉。` : ""}`,
    }, (d) => {
      d.t = 3
      d.redis.lock = "inst-1:token-a1f3"
      d.instances[0].role = "dist-leader"
      for (const x of active(d).slice(1)) { x.role = "dist-follower"; x.waiting = `polling L2, bound ${FOLLOWER_WAIT_MS} ms` + (x.readers > 1 ? `; ${x.readers - 1} local follower(s) behind it` : "") }
      d.cmds = [`SET otc:read-cache:v1:event:{id}:lock token-a1f3 NX PX ${LEASE_MS} → OK (inst 1)`, ...active(d).slice(1).map((x) => `SET … NX PX ${LEASE_MS} → nil (inst ${x.id})`)]
    }, "info")
    r.push("origin ×1", {
      en: `The lock holder double-checks L2 (still a miss), then runs ONE origin load: payload and revision ${REV} from the same row in one statement (~${delay} ms).`,
      zh: `持锁者在锁内再次检查 L2（仍未命中），然后只执行一次源加载：在一条语句中从同一行读出 payload 和 revision ${REV}（约 ${delay} ms）。`,
    }, (d) => { d.t = 4 + delay; d.l2Gets += 1; d.originLoads = 1; d.instances[0].served.origin = 1; d.cmds = ["HGET … data b → nil (double check under the lock)", "SELECT …, revision FROM group_events WHERE id = ?   × 1"] }, "ok")
    r.push("populate + unlock", {
      en: `\`rc-populate.lua\` with the token and ARGV[5]='1': GET lock = own token → owner check passes; revision ${REV} ≥ fence ${REV} → STORED. Then \`release\` runs \`rc-unlock.lua\` (compare-and-delete) → 1. Instance 1 fills its L1.`,
      zh: `带令牌、ARGV[5]='1' 调用 \`rc-populate.lua\`：GET lock = 自己的令牌 → 所有权检查通过；revision ${REV} ≥ fence ${REV} → STORED。然后 \`release\` 执行 \`rc-unlock.lua\`（比较后删除）→ 1。实例 1 填充自己的 L1。`,
    }, (d) => {
      d.t += 2
      d.redis.data = "v7"
      d.redis.lock = null
      d.populates = ["STORED × 1"]
      d.instances[0].l1 = "v7"
      d.cmds = [`EVAL rc-populate.lua 3 data fence lock ${REV} <json> <ttl> token-a1f3 1 → STORED`, "EVAL rc-unlock.lua 1 lock token-a1f3 → 1"]
    }, "ok")
    r.push("followers served", {
      en: `${followers ? `The ${followers} distributed follower(s) see the entry on their next poll (≤ ${POLL_MAX_MS} ms later): L2 hit → fill their own L1. ` : ""}Every local follower wakes up with its leader's value. Waits were ~${delay} ms, well under the ${FOLLOWER_WAIT_MS} ms bound, so nobody fell back to the origin.`,
      zh: `${followers ? `${followers} 个分布式 follower 在下一次轮询（≤ ${POLL_MAX_MS} ms 后）看到条目：L2 命中 → 填充各自的 L1。` : ""}每个本地 follower 都拿到 leader 的结果被唤醒。等待约 ${delay} ms，远低于 ${FOLLOWER_WAIT_MS} ms 上限，所以没有人退回去查源。`,
    }, (d) => {
      d.t += POLL_MAX_MS
      d.l2Gets += followers
      d.cmds = followers ? [`HGET … data b → hit   × ${followers}`] : []
      d.instances.forEach((x, i) => {
        if (x.readers === 0) return
        x.l1 = "v7"
        if (i > 0) x.served.l2 = 1
        x.served.coalesced = x.readers - 1
        x.localFollowers = 0
        x.waiting = ""
      })
    }, "ok")
  }

  const end = r.get()
  r.push("result", {
    en: `Origin loads = ${end.originLoads} (expected ${expected}: ${cacheState === "cold" ? (variant === "local" ? "one per instance" : "one in total") : "the L2 entry absorbed the burst"}); L2 reads = ${end.l2Gets}. The recorded C04 (stampede) and C05 (multi-instance single-flight) runs on the Performance Lab page measure this on the real service.`,
    zh: `源加载 = ${end.originLoads}（预期 ${expected}：${cacheState === "cold" ? (variant === "local" ? "每个实例一次" : "总共一次") : "L2 条目吸收了这一波请求"}）；L2 读取 = ${end.l2Gets}。性能实验室页面上录制的 C04（缓存击穿/惊群）与 C05（多实例单飞）在真实服务上测量了这一点。`,
  }, (d) => { for (const x of active(d)) x.role = "done"; d.cmds = [] }, "ok")
  return r.frames
}

const ROLE: Record<DRole, L> = {
  idle: { en: "idle", zh: "空闲" },
  "l1-hit": { en: "L1 hit", zh: "L1 命中" },
  rebuilding: { en: "every reader rebuilds", zh: "每个请求都在重建" },
  "local-leader": { en: "local leader", zh: "本地 leader" },
  "dist-leader": { en: "distributed leader (holds lock)", zh: "分布式 leader（持锁）" },
  "dist-follower": { en: "distributed follower", zh: "分布式 follower" },
  done: { en: "done", zh: "完成" },
}

function View({ frame }: { frame: SimFrame<DState> }) {
  const s = frame.state
  return (
    <div className="simd">
      <div className="simd-counters">
        <div className={`simd-big ${s.originLoads > 1 ? "bad" : s.originLoads === 1 ? "ok" : ""}`} data-testid="simd-origin">
          <span>{s.originLoads}</span><small><T v={{ en: "origin loads (PostgreSQL)", zh: "源加载（PostgreSQL）" }} inline /></small>
        </div>
        <div className="simd-big"><span>{s.l2Gets}</span><small><T v={{ en: "L2 reads (Redis)", zh: "L2 读取（Redis）" }} inline /></small></div>
        <div className="simd-big"><span>{s.expected}</span><small><T v={{ en: "expected origin loads", zh: "预期源加载" }} inline /></small></div>
        <div className="simd-big"><span>{s.t} ms</span><small><T v={{ en: "model time", zh: "模型时间" }} inline /></small></div>
      </div>
      <div className="simd-row">
        {s.instances.map((x) => (
          <div key={x.id} className={`sim-panel simd-inst simd-${x.role}`}>
            <h4><T v={{ en: `Instance ${x.id}`, zh: `实例 ${x.id}` }} inline /> · {x.readers} <T v={{ en: "readers", zh: "个请求" }} inline /></h4>
            <div className={`simd-l1 simd-l1-${x.l1}`}>L1 Caffeine: {x.l1 === "v7" ? "revision 7" : x.l1}</div>
            <div className="simd-role"><T v={ROLE[x.role]} inline /></div>
            {x.waiting && <div className="simd-wait">{x.waiting}</div>}
            <div className="simd-dots" aria-hidden>
              {Array.from({ length: Math.min(x.readers, 40) }, (_, i) => <span key={i} className={i === 0 && x.role !== "rebuilding" ? "simd-dot lead" : "simd-dot"} />)}
              {x.readers > 40 ? <span className="muted"> +{x.readers - 40}</span> : null}
            </div>
            <div className="simd-served muted">L1 {x.served.l1} · L2 {x.served.l2} · origin {x.served.origin} · coalesced {x.served.coalesced}</div>
          </div>
        ))}
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4>Redis (L2)</h4>
          <table className="sim-table">
            <tbody>
              <tr><th>…:data</th><td>{s.redis.data === "v7" ? "v=7 (TTL 180 s ± 20 %)" : s.redis.data}</td></tr>
              <tr><th>…:fence</th><td>{s.redis.fence}</td></tr>
              <tr><th>…:lock</th><td className={s.redis.lock ? "simd-held" : ""}>{s.redis.lock ? `${s.redis.lock} (PX ${LEASE_MS})` : "—"}</td></tr>
              {s.populates.length > 0 && <tr><th>rc-populate</th><td>{s.populates.join(", ")}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="sim-panel">
          <h4><T v={{ en: "Commands", zh: "命令" }} inline /></h4>
          {s.cmds.length ? <pre className="code simd-cmds">{s.cmds.join("\n")}</pre> : <p className="muted">—</p>}
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<DState> = {
  id: "d-cache-stampede",
  letter: "D",
  category: "distributed",
  title: { en: "Cache stampede: how many reads reach PostgreSQL?", zh: "缓存击穿：有多少读请求打到 PostgreSQL？" },
  description: {
    en: "A burst of readers misses the cache for one hot event at the same moment. Compare the four lab strategies of the read cache — uncached, cache without coalescing, local single-flight, distributed single-flight — and watch the origin-load counter, leaders and followers per instance, and the Redis lock holder. A model, not a benchmark: the recorded C-series runs are on the Performance Lab page.",
    zh: "一波读请求在同一时刻对同一个热点活动发生缓存未命中。比较读缓存的四种实验策略——不缓存、缓存但不合并、本地单飞、分布式单飞——观察源加载计数、各实例的 leader 与 follower，以及 Redis 锁的持有者。这是模型，不是压测：录制的 C 系列结果在性能实验室页面。",
  },
  params: [
    { kind: "select", id: "variant", label: { en: "Strategy", zh: "策略" }, default: "distributed", options: [
      { id: "uncached", label: { en: "Uncached (UNCACHED)", zh: "不缓存（UNCACHED）" } },
      { id: "uncoalesced", label: { en: "Cache, no coalescing (UNCOALESCED)", zh: "缓存但不合并（UNCOALESCED）" } },
      { id: "local", label: { en: "Local single-flight (LOCAL_SINGLE_FLIGHT)", zh: "本地单飞（LOCAL_SINGLE_FLIGHT）" } },
      { id: "distributed", label: { en: "Distributed single-flight (FULL, production)", zh: "分布式单飞（FULL，生产行为）" } },
    ] },
    { kind: "select", id: "cacheState", label: { en: "Cache state", zh: "缓存状态" }, default: "cold", options: [
      { id: "cold", label: { en: "Cold (L1 + L2 empty)", zh: "冷（L1 + L2 为空）" } },
      { id: "warm", label: { en: "Warm (L1 hit)", zh: "热（L1 命中）" } },
      { id: "expired", label: { en: "Expired L1, L2 still valid", zh: "L1 过期，L2 仍有效" } },
    ] },
    { kind: "number", id: "readers", label: { en: "Concurrent readers", zh: "并发读请求" }, min: 1, max: 200, default: 60 },
    { kind: "number", id: "instances", label: { en: "Application instances", zh: "应用实例数" }, min: 1, max: 3, default: 3 },
    { kind: "number", id: "delay", label: { en: "DB load delay (ms)", zh: "数据库加载耗时（ms）" }, min: 20, max: 1000, step: 20, default: 120 },
  ],
  build: buildD,
  View,
  refs: ["s1.detail-resolve", "s1.local-single-flight", "s1.detail-rebuild", "s1.detail-distributed-lock", "s1.origin-bulkhead", "s1.lab-strategy", "s1.yaml-read-cache"],
  lessonIds: ["m09-cache-stampede", "m09-local-single-flight", "m09-distributed-lock-lease", "m09-bounded-wait-bulkhead", "m09-singleflight-evidence"],
  simplifications: {
    en: "All readers arrive at exactly the same instant and are spread round-robin; in reality later readers may already hit an entry written by earlier ones, so measured origin loads can be lower than the uncoalesced worst case. The DB delay only shifts the model clock and the bulkhead wave estimate; with ≤ 1000 ms no follower reaches its 2 s (distributed) or 5 s (local) wait bound, so the timeout fallbacks (`lock_timeout`, `local_wait_timeout`) are not shown, and refusals by the bulkhead's 3 s acquire-timeout are flagged but not modelled. \"Cold\" keeps the fence key (it is written when the event is created); if Redis had lost the fence, the first populate would return FENCE_MISSING and cost one extra `SELECT revision` before retrying. L2 as \"expired\" too behaves like cold. Redis failures (the fallback to the origin) and the read-cache circuit breaker are not shown.",
    zh: "所有读请求在完全相同的时刻到达，并按轮询分配；现实中较晚的请求可能已经命中较早请求写入的条目，所以实测源加载可能低于“不合并”的最坏情况。数据库耗时只影响模型时钟和隔板分波估算；在 ≤ 1000 ms 时没有 follower 会达到 2 s（分布式）或 5 s（本地）的等待上限，所以超时回退（`lock_timeout`、`local_wait_timeout`）没有展示；隔板 3 s acquire-timeout 导致的拒绝只做提示，不建模。“冷”状态保留了 fence（活动创建时写入）；如果 Redis 丢了 fence，第一次 populate 会返回 FENCE_MISSING，多花一次 `SELECT revision` 后重试。L2 也过期时与冷缓存相同。Redis 故障（回退到源）与读缓存熔断器不在本模型内。",
  },
}

export default sim
