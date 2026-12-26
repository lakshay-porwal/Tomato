import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import {
  RIDERS_GEO_KEY,
  RIDERS_HEARTBEAT_KEY,
} from '../src/modules/riders/riders.service';
import { closeDispatchQueue } from '../src/queues/dispatch.queue';
import { processDispatchJob } from '../src/queues/dispatch.worker';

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

describe('AccioJob Evaluation Test Hooks & Contract Compatibility', () => {
  const originalFlag = env.ENABLE_EVAL_ENDPOINTS;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    env.ENABLE_EVAL_ENDPOINTS = false;
  });

  afterEach(() => {
    env.ENABLE_EVAL_ENDPOINTS = originalFlag;
  });

  afterAll(async () => {
    await closeDispatchQueue();
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  it('returns 404 when ENABLE_EVAL_ENDPOINTS is false', async () => {
    env.ENABLE_EVAL_ENDPOINTS = false;

    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 25.2138, lng: 75.8648 },
        rider_capacity: 2,
      });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('creates 100 riders, 10 restaurants, and 100 customers with valid tokens, capacity, and Redis GEO/heartbeat', async () => {
    env.ENABLE_EVAL_ENDPOINTS = true;

    const payload = {
      riders: 100,
      restaurants: 10,
      customers: 100,
      near: { lat: 25.2138, lng: 75.8648 },
      rider_capacity: 3,
    };

    const res = await request(app)
      .post('/api/eval/actors')
      .set('Idempotency-Key', 'eval-batch-100')
      .send(payload);

    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['customers', 'restaurants', 'riders']);
    expect(res.body.riders).toHaveLength(100);
    expect(res.body.restaurants).toHaveLength(10);
    expect(res.body.customers).toHaveLength(100);

    // Exact JSON field names
    expect(Object.keys(res.body.riders[0]).sort()).toEqual(['capacity', 'id', 'token']);
    expect(res.body.riders[0].capacity).toBe(3);
    expect(Object.keys(res.body.restaurants[0]).sort()).toEqual(['id', 'token']);
    expect(Object.keys(res.body.customers[0]).sort()).toEqual(['id', 'token']);

    // Verify PostgreSQL records
    expect(await prisma.rider.count()).toBe(100);
    expect(await prisma.restaurant.count()).toBe(10);
    expect(await prisma.user.count()).toBe(210);

    const sampleRider = await prisma.rider.findUniqueOrThrow({
      where: { id: res.body.riders[0].id },
      include: { user: true },
    });
    expect(sampleRider.capacity).toBe(3);
    expect(sampleRider.isOnline).toBe(true);
    expect(sampleRider.user.role).toBe(Role.RIDER);

    // Verify Redis GEO + heartbeat initialization
    expect(await redis.zcard(RIDERS_GEO_KEY)).toBe(100);
    expect(await redis.zcard(RIDERS_HEARTBEAT_KEY)).toBe(100);
    const geoPos = await redis.geopos(RIDERS_GEO_KEY, res.body.riders[0].id);
    expect(geoPos[0]).not.toBeNull();
    const hbScore = await redis.zscore(RIDERS_HEARTBEAT_KEY, res.body.riders[0].id);
    expect(hbScore).not.toBeNull();

    // Verify actor tokens work on protected endpoints
    const custMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.customers[0].token}`);
    expect(custMe.status).toBe(200);
    expect(custMe.body.user.role).toBe('CUSTOMER');

    const restMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.restaurants[0].token}`);
    expect(restMe.status).toBe(200);
    expect(restMe.body.user.role).toBe('RESTAURANT');

    const riderOffers = await request(app)
      .get(`/api/riders/${res.body.riders[0].id}/offers`)
      .set('Authorization', `Bearer ${res.body.riders[0].token}`);
    expect(riderOffers.status).toBe(200);
    expect(riderOffers.body).toEqual({ offers: [] });

    // Idempotent replay with same Idempotency-Key returns same actors without duplicates
    const replay = await request(app)
      .post('/api/eval/actors')
      .set('Idempotency-Key', 'eval-batch-100')
      .send(payload);
    expect(replay.status).toBe(201);
    expect(replay.body.riders[0].id).toBe(res.body.riders[0].id);
    expect(await prisma.user.count()).toBe(210);
  });

  it('validates input limits on POST /api/eval/actors', async () => {
    env.ENABLE_EVAL_ENDPOINTS = true;

    const badRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 501,
        restaurants: 1,
        customers: 1,
        near: { lat: 25.2138, lng: 75.8648 },
        rider_capacity: 2,
      });

    expect(badRes.status).toBe(400);
    expect(badRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('verifies end-to-end compatibility across eval actors, webhook, offers, and order contracts', async () => {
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

    const rider = actorsRes.body.riders[0] as { id: string; token: string; capacity: number };
    const restaurant = actorsRes.body.restaurants[0] as { id: string; token: string };
    const customer = actorsRes.body.customers[0] as { id: string; token: string };

    const menuItem = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Eval Thali',
        price: '200.00',
        isAvailable: true,
      },
    });

    // 1. Customer creates order -> order contains id, status, total
    const createOrderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurant.id,
        items: [{ menu_item_id: menuItem.id, quantity: 2 }],
      });
    expect(createOrderRes.status).toBe(201);
    expect(createOrderRes.body.order).toMatchObject({
      id: expect.any(String),
      status: OrderStatus.PLACED,
      total: '400.00',
    });
    expect(createOrderRes.body.order).not.toHaveProperty('order_id');
    expect(createOrderRes.body.order).not.toHaveProperty('state');
    expect(createOrderRes.body.order).not.toHaveProperty('amount');

    const orderId = createOrderRes.body.order.id as string;

    // 2. Payment webhook with whsec_aiopen_r2_test raw body signature
    const webhookBody = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: 'payment.succeeded',
      data: {
        order_id: orderId,
        amount: 400,
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto
      .createHmac('sha256', 'whsec_aiopen_r2_test')
      .update(`${ts}.${webhookBody}`)
      .digest('hex');

    const webhookRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', `t=${ts},v1=${sig}`)
      .send(webhookBody);
    expect(webhookRes.status).toBe(200);
    expect(webhookRes.body.paymentStatus).toBe(PaymentStatus.SUCCEEDED);

    // 3. Restaurant transitions ACCEPTED -> READY
    const acceptOrderRes = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(acceptOrderRes.status).toBe(200);
    expect(acceptOrderRes.body.order).toMatchObject({
      id: orderId,
      status: OrderStatus.ACCEPTED,
      total: '400.00',
    });

    const readyOrderRes = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: OrderStatus.READY });
    expect(readyOrderRes.status).toBe(200);
    expect(readyOrderRes.body.order).toMatchObject({
      id: orderId,
      status: OrderStatus.READY,
      total: '400.00',
    });

    // 4. Dispatch prepares offer -> GET /api/riders/:id/offers returns exact { offers: [{ offer_id, order_id }] }
    const dispatch = await processDispatchJob({ orderId }, { scheduleTimeout: false });
    expect(dispatch.status).toBe('offer_prepared');

    const offersRes = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set('Authorization', `Bearer ${rider.token}`);
    expect(offersRes.status).toBe(200);
    expect(offersRes.body).toEqual({
      offers: [
        {
          offer_id: expect.any(String),
          order_id: orderId,
        },
      ],
    });
    expect(Object.keys(offersRes.body.offers[0]).sort()).toEqual(['offer_id', 'order_id']);

    // 5. Rider accepts offer -> order response includes id, status, total
    const acceptOfferRes = await request(app)
      .post(`/api/riders/${rider.id}/offers/${offersRes.body.offers[0].offer_id}/accept`)
      .set('Authorization', `Bearer ${rider.token}`);
    expect(acceptOfferRes.status).toBe(200);
    expect(acceptOfferRes.body.order).toMatchObject({
      id: orderId,
      status: OrderStatus.READY,
      total: '400.00',
      riderId: rider.id,
    });

    // 6. GET /api/orders/:id contract
    const getOrderRes = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${customer.token}`);
    expect(getOrderRes.status).toBe(200);
    expect(getOrderRes.body.order).toMatchObject({
      id: orderId,
      status: OrderStatus.READY,
      total: '400.00',
    });
  });
});
