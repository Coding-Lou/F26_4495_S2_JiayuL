# Learning-content coverage matrix

Generated from the merged content bundles and the source snapshot a835906 (Dev_Event_Driven_Architecture), indexed 2026-12-05T08:37:48.942Z.

| Module | Lessons (core / concept) | Est. minutes | Quiz + interview questions | Source excerpts used | Test walkthrough links | Exercises | Playgrounds |
|---|---|---|---|---|---|---|---|
| M00 Project Orientation | 4 (1 / 3) | 140 | 14 | 7 | 5 | 0 | 3 |
| M01 Java Fundamentals Through the Project | 6 (0 / 6) | 235 | 16 | 23 | 0 | 0 | 0 |
| M02 Java Concurrency and the JVM | 8 (1 / 7) | 325 | 21 | 23 | 9 | 1 | 4 |
| M03 Spring Boot and REST APIs | 5 (1 / 4) | 215 | 17 | 27 | 9 | 0 | 2 |
| M04 PostgreSQL and Transactions | 7 (4 / 3) | 370 | 26 | 20 | 23 | 2 | 1 |
| M05 Redis Fundamentals and Atomic Admission | 5 (4 / 1) | 260 | 24 | 19 | 19 | 1 | 2 |
| M06 Redis Streams and Async Fulfillment | 6 (5 / 1) | 290 | 22 | 22 | 25 | 1 | 1 |
| M07 Registration Reliability | 7 (7 / 0) | 370 | 29 | 28 | 35 | 2 | 1 |
| M08 Multi-layer Cache | 7 (6 / 1) | 300 | 21 | 20 | 28 | 0 | 1 |
| M09 Single-flight and Distributed Locking | 5 (5 / 0) | 230 | 16 | 15 | 17 | 2 | 2 |
| M10 Version Fencing and Cache Consistency | 6 (6 / 0) | 290 | 20 | 20 | 29 | 1 | 2 |
| M11 Kafka | 6 (5 / 1) | 305 | 18 | 19 | 16 | 1 | 3 |
| M12 PostgreSQL WAL and Debezium CDC | 5 (4 / 1) | 265 | 14 | 20 | 16 | 0 | 2 |
| M13 Transactional Outbox and Inbox | 6 (6 / 0) | 315 | 21 | 24 | 27 | 2 | 3 |
| M14 Testing Engineering | 6 (3 / 3) | 330 | 23 | 35 | 30 | 2 | 4 |
| M15 Observability and Performance | 6 (1 / 5) | 265 | 17 | 17 | 9 | 0 | 2 |
| M16 Production Engineering | 5 (0 / 5) | 225 | 14 | 21 | 5 | 0 | 0 |
| M17 System Design and Interview Preparation | 4 (1 / 3) | 235 | 14 | 8 | 5 | 0 | 3 |

## Totals

| Item | Count |
|---|---|
| Modules | 18 |
| Lessons | 104 |
| Core lessons (all 15 steps) | 60 |
| Questions in the bank | 406 |
| Open interview questions | 119 |
| Flashcards | 147 |
| Glossary terms | 161 |
| Coding exercises | 15 |
| Test walkthroughs | 98 |
| Tests indexed | 1179 |
| Source references resolved | 733 |
| Experiment notes | 38 |
| Recorded scenarios | 38 |
| Recorded runs | 148 |
| Dashboard notes | 10 |
| Troubleshooting drills | 7 |
| Resume claims | 6 |
| Resume follow-up questions | 101 |
| Case studies | 15 |
| Mock interview modes | 6 |
| Incident drills | 11 |
| English coach topics | 17 |
| Architecture diagrams | 19 |
| Simulations | 12 |
| Learning plans | 4 |

## Recorded scenario status (latest run)

