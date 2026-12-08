import type { L } from "../content/schema"
import type { SimFrame, Simulation } from "./types"
import { T } from "../i18n/lang"
import { partitionForKey } from "./sim-h-kafka-partitions"
import "./sim-l-end-to-end.css"

export type NodeId = "client" | "controller" | "lua" | "stream" | "streamConsumer" | "pg" | "wal" | "debezium" | "kafka" | "notif" | "inbox" | "cdcTopic" | "cacheConsumer"
export type NodeStatus = "idle" | "active" | "done" | "down"
export type Zone = "sync" | "poll" | "async1" | "async2" | "async3" | "cdc" | "summary"

export interface LState {
  zone: Zone
  nodes: Record<NodeId, NodeStatus>
  source: string
  http: { request: string; status: number | null; body: string | null; clientView: L }
  redis: { seats: number; admitted: boolean; stream: string[]; pel: { id: string; consumer: string; deliveries: number }[] }
  pg: { registration: "none" | "CONFIRMED (uncommitted)" | "CONFIRMED"; seatsTaken: number; outbox: number; txOpen: boolean; walLsn: string; outboxSlot: string; cacheSlot: string }
  connect: "RUNNING" | "STOPPED"
  kafka: { reg: { partition: number; offset: number; eventId: string }[]; regCommitted: number; cdc: { op: string; change: string }[] }
  notif: { inbox: number; projection: string | null; intents: number; duplicates: number; txOpen: boolean; down: boolean; pending: boolean }
  cache: { outcome: string | null; fence: number }
}

// Illustrative identifiers (real ones are UUIDs generated at runtime).
const GROUP_EVENT = "44444444-4444-4444-8444-444444444444"
const REGISTRATION = "22222222-2222-4222-8222-222222222222"
const EVENT_ID = "9b2e4f10-3c7d-4a58-8e21-6f0d1c2b3a49"
const ENTRY = "1764955200000-0"
const CONSUMER_A = "activity-3f1c…"
const CONSUMER_B = "activity-a92e…"
const LSN_BEFORE = "0/5D2A010"
const LSN_COMMIT = "0/5D2A1F8"
const OFFSET = 17
export const REG_PARTITION = partitionForKey(REGISTRATION, 3)

const ALL_NODES: NodeId[] = ["client", "controller", "lua", "stream", "streamConsumer", "pg", "wal", "debezium", "kafka", "notif", "inbox", "cdcTopic", "cacheConsumer"]

function recorder(initial: LState) {
  const frames: SimFrame<LState>[] = []
  let s: LState = structuredClone(initial)
  return {
    get: () => s,
    /** Every frame names its zone and the real source location; nodes listed in `active` light up. */
    push(phase: string, zone: Zone, source: string, active: NodeId[], caption: L, mut: (d: LState) => void, tone: SimFrame<LState>["tone"] = "info") {
      const next = structuredClone(s)
      for (const n of ALL_NODES) if (next.nodes[n] === "active") next.nodes[n] = "done"
      for (const n of active) next.nodes[n] = "active"
      next.zone = zone
      next.source = source
      mut(next)
      s = next
      frames.push({ state: next, caption, phase, tone })
    },
    frames,
  }
}

