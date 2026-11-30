# Known limitations of the Performance Lab and of what it measured

## About the measurements
- **One laptop.** The load generator, the Docker VM (about 7.7 GiB), Keycloak, PostgreSQL, Redis, the Spring services,
  Prometheus and Grafana share one Apple M4 machine. The numbers characterise that setup. They are **not** a claim about
  production scale, and no experiment here says how many users a deployed system would carry.
- **PostgreSQL runs under emulation.** The official PostGIS image is amd64 only; on Apple Silicon it runs emulated. During
  this work its backend processes crashed repeatedly (`server process ... exited with exit code 2`, then recovery) while the
  Docker VM was short of memory (Keycloak had grown to 2.7 GiB next to a local Kubernetes node). Runs that overlapped an
  outage ended INCONCLUSIVE or BLOCKED and are kept in the local history; the recorded set contains only completed PASS
  runs made after Keycloak's heap was capped (`DEMO_KEYCLOAK_HEAP`) and PostgreSQL had been quiet. Prometheus series show
  the gaps. An arm64 PostGIS option exists for a new demo volume (`deploy/local-demo/README.md`) and was **not** exercised.
- **Client-side latency.** Admission latency is measured in the Node load generator (request write to complete response,
  including the nginx edge and token validation). It rises with the burst size because 1000 simultaneous requests also
  queue inside the generator and the VM. Fulfilment latency is "join response to first observed CONFIRMED" with status
  polling every ~150 ms (that is the resolution). Percentiles are nearest-rank values over observed samples.
- **Fulfilment throughput is bounded by design.** The consumer polls once per second with a batch of 10, so it commits about
  ten registrations per second per instance. Sustained admission above that builds a backlog (stream lag), visible in the
  fulfilment latency (for 1000 users: P50 5.6 s, P95 10.3 s). The lab waits for the backlog to drain before verifying. This
  is a real property of the application, reported, not tuned away.
- **S04 uses k6 in Docker**; its percentiles are k6's, client side; the live chart of S04 shows server-side counter deltas
  because k6 does not stream to the orchestrator. Fulfilment percentiles come from the server histogram and are
  bucket-interpolated, application-wide; the top bucket is 30 s, so a value of 30 s means "at least 30 s".
- **A PASS can contain infrastructure errors.** The 1000/100 run had 3 edge `502`s (recorded as infrastructure errors, not
  hidden). Business invariants still held because an unanswered join either was admitted (and then accounted for) or was not.
- **Run provenance.** Recorded runs carry `git.dirty = true` and commit `6e26582`: the lab was built on top of that commit
  and not yet committed when they ran. The result files are otherwise untouched.

## About the lab
- Redis has no ACL users in the demo, so "read-only" Redis access is by convention (the verifier and exporter only issue read
  commands); the PostgreSQL exporter uses a SELECT-only role `perf_ro`.
- The fault switch can model "consumer unavailable before reading" (case A) and "consumer stopped after reading, before
  acknowledging" (case B, pending entries). It does **not** kill the JVM or the container, and it is not a crash of the
  Redis server or the network. A real process crash is not claimed.
- S06 uses one real permanent failure path (the event is cancelled while admissions are queued: FAILED/CANCELLED with
  compensation). It cannot show released capacity being reused **on the same event** (a cancelled event takes no admissions);
  reuse of a released seat is shown by S08.
- Cancelling an admission that is still `QUEUED` is a no-op in the product (documented, not changed).
- No cAdvisor: no per-container CPU/memory panels. PostgreSQL lock panels are limited to what `postgres_exporter` exposes.
- Exactly-once delivery is **not** claimed. The system gives at-least-once delivery with idempotent business effects;
  duplicate stream deliveries must not create duplicate registrations, and the experiments check the effects, not the delivery.
- S07's KPI cards sum over its four events (capacity 31 across the events, 1 confirmed = the seat used to fill the "full"
  event); read the invariant table for the per-event meaning.
- Browser coverage of the lab UI: Chromium (headless) and Chrome for the Grafana dashboards. Safari, Firefox, phones and
  screen readers were not tested.
- Sustained tests are capped by the token lifetime (300 s): S04 ramp plus hold is limited to 240 s.
- The k6 service mounts `perf-lab/results` read-write because the plan file with test-user tokens is written there (mode 0600,
  deleted after the run). Test users are synthetic.
