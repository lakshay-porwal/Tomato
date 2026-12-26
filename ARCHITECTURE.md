# Tomato — System Architecture

This document summarizes the system architecture, PostgreSQL/Redis data model, concurrency-control guarantees, and engineering trade-offs for Tomato.

---

## 1. Architecture Diagram

```mermaid
flowchart LR
  Client["Clients (Customer, Restaurant, Rider, Admin)"] -->|HTTP / SSE| API["Express API (backend/src/server.ts)"]
  Provider["Payment Provider"] -->|"POST /api/payments/webhook (raw body)"| API
  API -->|"ACID + FOR UPDATE"| PG["PostgreSQL 16 (Prisma)"]
  API -->|"GEOADD / ZADD / PUBLISH"| Redis["Redis 7"]
  API -->|Polls OutboxEvent| Queue["BullMQ (order-dispatch)"]
  Queue --> Worker["Dispatch Worker (backend/src/queues/dispatch.worker.ts)"]
  Worker -->|"GEOSEARCH + Offer Creation + 30s Timeout"| PG
  Worker -->|Read GEO & Heartbeats| Redis
  Redis -->|"Pub/Sub (order:tracking:id)"| API
  API -->|Read-only Tools| LLM["Groq / OpenAI Tool Calling"]
```

### Runtime Processes
- **API Service (`backend/src/server.ts`)**: Handles JWT auth, order creation/state transitions, raw-body HMAC webhooks, Redis GEO location pings, SSE tracking/sync streams, OpenAPI `/docs`, and grounded AI support. Also runs the `OutboxEvent` publisher loop (`250ms` interval) and stale-rider cleanup job.
- **Dispatch Worker (`backend/src/queues/dispatch.worker.ts`)**: Independent BullMQ consumer on queue `order-dispatch` handling initial order dispatch (`dispatch-order`), delayed retries (`dispatch-retry`), and 30-second offer timeouts (`offer-timeout`).

---

## 2. Data Model

### Entity-Relationship Diagram

```mermaid
erDiagram
  User ||--o| Restaurant : owns
  User ||--o| Rider : owns
  User ||--o{ Order : places
  User ||--o{ OrderStatusHistory : changes
  Restaurant ||--o{ MenuItem : offers
  Restaurant ||--o{ Order : receives
  Rider ||--o{ Order : delivers
  Rider ||--o{ DispatchOffer : receives
  Order ||--|{ OrderItem : contains
  MenuItem ||--o{ OrderItem : referenced_by
  Order ||--o| Payment : has
  Order ||--o{ DispatchOffer : generates
  Order ||--o{ OrderStatusHistory : logs
```

### Core PostgreSQL Tables (`database/prisma/schema.prisma`)
- **`User`**: `id` (UUID), `name`, `email` (unique), `password` (`bcryptjs`), `role` (`CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN`).
- **`Restaurant`**: `id`, `userId` (unique FK → `User`), `name`, `latitude`, `longitude`.
- **`MenuItem`**: `id`, `restaurantId` (FK → `Restaurant`), `name`, `price` (`Decimal(10,2)`), `isAvailable`.
- **`Rider`**: `id`, `userId` (unique FK → `User`), `capacity`, `activeOrders`, `isOnline`, `lastSeen`.
- **`Order`**: `id`, `customerId`, `restaurantId`, `riderId` (nullable), `status` (`PLACED`, `ACCEPTED`, `READY`, `PICKED_UP`, `DELIVERED`, `CANCELLED`), `paymentStatus` (`PENDING`, `SUCCEEDED`, `FAILED`), `paymentMethod` (`ONLINE`, `UPI`, `COD`), `total` (`Decimal(10,2)`), `idempotencyKey` (unique), `requestHash`, `deliveryLatitude`, `deliveryLongitude`, `estimatedEtaMinutes`.
- **`OrderItem`**: Server-computed line snapshots (`quantity`, `unitPrice`, `subtotal`).
- **`Payment` & `PaymentEvent`**: Tracks payment status per order (`orderId` unique) and webhook idempotency (`eventId` unique).
- **`DispatchOffer`**: `id`, `orderId`, `riderId`, `status` (`PENDING`, `ACCEPTED`, `EXPIRED`, `REJECTED`), `expiresAt`.
- **`OrderStatusHistory`**: Audit trail of every order state change and actor.
- **`OutboxEvent`**: Transactional outbox rows (`ORDER_READY`) with `processedAt` set only after BullMQ enqueue succeeds.

### Key Database Constraints & Redis Structures
- **Partial Unique Index (`one_pending_offer_per_order`)**: `CREATE UNIQUE INDEX "one_pending_offer_per_order" ON "DispatchOffer" ("orderId") WHERE "status" = 'PENDING'::"OfferStatus"` — enforces at most one active `PENDING` offer per order while keeping expired/rejected history.
- **Redis GEO (`riders:geo`) & Heartbeat ZSET (`riders:last_seen`)**: Stores 5-second rider GPS pings in memory via pipelined `GEOADD` + `ZADD` without hammering PostgreSQL on every ping; riders silent for 60 seconds are evicted atomically via Lua script.
- **Redis Pub/Sub Channels**: `order:tracking:<orderId>` (customer SSE live tracking) and `orders:live-sync` (multi-tab updates).

---

## 3. Concurrency Safety & Scaling

- **Double-assignment prevention**: Every offer acceptance, rejection, timeout expiry, and rider-offline release acquires PostgreSQL row locks (`SELECT ... FOR UPDATE`) in canonical `Order → Rider → DispatchOffer` order, checks `status === PENDING`, `now < expiresAt`, `order.riderId === null`, `isOnline`, and `activeOrders < capacity`, and is backed by `one_pending_offer_per_order`.
- **Order idempotency**: `POST /api/orders` requires `Idempotency-Key`, hashes the payload with SHA-256, and handles concurrent retries cleanly via PostgreSQL unique constraint (`Order.idempotencyKey`), returning `200` for identical replays and `409` on payload/user mismatch.
- **Transactional Outbox**: Transitioning an order to `READY` inserts an `OutboxEvent` inside the same database transaction as the `Order` update, preventing lost dispatches if Redis is temporarily unreachable.

---

## 4. Design Trade-Offs

- **Greedy scoring + 2-order local batching vs. global VRP solver**: Evaluating the top-20 nearby Redis GEO riders with weighted scoring (45% proximity, 25% route/detour, 20% capacity/idle headroom, 10% heartbeat freshness) keeps dispatch latency sub-second under load, trading away global multi-rider combinatorial optimality.
- **Straight-line Haversine ETA (`25 km/h`) vs. road routing**: Avoids external routing API latency and rate limits and works deterministically offline, at the cost of not modeling one-way roads or live traffic.
- **Pending offer load cap (`activeOrders + activePendingOffers < min(capacity, 2)`)**: Prevents flooding one rider with simultaneous offers during spikes; when only one rider is online, overflow orders wait in `dispatch-retry` (`10s` delay) until an active offer settles.
- **Consecutive timeout cooldown (`2` unanswered timeouts → `120s` cooldown)**: Prevents stalled riders from repeatedly blocking customer orders before the 60s heartbeat eviction triggers, clearing immediately on the next `POST /api/riders/:id/location` ping or offer acceptance.
- **Stateless JWT logout & local dev mock isolation**: Short-lived `HS256` JWTs keep auth stateless without a DB lookup per request (trading instant server-side revocation before expiry); `POST /api/payments/upi/confirm` is gated strictly to `NODE_ENV=development && ENABLE_MOCK_PAYMENTS=true` so production payments succeed only via signed webhooks (`POST /api/payments/webhook`).
