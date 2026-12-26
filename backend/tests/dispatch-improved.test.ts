import { randomUUID } from 'node:crypto';
import { OfferStatus, OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { scoreDispatchCandidate } from '../src/modules/dispatch/ranking';
import {
  cleanupStaleRiders,
  RIDERS_GEO_KEY,
  RIDERS_HEARTBEAT_KEY,
} from '../src/modules/riders/riders.service';
import { closeDispatchQueue } from '../src/queues/dispatch.queue';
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

describe('Improved Dispatch Algorithm & Edge Cases', () => {
  const originalDispatchRadius = env.DISPATCH_RADIUS_KM;
  const originalCooldown = env.DISPATCH_UNAVAILABLE_COOLDOWN_MS;
  const originalTimeout = env.DISPATCH_OFFER_TIMEOUT_MS;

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
    env.DISPATCH_RADIUS_KM = originalDispatchRadius;
    env.DISPATCH_UNAVAILABLE_COOLDOWN_MS = originalCooldown;
    env.DISPATCH_OFFER_TIMEOUT_MS = originalTimeout;

    const passwordHash = await bcrypt.hash('StrongPassword123', 4);
    const [customer, owner, rUserA, rUserB] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Dispatch V2 Customer',
          email: 'dv2-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Dispatch V2 Owner',
          email: 'dv2-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Dispatch V2 Rider A',
          email: 'dv2-rider-a@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Dispatch V2 Rider B',
          email: 'dv2-rider-b@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Dispatch V2 Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Paneer Wrap',
        price: '180.00',
        isAvailable: true,
      },
    });

    const [rA, rB] = await Promise.all([
      prisma.rider.create({
        data: { userId: rUserA.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
      prisma.rider.create({
        data: { userId: rUserB.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
    ]);

    customerToken = signAuthToken({ sub: customer.id, role: Role.CUSTOMER });
    ownerToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    restaurantId = restaurant.id;
    menuItemId = item.id;
    riderAId = rA.id;
    riderBId = rB.id;
    riderAToken = signAuthToken({ sub: rUserA.id, role: Role.RIDER });
    riderBToken = signAuthToken({ sub: rUserB.id, role: Role.RIDER });
  });

  afterEach(() => {
    env.DISPATCH_RADIUS_KM = originalDispatchRadius;
    env.DISPATCH_UNAVAILABLE_COOLDOWN_MS = originalCooldown;
    env.DISPATCH_OFFER_TIMEOUT_MS = originalTimeout;
  });

  afterAll(async () => {
    await closeDispatchQueue();
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function createReadyOrder(delivery?: { lat: number; lng: number }): Promise<string> {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
        ...(delivery ? { delivery_lat: delivery.lat, delivery_lng: delivery.lng } : {}),
      });
    expect(res.status).toBe(201);
    const orderId = res.body.order.id as string;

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

  it('ranks riders using distance, availability/pending headroom, capacity, detour, and heartbeat freshness', async () => {
    const now = Date.now();
    const idleCap2Fresh = scoreDispatchCandidate({
      distanceKm: 0.5,
      radiusKm: 10,
      activeOrders: 0,
      pendingOffers: 0,
      capacity: 2,
      detourKm: 0,
      lastActiveMs: now - 2_000,
      nowMs: now,
    });
    const idleCap1Fresh = scoreDispatchCandidate({
      distanceKm: 0.5,
      radiusKm: 10,
      activeOrders: 0,
      pendingOffers: 0,
      capacity: 1,
      detourKm: 0,
      lastActiveMs: now - 2_000,
      nowMs: now,
    });
    const idleCap2Stale = scoreDispatchCandidate({
      distanceKm: 0.5,
      radiusKm: 10,
      activeOrders: 0,
      pendingOffers: 0,
      capacity: 2,
      detourKm: 0,
      lastActiveMs: now - 55_000,
      nowMs: now,
    });
    const loadedWithDetour = scoreDispatchCandidate({
      distanceKm: 0.5,
      radiusKm: 10,
      activeOrders: 1,
      pendingOffers: 0,
      capacity: 2,
      detourKm: 2.0,
      lastActiveMs: now - 2_000,
      nowMs: now,
    });

    expect(idleCap2Fresh.totalScore).toBeGreaterThan(idleCap1Fresh.totalScore);
    expect(idleCap2Fresh.totalScore).toBeGreaterThan(idleCap2Stale.totalScore);
    expect(idleCap1Fresh.totalScore).toBeGreaterThan(loadedWithDetour.totalScore);

    // Live dispatch tie-break: Rider A and Rider B are at equal distance from restaurant,
    // but Rider B has higher capacity (2 vs 1) and fresher heartbeat -> Rider B wins
    await prisma.rider.update({ where: { id: riderAId }, data: { capacity: 1 } });
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2148, lng: 75.8648 });
    // Age Rider A heartbeat slightly (45s old, still online <60s)
    await redis.zadd(RIDERS_HEARTBEAT_KEY, Date.now() - 45_000, riderAId);

    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2148, lng: 75.8648 });

    const orderId = await createReadyOrder();
    const res = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    expect(res).toMatchObject({ status: 'offer_prepared', riderId: riderBId });
  });

  it('respects configurable DISPATCH_RADIUS_KM when filtering candidates', async () => {
    // Rider A is ~2.2 km North of restaurant
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2338, lng: 75.8648 });

    const orderId = await createReadyOrder();

    env.DISPATCH_RADIUS_KM = 1;
    const tooTight = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    expect(tooTight).toEqual({ status: 'no_candidates', orderId, candidateCount: 0 });

    env.DISPATCH_RADIUS_KM = 5;
    const withinRadius = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    expect(withinRadius).toMatchObject({
      status: 'offer_prepared',
      orderId,
      riderId: riderAId,
    });
  });

  it('handles explicit rider rejection, immediately schedules re-dispatch, and never re-offers rejected order to same rider', async () => {
    // Rider A is closer, Rider B is farther
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });
    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2248, lng: 75.8648 });

    const orderId = await createReadyOrder();
    const first = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    if (first.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    expect(first.riderId).toBe(riderAId);

    // Rider B cannot reject Rider A's offer
    const forbiddenReject = await request(app)
      .post(`/api/riders/${riderBId}/offers/${first.offerId}/reject`)
      .set('Authorization', `Bearer ${riderBToken}`);
    expect(forbiddenReject.status).toBe(403);

    // Rider A rejects the offer
    const rejectRes = await request(app)
      .post(`/api/riders/${riderAId}/offers/${first.offerId}/reject`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body).toMatchObject({
      offer: {
        id: first.offerId,
        orderId,
        riderId: riderAId,
        status: OfferStatus.REJECTED,
      },
      reofferScheduled: true,
    });

    // Next dispatch run selects Rider B and never re-offers to Rider A
    const second = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    expect(second).toMatchObject({
      status: 'offer_prepared',
      orderId,
      riderId: riderBId,
    });
    if (second.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared for Rider B');
    }

    // Rider B also rejects -> no remaining eligible rider; Rider A is still excluded
    const rejectB = await request(app)
      .post(`/api/riders/${riderBId}/offers/${second.offerId}/reject`)
      .set('Authorization', `Bearer ${riderBToken}`);
    expect(rejectB.status).toBe(200);

    const third = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    expect(third).toEqual({ status: 'no_candidates', orderId, candidateCount: 0 });
  });

  it('places unresponsive riders into temporary cooldown after repeated offer timeouts and clears cooldown on fresh heartbeat', async () => {
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

    // Order 1 expires on Rider A (miss 1)
    const order1 = await createReadyOrder();
    const d1 = await processDispatchJob({ orderId: order1 }, { scheduleTimeout: false });
    if (d1.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    await processOfferTimeoutJob({ offerId: d1.offerId, orderId: order1 }, { scheduleFollowUp: false });

    // Order 1 retry does NOT immediately re-offer Rider A during cooldown
    const retryOrder1 = await processDispatchJob({ orderId: order1 }, { scheduleTimeout: false });
    expect(retryOrder1).toEqual({ status: 'no_candidates', orderId: order1, candidateCount: 0 });

    // Order 2 also expires on Rider A (miss 2 -> cooldown threshold reached!)
    const order2 = await createReadyOrder();
    const d2 = await processDispatchJob({ orderId: order2 }, { scheduleTimeout: false });
    if (d2.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    await processOfferTimeoutJob({ offerId: d2.offerId, orderId: order2 }, { scheduleFollowUp: false });

    // Even a brand-new Order 3 skips cooled-down Rider A until they send a fresh location ping
    const order3 = await createReadyOrder();
    const d3DuringCooldown = await processDispatchJob({ orderId: order3 }, { scheduleTimeout: false });
    expect(d3DuringCooldown).toEqual({ status: 'no_candidates', orderId: order3, candidateCount: 0 });

    // Fresh location ping clears cooldown -> Rider A is immediately dispatchable for Order 3
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

    const d3Recovered = await processDispatchJob({ orderId: order3 }, { scheduleTimeout: false });
    expect(d3Recovered).toMatchObject({ status: 'offer_prepared', riderId: riderAId });
  });

  it('expires pending offers when a rider goes offline (explicitly or via stale cleanup) and recovers via another rider', async () => {
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });
    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2248, lng: 75.8648 });

    const order1 = await createReadyOrder();
    const d1 = await processDispatchJob({ orderId: order1 }, { scheduleTimeout: false });
    if (d1.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    expect(d1.riderId).toBe(riderAId);

    // Rider A goes offline via API -> removed from GEO pool and Offer 1 expired
    const offlineRes = await request(app)
      .post(`/api/riders/${riderAId}/offline`)
      .set('Authorization', `Bearer ${riderAToken}`);
    expect(offlineRes.status).toBe(200);
    expect(offlineRes.body).toEqual({
      riderId: riderAId,
      isOnline: false,
      expiredOffersCount: 1,
    });
    expect(await redis.zscore(RIDERS_GEO_KEY, riderAId)).toBeNull();
    expect((await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: d1.offerId } })).status).toBe(
      OfferStatus.EXPIRED,
    );

    // Subsequent dispatch assigns Order 1 to Rider B
    const d1Reoffer = await processDispatchJob({ orderId: order1 }, { scheduleTimeout: false });
    expect(d1Reoffer).toMatchObject({ status: 'offer_prepared', riderId: riderBId });

    // Stale heartbeat cleanup also expires any pending offer held by stale Rider B
    await redis.zadd(RIDERS_HEARTBEAT_KEY, Date.now() - 65_000, riderBId);
    const evicted = await cleanupStaleRiders();
    expect(evicted).toContain(riderBId);
    if (d1Reoffer.status === 'offer_prepared') {
      expect(
        (await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: d1Reoffer.offerId } })).status,
      ).toBe(OfferStatus.EXPIRED);
    }
  });

  it('prevents race conditions between concurrent offer acceptance and rejection', async () => {
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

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

      const [acceptRes, rejectRes] = await Promise.all([
        request(app)
          .post(`/api/riders/${riderAId}/offers/${offer.id}/accept`)
          .set('Authorization', `Bearer ${riderAToken}`),
        request(app)
          .post(`/api/riders/${riderAId}/offers/${offer.id}/reject`)
          .set('Authorization', `Bearer ${riderAToken}`),
      ]);

      expect([acceptRes.status, rejectRes.status].sort()).toEqual([200, 409]);

      const freshOffer = await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: offer.id } });
      const freshOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      const freshRider = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });

      if (acceptRes.status === 200) {
        expect(freshOffer.status).toBe(OfferStatus.ACCEPTED);
        expect(freshOrder.riderId).toBe(riderAId);
        expect(freshRider.activeOrders).toBe(1);
      } else {
        expect(freshOffer.status).toBe(OfferStatus.REJECTED);
        expect(freshOrder.riderId).toBeNull();
        expect(freshRider.activeOrders).toBe(0);
      }

      await prisma.rider.update({ where: { id: riderAId }, data: { activeOrders: 0 } });
    }
  });
});
