# Capstone 学习指南：Group Events（FEATURE-015）

面向：需要在答辩或面试中**讲清楚、讲准确**这个项目后端与前端实现的人。分支 `Dev_Capstone_Final`。

写作约定：

- 主要说明用简体中文，技术术语保留英文（polling、consumer、idempotent、Pending Entries List、XCLAIM 等）。
- 所有类名、方法名、文件路径、测试名都来自仓库；后端源码根目录是 `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/`（下文简写为 `activity/`），测试根目录是 `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/`（简写为 `test/`），前端是 `Project/Frontend/src/features/events/`（简写为 `events/`）。
- 本文**不包含任何测试或端到端运行结果**；需要结果时请看 final verification report。"预期失败的测试"是根据代码推理的提示，请自己运行确认。
- 已有设计文档不在这里重复，只做导读：`docs/architecture.md`（系统架构图）、`docs/features/015-registration-technical-design.md`（注册全流程）、`docs/features/015-registration-reliability.md`（可靠性）、`docs/features/015-read-api-and-authorization.md`（读 API 与授权）、`docs/engineering-decisions.md`（决策记录 D1 到 D18）。

---

## 推荐学习顺序

先建立整体画面，再沿着一次请求的生命周期往下钻，最后看工程化部分。

1. **模块 1 Spring Boot read path**：最简单，先熟悉代码结构（controller、service、repository、DTO）。
2. **模块 2 Authentication and authorization**：理解每个请求的 `sub` 从哪里来，谁能创建活动。
3. **模块 3 PostgreSQL write path**：数据库如何保证"不超卖、不重复"。这是正确性的最终防线。
4. **模块 4 Redis admission**：Lua 脚本如何在高并发下一次性决定"能不能进队"。
5. **模块 5 Redis Streams**：队列、consumer group、Pending Entries List、恢复。
6. **模块 6 Distributed system reliability**：把前面所有部分串起来，分析每一个 failure window。
7. **模块 7 Frontend and API integration**：前端 state machine 如何"不撒谎"。
8. **模块 8 Testing**：每条保证由哪个测试证明。
9. **模块 9 Deployment and operations**：怎么跑起来、怎么观测、怎么出问题。
10. **Module 10: Multi-layer read cache** (branch `Dev_MultiLayer_Cache`): the four-layer read path, single-flight, version fencing and outbox invalidation. Full write-up in `docs/MULTI_LAYER_CACHE_DESIGN.md`.
11. **Module 11: Event-driven architecture** (branch `Dev_Event_Driven_Architecture`): Kafka, Debezium CDC, the transactional outbox and the idempotent inbox. Full write-up in `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md`; case studies in `docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md`.

如果只有一天：读模块 4、5、6 和 `docs/features/015-registration-technical-design.md` 第 1 到 4 节，其余用图记住。

## 先读哪些文件（按顺序，约 90 分钟）

| 顺序 | 文件 | 看什么 |
|---|---|---|
| 1 | `docs/features/015-registration-technical-design.md` 第 1 节（sequence diagram） | 全局流程 |
| 2 | `activity/controller/GroupEventController.java` | 所有 endpoint 一览，`validate(jwt)` |
| 3 | `activity/service/EventRegistrationService.java` | `join`、`admit`、`cancel`、`getMyRegistrationStatus` |
| 4 | `activity/resources/redis/admit-group-event.lua`（`Project/Backend/activity-service/src/main/resources/redis/`） | 原子 admission |
| 5 | `activity/redis/GroupEventRegistrationConsumer.java` | `pollOnce`、`recoverPending`、`handle`、`fail` |
| 6 | `activity/service/RegistrationFulfillmentService.java` | `fulfill`、`recordFailure` |
| 7 | `activity/repository/GroupEventRepository.java` | `tryReserveSeat`（conditional UPDATE） |
| 8 | `src/main/resources/db/migration/V2__event_registrations.sql` | CHECK 约束与 partial unique index |
| 9 | `events/model/registrationMachine.ts` | 前端 state machine |
| 10 | `test/redis/GroupEventRegistrationRecoveryTests.java` | 用测试名当目录，理解每个失败场景 |

---

## 模块 1：Spring Boot read path

### 1.1 核心概念

- **Read path** 指"只读不改状态"的请求：活动列表、活动详情、我的报名。本项目里它完全走 PostgreSQL，不碰 Redis（`activity/service/GroupEventQueryService.java` 的类注释：Read-only transactions, database only (no Redis, no cache)）。
- **DTO（record）与 entity 分离**：entity（`GroupEvent`）是 JPA 映射对象，DTO（`GroupEventSummary`、`GroupEventDetail`、`MyEventRegistration`）才是对外契约。entity 永远不被序列化返回；DTO 里没有 `organizer_subject` 或 `participant_subject`，所以不可能泄露别人的身份。
- **JPQL + Spring Data `Page`**：查询用 JPQL 写在 repository 的 `@Query` 里，分页用 offset（`PageRequest.of(page, size)`）。`Page` 会触发一次数据页查询，加至多一次 count 查询。
- **`@Transactional(readOnly = true)`**：告诉 Spring/Hibernate 这是只读事务（可跳过 dirty checking 等）。配置里 `spring.jpa.open-in-view: false`（`src/main/resources/application.yaml`），意味着事务边界之外不会再偷偷懒加载。
- **参数当成文本解析**：`GroupEventController.list` 的 `page`、`size`、`scope`、`status` 都是 `String`，由 `ReadQueries` 解析，这样**所有非法值**统一变成 `400 VALIDATION_ERROR` + `errors[]`，而不是 Spring 默认的类型不匹配响应，也**不会静默截断**。
- **N+1 问题**：循环里一行一条 SQL。"我的报名"用一条 JPQL join + constructor expression 直接产出 DTO，语句数与页大小无关。

### 1.2 为什么本项目这样用

- 读 API 不依赖 Redis：Redis 挂了，用户仍能看活动列表（`docs/features/015-read-api-and-authorization.md` 第 2 节）。代价：`registeredCount` 是持久化的 `seats_taken`，比刚进队的请求晚约 1 秒（决策 D11）。
- 排序写死在 query 文本里（`order by e.startsAt asc, e.id asc`），请求无法改变排序，分页才稳定可复现；同一 `startsAt` 用 `id` 打破并列。
- 没有加新 index：作者在 40,000 events 上测过（见 `015-read-api-and-authorization.md` 第 2 节与决策 D10）。

### 1.3 实际源码位置

| 内容 | 路径 |
|---|---|
| Controller | `activity/controller/GroupEventController.java`（`list`、`get`、`myRegistrations`） |
| 参数校验 | `activity/service/ReadQueries.java`、`ReadRequestValidationException.java`、`EventScope.java` |
| Query service | `activity/service/GroupEventQueryService.java`（`list`、`get`、`myRegistrations`） |
| Repository | `activity/repository/GroupEventRepository.java`（`findUpcoming`、`findPast`、`findEvery`），`EventRegistrationRepository.java`（`findMineUpcoming`、`findMinePast`、`findMineEvery`） |
| DTO | `activity/dto/PageResponse.java`、`GroupEventSummary.java`、`GroupEventDetail.java`、`MyEventRegistration.java` |
| 错误映射 | `activity/controller/GroupEventExceptionHandler.java`（`handleReadValidation`、`handleEventNotFound`） |

### 1.4 重要类与方法

`ReadQueries.size`：非法值累积到 `errors`，不抛第一个就停（所以能一次报告所有错误）。

```java
    private static int size(String raw, List<ReadRequestValidationException.FieldError> errors) {
        if (raw == null) {
            return DEFAULT_SIZE;
        }
        Integer value = integer(raw);
        if (value == null) {
            errors.add(error("size", "must be an integer"));
            return DEFAULT_SIZE;
        }
        if (value < 1 || value > MAX_SIZE) {
            errors.add(error("size", "must be between 1 and " + MAX_SIZE));
            return DEFAULT_SIZE;
        }
        return value;
    }
```

`GroupEventRepository.findUpcoming`：排序是查询的一部分；`Pageable` 必须是 unsorted。

```java
    @Query("""
            select e from GroupEvent e
            where e.endsAt >= :now and e.status in :statuses
            order by e.startsAt asc, e.id asc
            """)
    Page<GroupEvent> findUpcoming(@Param("now") Instant now,
                                  @Param("statuses") Collection<GroupEventStatus> statuses,
                                  Pageable pageable);
```

`status in :statuses` 永远收到非空集合（没有过滤时是全部状态），这样避免可空参数（repository 里的注释）。"now"来自注入的 `Clock`（`config/ClockConfig.java`），所以边界 `ends_at == now` 可以用固定时钟测试。

### 1.5 执行流程走读：`GET /api/group-events?scope=past&size=5`

1. 请求经过 edge（开发时是 Vite proxy `/api/group-events` 到 8084），带 `Authorization: Bearer ...`。
2. Spring Security filter chain 校验 JWT（模块 2），`anyRequest().authenticated()`。
3. `GroupEventController.list(page=null, size="5", scope="past", status=null)`。
4. `ReadQueries.eventList` 逐个解析；任何错误累积后一起抛 `ReadRequestValidationException` → `GroupEventExceptionHandler.handleReadValidation` → `400`，body 是 `ProblemDetail` 加 `code: VALIDATION_ERROR` 和 `errors[]`。
5. 通过则 `GroupEventQueryService.list`：`switch (query.scope())` 选 `findPast`；statuses 为空过滤时用 `EnumSet.allOf(GroupEventStatus.class)`。
6. `PageResponse.of(page, items)` 组成 `{ items, page, size, totalItems, totalPages }`（和 memory-service、plan-service 同形状）。
7. 前端：`events/adapters/apiEventReads.ts` 的 `listEvents` 拼 URL，`readEventPage(body, readEventFacts)` 解析；解析失败抛 `EventReadsFailed("unexpected")`，UI 显示错误状态而不是"空列表"。

### 1.6 相关测试

`test/controller/GroupEventReadApiTests.java`（真实 PostgreSQL，Testcontainers）：

- 形状与隐私：`itemsCarryTheContractFieldsAndNoParticipantOrOrganizerData`、`aNullDescriptionIsReturnedAsNull`
- 分页与排序：`paginationWalksAcrossPagesWithoutGapsOrRepeats`、`equalStartTimesAreOrderedByIdAscending`、`pastScopeIsNewestFirstWithIdAscendingTies`、`pagesAreSortedByTheContractOrderNotByTheCaller`、`theMaximumPageSizeIsAccepted`
- 范围与过滤：`upcomingScopeKeepsEventsThatHaveNotEndedAndPastScopeTheRest`、`statusFilterAppliesWithEveryScope`
- 校验：`everyInvalidParameterIsReportedTogether`、`aMalformedEventIdIsSpringsPlainBadRequest`
- N+1：`myRegistrationsUseAConstantNumberOfStatementsWhateverThePageHolds`、`theEventListUsesAConstantNumberOfStatements`（`test/support/AbstractIntegrationTest.java` 打开 `hibernate.generate_statistics`）
- 隔离：`aUserNeverSeesAnotherUsersRegistrations`、`theCallerCannotChooseWhoseRegistrationsAreRead`
- 其他：`readsRequireAuthentication`、`theLiteralPathIsNotShadowedByTheEventIdRoutes`、`fullClosedCancelledAndCompletedEventsAreStillReadable`

`test/service/GroupEventQueryServiceTests.java`：`anEventEndingExactlyNowIsUpcomingNotPast`、`aRegistrationOfAnEventEndingExactlyNowIsUpcomingNotPast`、`aBlankSubjectIsRefused`、`defaultsAreFirstPageOfTwentyUpcomingWithNoStatusFilter`。

### 1.7 常见故障场景

| 现象 | 原因 | 在哪里看 |
|---|---|---|
| `GET /api/group-events/registrations/me` 被当成 `eventId` | 路径冲突 | `@GetMapping("/registrations/me")` 是 literal path；测试 `theLiteralPathIsNotShadowedByTheEventIdRoutes` |
| 翻页时看到重复或漏行 | offset paging 遇到并发插入 | 已记录为限制（`015-read-api-and-authorization.md` 第 5 节） |
| 列表很慢 | 表增长到几十万行 | 文档给出候选 index `(starts_at, id)` 与 `(ends_at)`，但未创建 |
| `size=1000` | 400，不会静默截断到 50 | `ReadQueries.MAX_SIZE` |
| 返回了 organizer 信息 | DTO 加了字段 | `itemsCarry...NoParticipantOrOrganizerData` 会提示 |

### 1.8 面试题（5）

1. **为什么用 DTO（record）而不是直接返回 entity？**
   答：entity 有 JPA 状态、可能懒加载、含 `organizer_subject` 这类内部字段。DTO 是稳定契约，字段显式；`GroupEventSummary` 没有 subject 字段，因此结构上不可能泄露身份。
2. **为什么把 `page`、`size` 当 `String` 接收，再自己解析？**
   答：让所有非法输入统一返回 `400 VALIDATION_ERROR` + `errors[]`（并一次报告多个错误），而不是 Spring 的类型不匹配默认响应；也保证"不静默 clamp"，前端能知道自己传错了。
3. **offset paging 的缺点是什么，这里为什么可以接受？**
   答：深翻页要扫描并丢弃前面的行；并发插入会让行位移。活动目录是几十到几百条，量级小；作者测量过无 index 约 5.6 ms。更大规模应改 keyset paging。
4. **怎么证明没有 N+1？**
   答：`AbstractIntegrationTest` 打开 Hibernate statistics，`GroupEventReadApiTests.myRegistrationsUseAConstantNumberOfStatementsWhateverThePageHolds` 断言 3 行和 20 行的语句数相同，且实体加载数为 0。
5. **`@Transactional(readOnly = true)` 与 `open-in-view: false` 有什么意义？**
   答：只读事务明确意图并减少不必要的工作；关闭 open-in-view 让数据库访问严格停留在 service 层事务内，避免在序列化阶段发生隐蔽的懒加载查询。

### 1.9 动手练习（break-it）

