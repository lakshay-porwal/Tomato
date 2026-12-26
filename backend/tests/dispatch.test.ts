import { randomUUID } from 'node:crypto';
import { OfferStatus, OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import {
  buildDispatchJobId,
  closeDispatchQueue,
  enqueueOrderDispatch,
  getDispatchQueue,
  OUTBOX_EVENT_ORDER_READY,
  publishPendingOutboxEvents,
} from '../src/queues/dispatch.queue';
import {
  createDispatchWorker,
  processDispatchJob,
  type DispatchJobResult,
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

describe('Asynchronous Dispatch Queue & Transactional Outbox', () => {
  let customerToken: string;
  let restaurantOwnerToken: string;
  let restaurantId: string;
  let menuItemId: string;
  let nearRiderId: string;
  let farRiderId: string;
  let nearRiderToken: string;
  let farRiderToken: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [customer, owner, nearRiderUser, farRiderUser] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Dispatch Customer',
          email: 'disp-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Dispatch Owner',
          email: 'disp-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Near Rider',
          email: 'disp-rider-near@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Far Rider',
          email: 'disp-rider-far@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Dispatch Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Veg Burger',
        price: '150.00',
        isAvailable: true,
      },
    });

    const [nearRider, farRider] = await Promise.all([
      prisma.rider.create({
        data: { userId: nearRiderUser.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
      prisma.rider.create({
        data: { userId: farRiderUser.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
    ]);

    customerToken = signAuthToken({ sub: customer.id, role: Role.CUSTOMER });
    restaurantOwnerToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    restaurantId = restaurant.id;
    menuItemId = item.id;
    nearRiderId = nearRider.id;
    farRiderId = farRider.id;
    nearRiderToken = signAuthToken({ sub: nearRiderUser.id, role: Role.RIDER });
    farRiderToken = signAuthToken({ sub: farRiderUser.id, role: Role.RIDER });
  });

  afterAll(async () => {
    await closeDispatchQueue();
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function createAcceptedOrder(): Promise<string> {
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 2 }],
      });
    expect(createRes.status).toBe(201);
    const orderId = createRes.body.order.id as string;

    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.SUCCEEDED },
    });

    const acceptRes = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantOwnerToken}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(acceptRes.status).toBe(200);

    return orderId;
  }

  it('creates an OutboxEvent in the same transaction when an order transitions to READY', async () => {
    const orderId = await createAcceptedOrder();

    const readyRes = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantOwnerToken}`)
      .send({ status: OrderStatus.READY });

    expect(readyRes.status).toBe(200);
    expect(readyRes.body.order.status).toBe(OrderStatus.READY);

    const outboxEvents = await prisma.outboxEvent.findMany();
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].eventType).toBe(OUTBOX_EVENT_ORDER_READY);
    expect(outboxEvents[0].payload).toEqual({
      orderId,
      restaurantId,
    });
    expect(outboxEvents[0].processedAt).toBeNull();
  });

  it('publishes pending outbox events to BullMQ and retries safely if Redis enqueue fails', async () => {
    const orderId = await createAcceptedOrder();

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantOwnerToken}`)
      .send({ status: OrderStatus.READY });

    const queue = getDispatchQueue();
    const addSpy = vi
      .spyOn(queue, 'add')
      .mockRejectedValueOnce(new Error('Simulated Redis connection outage'));

    const failedRun = await publishPendingOutboxEvents();
    expect(failedRun).toEqual({ publishedCount: 0, failedCount: 1 });

    const stillPending = await prisma.outboxEvent.findFirstOrThrow();
    expect(stillPending.processedAt).toBeNull();

    addSpy.mockRestore();

    const retryRun = await publishPendingOutboxEvents();
    expect(retryRun).toEqual({ publishedCount: 1, failedCount: 0 });

    const processed = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: stillPending.id },
    });
    expect(processed.processedAt).not.toBeNull();

    const queuedJob = await queue.getJob(buildDispatchJobId(orderId));
    expect(queuedJob).not.toBeNull();
    expect(queuedJob?.data.orderId).toBe(orderId);
  });

  it('processes a real BullMQ job via the worker and prepares an offer for the nearest eligible rider', async () => {
    // Register two online riders: farRider (~2.2 km) and nearRider (~0.1 km)
    await request(app)
      .post(`/api/riders/${farRiderId}/location`)
      .set('Authorization', `Bearer ${farRiderToken}`)
      .send({ lat: 25.2338, lng: 75.8648 });

    await request(app)
      .post(`/api/riders/${nearRiderId}/location`)
      .set('Authorization', `Bearer ${nearRiderToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

    const orderId = await createAcceptedOrder();
    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantOwnerToken}`)
      .send({ status: OrderStatus.READY });

    const managed = createDispatchWorker();

    try {
      const completedPromise = new Promise<DispatchJobResult>((resolve, reject) => {
        managed.worker.once('completed', (_job, result) => resolve(result));
        managed.worker.once('failed', (_job, err) => reject(err));
      });

      await publishPendingOutboxEvents();
      const result = await completedPromise;

      expect(result).toMatchObject({
        status: 'offer_prepared',
        orderId,
        riderId: nearRiderId,
        candidateCount: 2,
      });

      const offers = await prisma.dispatchOffer.findMany({ where: { orderId } });
      expect(offers).toHaveLength(1);
      expect(offers[0].riderId).toBe(nearRiderId);
      expect(offers[0].status).toBe(OfferStatus.PENDING);
    } finally {
      await managed.close();
    }
  });

  it('handles duplicate jobs safely without creating duplicate active offers', async () => {
    await request(app)
      .post(`/api/riders/${nearRiderId}/location`)
      .set('Authorization', `Bearer ${nearRiderToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

    const orderId = await createAcceptedOrder();
    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantOwnerToken}`)
      .send({ status: OrderStatus.READY });

    const jobId1 = await enqueueOrderDispatch(orderId);
    const jobId2 = await enqueueOrderDispatch(orderId);
    expect(jobId1).toBe(jobId2);

    const first = await processDispatchJob({ orderId });
    const second = await processDispatchJob({ orderId });

    expect(first.status).toBe('offer_prepared');
    expect(second).toEqual({
      status: 'ignored',
      orderId,
      reason: 'pending_offer_exists',
    });
    expect(await prisma.dispatchOffer.count({ where: { orderId } })).toBe(1);
  });

  it('ignores non-READY orders and already-assigned orders', async () => {
    const acceptedOrderId = await createAcceptedOrder();

    const nonReadyResult = await processDispatchJob({ orderId: acceptedOrderId });
    expect(nonReadyResult).toEqual({
      status: 'ignored',
      orderId: acceptedOrderId,
      reason: 'order_not_ready',
    });

    await request(app)
      .patch(`/api/orders/${acceptedOrderId}/status`)
      .set('Authorization', `Bearer ${restaurantOwnerToken}`)
      .send({ status: OrderStatus.READY });

    await prisma.order.update({
      where: { id: acceptedOrderId },
      data: { riderId: nearRiderId },
    });

    const assignedResult = await processDispatchJob({ orderId: acceptedOrderId });
    expect(assignedResult).toEqual({
      status: 'ignored',
      orderId: acceptedOrderId,
      reason: 'already_assigned',
    });
    expect(await prisma.dispatchOffer.count({ where: { orderId: acceptedOrderId } })).toBe(0);
  });
});
