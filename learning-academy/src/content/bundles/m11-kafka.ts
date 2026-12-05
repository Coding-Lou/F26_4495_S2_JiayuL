import type { ContentBundle } from "../schema"

/**
 * Module m11 — Kafka.
 * Evidence: notification-service (consumer, error handler, DLT), activity-service cdc/* (CDC consumer),
 * deploy/event-driven (single KRaft broker, topics), recorded runs E01–E18.
 * Rule of this module: separate what Kafka can do in general from what this ONE-broker lab validated.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m11-kafka-core-concepts
    {
      id: "m11-kafka-core-concepts",
      moduleId: "m11",
      order: 10,
      title: { en: "Kafka core concepts: broker, topic, partition, record, offset", zh: "Kafka 核心概念：Broker、Topic、分区、Record、Offset" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m06-streams-consumer-groups"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A registration is confirmed inside `activity-service`. A *different* service, `notification-service`, must learn that fact (\"registration R was confirmed\") and record a notification intent. Separately, every `activity-service` replica must learn when a `group_events` row changed so it can invalidate its cache.\n\nBoth needs share three properties: the message must survive a restart of the sender and the receiver, a slow or crashed receiver must be able to catch up later, and several services may want to read the same history. The registration path already uses a Redis Stream internally — so why add Kafka, and what *is* Kafka?",
        zh: "一次报名在 `activity-service` 内被确认。另一个服务 `notification-service` 必须知道这个事实（“报名 R 已确认”），并记录一条通知意图（notification intent）。另外，每个 `activity-service` 副本都必须知道 `group_events` 的某行何时发生变化，以便让缓存失效。\n\n这两个需求有三个共同点：消息要在发送方和接收方重启后依然存在；慢的或崩溃的接收方要能稍后追上；多个服务可能想读同一段历史。报名路径内部已经用了 Redis Stream——那为什么还要引入 Kafka？Kafka 到底是什么？",
      },
      prerequisiteKnowledge: {
        en: "You should know what a consumer group and an acknowledgment are from Redis Streams (*Streams and consumer groups*, m06). Kafka uses the same words with a different storage model, so pay attention to where the meaning changes.",
        zh: "你需要先从 Redis Streams（m06《Streams 与消费者组》）了解消费者组和确认（ack）的含义。Kafka 用的是同样的词，但存储模型不同，要注意含义在哪里发生了变化。",
      },
      solution: {
        en: "**Kafka is a distributed, append-only log.** The vocabulary:\n\n- **Broker** — a Kafka server process that stores data and serves clients. Production clusters run several brokers.\n- **Topic** — a named log, e.g. `events.Registration`.\n- **Partition** — a topic is split into ordered, independent sub-logs. `events.Registration` has **3 partitions** (`create-topics.sh`). Order exists **only inside one partition**.\n- **Record** — key + value + headers + timestamp. Here the key of a domain event is the registration id; the value is the JSON envelope.\n- **Offset** — the position of a record inside one partition (0, 1, 2 …). A consumer group stores, per partition, the offset of the *next* record to read: a single number, not a per-message ack list.\n- **Retention** — records are kept for a time or size, whether or not anyone read them. Here `retention.ms` is 7 days for `events.Registration` and its DLT, 1 day for the lab topics.\n- **Replication** — in a real cluster each partition has a leader and follower copies on other brokers (replication factor, in-sync replicas). **Not in this project**: the lab runs **one KRaft node that is both broker and controller**, and every topic is created with `--replication-factor 1`.\n- **Producer acks** — `acks=all` means \"the leader waits for all in-sync replicas\". Both producers configured in this repo (the `notification-service` byte producer and the Kafka Connect worker) set `acks=all` with idempotence. With replication factor 1 the only in-sync replica *is* the leader, so in this lab `acks=all` gives no more durability than `acks=1`: a lost broker disk loses data. It is still the right setting to carry into a real cluster.\n\nKafka was chosen as the **cross-service** transport (domain events and CDC), while Redis Streams stays the **internal** fulfillment queue (ADR-1; lesson *Kafka vs Redis Streams*).",
        zh: "**Kafka 是一个分布式、只追加（append-only）的日志。** 术语如下：\n\n- **Broker**——存储数据、服务客户端的 Kafka 服务器进程。生产集群会运行多个 Broker。\n- **Topic**——一个有名字的日志，例如 `events.Registration`。\n- **分区（Partition）**——Topic 被切分为多个有序且相互独立的子日志。`events.Registration` 有 **3 个分区**（`create-topics.sh`）。顺序**只在单个分区内**存在。\n- **Record**——key + value + headers + 时间戳。这里领域事件的 key 是 registration id，value 是 JSON 信封（envelope）。\n- **Offset**——记录在单个分区内的位置（0、1、2 …）。消费者组为每个分区保存“下一条要读的记录”的 offset：只是一个数字，而不是逐条消息的 ack 列表。\n- **保留（Retention）**——记录按时间或大小保留，不管有没有人读过。这里 `events.Registration` 及其 DLT 的 `retention.ms` 为 7 天，实验 Topic 为 1 天。\n- **副本（Replication）**——真实集群中每个分区有一个 leader 和位于其他 Broker 上的 follower 副本（副本因子、ISR）。**本项目没有**：实验环境只有**一个 KRaft 节点，同时充当 Broker 和 Controller**，所有 Topic 都以 `--replication-factor 1` 创建。\n- **生产者 acks**——`acks=all` 表示“leader 等待所有同步副本（ISR）确认”。本仓库里配置的两个生产者（`notification-service` 的字节生产者和 Kafka Connect worker）都设置了 `acks=all` 并开启幂等。但副本因子为 1 时，唯一的同步副本**就是** leader，所以在本实验中 `acks=all` 并不比 `acks=1` 更持久：Broker 磁盘丢了数据就丢了。不过把这个设置带到真实集群依然是对的。\n\nKafka 被选为**跨服务**的传输通道（领域事件与 CDC），而 Redis Streams 继续作为**内部**履约队列（ADR-1；见《Kafka 与 Redis Streams》）。",
      },
      solutionMermaid: `flowchart LR
  P1[Debezium otc-domain-outbox] -->|key = registration id| T
  subgraph T[topic events.Registration, RF 1]
    p0[partition 0: offsets 0..n]
    p1[partition 1: offsets 0..n]
    p2[partition 2: offsets 0..n]
  end
  T --> G[consumer group notification-service]
  G -->|commits next offset per partition| O[(__consumer_offsets)]`,
      sourceRefs: [
        {
          ref: "m11.compose-kafka",
          note: {
            en: "One container, `KAFKA_PROCESS_ROLES: broker,controller`, one voter in `KAFKA_CONTROLLER_QUORUM_VOTERS`. Every internal topic (offsets, transaction state) has replication factor 1, and `KAFKA_AUTO_CREATE_TOPICS_ENABLE: \"false\"` makes a typo in a topic name fail instead of silently creating a topic. This is a lab, and the file says so.",
            zh: "一个容器，`KAFKA_PROCESS_ROLES: broker,controller`，`KAFKA_CONTROLLER_QUORUM_VOTERS` 中只有一个投票者。所有内部 Topic（offsets、事务状态）的副本因子都是 1；`KAFKA_AUTO_CREATE_TOPICS_ENABLE: \"false\"` 让写错的 Topic 名直接失败，而不是悄悄创建一个新 Topic。这是实验环境，文件里也明确写了。",
          },
        },
        {
          ref: "m11.create-topics",
          note: {
            en: "The real topic list: CDC topic and `events.Registration` with 3 partitions, both DLTs with 1 partition, retention 7 days, 16 MiB segments so retention actually deletes data in a lab. Note `--replication-factor 1` inside `create()`.",
            zh: "真实的 Topic 清单：CDC Topic 与 `events.Registration` 各 3 个分区，两个 DLT 各 1 个分区，保留 7 天，段大小 16 MiB（这样在实验里保留策略才真的会删数据）。注意 `create()` 里的 `--replication-factor 1`。",
          },
        },
        {
          ref: "m11.producer-factory",
          note: {
            en: "The only producer of `notification-service` (used for dead letters and lab publishing): `acks=all`, `enable.idempotence=true`, short delivery and request timeouts so the error handler can react.",
            zh: "`notification-service` 唯一的生产者（用于死信和实验发布）：`acks=all`、`enable.idempotence=true`，并设置较短的投递与请求超时，以便错误处理器能及时反应。",
          },
        },
        {
          ref: "m11.topic-provisioner-doc",
          note: {
            en: "Why topic creation is off by default: a missing property must never create replication-factor-1 topics on a real cluster. Topics are provisioned by the deploy script.",
            zh: "为什么默认关闭建 Topic：缺少某个配置时，绝不能在真实集群上创建副本因子为 1 的 Topic。Topic 由部署脚本创建。",
          },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "The smallest possible producer and consumer (generic, not project code)", zh: "最小的生产者与消费者（通用示例，非项目代码）" },
          code: `// Generic Kafka client usage — NOT project code
try (var producer = new KafkaProducer<String, String>(props)) {
    // key decides the partition; value is the payload
    producer.send(new ProducerRecord<>("events.Registration", registrationId, json)).get();
}

try (var consumer = new KafkaConsumer<String, String>(consumerProps)) { // group.id = "notification-service"
    consumer.subscribe(List.of("events.Registration"));
    while (running) {
        for (ConsumerRecord<String, String> r : consumer.poll(Duration.ofMillis(500))) {
            handle(r);                       // r.partition(), r.offset(), r.key(), r.value()
        }
        consumer.commitSync();               // stores "next offset" per partition for the group
    }
}`,
        },
      ],
      recall: [
        { prompt: { en: "What exactly does a committed offset mean?", zh: "已提交的 offset 到底表示什么？" }, answer: { en: "For one consumer group and one partition: the offset of the next record the group will read. Everything before it counts as consumed. It is one number per partition, not a per-message acknowledgment.", zh: "对某个消费者组和某个分区而言：该组下一条要读取的记录的 offset。它之前的所有记录都视为已消费。它是每个分区一个数字，而不是逐条消息的确认。" } },
        { prompt: { en: "Why does `acks=all` not make this lab durable?", zh: "为什么 `acks=all` 不能让本实验环境变得持久？" }, answer: { en: "Every topic has replication factor 1 on a single broker, so the in-sync replica set is just the leader. `acks=all` then equals `acks=1`; a lost broker volume loses data. Durability through replication was never tested here.", zh: "单 Broker 上每个 Topic 的副本因子都是 1，所以 ISR 只有 leader 自己。此时 `acks=all` 等同于 `acks=1`；Broker 的卷丢了，数据就丢了。通过副本实现的持久性在这里从未被测试过。" } },
      ],
      quizIds: ["q.m11.core-rf1-acks", "q.m11.core-offset-truefalse"],
      summary: {
        keyPoints: [
          { en: "Topic → partitions → records with offsets; order only within a partition.", zh: "Topic → 分区 → 带 offset 的记录；顺序只在分区内成立。" },
          { en: "A consumer group commits one offset per partition: the next record to read.", zh: "消费者组为每个分区提交一个 offset：下一条要读的记录。" },
          { en: "Retention is time/size based, independent of consumption — that is what makes replay possible.", zh: "保留基于时间/大小，与是否被消费无关——这正是重放（replay）的基础。" },
          { en: "This lab: one KRaft node, replication factor 1, auto topic creation off.", zh: "本实验：一个 KRaft 节点、副本因子 1、关闭自动建 Topic。" },
        ],
        misconceptions: [
          { en: "\"We use acks=all, so we are durable.\" — Not with replication factor 1.", zh: "“我们用了 acks=all，所以是持久的。”——副本因子为 1 时并不是。" },
          { en: "\"Kafka guarantees order.\" — Only per partition, and only if the producer keys related records the same way.", zh: "“Kafka 保证顺序。”——只在分区内，且生产者要用相同的 key 发送相关记录。" },
          { en: "\"A consumed record is deleted.\" — Records stay until retention removes them.", zh: "“被消费的记录会被删除。”——记录会一直保留，直到保留策略删除它。" },
        ],
      },
      glossary: ["g.m11-partition", "g.m11-offset", "g.m11-replication-factor"],
      playgrounds: ["h-kafka-partitions"],
      experiments: ["E01", "E07"],
    },

    // ------------------------------------------------------------------ m11-partitions-keys-ordering
    {
      id: "m11-partitions-keys-ordering",
      moduleId: "m11",
      order: 20,
      title: { en: "Partitions, keys and ordering", zh: "分区、Key 与顺序" },
      depth: "core",
      estMinutes: 55,
      prereqs: ["m11-kafka-core-concepts"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A participant joins an event and cancels two minutes later. `activity-service` records `RegistrationConfirmed` (aggregate version 1) and then `RegistrationCancelled` (version 2) for the same registration. `notification-service` keeps a `registration_projection` row with the current status.\n\nIf the consumer applies *cancelled* first and *confirmed* second, the projection ends up **CONFIRMED** — a registration that no longer exists looks active, and a confirmation notice could go out after the cancellation. What does Kafka guarantee about order, and what must the application add?",
        zh: "一位参与者报名活动，两分钟后又取消了。`activity-service` 为同一笔报名依次记录 `RegistrationConfirmed`（聚合版本 1）和 `RegistrationCancelled`（版本 2）。`notification-service` 用 `registration_projection` 表保存当前状态。\n\n如果消费者先应用“已取消”、后应用“已确认”，投影最终会变成 **CONFIRMED**——一笔已经不存在的报名看起来仍然有效，甚至可能在取消之后再发出确认通知。Kafka 对顺序到底保证了什么？应用又必须补充什么？",
      },
      prerequisiteKnowledge: {
        en: "Topic, partition, offset (previous lesson). A hash function maps an input to a number deterministically. The aggregate idea from domain-driven design: one registration is one aggregate, with versions 1 (confirmed) and 2 (cancelled) defined in `RegistrationEventType`.",
        zh: "Topic、分区、offset（上一课）。哈希函数把输入确定性地映射成一个数字。领域驱动设计中的聚合（aggregate）概念：一笔报名就是一个聚合，`RegistrationEventType` 定义了版本 1（已确认）和版本 2（已取消）。",
      },
      naive: {
        explanation: {
          en: "The naive producer sends events without a key (or with a random key) so the load spreads evenly. Kafka's partitioner then places records of the same registration on **different partitions**. Partitions are consumed independently — by different consumers, or by one consumer in any interleaving — so the version-2 record can be processed before the version-1 record.",
          zh: "朴素的生产者不带 key（或用随机 key）发送事件，让负载分布均匀。于是 Kafka 的分区器会把同一笔报名的记录放到**不同的分区**。各分区独立消费——可能被不同消费者处理，也可能被同一个消费者以任意交错顺序处理——所以版本 2 的记录可能先于版本 1 被处理。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: no key, so no per-registration order", zh: "朴素做法：没有 key，就没有按报名的顺序" },
          code: `// NOT project code
producer.send(new ProducerRecord<>("events.Registration", null, confirmedJson));  // partition A
producer.send(new ProducerRecord<>("events.Registration", null, cancelledJson));  // maybe partition B

// consumer side: a plain overwrite, no version check
jdbc.update("UPDATE registration_projection SET status = ? WHERE registration_id = ?", status, id);`,
        },
      },
      failure: {
        explanation: {
          en: "Confirmed lands on partition 0, Cancelled on partition 2. Partition 0 is behind (a retry, a rebalance, a slower consumer). Cancelled is applied first, then Confirmed overwrites it: the projection says CONFIRMED for a cancelled registration. No single component failed — the bug is **missing ordering scope plus a blind overwrite**.",
          zh: "Confirmed 落在分区 0，Cancelled 落在分区 2。分区 0 落后了（重试、Rebalance 或消费者较慢）。先应用了 Cancelled，随后 Confirmed 覆盖了它：已取消的报名在投影里显示为 CONFIRMED。没有任何单个组件出故障——问题在于**缺少顺序范围，再加上盲目覆盖**。",
        },
        playgroundId: "h-kafka-partitions",
        mermaid: `sequenceDiagram
  participant P as Producer (no key)
  participant K0 as partition 0
  participant K2 as partition 2
  participant C as Consumer
  P->>K0: Confirmed v1
  P->>K2: Cancelled v2
  K2->>C: Cancelled v2 (applied)
  K0->>C: Confirmed v1 (overwrites!)
  Note over C: projection = CONFIRMED (wrong)`,
      },
      solution: {
        en: "Two layers, each covering what the other cannot:\n\n1. **Key by aggregate id.** The Debezium Outbox Event Router sets the Kafka key from the outbox column `aggregateid` (`transforms.outbox.table.field.event.key: aggregateid`), which is the registration id, serialized as a plain string (`StringConverter`). Kafka's default partitioner hashes the key (murmur2) modulo the partition count, so **every event of one registration lands on the same partition** and is read in append order. The lab verified that its own murmur2 computation matches the partition of a real captured Debezium record (node test). The CDC topic is keyed by the group event id (`{\"id\": …}`).\n2. **Version guard in the consumer.** The projection upsert only wins when the incoming version is strictly newer: `… WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version`. This protects against the reorderings that a key cannot prevent: a dead-letter replay appended at the end of the partition, a re-delivered older event, a manual republish.\n\nThe consumer also keeps order on failure: the error handler **retries in place** by seeking back to the failed record — there are deliberately **no retry topics**, because a retry topic would move a failed v1 behind a later v2.\n\nWhat you do **not** get: global order across registrations, or across partitions. ADR-7 says so explicitly.",
        zh: "两层保护，各自覆盖对方覆盖不到的地方：\n\n1. **按聚合 id 设置 key。** Debezium Outbox Event Router 用 outbox 列 `aggregateid`（`transforms.outbox.table.field.event.key: aggregateid`，即 registration id）作为 Kafka key，并以普通字符串序列化（`StringConverter`）。Kafka 默认分区器对 key 做哈希（murmur2）再对分区数取模，所以**同一笔报名的所有事件都落在同一个分区**，并按追加顺序被读取。实验平台验证过：它自己算出的 murmur2 分区与一条真实捕获的 Debezium 记录的分区一致（node 测试）。CDC Topic 则以活动 id（`{\"id\": …}`）为 key。\n2. **消费者里的版本守卫（version guard）。** 投影的 upsert 只有在新版本严格更大时才生效：`… WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version`。它防御的是 key 无法阻止的乱序：追加到分区末尾的死信重放、重复投递的旧事件、人工重新发布。\n\n消费者在失败时也保持顺序：错误处理器**原地重试**，通过 seek 回到失败的记录——项目刻意**不使用重试 Topic**，因为重试 Topic 会把失败的 v1 挪到后来的 v2 之后。\n\n你**得不到**的是：跨报名或跨分区的全局顺序。ADR-7 明确写了这一点。",
      },
      solutionMermaid: `flowchart LR
  O[(registration_domain_outbox<br/>aggregateid = R)] --> R[Outbox Event Router<br/>key = aggregateid]
  R -->|murmur2 R mod 3| P1[partition 1]
  P1 -->|v1 then v2, in order| C[notification-service]
  C --> U{upsert WHERE stored version < new}
  U -->|newer| W[row updated]
  U -->|older or equal| S[no change, no intent]`,
      sourceRefs: [
        {
          ref: "m13.outbox-router",
          note: {
            en: "`table.field.event.key: aggregateid` makes the registration id the record key; `route.by.field: aggregatetype` picks the topic. The key converter (in the connector file, `StringConverter`) keeps the key a plain string so the partition depends only on the id.",
            zh: "`table.field.event.key: aggregateid` 让 registration id 成为记录的 key；`route.by.field: aggregatetype` 决定 Topic。连接器文件中的 key 转换器（`StringConverter`）让 key 保持为普通字符串，于是分区只取决于这个 id。",
          },
        },
        {
          ref: "m13.inbox-doc",
          note: {
            en: "Read `UPSERT_PROJECTION`: the `WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version` clause turns a late older event into a no-op instead of an overwrite. The Javadoc also says an intent is created only when the projection row actually changed.",
            zh: "读 `UPSERT_PROJECTION`：`WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version` 子句让迟到的旧事件变成空操作，而不是覆盖。Javadoc 还说明：只有投影行真的改变时才会创建通知意图。",
          },
        },
        {
          ref: "m11.error-handler",
          note: {
            en: "The Javadoc states the ordering decision: retry in place with a seek back, \"never through retry topics\", because retry topics would reorder events of one registration.",
            zh: "Javadoc 写明了顺序上的决定：通过 seek 回退原地重试，“绝不使用重试 Topic”，因为重试 Topic 会打乱同一笔报名的事件顺序。",
          },
        },
        {
          ref: "m11.create-topics",
          note: {
            en: "Partition counts are fixed at creation (3). Adding partitions later changes `hash(key) mod N` for existing keys — a general Kafka fact worth knowing; this project never changed them.",
            zh: "分区数在创建时固定（3）。之后增加分区会改变已有 key 的 `hash(key) mod N`——这是值得了解的 Kafka 通用事实；本项目从未改动过分区数。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m11.partition-order",
        "events.test.js#kafka: murmur2 partitioning matches the partition of a real captured Debezium record",
        "InboxEventProcessorTest#versionOneTwiceIsIdempotentAndVersionsOutOfOrderConverge",
      ],
      tradeoffs: [
        {
          option: { en: "Key = registration id (chosen)", zh: "Key = registration id（本项目方案）" },
          pros: { en: "Per-registration order; load spreads across partitions even when one event is hot.", zh: "按报名有序；即使某个活动很热，负载也能分散到各分区。" },
          cons: { en: "No order across registrations of the same event (not needed: each registration is its own state machine).", zh: "同一活动的不同报名之间没有顺序（不需要：每笔报名是独立的状态机）。" },
        },
        {
          option: { en: "Key = group event id", zh: "Key = 活动 id" },
          pros: { en: "All registrations of one event ordered together.", zh: "同一活动的所有报名整体有序。" },
          cons: { en: "A flash-sale event becomes one hot partition: its whole burst is processed by one consumer thread.", zh: "秒杀式活动会变成单一热点分区：整波突发流量都由一个消费线程处理。" },
        },
        {
          option: { en: "One partition", zh: "只用一个分区" },
          pros: { en: "Total order, trivial reasoning.", zh: "全局有序，推理简单。" },
          cons: { en: "No parallelism at all; one slow record blocks everything.", zh: "完全没有并行；一条慢记录阻塞所有记录。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "A v1 record fails and is retried", zh: "v1 记录失败后被重试" }, whatHappens: { en: "The error handler seeks back to v1; v2 behind it on the same partition waits. Order is preserved at the cost of head-of-line blocking.", zh: "错误处理器 seek 回 v1；同分区中排在后面的 v2 等待。顺序得以保持，代价是队头阻塞（head-of-line blocking）。" }, recovery: { en: "Bounded retries then the DLT (or unbounded for an outage); the partition then moves on.", zh: "有限次重试后进入 DLT（数据库宕机则无限重试）；之后分区继续前进。" } },
        { stage: { en: "A dead-lettered v1 is replayed after v2 was applied", zh: "v2 已应用之后，又重放了进入死信的 v1" }, whatHappens: { en: "The replay is appended at the end of the partition, so v1 arrives after v2. The version guard updates nothing and no intent is created.", zh: "重放记录被追加到分区末尾，所以 v1 在 v2 之后到达。版本守卫不更新任何行，也不创建通知意图。" }, recovery: { en: "Nothing to do; the projection stays CANCELLED:2.", zh: "无需处理；投影保持 CANCELLED:2。" } },
        { stage: { en: "Partition count changed (hypothetical)", zh: "分区数被修改（假设场景）" }, whatHappens: { en: "New records of an existing registration may hash to a different partition than its older records still in flight.", zh: "某笔已有报名的新记录可能被哈希到与仍在途中的旧记录不同的分区。" }, recovery: { en: "The version guard still converges the projection; operationally, drain before resizing.", zh: "版本守卫仍能让投影收敛；运维上应先排空再扩分区。" } },
      ],
      recall: [
        { prompt: { en: "Which column becomes the Kafka key of a domain event, and through which setting?", zh: "领域事件的 Kafka key 来自哪一列？通过哪个配置？" }, answer: { en: "`aggregateid` (the registration id), through `transforms.outbox.table.field.event.key` of the Outbox Event Router, serialized by the `StringConverter` key converter.", zh: "`aggregateid`（registration id），通过 Outbox Event Router 的 `transforms.outbox.table.field.event.key` 配置，并由 `StringConverter` key 转换器序列化。" } },
        { prompt: { en: "Why is a version guard still needed when the key already orders one registration?", zh: "既然 key 已经保证了单笔报名的顺序，为什么还需要版本守卫？" }, answer: { en: "Because some deliveries are re-appended out of order: DLT replay, redelivery of older events, manual republish. The key orders the log; the guard makes the *effect* independent of arrival order.", zh: "因为有些投递会被乱序地重新追加：DLT 重放、旧事件的重复投递、人工重新发布。key 让日志有序；守卫让*效果*与到达顺序无关。" } },
        { prompt: { en: "Why are there no retry topics?", zh: "为什么不使用重试 Topic？" }, answer: { en: "A retry topic moves the failed record out of its partition, so later events of the same registration could overtake it. In-place retry (seek back) keeps partition order.", zh: "重试 Topic 会把失败记录移出它所在的分区，同一笔报名后续的事件就可能超过它。原地重试（seek 回退）保持了分区顺序。" } },
      ],
      quizIds: ["q.m11.part-predict-version", "q.m11.part-key-choice", "q.m11.part-interview"],
      interviewIds: ["q.m11.part-interview"],
      spoken: {
        s30: "Kafka only orders records inside a partition. We key every domain event by the registration id, so all events of one registration land on the same partition in order. On top of that the consumer only updates the projection if the event's aggregate version is newer, so a late or replayed older event can't overwrite newer state.",
        s60: "Ordering in Kafka is per partition, not global. Our outbox router uses the outbox column aggregateid, the registration id, as the record key, and the default partitioner hashes it, so confirmed and cancelled for one registration are on the same partition. We also retry in place by seeking back instead of using retry topics, because retry topics would let a later event overtake a failed one. But keys don't cover everything: a dead-letter replay is appended at the end. So the consumer upserts the projection only when the incoming aggregate version is strictly greater, and it creates a notification intent only when that row actually changed.",
        s120: "Let me separate the two guarantees. First, transport order: Kafka orders records within a partition, and the partition is chosen by hashing the key. Debezium's outbox event router takes the key from the aggregateid column, which is the registration id, so version one, confirmed, and version two, cancelled, of the same registration always go to the same partition and are read in append order. We chose the registration id rather than the group event id because a hot event would otherwise become one hot partition. Second, effect order: some deliveries are re-appended, like a dead-letter replay or a redelivered older record. So the projection upsert has a WHERE clause, stored version less than incoming version, and an intent is only inserted when the projection row changed. We test this with a real broker by publishing versions ten, twelve, eleven, twelve, thirteen for one registration and checking the final state is thirteen. What we don't have is global ordering across registrations, and we don't need it. One more detail: our retries are in place, so a failing record blocks its partition — that's head-of-line blocking we accept to keep order.",
      },
      summary: {
        keyPoints: [
          { en: "Order exists only within a partition; the key chooses the partition.", zh: "顺序只存在于分区内；key 决定分区。" },
          { en: "Domain events are keyed by registration id (`aggregateid`); CDC records by group event id.", zh: "领域事件以 registration id（`aggregateid`）为 key；CDC 记录以活动 id 为 key。" },
          { en: "The projection's `aggregate_version` guard makes effects independent of arrival order.", zh: "投影的 `aggregate_version` 守卫让效果与到达顺序无关。" },
          { en: "In-place retry (no retry topics) preserves order but blocks the partition.", zh: "原地重试（不用重试 Topic）保持顺序，但会阻塞分区。" },
        ],
        misconceptions: [
          { en: "\"Same topic means ordered.\" — Same partition does.", zh: "“同一个 Topic 就有序。”——同一个分区才有序。" },
          { en: "\"With a key we no longer need versions.\" — Replays and redeliveries can still reorder effects.", zh: "“有了 key 就不需要版本号了。”——重放和重复投递仍然会打乱效果的顺序。" },
        ],
      },
      glossary: ["g.m11-partition", "g.m11-partition-key", "g.m11-aggregate-version"],
      playgrounds: ["h-kafka-partitions"],
      experiments: ["E09", "E16"],
    },

    // ------------------------------------------------------------------ m11-consumer-groups-rebalance
    {
      id: "m11-consumer-groups-rebalance",
      moduleId: "m11",
      order: 30,
      title: { en: "Consumer groups and rebalancing", zh: "消费者组与 Rebalance" },
      depth: "core",
      estMinutes: 50,
      prereqs: ["m11-kafka-core-concepts", "m10-pubsub-cross-instance"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Two `activity-service` replicas run behind the gateway. An administrator changes an event's title. Both replicas hold the old title in their local Caffeine L1 cache. The CDC record for that change arrives on `otc.public.group_events`, and both replicas consume that topic in the consumer group `cache-invalidation`.\n\nKafka delivers the record to **one** of them. The other replica keeps serving the old title. Also: if the replica that owns a partition crashes, who takes over its records, and how long does that take?",
        zh: "网关后面运行着两个 `activity-service` 副本。管理员修改了一个活动的标题，两个副本的本地 Caffeine L1 缓存里都存着旧标题。这次修改的 CDC 记录到达 `otc.public.group_events`，两个副本都在消费者组 `cache-invalidation` 中消费这个 Topic。\n\nKafka 只把这条记录投递给其中**一个**副本。另一个副本会继续返回旧标题。还有：如果拥有某个分区的副本崩溃了，谁来接管它的记录？需要多久？",
      },
      prerequisiteKnowledge: {
        en: "Offsets and partitions (lesson 1). Redis Pub/Sub cross-instance invalidation and the L1 reconciler from m10: they are the broadcast path this lesson relies on.",
        zh: "Offset 与分区（第 1 课）。m10 中的 Redis Pub/Sub 跨实例失效和 L1 对账器：本课依赖它们作为广播路径。",
      },
      naive: {
        explanation: {
          en: "The naive belief: \"all replicas subscribe to the topic, so all replicas see every record\". With a **shared** `group.id` that is false: a consumer group is a work-sharing unit. Each partition is assigned to exactly one member, so each record is processed by one member only.",
          zh: "朴素的想法：“所有副本都订阅了这个 Topic，所以每个副本都能看到每条记录”。当它们**共用**同一个 `group.id` 时这是错的：消费者组是分摊工作的单位。每个分区只分配给一个成员，所以每条记录只被一个成员处理。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: clear only the local cache in a shared group", zh: "朴素做法：在共享组里只清本地缓存" },
          code: `// NOT project code
@KafkaListener(topics = "otc.public.group_events", groupId = "cache-invalidation")
void onChange(ConsumerRecord<byte[], byte[]> r) {
    localCaffeine.invalidate(idOf(r));   // only THIS replica's L1 — the other replica never hears about it
}`,
        },
      },
      failure: {
        explanation: {
          en: "Replica 1 owns partitions 0 and 1, replica 2 owns partition 2 (the split actually observed in the lab notes). The changed event's key hashes to partition 1. Replica 1 clears its L1; replica 2 keeps the stale title until its 15 s L1 TTL expires or the reconciler notices. A crash adds a second problem: the dead member's partitions are reassigned only after the group notices it is gone (session timeout), and records whose offsets were not committed are delivered again.",
          zh: "副本 1 拥有分区 0 和 1，副本 2 拥有分区 2（实验笔记中实际观察到的分配）。被修改活动的 key 哈希到分区 1。副本 1 清除了自己的 L1；副本 2 继续返回旧标题，直到 15 秒的 L1 TTL 过期或对账器发现差异。崩溃又带来第二个问题：只有当组发现成员已离开（会话超时）后，它的分区才会被重新分配，而 offset 尚未提交的记录会被再次投递。",
        },
        mermaid: `flowchart LR
  T[otc.public.group_events p0 p1 p2] -->|p0,p1| R1[replica 1]
  T -->|p2| R2[replica 2]
  R1 --> L1a[L1 cleared]
  R2 -.never sees the p1 record.-> L1b[L1 stale]`,
      },
      solution: {
        en: "**Use the group for what it is good at, and broadcast separately (ADR-4).** One shared group `cache-invalidation` processes each CDC record **once**. The member that receives it does the global work — raises the Redis version fence and deletes the L2 entry with `rc-invalidate.lua` — and then **publishes the revision on Redis Pub/Sub**, so every replica's `CacheInvalidationSubscriber` clears its own L1. A lost Pub/Sub message is healed by the `L1Reconciler` (3 s) and bounded by the 15 s L1 TTL (E11 measured one deliberately dropped message healed after 1792 ms).\n\nThe alternative — a unique group per replica — would also broadcast, but every replica would then read every record and race to advance the same fence.\n\n**Rebalancing.** When a member joins, leaves or stops heartbeating, the group coordinator reassigns partitions. `notification-service` sets `session.timeout.ms` to 10 s (instead of 45 s) and `heartbeat.interval.ms` to 3 s, so after an abrupt death the partitions move within about 10 s. The crash experiments measured crash-to-effect 9.3 s (E05) and crash-to-redelivery 8.4 s (E06). Because offsets are committed only after the work, the new owner re-reads every uncommitted record — at-least-once, handled by idempotency. `ConsumerRebalanceMetrics` counts assignment and revocation callbacks into `otc.consumer.rebalances`.\n\nConcurrency in this repo: `notification-service` runs **one** consumer at concurrency 1 by default; the CDC listener is fixed at concurrency 1 per JVM. Kafka Connect itself is also a group (`GROUP_ID: otc-connect`) and rebalances too — the cause of the real incident in m12.",
        zh: "**让消费者组做它擅长的事，广播另走一条路（ADR-4）。** 一个共享组 `cache-invalidation` 让每条 CDC 记录只被处理**一次**。收到记录的成员负责全局工作——用 `rc-invalidate.lua` 抬高 Redis 版本栅栏（version fence）并删除 L2 条目——然后**在 Redis Pub/Sub 上发布该修订号**，让每个副本的 `CacheInvalidationSubscriber` 清除各自的 L1。丢失的 Pub/Sub 消息由 `L1Reconciler`（3 秒）修复，并受 15 秒 L1 TTL 兜底（E11 测得：故意丢弃的一条消息在 1792 ms 后被修复）。\n\n另一种做法——每个副本一个独立的组——也能实现广播，但每个副本都要读每条记录，并争相推进同一个栅栏。\n\n**Rebalance。** 当成员加入、离开或停止心跳时，组协调者（group coordinator）会重新分配分区。`notification-service` 把 `session.timeout.ms` 设为 10 秒（而不是 45 秒）、`heartbeat.interval.ms` 设为 3 秒，所以进程突然死亡后，分区大约在 10 秒内迁移。崩溃实验测得：崩溃到生效 9.3 秒（E05），崩溃到重新投递 8.4 秒（E06）。由于 offset 只在处理完成后提交，新的拥有者会重读所有未提交的记录——至少一次（at-least-once），靠幂等性处理。`ConsumerRebalanceMetrics` 把分配与回收回调计入 `otc.consumer.rebalances`。\n\n本仓库的并发度：`notification-service` 默认只运行**一个**并发度为 1 的消费者；CDC 监听器在每个 JVM 中固定并发度为 1。Kafka Connect 本身也是一个组（`GROUP_ID: otc-connect`），也会 Rebalance——这正是 m12 中真实事故的起因。",
      },
      solutionMermaid: `flowchart LR
  T[otc.public.group_events] -->|one member per partition| C[CDC consumer on replica 1]
  C --> F[rc-invalidate.lua: fence up, L2 entry deleted]
  C --> PS[(Redis Pub/Sub)]
  PS --> S1[subscriber replica 1: clear L1]
  PS --> S2[subscriber replica 2: clear L1]
  REC[L1Reconciler 3 s + L1 TTL 15 s] -.heals a lost message.-> S2`,
      sourceRefs: [
        {
          ref: "m12.cdc-consumer-doc",
          note: {
            en: "Step 3 of the class comment: \"a Kafka consumer group delivers a record to one member only\" — which is exactly why the revision is published on Pub/Sub after the fence is raised.",
            zh: "类注释第 3 步：“Kafka 消费者组只把一条记录投递给一个成员”——这正是栅栏抬高后要在 Pub/Sub 上发布修订号的原因。",
          },
        },
        {
          ref: "m11.cdc-listener",
          note: {
            en: "`groupId = \"${activity.read-cache.invalidation.cdc.group-id:cache-invalidation}\"` — the same group on every replica, and `concurrency = \"1\"`. `idIsGroup = false` keeps the listener id from overriding the group id.",
            zh: "`groupId = \"${activity.read-cache.invalidation.cdc.group-id:cache-invalidation}\"`——每个副本用同一个组，`concurrency = \"1\"`。`idIsGroup = false` 防止监听器 id 覆盖组 id。",
          },
        },
        {
          ref: "m11.app-yaml-kafka",
          note: {
            en: "`session.timeout.ms` 10 s and `heartbeat.interval.ms` 3 s, with the comment explaining the trade: faster takeover after an abrupt death (and quicker lab experiments) versus more sensitivity to long pauses.",
            zh: "`session.timeout.ms` 为 10 秒、`heartbeat.interval.ms` 为 3 秒，注释解释了取舍：进程突然死亡后接管更快（实验也更快），代价是对长时间停顿更敏感。",
          },
          highlight: [41, 42],
        },
        {
          ref: "m11.rebalance-metrics",
          note: {
            en: "A `ConsumerAwareRebalanceListener` that only counts callbacks. Dashboard 07 shows them under \"Rebalances\".",
            zh: "一个只负责计数的 `ConsumerAwareRebalanceListener`。仪表盘 07 的“Rebalances”区域展示这些计数。",
          },
        },
      ],
      testWalkthroughIds: [
        "CdcKafkaConsumerTests#theOtherReplicasL1IsClearedThroughPubSub",
        "CdcKafkaConsumerTests#aRestartDuringAnOutageRedeliversTheRecordBecauseItsOffsetWasNeverCommitted",
        "KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
      ],
      tradeoffs: [
        {
          option: { en: "Shared group + Pub/Sub broadcast (chosen)", zh: "共享组 + Pub/Sub 广播（本项目方案）" },
          pros: { en: "Each record read and applied to Redis once; partitions spread across replicas.", zh: "每条记录只读一次、只对 Redis 应用一次；分区分散到各副本。" },
          cons: { en: "Depends on Pub/Sub, which is fire-and-forget; needs the reconciler and TTL as backstop.", zh: "依赖“发完即忘”的 Pub/Sub，需要对账器和 TTL 兜底。" },
        },
        {
          option: { en: "One group per replica", zh: "每个副本一个组" },
          pros: { en: "Kafka itself broadcasts; no Pub/Sub dependency.", zh: "Kafka 本身就实现了广播；不依赖 Pub/Sub。" },
          cons: { en: "N× reads, N replicas racing on the same fence, group ids tied to instance identity.", zh: "读取量变为 N 倍，N 个副本争抢同一个栅栏，组 id 与实例身份绑定。" },
        },
        {
          option: { en: "Short session timeout (10 s, chosen for notification-service)", zh: "较短的会话超时（10 秒，notification-service 采用）" },
          pros: { en: "Dead member detected quickly; recovery in seconds.", zh: "能快速发现死亡成员；数秒内恢复。" },
          cons: { en: "A long GC pause or a stalled VM can trigger an unnecessary rebalance.", zh: "长时间 GC 停顿或虚拟机卡顿可能触发不必要的 Rebalance。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Member crashes with uncommitted records", zh: "成员崩溃，存在未提交记录" }, whatHappens: { en: "After the session timeout the partitions go to the surviving member, which starts from the last committed offset and re-reads the uncommitted records.", zh: "会话超时后分区转给存活成员，它从最后提交的 offset 开始，重读未提交的记录。" }, recovery: { en: "Idempotent effects (inbox, monotonic fence) make the re-reads harmless.", zh: "幂等的效果（inbox、单调栅栏）让重读无害。" } },
        { stage: { en: "Pub/Sub message lost", zh: "Pub/Sub 消息丢失" }, whatHappens: { en: "The replica that did not get it keeps a stale L1 entry.", zh: "没收到消息的副本保留着过期的 L1 条目。" }, recovery: { en: "`L1Reconciler` compares against the Redis fence every 3 s; the L1 TTL of 15 s is the hard bound (E11: healed after 1792 ms).", zh: "`L1Reconciler` 每 3 秒与 Redis 栅栏比较；15 秒 L1 TTL 是硬上限（E11：1792 ms 后修复）。" } },
        { stage: { en: "Connect worker rebalances under CPU starvation", zh: "CPU 被抢占导致 Connect worker Rebalance" }, whatHappens: { en: "The real incident: connectors reported RUNNING while their slots were inactive (m12-wal-retention-incident).", zh: "真实事故：连接器显示 RUNNING，而它们的复制槽却处于非活动状态（m12-wal-retention-incident）。" }, recovery: { en: "Restart the Connect worker; never drop a slot.", zh: "重启 Connect worker；绝不删除复制槽。" } },
      ],
      recall: [
        { prompt: { en: "Why is a shared consumer group not a broadcast?", zh: "为什么共享消费者组不是广播？" }, answer: { en: "A group assigns each partition to exactly one member, so each record reaches one member. Broadcast needs either one group per receiver or a separate fan-out — here Redis Pub/Sub.", zh: "组把每个分区只分配给一个成员，所以每条记录只到达一个成员。要广播，要么每个接收者一个组，要么另设扇出通道——这里用的是 Redis Pub/Sub。" } },
        { prompt: { en: "What decides how quickly a dead consumer's partitions are reassigned in notification-service?", zh: "在 notification-service 中，什么决定了死亡消费者的分区多快被重新分配？" }, answer: { en: "`session.timeout.ms` (10 s here) with heartbeats every 3 s; measured redelivery after a crash was 8.4–9.3 s.", zh: "`session.timeout.ms`（此处 10 秒）以及每 3 秒一次的心跳；崩溃后实测的重新投递时间为 8.4–9.3 秒。" } },
      ],
      quizIds: ["q.m11.group-broadcast", "q.m11.group-rebalance-race", "q.m11.group-interview"],
      interviewIds: ["q.m11.group-interview"],
      spoken: {
        s30: "A Kafka consumer group shares work: each partition goes to one member, so each record is processed once. That's what we want for advancing the Redis fence, but not for clearing every replica's local cache. So the member that gets the CDC record raises the fence and then publishes on Redis Pub/Sub, and every replica clears its own L1.",
        s60: "Both activity-service replicas are in one consumer group, cache-invalidation. Kafka assigns partitions to members, so a record is handled by one replica only. That replica runs the Lua script that raises the version fence and deletes the L2 entry, then publishes the revision on Pub/Sub so every replica clears its Caffeine L1. A lost Pub/Sub message is healed by a reconciler every three seconds and the fifteen-second TTL. For failover we shortened the session timeout to ten seconds, so a crashed consumer's partitions move in about ten seconds, and since we commit offsets only after the work, the new owner redelivers anything uncommitted — which idempotency absorbs.",
        s120: "The key point is that a consumer group is a work-sharing mechanism, not a broadcast. With three partitions and two replicas, one replica owns two partitions and the other owns one, and we actually observed that split. For cache invalidation we need two different things: the Redis fence and L2 should be updated once, and every replica's local Caffeine should be cleared. So we use the group for the first and Redis Pub/Sub for the second — that's ADR-4. The alternative, one group per replica, would make every replica read every record and race on the same fence. Pub/Sub can lose messages, so there's a reconciler and a short L1 TTL as the bound; one experiment dropped a message on purpose and it healed in under two seconds. On rebalancing: a member that stops heartbeating is removed after the session timeout, ten seconds in notification-service, and its partitions are reassigned. Because we acknowledge only after the database commit, the new owner re-reads uncommitted records, and the inbox makes that harmless. We measured eight to nine seconds from a crash to the redelivered effect. And Kafka Connect is a group too — a Connect rebalance under CPU starvation caused our one real incident.",
      },
      summary: {
        keyPoints: [
          { en: "One partition → one member of a group; a shared group never broadcasts.", zh: "一个分区 → 组内一个成员；共享组从不广播。" },
          { en: "Fence once via the group, clear every L1 via Pub/Sub, heal via reconciler and TTL.", zh: "通过组只推进一次栅栏，通过 Pub/Sub 清除每个 L1，再由对账器和 TTL 修复。" },
          { en: "Rebalance reassigns partitions; uncommitted records are redelivered to the new owner.", zh: "Rebalance 重新分配分区；未提交的记录会重新投递给新拥有者。" },
          { en: "Session timeout trades takeover speed against false rebalances.", zh: "会话超时在接管速度与误触发 Rebalance 之间权衡。" },
        ],
        misconceptions: [
          { en: "\"More consumers than partitions means more throughput.\" — Extra members sit idle.", zh: "“消费者比分区多就能提高吞吐。”——多出来的成员只会闲置。" },
          { en: "\"Rebalance loses messages.\" — It redelivers uncommitted ones; loss only happens if you commit before processing.", zh: "“Rebalance 会丢消息。”——它会重新投递未提交的消息；只有先提交再处理才会丢。" },
        ],
      },
      glossary: ["g.m11-consumer-group", "g.m11-rebalance"],
      playgrounds: ["h-kafka-partitions", "l-end-to-end"],
      experiments: ["E11", "E05", "E06"],
    },

    // ------------------------------------------------------------------ m11-delivery-semantics
    {
      id: "m11-delivery-semantics",
      moduleId: "m11",
      order: 40,
      title: { en: "Delivery semantics: when to commit the offset", zh: "投递语义：什么时候提交 offset" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m11-consumer-groups-rebalance", "m04-transactions-in-spring"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "`notification-service` reads `RegistrationConfirmed` and, in one database transaction, writes an inbox row, updates the projection and inserts a notification intent. Two hard requirements: **never lose** a confirmation (a participant must be told), and **never create two intents** for one event.\n\nThe process can die at any instruction. The only lever you control on the Kafka side is *when* you tell Kafka \"I am done with this offset\". Where do you put that line?",
        zh: "`notification-service` 读取 `RegistrationConfirmed`，在一个数据库事务中写入 inbox 行、更新投影并插入通知意图。两个硬性要求：**绝不丢失**任何确认（参与者必须收到通知），**绝不为一个事件创建两条意图**。\n\n进程可能在任何一条指令处死掉。在 Kafka 这一侧你唯一能控制的，是*什么时候*告诉 Kafka“这个 offset 我处理完了”。这行代码应该放在哪里？",
      },
      prerequisiteKnowledge: {
        en: "Consumer groups and redelivery (previous lesson). Spring transactions and `TransactionTemplate` (m04): a commit either fully happens or does not.",
        zh: "消费者组与重新投递（上一课）。Spring 事务与 `TransactionTemplate`（m04）：一次提交要么完全发生，要么完全不发生。",
      },
      naive: {
        explanation: {
          en: "Two classic mistakes. (a) Leave `enable.auto.commit=true`: the client commits offsets on a timer, independent of whether your transaction committed. (b) Commit first \"so we don't process twice\", then do the work. Both give **at-most-once**: a crash after the commit and before the database commit loses the event forever.",
          zh: "两个经典错误。(a) 保留 `enable.auto.commit=true`：客户端按定时器提交 offset，与你的事务是否提交无关。(b) 为了“避免重复处理”先提交、再做事。两者都是**至多一次（at-most-once）**：在 offset 提交之后、数据库提交之前崩溃，事件就永远丢了。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: acknowledge before the work", zh: "朴素做法：先确认再干活" },
          code: `// NOT project code
@KafkaListener(topics = "events.Registration")
void onRecord(ConsumerRecord<String, byte[]> r, Acknowledgment ack) {
    ack.acknowledge();                 // offset committed: Kafka will never redeliver this record
    processor.process(parse(r));       // crash here = event lost (at-most-once)
}`,
        },
      },
      failure: {
        explanation: {
          en: "Timeline: offset 41 is acknowledged → the JVM is killed before `COMMIT` → PostgreSQL rolls the open transaction back when the connection drops → on restart the group resumes at offset 42. The confirmation for offset 41 exists nowhere downstream. The opposite order (commit DB, then ack) cannot lose it, but a crash between the two makes Kafka redeliver an event whose effect already exists — that duplicate must be absorbed by the inbox (m13).",
          zh: "时间线：offset 41 已确认 → JVM 在 `COMMIT` 前被杀 → 连接断开后 PostgreSQL 回滚未完成的事务 → 重启后消费者组从 offset 42 继续。offset 41 对应的确认在下游任何地方都不存在。反过来的顺序（先提交数据库、再 ack）不会丢事件，但两步之间崩溃会让 Kafka 重新投递一个效果已经存在的事件——这个重复必须由 inbox 吸收（m13）。",
        },
        playgroundId: "j-inbox",
        mermaid: `sequenceDiagram
  participant K as Kafka
  participant C as Consumer
  participant DB as PostgreSQL
  K->>C: offset 41
  C->>K: ack 41 (too early)
  C->>DB: BEGIN; INSERT ...
  Note over C: process killed
  DB-->>DB: rollback (connection lost)
  K->>C: offset 42 after restart
  Note over K,DB: event 41 lost`,
      },
      solution: {
        en: "**Commit the offset only after the database commit — at-least-once delivery, then make the effect idempotent.**\n\nConfiguration (`notification-service/application.yaml`):\n- `enable-auto-commit: false` — the client never commits on its own.\n- `listener.ack-mode: manual_immediate` — the offset is committed **synchronously when the listener calls `acknowledge()`**. The comment explains why not `MANUAL`: `MANUAL` defers the commit to the end of the poll batch.\n\nCode (`RegistrationEventListener#onRecord`): parse → `processor.process(event)` (one `TransactionTemplate` transaction) → `faults.afterCommit()` (a lab crash hook) → **`acknowledgment.acknowledge()` as the last statement**. Every exception propagates, leaves the offset uncommitted, and hands the record to the error handler.\n\nThe CDC consumer in `activity-service` follows the same rule: `MANUAL_IMMEDIATE`, and `acknowledgment.acknowledge()` right after `handle(...)` succeeded.\n\n**Producer side.** Both producers set `acks=all` and `enable.idempotence=true`; idempotence removes duplicates caused by *producer retries within one producer session*. It does not remove duplicates from Debezium, which is at-least-once by design: Connect flushes its source offsets every 5 s (`OFFSET_FLUSH_INTERVAL_MS`), so a restart re-emits up to a few seconds of changes.\n\n**Why not Kafka exactly-once?** Kafka transactions make *read from Kafka → write to Kafka* atomic. Here the effect is a PostgreSQL write, which a Kafka transaction cannot include. So the design is: at-least-once transport + an inbox row in the same database transaction = **effectively-once business effect** (ADR-6). No global exactly-once claim.",
        zh: "**只在数据库提交之后才提交 offset——至少一次投递，再让效果幂等。**\n\n配置（`notification-service/application.yaml`）：\n- `enable-auto-commit: false`——客户端从不自行提交。\n- `listener.ack-mode: manual_immediate`——**在监听器调用 `acknowledge()` 时同步提交** offset。注释解释了为什么不用 `MANUAL`：`MANUAL` 会把提交推迟到这一批 poll 结束时。\n\n代码（`RegistrationEventListener#onRecord`）：解析 → `processor.process(event)`（一个 `TransactionTemplate` 事务）→ `faults.afterCommit()`（实验用的崩溃钩子）→ **最后一条语句 `acknowledgment.acknowledge()`**。任何异常都会向上抛出，offset 保持未提交，记录交给错误处理器。\n\n`activity-service` 中的 CDC 消费者遵循同样的规则：`MANUAL_IMMEDIATE`，在 `handle(...)` 成功之后立刻 `acknowledgment.acknowledge()`。\n\n**生产者一侧。** 两个生产者都设置了 `acks=all` 和 `enable.idempotence=true`；幂等生产者消除的是*同一生产者会话内因重试产生的重复*。它消除不了 Debezium 产生的重复——Debezium 按设计就是至少一次：Connect 每 5 秒刷新一次源 offset（`OFFSET_FLUSH_INTERVAL_MS`），所以重启会重新发出最多几秒的变更。\n\n**为什么不用 Kafka 的 exactly-once？** Kafka 事务让“从 Kafka 读 → 写回 Kafka”成为原子操作。这里的效果是 PostgreSQL 写入，Kafka 事务无法把它包含进去。所以设计是：至少一次传输 + 同一数据库事务中的 inbox 行 = **业务效果恰好一次（effectively-once）**（ADR-6）。不声称全局 exactly-once。",
      },
      solutionMermaid: `sequenceDiagram
  participant K as Kafka events.Registration
  participant L as RegistrationEventListener
  participant P as InboxEventProcessor
  participant DB as notification_db
  K->>L: record (offset n)
  L->>L: parse (invalid -> throw, DLT)
  L->>P: process(event)
  P->>DB: BEGIN, inbox, projection, intent, COMMIT
  P-->>L: ProcessingResult
  L->>L: faults.afterCommit()
  L->>K: acknowledge() = commit offset n+1 now
  Note over L,K: crash before ack -> redelivered -> inbox duplicate`,
      sourceRefs: [
        {
          ref: "m11.listener-onrecord",
          note: {
            en: "The whole contract in 40 lines. Parse errors and processing errors are rethrown (lines 64, 76) so the offset is not committed. `acknowledgment.acknowledge()` (line 86) runs only after `processor.process` returned, i.e. after the commit. The comment on line 83–84 names the one remaining window: a crash between commit and ack loses only the acknowledgment.",
            zh: "整个契约就在这 40 行里。解析错误与处理错误都会被重新抛出（第 64、76 行），offset 不会提交。`acknowledgment.acknowledge()`（第 86 行）只在 `processor.process` 返回之后——也就是提交之后——执行。第 83–84 行的注释指出了唯一剩下的窗口：在提交与 ack 之间崩溃，只会丢失确认本身。",
          },
          highlight: [64, 71, 76, 85, 86],
          io: {
            input: { en: "`ConsumerRecord<String, byte[]>` (raw bytes so a non-UTF-8 record still reaches the DLT), the `Acknowledgment`, the delivery attempt header.", zh: "`ConsumerRecord<String, byte[]>`（原始字节，使非 UTF-8 记录也能完整进入 DLT）、`Acknowledgment`、投递次数 header。" },
            sideEffects: { en: "One database transaction (inbox, projection, intent) and one synchronous offset commit.", zh: "一个数据库事务（inbox、投影、意图）和一次同步 offset 提交。" },
            transaction: { en: "The transaction lives inside `InboxEventProcessor#process`; the ack is outside and after it.", zh: "事务在 `InboxEventProcessor#process` 内部；ack 在事务之外、之后。" },
            failure: { en: "Any exception → no ack → `DefaultErrorHandler` seeks back and retries or dead-letters.", zh: "任何异常 → 不 ack → `DefaultErrorHandler` seek 回退并重试或送入死信。" },
          },
        },
        {
          ref: "m11.app-yaml-kafka",
          note: {
            en: "`enable-auto-commit: false` (line 33), `ack-mode: manual_immediate` with the MANUAL vs MANUAL_IMMEDIATE comment (line 49), producer `acks: all` and idempotence (lines 52–54). `auto-offset-reset: earliest` means a brand-new group starts from the oldest retained record.",
            zh: "`enable-auto-commit: false`（第 33 行）、`ack-mode: manual_immediate` 及其关于 MANUAL 与 MANUAL_IMMEDIATE 的注释（第 49 行）、生产者 `acks: all` 与幂等（第 52–54 行）。`auto-offset-reset: earliest` 表示全新的组从最早保留的记录开始读。",
          },
          highlight: [33, 34, 49, 52, 54],
        },
        {
          ref: "m11.cdc-listener",
          note: {
            en: "The CDC consumer applies the same rule: `acknowledgment.acknowledge(); // only after the effect succeeded`.",
            zh: "CDC 消费者遵循同样的规则：`acknowledgment.acknowledge(); // only after the effect succeeded`。",
          },
        },
        {
          ref: "m12.compose-connect",
          note: {
            en: "On the producer side of the pipeline: `CONNECT_PRODUCER_ACKS: all`, `CONNECT_PRODUCER_ENABLE_IDEMPOTENCE: \"true\"`, and `OFFSET_FLUSH_INTERVAL_MS: \"5000\"` with the comment \"Debezium is at-least-once by design\".",
            zh: "管道的生产者一侧：`CONNECT_PRODUCER_ACKS: all`、`CONNECT_PRODUCER_ENABLE_IDEMPOTENCE: \"true\"`，以及 `OFFSET_FLUSH_INTERVAL_MS: \"5000\"` 和注释“Debezium is at-least-once by design”。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m11.offset-after-commit",
        "KafkaConsumerIntegrationTest#aPublishedEventIsProcessedEndToEndAndAcknowledgedAfterwards",
        "wt.m11.kafka-unavailable",
      ],
      tradeoffs: [
        {
          option: { en: "At-most-once (ack first)", zh: "至多一次（先 ack）" },
          pros: { en: "Never processes twice; simplest.", zh: "从不重复处理；最简单。" },
          cons: { en: "Loses events on any crash — unacceptable for confirmations.", zh: "任何崩溃都会丢事件——对确认通知不可接受。" },
        },
        {
          option: { en: "At-least-once + idempotent effect (chosen)", zh: "至少一次 + 幂等效果（本项目方案）" },
          pros: { en: "No loss; duplicates become counted no-ops through the inbox.", zh: "不丢失；重复通过 inbox 变成被计数的空操作。" },
          cons: { en: "Needs an inbox table and a unique key; one synchronous commit per record.", zh: "需要 inbox 表和唯一键；每条记录一次同步提交。" },
        },
        {
          option: { en: "Kafka transactions (exactly-once within Kafka)", zh: "Kafka 事务（Kafka 内部的 exactly-once）" },
          pros: { en: "Atomic consume-transform-produce between topics.", zh: "Topic 之间“消费-转换-生产”的原子性。" },
          cons: { en: "Does not cover a PostgreSQL effect, so it would not solve this problem.", zh: "覆盖不了 PostgreSQL 中的效果，所以解决不了本问题。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Crash before the database commit", zh: "数据库提交之前崩溃" }, whatHappens: { en: "The transaction aborts; no offset was committed; the record is redelivered and applied once (E05: crash-to-effect 9.3 s).", zh: "事务中止；offset 未提交；记录被重新投递并只应用一次（E05：崩溃到生效 9.3 秒）。" }, recovery: { en: "Automatic.", zh: "自动恢复。" } },
        { stage: { en: "Crash after commit, before ack", zh: "提交之后、ack 之前崩溃" }, whatHappens: { en: "Effect exists, offset not committed; redelivery hits the inbox primary key and is counted as a duplicate (E06: processed 0 / duplicate 1).", zh: "效果已存在，offset 未提交；重新投递撞上 inbox 主键，被计为重复（E06：processed 0 / duplicate 1）。" }, recovery: { en: "Automatic; this is why the inbox exists.", zh: "自动恢复；这就是 inbox 存在的原因。" } },
        { stage: { en: "Kafka unreachable at startup", zh: "启动时 Kafka 不可达" }, whatHappens: { en: "The service still starts and is live and ready: readiness includes only the database (ADR-8).", zh: "服务照常启动，liveness 与 readiness 都正常：readiness 只包含数据库（ADR-8）。" }, recovery: { en: "The listener keeps reconnecting; processing resumes when the broker returns.", zh: "监听器持续重连；Broker 恢复后继续处理。" } },
      ],
      recall: [
        { prompt: { en: "What is the difference between `MANUAL` and `MANUAL_IMMEDIATE` ack modes?", zh: "`MANUAL` 和 `MANUAL_IMMEDIATE` 两种 ack 模式有何区别？" }, answer: { en: "Both require the listener to call `acknowledge()`. `MANUAL` queues the commit until the poll batch is finished; `MANUAL_IMMEDIATE` commits synchronously at the call, so the offset moves exactly after this record's database commit.", zh: "两者都要求监听器调用 `acknowledge()`。`MANUAL` 把提交排队到这一批 poll 结束；`MANUAL_IMMEDIATE` 在调用时同步提交，所以 offset 恰好在这条记录的数据库提交之后前进。" } },
        { prompt: { en: "Why does an idempotent producer not make the pipeline duplicate-free?", zh: "为什么幂等生产者不能让整条管道没有重复？" }, answer: { en: "It only removes duplicates from producer retries within one session. Debezium re-emits changes after a restart (offsets flushed every 5 s) and consumers redeliver uncommitted records; those duplicates are new sends.", zh: "它只消除同一会话内生产者重试造成的重复。Debezium 重启后会重新发出变更（offset 每 5 秒刷新），消费者也会重新投递未提交的记录；这些重复都是新的发送。" } },
        { prompt: { en: "Where exactly is `acknowledge()` called, and what runs right before it?", zh: "`acknowledge()` 具体在哪里调用？紧挨着它之前执行的是什么？" }, answer: { en: "As the last statement of `RegistrationEventListener#onRecord`, after `processor.process(event)` returned (transaction committed) and after the `faults.afterCommit()` lab hook.", zh: "作为 `RegistrationEventListener#onRecord` 的最后一条语句，在 `processor.process(event)` 返回（事务已提交）之后、在实验钩子 `faults.afterCommit()` 之后。" } },
      ],
      quizIds: ["q.m11.deliv-order", "q.m11.deliv-findbug", "q.m11.deliv-interview"],
      exerciseId: "ex.kafka-consumer",
      interviewIds: ["q.m11.deliv-interview"],
      spoken: {
        s30: "We commit the Kafka offset only after the database transaction committed: auto-commit is off, the ack mode is manual-immediate, and acknowledge is the last line of the listener. That gives at-least-once delivery, and the inbox table turns duplicates into no-ops, so the business effect happens effectively once.",
        s60: "The choice is where to commit the offset. If you commit before processing, a crash loses the event — at-most-once. So notification-service disables auto-commit and uses manual-immediate acknowledgment; the listener parses, runs one database transaction that writes the inbox row, the projection and the intent, and only then calls acknowledge. A crash between commit and ack causes a redelivery, which the inbox primary key detects as a duplicate. We don't use Kafka transactions because the effect is in PostgreSQL, which a Kafka transaction can't cover. So we claim at-least-once delivery and effectively-once effects, not exactly-once.",
        s120: "I'd describe it in three parts. First, the failure model: the consumer can die at any line, and committing the offset and committing the database are two operations in two systems that can't be atomic. Second, the choice: we commit the offset last. Concretely, enable-auto-commit is false, the container ack mode is manual-immediate — so the commit happens synchronously at the acknowledge call rather than at the end of the poll batch — and acknowledge is the last statement after the transaction returned. Any exception leaves the offset where it was and goes to the error handler. Third, the consequence: at-least-once delivery, so we must tolerate duplicates. The inbox insert with on-conflict-do-nothing is in the same transaction as the effect, so a redelivered event changes nothing and is counted. We proved both crash windows with a real broker: a simulated crash before the commit leaves nothing and the restart applies it once; a crash after the commit leaves the offset uncommitted and the restart counts one duplicate. And the lab repeated it with a real exit 137. Producer idempotence and acks equals all are on as well, but they don't change the conclusion — Debezium itself is at-least-once.",
      },
      summary: {
        keyPoints: [
          { en: "Auto-commit off, `MANUAL_IMMEDIATE`, `acknowledge()` after the DB commit.", zh: "关闭自动提交，使用 `MANUAL_IMMEDIATE`，在数据库提交之后 `acknowledge()`。" },
          { en: "That is at-least-once; idempotent effects make it effectively-once.", zh: "这是至少一次；幂等效果让它变成业务上的恰好一次。" },
          { en: "Producer idempotence ≠ end-to-end deduplication.", zh: "生产者幂等 ≠ 端到端去重。" },
          { en: "Kafka transactions do not include PostgreSQL writes.", zh: "Kafka 事务不包含 PostgreSQL 写入。" },
        ],
        misconceptions: [
          { en: "\"enable.idempotence=true gives exactly-once processing.\"", zh: "“开启 enable.idempotence=true 就是 exactly-once 处理。”" },
          { en: "\"Committing early avoids duplicates.\" — It trades duplicates for loss.", zh: "“早提交就能避免重复。”——这是用丢失换掉了重复。" },
        ],
      },
      glossary: ["g.m11-at-least-once", "g.m11-manual-immediate", "g.m11-offset"],
      playgrounds: ["j-inbox", "l-end-to-end"],
      experiments: ["E05", "E06", "E04"],
    },

    // ------------------------------------------------------------------ m11-retry-dlt-lag
    {
      id: "m11-retry-dlt-lag",
      moduleId: "m11",
      order: 50,
      title: { en: "Retries, dead-letter topics and consumer lag", zh: "重试、死信 Topic 与消费者 Lag" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m11-delivery-semantics", "m06-dead-letters"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Four different bad things can happen to a record:\n\n1. It is **garbage** (not JSON, unknown `schemaVersion`) — it will never succeed.\n2. The **database is down or slow** — the record is fine; retrying later will work.\n3. A **deadlock** — it usually resolves on the next try.\n4. A **business rule** rejects it — retrying will not help.\n\nIf you treat all four the same, you either drop good events during an outage or block a partition forever behind one poison record. And while all this happens, how do you *see* that a backlog is building?",
        zh: "一条记录可能遇到四种不同的坏情况：\n\n1. 它是**垃圾数据**（不是 JSON、未知的 `schemaVersion`）——永远不会成功。\n2. **数据库宕机或变慢**——记录本身没问题，稍后重试就能成功。\n3. **死锁**——通常下一次就好了。\n4. **业务规则**拒绝它——重试也没用。\n\n如果对四种情况一视同仁，要么在故障期间丢掉好事件，要么让一条毒记录（poison record）永远堵住一个分区。而在这一切发生时，你又如何*看到*积压正在形成？",
      },
      prerequisiteKnowledge: {
        en: "Ack-after-commit (previous lesson). Dead letters in Redis Streams (m06) — the same idea, different mechanics. Exponential backoff: wait 200 ms, 400 ms, 800 ms … up to a cap.",
        zh: "提交后再 ack（上一课）。Redis Streams 中的死信（m06）——思路相同、机制不同。指数退避：等待 200 ms、400 ms、800 ms …… 直到上限。",
      },
      naive: {
        explanation: {
          en: "Three naive handlers: (a) catch everything, log, acknowledge — silently drops events during a database outage; (b) retry everything forever — one poison record stalls its partition; (c) send failures to a retry topic — the failed v1 is now behind v2 of the same registration.",
          zh: "三种朴素的处理方式：(a) 捕获一切、记日志、ack——数据库故障期间悄无声息地丢掉事件；(b) 一律无限重试——一条毒记录卡死整个分区；(c) 把失败记录发到重试 Topic——失败的 v1 被排到同一笔报名的 v2 之后。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: swallow and acknowledge", zh: "朴素做法：吞掉异常并 ack" },
          code: `// NOT project code
try {
    processor.process(parse(r));
} catch (Exception e) {
    log.warn("failed, skipping", e);   // DB down for 30 s = every event in those 30 s is gone
}
ack.acknowledge();`,
        },
      },
      failure: {
        explanation: {
          en: "With (a), a 30-second PostgreSQL restart acknowledges every record in that window without an effect. With (b), a single malformed record blocks all registrations hashed to its partition. With (c), ordering — the thing the partition key bought — is lost. The failure is not \"an exception happened\" but **one policy for four different causes**.",
          zh: "用 (a)，PostgreSQL 重启 30 秒，这段时间内的每条记录都被 ack 却没有效果。用 (b)，一条格式错误的记录会阻塞哈希到同一分区的所有报名。用 (c)，分区 key 换来的顺序就丢了。问题不在于“发生了异常”，而在于**用一种策略应对四种不同的原因**。",
        },
      },
      solution: {
        en: "**Classify the failure, then pick the policy** (`KafkaConsumerConfig#registrationErrorHandler` + `FailureClassifier`):\n\n| Cause | Classified as | Policy |\n|---|---|---|\n| `InvalidEventException`, `UnsupportedSchemaException` | not retryable | straight to `events.Registration.DLT` |\n| DB unreachable (`CannotGetJdbcConnectionException`, …) or slow-but-alive (query/transaction/lock timeout, SQLSTATE 55P03, 57014) | `INFRASTRUCTURE` | retry forever, capped exponential backoff, **never dead-lettered** |\n| Deadlock / serialization failure (40P01, 40001), injected transient, unexpected | `BOUNDED_TRANSIENT` | `max-retries` (6) then DLT |\n| `PermanentBusinessException` | `PERMANENT_BUSINESS` | `permanent-error-retries` (0) then DLT |\n\nRetries happen **in place**: Spring Kafka's `DefaultErrorHandler` seeks the consumer back to the failed record, so order is kept. Backoff starts at 200 ms, ×2, capped at 10 s.\n\n**Dead-letter topics** (names from code and config): `events.Registration.DLT` (suffix `.DLT`, 1 partition) and `otc.public.group_events.DLT`. `DltRecoverer` copies the **original key, value bytes and headers**, adds `kafka_dlt-original-topic/partition/offset` and the exception class, and **excludes the stack trace**. `setFailIfSendResultIsError(true)` plus waiting for the broker ack means: if the DLT write fails, the recoverer throws, the record is *not* recovered and *not* committed, and it is delivered again. `setCommitRecovered(true)` commits the source offset once the dead letter is confirmed, so a restart does not dead-letter it twice.\n\nThe CDC consumer has its own variant: a Redis outage retries forever and **stalls the partition on purpose** (skipping an invalidation would leave stale data readable), unexpected errors get 5 bounded attempts, invalid records go to `otc.public.group_events.DLT`, and a failed DLT publication pauses 1 s before the redelivery.\n\n**Lag** is a **count of records**, not a time: `log-end-offset − committed-offset` per partition. The lab reads it broker-side (kafka-exporter, `kafka_consumergroup_lag`) and alerts with `KafkaConsumerLagSustained` (> 1000 records for 2 minutes, a lab default). E07 stopped the consumer, let 200 events pile up, and measured the drain: lag 200 → 0 in 0.8 s.",
        zh: "**先给失败分类，再选择策略**（`KafkaConsumerConfig#registrationErrorHandler` + `FailureClassifier`）：\n\n| 原因 | 分类 | 策略 |\n|---|---|---|\n| `InvalidEventException`、`UnsupportedSchemaException` | 不可重试 | 直接进入 `events.Registration.DLT` |\n| 数据库不可达（`CannotGetJdbcConnectionException` 等）或“慢但活着”（查询/事务/锁超时，SQLSTATE 55P03、57014） | `INFRASTRUCTURE` | 无限重试，带上限的指数退避，**绝不送入死信** |\n| 死锁/序列化失败（40P01、40001）、注入的瞬时故障、未知异常 | `BOUNDED_TRANSIENT` | `max-retries`（6）次后进入 DLT |\n| `PermanentBusinessException` | `PERMANENT_BUSINESS` | `permanent-error-retries`（0）次后进入 DLT |\n\n重试是**原地**进行的：Spring Kafka 的 `DefaultErrorHandler` 把消费者 seek 回失败的记录，因此顺序得以保持。退避从 200 ms 开始，每次 ×2，上限 10 秒。\n\n**死信 Topic**（名称来自代码与配置）：`events.Registration.DLT`（后缀 `.DLT`，1 个分区）和 `otc.public.group_events.DLT`。`DltRecoverer` 复制**原始 key、value 字节和 headers**，添加 `kafka_dlt-original-topic/partition/offset` 与异常类名，并**排除堆栈信息**。`setFailIfSendResultIsError(true)` 加上等待 Broker 确认意味着：如果写 DLT 失败，recoverer 会抛异常，记录*不算*已恢复、*不会*被提交，而是再次投递。`setCommitRecovered(true)` 在死信被确认后提交源 offset，所以重启后不会二次送入死信。\n\nCDC 消费者有自己的变体：Redis 故障时无限重试并**故意卡住分区**（跳过一次失效会让过期数据可读），未知错误最多 5 次有限重试，非法记录进入 `otc.public.group_events.DLT`，DLT 发布失败时暂停 1 秒再重新投递。\n\n**Lag** 是**记录的数量**，不是时间：每个分区的 `log-end-offset − committed-offset`。实验平台从 Broker 侧读取（kafka-exporter，`kafka_consumergroup_lag`），并用 `KafkaConsumerLagSustained` 告警（超过 1000 条持续 2 分钟，实验默认值）。E07 停掉消费者，让 200 个事件堆积，然后测量排空：lag 从 200 到 0 用了 0.8 秒。",
      },
      solutionMermaid: `flowchart TD
  E[exception from listener] --> NR{InvalidEvent or UnsupportedSchema?}
  NR -->|yes| DLT[(events.Registration.DLT)]
  NR -->|no| C{FailureClassifier.classify}
  C -->|INFRASTRUCTURE| U[seek back, retry forever, capped backoff]
  C -->|BOUNDED_TRANSIENT| B[seek back, 6 retries] --> DLT
  C -->|PERMANENT_BUSINESS| P[0 retries] --> DLT
  DLT -->|publish confirmed| CM[commit source offset]
  DLT -->|publish failed| RD[not committed, delivered again]`,
      sourceRefs: [
        {
          ref: "m11.error-handler",
          note: {
            en: "`setBackOffFunction` switches on `FailureClassifier.classify(exception)`; `addNotRetryableExceptions` lists the two parse failures; `setCommitRecovered(true)` commits after a confirmed dead letter. Read the Javadoc bullet list: it is the policy table above.",
            zh: "`setBackOffFunction` 根据 `FailureClassifier.classify(exception)` 分支；`addNotRetryableExceptions` 列出两种解析失败；`setCommitRecovered(true)` 在死信被确认后提交。读 Javadoc 里的列表：它就是上面的策略表。",
          },
          io: {
            input: { en: "The record and the exception thrown by the listener (possibly wrapped in `ListenerExecutionFailedException`).", zh: "记录以及监听器抛出的异常（可能被 `ListenerExecutionFailedException` 包装）。" },
            output: { en: "A backoff (next delay or STOP); on STOP the `DltRecoverer` runs.", zh: "一个退避结果（下一次延迟或 STOP）；STOP 时运行 `DltRecoverer`。" },
            failure: { en: "If the recoverer throws, the record is redelivered and not committed.", zh: "如果 recoverer 抛异常，记录会被重新投递且不提交。" },
          },
        },
        {
          ref: "m11.failure-classifier",
          note: {
            en: "Order matters: infrastructure is checked first through the whole cause chain (outages are often wrapped several times); a deadlock/serialization SQLSTATE wins over a lock-timeout type, so a `CannotAcquireLockException` carrying 40P01 stays bounded.",
            zh: "顺序很重要：先沿整个 cause 链检查基础设施类异常（故障往往被包装好几层）；死锁/序列化 SQLSTATE 优先于锁超时类型，所以携带 40P01 的 `CannotAcquireLockException` 仍归为有限重试。",
          },
        },
        {
          ref: "m11.dlt-recoverer",
          note: {
            en: "`new TopicPartition(dltTopic, -1)` lets the partitioner choose (the DLT has one partition); `setFailIfSendResultIsError(true)` and a 30 s wait make a lost dead letter impossible to ignore; the stack-trace header is excluded so the DLT does not leak internals.",
            zh: "`new TopicPartition(dltTopic, -1)` 让分区器自行选择（DLT 只有一个分区）；`setFailIfSendResultIsError(true)` 加 30 秒等待，让丢失的死信无法被忽略；排除堆栈 header，避免 DLT 泄露内部细节。",
          },
        },
        {
          ref: "m11.cdc-error-handler",
          note: {
            en: "The CDC variant: `causedBy(exception, CacheRedisUnavailableException.class) ? redisOutage : unexpected` — the Redis outage backoff has no max attempts (never STOP). The `pausingRecoverer` sleeps `dlt-retry-pause` after a failed DLT publication so it cannot become a hot loop.",
            zh: "CDC 变体：`causedBy(exception, CacheRedisUnavailableException.class) ? redisOutage : unexpected`——Redis 故障退避没有最大次数（永不 STOP）。`pausingRecoverer` 在 DLT 发布失败后休眠 `dlt-retry-pause`，避免陷入热循环。",
          },
        },
        {
          ref: "m11.alerts-lag",
          note: {
            en: "`KafkaConsumerLagSustained` uses broker-side `kafka_consumergroup_lag_sum` for both groups; its description stresses that lag is a backlog, not a latency. `DeadLetterRecordsObserved` fires on any increase of either DLT counter, with an extra term for the very first increment.",
            zh: "`KafkaConsumerLagSustained` 对两个组使用 Broker 侧的 `kafka_consumergroup_lag_sum`；描述强调 lag 是积压而不是延迟。`DeadLetterRecordsObserved` 在任一 DLT 计数器增加时触发，并有额外一项用来捕捉第一次增加。",
          },
        },
      ],
      testWalkthroughIds: [
        "wt.m11.failure-classifier",
        "wt.m11.poison-dlt",
        "wt.m12.cdc-dlt-failure",
        "KafkaConsumerIntegrationTest#aDatabaseOutageIsRetriedBeyondTheBoundedRetriesAndNeverDropped",
        "KafkaConsumerIntegrationTest#aFailedDeadLetterPublicationDoesNotLoseOrCommitTheRecord",
        "CdcKafkaConsumerTests#aPoisonRecordGoesToTheDeadLetterTopicAndDoesNotStallTheRecordsBehindIt",
      ],
      tradeoffs: [
        {
          option: { en: "In-place retry with seek-back (chosen)", zh: "seek 回退的原地重试（本项目方案）" },
          pros: { en: "Partition order preserved; simple offsets.", zh: "保持分区顺序；offset 简单。" },
          cons: { en: "Head-of-line blocking: during an infrastructure retry every record behind it waits (by design).", zh: "队头阻塞：基础设施重试期间，后面的记录都要等（这是有意为之）。" },
        },
        {
          option: { en: "Non-blocking retry topics", zh: "非阻塞重试 Topic" },
          pros: { en: "Other records keep flowing.", zh: "其他记录可以继续流动。" },
          cons: { en: "Reorders events of one aggregate; more topics to operate.", zh: "打乱同一聚合的事件顺序；需要运维更多 Topic。" },
        },
        {
          option: { en: "Never dead-letter infrastructure failures (chosen)", zh: "基础设施故障绝不送入死信（本项目方案）" },
          pros: { en: "An outage can never turn good events into dead letters.", zh: "故障永远不会把好事件变成死信。" },
          cons: { en: "A long outage means a growing lag — which is why the lag alert exists.", zh: "长时间故障意味着 lag 持续增长——这正是 lag 告警存在的原因。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Poison record", zh: "毒记录" }, whatHappens: { en: "Parse throws `InvalidEventException`; no retry; DLT with original bytes; source offset committed after the DLT ack.", zh: "解析抛出 `InvalidEventException`；不重试；带原始字节进入 DLT；DLT 确认后提交源 offset。" }, recovery: { en: "Human decision: fix the producer, republish once (runbook 4.5).", zh: "由人决定：修复生产者，再重新发布一次（runbook 4.5）。" } },
        { stage: { en: "DLT unavailable while dead-lettering", zh: "送死信时 DLT 不可用" }, whatHappens: { en: "The recoverer throws; the record stays uncommitted and is delivered again.", zh: "recoverer 抛异常；记录保持未提交并再次投递。" }, recovery: { en: "Once the DLT accepts the write, exactly one dead letter exists and the offset moves.", zh: "一旦 DLT 接受写入，恰好存在一条死信，offset 随之前进。" } },
        { stage: { en: "Database outage of several minutes", zh: "持续数分钟的数据库故障" }, whatHappens: { en: "`INFRASTRUCTURE`: retried with backoff up to 10 s, never dead-lettered; lag grows on that partition.", zh: "`INFRASTRUCTURE`：以最长 10 秒的退避重试，绝不送入死信；该分区的 lag 增长。" }, recovery: { en: "Records apply in order when the database returns; the backlog drains (E07: 200 in 0.8 s).", zh: "数据库恢复后记录按顺序应用；积压被排空（E07：200 条用时 0.8 秒）。" } },
      ],
      recall: [
        { prompt: { en: "Name the two dead-letter topics and their partition count.", zh: "说出两个死信 Topic 的名称及其分区数。" }, answer: { en: "`events.Registration.DLT` and `otc.public.group_events.DLT`, one partition each.", zh: "`events.Registration.DLT` 和 `otc.public.group_events.DLT`，各 1 个分区。" } },
        { prompt: { en: "Why is a query timeout classified as INFRASTRUCTURE instead of BOUNDED_TRANSIENT?", zh: "为什么查询超时被归为 INFRASTRUCTURE，而不是 BOUNDED_TRANSIENT？" }, answer: { en: "\"Slow is not wrong\": the event is valid, only the database is overloaded. Dead-lettering after six attempts would turn good events into dead letters during a slowdown, so it retries without limit.", zh: "“慢不等于错”：事件是有效的，只是数据库过载。六次后送入死信会在变慢期间把好事件变成死信，所以无限重试。" } },
        { prompt: { en: "Is consumer lag a duration?", zh: "消费者 lag 是一段时间吗？" }, answer: { en: "No. It is a number of records between the log end and the committed offset. To estimate time you need the processing rate; dashboard 07 labels its drain estimate as indicative.", zh: "不是。它是日志末端与已提交 offset 之间的记录数。要估算时间需要处理速率；仪表盘 07 把它的排空估计标注为“仅供参考”。" } },
      ],
      quizIds: ["q.m11.retry-classify", "q.m11.retry-dlt-name", "q.m11.retry-lag-grafana", "q.m11.retry-interview"],
      interviewIds: ["q.m11.retry-interview"],
      spoken: {
        s30: "We classify failures before choosing a retry policy. Garbage and unknown schema versions go straight to the dead-letter topic. Database outages and timeouts are retried forever with capped backoff and never dead-lettered. Deadlocks get six retries, business rejections none. Retries are in place, so partition order is kept.",
        s60: "Spring Kafka's DefaultErrorHandler seeks back to the failed record, so retries keep partition order — we deliberately avoid retry topics. A FailureClassifier walks the exception's cause chain: connection failures and slow-but-alive timeouts are infrastructure and retry forever, because the event is fine; deadlocks and unknown errors get six retries; a permanent business rule goes to the DLT immediately; unparsable or unsupported records are not retryable at all. The dead-letter recoverer keeps the original key and bytes, adds the source topic, partition and offset, drops the stack trace, and if the DLT write itself fails, the record is not committed and comes back. Lag is monitored broker-side as a record count with an alert.",
        s120: "The core idea is that one retry policy can't fit four causes. A malformed record will never succeed, so retrying it just blocks its partition — it goes straight to events.Registration.DLT. A database that's down or slow is the opposite: the event is fine, so we retry without limit and never dead-letter — otherwise an outage would convert good events into dead letters. Deadlocks and unexpected errors get six bounded retries, and business-permanent errors zero. The classifier checks infrastructure first across the whole cause chain, because outages arrive wrapped in listener and transaction exceptions, and it uses SQLSTATEs to tell a lock timeout from a deadlock. Retries are in place: DefaultErrorHandler seeks back, so ordering by registration survives, at the cost of head-of-line blocking. For the DLT we copy key, value bytes and headers, add original topic, partition and offset, exclude stack traces, and fail loudly — a failed DLT publication means the record is redelivered, not lost, and the offset is only committed once the dead letter is confirmed. For visibility, lag is the number of records behind, measured on the broker, with a sustained-lag alert and a dead-letter alert. In the lab, two hundred backlogged events drained in under a second, and the retry experiment showed three transient failures gave one effect and the seventh attempt went to the DLT.",
      },
      summary: {
        keyPoints: [
          { en: "Classify first: not retryable / infrastructure / bounded transient / permanent business.", zh: "先分类：不可重试 / 基础设施 / 有限瞬时 / 永久业务。" },
          { en: "Infrastructure failures retry forever and are never dead-lettered.", zh: "基础设施故障无限重试，绝不送入死信。" },
          { en: "DLT keeps key, bytes and headers; a failed DLT write is never committed.", zh: "DLT 保留 key、字节和 headers；写 DLT 失败绝不提交。" },
          { en: "Lag is records behind, read broker-side, alerted when sustained.", zh: "Lag 是落后的记录数，从 Broker 侧读取，持续时告警。" },
        ],
        misconceptions: [
          { en: "\"A DLT means the event is handled.\" — It means a human must decide.", zh: "“进了 DLT 就算处理完了。”——它意味着需要人来决定。" },
          { en: "\"There are retry topics.\" — There are none; only `.DLT` topics exist.", zh: "“项目里有重试 Topic。”——没有；只有 `.DLT` Topic。" },
        ],
      },
      glossary: ["g.m11-dead-letter-topic", "g.m11-consumer-lag", "g.m11-head-of-line"],
      playgrounds: ["l-end-to-end"],
      experiments: ["E12", "E13", "E07"],
    },

    // ------------------------------------------------------------------ m11-kafka-vs-redis-streams
    {
      id: "m11-kafka-vs-redis-streams",
      moduleId: "m11",
      order: 60,
      title: { en: "Kafka vs Redis Streams: why the project uses both", zh: "Kafka 与 Redis Streams：为什么项目两个都用" },
      depth: "core",
      estMinutes: 40,
      prereqs: ["m11-delivery-semantics", "m06-streams-consumer-groups", "m05-lua-admission"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The registration path already has a working Redis Stream: the admission Lua script appends to `groupevent:registrations`, a consumer group fulfills each entry into PostgreSQL, with retries, `XCLAIM` recovery and dead letters. Now Kafka has arrived for domain events and CDC.\n\nAn interviewer asks: \"Why not move fulfillment to Kafka too? Or why not use Redis Streams for the domain events?\" You need an answer based on what each tool actually gives *this* system, not on popularity.",
        zh: "报名路径已经有一个可用的 Redis Stream：准入 Lua 脚本向 `groupevent:registrations` 追加消息，消费者组把每条消息履约写入 PostgreSQL，带有重试、`XCLAIM` 恢复和死信。现在又为领域事件和 CDC 引入了 Kafka。\n\n面试官问：“为什么不把履约也迁到 Kafka？或者为什么不用 Redis Streams 发领域事件？”你需要基于两者对*这个*系统实际提供了什么来回答，而不是基于流行度。",
      },
      prerequisiteKnowledge: {
        en: "Redis Streams consumer groups, PEL, `XACK`, `XCLAIM` (m06); the admission script (m05); offsets and delivery semantics (this module).",
        zh: "Redis Streams 消费者组、PEL、`XACK`、`XCLAIM`（m06）；准入脚本（m05）；offset 与投递语义（本模块）。",
      },
      naive: {
        explanation: {
          en: "Naive answer one: \"Kafka is the industry standard, replace the stream.\" Naive answer two: \"Redis Streams already has consumer groups, publish domain events there too.\" Both ignore the one property that matters most on the admission path: today the seat decision and the enqueue happen **in the same Redis script**.",
          zh: "朴素回答一：“Kafka 是行业标准，把 Stream 替换掉。”朴素回答二：“Redis Streams 已经有消费者组了，领域事件也往那里发。”两者都忽略了准入路径上最关键的一点：现在座位决策和入队发生在**同一个 Redis 脚本**里。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive replacement: admission in Redis, enqueue in Kafka", zh: "朴素替换：准入在 Redis，入队在 Kafka" },
          code: `// NOT project code — what "move fulfillment to Kafka" would look like
AdmissionResult r = seatStore.admitWithoutXadd(eventId, subject);   // Redis: DECR + SADD
if (r == ADMITTED) {
    kafka.send("registrations", eventId.toString(), json).get();   // second system: a dual write
}                                                                   // crash in between = seat taken, no work item`,
        },
      },
      failure: {
        explanation: {
          en: "Splitting admission (Redis) and enqueue (Kafka) creates a **dual write**: a crash or a Kafka timeout after `DECR`/`SADD` leaves a reserved seat with no work item, so the participant is \"admitted\" forever and never fulfilled. The current design avoids this because `XADD` runs inside the same atomic Lua script as `DECR` and `SADD`. In the other direction, putting cross-service domain events on a Redis Stream would make another team's consumer depend on the availability and memory of the admission Redis.",
          zh: "把准入（Redis）和入队（Kafka）拆开会形成**双写**：在 `DECR`/`SADD` 之后崩溃或 Kafka 超时，会留下一个已预留却没有工作项的座位，参与者永远是“已准入”却永远不会被履约。现有设计避免了这一点，因为 `XADD` 与 `DECR`、`SADD` 在同一个原子 Lua 脚本里执行。反过来，如果把跨服务的领域事件放到 Redis Stream 上，别的团队的消费者就会依赖准入 Redis 的可用性和内存。",
        },
      },
      solution: {
        en: "**ADR-1: keep Redis Streams as the internal work queue; Kafka is the cross-service and CDC transport.**\n\n| | Redis Streams (fulfillment) | Kafka (domain events, CDC) |\n|---|---|---|\n| Where the decision lives | Same Redis as admission: `XADD` is inside `admit-group-event.lua`, atomic with `DECR` + `SADD` | Separate system; fed from PostgreSQL by Debezium (outbox), so no dual write |\n| Acknowledgment model | Per entry (`XACK`); unacked entries sit in the PEL and are reclaimed with `XCLAIM` | One committed offset per partition; in-place retry blocks the partition |\n| Ordering / scaling | One stream key; consumers share entries | Partitions keyed by aggregate; parallel by partition |\n| Retention & replay | Bounded by memory and trimming | Time-based retention (7 days here); any new group can re-read |\n| Ecosystem | — | Kafka Connect + Debezium read the PostgreSQL WAL |\n| Failure coupling | Its outage stops admission anyway | Registration does **not** depend on it (E17: 20/20 confirmed while Connect and the consumer were down) |\n\nThe honest limits of this lab: Kafka runs as **one broker**, so its durability and availability advantages (replication, leader failover) are general properties, **not validated here**. A Kafka broker outage was not exercised by any experiment; only Connect and the consumer were stopped.",
        zh: "**ADR-1：Redis Streams 继续作为内部工作队列；Kafka 作为跨服务与 CDC 的传输通道。**\n\n| | Redis Streams（履约） | Kafka（领域事件、CDC） |\n|---|---|---|\n| 决策在哪里 | 与准入同一个 Redis：`XADD` 在 `admit-group-event.lua` 中，与 `DECR` + `SADD` 原子执行 | 独立系统；由 Debezium 从 PostgreSQL（outbox）喂入，因此没有双写 |\n| 确认模型 | 逐条确认（`XACK`）；未确认的条目留在 PEL，用 `XCLAIM` 回收 | 每个分区一个已提交 offset；原地重试会阻塞分区 |\n| 顺序/扩展 | 单个 stream key；消费者分摊条目 | 按聚合 key 分区；按分区并行 |\n| 保留与重放 | 受内存和裁剪（trim）限制 | 基于时间的保留（这里 7 天）；任何新组都能重读 |\n| 生态 | — | Kafka Connect + Debezium 读取 PostgreSQL WAL |\n| 故障耦合 | 它宕机时准入本来也会停 | 报名**不**依赖它（E17：Connect 和消费者宕机期间 20/20 确认成功） |\n\n本实验的诚实边界：Kafka 只运行**一个 Broker**，所以它在持久性和可用性上的优势（副本、leader 故障转移）只是通用特性，**在这里没有被验证**。没有任何实验演练过 Kafka Broker 宕机；只停过 Connect 和消费者。",
      },
      sourceRefs: [
        {
          ref: "m11.admit-xadd",
          note: {
            en: "The three writes of the admission script. `XADD` sits next to `DECR` and `SADD` inside one script execution, so admission and enqueue cannot be split by a crash — the property a Kafka-based enqueue would lose.",
            zh: "准入脚本的三个写操作。`XADD` 与 `DECR`、`SADD` 处于同一次脚本执行中，崩溃无法把准入和入队拆开——这正是改用 Kafka 入队会失去的性质。",
          },
        },
        {
          ref: "m11.listener-class-doc",
          note: {
            en: "The Kafka side acknowledges by offset after the commit and retries by seeking back — compare with `XACK` per entry and `XCLAIM` for stuck entries on the stream side.",
            zh: "Kafka 一侧在提交后按 offset 确认，并通过 seek 回退重试——对比 Stream 一侧的逐条 `XACK` 和用 `XCLAIM` 回收卡住的条目。",
          },
        },
        {
          ref: "m11.create-topics",
          note: {
            en: "Retention is explicit per topic (`retention.ms`), which is what allows a consumer that was down for hours to catch up, or a new consumer to start from the beginning.",
            zh: "每个 Topic 显式设置保留时间（`retention.ms`），这让宕机数小时的消费者能追上，也让新消费者能从头开始读。",
          },
        },
      ],
      testWalkthroughIds: ["wt.m11.kafka-unavailable", "KafkaConsumerIntegrationTest#tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates"],
      tradeoffs: [
        {
          option: { en: "Both: Streams inside, Kafka across (chosen)", zh: "两者并用：内部用 Streams，跨服务用 Kafka（本项目方案）" },
          pros: { en: "Admission + enqueue stay atomic; cross-service consumers are decoupled from the admission Redis; CDC via Debezium.", zh: "准入 + 入队保持原子；跨服务消费者与准入 Redis 解耦；通过 Debezium 实现 CDC。" },
          cons: { en: "Two messaging technologies to operate and monitor.", zh: "要运维和监控两套消息技术。" },
        },
        {
          option: { en: "Kafka only", zh: "只用 Kafka" },
          pros: { en: "One technology.", zh: "只有一种技术。" },
          cons: { en: "Admission becomes a dual write unless admission itself moves to PostgreSQL + outbox — losing the in-memory burst handling.", zh: "准入会变成双写，除非把准入本身移到 PostgreSQL + outbox——那就失去了内存中的突发处理能力。" },
        },
        {
          option: { en: "Redis Streams only", zh: "只用 Redis Streams" },
          pros: { en: "No new infrastructure.", zh: "不需要新基础设施。" },
          cons: { en: "No CDC ecosystem, memory-bound retention, other services coupled to the admission Redis.", zh: "没有 CDC 生态，保留受内存限制，其他服务与准入 Redis 耦合。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Kafka broker down (untested path)", zh: "Kafka Broker 宕机（未经测试的路径）" }, whatHappens: { en: "Registrations continue; domain events wait in `registration_domain_outbox`; the slots retain WAL. The runbook marks this path as untested.", zh: "报名继续进行；领域事件在 `registration_domain_outbox` 中等待；复制槽保留 WAL。runbook 把这条路径标注为未测试。" }, recovery: { en: "Restart Kafka, then Connect; events flow from the stored offsets.", zh: "先重启 Kafka，再重启 Connect；事件从已存储的 offset 继续流动。" } },
        { stage: { en: "Redis down", zh: "Redis 宕机" }, whatHappens: { en: "Admission fails with 503 (outcome unknown); no new work items; Kafka is unaffected.", zh: "准入失败返回 503（结果未知）；没有新的工作项；Kafka 不受影响。" }, recovery: { en: "The client polls status; nothing to replay in Kafka.", zh: "客户端轮询状态；Kafka 中没有需要重放的东西。" } },
      ],
      recall: [
        { prompt: { en: "What property of the current fulfillment queue would a move to Kafka lose?", zh: "如果迁到 Kafka，当前履约队列会失去什么性质？" }, answer: { en: "Atomicity of admission and enqueue: `XADD` runs in the same Lua script as `DECR` and `SADD`. With Kafka it becomes a dual write.", zh: "准入与入队的原子性：`XADD` 与 `DECR`、`SADD` 在同一个 Lua 脚本中执行。换成 Kafka 就变成双写。" } },
        { prompt: { en: "Which Kafka advantages are general rather than proven in this repo?", zh: "Kafka 的哪些优势只是通用特性，而不是本仓库证明过的？" }, answer: { en: "Replication, leader failover and broker-level availability: the lab has a single broker with replication factor 1, and a broker outage was never exercised.", zh: "副本、leader 故障转移和 Broker 级别的可用性：实验只有一个副本因子为 1 的 Broker，也从未演练过 Broker 宕机。" } },
      ],
      quizIds: ["q.m11.vs-ack-model", "q.m11.vs-decision", "q.m11.vs-interview"],
      interviewIds: ["q.m11.vs-interview"],
      spoken: {
        s30: "We use both on purpose. Redis Streams is the internal fulfillment queue because the XADD runs inside the same Lua script as the seat decision, so admission and enqueue are atomic. Kafka carries cross-service domain events and CDC, fed from PostgreSQL by Debezium, so there's no dual write and registration doesn't depend on Kafka.",
        s60: "The stream already worked and it has one property I didn't want to lose: the admission Lua script decrements the seat counter, adds the user to the admitted set and appends the work item in one atomic step. Moving that enqueue to Kafka would be a dual write. Kafka, on the other hand, gives retention-based replay, partitions keyed by aggregate, and Debezium for reading the WAL, which is what cross-service consumers and CDC need. And a lab experiment showed registrations still confirmed while Kafka Connect and the consumer were down. One caveat: our Kafka is a single broker, so replication and failover are not something we validated.",
        s120: "I'd frame it as matching each tool to the job. Fulfillment is an internal, single-service work queue tightly coupled to admission. The Lua script does DECR, SADD and XADD together, so a reserved seat always has a work item. The stream gives per-entry acknowledgment with a pending list and XCLAIM for recovery, which fits a work queue. Cross-service events are different: a downstream team needs durable history they can replay, ordering per aggregate, independence from the admission Redis, and a way to publish from the database without a dual write. That's Kafka plus Debezium's outbox router. The costs are real: two messaging systems, more monitoring, and Kafka's partition-level offsets mean a failing record blocks its partition. I'm also careful about claims — our Kafka is one KRaft node with replication factor one, so I would not claim high availability, and a broker outage wasn't tested; the experiments stopped Connect and the consumer, and registrations stayed correct.",
      },
      summary: {
        keyPoints: [
          { en: "Redis Streams: internal queue, atomic with admission via the Lua script.", zh: "Redis Streams：内部队列，通过 Lua 脚本与准入保持原子。" },
          { en: "Kafka: cross-service events and CDC, fed by Debezium, retention-based replay.", zh: "Kafka：跨服务事件与 CDC，由 Debezium 喂入，基于保留实现重放。" },
          { en: "Per-entry XACK vs per-partition offsets: different retry and blocking behaviour.", zh: "逐条 XACK 与按分区 offset：重试与阻塞行为不同。" },
          { en: "Single broker: no HA claim.", zh: "单 Broker：不声称高可用。" },
        ],
        misconceptions: [
          { en: "\"Kafka is strictly better than Redis Streams.\" — Not on the admission path.", zh: "“Kafka 全面优于 Redis Streams。”——在准入路径上不是。" },
          { en: "\"The project's Kafka is highly available.\" — One broker, replication factor 1.", zh: "“项目里的 Kafka 是高可用的。”——一个 Broker，副本因子 1。" },
        ],
      },
      glossary: ["g.m11-replication-factor", "g.m11-consumer-group"],
      playgrounds: ["l-end-to-end"],
      experiments: ["E17"],
    },
  ],

  // ======================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m11.offset-after-commit",
      testId: "KafkaConsumerIntegrationTest#theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt",
      kind: "integration",
      guarantee: { en: "The Kafka offset of a record is never committed while its database transaction is open or failed; it is committed only after the commit, and a failure inside the transaction leads to a redelivery that is applied once.", zh: "记录的 Kafka offset 在其数据库事务未完成或失败时绝不会被提交；只在提交之后才提交，而事务内的失败会导致重新投递并只应用一次。" },
      withoutImplementation: { en: "With auto-commit or an early `acknowledge()`, the observation inside the transaction would read `acknowledged=true`, and the forced failure would lose the event (no redelivery).", zh: "如果使用自动提交或过早 `acknowledge()`，事务内的观察会读到 `acknowledged=true`，强制失败会让事件丢失（不会重新投递）。" },
      whyNecessary: { en: "The ordering of commit and ack is invisible in unit tests; only a real broker shows the committed offset of the group at a precise moment.", zh: "提交与 ack 的先后顺序在单元测试中看不到；只有真实 Broker 能在精确时刻显示组的已提交 offset。" },
      realDeps: { en: "Real Kafka (`apache/kafka:4.2.2` Testcontainers, single node), real PostgreSQL, the real listener, processor and error handler.", zh: "真实 Kafka（`apache/kafka:4.2.2` Testcontainers，单节点）、真实 PostgreSQL、真实的监听器、处理器和错误处理器。" },
      mockedDeps: { en: "`FaultInjector` is a `@MockitoSpyBean`: its `beforeCommit()` and `afterCommit()` hooks are intercepted to observe state and to throw once.", zh: "`FaultInjector` 是 `@MockitoSpyBean`：拦截它的 `beforeCommit()` 和 `afterCommit()` 钩子来观察状态，并抛一次异常。" },
      dataSetup: { en: "A fresh confirmed event (random ids, version 1). The `@BeforeEach` waits until the group has committed everything earlier tests produced. Retries are shortened (max-retries 3, 20–100 ms backoff) by the base class.", zh: "一个新的确认事件（随机 id，版本 1）。`@BeforeEach` 等待组把之前测试产生的记录全部提交。基类缩短了重试（max-retries 3，退避 20–100 ms）。" },
      operation: { en: "Publish the record. On the first `beforeCommit()` (statements ran, not committed) record the committed inbox count from another connection and whether the offset is acknowledged, then throw `TransientProcessingException`. On `afterCommit()` record the same observation.", zh: "发布记录。第一次 `beforeCommit()`（语句已执行、尚未提交）时，用另一个连接记录已提交的 inbox 行数以及 offset 是否已确认，然后抛出 `TransientProcessingException`。在 `afterCommit()` 时做同样的记录。" },
      assertions: { en: "Inside the transaction: `inbox=0,acknowledged=false`. Between commit and ack: `inbox=1,acknowledged=false`. `beforeCommit` ran twice (failure + redelivery), one intent, retries +1, DLT +0.", zh: "事务内：`inbox=0,acknowledged=false`。提交与 ack 之间：`inbox=1,acknowledged=false`。`beforeCommit` 执行了两次（失败 + 重新投递），一条意图，retries +1，DLT +0。" },
      whyAssertionsProve: { en: "The two snapshots pin the offset state at both sides of the commit: not committed before, still not committed right after (the ack is after `afterCommit`). The retry count and single intent prove the failed attempt was redelivered and applied once.", zh: "两个快照把 offset 状态钉在提交的两侧：提交前未提交，提交刚完成时仍未提交（ack 在 `afterCommit` 之后）。重试计数和单一意图证明失败的那次被重新投递并只应用了一次。" },
      wouldFailIf: { en: "`enable-auto-commit` were true, the ack mode were not manual, `acknowledge()` moved above `processor.process`, or the exception were swallowed.", zh: "`enable-auto-commit` 为 true、ack 模式不是手动、`acknowledge()` 被移到 `processor.process` 之前，或异常被吞掉。" },
      doesNotProve: { en: "Behaviour with several consumer instances or concurrency > 1, a real process death (that is E05/E06), or broker failover (single broker).", zh: "多个消费者实例或并发度 > 1 时的行为、真实进程死亡（那是 E05/E06）、Broker 故障转移（单 Broker）。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaConsumerIntegrationTest#theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt",
      interviewAngle: { en: "\"How do you know you ack after the commit?\" — Describe the two observation points and what each would read if the order were wrong.", zh: "“你怎么知道是提交后才 ack 的？”——描述两个观察点，以及如果顺序错了各自会读到什么。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Spy hooks installed; group caught up; one new event.", zh: "安装监视钩子；组已追上；准备一个新事件。" } },
        { label: { en: "Act: first attempt", zh: "执行：第一次尝试" }, detail: { en: "Statements run inside the transaction; the hook reads committed state from another connection and throws.", zh: "事务内语句执行；钩子用另一个连接读取已提交状态并抛异常。" }, expectedState: { en: "inbox (committed) 0, offset not committed, transaction rolled back", zh: "inbox（已提交）0，offset 未提交，事务回滚" } },
        { label: { en: "Redelivery", zh: "重新投递" }, detail: { en: "The error handler seeks back; the second attempt commits; `afterCommit` observes before the ack.", zh: "错误处理器 seek 回退；第二次尝试提交；`afterCommit` 在 ack 之前观察。" }, expectedState: { en: "inbox 1, offset still not committed", zh: "inbox 1，offset 仍未提交" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "Offset eventually committed; one intent; one retry; no DLT.", zh: "offset 最终被提交；一条意图；一次重试；没有 DLT。" } },
      ],
      predict: { question: { en: "At the `afterCommit()` hook, has the offset been committed yet?", zh: "在 `afterCommit()` 钩子处，offset 已经提交了吗？" }, answer: { en: "No — `acknowledge()` is the statement after the hook. The test asserts `inbox=1,acknowledged=false` there.", zh: "没有——`acknowledge()` 是钩子之后的那条语句。测试在这里断言 `inbox=1,acknowledged=false`。" } },
      productionRefs: ["m11.listener-onrecord", "m11.app-yaml-kafka"],
      prereqLessons: ["m11-delivery-semantics"],
    },
    {
      id: "wt.m11.partition-order",
      testId: "KafkaConsumerIntegrationTest#eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion",
      kind: "integration",
      guarantee: { en: "Events of one registration (same key) end in the state of the highest aggregate version, whatever order the versions were published in.", zh: "同一笔报名（相同 key）的事件，无论各版本以何种顺序发布，最终都停在最高聚合版本的状态。" },
      withoutImplementation: { en: "Without the version guard, publishing 10, 12, 11, 12, 13 would leave whatever was applied last; publishing 2 then 1 would end CONFIRMED:1 instead of CANCELLED:2.", zh: "没有版本守卫的话，按 10、12、11、12、13 发布会停留在最后应用的那个；先 2 后 1 会以 CONFIRMED:1 结束，而不是 CANCELLED:2。" },
      whyNecessary: { en: "It runs the real key → partition → consumer path, so it checks both the transport ordering and the effect guard together.", zh: "它走真实的 key → 分区 → 消费者路径，同时检查传输顺序和效果守卫。" },
      realDeps: { en: "Real Kafka and PostgreSQL; `SyntheticEventPublisher.publishVersions` sends records keyed by the registration id.", zh: "真实 Kafka 与 PostgreSQL；`SyntheticEventPublisher.publishVersions` 发送以 registration id 为 key 的记录。" },
      mockedDeps: { en: "None on the processing path.", zh: "处理路径上没有 Mock。" },
      dataSetup: { en: "Registration A: versions [10, 12, 11, 12, 13] (even = Cancelled, odd = Confirmed). Registration B: versions [2, 1].", zh: "报名 A：版本 [10, 12, 11, 12, 13]（偶数 = Cancelled，奇数 = Confirmed）。报名 B：版本 [2, 1]。" },
      operation: { en: "Publish both sequences; wait until every event id has an inbox row.", zh: "发布两个序列；等待每个事件 id 都有 inbox 行。" },
      assertions: { en: "A ends `CONFIRMED:13`; B ends `CANCELLED:2`.", zh: "A 以 `CONFIRMED:13` 结束；B 以 `CANCELLED:2` 结束。" },
      whyAssertionsProve: { en: "All events were received (inbox rows), yet only strictly newer versions changed the row — so arrival order did not decide the result.", zh: "所有事件都被接收（有 inbox 行），但只有严格更新的版本改变了行——所以结果不由到达顺序决定。" },
      wouldFailIf: { en: "The upsert lost its `WHERE … aggregate_version < EXCLUDED.aggregate_version`, or used `<=`.", zh: "upsert 丢了 `WHERE … aggregate_version < EXCLUDED.aggregate_version`，或者用了 `<=`。" },
      doesNotProve: { en: "That real outbox events use these versions (only 1 and 2 exist in production), or ordering under several consumers.", zh: "不能证明真实 outbox 事件使用这些版本（生产中只有 1 和 2），也不能证明多消费者下的顺序。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaConsumerIntegrationTest#eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion",
      interviewAngle: { en: "Use it to show you separate transport order (key) from effect order (version guard).", zh: "用它说明你区分了传输顺序（key）和效果顺序（版本守卫）。" },
      steps: [
        { label: { en: "Publish A", zh: "发布 A" }, detail: { en: "10, 12, 11, 12, 13 — all keyed by registration A, so one partition.", zh: "10、12、11、12、13——都以报名 A 为 key，因此在同一分区。" } },
        { label: { en: "Apply", zh: "应用" }, detail: { en: "10 applied; 12 applied; 11 stale (no change); 12 equal (no change); 13 applied.", zh: "10 应用；12 应用；11 过期（无变化）；12 相等（无变化）；13 应用。" }, expectedState: { en: "CONFIRMED:13", zh: "CONFIRMED:13" } },
        { label: { en: "Publish B", zh: "发布 B" }, detail: { en: "2 then 1.", zh: "先 2 后 1。" }, expectedState: { en: "CANCELLED:2", zh: "CANCELLED:2" } },
      ],
      predict: { question: { en: "Versions arrive 10, 12, 11, 12, 13. How many projection updates happen?", zh: "版本按 10、12、11、12、13 到达。投影会被更新几次？" }, answer: { en: "Three (10, 12, 13). 11 is older and the second 12 is not strictly newer.", zh: "三次（10、12、13）。11 更旧，第二个 12 不是严格更新。" } },
      productionRefs: ["m13.inbox-doc", "m13.outbox-router"],
      prereqLessons: ["m11-partitions-keys-ordering"],
    },
    {
      id: "wt.m11.failure-classifier",
      testId: "FailureClassifierTest#aTimeoutIsRetriedWithoutAnEndAndNeverDeadLettered",
      kind: "unit",
      guarantee: { en: "A query timeout gets the unbounded backoff (never STOP), while a deadlock gets the bounded backoff that stops after `max-retries`.", zh: "查询超时得到无上限的退避（永不 STOP），而死锁得到在 `max-retries` 次后停止的有限退避。" },
      withoutImplementation: { en: "If timeouts were bounded, a slow database would turn valid events into dead letters after six attempts.", zh: "如果超时是有限重试，数据库变慢时有效事件会在六次后变成死信。" },
      whyNecessary: { en: "It pins the exact decision the error handler takes, without waiting for real backoffs.", zh: "它锁定了错误处理器的确切决策，而无需等待真实的退避时间。" },
      realDeps: { en: "The real `FailureClassifier` and the real backoff factory methods `KafkaConsumerConfig.unboundedBackOff` / `boundedBackOff`.", zh: "真实的 `FailureClassifier` 以及真实的退避工厂方法 `KafkaConsumerConfig.unboundedBackOff` / `boundedBackOff`。" },
      mockedDeps: { en: "None; no Spring, no Kafka.", zh: "无；没有 Spring，没有 Kafka。" },
      dataSetup: { en: "`Retry(10 ms, ×2.0, max 50 ms, maxRetries 3, permanent 0)`.", zh: "`Retry(10 ms, ×2.0, 上限 50 ms, maxRetries 3, permanent 0)`。" },
      operation: { en: "Classify `QueryTimeoutException`; draw 50 intervals from the unbounded backoff; draw 4 from the bounded one.", zh: "对 `QueryTimeoutException` 分类；从无上限退避中取 50 个间隔；从有限退避中取 4 个。" },
      assertions: { en: "Kind is INFRASTRUCTURE; all 50 unbounded intervals are not STOP and ≤ 50 ms; the bounded one gives 3 intervals then STOP.", zh: "分类为 INFRASTRUCTURE；50 个无上限间隔都不是 STOP 且 ≤ 50 ms；有限退避给出 3 个间隔后 STOP。" },
      whyAssertionsProve: { en: "50 is far beyond max-retries, so \"never gives up\" is demonstrated; the cap check proves the backoff stays bounded in delay.", zh: "50 远超 max-retries，证明了“永不放弃”；上限检查证明退避的延迟保持有界。" },
      wouldFailIf: { en: "`isSlowButAlive` were removed, or `unboundedBackOff` set max attempts.", zh: "移除 `isSlowButAlive`，或者 `unboundedBackOff` 设置了最大次数。" },
      doesNotProve: { en: "That the container actually applies this function — `KafkaConsumerIntegrationTest#aSlowButAliveDatabaseTimeoutIsRetriedBeyondTheBoundedRetriesAndNeverDeadLettered` covers that with a real broker.", zh: "不能证明容器真的应用了这个函数——`KafkaConsumerIntegrationTest#aSlowButAliveDatabaseTimeoutIsRetriedBeyondTheBoundedRetriesAndNeverDeadLettered` 用真实 Broker 覆盖了这一点。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=FailureClassifierTest",
      interviewAngle: { en: "\"Slow is not wrong\" — explain why a timeout is not a reason to give up on an event.", zh: "“慢不等于错”——解释为什么超时不是放弃一个事件的理由。" },
      steps: [
        { label: { en: "Classify", zh: "分类" }, detail: { en: "QueryTimeoutException → INFRASTRUCTURE.", zh: "QueryTimeoutException → INFRASTRUCTURE。" } },
        { label: { en: "Unbounded", zh: "无上限" }, detail: { en: "50 draws, none STOP, each ≤ 50 ms.", zh: "取 50 次，没有 STOP，每次 ≤ 50 ms。" } },
        { label: { en: "Bounded", zh: "有限" }, detail: { en: "3 draws then STOP → the DLT path.", zh: "取 3 次后 STOP → 走 DLT 路径。" } },
      ],
      productionRefs: ["m11.failure-classifier", "m11.backoffs", "m11.error-handler"],
      prereqLessons: ["m11-retry-dlt-lag"],
    },
    {
      id: "wt.m11.poison-dlt",
      testId: "KafkaConsumerIntegrationTest#aPoisonRecordGoesToTheDeadLetterTopicWithItsOriginalKeyAndBytes",
      kind: "integration",
      guarantee: { en: "An unparsable record is dead-lettered once, without retries, byte-for-byte with its key and the original topic header, and its source offset is committed afterwards.", zh: "无法解析的记录只被送入死信一次、不重试，key 与原始 Topic header 逐字节保留，之后提交其源 offset。" },
      withoutImplementation: { en: "A String deserializer would fail inside the client before the listener; retrying would block the partition; a stack-trace header would leak internals.", zh: "String 反序列化器会在监听器之前就在客户端内部失败；重试会阻塞分区；堆栈 header 会泄露内部细节。" },
      whyNecessary: { en: "Only a real broker can show the DLT record's bytes, headers and the committed source offset.", zh: "只有真实 Broker 能展示 DLT 记录的字节、headers 以及已提交的源 offset。" },
      realDeps: { en: "Real Kafka (source topic and `events.Registration.DLT`), real `DltRecoverer`, real error handler.", zh: "真实 Kafka（源 Topic 与 `events.Registration.DLT`）、真实 `DltRecoverer`、真实错误处理器。" },
      mockedDeps: { en: "None on the path.", zh: "路径上没有 Mock。" },
      dataSetup: { en: "Key `poison-<uuid>`, value `{not` + bytes 0xFF 0xFE + ` json` (not valid UTF-8, not JSON).", zh: "key 为 `poison-<uuid>`，value 为 `{not` + 字节 0xFF 0xFE + ` json`（既不是合法 UTF-8 也不是 JSON）。" },
      operation: { en: "Publish the record and read the DLT filtered by key.", zh: "发布记录，并按 key 过滤读取 DLT。" },
      assertions: { en: "Exactly one dead letter; value equals the original bytes; `kafka_dlt-original-topic` = source topic; exception header present; no stack-trace header; source offset committed; invalid +1, dlt +1, retries +0.", zh: "恰好一条死信；value 等于原始字节；`kafka_dlt-original-topic` = 源 Topic；存在异常 header；没有堆栈 header；源 offset 已提交；invalid +1、dlt +1、retries +0。" },
      whyAssertionsProve: { en: "Byte equality proves the `ByteArrayDeserializer` path; retries 0 proves `addNotRetryableExceptions`; the committed offset proves `setCommitRecovered(true)`.", zh: "字节相等证明走的是 `ByteArrayDeserializer` 路径；retries 为 0 证明 `addNotRetryableExceptions` 生效；已提交的 offset 证明 `setCommitRecovered(true)` 生效。" },
      wouldFailIf: { en: "The value deserializer were String/JSON, the parse exceptions were retryable, or `excludeHeader(EX_STACKTRACE)` were removed.", zh: "value 反序列化器改为 String/JSON、解析异常可重试，或移除了 `excludeHeader(EX_STACKTRACE)`。" },
      doesNotProve: { en: "How an operator replays a real dead letter (manual, by runbook).", zh: "运维人员如何重放真实死信（人工，按 runbook）。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaConsumerIntegrationTest#aPoisonRecordGoesToTheDeadLetterTopicWithItsOriginalKeyAndBytes",
      interviewAngle: { en: "Explain why the consumer reads bytes, and why the DLT must keep the original bytes.", zh: "解释消费者为什么读取字节，以及 DLT 为什么必须保留原始字节。" },
      steps: [
        { label: { en: "Publish garbage", zh: "发布垃圾数据" }, detail: { en: "Bytes that are neither UTF-8 nor JSON.", zh: "既不是 UTF-8 也不是 JSON 的字节。" } },
        { label: { en: "Parse fails", zh: "解析失败" }, detail: { en: "`InvalidEventException` → not retryable → `DltRecoverer`.", zh: "`InvalidEventException` → 不可重试 → `DltRecoverer`。" } },
        { label: { en: "DLT confirmed", zh: "DLT 已确认" }, detail: { en: "Then the source offset is committed.", zh: "随后提交源 offset。" }, expectedState: { en: "1 dead letter, offset past the poison", zh: "1 条死信，offset 越过毒记录" } },
      ],
      productionRefs: ["m11.dlt-recoverer", "m11.error-handler", "m11.app-yaml-kafka"],
      prereqLessons: ["m11-retry-dlt-lag"],
    },
    {
      id: "wt.m11.kafka-unavailable",
      testId: "KafkaUnavailableTest#theServiceIsLiveAndReadyWithoutAKafkaBroker",
      kind: "integration",
      guarantee: { en: "`notification-service` starts and reports liveness, readiness and overall health UP while no Kafka broker is reachable (ADR-8).", zh: "在没有可达 Kafka Broker 的情况下，`notification-service` 依然启动，并报告 liveness、readiness 与整体健康为 UP（ADR-8）。" },
      withoutImplementation: { en: "With `spring.kafka.admin.fail-fast=true`, a `KafkaAdmin`-based topic creation, or Kafka in the readiness group, the service would fail to start or stay unready, and an orchestrator would restart it in a loop.", zh: "若 `spring.kafka.admin.fail-fast=true`、使用基于 `KafkaAdmin` 的建 Topic，或把 Kafka 放进 readiness 组，服务会启动失败或一直未就绪，编排器会循环重启它。" },
      whyNecessary: { en: "Startup coupling is a configuration property; only booting the full context against an unreachable broker proves it.", zh: "启动耦合是一个配置属性；只有在不可达 Broker 下启动完整上下文才能证明它。" },
      realDeps: { en: "Full Spring Boot context, real PostgreSQL (readiness includes `db`).", zh: "完整 Spring Boot 上下文、真实 PostgreSQL（readiness 包含 `db`）。" },
      mockedDeps: { en: "None; the broker address is `127.0.0.1:1`, which refuses connections.", zh: "无；Broker 地址为 `127.0.0.1:1`，会拒绝连接。" },
      dataSetup: { en: "Default properties except the bootstrap servers.", zh: "除 bootstrap servers 外均为默认配置。" },
      operation: { en: "GET `/actuator/health/liveness`, `/readiness`, `/health`.", zh: "GET `/actuator/health/liveness`、`/readiness`、`/health`。" },
      assertions: { en: "All three return 200.", zh: "三者都返回 200。" },
      whyAssertionsProve: { en: "Readiness 200 with no broker proves Kafka is not a readiness dependency.", zh: "没有 Broker 时 readiness 为 200，证明 Kafka 不是 readiness 依赖。" },
      wouldFailIf: { en: "Kafka health were added to readiness, or topic creation blocked startup.", zh: "Kafka 健康检查被加入 readiness，或建 Topic 阻塞了启动。" },
      doesNotProve: { en: "That consumption resumes when the broker comes back (covered by the lab, E07). Note: the test's Javadoc says topic creation is enabled \"(the defaults)\", but `notification.kafka.create-topics` defaults to `false` in the current code — the comment is outdated.", zh: "不能证明 Broker 恢复后消费会继续（由实验 E07 覆盖）。注意：测试的 Javadoc 说建 Topic 是开启的“（默认值）”，但当前代码中 `notification.kafka.create-topics` 默认为 `false`——注释已过时。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaUnavailableTest",
      interviewAngle: { en: "\"What happens to your consumer service if Kafka is down?\" — It stays up and ready, and lag grows; readiness reflects only what it cannot work without.", zh: "“Kafka 宕机时你的消费服务会怎样？”——它保持运行和就绪，lag 增长；readiness 只反映它离开就无法工作的依赖。" },
      steps: [
        { label: { en: "Boot", zh: "启动" }, detail: { en: "Context starts with an unreachable broker.", zh: "在 Broker 不可达的情况下启动上下文。" } },
        { label: { en: "Probe", zh: "探测" }, detail: { en: "Liveness, readiness, health all 200.", zh: "liveness、readiness、health 均为 200。" } },
      ],
      productionRefs: ["m11.topic-provisioner-doc", "m11.app-yaml-kafka"],
      prereqLessons: ["m11-delivery-semantics"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m11.core-rf1-acks", category: "kafka", difficulty: "intermediate", format: "single", lessonId: "m11-kafka-core-concepts",
      prompt: { en: "The lab's producers use `acks=all`, and every topic has replication factor 1 on a single broker. What does `acks=all` guarantee here?", zh: "实验中的生产者使用 `acks=all`，所有 Topic 在单 Broker 上副本因子都是 1。这里的 `acks=all` 保证了什么？" },
      options: [
        { id: "a", text: { en: "The record survives the loss of the broker's disk", zh: "Broker 磁盘丢失后记录依然存在" }, correct: false, why: { en: "There is no other copy; a lost volume loses the record.", zh: "没有其他副本；卷丢了记录就丢了。" } },
        { id: "b", text: { en: "Only that the single leader wrote it — effectively the same as acks=1", zh: "只保证唯一的 leader 写入了它——实际上等同于 acks=1" }, correct: true, why: { en: "The in-sync replica set is just the leader.", zh: "ISR 只有 leader 本身。" } },
        { id: "c", text: { en: "Exactly-once delivery to consumers", zh: "对消费者恰好一次投递" }, correct: false, why: { en: "acks is a producer durability setting, unrelated to consumer semantics.", zh: "acks 是生产者的持久性设置，与消费者语义无关。" } },
        { id: "d", text: { en: "That the record is replicated to the controller", zh: "记录被复制到了 Controller" }, correct: false, why: { en: "The controller manages metadata, not partition replicas; here it is the same process anyway.", zh: "Controller 管理元数据，而不是分区副本；何况这里它们是同一个进程。" } },
      ],
      hints: [{ en: "What is in the in-sync replica set when there is one replica?", zh: "只有一个副本时，ISR 里有什么？" }],
      explanation: { en: "`acks=all` waits for all in-sync replicas. With replication factor 1 that is only the leader, so it is not stronger than `acks=1` in this lab. It is still the correct setting to carry to a replicated cluster.", zh: "`acks=all` 等待所有同步副本。副本因子为 1 时只有 leader，所以在本实验中并不比 `acks=1` 更强。但把它带到有副本的集群依然是正确的设置。" },
      refs: ["m11.compose-kafka", "m11.create-topics", "m11.producer-factory"],
    },
    {
      id: "q.m11.core-offset-truefalse", category: "kafka", difficulty: "foundation", format: "truefalse", lessonId: "m11-kafka-core-concepts",
      prompt: { en: "True or false: when a consumer group commits offset 42 for partition 1, Kafka deletes records 0–41 of that partition.", zh: "判断：当消费者组为分区 1 提交 offset 42 时，Kafka 会删除该分区的记录 0–41。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Commits do not delete anything; records stay until retention (7 days for events.Registration).", zh: "提交不会删除任何东西；记录一直保留到保留期结束（events.Registration 为 7 天）。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "The committed offset is only the group's reading position (the next record to read).", zh: "已提交 offset 只是该组的读取位置（下一条要读的记录）。" } },
      ],
      hints: [{ en: "Think about how a second group could read the same records.", zh: "想想第二个组如何读到同样的记录。" }],
      explanation: { en: "Retention, not consumption, removes records. That is why a new consumer group (or a reset group) can replay history.", zh: "删除记录的是保留策略，而不是消费。这就是新的消费者组（或重置后的组）能够重放历史的原因。" },
      refs: ["m11.create-topics"],
    },
    {
      id: "q.m11.part-predict-version", category: "kafka", difficulty: "intermediate", format: "predict", lessonId: "m11-partitions-keys-ordering",
      prompt: { en: "For one registration the consumer receives, in this order: Cancelled v2, then a replayed Confirmed v1. What is the projection afterwards, and how many notification intents exist?", zh: "对于同一笔报名，消费者按顺序收到：Cancelled v2，然后是一条被重放的 Confirmed v1。之后投影是什么？共有几条通知意图？" },
      code: { lang: "sql", code: "INSERT INTO registration_projection (...) VALUES (...)\nON CONFLICT (registration_id) DO UPDATE SET ...\nWHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version;\n-- intent inserted only when the projection row changed", caption: { en: "From InboxEventProcessor", zh: "摘自 InboxEventProcessor" } },
      options: [
        { id: "a", text: { en: "CONFIRMED:1, two intents", zh: "CONFIRMED:1，两条意图" }, correct: false, why: { en: "v1 is not newer than the stored v2; the upsert changes nothing.", zh: "v1 并不比已存的 v2 新；upsert 不改变任何东西。" } },
        { id: "b", text: { en: "CANCELLED:2, one intent (the cancellation)", zh: "CANCELLED:2，一条意图（取消）" }, correct: true, why: { en: "The stale v1 updates zero rows, and an intent is created only when the row changed.", zh: "过期的 v1 更新 0 行，而只有行发生变化时才创建意图。" } },
        { id: "c", text: { en: "CANCELLED:2, two intents", zh: "CANCELLED:2，两条意图" }, correct: false, why: { en: "That was the behaviour before review fix M2; the current code skips the intent for a stale event.", zh: "那是审查修复 M2 之前的行为；当前代码对过期事件不创建意图。" } },
      ],
      hints: [{ en: "Look at `projectionRows == 1 ? insertIntent : 0`.", zh: "看 `projectionRows == 1 ? insertIntent : 0`。" }],
      explanation: { en: "The version guard keeps CANCELLED:2, and because the stale event changed no row, no confirmation intent is created. `InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater` asserts exactly this.", zh: "版本守卫保持 CANCELLED:2；由于过期事件没有改变任何行，不会创建确认意图。`InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater` 正是断言这一点。" },
      refs: ["m13.inbox-doc", "m13.inbox-apply"],
      testIds: ["InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater"],
    },
    {
      id: "q.m11.part-key-choice", category: "kafka", difficulty: "l4", format: "decision", lessonId: "m11-partitions-keys-ordering",
      prompt: { en: "A flash-sale event receives 5,000 registrations in one minute. Which key for `events.Registration` keeps per-registration order without creating a hot partition?", zh: "一场秒杀活动在一分钟内收到 5000 笔报名。`events.Registration` 用哪种 key 既能保持按报名的顺序，又不会产生热点分区？" },
      options: [
        { id: "a", text: { en: "The group event id", zh: "活动 id" }, correct: false, why: { en: "All 5,000 registrations of the event hash to one partition — one hot partition, one consumer thread.", zh: "该活动的 5000 笔报名都哈希到同一个分区——一个热点分区、一个消费线程。" } },
        { id: "b", text: { en: "The registration id (aggregate id)", zh: "registration id（聚合 id）" }, correct: true, why: { en: "Each registration's events stay ordered and different registrations spread over partitions. This is what the outbox router does.", zh: "每笔报名的事件保持有序，不同报名分散到各分区。这正是 outbox router 的做法。" } },
        { id: "c", text: { en: "No key", zh: "不设 key" }, correct: false, why: { en: "Spreads load but loses per-registration order.", zh: "能分散负载，但失去按报名的顺序。" } },
        { id: "d", text: { en: "The event id (unique per event)", zh: "事件 id（每个事件唯一）" }, correct: false, why: { en: "Confirmed and Cancelled of one registration would have different keys and could land on different partitions.", zh: "同一笔报名的 Confirmed 与 Cancelled 会有不同的 key，可能落在不同分区。" } },
      ],
      hints: [{ en: "The ordering unit is the aggregate.", zh: "顺序的单位是聚合。" }],
      explanation: { en: "Key by the smallest unit whose events must be ordered — here the registration. The outbox router uses `aggregateid` for exactly this reason (ADR-7).", zh: "用“事件必须有序的最小单位”作为 key——这里就是报名。outbox router 正因为如此使用 `aggregateid`（ADR-7）。" },
      refs: ["m13.outbox-router"],
    },
    {
      id: "q.m11.part-interview", category: "kafka", difficulty: "l4", format: "open", lessonId: "m11-partitions-keys-ordering",
      prompt: { en: "Interview: \"How do you guarantee that a cancellation is never overwritten by an older confirmation in your Kafka consumer?\"", zh: "面试：“你如何保证在 Kafka 消费者中，取消永远不会被更旧的确认覆盖？”" },
      hints: [{ en: "Two layers: transport order and effect order.", zh: "两层：传输顺序与效果顺序。" }],
      explanation: { en: "A strong answer names the partition key, the in-place retry, and the version-guarded upsert, and admits there is no global order.", zh: "好的回答要说出分区 key、原地重试和带版本守卫的 upsert，并承认没有全局顺序。" },
      rubric: [
        { en: "Kafka orders only within a partition; the key chooses the partition", zh: "Kafka 只在分区内有序；key 决定分区" },
        { en: "Key = registration id (`aggregateid` via the outbox router)", zh: "Key = registration id（通过 outbox router 的 `aggregateid`）" },
        { en: "Retries in place (seek back), no retry topics", zh: "原地重试（seek 回退），不用重试 Topic" },
        { en: "Projection upsert only if aggregate_version is strictly newer; intent only if the row changed", zh: "只有 aggregate_version 严格更新时才 upsert 投影；只有行变化时才创建意图" },
        { en: "Evidence: real-broker test with versions 10, 12, 11, 12, 13", zh: "证据：用版本 10、12、11、12、13 的真实 Broker 测试" },
      ],
      commonMistakes: [
        { en: "Claiming Kafka orders the whole topic", zh: "声称 Kafka 对整个 Topic 有序" },
        { en: "Relying on the key alone and forgetting replays", zh: "只依赖 key，忘了重放" },
      ],
      modelAnswer: {
        en: "\"Kafka only orders within a partition, so we key every domain event by the registration id — Debezium's outbox router takes it from the aggregateid column. Confirmed and cancelled for one registration are therefore on the same partition, and we retry in place by seeking back instead of using retry topics, so a failed event can't be overtaken. But replays and redeliveries can still bring an older event later, so the projection upsert has a WHERE clause: stored version less than incoming version. A stale confirmation changes no row and creates no intent. We test it against a real broker by publishing out-of-order versions and checking the final state.\"",
        zh: "Kafka 只在分区内有序，所以每个领域事件都以 registration id 为 key——由 Debezium outbox router 从 aggregateid 列取得。同一笔报名的确认与取消因此在同一分区；我们用 seek 回退原地重试，而不是重试 Topic，失败事件不会被超车。但重放和重复投递仍可能让旧事件晚到，所以投影 upsert 带有 WHERE 子句：已存版本小于新版本。过期的确认不改变任何行、不创建意图。我们在真实 Broker 上发布乱序版本并检查最终状态来测试它。",
      },
      followUps: [
        { en: "What happens if you increase the partition count?", zh: "如果增加分区数会怎样？" },
        { en: "Why not key by the group event id?", zh: "为什么不以活动 id 为 key？" },
      ],
      refs: ["m13.outbox-router", "m13.inbox-doc", "m11.error-handler"],
      testIds: ["KafkaConsumerIntegrationTest#eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion"],
    },
    {
      id: "q.m11.group-broadcast", category: "kafka", difficulty: "foundation", format: "truefalse", lessonId: "m11-consumer-groups-rebalance",
      prompt: { en: "True or false: both activity-service replicas are in the consumer group `cache-invalidation`, so each CDC record is delivered to both replicas.", zh: "判断：两个 activity-service 副本都在消费者组 `cache-invalidation` 中，所以每条 CDC 记录都会投递给两个副本。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "A group assigns each partition to one member, so a record reaches one replica.", zh: "组把每个分区分配给一个成员，所以一条记录只到达一个副本。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "That is why the receiving replica publishes the revision on Redis Pub/Sub.", zh: "这就是收到记录的副本要在 Redis Pub/Sub 上发布修订号的原因。" } },
      ],
      hints: [{ en: "Work sharing vs broadcast.", zh: "分摊工作 vs 广播。" }],
      explanation: { en: "ADR-4: one shared group processes each record once; Pub/Sub fans the L1 invalidation out to every replica.", zh: "ADR-4：一个共享组让每条记录只被处理一次；Pub/Sub 把 L1 失效扇出到每个副本。" },
      refs: ["m12.cdc-consumer-doc", "m11.cdc-listener"],
    },
    {
      id: "q.m11.group-rebalance-race", category: "kafka", difficulty: "l4", format: "race", lessonId: "m11-consumer-groups-rebalance",
      prompt: { en: "Consumer A commits event E to `notification_db`, then freezes (long GC pause) before acknowledging. After 10 s the group removes A and assigns its partition to consumer B, which reads E again. What happens?", zh: "消费者 A 把事件 E 提交到 `notification_db` 后，在 ack 之前卡住（长时间 GC 停顿）。10 秒后组移除 A，把它的分区分给消费者 B，B 再次读到 E。会发生什么？" },
      options: [
        { id: "a", text: { en: "Two notification intents are created", zh: "创建了两条通知意图" }, correct: false, why: { en: "B's inbox insert hits the primary key (consumer, event_id) and returns 0 rows.", zh: "B 的 inbox 插入撞上主键 (consumer, event_id)，返回 0 行。" } },
        { id: "b", text: { en: "B counts a duplicate, changes nothing and commits the offset", zh: "B 计为一次重复，不做任何修改并提交 offset" }, correct: true, why: { en: "The inbox gate turns the redelivery into a no-op.", zh: "inbox 闸门把重新投递变成空操作。" } },
        { id: "c", text: { en: "E is lost because A owned it", zh: "E 丢失了，因为它属于 A" }, correct: false, why: { en: "Ownership moves with the partition; uncommitted records are redelivered.", zh: "所有权随分区转移；未提交的记录会被重新投递。" } },
        { id: "d", text: { en: "Kafka blocks B until A acknowledges", zh: "Kafka 阻塞 B，直到 A ack" }, correct: false, why: { en: "A is no longer a member; Kafka does not wait for it.", zh: "A 已不是成员；Kafka 不会等它。" } },
      ],
      hints: [{ en: "Same situation as a crash after commit, before ack.", zh: "和“提交后、ack 前崩溃”是同一种情况。" }],
      explanation: { en: "A rebalance redelivers uncommitted offsets. Correctness comes from the inbox primary key, not from the group. (If A wakes up and tries to commit, the commit is rejected because A no longer owns the partition.)", zh: "Rebalance 会重新投递未提交的 offset。正确性来自 inbox 主键，而不是消费者组。（如果 A 醒来尝试提交，会因为不再拥有该分区而被拒绝。）" },
      refs: ["m13.inbox-apply", "m11.app-yaml-kafka"],
    },
    {
      id: "q.m11.group-interview", category: "kafka", difficulty: "l4", format: "open", lessonId: "m11-consumer-groups-rebalance",
      prompt: { en: "Interview: \"You have two replicas consuming one topic in one consumer group, but every replica must clear its local cache. How did you solve it and what are the failure modes?\"", zh: "面试：“两个副本在同一个消费者组里消费一个 Topic，但每个副本都必须清除本地缓存。你是怎么解决的？有哪些失败模式？”" },
      hints: [{ en: "Separate the once-only work from the fan-out.", zh: "把“只做一次”的工作与扇出分开。" }],
      explanation: { en: "Name the work-sharing nature of groups, the Pub/Sub fan-out, the reconciler/TTL bound, and the alternative of unique groups.", zh: "说明组的工作分摊本质、Pub/Sub 扇出、对账器/TTL 兜底，以及每副本独立组的替代方案。" },
      rubric: [
        { en: "A consumer group delivers each record to one member", zh: "消费者组把每条记录只投递给一个成员" },
        { en: "Receiving replica raises the Redis fence and deletes L2 once", zh: "收到记录的副本只抬高一次 Redis 栅栏并删除 L2" },
        { en: "Publishes the revision on Redis Pub/Sub; every replica clears its L1", zh: "在 Redis Pub/Sub 上发布修订号；每个副本清除自己的 L1" },
        { en: "Lost Pub/Sub message → reconciler (3 s) and L1 TTL (15 s); measured heal 1792 ms (E11)", zh: "Pub/Sub 消息丢失 → 对账器（3 秒）和 L1 TTL（15 秒）；实测修复 1792 ms（E11）" },
        { en: "Alternative: one group per replica, and why it was not chosen", zh: "替代方案：每副本一个组，以及为什么没选它" },
      ],
      commonMistakes: [
        { en: "Believing a shared group broadcasts", zh: "以为共享组会广播" },
        { en: "Forgetting that Pub/Sub is fire-and-forget", zh: "忘了 Pub/Sub 是发完即忘的" },
      ],
      modelAnswer: {
        en: "\"A consumer group is work sharing, so only one replica gets each CDC record. We let that replica do the global part once — run the Lua script that raises the version fence and deletes the L2 entry — and then publish the revision on Redis Pub/Sub so every replica clears its own Caffeine. Pub/Sub can drop messages, so a reconciler compares L1 with the fence every three seconds and the L1 TTL is fifteen seconds; in an experiment a deliberately dropped message healed in under two seconds. A group per replica would also broadcast, but every replica would read everything and race on the fence.\"",
        zh: "消费者组是分摊工作的，所以每条 CDC 记录只有一个副本收到。我们让这个副本只做一次全局部分——执行抬高版本栅栏并删除 L2 条目的 Lua 脚本——然后在 Redis Pub/Sub 上发布修订号，让每个副本清除自己的 Caffeine。Pub/Sub 可能丢消息，所以对账器每 3 秒把 L1 与栅栏比较，L1 TTL 为 15 秒；实验中故意丢弃的一条消息在 2 秒内修复。每副本一个组也能广播，但每个副本都要读全部记录并争抢栅栏。",
      },
      followUps: [
        { en: "What is the session timeout and why did you change it?", zh: "会话超时是多少？为什么改它？" },
        { en: "What happens to in-flight records during a rebalance?", zh: "Rebalance 期间在途的记录会怎样？" },
      ],
      refs: ["m12.cdc-consumer-doc", "m11.cdc-listener", "m11.app-yaml-kafka"],
      testIds: ["CdcKafkaConsumerTests#theOtherReplicasL1IsClearedThroughPubSub"],
    },
    {
      id: "q.m11.deliv-order", category: "kafka", difficulty: "intermediate", format: "order", lessonId: "m11-delivery-semantics",
      prompt: { en: "Put the steps of `RegistrationEventListener#onRecord` in the order the code executes them for a valid record.", zh: "把 `RegistrationEventListener#onRecord` 处理一条有效记录的步骤按代码执行顺序排列。" },
      orderItems: [
        { en: "Parse the bytes into an `EventEnvelope`", zh: "把字节解析为 `EventEnvelope`" },
        { en: "`faults.beforeProcessing()` (lab hook)", zh: "`faults.beforeProcessing()`（实验钩子）" },
        { en: "`processor.process(event)` — one database transaction commits", zh: "`processor.process(event)`——一个数据库事务提交" },
        { en: "`faults.afterCommit()` (lab crash hook)", zh: "`faults.afterCommit()`（实验崩溃钩子）" },
        { en: "`acknowledgment.acknowledge()` — offset committed synchronously", zh: "`acknowledgment.acknowledge()`——同步提交 offset" },
      ],
      hints: [{ en: "The acknowledgment is the very last statement.", zh: "确认是最后一条语句。" }],
      explanation: { en: "Parse, process (commit), then acknowledge. The two lab hooks sit exactly at the crash windows E05/E06 exercise.", zh: "解析、处理（提交）、然后确认。两个实验钩子正好位于 E05/E06 演练的崩溃窗口。" },
      refs: ["m11.listener-onrecord"],
    },
    {
      id: "q.m11.deliv-findbug", category: "kafka", difficulty: "l4", format: "findbug", lessonId: "m11-delivery-semantics",
      prompt: { en: "This consumer is configured with `enable-auto-commit: false` and `ack-mode: manual_immediate`. Which line breaks the no-loss guarantee?", zh: "该消费者配置了 `enable-auto-commit: false` 和 `ack-mode: manual_immediate`。哪一行破坏了“不丢失”保证？" },
      code: { lang: "java", generic: true, code: "void onRecord(ConsumerRecord<String, byte[]> r, Acknowledgment ack) {   // 1\n    EventEnvelope e = parser.parse(r.value());                          // 2\n    try {                                                               // 3\n        processor.process(e);                                           // 4\n    } catch (RuntimeException ex) {                                     // 5\n        log.warn(\"processing failed\", ex);                              // 6\n    }                                                                   // 7\n    ack.acknowledge();                                                  // 8\n}", caption: { en: "Hypothetical variant (not project code)", zh: "假设的变体（非项目代码）" } },
      options: [
        { id: "a", text: { en: "Line 2: parsing before the transaction", zh: "第 2 行：在事务前解析" }, correct: false, why: { en: "Parsing first is what the project does; invalid records throw and go to the DLT.", zh: "先解析正是项目的做法；无效记录抛异常进入 DLT。" } },
        { id: "b", text: { en: "Lines 5–6: the exception is swallowed, so line 8 acknowledges a failed record", zh: "第 5–6 行：异常被吞掉，于是第 8 行确认了一条失败的记录" }, correct: true, why: { en: "A DB outage would ack every record without an effect. The project rethrows.", zh: "数据库故障时每条记录都会在没有效果的情况下被 ack。项目代码会重新抛出。" } },
        { id: "c", text: { en: "Line 8: MANUAL_IMMEDIATE commits too late", zh: "第 8 行：MANUAL_IMMEDIATE 提交得太晚" }, correct: false, why: { en: "Committing after the commit is the goal.", zh: "在提交之后再提交 offset 正是目标。" } },
      ],
      hints: [{ en: "What happens to the offset when `process` throws?", zh: "`process` 抛异常时 offset 会怎样？" }],
      explanation: { en: "The real listener rethrows after counting the failure, so the offset stays uncommitted and the error handler decides (retry or DLT).", zh: "真实的监听器在计数后重新抛出异常，offset 保持未提交，由错误处理器决定（重试或 DLT）。" },
      refs: ["m11.listener-onrecord"],
    },
    {
      id: "q.m11.deliv-interview", category: "kafka", difficulty: "l4", format: "open", lessonId: "m11-delivery-semantics",
      prompt: { en: "Interview: \"Is your Kafka consumer exactly-once?\"", zh: "面试：“你的 Kafka 消费者是 exactly-once 的吗？”" },
      hints: [{ en: "Separate delivery from effect.", zh: "把投递和效果分开。" }],
      explanation: { en: "The honest answer: no — at-least-once delivery with effectively-once business effects through the inbox.", zh: "诚实的回答：不是——至少一次投递，通过 inbox 实现业务效果恰好一次。" },
      rubric: [
        { en: "Delivery is at-least-once (Debezium, rebalances, crash between commit and ack)", zh: "投递是至少一次（Debezium、Rebalance、提交与 ack 之间崩溃）" },
        { en: "Offset committed after the DB commit: auto-commit off, MANUAL_IMMEDIATE", zh: "数据库提交之后提交 offset：关闭自动提交、MANUAL_IMMEDIATE" },
        { en: "Inbox row in the same transaction makes the effect effectively once", zh: "同一事务中的 inbox 行让效果恰好一次" },
        { en: "Kafka transactions / idempotent producer do not cover the PostgreSQL effect", zh: "Kafka 事务/幂等生产者覆盖不了 PostgreSQL 中的效果" },
        { en: "Evidence: E04 (810 duplicates, 0 extra effects), E05/E06 crash tests", zh: "证据：E04（810 次重复、0 次额外效果）、E05/E06 崩溃测试" },
      ],
      commonMistakes: [
        { en: "Saying yes because enable.idempotence is on", zh: "因为开了 enable.idempotence 就回答“是”" },
        { en: "Claiming global exactly-once", zh: "声称全局 exactly-once" },
      ],
      modelAnswer: {
        en: "\"No, and I'd be careful with that word. Delivery is at-least-once: Debezium can replay after a restart, a rebalance redelivers uncommitted offsets, and a crash between our database commit and the offset commit causes a redelivery. What we make exactly-once is the business effect, per consumer: the inbox row with primary key consumer and event id is inserted in the same transaction as the projection and the intent, and we acknowledge only after the commit. A duplicate inserts zero inbox rows and changes nothing. In the lab, 810 duplicate deliveries produced no extra effects, and crashes before and after the commit both ended with exactly one effect.\"",
        zh: "不是，而且我会谨慎使用这个词。投递是至少一次：Debezium 重启后可能重放，Rebalance 会重新投递未提交的 offset，数据库提交与 offset 提交之间崩溃也会导致重新投递。我们做到“恰好一次”的是每个消费者的业务效果：主键为 consumer + event id 的 inbox 行与投影、意图在同一事务中插入，并且只在提交后才 ack。重复投递插入 0 行 inbox，什么都不改变。实验中 810 次重复投递没有产生额外效果，提交前后的崩溃也都以恰好一次效果结束。",
      },
      followUps: [
        { en: "Why not use Kafka transactions?", zh: "为什么不用 Kafka 事务？" },
        { en: "What if the inbox row is deleted by retention and the event arrives again?", zh: "如果 inbox 行被保留策略删掉后事件再次到达会怎样？" },
      ],
      refs: ["m11.listener-onrecord", "m13.inbox-apply", "m11.app-yaml-kafka"],
      testIds: ["KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect"],
    },
    {
      id: "q.m11.retry-classify", category: "kafka", difficulty: "l4", format: "multi", lessonId: "m11-retry-dlt-lag",
      prompt: { en: "Which failures does `notification-service` retry **without limit** and never dead-letter? (Select all.)", zh: "`notification-service` 对哪些失败**无限重试**、绝不送入死信？（多选）" },
      options: [
        { id: "a", text: { en: "`CannotGetJdbcConnectionException` (database unreachable)", zh: "`CannotGetJdbcConnectionException`（数据库不可达）" }, correct: true, why: { en: "INFRASTRUCTURE.", zh: "属于 INFRASTRUCTURE。" } },
        { id: "b", text: { en: "`QueryTimeoutException` (database slow but alive)", zh: "`QueryTimeoutException`（数据库慢但活着）" }, correct: true, why: { en: "\"Slow is not wrong\": INFRASTRUCTURE.", zh: "“慢不等于错”：属于 INFRASTRUCTURE。" } },
        { id: "c", text: { en: "SQLSTATE 40P01 (deadlock)", zh: "SQLSTATE 40P01（死锁）" }, correct: false, why: { en: "BOUNDED_TRANSIENT: max-retries (6), then DLT.", zh: "BOUNDED_TRANSIENT：max-retries（6）次后进入 DLT。" } },
        { id: "d", text: { en: "`UnsupportedSchemaException` (schemaVersion 99)", zh: "`UnsupportedSchemaException`（schemaVersion 99）" }, correct: false, why: { en: "Not retryable: straight to the DLT.", zh: "不可重试：直接进入 DLT。" } },
        { id: "e", text: { en: "SQLSTATE 55P03 (lock not available)", zh: "SQLSTATE 55P03（锁不可用）" }, correct: true, why: { en: "Slow-but-alive: INFRASTRUCTURE.", zh: "慢但活着：属于 INFRASTRUCTURE。" } },
      ],
      hints: [{ en: "Is the event wrong, or is the database just busy?", zh: "是事件本身错了，还是数据库只是很忙？" }],
      explanation: { en: "Outages and timeouts mean the event is good; retrying forever protects it. Deadlocks resolve quickly and are bounded; unsupported schemas never succeed.", zh: "故障和超时意味着事件本身没问题；无限重试是在保护它。死锁很快会消失，因此有限重试；不支持的 schema 永远不会成功。" },
      refs: ["m11.failure-classifier", "m11.error-handler"],
      testIds: ["FailureClassifierTest#aSlowButAliveDatabaseIsInfrastructureNotBoundedTransient", "FailureClassifierTest#deadlocksAndSerializationFailuresStayBounded"],
    },
    {
      id: "q.m11.retry-dlt-name", category: "kafka", difficulty: "foundation", format: "complete", lessonId: "m11-retry-dlt-lag",
      prompt: { en: "Complete: `notification.kafka.topic` is `events.Registration` and `dlt-suffix` is `.DLT`. The consumer's dead-letter topic is ______.", zh: "填空：`notification.kafka.topic` 是 `events.Registration`，`dlt-suffix` 是 `.DLT`。消费者的死信 Topic 是 ______。" },
      accepted: ["events.Registration.DLT"],
      hints: [{ en: "`dltTopic()` returns `topic + dltSuffix`.", zh: "`dltTopic()` 返回 `topic + dltSuffix`。" }],
      explanation: { en: "`NotificationProperties.Kafka#dltTopic` concatenates the two; `create-topics.sh` creates `events.Registration.DLT` with one partition and 7-day retention.", zh: "`NotificationProperties.Kafka#dltTopic` 把两者拼接起来；`create-topics.sh` 以 1 个分区、7 天保留创建 `events.Registration.DLT`。" },
      refs: ["m11.kafka-props-record", "m11.create-topics"],
    },
    {
      id: "q.m11.retry-lag-grafana", category: "observability", difficulty: "l4", format: "grafana", lessonId: "m11-retry-dlt-lag",
      prompt: { en: "Dashboard 07, \"Consumer lag over time, broker-side (records)\": the `notification-service` lag has risen steadily for 5 minutes. \"Group members (broker view)\" shows 1 member, and the processing error rate is high. What is the most likely situation?", zh: "仪表盘 07 的“Consumer lag over time, broker-side (records)”：`notification-service` 的 lag 已稳定上升 5 分钟。“Group members (broker view)”显示有 1 个成员，处理错误率很高。最可能是什么情况？" },
      options: [
        { id: "a", text: { en: "The consumer is down", zh: "消费者宕机了" }, correct: false, why: { en: "A member is present; a dead service shows no members.", zh: "有成员存在；服务宕机时不会有成员。" } },
        { id: "b", text: { en: "Processing is failing and being retried in place — e.g. the database is unavailable — so the partition is blocked", zh: "处理在失败并原地重试——例如数据库不可用——因此分区被阻塞" }, correct: true, why: { en: "Lag with members present means slow or failing processing (runbook 4.4); infrastructure failures retry forever without moving the offset.", zh: "有成员但 lag 增长意味着处理慢或失败（runbook 4.4）；基础设施故障会无限重试而不移动 offset。" } },
        { id: "c", text: { en: "Records are being dead-lettered too fast", zh: "记录被送入死信的速度太快" }, correct: false, why: { en: "Dead-lettering commits offsets and would reduce lag, not grow it.", zh: "送入死信会提交 offset，会降低 lag 而不是增长。" } },
        { id: "d", text: { en: "Lag is in seconds, so 5 minutes of growth is normal", zh: "lag 的单位是秒，所以增长 5 分钟是正常的" }, correct: false, why: { en: "Lag is a record count, not a duration.", zh: "lag 是记录数，不是时间。" } },
      ],
      hints: [{ en: "Members present + errors + lag growing.", zh: "有成员 + 有错误 + lag 增长。" }],
      explanation: { en: "Check `otc.consumer.events{outcome=\"failed\"}` and the service log; `KafkaConsumerLagSustained` fires after 2 minutes above 1000 records.", zh: "检查 `otc.consumer.events{outcome=\"failed\"}` 和服务日志；lag 超过 1000 条持续 2 分钟后 `KafkaConsumerLagSustained` 会触发。" },
      refs: ["m11.alerts-lag", "m11.failure-classifier"],
    },
    {
      id: "q.m11.retry-interview", category: "kafka", difficulty: "l5", format: "open", lessonId: "m11-retry-dlt-lag",
      prompt: { en: "Interview: \"Walk me through your retry and dead-letter strategy. Why no retry topics?\"", zh: "面试：“讲讲你的重试与死信策略。为什么不用重试 Topic？”" },
      hints: [{ en: "Classification table, in-place retry, DLT guarantees.", zh: "分类表、原地重试、DLT 保证。" }],
      explanation: { en: "A strong answer gives the four classes, the order-preserving seek-back, and the fail-loudly DLT behaviour.", zh: "好的回答要给出四种分类、保持顺序的 seek 回退，以及 DLT 的“失败即报错”行为。" },
      rubric: [
        { en: "Four classes and their policies (non-retryable, infrastructure unbounded, bounded transient 6, permanent 0)", zh: "四种分类及其策略（不可重试、基础设施无限、有限瞬时 6 次、永久 0 次）" },
        { en: "In-place retry via DefaultErrorHandler seek-back preserves partition order; retry topics would reorder", zh: "通过 DefaultErrorHandler seek 回退原地重试保持分区顺序；重试 Topic 会打乱顺序" },
        { en: "DLT keeps key, bytes, headers; no stack trace", zh: "DLT 保留 key、字节、headers；不含堆栈" },
        { en: "Failed DLT publication → record not committed, redelivered", zh: "DLT 发布失败 → 记录不提交、重新投递" },
        { en: "Trade-off: head-of-line blocking, watched by the lag alert", zh: "取舍：队头阻塞，由 lag 告警监控" },
      ],
      commonMistakes: [
        { en: "Dead-lettering on timeouts", zh: "超时就送入死信" },
        { en: "Claiming retry topics exist in this project", zh: "声称本项目有重试 Topic" },
      ],
      modelAnswer: {
        en: "\"We classify each failure first. Unparsable or unsupported-schema records go straight to events.Registration.DLT. Database outages and slow-but-alive timeouts retry forever with capped backoff, because the event is fine. Deadlocks and unexpected errors get six retries, and business-permanent errors none. All retries are in place: Spring's DefaultErrorHandler seeks back to the failed record, so the registration's later events can't overtake it — retry topics would break that ordering. Dead letters keep the original key, bytes and headers plus the source offset, and if the DLT write fails, we don't commit, so the record comes back. The cost is head-of-line blocking, so we alert on sustained broker-side lag.\"",
        zh: "我们先给每个失败分类。无法解析或 schema 不支持的记录直接进入 events.Registration.DLT。数据库故障和“慢但活着”的超时会带上限退避地无限重试，因为事件本身没问题。死锁和未知错误重试 6 次，永久业务错误不重试。所有重试都是原地的：Spring 的 DefaultErrorHandler seek 回失败记录，所以该报名后续的事件不会超车——重试 Topic 会破坏这种顺序。死信保留原始 key、字节、headers 以及源 offset；如果写 DLT 失败就不提交，记录会再回来。代价是队头阻塞，所以我们对 Broker 侧持续的 lag 告警。",
      },
      followUps: [
        { en: "How would you replay a real dead letter?", zh: "你会如何重放一条真实的死信？" },
        { en: "What does the CDC consumer do differently when Redis is down?", zh: "Redis 宕机时 CDC 消费者有什么不同的做法？" },
      ],
      refs: ["m11.error-handler", "m11.failure-classifier", "m11.dlt-recoverer"],
      testIds: ["KafkaConsumerIntegrationTest#transientErrorsAreRetriedUntilTheRecordSucceeds", "KafkaConsumerIntegrationTest#aFailedDeadLetterPublicationDoesNotLoseOrCommitTheRecord"],
    },
    {
      id: "q.m11.vs-ack-model", category: "kafka", difficulty: "intermediate", format: "single", lessonId: "m11-kafka-vs-redis-streams",
      prompt: { en: "A record at offset 10 fails repeatedly while offsets 11–20 on the same partition are fine. Compared with a Redis Stream consumer group, what is different in Kafka?", zh: "offset 10 的记录反复失败，而同一分区上 offset 11–20 都没问题。与 Redis Stream 消费者组相比，Kafka 有什么不同？" },
      options: [
        { id: "a", text: { en: "Kafka can acknowledge 11–20 individually and leave 10 pending", zh: "Kafka 可以单独确认 11–20，让 10 保持待处理" }, correct: false, why: { en: "That is the Redis Streams PEL model (XACK per entry).", zh: "那是 Redis Streams 的 PEL 模型（逐条 XACK）。" } },
        { id: "b", text: { en: "Kafka commits one offset per partition, so with in-place retry 11–20 wait behind 10", zh: "Kafka 每个分区只提交一个 offset，所以原地重试时 11–20 要排在 10 后面等" }, correct: true, why: { en: "The committed offset is a single position; committing 21 would skip 10.", zh: "已提交 offset 是单一位置；提交 21 就会跳过 10。" } },
        { id: "c", text: { en: "Kafka automatically moves 10 to a retry topic", zh: "Kafka 会自动把 10 移到重试 Topic" }, correct: false, why: { en: "Nothing is automatic; this project deliberately has no retry topics.", zh: "没有任何自动行为；本项目刻意不使用重试 Topic。" } },
      ],
      hints: [{ en: "One number per partition.", zh: "每个分区一个数字。" }],
      explanation: { en: "Kafka's cumulative offset is why a failing record blocks its partition; Redis Streams tracks each pending entry and can XCLAIM it independently.", zh: "Kafka 的累积 offset 是失败记录会阻塞分区的原因；Redis Streams 跟踪每个待处理条目，可以单独 XCLAIM。" },
      refs: ["m11.error-handler"],
    },
    {
      id: "q.m11.vs-decision", category: "system-design", difficulty: "l4", format: "decision", lessonId: "m11-kafka-vs-redis-streams",
      prompt: { en: "Someone proposes replacing the fulfillment Redis Stream with a Kafka topic. What is the strongest technical objection in this codebase?", zh: "有人提议把履约用的 Redis Stream 换成 Kafka Topic。在这个代码库中，最有力的技术反对理由是什么？" },
      options: [
        { id: "a", text: { en: "Kafka cannot handle the throughput", zh: "Kafka 扛不住这个吞吐量" }, correct: false, why: { en: "Not supported by any evidence; Kafka throughput is not the issue.", zh: "没有任何证据支持；Kafka 的吞吐量不是问题。" } },
        { id: "b", text: { en: "Admission and enqueue would no longer be atomic: XADD runs inside the admission Lua script today", zh: "准入与入队将不再原子：现在 XADD 在准入 Lua 脚本内执行" }, correct: true, why: { en: "Moving the enqueue to Kafka creates a dual write between Redis and Kafka.", zh: "把入队移到 Kafka 会在 Redis 与 Kafka 之间形成双写。" } },
        { id: "c", text: { en: "Kafka has no consumer groups", zh: "Kafka 没有消费者组" }, correct: false, why: { en: "It does.", zh: "它有。" } },
        { id: "d", text: { en: "Kafka cannot store JSON", zh: "Kafka 不能存 JSON" }, correct: false, why: { en: "Values are bytes; JSON is fine.", zh: "value 是字节；JSON 没问题。" } },
      ],
      hints: [{ en: "Look at the three writes of `admit-group-event.lua`.", zh: "看 `admit-group-event.lua` 的三个写操作。" }],
      explanation: { en: "`DECR`, `SADD`, `XADD` run in one script execution. Keeping the work queue next to the decision is the reason ADR-1 keeps Redis Streams.", zh: "`DECR`、`SADD`、`XADD` 在一次脚本执行中完成。让工作队列紧挨着决策，正是 ADR-1 保留 Redis Streams 的原因。" },
      refs: ["m11.admit-xadd"],
    },
    {
      id: "q.m11.vs-interview", category: "project", difficulty: "l4", format: "open", lessonId: "m11-kafka-vs-redis-streams",
      prompt: { en: "Interview: \"You already had Redis Streams. Why did you add Kafka, and what did you not prove about it?\"", zh: "面试：“你们已经有 Redis Streams 了，为什么还要加 Kafka？关于它，你们有哪些没有证明的？”" },
      hints: [{ en: "Job fit, then honest limits.", zh: "先讲适用场景，再讲诚实的边界。" }],
      explanation: { en: "Name the atomic admission+enqueue, the cross-service/CDC needs, E17, and the single-broker limit.", zh: "说出准入+入队的原子性、跨服务/CDC 需求、E17，以及单 Broker 的局限。" },
      rubric: [
        { en: "Streams stays: XADD atomic with DECR/SADD in the admission script", zh: "保留 Streams：XADD 在准入脚本中与 DECR/SADD 原子执行" },
        { en: "Kafka for cross-service events and CDC: retention/replay, partition-by-aggregate, Debezium", zh: "Kafka 用于跨服务事件与 CDC：保留/重放、按聚合分区、Debezium" },
        { en: "No dual write: events come from the outbox via the WAL", zh: "没有双写：事件经 WAL 来自 outbox" },
        { en: "Registration independent of Kafka (E17)", zh: "报名不依赖 Kafka（E17）" },
        { en: "Not proven: replication, failover, broker outage (single broker, RF 1)", zh: "未证明：副本、故障转移、Broker 宕机（单 Broker，RF 1）" },
      ],
      commonMistakes: [
        { en: "\"Kafka is more scalable\" with no link to the problem", zh: "说“Kafka 更可扩展”却不联系实际问题" },
        { en: "Claiming high availability", zh: "声称高可用" },
      ],
      modelAnswer: {
        en: "\"Each fits a different job. The stream is our internal fulfillment queue, and its big advantage is that the admission Lua script appends the work item in the same atomic step as reserving the seat — no dual write. Kafka is for things leaving the service: domain events for notification-service and CDC for cache invalidation. Those need replayable retention, ordering per aggregate, and Debezium reading the WAL, so the events come from the database instead of a second write. Registration doesn't wait for Kafka; an experiment confirmed twenty of twenty registrations while Connect and the consumer were down. What I didn't prove: our Kafka is one KRaft broker with replication factor one, and we never tested a broker outage, so I don't claim high availability.\"",
        zh: "两者适合不同的工作。Stream 是内部履约队列，最大的优势是准入 Lua 脚本在预留座位的同一个原子步骤里追加工作项——没有双写。Kafka 用于离开服务的东西：发给 notification-service 的领域事件，以及用于缓存失效的 CDC。它们需要可重放的保留、按聚合的顺序，以及读取 WAL 的 Debezium，这样事件来自数据库，而不是第二次写入。报名不等待 Kafka；实验在 Connect 和消费者宕机时确认了 20/20 笔报名。我没有证明的是：我们的 Kafka 是一个副本因子为 1 的 KRaft Broker，也从未测试过 Broker 宕机，所以我不声称高可用。",
      },
      followUps: [
        { en: "What would change for a multi-broker production setup?", zh: "换成多 Broker 生产环境需要改什么？" },
      ],
      refs: ["m11.admit-xadd", "m11.compose-kafka", "m11.create-topics"],
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m11.offset-vs-lsn", topic: "kafka", front: { en: "Kafka offset vs PostgreSQL LSN", zh: "Kafka offset 与 PostgreSQL LSN" }, back: { en: "An offset is a record's position in one Kafka partition (a consumer group commits the next one to read). An LSN is a byte position in PostgreSQL's WAL. Debezium turns WAL positions (LSN) into Kafka records (offsets); its slot remembers a confirmed LSN, Connect remembers it in `connect-offsets`.", zh: "offset 是记录在某个 Kafka 分区中的位置（消费者组提交下一条要读的）。LSN 是 PostgreSQL WAL 中的字节位置。Debezium 把 WAL 位置（LSN）变成 Kafka 记录（offset）；复制槽记住已确认的 LSN，Connect 把它记在 `connect-offsets` 中。" }, example: { en: "A captured record shows `source.lsn: 92865760` and Kafka `offset: 74`.", zh: "一条捕获的记录显示 `source.lsn: 92865760`，Kafka `offset: 74`。" }, ref: "m12.sample-update-revision", terms: ["offset", "LSN"] },
    { id: "fc.m11.shared-group-not-broadcast", topic: "kafka", front: { en: "Why is a shared consumer group not broadcast?", zh: "为什么共享消费者组不是广播？" }, back: { en: "A group assigns each partition to one member, so each record is processed by one member. For broadcast use one group per receiver or a separate fan-out (here Redis Pub/Sub after the fence update).", zh: "组把每个分区分给一个成员，所以每条记录只被一个成员处理。要广播，就每个接收者一个组，或另设扇出（这里是在更新栅栏后用 Redis Pub/Sub）。" }, ref: "m12.cdc-consumer-doc", terms: ["consumer group"] },
    { id: "fc.m11.manual-immediate", topic: "kafka", front: { en: "MANUAL vs MANUAL_IMMEDIATE", zh: "MANUAL 与 MANUAL_IMMEDIATE" }, back: { en: "Both need `acknowledge()`. MANUAL defers the commit to the end of the poll batch; MANUAL_IMMEDIATE commits synchronously at the call — exactly after this record's DB commit.", zh: "两者都需要 `acknowledge()`。MANUAL 把提交推迟到这批 poll 结束；MANUAL_IMMEDIATE 在调用时同步提交——恰好在这条记录的数据库提交之后。" }, ref: "m11.app-yaml-kafka" },
    { id: "fc.m11.rf1", topic: "kafka", front: { en: "What does acks=all mean with replication factor 1?", zh: "副本因子为 1 时 acks=all 意味着什么？" }, back: { en: "Nothing more than acks=1: the only in-sync replica is the leader. The lab is a single KRaft broker — no replication, no HA claim.", zh: "与 acks=1 没有区别：唯一的同步副本就是 leader。实验环境是单个 KRaft Broker——没有副本，不声称高可用。" }, ref: "m11.compose-kafka" },
    { id: "fc.m11.no-retry-topics", topic: "kafka", front: { en: "Why does the project have no retry topics?", zh: "为什么项目没有重试 Topic？" }, back: { en: "Retry topics move a failed record out of its partition, so later events of the same registration could overtake it. DefaultErrorHandler retries in place by seeking back.", zh: "重试 Topic 会把失败记录移出所在分区，同一报名的后续事件可能超车。DefaultErrorHandler 通过 seek 回退原地重试。" }, ref: "m11.error-handler" },
    { id: "fc.m11.slow-not-wrong", topic: "kafka", front: { en: "\"Slow is not wrong\" — which failures are never dead-lettered?", zh: "“慢不等于错”——哪些失败永远不会进入死信？" }, back: { en: "INFRASTRUCTURE: DB unreachable, and slow-but-alive (query/transaction/lock timeout, SQLSTATE 55P03, 57014). Retried forever with capped backoff.", zh: "INFRASTRUCTURE：数据库不可达，以及“慢但活着”（查询/事务/锁超时，SQLSTATE 55P03、57014）。以带上限的退避无限重试。" }, ref: "m11.failure-classifier" },
    { id: "fc.m11.lag-is-count", topic: "observability", front: { en: "Is consumer lag a latency?", zh: "消费者 lag 是延迟吗？" }, back: { en: "No — it is records between log end and committed offset. Lag with members = slow/failing processing; lag with no members = consumer down.", zh: "不是——它是日志末端与已提交 offset 之间的记录数。有成员但有 lag = 处理慢或失败；没有成员且有 lag = 消费者宕机。" }, ref: "m11.alerts-lag" },
    { id: "fc.m11.dlt-fails", topic: "kafka", front: { en: "What happens if publishing to the DLT fails?", zh: "如果发布到 DLT 失败会怎样？" }, back: { en: "`setFailIfSendResultIsError(true)` makes the recoverer throw; the record is not recovered, its offset is not committed, and it is delivered again. Exactly one dead letter exists once the publish succeeds.", zh: "`setFailIfSendResultIsError(true)` 让 recoverer 抛异常；记录不算已恢复，offset 不提交，并再次投递。发布成功后恰好存在一条死信。" }, ref: "m11.dlt-recoverer" },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m11-partition", en: "Partition (Kafka)", zh: "分区（Kafka）", definition: { en: "An ordered, append-only sub-log of a topic. Records in one partition have increasing offsets and are read in order; there is no order across partitions.", zh: "Topic 的一个有序、只追加的子日志。同一分区内的记录 offset 递增并按序读取；跨分区没有顺序。" }, projectExample: { en: "`events.Registration` and `otc.public.group_events` have 3 partitions; both DLTs have 1.", zh: "`events.Registration` 和 `otc.public.group_events` 各有 3 个分区；两个 DLT 各 1 个。" }, pronunciation: "par-TISH-un", lessonIds: ["m11-kafka-core-concepts", "m11-partitions-keys-ordering"] },
    { id: "g.m11-offset", en: "Offset (Kafka)", zh: "偏移量 Offset（Kafka）", definition: { en: "A record's position within one partition. A consumer group commits, per partition, the offset of the next record to read.", zh: "记录在某个分区内的位置。消费者组为每个分区提交下一条要读取记录的 offset。" }, projectExample: { en: "notification-service commits it with `acknowledge()` after the database commit (MANUAL_IMMEDIATE).", zh: "notification-service 在数据库提交后用 `acknowledge()` 提交它（MANUAL_IMMEDIATE）。" }, lessonIds: ["m11-kafka-core-concepts", "m11-delivery-semantics"] },
    { id: "g.m11-replication-factor", en: "Replication factor", zh: "副本因子", definition: { en: "How many brokers hold a copy of each partition. With RF 1 there is a single copy and acks=all equals acks=1.", zh: "每个分区有多少个 Broker 持有副本。RF 为 1 时只有一份，acks=all 等同于 acks=1。" }, projectExample: { en: "Every lab topic is created with `--replication-factor 1` on one KRaft node.", zh: "实验中每个 Topic 都在一个 KRaft 节点上以 `--replication-factor 1` 创建。" }, lessonIds: ["m11-kafka-core-concepts", "m11-kafka-vs-redis-streams"] },
    { id: "g.m11-partition-key", en: "Partition key", zh: "分区键", definition: { en: "The record key used by the partitioner (murmur2 hash mod partitions) to choose a partition; equal keys go to the same partition.", zh: "分区器用来选择分区的记录 key（murmur2 哈希对分区数取模）；相同的 key 去往同一分区。" }, projectExample: { en: "Domain events: the registration id (`aggregateid`); CDC: `{\"id\": <group event id>}`.", zh: "领域事件：registration id（`aggregateid`）；CDC：`{\"id\": <活动 id>}`。" }, lessonIds: ["m11-partitions-keys-ordering"] },
    { id: "g.m11-aggregate-version", en: "Aggregate version", zh: "聚合版本", definition: { en: "The position of an event in the life of one aggregate; consumers ignore an event whose version is not newer than the stored one.", zh: "事件在某个聚合生命周期中的位置；消费者忽略版本不比已存版本新的事件。" }, projectExample: { en: "RegistrationConfirmed = 1, RegistrationCancelled = 2; the projection upsert requires `aggregate_version < EXCLUDED.aggregate_version`.", zh: "RegistrationConfirmed = 1，RegistrationCancelled = 2；投影 upsert 要求 `aggregate_version < EXCLUDED.aggregate_version`。" }, lessonIds: ["m11-partitions-keys-ordering", "m13-dlt-replay-ordering"] },
    { id: "g.m11-consumer-group", en: "Consumer group (Kafka)", zh: "消费者组（Kafka）", definition: { en: "A set of consumers sharing a group id; each partition is assigned to one member, and offsets are committed per group and partition.", zh: "共享同一 group id 的一组消费者；每个分区分配给一个成员，offset 按组和分区提交。" }, projectExample: { en: "`notification-service` and `cache-invalidation`; Kafka Connect also uses the group protocol (`otc-connect`).", zh: "`notification-service` 和 `cache-invalidation`；Kafka Connect 也使用组协议（`otc-connect`）。" }, lessonIds: ["m11-consumer-groups-rebalance"] },
    { id: "g.m11-rebalance", en: "Rebalance", zh: "再平衡 Rebalance", definition: { en: "Reassignment of partitions among group members when one joins, leaves or misses heartbeats past the session timeout.", zh: "当成员加入、离开或心跳超过会话超时，组内分区重新分配的过程。" }, projectExample: { en: "`session.timeout.ms` is 10 s in notification-service; `ConsumerRebalanceMetrics` counts callbacks.", zh: "notification-service 中 `session.timeout.ms` 为 10 秒；`ConsumerRebalanceMetrics` 统计回调次数。" }, pronunciation: "ree-BAL-ance", lessonIds: ["m11-consumer-groups-rebalance"] },
    { id: "g.m11-at-least-once", en: "At-least-once delivery", zh: "至少一次投递", definition: { en: "Every message is delivered one or more times; nothing is lost but duplicates are possible, so effects must be idempotent.", zh: "每条消息被投递一次或多次；不会丢失但可能重复，所以效果必须幂等。" }, projectExample: { en: "Debezium replays after restart; the consumer acks after commit; the inbox absorbs duplicates.", zh: "Debezium 重启后重放；消费者提交后才 ack；inbox 吸收重复。" }, lessonIds: ["m11-delivery-semantics"] },
    { id: "g.m11-manual-immediate", en: "MANUAL_IMMEDIATE ack mode", zh: "MANUAL_IMMEDIATE 确认模式", definition: { en: "Spring Kafka container ack mode where `Acknowledgment.acknowledge()` commits the offset synchronously at the call.", zh: "Spring Kafka 容器的一种确认模式：`Acknowledgment.acknowledge()` 在调用时同步提交 offset。" }, projectExample: { en: "Used by both RegistrationEventListener and CdcCacheInvalidationConsumer.", zh: "RegistrationEventListener 和 CdcCacheInvalidationConsumer 都使用它。" }, lessonIds: ["m11-delivery-semantics"] },
    { id: "g.m11-dead-letter-topic", en: "Dead-letter topic (DLT)", zh: "死信 Topic（DLT）", definition: { en: "A topic where a consumer publishes records it gave up on, with diagnostic headers, so the partition can move on and a human can decide.", zh: "消费者把放弃处理的记录（带诊断 headers）发布到的 Topic，以便分区继续前进，由人来决定后续。" }, projectExample: { en: "`events.Registration.DLT` and `otc.public.group_events.DLT`, 1 partition each.", zh: "`events.Registration.DLT` 和 `otc.public.group_events.DLT`，各 1 个分区。" }, lessonIds: ["m11-retry-dlt-lag", "m13-dlt-replay-ordering"] },
    { id: "g.m11-consumer-lag", en: "Consumer lag", zh: "消费者 Lag", definition: { en: "Per partition: log-end offset minus the group's committed offset — a backlog count, not a time.", zh: "每个分区：日志末端 offset 减去组的已提交 offset——是积压数量，不是时间。" }, projectExample: { en: "Broker-side `kafka_consumergroup_lag`; alert `KafkaConsumerLagSustained` (> 1000 for 2 min, lab default).", zh: "Broker 侧 `kafka_consumergroup_lag`；告警 `KafkaConsumerLagSustained`（超过 1000 持续 2 分钟，实验默认值）。" }, lessonIds: ["m11-retry-dlt-lag"] },
    { id: "g.m11-head-of-line", en: "Head-of-line blocking", zh: "队头阻塞", definition: { en: "A stuck first item prevents the items behind it from being processed.", zh: "排在最前面的项目卡住，导致后面的项目都无法被处理。" }, projectExample: { en: "In-place retry of an INFRASTRUCTURE failure stalls the partition; the CDC consumer stalls on purpose while Redis is down.", zh: "对 INFRASTRUCTURE 失败的原地重试会卡住分区；Redis 宕机时 CDC 消费者故意卡住。" }, lessonIds: ["m11-retry-dlt-lag"] },
  ],
}

export default bundle
