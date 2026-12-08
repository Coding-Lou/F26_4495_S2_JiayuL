import type { L } from "../content/schema"
import type { ParamValues, SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import "./sim-b.css"

/**
 * Playground B — atomic admission in Redis with one Lua script (admit-group-event.lua),
 * followed by the asynchronous fulfillment lane (stream consumer -> PostgreSQL).
 */

/** Result codes exactly as returned by admit-group-event.lua (and mapped by GroupEventSeatStore#admit). */
export const CODES = ["ADMITTED", "FULL", "DUPLICATE", "NOT_READY", "META_MISSING", "NOT_OPEN", "CLOSED", "CANCELLED"] as const

export interface BRequest { id: string; n: number; user: string; repeat: boolean; code?: number }
export interface BEntry { id: string; user: string; state: "new" | "delivered" | "acked"; outcome?: string }
export interface BRow { user: string; status: "CONFIRMED" | "FAILED"; reason?: string }
export interface BInflight { req: string; user: string; sawSeats: number; sawMember: boolean }
export interface BState {
  variant: "lua" | "naive"
  capacity: number
  counter: number
  admitted: string[]
  stream: BEntry[]
  queue: string[]
  running: string | null
  inflight: BInflight[]
  requests: BRequest[]
  rows: BRow[]
  seatsTaken: number
  cmds: string[]
  stage: "admission" | "fulfillment" | "done"
}

const BATCH_SIZE = 10 // activity.registration.consumer.batch-size
const NAIVE_WINDOW = 4 // hypothetical: how many clients interleave their round trips at once
const STREAM_MS = 1764496800000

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

/** Deterministic arrival order: every user once, the repeats of users u1, u2, ... inserted later. */
export function makeRequests(users: number, repeats: number): BRequest[] {
  const list: { user: string; repeat: boolean }[] = Array.from({ length: users }, (_, i) => ({ user: `u${i + 1}`, repeat: false }))
  for (let j = 1; j <= repeats; j++) {
    const user = `u${((j - 1) % users) + 1}`
    list.splice(Math.min(list.length, j * 3), 0, { user, repeat: true })
  }
  return list.map((x, i) => ({ id: `r${i + 1}`, n: i + 1, user: x.user, repeat: x.repeat }))
}

const label = (r: BRequest) => `#${r.n} ${r.user}${r.repeat ? " (again)" : ""}`

export function buildB(p: ParamValues): SimFrame<BState>[] {
  const variant = p.variant === "naive" ? "naive" : "lua"
  const users = Math.max(2, Math.min(30, Number(p.users)))
  const capacity = Math.max(1, Math.min(10, Number(p.seats)))
  const repeats = Math.max(0, Math.min(5, Number(p.repeats)))
  const requests = makeRequests(users, repeats)
  const r = recorder<BState>({
    variant, capacity, counter: capacity, admitted: [], stream: [], queue: requests.map((q) => q.id), running: null,
    inflight: [], requests, rows: [], seatsTaken: 0, cmds: [], stage: "admission",
  })
  const req = (d: BState, id: string) => d.requests.find((x) => x.id === id)!
  let seq = 0
  const xadd = (d: BState, user: string) => {
    const id = `${STREAM_MS}-${seq++}`
    d.stream.push({ id, user, state: "new" })
    return id
  }

  r.push("burst", variant === "lua"
    ? {
        en: `${requests.length} join requests (${users} users${repeats ? `, ${repeats} repeated click(s)` : ""}) hit the event at the same moment. ${capacity} seat(s). Each request runs \`EVAL admit-group-event.lua\` with KEYS seats, admitted, stream, meta. Redis executes commands on one thread, so the scripts form a queue.`,
        zh: `${requests.length} 个报名请求（${users} 个用户${repeats ? `，其中 ${repeats} 次重复点击` : ""}）同时到达，只有 ${capacity} 个座位。每个请求执行 \`EVAL admit-group-event.lua\`（KEYS：seats、admitted、stream、meta）。Redis 在单线程上执行命令，所以这些脚本自然排成一个队列。`,
      }
    : {
        en: `Hypothetical naive version: the same ${requests.length} requests, but each one sends separate commands (SISMEMBER, GET, then DECR, SADD, XADD) as individual round trips. Between two round trips other clients' commands can run. ${NAIVE_WINDOW} clients interleave at a time.`,
        zh: `假设的朴素版本：同样 ${requests.length} 个请求，但每个请求分多次往返（Round Trip）发送独立命令（SISMEMBER、GET，然后 DECR、SADD、XADD）。两次往返之间，别的客户端的命令可以插进来。这里每次 ${NAIVE_WINDOW} 个客户端交错执行。`,
      }, () => {})

  if (variant === "lua") {
    for (const q of requests) {
      const s = r.get()
      const member = s.admitted.includes(q.user)
      const code = member ? 2 : s.counter <= 0 ? 1 : 0
      const before = s.counter
      const caption: L = code === 2
        ? {
            en: `${label(q)}: the script holds the Redis thread. \`SISMEMBER admitted ${q.user}\` → 1, so it returns **2 DUPLICATE** before any other check. Nothing changes: no DECR, no second stream entry. The service answers with the participant's current status (QUEUED or the confirmed registration).`,
            zh: `${label(q)}：脚本独占 Redis 线程。\`SISMEMBER admitted ${q.user}\` → 1，于是在其他检查之前直接返回 **2 DUPLICATE**。状态不变：不 DECR，也不会写第二条 stream 记录。服务返回该用户当前状态（QUEUED 或已确认的报名）。`,
          }
        : code === 1
          ? {
              en: `${label(q)}: not a member; \`HMGET meta\` → OPEN and inside the window; \`GET seats\` → ${before}, which is ≤ 0, so it returns **1 FULL**. Rejections change no state at all.`,
              zh: `${label(q)}：不在已准入集合中；\`HMGET meta\` → OPEN 且在报名窗口内；\`GET seats\` → ${before}，≤ 0，返回 **1 FULL**。拒绝不修改任何状态。`,
            }
          : {
              en: `${label(q)}: not a member; meta OPEN, window open; \`GET seats\` → ${before} > 0 → \`DECR\` (now ${before - 1}), \`SADD admitted ${q.user}\`, \`XADD groupevent:registrations\`. Returns **0 ADMITTED** — the API answers 202 QUEUED ("being processed"), not "registered". No other script could run between the GET and the DECR.`,
              zh: `${label(q)}：不在集合中；meta 为 OPEN，窗口开放；\`GET seats\` → ${before} > 0 → \`DECR\`（变为 ${before - 1}）、\`SADD admitted ${q.user}\`、\`XADD groupevent:registrations\`。返回 **0 ADMITTED**——API 回复 202 QUEUED（“处理中”），不是“已报名”。GET 与 DECR 之间不可能有别的脚本插入。`,
            }
      r.push(`${q.user} → ${code}`, caption, (d) => {
        d.queue = d.queue.filter((x) => x !== q.id)
        d.running = q.id
        req(d, q.id).code = code
        d.cmds = code === 2
          ? [`SISMEMBER groupevent:{id}:admitted ${q.user} → 1`, "return 2"]
          : code === 1
            ? [`SISMEMBER … ${q.user} → 0`, "HMGET meta status opensAt closesAt → OPEN", `GET groupevent:{id}:seats → ${before}`, "return 1"]
            : [`SISMEMBER … ${q.user} → 0`, "HMGET meta status opensAt closesAt → OPEN", `GET groupevent:{id}:seats → ${before}`, "DECR seats", `SADD admitted ${q.user}`, "XADD groupevent:registrations * eventId … participantSubject …", "return 0"]
        if (code === 0) {
          d.counter -= 1
          d.admitted.push(q.user)
          xadd(d, q.user)
        }
      }, code === 0 ? "ok" : code === 2 ? "info" : "warn")
    }
  } else {
    for (let start = 0; start < requests.length; start += NAIVE_WINDOW) {
      const round = requests.slice(start, start + NAIVE_WINDOW)
      const snap = r.get()
      const seen = round.map((q) => ({ req: q.id, user: q.user, sawSeats: snap.counter, sawMember: snap.admitted.includes(q.user) }))
      r.push(`reads ${start / NAIVE_WINDOW + 1}`, {
        en: `Round trip 1 for ${round.map(label).join(", ")}: each sends \`SISMEMBER\` and \`GET seats\`. They all run before any of them writes, so all see seats = ${snap.counter}. Each client now decides on a value that is already shared with the others.`,
        zh: `第一次往返：${round.map(label).join("、")} 各自发送 \`SISMEMBER\` 和 \`GET seats\`。这些读取都在任何写入之前执行，所以大家都看到 seats = ${snap.counter}。每个客户端都基于一个“别人也看到了”的值做决定。`,
      }, (d) => {
        d.queue = d.queue.filter((x) => !round.some((q) => q.id === x))
        d.running = null
        d.inflight = seen
        d.cmds = round.flatMap((q) => [`${q.user}: SISMEMBER → ${snap.admitted.includes(q.user) ? 1 : 0}`, `${q.user}: GET seats → ${snap.counter}`])
      }, "warn")
      const decisions = seen.map((x) => (x.sawMember ? 2 : x.sawSeats > 0 ? 0 : 1))
      const admittedNow = decisions.filter((c) => c === 0).length
      r.push(`writes ${start / NAIVE_WINDOW + 1}`, {
        en: `Round trip 2: ${admittedNow} client(s) that saw a free seat each send \`DECR\`, \`SADD\`, \`XADD\`. ${admittedNow > 1 && snap.counter < admittedNow ? `Only ${Math.max(0, snap.counter)} seat(s) were left, so the counter goes to ${snap.counter - admittedNow}: **oversold**.` : admittedNow > 0 ? "Nothing broke this round only because enough seats were left." : "Nobody writes."}${seen.some((x, i) => decisions[i] === 0 && seen.filter((y) => y.user === x.user).length > 1) ? " The same user was admitted twice in one round (two stream entries)." : ""}`,
        zh: `第二次往返：${admittedNow} 个“看到空位”的客户端分别发送 \`DECR\`、\`SADD\`、\`XADD\`。${admittedNow > 1 && snap.counter < admittedNow ? `其实只剩 ${Math.max(0, snap.counter)} 个座位，计数器变成 ${snap.counter - admittedNow}：**超卖**。` : admittedNow > 0 ? "这一轮没出错，只是因为剩余座位刚好够。" : "没有人写入。"}${seen.some((x, i) => decisions[i] === 0 && seen.filter((y) => y.user === x.user).length > 1) ? "同一个用户在一轮里被准入了两次（两条 stream 记录）。" : ""}`,
      }, (d) => {
        d.cmds = []
        round.forEach((q, i) => {
          req(d, q.id).code = decisions[i]
          if (decisions[i] === 0) {
            d.counter -= 1
            if (!d.admitted.includes(q.user)) d.admitted.push(q.user)
            xadd(d, q.user)
            d.cmds.push(`${q.user}: DECR → ${d.counter}`, `${q.user}: SADD`, `${q.user}: XADD`)
          }
        })
        d.inflight = []
      }, admittedNow > 0 && snap.counter < admittedNow ? "bad" : "info")
    }
  }

  const afterAdmission = r.get()
  const admittedEntries = afterAdmission.stream.length
  const oversold = Math.max(0, admittedEntries - capacity)
  r.push("admission done", variant === "lua"
    ? {
        en: `Admission finished: ${admittedEntries} admitted (= min(seats ${capacity}, distinct users ${users})), counter = ${afterAdmission.counter}, never below 0. Each admitted user has exactly one stream entry. All of this took one Redis round trip per request; PostgreSQL has not been touched yet.`,
        zh: `准入结束：${admittedEntries} 人被准入（= min(座位 ${capacity}, 不同用户 ${users})），计数器 = ${afterAdmission.counter}，从未低于 0。每个准入用户恰好一条 stream 记录。每个请求只用了一次 Redis 往返；PostgreSQL 还没被访问。`,
      }
    : {
        en: `Naive admission finished: ${admittedEntries} stream entries for ${capacity} seat(s)${oversold ? ` — **${oversold} too many**` : ""}; counter = ${afterAdmission.counter}. ${oversold ? "Every one of those users was told 202 QUEUED." : "With these parameters the race did not show; raise users or lower seats."}`,
        zh: `朴素准入结束：${capacity} 个座位却有 ${admittedEntries} 条 stream 记录${oversold ? `——**多了 ${oversold} 条**` : ""}；计数器 = ${afterAdmission.counter}。${oversold ? "这些用户都收到了 202 QUEUED。" : "这组参数下竞态没有显现；增加用户或减少座位试试。"}`,
      }, (d) => { d.running = null; d.cmds = []; d.stage = "fulfillment" }, variant === "lua" ? "ok" : oversold ? "bad" : "info")

  // ---- asynchronous fulfillment lane: GroupEventRegistrationConsumer + RegistrationFulfillmentService#fulfill
  let batchNo = 0
  while (r.get().stream.some((e) => e.state === "new")) {
    batchNo++
    const batch = r.get().stream.filter((e) => e.state === "new").slice(0, BATCH_SIZE).map((e) => e.id)
    r.push(`XREADGROUP ${batchNo}`, {
      en: `Poller tick ${batchNo} (every 1000 ms): \`pollOnce\` → nothing pending to recover → \`XREADGROUP GROUP group-event-registration … COUNT ${BATCH_SIZE} STREAMS groupevent:registrations >\` delivers ${batch.length} entr${batch.length === 1 ? "y" : "ies"}. They are now pending (in the PEL) until XACK.`,
      zh: `轮询第 ${batchNo} 次（每 1000 ms）：\`pollOnce\` → 没有需要恢复的 pending → \`XREADGROUP GROUP group-event-registration … COUNT ${BATCH_SIZE} STREAMS groupevent:registrations >\` 读到 ${batch.length} 条。它们在 XACK 之前处于 pending（PEL）状态。`,
    }, (d) => {
      for (const e of d.stream) if (batch.includes(e.id)) e.state = "delivered"
      d.cmds = [`XREADGROUP … COUNT ${BATCH_SIZE} … > → ${batch.length} entries`]
    })
    const outcomes: string[] = []
    r.push(`fulfill ${batchNo}`, {
      en: "", zh: "",
    }, (d) => {
      d.cmds = []
      for (const id of batch) {
        const e = d.stream.find((x) => x.id === id)!
        const active = d.rows.some((x) => x.user === e.user && x.status === "CONFIRMED")
        if (active) {
          e.outcome = "ALREADY_ACTIVE"
          d.cmds.push(`${e.user}: active row exists → ALREADY_ACTIVE → XACK`)
        } else if (!d.admitted.includes(e.user)) {
          e.outcome = "NOT_ADMITTED"
          d.cmds.push(`${e.user}: SISMEMBER → 0 → NOT_ADMITTED → XACK`)
        } else if (d.seatsTaken < d.capacity) {
          d.seatsTaken += 1
          d.rows.push({ user: e.user, status: "CONFIRMED" })
          e.outcome = "CONFIRMED"
          d.cmds.push(`${e.user}: INSERT + tryReserveSeat → 1 row → CONFIRMED, COMMIT → XACK`)
        } else {
          d.rows.push({ user: e.user, status: "FAILED", reason: "FULL" })
          d.admitted = d.admitted.filter((u) => u !== e.user)
          d.counter += 1
          e.outcome = "FAILED(FULL)"
          d.cmds.push(`${e.user}: tryReserveSeat → 0 rows → rollback → FAILED(FULL) → release-and-ack.lua (XACK, SREM, INCR)`)
        }
        e.state = "acked"
        outcomes.push(`${e.user}: ${e.outcome}`)
      }
    }, "ok")
    // fill in the caption now that the outcomes are known
    const f = r.frames[r.frames.length - 1]
    const failed = outcomes.filter((o) => o.includes("FAILED")).length
    f.caption = {
      en: `Fulfillment, entry by entry: \`RegistrationFulfillmentService#fulfill\` inserts the registration and runs the conditional \`tryReserveSeat\` UPDATE in one transaction, then the entry is XACKed. ${outcomes.join("; ")}.${failed ? ` PostgreSQL's conditional UPDATE refused ${failed} oversold admission(s): those users are compensated (seat returned in Redis) and later see FAILED — after having been told QUEUED.` : ""}`,
      zh: `逐条履约（Fulfillment）：\`RegistrationFulfillmentService#fulfill\` 在同一事务中插入报名并执行条件更新 \`tryReserveSeat\`，提交后 XACK。${outcomes.join("；")}。${failed ? `PostgreSQL 的条件更新拒绝了 ${failed} 个超卖的准入：这些用户被补偿（Redis 座位退回），之后看到 FAILED——尽管之前被告知 QUEUED。` : ""}`,
    }
    f.tone = failed ? "warn" : "ok"
  }

  const end = r.get()
  const confirmed = end.rows.filter((x) => x.status === "CONFIRMED").length
  const leak = capacity - (end.counter + end.seatsTaken)
  r.push("result", variant === "lua"
    ? {
        en: `Done: ${confirmed} CONFIRMED rows = ${admittedEntries} admissions, seats_taken = ${end.seatsTaken} ≤ capacity ${capacity}, Redis counter ${end.counter} = capacity − confirmed. The script made "check, then act" one indivisible step, so no request could interleave and nothing had to be undone.`,
        zh: `完成：${confirmed} 条 CONFIRMED = ${admittedEntries} 次准入，seats_taken = ${end.seatsTaken} ≤ 容量 ${capacity}，Redis 计数器 ${end.counter} = 容量 − 已确认数。脚本把“先检查再执行”变成一个不可分割的步骤，没有请求能插进来，也不需要任何撤销。`,
      }
    : {
        en: `Done: PostgreSQL still holds only ${confirmed} CONFIRMED row(s) (≤ ${capacity}) because \`tryReserveSeat\` is the database safety net. But Redis oversold, ${end.rows.filter((x) => x.status === "FAILED").length} user(s) were told QUEUED and then failed, and compensation had to repair the counter${leak > 0 ? ` — and could not fully: a user admitted twice consumed two Redis seats, the second entry was only ALREADY_ACTIVE (no compensation), so the counter now leaks ${leak} seat(s) (counter ${end.counter} + seats_taken ${end.seatsTaken} < ${capacity})` : ""}. That is why the real code puts every check and write inside one Lua script.`,
        zh: `完成：PostgreSQL 仍然只有 ${confirmed} 条 CONFIRMED（≤ ${capacity}），因为 \`tryReserveSeat\` 是数据库的安全网。但 Redis 已经超卖，${end.rows.filter((x) => x.status === "FAILED").length} 个用户先被告知 QUEUED 后又失败，计数器还要靠补偿修复${leak > 0 ? `——而且修不完整：同一用户被准入两次占了两个 Redis 座位，第二条记录只是 ALREADY_ACTIVE（不补偿），计数器因此泄漏 ${leak} 个座位（计数器 ${end.counter} + seats_taken ${end.seatsTaken} < ${capacity}）` : ""}。这就是真实代码把所有检查和写入放进同一个 Lua 脚本的原因。`,
      }, (d) => { d.stage = "done"; d.cmds = [] }, variant === "lua" ? "ok" : "bad")
  return r.frames
}

const CODE_TONE = ["ok", "warn", "info", "warn", "warn", "warn", "warn", "warn"]

function View({ frame }: { frame: SimFrame<BState> }) {
  const s = frame.state
  const running = s.running ? s.requests.find((q) => q.id === s.running) : undefined
  const counts = CODES.map((_, i) => s.requests.filter((q) => q.code === i).length)
  return (
    <div className="sim-grid simb">
      <div className="sim-panel">
        <h4><T v={{ en: "Incoming requests", zh: "到达的请求" }} inline /></h4>
        <ol className="simb-reqs" aria-label="requests">
          {s.requests.map((q) => {
            const waiting = s.queue.includes(q.id)
            const st = q.id === s.running ? "running" : waiting ? "waiting" : q.code === undefined ? "inflight" : `code-${q.code}`
            return (
              <li key={q.id} className={`simb-req simb-${st}`} title={q.code !== undefined ? `${q.code} ${CODES[q.code]}` : ""}>
                <span>{q.user}{q.repeat ? "*" : ""}</span>
                {q.code !== undefined && <b>{q.code}</b>}
              </li>
            )
          })}
        </ol>
        <p className="muted simb-small"><T v={{ en: "* = repeated click by the same user. Number = script result code.", zh: "* = 同一用户的重复点击。数字 = 脚本返回码。" }} inline /></p>
        <table className="sim-table simb-codes">
          <tbody>
            {CODES.map((c, i) => (
              <tr key={c} className={counts[i] ? `tone-${CODE_TONE[i]}` : "simb-dim"}><th>{i}</th><td>{c}</td><td>{counts[i]}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="sim-panel">
        <h4><T v={{ en: "Redis — one command thread", zh: "Redis —— 单命令线程" }} inline /></h4>
        {s.variant === "lua" ? (
          <div className={`simb-thread ${running ? "busy" : ""}`} data-testid="simb-thread">
            {running ? (
              <><span className="simb-lock">LOCKED</span> <T v={{ en: `script running for ${label(running)} — every other command waits`, zh: `正在为 ${label(running)} 执行脚本 —— 其他所有命令都在等待` }} inline /></>
            ) : <span className="muted"><T v={{ en: "idle", zh: "空闲" }} inline /></span>}
          </div>
        ) : (
          <div className="simb-thread naive">
            {s.inflight.length ? s.inflight.map((x) => (
              <div key={x.req}>{x.user}: <T v={{ en: `saw seats=${x.sawSeats}, member=${x.sawMember ? "yes" : "no"}`, zh: `读到 seats=${x.sawSeats}，member=${x.sawMember ? "是" : "否"}` }} inline /></div>
            )) : <span className="muted"><T v={{ en: "no client between round trips", zh: "没有客户端处于两次往返之间" }} inline /></span>}
          </div>
        )}
        <table className="sim-table">
          <tbody>
            <tr><th>groupevent:{"{id}"}:seats</th><td className={s.counter < 0 ? "bad" : ""} data-testid="simb-counter">{s.counter}{s.counter < 0 ? " ⚠" : ""}</td></tr>
            <tr><th>groupevent:{"{id}"}:admitted</th><td>{s.admitted.length ? s.admitted.join(", ") : "∅"}</td></tr>
            <tr><th><T v={{ en: "stream entries (XADD)", zh: "stream 记录（XADD）" }} inline /></th><td className={s.stream.length > s.capacity ? "bad" : ""}>{s.stream.length} / {s.capacity}</td></tr>
          </tbody>
        </table>
        {s.cmds.length > 0 && <pre className="code simb-cmds">{s.cmds.join("\n")}</pre>}
      </div>

      <div className="sim-panel">
        <h4><T v={{ en: "Async fulfillment lane", zh: "异步履约通道" }} inline /></h4>
        <ul className="simb-stream">
          {s.stream.length === 0 && <li className="muted"><T v={{ en: "stream empty", zh: "stream 为空" }} inline /></li>}
          {s.stream.map((e) => (
            <li key={e.id} className={`simb-entry simb-${e.state}`}>
              <code>{e.id.slice(-4)}</code> {e.user} <span className="simb-tag">{e.state === "new" ? "new" : e.state === "delivered" ? "pending" : `XACK · ${e.outcome}`}</span>
            </li>
          ))}
        </ul>
        <h4>PostgreSQL · event_registrations</h4>
        <table className="sim-table">
          <tbody>
            <tr><th>seats_taken / capacity</th><td>{s.seatsTaken} / {s.capacity}</td></tr>
            {s.rows.map((x, i) => <tr key={i} className={x.status === "FAILED" ? "tone-warn" : "tone-ok"}><th>{x.user}</th><td>{x.status}{x.reason ? ` (${x.reason})` : ""}</td></tr>)}
          </tbody>
        </table>
      </div>
    </div>
  )
}

const sim: Simulation<BState> = {
  id: "b-redis-lua",
  letter: "B",
  category: "concurrency",
  title: { en: "Redis Lua: atomic seat admission", zh: "Redis Lua：原子化的座位准入" },
  description: {
    en: "A burst of join requests meets one Lua script. Watch Redis run the scripts strictly one at a time (check membership, check meta, check the counter, DECR, SADD, XADD), then watch the stream consumer turn admissions into PostgreSQL rows. Switch to the naive multi-command variant to see interleaving and overselling.",
    zh: "一波报名请求遇上同一个 Lua 脚本。观察 Redis 严格地一次只执行一个脚本（检查成员、检查 meta、检查计数器、DECR、SADD、XADD），再看 stream 消费者如何把准入变成 PostgreSQL 记录。切换到“朴素多命令”变体，看看交错执行与超卖。",
  },
  params: [
    { kind: "select", id: "variant", label: { en: "Admission code", zh: "准入实现" }, default: "lua", options: [
      { id: "lua", label: { en: "Lua script (project)", zh: "Lua 脚本（项目实现）" } },
      { id: "naive", label: { en: "Naive multi-command (hypothetical)", zh: "朴素多命令（假设）" } },
    ] },
    { kind: "number", id: "users", label: { en: "Concurrent users", zh: "并发用户数" }, min: 2, max: 30, default: 8 },
    { kind: "number", id: "seats", label: { en: "Seats", zh: "座位数" }, min: 1, max: 10, default: 3 },
    { kind: "number", id: "repeats", label: { en: "Repeated requests (same user)", zh: "同一用户的重复请求" }, min: 0, max: 5, default: 2 },
  ],
  build: buildB,
  View,
  refs: ["s1.admit-lua", "s1.seatstore-admit", "s1.consumer-read-new", "s1.fulfill", "s1.release-ack-lua"],
  lessonIds: ["m05-lua-scripting-semantics", "m05-lua-admission", "m07-fulfillment-transaction"],
  simplifications: {
    en: "The event is OPEN, inside its registration window, and its seat counter and meta are loaded, so only codes 0 (ADMITTED), 1 (FULL) and 2 (DUPLICATE) occur; codes 3–7 (NOT_READY, META_MISSING, NOT_OPEN, CLOSED, CANCELLED) are listed for reference. Requests arrive in one fixed order; real arrival order varies, but the Lua outcome is the same for any order: at most `seats` admissions and one per user. The naive variant is hypothetical code, never in the project, with a fixed interleaving of 4 clients. Fulfillment uses one consumer, batches of 10 (`batch-size`) and no failures; recovery is Playground C. The Redis counter starts at capacity with no prior registrations.",
    zh: "活动处于 OPEN、在报名窗口内，座位计数器和 meta 都已加载，所以只会出现返回码 0（ADMITTED）、1（FULL）、2（DUPLICATE）；3–7（NOT_READY、META_MISSING、NOT_OPEN、CLOSED、CANCELLED）只列出供参考。请求按一种固定顺序到达；真实顺序会变化，但 Lua 的结果对任何顺序都一样：最多 `seats` 个准入、每个用户最多一次。朴素变体是假设代码，项目中从未存在，交错方式固定为 4 个客户端一组。履约只用一个消费者、每批 10 条（`batch-size`）且没有故障；故障恢复见 Playground C。Redis 计数器初始等于容量，且没有既有报名。",
  },
}

export default sim
