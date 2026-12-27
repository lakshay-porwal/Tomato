import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { authenticate } from '../src/middleware/auth';
import { errorMiddleware } from '../src/middleware/error';
import { allow } from '../src/middleware/roles';
import { signAuthToken } from '../src/utils/jwt';
import {
  assertDispatchOfferOwnership,
  assertOrderOwnership,
  assertOwnership,
} from '../src/utils/ownership';

function buildRoleTestApp() {
  const testApp = express();
  testApp.use(express.json());

  testApp.get('/test/customer', authenticate, allow(Role.CUSTOMER), (req, res) => {
    res.status(200).json({ ok: true, user: req.user });
  });

  testApp.get('/test/restaurant', authenticate, allow(Role.RESTAURANT), (req, res) => {
    res.status(200).json({ ok: true, user: req.user });
  });

  testApp.get('/test/rider', authenticate, allow(Role.RIDER), (req, res) => {
    res.status(200).json({ ok: true, user: req.user });
  });

  testApp.get('/test/admin', authenticate, allow(Role.ADMIN), (req, res) => {
    res.status(200).json({ ok: true, user: req.user });
  });

  testApp.get('/test/staff', authenticate, allow(Role.ADMIN, Role.RESTAURANT), (req, res) => {
    res.status(200).json({ ok: true, user: req.user });
  });

  testApp.get('/test/unauthenticated-role-check', allow(Role.CUSTOMER), (_req, res) => {
    res.status(200).json({ ok: true });
  });

  testApp.use(errorMiddleware);
  return testApp;
}

