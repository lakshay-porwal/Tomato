import { randomUUID } from 'node:crypto';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import {
  getDelayReason,
  getEstimatedArrival,
  getOrderDetails,
  getRiderLocation,
} from '../src/modules/support/support.tools';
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

describe('AI-Powered Customer Support (POST /api/support/ask)', () => {
  let customerAId: string;
  let customerBId: string;
  let customerAToken: string;
  let customerBToken: string;
  let ownerToken: string;
  let restaurantId: string;
  let menuItemId: string;
  let riderId: string;
  let riderToken: string;
  const originalGroqKey = env.GROQ_API_KEY;
  const originalProvider = env.AI_PROVIDER;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    env.GROQ_API_KEY = undefined;
    env.AI_PROVIDER = undefined;
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [custA, custB, owner, riderUser] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Support Customer A',
          email: 'sup-cust-a@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Support Customer B',
          email: 'sup-cust-b@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Support Owner',
          email: 'sup-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Support Rider',
          email: 'sup-rider@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Support Kitchen',
        latitude: 25.2138,
        longitude: 75.8648,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Paneer Tikka',
        price: '240.00',
        isAvailable: true,
      },
    });

    const rider = await prisma.rider.create({
      data: { userId: riderUser.id, isOnline: false, capacity: 2, activeOrders: 0 },
    });

    customerAId = custA.id;
    customerBId = custB.id;
    customerAToken = signAuthToken({ sub: custA.id, role: Role.CUSTOMER });
    customerBToken = signAuthToken({ sub: custB.id, role: Role.CUSTOMER });
    ownerToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    restaurantId = restaurant.id;
    menuItemId = item.id;
    riderId = rider.id;
    riderToken = signAuthToken({ sub: riderUser.id, role: Role.RIDER });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    env.GROQ_API_KEY = originalGroqKey;
    env.AI_PROVIDER = originalProvider;
  });

  afterAll(async () => {
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function createOrder(): Promise<string> {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerAToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 2 }],
      });
    expect(res.status).toBe(201);
    return res.body.order.id as string;
  }

  it('calls backend tools with real DB and Redis data when LLM tool-calling is active', async () => {
    const orderId = await createOrder();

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

    // Rider online at ~2.2km away, accepts order, marks PICKED_UP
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
    await request(app)
      .post(`/api/riders/${riderId}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ status: OrderStatus.PICKED_UP });

    env.GROQ_API_KEY = 'gsk_test_mock_key';
    env.AI_PROVIDER = 'groq';

    const capturedToolOutputs: unknown[] = [];
    let callCount = 0;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };

      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_1',
                      type: 'function',
                      function: { name: 'getOrderDetails', arguments: JSON.stringify({ order_id: orderId }) },
                    },
                    {
                      id: 'tc_2',
                      type: 'function',
                      function: { name: 'getRiderLocation', arguments: JSON.stringify({ order_id: orderId }) },
                    },
                    {
                      id: 'tc_3',
                      type: 'function',
                      function: { name: 'getEstimatedArrival', arguments: JSON.stringify({ order_id: orderId }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      for (const msg of body.messages) {
        if (msg.role === 'tool') {
          capturedToolOutputs.push(JSON.parse(msg.content));
        }
      }

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  'Your order is currently PICKED_UP by Support Rider and is approximately 6 minutes away.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        order_id: orderId,
        question: 'Where is my order?',
      });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('ai');
    expect(res.body.toolsUsed).toEqual(
      expect.arrayContaining(['getOrderDetails', 'getRiderLocation', 'getEstimatedArrival']),
    );
    expect(res.body.order.status).toBe(OrderStatus.PICKED_UP);
    expect(res.body.order.paymentStatus).toBe(PaymentStatus.SUCCEEDED);
    expect(res.body.order.location).not.toBeNull();
    expect(res.body.order.eta_minutes).toBeGreaterThan(0);

    // Verify tool output passed to LLM contained actual DB total and status
    expect(capturedToolOutputs[0]).toMatchObject({
      orderId,
      status: OrderStatus.PICKED_UP,
      paymentStatus: PaymentStatus.SUCCEEDED,
      total: '480.00',
    });
  });

  it('classifies delay reasons accurately from observed database state without inventing traffic/weather', async () => {
    const orderId = await createOrder();

    // 1. Payment pending -> PAYMENT_DELAY
    const paymentDelayRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: orderId, question: 'Why is my order late?' });

    expect(paymentDelayRes.status).toBe(200);
    expect(paymentDelayRes.body.source).toBe('fallback');
    expect(paymentDelayRes.body.order.delayReason).toBe('PAYMENT_DELAY');
    expect(paymentDelayRes.body.answer).toContain('PAYMENT_DELAY');

    // 2. Paid & ACCEPTED -> RESTAURANT_DELAY
    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.SUCCEEDED },
    });
    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: OrderStatus.ACCEPTED });

    const restDelayRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: orderId, question: 'Why is my order late?' });
    expect(restDelayRes.body.order.delayReason).toBe('RESTAURANT_DELAY');

    // 3. READY without rider -> RIDER_UNAVAILABLE
    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: OrderStatus.READY });

    const riderDelayRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: orderId, question: 'Why is my order late?' });
    expect(riderDelayRes.body.order.delayReason).toBe('RIDER_UNAVAILABLE');
    expect(riderDelayRes.body.order.location).toBeNull();
    expect(riderDelayRes.body.order.eta_minutes).toBeNull();
    expect(riderDelayRes.body.answer).toMatch(/unavailable/i);

    // 4. PICKED_UP without external telemetry -> UNKNOWN (never fabricates WEATHER or HIGH_TRAFFIC)
    await prisma.order.update({
      where: { id: orderId },
      data: { riderId, status: OrderStatus.PICKED_UP },
    });
    const pickedUpDelay = await getDelayReason(orderId, customerAId);
    expect(pickedUpDelay.classification).toBe('UNKNOWN');
  });

  it('rejects unknown order (404) and enforces ownership in both API and backend tools (403)', async () => {
    const orderId = await createOrder();

    const unknownRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: randomUUID(), question: 'Where is my order?' });
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.body.error.code).toBe('ORDER_NOT_FOUND');

    const crossCustRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerBToken}`)
      .send({ order_id: orderId, question: 'Where is my order?' });
    expect(crossCustRes.status).toBe(403);
    expect(crossCustRes.body.error.code).toBe('FORBIDDEN');

    const unauthRes = await request(app)
      .post('/api/support/ask')
      .send({ order_id: orderId, question: 'Where is my order?' });
    expect(unauthRes.status).toBe(401);

    const riderRoleRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ order_id: orderId, question: 'Where is my order?' });
    expect(riderRoleRes.status).toBe(403);

    // Direct backend tool ownership enforcement
    await expect(getOrderDetails(orderId, customerBId)).rejects.toThrow();
    await expect(getRiderLocation(orderId, customerBId)).rejects.toThrow();
    await expect(getEstimatedArrival(orderId, customerBId)).rejects.toThrow();
    await expect(getDelayReason(orderId, customerBId)).rejects.toThrow();
  });

  it('handles missing rider location & missing ETA cleanly when rider is assigned without GEO ping', async () => {
    const orderId = await createOrder();
    await prisma.order.update({
      where: { id: orderId },
      data: {
        paymentStatus: PaymentStatus.SUCCEEDED,
        status: OrderStatus.READY,
        riderId,
      },
    });

    const res = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: orderId, question: 'Where is my order?' });

    expect(res.status).toBe(200);
    expect(res.body.order.riderAssigned).toBe(true);
    expect(res.body.order.location).toBeNull();
    expect(res.body.order.eta_minutes).toBeNull();
    expect(res.body.answer).toMatch(/unavailable/i);
  });

  it('falls back safely when AI provider fails and overrides hallucinated order status', async () => {
    const orderId = await createOrder();
    env.GROQ_API_KEY = 'gsk_test_mock_key';
    env.AI_PROVIDER = 'groq';

    // 1. Provider HTTP 503 outage -> safe grounded fallback
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );

    const outageRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: orderId, question: 'Where is my order?' });

    expect(outageRes.status).toBe(200);
    expect(outageRes.body.source).toBe('fallback');
    expect(outageRes.body.order.status).toBe(OrderStatus.PLACED);
    expect(outageRes.body.answer).toContain('PLACED');

    // 2. LLM hallucinates "status is DELIVERED" without/after tools -> overridden with grounded fallback
    let round = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      round += 1;
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_hallucinate',
                      type: 'function',
                      function: { name: 'getOrderDetails', arguments: JSON.stringify({ order_id: orderId }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Great news! Your order status is DELIVERED.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const groundedRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ order_id: orderId, question: 'Where is my order?' });

    expect(groundedRes.status).toBe(200);
    expect(groundedRes.body.source).toBe('fallback');
    expect(groundedRes.body.order.status).toBe(OrderStatus.PLACED);
    expect(groundedRes.body.answer).toContain('PLACED');
    expect(groundedRes.body.answer).not.toContain('DELIVERED');
  });
});
