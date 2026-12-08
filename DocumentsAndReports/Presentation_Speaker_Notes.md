# Presentation Speaker Notes

**Outdoor Trip Companion · CSIS 4495 (002) · Jiayu Lou**

**Main slides 4:30.** At 4:30 switch to the browser. Use Appendix A–D only for questions. Each [Click] runs a short entrance build. If builds are unavailable, point to the numbered or labeled parts in the same order.

## 01 · Outdoor Trip Companion (0:00–0:15 | 15s)

Hi, I’m Jiayu Lou. Outdoor Trip Companion is my individual capstone for CSIS 4495. It helps people choose a hike, prepare their gear, and save the experience afterward. I’ll also show what happens when several people try to book the last available seat.

*Evidence and cues.* Final Report cover and §2. Cover image: actual landing page from §5, Feature 001. Short opening cue: “I’m Jiayu Lou. Outdoor Trip Companion connects hiking plans, gear and memories. I’ll also show how it handles competition for the last event seat.”

## 02 · The problem & our innovation (0:15–0:45 | 30s)

Planning a hike often means checking a map, writing a packing list, and saving trip details somewhere else. It is easy to lose the connection between the trail you picked and the gear you need. My project connects those steps. A person can describe a hike in plain English, choose a trail, use its requirements to prepare, and save the trip. Afterward, they can keep a memory or share it with other users.

*Evidence and cues.* Final Report §§1–2, 5. The novelty is the connected workflow. No claim of market exclusivity.

## 03 · The product experience (0:45–1:20 | 35s)

First, I can describe a hike in the planner and choose from ranked trails. [Click] In Pack, I compare suggested gear with what I own and see selected equipment on the avatar. [Click] In Explore, I can browse the map or discover a Group Event. The trail activity shown here uses sample data. [Click] After the trip, I can create a Memory with a story and photos. I’ll walk through these screens in the live demo.

*Evidence and cues.* Final Report §5. Actual Planner, Gear Studio, Discover and My Memories screenshots from the report. Plan is visible on entry, followed by three clicks.

## 04 · System architecture & stack (1:20–2:05 | 45s)

The React interface sends API requests through one nginx entry point. Keycloak handles sign-in, and protected APIs check the access token. [Click] Six Java and Spring Boot services handle the product features. For example, the recommendation service uses intent and weather inputs, while the Activity Service owns event registrations. [Click] PostgreSQL stores service data. The Trail Service uses PostGIS for location queries. Redis handles event admission and the registration stream. This diagram shows the completed Docker Compose setup. Kubernetes and Helm manifests were prepared and validated locally. An AWS deployment was not verified.

*Evidence and cues.* Final Report §§2.1–2.2, 5 deployment. deploy/local-demo/docker-compose.demo.yml and edge/nginx.conf. The separate api-gateway module is outside the running local request path.

## 05 · The last seat: from race to rollback (2:05–2:45 | 40s)

Two users ask for the last seat. In a simple database design, each reads one seat before either writes. Both can believe they got it. [Click] The unique index stops duplicate active bookings by the same person. The capacity check bounds the event counter. But separate commits can leave a registration row behind if the process stops before incrementing the counter. [Click] We put the insert, guarded increment and confirmation in one transaction. If a step fails, the database rolls it back.

*Evidence and cues.* V2 migration history, 08e1c68 and 268d12c. Historical synchronous TransactionTemplate: f5198ea. The stale-read and split-commit scenarios are conceptual.

## 06 · The last seat: from waits to a queue (2:45–3:30 | 45s)

Once writes were safe, the next question was what happens under a burst. Updates for the same event compete for one database row. A request can wait there before it can check capacity. [Click] We added Redis admission. One Lua script checks eligibility and seats. The losing request gets a full response without entering the database write path. [Click] The winning request still needs durable confirmation. The same script appends it to a Redis Stream. The API says queued. A consumer commits the PostgreSQL transaction, then acknowledges the message.

*Evidence and cues.* GroupEventRepository.tryReserveSeat; admit-group-event.lua; GroupEventRegistrationConsumer; RegistrationFulfillmentService.fulfill. Row contention is a mechanism. We did not find a controlled database-only latency comparison.

## 07 · Testing & validation (3:30–4:00 | 30s)

In a recorded local run, 200 people competed for ten seats. [Click] Ten were queued and eventually confirmed. The other 190 received a full response. The verifier found ten confirmed rows and zero oversold seats. [Click] I also reran the four concurrency integration tests against PostgreSQL and Redis. All four passed. The test class checks final database rows and seat counts, including duplicate requests and a cancelled event. These results describe local tests.

*Evidence and cues.* perf-lab/recorded/20261130-095932-s02-e7a1/result.json. Fresh run on main 9d4b42c: GroupEventRegistrationConcurrencyTests, four passed. Two clicks.

## 08 · Challenges, lessons & contributions (4:00–4:30 | 30s)

I built the product workflows, backend services, and local testing lab. The hardest part was communicating the status of a queued request. I learned to verify stored data after a burst. Next I would test recovery on a separate deployment. Now, let's see how the application works in practice, and how the backend handles real booking requests.

*Evidence and cues.* Final Report cover, §§4, 7 and 9. Switch to the local browser before the next slide.

## Timing and rehearsal

The eight cues total 270 seconds. Read at roughly 125–145 words per minute, and click during pauses. Use the shorter opening cue for the 15-second slot. Slide 5 and 6 traces can be revisited during the live backend segment. The testing slide was close to its 30-second slot. If needed, condense it to: “In the recorded local run, 200 users competed for ten seats. Ten confirmed, 190 were rejected, and the verifier found zero oversold seats. All four concurrency integration tests also passed on main.” Target 4:30 with the slide cues.

Dry-run checkpoints: **1:20** start architecture, **2:45** start row contention, Redis and the queue, **4:00** start contributions. If behind, shorten the architecture narration and keep the difference between queued and confirmed. The runbook gives the 18:00 overall clock.