1. 把 `findUpcoming` 的 `order by e.startsAt asc, e.id asc` 改成只有 `e.startsAt asc`，运行 `GroupEventReadApiTests`。预期 `equalStartTimesAreOrderedByIdAscending` 与分页测试变得不稳定。思考：为什么需要 total order。
2. 把 `ReadQueries.MAX_SIZE` 改成 100，看哪个测试提醒你契约被改变（`theMaximumPageSizeIsAccepted`、`everyInvalidParameterIsReportedTogether`）。
3. 在 `GroupEventSummary.from` 对应的 DTO 加一个 `organizerSubject` 字段，预期 `itemsCarryTheContractFieldsAndNoParticipantOrOrganizerData` 失败。这就是"测试保护契约"的例子。
4. 在本地 PostgreSQL 上用 `EXPLAIN ANALYZE` 跑 `findUpcoming` 生成的 SQL，比较有无 `(starts_at, id)` index（**只在草稿数据库，不要提交 migration**）。
5. 把 `GroupEventQueryService.list` 的 `@Transactional(readOnly = true)` 去掉，再看哪些测试仍然通过。思考：测试能否证明事务语义？（提示：不能，这是靠设计保证的。）

---

## 模块 2：Authentication and authorization

### 2.1 核心概念

- **OIDC Authorization Code + PKCE**：浏览器是 public client（没有 secret），用一次性 `code_verifier` 证明"换 token 的人就是发起登录的人"。本项目 client 是 `outdoor-web`，只开 standard flow（realm 文件里 `directAccessGrantsEnabled: false`）。
- **JWT**：`header.payload.signature`。关键 claim：`iss`（签发者）、`exp`、`sub`（用户唯一 id）、`realm_access.roles`（Keycloak 的 realm role）。resource server 用 Keycloak 的 JWKS 公钥验证签名。
- **Resource server**：activity-service 自己验 token（`spring-boot-starter-oauth2-resource-server`），edge 不做认证。
- **401 与 403**：401 = 没有或无效 token；403 = token 有效但没权限。
- **Authority 与 role**：Spring 的 `hasRole("event-admin")` 会找 `ROLE_event-admin`。`KeycloakRealmRolesConverter` 负责把 `realm_access.roles` 转成这种 authority。
- **Subject-based isolation（防 IDOR）**：身份只来自 token 的 `sub`，任何 endpoint 都不接受 `userId` 参数。别人的资源在 API 上"不存在"。

### 2.2 为什么本项目这样用

- 活动创建和取消必须只有组织者能做，但产品没有用户管理界面，所以用 Keycloak realm role `event-admin`（决策 D12）。
- 授权规则在 filter chain，而不是 controller 里：非 admin 对**任何** id（存在或不存在）的 cancel 都是 403，不能借此探测 id（`015-read-api-and-authorization.md` 第 1 节）。
- 前端从不发 `POST /api/group-events`，也没有创建活动的界面（测试：`events/api/registration.test.ts` 的 "never calls the create endpoint"）。

### 2.3 实际源码位置

| 内容 | 路径 |
|---|---|
| Filter chain 与规则 | `activity/config/SecurityConfig.java` |
| Role 转换 | `activity/security/KeycloakRealmRolesConverter.java` |
| 403 响应 | `activity/security/RestAccessDeniedHandler.java` |
| 取得 `sub` | `GroupEventController.validate(Jwt)` |
| 配置 | `src/main/resources/application.yaml`：`spring.security.oauth2.resourceserver.jwt.*`、`activity.security.admin-role` |
| 前端登录会话 | `Project/Frontend/src/features/auth/authSession.ts`（唯一 import `keycloak-js` 的文件），`src/services/apiClient.ts`（`authenticatedApiRequest`） |
| Demo realm | `deploy/local-demo/keycloak/realm-outdoor-trip.json`（role `event-admin`、用户 `demo-admin`） |

### 2.4 重要类与方法

`SecurityConfig.securityFilterChain` 的核心规则：

```java
                .authorizeHttpRequests(auth -> auth
                        .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                        .requestMatchers("/actuator/health", "/actuator/health/**", "/actuator/prometheus")
                        .permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/group-events").hasRole(adminRole)
                        .requestMatchers(HttpMethod.POST, "/api/group-events/*/cancel").hasRole(adminRole)
                        .anyRequest().authenticated())
```

`KeycloakRealmRolesConverter.realmRoles`：claim 缺失或畸形时返回空列表，**不报错**；只认 realm role，不认 `scope`、`resource_access`、顶层 `roles`。

```java
        Object realmAccess = jwt.getClaims().get(REALM_ACCESS_CLAIM);
        if (!(realmAccess instanceof Map<?, ?> access)) {
            return List.of();
        }
        if (!(access.get(ROLES_KEY) instanceof Collection<?> roles)) {
            return List.of();
        }
```

### 2.5 执行流程走读：非 admin 调用 `POST /api/group-events/{id}/cancel`

1. 浏览器（或 curl）带 token 请求；Vite proxy / nginx 原样转发。
2. `BearerTokenAuthenticationFilter` 解析 token，`JwtDecoder` 校验签名、`iss`、`exp`（issuer 必须与 token 中的 `iss` 完全一致，见 `docs/deployment.md` 第 4 节）。
3. `KeycloakRealmRolesConverter.jwtAuthenticationConverter()` 生成 authorities（`SCOPE_*` 加 `ROLE_*`）。
4. `requestMatchers(POST, "/api/group-events/*/cancel").hasRole("event-admin")` 判定不通过 → `RestAccessDeniedHandler.handle` 返回 `403`，body 为 `ProblemDetail`（`code: FORBIDDEN`，固定 detail，不暴露 role 名）。
5. controller 代码**根本没有被执行**；所以测试里 `cancelByAnOrdinaryUserIs403AndChangesNothing` 能断言"什么都没改"。
6. 对 admin：通过后 `GroupEventController.cancelEvent` → `validate(jwt)`（`sub` 为空则 401）→ `GroupEventAdminService.cancel`。

前端侧：`authenticatedApiRequest()` 在每次请求前拿 token（必要时续期），且只给 `^/api/` 路径加 `Authorization`；token 只在 keycloak-js adapter 内存里。

### 2.6 相关测试

- `test/controller/GroupEventAdminControllerTests.java`：`createWithoutATokenIs401`、`createWithAnInvalidTokenIs401`、`createByAnOrdinaryUserIs403WithAGenericProblem`、`createWithOtherRolesOrMalformedRoleClaimsIs403`、`aRoleOnlyInAResourceClaimOrScopeDoesNotGrantAdmin`、`createByAnAdminIs201AndRecordsTheAdminAsOrganizer`、`cancelByAnOrdinaryUserIs403AndChangesNothing`、`ordinaryUsersKeepTheReadAndRegistrationEndpoints`、`thereIsNoEditOrDeleteOfAnEventForAnyone`。这些测试 mock 了 `JwtDecoder`（`AbstractIntegrationTest`），构造带 `realm_access` claim 的 `Jwt`，所以会**经过真实的 converter**（`GroupEventAdminControllerTests` 里 `when(jwtDecoder.decode(value)).thenReturn(jwt.build())`）。
- `test/security/KeycloakRealmRolesConverterTests.java`：`realmRolesBecomeRoleAuthorities`、`scopesStillBecomeScopeAuthorities`、`anAbsentClaimYieldsNoRoles`、`malformedClaimsYieldNoRolesAndNoError`、`nonStringAndBlankRolesAreSkipped`。
- `test/config/SecurityConfigTests.java`：`healthEndpointIsPublic`、`applicationEndpointsRequireAuthentication`；`AdminRoleConfigurationTests.theConfiguredRoleReplacesTheDefault`。
- 隔离：`GroupEventReadApiTests.aUserNeverSeesAnotherUsersRegistrations`。
- 注意：`test/support/TestTokens.java` 的 `user()`/`admin()` 用 `jwt()` post-processor，**绕过** converter，只适合不测授权规则本身的测试；它的类注释提到 `AdminAuthorizationTests`，仓库中没有这个类（注释已过期），授权矩阵实际在 `GroupEventAdminControllerTests` 与 `KeycloakRealmRolesConverterTests`。

### 2.7 常见故障场景

| 现象 | 原因 |
|---|---|
| 所有请求 401 | token 的 `iss` 与 `ACTIVITY_JWT_ISSUER_URI` 不完全一致（例如 Keycloak 对外地址与内部地址不同，`docs/deployment.md` 第 4 节） |
| admin 被 403 | Keycloak 没有 `event-admin` role，或没分配，或 `roles` client scope 被移除导致 token 没有 `realm_access.roles` |
| 登录后一段时间 401 | access token 约 300 秒过期；前端 `getAccessToken()` 会在到期前续期，续期被拒则 `session-expired` |
| 想用 client role 当 admin | 不会生效：converter 只读 `realm_access` |
| 浏览器跨域错误 | 不应出现：同源 edge；若出现说明绕过了 edge |

### 2.8 面试题（5）

1. **PKCE 解决什么问题？为什么 SPA 不用 client secret？**
   答：SPA 代码公开，secret 无法保密。PKCE 用一次性随机 `code_verifier`（其 hash `code_challenge` 先发给授权服务器）绑定授权请求和换 token 请求，截获 `code` 的攻击者没有 verifier，换不到 token。
2. **JWT 的签名验证发生在哪里？谁持有私钥？**
   答：activity-service（resource server）用 Keycloak 的公钥（JWKS）验证；私钥只在 Keycloak。服务无需每次调用 Keycloak，只需缓存公钥。
3. **为什么授权放在 filter chain 而不是 controller 里？**
   答：请求在到达 controller 前就被拒绝，没有任何业务副作用，也不会因为"id 存不存在"而泄露差异（非 admin 对任何 id 都是 403）。
4. **如何防止用户读到别人的报名？**
   答：身份只来自 token `sub`（`GroupEventController.validate(jwt)`），没有 subject 参数；SQL 条件是 `r.participantSubject = :subject`；DTO 不含 subject。测试 `theCallerCannotChooseWhoseRegistrationsAreRead` 验证传 `subject` 参数无效。
5. **401 与 403 的区别，在这个项目里分别由谁产生？**
   答：401 来自 resource server 默认处理（无/坏 token）；403 来自 `RestAccessDeniedHandler`（有效 token 但缺 role），返回通用 `ProblemDetail`，不透露所需 role 名。

### 2.9 动手练习（break-it）

1. 把 `SecurityConfig` 中 `cancel` 那行的 `hasRole(adminRole)` 删掉，运行 `GroupEventAdminControllerTests`，看 `cancelByAnOrdinaryUserIs403AndChangesNothing` 如何失败；思考为什么这是安全回归测试。
2. 在 `KeycloakRealmRolesConverter.realmRoles` 里额外读取顶层 `roles` claim，预期 `aRoleOnlyInAResourceClaimOrScopeDoesNotGrantAdmin` 或转换器测试失败。
3. 用 `jwt.io` 之类工具**在本地**解码一个 demo token（不要把真实 token 贴到任何地方），找到 `iss`、`sub`、`realm_access.roles`，对照 `application.yaml` 的 issuer。
4. 在 Local Demo 里把 `ACTIVITY_ADMIN_ROLE` 改成别的值重启 activity-service，用 `demo-admin` 创建活动，观察 403（对应 `AdminRoleConfigurationTests`）。
5. 在 `GroupEventController.myRegistrations` 加一个 `@RequestParam String subject` 并使用它，看哪个测试会提醒你"隔离被破坏"。

---

## 模块 3：PostgreSQL write path

### 3.1 核心概念

- **ACID 与事务边界**：一个事务内的多条 SQL 要么全部提交要么全部回滚。本项目的 fulfillment 事务包含"插入 `PENDING` 行、占座、置 `CONFIRMED`"。
- **Conditional UPDATE（compare-and-set）**：把"检查"和"修改"放进同一条 SQL：`UPDATE ... SET seats_taken = seats_taken + 1 WHERE ... AND seats_taken < capacity`，返回受影响行数 1 或 0。没有"先 SELECT 再 UPDATE"的竞态。
- **Isolation level**：代码里没有覆盖隔离级别，用 PostgreSQL 默认 `READ COMMITTED`。并发 UPDATE 同一行时，后来的事务等待行锁，拿到锁后重新评估 `WHERE`（这是 PostgreSQL 的行为，不是本项目的实现）。
- **CHECK constraint**：`CHECK (seats_taken >= 0 AND seats_taken <= capacity)`，数据库层面拒绝超卖，不依赖应用代码正确。
- **Partial unique index**：`UNIQUE (event_id, participant_subject) WHERE status IN ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`，同一人同一活动最多一条"活跃"报名，而 `CANCELLED`/`FAILED` 历史行不受限，所以取消后可以重新报名。
- **Flyway + `ddl-auto: validate`**：schema 只由 migration（V1 到 V3）创建；Hibernate 只校验，不改库。
- **`TransactionTemplate`（programmatic transaction）**：在代码里显式 `execute(status -> ...)`，可对结果（提交/回滚/违反约束）继续做逻辑。

### 3.2 为什么本项目这样用

- Redis 只是"入口闸门"（模块 4）；**PostgreSQL 是最终裁判**（决策 D3）。即使 Redis 的计数不对，数据库也不会超卖。
- 失败时必须留下痕迹：`FAILED` 行 + `failure_reason`（V3，决策 D7），而不是删除。

### 3.3 实际源码位置

| 内容 | 路径 |
|---|---|
| migrations | `src/main/resources/db/migration/V1__create_group_events.sql`、`V2__event_registrations.sql`、`V3__registration_failure_reason.sql` |
| 占座 SQL | `activity/repository/GroupEventRepository.java`（`tryReserveSeat`、`tryReleaseSeat`、`tryCancelEvent`） |
| 报名 SQL | `activity/repository/EventRegistrationRepository.java`（`tryCancelRegistration`、`findByEventIdAndParticipantSubjectAndStatusIn`、`findFirstBy...OrderByCreatedAtDescUpdatedAtDescIdDesc`） |
| Fulfillment | `activity/service/RegistrationFulfillmentService.java`（`fulfill`、`recordFailure`） |
| Cancel | `activity/service/EventRegistrationService.java`（`cancel`） |
| Entity | `activity/entity/EventRegistration.java`（`confirm`、`failed`、`failAgain`）、`GroupEvent.java`（`seatsTaken` 是 `insertable = false, updatable = false`） |

