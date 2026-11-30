# JiayuL_ProgressReport04

## Work Log

The work log will be updated regularly throughout the project. Each entry will record the actual work completed on that day, together with the time spent and the related project output.

| Date | Number of Hours | Description of Work Done |
|---|---:|---|
| Sep. 22, 2026 | 1 | Reviewed the original invoice project idea and adjusted the project scope. |
| Sep. 22, 2026 | 3 | Worked on the first proposal draft, including the project idea, research questions, architecture, technologies, and evaluation plan. |
| Sep. 23, 2026 | 2 | Discussed the project with the professor and decided to reconsider the original invoice project direction. |
| Sep. 25, 2026 | 3 | Defined the new outdoor trip companion project with Plan, Pack, Explore, and Memory features. Continued writing the proposal. |
| Sep. 26, 2026 | 2 | Set up the backend microservice project structure and local PostgreSQL/PostGIS database using Docker. |
| Sep. 26, 2026 | 2 | Started the User Service implementation, including database migration, user entity, repository, and user profile storage. |
| Sep. 26, 2026 | 1 | Researched Keycloak and set up basic authentication with React and Spring Security. |
| Sep. 26, 2026 | 0.5 | Set up Keycloak with a new realm, React client, PKCE login flow, and test user account. |
| Sep. 26, 2026 | 0.5 | Connected Keycloak authentication with the User Service using Spring Security and JWT validation. Tested protected APIs and automatic user profile creation. |
| Sep. 28, 2026 | 1.5 | Worked on the Gear feature and added APIs to create, view, update, and delete gear items. |
| Sep. 28, 2026 | 0.5 | Added soft delete and made sure users can only manage their own gear. |
| Sep. 28, 2026 | 1 | Improved error handling for invalid requests, authentication, and missing gear items. |
| Sep. 28, 2026 | 1.5 | Added tests for the Gear feature and used Testcontainers with PostgreSQL for integration testing. |
| Sep. 28, 2026 | 0.5 | Fixed some testing issues and checked that all User Service tests passed. |
| Oct. 07, 2026 | 5.5 | Implement trail entity, PostGIS-backed nearby search, filtering, GeoJSON trail details, JWT security, CORS configuration, and demo trail seed data. |
| Oct. 10, 2026 | 3.5 | Implemented a context-aware trail recommendation flow that ranks the top three nearby trails using user intent, weather, gear readiness, scenery preferences, and proximity.|
| Oct. 11, 2026 | 3 | Completed **FEATURE-001 – Public Landing**, building the cinematic landing page with three outdoor video scenes, poster fallbacks, responsive layout, and sequential media loading. |
| Oct. 12, 2026 | 4 | Completed **FEATURE-002 – Authentication**, integrating Keycloak login and registration with PKCE, protected routes, session restoration, logout, and a customized Keycloak login theme. |
| Oct. 13, 2026 | 7 | Completed **FEATURE-003 – Conversational Planner**, implementing the multi-turn AI trail planning flow, preference extraction, no-preference handling, duration modes, trail scoring, weather integration, and recommendation testing. |
| Oct. 14, 2026 | 4 | Completed **FEATURE-004 – Trail Selection & Trip Preparation**, adding Trail Detail, trail selection, preparation recommendations, recommended/owned/missing gear states, and Gear Readiness calculation. |
| Oct. 15, 2026 | 2 | Completed **FEATURE-005 – Pack Customization & 3D Avatar**, building the Gear Studio, connecting equipped gear to a real-time Three.js avatar, creating 3D gear assets, and supporting one equipped item per visual category. |
| Oct. 15, 2026 | 3 | Completed **FEATURE-006 – Public Discover & Trail Activity**, building the MapLibre trail discovery experience with viewport-based nearby search, clustering, trail selection, trail-name search, URL state, and curated/synthetic trail handling. |
| Oct. 16, 2026 | 3.5 | Completed **FEATURE-007 – Gear Inventory**, creating the authenticated My Gear page with add, edit, view, and soft-delete operations using the same persistent gear inventory as Gear Studio. |
| Oct. 16, 2026 | 3 | Completed **FEATURE-008 – Memory Foundation**, creating the Memory Service, PostgreSQL persistence, private/public visibility, owner isolation, photo upload validation, signed photo URLs, soft deletion, and backend integration tests. |
| Oct. 17, 2026 | 5 | Completed **FEATURE-009 – My Memories**, building the authenticated Memory list, create, detail, edit, delete, photo upload/reordering, visibility controls, signed-image refresh, and cross-user cache isolation. |
| Oct. 18, 2026 | 4 | Completed **FEATURE-010 – Community Memories**, adding public trail-level Memory previews and browsing in Discover, including public Memory lists, detail views, pagination, responsive panels, and private/public visibility enforcement. |
| Oct. 19, 2026 | 4.5 | Completed **FEATURE-011 – Plan Foundation & Finish Preparation**, creating the Plan Service and `plan_db`, adding authenticated Plan persistence, soft delete, duplicate protection, owner isolation, and the Finish Preparation workflow in Gear Studio. |
| Oct. 20, 2026 | 3.5 | Completed **FEATURE-012 – Ready-to-Go 3D Completion**, creating a versioned avatar asset with a four-second `ready_to_go` animation, integrating it after successful Plan saves, preserving equipped gear, and adding reduced-motion and animation-failure fallbacks. |
| Oct. 20, 2026 | 2 | Completed **FEATURE-013 – My Plans & Calendar**, building the authenticated `/plans` page with Upcoming/Past Plan lists, monthly calendar, Plan-to-calendar selection, trail details, Review Gear, Plan deletion, pagination handling, account isolation, and the Ready-to-Go → My Plans flow. |
| Oct. 21, 2026 | 4 | Study and learn how to compose a Docker setup for the microservice. |
| Oct. 23, 2026 | 4 | Midterm report |
| Oct. 26, 2026 | 4 | Prepare the aws deployment, learn how to delpoy the k8s |
| Nov. 21, 2026 | 3 | Started the group event part in the Activity Service. Made the event table and the API to create an event. |
| Nov. 22, 2026 | 3 | Added join and cancel for an event, and saved the registrations in PostgreSQL. One user can only join the same event one time. |
| Nov. 23, 2026 | 4 | Wrote tests for events and registrations with Testcontainers. Fixed some bugs in the seat count. |
| Nov. 24, 2026 | 4 | Added Redis for the seat count. Added the API to check my registration status. |
| Nov. 25, 2026 | 3 | Wrote a Redis Lua script, so checking the seat and joining happen in one step. This stops two users from taking the last seat. |
| Nov. 26, 2026 | 5 | Added a Redis Stream and a consumer that saves the registration to the database after the join request. Also fixed the logs showing private database information. |
| Nov. 27, 2026 | 3 | Tested the join flow with the consumer and fixed some small bugs. |
| Nov. 29, 2026 | 4 | Built the frontend for group events: event list, event detail page, My Events, and the join button that checks the status until the result is final. |
| Nov. 29, 2026 | 3 | Tested with the real backend and found some problems. A join did not check the event status and time, and a slow response could still join later. Fixed them, and added a FAILED status and a retry for registrations that get stuck. |
| Nov. 29, 2026 | 2 | Added the APIs to list events and show event details. Event create and cancel can only be done by the event admin role. |
| Nov. 29, 2026 | 1 | Merged the old branches into one branch and ran the tests for all services. |
| Nov. 29, 2026 | 2 | Wrote the architecture notes, the demo steps and a learning guide. |
| Nov. 29, 2026 | 1 | Added Redis and the Activity Service to the Docker demo, and added the Kubernetes files and a CI file. I have not run the CI on GitHub yet. |
| Nov. 30, 2026 | 4 | Made a load test tool with Prometheus, Grafana and k6, and a small web page to run the tests. Tested 200 users for 10 seats, repeated join, and recovery after a failure. All results are saved. |
| Nov. 30, 2026 | 2 | Added an Upcoming adventures section on the homepage. People can see events without login, and need to login only when they join. Added five demo events with photos. |
| Nov. 30, 2026 | 1 | Updated the README with the architecture diagram and the load test screenshots. |

