import type { L } from "../content/schema"
import type { SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-j-inbox.css"

export interface JRecord { offset: number; eventId: string; copy: number }
export interface JStmt { sql: string; rows: number | null }
export interface JState {
  mode: string
  log: JRecord[]
  /** The consumer group's committed offset: the next offset a (re)started consumer reads. */
  committed: number
  current: number | null
  attempts: Record<number, number>
  process: "running" | "down"
  tx: { state: "open" | "committed" | "rolled back"; stmts: JStmt[] } | null
  inbox: { eventId: string; processed: boolean; pending: boolean }[]
  projection: { status: string; version: number; pending: boolean } | null
  intents: { n: number; sourceEventId: string; pending: boolean }[]
  counters: { processed: number; duplicate: number }
  stage: "poll" | "tx" | "commit" | "ack" | "crash" | "idle"
}

const EVENT_ID = "9b2e4f10-3c7d-4a58-8e21-6f0d1c2b3a49" // illustrative
const BASE_OFFSET = 41

function recorder(initial: JState) {
  const frames: SimFrame<JState>[] = []
  let s: JState = structuredClone(initial)
  return {
    get: () => s,
    push(phase: string, caption: L, mut: (d: JState) => void, tone: SimFrame<JState>["tone"] = "info") {
      const next = structuredClone(s)
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

const SQL = {
  inbox: "INSERT INTO inbox_events (consumer, event_id) VALUES ('notification-projection', :eventId) ON CONFLICT (consumer, event_id) DO NOTHING",
  projection: "INSERT INTO registration_projection … ON CONFLICT (registration_id) DO UPDATE … WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version",
  intent: "INSERT INTO notification_intents (id, source_event_id, …) VALUES (…) ON CONFLICT (source_event_id) DO NOTHING",
  unsafeIntent: "INSERT INTO notification_intents_unsafe_lab (…) VALUES (…)   -- no ON CONFLICT (lab baseline)",
  mark: "UPDATE inbox_events SET processed_at = clock_timestamp() WHERE consumer = … AND event_id = :eventId",
}

/**
 * @param duplicates extra physical copies of the same event (same event id, later offsets)
 * @param crash      none | before-commit | after-commit (hits the first delivery once)
 * @param mode       INBOX (real default) | UNSAFE_NO_INBOX (lab-only baseline)
 */
export function buildInboxFrames(duplicates: number, crash: string, mode: string): SimFrame<JState>[] {
  const inboxMode = mode === "INBOX"
  const log: JRecord[] = Array.from({ length: duplicates + 1 }, (_, i) => ({ offset: BASE_OFFSET + i, eventId: EVENT_ID, copy: i + 1 }))
  const r = recorder({
    mode, log, committed: BASE_OFFSET, current: null, attempts: {}, process: "running", tx: null,
    inbox: [], projection: null, intents: [], counters: { processed: 0, duplicate: 0 }, stage: "idle",
  })

  r.push("start", {
    en: `Partition 1 of \`events.Registration\` holds ${log.length} record(s) with the SAME event id \`${EVENT_ID.slice(0, 8)}…\` (RegistrationConfirmed, aggregate_version 1)${duplicates ? `: one original and ${duplicates} physical cop${duplicates === 1 ? "y" : "ies"}, as Debezium can re-emit after a restart (at-least-once)` : ""}. Consumer mode: ${inboxMode ? "INBOX (the default)" : "UNSAFE_NO_INBOX (lab-only baseline, needs notification.perf-lab.enabled)"}. The group's committed offset is ${BASE_OFFSET}.`,
    zh: `\`events.Registration\` 的分区 1 中有 ${log.length} 条记录，event id 都是 \`${EVENT_ID.slice(0, 8)}…\`（RegistrationConfirmed，aggregate_version 1）${duplicates ? `：1 条原始记录和 ${duplicates} 条物理副本，Debezium 重启后就可能重发（至少一次）` : ""}。消费者模式：${inboxMode ? "INBOX（默认）" : "UNSAFE_NO_INBOX（仅实验室基线，需要 notification.perf-lab.enabled）"}。组的已提交 offset 为 ${BASE_OFFSET}。`,
  }, () => {})

  let crashed = false
  let guard = 0
  while (r.get().committed < BASE_OFFSET + log.length && guard++ < 50) {
    const offset = r.get().committed
    const rec = log[offset - BASE_OFFSET]
    const attempt = (r.get().attempts[offset] ?? 0) + 1
    r.push(`poll ${offset}`, {
      en: `\`RegistrationEventListener#onRecord\` receives offset ${offset} (copy ${rec.copy}, delivery attempt ${attempt}). \`InboxEventProcessor#process\` opens ONE transaction (TransactionTemplate, 15 s timeout).`,
      zh: `\`RegistrationEventListener#onRecord\` 收到 offset ${offset}（第 ${rec.copy} 份，第 ${attempt} 次投递）。\`InboxEventProcessor#process\` 开启一个事务（TransactionTemplate，超时 15 秒）。`,
    }, (d) => {
      d.current = offset
      d.attempts[offset] = attempt
      d.process = "running"
      d.tx = { state: "open", stmts: [] }
      d.stage = "poll"
    })

    // ---- 1. inbox insert
    let duplicate = false
    if (inboxMode) {
      duplicate = r.get().inbox.some((x) => x.eventId === rec.eventId && !x.pending)
      r.push(duplicate ? `inbox 0 rows` : `inbox 1 row`, duplicate ? {
        en: "`INSERT INTO inbox_events … ON CONFLICT DO NOTHING` returns 0 rows: the primary key (consumer, event_id) already holds this event. It is a duplicate, so NO effect statement runs.",
        zh: "`INSERT INTO inbox_events … ON CONFLICT DO NOTHING` 返回 0 行：主键 (consumer, event_id) 中已有这个事件。这是重复消息，不执行任何业务语句。",
      } : {
        en: "`INSERT INTO inbox_events … ON CONFLICT DO NOTHING` returns 1 row: first time this consumer sees this event id. The row is visible only inside this transaction until COMMIT.",
        zh: "`INSERT INTO inbox_events … ON CONFLICT DO NOTHING` 返回 1 行：这个消费者第一次见到该 event id。在 COMMIT 之前，这一行只在本事务内可见。",
      }, (d) => {
        d.tx!.stmts.push({ sql: SQL.inbox, rows: duplicate ? 0 : 1 })
        if (!duplicate) d.inbox.push({ eventId: rec.eventId, processed: false, pending: true })
        d.stage = "tx"
      }, duplicate ? "warn" : "info")
    }

    if (duplicate) {
      r.push(`commit (no-op)`, {
        en: "The method returns `duplicateEvent()`; the transaction commits with nothing changed. The counter `duplicate` moves only after the commit.",
        zh: "方法返回 `duplicateEvent()`；事务提交，什么都没改变。`duplicate` 计数器只在提交之后才增加。",
      }, (d) => { d.tx!.state = "committed"; d.counters.duplicate += 1; d.stage = "commit" }, "ok")
      r.push(`ack ${offset + 1}`, {
        en: `\`acknowledge()\` commits offset ${offset + 1}. Effect count is still ${r.get().intents.filter((x) => !x.pending).length}.`,
        zh: `\`acknowledge()\` 提交 offset ${offset + 1}。业务效果数量仍是 ${r.get().intents.filter((x) => !x.pending).length}。`,
      }, (d) => { d.committed = offset + 1; d.current = null; d.tx = null; d.stage = "ack" }, "ok")
      continue
    }

    // ---- 2. projection upsert (version guard)
    const existing = r.get().projection
    const projRows = existing && !existing.pending && existing.version >= 1 ? 0 : 1
    r.push(`projection ${projRows}`, projRows ? {
      en: "Upsert `registration_projection` (status CONFIRMED, aggregate_version 1). The guard `WHERE aggregate_version < EXCLUDED.aggregate_version` lets only a strictly newer version change the row: 1 row.",
      zh: "Upsert `registration_projection`（status CONFIRMED，aggregate_version 1）。保护条件 `WHERE aggregate_version < EXCLUDED.aggregate_version` 只允许严格更新的版本修改该行：1 行。",
    } : {
      en: "Upsert `registration_projection`: the stored aggregate_version is already 1, the guard rejects the update: 0 rows. The projection never double-counts, even without an inbox.",
      zh: "Upsert `registration_projection`：已存储的 aggregate_version 已经是 1，保护条件拒绝更新：0 行。即使没有 inbox，projection 也不会重复计数。",
    }, (d) => {
      d.tx!.stmts.push({ sql: SQL.projection, rows: projRows })
      if (projRows) d.projection = { status: "CONFIRMED", version: 1, pending: true }
    })

    // ---- 3. intent
    const intentRows = inboxMode ? (projRows === 1 ? 1 : 0) : 1
    r.push(`intent ${intentRows}`, inboxMode ? {
      en: "The projection row changed, so `INSERT INTO notification_intents … ON CONFLICT (source_event_id) DO NOTHING` writes the CONFIRMATION intent: 1 row (still uncommitted).",
      zh: "projection 行发生了变化，所以 `INSERT INTO notification_intents … ON CONFLICT (source_event_id) DO NOTHING` 写入 CONFIRMATION 意图：1 行（尚未提交）。",
    } : {
      en: "UNSAFE_NO_INBOX: `UnsafeLabRepository#insert` writes a plain row into `notification_intents_unsafe_lab`, with no unique key and no ON CONFLICT: 1 row, every time.",
      zh: "UNSAFE_NO_INBOX：`UnsafeLabRepository#insert` 向 `notification_intents_unsafe_lab` 写入普通的一行，没有唯一键也没有 ON CONFLICT：每次都是 1 行。",
    }, (d) => {
      d.tx!.stmts.push({ sql: inboxMode ? SQL.intent : SQL.unsafeIntent, rows: intentRows })
      if (intentRows) d.intents.push({ n: d.intents.length + 1, sourceEventId: rec.eventId, pending: true })
    }, inboxMode ? "info" : "warn")

    if (crash === "before-commit" && !crashed) {
      crashed = true
      r.push("crash before commit", {
        en: "`FaultInjector#beforeCommit` halts the JVM (exit 137). The connection dies with the transaction still open, so PostgreSQL ROLLS BACK: the inbox row, the projection change and the intent vanish. Offset not committed either.",
        zh: "`FaultInjector#beforeCommit` 让 JVM 停止（exit 137）。连接在事务未提交时断开，PostgreSQL 回滚（Rollback）：inbox 行、projection 变更和意图全部消失。offset 也没有提交。",
      }, (d) => {
        d.tx!.state = "rolled back"
        d.inbox = d.inbox.filter((x) => !x.pending)
        if (d.projection?.pending) d.projection = null
        d.intents = d.intents.filter((x) => !x.pending)
        d.process = "down"
        d.stage = "crash"
      }, "bad")
      r.push("restart", {
        en: `The container restarts and the consumer rejoins the group. It reads from the committed offset ${offset}, so the same record is delivered again. Nothing was committed, so the retry starts from a clean database: no effect is lost, none is doubled.`,
        zh: `容器重启，消费者重新加入组。它从已提交的 offset ${offset} 开始读，于是同一条记录再次投递。之前什么都没提交，重试从干净的数据库开始：效果不丢失，也不重复。`,
      }, (d) => { d.process = "running"; d.tx = null; d.current = null; d.stage = "idle" }, "warn")
      continue
    }

    // ---- 4. mark processed + commit
    r.push("COMMIT", {
      en: `${inboxMode ? "`UPDATE inbox_events SET processed_at = …`, then " : ""}COMMIT. ${inboxMode ? "Inbox row, projection and intent become visible together: all or nothing." : "The projection and the unsafe intent become visible."}`,
      zh: `${inboxMode ? "`UPDATE inbox_events SET processed_at = …`，然后 " : ""}COMMIT。${inboxMode ? "inbox 行、projection 和意图一起生效：要么全有，要么全无。" : "projection 和不安全的意图生效。"}`,
    }, (d) => {
      if (inboxMode) d.tx!.stmts.push({ sql: SQL.mark, rows: 1 })
      d.tx!.state = "committed"
      for (const x of d.inbox) if (x.pending) { x.pending = false; x.processed = true }
      if (d.projection) d.projection.pending = false
      for (const x of d.intents) x.pending = false
      d.counters.processed += 1
      d.stage = "commit"
    }, "ok")

    if (crash === "after-commit" && !crashed) {
      crashed = true
      r.push("crash after commit", {
        en: `\`FaultInjector#afterCommit\` halts the JVM after the COMMIT but before \`acknowledge()\`. The database already holds the effect; Kafka still has committed offset ${offset}.`,
        zh: `\`FaultInjector#afterCommit\` 在 COMMIT 之后、\`acknowledge()\` 之前让 JVM 停止。数据库里已经有业务效果；Kafka 的已提交 offset 仍是 ${offset}。`,
      }, (d) => { d.process = "down"; d.stage = "crash" }, "bad")
      r.push("restart", {
        en: `The consumer restarts and reads from offset ${offset} again: the SAME event is redelivered. ${inboxMode ? "Watch the inbox turn it into a no-op." : "Without an inbox, watch it create a second effect."}`,
        zh: `消费者重启并再次从 offset ${offset} 读取：同一个事件被重复投递。${inboxMode ? "看 inbox 如何把它变成空操作。" : "没有 inbox，看它如何产生第二次效果。"}`,
      }, (d) => { d.process = "running"; d.tx = null; d.current = null; d.stage = "idle" }, "warn")
      continue
    }

    r.push(`ack ${offset + 1}`, {
      en: `\`acknowledge()\` is the last statement of \`onRecord\`: offset ${offset + 1} is committed synchronously (MANUAL_IMMEDIATE), strictly after the database commit.`,
      zh: `\`acknowledge()\` 是 \`onRecord\` 的最后一条语句：offset ${offset + 1} 被同步提交（MANUAL_IMMEDIATE），严格在数据库提交之后。`,
    }, (d) => { d.committed = offset + 1; d.current = null; d.tx = null; d.stage = "ack" }, "ok")
  }

  const s = r.get()
  const effects = s.intents.length
  r.push("result", inboxMode ? {
    en: `${Object.values(s.attempts).reduce((a, b) => a + b, 0)} deliveries, 1 inbox row, ${effects} intent, projection at version 1, ${s.counters.duplicate} duplicate(s) skipped. The PRIMARY KEY of inbox_events, not memory or a cache, is what makes the consumer idempotent.`,
    zh: `共 ${Object.values(s.attempts).reduce((a, b) => a + b, 0)} 次投递，1 行 inbox，${effects} 个意图，projection 版本为 1，跳过 ${s.counters.duplicate} 次重复。让消费者具备幂等性（Idempotency）的是 inbox_events 的主键（PRIMARY KEY），而不是内存或缓存。`,
  } : {
    en: `${Object.values(s.attempts).reduce((a, b) => a + b, 0)} deliveries produced ${effects} unsafe intent row(s) for ONE logical event${effects > 1 ? ": duplicate side effects" : ""}. The projection stayed correct only because of its aggregate_version guard. This is the baseline the INBOX mode is compared against (test \`theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot\`).`,
    zh: `${Object.values(s.attempts).reduce((a, b) => a + b, 0)} 次投递为同一个逻辑事件产生了 ${effects} 行不安全意图${effects > 1 ? "：重复的副作用" : ""}。projection 之所以正确，只是因为它有 aggregate_version 版本保护。这是用来与 INBOX 模式对比的基线（测试 \`theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot\`）。`,
  }, () => {}, inboxMode || effects === 1 ? "ok" : "bad")
  return r.frames
}

// ---------------------------------------------------------------------------------------------

function View({ frame }: { frame: SimFrame<JState> }) {
  const s = frame.state
  const inboxMode = s.mode === "INBOX"
  return (
    <div className="simj">
      <div className="sim-grid">
        <div className="sim-panel">
          <h4>Kafka · events.Registration · P1</h4>
          <ol className="simj-log">
            {s.log.map((rec) => (
              <li key={rec.offset} className={`${rec.offset < s.committed ? "done" : ""} ${s.current === rec.offset ? "cur" : ""}`}>
                <span className="simj-off">{rec.offset}</span> <span className="code">{rec.eventId.slice(0, 8)}…</span>
                {(s.attempts[rec.offset] ?? 0) > 1 && <span className="simj-att"> ×{s.attempts[rec.offset]}</span>}
              </li>
            ))}
          </ol>
          <div className="simj-committed">
            <T v={{ en: "group committed offset", zh: "组已提交 offset" }} inline />: <strong>{s.committed}</strong>
          </div>
          <div className={`simj-proc ${s.process}`}>
            notification-service: {s.process === "down" ? <T v={{ en: "DOWN (exit 137)", zh: "宕机（exit 137）" }} inline /> : <T v={{ en: "running", zh: "运行中" }} inline />}
          </div>
        </div>
        <div className={`sim-panel simj-tx ${s.tx ? `tx-${s.tx.state.replace(" ", "-")}` : ""}`}>
          <h4><T v={{ en: "Transaction boundary", zh: "事务边界" }} inline /> {s.tx ? `· ${s.tx.state}` : ""}</h4>
          {s.tx ? (
            <ol className="simj-stmts">
              <li className="code">BEGIN</li>
              {s.tx.stmts.map((st, i) => <li key={i} className="code">{st.sql} <strong className={st.rows ? "ok" : "warn"}>→ {st.rows} row{st.rows === 1 ? "" : "s"}</strong></li>)}
              {s.tx.state !== "open" && <li className="code">{s.tx.state === "committed" ? "COMMIT" : "ROLLBACK (connection lost)"}</li>}
            </ol>
          ) : <p className="muted"><T v={{ en: "no transaction open", zh: "当前没有事务" }} inline /></p>}
          <div className={`simj-ack ${s.stage === "ack" ? "on" : ""}`}>acknowledge() → <T v={{ en: "offset commit, after the transaction", zh: "offset 提交，在事务之后" }} inline /></div>
        </div>
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4>inbox_events {inboxMode ? "" : <span className="muted">(unused)</span>}</h4>
          <table className="sim-table"><tbody>
            {s.inbox.map((x, i) => <tr key={i} className={x.pending ? "simj-pending" : ""}><td className="code">{x.eventId.slice(0, 8)}…</td><td>{x.pending ? "uncommitted" : x.processed ? "processed_at set" : ""}</td></tr>)}
            {s.inbox.length === 0 && <tr><td className="muted">—</td></tr>}
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>registration_projection</h4>
          <table className="sim-table"><tbody>
            {s.projection ? <tr className={s.projection.pending ? "simj-pending" : ""}><td>{s.projection.status}</td><td>v{s.projection.version}</td></tr> : <tr><td className="muted">—</td></tr>}
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>{inboxMode ? "notification_intents" : "notification_intents_unsafe_lab"}</h4>
          <table className="sim-table"><tbody>
            {s.intents.map((x) => <tr key={x.n} className={x.pending ? "simj-pending" : ""}><td>#{x.n}</td><td className="code">{x.sourceEventId.slice(0, 8)}…</td><td>{x.pending ? "uncommitted" : ""}</td></tr>)}
            {s.intents.length === 0 && <tr><td className="muted">—</td></tr>}
          </tbody></table>
          <div className={`simj-effects ${s.intents.filter((x) => !x.pending).length > 1 ? "bad" : ""}`}>
            <T v={{ en: "committed effects", zh: "已提交的业务效果" }} inline />: {s.intents.filter((x) => !x.pending).length}
          </div>
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<JState> = {
  id: "j-inbox",
  letter: "J",
  category: "distributed",
  title: { en: "Transactional inbox: one effect per event id", zh: "事务性 Inbox：每个 event id 只产生一次效果" },
  description: {
    en: "The notification consumer receives the same event several times and crashes at the worst moments. See the inbox row, the projection, the notification intent, the transaction boundary and the offset acknowledgement, and why the effect count stays 1.",
    zh: "通知消费者多次收到同一个事件，并在最糟糕的时刻崩溃。观察 inbox 行、projection、通知意图、事务边界和 offset 确认，理解为什么业务效果始终只有 1 次。",
  },
  params: [
    { kind: "number", id: "duplicates", label: { en: "Duplicate copies", zh: "重复副本数" }, min: 0, max: 5, default: 1 },
    {
      kind: "select", id: "crash", label: { en: "Crash point", zh: "崩溃点" }, default: "after-commit", options: [
        { id: "none", label: { en: "None", zh: "无" } },
        { id: "before-commit", label: { en: "Before commit (CRASH_BEFORE_COMMIT)", zh: "提交前（CRASH_BEFORE_COMMIT）" } },
        { id: "after-commit", label: { en: "After commit, before ack (CRASH_AFTER_COMMIT)", zh: "提交后、ack 前（CRASH_AFTER_COMMIT）" } },
      ],
    },
    {
      kind: "select", id: "mode", label: { en: "Consumer mode", zh: "消费者模式" }, default: "INBOX", options: [
        { id: "INBOX", label: { en: "INBOX (real default)", zh: "INBOX（真实默认值）" } },
        { id: "UNSAFE_NO_INBOX", label: { en: "UNSAFE_NO_INBOX (lab baseline)", zh: "UNSAFE_NO_INBOX（实验基线）" } },
      ],
    },
  ],
  build: (p) => buildInboxFrames(Number(p.duplicates), String(p.crash), String(p.mode)),
  View,
  refs: ["s2.inbox-v1", "s2.inbox-sql", "s2.inbox-process", "s2.inbox-apply", "s2.listener-onrecord", "s2.notif-kafka-config", "s2.fault-mode", "s2.unsafe-insert"],
  lessonIds: ["m13-inbox-idempotent-consumer", "m13-crash-windows", "m11-delivery-semantics"],
  simplifications: {
    en: "One partition, one consumer, records processed strictly one after another. Duplicates are shown as separate physical records with the same event id at later offsets; a redelivery after a crash re-reads the same offset. The restart is collapsed into one step: in reality the container restarts (`restart: on-failure`) and the group waits up to `session.timeout.ms` (10 s) before reassigning the partition; the recorded runs E05 (crash before commit) and E06 (crash after commit) observed recovery in about 9 s and 8 s on the lab laptop. Only `registration_projection` and `notification_intents` are shown as effects; metrics, the error handler's in-place retries and the dead-letter topic are omitted. The fault points are the real `FaultInjector#beforeCommit` / `#afterCommit` hooks (lab only).",
    zh: "只有一个分区、一个消费者，记录严格按顺序处理。重复消息展示为位于后续 offset、event id 相同的独立物理记录；崩溃后的重投是重新读取同一个 offset。重启被压缩为一步：现实中容器会重启（`restart: on-failure`），消费者组最多等待 `session.timeout.ms`（10 秒）才重新分配分区；录制的 E05（提交前崩溃）和 E06（提交后崩溃）在实验笔记本上分别观察到约 9 秒和 8 秒的恢复时间。只展示 `registration_projection` 和 `notification_intents` 两种效果；指标、错误处理器的原地重试和死信 topic 都省略了。故障点是真实的 `FaultInjector#beforeCommit` / `#afterCommit` 钩子（仅实验室）。",
  },
}

export default sim
