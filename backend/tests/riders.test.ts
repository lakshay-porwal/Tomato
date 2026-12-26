import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import {
  cleanupStaleRiders,
  findNearbyAvailableRiders,
  isRiderEligibleForDispatch,
  RIDERS_GEO_KEY,
  RIDERS_HEARTBEAT_KEY,
} from '../src/modules/riders/riders.service';
import { signAuthToken } from '../src/utils/jwt';

async function cleanupTestState(): Promise<void> {
  await redis.flushdb();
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

describe('Rider Location Management & Redis GEO', () => {
  let riderAId: string;
  let riderBId: string;
  let riderAToken: string;
  let riderBToken: string;
  let customerToken: string;
  let adminToken: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();
  });

  beforeEach(async () => {
    await cleanupTestState();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [riderUserA, riderUserB, customerUser, adminUser] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Rider One',
          email: 'rider-loc-1@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Rider Two',
          email: 'rider-loc-2@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Customer',
          email: 'rider-loc-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Admin',
          email: 'rider-loc-admin@example.com',
          password: passwordHash,
          role: Role.ADMIN,
        },
      }),
    ]);

    const [riderA, riderB] = await Promise.all([
      prisma.rider.create({
        data: { userId: riderUserA.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
      prisma.rider.create({
        data: { userId: riderUserB.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
    ]);

    riderAId = riderA.id;
    riderBId = riderB.id;
    riderAToken = signAuthToken({ sub: riderUserA.id, role: Role.RIDER });
    riderBToken = signAuthToken({ sub: riderUserB.id, role: Role.RIDER });
    customerToken = signAuthToken({ sub: customerUser.id, role: Role.CUSTOMER });
    adminToken = signAuthToken({ sub: adminUser.id, role: Role.ADMIN });
  });

  afterAll(async () => {
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  it('ingests valid location ping into Redis GEO & heartbeat set without writing every ping to PostgreSQL', async () => {
    const res = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    expect(res.status).toBe(200);
    expect(res.body.location).toMatchObject({
      riderId: riderAId,
      lat: 25.2138,
      lng: 75.8648,
      isOnline: true,
    });

    // Verify Redis GEO stores [lng, lat]
    const geoPos = await redis.geopos(RIDERS_GEO_KEY, riderAId);
    expect(geoPos[0]).not.toBeNull();
    expect(Number(geoPos[0]![0])).toBeCloseTo(75.8648, 3);
    expect(Number(geoPos[0]![1])).toBeCloseTo(25.2138, 3);

    // Verify heartbeat sorted set score exists
    const heartbeat = await redis.zscore(RIDERS_HEARTBEAT_KEY, riderAId);
    expect(heartbeat).not.toBeNull();

    // Verify DB transitioned offline -> online
    const dbRider = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    expect(dbRider.isOnline).toBe(true);
    expect(dbRider.lastSeen).not.toBeNull();

    // Subsequent 5-second ping while already online should NOT call prisma.rider.update
    const updateSpy = vi.spyOn(prisma.rider, 'update');
    const secondRes = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2145, lng: 75.8655 });

    expect(secondRes.status).toBe(200);
    expect(updateSpy).not.toHaveBeenCalled();
    updateSpy.mockRestore();

    // Verify existing GEO coordinates were updated cleanly
    const updatedPos = await redis.geopos(RIDERS_GEO_KEY, riderAId);
    expect(Number(updatedPos[0]![0])).toBeCloseTo(75.8655, 3);
    expect(Number(updatedPos[0]![1])).toBeCloseTo(25.2145, 3);
    expect(await redis.zcard(RIDERS_GEO_KEY)).toBe(1);
  });

  it('rejects invalid latitude and longitude with HTTP 400', async () => {
    for (const badLat of [-90.1, 90.1, '25.2']) {
      const res = await request(app)
        .post(`/api/riders/${riderAId}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: badLat, lng: 75.8648 });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    for (const badLng of [-180.1, 180.1, '75.8']) {
      const res = await request(app)
        .post(`/api/riders/${riderAId}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: 25.2138, lng: badLng });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects unauthenticated, non-rider, cross-rider, and non-existent rider requests', async () => {
    const unauth = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .send({ lat: 25.2138, lng: 75.8648 });
    expect(unauth.status).toBe(401);

    const customerAttempt = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });
    expect(customerAttempt.status).toBe(403);

    const adminAttempt = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });
    expect(adminAttempt.status).toBe(403);

    const otherRiderAttempt = await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });
    expect(otherRiderAttempt.status).toBe(403);

    const missingRider = await request(app)
      .post(`/api/riders/${randomUUID()}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });
    expect(missingRider.status).toBe(404);
  });

  it('searches nearby eligible riders sorted by distance and respects capacity', async () => {
    // Restaurant at (25.2138, 75.8648)
    // Rider B is closer (~0.1 km away); Rider A is farther (~2.2 km away)
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2338, lng: 75.8648 });

    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2145, lng: 75.8648 });

    const nearby = await findNearbyAvailableRiders({
      lat: 25.2138,
      lng: 75.8648,
      radiusKm: 5,
    });

    expect(nearby.map((r) => r.riderId)).toEqual([riderBId, riderAId]);
    expect(nearby[0].distanceKm).toBeLessThan(nearby[1].distanceKm);

    // Exhaust Rider B's capacity -> excluded from available riders
    await prisma.rider.update({
      where: { id: riderBId },
      data: { activeOrders: 2 },
    });

    const availableOnly = await findNearbyAvailableRiders({
      lat: 25.2138,
      lng: 75.8648,
      radiusKm: 5,
    });
    expect(availableOnly.map((r) => r.riderId)).toEqual([riderAId]);
  });

  it('marks stale riders offline after 60 seconds and excludes offline riders immediately', async () => {
    const t0 = Date.now();
    // Rider A pings at t0; Rider B pings 50s later
    await request(app)
      .post(`/api/riders/${riderAId}/location`)
      .set('Authorization', `Bearer ${riderAToken}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    // Force Rider A's heartbeat to 61s ago (t0 - 61_000) while Rider B is fresh (t0)
    await redis.zadd(RIDERS_HEARTBEAT_KEY, t0 - 61_000, riderAId);

    await request(app)
      .post(`/api/riders/${riderBId}/location`)
      .set('Authorization', `Bearer ${riderBToken}`)
      .send({ lat: 25.2200, lng: 75.8700 });

    // Even BEFORE background cleanup runs, dispatch heartbeat check excludes stale Rider A
    expect(await isRiderEligibleForDispatch(riderAId, t0)).toBe(false);
    expect(await isRiderEligibleForDispatch(riderBId, t0)).toBe(true);

    const preCleanupSearch = await findNearbyAvailableRiders({
      lat: 25.2138,
      lng: 75.8648,
      radiusKm: 5,
      nowMs: t0,
    });
    expect(preCleanupSearch.map((r) => r.riderId)).toEqual([riderBId]);

    // Background cleanup removes stale Rider A from Redis GEO & heartbeat sets and sets isOnline = false
    const evicted = await cleanupStaleRiders(t0);
    expect(evicted).toEqual([riderAId]);

    expect(await redis.geopos(RIDERS_GEO_KEY, riderAId)).toEqual([null]);
    expect(await redis.zscore(RIDERS_HEARTBEAT_KEY, riderAId)).toBeNull();
    expect(await redis.geopos(RIDERS_GEO_KEY, riderBId)).not.toEqual([null]);

    const riderAAfter = await prisma.rider.findUniqueOrThrow({ where: { id: riderAId } });
    const riderBAfter = await prisma.rider.findUniqueOrThrow({ where: { id: riderBId } });
    expect(riderAAfter.isOnline).toBe(false);
    expect(riderBAfter.isOnline).toBe(true);
  });
});