export function buildEndToEndFrames(streamCrash: boolean, connectDown: boolean, notifCrash: boolean): SimFrame<LState>[] {
  const r = recorder({
    zone: "sync",
    nodes: Object.fromEntries(ALL_NODES.map((n) => [n, "idle"])) as Record<NodeId, NodeStatus>,
    source: "",
    http: { request: "", status: null, body: null, clientView: { en: "Join event", zh: "报名" } },
    redis: { seats: 5, admitted: false, stream: [], pel: [] },
    pg: { registration: "none", seatsTaken: 15, outbox: 0, txOpen: false, walLsn: LSN_BEFORE, outboxSlot: LSN_BEFORE, cacheSlot: LSN_BEFORE },
    connect: "RUNNING",
    kafka: { reg: [], regCommitted: OFFSET, cdc: [] },
    notif: { inbox: 0, projection: null, intents: 0, duplicates: 0, txOpen: false, down: false, pending: false },
    cache: { outcome: null, fence: 3 },
  })

  // ================= synchronous HTTP request =================
  r.push("POST join", "sync", "GroupEventController#join", ["client", "controller"], {
    en: "The browser sends `POST /api/group-events/{eventId}/registrations` with its Keycloak access token. Spring Security validates the JWT; `GroupEventController#join` takes the participant ONLY from the token's subject and calls `EventRegistrationService#join`.",
    zh: "浏览器携带 Keycloak access token 发送 `POST /api/group-events/{eventId}/registrations`。Spring Security 校验 JWT；`GroupEventController#join` 只从 token 的 subject 获取参与者身份，然后调用 `EventRegistrationService#join`。",
  }, (d) => { d.http.request = `POST /api/group-events/${GROUP_EVENT.slice(0, 8)}…/registrations`; d.http.clientView = { en: "Joining…", zh: "报名中…" } })

  r.push("EVALSHA", "sync", "GroupEventSeatStore#admit → admit-group-event.lua", ["lua"], {
    en: "`EventRegistrationService#admit` runs ONE Lua script in Redis (atomic: no other command interleaves). `SISMEMBER` admitted set → not a duplicate; `HMGET` meta → status OPEN, now inside [opensAt, closesAt); `GET` seats → 5 left.",
    zh: "`EventRegistrationService#admit` 在 Redis 中执行一个 Lua 脚本（原子性：其他命令不会插进来）。`SISMEMBER` 已准入集合 → 不是重复；`HMGET` 元数据 → 状态 OPEN，当前时间在 [opensAt, closesAt) 之内；`GET` 座位 → 剩 5 个。",
  }, () => {})

  r.push("DECR·SADD·XADD", "sync", "admit-group-event.lua (returns 0 = ADMITTED)", ["lua", "stream"], {
    en: "Still inside the same script: `DECR` the seat counter (5 → 4), `SADD` the subject to the admitted set, `XADD groupevent:registrations * eventId … participantSubject …`. The script returns 0 (ADMITTED). The three writes happen together or not at all.",
    zh: "仍在同一个脚本中：`DECR` 座位计数（5 → 4），`SADD` 把 subject 加入已准入集合，`XADD groupevent:registrations * eventId … participantSubject …`。脚本返回 0（ADMITTED）。三个写操作要么一起发生，要么都不发生。",
  }, (d) => { d.redis.seats = 4; d.redis.admitted = true; d.redis.stream.push(ENTRY) }, "ok")

  r.push("HTTP 202", "sync", "GroupEventController#join (QUEUED → 202 Accepted)", ["controller", "client"], {
    en: "The controller maps QUEUED to `202 Accepted` with `{\"status\":\"QUEUED\",\"registration\":null}`. **The synchronous part ends here, right after XADD.** PostgreSQL has not been touched; 202 means \"being processed\", never \"registered\".",
    zh: "控制器把 QUEUED 映射为 `202 Accepted`，响应体 `{\"status\":\"QUEUED\",\"registration\":null}`。**同步部分到此结束，紧跟在 XADD 之后。** PostgreSQL 还完全没有被访问；202 表示“处理中”，绝不表示“已报名”。",
  }, (d) => { d.http.status = 202; d.http.body = "{\"status\":\"QUEUED\",\"registration\":null}"; d.http.clientView = { en: "Processing your registration…", zh: "正在处理你的报名…" } }, "ok")

  r.push("GET me: QUEUED", "poll", "EventRegistrationService#getMyRegistrationStatus", ["client", "controller"], {
    en: "The UI polls `GET …/registrations/me` (a separate short request). No active row in PostgreSQL, but `isAdmitted` is true in Redis → `QUEUED`. The UI keeps waiting; it never confirms optimistically.",
    zh: "前端轮询 `GET …/registrations/me`（独立的短请求）。PostgreSQL 中没有有效记录，但 Redis 中 `isAdmitted` 为 true → `QUEUED`。界面继续等待，绝不乐观地显示成功。",
  }, (d) => { d.http.request = `GET /api/group-events/${GROUP_EVENT.slice(0, 8)}…/registrations/me`; d.http.status = 200; d.http.body = "{\"status\":\"QUEUED\"}" })

  // ================= async 1: Redis Stream → PostgreSQL =================
  r.push("XREADGROUP", "async1", "GroupEventRegistrationPoller#poll → GroupEventRegistrationConsumer#readNew", ["streamConsumer", "stream"], {
    en: `Within about a second (\`@Scheduled(fixedDelay 1000 ms)\`), \`pollOnce\` first checks pending entries (\`XPENDING\`: none), then \`XREADGROUP GROUP group-event-registration ${CONSUMER_A} COUNT 10 … >\`. The entry is now in the Pending Entries List (PEL), owned by ${CONSUMER_A}, delivery 1.`,
    zh: `大约一秒内（\`@Scheduled(fixedDelay 1000 ms)\`），\`pollOnce\` 先检查待处理条目（\`XPENDING\`：没有），再执行 \`XREADGROUP GROUP group-event-registration ${CONSUMER_A} COUNT 10 … >\`。该条目进入待处理列表（PEL），归 ${CONSUMER_A} 所有，第 1 次投递。`,
  }, (d) => { d.redis.pel = [{ id: ENTRY, consumer: CONSUMER_A, deliveries: 1 }] })

  r.push("BEGIN · tryReserveSeat", "async1", "RegistrationFulfillmentService#fulfill", ["streamConsumer", "pg"], {
    en: "`fulfill`: no active registration yet; `seatStore.isAdmitted` → still admitted. BEGIN: `saveAndFlush(registration)`, then `tryReserveSeat` (conditional UPDATE: OPEN, inside the window, `seats_taken < capacity`) → 1 row, `seats_taken` 15 → 16; `registration.confirm(now)`. Nothing is visible to others yet.",
    zh: "`fulfill`：还没有有效报名；`seatStore.isAdmitted` → 仍在准入集合中。BEGIN：`saveAndFlush(registration)`，再执行 `tryReserveSeat`（条件 UPDATE：OPEN、在报名窗口内、`seats_taken < capacity`）→ 1 行，`seats_taken` 15 → 16；`registration.confirm(now)`。此时其他事务还看不到任何变化。",
  }, (d) => { d.pg.txOpen = true; d.pg.registration = "CONFIRMED (uncommitted)"; d.pg.seatsTaken = 16 })

  r.push("outbox INSERT", "async1", "DomainOutboxRecorder#recordConfirmed → DomainOutboxWriter#insert", ["pg"], {
    en: `In the SAME transaction: \`INSERT INTO registration_domain_outbox\` (aggregatetype Registration, aggregateid ${REGISTRATION.slice(0, 8)}…, type RegistrationConfirmed, aggregate_version 1, event id ${EVENT_ID.slice(0, 8)}…). The writer refuses to run outside a transaction.`,
    zh: `在同一个事务里：\`INSERT INTO registration_domain_outbox\`（aggregatetype Registration，aggregateid ${REGISTRATION.slice(0, 8)}…，type RegistrationConfirmed，aggregate_version 1，event id ${EVENT_ID.slice(0, 8)}…）。如果不在事务中，writer 会拒绝写入。`,
  }, (d) => { d.pg.outbox = 1 })

  r.push("COMMIT", "async1", "RegistrationFulfillmentService#fulfill (TransactionTemplate commit)", ["pg", "wal"], {
    en: `COMMIT. The registration (CONFIRMED), the seat (\`seats_taken\` 16) and the outbox row become visible together, and the commit is written to the WAL at ${LSN_COMMIT}. From now on the event cannot be lost: it is durable in the same log as the registration.`,
    zh: `COMMIT。报名（CONFIRMED）、座位（\`seats_taken\` 16）和 outbox 行一起生效，提交记录写入 WAL 位置 ${LSN_COMMIT}。从此事件不会丢失：它和报名一样持久地记录在同一份日志里。`,
  }, (d) => { d.pg.txOpen = false; d.pg.registration = "CONFIRMED"; d.pg.walLsn = LSN_COMMIT }, "ok")

  if (streamCrash) {
    r.push("crash before XACK", "async1", "GroupEventRegistrationConsumer#resolve (fulfill returned, acknowledge not reached)", ["streamConsumer"], {
      en: `Failure: the replica running ${CONSUMER_A} dies after the COMMIT but before \`XACK\`. PostgreSQL has the registration; Redis still lists the entry as pending (delivery 1, owner ${CONSUMER_A}).`,
      zh: `故障：运行 ${CONSUMER_A} 的副本在 COMMIT 之后、\`XACK\` 之前崩溃。PostgreSQL 中已有报名；Redis 仍把该条目列为待处理（第 1 次投递，属于 ${CONSUMER_A}）。`,
    }, (d) => { d.nodes.streamConsumer = "down" }, "bad")
    r.push("XCLAIM", "async1", "GroupEventRegistrationConsumer#recoverPending", ["streamConsumer", "stream"], {
      en: `Recovery: once the entry has been idle for \`min-idle\` × deliveries (30 s × 1), the other replica's \`recoverPending\` sees it in \`XPENDING\` and \`XCLAIM\`s it to ${CONSUMER_B} (delivery 2). XCLAIM re-checks the idle time, so a live consumer's entry is never stolen.`,
      zh: `恢复：当该条目空闲时间达到 \`min-idle\` × 投递次数（30 秒 × 1）后，另一个副本的 \`recoverPending\` 在 \`XPENDING\` 中看到它，并用 \`XCLAIM\` 认领给 ${CONSUMER_B}（第 2 次投递）。XCLAIM 会再次检查空闲时间，所以不会抢走仍在处理的条目。`,
    }, (d) => { d.nodes.streamConsumer = "active"; d.redis.pel = [{ id: ENTRY, consumer: CONSUMER_B, deliveries: 2 }] }, "warn")
    r.push("ALREADY_ACTIVE", "async1", "RegistrationFulfillmentService#fulfill (returns ALREADY_ACTIVE)", ["streamConsumer", "pg"], {
      en: "`fulfill` finds the active registration and returns `ALREADY_ACTIVE` BEFORE opening a transaction: no second registration, no second seat, no second outbox row (test `aRedeliveredWorkItemYieldsNoSecondLogicalEvent`).",
      zh: "`fulfill` 查到已有的有效报名，在开启事务之前就返回 `ALREADY_ACTIVE`：没有第二条报名、没有第二个座位、没有第二条 outbox 行（测试 `aRedeliveredWorkItemYieldsNoSecondLogicalEvent`）。",
    }, () => {}, "ok")
  }

  r.push("XACK", "async1", "GroupEventRegistrationConsumer#resolve → acknowledge", ["streamConsumer", "stream"], {
    en: "`XACK groupevent:registrations group-event-registration <entry>`: the PEL is empty. The acknowledgement always comes AFTER the durable PostgreSQL effect, never before.",
    zh: "`XACK groupevent:registrations group-event-registration <entry>`：PEL 清空。确认（ACK）总是在 PostgreSQL 持久化之后，绝不在之前。",
  }, (d) => { d.redis.pel = [] }, "ok")

  r.push("GET me: CONFIRMED", "poll", "EventRegistrationService#getMyRegistrationStatus", ["client", "controller"], {
    en: "The next poll finds the active row in PostgreSQL → `CONFIRMED`. The user-visible outcome is final here, BEFORE Kafka is involved: everything after this point is downstream and asynchronous.",
    zh: "下一次轮询在 PostgreSQL 中找到有效记录 → `CONFIRMED`。用户可见的结果到这里就已确定，此时 Kafka 还没参与：之后的一切都是下游的异步处理。",
  }, (d) => { d.http.status = 200; d.http.body = "{\"status\":\"CONFIRMED\",\"registration\":{…}}"; d.http.clientView = { en: "You're registered", zh: "报名成功" } }, "ok")

  // ================= async 2: WAL → Debezium → Kafka =================
  if (connectDown) {
    r.push("Connect stopped", "async2", "deploy/event-driven/connectors/otc-domain-outbox.json (Kafka Connect)", ["wal"], {
      en: `Failure: Kafka Connect is stopped. Both slots (\`dbz_outbox_slot\`, \`dbz_cache_slot\`) keep \`confirmed_flush_lsn\` at ${LSN_BEFORE}, so PostgreSQL retains the WAL after it. Nothing reaches Kafka, yet the registration is CONFIRMED and new registrations keep committing (experiments E08 and E17).`,
      zh: `故障：Kafka Connect 停止。两个复制槽（\`dbz_outbox_slot\`、\`dbz_cache_slot\`）的 \`confirmed_flush_lsn\` 停在 ${LSN_BEFORE}，PostgreSQL 保留其后的 WAL。Kafka 上什么都没有，但报名仍是 CONFIRMED，新报名照常提交（实验 E08 和 E17）。`,
    }, (d) => { d.connect = "STOPPED"; d.nodes.debezium = "down" }, "bad")
    r.push("Connect restarted", "async2", "Debezium PostgresConnector (resumes from the slot)", ["debezium", "wal"], {
      en: "Recovery: Kafka Connect starts again and the connector resumes from each slot's `confirmed_flush_lsn`. Nothing committed in between is skipped (see Playground K for the retained-WAL side).",
      zh: "恢复：Kafka Connect 重新启动，连接器从每个复制槽的 `confirmed_flush_lsn` 继续。期间提交的内容一个都不会跳过（保留 WAL 的细节见 Playground K）。",
    }, (d) => { d.connect = "RUNNING" }, "warn")
  }

  r.push("Outbox Event Router", "async2", "otc-domain-outbox: pgoutput → io.debezium.transforms.outbox.EventRouter", ["wal", "debezium", "kafka"], {
    en: `Debezium decodes the outbox INSERT through slot \`dbz_outbox_slot\` (publication \`dbz_outbox_pub\`, INSERT only). The Outbox Event Router routes by \`aggregatetype\` to \`events.Registration\`, uses \`aggregateid\` as the key and copies the event id into the \`eventId\` header. murmur2(key) % 3 → partition ${REG_PARTITION}, offset ${OFFSET}. Then the slot confirms ${LSN_COMMIT}.`,
    zh: `Debezium 通过复制槽 \`dbz_outbox_slot\`（publication \`dbz_outbox_pub\`，只发布 INSERT）解码 outbox INSERT。Outbox Event Router 按 \`aggregatetype\` 路由到 \`events.Registration\`，用 \`aggregateid\` 作为 key，并把 event id 放进 \`eventId\` 头。murmur2(key) % 3 → 分区 ${REG_PARTITION}，offset ${OFFSET}。随后复制槽确认 ${LSN_COMMIT}。`,
  }, (d) => { d.kafka.reg.push({ partition: REG_PARTITION, offset: OFFSET, eventId: EVENT_ID }); d.pg.outboxSlot = LSN_COMMIT }, "ok")

  // ================= CDC branch: cache invalidation =================
  r.push("CDC: seats-only update", "cdc", "CdcCacheInvalidationConsumer#apply → ChangeEvent#invalidationRevision", ["wal", "cdcTopic", "cacheConsumer"], {
    en: "Branch: connector `otc-cache-cdc` (slot `dbz_cache_slot`) also captured the `group_events` UPDATE of `tryReserveSeat` and publishes it to `otc.public.group_events`. When the invalidation mode is CDC or BOTH (the lab default is OUTBOX_RELAY), `CdcCacheInvalidationConsumer#apply` sees `revision` unchanged (only `seats_taken`/`updated_at` moved) → `invalidationRevision` is empty → counted as irrelevant and acknowledged; the cache fence does not move. Seat counts are served by their own short (1 s) cache instead.",
    zh: "分支：连接器 `otc-cache-cdc`（复制槽 `dbz_cache_slot`）同样捕获了 `tryReserveSeat` 对 `group_events` 的 UPDATE，并发布到 `otc.public.group_events`。当失效模式为 CDC 或 BOTH 时（实验默认是 OUTBOX_RELAY），`CdcCacheInvalidationConsumer#apply` 发现 `revision` 没变（只有 `seats_taken`/`updated_at` 变了）→ `invalidationRevision` 为空 → 记为无关变更并确认；缓存栅栏（fence）不动。座位数由单独的短 TTL（1 秒）缓存提供。",
  }, (d) => { d.kafka.cdc.push({ op: "u", change: "seats_taken 15→16, revision 3→3" }); d.pg.cacheSlot = LSN_COMMIT; d.cache.outcome = "irrelevant (acknowledged)" })

  // ================= async 3: Kafka → notification-service =================
  r.push("onRecord · inbox tx", "async3", "RegistrationEventListener#onRecord → InboxEventProcessor#process", ["kafka", "notif", "inbox"], {
    en: `notification-service (group \`notification-service\`) receives P${REG_PARTITION} offset ${OFFSET}. \`EventParser#parse\` validates the envelope; \`InboxEventProcessor#process\` opens ONE transaction: \`INSERT inbox_events … ON CONFLICT DO NOTHING\` → 1 row; upsert \`registration_projection\` (v1) → 1 row; \`INSERT notification_intents\` (CONFIRMATION) → 1 row.`,
    zh: `notification-service（组 \`notification-service\`）收到 P${REG_PARTITION} 的 offset ${OFFSET}。\`EventParser#parse\` 校验事件信封；\`InboxEventProcessor#process\` 开启一个事务：\`INSERT inbox_events … ON CONFLICT DO NOTHING\` → 1 行；upsert \`registration_projection\`（v1）→ 1 行；\`INSERT notification_intents\`（CONFIRMATION）→ 1 行。`,
  }, (d) => { d.notif.txOpen = true; d.notif.pending = true })

  r.push("COMMIT (notification_db)", "async3", "InboxEventProcessor#process (TransactionTemplate commit)", ["inbox"], {
    en: "COMMIT in `notification_db`: the inbox row, the projection (CONFIRMED, v1) and the notification intent become visible together.",
    zh: "在 `notification_db` 中 COMMIT：inbox 行、projection（CONFIRMED，v1）和通知意图一起生效。",
  }, (d) => { d.notif.txOpen = false; d.notif.pending = false; d.notif.inbox = 1; d.notif.projection = "CONFIRMED v1"; d.notif.intents = 1 }, "ok")

  if (notifCrash) {
    r.push("crash before ack", "async3", "RegistrationEventListener#onRecord (faults.afterCommit, before acknowledge)", ["notif"], {
      en: `Failure: notification-service dies after the COMMIT but before \`acknowledge()\`. The effect is in the database; the group's committed offset is still ${OFFSET}.`,
      zh: `故障：notification-service 在 COMMIT 之后、\`acknowledge()\` 之前崩溃。业务效果已在数据库中；消费者组的已提交 offset 仍是 ${OFFSET}。`,
    }, (d) => { d.notif.down = true; d.nodes.notif = "down" }, "bad")
    r.push("redelivery → duplicate", "async3", "InboxEventProcessor#apply (inbox insert → 0 rows)", ["kafka", "notif", "inbox"], {
      en: `Recovery: the container restarts, the group reassigns the partition (after \`session.timeout.ms\` 10 s at most) and offset ${OFFSET} is delivered again. \`INSERT inbox_events\` returns 0 rows → duplicate → no effect statement runs; the transaction commits nothing (Playground J).`,
      zh: `恢复：容器重启，消费者组重新分配分区（最多等待 \`session.timeout.ms\` 10 秒），offset ${OFFSET} 再次投递。\`INSERT inbox_events\` 返回 0 行 → 重复 → 不执行任何业务语句；事务不改变任何数据（见 Playground J）。`,
    }, (d) => { d.notif.down = false; d.notif.duplicates = 1 }, "warn")
  }

  r.push("acknowledge()", "async3", "RegistrationEventListener#onRecord → Acknowledgment#acknowledge", ["notif", "kafka"], {
    en: `\`acknowledge()\` is the last statement: offset ${OFFSET + 1} is committed synchronously (MANUAL_IMMEDIATE), strictly after the database commit.`,
    zh: `\`acknowledge()\` 是最后一条语句：offset ${OFFSET + 1} 被同步提交（MANUAL_IMMEDIATE），严格在数据库提交之后。`,
  }, (d) => { d.kafka.regCommitted = OFFSET + 1 }, "ok")

  const injected = [streamCrash && "stream consumer crash", connectDown && "Kafka Connect outage", notifCrash && "notification-service crash"].filter(Boolean) as string[]
  const injectedZh = [streamCrash && "Stream 消费者崩溃", connectDown && "Kafka Connect 宕机", notifCrash && "notification-service 崩溃"].filter(Boolean) as string[]
  r.push("result", "summary", "—", [], {
    en: `End state${injected.length ? ` (with ${injected.join(", ")})` : ""}: 1 Redis admission, 1 CONFIRMED registration, seats_taken 16, 1 outbox row, 1 Kafka record, 1 inbox row, 1 notification intent. Synchronous: HTTP → Lua (DECR/SADD/XADD) → 202. Asynchronous: stream → PostgreSQL (at-least-once, made idempotent by \`ALREADY_ACTIVE\`), WAL → Debezium → Kafka (at-least-once), Kafka → inbox (idempotent by primary key). Each boundary acknowledges only after its durable effect.`,
    zh: `最终状态${injectedZh.length ? `（注入了：${injectedZh.join("、")}）` : ""}：1 次 Redis 准入，1 条 CONFIRMED 报名，seats_taken 16，1 条 outbox 行，1 条 Kafka 记录，1 行 inbox，1 个通知意图。同步部分：HTTP → Lua（DECR/SADD/XADD）→ 202。异步部分：Stream → PostgreSQL（至少一次，由 \`ALREADY_ACTIVE\` 保证幂等），WAL → Debezium → Kafka（至少一次），Kafka → inbox（由主键保证幂等）。每个边界都只在持久化效果之后才确认。`,
  }, (d) => { for (const n of ALL_NODES) if (d.nodes[n] !== "down") d.nodes[n] = "done" }, "ok")
  return r.frames
}

