import { randomUUID } from 'node:crypto';
import { OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('Order Management APIs', () => {
  let customerAId: string;
  let customerAToken: string;
  let customerBToken: string;
  let restaurantOwnerToken: string;
  let otherRestaurantOwnerToken: string;
  let restaurantAId: string;
  let restaurantBId: string;
  let pizzaItemId: string;
  let pastaItemId: string;
  let unavailableItemId: string;
  let otherRestaurantItemId: string;
  let assignedRiderId: string;
  let assignedRiderToken: string;
  let otherRiderToken: string;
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
            email: 'cust-a@example.com',
            password: passwordHash,
            role: Role.CUSTOMER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Customer B',
            email: 'cust-b@example.com',
            password: passwordHash,
            role: Role.CUSTOMER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Owner A',
            email: 'owner-a@example.com',
            password: passwordHash,
            role: Role.RESTAURANT,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Owner B',
            email: 'owner-b@example.com',
            password: passwordHash,
            role: Role.RESTAURANT,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Rider A',
            email: 'rider-a@example.com',
            password: passwordHash,
            role: Role.RIDER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Rider B',
            email: 'rider-b@example.com',
            password: passwordHash,
            role: Role.RIDER,
          },
        }),
        prisma.user.create({
          data: {
            name: 'Admin User',
            email: 'admin@example.com',
            password: passwordHash,
            role: Role.ADMIN,
          },
        }),
      ]);

    const restaurantA = await prisma.restaurant.create({
      data: {
        userId: ownerA.id,
        name: 'Tomato Pizzeria',
        latitude: 12.9716,
        longitude: 77.5946,
      },
    });

    const restaurantB = await prisma.restaurant.create({
      data: {
        userId: ownerB.id,
        name: 'Pasta House',
        latitude: 12.9352,
        longitude: 77.6245,
      },
    });

    const [pizza, pasta, soldOut, otherItem] = await Promise.all([
      prisma.menuItem.create({
        data: {
          restaurantId: restaurantA.id,
          name: 'Margherita Pizza',
          price: '199.50',
          isAvailable: true,
        },
      }),
      prisma.menuItem.create({
        data: {
          restaurantId: restaurantA.id,
          name: 'Garlic Bread',
          price: '49.25',
          isAvailable: true,
        },
      }),
      prisma.menuItem.create({
        data: {
          restaurantId: restaurantA.id,
          name: 'Truffle Pizza',
          price: '399.00',
          isAvailable: false,
        },
      }),
      prisma.menuItem.create({
        data: {
          restaurantId: restaurantB.id,
          name: 'Alfredo Pasta',
          price: '250.00',
          isAvailable: true,
        },
      }),
    ]);

    const riderA = await prisma.rider.create({
      data: {
        userId: riderUserA.id,
        isOnline: true,
      },
    });

    await prisma.rider.create({
      data: {
        userId: riderUserB.id,
        isOnline: true,
      },
    });

    customerAId = customerA.id;
    customerAToken = signAuthToken({ sub: customerA.id, role: Role.CUSTOMER });
    customerBToken = signAuthToken({ sub: customerB.id, role: Role.CUSTOMER });
    restaurantOwnerToken = signAuthToken({ sub: ownerA.id, role: Role.RESTAURANT });
    otherRestaurantOwnerToken = signAuthToken({ sub: ownerB.id, role: Role.RESTAURANT });
    restaurantAId = restaurantA.id;
    restaurantBId = restaurantB.id;
    pizzaItemId = pizza.id;
    pastaItemId = pasta.id;
    unavailableItemId = soldOut.id;
    otherRestaurantItemId = otherItem.id;
    assignedRiderId = riderA.id;
    assignedRiderToken = signAuthToken({ sub: riderUserA.id, role: Role.RIDER });
    otherRiderToken = signAuthToken({ sub: riderUserB.id, role: Role.RIDER });
    adminToken = signAuthToken({ sub: adminUser.id, role: Role.ADMIN });
  });

  afterAll(async () => {
    await cleanupTestDatabase();
    await prisma.$disconnect();
  });

  describe('POST /api/orders', () => {
    it('creates order, order items, and pending payment in DB and ignores client price/customerId', async () => {
      const spoofedCustomerId = randomUUID();

      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          customerId: spoofedCustomerId,
          restaurant_id: restaurantAId,
          items: [
            { menu_item_id: pizzaItemId, quantity: 2, unit_price: 1 },
            { menu_item_id: pastaItemId, quantity: 3, unit_price: 1 },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.order).toMatchObject({
        id: expect.any(String),
        customerId: customerAId,
        restaurantId: restaurantAId,
        riderId: null,
        status: OrderStatus.PLACED,
        paymentStatus: PaymentStatus.PENDING,
        total: '546.75',
        rider: null,
      });
      expect(res.body.order.customerId).not.toBe(spoofedCustomerId);
      expect(res.body.order.items).toHaveLength(2);
      expect(res.body.order.payment).toMatchObject({
        amount: '546.75',
        status: PaymentStatus.PENDING,
      });

      const dbOrder = await prisma.order.findUnique({
        where: { id: res.body.order.id },
        include: { items: true, payment: true },
      });
      expect(dbOrder).not.toBeNull();
      expect(dbOrder!.total.toFixed(2)).toBe('546.75');
      expect(dbOrder!.items).toHaveLength(2);
      expect(dbOrder!.payment?.amount.toFixed(2)).toBe('546.75');
      expect(dbOrder!.payment?.status).toBe(PaymentStatus.PENDING);
    });

    it('rejects invalid restaurant with HTTP 404', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: randomUUID(),
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RESTAURANT_NOT_FOUND');
    });

    it('rejects non-existent menu item (404) and unavailable menu item (400)', async () => {
      const missingRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: randomUUID(), quantity: 1 }],
        });

      expect(missingRes.status).toBe(404);
      expect(missingRes.body.error.code).toBe('MENU_ITEM_NOT_FOUND');

      const unavailableRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: unavailableItemId, quantity: 1 }],
        });

      expect(unavailableRes.status).toBe(400);
      expect(unavailableRes.body.error.code).toBe('MENU_ITEM_UNAVAILABLE');
    });

    it('rejects menu item belonging to another restaurant with HTTP 400', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: otherRestaurantItemId, quantity: 1 }],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_MENU_ITEM');
    });

    it('rejects invalid quantity (<= 0, non-integer, or exceeding max limit) with HTTP 400', async () => {
      for (const badQty of [0, -2, 1.5, 51]) {
        const res = await request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${customerAToken}`)
          .set('Idempotency-Key', randomUUID())
          .send({
            restaurant_id: restaurantAId,
            items: [{ menu_item_id: pizzaItemId, quantity: badQty }],
          });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('rejects empty items array with HTTP 400', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects unauthenticated requests (401) and non-CUSTOMER roles (403)', async () => {
      const unauth = await request(app)
        .post('/api/orders')
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });
      expect(unauth.status).toBe(401);

      const nonCustomer = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${restaurantOwnerToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 1 }],
        });
      expect(nonCustomer.status).toBe(403);
      expect(nonCustomer.body.error.code).toBe('FORBIDDEN');
    });

    it('rolls back order and order items if payment creation fails inside transaction', async () => {
      const originalTransaction = prisma.$transaction.bind(prisma);
      const txSpy = vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (fn: any) => {
        return originalTransaction(async (tx) => {
          vi.spyOn(tx.payment, 'create').mockRejectedValueOnce(
            new Error('Simulated payment failure'),
          );
          return fn(tx);
        });
      });

      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 2 }],
        });

      txSpy.mockRestore();

      expect(res.status).toBe(500);
      expect(await prisma.order.count()).toBe(0);
      expect(await prisma.orderItem.count()).toBe(0);
      expect(await prisma.payment.count()).toBe(0);
    });
  });

  describe('GET /api/orders/:id', () => {
    it('enforces ownership for customer, restaurant, assigned rider, and admin', async () => {
      const createRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerAToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurantAId,
          items: [{ menu_item_id: pizzaItemId, quantity: 2 }],
        });

      expect(createRes.status).toBe(201);
      const orderId = createRes.body.order.id as string;

      // Assign rider in DB for retrieval verification
      await prisma.order.update({
        where: { id: orderId },
        data: { riderId: assignedRiderId },
      });

      // Unauthenticated -> 401
      const unauthRes = await request(app).get(`/api/orders/${orderId}`);
      expect(unauthRes.status).toBe(401);

      // Owning customer -> 200
      const ownerCustRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${customerAToken}`);
      expect(ownerCustRes.status).toBe(200);
      expect(ownerCustRes.body.order).toMatchObject({
        id: orderId,
        status: OrderStatus.PLACED,
        total: '399.00',
        paymentStatus: PaymentStatus.PENDING,
        rider: {
          id: assignedRiderId,
          name: 'Rider A',
        },
      });
      expect(JSON.stringify(ownerCustRes.body)).not.toContain('password');

      // Other customer -> 403
      const otherCustRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${customerBToken}`);
      expect(otherCustRes.status).toBe(403);
      expect(otherCustRes.body.error.code).toBe('FORBIDDEN');

      // Owning restaurant -> 200, other restaurant -> 403
      const ownerRestRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${restaurantOwnerToken}`);
      expect(ownerRestRes.status).toBe(200);

      const otherRestRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${otherRestaurantOwnerToken}`);
      expect(otherRestRes.status).toBe(403);

      // Assigned rider -> 200, other rider -> 403
      const assignedRiderRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${assignedRiderToken}`);
      expect(assignedRiderRes.status).toBe(200);

      const otherRiderRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${otherRiderToken}`);
      expect(otherRiderRes.status).toBe(403);

      // Admin -> 200
      const adminRes = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminRes.status).toBe(200);
    });
  });
});
