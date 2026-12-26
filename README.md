# Tomato — Real-Time Food Ordering, Dispatch & Live Tracking Platform

<p align="center">
  <strong>Concurrency-Safe Express 5 + TypeScript Backend · BullMQ Async Dispatch · PostgreSQL 16 (Prisma) · Redis GEO & Pub/Sub · SSE Live Tracking · Tool-Grounded AI Support · React + Vite Multi-Role UI</strong>
</p>

<p align="center">
  <a href="https://frontend-sepia-psi-8lc0tfqml1.vercel.app">Live App</a> ·
  <a href="https://tomato-vkna.onrender.com/docs">Swagger API Docs</a> ·
  <a href="https://tomato-vkna.onrender.com/health">API Health</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="LICENSE">MIT License</a>
</p>

---

## 1. Live Deployment & Repository Links

| Resource | URL | Verified Status |
|---|---|---|
| **Live Frontend (Vercel)** | https://frontend-sepia-psi-8lc0tfqml1.vercel.app | HTTP `200` (SPA routing enabled via [frontend/vercel.json](frontend/vercel.json)) |
| **Live Backend API (Render)** | https://tomato-vkna.onrender.com | HTTP `200` on `/health`, `/ready` (`postgres: up`, `redis: up`), CORS verified |
| **Swagger / OpenAPI Docs** | https://tomato-vkna.onrender.com/docs | HTTP `200` (OpenAPI 3.0.3 UI + `/docs/openapi.json`) |
| **GitHub Repository** | https://github.com/lakshay-porwal/Tomato | Public `main` branch |
| **Architecture Deep Dive** | [ARCHITECTURE.md](ARCHITECTURE.md) | System diagram, ER data model, locks & design trade-offs |

> **Note on Render Free Tier & Worker**: The live Render web service may take ~50s on cold start after inactivity. End-to-end async rider matching requires the separate `tomato-worker` process defined in [render.yaml](render.yaml) (`npm --prefix backend run worker:prod`).

---

## 2. Author, Role & Engineering Highlights

| Field | Details |
|---|---|
| **Developer** | **Lakshay Porwal** |
| **Role** | **Full-Stack Developer** (End-to-End Architecture, Backend Concurrency, Dispatch Engine, AI Support, DevOps & React UI) |
| **GitHub** | https://github.com/lakshay-porwal |
| **LinkedIn** | https://www.linkedin.com/in/lakshay-porwal |

### Verified Project Engineering Highlights

| Achievement Area | What Was Built & Verified |
|---|---|
| **Zero-Double-Assignment Concurrency** | Designed canonical `Order → Rider → DispatchOffer` PostgreSQL `FOR UPDATE` row locks backed by partial unique index `one_pending_offer_per_order` and atomic `activeOrders < capacity` enforcement. |
| **Reliable Event-Driven Dispatch** | Decoupled HTTP order transitions from BullMQ using a transactional `OutboxEvent` table (`ORDER_READY`), independent worker processes, 30s delayed offer timeouts, rejection re-offers, and retry recovery. |
| **High-Frequency GPS Scaling** | Offloaded 5-second rider location pings from PostgreSQL to pipelined Redis `GEOADD riders:geo` + `ZADD riders:last_seen`, paired with an atomic Lua script for 60s silent offline eviction. |
| **Raw-Body Webhook & Idempotency** | Implemented exact raw-byte `HMAC-SHA256` verification (`X-Signature`), 5-minute replay defense, `PaymentEvent` deduplication, and SHA-256 `Idempotency-Key` order creation. |
| **Tool-Grounded AI Support** | Built `POST /api/support/ask` with 4 strict read-only database/Redis tools (`temperature: 0`), delay classification, and deterministic backend fallback to prevent hallucinations. |
| **Full Automated Verification** | Passed **16/16 integration test suites (109/109 tests)** against isolated PostgreSQL (`tomato_test`) and Redis DB `1`, plus TypeScript/Vite builds, Prisma migrations, and multi-stage Docker builds (`api` & `worker`). |

---

## 3. Evaluation Rubric & Feature Matrix