// ---------------------------------------------------------------------------------------------

const NODE_LABEL: Record<NodeId, { title: string; sub: string }> = {
  client: { title: "Client", sub: "browser / UI" },
  controller: { title: "GroupEventController", sub: "activity-service" },
  lua: { title: "Redis Lua", sub: "admit-group-event.lua" },
  stream: { title: "Redis Stream", sub: "groupevent:registrations" },
  streamConsumer: { title: "Stream consumer", sub: "GroupEventRegistrationConsumer" },
  pg: { title: "PostgreSQL", sub: "activity_db (one tx)" },
  wal: { title: "WAL + slots", sub: "dbz_outbox_slot / dbz_cache_slot" },
  debezium: { title: "Debezium", sub: "Kafka Connect" },
  kafka: { title: "Kafka", sub: "events.Registration" },
  notif: { title: "Listener", sub: "notification-service" },
  inbox: { title: "notification_db", sub: "inbox + effects" },
  cdcTopic: { title: "Kafka", sub: "otc.public.group_events" },
  cacheConsumer: { title: "Cache consumer", sub: "CdcCacheInvalidationConsumer" },
}

const ZONES: { id: Zone[]; title: L; nodes: NodeId[]; kind: string }[] = [
  { id: ["sync", "poll"], kind: "sync", title: { en: "Synchronous request — HTTP 202 returns right after XADD", zh: "同步请求——XADD 之后立即返回 HTTP 202" }, nodes: ["client", "controller", "lua"] },
  { id: ["async1"], kind: "async", title: { en: "Async 1 — Redis Stream → PostgreSQL (poller, about every 1 s)", zh: "异步 1——Redis Stream → PostgreSQL（轮询器，约每 1 秒）" }, nodes: ["stream", "streamConsumer", "pg"] },
  { id: ["async2"], kind: "async", title: { en: "Async 2 — WAL → Debezium → Kafka", zh: "异步 2——WAL → Debezium → Kafka" }, nodes: ["wal", "debezium", "kafka"] },
  { id: ["async3"], kind: "async", title: { en: "Async 3 — Kafka → notification-service", zh: "异步 3——Kafka → notification-service" }, nodes: ["notif", "inbox"] },
  { id: ["cdc"], kind: "branch", title: { en: "Branch — CDC cache invalidation (mode CDC or BOTH)", zh: "分支——CDC 缓存失效（模式 CDC 或 BOTH）" }, nodes: ["cdcTopic", "cacheConsumer"] },
]

