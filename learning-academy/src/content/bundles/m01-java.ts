import type { ContentBundle } from "../schema"

/**
 * Module m01 — Java Fundamentals Through the Project.
 * Every concept is tied to a real class in activity-service or notification-service; where the
 * project has no example (HashMap internals, HashSet, ConcurrentHashMap internals) the code is
 * marked generic.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m01-classes-records-enums
    {
      id: "m01-classes-records-enums",
      moduleId: "m01",
      order: 10,
      title: { en: "Classes, records and enums in the registration code", zh: "报名代码中的类、Record 与枚举" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m00-product"],
      goals: ["intermediate", "l4", "mastery"],
      businessProblem: {
        en: "The registration API returns a status: `CONFIRMED`, `QUEUED`, `FAILED` with a reason, and so on. If that status were a free-form `String`, one typo (`\"CONFIRMD\"`) would ship to the frontend and the UI would show the wrong screen. If the response object were mutable, some code could change a status *after* it was decided. Java gives you three tools to make these mistakes impossible: **enums** for closed sets of values, **records** for immutable data carriers, and **classes** for objects that own behaviour and guard their own state.",
        zh: "报名 API 返回一个状态：`CONFIRMED`、`QUEUED`、带原因的 `FAILED` 等。如果状态是任意的 `String`，一个拼写错误（`\"CONFIRMD\"`）就会被发到前端，UI 会显示错误的页面。如果响应对象是可变的，某段代码可能在状态确定*之后*又去修改它。Java 提供三种工具来杜绝这类错误：用**枚举（enum）**表示封闭的取值集合，用 **Record** 表示不可变的数据载体，用**类（class）**表示拥有行为并守护自身状态的对象。",
      },
      prerequisiteKnowledge: {
        en: "Basic Java syntax: fields, constructors, methods, `static`, `final`. Knowing what JSON serialisation is (Jackson turns objects into JSON) helps.",
        zh: "Java 基础语法：字段、构造器、方法、`static`、`final`。了解 JSON 序列化（Jackson 把对象转成 JSON）会有帮助。",
      },
      naive: {
        explanation: {
          en: "A beginner models the response as a mutable class with string fields and setters. It works until someone sets an invalid status, forgets a field, or mutates a shared instance.",
          zh: "初学者会把响应建模成带字符串字段和 setter 的可变类。它能工作，直到有人设置了非法状态、漏掉某个字段，或修改了共享实例。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive DTO (NOT project code)", zh: "朴素 DTO（非项目代码）" },
          code: `public class StatusResponse {
    private String status;          // any string compiles: "CONFIRMD", "", null
    private String reason;          // meaningful only for FAILED, but always present
    public void setStatus(String s) { this.status = s; }   // anyone can change it later
    public void setReason(String r) { this.reason = r; }
    // equals/hashCode/toString forgotten
}`,
        },
      },
      solution: {
        en: "**Records** (`record Name(components) { … }`) are final, shallowly immutable data carriers. The compiler generates the constructor, accessors (`status()`, not `getStatus()`), `equals`, `hashCode` and `toString`. All DTOs in `activity-service/dto/` are records: `GroupEventSummary`, `GroupEventDetail`, `MyEventRegistration`, `EventRegistrationResponse`, `CreateGroupEventRequest`, `PageResponse<T>`, `MyRegistrationStatusResponse`.\n\n`MyRegistrationStatusResponse` shows four record techniques at once: a **nested enum** (`Status`), an **extra constructor** that delegates to the canonical one (`this(status, registration, null)`), **static factory methods** (`queued()`, `notRegistered()`, `failed(reason)`) that make illegal combinations hard to write, and an **exhaustive `switch` expression** over `RegistrationStatus` that maps the database status to the API status.\n\n**Enums** model closed sets: `RegistrationStatus`, `GroupEventStatus`, `AdmissionResult` (one constant per Lua return code), `EventJoinReason`, `RegistrationFailureReason`, `AdmissionOutcome`. Enums can carry **constants** (`RegistrationStatus.ACTIVE_STATUSES` is an immutable `List.of(...)`), **fields and constructors** (`EventType` in notification-service stores `wireName`, `status`, `intentType`), and **methods** (`Compensation.applied()`, `EventScope.fromWire()`). A `switch` expression over an enum **without a `default`** must cover every constant or the code does not compile — see `RegistrationFailureReason.from(EventJoinReason)`. Adding a new reason later forces every such switch to be revisited.\n\n**Classes** remain the right tool when an object has identity and behaviour that must protect its own invariants. JPA entities (`GroupEvent`, `EventRegistration`) are classes, not records, because JPA needs a no-argument constructor (they declare a `protected` one) and must set fields after construction. They validate in their public constructor and expose **intention-revealing transitions** (`confirm(now)` only from `PENDING`, `failAgain` only from `FAILED`) instead of setters.\n\nA record can also validate: `ReadCacheProperties` uses a **compact constructor** (`public ReadCacheProperties { … }`) to replace a missing `invalidation` with defaults.",
        zh: "**Record**（`record Name(组件) { … }`）是 final 的、浅层不可变的数据载体。编译器会生成构造器、访问器（是 `status()`，不是 `getStatus()`）、`equals`、`hashCode` 和 `toString`。`activity-service/dto/` 中所有 DTO 都是 Record：`GroupEventSummary`、`GroupEventDetail`、`MyEventRegistration`、`EventRegistrationResponse`、`CreateGroupEventRequest`、`PageResponse<T>`、`MyRegistrationStatusResponse`。\n\n`MyRegistrationStatusResponse` 同时展示了四种 Record 技巧：**嵌套枚举**（`Status`）、委托给规范构造器的**额外构造器**（`this(status, registration, null)`）、让非法组合难以写出的**静态工厂方法**（`queued()`、`notRegistered()`、`failed(reason)`），以及对 `RegistrationStatus` 做**穷尽 `switch` 表达式**，把数据库状态映射为 API 状态。\n\n**枚举**表示封闭集合：`RegistrationStatus`、`GroupEventStatus`、`AdmissionResult`（每个 Lua 返回码对应一个常量）、`EventJoinReason`、`RegistrationFailureReason`、`AdmissionOutcome`。枚举可以有**常量**（`RegistrationStatus.ACTIVE_STATUSES` 是不可变的 `List.of(...)`）、**字段和构造器**（notification-service 中的 `EventType` 保存 `wireName`、`status`、`intentType`）以及**方法**（`Compensation.applied()`、`EventScope.fromWire()`）。对枚举的 `switch` 表达式**如果没有 `default`**，就必须覆盖所有常量，否则编译失败——见 `RegistrationFailureReason.from(EventJoinReason)`。以后新增一个原因时，编译器会强制你重新检查每个这样的 switch。\n\n当对象有身份标识、并且其行为必须守护自身不变量时，**类**仍然是正确的工具。JPA 实体（`GroupEvent`、`EventRegistration`）是类而不是 Record，因为 JPA 需要无参构造器（它们声明了一个 `protected` 的）并且要在构造后设置字段。它们在 public 构造器中做校验，并提供**表达意图的状态转换**（`confirm(now)` 只能从 `PENDING` 调用，`failAgain` 只能从 `FAILED` 调用），而不是 setter。\n\nRecord 也可以做校验：`ReadCacheProperties` 用**紧凑构造器（compact constructor）**（`public ReadCacheProperties { … }`）把缺失的 `invalidation` 替换为默认值。",
      },
      sourceRefs: [
        {
          ref: "m01.status-response",
          note: {
            en: "Read it top to bottom: `@JsonInclude(NON_NULL)` on `reason` keeps the field out of the JSON unless the status is FAILED (so every other status keeps its original shape). The `switch` in `fromRegistration` has no `default`: CANCELLED and FAILED are listed explicitly and throw, so a new `RegistrationStatus` constant would not compile until someone decides how to map it.",
            zh: "从上往下读：`reason` 上的 `@JsonInclude(NON_NULL)` 让该字段只在状态为 FAILED 时出现在 JSON 中（其他状态保持原有结构）。`fromRegistration` 中的 `switch` 没有 `default`：CANCELLED 和 FAILED 被显式列出并抛异常，因此如果新增一个 `RegistrationStatus` 常量，在有人决定如何映射之前代码无法编译。",
          },
        },
        {
          ref: "m01.registration-status",
          note: { en: "`ACTIVE_STATUSES` is a `public static final List.of(...)` — an immutable list. It is passed to the repository query `findByEventIdAndParticipantSubjectAndStatusIn`, so \"active\" is defined in exactly one place.", zh: "`ACTIVE_STATUSES` 是 `public static final List.of(...)`——不可变列表。它被传给仓库查询 `findByEventIdAndParticipantSubjectAndStatusIn`，所以“有效”只在一个地方定义。" },
        },
        {
          ref: "m01.failure-reason",
          note: { en: "An exhaustive `switch` expression mapping one enum to another. No `default` on purpose: the compiler checks completeness.", zh: "把一个枚举映射为另一个枚举的穷尽 `switch` 表达式。故意不写 `default`：由编译器检查完整性。" },
        },
        {
          ref: "m01.event-type",
          note: { en: "An enum with fields, a constructor and a lookup method. The wire name (`\"RegistrationConfirmed\"`) is decoupled from the Java constant name; an unknown name throws `InvalidEventException`, which sends the Kafka record to the dead-letter topic.", zh: "带字段、构造器和查找方法的枚举。传输名称（`\"RegistrationConfirmed\"`）与 Java 常量名解耦；未知名称会抛出 `InvalidEventException`，使该 Kafka 记录进入死信 Topic。" },
        },
        {
          ref: "m01.registration-transitions",
          note: { en: "No setters: state changes are methods that check the current state (`confirm` throws unless `PENDING`). This is encapsulation protecting a business rule, which a record cannot do because its fields are final.", zh: "没有 setter：状态变化通过方法完成，方法会检查当前状态（不是 `PENDING` 时 `confirm` 抛异常）。这是用封装保护业务规则，而 Record 做不到，因为它的字段是 final 的。" },
        },
        {
          ref: "m01.compensation-enum",
          note: { en: "A small enum with behaviour: `applied()` answers a business question (\"was a seat returned?\") so callers do not compare constants by hand.", zh: "带行为的小枚举：`applied()` 回答一个业务问题（“座位是否被归还？”），调用方不必手动比较常量。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "What the compiler generates for a record (simplified)", zh: "编译器为 Record 生成了什么（简化）" },
          code: `record Point(int x, int y) { }
// is roughly:
final class Point {
    private final int x; private final int y;
    Point(int x, int y) { this.x = x; this.y = y; }   // canonical constructor
    int x() { return x; }  int y() { return y; }       // accessors, no "get" prefix
    public boolean equals(Object o) { /* all components equal */ }
    public int hashCode() { /* combines all components */ }
    public String toString() { return "Point[x=1, y=2]"; }
}`,
        },
      ],
      tradeoffs: [
        { option: { en: "Record", zh: "Record" }, pros: { en: "Immutable, value equality, concise; ideal for DTOs, keys, events.", zh: "不可变、值相等、简洁；非常适合 DTO、Key、事件。" }, cons: { en: "Cannot extend a class; fields final; not suitable for JPA entities.", zh: "不能继承类；字段为 final；不适合 JPA 实体。" } },
        { option: { en: "Class with guarded transitions", zh: "带受保护状态转换的类" }, pros: { en: "Owns behaviour and invariants; works with JPA.", zh: "拥有行为和不变量；可配合 JPA。" }, cons: { en: "More code; equals/hashCode are your responsibility (see next lessons).", zh: "代码更多；equals/hashCode 需要自己负责（见后续课程）。" } },
      ],
      recall: [
        { prompt: { en: "Why are the JPA entities classes and not records?", zh: "为什么 JPA 实体是类而不是 Record？" }, answer: { en: "JPA needs a no-argument constructor and sets fields after construction (and entities change state over time); record fields are final and records have no no-arg constructor.", zh: "JPA 需要无参构造器并在构造后设置字段（实体状态也会随时间变化）；Record 的字段是 final 的，也没有无参构造器。" } },
        { prompt: { en: "What does a `switch` expression over an enum without `default` give you?", zh: "对枚举使用没有 `default` 的 `switch` 表达式有什么好处？" }, answer: { en: "Compile-time exhaustiveness: adding a constant breaks the build until every switch handles it.", zh: "编译期穷尽检查：新增常量后，在所有 switch 处理它之前构建都会失败。" } },
      ],
      quizIds: ["q.m01.record-accessor", "q.m01.enum-switch-exhaustive", "q.m01.record-shallow"],
      summary: {
        keyPoints: [
          { en: "Records for DTOs and keys: final, immutable components, generated equals/hashCode/toString.", zh: "DTO 和 Key 用 Record：final、组件不可变、自动生成 equals/hashCode/toString。" },
          { en: "Enums for closed sets; they can hold fields, constants and methods.", zh: "封闭集合用枚举；枚举可以有字段、常量和方法。" },
          { en: "Exhaustive switch expressions turn new enum constants into compile errors.", zh: "穷尽 switch 表达式把新增枚举常量变成编译错误。" },
          { en: "Entities are classes with guarded transitions, not setters.", zh: "实体是带受保护状态转换的类，而不是 setter。" },
        ],
        misconceptions: [
          { en: "\"Records are deeply immutable.\" — Only the references are final; a `List` component can still be mutated unless copied.", zh: "“Record 是深度不可变的。”——只有引用是 final；`List` 组件除非被复制，否则仍可被修改。" },
          { en: "\"Record accessors are getX().\" — They are x().", zh: "“Record 的访问器是 getX()。”——是 x()。" },
        ],
      },
      glossary: ["g.m01-record", "g.m01-enum"],
    },

    // ------------------------------------------------------------------ m01-generics-collections
    {
      id: "m01-generics-collections",
      moduleId: "m01",
      order: 20,
      title: { en: "Generics and collections: PageResponse<T>, Lists, Sets and Maps", zh: "泛型与集合：PageResponse<T>、List、Set 与 Map" },
      depth: "concept",
      estMinutes: 50,
      prereqs: ["m01-classes-records-enums"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The API has three paginated endpoints: the event list, *my registrations*, and (in other services) memories and plans. They all return `{ items, page, size, totalItems, totalPages }`. Writing three nearly identical page classes would triple the code and invite drift. **Generics** let one `PageResponse<T>` serve every item type with full type safety. Underneath, the code relies on collections — and interviewers love to ask how `HashMap` actually works.",
        zh: "API 有三个分页接口：活动列表、*我的报名*，以及（其他服务中的）memories 和 plans。它们都返回 `{ items, page, size, totalItems, totalPages }`。写三个几乎相同的分页类会让代码翻三倍并导致不一致。**泛型（Generics）**让一个 `PageResponse<T>` 以完整的类型安全服务所有元素类型。在底层，代码依赖集合——而面试官很喜欢问 `HashMap` 到底是怎么工作的。",
      },
      prerequisiteKnowledge: {
        en: "Records (previous lesson). The idea of an interface (`List` is an interface; `ArrayList` is one implementation).",
        zh: "Record（上一课）。接口的概念（`List` 是接口；`ArrayList` 是一种实现）。",
      },
      solution: {
        en: "**Generic types.** `PageResponse<T>` is a generic record: `T` is a type parameter, so `PageResponse<GroupEventSummary>` and `PageResponse<MyEventRegistration>` are checked by the compiler. Its factory `public static <T> PageResponse<T> of(Page<?> source, List<T> items)` is a **generic method** (it declares its own `<T>`), and `Page<?>` is an **unbounded wildcard**: the method only reads paging numbers from Spring Data's `Page`, so it does not care about its element type. This lets `GroupEventQueryService` pass a `Page<GroupEvent>` (entities) together with a `List<GroupEventSummary>` (DTOs).\n\n`LocalSingleFlight<K, V>` has two type parameters and a nested generic record `Flight<V>`; `ConcurrentHashMap<K, CompletableFuture<V>>` composes generics. **Type erasure:** at runtime the JVM sees `PageResponse` without `T`; generics are a compile-time check, which is why you cannot write `new T()` or `instanceof List<String>`.\n\n**Collections in the project:**\n\n- `List.of(...)` / `List.copyOf(...)` — **unmodifiable** lists (`RegistrationStatus.ACTIVE_STATUSES`; `ReadRequestValidationException` copies the caller's list so later changes cannot leak in).\n- `Stream.toList()` — returns an unmodifiable list (`listFromDatabase`).\n- `new ArrayList<>()` — mutable, used while collecting validation errors in `ReadQueries`.\n- `EnumSet.allOf(...)` / `EnumSet.of(...)` — a compact bit-set for enum values (`listFromDatabase` builds the status filter).\n- `ConcurrentHashMap` — thread-safe map (`LocalSingleFlight`, `RequestScopedCache`, `CacheLabControls`), taught in Module 02.\n- Caffeine `Cache<Key, Entry>` — a bounded, expiring map (`EventListCache`).\n\n**HashMap internals (generic — the project never subclasses HashMap, but uses hash-based maps everywhere):** an array of buckets; `index = (n - 1) & spread(key.hashCode())`; collisions chain in a linked list that becomes a red-black tree when a bucket exceeds 8 entries (and the table has at least 64 buckets); the table doubles when `size > capacity × loadFactor` (default 0.75). `get` is O(1) on average and relies on `hashCode` to find the bucket and `equals` to find the entry. **`HashSet` is a `HashMap` in disguise**: it stores elements as keys with a shared dummy value. **`ConcurrentHashMap`** (Java 8+) avoids one global lock: reads are lock-free (volatile reads of bins), an empty bin is filled with a CAS, and a non-empty bin is updated while holding that bin's head node's monitor; `putIfAbsent` and `computeIfAbsent` are atomic per key.",
        zh: "**泛型类型。** `PageResponse<T>` 是泛型 Record：`T` 是类型参数，所以 `PageResponse<GroupEventSummary>` 和 `PageResponse<MyEventRegistration>` 都由编译器检查。它的工厂方法 `public static <T> PageResponse<T> of(Page<?> source, List<T> items)` 是**泛型方法**（声明了自己的 `<T>`），而 `Page<?>` 是**无界通配符（unbounded wildcard）**：该方法只从 Spring Data 的 `Page` 读取分页数字，不关心其元素类型。这让 `GroupEventQueryService` 可以把 `Page<GroupEvent>`（实体）和 `List<GroupEventSummary>`（DTO）一起传入。\n\n`LocalSingleFlight<K, V>` 有两个类型参数和一个嵌套的泛型 Record `Flight<V>`；`ConcurrentHashMap<K, CompletableFuture<V>>` 是泛型的组合。**类型擦除（Type erasure）：**运行时 JVM 看到的是没有 `T` 的 `PageResponse`；泛型是编译期检查，所以不能写 `new T()` 或 `instanceof List<String>`。\n\n**项目中的集合：**\n\n- `List.of(...)` / `List.copyOf(...)`——**不可修改**的列表（`RegistrationStatus.ACTIVE_STATUSES`；`ReadRequestValidationException` 复制调用方的列表，防止之后的修改泄漏进来）。\n- `Stream.toList()`——返回不可修改列表（`listFromDatabase`）。\n- `new ArrayList<>()`——可变列表，在 `ReadQueries` 中收集校验错误时使用。\n- `EnumSet.allOf(...)` / `EnumSet.of(...)`——用位集合紧凑存储枚举值（`listFromDatabase` 构建状态过滤条件）。\n- `ConcurrentHashMap`——线程安全的 Map（`LocalSingleFlight`、`RequestScopedCache`、`CacheLabControls`），在模块 02 讲解。\n- Caffeine `Cache<Key, Entry>`——有界、会过期的 Map（`EventListCache`）。\n\n**HashMap 内部原理（通用知识——项目没有继承 HashMap，但到处使用基于哈希的 Map）：**一个桶数组；`index = (n - 1) & spread(key.hashCode())`；冲突时用链表串起来，当一个桶超过 8 个元素（且表至少有 64 个桶）时转为红黑树；当 `size > capacity × loadFactor`（默认 0.75）时表扩容一倍。`get` 平均 O(1)，依赖 `hashCode` 找到桶、依赖 `equals` 找到元素。**`HashSet` 就是伪装的 `HashMap`**：它把元素作为 Key 存储，Value 是一个共享的占位对象。**`ConcurrentHashMap`**（Java 8+）避免了全局锁：读取无锁（对桶的 volatile 读），空桶用 CAS 填充，非空桶在持有该桶头节点监视器锁时更新；`putIfAbsent` 和 `computeIfAbsent` 对每个 Key 都是原子的。",
      },
      sourceRefs: [
        {
          ref: "m01.page-response",
          note: { en: "A generic record plus a generic static factory. `Page<?>` because only `getNumber()`, `getSize()`, `getTotalElements()`, `getTotalPages()` are read. The comment explains the design choice: Spring Data's own `Page` JSON is not a stable contract, so the project defines its own envelope (shared shape with memory-service and plan-service).", zh: "泛型 Record 加泛型静态工厂。用 `Page<?>` 是因为只读取了 `getNumber()`、`getSize()`、`getTotalElements()`、`getTotalPages()`。注释解释了设计选择：Spring Data 自己的 `Page` JSON 不是稳定契约，所以项目定义了自己的信封结构（与 memory-service、plan-service 共享同一形状）。" },
        },
        {
          ref: "m01.query-list-stream",
          note: { en: "Generics, EnumSet and streams in one method: a `Page<GroupEvent>` from the repository becomes a `PageResponse<GroupEventSummary>` via `stream().map(GroupEventSummary::from).toList()`. The `switch` over `EventScope` picks the repository query.", zh: "一个方法里同时有泛型、EnumSet 和 Stream：仓库返回的 `Page<GroupEvent>` 通过 `stream().map(GroupEventSummary::from).toList()` 变成 `PageResponse<GroupEventSummary>`。对 `EventScope` 的 `switch` 选择仓库查询。" },
        },
        {
          ref: "m01.read-validation-ex",
          note: { en: "`List.copyOf(errors)` makes a defensive, unmodifiable copy; the nested record `FieldError` is the element type.", zh: "`List.copyOf(errors)` 做了防御性的不可修改复制；嵌套 Record `FieldError` 是元素类型。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "HashMap.put in pseudo-Java (simplified from the JDK)", zh: "伪 Java 表示的 HashMap.put（从 JDK 简化）" },
          code: `V put(K key, V value) {
    int h = key.hashCode();
    h ^= (h >>> 16);                       // spread high bits into low bits
    int i = (table.length - 1) & h;        // bucket index (length is a power of two)
    for (Node<K,V> e = table[i]; e != null; e = e.next) {
        if (e.hash == h && (e.key == key || key.equals(e.key))) {
            V old = e.value; e.value = value; return old;     // same key: replace
        }
    }
    table[i] = new Node<>(h, key, value, table[i]);           // new entry in the chain
    if (++size > table.length * 0.75) resize();               // double and rehash
    // (real JDK: a chain longer than 8 becomes a red-black tree when length >= 64)
    return null;
}