## Summary 

### Backend

- Completed the activity-service for group events, including the event entity in the database, and APIs to create an event, join, cancel, and check my registration status.
  - Learned how to use a Redis Lua script to check the seat and join in one atomic step, so two users cannot take the last seat.
  - Completed the asynchronous registration flow with a Redis Stream and a consumer that saves the registration to PostgreSQL.
  - Learned how to handle failures with retry, a FAILED status with a reason, and releasing the seat, so a failed registration does not keep a seat.
  - Completed the read APIs for the event list and details, and made event create and cancel admin only with a Keycloak role.
  - Learned how to test concurrency with Testcontainers and k6, and how to use Prometheus and Grafana to watch the system. In my laptop test, 200 users competing for 10 seats gave exactly
    10 confirmed.
  - 
### Frontend

## AI Use Section

### AI Usage

| **AI Tool Name** | **Version, Account Type** | **Specific feature for which the AI tool was used** | **Value Addition**<br>***What value did you add over and above what AI did for you? In your own words*** |
| ---------------- | ------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Claude AI** | Claude Code, Pro| Used to support frontend development through a multi-agent workflow, including PM, UI/UX, frontend, backend, and QA roles. | I defined the project requirements, architecture, feature scope, and design constraints. I reviewed the generated implementation, selected appropriate solutions, corrected issues, and integrated the final code into my existing backend and frontend architecture. |
| **ChatGPT** | ChatGPT Plus | Used to brainstorm homepage concepts and generate image prompts/assets for the homepage hero section. | I designed the overall visual direction, selected the outdoor scenarios, adjusted composition and animation ideas, and iterated on the generated results to make them consistent with the project theme and UI design. |
| **Kling AI** | Web Version | Used to convert static homepage images into short 5-second animated video clips. | I selected the source images, designed the motion for each scene, wrote and refined animation prompts, reviewed the generated videos, and adjusted the scenes when the movement or visual result did not match the intended user experience. |
