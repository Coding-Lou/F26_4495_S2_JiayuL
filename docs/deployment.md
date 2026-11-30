# Deployment

How Outdoor Trip Companion, including FEATURE-015 Group Events, is packaged and what a deployment needs. Branch `Dev_Capstone_Final`.

**No cloud resources were provisioned or modified while writing this document or the files it describes.** Nothing was built, pushed, applied, or deployed. Sections 1 and 2 say what exists in the repository; everything labelled *recommendation* is a proposal, not an existing resource.

## 1. What exists in the repository

| Item | Where | Notes |
|---|---|---|
| Service images | `Project/Backend/<service>/Dockerfile` (user, trail, recommendation, memory, plan, activity) and `Project/Frontend/Dockerfile` | One image per service; no environment baked in. The frontend image reads `KEYCLOAK_URL`, `KEYCLOAK_REALM`, `KEYCLOAK_CLIENT_ID` at container start and serves static files on 8080 |
| Local Demo (Docker only, one machine) | `deploy/local-demo/`, `scripts/demo-up.sh`, `scripts/demo-down.sh` | The reference wiring of every service, Keycloak, PostgreSQL, Redis, and an nginx **edge** that plays the Ingress role. Includes the Group Events seed |
| Kubernetes manifests (local kind cluster) | `Project/k8s/` | Namespace `outdoor`. `activity-service` Deployment, Service, HPA, `HTTPRoute`; `outdoor-gateway` Gateway (`gatewayClassName: cloud-provider-kind`); `postgres` Service and init ConfigMap only (**no PostgreSQL workload**); `redis` StatefulSet (local only); `activity-service-config` ConfigMap. No manifests for the other services or the frontend |
| Helm charts | `Project/helm/activity-service/`, `Project/helm/user-service/` | Generated chart skeletons; the activity chart is configured for Group Events (env, Secret reference, probes, `/api/group-events` route) |
| Monitoring | `Project/k8s/monitoring/` (kube-prometheus-stack values for kind, a `ServiceMonitor`), `Project/observability/` (host Prometheus and Grafana, activity dashboard) | activity-service is scraped at `/actuator/prometheus` in both |
| CI | `.github/workflows/ci.yml` | Test and build only (section 8) |

**AWS.** The commit "Prepare the aws deployment" (`41c78a2`) contains only the Kubernetes manifests above, the kind monitoring values, and Prometheus settings in `activity-service`. **The repository contains no AWS infrastructure**: no Terraform, CDK, CloudFormation, ECS, EKS, ECR, RDS, ElastiCache, or API Gateway definition, and no AWS account, region, or credential. `memory-service` has S3 photo-storage code (`MEMORY_STORAGE_TYPE=s3`, `MEMORY_S3_BUCKET`, `MEMORY_S3_REGION`), but no bucket exists. `api-gateway` (8080) is an empty Spring shell with no routes, security, or CORS, and is not used. Production routing for every service is a deployment task that is still open.

## 2. Architecture a deployment needs (recommendation where marked)

```text
browser ── one origin (HTTPS) ──► edge: Ingress / Gateway API / ALB / CloudFront
                                   /api/planner, /api/recommendations/pack ─► recommendation-service :8083 ─► OpenAI, Open-Meteo
                                   /api/trails ────────────────────────────► trail-service :8082 (PostGIS)
                                   /api/users/me/gear ─────────────────────► user-service :8081
                                   /api/memories ──────────────────────────► memory-service :8085 ─► photo storage (local volume or S3)
                                   /api/plans ─────────────────────────────► plan-service :8086
                                   /api/group-events ──────────────────────► activity-service :8084 ─► Redis, PostgreSQL, trail-service
                                   /*  ────────────────────────────────────► frontend (static) :8080
                                   any other /api/ ───────────────────────► 404
browser ── redirect (Authorization Code + PKCE) ──► Keycloak (realm outdoor-trip)
```

Services validate Keycloak JWTs themselves; the edge does not authenticate. Databases: `user_db`, `trail_db` (PostGIS), `memory_db`, `plan_db`, `activity_db` (Flyway creates every schema; a database must exist and be empty or migrated). Per-service databases on one PostgreSQL server are what the repository assumes.

*Recommendation, not in the repository:* on AWS this maps to ECR (images), ECS Fargate or EKS (services), RDS for PostgreSQL with the PostGIS extension (trail-service needs it), a Redis with persistence (section 5), S3 for Memory photos, an Application Load Balancer with path rules as in section 6, and Keycloak run as its own service (the Local Demo and development use the Keycloak 26.7.4 image). None of this has been designed in detail or created.

