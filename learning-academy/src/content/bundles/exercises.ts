/**
 * Coding exercises (14 of the 15 canonical ids; ex.lua-admission lives in m05-exemplar-lua-admission.ts).
 *
 * GENERATED from the local sandbox in learning-academy/exercises/java: the starter and solution code
 * blocks are the real files under src/main/java/<package>/ and solutions/<package>/. Each exercise is a
 * SIMPLIFIED re-implementation of one mechanism; none of this is production code. relatedTests point at
 * the real tests in Project/Backend that check the production version.
 */
import type { ContentBundle } from "../schema"

const bundle: ContentBundle = {
  exercises: [
  {
    "id": "ex.seat-reservation-java",
    "title": {
      "en": "Thread-safe seat reservation in plain Java",
      "zh": "纯 Java 实现线程安全的座位预留"
    },
    "lessonId": "m02-locks-atomics",
    "requirements": {
      "en": "Implement two in-memory seat stores for one event. **Part 1** `LockedSeatInventory`: `reserve(userId)` returns `RESERVED`, `FULL` or `DUPLICATE`; `release(userId)` gives a holder's seat back. The seat count and the set of holders are two pieces of state that must change together, so one `ReentrantLock` protects both. **Part 2** `AtomicSeatCounter`: a lock-free counter whose `tryTake()` / `giveBack()` use an `AtomicInteger` compare-and-set (CAS) loop. This is the single-JVM version of the problem the project solves across processes with a Redis Lua script and a conditional SQL `UPDATE`.",
      "zh": "为一个活动实现两个内存中的座位存储。**第 1 部分** `LockedSeatInventory`：`reserve(userId)` 返回 `RESERVED`、`FULL` 或 `DUPLICATE`；`release(userId)` 归还持有者的座位。座位数和持有者集合是两份必须一起变化的状态，因此用同一把 `ReentrantLock` 同时保护它们。**第 2 部分** `AtomicSeatCounter`：一个无锁（lock-free）计数器，`tryTake()` / `giveBack()` 基于 `AtomicInteger` 的比较并交换（CAS，compare-and-set）循环。这是项目中跨进程问题（用 Redis Lua 脚本和条件 SQL `UPDATE` 解决）在单个 JVM 内的版本。"
    },
    "constraints": [
      {
        "en": "`available()` is never negative and never above capacity, whatever the number of threads.",
        "zh": "无论有多少线程，`available()` 都不能为负，也不能超过容量（capacity）。"
      },
      {
        "en": "One user holds at most one seat; the duplicate check comes before the full check.",
        "zh": "一个用户最多持有一个座位；重复检查要在满员检查之前。"
      },
      {
        "en": "A rejection (FULL, DUPLICATE, unknown holder) changes nothing.",
        "zh": "任何拒绝（FULL、DUPLICATE、不是持有者）都不能改变状态。"
      },
      {
        "en": "Part 2: no `synchronized`, no `Lock`, and no `if (get() > 0) decrementAndGet()`.",
        "zh": "第 2 部分：不能用 `synchronized`、不能用 `Lock`，也不能写 `if (get() > 0) decrementAndGet()`。"
      }
    ],
    "example": {
      "en": "Capacity 2: reserve(u1) → RESERVED, reserve(u1) → DUPLICATE, reserve(u2) → RESERVED, reserve(u3) → FULL; release(u1) → true, release(u1) → false; available() = 1.",
      "zh": "容量 2：reserve(u1) → RESERVED，reserve(u1) → DUPLICATE，reserve(u2) → RESERVED，reserve(u3) → FULL；release(u1) → true，release(u1) → false；available() = 1。"
    },
    "expected": {
      "en": "200 threads released at the same moment for 10 seats: exactly 10 RESERVED and 190 FULL. 20 threads for the same user: 1 RESERVED and 19 DUPLICATE. The CAS counter hands out exactly 10 of 10 seats to 200 threads and never rises above capacity under 50 concurrent `giveBack()` calls. 8 tests in `SeatReservationTest`.",
      "zh": "10 个座位、200 个线程同时放行：恰好 10 个 RESERVED、190 个 FULL。同一用户 20 个线程：1 个 RESERVED、19 个 DUPLICATE。CAS 计数器在 200 个线程下恰好发出 10 个座位，在 50 个并发 `giveBack()` 下也不会超过容量。`SeatReservationTest` 共 8 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "// ===== LockedSeatInventory.java =====\npackage seatreservation;\n\nimport java.util.HashSet;\nimport java.util.Set;\nimport java.util.concurrent.locks.ReentrantLock;\n\n/**\n * Exercise ex.seat-reservation-java, part 1: a lock-based seat inventory for ONE event.\n *\n * Invariants (must hold under any number of concurrent callers):\n *  - available() is never negative and never above capacity;\n *  - one user holds at most one seat;\n *  - reservedCount() + available() == capacity at every moment a caller can observe.\n *\n * The seat count and the set of users are TWO pieces of state that must change together, which is\n * why a single lock (not two separate atomics) protects them.\n */\npublic final class LockedSeatInventory {\n\n    private final int capacity;\n    private final ReentrantLock lock = new ReentrantLock();\n    private final Set<String> holders = new HashSet<>(); // guarded by lock\n    private int available;                               // guarded by lock\n\n    public LockedSeatInventory(int capacity) {\n        if (capacity < 0) {\n            throw new IllegalArgumentException(\"capacity must be >= 0\");\n        }\n        this.capacity = capacity;\n        this.available = capacity;\n    }\n\n    /** DUPLICATE if the user already holds a seat, FULL if none is left, otherwise RESERVED. */\n    public SeatResult reserve(String userId) {\n        // TODO 1: take the lock (lock.lock() ... finally lock.unlock()).\n        // TODO 2: duplicate check first: a user who already holds a seat gets DUPLICATE, even when full.\n        // TODO 3: no seat left -> FULL, and change nothing.\n        // TODO 4: otherwise decrement available AND add the user, then RESERVED.\n        throw new UnsupportedOperationException(\"TODO: implement reserve\");\n    }\n\n    /** Gives the user's seat back. Returns false (and changes nothing) if the user holds no seat. */\n    public boolean release(String userId) {\n        // TODO 5: under the lock, only a current holder may release; never let available exceed capacity.\n        throw new UnsupportedOperationException(\"TODO: implement release\");\n    }\n\n    public int available() {\n        lock.lock();\n        try {\n            return available;\n        } finally {\n            lock.unlock();\n        }\n    }\n\n    public int reservedCount() {\n        lock.lock();\n        try {\n            return holders.size();\n        } finally {\n            lock.unlock();\n        }\n    }\n\n    public int capacity() {\n        return capacity;\n    }\n}\n\n// ===== AtomicSeatCounter.java =====\npackage seatreservation;\n\nimport java.util.concurrent.atomic.AtomicInteger;\n\n/**\n * Exercise ex.seat-reservation-java, part 2: a lock-free seat COUNTER (no user identity).\n *\n * Use a compare-and-set (CAS) loop on an AtomicInteger. Do NOT use synchronized or a Lock here,\n * and do NOT use \"if (get() > 0) decrementAndGet()\": that is a check-then-act race.\n */\npublic final class AtomicSeatCounter {\n\n    private final int capacity;\n    private final AtomicInteger available;\n\n    public AtomicSeatCounter(int capacity) {\n        if (capacity < 0) {\n            throw new IllegalArgumentException(\"capacity must be >= 0\");\n        }\n        this.capacity = capacity;\n        this.available = new AtomicInteger(capacity);\n    }\n\n    /** Takes one seat if one is left. Never drives the counter below zero. */\n    public boolean tryTake() {\n        // TODO 1: loop { read current; if current <= 0 return false; if CAS(current, current - 1) return true; }\n        throw new UnsupportedOperationException(\"TODO: implement tryTake with a CAS loop\");\n    }\n\n    /** Gives one seat back. Never drives the counter above capacity (returns false instead). */\n    public boolean giveBack() {\n        // TODO 2: the mirror image of tryTake, bounded by capacity.\n        throw new UnsupportedOperationException(\"TODO: implement giveBack with a CAS loop\");\n    }\n\n    public int available() {\n        return available.get();\n    }\n\n    public int capacity() {\n        return capacity;\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/seatreservation/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/seatreservation/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "Use `lock.lock(); try { ... } finally { lock.unlock(); }` so an exception can never leave the lock held.",
        "zh": "使用 `lock.lock(); try { ... } finally { lock.unlock(); }`，保证异常时锁一定会被释放。"
      },
      {
        "en": "Inside the lock the order is: `holders.contains` → `available <= 0` → `available--` and `holders.add`. Both reads and both writes happen under the same lock, which makes them one atomic step.",
        "zh": "锁内的顺序：`holders.contains` → `available <= 0` → `available--` 和 `holders.add`。两次读、两次写都在同一把锁下完成，因此构成一个原子步骤（atomic step）。"
      },
      {
        "en": "CAS loop shape: `while (true) { int cur = available.get(); if (cur <= 0) return false; if (available.compareAndSet(cur, cur - 1)) return true; }`. A failed CAS means someone changed the value after your read: read again.",
        "zh": "CAS 循环的形状：`while (true) { int cur = available.get(); if (cur <= 0) return false; if (available.compareAndSet(cur, cur - 1)) return true; }`。CAS 失败说明在你读取之后别人改了值：重新读取即可。"
      },
      {
        "en": "Why not two atomics (an AtomicInteger plus a concurrent set)? Another thread could observe the state between the two updates. Protecting a multi-field invariant is exactly what a single lock (or a single Lua script in Redis) is for.",
        "zh": "为什么不用两个原子类（一个 AtomicInteger 加一个并发 Set）？因为别的线程可能在两次更新之间看到中间状态。保护跨多个字段的不变量（invariant），正是一把锁（或 Redis 中一个 Lua 脚本）的用途。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "// ===== LockedSeatInventory.java =====\npackage seatreservation;\n\nimport java.util.HashSet;\nimport java.util.Set;\nimport java.util.concurrent.locks.ReentrantLock;\n\n/** Reference solution for ex.seat-reservation-java, part 1 (simplified teaching code). */\npublic final class LockedSeatInventory {\n\n    private final int capacity;\n    private final ReentrantLock lock = new ReentrantLock();\n    private final Set<String> holders = new HashSet<>(); // guarded by lock\n    private int available;                               // guarded by lock\n\n    public LockedSeatInventory(int capacity) {\n        if (capacity < 0) {\n            throw new IllegalArgumentException(\"capacity must be >= 0\");\n        }\n        this.capacity = capacity;\n        this.available = capacity;\n    }\n\n    public SeatResult reserve(String userId) {\n        lock.lock();\n        try {\n            if (holders.contains(userId)) {\n                return SeatResult.DUPLICATE;\n            }\n            if (available <= 0) {\n                return SeatResult.FULL;\n            }\n            available--;\n            holders.add(userId);\n            return SeatResult.RESERVED;\n        } finally {\n            lock.unlock();\n        }\n    }\n\n    public boolean release(String userId) {\n        lock.lock();\n        try {\n            if (!holders.remove(userId)) {\n                return false;\n            }\n            available++; // cannot exceed capacity: every holder took exactly one seat\n            return true;\n        } finally {\n            lock.unlock();\n        }\n    }\n\n    public int available() {\n        lock.lock();\n        try {\n            return available;\n        } finally {\n            lock.unlock();\n        }\n    }\n\n    public int reservedCount() {\n        lock.lock();\n        try {\n            return holders.size();\n        } finally {\n            lock.unlock();\n        }\n    }\n\n    public int capacity() {\n        return capacity;\n    }\n}\n\n// ===== AtomicSeatCounter.java =====\npackage seatreservation;\n\nimport java.util.concurrent.atomic.AtomicInteger;\n\n/** Reference solution for ex.seat-reservation-java, part 2 (simplified teaching code). */\npublic final class AtomicSeatCounter {\n\n    private final int capacity;\n    private final AtomicInteger available;\n\n    public AtomicSeatCounter(int capacity) {\n        if (capacity < 0) {\n            throw new IllegalArgumentException(\"capacity must be >= 0\");\n        }\n        this.capacity = capacity;\n        this.available = new AtomicInteger(capacity);\n    }\n\n    public boolean tryTake() {\n        while (true) {\n            int current = available.get();\n            if (current <= 0) {\n                return false;\n            }\n            if (available.compareAndSet(current, current - 1)) {\n                return true;\n            }\n            // Another thread changed the value between get() and CAS: read again and retry.\n        }\n    }\n\n    public boolean giveBack() {\n        while (true) {\n            int current = available.get();\n            if (current >= capacity) {\n                return false;\n            }\n            if (available.compareAndSet(current, current + 1)) {\n                return true;\n            }\n        }\n    }\n\n    public int available() {\n        return available.get();\n    }\n\n    public int capacity() {\n        return capacity;\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/seatreservation/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/seatreservation/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Checking `available > 0` outside the lock and decrementing inside it: a check-then-act race.",
        "zh": "在锁外检查 `available > 0`、在锁内递减：典型的检查再执行（check-then-act）竞态。"
      },
      {
        "en": "Forgetting `unlock()` in a `finally` block; one exception blocks every later caller forever.",
        "zh": "没有在 `finally` 中 `unlock()`；一次异常就会让之后所有调用者永远阻塞。"
      },
      {
        "en": "`volatile int` with `available--`: `volatile` gives visibility, not atomicity, and `--` is a read-modify-write.",
        "zh": "使用 `volatile int` 再写 `available--`：`volatile` 只保证可见性（visibility），不保证原子性，而 `--` 是读-改-写操作。"
      },
      {
        "en": "Returning FULL before checking DUPLICATE, so a user who already holds a seat is told the event is full.",
        "zh": "先返回 FULL 再检查 DUPLICATE，导致已经持有座位的用户被告知活动已满。"
      },
      {
        "en": "`giveBack()` without the capacity bound: a double release creates a seat that never existed.",
        "zh": "`giveBack()` 没有容量上限：重复释放会凭空多出一个座位。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='seatreservation.**'` runs the tests against your code in `src/main/java/seatreservation/`. To check the reference solution: `mvn -Psolutions test -Dtest='seatreservation.**'` (code in `solutions/seatreservation/`). No Docker needed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='seatreservation.**'` 会针对你在 `src/main/java/seatreservation/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='seatreservation.**'`（代码位于 `solutions/seatreservation/`）。 不需要 Docker。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/seatreservation",
    "relatedTests": [
      "GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats",
      "GroupEventSeatStoreTests#sameUserTwentyTimesOnlyGetsOneSeat",
      "GroupEventSeatStoreTests#releasingTwiceRestoresOnlyOneSeat",
      "EventRegistrationServiceTests#concurrentUsersCannotExceedEventCapacity",
      "EventRegistrationServiceTests#sameUserJoiningConcurrentlyCreatesOneRegistration"
    ]
  },
  {
    "id": "ex.pg-conditional-update",
    "title": {
      "en": "Reserve a seat with one conditional UPDATE",
      "zh": "用一条条件 UPDATE 预留座位"
    },
    "lessonId": "m04-read-then-update",
    "requirements": {
      "en": "Implement `SeatRepository.tryReserveSeat(Connection, eventId)` and `tryReleaseSeat` against the table `cu_events(id, capacity, seats_taken, status)`. Each method is **one** SQL statement whose `WHERE` clause carries every business rule (the row exists, `status = 'OPEN'`, `seats_taken < capacity`; for release `seats_taken > 0`), and returns `executeUpdate() == 1`. This is the simplified shape of the project's `GroupEventRepository#tryReserveSeat`, which additionally checks the registration window.",
      "zh": "针对表 `cu_events(id, capacity, seats_taken, status)` 实现 `SeatRepository.tryReserveSeat(Connection, eventId)` 和 `tryReleaseSeat`。每个方法只有**一条** SQL 语句，所有业务规则都写在 `WHERE` 子句中（行存在、`status = 'OPEN'`、`seats_taken < capacity`；释放时为 `seats_taken > 0`），并返回 `executeUpdate() == 1`。这是项目中 `GroupEventRepository#tryReserveSeat` 的简化版，生产版本还会检查报名时间窗口。"
    },
    "constraints": [
      {
        "en": "No SELECT before the UPDATE: the decision happens inside the database.",
        "zh": "UPDATE 之前不能有 SELECT：决策必须在数据库内部完成。"
      },
      {
        "en": "Do not change auto-commit and do not call `commit()`: the caller owns the transaction.",
        "zh": "不要修改 auto-commit，也不要调用 `commit()`：事务由调用方掌控。"
      },
      {
        "en": "Use a `PreparedStatement` with parameters, not string concatenation.",
        "zh": "使用带参数的 `PreparedStatement`，不要拼接字符串。"
      }
    ],
    "example": {
      "en": "Event 1 with capacity 2: tryReserveSeat → true, true, false; seats_taken = 2. A CLOSED event or an unknown id → false, nothing changes.",
      "zh": "活动 1 容量为 2：tryReserveSeat → true、true、false；seats_taken = 2。CLOSED 状态的活动或不存在的 id → false，什么都不变。"
    },
    "expected": {
      "en": "50 connections released at once against capacity 10: exactly 10 `true`, seats_taken = 10. While transaction A holds an uncommitted reservation of a 1-seat event, B's UPDATE blocks on the row lock; after A commits, B re-evaluates its WHERE clause and returns false. 6 tests in `ConditionalUpdateTest`; one of them only demonstrates the given naive code and passes even on the starter.",
      "zh": "容量 10、50 个连接同时执行：恰好 10 个 `true`，seats_taken = 10。事务 A 对一个单座位活动持有未提交的预留时，B 的 UPDATE 会被行锁（row lock）阻塞；A 提交后，B 重新评估 WHERE 子句并返回 false。`ConditionalUpdateTest` 共 6 个测试；其中一个只是演示给定的朴素代码，在起始代码上也会通过。"
    },
    "starter": {
      "lang": "java",
      "code": "package conditionalupdate;\n\nimport java.sql.Connection;\nimport java.sql.SQLException;\n\n/**\n * Exercise ex.pg-conditional-update.\n *\n * Table (created by the tests):\n *   cu_events(id BIGINT PRIMARY KEY, capacity INT NOT NULL, seats_taken INT NOT NULL, status TEXT NOT NULL)\n *\n * Rules:\n *  - Each method is exactly ONE SQL statement. No SELECT before the UPDATE.\n *  - The WHERE clause carries every business rule, so the database decides atomically.\n *  - Use the Connection you are given; never change its auto-commit mode or commit it yourself\n *    (the caller owns the transaction).\n */\npublic final class SeatRepository {\n\n    /**\n     * Takes one seat if the event exists, is OPEN and has seats_taken < capacity.\n     *\n     * @return true when exactly one row was updated\n     */\n    public boolean tryReserveSeat(Connection c, long eventId) throws SQLException {\n        // TODO 1: UPDATE cu_events SET seats_taken = seats_taken + 1 WHERE id = ? AND <rules>\n        // TODO 2: return executeUpdate() == 1\n        throw new UnsupportedOperationException(\"TODO: implement tryReserveSeat as one conditional UPDATE\");\n    }\n\n    /**\n     * Gives one seat back; never drives seats_taken below zero.\n     *\n     * @return true when exactly one row was updated\n     */\n    public boolean tryReleaseSeat(Connection c, long eventId) throws SQLException {\n        // TODO 3: the mirror image, guarded by seats_taken > 0\n        throw new UnsupportedOperationException(\"TODO: implement tryReleaseSeat as one conditional UPDATE\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/conditionalupdate/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/conditionalupdate/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`UPDATE cu_events SET seats_taken = seats_taken + 1 WHERE id = ? AND ...`: the new value is computed from the row's current value, not from a Java variable.",
        "zh": "`UPDATE cu_events SET seats_taken = seats_taken + 1 WHERE id = ? AND ...`：新值基于行的当前值计算，而不是 Java 变量。"
      },
      {
        "en": "`executeUpdate()` returns the number of changed rows. 0 means a rule failed (full, closed or unknown); you do not need to know which one to stay correct.",
        "zh": "`executeUpdate()` 返回被修改的行数。0 表示某条规则不满足（已满、已关闭或不存在）；保证正确性并不需要知道具体是哪一条。"
      },
      {
        "en": "Under READ COMMITTED a second UPDATE of the same row waits for the first transaction's row lock, then re-checks its WHERE clause against the newly committed row version. That is why no oversell is possible.",
        "zh": "在 READ COMMITTED 隔离级别下，对同一行的第二个 UPDATE 会等待第一个事务的行锁，然后基于新提交的行版本重新检查 WHERE 子句。这就是不会超卖（oversell）的原因。"
      },
      {
        "en": "Release is the mirror image with `seats_taken - 1` and `seats_taken > 0`.",
        "zh": "释放是镜像操作：`seats_taken - 1` 加 `seats_taken > 0`。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package conditionalupdate;\n\nimport java.sql.Connection;\nimport java.sql.PreparedStatement;\nimport java.sql.SQLException;\n\n/** Reference solution for ex.pg-conditional-update (simplified teaching code). */\npublic final class SeatRepository {\n\n    private static final String RESERVE = \"\"\"\n            UPDATE cu_events\n               SET seats_taken = seats_taken + 1\n             WHERE id = ?\n               AND status = 'OPEN'\n               AND seats_taken < capacity\n            \"\"\";\n\n    private static final String RELEASE = \"\"\"\n            UPDATE cu_events\n               SET seats_taken = seats_taken - 1\n             WHERE id = ?\n               AND seats_taken > 0\n            \"\"\";\n\n    public boolean tryReserveSeat(Connection c, long eventId) throws SQLException {\n        try (PreparedStatement ps = c.prepareStatement(RESERVE)) {\n            ps.setLong(1, eventId);\n            return ps.executeUpdate() == 1;\n        }\n    }\n\n    public boolean tryReleaseSeat(Connection c, long eventId) throws SQLException {\n        try (PreparedStatement ps = c.prepareStatement(RELEASE)) {\n            ps.setLong(1, eventId);\n            return ps.executeUpdate() == 1;\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/conditionalupdate/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/conditionalupdate/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "SELECT seats_taken, compare in Java, then UPDATE with the computed value: a lost update (see `theNaiveReadThenUpdateLosesAnUpdate`).",
        "zh": "先 SELECT seats_taken，在 Java 中比较，再用计算好的值 UPDATE：丢失更新（lost update），见 `theNaiveReadThenUpdateLosesAnUpdate`。"
      },
      {
        "en": "Keeping the rules in Java and only `WHERE id = ?` in SQL.",
        "zh": "规则写在 Java 中，SQL 里只有 `WHERE id = ?`。"
      },
      {
        "en": "Ignoring the row count and returning true whenever the statement ran.",
        "zh": "忽略受影响行数，只要语句执行成功就返回 true。"
      },
      {
        "en": "Calling `commit()` inside the repository and breaking the caller's transaction (in the project the seat reservation and the registration insert share one transaction).",
        "zh": "在 repository 内部调用 `commit()`，破坏调用方的事务（项目中座位预留和报名插入共享同一个事务）。"
      },
      {
        "en": "Relying only on a CHECK constraint: it rejects the oversell with an exception instead of a clean `false`. Keep the CHECK as a backstop, not as the mechanism.",
        "zh": "只依赖 CHECK 约束：它会以异常而不是干净的 `false` 拒绝超卖。CHECK 应作为最后防线（backstop），而不是主要机制。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='conditionalupdate.**'` runs the tests against your code in `src/main/java/conditionalupdate/`. To check the reference solution: `mvn -Psolutions test -Dtest='conditionalupdate.**'` (code in `solutions/conditionalupdate/`). Needs Docker: Testcontainers starts a throwaway `postgres:17-alpine` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='conditionalupdate.**'` 会针对你在 `src/main/java/conditionalupdate/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='conditionalupdate.**'`（代码位于 `solutions/conditionalupdate/`）。 需要 Docker：Testcontainers 会启动一个临时的 `postgres:17-alpine` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/conditionalupdate",
    "relatedTests": [
      "EventRegistrationServiceTests#lastSeatRegistration",
      "EventRegistrationServiceTests#concurrentUsersCannotExceedEventCapacity",
      "EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat",
      "GroupEventRegistrationRecoveryTests#fullAtFulfillmentIsFailedWithReasonFullAndCompensated",
      "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing"
    ]
  },
  {
    "id": "ex.composite-unique",
    "title": {
      "en": "Let a partial unique index enforce one active registration",
      "zh": "用部分唯一索引保证一个有效报名"
    },
    "lessonId": "m04-modeling-constraints-indexes",
    "requirements": {
      "en": "**Part 1:** in `RegistrationSchema.create`, add the index that allows at most one **active** registration (status `CONFIRMED` or `PENDING`) per `(event_id, participant)` while allowing any number of `CANCELLED` / `FAILED` history rows. **Part 2:** `RegistrationDao.register` inserts directly and maps PostgreSQL SQLSTATE `23505` (unique_violation) to `DUPLICATE`; `cancel` is one conditional UPDATE. The project's `event_registrations` table uses the same idea: a partial unique index over the active statuses.",
      "zh": "**第 1 部分：**在 `RegistrationSchema.create` 中添加索引，使每个 `(event_id, participant)` 最多只有一条**有效**报名（状态 `CONFIRMED` 或 `PENDING`），同时允许任意多条 `CANCELLED` / `FAILED` 历史记录。**第 2 部分：**`RegistrationDao.register` 直接插入，并把 PostgreSQL 的 SQLSTATE `23505`（unique_violation，唯一约束冲突）映射为 `DUPLICATE`；`cancel` 是一条条件 UPDATE。项目的 `event_registrations` 表用的是同样的思路：针对有效状态的部分唯一索引（partial unique index）。"
    },
    "constraints": [
      {
        "en": "The rule must hold even for raw SQL that bypasses the DAO.",
        "zh": "即使原生 SQL 绕过 DAO，这条规则也必须成立。"
      },
      {
        "en": "No SELECT-then-INSERT in the DAO.",
        "zh": "DAO 中不能先 SELECT 再 INSERT。"
      },
      {
        "en": "Only `23505` becomes DUPLICATE; any other SQLException is rethrown.",
        "zh": "只有 `23505` 映射为 DUPLICATE；其他 SQLException 都要重新抛出。"
      }
    ],
    "example": {
      "en": "register(1, alice) → CREATED; register(1, alice) → DUPLICATE; cancel(1, alice) → true; register(1, alice) → CREATED. The table now holds one CANCELLED and one CONFIRMED row for alice.",
      "zh": "register(1, alice) → CREATED；register(1, alice) → DUPLICATE；cancel(1, alice) → true；register(1, alice) → CREATED。此时表中 alice 有一条 CANCELLED 和一条 CONFIRMED 记录。"
    },
    "expected": {
      "en": "20 concurrent registrations of one participant: exactly 1 CREATED, 19 DUPLICATE, one row. Two FAILED rows for one participant are allowed. A raw INSERT of a second active row fails with SQLSTATE 23505. 6 tests in `CompositeUniqueTest`.",
      "zh": "同一参与者 20 个并发报名：恰好 1 个 CREATED、19 个 DUPLICATE，只有一行。同一参与者允许两条 FAILED 记录。原生 INSERT 第二条有效记录会以 SQLSTATE 23505 失败。`CompositeUniqueTest` 共 6 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "// ===== RegistrationSchema.java =====\npackage compositeunique;\n\nimport java.sql.Connection;\nimport java.sql.SQLException;\nimport java.sql.Statement;\n\n/**\n * Exercise ex.composite-unique, part 1: the schema.\n *\n * Business rule: a participant may hold at most ONE active registration per event. Active means\n * status CONFIRMED or PENDING. CANCELLED and FAILED rows are history: a participant who cancelled\n * may register again, and any number of history rows may exist.\n *\n * The rule must be enforced by the DATABASE, so it holds even for code that bypasses the DAO and\n * for concurrent inserts that both \"checked first\".\n */\npublic final class RegistrationSchema {\n\n    private RegistrationSchema() {\n    }\n\n    public static void create(Connection c) throws SQLException {\n        try (Statement s = c.createStatement()) {\n            s.execute(\"DROP TABLE IF EXISTS cu_registrations\");\n            s.execute(\"\"\"\n                    CREATE TABLE cu_registrations (\n                        id          BIGSERIAL PRIMARY KEY,\n                        event_id    BIGINT NOT NULL,\n                        participant TEXT   NOT NULL,\n                        status      TEXT   NOT NULL\n                                    CHECK (status IN ('CONFIRMED', 'PENDING', 'CANCELLED', 'FAILED'))\n                    )\"\"\");\n            // TODO: add the index that enforces \"one ACTIVE registration per (event_id, participant)\".\n            //       Hint: a plain UNIQUE (event_id, participant) is wrong - it would forbid re-registering\n            //       after a cancellation. Think \"CREATE UNIQUE INDEX ... WHERE ...\".\n        }\n    }\n}\n\n// ===== RegistrationDao.java =====\npackage compositeunique;\n\nimport java.sql.Connection;\nimport java.sql.SQLException;\n\n/**\n * Exercise ex.composite-unique, part 2: the DAO.\n *\n * Do NOT \"SELECT first, then INSERT if absent\": two concurrent callers would both see nothing.\n * Insert directly and translate the database's unique violation into a business result.\n * The connection is in auto-commit mode (see the common bugs for why that matters).\n */\npublic final class RegistrationDao {\n\n    /** PostgreSQL SQLSTATE for unique_violation. */\n    static final String UNIQUE_VIOLATION = \"23505\";\n\n    /** Inserts a CONFIRMED registration; DUPLICATE when the participant already has an active one. */\n    public RegisterResult register(Connection c, long eventId, String participant) throws SQLException {\n        // TODO 1: INSERT INTO cu_registrations (event_id, participant, status) VALUES (?, ?, 'CONFIRMED')\n        // TODO 2: catch SQLException; if UNIQUE_VIOLATION.equals(e.getSQLState()) return DUPLICATE; else rethrow\n        throw new UnsupportedOperationException(\"TODO: implement register\");\n    }\n\n    /** Moves the active CONFIRMED registration to CANCELLED. Returns false if there was none. */\n    public boolean cancel(Connection c, long eventId, String participant) throws SQLException {\n        // TODO 3: one conditional UPDATE ... WHERE event_id = ? AND participant = ? AND status = 'CONFIRMED'\n        throw new UnsupportedOperationException(\"TODO: implement cancel\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/compositeunique/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/compositeunique/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`CREATE UNIQUE INDEX ... ON cu_registrations (event_id, participant) WHERE status IN (...)`: uniqueness applies only to rows that match the predicate.",
        "zh": "`CREATE UNIQUE INDEX ... ON cu_registrations (event_id, participant) WHERE status IN (...)`：唯一性只作用于满足谓词的行。"
      },
      {
        "en": "A plain `UNIQUE (event_id, participant)` would block re-registering after a cancellation.",
        "zh": "普通的 `UNIQUE (event_id, participant)` 会阻止取消之后重新报名。"
      },
      {
        "en": "`e.getSQLState()` is the portable way to recognise the error; do not parse the message text.",
        "zh": "`e.getSQLState()` 是识别错误的可移植方式；不要解析错误信息文本。"
      },
      {
        "en": "Concurrent inserts of the same key: the second waits for the first transaction, then fails with 23505 if the first committed. The index decides, not your Java code.",
        "zh": "同一键的并发插入：第二个会等待第一个事务，若第一个已提交则以 23505 失败。由索引决定，而不是你的 Java 代码。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "// ===== RegistrationSchema.java =====\npackage compositeunique;\n\nimport java.sql.Connection;\nimport java.sql.SQLException;\nimport java.sql.Statement;\n\n/** Reference solution for ex.composite-unique, part 1 (simplified teaching code). */\npublic final class RegistrationSchema {\n\n    private RegistrationSchema() {\n    }\n\n    public static void create(Connection c) throws SQLException {\n        try (Statement s = c.createStatement()) {\n            s.execute(\"DROP TABLE IF EXISTS cu_registrations\");\n            s.execute(\"\"\"\n                    CREATE TABLE cu_registrations (\n                        id          BIGSERIAL PRIMARY KEY,\n                        event_id    BIGINT NOT NULL,\n                        participant TEXT   NOT NULL,\n                        status      TEXT   NOT NULL\n                                    CHECK (status IN ('CONFIRMED', 'PENDING', 'CANCELLED', 'FAILED'))\n                    )\"\"\");\n            // Partial unique index: uniqueness applies only to rows that match the WHERE clause.\n            s.execute(\"\"\"\n                    CREATE UNIQUE INDEX uq_cu_registrations_active\n                        ON cu_registrations (event_id, participant)\n                     WHERE status IN ('CONFIRMED', 'PENDING')\"\"\");\n        }\n    }\n}\n\n// ===== RegistrationDao.java =====\npackage compositeunique;\n\nimport java.sql.Connection;\nimport java.sql.PreparedStatement;\nimport java.sql.SQLException;\n\n/** Reference solution for ex.composite-unique, part 2 (simplified teaching code). */\npublic final class RegistrationDao {\n\n    static final String UNIQUE_VIOLATION = \"23505\";\n\n    public RegisterResult register(Connection c, long eventId, String participant) throws SQLException {\n        String sql = \"INSERT INTO cu_registrations (event_id, participant, status) VALUES (?, ?, 'CONFIRMED')\";\n        try (PreparedStatement ps = c.prepareStatement(sql)) {\n            ps.setLong(1, eventId);\n            ps.setString(2, participant);\n            ps.executeUpdate();\n            return RegisterResult.CREATED;\n        } catch (SQLException e) {\n            if (UNIQUE_VIOLATION.equals(e.getSQLState())) {\n                return RegisterResult.DUPLICATE;\n            }\n            throw e;\n        }\n    }\n\n    public boolean cancel(Connection c, long eventId, String participant) throws SQLException {\n        String sql = \"\"\"\n                UPDATE cu_registrations\n                   SET status = 'CANCELLED'\n                 WHERE event_id = ? AND participant = ? AND status = 'CONFIRMED'\n                \"\"\";\n        try (PreparedStatement ps = c.prepareStatement(sql)) {\n            ps.setLong(1, eventId);\n            ps.setString(2, participant);\n            return ps.executeUpdate() == 1;\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/compositeunique/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/compositeunique/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Checking existence first and inserting second: two concurrent callers both see nothing.",
        "zh": "先检查是否存在再插入：两个并发调用者都看不到记录。"
      },
      {
        "en": "Matching on the constraint name or the message text instead of the SQLSTATE.",
        "zh": "根据约束名或错误信息文本判断，而不是 SQLSTATE。"
      },
      {
        "en": "Catching the violation inside an open transaction and carrying on: in PostgreSQL that transaction is now aborted and every later statement fails until ROLLBACK (use a SAVEPOINT, or keep the insert in its own transaction).",
        "zh": "在一个打开的事务中捕获冲突后继续执行：在 PostgreSQL 中该事务已处于中止状态，ROLLBACK 之前后续语句都会失败（使用 SAVEPOINT，或让插入单独成一个事务）。"
      },
      {
        "en": "Forgetting PENDING in the predicate, so a pending and a confirmed row can coexist.",
        "zh": "谓词中漏掉 PENDING，导致 pending 和 confirmed 记录可以并存。"
      },
      {
        "en": "Putting `status` into the indexed columns: (1, alice, CONFIRMED) and (1, alice, PENDING) would both be allowed.",
        "zh": "把 `status` 放进索引列：(1, alice, CONFIRMED) 和 (1, alice, PENDING) 都会被允许。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='compositeunique.**'` runs the tests against your code in `src/main/java/compositeunique/`. To check the reference solution: `mvn -Psolutions test -Dtest='compositeunique.**'` (code in `solutions/compositeunique/`). Needs Docker: Testcontainers starts a throwaway `postgres:17-alpine` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='compositeunique.**'` 会针对你在 `src/main/java/compositeunique/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='compositeunique.**'`（代码位于 `solutions/compositeunique/`）。 需要 Docker：Testcontainers 会启动一个临时的 `postgres:17-alpine` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/compositeunique",
    "relatedTests": [
      "EventRegistrationRepositoryTests#uniqueEventRegistrationTest",
      "EventRegistrationRepositoryTests#finderIgnoresCancelledRegistrations",
      "EventRegistrationServiceTests#cancelledUserCanJoinAgain",
      "GroupEventRegistrationConcurrencyTests#sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration"
    ]
  },
  {
    "id": "ex.stream-consumer",
    "title": {
      "en": "A Redis Streams consumer-group worker with recovery",
      "zh": "带恢复能力的 Redis Streams 消费组 worker"
    },
    "lessonId": "m06-consumer-loop",
    "requirements": {
      "en": "Implement `StreamWorker` with Lettuce: `ensureGroup()` (XGROUP CREATE ... MKSTREAM, tolerating BUSYGROUP), `pollOnce(count)` (XREADGROUP with `>`, then XACK only after the handler returned normally) and `recoverPending(minIdle, count)` (XPENDING to find entries idle for at least minIdle, XCLAIM them to this consumer, process them). The project's registration consumer uses the same commands: XREADGROUP, XACK, XPENDING and XCLAIM (not XAUTOCLAIM).",
      "zh": "用 Lettuce 实现 `StreamWorker`：`ensureGroup()`（XGROUP CREATE ... MKSTREAM，容忍 BUSYGROUP）、`pollOnce(count)`（用 `>` 执行 XREADGROUP，只有 handler 正常返回后才 XACK）以及 `recoverPending(minIdle, count)`（用 XPENDING 找出空闲时间至少为 minIdle 的条目，用 XCLAIM 认领给当前消费者并处理）。项目的报名消费者使用同样的命令：XREADGROUP、XACK、XPENDING 和 XCLAIM（不是 XAUTOCLAIM）。"
    },
    "constraints": [
      {
        "en": "At-least-once: never XACK before the handler succeeded.",
        "zh": "至少一次（at-least-once）：handler 成功之前绝不 XACK。"
      },
      {
        "en": "A handler exception must not stop the rest of the batch.",
        "zh": "handler 抛出异常不能中断本批次的其他条目。"
      },
      {
        "en": "Never steal entries idle for less than minIdle: their owner may still be working on them.",
        "zh": "不要抢空闲时间小于 minIdle 的条目：它们的持有者可能仍在处理。"
      },
      {
        "en": "Use XCLAIM with the same min-idle-time so two recovering workers cannot both win one entry.",
        "zh": "XCLAIM 时传入相同的 min-idle-time，这样两个恢复中的 worker 不会同时抢到同一条目。"
      }
    ],
    "example": {
      "en": "Entries ok-1, bad, ok-2 and a handler that throws on `bad`: pollOnce → 2 and the PEL is [bad]. A second pollOnce returns 0, because `>` only delivers entries never delivered to the group. After the idle time, another worker's recoverPending claims `bad`.",
      "zh": "条目 ok-1、bad、ok-2，handler 在 `bad` 上抛异常：pollOnce → 2，PEL（Pending Entries List，待确认列表）为 [bad]。再次 pollOnce 返回 0，因为 `>` 只投递从未投递给该组的条目。空闲时间过后，另一个 worker 的 recoverPending 认领 `bad`。"
    },
    "expected": {
      "en": "5 new entries → pollOnce returns 5 and the PEL is empty. A dead consumer's entry is not reclaimed with minIdle 5 s, but is reclaimed with minIdle 200 ms after 300 ms. A reclaimed entry that fails again stays pending, now owned by the claimer, with a delivery count of at least 2. 5 tests in `StreamWorkerTest`.",
      "zh": "5 条新条目 → pollOnce 返回 5，PEL 为空。死亡消费者的条目在 minIdle 为 5 秒时不会被认领，但在 300 毫秒后以 minIdle 200 毫秒会被认领。被认领后再次失败的条目仍处于 pending，归属变为认领者，投递次数（delivery count）至少为 2。`StreamWorkerTest` 共 5 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "package streamconsumer;\n\nimport io.lettuce.core.Consumer;\nimport io.lettuce.core.Limit;\nimport io.lettuce.core.Range;\nimport io.lettuce.core.RedisBusyException;\nimport io.lettuce.core.StreamMessage;\nimport io.lettuce.core.XGroupCreateArgs;\nimport io.lettuce.core.XReadArgs;\nimport io.lettuce.core.api.sync.RedisCommands;\nimport io.lettuce.core.models.stream.PendingMessage;\n\nimport java.time.Duration;\nimport java.util.List;\n\n/**\n * Exercise ex.stream-consumer: a minimal Redis Streams consumer-group worker.\n *\n * Semantics to implement (at-least-once):\n *  - an entry is acknowledged (XACK) only AFTER the handler returned normally;\n *  - a handler exception leaves the entry in the group's Pending Entries List (PEL);\n *  - entries left pending by a crashed consumer are taken over (XCLAIM) once they have been idle\n *    for at least minIdle, and processed by this consumer.\n *\n * Useful Lettuce calls (all on {@code redis}):\n *   xgroupCreate(XReadArgs.StreamOffset.from(stream, \"0\"), group, XGroupCreateArgs.Builder.mkstream())\n *   xreadgroup(Consumer.from(group, name), XReadArgs.Builder.count(n), XReadArgs.StreamOffset.lastConsumed(stream))\n *   xack(stream, group, id)\n *   xpending(stream, group, Range.create(\"-\", \"+\"), Limit.from(n))   -> List<PendingMessage>\n *   xclaim(stream, Consumer.from(group, name), minIdleMillis, ids...) -> List<StreamMessage>\n */\npublic final class StreamWorker {\n\n    private final RedisCommands<String, String> redis;\n    private final String stream;\n    private final String group;\n    private final String name;\n    private final EntryHandler handler;\n\n    public StreamWorker(RedisCommands<String, String> redis, String stream, String group, String name,\n                        EntryHandler handler) {\n        this.redis = redis;\n        this.stream = stream;\n        this.group = group;\n        this.name = name;\n        this.handler = handler;\n    }\n\n    /** Creates the group (and the stream) if needed. Calling it twice must be harmless. */\n    public void ensureGroup() {\n        // TODO 1: XGROUP CREATE <stream> <group> 0 MKSTREAM; a RedisBusyException (BUSYGROUP) means \"already exists\".\n        throw new UnsupportedOperationException(\"TODO: implement ensureGroup\");\n    }\n\n    /**\n     * Reads up to {@code count} NEW entries for this consumer (id \">\") and processes them.\n     *\n     * @return how many entries were processed AND acknowledged\n     */\n    public int pollOnce(int count) {\n        // TODO 2: XREADGROUP with lastConsumed (\">\"); for each message call process(...)\n        throw new UnsupportedOperationException(\"TODO: implement pollOnce\");\n    }\n\n    /**\n     * Claims entries of ANY consumer in this group that have been pending for at least {@code minIdle},\n     * and processes them as this consumer.\n     *\n     * @return how many reclaimed entries were processed AND acknowledged\n     */\n    public int recoverPending(Duration minIdle, int count) {\n        // TODO 3: XPENDING (extended form) -> keep ids whose idle time >= minIdle\n        // TODO 4: XCLAIM those ids with the same minIdle (XCLAIM re-checks idleness atomically, so two\n        //         recovering workers cannot both win the same entry), then process each claimed message\n        throw new UnsupportedOperationException(\"TODO: implement recoverPending\");\n    }\n\n    /** Runs the handler; acknowledges only on success. Returns true when acknowledged. */\n    private boolean process(StreamMessage<String, String> message) {\n        // TODO 5: try { handler.handle(id, body); xack; return true; } catch (RuntimeException e) { return false; }\n        throw new UnsupportedOperationException(\"TODO: implement process\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/streamconsumer/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/streamconsumer/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "Lettuce throws `RedisBusyException` for BUSYGROUP; catch only that.",
        "zh": "BUSYGROUP 时 Lettuce 抛出 `RedisBusyException`；只捕获它。"
      },
      {
        "en": "`XReadArgs.StreamOffset.lastConsumed(stream)` is the `>` id. `XReadArgs.StreamOffset.from(stream, \"0\")` when creating the group means \"start from the beginning\".",
        "zh": "`XReadArgs.StreamOffset.lastConsumed(stream)` 就是 `>`。创建组时用 `XReadArgs.StreamOffset.from(stream, \"0\")` 表示\"从头开始\"。"
      },
      {
        "en": "`xpending(stream, group, Range.create(\"-\", \"+\"), Limit.from(n))` returns `PendingMessage` objects with `getMsSinceLastDelivery()` and `getRedeliveryCount()`.",
        "zh": "`xpending(stream, group, Range.create(\"-\", \"+\"), Limit.from(n))` 返回 `PendingMessage` 对象，带有 `getMsSinceLastDelivery()` 和 `getRedeliveryCount()`。"
      },
      {
        "en": "`xclaim(stream, Consumer.from(group, name), minIdleMs, ids...)` returns only the entries it actually claimed: process exactly those.",
        "zh": "`xclaim(stream, Consumer.from(group, name), minIdleMs, ids...)` 只返回真正认领到的条目：只处理这些。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package streamconsumer;\n\nimport io.lettuce.core.Consumer;\nimport io.lettuce.core.Limit;\nimport io.lettuce.core.Range;\nimport io.lettuce.core.RedisBusyException;\nimport io.lettuce.core.StreamMessage;\nimport io.lettuce.core.XGroupCreateArgs;\nimport io.lettuce.core.XReadArgs;\nimport io.lettuce.core.api.sync.RedisCommands;\nimport io.lettuce.core.models.stream.PendingMessage;\n\nimport java.time.Duration;\nimport java.util.List;\n\n/** Reference solution for ex.stream-consumer (simplified teaching code). */\npublic final class StreamWorker {\n\n    private final RedisCommands<String, String> redis;\n    private final String stream;\n    private final String group;\n    private final String name;\n    private final EntryHandler handler;\n\n    public StreamWorker(RedisCommands<String, String> redis, String stream, String group, String name,\n                        EntryHandler handler) {\n        this.redis = redis;\n        this.stream = stream;\n        this.group = group;\n        this.name = name;\n        this.handler = handler;\n    }\n\n    public void ensureGroup() {\n        try {\n            redis.xgroupCreate(XReadArgs.StreamOffset.from(stream, \"0\"), group, XGroupCreateArgs.Builder.mkstream());\n        } catch (RedisBusyException alreadyExists) {\n            // BUSYGROUP: the group exists, which is exactly what we wanted.\n        }\n    }\n\n    public int pollOnce(int count) {\n        List<StreamMessage<String, String>> messages = redis.xreadgroup(\n                Consumer.from(group, name),\n                XReadArgs.Builder.count(count),\n                XReadArgs.StreamOffset.lastConsumed(stream));\n        int acked = 0;\n        for (StreamMessage<String, String> m : messages) {\n            if (process(m)) acked++;\n        }\n        return acked;\n    }\n\n    public int recoverPending(Duration minIdle, int count) {\n        long minIdleMs = minIdle.toMillis();\n        List<PendingMessage> pending = redis.xpending(stream, group, Range.create(\"-\", \"+\"), Limit.from(count));\n        String[] idle = pending.stream()\n                .filter(p -> p.getMsSinceLastDelivery() >= minIdleMs)\n                .map(PendingMessage::getId)\n                .toArray(String[]::new);\n        if (idle.length == 0) {\n            return 0;\n        }\n        // XCLAIM checks min-idle again inside Redis, so a concurrent recoverer cannot also take them.\n        List<StreamMessage<String, String>> claimed =\n                redis.xclaim(stream, Consumer.from(group, name), minIdleMs, idle);\n        int acked = 0;\n        for (StreamMessage<String, String> m : claimed) {\n            if (process(m)) acked++;\n        }\n        return acked;\n    }\n\n    private boolean process(StreamMessage<String, String> message) {\n        try {\n            handler.handle(message.getId(), message.getBody());\n        } catch (RuntimeException e) {\n            return false; // stays in the PEL; recovery will retry it later\n        }\n        redis.xack(stream, group, message.getId());\n        return true;\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/streamconsumer/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/streamconsumer/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "XACK in a `finally` block: a failed entry is acknowledged and lost.",
        "zh": "在 `finally` 中 XACK：失败的条目被确认后就丢失了。"
      },
      {
        "en": "Expecting `>` to redeliver failed entries; they stay in the PEL until someone claims them.",
        "zh": "以为 `>` 会重新投递失败的条目；它们会一直留在 PEL 中，直到有人认领。"
      },
      {
        "en": "XCLAIM with min-idle 0: it steals entries from a healthy but slow consumer and processes them twice at the same time.",
        "zh": "XCLAIM 的 min-idle 设为 0：会从健康但较慢的消费者那里抢走条目，导致同时处理两次。"
      },
      {
        "en": "Creating the group at `$` instead of `0`: entries added before the group existed are never delivered.",
        "zh": "用 `$` 而不是 `0` 创建组：组创建之前写入的条目永远不会被投递。"
      },
      {
        "en": "Letting one failing entry abort the loop, so the entries behind it wait (head-of-line blocking).",
        "zh": "一条失败的条目中断整个循环，导致后面的条目都在等待（队头阻塞，head-of-line blocking）。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='streamconsumer.**'` runs the tests against your code in `src/main/java/streamconsumer/`. To check the reference solution: `mvn -Psolutions test -Dtest='streamconsumer.**'` (code in `solutions/streamconsumer/`). Needs Docker: Testcontainers starts a throwaway `redis:7` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='streamconsumer.**'` 会针对你在 `src/main/java/streamconsumer/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='streamconsumer.**'`（代码位于 `solutions/streamconsumer/`）。 需要 Docker：Testcontainers 会启动一个临时的 `redis:7` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/streamconsumer",
    "relatedTests": [
      "GroupEventRegistrationConsumerTests#creatingConsumerGroupTwiceIsSafe",
      "GroupEventRegistrationConsumerTests#admittedMessageCreatesConfirmedRegistrationAndIsAcknowledged",
      "GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed",
      "GroupEventRegistrationRecoveryTests#entryIsNotStolenBeforeItHasBeenIdleForMinIdle",
      "GroupEventRegistrationRecoveryTests#oneFailingEntryDoesNotBlockTheOthers"
    ]
  },
  {
    "id": "ex.idempotent-processing",
    "title": {
      "en": "Make the fulfillment step idempotent",
      "zh": "让履约步骤具备幂等性"
    },
    "lessonId": "m07-invariants-idempotency",
    "requirements": {
      "en": "A work item says \"this participant was admitted, persist the registration\". It can be delivered more than once and concurrently. Implement `RegistrationProcessor.process`: the first delivery inserts the active registration **and** takes one seat in one transaction (`CONFIRMED`); any redelivery returns `ALREADY_ACTIVE` with no second seat and no release; when no seat is left, nothing is persisted and the admission is released once (`FULL`); any other exception propagates with nothing persisted or released. The given `RegistrationStore` behaves like the database: a simulated unique index, a conditional seat update, rollback on exception, and **no** serialization between transactions.",
      "zh": "一个工作项表示\"该参与者已准入，请持久化报名\"。它可能被投递多次，也可能被并发投递。实现 `RegistrationProcessor.process`：首次投递在同一个事务中插入有效报名**并**占用一个座位（`CONFIRMED`）；任何重复投递返回 `ALREADY_ACTIVE`，不占第二个座位、也不释放；没有座位时什么都不持久化，并释放一次准入（`FULL`）；其他任何异常都向上抛出，不持久化也不释放。给定的 `RegistrationStore` 行为类似数据库：模拟的唯一索引、条件座位更新、异常时回滚，并且事务之间**不**串行化。"
    },
    "constraints": [
      {
        "en": "A `hasActive` check may be a fast path but must not be the only guard.",
        "zh": "`hasActive` 检查可以作为快速路径（fast path），但不能是唯一的防线。"
      },
      {
        "en": "Never release the admission for ALREADY_ACTIVE.",
        "zh": "ALREADY_ACTIVE 时绝不释放准入。"
      },
      {
        "en": "Never compensate on an unknown failure: a retry may still succeed.",
        "zh": "未知失败时绝不补偿：重试仍可能成功。"
      },
      {
        "en": "No `synchronized` and no global lock around `process()`.",
        "zh": "不要在 `process()` 外面加 `synchronized` 或全局锁。"
      }
    ],
    "example": {
      "en": "Capacity 1: process(alice) → CONFIRMED; process(alice) → ALREADY_ACTIVE; process(bob) → FULL (bob is not active, 1 release).",
      "zh": "容量 1：process(alice) → CONFIRMED；process(alice) → ALREADY_ACTIVE；process(bob) → FULL（bob 不是有效报名，释放 1 次）。"
    },
    "expected": {
      "en": "20 concurrent deliveries of one item, repeated 50 times: always exactly 1 CONFIRMED, 19 ALREADY_ACTIVE, 1 seat taken, 0 releases. 100 participants for 10 seats: 10 CONFIRMED, 90 FULL, 90 releases. A simulated database outage throws, persists nothing and releases nothing; the retry succeeds. 6 tests in `RegistrationProcessorTest`.",
      "zh": "同一工作项 20 个并发投递，重复 50 轮：每次都恰好 1 个 CONFIRMED、19 个 ALREADY_ACTIVE、占用 1 个座位、0 次释放。100 名参与者抢 10 个座位：10 个 CONFIRMED、90 个 FULL、释放 90 次。模拟数据库故障时抛出异常，不持久化也不释放；重试成功。`RegistrationProcessorTest` 共 6 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "package idempotent;\n\n/**\n * Exercise ex.idempotent-processing.\n *\n * Make process() safe to call any number of times, concurrently, for the same WorkItem:\n *  - first delivery: insert the active registration AND take one seat, in ONE transaction -> CONFIRMED;\n *  - any redelivery: ALREADY_ACTIVE, with no second seat and NO release of the admission;\n *  - no seat left: nothing persisted, release the admission once -> FULL;\n *  - any other exception (e.g. the database is down): let it propagate, persist nothing, release\n *    nothing (the caller will retry later; compensating now could free a seat that a retry needs).\n */\npublic final class RegistrationProcessor {\n\n    private final RegistrationStore store;\n    private final AdmissionLedger admissions;\n\n    public RegistrationProcessor(RegistrationStore store, AdmissionLedger admissions) {\n        this.store = store;\n        this.admissions = admissions;\n    }\n\n    public ProcessResult process(WorkItem item) {\n        // TODO 1: optional fast path: if hasActive(...) return ALREADY_ACTIVE (it is NOT enough on its own).\n        // TODO 2: in store.inTransaction(tx -> ...): insertActive + tryReserveSeat; make \"no seat\" roll back the\n        //         insert (throw from inside the transaction).\n        // TODO 3: map DuplicateActiveRegistrationException -> ALREADY_ACTIVE (the constraint is the real guard).\n        // TODO 4: map \"no seat\" -> admissions.release(...) then FULL. Never release on ALREADY_ACTIVE.\n        throw new UnsupportedOperationException(\"TODO: implement process\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/idempotent/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/idempotent/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "Throw from inside `store.inTransaction(...)` when no seat is left; the store then undoes the insert for you.",
        "zh": "没有座位时在 `store.inTransaction(...)` 内部抛出异常；store 会帮你撤销插入。"
      },
      {
        "en": "The `DuplicateActiveRegistrationException` thrown by `insertActive` is the real duplicate signal: map it to ALREADY_ACTIVE outside the transaction.",
        "zh": "`insertActive` 抛出的 `DuplicateActiveRegistrationException` 才是真正的重复信号：在事务外把它映射为 ALREADY_ACTIVE。"
      },
      {
        "en": "Inside the transaction: (optional fast-path check) → insertActive → tryReserveSeat. Whatever the order, a rollback must leave neither a seat nor a row behind.",
        "zh": "事务内部：（可选的快速路径检查）→ insertActive → tryReserveSeat。无论顺序如何，回滚后都不能留下座位或记录。"
      },
      {
        "en": "The production consumer gets the same guarantee from PostgreSQL: a partial unique index plus a conditional UPDATE in one transaction, and a redelivered entry is acknowledged without releasing the seat.",
        "zh": "生产环境的消费者从 PostgreSQL 获得同样的保证：同一事务中的部分唯一索引加条件 UPDATE；重复投递的条目会被确认（ack），但不释放座位。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package idempotent;\n\n/** Reference solution for ex.idempotent-processing (simplified teaching code). */\npublic final class RegistrationProcessor {\n\n    /** Thrown inside the transaction so the store rolls the insert back. */\n    private static final class NoSeatLeft extends RuntimeException {\n        NoSeatLeft() {\n            super(null, null, false, false);\n        }\n    }\n\n    private final RegistrationStore store;\n    private final AdmissionLedger admissions;\n\n    public RegistrationProcessor(RegistrationStore store, AdmissionLedger admissions) {\n        this.store = store;\n        this.admissions = admissions;\n    }\n\n    public ProcessResult process(WorkItem item) {\n        try {\n            return store.inTransaction(tx -> {\n                if (tx.hasActive(item.participant())) {\n                    return ProcessResult.ALREADY_ACTIVE;          // cheap fast path for the common redelivery\n                }\n                tx.insertActive(item.participant());              // the unique index is the real guard\n                if (!tx.tryReserveSeat()) {\n                    throw new NoSeatLeft();                       // rolls the insert back\n                }\n                return ProcessResult.CONFIRMED;\n            });\n        } catch (DuplicateActiveRegistrationException raceLost) {\n            return ProcessResult.ALREADY_ACTIVE;                  // a concurrent delivery won; the seat was rolled back\n        } catch (NoSeatLeft full) {\n            admissions.release(item.participant());               // the database will never hold this seat\n            return ProcessResult.FULL;\n        }\n        // Any other RuntimeException propagates: nothing persisted, nothing released, the caller retries.\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/idempotent/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/idempotent/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "`if (!hasActive) { reserve; insert; }` without handling the duplicate exception: under concurrency both callers pass the check; one of them leaks a seat or crashes.",
        "zh": "`if (!hasActive) { reserve; insert; }` 却不处理重复异常：并发时两个调用者都通过检查，其中一个泄漏座位或直接崩溃。"
      },
      {
        "en": "Treating ALREADY_ACTIVE as a failure and releasing the admission: the participant keeps a registration while Redis hands the seat to someone else.",
        "zh": "把 ALREADY_ACTIVE 当成失败并释放准入：参与者保留着报名，而 Redis 却把座位给了别人。"
      },
      {
        "en": "Catching every RuntimeException and returning FULL, which compensates during a database outage.",
        "zh": "捕获所有 RuntimeException 并返回 FULL，导致数据库故障时也进行了补偿。"
      },
      {
        "en": "Releasing inside the transaction lambda: if the transaction later rolls back, the release cannot be undone.",
        "zh": "在事务 lambda 内部释放：如果事务随后回滚，释放无法撤销。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='idempotent.**'` runs the tests against your code in `src/main/java/idempotent/`. To check the reference solution: `mvn -Psolutions test -Dtest='idempotent.**'` (code in `solutions/idempotent/`). No Docker needed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='idempotent.**'` 会针对你在 `src/main/java/idempotent/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='idempotent.**'`（代码位于 `solutions/idempotent/`）。 不需要 Docker。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/idempotent",
    "relatedTests": [
      "GroupEventRegistrationConsumerTests#redeliveredMessageIsAcknowledgedWithoutReleasingTheSeat",
      "GroupEventRegistrationRecoveryTests#redeliveredEntryOfAConfirmedUserNeverReleasesTheSeat",
      "GroupEventRegistrationRecoveryTests#commitBeforeAcknowledgeIsHarmlessOnRedelivery",
      "GroupEventRegistrationConcurrencyTests#duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing"
    ]
  },
  {
    "id": "ex.retry-compensation",
    "title": {
      "en": "Retry, classify and compensate a failed fulfillment",
      "zh": "对失败的履约进行重试、分类与补偿"
    },
    "lessonId": "m07-compensation",
    "requirements": {
      "en": "Implement `FulfillmentWorker.handle(entry)`: retry transient and unknown failures up to `maxAttempts` with capped exponential backoff, never retry a `PermanentFailure`, and on a terminal failure run the compensation sequence in a fixed order: record the failure (if the record reports an active registration, only acknowledge and return `ALREADY_ACTIVE`), dead-letter only when retries were exhausted, release the admission, then acknowledge. If any step of that sequence throws, return `LEFT_PENDING` without acknowledging, so a redelivery repeats it. Simplification: the project's consumer does not sleep in a loop; it leaves a failed entry pending and retries it through pending recovery, with a wait that grows with the delivery count. Its order is the same: durable FAILED record first, dead letter when retries are exhausted, then the Redis release together with the acknowledgement.",
      "zh": "实现 `FulfillmentWorker.handle(entry)`：对瞬时（transient）和未知失败最多重试 `maxAttempts` 次，使用有上限的指数退避（exponential backoff）；`PermanentFailure` 绝不重试；终止性失败时按固定顺序执行补偿：记录失败（若记录结果显示已有有效报名，只确认并返回 `ALREADY_ACTIVE`）、仅在重试耗尽时写入死信（dead letter）、释放准入，最后确认。若补偿序列中任一步抛出异常，返回 `LEFT_PENDING` 且不确认，让重新投递来重复这些步骤。简化说明：项目中的消费者不会在循环中 sleep；它把失败的条目留在 pending 中，由 pending 恢复机制重试，等待时间随投递次数增长。它的顺序相同：先写持久化的 FAILED 记录，重试耗尽时写死信，然后 Redis 释放与确认一起执行。"
    },
    "constraints": [
      {
        "en": "Backoff before attempt n+1 is initial × 2^(n−1), capped at maxBackoff; no sleep after the last attempt.",
        "zh": "第 n+1 次尝试前的退避为 initial × 2^(n−1)，上限为 maxBackoff；最后一次尝试之后不 sleep。"
      },
      {
        "en": "Record the failure before releasing; acknowledge last.",
        "zh": "先记录失败再释放；最后才确认。"
      },
      {
        "en": "Every compensation step is assumed idempotent; never acknowledge an entry whose compensation did not finish.",
        "zh": "假定每个补偿步骤都是幂等的；补偿没有完成的条目绝不确认。"
      },
      {
        "en": "On InterruptedException, restore the interrupt flag.",
        "zh": "遇到 InterruptedException 时恢复中断标志。"
      }
    ],
    "example": {
      "en": "maxAttempts 4, backoff 100 ms capped at 300 ms, always failing transiently: fulfill, sleep 100, fulfill, sleep 200, fulfill, sleep 300, fulfill, record RETRIES_EXHAUSTED, deadLetter, release, ack.",
      "zh": "maxAttempts 为 4，退避 100 毫秒、上限 300 毫秒，一直瞬时失败：fulfill、sleep 100、fulfill、sleep 200、fulfill、sleep 300、fulfill、record RETRIES_EXHAUSTED、deadLetter、release、ack。"
    },
    "expected": {
      "en": "A permanent failure: fulfill, record PERMANENT, release, ack (no retry, no dead letter). A failure record that finds an active registration: fulfill, record, ack. A failure record that throws: LEFT_PENDING right after `record`, nothing released. A failed release: no ack. 10 tests in `FulfillmentWorkerTest`, each checking the exact call order.",
      "zh": "永久失败：fulfill、record PERMANENT、release、ack（不重试、不写死信）。失败记录发现已有有效报名：fulfill、record、ack。失败记录本身抛异常：在 `record` 之后立即 LEFT_PENDING，不释放任何东西。释放失败：不确认。`FulfillmentWorkerTest` 共 10 个测试，每个都检查精确的调用顺序。"
    },
    "starter": {
      "lang": "java",
      "code": "package compensation;\n\nimport compensation.Ports.Acknowledger;\nimport compensation.Ports.DeadLetters;\nimport compensation.Ports.Entry;\nimport compensation.Ports.FailureRecorder;\nimport compensation.Ports.Fulfillment;\nimport compensation.Ports.Outcome;\nimport compensation.Ports.RetryPolicy;\nimport compensation.Ports.SeatReleaser;\nimport compensation.Ports.Sleeper;\n\n/**\n * Exercise ex.retry-compensation.\n *\n * handle(entry) rules:\n *  1. Call fulfillment.fulfill(entry) up to policy.maxAttempts() times. Success -> ack -> CONFIRMED.\n *  2. A TransientFailure, or any other unexpected RuntimeException, is retried. Before attempt n+1 sleep\n *     initialBackoff * 2^(n-1), capped at maxBackoff. Never sleep after the last attempt.\n *  3. A PermanentFailure is never retried.\n *  4. Terminal failure. reason is \"PERMANENT\" or \"RETRIES_EXHAUSTED\". In THIS order:\n *       a. recordFailure(entry, reason). If it returns false, the participant already holds an active\n *          registration (an earlier delivery succeeded): ack and return ALREADY_ACTIVE - never compensate.\n *       b. only for RETRIES_EXHAUSTED: deadLetters.publish(entry, reason) (a permanent business failure is\n *          an expected outcome, not an incident, so it is not dead-lettered);\n *       c. releaser.release(entry);\n *       d. ack(entry) -> FAILED_COMPENSATED.\n *  5. If any step of (4) throws, stop immediately and return LEFT_PENDING without acknowledging.\n *     (Safe because every step is idempotent and an unacknowledged entry is redelivered.)\n *  6. If the sleep is interrupted: restore the interrupt flag and return LEFT_PENDING.\n *\n * Simplification: the real consumer does not sleep in a loop. It leaves a failed entry pending and lets\n * pending-entry recovery retry it later (the wait grows with the stream's delivery count). Retries are\n * in-process here so you can focus on classification and the compensation order.\n */\npublic final class FulfillmentWorker {\n\n    private final Fulfillment fulfillment;\n    private final FailureRecorder recorder;\n    private final SeatReleaser releaser;\n    private final DeadLetters deadLetters;\n    private final Acknowledger acknowledger;\n    private final Sleeper sleeper;\n    private final RetryPolicy policy;\n\n    public FulfillmentWorker(Fulfillment fulfillment, FailureRecorder recorder, SeatReleaser releaser,\n                             DeadLetters deadLetters, Acknowledger acknowledger, Sleeper sleeper,\n                             RetryPolicy policy) {\n        this.fulfillment = fulfillment;\n        this.recorder = recorder;\n        this.releaser = releaser;\n        this.deadLetters = deadLetters;\n        this.acknowledger = acknowledger;\n        this.sleeper = sleeper;\n        this.policy = policy;\n    }\n\n    public Outcome handle(Entry entry) {\n        // TODO 1: attempt loop with classification (PermanentFailure vs everything else)\n        // TODO 2: exponential backoff with a cap, no sleep after the last attempt, interrupt handling\n        // TODO 3: the terminal compensation sequence; any exception in it -> LEFT_PENDING (no ack)\n        throw new UnsupportedOperationException(\"TODO: implement handle\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/compensation/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/compensation/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "Catch `PermanentFailure` before `RuntimeException`; Java picks the first matching catch block.",
        "zh": "先 catch `PermanentFailure` 再 catch `RuntimeException`；Java 选择第一个匹配的 catch 块。"
      },
      {
        "en": "Compute the backoff with `Duration.multipliedBy(1L << (attempt - 1))` and compare it with the cap.",
        "zh": "用 `Duration.multipliedBy(1L << (attempt - 1))` 计算退避，再与上限比较。"
      },
      {
        "en": "Wrap the whole compensation sequence in one try/catch that returns LEFT_PENDING.",
        "zh": "把整个补偿序列包在一个 try/catch 中，出错时返回 LEFT_PENDING。"
      },
      {
        "en": "Why record before release? If the process dies after releasing but before recording, the participant sees neither a registration nor a FAILED status while the seat may already belong to someone else. Recording first makes the outcome visible, and a redelivery finishes the job.",
        "zh": "为什么先记录再释放？如果进程在释放之后、记录之前崩溃，参与者既看不到报名也看不到 FAILED 状态，而座位可能已属于别人。先记录让结果可见，重新投递会完成剩下的工作。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package compensation;\n\nimport compensation.Ports.Acknowledger;\nimport compensation.Ports.DeadLetters;\nimport compensation.Ports.Entry;\nimport compensation.Ports.FailureRecorder;\nimport compensation.Ports.Fulfillment;\nimport compensation.Ports.Outcome;\nimport compensation.Ports.PermanentFailure;\nimport compensation.Ports.RetryPolicy;\nimport compensation.Ports.SeatReleaser;\nimport compensation.Ports.Sleeper;\n\nimport java.time.Duration;\n\n/** Reference solution for ex.retry-compensation (simplified teaching code). */\npublic final class FulfillmentWorker {\n\n    private final Fulfillment fulfillment;\n    private final FailureRecorder recorder;\n    private final SeatReleaser releaser;\n    private final DeadLetters deadLetters;\n    private final Acknowledger acknowledger;\n    private final Sleeper sleeper;\n    private final RetryPolicy policy;\n\n    public FulfillmentWorker(Fulfillment fulfillment, FailureRecorder recorder, SeatReleaser releaser,\n                             DeadLetters deadLetters, Acknowledger acknowledger, Sleeper sleeper,\n                             RetryPolicy policy) {\n        this.fulfillment = fulfillment;\n        this.recorder = recorder;\n        this.releaser = releaser;\n        this.deadLetters = deadLetters;\n        this.acknowledger = acknowledger;\n        this.sleeper = sleeper;\n        this.policy = policy;\n    }\n\n    public Outcome handle(Entry entry) {\n        String reason = \"RETRIES_EXHAUSTED\";\n        for (int attempt = 1; attempt <= policy.maxAttempts(); attempt++) {\n            try {\n                fulfillment.fulfill(entry);\n                acknowledger.ack(entry);\n                return Outcome.CONFIRMED;\n            } catch (PermanentFailure permanent) {\n                reason = \"PERMANENT\";\n                break;\n            } catch (RuntimeException transientOrUnknown) {\n                if (attempt == policy.maxAttempts()) {\n                    break;\n                }\n                try {\n                    sleeper.sleep(backoff(attempt));\n                } catch (InterruptedException interrupted) {\n                    Thread.currentThread().interrupt();\n                    return Outcome.LEFT_PENDING;\n                }\n            }\n        }\n        return compensate(entry, reason);\n    }\n\n    private Outcome compensate(Entry entry, String reason) {\n        try {\n            if (!recorder.recordFailure(entry, reason)) {   // 1. durable record first: the user can see FAILED\n                acknowledger.ack(entry);                    //    ...unless an earlier delivery already succeeded:\n                return Outcome.ALREADY_ACTIVE;              //    then releasing would free a seat someone holds\n            }\n            if (reason.equals(\"RETRIES_EXHAUSTED\")) {\n                deadLetters.publish(entry, reason);         // 2. keep the evidence of an infrastructure problem\n            }\n            releaser.release(entry);                        // 3. give the admission back (idempotent)\n            acknowledger.ack(entry);                        // 4. only now is it safe to forget the entry\n            return Outcome.FAILED_COMPENSATED;\n        } catch (RuntimeException failurePathFailed) {\n            return Outcome.LEFT_PENDING;                    // not acknowledged: redelivery retries the whole path\n        }\n    }\n\n    /** initial * 2^(attempt-1), capped. attempt is the number of the attempt that just failed. */\n    private Duration backoff(int attempt) {\n        long factor = 1L << Math.min(attempt - 1, 30);\n        Duration d = policy.initialBackoff().multipliedBy(factor);\n        return d.compareTo(policy.maxBackoff()) > 0 ? policy.maxBackoff() : d;\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/compensation/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/compensation/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Retrying permanent failures: a cancelled event never becomes un-cancelled.",
        "zh": "重试永久失败：已取消的活动永远不会恢复。"
      },
      {
        "en": "Acknowledging in a `finally` block: a failed compensation is forgotten and the seat leaks.",
        "zh": "在 `finally` 中确认：失败的补偿被遗忘，座位泄漏。"
      },
      {
        "en": "Releasing even though the failure record found an active registration: a duplicate entry frees a seat that someone holds.",
        "zh": "失败记录已发现有效报名却仍然释放：一个重复条目释放了别人持有的座位。"
      },
      {
        "en": "Sleeping after the final attempt, delaying the compensation for nothing.",
        "zh": "最后一次尝试后仍然 sleep，白白延迟补偿。"
      },
      {
        "en": "Swallowing InterruptedException, so shutdown hangs.",
        "zh": "吞掉 InterruptedException，导致关闭时卡住。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='compensation.**'` runs the tests against your code in `src/main/java/compensation/`. To check the reference solution: `mvn -Psolutions test -Dtest='compensation.**'` (code in `solutions/compensation/`). No Docker needed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='compensation.**'` 会针对你在 `src/main/java/compensation/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='compensation.**'`（代码位于 `solutions/compensation/`）。 不需要 Docker。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/compensation",
    "relatedTests": [
      "GroupEventRegistrationRecoveryTests#transientDatabaseFailureIsRetriedThenSucceeds",
      "GroupEventRegistrationRecoveryTests#retryBackoffGrowsWithTheDeliveryCount",
      "GroupEventRegistrationRecoveryTests#retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge",
      "GroupEventRegistrationRecoveryTests#exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten",
      "GroupEventRegistrationRecoveryTests#compensatingTheSameEntryTwiceReleasesOnlyOnce",
      "FailureClassifierTest#deadlocksTransientFaultsAndUnknownErrorsAreBoundedTransient"
    ]
  },
  {
    "id": "ex.local-single-flight",
    "title": {
      "en": "Coalesce concurrent cache rebuilds inside one JVM",
      "zh": "在单个 JVM 内合并并发的缓存重建"
    },
    "lessonId": "m09-local-single-flight",
    "requirements": {
      "en": "Implement `SingleFlight<K,V>.execute(key, followerWait, loader)`. The first caller for a key is the leader and runs the loader; callers that arrive while it is still loading are followers and wait for the leader's result. Use a `ConcurrentHashMap<K, CompletableFuture<V>>` with `putIfAbsent`. This is the idea behind the project's `LocalSingleFlight` in the read cache. It only coalesces inside one JVM; across instances the project adds a Redis lease lock (see `ex.lock-ownership`).",
      "zh": "实现 `SingleFlight<K,V>.execute(key, followerWait, loader)`。某个 key 的第一个调用者是 leader，负责执行 loader；在加载期间到达的调用者是 follower，等待 leader 的结果。使用 `ConcurrentHashMap<K, CompletableFuture<V>>` 和 `putIfAbsent`。这就是项目读缓存中 `LocalSingleFlight` 背后的思路。它只在单个 JVM 内合并请求；跨实例时项目会额外使用 Redis 租约锁（见 `ex.lock-ownership`）。"
    },
    "constraints": [
      {
        "en": "Different keys never block each other: no global lock and no `synchronized` method.",
        "zh": "不同的 key 互不阻塞：不能有全局锁，也不能有 `synchronized` 方法。"
      },
      {
        "en": "A leader failure reaches the leader and every follower, and the next call loads again.",
        "zh": "leader 的失败要传递给 leader 和所有 follower，下一次调用重新加载。"
      },
      {
        "en": "A follower gives up after followerWait with FollowerTimeoutException and must not cancel the leader.",
        "zh": "follower 超过 followerWait 后以 FollowerTimeoutException 放弃，且不能取消 leader。"
      },
      {
        "en": "Always remove the flight with `remove(key, future)` in a `finally` block.",
        "zh": "始终在 `finally` 中用 `remove(key, future)` 移除这次 flight。"
      },
      {
        "en": "It is not a cache: after completion the next call loads again.",
        "zh": "它不是缓存：完成后的下一次调用会重新加载。"
      }
    ],
    "example": {
      "en": "200 threads call execute(\"event-1\") while the loader takes 200 ms: the loader runs once and all 200 get the same value; afterwards inflight() = 0.",
      "zh": "loader 耗时 200 毫秒，200 个线程调用 execute(\"event-1\")：loader 只执行一次，200 个调用者拿到同一个值；之后 inflight() = 0。"
    },
    "expected": {
      "en": "One load for 200 concurrent callers; two keys load at the same time (a 2-party barrier inside both loaders completes); a failure reaches 5 followers and the key recovers; a 50 ms follower times out while the leader still returns its value. 5 tests in `SingleFlightTest`.",
      "zh": "200 个并发调用者只加载一次；两个 key 同时加载（两个 loader 内部的双方屏障能够完成）；失败传递给 5 个 follower，且该 key 能恢复；等待 50 毫秒的 follower 超时，而 leader 仍然返回结果。`SingleFlightTest` 共 5 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "package singleflight;\n\nimport java.time.Duration;\nimport java.util.concurrent.CompletableFuture;\nimport java.util.concurrent.ConcurrentHashMap;\nimport java.util.function.Supplier;\n\n/**\n * Exercise ex.local-single-flight: coalesce concurrent loads of the same key inside ONE JVM.\n *\n * Rules:\n *  - The first caller for a key is the LEADER: it runs the loader. Callers that arrive while the leader\n *    is still loading are FOLLOWERS: they wait for the leader's result instead of loading again.\n *  - Different keys never wait for each other (no global lock, no synchronized method).\n *  - A leader failure is delivered to the leader and to every follower, and does not \"poison\" the key:\n *    the next call after completion runs the loader again.\n *  - A follower waits at most followerWait, then throws FollowerTimeoutException. It must NOT cancel\n *    the leader's work.\n *  - This is not a cache: once a flight has completed, the next call loads again.\n */\npublic final class SingleFlight<K, V> {\n\n    private final ConcurrentHashMap<K, CompletableFuture<V>> inflight = new ConcurrentHashMap<>();\n\n    public V execute(K key, Duration followerWait, Supplier<V> loader) {\n        // TODO 1: CompletableFuture<V> mine = new CompletableFuture<>(); existing = inflight.putIfAbsent(key, mine)\n        // TODO 2: existing == null -> lead(...) else follow(existing, followerWait)\n        throw new UnsupportedOperationException(\"TODO: implement execute\");\n    }\n\n    /** Number of keys currently being loaded (for tests and metrics). */\n    public int inflight() {\n        return inflight.size();\n    }\n\n    // TODO 3: private V lead(K key, CompletableFuture<V> mine, Supplier<V> loader)\n    //         run the loader, complete (or completeExceptionally) the future, ALWAYS remove(key, mine) in finally\n    // TODO 4: private V follow(CompletableFuture<V> leader, Duration wait)\n    //         leader.get(wait) ; TimeoutException -> FollowerTimeoutException ; ExecutionException -> rethrow the cause\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/singleflight/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/singleflight/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`existing = inflight.putIfAbsent(key, mine)`: null means you are the leader.",
        "zh": "`existing = inflight.putIfAbsent(key, mine)`：返回 null 说明你是 leader。"
      },
      {
        "en": "Leader: `try { v = loader.get(); mine.complete(v); return v; } catch (RuntimeException | Error e) { mine.completeExceptionally(e); throw e; } finally { inflight.remove(key, mine); }`.",
        "zh": "Leader：`try { v = loader.get(); mine.complete(v); return v; } catch (RuntimeException | Error e) { mine.completeExceptionally(e); throw e; } finally { inflight.remove(key, mine); }`。"
      },
      {
        "en": "Follower: `leader.get(wait.toNanos(), NANOSECONDS)`; map `TimeoutException` to FollowerTimeoutException and unwrap `ExecutionException.getCause()`.",
        "zh": "Follower：`leader.get(wait.toNanos(), NANOSECONDS)`；把 `TimeoutException` 映射为 FollowerTimeoutException，并解包 `ExecutionException.getCause()`。"
      },
      {
        "en": "The two-argument `remove(key, value)` removes the entry only if it is still your future, never a newer flight started after yours.",
        "zh": "两个参数的 `remove(key, value)` 只有在条目仍是你的 future 时才删除，绝不会删掉在你之后开始的新 flight。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package singleflight;\n\nimport java.time.Duration;\nimport java.util.concurrent.CompletableFuture;\nimport java.util.concurrent.ConcurrentHashMap;\nimport java.util.concurrent.ExecutionException;\nimport java.util.concurrent.TimeUnit;\nimport java.util.concurrent.TimeoutException;\nimport java.util.function.Supplier;\n\n/** Reference solution for ex.local-single-flight (simplified teaching code). */\npublic final class SingleFlight<K, V> {\n\n    private final ConcurrentHashMap<K, CompletableFuture<V>> inflight = new ConcurrentHashMap<>();\n\n    public V execute(K key, Duration followerWait, Supplier<V> loader) {\n        CompletableFuture<V> mine = new CompletableFuture<>();\n        CompletableFuture<V> existing = inflight.putIfAbsent(key, mine);\n        return existing == null ? lead(key, mine, loader) : follow(existing, followerWait);\n    }\n\n    public int inflight() {\n        return inflight.size();\n    }\n\n    private V lead(K key, CompletableFuture<V> mine, Supplier<V> loader) {\n        try {\n            V value = loader.get();\n            mine.complete(value);\n            return value;\n        } catch (RuntimeException | Error e) {\n            mine.completeExceptionally(e);   // every follower sees the same failure\n            throw e;\n        } finally {\n            inflight.remove(key, mine);      // remove(key, value): never removes a newer flight\n        }\n    }\n\n    private V follow(CompletableFuture<V> leader, Duration wait) {\n        try {\n            return leader.get(wait.toNanos(), TimeUnit.NANOSECONDS);\n        } catch (TimeoutException e) {\n            // Give up alone. Do NOT call leader.cancel(): other followers still need the result.\n            throw new FollowerTimeoutException(\"leader did not finish within \" + wait);\n        } catch (ExecutionException e) {\n            Throwable cause = e.getCause();\n            if (cause instanceof RuntimeException re) throw re;\n            if (cause instanceof Error err) throw err;\n            throw new IllegalStateException(cause);\n        } catch (InterruptedException e) {\n            Thread.currentThread().interrupt();\n            throw new IllegalStateException(\"interrupted while waiting for the leader\", e);\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/singleflight/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/singleflight/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Running the slow loader inside `computeIfAbsent`: it can block other keys that share the map bin, and the function must not touch the map.",
        "zh": "在 `computeIfAbsent` 内执行慢速 loader：可能阻塞共享同一个桶（bin）的其他 key，而且该函数不能再操作这个 map。"
      },
      {
        "en": "Forgetting to remove the entry on failure: the key is poisoned and every later caller gets the old exception.",
        "zh": "失败时忘记移除条目：该 key 被\"毒化\"，之后的调用者都拿到旧异常。"
      },
      {
        "en": "Calling `cancel()` on the shared future when one follower times out, failing everyone else.",
        "zh": "某个 follower 超时就对共享 future 调用 `cancel()`，导致其他所有人都失败。"
      },
      {
        "en": "The one-argument `remove(key)`, which can delete a newer leader's flight.",
        "zh": "使用单参数 `remove(key)`，可能删掉更新 leader 的 flight。"
      },
      {
        "en": "Expecting single-flight to work across instances: each JVM still loads once.",
        "zh": "以为 single-flight 能跨实例生效：每个 JVM 仍会各自加载一次。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='singleflight.**'` runs the tests against your code in `src/main/java/singleflight/`. To check the reference solution: `mvn -Psolutions test -Dtest='singleflight.**'` (code in `solutions/singleflight/`). No Docker needed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='singleflight.**'` 会针对你在 `src/main/java/singleflight/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='singleflight.**'`（代码位于 `solutions/singleflight/`）。 不需要 Docker。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/singleflight",
    "relatedTests": [
      "LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
      "LocalSingleFlightTests#unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock",
      "LocalSingleFlightTests#aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall",
      "LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled"
    ]
  },
  {
    "id": "ex.lock-ownership",
    "title": {
      "en": "A Redis lease lock that only its owner can release",
      "zh": "只有持有者才能释放的 Redis 租约锁"
    },
    "lessonId": "m09-distributed-lock-lease",
    "requirements": {
      "en": "Implement `LeaseLock.tryAcquire(key, lease)` with one `SET key token NX PX ms` (a fresh random token per acquisition) and `release(key, token)` with a Lua compare-and-delete that removes the key only while it still holds the caller's token. The project's read-cache rebuild lock uses the same pattern: `setIfAbsent` (SET NX PX) plus a compare-and-delete script, `rc-unlock.lua`. There is no Redisson in the project.",
      "zh": "实现 `LeaseLock.tryAcquire(key, lease)`：用一条 `SET key token NX PX ms`（每次获取都生成新的随机 token）；实现 `release(key, token)`：用 Lua 比较并删除（compare-and-delete），只有 key 仍持有调用者的 token 时才删除。项目读缓存的重建锁采用相同模式：`setIfAbsent`（SET NX PX）加比较并删除脚本 `rc-unlock.lua`。项目中没有使用 Redisson。"
    },
    "constraints": [
      {
        "en": "Acquire atomically together with the expiry: never SETNX followed by PEXPIRE.",
        "zh": "获取锁与设置过期时间必须原子完成：绝不能先 SETNX 再 PEXPIRE。"
      },
      {
        "en": "Release must be one atomic script; never GET then DEL from Java.",
        "zh": "释放必须是一个原子脚本；绝不能在 Java 中先 GET 再 DEL。"
      },
      {
        "en": "The token is unique per acquisition, not per process or per thread name.",
        "zh": "token 对每次获取唯一，而不是每个进程或每个线程名唯一。"
      }
    ],
    "example": {
      "en": "A acquires with a 200 ms lease and stalls for 400 ms; B acquires; A wakes up and calls release with its token → false, and B's lock is still there.",
      "zh": "A 以 200 毫秒租约获取锁后停顿 400 毫秒；B 获取锁；A 醒来用自己的 token 调用 release → false，B 的锁仍然存在。"
    },
    "expected": {
      "en": "Exactly one of 20 concurrent callers (each on its own connection) gets a token; the lock always carries a TTL; a non-owner's release returns false; the stalled owner cannot delete its successor's lock. 5 tests in `LeaseLockTest`.",
      "zh": "20 个并发调用者（各自使用独立连接）中恰好一个拿到 token；锁始终带有 TTL；非持有者的 release 返回 false；停顿的旧持有者无法删除后继者的锁。`LeaseLockTest` 共 5 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "package lockownership;\n\nimport io.lettuce.core.ScriptOutputType;\nimport io.lettuce.core.SetArgs;\nimport io.lettuce.core.api.sync.RedisCommands;\n\nimport java.time.Duration;\nimport java.util.Optional;\nimport java.util.UUID;\n\n/**\n * Exercise ex.lock-ownership: a Redis lease lock with an owner token.\n *\n * Rules:\n *  - Acquire with ONE atomic command: SET key token NX PX leaseMillis. Never SETNX followed by PEXPIRE\n *    (a crash between them leaves a lock that never expires).\n *  - The token is a fresh random value per acquisition; it is the proof of ownership.\n *  - Release only if the lock still holds YOUR token, and do the compare and the delete atomically\n *    (a Lua script). A plain DEL can delete the lock of a successor that acquired it after your lease\n *    expired.\n *  - A lease is NOT mutual exclusion forever: if the owner stalls past the lease, someone else can\n *    acquire it. Code that writes shared state must also be fenced (see ex.fenced-populate).\n *\n * Lettuce: redis.set(key, value, SetArgs.Builder.nx().px(ms)) returns \"OK\" or null;\n *          redis.eval(script, ScriptOutputType.INTEGER, new String[]{key}, token) returns a Long.\n */\npublic final class LeaseLock {\n\n    private final RedisCommands<String, String> redis;\n\n    public LeaseLock(RedisCommands<String, String> redis) {\n        this.redis = redis;\n    }\n\n    /** Returns the owner token when acquired, empty when someone else holds the lock. */\n    public Optional<String> tryAcquire(String key, Duration lease) {\n        // TODO 1: String token = UUID.randomUUID().toString(); SET NX PX; \"OK\" -> Optional.of(token)\n        throw new UnsupportedOperationException(\"TODO: implement tryAcquire\");\n    }\n\n    /** Deletes the lock only if it still holds {@code token}. Returns true when it deleted it. */\n    public boolean release(String key, String token) {\n        // TODO 2: write the compare-and-delete Lua script and run it with EVAL\n        throw new UnsupportedOperationException(\"TODO: implement release\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/lockownership/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/lockownership/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`redis.set(key, token, SetArgs.Builder.nx().px(ms))` returns \"OK\" when set and null otherwise.",
        "zh": "`redis.set(key, token, SetArgs.Builder.nx().px(ms))` 设置成功返回 \"OK\"，否则返回 null。"
      },
      {
        "en": "Script: `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`.",
        "zh": "脚本：`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`。"
      },
      {
        "en": "`redis.eval(script, ScriptOutputType.INTEGER, new String[]{key}, token)` returns a Long.",
        "zh": "`redis.eval(script, ScriptOutputType.INTEGER, new String[]{key}, token)` 返回 Long。"
      },
      {
        "en": "Ask what the lock does NOT protect: if the owner pauses past its lease, two callers both believe they own it. Writes made under a lease also need a fence (`ex.fenced-populate`).",
        "zh": "思考这把锁**不**保护什么：如果持有者停顿超过租约，两个调用者都会认为自己持有锁。在租约下进行的写入还需要栅栏（fence），见 `ex.fenced-populate`。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package lockownership;\n\nimport io.lettuce.core.ScriptOutputType;\nimport io.lettuce.core.SetArgs;\nimport io.lettuce.core.api.sync.RedisCommands;\n\nimport java.time.Duration;\nimport java.util.Optional;\nimport java.util.UUID;\n\n/** Reference solution for ex.lock-ownership (simplified teaching code). */\npublic final class LeaseLock {\n\n    /** Compare-and-delete: only the holder of the token may delete the lock. */\n    private static final String RELEASE = \"\"\"\n            if redis.call('GET', KEYS[1]) == ARGV[1] then\n              return redis.call('DEL', KEYS[1])\n            end\n            return 0\n            \"\"\";\n\n    private final RedisCommands<String, String> redis;\n\n    public LeaseLock(RedisCommands<String, String> redis) {\n        this.redis = redis;\n    }\n\n    public Optional<String> tryAcquire(String key, Duration lease) {\n        String token = UUID.randomUUID().toString();\n        String reply = redis.set(key, token, SetArgs.Builder.nx().px(lease.toMillis()));\n        return \"OK\".equals(reply) ? Optional.of(token) : Optional.empty();\n    }\n\n    public boolean release(String key, String token) {\n        Long deleted = redis.eval(RELEASE, ScriptOutputType.INTEGER, new String[]{key}, token);\n        return deleted != null && deleted == 1L;\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/lockownership/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/lockownership/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "A plain DEL on release: after your lease expired you delete someone else's lock.",
        "zh": "释放时直接 DEL：租约过期后你删掉的是别人的锁。"
      },
      {
        "en": "SETNX then EXPIRE as two commands: a crash between them leaves a lock that never expires.",
        "zh": "SETNX 和 EXPIRE 分两条命令：两者之间崩溃会留下永不过期的锁。"
      },
      {
        "en": "A constant token such as the host name: two threads on one host can release each other's lock.",
        "zh": "使用固定 token（比如主机名）：同一主机上的两个线程可能互相释放对方的锁。"
      },
      {
        "en": "Treating the lease as permanent mutual exclusion and skipping the fence on the protected write.",
        "zh": "把租约当作永久互斥，在被保护的写入上省略栅栏。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='lockownership.**'` runs the tests against your code in `src/main/java/lockownership/`. To check the reference solution: `mvn -Psolutions test -Dtest='lockownership.**'` (code in `solutions/lockownership/`). Needs Docker: Testcontainers starts a throwaway `redis:7` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='lockownership.**'` 会针对你在 `src/main/java/lockownership/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='lockownership.**'`（代码位于 `solutions/lockownership/`）。 需要 Docker：Testcontainers 会启动一个临时的 `redis:7` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/lockownership",
    "relatedTests": [
      "RedisReadCacheIntegrationTests#aLockHasOneOwnerAndOnlyTheOwnerCanReleaseIt",
      "RedisReadCacheIntegrationTests#anExpiredOwnerCannotReleaseTheSuccessorsLock",
      "RedisReadCacheIntegrationTests#anOwnerThatLostItsLeaseCannotPopulateEvenWithAValidRevision",
      "EventDetailCacheIntegrationTests#whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease"
    ]
  },
  {
    "id": "ex.fenced-populate",
    "title": {
      "en": "Version-fenced cache population",
      "zh": "带版本栅栏的缓存回填"
    },
    "lessonId": "m10-version-fence",
    "requirements": {
      "en": "Implement `FencedCache`: `initFence(id, rev)` (SET NX, no TTL); `populate(id, rev, payload, ttl)` as one Lua script that refuses without a fence (`FENCE_MISSING`), refuses a revision older than the fence or than the entry already cached (`REJECTED_STALE`), and otherwise writes the hash `{v, b}` with a TTL and raises the fence when the revision is newer; `invalidate(id, rev)` as one script that raises the fence to max(fence, rev) and deletes the entry only if it is older than rev. This simplifies the idea of the project's `rc-populate.lua` and `rc-invalidate.lua`.",
      "zh": "实现 `FencedCache`：`initFence(id, rev)`（SET NX，无 TTL）；`populate(id, rev, payload, ttl)` 是一个 Lua 脚本：没有栅栏时拒绝（`FENCE_MISSING`），版本比栅栏或已缓存条目旧时拒绝（`REJECTED_STALE`），否则写入带 TTL 的哈希 `{v, b}`，并在版本更新时抬高栅栏；`invalidate(id, rev)` 是一个脚本：把栅栏抬到 max(fence, rev)，只有条目比 rev 旧时才删除。这是项目 `rc-populate.lua` 和 `rc-invalidate.lua` 思路的简化版。"
    },
    "constraints": [
      {
        "en": "Every read-then-write is one Lua script.",
        "zh": "每个先读后写的操作都必须是一个 Lua 脚本。"
      },
      {
        "en": "The fence key never has a TTL; the data key always has one.",
        "zh": "栅栏 key 永远没有 TTL；数据 key 始终有 TTL。"
      },
      {
        "en": "Duplicate and out-of-order invalidations never lower the fence or delete a newer entry.",
        "zh": "重复或乱序的失效（invalidation）绝不能降低栅栏，也不能删除更新的条目。"
      },
      {
        "en": "Nothing is written on any rejection path.",
        "zh": "任何拒绝路径都不能写入。"
      }
    ],
    "example": {
      "en": "Fence 1. A slow reader loads revision 1; the writer commits revision 2 and calls invalidate(2); the reader calls populate(1) → REJECTED_STALE and the cache stays empty; populate(2) → STORED.",
      "zh": "栅栏为 1。慢读者加载了版本 1；写者提交版本 2 并调用 invalidate(2)；读者调用 populate(1) → REJECTED_STALE，缓存保持为空；populate(2) → STORED。"
    },
    "expected": {
      "en": "10 tests in `FencedCacheTest`: missing fence; TTL on the data but not on the fence; initFence never lowers; stale rejection; fence raised by a newer populate; the stale-rebuild race; monotonic invalidations; an older invalidation keeps a newer entry; an invalidation creates a missing fence; the fence still protects after the data expired.",
      "zh": "`FencedCacheTest` 共 10 个测试：栅栏缺失；数据有 TTL 而栅栏没有；initFence 绝不降低栅栏；拒绝旧版本；更新的 populate 抬高栅栏；陈旧重建竞态；单调的失效；旧的失效保留新条目；失效会创建缺失的栅栏；数据过期后栅栏仍能保护。"
    },
    "starter": {
      "lang": "java",
      "code": "package fencedpopulate;\n\nimport io.lettuce.core.ScriptOutputType;\nimport io.lettuce.core.api.sync.RedisCommands;\n\nimport java.time.Duration;\nimport java.util.Map;\nimport java.util.Optional;\n\n/**\n * Exercise ex.fenced-populate: version-fenced cache population in Redis.\n *\n * The race this prevents: a reader loads revision 1 from the database, a writer commits revision 2 and\n * invalidates the cache, then the slow reader writes revision 1 into the cache. Without a fence the\n * stale value stays until its TTL expires.\n *\n * Keys for one item id:\n *   dataKey(id)   HASH { v = revision, b = payload }   with a TTL\n *   fenceKey(id)  STRING highest revision known valid  NO TTL (must outlive the data)\n *\n * Every method that reads-then-writes must be ONE Lua script (atomic in Redis).\n * Lettuce: redis.eval(script, ScriptOutputType.STATUS | INTEGER, new String[]{k1, k2}, a1, a2, ...)\n * Lua: redis.call('GET', k) returns false when the key is missing; convert with tonumber().\n */\npublic final class FencedCache {\n\n    private final RedisCommands<String, String> redis;\n\n    public FencedCache(RedisCommands<String, String> redis) {\n        this.redis = redis;\n    }\n\n    static String dataKey(String id) {\n        return \"fc:data:\" + id;\n    }\n\n    static String fenceKey(String id) {\n        return \"fc:fence:\" + id;\n    }\n\n    /** Sets the fence only if it does not exist yet (SET NX, no TTL). Returns true when it set it. */\n    public boolean initFence(String id, long revision) {\n        // TODO 1: SET fenceKey revision NX  (no expiry)\n        throw new UnsupportedOperationException(\"TODO: implement initFence\");\n    }\n\n    /**\n     * Writes the entry only if revision >= fence AND revision >= the revision already cached.\n     * If revision > fence, raise the fence to revision. Return FENCE_MISSING (and write nothing) without a fence.\n     */\n    public PopulateResult populate(String id, long revision, String payload, Duration ttl) {\n        // TODO 2: one Lua script: GET fence -> missing? -> compare -> HGET v -> compare -> HSET + PEXPIRE -> maybe SET fence\n        //         return a status string and map it to PopulateResult.valueOf(...)\n        throw new UnsupportedOperationException(\"TODO: implement populate\");\n    }\n\n    /**\n     * The database committed {@code revision}: raise the fence to max(fence, revision) (create it if missing)\n     * and delete the entry if it is older than {@code revision}. Duplicate and out-of-order calls must be safe.\n     */\n    public void invalidate(String id, long revision) {\n        // TODO 3: one Lua script; an OLDER invalidation must never lower the fence or delete a NEWER entry\n        throw new UnsupportedOperationException(\"TODO: implement invalidate\");\n    }\n\n    public Optional<Cached> get(String id) {\n        Map<String, String> h = redis.hgetall(dataKey(id));\n        if (h == null || h.isEmpty()) {\n            return Optional.empty();\n        }\n        return Optional.of(new Cached(Long.parseLong(h.get(\"v\")), h.get(\"b\")));\n    }\n\n    public Optional<Long> fence(String id) {\n        return Optional.ofNullable(redis.get(fenceKey(id))).map(Long::parseLong);\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/fencedpopulate/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/fencedpopulate/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "In Lua `redis.call('GET', k)` returns `false` for a missing key; compare numbers with `tonumber()`.",
        "zh": "Lua 中 key 不存在时 `redis.call('GET', k)` 返回 `false`；用 `tonumber()` 比较数字。"
      },
      {
        "en": "Populate order: fence missing? → rev < fence? → rev < cached v? → HSET + PEXPIRE → raise the fence if rev > fence.",
        "zh": "populate 顺序：栅栏缺失？→ rev < fence？→ rev < 已缓存的 v？→ HSET + PEXPIRE → 若 rev > fence 则抬高栅栏。"
      },
      {
        "en": "Invalidate: if the fence is missing or lower, SET it to rev; then delete the hash only when its `v` < rev.",
        "zh": "invalidate：若栅栏缺失或更低，把它 SET 为 rev；然后只有哈希的 `v` < rev 时才删除。"
      },
      {
        "en": "Stretch: Lua numbers are doubles, exact only up to 2^53. The project compares revisions as decimal strings (length first, then lexicographically) to stay exact; try it.",
        "zh": "进阶：Lua 数字是双精度浮点，只在 2^53 以内精确。项目把版本当作十进制字符串比较（先比长度，再按字典序）以保持精确；试着实现。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package fencedpopulate;\n\nimport io.lettuce.core.ScriptOutputType;\nimport io.lettuce.core.SetArgs;\nimport io.lettuce.core.api.sync.RedisCommands;\n\nimport java.time.Duration;\nimport java.util.Map;\nimport java.util.Optional;\n\n/** Reference solution for ex.fenced-populate (simplified teaching code). */\npublic final class FencedCache {\n\n    // KEYS[1] data hash, KEYS[2] fence; ARGV[1] revision, ARGV[2] payload, ARGV[3] ttl ms\n    private static final String POPULATE = \"\"\"\n            local fence = redis.call('GET', KEYS[2])\n            if not fence then\n              return 'FENCE_MISSING'\n            end\n            local rev = tonumber(ARGV[1])\n            if rev < tonumber(fence) then\n              return 'REJECTED_STALE'\n            end\n            local cached = redis.call('HGET', KEYS[1], 'v')\n            if cached and rev < tonumber(cached) then\n              return 'REJECTED_STALE'\n            end\n            redis.call('HSET', KEYS[1], 'v', ARGV[1], 'b', ARGV[2])\n            redis.call('PEXPIRE', KEYS[1], ARGV[3])\n            if rev > tonumber(fence) then\n              redis.call('SET', KEYS[2], ARGV[1])\n            end\n            return 'STORED'\n            \"\"\";\n\n    // KEYS[1] data hash, KEYS[2] fence; ARGV[1] committed revision\n    private static final String INVALIDATE = \"\"\"\n            local rev = tonumber(ARGV[1])\n            local fence = redis.call('GET', KEYS[2])\n            if (not fence) or tonumber(fence) < rev then\n              redis.call('SET', KEYS[2], ARGV[1])\n            end\n            local cached = redis.call('HGET', KEYS[1], 'v')\n            if cached and tonumber(cached) < rev then\n              redis.call('DEL', KEYS[1])\n            end\n            return 1\n            \"\"\";\n\n    private final RedisCommands<String, String> redis;\n\n    public FencedCache(RedisCommands<String, String> redis) {\n        this.redis = redis;\n    }\n\n    static String dataKey(String id) {\n        return \"fc:data:\" + id;\n    }\n\n    static String fenceKey(String id) {\n        return \"fc:fence:\" + id;\n    }\n\n    public boolean initFence(String id, long revision) {\n        return \"OK\".equals(redis.set(fenceKey(id), Long.toString(revision), SetArgs.Builder.nx()));\n    }\n\n    public PopulateResult populate(String id, long revision, String payload, Duration ttl) {\n        String status = redis.eval(POPULATE, ScriptOutputType.STATUS,\n                new String[]{dataKey(id), fenceKey(id)},\n                Long.toString(revision), payload, Long.toString(ttl.toMillis()));\n        return PopulateResult.valueOf(status);\n    }\n\n    public void invalidate(String id, long revision) {\n        redis.eval(INVALIDATE, ScriptOutputType.INTEGER,\n                new String[]{dataKey(id), fenceKey(id)}, Long.toString(revision));\n    }\n\n    public Optional<Cached> get(String id) {\n        Map<String, String> h = redis.hgetall(dataKey(id));\n        if (h == null || h.isEmpty()) {\n            return Optional.empty();\n        }\n        return Optional.of(new Cached(Long.parseLong(h.get(\"v\")), h.get(\"b\")));\n    }\n\n    public Optional<Long> fence(String id) {\n        return Optional.ofNullable(redis.get(fenceKey(id))).map(Long::parseLong);\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/fencedpopulate/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/fencedpopulate/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Giving the fence a TTL: once it expires an old payload can overwrite a newer one.",
        "zh": "给栅栏设置 TTL：一旦过期，旧数据就可能覆盖新数据。"
      },
      {
        "en": "Invalidating with an unconditional `SET fence rev`: a late, older invalidation lowers the fence.",
        "zh": "失效时无条件 `SET fence rev`：迟到的旧失效会降低栅栏。"
      },
      {
        "en": "Deleting the entry on every invalidation, even when the cached entry is newer than the invalidation.",
        "zh": "每次失效都删除条目，即使缓存条目比这次失效更新。"
      },
      {
        "en": "GET fence in Java and HSET in a second call: the race is back between the two calls.",
        "zh": "在 Java 中 GET 栅栏、再用第二次调用 HSET：竞态在两次调用之间重新出现。"
      },
      {
        "en": "Treating FENCE_MISSING as success, which lets any revision in after a fence loss.",
        "zh": "把 FENCE_MISSING 当作成功，导致栅栏丢失后任何版本都能写入。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='fencedpopulate.**'` runs the tests against your code in `src/main/java/fencedpopulate/`. To check the reference solution: `mvn -Psolutions test -Dtest='fencedpopulate.**'` (code in `solutions/fencedpopulate/`). Needs Docker: Testcontainers starts a throwaway `redis:7` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='fencedpopulate.**'` 会针对你在 `src/main/java/fencedpopulate/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='fencedpopulate.**'`（代码位于 `solutions/fencedpopulate/`）。 需要 Docker：Testcontainers 会启动一个临时的 `redis:7` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/fencedpopulate",
    "relatedTests": [
      "RedisReadCacheIntegrationTests#aPopulationOlderThanTheFenceIsRejectedAndWritesNothing",
      "RedisReadCacheIntegrationTests#aNewerPopulationRaisesTheFenceAndAnOlderOneIsThenRejected",
      "RedisReadCacheIntegrationTests#invalidationsAreMonotonicDuplicateAndOutOfOrderSafe",
      "RedisReadCacheIntegrationTests#anOlderInvalidationNeverDeletesANewerEntryButANewerOneDoes",
      "RedisReadCacheIntegrationTests#theFenceSurvivesTheExpiryOfTheDataEntry",
      "EventDetailCacheIntegrationTests#aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine"
    ]
  },
  {
    "id": "ex.transactional-outbox",
    "title": {
      "en": "Transactional outbox with an at-least-once relay",
      "zh": "事务性 Outbox 与至少一次投递的 relay"
    },
    "lessonId": "m13-domain-outbox",
    "requirements": {
      "en": "**Part 1** `RegistrationService`: `confirm` inserts a CONFIRMED registration and a `RegistrationConfirmed` outbox row (aggregate version 1) in one JDBC transaction; `cancel` moves CONFIRMED → CANCELLED with a conditional UPDATE and, only on that real transition, writes `RegistrationCancelled` (version 2) in the same transaction. **Part 2** `OutboxRelay.publishPending`: a polling relay that publishes unpublished rows in `seq` order and marks each row published after its publish; a publish failure stops the batch. In the project there is no polling relay: Debezium reads committed outbox rows from the PostgreSQL WAL and its Outbox Event Router publishes them to Kafka. The delivery guarantee is the same: at-least-once.",
      "zh": "**第 1 部分** `RegistrationService`：`confirm` 在一个 JDBC 事务中插入 CONFIRMED 报名和一条 `RegistrationConfirmed` outbox 记录（聚合版本 1）；`cancel` 用条件 UPDATE 把 CONFIRMED → CANCELLED，只有在真正发生状态转换时，才在同一事务中写入 `RegistrationCancelled`（版本 2）。**第 2 部分** `OutboxRelay.publishPending`：一个轮询 relay，按 `seq` 顺序发布未发布的记录，每条发布后再标记为已发布；发布失败时停止本批次。项目中没有轮询 relay：Debezium 从 PostgreSQL 的 WAL 读取已提交的 outbox 记录，由其 Outbox Event Router 发布到 Kafka。投递保证相同：至少一次（at-least-once）。"
    },
    "constraints": [
      {
        "en": "Never call a broker inside the business transaction.",
        "zh": "绝不在业务事务中调用消息代理（broker）。"
      },
      {
        "en": "Both rows commit or neither: roll back on any exception, including the fault injected between the writes.",
        "zh": "两行要么都提交，要么都不提交：任何异常（包括在两次写入之间注入的故障）都要回滚。"
      },
      {
        "en": "A unique (aggregate_type, aggregate_id, aggregate_version) constraint makes a second event for one transition impossible.",
        "zh": "唯一约束 (aggregate_type, aggregate_id, aggregate_version) 使同一次状态转换不可能产生第二个事件。"
      },
      {
        "en": "Relay: publish first, mark second; stop at the first failure to keep the order.",
        "zh": "Relay：先发布，后标记；遇到第一个失败就停止，以保持顺序。"
      }
    ],
    "example": {
      "en": "confirm(42, alice) → one registration and one outbox row `RegistrationConfirmed@1`. cancel twice → true, false; events: Confirmed@1, Cancelled@2.",
      "zh": "confirm(42, alice) → 一条报名和一条 outbox 记录 `RegistrationConfirmed@1`。cancel 两次 → true、false；事件：Confirmed@1、Cancelled@2。"
    },
    "expected": {
      "en": "A crash between the two inserts leaves both tables empty; a failed cancellation also rolls back its state change; the relay publishes Confirmed(a), Confirmed(b), Cancelled(a) in that order, then nothing; an unconfirmed publish (a lost ack) is retried and the broker sees that event id twice. 7 tests in `TransactionalOutboxTest`.",
      "zh": "两次插入之间崩溃，两张表都为空；取消失败时状态变更也一起回滚；relay 按顺序发布 Confirmed(a)、Confirmed(b)、Cancelled(a)，然后不再发布；未确认的发布（ack 丢失）会被重试，broker 会看到同一个事件 id 两次。`TransactionalOutboxTest` 共 7 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "// ===== RegistrationService.java =====\npackage outbox;\n\nimport outbox.OutboxSupport.Db;\nimport outbox.OutboxSupport.FaultHook;\n\nimport java.sql.Connection;\nimport java.sql.SQLException;\nimport java.util.UUID;\n\n/**\n * Exercise ex.transactional-outbox, part 1: write the state change and its event in ONE transaction.\n *\n * Never publish to a broker from here. The outbox row IS the event; a relay (part 2, or Debezium in the\n * real project) delivers it after the commit. This removes the dual-write problem: either both rows\n * commit or neither does.\n *\n * Outbox row contents: aggregate_type 'Registration', aggregate_id = registration id,\n * type 'RegistrationConfirmed' (version 1) or 'RegistrationCancelled' (version 2), payload = a small JSON\n * string such as {\"registrationId\":\"...\",\"eventId\":42,\"participant\":\"alice\",\"status\":\"CONFIRMED\"}.\n */\npublic final class RegistrationService {\n\n    private final Db db;\n    private final FaultHook hook;\n\n    public RegistrationService(Db db, FaultHook hook) {\n        this.db = db;\n        this.hook = hook;\n    }\n\n    /** Inserts a CONFIRMED registration and its RegistrationConfirmed event atomically. */\n    public UUID confirm(long eventId, String participant) throws SQLException {\n        // TODO 1: open a connection, setAutoCommit(false)\n        // TODO 2: INSERT INTO ob_registrations ...; then hook.afterStateChange(); then INSERT INTO ob_outbox ...\n        // TODO 3: commit; on ANY exception rollback and rethrow; always close the connection\n        throw new UnsupportedOperationException(\"TODO: implement confirm\");\n    }\n\n    /**\n     * Cancels a CONFIRMED registration and writes RegistrationCancelled (version 2) in the same transaction.\n     * Returns false, writing nothing, if the registration is not currently CONFIRMED.\n     */\n    public boolean cancel(UUID registrationId) throws SQLException {\n        // TODO 4: conditional UPDATE ... WHERE id = ? AND status = 'CONFIRMED'; only when it changed 1 row,\n        //         hook.afterStateChange() and insert the outbox row; commit / rollback as above\n        throw new UnsupportedOperationException(\"TODO: implement cancel\");\n    }\n}\n\n// ===== OutboxRelay.java =====\npackage outbox;\n\nimport outbox.OutboxSupport.Db;\nimport outbox.OutboxSupport.OutboxMessage;\nimport outbox.OutboxSupport.Publisher;\n\nimport java.sql.SQLException;\n\n/**\n * Exercise ex.transactional-outbox, part 2: a simple POLLING relay (teaching version).\n *\n * The real project does not poll: Debezium reads committed outbox rows from the PostgreSQL WAL and its\n * Outbox Event Router publishes them to Kafka. A polling relay has the same delivery guarantee, which is\n * what this part teaches: AT-LEAST-ONCE.\n *\n * publishPending(limit):\n *  - select unpublished rows (published_at IS NULL) ordered by seq, at most limit;\n *  - for each: publisher.publish(message) FIRST, then mark it published (published_at = now());\n *  - if publish throws, stop the batch (do not skip ahead: that would reorder events) and return the\n *    number published so far. The failed row stays unpublished and is retried by the next call.\n */\npublic final class OutboxRelay {\n\n    private final Db db;\n    private final Publisher publisher;\n\n    public OutboxRelay(Db db, Publisher publisher) {\n        this.db = db;\n        this.publisher = publisher;\n    }\n\n    public int publishPending(int limit) throws SQLException {\n        // TODO 5: implement the loop described above. Why is \"mark first, then publish\" wrong?\n        throw new UnsupportedOperationException(\"TODO: implement publishPending\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/outbox/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/outbox/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`try (Connection c = db.open()) { c.setAutoCommit(false); try { ...; c.commit(); } catch (SQLException | RuntimeException e) { c.rollback(); throw e; } }`.",
        "zh": "`try (Connection c = db.open()) { c.setAutoCommit(false); try { ...; c.commit(); } catch (SQLException | RuntimeException e) { c.rollback(); throw e; } }`。"
      },
      {
        "en": "Call `hook.afterStateChange()` between the two writes; the tests use it to simulate a crash.",
        "zh": "在两次写入之间调用 `hook.afterStateChange()`；测试用它模拟崩溃。"
      },
      {
        "en": "For cancel, check the UPDATE's row count: 0 means no transition, so roll back and return false without an event.",
        "zh": "cancel 时检查 UPDATE 的行数：0 表示没有状态转换，回滚并返回 false，不写事件。"
      },
      {
        "en": "Relay: `SELECT ... WHERE published_at IS NULL ORDER BY seq LIMIT ?`, then for each row publish, then `UPDATE ... SET published_at = now() WHERE id = ?`.",
        "zh": "Relay：`SELECT ... WHERE published_at IS NULL ORDER BY seq LIMIT ?`，然后对每一行先发布，再 `UPDATE ... SET published_at = now() WHERE id = ?`。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "// ===== RegistrationService.java =====\npackage outbox;\n\nimport outbox.OutboxSupport.Db;\nimport outbox.OutboxSupport.FaultHook;\n\nimport java.sql.Connection;\nimport java.sql.PreparedStatement;\nimport java.sql.SQLException;\nimport java.util.UUID;\n\n/** Reference solution for ex.transactional-outbox, part 1 (simplified teaching code). */\npublic final class RegistrationService {\n\n    private final Db db;\n    private final FaultHook hook;\n\n    public RegistrationService(Db db, FaultHook hook) {\n        this.db = db;\n        this.hook = hook;\n    }\n\n    public UUID confirm(long eventId, String participant) throws SQLException {\n        UUID registrationId = UUID.randomUUID();\n        try (Connection c = db.open()) {\n            c.setAutoCommit(false);\n            try {\n                try (PreparedStatement ps = c.prepareStatement(\n                        \"INSERT INTO ob_registrations (id, event_id, participant, status) VALUES (?, ?, ?, 'CONFIRMED')\")) {\n                    ps.setObject(1, registrationId);\n                    ps.setLong(2, eventId);\n                    ps.setString(3, participant);\n                    ps.executeUpdate();\n                }\n                hook.afterStateChange();\n                insertEvent(c, registrationId, \"RegistrationConfirmed\", 1,\n                        payload(registrationId, eventId, participant, \"CONFIRMED\"));\n                c.commit();\n                return registrationId;\n            } catch (SQLException | RuntimeException e) {\n                c.rollback();\n                throw e;\n            }\n        }\n    }\n\n    public boolean cancel(UUID registrationId) throws SQLException {\n        try (Connection c = db.open()) {\n            c.setAutoCommit(false);\n            try {\n                int changed;\n                try (PreparedStatement ps = c.prepareStatement(\n                        \"UPDATE ob_registrations SET status = 'CANCELLED' WHERE id = ? AND status = 'CONFIRMED'\")) {\n                    ps.setObject(1, registrationId);\n                    changed = ps.executeUpdate();\n                }\n                if (changed == 0) {\n                    c.rollback();\n                    return false;                          // not a real transition: no event\n                }\n                hook.afterStateChange();\n                insertEvent(c, registrationId, \"RegistrationCancelled\", 2,\n                        \"{\\\"registrationId\\\":\\\"\" + registrationId + \"\\\",\\\"status\\\":\\\"CANCELLED\\\"}\");\n                c.commit();\n                return true;\n            } catch (SQLException | RuntimeException e) {\n                c.rollback();\n                throw e;\n            }\n        }\n    }\n\n    private static void insertEvent(Connection c, UUID aggregateId, String type, long version, String payload)\n            throws SQLException {\n        try (PreparedStatement ps = c.prepareStatement(\"\"\"\n                INSERT INTO ob_outbox (id, aggregate_type, aggregate_id, type, payload, aggregate_version)\n                VALUES (?, 'Registration', ?, ?, ?, ?)\"\"\")) {\n            ps.setObject(1, UUID.randomUUID());\n            ps.setString(2, aggregateId.toString());\n            ps.setString(3, type);\n            ps.setString(4, payload);\n            ps.setLong(5, version);\n            ps.executeUpdate();\n        }\n    }\n\n    private static String payload(UUID id, long eventId, String participant, String status) {\n        // Teaching shortcut: real code would use a JSON library and escape the values.\n        return \"{\\\"registrationId\\\":\\\"\" + id + \"\\\",\\\"eventId\\\":\" + eventId\n                + \",\\\"participant\\\":\\\"\" + participant + \"\\\",\\\"status\\\":\\\"\" + status + \"\\\"}\";\n    }\n}\n\n// ===== OutboxRelay.java =====\npackage outbox;\n\nimport outbox.OutboxSupport.Db;\nimport outbox.OutboxSupport.OutboxMessage;\nimport outbox.OutboxSupport.Publisher;\n\nimport java.sql.Connection;\nimport java.sql.PreparedStatement;\nimport java.sql.ResultSet;\nimport java.sql.SQLException;\nimport java.util.ArrayList;\nimport java.util.List;\nimport java.util.UUID;\n\n/** Reference solution for ex.transactional-outbox, part 2 (simplified teaching code). */\npublic final class OutboxRelay {\n\n    private final Db db;\n    private final Publisher publisher;\n\n    public OutboxRelay(Db db, Publisher publisher) {\n        this.db = db;\n        this.publisher = publisher;\n    }\n\n    public int publishPending(int limit) throws SQLException {\n        try (Connection c = db.open()) {\n            List<OutboxMessage> batch = new ArrayList<>();\n            try (PreparedStatement ps = c.prepareStatement(\"\"\"\n                    SELECT id, aggregate_id, type, aggregate_version, payload\n                      FROM ob_outbox\n                     WHERE published_at IS NULL\n                     ORDER BY seq\n                     LIMIT ?\"\"\")) {\n                ps.setInt(1, limit);\n                try (ResultSet rs = ps.executeQuery()) {\n                    while (rs.next()) {\n                        batch.add(new OutboxMessage(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3),\n                                rs.getLong(4), rs.getString(5)));\n                    }\n                }\n            }\n            int published = 0;\n            for (OutboxMessage m : batch) {\n                try {\n                    publisher.publish(m);                 // 1. publish first...\n                } catch (RuntimeException notConfirmed) {\n                    break;                                // keep order: retry this row next time\n                }\n                try (PreparedStatement mark = c.prepareStatement(\n                        \"UPDATE ob_outbox SET published_at = now() WHERE id = ?\")) {\n                    mark.setObject(1, m.id());            // 2. ...then mark. A crash in between = republish.\n                    mark.executeUpdate();\n                }\n                published++;\n            }\n            return published;\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/outbox/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/outbox/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Publishing to Kafka inside the transaction (or right after commit) instead of writing an outbox row: the classic dual write.",
        "zh": "在事务中（或刚提交后）直接发布到 Kafka，而不是写 outbox 记录：典型的双写（dual write）问题。"
      },
      {
        "en": "Writing the event even when the cancel UPDATE changed 0 rows, producing events for non-transitions.",
        "zh": "取消的 UPDATE 修改了 0 行却仍写事件，为没有发生的状态转换生成事件。"
      },
      {
        "en": "Marking a row published before publishing it: a crash in between loses the event forever.",
        "zh": "发布之前就标记为已发布：两者之间崩溃会永久丢失事件。"
      },
      {
        "en": "Skipping a failed row and publishing later ones, which reorders one aggregate's events.",
        "zh": "跳过失败的记录继续发布后面的，打乱同一聚合的事件顺序。"
      },
      {
        "en": "Generating a new event id on each retry, so consumers cannot deduplicate.",
        "zh": "每次重试都生成新的事件 id，导致消费者无法去重。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='outbox.**'` runs the tests against your code in `src/main/java/outbox/`. To check the reference solution: `mvn -Psolutions test -Dtest='outbox.**'` (code in `solutions/outbox/`). Needs Docker: Testcontainers starts a throwaway `postgres:17-alpine` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='outbox.**'` 会针对你在 `src/main/java/outbox/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='outbox.**'`（代码位于 `solutions/outbox/`）。 需要 Docker：Testcontainers 会启动一个临时的 `postgres:17-alpine` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/outbox",
    "relatedTests": [
      "DomainOutboxIntegrationTests#aConfirmedRegistrationWritesExactlyOneRegistrationConfirmedRowAtomically",
      "DomainOutboxIntegrationTests#theRollbackBranchWritesNothing",
      "DomainOutboxIntegrationTests#aCancellationWritesRegistrationCancelledWithVersionTwoOnlyOnARealTransition",
      "DomainOutboxIntegrationTests#aRedeliveredWorkItemYieldsNoSecondLogicalEvent",
      "DomainOutboxIntegrationTests#aFailedSeatReleaseRollsBackTheCancellationAndItsEvent"
    ]
  },
  {
    "id": "ex.transactional-inbox",
    "title": {
      "en": "Transactional inbox: an idempotent, order-tolerant consumer",
      "zh": "事务性 Inbox：幂等且容忍乱序的消费者"
    },
    "lessonId": "m13-inbox-idempotent-consumer",
    "requirements": {
      "en": "Implement `InboxProcessor.handle(event)` in one transaction: `INSERT INTO ib_inbox (consumer, event_id) ... ON CONFLICT DO NOTHING` (0 rows → `DUPLICATE`); upsert the projection only with a strictly newer version (0 rows → `STALE`: commit the inbox row, write no intent); insert one notification intent; commit (`APPLIED`). Any exception rolls everything back. This simplifies the project's notification-service inbox: a primary key on `inbox_events (consumer, event_id)`, a version-guarded `registration_projection`, and a unique `source_event_id` on `notification_intents`.",
      "zh": "在一个事务中实现 `InboxProcessor.handle(event)`：`INSERT INTO ib_inbox (consumer, event_id) ... ON CONFLICT DO NOTHING`（0 行 → `DUPLICATE`）；只有版本严格更新时才 upsert 投影（projection）（0 行 → `STALE`：提交 inbox 记录，不写 intent）；插入一条通知意图（intent）；提交（`APPLIED`）。任何异常都回滚全部操作。这是项目 notification-service 中 inbox 的简化版：`inbox_events (consumer, event_id)` 上的主键、带版本保护的 `registration_projection`，以及 `notification_intents` 上唯一的 `source_event_id`。"
    },
    "constraints": [
      {
        "en": "The inbox table's primary key is the idempotency guarantee; no in-memory set of seen ids.",
        "zh": "inbox 表的主键就是幂等保证；不要在内存中维护已见 id 的集合。"
      },
      {
        "en": "The inbox row, the projection change and the intent commit together or not at all.",
        "zh": "inbox 记录、投影变更和 intent 要么一起提交，要么都不提交。"
      },
      {
        "en": "An older version never overwrites newer state.",
        "zh": "旧版本绝不能覆盖新状态。"
      }
    ],
    "example": {
      "en": "Deliver Confirmed@1 → APPLIED; deliver it again → DUPLICATE. Deliver Cancelled@2 then Confirmed@1 → APPLIED, STALE; the projection stays CANCELLED@2; delivering Confirmed@1 once more → DUPLICATE.",
      "zh": "投递 Confirmed@1 → APPLIED；再次投递 → DUPLICATE。先投递 Cancelled@2 再投递 Confirmed@1 → APPLIED、STALE；投影保持 CANCELLED@2；再投递一次 Confirmed@1 → DUPLICATE。"
    },
    "expected": {
      "en": "30 concurrent deliveries of one event id: 1 APPLIED, 29 DUPLICATE, 1 intent. A crash before commit leaves no inbox row, no projection and no intent, and the redelivery applies. 6 tests in `TransactionalInboxTest`.",
      "zh": "同一事件 id 30 个并发投递：1 个 APPLIED、29 个 DUPLICATE、1 条 intent。提交前崩溃时没有 inbox 记录、没有投影、没有 intent，重新投递后成功应用。`TransactionalInboxTest` 共 6 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "package inbox;\n\nimport inbox.InboxSupport.Db;\nimport inbox.InboxSupport.FaultHook;\nimport inbox.InboxSupport.HandleResult;\nimport inbox.InboxSupport.RegistrationEvent;\n\nimport java.sql.SQLException;\n\n/**\n * Exercise ex.transactional-inbox: an idempotent, order-tolerant consumer.\n *\n * In ONE transaction:\n *  1. INSERT INTO ib_inbox (consumer, event_id) ... ON CONFLICT DO NOTHING\n *     0 rows inserted -> this event id was already processed -> DUPLICATE (nothing else runs).\n *  2. Upsert ib_projection, but only when the incoming version is NEWER than the stored one\n *     (INSERT ... ON CONFLICT (registration_id) DO UPDATE SET ... WHERE ib_projection.version < EXCLUDED.version).\n *     0 rows -> STALE: commit (keep the inbox row) and write no intent.\n *  3. INSERT INTO ib_intents (source_event_id, kind) VALUES (event id, 'NOTIFY_' + status).\n *  4. hook.beforeCommit(); then COMMIT -> APPLIED.\n * Any exception: ROLLBACK (so the inbox row disappears too and a redelivery is processed again) and rethrow.\n *\n * Do not keep a Set of seen ids in memory: it is lost on restart and not shared between instances.\n * The PRIMARY KEY of ib_inbox is the guarantee.\n */\npublic final class InboxProcessor {\n\n    private final Db db;\n    private final String consumer;\n    private final FaultHook hook;\n\n    public InboxProcessor(Db db, String consumer, FaultHook hook) {\n        this.db = db;\n        this.consumer = consumer;\n        this.hook = hook;\n    }\n\n    public HandleResult handle(RegistrationEvent event) throws SQLException {\n        // TODO: implement steps 1-4 with setAutoCommit(false), commit and rollback.\n        throw new UnsupportedOperationException(\"TODO: implement handle\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/inbox/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/inbox/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`executeUpdate()` of `INSERT ... ON CONFLICT DO NOTHING` returns 0 when the row already existed.",
        "zh": "`INSERT ... ON CONFLICT DO NOTHING` 的 `executeUpdate()` 在记录已存在时返回 0。"
      },
      {
        "en": "Concurrent identical inserts: the second waits for the first transaction, then gets 0 if it committed (or inserts if it rolled back).",
        "zh": "并发插入相同记录：第二个会等待第一个事务；若第一个提交则得到 0（若回滚则插入成功）。"
      },
      {
        "en": "Version guard: `ON CONFLICT (registration_id) DO UPDATE SET ... WHERE ib_projection.version < EXCLUDED.version`; a skipped update returns 0.",
        "zh": "版本保护：`ON CONFLICT (registration_id) DO UPDATE SET ... WHERE ib_projection.version < EXCLUDED.version`；被跳过的更新返回 0。"
      },
      {
        "en": "Call `hook.beforeCommit()` right before each commit, including on the STALE path.",
        "zh": "在每次提交之前调用 `hook.beforeCommit()`，包括 STALE 分支。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package inbox;\n\nimport inbox.InboxSupport.Db;\nimport inbox.InboxSupport.FaultHook;\nimport inbox.InboxSupport.HandleResult;\nimport inbox.InboxSupport.RegistrationEvent;\n\nimport java.sql.Connection;\nimport java.sql.PreparedStatement;\nimport java.sql.SQLException;\n\n/** Reference solution for ex.transactional-inbox (simplified teaching code). */\npublic final class InboxProcessor {\n\n    private final Db db;\n    private final String consumer;\n    private final FaultHook hook;\n\n    public InboxProcessor(Db db, String consumer, FaultHook hook) {\n        this.db = db;\n        this.consumer = consumer;\n        this.hook = hook;\n    }\n\n    public HandleResult handle(RegistrationEvent event) throws SQLException {\n        try (Connection c = db.open()) {\n            c.setAutoCommit(false);\n            try {\n                // 1. Claim the event id. A concurrent duplicate blocks here until the first commits, then gets 0.\n                try (PreparedStatement ps = c.prepareStatement(\n                        \"INSERT INTO ib_inbox (consumer, event_id) VALUES (?, ?) ON CONFLICT DO NOTHING\")) {\n                    ps.setString(1, consumer);\n                    ps.setObject(2, event.eventId());\n                    if (ps.executeUpdate() == 0) {\n                        c.rollback();\n                        return HandleResult.DUPLICATE;\n                    }\n                }\n                // 2. Advance the projection only with a strictly newer version.\n                int advanced;\n                try (PreparedStatement ps = c.prepareStatement(\"\"\"\n                        INSERT INTO ib_projection (registration_id, status, version) VALUES (?, ?, ?)\n                        ON CONFLICT (registration_id) DO UPDATE\n                           SET status = EXCLUDED.status, version = EXCLUDED.version\n                         WHERE ib_projection.version < EXCLUDED.version\"\"\")) {\n                    ps.setObject(1, event.registrationId());\n                    ps.setString(2, event.status());\n                    ps.setLong(3, event.version());\n                    advanced = ps.executeUpdate();\n                }\n                if (advanced == 0) {\n                    hook.beforeCommit();\n                    c.commit();                       // keep the inbox row: this event is consumed\n                    return HandleResult.STALE;\n                }\n                // 3. The business effect, idempotent per source event as a second line of defence.\n                try (PreparedStatement ps = c.prepareStatement(\n                        \"INSERT INTO ib_intents (source_event_id, kind) VALUES (?, ?)\")) {\n                    ps.setObject(1, event.eventId());\n                    ps.setString(2, \"NOTIFY_\" + event.status());\n                    ps.executeUpdate();\n                }\n                hook.beforeCommit();\n                c.commit();\n                return HandleResult.APPLIED;\n            } catch (SQLException | RuntimeException e) {\n                c.rollback();\n                throw e;\n            }\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/inbox/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/inbox/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "`SELECT 1 FROM inbox` before inserting: two concurrent deliveries both see nothing.",
        "zh": "插入前先 `SELECT 1 FROM inbox`：两个并发投递都看不到记录。"
      },
      {
        "en": "Writing the inbox row in its own transaction first: a crash afterwards marks the event processed although its effect never happened.",
        "zh": "先在单独的事务中写 inbox 记录：之后崩溃会把事件标记为已处理，而效果从未发生。"
      },
      {
        "en": "Rolling back on STALE: the stale event is then reprocessed forever instead of being recorded.",
        "zh": "STALE 时回滚：过期事件不会被记录，而是被无限次重新处理。"
      },
      {
        "en": "`>=` in the version guard, which re-applies the same version.",
        "zh": "版本保护中使用 `>=`，会重复应用同一版本。"
      },
      {
        "en": "Keeping seen ids in a HashMap: lost on restart and not shared between instances.",
        "zh": "用 HashMap 保存已见 id：重启即丢失，且实例之间不共享。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='inbox.**'` runs the tests against your code in `src/main/java/inbox/`. To check the reference solution: `mvn -Psolutions test -Dtest='inbox.**'` (code in `solutions/inbox/`). Needs Docker: Testcontainers starts a throwaway `postgres:17-alpine` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='inbox.**'` 会针对你在 `src/main/java/inbox/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='inbox.**'`（代码位于 `solutions/inbox/`）。 需要 Docker：Testcontainers 会启动一个临时的 `postgres:17-alpine` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/inbox",
    "relatedTests": [
      "InboxEventProcessorTest#oneEventWritesInboxProjectionAndIntentInOneTransaction",
      "InboxEventProcessorTest#aFailureAfterTheStatementsRollsEverythingBack",
      "InboxEventProcessorTest#theSameEventIdTwiceIsOneEffect",
      "InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect",
      "InboxEventProcessorTest#anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater"
    ]
  },
  {
    "id": "ex.kafka-consumer",
    "title": {
      "en": "An at-least-once Kafka consumer with manual commits",
      "zh": "手动提交 offset 的至少一次 Kafka 消费者"
    },
    "lessonId": "m11-delivery-semantics",
    "requirements": {
      "en": "Complete `AtLeastOnceWorker`. In `consumerProperties`, turn auto-commit off and start a new group at `earliest`. In `pollOnce`, process each partition's records in order, remember `offset + 1` for each success, and on a failure `seek` that partition back to the failed record and stop it for this poll; then call `beforeCommit.run()` and `commitSync` the remembered offsets. The handler deduplicates (the given `EffectLog` stands in for the project's PostgreSQL inbox). The project's notification-service follows the same rule, committing the offset only after the database transaction; it uses Spring Kafka, while this exercise uses plain kafka-clients so the mechanism is visible.",
      "zh": "完成 `AtLeastOnceWorker`。在 `consumerProperties` 中关闭自动提交（auto-commit），并让新的消费组从 `earliest` 开始。在 `pollOnce` 中按顺序处理每个分区的记录，每成功一条就记下 `offset + 1`；失败时把该分区 `seek` 回失败的记录，并在本次 poll 中停止处理该分区；然后调用 `beforeCommit.run()` 并 `commitSync` 记下的 offset。handler 负责去重（给定的 `EffectLog` 代替项目中的 PostgreSQL inbox）。项目的 notification-service 遵循同样的规则，只在数据库事务之后提交 offset；它使用 Spring Kafka，而本练习使用原生 kafka-clients，让机制清晰可见。"
    },
    "constraints": [
      {
        "en": "`enable.auto.commit=false`.",
        "zh": "`enable.auto.commit=false`。"
      },
      {
        "en": "Commit only the offsets of records processed successfully; the committed offset is the next one to read.",
        "zh": "只提交处理成功的记录的 offset；提交的 offset 是下一条要读的位置。"
      },
      {
        "en": "Never skip a failed record; keep per-partition order.",
        "zh": "绝不跳过失败的记录；保持分区内顺序。"
      },
      {
        "en": "Expect duplicates after a crash; do not try to prevent them in the consumer loop.",
        "zh": "崩溃后出现重复是预期的；不要试图在消费循环中阻止它们。"
      }
    ],
    "example": {
      "en": "Values v0..v5 with one key (one partition); the handler fails once on v2. The first poll commits through v1 and seeks back to v2; the next poll processes v2..v5. Successful order: v0, v1, v2, v3, v4, v5.",
      "zh": "值 v0..v5 使用同一个 key（同一分区）；handler 在 v2 上失败一次。第一次 poll 提交到 v1，并 seek 回 v2；下一次 poll 处理 v2..v5。成功的顺序：v0、v1、v2、v3、v4、v5。"
    },
    "expected": {
      "en": "10 records → 10 effects, 0 duplicates, committed offsets summing to 10. A crash in `beforeCommit` → nothing committed; a restarted consumer in the same group receives the records again, the effect log keeps 10 distinct effects and counts exactly as many duplicates as were processed before the crash. 4 tests in `AtLeastOnceWorkerTest` (Kafka through Testcontainers, a single broker).",
      "zh": "10 条记录 → 10 个效果、0 个重复，提交的 offset 之和为 10。在 `beforeCommit` 中崩溃 → 没有任何提交；同组重启的消费者会再次收到这些记录，效果日志保持 10 个不同的效果，重复计数恰好等于崩溃前处理的条数。`AtLeastOnceWorkerTest` 共 4 个测试（通过 Testcontainers 运行单个 Kafka broker）。"
    },
    "starter": {
      "lang": "java",
      "code": "package kafkaconsumer;\n\nimport org.apache.kafka.clients.consumer.Consumer;\nimport org.apache.kafka.clients.consumer.ConsumerConfig;\nimport org.apache.kafka.clients.consumer.ConsumerRecord;\nimport org.apache.kafka.clients.consumer.ConsumerRecords;\nimport org.apache.kafka.clients.consumer.OffsetAndMetadata;\nimport org.apache.kafka.common.TopicPartition;\nimport org.apache.kafka.common.serialization.StringDeserializer;\n\nimport java.time.Duration;\nimport java.util.HashMap;\nimport java.util.List;\nimport java.util.Map;\nimport java.util.Properties;\n\n/**\n * Exercise ex.kafka-consumer: an at-least-once Kafka consumer with manual offset commits.\n *\n * Rules:\n *  - Auto-commit is OFF. An offset is committed only AFTER its record was processed successfully.\n *    (Committed offset = the NEXT offset to read = record.offset() + 1.)\n *  - Records of one partition are processed in order. If a record fails, stop that partition for this\n *    poll, seek back to the failed record's offset so the next poll redelivers it, and do not commit\n *    past it. Other partitions continue.\n *  - Call beforeCommit.run() immediately before commitSync, and only when there is something to commit.\n *    (Tests use it to simulate a crash after processing but before the commit.)\n *  - Duplicates are expected after a crash; the handler is responsible for idempotency.\n */\npublic final class AtLeastOnceWorker implements AutoCloseable {\n\n    private final Consumer<String, String> consumer;\n    private final RecordHandler handler;\n    private final Runnable beforeCommit;\n\n    public AtLeastOnceWorker(Consumer<String, String> consumer, String topic, RecordHandler handler,\n                             Runnable beforeCommit) {\n        this.consumer = consumer;\n        this.handler = handler;\n        this.beforeCommit = beforeCommit;\n        consumer.subscribe(List.of(topic));\n    }\n\n    /** Consumer configuration for this worker. */\n    public static Properties consumerProperties(String bootstrapServers, String groupId) {\n        Properties p = new Properties();\n        p.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);\n        p.put(ConsumerConfig.GROUP_ID_CONFIG, groupId);\n        p.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());\n        p.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());\n        // TODO 1: turn auto-commit off (ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG)\n        // TODO 2: a brand-new group should start from the beginning (ConsumerConfig.AUTO_OFFSET_RESET_CONFIG)\n        return p;\n    }\n\n    /**\n     * Polls once, processes what arrived, commits the offsets of the records processed successfully.\n     *\n     * @return the number of records processed successfully in this call\n     */\n    public int pollOnce(Duration timeout) {\n        // TODO 3: ConsumerRecords<String, String> records = consumer.poll(timeout);\n        // TODO 4: for each partition (records.partitions()) and each record (records.records(tp)) in order:\n        //         handle; remember tp -> new OffsetAndMetadata(offset + 1); on exception seek(tp, offset) and break\n        // TODO 5: if anything to commit: beforeCommit.run(); consumer.commitSync(offsets);\n        throw new UnsupportedOperationException(\"TODO: implement pollOnce\");\n    }\n\n    @Override\n    public void close() {\n        consumer.close();\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/kafkaconsumer/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/kafkaconsumer/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`records.partitions()` and `records.records(tp)` give per-partition batches in offset order.",
        "zh": "`records.partitions()` 和 `records.records(tp)` 按 offset 顺序给出每个分区的批次。"
      },
      {
        "en": "`Map<TopicPartition, OffsetAndMetadata>`: put `new OffsetAndMetadata(r.offset() + 1)` after each success.",
        "zh": "`Map<TopicPartition, OffsetAndMetadata>`：每成功一条就放入 `new OffsetAndMetadata(r.offset() + 1)`。"
      },
      {
        "en": "After a failure, `consumer.seek(tp, r.offset())` makes the next poll return that record again.",
        "zh": "失败后，`consumer.seek(tp, r.offset())` 让下一次 poll 再次返回这条记录。"
      },
      {
        "en": "Call the hook only when the map is non-empty, then `commitSync(map)`.",
        "zh": "只有 map 非空时才调用 hook，然后 `commitSync(map)`。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "package kafkaconsumer;\n\nimport org.apache.kafka.clients.consumer.Consumer;\nimport org.apache.kafka.clients.consumer.ConsumerConfig;\nimport org.apache.kafka.clients.consumer.ConsumerRecord;\nimport org.apache.kafka.clients.consumer.ConsumerRecords;\nimport org.apache.kafka.clients.consumer.OffsetAndMetadata;\nimport org.apache.kafka.common.TopicPartition;\nimport org.apache.kafka.common.serialization.StringDeserializer;\n\nimport java.time.Duration;\nimport java.util.HashMap;\nimport java.util.List;\nimport java.util.Map;\nimport java.util.Properties;\n\n/** Reference solution for ex.kafka-consumer (simplified teaching code). */\npublic final class AtLeastOnceWorker implements AutoCloseable {\n\n    private final Consumer<String, String> consumer;\n    private final RecordHandler handler;\n    private final Runnable beforeCommit;\n\n    public AtLeastOnceWorker(Consumer<String, String> consumer, String topic, RecordHandler handler,\n                             Runnable beforeCommit) {\n        this.consumer = consumer;\n        this.handler = handler;\n        this.beforeCommit = beforeCommit;\n        consumer.subscribe(List.of(topic));\n    }\n\n    public static Properties consumerProperties(String bootstrapServers, String groupId) {\n        Properties p = new Properties();\n        p.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);\n        p.put(ConsumerConfig.GROUP_ID_CONFIG, groupId);\n        p.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());\n        p.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());\n        p.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, \"false\");\n        p.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, \"earliest\");\n        return p;\n    }\n\n    public int pollOnce(Duration timeout) {\n        ConsumerRecords<String, String> records = consumer.poll(timeout);\n        Map<TopicPartition, OffsetAndMetadata> toCommit = new HashMap<>();\n        int processed = 0;\n        for (TopicPartition tp : records.partitions()) {\n            for (ConsumerRecord<String, String> r : records.records(tp)) {\n                try {\n                    handler.handle(r);\n                } catch (RuntimeException failed) {\n                    consumer.seek(tp, r.offset());   // redeliver this record on the next poll\n                    break;                           // keep per-partition order: do not skip ahead\n                }\n                toCommit.put(tp, new OffsetAndMetadata(r.offset() + 1));\n                processed++;\n            }\n        }\n        if (!toCommit.isEmpty()) {\n            beforeCommit.run();\n            consumer.commitSync(toCommit);           // commit AFTER the work: at-least-once\n        }\n        return processed;\n    }\n\n    @Override\n    public void close() {\n        consumer.close();\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/kafkaconsumer/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/kafkaconsumer/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Leaving auto-commit on: offsets can be committed before the work is done, so a crash loses records.",
        "zh": "保留自动提交：offset 可能在处理完成前就被提交，崩溃会丢失记录。"
      },
      {
        "en": "Committing `r.offset()` instead of `r.offset() + 1`, re-reading the last record after every restart.",
        "zh": "提交 `r.offset()` 而不是 `r.offset() + 1`，每次重启都会重读最后一条。"
      },
      {
        "en": "Catching the failure and continuing with later records of the same partition, then committing past the failed one.",
        "zh": "捕获失败后继续处理同一分区的后续记录，然后提交越过了失败的记录。"
      },
      {
        "en": "Committing before processing (at-most-once).",
        "zh": "处理前就提交（至多一次，at-most-once）。"
      },
      {
        "en": "Assuming a crash cannot cause duplicates; the idempotent handler is what makes the effect happen once.",
        "zh": "以为崩溃不会造成重复；正是幂等的 handler 让效果只发生一次。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='kafkaconsumer.**'` runs the tests against your code in `src/main/java/kafkaconsumer/`. To check the reference solution: `mvn -Psolutions test -Dtest='kafkaconsumer.**'` (code in `solutions/kafkaconsumer/`). Needs Docker: Testcontainers starts a throwaway `apache/kafka:4.2.2` container; without Docker the test class is **skipped**, not passed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='kafkaconsumer.**'` 会针对你在 `src/main/java/kafkaconsumer/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='kafkaconsumer.**'`（代码位于 `solutions/kafkaconsumer/`）。 需要 Docker：Testcontainers 会启动一个临时的 `apache/kafka:4.2.2` 容器；没有 Docker 时该测试类会被**跳过（skipped）**，而不是算作通过。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/kafkaconsumer",
    "relatedTests": [
      "KafkaConsumerIntegrationTest#theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt",
      "KafkaConsumerIntegrationTest#tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates",
      "KafkaConsumerIntegrationTest#aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce",
      "KafkaConsumerIntegrationTest#transientErrorsAreRetriedUntilTheRecordSucceeds",
      "KafkaConsumerIntegrationTest#eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion"
    ]
  },
  {
    "id": "ex.deterministic-concurrency-test",
    "title": {
      "en": "Write a deterministic concurrency test",
      "zh": "编写确定性的并发测试"
    },
    "lessonId": "m14-concurrency-tests",
    "requirements": {
      "en": "**Part 1** `ConcurrentRunner.runTogether(threads, task, timeout)`: run a task on N distinct threads released together by a start gate, return all results, report a task failure as `TaskFailed` with its cause, throw `TimeoutException` instead of hanging, and always shut the threads down. **Part 2** `LostUpdateScenario.run(seats)`: using the store's pause hook and latches, force thread A to pause after reading the seat count until thread B has completed its whole reservation, on every run. The broken `CheckThenActSeats` must oversell (2 holders for 1 seat) every time; `CasSeats` must not. The project's concurrency tests rely on the same tools: start gates, thread pools, bounded waits, and hooks or real pauses to force a specific interleaving.",
      "zh": "**第 1 部分** `ConcurrentRunner.runTogether(threads, task, timeout)`：在 N 个不同的线程上运行任务，用起跑闸门（start gate）同时放行，返回全部结果；任务失败时抛出带原因的 `TaskFailed`；超时抛出 `TimeoutException` 而不是卡住；始终关闭线程。**第 2 部分** `LostUpdateScenario.run(seats)`：利用存储的暂停钩子（pause hook）和 latch，强制线程 A 在读取座位数后暂停，直到线程 B 完成整个预留，每次运行都如此。有缺陷的 `CheckThenActSeats` 必须每次都超卖（1 个座位 2 个持有者）；`CasSeats` 则不能。项目的并发测试依赖同样的工具：起跑闸门、线程池、有界等待，以及用钩子或真实暂停来强制特定的交错（interleaving）。"
    },
    "constraints": [
      {
        "en": "No `Thread.sleep` to hope for an ordering; use latches.",
        "zh": "不要用 `Thread.sleep` 去碰运气等待某种顺序；使用 latch。"
      },
      {
        "en": "Every wait has a timeout, so a broken test fails instead of hanging the build.",
        "zh": "每个等待都要有超时，这样有问题的测试会失败而不是卡住构建。"
      },
      {
        "en": "The hook pauses only thread A; B passes through the same hook.",
        "zh": "钩子只暂停线程 A；B 也会经过同一个钩子。"
      }
    ],
    "example": {
      "en": "1-seat CheckThenActSeats: A reads 1 and pauses; B reads 1, writes 0 and adds B; A resumes, writes 0 and adds A → both true, 2 holders. The same script on CasSeats: B wins; A's compare-and-set fails, it re-reads 0 → false.",
      "zh": "单座位的 CheckThenActSeats：A 读到 1 后暂停；B 读到 1，写入 0 并加入 B；A 恢复，写入 0 并加入 A → 两者都为 true，2 个持有者。同样的脚本作用于 CasSeats：B 获胜；A 的 compare-and-set 失败，重新读到 0 → false。"
    },
    "expected": {
      "en": "16 tasks that each wait on a 16-party barrier complete (proof that they run at the same time) on 16 distinct threads; a failing task gives TaskFailed; a stuck task times out in under 5 s and is interrupted; the forced interleaving gives the same result 20 times out of 20 for each store. 43 test executions in `DeterministicConcurrencyTest`.",
      "zh": "16 个任务各自等待一个 16 方屏障并能完成（证明它们同时运行），且运行在 16 个不同线程上；失败的任务得到 TaskFailed；卡住的任务在 5 秒内超时并被中断；强制的交错在每种存储上 20 次都得到相同结果。`DeterministicConcurrencyTest` 共执行 43 次测试。"
    },
    "starter": {
      "lang": "java",
      "code": "// ===== ConcurrentRunner.java =====\npackage concurrencytest;\n\nimport java.time.Duration;\nimport java.util.List;\nimport java.util.concurrent.Callable;\nimport java.util.concurrent.TimeoutException;\n\n/**\n * Exercise ex.deterministic-concurrency-test, part 1: a reusable harness for concurrency tests.\n *\n * runTogether(threads, task, timeout):\n *  - runs {@code task} on {@code threads} DIFFERENT threads;\n *  - releases them at the same moment: every thread first signals \"ready\", waits on a start gate, and\n *    the gate opens only when all are ready (CountDownLatch ready + CountDownLatch go);\n *  - returns all results (any order);\n *  - if any task throws, throws TaskFailed with that exception as the cause;\n *  - if everything has not finished within {@code timeout}, throws TimeoutException (never hangs);\n *  - always shuts its threads down (shutdownNow), also on failure and timeout.\n */\npublic final class ConcurrentRunner {\n\n    private ConcurrentRunner() {\n    }\n\n    public static final class TaskFailed extends RuntimeException {\n        public TaskFailed(Throwable cause) {\n            super(\"a concurrent task failed: \" + cause, cause);\n        }\n    }\n\n    public static <T> List<T> runTogether(int threads, Callable<T> task, Duration timeout)\n            throws TimeoutException, InterruptedException {\n        // TODO 1: Executors.newFixedThreadPool(threads); latches ready(threads) and go(1)\n        // TODO 2: submit threads tasks: ready.countDown(); go.await(); return task.call();\n        // TODO 3: wait for ready, open the gate, collect futures with ONE overall deadline\n        // TODO 4: ExecutionException -> TaskFailed(cause); deadline passed -> TimeoutException; finally shutdownNow()\n        throw new UnsupportedOperationException(\"TODO: implement runTogether\");\n    }\n}\n\n// ===== LostUpdateScenario.java =====\npackage concurrencytest;\n\n/**\n * Exercise ex.deterministic-concurrency-test, part 2: force ONE specific interleaving, every time.\n *\n * Goal: with a 1-seat store, make thread \"A\" read the count, then PAUSE inside reserve() (via the hook)\n * until thread \"B\" has run its WHOLE reserve(); then let A continue.\n *   - CheckThenActSeats must end with both reservations true and 2 holders (oversold), on EVERY run;\n *   - CasSeats must end with exactly one true and 1 holder, on EVERY run.\n *\n * Rules: no Thread.sleep to \"hope\" for the ordering. Use latches. The hook must pause only thread A\n * (B runs through the same hook: decide by thread identity, e.g. a flag or the thread name).\n * Bound every wait with a timeout so a broken scenario fails instead of hanging.\n */\npublic final class LostUpdateScenario {\n\n    private LostUpdateScenario() {\n    }\n\n    public record Outcome(boolean aReserved, boolean bReserved, int holders, int available) {\n    }\n\n    public static Outcome run(Seats oneSeat) throws Exception {\n        // TODO 1: CountDownLatch aHasRead = new CountDownLatch(1), bDone = new CountDownLatch(1)\n        // TODO 2: oneSeat.setPauseHook(() -> { if (current thread is A) { aHasRead.countDown(); await bDone; } })\n        // TODO 3: start A: reserve(\"A\"); start B: await aHasRead, reserve(\"B\"), bDone.countDown()\n        // TODO 4: join both (with a timeout), return new Outcome(...)\n        throw new UnsupportedOperationException(\"TODO: implement run\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/concurrencytest/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/concurrencytest/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "Start gate: `ready = new CountDownLatch(n)`, `go = new CountDownLatch(1)`; each task does `ready.countDown(); go.await();`, and the runner awaits `ready` before calling `go.countDown()`.",
        "zh": "起跑闸门：`ready = new CountDownLatch(n)`、`go = new CountDownLatch(1)`；每个任务执行 `ready.countDown(); go.await();`，runner 等待 `ready` 后再调用 `go.countDown()`。"
      },
      {
        "en": "Use one overall deadline (`System.nanoTime() + timeout`) and give each `Future.get` the remaining time.",
        "zh": "使用一个总截止时间（`System.nanoTime() + timeout`），把剩余时间传给每个 `Future.get`。"
      },
      {
        "en": "Identify thread A with a `ThreadLocal<Boolean>` set at the start of A's task (or a dedicated thread name).",
        "zh": "用在 A 任务开始时设置的 `ThreadLocal<Boolean>`（或专门的线程名）来识别线程 A。"
      },
      {
        "en": "Two latches: `aHasRead` (counted down by A inside the hook) and `bDone` (counted down by B in a finally block). A awaits bDone; B awaits aHasRead.",
        "zh": "两个 latch：`aHasRead`（A 在钩子内 countDown）和 `bDone`（B 在 finally 中 countDown）。A 等待 bDone；B 等待 aHasRead。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "// ===== ConcurrentRunner.java =====\npackage concurrencytest;\n\nimport java.time.Duration;\nimport java.util.ArrayList;\nimport java.util.List;\nimport java.util.concurrent.Callable;\nimport java.util.concurrent.CountDownLatch;\nimport java.util.concurrent.ExecutionException;\nimport java.util.concurrent.ExecutorService;\nimport java.util.concurrent.Executors;\nimport java.util.concurrent.Future;\nimport java.util.concurrent.TimeUnit;\nimport java.util.concurrent.TimeoutException;\n\n/** Reference solution for ex.deterministic-concurrency-test, part 1 (simplified teaching code). */\npublic final class ConcurrentRunner {\n\n    private ConcurrentRunner() {\n    }\n\n    public static final class TaskFailed extends RuntimeException {\n        public TaskFailed(Throwable cause) {\n            super(\"a concurrent task failed: \" + cause, cause);\n        }\n    }\n\n    public static <T> List<T> runTogether(int threads, Callable<T> task, Duration timeout)\n            throws TimeoutException, InterruptedException {\n        ExecutorService pool = Executors.newFixedThreadPool(threads);\n        CountDownLatch ready = new CountDownLatch(threads);\n        CountDownLatch go = new CountDownLatch(1);\n        long deadline = System.nanoTime() + timeout.toNanos();\n        try {\n            List<Future<T>> futures = new ArrayList<>(threads);\n            for (int i = 0; i < threads; i++) {\n                futures.add(pool.submit(() -> {\n                    ready.countDown();\n                    go.await();\n                    return task.call();\n                }));\n            }\n            if (!ready.await(remaining(deadline), TimeUnit.NANOSECONDS)) {\n                throw new TimeoutException(\"threads did not start in time\");\n            }\n            go.countDown();                                   // release everyone at once\n            List<T> results = new ArrayList<>(threads);\n            for (Future<T> f : futures) {\n                try {\n                    results.add(f.get(remaining(deadline), TimeUnit.NANOSECONDS));\n                } catch (ExecutionException e) {\n                    throw new TaskFailed(e.getCause());\n                }\n            }\n            return results;\n        } finally {\n            pool.shutdownNow();                               // interrupts stuck tasks\n        }\n    }\n\n    private static long remaining(long deadline) {\n        return Math.max(0, deadline - System.nanoTime());\n    }\n}\n\n// ===== LostUpdateScenario.java =====\npackage concurrencytest;\n\nimport java.util.concurrent.CompletableFuture;\nimport java.util.concurrent.CountDownLatch;\nimport java.util.concurrent.ExecutorService;\nimport java.util.concurrent.Executors;\nimport java.util.concurrent.TimeUnit;\n\n/** Reference solution for ex.deterministic-concurrency-test, part 2 (simplified teaching code). */\npublic final class LostUpdateScenario {\n\n    private LostUpdateScenario() {\n    }\n\n    public record Outcome(boolean aReserved, boolean bReserved, int holders, int available) {\n    }\n\n    public static Outcome run(Seats oneSeat) throws Exception {\n        CountDownLatch aHasRead = new CountDownLatch(1);\n        CountDownLatch bDone = new CountDownLatch(1);\n        ThreadLocal<Boolean> isA = ThreadLocal.withInitial(() -> false);\n\n        oneSeat.setPauseHook(() -> {\n            if (isA.get() && aHasRead.getCount() > 0) {   // pause A once, B passes straight through\n                aHasRead.countDown();\n                try {\n                    if (!bDone.await(5, TimeUnit.SECONDS)) {\n                        throw new IllegalStateException(\"B never finished\");\n                    }\n                } catch (InterruptedException e) {\n                    Thread.currentThread().interrupt();\n                    throw new IllegalStateException(e);\n                }\n            }\n        });\n\n        ExecutorService pool = Executors.newFixedThreadPool(2);\n        try {\n            CompletableFuture<Boolean> a = CompletableFuture.supplyAsync(() -> {\n                isA.set(true);\n                return oneSeat.reserve(\"A\");\n            }, pool);\n            CompletableFuture<Boolean> b = CompletableFuture.supplyAsync(() -> {\n                try {\n                    if (!aHasRead.await(5, TimeUnit.SECONDS)) {\n                        throw new IllegalStateException(\"A never reached the pause point\");\n                    }\n                    return oneSeat.reserve(\"B\");\n                } catch (InterruptedException e) {\n                    Thread.currentThread().interrupt();\n                    throw new IllegalStateException(e);\n                } finally {\n                    bDone.countDown();\n                }\n            }, pool);\n            boolean bResult = b.get(10, TimeUnit.SECONDS);\n            boolean aResult = a.get(10, TimeUnit.SECONDS);\n            return new Outcome(aResult, bResult, oneSeat.holders(), oneSeat.available());\n        } finally {\n            oneSeat.setPauseHook(() -> { });\n            pool.shutdownNow();\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/concurrencytest/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/concurrencytest/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Starting threads in a loop without a gate: the first threads finish before the last ones start, so there is no contention.",
        "zh": "在循环中启动线程却没有闸门：前面的线程在后面的线程启动前就结束了，根本没有竞争。"
      },
      {
        "en": "Unbounded `await()` / `get()`: a bug becomes a hung CI job instead of a failure.",
        "zh": "无界的 `await()` / `get()`：bug 变成卡住的 CI 任务，而不是一次失败。"
      },
      {
        "en": "Pausing every thread in the hook, including B: deadlock.",
        "zh": "钩子暂停所有线程（包括 B）：死锁。"
      },
      {
        "en": "Running a racy test 1000 times and calling it proven: a test that passes by luck proves nothing; force the interleaving instead.",
        "zh": "把有竞态的测试跑 1000 次就认为已证明：靠运气通过的测试什么也证明不了；应当强制交错。"
      },
      {
        "en": "Forgetting `shutdownNow()`, leaking threads into later tests.",
        "zh": "忘记 `shutdownNow()`，线程泄漏到后续测试中。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='concurrencytest.**'` runs the tests against your code in `src/main/java/concurrencytest/`. To check the reference solution: `mvn -Psolutions test -Dtest='concurrencytest.**'` (code in `solutions/concurrencytest/`). No Docker needed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='concurrencytest.**'` 会针对你在 `src/main/java/concurrencytest/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='concurrencytest.**'`（代码位于 `solutions/concurrencytest/`）。 不需要 Docker。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/concurrencytest",
    "relatedTests": [
      "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
      "GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce",
      "LocalSingleFlightTests#unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock",
      "EventDetailCacheIntegrationTests#twoHundredReadersOfOneColdKeyCauseOneOriginLoadWhenTheyAllArriveWhileTheLeaderRebuilds",
      "InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect"
    ]
  },
  {
    "id": "ex.consumer-crash-test",
    "title": {
      "en": "Write a consumer crash test that can fail",
      "zh": "编写一个能够失败的消费者崩溃测试"
    },
    "lessonId": "m14-fault-injection",
    "requirements": {
      "en": "Using the given in-memory `CrashKit` (a durable log with a committed offset, a durable store, a consumer, and a fault injector that throws `SimulatedCrash` at a chosen point), write both halves of a fault-injection test. **Part 1** `CrashScenario.run(mode, point, index, messages)`: run a consumer with the fault armed, catch only `SimulatedCrash`, restart with a new consumer on the same log and store, and report what happened. **Part 2** `CrashAssertions.verifyExactlyOnceEffect`: fail when the fault never fired, when the consumer did not catch up, or when any message has 0 or more than 1 effects. A good crash test passes for the `SAFE` consumer at every crash point and **fails** for the two buggy modes (commit first, no deduplication). The project's real tests crash Kafka and Redis Streams consumers in the same windows.",
      "zh": "使用给定的内存模型 `CrashKit`（带已提交 offset 的持久日志、持久存储、消费者，以及在指定位置抛出 `SimulatedCrash` 的故障注入器），编写故障注入（fault injection）测试的两半。**第 1 部分** `CrashScenario.run(mode, point, index, messages)`：在故障已布置的情况下运行消费者，只捕获 `SimulatedCrash`，然后在同一日志和存储上用新消费者重启，并报告发生了什么。**第 2 部分** `CrashAssertions.verifyExactlyOnceEffect`：当故障从未触发、消费者没有追上进度、或任一消息的效果数为 0 或大于 1 时失败。一个好的崩溃测试对 `SAFE` 消费者在每个崩溃点都通过，而对两种有缺陷的模式（先提交、不去重）**失败**。项目中真实的测试在相同的窗口让 Kafka 和 Redis Streams 消费者崩溃。"
    },
    "constraints": [
      {
        "en": "Reuse the same DurableLog and DurableStore across the restart; create a new Consumer (a new process).",
        "zh": "重启前后复用同一个 DurableLog 和 DurableStore；创建新的 Consumer（相当于新进程）。"
      },
      {
        "en": "Catch `CrashKit.SimulatedCrash` only, not Throwable.",
        "zh": "只捕获 `CrashKit.SimulatedCrash`，不要捕获 Throwable。"
      },
      {
        "en": "A run whose fault did not fire must be rejected by the assertions.",
        "zh": "故障没有触发的运行必须被断言拒绝。"
      },
      {
        "en": "Name the offending message id in the AssertionError message.",
        "zh": "在 AssertionError 消息中指出出问题的消息 id。"
      }
    ],
    "example": {
      "en": "SAFE, BETWEEN_WRITES at message 2 of 5: the effect of msg-2 is written, the process dies before the commit, the restart re-reads msg-2 and the store counts one duplicate; every message has exactly one effect and the committed offset is 5.",
      "zh": "SAFE 模式，在 5 条消息中的第 2 条处于 BETWEEN_WRITES 崩溃：msg-2 的效果已写入，进程在提交前死亡，重启后重读 msg-2，存储记录一次重复；每条消息恰好一个效果，已提交 offset 为 5。"
    },
    "expected": {
      "en": "SAFE passes at all three crash points and all five message indexes; COMMIT_FIRST crashing between the writes loses msg-3 and the assertion names it; NO_DEDUP applies msg-1 twice and the assertion names it; a run with no fault, or with an index beyond the log, is rejected. 9 tests in `ConsumerCrashTest`.",
      "zh": "SAFE 在全部三个崩溃点、全部五个消息位置都通过；COMMIT_FIRST 在两次写入之间崩溃会丢失 msg-3，断言会指出它；NO_DEDUP 会把 msg-1 应用两次，断言会指出它；没有故障或下标超出日志范围的运行会被拒绝。`ConsumerCrashTest` 共 9 个测试。"
    },
    "starter": {
      "lang": "java",
      "code": "// ===== CrashScenario.java =====\npackage crashtest;\n\nimport crashtest.CrashKit.CrashPoint;\nimport crashtest.CrashKit.Mode;\n\nimport java.util.Map;\n\n/**\n * Exercise ex.consumer-crash-test, part 1: drive a crash and a restart.\n *\n * run(mode, point, crashAtIndex, messages):\n *  1. Build ONE DurableLog(messages) and ONE DurableStore (they survive the restart).\n *  2. First process: new Consumer(log, store, new FaultInjector(point, crashAtIndex), mode).runUntilCaughtUp();\n *     catch CrashKit.SimulatedCrash (and only that) and remember that it crashed.\n *  3. Restart: a NEW Consumer with FaultInjector.none() on the same log and store, runUntilCaughtUp().\n *  4. Return a Report: crashed?, committed offset, effect count per message id, duplicatesSeen.\n */\npublic final class CrashScenario {\n\n    private CrashScenario() {\n    }\n\n    public record Report(boolean crashed, int committedOffset, Map<String, Integer> effectsPerMessage, int duplicatesSeen) {\n    }\n\n    public static Report run(Mode mode, CrashPoint point, int crashAtIndex, int messages) {\n        // TODO: steps 1-4. Use log.messageId(i) and store.effectCount(id) to build effectsPerMessage.\n        throw new UnsupportedOperationException(\"TODO: implement run\");\n    }\n}\n\n// ===== CrashAssertions.java =====\npackage crashtest;\n\n/**\n * Exercise ex.consumer-crash-test, part 2: the assertions of a crash test.\n *\n * verifyExactlyOnceEffect(report, messages) must throw AssertionError (with a helpful message) when:\n *  - the scenario did NOT crash (a crash test that never crashed proves nothing);\n *  - the committed offset is not {@code messages} (the consumer did not catch up);\n *  - any message's effect count is not exactly 1 (0 = LOST, 2+ = DUPLICATED EFFECT).\n * Otherwise it returns normally.\n */\npublic final class CrashAssertions {\n\n    private CrashAssertions() {\n    }\n\n    public static void verifyExactlyOnceEffect(CrashScenario.Report report, int messages) {\n        // TODO: implement the three checks; name the offending message id in the AssertionError message.\n        throw new UnsupportedOperationException(\"TODO: implement verifyExactlyOnceEffect\");\n    }\n}",
      "caption": {
        "en": "Starter: exercises/java/src/main/java/crashtest/ (compiles; tests fail until the TODOs are done)",
        "zh": "起始代码：exercises/java/src/main/java/crashtest/（可以编译；完成 TODO 之前测试会失败）"
      }
    },
    "hints": [
      {
        "en": "`try { first.runUntilCaughtUp(); } catch (CrashKit.SimulatedCrash e) { crashed = true; }`, then `new Consumer(log, store, FaultInjector.none(), mode).runUntilCaughtUp()`.",
        "zh": "`try { first.runUntilCaughtUp(); } catch (CrashKit.SimulatedCrash e) { crashed = true; }`，然后 `new Consumer(log, store, FaultInjector.none(), mode).runUntilCaughtUp()`。"
      },
      {
        "en": "Build `effectsPerMessage` with `log.messageId(i)` and `store.effectCount(id)` for every offset.",
        "zh": "对每个 offset 用 `log.messageId(i)` 和 `store.effectCount(id)` 构建 `effectsPerMessage`。"
      },
      {
        "en": "Check `crashed` first: a test whose fault never fired proves nothing about crashes.",
        "zh": "先检查 `crashed`：故障从未触发的测试对崩溃什么也证明不了。"
      },
      {
        "en": "The bug matrix: commit-before-effect loses a message when the crash falls between the writes; effect-without-dedup duplicates it at the same point. Both look perfect without a crash.",
        "zh": "缺陷矩阵：先提交后执行效果，在两次写入之间崩溃会丢消息；执行效果但不去重，在同一位置会重复。没有崩溃时两者看起来都完美无缺。"
      }
    ],
    "solution": {
      "lang": "java",
      "code": "// ===== CrashScenario.java =====\npackage crashtest;\n\nimport crashtest.CrashKit.Consumer;\nimport crashtest.CrashKit.CrashPoint;\nimport crashtest.CrashKit.DurableLog;\nimport crashtest.CrashKit.DurableStore;\nimport crashtest.CrashKit.FaultInjector;\nimport crashtest.CrashKit.Mode;\nimport crashtest.CrashKit.SimulatedCrash;\n\nimport java.util.LinkedHashMap;\nimport java.util.Map;\n\n/** Reference solution for ex.consumer-crash-test, part 1 (simplified teaching code). */\npublic final class CrashScenario {\n\n    private CrashScenario() {\n    }\n\n    public record Report(boolean crashed, int committedOffset, Map<String, Integer> effectsPerMessage, int duplicatesSeen) {\n    }\n\n    public static Report run(Mode mode, CrashPoint point, int crashAtIndex, int messages) {\n        DurableLog log = new DurableLog(messages);\n        DurableStore store = new DurableStore();\n\n        boolean crashed = false;\n        try {\n            new Consumer(log, store, new FaultInjector(point, crashAtIndex), mode).runUntilCaughtUp();\n        } catch (SimulatedCrash expected) {\n            crashed = true;                                   // the process \"died\" here\n        }\n\n        new Consumer(log, store, FaultInjector.none(), mode).runUntilCaughtUp();   // the restart\n\n        Map<String, Integer> effects = new LinkedHashMap<>();\n        for (int i = 0; i < log.size(); i++) {\n            String id = log.messageId(i);\n            effects.put(id, store.effectCount(id));\n        }\n        return new Report(crashed, log.committed(), effects, store.duplicatesSeen());\n    }\n}\n\n// ===== CrashAssertions.java =====\npackage crashtest;\n\nimport java.util.Map;\n\n/** Reference solution for ex.consumer-crash-test, part 2 (simplified teaching code). */\npublic final class CrashAssertions {\n\n    private CrashAssertions() {\n    }\n\n    public static void verifyExactlyOnceEffect(CrashScenario.Report report, int messages) {\n        if (!report.crashed()) {\n            throw new AssertionError(\"the fault never fired: this run proves nothing about crashes\");\n        }\n        if (report.committedOffset() != messages) {\n            throw new AssertionError(\"consumer did not catch up: committed \" + report.committedOffset() + \" of \" + messages);\n        }\n        if (report.effectsPerMessage().size() != messages) {\n            throw new AssertionError(\"expected \" + messages + \" messages in the report, got \" + report.effectsPerMessage().size());\n        }\n        for (Map.Entry<String, Integer> e : report.effectsPerMessage().entrySet()) {\n            int n = e.getValue();\n            if (n == 0) throw new AssertionError(e.getKey() + \" was LOST (0 effects)\");\n            if (n > 1) throw new AssertionError(e.getKey() + \" was applied \" + n + \" times (duplicate effect)\");\n        }\n    }\n}",
      "caption": {
        "en": "Reference solution: exercises/java/solutions/crashtest/ (simplified teaching code, not production code)",
        "zh": "参考答案：exercises/java/solutions/crashtest/（简化的教学代码，不是生产代码）"
      }
    },
    "commonBugs": [
      {
        "en": "Catching `Throwable` or `Error` broadly and hiding real failures.",
        "zh": "宽泛地捕获 `Throwable` 或 `Error`，掩盖真正的失败。"
      },
      {
        "en": "Creating a new DurableLog or DurableStore for the restart, which erases the evidence.",
        "zh": "重启时新建 DurableLog 或 DurableStore，抹掉了证据。"
      },
      {
        "en": "Asserting only the total number of effects (5 == 5) instead of per message: a lost message and a duplicate cancel out.",
        "zh": "只断言效果总数（5 == 5）而不是逐条检查：一条丢失加一条重复会相互抵消。"
      },
      {
        "en": "Never checking that the crash actually happened.",
        "zh": "从不检查崩溃是否真的发生了。"
      },
      {
        "en": "Testing only the crash point that passes.",
        "zh": "只测试会通过的那个崩溃点。"
      }
    ],
    "run": {
      "en": "Local only (the browser never runs Java). Requires JDK 21 and Maven. From `learning-academy/exercises/java`: `mvn test -Dtest='crashtest.**'` runs the tests against your code in `src/main/java/crashtest/`. To check the reference solution: `mvn -Psolutions test -Dtest='crashtest.**'` (code in `solutions/crashtest/`). No Docker needed. See `learning-academy/exercises/README.md`.",
      "zh": "只能在本地运行（浏览器不会执行 Java）。需要 JDK 21 和 Maven。在 `learning-academy/exercises/java` 目录下：`mvn test -Dtest='crashtest.**'` 会针对你在 `src/main/java/crashtest/` 中的代码运行测试。验证参考答案：`mvn -Psolutions test -Dtest='crashtest.**'`（代码位于 `solutions/crashtest/`）。 不需要 Docker。详见 `learning-academy/exercises/README.md`。"
    },
    "localPath": "exercises/java/src/main/java/crashtest",
    "relatedTests": [
      "KafkaConsumerIntegrationTest#aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce",
      "KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
      "PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce",
      "GroupEventRegistrationRecoveryTests#restartedConsumerRecoversWhatThePreviousInstanceLeftPending",
      "CdcKafkaConsumerTests#aRestartDuringAnOutageRedeliversTheRecordBecauseItsOffsetWasNeverCommitted"
    ]
  }
],
}

export default bundle
