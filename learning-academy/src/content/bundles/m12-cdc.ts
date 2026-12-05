import type { ContentBundle } from "../schema"

/**
 * Module m12 — PostgreSQL WAL and Debezium CDC.
 * Evidence: deploy/event-driven (compose overlay, connectors, init-cdc.sql, alerts), activity-service cdc/*,
 * V5 migration, postgres-exporter queries, case studies 3 and 7, runbook, recorded runs E01, E08, E10, E15, E18.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m12-wal-lsn-logical-decoding
    {
      id: "m12-wal-lsn-logical-decoding",
      moduleId: "m12",
      order: 10,
      title: { en: "WAL, LSN and logical decoding", zh: "WAL、LSN 与逻辑解码" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m04-acid-mvcc-isolation", "m11-kafka-core-concepts"],
      goals: ["capstone", "l5", "mastery"],
      businessProblem: {
        en: "Every committed change to `group_events` (a new title, a cancelled event) should invalidate the read cache, and every committed registration transition should become a domain event — **without** the application sending a second message after its commit (that would be a dual write, m13). Is there something inside PostgreSQL that already records every committed change, in commit order, durably? Yes: the write-ahead log. This lesson explains what it is and how a program can read *row changes* out of it.",
        zh: "对 `group_events` 的每次已提交变更（新标题、活动取消）都应让读缓存失效；每次已提交的报名状态转换都应成为一个领域事件——**而且**应用不能在提交后再发第二条消息（那就是双写，见 m13）。PostgreSQL 内部是否已经有一个东西，按提交顺序、持久地记录了每一次已提交变更？有：预写日志（write-ahead log）。本课解释它是什么，以及程序如何从中读出*行级变更*。",
      },
      prerequisiteKnowledge: {
        en: "Transactions and commit (m04). Kafka offsets (m11) — you will compare them with LSNs.",
        zh: "事务与提交（m04）。Kafka offset（m11）——你会把它与 LSN 对比。",
      },
      solution: {
        en: "- **WAL (write-ahead log).** PostgreSQL writes every change to a sequential log *before* it changes the data files, and a commit is durable once its WAL record is flushed. Crash recovery replays the WAL.\n- **LSN (log sequence number).** A byte position in the WAL, shown as `0/5A8F3C0` or as a number. A captured Debezium record of this project carries `\"lsn\": 92865760` in its `source` block. Positions only grow.\n- **Physical replication** ships WAL *bytes* to a standby that replays them block by block: a whole-cluster copy, not readable as \"row X changed\".\n- **Logical decoding** turns WAL into a stream of *row changes* (insert/update/delete per table) through an **output plugin**. Both connectors here use `plugin.name: pgoutput`, the plugin built into PostgreSQL. It requires `wal_level=logical`, which the events overlay adds to the demo PostgreSQL with `-c wal_level=logical`.\n- **REPLICA IDENTITY** decides what the *old* row looks like in an UPDATE/DELETE record. With the default (primary key), an UPDATE record carries **no old row**, so a consumer cannot tell whether the cache-relevant `revision` changed or only `seats_taken` did. Migration V5 sets `ALTER TABLE group_events REPLICA IDENTITY FULL` so the old row is in the WAL. The cost was measured in E18: about +168 bytes of WAL per registration transaction.\n\nRule to remember: **logical decoding only ever sees committed changes, in commit order.** A rolled-back transaction produces nothing for Debezium (experiment E02 checks exactly that).",
        zh: "- **WAL（预写日志）。** PostgreSQL 在修改数据文件*之前*，先把每次变更写入一个顺序日志；当提交对应的 WAL 记录刷盘后，这次提交就是持久的。崩溃恢复就是重放 WAL。\n- **LSN（日志序列号）。** WAL 中的字节位置，显示为 `0/5A8F3C0` 或一个数字。本项目捕获的一条 Debezium 记录在其 `source` 块中带有 `\"lsn\": 92865760`。位置只会增长。\n- **物理复制（physical replication）** 把 WAL *字节*传给备库，由备库按数据块重放：这是整个集群的拷贝，读不出“X 行变了”。\n- **逻辑解码（logical decoding）** 通过**输出插件（output plugin）** 把 WAL 变成*行级变更*流（每张表的 insert/update/delete）。这里两个连接器都使用 `plugin.name: pgoutput`，即 PostgreSQL 内置的插件。它要求 `wal_level=logical`，events 叠加配置用 `-c wal_level=logical` 给演示用的 PostgreSQL 加上了这个参数。\n- **REPLICA IDENTITY** 决定 UPDATE/DELETE 记录中*旧行*长什么样。默认（主键）时，UPDATE 记录**不带旧行**，消费者无法判断与缓存相关的 `revision` 是否变化，还是只有 `seats_taken` 变了。V5 迁移执行 `ALTER TABLE group_events REPLICA IDENTITY FULL`，让旧行写入 WAL。E18 测得的代价：每个报名事务约多 168 字节 WAL。\n\n要记住的规则：**逻辑解码只会看到已提交的变更，并按提交顺序输出。** 回滚的事务对 Debezium 不产生任何东西（实验 E02 正是检查这一点）。",
      },
      solutionMermaid: `flowchart LR
  TX[COMMIT in activity_db] --> WAL[(WAL, LSN grows)]
  WAL -->|physical| SB[standby: byte-for-byte copy]
  WAL -->|logical decoding, pgoutput| RC[row changes: c / u / d with before and after]
  RC --> DBZ[Debezium connector]`,
      sourceRefs: [
        {
          ref: "m12.compose-postgres",
          note: {
            en: "The overlay only appends settings to the official image: `wal_level=logical`, `max_wal_senders=10`, `max_replication_slots=10`, and the safety cap `max_slot_wal_keep_size=2GB` with a long comment on what happens when it is reached.",
            zh: "叠加配置只是给官方镜像追加参数：`wal_level=logical`、`max_wal_senders=10`、`max_replication_slots=10`，以及安全上限 `max_slot_wal_keep_size=2GB`，并附有长注释说明达到上限时会发生什么。",
          },
        },
        {
          ref: "m12.v5-replica-identity",
          note: {
            en: "Why FULL: with the default replica identity an UPDATE record carries no old row, so a metadata change (revision moved) could not be told apart from a seat change. The comment names the cost and the experiment that measured it (E18).",
            zh: "为什么用 FULL：默认 replica identity 下 UPDATE 记录不带旧行，就无法区分元数据变更（revision 变了）与座位变更。注释写明了代价以及测量它的实验（E18）。",
          },
        },
        {
          ref: "m12.sample-update-revision",
          note: {
            en: "A real captured record: `before.revision` 1, `after.revision` 2, `source.lsn`, `source.txId`, `source.ts_ms` (commit time seen by the connector), `op: \"u\"`, and the Kafka partition and offset it landed on.",
            zh: "一条真实捕获的记录：`before.revision` 为 1，`after.revision` 为 2，`source.lsn`、`source.txId`、`source.ts_ms`（连接器看到的提交时间），`op: \"u\"`，以及它落在的 Kafka 分区和 offset。",
          },
        },
      ],
      recall: [
        { prompt: { en: "Why does the consumer need REPLICA IDENTITY FULL on `group_events`?", zh: "为什么消费者需要 `group_events` 设置 REPLICA IDENTITY FULL？" }, answer: { en: "To get the old row in UPDATE records, so it can compare `before.revision` with `after.revision` and skip changes where only `seats_taken`/`updated_at` moved.", zh: "为了在 UPDATE 记录中拿到旧行，从而比较 `before.revision` 与 `after.revision`，跳过只有 `seats_taken`/`updated_at` 变化的变更。" } },
        { prompt: { en: "Can logical decoding emit a change from a transaction that later rolls back?", zh: "逻辑解码会输出一个后来回滚的事务中的变更吗？" }, answer: { en: "No. Decoded changes are emitted only for committed transactions, in commit order. E02 verified that a rolled-back outbox row produced no Kafka record.", zh: "不会。只有已提交事务的变更才会被解码输出，并按提交顺序。E02 验证了回滚的 outbox 行不会产生 Kafka 记录。" } },
      ],
      quizIds: ["q.m12.wal-rollback-truefalse", "q.m12.replica-identity-predict"],
      summary: {
        keyPoints: [
          { en: "WAL = durable, ordered log of changes; LSN = position in it.", zh: "WAL = 持久、有序的变更日志；LSN = 其中的位置。" },
          { en: "Logical decoding (pgoutput) turns committed WAL into row changes; needs wal_level=logical.", zh: "逻辑解码（pgoutput）把已提交的 WAL 变成行级变更；需要 wal_level=logical。" },
          { en: "REPLICA IDENTITY FULL puts the old row into UPDATE records (cost: ~168 B WAL per registration, E18).", zh: "REPLICA IDENTITY FULL 把旧行放进 UPDATE 记录（代价：每笔报名约 168 B WAL，E18）。" },
        ],
        misconceptions: [
          { en: "\"CDC reads the table.\" — It reads the WAL; only the initial snapshot reads the table.", zh: "“CDC 读的是表。”——它读的是 WAL；只有初始快照才读表。" },
          { en: "\"An LSN is like a Kafka offset in one partition.\" — It is a byte position in one global WAL for the whole cluster.", zh: "“LSN 就像某个分区里的 Kafka offset。”——它是整个集群唯一 WAL 中的字节位置。" },
        ],
      },
      glossary: ["g.m12-wal", "g.m12-lsn", "g.m12-replica-identity"],
      playgrounds: ["k-debezium-outage"],
      experiments: ["E02", "E18"],
    },

    // ------------------------------------------------------------------ m12-slots-publications
    {
      id: "m12-slots-publications",
      moduleId: "m12",
      order: 20,
      title: { en: "Replication slots and publications", zh: "复制槽与 Publication" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m12-wal-lsn-logical-decoding"],
      goals: ["capstone", "l5", "mastery"],
      businessProblem: {
        en: "Debezium is stopped for an hour for maintenance. During that hour 3,000 registrations and 50 event edits commit. When Debezium starts again, it must continue **exactly where it stopped** — not lose the hour, not start from scratch. Where is \"where it stopped\" remembered, and what does PostgreSQL have to keep around until then? And which tables, which operations, which columns is the connector even allowed to see?",
        zh: "Debezium 因维护停机一小时。这期间提交了 3000 笔报名和 50 次活动编辑。Debezium 重新启动时，必须**恰好从停止的地方**继续——既不能丢掉这一小时，也不能从头开始。“停止的地方”记录在哪里？PostgreSQL 在那之前必须保留什么？连接器被允许看到哪些表、哪些操作、哪些列？",
      },
      prerequisiteKnowledge: {
        en: "WAL, LSN, logical decoding and REPLICA IDENTITY (previous lesson).",
        zh: "WAL、LSN、逻辑解码与 REPLICA IDENTITY（上一课）。",
      },
      naive: {
        explanation: {
          en: "Three naive set-ups: (a) one slot shared by both connectors \"to keep it simple\"; (b) no `max_slot_wal_keep_size` \"so we never lose data\"; (c) when a slot lags, drop and recreate it \"to free the disk\".",
          zh: "三种朴素的做法：(a) 两个连接器“为了简单”共用一个复制槽；(b) 不设 `max_slot_wal_keep_size`，“这样永远不丢数据”；(c) 复制槽落后时把它删掉重建，“释放磁盘”。",
        },
        code: {
          lang: "sql",
          generic: true,
          caption: { en: "Naive operations (do NOT run)", zh: "朴素的运维操作（不要执行）" },
          code: `-- NOT project code
-- "The slot is 5 GB behind, just reset it":
SELECT pg_drop_replication_slot('dbz_cache_slot');
-- the connector recreates a slot at the CURRENT LSN: every change in the gap is gone for Kafka
-- (or it re-snapshots, re-emitting everything as op = r)`,
        },
      },
      failure: {
        explanation: {
          en: "(a) A shared slot advances only as fast as the slower reader and couples two pipelines' failures. (b) Without a cap, a forgotten or stuck connector keeps WAL forever and fills the disk — the database stops accepting writes. (c) Dropping the slot throws away the connector's durable position: changes committed in the gap never reach Kafka, or the connector must take a new snapshot. The runbook's first rule forbids it.",
          zh: "(a) 共享的复制槽只能以较慢的读者的速度前进，并把两条管道的故障耦合在一起。(b) 没有上限时，被遗忘或卡住的连接器会让 WAL 永远保留，直到磁盘写满——数据库停止接受写入。(c) 删除复制槽就扔掉了连接器的持久位置：间隙中提交的变更永远到不了 Kafka，或者连接器必须重新做快照。runbook 的第一条规则就禁止这样做。",
        },
        playgroundId: "k-debezium-outage",
      },
      solution: {
        en: "**Publication = what may be decoded. Slot = where the reader is, and what WAL must be kept.**\n\n- **Publications** (created by `init-cdc.sql`, connectors have `publication.autocreate.mode: disabled`): `dbz_cache_pub` = `group_events` with `publish = 'insert, update, delete'` (no TRUNCATE); `dbz_outbox_pub` = `registration_domain_outbox` with `publish = 'insert'` only, so the retention cleanup's DELETEs never reach Debezium. A column list was impossible: with REPLICA IDENTITY FULL PostgreSQL requires all columns in a publication, so the cache connector drops private columns client-side with `column.include.list`, and the `debezium` role only has column-level `SELECT` on the six captured columns.\n- **Slots** `dbz_cache_slot` and `dbz_outbox_slot` — **one per connector**, `slot.drop.on.stop: false`. A slot has a `restart_lsn` (oldest WAL it still needs) and a `confirmed_flush_lsn` (what the reader has confirmed). PostgreSQL keeps every WAL segment after `restart_lsn`. The current code creates the slots **through the connectors on first start** (the comment in `init-cdc.sql` says so explicitly; the design doc's claim that `init-cdc.sql` creates them is outdated).\n- **Heartbeat.** An idle captured table never advances its slot, while other tables keep writing WAL. Each connector runs `heartbeat.action.query = SELECT pg_logical_emit_message(false, 'dbz-heartbeat', now()::text)` every 10 s, which writes a tiny WAL message so the slot can move; `message.prefix.exclude.list: .*` stops those messages from becoming Kafka records.\n- **Cap.** `max_slot_wal_keep_size=2GB`: past it, PostgreSQL **invalidates** the slot (`wal_status = 'lost'`): the disk is safe, but the position is gone and a re-snapshot is needed. It is a safety net, not a mechanism.\n- **Visibility.** `postgres-exporter` exports `pg_cdc_slot_active`, `lag_bytes = current LSN − confirmed_flush_lsn`, `retained_bytes = current LSN − restart_lsn`, `safe_wal_size_bytes`, and the `wal_status` label.",
        zh: "**Publication = 允许解码什么。复制槽（slot）= 读者读到哪里，以及必须保留哪些 WAL。**\n\n- **Publication**（由 `init-cdc.sql` 创建，连接器配置 `publication.autocreate.mode: disabled`）：`dbz_cache_pub` = `group_events`，`publish = 'insert, update, delete'`（不含 TRUNCATE）；`dbz_outbox_pub` = `registration_domain_outbox`，只有 `publish = 'insert'`，这样保留期清理的 DELETE 永远不会到达 Debezium。无法使用列清单：在 REPLICA IDENTITY FULL 下 PostgreSQL 要求 publication 包含所有列，所以缓存连接器用 `column.include.list` 在客户端丢弃隐私列，而 `debezium` 角色只对六个被捕获的列拥有列级 `SELECT` 权限。\n- **复制槽** `dbz_cache_slot` 与 `dbz_outbox_slot`——**每个连接器一个**，`slot.drop.on.stop: false`。复制槽有 `restart_lsn`（它仍需要的最旧 WAL）和 `confirmed_flush_lsn`（读者已确认的位置）。PostgreSQL 会保留 `restart_lsn` 之后的所有 WAL 段。当前代码**由连接器在首次启动时创建**复制槽（`init-cdc.sql` 的注释明确写了这一点；设计文档说由 `init-cdc.sql` 创建，这个说法已过时）。\n- **心跳。** 被捕获的表空闲时，它的复制槽永远不会前进，而其他表仍在写 WAL。每个连接器每 10 秒执行 `heartbeat.action.query = SELECT pg_logical_emit_message(false, 'dbz-heartbeat', now()::text)`，写一条极小的 WAL 消息让复制槽能前进；`message.prefix.exclude.list: .*` 阻止这些消息变成 Kafka 记录。\n- **上限。** `max_slot_wal_keep_size=2GB`：超过后 PostgreSQL 会**作废（invalidate）** 复制槽（`wal_status = 'lost'`）：磁盘安全了，但位置没了，需要重新快照。它是安全网，不是正常机制。\n- **可观测性。** `postgres-exporter` 导出 `pg_cdc_slot_active`、`lag_bytes = 当前 LSN − confirmed_flush_lsn`、`retained_bytes = 当前 LSN − restart_lsn`、`safe_wal_size_bytes`，以及 `wal_status` 标签。",
      },
      solutionMermaid: `flowchart LR
  subgraph PG[PostgreSQL activity_db]
    W[(WAL)]
    P1[dbz_cache_pub: group_events, insert/update/delete]
    P2[dbz_outbox_pub: registration_domain_outbox, insert]
    S1[dbz_cache_slot restart_lsn / confirmed_flush_lsn]
    S2[dbz_outbox_slot]
  end
  W --> S1 --> C1[otc-cache-cdc]
  W --> S2 --> C2[otc-domain-outbox]
  P1 -.filters.-> S1
  P2 -.filters.-> S2
  HB[heartbeat pg_logical_emit_message every 10 s] --> W`,
      sourceRefs: [
        {
          ref: "m12.init-cdc-publications",
          note: {
            en: "Section 2 sets REPLICA IDENTITY FULL only if it is not already FULL (the ALTER takes a lock). Section 3 explains why a column list is impossible. Section 4 creates `dbz_outbox_pub` with INSERT only — and skips politely when V5 has not run yet.",
            zh: "第 2 部分只在尚未设置时才把 REPLICA IDENTITY 设为 FULL（ALTER 会加锁）。第 3 部分解释为什么无法使用列清单。第 4 部分以只含 INSERT 的方式创建 `dbz_outbox_pub`——在 V5 尚未执行时会礼貌地跳过。",
          },
        },
        {
          ref: "m12.init-cdc-role",
          note: {
            en: "\"Replication slots … are NOT created here: each connector creates its own slot on first start.\" Also the honest security note: the REPLICATION attribute lets the role create any slot; acceptable only in the isolated lab. Column-level `GRANT SELECT` limits what even the snapshot can read.",
            zh: "“复制槽……不在这里创建：每个连接器在首次启动时创建自己的复制槽。”另外还有诚实的安全说明：REPLICATION 属性允许该角色创建任意复制槽；只有在隔离的实验环境中才可接受。列级 `GRANT SELECT` 限制了连快照都能读到的内容。",
          },
        },
        {
          ref: "m12.connector-cache",
          note: {
            en: "`slot.name`, `slot.drop.on.stop: false`, `publication.name`, `publication.autocreate.mode: disabled`, `column.include.list`, the heartbeat action query and `message.prefix.exclude.list`.",
            zh: "`slot.name`、`slot.drop.on.stop: false`、`publication.name`、`publication.autocreate.mode: disabled`、`column.include.list`、心跳 action query 以及 `message.prefix.exclude.list`。",
          },
        },
        {
          ref: "m12.slot-exporter",
          note: {
            en: "The exact SQL behind the slot metrics: `lag_bytes` uses `confirmed_flush_lsn`, `retained_bytes` uses `restart_lsn`, `safe_wal_size` is −1 when there is no cap. Slots are cluster-wide, so any database connection sees them.",
            zh: "复制槽指标背后的 SQL：`lag_bytes` 用 `confirmed_flush_lsn`，`retained_bytes` 用 `restart_lsn`，没有上限时 `safe_wal_size` 为 −1。复制槽是集群级的，任何数据库连接都能看到。",
          },
        },
        {
          ref: "m12.compose-postgres",
          note: {
            en: "The comment on `max_slot_wal_keep_size`: \"SAFETY NET, NOT A FEATURE\" — invalidation releases the disk but loses the position.",
            zh: "`max_slot_wal_keep_size` 上的注释：“SAFETY NET, NOT A FEATURE”——作废会释放磁盘，但会丢失位置。",
          },
        },
      ],
      testWalkthroughIds: [
        "preflight.test.js#streaming: the outbox slot is checked separately from the cache slot, and unreadable slot state is not 'streaming'",
        "preflight.test.js#streaming: a connector that says RUNNING while its replication slot is NOT active is caught, with the remedy",
      ],
      tradeoffs: [
        {
          option: { en: "One slot per connector (chosen)", zh: "每个连接器一个复制槽（本项目方案）" },
          pros: { en: "Pipelines fail and recover independently; per-slot lag is visible.", zh: "两条管道独立失败、独立恢复；每个复制槽的 lag 都可见。" },
          cons: { en: "Each slot retains WAL independently: two things that can fill the disk.", zh: "每个复制槽独立保留 WAL：有两个可能写满磁盘的东西。" },
        },
        {
          option: { en: "A WAL cap (max_slot_wal_keep_size = 2GB, chosen)", zh: "WAL 上限（max_slot_wal_keep_size = 2GB，本项目方案）" },
          pros: { en: "A runaway slot cannot take the database down.", zh: "失控的复制槽不会拖垮数据库。" },
          cons: { en: "Reaching it loses the position: a re-snapshot and a gap in Kafka.", zh: "达到上限会丢失位置：需要重新快照，Kafka 中会有空缺。" },
        },
        {
          option: { en: "Application-created publications (chosen) vs connector autocreate", zh: "由应用侧创建 Publication（本项目方案）vs 连接器自动创建" },
          pros: { en: "The connector role needs no table ownership; the publication's operations (INSERT only for the outbox) are explicit.", zh: "连接器角色不需要表的所有权；publication 的操作（outbox 只有 INSERT）是显式的。" },
          cons: { en: "One more script to run in the right order (after Flyway V5).", zh: "多一个需要按正确顺序执行的脚本（在 Flyway V5 之后）。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Connector stopped", zh: "连接器停止" }, whatHappens: { en: "The slot becomes inactive; `retained_bytes` and `lag_bytes` grow with all WAL written meanwhile (E08: 8242 B/s, peak 1188 KiB in 62 s).", zh: "复制槽变为非活动；`retained_bytes` 与 `lag_bytes` 随期间写入的所有 WAL 增长（E08：8242 B/s，62 秒峰值 1188 KiB）。" }, recovery: { en: "Restart the connector; it resumes from its stored offset and the slot releases WAL.", zh: "重启连接器；它从已存储的 offset 继续，复制槽释放 WAL。" } },
        { stage: { en: "Slot reaches the 2 GB cap", zh: "复制槽达到 2 GB 上限" }, whatHappens: { en: "`wal_status = 'lost'`; the connector cannot resume from it (not provoked in this lab).", zh: "`wal_status = 'lost'`；连接器无法从它继续（本实验未触发）。" }, recovery: { en: "A planned re-snapshot; for the cache this is safe (revisions are monotonic), for domain events the gap must be reconciled.", zh: "有计划地重新快照；对缓存是安全的（修订号单调），对领域事件则需要对账补齐空缺。" } },
        { stage: { en: "Idle captured table", zh: "被捕获的表空闲" }, whatHappens: { en: "Without the heartbeat query the slot would not advance while other tables write WAL.", zh: "没有心跳查询时，其他表写 WAL 而复制槽不前进。" }, recovery: { en: "`pg_logical_emit_message` every 10 s keeps the lag small.", zh: "每 10 秒执行一次 `pg_logical_emit_message` 让 lag 保持很小。" } },
      ],
      recall: [
        { prompt: { en: "What is the difference between `lag_bytes` and `retained_bytes` in the exporter?", zh: "exporter 中 `lag_bytes` 与 `retained_bytes` 有什么区别？" }, answer: { en: "`lag_bytes` = current LSN − `confirmed_flush_lsn` (what the reader has not confirmed). `retained_bytes` = current LSN − `restart_lsn` (WAL PostgreSQL must still keep for the slot).", zh: "`lag_bytes` = 当前 LSN − `confirmed_flush_lsn`（读者尚未确认的部分）。`retained_bytes` = 当前 LSN − `restart_lsn`（PostgreSQL 仍须为该槽保留的 WAL）。" } },
        { prompt: { en: "Why does `dbz_outbox_pub` publish INSERT only?", zh: "为什么 `dbz_outbox_pub` 只发布 INSERT？" }, answer: { en: "The outbox is append-only; the retention cleanup deletes old rows, and those deletes must never become events (the router would ignore them anyway).", zh: "outbox 是只追加的；保留期清理会删除旧行，这些删除绝不能变成事件（router 本来也会忽略它们）。" } },
        { prompt: { en: "Who creates the slots in the current code?", zh: "当前代码中由谁创建复制槽？" }, answer: { en: "Each connector on its first start (`slot.name`). `init-cdc.sql` creates the role, the replica identity and the publications, and never drops a slot.", zh: "每个连接器在首次启动时创建（`slot.name`）。`init-cdc.sql` 创建角色、replica identity 和 publication，并且从不删除复制槽。" } },
      ],
      quizIds: ["q.m12.slot-vs-publication", "q.m12.slot-drop", "q.m12.slot-interview"],
      interviewIds: ["q.m12.slot-interview"],
      spoken: {
        s30: "A publication says which tables and operations may be decoded; a replication slot is the reader's durable position in the WAL, and PostgreSQL keeps all WAL the slot hasn't confirmed. We have one slot per connector, a heartbeat so idle slots still advance, a two-gigabyte cap as a safety net, and slot lag and retained WAL exported to Prometheus.",
        s60: "Logical replication has two pieces. The publication filters: our cache publication covers group_events inserts, updates and deletes, and the outbox publication covers inserts only, so retention deletes never reach Debezium. The slot remembers the confirmed position and forces PostgreSQL to keep WAL until the reader confirms it — that's what lets Debezium resume after an outage without losing anything. The flip side is disk growth, so we cap retained WAL at two gigabytes, knowing that hitting the cap invalidates the slot. We export lag bytes and retained bytes per slot and alert on both. And the rule is never drop a slot to free space — you lose the position.",
        s120: "I'd explain it as filter versus bookmark. The publication is the filter: which tables and which operations are decoded. We create them ourselves with the connector's autocreate disabled. The cache publication is group_events with insert, update and delete; the outbox publication is insert-only because the outbox is append-only and its cleanup deletes must not become events. We couldn't use a column list because replica identity full requires all columns, so private columns are dropped in the connector and the role only has column-level select. The slot is the bookmark: restart LSN and confirmed flush LSN. PostgreSQL retains everything after the restart LSN, which is how a connector can be down for a minute and still deliver every change — we measured that, fifty-one of fifty-one events after a sixty-second outage, with about one megabyte of retained WAL. The risk is unbounded growth, so max slot WAL keep size is two gigabytes; beyond it the slot is invalidated and you need a re-snapshot, so it's a safety net. Two more details from running it: idle slots need a heartbeat action query that emits a logical message, and slots are created by the connectors on first start — one per connector, so the pipelines fail independently.",
      },
      summary: {
        keyPoints: [
          { en: "Publication filters tables/operations; slot stores the position and pins WAL.", zh: "Publication 过滤表/操作；复制槽保存位置并固定 WAL。" },
          { en: "One slot per connector; outbox publication is INSERT-only.", zh: "每个连接器一个复制槽；outbox publication 只含 INSERT。" },
          { en: "Heartbeat action query keeps idle slots moving.", zh: "心跳 action query 让空闲的复制槽保持前进。" },
          { en: "2 GB cap is a safety net: invalidation loses the position.", zh: "2 GB 上限是安全网：作废会丢失位置。" },
          { en: "Never drop a slot as a shortcut.", zh: "绝不把删除复制槽当作捷径。" },
        ],
        misconceptions: [
          { en: "\"A lagging slot can be reset safely.\" — The gap is lost or must be re-snapshotted.", zh: "“落后的复制槽可以安全重置。”——间隙会丢失或必须重新快照。" },
          { en: "\"No cap means no data loss.\" — It means a full disk can stop the database.", zh: "“不设上限就不会丢数据。”——它意味着磁盘写满可能让数据库停摆。" },
        ],
      },
      glossary: ["g.m12-replication-slot", "g.m12-publication", "g.m12-heartbeat"],
      playgrounds: ["k-debezium-outage"],
      experiments: ["E08"],
    },

    // ------------------------------------------------------------------ m12-debezium-kafka-connect
    {
      id: "m12-debezium-kafka-connect",
      moduleId: "m12",
      order: 30,
      title: { en: "Debezium on Kafka Connect: connectors, snapshots, envelopes, offsets", zh: "Kafka Connect 上的 Debezium：连接器、快照、信封与 offset" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m12-slots-publications", "m11-delivery-semantics"],
      goals: ["capstone", "l5", "mastery"],
      businessProblem: {
        en: "Something has to sit between the replication slot and Kafka: read decoded changes, turn them into JSON records, write them to the right topic with the right key, remember how far it got, and survive restarts. When it starts for the first time, the table already has rows that were never \"changed\" — those must be emitted too. And the consumer must be able to understand every shape of record it emits: create, update, delete, snapshot read and the tombstone after a delete.",
        zh: "复制槽与 Kafka 之间必须有个东西：读取解码后的变更，把它们转成 JSON 记录，用正确的 key 写到正确的 Topic，记住读到了哪里，并能扛住重启。它第一次启动时，表里已经有一些从未“变更”过的行——这些行也必须被输出。而消费者必须能理解它输出的每一种记录形状：创建、更新、删除、快照读取，以及删除之后的墓碑（tombstone）。",
      },
      prerequisiteKnowledge: {
        en: "Slots and publications (previous lesson); at-least-once delivery (m11).",
        zh: "复制槽与 Publication（上一课）；至少一次投递（m11）。",
      },
      naive: {
        explanation: {
          en: "A naive consumer assumes one record shape: `after.revision` always exists, numbers are JSON numbers, there is no `{schema, payload}` wrapper, and a null value cannot happen. The first delete (no `after`), the tombstone (null value) or a converter change (numbers as strings) crashes it — or, worse, makes it guess a revision.",
          zh: "朴素的消费者假设记录只有一种形状：`after.revision` 总是存在，数字总是 JSON 数字，没有 `{schema, payload}` 包装，也不会出现 null 值。第一条删除记录（没有 `after`）、墓碑（null 值）或转换器的改变（数字变成字符串）就会让它崩溃——更糟的是让它去猜一个修订号。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive parsing", zh: "朴素的解析" },
          code: `// NOT project code
JsonNode root = mapper.readTree(value);                 // NPE on a tombstone (value == null)
long revision = root.get("after").get("revision").asLong();   // NPE on a delete; 0 when it is a string
cache.invalidate(id, revision);                        // a guessed 0 could leave a stale entry readable`,
        },
      },
      failure: {
        explanation: {
          en: "A delete arrives with `after: null`: the naive code throws a `NullPointerException` on every redelivery and the partition stalls, or a lenient `asLong()` turns a missing value into 0 and invalidates to the wrong revision. Either way the cache rule (\"never leave a stale entry readable\") is broken by a parsing assumption.",
          zh: "一条 `after: null` 的删除记录到来：朴素代码在每次重新投递时都抛 `NullPointerException`，分区卡死；或者宽松的 `asLong()` 把缺失值变成 0，让缓存失效到错误的修订号。无论哪种，缓存规则（“绝不让过期条目可读”）都被一个解析假设破坏了。",
        },
      },
      solution: {
        en: "**Kafka Connect** is a separate JVM (`quay.io/debezium/connect:3.5.2.Final`) running in distributed mode as group `otc-connect`. It stores connector configs, source offsets and statuses in three compacted Kafka topics (`connect-configs`, `connect-offsets`, `connect-status`). A **connector** is a configuration; it runs as one or more **tasks** (`tasks.max: 1`). Its REST API (`127.0.0.1:8183`, loopback only) registers and controls connectors.\n\n**Debezium's PostgreSQL connector** streams from its slot:\n- `snapshot.mode: initial` — on the very first start it reads existing rows (records with `op: \"r\"` and `source.snapshot: \"true\"`), then switches to the WAL stream; `snapshot.locking.mode: none`.\n- **Envelope**: `before`, `after`, `source` (`ts_ms` = commit time seen by the connector, `lsn`, `txId`, `snapshot` …), `op` (`c`, `u`, `d`, `r`), `ts_ms` (connector time). JSON with schemas disabled. The cache topic's key is `{\"id\": <uuid>}`. With `tombstones.on.delete: true` a delete is followed by a record with a **null value** (Kafka's compaction marker).\n- **Offsets**: after writing to Kafka the connector stores its source offset (LSN) in `connect-offsets`, flushed every 5 s (`OFFSET_FLUSH_INTERVAL_MS`), and confirms the LSN to the slot. A restart resumes from the stored offset and may re-emit up to a few seconds of changes — **at-least-once**. A checked Connect restart logged \"A previous offset indicating a completed snapshot has been found … no snapshot will be executed\" and the topic end offsets were unchanged.\n- **Robustness settings**: `errors.max.retries: -1`, `retriable.restart.connector.wait.ms: 10000`, producer `acks=all` + idempotence.\n\n**The consumer's parser is a tolerant reader** (`DebeziumChangeParser`, pure, no I/O): accepts the bare envelope or a `{schema, payload}` wrapper, numbers as JSON numbers or strings, `snapshot` as boolean or string; a **null value is a tombstone**, but an **empty value is invalid**; a delete without `before.revision` is invalid (the deletion protocol needs it, and guessing could leave a stale entry readable); exception messages never contain the record body. `ChangeEvent#invalidationRevision` then decides: create/read/advanced update → new revision; update with unchanged revision → irrelevant; delete → old revision + 1.",
        zh: "**Kafka Connect** 是一个独立的 JVM（`quay.io/debezium/connect:3.5.2.Final`），以分布式模式运行，组名为 `otc-connect`。它把连接器配置、源 offset 和状态存放在三个压缩（compacted）的 Kafka Topic 里（`connect-configs`、`connect-offsets`、`connect-status`）。**连接器（connector）** 是一份配置；它以一个或多个**任务（task）** 运行（`tasks.max: 1`）。其 REST API（`127.0.0.1:8183`，仅本机回环）用于注册和控制连接器。\n\n**Debezium 的 PostgreSQL 连接器**从自己的复制槽流式读取：\n- `snapshot.mode: initial`——第一次启动时读取已有的行（`op: \"r\"`、`source.snapshot: \"true\"` 的记录），然后切换到 WAL 流；`snapshot.locking.mode: none`。\n- **信封（envelope）**：`before`、`after`、`source`（`ts_ms` = 连接器看到的提交时间、`lsn`、`txId`、`snapshot` …）、`op`（`c`、`u`、`d`、`r`）、`ts_ms`（连接器时间）。JSON，不带 schema。缓存 Topic 的 key 是 `{\"id\": <uuid>}`。由于 `tombstones.on.delete: true`，删除记录之后会跟一条 **value 为 null** 的记录（Kafka 的压缩标记）。\n- **Offset**：写入 Kafka 后，连接器把源 offset（LSN）存入 `connect-offsets`，每 5 秒刷新一次（`OFFSET_FLUSH_INTERVAL_MS`），并向复制槽确认 LSN。重启时从已存储的 offset 继续，可能重新发出最多几秒的变更——**至少一次**。一次专门验证的 Connect 重启日志显示 “A previous offset indicating a completed snapshot has been found … no snapshot will be executed”，Topic 末端 offset 保持不变。\n- **健壮性配置**：`errors.max.retries: -1`、`retriable.restart.connector.wait.ms: 10000`，生产者 `acks=all` + 幂等。\n\n**消费者的解析器是一个宽容读者（tolerant reader）**（`DebeziumChangeParser`，纯函数，无 I/O）：接受裸信封或 `{schema, payload}` 包装；数字可以是 JSON 数字或字符串；`snapshot` 可以是布尔或字符串；**null 值是墓碑**，但**空值是非法的**；没有 `before.revision` 的删除记录是非法的（删除协议需要它，猜测可能让过期条目可读）；异常消息从不包含记录正文。随后 `ChangeEvent#invalidationRevision` 决定：创建/快照读取/修订号前进的更新 → 新修订号；修订号不变的更新 → 无关；删除 → 旧修订号 + 1。",
      },
      solutionMermaid: `flowchart LR
  S[(dbz_cache_slot)] -->|pgoutput| T[Connect task 0 of otc-cache-cdc]
  T -->|JsonConverter, key = id| K[[otc.public.group_events]]
  T -->|every 5 s| O[[connect-offsets]]
  T -->|confirm LSN| S
  K --> P[DebeziumChangeParser]
  P -->|null value| TB[Tombstone]
  P -->|bad shape| INV[InvalidChangeRecordException -> DLT]
  P -->|ok| CE[ChangeEvent op, id, before/after revision, source.ts_ms]`,
      sourceRefs: [
        {
          ref: "m12.compose-connect",
          note: {
            en: "Distributed-mode settings: `GROUP_ID: otc-connect`, the three storage topics with replication factor 1, JSON converters without schemas, producer `acks: all` and idempotence, and `OFFSET_FLUSH_INTERVAL_MS: \"5000\"` with the comment that Debezium is at-least-once by design.",
            zh: "分布式模式配置：`GROUP_ID: otc-connect`、三个副本因子为 1 的存储 Topic、不带 schema 的 JSON 转换器、生产者 `acks: all` 与幂等，以及 `OFFSET_FLUSH_INTERVAL_MS: \"5000\"`，注释说明 Debezium 按设计就是至少一次。",
          },
        },
        {
          ref: "m12.connector-cache",
          note: {
            en: "`snapshot.mode: initial`, `snapshot.locking.mode: none`, `tombstones.on.delete: true`, `skipped.operations: t` (truncates ignored), `errors.max.retries: -1`, and the JSON key converter that produces `{\"id\": …}`.",
            zh: "`snapshot.mode: initial`、`snapshot.locking.mode: none`、`tombstones.on.delete: true`、`skipped.operations: t`（忽略 truncate）、`errors.max.retries: -1`，以及生成 `{\"id\": …}` 的 JSON key 转换器。",
          },
        },
        {
          ref: "m12.parser-parse",
          note: {
            en: "Follow the branches: wrapper unwrapping, unknown `op` → invalid, `row = op == DELETE ? before : after`, required revision per operation, `source.ts_ms` and `ts_ms` read leniently, `snapshot = op == READ || snapshotFlag(source)`.",
            zh: "沿着分支读：拆除包装、未知 `op` → 非法、`row = op == DELETE ? before : after`、按操作要求修订号、宽松读取 `source.ts_ms` 与 `ts_ms`、`snapshot = op == READ || snapshotFlag(source)`。",
          },
          io: {
            input: { en: "The record value as a JSON string (null = tombstone).", zh: "记录 value 的 JSON 字符串（null = 墓碑）。" },
            output: { en: "`ParsedRecord`: `Tombstone` or `ChangeEvent`.", zh: "`ParsedRecord`：`Tombstone` 或 `ChangeEvent`。" },
            failure: { en: "`InvalidChangeRecordException` (non-retryable → DLT); its message never includes the body.", zh: "`InvalidChangeRecordException`（不可重试 → DLT）；其消息从不包含记录正文。" },
          },
        },
        {
          ref: "m12.change-event-rule",
          note: {
            en: "The whole invalidation rule in one `switch`. Note the comment on a decreased revision: applied like an advance (the fence ignores lower values) rather than hidden as irrelevant.",
            zh: "整个失效规则就在一个 `switch` 里。注意关于修订号减小的注释：按前进处理（栅栏会忽略更小的值），而不是当作无关隐藏起来。",
          },
        },
        {
          ref: "m12.sample-update-seats",
          note: {
            en: "A real record where only `seats_taken` moved (0 → 1) and `revision` stayed 2 — the irrelevant case every registration produces (E18: 100 registrations → 100 records, all irrelevant).",
            zh: "一条真实记录：只有 `seats_taken` 变化（0 → 1），`revision` 保持为 2——每笔报名都会产生的无关情况（E18：100 笔报名 → 100 条记录，全部无关）。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m12.parser-same-revision",
        "DebeziumChangeParserTests#aDeleteInvalidatesToTheOldRevisionPlusOne",
        "DebeziumChangeParserTests#aNullValueIsATombstone",
        "DebeziumChangeParserTests#anEmptyValueIsInvalidNotATombstone",
        "DebeziumChangeParserTests#theSchemaPayloadWrapperIsTolerated",
        "DebeziumChangeParserTests#theExceptionNeverCarriesTheRecordBody",
      ],
      tradeoffs: [
        {
          option: { en: "Debezium on Kafka Connect (chosen)", zh: "Kafka Connect 上的 Debezium（本项目方案）" },
          pros: { en: "Mature WAL reader, snapshots, offsets, outbox router; no application code to publish.", zh: "成熟的 WAL 读取器、快照、offset、outbox router；不需要应用代码来发布。" },
          cons: { en: "A second JVM, a REST API to protect, connector state that can say RUNNING while not streaming (m12 incident).", zh: "多一个 JVM、一个需要保护的 REST API，连接器状态可能显示 RUNNING 却没在流式读取（见 m12 事故）。" },
        },
        {
          option: { en: "Polling relay (existing OUTBOX_RELAY mode)", zh: "轮询中继（现有的 OUTBOX_RELAY 模式）" },
          pros: { en: "Verified, simple, no new infrastructure.", zh: "已验证、简单、无新基础设施。" },
          cons: { en: "11.75 table scans per second measured in E15; latency floor tied to the 200 ms poll.", zh: "E15 测得每秒 11.75 次表扫描；延迟下限与 200 ms 轮询绑定。" },
        },
        {
          option: { en: "Tolerant parser (chosen) vs strict schema", zh: "宽容解析器（本项目方案）vs 严格 schema" },
          pros: { en: "Survives converter differences and the schema wrapper.", zh: "能扛住转换器差异和 schema 包装。" },
          cons: { en: "Must still be strict where guessing is dangerous (delete without old revision → DLT).", zh: "在猜测有危险的地方仍须严格（没有旧修订号的删除 → DLT）。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Connect restarts after writing records but before the 5 s offset flush", zh: "Connect 在写完记录、尚未进行 5 秒 offset 刷新时重启" }, whatHappens: { en: "Those records are emitted again.", zh: "这些记录会被再次输出。" }, recovery: { en: "Consumers are idempotent: the fence never decreases; the inbox rejects duplicate event ids.", zh: "消费者是幂等的：栅栏永不降低；inbox 拒绝重复的事件 id。" } },
        { stage: { en: "Record cannot be parsed", zh: "记录无法解析" }, whatHappens: { en: "`InvalidChangeRecordException`, not retried, published to `otc.public.group_events.DLT`, offset committed after the DLT ack.", zh: "抛出 `InvalidChangeRecordException`，不重试，发布到 `otc.public.group_events.DLT`，DLT 确认后提交 offset。" }, recovery: { en: "Human decision; records behind it continue (tested).", zh: "由人决定；后面的记录继续处理（已测试）。" } },
        { stage: { en: "First start of a connector", zh: "连接器首次启动" }, whatHappens: { en: "Initial snapshot emits every existing row as `op = r`.", zh: "初始快照把每个已有的行作为 `op = r` 输出。" }, recovery: { en: "The cache treats `r` like a create (invalidate to the current revision) — harmless.", zh: "缓存把 `r` 当作创建处理（失效到当前修订号）——无害。" } },
      ],
      recall: [
        { prompt: { en: "Where does Kafka Connect remember a source connector's position, and how often?", zh: "Kafka Connect 把源连接器的位置记在哪里？多久记一次？" }, answer: { en: "In the compacted `connect-offsets` topic, flushed every 5 s in this lab (`OFFSET_FLUSH_INTERVAL_MS`); the slot's confirmed LSN follows.", zh: "在压缩的 `connect-offsets` Topic 中，本实验每 5 秒刷新一次（`OFFSET_FLUSH_INTERVAL_MS`）；复制槽的已确认 LSN 随之前进。" } },
        { prompt: { en: "Tombstone vs empty value: how does the parser treat each?", zh: "墓碑与空值：解析器分别如何处理？" }, answer: { en: "A null value is a `Tombstone` (counted and ignored). An empty byte array is not valid JSON: `InvalidChangeRecordException` → DLT.", zh: "null 值是 `Tombstone`（计数后忽略）。空字节数组不是合法 JSON：`InvalidChangeRecordException` → DLT。" } },
        { prompt: { en: "What revision does a delete invalidate to, and why?", zh: "删除记录会失效到哪个修订号？为什么？" }, answer: { en: "`before.revision + 1`: it removes the entry and makes any in-flight rebuild of the old revision be rejected by the fence, without the fence ever going down.", zh: "`before.revision + 1`：它删除条目，并让正在进行的旧修订号重建被栅栏拒绝，而栅栏从不降低。" } },
      ],
      quizIds: ["q.m12.dbz-order", "q.m12.dbz-op-predict", "q.m12.dbz-interview"],
      interviewIds: ["q.m12.dbz-interview"],
      spoken: {
        s30: "Debezium runs inside Kafka Connect. It reads row changes from our replication slot, writes each one to Kafka as a JSON envelope with before, after, op and source, and stores its position in a connect-offsets topic every five seconds. So it's at-least-once, and our consumer parses every shape defensively — tombstones, deletes, snapshot reads.",
        s60: "Kafka Connect is a separate worker cluster — one worker here, in group otc-connect — that stores configs, offsets and status in Kafka topics. Our Postgres connector takes an initial snapshot, emitting existing rows as op r, then streams from its slot. Each record has before and after images, the op code, and source metadata like the commit timestamp and LSN. Offsets are flushed every five seconds, so a restart can re-emit a few seconds of changes — at-least-once. On the consumer side, the parser is a tolerant reader: it accepts a schema-payload wrapper, numbers as strings, treats a null value as a tombstone, but rejects things it can't safely interpret, like a delete without the old revision, and sends them to the dead-letter topic.",
        s120: "Three layers. Connect is the runtime: a distributed worker group that keeps connector configs, source offsets and statuses in compacted topics, and exposes a REST API we keep on loopback because it can change connector configs. The connector is the configuration: pgoutput, our slot and publication, snapshot mode initial, tombstones on delete, JSON without schemas, and errors max retries minus one so it keeps retrying. And the task does the work: snapshot first, then stream from the slot, write to Kafka, flush offsets every five seconds and confirm the LSN to the slot. That flush interval is why it's at-least-once — after a restart a few seconds are replayed — and we verified a restart resumes from the stored offset without a new snapshot. The record is the Debezium envelope: before, after, op, source with ts_ms and lsn. On our side, DebeziumChangeParser is pure and tolerant where variation is harmless — schema wrapper, string numbers, snapshot flags — and strict where guessing is dangerous: an empty value or a delete without the old revision goes to the DLT, and error messages never include the body. Then a single switch maps the record to the revision to invalidate, or to irrelevant when only seats changed.",
      },
      summary: {
        keyPoints: [
          { en: "Connect = runtime (configs, offsets, status in Kafka); connector = config; task = worker.", zh: "Connect = 运行时（配置、offset、状态存在 Kafka）；连接器 = 配置；任务 = 干活的。" },
          { en: "Initial snapshot emits `op = r`, then the WAL stream.", zh: "初始快照输出 `op = r`，之后是 WAL 流。" },
          { en: "Envelope: before, after, op, source (ts_ms, lsn), ts_ms; null value = tombstone.", zh: "信封：before、after、op、source（ts_ms、lsn）、ts_ms；null 值 = 墓碑。" },
          { en: "Offsets flushed every 5 s → at-least-once.", zh: "offset 每 5 秒刷新 → 至少一次。" },
          { en: "Tolerant parser, strict where guessing is unsafe.", zh: "宽容的解析器，在猜测不安全处严格。" },
        ],
        misconceptions: [
          { en: "\"Debezium is exactly-once.\" — Not in this configuration; restarts replay.", zh: "“Debezium 是 exactly-once 的。”——在此配置下不是；重启会重放。" },
          { en: "\"A tombstone is a delete event.\" — The delete is the `op = d` record; the tombstone is the null-valued record after it.", zh: "“墓碑就是删除事件。”——删除是 `op = d` 的记录；墓碑是紧随其后、value 为 null 的记录。" },
        ],
      },
      glossary: ["g.m12-kafka-connect", "g.m12-snapshot", "g.m12-tombstone"],
      playgrounds: ["k-debezium-outage", "l-end-to-end"],
      experiments: ["E01", "E08"],
    },

    // ------------------------------------------------------------------ m12-cdc-cache-invalidation
    {
      id: "m12-cdc-cache-invalidation",
      moduleId: "m12",
      order: 40,
      title: { en: "Tracing a change: PostgreSQL → Debezium → Kafka → CdcCacheInvalidationConsumer", zh: "追踪一次变更：PostgreSQL → Debezium → Kafka → CdcCacheInvalidationConsumer" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m12-debezium-kafka-connect", "m10-version-fence", "m11-consumer-groups-rebalance"],
      goals: ["capstone", "l5", "mastery"],
      businessProblem: {
        en: "An administrator renames an event while 500 people are reading its detail page from the multi-layer cache. Within a bounded time, no replica may keep serving the old title, and a reader that loaded the old row just before the rename must not be able to write it back into the cache afterwards. The existing design invalidates through a relay that polls `cache_invalidation_outbox` every 200 ms. CDC is offered as an alternative mode. How does one committed UPDATE travel all the way to every replica's Caffeine — and what happens when Redis is down in the middle?",
        zh: "管理员在 500 人通过多级缓存阅读活动详情页时修改了活动名称。在有界的时间内，任何副本都不能继续返回旧标题；而一个恰好在改名前加载了旧行的读者，之后也不能把它写回缓存。现有设计通过每 200 ms 轮询一次 `cache_invalidation_outbox` 的中继来失效。CDC 是作为另一种可选模式提供的。一次已提交的 UPDATE 如何一路传到每个副本的 Caffeine？如果中途 Redis 宕机又会怎样？",
      },
      prerequisiteKnowledge: {
        en: "The version fence (`rc-invalidate.lua`, `rc-populate.lua`) and Pub/Sub invalidation from m10; the Debezium envelope (previous lesson); consumer groups (m11).",
        zh: "m10 中的版本栅栏（`rc-invalidate.lua`、`rc-populate.lua`）与 Pub/Sub 失效；Debezium 信封（上一课）；消费者组（m11）。",
      },
      naive: {
        explanation: {
          en: "A naive CDC consumer deletes the L2 key for every change record and acknowledges, ignoring revisions. It invalidates on every seat change (one per registration), cannot stop a stale rebuild that writes after the delete, and if Redis is down it either crashes the partition or acknowledges without invalidating.",
          zh: "朴素的 CDC 消费者对每条变更记录都删除 L2 key 并 ack，忽略修订号。它会在每次座位变化时失效（每笔报名一次），无法阻止在删除之后写入的过期重建；Redis 宕机时，它要么卡死分区，要么在没有失效的情况下 ack。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive CDC invalidation", zh: "朴素的 CDC 失效" },
          code: `// NOT project code
void onRecord(ConsumerRecord<byte[], byte[]> r, Acknowledgment ack) {
    try {
        redis.delete("event:" + idOf(r));   // no revision, no fence: a stale rebuild can write right after
    } catch (RedisConnectionFailureException e) {
        log.warn("redis down, skipping");   // offset committed, invalidation lost forever
    }
    ack.acknowledge();
}`,
        },
      },
      failure: {
        explanation: {
          en: "Reader A loads revision 1 from PostgreSQL and pauses. The rename commits revision 2; the naive consumer deletes the key. Reader A resumes and writes revision 1 into Redis — the cache now serves the old title until the TTL (about 180 s for L2). With the Redis-down branch, the invalidation is acknowledged and gone, and nothing will ever retry it. Delete-on-invalidate cannot fix a write that happens *after* the delete (case study 4).",
          zh: "读者 A 从 PostgreSQL 加载修订号 1 后暂停。改名提交了修订号 2；朴素消费者删除了 key。读者 A 恢复后把修订号 1 写入 Redis——缓存现在返回旧标题，直到 TTL 过期（L2 约 180 秒）。在 Redis 宕机的分支里，失效被 ack 后就消失了，永远不会被重试。“失效即删除”无法修复发生在删除*之后*的写入（案例研究 4）。",
        },
        playgroundId: "l-end-to-end",
      },
      solution: {
        en: "**The full trace (CDC or BOTH mode):**\n\n1. `UPDATE group_events SET title = …` — a BEFORE trigger advances `revision` 1 → 2 (seat changes do not advance it).\n2. Commit → WAL. With REPLICA IDENTITY FULL the record contains the old row.\n3. `pgoutput` decodes it through `dbz_cache_slot`, filtered by `dbz_cache_pub`.\n4. Debezium `otc-cache-cdc` writes `{op: \"u\", before.revision: 1, after.revision: 2, source.ts_ms}` to `otc.public.group_events`, key `{\"id\": <event>}` → one partition.\n5. One replica of group `cache-invalidation` receives it (`CdcCacheInvalidationConsumer#onRecord`).\n6. `handle` → `DebeziumChangeParser.parse` → `ChangeEvent.invalidationRevision()` = 2.\n7. `apply`: **this JVM's L1 first** (`l1.invalidate(id, 2)` — the change is committed and Redis may be down), then **`l2.invalidate(id, 2)`** (`rc-invalidate.lua`: raise the fence to 2, delete an older L2 entry; never lowers a fence → duplicates and reordering are harmless), then **`l2.publish`** on Pub/Sub with the commit time so every replica clears its L1. The publish is repeated even on `NOOP`, because a retry after a failed publish must still reach the other replicas.\n8. `acknowledgment.acknowledge()` — only after all of that.\n\nReader A's stale population of revision 1 is now rejected by the fence (`STALE_VERSION`) — E10 measured commit-to-fence 135 ms and 47 ms with revision 1 never visible in L1 or L2.\n\n**Failure handling**: Redis unavailable → L1 is still cleared, the record throws, the error handler retries **forever** without committing, and the **partition stalls on purpose** (skipping would leave stale data). The health indicator reports `RETRYING` but status stays **UP** (information only, never makes the app unready). Unparsable records → DLT.\n\n**Modes** (`activity.read-cache.invalidation.mode`): `OUTBOX_RELAY` (default — no Kafka client is created at all, `CdcModeCondition`), `CDC` (the relay only trims its table), `BOTH` (for migration; duplicates harmless, tested). The Pub/Sub subscriber and the L1 reconciler run in every mode.\n\n**What not to claim**: E15 compared relay and CDC latency and was **INCONCLUSIVE** (p50 110 vs 115 ms, 95 % CI −2.2 to +17.3 ms). What CDC measurably changed was work: outbox scans fell from 11.75/s to 0.1/s. And each registration produces one CDC record that is dropped as irrelevant (E18).",
        zh: "**完整链路（CDC 或 BOTH 模式）：**\n\n1. `UPDATE group_events SET title = …`——BEFORE 触发器把 `revision` 从 1 推进到 2（座位变化不会推进它）。\n2. 提交 → WAL。由于 REPLICA IDENTITY FULL，记录中包含旧行。\n3. `pgoutput` 通过 `dbz_cache_slot` 解码，经 `dbz_cache_pub` 过滤。\n4. Debezium `otc-cache-cdc` 把 `{op: \"u\", before.revision: 1, after.revision: 2, source.ts_ms}` 写入 `otc.public.group_events`，key 为 `{\"id\": <活动>}` → 一个分区。\n5. `cache-invalidation` 组中的一个副本收到它（`CdcCacheInvalidationConsumer#onRecord`）。\n6. `handle` → `DebeziumChangeParser.parse` → `ChangeEvent.invalidationRevision()` = 2。\n7. `apply`：**先清本 JVM 的 L1**（`l1.invalidate(id, 2)`——变更已提交，而 Redis 可能宕机），再 **`l2.invalidate(id, 2)`**（`rc-invalidate.lua`：把栅栏抬到 2，删除更旧的 L2 条目；从不降低栅栏 → 重复和乱序都无害），最后用 **`l2.publish`** 在 Pub/Sub 上发布（带提交时间），让每个副本清除自己的 L1。即使结果是 `NOOP` 也会重复发布，因为发布失败后的重试仍必须到达其他副本。\n8. `acknowledgment.acknowledge()`——只在以上全部完成之后。\n\n读者 A 对修订号 1 的过期回填现在会被栅栏拒绝（`STALE_VERSION`）——E10 测得提交到栅栏 135 ms 和 47 ms，修订号 1 从未在 L1 或 L2 中出现。\n\n**故障处理**：Redis 不可用 → 依然清除 L1，记录抛异常，错误处理器**无限**重试且不提交，**分区被故意卡住**（跳过会留下过期数据）。健康指示器报告 `RETRYING`，但状态保持 **UP**（仅供参考，绝不让应用变成未就绪）。无法解析的记录 → DLT。\n\n**模式**（`activity.read-cache.invalidation.mode`）：`OUTBOX_RELAY`（默认——根本不会创建 Kafka 客户端，见 `CdcModeCondition`）、`CDC`（中继只负责裁剪自己的表）、`BOTH`（用于迁移；重复无害，已测试）。Pub/Sub 订阅者与 L1 对账器在每种模式下都运行。\n\n**不要声称的东西**：E15 比较了中继与 CDC 的延迟，结论是 **INCONCLUSIVE**（p50 110 ms 对 115 ms，95 % 置信区间 −2.2 到 +17.3 ms）。CDC 可测量的改变在于工作量：outbox 扫描从每秒 11.75 次降到 0.1 次。并且每笔报名都会产生一条被当作无关丢弃的 CDC 记录（E18）。",
      },
      solutionMermaid: `sequenceDiagram
  autonumber
  participant W as Admin UPDATE
  participant PG as group_events (trigger: revision 1->2)
  participant D as Debezium otc-cache-cdc
  participant K as otc.public.group_events
  participant C as CdcCacheInvalidationConsumer (one replica)
  participant R as Redis fence + L2 + Pub/Sub
  participant O as other replica L1
  W->>PG: COMMIT
  PG-->>D: WAL via dbz_cache_slot (old row included)
  D->>K: op=u, before.revision 1, after.revision 2
  K->>C: poll
  C->>C: parse, invalidationRevision = 2
  C->>C: clear local L1
  C->>R: rc-invalidate.lua (fence 2, delete L2)
  C->>R: publish revision 2 + source.ts_ms
  R-->>O: clear L1
  C->>K: acknowledge (only now)`,
      sourceRefs: [
        {
          ref: "m12.cdc-apply",
          note: {
            en: "The order is the design: `l1.invalidate` first, then `l2.invalidate` (a Redis outage throws here, counted as stage `redis`), then `l2.publish` (stage `publish`). `revision.isEmpty()` → counted `irrelevant` and returned without touching anything. Latency metrics are measured from `source.ts_ms`, the database commit time.",
            zh: "顺序就是设计：先 `l1.invalidate`，再 `l2.invalidate`（Redis 故障在这里抛出，计为 `redis` 阶段），最后 `l2.publish`（`publish` 阶段）。`revision.isEmpty()` → 计为 `irrelevant` 并直接返回，什么都不碰。延迟指标从 `source.ts_ms`（数据库提交时间）开始计量。",
          },
          io: {
            input: { en: "A parsed `ChangeEvent` and the local receive time.", zh: "解析后的 `ChangeEvent` 以及本地接收时间。" },
            sideEffects: { en: "Local L1 invalidated; Redis fence raised and L2 entry deleted; one Pub/Sub message.", zh: "本地 L1 失效；Redis 栅栏抬高、L2 条目删除；一条 Pub/Sub 消息。" },
            failure: { en: "`CacheRedisUnavailableException` propagates → no ack → retried forever.", zh: "`CacheRedisUnavailableException` 向上传播 → 不 ack → 无限重试。" },
          },
        },
        {
          ref: "m12.cdc-consumer-doc",
          note: {
            en: "\"One record, one outcome\" and the offset rule: committed only after the invalidation succeeded; while Redis is unavailable the partition stalls on purpose.",
            zh: "“一条记录，一个结果”以及 offset 规则：只在失效成功后提交；Redis 不可用时故意卡住分区。",
          },
        },
        {
          ref: "m12.cdc-mode-condition",
          note: {
            en: "No CDC bean, and no Kafka client, unless the cache is enabled and the mode is CDC or BOTH. The default deployment has no Kafka dependency at all.",
            zh: "除非缓存已启用且模式为 CDC 或 BOTH，否则不会有 CDC bean，也不会有 Kafka 客户端。默认部署完全不依赖 Kafka。",
          },
        },
        {
          ref: "m12.cdc-app-yaml",
          note: {
            en: "Topic, group, DLT topic, `auto-offset-reset: earliest` (a new group replays the retained topic once — harmless because every record is idempotent), bounded retry for unexpected errors (5 attempts) and the never-ending Redis outage backoff.",
            zh: "Topic、组、DLT Topic、`auto-offset-reset: earliest`（新组会把保留的 Topic 重放一遍——因为每条记录都幂等，所以无害）、针对未知错误的有限重试（5 次），以及永不停止的 Redis 故障退避。",
          },
        },
        {
          ref: "m12.cdc-health",
          note: {
            en: "`state` is STOPPED, RETRYING or RUNNING, but the status is always UP: a CDC problem must not make the application unready (ADR-8).",
            zh: "`state` 为 STOPPED、RETRYING 或 RUNNING，但状态始终为 UP：CDC 的问题不能让应用变成未就绪（ADR-8）。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m12.cdc-redis-down",
        "wt.m12.both-mode",
        "CdcKafkaConsumerTests#aMetadataChangeRecordRaisesTheFenceAndClearsL2AndL1AndIsCommittedAfterwards",
        "CdcApplyTests#aDuplicateIsANoopThatIsStillPublishedSoARetryAfterAFailedPublishReachesTheReplicas",
        "CdcApplyTests#theDeletionProtocolInvalidatesToOneAboveTheOldRevisionAndRejectsAStaleRebuild",
        "InvalidationModeConfigurationTests#theDefaultModeIsTheOutboxRelayAndCreatesNoCdcBean",
      ],
      tradeoffs: [
        {
          option: { en: "Stall the partition while Redis is down (chosen)", zh: "Redis 宕机时卡住分区（本项目方案）" },
          pros: { en: "No invalidation is ever skipped; order is kept; recovery is automatic.", zh: "绝不跳过任何失效；保持顺序；自动恢复。" },
          cons: { en: "Invalidations queue up behind the outage; staleness is bounded by the L1/L2 TTLs meanwhile.", zh: "失效在故障之后排队；期间的陈旧程度由 L1/L2 TTL 兜底。" },
        },
        {
          option: { en: "CDC mode vs the polling relay", zh: "CDC 模式 vs 轮询中继" },
          pros: { en: "No polling (scans 11.75/s → 0.1/s, E15).", zh: "无需轮询（扫描从 11.75/s 降到 0.1/s，E15）。" },
          cons: { en: "Kafka, Connect and a slot to operate; latency difference not demonstrated (INCONCLUSIVE).", zh: "要运维 Kafka、Connect 和复制槽；延迟差异未被证明（INCONCLUSIVE）。" },
        },
        {
          option: { en: "Capture all of group_events (chosen) vs filter in Debezium", zh: "捕获整张 group_events（本项目方案）vs 在 Debezium 中过滤" },
          pros: { en: "Simple; the consumer decides relevance from before/after.", zh: "简单；由消费者根据 before/after 判断是否相关。" },
          cons: { en: "One discarded record per registration (E18); a Debezium filter would be the first optimisation if volume grew.", zh: "每笔报名丢弃一条记录（E18）；如果量变大，Debezium 过滤会是第一个优化点。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Redis down while a record is applied", zh: "应用记录时 Redis 宕机" }, whatHappens: { en: "Local L1 cleared; record retried forever; offset not committed; records behind it wait; health shows RETRYING (still UP).", zh: "本地 L1 已清除；记录无限重试；offset 不提交；后面的记录等待；健康状态显示 RETRYING（仍为 UP）。" }, recovery: { en: "When Redis returns, the stuck record and then the queued ones apply in order.", zh: "Redis 恢复后，卡住的记录以及排队的记录按顺序应用。" } },
        { stage: { en: "Consumer restarted during the outage", zh: "故障期间消费者重启" }, whatHappens: { en: "The offset was never committed, so the new consumer re-reads the record.", zh: "offset 从未提交，所以新消费者会重读该记录。" }, recovery: { en: "Applied once Redis is back (tested).", zh: "Redis 恢复后被应用（已测试）。" } },
        { stage: { en: "Connector stopped (pipeline down)", zh: "连接器停止（管道中断）" }, whatHappens: { en: "No invalidations arrive; WAL accumulates; caches go stale.", zh: "没有失效到达；WAL 堆积；缓存变陈旧。" }, recovery: { en: "Bounded by the L1 TTL (15 s), L2 TTL (~180 s) and the reconciler; switch to OUTBOX_RELAY as rollback.", zh: "由 L1 TTL（15 秒）、L2 TTL（约 180 秒）和对账器兜底；可切回 OUTBOX_RELAY 作为回滚。" } },
      ],
      recall: [
        { prompt: { en: "In `apply`, why is the local L1 invalidated before Redis?", zh: "在 `apply` 中，为什么先失效本地 L1，再处理 Redis？" }, answer: { en: "The change is already committed; if Redis is down, at least this JVM stops serving stale data immediately, while the record keeps retrying for the Redis part.", zh: "变更已经提交；如果 Redis 宕机，至少本 JVM 能立刻停止返回过期数据，而记录会继续为 Redis 部分重试。" } },
        { prompt: { en: "Why publish on Pub/Sub even when the Lua script answered NOOP?", zh: "为什么即使 Lua 脚本返回 NOOP 也要在 Pub/Sub 上发布？" }, answer: { en: "A NOOP can mean an earlier attempt already raised the fence but its publish failed. Re-publishing ensures the other replicas still clear their L1 on the retry.", zh: "NOOP 可能意味着之前的尝试已抬高栅栏但发布失败了。重新发布确保重试时其他副本仍能清除各自的 L1。" } },
        { prompt: { en: "What did E15 conclude about CDC latency?", zh: "E15 对 CDC 延迟的结论是什么？" }, answer: { en: "INCONCLUSIVE: p50 110 ms (relay) vs 115 ms (CDC), CI −2.2 to +17.3 ms. No latency claim; only the polling cost difference (11.75 vs 0.1 scans/s) is supported.", zh: "INCONCLUSIVE：p50 110 ms（中继）对 115 ms（CDC），置信区间 −2.2 到 +17.3 ms。不做延迟声明；只有轮询开销差异（每秒 11.75 次对 0.1 次扫描）有证据支持。" } },
      ],
      quizIds: ["q.m12.cdc-irrelevant", "q.m12.cdc-latency-claim", "q.m12.cdc-interview"],
      interviewIds: ["q.m12.cdc-interview"],
      spoken: {
        s30: "An admin update bumps the event's revision in a trigger. Debezium reads the committed change from our slot and writes it to Kafka keyed by event id. One activity-service replica consumes it, clears its local cache, raises the Redis version fence with a Lua script, publishes on Pub/Sub so every replica clears its cache, and only then commits the offset.",
        s60: "Let me trace one rename. The trigger moves the revision from one to two, and because the table has replica identity full, the WAL record has the old row. Debezium emits an update with before revision one and after revision two. In the cache-invalidation group one replica gets it, parses it, and invalidates in a fixed order: local Caffeine, then the Redis fence and L2 entry through a monotonic Lua script, then a Pub/Sub publish. A reader that loaded revision one before the rename gets rejected when it tries to populate. If Redis is down, the record retries forever and the partition stalls on purpose. And seat-only changes are recognised as irrelevant because the revision didn't move.",
        s120: "Starting at the database: an administrator updates the title, and a BEFORE trigger advances the revision — seat changes deliberately don't. The commit goes to the WAL, with the old row because of replica identity full. pgoutput decodes it through our cache slot, Debezium writes an op-u envelope to otc.public.group_events keyed by the event id, so all changes of one event are ordered on one partition. One replica in the shared group receives it. The parser turns it into a change event, and the rule says: revision moved, so invalidate to two. Apply clears this JVM's L1 first, then runs rc-invalidate, which raises the fence and deletes the older L2 entry but never lowers a fence, then publishes on Pub/Sub so every replica clears its L1. Only after that do we acknowledge. Two consequences: duplicates or reordered records are harmless, and a stale rebuild that read revision one is rejected — we measured the fence advancing within fifty to a hundred and forty milliseconds of the commit and never saw revision one in the cache. If Redis is down, we retry forever without committing, because skipping an invalidation is worse than a stall. I'd also be honest that CDC wasn't measurably faster than the polling relay — the experiment was inconclusive — it mainly removed about twelve table scans per second.",
      },
      summary: {
        keyPoints: [
          { en: "Trigger → WAL → slot → Debezium → topic (key = event id) → one consumer → L1, fence, Pub/Sub → ack.", zh: "触发器 → WAL → 复制槽 → Debezium → Topic（key = 活动 id）→ 一个消费者 → L1、栅栏、Pub/Sub → ack。" },
          { en: "Monotonic fence makes duplicates and reordering harmless and rejects stale rebuilds.", zh: "单调栅栏让重复与乱序无害，并拒绝过期重建。" },
          { en: "Redis down → retry forever, partition stalls by design; health stays UP.", zh: "Redis 宕机 → 无限重试，分区按设计卡住；健康状态保持 UP。" },
          { en: "Default mode is OUTBOX_RELAY with no Kafka client; CDC latency advantage not shown (E15).", zh: "默认模式为 OUTBOX_RELAY，不创建 Kafka 客户端；CDC 的延迟优势未被证明（E15）。" },
        ],
        misconceptions: [
          { en: "\"CDC made invalidation faster.\" — E15 is INCONCLUSIVE.", zh: "“CDC 让失效更快了。”——E15 结论是 INCONCLUSIVE。" },
          { en: "\"Deleting the cache key on change is enough.\" — Not against a stale write after the delete.", zh: "“变更时删除缓存 key 就够了。”——挡不住删除之后的过期写入。" },
        ],
      },
      glossary: ["g.m12-cdc", "g.m12-tombstone"],
      playgrounds: ["l-end-to-end", "k-debezium-outage"],
      experiments: ["E01", "E09", "E10", "E11", "E15", "E18"],
    },

    // ------------------------------------------------------------------ m12-wal-retention-incident
    {
      id: "m12-wal-retention-incident",
      moduleId: "m12",
      order: 50,
      title: { en: "WAL retention, configuration drift and the inactive-slot incident", zh: "WAL 保留、配置漂移与复制槽失活事故" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m12-slots-publications", "m12-debezium-kafka-connect"],
      goals: ["capstone", "l5", "mastery"],
      businessProblem: {
        en: "Running CDC is mostly operations. Two real things happened on this lab stack:\n\n1. **Configuration drift.** The logical-replication settings (`wal_level=logical` …) live only in the events compose overlay. Other scripts recreate PostgreSQL (and Prometheus) from the base files, without the overlay — and PostgreSQL then refuses to start because logical slots exist.\n2. **The real incident (case study 7).** Under CPU starvation the Kafka Connect worker rebalanced. Afterwards both connectors and tasks reported **RUNNING**, while both replication slots were **inactive**: PostgreSQL kept WAL, nothing was read, no record reached Kafka — and no alert fired.\n\nHow do you detect and recover from each, and what is still missing?",
        zh: "运行 CDC 主要是运维工作。这个实验栈上真实发生过两件事：\n\n1. **配置漂移。** 逻辑复制的设置（`wal_level=logical` 等）只存在于 events compose 叠加配置中。其他脚本会用基础文件重建 PostgreSQL（以及 Prometheus），而不带叠加配置——此时因为存在逻辑复制槽，PostgreSQL 会拒绝启动。\n2. **真实事故（案例研究 7）。** 在 CPU 被抢占的情况下，Kafka Connect worker 发生了 Rebalance。之后两个连接器和任务都显示 **RUNNING**，而两个复制槽却处于**非活动**状态：PostgreSQL 保留着 WAL，没有任何读取，没有记录到达 Kafka——也没有任何告警触发。\n\n如何发现并恢复这两种情况？还缺什么？",
      },
      prerequisiteKnowledge: {
        en: "Slots, `restart_lsn`, retained WAL and the 2 GB cap (lesson 2); Connect connectors and tasks (lesson 3); Prometheus alert rules at a basic level.",
        zh: "复制槽、`restart_lsn`、保留的 WAL 与 2 GB 上限（第 2 课）；Connect 的连接器与任务（第 3 课）；基本的 Prometheus 告警规则。",
      },
      naive: {
        explanation: {
          en: "Naive monitoring checks only what the control plane says: \"connector status = RUNNING, task status = RUNNING → pipeline healthy\". Naive operations restart the stack with whichever script is at hand (`demo-up.sh`), and \"fix\" a lagging slot by dropping it.",
          zh: "朴素的监控只看控制面说了什么：“连接器状态 = RUNNING，任务状态 = RUNNING → 管道健康”。朴素的运维随手用某个脚本（`demo-up.sh`）重启整个栈，并通过删除复制槽来“修复”落后的复制槽。",
        },
        code: {
          lang: "yaml",
          generic: true,
          caption: { en: "Naive health rule (hypothetical)", zh: "朴素的健康规则（假设）" },
          code: `# NOT project config
- alert: PipelineDown
  expr: kafka_connect_connector_status{status!="running"} > 0
# During the incident this never fires: both connectors WERE "running".`,
        },
      },
      failure: {
        explanation: {
          en: "**Drift:** `demo-up.sh` recreates postgres from the base compose file without `wal_level=logical`; PostgreSQL refuses to start (\"logical replication slot … exists, but wal_level < logical\", runbook §2). Nothing is lost (the volume is kept) but the whole demo is down. In the same way `perf-lab-up.sh` recreates Prometheus without the events alert rules — which is exactly why the first E08 run (`121158-e08-e693`) **FAILED**: \"alert did not fire\" during a 182 s pause.\n\n**Incident:** two E10 runs FAILED. In `111113-e10-57bd`, `pg_cdc_slot_active` was 0 for minutes; the fence advanced \"30 458 ms after the cancel\", which looked like slow CDC, but zero Kafka records existed — the lab's 30 s gate auto-released and a fence-recovery path initialised the fence from the database. The connector-status rule stayed silent because the connectors said RUNNING.",
          zh: "**漂移：** `demo-up.sh` 用基础 compose 文件重建 postgres，不带 `wal_level=logical`；PostgreSQL 拒绝启动（“logical replication slot … exists, but wal_level < logical”，runbook §2）。数据没有丢（卷被保留），但整个演示环境都挂了。同样，`perf-lab-up.sh` 会重建 Prometheus 而不带 events 告警规则——这正是第一次 E08 运行（`121158-e08-e693`）**FAIL** 的原因：在 182 秒的暂停期间“告警没有触发”。\n\n**事故：** 两次 E10 运行 FAIL。在 `111113-e10-57bd` 中，`pg_cdc_slot_active` 连续数分钟为 0；栅栏在“取消后 30 458 ms”才前进，看起来像 CDC 很慢，但实际上 Kafka 中一条记录都没有——实验的 30 秒闸门自动释放，栅栏恢复路径从数据库初始化了栅栏。连接器状态规则保持沉默，因为连接器显示的是 RUNNING。",
        },
        playgroundId: "k-debezium-outage",
        mermaid: `flowchart LR
  CPU[host CPU starvation] --> RB[Connect worker loses coordinator, rebalances]
  RB --> ST[REST + JMX: connectors RUNNING, tasks RUNNING]
  RB --> SL[pg_replication_slots: both active = false]
  SL --> WAL[WAL retained, lag grows]
  SL --> NK[no Kafka records]
  ST --> NA[KafkaConnectorDown does not fire]`,
      },
      solution: {
        en: "**1. Drift — make the environment check itself.** `scripts/events-up.sh` reads `SHOW wal_level`; if it is not `logical` it recreates postgres **once** through the overlay and then **fails loudly** if the setting still is not `logical`. `scripts/events-verify.sh` asserts `wal_level = logical` among its checks. The runbook says: never use `demo-up.sh` on a database with slots; after `perf-lab-up.sh` run `events-up.sh` again (Prometheus loses the alert rules otherwise). The compose overlay itself carries the warning in its header.\n\n**2. Incident — recovery.** `docker restart outdoor-demo-kafka-connect-1`. The connectors resumed from their stored offsets; **no slot was dropped or recreated and no snapshot was taken**. Runbook 4.1: confirm `active = f`, restart Connect, confirm `active = t`, run `events-verify.sh`, and do not drop a slot, delete offsets or re-snapshot.\n\n**3. Incident — detection, fixed in the lab.** A per-experiment \"pipeline is really streaming\" preflight: connector and tasks RUNNING **and** the slot `active` **and** the consumer group has members **and** both replicas in CDC mode; otherwise the run is BLOCKED with the component and remedy (exercised for real: `113847-e01-cfcc` ended BLOCKED in 18 s with a paused connector). The E10 fence wait was shortened to 20 s so it cannot outlive the gate's 30 s release.\n\n**4. What already exists in product monitoring.** Nine lab-default rules, including `KafkaConnectorDown` (30 s), `ReplicationSlotLagHigh` (`pg_cdc_slot_lag_bytes` > 32 MiB for 2 min) and `RetainedWalGrowthHigh` (25 % warning / 50 % critical of the 2 GB cap). Dashboard 08 shows \"Slot active\", \"Slot WAL status\", \"Slot lag: WAL bytes behind (database vs connector)\", \"WAL retained by the slot (bytes)\", \"Retained WAL as % of max_slot_wal_keep_size\" and \"WAL still available before the cap (safe_wal_size, bytes)\". E08 proved the outage path: during a 61 s pause and a 62 s Connect stop, retained WAL peaked at 799 KiB / 1188 KiB, `KafkaConnectorDown` fired (39–43 s after the outage began) and resolved, and afterwards 51/51 events arrived with every revision present.\n\n**5. Still open (documented, not fixed).** **No rule fires on `pg_cdc_slot_active == 0` while the connector reports RUNNING.** The metric is exported; the rule is not written (design doc Part IV limitation 4; confirmed in `alerts.yml`). The slot-lag rule would only catch it once 32 MiB of WAL accumulated — on a quiet database that can take a long time (inference from E08's ~8 KB/s growth, not measured).",
        zh: "**1. 漂移——让环境自己检查自己。** `scripts/events-up.sh` 读取 `SHOW wal_level`；如果不是 `logical`，就通过叠加配置**重建一次** postgres，若之后仍不是 `logical` 则**明确报错退出**。`scripts/events-verify.sh` 的检查项中断言了 `wal_level = logical`。runbook 规定：绝不对有复制槽的数据库使用 `demo-up.sh`；执行 `perf-lab-up.sh` 后要再运行一次 `events-up.sh`（否则 Prometheus 会丢失告警规则）。compose 叠加文件的头部也写了这条警告。\n\n**2. 事故——恢复。** `docker restart outdoor-demo-kafka-connect-1`。连接器从已存储的 offset 继续；**没有删除或重建任何复制槽，也没有做快照**。runbook 4.1：确认 `active = f`，重启 Connect，确认 `active = t`，运行 `events-verify.sh`；不要删除复制槽、不要删 offset、不要重新快照。\n\n**3. 事故——检测，已在实验平台修复。** 每次实验前做“管道真的在流式传输”预检：连接器和任务为 RUNNING **且**复制槽 `active` **且**消费者组有成员 **且**两个副本都处于 CDC 模式；否则本次运行判为 BLOCKED，并给出组件和补救措施（真实演练过：`113847-e01-cfcc` 在连接器被暂停时于 18 秒内以 BLOCKED 结束）。E10 的栅栏等待缩短到 20 秒，确保不会超过闸门 30 秒的自动释放。\n\n**4. 产品监控中已有的部分。** 九条实验默认规则，包括 `KafkaConnectorDown`（30 秒）、`ReplicationSlotLagHigh`（`pg_cdc_slot_lag_bytes` 超过 32 MiB 持续 2 分钟）和 `RetainedWalGrowthHigh`（2 GB 上限的 25 % 警告 / 50 % 严重）。仪表盘 08 展示 “Slot active”、“Slot WAL status”、“Slot lag: WAL bytes behind (database vs connector)”、“WAL retained by the slot (bytes)”、“Retained WAL as % of max_slot_wal_keep_size” 和 “WAL still available before the cap (safe_wal_size, bytes)”。E08 证明了故障路径：在 61 秒暂停和 62 秒 Connect 停止期间，保留的 WAL 峰值为 799 KiB / 1188 KiB，`KafkaConnectorDown` 触发（故障开始后 39–43 秒）并恢复，之后 51/51 个事件全部到达，每个修订号都在。\n\n**5. 仍未解决（已记录，未修复）。** **当连接器显示 RUNNING 时，没有任何规则会在 `pg_cdc_slot_active == 0` 时触发。** 指标已导出，规则却没写（设计文档第 IV 部分局限 4；已在 `alerts.yml` 中确认）。复制槽 lag 规则只有在积累了 32 MiB WAL 后才会发现它——在安静的数据库上这可能需要很长时间（根据 E08 约 8 KB/s 的增长推断，未测量）。",
      },
      solutionMermaid: `flowchart TD
  A[Connector RUNNING?] -->|no| D1[KafkaConnectorDown fires]
  A -->|yes| B{pg_cdc_slot_active == 1?}
  B -->|no| GAP[NO ALERT TODAY: the open gap; lab preflight = BLOCKED]
  B -->|yes| C{lag_bytes > 32 MiB for 2 min?}
  C -->|yes| D2[ReplicationSlotLagHigh]
  C -->|no| E{retained >= 25% / 50% of 2 GB?}
  E -->|yes| D3[RetainedWalGrowthHigh warning / critical]
  GAP --> FIX[restart Connect; never drop the slot]`,
      sourceRefs: [
        {
          ref: "m12.compose-overlay-warning",
          note: {
            en: "The overlay's own header: postgres is recreated once with logical replication settings, and other scripts recreate services WITHOUT this overlay's settings — \"Run scripts/events-up.sh again afterwards.\"",
            zh: "叠加文件自己的头部说明：postgres 会带着逻辑复制设置重建一次，而其他脚本重建服务时不带本叠加的设置——“之后再运行一次 scripts/events-up.sh”。",
          },
        },
        {
          ref: "m12.events-up-wal",
          note: {
            en: "Detect the drift and refuse to continue: read `SHOW wal_level`, recreate postgres through the overlay, and exit with an error if it still is not `logical`.",
            zh: "发现漂移并拒绝继续：读取 `SHOW wal_level`，通过叠加配置重建 postgres，若仍不是 `logical` 则报错退出。",
          },
        },
        {
          ref: "m12.alerts-slot",
          note: {
            en: "The slot rules that exist: lag above 32 MiB for 2 minutes, retained WAL as a fraction of `max_slot_wal_keep_size` (two severities). Read what is absent: nothing tests `pg_cdc_slot_active`.",
            zh: "已有的复制槽规则：lag 超过 32 MiB 持续 2 分钟、保留 WAL 占 `max_slot_wal_keep_size` 的比例（两个级别）。读出缺失的部分：没有任何规则检查 `pg_cdc_slot_active`。",
          },
        },
        {
          ref: "m12.alerts-connector",
          note: {
            en: "`KafkaConnectorDown` looks only at connector and task status (and their absence). During the incident both were \"running\", so it could not fire.",
            zh: "`KafkaConnectorDown` 只看连接器与任务状态（以及它们是否缺失）。事故期间两者都是“running”，所以它不可能触发。",
          },
        },
        {
          ref: "m12.slot-exporter",
          note: {
            en: "`active` is already exported as a gauge per slot (`pg_cdc_slot_active`) — the missing alert needs no new instrumentation.",
            zh: "`active` 已经作为每个复制槽的 gauge 导出（`pg_cdc_slot_active`）——补上缺失的告警不需要新的埋点。",
          },
        },
      ],
      extraCode: [
        {
          lang: "yaml",
          generic: true,
          caption: { en: "PROPOSED rule — not in alerts.yml (the documented follow-up)", zh: "提议中的规则——不在 alerts.yml 中（已记录的后续工作）" },
          code: `# Proposed, NOT present in deploy/event-driven/prometheus/alerts.yml
- alert: ReplicationSlotInactive
  expr: pg_cdc_slot_active == 0
  for: 1m
  labels:
    severity: critical
    component: event-driven
  annotations:
    summary: "Slot {{ $labels.slot_name }} has no reader (connector may still report RUNNING)"`,
        },
      ],
      testWalkthroughIds: [
        "preflight.test.js#streaming: a connector that says RUNNING while its replication slot is NOT active is caught, with the remedy",
        "preflight.test.js#streaming: paused or failed connector, a missing task, no group members and a replica not in CDC mode are each a problem",
        "preflight.test.js#retrying: only a failure that persists through every round fails; a throwing probe counts as a failed round",
      ],
      tradeoffs: [
        {
          option: { en: "Alert on control-plane state only (today)", zh: "只对控制面状态告警（现状）" },
          pros: { en: "Simple; catches stopped, paused and failed connectors (E08).", zh: "简单；能发现停止、暂停和失败的连接器（E08）。" },
          cons: { en: "Blind to \"RUNNING but not streaming\" — the one real incident.", zh: "对“RUNNING 却没在流式传输”视而不见——恰恰是那次真实事故。" },
        },
        {
          option: { en: "Add a data-plane rule on slot activity (proposed)", zh: "增加针对复制槽活动的数据面规则（提议）" },
          pros: { en: "Detects the incident within a minute from an existing metric.", zh: "用现有指标在一分钟内发现事故。" },
          cons: { en: "Fires briefly during every planned Connect restart; needs a `for` window and runbook context.", zh: "每次计划内重启 Connect 时都会短暂触发；需要 `for` 窗口和 runbook 说明。" },
        },
        {
          option: { en: "2 GB WAL cap", zh: "2 GB WAL 上限" },
          pros: { en: "Protects the database disk.", zh: "保护数据库磁盘。" },
          cons: { en: "Silent invalidation if alerts are missed; the retained-WAL alerts at 25 %/50 % exist to act long before.", zh: "如果错过告警就会悄无声息地作废；25 %/50 % 的保留 WAL 告警正是为了让你提前很久采取行动。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "PostgreSQL recreated without the overlay", zh: "PostgreSQL 在没有叠加配置的情况下被重建" }, whatHappens: { en: "Refuses to start because logical slots exist and wal_level < logical.", zh: "因为存在逻辑复制槽且 wal_level < logical，拒绝启动。" }, recovery: { en: "Start through the full overlay (`docker compose … -f docker-compose.events.yml up`), then `events-up.sh` and `events-verify.sh`. Data volume is intact.", zh: "通过完整叠加配置启动（`docker compose … -f docker-compose.events.yml up`），再执行 `events-up.sh` 和 `events-verify.sh`。数据卷完好。" } },
        { stage: { en: "Prometheus recreated by perf-lab-up.sh", zh: "Prometheus 被 perf-lab-up.sh 重建" }, whatHappens: { en: "Alert rules are not loaded; an outage produces no alert (first E08 run FAILED for this reason).", zh: "告警规则未加载；故障不会产生告警（第一次 E08 运行就因此 FAIL）。" }, recovery: { en: "Run `events-up.sh` again; the lab now checks that the rule is loaded (`rule loaded in Prometheus: true` in later runs).", zh: "再运行一次 `events-up.sh`；实验平台现在会检查规则是否已加载（后续运行中有 `rule loaded in Prometheus: true`）。" } },
        { stage: { en: "Connect rebalance leaves slots inactive", zh: "Connect Rebalance 后复制槽处于非活动状态" }, whatHappens: { en: "RUNNING status, no streaming, WAL grows, caches and downstream go stale, no alert.", zh: "状态 RUNNING，却没有流式传输，WAL 增长，缓存和下游变陈旧，没有告警。" }, recovery: { en: "Restart the Connect worker; connectors resume from stored offsets; slots become active; never drop a slot.", zh: "重启 Connect worker；连接器从已存储的 offset 继续；复制槽恢复活动；绝不删除复制槽。" } },
        { stage: { en: "Slot passes 2 GB (not provoked)", zh: "复制槽超过 2 GB（未触发）" }, whatHappens: { en: "`wal_status = lost`; position gone.", zh: "`wal_status = lost`；位置丢失。" }, recovery: { en: "Planned re-snapshot and reconciliation; this is why retained-WAL alerts fire at 25 % and 50 %.", zh: "有计划地重新快照并对账；这就是保留 WAL 告警在 25 % 和 50 % 时触发的原因。" } },
      ],
      recall: [
        { prompt: { en: "Why did the existing alerts stay silent during the incident?", zh: "为什么事故期间现有的告警保持沉默？" }, answer: { en: "`KafkaConnectorDown` reads connector/task status, which said RUNNING; the slot-lag rule needs 32 MiB for 2 minutes, which a quiet lab database did not reach. No rule checks `pg_cdc_slot_active`.", zh: "`KafkaConnectorDown` 读取连接器/任务状态，而它们显示 RUNNING；复制槽 lag 规则需要 32 MiB 持续 2 分钟，安静的实验数据库达不到。没有规则检查 `pg_cdc_slot_active`。" } },
        { prompt: { en: "What exactly made PostgreSQL refuse to start after `demo-up.sh`?", zh: "到底是什么让 PostgreSQL 在 `demo-up.sh` 之后拒绝启动？" }, answer: { en: "The base compose file has no `wal_level=logical`, but the data directory contains logical replication slots; PostgreSQL will not start with logical slots and wal_level below logical.", zh: "基础 compose 文件里没有 `wal_level=logical`，但数据目录中有逻辑复制槽；存在逻辑复制槽而 wal_level 低于 logical 时，PostgreSQL 不会启动。" } },
        { prompt: { en: "How was the incident recovered, and what was explicitly not done?", zh: "事故是如何恢复的？明确没有做什么？" }, answer: { en: "`docker restart` of the Connect container; connectors resumed from stored offsets. No slot was dropped or recreated, no offsets deleted, no snapshot taken.", zh: "对 Connect 容器执行 `docker restart`；连接器从已存储的 offset 继续。没有删除或重建复制槽、没有删除 offset、没有做快照。" } },
      ],
      quizIds: ["q.m12.inc-grafana", "q.m12.inc-recovery", "q.m12.inc-interview"],
      interviewIds: ["q.m12.inc-interview"],
      spoken: {
        s30: "Our one real incident: under CPU starvation Kafka Connect rebalanced, and afterwards both connectors said RUNNING while both replication slots were inactive, so nothing streamed and WAL grew. Restarting Connect fixed it without touching the slots. We fixed detection in the lab preflight, but the product alert on slot activity is still a documented gap.",
        s60: "Two operational lessons from running CDC. First, configuration drift: the logical replication settings live in a compose overlay, and other scripts recreated Postgres without it — Postgres then refuses to start because logical slots exist. The start script now checks wal level and fails loudly. Second, the incident: a Connect rebalance under CPU starvation left the connectors reporting RUNNING while the slots were inactive. Our connector-down alert couldn't see it, and the slot-lag alert needs thirty-two megabytes. We recovered by restarting Connect — no slot dropped, no re-snapshot — and added a preflight that requires the slot to be active, not just the connector. A slot-inactive alert is the obvious follow-up and isn't written yet.",
        s120: "I like this one because it's honest. The setup: Debezium connectors with one replication slot each, a two-gigabyte WAL cap, and nine lab alert rules — connector down, slot lag, retained WAL as a percentage of the cap. The outage experiment showed that works for a stopped or paused connector: the alert fired within about forty seconds, WAL peaked around one megabyte, and all fifty-one events arrived afterwards. Then the real incident: an unrelated workload starved the laptop's CPU, the Connect worker lost its coordinator and rebalanced, and afterwards REST and JMX said both connectors and tasks were RUNNING, but pg_replication_slots showed both slots inactive. Two experiment runs failed, and one looked like a slow-CDC product bug — the fence moved after thirty seconds — but in fact no record had reached Kafka; a lab gate timed out and a recovery path initialised the fence from the database. Recovery was a Connect restart; the connectors resumed from their stored offsets and we didn't drop a slot. The fixes: the lab now refuses to run unless connector, task, slot activity, group membership and modes all agree, and that path was exercised for real. What's still open is a product alert on pg_cdc_slot_active equals zero. Separately, configuration drift taught us to make the start script verify wal level equals logical, because other scripts recreated Postgres without the overlay and it refused to start.",
      },
      summary: {
        keyPoints: [
          { en: "Config drift: overlay-only settings get lost when other scripts recreate services; scripts now verify wal_level.", zh: "配置漂移：其他脚本重建服务时，只在叠加配置中的设置会丢失；脚本现在会校验 wal_level。" },
          { en: "RUNNING ≠ streaming: check slot activity and lag, not only connector state.", zh: "RUNNING ≠ 正在流式传输：要检查复制槽活动与 lag，而不只是连接器状态。" },
          { en: "Recovery: restart Connect, resume from offsets, never drop a slot.", zh: "恢复：重启 Connect，从 offset 继续，绝不删除复制槽。" },
          { en: "E08 proved the stopped/paused path; the inactive-slot alert is still missing.", zh: "E08 证明了停止/暂停路径；复制槽失活告警仍然缺失。" },
        ],
        misconceptions: [
          { en: "\"The connector is RUNNING, so CDC works.\"", zh: "“连接器是 RUNNING，所以 CDC 正常。”" },
          { en: "\"A failed experiment means a product bug.\" — Both E10 failures were the pipeline not delivering, detected late by the lab.", zh: "“实验失败就是产品缺陷。”——两次 E10 失败都是管道没在投递，实验平台发现得晚。" },
        ],
      },
      glossary: ["g.m12-replication-slot", "g.m12-config-drift", "g.m12-wal"],
      playgrounds: ["k-debezium-outage"],
      experiments: ["E08", "E10", "E01"],
    },
  ],

  // ======================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m12.parser-same-revision",
      testId: "DebeziumChangeParserTests#anUpdateWithTheSameRevisionIsIrrelevant",
      kind: "unit",
      guarantee: { en: "An UPDATE record whose `before.revision` equals `after.revision` (only `seats_taken` changed) yields no invalidation revision.", zh: "`before.revision` 等于 `after.revision`（只有 `seats_taken` 变化）的 UPDATE 记录不会产生失效修订号。" },
      withoutImplementation: { en: "Every registration would invalidate the event's cache entry — one unnecessary L2 delete, fence write and Pub/Sub broadcast per seat change.", zh: "每笔报名都会让活动的缓存条目失效——每次座位变化都多一次不必要的 L2 删除、栅栏写入和 Pub/Sub 广播。" },
      whyNecessary: { en: "Seat changes are by far the most common change to `group_events` (E18: every registration produces one); misclassifying them would turn the cache into a write-amplifier.", zh: "座位变化是 `group_events` 最常见的变更（E18：每笔报名产生一条）；分类错误会把缓存变成写放大器。" },
      realDeps: { en: "The real `DebeziumChangeParser` and `ChangeEvent`.", zh: "真实的 `DebeziumChangeParser` 与 `ChangeEvent`。" },
      mockedDeps: { en: "None; the record JSON comes from the `DebeziumRecords.seatsOnly` test helper.", zh: "无；记录 JSON 来自测试辅助方法 `DebeziumRecords.seatsOnly`。" },
      dataSetup: { en: "An update record with revision 7 before and after.", zh: "一条前后修订号都为 7 的更新记录。" },
      operation: { en: "`parser.parse(json)` then `invalidationRevision()`.", zh: "`parser.parse(json)`，然后 `invalidationRevision()`。" },
      assertions: { en: "`OptionalLong.empty()`.", zh: "`OptionalLong.empty()`。" },
      whyAssertionsProve: { en: "Empty is the signal `apply` uses to count `irrelevant` and return without touching L1, L2 or Pub/Sub.", zh: "空值正是 `apply` 用来计数 `irrelevant` 并直接返回、不碰 L1、L2 或 Pub/Sub 的信号。" },
      wouldFailIf: { en: "The UPDATE branch ignored `beforeRevision`, or REPLICA IDENTITY FULL were assumed away (a missing before invalidates by design — see `anUpdateWithoutAnOldRowInvalidates`).", zh: "UPDATE 分支忽略 `beforeRevision`，或假设没有 REPLICA IDENTITY FULL（按设计，没有 before 时会失效——见 `anUpdateWithoutAnOldRowInvalidates`）。" },
      doesNotProve: { en: "That Debezium actually emits the old row — that depends on REPLICA IDENTITY FULL (V5) and was verified on the running stack (E18: 100 records, 100 with a before image).", zh: "不能证明 Debezium 真的输出了旧行——那取决于 REPLICA IDENTITY FULL（V5），并在运行的栈上验证过（E18：100 条记录，100 条都有 before 镜像）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=DebeziumChangeParserTests",
      interviewAngle: { en: "Shows why REPLICA IDENTITY FULL is needed and how a consumer decides relevance from the envelope.", zh: "说明为什么需要 REPLICA IDENTITY FULL，以及消费者如何根据信封判断相关性。" },
      steps: [
        { label: { en: "Arrange", zh: "准备" }, detail: { en: "`seatsOnly(id, 7)`: before.revision 7, after.revision 7.", zh: "`seatsOnly(id, 7)`：before.revision 7，after.revision 7。" } },
        { label: { en: "Act", zh: "执行" }, detail: { en: "Parse → `ChangeEvent(op=UPDATE, before 7, after 7)`.", zh: "解析 → `ChangeEvent(op=UPDATE, before 7, after 7)`。" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "`invalidationRevision()` is empty.", zh: "`invalidationRevision()` 为空。" }, expectedState: { en: "irrelevant", zh: "无关" } },
      ],
      predict: { question: { en: "An update with before.revision 5 and after.revision 3 — irrelevant or applied?", zh: "before.revision 5、after.revision 3 的更新——无关还是应用？" }, answer: { en: "Applied with revision 3 (`aDecreasedRevisionIsAppliedNotHiddenAsIrrelevant`): the fence ignores the lower value anyway, and hiding it would mask a bug.", zh: "以修订号 3 应用（`aDecreasedRevisionIsAppliedNotHiddenAsIrrelevant`）：栅栏本来就会忽略更小的值，而把它隐藏起来会掩盖缺陷。" } },
      productionRefs: ["m12.parser-parse", "m12.change-event-rule"],
      prereqLessons: ["m12-debezium-kafka-connect"],
    },
    {
      id: "wt.m12.cdc-redis-down",
      testId: "CdcKafkaConsumerTests#whileRedisIsDownTheRecordIsRetriedWithoutCommittingAndAppliedWhenRedisReturns",
      kind: "fault-injection",
      guarantee: { en: "While Redis is unavailable a CDC record is retried without committing its offset, the local L1 is cleared anyway, the partition stalls (the next record waits), the health indicator says RETRYING but stays UP, and both records apply in order when Redis returns.", zh: "Redis 不可用时，CDC 记录被重试且不提交 offset，本地 L1 照样被清除，分区卡住（下一条记录等待），健康指示器显示 RETRYING 但保持 UP；Redis 恢复后两条记录按顺序应用。" },
      withoutImplementation: { en: "A swallow-and-ack handler would commit the offset and lose the invalidation; a bounded retry would dead-letter a valid record after a few attempts.", zh: "“吞掉再 ack”的处理会提交 offset 并丢失失效；有限重试会在几次后把有效记录送入死信。" },
      whyNecessary: { en: "This is the most important failure mode of cache invalidation: skipping it leaves stale data readable.", zh: "这是缓存失效最重要的故障模式：跳过它会让过期数据可读。" },
      realDeps: { en: "Real Kafka, Redis and PostgreSQL; the Spring context in CDC mode with its real container factory and error handler.", zh: "真实的 Kafka、Redis 和 PostgreSQL；处于 CDC 模式的 Spring 上下文，带真实的容器工厂与错误处理器。" },
      mockedDeps: { en: "The Redis outage is simulated with `CacheLabControls.failRedisReads(60 s)`; an independent observer stack reads Redis directly.", zh: "Redis 故障用 `CacheLabControls.failRedisReads(60 s)` 模拟；另一个独立的观察者栈直接读取 Redis。" },
      dataSetup: { en: "Two events warmed into L1 and L2 at revision 1; fast backoffs (100–300 ms) from the base class.", zh: "两个活动以修订号 1 预热到 L1 和 L2；基类设置了快速退避（100–300 ms）。" },
      operation: { en: "Turn the Redis fault on, send an update 1→2 for the first event, then one for the second event (same single-partition topic).", zh: "开启 Redis 故障，为第一个活动发送 1→2 的更新，然后为第二个活动发送一条（同一个单分区 Topic）。" },
      assertions: { en: "Retries ≥ 3 and offset not committed; local L1 empty; health UP with state RETRYING; `otc.cdc.failures{stage=redis}` ≥ 3; the second event still at revision 1 in Redis. After clearing the fault: both fences reach 2, both offsets committed, state RUNNING.", zh: "重试 ≥ 3 次且 offset 未提交；本地 L1 为空；健康 UP、state 为 RETRYING；`otc.cdc.failures{stage=redis}` ≥ 3；第二个活动在 Redis 中仍为修订号 1。清除故障后：两个栅栏都到 2，两个 offset 都已提交，state 为 RUNNING。" },
      whyAssertionsProve: { en: "The un-applied second record proves the stall is real (ordering kept); the uncommitted offset proves nothing was skipped; the final state proves automatic recovery.", zh: "第二条记录未被应用证明卡住是真实的（保持了顺序）；未提交的 offset 证明没有跳过任何东西；最终状态证明自动恢复。" },
      wouldFailIf: { en: "The Redis outage backoff had a max attempts, the consumer acknowledged before `l2.invalidate`, or `apply` cleared L1 after Redis.", zh: "Redis 故障退避设置了最大次数、消费者在 `l2.invalidate` 之前 ack，或 `apply` 在 Redis 之后才清除 L1。" },
      doesNotProve: { en: "Behaviour with several partitions and replicas under a real Redis crash, or how long a real outage would be tolerable (bounded by the cache TTLs).", zh: "多分区多副本在真实 Redis 崩溃下的行为，或真实故障可以容忍多久（由缓存 TTL 兜底）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=CdcKafkaConsumerTests#whileRedisIsDownTheRecordIsRetriedWithoutCommittingAndAppliedWhenRedisReturns",
      interviewAngle: { en: "\"Why would you rather stall a partition than skip a record?\"", zh: "“为什么宁可卡住分区也不跳过记录？”" },
      steps: [
        { label: { en: "Warm", zh: "预热" }, detail: { en: "Both events cached at revision 1.", zh: "两个活动都以修订号 1 缓存。" } },
        { label: { en: "Fault", zh: "注入故障" }, detail: { en: "Redis reads fail for 60 s.", zh: "Redis 读取失败 60 秒。" } },
        { label: { en: "Send two records", zh: "发送两条记录" }, detail: { en: "First record retries; second waits behind it.", zh: "第一条重试；第二条在它后面等待。" }, expectedState: { en: "offset uncommitted, L1(first) empty, Redis unchanged, health RETRYING/UP", zh: "offset 未提交，L1(第一个) 为空，Redis 未变，健康 RETRYING/UP" } },
        { label: { en: "Recover", zh: "恢复" }, detail: { en: "Clear the fault; both apply in order and commit.", zh: "清除故障；两条按顺序应用并提交。" }, expectedState: { en: "fences 2 and 2, RUNNING", zh: "栅栏都为 2，RUNNING" } },
      ],
      predict: { question: { en: "During the outage, is the second (unrelated) event's cache entry invalidated?", zh: "故障期间，第二个（无关的）活动的缓存条目会被失效吗？" }, answer: { en: "No — it waits behind the stuck record on the same partition (head-of-line blocking by design).", zh: "不会——它在同一分区上排在卡住的记录后面等待（按设计的队头阻塞）。" } },
      productionRefs: ["m12.cdc-apply", "m11.cdc-error-handler", "m12.cdc-health"],
      prereqLessons: ["m12-cdc-cache-invalidation"],
    },
    {
      id: "wt.m12.cdc-dlt-failure",
      testId: "CdcDeadLetterFailureTests#aFailedDeadLetterPublicationKeepsTheRecordUncommittedAndItIsRetriedUntilItSucceeds",
      kind: "fault-injection",
      guarantee: { en: "If publishing a poison CDC record to the DLT fails, the record is not committed and is delivered again until the DLT accepts it; exactly one dead letter results.", zh: "如果把毒 CDC 记录发布到 DLT 失败，记录不会被提交，并会再次投递，直到 DLT 接受它；最终恰好产生一条死信。" },
      withoutImplementation: { en: "Without `setFailIfSendResultIsError(true)`, an asynchronous send failure would be ignored and the offset committed: the record lost from both the topic and the DLT.", zh: "没有 `setFailIfSendResultIsError(true)` 时，异步发送失败会被忽略、offset 被提交：记录既不在 Topic 中也不在 DLT 中，彻底丢失。" },
      whyNecessary: { en: "The DLT is the last safety net; a silent failure there is the one way to lose a record completely.", zh: "DLT 是最后一道安全网；在这里静默失败是彻底丢失记录的唯一途径。" },
      realDeps: { en: "Real Kafka, the real CDC container factory, error handler and `DeadLetterPublishingRecoverer`.", zh: "真实 Kafka、真实的 CDC 容器工厂、错误处理器和 `DeadLetterPublishingRecoverer`。" },
      mockedDeps: { en: "`cdcDeadLetterKafkaTemplate` is a `@MockitoSpyBean` whose `send` returns a failed future for the first 3 calls.", zh: "`cdcDeadLetterKafkaTemplate` 是 `@MockitoSpyBean`，其 `send` 前 3 次返回失败的 future。" },
      dataSetup: { en: "A poison value `{poison-for-<uuid>` (invalid JSON).", zh: "一个毒值 `{poison-for-<uuid>`（非法 JSON）。" },
      operation: { en: "Send the poison record; wait for three failed DLT attempts, then for the fourth to succeed.", zh: "发送毒记录；等待三次 DLT 发布失败，再等第四次成功。" },
      assertions: { en: "`otc.cdc.failures{stage=dlt}` +3 and nothing committed while failing; then `otc.cdc.dlt` +1, offset committed, exactly one copy in the DLT topic, ≥ 4 send calls.", zh: "失败期间 `otc.cdc.failures{stage=dlt}` +3 且没有提交；之后 `otc.cdc.dlt` +1、offset 已提交、DLT Topic 中恰好一份副本、≥ 4 次发送调用。" },
      whyAssertionsProve: { en: "\"One copy\" proves the failed attempts published nothing; \"committed only after\" proves the offset waited for a confirmed dead letter.", zh: "“一份副本”证明失败的尝试什么都没发布；“之后才提交”证明 offset 等待了已确认的死信。" },
      wouldFailIf: { en: "`setFailIfSendResultIsError` were false, `setCommitRecovered` committed regardless, or the pausing recoverer swallowed the exception.", zh: "`setFailIfSendResultIsError` 为 false、`setCommitRecovered` 无条件提交，或暂停式 recoverer 吞掉了异常。" },
      doesNotProve: { en: "What happens if the DLT publish succeeds but the commit fails afterwards (a second dead letter would be possible — at-least-once into the DLT; not tested).", zh: "DLT 发布成功但随后提交失败会怎样（可能产生第二条死信——对 DLT 也是至少一次；未测试）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=CdcDeadLetterFailureTests",
      interviewAngle: { en: "\"What if your dead-letter topic is down?\"", zh: "“如果你的死信 Topic 挂了怎么办？”" },
      steps: [
        { label: { en: "Poison", zh: "毒记录" }, detail: { en: "Invalid JSON → `InvalidChangeRecordException` → recoverer.", zh: "非法 JSON → `InvalidChangeRecordException` → recoverer。" } },
        { label: { en: "DLT fails ×3", zh: "DLT 失败 3 次" }, detail: { en: "Each failure is counted, the recoverer pauses, the record is redelivered.", zh: "每次失败都被计数，recoverer 暂停，记录被重新投递。" }, expectedState: { en: "offset not committed, DLT empty", zh: "offset 未提交，DLT 为空" } },
        { label: { en: "DLT succeeds", zh: "DLT 成功" }, detail: { en: "Fourth attempt publishes; offset committed.", zh: "第四次尝试发布成功；offset 被提交。" }, expectedState: { en: "1 dead letter", zh: "1 条死信" } },
      ],
      productionRefs: ["m11.cdc-error-handler", "m11.cdc-container-factory"],
      prereqLessons: ["m11-retry-dlt-lag"],
    },
    {
      id: "wt.m12.both-mode",
      testId: "CdcBothModeIdempotenceTests#theConsumerFirstThenTheRelayInterleavedWithDuplicates",
      kind: "concurrency",
      guarantee: { en: "In BOTH mode, the polling relay and the CDC consumer can apply the same changes duplicated and out of order: the Redis fence never decreases, a stale in-flight rebuild is rejected, and both replicas end at the final revision.", zh: "在 BOTH 模式下，轮询中继与 CDC 消费者可以重复且乱序地应用同样的变更：Redis 栅栏从不降低，正在进行的过期重建被拒绝，两个副本最终都停在最终修订号。" },
      withoutImplementation: { en: "A non-monotonic invalidation (plain SET of the fence) would let the relay's revision-13 write be followed by the consumer's 12 → the fence would go down and a stale rebuild could populate.", zh: "非单调的失效（直接 SET 栅栏）会让中继写入 13 之后又被消费者写入 12 → 栅栏下降，过期重建就可能回填。" },
      whyNecessary: { en: "BOTH is the migration and rollback mode; it is only safe if two independent invalidation sources cannot harm each other.", zh: "BOTH 是迁移和回滚模式；只有当两个独立的失效来源互不伤害时它才安全。" },
      realDeps: { en: "Real Redis and PostgreSQL (with the revision trigger and the cache outbox), two cache stacks (two \"replicas\"), the real `CdcCacheInvalidationConsumer` and parser, the relay draining the outbox.", zh: "真实 Redis 与 PostgreSQL（带修订号触发器和缓存 outbox）、两个缓存栈（两个“副本”）、真实的 `CdcCacheInvalidationConsumer` 与解析器、负责排空 outbox 的中继。" },
      mockedDeps: { en: "No Kafka: CDC records are fed to `cdc.handle(...)` directly, in a scripted order.", zh: "没有 Kafka：CDC 记录按脚本化的顺序直接喂给 `cdc.handle(...)`。" },
      dataSetup: { en: "One event cached on both stacks at revision 1; a rebuild loaded at revision 1 and kept \"in flight\"; 12 real commits bring the revision to 13.", zh: "一个活动在两个栈上以修订号 1 缓存；一个以修订号 1 加载并保持“进行中”的重建；12 次真实提交把修订号推到 13。" },
      concurrencyControl: { en: "Deterministic interleaving: CDC(9→10), CDC(11→12), CDC(10→11), RELAY, CDC(11→12), CDC(12→13), RELAY — the fence is checked after every step.", zh: "确定性的交错：CDC(9→10)、CDC(11→12)、CDC(10→11)、RELAY、CDC(11→12)、CDC(12→13)、RELAY——每一步后都检查栅栏。" },
      operation: { en: "Run the sequence, then try to populate the stale rebuild and read through both replicas.", zh: "执行序列，然后尝试回填过期重建，并通过两个副本读取。" },
      assertions: { en: "Fence never decreased at any step; final fence 13; stale populate → `STALE_VERSION` in L2 and refused in L1; the other replica's L1 watermark reaches 13 via Pub/Sub; the next reads rebuild `title-13` at revision 13 on both replicas.", zh: "任何一步栅栏都没有下降；最终栅栏为 13；过期回填 → L2 返回 `STALE_VERSION`、L1 拒绝；另一个副本的 L1 水位线通过 Pub/Sub 到达 13；下一次读取在两个副本上都以修订号 13 重建出 `title-13`。" },
      whyAssertionsProve: { en: "Checking after every step (not only at the end) proves monotonicity under the exact interleaving; the stale populate proves the fence protects readers, not just counters.", zh: "每一步都检查（而不只在最后）证明了在这种确切交错下的单调性；过期回填证明栅栏保护的是读者，而不仅仅是计数器。" },
      wouldFailIf: { en: "`rc-invalidate.lua` could lower a fence, or the relay and consumer used different revision semantics.", zh: "`rc-invalidate.lua` 能降低栅栏，或中继与消费者使用不同的修订号语义。" },
      doesNotProve: { en: "Kafka delivery or consumer-group behaviour (covered by `CdcKafkaConsumerTests`), or latency.", zh: "Kafka 投递或消费者组行为（由 `CdcKafkaConsumerTests` 覆盖），也不能证明延迟。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=CdcBothModeIdempotenceTests",
      interviewAngle: { en: "\"How did you migrate from polling to CDC safely?\" — Run both; idempotent, monotonic invalidation makes duplicates harmless.", zh: "“你们是如何安全地从轮询迁移到 CDC 的？”——两者并行；幂等且单调的失效让重复无害。" },
      steps: [
        { label: { en: "Setup", zh: "准备" }, detail: { en: "Revision 1 cached on two replicas, a stale rebuild held, revision advanced to 13.", zh: "两个副本缓存修订号 1，持有一个过期重建，修订号推进到 13。" } },
        { label: { en: "Interleave", zh: "交错执行" }, detail: { en: "CDC and relay deliveries in a scripted, duplicated, reordered sequence.", zh: "按脚本化的、重复的、乱序的序列执行 CDC 与中继投递。" }, expectedState: { en: "fence non-decreasing after every step", zh: "每一步后栅栏都不下降" } },
        { label: { en: "Stale rebuild", zh: "过期重建" }, detail: { en: "Populate with revision 1 → rejected.", zh: "用修订号 1 回填 → 被拒绝。" } },
        { label: { en: "Converge", zh: "收敛" }, detail: { en: "Both replicas read title-13 at revision 13.", zh: "两个副本都读到修订号 13 的 title-13。" } },
      ],
      productionRefs: ["m12.cdc-apply", "m12.change-event-rule"],
      prereqLessons: ["m12-cdc-cache-invalidation", "m10-version-fence"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m12.wal-rollback-truefalse", category: "debezium", difficulty: "foundation", format: "truefalse", lessonId: "m12-wal-lsn-logical-decoding",
      prompt: { en: "True or false: a transaction inserts a row into `registration_domain_outbox` and then rolls back. Debezium can still publish that row to Kafka, because the insert was written to the WAL.", zh: "判断：某事务向 `registration_domain_outbox` 插入一行后回滚。由于插入已写入 WAL，Debezium 仍可能把这一行发布到 Kafka。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Logical decoding emits only committed transactions.", zh: "逻辑解码只输出已提交的事务。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "E02 verified it: inside the open transaction the outbox held 1 row; after the rollback 0 Kafka records, 0 intents.", zh: "E02 验证过：未提交事务内 outbox 有 1 行；回滚后 0 条 Kafka 记录、0 条意图。" } },
      ],
      hints: [{ en: "What does a decoder wait for before emitting a transaction?", zh: "解码器在输出一个事务之前要等待什么？" }],
      explanation: { en: "This is the property that makes the outbox atomic: an event exists in Kafka only if the business transaction committed.", zh: "这正是让 outbox 具备原子性的性质：只有业务事务提交了，事件才会出现在 Kafka 中。" },
      refs: ["m12.compose-postgres"],
    },
    {
      id: "q.m12.replica-identity-predict", category: "debezium", difficulty: "intermediate", format: "predict", lessonId: "m12-wal-lsn-logical-decoding",
      prompt: { en: "Imagine `group_events` still had the DEFAULT replica identity. A registration changes only `seats_taken`. What does the CDC consumer do with the update record?", zh: "假设 `group_events` 仍是 DEFAULT replica identity。一笔报名只改变了 `seats_taken`。CDC 消费者会如何处理这条更新记录？" },
      options: [
        { id: "a", text: { en: "Skips it as irrelevant", zh: "作为无关记录跳过" }, correct: false, why: { en: "To know it is irrelevant it must compare revisions, but there is no old row.", zh: "要判断无关必须比较修订号，但没有旧行。" } },
        { id: "b", text: { en: "Invalidates to after.revision, because an update without an old row is treated as relevant", zh: "失效到 after.revision，因为没有旧行的更新被视为相关" }, correct: true, why: { en: "`anUpdateWithoutAnOldRowInvalidates`: the safe choice when relevance cannot be determined.", zh: "`anUpdateWithoutAnOldRowInvalidates`：在无法判断相关性时的安全选择。" } },
        { id: "c", text: { en: "Sends it to the DLT", zh: "送入 DLT" }, correct: false, why: { en: "An update without `before` is valid; only a delete without the old revision is invalid.", zh: "没有 `before` 的更新是合法的；只有没有旧修订号的删除才非法。" } },
      ],
      hints: [{ en: "What is `beforeRevision` when there is no old row?", zh: "没有旧行时 `beforeRevision` 是什么？" }],
      explanation: { en: "Without REPLICA IDENTITY FULL every seat change would invalidate the cache — correct but wasteful. V5 sets FULL so seat changes are recognised and skipped.", zh: "没有 REPLICA IDENTITY FULL 时，每次座位变化都会让缓存失效——正确但浪费。V5 设置了 FULL，让座位变化被识别并跳过。" },
      refs: ["m12.change-event-rule", "m12.v5-replica-identity"],
      testIds: ["DebeziumChangeParserTests#anUpdateWithoutAnOldRowInvalidates"],
    },
    {
      id: "q.m12.slot-vs-publication", category: "debezium", difficulty: "intermediate", format: "multi", lessonId: "m12-slots-publications",
      prompt: { en: "Which statements about this project's slots and publications are correct? (Select all.)", zh: "关于本项目复制槽与 Publication 的哪些说法是正确的？（多选）" },
      options: [
        { id: "a", text: { en: "`dbz_outbox_pub` publishes INSERT only, so retention DELETEs never reach Debezium", zh: "`dbz_outbox_pub` 只发布 INSERT，所以保留期的 DELETE 永远不会到达 Debezium" }, correct: true, why: { en: "`WITH (publish = 'insert')` in init-cdc.sql.", zh: "init-cdc.sql 中的 `WITH (publish = 'insert')`。" } },
        { id: "b", text: { en: "Both connectors share one slot", zh: "两个连接器共用一个复制槽" }, correct: false, why: { en: "`dbz_cache_slot` and `dbz_outbox_slot`, one per connector.", zh: "`dbz_cache_slot` 和 `dbz_outbox_slot`，每个连接器一个。" } },
        { id: "c", text: { en: "PostgreSQL keeps WAL after a slot's restart_lsn until the reader confirms it", zh: "PostgreSQL 会保留复制槽 restart_lsn 之后的 WAL，直到读者确认" }, correct: true, why: { en: "That is what `retained_bytes` measures.", zh: "这正是 `retained_bytes` 测量的内容。" } },
        { id: "d", text: { en: "The publications are created by Debezium automatically", zh: "Publication 由 Debezium 自动创建" }, correct: false, why: { en: "`publication.autocreate.mode: disabled`; init-cdc.sql creates them.", zh: "`publication.autocreate.mode: disabled`；由 init-cdc.sql 创建。" } },
        { id: "e", text: { en: "In the current code the slots are created by the connectors on first start", zh: "在当前代码中，复制槽由连接器在首次启动时创建" }, correct: true, why: { en: "Stated in init-cdc.sql; the design doc's claim otherwise is outdated.", zh: "init-cdc.sql 中明确写了；设计文档的相反说法已过时。" } },
      ],
      hints: [{ en: "Publication = filter, slot = bookmark.", zh: "Publication = 过滤器，复制槽 = 书签。" }],
      explanation: { en: "The publication decides what can be decoded; the slot holds the position and pins WAL. One slot per connector keeps the pipelines independent.", zh: "Publication 决定什么可以被解码；复制槽持有位置并固定 WAL。每个连接器一个复制槽让两条管道相互独立。" },
      refs: ["m12.init-cdc-publications", "m12.init-cdc-role", "m12.connector-cache"],
    },
    {
      id: "q.m12.slot-drop", category: "debezium", difficulty: "l4", format: "decision", lessonId: "m12-slots-publications",
      prompt: { en: "`RetainedWalGrowthHigh` (warning) fires for `dbz_outbox_slot`: retained WAL is 30 % of the 2 GB cap. What do you do first?", zh: "`dbz_outbox_slot` 触发了 `RetainedWalGrowthHigh`（警告）：保留的 WAL 达到 2 GB 上限的 30 %。你首先做什么？" },
      options: [
        { id: "a", text: { en: "Drop the slot to free the WAL", zh: "删除复制槽以释放 WAL" }, correct: false, why: { en: "Loses the position; changes in the gap never reach Kafka. Forbidden by the runbook.", zh: "会丢失位置；间隙中的变更永远到不了 Kafka。runbook 禁止这样做。" } },
        { id: "b", text: { en: "Raise max_slot_wal_keep_size", zh: "调大 max_slot_wal_keep_size" }, correct: false, why: { en: "Hides the cause and risks the disk.", zh: "掩盖原因，并让磁盘面临风险。" } },
        { id: "c", text: { en: "Find out why the reader is not confirming: connector/task state AND slot `active`, then restore the connector", zh: "查明读者为何没有确认：连接器/任务状态以及复制槽 `active`，然后恢复连接器" }, correct: true, why: { en: "Runbook 4.3: the cause is almost always a stopped or non-streaming connector (4.1, 4.2).", zh: "runbook 4.3：原因几乎总是连接器停止或没在流式传输（4.1、4.2）。" } },
        { id: "d", text: { en: "Delete the connector offsets so it starts fresh", zh: "删除连接器 offset，让它重新开始" }, correct: false, why: { en: "Forces a re-snapshot; never a shortcut.", zh: "会强制重新快照；绝不是捷径。" } },
      ],
      hints: [{ en: "Retained WAL is a symptom; the slot has no reader.", zh: "保留的 WAL 是症状；复制槽没有读者。" }],
      explanation: { en: "Act on the reader long before the cap. At 2 GB the slot is invalidated and a planned re-snapshot becomes necessary.", zh: "在达到上限之前很早就要处理读者。到 2 GB 时复制槽会作废，就必须有计划地重新快照。" },
      refs: ["m12.alerts-slot", "m12.compose-postgres"],
    },
    {
      id: "q.m12.slot-interview", category: "debezium", difficulty: "l5", format: "open", lessonId: "m12-slots-publications",
      prompt: { en: "Interview: \"What is a replication slot, and what can go wrong with it in production?\"", zh: "面试：“什么是复制槽？它在生产环境中可能出什么问题？”" },
      hints: [{ en: "Bookmark that pins WAL; disk; invalidation; monitoring.", zh: "固定 WAL 的书签；磁盘；作废；监控。" }],
      explanation: { en: "Name the durable position, WAL retention, the cap and its trade-off, heartbeats, monitoring, and \"never drop a slot\".", zh: "说出持久位置、WAL 保留、上限及其取舍、心跳、监控，以及“绝不删除复制槽”。" },
      rubric: [
        { en: "Durable reader position (restart_lsn, confirmed_flush_lsn); survives connector restarts", zh: "持久的读者位置（restart_lsn、confirmed_flush_lsn）；能扛住连接器重启" },
        { en: "Pins WAL: a stopped reader makes WAL and disk grow", zh: "固定 WAL：读者停止会让 WAL 和磁盘增长" },
        { en: "max_slot_wal_keep_size caps it but invalidates the slot (position lost)", zh: "max_slot_wal_keep_size 能限制它，但会作废复制槽（位置丢失）" },
        { en: "Idle captured table needs a heartbeat to advance", zh: "被捕获的表空闲时需要心跳才能前进" },
        { en: "Monitor active, lag and retained bytes; RUNNING connector ≠ active slot", zh: "监控 active、lag 与保留字节数；连接器 RUNNING ≠ 复制槽 active" },
      ],
      commonMistakes: [
        { en: "Recommending to drop and recreate the slot", zh: "建议删除并重建复制槽" },
        { en: "Monitoring only connector status", zh: "只监控连接器状态" },
      ],
      modelAnswer: {
        en: "\"A slot is the consumer's durable position in the WAL. PostgreSQL keeps all WAL after the slot's restart LSN until the reader confirms, which is why Debezium can be down for a while and still deliver every change — we measured a sixty-second outage with all fifty-one events delivered afterwards. The danger is the same property: a dead or stuck reader makes WAL grow until the disk fills. So we cap it at two gigabytes, knowing the slot gets invalidated beyond that, alert on retained WAL at twenty-five and fifty percent of the cap, and alert on lag. Idle slots need a heartbeat query so they advance. And from our incident: a connector can say RUNNING while its slot is inactive, so you have to watch the slot itself — that alert is still on our to-do list.\"",
        zh: "复制槽是消费者在 WAL 中的持久位置。PostgreSQL 会保留复制槽 restart LSN 之后的所有 WAL，直到读者确认，所以 Debezium 停一段时间后仍能投递每个变更——我们测过 60 秒故障，之后 51 个事件全部投递。危险也来自同一个性质：死掉或卡住的读者会让 WAL 增长到磁盘写满。所以我们把它限制在 2 GB，并清楚超过后复制槽会作废；对保留 WAL 在上限 25 % 和 50 % 时告警，对 lag 告警。空闲的复制槽需要心跳查询才能前进。还有我们事故中的教训：连接器可能显示 RUNNING 而复制槽却不活动，所以必须监控复制槽本身——这条告警还在待办清单上。",
      },
      followUps: [
        { en: "How do you recover a slot that was invalidated?", zh: "如何恢复一个已作废的复制槽？" },
        { en: "Why one slot per connector?", zh: "为什么每个连接器一个复制槽？" },
      ],
      refs: ["m12.slot-exporter", "m12.compose-postgres", "m12.alerts-slot"],
    },
    {
      id: "q.m12.dbz-order", category: "debezium", difficulty: "intermediate", format: "order", lessonId: "m12-debezium-kafka-connect",
      prompt: { en: "Order the steps of a title change travelling to the CDC consumer.", zh: "按顺序排列一次标题变更传到 CDC 消费者的步骤。" },
      orderItems: [
        { en: "UPDATE commits; the BEFORE trigger advanced revision 1 → 2", zh: "UPDATE 提交；BEFORE 触发器把修订号从 1 推进到 2" },
        { en: "The change (with the old row) is in the WAL", zh: "变更（带旧行）写入 WAL" },
        { en: "pgoutput decodes it through dbz_cache_slot (filtered by dbz_cache_pub)", zh: "pgoutput 通过 dbz_cache_slot 解码（经 dbz_cache_pub 过滤）" },
        { en: "Debezium writes an op=u envelope to otc.public.group_events, key {\"id\": …}", zh: "Debezium 把 op=u 信封写入 otc.public.group_events，key 为 {\"id\": …}" },
        { en: "Connect flushes the source offset to connect-offsets and confirms the LSN", zh: "Connect 把源 offset 刷新到 connect-offsets 并确认 LSN" },
        { en: "One replica in group cache-invalidation polls and applies the record", zh: "cache-invalidation 组中的一个副本拉取并应用该记录" },
      ],
      hints: [{ en: "The offset flush follows the Kafka write (every 5 s).", zh: "offset 刷新在写入 Kafka 之后（每 5 秒一次）。" }],
      explanation: { en: "The offset flush can happen before or after the consumer reads; what matters is that it follows the Kafka write, so a restart replays rather than loses.", zh: "offset 刷新可能在消费者读取之前或之后发生；关键在于它在写入 Kafka 之后，所以重启时是重放而不是丢失。" },
      refs: ["m12.compose-connect", "m12.connector-cache"],
    },
    {
      id: "q.m12.dbz-op-predict", category: "debezium", difficulty: "intermediate", format: "predict", lessonId: "m12-debezium-kafka-connect",
      prompt: { en: "A group event at revision 2 is deleted. With `tombstones.on.delete: true`, which records arrive on `otc.public.group_events`, and what does the consumer do?", zh: "一个修订号为 2 的活动被删除。在 `tombstones.on.delete: true` 下，`otc.public.group_events` 上会出现哪些记录？消费者如何处理？" },
      options: [
        { id: "a", text: { en: "One record op=d; invalidate to revision 2", zh: "一条 op=d 记录；失效到修订号 2" }, correct: false, why: { en: "Missing the tombstone, and the deletion protocol uses old revision + 1.", zh: "漏了墓碑，而且删除协议使用旧修订号 + 1。" } },
        { id: "b", text: { en: "op=d (invalidate to 3), then a null-valued tombstone (counted, ignored)", zh: "op=d（失效到 3），然后是一条 value 为 null 的墓碑（计数后忽略）" }, correct: true, why: { en: "Delete → before.revision + 1 = 3; the tombstone is `ParsedRecord.Tombstone`.", zh: "删除 → before.revision + 1 = 3；墓碑是 `ParsedRecord.Tombstone`。" } },
        { id: "c", text: { en: "Only a tombstone; the consumer deletes L2", zh: "只有一条墓碑；消费者删除 L2" }, correct: false, why: { en: "Debezium emits the delete record first; the tombstone changes nothing in the cache.", zh: "Debezium 先输出删除记录；墓碑对缓存不做任何改变。" } },
      ],
      hints: [{ en: "Look at `case DELETE -> OptionalLong.of(Math.addExact(beforeRevision, 1L))`.", zh: "看 `case DELETE -> OptionalLong.of(Math.addExact(beforeRevision, 1L))`。" }],
      explanation: { en: "The captured samples show exactly this pair (offsets 76 and 77). Revision + 1 removes the entry and rejects an in-flight rebuild of revision 2.", zh: "捕获的样本恰好展示了这一对记录（offset 76 和 77）。修订号 + 1 会删除条目，并拒绝正在进行的修订号 2 的重建。" },
      refs: ["m12.change-event-rule", "m12.connector-cache"],
      testIds: ["DebeziumChangeParserTests#aDeleteInvalidatesToTheOldRevisionPlusOne", "CdcKafkaConsumerTests#aTombstoneIsIgnoredCountedAndCommitted"],
    },
    {
      id: "q.m12.dbz-interview", category: "debezium", difficulty: "l5", format: "open", lessonId: "m12-debezium-kafka-connect",
      prompt: { en: "Interview: \"Kafka Connect restarts. What happens to Debezium, and can your consumers see duplicates?\"", zh: "面试：“Kafka Connect 重启了。Debezium 会怎样？你的消费者会看到重复吗？”" },
      hints: [{ en: "Offsets topic, flush interval, slot, snapshot.", zh: "offset Topic、刷新间隔、复制槽、快照。" }],
      explanation: { en: "It resumes from connect-offsets without a snapshot; up to ~5 s may be re-emitted; consumers are idempotent.", zh: "它从 connect-offsets 继续，不做快照；最多约 5 秒的变更可能被重新输出；消费者是幂等的。" },
      rubric: [
        { en: "Source offsets live in the compacted connect-offsets topic; the slot keeps the WAL", zh: "源 offset 存于压缩的 connect-offsets Topic；复制槽保留 WAL" },
        { en: "Restart resumes from the stored offset; no new snapshot (verified log line)", zh: "重启从已存储的 offset 继续；不做新快照（已验证的日志行）" },
        { en: "Offsets flushed every 5 s → records after the last flush are re-emitted (at-least-once)", zh: "offset 每 5 秒刷新 → 最后一次刷新后的记录会被重新输出（至少一次）" },
        { en: "Consumers idempotent: monotonic fence (CDC), inbox (domain events)", zh: "消费者是幂等的：单调栅栏（CDC）、inbox（领域事件）" },
        { en: "Caveat: slot released only at the next real change; RUNNING may not mean streaming", zh: "注意：复制槽只在下一次真实变更时释放；RUNNING 不一定代表在流式传输" },
      ],
      commonMistakes: [
        { en: "Saying Debezium guarantees no duplicates", zh: "说 Debezium 保证没有重复" },
        { en: "Thinking a restart re-snapshots the table", zh: "以为重启会重新快照整张表" },
      ],
      modelAnswer: {
        en: "\"Connect keeps each source connector's offset — essentially the LSN it has processed — in the compacted connect-offsets topic, and the slot keeps the WAL. On restart the task reads its stored offset and resumes; we checked the log says a completed snapshot was found and no snapshot is executed, and the topic end offsets didn't change. But offsets are flushed every five seconds, so anything written after the last flush is emitted again — Debezium is at-least-once. That's fine because both consumers are idempotent: the cache fence never goes down, and the notification inbox rejects a repeated event id. One subtlety: after a restart the slot only advances at the next real change, and a connector can report RUNNING while its slot is inactive, so we verify the slot.\"",
        zh: "Connect 把每个源连接器的 offset——本质上是它已处理的 LSN——保存在压缩的 connect-offsets Topic 中，复制槽保留 WAL。重启时任务读取已存储的 offset 并继续；我们验证过日志显示找到了已完成的快照、不执行快照，Topic 末端 offset 也没变。但 offset 每 5 秒刷新一次，所以最后一次刷新后写出的内容会被再次输出——Debezium 是至少一次。这没问题，因为两个消费者都是幂等的：缓存栅栏从不下降，通知 inbox 拒绝重复的事件 id。一个细节：重启后复制槽只在下一次真实变更时前进，而连接器可能显示 RUNNING 而复制槽不活动，所以我们会校验复制槽。",
      },
      followUps: [
        { en: "What if the connect-offsets topic were lost?", zh: "如果 connect-offsets Topic 丢失了会怎样？" },
        { en: "How would you shorten the duplicate window, and at what cost?", zh: "如何缩短重复窗口？代价是什么？" },
      ],
      refs: ["m12.compose-connect", "m12.connector-cache"],
    },
    {
      id: "q.m12.cdc-irrelevant", category: "debezium", difficulty: "intermediate", format: "predict", lessonId: "m12-cdc-cache-invalidation",
      prompt: { en: "The consumer receives the captured `update-seats` record (before.revision 2, after.revision 2, seats_taken 0 → 1). What happens?", zh: "消费者收到捕获的 `update-seats` 记录（before.revision 2、after.revision 2、seats_taken 0 → 1）。会发生什么？" },
      options: [
        { id: "a", text: { en: "L1 cleared, fence stays 2, Pub/Sub published", zh: "清除 L1，栅栏保持 2，发布 Pub/Sub" }, correct: false, why: { en: "Nothing is touched for an irrelevant change.", zh: "无关变更不会碰任何东西。" } },
        { id: "b", text: { en: "Counted as `irrelevant`, nothing invalidated, offset acknowledged", zh: "计为 `irrelevant`，什么都不失效，offset 被确认" }, correct: true, why: { en: "`revision.isEmpty()` → `metrics.record(op, \"irrelevant\")` and return; then ack.", zh: "`revision.isEmpty()` → `metrics.record(op, \"irrelevant\")` 并返回；随后 ack。" } },
        { id: "c", text: { en: "Sent to the DLT because the revision did not change", zh: "因为修订号未变而被送入 DLT" }, correct: false, why: { en: "An unchanged revision is valid and expected.", zh: "修订号不变是合法且预期内的。" } },
      ],
      hints: [{ en: "Seat counts are not part of the cached static detail.", zh: "座位数不属于被缓存的静态详情。" }],
      explanation: { en: "Every registration produces one such record (E18: 100 registrations → 100 irrelevant, 0 applied). The relevance decision is why REPLICA IDENTITY FULL exists.", zh: "每笔报名都会产生一条这样的记录（E18：100 笔报名 → 100 条无关、0 条应用）。这种相关性判断正是 REPLICA IDENTITY FULL 存在的原因。" },
      refs: ["m12.sample-update-seats", "m12.cdc-apply"],
      testIds: ["CdcKafkaConsumerTests#anIrrelevantChangeIsSkippedCountedAndCommitted"],
    },
    {
      id: "q.m12.cdc-latency-claim", category: "performance", difficulty: "l4", format: "truefalse", lessonId: "m12-cdc-cache-invalidation",
      prompt: { en: "True or false: the lab showed that CDC invalidation is faster than the 200 ms polling relay, so the résumé can say \"CDC reduced invalidation latency\".", zh: "判断：实验表明 CDC 失效比 200 ms 轮询中继更快，所以简历上可以写“CDC 降低了失效延迟”。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "E15's final run is INCONCLUSIVE: CDC − relay +4.8 ms, CI −2.2..+17.3, per-pair differences change sign.", zh: "E15 的最终运行结论为 INCONCLUSIVE：CDC − 中继 = +4.8 ms，置信区间 −2.2..+17.3，各对差异符号不一。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "The supported claim is about work: outbox scans 11.75/s → 0.1/s, at the cost of running Kafka, Connect and a slot.", zh: "有证据支持的声明是关于工作量的：outbox 扫描从 11.75/s 降到 0.1/s，代价是要运行 Kafka、Connect 和复制槽。" } },
      ],
      hints: [{ en: "Does the confidence interval contain zero?", zh: "置信区间包含 0 吗？" }],
      explanation: { en: "Both paths have a ~100 ms floor on this machine; a few milliseconds are inside run-to-run noise. Keep OUTBOX_RELAY as default and claim no latency win.", zh: "两条路径在这台机器上都有约 100 ms 的下限；几毫秒的差异落在运行间的噪声里。保持 OUTBOX_RELAY 为默认值，不声称延迟优势。" },
      refs: ["m12.cdc-mode-condition"],
    },
    {
      id: "q.m12.cdc-interview", category: "debezium", difficulty: "l5", format: "open", lessonId: "m12-cdc-cache-invalidation",
      prompt: { en: "Interview: \"Trace one database change through your CDC pipeline into every replica's cache. Where can it fail, and what happens?\"", zh: "面试：“追踪一次数据库变更经过你的 CDC 管道进入每个副本缓存的全过程。哪里可能失败？失败时会怎样？”" },
      hints: [{ en: "Trigger, WAL, slot, Debezium, topic/key, group, apply order, ack.", zh: "触发器、WAL、复制槽、Debezium、Topic/key、组、应用顺序、ack。" }],
      explanation: { en: "A complete trace plus failure handling at the Redis step and the honest latency result.", zh: "完整的链路，加上 Redis 环节的故障处理以及诚实的延迟结论。" },
      rubric: [
        { en: "Trigger advances revision; REPLICA IDENTITY FULL puts the old row in the WAL", zh: "触发器推进修订号；REPLICA IDENTITY FULL 把旧行写入 WAL" },
        { en: "Slot + pgoutput + Debezium → topic keyed by event id", zh: "复制槽 + pgoutput + Debezium → 以活动 id 为 key 的 Topic" },
        { en: "One group member: L1, then rc-invalidate (monotonic fence), then Pub/Sub, then ack", zh: "组内一个成员：L1，然后 rc-invalidate（单调栅栏），然后 Pub/Sub，然后 ack" },
        { en: "Redis down → retry forever, partition stalls, health informational", zh: "Redis 宕机 → 无限重试，分区卡住，健康仅供参考" },
        { en: "Stale rebuild rejected by the fence (E10); latency vs relay INCONCLUSIVE (E15)", zh: "过期重建被栅栏拒绝（E10）；与中继的延迟比较为 INCONCLUSIVE（E15）" },
      ],
      commonMistakes: [
        { en: "Acking before the Redis step", zh: "在 Redis 步骤之前 ack" },
        { en: "Claiming CDC is faster", zh: "声称 CDC 更快" },
      ],
      modelAnswer: {
        en: "\"An update bumps the revision via a trigger; with replica identity full the WAL record has the old row. Debezium reads it from our slot and writes an update envelope to otc.public.group_events keyed by the event id. One replica in the cache-invalidation group gets it, parses it — revision moved, so target two — and applies in a fixed order: clear its own Caffeine, run rc-invalidate to raise the Redis fence and delete the old L2 entry, then publish on Pub/Sub so the other replicas clear theirs. Only then it commits the offset. If Redis is down, L1 is already cleared, the record retries forever, and the partition stalls rather than skipping. A reader that loaded revision one gets rejected by the fence. The latency compared to our polling relay was statistically inconclusive, so I only claim it removed the polling work.\"",
        zh: "一次更新通过触发器推进修订号；由于 replica identity full，WAL 记录带有旧行。Debezium 从我们的复制槽读取它，把更新信封写入以活动 id 为 key 的 otc.public.group_events。cache-invalidation 组中的一个副本收到后解析——修订号变了，目标是 2——并按固定顺序应用：清除自己的 Caffeine，执行 rc-invalidate 抬高 Redis 栅栏并删除旧的 L2 条目，然后在 Pub/Sub 上发布让其他副本清除它们的缓存。之后才提交 offset。如果 Redis 宕机，L1 已经清除，记录无限重试，分区宁可卡住也不跳过。加载了修订号 1 的读者会被栅栏拒绝。与轮询中继相比，延迟差异在统计上没有结论，所以我只声称它去掉了轮询的工作量。",
      },
      followUps: [
        { en: "Why is the fence monotonic, and what does a delete do to it?", zh: "栅栏为什么是单调的？删除会对它做什么？" },
        { en: "How do you roll back to the relay?", zh: "如何回滚到中继？" },
      ],
      refs: ["m12.cdc-apply", "m12.cdc-consumer-doc", "m12.connector-cache"],
      testIds: ["CdcKafkaConsumerTests#aMetadataChangeRecordRaisesTheFenceAndClearsL2AndL1AndIsCommittedAfterwards"],
    },
    {
      id: "q.m12.inc-grafana", category: "troubleshooting", difficulty: "l5", format: "grafana", lessonId: "m12-wal-retention-incident",
      prompt: { en: "Dashboard 08: \"Connector status\" and \"Task status\" both show RUNNING. \"Slot active\" shows INACTIVE for both slots, and \"WAL retained by the slot (bytes)\" is rising slowly. No alert is firing. What is happening?", zh: "仪表盘 08：“Connector status”和“Task status”都显示 RUNNING。“Slot active”显示两个复制槽都为 INACTIVE，“WAL retained by the slot (bytes)”在缓慢上升。没有任何告警触发。发生了什么？" },
      options: [
        { id: "a", text: { en: "Everything is healthy; the database is just idle", zh: "一切正常；数据库只是空闲" }, correct: false, why: { en: "An idle but healthy pipeline still has active slots.", zh: "空闲但健康的管道，复制槽依然是活动的。" } },
        { id: "b", text: { en: "The connectors report RUNNING but nothing reads the slots — the case-study-7 state, which no current rule covers", zh: "连接器显示 RUNNING，但没有任何东西在读复制槽——这正是案例研究 7 的状态，目前没有规则覆盖" }, correct: true, why: { en: "Runbook 4.1: restart the Connect worker, confirm `active = t`, never drop a slot.", zh: "runbook 4.1：重启 Connect worker，确认 `active = t`，绝不删除复制槽。" } },
        { id: "c", text: { en: "The slots were invalidated by max_slot_wal_keep_size", zh: "复制槽已被 max_slot_wal_keep_size 作废" }, correct: false, why: { en: "Retained WAL is rising, so the slot is not lost; \"Slot WAL status\" would show `lost`.", zh: "保留的 WAL 在上升，所以复制槽没丢；否则“Slot WAL status”会显示 `lost`。" } },
        { id: "d", text: { en: "Kafka consumer lag is high", zh: "Kafka 消费者 lag 很高" }, correct: false, why: { en: "Consumer lag is about consumers reading Kafka; here nothing is even reaching Kafka.", zh: "消费者 lag 关乎消费者读取 Kafka；这里连 Kafka 都没有数据到达。" } },
      ],
      hints: [{ en: "Control plane says one thing, data plane another.", zh: "控制面说的是一回事，数据面说的是另一回事。" }],
      explanation: { en: "RUNNING is control-plane state. Slot activity is data-plane truth. The proposed `pg_cdc_slot_active == 0` rule would catch it within a minute.", zh: "RUNNING 是控制面状态。复制槽活动才是数据面的真相。提议中的 `pg_cdc_slot_active == 0` 规则能在一分钟内发现它。" },
      refs: ["m12.alerts-connector", "m12.alerts-slot", "m12.slot-exporter"],
    },
    {
      id: "q.m12.inc-recovery", category: "troubleshooting", difficulty: "l4", format: "recovery", lessonId: "m12-wal-retention-incident",
      prompt: { en: "After a laptop restart someone ran `scripts/demo-up.sh`. The postgres container keeps exiting; its log says a logical replication slot exists but wal_level < logical. What is the correct recovery?", zh: "笔记本重启后有人运行了 `scripts/demo-up.sh`。postgres 容器不断退出；日志说存在逻辑复制槽，但 wal_level < logical。正确的恢复方法是什么？" },
      options: [
        { id: "a", text: { en: "Drop the replication slots so PostgreSQL can start", zh: "删除复制槽，让 PostgreSQL 能启动" }, correct: false, why: { en: "Destroys the connectors' positions; never a shortcut.", zh: "会摧毁连接器的位置；绝不是捷径。" } },
        { id: "b", text: { en: "Delete the data volume and start fresh", zh: "删除数据卷重新开始" }, correct: false, why: { en: "Loses all data; the runbook forbids deleting volumes.", zh: "会丢失所有数据；runbook 禁止删除卷。" } },
        { id: "c", text: { en: "Start the stack through the full overlay compose files (which add wal_level=logical), then run events-up.sh and events-verify.sh", zh: "通过完整的叠加 compose 文件启动栈（它会加上 wal_level=logical），然后运行 events-up.sh 和 events-verify.sh" }, correct: true, why: { en: "Runbook §2: nothing is lost; the data volume is kept.", zh: "runbook §2：什么都没丢；数据卷被保留。" } },
        { id: "d", text: { en: "Edit postgresql.conf inside the container", zh: "在容器内编辑 postgresql.conf" }, correct: false, why: { en: "The container cannot start, and the setting belongs in the overlay; manual edits drift again.", zh: "容器无法启动，而且这个设置应属于叠加配置；手工修改还会再次漂移。" } },
      ],
      hints: [{ en: "Where does `wal_level=logical` come from?", zh: "`wal_level=logical` 来自哪里？" }],
      explanation: { en: "The setting lives only in `docker-compose.events.yml`. `events-up.sh` now checks `SHOW wal_level` and fails loudly if it is not logical.", zh: "这个设置只存在于 `docker-compose.events.yml` 中。`events-up.sh` 现在会检查 `SHOW wal_level`，不是 logical 时明确报错。" },
      refs: ["m12.compose-postgres", "m12.events-up-wal", "m12.compose-overlay-warning"],
    },
    {
      id: "q.m12.inc-interview", category: "troubleshooting", difficulty: "l5", format: "open", lessonId: "m12-wal-retention-incident",
      prompt: { en: "Interview: \"Tell me about an incident you handled and what you would still change.\" (Use the Connect rebalance / inactive slot incident.)", zh: "面试：“讲一次你处理过的事故，以及你仍想改进的地方。”（用 Connect Rebalance / 复制槽失活事故来回答。）" },
      hints: [{ en: "Context, symptom, misleading signal, root cause, recovery, fix, open item.", zh: "背景、症状、误导性信号、根因、恢复、修复、待办。" }],
      explanation: { en: "A STAR-style answer that is precise about what was a lab artefact and what is a product gap.", zh: "STAR 结构的回答，清楚区分哪些是实验平台的问题、哪些是产品的缺口。" },
      rubric: [
        { en: "Context: lab stack, CPU starvation from an unrelated workload, Connect rebalance", zh: "背景：实验栈，无关负载导致 CPU 被抢占，Connect 发生 Rebalance" },
        { en: "Symptom: connectors/tasks RUNNING, both slots inactive, WAL retained, no records", zh: "症状：连接器/任务为 RUNNING，两个复制槽都不活动，WAL 被保留，没有记录" },
        { en: "Misleading signal: E10 failure looked like slow CDC; actually zero records, gate auto-released", zh: "误导性信号：E10 失败看起来像 CDC 很慢；实际上没有任何记录，闸门自动释放" },
        { en: "Recovery: restart Connect, resume from offsets, no slot dropped, no snapshot", zh: "恢复：重启 Connect，从 offset 继续，没删复制槽，没做快照" },
        { en: "Fix: streaming preflight (slot active, members, modes) → BLOCKED; open: no slot-inactive alert", zh: "修复：流式传输预检（复制槽活动、成员、模式）→ BLOCKED；待办：没有复制槽失活告警" },
      ],
      commonMistakes: [
        { en: "Calling it a production incident", zh: "把它说成生产事故" },
        { en: "Claiming the gap is closed", zh: "声称缺口已经补上" },
      ],
      modelAnswer: {
        en: "\"On our lab stack, an unrelated workload starved the laptop's CPU and the Kafka Connect worker rebalanced. Afterwards both Debezium connectors and their tasks reported RUNNING, but pg_replication_slots showed both slots inactive — WAL was retained and nothing reached Kafka. It first surfaced as a failed experiment that looked like CDC taking thirty seconds; digging in, there were zero records in Kafka and the fence had been initialised by a recovery path after a lab gate timed out. Recovery was restarting the Connect container; the connectors resumed from stored offsets and we didn't drop a slot or re-snapshot. We fixed detection in the lab — every experiment now requires connector, task, active slot, group members and the right mode, or it's marked BLOCKED. What I'd still change is product monitoring: no alert fires on an inactive slot while the connector says RUNNING. The metric exists; the rule doesn't yet.\"",
        zh: "在我们的实验栈上，一个无关负载抢占了笔记本的 CPU，Kafka Connect worker 发生了 Rebalance。之后两个 Debezium 连接器及其任务都显示 RUNNING，但 pg_replication_slots 显示两个复制槽都不活动——WAL 被保留，没有任何东西到达 Kafka。它最初表现为一次失败的实验，看起来像 CDC 花了 30 秒；深入后发现 Kafka 中一条记录都没有，栅栏是实验闸门超时后由恢复路径初始化的。恢复方法是重启 Connect 容器；连接器从已存储的 offset 继续，我们没有删复制槽、没有重新快照。我们在实验平台修复了检测——现在每次实验都要求连接器、任务、活动的复制槽、组成员和正确的模式，否则判为 BLOCKED。我仍想改进的是产品监控：连接器显示 RUNNING 时，没有告警会在复制槽失活时触发。指标已经有了，规则还没写。",
      },
      followUps: [
        { en: "How would you write that alert without paging on every planned restart?", zh: "如何写这条告警，又不会在每次计划内重启时都触发？" },
        { en: "Why didn't ReplicationSlotLagHigh fire?", zh: "为什么 ReplicationSlotLagHigh 没有触发？" },
      ],
      refs: ["m12.alerts-slot", "m12.alerts-connector", "m12.slot-exporter"],
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m12.slot-vs-pub", topic: "debezium", front: { en: "Replication slot vs publication", zh: "复制槽与 Publication" }, back: { en: "Publication = which tables/operations may be decoded (filter). Slot = the reader's durable position; pins WAL until confirmed (bookmark).", zh: "Publication = 哪些表/操作可以被解码（过滤器）。复制槽 = 读者的持久位置；在确认前固定 WAL（书签）。" }, ref: "m12.init-cdc-publications", terms: ["slot", "publication"] },
    { id: "fc.m12.lag-vs-retained", topic: "debezium", front: { en: "Slot lag_bytes vs retained_bytes", zh: "复制槽 lag_bytes 与 retained_bytes" }, back: { en: "lag = current LSN − confirmed_flush_lsn (unconfirmed). retained = current LSN − restart_lsn (WAL PostgreSQL must keep).", zh: "lag = 当前 LSN − confirmed_flush_lsn（未确认部分）。retained = 当前 LSN − restart_lsn（PostgreSQL 必须保留的 WAL）。" }, ref: "m12.slot-exporter" },
    { id: "fc.m12.replica-identity-full", topic: "debezium", front: { en: "Why REPLICA IDENTITY FULL on group_events?", zh: "为什么 group_events 要设置 REPLICA IDENTITY FULL？" }, back: { en: "So UPDATE records carry the old row; the consumer compares revisions and skips seat-only changes. Cost ≈ +168 B WAL per registration (E18).", zh: "让 UPDATE 记录带上旧行；消费者比较修订号并跳过只有座位变化的变更。代价约为每笔报名多 168 B WAL（E18）。" }, ref: "m12.v5-replica-identity" },
    { id: "fc.m12.running-not-streaming", topic: "troubleshooting", front: { en: "Connector RUNNING — is CDC working?", zh: "连接器是 RUNNING——CDC 就在工作吗？" }, back: { en: "Not necessarily. Check `pg_cdc_slot_active`, slot lag and records arriving. Case study 7: RUNNING with inactive slots. No alert covers it yet.", zh: "不一定。要检查 `pg_cdc_slot_active`、复制槽 lag 以及记录是否到达。案例研究 7：RUNNING 但复制槽不活动。目前还没有告警覆盖它。" }, ref: "m12.alerts-slot" },
    { id: "fc.m12.never-drop", topic: "debezium", front: { en: "Why never drop a lagging slot?", zh: "为什么绝不删除落后的复制槽？" }, back: { en: "The slot is the connector's position. Dropping it loses the changes in the gap (or forces a re-snapshot). Fix the reader instead.", zh: "复制槽就是连接器的位置。删除它会丢失间隙中的变更（或被迫重新快照）。应该修复读者。" }, ref: "m12.compose-postgres" },
    { id: "fc.m12.offset-flush", topic: "debezium", front: { en: "Why is Debezium at-least-once here?", zh: "为什么这里的 Debezium 是至少一次？" }, back: { en: "Connect flushes source offsets every 5 s; records written after the last flush are re-emitted after a restart.", zh: "Connect 每 5 秒刷新源 offset；最后一次刷新后写出的记录在重启后会被重新输出。" }, ref: "m12.compose-connect" },
    { id: "fc.m12.delete-plus-one", topic: "caching", front: { en: "Deletion protocol: what revision does a delete invalidate to?", zh: "删除协议：删除记录会失效到哪个修订号？" }, back: { en: "before.revision + 1 — removes the entry and makes an in-flight rebuild of the old revision be rejected, without lowering the fence. A delete without before.revision goes to the DLT.", zh: "before.revision + 1——删除条目，并让正在进行的旧修订号重建被拒绝，且不降低栅栏。没有 before.revision 的删除会进入 DLT。" }, ref: "m12.change-event-rule" },
    { id: "fc.m12.wal-drift", topic: "troubleshooting", front: { en: "PostgreSQL refuses to start: \"logical replication slot … exists, but wal_level < logical\"", zh: "PostgreSQL 拒绝启动：“logical replication slot … exists, but wal_level < logical”" }, back: { en: "It was recreated without the events overlay. Start through the full overlay, then events-up.sh / events-verify.sh. Do not drop slots or volumes.", zh: "它在没有 events 叠加配置的情况下被重建了。通过完整叠加配置启动，然后运行 events-up.sh / events-verify.sh。不要删除复制槽或卷。" }, ref: "m12.events-up-wal" },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m12-wal", en: "WAL (write-ahead log)", zh: "预写日志（WAL）", definition: { en: "PostgreSQL's sequential log of every change, written before data files; the source of crash recovery, replication and CDC.", zh: "PostgreSQL 记录每次变更的顺序日志，先于数据文件写入；是崩溃恢复、复制和 CDC 的来源。" }, projectExample: { en: "Debezium reads `activity_db`'s WAL through two slots; `wal_level=logical` comes from the events overlay.", zh: "Debezium 通过两个复制槽读取 `activity_db` 的 WAL；`wal_level=logical` 来自 events 叠加配置。" }, pronunciation: "wall", lessonIds: ["m12-wal-lsn-logical-decoding", "m12-wal-retention-incident"] },
    { id: "g.m12-lsn", en: "LSN (log sequence number)", zh: "日志序列号（LSN）", definition: { en: "A byte position in the WAL; only increases.", zh: "WAL 中的字节位置；只会增长。" }, projectExample: { en: "`source.lsn` in a Debezium record; slot metrics are LSN differences.", zh: "Debezium 记录中的 `source.lsn`；复制槽指标是 LSN 之差。" }, lessonIds: ["m12-wal-lsn-logical-decoding"] },
    { id: "g.m12-replica-identity", en: "REPLICA IDENTITY", zh: "复制标识（REPLICA IDENTITY）", definition: { en: "Table setting deciding which old-row columns are written to the WAL for UPDATE/DELETE; FULL writes the whole old row.", zh: "表级设置，决定 UPDATE/DELETE 时把旧行的哪些列写入 WAL；FULL 写入整行旧数据。" }, projectExample: { en: "V5: `ALTER TABLE group_events REPLICA IDENTITY FULL`.", zh: "V5：`ALTER TABLE group_events REPLICA IDENTITY FULL`。" }, lessonIds: ["m12-wal-lsn-logical-decoding"] },
    { id: "g.m12-replication-slot", en: "Replication slot", zh: "复制槽", definition: { en: "A server-side record of a replication reader's position; PostgreSQL retains WAL the slot has not confirmed.", zh: "服务端记录的复制读者位置；PostgreSQL 会保留该槽尚未确认的 WAL。" }, projectExample: { en: "`dbz_cache_slot`, `dbz_outbox_slot`; capped by `max_slot_wal_keep_size=2GB`.", zh: "`dbz_cache_slot`、`dbz_outbox_slot`；由 `max_slot_wal_keep_size=2GB` 限制。" }, lessonIds: ["m12-slots-publications", "m12-wal-retention-incident"] },
    { id: "g.m12-publication", en: "Publication", zh: "发布（Publication）", definition: { en: "A named set of tables (and operations) whose changes logical decoding with pgoutput may emit.", zh: "一组具名的表（及操作），使用 pgoutput 的逻辑解码可以输出它们的变更。" }, projectExample: { en: "`dbz_cache_pub` (group_events, insert/update/delete), `dbz_outbox_pub` (outbox, insert).", zh: "`dbz_cache_pub`（group_events，insert/update/delete）、`dbz_outbox_pub`（outbox，insert）。" }, lessonIds: ["m12-slots-publications"] },
    { id: "g.m12-heartbeat", en: "Debezium heartbeat (action query)", zh: "Debezium 心跳（action query）", definition: { en: "A periodic action that writes a tiny WAL message so an idle captured table's slot can advance.", zh: "周期性地写一条极小的 WAL 消息，让空闲被捕获表的复制槽能够前进。" }, projectExample: { en: "`SELECT pg_logical_emit_message(false, 'dbz-heartbeat', now()::text)` every 10 s.", zh: "每 10 秒执行 `SELECT pg_logical_emit_message(false, 'dbz-heartbeat', now()::text)`。" }, lessonIds: ["m12-slots-publications"] },
    { id: "g.m12-kafka-connect", en: "Kafka Connect", zh: "Kafka Connect", definition: { en: "A runtime for connectors that move data between Kafka and other systems; stores configs, offsets and status in Kafka topics.", zh: "运行连接器、在 Kafka 与其他系统之间搬运数据的运行时；把配置、offset 和状态存在 Kafka Topic 中。" }, projectExample: { en: "`quay.io/debezium/connect:3.5.2.Final`, group `otc-connect`, REST on 127.0.0.1:8183.", zh: "`quay.io/debezium/connect:3.5.2.Final`，组 `otc-connect`，REST 位于 127.0.0.1:8183。" }, lessonIds: ["m12-debezium-kafka-connect"] },
    { id: "g.m12-snapshot", en: "Initial snapshot (Debezium)", zh: "初始快照（Debezium）", definition: { en: "On first start the connector reads existing rows (records with op = r) before streaming the WAL.", zh: "首次启动时，连接器先读取已有的行（op = r 的记录），然后才流式读取 WAL。" }, projectExample: { en: "`snapshot.mode: initial`; a restart with stored offsets takes no new snapshot.", zh: "`snapshot.mode: initial`；带有已存储 offset 的重启不会做新快照。" }, lessonIds: ["m12-debezium-kafka-connect"] },
    { id: "g.m12-tombstone", en: "Tombstone record", zh: "墓碑记录", definition: { en: "A Kafka record with a key and a null value; marks a key as deleted for log compaction.", zh: "有 key 而 value 为 null 的 Kafka 记录；为日志压缩标记该 key 已删除。" }, projectExample: { en: "Emitted after a delete (`tombstones.on.delete: true`); the CDC consumer counts and ignores it.", zh: "在删除之后输出（`tombstones.on.delete: true`）；CDC 消费者计数后忽略。" }, lessonIds: ["m12-debezium-kafka-connect", "m12-cdc-cache-invalidation"] },
    { id: "g.m12-cdc", en: "Change data capture (CDC)", zh: "变更数据捕获（CDC）", definition: { en: "Streaming committed database changes to other systems, here by reading the WAL with Debezium.", zh: "把已提交的数据库变更流式传给其他系统，这里是用 Debezium 读取 WAL。" }, projectExample: { en: "Pipeline A: `group_events` → `otc.public.group_events` → cache invalidation.", zh: "管道 A：`group_events` → `otc.public.group_events` → 缓存失效。" }, lessonIds: ["m12-cdc-cache-invalidation"] },
    { id: "g.m12-config-drift", en: "Configuration drift", zh: "配置漂移", definition: { en: "The running environment silently diverges from the intended configuration, e.g. a service recreated without an overlay.", zh: "运行环境悄悄偏离预期配置，例如服务在没有叠加配置的情况下被重建。" }, projectExample: { en: "postgres recreated without `wal_level=logical`; Prometheus recreated without the alert rules (first E08 run FAILED).", zh: "postgres 在没有 `wal_level=logical` 的情况下被重建；Prometheus 在没有告警规则的情况下被重建（第一次 E08 运行 FAIL）。" }, lessonIds: ["m12-wal-retention-incident"] },
  ],
}

export default bundle
