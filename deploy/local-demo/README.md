# Local Demo

Runs the whole Outdoor Trip Companion on one machine with Docker only: no Java, Node, Maven, OpenAI key, or manual Keycloak setup.

## Requirements

- Docker Desktop (or Docker Engine) with Compose v2, at least 6 GB of memory for Docker
- Free ports **3000** (application) and **8181** (sign-in); change them in `.env.demo` if needed
- Internet for the first build (base images, Maven and npm packages), map tiles, and real weather

## Start and stop

```bash
scripts/demo-up.sh            # reuse existing images (build only the missing ones), start, seed
scripts/demo-up.sh --build    # rebuild the images; unchanged layers come from the Docker cache
scripts/demo-up.sh --dev      # backends in Docker, frontend on the Vite dev server (no seeding)
scripts/demo-up.sh --no-seed  # combine with any of the above
scripts/demo-down.sh          # stop; data is kept
scripts/demo-down.sh --reset  # stop and delete the demo's data (asks first)
scripts/demo-verify.sh        # smoke test of Group Events through the edge (cancels what it joins)
scripts/demo-restore.sh       # put the Group Events examples back to their starting state
```

**The default start does not rebuild.** It runs the code built into the existing images, and says so: it lists each image's build time and prints `STALE` (with a warning) when source files are newer than their image. After changing a service or the frontend, run `scripts/demo-up.sh --build`. A first start on a machine without the images builds them (several minutes).

**`--dev`** starts PostgreSQL, Redis, Keycloak, the mock and the six backends in Docker (published on `127.0.0.1:8081-8086`, the ports the Vite proxy already targets), allows `http://localhost:5173` for sign-in on the demo's Keycloak (idempotent, through its admin API), and runs `npm run dev` in `Project/Frontend` pointed at the demo Keycloak (`:8181`). Stop any locally started services first (ports 8081-8086 and 5173 must be free). It does not seed; seed once with a normal start (the data stays in the volumes).

**Timings** (Apple M4, 10 CPUs, Docker 7 GiB, another Kubernetes cluster running in the same Docker): start with existing images and seed 59 s; `--build` with nothing changed 13 s; `--build` with the frontend and activity-service changed 162 s. See "Why a start can be slow" below.

Then open **http://localhost:3000**.

| Account | Password | Contents |
|---|---|---|
| `demo` | `demo-password` | Example gear, one upcoming Plan, two past Plans, two Memories (one public) |
| `demo2` | `demo-password` | Empty, to show that each account sees only its own data (also the second seat of the full Group Event) |
| `demo-admin` | `demo-password` | Group Events organizer: realm role `event-admin` (may create and cancel events; the product has no create form, the seed script uses it). Normal users do not have the role |

New accounts can also be registered from the sign-in page. Keycloak admin console: http://localhost:8181/admin (`admin` / `admin-demo`).

## Suggested walkthrough

1. **Discover** (signed out): Hero → Explore trails → map and list → a trail popup with activity. Quarry Rock shows the example public memory under Community Memories.
2. **Sign in to plan this trip** → sign in as `demo` → you land on that trail's Trail Detail.
3. **Planner** (brand link): e.g. "a moderate hike with a lake view, around three hours" → recommendations.
4. **Choose this trail** → Trip Preparation (weather, recommended gear, Owned / Missing) → **Gear up** → Gear Studio → equip gear on the avatar → **Finish preparation**.
5. **My Plans**: upcoming and past Plans with the calendar. Past Quarry Rock → **View memory**; past Grouse Grind → **Add memory** with the trail and date filled in.
6. **My Memories** and **My Gear**; sign in as `demo2` to see an empty, separate account.
7. **Group Events**: the example events all start with "Demo:". Open ones can be joined; "Last seats (capacity 2)" and "Single seat (capacity 1)" are for the concurrency demo (join from `demo` and `demo2` at the same time: only the seats available are confirmed, the rest are told it is full); "Full house" is already full; "Registration opens soon" and "Registration closed" refuse a join; "Cancelled hike" is cancelled. A join answers "queued" first and becomes confirmed within a second or two.

## Homepage "Upcoming adventures" demo events

`scripts/demo-up.sh` (and `scripts/demo-restore.sh`) also create five **demonstration** Group Events through the real admin API, shown on the signed-out homepage: Stawamus Chief Summit Hike, Lynn Canyon Forest Escape, Burnaby Mountain Sunset Walk, Buntzen Lake Adventure, and Deep Cove Coastal Hike (capacity 8, **filled by eight genuine registrations** from `demo`, `demo2` and `demo-guest-1..6`, so it shows as full). They are identified by these exact titles, are idempotent (an existing usable event is kept), and their dates are the intended Vancouver local times (Dec 5, 6, 12, 13, 19 2026), moved forward by whole weeks when a date has passed. Location and difficulty are not backend fields: the frontend shows them only for these titles (`Project/Frontend/src/features/events/presentation/`). The `demo-guest-N` accounts use the demo password and are created in the demo realm by the seed (Keycloak admin API); remove them in the admin console if unwanted. Photography and attributions: `docs/features/homepage-events-image-attribution.md`. The homepage teaser hides the older `Demo: ` examples and `Perf-Lab` events.

## What runs