### 3.4 重要类与方法

`GroupEventRepository.tryReserveSeat`（占座决定就是这条 SQL 的返回值）：

```java
        UPDATE group_events
        SET seats_taken = seats_taken + 1,
            updated_at = :now
        WHERE id = :eventId
          AND status = 'OPEN'
          AND seats_taken < capacity
          AND registration_opens_at <= :now
          AND :now < registration_closes_at
```

`RegistrationFulfillmentService.fulfill` 的事务体（拒绝时 `setRollbackOnly`，`PENDING` 行随之消失）：

```java
            confirmed = transactionTemplate.execute(status -> {
                EventRegistration registration = new EventRegistration(participantSubject, eventId, now);
                registration = eventRegistrationRepository.saveAndFlush(registration);

                if (groupEventRepository.tryReserveSeat(eventId, now) == 1) {
                    registration.confirm(now);
                    return true;
                }
                status.setRollbackOnly();
                return false;
            });
```

`saveAndFlush` 立刻发出 INSERT，所以 partial unique index 的冲突在占座**之前**就暴露；随后 `catch (DataIntegrityViolationException e)` 在一个**新事务**里检查是否已有活跃行（`ALREADY_ACTIVE`），否则检查活动是否存在（foreign key 情况）。

### 3.5 执行流程走读：`fulfill(eventId, subject)`

1. `findByEventIdAndParticipantSubjectAndStatusIn(ACTIVE_STATUSES)` 已有活跃报名 → `ALREADY_ACTIVE`（重复投递）。
2. `seatStore.isAdmitted(eventId, subject)` 为 false → `NOT_ADMITTED`（过期 entry，不写任何东西）。
3. 事务：INSERT `PENDING` → `tryReserveSeat` → 成功则 `confirm` 并提交。
4. 返回 0 行：回滚；读取活动，按 `CANCELLED` / `COMPLETED`（映射为 `CLOSED`）/ `NOT_OPEN` / `CLOSED` / `FULL` 抛 `EventRegistrationException`；活动不存在抛 `EventNotFoundException`。
5. 其他异常（数据库不可用等）原样向上抛，由 consumer 当作基础设施故障重试（模块 5）。

取消（`EventRegistrationService.cancel`）：一个事务内 `tryCancelRegistration`（`WHERE status = 'CONFIRMED'`）+ `tryReleaseSeat`；**提交之后**才调用 Redis release。第二次取消返回 0 行，所以幂等。

### 3.6 相关测试

- `test/service/GroupEventServiceTests.java`：`secondClaimOnTheLastSeatChangesNothing`、`claimBeforeRegistrationOpensChangesNothing`、`claimExactlyWhenRegistrationOpensChangesOneRow`、`claimExactlyWhenRegistrationClosesChangesNothing`、`claimAfterRegistrationClosesChangesNothing`、`seatChangesUpdateTheEventTimestamp`、`savingStaleEventShouldNotOverwriteSeatsTaken`。
- `test/repository/EventRegistrationRepositoryTests.java`：`uniqueEventRegistrationTest`、`finderIgnoresCancelledRegistrations`、`failedRegistrationStoresItsReasonAndIsNotActive`、`latestRegistrationIsTheNewestRow`、`failureReasonIsRejectedOnAnyStatusButFailed`。
- `test/service/EventRegistrationServiceTests.java`：`concurrentUsersCannotExceedEventCapacity`、`sameUserJoiningConcurrentlyCreatesOneRegistration`、`cancellingTwiceDoesNotReleaseTwoSeats`、`concurrentCancelsReleaseExactlyOneSeat`、`failingToReleaseSeatRollsBackCancellation`、`cancelledUserCanJoinAgain`。
- `test/redis/GroupEventRegistrationConcurrencyTests.java`：`duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing`、`twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing`。

### 3.7 常见故障场景

| 现象 | 原因 / 处理 |
|---|---|
| 启动时 `Schema-validation` 错误 | entity 与 migration 不一致（`ddl-auto: validate`）。改 migration 而不是 entity 注解 |
| 同一用户两次 fulfillment | unique violation → 新事务检查 → `ALREADY_ACTIVE`，不是错误 |
| 占座失败（0 行） | 可能是 `FULL`、窗口关闭、状态变更；`fulfill` 读取活动判断业务原因 |
| 数据库宕机 | 异常上抛，entry 不 ACK，稍后重试（模块 5） |
| `seats_taken` 与 Redis counter 不一致 | 见模块 6 的 failure window F8，没有自动修复 |

### 3.8 面试题（5）

1. **为什么用 conditional UPDATE 而不是 SELECT 再 UPDATE？**
   答：SELECT 后 UPDATE 在并发下有 check-then-act 竞态：两个事务都读到 `seats_taken < capacity` 然后都 +1。条件 UPDATE 是单条原子读改写；`READ COMMITTED` 下后到的事务等锁后会重新评估 `WHERE`，所以只有一个能拿到最后一个座位。
2. **为什么还要 CHECK 约束和 partial unique index？应用代码不是已经检查了吗？**
   答：纵深防御。约束保证即使应用有 bug、或将来有人写了另一条路径，数据库也不会进入非法状态；unique index 还是并发下"同一人只有一条活跃报名"的最终保证。
3. **partial unique index 为什么带 `WHERE status IN (...)`？**
   答：只约束"活跃"状态；`CANCELLED` 与 `FAILED` 是历史记录，同一人可以有多条，这样取消或失败后可以再报名（`cancelledUserCanJoinAgain`）。
4. **`TransactionTemplate` 与 `@Transactional` 的差别？代码里为什么用前者？**
   答：`TransactionTemplate` 把事务边界写在代码里，结果（提交/回滚/异常）可在外面继续处理，便于在异常后开新事务检查状态。仓库没有记录选择它的原因（"rationale not recorded"），上述是它带来的效果。
5. **失败占座后 `PENDING` 行去哪了？**
   答：`status.setRollbackOnly()` 回滚了整个事务，行不存在；之后 `recordFailure` 在另一个事务里写一条 `FAILED` 行（带 reason）。

### 3.9 动手练习（break-it）

1. 在 `tryReserveSeat` 去掉 `AND seats_taken < capacity`，运行 `GroupEventServiceTests.secondClaimOnTheLastSeatChangesNothing` 和 `EventRegistrationServiceTests.concurrentUsersCannotExceedEventCapacity`。预期前者失败；后者可能因为 `CHECK` 约束抛异常而表现不同——观察"约束兜底"的效果。
2. 暂时在本地新增 migration（不提交）删掉 partial unique index，运行 `GroupEventRegistrationConcurrencyTests.duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing`，思考是否仍有 `ALREADY_ACTIVE` 的预检查保护。
3. 把 `fulfill` 里 `status.setRollbackOnly()` 改成 `return false`（不回滚），看是否留下 `PENDING` 行（相关断言在 `GroupEventRegistrationRecoveryTests`）。
4. 在 `GroupEvent.seatsTaken` 把 `updatable = false` 改回 true，运行 `savingStaleEventShouldNotOverwriteSeatsTaken`。
5. 用 `psql` 手工在草稿库执行 `UPDATE group_events SET seats_taken = capacity + 1`，观察 CHECK 报错。

---

## 模块 4：Redis admission（Lua 原子准入）

### 4.1 核心概念

- **Redis 单线程执行命令**：一条命令执行期间不会被别的客户端打断。**Lua script**（`EVAL`/`EVALSHA`）整体也是一条命令，所以脚本内的"检查 + 多个写"是原子的，无需锁。
- **KEYS 与 ARGV**：脚本访问的 key 通过 `KEYS[]` 传入，其余参数走 `ARGV[]`。本项目的 admission 用 4 个 key（seats、admitted、stream、meta）和 3 个参数（subject、eventId、now）。
- **数据结构**：string（剩余座位计数）、set（已 admitted 的 subject，天然去重）、hash（meta：`status`、`opensAt`、`closesAt`）、stream（队列，模块 5）。
- **Fail closed**：Redis 不可用时返回 503，绝不"绕过 Redis 直接放行"。
- **Ambiguous outcome**：客户端超时不代表脚本没执行（模块 6）。
- **Admission 只是"占队位"，不是"已报名"**：202 `QUEUED` 的含义（模块 3 的 PostgreSQL 才是最终裁判）。

### 4.2 为什么本项目这样用

- 活动开放瞬间会有很多人同时点击。Redis 在内存里一次性回答"是否重复 / 是否开放 / 是否有座位"，把大多数拒绝挡在数据库之外，被拒绝的请求**不改变任何状态**。
- 不用 `WATCH`/`MULTI` 乐观事务：竞争时需要重试循环；Lua 脚本一次完成（本仓库未记录对比，"rationale not recorded"，这是 Redis 的机制差异）。
- 同一脚本里 `XADD` 写入 stream，所以"admitted 了但没有 stream entry"这种状态不可能出现，不需要对账（决策 D8）。
- "现在"由应用 `Clock` 传入（`ARGV[3]`），与 fulfillment 阶段用同一时钟（决策 D1）。

### 4.3 实际源码位置

| 内容 | 路径 |
|---|---|
| admission 脚本 | `src/main/resources/redis/admit-group-event.lua` |
| 其他脚本 | `load-group-event-meta.lua`、`release-group-event.lua`、`release-and-ack-group-event.lua`（同目录） |
| Redis 访问 | `activity/redis/GroupEventSeatStore.java`（`admit`、`release`、`releaseAndAcknowledge`、`setEventMeta`、`loadEventMetaIfAbsent`、`isAdmitted`、`setRemainingSeats`） |
| 结果枚举 | `activity/redis/AdmissionResult.java` |
| 编排 | `activity/service/EventRegistrationService.java`（`join`、`admit`） |
| 建活动时初始化 | `activity/service/GroupEventService.java`（`create`、`syncAdmissionMeta`） |
| 异常到 HTTP | `activity/controller/GroupEventExceptionHandler.java`（`handleJoinConflict`、`handleSeatCounterNotReady`、`handleRedisAdmissionUnavailable`） |

### 4.4 重要类与方法

脚本的决策顺序（从上到下；所有拒绝都在任何写之前 return）：

```lua
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then
    return 2
end
```

脚本的最后三个写——只有走到这里才会改状态：

```lua
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
redis.call('XADD', KEYS[3], '*', 'eventId', ARGV[2], 'participantSubject', ARGV[1])
return 0
```

顺序（`admit-group-event.lua` 的注释与代码）：DUPLICATE（2）→ meta 缺失（4）→ 状态：`CANCELLED`（7）、非 `OPEN`（6，fail closed）→ 窗口：`now < opensAt`（5）、`now >= closesAt`（6）→ 计数缺失（3）→ `remaining <= 0`（1，FULL）→ 写入（0）。开放时刻是**包含**，关闭时刻是**不包含**。

`EventRegistrationService.admit`：meta 缺失时从 PostgreSQL 惰性加载并重试一次；Redis 超时/断连变成 `RedisAdmissionUnavailableException`（outcome `UNKNOWN`）：

```java
        } catch (RedisConnectionFailureException | QueryTimeoutException e) {
            // A timeout or a lost connection does not prove the command did not execute.
            admissionOutcomes.counter("unavailable").increment();
            throw new RedisAdmissionUnavailableException(eventId, e);
        }
```

### 4.5 执行流程走读：`POST /api/group-events/{id}/registrations`（admission 部分）

1. `GroupEventController.join` → `validate(jwt)` 得到 `sub` → `EventRegistrationService.join(eventId, subject)`。
2. `admit()` → `GroupEventSeatStore.admit(eventId, subject)`：`redis.execute(ADMIT_SCRIPT, List.of(seatKey, admittedKey, STREAM_KEY, metaKey), subject, eventId, nowMillis)`。
3. 返回码映射成 `AdmissionResult`。`META_MISSING`：`groupEventRepository.findById`（不存在则 404）→ `loadEventMetaIfAbsent`（脚本只在 key 不存在时写，**永不覆盖**更新的 meta）→ 再 admit 一次。
4. `join` 里的 `switch`：`ADMITTED` → `queued()`；`DUPLICATE` → 有活跃行则返回它（200），否则 `queued()`；`FULL`/`NOT_OPEN`/`CLOSED`/`CANCELLED` → `EventRegistrationException`（409）；`NOT_READY` → 活动不存在则 404，否则 `SeatCounterNotReadyException`（503，`NOT_EXECUTED`）。
5. controller：`QUEUED` → `202 ACCEPTED`，其余 `200 OK`。
6. 创建活动时：`GroupEventService.create` 先 `save` 到 PostgreSQL，再 `setEventMeta`、`setRemainingSeats`，两处 Redis 失败都只记日志（不隐藏已保存的活动），之后由第一次 join 惰性补 meta；counter 缺失则 join 返回 503 `SEAT_COUNTER_NOT_READY`。

### 4.6 相关测试

- `test/redis/GroupEventSeatStoreTests.java`：`takesThreeSeatsFromTen`、`duplicateDoesNotTakeAnotherSeat`、`fullEventNeverGoesNegative`、`missingCounterIsNotReadyAndIsNotCreated`、`admittedUserRetryAfterEventFillsIsDuplicate`、`twoHundredUsersCompeteForTenSeats`、`sameUserTwentyTimesOnlyGetsOneSeat`、`admittedAddsOneStreamMessageWithEventIdAndSubject`、`fullDuplicateAndNotReadyAddNothingToTheStream`。
- `test/redis/GroupEventAdmissionEligibilityTests.java`：`beforeOpeningIsNotOpenAndChangesNothing`、`openingInstantIsInclusive`、`lastMillisecondBeforeClosingIsStillOpen`、`closingInstantIsExclusiveAndChangesNothing`、`cancelledEventIsRefusedEvenInsideTheWindow`、`completedEventIsClosed`、`unknownStatusFailsClosed`、`missingMetaIsReportedAndChangesNothing`、`alreadyAdmittedParticipantKeepsTheIdempotentAnswerAfterTheEventIsCancelled`、`missingMetaIsLoadedFromPostgresOnTheFirstJoin`、`lazyLoadNeverOverwritesAnExistingMeta`、`creatingAnEventLoadsItsMetaAndCounter`。
- `test/service/EventRegistrationGateTests.java`（mock Redis store，测试映射）：`fullDoesNotAccessPostgres`、`ineligibleAdmissionsMapToTheirBusinessReasonWithoutAccessingPostgres`、`redisConnectionFailureBecomesUnavailableBeforePostgresIsCalled`、`redisTimeoutBecomesUnavailableBeforePostgresIsCalled`、`joinFailureOutcomeIsUnknownAndReadFailureHasNone`。
- `test/service/GroupEventServiceRedisFailureTests.redisLoadFailureDoesNotHideTheSavedEvent`。

