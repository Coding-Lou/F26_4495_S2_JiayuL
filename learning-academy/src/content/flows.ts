import type { L } from "./schema"

/** Curated execution paths for the Source Code Explorer (left = steps, right = real code). */
export interface Flow { id: string; title: L; steps: { ref: string; label: L }[] }

const f = (id: string, en: string, zh: string, steps: [string, string, string][]): Flow => ({ id, title: { en, zh }, steps: steps.map(([ref, e, z]) => ({ ref, label: { en: e, zh: z } })) })

export const flows: Flow[] = [
  f("flow.registration-write", "Registration write path (join → admission → fulfillment)", "报名写路径（报名 → 准入 → 履约）", [
    ["dg.ctrl-join", "HTTP POST …/registrations reaches the controller", "HTTP POST …/registrations 到达 Controller"],
    ["core.reg-admit", "Service calls the admission script (lazy meta load, 503 on Redis failure)", "服务调用准入脚本（懒加载元数据，Redis 故障返回 503）"],
    ["core.seatstore-admit", "Java builds KEYS/ARGV and maps the result", "Java 组装 KEYS/ARGV 并映射结果"],
    ["core.admit-lua", "Atomic Lua admission (DECR + SADD + XADD)", "原子 Lua 准入（DECR + SADD + XADD）"],
    ["dg.consumer-poll", "Consumer loop: recover pending, then read new", "消费者循环：先恢复 pending，再读新消息"],
    ["dg.consumer-read-new", "XREADGROUP new entries", "XREADGROUP 读取新消息"],
    ["dg.consumer-handle", "Handle one entry", "处理单条消息"],
    ["core.fulfill", "Fulfill: insert + conditional update + outbox in one transaction", "履约：一个事务内插入 + 条件更新 + outbox"],
    ["core.repo-try-reserve", "PostgreSQL safeguard: conditional UPDATE", "PostgreSQL 保护：条件 UPDATE"],
    ["dg.ctrl-status", "Client polls the registration status", "客户端轮询报名状态"],
  ]),
  f("flow.consumer-recovery", "Stream recovery, dead letters and compensation", "Stream 恢复、死信与补偿", [
    ["dg.consumer-recover", "XPENDING + XCLAIM entries idle past the threshold", "XPENDING + XCLAIM 超过阈值的空闲消息"],
    ["dg.consumer-resolve", "Classify the outcome", "对结果分类"],
    ["dg.consumer-fail", "Permanent business rejection → FAILED + compensation", "永久业务拒绝 → FAILED + 补偿"],
    ["dg.record-failure", "Durable FAILED record (idempotent)", "持久化 FAILED 记录（幂等）"],
    ["dg.consumer-infra-failure", "Infrastructure failure → leave pending for retry", "基础设施故障 → 保留 pending 以便重试"],
    ["dg.consumer-dead-letter", "Max attempts → dead-letter stream", "超过最大次数 → 死信 Stream"],
  ]),
  f("flow.read-path", "Four-layer read path with single-flight and fencing", "带 single-flight 与栅栏的四层读路径", [
    ["dg.ctrl-get", "GET /api/group-events/{id}", "GET /api/group-events/{id}"],
    ["dg.qs-get", "Query service delegates to the detail cache", "查询服务委托给详情缓存"],
    ["dg.edc-get", "EventDetailCache entry point", "EventDetailCache 入口"],
    ["dg.edc-layers", "Request scope → L1 Caffeine → L2 Redis", "请求级 → L1 Caffeine → L2 Redis"],
    ["dg.sfl-execute", "Local single-flight: one leader per key", "本地 single-flight：每个 key 一个 leader"],
    ["dg.edc-dist-lock", "Distributed single-flight with SET NX PX", "用 SET NX PX 的分布式 single-flight"],
    ["dg.rrc-try-lock", "Acquire the rebuild lease", "获取重建租约"],
    ["dg.origin-bulkhead", "Origin bulkhead protects PostgreSQL", "回源舱壁保护 PostgreSQL"],
    ["dg.origin-load", "Load from PostgreSQL (authoritative)", "从 PostgreSQL 加载（权威数据）"],
    ["dg.lua-rc-populate", "Fenced populate in Redis", "在 Redis 中带栅栏回填"],
    ["dg.rrc-unlock", "Compare-and-delete unlock", "比较后删除解锁"],
  ]),
  f("flow.invalidation", "Write → invalidation outbox → fence → Pub/Sub → L1", "写入 → 失效 outbox → 栅栏 → Pub/Sub → L1", [
    ["dg.v4-triggers", "Trigger bumps revision and writes the invalidation outbox", "触发器递增 revision 并写入失效 outbox"],
    ["dg.relay-run-once", "Relay claims outbox rows", "Relay 领取 outbox 行"],
    ["dg.rrc-invalidate", "Advance the fence and delete L2", "推进栅栏并删除 L2"],
    ["dg.lua-rc-invalidate", "rc-invalidate.lua", "rc-invalidate.lua"],
    ["dg.rrc-publish", "Publish the invalidation", "发布失效消息"],
    ["dg.subscriber", "Every replica invalidates its L1", "每个副本失效自己的 L1"],
    ["dg.reconciler", "Anti-entropy sweep catches missed messages", "反熵扫描补上丢失的消息"],
  ]),
  f("flow.cdc", "CDC cache invalidation (Debezium → Kafka → activity-service)", "CDC 缓存失效（Debezium → Kafka → activity-service）", [
    ["dg.init-cdc", "Debezium role and grants", "Debezium 角色与授权"],
    ["dg.connector-cache", "Connector otc-cache-cdc", "连接器 otc-cache-cdc"],
    ["dg.cdc-on-record", "Kafka listener receives a change record", "Kafka 监听器收到变更记录"],
    ["dg.cdc-parse", "Parse the Debezium envelope", "解析 Debezium 信封"],
    ["dg.cdc-revision", "Decide whether the change needs invalidation", "判断变更是否需要失效"],
    ["dg.cdc-apply", "Apply the invalidation", "执行失效"],
    ["dg.cdc-error-handler", "Retries and dead-letter handling", "重试与死信处理"],
  ]),
  f("flow.outbox-inbox", "Domain outbox → Kafka → notification inbox", "领域 outbox → Kafka → 通知 inbox", [
    ["dg.outbox-record", "Record the domain event inside the business transaction", "在业务事务内记录领域事件"],
    ["dg.outbox-insert", "Insert the outbox row", "插入 outbox 行"],
    ["dg.v5-outbox", "registration_domain_outbox table", "registration_domain_outbox 表"],
    ["dg.connector-outbox", "Debezium Outbox Event Router", "Debezium Outbox Event Router"],
    ["dg.notif-listener", "notification-service Kafka listener", "notification-service Kafka 监听器"],
    ["dg.notif-parse", "Parse and validate the envelope", "解析并校验信封"],
    ["dg.inbox-process", "Inbox transaction", "Inbox 事务"],
    ["dg.inbox-sql", "ON CONFLICT DO NOTHING inbox insert and projection upsert", "ON CONFLICT DO NOTHING 插入 inbox 并更新投影"],
    ["dg.notif-error-handler", "Retry and dead-letter topic", "重试与死信 Topic"],
  ]),
]