```text
browser ──► edge :3000 ──► /api/planner, /api/recommendations/pack ─► recommendation-service ─► external-mocks (OpenAI)
   │                       /api/trails ──────────────────────────────► trail-service             Open-Meteo (real by default)
   │                       /api/users/me/gear ───────────────────────► user-service
   │                       /api/memories ────────────────────────────► memory-service ─► memory-photos volume
   │                       /api/plans ───────────────────────────────► plan-service
   │                       /api/group-events ────────────────────────► activity-service ─► redis (admission, stream)
   │                       /* ───────────────────────────────────────► frontend (static)
   └──► keycloak :8181 (demo realm import)                 postgres (user_db, trail_db, memory_db, plan_db, activity_db, keycloak_db)
```

| Path | Role | Demo only? |
|---|---|---|
| `Project/Backend/<service>/Dockerfile`, `Project/Frontend/Dockerfile` | Application images | No: the images a registry deployment uses |
| `docker-compose.demo.yml` | Wiring and environment for one machine | Yes |
| `edge/nginx.conf` | The Ingress role: one origin, `/api/*` per service | Yes (the same path rules become Ingress rules) |
| `keycloak/realm-outdoor-trip.json` | Demo realm: `outdoor-web` client, demo users, `demo-seeder` client, realm role `event-admin` and the `demo-admin` user | Yes |
| `mocks/server.py` | Stand-in for OpenAI (and, opt-in, Open-Meteo) | Yes |
| `db/init/` | Creates the empty databases; Flyway in each service creates the schema | Yes |
| `seed/seed.py`, `db/seed/past-plans.sql` | Example data through the product APIs (including the "Demo:" Group Events, created as `demo-admin`, idempotent by title prefix); Past Plans by SQL (the product cannot create a Plan in the past) | Yes |
| Redis (`redis:7`, append-only, `redis-data` volume) | Group Events admission and registration stream; not exposed on the host | Compose wiring is demo only; Redis itself is a dependency of any deployment |

## Configuration (`.env.demo`)

Created from `.env.demo.example` on the first run. Notable values:

- **Real OpenAI instead of the mock:** `OPENAI_API_KEY=<key>` and `OPENAI_BASE_URL=https://api.openai.com/v1`, then `scripts/demo-up.sh`.
- **Offline weather:** `WEATHER_BASE_URL=http://external-mocks:8090` gives deterministic sample forecasts instead of real Open-Meteo data.
- **Ports:** `DEMO_WEB_PORT`, `DEMO_KEYCLOAK_PORT`. The realm import reads them only on a fresh demo volume, so change them before the first start or after `--reset`.

About the planner mock: it reads difficulty, duration, distance, elevation, scenery, and "no preference" answers with keyword rules that follow the application's extraction prompt. It is less flexible than the real model with unusual phrasing; the rest of the planner (merging, questions, constraints, scoring, weather) is the real code.

## Why a start can be slow

Almost always memory. Docker Desktop runs everything in one VM (here 7 GiB). When the VM runs out of RAM it swaps, and then builds, Keycloak's first start and PostgreSQL slow down by 10x or more (measured: the same frontend build took 24 s in a healthy VM and over 10 minutes in a swapping one; `top` inside the VM showed swap full and 70 % system CPU). The usual cause is other containers in the same Docker: a local Kubernetes (kind) node used 3.3 GiB and up to 5 CPUs on its own, a second Keycloak 1 GiB. `scripts/demo-up.sh` prints Docker's memory and the other running containers at the start. Stop what you are not using, or give Docker more memory (Settings > Resources, 10 GiB or more with other stacks).

What the demo itself does to stay small: every Java service is capped at 512 MB of heap (`memory-service` 1 GB, which decodes photos), serial GC, C1-only JIT (`DEMO_JAVA_OPTS`, `DEMO_JAVA_OPTS_MEMORY` in `.env.demo`); about 2.4 GiB for the whole demo instead of about 3.9 GiB. The images are built for the machine's own CPU (the frontend build stage always runs natively). The one exception is PostgreSQL: the official PostGIS image is amd64 only, so on Apple Silicon it runs under emulation, which is slower and was seen to drop connections during a start (Compose restarts the affected service and `demo-up.sh` waits once more). For a NEW demo volume you can use a native arm64 build instead (`DEMO_POSTGIS_IMAGE=imresamu/postgis:17-3.5-bookworm`, `DEMO_POSTGIS_PLATFORM=linux/arm64` in `.env.demo`); do not switch an existing volume, the C library differs.

## Troubleshooting

- **Upgrading a demo volume created before Group Events:** `scripts/demo-up.sh` creates the missing `activity_db` itself, but the Keycloak realm is imported only once, so `demo-admin` and the `event-admin` role do not exist there. The seed then prints a warning and skips the Group Events. Run `scripts/demo-down.sh --reset` and start again to get everything.
- **Group Events: `activity-service` unhealthy:** check `... logs activity-service` (Redis and `activity_db` must be reachable; the health check reads `/actuator/health`). Seat counters live in Redis (`redis-data` volume); `--reset` deletes both Redis and the database together, which keeps them consistent.

- `docker compose --env-file deploy/local-demo/.env.demo -f deploy/local-demo/docker-compose.demo.yml ps` shows each service's health; `... logs <service>` its log.
- **Sign-in is unavailable / redirect error:** the ports changed after the realm was imported. Run `scripts/demo-down.sh --reset`, then start again.
- **Port in use:** change `DEMO_WEB_PORT` / `DEMO_KEYCLOAK_PORT` (see above).
- **Apple Silicon:** the PostGIS image runs under emulation; the first start is slower.