### 4.7 常见故障场景

| 现象 | 原因与处理 |
|---|---|
| join 返回 `503 SEAT_COUNTER_NOT_READY` | Redis 里没有 `groupevent:{id}:seats`（Redis 数据丢失或建活动时写 Redis 失败）。**没有自动重建**（决策 D8），需要运维程序（尚不存在） |
| join 返回的 `409 NOT_OPEN`/`CLOSED`/`CANCELLED` 与 PostgreSQL 中的活动不符 | Redis meta 过期（没有同步），或应用副本时钟偏差；重复调用幂等的 admin cancel 会重写 meta；窗口判断以 PostgreSQL 在 fulfillment 的结果为准 |
| join 返回 `503 REDIS_ADMISSION_UNAVAILABLE`，`outcome: UNKNOWN` | Redis 超时（默认连接 1s、命令 2s，`application.yaml`）；用户可能已被 admitted，**读状态**，不要盲目重试 |
| 计数少一个 | cancel 之后 Redis release 失败（`groupevent.redis.release.failed`），文档记录的限制 |
| 脚本在 Redis Cluster 报错 | 脚本同时访问 per-event key 和全局 stream key，跨 slot 被拒（`docs/deployment.md` 第 5 节：用 single-shard） |

### 4.8 面试题（5）

1. **为什么用 Lua 而不是 `MULTI/EXEC`？**
   答：admission 需要"读后决定"（读计数、读 set，根据结果才写）。`MULTI/EXEC` 里命令的结果在 `EXEC` 前读不到，需要 `WATCH` 加重试循环；Lua 在服务端一次读写完，原子且无重试。
2. **为什么 `DUPLICATE` 在 eligibility 之前检查？**
   答：已经 admitted 的人重试（超时后再点）应该得到同样的幂等答案，即使活动随后被取消或关闭；由 fulfillment 阶段去解决那次 admission（决策 D2）。
3. **为什么时间由应用传入而不是用 Redis `TIME`？**
   答：admission 与 fulfillment 用同一个 `Clock` 比较边界，边界可用固定时钟测试；代价是副本时钟必须 NTP 同步，分歧由 PostgreSQL 在 fulfillment 阶段裁决并补偿（决策 D1）。
4. **Redis 计数是权威吗？**
   答：不是。它是"入口闸门"，PostgreSQL 的 conditional UPDATE 加 CHECK 才是最终裁判；Redis 计数偏差最多造成"该拒绝的被放进来后在 fulfillment 失败并补偿"，或"该放行的被挡在外面"，不会超卖。
5. **Redis 挂了为什么返回 503 而不是降级直接写数据库？**
   答：fail closed 保证正确性：没有 Redis 就没有原子 admission 与队列，绕过会破坏 admitted set 与 counter 的一致性；而且状态读取对已有行的用户仍能从 PostgreSQL 返回（`statusWithConfirmedRegistrationReturns200WhenRedisIsUnavailable`）。

### 4.9 动手练习（break-it）

1. 把 `admit-group-event.lua` 里 FULL 检查（`remaining <= 0`）移到最前面（DUPLICATE 之前），运行 `GroupEventSeatStoreTests` 与 `GroupEventAdmissionEligibilityTests`，看 `admittedUserRetryAfterEventFillsIsDuplicate` 如何提示你破坏了幂等语义。
2. 把 `closesAt` 比较从 `now >= closesAt` 改成 `now > closesAt`，预期 `closingInstantIsExclusiveAndChangesNothing` 失败。
3. 删除脚本里的 `XADD` 行，预期 `admittedAddsOneStreamMessageWithEventIdAndSubject` 失败；思考：这时 admitted 的用户永远不会被 fulfillment，会发生什么？（提示：没有 entry，用户永远 `QUEUED`——这正是"同一脚本写 stream"要避免的状态。）
4. 本地启动 Redis 后用 `redis-cli` 手动 `HSET groupevent:<id>:meta status CANCELLED opensAt 0 closesAt 99999999999999`，再 join，观察 `409 CANCELLED`；再 `DEL` 该 meta key，观察惰性加载（**只在本地草稿环境，别碰共享数据**）。
5. 在 `EventRegistrationService.admit` 里把 `RedisConnectionFailureException | QueryTimeoutException` 分支改成返回 `AdmissionResult.FULL`，预期 `redisConnectionFailureBecomesUnavailableBeforePostgresIsCalled` 失败。

---

## 模块 5：Redis Streams（队列、consumer group、恢复）

### 5.1 核心概念

- **Stream**：append-only 日志，entry id 形如 `毫秒时间戳-序号`（项目里 `recordLatency` 就是用 entry id 的毫秒部分算延迟）。
- **Consumer group**：一个 group 内每个 entry 只会投递给其中一个 consumer。项目的 group 叫 `group-event-registration`，stream 叫 `groupevent:registrations`。
- **`XADD`**（写）、**`XREADGROUP`**（读，`>` 表示只要新 entry；代码里 `ReadOffset.lastConsumed()`）、**`XACK`**（确认处理完成）。
- **Pending Entries List（PEL）**：已投递但未 ACK 的 entry 清单，含 consumer 名、delivery count、idle time。**这是崩溃恢复的依据**。
- **`XPENDING`**：查看 PEL（汇总或明细）。**`XCLAIM`**：把某些 pending entry 的所有权转给自己，条件是 idle 至少 `min-idle`。**`XAUTOCLAIM`**：Redis 提供的"扫描加 claim"一条命令；本项目**没有使用**它，而是手写 `XPENDING` + `XCLAIM`（原因见 5.2）。
- **At-least-once**：entry 可能被投递多次（崩溃、ACK 丢失），所以处理必须 idempotent（模块 6）。
- **Dead-letter queue（DLQ）**：无法处理的 entry 放到另一个 stream（`groupevent:registrations:dlq`）。
- **Poison message**：永远处理失败的 entry，不能阻塞别的 entry。
- 错误码：`BUSYGROUP`（group 已存在，忽略）、`NOGROUP`（group 丢失，重建）。

### 5.2 为什么本项目这样用

- 要在崩溃后找回"已取走但没处理完"的请求：stream 的 PEL 提供 delivery count 与 idle time；普通 list（`LPOP`）取走就没有记录。
- retry 间隔要随失败次数增长（线性 backoff），所以手写：required idle = `min-idle × min(deliveryCount, max-attempts)`（决策 D4）。`XAUTOCLAIM` 只有一个全局 `min-idle`（这是 Redis 命令的特性；仓库没有记录是否考虑过它，"rationale not recorded"）。
- 每个 entry 独立处理，一个坏 entry 不阻塞别的（`oneFailingEntryDoesNotBlockTheOthers`）。
- consumer 名是 `"activity-" + UUID.randomUUID()`，每个进程一个；重启后旧名字留在 group 里（运维清理问题，不影响正确性），但旧进程的 pending entry 会被新进程按 idle 时间 claim。

### 5.3 实际源码位置

| 内容 | 路径 |
|---|---|
| Consumer | `activity/redis/GroupEventRegistrationConsumer.java`（`initialize`、`ensureGroup`、`pollOnce`、`cycle`、`readNew`、`recoverPending`、`handle`、`resolve`、`fail`、`handleInfrastructureFailure`、`quarantineMalformed`、`deadLetter`、`addToDeadLetterStream`、`refreshMetaQuietly`） |
| Poller | `activity/redis/GroupEventRegistrationPoller.java`（`@Scheduled(fixedDelayString = "${activity.registration.poller.delay-ms:1000}")`，`@ConditionalOnProperty` 开关） |
| 参数 | `activity/redis/RegistrationConsumerProperties.java`；`application.yaml` 的 `activity.registration.consumer.*` |
| 启用调度 | `ActivityServiceApplication` 的 `@EnableScheduling` |
| 指标 | `groupevent.fulfillment`、`groupevent.fulfillment.failed`、`groupevent.fulfillment.retries`、`groupevent.fulfillment.dead_lettered`、`groupevent.registration.latency`、`groupevent.stream.pending`（gauge） |

### 5.4 重要类与方法

`recoverPending` 的筛选逻辑（grown idle threshold）：

```java
        for (PendingMessage message : pending) {
            long count = Math.max(1, message.getTotalDeliveryCount());
            long factor = Math.min(count, Math.max(1, properties.getMaxAttempts()));
            Duration required = properties.getMinIdle().multipliedBy(factor);
            if (message.getElapsedTimeSinceLastDelivery().compareTo(required) >= 0) {
                ids.add(message.getId());
                deliveries.put(message.getId().getValue(), count + 1);
                if (ids.size() >= properties.getBatchSize()) {
                    break;
                }
            }
        }
```

随后 `ops.claim(key, GROUP, consumerName, XClaimOptions.minIdle(properties.getMinIdle()).ids(...))`。精确地说：应用侧检查"放大后"的阈值；`XCLAIM` 本身原子复核的是基础 `min-idle`，用来防止两个 consumer 抢同一个刚被动过的 entry。

`handle` 的分流（每个 entry 一个 try/catch）：

- 能解析 `eventId`/`participantSubject` 失败 → `quarantineMalformed`（写 DLQ，`reason: MALFORMED_ENTRY`，ACK）。
- `resolve`：`fulfillment.fulfill` 成功后才 `acknowledge(entryId)`；`EventRegistrationException`（业务拒绝）→ `fail(...)`；`EventNotFoundException` → `fail(... EVENT_NOT_FOUND ...)`。
- 其他 `RuntimeException` → `handleInfrastructureFailure`：`delivery < max-attempts` 只计数并返回（**不 ACK**，留在 PEL 等下次）；否则 `fail(PROCESSING_FAILED, deadLetter=true)`，若这一步也失败，则 entry 保持 pending。

### 5.5 执行流程走读：一次 `pollOnce`

1. 每 1 秒（`fixedDelay`：上一次结束后再等 1 秒，所以单进程内不会重叠）`GroupEventRegistrationPoller.poll` 调 `consumer.pollOnce()`，异常只记录类名（不记消息，因为可能含 subject 或 JDBC 参数）。
2. `cycle()`：先 `recoverPending()`：`XPENDING` 汇总 → 更新 gauge `groupevent.stream.pending` → 为 0 则返回；否则取前 `pending-scan-size`（100）条明细，挑出满足 idle 阈值的，最多 `batch-size`（10）条，`XCLAIM` 后逐条 `handle(record, deliveryCount + 1)`。
3. 再 `readNew()`：`XREADGROUP COUNT batch-size`，每条 `handle(record, 1)`。
4. 若抛 `NOGROUP`（例如 Redis 数据丢失后 group 不存在）：`ensureGroup()` 从 `0` 重建后重试一次。
5. 启动时 `@PostConstruct initialize()` 调 `ensureGroup()`，重复创建返回 `BUSYGROUP`，被忽略。

默认参数下，一个持续基础设施失败的 entry 的等待时间：30s、60s、90s、120s…… 第 5 次投递后进入 `PROCESSING_FAILED` + DLQ，最坏约 5 分钟。

### 5.6 相关测试

- `test/redis/GroupEventRegistrationRecoveryTests.java`（真实 Redis + PostgreSQL）：`entryDeliveredToADeadConsumerIsReclaimedAndConfirmed`、`restartedConsumerRecoversWhatThePreviousInstanceLeftPending`、`entryIsNotStolenBeforeItHasBeenIdleForMinIdle`、`retryBackoffGrowsWithTheDeliveryCount`、`transientDatabaseFailureIsRetriedThenSucceeds`、`retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge`、`exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`、`oneFailingEntryDoesNotBlockTheOthers`、`malformedEntryIsDeadLetteredAndNeverBlocksValidOnes`。
- `test/redis/GroupEventRegistrationConsumerTests.java`：`creatingConsumerGroupTwiceIsSafe`、`lostStreamGroupIsRecreatedBeforeNextMessage`、`admittedMessageCreatesConfirmedRegistrationAndIsAcknowledged`、`redeliveredMessageIsAcknowledgedWithoutReleasingTheSeat`、`cancelledEventIsFailedCompensatedAndAcknowledged`。
- `test/redis/GroupEventPollerEndToEndTests.scheduledPollerConfirmsAJoinWithoutHelp`；`GroupEventRegistrationPollerTests.logsOnlyFailureClassWithoutLeakingTheParticipant`。
- `test/redis/RegistrationStreamTestSupport.java` 是该目录下测试共用的辅助类。

### 5.7 常见故障场景

| 现象 | 原因 |
|---|---|
| 用户一直 `QUEUED` | poller 关闭（`ACTIVITY_REGISTRATION_POLLER_ENABLED=false`）；或数据库故障正在 backoff；或 consumer 崩溃（等 idle 阈值后被 claim） |
| `groupevent.stream.pending` 持续增长 | 处理持续失败，查日志里的 `cause=<异常类名>` |
| DLQ 有 entry | 重试耗尽或 malformed；DLQ 没有 replay 工具（限制） |
| stream 越来越大 | 已 ACK 的 entry 不会被 trim（限制，运维清理） |
| 重启后 `XINFO CONSUMERS` 有很多旧名字 | 每个进程一个 `activity-<uuid>`（限制，不影响正确性） |
| 刚被另一 consumer 取走的 entry 被抢 | 不会：`XCLAIM min-idle` 原子复核；`min-idle` 必须大于一次正常处理耗时 |

### 5.8 面试题（5）

