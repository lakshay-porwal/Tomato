import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { authenticate } from '../src/middleware/auth';
import { errorMiddleware } from '../src/middleware/error';
import {
  closeTrackingSubscriber,
  getActiveTrackingListenerCount,
  streamOrderTracking,
} from '../src/modules/orders/tracking.service';
import {
  calculateEtaMinutes,
  calculateHaversineDistanceKm,
  isValidCoordinates,
} from '../src/utils/eta';
import { signAuthToken } from '../src/utils/jwt';

interface ParsedSseEvent {
  id?: string;
  event: string;
  data: unknown;
}

class SseTestClient {
  public readonly statusCode: number;
  public readonly headers: http.IncomingHttpHeaders;
  public readonly events: ParsedSseEvent[] = [];
  public ended = false;
  private buffer = '';
  private waiters: Array<() => void> = [];
  private endWaiters: Array<() => void> = [];
  private readonly req: http.ClientRequest;
  private readonly res: http.IncomingMessage;

  private constructor(
    req: http.ClientRequest,
    res: http.IncomingMessage,
  ) {
    this.req = req;
    this.res = res;
    this.statusCode = res.statusCode ?? 0;
    this.headers = res.headers;

    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.flushEvents();
    });
    res.on('end', () => {
      this.ended = true;
      for (const resolve of this.endWaiters.splice(0)) {
        resolve();
      }
    });
  }

  static connect(
    baseUrl: string,
    path: string,
    headers: Record<string, string> = {},
  ): Promise<SseTestClient> {
    return new Promise((resolve, reject) => {
      const url = new URL(path, baseUrl);
      const req = http.request(
        url,
        {
          method: 'GET',
          headers,
        },
        (res) => {
          resolve(new SseTestClient(req, res));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  private flushEvents(): void {
    const frames = this.buffer.split('\n\n');
    this.buffer = frames.pop() ?? '';

    for (const frame of frames) {
      const lines = frame.split('\n').map((l) => l.trimEnd());
      let eventName = 'message';
      let id: string | undefined;
      const dataLines: string[] = [];

      for (const line of lines) {
        if (!line || line.startsWith(':')) {
          continue;
        }
        if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('id:')) {
          id = line.slice('id:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trim());
        }
      }

      if (dataLines.length > 0) {
        const rawData = dataLines.join('\n');
        this.events.push({
          id,
          event: eventName,
          data: JSON.parse(rawData),
        });
      }
    }

    for (const resolve of this.waiters.splice(0)) {
      resolve();
    }
  }

  async waitForEvent(
    predicate: (evt: ParsedSseEvent) => boolean,
    timeoutMs = 5000,
  ): Promise<ParsedSseEvent> {
    const existing = this.events.find(predicate);
    if (existing) {
      return existing;
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });

      const found = this.events.find(predicate);
      if (found) {
        return found;
      }
      if (this.ended) {
        break;
      }
    }

    throw new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(this.events)}`);
  }

  async waitForEnd(timeoutMs = 5000): Promise<void> {
    if (this.ended) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for SSE end')), timeoutMs);
      this.endWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  close(): void {
    this.res.destroy();
    this.req.destroy();
  }
}

async function cleanupTestState(): Promise<void> {
  await redis.flushdb();
  await prisma.outboxEvent.deleteMany();
  await prisma.paymentEvent.deleteMany();
  await prisma.orderStatusHistory.deleteMany();
  await prisma.dispatchOffer.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.menuItem.deleteMany();
  await prisma.rider.deleteMany();
  await prisma.restaurant.deleteMany();
  await prisma.user.deleteMany();
}

describe('Haversine ETA & Real-Time SSE Order Tracking', () => {
  let server: http.Server;
  let baseUrl: string;
  let customerAToken: string;
  let customerBToken: string;
  let ownerToken: string;
  let riderId: string;
  let riderToken: string;
  let restaurantId: string;
  let menuItemId: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await cleanupTestState();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [custA, custB, owner, riderUser] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Track Customer A',
          email: 'track-cust-a@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Track Customer B',
          email: 'track-cust-b@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Track Owner',
          email: 'track-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Track Rider',
          email: 'track-rider@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Track Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Masala Dosa',
        price: '120.00',
        isAvailable: true,
      },
    });

    const rider = await prisma.rider.create({
      data: { userId: riderUser.id, isOnline: false, capacity: 2, activeOrders: 0 },
    });

    customerAToken = signAuthToken({ sub: custA.id, role: Role.CUSTOMER });
    customerBToken = signAuthToken({ sub: custB.id, role: Role.CUSTOMER });
    ownerToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    riderId = rider.id;
    riderToken = signAuthToken({ sub: riderUser.id, role: Role.RIDER });
    restaurantId = restaurant.id;
    menuItemId = item.id;
  });

  afterAll(async () => {
    await closeTrackingSubscriber();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function createReadyAssignedOrder(): Promise<string> {
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerAToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      });
    expect(createRes.status).toBe(201);
    const orderId = createRes.body.order.id as string;

    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.SUCCEEDED },
    });

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: OrderStatus.ACCEPTED });

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: OrderStatus.READY });

    // Rider comes online with initial location (~2.2 km away) and accepts order
    await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 25.2338, lng: 75.8648 });

    const offer = await prisma.dispatchOffer.create({
      data: {
        orderId,
        riderId,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 30_000),
      },
    });

    const acceptRes = await request(app)
      .post(`/api/riders/${riderId}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(acceptRes.status).toBe(200);

    return orderId;
  }

  describe('ETA Calculation (Haversine)', () => {
    it('calculates non-negative Haversine distance and ETA, handles missing/invalid inputs, and decreases as rider moves closer', () => {
      const restaurantCoords = { lat: 25.2138, lng: 75.8648 };
      const farRider = { lat: 25.2438, lng: 75.8648 }; // ~3.33 km
      const nearRider = { lat: 25.2188, lng: 75.8648 }; // ~0.55 km

      const farDist = calculateHaversineDistanceKm(farRider, restaurantCoords);
      const nearDist = calculateHaversineDistanceKm(nearRider, restaurantCoords);
      expect(farDist).toBeGreaterThan(3);
      expect(nearDist).toBeLessThan(1);

      const farEta = calculateEtaMinutes(farRider, restaurantCoords);
      const nearEta = calculateEtaMinutes(nearRider, restaurantCoords);
      expect(farEta).toBeGreaterThan(nearEta!);
      expect(nearEta).toBeGreaterThanOrEqual(0);

      // Zero distance -> 0 ETA
      expect(calculateEtaMinutes(restaurantCoords, restaurantCoords)).toBe(0);

      // Missing or invalid coordinates -> null
      expect(calculateEtaMinutes(null, restaurantCoords)).toBeNull();
      expect(calculateEtaMinutes(restaurantCoords, undefined)).toBeNull();
      expect(calculateEtaMinutes({ lat: 95, lng: 75.8 }, restaurantCoords)).toBeNull();
      expect(calculateEtaMinutes({ lat: 25.2, lng: -181 }, restaurantCoords)).toBeNull();
      expect(calculateEtaMinutes({ lat: Number.NaN, lng: 75.8 }, restaurantCoords)).toBeNull();
      expect(calculateEtaMinutes(farRider, restaurantCoords, 0)).toBeNull();
      expect(isValidCoordinates({ lat: 25.2, lng: 75.8 })).toBe(true);
      expect(isValidCoordinates({ lat: 91, lng: 75.8 })).toBe(false);
    });
  });

  describe('SSE Endpoint (GET /api/orders/:id/track)', () => {
    it('rejects unauthorized requests (unauthenticated, other customer, and non-customer role)', async () => {
      const orderId = await createReadyAssignedOrder();

      const unauth = await request(app).get(`/api/orders/${orderId}/track`);
      expect(unauth.status).toBe(401);

      const otherCustomer = await request(app)
        .get(`/api/orders/${orderId}/track`)
        .set('Authorization', `Bearer ${customerBToken}`);
      expect(otherCustomer.status).toBe(403);

      const riderAttempt = await request(app)
        .get(`/api/orders/${orderId}/track`)
        .set('Authorization', `Bearer ${riderToken}`);
      expect(riderAttempt.status).toBe(403);
    });

    it('streams initial snapshot, live Redis Pub/Sub location & status events, reconnect snapshot, and terminates on DELIVERED', async () => {
      const orderId = await createReadyAssignedOrder();

      const client = await SseTestClient.connect(baseUrl, `/api/orders/${orderId}/track`, {
        Authorization: `Bearer ${customerAToken}`,
      });

      expect(client.statusCode).toBe(200);
      expect(client.headers['content-type']).toContain('text/event-stream');
      expect(client.headers['cache-control']).toBe('no-cache');
      expect(client.headers.connection).toBe('keep-alive');

      // 1. Initial snapshot
      const snapshotEvent = await client.waitForEvent((e) => e.event === 'snapshot');
      expect(snapshotEvent.data).toMatchObject({
        order_id: orderId,
        status: OrderStatus.READY,
      });
      const snapshotData = snapshotEvent.data as {
        location: { lat: number; lng: number } | null;
        eta_minutes: number | null;
      };
      expect(snapshotData.location).not.toBeNull();
      expect(snapshotData.location!.lat).toBeCloseTo(25.2338, 3);
      expect(snapshotData.location!.lng).toBeCloseTo(75.8648, 3);
      expect(snapshotData.eta_minutes).toBeGreaterThan(0);

      // 2. Live location & ETA event when rider moves closer
      await request(app)
        .post(`/api/riders/${riderId}/location`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ lat: 25.2158, lng: 75.8648 });

      const locEvent = await client.waitForEvent((e) => e.event === 'location');
      expect(locEvent.data).toMatchObject({
        lat: 25.2158,
        lng: 75.8648,
      });
      const locData = locEvent.data as { eta_minutes: number };
      expect(locData.eta_minutes).toBeLessThan(snapshotData.eta_minutes!);

      // 3. Reconnect support: new client with Last-Event-ID receives fresh snapshot
      const reconnected = await SseTestClient.connect(baseUrl, `/api/orders/${orderId}/track`, {
        Authorization: `Bearer ${customerAToken}`,
        'Last-Event-ID': snapshotEvent.id ?? '1',
      });
      const reconnectSnapshot = await reconnected.waitForEvent((e) => e.event === 'snapshot');
      expect(reconnectSnapshot.data).toMatchObject({
        order_id: orderId,
        status: OrderStatus.READY,
      });
      const reconnectData = reconnectSnapshot.data as {
        location: { lat: number; lng: number } | null;
      };
      expect(reconnectData.location!.lat).toBeCloseTo(25.2158, 3);
      expect(reconnectData.location!.lng).toBeCloseTo(75.8648, 3);
      reconnected.close();

      // 4. Live status events (PICKED_UP -> DELIVERED) and automatic termination
      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: OrderStatus.PICKED_UP });

      const pickedUpEvent = await client.waitForEvent(
        (e) => e.event === 'status' && (e.data as { status: string }).status === 'PICKED_UP',
      );
      expect(pickedUpEvent.data).toEqual({ status: 'PICKED_UP' });

      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: OrderStatus.DELIVERED });

      const deliveredEvent = await client.waitForEvent(
        (e) => e.event === 'status' && (e.data as { status: string }).status === 'DELIVERED',
      );
      expect(deliveredEvent.data).toEqual({ status: 'DELIVERED' });

      await client.waitForEnd();
      expect(client.ended).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      expect(getActiveTrackingListenerCount(orderId)).toBe(0);
    });

    it('cleans up Redis Pub/Sub listeners on client disconnect and emits heartbeat events', async () => {
      const orderId = await createReadyAssignedOrder();

      // Start an ephemeral app route with a fast 50ms heartbeat interval to verify heartbeats
      const hbApp = express();
      hbApp.get('/track-hb/:id', authenticate, async (req, res, next) => {
        try {
          await streamOrderTracking(req.params.id as string, req.user!, req, res, 50);
        } catch (err) {
          next(err);
        }
      });
      hbApp.use(errorMiddleware);

      const hbServer = await new Promise<http.Server>((resolve) => {
        const s = hbApp.listen(0, '127.0.0.1', () => resolve(s));
      });

      try {
        const hbAddr = hbServer.address() as AddressInfo;
        const hbClient = await SseTestClient.connect(
          `http://127.0.0.1:${hbAddr.port}`,
          `/track-hb/${orderId}`,
          { Authorization: `Bearer ${customerAToken}` },
        );

        await hbClient.waitForEvent((e) => e.event === 'snapshot');
        const hbEvent = await hbClient.waitForEvent((e) => e.event === 'heartbeat');
        expect(hbEvent.data).toHaveProperty('timestamp');
        expect(getActiveTrackingListenerCount(orderId)).toBe(1);

        hbClient.close();
        await new Promise((r) => setTimeout(r, 100));
        expect(getActiveTrackingListenerCount(orderId)).toBe(0);
      } finally {
        await new Promise<void>((resolve) => hbServer.close(() => resolve()));
      }
    });
  });
});
