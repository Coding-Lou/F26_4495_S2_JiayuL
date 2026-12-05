import type { ContentBundle } from "../schema"

/**
 * Module 14 — Testing Engineering.
 * Techniques (AAA, Mockito, Spring test contexts, Testcontainers lifecycle, deterministic concurrency,
 * fault injection, halting a process, live E2E and lab logic tests) and what each one does NOT prove.
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m14-unit-mockito
    {
      id: "m14-unit-mockito",
      moduleId: "m14",
      order: 10,
      title: { en: "Unit tests with JUnit 5 and Mockito: Arrange, Act, Assert — and verify what did NOT happen", zh: "JUnit 5 与 Mockito 单元测试：准备、执行、断言——以及验证“没有发生”的事" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m01-di-oop-patterns"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "`EventRegistrationService` makes decisions such as: *an ADMITTED join must answer QUEUED without touching PostgreSQL*, and *a cancellation must release the Redis seat only after the PostgreSQL transaction committed*. Those are rules about **which collaborator is called, in which order, and which one is never called**. Starting Redis, PostgreSQL and Spring for every such rule would make the feedback loop slow. How do you test a decision in milliseconds while being honest about what you did not test?",
        zh: "`EventRegistrationService` 里有这样的决策：*准入成功（ADMITTED）的报名必须返回 QUEUED，且完全不访问 PostgreSQL*；*取消报名时，必须等 PostgreSQL 事务提交之后才释放 Redis 座位*。这些规则关心的是**调用了哪个协作者、按什么顺序、以及哪个协作者绝不能被调用**。如果每条规则都要启动 Redis、PostgreSQL 和 Spring，反馈会很慢。怎样在毫秒级测试一个决策，同时诚实地说明你*没有*测试什么？",
      },
      prerequisiteKnowledge: {
        en: "Constructor injection (Module 01): a class that receives its collaborators through the constructor can be built in a test with fakes. Basic JUnit: a test is a method annotated `@Test`; `@BeforeEach` runs before every test.",
        zh: "构造器注入（模块 01）：通过构造器接收协作者的类，可以在测试中用假对象（fake）构造。JUnit 基础：测试是带 `@Test` 的方法；`@BeforeEach` 在每个测试前运行。",
      },
      naive: {
        explanation: {
          en: "A common first unit test only checks the return value. For the ADMITTED path that is `QUEUED` — but a buggy version that *also* inserted a PENDING row or released the seat would return `QUEUED` too. The test would pass and the side-effect bug would ship.",
          zh: "常见的第一版单元测试只检查返回值。ADMITTED 分支返回 `QUEUED`——但一个*顺便*插入了 PENDING 行或释放了座位的错误版本，也会返回 `QUEUED`。测试照样通过，带副作用的 bug 就上线了。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Return-value-only test (misses side effects)", zh: "只验证返回值的测试（漏掉副作用）" },
          code: `@Test
void admittedReturnsQueued() {
    when(seats.admit(eventId, "user-a")).thenReturn(AdmissionResult.ADMITTED);
    assertEquals(QUEUED, service.join(eventId, "user-a").status());
    // Nothing says PostgreSQL was untouched or the seat was not released.
}`,
        },
      },
      solution: {
        en: "Use **Arrange–Act–Assert** and assert on *interactions* as well as results.\n\n- **Arrange**: build the class under test by hand with `mock(...)` collaborators (`EventRegistrationGateTests#setUp`) or let `@ExtendWith(MockitoExtension.class)` create `@Mock` fields and inject them with `@InjectMocks` (`GearServiceTest`). Stub only what this test needs with `when(...).thenReturn(...)`.\n- **Act**: call exactly one public method.\n- **Assert**: the result, **plus** `verifyNoInteractions(events, registrations, transactionManager)`, `verify(seats, never()).release(...)` and `inOrder(transactionManager, seats)` for ordering. `ArgumentCaptor` captures the object passed to `save(...)` so you can assert on its fields.\n\nTwo project details worth copying: (1) `EventRegistrationService` has a second public constructor *without* the domain outbox, so the unit test does not need to build Kafka-related objects; (2) the test uses a **real** `SimpleMeterRegistry` instead of mocking metrics — cheap, deterministic collaborators should be real, only slow or external ones mocked.\n\n**What a Mockito test does NOT prove:** that the SQL in `tryCancelRegistration` is right, that the Lua script behaves, that `TransactionTemplate` really commits, or anything about concurrency. The `PlatformTransactionManager` here is a mock — `inOrder` proves the *call order in Java*, not that PostgreSQL committed. Those properties need the integration tests of the next lessons.",
        zh: "使用**准备–执行–断言（Arrange–Act–Assert）**，并且除了结果之外还要断言*交互*。\n\n- **准备**：用 `mock(...)` 手动构造被测类（`EventRegistrationGateTests#setUp`），或者用 `@ExtendWith(MockitoExtension.class)` 自动创建 `@Mock` 字段并通过 `@InjectMocks` 注入（`GearServiceTest`）。只用 `when(...).thenReturn(...)` 打桩当前测试需要的部分。\n- **执行**：只调用一个公开方法。\n- **断言**：检查结果，**同时**用 `verifyNoInteractions(events, registrations, transactionManager)`、`verify(seats, never()).release(...)`，以及用 `inOrder(transactionManager, seats)` 检查顺序。`ArgumentCaptor` 可以捕获传给 `save(...)` 的对象，再断言它的字段。\n\n两个值得学习的项目细节：(1) `EventRegistrationService` 有第二个*不含*领域 outbox 的公开构造器，所以单元测试不必构造 Kafka 相关对象；(2) 测试用**真实的** `SimpleMeterRegistry`，而不是 mock 指标——便宜、确定性的协作者应该用真的，只 mock 慢的或外部的依赖。\n\n**Mockito 测试不能证明什么：** `tryCancelRegistration` 的 SQL 是否正确、Lua 脚本行为、`TransactionTemplate` 是否真的提交、任何并发问题。这里的 `PlatformTransactionManager` 是 mock——`inOrder` 证明的是*Java 中的调用顺序*，不是 PostgreSQL 已提交。这些需要后面几课的集成测试。",
      },
      sourceRefs: [
        {
          ref: "m14.gate-setup",
          note: { en: "The whole fixture is built by hand: four `mock(...)` collaborators, a real `SimpleMeterRegistry`, and `Clock.systemUTC()`. No Spring, no containers — each test runs in milliseconds.", zh: "整个测试夹具（fixture）都是手动构建的：四个 `mock(...)` 协作者、一个真实的 `SimpleMeterRegistry`、`Clock.systemUTC()`。没有 Spring、没有容器——每个测试只需几毫秒。" },
        },
        {
          ref: "m14.service-test-ctor",
          note: { en: "The six-argument constructor delegates with `DomainOutboxRecorder.disabled()`. A design that is easy to construct is easy to unit-test: this is the practical payoff of constructor injection.", zh: "六参数构造器用 `DomainOutboxRecorder.disabled()` 委托给完整构造器。容易构造的设计就容易单元测试：这就是构造器注入的实际收益。" },
        },
        {
          ref: "m14.gate-admitted",
          note: { en: "AAA in five lines. The assertion that matters most is `verifyNoInteractions(events, registrations, transactionManager)` plus `never().release(...)`: the ADMITTED path is a pure Redis decision and must not touch PostgreSQL.", zh: "五行代码体现 AAA。最关键的断言是 `verifyNoInteractions(events, registrations, transactionManager)` 和 `never().release(...)`：ADMITTED 分支是纯 Redis 决策，绝不能访问 PostgreSQL。" },
        },
        {
          ref: "m14.gate-cancel-order",
          note: { en: "`inOrder(transactionManager, seats)` verifies `commit` happened before `release`. This encodes the rule \"never give a seat back to Redis for a cancellation PostgreSQL did not commit\".", zh: "`inOrder(transactionManager, seats)` 验证 `commit` 发生在 `release` 之前。它把规则“PostgreSQL 没提交的取消，绝不把座位还给 Redis”写成了测试。" },
        },
        {
          ref: "m14.gate-redis-after-cancel",
          note: { en: "`thenThrow(new RedisConnectionFailureException(...))` injects a failure *after* the commit. The committed result stays `true`, and the counter `groupevent.redis.release.failed` is incremented — the failure is observable, not swallowed.", zh: "`thenThrow(new RedisConnectionFailureException(...))` 在提交*之后*注入故障。已提交的结果仍是 `true`，计数器 `groupevent.redis.release.failed` 加一——故障可观测，而不是被吞掉。" },
        },
        {
          ref: "m14.gear-service-test",
          note: { en: "The annotation style: `@Mock`, `@InjectMocks`, and an `ArgumentCaptor<Gear>` to inspect the entity passed to `save`. `thenAnswer(invocation -> invocation.getArgument(0))` makes the mock repository return what it received.", zh: "注解风格：`@Mock`、`@InjectMocks`，以及用 `ArgumentCaptor<Gear>` 检查传给 `save` 的实体。`thenAnswer(invocation -> invocation.getArgument(0))` 让 mock 仓库原样返回收到的对象。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Template: Arrange–Act–Assert with interaction checks", zh: "模板：带交互检查的 Arrange–Act–Assert" },
          code: `@Test
void fullDoesNotAccessPostgres() {
    // Arrange: only the stub this path needs
    when(seats.admit(eventId, subject)).thenReturn(AdmissionResult.FULL);

    // Act: one call
    EventRegistrationException failure =
        assertThrows(EventRegistrationException.class, () -> service.join(eventId, subject));

    // Assert: result AND absence of side effects
    assertEquals(EventJoinReason.FULL, failure.getReason());
    verifyNoInteractions(events, registrations);
}`,
        },
      ],
      testWalkthroughIds: ["wt.m14.gate-cancel-order", "EventRegistrationGateTests#admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat", "EventRegistrationGateTests#fullDoesNotAccessPostgres", "GearServiceTest#shouldCreateGearForCurrentUser"],
      tradeoffs: [
        { option: { en: "Mockito unit test", zh: "Mockito 单元测试" }, pros: { en: "Milliseconds, precise failure message, can assert absence of calls and order.", zh: "毫秒级、失败信息精确、可断言“未调用”和调用顺序。" }, cons: { en: "Tests the Java decision only; mocks can lie about how Redis/SQL behave. Over-mocking couples the test to implementation details.", zh: "只测 Java 决策；mock 可能与 Redis/SQL 的真实行为不一致。过度 mock 会让测试绑死实现细节。" } },
        { option: { en: "Integration test with real containers", zh: "使用真实容器的集成测试" }, pros: { en: "Proves SQL, Lua, transactions and constraints really work.", zh: "能证明 SQL、Lua、事务和约束真的生效。" }, cons: { en: "Seconds per class, needs Docker, harder to force a specific branch.", zh: "每个测试类需数秒，依赖 Docker，较难强制走某个分支。" } },
      ],
      recall: [
        { prompt: { en: "Why is `verifyNoInteractions(events, registrations, transactionManager)` the most important assertion in `admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat`?", zh: "为什么 `verifyNoInteractions(events, registrations, transactionManager)` 是 `admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat` 中最重要的断言？" }, answer: { en: "Because the return value QUEUED would also be produced by a buggy version with side effects. The rule is that admission is a pure Redis decision; only the interaction check catches a PostgreSQL write or a seat release on that path.", zh: "因为带副作用的错误版本同样会返回 QUEUED。规则是准入是纯 Redis 决策；只有交互检查才能抓到该分支上的 PostgreSQL 写入或座位释放。" } },
        { prompt: { en: "What does `inOrder(transactionManager, seats)` prove, and what does it not prove?", zh: "`inOrder(transactionManager, seats)` 证明了什么，又没证明什么？" }, answer: { en: "It proves the Java code calls `commit` before `release`. It does not prove PostgreSQL actually committed, because the transaction manager is a mock.", zh: "它证明 Java 代码先调用 `commit` 再调用 `release`。它不能证明 PostgreSQL 真的提交了，因为事务管理器是 mock。" } },
      ],
      quizIds: ["q.m14.mock-verify", "q.m14.mock-not-prove"],
      summary: {
        keyPoints: [
          { en: "Arrange–Act–Assert: one action per test, assertions on results AND interactions.", zh: "准备–执行–断言：每个测试一个动作，同时断言结果和交互。" },
          { en: "`verifyNoInteractions`, `never()` and `inOrder` turn \"must not happen\" rules into tests.", zh: "`verifyNoInteractions`、`never()`、`inOrder` 把“绝不能发生”的规则变成测试。" },
          { en: "Mock slow/external collaborators; keep cheap deterministic ones (`SimpleMeterRegistry`, `Clock`) real.", zh: "mock 慢的/外部的协作者；便宜且确定的协作者（`SimpleMeterRegistry`、`Clock`）用真的。" },
          { en: "A mock proves Java call order, never database or Redis semantics.", zh: "mock 只证明 Java 调用顺序，绝不证明数据库或 Redis 语义。" },
        ],
        misconceptions: [
          { en: "\"High unit-test coverage means the registration flow is correct.\" — Coverage of mocked code says nothing about SQL, Lua or races.", zh: "“单元测试覆盖率高，报名流程就正确。”——对 mock 代码的覆盖不能说明 SQL、Lua 或竞态的任何事。" },
          { en: "\"Mock everything, including metrics and clocks.\" — Mocking cheap value objects only makes tests brittle.", zh: "“所有东西都 mock，包括指标和时钟。”——mock 便宜的值对象只会让测试更脆弱。" },
        ],
      },
      glossary: ["g.m14-aaa", "g.m14-test-double"],
    },

    // ------------------------------------------------------------------ m14-spring-boot-tests
    {
      id: "m14-spring-boot-tests",
      moduleId: "m14",
      order: 20,
      title: { en: "Spring Boot tests: slices, @SpringBootTest, MockMvc and the context cache", zh: "Spring Boot 测试：切片测试、@SpringBootTest、MockMvc 与上下文缓存" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m03-mvc-validation-errors", "m14-unit-mockito"],
      goals: ["capstone", "intermediate", "l4"],
      businessProblem: {
        en: "The API contract says: when Redis is down, `POST /api/group-events/{id}/registrations` returns **503** with `code = REDIS_ADMISSION_UNAVAILABLE`, but a user with a **CONFIRMED** registration still gets **200** from the status endpoint. That rule crosses the controller, the exception handler, Spring Security (JWT subject) and the service. A plain unit test cannot see the HTTP status or the JSON body; a full deployment with Keycloak is too heavy for every build. What is the middle ground?",
        zh: "API 契约规定：Redis 宕机时，`POST /api/group-events/{id}/registrations` 返回 **503**，`code = REDIS_ADMISSION_UNAVAILABLE`；但已 **CONFIRMED** 的用户访问状态接口仍得到 **200**。这条规则跨越了控制器、异常处理器、Spring Security（JWT subject）和服务层。普通单元测试看不到 HTTP 状态码和 JSON 响应体；每次构建都带 Keycloak 完整部署又太重。中间方案是什么？",
      },
      prerequisiteKnowledge: {
        en: "Spring MVC request flow, `@ControllerAdvice` exception handling and JWT resource-server security (Module 03). Mockito basics (previous lesson).",
        zh: "Spring MVC 请求流程、`@ControllerAdvice` 异常处理、JWT 资源服务器安全（模块 03）。Mockito 基础（上一课）。",
      },
      solution: {
        en: "The repository uses three levels of Spring test:\n\n1. **Slice tests** — `@WebMvcTest(TrailController.class)` (trail-service `TrailPublicApiTest`, user-service `GearControllerTest`, recommendation-service `PlannerControllerTest`). Only the web layer starts; services are `@MockitoBean`s. Fast, focused on routing, validation, security rules and JSON shape.\n2. **Full context + MockMvc** — `@SpringBootTest` + `@AutoConfigureMockMvc` (activity-service `AbstractIntegrationTest`, notification-service `AbstractKafkaTest`). Every bean is real except a few `@MockitoBean`s (`JwtDecoder`, `TrailCatalogClient`), and the stores are real containers. MockMvc dispatches requests **in-process** through the real `DispatcherServlet`, filters and exception handlers, without opening a TCP port.\n3. **Spies on real beans** — `@MockitoSpyBean GroupEventSeatStore seatStore` keeps the real Redis behaviour but lets one test say `doThrow(new RedisConnectionFailureException(\"Redis down\")).when(seatStore).admit(eventId, \"user-a\")`.\n\nAuthentication without Keycloak: `.with(jwt().jwt(token -> token.subject(\"user-a\")))` from `spring-security-test` places an authenticated JWT in the security context, so the controller sees subject `user-a`.\n\n**The context cache** is the hidden performance lever: Spring caches one application context per distinct configuration. Every different `@MockitoBean` set or property set creates *another* context, each with its own connection pool. That is why `TestPostgres` raises `max_connections` to 400 (\"Every cached Spring context holds its own connection pool\"), why `AbstractKafkaTest` keeps all Kafka tests on **one** configuration (so exactly one consumer joins the group), and why `GroupEventPollerEndToEndTests` uses `@DirtiesContext` — its scheduled poller must not survive and steal entries from other classes.\n\n**WebTestClient** is not used anywhere in this repository (checked with grep): every API test uses MockMvc.\n\n**Not proven here:** real HTTP networking, token signature validation by Keycloak (`JwtDecoder` is mocked), the edge proxy routes, or the browser. Those are covered by the live E2E harness and the Local Demo.",
        zh: "仓库里有三个层次的 Spring 测试：\n\n1. **切片测试（slice test）**——`@WebMvcTest(TrailController.class)`（trail-service 的 `TrailPublicApiTest`、user-service 的 `GearControllerTest`、recommendation-service 的 `PlannerControllerTest`）。只启动 Web 层；服务层是 `@MockitoBean`。快，专注于路由、校验、安全规则和 JSON 结构。\n2. **完整上下文 + MockMvc**——`@SpringBootTest` + `@AutoConfigureMockMvc`（activity-service 的 `AbstractIntegrationTest`、notification-service 的 `AbstractKafkaTest`）。除少数 `@MockitoBean`（`JwtDecoder`、`TrailCatalogClient`）外所有 Bean 都是真的，存储是真实容器。MockMvc 在**进程内**通过真实的 `DispatcherServlet`、过滤器和异常处理器分发请求，不打开 TCP 端口。\n3. **真实 Bean 上的 Spy**——`@MockitoSpyBean GroupEventSeatStore seatStore` 保留真实 Redis 行为，同时让某个测试可以写 `doThrow(new RedisConnectionFailureException(\"Redis down\")).when(seatStore).admit(eventId, \"user-a\")`。\n\n不需要 Keycloak 的认证：`spring-security-test` 提供的 `.with(jwt().jwt(token -> token.subject(\"user-a\")))` 会把一个已认证的 JWT 放进安全上下文，控制器看到的 subject 就是 `user-a`。\n\n**上下文缓存（context cache）**是隐藏的性能杠杆：Spring 为每种不同的配置缓存一个应用上下文。每一组不同的 `@MockitoBean` 或属性都会创建*另一个*上下文，各自带一个连接池。这就是为什么 `TestPostgres` 把 `max_connections` 提高到 400（“每个缓存的 Spring 上下文都持有自己的连接池”）；为什么 `AbstractKafkaTest` 让所有 Kafka 测试保持**同一个**配置（这样组里恰好只有一个消费者）；以及为什么 `GroupEventPollerEndToEndTests` 用 `@DirtiesContext`——它的定时轮询器不能残留下来去抢其他测试类的消息。\n\n**WebTestClient** 在本仓库中没有被使用（已用 grep 确认）：所有 API 测试都用 MockMvc。\n\n**这里不能证明的：** 真实 HTTP 网络、Keycloak 的令牌签名校验（`JwtDecoder` 被 mock 了）、边缘代理路由、浏览器行为。这些由真实环境 E2E 脚本和 Local Demo 覆盖。",
      },
      sourceRefs: [
        {
          ref: "m14.abstract-it",
          note: { en: "One base class for most activity-service integration tests. Note the properties: the poller is **disabled** and `min-idle=0ms`, so tests drive the consumer by hand (`pollOnce`) — deterministic instead of waiting for a scheduler. `@MockitoBean JwtDecoder` means no Keycloak is needed.", zh: "activity-service 大部分集成测试的基类。注意属性：轮询器被**关闭**、`min-idle=0ms`，测试手动驱动消费者（`pollOnce`）——确定性的，而不是等调度器。`@MockitoBean JwtDecoder` 意味着不需要 Keycloak。" },
        },
        {
          ref: "m14.redis-unavailable-503",
          note: { en: "Real containers, real controller and exception handler; only `GroupEventSeatStore` is spied. The third test first creates a CONFIRMED registration through the real flow, then makes Redis \"fail\" — and the status endpoint still answers 200 from PostgreSQL.", zh: "真实容器、真实控制器和异常处理器；只有 `GroupEventSeatStore` 被 spy。第三个测试先通过真实流程创建一个 CONFIRMED 报名，然后让 Redis“失败”——状态接口仍然从 PostgreSQL 返回 200。" },
        },
        {
          ref: "m14.trail-webmvc",
          note: { en: "A web slice: `@WebMvcTest(TrailController.class)` plus `@Import(SecurityConfig.class)` so the real security rules apply; the services are `@MockitoBean`s.", zh: "Web 切片：`@WebMvcTest(TrailController.class)` 加 `@Import(SecurityConfig.class)`，让真实安全规则生效；服务层是 `@MockitoBean`。" },
        },
        {
          ref: "m14.notif-kafka-base",
          note: { en: "The notification tests wire containers with `@DynamicPropertySource` instead of `@ServiceConnection`. The Javadoc of this class explains the context-cache decision: identical configuration → one context → one Kafka consumer in the group for the whole run.", zh: "notification 测试用 `@DynamicPropertySource` 而不是 `@ServiceConnection` 连接容器。该类的 Javadoc 解释了上下文缓存的决定：相同配置 → 一个上下文 → 整个运行期间组内只有一个 Kafka 消费者。" },
        },
      ],
      testWalkthroughIds: ["GroupEventRedisUnavailableControllerTests#redisConnectionFailureReturns503WithDistinctCode", "GroupEventRedisUnavailableControllerTests#statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable", "TrailPublicApiTest#publicListAndDetailAllowNoTokenAndStillAllowAuthenticatedReads", "GroupEventPollerEndToEndTests#scheduledPollerConfirmsAJoinWithoutHelp"],
      tradeoffs: [
        { option: { en: "@WebMvcTest slice", zh: "@WebMvcTest 切片" }, pros: { en: "Starts in a second or two, isolates HTTP concerns.", zh: "一两秒启动，隔离 HTTP 相关问题。" }, cons: { en: "Services are mocked: no SQL, no Redis, no transactions.", zh: "服务层被 mock：没有 SQL、Redis、事务。" } },
        { option: { en: "@SpringBootTest + MockMvc + containers", zh: "@SpringBootTest + MockMvc + 容器" }, pros: { en: "Real beans and stores; tests the contract end to end inside one JVM.", zh: "真实 Bean 和存储；在一个 JVM 内端到端测试契约。" }, cons: { en: "Slow first start; every distinct configuration multiplies contexts and connection pools.", zh: "首次启动慢；每种不同配置都会增加上下文和连接池。" } },
      ],
      recall: [
        { prompt: { en: "Why does `AbstractIntegrationTest` disable the registration poller?", zh: "为什么 `AbstractIntegrationTest` 要关闭报名轮询器？" }, answer: { en: "So tests drive the consumer explicitly with `pollOnce()` and know exactly when processing happens. A background scheduler would make timing nondeterministic and could consume entries meant for another test.", zh: "这样测试用 `pollOnce()` 显式驱动消费者，精确知道何时处理。后台调度器会让时序不确定，还可能消费掉属于别的测试的消息。" } },
        { prompt: { en: "What is the difference between `@MockitoBean` and `@MockitoSpyBean`?", zh: "`@MockitoBean` 和 `@MockitoSpyBean` 有什么区别？" }, answer: { en: "`@MockitoBean` replaces the bean with a mock that does nothing unless stubbed. `@MockitoSpyBean` wraps the real bean: calls go to the real implementation unless a test stubs a specific call.", zh: "`@MockitoBean` 用一个不打桩就什么都不做的 mock 替换 Bean。`@MockitoSpyBean` 包装真实 Bean：除非测试对某个调用打桩，否则调用会走真实实现。" } },
      ],
      quizIds: ["q.m14.spring-context-cache", "q.m14.spring-spy-vs-mock"],
      summary: {
        keyPoints: [
          { en: "Slices for HTTP concerns; full context + containers for contracts that cross layers.", zh: "HTTP 相关问题用切片；跨层契约用完整上下文 + 容器。" },
          { en: "MockMvc runs the real servlet stack in-process; `jwt()` simulates an authenticated subject.", zh: "MockMvc 在进程内运行真实 Servlet 栈；`jwt()` 模拟已认证的 subject。" },
          { en: "Each distinct configuration is another cached context with its own pool — keep configurations identical.", zh: "每种不同配置都是另一个缓存上下文，各有连接池——尽量保持配置一致。" },
          { en: "Turn background schedulers off and drive them by hand for determinism.", zh: "关掉后台调度器，手动驱动以获得确定性。" },
        ],
        misconceptions: [
          { en: "\"MockMvc tests the real HTTP server.\" — No socket is opened; Tomcat, the edge proxy and TLS are not involved.", zh: "“MockMvc 测的是真实 HTTP 服务器。”——不打开 socket；不涉及 Tomcat、边缘代理和 TLS。" },
          { en: "\"`jwt()` proves Keycloak integration.\" — The decoder is mocked; signature and issuer checks are not exercised.", zh: "“`jwt()` 证明了 Keycloak 集成。”——解码器被 mock，签名和签发者检查没有被执行。" },
        ],
      },
      glossary: ["g.m14-context-cache", "g.m14-test-double"],
    },

    // ------------------------------------------------------------------ m14-testcontainers (core)
    {
      id: "m14-testcontainers",
      moduleId: "m14",
      order: 30,
      title: { en: "Testcontainers: real PostgreSQL, Redis and Kafka in every build", zh: "Testcontainers：每次构建都使用真实的 PostgreSQL、Redis 和 Kafka" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m14-spring-boot-tests", "m05-lua-admission", "m04-modeling-constraints-indexes"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The correctness of Group Events lives in infrastructure features: an **atomic Lua script** in Redis, **`XREADGROUP` / `XCLAIM`** consumer-group recovery, a **partial unique index** (`WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`), a **conditional UPDATE** for the seat, a **PL/pgSQL trigger** that bumps `revision`, and Kafka offset commits. A mock cannot execute any of these. If the tests do not run the real engines, the most important guarantees of the system are untested. How do we get real infrastructure into `mvn test` without a shared, dirty test server?",
        zh: "Group Events 的正确性依赖基础设施特性：Redis 中的**原子 Lua 脚本**、**`XREADGROUP` / `XCLAIM`** 消费者组恢复、**部分唯一索引**（`WHERE status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`）、座位的**条件 UPDATE**、递增 `revision` 的 **PL/pgSQL 触发器**，以及 Kafka 位点（offset）提交。mock 无法执行其中任何一个。如果测试不运行真实引擎，系统最重要的保证就没有被测试。怎样在 `mvn test` 里使用真实基础设施，又不依赖一台共享的、被弄脏的测试服务器？",
      },
      prerequisiteKnowledge: {
        en: "Docker basics (an image starts as a container with mapped ports). Spring Boot test contexts and the context cache (previous lesson). Why the Lua script, the partial unique index and the conditional UPDATE exist (Modules 04–05).",
        zh: "Docker 基础（镜像启动为容器，端口被映射）。Spring Boot 测试上下文与上下文缓存（上一课）。Lua 脚本、部分唯一索引和条件 UPDATE 存在的原因（模块 04–05）。",
      },
      naive: {
        explanation: {
          en: "Two tempting shortcuts: (a) an in-memory database such as H2 plus a mocked `StringRedisTemplate`; (b) one shared \"test\" PostgreSQL/Redis server everybody points at. (a) cannot run `redis.call(...)` in Lua, has no Redis Streams, and does not execute this project's PL/pgSQL trigger or guarantee PostgreSQL's partial-index semantics. (b) leaks state between runs and developers, so tests pass or fail depending on who ran what before.",
          zh: "两个诱人的捷径：(a) 用 H2 这类内存数据库，再 mock `StringRedisTemplate`；(b) 所有人都连同一台共享的“测试” PostgreSQL/Redis。(a) 无法在 Lua 中执行 `redis.call(...)`，没有 Redis Streams，也不会执行本项目的 PL/pgSQL 触发器或保证 PostgreSQL 部分索引的语义。(b) 会在不同运行和开发者之间泄漏状态，测试结果取决于之前谁跑过什么。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: mocking Redis hides the very thing under test", zh: "朴素做法：mock Redis 恰好隐藏了被测对象" },
          code: `// NOT project code
StringRedisTemplate redis = mock(StringRedisTemplate.class);
when(redis.execute(any(RedisScript.class), anyList(), any(), any(), any()))
    .thenReturn(0L);                    // "ADMITTED" — we just told the mock the answer
// The Lua script never runs. 200 concurrent callers would all get 0.
// This test can never detect overselling.`,
        },
      },
      failure: {
        explanation: {
          en: "With the mocked Redis, a broken script (for example `< 0` instead of `<= 0`) still passes every test because the script is never executed. With a shared server, a test that expects 10 seats fails when a previous run left the counter at 3, and a developer re-runs until it is green — the suite stops being trusted.",
          zh: "使用 mock Redis 时，错误的脚本（比如把 `<= 0` 写成 `< 0`）依然通过所有测试，因为脚本根本没执行。使用共享服务器时，期望 10 个座位的测试会因为上次运行把计数器留在 3 而失败，开发者反复重跑直到变绿——测试套件不再被信任。",
        },
      },
      solution: {
        en: "**Testcontainers** starts throwaway Docker containers from a JUnit/Spring test. This repository uses the **singleton container pattern**:\n\n```java\npublic static final GenericContainer<?> INSTANCE = new GenericContainer<>(\"redis:7\").withExposedPorts(6379);\nstatic { INSTANCE.start(); }\n```\n\n- **Lifecycle.** The JVM runs a class's static initializer the first time the class is used. So the container starts **once per test JVM**, when the first test class references `TestRedis.INSTANCE`, and is shared by every later class. Testcontainers' reaper container (Ryuk) removes it when the JVM exits. `TestKafka` exploits the laziness on purpose: \"only tests that use Kafka reference it; every other test runs without a broker.\"\n- **Not \"reuse\".** `withReuse(true)` (keep containers alive *across* separate `mvn` runs) is **not** used. Each `mvn test` gets fresh, empty containers.\n- **Wiring.** activity-service puts `@ServiceConnection` on the static fields in `AbstractIntegrationTest`; Spring Boot derives `spring.datasource.*` and the Redis host/port from the running container (`name = \"redis\"` tells Boot what a `GenericContainer` is). notification-service does the same explicitly with `@DynamicPropertySource` and `TestPostgres.INSTANCE::getJdbcUrl`. Mapped ports are random, so tests never collide with the developer's own `docker compose` PostgreSQL on 5432.\n- **Pinned images matching deployment.** `postgres:17-alpine`, `redis:7`, and `apache/kafka:4.2.2` — \"the image of the event-driven deployment\".\n- **Isolation inside a shared container.** Random UUIDs per event, `deleteAll()` and `RegistrationStreamTestSupport.clearAndEnsureGroup(...)` in `@BeforeEach`; the Kafka tests first wait until the consumer has caught up, because offsets committed by earlier tests persist on the shared broker.\n- **Capacity.** `max_connections=400` because the suite keeps many cached Spring contexts alive, each with its own Hikari pool.\n- **Infrastructure as a test tool.** Because the container is real, a test can *pause* it: `DockerClientFactory.instance().client().pauseContainerCmd(TestRedis.INSTANCE.getContainerId())` freezes Redis to reproduce a timeout that a mock could only pretend.\n\nCI: `.github/workflows/ci.yml` runs `mvn -B -ntp test` on `ubuntu-latest`, whose Docker daemon Testcontainers uses (trail-service instead uses a GitHub service container). The workflow file exists; `docs/deployment.md` says it has not been executed on GitHub yet.",
        zh: "**Testcontainers** 可以从 JUnit/Spring 测试中启动一次性的 Docker 容器。本仓库使用**单例容器模式（singleton container pattern）**：\n\n```java\npublic static final GenericContainer<?> INSTANCE = new GenericContainer<>(\"redis:7\").withExposedPorts(6379);\nstatic { INSTANCE.start(); }\n```\n\n- **生命周期。** JVM 在第一次使用某个类时运行其静态初始化块。所以容器在**每个测试 JVM 中只启动一次**——第一个引用 `TestRedis.INSTANCE` 的测试类触发启动——之后所有测试类共享它。Testcontainers 的回收容器（Ryuk）在 JVM 退出时删除它。`TestKafka` 有意利用这种惰性：“只有使用 Kafka 的测试会引用它；其他测试在没有 broker 的情况下运行。”\n- **不是“复用（reuse）”。** 本项目**没有**使用 `withReuse(true)`（在多次独立的 `mvn` 运行*之间*保留容器）。每次 `mvn test` 都得到全新的空容器。\n- **连接配置。** activity-service 在 `AbstractIntegrationTest` 的静态字段上使用 `@ServiceConnection`；Spring Boot 根据正在运行的容器推导出 `spring.datasource.*` 和 Redis 主机/端口（`name = \"redis\"` 告诉 Boot 这个 `GenericContainer` 是什么）。notification-service 则用 `@DynamicPropertySource` 和 `TestPostgres.INSTANCE::getJdbcUrl` 显式配置。映射端口是随机的，所以测试永远不会和开发者本机 `docker compose` 的 5432 端口冲突。\n- **与部署一致的固定镜像。** `postgres:17-alpine`、`redis:7`、`apache/kafka:4.2.2`——“事件驱动部署所用的镜像”。\n- **共享容器中的隔离。** 每个活动使用随机 UUID，`@BeforeEach` 中执行 `deleteAll()` 和 `RegistrationStreamTestSupport.clearAndEnsureGroup(...)`；Kafka 测试会先等待消费者追上进度，因为之前测试提交的位点会保留在共享 broker 上。\n- **容量。** `max_connections=400`，因为测试套件会保留很多缓存的 Spring 上下文，每个都有自己的 Hikari 连接池。\n- **把基础设施当测试工具。** 因为容器是真的，测试可以*暂停*它：`DockerClientFactory.instance().client().pauseContainerCmd(TestRedis.INSTANCE.getContainerId())` 冻结 Redis，真实地复现 mock 只能假装的超时。\n\nCI：`.github/workflows/ci.yml` 在 `ubuntu-latest` 上运行 `mvn -B -ntp test`，Testcontainers 使用其 Docker 守护进程（trail-service 则使用 GitHub service container）。工作流文件存在；`docs/deployment.md` 说明它尚未在 GitHub 上执行过。",
      },
      solutionMermaid: `flowchart TB
  T1[First test class touches TestRedis.INSTANCE] --> SI[static initializer: INSTANCE.start]
  SI --> C[(redis:7 container, random host port)]
  SC["@ServiceConnection / @DynamicPropertySource"] --> CTX[Spring context A]
  C --> SC
  T2[Later test classes] --> C
  CTX --> P1[Hikari pool A]
  CTX2[Spring context B: different @MockitoBean set] --> P2[Hikari pool B]
  P1 --> PG[(postgres:17-alpine, max_connections=400)]
  P2 --> PG
  JVM[JVM exit] --> R[Ryuk removes containers]`,
      sourceRefs: [
        {
          ref: "m14.test-redis",
          note: { en: "The whole singleton pattern in 18 lines: a `public static final` container and a `static { INSTANCE.start(); }` block. No `withReuse`, no `@Container` annotation — lifetime is the JVM's.", zh: "整个单例模式只有 18 行：一个 `public static final` 容器和一个 `static { INSTANCE.start(); }` 块。没有 `withReuse`，没有 `@Container` 注解——生命周期就是 JVM 的生命周期。" },
          io: {
            sideEffects: { en: "Starts a Docker container on first class load; Testcontainers' Ryuk removes it at JVM exit.", zh: "首次加载类时启动 Docker 容器；JVM 退出时 Testcontainers 的 Ryuk 将其删除。" },
            failure: { en: "If Docker is not running, `start()` throws inside the static initializer; Java reports `ExceptionInInitializerError` on first use and `NoClassDefFoundError` afterwards, so every test class that references it errors.", zh: "如果 Docker 没运行，`start()` 在静态初始化块中抛异常；Java 在首次使用时报 `ExceptionInInitializerError`，之后报 `NoClassDefFoundError`，所有引用它的测试类都会出错。" },
          },
        },
        {
          ref: "m14.test-postgres",
          note: { en: "The comment explains `max_connections=400`: each cached Spring context keeps its own pool alive for the whole run. Without it, later contexts would fail with \"too many clients\".", zh: "注释解释了 `max_connections=400`：每个缓存的 Spring 上下文在整个运行期间都保留自己的连接池。没有这一项，后创建的上下文会因“too many clients”失败。" },
        },
        {
          ref: "m14.test-kafka",
          note: { en: "Same pattern for a single-node KRaft broker. The Javadoc states the laziness rule explicitly and pins the image to the one used by the event-driven deployment.", zh: "单节点 KRaft broker 也是同样的模式。Javadoc 明确写出了惰性规则，并把镜像固定为事件驱动部署所用的版本。" },
        },
        {
          ref: "m14.abstract-it",
          note: { en: "`@ServiceConnection` on the static fields replaces hand-written connection properties. Spring Boot reads host and mapped port from the container.", zh: "静态字段上的 `@ServiceConnection` 取代了手写的连接属性。Spring Boot 从容器读取主机和映射端口。" },
        },
        {
          ref: "m14.notif-committed-inbox",
          note: { en: "A subtle real-infrastructure technique: open a **new JDBC connection** to count inbox rows. Under READ COMMITTED a separate connection sees only committed rows, so the test can prove \"statements ran but nothing is committed yet\".", zh: "一个精妙的真实基础设施技巧：打开一个**新的 JDBC 连接**来统计 inbox 行数。在 READ COMMITTED 下，独立连接只能看到已提交的行，所以测试能证明“语句已执行，但还没有提交”。" },
        },
        {
          ref: "m14.real-redis-pause",
          note: { en: "The container is a real process, so the test can `docker pause` it. The join times out with outcome UNKNOWN, Redis is resumed, and the buffered command still executes — exactly the production failure window.", zh: "容器是真实进程，所以测试可以 `docker pause` 它。报名以 UNKNOWN 结果超时，Redis 恢复后，缓冲的命令仍然执行——这正是生产中的故障窗口。" },
        },
      ],
      testWalkthroughIds: ["wt.m14.real-redis-pause", "GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats", "KafkaConsumerIntegrationTest#aPublishedEventIsProcessedEndToEndAndAcknowledgedAfterwards"],
      tradeoffs: [
        { option: { en: "Singleton containers (this project)", zh: "单例容器（本项目方案）" }, pros: { en: "Start once per JVM, shared by all classes; simple static code; fresh per `mvn` run.", zh: "每个 JVM 只启动一次，所有类共享；静态代码简单；每次 `mvn` 运行都是全新的。" }, cons: { en: "State is shared across test classes, so each test must isolate its own data (random ids, cleanup).", zh: "状态在测试类之间共享，每个测试必须隔离自己的数据（随机 id、清理）。" } },
        { option: { en: "Per-class `@Container` / `@Testcontainers`", zh: "每个类一个 `@Container` / `@Testcontainers`" }, pros: { en: "Strong isolation per class.", zh: "每个类强隔离。" }, cons: { en: "Container start per class multiplies build time; cached Spring contexts can point at a stopped container.", zh: "每个类启动一次容器，构建时间成倍增加；缓存的 Spring 上下文可能指向已停止的容器。" } },
        { option: { en: "`withReuse(true)`", zh: "`withReuse(true)`" }, pros: { en: "Fast local re-runs.", zh: "本地重跑很快。" }, cons: { en: "State survives between runs; needs opt-in configuration; not used here.", zh: "状态在多次运行之间保留；需要额外开启配置；本项目未使用。" } },
        { option: { en: "H2 / mocks", zh: "H2 / mock" }, pros: { en: "No Docker, instant.", zh: "不需要 Docker，瞬间完成。" }, cons: { en: "Cannot run Lua, Streams, PL/pgSQL triggers, partial indexes or Kafka offsets — the guarantees that matter most.", zh: "无法运行 Lua、Streams、PL/pgSQL 触发器、部分索引或 Kafka 位点——恰恰是最重要的保证。" } },
      ],
      failureScenarios: [
        { stage: { en: "Docker daemon not running", zh: "Docker 守护进程未运行" }, whatHappens: { en: "The static initializer throws; every class touching that container errors before a single assertion. Unit tests without containers still run.", zh: "静态初始化块抛异常；所有用到该容器的类在第一个断言前就出错。不依赖容器的单元测试仍会运行。" }, recovery: { en: "Start Docker; in CI use a runner with a Docker daemon (`ubuntu-latest`).", zh: "启动 Docker；CI 中使用带 Docker 守护进程的 runner（`ubuntu-latest`）。" } },
        { stage: { en: "Many cached contexts exhaust PostgreSQL connections", zh: "大量缓存上下文耗尽 PostgreSQL 连接" }, whatHappens: { en: "Later test classes fail to start their Hikari pool (\"too many clients\").", zh: "后面的测试类无法启动 Hikari 连接池（“too many clients”）。" }, recovery: { en: "Raise `max_connections` (done: 400), reduce distinct configurations, or cap pool sizes per context.", zh: "提高 `max_connections`（已设为 400），减少不同配置的数量，或限制每个上下文的连接池大小。" } },
        { stage: { en: "State leaks between tests in the shared container", zh: "共享容器中测试之间泄漏状态" }, whatHappens: { en: "A Kafka test sees records published by an earlier test, or a stream holds old entries.", zh: "Kafka 测试看到之前测试发布的消息，或 Stream 中残留旧消息。" }, recovery: { en: "Random ids, `@BeforeEach` cleanup, and the \"consumer caught up\" wait in `KafkaConsumerIntegrationTest`.", zh: "随机 id、`@BeforeEach` 清理，以及 `KafkaConsumerIntegrationTest` 中的“消费者已追上”等待。" } },
        { stage: { en: "Paused container never resumed", zh: "暂停的容器没有被恢复" }, whatHappens: { en: "Every later Redis test would hang or time out.", zh: "之后所有 Redis 测试都会挂起或超时。" }, recovery: { en: "`realRedisPauseShowsTheTimedOutAdmissionStillExecutes` unpauses in a `finally` block guarded by a `paused` flag.", zh: "`realRedisPauseShowsTheTimedOutAdmissionStillExecutes` 在 `finally` 块中根据 `paused` 标志恢复容器。" } },
      ],
      recall: [
        { prompt: { en: "When exactly is `TestRedis.INSTANCE` started, and when is it removed?", zh: "`TestRedis.INSTANCE` 到底什么时候启动、什么时候被删除？" }, answer: { en: "Started by the class's static initializer the first time any test touches the class (once per JVM). Removed by Testcontainers' Ryuk reaper when the JVM exits. It is not reused across separate `mvn` runs.", zh: "第一次有测试使用该类时由静态初始化块启动（每个 JVM 一次）。JVM 退出时由 Testcontainers 的 Ryuk 回收容器删除。不会在多次独立的 `mvn` 运行之间复用。" } },
        { prompt: { en: "Name three project guarantees that a mocked Redis or H2 could not test.", zh: "说出三个 mock Redis 或 H2 无法测试的项目保证。" }, answer: { en: "Atomic Lua admission (no overselling under concurrency), Redis Streams consumer-group recovery (XREADGROUP/XCLAIM), and PostgreSQL's partial unique index / conditional UPDATE / revision trigger. Kafka offset commit timing is a fourth.", zh: "原子 Lua 准入（并发下不超卖）、Redis Streams 消费者组恢复（XREADGROUP/XCLAIM）、PostgreSQL 的部分唯一索引 / 条件 UPDATE / revision 触发器。第四个是 Kafka 位点提交时机。" } },
        { prompt: { en: "Why does `committedInboxRowsFor` open a new JDBC connection?", zh: "为什么 `committedInboxRowsFor` 要打开一个新的 JDBC 连接？" }, answer: { en: "To see only committed data. Inside the consumer's open transaction the rows exist but are uncommitted; a separate connection under READ COMMITTED does not see them, which lets the test assert \"inbox=0\" before the commit.", zh: "为了只看到已提交的数据。在消费者未提交的事务里，这些行存在但未提交；READ COMMITTED 下的独立连接看不到它们，测试因此可以在提交前断言“inbox=0”。" } },
      ],
      quizIds: ["q.m14.tc-lifecycle", "q.m14.tc-reuse", "q.m14.tc-wiring", "q.m14.tc-committed-view"],
      interviewIds: ["q.m14.tc-interview"],
      spoken: {
        s30: "Our correctness lives in Redis Lua scripts, Redis Streams, PostgreSQL constraints and Kafka offsets, so mocks can't test it. We use Testcontainers with singleton containers: PostgreSQL 17, Redis 7 and a single-node Kafka start once per test JVM and are shared by every test class, and Spring Boot wires them in with ServiceConnection.",
        s60: "The guarantees we care about — no overselling, idempotent fulfillment, crash recovery — are implemented by infrastructure: a Lua script, a partial unique index, a conditional UPDATE, consumer groups. A mock would just return the answer we told it. So every integration test runs against real containers. Each container is a static final field started in a static initializer, which means it starts once per JVM and is shared, and Ryuk removes it at the end. We don't use reuse, so every Maven run starts clean. Inside the shared container each test isolates itself with random event ids and cleanup. One nice side effect is that the container is a real process, so we can docker-pause Redis to reproduce a genuine timeout.",
        s120: "Let me explain the testing setup. The system's invariants are enforced by Redis and PostgreSQL features: admission is a Lua script, recovery uses XREADGROUP and XCLAIM, duplicates are blocked by a partial unique index, the seat is reserved with a conditional UPDATE, and a trigger bumps a revision for cache invalidation. None of that runs in H2 or in a mock. So we use Testcontainers with the singleton pattern: TestPostgres, TestRedis and TestKafka each hold a static final container started in a static block. The JVM runs that the first time a test class touches it, so the container starts once per test run and every class shares it; Testcontainers' Ryuk cleans it up when the JVM exits. We deliberately don't use withReuse, so CI and local runs always start empty. Spring Boot's ServiceConnection reads the mapped ports, so there's no hard-coded port and no clash with the developer's docker compose. Two practical problems showed up: every distinct test configuration creates another cached Spring context with its own connection pool, so we raised max_connections to 400; and shared containers mean shared state, so tests use random ids and clean up in BeforeEach. The payoff is that tests can do real fault injection — one test pauses the Redis container, sees the join time out with an UNKNOWN outcome, resumes Redis and proves the buffered admission still executed exactly once. The limitation is that it's one Redis, one broker and no network latency, so it says nothing about replication or partitions.",
      },
      summary: {
        keyPoints: [
          { en: "Real infrastructure is needed because the guarantees are implemented by Lua, Streams, constraints, triggers and offsets.", zh: "需要真实基础设施，因为这些保证由 Lua、Streams、约束、触发器和位点实现。" },
          { en: "Singleton pattern: `static final` container + static initializer = one start per JVM, shared, removed at JVM exit.", zh: "单例模式：`static final` 容器 + 静态初始化块 = 每个 JVM 启动一次、共享、JVM 退出时删除。" },
          { en: "No `withReuse`: every `mvn test` starts fresh. Isolation inside the run comes from random ids and cleanup.", zh: "没有 `withReuse`：每次 `mvn test` 都是全新的。运行内的隔离靠随机 id 和清理。" },
          { en: "`@ServiceConnection` / `@DynamicPropertySource` wire random mapped ports into Spring.", zh: "`@ServiceConnection` / `@DynamicPropertySource` 把随机映射端口接入 Spring。" },
          { en: "A real container can be paused — real fault injection, not a pretend exception.", zh: "真实容器可以被暂停——真正的故障注入，而不是假装抛异常。" },
        ],
        misconceptions: [
          { en: "\"Testcontainers means production-like.\" — One Redis, one Kafka broker, local network: no replication, failover or latency.", zh: "“用了 Testcontainers 就和生产一样。”——单个 Redis、单个 Kafka broker、本地网络：没有复制、故障转移或网络延迟。" },
          { en: "\"Singleton containers are the same as container reuse.\" — Singleton = shared within one JVM run; reuse = kept between runs (not used here).", zh: "“单例容器就是容器复用。”——单例 = 一次 JVM 运行内共享；复用 = 多次运行之间保留（本项目未用）。" },
        ],
      },
      glossary: ["g.m14-testcontainers", "g.m14-singleton-container", "g.m14-context-cache"],
      playgrounds: ["a-db-concurrency"],
    },

    // ------------------------------------------------------------------ m14-concurrency-tests (core)
    {
      id: "m14-concurrency-tests",
      moduleId: "m14",
      order: 40,
      title: { en: "Concurrency tests: start gates, latches, barriers and deterministic coordination", zh: "并发测试：起跑门、闭锁、栅栏与确定性协调" },
      depth: "core",
      estMinutes: 70,
      prereqs: ["m02-coordination-primitives", "m14-testcontainers"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The claim \"200 users racing for 10 seats never oversell\" and \"200 cold-cache readers cause exactly one database load\" are claims about **interleavings**. A race only shows up when two threads are inside the critical section at the same time. A test that does not *force* overlap can pass for a broken implementation, and a test that relies on `Thread.sleep` turns red at random on a slow CI machine. How do we write concurrency tests that actually overlap, assert the right things, and are deterministic where they need to be?",
        zh: "“200 个用户抢 10 个座位绝不超卖”和“200 个冷缓存读者只触发一次数据库加载”都是关于**交错（interleaving）**的论断。只有两个线程同时处于临界区时竞态才会出现。一个不*强制*重叠的测试，可能对错误实现也通过；一个依赖 `Thread.sleep` 的测试，在慢的 CI 机器上会随机变红。怎样写出真正重叠、断言正确、在需要时又是确定性的并发测试？",
      },
      prerequisiteKnowledge: {
        en: "`ExecutorService`, `Future.get(timeout)`, `CountDownLatch`, `CyclicBarrier` and `AtomicInteger` (Module 02, *Coordination primitives*). The single-flight idea (Module 09) and the admission + fulfillment flow (Modules 05–07).",
        zh: "`ExecutorService`、`Future.get(timeout)`、`CountDownLatch`、`CyclicBarrier` 和 `AtomicInteger`（模块 02《协调原语》）。single-flight 思想（模块 09）以及准入 + 履约流程（模块 05–07）。",
      },
      naive: {
        explanation: {
          en: "The naive version starts threads in a loop and sleeps to \"let them finish\". Starting a thread takes far longer than one Redis round trip, so thread 1 can finish before thread 200 even starts: the calls run almost sequentially and a check-then-act bug may never be hit. The sleep is either too short (flaky) or too long (slow), and nothing bounds a hang.",
          zh: "朴素版本在循环里启动线程，然后 sleep“等它们结束”。启动线程的时间远长于一次 Redis 往返，所以线程 1 可能在线程 200 启动前就结束了：调用几乎是顺序执行的，检查再执行（check-then-act）的 bug 可能永远碰不到。sleep 要么太短（不稳定），要么太长（慢），而且挂起时没有任何上限。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive concurrency test: little overlap, timing-based", zh: "朴素并发测试：重叠很少，依赖时序" },
          code: `// NOT project code
for (int i = 0; i < 200; i++) {
    String user = "user-" + i;
    new Thread(() -> service.join(eventId, user)).start();   // threads start one by one
}
Thread.sleep(1000);                                          // hope everything finished
assertEquals(10, countConfirmed());                          // may pass even with a race`,
        },
      },
      failure: {
        explanation: {
          en: "The test is green for a check-then-act implementation because the threads hardly overlap; later it goes red on a loaded CI runner because 1 s was not enough for the consumer. Both outcomes destroy trust: a concurrency test must (1) maximise overlap, (2) wait for *conditions* with a bound, and (3) when a precise interleaving matters, *force* it.",
          zh: "对于检查再执行的实现，这个测试是绿的，因为线程几乎不重叠；之后又在负载高的 CI 上变红，因为 1 秒不够消费者处理。两种结果都摧毁信任：并发测试必须 (1) 最大化重叠，(2) 带上限地等待*条件*，(3) 当具体交错很重要时，*强制*它发生。",
        },
        mermaid: `sequenceDiagram
  participant T1 as Thread 1
  participant T2 as Thread 200
  participant R as Redis
  T1->>R: join (whole request)
  R-->>T1: done
  Note over T2: still being created
  T2->>R: join
  Note over R: calls never overlapped: the race was not exercised`,
      },
      solution: {
        en: "The repository shows two complementary styles.\n\n**1. Stress with a start gate (probabilistic, maximal overlap).** `GroupEventRegistrationConcurrencyTests#concurrently`: a fixed pool sized to the number of tasks, every task first calls `gate.await()` on a `CountDownLatch(1)`, then the test calls `gate.countDown()` once — all threads are already created and parked, so they are released together. Each `future.get(60, TimeUnit.SECONDS)` bounds a hang, and `finally { gate.countDown(); pool.shutdownNow(); }` guarantees cleanup even when an assertion fails. The test also runs **two real consumer instances** concurrently (`secondConsumer()`) while the joins happen, controlled by an `AtomicBoolean joining` flag.\n\n**Assert outcomes and state, in every store:** exactly 10 `QUEUED` *and* exactly 190 `FULL` (the sum proves no call was lost), 10 CONFIRMED rows, `seats_taken = 10`, 0 non-confirmed rows, Redis counter 0, admitted set size 10, and **0 pending** stream entries. Conservation across PostgreSQL, the Redis counter and the set is what proves \"no leak\".\n\n**2. Deterministic coordination (forced interleaving).** `LocalSingleFlightTests` must prove that 199 callers *join* a rebuild that is already running. A start gate cannot guarantee that. Instead:\n\n- The leader's loader runs `leaderRunning.countDown()` and then blocks on `release` — the leader is **certainly inside the loader**.\n- The test waits `leaderRunning.await(5, SECONDS)`, then submits the 199 followers.\n- It waits (bounded, 5 s) until the metric `otc.cache.rebuild.followers` reaches 199 — an *observable condition*, not a guessed duration.\n- Only then `release.countDown()` lets the leader finish. Assert: `loads == 1`, 1 LEADER, 199 FOLLOWERS, in-flight map empty.\n\nA `CyclicBarrier(5)` is used the other way round in `unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock`: all five loaders must be inside their loaders **at the same time**, or `await(5, SECONDS)` times out. That turns \"there is no global lock\" — an *absence* — into a failing condition.\n\n**Bounded polling for asynchronous effects:** `Eventually.await(description, timeout, condition)` polls every 20 ms until the condition holds or throws `AssertionError(\"Timed out after … waiting for: …\")`. No fixed sleeps.\n\n**What these tests do NOT prove:** that *every* interleaving is safe (a test samples a few), anything about multiple JVMs or other CPU memory models, or production scale. The safety argument comes from the atomic primitives — Lua script, partial unique index, conditional UPDATE, `ConcurrentHashMap.computeIfAbsent`-style registration — and the tests are evidence that the implementation uses them correctly.",
        zh: "仓库展示了两种互补的风格。\n\n**1. 带起跑门的压力测试（概率性、最大重叠）。** `GroupEventRegistrationConcurrencyTests#concurrently`：线程池大小等于任务数，每个任务先在 `CountDownLatch(1)` 上调用 `gate.await()`，然后测试只调用一次 `gate.countDown()`——所有线程都已创建并停在门口，因此同时被放行。每个 `future.get(60, TimeUnit.SECONDS)` 都为挂起设置了上限，`finally { gate.countDown(); pool.shutdownNow(); }` 保证即使断言失败也能清理。该测试还在报名进行的同时并发运行**两个真实消费者实例**（`secondConsumer()`），由 `AtomicBoolean joining` 标志控制。\n\n**在每个存储中同时断言结果和状态：** 恰好 10 个 `QUEUED` *并且*恰好 190 个 `FULL`（总和证明没有丢失调用）、10 条 CONFIRMED 记录、`seats_taken = 10`、0 条非确认记录、Redis 计数器为 0、已准入集合大小为 10，以及 **0 条 pending** Stream 消息。PostgreSQL、Redis 计数器和集合之间的守恒关系才是“没有泄漏”的证明。\n\n**2. 确定性协调（强制交错）。** `LocalSingleFlightTests` 需要证明 199 个调用者*加入*了一个已经在运行的重建。起跑门无法保证这一点。做法是：\n\n- leader 的 loader 先执行 `leaderRunning.countDown()`，然后阻塞在 `release` 上——leader **一定在 loader 内部**。\n- 测试先 `leaderRunning.await(5, SECONDS)`，然后提交 199 个 follower。\n- 测试（最多 5 秒）等待指标 `otc.cache.rebuild.followers` 达到 199——一个*可观测的条件*，而不是猜测的时长。\n- 之后才 `release.countDown()` 让 leader 完成。断言：`loads == 1`、1 个 LEADER、199 个 FOLLOWER、in-flight 映射为空。\n\n`unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock` 则反过来使用 `CyclicBarrier(5)`：五个 loader 必须**同时**处于各自的 loader 中，否则 `await(5, SECONDS)` 超时。这把“没有全局锁”——一种*不存在*——变成了一个可失败的条件。\n\n**异步效果的有界轮询：** `Eventually.await(description, timeout, condition)` 每 20 毫秒轮询一次，直到条件成立，否则抛出 `AssertionError(\"Timed out after … waiting for: …\")`。没有固定 sleep。\n\n**这些测试不能证明：** *所有*交错都安全（测试只是采样了几种）、多 JVM 或其他 CPU 内存模型下的行为、生产规模。安全性论证来自原子原语——Lua 脚本、部分唯一索引、条件 UPDATE、类似 `ConcurrentHashMap.computeIfAbsent` 的注册——测试只是证明实现正确使用了它们的证据。",
      },
      solutionMermaid: `sequenceDiagram
  participant Test
  participant L as Leader thread
  participant F as 199 follower threads
  participant SF as LocalSingleFlight
  Test->>L: submit loader
  L->>SF: execute (becomes LEADER)
  L-->>Test: leaderRunning.countDown()
  Note over L: blocks on release latch
  Test->>F: submit 199 callers
  F->>SF: execute (join as FOLLOWERS)
  Test->>Test: poll followers metric == 199 (bounded)
  Test->>L: release.countDown()
  L-->>F: shared result "value"
  Test->>Test: assert loads == 1, 1 leader, 199 followers`,
      sourceRefs: [
        {
          ref: "m14.concurrently-helper",
          note: { en: "The reusable start gate. Note three details: the pool has one thread per task (no task waits for a free thread), `future.get` has a 60 s bound, and the `finally` counts the gate down again so no thread stays parked if submission failed halfway.", zh: "可复用的起跑门。注意三个细节：每个任务一个线程（没有任务需要等空闲线程）；`future.get` 有 60 秒上限；`finally` 中再次 countDown，保证提交中途失败时不会有线程一直停在门口。" },
          io: {
            input: { en: "A list of `Callable<T>`.", zh: "一个 `Callable<T>` 列表。" },
            output: { en: "Results in submission order, after all tasks finished.", zh: "所有任务完成后，按提交顺序返回结果。" },
            failure: { en: "A task exception surfaces as `ExecutionException` from `get`; a hang becomes `TimeoutException` after 60 s.", zh: "任务异常通过 `get` 以 `ExecutionException` 抛出；挂起在 60 秒后变为 `TimeoutException`。" },
          },
        },
        {
          ref: "m14.two-consumers-drain",
          note: { en: "Admission and fulfillment race each other: two consumers poll while 200 joins are released. The consumer loop runs `while (joining.get() || pending() > 0)`, then one final `pollOnce()`. The assertions check every store, including `pending() == 0`.", zh: "准入与履约相互竞争：200 个报名被放行的同时，两个消费者在轮询。消费者循环条件是 `while (joining.get() || pending() > 0)`，最后再执行一次 `pollOnce()`。断言检查了每个存储，包括 `pending() == 0`。" },
        },
        {
          ref: "m14.singleflight-200",
          note: { en: "Deterministic coordination: `leaderRunning` proves the leader is inside the loader, the followers metric proves all 199 joined, and only then `release` is opened. The second loader body returns a string that says it must never run — if it did, `loads` would be 2.", zh: "确定性协调：`leaderRunning` 证明 leader 在 loader 内部，followers 指标证明 199 个都已加入，然后才打开 `release`。第二个 loader 的函数体返回一句“绝不能运行”的字符串——如果它运行了，`loads` 会是 2。" },
        },
        {
          ref: "m14.singleflight-barrier",
          note: { en: "A barrier as a *liveness* assertion: if rebuilds of unrelated keys were serialised by a global lock, the five leaders could never all reach the barrier and the test would fail with \"loaders were serialised\".", zh: "把栅栏用作*活性*断言：如果不相关 key 的重建被全局锁串行化，五个 leader 永远无法同时到达栅栏，测试会以“loaders were serialised”失败。" },
        },
        {
          ref: "m14.singleflight-timeout",
          note: { en: "Isolating one timeout: the impatient follower (50 ms) throws `RebuildWaitTimeoutException`, but the patient follower and the leader still get \"done\" — a timeout must not cancel shared work.", zh: "隔离单个超时：不耐烦的 follower（50 毫秒）抛出 `RebuildWaitTimeoutException`，但耐心的 follower 和 leader 仍然得到 \"done\"——一个超时不能取消共享的工作。" },
        },
        {
          ref: "m14.eventually",
          note: { en: "Ten lines that replace every `Thread.sleep` in the suite: a deadline, a 20 ms poll, and an assertion message that names the awaited condition.", zh: "十行代码取代了整个测试套件中的 `Thread.sleep`：一个截止时间、20 毫秒轮询，以及写明等待条件的断言信息。" },
        },
      ],
      extraCode: [
        {
          lang: "java",
          generic: true,
          caption: { en: "Pattern: start gate + bounded results (simplified)", zh: "模式：起跑门 + 有界结果（简化版）" },
          code: `ExecutorService pool = Executors.newFixedThreadPool(n);
CountDownLatch gate = new CountDownLatch(1);
try {
    List<Future<R>> futures = new ArrayList<>();
    for (Callable<R> task : tasks) {
        futures.add(pool.submit(() -> { gate.await(); return task.call(); }));
    }
    gate.countDown();                                  // release everyone together
    for (Future<R> f : futures) results.add(f.get(60, TimeUnit.SECONDS));
} finally {
    gate.countDown();                                  // never leave threads parked
    pool.shutdownNow();
}`,
        },
      ],
      testWalkthroughIds: ["wt.m14.singleflight-leader-latch", "wt.m14.two-consumers-drain", "LocalSingleFlightTests#unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock", "LocalSingleFlightTests#aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled", "InboxEventProcessorTest#fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect", "EventRegistrationServiceTests#concurrentUsersCannotExceedEventCapacity"],
      tradeoffs: [
        { option: { en: "Stress test with a start gate", zh: "带起跑门的压力测试" }, pros: { en: "Realistic contention against real stores; finds races you did not anticipate.", zh: "对真实存储产生真实的争用；能发现没预料到的竞态。" }, cons: { en: "Probabilistic: a green run does not prove every interleaving.", zh: "概率性：一次通过不能证明所有交错。" } },
        { option: { en: "Deterministic coordination with latches", zh: "用闭锁做确定性协调" }, pros: { en: "Forces the exact interleaving under test; never flaky when written with bounded waits.", zh: "强制出现被测的精确交错；只要等待有上限就不会不稳定。" }, cons: { en: "Needs a seam inside the code under test (here: the loader lambda and a metric); tests only the interleavings you thought of.", zh: "需要被测代码内部有接缝（这里是 loader lambda 和指标）；只测到你想到的交错。" } },
        { option: { en: "Model checking / tools like jcstress", zh: "模型检查 / jcstress 等工具" }, pros: { en: "Systematic exploration of interleavings or memory-model outcomes.", zh: "系统地探索交错或内存模型结果。" }, cons: { en: "Not used in this repository; heavy for code that depends on Redis and PostgreSQL.", zh: "本仓库未使用；对依赖 Redis 和 PostgreSQL 的代码来说太重。" } },
      ],
      failureScenarios: [
        { stage: { en: "Assertion fails while threads are still parked", zh: "线程仍停在门口时断言失败" }, whatHappens: { en: "Without the `finally`, parked threads would keep the JVM busy and leak into later tests.", zh: "如果没有 `finally`，停住的线程会占用 JVM 并泄漏到后续测试。" }, recovery: { en: "`finally { gate.countDown(); pool.shutdownNow(); }`.", zh: "`finally { gate.countDown(); pool.shutdownNow(); }`。" } },
        { stage: { en: "Implementation deadlocks", zh: "实现发生死锁" }, whatHappens: { en: "An unbounded `get()` or `await()` would hang the build forever.", zh: "无上限的 `get()` 或 `await()` 会让构建永远挂起。" }, recovery: { en: "Every wait is bounded (60 s, 5 s, 10 s) and fails with a message.", zh: "所有等待都有上限（60 秒、5 秒、10 秒），并带信息失败。" } },
        { stage: { en: "Leader finishes before followers arrive", zh: "follower 到达前 leader 已完成" }, whatHappens: { en: "Late callers would become new leaders and `loads` would be 2 — a false failure caused by the test, not the code.", zh: "晚到的调用者会成为新 leader，`loads` 变成 2——这是测试导致的误报，不是代码问题。" }, recovery: { en: "The `release` latch holds the leader until the followers metric reaches 199.", zh: "`release` 闭锁把 leader 拦住，直到 followers 指标达到 199。" } },
        { stage: { en: "Asynchronous effect not yet visible", zh: "异步效果尚不可见" }, whatHappens: { en: "A direct assertion right after `join` would fail because the consumer has not committed yet.", zh: "在 `join` 之后立刻断言会失败，因为消费者还没提交。" }, recovery: { en: "Drive the consumer explicitly (`pollOnce`) or use `Eventually.await` with a deadline.", zh: "显式驱动消费者（`pollOnce`）或使用带截止时间的 `Eventually.await`。" } },
      ],
      recall: [
        { prompt: { en: "Why is a `CountDownLatch(1)` start gate better than starting threads in a loop?", zh: "为什么 `CountDownLatch(1)` 起跑门比在循环里启动线程更好？" }, answer: { en: "Because all threads are created and parked first, then released by one `countDown()`, so their critical sections overlap. In a loop, early threads finish before late ones start.", zh: "因为所有线程先被创建并停住，再由一次 `countDown()` 同时放行，临界区因此重叠。在循环里，早启动的线程会在晚启动的线程开始前就完成。" } },
        { prompt: { en: "How does `LocalSingleFlightTests` guarantee that the 199 callers are followers, not new leaders?", zh: "`LocalSingleFlightTests` 如何保证 199 个调用者是 follower 而不是新 leader？" }, answer: { en: "The leader signals `leaderRunning` from inside its loader and then blocks on `release`. The test submits followers only after `leaderRunning`, waits until the followers metric equals 199, and only then opens `release`.", zh: "leader 在 loader 内部发出 `leaderRunning` 信号后阻塞在 `release` 上。测试在 `leaderRunning` 之后才提交 follower，等到 followers 指标等于 199，然后才打开 `release`。" } },
        { prompt: { en: "Why count both QUEUED (10) and FULL (190)?", zh: "为什么要同时统计 QUEUED（10）和 FULL（190）？" }, answer: { en: "10 + 190 = 200 proves every call got a classified answer — none was lost or mapped to an unexpected error.", zh: "10 + 190 = 200 证明每次调用都得到了被分类的答复——没有丢失，也没有被映射成意外错误。" } },
      ],
      quizIds: ["q.m14.cc-start-gate", "q.m14.cc-forced-order", "q.m14.cc-barrier", "q.m14.cc-sleep-bug", "q.m14.cc-design"],
      exerciseId: "ex.deterministic-concurrency-test",
      interviewIds: ["q.m14.cc-interview"],
      spoken: {
        s30: "For concurrency tests we never start threads in a loop and sleep. We park all threads behind a CountDownLatch start gate and release them together, bound every wait, and assert on every store. When a specific interleaving matters, like followers joining a running rebuild, we force it with latches instead of hoping for it.",
        s60: "There are two styles in the project. The stress style uses a start gate: a thread pool with one thread per task, each task awaits a CountDownLatch, one countDown releases them all. With two hundred users and ten seats we assert ten queued and a hundred and ninety full, then check PostgreSQL, the Redis counter, the admitted set and that nothing is left pending. The deterministic style is for single-flight: the leader signals a latch from inside its loader and then blocks; we submit the followers, wait until a metric shows all of them joined, and only then release the leader. So the interleaving is guaranteed, not probabilistic. All waits are bounded, so a deadlock fails the test instead of hanging the build.",
        s120: "I'd separate two goals. One is to find races I didn't anticipate — that's a stress test. The other is to prove a specific interleaving behaves correctly — that's a deterministic test. For stress, the key is overlap. Starting threads in a loop gives almost none, because creating a thread is slower than a Redis call. So we use a start gate: a fixed pool sized to the task count, every task awaits a CountDownLatch, and one countDown releases all of them at once. We bound each future get to sixty seconds and clean up in finally. In the registration test two hundred users race for ten seats while two consumer instances drain the stream, and the assertions cover outcomes and conservation: exactly ten queued and a hundred ninety full, ten confirmed rows, seats taken ten, Redis counter zero, admitted set ten, and zero pending entries. For deterministic tests, like single-flight, a start gate isn't enough — the leader might finish before followers arrive. So the leader counts down a latch from inside its loader and then blocks on a release latch; the test submits a hundred ninety-nine followers, polls the followers metric until it's a hundred ninety-nine, then releases. We also use a CyclicBarrier the other way round: five loaders must all be inside at once or the barrier times out, which proves there is no global lock. The honest limitation is that these tests sample interleavings; the actual safety argument is the atomic primitive — the Lua script, the unique index, the conditional update — and the tests are evidence that we use it correctly.",
      },
      summary: {
        keyPoints: [
          { en: "Start gate (`CountDownLatch(1)`) = maximal overlap for stress tests.", zh: "起跑门（`CountDownLatch(1)`）= 压力测试的最大重叠。" },
          { en: "Latches that hold a thread inside the critical section = deterministic, forced interleavings.", zh: "把线程拦在临界区内的闭锁 = 确定性的强制交错。" },
          { en: "A barrier can assert *absence* of serialisation (no global lock).", zh: "栅栏可以断言*不存在*串行化（没有全局锁）。" },
          { en: "Every wait bounded; poll observable conditions (`Eventually`, metrics), never sleep a guess.", zh: "所有等待都有上限；轮询可观测条件（`Eventually`、指标），绝不 sleep 猜测的时长。" },
          { en: "Assert outcomes AND conservation across all stores.", zh: "同时断言结果和所有存储之间的守恒。" },
        ],
        misconceptions: [
          { en: "\"It passed 100 times, so it is thread-safe.\" — Tests sample interleavings; safety comes from atomic primitives.", zh: "“跑了 100 次都通过，所以是线程安全的。”——测试只是采样交错；安全性来自原子原语。" },
          { en: "\"More threads always means a better concurrency test.\" — Without a gate, more threads just run more sequentially.", zh: "“线程越多并发测试越好。”——没有起跑门，线程再多也只是更多地顺序执行。" },
        ],
      },
      glossary: ["g.m14-start-gate", "g.m14-deterministic-coordination", "g.m14-bounded-polling"],
      playgrounds: ["a-db-concurrency", "d-cache-stampede"],
      experiments: ["S02", "C04"],
    },

    // ------------------------------------------------------------------ m14-fault-injection (core)
    {
      id: "m14-fault-injection",
      moduleId: "m14",
      order: 50,
      title: { en: "Fault injection: simulating crashes, timeouts and stalled consumers in tests", zh: "故障注入：在测试中模拟崩溃、超时和停滞的消费者" },
      depth: "core",
      estMinutes: 75,
      prereqs: ["m14-testcontainers", "m07-unknown-outcomes", "m13-crash-windows"],
      goals: ["capstone", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The dangerous failures are **windows between two steps**: the database committed but the Kafka offset was never acknowledged; the Redis admission script ran but the client timed out; the stream consumer read an entry but died before `XACK`. In production these happen once in a while; when they do, a user is charged twice, loses a seat, or is told \"failed\" while actually registered. We need to reproduce each window **on demand, in a normal `mvn test`, without killing the test JVM**.",
        zh: "危险的故障发生在**两个步骤之间的窗口**：数据库已提交但 Kafka 位点从未确认；Redis 准入脚本已执行但客户端超时；Stream 消费者读到消息却在 `XACK` 之前死掉。生产中它们偶尔才发生；一旦发生，用户可能被重复处理、丢失座位，或被告知“失败”而实际已报名。我们需要在普通的 `mvn test` 中**按需复现每个窗口，并且不杀死测试 JVM**。",
      },
      prerequisiteKnowledge: {
        en: "Unknown outcomes (Module 07), crash windows of the outbox/inbox (Module 13), consumer groups and pending entries (Module 06), Testcontainers and `@MockitoSpyBean` (previous lessons). Java: `Error` vs `Exception`.",
        zh: "未知结果（模块 07）、outbox/inbox 的崩溃窗口（模块 13）、消费者组与 pending 消息（模块 06）、Testcontainers 与 `@MockitoSpyBean`（前几课）。Java：`Error` 与 `Exception` 的区别。",
      },
      naive: {
        explanation: {
          en: "Three naive ideas: (1) call `System.exit` / `Runtime.halt` in the code path during a test — it kills the **test JVM** and the whole suite; (2) make a mock throw *before* the call — that tests \"the command did not execute\", the easy window, not \"executed but the answer was lost\"; (3) add `Thread.sleep` and hope a timeout lands at the right moment — flaky.",
          zh: "三个朴素想法：(1) 在测试的代码路径里调用 `System.exit` / `Runtime.halt`——它会杀死**测试 JVM** 和整个测试套件；(2) 让 mock 在调用*之前*抛异常——测试的是“命令没执行”这个容易的窗口，而不是“已执行但答复丢失”；(3) 加 `Thread.sleep`，希望超时恰好在正确时刻发生——不稳定。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive: the mock never lets the command run", zh: "朴素做法：mock 根本不让命令执行" },
          code: `// NOT project code
when(seatStore.admit(eventId, "user-a"))
    .thenThrow(new QueryTimeoutException("timeout"));   // script NEVER ran in Redis
// Asserting "NOT_REGISTERED" afterwards proves only the easy case.
// The real danger: the script ran, THEN the client timed out.`,
        },
      },
      failure: {
        explanation: {
          en: "If the only timeout test is \"throw before executing\", a developer could \"fix\" a 503 by auto-retrying the join or by telling the user \"failed\" — and every test would stay green. In production the script *had* run: the retry or the message is wrong. Likewise, without a crash-after-commit test, an implementation that acknowledges the Kafka offset *before* the database commit loses events on a crash and nobody notices.",
          zh: "如果唯一的超时测试是“执行前就抛异常”，开发者可能通过自动重试报名或告诉用户“失败”来“修复”503——所有测试仍是绿的。但在生产中脚本*已经*执行了：重试或提示都是错的。同样，没有“提交后崩溃”的测试，一个在数据库提交*之前*就确认 Kafka 位点的实现会在崩溃时丢事件，却没人发现。",
        },
        mermaid: `sequenceDiagram
  participant C as Consumer
  participant DB as PostgreSQL
  participant K as Kafka
  C->>DB: BEGIN; inbox + projection + intent
  C->>DB: COMMIT
  Note over C: crash window: committed, not acknowledged
  C--xK: acknowledge (never sent)
  K-->>C: redeliver after restart
  C->>DB: inbox says duplicate: no second effect`,
      },
      solution: {
        en: "The project builds **seams** into production code and replaces only the dangerous part in tests.\n\n**1. Armable fault hooks — `FaultInjector` (notification-service).** The consumer calls `beforeProcessing()`, `beforeCommit()` (inside the transaction, after the effect statements) and `afterCommit()` (after the commit, before `acknowledgment.acknowledge()`) on every record. With nothing armed each hook is a single read of an `AtomicReference`. A fault is *counted* (`arm(mode, count)`, bounded by `MAX_COUNT = 1000`); crash modes are forced to count 1 and cleared *before* the halt. Arming is only possible through the lab controller, which exists only when `notification.perf-lab.enabled=true`.\n\n**2. Halting a process without killing the test — `ProcessHalter`.** Production: `ProcessHalter.RUNTIME = status -> Runtime.getRuntime().halt(status)` — \"no shutdown hooks, no transaction rollback code, no Kafka offset commit, exactly like a killed container\". Tests import `TestHalterConfig`, a `@Primary` bean that increments `HALTS` and throws `SimulatedHalt(137)`. `SimulatedHalt extends Error`, deliberately: retry and rollback-and-continue logic catches `Exception`, so an `Error` escapes it like a process death would; `TransactionTemplate` rolls the open transaction back (it rolls back on `Error` too), and the Kafka listener container stops — the test asserts `!container().isRunning()`. The \"restart\" is `container().start()`, and Kafka redelivers the unacknowledged record.\n\n**3. \"Executed, then the answer was lost\" — a spy that calls the real method and then throws.** `GroupEventAmbiguousAdmissionTests#executeThenTimeOut`: `doAnswer(call -> { call.callRealMethod(); throw new QueryTimeoutException(...); }).doCallRealMethod().when(seatStore).admit(...)`. The Lua script really runs in the real Redis container; the caller sees a timeout; a later call behaves normally.\n\n**4. Observing the inside of a transaction.** `theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt` stubs `beforeCommit` on a `@MockitoSpyBean FaultInjector` to read, through a *separate* connection, `inbox=0,acknowledged=false`, then throw a transient error; after the redelivery `afterCommit` records `inbox=1,acknowledged=false`. Order proven: statements → commit → acknowledge.\n\n**5. Lab fault switch — `PerfLabFaultSwitch` behind `ConsumerFaultGate` (activity-service).** `@ConditionalOnProperty(activity.perf-lab.enabled=true)`; the consumer gets it through an optional setter (`@Autowired(required = false)`), so without the lab no implementation exists and the consumer never calls it. Modes: `PAUSED_BEFORE_READ` (nothing is read: unread lag grows) and `STOP_AFTER_READ` (`XREADGROUP` but no processing, no `XACK`: entries become pending). A fault **auto-resets** after `activity.perf-lab.auto-reset` (default 300 s) and is exported as gauge `groupevent.perf.fault{mode}`.\n\n**6. Real infrastructure faults.** `docker pause` of the Redis container (previous lesson); `CannotGetJdbcConnectionException` or `QueryTimeoutException` thrown six times when `max-retries` is 3, to prove an outage is retried beyond the bound and never dead-lettered.\n\n**What these simulations do NOT prove.** `SimulatedHalt` is not a real death: heap, threads, the Hikari pool and the Spring context survive, and the restart happens in the same JVM without waiting for a Kafka session timeout. The activity fault switch \"does not kill the JVM or the container\" (`docs/performance-lab/LIMITATIONS.md`). A real `halt(137)` was exercised only in the lab experiments E05/E06 (recorded exit code 137). Network partitions, disk-full and broker failover are not simulated.",
        zh: "项目在生产代码中预留**接缝（seam）**，测试中只替换危险的那一部分。\n\n**1. 可布防的故障钩子——`FaultInjector`（notification-service）。** 消费者对每条消息都会调用 `beforeProcessing()`、`beforeCommit()`（事务内、业务语句执行之后）和 `afterCommit()`（提交之后、`acknowledgment.acknowledge()` 之前）。未布防时每个钩子只是一次 `AtomicReference` 读取。故障是*计次的*（`arm(mode, count)`，上限 `MAX_COUNT = 1000`）；崩溃模式强制计数为 1，并在 halt *之前*清除。只能通过实验室控制器布防，而控制器仅在 `notification.perf-lab.enabled=true` 时存在。\n\n**2. 不杀死测试的进程终止——`ProcessHalter`。** 生产实现：`ProcessHalter.RUNTIME = status -> Runtime.getRuntime().halt(status)`——“不运行 shutdown hook、不执行事务回滚代码、不提交 Kafka 位点，完全像被杀掉的容器”。测试导入 `TestHalterConfig`，它是一个 `@Primary` Bean，会递增 `HALTS` 并抛出 `SimulatedHalt(137)`。`SimulatedHalt extends Error` 是有意为之：重试和“回滚后继续”的逻辑捕获的是 `Exception`，`Error` 会像进程死亡一样穿透它；`TransactionTemplate` 会回滚未提交事务（遇到 `Error` 也会回滚）；Kafka 监听容器停止——测试断言 `!container().isRunning()`。“重启”就是 `container().start()`，Kafka 重新投递未确认的消息。\n\n**3. “已执行，但答复丢失”——先调用真实方法再抛异常的 spy。** `GroupEventAmbiguousAdmissionTests#executeThenTimeOut`：`doAnswer(call -> { call.callRealMethod(); throw new QueryTimeoutException(...); }).doCallRealMethod().when(seatStore).admit(...)`。Lua 脚本真的在 Redis 容器中执行；调用方看到超时；之后的调用表现正常。\n\n**4. 观察事务内部。** `theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt` 在 `@MockitoSpyBean FaultInjector` 上对 `beforeCommit` 打桩，通过*独立*连接读到 `inbox=0,acknowledged=false`，然后抛出瞬时错误；重新投递后，`afterCommit` 记录 `inbox=1,acknowledged=false`。证明的顺序：语句 → 提交 → 确认。\n\n**5. 实验室故障开关——`ConsumerFaultGate` 背后的 `PerfLabFaultSwitch`（activity-service）。** `@ConditionalOnProperty(activity.perf-lab.enabled=true)`；消费者通过可选 setter（`@Autowired(required = false)`）获得它，没有实验室时不存在任何实现，消费者也从不调用。模式：`PAUSED_BEFORE_READ`（什么都不读：未读积压增长）和 `STOP_AFTER_READ`（执行 `XREADGROUP` 但不处理、不 `XACK`：消息变为 pending）。故障在 `activity.perf-lab.auto-reset`（默认 300 秒）后**自动复位**，并以 gauge `groupevent.perf.fault{mode}` 导出。\n\n**6. 真实基础设施故障。** `docker pause` Redis 容器（上一课）；在 `max-retries` 为 3 时连续抛出六次 `CannotGetJdbcConnectionException` 或 `QueryTimeoutException`，证明故障会超出重试上限继续重试，绝不进入死信。\n\n**这些模拟不能证明什么。** `SimulatedHalt` 不是真正的死亡：堆、线程、Hikari 连接池和 Spring 上下文都还在，重启发生在同一个 JVM 内，也不需要等待 Kafka 会话超时。activity 的故障开关“不会杀死 JVM 或容器”（`docs/performance-lab/LIMITATIONS.md`）。真正的 `halt(137)` 只在实验 E05/E06 中执行过（记录的退出码为 137）。网络分区、磁盘写满和 broker 故障转移都没有被模拟。",
      },
      solutionMermaid: `flowchart LR
  subgraph prod[Production code]
    L[RegistrationEventListener] --> BP[faults.beforeProcessing]
    BP --> TX[InboxEventProcessor tx]
    TX --> BC[faults.beforeCommit]
    BC --> CM[COMMIT]
    CM --> AC[faults.afterCommit]
    AC --> ACK[acknowledge offset]
    AC -. crash mode .-> H[ProcessHalter.halt 137]
  end
  subgraph test[Test replacement]
    H -.-> TH["TestHalterConfig @Primary: HALTS++ ; throw SimulatedHalt (Error)"]
  end
  TH --> STOP[listener container stops]
  STOP --> RS["container().start() = restart"]
  RS --> RD[Kafka redelivers unacknowledged record]`,
      sourceRefs: [
        {
          ref: "m14.fault-injector",
          note: { en: "Read `crashIf` and `consume`: a crash fault takes one unit, clears itself (`compareAndSet(current, null)`) and only then calls `halter.halt(HALT_STATUS)`. Clearing first matters: after the restart the record is redelivered and must not crash again.", zh: "看 `crashIf` 和 `consume`：崩溃故障消耗一个单位、清除自身（`compareAndSet(current, null)`），然后才调用 `halter.halt(HALT_STATUS)`。先清除很重要：重启后消息会被重新投递，不能再次崩溃。" },
          io: {
            input: { en: "`arm(mode, count)` from the lab controller; hooks called by the consumer for every record.", zh: "实验室控制器调用 `arm(mode, count)`；消费者对每条消息调用钩子。" },
            sideEffects: { en: "Throws `TransientProcessingException` / `PermanentBusinessException`, or halts the process.", zh: "抛出 `TransientProcessingException` / `PermanentBusinessException`，或终止进程。" },
            failure: { en: "`IllegalArgumentException` for a count outside 1..1000.", zh: "计数超出 1..1000 时抛出 `IllegalArgumentException`。" },
          },
        },
        {
          ref: "m14.process-halter",
          note: { en: "An interface with one production constant. It exists \"only so that the test suite can observe the call without killing the test JVM\" — a seam for exactly one dangerous operation.", zh: "只有一个生产常量的接口。它存在“只是为了让测试套件观察调用而不杀死测试 JVM”——专为一个危险操作设计的接缝。" },
        },
        {
          ref: "m14.simulated-halt",
          note: { en: "Why `Error`: it must not be caught by retry or rollback-and-continue logic. The constructor disables the stack trace (`writableStackTrace = false`) — it is a signal, not a bug report.", zh: "为什么是 `Error`：它不能被重试或“回滚后继续”逻辑捕获。构造器关闭了堆栈跟踪（`writableStackTrace = false`）——它是信号，不是 bug 报告。" },
        },
        {
          ref: "m14.test-halter-config",
          note: { en: "`@TestConfiguration` + `@Primary` overrides the production halter only in tests that `@Import` it. The static `HALTS` counter lets a test wait for the crash with `Eventually.await`.", zh: "`@TestConfiguration` + `@Primary` 只在 `@Import` 它的测试中覆盖生产 halter。静态 `HALTS` 计数器让测试可以用 `Eventually.await` 等待崩溃发生。" },
        },
        {
          ref: "m14.crash-after-commit",
          note: { en: "The most important crash test: commit succeeded, acknowledgment lost. Assertions after the restart: one inbox row, one intent, `processed` +1 and `duplicate` +1 — the redelivery was detected by the inbox, not applied twice.", zh: "最重要的崩溃测试：提交成功、确认丢失。重启后的断言：一条 inbox 记录、一条 intent、`processed` +1、`duplicate` +1——重新投递被 inbox 识别，没有被重复应用。" },
        },
        {
          ref: "m14.execute-then-timeout",
          note: { en: "Three lines that model the hardest window precisely: `callRealMethod()` runs the Lua script, then the stub throws. `.doCallRealMethod()` makes the *next* call normal, so a retry test can follow.", zh: "三行代码精确模拟了最难的窗口：`callRealMethod()` 执行 Lua 脚本，然后桩抛出异常。`.doCallRealMethod()` 让*下一次*调用恢复正常，便于接着测试重试。" },
        },
        {
          ref: "m14.offset-after-tx",
          note: { en: "Proves an ordering with observations taken *inside* the windows: before commit `inbox=0,acknowledged=false`; after commit, before ack `inbox=1,acknowledged=false`. `CompletableFuture position` hands the record's offset to the hook.", zh: "通过在窗口*内部*观察来证明顺序：提交前 `inbox=0,acknowledged=false`；提交后、确认前 `inbox=1,acknowledged=false`。`CompletableFuture position` 把消息的位点传给钩子。" },
        },
        {
          ref: "m14.perf-fault-switch",
          note: { en: "Lab-only bean: conditional on a property, volatile state, auto-reset deadline, and a gauge per mode. A forgotten fault cannot persist beyond 5 minutes.", zh: "仅实验室使用的 Bean：依赖属性条件、volatile 状态、自动复位截止时间、每种模式一个 gauge。被遗忘的故障不会持续超过 5 分钟。" },
        },
        {
          ref: "m14.consumer-poll-once",
          note: { en: "The seam in the stream consumer: `faultGate == null ? NONE : faultGate.mode()`. `PAUSED_BEFORE_READ` returns immediately; `STOP_AFTER_READ` calls `readNew(false)` — entries become pending but are never processed or acknowledged.", zh: "Stream 消费者中的接缝：`faultGate == null ? NONE : faultGate.mode()`。`PAUSED_BEFORE_READ` 直接返回；`STOP_AFTER_READ` 调用 `readNew(false)`——消息变为 pending，但永远不会被处理或确认。" },
        },
        {
          ref: "m14.stop-after-read-test",
          note: { en: "After the fault: 2 pending, delivery count 1, lag 0, nothing confirmed. After clearing it: `XCLAIM` recovery confirms both, `reclaimed` +2, and there is no duplicate registration.", zh: "故障期间：2 条 pending、投递次数 1、lag 为 0、没有确认。清除故障后：`XCLAIM` 恢复路径确认两者，`reclaimed` +2，且没有重复报名。" },
        },
      ],
      testWalkthroughIds: ["wt.m14.crash-after-commit", "wt.m14.execute-then-timeout", "wt.m14.stop-after-read", "KafkaConsumerIntegrationTest#aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce", "KafkaConsumerIntegrationTest#theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt", "KafkaConsumerIntegrationTest#aDatabaseOutageIsRetriedBeyondTheBoundedRetriesAndNeverDropped", "FaultInjectorTest#crashBeforeCommitHaltsOnceThenClearsItself", "PerfLabFaultSwitchTests#faultAutoResetsAfterTheBoundedTime"],
      tradeoffs: [
        { option: { en: "Seams in production code (FaultInjector, ProcessHalter, ConsumerFaultGate)", zh: "生产代码中的接缝（FaultInjector、ProcessHalter、ConsumerFaultGate）" }, pros: { en: "Precise, repeatable windows; usable by tests and by the live lab.", zh: "精确、可重复的窗口；测试和实验室都能用。" }, cons: { en: "Production code carries test hooks: they must be inert by default, guarded by a property and a key, and bounded (auto-reset, max count).", zh: "生产代码带有测试钩子：默认必须无效，由属性和密钥保护，并有上限（自动复位、最大次数）。" } },
        { option: { en: "Mockito spies only", zh: "只用 Mockito spy" }, pros: { en: "No production changes.", zh: "不改生产代码。" }, cons: { en: "Can only intercept bean boundaries; cannot place a crash between commit and acknowledge inside one method.", zh: "只能拦截 Bean 边界；无法把崩溃放在同一方法内的提交与确认之间。" } },
        { option: { en: "Real process kill (lab E05/E06)", zh: "真实杀进程（实验 E05/E06）" }, pros: { en: "The real thing: JVM gone, session timeout, real redelivery.", zh: "真实情况：JVM 消失、会话超时、真实重新投递。" }, cons: { en: "Needs the whole Docker stack; slow; not part of `mvn test`.", zh: "需要整套 Docker 环境；慢；不属于 `mvn test`。" } },
      ],
      failureScenarios: [
        { stage: { en: "Crash before commit", zh: "提交前崩溃" }, whatHappens: { en: "The transaction rolls back: inbox 0, intents 0, offset not acknowledged.", zh: "事务回滚：inbox 为 0、intent 为 0、位点未确认。" }, recovery: { en: "Restart → redelivery → applied once (`aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce`).", zh: "重启 → 重新投递 → 只应用一次（`aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce`）。" } },
        { stage: { en: "Crash after commit, before acknowledge", zh: "提交后、确认前崩溃" }, whatHappens: { en: "Effect committed, offset not acknowledged.", zh: "业务效果已提交，位点未确认。" }, recovery: { en: "Redelivery hits the inbox primary key: counted as duplicate, no second effect.", zh: "重新投递撞上 inbox 主键：计为 duplicate，不产生第二次效果。" } },
        { stage: { en: "Redis script ran, client timed out", zh: "Redis 脚本已执行，客户端超时" }, whatHappens: { en: "503 with `outcome = UNKNOWN`; the user is actually QUEUED.", zh: "返回 503，`outcome = UNKNOWN`；用户实际已是 QUEUED。" }, recovery: { en: "Status read tells the truth; a retry returns DUPLICATE, never a second seat.", zh: "状态读取说出真相；重试返回 DUPLICATE，绝不会占第二个座位。" } },
        { stage: { en: "Consumer read but never acknowledged", zh: "消费者已读取但从未确认" }, whatHappens: { en: "Entries pending with delivery count 1; unread lag 0.", zh: "消息处于 pending，投递次数为 1；未读 lag 为 0。" }, recovery: { en: "`XPENDING` + `XCLAIM` after min-idle; fulfillment is idempotent.", zh: "min-idle 之后 `XPENDING` + `XCLAIM`；履约是幂等的。" } },
        { stage: { en: "A lab fault is left armed", zh: "实验室故障被遗留布防" }, whatHappens: { en: "Registrations would stop being fulfilled.", zh: "报名会停止被履约。" }, recovery: { en: "Auto-reset after 300 s; the gauge `groupevent.perf.fault` makes the state visible; the switch does not exist unless the lab property is set.", zh: "300 秒后自动复位；gauge `groupevent.perf.fault` 让状态可见；不设置实验室属性时开关根本不存在。" } },
      ],
      recall: [
        { prompt: { en: "Why is `SimulatedHalt` an `Error` and not a `RuntimeException`?", zh: "为什么 `SimulatedHalt` 是 `Error` 而不是 `RuntimeException`？" }, answer: { en: "Retry and rollback-and-continue code catches exceptions. An `Error` escapes that logic like a process death would: the transaction template rolls back and the listener container stops instead of retrying the record.", zh: "重试和“回滚后继续”的代码捕获的是异常。`Error` 会像进程死亡一样穿透这些逻辑：事务模板回滚，监听容器停止，而不是重试这条消息。" } },
        { prompt: { en: "How does `executeThenTimeOut` differ from `thenThrow(new QueryTimeoutException(...))`?", zh: "`executeThenTimeOut` 与 `thenThrow(new QueryTimeoutException(...))` 有什么不同？" }, answer: { en: "It calls the real method first, so the Lua script runs in Redis and admits the user, and only then throws. `thenThrow` alone never runs the script and only tests the \"not executed\" case.", zh: "它先调用真实方法，Lua 脚本在 Redis 中执行并准入用户，然后才抛异常。单独的 `thenThrow` 从不执行脚本，只测到“未执行”的情况。" } },
        { prompt: { en: "Name two things the simulated crash cannot prove.", zh: "说出模拟崩溃不能证明的两件事。" }, answer: { en: "That a real JVM death behaves the same (memory, threads and pools survive in the test), and the Kafka session-timeout path (the restart is in the same JVM). Network partitions are also not simulated.", zh: "真实 JVM 死亡是否表现相同（测试中内存、线程和连接池都还在），以及 Kafka 会话超时路径（重启发生在同一 JVM）。网络分区也没有被模拟。" } },
      ],
      quizIds: ["q.m14.fi-error", "q.m14.fi-window", "q.m14.fi-spy-real", "q.m14.fi-limits", "q.m14.fi-order"],
      exerciseId: "ex.consumer-crash-test",
      interviewIds: ["q.m14.fi-interview"],
      spoken: {
        s30: "We inject faults through seams in the code. The Kafka consumer calls hooks before processing, before commit and after commit. A crash mode calls a ProcessHalter, which in production is Runtime.halt, and in tests throws a SimulatedHalt error. So we can crash between commit and acknowledge, restart the listener, and prove the inbox gives exactly one effect.",
        s60: "The failures that matter are windows between two steps — committed but not acknowledged, executed but the response lost, read but not acked. To test them we put small seams in production code. The notification consumer calls FaultInjector hooks at three points, and the crash modes call a ProcessHalter interface. Production halts the JVM with exit code 137; tests replace it with a primary bean that throws SimulatedHalt, which is an Error so retry logic can't swallow it. The transaction rolls back or stays committed depending on the hook, the listener stops, we restart it, and assert one inbox row and one duplicate count. For Redis we use a spy that calls the real admission and then throws a timeout, which reproduces the 503-but-admitted case exactly.",
        s120: "I think about fault injection as: which window can go wrong, and how do I place a failure exactly there, repeatably. In the notification-service consumer there are three hooks — before processing, before commit inside the transaction, and after commit before the offset acknowledgment. They're no-ops unless armed, and arming is only possible through a lab endpoint that exists behind a property and a key. Crash modes call ProcessHalter. In production that's Runtime.halt with 137: no shutdown hooks, no rollback code, no offset commit, like a killed container. In tests a TestHalterConfig replaces it with a bean that counts the call and throws SimulatedHalt. It's an Error on purpose, because our retry logic catches exceptions and an Error has to escape like a death would. The test waits until the halt count increases, checks the container stopped and the offset wasn't acknowledged, restarts the container, and asserts exactly one inbox row, one intent, and one counted duplicate. For the Redis side, the hard case is that the Lua script ran but the client timed out. A Mockito spy calls the real method and then throws, so Redis really admitted the user, the API returns 503 unknown, and the status endpoint later says queued, then confirmed. We even pause the Redis container for the real version. The limitation I'd state clearly: a simulated halt keeps the JVM alive, so it doesn't test session timeouts or memory loss; the real halt with exit 137 was only done in the Docker lab experiments.",
      },
      summary: {
        keyPoints: [
          { en: "Inject at the window: before commit, after commit/before ack, executed-then-lost, read-but-not-acked.", zh: "在窗口处注入：提交前、提交后确认前、已执行后丢失、已读未确认。" },
          { en: "Seams (`FaultInjector`, `ProcessHalter`, `ConsumerFaultGate`) are inert by default, property-guarded and bounded.", zh: "接缝（`FaultInjector`、`ProcessHalter`、`ConsumerFaultGate`）默认无效、受属性保护且有上限。" },
          { en: "A test crash = `SimulatedHalt` (an `Error`) + stopped container + `container().start()` restart.", zh: "测试中的崩溃 = `SimulatedHalt`（一个 `Error`）+ 停止的容器 + `container().start()` 重启。" },
          { en: "Spy that calls the real method and then throws reproduces \"executed but answer lost\".", zh: "先调用真实方法再抛异常的 spy，复现“已执行但答复丢失”。" },
          { en: "Say what is not proven: real JVM death, session timeout, partitions.", zh: "说明没被证明的部分：真实 JVM 死亡、会话超时、网络分区。" },
        ],
        misconceptions: [
          { en: "\"Throwing an exception from a mock simulates a timeout.\" — Only the not-executed half; the executed-then-lost half needs `callRealMethod()`.", zh: "“让 mock 抛异常就模拟了超时。”——只是“未执行”那一半；“已执行后丢失”需要 `callRealMethod()`。" },
          { en: "\"The crash tests prove recovery from a real process kill.\" — They simulate it in-JVM; the real kill was only exercised in lab E05/E06.", zh: "“崩溃测试证明了从真实杀进程中恢复。”——它们在 JVM 内模拟；真实杀进程只在实验 E05/E06 中执行过。" },
        ],
      },
      glossary: ["g.m14-fault-injection", "g.m14-seam", "g.m14-simulated-halt"],
      playgrounds: ["c-stream-recovery", "j-inbox"],
      experiments: ["E05", "E06", "S05"],
    },

    // ------------------------------------------------------------------ m14-e2e-perf-regression
    {
      id: "m14-e2e-perf-regression",
      moduleId: "m14",
      order: 60,
      title: { en: "E2E, performance-lab and regression tests — and the honest test pyramid", zh: "端到端测试、性能实验室测试与回归测试——以及诚实的测试金字塔" },
      depth: "concept",
      estMinutes: 40,
      prereqs: ["m14-fault-injection"],
      goals: ["capstone", "l4", "l5"],
      businessProblem: {
        en: "JUnit with containers proves a lot inside one JVM, but a reviewer asks: \"Does it work through Keycloak, the real services and a paused Redis? How fast is it? And when you fixed a bug, what stops it coming back?\" Each question needs a different kind of test, with a different cost and a different claim.",
        zh: "带容器的 JUnit 能在一个 JVM 内证明很多事，但评审会问：“经过 Keycloak、真实服务和被暂停的 Redis 还能工作吗？有多快？修过的 bug 靠什么防止复发？”每个问题需要不同类型的测试，成本不同，能支撑的论断也不同。",
      },
      solution: {
        en: "**Live end-to-end harness.** Commit `0f300a4` (\"test(e2e): add live backend registration and authorization scenarios\") added `Project/Frontend/e2e/group-events/` — a Node script (`run.mjs`) that drives the **real** stack with real Keycloak tokens, real activity-service, real Redis and PostgreSQL: 23 scenarios (queued→confirmed, duplicate join, concurrent last seat, full/cancelled/closed/not-open, recovery, cancel, a 503 while Redis is paused that still resolves, the admin authorization matrix, read-API isolation). Each scenario records many named checks and is PASS only if every check passed. The runbook records two complete runs on 2026-11-29: 23 scenarios each, all PASS, 260 checks — and states honestly that the `XCLAIM` reclaim path was **not** observed live, so it is covered only by `GroupEventRegistrationRecoveryTests`. The harness is **not** in CI and **not** in the JUnit/Vitest inventory; it needs a running stack and credentials from the environment.\n\n**In-process E2E.** `GroupEventPollerEndToEndTests` uses the real scheduled poller (no manual `pollOnce`) and `@DirtiesContext`.\n\n**Performance-lab logic tests** (`perf-lab/server/test/*.test.js`, Node's built-in test runner). They test the *measuring instrument*, not the system: nearest-rank percentiles (`stats.test.js`), \"timeouts are infrastructure errors with null latency, never 0\" (`load.test.js`), and the verifier's rule that a non-quiescent or unreadable snapshot is **INCONCLUSIVE, never PASS** (`verifier.test.js`). A buggy percentile function would make every recorded number wrong, so the tool itself deserves tests.\n\n**Performance experiments** (S01–S08, C01–C12, E01–E18) are recorded runs, not CI tests: one laptop, numbers \"characterise this laptop, not production scale\" (Module 15).\n\n**Regression tests** pin a fixed bug with its own name. Example: `GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken` — a stale JPA entity is saved after a native UPDATE changed `seats_taken`; the column is `updatable = false, insertable = false`, so the save must not overwrite it. Others: `KafkaConsumerIntegrationTest#aFailedDeadLetterPublicationDoesNotLoseOrCommitTheRecord`, `CdcDeadLetterFailureTests`.\n\n**What runs where (verified from `ci.yml`):** CI runs `mvn -B -ntp test` for every backend module and the frontend `npm test` (Vitest) — not the live E2E harness, not the perf-lab Node tests, not the Local Demo.",
        zh: "**真实环境端到端脚本。** 提交 `0f300a4`（“test(e2e): add live backend registration and authorization scenarios”）新增了 `Project/Frontend/e2e/group-events/`——一个 Node 脚本（`run.mjs`），使用真实的 Keycloak 令牌、真实 activity-service、真实 Redis 和 PostgreSQL 驱动**真实**系统：23 个场景（排队→确认、重复报名、并发抢最后一个座位、满员/取消/关闭/未开放、恢复、取消报名、Redis 暂停期间返回 503 但最终能解决、管理员授权矩阵、读接口隔离）。每个场景记录多个命名检查，只有全部检查通过才算 PASS。运行手册记录了 2026-11-29 的两次完整运行：每次 23 个场景，全部 PASS，共 260 个检查——并诚实说明 `XCLAIM` 回收路径在真实环境中**没有**被触发，因此只由 `GroupEventRegistrationRecoveryTests` 覆盖。该脚本**不在** CI 中，也**不在** JUnit/Vitest 测试清单中；它需要运行中的环境和来自环境变量的凭据。\n\n**进程内端到端。** `GroupEventPollerEndToEndTests` 使用真实的定时轮询器（不手动 `pollOnce`）并配合 `@DirtiesContext`。\n\n**性能实验室逻辑测试**（`perf-lab/server/test/*.test.js`，Node 内置测试运行器）。它们测试的是*测量工具*而不是系统：最近秩百分位（`stats.test.js`）、“超时是基础设施错误，延迟为 null，绝不是 0”（`load.test.js`），以及验证器规则：未静止或不可读的快照是 **INCONCLUSIVE，绝不是 PASS**（`verifier.test.js`）。百分位函数有 bug 会让所有记录的数字都错，所以工具本身也值得测试。\n\n**性能实验**（S01–S08、C01–C12、E01–E18）是录制的运行，不是 CI 测试：一台笔记本，数字“只描述这台笔记本，不代表生产规模”（模块 15）。\n\n**回归测试**用独立命名固定一个已修复的 bug。例如 `GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken`——原生 UPDATE 修改 `seats_taken` 后再保存一个过期的 JPA 实体；该列是 `updatable = false, insertable = false`，所以保存不能覆盖它。其他例子：`KafkaConsumerIntegrationTest#aFailedDeadLetterPublicationDoesNotLoseOrCommitTheRecord`、`CdcDeadLetterFailureTests`。\n\n**什么在哪里运行（已从 `ci.yml` 确认）：** CI 对每个后端模块运行 `mvn -B -ntp test`，并运行前端 `npm test`（Vitest）——不运行真实环境 E2E 脚本、不运行 perf-lab 的 Node 测试、不运行 Local Demo。",
      },
      sourceRefs: [
        { ref: "m14.e2e-harness-scenario", note: { en: "A scenario collects named checks; any failed check makes it FAIL, and a `Skip` makes it NOT RUN instead of silently passing.", zh: "一个场景收集多个命名检查；任何检查失败都会使其 FAIL，`Skip` 则使其为 NOT RUN，而不是悄悄通过。" } },
        { ref: "m14.e2e-last-seat", note: { en: "The live version of the last-seat race: N real users with real tokens, `Promise.all` of joins, exactly one 202, the rest `409 FULL`, then a consistency check across database, Redis counter and admitted set.", zh: "最后一个座位竞争的真实版本：N 个真实用户持真实令牌，`Promise.all` 并发报名，恰好一个 202，其余 `409 FULL`，然后对数据库、Redis 计数器和已准入集合做一致性检查。" } },
        { ref: "m14.verifier-test", note: { en: "Testing the judge: busy or unreadable data must never be reported as PASS.", zh: "测试裁判本身：忙碌或不可读的数据绝不能被报告为 PASS。" } },
        { ref: "m14.stale-save-regression", note: { en: "A regression test named after the bug it prevents: a stale entity save must not overwrite `seats_taken`.", zh: "以其防止的 bug 命名的回归测试：保存过期实体不能覆盖 `seats_taken`。" } },
      ],
      testWalkthroughIds: ["GroupEventPollerEndToEndTests#scheduledPollerConfirmsAJoinWithoutHelp", "verifier.test.js#not quiescent or unreadable data is INCONCLUSIVE, never PASS", "stats.test.js#nearest-rank percentiles", "load.test.js#timeouts and refused connections are infrastructure errors with null latency (never 0)", "GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken", "KafkaConsumerIntegrationTest#aFailedDeadLetterPublicationDoesNotLoseOrCommitTheRecord"],
      tradeoffs: [
        { option: { en: "Live E2E harness", zh: "真实环境 E2E 脚本" }, pros: { en: "Real tokens, real routing, real outages — highest realism.", zh: "真实令牌、真实路由、真实故障——最真实。" }, cons: { en: "Needs a running stack and credentials; slow; not in CI; harder to localise a failure.", zh: "需要运行中的环境和凭据；慢；不在 CI 中；失败难以定位。" } },
        { option: { en: "Container integration tests in CI", zh: "CI 中的容器集成测试" }, pros: { en: "Every change, repeatable, precise.", zh: "每次变更都跑、可重复、精确。" }, cons: { en: "One JVM, mocked JWT decoder, no edge proxy.", zh: "单 JVM、mock 的 JWT 解码器、没有边缘代理。" } },
      ],
      recall: [
        { prompt: { en: "Which test layers does CI run, and which does it not?", zh: "CI 运行哪些测试层，不运行哪些？" }, answer: { en: "CI runs all backend `mvn test` modules (with Testcontainers) and frontend Vitest. It does not run the live E2E harness, the perf-lab Node tests, the performance experiments or the Local Demo.", zh: "CI 运行所有后端 `mvn test` 模块（带 Testcontainers）和前端 Vitest。不运行真实环境 E2E 脚本、perf-lab Node 测试、性能实验或 Local Demo。" } },
        { prompt: { en: "Why test the perf-lab verifier and statistics code?", zh: "为什么要测试 perf-lab 的验证器和统计代码？" }, answer: { en: "Because every recorded number and verdict comes from them. A wrong percentile or a verifier that reports PASS on incomplete data would silently corrupt all evidence.", zh: "因为每个记录的数字和结论都来自它们。错误的百分位或在数据不完整时报告 PASS 的验证器，会悄悄污染所有证据。" } },
      ],
      quizIds: ["q.m14.e2e-layers", "q.m14.e2e-reclaim-live"],
      summary: {
        keyPoints: [
          { en: "Live E2E (23 scenarios, 260 checks, two PASS runs) proves the real stack — outside CI.", zh: "真实环境 E2E（23 个场景、260 个检查、两次 PASS）证明了真实系统——在 CI 之外。" },
          { en: "Perf-lab tests verify the measuring tool: unknown is null or INCONCLUSIVE, never 0 or PASS.", zh: "perf-lab 测试验证测量工具：未知是 null 或 INCONCLUSIVE，绝不是 0 或 PASS。" },
          { en: "Regression tests carry the bug's name and pin the fix.", zh: "回归测试以 bug 命名，固定修复。" },
          { en: "State coverage gaps honestly (e.g. XCLAIM never observed live).", zh: "诚实说明覆盖缺口（例如 XCLAIM 从未在真实环境中被观察到）。" },
        ],
        misconceptions: [
          { en: "\"CI is green, so the live system works.\" — CI does not run the live harness or the Local Demo.", zh: "“CI 是绿的，所以真实系统没问题。”——CI 不运行真实环境脚本或 Local Demo。" },
          { en: "\"Performance numbers from the lab are capacity numbers.\" — They describe one laptop.", zh: "“实验室的性能数字就是容量数字。”——它们只描述一台笔记本。" },
        ],
      },
      glossary: ["g.m14-regression-test"],
      experiments: ["S04"],
    },
  ],

  // ======================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m14.gate-cancel-order",
      testId: "EventRegistrationGateTests#cancellationReleasesRedisOnlyAfterPostgresCommit",
      kind: "unit",
      guarantee: { en: "On cancellation, the Java code commits the PostgreSQL transaction before it releases the Redis seat.", zh: "取消报名时，Java 代码先提交 PostgreSQL 事务，再释放 Redis 座位。" },
      withoutImplementation: { en: "If `release` ran before (or inside) the transaction, a rollback would leave Redis with a returned seat for a registration PostgreSQL still holds — a seat could be sold twice.", zh: "如果 `release` 在事务之前（或事务之中）执行，回滚后 Redis 中多出一个归还的座位，而 PostgreSQL 仍持有该报名——座位可能被卖两次。" },
      whyNecessary: { en: "Ordering bugs are invisible in the return value: `cancel` returns true either way.", zh: "顺序 bug 在返回值中不可见：无论哪种顺序 `cancel` 都返回 true。" },
      realDeps: { en: "`EventRegistrationService` itself and a real `SimpleMeterRegistry`.", zh: "`EventRegistrationService` 本身和真实的 `SimpleMeterRegistry`。" },
      mockedDeps: { en: "`EventRegistrationRepository`, `GroupEventRepository`, `GroupEventSeatStore`, `PlatformTransactionManager` (and a mocked `TransactionStatus`).", zh: "`EventRegistrationRepository`、`GroupEventRepository`、`GroupEventSeatStore`、`PlatformTransactionManager`（以及 mock 的 `TransactionStatus`）。" },
      dataSetup: { en: "`transactionCanCommit()` stubs `getTransaction`; the event exists; `tryCancelRegistration` and `tryReleaseSeat` each report 1 row; `release` returns true.", zh: "`transactionCanCommit()` 对 `getTransaction` 打桩；活动存在；`tryCancelRegistration` 和 `tryReleaseSeat` 各返回 1 行；`release` 返回 true。" },
      operation: { en: "`service.cancel(eventId, subject)`.", zh: "`service.cancel(eventId, subject)`。" },
      assertions: { en: "Returns true; `inOrder(transactionManager, seats)` verifies `commit(...)` then `release(eventId, subject)`.", zh: "返回 true；`inOrder(transactionManager, seats)` 验证先 `commit(...)` 后 `release(eventId, subject)`。" },
      whyAssertionsProve: { en: "`InOrder` fails if the release call happens before the commit call on the mock.", zh: "如果在 mock 上 release 调用发生在 commit 调用之前，`InOrder` 会失败。" },
      wouldFailIf: { en: "The release moved inside the `TransactionTemplate` callback, or was called before it.", zh: "release 被移到 `TransactionTemplate` 回调内部，或在其之前调用。" },
      doesNotProve: { en: "That PostgreSQL really committed, that the SQL is correct, or how concurrent cancels behave — see `EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat` for the real-database version.", zh: "不能证明 PostgreSQL 真的提交、SQL 正确，或并发取消时的行为——真实数据库版本见 `EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat`。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=EventRegistrationGateTests#cancellationReleasesRedisOnlyAfterPostgresCommit",
      interviewAngle: { en: "\"How do you test ordering between two systems in a unit test — and what's the limit?\" Show `inOrder`, then say the real guarantee needs an integration test.", zh: "“单元测试中如何测试两个系统之间的顺序——局限是什么？”展示 `inOrder`，再说明真实保证需要集成测试。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Stub the transaction manager, both repositories and the seat store so the happy path runs.", zh: "对事务管理器、两个仓库和座位存储打桩，让正常路径执行。" } },
        { label: { en: "Act", zh: "执行（Act）" }, detail: { en: "Call `cancel`.", zh: "调用 `cancel`。" } },
        { label: { en: "Assert order", zh: "断言顺序" }, detail: { en: "`order.verify(transactionManager).commit(...)` then `order.verify(seats).release(...)`.", zh: "先 `order.verify(transactionManager).commit(...)`，再 `order.verify(seats).release(...)`。" } },
      ],
      predict: { question: { en: "If `release` threw `RedisConnectionFailureException` after the commit, what should `cancel` return?", zh: "如果 `release` 在提交后抛出 `RedisConnectionFailureException`，`cancel` 应该返回什么？" }, answer: { en: "Still true — the committed cancellation stands, and `groupevent.redis.release.failed` is incremented (`redisFailureAfterCancelDoesNotChangeCommittedResult`).", zh: "仍然是 true——已提交的取消有效，并且 `groupevent.redis.release.failed` 加一（`redisFailureAfterCancelDoesNotChangeCommittedResult`）。" } },
      productionRefs: ["m14.service-test-ctor"],
      prereqLessons: ["m14-unit-mockito"],
    },
    {
      id: "wt.m14.real-redis-pause",
      testId: "GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes",
      kind: "fault-injection",
      guarantee: { en: "When Redis freezes during a join, the API reports an UNKNOWN outcome; after Redis resumes, the buffered admission executes exactly once and the user ends CONFIRMED with one seat.", zh: "报名期间 Redis 冻结时，API 报告 UNKNOWN 结果；Redis 恢复后，缓冲的准入只执行一次，用户最终为 CONFIRMED 且只占一个座位。" },
      withoutImplementation: { en: "A service that mapped the timeout to \"not registered\" would mislead the user, and a server-side automatic retry could admit twice.", zh: "把超时映射为“未报名”的服务会误导用户，服务端自动重试可能准入两次。" },
      whyNecessary: { en: "Only a real frozen Redis shows that a command written to the socket can still execute after the client gave up. A mock cannot reproduce buffered execution.", zh: "只有真实冻结的 Redis 才能证明：已写入 socket 的命令在客户端放弃后仍可能执行。mock 无法复现缓冲执行。" },
      realDeps: { en: "Real Redis and PostgreSQL containers, the real Lua script, the real consumer, the Docker API via `DockerClientFactory`.", zh: "真实 Redis 和 PostgreSQL 容器、真实 Lua 脚本、真实消费者、通过 `DockerClientFactory` 访问 Docker API。" },
      mockedDeps: { en: "`JwtDecoder` and `TrailCatalogClient` from the base class. The seat-store spy is reset (`Mockito.reset(seatStore)`) so the real method runs.", zh: "基类中的 `JwtDecoder` 和 `TrailCatalogClient`。座位存储 spy 被重置（`Mockito.reset(seatStore)`），因此执行真实方法。" },
      dataSetup: { en: "A new event with 12 seats.", zh: "一个 12 个座位的新活动。" },
      concurrencyControl: { en: "None needed: the pause is a deterministic infrastructure state. Recovery is awaited with `Eventually.await(..., 15 s, ...)`.", zh: "不需要：暂停是确定性的基础设施状态。用 `Eventually.await(..., 15 s, ...)` 等待恢复。" },
      operation: { en: "Pause the Redis container, call `join` (expect `RedisAdmissionUnavailableException` with outcome UNKNOWN), unpause in `finally`, wait for QUEUED, run one consumer poll, join again.", zh: "暂停 Redis 容器，调用 `join`（期望抛出 outcome 为 UNKNOWN 的 `RedisAdmissionUnavailableException`），在 `finally` 中恢复，等待 QUEUED，执行一次消费者轮询，再次报名。" },
      assertions: { en: "Outcome UNKNOWN; later QUEUED; remaining seats 11; after `pollOnce` CONFIRMED; exactly 1 registration row; seats still 11; a second `join` returns CONFIRMED and seats stay 11.", zh: "结果 UNKNOWN；之后 QUEUED；剩余座位 11；`pollOnce` 后 CONFIRMED；恰好 1 条报名记录；座位仍为 11；再次 `join` 返回 CONFIRMED，座位保持 11。" },
      whyAssertionsProve: { en: "Seats 11 (not 10) after the retry proves the DUPLICATE branch made the retry idempotent; one row proves fulfillment ran once.", zh: "重试后座位是 11（不是 10）证明 DUPLICATE 分支使重试幂等；一条记录证明履约只执行了一次。" },
      wouldFailIf: { en: "The service treated the timeout as a definite failure, the script were not idempotent for duplicates, or the unpause were skipped.", zh: "服务把超时当作确定失败、脚本对重复请求不幂等，或跳过了恢复容器。" },
      doesNotProve: { en: "Behaviour under a Redis *crash with data loss* (the counter would be missing), Redis replication/failover, or network partitions between several app instances.", zh: "不能证明 Redis *崩溃并丢失数据*时的行为（计数器会缺失）、Redis 复制/故障转移，或多个应用实例之间的网络分区。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAmbiguousAdmissionTests#realRedisPauseShowsTheTimedOutAdmissionStillExecutes",
      interviewAngle: { en: "\"What does a 503 on a join mean?\" — Unknown, not failed; show this test as proof that the command can still execute.", zh: "“报名返回 503 意味着什么？”——未知，而不是失败；用这个测试证明命令仍可能执行。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Reset the spy; create an event; get the Redis container id.", zh: "重置 spy；创建活动；获取 Redis 容器 id。" }, expectedState: { en: "seats = 12", zh: "seats = 12" } },
        { label: { en: "Freeze", zh: "冻结" }, detail: { en: "`pauseContainerCmd(containerId)`; `join` times out after the 2 s Redis timeout.", zh: "`pauseContainerCmd(containerId)`；`join` 在 2 秒 Redis 超时后超时。" }, expectedState: { en: "Exception outcome = UNKNOWN; command buffered", zh: "异常 outcome = UNKNOWN；命令被缓冲" } },
        { label: { en: "Resume", zh: "恢复" }, detail: { en: "`unpauseContainerCmd` in `finally`; poll status until QUEUED.", zh: "在 `finally` 中 `unpauseContainerCmd`；轮询状态直到 QUEUED。" }, expectedState: { en: "seats = 11, admitted = {user-a}", zh: "seats = 11，admitted = {user-a}" } },
        { label: { en: "Fulfil and retry", zh: "履约并重试" }, detail: { en: "`pollOnce`; status CONFIRMED; a second join is idempotent.", zh: "`pollOnce`；状态 CONFIRMED；第二次报名是幂等的。" }, expectedState: { en: "1 row, seats = 11", zh: "1 条记录，seats = 11" } },
      ],
      predict: { question: { en: "After unpausing, how many seats remain, given the join \"failed\" with 503?", zh: "恢复后，在报名以 503“失败”的情况下，还剩多少座位？" }, answer: { en: "11 — the buffered script executed and admitted the user.", zh: "11——缓冲的脚本执行了，用户已被准入。" } },
      productionRefs: ["core.reg-admit", "core.admit-lua"],
      prereqLessons: ["m14-testcontainers", "m07-unknown-outcomes"],
    },
    {
      id: "wt.m14.singleflight-leader-latch",
      testId: "LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
      kind: "concurrency",
      guarantee: { en: "200 concurrent callers of one cold key run the loader exactly once: one LEADER, 199 FOLLOWERS sharing its value.", zh: "同一个冷 key 的 200 个并发调用者只执行一次 loader：一个 LEADER，199 个 FOLLOWER 共享其结果。" },
      withoutImplementation: { en: "Without single-flight, all 200 callers would run the database load (a stampede).", zh: "没有 single-flight，200 个调用者都会执行数据库加载（缓存击穿/踩踏）。" },
      whyNecessary: { en: "The property is only meaningful when followers arrive *while* the leader is loading; this test forces that interleaving.", zh: "只有 follower 在 leader 加载*期间*到达，这个性质才有意义；本测试强制出现这种交错。" },
      realDeps: { en: "Real `LocalSingleFlight`, real `ReadCacheMetrics` on a `SimpleMeterRegistry`, real threads.", zh: "真实 `LocalSingleFlight`、基于 `SimpleMeterRegistry` 的真实 `ReadCacheMetrics`、真实线程。" },
      mockedDeps: { en: "None. No Spring, no containers.", zh: "无。没有 Spring，没有容器。" },
      dataSetup: { en: "A random key; an `AtomicInteger loads`; two latches `leaderRunning` and `release`; a 200-thread pool.", zh: "一个随机 key；`AtomicInteger loads`；两个闭锁 `leaderRunning` 和 `release`；200 线程的线程池。" },
      concurrencyControl: { en: "Leader submitted first and held inside its loader by `release`; followers submitted after `leaderRunning`; release opened only after the followers metric reaches 199 (bounded 5 s).", zh: "leader 先提交，并被 `release` 拦在 loader 内；`leaderRunning` 之后才提交 follower；followers 指标达到 199（最多 5 秒）后才打开 release。" },
      operation: { en: "200 calls of `flights.execute(key, 10 s, loader)`.", zh: "200 次调用 `flights.execute(key, 10 s, loader)`。" },
      assertions: { en: "All values \"value\"; `loads == 1`; 1 LEADER and 199 FOLLOWER roles; `inflightCount() == 0`; `metrics.inflight() == 0`.", zh: "所有结果为 \"value\"；`loads == 1`；1 个 LEADER、199 个 FOLLOWER；`inflightCount() == 0`；`metrics.inflight() == 0`。" },
      whyAssertionsProve: { en: "`loads == 1` proves the second loader body never ran; the empty in-flight map proves no entry leaked after completion.", zh: "`loads == 1` 证明第二个 loader 函数体从未执行；in-flight 映射为空证明完成后没有泄漏条目。" },
      wouldFailIf: { en: "Registration of the in-flight future were not atomic (e.g. check then put), or the entry were not removed after completion.", zh: "in-flight future 的注册不是原子的（例如先检查再 put），或完成后未删除条目。" },
      doesNotProve: { en: "Cross-JVM coalescing (that is the Redis lock, Module 09), behaviour under loader failure (separate test) or timeouts (separate test).", zh: "不能证明跨 JVM 的合并（那是 Redis 锁，模块 09）、loader 失败时的行为（另有测试）或超时（另有测试）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=LocalSingleFlightTests#twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce",
      interviewAngle: { en: "\"How do you make a concurrency test deterministic?\" — Hold one thread inside the critical section with a latch, wait for an observable condition, then release.", zh: "“如何让并发测试具有确定性？”——用闭锁把一个线程拦在临界区内，等待可观测条件，然后放行。" },
      steps: [
        { label: { en: "Start the leader", zh: "启动 leader" }, detail: { en: "Its loader increments `loads`, counts down `leaderRunning`, waits on `release`.", zh: "它的 loader 递增 `loads`，countDown `leaderRunning`，等待 `release`。" }, expectedState: { en: "loads = 1, leader blocked inside", zh: "loads = 1，leader 阻塞在内部" } },
        { label: { en: "Add followers", zh: "加入 follower" }, detail: { en: "Submit 199 callers whose loader would increment `loads` if it ever ran.", zh: "提交 199 个调用者，它们的 loader 一旦运行就会递增 `loads`。" } },
        { label: { en: "Wait for an observable condition", zh: "等待可观测条件" }, detail: { en: "Poll `otc.cache.rebuild.followers` until 199.", zh: "轮询 `otc.cache.rebuild.followers` 直到 199。" }, expectedState: { en: "199 followers waiting", zh: "199 个 follower 在等待" } },
        { label: { en: "Release and assert", zh: "放行并断言" }, detail: { en: "`release.countDown()`; collect 200 results with 5 s bounds.", zh: "`release.countDown()`；以 5 秒上限收集 200 个结果。" }, expectedState: { en: "loads = 1, in-flight = 0", zh: "loads = 1，in-flight = 0" } },
      ],
      predict: { question: { en: "Remove the `release` latch so the leader returns immediately. What could go wrong in the test?", zh: "去掉 `release` 闭锁，让 leader 立即返回。测试可能出什么问题？" }, answer: { en: "Some callers might arrive after the leader finished, become new leaders and run the loader again — `loads` > 1, a false failure caused by the test design.", zh: "部分调用者可能在 leader 完成后才到达，成为新 leader 并再次运行 loader——`loads` > 1，这是测试设计导致的误报。" } },
      prereqLessons: ["m14-concurrency-tests", "m09-local-single-flight"],
    },
    {
      id: "wt.m14.two-consumers-drain",
      testId: "GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
      kind: "concurrency",
      guarantee: { en: "With 200 concurrent joins for 10 seats while two consumers fulfil concurrently, exactly 10 registrations are confirmed and every store agrees, with nothing left pending.", zh: "10 个座位、200 个并发报名、同时两个消费者并发履约时，恰好确认 10 条报名，所有存储一致，且没有遗留 pending。" },
      withoutImplementation: { en: "A non-atomic admission would queue more than 10; non-idempotent fulfillment with two consumers could double-insert or double-count `seats_taken`.", zh: "非原子准入会让超过 10 人排队；两个消费者下的非幂等履约可能重复插入或重复累加 `seats_taken`。" },
      whyNecessary: { en: "It is the only test where admission races admission *and* fulfillment races fulfillment against real Redis and PostgreSQL at the same time.", zh: "这是唯一一个让准入与准入竞争、*同时*履约与履约竞争，并且针对真实 Redis 和 PostgreSQL 的测试。" },
      realDeps: { en: "Real Redis, PostgreSQL, Lua script, two `GroupEventRegistrationConsumer` instances, `RegistrationFulfillmentService`.", zh: "真实 Redis、PostgreSQL、Lua 脚本、两个 `GroupEventRegistrationConsumer` 实例、`RegistrationFulfillmentService`。" },
      mockedDeps: { en: "`JwtDecoder`, `TrailCatalogClient` (base class).", zh: "`JwtDecoder`、`TrailCatalogClient`（基类）。" },
      dataSetup: { en: "Clean tables and stream; a new event with capacity 10.", zh: "清空表和 Stream；创建容量为 10 的新活动。" },
      concurrencyControl: { en: "Start gate via `concurrently(...)` for 200 joins; a 2-thread pool loops `pollOnce` while `joining` is true or entries are pending.", zh: "通过 `concurrently(...)` 起跑门发起 200 次报名；2 线程池在 `joining` 为真或仍有 pending 时循环 `pollOnce`。" },
      operation: { en: "200 distinct users call `registrationService.join` at once.", zh: "200 个不同用户同时调用 `registrationService.join`。" },
      assertions: { en: "10 QUEUED + 190 FULL; 10 CONFIRMED rows; `seats_taken = 10`; 0 non-confirmed rows; Redis remaining 0; admitted set 10; pending 0.", zh: "10 个 QUEUED + 190 个 FULL；10 条 CONFIRMED；`seats_taken = 10`；0 条非确认记录；Redis 剩余 0；已准入集合 10；pending 为 0。" },
      whyAssertionsProve: { en: "Conservation: Redis remaining + confirmed = capacity, `seats_taken` = confirmed rows, and nothing in flight.", zh: "守恒：Redis 剩余 + 已确认 = 容量，`seats_taken` = 确认记录数，且没有处理中的消息。" },
      wouldFailIf: { en: "Admission were split into several Redis calls, fulfillment lacked the partial unique index / conditional UPDATE, or a consumer acknowledged before committing.", zh: "准入被拆成多次 Redis 调用、履约缺少部分唯一索引 / 条件 UPDATE，或消费者在提交前确认。" },
      doesNotProve: { en: "Multi-JVM behaviour, consumer crashes (see the recovery tests), or throughput.", zh: "不能证明多 JVM 行为、消费者崩溃（见恢复测试）或吞吐量。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing",
      interviewAngle: { en: "Use it to show you assert invariants across stores, not just HTTP outcomes.", zh: "用它展示你断言的是跨存储的不变量，而不只是 HTTP 结果。" },
      steps: [
        { label: { en: "Arrange", zh: "准备（Arrange）" }, detail: { en: "Create event (10 seats) and a second consumer instance.", zh: "创建活动（10 个座位）和第二个消费者实例。" } },
        { label: { en: "Start consumers", zh: "启动消费者" }, detail: { en: "Two threads loop `pollOnce`.", zh: "两个线程循环 `pollOnce`。" } },
        { label: { en: "Release joins", zh: "放行报名" }, detail: { en: "200 joins through the start gate.", zh: "200 次报名通过起跑门。" }, expectedState: { en: "10 QUEUED, 190 FULL", zh: "10 个 QUEUED，190 个 FULL" } },
        { label: { en: "Drain and assert", zh: "排空并断言" }, detail: { en: "Stop consumers, final `pollOnce`, check every store.", zh: "停止消费者，最后一次 `pollOnce`，检查每个存储。" }, expectedState: { en: "10 confirmed, seats_taken 10, Redis 0, pending 0", zh: "10 条确认，seats_taken 10，Redis 0，pending 0" } },
      ],
      prereqLessons: ["m14-concurrency-tests", "m07-fulfillment-transaction"],
    },
    {
      id: "wt.m14.crash-after-commit",
      testId: "KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
      kind: "fault-injection",
      guarantee: { en: "If the consumer dies after the database commit but before the Kafka acknowledgment, the restart redelivers the record and the inbox turns it into a counted duplicate: exactly one business effect.", zh: "如果消费者在数据库提交后、Kafka 确认前死掉，重启后消息被重新投递，inbox 把它变成一次被计数的重复：业务效果恰好一次。" },
      withoutImplementation: { en: "Without the inbox primary key check, the redelivered record would create a second projection update and a second notification intent.", zh: "没有 inbox 主键检查，重新投递的消息会产生第二次投影更新和第二条通知意图。" },
      whyNecessary: { en: "At-least-once delivery guarantees this redelivery will happen eventually; the test makes it happen now.", zh: "至少一次投递保证这种重投迟早会发生；测试让它现在就发生。" },
      realDeps: { en: "Real Kafka (KRaft, apache/kafka:4.2.2), real PostgreSQL, the real listener container, real `InboxEventProcessor`.", zh: "真实 Kafka（KRaft，apache/kafka:4.2.2）、真实 PostgreSQL、真实监听容器、真实 `InboxEventProcessor`。" },
      mockedDeps: { en: "`ProcessHalter` replaced by `TestHalterConfig` (throws `SimulatedHalt`). Spies on `FaultInjector`, `DltRecoverer`, `InboxEventProcessor` exist in the class but are not stubbed here.", zh: "`ProcessHalter` 被 `TestHalterConfig` 替换（抛出 `SimulatedHalt`）。该类中有 `FaultInjector`、`DltRecoverer`、`InboxEventProcessor` 的 spy，但本测试未打桩。" },
      dataSetup: { en: "A fresh confirmed-registration envelope; baseline counters `processed`, `duplicate`, `HALTS`; `faults.arm(CRASH_AFTER_COMMIT, 1)`.", zh: "一个新的确认报名事件信封；记录 `processed`、`duplicate`、`HALTS` 的基线；`faults.arm(CRASH_AFTER_COMMIT, 1)`。" },
      concurrencyControl: { en: "Each step waits with `Eventually.await` on an observable condition (halt count, inbox row, container stopped, offset acknowledged).", zh: "每一步都用 `Eventually.await` 等待可观测条件（halt 次数、inbox 行、容器已停止、位点已确认）。" },
      operation: { en: "Publish the record; wait for the simulated crash; restart with `container().start()`.", zh: "发布消息；等待模拟崩溃；用 `container().start()` 重启。" },
      assertions: { en: "Before restart: 1 inbox row, container stopped, offset NOT acknowledged. After restart: offset acknowledged, still 1 inbox row and 1 intent, `processed` +1, `duplicate` +1.", zh: "重启前：1 条 inbox、容器已停止、位点未确认。重启后：位点已确认，仍为 1 条 inbox 和 1 条 intent，`processed` +1，`duplicate` +1。" },
      whyAssertionsProve: { en: "`duplicate` +1 proves the record really was delivered twice; 1 inbox row and 1 intent prove the second delivery had no effect.", zh: "`duplicate` +1 证明消息确实投递了两次；1 条 inbox 和 1 条 intent 证明第二次投递没有产生效果。" },
      wouldFailIf: { en: "The offset were acknowledged before the commit (no redelivery → `duplicate` stays 0), or the inbox insert were not in the same transaction as the effects.", zh: "位点在提交前确认（不会重投 → `duplicate` 保持 0），或 inbox 插入与业务效果不在同一事务中。" },
      doesNotProve: { en: "A real JVM death: the JVM, pool and context survive, and the group does not wait for `session.timeout.ms`. The real `halt(137)` path is lab experiment E06.", zh: "不能证明真实 JVM 死亡：JVM、连接池和上下文都还在，组也不需要等待 `session.timeout.ms`。真实的 `halt(137)` 路径是实验 E06。" },
      run: "cd Project/Backend && mvn -pl notification-service test -Dtest=KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect",
      interviewAngle: { en: "\"Exactly-once?\" — No: at-least-once delivery plus an idempotent inbox gives exactly-once *effects*; this test is the evidence.", zh: "“恰好一次？”——不是：至少一次投递 + 幂等 inbox = 恰好一次*效果*；这个测试就是证据。" },
      steps: [
        { label: { en: "Arm", zh: "布防" }, detail: { en: "`faults.arm(FaultMode.CRASH_AFTER_COMMIT, 1)`.", zh: "`faults.arm(FaultMode.CRASH_AFTER_COMMIT, 1)`。" } },
        { label: { en: "Publish and crash", zh: "发布并崩溃" }, detail: { en: "The listener commits, then `afterCommit()` calls the halter → `SimulatedHalt`.", zh: "监听器提交，然后 `afterCommit()` 调用 halter → `SimulatedHalt`。" }, expectedState: { en: "inbox = 1, offset not acknowledged, container stopped", zh: "inbox = 1，位点未确认，容器停止" } },
        { label: { en: "Restart", zh: "重启" }, detail: { en: "`container().start()`; Kafka redelivers from the last committed offset.", zh: "`container().start()`；Kafka 从最后提交的位点重新投递。" } },
        { label: { en: "Assert", zh: "断言" }, detail: { en: "Duplicate detected, no second effect, offset now acknowledged.", zh: "检测到重复，没有第二次效果，位点已确认。" }, expectedState: { en: "inbox = 1, intents = 1, duplicate +1", zh: "inbox = 1，intents = 1，duplicate +1" } },
      ],
      predict: { question: { en: "After the restart, by how much do `processed` and `duplicate` change?", zh: "重启后，`processed` 和 `duplicate` 分别变化多少？" }, answer: { en: "`processed` +1 (the first delivery) and `duplicate` +1 (the redelivery).", zh: "`processed` +1（第一次投递），`duplicate` +1（重新投递）。" } },
      productionRefs: ["m14.fault-injector", "m14.process-halter"],
      prereqLessons: ["m14-fault-injection", "m13-inbox-idempotent-consumer"],
    },
    {
      id: "wt.m14.execute-then-timeout",
      testId: "GroupEventAmbiguousAdmissionTests#commandExecutedButClientTimedOutIsQueuedThenConfirmed",
      kind: "fault-injection",
      guarantee: { en: "A join whose Redis command executed but whose response timed out returns 503, yet the status endpoint reports QUEUED and the consumer later confirms it.", zh: "Redis 命令已执行但响应超时的报名返回 503，但状态接口报告 QUEUED，随后消费者确认它。" },
      withoutImplementation: { en: "If the service mapped the timeout to NOT_REGISTERED, or the status endpoint ignored the Redis admitted set, the user would be told they are not registered while holding a seat.", zh: "如果服务把超时映射为 NOT_REGISTERED，或状态接口忽略 Redis 已准入集合，用户会在占着座位的同时被告知未报名。" },
      whyNecessary: { en: "This is the \"executed, answer lost\" window, which a plain `thenThrow` cannot reproduce.", zh: "这是“已执行、答复丢失”窗口，单纯的 `thenThrow` 无法复现。" },
      realDeps: { en: "Real Redis + Lua, PostgreSQL, controller, exception handler, consumer.", zh: "真实 Redis + Lua、PostgreSQL、控制器、异常处理器、消费者。" },
      mockedDeps: { en: "`@MockitoSpyBean GroupEventSeatStore` with `doAnswer(callRealMethod; throw QueryTimeoutException).doCallRealMethod()`.", zh: "`@MockitoSpyBean GroupEventSeatStore`，使用 `doAnswer(callRealMethod; throw QueryTimeoutException).doCallRealMethod()`。" },
      dataSetup: { en: "A new event with 12 seats; `executeThenTimeOut(eventId, \"user-a\")`.", zh: "一个 12 座的新活动；`executeThenTimeOut(eventId, \"user-a\")`。" },
      operation: { en: "POST join → read status → `pollOnce` → read status.", zh: "POST 报名 → 读取状态 → `pollOnce` → 读取状态。" },
      assertions: { en: "Join 503; status 200 QUEUED; remaining seats 11; after poll, status CONFIRMED with a registration id.", zh: "报名 503；状态 200 QUEUED；剩余座位 11；轮询后状态 CONFIRMED 并带有报名 id。" },
      whyAssertionsProve: { en: "Seats 11 after a 503 proves the script ran; QUEUED proves the status endpoint consults Redis when PostgreSQL has no row yet.", zh: "503 之后座位为 11 证明脚本执行了；QUEUED 证明在 PostgreSQL 还没有记录时状态接口会查询 Redis。" },
      wouldFailIf: { en: "The status read only looked at PostgreSQL, or the consumer could not process the stream entry written by the \"failed\" call.", zh: "状态读取只看 PostgreSQL，或消费者无法处理“失败”调用写入的 Stream 消息。" },
      doesNotProve: { en: "The frontend's handling of 503 (covered by Vitest `registration.integration.test.tsx`), or a real network timeout (see the pause test).", zh: "不能证明前端对 503 的处理（由 Vitest `registration.integration.test.tsx` 覆盖），也不是真实网络超时（见暂停测试）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAmbiguousAdmissionTests#commandExecutedButClientTimedOutIsQueuedThenConfirmed",
      interviewAngle: { en: "Shows you know the difference between \"not executed\" and \"executed but unacknowledged\" and can test both.", zh: "展示你理解“未执行”与“已执行但未确认”的区别，并且两者都能测试。" },
      steps: [
        { label: { en: "Arrange the fault", zh: "布置故障" }, detail: { en: "First call: real script, then timeout. Later calls: real.", zh: "第一次调用：执行真实脚本后超时。之后的调用：真实执行。" } },
        { label: { en: "Join", zh: "报名" }, detail: { en: "MockMvc POST returns 503.", zh: "MockMvc POST 返回 503。" }, expectedState: { en: "Redis: seats 11, user admitted, 1 stream entry", zh: "Redis：座位 11，用户已准入，1 条 Stream 消息" } },
        { label: { en: "Status", zh: "状态" }, detail: { en: "GET registrations/me → QUEUED.", zh: "GET registrations/me → QUEUED。" } },
        { label: { en: "Fulfil", zh: "履约" }, detail: { en: "`pollOnce`; GET → CONFIRMED.", zh: "`pollOnce`；GET → CONFIRMED。" } },
      ],
      productionRefs: ["core.reg-admit"],
      prereqLessons: ["m14-fault-injection", "m07-unknown-outcomes"],
    },
    {
      id: "wt.m14.stop-after-read",
      testId: "PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce",
      kind: "fault-injection",
      guarantee: { en: "Entries read by a consumer that never processes or acknowledges them stay pending, and the XCLAIM recovery path completes each exactly once after the fault clears.", zh: "被消费者读取却从未处理或确认的消息保持 pending，故障清除后 XCLAIM 恢复路径把每条恰好完成一次。" },
      withoutImplementation: { en: "Without pending recovery, the two admitted users would stay QUEUED forever; without idempotent fulfillment, recovery could create duplicates.", zh: "没有 pending 恢复，两个已准入用户会永远处于 QUEUED；没有幂等履约，恢复可能产生重复。" },
      whyNecessary: { en: "\"Read but not acknowledged\" is the stream equivalent of a consumer crash; the fault switch reproduces it inside a normal test.", zh: "“已读未确认”相当于 Stream 中的消费者崩溃；故障开关在普通测试中复现它。" },
      realDeps: { en: "Real Redis Stream and consumer group, PostgreSQL, the real `PerfLabFaultSwitch` bean (lab property enabled for this class).", zh: "真实 Redis Stream 和消费者组、PostgreSQL、真实的 `PerfLabFaultSwitch` Bean（本类启用了实验室属性）。" },
      mockedDeps: { en: "Base-class mocks only.", zh: "只有基类中的 mock。" },
      dataSetup: { en: "`@TestPropertySource(activity.perf-lab.enabled=true)`; min-idle 0; new event; baseline of `groupevent.fulfillment.reclaimed`.", zh: "`@TestPropertySource(activity.perf-lab.enabled=true)`；min-idle 为 0；新活动；记录 `groupevent.fulfillment.reclaimed` 基线。" },
      operation: { en: "Set `STOP_AFTER_READ`, two joins, `pollOnce` (twice), set `NONE`, `pollOnce`.", zh: "设置 `STOP_AFTER_READ`，两次报名，`pollOnce`（两次），设置 `NONE`，`pollOnce`。" },
      assertions: { en: "During the fault: 0 confirmed, 2 pending, lag 0, each delivery count 1, gauge `groupevent.stream.pending` = 2. After: 2 confirmed, 0 pending, seats 10, 2 rows (no duplicate), `seats_taken` 2, `reclaimed` +2.", zh: "故障期间：0 条确认、2 条 pending、lag 为 0、每条投递次数 1、gauge `groupevent.stream.pending` = 2。之后：2 条确认、0 条 pending、座位 10、2 条记录（无重复）、`seats_taken` 2、`reclaimed` +2。" },
      whyAssertionsProve: { en: "`reclaimed` +2 proves the entries were completed by the recovery path, not by a first delivery; 2 rows prove no duplicate.", zh: "`reclaimed` +2 证明消息是由恢复路径完成的，而不是首次投递；2 条记录证明没有重复。" },
      wouldFailIf: { en: "Recovery used `XREADGROUP` with `>` only (never re-reads pending entries), or fulfillment were not idempotent.", zh: "恢复只使用带 `>` 的 `XREADGROUP`（永不重读 pending 消息），或履约不是幂等的。" },
      doesNotProve: { en: "A JVM or container crash (the switch does not kill anything), or the min-idle timing in production (it is 0 here; 30 s by default).", zh: "不能证明 JVM 或容器崩溃（开关不杀任何东西），也不能证明生产中的 min-idle 时序（这里为 0；默认 30 秒）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=PerfLabConsumerFaultTests#stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce",
      interviewAngle: { en: "Distinguish *lag* (not yet delivered) from *pending* (delivered, not acknowledged) and show how each is tested.", zh: "区分 *lag*（尚未投递）与 *pending*（已投递未确认），并说明各自如何测试。" },
      steps: [
        { label: { en: "Fault on", zh: "开启故障" }, detail: { en: "`faults.set(STOP_AFTER_READ)`; two joins; `pollOnce`.", zh: "`faults.set(STOP_AFTER_READ)`；两次报名；`pollOnce`。" }, expectedState: { en: "pending 2, lag 0, confirmed 0", zh: "pending 2，lag 0，confirmed 0" } },
        { label: { en: "Still faulty", zh: "仍有故障" }, detail: { en: "Another `pollOnce` changes nothing (no recovery while faulty).", zh: "再次 `pollOnce` 什么都不变（故障期间不恢复）。" } },
        { label: { en: "Fault off", zh: "关闭故障" }, detail: { en: "`faults.set(NONE)`; `pollOnce` runs `XPENDING` + `XCLAIM`.", zh: "`faults.set(NONE)`；`pollOnce` 执行 `XPENDING` + `XCLAIM`。" }, expectedState: { en: "confirmed 2, pending 0, reclaimed +2", zh: "confirmed 2，pending 0，reclaimed +2" } },
      ],
      productionRefs: ["m14.consumer-poll-once", "m14.perf-fault-switch"],
      prereqLessons: ["m14-fault-injection", "m06-pending-recovery"],
    },
  ],

  // ======================================================================== questions
  questions: [
    {
      id: "q.m14.mock-verify", category: "testing", difficulty: "foundation", format: "single", lessonId: "m14-unit-mockito",
      prompt: { en: "In `admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat`, which assertion would catch a bug where the ADMITTED path also inserts a PENDING row?", zh: "在 `admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat` 中，哪个断言能抓到“ADMITTED 分支还插入了一条 PENDING 记录”的 bug？" },
      options: [
        { id: "a", text: { en: "`assertEquals(QUEUED, result.status())`", zh: "`assertEquals(QUEUED, result.status())`" }, correct: false, why: { en: "The buggy version also returns QUEUED.", zh: "错误版本同样返回 QUEUED。" } },
        { id: "b", text: { en: "`verifyNoInteractions(events, registrations, transactionManager)`", zh: "`verifyNoInteractions(events, registrations, transactionManager)`" }, correct: true, why: { en: "Any call on the registration repository or the transaction manager fails the test.", zh: "对报名仓库或事务管理器的任何调用都会让测试失败。" } },
        { id: "c", text: { en: "`assertNull(result.registration())`", zh: "`assertNull(result.registration())`" }, correct: false, why: { en: "The response can be null even if a row was written.", zh: "即使写了记录，响应中的 registration 也可能为 null。" } },
      ],
      hints: [{ en: "The return value is the same in both versions. What differs?", zh: "两个版本的返回值相同。不同的是什么？" }],
      explanation: { en: "Side-effect rules need interaction assertions; return values cannot express \"must not happen\".", zh: "副作用规则需要交互断言；返回值无法表达“绝不能发生”。" },
      refs: ["m14.gate-admitted"], testIds: ["EventRegistrationGateTests#admittedIsQueuedWithoutAccessingPostgresOrReleasingSeat"],
    },
    {
      id: "q.m14.mock-not-prove", category: "testing", difficulty: "intermediate", format: "multi", lessonId: "m14-unit-mockito",
      prompt: { en: "`EventRegistrationGateTests` passes. Which of these are still NOT proven by it? (Select all.)", zh: "`EventRegistrationGateTests` 通过了。以下哪些仍然*没有*被它证明？（多选）" },
      options: [
        { id: "a", text: { en: "The SQL of `tryCancelRegistration` updates the right row", zh: "`tryCancelRegistration` 的 SQL 更新了正确的行" }, correct: true, why: { en: "The repository is a mock that returns 1.", zh: "仓库是返回 1 的 mock。" } },
        { id: "b", text: { en: "PostgreSQL actually committed before Redis was released", zh: "PostgreSQL 在释放 Redis 之前真的提交了" }, correct: true, why: { en: "The transaction manager is a mock; only Java call order is proven.", zh: "事务管理器是 mock；只证明了 Java 调用顺序。" } },
        { id: "c", text: { en: "A Redis failure after the commit is counted in `groupevent.redis.release.failed`", zh: "提交后的 Redis 故障被计入 `groupevent.redis.release.failed`" }, correct: false, why: { en: "That is asserted directly against a real `SimpleMeterRegistry`.", zh: "这是直接针对真实 `SimpleMeterRegistry` 断言的。" } },
        { id: "d", text: { en: "Two concurrent cancels release exactly one seat", zh: "两个并发取消只释放一个座位" }, correct: true, why: { en: "No concurrency in a mocked unit test; see `EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat`.", zh: "mock 单元测试没有并发；见 `EventRegistrationServiceTests#concurrentCancelsReleaseExactlyOneSeat`。" } },
      ],
      hints: [{ en: "Which collaborators are mocks?", zh: "哪些协作者是 mock？" }],
      explanation: { en: "A Mockito test proves the Java decision and interactions. Database semantics and concurrency need real infrastructure.", zh: "Mockito 测试证明的是 Java 决策和交互。数据库语义和并发需要真实基础设施。" },
      refs: ["m14.gate-setup", "m14.gate-redis-after-cancel"],
    },
    {
      id: "q.m14.spring-context-cache", category: "spring", difficulty: "l4", format: "single", lessonId: "m14-spring-boot-tests",
      prompt: { en: "Why does `TestPostgres` start PostgreSQL with `max_connections=400`?", zh: "为什么 `TestPostgres` 用 `max_connections=400` 启动 PostgreSQL？" },
      options: [
        { id: "a", text: { en: "Production uses 400 connections", zh: "生产环境使用 400 个连接" }, correct: false, why: { en: "Nothing in the repo says so; Hikari's default pool is 10.", zh: "仓库中没有这样的说法；Hikari 默认连接池大小为 10。" } },
        { id: "b", text: { en: "Each cached Spring context keeps its own connection pool alive during the run", zh: "每个缓存的 Spring 上下文在运行期间都保留自己的连接池" }, correct: true, why: { en: "Distinct configurations create distinct cached contexts; their pools add up.", zh: "不同配置会创建不同的缓存上下文；它们的连接池会累加。" } },
        { id: "c", text: { en: "The concurrency tests open 400 threads", zh: "并发测试开了 400 个线程" }, correct: false, why: { en: "Threads share the context's pool; the issue is many pools.", zh: "线程共享上下文的连接池；问题在于连接池数量多。" } },
      ],
      hints: [{ en: "Read the comment in `TestPostgres`.", zh: "看 `TestPostgres` 中的注释。" }],
      explanation: { en: "Spring's test context cache keeps one context per distinct configuration; each holds a Hikari pool connected to the shared container.", zh: "Spring 测试上下文缓存为每种不同配置保留一个上下文；每个都持有连接到共享容器的 Hikari 连接池。" },
      refs: ["m14.test-postgres"],
    },
    {
      id: "q.m14.spring-spy-vs-mock", category: "spring", difficulty: "intermediate", format: "predict", lessonId: "m14-spring-boot-tests",
      prompt: { en: "In `GroupEventRedisUnavailableControllerTests`, `seatStore` is a `@MockitoSpyBean`. The test stubs only `isAdmitted(eventId, \"user-a\")` to throw. What happens when the same test calls `POST …/registrations` for that event first?", zh: "在 `GroupEventRedisUnavailableControllerTests` 中，`seatStore` 是 `@MockitoSpyBean`。测试只对 `isAdmitted(eventId, \"user-a\")` 打桩抛异常。如果同一测试先对该活动调用 `POST …/registrations`，会发生什么？" },
      options: [
        { id: "a", text: { en: "The real Lua admission runs against the Redis container and the join returns 202", zh: "真实的 Lua 准入在 Redis 容器中执行，报名返回 202" }, correct: true, why: { en: "A spy delegates unstubbed calls (`admit`) to the real bean.", zh: "spy 会把未打桩的调用（`admit`）委托给真实 Bean。" } },
        { id: "b", text: { en: "`admit` returns null because spies return defaults", zh: "`admit` 返回 null，因为 spy 返回默认值" }, correct: false, why: { en: "That is a mock (`@MockitoBean`), not a spy.", zh: "那是 mock（`@MockitoBean`），不是 spy。" } },
        { id: "c", text: { en: "Every Redis call throws because one method was stubbed", zh: "因为某个方法被打桩，所有 Redis 调用都会抛异常" }, correct: false, why: { en: "Stubbing is per method and arguments.", zh: "打桩是针对方法和参数的。" } },
      ],
      hints: [{ en: "This is exactly what `statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable` relies on.", zh: "`statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable` 正依赖这一点。" }],
      explanation: { en: "The test registers for real (202), confirms via `pollOnce`, then makes only `isAdmitted` fail and checks the status endpoint still answers 200 CONFIRMED.", zh: "测试先真实报名（202），通过 `pollOnce` 确认，然后只让 `isAdmitted` 失败，检查状态接口仍返回 200 CONFIRMED。" },
      refs: ["m14.redis-unavailable-503"], testIds: ["GroupEventRedisUnavailableControllerTests#statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable"],
    },
    {
      id: "q.m14.tc-lifecycle", category: "testing", difficulty: "intermediate", format: "single", lessonId: "m14-testcontainers",
      prompt: { en: "How many Redis containers does one `mvn -pl activity-service test` run start, given `TestRedis` as written?", zh: "按 `TestRedis` 当前写法，一次 `mvn -pl activity-service test` 运行会启动多少个 Redis 容器？" },
      options: [
        { id: "a", text: { en: "One per test method", zh: "每个测试方法一个" }, correct: false, why: { en: "Nothing restarts it per method.", zh: "没有任何东西会每个方法重启它。" } },
        { id: "b", text: { en: "One per test class", zh: "每个测试类一个" }, correct: false, why: { en: "That would be the per-class `@Container` pattern.", zh: "那是每类一个 `@Container` 的模式。" } },
        { id: "c", text: { en: "One per test JVM (started on first use of the class)", zh: "每个测试 JVM 一个（首次使用该类时启动）" }, correct: true, why: { en: "The static initializer runs once per class loader.", zh: "静态初始化块在每个类加载器中只运行一次。" } },
        { id: "d", text: { en: "Zero if an earlier run left one alive", zh: "如果上次运行留下了一个，就是零" }, correct: false, why: { en: "`withReuse` is not used; Ryuk removes containers at JVM exit.", zh: "没有使用 `withReuse`；Ryuk 会在 JVM 退出时删除容器。" } },
      ],
      hints: [{ en: "When does a Java static initializer run?", zh: "Java 静态初始化块什么时候运行？" }],
      explanation: { en: "Singleton container pattern: the container's lifetime equals the test JVM's (Maven Surefire's default single fork).", zh: "单例容器模式：容器的生命周期等于测试 JVM 的生命周期（Maven Surefire 默认单个 fork）。" },
      refs: ["m14.test-redis"],
    },
    {
      id: "q.m14.tc-reuse", category: "testing", difficulty: "foundation", format: "truefalse", lessonId: "m14-testcontainers",
      prompt: { en: "True or false: the project's containers survive between two separate `mvn test` runs to speed up local development.", zh: "判断：项目的容器会在两次独立的 `mvn test` 运行之间保留，以加快本地开发。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "That would need `withReuse(true)`, which is not used.", zh: "那需要 `withReuse(true)`，而项目没有使用。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "Each run starts fresh containers; they are shared only within one JVM.", zh: "每次运行都启动新容器；只在一个 JVM 内共享。" } },
      ],
      hints: [{ en: "Search the support classes for `withReuse`.", zh: "在 support 类中搜索 `withReuse`。" }],
      explanation: { en: "Singleton ≠ reuse. Fresh containers per run keep CI and local results independent of history.", zh: "单例 ≠ 复用。每次运行使用新容器，使 CI 和本地结果不受历史影响。" },
      refs: ["m14.test-redis", "m14.test-postgres"],
    },
    {
      id: "q.m14.tc-wiring", category: "testing", difficulty: "intermediate", format: "multi", lessonId: "m14-testcontainers",
      prompt: { en: "Which statements about how the tests connect Spring to the containers are correct? (Select all.)", zh: "关于测试如何把 Spring 连接到容器，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "activity-service uses `@ServiceConnection` on static container fields", zh: "activity-service 在静态容器字段上使用 `@ServiceConnection`" }, correct: true, why: { en: "In `AbstractIntegrationTest`; `name = \"redis\"` for the generic Redis container.", zh: "在 `AbstractIntegrationTest` 中；通用 Redis 容器使用 `name = \"redis\"`。" } },
        { id: "b", text: { en: "notification-service registers properties with `@DynamicPropertySource`", zh: "notification-service 用 `@DynamicPropertySource` 注册属性" }, correct: true, why: { en: "`registry.add(\"spring.datasource.url\", TestPostgres.INSTANCE::getJdbcUrl)` etc.", zh: "`registry.add(\"spring.datasource.url\", TestPostgres.INSTANCE::getJdbcUrl)` 等。" } },
        { id: "c", text: { en: "Tests connect to fixed port 5432", zh: "测试连接固定端口 5432" }, correct: false, why: { en: "Testcontainers maps random host ports; the URL comes from the container.", zh: "Testcontainers 映射随机主机端口；URL 来自容器。" } },
        { id: "d", text: { en: "trail-service's CI tests also use Testcontainers", zh: "trail-service 在 CI 中的测试也使用 Testcontainers" }, correct: false, why: { en: "`ci.yml` gives trail-service a PostGIS service container on localhost:5432.", zh: "`ci.yml` 为 trail-service 提供 localhost:5432 上的 PostGIS 服务容器。" } },
      ],
      hints: [{ en: "Compare `AbstractIntegrationTest` with `AbstractKafkaTest`, then read `ci.yml`.", zh: "对比 `AbstractIntegrationTest` 与 `AbstractKafkaTest`，再读 `ci.yml`。" }],
      explanation: { en: "Two wiring styles, same idea: properties come from the running container, never hard-coded.", zh: "两种连接方式，同一个思想：属性来自运行中的容器，绝不硬编码。" },
      refs: ["m14.abstract-it", "m14.notif-kafka-base", "m16.ci-yml"],
    },
    {
      id: "q.m14.tc-committed-view", category: "testing", difficulty: "l5", format: "predict", lessonId: "m14-testcontainers",
      prompt: { en: "Inside `beforeCommit()` (after the inbox INSERT ran, before COMMIT), the test calls both `inboxRowsFor(id)` (Spring's `JdbcTemplate`) and `committedInboxRowsFor(id)` (a new `DriverManager` connection). The test uses `committedInboxRowsFor`. Why, and what does it return?", zh: "在 `beforeCommit()` 内（inbox INSERT 已执行、尚未 COMMIT），测试可以调用 `inboxRowsFor(id)`（Spring 的 `JdbcTemplate`）或 `committedInboxRowsFor(id)`（新的 `DriverManager` 连接）。测试用的是 `committedInboxRowsFor`。为什么？它返回什么？" },
      options: [
        { id: "a", text: { en: "0 — a separate connection cannot see the uncommitted row", zh: "0——独立连接看不到未提交的行" }, correct: true, why: { en: "READ COMMITTED isolation: other sessions see only committed data.", zh: "READ COMMITTED 隔离级别：其他会话只能看到已提交数据。" } },
        { id: "b", text: { en: "1 — the row is already written", zh: "1——行已经写入" }, correct: false, why: { en: "Written but not committed; invisible to other sessions.", zh: "已写入但未提交；对其他会话不可见。" } },
        { id: "c", text: { en: "It blocks until the commit", zh: "它会阻塞直到提交" }, correct: false, why: { en: "PostgreSQL readers do not block on writers (MVCC).", zh: "PostgreSQL 的读不会被写阻塞（MVCC）。" } },
      ],
      hints: [{ en: "MVCC and READ COMMITTED (Module 04).", zh: "MVCC 与 READ COMMITTED（模块 04）。" }],
      explanation: { en: "That is how the test proves \"statements ran, nothing committed, offset untouched\": `inbox=0,acknowledged=false`.", zh: "测试正是这样证明“语句已执行、未提交、位点未动”：`inbox=0,acknowledged=false`。" },
      refs: ["m14.notif-committed-inbox", "m14.offset-after-tx"], testIds: ["KafkaConsumerIntegrationTest#theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt"],
    },
    {
      id: "q.m14.tc-interview", category: "testing", difficulty: "l4", format: "open", lessonId: "m14-testcontainers",
      prompt: { en: "Interview: \"Why do your integration tests use Testcontainers instead of H2 and mocks? What does it cost you?\"", zh: "面试：“你们的集成测试为什么用 Testcontainers 而不是 H2 和 mock？代价是什么？”" },
      hints: [{ en: "Name the infrastructure features the guarantees depend on, then lifecycle, then limits.", zh: "先说保证依赖哪些基础设施特性，再说生命周期，最后说局限。" }],
      explanation: { en: "Strong answers tie the choice to concrete guarantees (Lua, Streams, partial unique index, trigger, offsets) and are honest about cost and topology limits.", zh: "好的回答把选择与具体保证（Lua、Streams、部分唯一索引、触发器、位点）联系起来，并诚实说明代价和拓扑局限。" },
      rubric: [
        { en: "Guarantees live in infrastructure: Lua admission, XREADGROUP/XCLAIM, partial unique index, conditional UPDATE, revision trigger, Kafka offsets", zh: "保证依赖基础设施：Lua 准入、XREADGROUP/XCLAIM、部分唯一索引、条件 UPDATE、revision 触发器、Kafka 位点" },
        { en: "Singleton containers: static field + static initializer, once per JVM, Ryuk cleanup, no reuse between runs", zh: "单例容器：静态字段 + 静态初始化块，每个 JVM 一次，Ryuk 清理，运行之间不复用" },
        { en: "Wiring via @ServiceConnection / @DynamicPropertySource, random ports, pinned images matching deployment", zh: "通过 @ServiceConnection / @DynamicPropertySource 连接，随机端口，固定镜像与部署一致" },
        { en: "Costs: Docker required, slower, shared state needs isolation, context cache × pools (max_connections 400)", zh: "代价：需要 Docker、更慢、共享状态需隔离、上下文缓存 × 连接池（max_connections 400）" },
        { en: "Limits: single Redis/broker, no network latency, replication or partitions", zh: "局限：单 Redis/单 broker，没有网络延迟、复制或分区" },
      ],
      commonMistakes: [
        { en: "Saying Testcontainers makes tests \"production-like\" without qualification", zh: "不加限定地说 Testcontainers 让测试“和生产一样”" },
        { en: "Confusing singleton containers with `withReuse`", zh: "把单例容器和 `withReuse` 混为一谈" },
      ],
      modelAnswer: {
        en: "**Spoken (EN):** \"Because the guarantees are implemented by the infrastructure. Admission is a Redis Lua script, recovery is XREADGROUP and XCLAIM, duplicates are blocked by a partial unique index, the seat by a conditional UPDATE, and the inbox depends on Kafka offset timing. A mock would just return what I told it, and H2 can't run any of that. So we run PostgreSQL 17, Redis 7 and a single-node Kafka in Testcontainers, as singletons: a static field started in a static block, so once per test JVM, shared by every class, cleaned up by Ryuk. The cost is Docker in CI, slower startup, and shared state — so tests use random ids and clean up, and because every distinct Spring configuration keeps its own pool we raised max_connections. And I'd be clear it's still one Redis and one broker: it tells me nothing about failover or network partitions.\"\n\n**中文要点：** 保证 → 单例生命周期 → 连接方式 → 代价 → 局限。",
        zh: "**英文口语：** 见英文部分。\n\n**中文解释：** 因为保证是由基础设施实现的：准入是 Redis Lua 脚本，恢复是 XREADGROUP 和 XCLAIM，重复由部分唯一索引阻止，座位由条件 UPDATE 保护，inbox 依赖 Kafka 位点时机。mock 只会返回我们告诉它的答案，H2 也运行不了这些。所以我们用 Testcontainers 以单例方式运行 PostgreSQL 17、Redis 7 和单节点 Kafka：静态字段在静态块中启动，每个测试 JVM 一次，所有类共享，由 Ryuk 清理。代价是 CI 需要 Docker、启动更慢、状态共享——所以测试使用随机 id 并清理；由于每种 Spring 配置都有自己的连接池，我们提高了 max_connections。还要说明它仍是单 Redis、单 broker，无法说明故障转移或网络分区。",
      },
      followUps: [
        { en: "How do you keep tests independent when they share one container?", zh: "共享一个容器时，如何保持测试相互独立？" },
        { en: "How would you test Redis failover, which a single container cannot show?", zh: "单个容器无法展示 Redis 故障转移，你会如何测试？" },
      ],
      refs: ["m14.test-redis", "m14.abstract-it", "m14.test-postgres"],
    },
    {
      id: "q.m14.cc-start-gate", category: "java-concurrency", difficulty: "intermediate", format: "single", lessonId: "m14-concurrency-tests",
      prompt: { en: "What is the purpose of `gate.await()` as the first line of every task in `concurrently(...)`?", zh: "`concurrently(...)` 中每个任务第一行的 `gate.await()` 有什么作用？" },
      options: [
        { id: "a", text: { en: "To wait until the previous task finished", zh: "等待上一个任务完成" }, correct: false, why: { en: "That would serialise the tasks — the opposite.", zh: "那会让任务串行——恰恰相反。" } },
        { id: "b", text: { en: "To park every thread until all are created, then release them together for maximal overlap", zh: "让每个线程停住直到全部创建完毕，然后同时放行以获得最大重叠" }, correct: true, why: { en: "One `countDown()` releases all parked threads at once.", zh: "一次 `countDown()` 同时放行所有停住的线程。" } },
        { id: "c", text: { en: "To limit concurrency to one thread", zh: "把并发限制为一个线程" }, correct: false, why: { en: "A latch of 1 is a gate, not a semaphore.", zh: "计数为 1 的闭锁是门，不是信号量。" } },
      ],
      hints: [{ en: "Thread creation is slower than a Redis call.", zh: "创建线程比一次 Redis 调用慢。" }],
      explanation: { en: "Without the gate, early threads finish before late ones start and the race is rarely exercised.", zh: "没有起跑门，早启动的线程会在晚启动的线程开始前完成，竞态很少被触发。" },
      refs: ["m14.concurrently-helper"],
    },
    {
      id: "q.m14.cc-forced-order", category: "java-concurrency", difficulty: "l4", format: "race", lessonId: "m14-concurrency-tests",
      prompt: { en: "In the single-flight test, which mechanism guarantees the 199 callers arrive while the leader is still loading?", zh: "在 single-flight 测试中，哪个机制保证 199 个调用者在 leader 仍在加载时到达？" },
      options: [
        { id: "a", text: { en: "A 200-thread pool", zh: "200 线程的线程池" }, correct: false, why: { en: "Threads alone give no ordering.", zh: "仅有线程不提供任何顺序。" } },
        { id: "b", text: { en: "The leader blocks on the `release` latch inside its loader until the followers metric reaches 199", zh: "leader 在其 loader 内阻塞在 `release` 闭锁上，直到 followers 指标达到 199" }, correct: true, why: { en: "The leader cannot finish before the test opens `release`.", zh: "测试打开 `release` 之前 leader 无法完成。" } },
        { id: "c", text: { en: "`Thread.sleep(2)` in the polling loop", zh: "轮询循环中的 `Thread.sleep(2)`" }, correct: false, why: { en: "That only paces the polling of an observable condition.", zh: "那只是控制轮询可观测条件的节奏。" } },
      ],
      hints: [{ en: "Look at what the leader's loader does after `leaderRunning.countDown()`.", zh: "看 leader 的 loader 在 `leaderRunning.countDown()` 之后做什么。" }],
      explanation: { en: "Deterministic coordination: hold a thread inside the critical section, wait for an observable condition, then release.", zh: "确定性协调：把线程拦在临界区内，等待可观测条件，然后放行。" },
      refs: ["m14.singleflight-200"],
    },
    {
      id: "q.m14.cc-barrier", category: "java-concurrency", difficulty: "l4", format: "predict", lessonId: "m14-concurrency-tests",
      prompt: { en: "Suppose `LocalSingleFlight` used one global lock for all keys. What happens in `unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock`?", zh: "假设 `LocalSingleFlight` 对所有 key 使用一把全局锁。`unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock` 会发生什么？" },
      options: [
        { id: "a", text: { en: "It still passes, only slower", zh: "仍然通过，只是更慢" }, correct: false, why: { en: "Only one loader could be inside at a time, so the barrier of 5 can never trip.", zh: "同一时刻只有一个 loader 在内部，5 方栅栏永远无法凑齐。" } },
        { id: "b", text: { en: "The `CyclicBarrier(5).await(5, SECONDS)` times out and the loader throws \"loaders were serialised\"", zh: "`CyclicBarrier(5).await(5, SECONDS)` 超时，loader 抛出“loaders were serialised”" }, correct: true, why: { en: "The barrier turns the absence of parallelism into a failure.", zh: "栅栏把缺乏并行变成了失败。" } },
        { id: "c", text: { en: "It deadlocks forever", zh: "永远死锁" }, correct: false, why: { en: "The barrier wait is bounded to 5 s.", zh: "栅栏等待限制为 5 秒。" } },
      ],
      hints: [{ en: "How many parties must reach the barrier, and can they?", zh: "需要多少方到达栅栏？它们能到达吗？" }],
      explanation: { en: "Barriers can assert that work is truly concurrent — a liveness property that ordinary assertions cannot express.", zh: "栅栏可以断言工作是真正并发的——这是普通断言无法表达的活性性质。" },
      refs: ["m14.singleflight-barrier"],
    },
    {
      id: "q.m14.cc-sleep-bug", category: "testing", difficulty: "intermediate", format: "findbug", lessonId: "m14-concurrency-tests",
      prompt: { en: "Find the main reliability problem in this test of the stream consumer.", zh: "找出这个 Stream 消费者测试的主要可靠性问题。" },
      code: { lang: "java", generic: true, code: "registrationService.join(eventId, \"user-a\");\nThread.sleep(1500);   // the poller runs every second\nassertEquals(\"CONFIRMED\", statusOf(eventId, \"user-a\"));" },
      options: [
        { id: "a", text: { en: "It depends on a guessed duration: too short on a slow runner (flaky), always slow otherwise", zh: "依赖猜测的时长：在慢 runner 上太短（不稳定），其他时候总是很慢" }, correct: true, why: { en: "Replace with `pollOnce()` (deterministic) or `Eventually.await(...)` with a deadline.", zh: "改为 `pollOnce()`（确定性）或带截止时间的 `Eventually.await(...)`。" } },
        { id: "b", text: { en: "`join` should be called twice", zh: "`join` 应该调用两次" }, correct: false, why: { en: "Irrelevant to reliability.", zh: "与可靠性无关。" } },
        { id: "c", text: { en: "Sleeping blocks the Redis server", zh: "sleep 会阻塞 Redis 服务器" }, correct: false, why: { en: "It blocks only the test thread.", zh: "它只阻塞测试线程。" } },
      ],
      hints: [{ en: "What does the project's base class do with the poller?", zh: "项目基类对轮询器做了什么？" }],
      explanation: { en: "The project disables the poller in tests and calls `pollOnce()`, or polls a condition with `Eventually.await`.", zh: "项目在测试中关闭轮询器并调用 `pollOnce()`，或用 `Eventually.await` 轮询条件。" },
      refs: ["m14.eventually", "m14.abstract-it"],
    },
    {
      id: "q.m14.cc-design", category: "testing", difficulty: "l5", format: "testdesign", lessonId: "m14-concurrency-tests",
      prompt: { en: "Design a test proving that concurrent cancel and failure-compensation for the same participant release the Redis seat exactly once. Describe setup, coordination, operation and assertions.", zh: "设计一个测试，证明同一参与者的并发取消与失败补偿只释放一次 Redis 座位。描述准备、协调、操作和断言。" },
      hints: [{ en: "Which stores hold the seat, and which counter would show a double release?", zh: "哪些存储持有座位？哪个计数器能显示重复释放？" }],
      explanation: { en: "A good design forces overlap with a start gate, uses real Redis + PostgreSQL, and asserts conservation (seats, set, seats_taken) plus compensation counters. The repository has such a test: `GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce`.", zh: "好的设计用起跑门强制重叠，使用真实 Redis + PostgreSQL，并断言守恒（座位、集合、seats_taken）以及补偿计数器。仓库中就有这样的测试：`GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce`。" },
      rubric: [
        { en: "Real Redis + PostgreSQL (Testcontainers); event with known capacity; participant admitted", zh: "真实 Redis + PostgreSQL（Testcontainers）；已知容量的活动；参与者已准入" },
        { en: "Two tasks (cancel, compensate) released together via a CountDownLatch start gate; bounded futures", zh: "两个任务（取消、补偿）通过 CountDownLatch 起跑门同时放行；future 有上限" },
        { en: "Repeat the race several times or with fresh events to sample interleavings", zh: "多次重复竞争或使用新活动，以采样不同交错" },
        { en: "Assert Redis remaining seats = capacity, participant not in admitted set, no active row, compensation applied once / skipped once", zh: "断言 Redis 剩余座位 = 容量、参与者不在已准入集合、没有活跃记录、补偿一次 applied / 一次 skipped" },
        { en: "State what it does not prove (all interleavings; multi-JVM) and name the atomic primitive (guarded release Lua script)", zh: "说明不能证明什么（所有交错；多 JVM），并指出原子原语（带守卫的释放 Lua 脚本）" },
      ],
      modelAnswer: {
        en: "\"I'd use real Redis and PostgreSQL. Create an event with capacity 5, admit user-a so the counter is 4. Then submit two tasks — a cancel and a failure compensation for the same entry — into a two-thread pool, both waiting on a CountDownLatch start gate, and release them together; I'd repeat it with fresh events maybe twenty times. After each round: remaining seats exactly 5, user-a not in the admitted set, no active registration, and the compensation counter shows one applied and one skipped. I'd say clearly it samples interleavings; the actual guarantee is that the release is a guarded Lua script that increments the counter only if SREM actually removed the participant.\"",
        zh: "使用真实 Redis 和 PostgreSQL。创建容量 5 的活动，准入 user-a，计数器变为 4。然后把两个任务——同一条目的取消与失败补偿——提交到 2 线程池，都等待 CountDownLatch 起跑门后同时放行；用新活动重复大约二十次。每轮之后断言：剩余座位恰好为 5，user-a 不在已准入集合中，没有活跃报名，补偿计数器显示一次 applied、一次 skipped。要说明它只是采样交错；真正的保证是释放操作是一个带守卫的 Lua 脚本，只有 SREM 真正移除了参与者时才会加回座位。",
      },
      testIds: ["GroupEventRegistrationRecoveryTests#cancelAndFailureCompensationRaceReleasesExactlyOnce"],
      refs: ["m14.concurrently-helper"],
    },
    {
      id: "q.m14.cc-interview", category: "testing", difficulty: "l4", format: "open", lessonId: "m14-concurrency-tests",
      prompt: { en: "Interview: \"How do you test that your registration system never oversells under concurrency? How confident are you in that test?\"", zh: "面试：“你如何测试报名系统在并发下绝不超卖？你对这个测试有多大信心？”" },
      hints: [{ en: "Overlap, assertions on every store, determinism where needed, limits.", zh: "重叠、对每个存储的断言、必要时的确定性、局限。" }],
      explanation: { en: "Separate the semantic argument (atomic primitives) from the evidence (stress + deterministic tests), and name the limits.", zh: "把语义论证（原子原语）与证据（压力测试 + 确定性测试）分开，并说明局限。" },
      rubric: [
        { en: "Start gate (CountDownLatch) + fixed pool for real overlap; bounded waits", zh: "起跑门（CountDownLatch）+ 固定线程池获得真实重叠；等待有上限" },
        { en: "200 users / 10 seats while two consumers drain; count both outcomes (10 + 190)", zh: "两个消费者排空的同时 200 用户抢 10 座；统计两类结果（10 + 190）" },
        { en: "Conservation across stores: confirmed rows, seats_taken, Redis counter, admitted set, pending = 0", zh: "跨存储守恒：确认记录、seats_taken、Redis 计数器、已准入集合、pending = 0" },
        { en: "Deterministic latches when a specific interleaving matters", zh: "需要特定交错时使用确定性闭锁" },
        { en: "Confidence comes from the atomic primitives; tests sample interleavings; plus live E2E and lab runs as further evidence", zh: "信心来自原子原语；测试只是采样交错；真实环境 E2E 和实验室运行是额外证据" },
      ],
      commonMistakes: [
        { en: "Claiming the test proves safety for every interleaving", zh: "声称测试证明了所有交错都安全" },
        { en: "Only asserting HTTP status codes", zh: "只断言 HTTP 状态码" },
      ],
      modelAnswer: {
        en: "\"Two layers. The guarantee itself comes from atomic primitives — admission is one Lua script, and PostgreSQL has a conditional UPDATE and a partial unique index as the final safeguard. The tests are evidence. The main one releases two hundred joins for ten seats through a CountDownLatch start gate while two consumer instances drain the stream, and asserts ten queued and a hundred ninety full, then ten confirmed rows, seats taken ten, Redis counter zero, admitted set ten and nothing pending. Where I need a specific interleaving, I force it with latches. I'm confident, but I'd never say a test proves every interleaving; we also have the live E2E last-seat scenario and recorded lab runs with zero oversold.\"",
        zh: "两层。保证本身来自原子原语——准入是一个 Lua 脚本，PostgreSQL 有条件 UPDATE 和部分唯一索引作为最后防线。测试是证据。主要测试通过 CountDownLatch 起跑门放行 200 次报名抢 10 个座位，同时两个消费者实例排空 Stream，断言 10 个 queued 和 190 个 full，然后 10 条确认记录、seats_taken 为 10、Redis 计数器为 0、已准入集合为 10、没有 pending。需要特定交错时用闭锁强制。我有信心，但绝不会说测试证明了所有交错；另外还有真实环境 E2E 的最后一个座位场景和录制的实验室运行（超卖为 0）。",
      },
      followUps: [
        { en: "What would you change to test multiple activity-service instances?", zh: "要测试多个 activity-service 实例，你会改什么？" },
        { en: "How do you prevent this test from being flaky in CI?", zh: "如何防止这个测试在 CI 中不稳定？" },
      ],
      refs: ["m14.two-consumers-drain", "m14.concurrently-helper"],
      testIds: ["GroupEventRegistrationConcurrencyTests#twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing"],
    },
    {
      id: "q.m14.fi-error", category: "testing", difficulty: "l4", format: "single", lessonId: "m14-fault-injection",
      prompt: { en: "Why does `SimulatedHalt` extend `Error` instead of `RuntimeException`?", zh: "为什么 `SimulatedHalt` 继承 `Error` 而不是 `RuntimeException`？" },
      options: [
        { id: "a", text: { en: "Errors are faster to throw", zh: "Error 抛出更快" }, correct: false, why: { en: "Speed is not the reason (although the stack trace is disabled).", zh: "速度不是原因（尽管堆栈跟踪被关闭了）。" } },
        { id: "b", text: { en: "So retry and rollback-and-continue logic, which catches exceptions, cannot swallow it — like a real process death", zh: "这样捕获异常的重试和“回滚后继续”逻辑无法吞掉它——就像真实的进程死亡" }, correct: true, why: { en: "The Javadoc says exactly this; the listener container stops.", zh: "Javadoc 正是这么说的；监听容器会停止。" } },
        { id: "c", text: { en: "Kafka requires an Error to redeliver", zh: "Kafka 需要 Error 才会重新投递" }, correct: false, why: { en: "Redelivery happens because the offset was never acknowledged.", zh: "重新投递是因为位点从未被确认。" } },
      ],
      hints: [{ en: "What does a typical retry handler catch?", zh: "典型的重试处理器捕获什么？" }],
      explanation: { en: "A death must end processing, not be retried. An `Error` escapes `catch (Exception e)` blocks; `TransactionTemplate` still rolls back an open transaction.", zh: "死亡必须终止处理，而不是被重试。`Error` 会穿透 `catch (Exception e)` 块；`TransactionTemplate` 仍会回滚未提交事务。" },
      refs: ["m14.simulated-halt"],
    },
    {
      id: "q.m14.fi-window", category: "testing", difficulty: "intermediate", format: "recovery", lessonId: "m14-fault-injection",
      prompt: { en: "Fault `CRASH_BEFORE_COMMIT` fires for an event. Before the restart, what does the database and Kafka state look like?", zh: "某事件触发了 `CRASH_BEFORE_COMMIT`。重启前数据库和 Kafka 的状态是什么样？" },
      options: [
        { id: "a", text: { en: "Inbox 1, intents 1, offset acknowledged", zh: "inbox 1、intent 1、位点已确认" }, correct: false, why: { en: "Nothing committed and nothing acknowledged.", zh: "什么都没提交，什么都没确认。" } },
        { id: "b", text: { en: "Inbox 0, intents 0, offset not acknowledged", zh: "inbox 0、intent 0、位点未确认" }, correct: true, why: { en: "The transaction rolled back; the restart reapplies the event once.", zh: "事务已回滚；重启后事件被应用一次。" } },
        { id: "c", text: { en: "Inbox 1, intents 0, offset not acknowledged", zh: "inbox 1、intent 0、位点未确认" }, correct: false, why: { en: "Inbox and effects are in one transaction: all or nothing.", zh: "inbox 与业务效果在同一事务中：全有或全无。" } },
      ],
      hints: [{ en: "`beforeCommit()` runs inside the transaction.", zh: "`beforeCommit()` 在事务内运行。" }],
      explanation: { en: "`aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce` asserts exactly this, then restarts and sees one inbox row and one intent.", zh: "`aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce` 正是这样断言的，然后重启并看到一条 inbox 和一条 intent。" },
      refs: ["m14.crash-before-commit"], testIds: ["KafkaConsumerIntegrationTest#aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce"],
    },
    {
      id: "q.m14.fi-spy-real", category: "testing", difficulty: "l4", format: "predict", lessonId: "m14-fault-injection",
      prompt: { en: "With `executeThenTimeOut(eventId, \"user-a\")` in place, user-a joins (503), then joins again. How many seats remain of 12, and what does the second join return?", zh: "设置了 `executeThenTimeOut(eventId, \"user-a\")` 后，user-a 报名（503），然后再次报名。12 个座位还剩多少？第二次报名返回什么？" },
      code: { lang: "java", caption: { en: "From GroupEventAmbiguousAdmissionTests", zh: "摘自 GroupEventAmbiguousAdmissionTests" }, code: "doAnswer(call -> {\n    call.callRealMethod();\n    throw new QueryTimeoutException(\"Redis command timed out\");\n}).doCallRealMethod().when(seatStore).admit(eventId, user);" },
      options: [
        { id: "a", text: { en: "12 seats; the second join is admitted (11 after it)", zh: "12 个座位；第二次报名被准入（之后剩 11）" }, correct: false, why: { en: "The first call really executed the script.", zh: "第一次调用确实执行了脚本。" } },
        { id: "b", text: { en: "11 seats; the second join returns the current state (QUEUED) via DUPLICATE, seats stay 11", zh: "11 个座位；第二次报名经 DUPLICATE 返回当前状态（QUEUED），座位保持 11" }, correct: true, why: { en: "`callRealMethod()` admitted the user before the timeout was thrown.", zh: "`callRealMethod()` 在抛出超时前已经准入了用户。" } },
        { id: "c", text: { en: "10 seats; both calls admitted", zh: "10 个座位；两次调用都被准入" }, correct: false, why: { en: "The script is idempotent per participant.", zh: "脚本对每个参与者是幂等的。" } },
      ],
      hints: [{ en: "What does `callRealMethod()` do before the throw?", zh: "`callRealMethod()` 在抛异常前做了什么？" }],
      explanation: { en: "`retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits` covers this exact case.", zh: "`retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits` 正好覆盖这种情况。" },
      refs: ["m14.execute-then-timeout"], testIds: ["GroupEventAmbiguousAdmissionTests#retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits"],
    },
    {
      id: "q.m14.fi-limits", category: "testing", difficulty: "l5", format: "multi", lessonId: "m14-fault-injection",
      prompt: { en: "Which statements about the simulated crash in `KafkaConsumerIntegrationTest` are correct? (Select all.)", zh: "关于 `KafkaConsumerIntegrationTest` 中的模拟崩溃，哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "The test JVM, Hikari pool and Spring context survive the \"crash\"", zh: "测试 JVM、Hikari 连接池和 Spring 上下文在“崩溃”后依然存在" }, correct: true, why: { en: "Only the listener container stops.", zh: "只有监听容器停止。" } },
        { id: "b", text: { en: "The restart waits for the Kafka session timeout before redelivery", zh: "重启时要等 Kafka 会话超时后才重新投递" }, correct: false, why: { en: "The same consumer restarts in the same JVM; the session-timeout path of a dead member is not exercised.", zh: "同一消费者在同一 JVM 中重启；死亡成员的会话超时路径没有被执行。" } },
        { id: "c", text: { en: "A real `halt(137)` was exercised in lab experiments, not in `mvn test`", zh: "真实的 `halt(137)` 在实验室实验中执行过，而不是在 `mvn test` 中" }, correct: true, why: { en: "E05/E06 recorded exit code 137.", zh: "E05/E06 记录了退出码 137。" } },
        { id: "d", text: { en: "Production `ProcessHalter.RUNTIME` runs shutdown hooks first", zh: "生产环境的 `ProcessHalter.RUNTIME` 会先运行 shutdown hook" }, correct: false, why: { en: "`Runtime.halt` skips shutdown hooks — by design.", zh: "`Runtime.halt` 跳过 shutdown hook——这是设计如此。" } },
      ],
      hints: [{ en: "What exactly is replaced by `TestHalterConfig`?", zh: "`TestHalterConfig` 到底替换了什么？" }],
      explanation: { en: "Simulation tests the logic of the windows; the lab tests the real death. Both are needed, and an interview answer should name the difference.", zh: "模拟测试窗口的逻辑；实验室测试真实死亡。两者都需要，面试回答应说明区别。" },
      refs: ["m14.process-halter", "m14.test-halter-config"], testIds: ["KafkaConsumerIntegrationTest#commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect"],
    },
    {
      id: "q.m14.fi-order", category: "testing", difficulty: "intermediate", format: "order", lessonId: "m14-fault-injection",
      prompt: { en: "Order the steps of the crash-after-commit test as the code performs them.", zh: "按代码执行顺序排列“提交后崩溃”测试的步骤。" },
      orderItems: [
        { en: "Record baselines and arm `CRASH_AFTER_COMMIT` (count 1)", zh: "记录基线并布防 `CRASH_AFTER_COMMIT`（次数 1）" },
        { en: "Publish the record", zh: "发布消息" },
        { en: "Await HALTS + 1, inbox row = 1, container stopped; offset not acknowledged", zh: "等待 HALTS + 1、inbox 行 = 1、容器停止；位点未确认" },
        { en: "`container().start()` (restart)", zh: "`container().start()`（重启）" },
        { en: "Await acknowledgment; assert 1 inbox, 1 intent, processed +1, duplicate +1", zh: "等待确认；断言 1 条 inbox、1 条 intent、processed +1、duplicate +1" },
      ],
      hints: [{ en: "Arm before publish; restart before the final assertions.", zh: "发布前布防；最终断言前重启。" }],
      explanation: { en: "Each wait is a bounded `Eventually.await` on an observable condition.", zh: "每次等待都是对可观测条件的有界 `Eventually.await`。" },
      refs: ["m14.crash-after-commit"],
    },
    {
      id: "q.m14.fi-interview", category: "testing", difficulty: "l5", format: "open", lessonId: "m14-fault-injection",
      prompt: { en: "Interview: \"How did you test what happens if your consumer crashes in the middle of processing an event?\"", zh: "面试：“你如何测试消费者在处理事件中途崩溃会发生什么？”" },
      hints: [{ en: "Windows, seams, simulated halt, restart, assertions, limits.", zh: "窗口、接缝、模拟终止、重启、断言、局限。" }],
      explanation: { en: "Name the two windows, the seam design, the Error-based simulation, the restart, the assertions, and the gap to a real kill.", zh: "说出两个窗口、接缝设计、基于 Error 的模拟、重启、断言，以及与真实杀进程之间的差距。" },
      rubric: [
        { en: "Two windows: before commit (rollback) and after commit before ack (redelivery)", zh: "两个窗口：提交前（回滚）与提交后确认前（重新投递）" },
        { en: "FaultInjector hooks at beforeCommit/afterCommit; inert unless armed; lab-only arming", zh: "FaultInjector 在 beforeCommit/afterCommit 处的钩子；未布防时无效；只能在实验室布防" },
        { en: "ProcessHalter: Runtime.halt(137) in prod; TestHalterConfig throws SimulatedHalt (Error) in tests", zh: "ProcessHalter：生产中 Runtime.halt(137)；测试中 TestHalterConfig 抛出 SimulatedHalt（Error）" },
        { en: "Restart via container().start(); assert one inbox row, one intent, duplicate counted, offset acknowledged", zh: "通过 container().start() 重启；断言一条 inbox、一条 intent、计入 duplicate、位点已确认" },
        { en: "Limits: same JVM, no session timeout; real kill only in lab E05/E06", zh: "局限：同一 JVM、无会话超时；真实杀进程只在实验 E05/E06" },
      ],
      commonMistakes: [
        { en: "Claiming exactly-once delivery", zh: "声称恰好一次投递" },
        { en: "Testing only by throwing an exception before processing", zh: "只通过在处理前抛异常来测试" },
      ],
      modelAnswer: {
        en: "\"There are two windows: crash before the database commit, and crash after the commit but before the Kafka offset is acknowledged. The consumer calls fault hooks exactly there, and the crash modes call a ProcessHalter. In production that's Runtime.halt with 137 — no shutdown hooks, like a killed container. In tests a primary bean throws SimulatedHalt, an Error, so our retry logic can't catch it; the listener stops. For crash-after-commit, I wait until the halt happened and the inbox row is committed, check the offset isn't acknowledged, restart the container, and assert one inbox row, one intent, one counted duplicate. Before-commit leaves nothing and the restart applies once. The limit: it's the same JVM, so session timeouts aren't exercised; we ran the real halt in the Docker lab, experiments E05 and E06.\"",
        zh: "有两个窗口：数据库提交前崩溃，以及提交后、Kafka 位点确认前崩溃。消费者恰好在这些位置调用故障钩子，崩溃模式调用 ProcessHalter。生产中是 Runtime.halt(137)——不运行 shutdown hook，像被杀掉的容器。测试中一个 primary Bean 抛出 SimulatedHalt（一个 Error），重试逻辑捕获不到；监听器停止。对于提交后崩溃，等待 halt 发生且 inbox 行已提交，检查位点未确认，重启容器，断言一条 inbox、一条 intent、一次被计数的重复。提交前崩溃什么都不留下，重启后应用一次。局限：是同一个 JVM，没有执行会话超时；真实终止在 Docker 实验室的 E05 和 E06 中做过。",
      },
      followUps: [
        { en: "Why not just call System.exit in the test?", zh: "为什么不在测试里直接调用 System.exit？" },
        { en: "How do the Redis Stream consumer's crash windows differ from Kafka's?", zh: "Redis Stream 消费者的崩溃窗口与 Kafka 有何不同？" },
      ],
      refs: ["m14.fault-injector", "m14.process-halter", "m14.crash-after-commit"],
    },
    {
      id: "q.m14.e2e-layers", category: "testing", difficulty: "intermediate", format: "decision", lessonId: "m14-e2e-perf-regression",
      prompt: { en: "You want evidence that `POST /api/group-events` returns 403 for a real Keycloak user without `event-admin`. Which test layer gives the most direct evidence?", zh: "你想证明 `POST /api/group-events` 对没有 `event-admin` 的真实 Keycloak 用户返回 403。哪个测试层提供最直接的证据？" },
      options: [
        { id: "a", text: { en: "A Mockito unit test of the controller", zh: "控制器的 Mockito 单元测试" }, correct: false, why: { en: "No security filter chain, no real token.", zh: "没有安全过滤器链，没有真实令牌。" } },
        { id: "b", text: { en: "MockMvc with `jwt()`", zh: "带 `jwt()` 的 MockMvc" }, correct: false, why: { en: "Tests the authorization rule with a synthetic token, not Keycloak's real role mapping.", zh: "用合成令牌测试授权规则，而不是 Keycloak 的真实角色映射。" } },
        { id: "c", text: { en: "The live E2E harness (admin authorization matrix scenario R2)", zh: "真实环境 E2E 脚本（管理员授权矩阵场景 R2）" }, correct: true, why: { en: "Real tokens from Keycloak against the real service.", zh: "来自 Keycloak 的真实令牌访问真实服务。" } },
      ],
      hints: [{ en: "Which layer has a real Keycloak?", zh: "哪个层有真实的 Keycloak？" }],
      explanation: { en: "MockMvc tests still matter (fast, in CI), but only the live harness exercises the real realm-role mapping.", zh: "MockMvc 测试依然重要（快、在 CI 中），但只有真实环境脚本执行了真实的 realm 角色映射。" },
      refs: ["m14.e2e-harness-scenario"],
    },
    {
      id: "q.m14.e2e-reclaim-live", category: "testing", difficulty: "l4", format: "truefalse", lessonId: "m14-e2e-perf-regression",
      prompt: { en: "True or false: the live E2E runs on 2026-11-29 observed the `XCLAIM` reclaim path recovering pending entries.", zh: "判断：2026-11-29 的真实环境 E2E 运行观察到了 `XCLAIM` 回收路径恢复 pending 消息。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: false, why: { en: "The runbook says it was not observed: pending was 0 after every outage.", zh: "运行手册说没有观察到：每次故障后 pending 都是 0。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: true, why: { en: "That path is covered only by `GroupEventRegistrationRecoveryTests` (and the lab fault switch).", zh: "该路径只由 `GroupEventRegistrationRecoveryTests`（以及实验室故障开关）覆盖。" } },
      ],
      hints: [{ en: "Read section 8 of the integration runbook.", zh: "读集成运行手册第 8 节。" }],
      explanation: { en: "Being precise about which layer covers which path is part of an honest test strategy.", zh: "准确说明哪一层覆盖哪条路径，是诚实测试策略的一部分。" },
      testIds: ["GroupEventRegistrationRecoveryTests#entryDeliveredToADeadConsumerIsReclaimedAndConfirmed"],
    },
  ],

  // ======================================================================== flashcards
  flashcards: [
    { id: "fc.m14.aaa", topic: "testing", front: { en: "What is Arrange–Act–Assert?", zh: "什么是 Arrange–Act–Assert？" }, back: { en: "Arrange the fixture (stubs, data), Act with exactly one call, Assert on the result and on interactions/state.", zh: "准备夹具（桩、数据），只执行一次调用，然后断言结果以及交互/状态。" }, ref: "m14.gate-admitted", terms: ["AAA"] },
    { id: "fc.m14.spy-vs-mock", topic: "testing", front: { en: "Mock vs spy?", zh: "mock 与 spy 的区别？" }, back: { en: "A mock does nothing unless stubbed. A spy wraps a real object and calls the real method unless a call is stubbed.", zh: "mock 不打桩就什么都不做。spy 包装真实对象，未打桩的调用会走真实方法。" }, example: { en: "`@MockitoSpyBean GroupEventSeatStore` keeps real Redis behaviour but can throw for one call.", zh: "`@MockitoSpyBean GroupEventSeatStore` 保留真实 Redis 行为，但可以让某次调用抛异常。" } },
    { id: "fc.m14.singleton-container", topic: "testing", front: { en: "Singleton container pattern?", zh: "单例容器模式？" }, back: { en: "A `static final` container started in a static initializer: one start per test JVM, shared by all classes, removed by Ryuk at JVM exit.", zh: "在静态初始化块中启动的 `static final` 容器：每个测试 JVM 启动一次，所有类共享，JVM 退出时由 Ryuk 删除。" }, ref: "m14.test-redis" },
    { id: "fc.m14.start-gate", topic: "java-concurrency", front: { en: "What is a start gate in a concurrency test?", zh: "并发测试中的起跑门是什么？" }, back: { en: "A `CountDownLatch(1)` every task awaits first; one `countDown()` releases all parked threads together for maximal overlap.", zh: "每个任务先等待的 `CountDownLatch(1)`；一次 `countDown()` 同时放行所有停住的线程，获得最大重叠。" }, ref: "m14.concurrently-helper" },
    { id: "fc.m14.deterministic", topic: "java-concurrency", front: { en: "How do you force a specific interleaving in a test?", zh: "如何在测试中强制出现特定交错？" }, back: { en: "Hold one thread inside the critical section with a latch, wait for an observable condition (e.g. a metric), then release it.", zh: "用闭锁把一个线程拦在临界区内，等待可观测条件（如指标），然后放行。" }, ref: "m14.singleflight-200" },
    { id: "fc.m14.simulated-halt", topic: "testing", front: { en: "How is a process crash simulated in notification-service tests?", zh: "notification-service 测试中如何模拟进程崩溃？" }, back: { en: "`TestHalterConfig` replaces `ProcessHalter` with a bean that throws `SimulatedHalt` (an Error); the listener container stops; `container().start()` is the restart.", zh: "`TestHalterConfig` 用抛出 `SimulatedHalt`（一个 Error）的 Bean 替换 `ProcessHalter`；监听容器停止；`container().start()` 就是重启。" }, ref: "m14.test-halter-config" },
    { id: "fc.m14.execute-then-timeout", topic: "testing", front: { en: "How do you simulate \"the command executed but the client timed out\"?", zh: "如何模拟“命令已执行但客户端超时”？" }, back: { en: "A spy answer that calls `callRealMethod()` and then throws a timeout exception.", zh: "一个 spy answer：先 `callRealMethod()`，再抛出超时异常。" }, ref: "m14.execute-then-timeout" },
    { id: "fc.m14.eventually", topic: "testing", front: { en: "Why `Eventually.await` instead of `Thread.sleep`?", zh: "为什么用 `Eventually.await` 而不是 `Thread.sleep`？" }, back: { en: "It polls a condition with a deadline: fast when the condition holds early, a clear failure message when it never does — no guessed durations.", zh: "它带截止时间轮询条件：条件早成立就快速返回，永不成立时给出清晰失败信息——不需要猜时长。" }, ref: "m14.eventually" },
  ],

  // ======================================================================== glossary
  glossary: [
    { id: "g.m14-aaa", en: "Arrange–Act–Assert (AAA)", zh: "准备–执行–断言", definition: { en: "A test structure: set up the fixture, perform one action, verify results and side effects.", zh: "一种测试结构：准备夹具、执行一个动作、验证结果与副作用。" }, projectExample: { en: "`EventRegistrationGateTests` follows it in nearly every test.", zh: "`EventRegistrationGateTests` 几乎每个测试都遵循它。" }, lessonIds: ["m14-unit-mockito"] },
    { id: "g.m14-test-double", en: "Test double (mock / spy / stub)", zh: "测试替身（mock / spy / stub）", definition: { en: "An object that replaces a real collaborator in a test. A stub returns canned answers; a mock also records calls for verification; a spy wraps the real object.", zh: "在测试中替代真实协作者的对象。stub 返回预设答案；mock 还会记录调用以供验证；spy 包装真实对象。" }, projectExample: { en: "`mock(GroupEventSeatStore.class)` in unit tests; `@MockitoSpyBean` in integration tests.", zh: "单元测试中的 `mock(GroupEventSeatStore.class)`；集成测试中的 `@MockitoSpyBean`。" }, lessonIds: ["m14-unit-mockito", "m14-spring-boot-tests"] },
    { id: "g.m14-context-cache", en: "Spring test context cache", zh: "Spring 测试上下文缓存", definition: { en: "Spring reuses an application context across test classes with the same configuration; each distinct configuration creates and keeps another context.", zh: "Spring 在配置相同的测试类之间复用应用上下文；每种不同配置都会创建并保留另一个上下文。" }, projectExample: { en: "Why `TestPostgres` sets `max_connections=400` and `AbstractKafkaTest` keeps one shared configuration.", zh: "这就是 `TestPostgres` 设置 `max_connections=400`、`AbstractKafkaTest` 保持同一配置的原因。" }, lessonIds: ["m14-spring-boot-tests", "m14-testcontainers"] },
    { id: "g.m14-testcontainers", en: "Testcontainers", zh: "Testcontainers", definition: { en: "A library that starts throwaway Docker containers from tests so they run against real databases, caches and brokers.", zh: "一个从测试中启动一次性 Docker 容器的库，让测试针对真实数据库、缓存和消息代理运行。" }, projectExample: { en: "`TestPostgres` (postgres:17-alpine), `TestRedis` (redis:7), `TestKafka` (apache/kafka:4.2.2).", zh: "`TestPostgres`（postgres:17-alpine）、`TestRedis`（redis:7）、`TestKafka`（apache/kafka:4.2.2）。" }, lessonIds: ["m14-testcontainers"] },
    { id: "g.m14-singleton-container", en: "Singleton container", zh: "单例容器", definition: { en: "One container per test JVM, created in a static initializer and shared by all test classes; not the same as reuse across runs.", zh: "每个测试 JVM 一个容器，在静态初始化块中创建并由所有测试类共享；不同于跨运行复用。" }, projectExample: { en: "`public static final GenericContainer<?> INSTANCE … static { INSTANCE.start(); }`.", zh: "`public static final GenericContainer<?> INSTANCE … static { INSTANCE.start(); }`。" }, lessonIds: ["m14-testcontainers"] },
    { id: "g.m14-start-gate", en: "Start gate", zh: "起跑门", definition: { en: "A latch that parks all worker threads until the test releases them together.", zh: "一个闭锁，让所有工作线程停住，直到测试同时放行它们。" }, projectExample: { en: "`GroupEventRegistrationConcurrencyTests#concurrently`.", zh: "`GroupEventRegistrationConcurrencyTests#concurrently`。" }, lessonIds: ["m14-concurrency-tests"] },
    { id: "g.m14-deterministic-coordination", en: "Deterministic coordination", zh: "确定性协调", definition: { en: "Forcing a specific thread interleaving in a test with latches/barriers and observable conditions instead of timing.", zh: "在测试中用闭锁/栅栏和可观测条件（而不是时序）强制出现特定的线程交错。" }, projectExample: { en: "`LocalSingleFlightTests` holds the leader on a `release` latch until 199 followers joined.", zh: "`LocalSingleFlightTests` 用 `release` 闭锁拦住 leader，直到 199 个 follower 加入。" }, lessonIds: ["m14-concurrency-tests"] },
    { id: "g.m14-bounded-polling", en: "Bounded polling assertion", zh: "有界轮询断言", definition: { en: "Repeatedly checking a condition until it holds or a deadline passes, then failing with a description.", zh: "反复检查条件直到成立或超过截止时间，然后带描述地失败。" }, projectExample: { en: "`Eventually.await(\"offset committed\", () -> acknowledged(md))`.", zh: "`Eventually.await(\"offset committed\", () -> acknowledged(md))`。" }, lessonIds: ["m14-concurrency-tests", "m14-fault-injection"] },
    { id: "g.m14-fault-injection", en: "Fault injection", zh: "故障注入", definition: { en: "Deliberately introducing failures (exceptions, crashes, pauses) at chosen points to verify recovery behaviour.", zh: "在选定位置有意引入故障（异常、崩溃、暂停），以验证恢复行为。" }, projectExample: { en: "`FaultInjector` modes `CRASH_BEFORE_COMMIT` / `CRASH_AFTER_COMMIT`; `PerfLabFaultSwitch` modes `PAUSED_BEFORE_READ` / `STOP_AFTER_READ`.", zh: "`FaultInjector` 的 `CRASH_BEFORE_COMMIT` / `CRASH_AFTER_COMMIT` 模式；`PerfLabFaultSwitch` 的 `PAUSED_BEFORE_READ` / `STOP_AFTER_READ` 模式。" }, lessonIds: ["m14-fault-injection"] },
    { id: "g.m14-seam", en: "Seam (test seam)", zh: "接缝（测试接缝）", definition: { en: "A place in code where behaviour can be replaced without editing that code, such as an interface injected by Spring.", zh: "代码中无需修改该代码即可替换行为的位置，例如由 Spring 注入的接口。" }, projectExample: { en: "`ProcessHalter`, `ConsumerFaultGate`.", zh: "`ProcessHalter`、`ConsumerFaultGate`。" }, lessonIds: ["m14-fault-injection"] },
    { id: "g.m14-simulated-halt", en: "Simulated halt", zh: "模拟终止", definition: { en: "A test stand-in for `Runtime.halt`: an `Error` that ends processing without killing the test JVM.", zh: "`Runtime.halt` 的测试替身：一个终止处理但不杀死测试 JVM 的 `Error`。" }, projectExample: { en: "`SimulatedHalt(137)` thrown by `TestHalterConfig`.", zh: "`TestHalterConfig` 抛出的 `SimulatedHalt(137)`。" }, lessonIds: ["m14-fault-injection"] },
    { id: "g.m14-regression-test", en: "Regression test", zh: "回归测试", definition: { en: "A test that reproduces a fixed bug so it cannot silently return.", zh: "复现已修复 bug 的测试，防止它悄悄复发。" }, projectExample: { en: "`GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken`.", zh: "`GroupEventServiceTests#savingStaleEventShouldNotOverwriteSeatsTaken`。" }, lessonIds: ["m14-e2e-perf-regression"] },
  ],
}

export default bundle