1. **Redis Stream 的 consumer group 与 pub/sub 或 list 的区别？**
   答：stream 持久保留 entry；group 内每个 entry 只投给一个 consumer；未 ACK 的进入 PEL，带 delivery count 和 idle time，可以恢复。pub/sub 不保留，list `POP` 后没有"处理中"记录。
2. **PEL 是什么？怎么用它恢复崩溃的 consumer？**
   答：Pending Entries List，记录已投递但未 `XACK` 的 entry。`XPENDING` 查看 idle 与 delivery count，`XCLAIM` 把 idle 足够久的 entry 转给当前 consumer 重新处理（`recoverPending`）。
3. **为什么重试间隔要随 delivery count 增长？**
   答：避免紧凑循环冲击正在恢复的数据库；`min-idle × min(count, max-attempts)` 是线性 backoff，同时 `max-attempts` 封顶。
4. **`XACK` 为什么必须在数据库提交之后？**
   答：如果先 ACK 后提交，崩溃会丢请求且无记录；提交后再 ACK，崩溃只会导致重复投递，而重复投递由 idempotent 处理（`ALREADY_ACTIVE`）消化。
5. **什么是 poison message？这里怎么处理？**
   答：永远无法处理的 entry（字段损坏）。`quarantineMalformed` 写入 DLQ 并 ACK，保证它不会堵住 group；重试耗尽的合法 entry 先写 `FAILED` 行再 DLQ 再补偿 ACK。

### 5.9 动手练习（break-it）

1. 在测试里把 `RegistrationConsumerProperties.minIdle` 设成很大的值，运行 `entryIsNotStolenBeforeItHasBeenIdleForMinIdle`，理解 idle 门槛；再设成 0（`AbstractIntegrationTest` 默认就是 `0ms`），观察 `retryBackoffGrowsWithTheDeliveryCount` 为什么需要修改属性。
2. 把 `acknowledge(entryId)` 移到 `fulfillment.fulfill` **之前**（`resolve` 里），想想哪些测试应当失败（提示：`commitBeforeAcknowledgeIsHarmlessOnRedelivery` 的前提会改变；崩溃窗口 F3 不再可恢复）。
3. 把 `max-attempts` 设成 1，运行 `exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten`（测试里自己就这么设置），读懂"为什么 DB 不可用时 entry 保持 pending 而不丢"。
4. 把 `recoverPending()` 和 `readNew()` 在 `cycle()` 里的顺序对调，思考对 backlog 的影响；检查 `GroupEventRegistrationRecoveryTests` 是否对顺序敏感。
5. 在 Local Demo 里 `docker compose ... exec redis redis-cli XPENDING groupevent:registrations group-event-registration` 观察 pending；暂停 PostgreSQL 容器后做一次 join（高级，**务必事后恢复**），观察 pending 与日志里的 `Registration entry will be retried`。

---

## 模块 6：Distributed system reliability

### 6.1 核心概念

- **Failure window**：两个存储（Redis、PostgreSQL）之间没有分布式事务，每一步之间都可能崩溃。可靠性设计 = 逐个窗口回答"此刻崩溃会怎样、谁来恢复"。
- **At-least-once + idempotent = effectively-once（业务效果）**：不追求 exactly-once delivery；允许重复投递，但重复的处理不产生重复的业务效果。
- **Idempotency key**：这里有多种：admitted set（重复 join）、partial unique index（同人同活动一条活跃行）、`XACK` 返回值（补偿只做一次）、条件 `UPDATE ... WHERE status = 'CONFIRMED'`（取消只做一次）。
- **Compensation（补偿）**：admission 之后被永久拒绝的请求，要把 Redis 里占的座位还回去（`release-and-ack-group-event.lua`）。
- **Commit-before-ACK**：先持久化再确认。
- **Ambiguous outcome（结果不明）**：超时 ≠ 失败。API 用 `outcome: UNKNOWN` 如实告知；前端读状态而不是重试 join。
- **Retry、backoff、DLQ、bounded**：所有重试有上限与间隔，最终有终态。
- **Fail closed 与 observability**：Redis 不可用就拒绝；指标标签只用固定词（`groupevent.admission{outcome}`），日志里 subject 用 `SubjectFingerprint.of`（SHA-256 前 12 个十六进制字符）。

### 6.2 为什么本项目这样用

本项目最重要的一句话（`015-registration-technical-design.md` 第 5 节）：**effectively-once business effects, not exactly-once delivery**。不变量：同一人同一活动最多一条活跃报名；已确认数不超过容量；同一个座位不会被释放两次；持有报名的人不会被释放座位。

已知并文档化的限制也属于设计的一部分：取消 `QUEUED` 请求是 no-op；cancel 后 Redis release 失败会少一个座；丢失 counter 不自动重建（决策 D8）。

### 6.3 实际源码位置

| 机制 | 位置 |
|---|---|
| Admission 原子性 | `admit-group-event.lua` |
| Fulfillment 事务 / 幂等 | `RegistrationFulfillmentService.fulfill` |
| 补偿 + ACK | `release-and-ack-group-event.lua`、`GroupEventSeatStore.releaseAndAcknowledge`、`GroupEventRegistrationConsumer.fail` |
| 取消的补偿 | `release-group-event.lua`、`EventRegistrationService.releaseRedisSeat` |
| 结果不明 | `EventRegistrationService.admit`、`RedisAdmissionUnavailableException`、`AdmissionOutcome`、`GroupEventExceptionHandler.unavailable`（`Retry-After: 2`） |
| 重试与 DLQ | `GroupEventRegistrationConsumer.recoverPending`、`handleInfrastructureFailure`、`deadLetter` |
| 日志脱敏 | `activity/service/SubjectFingerprint.java` |
| 指标 | 见 `015-registration-reliability.md` 第 8 节 |

### 6.4 重要类与方法

`release-and-ack-group-event.lua`：**`XACK` 的返回值就是幂等令牌**，对同一个 stream entry 只有第一个调用者看到 1：

```lua
if redis.call('XACK', KEYS[3], ARGV[2], ARGV[3]) == 0 then
    return 0
end
if redis.call('EXISTS', KEYS[1]) == 0 then
    return 3
end
if redis.call('SREM', KEYS[2], ARGV[1]) == 0 then
    return 2
end
redis.call('INCR', KEYS[1])
return 1
```

`GroupEventRegistrationConsumer.resolve`：成功路径里 `acknowledge` 在 `fulfill` 之后（commit-before-ACK）：

```java
            Fulfillment result = fulfillment.fulfill(eventId, subject);
            acknowledge(entryId);
```

`fail(...)` 的顺序：1) `recordFailure`（持久化 `FAILED` 行）→ 2) 必要时写 DLQ → 3) `releaseAndAcknowledge`（补偿 + ACK 一步）→ 4) 对 `CANCELLED`/`CLOSED`/`NOT_OPEN` 刷新 Redis meta。若 `recordFailure` 返回 `ALREADY_ACTIVE`，只 ACK，**不释放**。

### 6.5 执行流程走读：逐个 failure window

完整表在 `docs/features/015-registration-technical-design.md` 第 4 节（F1 到 F12）。这里用"提问"方式过一遍：

1. **脚本在 Redis 执行了，响应在回来的路上丢了（F1）。** 用户看到 503（`outcome: UNKNOWN`），其实已经 admitted。恢复：状态接口返回 `QUEUED`，之后 `CONFIRMED`；再次 join 是 `DUPLICATE`；已投递未处理的 entry 被 `recoverPending` 找回。前端**不会**自动重发 join。
2. **consumer 取走 entry 后崩溃（F3）。** entry 留在 PEL；idle 达到阈值后任一 consumer claim。
3. **事务已提交，ACK 前崩溃（F4）。** 重投递时 `fulfill` 发现活跃行，返回 `ALREADY_ACTIVE`，只 ACK。即使多次 ACK 失败直到 `max-attempts`，`recordFailure` 也会看到活跃行并 ACK，不会误判为失败。
4. **PostgreSQL 宕机（F5）。** 不 ACK，按 backoff 重试，耗尽后 `FAILED/PROCESSING_FAILED` + DLQ + 补偿；若连这一步也做不到，entry 保持 pending，什么都不丢。
5. **业务拒绝（F6）：活动在 admission 与处理之间被取消或关闭、`FULL`。** 事务回滚；`FAILED` 行 + reason；补偿 + ACK 原子完成；状态接口显示 `FAILED` + `reason`；用户可再报名。
6. **cancel 之后 Redis release 失败（F8）。** 唯一没有自动修复的窗口：计数少一个，指标 `groupevent.redis.release.failed`，需要运维用 guarded release 修复。
7. **Redis counter 丢失（F11）。** join 返回 503 `SEAT_COUNTER_NOT_READY`（`NOT_EXECUTED`），**不会**从 PostgreSQL 盲目重建：admission 在途时重建会算错。

### 6.6 相关测试

- 结果不明：`test/controller/GroupEventAmbiguousAdmissionTests.java`：`unknownOutcomeIsReportedWithRetryAfter`、`commandExecutedButClientTimedOutIsQueuedThenConfirmed`、`commandNotExecutedLeavesNotRegistered`、`retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits`、`statusReadFailureReportsNoJoinOutcome`、`missingSeatCounterReportsNotExecuted`、`realRedisPauseShowsTheTimedOutAdmissionStillExecutes`（用 Testcontainers 的 Docker client 暂停 Redis 容器）。
- 恢复与补偿：`GroupEventRegistrationRecoveryTests`：`commitBeforeAcknowledgeIsHarmlessOnRedelivery`、`redeliveredEntryOfAConfirmedUserNeverReleasesTheSeat`、`compensatingTheSameEntryTwiceReleasesOnlyOnce`、`aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant`、`cancelAndFailureCompensationRaceReleasesExactlyOnce`、`releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter`、`cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat`、`entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing`、`repeatedFailureRefreshesTheFailedRecordInsteadOfDuplicatingIt`、`logsNeverContainTheRawSubjectOrExceptionText`、`metricsCountFulfillmentFailureCompensationAndLatency`。
- 业务拒绝后终态：`closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated`、`notYetOpenWindowAtFulfillmentIsFailedWithReasonNotOpen`、`fullAtFulfillmentIsFailedWithReasonFullAndCompensated`、`completedEventAtFulfillmentIsFailedWithReasonClosed`、`unknownEventAtFulfillmentIsCompensatedAndAcknowledgedWithoutARow`；`GroupEventRegistrationConcurrencyTests.everyAdmittedUserOfACancelledEventEndsFailedAndNoSeatLeaks`。
- 取消后释放：`test/service/EventRegistrationGateTests.java`：`cancellationReleasesRedisOnlyAfterPostgresCommit`、`cancellingNothingDoesNotReleaseRedis`、`redisFailureAfterCancelDoesNotChangeCommittedResult`。

### 6.7 常见故障场景（运维视角）

| 症状 | 先看 | 可能原因 |
|---|---|---|
| 状态长时间 `QUEUED` | `groupevent.stream.pending`、日志 `will be retried` | DB 故障 backoff 中 |
| `FAILED` + `PROCESSING_FAILED` | DLQ、`lastErrorClass` | 重试耗尽 |
| `FAILED` + `CANCELLED/CLOSED/NOT_OPEN` | 活动状态与窗口 | admission 与 fulfillment 之间状态变化（可能是 meta 未同步） |
| 活动显示满，但数据库 `seats_taken < capacity` | 对比 Redis counter | F8（少一个座） |
| 所有 join 503 `SEAT_COUNTER_NOT_READY` | `GET groupevent:<id>:seats` | counter 丢失 |

### 6.8 面试题（5）

1. **为什么不追求 exactly-once？这里如何达到"业务上只发生一次"？**
   答：跨 Redis 与 PostgreSQL 没有分布式事务，exactly-once delivery 在崩溃场景下不可得。系统允许 at-least-once 重复投递，用 partial unique index、`ALREADY_ACTIVE` 预检查、`XACK` 令牌等使重复处理无副作用。
2. **"超时"为什么不能当成"失败"？前端如何处理？**
   答：客户端超时只说明没收到响应，服务端命令可能已执行。API 返回 `outcome: UNKNOWN`；前端进入 `unknown` 状态，2 秒后自动做一次**状态读取**，在读成功前不提供 Register，且永不自动重发 join。
3. **补偿为什么要和 ACK 放进同一个 Lua 脚本？**
   答：分开执行会有窗口：先释放后崩溃 → 重投递时再释放一次（多还座）；先 ACK 后崩溃 → 座位漏还。把 `XACK` 返回值作为令牌，只有首个确认者能释放，原子且幂等。
4. **为什么 `FAILED` 行要在补偿和 ACK 之前持久化？**
   答：保证有"终态记录"。如果崩溃在两者之间，entry 仍在 pending，重投递时重复"记录（幂等刷新）→ 补偿 → ACK"；用户的状态接口不会出现"既不在队列也没记录"的空洞。
5. **这个设计还有哪些已知不足？**
   答：cancel 后 Redis release 失败会少一个座且无自动修复；counter 丢失不自动重建；取消 `QUEUED` 请求是 no-op；DLQ 无回放工具；stream 不 trim；`registeredCount` 最终一致。（见 `015-registration-technical-design.md` 第 7 节与 `docs/architecture.md` 第 12 节。）

### 6.9 动手练习（break-it）

1. 在 `fail(...)` 里把 `seatStore.releaseAndAcknowledge(...)` 换成先 `acknowledge(entryId)` 再单独 `release`，思考并运行 `compensatingTheSameEntryTwiceReleasesOnlyOnce`、`cancelAndFailureCompensationRaceReleasesExactlyOnce`，看哪个保证被破坏。
2. 删除 `fulfill` 中的 `NOT_ADMITTED` 预检查，运行 `entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing`。
3. 在 `EventRegistrationService.cancel` 里把 `releaseRedisSeat` 挪到事务**内部**（`execute` 里面），分析 `cancellationReleasesRedisOnlyAfterPostgresCommit` 与"事务回滚而 Redis 已释放"的风险。
4. 画出你自己的 failure window 表：对 `GroupEventService.create` 中"先 save 再写 Redis"的顺序，若 Redis 写失败怎么办？（答案在 `GroupEventServiceRedisFailureTests` 和 `EventRegistrationService.admit` 的惰性 meta 加载；counter 缺失则 503。）
5. 阅读 `fail` 的代码，思考本文档和 `engineering-decisions.md` D5 里提到的"DLQ 可能重复写入"的推论是否成立，并设计一个测试去证明或否定它（仓库里目前没有这个测试）。

