# Backend Engineering Academy: coding exercises

A local sandbox for the academy's coding exercises. Each exercise asks you to rebuild a **simplified**
version of one mechanism from Outdoor Trip Companion. You write the code from the rules in the exercise,
not by copying the production code. The academy website only shows the exercises; it never runs Java.
You run them here.

Nothing in this folder is production code. It never imports anything from `Project/`, and nothing in
`Project/` depends on it.

## Requirements

- JDK 21
- Maven 3.9+. If `mvn` is not on your PATH, the Maven that the project's wrappers downloaded works too:
  `~/.m2/wrapper/dists/apache-maven-3.9.16/*/bin/mvn`
- Docker, only for the exercises marked "Docker" below. They use Testcontainers to start throwaway
  `postgres:17-alpine`, `redis:7` and `apache/kafka:4.2.2` containers, which are removed when the JVM
  exits. Without Docker these test classes are **skipped**, not reported as passing.
- The first build downloads its dependencies from Maven Central.

## Layout

```
exercises/
  java/                      one Maven project (Java 21, JUnit 5, AssertJ, Testcontainers)
    src/main/java/<package>/   STARTERS: compile, contain TODOs, their tests fail until you finish them
    src/test/java/<package>/   tests that check the required behaviour (shared by starters and solutions)
    solutions/<package>/       REFERENCE SOLUTIONS: not on the default source path
  redis-lua-admission/       ex.lua-admission (a Lua script, checked against a throwaway Redis)
```

The default build compiles `src/main/java`. The `solutions` profile compiles `solutions/` instead,
against the same tests, which is how the reference solutions are proven correct.

## Exercises

| Exercise id | Package | Needs Docker | Main file(s) to complete |
|---|---|---|---|
| `ex.seat-reservation-java` | `seatreservation` | no | `LockedSeatInventory`, `AtomicSeatCounter` |
| `ex.pg-conditional-update` | `conditionalupdate` | PostgreSQL | `SeatRepository` |
| `ex.composite-unique` | `compositeunique` | PostgreSQL | `RegistrationSchema`, `RegistrationDao` |
| `ex.lua-admission` | (Lua) `redis-lua-admission/` | Redis | `admit.lua` |
| `ex.stream-consumer` | `streamconsumer` | Redis | `StreamWorker` |
| `ex.idempotent-processing` | `idempotent` | no | `RegistrationProcessor` |
| `ex.retry-compensation` | `compensation` | no | `FulfillmentWorker` |
| `ex.local-single-flight` | `singleflight` | no | `SingleFlight` |
| `ex.lock-ownership` | `lockownership` | Redis | `LeaseLock` |
| `ex.fenced-populate` | `fencedpopulate` | Redis | `FencedCache` |
| `ex.transactional-outbox` | `outbox` | PostgreSQL | `RegistrationService`, `OutboxRelay` |
| `ex.transactional-inbox` | `inbox` | PostgreSQL | `InboxProcessor` |
| `ex.kafka-consumer` | `kafkaconsumer` | Kafka | `AtLeastOnceWorker` |
| `ex.deterministic-concurrency-test` | `concurrencytest` | no | `ConcurrentRunner`, `LostUpdateScenario` |
| `ex.consumer-crash-test` | `crashtest` | no | `CrashScenario`, `CrashAssertions` |

Files marked GIVEN in their Javadoc are support code (schemas, fakes, deliberately broken examples).
Read them, but do not change them: the tests rely on them.

## Commands

From `learning-academy/exercises/java`:

```bash
mvn -q -DskipTests compile                 # the starters compile
mvn test -Dtest='seatreservation.**'       # run ONE exercise against your code
mvn test -DexcludedGroups=docker           # every exercise that needs no Docker
mvn test                                   # everything (expect failures until you finish)
mvn -q -Psolutions test                    # prove every reference solution passes
mvn -Psolutions test -Dtest='outbox.**'    # one reference solution
```

Suggested workflow: read the exercise in the academy, read the starter's Javadoc and the test class,
make the tests pass, then compare your code with `solutions/<package>/`.

One test in `conditionalupdate` (`theNaiveReadThenUpdateLosesAnUpdate`) passes on the starter on purpose:
it demonstrates the bug in the GIVEN naive repository.

## Redis Lua admission (`ex.lua-admission`)

```bash
cd learning-academy/exercises/redis-lua-admission
./run.sh                       # checks your admit.lua
./run.sh solution/admit.lua    # checks the reference solution
```

`run.sh` starts a throwaway `redis:7` container, loads the script with `SCRIPT LOAD`, runs the example
from the exercise, the missing-counter case, 200 concurrent clients competing for 10 seats and one user
joining 20 times at once, then removes the container. It needs only Docker: `redis-cli` runs inside the
container. A Lua script runs atomically by construction; the concurrent checks show that your logic
holds while many clients interleave, which a separate `GET` then `DECR` from the client would not.

If you have a local Redis and `redis-cli`, you can also call the script directly:
`redis-cli SET seats 1` and then `redis-cli --eval admit.lua seats admitted , u1`.

## How these relate to the real project

Each exercise in the academy lists `relatedTests`: the real test methods in `Project/Backend` that check
the production version of the same mechanism. The production code handles more cases (metrics,
timeouts, configuration, more failure modes); these exercises keep only the core idea.
