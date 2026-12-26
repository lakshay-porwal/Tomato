import { randomUUID } from 'node:crypto';
import { OfferStatus, OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { RIDERS_HEARTBEAT_KEY } from '../src/modules/riders/riders.service';
import {
  buildOfferTimeoutJobId,
  closeDispatchQueue,
  getDispatchQueue,
} from '../src/queues/dispatch.queue';
import {
  processDispatchJob,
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

describe('Rider Offers, Assignment & Concurrency Safety', () => {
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
          name: 'Offer Customer',
          email: 'offer-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Offer Owner',
          email: 'offer-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Rider A',
          email: 'offer-rider-a@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Rider B',
          email: 'offer-rider-b@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Offer Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Biryani',
        price: '220.00',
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

  afterAll(async () => {
    await closeDispatchQueue();
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function bringRidersOnline(nearRider: 'A' | 'B' = 'A'): Promise<void> {
    const nearCoords = { lat: 25.2145, lng: 75.8648 };
    const farCoords = { lat: 25.2338, lng: 75.8648 };

    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send(nearRider === 'A' ? nearCoords : farCoords);

    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send(nearRider === 'B' ? nearCoords : farCoords);
  }

  async function createReadyOrder(): Promise<string> {
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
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

    return orderId;
  }

  it('delivers offer to nearest rider with 30s expiry + delayed timeout job and returns exact GET response', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();

    const dispatchResult = await processDispatchJob({ orderId });
    expect(dispatchResult).toMatchObject({
      status: 'offer_prepared',
      orderId,
      riderId: riderAId,
    });

    if (dispatchResult.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }

    const offer = await prisma.dispatchOffer.findUniqueOrThrow({
      where: { id: dispatchResult.offerId },
    });
    expect(offer.status).toBe(OfferStatus.PENDING);
    const ttlMs = offer.expiresAt.getTime() - offer.createdAt.getTime();
    expect(ttlMs).toBeGreaterThanOrEqual(29_000);
    expect(ttlMs).toBeLessThanOrEqual(31_000);

    const timeoutJob = await getDispatchQueue().getJob(buildOfferTimeoutJobId(offer.id));
    expect(timeoutJob).not.toBeNull();
    expect(timeoutJob?.opts.delay).toBe(30_000);

    const getARes = await request(app)
      .get(`/api/riders/${riderAId}/offers`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(getARes.status).toBe(200);
    expect(getARes.body).toEqual({
      offers: [
        {
          offer_id: offer.id,
          order_id: orderId,
        },
      ],
    });

    const getBRes = await request(app)
      .get(`/api/riders/${riderBId}/offers`)
      .set('Authorization', `Bearer ${riderBToken}`);
    expect(getBRes.status).toBe(200);
    expect(getBRes.body).toEqual({ offers: [] });

    const crossGet = await request(app)
      .get(`/api/riders/${riderAId}/offers`)
      .set('Authorization', `Bearer ${riderBToken}`);
    expect(crossGet.status).toBe(403);

    const custGet = await request(app)
      .get(`/api/riders/${riderAId}/offers`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(custGet.status).toBe(403);
  });

  it('allows rider to accept valid offer, increments activeOrders, and decrements on DELIVERED', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();

    const dispatchResult = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    if (dispatchResult.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }

    const acceptRes = await request(app)
      .post(`/api/riders/${riderAId}/offers/${dispatchResult.offerId}/accept`)
      .set('Authorization', `Bearer ${riderAToken}`);

    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body).toMatchObject({
      offer: {
        id: dispatchResult.offerId,
        orderId,
        riderId: riderAId,
        status: OfferStatus.ACCEPTED,
      },
      order: {
        id: orderId,
        status: OrderStatus.READY,
        riderId: riderAId,
      },
    });

    const riderAfterAccept = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    expect(riderAfterAccept.activeOrders).toBe(1);

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ status: OrderStatus.PICKED_UP });

    const deliverRes = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ status: OrderStatus.DELIVERED });
    expect(deliverRes.status).toBe(200);

    const riderAfterDelivery = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    expect(riderAfterDelivery.activeOrders).toBe(0);
  });

  it('rejects acceptance of expired offer independently of timeout worker', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();

    const expiredOffer = await prisma.dispatchOffer.create({
      data: {
        orderId,
        riderId: riderAId,
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const listRes = await request(app)
      .get(`/api/riders/${riderAId}/offers`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(listRes.body).toEqual({ offers: [] });

    const acceptRes = await request(app)
      .post(`/api/riders/${riderAId}/offers/${expiredOffer.id}/accept`)
      .set('Authorization', `Bearer ${riderAToken}`);

    expect(acceptRes.status).toBe(409);
    expect(acceptRes.body.error.code).toBe('OFFER_EXPIRED');

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const rider = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    expect(order.riderId).toBeNull();
    expect(rider.activeOrders).toBe(0);
  });

  it('prevents two riders from double-assigning the same order when accepting concurrently', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();

    const offerA = await prisma.dispatchOffer.create({
      data: {
        orderId,
        riderId: riderAId,
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() + 30_000),
      },
    });

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/riders/${riderAId}/offers/${offerA.id}/accept`)
        .set('Authorization', `Bearer ${riderAToken}`),
      request(app)
        .post(`/api/riders/${riderAId}/offers/${offerA.id}/accept`)
        .set('Authorization', `Bearer ${riderAToken}`),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 409]);

    const riderAAfter = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    expect(riderAAfter.activeOrders).toBe(1);

    const offerB = await prisma.dispatchOffer.create({
      data: {
        orderId,
        riderId: riderBId,
        status: OfferStatus.EXPIRED,
        expiresAt: new Date(Date.now() + 30_000),
      },
    });
    const rBRes = await request(app)
      .post(`/api/riders/${riderBId}/offers/${offerB.id}/accept`)
      .set('Authorization', `Bearer ${riderBToken}`);
    expect(rBRes.status).toBe(409);

    const riderBAfter = await prisma.rider.findUniqueOrThrow({ where: { id: riderBId } });
    expect(riderBAfter.activeOrders).toBe(0);
  });

  it('prevents exceeding rider capacity when two orders compete for the final slot simultaneously', async () => {
    await bringRidersOnline('A');
    await prisma.rider.update({
      where: { id: riderAId },
      data: { capacity: 2, activeOrders: 1 },
    });

    const [order1Id, order2Id] = await Promise.all([createReadyOrder(), createReadyOrder()]);

    const [offer1, offer2] = await Promise.all([
      prisma.dispatchOffer.create({
        data: {
          orderId: order1Id,
          riderId: riderAId,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
      prisma.dispatchOffer.create({
        data: {
          orderId: order2Id,
          riderId: riderAId,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
    ]);

    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/riders/${riderAId}/offers/${offer1.id}/accept`)
        .set('Authorization', `Bearer ${riderAToken}`),
      request(app)
        .post(`/api/riders/${riderAId}/offers/${offer2.id}/accept`)
        .set('Authorization', `Bearer ${riderAToken}`),
    ]);

    expect([res1.status, res2.status].sort()).toEqual([200, 409]);

    const loser = res1.status === 409 ? res1 : res2;
    expect(loser.body.error.code).toBe('RIDER_AT_CAPACITY');

    const riderAfter = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    expect(riderAfter.activeOrders).toBe(2);

    const [o1, o2] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: order1Id } }),
      prisma.order.findUniqueOrThrow({ where: { id: order2Id } }),
    ]);
    const assignedCount = [o1.riderId, o2.riderId].filter((id) => id === riderAId).length;
    expect(assignedCount).toBe(1);
  });

  it('serializes timeout and acceptance race cleanly so strictly one operation wins', async () => {
    await bringRidersOnline('A');

    for (let i = 0; i < 4; i += 1) {
      const orderId = await createReadyOrder();
      const offer = await prisma.dispatchOffer.create({
        data: {
          orderId,
          riderId: riderAId,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      });

      const beforeRider = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });

      const [acceptRes, timeoutRes] = await Promise.all([
        request(app)
          .post(`/api/riders/${riderAId}/offers/${offer.id}/accept`)
          .set('Authorization', `Bearer ${riderAToken}`),
        processOfferTimeoutJob({ offerId: offer.id, orderId }, { scheduleFollowUp: false }),
      ]);

      const freshOffer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: offer.id } });
      const freshOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      const afterRider = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });

      if (acceptRes.status === 200) {
        expect(timeoutRes.status).toBe('ignored');
        expect(freshOffer.status).toBe(OfferStatus.ACCEPTED);
        expect(freshOrder.riderId).toBe(riderAId);
        expect(afterRider.activeOrders).toBe(beforeRider.activeOrders + 1);
      } else {
        expect(acceptRes.status).toBe(409);
        expect(timeoutRes.status).toBe('expired_and_reoffered');
        expect(freshOffer.status).toBe(OfferStatus.EXPIRED);
        expect(freshOrder.riderId).toBeNull();
        expect(afterRider.activeOrders).toBe(beforeRider.activeOrders);
      }

      await prisma.rider.update({ where: { id: riderAId }, data: { activeOrders: 0 } });
    }
  });

  it('expires timed-out offer, reoffers to next rider, and schedules retry when no rider remains', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();

    const firstDispatch = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    if (firstDispatch.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    expect(firstDispatch.riderId).toBe(riderAId);

    const timeout1 = await processOfferTimeoutJob(
      { offerId: firstDispatch.offerId, orderId },
      { scheduleFollowUp: true },
    );
    expect(timeout1).toMatchObject({
      status: 'expired_and_reoffered',
      orderId,
      expiredOfferId: firstDispatch.offerId,
      nextRiderId: riderBId,
    });

    if (timeout1.status !== 'expired_and_reoffered') {
      throw new Error('Expected expired_and_reoffered');
    }

    const timeout2 = await processOfferTimeoutJob(
      { offerId: timeout1.nextOfferId, orderId },
      { scheduleFollowUp: true },
    );
    expect(timeout2).toEqual({
      status: 'expired_retry_scheduled',
      orderId,
      expiredOfferId: timeout1.nextOfferId,
    });

    const allOffers = await prisma.dispatchOffer.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
    expect(allOffers).toHaveLength(2);
    expect(allOffers.map((o) => o.status)).toEqual([OfferStatus.EXPIRED, OfferStatus.EXPIRED]);
  });

  it('rejects acceptance when rider goes offline (DB or stale heartbeat) or is at full capacity', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();
    const offer = await prisma.dispatchOffer.create({
      data: {
        orderId,
        riderId: riderAId,
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() + 30_000),
      },
    });

    await redis.zadd(RIDERS_HEARTBEAT_KEY, Date.now() - 65_000, riderAId);
    const staleRes = await request(app)
      .post(`/api/riders/${riderAId}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(staleRes.status).toBe(409);
    expect(staleRes.body.error.code).toBe('RIDER_OFFLINE');

    await redis.zadd(RIDERS_HEARTBEAT_KEY, Date.now(), riderAId);
    await prisma.rider.update({ where: { id: riderAId }, data: { isOnline: false } });
    const offlineDbRes = await request(app)
      .post(`/api/riders/${riderAId}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(offlineDbRes.status).toBe(409);
    expect(offlineDbRes.body.error.code).toBe('RIDER_OFFLINE');

    await prisma.rider.update({
      where: { id: riderAId },
      data: { isOnline: true, capacity: 2, activeOrders: 2 },
    });
    const fullCapRes = await request(app)
      .post(`/api/riders/${riderAId}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(fullCapRes.status).toBe(409);
    expect(fullCapRes.body.error.code).toBe('RIDER_AT_CAPACITY');
  });

  it('prevents duplicate active offers when duplicate dispatch jobs run concurrently', async () => {
    await bringRidersOnline('A');
    const orderId = await createReadyOrder();

    const results = await Promise.all([
      processDispatchJob({ orderId }, { scheduleTimeout: false }),
      processDispatchJob({ orderId }, { scheduleTimeout: false }),
      processDispatchJob({ orderId }, { scheduleTimeout: false }),
    ]);

    const preparedCount = results.filter((r) => r.status === 'offer_prepared').length;
    expect(preparedCount).toBe(1);
    expect(await prisma.dispatchOffer.count({ where: { orderId, status: OfferStatus.PENDING } })).toBe(
      1,
    );
  });
});
