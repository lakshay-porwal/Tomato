import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OrderChatChannel, OrderStatus, PaymentMethod, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { closeSocketServer, initSocketServer } from '../src/realtime/socket';
import { signAuthToken } from '../src/utils/jwt';

async function cleanupTestData(): Promise<void> {
  await redis.flushdb();
  await prisma.orderMessage.deleteMany();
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

function connectTestSocket(baseUrl: string, token?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      auth: token ? { token } : undefined,
      transports: ['websocket'],
      reconnection: false,
    });

    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.disconnect();
      reject(err);
    });
  });
}

describe('Socket.IO Order Chat & Restaurant/Rider Total Earnings', () => {
  let httpServer: HttpServer;
  let baseUrl: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();

    httpServer = createServer(app);
    initSocketServer(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await closeSocketServer();
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await cleanupTestData();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  it('rejects unauthenticated Socket.IO connections', async () => {
    await expect(connectTestSocket(baseUrl)).rejects.toThrow(/Missing authentication token/i);
  });

  it('delivers real-time order chat between customer, restaurant, and rider with strict channel isolation', async () => {
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);
    const [customer, owner, riderUser, outsider] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Chat Customer',
          email: 'chat-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Chat Owner',
          email: 'chat-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Chat Rider',
          email: 'chat-rider@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Outsider',
          email: 'outsider@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Chat Kitchen',
        latitude: 25.21,
        longitude: 75.86,
      },
    });
    const rider = await prisma.rider.create({
      data: { userId: riderUser.id, capacity: 2, activeOrders: 1, isOnline: true },
    });
    const item = await prisma.menuItem.create({
      data: { restaurantId: restaurant.id, name: 'Pasta', price: '250.00', isAvailable: true },
    });

    const custToken = signAuthToken({ sub: customer.id, role: Role.CUSTOMER });
    const restToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    const riderToken = signAuthToken({ sub: riderUser.id, role: Role.RIDER });
    const outsiderToken = signAuthToken({ sub: outsider.id, role: Role.CUSTOMER });

    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        riderId: null,
        status: OrderStatus.ACCEPTED,
        paymentStatus: PaymentStatus.SUCCEEDED,
        paymentMethod: PaymentMethod.UPI,
        total: '250.00',
        idempotencyKey: 'chat-order-1',
        requestHash: 'hash-chat-1',
        items: {
          create: {
            menuItemId: item.id,
            name: item.name,
            quantity: 1,
            unitPrice: '250.00',
            subtotal: '250.00',
          },
        },
      },
    });

    // Cannot message rider before assignment
    const beforeRiderRes = await request(app)
      .post(`/api/orders/${order.id}/messages`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ channel: OrderChatChannel.CUSTOMER_RIDER, body: 'Where are you?' });
    expect(beforeRiderRes.status).toBe(409);
    expect(beforeRiderRes.body.error.code).toBe('RIDER_NOT_ASSIGNED');

    // Outsider cannot read messages
    const outsiderRes = await request(app)
      .get(`/api/orders/${order.id}/messages`)
      .set('Authorization', `Bearer ${outsiderToken}`);
    expect(outsiderRes.status).toBe(403);

    // Assign rider and connect all 3 Socket.IO clients
    await prisma.order.update({
      where: { id: order.id },
      data: { riderId: rider.id, status: OrderStatus.READY },
    });

    const [custSocket, restSocket, riderSocket] = await Promise.all([
      connectTestSocket(baseUrl, custToken),
      connectTestSocket(baseUrl, restToken),
      connectTestSocket(baseUrl, riderToken),
    ]);

    try {
      await Promise.all([
        new Promise<void>((resolve) =>
          custSocket.emit('order:join', { orderId: order.id }, () => resolve()),
        ),
        new Promise<void>((resolve) =>
          restSocket.emit('order:join', { orderId: order.id }, () => resolve()),
        ),
        new Promise<void>((resolve) =>
          riderSocket.emit('order:join', { orderId: order.id }, () => resolve()),
        ),
      ]);

      const riderReceived: Array<{ channel: string; body: string }> = [];
      riderSocket.on('order:message', (m) => riderReceived.push(m));

      const restMsgPromise = new Promise<{ body: string; channel: string }>((resolve) => {
        restSocket.once('order:message', (msg) => resolve(msg));
      });

      const custAck = await new Promise<{ ok: boolean; message: { id: string } }>((resolve) => {
        custSocket.emit(
          'order:message',
          {
            orderId: order.id,
            channel: OrderChatChannel.CUSTOMER_RESTAURANT,
            body: 'Please make it extra spicy',
          },
          resolve,
        );
      });
      expect(custAck.ok).toBe(true);

      const receivedByRest = await restMsgPromise;
      expect(receivedByRest.body).toBe('Please make it extra spicy');
      expect(receivedByRest.channel).toBe(OrderChatChannel.CUSTOMER_RESTAURANT);

      // Rider must NOT receive private CUSTOMER_RESTAURANT message
      expect(riderReceived).toHaveLength(0);

      // Customer ↔ Rider message arrives at Rider & Customer, NOT Restaurant
      const restReceived: Array<{ channel: string; body: string }> = [];
      restSocket.on('order:message', (m) => restReceived.push(m));

      const riderMsgPromise = new Promise<{ body: string; channel: string }>((resolve) => {
        riderSocket.once('order:message', (msg) => resolve(msg));
      });

      await new Promise<void>((resolve) => {
        custSocket.emit(
          'order:message',
          {
            orderId: order.id,
            channel: OrderChatChannel.CUSTOMER_RIDER,
            body: 'Call on gate arrival',
          },
          () => resolve(),
        );
      });

      const receivedByRider = await riderMsgPromise;
      expect(receivedByRider.body).toBe('Call on gate arrival');
      expect(receivedByRider.channel).toBe(OrderChatChannel.CUSTOMER_RIDER);
      expect(restReceived).toHaveLength(0);

      // REST history respects role channel visibility
      const restHistory = await request(app)
        .get(`/api/orders/${order.id}/messages`)
        .set('Authorization', `Bearer ${restToken}`);
      expect(restHistory.status).toBe(200);
      expect(restHistory.body.messages).toHaveLength(1);
      expect(restHistory.body.messages[0].body).toBe('Please make it extra spicy');

      const riderForbidden = await request(app)
        .get(`/api/orders/${order.id}/messages?channel=CUSTOMER_RESTAURANT`)
        .set('Authorization', `Bearer ${riderToken}`);
      expect(riderForbidden.status).toBe(403);
    } finally {
      custSocket.disconnect();
      restSocket.disconnect();
      riderSocket.disconnect();
    }
  });

  it('computes accurate restaurant and rider total earnings from real PostgreSQL orders', async () => {
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);
    const [customer, owner, riderUser] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Earn Customer',
          email: 'earn-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Earn Owner',
          email: 'earn-owner@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Earn Rider',
          email: 'earn-rider@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    const restaurant = await prisma.restaurant.create({
      data: {
        userId: owner.id,
        name: 'Earnings Kitchen',
        latitude: 25.21,
        longitude: 75.86,
      },
    });
    const rider = await prisma.rider.create({
      data: { userId: riderUser.id, capacity: 2, activeOrders: 1, isOnline: true },
    });
    const item = await prisma.menuItem.create({
      data: { restaurantId: restaurant.id, name: 'Thali', price: '100.00', isAvailable: true },
    });

    // 1. Delivered UPI order: 300.00 -> rider payout = 40 + 30 = 70.00
    await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        riderId: rider.id,
        status: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.SUCCEEDED,
        paymentMethod: PaymentMethod.UPI,
        total: '300.00',
        idempotencyKey: 'earn-1',
        requestHash: 'eh1',
        items: {
          create: {
            menuItemId: item.id,
            name: 'Thali',
            quantity: 3,
            unitPrice: '100.00',
            subtotal: '300.00',
          },
        },
      },
    });

    // 2. Delivered COD order: 200.00 -> rider payout = 40 + 20 = 60.00, COD collected = 200.00
    await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        riderId: rider.id,
        status: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.SUCCEEDED,
        paymentMethod: PaymentMethod.COD,
        total: '200.00',
        idempotencyKey: 'earn-2',
        requestHash: 'eh2',
        items: {
          create: {
            menuItemId: item.id,
            name: 'Thali',
            quantity: 2,
            unitPrice: '100.00',
            subtotal: '200.00',
          },
        },
      },
    });

    // 3. Active PICKED_UP COD order: 150.00 (in-flight, not yet delivered)
    await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        riderId: rider.id,
        status: OrderStatus.PICKED_UP,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.COD,
        total: '150.00',
        idempotencyKey: 'earn-3',
        requestHash: 'eh3',
      },
    });

    // 4. Cancelled order: 500.00 (must not count toward earnings)
    await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: OrderStatus.CANCELLED,
        paymentStatus: PaymentStatus.FAILED,
        paymentMethod: PaymentMethod.ONLINE,
        total: '500.00',
        idempotencyKey: 'earn-4',
        requestHash: 'eh4',
      },
    });

    const restToken = signAuthToken({ sub: owner.id, role: Role.RESTAURANT });
    const riderToken = signAuthToken({ sub: riderUser.id, role: Role.RIDER });

    const restRes = await request(app)
      .get('/api/restaurants/me/earnings')
      .set('Authorization', `Bearer ${restToken}`);
    expect(restRes.status).toBe(200);
    expect(restRes.body.earnings).toMatchObject({
      restaurantName: 'Earnings Kitchen',
      totalEarnings: '500.00',
      pendingSettlement: '0.00',
      codPendingSettlement: '150.00',
      deliveredOrdersCount: 2,
      activeOrdersCount: 1,
      cancelledOrdersCount: 1,
      averageOrderValue: '250.00',
      paymentBreakdown: {
        onlineOrUpiTotal: '300.00',
        codTotal: '200.00',
      },
    });
    expect(restRes.body.earnings.recentTransactions).toHaveLength(2);

    const riderRes = await request(app)
      .get('/api/riders/me/earnings')
      .set('Authorization', `Bearer ${riderToken}`);
    expect(riderRes.status).toBe(200);
    expect(riderRes.body.earnings).toMatchObject({
      totalEarnings: '130.00',
      deliveredCount: 2,
      activeDeliveriesCount: 1,
      totalOrderValueDelivered: '500.00',
      averagePayoutPerDelivery: '65.00',
      codCashCollected: '200.00',
      codCashPending: '150.00',
    });
    expect(riderRes.body.earnings.recentDeliveries).toHaveLength(2);
  });
});