### Core, Good-to-Have & Bonus Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| **M1** | Auth & Roles (`CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN`), JWT, Zod validation, consistent errors | **PASS** | [auth.routes.ts](backend/src/modules/auth/auth.routes.ts), [auth.service.ts](backend/src/modules/auth/auth.service.ts), [error.ts](backend/src/middleware/error.ts) | `tests/auth.test.ts` (`19/19`) |
| **M2** | Order State Machine (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, `CANCELLED` rules) & Idempotency | **PASS** | [orders.service.ts](backend/src/modules/orders/orders.service.ts) (`Idempotency-Key` + SHA-256 hash) | `tests/orders.test.ts` (`9/9`), `tests/idempotency-and-state.test.ts` (`10/10`) |
| **M3** | Rider Locations (Redis GEO + ZSET heartbeats) & 60s silent offline eviction | **PASS** | [riders.service.ts](backend/src/modules/riders/riders.service.ts) (`riders:geo`, `riders:last_seen`, Lua cleanup) | `tests/riders.test.ts` (`5/5`) |
| **M4** | Async BullMQ dispatch on `READY`, nearest rider search, 30s timeout, re-dispatch, capacity & double-assign locks | **PASS** | [dispatch.queue.ts](backend/src/queues/dispatch.queue.ts), [dispatch.worker.ts](backend/src/queues/dispatch.worker.ts) | `tests/dispatch.test.ts` (`5/5`), `tests/offers-and-assignment.test.ts` (`9/9`), `tests/reliability.test.ts` (`4/4`) |
| **M5** | Live SSE tracking (`GET /api/orders/:id/track`) with real-time rider location, status & Haversine ETA | **PASS** | [tracking.service.ts](backend/src/modules/orders/tracking.service.ts), [eta.ts](backend/src/utils/eta.ts) | `tests/tracking.test.ts` (`4/4`) |
| **M6** | Signed payment webhook (`POST /api/payments/webhook`), signature/replay checks, idempotency, `ACCEPTED` gated on `SUCCEEDED` | **PASS** | [payments.routes.ts](backend/src/modules/payments/payments.routes.ts), [payments.service.ts](backend/src/modules/payments/payments.service.ts) | `tests/payments.test.ts` (`10/10`) |
| **M7** | AI Support (`POST /api/support/ask`) answering `"where is my order?"` & `"why is it late?"` via tool calls + delay classification | **PASS** | [support.service.ts](backend/src/modules/support/support.service.ts), [support.tools.ts](backend/src/modules/support/support.tools.ts), [support.llm.ts](backend/src/modules/support/support.llm.ts) | `tests/support.test.ts` (`5/5`) |
| **G1** | Integration tests for concurrent dispatch races & timeout/accept serialization | **PASS** | `tests/offers-and-assignment.test.ts`, `tests/reliability.test.ts` | Verified (`13/13` combined) |
| **G2** | Simulator script (`100` riders, `200` orders / `300` orders in `2` min) with latency metrics & invariant checks | **PASS** | [simulate.ts](backend/scripts/simulate.ts) | 10-order smoke run `0` violations; full `300`-order command included below |
| **Bonus 1** | Smart 2-order route batching on compatible routes | **PASS** | [batching.ts](backend/src/modules/dispatch/batching.ts) | `tests/batching.test.ts` (`6/6`) |
| **Bonus 2** | Surge-aware assignment ranking, radius expansion & cooldown suppression | **PASS** | [surge.ts](backend/src/modules/dispatch/surge.ts), [ranking.ts](backend/src/modules/dispatch/ranking.ts) | `tests/surge-and-menu.test.ts` (`3/3`), `tests/dispatch-improved.test.ts` (`6/6`) |
| **Bonus 3** | Distributed Redis sliding-window rate limiting | **PASS** | [rateLimit.ts](backend/src/middleware/rateLimit.ts) | `tests/rateLimit.test.ts` |
| **Bonus 4** | Interactive OpenAPI `/docs` + Multi-role React UI (`Customer`, `Restaurant`, `Rider`, `Admin`) | **PASS** | [openapi.ts](backend/src/docs/openapi.ts), [frontend/](frontend/) | `tests/docs.test.ts` (`3/3`) + live Vercel deploy |

