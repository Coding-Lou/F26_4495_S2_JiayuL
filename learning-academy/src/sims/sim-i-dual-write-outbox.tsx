import type { L } from "../content/schema"
import type { SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-i-dual-write-outbox.css"

export interface IRow { id: string }
export interface IKafka { offset: number; id: string; duplicate?: boolean }
export interface IWal { lsn: string; id: string }
export interface ILane {
  committed: IRow[]
  outbox: IRow[]
  wal: IWal[]
  /** Index into wal of the first entry NOT yet confirmed by the connector (slot confirmed_flush). */
  confirmed: number
  kafka: IKafka[]
  lost: string[]
  activity: L
  tone: "ok" | "warn" | "bad" | "info"
}
export interface IState { crash: string; kafkaUp: boolean; current: number; unsafe: ILane; outbox: ILane }

function recorder(initial: IState) {
  const frames: SimFrame<IState>[] = []
  let s: IState = structuredClone(initial)
  return {
    get: () => s,
    push(phase: string, caption: L, mut: (d: IState) => void, tone: SimFrame<IState>["tone"] = "info") {
      const next = structuredClone(s)
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

const lsn = (i: number) => `0/${(0x16b3a28 + i * 0x1f8).toString(16).toUpperCase()}`
const lane = (): ILane => ({ committed: [], outbox: [], wal: [], confirmed: 0, kafka: [], lost: [], activity: { en: "idle", zh: "空闲" }, tone: "info" })

/**
 * @param n          number of business changes
 * @param crash      none | after-commit | during-publish | kafka-down
 * @param downSteps  how many consecutive changes see Kafka unavailable (kafka-down only)
 */
export function buildDualWriteFrames(n: number, crash: string, downSteps: number): SimFrame<IState>[] {
  const k = Math.ceil(n / 2) // the change the crash hits (1-based)
  const downFrom = k
  const downTo = Math.min(n, k + downSteps - 1)
  const isDown = (i: number) => crash === "kafka-down" && i >= downFrom && i <= downTo
  const r = recorder({ crash, kafkaUp: true, current: 0, unsafe: lane(), outbox: lane() })

  r.push("start", {
    en: `${n} business changes are committed in two designs side by side. Left: the UNSAFE dual write (commit the row, then \`kafkaTemplate.send\`), the lab baseline \`EventsLabController#dualWrite\`. Right: the transactional outbox (business row + outbox row in ONE transaction; Debezium reads the WAL and its Outbox Event Router publishes).${crash !== "none" ? ` The failure hits change #${k}${crash === "kafka-down" ? `${downTo > k ? `–#${downTo}` : ""}` : ""}.` : ""}`,
    zh: `${n} 个业务变更在两种设计中并排提交。左边：不安全的双写（Dual Write，先提交数据库行，再 \`kafkaTemplate.send\`），即实验基线 \`EventsLabController#dualWrite\`。右边：事务性 Outbox（业务行 + outbox 行在同一个事务里；Debezium 读取 WAL，由 Outbox Event Router 发布）。${crash !== "none" ? `故障发生在第 ${k}${crash === "kafka-down" && downTo > k ? `–${downTo}` : ""} 个变更。` : ""}`,
  }, () => {})

  /** Debezium relay pass: publish every committed-but-unconfirmed outbox row when Kafka is up. */
  const relay = (d: IState, dupFirst: boolean) => {
    const o = d.outbox
    const pending = o.wal.slice(o.confirmed)
    if (!d.kafkaUp || pending.length === 0) return pending.length
    for (const w of pending) {
      if (dupFirst && w === pending[0]) o.kafka.push({ offset: o.kafka.length, id: w.id })
      o.kafka.push({ offset: o.kafka.length, id: w.id, duplicate: o.kafka.some((x) => x.id === w.id) })
    }
    o.confirmed = o.wal.length
    return pending.length
  }

  for (let i = 1; i <= n; i++) {
    const id = `E${i}`
    const down = isDown(i)
    const wasDown = isDown(i - 1)
    if (down && !wasDown) {
      r.push("Kafka down", {
        en: `Kafka becomes unreachable before change #${i}. Both applications keep committing to PostgreSQL: neither design lets Kafka block the database write.`,
        zh: `在第 ${i} 个变更前 Kafka 变得不可达。两边的应用都继续向 PostgreSQL 提交：两种设计都不会让 Kafka 阻塞数据库写入。`,
      }, (d) => { d.kafkaUp = false }, "warn")
    }
    if (!down && wasDown) {
      r.push("Kafka back", {
        en: "Kafka is reachable again.",
        zh: "Kafka 恢复可达。",
      }, (d) => { d.kafkaUp = true }, "info")
    }

    // ---- commit (both lanes)
    r.push(`commit ${id}`, {
      en: `Change ${id} commits. Unsafe lane: \`INSERT\` business row, \`COMMIT\`. Outbox lane: \`INSERT\` business row + \`INSERT INTO registration_domain_outbox\`, one \`COMMIT\`, written to the WAL at ${lsn(i)}.`,
      zh: `变更 ${id} 提交。不安全通道：\`INSERT\` 业务行，\`COMMIT\`。Outbox 通道：\`INSERT\` 业务行 + \`INSERT INTO registration_domain_outbox\`，一次 \`COMMIT\`，写入 WAL 位置 ${lsn(i)}。`,
    }, (d) => {
      d.current = i
      d.unsafe.committed.push({ id })
      d.unsafe.activity = { en: `${id} committed; send() is next`, zh: `${id} 已提交；下一步 send()` }
      d.unsafe.tone = "info"
      d.outbox.committed.push({ id })
      d.outbox.outbox.push({ id })
      d.outbox.wal.push({ lsn: lsn(i), id })
      d.outbox.activity = { en: `${id} + outbox row committed atomically`, zh: `${id} 与 outbox 行原子提交` }
      d.outbox.tone = "ok"
    })

    // ---- publish step
    if (crash === "after-commit" && i === k) {
      r.push(`crash ${id}`, {
        en: `The process dies right after the COMMIT of ${id}, before \`send()\`. Unsafe lane: the row is committed and nothing remembers that an event is owed: ${id} is LOST forever (exactly what E14 simulates by skipping the send). Outbox lane: the same crash is harmless; the outbox row is already in the WAL and delivery is Debezium's job.`,
        zh: `进程在 ${id} 的 COMMIT 之后、\`send()\` 之前崩溃。不安全通道：数据行已提交，却没有任何地方记得还欠一个事件：${id} 永久丢失（E14 正是通过跳过 send 来模拟这一点）。Outbox 通道：同样的崩溃无害；outbox 行已经在 WAL 里，投递是 Debezium 的职责。`,
      }, (d) => {
        d.unsafe.lost.push(id)
        d.unsafe.activity = { en: `crashed after commit: ${id} lost`, zh: `提交后崩溃：${id} 丢失` }
        d.unsafe.tone = "bad"
        relay(d, false)
        d.outbox.activity = { en: `app crashed; Debezium still publishes ${id}`, zh: `应用崩溃；Debezium 仍发布 ${id}` }
        d.outbox.tone = "ok"
      }, "bad")
      continue
    }
    if (crash === "during-publish" && i === k) {
      r.push(`crash in send ${id}`, {
        en: `Unsafe lane: \`send()\` is asynchronous; ${id} sits in the producer's in-memory batch when the process dies, so it never reaches the broker: LOST. The application cannot even tell; had the broker appended it just before the crash, a blind retry would publish it twice. Outbox lane (the publisher here is Debezium): the connector task dies after the broker appended ${id} but before its position was confirmed, so on restart it reads again from the slot's \`confirmed_flush_lsn\` and produces ${id} a SECOND time. Duplicate, not loss: at-least-once, which the inbox handles (Playground J).`,
        zh: `不安全通道：\`send()\` 是异步的；进程崩溃时 ${id} 还在生产者的内存批次里，没有到达 broker：丢失。应用甚至无法判断；如果 broker 恰好在崩溃前已经追加了它，盲目重试就会发布两次。Outbox 通道（这里的发布者是 Debezium）：连接器任务在 broker 追加 ${id} 之后、位置确认之前崩溃，重启后从 slot 的 \`confirmed_flush_lsn\` 重新读取，再次发布 ${id}。是重复而不是丢失：至少一次（At-least-once），由 inbox 处理（见 Playground J）。`,
      }, (d) => {
        d.unsafe.lost.push(id)
        d.unsafe.activity = { en: `crashed inside send(): ${id} lost`, zh: `send() 中崩溃：${id} 丢失` }
        d.unsafe.tone = "bad"
        relay(d, true)
        d.outbox.activity = { en: `connector restarted from confirmed_flush_lsn: ${id} twice`, zh: `连接器从 confirmed_flush_lsn 重启：${id} 出现两次` }
        d.outbox.tone = "warn"
      }, "warn")
      continue
    }
    if (down) {
      r.push(`send ${id} fails`, {
        en: `Unsafe lane: \`send(...).get(10, SECONDS)\` times out; the code counts a send failure and moves on (a committed transaction cannot be rolled back): ${id} is LOST. Outbox lane: Kafka Connect cannot produce either, so ${id} waits in the WAL; the replication slot keeps \`confirmed_flush_lsn\` at ${lsn(r.get().outbox.confirmed)} and PostgreSQL retains every WAL record after it.`,
        zh: `不安全通道：\`send(...).get(10, SECONDS)\` 超时；代码记一次发送失败后继续（已提交的事务无法回滚）：${id} 丢失。Outbox 通道：Kafka Connect 同样无法发布，${id} 留在 WAL 中；复制槽（Replication Slot）的 \`confirmed_flush_lsn\` 停在 ${lsn(r.get().outbox.confirmed)}，PostgreSQL 保留其后的所有 WAL 记录。`,
      }, (d) => {
        d.unsafe.lost.push(id)
        d.unsafe.activity = { en: `send failed: ${id} lost`, zh: `发送失败：${id} 丢失` }
        d.unsafe.tone = "bad"
        const pending = relay(d, false)
        d.outbox.activity = { en: `Kafka down: ${pending} event(s) retained in WAL`, zh: `Kafka 不可用：${pending} 个事件保留在 WAL 中` }
        d.outbox.tone = "warn"
      }, "warn")
      continue
    }
    const backlog = r.get().outbox.wal.length - r.get().outbox.confirmed
    r.push(`publish ${id}`, backlog > 1 ? {
      en: `Unsafe lane: ${id} is sent and acknowledged. Outbox lane: Debezium resumes from \`confirmed_flush_lsn\` and publishes the ${backlog} retained events in commit order, then confirms the new position. Nothing committed during the outage is missing.`,
      zh: `不安全通道：${id} 发送并得到确认。Outbox 通道：Debezium 从 \`confirmed_flush_lsn\` 继续，按提交顺序发布保留的 ${backlog} 个事件，然后确认新位置。故障期间提交的内容一个不少。`,
    } : {
      en: `Unsafe lane: \`send()\` succeeds, ${id} is on \`events.LabDirect\`. Outbox lane: Debezium decodes the outbox INSERT from the WAL, the router publishes ${id}, and the slot confirms ${lsn(i)}.`,
      zh: `不安全通道：\`send()\` 成功，${id} 进入 \`events.LabDirect\`。Outbox 通道：Debezium 从 WAL 解码出 outbox INSERT，路由器发布 ${id}，slot 确认 ${lsn(i)}。`,
    }, (d) => {
      d.unsafe.kafka.push({ offset: d.unsafe.kafka.length, id })
      d.unsafe.activity = { en: `${id} published`, zh: `${id} 已发布` }
      d.unsafe.tone = "ok"
      relay(d, false)
      d.outbox.activity = { en: backlog > 1 ? `backlog of ${backlog} drained` : `${id} published by Debezium`, zh: backlog > 1 ? `积压的 ${backlog} 个已发布` : `${id} 由 Debezium 发布` }
      d.outbox.tone = "ok"
    }, backlog > 1 ? "ok" : "info")
  }

  // Kafka still down at the end: bring it back so the outbox lane can drain.
  if (!r.get().kafkaUp || r.get().outbox.confirmed < r.get().outbox.wal.length) {
    const backlog = r.get().outbox.wal.length - r.get().outbox.confirmed
    r.push("Kafka back, drain", {
      en: `Kafka is reachable again. Debezium resumes from \`confirmed_flush_lsn\` and publishes the ${backlog} retained event(s). The unsafe lane has nothing to resend: it never stored what it owed.`,
      zh: `Kafka 恢复可达。Debezium 从 \`confirmed_flush_lsn\` 继续，发布保留的 ${backlog} 个事件。不安全通道没有任何东西可以补发：它从未保存过欠下的事件。`,
    }, (d) => {
      d.kafkaUp = true
      relay(d, false)
      d.outbox.activity = { en: `backlog of ${backlog} drained`, zh: `积压的 ${backlog} 个已发布` }
      d.outbox.tone = "ok"
    }, "ok")
  }

  const s = r.get()
  const uniqueOutbox = new Set(s.outbox.kafka.map((x) => x.id)).size
  const dups = s.outbox.kafka.length - uniqueOutbox
  r.push("result", {
    en: `Unsafe dual write: ${s.unsafe.committed.length} committed, ${s.unsafe.kafka.length} published, ${s.unsafe.lost.length} lost${s.unsafe.lost.length ? ` (${s.unsafe.lost.join(", ")})` : ""}. Outbox: ${s.outbox.committed.length} committed, ${uniqueOutbox} unique events published, 0 lost${dups ? `, ${dups} duplicate (handled by the consumer's inbox)` : ""}. The recorded Performance Lab run of experiment E14 shows the same shape: 60 changes with every 5th failing gave 12 missing on the direct path and 0 missing through the outbox.`,
    zh: `不安全双写：提交 ${s.unsafe.committed.length}，发布 ${s.unsafe.kafka.length}，丢失 ${s.unsafe.lost.length}${s.unsafe.lost.length ? `（${s.unsafe.lost.join("、")}）` : ""}。Outbox：提交 ${s.outbox.committed.length}，发布 ${uniqueOutbox} 个不同事件，丢失 0${dups ? `，重复 ${dups} 个（由消费者的 inbox 处理）` : ""}。性能实验室中 E14 的录制结果呈现同样的规律：60 个变更、每第 5 个失败，直接发布路径缺失 12 个，outbox 缺失 0 个。`,
  }, () => {}, s.unsafe.lost.length ? "warn" : "ok")
  return r.frames
}

// ---------------------------------------------------------------------------------------------

function LaneView({ title, l, outbox, kafkaUp }: { title: L; l: ILane; outbox: boolean; kafkaUp: boolean }) {
  const delivered = new Set(l.kafka.map((x) => x.id))
  return (
    <div className={`sim-panel simi-lane ${outbox ? "simi-safe" : "simi-unsafe"}`}>
      <h4><T v={title} inline /></h4>
      <div className={`simi-activity tone-${l.tone}`}><T v={l.activity} inline /></div>
      <div className="simi-stage">
        <div className="simi-box">
          <div className="simi-boxhead">PostgreSQL</div>
          <ul className="simi-chips">
            {l.committed.map((row) => (
              <li key={row.id} className={l.lost.includes(row.id) ? "lost" : delivered.has(row.id) ? "ok" : "pending"}>
                {row.id}{outbox && <span className="simi-ob" title="registration_domain_outbox">+ob</span>}
              </li>
            ))}
          </ul>
        </div>
        {outbox && (
          <div className="simi-box">
            <div className="simi-boxhead">WAL · slot dbz_outbox_slot</div>
            <ul className="simi-wal">
              {l.wal.map((w, i) => (
                <li key={w.lsn} className={i < l.confirmed ? "confirmed" : "retained"}><span className="code">{w.lsn}</span> {w.id}</li>
              ))}
            </ul>
            <div className="simi-note">confirmed_flush: {l.confirmed > 0 ? l.wal[l.confirmed - 1].lsn : "—"} · <T v={{ en: "retained", zh: "保留" }} inline /> {l.wal.length - l.confirmed}</div>
          </div>
        )}
        <div className={`simi-box ${kafkaUp ? "" : "down"}`}>
          <div className="simi-boxhead">Kafka · {outbox ? "events.LabOutbox" : "events.LabDirect"} {kafkaUp ? "" : "(down)"}</div>
          <ul className="simi-chips">
            {l.kafka.map((x) => <li key={x.offset} className={x.duplicate ? "dup" : "ok"}>{x.id}{x.duplicate ? " ×2" : ""}</li>)}
            {l.kafka.length === 0 && <li className="empty">—</li>}
          </ul>
        </div>
      </div>
      <table className="sim-table">
        <tbody>
          <tr><th><T v={{ en: "committed", zh: "已提交" }} inline /></th><td>{l.committed.length}</td></tr>
          <tr><th><T v={{ en: "published (unique)", zh: "已发布（去重）" }} inline /></th><td>{delivered.size}</td></tr>
          <tr><th><T v={{ en: "lost", zh: "丢失" }} inline /></th><td className={l.lost.length ? "bad" : "ok"}>{l.lost.length ? l.lost.join(", ") : 0}</td></tr>
        </tbody>
      </table>
    </div>
  )
}

function View({ frame }: { frame: SimFrame<IState> }) {
  const s = frame.state
  return (
    <div className="sim-grid simi">
      <LaneView title={{ en: "Unsafe: commit, then publish", zh: "不安全：先提交，再发布" }} l={s.unsafe} outbox={false} kafkaUp={s.kafkaUp} />
      <LaneView title={{ en: "Transactional outbox + Debezium", zh: "事务性 Outbox + Debezium" }} l={s.outbox} outbox kafkaUp={s.kafkaUp} />
    </div>
  )
}

const sim: Simulation<IState> = {
  id: "i-dual-write-outbox",
  letter: "I",
  category: "distributed",
  title: { en: "Dual write versus transactional outbox", zh: "双写 vs 事务性 Outbox" },
  description: {
    en: "The same business changes, two ways to tell Kafka about them. Inject a crash after the commit, a crash during the publish, or a Kafka outage, and see which events the dual write loses and how the outbox (WAL + Debezium) recovers them.",
    zh: "同样的业务变更，两种通知 Kafka 的方式。注入提交后崩溃、发布中崩溃或 Kafka 宕机，看双写丢了哪些事件，以及 outbox（WAL + Debezium）如何把它们找回来。",
  },
  params: [
    { kind: "number", id: "events", label: { en: "Business changes", zh: "业务变更数" }, min: 3, max: 8, default: 5 },
    {
      kind: "select", id: "crash", label: { en: "Failure", zh: "故障" }, default: "after-commit", options: [
        { id: "none", label: { en: "None", zh: "无" } },
        { id: "after-commit", label: { en: "Crash after DB commit, before publish", zh: "数据库提交后、发布前崩溃" } },
        { id: "during-publish", label: { en: "Crash during publish", zh: "发布过程中崩溃" } },
        { id: "kafka-down", label: { en: "Kafka down for N changes", zh: "Kafka 宕机 N 个变更" } },
      ],
    },
    { kind: "number", id: "down", label: { en: "N (Kafka down only)", zh: "N（仅 Kafka 宕机）" }, min: 1, max: 4, default: 2 },
  ],
  build: (p) => buildDualWriteFrames(Number(p.events), String(p.crash), Number(p.down)),
  View,
  refs: ["s2.lab-dual-write", "s2.lab-outbox-variant", "s2.fulfill-tx", "s2.outbox-recorder", "s2.outbox-writer", "s2.v5-outbox", "s2.outbox-connector-slot", "s2.outbox-connector-router"],
  lessonIds: ["m13-dual-write", "m13-domain-outbox", "m13-outbox-event-router", "m13-crash-windows"],
  simplifications: {
    en: "The unsafe lane models the lab-only baseline `EventsLabController#dualWrite` (experiment E14), which the product never uses; the product writes its outbox row in `RegistrationFulfillmentService#fulfill` through `DomainOutboxRecorder`. The crash always hits the middle change, and the application is shown continuing afterwards as if restarted. LSNs are illustrative. The outbox lane collapses Debezium's work (logical decoding through slot `dbz_outbox_slot`, the Outbox Event Router, Kafka Connect offset commits and the slot's confirmed flush) into one step per change; real Debezium confirms positions asynchronously, so a restart can replay more than one record. A Kafka outage also stops Kafka Connect itself in the lab; here it is shown as 'cannot produce'. The E14 numbers quoted in the last frame come from the recorded run `perf-lab/recorded/20261201-120741-e14-c601` (N=60, failEveryNth=5: direct missing 12, outbox missing 0); E14 simulates the crash by skipping the send after the commit, not by killing a process.",
    zh: "不安全通道模拟的是仅存在于实验室的基线 `EventsLabController#dualWrite`（实验 E14），产品从不使用；产品在 `RegistrationFulfillmentService#fulfill` 中通过 `DomainOutboxRecorder` 写 outbox 行。崩溃固定发生在中间那个变更，之后应用被展示为“重启后继续”。LSN 是示意值。Outbox 通道把 Debezium 的工作（通过 slot `dbz_outbox_slot` 的逻辑解码、Outbox Event Router、Kafka Connect 的 offset 提交以及 slot 的确认刷新）压缩为每个变更一步；真实的 Debezium 异步确认位置，因此一次重启可能重放不止一条记录。实验中 Kafka 宕机也会让 Kafka Connect 本身停止工作；这里简化为“无法发布”。最后一帧引用的 E14 数据来自录制结果 `perf-lab/recorded/20261201-120741-e14-c601`（N=60，failEveryNth=5：直接路径缺失 12，outbox 缺失 0）；E14 通过在提交后跳过发送来模拟崩溃，而不是真的杀死进程。",
  },
}

export default sim
