import { randomUUID } from 'node:crypto';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { scoreDispatchCandidate } from '../src/modules/dispatch/ranking';
import { evaluateAreaSurge } from '../src/modules/dispatch/surge';
import { closeDispatchQueue } from '../src/queues/dispatch.queue';
import { processDispatchJob } from '../src/queues/dispatch.worker';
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

describe('Surge-Aware Dispatch & Restaurant Menu API', () => {
  const originalRadius = env.DISPATCH_RADIUS_KM;
  const originalEval = env.ENABLE_EVAL_ENDPOINTS;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    env.DISPATCH_RADIUS_KM = originalRadius;
    env.ENABLE_EVAL_ENDPOINTS = originalEval;
  });

  afterEach(() => {
    env.DISPATCH_RADIUS_KM = originalRadius;
    env.ENABLE_EVAL_ENDPOINTS = originalEval;
  });

  afterAll(async () => {
    await closeDispatchQueue();
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  it('evaluates NORMAL, ELEVATED, and HIGH surge states cleanly', () => {
    const normal = evaluateAreaSurge({
      pendingReadyOrders: 2,
      availableRiders: 1,
      baseRadiusKm: 10,
      baseOfferTimeoutMs: 30_000,
    });
    expect(normal).toMatchObject({
      level: 'NORMAL',
      isSurgeActive: false,
      surgeMultiplier: 1,
      effectiveRadiusKm: 10,
      effectiveOfferTimeoutMs: 30_000,
    });

    const elevated = evaluateAreaSurge({
      pendingReadyOrders: 3,
      availableRiders: 2,
      baseRadiusKm: 10,
      baseOfferTimeoutMs: 30_000,
    });
    expect(elevated).toMatchObject({
      level: 'ELEVATED',
      isSurgeActive: true,
      surgeMultiplier: 1.25,
      effectiveRadiusKm: 12.5,
      effectiveOfferTimeoutMs: 24_000,
    });

    const high = evaluateAreaSurge({
      pendingReadyOrders: 6,
      availableRiders: 2,
      baseRadiusKm: 10,
      baseOfferTimeoutMs: 30_000,
    });
    expect(high).toMatchObject({
      level: 'HIGH',
      isSurgeActive: true,
      surgeMultiplier: 1.5,
      effectiveRadiusKm: 15,
      effectiveOfferTimeoutMs: 20_100,
    });

    const highCap = evaluateAreaSurge({
      pendingReadyOrders: 8,
      availableRiders: 0,
      baseRadiusKm: 90,
      baseOfferTimeoutMs: 15_000,
    });
    expect(highCap.effectiveRadiusKm).toBe(100);
    expect(highCap.effectiveOfferTimeoutMs).toBe(15_000);
  });

  it('prioritizes capacity headroom in ranking and expands search radius under live surge backlog', async () => {
    const now = Date.now();
    const closerLowCap = scoreDispatchCandidate({
      distanceKm: 1.0,
      radiusKm: 10,
      activeOrders: 1,
      pendingOffers: 0,
      capacity: 2,
      detourKm: 1.5,
      lastActiveMs: now,
      nowMs: now,
      surgeMultiplier: 1.5,
    });
    const slightlyFurtherIdle = scoreDispatchCandidate({
      distanceKm: 2.0,
      radiusKm: 10,
      activeOrders: 0,
      pendingOffers: 0,
      capacity: 2,
      detourKm: 0,
      lastActiveMs: now,
      nowMs: now,
      surgeMultiplier: 1.5,
    });
    expect(slightlyFurtherIdle.totalScore).toBeGreaterThan(closerLowCap.totalScore);

    const passwordHash = await bcrypt.hash('StrongPassword123', 4);
    const [cust, owner, riderUser] = await Promise.all([
      prisma.user.create({
        data: { name: 'Surge Cust', email: 'surge-c@example.com', password: passwordHash, role: Role.CUSTOMER },
      }),
      prisma.user.create({
        data: { name: 'Surge Rest', email: 'surge-r@example.com', password: passwordHash, role: Role.RESTAURANT },
      }),
      prisma.user.create({
        data: { name: 'Surge Rider', email: 'surge-d@example.com', password: passwordHash, role: Role.RIDER },
      }),
    ]);

    const rest = await prisma.restaurant.create({
      data: { userId: owner.id, name: 'Surge Kitchen', latitude: 25.2138, longitude: 75.8648 },
    });
    const item = await prisma.menuItem.create({
      data: { restaurantId: rest.id, name: 'Thali', price: '150.00', isAvailable: true },
    });
    const rider = await prisma.rider.create({
      data: { userId: riderUser.id, isOnline: false, capacity: 2, activeOrders: 0 },
    });

    const riderToken = signAuthToken({ sub: riderUser.id, role: Role.RIDER });
    // Rider is ~1.3 km away (outside base 1km radius, inside 1.5x surge radius of 1.5km)
    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 25.2255, lng: 75.8648 });

    env.DISPATCH_RADIUS_KM = 1;

    // Create 3 READY unassigned orders to trigger HIGH surge (3 pending / 0 riders in 1km)
    const orderIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const order = await prisma.order.create({
        data: {
          customerId: cust.id,
          restaurantId: rest.id,
          status: OrderStatus.READY,
          paymentStatus: PaymentStatus.SUCCEEDED,
          total: '150.00',
          idempotencyKey: `surge-ord-${i}-${randomUUID()}`,
          requestHash: 'hash',
          items: {
            create: {
              menuItemId: item.id,
              name: item.name,
              quantity: 1,
              unitPrice: item.price,
              subtotal: item.price,
            },
          },
        },
      });
      orderIds.push(order.id);
    }

    const res = await processDispatchJob({ orderId: orderIds[0] }, { scheduleTimeout: false });
    expect(res).toMatchObject({
      status: 'offer_prepared',
      orderId: orderIds[0],
      riderId: rider.id,
    });
  });

  it('exposes GET /api/restaurants/:id/menu and seeds default menu items for eval actors', async () => {
    env.ENABLE_EVAL_ENDPOINTS = true;

    const actorsRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 25.2138, lng: 75.8648 },
        rider_capacity: 2,
      });
    expect(actorsRes.status).toBe(201);

    const restId = actorsRes.body.restaurants[0].id as string;
    const custToken = actorsRes.body.customers[0].token as string;

    const menuRes = await request(app).get(`/api/restaurants/${restId}/menu`);
    expect(menuRes.status).toBe(200);
    expect(menuRes.body.restaurant).toEqual({ id: restId, name: 'Eval Restaurant 1' });
    expect(menuRes.body.items.length).toBeGreaterThanOrEqual(1);

    const menuItemId = menuRes.body.items[0].id as string;
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restId,
        items: [{ menu_item_id: menuItemId, quantity: 2 }],
      });
    expect(orderRes.status).toBe(201);

    const missingRest = await request(app).get(`/api/restaurants/${randomUUID()}/menu`);
    expect(missingRest.status).toBe(404);
  });
});
