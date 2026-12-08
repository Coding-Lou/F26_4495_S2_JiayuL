import type { L } from "../content/schema"
import type { SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-h-kafka-partitions.css"

// ---------------------------------------------------------------------------------------------
// Kafka's default partitioner for a keyed record: toPositive(murmur2(keyBytes)) % numPartitions
// (org.apache.kafka.common.utils.Utils#murmur2). Port verified against kafka-clients 4.2.1:
// murmur2("21") = -973932308, murmur2("foobar") = -790332482.
// ---------------------------------------------------------------------------------------------
export function murmur2(bytes: Uint8Array): number {
  const len = bytes.length
  const m = 0x5bd1e995
  const r = 24
  let h = (0x9747b28c ^ len) | 0
  const len4 = len >>> 2
  for (let i = 0; i < len4; i++) {
    const i4 = i * 4
    let k = (bytes[i4] & 0xff) | ((bytes[i4 + 1] & 0xff) << 8) | ((bytes[i4 + 2] & 0xff) << 16) | ((bytes[i4 + 3] & 0xff) << 24)
    k = Math.imul(k, m)
    k ^= k >>> r
    k = Math.imul(k, m)
    h = Math.imul(h, m)
    h ^= k
  }
  const rem = len % 4
  const base = len & ~3
  if (rem === 3) h ^= (bytes[base + 2] & 0xff) << 16
  if (rem >= 2) h ^= (bytes[base + 1] & 0xff) << 8
  if (rem >= 1) {
    h ^= bytes[base] & 0xff
    h = Math.imul(h, m)
  }
  h ^= h >>> 13
  h = Math.imul(h, m)
  h ^= h >>> 15
  return h | 0
}

export function partitionForKey(key: string, partitions: number): number {
  return (murmur2(new TextEncoder().encode(key)) & 0x7fffffff) % partitions
}

/** RangeAssignor for one topic: consumers (sorted) get contiguous ranges, the first P % C get one extra. */
export function rangeAssign(partitions: number, consumers: string[]): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  const sorted = [...consumers].sort()
  const n = sorted.length
  if (n === 0) return out
  const per = Math.floor(partitions / n)
  const extra = partitions % n
  sorted.forEach((c, i) => {
    const start = per * i + Math.min(i, extra)
    const len = per + (i < extra ? 1 : 0)
    out[c] = Array.from({ length: len }, (_, j) => start + j)
  })
  return out
}

// ---------------------------------------------------------------------------------------------

/** Illustrative registration ids (the real ones are random UUIDs). Aggregate letter → key. */
const AGG_KEYS: Record<string, string> = {
  A: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  B: "22222222-2222-4222-8222-222222222222",
  C: "33333333-3333-4333-8333-333333333333",
  D: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  E: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
}
/** Hypothetical single key (the sample's group event id) for the "same key" mode. */
const SAME_KEY = "44444444-4444-4444-8444-444444444444"

/** Production order: aggregate + aggregate_version (1 = RegistrationConfirmed, 2 = RegistrationCancelled). */
const EVENTS: { agg: string; ver: number }[] = [
  { agg: "A", ver: 1 }, { agg: "B", ver: 1 }, { agg: "C", ver: 1 }, { agg: "B", ver: 2 },
  { agg: "D", ver: 1 }, { agg: "A", ver: 2 }, { agg: "E", ver: 1 }, { agg: "D", ver: 2 },
]

export interface HRec { id: string; seq: number; agg: string; ver: number; key: string | null; partition: number; offset: number }
export interface HPart { id: number; log: HRec[]; owner: string | null; committed: number; position: number }
export interface HCons { id: string; parts: number[]; alive: boolean; processed: number; rr: number }
export interface HProc { consumer: string; recId: string; partition: number; offset: number; duplicate: boolean }
export interface HState {
  keyMode: string
  partitions: HPart[]
  consumers: HCons[]
  generation: number
  deliveries: Record<string, number>
  processedLog: HProc[]
  effects: number
  duplicatesSkipped: number
  /** First-processing order per aggregate, as versions. */
  firstOrder: Record<string, number[]>
  orderViolations: string[]
  focus?: { partition: number; offset: number; kind: "produce" | "process" | "crash" | "redeliver" }
  crashed?: string
}