---

## 模块 7：Frontend and API integration

### 7.1 核心概念

- **Authoritative response（权威响应）**：UI 状态永远来自"后端最后一次明确的回答"，不是来自"我发出了请求"。所以 `202 QUEUED` 显示"正在处理"，只有状态接口返回 `CONFIRMED` 才显示"已注册"。**不做 optimistic UI**。
- **Pure state machine**：`transition(model, action)` 是纯函数，返回新的 model 和需要执行的 effects（`read`、`join`、`cancel`、`start-poll`、`stop-poll`、`schedule-recovery`、`record-id`、`forget-id`），自己不做任何事。副作用由 store 执行。纯函数很容易测试。
- **Polling（轮询）**：状态接口是唯一能看到 `QUEUED -> CONFIRMED` 的方式（没有推送）。轮询是有界的：1.0 秒后第一次读取，之后 1.5、2.0……最长 5.0 秒，**60 秒可见时间预算**，标签页隐藏时暂停且不计时，同一时刻只有一个读取在飞，随时可 abort。
- **Uncertain outcome**：join 遇到 `503`、超时、网络错误，状态是 `unknown`：既不是成功也不是失败；自动做一次**状态读取**，**永不自动重发 join**。
- **`useSyncExternalStore`**：每个 `(subject, eventId)` 一个 store，供所有面板共享，所以只有一个 poll loop、一个 in-flight join。
- **AbortSignal**：读取和轮询在离开页面时 abort；join 和 cancel **不会**被 abort（abort 会让结果变得不明）。
- **Adapter 模式**：活动事实（标题、容量、时间）通过 `EventReads` 接口读取；生产实现是 `apiEventReads`，开发 fixtures 仅在 `import.meta.env.DEV` 且设置环境变量时动态加载，不进入生产 bundle。**注册相关请求始终打真实后端**。
- **Same-origin**：前端用相对路径 `/api/group-events/...`；开发时 Vite proxy，Demo 时 nginx，所以没有 CORS。

### 7.2 为什么本项目这样用

- 契约级规则（`docs/features/015-group-events-api-contract.md` 第 3 节）："No optimistic confirmation"、"Join is never auto-retried"、"Bounded polling"、"Cancel 之后用状态读取决定，204 本身什么都证明不了"（因为取消不存在的报名也返回 204）。
- 因为后端是异步的（`202 QUEUED`），前端必须诚实地表达"还没有结果"，而且在"处理太久"时说"这没有失败"（`processing-delayed`）。

### 7.3 实际源码位置（`events/` = `Project/Frontend/src/features/events/`）

| 内容 | 路径 |
|---|---|
| 状态机 | `events/model/registrationMachine.ts`（`transition`、`onJoinResult`、`onReadResult`、`onReadStatus`、`onCancelResult`、`stateOfStatus`、`stateOfFailure`、`canJoinFrom`、`RECOVERY_DELAY_MS`、`POLL_FAILURE_LIMIT`） |
| 轮询时间表 | `events/model/pollSchedule.ts`（`POLL_FIRST_DELAY_MS`、`POLL_STEP_DELAYS_MS`、`POLL_BUDGET_MS`、`nextPollStep`） |
| 轮询循环 | `events/state/poller.ts`（`createPoller`） |
| Store（执行 effects） | `events/state/registrationStore.ts`（`getRegistrationStore`、`endRegistrationSessions`） |
| React hook | `events/hooks/useRegistration.ts` |
| 请求层 | `events/api/registration.ts`（`joinRegistration`、`readRegistrationStatus`、`cancelRegistration`、`readStatusReadBody`）、`events/api/eventRequest.ts`、`src/services/apiClient.ts`（`authenticatedApiRequest`） |
| 读取 adapter | `events/adapters/apiEventReads.ts`、`events/adapters/eventReads.ts`（`selectEventReads`） |
| 我的活动合并 | `events/model/myEvents.ts`、`events/storage/eventSession.ts`、`events/state/snapshots.ts` |
| 界面 | `events/components/RegistrationPanel.tsx`、`EventDetailScreen.tsx`、`EventsListScreen.tsx`、`MyEventsScreen.tsx` |
| 文案 | `events/eventsContent.ts` |
| 路由 | `src/app/router/routes.tsx`：`/events`、`/events/mine`、`/events/:eventId` |
| 开发代理 | `Project/Frontend/vite.config.ts`：`/api/group-events` 到 `http://localhost:8084` |

### 7.4 重要类与方法

`onJoinResult` 里最关键的两个分支：

```ts
    case "queued":
      // 202 is processing, never registered.
      return moveTo(model, { kind: "processing" })
```

```ts
      // 503 (either code), timeout, network, an unmapped 4xx: never failure,
      // never success, and the join is never repeated.
      return toUnknown(model, "join", null, true)
```

轮询时间表（常量）：

```ts
export const POLL_FIRST_DELAY_MS = 1000
export const POLL_STEP_DELAYS_MS: readonly number[] = [
  1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000,
]
export const POLL_BUDGET_MS = 60_000
```

后端 `FAILED + reason` 如何映射（`stateOfFailure`）：`FULL`/`NOT_OPEN`/`CLOSED`/`CANCELLED` 变成 `rejected(reason)`（有具体文案）；`EVENT_NOT_FOUND`/`PROCESSING_FAILED`（以及客户端不认识的 reason，在 `readStatusReadBody` 中被当成 `PROCESSING_FAILED`）变成中性的 `not-completed`（"We couldn't complete your registration."）。

### 7.5 执行流程走读：点击 Register 到看到 "You're registered."

1. `EventDetailScreen` 调用 `useRegistration(eventId)` 取得 controls（`events/hooks/useRegistration.ts`），Register 按钮触发 `register()` → `store.dispatch({type:"register"})`（面板组件是 `RegistrationPanel.tsx`）。
2. 机器检查 `canJoinFrom(state)`（只有 `not-registered`、`not-completed`、`rejected(FULL|NOT_OPEN)` 允许）；通过则进入 `joining`，先 `record-id`（把 id 写进 `sessionStorage` 的会话列表，绑定 subject）再 `join` effect。第二次点击在 `joining` 状态被忽略（duplicate guard）。
3. store 执行 `joinRegistration(eventId)` → `eventRequest` → `authenticatedApiRequest`（临时取 token，只给 `/api/` 路径加 `Authorization`）。**不传 `cancel` signal**。
4. 结果 `{kind:"queued"}` → `join-result` action → `processing`，进入时发出 `start-poll`。
5. `createPoller` 在 1.0 秒后读 `GET /api/group-events/{id}/registrations/me`（每次读限时 10 秒，`STATUS_READ_TIMEOUT_MS`），读到 `QUEUED`/`PENDING` 继续；读到 `CONFIRMED` → `confirmed`，停止轮询。
6. 连续 3 次读取失败（`POLL_FAILURE_LIMIT`）→ `unknown`；预算耗尽仍是 `QUEUED` → `processing-delayed`（"Still processing. This is taking longer than usual."，可 **Check again**，永不说失败）。
7. 取消：`cancel-open` → `cancelling-confirm`（"Keep registration" / "Cancel registration"）→ `cancel-confirm` → 一个 `DELETE` → 无论 204 还是别的，**再做一次状态读取**：`NOT_REGISTERED` 是已取消；仍是 `CONFIRMED` 是"没有取消成功"。
8. 登出：`endRegistrationSessions()` 终止所有 store、轮询、快照、会话列表。

My Events（`/events/mine`）：服务端持久化的报名（`GET .../registrations/me`，Upcoming/Past，每页 20）与本会话打开过的活动 id 合并（因为 `QUEUED` 请求还没有行）；持久化记录优先；读不到状态的活动显示 "Status unavailable"，**绝不隐藏**。

### 7.6 相关测试（Vitest；`npm test` = `vitest run`）

- `events/model/registrationMachine.test.ts`：`starts in checking and requests one read`、`starts polling for QUEUED and PENDING only, never for review or waitlisted`、`never labels QUEUED or PENDING as a waitlist`、`records the id before sending exactly one request`、`ignores a second press while a join is in flight`、`202 QUEUED is processing, never registered`、`offers another join after FULL and NOT_OPEN only`、`the final read, still queued, is processing-delayed (never failure)`、`three consecutive failed reads end in unknown with processing as last known`、`a 204 alone proves nothing: a status read decides`、`CONFIRMED after the read means the cancel did not apply`。
- `events/model/pollSchedule.test.ts`：`reads at 1.0 s, then waits 1.5 to 4.5 s in half-second steps, then 5.0 s`、`never waits longer than 5 s`、`the whole run is 60 s of visible time`。
- `events/state/poller.test.ts`：`pauses while the tab is hidden, without counting the hidden time`、`stop aborts the read in flight and clears the timer`、`is one loop: a second start does nothing`。
- `events/state/registrationStore.test.ts`：`is one store per subject and event`、`does not abort a join when its panel goes, and shows it on the next visit`、`two panels share one loop, and it ends only with the last`、`sign-out ends loops, snapshots, the session list, and the stores`。
- `events/api/registration.test.ts`：`never sends the owner in a body, path, or query`、`never calls the create endpoint`、`makes no request without a session`、`202 is queued, whatever the body`、`FAILED is not a join answer: a join that says FAILED is uncertain`。
- `events/adapters/apiEventReads.test.ts`：`never sends anything but GET, and never the create endpoint`、`a 404 without that code is a failed read, not proof the event is gone`。
- 集成：`events/components/registration.integration.test.tsx`（`never shows 'registered' for a 202 while the status response is held`、`503 on join is unknown: no failure wording, no Register, one automatic read, no second POST`、`sends exactly one POST for a double click and keeps focus on the disabled button`、`recovers after a refresh during processing and keeps polling`），`events.screens.integration.test.tsx`（`merges a queued request from this session with the persisted list; the persisted record wins`）。

### 7.7 常见故障场景

| 现象 | 原因 |
|---|---|
| 页面一直 "Your request is being processed." | 后端 consumer 未运行或 DB 故障；60 秒后变 "Still processing. This is taking longer than usual."（设计内行为） |
| "We couldn't confirm your registration status." | join 得到 503/超时；点 **Check status**；读成功之前不提供 Register |
| 看不到刚提交的请求出现在 My events | `QUEUED` 无持久化行；依赖会话列表（`sessionStorage`）；换标签页/浏览器看不到 |
| 登录后立刻 401 | token 过期或 `iss` 不匹配（模块 2） |
| 列表为空且不是"无活动" | 是错误状态（`EventReadsFailed`），UI 显示 Try again，绝不当作空列表 |
| 浏览器看到 CORS 错误 | 没有走同源路径（直接访问了 8084） |

### 7.8 面试题（5）

1. **为什么前端不能在收到 `202` 时就显示"已注册"？**
   答：`202` 只表示"进入队列"。之后可能因活动被取消、满员（DB 层）、处理失败而变成 `FAILED`。显示"已注册"会对用户说谎；所以状态只来自权威的状态读取。
2. **为什么 join 超时后不能自动重试？**
   答：超时时服务端可能已经 admitted 该用户。虽然后端 join 是幂等的，前端仍应先读状态以显示真相，并避免掩盖问题；契约规定"Join is never auto-retried"。
3. **为什么把状态机写成纯函数加 effects？**
   答：规则集中、无副作用、易测试（`registrationMachine.test.ts` 不需要 DOM 或网络）；store 只负责执行 effects，保证一个 `(subject, event)` 一个 poll loop。
4. **轮询为什么有预算、暂停与上限间隔？**
   答：避免无限请求；标签页隐藏时不浪费也不烧预算；间隔增长减轻服务端压力；预算结束后不宣布失败，而是提示"还在处理，可再次检查"。
5. **登出后前端要清理什么？**
   答：所有 registration store 与 poll loop、内存快照、会话 id 列表（`sessionStorage`）、Query cache；token 只在 adapter 内存里，不落盘。

### 7.9 动手练习（break-it）

1. 在 `registrationMachine.ts` 的 `canJoinFrom` 里加入 `state.kind === "unknown"`，运行 `registrationMachine.test.ts` 和 `registration.integration.test.tsx`，看哪些测试保护了"未读成功前不提供 Register"。
2. 把 `POLL_STEP_DELAYS_MS` 改成 `[100]`，运行 `pollSchedule.test.ts`，观察测试如何保护"不会过于频繁"。
3. 在 `onJoinResult` 的 `queued` 分支改成 `confirmed`（只用于实验），运行集成测试 `never shows 'registered' for a 202 while the status response is held`。
4. 在浏览器 devtools 里用 Offline 模式点击 Register，观察 `unknown` 状态与"Check status"；恢复网络后点击验证。
5. 打开 Network，Local Demo 注册一次，记录 `POST`（202）和之后的 `GET registrations/me` 的时间间隔，与 `pollSchedule.ts` 对照。

---

## 模块 8：Testing

### 8.1 核心概念

- **Testcontainers**：测试时启动**真实**的 PostgreSQL（`postgres:17-alpine`，`test/support/TestPostgres.java`）和 Redis（`redis:7`，`TestRedis.java`）容器；`@ServiceConnection` 把容器地址自动注入 Spring。Lua 脚本、partial unique index、真实事务的行为因此能被真实验证，而不是 mock。
- **`@SpringBootTest` + `MockMvc`**：整个应用上下文加 HTTP 层，但不开真实端口。`JwtDecoder` 被 `@MockitoBean` 替换，测试自己造 `Jwt`（含 `realm_access` claim），所以安全规则和 converter 是真实的。
- **用"手动驱动 consumer"代替睡眠**：`activity.registration.poller.enabled=false`，测试直接调用 `consumer.pollOnce()`；`min-idle=0ms` 让 pending entry 立刻可重试；需要测 idle 门槛的测试自己修改 `RegistrationConsumerProperties`（它是可变的，专为此设计）。
- **并发测试**：线程池或 barrier 同时发起（例如 200 个用户抢 10 个座位）。
- **故障注入**：`doThrow(...).when(fulfillment).fulfill(...)`（Mockito spy）模拟数据库故障；`realRedisPauseShowsTheTimedOutAdmissionStillExecutes` 用 Docker client 暂停 Redis 容器。
- **Hibernate statistics 测 N+1**：`generate_statistics=true`。
- **前端 Vitest**：jsdom + Testing Library；状态机是纯函数，直接测；集成测试用 mock 网络渲染真实页面；poller 测试用 fake timers。
- **API 级 E2E harness**：`Project/Frontend/e2e/group-events/`（`run.mjs`、`helpers.mjs`、`keycloak.mjs`、`seed.mjs`、`activity-control.sh`），打真实后端和真实 Keycloak。**真实栈的结果请看 final verification report**。
- **CI**：`.github/workflows/ci.yml`，只测试和构建。

