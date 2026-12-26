import { randomUUID } from 'node:crypto';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { signAuthToken } from '../src/utils/jwt';

async function cleanupTestDatabase(): Promise<void> {
  await prisma.outboxEvent.deleteMany();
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

describe('Order Idempotency and State Machine', () => {
  let customerAId: string;
  let customerAToken: string;
  let customerBToken: string;
  let restaurantOwnerAId: string;
  let restaurantOwnerAToken: string;
  let restaurantOwnerBToken: string;
  let restaurantAId: string;
  let pizzaItemId: string;
  let breadItemId: string;
  let riderAId: string;
  let riderUserAId: string;
  let riderAToken: string;
  let riderBToken: string;
  let adminId: string;
  let adminToken: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    await prisma.$connect();
  });

  beforeEach(async () => {
    await cleanupTestDatabase();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [customerA, customerB, ownerA, ownerB, riderUserA, riderUserB, adminUser] =
      await Promise.all([
        prisma.user.create({
          data: {
            name: 'Customer A',
            email: 'idem-cust-a@example.com',
            password: passwordHash,
            role: Role.CUSTOMER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Customer B',
            email: 'idem-cust-b@example.com',
            password: passwordHash,
            role: Role.CUSTOMER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Owner A',
            email: 'idem-owner-a@example.com',
            password: passwordHash,
            role: Role.RESTAURANT,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Owner B',
            email: 'idem-owner-b@example.com',
            password: passwordHash,
            role: Role.RESTAURANT,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Rider A',
            email: 'idem-rider-a@example.com',
            password: passwordHash,
            role: Role.RIDER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Rider B',
            email: 'idem-rider-b@example.com',
            password: passwordHash,
            role: Role.RIDER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Admin',
            email: 'idem-admin@example.com',
            password: passwordHash,
            role: Role.ADMIN,
          },
        }),
      ]);

    const restaurantA = await prisma.restaurant.create({
      data: {
        userId: ownerA.id,
        name: 'Tomato Kitchen',
        latitude: 12.9716,
        longitude: 77.5946,
      },
    });

    await prisma.restaurant.create({
      data: {
        userId: ownerB.id,
        name: 'Other Kitchen',
        latitude: 12.93,
        longitude: 77.62,
      },
    });

    const [pizza, bread] = await Promise.all([
      prisma.menuItem.create({
        data: {
          restaurantId: restaurantA.id,
          name: 'Farmhouse Pizza',
          price: '300.00',
          isAvailable: true,
        },
      }),
      prisma.menuItem.create({
        data: {
          restaurantId: restaurantA.id,
          name: 'Cheesy Bread',
          price: '120.00',
          isAvailable: true,
        },
      }),
    ]);

    const riderA = await prisma.rider.create({
      data: { userId: riderUserA.id, isOnline: true },
    });
    await prisma.rider.create({
      data: { userId: riderUserB.id, isOnline: true },
    });

    customerAId = customerA.id;
    customerAToken = signAuthToken({ sub: customerA.id, role: Role.CUSTOMER });
    customerBToken = signAuthToken({ sub: customerB.id, role: Role.CUSTOMER });
    restaurantOwnerAId = ownerA.id;
    restaurantOwnerAToken = signAuthToken({ sub: ownerA.id, role: Role.RESTAURANT });
    restaurantOwnerBToken = signAuthToken({ sub: ownerB.id, role: Role.RESTAURANT });
    restaurantAId = restaurantA.id;
    pizzaItemId = pizza.id;
    breadItemId = bread.id;
    riderAId = riderA.id;
    riderUserAId = riderUserA.id;
    riderAToken = signAuthToken({ sub: riderUserA.id, role: Role.RIDER });
    riderBToken = signAuthToken({ sub: riderUserB.id, role: Role.RIDER });
    adminId = adminUser.id;
    adminToken = signAuthToken({ sub: adminUser.id, role: Role.ADMIN });
  });

  afterAll(async () => {
    await cleanupTestDatabase();
    await prisma.$disconnect();
  });

  async function createPaidOrder(withRider = true): Promise<string> {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerAToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restaurantAId,
        items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
      });

    expect(res.status).toBe(201);
    const orderId = res.body.order.id as string;

    await prisma.order.update({
      where: { id: orderId },
      data: {
        paymentStatus: PaymentStatus.SUCCEEDED,
        riderId: withRider ? riderAId : null,
      },
    });

    return orderId;
  }

  describe('POST /api/orders idempotency', () => {
    it('requires Idempotency-Key header', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('returns the original order for same key and same body', async () => {
      const key = `order-${randomUUID()}`;
      const body = {
        restaurant_id: restaurantAId,
        items: [{ menu_item_id: pizzaItemId, quantity: 2 }],
      };

      const first = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', key)
        .send(body);

      const second = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', key)
        .send(body);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.order.id).toBe(first.body.order.id);
      expect(await prisma.order.count()).toBe(1);
      expect(await prisma.payment.count()).toBe(1);
    });

    it('returns HTTP 409 when same key is reused with different body or by another customer', async () => {
      const key = `conflict-${randomUUID()}`;

      const first = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', key)
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });
      expect(first.status).toBe(201);

      const diffBody = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', key)
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: breadItemId, quantity: 1 }],
        });
      expect(diffBody.status).toBe(409);
      expect(diffBody.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

      const diffCustomer = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerBToken}`)
        .set('Idempotency-Key', key)
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });
      expect(diffCustomer.status).toBe(409);
      expect(diffCustomer.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    });

    it('handles simultaneous duplicate requests safely without creating multiple orders', async () => {
      const key = `concurrent-${randomUUID()}`;
      const body = {
        restaurant_id: restaurantAId,
        items: [{ menu_item_id: pizzaItemId, quantity: 2 }],
      };

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app)
            .post('/api/orders')
            .set('Authorization', `Bearer ${customerAToken}`)
            .set('Idempotency-Key', key)
            .send(body),
        ),
      );

      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 200, 200, 200, 201]);

      const orderIds = new Set(responses.map((r) => r.body.order.id));
      expect(orderIds.size).toBe(1);
      expect(await prisma.order.count()).toBe(1);
      expect(await prisma.payment.count()).toBe(1);
      expect(await prisma.orderItem.count()).toBe(1);
    });
  });

  describe('Order State Machine', () => {
    it('executes every legal transition and records OrderStatusHistory', async () => {
      const orderId = await createPaidOrder(true);

      const acceptedRes = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(acceptedRes.status).toBe(200);
      expect(acceptedRes.body.order.status).toBe(OrderStatus.ACCEPTED);

      const readyRes = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.READY });
      expect(readyRes.status).toBe(200);
      expect(readyRes.body.order.status).toBe(OrderStatus.READY);

      const pickedUpRes = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ status: OrderStatus.PICKED_UP });
      expect(pickedUpRes.status).toBe(200);
      expect(pickedUpRes.body.order.status).toBe(OrderStatus.PICKED_UP);

      const deliveredRes = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ status: OrderStatus.DELIVERED });
      expect(deliveredRes.status).toBe(200);
      expect(deliveredRes.body.order.status).toBe(OrderStatus.DELIVERED);

      const history = await prisma.orderStatusHistory.findMany({
        where: { orderId },
        orderBy: { createdAt: 'asc' },
      });

      expect(
        history.map((h) => ({
          previousStatus: h.previousStatus,
          newStatus: h.newStatus,
          changedBy: h.changedBy,
        })),
      ).toEqual([
        { previousStatus: null, newStatus: OrderStatus.PLACED, changedBy: customerAId },
        {
          previousStatus: OrderStatus.PLACED,
          newStatus: OrderStatus.ACCEPTED,
          changedBy: restaurantOwnerAId,
        },
        {
          previousStatus: OrderStatus.ACCEPTED,
          newStatus: OrderStatus.READY,
          changedBy: restaurantOwnerAId,
        },
        {
          previousStatus: OrderStatus.READY,
          newStatus: OrderStatus.PICKED_UP,
          changedBy: riderUserAId,
        },
        {
          previousStatus: OrderStatus.PICKED_UP,
          newStatus: OrderStatus.DELIVERED,
          changedBy: riderUserAId,
        },
      ]);
    });

    it('rejects every illegal transition with HTTP 409 INVALID_TRANSITION', async () => {
      const orderId = await createPaidOrder(true);

      // From PLACED: cannot jump to READY, PICKED_UP, DELIVERED, or PLACED
      for (const illegal of [
        OrderStatus.READY,
        OrderStatus.PICKED_UP,
        OrderStatus.DELIVERED,
        OrderStatus.PLACED,
      ]) {
        const res = await request(app)
          .patch(`/api/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: illegal });
        expect(res.status).toBe(409);
        expect(res.body).toEqual({
          error: {
            code: 'INVALID_TRANSITION',
            message: 'Invalid order status transition',
          },
        });
      }

      // Move to ACCEPTED, test illegal jumps/backward moves
      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });

      for (const illegal of [
        OrderStatus.PLACED,
        OrderStatus.ACCEPTED,
        OrderStatus.PICKED_UP,
        OrderStatus.DELIVERED,
      ]) {
        const res = await request(app)
          .patch(`/api/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: illegal });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('INVALID_TRANSITION');
      }

      // Move to READY -> PICKED_UP -> DELIVERED, test backward/terminal moves
      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.READY });

      const readyToDelivered = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: OrderStatus.DELIVERED });
      expect(readyToDelivered.status).toBe(409);
      expect(readyToDelivered.body.error.code).toBe('INVALID_TRANSITION');

      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ status: OrderStatus.PICKED_UP });

      const pickedUpToReady = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: OrderStatus.READY });
      expect(pickedUpToReady.status).toBe(409);
      expect(pickedUpToReady.body.error.code).toBe('INVALID_TRANSITION');

      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ status: OrderStatus.DELIVERED });

      for (const terminalIllegal of [
        OrderStatus.PLACED,
        OrderStatus.ACCEPTED,
        OrderStatus.READY,
        OrderStatus.PICKED_UP,
        OrderStatus.DELIVERED,
        OrderStatus.CANCELLED,
      ]) {
        const res = await request(app)
          .patch(`/api/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: terminalIllegal });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('INVALID_TRANSITION');
      }
    });

    it('rejects ACCEPTED when payment is not SUCCEEDED and PICKED_UP without an assigned rider', async () => {
      const unpaidRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });
      const unpaidOrderId = unpaidRes.body.order.id as string;

      const rejectUnpaid = await request(app)
        .patch(`/api/orders/${unpaidOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });

      expect(rejectUnpaid.status).toBe(409);
      expect(rejectUnpaid.body.error.code).toBe('PAYMENT_NOT_SUCCEEDED');

      // Paid order without assigned rider -> READY works, PICKED_UP fails
      const noRiderOrderId = await createPaidOrder(false);
      await request(app)
        .patch(`/api/orders/${noRiderOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      await request(app)
        .patch(`/api/orders/${noRiderOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.READY });

      const rejectNoRider = await request(app)
        .patch(`/api/orders/${noRiderOrderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: OrderStatus.PICKED_UP });

      expect(rejectNoRider.status).toBe(409);
      expect(rejectNoRider.body.error.code).toBe('RIDER_NOT_ASSIGNED');
    });

    it('enforces explicit cancellation rules across statuses and roles', async () => {
      // 1. PLACED: customer cancellation allowed; CANCELLED cannot transition further
      const placedOrderId = await createPaidOrder(true);
      const cancelPlaced = await request(app)
        .patch(`/api/orders/${placedOrderId}/status`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(cancelPlaced.status).toBe(200);
      expect(cancelPlaced.body.order.status).toBe(OrderStatus.CANCELLED);

      const reopenCancelled = await request(app)
        .patch(`/api/orders/${placedOrderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(reopenCancelled.status).toBe(409);
      expect(reopenCancelled.body.error.code).toBe('INVALID_TRANSITION');

      // 2. ACCEPTED: customer disallowed, restaurant policy allows restaurant cancellation
      const acceptedOrderId = await createPaidOrder(true);
      await request(app)
        .patch(`/api/orders/${acceptedOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });

      const custCancelAccepted = await request(app)
        .patch(`/api/orders/${acceptedOrderId}/status`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(custCancelAccepted.status).toBe(409);
      expect(custCancelAccepted.body.error.code).toBe('INVALID_TRANSITION');

      const restCancelAccepted = await request(app)
        .patch(`/api/orders/${acceptedOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(restCancelAccepted.status).toBe(200);
      expect(restCancelAccepted.body.order.status).toBe(OrderStatus.CANCELLED);

      // 3. READY: restricted cancellation (customer & restaurant disallowed; admin override allowed with audit)
      const readyOrderId = await createPaidOrder(true);
      await request(app)
        .patch(`/api/orders/${readyOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      await request(app)
        .patch(`/api/orders/${readyOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.READY });

      const restCancelReady = await request(app)
        .patch(`/api/orders/${readyOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(restCancelReady.status).toBe(409);
      expect(restCancelReady.body.error.code).toBe('INVALID_TRANSITION');

      const adminCancelReady = await request(app)
        .patch(`/api/orders/${readyOrderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(adminCancelReady.status).toBe(200);
      expect(adminCancelReady.body.order.status).toBe(OrderStatus.CANCELLED);

      const adminHistory = await prisma.orderStatusHistory.findFirst({
        where: { orderId: readyOrderId, newStatus: OrderStatus.CANCELLED },
      });
      expect(adminHistory?.changedBy).toBe(adminId);

      // 4. PICKED_UP: customer cancellation disallowed
      const pickedOrderId = await createPaidOrder(true);
      await request(app)
        .patch(`/api/orders/${pickedOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      await request(app)
        .patch(`/api/orders/${pickedOrderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.READY });
      await request(app)
        .patch(`/api/orders/${pickedOrderId}/status`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ status: OrderStatus.PICKED_UP });

      const custCancelPickedUp = await request(app)
        .patch(`/api/orders/${pickedOrderId}/status`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(custCancelPickedUp.status).toBe(409);
      expect(custCancelPickedUp.body.error.code).toBe('INVALID_TRANSITION');
    });

    it('enforces role and resource ownership authorization on transitions', async () => {
      const orderId = await createPaidOrder(true);

      // Customer cannot accept
      const custAccept = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(custAccept.status).toBe(403);

      // Other restaurant cannot accept
      const otherRestAccept = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerBToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(otherRestAccept.status).toBe(403);

      // Rider cannot accept
      const riderAccept = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(riderAccept.status).toBe(403);

      // Advance to READY
      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.READY });

      // Restaurant cannot mark PICKED_UP
      const restPickup = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.PICKED_UP });
      expect(restPickup.status).toBe(403);

      // Unassigned rider cannot mark PICKED_UP
      const otherRiderPickup = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderBToken}`)
        .send({ status: OrderStatus.PICKED_UP });
      expect(otherRiderPickup.status).toBe(403);
    });

    it('rejects duplicate status requests and serializes concurrent status updates atomically', async () => {
      const orderId = await createPaidOrder(true);

      // Concurrent identical PLACED -> ACCEPTED updates
      const concurrentResults = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(app)
            .patch(`/api/orders/${orderId}/status`)
            .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
            .send({ status: OrderStatus.ACCEPTED }),
        ),
      );

      const statuses = concurrentResults.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409, 409, 409]);

      // Sequential duplicate request after ACCEPTED
      const duplicate = await request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe('INVALID_TRANSITION');

      const acceptHistoryCount = await prisma.orderStatusHistory.count({
        where: { orderId, newStatus: OrderStatus.ACCEPTED },
      });
      expect(acceptHistoryCount).toBe(1);

      // Concurrent conflicting transitions: restaurant ACCEPTED -> READY vs restaurant ACCEPTED -> CANCELLED
      const [readyAttempt, cancelAttempt] = await Promise.all([
        request(app)
          .patch(`/api/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
          .send({ status: OrderStatus.READY }),
        request(app)
          .patch(`/api/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${restaurantOwnerAToken}`)
          .send({ status: OrderStatus.CANCELLED }),
      ]);

      expect([readyAttempt.status, cancelAttempt.status].sort()).toEqual([200, 409]);
    });
  });
});