## 3. Build, tag, and push images

Prerequisites: Docker with BuildKit (the Dockerfiles use `RUN --mount=type=cache`), a registry that you own (for AWS: an ECR repository per image, the AWS CLI configured for your account), and network access to Maven Central and npm. The repository supplies none of: an account, region, registry, or credentials. Placeholders below are yours to fill in.

```bash
export REGISTRY=<account-id>.dkr.ecr.<region>.amazonaws.com   # or any registry
export TAG=$(git rev-parse --short HEAD)

# once per ECR registry session (AWS example)
aws ecr get-login-password --region <region> | docker login --username AWS --password-stdin "$REGISTRY"

for svc in user-service trail-service recommendation-service memory-service plan-service activity-service; do
  docker build -t "outdoor/$svc:$TAG" "Project/Backend/$svc"
  docker tag  "outdoor/$svc:$TAG" "$REGISTRY/outdoor/$svc:$TAG"
  docker push "$REGISTRY/outdoor/$svc:$TAG"
done
docker build -t "outdoor/frontend:$TAG" Project/Frontend
docker tag  "outdoor/frontend:$TAG" "$REGISTRY/outdoor/frontend:$TAG"
docker push "$REGISTRY/outdoor/frontend:$TAG"
```

(An ECR repository named `outdoor/<service>` must exist before the push.) Use an immutable tag such as the commit hash; the manifests and chart in the repository still reference `outdoor/activity-service:metrics-v1`, a local kind image: set `image.repository` and `image.tag` (Helm) or the Deployment `image` for your registry. CI builds `activity-service` and the frontend image without pushing (section 8).

## 4. Environment variables per service (names only)

Spring Boot relaxed binding applies: any property can be set as an environment variable (`SPRING_DATASOURCE_URL`, and so on). Secrets belong in a secret store (Kubernetes Secret, AWS Secrets Manager), never in this repository.

| Service | Variables |
|---|---|
| all Spring services except activity | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `SPRING_DATASOURCE_URL` (needed for trail-service, whose URL is fixed to localhost in its yaml), `SPRING_SECURITY_OAUTH2_RESOURCESERVER_JWT_ISSUER_URI`, `SPRING_SECURITY_OAUTH2_RESOURCESERVER_JWT_JWK_SET_URI` (when keys are fetched from an internal address, as in the Local Demo) |
| recommendation-service | `SERVICES_TRAIL_BASE_URL`, `SERVICES_USER_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL` (optional), `WEATHER_BASE_URL` (optional) |
| memory-service | `TRAIL_SERVICE_BASE_URL`, `MEMORY_STORAGE_TYPE` (`local` or `s3`), `MEMORY_STORAGE_LOCAL_ROOT`, `MEMORY_STORAGE_LOCAL_SIGNING_SECRET`, `MEMORY_STORAGE_LOCAL_PUBLIC_BASE_URL`, `MEMORY_S3_BUCKET`, `MEMORY_S3_REGION` (S3 credentials come from the AWS SDK default credential chain; confirm against the code when an S3 deployment is built) |
| plan-service | `TRAIL_SERVICE_BASE_URL` |
| activity-service | `ACTIVITY_DB_URL`, `ACTIVITY_DB_USERNAME`, `ACTIVITY_DB_PASSWORD` (default to `POSTGRES_USER` / `POSTGRES_PASSWORD`), `ACTIVITY_REDIS_HOST`, `ACTIVITY_REDIS_PORT`, `ACTIVITY_REDIS_CONNECT_TIMEOUT`, `ACTIVITY_REDIS_TIMEOUT`, `TRAIL_SERVICE_BASE_URL`, `ACTIVITY_JWT_ISSUER_URI`, `ACTIVITY_JWT_JWK_SET_URI`, `ACTIVITY_ADMIN_ROLE` (default `event-admin`), `ACTIVITY_REGISTRATION_POLLER_ENABLED`, `ACTIVITY_REGISTRATION_BATCH_SIZE`, `ACTIVITY_REGISTRATION_MIN_IDLE`, `ACTIVITY_REGISTRATION_MAX_ATTEMPTS` (meaning: `docs/features/015-registration-reliability.md` section 5) |
| frontend | `KEYCLOAK_URL`, `KEYCLOAK_REALM`, `KEYCLOAK_CLIENT_ID` (public values) |