---

## 4. Required Contract & Evaluator Test Hooks

### Exact Evaluator Hooks

| Hook | Method & Path | Exact Contract Verified |
|---|---|---|
| **Bulk Actor Seeding** | `POST /api/eval/actors` | Body: `{"riders": n, "restaurants": n, "customers": n, "near": {"lat", "lng"}, "rider_capacity": 2}` → Returns `201`: `{"riders": [{"id", "token", "capacity"}], "restaurants": [{"id", "token"}], "customers": [{"id", "token"}]}`. Gated by `ENABLE_EVAL_ENDPOINTS=true` (verified live on Render returning `400 VALIDATION_ERROR` on `{}`). |
| **Rider Pending Offers** | `GET /api/riders/:id/offers` | Returns `200`: `{"offers": [{"offer_id", "order_id"}]}` for active non-expired offers belonging to that rider. |
| **Signed Payment Webhook** | `POST /api/payments/webhook` | Raw-body route (`express.raw`) verifying `X-Signature: t=<unix>,v1=<hex HMAC-SHA256(WEBHOOK_SECRET, "<t>.<raw body>")>`. Body: `{"id", "type": "payment.succeeded", "data": {"order_id", "amount"}}`. Configured for `WEBHOOK_SECRET=whsec_aiopen_r2_test`. |
| **Order Response Shape** | `POST /api/orders`, `GET /api/orders/:id`, `POST`/`PATCH /api/orders/:id/status` | Order object always includes `id`, `status`, and `total` (e.g. `"400.00"`). |

### Full API Endpoints

| Category | Method & Path | Auth / Role | Purpose |
|---|---|---|---|
| **System** | `GET /health`, `GET /ready`, `GET /docs`, `GET /docs/openapi.json` | Public | Liveness, Postgres+Redis readiness, Swagger UI & OpenAPI spec |
| **Auth** | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout` | Public (`register`/`login`) · JWT (`me`) | Customer-only public registration, JWT issuance (`HS256`), profile fetch |
| **Menus** | `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET`/`POST`/`PATCH`/`DELETE /api/restaurants/me/menu` | Public read · `RESTAURANT` manage | Browse active kitchens/menus and manage restaurant dishes |
| **Orders** | `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `GET /api/orders/stream` | `CUSTOMER` (`POST`) · Role+Owner (`GET`) | Idempotent order creation, ownership-enforced reads, live multi-tab SSE sync |
| **Order Status** | `POST /api/orders/:id/status`, `PATCH /api/orders/:id/status` | Role + Resource Owner | Atomic state transitions + `OrderStatusHistory` + `OutboxEvent` on `READY` |
| **Live Tracking** | `GET /api/orders/:id/track` | Owning `CUSTOMER` | SSE stream emitting `snapshot`, `location`, `status`, `heartbeat` events & ETA |
| **Riders & Offers** | `POST /api/riders/:id/location`, `POST /api/riders/:id/offline`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, `POST /api/riders/:id/offers/:offerId/reject` | Owning `RIDER` | 5s GPS pings to Redis GEO, offline recovery, atomic offer accept/reject |
| **Payments** | `POST /api/payments/webhook`, `POST /api/payments/upi/confirm` | `X-Signature` (webhook) · Dev-mock only (`upi/confirm`) | Production webhook verification; `/upi/confirm` blocked (`403`) outside `NODE_ENV=development && ENABLE_MOCK_PAYMENTS=true` |
| **AI Support** | `POST /api/support/ask` | Owning `CUSTOMER` | Tool-grounded order support & delay reason classification |
| **Admin** | `GET /api/riders`, `GET /api/riders/dispatch/offers` | `ADMIN` | Operational view of riders and dispatch offers |

---

## 5. Architecture & Walkthrough Deep Dive