### 8.2 为什么本项目这样用

- 这个功能的价值在"并发下的正确性与崩溃恢复"，mock 的 Redis/PostgreSQL 证明不了它。因此后端的核心保证（admission、fulfillment、recovery、concurrency）全部在真实容器上测试。
- 前端的风险是"UI 说谎"，所以测试聚焦状态机和"绝不显示 registered / 绝不重发 join"。
- 已知边界：mock 网络的前端测试证明不了真实后端行为（`docs/FRONTEND_CONTEXT.md`）；未验证真实 screen reader、Safari、手机。

### 8.3 实际源码位置

| 内容 | 路径 |
|---|---|
| 测试基类 | `test/support/AbstractIntegrationTest.java` |
| 容器 | `test/support/TestPostgres.java`、`TestRedis.java` |
| 辅助 | `test/support/Eventually.java`、`GroupEventTestRequests.java`、`ReadFixtures.java`、`TestTokens.java` |
| Stream 辅助 | `test/redis/RegistrationStreamTestSupport.java` |
| 后端测试类 | `test/controller/*`、`test/redis/*`、`test/service/*`、`test/repository/*`、`test/security/*`、`test/config/*`、`test/client/TrailCatalogClientTests.java` |
| 前端测试 | `Project/Frontend/src/features/events/**/*.test.ts(x)`，`src/test/setup.ts`、`authMock.ts`、`http.ts`、`renderEvents.tsx`；配置 `vitest.config.ts` |
| Harness | `Project/Frontend/e2e/group-events/` |
| CI | `.github/workflows/ci.yml`（backend job、frontend job、docker-build job） |

### 8.4 重要类与方法

`AbstractIntegrationTest` 的配置要点：

```java
@SpringBootTest(properties = {
        "activity.registration.poller.enabled=false",
        // Tests drive the consumer by hand: pending entries are retryable at once. Tests that
        // exercise the idle threshold change the value on RegistrationConsumerProperties.
        "activity.registration.consumer.min-idle=0ms",
        // Lets the read API tests assert the number of SQL statements (no N+1).
        "spring.jpa.properties.hibernate.generate_statistics=true"
})
@AutoConfigureMockMvc
public abstract class AbstractIntegrationTest {
```

`TrailCatalogClient` 也被 `@MockitoBean` 替换，并在 `@BeforeEach availableTrail()` 里让 `trailExists(any(UUID))` 返回 true，所以测试不需要真实 trail-service（`TrailCatalogClientTests` 单独测该 client）。

### 8.5 执行流程走读：一个典型的恢复测试

`GroupEventRegistrationRecoveryTests.commitBeforeAcknowledgeIsHarmlessOnRedelivery`：

1. `registrationService.join(event.getId(), "user-a")` → 真实 Redis admission（entry 进 stream）。
2. `deliverToDeadConsumer()`：让一个"死掉的 consumer"取走 entry（进入 PEL，没有 ACK）。
3. 手动 `fulfillment.fulfill(...)`：模拟"提交成功，但 ACK 前崩溃"。
4. 断言：1 行 `CONFIRMED`，PEL 里还有 1 个 pending。
5. `consumer.pollOnce()`：recover → claim → `fulfill` 返回 `ALREADY_ACTIVE` → ACK。
6. 断言：仍然只有 1 行 `CONFIRMED`、`seats_taken` 是 1、用户仍在 admitted set、`assertSettled(...)` 计数一致。

这就是"证明 F4 窗口无害"的完整测试：真实 Redis、真实 PostgreSQL、确定性（无 sleep）。

### 8.6 相关测试（按保证归类）

| 保证 | 测试 |
|---|---|
| 不超卖 | `GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats`；`GroupEventRegistrationConcurrencyTests.twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing`；`EventRegistrationServiceTests.concurrentUsersCannotExceedEventCapacity` |
| 同一用户一条 | `sameUserTwentyTimesOnlyGetsOneSeat`；`GroupEventRegistrationConcurrencyTests.sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration` |
| 拒绝不改状态 | `GroupEventAdmissionEligibilityTests.*`；`fullDuplicateAndNotReadyAddNothingToTheStream` |
| 崩溃恢复 | `GroupEventRegistrationRecoveryTests`（上文） |
| 结果不明 | `GroupEventAmbiguousAdmissionTests` |
| 授权 | `GroupEventAdminControllerTests`、`KeycloakRealmRolesConverterTests`、`SecurityConfigTests` |
| 读 API | `GroupEventReadApiTests`、`GroupEventQueryServiceTests` |
| 定时 poller | `GroupEventPollerEndToEndTests.scheduledPollerConfirmsAJoinWithoutHelp` |
| 前端 | 模块 7 的列表 |

### 8.7 常见故障场景

| 现象 | 原因 |
|---|---|
| 后端测试无法启动 | Docker 没运行（Testcontainers 需要 Docker）；CI 里 runner 自带 Docker |
| 测试偶发失败 | 并发测试或依赖时间；先看是否用了 `Eventually`、是否手动驱动 consumer |
| 没有 `mvn` | 见 `CLAUDE.md`：使用 wrapper 下载的 Maven（`~/.m2/wrapper/dists/`） |
| harness 创建活动得 403 | 创建活动现在需要 `event-admin`；该 harness 的 `createEvent` 使用第一个 throwaway 用户的 token（本分支读到的状态），请先看 final verification report 与 `git log` |
| 前端测试绿但真实环境失败 | mock 网络的测试不证明真实后端行为，需要看 harness 与 Local Demo |

### 8.8 面试题（5）

1. **为什么用 Testcontainers 而不是内存数据库或 mock Redis？**
   答：核心保证依赖真实行为：PostgreSQL 的 partial unique index 与行锁、Redis 的 Lua 原子性与 Streams PEL 语义。H2 或 mock 无法等价。
2. **如何在不 `sleep` 的情况下测试异步 consumer？**
   答：测试里关闭 `@Scheduled` poller（`poller.enabled=false`），直接调 `consumer.pollOnce()`，把 `min-idle` 设为 0 让 pending 立刻可重试，因此时间是确定的。
3. **怎么测"Redis 超时但命令其实执行了"？**
   答：`GroupEventAmbiguousAdmissionTests` 用 spy 模拟（`commandExecutedButClientTimedOutIsQueuedThenConfirmed`），另有 `realRedisPauseShowsTheTimedOutAdmissionStillExecutes` 通过 Docker client 暂停真实 Redis 容器，证明被暂停时发出的命令恢复后仍会执行。
4. **并发测试如何避免"侥幸通过"？**
   答：用足够多的竞争者（200 用户抢 10 座位）、多线程、多个 consumer 同时 drain，并断言最终状态（恰好 10 个确认、counter 为 0、无泄漏），而不是某个时序。
5. **前端状态机测试和集成测试各自证明什么？**
   答：纯函数测试证明规则（例如 `202` 永远是 `processing`）；集成测试证明界面确实按规则渲染并只发出一次 POST、不会自动重发 join；两者都用 mock 网络，真实后端行为由后端测试和 harness 证明。

### 8.9 动手练习（break-it）

1. 在 `AbstractIntegrationTest` 把 `min-idle=0ms` 去掉，运行 `GroupEventRegistrationRecoveryTests`，观察测试为什么变慢或失败（默认 30 秒的 idle 门槛）。
2. 给 `GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats` 的竞争者数量加倍，思考断言是否仍成立。
3. 写一个新测试：admin cancel 之后，检查 Redis meta 的 `status` 是否为 `CANCELLED`（参考 `GroupEventAdminControllerTests.anAdminCancelsAnOpenEventInPostgresAndRedis`）。
4. 把 `Project/Frontend/src/features/events/model/pollSchedule.ts` 的 `POLL_BUDGET_MS` 改成 `10_000`，运行 `npm test -- pollSchedule`，看哪个断言保护了 60 秒预算。
5. 阅读 `.github/workflows/ci.yml`，列出 CI **没有**覆盖的东西（真实栈 harness、Local Demo、部署、7 个镜像中的 5 个构建）。

---

## 模块 9：Deployment and operations

### 9.1 核心概念

- **Container image（多阶段 Dockerfile）**：`Project/Backend/activity-service/Dockerfile` 用 `maven:3.9-eclipse-temurin-21` 构建 jar，再复制到 `eclipse-temurin:21-jre-alpine`，暴露 8084。前端镜像（`Project/Frontend/Dockerfile`）用 node 构建，再用 `nginx-unprivileged` 提供静态文件，**Keycloak 的配置在容器启动时注入**（`docker/runtime-config.sh`），所以同一镜像可用于所有环境。
- **12-factor 配置**：所有环境差异走环境变量（`ACTIVITY_DB_URL`、`ACTIVITY_REDIS_HOST`、`ACTIVITY_JWT_ISSUER_URI`、`ACTIVITY_ADMIN_ROLE`、`ACTIVITY_REGISTRATION_*` 等；完整表见 `docs/deployment.md` 第 4 节）。
- **Edge / Ingress / reverse proxy**：同源路径路由（模块 2 之外的"为什么没有 CORS"，决策 D16）。
- **Health：liveness 与 readiness**：`management.endpoint.health.probes.enabled: true`；`/actuator/health`（含数据库与 Redis）、`/actuator/health/liveness`、`/actuator/health/readiness`、`/actuator/prometheus` 无需认证，**不能暴露到公网 edge**。
- **Metrics**：Micrometer + Prometheus；业务指标 `groupevent.*`（标签只含固定词，不含 id 或 subject）。
- **Redis 持久化**：Local Demo 与 kind manifests 用 `appendonly yes`（AOF）；Redis 丢数据会丢失排队中的 admission 与座位计数。
- **Kubernetes（本地 kind 路径）**：Deployment、Service、HPA、`HTTPRoute`（Gateway API）、Redis StatefulSet；**没有**其他服务的 manifest，也没有 PostgreSQL workload。
- **CI 不是 CD**：只测试与构建，不部署。

### 9.2 为什么本项目这样用

- Local Demo 的目标：一台机器、只要 Docker，就能完整演示（含 Keycloak realm 导入、种子数据）。
- 诚实边界：仓库里**没有任何 AWS 基础设施代码**；`docs/deployment.md` 的 AWS 部分是 *recommendation*，没有被创建过。答辩时要明确区分"仓库里有的"和"建议"。

### 9.3 实际源码位置

| 内容 | 路径 |
|---|---|
| 镜像 | `Project/Backend/*/Dockerfile`、`Project/Frontend/Dockerfile` |
| 一台机器全栈 | `deploy/local-demo/docker-compose.demo.yml`、`scripts/demo-up.sh`、`scripts/demo-down.sh`、`deploy/local-demo/README.md` |
| Edge | `deploy/local-demo/edge/nginx.conf` |
| Realm 与用户 | `deploy/local-demo/keycloak/realm-outdoor-trip.json` |
| 种子数据 | `deploy/local-demo/seed/seed.py`（`Demo:` 前缀的 8 个活动） |
| 开发栈 | `Project/docker-compose.yml`（PostgreSQL、Keycloak）、`docs/features/015-group-events-integration-runbook.md` |
| Kubernetes / Helm | `Project/k8s/`、`Project/helm/activity-service/`、`Project/helm/user-service/` |
| 监控 | `Project/observability/`（host Prometheus + Grafana）、`Project/k8s/monitoring/` |
| 部署说明 | `docs/deployment.md` |
| 演示 | `docs/demo-runbook.md` |

### 9.4 重要配置片段

`application.yaml` 的 consumer 参数（环境变量可覆盖）：

```yaml
    consumer:
      batch-size: ${ACTIVITY_REGISTRATION_BATCH_SIZE:10}
      min-idle: ${ACTIVITY_REGISTRATION_MIN_IDLE:30s}
      max-attempts: ${ACTIVITY_REGISTRATION_MAX_ATTEMPTS:5}
      pending-scan-size: 100
      dead-letter-max-length: 10000
```

`nginx.conf`（Demo edge）里 Group Events 的路由，以及兜底规则：

```nginx
    location /api/group-events {
        set $upstream activity-service:8084;
        proxy_pass http://$upstream;
    }

    location /api/ {
        return 404;
    }
```

Redis 的连接与命令超时（`application.yaml`，默认 1s 与 2s）决定了"Redis 暂停时 join 多久返回 503"：`ACTIVITY_REDIS_CONNECT_TIMEOUT`、`ACTIVITY_REDIS_TIMEOUT`。

### 9.5 执行流程走读：从零启动 Local Demo

1. `scripts/demo-up.sh`：检查 Docker → 若没有 `.env.demo` 就从示例复制 → 先启动 `postgres`，必要时补建 `activity_db` → `compose up -d --build --wait`（构建所有镜像；服务有 healthcheck）→ `demo-seed`（profile `seed`）运行 `seed.py`：用 demo-only 的 `demo-seeder` client 做 password grant，经 edge 调用真实 API 创建数据（活动由 `demo-admin` 创建，按 `Demo: ` 前缀幂等）。
2. 访问 `http://localhost:3000`（edge）；登录页在 `http://localhost:8181`（Keycloak）。
3. activity-service 的健康检查是 `wget -q -O /dev/null http://127.0.0.1:8084/actuator/health`（Alpine 镜像用 BusyBox wget）。
4. 停止：`scripts/demo-down.sh`（保留数据）；`--reset` 删除数据（Redis 与 PostgreSQL 一起删，所以保持一致）。