Token issuer: the `iss` claim of a browser token must equal the configured issuer exactly, while signing keys may be fetched from an internal address (`..._JWK_SET_URI`). A mismatch gives `401` on every call.

In the Kubernetes path the activity-service variables come from the ConfigMap `activity-service-config` (`Project/k8s/activity-config.yaml`; its issuer defaults are development values to be replaced) and the Secret `activity-service-secrets` (keys `db-username`, `db-password`, created by you):

```bash
kubectl -n outdoor create secret generic activity-service-secrets \
  --from-literal=db-username=<user> --from-literal=db-password=<password>
```

## 5. Redis and Group Events

Redis (7 or later; the admission scripts are Lua) holds, per event, the seat counter `groupevent:{id}:seats`, the admitted set, the meta hash, plus the registration stream `groupevent:registrations` (consumer group `group-event-registration`) and a dead-letter stream. PostgreSQL stays authoritative for registrations, but a registration that was admitted and not yet written exists **only in Redis**.

Assumptions and recommendations:

- **Persistence.** Run Redis with append-only persistence (`appendonly yes`, `appendfsync everysec` is a reasonable default); the Local Demo and `Project/k8s/redis.yaml` do exactly this. Losing Redis data loses queued admissions and the seat counters. Joins to an existing event then answer `503 SEAT_COUNTER_NOT_READY` until its counter is restored; the repository contains no automatic rebuild (counters are deliberately never rebuilt blindly while admissions are in flight), so this needs an operator procedure that does not exist yet.
- **Managed Redis.** For AWS, check at provisioning time which engine gives the durability you need: ElastiCache replication with Multi-AZ failover can still lose the last writes, and AOF persistence is not available on every ElastiCache version; Amazon MemoryDB is the durable-by-design option. These are properties of the AWS products to verify, not tested here. Use a single-shard (non-cluster) Redis: the admission script touches the per-event keys and the global stream key `groupevent:registrations` in one call, which Redis Cluster refuses across hash slots.
- **Never flush or recreate Redis** on a live deployment without reconciling it against `activity_db`.
- **Replicas.** Several activity-service replicas are safe: the stream uses a consumer group and unfinished entries are reclaimed. Keep the clocks NTP-synchronised (the admission window uses the application clock).
- **Network.** Redis is reachable only from activity-service; no public endpoint, TLS and authentication when it is managed (the service properties for a Redis password or TLS are not defined in `application.yaml` today; add them before using an authenticated Redis).

## 6. Routing rules (edge, Ingress, Gateway, or API Gateway)

The browser and the API share one origin. Match by path prefix, longest first; services must not be reachable from the browser by any other path.

| Path prefix | Service | Port |
|---|---|---:|
| `/api/planner` | recommendation-service | 8083 |
| `/api/recommendations/pack` | recommendation-service | 8083 |
| `/api/trails` | trail-service | 8082 |
| `/api/users/me/gear` | user-service | 8081 |
| `/api/memories` | memory-service | 8085 |
| `/api/plans` | plan-service | 8086 |
| `/api/group-events` | activity-service | 8084 |
| any other `/api/` | none: answer `404` | |
| `/` (everything else) | frontend | 8080 |

Never route `/actuator/**`. Proxy timeouts: 120 s for the planner (several weather lookups), request body up to about 12 MB for Memory photo uploads (the 10 MB file limit plus multipart overhead). Reference implementations: `deploy/local-demo/edge/nginx.conf` (same rules, nginx) and `Project/Frontend/vite.config.ts` (development). In Kubernetes only the activity route exists (`Project/k8s/activity-route.yaml`, prefixes `/activity` and `/api/group-events`); routes for the other services must be added when they are deployed.

**CORS: none.** The frontend and every API are served from one origin, so no service enables CORS and none must be opened (no wildcard origins). The only CORS setting in the repository is trail-service's development origin `http://localhost:5173`, which is irrelevant behind the edge. If a deployment ever puts the API on a different origin, that is a design change that needs its own decision.

Authorization for Group Events: every endpoint needs a valid token; `POST /api/group-events` and `POST /api/group-events/{id}/cancel` additionally need the realm role `event-admin` (`403` otherwise). The product has no create form: events are created by an admin through the API (or the Local Demo seed).

## 7. Keycloak: the `event-admin` realm role

Keycloak realm `outdoor-trip`, public client `outdoor-web` (Authorization Code + PKCE S256, standard flow only). The repository has no production realm export. For a real deployment:

1. Add the production origin to the `outdoor-web` client: redirect URIs `<origin>/auth/callback` and `<origin>/silent-check-sso.html`, post-logout `<origin>/`, web origin `<origin>`.
2. Realm roles, create role `event-admin`.
3. Assign it only to the people who may create or cancel events: Users, the user, Role mapping, assign role. Do not assign it to default roles or to registering users.
4. Confirm the access token carries it: decode a token (never paste real tokens into tickets) and check `realm_access.roles` contains `event-admin`. The standard `roles` client scope puts it there; if it was removed from `outdoor-web`, add it back.

The Local Demo realm (`deploy/local-demo/keycloak/realm-outdoor-trip.json`) already defines the role and a `demo-admin` user holding it; `demo` and `demo2` do not hold it. The demo-only `demo-seeder` client uses the password grant to sign in as those users; it must never exist in a real realm. A realm is imported once: an older Local Demo volume needs `scripts/demo-down.sh --reset` to gain the role.

## 8. Health checks, metrics, and CI

- activity-service: `GET /actuator/health` (database, Redis, application), `/actuator/health/liveness`, `/actuator/health/readiness` (probes enabled), `/actuator/prometheus`. All four are unauthenticated; do not expose them through the edge. The Kubernetes Deployment and the Helm chart use liveness, readiness, and a startup probe on them. Local Demo checks `/actuator/health` with the image's BusyBox `wget`.
- Other services publish `health` and `prometheus` through actuator in their yaml; the Local Demo uses TCP checks for them. Confirm the endpoint on each image before using HTTP probes.
- Business metrics for Group Events (`groupevent.*`) are listed in `docs/features/015-registration-reliability.md` section 8; they carry no event or user identifiers as tags.
- CI (`.github/workflows/ci.yml`, on pull requests and pushes to `Dev_Capstone_Final` and `main`): backend `mvn -B test` for all modules (a PostGIS service container with throwaway CI-only credentials serves trail-service; the other modules use Testcontainers on the runner's Docker); frontend `npm ci`, `tsc -b`, lint, test, build, then `npm audit --omit=dev --audit-level=high`; Docker build-only of `activity-service` and the frontend. No secrets, no registry login, no deployment. It has not been executed on GitHub yet.

## 9. Verification checklist

After a deployment (or the Local Demo, `scripts/demo-up.sh`, application at `http://localhost:3000`):

1. Every pod or container is healthy; activity-service `/actuator/health` returns `UP` (Redis and database included).
2. Through the edge: `GET /api/trails` returns the 8 curated trails without a token; `GET /api/group-events` without a token returns `401`; any unlisted `/api/...` path returns `404`; `/actuator/health` through the public origin returns the application shell or `404`, never a health body.
3. Sign in as a normal user, then `GET /api/group-events?scope=all` returns events; `POST /api/group-events` with that user's token returns `403`.
4. Sign in as an `event-admin`: `POST /api/group-events` returns `201` for a future event on a curated trail; `POST /api/group-events/{id}/cancel` returns `204`, repeatable.
5. Join: `POST /api/group-events/{id}/registrations` returns `202 QUEUED`; `GET .../registrations/me` becomes `CONFIRMED` within a few seconds (this proves the Redis stream consumer and PostgreSQL).
6. Capacity: on a capacity-1 event two users join at once: exactly one is confirmed, the other gets `409 FULL`.
7. A not-yet-open, a closed, and a cancelled event answer `409 NOT_OPEN`, `409 CLOSED`, `409 CANCELLED` to a join.
8. Restart activity-service (and, if persistence is claimed, Redis): confirmed registrations are still reported, and the seat counter `groupevent:{id}:seats` plus `seats_taken` in `activity_db` agree.
9. Prometheus shows the activity-service target up; no CORS headers are required for any browser call.
10. Local Demo only: `scripts/demo-up.sh` ends with the seed printing the "Demo:" events (open, capacity 2, capacity 1, full, not open, closed, cancelled); running it again creates nothing new.

## 10. What a human must supply

Cloud account, region, and credentials; a registry; DNS name and TLS certificate for the single origin; PostgreSQL with PostGIS and the five databases; a Redis with persistence; a Keycloak with the production realm and the `event-admin` role; the S3 bucket and permissions for Memory photos (or a persistent volume with `MEMORY_STORAGE_TYPE=local`); `OPENAI_API_KEY`; the routes of section 6 for every service; and secrets for the services (section 4). Production hardening that is not done: authenticated or TLS Redis, secret management, trail-service stack traces in error bodies, and the missing Redis counter-repair procedure.
