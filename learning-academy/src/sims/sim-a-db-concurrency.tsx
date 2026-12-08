import type { L } from "../content/schema"
import type { SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"

type TxStatus = "idle" | "read" | "waiting" | "updated" | "committed" | "rejected" | "retry"
interface Tx { id: string; status: TxStatus; seen?: { taken: number; version: number }; note: string }
export interface DbState {
  variant: string
  capacity: number
  taken: number
  version: number
  lock: string | null
  registrations: number
  txs: Tx[]
  sql: string
}

const V = {
  unsafe: { en: "Unsafe read-then-update", zh: "不安全的先读后写（read-then-update）" },
  conditional: { en: "Conditional update (project: tryReserveSeat)", zh: "条件更新（项目中的 tryReserveSeat）" },
  optimistic: { en: "Optimistic locking (version column)", zh: "乐观锁（version 列）" },
  pessimistic: { en: "Pessimistic locking (SELECT … FOR UPDATE)", zh: "悲观锁（SELECT … FOR UPDATE）" },
}

/** Frame builder: copies state, applies a mutation, records a caption. */
function recorder(initial: DbState) {
  const frames: SimFrame<DbState>[] = []
  let s: DbState = structuredClone(initial)
  return {
    get: () => s,
    push(phase: string, caption: L, mut: (d: DbState) => void, tone: SimFrame<DbState>["tone"] = "info") {
      const next = structuredClone(s)
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

export function buildDbFrames(variant: string, txCount: number, remaining: number): SimFrame<DbState>[] {
  const capacity = 10
  const taken = capacity - remaining
  const txs: Tx[] = Array.from({ length: txCount }, (_, i) => ({ id: `T${i + 1}`, status: "idle", note: "" }))
  const r = recorder({ variant, capacity, taken, version: 7, lock: null, registrations: taken, txs, sql: "" })
  r.push("start", {
    en: `${txCount} transactions want a seat; ${remaining} seat(s) left (seats_taken=${taken}, capacity=${capacity}).`,
    zh: `${txCount} 个事务同时抢座位；只剩 ${remaining} 个座位（seats_taken=${taken}，capacity=${capacity}）。`,
  }, () => {})

  const tx = (d: DbState, id: string) => d.txs.find((t) => t.id === id)!

  if (variant === "unsafe") {
    for (const t of txs) {
      r.push(`${t.id} SELECT`, {
        en: `${t.id} reads seats_taken=${taken}. It sees ${capacity - taken} seat(s) free, so it decides to book. Nothing stops the others from reading the same value.`,
        zh: `${t.id} 读到 seats_taken=${taken}，认为还有 ${capacity - taken} 个空位，于是决定预订。其他事务也能同时读到同一个值，没有任何阻止。`,
      }, (d) => { const x = tx(d, t.id); x.status = "read"; x.seen = { taken, version: d.version }; d.sql = "SELECT seats_taken, capacity FROM group_events WHERE id = :id" })
    }
    for (const t of txs) {
      r.push(`${t.id} UPDATE`, {
        en: `${t.id} writes seats_taken = ${taken} + 1 = ${taken + 1} (computed from its stale read) and inserts a registration.`,
        zh: `${t.id} 根据自己读到的旧值写入 seats_taken = ${taken} + 1 = ${taken + 1}，并插入一条报名记录。`,
      }, (d) => { const x = tx(d, t.id); x.status = "committed"; d.taken = taken + 1; d.registrations += 1; d.sql = `UPDATE group_events SET seats_taken = ${taken + 1} WHERE id = :id` }, "warn")
    }
    const oversold = Math.max(0, taken + txCount - capacity)
    r.push("result", {
      en: `Lost update: seats_taken says ${taken + 1}, but ${taken + txCount} registrations exist. ${oversold > 0 ? `Oversold by ${oversold}.` : `The counter is now wrong by ${txCount - 1}.`} Every transaction committed successfully, so nothing reported an error.`,
      zh: `丢失更新（Lost Update）：seats_taken 显示 ${taken + 1}，但实际有 ${taken + txCount} 条报名。${oversold > 0 ? `超卖了 ${oversold} 个。` : `计数器已经错了 ${txCount - 1}。`}每个事务都“成功”提交，没有任何报错。`,
    }, () => {}, "bad")
    return r.frames
  }

  if (variant === "conditional") {
    let current = taken
    // T1 takes the row lock first; the others queue behind it in arrival order.
    for (let i = 0; i < txs.length; i++) {
      const t = txs[i]
      if (i === 0) {
        r.push(`${t.id} UPDATE`, {
          en: `${t.id} runs the conditional UPDATE. PostgreSQL takes a row lock on this event row; the WHERE seats_taken < capacity check and the increment happen as one statement.`,
          zh: `${t.id} 执行条件更新（Conditional Update）。PostgreSQL 对该行加行锁（Row-level Lock）；WHERE seats_taken < capacity 的判断和加一在同一条语句里完成。`,
        }, (d) => { const x = tx(d, t.id); x.status = "updated"; d.lock = t.id; current += 1; d.taken = current; d.sql = "UPDATE group_events SET seats_taken = seats_taken + 1 WHERE id = :id AND status = 'OPEN' AND seats_taken < capacity AND …window…" })
        for (const w of txs.slice(1)) {
          r.push(`${w.id} waits`, {
            en: `${w.id} issues the same UPDATE but must wait: ${t.id} holds the row lock until it commits.`,
            zh: `${w.id} 执行同样的 UPDATE，但必须等待：${t.id} 在提交前一直持有行锁。`,
          }, (d) => { tx(d, w.id).status = "waiting" })
        }
        r.push(`${t.id} COMMIT`, {
          en: `${t.id} commits (1 row updated → registration inserted in the same transaction). The lock is released.`,
          zh: `${t.id} 提交（更新了 1 行 → 同一事务插入报名记录），行锁释放。`,
        }, (d) => { tx(d, t.id).status = "committed"; d.lock = null; d.registrations += 1 }, "ok")
      } else {
        const ok = current < capacity
        r.push(`${t.id} re-check`, {
          en: ok
            ? `${t.id} gets the lock. Under READ COMMITTED PostgreSQL re-evaluates the WHERE clause against the newest row version: seats_taken=${current} < ${capacity}, so 1 row is updated.`
            : `${t.id} gets the lock. PostgreSQL re-evaluates the WHERE clause against the newest row version: seats_taken=${current} is not < ${capacity}, so 0 rows are updated. The caller sees 0 and rejects the registration.`,
          zh: ok
            ? `${t.id} 拿到锁。在 READ COMMITTED 下 PostgreSQL 会用最新的行版本重新判断 WHERE：seats_taken=${current} < ${capacity}，更新 1 行。`
            : `${t.id} 拿到锁。PostgreSQL 用最新的行版本重新判断 WHERE：seats_taken=${current} 不小于 ${capacity}，更新 0 行。调用方看到 0，拒绝这次报名。`,
        }, (d) => {
          const x = tx(d, t.id)
          if (ok) { current += 1; d.taken = current; d.registrations += 1; x.status = "committed" } else { x.status = "rejected" }
        }, ok ? "ok" : "warn")
      }
    }
    r.push("result", {
      en: `Correct: seats_taken=${current}, registrations=${r.get().registrations}, never above capacity. The database itself enforces the invariant, so no application-level read is trusted.`,
      zh: `正确：seats_taken=${current}，报名数=${r.get().registrations}，永远不超过容量。不变量（Invariant）由数据库本身保证，不依赖应用层的读取结果。`,
    }, () => {}, "ok")
    return r.frames
  }

  if (variant === "optimistic") {
    for (const t of txs) {
      r.push(`${t.id} SELECT`, {
        en: `${t.id} reads seats_taken=${taken} and version=7 without locking.`,
        zh: `${t.id} 不加锁地读取 seats_taken=${taken}、version=7。`,
      }, (d) => { const x = tx(d, t.id); x.status = "read"; x.seen = { taken, version: 7 }; d.sql = "SELECT seats_taken, version FROM group_events WHERE id = :id" })
    }
    let current = taken
    let version = 7
    const queue = [...txs.map((t) => t.id)]
    let guard = 0
    while (queue.length && guard++ < 40) {
      const id = queue.shift()!
      const seen = r.get().txs.find((x) => x.id === id)!.seen!
      if (seen.version === version) {
        if (seen.taken >= capacity) {
          r.push(`${id} full`, { en: `${id} re-read shows the event is full; it rejects without writing.`, zh: `${id} 重新读取后发现已满，不写入，直接拒绝。` }, (d) => { tx(d, id).status = "rejected" }, "warn")
          continue
        }
        r.push(`${id} UPDATE ✓`, {
          en: `${id}: UPDATE … SET seats_taken=${seen.taken + 1}, version=${version + 1} WHERE id=:id AND version=${version} → 1 row. Its read was still current.`,
          zh: `${id}：UPDATE … SET seats_taken=${seen.taken + 1}, version=${version + 1} WHERE id=:id AND version=${version} → 更新 1 行。它读到的仍是最新版本。`,
        }, (d) => { current = seen.taken + 1; version += 1; d.taken = current; d.version = version; d.registrations += 1; tx(d, id).status = "committed"; d.sql = `UPDATE group_events SET seats_taken = ${current}, version = ${version} WHERE id = :id AND version = ${version - 1}` }, "ok")
      } else {
        r.push(`${id} UPDATE ✗`, {
          en: `${id}: WHERE version=${seen.version} matches 0 rows (version is now ${version}). Conflict detected, nothing written. It retries: re-read, then try again.`,
          zh: `${id}：WHERE version=${seen.version} 匹配 0 行（当前 version 已是 ${version}）。检测到冲突，未写入。重试：重新读取再尝试。`,
        }, (d) => { const x = tx(d, id); x.status = "retry"; x.seen = { taken: current, version } }, "warn")
        queue.push(id)
      }
    }
    r.push("result", {
      en: `Correct: seats_taken=${current}. Conflicts cost retries instead of waits; under heavy contention for one row most attempts fail and retry, which is why a hot single row is a poor fit for optimistic locking.`,
      zh: `正确：seats_taken=${current}。冲突的代价是重试而不是等待；当大量请求竞争同一行时，大多数尝试都会失败重试——所以热点单行不太适合乐观锁。`,
    }, () => {}, "ok")
    return r.frames
  }

  // pessimistic
  let current = taken
  const [first, ...rest] = txs
  r.push(`${first.id} FOR UPDATE`, {
    en: `${first.id} runs SELECT … FOR UPDATE and locks the row before reading.`,
    zh: `${first.id} 执行 SELECT … FOR UPDATE，在读取前先锁住这一行。`,
  }, (d) => { d.lock = first.id; const x = tx(d, first.id); x.status = "read"; x.seen = { taken, version: 7 }; d.sql = "SELECT seats_taken, capacity FROM group_events WHERE id = :id FOR UPDATE" })
  for (const w of rest) {
    r.push(`${w.id} blocked`, { en: `${w.id} tries to lock the same row and blocks until ${first.id} finishes.`, zh: `${w.id} 尝试锁同一行，被阻塞，直到 ${first.id} 结束。` }, (d) => { tx(d, w.id).status = "waiting" })
  }
  r.push(`${first.id} COMMIT`, {
    en: `${first.id} sees a free seat, increments, inserts the registration and commits. Lock released.`,
    zh: `${first.id} 看到有空位，加一，插入报名并提交，释放锁。`,
  }, (d) => { current += 1; d.taken = current; d.registrations += 1; d.lock = null; tx(d, first.id).status = "committed" }, "ok")
  for (const w of rest) {
    const ok = current < capacity
    r.push(`${w.id} ${ok ? "COMMIT" : "reject"}`, {
      en: ok ? `${w.id} acquires the lock, reads seats_taken=${current} (fresh), books and commits.` : `${w.id} acquires the lock, reads seats_taken=${current} = capacity, and rejects.`,
      zh: ok ? `${w.id} 拿到锁，读到最新的 seats_taken=${current}，预订并提交。` : `${w.id} 拿到锁，读到 seats_taken=${current} 已等于容量，拒绝。`,
    }, (d) => { d.lock = w.id; const x = tx(d, w.id); if (ok) { current += 1; d.taken = current; d.registrations += 1; x.status = "committed" } else x.status = "rejected"; d.lock = null }, ok ? "ok" : "warn")
  }
  r.push("result", {
    en: `Correct: seats_taken=${current}. The price is waiting: every request for this hot row is serialized and holds a connection while it waits, which limits throughput.`,
    zh: `正确：seats_taken=${current}。代价是等待：所有请求在这一热点行上串行化，等待期间还占用数据库连接，限制了吞吐量。`,
  }, () => {}, "ok")
  return r.frames
}

const STATUS: Record<TxStatus, L> = {
  idle: { en: "idle", zh: "空闲" },
  read: { en: "has read", zh: "已读取" },
  waiting: { en: "waiting for lock", zh: "等待锁" },
  updated: { en: "updated (holds lock)", zh: "已更新（持有锁）" },
  committed: { en: "committed", zh: "已提交" },
  rejected: { en: "rejected (full)", zh: "被拒绝（已满）" },
  retry: { en: "conflict → retry", zh: "冲突 → 重试" },
}

function View({ frame }: { frame: SimFrame<DbState> }) {
  const s = frame.state
  const over = s.registrations > s.capacity
  return (
    <div className="sim-grid">
      <div className="sim-panel">
        <h4>PostgreSQL · group_events</h4>
        <table className="sim-table">
          <tbody>
            <tr><th>seats_taken</th><td className={over ? "bad" : ""}>{s.taken}</td></tr>
            <tr><th>capacity</th><td>{s.capacity}</td></tr>
            {s.variant === "optimistic" && <tr><th>version</th><td>{s.version}</td></tr>}
            <tr><th><T v={{ en: "row lock", zh: "行锁" }} inline /></th><td>{s.lock ?? "—"}</td></tr>
            <tr><th>event_registrations</th><td className={over ? "bad" : ""}>{s.registrations}{over ? " ⚠ oversold" : ""}</td></tr>
          </tbody>
        </table>
        {s.sql && <pre className="code sim-sql">{s.sql}</pre>}
      </div>
      <div className="sim-panel">
        <h4><T v={{ en: "Transactions", zh: "事务" }} inline /></h4>
        <ul className="sim-txs">
          {s.txs.map((t) => (
            <li key={t.id} className={`tx tx-${t.status}`}>
              <strong>{t.id}</strong> <span className="tx-status"><T v={STATUS[t.status]} inline /></span>
              {t.seen && <span className="tx-seen"> seen: taken={t.seen.taken}{s.variant === "optimistic" ? `, v=${t.seen.version}` : ""}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

const sim: Simulation<DbState> = {
  id: "a-db-concurrency",
  letter: "A",
  category: "concurrency",
  title: { en: "Database concurrency: who gets the last seat?", zh: "数据库并发：最后一个座位归谁？" },
  description: {
    en: "Several transactions try to reserve the last seats of one event at the same moment. Switch strategies to see a lost update, then three correct designs and what each one costs.",
    zh: "多个事务在同一时刻抢同一活动的最后几个座位。切换策略，先看“丢失更新”，再看三种正确方案及各自的代价。",
  },
  params: [
    { kind: "select", id: "variant", label: { en: "Strategy", zh: "策略" }, default: "unsafe", options: Object.entries(V).map(([id, label]) => ({ id, label })) },
    { kind: "number", id: "txs", label: { en: "Concurrent transactions", zh: "并发事务数" }, min: 2, max: 5, default: 3 },
    { kind: "number", id: "remaining", label: { en: "Seats left", zh: "剩余座位" }, min: 1, max: 3, default: 1 },
  ],
  build: (p) => buildDbFrames(String(p.variant), Number(p.txs), Number(p.remaining)),
  View,
  refs: ["core.repo-try-reserve"],
  lessonIds: ["m04-read-then-update", "m04-locking-strategies"],
  simplifications: {
    en: "Transactions are shown in one fixed worst-case interleaving; real scheduling varies. The conditional variant follows PostgreSQL READ COMMITTED behaviour (a blocked UPDATE re-checks its WHERE clause on the newest row version). The project's `tryReserveSeat` also checks status and the registration window; that is abbreviated here. Today the hot path admits seats in Redis first; this conditional UPDATE is the database safeguard during fulfillment.",
    zh: "事务只按一种固定的“最坏交错”展示，真实调度会变化。条件更新变体遵循 PostgreSQL READ COMMITTED 行为（被阻塞的 UPDATE 会在最新行版本上重新检查 WHERE）。项目中的 `tryReserveSeat` 还检查状态和报名时间窗口，这里做了省略。如今热路径先在 Redis 中准入，这条条件 UPDATE 是履约（Fulfillment）阶段的数据库保护。",
  },
}

export default sim
