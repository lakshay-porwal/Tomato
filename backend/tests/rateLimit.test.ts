import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import express from 'express';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { errorMiddleware } from '../src/middleware/error';
import { createRedisRateLimiter } from '../src/middleware/rateLimit';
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

describe('Redis API Rate Limiting', () => {
  const originalEnvSnapshot = {
    RATE_LIMIT_ENABLED: env.RATE_LIMIT_ENABLED,
    RATE_LIMIT_API_WINDOW_MS: env.RATE_LIMIT_API_WINDOW_MS,
    RATE_LIMIT_API_MAX: env.RATE_LIMIT_API_MAX,
    RATE_LIMIT_AUTH_WINDOW_MS: env.RATE_LIMIT_AUTH_WINDOW_MS,
    RATE_LIMIT_AUTH_MAX: env.RATE_LIMIT_AUTH_MAX,
    RATE_LIMIT_LOGIN_WINDOW_MS: env.RATE_LIMIT_LOGIN_WINDOW_MS,
    RATE_LIMIT_LOGIN_MAX: env.RATE_LIMIT_LOGIN_MAX,
    RATE_LIMIT_ORDER_WINDOW_MS: env.RATE_LIMIT_ORDER_WINDOW_MS,
    RATE_LIMIT_ORDER_MAX: env.RATE_LIMIT_ORDER_MAX,
    RATE_LIMIT_LOCATION_WINDOW_MS: env.RATE_LIMIT_LOCATION_WINDOW_MS,
    RATE_LIMIT_LOCATION_MAX: env.RATE_LIMIT_LOCATION_MAX,
    RATE_LIMIT_SUPPORT_WINDOW_MS: env.RATE_LIMIT_SUPPORT_WINDOW_MS,
    RATE_LIMIT_SUPPORT_MAX: env.RATE_LIMIT_SUPPORT_MAX,
    ENABLE_EVAL_ENDPOINTS: env.ENABLE_EVAL_ENDPOINTS,
  };

  let customerAToken: string;
  let customerBToken: string;
  let riderId: string;
  let riderToken: string;
  let restaurantId: string;
  let menuItemId: string;
  let orderIdForSupport: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    Object.assign(env, originalEnvSnapshot);
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [custA, custB, owner, riderUser] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'RL Customer A',
          email: 'rl-cust-a@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'RL Customer B',
          email: 'rl-cust-b@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'RL Owner',
          email: 'rl-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'RL Rider',
          email: 'rl-rider@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'RL Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Thali',
        price: '150.00',
        isAvailable: true,
      },
    });

    const rider = await prisma.rider.create({
      data: {
        userId: riderUser.id,
        isOnline: false,
        capacity: 2,
        activeOrders: 0,
      },
    });

    const order = await prisma.order.create({
      data: {
        customerId: custA.id,
        restaurantId: restaurant.id,
        total: '150.00',
        idempotencyKey: randomUUID(),
        requestHash: randomUUID(),
        payment: {
          create: {
            amount: '150.00',
            status: 'PENDING',
          },
        },
      },
    });

    customerAToken = signAuthToken({ sub: custA.id, role: Role.CUSTOMER });
    customerBToken = signAuthToken({ sub: custB.id, role: Role.CUSTOMER });
    riderId = rider.id;
    riderToken = signAuthToken({ sub: riderUser.id, role: Role.RIDER });
    restaurantId = restaurant.id;
    menuItemId = item.id;
    orderIdForSupport = order.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(env, originalEnvSnapshot);
  });

  afterAll(async () => {
    Object.assign(env, originalEnvSnapshot);
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  it('prevents excessive login brute-force attempts while enforcing IP auth ceiling and returning 429', async () => {
    env.RATE_LIMIT_LOGIN_WINDOW_MS = 60_000;
    env.RATE_LIMIT_LOGIN_MAX = 3;
    env.RATE_LIMIT_AUTH_WINDOW_MS = 60_000;
    env.RATE_LIMIT_AUTH_MAX = 10;

    // 3 brute-force login attempts on the same email are processed (401)
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app).post('/api/auth/login').send({
        email: 'rl-cust-a@example.com',
        password: 'WrongPassword!',
      });
      expect(res.status).toBe(401);
      expect(res.headers['ratelimit-limit']).toBe('3');
      expect(res.headers['ratelimit-remaining']).toBe(String(2 - i));
    }

    // 4th attempt on the same email is blocked with HTTP 429
    const blockedLogin = await request(app).post('/api/auth/login').send({
      email: 'RL-CUST-A@example.com ',
      password: 'StrongPassword123',
    });
    expect(blockedLogin.status).toBe(429);
    expect(blockedLogin.headers['retry-after']).toBeDefined();
    expect(blockedLogin.body).toEqual({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: expect.any(String),
      },
    });

    // Different email still allowed until auth IP limit is reached
    const otherUserLogin = await request(app).post('/api/auth/login').send({
      email: 'rl-cust-b@example.com',
      password: 'StrongPassword123',
    });
    expect(otherUserLogin.status).toBe(200);
  });

  it('enforces configurable limits on auth abuse across distinct emails', async () => {
    env.RATE_LIMIT_AUTH_WINDOW_MS = 60_000;
    env.RATE_LIMIT_AUTH_MAX = 2;

    const r1 = await request(app).post('/api/auth/register').send({
      name: 'Abuse User 1',
      email: 'abuse1@example.com',
      password: 'StrongPassword123',
    });
    expect(r1.status).toBe(201);

    const r2 = await request(app).post('/api/auth/register').send({
      name: 'Abuse User 2',
      email: 'abuse2@example.com',
      password: 'StrongPassword123',
    });
    expect(r2.status).toBe(201);

    const r3 = await request(app).post('/api/auth/register').send({
      name: 'Abuse User 3',
      email: 'abuse3@example.com',
      password: 'StrongPassword123',
    });
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('enforces separate per-customer rate limits on order creation without affecting other customers', async () => {
    env.RATE_LIMIT_ORDER_WINDOW_MS = 60_000;
    env.RATE_LIMIT_ORDER_MAX = 2;

    for (let i = 0; i < 2; i += 1) {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantId,
          items: [{ menu_item_id: menuItemId, quantity: 1 }],
        });
      expect(res.status).toBe(201);
    }

    const thirdOrderA = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerAToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      });
    expect(thirdOrderA.status).toBe(429);
    expect(thirdOrderA.body.error.code).toBe('RATE_LIMIT_EXCEEDED');

    // Customer B still has full independent quota
    const orderB = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerBToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      });
    expect(orderB.status).toBe(201);
  });

  it('enforces separate rate limits on rider location updates and AI support', async () => {
    env.RATE_LIMIT_LOCATION_WINDOW_MS = 60_000;
    env.RATE_LIMIT_LOCATION_MAX = 3;
    env.RATE_LIMIT_SUPPORT_WINDOW_MS = 60_000;
    env.RATE_LIMIT_SUPPORT_MAX = 2;

    for (let i = 0; i < 3; i += 1) {
      const locRes = await request(app)
        .post(`/api/riders/${riderId}/location`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ lat: 25.2138 + i * 0.0001, lng: 75.8648 });
      expect(locRes.status).toBe(200);
    }

    const fourthLoc = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 25.215, lng: 75.8648 });
    expect(fourthLoc.status).toBe(429);
    expect(fourthLoc.body.error.code).toBe('RATE_LIMIT_EXCEEDED');

    for (let i = 0; i < 2; i += 1) {
      const supRes = await request(app)
        .post('/api/support/ask')
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({
          order_id: orderIdForSupport,
          question: 'Where is my order?',
        });
      expect(supRes.status).toBe(200);
    }

    const thirdSup = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        order_id: orderIdForSupport,
        question: 'Why is my order taking long?',
      });
    expect(thirdSup.status).toBe(429);
    expect(thirdSup.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('enforces general API abuse limits while keeping /health and evaluator endpoints working', async () => {
    env.RATE_LIMIT_API_WINDOW_MS = 60_000;
    env.RATE_LIMIT_API_MAX = 3;
    env.ENABLE_EVAL_ENDPOINTS = true;

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .get(`/api/orders/${orderIdForSupport}`)
        .set('Authorization', `Bearer ${customerAToken}`);
      expect(res.status).toBe(200);
    }

    const blockedApi = await request(app)
      .get(`/api/orders/${orderIdForSupport}`)
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(blockedApi.status).toBe(429);
    expect(blockedApi.body.error.code).toBe('RATE_LIMIT_EXCEEDED');

    // Health and evaluator endpoints remain unaffected
    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);

    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 25.2138, lng: 75.8648 },
        rider_capacity: 2,
      });
    expect(evalRes.status).toBe(201);

    // Webhook remains unaffected for verified provider retries
    const webhookBody = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: orderIdForSupport, amount: 150 },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto
      .createHmac('sha256', env.WEBHOOK_SECRET)
      .update(`${ts}.${webhookBody}`)
      .digest('hex');
    const webhookRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', `t=${ts},v1=${sig}`)
      .send(webhookBody);
    expect(webhookRes.status).toBe(200);
  });

  it('shares rate limits accurately across multiple independent API server instances via Redis', async () => {
    const clientInstanceA = new Redis(env.REDIS_URL);
    const clientInstanceB = new Redis(env.REDIS_URL);

    try {
      const buildInstance = (redisClient: Redis) => {
        const instance = express();
        instance.get(
          '/ping',
          createRedisRateLimiter({
            scope: 'multi-instance-test',
            getPolicy: () => ({ windowMs: 60_000, max: 3, enabled: true }),
            keyGenerator: () => 'shared-caller',
            redisClient,
          }),
          (_req, res) => {
            res.status(200).json({ ok: true });
          },
        );
        instance.use(errorMiddleware);
        return instance;
      };

      const apiA = buildInstance(clientInstanceA);
      const apiB = buildInstance(clientInstanceB);

      // Requests split across Instance A and Instance B share the same Redis window counter
      const r1 = await request(apiA).get('/ping');
      expect(r1.status).toBe(200);
      expect(r1.headers['ratelimit-remaining']).toBe('2');

      const r2 = await request(apiB).get('/ping');
      expect(r2.status).toBe(200);
      expect(r2.headers['ratelimit-remaining']).toBe('1');

      const r3 = await request(apiA).get('/ping');
      expect(r3.status).toBe(200);
      expect(r3.headers['ratelimit-remaining']).toBe('0');

      // 4th request hits Instance B and is rejected with 429 because quota was exhausted globally
      const r4 = await request(apiB).get('/ping');
      expect(r4.status).toBe(429);
      expect(r4.body).toEqual({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please try again later.',
        },
      });
    } finally {
      await Promise.all([clientInstanceA.quit(), clientInstanceB.quit()]);
    }
  });

  it('fails open gracefully when Redis is unavailable without breaking the API', async () => {
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('Redis connection lost'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const res = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    expect(res.status).toBe(200);
  });
});
