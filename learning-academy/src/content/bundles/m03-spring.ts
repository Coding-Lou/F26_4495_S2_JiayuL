import type { ContentBundle } from "../schema"

/**
 * Module m03 — Spring Boot and REST APIs.
 * IoC and beans, MVC and error contracts, Spring Security with Keycloak JWTs, a join request traced
 * end to end (core), and the honest edge-routing story (empty api-gateway, Vite proxy, nginx edge,
 * config-only Kubernetes HTTPRoute).
 */
const bundle: ContentBundle = {
  lessons: [
    // ------------------------------------------------------------------ m03-ioc-beans
    {
      id: "m03-ioc-beans",
      moduleId: "m03",
      order: 10,
      title: { en: "IoC, beans and their lifecycle in activity-service", zh: "activity-service 中的 IoC、Bean 及其生命周期" },
      depth: "concept",
      estMinutes: 35,
      prereqs: ["m01-di-oop-patterns"],
      goals: ["intermediate", "l4", "mastery"],
      businessProblem: {
        en: "activity-service has dozens of collaborating objects: controllers, services, the Redis seat store, the stream consumer, caches, a clock, metrics. Some must exist only when a feature is on (the poller, the read cache, the domain outbox), some must run setup code at startup (create the Redis consumer group), and tests must be able to swap a few of them. Wiring all of that by hand in `main` would be unmanageable. Spring's **Inversion of Control (IoC) container** does it.",
        zh: "activity-service 有几十个相互协作的对象：Controller、Service、Redis 座位存储、Stream 消费者、缓存、时钟、指标。有些只在功能开启时才应存在（poller、读缓存、领域 Outbox），有些要在启动时执行初始化（创建 Redis 消费者组），测试还要能替换其中几个。在 `main` 里手工装配这一切是无法维护的。Spring 的**控制反转（IoC）容器**负责做这件事。",
      },
      prerequisiteKnowledge: { en: "Constructor injection from Module 01 (`m01-di-oop-patterns`).", zh: "模块 01 的构造器注入（`m01-di-oop-patterns`）。" },
      solution: {
        en: "**IoC:** your classes declare *what they need* (constructor parameters); the container decides *how to build and connect* them. Objects managed by the container are **beans**.\n\n**How beans are found in this service:**\n\n- `@SpringBootApplication` on `ActivityServiceApplication` = `@Configuration` + `@EnableAutoConfiguration` + `@ComponentScan` of `com.jay.outdoor.activity` and sub-packages.\n- **Stereotypes** picked up by the scan: `@RestController` (`GroupEventController`), `@RestControllerAdvice` (`GroupEventExceptionHandler`), `@Service` (`EventRegistrationService`, `RegistrationFulfillmentService`, …), `@Component` (`GroupEventRegistrationConsumer`, `RestAccessDeniedHandler`, caches). Spring Data creates repository beans from interfaces (`GroupEventRepository extends JpaRepository`).\n- **`@Configuration` + `@Bean` factory methods** for objects you do not own or want to choose: `ClockConfig.clock()` returns `Clock.systemUTC()`; `SecurityConfig.securityFilterChain(...)` builds the security chain; `ReadCacheConfig` builds a `RedisMessageListenerContainer`.\n- **Auto-configuration** supplies infrastructure from properties: DataSource/Hikari, `StringRedisTemplate`, the JWT decoder, the scheduler.\n\n**Configuration binding:** `@ConfigurationProperties(prefix = \"activity.read-cache\") record ReadCacheProperties(...)` binds YAML/env values into an immutable record with `@DefaultValue`s (enabled by `@EnableConfigurationProperties` in `ReadCacheConfig`). Any value can be overridden by an environment variable via relaxed binding (`ACTIVITY_READ_CACHE_L1_TTL=30s`).\n\n**Conditional beans:** `@ConditionalOnProperty` creates a bean only when a property matches — `GroupEventRegistrationPoller` (`activity.registration.poller.enabled=true`), `CacheInvalidationRelay` and `L1Reconciler` (`activity.read-cache.enabled`, `matchIfMissing = true`), `DomainOutboxMaintenance` (`activity.events.domain-outbox.enabled=true`). That is how the tests disable the poller and drive `pollOnce()` by hand.\n\n**Lifecycle (singleton beans):** instantiate (constructor with dependencies) → `@PostConstruct` → ready → … → `@PreDestroy` on shutdown. `GroupEventRegistrationConsumer.initialize()` is `@PostConstruct`: it logs whether the poller is on and calls `ensureGroup()`, which creates the Redis consumer group and tolerates `BUSYGROUP` if it already exists.\n\n**Scope and threads:** beans are **singletons** by default: one `EventRegistrationService` serves every request thread at once. That is why services keep only `final` collaborators and no per-request state (Module 02). Per-request data lives in method parameters or, for the L0 cache, in request attributes (`RequestScopedCache`).\n\n**Test overrides:** `@MockitoBean` replaces a bean in the test context (`JwtDecoder`, `TrailCatalogClient` in `AbstractIntegrationTest`); `@MockitoSpyBean` wraps a real bean (`GroupEventSeatStore` in `GroupEventAmbiguousAdmissionTests`).",
        zh: "**IoC：**你的类声明*需要什么*（构造器参数）；容器决定*如何构建并连接*它们。由容器管理的对象就是 **Bean**。\n\n**本服务中 Bean 是如何被发现的：**\n\n- `ActivityServiceApplication` 上的 `@SpringBootApplication` = `@Configuration` + `@EnableAutoConfiguration` + 对 `com.jay.outdoor.activity` 及其子包的 `@ComponentScan`。\n- 扫描时识别的**构造型注解**：`@RestController`（`GroupEventController`）、`@RestControllerAdvice`（`GroupEventExceptionHandler`）、`@Service`（`EventRegistrationService`、`RegistrationFulfillmentService`……）、`@Component`（`GroupEventRegistrationConsumer`、`RestAccessDeniedHandler`、各缓存）。Spring Data 根据接口创建仓库 Bean（`GroupEventRepository extends JpaRepository`）。\n- **`@Configuration` + `@Bean` 工厂方法**用于你不拥有或想自己选择的对象：`ClockConfig.clock()` 返回 `Clock.systemUTC()`；`SecurityConfig.securityFilterChain(...)` 构建安全过滤链；`ReadCacheConfig` 构建 `RedisMessageListenerContainer`。\n- **自动配置**根据属性提供基础设施：DataSource/Hikari、`StringRedisTemplate`、JWT 解码器、调度器。\n\n**配置绑定：**`@ConfigurationProperties(prefix = \"activity.read-cache\") record ReadCacheProperties(...)` 把 YAML/环境变量值绑定到带 `@DefaultValue` 的不可变 Record（由 `ReadCacheConfig` 中的 `@EnableConfigurationProperties` 启用）。任何值都能通过宽松绑定由环境变量覆盖（`ACTIVITY_READ_CACHE_L1_TTL=30s`）。\n\n**条件 Bean：**`@ConditionalOnProperty` 只在属性匹配时创建 Bean——`GroupEventRegistrationPoller`（`activity.registration.poller.enabled=true`）、`CacheInvalidationRelay` 和 `L1Reconciler`（`activity.read-cache.enabled`，`matchIfMissing = true`）、`DomainOutboxMaintenance`（`activity.events.domain-outbox.enabled=true`）。测试正是这样禁用 poller 并手动调用 `pollOnce()` 的。\n\n**生命周期（单例 Bean）：**实例化（带依赖的构造器）→ `@PostConstruct` → 就绪 → …… → 关闭时 `@PreDestroy`。`GroupEventRegistrationConsumer.initialize()` 是 `@PostConstruct`：它记录 poller 是否开启，并调用 `ensureGroup()` 创建 Redis 消费者组，如果已存在则容忍 `BUSYGROUP`。\n\n**作用域与线程：**Bean 默认是**单例**：一个 `EventRegistrationService` 同时服务所有请求线程。所以 Service 只保存 `final` 协作者，不保存按请求变化的状态（模块 02）。每请求的数据放在方法参数中，或者（对于 L0 缓存）放在请求属性中（`RequestScopedCache`）。\n\n**测试中的替换：**`@MockitoBean` 在测试上下文中替换一个 Bean（`AbstractIntegrationTest` 中的 `JwtDecoder`、`TrailCatalogClient`）；`@MockitoSpyBean` 包装真实 Bean（`GroupEventAmbiguousAdmissionTests` 中的 `GroupEventSeatStore`）。",
      },
      sourceRefs: [
        { ref: "m03.controller-class", note: { en: "A controller bean with four service dependencies injected through one constructor — no `@Autowired` needed because there is only one constructor.", zh: "一个通过单一构造器注入四个 Service 依赖的 Controller Bean——只有一个构造器，所以不需要 `@Autowired`。" } },
        { ref: "m03.consumer-postconstruct", note: { en: "Startup work in `@PostConstruct`: the Redis consumer group must exist before the first poll.", zh: "在 `@PostConstruct` 中做启动工作：第一次轮询之前 Redis 消费者组必须存在。" } },
        { ref: "m03.read-cache-props", note: { en: "Typed configuration as a record: nested groups (`L1`, `L2`, `Lock`, `Origin`, …) with defaults, bound from `activity.read-cache.*`.", zh: "用 Record 表示的类型化配置：带默认值的嵌套分组（`L1`、`L2`、`Lock`、`Origin`……），从 `activity.read-cache.*` 绑定。" } },
        { ref: "m02.poller", note: { en: "`@ConditionalOnProperty(prefix = \"activity.registration.poller\", name = \"enabled\", havingValue = \"true\")`: no property, no poller bean.", zh: "`@ConditionalOnProperty(prefix = \"activity.registration.poller\", name = \"enabled\", havingValue = \"true\")`：没有该属性就没有 poller Bean。" } },
      ],
      recall: [
        { prompt: { en: "Name three ways a bean is created in activity-service.", zh: "说出 activity-service 中创建 Bean 的三种方式。" }, answer: { en: "Component scan of stereotypes (@Service, @Component, @RestController), @Bean methods in @Configuration classes (Clock, SecurityFilterChain), and auto-configuration / Spring Data repositories.", zh: "对构造型注解的组件扫描（@Service、@Component、@RestController）、@Configuration 类中的 @Bean 方法（Clock、SecurityFilterChain），以及自动配置 / Spring Data 仓库。" } },
        { prompt: { en: "Why must singleton services be stateless?", zh: "为什么单例 Service 必须无状态？" }, answer: { en: "One instance serves all request threads concurrently; per-request mutable fields would leak between requests or race.", zh: "一个实例同时服务所有请求线程；按请求变化的可变字段会在请求间泄漏或产生竞态。" } },
      ],
      quizIds: ["q.m03.conditional-bean", "q.m03.postconstruct"],
      summary: {
        keyPoints: [
          { en: "IoC: classes declare needs; the container builds and wires beans.", zh: "IoC：类声明需求；容器构建并装配 Bean。" },
          { en: "Scan + @Bean + auto-configuration; @ConfigurationProperties records for typed config.", zh: "扫描 + @Bean + 自动配置；用 @ConfigurationProperties Record 表示类型化配置。" },
          { en: "@ConditionalOnProperty switches features (poller, cache, outbox) on and off.", zh: "@ConditionalOnProperty 开关功能（poller、缓存、outbox）。" },
          { en: "Singletons are shared by all threads; @PostConstruct for startup work.", zh: "单例被所有线程共享；@PostConstruct 用于启动工作。" },
        ],
        misconceptions: [
          { en: "\"A new service object is created per request.\" — Default scope is singleton.", zh: "“每个请求都创建新的 Service 对象。”——默认作用域是单例。" },
        ],
      },
      glossary: ["g.m03-ioc", "g.m03-bean"],
    },

    // ------------------------------------------------------------------ m03-mvc-validation-errors
    {
      id: "m03-mvc-validation-errors",
      moduleId: "m03",
      order: 20,
      title: { en: "Spring MVC, validation and the ProblemDetail error contract", zh: "Spring MVC、参数校验与 ProblemDetail 错误契约" },
      depth: "concept",
      estMinutes: 45,
      prereqs: ["m03-ioc-beans", "m01-exceptions-optional"],
      goals: ["intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "The frontend must react differently to \"invalid page size\", \"event not found\", \"event full\", \"Redis unavailable, outcome unknown\" and \"forbidden\". If every error were a stack trace or a free-text message, the UI would have to guess. The API needs a **stable, machine-readable error shape** and the **right HTTP status** for each case.",
        zh: "前端必须对“分页大小非法”“活动不存在”“活动已满”“Redis 不可用、结果未知”和“无权限”做出不同反应。如果每个错误都是堆栈或自由文本，UI 只能去猜。API 需要**稳定、机器可读的错误结构**，并为每种情况返回**正确的 HTTP 状态码**。",
      },
      prerequisiteKnowledge: { en: "The exception vocabulary from `m01-exceptions-optional`. HTTP basics: methods, status codes, JSON bodies.", zh: "`m01-exceptions-optional` 中的异常词汇。HTTP 基础：方法、状态码、JSON 正文。" },
      solution: {
        en: "**Request flow in Spring MVC:** the servlet container hands the request to the **security filter chain** (next lesson), then to `DispatcherServlet`, which finds the handler method by `@RequestMapping(\"/api/group-events\")` + `@PostMapping(\"/{eventId}/registrations\")`, resolves arguments, calls the method, and writes the return value with Jackson.\n\n**Argument resolution you see in `GroupEventController`:**\n\n- `@PathVariable UUID eventId` — converted from text; a malformed id fails conversion and Spring returns its **own plain 400** before the method runs (tested: `GroupEventReadApiTests#aMalformedEventIdIsSpringsPlainBadRequest`).\n- `@RequestParam(required = false) String page, size, scope, status` — deliberately taken **as text**, so `ReadQueries` can validate everything and return one `400 VALIDATION_ERROR` listing **every** invalid field (\"never clamped\").\n- `@AuthenticationPrincipal Jwt jwt` — the authenticated token placed by Spring Security.\n- `@Valid @RequestBody CreateGroupEventRequest request` — Jakarta Bean Validation on a record (`@NotNull`, `@NotBlank`, `@Size(max = 160)`, `@Min(1)`); a violation throws `MethodArgumentNotValidException`.\n\n**Return values:** a DTO record (200) or `ResponseEntity` to choose the status: `202 Accepted` vs `200 OK` for a join, `201 Created` for create, `204 No Content` for cancel.\n\n**One place for errors: `@RestControllerAdvice GroupEventExceptionHandler`.** Every handler builds a `ProblemDetail` (RFC 9457 \"problem details\"), sets `instance` to the request URI and adds a custom `code` property. Status mapping:\n\n| Status | `code` | From |\n|---|---|---|\n| 400 | `VALIDATION_ERROR` + `errors[{field, message}]` | bean validation, `ReadRequestValidationException`, domain validation |\n| 404 | `EVENT_NOT_FOUND`, `TRAIL_NOT_FOUND` | not-found exceptions |\n| 409 | `FULL`, `NOT_OPEN`, `CLOSED`, `CANCELLED` | `EventRegistrationException.getReason()` |\n| 503 + `Retry-After: 2` | `REDIS_ADMISSION_UNAVAILABLE` (+ `outcome` UNKNOWN on joins), `SEAT_COUNTER_NOT_READY` (`outcome` NOT_EXECUTED), `EVENT_READ_UNAVAILABLE` (bulkhead) | infrastructure exceptions |\n| 503 | `TRAIL_SERVICE_UNAVAILABLE` (no Retry-After) | trail check failed |\n| 401 / 403 | resource-server default / `FORBIDDEN` | security (next lesson) |\n\nA 409 body looks like `{ \"type\": \"about:blank\", \"title\": \"Conflict\", \"status\": 409, \"detail\": \"Event is full\", \"instance\": \"/api/group-events/…/registrations\", \"code\": \"FULL\" }`. The UI switches on `code`, never on `detail`.\n\n**Why 409 and not 400 for FULL?** The request is well-formed; it conflicts with the current state of the resource. **Why 503 for Redis?** The server cannot serve it *now*; `Retry-After` says when to try again, and `outcome` says whether anything may have happened.",
        zh: "**Spring MVC 中的请求流：**Servlet 容器先把请求交给**安全过滤链**（下一课），再交给 `DispatcherServlet`，后者通过 `@RequestMapping(\"/api/group-events\")` + `@PostMapping(\"/{eventId}/registrations\")` 找到处理方法，解析参数，调用方法，并用 Jackson 写出返回值。\n\n**`GroupEventController` 中的参数解析：**\n\n- `@PathVariable UUID eventId`——从文本转换；格式错误的 id 转换失败时，Spring 在方法运行前返回它**自己的普通 400**（测试：`GroupEventReadApiTests#aMalformedEventIdIsSpringsPlainBadRequest`）。\n- `@RequestParam(required = false) String page, size, scope, status`——故意**以文本**接收，以便 `ReadQueries` 校验全部参数并返回一个列出**所有**非法字段的 `400 VALIDATION_ERROR`（“从不截断修正”）。\n- `@AuthenticationPrincipal Jwt jwt`——Spring Security 放入的已认证 Token。\n- `@Valid @RequestBody CreateGroupEventRequest request`——对 Record 的 Jakarta Bean Validation（`@NotNull`、`@NotBlank`、`@Size(max = 160)`、`@Min(1)`）；违反时抛出 `MethodArgumentNotValidException`。\n\n**返回值：**一个 DTO Record（200），或者用 `ResponseEntity` 选择状态码：报名用 `202 Accepted` vs `200 OK`，创建用 `201 Created`，取消用 `204 No Content`。\n\n**错误只在一个地方处理：`@RestControllerAdvice GroupEventExceptionHandler`。** 每个处理方法都构建一个 `ProblemDetail`（RFC 9457“问题详情”），把 `instance` 设为请求 URI，并添加自定义属性 `code`。状态映射：\n\n| 状态 | `code` | 来源 |\n|---|---|---|\n| 400 | `VALIDATION_ERROR` + `errors[{field, message}]` | Bean 校验、`ReadRequestValidationException`、领域校验 |\n| 404 | `EVENT_NOT_FOUND`、`TRAIL_NOT_FOUND` | 未找到类异常 |\n| 409 | `FULL`、`NOT_OPEN`、`CLOSED`、`CANCELLED` | `EventRegistrationException.getReason()` |\n| 503 + `Retry-After: 2` | `REDIS_ADMISSION_UNAVAILABLE`（报名时带 `outcome` UNKNOWN）、`SEAT_COUNTER_NOT_READY`（`outcome` NOT_EXECUTED）、`EVENT_READ_UNAVAILABLE`（舱壁） | 基础设施异常 |\n| 503 | `TRAIL_SERVICE_UNAVAILABLE`（无 Retry-After） | 步道检查失败 |\n| 401 / 403 | 资源服务器默认 / `FORBIDDEN` | 安全（下一课） |\n\n409 响应体形如 `{ \"type\": \"about:blank\", \"title\": \"Conflict\", \"status\": 409, \"detail\": \"Event is full\", \"instance\": \"/api/group-events/…/registrations\", \"code\": \"FULL\" }`。UI 根据 `code` 分支，从不根据 `detail`。\n\n**为什么 FULL 是 409 而不是 400？** 请求格式正确；它与资源的当前状态冲突。**为什么 Redis 问题是 503？** 服务器*此刻*无法处理；`Retry-After` 说明何时重试，`outcome` 说明是否可能已经发生了什么。",
      },
      sourceRefs: [
        { ref: "m03.handler-problem", note: { en: "The single builder every handler uses: status + detail, `instance` = request URI, custom `code` property. Consistency comes from having exactly one helper.", zh: "所有处理方法共用的唯一构建器：status + detail、`instance` = 请求 URI、自定义属性 `code`。一致性来自只有一个辅助方法。" } },
        { ref: "m03.handler-503-409", note: { en: "The 503 handlers add `outcome` when known and always `Retry-After: 2` via `unavailable(...)`; the 409 handler uses the enum reason as `code`.", zh: "503 处理方法在已知时添加 `outcome`，并通过 `unavailable(...)` 总是加上 `Retry-After: 2`；409 处理方法把枚举原因作为 `code`。" } },
        { ref: "m03.handler-validation", note: { en: "Bean-validation failures become `VALIDATION_ERROR` with an `errors` array of `{field, message}` built with a stream.", zh: "Bean 校验失败变成 `VALIDATION_ERROR`，其中 `errors` 数组由 Stream 构建，元素为 `{field, message}`。" } },
        { ref: "m03.controller-list", note: { en: "Read parameters taken as text on purpose: every invalid value is a 400 `VALIDATION_ERROR` with `errors[]`, not Spring's type-mismatch body, and never silently clamped.", zh: "故意以文本接收读取参数：每个非法值都是带 `errors[]` 的 400 `VALIDATION_ERROR`，而不是 Spring 的类型不匹配响应，也从不悄悄修正。" } },
        { ref: "m01.create-request", note: { en: "Validation annotations on record components; `@JsonIgnoreProperties(ignoreUnknown = true)` tolerates extra JSON fields.", zh: "Record 组件上的校验注解；`@JsonIgnoreProperties(ignoreUnknown = true)` 容忍多余的 JSON 字段。" } },
      ],
      recall: [
        { prompt: { en: "Which HTTP status and code does a join to a full event return, and why that status?", zh: "向已满活动报名返回什么 HTTP 状态和 code？为什么是这个状态？" }, answer: { en: "409 with `code: FULL`: the request is valid but conflicts with the resource's current state.", zh: "409，`code: FULL`：请求合法，但与资源当前状态冲突。" } },
        { prompt: { en: "Why are list query parameters bound as String?", zh: "为什么列表查询参数绑定为 String？" }, answer: { en: "So the service can validate them all and return one 400 VALIDATION_ERROR naming every bad field instead of Spring's type-mismatch error.", zh: "这样服务可以校验全部参数，并返回一个列出所有错误字段的 400 VALIDATION_ERROR，而不是 Spring 的类型不匹配错误。" } },
      ],
      quizIds: ["q.m03.status-codes", "q.m03.problem-code-field"],
      summary: {
        keyPoints: [
          { en: "Filters → DispatcherServlet → argument resolvers → handler → Jackson.", zh: "过滤器 → DispatcherServlet → 参数解析器 → 处理方法 → Jackson。" },
          { en: "One @RestControllerAdvice maps typed exceptions to ProblemDetail with a stable `code`.", zh: "一个 @RestControllerAdvice 把有类型的异常映射为带稳定 `code` 的 ProblemDetail。" },
          { en: "400 validation, 404 not found, 409 business conflict, 503 + Retry-After for infrastructure.", zh: "400 校验、404 未找到、409 业务冲突、503 + Retry-After 表示基础设施问题。" },
        ],
        misconceptions: [
          { en: "\"Clients should parse `detail`.\" — `detail` is human text; `code` is the contract.", zh: "“客户端应该解析 `detail`。”——`detail` 是给人看的文本；`code` 才是契约。" },
        ],
      },
      glossary: ["g.m03-problem-detail"],
    },

    // ------------------------------------------------------------------ m03-security-keycloak-jwt
    {
      id: "m03-security-keycloak-jwt",
      moduleId: "m03",
      order: 30,
      title: { en: "Spring Security with Keycloak JWTs: authentication vs authorization", zh: "Spring Security 与 Keycloak JWT：认证 vs 授权" },
      depth: "concept",
      estMinutes: 50,
      prereqs: ["m03-mvc-validation-errors"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Three kinds of callers hit `/api/group-events`: an **anonymous visitor** browsing Upcoming adventures (may read the list and one event), a **signed-in user** (may join, see their status and cancel their own registration), and an **administrator** (may create and cancel events). The service must tell them apart on every request, must never let a caller act as someone else, and must not accidentally make a personal endpoint public when a new path is added.",
        zh: "有三类调用方访问 `/api/group-events`：浏览 Upcoming adventures 的**匿名访客**（可以读列表和单个活动）、**登录用户**（可以报名、查看自己的状态、取消自己的报名）、**管理员**（可以创建和取消活动）。服务必须在每次请求中区分他们，绝不能让调用方冒充他人，并且在新增路径时不能意外地把个人接口变成公开接口。",
      },
      prerequisiteKnowledge: { en: "*Spring MVC* (the filter chain runs before the controller). HTTP headers: `Authorization: Bearer <token>`.", zh: "《Spring MVC》（过滤链在 Controller 之前运行）。HTTP 头：`Authorization: Bearer <token>`。" },
      solution: {
        en: "**OAuth 2.0 / OIDC / JWT in one paragraph.** Keycloak (realm `outdoor-trip`) is the identity provider. The React app signs users in with the **Authorization Code flow + PKCE** (public client `outdoor-web`) and receives an **access token**: a **JWT** — `header.payload.signature`, base64url-encoded, signed by Keycloak's private key. The payload carries claims such as `sub` (the user's stable id), `iss` (issuer), `exp` (expiry, about 300 s) and `realm_access.roles`. OIDC adds the ID token and identity claims on top of OAuth 2.0. Services never see passwords; they only **verify** tokens.\n\n**Authentication (who are you?)** — activity-service is an **OAuth2 resource server**. `spring.security.oauth2.resourceserver.jwt.issuer-uri` and `jwk-set-uri` point at Keycloak; the JWT decoder fetches the public keys (JWKS), verifies the signature, the issuer and the expiry. No or invalid token → **401** (the resource server's default entry point). The controller then reads the identity **only** from the token: `validate(jwt)` returns `jwt.getSubject()` and throws 401 if it is blank. No endpoint accepts a subject or user id from the request.\n\n**Authorization (what may you do?)** — `SecurityConfig.securityFilterChain` defines URL rules, evaluated **in order, first match wins**:\n\n1. `DispatcherType.ERROR` and actuator health/prometheus → permitAll.\n2. Perf-lab paths → permitAll **only** when `activity.perf-lab.enabled` (the controller checks its own shared key).\n3. `GET /api/group-events` → permitAll.\n4. `GET /api/group-events/{eventId:<UUID regex>}` → permitAll. The regex is the key safety idea: `/registrations/me`, `/{id}/registrations/me` or any future path cannot match it.\n5. `POST /api/group-events` and `POST /api/group-events/*/cancel` → `hasRole(adminRole)` (default `event-admin`).\n6. `anyRequest().authenticated()`.\n\n**Roles from Keycloak:** Spring's default converter only maps the `scope` claim to `SCOPE_*` authorities. `KeycloakRealmRolesConverter` adds `realm_access.roles` → `ROLE_<role>` (so `hasRole(\"event-admin\")` checks authority `ROLE_event-admin`). Absent or malformed claims yield **no roles and no error**; non-string or blank roles are skipped; roles in other claims (resource access, scopes) do **not** grant admin.\n\n**403 vs 401:** a valid token without the role reaches `RestAccessDeniedHandler`, which writes a generic `ProblemDetail` with `code: FORBIDDEN` that never names the required role or echoes the exception.\n\n**Other settings:** `SessionCreationPolicy.STATELESS` (no HTTP session; every request carries its token) and CSRF disabled (CSRF attacks rely on ambient cookies; bearer tokens in a header are not sent automatically by the browser).",
        zh: "**一段话讲清 OAuth 2.0 / OIDC / JWT。** Keycloak（realm `outdoor-trip`）是身份提供方。React 应用用**授权码流程 + PKCE**（公共客户端 `outdoor-web`）让用户登录，并得到一个**访问令牌**：一个 **JWT**——`header.payload.signature`，base64url 编码，由 Keycloak 的私钥签名。payload 中包含 `sub`（用户的稳定 id）、`iss`（签发者）、`exp`（过期时间，约 300 秒）和 `realm_access.roles` 等 claims。OIDC 在 OAuth 2.0 之上增加了 ID Token 和身份 claims。服务永远看不到密码；它们只**验证**令牌。\n\n**认证（Authentication：你是谁？）**——activity-service 是一个 **OAuth2 资源服务器**。`spring.security.oauth2.resourceserver.jwt.issuer-uri` 和 `jwk-set-uri` 指向 Keycloak；JWT 解码器获取公钥（JWKS），验证签名、签发者和过期时间。没有令牌或令牌无效 → **401**（资源服务器默认的入口点）。随后 Controller **只**从令牌中读取身份：`validate(jwt)` 返回 `jwt.getSubject()`，为空时抛出 401。没有任何接口从请求中接收 subject 或用户 id。\n\n**授权（Authorization：你能做什么？）**——`SecurityConfig.securityFilterChain` 定义 URL 规则，**按顺序评估，第一个匹配的生效**：\n\n1. `DispatcherType.ERROR` 和 actuator health/prometheus → permitAll。\n2. 性能实验室路径 → **仅当** `activity.perf-lab.enabled` 时 permitAll（Controller 自己检查共享密钥）。\n3. `GET /api/group-events` → permitAll。\n4. `GET /api/group-events/{eventId:<UUID 正则>}` → permitAll。正则是关键的安全设计：`/registrations/me`、`/{id}/registrations/me` 或任何将来的路径都不可能匹配它。\n5. `POST /api/group-events` 和 `POST /api/group-events/*/cancel` → `hasRole(adminRole)`（默认 `event-admin`）。\n6. `anyRequest().authenticated()`。\n\n**来自 Keycloak 的角色：**Spring 默认的转换器只把 `scope` claim 映射为 `SCOPE_*` 权限。`KeycloakRealmRolesConverter` 额外把 `realm_access.roles` 映射为 `ROLE_<role>`（所以 `hasRole(\"event-admin\")` 检查的是权限 `ROLE_event-admin`）。claim 缺失或格式错误时得到**没有角色，也不报错**；非字符串或空白的角色被跳过；其他 claim（resource access、scope）中的角色**不能**授予管理员权限。\n\n**403 vs 401：**带有效令牌但没有角色的请求进入 `RestAccessDeniedHandler`，它写出一个通用的 `ProblemDetail`，`code: FORBIDDEN`，从不说出所需角色，也不回显异常。\n\n**其他设置：**`SessionCreationPolicy.STATELESS`（没有 HTTP 会话；每个请求都携带令牌）以及禁用 CSRF（CSRF 攻击依赖浏览器自动携带的 Cookie；放在请求头中的 Bearer 令牌不会被浏览器自动发送）。",
      },
      solutionMermaid: `sequenceDiagram
  participant B as Browser
  participant K as Keycloak
  participant F as Security filter chain
  participant C as GroupEventController
  B->>K: Authorization Code + PKCE login
  K-->>B: access token (JWT, about 300 s)
  B->>F: POST /api/group-events/{id}/registrations, Bearer JWT
  F->>K: JWKS (cached public keys)
  F->>F: verify signature, iss, exp; map realm roles to ROLE_*
  F->>F: URL rules in order; anyRequest().authenticated()
  F->>C: join(jwt, eventId)
  C->>C: validate(jwt) returns sub`,
      sourceRefs: [
        { ref: "m03.security-config", note: { en: "Read the matcher list top to bottom (lines 34–51). The UUID regex in the public detail rule (line 47) is what keeps every other GET under `/api/group-events/` protected. `hasRole(adminRole)` takes the role name without `ROLE_`.", zh: "从上往下读匹配规则（第 34–51 行）。公开详情规则中的 UUID 正则（第 47 行）保证了 `/api/group-events/` 下其他所有 GET 都受保护。`hasRole(adminRole)` 接收不带 `ROLE_` 的角色名。" }, highlight: [45, 46, 47, 49, 50, 51] },
        { ref: "m03.roles-converter", note: { en: "Defensive claim parsing with pattern-matching `instanceof`: wrong shapes produce an empty list, never an exception. Scopes are kept next to roles.", zh: "用模式匹配 `instanceof` 防御性地解析 claim：格式不对时得到空列表，从不抛异常。scope 权限与角色权限并存。" } },
        { ref: "m03.access-denied", note: { en: "403 body is generic and `application/problem+json`; the required role is never disclosed. A missing/invalid token never reaches this class (it is a 401).", zh: "403 响应体是通用的，类型为 `application/problem+json`；从不透露所需角色。缺失/无效的令牌不会到达这个类（那是 401）。" } },
        { ref: "m03.resource-server-yaml", note: { en: "Where the tokens are verified against: the issuer and the JWKS endpoint of the realm, both overridable by environment variables.", zh: "令牌验证的依据：realm 的签发者和 JWKS 端点，两者都可由环境变量覆盖。" } },
        { ref: "m03.controller-validate", note: { en: "Identity comes only from the verified token's `sub`.", zh: "身份只来自已验证令牌的 `sub`。" } },
      ],
      testWalkthroughIds: ["wt.m03.public-read-uuid", "wt.m03.ordinary-user-403", "KeycloakRealmRolesConverterTests#malformedClaimsYieldNoRolesAndNoError"],
      recall: [
        { prompt: { en: "Authentication vs authorization, with a project example of each.", zh: "认证 vs 授权，各举一个项目例子。" }, answer: { en: "Authentication: the resource server verifies the JWT signature/issuer/expiry (no token → 401). Authorization: `hasRole(\"event-admin\")` on POST create/cancel (valid token without the role → 403 FORBIDDEN).", zh: "认证：资源服务器验证 JWT 签名/签发者/过期时间（无令牌 → 401）。授权：创建/取消的 POST 上 `hasRole(\"event-admin\")`（有效令牌但无角色 → 403 FORBIDDEN）。" } },
        { prompt: { en: "Why does the public detail rule use a UUID regex instead of `/api/group-events/*` or `/**`?", zh: "为什么公开详情规则用 UUID 正则，而不是 `/api/group-events/*` 或 `/**`？" }, answer: { en: "So only one-segment UUID paths are public; `/registrations/me` and any future path stay authenticated by default.", zh: "这样只有单段 UUID 路径是公开的；`/registrations/me` 和将来的任何路径默认都需要认证。" } },
        { prompt: { en: "What does KeycloakRealmRolesConverter do with a malformed `realm_access` claim?", zh: "KeycloakRealmRolesConverter 如何处理格式错误的 `realm_access` claim？" }, answer: { en: "Returns no role authorities and throws nothing: the caller is an ordinary authenticated user.", zh: "不返回任何角色权限，也不抛异常：调用方就是普通的已认证用户。" } },
      ],
      quizIds: ["q.m03.401-vs-403", "q.m03.public-uuid-predict", "q.m03.wildcard-findbug", "q.m03.hasrole-prefix"],
      interviewIds: ["q.m03.authn-authz-interview"],
      summary: {
        keyPoints: [
          { en: "Keycloak issues JWTs (Auth Code + PKCE); services verify signature, issuer, expiry via JWKS.", zh: "Keycloak 签发 JWT（授权码 + PKCE）；服务通过 JWKS 验证签名、签发者、过期时间。" },
          { en: "Rules in order; public = exactly GET list and GET one UUID; admin = POST create/cancel; rest authenticated.", zh: "规则按顺序；公开 = 恰好 GET 列表和 GET 单个 UUID；管理员 = POST 创建/取消；其余需认证。" },
          { en: "realm_access.roles → ROLE_*; malformed claims → no roles, no error.", zh: "realm_access.roles → ROLE_*；格式错误的 claim → 无角色、不报错。" },
          { en: "401 = not authenticated; 403 = authenticated but not allowed (generic FORBIDDEN).", zh: "401 = 未认证；403 = 已认证但不允许（通用 FORBIDDEN）。" },
          { en: "Identity only from `sub`; no endpoint accepts a user id.", zh: "身份只来自 `sub`；没有接口接收用户 id。" },
        ],
        misconceptions: [
          { en: "\"The edge or gateway checks tokens.\" — The edge does not authenticate; each service does.", zh: "“edge 或网关检查令牌。”——edge 不做认证；每个服务自己做。" },
          { en: "\"A JWT is encrypted.\" — It is signed and base64url-encoded; anyone can read the claims.", zh: "“JWT 是加密的。”——它是签名并 base64url 编码的；任何人都能读取 claims。" },
        ],
      },
      glossary: ["g.m03-jwt", "g.m03-resource-server", "g.m03-authn-authz"],
    },

    // ------------------------------------------------------------------ m03-trace-registration-request (CORE)
    {
      id: "m03-trace-registration-request",
      moduleId: "m03",
      order: 40,
      title: { en: "Trace one join: POST /api/group-events/{id}/registrations from filter to response", zh: "追踪一次报名：POST /api/group-events/{id}/registrations，从过滤器到响应" },
      depth: "core",
      estMinutes: 60,
      prereqs: ["m03-security-keycloak-jwt", "m00-registration-problem"],
      goals: ["capstone", "intermediate", "l4", "l5", "mastery"],
      businessProblem: {
        en: "Ana is signed in, opens the Stawamus Chief event and presses **Register**. The browser sends `POST /api/group-events/9f…/registrations` with her bearer token and **no body**. Within a few milliseconds she must get one of: \"being processed\" (`202 QUEUED`), \"you already have a seat\" (`200 CONFIRMED`), a clear rejection (`409 FULL / NOT_OPEN / CLOSED / CANCELLED`), \"no such event\" (`404`), or \"we can't tell right now — check your status\" (`503` with an `outcome`). An interviewer will ask you to walk through exactly what code runs, in which order, what can fail at each step, and what she sees. This lesson is that walkthrough, with the real code.",
        zh: "Ana 已登录，打开 Stawamus Chief 活动并点击 **Register**。浏览器发送 `POST /api/group-events/9f…/registrations`，携带她的 Bearer 令牌，**没有请求体**。几毫秒内她必须得到以下之一：“正在处理”（`202 QUEUED`）、“你已经有座位了”（`200 CONFIRMED`）、明确的拒绝（`409 FULL / NOT_OPEN / CLOSED / CANCELLED`）、“活动不存在”（`404`），或“现在无法确定——请查询状态”（带 `outcome` 的 `503`）。面试官会让你逐步讲清到底运行了哪些代码、按什么顺序、每一步可能出什么错、她看到什么。本课就是这次讲解，配上真实代码。",
      },
      prerequisiteKnowledge: {
        en: "*Spring Security with Keycloak JWTs* (401 before the controller, identity from `sub`), *Spring MVC* (ProblemDetail and status mapping), *The registration problem* (Redis gate, PostgreSQL decides). You do not need the Lua script line by line — Module 05 covers it; here it is enough that it returns 0–7 atomically and writes nothing on rejection.",
        zh: "《Spring Security 与 Keycloak JWT》（Controller 之前返回 401，身份来自 `sub`）、《Spring MVC》（ProblemDetail 与状态映射）、《报名问题》（Redis 闸门、PostgreSQL 决定）。不需要逐行理解 Lua 脚本——模块 05 会讲；这里只需知道它原子地返回 0–7，且拒绝时不写任何东西。",
      },
      naive: {
        explanation: {
          en: "A tempting first controller takes the user id from the request body, does the work, and always answers `200 {\"registered\": true}`, turning every failure into a 500. It is short — and wrong in three ways.",
          zh: "一个诱人的初版 Controller 从请求体中拿用户 id，做完工作后总是返回 `200 {\"registered\": true}`，把所有失败都变成 500。它很短——但有三处错误。",
        },
        code: {
          lang: "java",
          generic: true,
          caption: { en: "Naive join endpoint (NOT project code)", zh: "朴素的报名接口（非项目代码）" },
          code: `@PostMapping("/{eventId}/registrations")
public Map<String, Object> join(@PathVariable UUID eventId, @RequestBody JoinRequest body) {
    seatStore.admit(eventId, body.userId());          // 1. identity from the client!
    return Map.of("registered", true);                // 2. claims success before PostgreSQL decided
}                                                     // 3. FULL, timeout, unknown event -> 500 or "registered"`,
        },
      },
      failure: {
        explanation: {
          en: "**(1) Impersonation:** any signed-in user can register — or later cancel — *someone else* by sending their id. **(2) Dishonesty:** admission is not registration; PostgreSQL may still refuse (`FAILED / FULL`), yet the user was told \"registered\". **(3) Lost information:** a full event, an unknown event, and a Redis timeout all become the same 500 (or worse, \"registered\"), so the UI cannot tell \"try another event\" from \"check your status\". In particular, after a **timeout the script may have run**: telling the user \"failed\" invites a retry they think is new, and telling them \"registered\" may be false.",
          zh: "**（1）冒充：**任何登录用户都能通过发送别人的 id 为*别人*报名——或之后取消。**（2）不诚实：**准入不等于报名；PostgreSQL 仍可能拒绝（`FAILED / FULL`），用户却已被告知“已报名”。**（3）信息丢失：**活动已满、活动不存在和 Redis 超时都变成同一个 500（更糟的是“已报名”），UI 无法区分“换个活动”和“查询状态”。尤其是**超时后脚本可能已经执行**：告诉用户“失败”会诱导他做一次自以为全新的重试，告诉他“已报名”又可能是假的。",
        },
        playgroundId: "b-redis-lua",
      },
      solution: {
        en: "**Step 0 — edge.** The browser calls its own origin; the Vite proxy (dev) or nginx edge (Local Demo) forwards `/api/group-events/**` to activity-service :8084 unchanged. The edge does not authenticate.\n\n**Step 1 — security filter chain.** `BearerTokenAuthenticationFilter` extracts the token; the JWT decoder verifies signature (JWKS), issuer and expiry; `KeycloakRealmRolesConverter` builds authorities. The URL rules: `POST /api/group-events/{id}/registrations` matches no public or admin rule, so `anyRequest().authenticated()` applies. **No/invalid token → 401 here; the controller never runs.**\n\n**Step 2 — MVC binding.** `@PathVariable UUID eventId` — a non-UUID id → Spring's plain 400. `@AuthenticationPrincipal Jwt jwt` — the verified token.\n\n**Step 3 — controller.** `validate(jwt)` returns `sub` (blank → 401). It calls `eventRegistrationService.join(eventId, subject)` and maps the returned status: **`QUEUED` → `202 Accepted`, anything else → `200 OK`**. Rejections are exceptions and never reach this mapping.\n\n**Step 4 — service `join`.** Guards (null id / blank subject → 400 `VALIDATION_ERROR`), starts a Micrometer timer, calls the private `admit`, records the outcome counter (`groupevent.admission{outcome=…}`), then an **exhaustive `switch` over `AdmissionResult`**:\n\n| Result | Action | HTTP |\n|---|---|---|\n| `ADMITTED` | `MyRegistrationStatusResponse.queued()` | **202** `{status: QUEUED, registration: null}` |\n| `DUPLICATE` | read active row in PostgreSQL: present → `fromRegistration` (e.g. CONFIRMED); absent → `queued()` | **200** with the registration, or **202** QUEUED |\n| `FULL` / `NOT_OPEN` / `CLOSED` / `CANCELLED` | throw `EventRegistrationException(reason)` | **409** `code` = reason |\n| `NOT_READY` | event missing in PostgreSQL → `EventNotFoundException`; else `SeatCounterNotReadyException` | **404** `EVENT_NOT_FOUND` / **503** `SEAT_COUNTER_NOT_READY`, `outcome: NOT_EXECUTED` |\n| `META_MISSING` (after one reload) | `SeatCounterNotReadyException` | **503** |\n\n**Step 5 — private `admit`.** Calls `groupEventSeatStore.admit(eventId, subject)`. If the result is `META_MISSING`, it loads the event from PostgreSQL (`findById(...).orElseThrow(EventNotFoundException::new)` → 404 if absent), writes the meta with `loadEventMetaIfAbsent`, and runs the script **once more**. It catches only `RedisConnectionFailureException | QueryTimeoutException` and throws `RedisAdmissionUnavailableException` → **503 `REDIS_ADMISSION_UNAVAILABLE`, `outcome: UNKNOWN`, `Retry-After: 2`**, because \"a timeout or a lost connection does not prove the command did not execute\".\n\n**Step 6 — `GroupEventSeatStore.admit`.** Builds the four keys (`groupevent:{id}:seats`, `:admitted`, the shared stream `groupevent:registrations`, `:meta`) and three args (subject, eventId, `now` from the application `Clock`), runs `admit-group-event.lua` with `redis.execute(...)`, and maps 0–7 to `AdmissionResult` (unknown value → `IllegalStateException`). On 0 the script has done `DECR`, `SADD`, `XADD` atomically.\n\n**Transaction boundary:** the join request opens **no database transaction**. Admission is Redis only; the only PostgreSQL access on this path is a read (duplicate check, existence check, meta reload). The durable write happens later on a scheduler thread in `RegistrationFulfillmentService.fulfill` — one `TransactionTemplate`: insert `PENDING` (`saveAndFlush`), `tryReserveSeat`; `1` → `confirm` (+ domain outbox row when enabled) and commit; `0` → rollback and a permanent `FAILED` with reason plus Redis compensation.\n\n**Registration state machine (as the status endpoint reports it):**\n\n- `NOT_REGISTERED` --join ADMITTED--> `QUEUED` (Redis admitted set, stream entry; no row)\n- `QUEUED` --fulfill commits--> `CONFIRMED` (the `PENDING` row exists only inside the uncommitted transaction)\n- `QUEUED` --PostgreSQL refuses--> `FAILED(reason)` (seat returned; a new join is allowed because FAILED is not active)\n- `CONFIRMED` --DELETE …/registrations--> `CANCELLED` row; status becomes `NOT_REGISTERED` again\n- `REVIEW` / `WAITLISTED` exist in the enum and contract but have **no producers yet**.\n\nThe frontend never decides from the join response alone: after `202` or any `503`, it polls `GET …/registrations/me`, which checks PostgreSQL first (active row), then Redis (`isAdmitted` → QUEUED), then the latest row (`FAILED` with reason), else `NOT_REGISTERED`.",
        zh: "**第 0 步——edge。** 浏览器调用自己的同源地址；Vite 代理（开发）或 nginx edge（Local Demo）把 `/api/group-events/**` 原样转发到 activity-service :8084。edge 不做认证。\n\n**第 1 步——安全过滤链。** `BearerTokenAuthenticationFilter` 提取令牌；JWT 解码器验证签名（JWKS）、签发者和过期时间；`KeycloakRealmRolesConverter` 构建权限。URL 规则：`POST /api/group-events/{id}/registrations` 不匹配任何公开或管理员规则，所以适用 `anyRequest().authenticated()`。**没有/无效令牌 → 在这里返回 401；Controller 根本不会运行。**\n\n**第 2 步——MVC 绑定。** `@PathVariable UUID eventId`——非 UUID 的 id → Spring 的普通 400。`@AuthenticationPrincipal Jwt jwt`——已验证的令牌。\n\n**第 3 步——Controller。** `validate(jwt)` 返回 `sub`（为空 → 401）。它调用 `eventRegistrationService.join(eventId, subject)` 并映射返回的状态：**`QUEUED` → `202 Accepted`，其他 → `200 OK`**。拒绝是异常，永远不会走到这个映射。\n\n**第 4 步——Service 的 `join`。** 校验（null id / 空 subject → 400 `VALIDATION_ERROR`），启动 Micrometer 计时器，调用私有方法 `admit`，记录结果计数器（`groupevent.admission{outcome=…}`），然后对 `AdmissionResult` 做**穷尽 `switch`**：\n\n| 结果 | 动作 | HTTP |\n|---|---|---|\n| `ADMITTED` | `MyRegistrationStatusResponse.queued()` | **202** `{status: QUEUED, registration: null}` |\n| `DUPLICATE` | 在 PostgreSQL 中读取有效记录：存在 → `fromRegistration`（如 CONFIRMED）；不存在 → `queued()` | **200** 带报名记录，或 **202** QUEUED |\n| `FULL` / `NOT_OPEN` / `CLOSED` / `CANCELLED` | 抛出 `EventRegistrationException(reason)` | **409**，`code` = reason |\n| `NOT_READY` | PostgreSQL 中活动不存在 → `EventNotFoundException`；否则 `SeatCounterNotReadyException` | **404** `EVENT_NOT_FOUND` / **503** `SEAT_COUNTER_NOT_READY`，`outcome: NOT_EXECUTED` |\n| `META_MISSING`（重新加载一次之后） | `SeatCounterNotReadyException` | **503** |\n\n**第 5 步——私有方法 `admit`。** 调用 `groupEventSeatStore.admit(eventId, subject)`。如果结果是 `META_MISSING`，就从 PostgreSQL 加载活动（`findById(...).orElseThrow(EventNotFoundException::new)` → 不存在则 404），用 `loadEventMetaIfAbsent` 写入元数据，然后**再**执行一次脚本。它只捕获 `RedisConnectionFailureException | QueryTimeoutException`，并抛出 `RedisAdmissionUnavailableException` → **503 `REDIS_ADMISSION_UNAVAILABLE`、`outcome: UNKNOWN`、`Retry-After: 2`**，因为“超时或断连并不能证明命令没有执行”。\n\n**第 6 步——`GroupEventSeatStore.admit`。** 构建四个 Key（`groupevent:{id}:seats`、`:admitted`、共享 Stream `groupevent:registrations`、`:meta`）和三个参数（subject、eventId、来自应用 `Clock` 的 `now`），用 `redis.execute(...)` 执行 `admit-group-event.lua`，并把 0–7 映射为 `AdmissionResult`（未知值 → `IllegalStateException`）。返回 0 时脚本已原子地完成 `DECR`、`SADD`、`XADD`。\n\n**事务边界：**报名请求**不开启任何数据库事务**。准入只涉及 Redis；这条路径上对 PostgreSQL 的访问都是读取（重复检查、存在性检查、元数据重新加载）。持久写入稍后在调度线程上的 `RegistrationFulfillmentService.fulfill` 中发生——一个 `TransactionTemplate`：插入 `PENDING`（`saveAndFlush`）、`tryReserveSeat`；返回 `1` → `confirm`（启用时写领域 outbox 行）并提交；返回 `0` → 回滚，并记录带原因的永久 `FAILED`，同时补偿 Redis。\n\n**报名状态机（按状态接口的报告）：**\n\n- `NOT_REGISTERED` --报名 ADMITTED--> `QUEUED`（Redis 已准入集合、Stream 消息；没有数据库行）\n- `QUEUED` --fulfill 提交--> `CONFIRMED`（`PENDING` 行只存在于未提交的事务中）\n- `QUEUED` --PostgreSQL 拒绝--> `FAILED(reason)`（座位已归还；因为 FAILED 不是有效状态，允许再次报名）\n- `CONFIRMED` --DELETE …/registrations--> `CANCELLED` 行；状态重新变为 `NOT_REGISTERED`\n- `REVIEW` / `WAITLISTED` 存在于枚举和契约中，但**还没有生产者**。\n\n前端从不只根据报名响应做决定：收到 `202` 或任何 `503` 后，它轮询 `GET …/registrations/me`，该接口先查 PostgreSQL（有效记录），再查 Redis（`isAdmitted` → QUEUED），再查最新一行（带原因的 `FAILED`），否则返回 `NOT_REGISTERED`。",
      },
      solutionMermaid: `sequenceDiagram
  participant B as Browser
  participant F as Security filters
  participant C as GroupEventController
  participant S as EventRegistrationService
  participant R as GroupEventSeatStore + Lua
  participant P as PostgreSQL
  B->>F: POST /api/group-events/{id}/registrations (Bearer)
  F-->>B: 401 if token missing or invalid
  F->>C: join(jwt, eventId)
  C->>S: join(eventId, sub)
  S->>R: admit (EVALSHA, 4 keys, 3 args)
  R-->>S: AdmissionResult 0..7
  alt ADMITTED
    S-->>C: QUEUED
    C-->>B: 202 QUEUED
  else DUPLICATE
    S->>P: find active registration
    S-->>C: CONFIRMED or QUEUED
    C-->>B: 200 or 202
  else FULL / NOT_OPEN / CLOSED / CANCELLED
    S-->>B: 409 ProblemDetail code = reason
  else Redis timeout or connection lost
    S-->>B: 503 REDIS_ADMISSION_UNAVAILABLE, outcome UNKNOWN, Retry-After 2
  end
  Note over B: then poll GET .../registrations/me until CONFIRMED or FAILED`,
      sourceRefs: [
        {
          ref: "m00.controller-join",
          note: { en: "Identity from the token, one service call, and the only status decision the controller makes: 202 for QUEUED, otherwise 200.", zh: "身份来自令牌，一次 Service 调用，以及 Controller 唯一的状态决策：QUEUED 返回 202，否则 200。" },
          highlight: [101, 102, 103, 104],
          io: {
            input: { en: "Path eventId (UUID), verified Jwt. No request body.", zh: "路径参数 eventId（UUID）、已验证的 Jwt。没有请求体。" },
            output: { en: "202 or 200 with MyRegistrationStatusResponse.", zh: "202 或 200，带 MyRegistrationStatusResponse。" },
            failure: { en: "Exceptions propagate to GroupEventExceptionHandler (409/404/503/400).", zh: "异常传播到 GroupEventExceptionHandler（409/404/503/400）。" },
          },
        },
        { ref: "m03.controller-validate", note: { en: "Blank subject → `ResponseStatusException(401)`. The subject is never read from the request.", zh: "subject 为空 → `ResponseStatusException(401)`。subject 从不从请求中读取。" } },
        {
          ref: "m03.service-join",
          note: { en: "The heart of the contract: guards, timing, outcome metric, then the exhaustive switch. Note the DUPLICATE branch: it answers with the **current** state (PostgreSQL row if present) so a retry is idempotent, and it never releases or takes a seat.", zh: "契约的核心：校验、计时、结果指标，然后是穷尽 switch。注意 DUPLICATE 分支：它返回**当前**状态（若有 PostgreSQL 记录则用之），所以重试是幂等的，而且从不释放或占用座位。" },
          highlight: [117, 118, 126, 133, 134, 135, 136, 137, 138, 140, 142],
          io: {
            input: { en: "eventId, participantSubject.", zh: "eventId、participantSubject。" },
            output: { en: "MyRegistrationStatusResponse (QUEUED or the current active state).", zh: "MyRegistrationStatusResponse（QUEUED 或当前有效状态）。" },
            sideEffects: { en: "Redis admission (via admit); timer `groupevent.admission`; counter `groupevent.admission{outcome}`.", zh: "Redis 准入（通过 admit）；计时器 `groupevent.admission`；计数器 `groupevent.admission{outcome}`。" },
            transaction: { en: "None. Repository reads only (auto-commit read).", zh: "无。只有仓库读取（自动提交的读）。" },
            failure: { en: "EventRegistrationException (409), EventNotFoundException (404), SeatCounterNotReadyException (503 NOT_EXECUTED), RedisAdmissionUnavailableException (503 UNKNOWN).", zh: "EventRegistrationException（409）、EventNotFoundException（404）、SeatCounterNotReadyException（503 NOT_EXECUTED）、RedisAdmissionUnavailableException（503 UNKNOWN）。" },
          },
        },
        {
          ref: "m03.service-admit",
          note: { en: "Lazy meta repair (derived from PostgreSQL, so safe) and the narrow multi-catch. The comment is the whole reason for `outcome: UNKNOWN`.", zh: "延迟修复元数据（来源于 PostgreSQL，所以安全）和精确的多重捕获。注释正是 `outcome: UNKNOWN` 的全部理由。" },
          highlight: [154, 155, 156, 157, 158, 161, 162, 164],
        },
        { ref: "m03.seatstore-admit", note: { en: "Keys and args in, integer out. Spring's `redis.execute(script, keys, args…)` uses EVALSHA with an EVAL fallback. A null or unknown result fails loudly rather than being guessed.", zh: "传入 Key 和参数，返回整数。Spring 的 `redis.execute(script, keys, args…)` 使用 EVALSHA，并回退到 EVAL。null 或未知结果会直接报错，而不是猜测。" } },
        { ref: "m03.admit-lua", note: { en: "For orientation only (Module 05 explains it): duplicate first, then meta/status/window, then counter, and only then DECR + SADD + XADD.", zh: "仅用于定位（模块 05 详细讲解）：先查重复，再查元数据/状态/窗口，再查计数器，最后才 DECR + SADD + XADD。" } },
        { ref: "m03.handler-503-409", note: { en: "Where the exceptions become HTTP: 503 with `outcome` and `Retry-After: 2`; 409 with `code` = the business reason.", zh: "异常在这里变成 HTTP：503 带 `outcome` 和 `Retry-After: 2`；409 带 `code` = 业务原因。" } },
        { ref: "m01.status-response", note: { en: "The response type and its factories; `reason` appears only for FAILED.", zh: "响应类型及其工厂方法；`reason` 只在 FAILED 时出现。" } },
        {
          ref: "m03.fulfill",
          note: { en: "What happens after the 202, on a scheduler thread: idempotency pre-check (ALREADY_ACTIVE), admission check (NOT_ADMITTED), then one transaction: insert PENDING, conditional seat claim, confirm (+ outbox). A unique-index race is caught as `DataIntegrityViolationException` and resolved by re-reading. A refusal is re-derived into the precise reason.", zh: "202 之后在调度线程上发生的事：幂等预检查（ALREADY_ACTIVE）、准入检查（NOT_ADMITTED），然后一个事务：插入 PENDING、条件占座、确认（+ outbox）。唯一索引竞争被捕获为 `DataIntegrityViolationException`，通过重新读取解决。拒绝时会重新推导出精确原因。" },
          io: {
            transaction: { en: "One TransactionTemplate: saveAndFlush(PENDING) + tryReserveSeat + confirm; setRollbackOnly when 0 rows.", zh: "一个 TransactionTemplate：saveAndFlush(PENDING) + tryReserveSeat + confirm；0 行时 setRollbackOnly。" },
            failure: { en: "EventRegistrationException(reason) → the consumer records FAILED and compensates the Redis seat (Module 07).", zh: "EventRegistrationException(reason) → 消费者记录 FAILED 并补偿 Redis 座位（模块 07）。" },
          },
        },
        { ref: "m01.status-read", note: { en: "The truth the client polls: PostgreSQL active row → Redis admitted (QUEUED) → latest FAILED → NOT_REGISTERED. A confirmed user is answered without touching Redis.", zh: "客户端轮询的真相：PostgreSQL 有效记录 → Redis 已准入（QUEUED）→ 最新 FAILED → NOT_REGISTERED。已确认用户无需访问 Redis 就能得到答复。" } },
      ],
      testWalkthroughIds: [
        "wt.m03.first-join-202",
        "wt.m03.unknown-outcome",
        "GroupEventControllerTests#joiningAFullEventReturnsConflict",
        "GroupEventControllerTests#duplicateWithoutVisibleRegistrationReturnsQueuedWithoutCreatingRegistration",
        "GroupEventRegistrationFailureControllerTests#statusReportsFailedWithReasonAfterAPermanentRejectionAndAllowsAnotherAttempt",
        "GroupEventControllerTests#missingCounterForExistingEventReturnsUnavailable",
      ],
      tradeoffs: [
        {
          option: { en: "202 QUEUED + status polling (chosen)", zh: "202 QUEUED + 状态轮询（本项目选择）" },
          pros: { en: "Fast, honest, decouples admission from the database; retries are idempotent.", zh: "快速、诚实，把准入与数据库解耦；重试幂等。" },
          cons: { en: "Clients must poll and handle QUEUED/UNKNOWN; more states to explain and test.", zh: "客户端必须轮询并处理 QUEUED/UNKNOWN；要解释和测试的状态更多。" },
        },
        {
          option: { en: "Synchronous 201/200 \"registered\" (stage 1 style)", zh: "同步返回 201/200“已报名”（阶段 1 风格）" },
          pros: { en: "One response is the final answer; simpler client.", zh: "一个响应就是最终答案；客户端更简单。" },
          cons: { en: "Every join holds a DB connection and a hot-row lock during the burst.", zh: "突发期间每个报名都占用数据库连接和热点行锁。" },
        },
        {
          option: { en: "Return 500 for any infrastructure problem", zh: "任何基础设施问题都返回 500" },
          pros: { en: "Nothing to design.", zh: "无需设计。" },
          cons: { en: "Hides whether the admission may have run; the client cannot recover correctly.", zh: "隐藏了准入是否可能已执行；客户端无法正确恢复。" },
        },
      ],
      failureScenarios: [
        { stage: { en: "Token expired", zh: "令牌过期" }, whatHappens: { en: "The resource server rejects it in the filter chain: 401, controller never runs, nothing admitted.", zh: "资源服务器在过滤链中拒绝它：401，Controller 不会运行，没有任何准入。" }, recovery: { en: "The frontend renews the token (keycloak-js) and the user retries.", zh: "前端续期令牌（keycloak-js），用户重试。" } },
        { stage: { en: "Unknown event id (valid UUID)", zh: "未知活动 id（合法 UUID）" }, whatHappens: { en: "No meta in Redis → META_MISSING → `findById` empty → 404 `EVENT_NOT_FOUND`; no keys are created for it.", zh: "Redis 中没有元数据 → META_MISSING → `findById` 为空 → 404 `EVENT_NOT_FOUND`；不会为它创建任何 Key。" }, recovery: { en: "None needed.", zh: "无需恢复。" } },
        { stage: { en: "Redis timeout after the script ran", zh: "脚本执行后 Redis 超时" }, whatHappens: { en: "503 `REDIS_ADMISSION_UNAVAILABLE`, `outcome: UNKNOWN`, `Retry-After: 2`, although the user is admitted.", zh: "503 `REDIS_ADMISSION_UNAVAILABLE`、`outcome: UNKNOWN`、`Retry-After: 2`，尽管用户其实已准入。" }, recovery: { en: "Status read shows QUEUED then CONFIRMED; a blind retry returns DUPLICATE → 202, never a second seat (tested).", zh: "状态读取显示 QUEUED，然后 CONFIRMED；盲目重试返回 DUPLICATE → 202，绝不会占第二个座位（已测试）。" } },
        { stage: { en: "Seat counter key lost (Redis data loss)", zh: "座位计数器 Key 丢失（Redis 数据丢失）" }, whatHappens: { en: "Script returns NOT_READY without writing; event exists → 503 `SEAT_COUNTER_NOT_READY`, `outcome: NOT_EXECUTED`.", zh: "脚本返回 NOT_READY 且不写入；活动存在 → 503 `SEAT_COUNTER_NOT_READY`、`outcome: NOT_EXECUTED`。" }, recovery: { en: "Operator restores the counter from PostgreSQL; the code never invents one (decision D8).", zh: "运维从 PostgreSQL 恢复计数器；代码从不凭空创建（决策 D8）。" } },
        { stage: { en: "Admitted, but PostgreSQL refuses later", zh: "已准入，但之后 PostgreSQL 拒绝" }, whatHappens: { en: "The 202 was honest (queued). The consumer records `FAILED(FULL)` and returns the Redis seat.", zh: "202 是诚实的（排队中）。消费者记录 `FAILED(FULL)` 并归还 Redis 座位。" }, recovery: { en: "Status shows FAILED with reason; the user may try again.", zh: "状态显示带原因的 FAILED；用户可以再试。" } },
      ],
      recall: [
        { prompt: { en: "List the layers a join passes through, in order, and the first point where a 401 can happen.", zh: "按顺序列出报名经过的各层，以及最早可能返回 401 的地方。" }, answer: { en: "Edge → security filter chain (401 here) → MVC binding (400 for a bad UUID) → controller validate(jwt) (401 for blank sub) → EventRegistrationService.join → admit → GroupEventSeatStore.admit → Lua → back through the switch → controller status mapping or exception handler.", zh: "edge → 安全过滤链（在这里 401）→ MVC 绑定（错误 UUID 返回 400）→ Controller validate(jwt)（sub 为空返回 401）→ EventRegistrationService.join → admit → GroupEventSeatStore.admit → Lua → 返回经过 switch → Controller 状态映射或异常处理器。" } },
        { prompt: { en: "Map each AdmissionResult to its HTTP response.", zh: "把每个 AdmissionResult 映射到 HTTP 响应。" }, answer: { en: "ADMITTED → 202 QUEUED; DUPLICATE → 200 with active registration or 202 QUEUED; FULL/NOT_OPEN/CLOSED/CANCELLED → 409 code=reason; NOT_READY → 404 or 503 SEAT_COUNTER_NOT_READY; META_MISSING (after reload) → 503.", zh: "ADMITTED → 202 QUEUED；DUPLICATE → 200 带有效报名或 202 QUEUED；FULL/NOT_OPEN/CLOSED/CANCELLED → 409 code=reason；NOT_READY → 404 或 503 SEAT_COUNTER_NOT_READY；META_MISSING（重载后）→ 503。" } },
        { prompt: { en: "Where is the database transaction for a registration?", zh: "报名的数据库事务在哪里？" }, answer: { en: "Not in the join request. It is in RegistrationFulfillmentService.fulfill on the consumer side: insert PENDING, tryReserveSeat, confirm, commit (or rollback + FAILED).", zh: "不在报名请求中。它在消费者一侧的 RegistrationFulfillmentService.fulfill 中：插入 PENDING、tryReserveSeat、确认、提交（或回滚 + FAILED）。" } },
        { prompt: { en: "Why does a Redis timeout produce outcome UNKNOWN but a missing counter produce NOT_EXECUTED?", zh: "为什么 Redis 超时产生 outcome UNKNOWN，而计数器缺失产生 NOT_EXECUTED？" }, answer: { en: "A timeout may happen after the script executed; a NOT_READY answer is a script result that guarantees no write happened.", zh: "超时可能发生在脚本执行之后；NOT_READY 是脚本的返回结果，保证没有发生任何写入。" } },
      ],
      quizIds: ["q.m03.join-status-predict", "q.m03.txboundary-join", "q.m03.unknown-recovery", "q.m03.trace-order", "q.m03.queued-complete"],
      interviewIds: ["q.m03.trace-interview"],
      spoken: {
        s30: "A join is a POST with a bearer token and no body. Spring Security verifies the JWT, the controller takes the user from the token's subject, and the service runs an atomic Redis Lua admission. Admitted returns 202 Queued; a duplicate returns the current state; full, closed, not-open or cancelled return 409 with a reason; and a Redis timeout returns 503 with outcome unknown. A consumer writes the registration to PostgreSQL later.",
        s60: "The browser posts to /api/group-events/{id}/registrations with a bearer token. The resource server verifies the signature, issuer and expiry — no token means 401 before any controller code. The controller reads the subject from the JWT, never from the request, and calls the registration service. The service runs the Lua admission through the seat store, which returns one of eight results, and an exhaustive switch maps them: admitted is 202 Queued, duplicate looks up the existing registration and returns 200 Confirmed or 202, business rejections become 409 with codes like FULL, and a missing counter is 503 with outcome NOT_EXECUTED. If Redis times out, we can't know whether the script ran, so it's 503 with outcome UNKNOWN and Retry-After. There's no database transaction in the request; the consumer confirms in one transaction later, and the client polls the status endpoint.",
        s120: "Let me trace it layer by layer. The browser calls its own origin; the Vite proxy or the nginx edge forwards /api/group-events to activity-service without authenticating. Spring Security's bearer filter extracts the token and the JWT decoder checks the signature against Keycloak's JWKS, the issuer and expiry; our converter maps realm roles to ROLE authorities. This path matches no public or admin rule, so it just needs to be authenticated — otherwise 401 and the controller never runs. MVC binds the event id as a UUID — a malformed one is a plain 400 — and injects the JWT. The controller's only identity source is jwt.getSubject. It calls EventRegistrationService.join, which times the admission and calls GroupEventSeatStore.admit: four keys — seats, admitted set, the shared stream and the event meta — and three arguments including 'now' from the application clock, into one Lua script. The script returns zero to seven. If the meta is missing we reload it from PostgreSQL once and retry, and an unknown event is 404. Then an exhaustive switch: admitted is 202 Queued; duplicate checks PostgreSQL for an active row, so a retry after confirmation gets 200 Confirmed; full, not open, closed and cancelled become a 409 problem detail with the reason as the code; a missing counter is 503 with outcome NOT_EXECUTED. We catch only connection failures and timeouts from Redis and return 503 with outcome UNKNOWN and Retry-After two, because a timeout doesn't prove the script didn't run. Notice there's no database transaction in this request. The durable write is the consumer's single transaction: insert pending, conditional seat update, confirm — or roll back and record FAILED with a reason and give the Redis seat back. The client polls the status endpoint, which reads PostgreSQL first, then Redis.",
      },
      summary: {
        keyPoints: [
          { en: "Filters authenticate (401) before MVC; identity only from `sub`.", zh: "过滤器在 MVC 之前认证（401）；身份只来自 `sub`。" },
          { en: "Service: admit (Redis Lua) → exhaustive switch → 202 / 200 / 409 / 404 / 503.", zh: "Service：admit（Redis Lua）→ 穷尽 switch → 202 / 200 / 409 / 404 / 503。" },
          { en: "Only Redis connection failures and timeouts → 503 outcome UNKNOWN + Retry-After.", zh: "只有 Redis 断连和超时 → 503 outcome UNKNOWN + Retry-After。" },
          { en: "No DB transaction in the join; fulfill commits PENDING→CONFIRMED in one transaction later.", zh: "报名中没有数据库事务；fulfill 稍后在一个事务中提交 PENDING→CONFIRMED。" },
          { en: "States: NOT_REGISTERED → QUEUED → CONFIRMED | FAILED(reason); CONFIRMED → CANCELLED.", zh: "状态：NOT_REGISTERED → QUEUED → CONFIRMED | FAILED(reason)；CONFIRMED → CANCELLED。" },
        ],
        misconceptions: [
          { en: "\"202 means the registration row exists.\" — No row exists until the consumer commits.", zh: "“202 表示报名行已存在。”——在消费者提交之前没有任何行。" },
          { en: "\"A duplicate join is rejected with 409.\" — It returns the current state (200 or 202).", zh: "“重复报名会被 409 拒绝。”——它返回当前状态（200 或 202）。" },
          { en: "\"503 means nothing happened.\" — Read `outcome`; UNKNOWN means it may have.", zh: "“503 表示什么都没发生。”——看 `outcome`；UNKNOWN 表示可能已发生。" },
        ],
      },
      glossary: ["g.m03-idempotent-retry", "g.m03-problem-detail", "g.m00-admission"],
      playgrounds: ["b-redis-lua", "l-end-to-end"],
      experiments: ["S02", "S03", "S07"],
    },

    // ------------------------------------------------------------------ m03-gateway-routing
    {
      id: "m03-gateway-routing",
      moduleId: "m03",
      order: 50,
      title: { en: "API gateway reality: Vite proxy, nginx edge and a config-only HTTPRoute", zh: "API 网关的真实情况：Vite 代理、nginx edge 与仅配置的 HTTPRoute" },
      depth: "concept",
      estMinutes: 25,
      prereqs: ["m03-security-keycloak-jwt"],
      goals: ["capstone", "intermediate", "l4", "l5"],
      businessProblem: {
        en: "The browser loads the app from one address and calls seven services. If each service had its own origin, every one would need CORS, tokens would be sent cross-origin, and the frontend would hard-code ports. Someone must route `/api/group-events` to activity-service and `/api/plans` to plan-service. In interviews people expect you to say \"an API gateway\" — but what does *this* repository actually do?",
        zh: "浏览器从一个地址加载应用，却要调用七个服务。如果每个服务都有自己的源，每个都需要 CORS，令牌会跨源发送，前端还要硬编码端口。必须有东西把 `/api/group-events` 路由到 activity-service、把 `/api/plans` 路由到 plan-service。面试时大家期望你说“API 网关”——但*这个*仓库实际是怎么做的？",
      },
      prerequisiteKnowledge: { en: "*Spring Security with Keycloak JWTs* (each service validates its own tokens).", zh: "《Spring Security 与 Keycloak JWT》（每个服务自己验证令牌）。" },
      solution: {
        en: "**`api-gateway` is an empty shell.** The module contains `ApiGatewayApplication` (a bare `@SpringBootApplication`) and `server.port: 8080` — no routes, no security, no CORS. Nothing uses it. Say this plainly.\n\n**What actually routes traffic — one rule set, three implementations (same path prefixes everywhere):**\n\n| Environment | Implementation | Status |\n|---|---|---|\n| Development | Vite dev server proxy in `Project/Frontend/vite.config.ts` (`/api/group-events` → `http://localhost:8084`, …) | verified daily |\n| Local Demo (Docker) | nginx `edge` container, `deploy/local-demo/edge/nginx.conf`, \"the role an Ingress plays in a cluster\"; unknown `/api/` → 404; `/` → frontend | verified (demo, lab) |\n| Kubernetes (kind) | Gateway API `Gateway outdoor-gateway` + `HTTPRoute activity-route` (`/activity`, `/api/group-events` → activity-service:8084) in `Project/k8s`, Helm template in `Project/helm` | **config-only**: routes activity-service only; not run on a real cluster |\n\n**Why same-origin?** The browser and every API share one origin, so **no CORS** is needed for Group Events (decision D16). The only CORS setting in the repo is trail-service's dev origin.\n\n**What the edge does NOT do:** it does not authenticate (every service is its own OAuth2 resource server), it never routes `/actuator/**`, and it has **no rate limiting** — listed as follow-up task 26.3 in the cache design (a random-UUID flood on the public read API is bounded only by the per-JVM bulkhead).\n\n**nginx detail worth explaining:** `resolver 127.0.0.11` plus `set $upstream …; proxy_pass http://$upstream;` makes nginx resolve service names per request, so the edge starts before the services and answers 502 for one that is down instead of refusing to start.\n\n**What a real gateway would add (future, not built):** central rate limiting, request IDs, TLS termination, auth offloading or token relay, canary routing. Treat these as recommendations, not features.",
        zh: "**`api-gateway` 是空壳。** 这个模块只有 `ApiGatewayApplication`（一个空的 `@SpringBootApplication`）和 `server.port: 8080`——没有路由、没有安全配置、没有 CORS。没有任何东西使用它。要直接说清楚。\n\n**真正负责路由的——一套规则、三种实现（各处路径前缀相同）：**\n\n| 环境 | 实现 | 状态 |\n|---|---|---|\n| 开发 | `Project/Frontend/vite.config.ts` 中的 Vite 开发服务器代理（`/api/group-events` → `http://localhost:8084`……） | 日常验证 |\n| Local Demo（Docker） | nginx `edge` 容器，`deploy/local-demo/edge/nginx.conf`，“扮演集群中 Ingress 的角色”；未知 `/api/` → 404；`/` → 前端 | 已验证（演示、实验室） |\n| Kubernetes（kind） | `Project/k8s` 中的 Gateway API `Gateway outdoor-gateway` + `HTTPRoute activity-route`（`/activity`、`/api/group-events` → activity-service:8084），`Project/helm` 中的 Helm 模板 | **仅配置**：只路由 activity-service；未在真实集群运行 |\n\n**为什么同源？** 浏览器和所有 API 共享一个源，所以 Group Events **不需要 CORS**（决策 D16）。仓库里唯一的 CORS 配置是 trail-service 的开发源。\n\n**edge 不做的事：**它不做认证（每个服务都是自己的 OAuth2 资源服务器），从不路由 `/actuator/**`，并且**没有限流**——这在缓存设计中被列为后续任务 26.3（对公开读取 API 的随机 UUID 洪水攻击只被每个 JVM 的舱壁限制）。\n\n**值得解释的 nginx 细节：**`resolver 127.0.0.11` 加上 `set $upstream …; proxy_pass http://$upstream;` 让 nginx 在每个请求时解析服务名，所以 edge 可以先于服务启动，对宕机的服务返回 502，而不是拒绝启动。\n\n**真正的网关会增加什么（未来，未构建）：**集中限流、请求 ID、TLS 终止、认证卸载或令牌转发、金丝雀路由。把这些当作建议，而不是已有功能。",
      },
      sourceRefs: [
        { ref: "m03.gateway-app", note: { en: "The entire gateway: a main method. No routes.", zh: "整个网关：一个 main 方法。没有路由。" } },
        { ref: "m03.vite-proxy", note: { en: "The development router: one entry per path prefix, each to a localhost port. This is the only browser path in development.", zh: "开发环境路由：每个路径前缀一个条目，各自指向一个 localhost 端口。这是开发中浏览器的唯一路径。" } },
        { ref: "m03.edge-nginx-header", note: { en: "The design intent in the comment: same prefixes as the Vite proxy, nothing else reachable from the browser, and dynamic resolution so the edge survives a missing service.", zh: "注释中的设计意图：与 Vite 代理前缀相同，浏览器无法访问其他任何东西，动态解析让 edge 在服务缺失时仍能运行。" } },
        { ref: "m03.edge-nginx-routes", note: { en: "Group Events route and the catch-all `location /api/ { return 404; }` that keeps unknown API paths from reaching anything.", zh: "Group Events 路由，以及兜底的 `location /api/ { return 404; }`，让未知 API 路径到达不了任何服务。" } },
        { ref: "m03.k8s-route", note: { en: "Gateway API HTTPRoute for activity-service only. It exists in the repo; it has not been run on a real cluster.", zh: "只针对 activity-service 的 Gateway API HTTPRoute。它存在于仓库中，但未在真实集群上运行过。" } },
      ],
      recall: [
        { prompt: { en: "What routes browser traffic in development and in the Local Demo?", zh: "开发环境和 Local Demo 中由什么路由浏览器流量？" }, answer: { en: "The Vite dev proxy (vite.config.ts) and the nginx edge container (deploy/local-demo/edge/nginx.conf). The api-gateway module is unused.", zh: "Vite 开发代理（vite.config.ts）和 nginx edge 容器（deploy/local-demo/edge/nginx.conf）。api-gateway 模块未被使用。" } },
        { prompt: { en: "Why is no CORS configured for Group Events?", zh: "为什么没有为 Group Events 配置 CORS？" }, answer: { en: "Because the SPA and the APIs are served from one origin through the proxy/edge.", zh: "因为 SPA 和 API 通过代理/edge 由同一个源提供。" } },
      ],
      quizIds: ["q.m03.gateway-truefalse", "q.m03.edge-auth"],
      summary: {
        keyPoints: [
          { en: "api-gateway: empty shell. Routing: Vite proxy (dev), nginx edge (demo), HTTPRoute (k8s, config-only).", zh: "api-gateway：空壳。路由：Vite 代理（开发）、nginx edge（演示）、HTTPRoute（k8s，仅配置）。" },
          { en: "Same origin → no CORS; the edge does not authenticate or rate-limit.", zh: "同源 → 无 CORS；edge 不做认证也不限流。" },
        ],
        misconceptions: [
          { en: "\"We use Spring Cloud Gateway.\" — There is no gateway logic in the repo.", zh: "“我们用了 Spring Cloud Gateway。”——仓库中没有任何网关逻辑。" },
        ],
      },
      glossary: ["g.m03-edge-proxy"],
    },
  ],

  // ==================================================================== walkthroughs
  walkthroughs: [
    {
      id: "wt.m03.first-join-202",
      testId: "GroupEventControllerTests#firstJoinReturnsAcceptedThenConsumerConfirmsRegistration",
      kind: "integration",
      guarantee: { en: "Over real HTTP semantics (MockMvc + the real security chain), a first join returns `202` with `status: QUEUED` and `registration: null`, creates no database row, leaks no participant subject, and one consumer poll then creates the registration.", zh: "在真实的 HTTP 语义下（MockMvc + 真实安全链），第一次报名返回 `202`、`status: QUEUED`、`registration: null`，不创建数据库行，不泄漏参与者 subject；随后一次消费者轮询创建报名记录。" },
      withoutImplementation: { en: "A synchronous implementation would return 200/201 and already have a row; an implementation that returned \"registered\" on admission would break the honesty contract; a DTO with a subject field would fail `participantSubject` doesNotExist.", zh: "同步实现会返回 200/201 并且已经有一行；在准入时就返回“已报名”的实现会破坏诚实契约；带 subject 字段的 DTO 会让 `participantSubject` doesNotExist 断言失败。" },
      whyNecessary: { en: "It pins the public contract of the most important endpoint: status code, body shape, and the asynchronous boundary.", zh: "它固定了最重要接口的公开契约：状态码、响应体结构和异步边界。" },
      realDeps: { en: "Full Spring Boot context, real SecurityFilterChain, MockMvc, real PostgreSQL and Redis containers, real Lua script, real consumer.", zh: "完整的 Spring Boot 上下文、真实的 SecurityFilterChain、MockMvc、真实的 PostgreSQL 和 Redis 容器、真实的 Lua 脚本、真实的消费者。" },
      mockedDeps: { en: "`TrailCatalogClient` (returns true) and `JwtDecoder` (unused here: `jwt()` post-processors install an authenticated JWT directly). The scheduled poller is disabled.", zh: "`TrailCatalogClient`（返回 true）和 `JwtDecoder`（这里不使用：`jwt()` 后处理器直接放入已认证的 JWT）。调度 poller 被禁用。" },
      dataSetup: { en: "Repositories and stream cleared; an admin (`admin(\"organizer-a\")`, authority ROLE_event-admin) creates an event through `POST /api/group-events` with capacity 12 and an open registration window.", zh: "清空仓库和 Stream；管理员（`admin(\"organizer-a\")`，权限 ROLE_event-admin）通过 `POST /api/group-events` 创建容量 12、报名窗口开放的活动。" },
      operation: { en: "`POST /api/group-events/{id}/registrations` as subject `user-a`, then `RegistrationStreamTestSupport.pollOnce(consumer)`.", zh: "以 subject `user-a` 调用 `POST /api/group-events/{id}/registrations`，然后执行 `RegistrationStreamTestSupport.pollOnce(consumer)`。" },
      assertions: { en: "Status 202; `$.status` = QUEUED; `$.registration` null; `$.participantSubject` absent; 0 rows before the poll; 1 row after.", zh: "状态 202；`$.status` = QUEUED；`$.registration` 为 null；没有 `$.participantSubject`；轮询前 0 行；轮询后 1 行。" },
      whyAssertionsProve: { en: "Row count 0 then 1 proves the write moved to the consumer; the body assertions pin the contract the frontend relies on.", zh: "行数从 0 到 1 证明写入转移到了消费者；响应体断言固定了前端依赖的契约。" },
      wouldFailIf: { en: "The controller mapped QUEUED to 200, the service wrote PostgreSQL synchronously, or the consumer did not process the stream entry.", zh: "Controller 把 QUEUED 映射为 200、Service 同步写 PostgreSQL，或消费者没有处理 Stream 消息。" },
      doesNotProve: { en: "Real JWT verification (the token is injected), concurrency, the 503 paths, or the scheduled poller (driven by hand).", zh: "不能证明真实的 JWT 验证（令牌是注入的）、并发、503 路径，或调度 poller（手动驱动）。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventControllerTests#firstJoinReturnsAcceptedThenConsumerConfirmsRegistration",
      interviewAngle: { en: "\"How do you test an asynchronous API?\" — Assert the immediate contract (202, no row), then drive the consumer deterministically and assert the durable effect.", zh: "“你如何测试异步 API？”——先断言即时契约（202、没有行），再确定性地驱动消费者并断言持久效果。" },
      steps: [
        { label: { en: "Create event as admin", zh: "以管理员身份创建活动" }, detail: { en: "201 Created; Redis meta and counter written by GroupEventService.create.", zh: "201 Created；GroupEventService.create 写入 Redis 元数据和计数器。" }, expectedState: { en: "seats = 12", zh: "seats = 12" } },
        { label: { en: "Join as user-a", zh: "以 user-a 报名" }, detail: { en: "Filter chain authenticates; controller → service → Lua returns 0.", zh: "过滤链认证；Controller → Service → Lua 返回 0。" }, expectedState: { en: "202 QUEUED, seats = 11, 0 rows", zh: "202 QUEUED，seats = 11，0 行" } },
        { label: { en: "Drain the stream", zh: "消费 Stream" }, detail: { en: "pollOnce → fulfill → insert PENDING, tryReserveSeat, confirm, commit, XACK.", zh: "pollOnce → fulfill → 插入 PENDING、tryReserveSeat、确认、提交、XACK。" }, expectedState: { en: "1 CONFIRMED row", zh: "1 行 CONFIRMED" } },
      ],
      predict: { question: { en: "Right after the 202, how many rows are in event_registrations?", zh: "刚收到 202 时，event_registrations 中有几行？" }, answer: { en: "Zero — the row is written only when the consumer runs.", zh: "零行——只有消费者运行时才写入。" } },
      productionRefs: ["m00.controller-join", "m03.service-join", "m03.fulfill"],
      prereqLessons: ["m03-trace-registration-request"],
    },
    {
      id: "wt.m03.unknown-outcome",
      testId: "GroupEventAmbiguousAdmissionTests#commandExecutedButClientTimedOutIsQueuedThenConfirmed",
      kind: "fault-injection",
      guarantee: { en: "When the admission script runs in Redis but the client side then times out, the API answers 503 (outcome UNKNOWN), and the status endpoint tells the truth: QUEUED, then CONFIRMED after the consumer runs.", zh: "当准入脚本已在 Redis 中执行、但客户端随后超时时，API 返回 503（outcome UNKNOWN），而状态接口讲出真相：QUEUED，消费者运行后变为 CONFIRMED。" },
      withoutImplementation: { en: "If the service treated the timeout as failure, it might tell the user \"not registered\" while a seat is held; if it guessed success, it could report a registration that later fails.", zh: "如果服务把超时当作失败，可能在座位已被占用时告诉用户“未报名”；如果猜测成功，可能报告一个后来失败的报名。" },
      whyNecessary: { en: "This exact window — command executed, response lost — cannot be produced reliably with a real network; a spy reproduces it deterministically.", zh: "这个精确的窗口——命令已执行、响应丢失——无法用真实网络可靠地制造；Spy 可以确定性地重现。" },
      realDeps: { en: "Full context with real Redis and PostgreSQL; the real `GroupEventSeatStore.admit` runs (via `callRealMethod`).", zh: "带真实 Redis 和 PostgreSQL 的完整上下文；真实的 `GroupEventSeatStore.admit` 会执行（通过 `callRealMethod`）。" },
      mockedDeps: { en: "`GroupEventSeatStore` is a `@MockitoSpyBean`: for the first call, `doAnswer` runs the real method and then throws `QueryTimeoutException`; later calls are real.", zh: "`GroupEventSeatStore` 是 `@MockitoSpyBean`：第一次调用时，`doAnswer` 先执行真实方法再抛出 `QueryTimeoutException`；之后的调用都是真实的。" },
      dataSetup: { en: "An event with 12 seats created through GroupEventService.", zh: "通过 GroupEventService 创建一个 12 座的活动。" },
      operation: { en: "Join (gets 503), read status, poll the consumer once, read status again.", zh: "报名（得到 503）、读取状态、执行一次消费者轮询、再次读取状态。" },
      assertions: { en: "Join: 503. Status: 200 QUEUED and remaining seats 11 (the script did run). After pollOnce: CONFIRMED with a registration id.", zh: "报名：503。状态：200 QUEUED，剩余座位 11（脚本确实执行了）。pollOnce 后：CONFIRMED 并带有报名 id。" },
      whyAssertionsProve: { en: "Seats = 11 proves the side effect happened despite the error response; the status sequence proves recovery needs no special repair path.", zh: "seats = 11 证明尽管返回错误，副作用已经发生；状态序列证明恢复不需要特殊的修复路径。" },
      wouldFailIf: { en: "The service caught the timeout and returned NOT_REGISTERED, released the seat on error, or the status endpoint ignored Redis admissions.", zh: "Service 捕获超时后返回 NOT_REGISTERED、出错时释放座位，或状态接口忽略 Redis 中的准入。" },
      doesNotProve: { en: "Real network timeouts (a sibling test, `realRedisPauseShowsTheTimedOutAdmissionStillExecutes`, pauses a real Redis container), or the frontend's recovery behaviour.", zh: "不能证明真实网络超时（兄弟测试 `realRedisPauseShowsTheTimedOutAdmissionStillExecutes` 会暂停真实的 Redis 容器），也不能证明前端的恢复行为。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAmbiguousAdmissionTests",
      interviewAngle: { en: "\"What if the request times out after the work was done?\" — Explain outcome UNKNOWN, the status endpoint as truth, and idempotent retries; show this test as evidence.", zh: "“如果工作完成后请求超时怎么办？”——解释 outcome UNKNOWN、状态接口作为真相、幂等重试；用这个测试作为证据。" },
      steps: [
        { label: { en: "Inject the window", zh: "注入窗口" }, detail: { en: "`executeThenTimeOut`: real admit, then throw QueryTimeoutException.", zh: "`executeThenTimeOut`：先执行真实 admit，再抛 QueryTimeoutException。" } },
        { label: { en: "Join", zh: "报名" }, detail: { en: "Service catches the timeout → RedisAdmissionUnavailableException → 503.", zh: "Service 捕获超时 → RedisAdmissionUnavailableException → 503。" }, expectedState: { en: "Admitted in Redis, client saw 503", zh: "Redis 中已准入，客户端看到 503" } },
        { label: { en: "Status", zh: "状态" }, detail: { en: "No row; Redis isAdmitted → QUEUED.", zh: "没有行；Redis isAdmitted → QUEUED。" } },
        { label: { en: "Fulfil", zh: "履约" }, detail: { en: "pollOnce confirms; status → CONFIRMED.", zh: "pollOnce 确认；状态 → CONFIRMED。" } },
      ],
      predict: { question: { en: "After the 503, what does GET …/registrations/me return?", zh: "收到 503 后，GET …/registrations/me 返回什么？" }, answer: { en: "200 with status QUEUED, because Redis holds the admission.", zh: "200，状态为 QUEUED，因为 Redis 中有准入记录。" } },
      productionRefs: ["m03.service-admit", "m01.redis-unavailable-ex", "m01.status-read"],
      prereqLessons: ["m03-trace-registration-request"],
    },
    {
      id: "wt.m03.public-read-uuid",
      testId: "GroupEventPublicReadSecurityTests#thePublicRuleOnlyMatchesAUuid",
      kind: "security",
      guarantee: { en: "Anonymous access is limited to one-segment UUID paths: `/api/group-events/registrations`, `/api/group-events/not-a-uuid` and `/api/group-events/{uuid}/x` all return 401.", zh: "匿名访问只限于单段 UUID 路径：`/api/group-events/registrations`、`/api/group-events/not-a-uuid` 和 `/api/group-events/{uuid}/x` 都返回 401。" },
      withoutImplementation: { en: "A wildcard rule like `GET /api/group-events/**` would make `registrations/me` and every future GET public.", zh: "像 `GET /api/group-events/**` 这样的通配规则会让 `registrations/me` 以及将来的所有 GET 变成公开的。" },
      whyNecessary: { en: "It guards against a classic regression: someone \"simplifies\" the matcher and silently exposes personal data.", zh: "它防范一种经典回归：有人“简化”了匹配规则，悄悄暴露了个人数据。" },
      realDeps: { en: "The real SecurityFilterChain in a full Spring context (MockMvc), real database and Redis.", zh: "完整 Spring 上下文中的真实 SecurityFilterChain（MockMvc）、真实数据库和 Redis。" },
      mockedDeps: { en: "None relevant: requests are anonymous (no token at all).", zh: "没有相关 Mock：请求是匿名的（完全没有令牌）。" },
      dataSetup: { en: "One event created so the paths are realistic.", zh: "创建一个活动，让路径更真实。" },
      operation: { en: "Three anonymous GETs that look like event paths but are not a single UUID segment.", zh: "三个匿名 GET，看起来像活动路径，但不是单个 UUID 段。" },
      assertions: { en: "All three return 401.", zh: "三个都返回 401。" },
      whyAssertionsProve: { en: "401 (not 404 or 400) shows the request was stopped by `anyRequest().authenticated()` before reaching MVC.", zh: "返回 401（而不是 404 或 400）表明请求在到达 MVC 之前就被 `anyRequest().authenticated()` 拦截了。" },
      wouldFailIf: { en: "The detail matcher were widened to `*` or `**`, or the UUID regex removed.", zh: "详情匹配规则被放宽为 `*` 或 `**`，或删除了 UUID 正则。" },
      doesNotProve: { en: "That public responses carry no personal data (a sibling test checks that), or behaviour behind the edge.", zh: "不能证明公开响应不含个人数据（兄弟测试检查这一点），也不能证明 edge 之后的行为。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventPublicReadSecurityTests",
      interviewAngle: { en: "\"How did you make an endpoint public safely?\" — Exact method + exact path + UUID regex, default deny for everything else, and a regression test for near-miss paths.", zh: "“你如何安全地公开一个接口？”——精确的方法 + 精确的路径 + UUID 正则，其他一切默认拒绝，并为相近路径写回归测试。" },
      steps: [
        { label: { en: "Literal non-UUID", zh: "非 UUID 字面路径" }, detail: { en: "GET /api/group-events/registrations → 401.", zh: "GET /api/group-events/registrations → 401。" } },
        { label: { en: "Garbage id", zh: "无效 id" }, detail: { en: "GET /api/group-events/not-a-uuid → 401 (not Spring's 400: security runs first).", zh: "GET /api/group-events/not-a-uuid → 401（不是 Spring 的 400：安全检查先执行）。" } },
        { label: { en: "Extra segment", zh: "多余路径段" }, detail: { en: "GET /api/group-events/{uuid}/x → 401.", zh: "GET /api/group-events/{uuid}/x → 401。" } },
      ],
      predict: { question: { en: "Anonymous `GET /api/group-events/not-a-uuid`: 400 or 401?", zh: "匿名 `GET /api/group-events/not-a-uuid`：400 还是 401？" }, answer: { en: "401 — the security chain rejects it before MVC would try to convert the UUID.", zh: "401——安全链在 MVC 尝试转换 UUID 之前就拒绝了它。" } },
      productionRefs: ["m03.security-config"],
      prereqLessons: ["m03-security-keycloak-jwt"],
    },
    {
      id: "wt.m03.ordinary-user-403",
      testId: "GroupEventAdminControllerTests#createByAnOrdinaryUserIs403WithAGenericProblem",
      kind: "security",
      guarantee: { en: "A valid token without the `event-admin` realm role gets 403 with a generic `application/problem+json` body (`code: FORBIDDEN`, `status: 403`, `instance`) that does not reveal the role name, the subject, or exception text — and no event is created.", zh: "没有 `event-admin` realm role 的有效令牌得到 403，响应体是通用的 `application/problem+json`（`code: FORBIDDEN`、`status: 403`、`instance`），不透露角色名、subject 或异常文本——并且不会创建活动。" },
      withoutImplementation: { en: "Without RestAccessDeniedHandler the default 403 body could differ in shape; without the role rule any authenticated user could create events.", zh: "没有 RestAccessDeniedHandler，默认的 403 响应体结构可能不同；没有角色规则，任何已认证用户都能创建活动。" },
      whyNecessary: { en: "Unlike tests using `jwt()` post-processors, this class sends a real `Authorization: Bearer` header; the mocked `JwtDecoder` returns a built `Jwt`, so the **real** `KeycloakRealmRolesConverter` and URL rules decide.", zh: "与使用 `jwt()` 后处理器的测试不同，这个类发送真实的 `Authorization: Bearer` 头；被 Mock 的 `JwtDecoder` 返回构建好的 `Jwt`，所以由**真实的** `KeycloakRealmRolesConverter` 和 URL 规则做决定。" },
      realDeps: { en: "Real filter chain, real role converter, real access-denied handler, real database.", zh: "真实过滤链、真实角色转换器、真实拒绝访问处理器、真实数据库。" },
      mockedDeps: { en: "`JwtDecoder` (returns a Jwt with chosen claims for a random token value) — the signature check is the only thing skipped.", zh: "`JwtDecoder`（为随机令牌值返回带指定 claims 的 Jwt）——唯一跳过的是签名校验。" },
      dataSetup: { en: "`plainUser(\"user-a\")` builds a token with no `realm_access` claim.", zh: "`plainUser(\"user-a\")` 构建一个没有 `realm_access` claim 的令牌。" },
      operation: { en: "POST /api/group-events with that bearer token and a valid body.", zh: "用该 Bearer 令牌和合法请求体调用 POST /api/group-events。" },
      assertions: { en: "403, problem+json, code FORBIDDEN, status 403, instance `/api/group-events`; body contains neither \"event-admin\", \"user-a\" nor \"Exception\"; event count 0.", zh: "403、problem+json、code FORBIDDEN、status 403、instance `/api/group-events`；响应体既不含 \"event-admin\"、\"user-a\"，也不含 \"Exception\"；活动数为 0。" },
      whyAssertionsProve: { en: "Both the decision (403, nothing created) and the information hygiene of the error are checked.", zh: "同时检查了决定本身（403、没有创建任何东西）和错误信息的卫生性。" },
      wouldFailIf: { en: "The rule were `authenticated()` instead of `hasRole`, the converter granted roles from the wrong claim, or the handler echoed the exception message.", zh: "规则是 `authenticated()` 而不是 `hasRole`、转换器从错误的 claim 授予角色，或处理器回显了异常消息。" },
      doesNotProve: { en: "Keycloak's real signing and JWKS retrieval, or the realm configuration that assigns the role.", zh: "不能证明 Keycloak 真实的签名和 JWKS 获取，也不能证明分配角色的 realm 配置。" },
      run: "cd Project/Backend && mvn -pl activity-service test -Dtest=GroupEventAdminControllerTests#createByAnOrdinaryUserIs403WithAGenericProblem",
      interviewAngle: { en: "\"How do you test authorization realistically?\" — Mock only the decoder so the real converter and rules run; assert both the decision and that errors leak nothing.", zh: "“你如何真实地测试授权？”——只 Mock 解码器，让真实的转换器和规则运行；同时断言决定本身和错误不泄漏任何信息。" },
      steps: [
        { label: { en: "Build token", zh: "构建令牌" }, detail: { en: "Random value → JwtDecoder mock returns Jwt(sub=user-a, no roles).", zh: "随机值 → JwtDecoder Mock 返回 Jwt(sub=user-a，无角色)。" } },
        { label: { en: "Authenticate", zh: "认证" }, detail: { en: "Converter yields only SCOPE_* (none here), no ROLE_*.", zh: "转换器只产生 SCOPE_*（这里没有），没有 ROLE_*。" } },
        { label: { en: "Authorize", zh: "授权" }, detail: { en: "POST /api/group-events requires ROLE_event-admin → AccessDeniedException → RestAccessDeniedHandler.", zh: "POST /api/group-events 需要 ROLE_event-admin → AccessDeniedException → RestAccessDeniedHandler。" }, expectedState: { en: "403 FORBIDDEN, no event", zh: "403 FORBIDDEN，没有活动" } },
      ],
      productionRefs: ["m03.security-config", "m03.roles-converter", "m03.access-denied"],
      prereqLessons: ["m03-security-keycloak-jwt"],
    },
  ],

  // ==================================================================== questions
  questions: [
    {
      id: "q.m03.conditional-bean", category: "spring", difficulty: "intermediate", format: "single", lessonId: "m03-ioc-beans",
      prompt: { en: "The integration tests set `activity.registration.poller.enabled=false`. What is the effect?", zh: "集成测试设置了 `activity.registration.poller.enabled=false`。效果是什么？" },
      options: [
        { id: "a", text: { en: "The poller bean exists but skips its work", zh: "poller Bean 存在但跳过工作" }, correct: false, why: { en: "`@ConditionalOnProperty(havingValue = \"true\")` prevents the bean from being created at all.", zh: "`@ConditionalOnProperty(havingValue = \"true\")` 让这个 Bean 根本不会被创建。" } },
        { id: "b", text: { en: "No `GroupEventRegistrationPoller` bean is created, so nothing is scheduled; tests call `pollOnce()` by hand", zh: "不创建 `GroupEventRegistrationPoller` Bean，因此没有调度；测试手动调用 `pollOnce()`" }, correct: true, why: { en: "The consumer bean still exists; only the scheduled wrapper is absent.", zh: "消费者 Bean 仍然存在；只是没有调度包装。" } },
        { id: "c", text: { en: "The consumer cannot be injected", zh: "消费者无法被注入" }, correct: false, why: { en: "GroupEventRegistrationConsumer is an unconditional @Component.", zh: "GroupEventRegistrationConsumer 是无条件的 @Component。" } },
      ],
      hints: [{ en: "Look at the annotations on GroupEventRegistrationPoller.", zh: "看 GroupEventRegistrationPoller 上的注解。" }],
      explanation: { en: "Conditional beans make deterministic tests possible.", zh: "条件 Bean 让确定性测试成为可能。" },
      refs: ["m02.poller"],
    },
    {
      id: "q.m03.postconstruct", category: "spring", difficulty: "foundation", format: "single", lessonId: "m03-ioc-beans",
      prompt: { en: "Why does GroupEventRegistrationConsumer call `ensureGroup()` in a `@PostConstruct` method?", zh: "为什么 GroupEventRegistrationConsumer 在 `@PostConstruct` 方法中调用 `ensureGroup()`？" },
      options: [
        { id: "a", text: { en: "So the Redis consumer group exists before the first poll, after dependencies are injected", zh: "这样在依赖注入之后、第一次轮询之前，Redis 消费者组就已存在" }, correct: true, why: { en: "@PostConstruct runs once after construction and injection.", zh: "@PostConstruct 在构造和注入后运行一次。" } },
        { id: "b", text: { en: "To run it before every poll", zh: "为了在每次轮询前运行" }, correct: false, why: { en: "It runs once; NOGROUP during a poll triggers ensureGroup again.", zh: "它只运行一次；轮询时遇到 NOGROUP 会再次触发 ensureGroup。" } },
        { id: "c", text: { en: "Because constructors cannot call methods", zh: "因为构造器不能调用方法" }, correct: false, why: { en: "They can; @PostConstruct is about lifecycle timing and full initialisation.", zh: "可以调用；@PostConstruct 关乎生命周期时机和完整初始化。" } },
      ],
      hints: [{ en: "Lifecycle: construct → inject → init.", zh: "生命周期：构造 → 注入 → 初始化。" }],
      explanation: { en: "BUSYGROUP (group already exists) is tolerated, so it is safe on every start and on every instance.", zh: "BUSYGROUP（组已存在）会被容忍，所以每次启动、每个实例上都是安全的。" },
      refs: ["m03.consumer-postconstruct"],
    },
    {
      id: "q.m03.status-codes", category: "spring", difficulty: "intermediate", format: "single", lessonId: "m03-mvc-validation-errors",
      prompt: { en: "`GET /api/group-events?size=0&scope=soon` — what does the API return?", zh: "`GET /api/group-events?size=0&scope=soon`——API 返回什么？" },
      options: [
        { id: "a", text: { en: "200 with size clamped to 1 and default scope", zh: "200，size 被修正为 1，scope 用默认值" }, correct: false, why: { en: "\"Nothing is clamped or silently replaced.\"", zh: "“不做任何截断修正或悄悄替换。”" } },
        { id: "b", text: { en: "400 VALIDATION_ERROR with `errors` for both size and scope", zh: "400 VALIDATION_ERROR，`errors` 中同时包含 size 和 scope" }, correct: true, why: { en: "ReadQueries collects every invalid field before throwing.", zh: "ReadQueries 在抛出前收集所有非法字段。" } },
        { id: "c", text: { en: "400 for size only (first error wins)", zh: "只有 size 的 400（第一个错误为准）" }, correct: false, why: { en: "Test `everyInvalidParameterIsReportedTogether`.", zh: "测试 `everyInvalidParameterIsReportedTogether`。" } },
        { id: "d", text: { en: "401 because the caller is anonymous", zh: "401，因为调用方是匿名的" }, correct: false, why: { en: "The list is public; filter errors are still validation errors.", zh: "列表是公开的；过滤参数错误仍然是校验错误。" } },
      ],
      hints: [{ en: "Read ReadQueries.eventList.", zh: "读 ReadQueries.eventList。" }],
      explanation: { en: "Parameters are bound as text precisely to report all errors together.", zh: "参数以文本绑定，正是为了一次报告所有错误。" },
      refs: ["m01.read-queries-eventlist", "m03.controller-list"],
      testIds: ["GroupEventReadApiTests#everyInvalidParameterIsReportedTogether", "GroupEventPublicReadSecurityTests#anonymousListFilterErrorsAreStillValidationErrorsNotAuthenticationErrors"],
    },
    {
      id: "q.m03.problem-code-field", category: "spring", difficulty: "foundation", format: "single", lessonId: "m03-mvc-validation-errors",
      prompt: { en: "Which field of the error body should the frontend switch on?", zh: "前端应该根据错误响应体的哪个字段做分支？" },
      options: [
        { id: "a", text: { en: "`detail`", zh: "`detail`" }, correct: false, why: { en: "Human-readable text; may change.", zh: "给人看的文本；可能变化。" } },
        { id: "b", text: { en: "`code` (and `outcome` for 503 joins)", zh: "`code`（503 报名时还有 `outcome`）" }, correct: true, why: { en: "Custom ProblemDetail properties set by the handler.", zh: "由处理器设置的自定义 ProblemDetail 属性。" } },
        { id: "c", text: { en: "`title`", zh: "`title`" }, correct: false, why: { en: "Generic per status (\"Conflict\").", zh: "按状态码通用（“Conflict”）。" } },
      ],
      hints: [{ en: "`problem.setProperty(\"code\", code)`.", zh: "`problem.setProperty(\"code\", code)`。" }],
      explanation: { en: "Stable codes: VALIDATION_ERROR, EVENT_NOT_FOUND, FULL, NOT_OPEN, CLOSED, CANCELLED, REDIS_ADMISSION_UNAVAILABLE, SEAT_COUNTER_NOT_READY, EVENT_READ_UNAVAILABLE, FORBIDDEN.", zh: "稳定的 code：VALIDATION_ERROR、EVENT_NOT_FOUND、FULL、NOT_OPEN、CLOSED、CANCELLED、REDIS_ADMISSION_UNAVAILABLE、SEAT_COUNTER_NOT_READY、EVENT_READ_UNAVAILABLE、FORBIDDEN。" },
      refs: ["m03.handler-problem"],
    },
    {
      id: "q.m03.401-vs-403", category: "spring", difficulty: "foundation", format: "single", lessonId: "m03-security-keycloak-jwt",
      prompt: { en: "A signed-in user without the `event-admin` role calls `POST /api/group-events/{id}/cancel`. Response?", zh: "没有 `event-admin` 角色的登录用户调用 `POST /api/group-events/{id}/cancel`。响应是？" },
      options: [
        { id: "a", text: { en: "401", zh: "401" }, correct: false, why: { en: "The user is authenticated.", zh: "用户已认证。" } },
        { id: "b", text: { en: "403 with code FORBIDDEN", zh: "403，code FORBIDDEN" }, correct: true, why: { en: "Authenticated but not authorized → RestAccessDeniedHandler.", zh: "已认证但未授权 → RestAccessDeniedHandler。" } },
        { id: "c", text: { en: "404", zh: "404" }, correct: false, why: { en: "Authorization happens before the controller.", zh: "授权在 Controller 之前发生。" } },
        { id: "d", text: { en: "204 — cancel is idempotent", zh: "204——取消是幂等的" }, correct: false, why: { en: "Only admins reach the cancel logic.", zh: "只有管理员能到达取消逻辑。" } },
      ],
      hints: [{ en: "401 = who are you? 403 = you may not.", zh: "401 = 你是谁？403 = 你不能。" }],
      explanation: { en: "Tested by `GroupEventAdminControllerTests#cancelByAnOrdinaryUserIs403AndChangesNothing`.", zh: "由 `GroupEventAdminControllerTests#cancelByAnOrdinaryUserIs403AndChangesNothing` 测试。" },
      refs: ["m03.security-config", "m03.access-denied"],
      testIds: ["GroupEventAdminControllerTests#cancelByAnOrdinaryUserIs403AndChangesNothing"],
    },
    {
      id: "q.m03.public-uuid-predict", category: "spring", difficulty: "intermediate", format: "predict", lessonId: "m03-security-keycloak-jwt",
      prompt: { en: "Anonymous request: `GET /api/group-events/registrations/me`. What happens?", zh: "匿名请求：`GET /api/group-events/registrations/me`。会怎样？" },
      options: [
        { id: "a", text: { en: "200 with an empty page", zh: "200，返回空页" }, correct: false, why: { en: "It is a personal endpoint.", zh: "这是个人接口。" } },
        { id: "b", text: { en: "401: it does not match the UUID public rule, so anyRequest().authenticated() applies", zh: "401：它不匹配 UUID 公开规则，所以适用 anyRequest().authenticated()" }, correct: true, why: { en: "`registrations` is not a UUID.", zh: "`registrations` 不是 UUID。" } },
        { id: "c", text: { en: "400 because \"registrations\" is not a UUID", zh: "400，因为 \"registrations\" 不是 UUID" }, correct: false, why: { en: "Security runs first; and this path maps to the literal endpoint anyway.", zh: "安全检查先执行；而且这个路径本来就映射到字面接口。" } },
      ],
      hints: [{ en: "Which matcher could possibly match?", zh: "哪个匹配规则可能匹配？" }],
      explanation: { en: "Default deny keeps personal endpoints protected even when public reads exist next to them.", zh: "默认拒绝让个人接口即使与公开读取接口相邻也受到保护。" },
      refs: ["m03.security-config"],
      testIds: ["GroupEventPublicReadSecurityTests#anonymousCannotReachAnyPersonalEndpoint"],
    },
    {
      id: "q.m03.wildcard-findbug", category: "spring", difficulty: "l4", format: "findbug", lessonId: "m03-security-keycloak-jwt",
      prompt: { en: "A teammate \"simplifies\" the public rules. What is the security bug?", zh: "队友“简化”了公开规则。安全 bug 在哪里？" },
      code: { lang: "java", generic: true, code: ".requestMatchers(HttpMethod.GET, \"/api/group-events/**\").permitAll()\n.requestMatchers(HttpMethod.POST, \"/api/group-events\").hasRole(adminRole)\n.anyRequest().authenticated()" },
      options: [
        { id: "a", text: { en: "POST create is now public", zh: "POST 创建现在是公开的" }, correct: false, why: { en: "The permitAll is limited to GET.", zh: "permitAll 只限于 GET。" } },
        { id: "b", text: { en: "Every GET under the path, including `registrations/me` and `{id}/registrations/me`, becomes reachable without a token", zh: "该路径下所有 GET，包括 `registrations/me` 和 `{id}/registrations/me`，都无需令牌即可访问" }, correct: true, why: { en: "The controller would then get a null Jwt; worse, future GETs are public by default.", zh: "Controller 会拿到 null 的 Jwt；更糟的是，将来的 GET 默认都是公开的。" } },
        { id: "c", text: { en: "Order of rules does not matter", zh: "规则顺序不重要" }, correct: false, why: { en: "It does: first match wins.", zh: "重要：第一个匹配的生效。" } },
      ],
      hints: [{ en: "What does `**` match?", zh: "`**` 匹配什么？" }],
      explanation: { en: "The project allows exactly `GET /api/group-events` and `GET /api/group-events/{uuid}` and has tests for near-miss paths.", zh: "项目只允许 `GET /api/group-events` 和 `GET /api/group-events/{uuid}`，并为相近路径写了测试。" },
      refs: ["m03.security-config"],
    },
    {
      id: "q.m03.hasrole-prefix", category: "spring", difficulty: "intermediate", format: "complete", lessonId: "m03-security-keycloak-jwt",
      prompt: { en: "`hasRole(\"event-admin\")` checks for the granted authority `____`.", zh: "`hasRole(\"event-admin\")` 检查的授权权限是 `____`。" },
      accepted: ["ROLE_event-admin"],
      hints: [{ en: "KeycloakRealmRolesConverter adds a prefix.", zh: "KeycloakRealmRolesConverter 会加一个前缀。" }],
      explanation: { en: "`hasRole` prepends `ROLE_`; the converter maps realm role `event-admin` to `ROLE_event-admin`.", zh: "`hasRole` 会加上 `ROLE_`；转换器把 realm role `event-admin` 映射为 `ROLE_event-admin`。" },
      refs: ["m03.roles-converter"],
    },
    {
      id: "q.m03.authn-authz-interview", category: "spring", difficulty: "l4", format: "open", lessonId: "m03-security-keycloak-jwt",
      prompt: { en: "Interview: \"How does authentication and authorization work in your service?\"", zh: "面试：“你的服务中认证和授权是如何工作的？”" },
      hints: [{ en: "Token issuance → verification → identity → rules → roles → error codes → tests.", zh: "令牌签发 → 验证 → 身份 → 规则 → 角色 → 错误码 → 测试。" }],
      explanation: { en: "Clear separation of authn and authz with concrete project details.", zh: "用具体的项目细节清楚地区分认证和授权。" },
      rubric: [
        { en: "Keycloak issues JWTs via Authorization Code + PKCE; services are resource servers verifying signature/issuer/expiry via JWKS", zh: "Keycloak 通过授权码 + PKCE 签发 JWT；服务作为资源服务器通过 JWKS 验证签名/签发者/过期" },
        { en: "Identity only from `sub`; no endpoint accepts a user id", zh: "身份只来自 `sub`；没有接口接收用户 id" },
        { en: "Ordered URL rules: two exact public GETs (UUID regex), admin-only create/cancel, everything else authenticated", zh: "有序 URL 规则：两个精确的公开 GET（UUID 正则）、仅管理员可创建/取消、其他都需认证" },
        { en: "Custom converter realm_access.roles → ROLE_*, tolerant of malformed claims", zh: "自定义转换器 realm_access.roles → ROLE_*，容忍格式错误的 claim" },
        { en: "401 vs 403 with a generic FORBIDDEN body; tests for near-miss paths and roles in wrong claims", zh: "401 vs 403，带通用 FORBIDDEN 响应体；有针对相近路径和错误 claim 中角色的测试" },
      ],
      commonMistakes: [
        { en: "Saying the gateway authenticates", zh: "说网关负责认证" },
        { en: "Confusing scopes with realm roles", zh: "混淆 scope 和 realm role" },
      ],
      modelAnswer: {
        en: "\"Keycloak is the identity provider; the frontend uses the authorization code flow with PKCE and sends the access token as a bearer header. Each service is an OAuth2 resource server: it verifies the JWT's signature against Keycloak's JWKS, the issuer and expiry, otherwise 401. The controllers take the user only from the token's subject. Authorization is a small ordered rule set: exactly two public GETs — the event list and one event by UUID, using a regex so no personal path can match — admin-only create and cancel, and everything else just authenticated. A custom converter maps Keycloak realm roles to ROLE authorities and ignores malformed claims. A valid token without the role gets a generic 403 problem response that doesn't name the role. We have tests for near-miss paths, roles in the wrong claim and the 401/403 split.\"",
        zh: "先讲令牌来源（Keycloak、授权码 + PKCE），再讲认证（资源服务器验证签名/签发者/过期，否则 401；身份只取 sub），再讲授权（有序规则、UUID 正则、仅管理员的创建/取消、其余需认证），角色映射（realm_access.roles → ROLE_*、容错），以及 403 的通用响应和测试。",
      },
      followUps: [
        { en: "How would you revoke access before the token expires?", zh: "如何在令牌过期前撤销访问？" },
        { en: "Why is CSRF disabled?", zh: "为什么禁用了 CSRF？" },
      ],
      refs: ["m03.security-config", "m03.roles-converter"],
    },
    {
      id: "q.m03.join-status-predict", category: "spring", difficulty: "intermediate", format: "predict", lessonId: "m03-trace-registration-request",
      prompt: { en: "user-a is already CONFIRMED for an event and presses Register again. What does `POST …/registrations` return?", zh: "user-a 已在某活动中 CONFIRMED，又点击了 Register。`POST …/registrations` 返回什么？" },
      options: [
        { id: "a", text: { en: "409 DUPLICATE", zh: "409 DUPLICATE" }, correct: false, why: { en: "DUPLICATE is not an error code; the join is idempotent.", zh: "DUPLICATE 不是错误码；报名是幂等的。" } },
        { id: "b", text: { en: "200 with status CONFIRMED and the same registration id", zh: "200，状态 CONFIRMED，报名 id 不变" }, correct: true, why: { en: "DUPLICATE branch → active row → fromRegistration; not QUEUED → 200.", zh: "DUPLICATE 分支 → 有效记录 → fromRegistration；不是 QUEUED → 200。" } },
        { id: "c", text: { en: "202 QUEUED and a second seat", zh: "202 QUEUED，并占第二个座位" }, correct: false, why: { en: "The script never takes a second seat for an admitted subject.", zh: "脚本绝不会为已准入的 subject 再占一个座位。" } },
      ],
      hints: [{ en: "Read the DUPLICATE case and the controller's status mapping.", zh: "读 DUPLICATE 分支和 Controller 的状态映射。" }],
      explanation: { en: "Tested by `GroupEventControllerTests#sameUserRegisterForTheSameEventTwice`.", zh: "由 `GroupEventControllerTests#sameUserRegisterForTheSameEventTwice` 测试。" },
      refs: ["m03.service-join", "m00.controller-join"],
      testIds: ["GroupEventControllerTests#sameUserRegisterForTheSameEventTwice"],
    },
    {
      id: "q.m03.txboundary-join", category: "database", difficulty: "l4", format: "txboundary", lessonId: "m03-trace-registration-request",
      prompt: { en: "Where is the database transaction that makes a registration durable?", zh: "让报名持久化的数据库事务在哪里？" },
      options: [
        { id: "a", text: { en: "Around GroupEventController.join (@Transactional)", zh: "包住 GroupEventController.join（@Transactional）" }, correct: false, why: { en: "The controller has no transaction.", zh: "Controller 没有事务。" } },
        { id: "b", text: { en: "Around EventRegistrationService.join", zh: "包住 EventRegistrationService.join" }, correct: false, why: { en: "join only admits in Redis and reads PostgreSQL.", zh: "join 只在 Redis 中准入并读取 PostgreSQL。" } },
        { id: "c", text: { en: "In RegistrationFulfillmentService.fulfill, a TransactionTemplate around insert PENDING + tryReserveSeat + confirm, run by the stream consumer", zh: "在 RegistrationFulfillmentService.fulfill 中，由 Stream 消费者运行的、包住插入 PENDING + tryReserveSeat + confirm 的 TransactionTemplate" }, correct: true, why: { en: "That is the only write transaction for a registration.", zh: "这是报名唯一的写事务。" } },
        { id: "d", text: { en: "Inside the Lua script", zh: "在 Lua 脚本中" }, correct: false, why: { en: "Lua gives Redis atomicity, not a database transaction.", zh: "Lua 提供的是 Redis 原子性，不是数据库事务。" } },
      ],
      hints: [{ en: "202 means \"not written yet\".", zh: "202 表示“还没写入”。" }],
      explanation: { en: "Keeping the request free of database transactions is the point of the asynchronous design.", zh: "让请求不包含数据库事务，正是异步设计的目的。" },
      refs: ["m03.fulfill", "m03.service-join"],
    },
    {
      id: "q.m03.unknown-recovery", category: "project", difficulty: "l4", format: "recovery", lessonId: "m03-trace-registration-request",
      prompt: { en: "The join returned `503`, `code: REDIS_ADMISSION_UNAVAILABLE`, `outcome: UNKNOWN`, `Retry-After: 2`. What should the client do?", zh: "报名返回 `503`、`code: REDIS_ADMISSION_UNAVAILABLE`、`outcome: UNKNOWN`、`Retry-After: 2`。客户端应该怎么做？" },
      options: [
        { id: "a", text: { en: "Show \"registration failed\" and offer Register again immediately", zh: "显示“报名失败”，并立即提供再次报名" }, correct: false, why: { en: "The admission may have succeeded.", zh: "准入可能已经成功。" } },
        { id: "b", text: { en: "Show \"registered\"", zh: "显示“已报名”" }, correct: false, why: { en: "It may not have run, and even if it did, PostgreSQL has not confirmed.", zh: "它可能没有执行；即使执行了，PostgreSQL 也还没确认。" } },
        { id: "c", text: { en: "Treat the state as unknown, read GET …/registrations/me after a short delay, and only offer Register once a status read succeeded", zh: "把状态视为未知，稍后读取 GET …/registrations/me，只有在状态读取成功后才提供 Register" }, correct: true, why: { en: "The status endpoint is the single source of truth (decision D9).", zh: "状态接口是唯一事实来源（决策 D9）。" } },
        { id: "d", text: { en: "Retry the POST in a loop until it returns 202", zh: "循环重试 POST 直到返回 202" }, correct: false, why: { en: "Safe (idempotent) but the UI deliberately never auto-retries a join.", zh: "安全（幂等），但 UI 有意从不自动重试报名。" } },
      ],
      hints: [{ en: "Unknown ≠ failed.", zh: "未知 ≠ 失败。" }],
      explanation: { en: "The frontend does one automatic status read after 2 s, then offers Check status.", zh: "前端在 2 秒后自动读取一次状态，然后提供 Check status。" },
      refs: ["m03.handler-503-409", "m01.status-read"],
      testIds: ["GroupEventAmbiguousAdmissionTests#retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits"],
    },
    {
      id: "q.m03.trace-order", category: "spring", difficulty: "intermediate", format: "order", lessonId: "m03-trace-registration-request",
      prompt: { en: "Order the steps of a successful first join.", zh: "按顺序排列一次成功的首次报名的步骤。" },
      orderItems: [
        { en: "Edge forwards /api/group-events/** to :8084", zh: "edge 把 /api/group-events/** 转发到 :8084" },
        { en: "Security filter chain verifies the JWT", zh: "安全过滤链验证 JWT" },
        { en: "Controller validate(jwt) returns sub", zh: "Controller validate(jwt) 返回 sub" },
        { en: "EventRegistrationService.join → admit → GroupEventSeatStore.admit (Lua returns 0)", zh: "EventRegistrationService.join → admit → GroupEventSeatStore.admit（Lua 返回 0）" },
        { en: "Controller returns 202 QUEUED", zh: "Controller 返回 202 QUEUED" },
        { en: "Consumer fulfils: one transaction, CONFIRMED", zh: "消费者履约：一个事务，CONFIRMED" },
      ],
      hints: [{ en: "Security before MVC; durable write last.", zh: "安全先于 MVC；持久写入最后。" }],
      explanation: { en: "The response is sent before the durable write.", zh: "响应在持久写入之前发出。" },
      refs: ["m00.controller-join", "m03.service-join", "m03.fulfill"],
    },
    {
      id: "q.m03.queued-complete", category: "spring", difficulty: "foundation", format: "complete", lessonId: "m03-trace-registration-request",
      prompt: { en: "When `join` returns status QUEUED, the controller responds with HTTP status code ____.", zh: "当 `join` 返回状态 QUEUED 时，Controller 返回的 HTTP 状态码是 ____。" },
      accepted: ["202", "202 Accepted", "ACCEPTED"],
      hints: [{ en: "`HttpStatus.ACCEPTED`.", zh: "`HttpStatus.ACCEPTED`。" }],
      explanation: { en: "202 Accepted: the request was accepted for processing that has not completed.", zh: "202 Accepted：请求已被接受处理，但处理尚未完成。" },
      refs: ["m00.controller-join"],
    },
    {
      id: "q.m03.trace-interview", category: "project", difficulty: "l5", format: "open", lessonId: "m03-trace-registration-request",
      prompt: { en: "Interview: \"Walk me through exactly what happens when a user presses Register.\"", zh: "面试：“详细讲讲用户点击 Register 时到底发生了什么。”" },
      hints: [{ en: "Edge → security → MVC → controller → service → Redis → response mapping → async write → status polling.", zh: "edge → 安全 → MVC → Controller → Service → Redis → 响应映射 → 异步写入 → 状态轮询。" }],
      explanation: { en: "A layered trace with every failure branch and the transaction boundary.", zh: "分层追踪，包含每个失败分支和事务边界。" },
      rubric: [
        { en: "Edge forwards; resource server verifies JWT (401 before controller)", zh: "edge 转发；资源服务器验证 JWT（Controller 之前 401）" },
        { en: "Identity from sub only; UUID binding (400)", zh: "身份只来自 sub；UUID 绑定（400）" },
        { en: "Lua admission with keys/args and the application clock; meta reload on META_MISSING", zh: "Lua 准入（Key/参数、应用时钟）；META_MISSING 时重新加载元数据" },
        { en: "Result mapping: 202 / 200 duplicate / 409 reasons / 404 / 503 NOT_EXECUTED / 503 UNKNOWN + Retry-After", zh: "结果映射：202 / 200 重复 / 409 原因 / 404 / 503 NOT_EXECUTED / 503 UNKNOWN + Retry-After" },
        { en: "No DB transaction in the request; consumer's single transaction; FAILED + compensation", zh: "请求中没有数据库事务；消费者的单一事务；FAILED + 补偿" },
        { en: "Client polls status endpoint (PostgreSQL first, then Redis)", zh: "客户端轮询状态接口（先 PostgreSQL，再 Redis）" },
      ],
      commonMistakes: [
        { en: "Saying the request writes the registration", zh: "说请求本身写入了报名" },
        { en: "Forgetting the DUPLICATE branch returns 200 for confirmed users", zh: "忘了 DUPLICATE 分支对已确认用户返回 200" },
        { en: "Treating every 503 as failure", zh: "把所有 503 都当作失败" },
      ],
      modelAnswer: {
        en: "\"The browser posts to /api/group-events/{id}/registrations with a bearer token. The edge forwards it to activity-service. Spring Security verifies the JWT — signature via JWKS, issuer, expiry — or it's 401. The controller takes the subject from the token and calls the registration service, which runs one Redis Lua script through the seat store: seats, admitted set, stream and meta keys, plus the application clock. Admitted means the script decremented, added and appended to the stream, and we return 202 Queued. A duplicate returns the current state — 200 Confirmed if the row exists. Full, closed, not-open and cancelled are 409 problem details with the reason as code. A missing counter is 503 NOT_EXECUTED; a Redis timeout is 503 UNKNOWN with Retry-After, because the script may have run. There's no database transaction in the request: a consumer later inserts pending, claims the seat with a conditional update and confirms in one transaction, or records FAILED and returns the seat. The client polls the status endpoint until it's terminal.\"",
        zh: "按层讲：edge → 安全（401）→ MVC（UUID 400）→ Controller（sub）→ Service（Lua 准入、元数据重载）→ 结果映射（202/200/409/404/503 两种 outcome）→ 请求中无事务、消费者单事务写入或 FAILED + 补偿 → 客户端轮询状态接口。",
      },
      followUps: [
        { en: "What if two consumers process the same entry?", zh: "如果两个消费者处理同一条消息会怎样？" },
        { en: "Why pass `now` into the Lua script instead of using Redis TIME?", zh: "为什么把 `now` 传入 Lua 脚本，而不是用 Redis TIME？" },
        { en: "How does cancel differ in its transaction boundary?", zh: "取消操作的事务边界有何不同？" },
      ],
      refs: ["m03.service-join", "m03.service-admit", "m03.fulfill"],
      testIds: ["GroupEventControllerTests#firstJoinReturnsAcceptedThenConsumerConfirmsRegistration"],
    },
    {
      id: "q.m03.gateway-truefalse", category: "deployment", difficulty: "foundation", format: "truefalse", lessonId: "m03-gateway-routing",
      prompt: { en: "True or false: in the Local Demo, browser requests to `/api/group-events` reach activity-service through the nginx edge, not through the api-gateway module.", zh: "判断：在 Local Demo 中，浏览器对 `/api/group-events` 的请求通过 nginx edge 到达 activity-service，而不是通过 api-gateway 模块。" },
      options: [
        { id: "t", text: { en: "True", zh: "正确" }, correct: true, why: { en: "`location /api/group-events { … activity-service:8084 }` in nginx.conf.", zh: "nginx.conf 中的 `location /api/group-events { … activity-service:8084 }`。" } },
        { id: "f", text: { en: "False", zh: "错误" }, correct: false, why: { en: "The gateway has no routes.", zh: "网关没有路由。" } },
      ],
      hints: [{ en: "Open deploy/local-demo/edge/nginx.conf.", zh: "打开 deploy/local-demo/edge/nginx.conf。" }],
      explanation: { en: "The edge plays the Ingress role.", zh: "edge 扮演 Ingress 角色。" },
      refs: ["m03.edge-nginx-routes"],
    },
    {
      id: "q.m03.edge-auth", category: "deployment", difficulty: "intermediate", format: "multi", lessonId: "m03-gateway-routing",
      prompt: { en: "Which statements about the edge (Vite proxy / nginx) are correct? (Select all.)", zh: "关于 edge（Vite 代理 / nginx），哪些说法正确？（多选）" },
      options: [
        { id: "a", text: { en: "It routes by path prefix to each service", zh: "它按路径前缀路由到各服务" }, correct: true, why: { en: "Same prefix set in both.", zh: "两者的前缀集合相同。" } },
        { id: "b", text: { en: "It validates JWTs", zh: "它验证 JWT" }, correct: false, why: { en: "Each service is its own resource server.", zh: "每个服务都是自己的资源服务器。" } },
        { id: "c", text: { en: "It makes CORS unnecessary for Group Events", zh: "它让 Group Events 不需要 CORS" }, correct: true, why: { en: "Same origin for SPA and APIs.", zh: "SPA 和 API 同源。" } },
        { id: "d", text: { en: "It rate-limits the public read API", zh: "它对公开读取 API 限流" }, correct: false, why: { en: "No rate limiting exists (follow-up task 26.3).", zh: "没有限流（后续任务 26.3）。" } },
      ],
      hints: [{ en: "Routing, yes; security, no.", zh: "路由，有；安全，没有。" }],
      explanation: { en: "Be precise about what the edge does and does not do.", zh: "要准确说明 edge 做什么、不做什么。" },
      refs: ["m03.edge-nginx-header", "m03.vite-proxy"],
    },
  ],

  // ==================================================================== flashcards
  flashcards: [
    { id: "fc.m03.join-mapping", topic: "spring", front: { en: "AdmissionResult → HTTP?", zh: "AdmissionResult → HTTP？" }, back: { en: "ADMITTED 202; DUPLICATE 200 (active row) or 202; FULL/NOT_OPEN/CLOSED/CANCELLED 409; NOT_READY 404 or 503 NOT_EXECUTED; Redis timeout 503 UNKNOWN.", zh: "ADMITTED 202；DUPLICATE 200（有效记录）或 202；FULL/NOT_OPEN/CLOSED/CANCELLED 409；NOT_READY 404 或 503 NOT_EXECUTED；Redis 超时 503 UNKNOWN。" }, ref: "m03.service-join" },
    { id: "fc.m03.no-tx", topic: "spring", front: { en: "Does the join request open a DB transaction?", zh: "报名请求会开启数据库事务吗？" }, back: { en: "No. The consumer's fulfill does: insert PENDING + tryReserveSeat + confirm in one TransactionTemplate.", zh: "不会。消费者的 fulfill 会：在一个 TransactionTemplate 中插入 PENDING + tryReserveSeat + confirm。" }, ref: "m03.fulfill" },
    { id: "fc.m03.public-rules", topic: "spring", front: { en: "Which endpoints are public?", zh: "哪些接口是公开的？" }, back: { en: "Only GET /api/group-events and GET /api/group-events/{uuid} (regex), plus actuator health/prometheus.", zh: "只有 GET /api/group-events 和 GET /api/group-events/{uuid}（正则），以及 actuator health/prometheus。" }, ref: "m03.security-config" },
    { id: "fc.m03.roles", topic: "spring", front: { en: "How do Keycloak roles become Spring authorities?", zh: "Keycloak 角色如何变成 Spring 权限？" }, back: { en: "KeycloakRealmRolesConverter: realm_access.roles → ROLE_<role>, next to SCOPE_*; malformed → none.", zh: "KeycloakRealmRolesConverter：realm_access.roles → ROLE_<role>，与 SCOPE_* 并存；格式错误 → 无。" }, ref: "m03.roles-converter" },
    { id: "fc.m03.401-403", topic: "spring", front: { en: "401 vs 403 here?", zh: "这里的 401 vs 403？" }, back: { en: "401: missing/invalid token (resource server). 403: valid token, missing role → generic FORBIDDEN ProblemDetail.", zh: "401：缺失/无效令牌（资源服务器）。403：令牌有效但缺少角色 → 通用 FORBIDDEN ProblemDetail。" }, ref: "m03.access-denied" },
    { id: "fc.m03.problem", topic: "spring", front: { en: "Shape of an error response?", zh: "错误响应的结构？" }, back: { en: "ProblemDetail: type, title, status, detail, instance + custom code (+ errors[] / outcome); 503s add Retry-After: 2.", zh: "ProblemDetail：type、title、status、detail、instance + 自定义 code（+ errors[] / outcome）；503 额外带 Retry-After: 2。" }, ref: "m03.handler-problem" },
    { id: "fc.m03.gateway", topic: "deployment", front: { en: "What routes traffic in dev / demo / k8s?", zh: "开发 / 演示 / k8s 中由什么路由流量？" }, back: { en: "Vite proxy / nginx edge / Gateway API HTTPRoute (config-only). api-gateway is an empty shell.", zh: "Vite 代理 / nginx edge / Gateway API HTTPRoute（仅配置）。api-gateway 是空壳。" }, ref: "m03.edge-nginx-header" },
    { id: "fc.m03.conditional", topic: "spring", front: { en: "Which beans are conditional on properties?", zh: "哪些 Bean 依赖属性条件？" }, back: { en: "Poller (poller.enabled), relay + reconciler (read-cache.enabled), DomainOutboxMaintenance (domain-outbox.enabled).", zh: "Poller（poller.enabled）、relay + reconciler（read-cache.enabled）、DomainOutboxMaintenance（domain-outbox.enabled）。" }, ref: "m02.poller" },
  ],

  // ==================================================================== glossary
  glossary: [
    { id: "g.m03-ioc", en: "Inversion of Control (IoC)", zh: "控制反转（IoC）", definition: { en: "The framework, not your code, creates objects and wires their dependencies.", zh: "由框架而不是你的代码创建对象并装配依赖。" }, projectExample: { en: "Spring builds GroupEventController with its four services.", zh: "Spring 构建 GroupEventController 并注入其四个 Service。" }, lessonIds: ["m03-ioc-beans"] },
    { id: "g.m03-bean", en: "Bean", zh: "Bean", definition: { en: "An object created and managed by the Spring container (singleton by default).", zh: "由 Spring 容器创建和管理的对象（默认单例）。" }, projectExample: { en: "`Clock` from ClockConfig; `SecurityFilterChain` from SecurityConfig.", zh: "来自 ClockConfig 的 `Clock`；来自 SecurityConfig 的 `SecurityFilterChain`。" }, lessonIds: ["m03-ioc-beans"] },
    { id: "g.m03-problem-detail", en: "ProblemDetail (RFC 9457)", zh: "ProblemDetail（RFC 9457）", definition: { en: "A standard JSON error body: type, title, status, detail, instance, plus extension properties.", zh: "标准的 JSON 错误响应体：type、title、status、detail、instance，以及扩展属性。" }, projectExample: { en: "Every GroupEventExceptionHandler response, with `code` (and `outcome`, `errors`).", zh: "GroupEventExceptionHandler 的每个响应，带 `code`（以及 `outcome`、`errors`）。" }, lessonIds: ["m03-mvc-validation-errors", "m03-trace-registration-request"] },
    { id: "g.m03-jwt", en: "JWT (JSON Web Token)", zh: "JWT（JSON Web Token）", definition: { en: "A signed token `header.payload.signature` carrying claims such as sub, iss, exp; readable by anyone, unforgeable without the key.", zh: "带签名的令牌 `header.payload.signature`，携带 sub、iss、exp 等 claims；任何人可读，没有密钥无法伪造。" }, projectExample: { en: "Keycloak access tokens (about 300 s) sent as Bearer headers.", zh: "以 Bearer 头发送的 Keycloak 访问令牌（约 300 秒）。" }, pronunciation: "jot", lessonIds: ["m03-security-keycloak-jwt"] },
    { id: "g.m03-resource-server", en: "OAuth2 resource server", zh: "OAuth2 资源服务器", definition: { en: "A service that accepts bearer tokens and verifies them (signature, issuer, expiry) before serving protected resources.", zh: "接收 Bearer 令牌并在提供受保护资源之前验证它（签名、签发者、过期）的服务。" }, projectExample: { en: "activity-service, configured by `spring.security.oauth2.resourceserver.jwt.*`.", zh: "activity-service，通过 `spring.security.oauth2.resourceserver.jwt.*` 配置。" }, lessonIds: ["m03-security-keycloak-jwt"] },
    { id: "g.m03-authn-authz", en: "Authentication vs authorization", zh: "认证 vs 授权", definition: { en: "Authentication proves who you are (401 if not); authorization decides what you may do (403 if not).", zh: "认证证明你是谁（否则 401）；授权决定你能做什么（否则 403）。" }, projectExample: { en: "JWT verification vs `hasRole(\"event-admin\")` on create/cancel.", zh: "JWT 验证 vs 创建/取消上的 `hasRole(\"event-admin\")`。" }, lessonIds: ["m03-security-keycloak-jwt"] },
    { id: "g.m03-idempotent-retry", en: "Idempotent retry", zh: "幂等重试", definition: { en: "Repeating a request has the same effect as sending it once, so clients can retry after uncertainty.", zh: "重复请求与只发一次效果相同，所以客户端可以在不确定时重试。" }, projectExample: { en: "A repeated join hits DUPLICATE and returns the current state.", zh: "重复报名进入 DUPLICATE 并返回当前状态。" }, lessonIds: ["m03-trace-registration-request"] },
    { id: "g.m03-edge-proxy", en: "Edge proxy", zh: "边缘代理（Edge proxy）", definition: { en: "The single entry point that routes browser requests by path to backend services (the Ingress role).", zh: "按路径把浏览器请求路由到后端服务的唯一入口（扮演 Ingress 角色）。" }, projectExample: { en: "nginx `edge` in the Local Demo; the Vite proxy in development.", zh: "Local Demo 中的 nginx `edge`；开发中的 Vite 代理。" }, lessonIds: ["m03-gateway-routing"] },
  ],
}

export default bundle