function recorder(initial: HState) {
  const frames: SimFrame<HState>[] = []
  let s: HState = structuredClone(initial)
  return {
    get: () => s,
    push(phase: string, caption: L, mut: (d: HState) => void, tone: SimFrame<HState>["tone"] = "info") {
      const next = structuredClone(s)
      next.focus = undefined
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

const label = (r: { agg: string; ver: number }) => `${r.agg}·v${r.ver}`
const evName = (ver: number) => (ver === 1 ? "RegistrationConfirmed" : "RegistrationCancelled")

export function buildKafkaFrames(P: number, C: number, keyMode: string, failure: boolean): SimFrame<HState>[] {
  const consumerIds = Array.from({ length: C }, (_, i) => `C${i + 1}`)
  const r = recorder({
    keyMode,
    partitions: Array.from({ length: P }, (_, i) => ({ id: i, log: [], owner: null, committed: 0, position: 0 })),
    consumers: consumerIds.map((id) => ({ id, parts: [], alive: true, processed: 0, rr: 0 })),
    generation: 0,
    deliveries: {},
    processedLog: [],
    effects: 0,
    duplicatesSkipped: 0,
    firstOrder: {},
    orderViolations: [],
  })

  const modeText: Record<string, L> = {
    aggregate: {
      en: "Each record is keyed by its registration id (the real Outbox Event Router config: `table.field.event.key = aggregateid`), so the default partitioner sends every event of one registration to the same partition: murmur2(key) % partitions.",
      zh: "每条记录以 registration id 作为 key（项目中 Outbox Event Router 的真实配置：`table.field.event.key = aggregateid`），默认分区器（Partitioner）用 murmur2(key) % 分区数 计算，同一个报名的所有事件都落在同一个分区。",
    },
    same: {
      en: "Hypothetical: every record uses ONE key (as if the group event id were the key). All records hash to the same partition: total order, but only one consumer can ever work.",
      zh: "假设场景：所有记录都用同一个 key（好像用 group event id 做 key）。全部落到同一个分区：全局有序，但永远只有一个消费者能干活。",
    },
    null: {
      en: "Hypothetical: records without a key. This model spreads them round-robin (record i → partition i % P). The project never does this: the router always sets the key.",
      zh: "假设场景：记录没有 key。本模型按轮询（Round-robin）分配（第 i 条 → 分区 i % P）。项目里不会出现：Outbox Event Router 总会设置 key。",
    },
  }

  r.push("start", {
    en: `Topic \`events.Registration\` has ${P} partition(s)${P === 3 ? " (the real count: TopicProvisioner / create-topics.sh)" : " (the real topic has 3)"}; consumer group \`notification-service\` has ${C} consumer(s). ${modeText[keyMode].en}`,
    zh: `Topic \`events.Registration\` 有 ${P} 个分区${P === 3 ? "（真实配置：TopicProvisioner / create-topics.sh）" : "（真实 topic 是 3 个分区）"}；消费者组（Consumer Group）\`notification-service\` 有 ${C} 个消费者。${modeText[keyMode].zh}`,
  }, () => {})

  // ---- produce
  EVENTS.forEach((e, seq) => {
    const key = keyMode === "aggregate" ? AGG_KEYS[e.agg] : keyMode === "same" ? SAME_KEY : null
    const partition = key === null ? seq % P : partitionForKey(key, P)
    r.push(`produce ${label(e)}`, {
      en: `Debezium publishes ${label(e)} (${evName(e.ver)}, aggregate_version ${e.ver})${key ? ` with key \`${key.slice(0, 8)}…\`` : " with a null key"} → partition ${partition}${key ? ` (murmur2 % ${P})` : ` (round-robin, ${seq} % ${P})`}. It is appended at the end of that partition's log and gets the next offset.`,
      zh: `Debezium 发布 ${label(e)}（${evName(e.ver)}，aggregate_version ${e.ver}）${key ? `，key 为 \`${key.slice(0, 8)}…\`` : "，key 为 null"} → 分区 ${partition}${key ? `（murmur2 % ${P}）` : `（轮询，${seq} % ${P}）`}。记录追加到该分区日志末尾，获得下一个 offset。`,
    }, (d) => {
      const part = d.partitions[partition]
      const rec: HRec = { id: `${label(e)}`, seq, agg: e.agg, ver: e.ver, key, partition, offset: part.log.length }
      part.log.push(rec)
      d.focus = { partition, offset: rec.offset, kind: "produce" }
    })
  })

  // ---- join + assign
  const assign = (d: HState, members: string[]) => {
    const a = rangeAssign(P, members)
    d.generation += 1
    for (const c of d.consumers) { c.parts = a[c.id] ?? []; c.rr = 0 }
    for (const p of d.partitions) {
      const owner = Object.entries(a).find(([, ps]) => ps.includes(p.id))?.[0] ?? null
      p.owner = owner
      p.position = p.committed // a new owner always starts from the committed offset
    }
  }
  const assignmentText = (d: HState) => d.consumers.filter((c) => c.alive).map((c) => `${c.id}→${c.parts.length ? c.parts.map((p) => `P${p}`).join(",") : "idle"}`).join("  ")
  r.push("assign", { en: "", zh: "" }, (d) => assign(d, consumerIds))
  {
    const d = r.get()
    const idle = Math.max(0, C - P)
    const f = r.frames[r.frames.length - 1]
    f.caption = {
      en: `The group coordinator runs a rebalance (generation ${d.generation}). The partition assignor is RangeAssignor (the Kafka client default for the classic group protocol; the project does not override \`partition.assignment.strategy\`): ${assignmentText(d)}. ${idle > 0 ? `${idle} consumer(s) are idle: a partition is consumed by at most one member of a group, so consumers beyond the partition count do nothing.` : "Every consumer has work."}`,
      zh: `组协调者（Group Coordinator）发起再均衡（Rebalance，第 ${d.generation} 代）。分配器是 RangeAssignor（classic 协议下 Kafka 客户端的默认值；项目没有修改 \`partition.assignment.strategy\`）：${assignmentText(d)}。${idle > 0 ? `${idle} 个消费者空闲：一个分区在同一个组里最多只给一个成员消费，超过分区数的消费者没有活干。` : "每个消费者都有分区。"}`,
    }
    f.tone = idle > 0 ? "warn" : "info"
  }

  // ---- consume
  const crashAt = failure ? Math.min(3, EVENTS.length) : -1
  let actions = 0
  let crashed = false
  let guard = 0
  const hasWork = () => r.get().consumers.some((c) => c.alive && c.parts.some((p) => r.get().partitions[p].position < r.get().partitions[p].log.length))

  while (hasWork() && guard++ < 200) {
    let reassigned = false
    for (const cid of consumerIds) {
      const s0 = r.get()
      const c = s0.consumers.find((x) => x.id === cid)!
      if (!c.alive || c.parts.length === 0) continue
      // round-robin over the consumer's own partitions
      let pick = -1
      for (let j = 0; j < c.parts.length; j++) {
        const p = c.parts[(c.rr + j) % c.parts.length]
        if (s0.partitions[p].position < s0.partitions[p].log.length) { pick = p; break }
      }
      if (pick < 0) continue
      const rec = s0.partitions[pick].log[s0.partitions[pick].position]
      const attempt = (s0.deliveries[rec.id] ?? 0) + 1
      const duplicate = attempt > 1
      actions += 1

      if (!crashed && actions === crashAt) {
        crashed = true
        r.push(`${cid} crash`, {
          en: `${cid} polls P${pick} offset ${rec.offset} (${rec.id}). InboxEventProcessor commits the effect in notification_db, then the process dies BEFORE \`acknowledge()\`. The committed offset of P${pick} stays at ${s0.partitions[pick].committed}.`,
          zh: `${cid} 拉取 P${pick} 的 offset ${rec.offset}（${rec.id}）。InboxEventProcessor 在 notification_db 中提交了业务效果，然后进程在 \`acknowledge()\` 之前崩溃。P${pick} 的已提交 offset（Committed Offset）仍是 ${s0.partitions[pick].committed}。`,
        }, (d) => {
          d.deliveries[rec.id] = attempt
          d.effects += duplicate ? 0 : 1
          if (duplicate) d.duplicatesSkipped += 1
          recordOrder(d, rec)
          d.processedLog.push({ consumer: cid, recId: rec.id, partition: pick, offset: rec.offset, duplicate })
          const cc = d.consumers.find((x) => x.id === cid)!
          cc.alive = false
          cc.processed += 1
          d.crashed = cid
          for (const p of d.partitions) if (p.owner === cid) p.owner = null
          d.focus = { partition: pick, offset: rec.offset, kind: "crash" }
        }, "bad")

        const survivors = r.get().consumers.filter((x) => x.alive).map((x) => x.id)
        if (survivors.length > 0) {
          r.push("rebalance", { en: "", zh: "" }, (d) => assign(d, survivors))
          const d = r.get()
          const owner = d.partitions[pick].owner
          r.frames[r.frames.length - 1].caption = {
            en: `No heartbeat from ${cid} for \`session.timeout.ms\` (10 s in application.yaml), so the coordinator removes it and rebalances (generation ${d.generation}): ${assignmentText(d)}. P${pick} now belongs to ${owner}, which starts from the COMMITTED offset ${d.partitions[pick].committed}, not from where ${cid} stopped.`,
            zh: `${cid} 在 \`session.timeout.ms\`（application.yaml 中为 10 秒）内没有心跳，协调者把它移出组并再均衡（第 ${d.generation} 代）：${assignmentText(d)}。P${pick} 现在归 ${owner}，它从已提交的 offset ${d.partitions[pick].committed} 开始，而不是从 ${cid} 停下的位置开始。`,
          }
          r.frames[r.frames.length - 1].tone = "warn"
        } else {
          r.push("restart", { en: "", zh: "" }, (d) => {
            const cc = d.consumers.find((x) => x.id === cid)!
            cc.alive = true
            d.crashed = undefined
            assign(d, [cid])
          })
          const d = r.get()
          r.frames[r.frames.length - 1].caption = {
            en: `There is no other member to take over. The container restarts (\`restart: on-failure\` in the lab compose file), ${cid} rejoins and the rebalance (generation ${d.generation}) gives it every partition again. It resumes from the COMMITTED offsets.`,
            zh: `没有其他成员可以接管。容器重启（实验 compose 文件中的 \`restart: on-failure\`），${cid} 重新加入，再均衡（第 ${d.generation} 代）把所有分区重新分给它。它从已提交的 offset 继续。`,
          }
          r.frames[r.frames.length - 1].tone = "warn"
        }
        reassigned = true
        break
      }

      r.push(`${cid} ${rec.id}${duplicate ? " dup" : ""}`, duplicate ? {
        en: `${cid} polls P${pick} offset ${rec.offset} again: ${rec.id} is REDELIVERED (delivery #${attempt}) because its offset was never committed. The inbox insert finds the event id already present (0 rows), so no second effect is written; then \`acknowledge()\` commits offset ${rec.offset + 1}. At-least-once delivery + an idempotent consumer = one effect.`,
        zh: `${cid} 再次拉取 P${pick} 的 offset ${rec.offset}：${rec.id} 被重复投递（第 ${attempt} 次），因为它的 offset 从未提交。inbox 插入发现 event id 已存在（0 行），不写第二次业务效果；随后 \`acknowledge()\` 提交 offset ${rec.offset + 1}。至少一次投递（At-least-once）+ 幂等消费者 = 只有一次效果。`,
      } : {
        en: `${cid} polls P${pick} offset ${rec.offset} (${rec.id}), applies it in one database transaction, then \`acknowledge()\` commits offset ${rec.offset + 1} (ack mode MANUAL_IMMEDIATE: synchronously, right after the database commit).`,
        zh: `${cid} 拉取 P${pick} 的 offset ${rec.offset}（${rec.id}），在一个数据库事务里处理，然后 \`acknowledge()\` 提交 offset ${rec.offset + 1}（ack 模式 MANUAL_IMMEDIATE：在数据库提交之后立即同步提交）。`,
      }, (d) => {
        d.deliveries[rec.id] = attempt
        if (duplicate) d.duplicatesSkipped += 1
        else d.effects += 1
        recordOrder(d, rec)
        d.processedLog.push({ consumer: cid, recId: rec.id, partition: pick, offset: rec.offset, duplicate })
        const part = d.partitions[pick]
        part.position = rec.offset + 1
        part.committed = rec.offset + 1
        const cc = d.consumers.find((x) => x.id === cid)!
        cc.processed += 1
        cc.rr = (cc.parts.indexOf(pick) + 1) % cc.parts.length
        d.focus = { partition: pick, offset: rec.offset, kind: duplicate ? "redeliver" : "process" }
      }, duplicate ? "warn" : "ok")
    }
    if (reassigned) continue
  }

  // ---- result
  const s = r.get()
  const idle = s.consumers.filter((c) => c.alive && c.parts.length === 0).length
  const dupTotal = s.duplicatesSkipped
  r.push("result", {
    en: `All partitions are fully committed (lag 0). ${EVENTS.length} records, ${s.effects} effects, ${dupTotal} duplicate deliver${dupTotal === 1 ? "y" : "ies"} skipped by the inbox. ${s.orderViolations.length === 0 ? "Per-key order held: each registration's v1 was applied before its v2, because one key lives in one partition and a partition is read in offset order." : `Per-key order was NOT preserved for ${s.orderViolations.join(", ")}: without a key, events of one registration landed in different partitions that are read independently (the project's aggregate_version guard in the projection would repair this).`}${idle ? ` ${idle} consumer(s) stayed idle.` : ""}`,
    zh: `所有分区都已提交完毕（lag 为 0）。${EVENTS.length} 条记录，${s.effects} 次业务效果，${dupTotal} 次重复投递被 inbox 跳过。${s.orderViolations.length === 0 ? "按 key 的顺序得到保证：每个报名的 v1 都在 v2 之前处理，因为同一个 key 只在一个分区里，而分区按 offset 顺序读取。" : `${s.orderViolations.join("、")} 的按 key 顺序没有保证：没有 key 时，同一个报名的事件落在不同分区，分区之间独立消费（项目中 projection 的 aggregate_version 版本保护会修复这种乱序）。`}${idle ? `${idle} 个消费者始终空闲。` : ""}`,
  }, () => {}, s.orderViolations.length ? "warn" : "ok")
  return r.frames
}

function recordOrder(d: HState, rec: HRec) {
  const list = (d.firstOrder[rec.agg] ??= [])
  if (list.includes(rec.ver)) return
  if (list.length && list[list.length - 1] > rec.ver && !d.orderViolations.includes(rec.agg)) d.orderViolations.push(rec.agg)
  list.push(rec.ver)
}

// ---------------------------------------------------------------------------------------------

function View({ frame }: { frame: SimFrame<HState> }) {
  const s = frame.state
  return (
    <div className="simh">
      <div className="simh-meta">
        <span className="code">events.Registration</span>
        <span>group <span className="code">notification-service</span></span>
        <span><T v={{ en: "generation", zh: "代（generation）" }} inline /> {s.generation}</span>
        <span>RangeAssignor</span>
      </div>
      <div className="sim-panel simh-parts">
        <h4><T v={{ en: "Partitions (log, committed offset)", zh: "分区（日志与已提交 offset）" }} inline /></h4>
        {s.partitions.map((p) => {
          const lag = p.log.length - p.committed
          return (
            <div key={p.id} className="simh-row">
              <div className="simh-rowhead">
                <strong>P{p.id}</strong>
                <span className={`simh-owner ${p.owner ? "" : "none"}`}>{p.owner ?? "—"}</span>
              </div>
              <ol className="simh-log" aria-label={`partition ${p.id}`}>
                {p.log.map((rec) => {
                  const f = s.focus && s.focus.partition === p.id && s.focus.offset === rec.offset ? s.focus.kind : ""
                  const n = s.deliveries[rec.id] ?? 0
                  return (
                    <li key={rec.offset} className={`simh-rec simh-k-${rec.agg} ${rec.offset < p.committed ? "done" : ""} ${f ? `focus-${f}` : ""}`} title={rec.key ?? "null key"}>
                      <span className="simh-off">{rec.offset}</span>
                      <span className="simh-lab">{rec.id}</span>
                      {n > 1 && <span className="simh-dup">×{n}</span>}
                    </li>
                  )
                })}
                {p.log.length === 0 && <li className="simh-empty">empty</li>}
              </ol>
              <div className="simh-offsets">
                committed={p.committed} · end={p.log.length} · <span className={lag ? "warn" : "ok"}>lag={lag}</span>
              </div>
            </div>
          )
        })}
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4><T v={{ en: "Consumers", zh: "消费者" }} inline /></h4>
          <ul className="simh-cons">
            {s.consumers.map((c) => (
              <li key={c.id} className={!c.alive ? "dead" : c.parts.length === 0 ? "idle" : ""}>
                <strong>{c.id}</strong>{" "}
                {!c.alive ? <T v={{ en: "crashed", zh: "已崩溃" }} inline /> : c.parts.length === 0 ? <T v={{ en: "idle (no partition)", zh: "空闲（无分区）" }} inline /> : c.parts.map((p) => `P${p}`).join(", ")}
                <span className="muted"> · {c.processed} <T v={{ en: "polled", zh: "已处理" }} inline /></span>
              </li>
            ))}
          </ul>
        </div>
        <div className="sim-panel">
          <h4><T v={{ en: "Downstream (notification_db)", zh: "下游（notification_db）" }} inline /></h4>
          <table className="sim-table">
            <tbody>
              <tr><th><T v={{ en: "effects (inbox rows)", zh: "业务效果（inbox 行）" }} inline /></th><td>{s.effects}</td></tr>
              <tr><th><T v={{ en: "duplicates skipped", zh: "跳过的重复" }} inline /></th><td className={s.duplicatesSkipped ? "warn" : ""}>{s.duplicatesSkipped}</td></tr>
              <tr><th><T v={{ en: "per-key order", zh: "按 key 的顺序" }} inline /></th><td className={s.orderViolations.length ? "bad" : "ok"}>{s.orderViolations.length ? `violated: ${s.orderViolations.join(", ")}` : "ok"}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<HState> = {
  id: "h-kafka-partitions",
  letter: "H",
  category: "distributed",
  title: { en: "Kafka partitions, keys and consumer groups", zh: "Kafka 分区、key 与消费者组" },
  description: {
    en: "Registration events flow into `events.Registration`. Change the partition count, the number of consumers, the keying and a consumer crash, and watch assignment, offsets, per-key ordering, idle consumers and at-least-once redelivery.",
    zh: "报名事件写入 `events.Registration`。调整分区数、消费者数、key 方式以及消费者崩溃，观察分区分配、offset、按 key 的顺序、空闲消费者，以及至少一次（At-least-once）的重复投递。",
  },
  params: [
    { kind: "number", id: "partitions", label: { en: "Partitions", zh: "分区数" }, min: 1, max: 6, default: 3 },
    { kind: "number", id: "consumers", label: { en: "Consumers in the group", zh: "组内消费者数" }, min: 1, max: 6, default: 2 },
    {
      kind: "select", id: "keyMode", label: { en: "Message key", zh: "消息 key" }, default: "aggregate", options: [
        { id: "aggregate", label: { en: "Per-aggregate key (registration id, real)", zh: "按聚合 key（registration id，真实配置）" } },
        { id: "same", label: { en: "Same key for everything (hypothetical)", zh: "所有记录同一个 key（假设）" } },
        { id: "null", label: { en: "Null key, round-robin (hypothetical)", zh: "null key，轮询（假设）" } },
      ],
    },
    {
      kind: "select", id: "failure", label: { en: "Consumer failure", zh: "消费者故障" }, default: "off", options: [
        { id: "off", label: { en: "None", zh: "无" } },
        { id: "on", label: { en: "Crash after commit, before ack", zh: "提交后、ack 前崩溃" } },
      ],
    },
  ],
  build: (p) => buildKafkaFrames(Number(p.partitions), Number(p.consumers), String(p.keyMode), p.failure === "on"),
  View,
  refs: ["s2.topic-provisioner-doc", "s2.create-topics-registration", "s2.notif-topic-props", "s2.notif-kafka-config", "s2.outbox-connector-router", "s2.listener-onrecord", "s2.rebalance-metrics"],
  lessonIds: ["m11-partitions-keys-ordering", "m11-consumer-groups-rebalance", "m11-delivery-semantics"],
  simplifications: {
    en: "Partition choice for keyed records uses a faithful port of Kafka's murmur2 partitioner (checked against kafka-clients 4.2.1), applied to illustrative patterned UUIDs; real registration ids are random. The real Java producer does NOT round-robin null keys: since Kafka 2.4 it uses sticky partitioning (a batch fills one partition before switching); the project never sends null keys anyway. Assignment follows RangeAssignor, the effective default of the classic group protocol in kafka-clients 4.x (default list `[RangeAssignor, CooperativeStickyAssignor]`, `group.protocol=classic`), with consumers sorted by name instead of by member id, and an eager (stop-the-world) rebalance. Consumers process one record per turn in a fixed order; real consumers poll batches (`max-poll-records: 50`) concurrently. In the real service `notification.consumer.concurrency` defaults to 1 per instance; more consumers mean more instances or a higher concurrency. A crashed consumer does not rejoin when survivors exist. The duplicate is suppressed by the inbox (Playground J); the error handler's in-place retry and the dead-letter topic are not shown.",
    zh: "带 key 记录的分区选择使用了与 Kafka murmur2 分区器一致的移植实现（已用 kafka-clients 4.2.1 校验），但 key 是有规律的示意 UUID；真实的 registration id 是随机的。真实的 Java 生产者对 null key 并不轮询：从 Kafka 2.4 起使用粘性分区（Sticky Partitioning，一个批次写满一个分区再换）；而项目根本不会发送 null key。分配采用 RangeAssignor——kafka-clients 4.x 在 classic 组协议下实际生效的默认值（默认列表 `[RangeAssignor, CooperativeStickyAssignor]`，`group.protocol=classic`）；这里按消费者名字而非 member id 排序，并且是急切式（Eager，全部暂停）的再均衡。消费者按固定顺序每轮处理一条记录；真实消费者会并发地批量拉取（`max-poll-records: 50`）。真实服务中 `notification.consumer.concurrency` 默认每个实例为 1；更多消费者意味着更多实例或更高并发。有幸存者时崩溃的消费者不会重新加入。重复由 inbox 消除（见 Playground J）；错误处理器的原地重试和死信 topic 没有展示。",
  },
}

export default sim