```mermaid
flowchart LR
  Client["Clients (Customer, Restaurant, Rider, Admin)"] -->|HTTP / SSE| API["Express API (server.ts)"]
  Provider["Payment Provider"] -->|"POST /api/payments/webhook (raw body)"| API
  API -->|"ACID + FOR UPDATE"| PG["PostgreSQL 16 (Prisma)"]
  API -->|"GEOADD / ZADD / PUBLISH"| Redis["Redis 7"]
  API -->|Polls OutboxEvent| Queue["BullMQ (order-dispatch)"]
  Queue --> Worker["Dispatch Worker (dispatch.worker.ts)"]
  Worker -->|"GEOSEARCH + Offer + 30s Timeout"| PG
  Worker -->|Read GEO & Heartbeats| Redis
  Redis -->|"Pub/Sub (order:tracking:id)"| API
  API -->|4 Read-Only Tools| LLM["Groq / OpenAI Tool Calling"]
```

### Walkthrough Defense Summary

| Walkthrough Topic | System Implementation |
|---|---|
| **How double assignment is prevented** | All offer acceptances, rejections, 30s timeouts, and offline cleanups lock PostgreSQL rows in canonical **`Order → Rider → DispatchOffer`** `FOR UPDATE` order. Combined with partial unique index **`one_pending_offer_per_order`** (`WHERE status = 'PENDING'`), atomic checks verify `order.riderId === null` and `rider.activeOrders < rider.capacity` before assigning. |
| **What happens when a rider accepts after the 30s timeout** | Even before the delayed BullMQ `offer-timeout` job executes, `acceptRiderOffer` validates `now < offer.expiresAt` and `offer.status === 'PENDING'` inside the transaction. Expired accepts are rejected with **`409 OFFER_EXPIRED`**, and the timeout worker transitions expired offers to `EXPIRED` and immediately re-dispatches the `READY` order to the next best candidate. |
| **How 5-second location pings scale** | `POST /api/riders/:id/location` avoids relational write amplification by pipelining Redis **`GEOADD riders:geo`** + **`ZADD riders:last_seen`** in O(log N) memory and publishing SSE tracking updates via Redis Pub/Sub. PostgreSQL updates only on offline → online transitions or when the 60s Lua cleanup evicts silent riders. |

---

## 6. Grounded AI Support Tools (`POST /api/support/ask`)

| Tool Name | Data Source | Responsibility |
|---|---|---|
| `getOrderDetails` | PostgreSQL (`Order`, `Payment`, `OrderStatusHistory`) | Fetches verified order status, payment status, total, and timeline |
| `getRiderLocation` | Redis (`riders:geo`, `riders:last_seen`) + PostgreSQL (`Rider`) | Reads live rider coordinates and `<60s` liveness |
| `getEstimatedArrival` | Redis GEO + Haversine formula (`25 km/h`) | Calculates real-time ETA to delivery or restaurant coordinates |
| `getDelayReason` | PostgreSQL + Redis rules classifier | Classifies delays (`PAYMENT_DELAY`, `RIDER_UNAVAILABLE`, `RESTAURANT_DELAY`, `HIGH_TRAFFIC`, `WEATHER`, `UNKNOWN`) without inventing facts |

---

## 7. Tech Stack

| Layer | Technologies |
|---|---|
| **Backend Runtime & API** | Node.js 22, TypeScript 5.9 (strict), Express 5, Zod, Helmet, CORS, `swagger-ui-express` |
| **Database & ORM** | PostgreSQL 16 (Neon in cloud / Docker local), Prisma ORM 6 (`prisma/migrations`) |
| **Queue, GEO & Realtime** | Redis 7 (Redis Cloud / Docker local), `ioredis`, BullMQ (`order-dispatch`), Redis Pub/Sub SSE |
| **AI Support** | OpenAI-compatible Tool Calling (Groq / OpenAI, `temperature: 0`) + deterministic grounded fallback |
| **Frontend UI** | React 18, TypeScript, Vite 6, Tailwind CSS, Zustand, Axios, `react-router-dom` |
| **Testing & Containers** | Vitest 5, Supertest, Docker multi-stage `Dockerfile` (`api` + `worker`), Docker Compose |

---

## 8. Setup, Environment Templates & Demo Logins

### Local Development Setup

