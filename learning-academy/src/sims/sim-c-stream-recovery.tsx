import type { L } from "../content/schema"
import type { ParamValues, SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-c.css"

/**
 * Playground C — Redis Stream consumer group recovery, modelled on
 * GroupEventRegistrationConsumer (pollOnce -> recoverPending -> readNew -> handle).
 */

export const MIN_IDLE_S = 30 // activity.registration.consumer.min-idle
export const MAX_ATTEMPTS = 5 // activity.registration.consumer.max-attempts
const CAPACITY = 10
const STREAM_MS = 1764496800000

type ConsumerId = "c1" | "c2"
export interface CEntry { id: string; user: string; status: "new" | "pending" | "acked"; outcome?: string }
export interface CPel { id: string; owner: ConsumerId; deliveries: number; lastDelivery: number }
export interface CRow { user: string; status: "CONFIRMED" | "FAILED"; reason?: string }
export interface CDead { streamEntryId: string; attempts: number; reason: string }
export interface CState {
  t: number
  fault: string
  entries: CEntry[]
  pel: CPel[]
  consumers: { id: ConsumerId; alive: boolean; doing: string }[]
  rows: CRow[]
  seatsTaken: number
  counter: number
  admitted: string[]
  dlq: CDead[]
  eventStatus: "OPEN" | "CANCELLED"
  cmds: string[]
  /** Deliveries of the fault target e1 (time, consumer, result) for the timeline strip. */
  e1Deliveries: { t: number; by: ConsumerId; ok: boolean }[]
  compensations: number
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

/** Idle time a pending entry needs before recoverPending will claim it (minIdle x min(deliveries, maxAttempts)). */
export const requiredIdle = (deliveries: number) => MIN_IDLE_S * Math.min(Math.max(1, deliveries), MAX_ATTEMPTS)

export function buildC(p: ParamValues): SimFrame<CState>[] {
  const fault = String(p.fault)
  const n = Math.max(1, Math.min(6, Number(p.entries)))
  const entries: CEntry[] = Array.from({ length: n }, (_, i) => ({ id: `${STREAM_MS + i * 500}-0`, user: `u${i + 1}`, status: "new" }))
  const r = recorder<CState>({
    t: 0, fault, entries, pel: [],
    consumers: [{ id: "c1", alive: true, doing: "" }, { id: "c2", alive: true, doing: "" }],
    rows: [], seatsTaken: 0, counter: CAPACITY - n, admitted: entries.map((e) => e.user), dlq: [],
    eventStatus: "OPEN", cmds: [], e1Deliveries: [], compensations: 0,
  })
  const E = (d: CState, id: string) => d.entries.find((e) => e.id === id)!
  const consumer = (d: CState, id: ConsumerId) => d.consumers.find((c) => c.id === id)!
  const deliver = (d: CState, id: string, by: ConsumerId, t: number) => {
    d.t = t
    const pe = d.pel.find((x) => x.id === id)
    if (pe) { pe.owner = by; pe.deliveries += 1; pe.lastDelivery = t } else d.pel.push({ id, owner: by, deliveries: 1, lastDelivery: t })
    E(d, id).status = "pending"
  }
  const ack = (d: CState, id: string, outcome: string) => {
    d.pel = d.pel.filter((x) => x.id !== id)
    const e = E(d, id)
    e.status = "acked"
    e.outcome = outcome
  }
  const confirm = (d: CState, user: string) => { d.rows.push({ user, status: "CONFIRMED" }); d.seatsTaken += 1 }
  /** release-and-ack-group-event.lua: XACK first (the idempotency token), then SREM, then INCR. */
  const releaseAndAck = (d: CState, id: string, user: string, outcome: string) => {
    ack(d, id, outcome)
    if (d.admitted.includes(user)) { d.admitted = d.admitted.filter((u) => u !== user); d.counter += 1; d.compensations += 1 }
  }
  const recordFailure = (d: CState, user: string, reason: string) => {
    const latest = [...d.rows].reverse().find((x) => x.user === user)
    if (latest && latest.status === "FAILED") latest.reason = reason
    else d.rows.push({ user, status: "FAILED", reason })
  }

  r.push("admitted", {
    en: `${n} admission(s) were made by the Lua script: each is an entry in \`groupevent:registrations\` (XADD), the user is in the admitted set and the Redis counter already dropped to ${CAPACITY - n}. Two activity-service instances (c1, c2) are consumers of group \`group-event-registration\`. Thresholds from application.yaml: min-idle ${MIN_IDLE_S}s, max-attempts ${MAX_ATTEMPTS}, poll every 1000 ms.`,
    zh: `Lua 脚本已经准入 ${n} 个请求：每个是 \`groupevent:registrations\` 中的一条记录（XADD），用户在 admitted 集合里，Redis 计数器已降到 ${CAPACITY - n}。两个 activity-service 实例（c1、c2）都是消费者组 \`group-event-registration\` 的成员。application.yaml 中的阈值：min-idle ${MIN_IDLE_S}s，max-attempts ${MAX_ATTEMPTS}，每 1000 ms 轮询一次。`,
  }, () => {})

  if (fault === "permanentReject") {
    r.push("event cancelled", {
      en: "Before the consumers get to these entries, an administrator cancels the event in PostgreSQL. The Redis admissions were made while it was OPEN; PostgreSQL is authoritative in the fulfillment stage, so every entry will now be rejected and compensated.",
      zh: "在消费者处理这些记录之前，管理员在 PostgreSQL 中取消了活动。Redis 准入发生在活动 OPEN 时；而履约阶段以 PostgreSQL 为准，所以每条记录都会被拒绝并补偿。",
    }, (d) => { d.eventStatus = "CANCELLED"; d.cmds = ["UPDATE group_events SET status = 'CANCELLED' …"] }, "warn")
  }

  // ---- first deliveries: entries arrive ~500 ms apart, the instances alternate polling
  let c1Alive = true
  for (let i = 0; i < n; i++) {
    const e = entries[i]
    const t = i * 0.5
    const by: ConsumerId = c1Alive && i % 2 === 0 ? "c1" : "c2"
    const isTarget = i === 0 && fault !== "none" && fault !== "permanentReject"

    if (fault === "permanentReject") {
      r.push(`${e.user} rejected`, {
        en: `t=${t.toFixed(1)}s ${by}: \`XREADGROUP\` → ${e.user}. \`fulfill\`: still admitted → INSERT + \`tryReserveSeat\` → 0 rows (status is CANCELLED) → rollback → \`EventRegistrationException(CANCELLED)\`. \`fail()\`: \`recordFailure\` writes FAILED(CANCELLED) first, then \`release-and-ack-group-event.lua\`: XACK → 1, SREM → 1, INCR → **RELEASED**. Durable record first, compensation + ack in one atomic step.`,
        zh: `t=${t.toFixed(1)}s ${by}：\`XREADGROUP\` → ${e.user}。\`fulfill\`：仍在准入集合中 → INSERT + \`tryReserveSeat\` → 0 行（状态已是 CANCELLED）→ 回滚 → \`EventRegistrationException(CANCELLED)\`。\`fail()\`：先 \`recordFailure\` 写入 FAILED(CANCELLED)，再执行 \`release-and-ack-group-event.lua\`：XACK → 1、SREM → 1、INCR → **RELEASED**。先持久化失败记录，再在一个原子步骤里补偿并确认。`,
      }, (d) => {
        deliver(d, e.id, by, t)
        recordFailure(d, e.user, "CANCELLED")
        releaseAndAck(d, e.id, e.user, "FAILED(CANCELLED) + RELEASED")
        d.cmds = [`${by}: XREADGROUP … > → ${e.id}`, "BEGIN; INSERT event_registrations; tryReserveSeat → 0; ROLLBACK", "INSERT … status FAILED reason CANCELLED; COMMIT", "EVAL release-and-ack-group-event.lua → 1 (XACK, SREM, INCR)"]
      }, "warn")
      continue
    }

    if (!isTarget) {
      r.push(`${e.user} ✓`, {
        en: `t=${t.toFixed(1)}s ${by}: \`XREADGROUP\` delivers ${e.user} (pending, deliveries 1) → \`fulfill\` → INSERT + \`tryReserveSeat\` → CONFIRMED, COMMIT → \`XACK\` removes it from the PEL. The ack comes only after the durable side effect.`,
        zh: `t=${t.toFixed(1)}s ${by}：\`XREADGROUP\` 读到 ${e.user}（pending，投递次数 1）→ \`fulfill\` → INSERT + \`tryReserveSeat\` → CONFIRMED 并提交 → \`XACK\` 将其移出 PEL。只有在持久化副作用完成之后才确认。`,
      }, (d) => {
        deliver(d, e.id, by, t)
        confirm(d, e.user)
        ack(d, e.id, "CONFIRMED")
        d.cmds = [`${by}: XREADGROUP GROUP group-event-registration … COUNT 10 … > → ${e.id}`, "BEGIN; INSERT; tryReserveSeat → 1; confirm; COMMIT", `XACK groupevent:registrations group-event-registration ${e.id}`]
      }, "ok")
      continue
    }

    // ---- the fault target e1 (first delivery, consumer c1)
    r.push(`${e.user} delivered`, {
      en: `t=0.0s c1: \`XREADGROUP … >\` delivers ${e.user}. Redis records it in the Pending Entries List (PEL): owner c1, deliveries 1. Until someone XACKs it, it stays there.`,
      zh: `t=0.0s c1：\`XREADGROUP … >\` 读到 ${e.user}。Redis 把它记录在待确认列表（PEL）里：owner c1，投递次数 1。在被 XACK 之前，它一直留在那里。`,
    }, (d) => { deliver(d, e.id, "c1", 0); consumer(d, "c1").doing = `processing ${e.user}`; d.e1Deliveries.push({ t: 0, by: "c1", ok: false }); d.cmds = [`c1: XREADGROUP … > → ${e.id}`] })

    if (fault === "crashBeforeFulfill") {
      c1Alive = false
      r.push("c1 crash", {
        en: "c1 dies (OOM kill, node failure) before calling `fulfill`. No row, no ack. The entry is not lost: it sits in the PEL owned by a consumer that will never come back.",
        zh: "c1 在调用 `fulfill` 之前崩溃（OOM、节点故障）。没有写入记录，也没有确认。记录并没有丢：它留在 PEL 里，属于一个再也不会回来的消费者。",
      }, (d) => { consumer(d, "c1").alive = false; consumer(d, "c1").doing = "crashed"; d.cmds = ["(process killed)"] }, "bad")
    } else if (fault === "crashAfterCommit") {
      c1Alive = false
      r.push("commit", {
        en: "c1: `fulfill` → INSERT + `tryReserveSeat` → CONFIRMED, and the transaction **commits**. The registration is durable.",
        zh: "c1：`fulfill` → INSERT + `tryReserveSeat` → CONFIRMED，事务**已提交**。报名已经持久化。",
      }, (d) => { confirm(d, e.user); d.e1Deliveries[0].ok = true; d.cmds = ["BEGIN; INSERT; tryReserveSeat → 1; confirm; COMMIT"] }, "ok")
      r.push("c1 crash", {
        en: "c1 dies **after the commit but before `XACK`**. PostgreSQL has the row; Redis still thinks the entry is unprocessed. This is the classic at-least-once gap.",
        zh: "c1 在**提交之后、`XACK` 之前**崩溃。PostgreSQL 已有这条记录；Redis 仍认为这条消息未处理。这就是经典的“至少一次（At-least-once）”缺口。",
      }, (d) => { consumer(d, "c1").alive = false; consumer(d, "c1").doing = "crashed"; d.cmds = ["(process killed before XACK)"] }, "bad")
    } else {
      // transientDb / persistentError: the first attempt fails with an infrastructure exception
      r.push("attempt 1 ✗", {
        en: `c1: \`fulfill\` throws a database exception (not a business rejection). \`handleInfrastructureFailure\`: delivery 1 < max-attempts ${MAX_ATTEMPTS} → count a retry and **leave the entry pending**. No XACK, no compensation: nothing is decided yet.`,
        zh: `c1：\`fulfill\` 抛出数据库异常（不是业务拒绝）。\`handleInfrastructureFailure\`：投递 1 < max-attempts ${MAX_ATTEMPTS} → 记一次重试，**保持 pending**。不 XACK、不补偿：结果尚未确定。`,
      }, (d) => { consumer(d, "c1").doing = ""; d.cmds = ["fulfill → exception (database)", "retries++; entry stays in the PEL"] }, "warn")
    }
  }

  // ---- recovery path for e1
  const e1 = entries[0]
  if (fault === "crashBeforeFulfill" || fault === "crashAfterCommit") {
    r.push("XPENDING (too early)", {
      en: `t=10s c2's \`recoverPending\`: \`XPENDING\` shows ${e1.user}, owner c1, idle 10s. Required: min-idle × deliveries = ${MIN_IDLE_S}s × 1 = ${requiredIdle(1)}s. Not yet — a slow but healthy consumer must not be robbed of an entry it is still processing.`,
      zh: `t=10s c2 的 \`recoverPending\`：\`XPENDING\` 显示 ${e1.user}，owner c1，空闲 10s。要求：min-idle × 投递次数 = ${MIN_IDLE_S}s × 1 = ${requiredIdle(1)}s。还不行——不能抢走一个“慢但健康”的消费者正在处理的消息。`,
    }, (d) => { d.t = 10; consumer(d, "c2").doing = "recoverPending"; d.cmds = ["XPENDING groupevent:registrations group-event-registration (summary)", "XPENDING … - + 100 → idle 10000 ms, deliveries 1"] })
    r.push("XCLAIM", {
      en: `t=${requiredIdle(1)}s: idle ${requiredIdle(1)}s ≥ ${requiredIdle(1)}s → \`XCLAIM groupevent:registrations group-event-registration c2 ${MIN_IDLE_S * 1000} ${e1.id}\` (min-idle-time ${MIN_IDLE_S * 1000} ms). XCLAIM re-checks the idle time atomically, so an entry touched in the meantime is not stolen. Owner c2, deliveries 2.`,
      zh: `t=${requiredIdle(1)}s：空闲 ${requiredIdle(1)}s ≥ ${requiredIdle(1)}s → \`XCLAIM groupevent:registrations group-event-registration c2 ${MIN_IDLE_S * 1000} ${e1.id}\` (min-idle-time ${MIN_IDLE_S * 1000} ms)。XCLAIM 会原子地再次检查空闲时间，所以期间被别人碰过的消息不会被抢。owner 变为 c2，投递次数 2。`,
    }, (d) => { deliver(d, e1.id, "c2", requiredIdle(1)); d.e1Deliveries.push({ t: requiredIdle(1), by: "c2", ok: false }); d.cmds = [`XCLAIM groupevent:registrations group-event-registration c2 ${MIN_IDLE_S * 1000} ${e1.id}`] }, "info")
    if (fault === "crashBeforeFulfill") {
      r.push("recovered ✓", {
        en: `c2: \`fulfill\` → CONFIRMED, COMMIT → \`XACK\`. The crash cost ~${requiredIdle(1)}s of latency for ${e1.user}, nothing else.`,
        zh: `c2：\`fulfill\` → CONFIRMED 并提交 → \`XACK\`。这次崩溃只让 ${e1.user} 多等了约 ${requiredIdle(1)}s，没有其他损失。`,
      }, (d) => { confirm(d, e1.user); ack(d, e1.id, "CONFIRMED (reclaimed)"); d.e1Deliveries[1].ok = true; consumer(d, "c2").doing = ""; d.cmds = ["BEGIN; INSERT; tryReserveSeat → 1; COMMIT", `XACK … ${e1.id}`] }, "ok")
    } else {
      r.push("ALREADY_ACTIVE ✓", {
        en: `c2: \`fulfill\` first looks for an active registration of (event, ${e1.user}) → found → returns **ALREADY_ACTIVE** without writing. Then \`XACK\`. No second row, no second seat: the crash after commit is harmless because fulfillment is idempotent.`,
        zh: `c2：\`fulfill\` 先查找 (event, ${e1.user}) 的有效报名 → 找到 → 返回 **ALREADY_ACTIVE**，不写入任何东西，然后 \`XACK\`。没有第二条记录，也没有占第二个座位：提交后崩溃是无害的，因为履约是幂等（Idempotent）的。`,
      }, (d) => { ack(d, e1.id, "ALREADY_ACTIVE"); d.e1Deliveries[1].ok = true; consumer(d, "c2").doing = ""; d.cmds = ["findByEventIdAndParticipantSubjectAndStatusIn(… ACTIVE_STATUSES) → present", "→ ALREADY_ACTIVE", `XACK … ${e1.id}`] }, "ok")
    }
  } else if (fault === "transientDb" || fault === "persistentError") {
    const lastAttempt = fault === "transientDb" ? 3 : MAX_ATTEMPTS
    let t = 0
    for (let k = 1; k < lastAttempt; k++) {
      t += requiredIdle(k)
      const by: ConsumerId = k % 2 === 1 ? "c2" : "c1"
      const delivery = k + 1
      const succeeds = fault === "transientDb" && delivery === lastAttempt
      const final = fault === "persistentError" && delivery === MAX_ATTEMPTS
      r.push(`XCLAIM d${delivery}`, {
        en: `t=${t}s ${by}: \`XPENDING\` → idle ${requiredIdle(k)}s ≥ min-idle × deliveries = ${MIN_IDLE_S}s × ${k} → \`XCLAIM\` (deliveries ${delivery}). The growing threshold spaces retries out: linear backoff without a busy loop.`,
        zh: `t=${t}s ${by}：\`XPENDING\` → 空闲 ${requiredIdle(k)}s ≥ min-idle × 投递次数 = ${MIN_IDLE_S}s × ${k} → \`XCLAIM\`（投递次数 ${delivery}）。阈值递增使重试间隔变长：线性退避（Linear Backoff），没有忙等。`,
      }, (d) => { deliver(d, e1.id, by, t); d.e1Deliveries.push({ t, by, ok: false }); d.cmds = [`XPENDING … → ${e1.id} idle ${requiredIdle(k) * 1000} ms, deliveries ${k}`, `XCLAIM … ${by} ${MIN_IDLE_S * 1000} ${e1.id}`] })
      if (succeeds) {
        r.push(`attempt ${delivery} ✓`, {
          en: `${by}: the database is healthy again → \`fulfill\` → CONFIRMED, COMMIT → \`XACK\`. A transient error cost two retries and ~${t}s of latency, and no compensation was needed.`,
          zh: `${by}：数据库恢复 → \`fulfill\` → CONFIRMED 并提交 → \`XACK\`。一次瞬时错误只花了两次重试和约 ${t}s 延迟，不需要补偿。`,
        }, (d) => { confirm(d, e1.user); ack(d, e1.id, `CONFIRMED (delivery ${delivery})`); d.e1Deliveries[d.e1Deliveries.length - 1].ok = true; d.cmds = ["BEGIN; INSERT; tryReserveSeat → 1; COMMIT", `XACK … ${e1.id}`] }, "ok")
      } else if (final) {
        r.push("dead-letter", {
          en: `${by}: delivery ${delivery} fails too, and ${delivery} is not < max-attempts ${MAX_ATTEMPTS}. \`fail(PROCESSING_FAILED, deadLetter=true)\`: (1) \`recordFailure\` writes FAILED(PROCESSING_FAILED); (2) XADD to \`groupevent:registrations:dlq\` with streamEntryId, eventId, subjectFingerprint, attempts=${delivery}, lastErrorClass, reason; (3) \`release-and-ack-group-event.lua\` → XACK, SREM, INCR (**RELEASED**). The user sees FAILED; the seat goes back.`,
          zh: `${by}：第 ${delivery} 次投递也失败，且 ${delivery} 不小于 max-attempts ${MAX_ATTEMPTS}。\`fail(PROCESSING_FAILED, deadLetter=true)\`：(1) \`recordFailure\` 写入 FAILED(PROCESSING_FAILED)；(2) XADD 到 \`groupevent:registrations:dlq\`，带 streamEntryId、eventId、subjectFingerprint、attempts=${delivery}、lastErrorClass、reason；(3) \`release-and-ack-group-event.lua\` → XACK、SREM、INCR（**RELEASED**）。用户看到 FAILED，座位被退回。`,
        }, (d) => {
          recordFailure(d, e1.user, "PROCESSING_FAILED")
          d.dlq.push({ streamEntryId: e1.id, attempts: delivery, reason: "PROCESSING_FAILED" })
          releaseAndAck(d, e1.id, e1.user, "FAILED(PROCESSING_FAILED) + dead-lettered")
          d.cmds = ["fulfill → exception", "INSERT … FAILED reason PROCESSING_FAILED; COMMIT", "XADD groupevent:registrations:dlq MAXLEN ~ 10000 * streamEntryId … attempts 5 …", "EVAL release-and-ack-group-event.lua → 1"]
        }, "bad")
      } else {
        r.push(`attempt ${delivery} ✗`, {
          en: `${by}: \`fulfill\` throws again. Delivery ${delivery} < ${MAX_ATTEMPTS} → retry later; the entry stays pending. Next claim needs idle ≥ ${MIN_IDLE_S}s × ${delivery} = ${requiredIdle(delivery)}s.`,
          zh: `${by}：\`fulfill\` 再次抛出异常。投递 ${delivery} < ${MAX_ATTEMPTS} → 稍后重试，继续 pending。下次认领需要空闲 ≥ ${MIN_IDLE_S}s × ${delivery} = ${requiredIdle(delivery)}s。`,
        }, (d) => { d.cmds = ["fulfill → exception (database)", "retries++; entry stays in the PEL"] }, "warn")
      }
    }
  }

  const end = r.get()
  const summary: Record<string, L> = {
    none: { en: "Happy path: every entry was read, committed, then acknowledged. The PEL is empty.", zh: "正常路径：每条记录都被读取、提交、再确认。PEL 为空。" },
    crashBeforeFulfill: { en: "Recovered: the crashed consumer's entry was reclaimed by the survivor after min-idle and confirmed once.", zh: "已恢复：崩溃消费者的记录在 min-idle 之后被存活的实例认领，并且只确认了一次。" },
    crashAfterCommit: { en: "Recovered: the redelivery found the committed registration (ALREADY_ACTIVE) and only acknowledged. Exactly one row.", zh: "已恢复：重新投递发现已提交的报名（ALREADY_ACTIVE），只做了确认。恰好一条记录。" },
    permanentReject: { en: `Permanent rejection: ${n} FAILED(CANCELLED) row(s), ${end.compensations} seat(s) released, counter back to ${end.counter}. Business rejections are never retried.`, zh: `永久拒绝：${n} 条 FAILED(CANCELLED)，释放 ${end.compensations} 个座位，计数器回到 ${end.counter}。业务拒绝从不重试。` },
    transientDb: { en: "Transient error absorbed by retries from the PEL: confirmed on delivery 3, no compensation.", zh: "瞬时错误被 PEL 重试吸收：第 3 次投递确认，无需补偿。" },
    persistentError: { en: `Retries exhausted after ${MAX_ATTEMPTS} deliveries (t = 0, 30, 90, 180, 300 s): durable FAILED record, dead-letter entry, seat released. Had PostgreSQL itself been down at that point, \`recordFailure\` would throw and the entry would simply stay pending — nothing is lost.`, zh: `${MAX_ATTEMPTS} 次投递（t = 0、30、90、180、300 s）后重试耗尽：持久化 FAILED 记录、写入死信、释放座位。如果那时 PostgreSQL 本身也不可用，\`recordFailure\` 会抛异常，记录只会继续 pending——不会丢失。` },
  }
  r.push("result", {
    en: `${summary[fault]?.en ?? ""} PEL: ${end.pel.length} pending. Rows: ${end.rows.map((x) => `${x.user} ${x.status}${x.reason ? `(${x.reason})` : ""}`).join(", ")}. Redis counter ${end.counter} + seats_taken ${end.seatsTaken} = ${end.counter + end.seatsTaken} (capacity ${CAPACITY}).`,
    zh: `${summary[fault]?.zh ?? ""} PEL：${end.pel.length} 条待确认。记录：${end.rows.map((x) => `${x.user} ${x.status}${x.reason ? `(${x.reason})` : ""}`).join("，")}。Redis 计数器 ${end.counter} + seats_taken ${end.seatsTaken} = ${end.counter + end.seatsTaken}（容量 ${CAPACITY}）。`,
  }, (d) => { d.cmds = []; d.consumers.forEach((c) => { if (c.alive) c.doing = "" }) }, fault === "persistentError" || fault === "permanentReject" ? "warn" : "ok")
  return r.frames
}

function Timeline({ s }: { s: CState }) {
  const max = 320
  const x = (t: number) => 20 + (t / max) * 560
  const marks = [0, 30, 90, 180, 300]
  return (
    <svg className="simc-timeline" viewBox="0 0 600 70" role="img" aria-label="deliveries of u1 over time">
      <line x1={20} y1={40} x2={580} y2={40} className="simc-axis" />
      {marks.map((m) => (
        <g key={m}>
          <line x1={x(m)} y1={36} x2={x(m)} y2={44} className="simc-axis" />
          <text x={x(m)} y={60} textAnchor="middle" className="simc-label">{m}s</text>
        </g>
      ))}
      <line x1={x(Math.min(s.t, max))} y1={14} x2={x(Math.min(s.t, max))} y2={48} className="simc-now" />
      {s.e1Deliveries.map((d, i) => (
        <g key={i}>
          <circle cx={x(d.t)} cy={40} r={6} className={d.ok ? "simc-dot-ok" : "simc-dot-bad"} />
          <text x={x(d.t)} y={26} textAnchor="middle" className="simc-label">d{i + 1}·{d.by}</text>
        </g>
      ))}
    </svg>
  )
}

function View({ frame }: { frame: SimFrame<CState> }) {
  const s = frame.state
  return (
    <div className="simc">
      <div className="simc-clock">t = {s.t.toFixed(1)} s</div>
      {s.e1Deliveries.length > 0 && <Timeline s={s} />}
      <div className="sim-grid">
        <div className="sim-panel">
          <h4><T v={{ en: "Consumers (group-event-registration)", zh: "消费者（group-event-registration）" }} inline /></h4>
          <ul className="simc-consumers">
            {s.consumers.map((c) => (
              <li key={c.id} className={c.alive ? "simc-alive" : "simc-dead"}>
                <strong>{c.id}</strong> {c.alive ? <T v={{ en: "alive", zh: "存活" }} inline /> : <T v={{ en: "crashed", zh: "已崩溃" }} inline />}
                {c.doing && c.alive ? <span className="muted"> · {c.doing}</span> : null}
              </li>
            ))}
          </ul>
          <h4>groupevent:registrations</h4>
          <ul className="simc-entries">
            {s.entries.map((e) => (
              <li key={e.id} className={`simc-${e.status}`}>
                <code>{e.id}</code> {e.user} <span className="simc-tag">{e.status === "acked" ? `XACK · ${e.outcome}` : e.status}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="sim-panel">
          <h4><T v={{ en: "Pending Entries List (PEL)", zh: "待确认列表（PEL）" }} inline /></h4>
          {s.pel.length === 0 ? <p className="muted"><T v={{ en: "empty", zh: "空" }} inline /></p> : (
            <table className="sim-table simc-pel">
              <thead><tr><th>entry</th><th>owner</th><th><T v={{ en: "deliveries", zh: "投递次数" }} inline /></th><th><T v={{ en: "idle", zh: "空闲" }} inline /></th><th><T v={{ en: "claimable at", zh: "可认领于" }} inline /></th></tr></thead>
              <tbody>
                {s.pel.map((x) => {
                  const idle = s.t - x.lastDelivery
                  const need = requiredIdle(x.deliveries)
                  return (
                    <tr key={x.id}>
                      <td><code>{x.id.slice(-8)}</code></td><td>{x.owner}</td><td>{x.deliveries}</td>
                      <td className={idle >= need ? "simc-ready" : ""}>{idle.toFixed(1)}s</td><td>≥ {need}s</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          <h4>groupevent:registrations:dlq</h4>
          {s.dlq.length === 0 ? <p className="muted"><T v={{ en: "empty", zh: "空" }} inline /></p> : (
            <ul>{s.dlq.map((x) => <li key={x.streamEntryId} className="simc-dlq">streamEntryId={x.streamEntryId} attempts={x.attempts} reason={x.reason}</li>)}</ul>
          )}
          <table className="sim-table">
            <tbody>
              <tr><th>groupevent:{"{id}"}:seats</th><td>{s.counter}</td></tr>
              <tr><th>admitted</th><td>{s.admitted.join(", ") || "∅"}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="sim-panel">
          <h4>PostgreSQL</h4>
          <table className="sim-table">
            <tbody>
              <tr><th>group_events.status</th><td className={s.eventStatus === "CANCELLED" ? "simc-warn" : ""}>{s.eventStatus}</td></tr>
              <tr><th>seats_taken</th><td>{s.seatsTaken}</td></tr>
              {s.rows.map((x, i) => <tr key={i}><th>{x.user}</th><td className={x.status === "FAILED" ? "simc-warn" : "simc-ok"}>{x.status}{x.reason ? ` (${x.reason})` : ""}</td></tr>)}
            </tbody>
          </table>
          {s.cmds.length > 0 && <pre className="code simc-cmds">{s.cmds.join("\n")}</pre>}
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<CState> = {
  id: "c-stream-recovery",
  letter: "C",
  category: "distributed",
  title: { en: "Redis Streams: crash, reclaim, retry, dead-letter", zh: "Redis Streams：崩溃、认领、重试、死信" },
  description: {
    en: "Two consumers fulfil admissions from `groupevent:registrations`. Inject a failure at a chosen stage and follow the entry through the Pending Entries List: XPENDING, XCLAIM after min-idle × deliveries, retries, the dead-letter stream and the atomic compensation. A crash after the commit turns out harmless because fulfillment is idempotent.",
    zh: "两个消费者从 `groupevent:registrations` 履约准入记录。在指定阶段注入故障，跟踪这条记录在待确认列表（PEL）中的旅程：XPENDING、在 min-idle × 投递次数后 XCLAIM、重试、死信流和原子补偿。你会看到：提交后崩溃是无害的，因为履约是幂等的。",
  },
  params: [
    { kind: "select", id: "fault", label: { en: "Failure injection", zh: "故障注入" }, default: "crashAfterCommit", options: [
      { id: "none", label: { en: "None", zh: "无" } },
      { id: "crashBeforeFulfill", label: { en: "Crash before fulfill", zh: "履约前崩溃" } },
      { id: "crashAfterCommit", label: { en: "Crash after DB commit, before XACK", zh: "数据库提交后、XACK 前崩溃" } },
      { id: "permanentReject", label: { en: "Permanent business rejection (event cancelled)", zh: "永久业务拒绝（活动被取消）" } },
      { id: "transientDb", label: { en: "Transient DB error (clears on delivery 3)", zh: "瞬时数据库错误（第 3 次投递恢复）" } },
      { id: "persistentError", label: { en: "Persistent processing error (→ dead letter)", zh: "持续处理错误（→ 死信）" } },
    ] },
    { kind: "number", id: "entries", label: { en: "Stream entries", zh: "stream 记录数" }, min: 1, max: 6, default: 3 },
  ],
  build: buildC,
  View,
  refs: ["s1.consumer-recover", "s1.consumer-resolve", "s1.consumer-fail", "s1.consumer-infra-failure", "s1.release-ack-lua", "s1.fulfill", "s1.consumer-properties", "s1.yaml-registration"],
  lessonIds: ["m06-streams-consumer-groups", "m06-pending-recovery", "m06-dead-letters", "m07-compensation", "m07-retry-classification", "m07-failure-at-every-stage"],
  simplifications: {
    en: "Times are idealised: entries arrive 500 ms apart and alternate between the two instances; a reclaim happens exactly when the idle threshold is reached (really at the next 1 s poll tick after it). The injected fault (except the cancellation) hits only the first entry; a real database outage would affect every entry in flight. The transient error is modelled as failing deliveries 1–2 and succeeding on 3. Which instance reclaims an entry depends on who polls first; here they alternate. Batch reads of up to 10 entries and the pending scan of 100 are reduced to one entry at a time. Malformed entries (quarantined straight to the dead-letter stream) and the lab-only fault modes (PAUSED_BEFORE_READ, STOP_AFTER_READ) are not shown. The capacity of 10 and the counter values are illustrative.",
    zh: "时间是理想化的：记录相隔 500 ms 到达，并在两个实例之间交替投递；认领恰好发生在达到空闲阈值的那一刻（真实情况是阈值之后的下一次 1 s 轮询）。注入的故障（取消活动除外）只作用于第一条记录；真实的数据库故障会影响所有在途记录。瞬时错误被建模为第 1–2 次投递失败、第 3 次成功。由哪个实例认领取决于谁先轮询；这里是交替。每次最多读 10 条、扫描 100 条 pending 被简化为一次一条。格式错误的记录（直接隔离到死信流）以及实验室专用故障模式（PAUSED_BEFORE_READ、STOP_AFTER_READ）没有展示。容量 10 和计数器数值仅作示意。",
  },
}

export default sim