// HashSet<E> is essentially:
class HashSet<E> { private final HashMap<E, Object> map = new HashMap<>();
    private static final Object PRESENT = new Object();
    boolean add(E e) { return map.put(e, PRESENT) == null; } }`,
        },
      ],
      recall: [
        { prompt: { en: "Why does `PageResponse.of` take `Page<?>` instead of `Page<T>`?", zh: "为什么 `PageResponse.of` 接收 `Page<?>` 而不是 `Page<T>`？" }, answer: { en: "Because the page holds entities (`GroupEvent`) while the items are DTOs (`GroupEventSummary`); the method only reads paging numbers, so the element type of the page is irrelevant.", zh: "因为 page 中是实体（`GroupEvent`），而 items 是 DTO（`GroupEventSummary`）；方法只读取分页数字，page 的元素类型无关紧要。" } },
        { prompt: { en: "Explain how `HashMap.get` finds a value.", zh: "解释 `HashMap.get` 如何找到一个值。" }, answer: { en: "Compute and spread `hashCode()`, mask with `length - 1` to get the bucket, walk the chain or tree comparing hash then `equals`, return the value or null.", zh: "计算并扰动 `hashCode()`，与 `length - 1` 做与运算得到桶，遍历链表或树，先比较 hash 再比较 `equals`，返回值或 null。" } },
        { prompt: { en: "What is HashSet built on?", zh: "HashSet 基于什么实现？" }, answer: { en: "A HashMap whose keys are the set's elements and whose values are one shared dummy object.", zh: "一个 HashMap，Key 是集合元素，Value 是一个共享的占位对象。" } },
      ],
      quizIds: ["q.m01.list-of-add", "q.m01.wildcard-why", "q.m01.hashmap-internals"],
      interviewIds: ["q.m01.hashmap-interview"],
      summary: {
        keyPoints: [
          { en: "Generics are compile-time type checks; erased at runtime.", zh: "泛型是编译期类型检查；运行时被擦除。" },
          { en: "`Page<?>`: use a wildcard when you do not care about the element type.", zh: "`Page<?>`：不关心元素类型时使用通配符。" },
          { en: "List.of / List.copyOf / Stream.toList return unmodifiable lists.", zh: "List.of / List.copyOf / Stream.toList 返回不可修改列表。" },
          { en: "HashMap: buckets, hash spreading, chains → trees, resize at 0.75; HashSet wraps HashMap.", zh: "HashMap：桶、哈希扰动、链表 → 树、0.75 时扩容；HashSet 包装 HashMap。" },
        ],
        misconceptions: [
          { en: "\"List.of returns an ArrayList.\" — It returns an unmodifiable list; `add` throws UnsupportedOperationException.", zh: "“List.of 返回 ArrayList。”——它返回不可修改列表；`add` 会抛出 UnsupportedOperationException。" },
          { en: "\"ConcurrentHashMap locks the whole map.\" — That was Hashtable; CHM uses CAS and per-bin locking.", zh: "“ConcurrentHashMap 会锁住整个 Map。”——那是 Hashtable；CHM 使用 CAS 和按桶加锁。" },
        ],
      },
      glossary: ["g.m01-generics", "g.m01-type-erasure"],
    },

    // ------------------------------------------------------------------ m01-equals-hashcode
    {
      id: "m01-equals-hashcode",
      moduleId: "m01",
      order: 30,
      title: { en: "equals and hashCode: cache keys, records and JPA entities", zh: "equals 与 hashCode：缓存 Key、Record 与 JPA 实体" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m01-generics-collections"],
      goals: ["intermediate", "l4", "mastery"],
      businessProblem: {
        en: "The event list cache stores one page per query `(scope, status, page, size)`. If two equal queries produced different keys, every request would miss the cache and hit PostgreSQL; if two different queries produced equal keys, one user would see another query's page. **Map keys are only as correct as their `equals` and `hashCode`.**",
        zh: "活动列表缓存为每个查询 `(scope, status, page, size)` 存一页。如果两个相同的查询生成不同的 Key，每个请求都会缓存未命中并打到 PostgreSQL；如果两个不同的查询生成相同的 Key，用户就会看到另一个查询的结果页。**Map 的 Key 是否正确，完全取决于它的 `equals` 和 `hashCode`。**",
      },
      prerequisiteKnowledge: {
        en: "HashMap internals from the previous lesson: `hashCode` picks the bucket, `equals` picks the entry.",
        zh: "上一课的 HashMap 原理：`hashCode` 选桶，`equals` 选元素。",
      },
      naive: {
        explanation: {
          en: "A class used as a key that overrides `equals` but not `hashCode` (or uses mutable fields in them) breaks the map silently.",
          zh: "作为 Key 的类只重写了 `equals` 而没有重写 `hashCode`（或者在其中使用可变字段），会悄无声息地破坏 Map。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Broken key (NOT project code)", zh: "错误的 Key（非项目代码）" },
          code: `class ListKey {
    String scope; int page;                       // mutable fields
    @Override public boolean equals(Object o) {   // equals overridden...
        return o instanceof ListKey k && k.scope.equals(scope) && k.page == page;
    }
    // ...hashCode NOT overridden: identity hash, so equal keys land in different buckets
}
Map<ListKey, String> cache = new HashMap<>();
ListKey a = new ListKey(); a.scope = "upcoming"; a.page = 0;
cache.put(a, "page0");
ListKey b = new ListKey(); b.scope = "upcoming"; b.page = 0;
cache.get(b);       // null — different hashCode, almost certainly a different bucket
a.page = 1;         // mutating a stored key: now even cache.get(a) may fail`,
        },
      },
      solution: {
        en: "**The contract:** if `a.equals(b)` then `a.hashCode() == b.hashCode()`; `equals` must be reflexive, symmetric, transitive and consistent; and a key's hash must not change while it is in a hash-based collection.\n\n**What the project does:** it never hand-writes `equals`/`hashCode`. A search of every `.java` file under `Project/Backend` finds **no** override. Instead, every map or cache key is a **record**, whose `equals`/`hashCode` are generated from all components and whose components are final:\n\n- `RequestScopedCache.Key(String resource, String id)` — the key of the per-request L0 map.\n- `EventListCache.Key(EventScope scope, GroupEventStatus status, int page, int size)` — the Caffeine key of a list page.\n- `LocalSingleFlight<UUID, …>` — the in-flight map is keyed by `UUID`, which implements value equality.\n\nThat is the simplest correct answer: **use immutable value types as keys.**\n\n**JPA entities (`GroupEvent`, `EventRegistration`) do not override `equals`/`hashCode`.** They therefore use **identity** equality (`Object.equals`). That is safe *in this code base* because entities are never put in `HashSet`s or used as map keys, and comparisons are done by id (`getId()`) or in SQL. If you ever needed entity equality, the common rules are: base it on an immutable business key or the id; here the id is a `UUID` assigned **in the constructor** (`UUID.randomUUID()`), not by the database, so an id-based `equals` would be stable from creation — but it does not exist today, and you should say so.",
        zh: "**契约：**如果 `a.equals(b)`，则 `a.hashCode() == b.hashCode()`；`equals` 必须满足自反、对称、传递和一致；并且 Key 在哈希集合中时，其哈希值不能改变。\n\n**项目的做法：**从不手写 `equals`/`hashCode`。搜索 `Project/Backend` 下所有 `.java` 文件，找**不到**任何重写。相反，每个 Map 或缓存的 Key 都是 **Record**，其 `equals`/`hashCode` 由所有组件生成，且组件都是 final：\n\n- `RequestScopedCache.Key(String resource, String id)`——每请求 L0 Map 的 Key。\n- `EventListCache.Key(EventScope scope, GroupEventStatus status, int page, int size)`——列表页的 Caffeine Key。\n- `LocalSingleFlight<UUID, …>`——进行中 Map 以 `UUID` 为 Key，`UUID` 实现了值相等。\n\n这就是最简单的正确答案：**用不可变值类型做 Key。**\n\n**JPA 实体（`GroupEvent`、`EventRegistration`）没有重写 `equals`/`hashCode`。** 因此它们使用**身份**相等（`Object.equals`）。在*这个代码库中*这是安全的，因为实体从不放入 `HashSet` 或作为 Map Key，比较都通过 id（`getId()`）或在 SQL 中完成。如果将来需要实体相等，常见规则是：基于不可变的业务键或 id；这里 id 是**在构造器中**分配的 `UUID`（`UUID.randomUUID()`），不是数据库生成的，所以基于 id 的 `equals` 从创建起就是稳定的——但它现在并不存在，你应该如实说明。",
      },
      sourceRefs: [
        {
          ref: "m01.list-cache-key",
          note: { en: "Two private records: `Key` (the normalized query) and `Entry` (the page plus the epoch it was built under). Record equality means two requests with the same scope, status, page and size share one cache entry.", zh: "两个私有 Record：`Key`（规范化的查询）和 `Entry`（结果页加上构建时的 epoch）。Record 的相等性意味着 scope、status、page、size 相同的两个请求共享同一个缓存条目。" },
        },
        {
          ref: "m01.request-scoped-key",
          note: { en: "`Key(String resource, String id)` is used in a `ConcurrentHashMap<Key, Object>` stored as a request attribute. A sentinel `ABSENT` object represents a remembered \"not found\", because `ConcurrentHashMap` does not allow null values.", zh: "`Key(String resource, String id)` 用在存为请求属性的 `ConcurrentHashMap<Key, Object>` 中。哨兵对象 `ABSENT` 表示记住的“未找到”，因为 `ConcurrentHashMap` 不允许 null 值。" },
        },
        {
          ref: "m01.group-event-ctor",
          note: { en: "The id is assigned in the constructor with `UUID.randomUUID()` (not generated by the database). Relevant if you ever add id-based `equals`: the id never changes after construction.", zh: "id 在构造器中用 `UUID.randomUUID()` 分配（不是数据库生成）。如果将来要加基于 id 的 `equals`，这一点很重要：id 在构造后永不改变。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "If you ever need entity equality (hypothetical, not in the project)", zh: "如果将来需要实体相等（假设，项目中没有）" },
          code: `@Override public boolean equals(Object o) {
    if (this == o) return true;
    if (!(o instanceof EventRegistration other)) return false;   // careful with Hibernate proxies
    return id != null && id.equals(other.getId());               // id is assigned in the constructor
}
@Override public int hashCode() { return getClass().hashCode(); } // stable across state changes`,
        },
      ],
      recall: [
        { prompt: { en: "State the equals/hashCode contract in one sentence.", zh: "用一句话说明 equals/hashCode 契约。" }, answer: { en: "Equal objects must have equal hash codes, and a key's equality and hash must not change while it is inside a hash-based collection.", zh: "相等的对象必须有相等的哈希码，并且 Key 在哈希集合中时，其相等性和哈希值都不能改变。" } },
        { prompt: { en: "Do `GroupEvent` and `EventRegistration` override equals? Why is that acceptable here?", zh: "`GroupEvent` 和 `EventRegistration` 重写了 equals 吗？为什么在这里可以接受？" }, answer: { en: "No; they use identity equality. It is acceptable because they are never used as keys or in sets; comparisons use ids or SQL.", zh: "没有；它们使用身份相等。可以接受是因为它们从不作为 Key 或放入 Set；比较使用 id 或 SQL。" } },
      ],
      quizIds: ["q.m01.broken-key", "q.m01.record-equals"],
      interviewIds: ["q.m01.entity-equals-interview"],
      summary: {
        keyPoints: [
          { en: "Equal ⇒ same hash; never mutate a stored key.", zh: "相等 ⇒ 哈希相同；绝不修改已存入的 Key。" },
          { en: "Project rule in practice: keys are records (or UUID).", zh: "项目中的实际做法：Key 都是 Record（或 UUID）。" },
          { en: "No equals/hashCode override exists in the backend; entities use identity.", zh: "后端中没有任何 equals/hashCode 重写；实体使用身份相等。" },
        ],
        misconceptions: [
          { en: "\"Overriding equals is enough.\" — Without hashCode, hash-based lookups fail.", zh: "“重写 equals 就够了。”——不重写 hashCode，基于哈希的查找会失败。" },
          { en: "\"This project has a careful equals on its JPA entities.\" — It has none; do not invent one in an interview.", zh: "“这个项目在 JPA 实体上写了严谨的 equals。”——根本没有；面试时不要编造。" },
        ],
      },
      glossary: ["g.m01-hashcode-contract"],
    },

    // ------------------------------------------------------------------ m01-exceptions-optional
    {
      id: "m01-exceptions-optional",
      moduleId: "m01",
      order: 40,
      title: { en: "Exceptions and Optional: turning failures into honest answers", zh: "异常与 Optional：把失败变成诚实的答复" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m01-classes-records-enums"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "A join can fail in very different ways: the event does not exist (404), it is full (409 FULL), Redis timed out and **the outcome is unknown** (503 UNKNOWN), or the seat counter is missing and **nothing happened** (503 NOT_EXECUTED). The user must see a different message for each, and the frontend must react differently (retry vs. read status vs. give up). If all of these were a generic `RuntimeException(\"error\")`, that information would be lost.",
        zh: "报名可能以截然不同的方式失败：活动不存在（404）、已满（409 FULL）、Redis 超时且**结果未知**（503 UNKNOWN），或座位计数器缺失且**什么都没发生**（503 NOT_EXECUTED）。用户必须看到不同的提示，前端也必须做出不同反应（重试 vs 读取状态 vs 放弃）。如果这些都是一个笼统的 `RuntimeException(\"error\")`，这些信息就丢失了。",
      },
      prerequisiteKnowledge: {
        en: "Enums and records (lesson 1). Know the difference between checked exceptions (must be declared or caught, e.g. `IOException`) and unchecked ones (`RuntimeException` and subclasses).",
        zh: "枚举和 Record（第 1 课）。了解受检异常（必须声明或捕获，如 `IOException`）和非受检异常（`RuntimeException` 及其子类）的区别。",
      },
      solution: {
        en: "**A small, typed exception vocabulary in `service/`.** Every domain exception extends `RuntimeException` (unchecked), so it can travel through lambdas (`TransactionTemplate.execute`, `orElseThrow`) and Spring proxies without `throws` clauses, and is turned into HTTP by **one** place, `GroupEventExceptionHandler` (Module 03):\n\n| Exception | Carries | HTTP |\n|---|---|---|\n| `EventNotFoundException` | — | 404 `EVENT_NOT_FOUND` |\n| `EventRegistrationException` | `EventJoinReason` enum (CANCELLED/NOT_OPEN/CLOSED/FULL) | 409, `code` = reason |\n| `RedisAdmissionUnavailableException` | `AdmissionOutcome` (UNKNOWN for a join, null for a read) | 503 + `Retry-After` |\n| `SeatCounterNotReadyException` | always `NOT_EXECUTED` | 503 |\n| `EventRegistrationValidationException`, `GroupEventValidationException` | `field` | 400 `VALIDATION_ERROR` |\n| `ReadRequestValidationException` | `List<FieldError>` | 400 with every invalid field |\n\nDesign details worth noticing: exceptions **carry data as typed fields** (an enum, a field name), never as text to be parsed; `RedisAdmissionUnavailableException` has a **private constructor plus a static factory** `forRead(...)` so the two meanings (join vs read) cannot be confused; the **cause is preserved** (`super(message, cause)`) for logs; `GroupEventValidationException extends IllegalArgumentException` (still unchecked).\n\n**Classifying by type, walking the cause chain.** In notification-service, `FailureClassifier.classify(Throwable)` loops `for (Throwable t = failure; t != null; t = t.getCause())` and uses `instanceof` (and SQLSTATE codes) to decide INFRASTRUCTURE vs PERMANENT_BUSINESS vs BOUNDED_TRANSIENT — because a JDBC timeout arrives wrapped in Spring and listener exceptions.\n\n**Catch narrowly.** `EventRegistrationService#admit` catches only `RedisConnectionFailureException | QueryTimeoutException` (a multi-catch) — the two failures that make the outcome unknown — and lets everything else propagate.\n\n**Optional** is for *return values that may be absent*. Spring Data derived queries return `Optional<EventRegistration>` (`findByEventIdAndParticipantSubjectAndStatusIn`), and the service reads them with `isPresent()/get()`, `orElseThrow(EventNotFoundException::new)` (a method reference to a constructor) and `map(GroupEventDetail::from)`. `EventScope.fromWire` returns `Optional<EventScope>`, consumed with `orElseGet(() -> { errors.add(...); return UPCOMING; })` so an invalid value is recorded *and* a placeholder keeps validation going to report every invalid field at once.\n\nOne honest code-review note: `getMyRegistrationStatus` checks `latest != null && latest.isPresent()`. A repository method returning `Optional` should never return `null`, so the null check is defensive noise (it guards mocked repositories in unit tests). Optional is not meant for fields or parameters.",
        zh: "**`service/` 中小而有类型的异常词汇表。** 每个领域异常都继承 `RuntimeException`（非受检），因此可以穿过 lambda（`TransactionTemplate.execute`、`orElseThrow`）和 Spring 代理而无需 `throws` 子句，并由**唯一**的地方 `GroupEventExceptionHandler`（模块 03）转换为 HTTP：\n\n| 异常 | 携带 | HTTP |\n|---|---|---|\n| `EventNotFoundException` | — | 404 `EVENT_NOT_FOUND` |\n| `EventRegistrationException` | `EventJoinReason` 枚举（CANCELLED/NOT_OPEN/CLOSED/FULL） | 409，`code` = reason |\n| `RedisAdmissionUnavailableException` | `AdmissionOutcome`（报名为 UNKNOWN，读取为 null） | 503 + `Retry-After` |\n| `SeatCounterNotReadyException` | 始终 `NOT_EXECUTED` | 503 |\n| `EventRegistrationValidationException`、`GroupEventValidationException` | `field` | 400 `VALIDATION_ERROR` |\n| `ReadRequestValidationException` | `List<FieldError>` | 400，列出所有非法字段 |\n\n值得注意的设计细节：异常**以有类型的字段携带数据**（一个枚举、一个字段名），而不是需要解析的文本；`RedisAdmissionUnavailableException` 有一个**私有构造器加静态工厂** `forRead(...)`，让两种含义（报名 vs 读取）不会混淆；**保留 cause**（`super(message, cause)`）便于日志；`GroupEventValidationException extends IllegalArgumentException`（仍是非受检）。\n\n**按类型分类，沿 cause 链遍历。** 在 notification-service 中，`FailureClassifier.classify(Throwable)` 用 `for (Throwable t = failure; t != null; t = t.getCause())` 循环，并用 `instanceof`（以及 SQLSTATE 码）判断是 INFRASTRUCTURE、PERMANENT_BUSINESS 还是 BOUNDED_TRANSIENT——因为 JDBC 超时会被 Spring 和监听器异常层层包装。\n\n**精确捕获。** `EventRegistrationService#admit` 只捕获 `RedisConnectionFailureException | QueryTimeoutException`（多重捕获）——这两种失败会让结果变得未知——其他异常一律向上传播。\n\n**Optional** 用于*可能不存在的返回值*。Spring Data 派生查询返回 `Optional<EventRegistration>`（`findByEventIdAndParticipantSubjectAndStatusIn`），服务用 `isPresent()/get()`、`orElseThrow(EventNotFoundException::new)`（引用构造器的方法引用）和 `map(GroupEventDetail::from)` 来读取。`EventScope.fromWire` 返回 `Optional<EventScope>`，通过 `orElseGet(() -> { errors.add(...); return UPCOMING; })` 消费，这样非法值既被记录下来，又用占位值让校验继续进行，从而一次报告所有非法字段。\n\n一个诚实的代码审查意见：`getMyRegistrationStatus` 检查了 `latest != null && latest.isPresent()`。返回 `Optional` 的仓库方法不应返回 `null`，所以这个 null 检查是防御性噪音（它是为了单元测试中被 Mock 的仓库）。Optional 不应用于字段或参数。",
      },
      sourceRefs: [
        {
          ref: "m01.redis-unavailable-ex",
          note: { en: "Two meanings, one class: the public constructor means \"a join failed, outcome UNKNOWN\"; the static factory `forRead` means \"a read failed, no outcome\". The private constructor prevents any third combination.", zh: "一个类、两种含义：public 构造器表示“报名失败，结果 UNKNOWN”；静态工厂 `forRead` 表示“读取失败，没有结果”。私有构造器防止出现第三种组合。" },
        },
        {
          ref: "m01.registration-exception",
          note: { en: "The business reason is an enum field, so the handler can write `ex.getReason().name()` as the `code` — no string parsing.", zh: "业务原因是枚举字段，所以处理器可以直接把 `ex.getReason().name()` 作为 `code`——无需解析字符串。" },
        },
        {
          ref: "m01.failure-classifier",
          note: { en: "Walking the cause chain with `getCause()`; the `t.getCause() == t ? null : …` guard stops a self-referencing cause from looping forever. Order matters: infrastructure first, because it can be wrapped by anything.", zh: "用 `getCause()` 沿 cause 链遍历；`t.getCause() == t ? null : …` 防止自引用的 cause 导致死循环。顺序很重要：先判断基础设施问题，因为它可能被任何东西包装。" },
        },
        {
          ref: "m01.reg-repo-optional",
          note: { en: "Derived query methods: Spring Data builds the SQL from the method name. Returning `Optional` documents that \"no row\" is a normal outcome.", zh: "派生查询方法：Spring Data 根据方法名生成 SQL。返回 `Optional` 表明“没有行”是正常结果。" },
        },
        {
          ref: "m01.status-read",
          note: { en: "Optional in action: PostgreSQL first (`registration.isPresent()`), then Redis (`isAdmitted`), then the latest row for a terminal FAILED. Notice the narrow multi-catch that turns a Redis failure into `RedisAdmissionUnavailableException.forRead`.", zh: "Optional 的实际使用：先查 PostgreSQL（`registration.isPresent()`），再查 Redis（`isAdmitted`），最后查最新一行看是否为终态 FAILED。注意精确的多重捕获，把 Redis 失败转为 `RedisAdmissionUnavailableException.forRead`。" },
        },
        {
          ref: "m01.read-queries-scope",
          note: { en: "`Optional.orElseGet` with a side effect: record the error, return a placeholder so the other parameters are still validated.", zh: "带副作用的 `Optional.orElseGet`：记录错误，返回占位值，以便继续校验其他参数。" },
        },
      ],
      tradeoffs: [
        { option: { en: "Unchecked domain exceptions + one handler (project)", zh: "非受检领域异常 + 一个处理器（本项目）" }, pros: { en: "Clean signatures, works through lambdas and proxies, one mapping table to HTTP.", zh: "签名干净，可穿过 lambda 和代理，只有一张到 HTTP 的映射表。" }, cons: { en: "The compiler does not force callers to handle them; tests must cover the mapping.", zh: "编译器不会强制调用方处理；需要测试覆盖映射。" } },
        { option: { en: "Checked exceptions", zh: "受检异常" }, pros: { en: "Compiler-enforced handling.", zh: "编译器强制处理。" }, cons: { en: "Do not compose with `Supplier`/`Function` lambdas; leak through every layer.", zh: "无法与 `Supplier`/`Function` lambda 组合；会污染每一层。" } },
      ],
      recall: [
        { prompt: { en: "Why do the domain exceptions extend RuntimeException?", zh: "为什么领域异常都继承 RuntimeException？" }, answer: { en: "So they pass through lambdas (TransactionTemplate, orElseThrow) and Spring proxies without throws clauses, and are mapped in one @RestControllerAdvice.", zh: "这样它们可以穿过 lambda（TransactionTemplate、orElseThrow）和 Spring 代理而无需 throws 子句，并在一个 @RestControllerAdvice 中统一映射。" } },
        { prompt: { en: "Which two exceptions does `admit` catch, and why only those?", zh: "`admit` 捕获哪两个异常？为什么只捕获它们？" }, answer: { en: "`RedisConnectionFailureException` and `QueryTimeoutException`: they mean the script may or may not have run, so the outcome is UNKNOWN (503). Other failures are bugs and must propagate.", zh: "`RedisConnectionFailureException` 和 `QueryTimeoutException`：它们意味着脚本可能执行也可能没执行，结果为 UNKNOWN（503）。其他失败是 bug，必须向上传播。" } },
        { prompt: { en: "Where should Optional be used?", zh: "Optional 应该用在哪里？" }, answer: { en: "As a return type for a value that may be absent; not as a field or parameter, and an Optional-returning method must never return null.", zh: "作为可能不存在的值的返回类型；不要用作字段或参数，返回 Optional 的方法绝不能返回 null。" } },
      ],
      quizIds: ["q.m01.exception-mapping", "q.m01.optional-misuse"],
      summary: {
        keyPoints: [
          { en: "Typed, unchecked domain exceptions carry enums/fields, mapped to HTTP in one place.", zh: "有类型的非受检领域异常携带枚举/字段，在一个地方映射为 HTTP。" },
          { en: "Catch narrowly; preserve the cause; classify by walking getCause().", zh: "精确捕获；保留 cause；沿 getCause() 分类。" },
          { en: "Optional for absent return values: orElseThrow, map, orElseGet.", zh: "Optional 用于可能不存在的返回值：orElseThrow、map、orElseGet。" },
        ],
        misconceptions: [
          { en: "\"503 always means nothing happened.\" — UNKNOWN means the script may have run; NOT_EXECUTED means it did not.", zh: "“503 总是表示什么都没发生。”——UNKNOWN 表示脚本可能已执行；NOT_EXECUTED 表示没有执行。" },
          { en: "\"Catch Exception to be safe.\" — It hides bugs and erases the distinction the API needs.", zh: "“为了保险捕获 Exception。”——这会掩盖 bug，并抹掉 API 需要的区分。" },
        ],
      },
      glossary: ["g.m01-unchecked-exception", "g.m01-optional"],
    },

    // ------------------------------------------------------------------ m01-streams-immutability
    {
      id: "m01-streams-immutability",
      moduleId: "m01",
      order: 50,
      title: { en: "Streams, lambdas and immutability", zh: "Stream、Lambda 与不可变性" },
      depth: "concept",
      estMinutes: 30,
      prereqs: ["m01-generics-collections"],
      goals: ["intermediate", "l4", "mastery"],
      businessProblem: {
        en: "The read API converts pages of entities into DTOs, and the error handler converts validation errors into JSON arrays. Many threads serve these requests at once, and cached values (L1, L2) are shared between them. Code that transforms data **without mutating shared state** is easier to read and is safe to share between threads.",
        zh: "读取 API 把实体分页转换为 DTO，错误处理器把校验错误转换为 JSON 数组。许多线程同时处理这些请求，而缓存值（L1、L2）在它们之间共享。**不修改共享状态**地转换数据，代码更易读，也能安全地在线程间共享。",
      },
      prerequisiteKnowledge: {
        en: "Generics and collections (lesson 2). A lambda is an anonymous function: `x -> x + 1`; a method reference is a short form: `GroupEventSummary::from`.",
        zh: "泛型与集合（第 2 课）。Lambda 是匿名函数：`x -> x + 1`；方法引用是简写形式：`GroupEventSummary::from`。",
      },
      solution: {
        en: "**Streams** describe *what* to compute: `page.getContent().stream().map(GroupEventSummary::from).toList()` (in `listFromDatabase`) and `ex.getBindingResult().getFieldErrors().stream().map(error -> Map.of(...)).toList()` (in `GroupEventExceptionHandler`). Both are pure transformations: no external state is modified inside the lambda, and `toList()` returns an **unmodifiable** list. Streams are lazy (nothing runs until the terminal operation) and single-use.\n\n**Lambdas as behaviour parameters** are everywhere: `transactionTemplate.execute(status -> { … })` passes the transactional work; `LocalSingleFlight.execute(key, wait, () -> loader…)` passes a `Supplier<V>`; `Optional.orElseThrow(EventNotFoundException::new)` passes a constructor reference. A lambda can only capture **effectively final** local variables — a compiler rule that stops it from mutating locals behind your back.\n\n**Immutability in the project:**\n\n- Records: `CacheEnvelope` (\"a typed, versioned wrapper around an immutable payload\"), `EventDetailStatic`, `EventEnvelope` (\"Immutable and already validated\").\n- `final` fields assigned once in constructors (every service and controller).\n- `java.time.Instant` is immutable; entities call `now.truncatedTo(ChronoUnit.MICROS)` to match PostgreSQL's microsecond precision.\n- `RequestScopedCache` states the rule explicitly: \"Values must be immutable\", because cached values are shared.\n\n**Shallow vs deep.** A record's fields are final, but a `List` field can still be mutable. `ReadRequestValidationException` defends with `List.copyOf`. `PageResponse(List<T> items, …)` does **not** copy — it relies on callers passing `toList()` results, which are unmodifiable. That is a convention, not a guarantee; a compact constructor with `items = List.copyOf(items)` would make it one.",
        zh: "**Stream** 描述*要计算什么*：`page.getContent().stream().map(GroupEventSummary::from).toList()`（在 `listFromDatabase` 中）和 `ex.getBindingResult().getFieldErrors().stream().map(error -> Map.of(...)).toList()`（在 `GroupEventExceptionHandler` 中）。两者都是纯转换：lambda 内不修改外部状态，`toList()` 返回**不可修改**列表。Stream 是惰性的（直到终端操作才执行），且只能使用一次。\n\n**Lambda 作为行为参数**随处可见：`transactionTemplate.execute(status -> { … })` 传入事务中的工作；`LocalSingleFlight.execute(key, wait, () -> loader…)` 传入 `Supplier<V>`；`Optional.orElseThrow(EventNotFoundException::new)` 传入构造器引用。Lambda 只能捕获**事实上 final（effectively final）**的局部变量——这是编译器规则，防止它在背后修改局部变量。\n\n**项目中的不可变性：**\n\n- Record：`CacheEnvelope`（“对不可变负载的有类型、带版本的包装”）、`EventDetailStatic`、`EventEnvelope`（“不可变且已校验”）。\n- 在构造器中只赋值一次的 `final` 字段（每个 service 和 controller）。\n- `java.time.Instant` 是不可变的；实体调用 `now.truncatedTo(ChronoUnit.MICROS)` 以匹配 PostgreSQL 的微秒精度。\n- `RequestScopedCache` 明确写出规则：“Values must be immutable”，因为缓存值是共享的。\n\n**浅层 vs 深层。** Record 的字段是 final，但 `List` 字段仍可能是可变的。`ReadRequestValidationException` 用 `List.copyOf` 防御。`PageResponse(List<T> items, …)` **没有**复制——它依赖调用方传入 `toList()` 的结果（不可修改）。这只是约定，不是保证；用紧凑构造器写 `items = List.copyOf(items)` 才能成为保证。",
      },
      sourceRefs: [
        { ref: "m01.query-list-stream", note: { en: "A pure stream pipeline: map each entity with a static factory method reference, collect to an unmodifiable list.", zh: "纯 Stream 管道：用静态工厂方法引用映射每个实体，收集为不可修改列表。" } },
        { ref: "m01.page-response", note: { en: "Shallow immutability: `items` is final but not copied. Safe today because callers pass `toList()` results.", zh: "浅层不可变：`items` 是 final 但没有被复制。目前安全，是因为调用方传入的是 `toList()` 的结果。" } },
        { ref: "m01.event-envelope", note: { en: "An immutable, validated value: once an `EventEnvelope` exists, every required field is present, so downstream code never re-checks.", zh: "不可变、已校验的值：一旦 `EventEnvelope` 存在，所有必需字段都已就位，下游代码无需再次检查。" } },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Effectively final and a stream side-effect bug (NOT project code)", zh: "事实上 final 与 Stream 副作用 bug（非项目代码）" },
          code: `int count = 0;
events.forEach(e -> count++);          // does not compile: count is not effectively final

List<String> titles = new ArrayList<>();
events.parallelStream().forEach(e -> titles.add(e.title()));   // compiles, but ArrayList is not thread-safe
List<String> safe = events.stream().map(GroupEvent::getTitle).toList();  // correct: no shared mutation`,
        },
      ],
      recall: [
        { prompt: { en: "Is the list returned by `Stream.toList()` modifiable?", zh: "`Stream.toList()` 返回的列表可修改吗？" }, answer: { en: "No, it is unmodifiable.", zh: "不可以，它是不可修改的。" } },
        { prompt: { en: "Why must values in a shared cache be immutable?", zh: "为什么共享缓存中的值必须不可变？" }, answer: { en: "Several threads and requests read the same instance; a mutation by one would be visible (or half-visible) to others without synchronization.", zh: "多个线程和请求读取同一个实例；一个线程的修改会在没有同步的情况下被其他线程看到（或部分看到）。" } },
      ],
      quizIds: ["q.m01.stream-tolist", "q.m01.effectively-final"],
      summary: {
        keyPoints: [
          { en: "Streams: lazy, single-use, side-effect-free transformations; toList() is unmodifiable.", zh: "Stream：惰性、一次性、无副作用的转换；toList() 不可修改。" },
          { en: "Lambdas pass behaviour (transactions, loaders); they capture only effectively final locals.", zh: "Lambda 传递行为（事务、加载器）；只捕获事实上 final 的局部变量。" },
          { en: "Shared/cached values must be immutable; records are only shallowly immutable.", zh: "共享/缓存的值必须不可变；Record 只是浅层不可变。" },
        ],
        misconceptions: [
          { en: "\"parallelStream makes it faster and safe.\" — It needs thread-safe, side-effect-free operations.", zh: "“parallelStream 更快也更安全。”——它需要线程安全、无副作用的操作。" },
        ],
      },
      glossary: ["g.m01-immutability"],
    },

    // ------------------------------------------------------------------ m01-di-oop-patterns
    {
      id: "m01-di-oop-patterns",
      moduleId: "m01",
      order: 60,
      title: { en: "Constructor injection and OOP patterns in the services", zh: "服务中的构造器注入与面向对象模式" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m01-exceptions-optional"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "`EventRegistrationService` needs two repositories, a clock, a transaction manager, the Redis seat store, a metrics registry and the domain outbox recorder. Tests need to replace the clock, mock Redis failures and turn the outbox off. If the service created its own dependencies with `new`, none of that would be possible. How should a class *receive* what it needs?",
        zh: "`EventRegistrationService` 需要两个仓库、一个时钟、一个事务管理器、Redis 座位存储、一个指标注册表和领域 Outbox 记录器。测试需要替换时钟、模拟 Redis 故障、关闭 Outbox。如果服务自己用 `new` 创建依赖，这些都做不到。一个类应该如何*接收*它需要的东西？",
      },
      prerequisiteKnowledge: {
        en: "Classes, interfaces and constructors. The Spring container is explained fully in Module 03 (`m03-ioc-beans`); here we focus on the Java side.",
        zh: "类、接口和构造器。Spring 容器会在模块 03（`m03-ioc-beans`）中完整讲解；这里关注 Java 层面。",
      },
      solution: {
        en: "**Constructor injection.** Every service and controller declares its dependencies as `private final` fields and receives them in the constructor (`GroupEventController` takes four services). Benefits: dependencies are explicit, the object is fully initialised and immutable after construction, there is no reflection on private fields, and a plain unit test can call `new EventRegistrationService(…)` with fakes.\n\n**Choosing among constructors.** `EventRegistrationService` has two public constructors: a 6-argument one documented \"Without domain events (the behaviour before the domain outbox existed)\" that delegates with `DomainOutboxRecorder.disabled()`, and a 7-argument one marked `@Autowired` — that annotation is how Spring knows which one to use when there are several.\n\n**Patterns you can name in an interview, with real examples:**\n\n- **Null Object:** `DomainOutboxRecorder.disabled()` returns a recorder whose methods do nothing, so the service never writes `if (outbox != null)`.\n- **Static factory methods:** `MyRegistrationStatusResponse.queued()`, `CacheEnvelope.positive(...)` / `negative(...)`, `EventRegistration.failed(...)` — named constructors that make intent obvious.\n- **Dependency on an abstraction for time:** a `Clock` bean (`ClockConfig` returns `Clock.systemUTC()`); every \"now\" comes from `clock.instant()`, and the same clock is passed to the Lua script as `ARGV[3]`, so Redis and PostgreSQL apply the registration window with the same time source. Tests inject a fixed clock.\n- **Template method / callback:** `TransactionTemplate.execute(callback)` runs your lambda inside begin/commit/rollback.\n- **Composition over inheritance:** the private record `Meters` wraps a `MeterRegistry` to build tagged counters; services *have* collaborators rather than extending base classes.\n- **Encapsulated state machine:** `EventRegistration.confirm()` / `failAgain()` guard transitions inside the entity.\n- **Strategy-like enums:** `FailureClassifier.Kind` decides which retry policy applies.",
        zh: "**构造器注入。** 每个 service 和 controller 都把依赖声明为 `private final` 字段，并通过构造器接收（`GroupEventController` 接收四个 service）。好处：依赖显式、对象在构造后完全初始化且不可变、无需对私有字段做反射、普通单元测试可以用假对象调用 `new EventRegistrationService(…)`。\n\n**在多个构造器中选择。** `EventRegistrationService` 有两个 public 构造器：一个 6 参数构造器，注释为“Without domain events（domain outbox 出现之前的行为）”，它用 `DomainOutboxRecorder.disabled()` 委托；另一个是标注了 `@Autowired` 的 7 参数构造器——当有多个构造器时，Spring 正是靠这个注解知道该用哪一个。\n\n**面试中可以举出真实例子的模式：**\n\n- **空对象模式（Null Object）：**`DomainOutboxRecorder.disabled()` 返回一个方法什么都不做的记录器，所以服务里从不需要写 `if (outbox != null)`。\n- **静态工厂方法：**`MyRegistrationStatusResponse.queued()`、`CacheEnvelope.positive(...)` / `negative(...)`、`EventRegistration.failed(...)`——有名字的构造方式，意图一目了然。\n- **依赖时间的抽象：**一个 `Clock` Bean（`ClockConfig` 返回 `Clock.systemUTC()`）；所有“现在”都来自 `clock.instant()`，同一个时钟还作为 `ARGV[3]` 传给 Lua 脚本，所以 Redis 和 PostgreSQL 用同一个时间源判断报名窗口。测试注入固定时钟。\n- **模板方法 / 回调：**`TransactionTemplate.execute(callback)` 在 begin/commit/rollback 之间运行你的 lambda。\n- **组合优于继承：**私有 Record `Meters` 包装 `MeterRegistry` 来构建带标签的计数器；服务*拥有*协作者，而不是继承基类。\n- **封装的状态机：**`EventRegistration.confirm()` / `failAgain()` 在实体内部守护状态转换。\n- **类似策略的枚举：**`FailureClassifier.Kind` 决定适用哪种重试策略。",
      },
      sourceRefs: [
        { ref: "m01.reg-service-ctors", note: { en: "Two constructors; the one Spring uses is marked `@Autowired`. The first delegates with a Null Object (`DomainOutboxRecorder.disabled()`). All fields are `final` and set once; the `TransactionTemplate` is built from the injected `PlatformTransactionManager`.", zh: "两个构造器；Spring 使用的那个标注了 `@Autowired`。第一个用空对象（`DomainOutboxRecorder.disabled()`）委托。所有字段都是 `final`，只赋值一次；`TransactionTemplate` 由注入的 `PlatformTransactionManager` 构建。" } },
        { ref: "m01.outbox-disabled", note: { en: "The Null Object: a recorder built with disabled properties and no writer; `isEnabled()` is false, so callers skip outbox work without null checks.", zh: "空对象：用禁用的配置且没有 writer 构建的记录器；`isEnabled()` 为 false，调用方无需 null 检查即可跳过 outbox 工作。" } },
        { ref: "m01.clock-config", note: { en: "Time as a dependency. One bean, used by services, entities (via `now` arguments) and the Lua admission (`ARGV[3]`).", zh: "把时间作为依赖。一个 Bean，被服务、实体（通过 `now` 参数）和 Lua 准入（`ARGV[3]`）共同使用。" } },
        { ref: "m01.meters-record", note: { en: "A private nested record used as a small helper object (composition). Its comment encodes an operational rule: tags are fixed outcome words, never ids or subjects (low cardinality, no personal data in metrics).", zh: "作为小型辅助对象的私有嵌套 Record（组合）。注释写明了一条运维规则：标签只能是固定的结果词，绝不是 id 或 subject（低基数、指标中无个人数据）。" } },
      ],
      recall: [
        { prompt: { en: "Give three reasons to prefer constructor injection over field injection.", zh: "说出三个优先使用构造器注入而不是字段注入的理由。" }, answer: { en: "Explicit, final dependencies; the object is complete after construction; easy to test with `new` and fakes (no reflection).", zh: "依赖显式且为 final；对象构造后即完整；容易用 `new` 和假对象测试（无需反射）。" } },
        { prompt: { en: "Why is the Clock injected instead of calling Instant.now()?", zh: "为什么注入 Clock，而不是调用 Instant.now()？" }, answer: { en: "Testability (fixed time in tests) and consistency: the same application clock is used for the Lua window check and the PostgreSQL conditional update.", zh: "可测试性（测试中使用固定时间）和一致性：Lua 窗口检查和 PostgreSQL 条件更新使用同一个应用时钟。" } },
      ],
      quizIds: ["q.m01.constructor-injection", "q.m01.null-object"],
      summary: {
        keyPoints: [
          { en: "Constructor injection with final fields everywhere; @Autowired selects among constructors.", zh: "到处使用 final 字段的构造器注入；@Autowired 用于在多个构造器中选择。" },
          { en: "Null Object, static factories, injected Clock, TransactionTemplate callbacks, composition.", zh: "空对象、静态工厂、注入的 Clock、TransactionTemplate 回调、组合。" },
        ],
        misconceptions: [
          { en: "\"@Autowired is required on every constructor.\" — Only needed to choose when there are several.", zh: "“每个构造器都需要 @Autowired。”——只有在多个构造器时才需要用来选择。" },
        ],
      },
      glossary: ["g.m01-constructor-injection"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m01.record-accessor", category: "java-core", difficulty: "foundation", format: "single", lessonId: "m01-classes-records-enums",
      prompt: { en: "Given `record MyRegistrationStatusResponse(Status status, EventRegistrationResponse registration, String reason)`, how does the controller read the status?", zh: "给定 `record MyRegistrationStatusResponse(Status status, EventRegistrationResponse registration, String reason)`，Controller 如何读取状态？" },
      options: [
        { id: "a", text: { en: "`result.getStatus()`", zh: "`result.getStatus()`" }, correct: false, why: { en: "Records do not generate get-prefixed accessors.", zh: "Record 不生成带 get 前缀的访问器。" } },
        { id: "b", text: { en: "`result.status()`", zh: "`result.status()`" }, correct: true, why: { en: "The accessor has the component's name; `GroupEventController#join` uses `result.status()`.", zh: "访问器与组件同名；`GroupEventController#join` 就用了 `result.status()`。" } },
        { id: "c", text: { en: "`result.status` (field access)", zh: "`result.status`（字段访问）" }, correct: false, why: { en: "The field is private.", zh: "字段是 private 的。" } },
      ],
      hints: [{ en: "Look at line 103 of GroupEventController.", zh: "看 GroupEventController 第 103 行。" }],
      explanation: { en: "Record accessors are named exactly like the components.", zh: "Record 的访问器与组件同名。" },
      refs: ["m00.controller-join"],
    },
    {
      id: "q.m01.enum-switch-exhaustive", category: "java-core", difficulty: "intermediate", format: "predict", lessonId: "m01-classes-records-enums",
      prompt: { en: "A developer adds `TIMEOUT` to `EventJoinReason` and changes nothing else. What happens when they build?", zh: "开发者在 `EventJoinReason` 中新增 `TIMEOUT`，其他什么都没改。构建时会发生什么？" },
      code: { lang: "java", code: "public static RegistrationFailureReason from(EventJoinReason reason) {\n    return switch (reason) {\n        case CANCELLED -> CANCELLED;\n        case NOT_OPEN -> NOT_OPEN;\n        case CLOSED -> CLOSED;\n        case FULL -> FULL;\n    };\n}", caption: { en: "RegistrationFailureReason.from (project code)", zh: "RegistrationFailureReason.from（项目代码）" } },
      options: [
        { id: "a", text: { en: "It compiles; `from(TIMEOUT)` returns null", zh: "能编译；`from(TIMEOUT)` 返回 null" }, correct: false, why: { en: "A switch expression must yield a value for every input.", zh: "switch 表达式必须为每个输入产生值。" } },
        { id: "b", text: { en: "Compile error: the switch expression does not cover all possible values", zh: "编译错误：switch 表达式没有覆盖所有可能的值" }, correct: true, why: { en: "Exhaustiveness is checked for enum switch expressions without default.", zh: "没有 default 的枚举 switch 表达式会进行穷尽检查。" } },
        { id: "c", text: { en: "It compiles and throws at runtime only", zh: "能编译，只在运行时抛异常" }, correct: false, why: { en: "That happens only for separately compiled code; here the compiler sees the new constant.", zh: "只有在分别编译的代码中才会如此；这里编译器能看到新常量。" } },
      ],
      hints: [{ en: "There is no `default` branch.", zh: "没有 `default` 分支。" }],
      explanation: { en: "That is why the project avoids `default` in these switches: new constants become compile errors, not silent bugs.", zh: "这就是项目在这些 switch 中避免写 `default` 的原因：新常量变成编译错误，而不是隐藏的 bug。" },
      refs: ["m01.failure-reason"],
    },
    {
      id: "q.m01.record-shallow", category: "java-core", difficulty: "intermediate", format: "truefalse", lessonId: "m01-classes-records-enums",
      prompt: { en: "True or false: because `PageResponse<T>` is a record, nobody can ever add an element to its `items` list.", zh: "判断：因为 `PageResponse<T>` 是 Record，所以没人能向它的 `items` 列表添加元素。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "Records are shallowly immutable; if a mutable ArrayList is passed in, it stays mutable.", zh: "Record 是浅层不可变的；如果传入可变的 ArrayList，它仍然可变。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Safety comes from callers passing `toList()` results; the record does not copy.", zh: "安全性来自调用方传入 `toList()` 的结果；Record 本身没有复制。" } },
      ],
      hints: [{ en: "Does `PageResponse` call `List.copyOf`?", zh: "`PageResponse` 调用了 `List.copyOf` 吗？" }],
      explanation: { en: "Use a compact constructor with `List.copyOf` when you need a guarantee, as `ReadRequestValidationException` does in its constructor.", zh: "需要保证时，用带 `List.copyOf` 的紧凑构造器，就像 `ReadRequestValidationException` 在构造器中做的那样。" },
      refs: ["m01.page-response", "m01.read-validation-ex"],
    },
    {
      id: "q.m01.list-of-add", category: "java-core", difficulty: "foundation", format: "predict", lessonId: "m01-generics-collections",
      prompt: { en: "What happens?", zh: "会发生什么？" },
      code: { lang: "java", code: "List<RegistrationStatus> active = RegistrationStatus.ACTIVE_STATUSES;\nactive.add(RegistrationStatus.FAILED);", generic: true },
      options: [
        { id: "a", text: { en: "FAILED becomes an active status", zh: "FAILED 变成有效状态" }, correct: false, why: { en: "`List.of` lists are unmodifiable.", zh: "`List.of` 创建的列表不可修改。" } },
        { id: "b", text: { en: "`UnsupportedOperationException` at runtime", zh: "运行时抛出 `UnsupportedOperationException`" }, correct: true, why: { en: "Unmodifiable collections throw on mutation.", zh: "不可修改集合在修改时抛异常。" } },
        { id: "c", text: { en: "Compile error", zh: "编译错误" }, correct: false, why: { en: "The static type is `List`, which has `add`.", zh: "静态类型是 `List`，它有 `add` 方法。" } },
      ],
      hints: [{ en: "How is ACTIVE_STATUSES created?", zh: "ACTIVE_STATUSES 是如何创建的？" }],
      explanation: { en: "The shared constant is protected against accidental mutation by any caller.", zh: "这个共享常量被保护起来，任何调用方都无法意外修改。" },
      refs: ["m01.registration-status"],
    },
    {
      id: "q.m01.wildcard-why", category: "java-core", difficulty: "intermediate", format: "single", lessonId: "m01-generics-collections",
      prompt: { en: "Why is the signature `static <T> PageResponse<T> of(Page<?> source, List<T> items)` and not `of(Page<T> source)`?", zh: "为什么签名是 `static <T> PageResponse<T> of(Page<?> source, List<T> items)`，而不是 `of(Page<T> source)`？" },
      options: [
        { id: "a", text: { en: "Wildcards are faster at runtime", zh: "通配符在运行时更快" }, correct: false, why: { en: "Generics are erased; no runtime difference.", zh: "泛型会被擦除；运行时没有区别。" } },
        { id: "b", text: { en: "The page contains entities while the response items are DTOs of a different type", zh: "page 中是实体，而响应 items 是另一种类型的 DTO" }, correct: true, why: { en: "`Page<GroupEvent>` + `List<GroupEventSummary>`; only paging numbers are read from the page.", zh: "`Page<GroupEvent>` + `List<GroupEventSummary>`；只从 page 读取分页数字。" } },
        { id: "c", text: { en: "Spring Data requires wildcards", zh: "Spring Data 要求使用通配符" }, correct: false, why: { en: "It does not.", zh: "并没有这个要求。" } },
      ],
      hints: [{ en: "Look at how listFromDatabase calls it.", zh: "看 listFromDatabase 是如何调用它的。" }],
      explanation: { en: "Use `?` when the method does not depend on the element type.", zh: "当方法不依赖元素类型时使用 `?`。" },
      refs: ["m01.page-response", "m01.query-list-stream"],
    },
    {
      id: "q.m01.hashmap-internals", category: "java-core", difficulty: "intermediate", format: "multi", lessonId: "m01-generics-collections",
      prompt: { en: "Which statements about java.util.HashMap (Java 8+) are correct? (Select all.)", zh: "关于 java.util.HashMap（Java 8+），哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "The bucket index is derived from the key's hashCode", zh: "桶下标由 Key 的 hashCode 推导" }, correct: true, why: { en: "`(n - 1) & spread(hash)`.", zh: "`(n - 1) & spread(hash)`。" } },
        { id: "b", text: { en: "A long collision chain can become a red-black tree", zh: "过长的冲突链会变成红黑树" }, correct: true, why: { en: "Above 8 entries per bin when the table has at least 64 bins.", zh: "当表至少有 64 个桶且单桶超过 8 个元素时。" } },
        { id: "c", text: { en: "HashSet stores elements as HashMap keys", zh: "HashSet 把元素作为 HashMap 的 Key 存储" }, correct: true, why: { en: "With a shared dummy value.", zh: "Value 是共享的占位对象。" } },
        { id: "d", text: { en: "HashMap is safe for concurrent writers", zh: "HashMap 对并发写是安全的" }, correct: false, why: { en: "Use ConcurrentHashMap (as LocalSingleFlight does).", zh: "要用 ConcurrentHashMap（就像 LocalSingleFlight 那样）。" } },
        { id: "e", text: { en: "The default load factor is 0.75", zh: "默认负载因子是 0.75" }, correct: true, why: { en: "Resize when size exceeds capacity × 0.75.", zh: "size 超过 capacity × 0.75 时扩容。" } },
      ],
      hints: [{ en: "Four are correct.", zh: "有四个正确。" }],
      explanation: { en: "Generic JDK knowledge; the project uses records as keys and ConcurrentHashMap where threads share a map.", zh: "通用 JDK 知识；项目用 Record 作 Key，在线程共享 Map 时使用 ConcurrentHashMap。" },
    },
    {
      id: "q.m01.hashmap-interview", category: "java-core", difficulty: "l4", format: "open", lessonId: "m01-generics-collections",
      prompt: { en: "Interview: \"How does HashMap work, and how is ConcurrentHashMap different? Where did you need one in your project?\"", zh: "面试：“HashMap 是怎么工作的？ConcurrentHashMap 有何不同？你的项目哪里需要用到？”" },
      hints: [{ en: "Buckets → collisions → resize → equals/hashCode → concurrency → a real use.", zh: "桶 → 冲突 → 扩容 → equals/hashCode → 并发 → 真实用例。" }],
      explanation: { en: "Tie the theory to `LocalSingleFlight` (putIfAbsent as an atomic leader election) and to record keys.", zh: "把理论和 `LocalSingleFlight`（用 putIfAbsent 做原子 leader 选举）以及 Record Key 联系起来。" },
      rubric: [
        { en: "Array of buckets indexed by spread hashCode; equals to find the entry", zh: "按扰动后的 hashCode 索引的桶数组；用 equals 找元素" },
        { en: "Collisions: chains, treeify above 8; resize at load factor 0.75", zh: "冲突：链表，超过 8 树化；负载因子 0.75 时扩容" },
        { en: "Not thread-safe; CHM uses CAS for empty bins and per-bin locking; atomic putIfAbsent/computeIfAbsent", zh: "非线程安全；CHM 对空桶用 CAS、按桶加锁；putIfAbsent/computeIfAbsent 是原子的" },
        { en: "Project: LocalSingleFlight's ConcurrentHashMap<K, CompletableFuture<V>> with putIfAbsent; record keys", zh: "项目：LocalSingleFlight 的 ConcurrentHashMap<K, CompletableFuture<V>> 配合 putIfAbsent；Record Key" },
      ],
      commonMistakes: [
        { en: "Saying ConcurrentHashMap locks the whole table", zh: "说 ConcurrentHashMap 锁住整张表" },
        { en: "Forgetting that equal keys need equal hash codes", zh: "忘了相等的 Key 必须有相等的哈希码" },
      ],
      modelAnswer: {
        en: "\"A HashMap is an array of buckets. It spreads the key's hashCode, masks it to a bucket, and uses equals to find the entry inside the bucket. Collisions chain, and a long chain becomes a red-black tree. It resizes when it's 75 percent full. It isn't thread-safe. ConcurrentHashMap makes reads lock-free, fills empty bins with CAS and locks only the bin it changes, and gives you atomic putIfAbsent. In my project the local single-flight uses a ConcurrentHashMap of key to CompletableFuture: putIfAbsent decides atomically who is the leader for a cache rebuild, and everyone else waits on the same future. All our map keys are records, so equals and hashCode are generated and immutable.\"",
        zh: "先讲 HashMap 结构（桶、扰动哈希、equals、冲突链/红黑树、0.75 扩容），再讲 CHM 的并发设计（无锁读、CAS、按桶加锁、原子 putIfAbsent），最后举项目实例：LocalSingleFlight 用 putIfAbsent 原子地选出缓存重建的 leader；项目中的 Map Key 都是 Record。",
      },
      followUps: [
        { en: "Why must the table length be a power of two?", zh: "为什么表长度必须是 2 的幂？" },
        { en: "Why does ConcurrentHashMap not allow null values?", zh: "为什么 ConcurrentHashMap 不允许 null 值？" },
      ],
      refs: ["m02.single-flight", "m01.request-scoped-key"],
    },
    {
      id: "q.m01.broken-key", category: "java-core", difficulty: "intermediate", format: "findbug", lessonId: "m01-equals-hashcode",
      prompt: { en: "A teammate replaces the `EventListCache.Key` record with this class. What is the bug?", zh: "队友把 `EventListCache.Key` Record 换成了这个类。bug 在哪里？" },
      code: { lang: "java", generic: true, code: "final class Key {\n    final EventScope scope; final GroupEventStatus status; final int page; final int size;\n    Key(EventScope scope, GroupEventStatus status, int page, int size) { /* assign */ }\n    @Override public boolean equals(Object o) {\n        return o instanceof Key k && k.scope == scope && k.status == status\n            && k.page == page && k.size == size;\n    }\n}" },
      options: [
        { id: "a", text: { en: "Comparing enums with == is wrong", zh: "用 == 比较枚举是错的" }, correct: false, why: { en: "Enum constants are singletons; == is correct.", zh: "枚举常量是单例；== 是正确的。" } },
        { id: "b", text: { en: "hashCode is not overridden, so equal keys almost never hit the same cache entry", zh: "没有重写 hashCode，相等的 Key 几乎永远命中不了同一缓存条目" }, correct: true, why: { en: "Identity hashCode differs per instance: every request misses the cache.", zh: "身份 hashCode 每个实例都不同：每个请求都缓存未命中。" } },
        { id: "c", text: { en: "The fields should not be final", zh: "字段不应该是 final" }, correct: false, why: { en: "Final fields are exactly right for a key.", zh: "Key 的字段恰恰应该是 final。" } },
      ],
      hints: [{ en: "What does a hash-based cache call first?", zh: "基于哈希的缓存首先调用什么？" }],
      explanation: { en: "Keeping it a record avoids the whole class of bugs.", zh: "保持它是 Record 就能避免这一整类 bug。" },
      refs: ["m01.list-cache-key"],
    },
    {
      id: "q.m01.record-equals", category: "java-core", difficulty: "foundation", format: "single", lessonId: "m01-equals-hashcode",
      prompt: { en: "`new RequestScopedCache.Key(\"event_detail\", \"42\").equals(new RequestScopedCache.Key(\"event_detail\", \"42\"))` returns…", zh: "`new RequestScopedCache.Key(\"event_detail\", \"42\").equals(new RequestScopedCache.Key(\"event_detail\", \"42\"))` 返回……" },
      options: [
        { id: "a", text: { en: "true", zh: "true" }, correct: true, why: { en: "Records compare all components.", zh: "Record 比较所有组件。" } },
        { id: "b", text: { en: "false", zh: "false" }, correct: false, why: { en: "That would be identity equality, which records do not use.", zh: "那是身份相等，Record 不使用身份相等。" } },
      ],
      hints: [{ en: "What does the compiler generate for records?", zh: "编译器为 Record 生成了什么？" }],
      explanation: { en: "That is why records are perfect map keys.", zh: "这就是 Record 非常适合做 Map Key 的原因。" },
      refs: ["m01.request-scoped-key"],
    },
    {
      id: "q.m01.entity-equals-interview", category: "java-core", difficulty: "l4", format: "open", lessonId: "m01-equals-hashcode",
      prompt: { en: "Interview: \"How do you implement equals and hashCode for a JPA entity? What does your project do?\"", zh: "面试：“JPA 实体的 equals 和 hashCode 怎么实现？你的项目是怎么做的？”" },
      hints: [{ en: "Be honest about the project first.", zh: "先诚实说明项目的情况。" }],
      explanation: { en: "Honesty + correct general rules.", zh: "诚实 + 正确的通用规则。" },
      rubric: [
        { en: "States the project fact: no override; identity equality; entities are not used in sets or as keys", zh: "说明项目事实：没有重写；使用身份相等；实体不放入 Set 或作 Key" },
        { en: "Explains the contract and why mutable fields are dangerous", zh: "解释契约以及可变字段为什么危险" },
        { en: "General rule: id- or business-key-based equals; stable hashCode; beware generated ids and proxies", zh: "通用规则：基于 id 或业务键的 equals；稳定的 hashCode；注意数据库生成的 id 和代理" },
        { en: "Notes the ids here are assigned in the constructor (UUID.randomUUID), so they are stable from creation", zh: "指出这里的 id 在构造器中分配（UUID.randomUUID），从创建起就稳定" },
      ],
      commonMistakes: [{ en: "Inventing an equals implementation that is not in the repo", zh: "编造仓库中不存在的 equals 实现" }],
      modelAnswer: {
        en: "\"In my project the entities don't override equals or hashCode, so they use identity — and that's fine because we never put entities in sets or use them as keys; we compare by id or in SQL. All our cache keys are records. If I needed entity equality I'd base it on the id, which here is a UUID assigned in the constructor, so it never changes, and I'd keep hashCode constant per class so it's stable across state changes and Hibernate proxies.\"",
        zh: "先说项目事实（没有重写、身份相等、实体不作 Key），再讲通用做法：基于构造器中分配的 UUID id 做 equals，hashCode 按类保持常量以在状态变化和 Hibernate 代理下保持稳定。",
      },
      refs: ["m01.group-event-ctor"],
    },
    {
      id: "q.m01.exception-mapping", category: "spring", difficulty: "intermediate", format: "single", lessonId: "m01-exceptions-optional",
      prompt: { en: "During a join, Redis throws `QueryTimeoutException` after the script ran. Which response does the API return?", zh: "报名时，脚本执行后 Redis 抛出 `QueryTimeoutException`。API 返回什么？" },
      options: [
        { id: "a", text: { en: "500 Internal Server Error", zh: "500 Internal Server Error" }, correct: false, why: { en: "`admit` catches it and throws RedisAdmissionUnavailableException.", zh: "`admit` 捕获它并抛出 RedisAdmissionUnavailableException。" } },
        { id: "b", text: { en: "503 `REDIS_ADMISSION_UNAVAILABLE` with `outcome: UNKNOWN` and `Retry-After: 2`", zh: "503 `REDIS_ADMISSION_UNAVAILABLE`，带 `outcome: UNKNOWN` 和 `Retry-After: 2`" }, correct: true, why: { en: "Tested by GroupEventAmbiguousAdmissionTests#unknownOutcomeIsReportedWithRetryAfter.", zh: "由 GroupEventAmbiguousAdmissionTests#unknownOutcomeIsReportedWithRetryAfter 测试。" } },
        { id: "c", text: { en: "409 FULL", zh: "409 FULL" }, correct: false, why: { en: "No business decision was observed.", zh: "没有观察到业务决定。" } },
        { id: "d", text: { en: "202 QUEUED, because the script ran", zh: "202 QUEUED，因为脚本已执行" }, correct: false, why: { en: "The service cannot know the script ran.", zh: "服务无法知道脚本是否已执行。" } },
      ],
      hints: [{ en: "A timeout does not prove anything.", zh: "超时不能证明任何事。" }],
      explanation: { en: "Typed exception → typed problem: the outcome enum tells the client the truth: unknown.", zh: "有类型的异常 → 有类型的问题响应：outcome 枚举告诉客户端真相：未知。" },
      refs: ["m01.redis-unavailable-ex", "m03.service-admit"],
      testIds: ["GroupEventAmbiguousAdmissionTests#unknownOutcomeIsReportedWithRetryAfter"],
    },
    {
      id: "q.m01.optional-misuse", category: "java-core", difficulty: "intermediate", format: "multi", lessonId: "m01-exceptions-optional",
      prompt: { en: "Which uses of Optional are good practice? (Select all.)", zh: "哪些 Optional 用法是好的实践？（多选）" },
      options: [
        { id: "a", text: { en: "`Optional<EventRegistration> findBy…(…)` as a repository return type", zh: "`Optional<EventRegistration> findBy…(…)` 作为仓库返回类型" }, correct: true, why: { en: "Absence is a normal result.", zh: "不存在是正常结果。" } },
        { id: "b", text: { en: "`events.findById(id).orElseThrow(EventNotFoundException::new)`", zh: "`events.findById(id).orElseThrow(EventNotFoundException::new)`" }, correct: true, why: { en: "Turns absence into a domain exception (404).", zh: "把不存在转为领域异常（404）。" } },
        { id: "c", text: { en: "A field `private Optional<Clock> clock;`", zh: "字段 `private Optional<Clock> clock;`" }, correct: false, why: { en: "Optional is not meant for fields.", zh: "Optional 不用于字段。" } },
        { id: "d", text: { en: "Returning `null` from a method declared to return Optional", zh: "从声明返回 Optional 的方法返回 `null`" }, correct: false, why: { en: "Defeats the purpose; callers would need null checks.", zh: "违背了初衷；调用方又需要 null 检查。" } },
      ],
      hints: [{ en: "Optional is a return-type tool.", zh: "Optional 是返回类型的工具。" }],
      explanation: { en: "Two good uses, two anti-patterns.", zh: "两个好用法，两个反模式。" },
      refs: ["m01.reg-repo-optional"],
    },
    {
      id: "q.m01.stream-tolist", category: "java-core", difficulty: "foundation", format: "complete", lessonId: "m01-streams-immutability",
      prompt: { en: "Complete the pipeline from `listFromDatabase`: `page.getContent().stream().map(GroupEventSummary::from).____()`", zh: "补全 `listFromDatabase` 中的管道：`page.getContent().stream().map(GroupEventSummary::from).____()`" },
      accepted: ["toList"],
      hints: [{ en: "Java 16+ terminal operation returning an unmodifiable List.", zh: "Java 16+ 的终端操作，返回不可修改的 List。" }],
      explanation: { en: "`toList()` collects into an unmodifiable list.", zh: "`toList()` 收集为不可修改列表。" },
      refs: ["m01.query-list-stream"],
    },
    {
      id: "q.m01.effectively-final", category: "java-core", difficulty: "intermediate", format: "predict", lessonId: "m01-streams-immutability",
      prompt: { en: "Does this compile?", zh: "这段代码能编译吗？" },
      code: { lang: "java", generic: true, code: "int confirmed = 0;\nresults.forEach(r -> { if (r == AdmissionResult.ADMITTED) confirmed++; });" },
      options: [
        { id: "a", text: { en: "Yes", zh: "能" }, correct: false, why: { en: "Lambdas cannot modify captured locals.", zh: "Lambda 不能修改捕获的局部变量。" } },
        { id: "b", text: { en: "No: `confirmed` must be effectively final", zh: "不能：`confirmed` 必须是事实上 final" }, correct: true, why: { en: "Use `results.stream().filter(...).count()` or an AtomicInteger.", zh: "用 `results.stream().filter(...).count()` 或 AtomicInteger。" } },
      ],
      hints: [{ en: "What may a lambda capture?", zh: "Lambda 可以捕获什么？" }],
      explanation: { en: "The project's tests count with streams (`outcomes.stream().filter(\"QUEUED\"::equals).count()`) or with `AtomicInteger` when threads are involved.", zh: "项目测试用 Stream 计数（`outcomes.stream().filter(\"QUEUED\"::equals).count()`），涉及线程时用 `AtomicInteger`。" },
    },
    {
      id: "q.m01.constructor-injection", category: "spring", difficulty: "foundation", format: "single", lessonId: "m01-di-oop-patterns",
      prompt: { en: "`EventRegistrationService` has two public constructors. How does Spring choose?", zh: "`EventRegistrationService` 有两个 public 构造器。Spring 如何选择？" },
      options: [
        { id: "a", text: { en: "The one with the most parameters", zh: "参数最多的那个" }, correct: false, why: { en: "Spring does not guess by size when several are public.", zh: "有多个 public 构造器时 Spring 不按参数多少猜测。" } },
        { id: "b", text: { en: "The one annotated `@Autowired`", zh: "标注了 `@Autowired` 的那个" }, correct: true, why: { en: "The 7-argument constructor with DomainOutboxRecorder is annotated.", zh: "带 DomainOutboxRecorder 的 7 参数构造器有该注解。" } },
        { id: "c", text: { en: "It fails to start", zh: "启动失败" }, correct: false, why: { en: "It would fail (no default constructor) only if none were marked.", zh: "只有在都没标注时才会失败（没有默认构造器）。" } },
      ],
      hints: [{ en: "Read the constructors.", zh: "读一读构造器。" }],
      explanation: { en: "With a single constructor no annotation is needed; with several, mark the one to use.", zh: "只有一个构造器时不需要注解；有多个时，标注要使用的那个。" },
      refs: ["m01.reg-service-ctors"],
    },
    {
      id: "q.m01.null-object", category: "java-core", difficulty: "intermediate", format: "single", lessonId: "m01-di-oop-patterns",
      prompt: { en: "What design pattern is `DomainOutboxRecorder.disabled()`?", zh: "`DomainOutboxRecorder.disabled()` 是什么设计模式？" },
      options: [
        { id: "a", text: { en: "Singleton", zh: "单例" }, correct: false, why: { en: "It creates a new instance each call.", zh: "每次调用都创建新实例。" } },
        { id: "b", text: { en: "Null Object", zh: "空对象" }, correct: true, why: { en: "A do-nothing implementation that removes null checks.", zh: "一个什么都不做的实现，用来消除 null 检查。" } },
        { id: "c", text: { en: "Observer", zh: "观察者" }, correct: false, why: { en: "No subscription involved.", zh: "不涉及订阅。" } },
      ],
      hints: [{ en: "What does the service do when the outbox is off?", zh: "Outbox 关闭时服务做什么？" }],
      explanation: { en: "The service calls `domainOutbox.isEnabled()` and never null-checks the dependency.", zh: "服务调用 `domainOutbox.isEnabled()`，从不对依赖做 null 检查。" },
      refs: ["m01.outbox-disabled"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m01.record", topic: "java-core", front: { en: "What does a record generate?", zh: "Record 会生成什么？" }, back: { en: "Canonical constructor, accessors named like components, equals, hashCode, toString; fields private final.", zh: "规范构造器、与组件同名的访问器、equals、hashCode、toString；字段 private final。" }, ref: "m01.status-response" },
    { id: "fc.m01.enum-switch", topic: "java-core", front: { en: "Why no `default` in enum switch expressions?", zh: "为什么枚举 switch 表达式不写 `default`？" }, back: { en: "So a new constant becomes a compile error (exhaustiveness check).", zh: "让新增常量变成编译错误（穷尽检查）。" }, ref: "m01.failure-reason" },
    { id: "fc.m01.page-wildcard", topic: "java-core", front: { en: "Why `Page<?>` in PageResponse.of?", zh: "PageResponse.of 中为什么用 `Page<?>`？" }, back: { en: "Only paging numbers are read; the page's entities differ from the response's DTO type.", zh: "只读取分页数字；page 中的实体与响应的 DTO 类型不同。" }, ref: "m01.page-response" },
    { id: "fc.m01.hashset", topic: "java-core", front: { en: "How is HashSet implemented?", zh: "HashSet 是如何实现的？" }, back: { en: "A HashMap with elements as keys and one shared dummy value.", zh: "一个以元素为 Key、Value 为共享占位对象的 HashMap。" } },
    { id: "fc.m01.equals-contract", topic: "java-core", front: { en: "equals/hashCode contract?", zh: "equals/hashCode 契约？" }, back: { en: "Equal objects ⇒ equal hash codes; never mutate a key while it is in a hash collection.", zh: "相等对象 ⇒ 哈希码相等；Key 在哈希集合中时绝不修改。" } },
    { id: "fc.m01.entity-equals", topic: "java-core", front: { en: "Do the project's JPA entities override equals?", zh: "项目的 JPA 实体重写了 equals 吗？" }, back: { en: "No. Identity equality; safe because they are never keys or set elements.", zh: "没有。身份相等；安全是因为它们从不作 Key 或 Set 元素。" } },
    { id: "fc.m01.two-503", topic: "java-core", front: { en: "Two 503 outcomes on a join?", zh: "报名时 503 的两种 outcome？" }, back: { en: "UNKNOWN (Redis timeout/connection: may have run) vs NOT_EXECUTED (seat counter missing: nothing changed).", zh: "UNKNOWN（Redis 超时/断连：可能已执行）vs NOT_EXECUTED（座位计数器缺失：什么都没变）。" }, ref: "m01.redis-unavailable-ex" },
    { id: "fc.m01.clock", topic: "java-core", front: { en: "Why inject a Clock?", zh: "为什么注入 Clock？" }, back: { en: "Testable time and one time source for both Lua (`ARGV[3]`) and PostgreSQL window checks.", zh: "可测试的时间，并让 Lua（`ARGV[3]`）和 PostgreSQL 的窗口检查使用同一时间源。" }, ref: "m01.clock-config" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m01-record", en: "Record (Java)", zh: "Record（Java）", definition: { en: "A final, shallowly immutable data class whose constructor, accessors, equals, hashCode and toString are generated from its components.", zh: "一种 final、浅层不可变的数据类，其构造器、访问器、equals、hashCode 和 toString 由组件自动生成。" }, projectExample: { en: "All DTOs in activity-service `dto/`, cache keys like `EventListCache.Key`.", zh: "activity-service `dto/` 中所有 DTO，以及 `EventListCache.Key` 这样的缓存 Key。" }, lessonIds: ["m01-classes-records-enums", "m01-equals-hashcode"] },
    { id: "g.m01-enum", en: "Enum", zh: "枚举（Enum）", definition: { en: "A type with a fixed set of named constants; may have fields, constructors and methods.", zh: "具有固定命名常量集合的类型；可以有字段、构造器和方法。" }, projectExample: { en: "`AdmissionResult` mirrors the Lua return codes 0–7.", zh: "`AdmissionResult` 与 Lua 返回码 0–7 一一对应。" }, lessonIds: ["m01-classes-records-enums"] },
    { id: "g.m01-generics", en: "Generics", zh: "泛型（Generics）", definition: { en: "Type parameters that let one class or method work with many types while keeping compile-time type checks.", zh: "类型参数，让一个类或方法适用于多种类型，同时保留编译期类型检查。" }, projectExample: { en: "`PageResponse<T>`, `LocalSingleFlight<K, V>`.", zh: "`PageResponse<T>`、`LocalSingleFlight<K, V>`。" }, pronunciation: "jeh-NEH-riks", lessonIds: ["m01-generics-collections"] },
    { id: "g.m01-type-erasure", en: "Type erasure", zh: "类型擦除（Type erasure）", definition: { en: "Generic type arguments are removed after compilation; at runtime `List<String>` is just `List`.", zh: "泛型类型参数在编译后被移除；运行时 `List<String>` 就是 `List`。" }, projectExample: { en: "`PageResponse<GroupEventSummary>` and `PageResponse<MyEventRegistration>` are the same class at runtime.", zh: "`PageResponse<GroupEventSummary>` 和 `PageResponse<MyEventRegistration>` 在运行时是同一个类。" }, lessonIds: ["m01-generics-collections"] },
    { id: "g.m01-hashcode-contract", en: "equals/hashCode contract", zh: "equals/hashCode 契约", definition: { en: "Equal objects must return equal hash codes; both must be consistent while the object is used as a key.", zh: "相等对象必须返回相等的哈希码；对象作为 Key 期间两者必须保持一致。" }, projectExample: { en: "Satisfied automatically by record keys (`RequestScopedCache.Key`).", zh: "Record Key（`RequestScopedCache.Key`）自动满足。" }, lessonIds: ["m01-equals-hashcode"] },
    { id: "g.m01-unchecked-exception", en: "Unchecked exception", zh: "非受检异常（Unchecked exception）", definition: { en: "A RuntimeException subclass; the compiler does not require it to be declared or caught.", zh: "RuntimeException 的子类；编译器不要求声明或捕获。" }, projectExample: { en: "`EventRegistrationException`, `RedisAdmissionUnavailableException`.", zh: "`EventRegistrationException`、`RedisAdmissionUnavailableException`。" }, lessonIds: ["m01-exceptions-optional"] },
    { id: "g.m01-optional", en: "Optional", zh: "Optional", definition: { en: "A container for a return value that may be absent, read with map, orElse, orElseThrow.", zh: "表示返回值可能不存在的容器，用 map、orElse、orElseThrow 读取。" }, projectExample: { en: "`findByEventIdAndParticipantSubjectAndStatusIn` returns `Optional<EventRegistration>`.", zh: "`findByEventIdAndParticipantSubjectAndStatusIn` 返回 `Optional<EventRegistration>`。" }, lessonIds: ["m01-exceptions-optional"] },
    { id: "g.m01-immutability", en: "Immutability", zh: "不可变性（Immutability）", definition: { en: "An object whose observable state cannot change after construction; safe to share between threads.", zh: "构造后可观察状态不能改变的对象；可以安全地在线程间共享。" }, projectExample: { en: "`CacheEnvelope` and `EventDetailStatic` stored in L1/L2.", zh: "存放在 L1/L2 中的 `CacheEnvelope` 和 `EventDetailStatic`。" }, lessonIds: ["m01-streams-immutability"] },
    { id: "g.m01-constructor-injection", en: "Constructor injection", zh: "构造器注入（Constructor injection）", definition: { en: "Dependencies are passed into the constructor and stored in final fields.", zh: "依赖通过构造器传入，并保存在 final 字段中。" }, projectExample: { en: "`GroupEventController(GroupEventService, EventRegistrationService, …)`.", zh: "`GroupEventController(GroupEventService, EventRegistrationService, …)`。" }, lessonIds: ["m01-di-oop-patterns"] },
  ],
}

export default bundle