S01 PASS · S02 PASS · S03 PASS · S04 PASS · S05 PASS · S06 PASS · S07 PASS · S08 PASS · C01 PASS · C02 PASS · C03 PASS · C04 INCONCLUSIVE · C05 PASS · C06 PASS · C07 PASS · C08 PASS · C09 INCONCLUSIVE · C10 PASS · C11 PASS · C12 PASS · E01 PASS · E02 PASS · E03 PASS · E04 PASS · E09 PASS · E10 PASS · E11 PASS · E13 PASS · E12 PASS · E14 PASS · E05 PASS · E06 PASS · E07 PASS · E17 PASS · E08 PASS · E18 PASS · E16 PASS · E15 INCONCLUSIVE

## Repository test inventory by module

| Module | Tests |
|---|---|
| activity-service | 465 |
| api-gateway | 1 |
| memory-service | 88 |
| notification-service | 63 |
| plan-service | 43 |
| recommendation-service | 110 |
| trail-service | 27 |
| user-service | 21 |
| perf-lab | 95 |
| frontend | 266 |

## Source files referenced (excerpt count)

- `.github/workflows/ci.yml` (2)
- `Project/Backend/activity-service/Dockerfile` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/ActivityServiceApplication.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/CdcCacheInvalidationConsumer.java` (11)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/CdcConsumerConfiguration.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/CdcInvalidationHealthIndicator.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/CdcMetrics.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/CdcModeCondition.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/ChangeEvent.java` (4)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/cdc/DebeziumChangeParser.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/config/ClockConfig.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/config/SecurityConfig.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/controller/GroupEventController.java` (11)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/controller/GroupEventExceptionHandler.java` (8)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/dto/CreateGroupEventRequest.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/dto/MyRegistrationStatusResponse.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/dto/PageResponse.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/entity/EventRegistration.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/entity/GroupEvent.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/entity/RegistrationFailureReason.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/entity/RegistrationStatus.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/DomainOutboxMaintenance.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/DomainOutboxMetrics.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/DomainOutboxRecorder.java` (8)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/DomainOutboxWriter.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/RegistrationEventEnvelope.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/events/RegistrationEventType.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/ConsumerFaultGate.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/ConsumerFaultMode.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/EventsLabController.java` (5)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/PerfLabFaultSwitch.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheEnvelope.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheInvalidationRelay.java` (12)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheInvalidationSubscriber.java` (4)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheKeys.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheLabControls.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheOriginSaturatedException.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CaffeineEventCache.java` (12)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/EnvelopeCodec.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/EventDetailCache.java` (27)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/EventDetailStatic.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/EventListCache.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/EventOriginLoader.java` (10)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/L1Reconciler.java` (5)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/LocalSingleFlight.java` (9)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/PopulateResult.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/ReadCacheConfig.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/ReadCacheMetrics.java` (4)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/ReadCacheProperties.java` (4)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/RebuildWaitTimeoutException.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/RedisReadCache.java` (22)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/RequestScopedCache.java` (4)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/SeatCountCache.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/AdmissionResult.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventRegistrationConsumer.java` (44)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventRegistrationPoller.java` (5)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventSeatStore.java` (23)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/GroupEventStreamMetrics.java` (6)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/redis/RegistrationConsumerProperties.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/repository/EventRegistrationRepository.java` (5)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/repository/GroupEventRepository.java` (9)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/security/KeycloakRealmRolesConverter.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/security/RestAccessDeniedHandler.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/AdmissionOutcome.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventJoinReason.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationException.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventRegistrationService.java` (28)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/EventScope.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/GroupEventAdminService.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/GroupEventQueryService.java` (3)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/GroupEventService.java` (4)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/ReadQueries.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/ReadRequestValidationException.java` (1)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/RedisAdmissionUnavailableException.java` (2)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/RegistrationFulfillmentService.java` (14)
- `Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/SeatCounterNotReadyException.java` (2)
- `Project/Backend/activity-service/src/main/resources/application.yaml` (29)
- `Project/Backend/activity-service/src/main/resources/db/migration/V1__create_group_events.sql` (2)
- `Project/Backend/activity-service/src/main/resources/db/migration/V2__event_registrations.sql` (8)
- `Project/Backend/activity-service/src/main/resources/db/migration/V3__registration_failure_reason.sql` (2)
- `Project/Backend/activity-service/src/main/resources/db/migration/V4__event_revision_and_cache_outbox.sql` (8)
- `Project/Backend/activity-service/src/main/resources/db/migration/V5__registration_domain_outbox.sql` (7)
- `Project/Backend/activity-service/src/main/resources/redis/admit-group-event.lua` (8)
- `Project/Backend/activity-service/src/main/resources/redis/load-group-event-meta.lua` (2)
- `Project/Backend/activity-service/src/main/resources/redis/readcache/rc-init-fence.lua` (4)
- `Project/Backend/activity-service/src/main/resources/redis/readcache/rc-invalidate.lua` (4)
- `Project/Backend/activity-service/src/main/resources/redis/readcache/rc-populate.lua` (5)
- `Project/Backend/activity-service/src/main/resources/redis/readcache/rc-unlock.lua` (5)
- `Project/Backend/activity-service/src/main/resources/redis/release-and-ack-group-event.lua` (5)
- `Project/Backend/activity-service/src/main/resources/redis/release-group-event.lua` (3)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/controller/GroupEventAmbiguousAdmissionTests.java` (3)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/controller/GroupEventRedisUnavailableControllerTests.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/readcache/LocalSingleFlightTests.java` (3)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/redis/GroupEventObservabilityTests.java` (2)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/redis/GroupEventRegistrationConcurrencyTests.java` (4)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/redis/GroupEventSeatStoreTests.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/redis/PerfLabConsumerFaultTests.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/service/EventRegistrationGateTests.java` (4)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/service/GroupEventServiceTests.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/support/AbstractIntegrationTest.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/support/Eventually.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/support/TestKafka.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/support/TestPostgres.java` (1)
- `Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/support/TestRedis.java` (1)
- `Project/Backend/api-gateway/src/main/java/com/jay/outdoor/gateway/ApiGatewayApplication.java` (1)
- `Project/Backend/api-gateway/src/main/resources/application.yaml` (2)
- `Project/Backend/memory-service/src/main/resources/application.yaml` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/config/KafkaConsumerConfig.java` (6)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/config/NotificationProperties.java` (2)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/config/TopicProvisioner.java` (3)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/ConsumerMetrics.java` (2)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/ConsumerRebalanceMetrics.java` (2)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/ConsumerStrategy.java` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/DltRecoverer.java` (2)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/FailureClassifier.java` (4)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/InboxEventProcessor.java` (12)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/InboxMaintenance.java` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/RegistrationEventListener.java` (6)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/event/EventEnvelope.java` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/event/EventParser.java` (3)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/event/EventType.java` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/DltReplayService.java` (3)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/FaultInjector.java` (2)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/FaultMode.java` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/ProcessHalter.java` (1)
- `Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/UnsafeLabRepository.java` (1)
- `Project/Backend/notification-service/src/main/resources/application.yaml` (10)
- `Project/Backend/notification-service/src/main/resources/db/migration/V1__inbox_projection_notification_intents.sql` (4)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/integration/AbstractKafkaTest.java` (2)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/integration/KafkaConsumerIntegrationTest.java` (4)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/integration/KafkaUnavailableTest.java` (1)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/lab/FaultInjectorTest.java` (1)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/support/Eventually.java` (1)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/support/SimulatedHalt.java` (1)
- `Project/Backend/notification-service/src/test/java/com/jay/outdoor/notification/support/TestHalterConfig.java` (1)
- `Project/Backend/plan-service/src/main/resources/application.yaml` (1)
- `Project/Backend/pom.xml` (1)
- `Project/Backend/recommendation-service/src/main/resources/application.yml` (1)
- `Project/Backend/trail-service/src/main/resources/application.yml` (1)
- `Project/Backend/trail-service/src/test/java/com/jay/outdoor/trail/controller/TrailPublicApiTest.java` (1)
- `Project/Backend/user-service/src/main/resources/application.yaml` (1)
- `Project/Backend/user-service/src/test/java/com/jay/outdoor/user/service/GearServiceTest.java` (1)
- `Project/Frontend/Dockerfile` (1)
- `Project/Frontend/e2e/group-events/run.mjs` (2)
- `Project/Frontend/src/features/auth/authSession.ts` (2)
- `Project/Frontend/src/features/events/model/pollSchedule.ts` (1)
- `Project/Frontend/src/features/events/model/registrationMachine.ts` (1)
- `Project/Frontend/src/services/apiClient.ts` (1)
- `Project/Frontend/vite.config.ts` (2)
- `Project/docker-compose.yml` (1)
- `Project/helm/activity-service/values.yaml` (1)
- `Project/k8s/activity-deployment.yaml` (3)
- `Project/k8s/activity-hpa.yaml` (2)
- `Project/k8s/activity-route.yaml` (1)
- `Project/k8s/gateway.yaml` (1)
- `Project/k8s/monitoring/activity-service-servicemonitor.yaml` (1)
- `Project/k8s/postgres.yaml` (1)
- `Project/k8s/redis.yaml` (1)
- `Project/observability/compose.yaml` (1)
- `Project/observability/prometheus.yml` (1)
- `deploy/event-driven/connectors/otc-cache-cdc.json` (3)
- `deploy/event-driven/connectors/otc-domain-outbox.json` (6)
- `deploy/event-driven/docker-compose.events.yml` (12)
- `deploy/event-driven/kafka/create-topics.sh` (4)
- `deploy/event-driven/postgres/init-cdc.sql` (4)
- `deploy/event-driven/prometheus/alerts.yml` (13)
- `deploy/event-driven/samples/cdc-group-events-update-revision.json` (1)
- `deploy/event-driven/samples/cdc-group-events-update-seats.json` (1)
- `deploy/event-driven/samples/registration-outbox-message.json` (1)
- `deploy/local-demo/docker-compose.demo.yml` (4)
- `deploy/local-demo/edge/nginx.conf` (4)
- `deploy/local-demo/keycloak/realm-outdoor-trip.json` (1)
- `deploy/perf-lab/docker-compose.perf.yml` (5)
- `deploy/perf-lab/grafana/provisioning/dashboards/dashboards.yml` (1)
- `deploy/perf-lab/postgres-exporter/queries.yaml` (6)
- `deploy/perf-lab/prometheus/prometheus.yml` (2)
- `docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md` (2)
- `docs/EVENT_DRIVEN_RUNBOOK.md` (1)
- `docs/MULTI_LAYER_CACHE_DESIGN.md` (1)
- `docs/PRODUCT_REQUIREMENTS.md` (2)
- `docs/deployment.md` (2)
- `docs/engineering-decisions.md` (2)
- `perf-lab/k6/s04.js` (2)
- `perf-lab/server/lib/stats.js` (1)
- `perf-lab/server/scenarios/cache-a.js` (6)
- `perf-lab/server/scenarios/cache-b.js` (6)
- `perf-lab/server/scenarios/events-a.js` (3)
- `perf-lab/server/scenarios/events-b.js` (4)
- `perf-lab/server/scenarios/events-c.js` (3)
- `perf-lab/server/scenarios/events-d.js` (3)
- `perf-lab/server/scenarios/events-e.js` (2)
- `perf-lab/server/scenarios/events-f.js` (1)
- `perf-lab/server/scenarios/events-g.js` (1)
- `perf-lab/server/scenarios/events-h.js` (1)
- `perf-lab/server/scenarios/s01.js` (1)
- `perf-lab/server/scenarios/s02.js` (1)
- `perf-lab/server/scenarios/s03.js` (1)
- `perf-lab/server/scenarios/s04.js` (1)
- `perf-lab/server/scenarios/s05.js` (1)
- `perf-lab/server/scenarios/s06.js` (1)
- `perf-lab/server/scenarios/s07.js` (1)
- `perf-lab/server/scenarios/s08.js` (1)
- `perf-lab/server/test/verifier.test.js` (1)
- `scripts/events-up.sh` (1)