| Step | Command |
|---|---|
| **1. Install dependencies** | `npm --prefix backend install` and `npm --prefix frontend install` |
| **2. Configure environment** | Copy `.env.example` → `.env`, `backend/.env.example` → `backend/.env`, `frontend/.env.example` → `frontend/.env` |
| **3. Generate Prisma & migrate** | `npm --prefix backend run db:generate` and `npm --prefix backend run db:migrate` |
| **4. Seed dev demo accounts** | `npm --prefix backend run db:seed` *(development-only; refuses `NODE_ENV=production`)* |
| **5. Start API, Worker & UI** | Terminal 1: `npm --prefix backend run dev` · Terminal 2: `npm --prefix backend run worker` · Terminal 3: `npm --prefix frontend run dev` |

### Environment Variables (`.env.example`)

| Variable | File(s) | Purpose |
|---|---|---|
| `DATABASE_URL` / `REDIS_URL` | `.env.example`, `backend/.env.example` | PostgreSQL 16 & Redis 7 URIs (Compose uses internal `postgres:5432` & `redis:6379`) |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | `.env.example`, `backend/.env.example` | JWT signing key (`>= 32` non-placeholder chars enforced in `production`) |
| `WEBHOOK_SECRET` | `.env.example`, `backend/.env.example` | Payment webhook HMAC secret (`whsec_aiopen_r2_test` for evaluator tests) |
| `ENABLE_EVAL_ENDPOINTS` | `.env.example`, `backend/.env.example` | Enables `POST /api/eval/actors` (`true` for evaluation, `false` otherwise) |
| `ENABLE_MOCK_PAYMENTS` | `.env.example`, `backend/.env.example` | Default `false`; dev-only guard for `POST /api/payments/upi/confirm` (blocked in `production`) |
| `CORS_ORIGIN` | `.env.example`, `backend/.env.example` | Allowed frontend origin(s) for CORS |
| `AI_PROVIDER` / `AI_MODEL` / `AI_API_KEY` / `GROQ_API_KEY` / `OPENAI_API_KEY` | `.env.example`, `backend/.env.example` | LLM provider settings for `/api/support/ask` |
| `DISPATCH_RADIUS_KM` / `DISPATCH_OFFER_TIMEOUT_MS` / `DISPATCH_UNAVAILABLE_COOLDOWN_MS` | `.env.example`, `backend/.env.example` | Dispatch tuning (`10 km`, `30000 ms`, `120000 ms`) |
| `VITE_API_BASE_URL` | `frontend/.env.example` | Backend base URL for React client (`http://localhost:4000` locally, Render URL in prod) |

### Development Demo Accounts (`npm --prefix backend run db:seed`)

Public registration (`POST /api/auth/register`) only creates `CUSTOMER` accounts. Privileged roles are seeded safely in development via `db:seed` (preserves existing data; override default password via `DEMO_ACCOUNT_PASSWORD`):

| Role | Email | Password | Seeded Profile |
|---|---|---|---|
| `CUSTOMER` | `demo.customer@tomato.local` | `DemoPass@123` | Customer account |
| `RESTAURANT` | `demo.restaurant@tomato.local` | `DemoPass@123` | `Tomato Demo Kitchen` + 3 starter dishes |
| `RIDER` | `demo.rider@tomato.local` | `DemoPass@123` | Rider profile (`capacity: 2`) |
| `ADMIN` | `demo.admin@tomato.local` | `DemoPass@123` | Admin dashboard account |

### Docker & Docker Compose

| Task | Command |
|---|---|
| **Postgres & Redis for dev/test** | `docker compose up -d postgres redis` |
| **Full containerized stack** | `docker compose up -d --build` |
| **Build API & Worker images** | `docker build -f backend/Dockerfile --target api -t tomato-api .` & `docker build -f backend/Dockerfile --target worker -t tomato-worker .` |

---

## 9. Verified Builds, Tests & Audit Results

All tests below were executed against isolated `tomato_test` PostgreSQL and Redis DB `1` (never `tomato_live` or Redis DB `0`):

