import type { L } from "../content/schema"
import type { SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-k-debezium-outage.css"

/** One simulated step = 30 s, so the alert `for:` durations map to whole steps. */
export const STEP_SEC = 30
/** max_slot_wal_keep_size=2GB (deploy/event-driven/docker-compose.events.yml). */
export const CAP_MIB = 2048
/** PostgreSQL's default max_wal_size (1GB; the lab does not set it): beyond it wal_status reads 'extended'. */
export const MAX_WAL_MIB = 1024
/** Lab-default alert thresholds (deploy/event-driven/prometheus/alerts.yml). */
export const LAG_ALERT_MIB = 32
export const WARN_RATIO = 0.25
export const CRIT_RATIO = 0.5
/** Illustrative model constants (not project values). */
export const EVENTS_PER_STEP = 10
export const DRAIN_MIB_PER_STEP = 256
const PRE_STEPS = 3
const POST_STEPS = 2

export type AlertState = "inactive" | "pending" | "firing"
export interface KAlert { id: string; name: string; severity: "warning" | "critical"; rule: string; forSteps: number; state: AlertState; since: number | null }
export interface KState {
  step: number
  phase: "normal" | "outage" | "restart" | "drain" | "caught-up" | "failed"
  writeMiB: number
  confirmedMiB: number
  /** null once the slot is invalidated (PostgreSQL clears restart_lsn). */
  restartMiB: number | null
  walStatus: "reserved" | "extended" | "unreserved" | "lost"
  connector: "RUNNING" | "STOPPED" | "FAILED"
  committedEvents: number
  deliveredEvents: number
  marks: { lsnMiB: number; total: number }[]
  alerts: KAlert[]
  history: { step: number; retained: number; lag: number; down: boolean }[]
}

function recorder(initial: KState) {
  const frames: SimFrame<KState>[] = []
  let s: KState = structuredClone(initial)
  return {
    get: () => s,
    push(phase: string, caption: L, mut: (d: KState) => void, tone: SimFrame<KState>["tone"] = "info") {
      const next = structuredClone(s)
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

const BASE_BYTES = 0x3a000000
export function lsnOf(mib: number): string {
  const b = BASE_BYTES + Math.round(mib * 1048576)
  return `${Math.floor(b / 2 ** 32).toString(16).toUpperCase()}/${(b % 2 ** 32).toString(16).toUpperCase()}`
}
export const retainedOf = (s: KState) => (s.restartMiB === null ? 0 : s.writeMiB - s.restartMiB)
export const lagOf = (s: KState) => s.writeMiB - s.confirmedMiB
const fmt = (mib: number) => (mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${Math.round(mib)} MiB`)

function freshAlerts(): KAlert[] {
  return [
    { id: "down", name: "KafkaConnectorDown", severity: "critical", rule: "connector/task status != running, for: 30s", forSteps: 1, state: "inactive", since: null },
    { id: "lag", name: "ReplicationSlotLagHigh", severity: "warning", rule: "pg_cdc_slot_lag_bytes > 32 MiB, for: 2m", forSteps: 4, state: "inactive", since: null },
    { id: "warn", name: "RetainedWalGrowthHigh", severity: "warning", rule: "retained / max_slot_wal_keep_size in [25 %, 50 %), for: 1m", forSteps: 2, state: "inactive", since: null },
    { id: "crit", name: "RetainedWalGrowthHigh", severity: "critical", rule: "retained / max_slot_wal_keep_size >= 50 %, for: 1m", forSteps: 2, state: "inactive", since: null },
  ]
}

export function alertConditions(s: KState): Record<string, boolean> {
  const ratio = retainedOf(s) / CAP_MIB
  return {
    down: s.connector !== "RUNNING",
    lag: lagOf(s) > LAG_ALERT_MIB,
    warn: ratio >= WARN_RATIO && ratio < CRIT_RATIO,
    crit: ratio >= CRIT_RATIO,
  }
}

/** Prometheus-like evaluation: pending when the expression first matches, firing after `for`. */
function evaluate(d: KState): string[] {
  const cond = alertConditions(d)
  const changes: string[] = []
  for (const a of d.alerts) {
    const before = a.state
    if (cond[a.id]) {
      if (a.state === "inactive") { a.state = "pending"; a.since = d.step }
      if (a.state === "pending" && a.since !== null && d.step - a.since >= a.forSteps) a.state = "firing"
    } else {
      a.state = "inactive"
      a.since = null
    }
    if (a.state !== before) changes.push(`${a.name}${a.id === "warn" || a.id === "crit" ? ` (${a.severity})` : ""} ${before} → ${a.state}`)
  }
  return changes
}

export function buildOutageFrames(outageSteps: number, writeMiB: number): SimFrame<KState>[] {
  const r = recorder({
    step: 0, phase: "normal", writeMiB: 0, confirmedMiB: 0, restartMiB: 0, walStatus: "reserved", connector: "RUNNING",
    committedEvents: 0, deliveredEvents: 0, marks: [], alerts: freshAlerts(), history: [],
  })

  r.push("start", {
    en: `PostgreSQL runs with \`wal_level=logical\`; Debezium's connector \`otc-domain-outbox\` streams the WAL through replication slot \`dbz_outbox_slot\`. Each step is ${STEP_SEC} s; the database writes ${writeMiB} MiB of WAL per step (all tables, not only the captured outbox) and commits ${EVENTS_PER_STEP} outbox events. Safety cap: \`max_slot_wal_keep_size=2GB\`.`,
    zh: `PostgreSQL 以 \`wal_level=logical\` 运行；Debezium 连接器 \`otc-domain-outbox\` 通过复制槽 \`dbz_outbox_slot\` 读取 WAL。每一步代表 ${STEP_SEC} 秒；数据库每步写入 ${writeMiB} MiB 的 WAL（所有表，不只是被捕获的 outbox 表），并提交 ${EVENTS_PER_STEP} 个 outbox 事件。安全上限：\`max_slot_wal_keep_size=2GB\`。`,
  }, (d) => { d.history.push({ step: 0, retained: 0, lag: 0, down: false }) })

  /** Advance one step: write WAL, let the connector read if it runs, update slot, Kafka and alerts. */
  const tick = (d: KState) => {
    d.step += 1
    d.writeMiB += writeMiB
    d.committedEvents += EVENTS_PER_STEP
    d.marks.push({ lsnMiB: d.writeMiB, total: d.committedEvents })
    if (d.connector === "RUNNING" && d.walStatus !== "lost") {
      d.confirmedMiB = Math.min(d.writeMiB, d.confirmedMiB + DRAIN_MIB_PER_STEP)
      d.restartMiB = d.confirmedMiB
    }
    d.deliveredEvents = d.marks.filter((m) => m.lsnMiB <= d.confirmedMiB).reduce((n, m) => Math.max(n, m.total), d.deliveredEvents)
    const retained = retainedOf(d)
    if (d.walStatus === "unreserved" && retained > CAP_MIB) {
      // the next checkpoint removes the segments the slot still needs: the slot is invalidated
      d.walStatus = "lost"
      d.restartMiB = null
    } else if (d.walStatus !== "lost") {
      d.walStatus = retained > CAP_MIB ? "unreserved" : retained > MAX_WAL_MIB ? "extended" : "reserved"
    }
    const changes = evaluate(d)
    d.history.push({ step: d.step, retained: retainedOf(d), lag: lagOf(d), down: d.connector !== "RUNNING" })
    return changes
  }
  const alertNote = (changes: string[]): L => changes.length
    ? { en: ` Alerts: ${changes.join("; ")}.`, zh: ` 告警变化：${changes.join("；")}。` }
    : { en: "", zh: "" }

  // ---- normal operation
  for (let i = 0; i < PRE_STEPS; i++) {
    let changes: string[] = []
    r.push(`t+${(r.get().step + 1) * STEP_SEC}s`, { en: "", zh: "" }, (d) => { changes = tick(d) })
    const s = r.get()
    r.frames[r.frames.length - 1].caption = {
      en: `Normal operation: the connector reads each commit and confirms it, so \`confirmed_flush_lsn\` follows \`pg_current_wal_lsn()\` (${lsnOf(s.writeMiB)}). Lag ≈ 0, retained WAL ≈ 0, ${s.deliveredEvents} events on \`events.Registration\`.${alertNote(changes).en}`,
      zh: `正常运行：连接器读取每次提交并确认，所以 \`confirmed_flush_lsn\` 紧跟 \`pg_current_wal_lsn()\`（${lsnOf(s.writeMiB)}）。延迟约为 0，保留的 WAL 约为 0，\`events.Registration\` 上有 ${s.deliveredEvents} 个事件。${alertNote(changes).zh}`,
    }
  }

  // ---- outage
  if (outageSteps > 0) {
    r.push("connector stops", {
      en: "Kafka Connect stops (the E08 'stop' method: the container is stopped). The slot becomes inactive. Registrations keep committing in PostgreSQL: the application never waits for Kafka. KafkaConnectorDown goes pending; it fires if the connector is still down 30 s later.",
      zh: "Kafka Connect 停止（E08 的 stop 方式：停止容器）。复制槽变为非活动状态。报名继续在 PostgreSQL 中提交：应用从不等待 Kafka。KafkaConnectorDown 进入 pending；如果 30 秒后连接器仍未恢复，就会触发（firing）。",
    }, (d) => { d.connector = "STOPPED"; d.phase = "outage"; evaluate(d) }, "warn")
  }
  let lostAt: number | null = null
  for (let i = 1; i <= outageSteps; i++) {
    let changes: string[] = []
    const before = r.get().walStatus
    r.push(`down ${i}`, { en: "", zh: "" }, (d) => { changes = tick(d) })
    const s = r.get()
    const retained = retainedOf(s)
    const f = r.frames[r.frames.length - 1]
    if (s.walStatus === "unreserved" && before !== "unreserved") {
      f.caption = {
        en: `Retained WAL is ${fmt(retained)}, past \`max_slot_wal_keep_size\` (2 GB). wal_status = 'unreserved': the slot no longer protects its segments; unless it catches up first, the next checkpoint removes them.${alertNote(changes).en}`,
        zh: `保留的 WAL 达到 ${fmt(retained)}，超过 \`max_slot_wal_keep_size\`（2 GB）。wal_status = 'unreserved'：复制槽不再保护这些段文件；除非它先追上，否则下一次 checkpoint 会删除它们。${alertNote(changes).zh}`,
      }
      f.tone = "bad"
    } else if (s.walStatus === "lost" && before !== "lost") {
      lostAt = s.step
      f.caption = {
        en: `Checkpoint: the segments are removed and the slot is INVALIDATED (wal_status = 'lost'). The disk is safe, but the connector's position is gone: changes after ${lsnOf(s.confirmedMiB)} can no longer be streamed. restart_lsn is cleared, so the exporter's \`retained_bytes\` (coalesced to 0) drops and the retained-WAL alerts stop matching: it LOOKS like recovery. Lag keeps growing.${alertNote(changes).en}`,
        zh: `Checkpoint：段文件被删除，复制槽失效（wal_status = 'lost'）。磁盘安全了，但连接器的位置没了：${lsnOf(s.confirmedMiB)} 之后的变更再也无法流式读取。restart_lsn 被清空，导出器的 \`retained_bytes\`（被 coalesce 为 0）下降，保留 WAL 的告警不再匹配：看起来像是恢复了，其实没有。延迟继续增长。${alertNote(changes).zh}`,
      }
      f.tone = "bad"
    } else {
      const ratio = retained / CAP_MIB
      f.caption = s.walStatus === "lost" ? {
        en: `Outage step ${i}: the invalidated slot retains nothing; ${s.committedEvents - s.deliveredEvents} committed events are not on Kafka.${alertNote(changes).en}`,
        zh: `宕机第 ${i} 步：失效的复制槽不再保留任何 WAL；有 ${s.committedEvents - s.deliveredEvents} 个已提交事件不在 Kafka 上。${alertNote(changes).zh}`,
      } : {
        en: `Outage step ${i} (${i * STEP_SEC} s): \`pg_current_wal_lsn()\` = ${lsnOf(s.writeMiB)}, \`confirmed_flush_lsn\` stuck at ${lsnOf(s.confirmedMiB)}. PostgreSQL must keep every segment since the slot's restart_lsn: retained ${fmt(retained)} (${Math.round(ratio * 100)} % of the cap), wal_status '${s.walStatus}'. Kafka still shows ${s.deliveredEvents} of ${s.committedEvents} events.${alertNote(changes).en}`,
        zh: `宕机第 ${i} 步（${i * STEP_SEC} 秒）：\`pg_current_wal_lsn()\` = ${lsnOf(s.writeMiB)}，\`confirmed_flush_lsn\` 停在 ${lsnOf(s.confirmedMiB)}。PostgreSQL 必须保留复制槽 restart_lsn 之后的每个段文件：保留 ${fmt(retained)}（上限的 ${Math.round(ratio * 100)}%），wal_status 为 '${s.walStatus}'。Kafka 上仍只有 ${s.committedEvents} 个事件中的 ${s.deliveredEvents} 个。${alertNote(changes).zh}`,
      }
      f.tone = s.walStatus === "lost" || ratio >= CRIT_RATIO ? "bad" : ratio >= WARN_RATIO || changes.length ? "warn" : "info"
    }
  }

  // ---- restart
  if (outageSteps > 0) {
    if (r.get().walStatus === "lost") {
      r.push("restart fails", {
        en: "Kafka Connect starts again, but the connector cannot resume from an invalidated slot: the task FAILS. Recovery needs a new slot and a new snapshot; as the lab compose file warns, the changes in the gap are lost to Kafka. The rows still exist in the outbox table until its retention cleanup (24 h by default) but no longer in the WAL; re-publishing them is a manual decision this model does not show. Never drop a healthy slot as a shortcut: restoring the connector before the cap is the clean fix.",
        zh: "Kafka Connect 重新启动，但连接器无法从失效的复制槽继续：任务失败（FAILED）。恢复需要新的复制槽和新的快照（Snapshot）；正如实验 compose 文件的警告，缺口中的变更对 Kafka 来说已经丢失。在保留期清理（默认 24 小时）之前这些行仍在 outbox 表中，但已经不在 WAL 里；是否以及如何重新发布是人工决策，本模型不展示。不要把删除健康的复制槽当作捷径：在达到上限之前恢复连接器才是干净的办法。",
      }, (d) => { d.connector = "FAILED"; d.phase = "failed"; evaluate(d) }, "bad")
    } else {
      r.push("connector restarts", {
        en: `Kafka Connect is started again. The connector reconnects to \`dbz_outbox_slot\` and resumes from \`confirmed_flush_lsn\` ${lsnOf(r.get().confirmedMiB)}: nothing is skipped, and anything produced but not confirmed before the stop may be produced again (at-least-once; the inbox absorbs it).`,
        zh: `Kafka Connect 重新启动。连接器重新连上 \`dbz_outbox_slot\`，从 \`confirmed_flush_lsn\` ${lsnOf(r.get().confirmedMiB)} 继续：不会跳过任何内容；停止前已发布但未确认的记录可能再发布一次（至少一次；由 inbox 吸收）。`,
      }, (d) => { d.connector = "RUNNING"; d.phase = "drain"; evaluate(d) }, "ok")
    }
  }

  // ---- drain and steady state
  if (r.get().connector === "RUNNING") {
    let guard = 0
    let calm = 0
    while (guard++ < 80 && calm < POST_STEPS && r.get().walStatus !== "lost") {
      let changes: string[] = []
      r.push(`t+${(r.get().step + 1) * STEP_SEC}s`, { en: "", zh: "" }, (d) => { changes = tick(d) })
      const s = r.get()
      const lag = lagOf(s)
      const f = r.frames[r.frames.length - 1]
      if (lag > 0) {
        f.caption = {
          en: `Backlog drain: the connector reads up to ${DRAIN_MIB_PER_STEP} MiB of WAL per step while new writes continue. Lag ${fmt(lag)}, ${s.deliveredEvents} of ${s.committedEvents} events on Kafka, in commit order.${alertNote(changes).en}`,
          zh: `积压消化：连接器每步最多读取 ${DRAIN_MIB_PER_STEP} MiB 的 WAL，同时新的写入仍在继续。延迟 ${fmt(lag)}，Kafka 上已有 ${s.committedEvents} 个事件中的 ${s.deliveredEvents} 个，按提交顺序。${alertNote(changes).zh}`,
        }
        f.tone = "warn"
      } else {
        calm += 1
        s.phase = "caught-up" // the latest frame's own state object
        f.caption = {
          en: `Caught up: \`confirmed_flush_lsn\` = \`pg_current_wal_lsn()\`, the retained WAL is released, every one of the ${s.committedEvents} committed events is on Kafka.${alertNote(changes).en}`,
          zh: `已追上：\`confirmed_flush_lsn\` = \`pg_current_wal_lsn()\`，保留的 WAL 被释放，${s.committedEvents} 个已提交事件全部在 Kafka 上。${alertNote(changes).zh}`,
        }
        f.tone = "ok"
      }
    }
  }

  const s = r.get()
  const peak = Math.max(...s.history.map((h) => h.retained))
  r.push("result", s.connector === "FAILED" ? {
    en: `Outcome: slot invalidated at step ${lostAt}. ${s.committedEvents} events committed, ${s.deliveredEvents} reached Kafka through CDC. The outage was ${outageSteps * STEP_SEC} s at ${writeMiB} MiB/step: the cap (2 GB) is a disk safety net, not a buffer you can rely on.`,
    zh: `结果：复制槽在第 ${lostAt} 步失效。提交了 ${s.committedEvents} 个事件，经 CDC 到达 Kafka 的只有 ${s.deliveredEvents} 个。宕机 ${outageSteps * STEP_SEC} 秒、每步 ${writeMiB} MiB：2 GB 上限是保护磁盘的安全网，不是可以依赖的缓冲区。`,
  } : {
    en: `Outcome: no event lost. Peak retained WAL ${fmt(peak)}${outageSteps ? ` after a ${outageSteps * STEP_SEC} s outage` : ""}; all ${s.committedEvents} events delivered; alerts back to inactive. The recorded run E08 (Kafka Connect stopped for 62 s on the lab laptop) saw the same shape: retained WAL grew, KafkaConnectorDown fired, and after the restart all 51 outbox events reached the inbox with the WAL released.`,
    zh: `结果：没有事件丢失。保留 WAL 的峰值为 ${fmt(peak)}${outageSteps ? `（宕机 ${outageSteps * STEP_SEC} 秒）` : ""}；${s.committedEvents} 个事件全部投递；告警恢复为 inactive。录制的 E08（在实验笔记本上停止 Kafka Connect 62 秒）呈现同样的规律：保留 WAL 增长，KafkaConnectorDown 触发，重启后全部 51 个 outbox 事件进入 inbox，WAL 被释放。`,
  }, () => {}, s.connector === "FAILED" ? "bad" : "ok")
  return r.frames
}

// ---------------------------------------------------------------------------------------------

function Chart({ s }: { s: KState }) {
  const W = 320, H = 120, padL = 4, padB = 4
  const maxY = Math.max(CAP_MIB * 1.1, ...s.history.map((h) => Math.max(h.retained, h.lag)))
  const n = Math.max(s.history.length, 12)
  const bw = (W - padL) / n
  const y = (v: number) => H - padB - (v / maxY) * (H - padB - 4)
  const lines = [
    { v: CAP_MIB, cls: "cap", label: "2 GB cap" },
    { v: CAP_MIB * CRIT_RATIO, cls: "crit", label: "50 %" },
    { v: CAP_MIB * WARN_RATIO, cls: "warn", label: "25 %" },
  ]
  return (
    <svg className="simk-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="retained WAL per step">
      {s.history.map((h, i) => (
        <g key={h.step}>
          <rect x={padL + i * bw + 0.5} y={y(h.lag)} width={Math.max(1, bw - 1)} height={Math.max(0, H - padB - y(h.lag))} className="simk-lag" />
          <rect x={padL + i * bw + 0.5} y={y(h.retained)} width={Math.max(1, bw - 1)} height={Math.max(0, H - padB - y(h.retained))} className={`simk-bar ${h.down ? "down" : ""}`} />
        </g>
      ))}
      {lines.map((l) => (
        <g key={l.cls}>
          <line x1={padL} x2={W} y1={y(l.v)} y2={y(l.v)} className={`simk-line ${l.cls}`} />
          <text x={W - 2} y={y(l.v) - 2} textAnchor="end" className="simk-tick">{l.label}</text>
        </g>
      ))}
    </svg>
  )
}

function View({ frame }: { frame: SimFrame<KState> }) {
  const s = frame.state
  const retained = retainedOf(s)
  const lag = lagOf(s)
  return (
    <div className="simk">
      <div className="sim-panel">
        <h4><T v={{ en: "Retained WAL (bars) and slot lag (light) per step", zh: "每步保留的 WAL（实心柱）与复制槽延迟（浅色）" }} inline /></h4>
        <Chart s={s} />
        <div className="simk-legend muted"><T v={{ en: "Red-tinted bars: connector not running. Lines: lab-default alert thresholds of max_slot_wal_keep_size.", zh: "偏红的柱子：连接器未运行。横线：基于 max_slot_wal_keep_size 的实验默认告警阈值。" }} inline /></div>
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4>PostgreSQL · dbz_outbox_slot</h4>
          <table className="sim-table"><tbody>
            <tr><th>pg_current_wal_lsn()</th><td className="code">{lsnOf(s.writeMiB)}</td></tr>
            <tr><th>confirmed_flush_lsn</th><td className="code">{lsnOf(s.confirmedMiB)}</td></tr>
            <tr><th>restart_lsn</th><td className="code">{s.restartMiB === null ? "NULL" : lsnOf(s.restartMiB)}</td></tr>
            <tr><th>active</th><td>{s.connector === "RUNNING" ? "true" : "false"}</td></tr>
            <tr><th>wal_status</th><td className={s.walStatus === "lost" || s.walStatus === "unreserved" ? "bad" : s.walStatus === "extended" ? "warn" : "ok"}>{s.walStatus}</td></tr>
            <tr><th>lag (lag_bytes)</th><td className={lag > LAG_ALERT_MIB ? "warn" : ""}>{fmt(lag)}</td></tr>
            <tr><th>retained (retained_bytes)</th><td className={retained / CAP_MIB >= CRIT_RATIO ? "bad" : retained / CAP_MIB >= WARN_RATIO ? "warn" : ""}>{fmt(retained)}</td></tr>
            <tr><th>safe_wal_size</th><td>{s.walStatus === "lost" ? "—" : fmt(Math.max(0, CAP_MIB - retained))}</td></tr>
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>Kafka Connect · Kafka</h4>
          <table className="sim-table"><tbody>
            <tr><th>otc-domain-outbox</th><td className={s.connector === "RUNNING" ? "ok" : "bad"}>{s.connector}</td></tr>
            <tr><th><T v={{ en: "outbox events committed", zh: "已提交的 outbox 事件" }} inline /></th><td>{s.committedEvents}</td></tr>
            <tr><th><T v={{ en: "on events.Registration", zh: "events.Registration 上" }} inline /></th><td className={s.deliveredEvents < s.committedEvents ? "warn" : "ok"}>{s.deliveredEvents}</td></tr>
          </tbody></table>
          <h4 className="simk-h4"><T v={{ en: "Alerts (lab defaults)", zh: "告警（实验默认值）" }} inline /></h4>
          <ul className="simk-alerts">
            {s.alerts.map((a) => (
              <li key={a.id} className={`al-${a.state}`} title={a.rule}>
                <span className="simk-dot" aria-hidden /> {a.name} <span className="muted">({a.severity})</span> — {a.state}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

const sim: Simulation<KState> = {
  id: "k-debezium-outage",
  letter: "K",
  category: "distributed",
  title: { en: "Debezium outage: WAL retention and recovery", zh: "Debezium 宕机：WAL 保留与恢复" },
  description: {
    en: "Stop Kafka Connect while the database keeps writing. Watch the WAL position move away from the slot's confirmed position, retained WAL grow toward `max_slot_wal_keep_size`, the lab alerts go pending and firing, and either a clean backlog drain after the restart or an invalidated slot.",
    zh: "在数据库持续写入时停止 Kafka Connect。观察 WAL 位置与复制槽确认位置拉开距离、保留的 WAL 向 `max_slot_wal_keep_size` 增长、实验告警从 pending 到 firing，以及重启后的积压消化，或者复制槽失效。",
  },
  params: [
    { kind: "number", id: "outage", label: { en: "Outage duration (steps of 30 s)", zh: "宕机时长（每步 30 秒）" }, min: 0, max: 40, default: 20 },
    { kind: "number", id: "rate", label: { en: "WAL write rate (MiB per step)", zh: "WAL 写入速率（每步 MiB）" }, min: 8, max: 128, step: 8, default: 32 },
  ],
  build: (p) => buildOutageFrames(Number(p.outage), Number(p.rate)),
  View,
  refs: ["s2.compose-wal", "s2.outbox-connector-slot", "s2.init-cdc-outbox-pub", "s2.slot-query", "s2.alert-connector-down", "s2.alerts-wal"],
  lessonIds: ["m12-wal-retention-incident", "m12-slots-publications", "m12-debezium-kafka-connect"],
  simplifications: {
    en: "Real values: `max_slot_wal_keep_size=2GB`, slot and connector names, and the lab-default alert rules (KafkaConnectorDown for 30 s; ReplicationSlotLagHigh > 32 MiB for 2 min; RetainedWalGrowthHigh at 25 % warning / 50 % critical of the cap for 1 min). Illustrative: the 30 s step, the write rate, 10 events per step, the 256 MiB/step drain speed, and LSN values; the recorded E08 run wrote only about 8 KiB/s, so its retained WAL peaked near 1.2 MiB, far below the WAL alert thresholds; the alert that run verified was KafkaConnectorDown. Alerts are evaluated once per step (Prometheus evaluates every 15 s). One slot is shown; `dbz_cache_slot` behaves the same and both retain the WAL of the whole cluster. restart_lsn is shown equal to confirmed_flush_lsn while running (in reality it lags behind). wal_status 'extended' is drawn past PostgreSQL's default `max_wal_size` (1 GB); the move from 'unreserved' to 'lost' happens at the next checkpoint, modelled as the next step. Debezium heartbeats (`heartbeat.interval.ms` 10 s) and the detail that the confirmed position only advances once a real change arrives after a restart (noted in E08) are not modelled.",
    zh: "真实值：`max_slot_wal_keep_size=2GB`、复制槽与连接器名称、实验默认告警规则（KafkaConnectorDown 持续 30 秒；ReplicationSlotLagHigh > 32 MiB 持续 2 分钟；RetainedWalGrowthHigh 达到上限的 25% 警告 / 50% 严重，持续 1 分钟）。示意值：每步 30 秒、写入速率、每步 10 个事件、每步 256 MiB 的消化速度和 LSN 数值；录制的 E08 只写了约 8 KiB/s，所以保留 WAL 峰值约 1.2 MiB，远低于 WAL 告警阈值；那次运行验证的告警是 KafkaConnectorDown。告警每步评估一次（Prometheus 实际每 15 秒评估）。只展示一个复制槽；`dbz_cache_slot` 行为相同，两者都会保留整个集群的 WAL。运行时 restart_lsn 显示为等于 confirmed_flush_lsn（现实中它会落后一些）。超过 PostgreSQL 默认 `max_wal_size`（1 GB）时显示 wal_status 'extended'；从 'unreserved' 变为 'lost' 发生在下一次 checkpoint，这里建模为下一步。Debezium 心跳（`heartbeat.interval.ms` 10 秒）以及“重启后只有真实变更到来才推进确认位置”（E08 中记录）的细节没有建模。",
  },
}

export default sim
