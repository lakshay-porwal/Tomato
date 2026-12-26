import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OfferStatus, OrderStatus, PaymentStatus, Prisma, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import {
  closeTrackingSubscriber,
  getActiveTrackingListenerCount,
} from '../src/modules/orders/tracking.service';
import {
  closeDispatchQueue,
  DISPATCH_QUEUE_NAME,
  enqueueOrderDispatch,
  getDispatchQueue,
  publishPendingOutboxEvents,
} from '../src/queues/dispatch.queue';
import {
  createDispatchWorker,
  processOfferTimeoutJob,
} from '../src/queues/dispatch.worker';
import { signAuthToken } from '../src/utils/jwt';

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

describe('System Reliability, Method Compatibility & Edge Audits', () => {
  let customerToken: string;
  let ownerToken: string;
  let restaurantId: string;
  let menuItemId: string;
  let riderAId: string;
  let riderBId: string;
  let riderAToken: string;
  let riderBToken: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [customer, owner, riderUserA, riderUserB] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Rel Customer',
          email: 'rel-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Rel Owner',
          email: 'rel-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Rel Rider A',
          email: 'rel-rider-a@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Rel Rider B',
          email: 'rel-rider-b@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Rel Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Rel Noodles',
        price: '180.00',
        isAvailable: true,
      },
    });

    const [riderA, riderB] = await Promise.all([
      prisma.rider.create({
        data: { userId: riderUserA.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
      prisma.rider.create({
        data: { userId: riderUserB.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
    ]);

    customerToken = signAuthToken({ sub: customer.id, role: Role.CUSTOMER });
    ownerToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    restaurantId = restaurant.id;
    menuItemId = item.id;
    riderAId = riderA.id;
    riderBId = riderB.id;
    riderAToken = signAuthToken({ sub: riderUserA.id, role: Role.RIDER });
    riderBToken = signAuthToken({ sub: riderUserB.id, role: Role.RIDER });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeTrackingSubscriber();
    await closeDispatchQueue();
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function setupReadyOrderWithOnlineRiders(): Promise<string> {
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2200, lng: 75.8648 });

    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      });
    const orderId = createRes.body.order.id as string;

    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.SUCCEEDED },
    });

    // Exercise POST /api/orders/:id/status compatibility
    const acc = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(acc.status).toBe(200);

    const ready = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: OrderStatus.READY });
    expect(ready.status).toBe(200);

    return orderId;
  }

  it('supports POST /api/orders/:id/status and guarantees single rider when multiple riders race on one order', async () => {
    const orderId = await setupReadyOrderWithOnlineRiders();

    const offerA = await prisma.dispatchOffer.create({
      data: {
        orderId,
        riderId: riderAId,
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() + 30_000),
      },
    });

    // Rider A tries to accept while timeout re-offers to Rider B and Rider B also tries to accept
    const [acceptARes, timeoutRes] = await Promise.all([
      request(app)
        .post(`/api/riders/${riderAId}/offers/${offerA.id}/accept`)
        .set('Authorization', `Bearer ${riderAToken}`),
      processOfferTimeoutJob({ offerId: offerA.id, orderId }, { scheduleFollowUp: false }),
    ]);

    if (timeoutRes.status === 'expired_and_reoffered') {
      const acceptBRes = await request(app)
        .post(`/api/riders/${riderBId}/offers/${timeoutRes.nextOfferId}/accept`)
        .set('Authorization', `Bearer ${riderBToken}`);
      expect(acceptBRes.status).toBe(200);
    } else {
      expect(acceptARes.status).toBe(200);
    }

    const finalOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(finalOrder.riderId).not.toBeNull();

    const riders = await prisma.rider.findMany({ where: { id: { in: [riderAId, riderBId] } } });
    const totalActive = riders.reduce((sum, r) => sum + r.activeOrders, 0);
    expect(totalActive).toBe(1);
  });

  it('recovers pending jobs after worker restart and retries transiently failed jobs in BullMQ', async () => {
    const orderId = await setupReadyOrderWithOnlineRiders();

    // 1. Simulate worker restart: job is queued while no worker is running, then worker starts
    await enqueueOrderDispatch(orderId);

    const worker1 = createDispatchWorker();
    await worker1.close();

    const worker2 = createDispatchWorker();
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Worker 2 timed out')), 8000);
        worker2.worker.once('completed', () => {
          clearTimeout(timer);
          resolve();
        });
        worker2.worker.once('failed', (_job, err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(await prisma.dispatchOffer.count({ where: { orderId, status: OfferStatus.PENDING } })).toBe(
        1,
      );
    } finally {
      await worker2.close();
    }

    // 2. Simulate transient DB failure on first job attempt, verifying BullMQ automatic retry succeeds
    await prisma.dispatchOffer.deleteMany({ where: { orderId } });
    const queue = getDispatchQueue();
    const retryOrderId = await setupReadyOrderWithOnlineRiders();

    const origFindUnique = prisma.order.findUnique.bind(prisma.order);
    let failedOnce = false;
    const dbSpy = vi.spyOn(prisma.order, 'findUnique').mockImplementation(((args: any) => {
      if (!failedOnce && args?.where?.id === retryOrderId) {
        failedOnce = true;
        return Promise.reject(new Error('Transient DB error'));
      }
      return origFindUnique(args);
    }) as any);

    const retryWorker = createDispatchWorker();
    try {
      const completedPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Retry job timed out')), 10_000);
        retryWorker.worker.on('completed', (job) => {
          if (job.data.orderId === retryOrderId) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      await queue.add(
        'dispatch-order',
        { orderId: retryOrderId },
        {
          jobId: `retry-test-${retryOrderId}`,
          attempts: 3,
          backoff: { type: 'fixed', delay: 100 },
        },
      );

      await completedPromise;
      expect(failedOnce).toBe(true);
      expect(
        await prisma.dispatchOffer.count({
          where: { orderId: retryOrderId, status: OfferStatus.PENDING },
        }),
      ).toBe(1);
    } finally {
      dbSpy.mockRestore();
      await retryWorker.close();
    }
  });

  it('handles Redis and PostgreSQL disconnection errors gracefully and recovers outbox events', async () => {
    const orderId = await setupReadyOrderWithOnlineRiders();

    // 1. Outbox recovery after Redis outage
    const queue = getDispatchQueue();
    const queueSpy = vi
      .spyOn(queue, 'add')
      .mockRejectedValueOnce(new Error('Redis disconnected'));

    const failedPublish = await publishPendingOutboxEvents();
    expect(failedPublish.failedCount).toBeGreaterThanOrEqual(1);
    const pendingEvents = await prisma.outboxEvent.findMany({ where: { processedAt: null } });
    expect(pendingEvents.length).toBeGreaterThanOrEqual(1);

    queueSpy.mockRestore();
    const recoveredPublish = await publishPendingOutboxEvents();
    expect(recoveredPublish.failedCount).toBe(0);
    expect(recoveredPublish.publishedCount).toBeGreaterThanOrEqual(1);

    // 2. Redis pipeline error during rider location update -> returns 503 instead of false 200
    vi.spyOn(redis, 'pipeline').mockReturnValueOnce({
      geoadd: vi.fn().mockReturnThis(),
      zadd: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValueOnce(null),
    } as any);

    const locErrRes = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });
    expect(locErrRes.status).toBe(503);
    expect(locErrRes.body.error.code).toBe('REDIS_UNAVAILABLE');

    // 3. PostgreSQL disconnection -> error middleware returns 503 DATABASE_UNAVAILABLE
    vi.spyOn(prisma.order, 'findUnique').mockRejectedValueOnce(
      new Prisma.PrismaClientInitializationError('Connection refused', '6.19.3'),
    );

    const dbErrRes = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(dbErrRes.status).toBe(503);
    expect(dbErrRes.body.error.code).toBe('DATABASE_UNAVAILABLE');
  });

  it('closes open SSE tracking streams and Redis subscriptions cleanly on graceful shutdown', async () => {
    const orderId = await setupReadyOrderWithOnlineRiders();

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as AddressInfo;
      const ended = await new Promise<boolean>((resolve, reject) => {
        const req = http.request(
          `http://127.0.0.1:${addr.port}/api/orders/${orderId}/track`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${customerToken}` },
          },
          (res) => {
            res.on('data', () => {
              // Consume stream chunks so 'end' fires cleanly when server closes stream
            });
            res.on('end', () => resolve(true));
          },
        );
        req.on('error', reject);
        req.end();

        // Wait until SSE subscription is registered, then trigger graceful shutdown
        const checkTimer = setInterval(async () => {
          if (getActiveTrackingListenerCount(orderId) === 1) {
            clearInterval(checkTimer);
            await closeTrackingSubscriber();
          }
        }, 25);
      });

      expect(ended).toBe(true);
      expect(getActiveTrackingListenerCount(orderId)).toBe(0);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