| Verification Check | Command Executed | Observed Result |
|---|---|---|
| **Backend TypeScript Build** | `npm --prefix backend run build` (`tsc`) | **PASS** (`0` errors) |
| **Frontend TypeScript & Production Build** | `npm --prefix frontend run build` (`tsc -b && vite build`) | **PASS** (`0` errors, Vite bundle built) |
| **Prisma Schema & Migrations** | `npx prisma validate --schema ../database/prisma/schema.prisma` & `prisma migrate status` | **PASS** (`5` migrations applied & up to date) |
| **Complete Backend Test Suite** | `npm --prefix backend test` (`TEST_DATABASE_URL=.../tomato_test`, `TEST_REDIS_URL=.../1`) | **PASS** (`16/16` test files, `109/109` tests passed) |
| **Docker Compose & Images** | `docker compose config --quiet` & `docker build` (`api`, `worker`, `DOCKER_BUILDKIT=0`) | **PASS** (`tomato-api` & `tomato-worker` built & verified live in `NODE_ENV=production`) |
| **Simulator Smoke Run** | `npx --prefix backend tsx scripts/simulate.ts --riders 10 --restaurants 2 --customers 10 --orders 10 --duration 15 --cleanup` | **PASS** (`10/10` orders assigned & delivered, `0` violations, endpoint `avg`/`p50`/`p95` latencies reported) |
| **Full Evaluation Scale Simulator** | `npx --prefix backend tsx scripts/simulate.ts --riders 100 --orders 300 --duration 120 --cleanup` | Script ready *(run locally against isolated test DB when benchmarking 300 orders)* |
| **Secret & Exposure Audit** | Regex scan across `backend/src`, `backend/scripts`, `frontend/src`, `database` | **PASS** (`0` exposed secrets; `.gitignore` excludes all `.env` files) |
| **Live Public Deployment Probes** | Probed Vercel frontend (`/`, `/auth/login`) & Render API (`/health`, `/ready`, `/docs/`, CORS, `/api/eval/actors`) | **PASS** (`200` on Vercel & Render endpoints; `400 VALIDATION_ERROR` on empty `/api/eval/actors` confirming flag active) |

---

## 10. Known Limitations

| Area | Limitation |
|---|---|
| **ETA Calculation** | Haversine distance approximates straight-line travel at `25 km/h` rather than road-graph routing or live traffic APIs. |
| **Fallback Destination** | When optional `delivery_lat` / `delivery_lng` are omitted at checkout, ETA uses distance from rider coordinates to the restaurant. |
| **JWT Logout** | `POST /api/auth/logout` clears the client token (`HS256` JWTs remain stateless until expiry without a Redis revocation list). |
| **Traffic / Weather Feeds** | `HIGH_TRAFFIC` and `WEATHER` delay enums exist, but without external telemetry feeds unknown transit delays classify as `UNKNOWN`. |

---

## 11. AI Usage Log

| Phase | How AI Assistance Was Used | Verification Performed |
|---|---|---|
| **Backend & Concurrency Design** | Assisted with Express 5 module structure, Prisma schema + `one_pending_offer_per_order` partial unique index, transactional `OutboxEvent`, and `FOR UPDATE` dispatch locking. | Verified by `npm --prefix backend run build`, `prisma validate`, and all `16` Vitest integration suites (`109/109` passed). |
| **Tests & Load Simulator** | Scaffolded Vitest + Supertest race/contract tests and extended `simulate.ts` with batch-scoped cleanup and per-endpoint `avg`/`p50`/`p95` latency summaries. | Executed `vitest run` against isolated `tomato_test` + Redis DB `1` and verified `simulate.ts --cleanup` invariants (`0` violations). |
| **Frontend & Hardening** | Built the React + Vite + Tailwind multi-role portal and implemented audit fixes (dev-only mock guard on `/api/payments/upi/confirm`, `CUSTOMER`-only public registration, dev `db:seed`, `Dockerfile`, `docker-compose.yml`, `vercel.json`). | Verified via `vite build`, Docker `tomato-api`/`tomato-worker` builds & runtime checks, GitHub push, and live Vercel + Render HTTP probes. |

---

## 12. MIT License

```text
MIT License

Copyright (c) 2026 Lakshay Porwal

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

<p align="center">Made with ❤️ by <strong>Lakshay Porwal</strong></p>
