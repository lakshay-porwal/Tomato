import { createHash, randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../../config/db';
import { redis } from '../../config/redis';
import { AppError } from '../../middleware/error';
import { signAuthToken } from '../../utils/jwt';
import { RIDERS_GEO_KEY, RIDERS_HEARTBEAT_KEY } from '../riders/riders.service';
import type { CreateEvalActorsInput } from './eval.schema';

const EVAL_IDEM_PREFIX = 'eval:actors:idem:';
const EVAL_IDEM_TTL_SECONDS = 300;

export interface EvalActorsResponse {
  riders: Array<{
    id: string;
    token: string;
    capacity: number;
  }>;
  restaurants: Array<{
    id: string;
    token: string;
  }>;
  customers: Array<{
    id: string;
    token: string;
  }>;
}

function clampCoordinate(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function offsetCoordinateNear(
  baseLat: number,
  baseLng: number,
  index: number,
  spreadDegrees = 0.008,
): { lat: number; lng: number } {
  // Deterministic spiral offset around `near` so actors are close by without identical coords
  const angle = index * 2.399963229728653; // golden angle in radians
  const radius = spreadDegrees * Math.sqrt((index + 1) / 100);
  const lat = clampCoordinate(baseLat + Math.sin(angle) * radius, -85, 85);
  const lng = clampCoordinate(baseLng + Math.cos(angle) * radius, -179.9, 179.9);
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
  };
}

/**
 * Bulk-create evaluation actors (riders, restaurants, customers) inside a PostgreSQL transaction,
 * issue valid JWTs, and register riders in Redis GEO + heartbeat sorted set.
 */
export async function createEvalActors(
  input: CreateEvalActorsInput,
  idempotencyKey?: string,
): Promise<EvalActorsResponse> {
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');

  if (idempotencyKey) {
    const cachedRaw = await redis.get(`${EVAL_IDEM_PREFIX}${idempotencyKey}`);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw) as {
        requestHash: string;
        response: EvalActorsResponse;
      };
      if (cached.requestHash !== requestHash) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used with a different request',
        );
      }
      return cached.response;
    }
  }

  const batchId = randomUUID();
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const passwordHash = await bcrypt.hash(`eval-${batchId}`, 10);

  const usersData: Array<{
    id: string;
    name: string;
    email: string;
    password: string;
    role: Role;
  }> = [];

  const ridersData: Array<{
    id: string;
    userId: string;
    capacity: number;
    activeOrders: number;
    isOnline: boolean;
    lastSeen: Date;
  }> = [];

  const riderGeoPoints: Array<{
    riderId: string;
    lat: number;
    lng: number;
  }> = [];

  const restaurantsData: Array<{
    id: string;
    userId: string;
    name: string;
    latitude: number;
    longitude: number;
  }> = [];

  const menuItemsData: Array<{
    id: string;
    restaurantId: string;
    name: string;
    price: string;
    isAvailable: boolean;
  }> = [];

  const riderActors: EvalActorsResponse['riders'] = [];
  const restaurantActors: EvalActorsResponse['restaurants'] = [];
  const customerActors: EvalActorsResponse['customers'] = [];

  for (let i = 0; i < input.riders; i += 1) {
    const userId = randomUUID();
    const riderId = randomUUID();
    const coords = offsetCoordinateNear(input.near.lat, input.near.lng, i);

    usersData.push({
      id: userId,
      name: `Eval Rider ${i + 1}`,
      email: `eval-rider-${batchId}-${i}@tomato.eval`,
      password: passwordHash,
      role: Role.RIDER,
    });

    ridersData.push({
      id: riderId,
      userId,
      capacity: input.rider_capacity,
      activeOrders: 0,
      isOnline: true,
      lastSeen: nowDate,
    });

    riderGeoPoints.push({
      riderId,
      lat: coords.lat,
      lng: coords.lng,
    });

    riderActors.push({
      id: riderId,
      token: signAuthToken({ sub: userId, role: Role.RIDER }),
      capacity: input.rider_capacity,
    });
  }

  for (let i = 0; i < input.restaurants; i += 1) {
    const userId = randomUUID();
    const restaurantId = randomUUID();
    const coords = offsetCoordinateNear(input.near.lat, input.near.lng, i, 0.005);

    usersData.push({
      id: userId,
      name: `Eval Restaurant Owner ${i + 1}`,
      email: `eval-restaurant-${batchId}-${i}@tomato.eval`,
      password: passwordHash,
      role: Role.RESTAURANT,
    });

    restaurantsData.push({
      id: restaurantId,
      userId,
      name: `Eval Restaurant ${i + 1}`,
      latitude: coords.lat,
      longitude: coords.lng,
    });

    menuItemsData.push({
      id: randomUUID(),
      restaurantId,
      name: `Eval Standard Meal ${i + 1}`,
      price: '199.00',
      isAvailable: true,
    });

    restaurantActors.push({
      id: restaurantId,
      token: signAuthToken({ sub: userId, role: Role.RESTAURANT }),
    });
  }

  for (let i = 0; i < input.customers; i += 1) {
    const userId = randomUUID();

    usersData.push({
      id: userId,
      name: `Eval Customer ${i + 1}`,
      email: `eval-customer-${batchId}-${i}@tomato.eval`,
      password: passwordHash,
      role: Role.CUSTOMER,
    });

    customerActors.push({
      id: userId,
      token: signAuthToken({ sub: userId, role: Role.CUSTOMER }),
    });
  }

  await prisma.$transaction(async (tx) => {
    if (usersData.length > 0) {
      await tx.user.createMany({ data: usersData, skipDuplicates: true });
    }
    if (ridersData.length > 0) {
      await tx.rider.createMany({ data: ridersData, skipDuplicates: true });
    }
    if (restaurantsData.length > 0) {
      await tx.restaurant.createMany({ data: restaurantsData, skipDuplicates: true });
    }
    if (menuItemsData.length > 0) {
      await tx.menuItem.createMany({ data: menuItemsData, skipDuplicates: true });
    }
  });

  if (riderGeoPoints.length > 0) {
    const pipeline = redis.pipeline();
    for (const pt of riderGeoPoints) {
      // Longitude first, latitude second for Redis GEOADD
      pipeline.geoadd(RIDERS_GEO_KEY, pt.lng, pt.lat, pt.riderId);
      pipeline.zadd(RIDERS_HEARTBEAT_KEY, nowMs, pt.riderId);
    }
    const pipelineResults = await pipeline.exec();
    if (!pipelineResults) {
      throw new AppError(503, 'REDIS_UNAVAILABLE', 'Redis store is unavailable');
    }
    for (const [err] of pipelineResults) {
      if (err) {
        throw err;
      }
    }
  }

  const response: EvalActorsResponse = {
    riders: riderActors,
    restaurants: restaurantActors,
    customers: customerActors,
  };

  if (idempotencyKey) {
    await redis.set(
      `${EVAL_IDEM_PREFIX}${idempotencyKey}`,
      JSON.stringify({ requestHash, response }),
      'EX',
      EVAL_IDEM_TTL_SECONDS,
    );
  }

  return response;
}
