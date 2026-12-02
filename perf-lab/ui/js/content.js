/* Static explanatory content and the architecture diagram.
 * This is documentation about the design (written from the repository sources), never measured data.
 * Measured numbers always come from the orchestrator. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var esc = PL.u.esc;

  var SRC = {
    seatStore: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventSeatStore.java",
    admit: "Project/Backend/activity-service/src/main/resources/redis/admit-group-event.lua",
    releaseAck: "Project/Backend/activity-service/src/main/resources/redis/release-and-ack-group-event.lua",
    release: "Project/Backend/activity-service/src/main/resources/redis/release-group-event.lua",
    consumer: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventRegistrationConsumer.java",
    fulfil: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/RegistrationFulfillmentService.java",
    regService: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationService.java",
    repo: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/repository/GroupEventRepository.java",
    v2: "Project/Backend/activity-service/src/main/resources/db/migration/V2__event_registrations.sql",
    fault: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/PerfLabFaultController.java"
  };
  var T = "Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/";

  var CONTENT = {
    S01: {
      problem: "A registration request must be answered fast, yet the durable result is written later. The baseline shows that, at a modest pace, every admitted participant ends in a terminal state, no one is registered twice, no seat is oversold and the Redis counter and PostgreSQL agree once the system is quiet.",
      why: "Admission (Redis Lua) and fulfilment (stream consumer writing PostgreSQL) are separate stages. The API answers 202 QUEUED after the atomic admission; the consumer then commits the registration. PostgreSQL stays the authority: the guarded UPDATE and the partial unique index decide, Redis only controls entry.",
      components: [
        ["Edge (nginx) and JWT check", "Routes /api to activity-service; the service validates the Keycloak token."],
        ["Lua admission script", "One atomic step: duplicate check, event window, seat counter DECR, admitted set add, stream XADD."],
        ["Redis Stream and consumer group", "Durable queue of admissions; the consumer reads, writes PostgreSQL, then acknowledges."],
        ["Fulfilment transaction", "Inserts the registration and runs tryReserveSeat in one transaction."],
        ["PostgreSQL", "Authoritative: seats_taken, CHECK (seats_taken <= capacity), partial unique index on active registrations."]
      ],
      sources: [SRC.admit, SRC.seatStore, SRC.consumer, SRC.fulfil, SRC.v2],
      tests: [T + "redis/GroupEventPollerEndToEndTests.java", T + "redis/GroupEventRegistrationConsumerTests.java", T + "controller/GroupEventControllerTests.java"],
      steps: ["Client sends POST /registrations with its token.", "Lua admits atomically and queues a stream entry (202 QUEUED).", "The consumer reads the entry and commits the registration in PostgreSQL.", "The status endpoint then reports CONFIRMED."]
    },
    S02: {
      problem: "Many people press Join at the same instant for few seats. Without atomic control two requests can both see one seat left and both take it (a classic check-then-act race), which oversells the event.",
      why: "Two independent guards. First, the Lua script checks and decrements the Redis seat counter atomically, so only the first N callers are admitted and the rest get 409 FULL without changing any state. Second, PostgreSQL enforces the limit itself: tryReserveSeat only increments while seats_taken < capacity and a CHECK constraint forbids seats_taken > capacity. Even if Redis were wrong, the database cannot oversell.",
      components: [
        ["Redis Lua (admit-group-event.lua)", "Check-and-decrement in one atomic script; rejections change nothing."],
        ["PostgreSQL guarded UPDATE", "UPDATE ... WHERE seats_taken < capacity returns 0 rows when full."],
        ["PostgreSQL CHECK constraint", "chk_group_events_seats_taken: seats_taken between 0 and capacity."],
        ["Consumer group", "Serialises fulfilment per entry; idempotent per (event, participant)."]
      ],
      sources: [SRC.admit, SRC.repo, SRC.fulfil, SRC.v2],
      tests: [T + "redis/GroupEventRegistrationConcurrencyTests.java", T + "redis/GroupEventSeatStoreTests.java"],
      steps: ["All tokens are prepared, then requests are released together.", "Lua lets exactly capacity users through; others receive 409 FULL.", "The consumer commits each admitted user; tryReserveSeat guards the row.", "Verification compares confirmed, capacity, Redis counter and seats_taken."]
    },
    S03: {
      problem: "One user may double-click, retry on a timeout, or run two tabs. The same participant must never hold two active registrations or consume two seats.",
      why: "Idempotency at every layer. The admitted set makes a repeated join answer DUPLICATE (HTTP 200 with the current state) without a second seat. In PostgreSQL the partial unique index (event, participant) over active statuses rejects a second active row, and the fulfilment service treats the collision as ALREADY_ACTIVE.",
      components: [
        ["Admitted set (Redis)", "SISMEMBER is the first check in the Lua script; a repeat returns the idempotent answer."],
        ["Idempotent fulfilment", "ALREADY_ACTIVE short-circuit; the unique-index collision is handled, not surfaced."],
        ["Partial unique index", "idx_event_registrations on (event_id, participant_subject) for active statuses."]
      ],
      sources: [SRC.admit, SRC.fulfil, SRC.v2],
      tests: [T + "service/EventRegistrationServiceTests.java", T + "redis/GroupEventSeatStoreTests.java", T + "repository/EventRegistrationRepositoryTests.java"],
      steps: ["One participant fires many concurrent joins.", "First join is admitted (202); the others see the admitted set and answer 200.", "Only one stream entry exists for that participant.", "PostgreSQL holds exactly one active row and one net seat."]
    },
    S04: {
      problem: "How does the system behave under sustained load? The goal is to measure throughput, admission and fulfilment latency percentiles and the error rate on this machine, without claiming production scale.",
      why: "Admission does constant work in Redis and returns immediately; heavy PostgreSQL work is moved to the consumer, so request latency does not depend on database commit time. Back-pressure shows up as stream lag and pending entries, which are measured, not hidden.",
      components: [
        ["k6 load generator", "Pinned container, prepared tokens file, remote-writes to Prometheus."],
        ["Admission path", "JWT check, Lua EVAL, 202 / 409."],
        ["Stream consumer", "Batch reads, fulfils, acknowledges."],
        ["Prometheus and Grafana", "Request histograms and stream gauges for the run window."]
      ],
      sources: [SRC.admit, SRC.consumer, SRC.fulfil],
      tests: [T + "redis/GroupEventPollerEndToEndTests.java", T + "redis/GroupEventRegistrationPollerTests.java"],
      steps: ["Tokens are prepared before measuring.", "Users ramp up and hold the arrival rate for the duration.", "Samples record requests, status codes, latency window, stream lag.", "After the load stops, the system is verified once quiescent."]
    },
    S05: {
      problem: "The consumer can be down or crash between reading an entry and acknowledging it. Accepted admissions must not be lost or applied twice, and they must still reach a terminal state.",
      why: "Redis Streams keep entries until acknowledged. Case A: the consumer is paused before reading, so admissions accumulate as unread lag and are read once it resumes. Case B: the consumer reads but never acknowledges, so entries sit in the pending entries list (PEL). After the idle time they are claimed (XCLAIM) and processed again, with retries and a dead-letter stream after max attempts. Fulfilment is idempotent, so reprocessing has no duplicate effect.",
      components: [
        ["Fault switch (test only)", "PAUSED_BEFORE_READ or STOP_AFTER_READ; loopback only, key protected, auto-reset."],
        ["Redis Stream and consumer group", "Entries stay until XACK; lag and pending are measured."],
        ["Pending entries list and XCLAIM", "recoverPending() reclaims entries idle longer than minIdle."],
        ["Retry and dead-letter", "Linear back-off, dead-letter after maxAttempts."],
        ["Idempotent fulfilment", "Reprocessing an entry never creates a second row or seat."]
      ],
      sources: [SRC.consumer, SRC.fulfil, SRC.fault],
      tests: [T + "redis/GroupEventRegistrationRecoveryTests.java", T + "redis/GroupEventRegistrationConsumerTests.java"],
      steps: ["Admissions are accepted while the consumer is faulted.", "Lag (case A) or pending entries (case B) are recorded.", "The fault is lifted; entries are read or reclaimed.", "All accepted users reach a terminal state; no duplicates, no oversell."]
    },
    S06: {
      problem: "If an admitted request can never be fulfilled (for example the event was cancelled meanwhile), the seat taken in Redis must be given back and the user must see a failure, not a stuck QUEUED forever.",
      why: "A permanent failure first writes a durable FAILED record, then runs one atomic Lua step that acknowledges the stream entry and releases the seat. The XACK result is the idempotency token, so a redelivered entry can never release twice and a crash cannot fall between release and ack.",
      components: [
        ["Failure transition", "recordFailure() persists FAILED with a failure_reason."],
        ["release-and-ack Lua", "XACK, SREM and INCR in one atomic step; only the first caller releases."],
        ["Redis seat counter", "Returns to the value it would have had without the failed admission."],
        ["Fault switch", "Holds the consumer so the event can be cancelled while admissions are queued."]
      ],
      sources: [SRC.releaseAck, SRC.consumer, SRC.fulfil],
      tests: [T + "redis/GroupEventRegistrationConsumerTests.java", T + "redis/GroupEventRegistrationRecoveryTests.java", T + "service/GroupEventAdminServiceTests.java"],
      steps: ["Users are admitted while the consumer is paused.", "The event is cancelled through the admin API.", "The consumer resumes and finds a permanent failure.", "FAILED is recorded and the seat is released exactly once; repeated release is a no-op."]
    },
    S07: {
      problem: "A registration must be refused cleanly when the event is not yet open, already closed, cancelled or full. A refusal must not consume a seat, queue work or leave an unresolved registration.",
      why: "Eligibility is decided inside the same atomic Lua script, using the event meta hash (status, opensAt, closesAt) and the application clock, before any state changes. Each refusal returns a distinct code (NOT_OPEN, CLOSED, CANCELLED, FULL) and changes nothing. PostgreSQL re-checks the same window in tryReserveSeat.",
      components: [
        ["Event meta hash (Redis)", "status, opensAt, closesAt as epoch milliseconds."],
        ["Lua admission script", "Order: duplicate, meta, window, seat counter."],
        ["HTTP mapping", "409 with a business code, never a 5xx."]
      ],
      sources: [SRC.admit, SRC.seatStore, SRC.repo],
      tests: [T + "redis/GroupEventAdmissionEligibilityTests.java", T + "controller/GroupEventControllerTests.java"],
      steps: ["Events are created in different eligibility states.", "Concurrent joins are sent to each.", "Each answers 409 with the right code.", "Redis counter, stream and PostgreSQL are unchanged."]
    },
    S08: {
      problem: "When a participant cancels, exactly one seat must be released (never twice) and it must be possible for someone else to take it, even if cancel and register happen concurrently.",
      why: "Cancel is a PostgreSQL transaction (tryCancelRegistration then tryReleaseSeat) followed by the Redis release script, which only increments when the participant was really in the admitted set. A repeated cancel finds nothing to release. A freed seat is then admitted by the normal Lua path. Cancelling a still-QUEUED admission is a documented no-op.",
      components: [
        ["Cancel transaction", "Marks the registration CANCELLED and decrements seats_taken once."],
        ["release-group-event.lua", "SREM then INCR; returns 0 if the user was not admitted, so no double release."],
        ["Admission Lua", "Allocates the released seat to the next participant."]
      ],
      sources: [SRC.regService, SRC.release, SRC.repo],
      tests: [T + "service/EventRegistrationServiceTests.java", T + "redis/GroupEventSeatStoreTests.java"],
      steps: ["The event is filled and confirmed.", "One participant cancels (DELETE returns 204).", "Redis and PostgreSQL each release one seat.", "Another participant registers into the freed seat."]
    }
  };

  /* ---------- architecture diagram ---------- */
  var NODES = {
    client: { x: 20, y: 200, w: 150, h: 80, t: "Clients", s: ["orchestrator / k6"] },
    edge: { x: 210, y: 200, w: 130, h: 80, t: "Edge", s: ["nginx /api"] },
    kc: { x: 210, y: 30, w: 150, h: 64, t: "Keycloak", s: ["issues JWT"] },
    api: { x: 390, y: 170, w: 190, h: 140, t: "activity-service", s: ["JWT validation", "join / status / cancel", "admin create"] },
    lua: { x: 655, y: 50, w: 160, h: 70, t: "Lua admission", s: ["atomic, one round trip"] },
    stream: { x: 845, y: 50, w: 160, h: 70, t: "Redis Stream", s: ["groupevent:registrations"] },
    seats: { x: 655, y: 145, w: 160, h: 70, t: "Seat counter", s: ["admitted set, meta"] },
    pel: { x: 845, y: 145, w: 160, h: 70, t: "Consumer group", s: ["pending entries (PEL)"] },
    comp: { x: 655, y: 240, w: 160, h: 70, t: "Release scripts", s: ["compensation, cancel"] },
    dlq: { x: 845, y: 240, w: 160, h: 70, t: "Dead-letter stream", s: ["after max attempts"] },
    consumer: { x: 845, y: 400, w: 170, h: 80, t: "Stream consumer", s: ["poll, reclaim, retry, ack"] },
    fault: { x: 400, y: 400, w: 160, h: 70, t: "Fault switch", s: ["test-only, loopback"] },
    fulfil: { x: 845, y: 510, w: 170, h: 70, t: "Fulfilment tx", s: ["insert + tryReserveSeat"] },
    pg: { x: 600, y: 500, w: 200, h: 90, t: "PostgreSQL", s: ["unique active (event, user)", "seats_taken <= capacity"] },
    obs: { x: 20, y: 400, w: 150, h: 80, t: "Prometheus", s: ["+ Grafana"] }
  };
  var EDGES = {
    cl_edge: { p: [[170, 240], [210, 240]], l: "" },
    edge_api: { p: [[340, 240], [390, 240]], l: "" },
    kc_api: { p: [[360, 62], [485, 62], [485, 170]], l: "JWT", dash: 1 },
    api_lua: { p: [[580, 205], [615, 205], [615, 85], [655, 85]], l: "EVAL" },
    lua_seats: { p: [[735, 120], [735, 145]], l: "DECR" },
    lua_stream: { p: [[815, 85], [845, 85]], l: "" },
    stream_pel: { p: [[925, 120], [925, 145]], l: "" },
    pel_cons: { p: [[1005, 180], [1035, 180], [1035, 375], [975, 375], [975, 400]], l: "read / claim" },
    cons_comp: { p: [[845, 450], [735, 450], [735, 310]], l: "failure" },
    comp_seats: { p: [[735, 240], [735, 215]], l: "INCR" },
    api_comp: { p: [[580, 275], [655, 275]], l: "" },
    cons_dlq: { p: [[890, 400], [890, 310]], l: "" },
    cons_fulfil: { p: [[930, 480], [930, 510]], l: "" },
    fulfil_pg: { p: [[845, 545], [800, 545]], l: "" },
    api_pg: { p: [[485, 310], [485, 560], [600, 560]], l: "SQL" },
    fault_cons: { p: [[560, 425], [845, 425]], l: "test-only", dash: 1 },
    api_obs: { p: [[390, 300], [95, 300], [95, 400]], l: "metrics", dash: 1 }
  };
  var ALL_NODES = Object.keys(NODES), ALL_EDGES = Object.keys(EDGES);
  var FOCUS = {
    S01: { n: "client edge kc api lua seats stream pel consumer fulfil pg", e: "cl_edge edge_api kc_api api_lua lua_seats lua_stream stream_pel pel_cons cons_fulfil fulfil_pg api_pg", note: "Full happy path: atomic admission in Redis, asynchronous fulfilment into PostgreSQL." },
    S02: { n: "client edge api lua seats consumer fulfil pg", e: "cl_edge edge_api api_lua lua_seats pel_cons cons_fulfil fulfil_pg", note: "Two guards: Redis Lua atomic seat counter, and the PostgreSQL guarded UPDATE with a CHECK constraint." },
    S03: { n: "client edge api lua seats consumer fulfil pg", e: "cl_edge edge_api api_lua lua_seats cons_fulfil fulfil_pg", note: "Idempotency: the admitted set in Redis and the partial unique index in PostgreSQL." },
    S04: { n: "client edge api lua seats stream pel consumer fulfil pg obs", e: "cl_edge edge_api api_lua lua_seats lua_stream stream_pel pel_cons cons_fulfil fulfil_pg api_obs", note: "Load path with observability: admission stays cheap, back-pressure shows as stream lag." },
    S05: { n: "api lua stream pel consumer fault dlq fulfil pg", e: "api_lua lua_stream stream_pel pel_cons fault_cons cons_dlq cons_fulfil fulfil_pg", note: "Redis Stream, consumer group, pending entries, XCLAIM retry and acknowledgement." },
    S06: { n: "api lua seats stream pel consumer fault comp fulfil pg", e: "api_lua lua_seats pel_cons fault_cons cons_comp comp_seats cons_fulfil fulfil_pg", note: "Failure transition (FAILED row) and inventory release through the atomic release-and-ack script." },
    S07: { n: "client edge api lua seats", e: "cl_edge edge_api api_lua lua_seats", note: "Eligibility is decided in the same atomic Lua script, before any state changes." },
    S08: { n: "client edge api lua seats comp pg", e: "cl_edge edge_api api_lua lua_seats api_comp comp_seats api_pg", note: "Cancel releases exactly one seat (PostgreSQL + Redis); the freed seat is admitted again by the Lua path." }
  };

  function diagramSvg(scn) {
    var f = scn && FOCUS[scn];
    var on = f ? makeSet(f.n) : null, onE = f ? makeSet(f.e) : null;
    var o = ['<svg class="diagram" viewBox="0 0 1100 610" role="img" aria-label="' + esc(f ? "Architecture diagram highlighting the components used by " + scn : "Architecture of Group Event registration") + '">',
      '<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>'];
    o.push('<rect class="dg-frame" x="640" y="20" width="395" height="340" rx="8"/><text class="dg-frame-t" x="652" y="40">Redis</text>');
    ALL_EDGES.forEach(function (k) {
      var e = EDGES[k], d = e.p.map(function (p, i) { return (i ? "L" : "M") + p[0] + " " + p[1]; }).join("");
      var hot = !f || onE[k];
      o.push('<path d="' + d + '" class="dg-edge' + (hot ? " hot" : " dim") + '"' + (e.dash ? ' stroke-dasharray="6 5"' : "") + ' marker-end="url(#arr)"/>');
      if (e.l) {
        var mid = e.p[Math.floor(e.p.length / 2) - (e.p.length % 2 === 0 ? 1 : 0)], nx = e.p[Math.floor(e.p.length / 2)];
        o.push('<text class="dg-elabel' + (hot ? "" : " dim") + '" x="' + ((mid[0] + nx[0]) / 2 + 6) + '" y="' + ((mid[1] + nx[1]) / 2 - 6) + '">' + esc(e.l) + "</text>");
      }
    });
    ALL_NODES.forEach(function (k) {
      var n = NODES[k], hot = !f || on[k];
      o.push('<g class="dg-node' + (hot ? " hot" : " dim") + (f && hot ? " focus" : "") + '"><rect x="' + n.x + '" y="' + n.y + '" width="' + n.w + '" height="' + n.h + '" rx="7"/>');
      o.push('<text class="dg-t" x="' + (n.x + n.w / 2) + '" y="' + (n.y + 24) + '" text-anchor="middle">' + (f && hot ? "● " : "") + esc(n.t) + "</text>");
      n.s.forEach(function (line, i) { o.push('<text class="dg-s" x="' + (n.x + n.w / 2) + '" y="' + (n.y + 44 + i * 17) + '" text-anchor="middle">' + esc(line) + "</text>"); });
      o.push("</g>");
    });
    o.push("</svg>");
    return o.join("");
  }
  function makeSet(str) { var o = {}; str.split(" ").forEach(function (k) { o[k] = true; }); return o; }

  PL.content = {
    get: function (id) { return CONTENT[id] || null; },
    diagram: diagramSvg,
    diagramNote: function (id) { return FOCUS[id] ? FOCUS[id].note : "All components of the registration pipeline."; },
    focusNames: function (id) { return FOCUS[id] ? FOCUS[id].n.split(" ").map(function (k) { return NODES[k].t; }) : []; },
    SIDEBAR: [
      ["S01", "Baseline Registration"], ["S02", "Overselling Prevention"], ["S03", "Duplicate Registration"],
      ["S04", "High Concurrency"], ["S05", "Consumer Recovery"], ["S06", "Inventory Compensation"],
      ["S07", "Event Eligibility"], ["S08", "Cancellation & Rebooking"]
    ],
    SIDEBAR_CACHE: [
      ["C01", "Cold Cache"], ["C02", "Warm Cache"], ["C03", "Request Scope (L0)"], ["C04", "Cache Stampede"],
      ["C05", "Multi-instance Single-flight"], ["C06", "Stale Rebuild Race"], ["C07", "Cross-instance Invalidation"],
      ["C08", "Redis Failure and Fallback"], ["C09", "Hot-key Benchmark"], ["C10", "Lock Lease Expiry"],
      ["C11", "Missed Invalidation"], ["C12", "Cache Penetration"]
    ],
    /* Fallback only; the orchestrator's /api/grafana or /api/health grafana info wins (see UI.md). */
    DASHBOARD_FALLBACK: {
      business: { uid: "perf-business", title: "1 - Group Event Business Correctness" },
      load: { uid: "perf-load", title: "2 - Load Test and API Performance" },
      streams: { uid: "perf-redis-streams", title: "3 - Redis Streams and Reliability" },
      infra: { uid: "perf-infra", title: "4 - Application and Infrastructure" },
      cache: { uid: "otc-cache-performance", title: "5 - Multi-Layer Cache Performance" },
      cacheRel: { uid: "otc-cache-reliability", title: "6 - Cache Reliability and Consistency" },
      kafka: { uid: "otc-kafka-pipeline", title: "7 - Kafka Pipeline" },
      cdc: { uid: "otc-cdc-wal", title: "8 - CDC and WAL" },
      outbox: { uid: "otc-outbox-inbox", title: "9 - Outbox and Inbox" },
      cachecdc: { uid: "otc-cdc-cache-consistency", title: "10 - CDC Cache Consistency" }
    },
    DASHBOARD_FOR: { S01: "business", S02: "business", S03: "business", S04: "load", S05: "streams", S06: "streams", S07: "business", S08: "business", C01: "cache", C02: "cache", C03: "cache", C04: "cache", C05: "cacheRel", C06: "cacheRel", C07: "cacheRel", C08: "cacheRel", C09: "cache", C10: "cacheRel", C11: "cacheRel", C12: "cache" , E01: "cachecdc", E02: "outbox", E03: "outbox", E04: "outbox", E05: "outbox", E06: "outbox", E07: "kafka", E08: "cdc", E09: "cachecdc", E10: "cachecdc", E11: "cachecdc", E12: "kafka", E13: "outbox", E14: "outbox", E15: "cachecdc", E16: "kafka", E17: "outbox", E18: "cachecdc"}
  };
})();
