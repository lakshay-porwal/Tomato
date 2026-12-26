import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { signAuthToken } from '../src/utils/jwt';

function signWebhookPayload(rawBody: string, timestamp: number, secret = env.WEBHOOK_SECRET): string {
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

async function cleanupTestDatabase(): Promise<void> {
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

describe('Payment Webhook (POST /api/payments/webhook)', () => {
  let customerToken: string;
  let restaurantId: string;
  let menuItemId: string;
  let orderId: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.WEBHOOK_SECRET).toBe('whsec_aiopen_r2_test');
    await prisma.$connect();
  });

  beforeEach(async () => {
    await cleanupTestDatabase();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [customer, owner] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Pay Customer',
          email: 'pay-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Pay Owner',
          email: 'pay-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Pay Kitchen',
        latitude: 12.97,
        longitude: 77.59,
      },
    });

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Paneer Pizza',
        price: '200.00',
        isAvailable: true,
      },
    });

    customerToken = signAuthToken({ sub: customer.id, role: Role.CUSTOMER });
    restaurantId = restaurant.id;
    menuItemId = item.id;

    // Create order via POST /api/orders (total = 400.00) to also verify express.json() coexistence
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 2 }],
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.order.total).toBe('400.00');
    orderId = orderRes.body.order.id;
  });

  afterAll(async () => {
    await cleanupTestDatabase();
    await prisma.$disconnect();
  });

  it('verifies valid signature over exact raw bytes and processes payment without changing Order.status to ACCEPTED', async () => {
    // Use non-compact formatting to prove exact raw bytes are verified (not re-stringified JSON)
    const rawBody = `{\n  "id": "evt_valid_1",\n  "type": "payment.succeeded",\n  "data": {\n    "order_id": "${orderId}",\n    "amount": 400\n  }\n}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const sigHeader = signWebhookPayload(rawBody, timestamp);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(rawBody);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      orderId,
      paymentStatus: PaymentStatus.SUCCEEDED,
    });

    const updatedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payment: true },
    });
    expect(updatedOrder.paymentStatus).toBe(PaymentStatus.SUCCEEDED);
    expect(updatedOrder.payment?.status).toBe(PaymentStatus.SUCCEEDED);
    expect(updatedOrder.status).toBe(OrderStatus.PLACED);

    const recordedEvent = await prisma.paymentEvent.findUnique({
      where: { eventId: 'evt_valid_1' },
    });
    expect(recordedEvent).not.toBeNull();
    expect(recordedEvent?.eventType).toBe('payment.succeeded');
  });

  it('rejects invalid signature with HTTP 401', async () => {
    const rawBody = JSON.stringify({
      id: 'evt_bad_sig',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const badHeader = signWebhookPayload(rawBody, timestamp, 'wrong_secret');

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', badHeader)
      .send(rawBody);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('rejects modified request body with HTTP 401', async () => {
    const originalBody = JSON.stringify({
      id: 'evt_mod_body',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const sigHeader = signWebhookPayload(originalBody, timestamp);

    const tamperedBody = JSON.stringify({
      id: 'evt_mod_body',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 1 },
    });

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(tamperedBody);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('rejects expired timestamp (> 5 minutes old) with HTTP 401', async () => {
    const rawBody = JSON.stringify({
      id: 'evt_expired',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const expiredTimestamp = Math.floor(Date.now() / 1000) - 301;
    const sigHeader = signWebhookPayload(rawBody, expiredTimestamp);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(rawBody);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('rejects timestamp too far in the future with HTTP 401', async () => {
    const rawBody = JSON.stringify({
      id: 'evt_future',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const futureTimestamp = Math.floor(Date.now() / 1000) + 120;
    const sigHeader = signWebhookPayload(rawBody, futureTimestamp);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(rawBody);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('rejects incorrect payment amount without updating payment or recording event', async () => {
    const rawBody = JSON.stringify({
      id: 'evt_bad_amt',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 399.99 },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const sigHeader = signWebhookPayload(rawBody, timestamp);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(rawBody);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('AMOUNT_MISMATCH');

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).toBe(PaymentStatus.PENDING);
    expect(await prisma.paymentEvent.count()).toBe(0);
  });

  it('acknowledges duplicate webhook safely without reprocessing', async () => {
    const rawBody = JSON.stringify({
      id: 'evt_dup_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const sigHeader = signWebhookPayload(rawBody, timestamp);

    const first = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(rawBody);
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBeUndefined();

    const second = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sigHeader)
      .send(rawBody);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(await prisma.paymentEvent.count({ where: { eventId: 'evt_dup_1' } })).toBe(1);

    // Different event ID for an already-processed payment is also ignored safely
    const newEventBody = JSON.stringify({
      id: 'evt_dup_different_id',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const newEventSig = signWebhookPayload(newEventBody, timestamp);
    const third = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', newEventSig)
      .send(newEventBody);
    expect(third.status).toBe(200);
    expect(third.body.alreadyProcessed).toBe(true);
  });

  it('handles concurrent duplicate webhook requests safely', async () => {
    const rawBody = JSON.stringify({
      id: 'evt_concurrent_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 400 },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const sigHeader = signWebhookPayload(rawBody, timestamp);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('X-Signature', sigHeader)
          .send(rawBody),
      ),
    );

    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(await prisma.paymentEvent.count({ where: { eventId: 'evt_concurrent_1' } })).toBe(1);

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payment: true },
    });
    expect(order.paymentStatus).toBe(PaymentStatus.SUCCEEDED);
    expect(order.payment?.status).toBe(PaymentStatus.SUCCEEDED);
  });

  it('rejects unknown order with HTTP 404 and invalid payload with HTTP 400', async () => {
    const timestamp = Math.floor(Date.now() / 1000);

    const unknownOrderBody = JSON.stringify({
      id: 'evt_unknown_order',
      type: 'payment.succeeded',
      data: { order_id: randomUUID(), amount: 400 },
    });
    const unknownRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhookPayload(unknownOrderBody, timestamp))
      .send(unknownOrderBody);

    expect(unknownRes.status).toBe(404);
    expect(unknownRes.body.error.code).toBe('ORDER_NOT_FOUND');
    expect(await prisma.paymentEvent.count()).toBe(0);

    const invalidPayloadBody = JSON.stringify({
      id: '',
      type: 'payment.succeeded',
      data: { order_id: 'not-a-uuid', amount: -5 },
    });
    const invalidRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhookPayload(invalidPayloadBody, timestamp))
      .send(invalidPayloadBody);

    expect(invalidRes.status).toBe(400);
    expect(invalidRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects unverified direct POST /api/payments/upi/confirm outside development mock mode', async () => {
    const res = await request(app)
      .post('/api/payments/upi/confirm')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        order_id: orderId,
        upi_id: 'customer@upi',
      });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MOCK_PAYMENT_DISABLED');

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payment: true },
    });
    expect(order.paymentStatus).toBe(PaymentStatus.PENDING);
    expect(order.payment?.status).toBe(PaymentStatus.PENDING);
  });
});