### 9.6 相关测试与检查

- 没有对 edge 配置或 compose 的自动化测试。验证清单在 `docs/deployment.md` 第 9 节；Local Demo 种子脚本会打印创建的活动。
- 指标有测试：`GroupEventRegistrationRecoveryTests.metricsCountFulfillmentFailureCompensationAndLatency`。
- Realm 与 admin 角色：`GroupEventAdminControllerTests`（授权矩阵）；配置名：`AdminRoleConfigurationTests`。

### 9.7 常见故障场景

| 现象 | 处理 |
|---|---|
| 登录页报 redirect 错误 | 导入 realm 后改了端口；`scripts/demo-down.sh --reset` 后重来 |
| activity-service unhealthy | `docker compose ... logs activity-service`；需要 Redis 与 `activity_db` 可达 |
| 老 volume 没有 `demo-admin` / `event-admin` | realm 只导入一次；`--reset`（`deploy/local-demo/README.md` Troubleshooting） |
| 全部 401 | issuer 不匹配（`ACTIVITY_JWT_ISSUER_URI`） |
| 重启后座位计数不对 | Redis 没有持久化或被清空；`docs/deployment.md` 第 5 节：不要 flush，没有自动重建 |
| 多副本时间窗口判断不一致 | 副本时钟需要 NTP 同步（admission 用应用时钟） |
| `/actuator/*` 被公网访问 | edge 不应路由 `/actuator/**` |

### 9.8 面试题（5）

1. **为什么前端镜像在启动时注入 Keycloak 配置，而不是构建时？**
   答：同一镜像用于所有环境，不把环境值烤进 bundle（`Project/Frontend/Dockerfile` 注释）。
2. **liveness 与 readiness 的区别？activity-service 用什么？**
   答：liveness 判断进程是否需要重启，readiness 判断是否能接流量。`management.endpoint.health.probes.enabled: true`，提供 `/actuator/health/liveness` 与 `/readiness`；Kubernetes Deployment 和 Helm chart 用 startup/liveness/readiness 探针。
3. **多副本 activity-service 安全吗？为什么？**
   答：设计上安全：consumer group 保证每个 entry 同一时刻只投给一个 consumer；未完成的 entry 通过 PEL 回收；处理是幂等的。前提：副本时钟 NTP 同步，Redis 是单分片（脚本涉及全局 stream key）。（这是设计与测试推断；真实多副本部署未在仓库中验证。）
4. **Redis 丢数据会怎样？**
   答：排队中的 admission 与座位计数丢失；join 返回 503 `SEAT_COUNTER_NOT_READY`；meta 可从 PostgreSQL 惰性重建，counter 不会自动重建（防止在途 admission 时算错），目前没有运维程序，这是已知缺口。
5. **CI 做了什么，没做什么？**
   答：做：后端 `mvn test`（Testcontainers）、前端 `tsc`/lint/test/build/`npm audit`、两个镜像 build-only。没做：推送镜像、部署、真实栈 E2E；而且该 workflow 目前未在 GitHub 上运行过（`docs/deployment.md` 第 8 节）。

### 9.9 动手练习（break-it）

1. `docker compose ... pause redis` 后在 UI 点 Register，观察 `503 REDIS_ADMISSION_UNAVAILABLE` 与 UI 的 `unknown` 状态；`unpause` 后点 **Check status**（对应 `realRedisPauseShowsTheTimedOutAdmissionStillExecutes`）。**务必 unpause**。
2. 用 `docker compose ... exec activity-service wget -q -O - http://127.0.0.1:8084/actuator/prometheus | grep "^groupevent"`，做一次注册前后对比 `groupevent_admission_total` 等指标的变化（Prometheus 命名会把 `.` 变成 `_`，并给 counter 加 `_total`）。
3. 在 `.env.demo` 把 `DEMO_WEB_PORT` 改成 3001（先 `--reset`），看哪些 URL 需要同步（redirect URI 来自 realm 导入）。
4. 阅读 `Project/k8s/activity-route.yaml`，对照 `nginx.conf`，写出两者在路由前缀上的差异（k8s 只有 `/activity` 与 `/api/group-events`）。
5. 设计一个 Redis counter 修复流程（只写文档不写代码）：如何检测"counter 比 `capacity - seats_taken - 在途`少"，如何用 guarded release 修复，为什么不能直接 `SET`（提示：决策 D8）。

---

## Module 10: Multi-layer read cache (`GET /api/group-events/{id}`)

> Branch `Dev_MultiLayer_Cache`. This module does **not** change the write path of modules 4 to 6: admission is still decided only by Redis Lua and the guarded PostgreSQL UPDATE, and the read cache never takes part in it. The full design, diagrams, decision records, interview questions and exercises are in `docs/MULTI_LAYER_CACHE_DESIGN.md`.

### 10.1 Core concepts

- Four layers: **L0** request scope, **L1** Caffeine, **L2** Redis, **L3** PostgreSQL (authoritative).
- **Cache-aside + single-flight**: when an entry is missing, only one leader per JVM goes to the origin (`LocalSingleFlight`); several instances coordinate through a Redis lock (`SET NX PX` + ownership token).
- **Version fencing**: `group_events.revision` (maintained by a trigger) + the Redis `fence` key + the Lua script `rc-populate.lua`. A rebuild result of an older version can neither overwrite a newer one nor enter Caffeine.
- **Transactional outbox**: a trigger writes `cache_invalidation_outbox` in the same transaction as the change; the relay delivers at least once, and duplicates and reordering are harmless because the operation is monotonic.
- **Bounded staleness**, not strong consistency: the bounds are in section 13 of the design document.

### 10.2 Where the code is

`activity/readcache/` (`EventDetailCache`, `CaffeineEventCache`, `RedisReadCache`, `EventOriginLoader`, `LocalSingleFlight`, `CacheInvalidationRelay`, `CacheInvalidationSubscriber`, `L1Reconciler`, `SeatCountCache`, `EventListCache`), `resources/redis/readcache/*.lua`, `resources/db/migration/V4__event_revision_and_cache_outbox.sql`, and the integration point `activity/service/GroupEventQueryService.get / list`.

### 10.3 Related tests (the test names are the table of contents)

`LocalSingleFlightTests`, `CaffeineEventCacheTests`, `RedisReadCacheIntegrationTests` (real Redis), `EventDetailCacheIntegrationTests` (including `aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine`), `CacheInvalidationIntegrationTests`, `EventRevisionTriggerTests`, `EventListCacheIntegrationTests`, `ReadCacheApiAndAdmissionTests`.

### 10.4 Interview questions (5)

1. Why can a lease lock alone not guarantee that "only one writer fills the cache"? What does the revision do?
2. Why is an outbox more reliable than `AFTER_COMMIT`?
3. Why is L1 invalidation sent over pub/sub rather than a Redis Streams consumer group? What happens when a message is lost?
4. Why is `registeredCount` separated from the metadata cache? What is the upper bound of its freshness?
5. When the cache says `status=OPEN` and admission says `CANCELLED`, which one wins? Which test proves it?

### 10.5 Hands-on exercises (break it)

See section 21 of the design document (shorten the lease, remove the fence check, reverse the order of the watermark update and the delete).

---

## Module 11: Event-driven architecture (Kafka, Debezium CDC, outbox, inbox)

> Branch `Dev_Event_Driven_Architecture`. Like module 10, this module does **not** change admission or the fulfillment write path of modules 4 to 6 in behavior: Redis Lua still decides admission and the guarded PostgreSQL UPDATE still decides the seat. It adds one row to the registration transaction and two asynchronous consumers. Design, diagrams and measured results: `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md`; seven case studies: `docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md`; operations: `docs/EVENT_DRIVEN_RUNBOOK.md`; a short demo: `docs/EVENT_DRIVEN_DEMO_GUIDE.md`.

### 11.1 Core concepts

- **Two pipelines, two abstractions.** Pipeline A is raw change data capture of `group_events` (a technical fact: "this row now has revision R") used only to invalidate caches. Pipeline B is an explicit domain event ("registration R was confirmed") chosen by the application and written to an outbox table.
- **Transactional outbox.** The event is a row in `registration_domain_outbox`, inserted in the same transaction as the seat reservation. A committed transition always has its event; a rolled-back one never does. Debezium only transports the committed row (Outbox Event Router).
- **Change data capture.** PostgreSQL logical decoding (`wal_level=logical`, a publication and a **replication slot** per connector) streams committed changes. The slot is the connector's durable position; PostgreSQL keeps WAL for it until the connector confirms, so a stopped connector makes WAL grow.
- **At-least-once delivery, effectively-once effects.** The outbox, Debezium and Kafka can each repeat a record. The consumer writes an **inbox** row `(consumer, event_id)` in the same transaction as its effect, so a repeat hits the primary key and changes nothing. No global exactly-once claim.
- **Acknowledge after commit.** The Kafka offset is committed only after the database commit (`MANUAL_IMMEDIATE`). A crash before the commit leaves nothing; a crash after the commit but before the ack causes a redelivery that the inbox absorbs.
- **Ordering.** Per registration (the Kafka message key), not global. The projection only moves forward (`WHERE aggregate_version < new`).
- **Versioned fence for CDC invalidation.** The consumer raises the Redis fence monotonically (`rc-invalidate.lua`), so duplicates, older revisions and replays are harmless, and a stale cache rebuild is rejected (module 10).
- **Dead-letter topics.** Malformed, unsupported-schema and exhausted-retry records go to a `.DLT` topic with key, bytes and headers kept.
- **Redis Streams stay.** The internal work queue of modules 4 to 6 is unchanged; Kafka is the cross-service transport (ADR-1).

### 11.2 Where the code is

- Producer side, `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/` (`DomainOutboxRecorder`, `DomainOutboxWriter`, `DomainOutboxMaintenance`, `RegistrationEventEnvelope`); call sites in `service/RegistrationFulfillmentService.fulfill` and `service/EventRegistrationService.cancel`; migration `resources/db/migration/V5__registration_domain_outbox.sql`.
- Pipeline A consumer, `.../activity/cdc/` (`CdcCacheInvalidationConsumer`, `DebeziumChangeParser`, `CdcConsumerConfiguration` with the error handler and DLT, `CdcMetrics`); the mode gate and trim in `readcache/CacheInvalidationRelay`.
- Pipeline B consumer, `Project/Backend/notification-service/` (`consumer/InboxEventProcessor`, `RegistrationEventListener`, `FailureClassifier`, `DltRecoverer`; `event/EventParser`; migration `V1__inbox_projection_notification_intents.sql`).
- Infrastructure, `deploy/event-driven/` (compose overlay, connector JSON, `postgres/init-cdc.sql`), `scripts/events-up.sh`, `events-down.sh`, `events-verify.sh`.
- Observability, `deploy/perf-lab/grafana/event_dashboards.py` (dashboards 07 to 10), `deploy/event-driven/prometheus/alerts.yml`.
- Lab, `perf-lab/server/scenarios/events-*.js` (E01 to E18), `perf-lab/ui/` (Event-driven section).

### 11.3 Walkthrough: one registration to one notification intent

1. The user's admission passes the Redis Lua script; the work item sits in the Redis Stream.
2. `fulfill` opens one transaction: insert the registration, `tryReserveSeat` (conditional UPDATE), `confirm`, and `domainOutbox.recordConfirmed(...)` inserts the outbox row. Commit.
3. The commit writes WAL. Debezium (`otc-domain-outbox`, slot `dbz_outbox_slot`) reads the INSERT and the Outbox Event Router publishes it to `events.Registration` keyed by the registration id.
4. `notification-service` reads the record, parses the envelope (unknown schema versions go to the DLT), and in one transaction inserts the inbox row, upserts the projection and inserts the intent. Commit, then acknowledge the offset.
5. In parallel, the same registration also updated `group_events.seats_taken`; the CDC connector captured that change and the cache consumer dropped it as `irrelevant` because the revision did not move.

### 11.4 Related tests and experiments

Java: `DomainOutboxIntegrationTests`, `DomainOutboxDisabledTests`, `RegistrationEnvelopeContractTests`, `CdcApplyTests`, `DebeziumChangeParserTests`, `CdcKafkaConsumerTests`, `CdcBothModeIdempotenceTests`, `CdcDeadLetterFailureTests`, `InvalidationModeConfigurationTests`, `CacheInvalidationRelayModeTests` (activity-service); `InboxEventProcessorTest`, `KafkaConsumerIntegrationTest`, `FailureClassifierTest`, `EventParserTest`, `FaultInjectorTest`, `LabEndpointsTest` (notification-service). Lab experiments E01 to E18 (matrix and run ids in Part III of the design document) are the evidence for every claim; failed and inconclusive runs are kept.

### 11.5 Interview questions (6)

1. Why does a direct "commit, then publish to Kafka" lose events, and exactly how did experiment E14 show it? Why does the outbox not?
2. A consumer is killed after its database commit but before the acknowledgement. What happens, which table decides, and which experiment proves it?
3. What does a replication slot do, and why can a stopped connector fill the disk? What bounds it here, and what is the cost of the bound?
4. Why did experiment E15 end INCONCLUSIVE? What is the one thing it did show, and what would you say to someone who asks "is CDC faster?"
5. Why is a Kafka consumer group the wrong tool for invalidating every replica's Caffeine, and what does the design do instead?
6. A connector reports RUNNING but nothing arrives on the topic. How do you check, what do you do, and what was the real incident in this project?

### 11.6 Hands-on exercises (break it, in a scratch environment)

1. Remove the `ON CONFLICT DO NOTHING` inbox insert (or the primary key) in a local copy and run E04: which numbers change?
2. Move `acknowledge()` before the transaction commit and run E05: what is now lost?
3. Make the outbox insert happen after the seat transaction commits and re-run E14's outbox variant with failures injected.
4. Pause the `otc-cache-cdc` connector for two minutes during writes and watch dashboard 08 (slot lag, retained WAL) and the `KafkaConnectorDown` alert, then resume. Never drop the slot.
5. Publish a record with `schemaVersion: 99` through the lab endpoint and follow it to the DLT (E13), then explain why the consumer does not retry it.
