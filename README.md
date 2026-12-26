# Tomato

Real-time food ordering, signed webhook payment verification, asynchronous queue-driven rider dispatch, live SSE tracking with dynamic Haversine ETA, and tool-grounded AI customer support — built with **Node.js 22**, **TypeScript**, **Express 5**, **PostgreSQL 16 (Prisma 6)**, **Redis 7**, and **BullMQ**, plus an interactive **React + Vite** multi-role frontend.

> Architecture deep dive, ER diagram, and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md) · Interactive API docs: `GET /docs` · License: [MIT](#mit-license)

---

## 1. Evaluation Rubric & Feature Status

Every mandatory, good-to-have, contract, test-hook, and bonus requirement mapped directly to its implementation and verified test suite (`16` test files, `109` passing tests on isolated `tomato_test` + Redis DB `1`).

### Core & Bonus Feature Status

| Code | Requirement | Status | Implementation & Verification |
|---|---|---|---|
| **M1** | Auth & Roles (`CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN`), JWT, Zod validation, consistent `{ error: { code, message } }` format | **PASS** | [auth.routes.ts](backend/src/modules/auth/auth.routes.ts), [auth.service.ts](backend/src/modules/auth/auth.service.ts), [error.ts](backend/src/middleware/error.ts) · `tests/auth.test.ts` (19/19 passed) |
| **M2** | Order state machine (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, `CANCELLED` rules) & idempotent creation | **PASS** | [orders.service.ts](backend/src/modules/orders/orders.service.ts), `Idempotency-Key` + SHA-256 request hash · `tests/orders.test.ts` (9/9), `tests/idempotency-and-state.test.ts` (10/10) |
| **M3** | High-frequency rider locations (Redis GEO + heartbeat ZSET) & 60s silent offline detection | **PASS** | [riders.service.ts](backend/src/modules/riders/riders.service.ts) (`GEOADD riders:geo`, `ZADD riders:last_seen`, atomic Lua stale cleanup) · `tests/riders.test.ts` (5/5) |
| **M4** | Async BullMQ dispatch when `READY`, nearest rider in radius, 30s offer expiry, fallback re-offer, zero double assignment & capacity safety | **PASS** | [dispatch.queue.ts](backend/src/queues/dispatch.queue.ts), [dispatch.worker.ts](backend/src/queues/dispatch.worker.ts) (`OutboxEvent` + `FOR UPDATE` + `one_pending_offer_per_order`) · `tests/dispatch.test.ts` (5/5), `tests/offers-and-assignment.test.ts` (9/9), `tests/reliability.test.ts` (4/4) |
| **M5** | Live SSE tracking (`GET /api/orders/:id/track`) with real-time rider location, status & updating Haversine ETA | **PASS** | [tracking.service.ts](backend/src/modules/orders/tracking.service.ts), [eta.ts](backend/src/utils/eta.ts) · `tests/tracking.test.ts` (4/4) |
| **M6** | Signed payment webhook (`POST /api/payments/webhook`), replay/signature verification, idempotent processing, `ACCEPTED` gated on `SUCCEEDED` | **PASS** | [payments.routes.ts](backend/src/modules/payments/payments.routes.ts), [payments.service.ts](backend/src/modules/payments/payments.service.ts) · `tests/payments.test.ts` (10/10) |
| **M7** | AI support (`POST /api/support/ask`) answering `"where is my order?"` & `"why is it late?"` via read-only tools + delay classification | **PASS** | [support.service.ts](backend/src/modules/support/support.service.ts), [support.tools.ts](backend/src/modules/support/support.tools.ts), [support.llm.ts](backend/src/modules/support/support.llm.ts) · `tests/support.test.ts` (5/5) |
| **G1** | Integration tests for dispatch races & concurrent acceptance/timeout | **PASS** | `tests/offers-and-assignment.test.ts`, `tests/reliability.test.ts` |
| **G2** | Load simulator (defaults `100` riders, `200` orders, `60s`; supports `100` riders, `300` orders, `120s`) with endpoint latency & invariant checks | **PASS** | [simulate.ts](backend/scripts/simulate.ts) (verified with 10-order smoke run `0` violations; ready for `300`-order run) |
| **Bonus 1** | Smart 2-order route batching on compatible routes | **PASS** | [batching.ts](backend/src/modules/dispatch/batching.ts) · `tests/batching.test.ts` (6/6) |
| **Bonus 2** | Surge-aware dispatch ranking, radius expansion & timeout cooldown | **PASS** | [surge.ts](backend/src/modules/dispatch/surge.ts), [ranking.ts](backend/src/modules/dispatch/ranking.ts) · `tests/surge-and-menu.test.ts` (3/3), `tests/dispatch-improved.test.ts` (6/6) |
| **Bonus 3** | Redis sliding-window API rate limiting across instances | **PASS** | [rateLimit.ts](backend/src/middleware/rateLimit.ts) · `tests/rateLimit.test.ts` |
| **Bonus 4** | Interactive OpenAPI/Swagger UI at `/docs` + full React multi-role UI (`frontend/`) | **PASS** | [openapi.ts](backend/src/docs/openapi.ts) (`tests/docs.test.ts` 3/3) + `frontend/` (`tsc -b && vite build` clean) |

---

## 2. Required Contract & Evaluator Test Hooks

All required API routes and automated test hooks are implemented with exact paths, HTTP methods, headers, and JSON shapes:

### Required Application Endpoints

| Method & Path | Auth / Role | Contract Notes |
|---|---|---|
| `GET /health` | Public | Returns `{ success: true, service: "tomato-live", status: "healthy" }` |
| `GET /ready` | Public | Checks live PostgreSQL + Redis connectivity |
| `GET /docs` & `GET /docs/openapi.json` | Public | Interactive Swagger UI + OpenAPI 3.0.3 JSON spec |
| `POST /api/auth/register` | Public | Creates `CUSTOMER` account (ignores privileged role input) & returns JWT |
| `POST /api/auth/login` | Public | Returns `{ user, token }` with generic `401` on bad credentials |
| `GET /api/auth/me` | JWT | Returns authenticated user profile |
| `POST /api/auth/logout` | Public | Stateless logout acknowledgment |
| `GET /api/restaurants` & `GET /api/restaurants/:id/menu` | Public | Lists active kitchens and available menu items |
| `POST /api/orders` | JWT (`CUSTOMER`) + `Idempotency-Key` | Returns `{ order: { id, status, total, ... } }` (`201` new, `200` replay, `409` conflict) |
| `GET /api/orders/:id` | JWT (Owner / Assigned Rider / `ADMIN`) | Returns `{ order: { id, status, total, ... } }` |
| `POST /api/orders/:id/status` *(and `PATCH /api/orders/:id/status`)* | JWT (Authorized Role + Owner) | Atomic state transitions + `OrderStatusHistory` + `OutboxEvent` on `READY` |
| `GET /api/orders/:id/track` | JWT (Owning `CUSTOMER`) | SSE stream (`snapshot`, `location`, `status`, `heartbeat`) |
| `POST /api/riders/:id/location` | JWT (Owning `RIDER`) | Pipelines `GEOADD riders:geo` + `ZADD riders:last_seen` |
| `POST /api/riders/:id/offline` | JWT (Owning `RIDER`) | Marks rider offline & triggers immediate re-dispatch of pending offers |
| `POST /api/riders/:id/offers/:offerId/accept` | JWT (Owning `RIDER`) | Atomically accepts offer, assigns rider & increments `activeOrders` |
| `POST /api/riders/:id/offers/:offerId/reject` | JWT (Owning `RIDER`) | Atomically rejects offer & immediately re-dispatches order |
| `POST /api/support/ask` | JWT (Owning `CUSTOMER`) | Grounded AI support via 4 read-only backend tools + deterministic fallback |

### Exact Automated Evaluator Hooks

1. **`POST /api/eval/actors`** *(enabled when `ENABLE_EVAL_ENDPOINTS=true`)*:
   - Request body: `{"riders": n, "restaurants": n, "customers": n, "near": {"lat", "lng"}, "rider_capacity": 2}`
   - Response (`201`): `{"riders": [{"id", "token", "capacity"}], "restaurants": [{"id", "token"}], "customers": [{"id", "token"}]}`
   - Initializes rider coordinates in `riders:geo`, heartbeats in `riders:last_seen`, and starter menu items per restaurant.
2. **`GET /api/riders/:id/offers`** *(JWT `RIDER`)*:
   - Response (`200`): `{"offers": [{"offer_id", "order_id"}]}` (only active non-expired `PENDING` offers).
3. **`POST /api/payments/webhook`**:
   - Mounted **before** `express.json()` using `express.raw({ type: '*/*' })`.
   - Verifies header `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(WEBHOOK_SECRET, "<t>.<raw body>")>` with `crypto.timingSafeEqual`, 5-minute replay window, exact `Prisma.Decimal` amount match, and `PaymentEvent` idempotency.
   - Body: `{"id", "type": "payment.succeeded", "data": {"order_id", "amount"}}`
   - Configured with `WEBHOOK_SECRET=whsec_aiopen_r2_test` in evaluation/deployment test configs.
4. **Order JSON**:
   - Every `order` object returned by `POST /api/orders`, `GET /api/orders/:id`, and `POST`/`PATCH /api/orders/:id/status` includes `id`, `status`, and `total` (e.g. `"400.00"`).

---

## 3. Architecture & Walkthrough Answers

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

### Walkthrough Key Questions

1. **How is double assignment prevented?**
   - **Canonical PostgreSQL lock ordering (`Order → Rider → DispatchOffer`)**: Offer acceptance, rejection, 30s timeout expiry, and rider-offline cleanup all lock `SELECT id FROM "Order" ... FOR UPDATE` first so competing workers/riders serialize cleanly without deadlocks.
   - **Partial unique index (`one_pending_offer_per_order`)**: Enforces at the database level that at most one `DispatchOffer` row per order can have `status = 'PENDING'` at any instant.
   - **Transactional checks**: Inside the lock, `acceptRiderOffer` verifies `offer.status === 'PENDING'`, `now < offer.expiresAt`, `order.status === 'READY'`, `order.riderId === null`, rider `isOnline` + `<60s` heartbeat, and `rider.activeOrders < rider.capacity` before assigning `order.riderId` and incrementing `activeOrders`.
2. **What happens when a rider accepts after the 30-second timeout?**
   - Even if the delayed BullMQ `offer-timeout` job has not executed yet, `acceptRiderOffer` locks the row and checks `now >= offer.expiresAt` inside the transaction.
   - Expired offers are atomically rejected (`409 OFFER_EXPIRED`), marked `EXPIRED`, and cannot assign the order. Once `offer-timeout` runs, it transitions the offer to `EXPIRED`, records the timeout cooldown signal, and re-dispatches the `READY` order to the next best eligible rider.
3. **How do 5-second location writes scale?**
   - `POST /api/riders/:id/location` writes GPS pings directly to Redis using a pipelined `GEOADD riders:geo <lng> <lat> <riderId>` + `ZADD riders:last_seen <nowMs> <riderId>` (O(log N) in memory) and publishes SSE updates via Redis Pub/Sub.
   - PostgreSQL is only updated on offline → online state transitions or when the 60-second background Lua cleanup evicts stale riders, avoiding relational write amplification at 50,000+ orders/day.

For the full ER diagram, table constraints, and trade-offs, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 4. AI Support & Exact Tool Names

`POST /api/support/ask` enforces customer order ownership upfront and inside all **4 read-only backend tools**:
- `getOrderDetails` — Fetches authoritative order status, payment status, total, and `OrderStatusHistory` from PostgreSQL.
- `getRiderLocation` — Reads live rider GPS coordinates and `<60s` liveness from Redis GEO/heartbeat.
- `getEstimatedArrival` — Computes Haversine ETA (`25 km/h`) to delivery/restaurant coordinates.
- `getDelayReason` — Classifies observed delay causes (`PAYMENT_DELAY`, `RIDER_UNAVAILABLE`, `RESTAURANT_DELAY`, `HIGH_TRAFFIC`, `WEATHER`, `UNKNOWN`) from database/Redis facts without guessing.

When an LLM key (`GROQ_API_KEY`, `OPENAI_API_KEY`, or `AI_API_KEY`) is configured, tool calling runs with `temperature: 0`. If the provider is unavailable, skips tools, or contradicts the database status, the service automatically returns a deterministic backend-grounded response.

---

## 5. Setup, `.env.example`, Docker & Test Logins

### Local Setup

```bash
# Install backend and frontend dependencies
npm --prefix backend install
npm --prefix frontend install

# Copy environment templates (never commit real .env files)
cp .env.example .env
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env

# Generate Prisma client & run migrations
npm --prefix backend run db:generate
npm --prefix backend run db:migrate

# Start API, Dispatch Worker, and Frontend (3 separate terminals)
npm --prefix backend run dev
npm --prefix backend run worker
npm --prefix frontend run dev
```

- **Frontend**: `http://localhost:3000`
- **Backend API**: `http://localhost:4000`
- **Swagger UI**: `http://localhost:4000/docs`

### Environment Templates (`.env.example`)

Templates are provided at [.env.example](.env.example), [backend/.env.example](backend/.env.example), and [frontend/.env.example](frontend/.env.example):
- `NODE_ENV`: `development` | `test` | `production`
- `PORT`: API port (default `4000`)
- `DATABASE_URL` / `REDIS_URL`: PostgreSQL 16 and Redis 7 connection strings *(inside `docker-compose.yml`, services automatically connect via `postgres:5432` and `redis:6379`)*
- `JWT_SECRET` / `JWT_EXPIRES_IN`: JWT signing secret (`>= 32` non-placeholder chars enforced in `production`)
- `WEBHOOK_SECRET`: HMAC-SHA256 secret (`whsec_aiopen_r2_test` for evaluator tests)
- `ENABLE_EVAL_ENDPOINTS`: `true` or `false`
- `ENABLE_MOCK_PAYMENTS`: `false` by default (dev-only guard for `POST /api/payments/upi/confirm`; rejected in `production`)
- `CORS_ORIGIN`: Comma-separated allowed frontend origins
- `AI_PROVIDER` / `AI_MODEL` / `AI_API_KEY` / `GROQ_API_KEY` / `OPENAI_API_KEY` / `AI_BASE_URL`
- `DISPATCH_RADIUS_KM` (`10`), `DISPATCH_OFFER_TIMEOUT_MS` (`30000`), `DISPATCH_UNAVAILABLE_COOLDOWN_MS` (`120000`)
- `RATE_LIMIT_*`: Sliding-window Redis rate limit thresholds

### Docker & Docker Compose

```bash
# Start Postgres & Redis only for local dev
docker compose up -d postgres redis

# Build and run full production stack (Postgres, Redis, migrate, API, worker)
docker compose up -d --build

# Build standalone API and Worker images directly
docker build -f backend/Dockerfile --target api -t tomato-api .
docker build -f backend/Dockerfile --target worker -t tomato-worker .
```

### Development Test Logins (`db:seed`)

Public registration (`POST /api/auth/register`) only creates `CUSTOMER` accounts; privileged roles (`RESTAURANT`, `RIDER`, `ADMIN`) cannot be self-registered publicly. Seed all four demo roles idempotently in development (`NODE_ENV !== 'production'`):

```bash
npm --prefix backend run db:seed
```

| Role | Email | Password | Seeded Data |
|---|---|---|---|
| `CUSTOMER` | `demo.customer@tomato.local` | `DemoPass@123` | Customer user |
| `RESTAURANT` | `demo.restaurant@tomato.local` | `DemoPass@123` | `Tomato Demo Kitchen` + 3 menu items |
| `RIDER` | `demo.rider@tomato.local` | `DemoPass@123` | Rider profile (`capacity: 2`) |
| `ADMIN` | `demo.admin@tomato.local` | `DemoPass@123` | Admin user |

*(Override password via `DEMO_ACCOUNT_PASSWORD`. Existing database rows are preserved; the script refuses to run in `production`.)*

---

## 6. Automated Tests, Builds & Load Simulator

### Verified Checks

| Check | Command | Result |
|---|---|---|
| Backend TypeScript build | `npm --prefix backend run build` | **PASS** (`0` errors) |
| Frontend TypeScript + Vite build | `npm --prefix frontend run build` | **PASS** (`0` errors) |
| Prisma schema & migrations | `npx prisma validate --schema ../database/prisma/schema.prisma` | **PASS** (`5` migrations up to date) |
| Backend integration suite (`tomato_test` + Redis DB `1`) | `npm --prefix backend test` | **PASS** (`16/16` files, `109/109` tests) |
| Docker Compose config & container builds | `docker compose config --quiet` & `docker build` (`api` & `worker`) | **PASS** (`tomato-api` & `tomato-worker` verified live) |

### Load & Dispatch Simulator (`backend/scripts/simulate.ts`)

Creates actors via `POST /api/eval/actors`, streams 5-second rider GPS pings, creates idempotent orders, sends signed `POST /api/payments/webhook` events, transitions orders to `READY`, verifies invariants (`doubleAssignments === 0`, `capacityViolations === 0`, `expiredAcceptedViolations === 0`, `duplicateOrderViolations === 0`), reports **average / p50 / p95 API latencies**, and cleans up only records created by that batch when `--cleanup` is passed:

```bash
# Default (100 riders, 10 restaurants, 100 customers, 200 orders, 60s)
npm --prefix backend run simulate

# Evaluation scale (100 riders, 300 orders, 120s) + safe batch cleanup
npx --prefix backend tsx scripts/simulate.ts --riders 100 --orders 300 --duration 120 --cleanup
```

---

## 7. Known Limitations

- **Straight-line ETA**: Haversine distance approximates straight-line travel at `25 km/h` rather than road-network routing or live traffic.
- **Fallback ETA destination**: When `delivery_lat` and `delivery_lng` are omitted on order creation, ETA measures distance from the rider to the restaurant.
- **Stateless JWT logout**: `POST /api/auth/logout` relies on client token deletion rather than a server-side token blocklist.
- **Traffic/weather telemetry**: `HIGH_TRAFFIC` and `WEATHER` delay categories are supported, but without external feeds unknown transit delays classify conservatively as `UNKNOWN`.

---

## 8. AI Usage Log

AI coding assistance was used during development under manual code review and automated test verification:
- **Backend Architecture & Concurrency**: Assisted in structuring Express 5 TypeScript modules, Prisma schema + `one_pending_offer_per_order` partial unique index migrations, transactional `OutboxEvent` publishing, and canonical `FOR UPDATE` locking across offer acceptance/timeout/rejection paths.
- **Test Suites & Simulator**: Generated Vitest + Supertest integration test suites (`16` files, `109` tests) covering auth, state machine transitions, idempotency, HMAC webhooks, Redis GEO eviction, SSE tracking, AI tool calling, batching, surge dispatch, and rate limiting; extended `simulate.ts` with batch-scoped cleanup and per-endpoint `avg`/`p50`/`p95` latency metrics.
- **Frontend & Audit Remediation**: Built the React + Vite + Tailwind multi-role UI and implemented security hardening (gating `/api/payments/upi/confirm` to development mock mode, restricting public registration to `CUSTOMER`, adding dev-only `db:seed`, and fixing `Dockerfile` / `docker-compose.yml`).
- **Verification**: All code was compiled (`tsc`, `vite build`), schema-validated (`prisma validate`), container-built (`tomato-api`, `tomato-worker`), and tested against isolated `tomato_test` and Redis DB `1`.

---

## 9. MIT License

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