function View({ frame }: { frame: SimFrame<LState> }) {
  const s = frame.state
  return (
    <div className="siml">
      <div className="siml-source"><span className="muted"><T v={{ en: "Source", zh: "源码位置" }} inline />:</span> <code>{s.source}</code></div>
      <div className="siml-zones">
        {ZONES.map((z) => (
          <section key={z.kind + z.nodes[0]} className={`siml-zone siml-${z.kind} ${z.id.includes(s.zone) ? "current" : ""}`}>
            <h5><T v={z.title} inline /></h5>
            <ol className="siml-nodes">
              {z.nodes.map((n) => (
                <li key={n} className={`siml-node st-${s.nodes[n]}`}>
                  <strong>{NODE_LABEL[n].title}</strong>
                  <span>{NODE_LABEL[n].sub}</span>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
      <div className="sim-grid">
        <div className="sim-panel">
          <h4>HTTP</h4>
          <div className="siml-kv"><span className="code">{s.http.request || "—"}</span></div>
          <div className="siml-kv">{s.http.status ? <strong className={s.http.status === 202 ? "info" : "ok"}>{s.http.status}</strong> : "—"} <span className="code">{s.http.body ?? ""}</span></div>
          <div className="siml-kv muted">UI: <T v={s.http.clientView} inline /></div>
        </div>
        <div className="sim-panel">
          <h4>Redis</h4>
          <table className="sim-table"><tbody>
            <tr><th>groupevent:{"{id}"}:seats</th><td>{s.redis.seats}</td></tr>
            <tr><th>:admitted</th><td>{s.redis.admitted ? "subject ∈ set" : "—"}</td></tr>
            <tr><th>stream</th><td className="code">{s.redis.stream.join(", ") || "—"}</td></tr>
            <tr><th>PEL</th><td>{s.redis.pel.length ? s.redis.pel.map((p) => `${p.consumer} ×${p.deliveries}`).join(", ") : "empty"}</td></tr>
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>PostgreSQL · activity_db</h4>
          <table className="sim-table"><tbody>
            <tr><th>event_registrations</th><td className={s.pg.registration === "CONFIRMED" ? "ok" : s.pg.txOpen ? "pending" : ""}>{s.pg.registration}</td></tr>
            <tr><th>seats_taken</th><td className={s.pg.txOpen ? "pending" : ""}>{s.pg.seatsTaken}</td></tr>
            <tr><th>registration_domain_outbox</th><td className={s.pg.txOpen ? "pending" : ""}>{s.pg.outbox}</td></tr>
            <tr><th>pg_current_wal_lsn</th><td className="code">{s.pg.walLsn}</td></tr>
            <tr><th>dbz_outbox_slot</th><td className="code">{s.pg.outboxSlot}</td></tr>
            <tr><th>dbz_cache_slot</th><td className="code">{s.pg.cacheSlot}</td></tr>
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>Kafka · Connect</h4>
          <table className="sim-table"><tbody>
            <tr><th>Kafka Connect</th><td className={s.connect === "RUNNING" ? "ok" : "bad"}>{s.connect}</td></tr>
            <tr><th>events.Registration</th><td>{s.kafka.reg.length ? s.kafka.reg.map((x) => `P${x.partition}@${x.offset}`).join(", ") : "—"}</td></tr>
            <tr><th><T v={{ en: "committed offset", zh: "已提交 offset" }} inline /></th><td>P{REG_PARTITION}: {s.kafka.regCommitted}</td></tr>
            <tr><th>otc.public.group_events</th><td>{s.kafka.cdc.length ? s.kafka.cdc.map((x) => `${x.op}: ${x.change}`).join("; ") : "—"}</td></tr>
          </tbody></table>
        </div>
        <div className="sim-panel">
          <h4>notification_db</h4>
          <table className="sim-table"><tbody>
            <tr><th>inbox_events</th><td className={s.notif.pending ? "pending" : ""}>{s.notif.pending ? "1 (uncommitted)" : s.notif.inbox}</td></tr>
            <tr><th>registration_projection</th><td>{s.notif.projection ?? "—"}</td></tr>
            <tr><th>notification_intents</th><td className={s.notif.pending ? "pending" : ""}>{s.notif.pending ? "1 (uncommitted)" : s.notif.intents}</td></tr>
            <tr><th><T v={{ en: "duplicates skipped", zh: "跳过的重复" }} inline /></th><td>{s.notif.duplicates}</td></tr>
          </tbody></table>
          <div className="siml-kv muted"><T v={{ en: "cache", zh: "缓存" }} inline />: fence {s.cache.fence}{s.cache.outcome ? ` · ${s.cache.outcome}` : ""}</div>
        </div>
      </div>
    </div>
  )
}

const onOff = (id: string, en: string, zh: string) => ({
  kind: "select" as const, id, label: { en, zh }, default: "off",
  options: [{ id: "off", label: { en: "off", zh: "关" } }, { id: "on", label: { en: "on", zh: "开" } }],
})

const sim: Simulation<LState> = {
  id: "l-end-to-end",
  letter: "L",
  category: "distributed",
  title: { en: "End-to-end registration: from HTTP 202 to the notification intent", zh: "端到端报名：从 HTTP 202 到通知意图" },
  description: {
    en: "Follow one registration through every component — controller, Redis Lua, Redis Stream, fulfillment transaction with the domain outbox, WAL, Debezium, Kafka, the notification inbox and the CDC cache branch — with the real class and method at every step. Toggle failures at three boundaries to see each recovery path.",
    zh: "跟随一次报名走过每个组件——控制器、Redis Lua、Redis Stream、包含领域 outbox 的履约事务、WAL、Debezium、Kafka、通知 inbox 以及 CDC 缓存分支——每一步都标出真实的类和方法。在三个边界上切换故障，看每条恢复路径。",
  },
  params: [
    onOff("streamCrash", "Stream consumer dies after commit, before XACK", "Stream 消费者在提交后、XACK 前崩溃"),
    onOff("connectDown", "Kafka Connect stopped for a while", "Kafka Connect 停止一段时间"),
    onOff("notifCrash", "notification-service dies after commit, before ack", "notification-service 在提交后、ack 前崩溃"),
  ],
  build: (p) => buildEndToEndFrames(p.streamCrash === "on", p.connectDown === "on", p.notifCrash === "on"),
  View,
  refs: ["s2.controller-join", "s2.service-join", "s2.admit-lua", "s2.poller", "s2.consumer-readnew", "s2.consumer-recover", "s2.consumer-resolve", "s2.fulfill-tx", "s2.outbox-recorder", "s2.outbox-writer", "s2.status-read", "s2.outbox-connector-slot", "s2.outbox-connector-router", "s2.cache-connector-slot", "s2.cdc-apply", "s2.change-revision", "s2.listener-onrecord", "s2.inbox-apply"],
  lessonIds: ["m03-trace-registration-request", "m06-sync-vs-async", "m13-crash-windows", "m12-cdc-cache-invalidation"],
  simplifications: {
    en: "One registration, one event, one replica pair; identifiers, stream entry id, LSNs and the Kafka offset are illustrative (the partition is computed with Kafka's real murmur2 for the shown key). The domain outbox is enabled only by the event-driven lab overlay (`ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED=true`; the application default is false), and the CDC cache branch runs only in invalidation mode CDC or BOTH (default OUTBOX_RELAY). Polling intervals, `min-idle` (30 s) and `session.timeout.ms` (10 s) are compressed into single steps. The UI's poll schedule, the Redis read cache (L1/L2) and error paths that end in a FAILED registration, compensation or a dead letter are not shown; Playgrounds B, C, H, I, J and K cover those pieces in detail. The order of the CDC branch and the notification consumer is arbitrary: they run in parallel.",
    zh: "只有一次报名、一个事件、一对副本；各种 id、stream 条目 id、LSN 和 Kafka offset 都是示意值（分区是用 Kafka 真实的 murmur2 对所示 key 计算的）。领域 outbox 只在事件驱动实验覆盖配置中开启（`ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED=true`；应用默认是 false），CDC 缓存分支只在失效模式为 CDC 或 BOTH 时运行（默认 OUTBOX_RELAY）。轮询间隔、`min-idle`（30 秒）和 `session.timeout.ms`（10 秒）都被压缩为单步。前端的轮询节奏、Redis 读缓存（L1/L2），以及以 FAILED 报名、补偿或死信结束的错误路径都没有展示；Playground B、C、H、I、J、K 分别详细讲解了这些部分。CDC 分支和通知消费者的先后顺序是任意的：它们并行运行。",
  },
}

export default sim
