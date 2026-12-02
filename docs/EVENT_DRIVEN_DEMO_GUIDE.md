# Event-driven architecture: a 5 to 8 minute demo

Audience: an interviewer or reviewer who has not seen the project. Goal: show that registrations stay correct while the messaging layer fails, and that the claims come from measurements, including one that did not show what we hoped. Everything runs on one laptop; say so.

## Before you start (5 minutes, once)

```bash
# Docker Desktop running, the machine calm (uptime: 1-minute load below 8; no kind cluster)
scripts/events-verify.sh                         # must print: ALL CHECKS PASSED
open http://127.0.0.1:8099/#/events/architecture # Lab UI
open http://localhost:3001                       # Grafana (admin; password in deploy/perf-lab/.env.perf)
```
If the stack is down, use section "Fallback" instead; every number below is also in a recorded run. Start order after a restart is in `docs/EVENT_DRIVEN_RUNBOOK.md` section 2 (do not use `demo-up.sh` alone).

Have these ready in browser tabs: the architecture page; the scenario pages `#/scenario/E14`, `#/scenario/E06`; recorded runs `#/run/20261201-122025-e08-6eb4/recorded` and `#/run/20261201-232055-e15-6eb3/recorded`; Grafana dashboards `07` to `10` of the Event-driven group.

## Script

**0:00 to 1:15. The problem and the shape (architecture page, no commands).**
"A registration reserves a seat in PostgreSQL. Other things need to react: a notification, and a read cache on other servers. I did not want the registration to wait for, or fail because of, Kafka." Point at the two pipelines on `#/events/architecture`: A (a row change in `group_events` goes through the WAL, Debezium and Kafka to a consumer that invalidates a Redis fence and every server's local cache) and B (the registration transaction also writes an outbox row, Debezium routes it to `events.Registration`, and `notification-service` applies it with an inbox). Click the outbox node and read its "invariants" line.

**1:15 to 2:30. Why an outbox: the dual-write failure (E14, about 20 s).**
Open `#/scenario/E14` and run it (defaults). While it runs: "Same 60 registrations twice. In the first variant the service commits and then publishes to Kafka, and every fifth publish fails. In the second it writes an outbox row in the same transaction." Result: the direct baseline, labelled UNSAFE, committed 60 and delivered 48, **12 events silently missing**; the outbox committed 60 and delivered 60. Recorded: `20261201-120741-e14-c601`.

**2:30 to 4:15. Crash after the commit, before the acknowledgement (E06, about 20 s).**
Open `#/scenario/E06`, run. "The consumer is killed for real, exit code 137, at the worst moment: its database transaction has committed, Kafka has not been told." Show the trace and counters: while the container is down the effect is already there (inbox 1, intent 1); after the restart Kafka redelivers and the counters read **processed 0, duplicate 1**: one effect, not two. Mention E05 (crash before the commit: nothing visible while down, one effect after) and E04 (810 duplicate deliveries, no extra effects). Recorded: `120935-e06-4b61`, `120912-e05-a044`, `114134-e04-8885`.

**4:15 to 5:45. The pipeline can be down and registrations still work (recorded E17 and E08).**
Do not run these live (they take 2 to 5 minutes and stop Connect). Open the recorded E17 (`#/run/20261201-130535-e17-fee1/recorded`) and its Fault injection section: "Kafka Connect was stopped. During the outage 20 of 20 registrations were confirmed, and a capacity-10 event accepted exactly 10 of 15 simultaneous users. Thirty events waited in the outbox. When Connect came back all 30 reached the inbox." Then Grafana dashboard 09 on the window of that run (Lab UI: **Open in Grafana**): the committed line rises at 14:05:45, the processed line only at 14:07:10, and the difference is 0 at the end. For the infrastructure side, open recorded E08 (`#/run/20261201-122025-e08-6eb4/recorded`) or dashboard 08: slot lag and retained WAL grow to 1.2 MiB (cap 2 GiB), the `KafkaConnectorDown` alert fires and resolves, 51 of 51 events arrive afterwards.

**5:45 to 6:45. The result that did not say what I hoped (recorded E15).**
Open `#/run/20261201-232055-e15-6eb3/recorded`. "I expected CDC to invalidate caches faster than polling every 200 ms. I measured 450 updates per mode, alternating modes. Median 110 ms against 115 ms; the confidence interval of the difference is -2 to +17 ms, so it includes zero. The verdict is INCONCLUSIVE, and the lab cannot print anything else." What did change, and is resolved: polling scans of the outbox table fell from 11.75 per second to 0.1. "So the honest claim is less database polling, more operational surface, no proven latency win."

**6:45 to 7:30. Close (30 s).**
"Eighteen experiments, all recorded with the host load they ran under; the failures and the one real incident are kept in the repository. Delivery is at-least-once and effects are effectively once because of a database primary key, not because of a lock. Limits: one laptop, one broker, no production numbers." If asked about the incident: case study 7 (connectors RUNNING with inactive slots after a rebalance, found by the lab, still no alert for it).

## Likely questions

| Question | Short answer and evidence |
|---|---|
| Is this exactly-once? | No. At-least-once delivery, effectively-once effects (inbox primary key, version-guarded projection). E04, E06. |
| What if Kafka is down? | Registrations continue; events wait in the outbox for 24 h; cache staleness is bounded by the 15 s L1 TTL. E17 covers Connect and the consumer; a broker outage was not tested. |
| What is the cost of the outbox and CDC? | About 1000 B of WAL per registration for the outbox row, +168 B for `REPLICA IDENTITY FULL` on a metadata update, +0.18 ms for the insert (E18, scratch measurement). |
| Why not publish directly? | E14: 12 of 60 events lost. |
| Why keep the old polling relay? | It is the verified fallback and E15 does not show CDC is faster. |
| Can you show it at scale? | Tested to 20 registrations per second on a laptop with no saturation (E16); that is not a capacity claim. |

## Fallback (no running stack)

The Lab UI serves every recorded run from `perf-lab/recorded` without Docker: `node perf-lab/server/index.js`, then open the `#/run/<id>/recorded` links above. The screenshots in `docs/images/perf-lab/` (`events-ui-real-*.png`, `grafana-events-*.png`) show the same views.

## What not to do on stage

Do not run E05 to E08 or E17 live unless there is time to wait: they stop containers and the stack takes minutes to settle. Do not run anything else heavy on the laptop; the lab refuses to start below a load of 8 for good reason. Do not use `scripts/demo-up.sh` to "restart" the stack (runbook section 2).