describe('Authentication and Authorization', () => {
  const roleTestApp = buildRoleTestApp();

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    await prisma.$connect();
  });

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.user.deleteMany();
    await prisma.$disconnect();
  });

  describe('POST /api/auth/register', () => {
    it('registers a CUSTOMER successfully, hashes password, and omits password hash', async () => {
      const res = await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'lakshay@example.com',
        password: 'StrongPassword123',
      });

      expect(res.status).toBe(201);
      expect(res.body.user).toEqual({
        id: expect.any(String),
        name: 'Lakshay',
        email: 'lakshay@example.com',
        role: 'CUSTOMER',
      });
      expect(res.body.user).not.toHaveProperty('password');
      expect(typeof res.body.token).toBe('string');
      expect(res.body.token.split('.')).toHaveLength(3);

      const dbUser = await prisma.user.findUnique({
        where: { email: 'lakshay@example.com' },
      });
      expect(dbUser).not.toBeNull();
      expect(dbUser!.password).not.toBe('StrongPassword123');
      expect(dbUser!.password.startsWith('$2')).toBe(true);
    });

    it('normalizes email (trim + lowercase) on registration and login', async () => {
      const regRes = await request(app).post('/api/auth/register').send({
        name: '  Lakshay  ',
        email: '  Lakshay.Norm@Example.COM  ',
        password: 'StrongPassword123',
      });

      expect(regRes.status).toBe(201);
      expect(regRes.body.user.name).toBe('Lakshay');
      expect(regRes.body.user.email).toBe('lakshay.norm@example.com');

      const loginRes = await request(app).post('/api/auth/login').send({
        email: 'LAKSHAY.NORM@example.com ',
        password: 'StrongPassword123',
      });

      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user.email).toBe('lakshay.norm@example.com');
      expect(loginRes.body.user).not.toHaveProperty('password');
    });

    it('rejects duplicate email registration with HTTP 409', async () => {
      await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'dup@example.com',
        password: 'StrongPassword123',
      });

      const res = await request(app).post('/api/auth/register').send({
        name: 'Another User',
        email: 'DUP@example.com',
        password: 'StrongPassword123',
      });

      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        error: {
          code: 'EMAIL_ALREADY_EXISTS',
          message: expect.any(String),
        },
      });
    });

    it('rejects invalid email with HTTP 400', async () => {
      const res = await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'not-an-email',
        password: 'StrongPassword123',
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          message: expect.any(String),
        },
      });
    });

    it('rejects weak password (< 8 chars) and > 72 UTF-8 byte password with HTTP 400', async () => {
      const weakRes = await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'weak@example.com',
        password: 'short',
      });

      expect(weakRes.status).toBe(400);
      expect(weakRes.body.error.code).toBe('VALIDATION_ERROR');

      const longRes = await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'long@example.com',
        password: 'a'.repeat(73),
      });

      expect(longRes.status).toBe(400);
      expect(longRes.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('registers RESTAURANT and RIDER accounts with their profiles while blocking ADMIN signup', async () => {
      const restRes = await request(app).post('/api/auth/register').send({
        name: 'Chef Aarav',
        email: 'chef.aarav@example.com',
        password: 'StrongPassword123',
        role: 'RESTAURANT',
        restaurantName: 'Aarav Spice Kitchen',
        latitude: 25.221,
        longitude: 75.871,
      });

      expect(restRes.status).toBe(201);
      expect(restRes.body.user.role).toBe('RESTAURANT');

      const dbRest = await prisma.restaurant.findUnique({
        where: { userId: restRes.body.user.id },
      });
      expect(dbRest).not.toBeNull();
      expect(dbRest?.name).toBe('Aarav Spice Kitchen');
      expect(dbRest?.latitude).toBeCloseTo(25.221, 5);
      expect(dbRest?.longitude).toBeCloseTo(75.871, 5);

      const riderRes = await request(app).post('/api/auth/register').send({
        name: 'Rider Kabir',
        email: 'rider.kabir@example.com',
        password: 'StrongPassword123',
        role: 'RIDER',
        capacity: 3,
      });

      expect(riderRes.status).toBe(201);
      expect(riderRes.body.user.role).toBe('RIDER');

      const dbRider = await prisma.rider.findUnique({
        where: { userId: riderRes.body.user.id },
      });
      expect(dbRider).not.toBeNull();
      expect(dbRider?.capacity).toBe(3);
      expect(dbRider?.activeOrders).toBe(0);

      const adminAttempt = await request(app).post('/api/auth/register').send({
        name: 'Escalation Attempt',
        email: 'admin-attempt@example.com',
        password: 'StrongPassword123',
        role: 'ADMIN',
      });

      expect(adminAttempt.status).toBe(400);
      expect(adminAttempt.body.error.code).toBe('VALIDATION_ERROR');

      const dbAdmin = await prisma.user.findUnique({
        where: { email: 'admin-attempt@example.com' },
      });
      expect(dbAdmin).toBeNull();
    });
  });

  describe('POST /api/auth/login', () => {
    it('logs in successfully with valid credentials and never returns password hash', async () => {
      await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'login@example.com',
        password: 'StrongPassword123',
      });

      const res = await request(app).post('/api/auth/login').send({
        email: 'login@example.com',
        password: 'StrongPassword123',
      });

      expect(res.status).toBe(200);
      expect(res.body.user).toEqual({
        id: expect.any(String),
        name: 'Lakshay',
        email: 'login@example.com',
        role: 'CUSTOMER',
      });
      expect(res.body.user).not.toHaveProperty('password');
      expect(typeof res.body.token).toBe('string');
    });

    it('returns the exact same generic 401 error for incorrect password and non-existent email', async () => {
      await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'exists@example.com',
        password: 'StrongPassword123',
      });

      const wrongPassRes = await request(app).post('/api/auth/login').send({
        email: 'exists@example.com',
        password: 'WrongPassword123',
      });

      const nonExistentRes = await request(app).post('/api/auth/login').send({
        email: 'missing@example.com',
        password: 'StrongPassword123',
      });

      expect(wrongPassRes.status).toBe(401);
      expect(nonExistentRes.status).toBe(401);
      expect(wrongPassRes.body).toEqual(nonExistentRes.body);
      expect(wrongPassRes.body).toEqual({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password',
        },
      });
    });
  });

  describe('JWT authentication & GET /api/auth/me', () => {
    it('authenticates valid JWT and returns safe current user info', async () => {
      const regRes = await request(app).post('/api/auth/register').send({
        name: 'Lakshay',
        email: 'me@example.com',
        password: 'StrongPassword123',
      });

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${regRes.body.token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        user: {
          id: regRes.body.user.id,
          name: 'Lakshay',
          email: 'me@example.com',
          role: 'CUSTOMER',
        },
      });
      expect(res.body.user).not.toHaveProperty('password');
    });

    it('rejects missing JWT with HTTP 401', async () => {
      const res = await request(app).get('/api/auth/me');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects invalid/malformed JWT with HTTP 401', async () => {
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not.a.valid.jwt');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('rejects expired JWT with HTTP 401', async () => {
      const expiredToken = jwt.sign(
        { sub: randomUUID(), role: Role.CUSTOMER },
        env.JWT_SECRET,
        { algorithm: 'HS256', expiresIn: -10 },
      );

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    });
  });

  describe('POST /api/auth/logout', () => {
    it('acknowledges stateless logout and documents client token removal', async () => {
      const res = await request(app).post('/api/auth/logout');

      expect(res.status).toBe(200);
      expect(res.body.message).toMatch(/stateless/i);
      expect(res.body.message).toMatch(/client/i);
    });
  });

  describe('Role-based authorization middleware', () => {
    it('allows CUSTOMER on customer-only route and denies other roles with 403', async () => {
      const customerToken = signAuthToken({ sub: randomUUID(), role: Role.CUSTOMER });
      const riderToken = signAuthToken({ sub: randomUUID(), role: Role.RIDER });

      const allowed = await request(roleTestApp)
        .get('/test/customer')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(allowed.status).toBe(200);

      const denied = await request(roleTestApp)
        .get('/test/customer')
        .set('Authorization', `Bearer ${riderToken}`);
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe('FORBIDDEN');
    });

    it('allows RESTAURANT on restaurant-only route and denies unauthorized roles', async () => {
      const restaurantToken = signAuthToken({ sub: randomUUID(), role: Role.RESTAURANT });
      const customerToken = signAuthToken({ sub: randomUUID(), role: Role.CUSTOMER });

      const allowed = await request(roleTestApp)
        .get('/test/restaurant')
        .set('Authorization', `Bearer ${restaurantToken}`);
      expect(allowed.status).toBe(200);

      const denied = await request(roleTestApp)
        .get('/test/restaurant')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(denied.status).toBe(403);
    });

    it('allows RIDER on rider-only route and denies unauthorized roles', async () => {
      const riderToken = signAuthToken({ sub: randomUUID(), role: Role.RIDER });
      const restaurantToken = signAuthToken({ sub: randomUUID(), role: Role.RESTAURANT });

      const allowed = await request(roleTestApp)
        .get('/test/rider')
        .set('Authorization', `Bearer ${riderToken}`);
      expect(allowed.status).toBe(200);

      const denied = await request(roleTestApp)
        .get('/test/rider')
        .set('Authorization', `Bearer ${restaurantToken}`);
      expect(denied.status).toBe(403);
    });

    it('allows ADMIN on admin-only route and denies unauthorized roles', async () => {
      const adminToken = signAuthToken({ sub: randomUUID(), role: Role.ADMIN });
      const customerToken = signAuthToken({ sub: randomUUID(), role: Role.CUSTOMER });

      const allowed = await request(roleTestApp)
        .get('/test/admin')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(allowed.status).toBe(200);

      const denied = await request(roleTestApp)
        .get('/test/admin')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(denied.status).toBe(403);
    });

    it('supports multiple allowed roles and returns 401 when unauthenticated', async () => {
      const restaurantToken = signAuthToken({ sub: randomUUID(), role: Role.RESTAURANT });
      const riderToken = signAuthToken({ sub: randomUUID(), role: Role.RIDER });

      const allowed = await request(roleTestApp)
        .get('/test/staff')
        .set('Authorization', `Bearer ${restaurantToken}`);
      expect(allowed.status).toBe(200);

      const denied = await request(roleTestApp)
        .get('/test/staff')
        .set('Authorization', `Bearer ${riderToken}`);
      expect(denied.status).toBe(403);

      const unauth = await request(roleTestApp).get('/test/unauthenticated-role-check');
      expect(unauth.status).toBe(401);
      expect(unauth.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('Ownership authorization helpers', () => {
    it('enforces direct resource ownership and order/offer ownership per role', () => {
      const customerId = randomUUID();
      const otherCustomerId = randomUUID();
      const restaurantUserId = randomUUID();
      const riderUserId = randomUUID();
      const adminUserId = randomUUID();

      expect(() =>
        assertOwnership(customerId, { id: customerId, role: Role.CUSTOMER }),
      ).not.toThrow();
      expect(() =>
        assertOwnership(customerId, { id: otherCustomerId, role: Role.CUSTOMER }),
      ).toThrow();

      const order = {
        customerId,
        restaurant: { userId: restaurantUserId },
        rider: { userId: riderUserId },
      };

      expect(() =>
        assertOrderOwnership(order, { id: customerId, role: Role.CUSTOMER }),
      ).not.toThrow();
      expect(() =>
        assertOrderOwnership(order, { id: otherCustomerId, role: Role.CUSTOMER }),
      ).toThrow();
      expect(() =>
        assertOrderOwnership(order, { id: restaurantUserId, role: Role.RESTAURANT }),
      ).not.toThrow();
      expect(() =>
        assertOrderOwnership(order, { id: riderUserId, role: Role.RIDER }),
      ).not.toThrow();
      expect(() =>
        assertOrderOwnership(order, { id: adminUserId, role: Role.ADMIN }),
      ).not.toThrow();

      const offer = { rider: { userId: riderUserId } };
      expect(() =>
        assertDispatchOfferOwnership(offer, { id: riderUserId, role: Role.RIDER }),
      ).not.toThrow();
      expect(() =>
        assertDispatchOfferOwnership(offer, { id: otherCustomerId, role: Role.RIDER }),
      ).toThrow();
    });
  });

  describe('Redis-cached JWT & Refresh Token Rotation', () => {
    beforeAll(async () => {
      expect(env.REDIS_URL).toMatch(/\/1$/);
      await connectRedis();
    });

    beforeEach(async () => {
      await redis.flushdb();
    });

    afterAll(async () => {
      await redis.flushdb();
      await disconnectRedis();
    });

    it('issues 1-day access token and 7-day refresh token, caches both in Redis, and rotates on /api/auth/refresh', async () => {
      const regRes = await request(app).post('/api/auth/register').send({
        name: 'Cached Auth User',
        email: 'cached-jwt@example.com',
        password: 'StrongPassword123',
      });

      expect(regRes.status).toBe(201);
      expect(typeof regRes.body.token).toBe('string');
      expect(typeof regRes.body.refreshToken).toBe('string');
      expect(regRes.body.expiresIn).toBe('1d');
      expect(regRes.body.refreshExpiresIn).toBe('7d');

      const decodedAccess = jwt.decode(regRes.body.token) as { jti?: string; exp?: number; iat?: number };
      const decodedRefresh = jwt.decode(regRes.body.refreshToken) as { jti?: string; exp?: number; iat?: number };
      expect(decodedAccess.jti).toBeTruthy();
      expect(decodedRefresh.jti).toBeTruthy();
      expect((decodedAccess.exp ?? 0) - (decodedAccess.iat ?? 0)).toBe(86400);
      expect((decodedRefresh.exp ?? 0) - (decodedRefresh.iat ?? 0)).toBe(604800);

      expect(await redis.get(`auth:access:${decodedAccess.jti}`)).not.toBeNull();
      expect(await redis.get(`auth:refresh:${decodedRefresh.jti}`)).not.toBeNull();
      expect(await redis.get(`auth:user:${regRes.body.user.id}`)).not.toBeNull();

      // Rotate refresh token
      const refreshRes = await request(app).post('/api/auth/refresh').send({
        refresh_token: regRes.body.refreshToken,
      });

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.user.id).toBe(regRes.body.user.id);
      expect(refreshRes.body.token).not.toBe(regRes.body.token);
      expect(refreshRes.body.refreshToken).not.toBe(regRes.body.refreshToken);

      // Old refresh token is invalidated after rotation
      const replayRes = await request(app).post('/api/auth/refresh').send({
        refresh_token: regRes.body.refreshToken,
      });
      expect(replayRes.status).toBe(401);
      expect(replayRes.body.error.code).toBe('INVALID_REFRESH_TOKEN');

      // New access token works on /api/auth/me
      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${refreshRes.body.token}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.user.email).toBe('cached-jwt@example.com');
    });

    it('revokes cached access and refresh tokens in Redis on logout', async () => {
      await request(app).post('/api/auth/register').send({
        name: 'Logout User',
        email: 'logout-cache@example.com',
        password: 'StrongPassword123',
      });

      const loginRes = await request(app).post('/api/auth/login').send({
        email: 'logout-cache@example.com',
        password: 'StrongPassword123',
      });
      expect(loginRes.status).toBe(200);

      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${loginRes.body.token}`)
        .send({ refresh_token: loginRes.body.refreshToken });
      expect(logoutRes.status).toBe(200);

      const meAfterLogout = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${loginRes.body.token}`);
      expect(meAfterLogout.status).toBe(401);
      expect(meAfterLogout.body.error.code).toBe('TOKEN_REVOKED');

      const refreshAfterLogout = await request(app)
        .post('/api/auth/refresh')
        .send({ refresh_token: loginRes.body.refreshToken });
      expect(refreshAfterLogout.status).toBe(401);
    });
  });
});
