import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../../config/db';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { AppError } from '../../middleware/error';
import {
  decodeTokenMetadata,
  parseDurationSeconds,
  signAuthToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../../utils/jwt';
import type { LoginInput, RegisterInput } from './auth.schema';

const BCRYPT_COST = 12;
// Precomputed dummy hash for constant-time login failure when user email does not exist
const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6N.y7x9nN1E8l3E1h2E8r1E5p1Q2n1C';

const ACCESS_KEY_PREFIX = 'auth:access:';
const REFRESH_KEY_PREFIX = 'auth:refresh:';
const REVOKED_KEY_PREFIX = 'auth:revoked:';
const USER_CACHE_PREFIX = 'auth:user:';

const SAFE_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
} as const;

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface AuthResponse {
  user: SafeUser;
  token: string;
  refreshToken: string;
  expiresIn: string;
  refreshExpiresIn: string;
}

async function cacheSessionTokens(
  user: SafeUser,
  accessJti: string,
  refreshJti: string,
): Promise<void> {
  if (redis.status !== 'ready') {
    return;
  }

  const accessTtlSec = parseDurationSeconds(env.JWT_EXPIRES_IN, 86_400);
  const refreshTtlSec = parseDurationSeconds(env.JWT_REFRESH_EXPIRES_IN, 604_800);

  try {
    await redis
      .pipeline()
      .set(
        `${ACCESS_KEY_PREFIX}${accessJti}`,
        JSON.stringify({ userId: user.id, role: user.role }),
        'EX',
        accessTtlSec,
      )
      .set(
        `${REFRESH_KEY_PREFIX}${refreshJti}`,
        JSON.stringify({ userId: user.id, role: user.role, accessJti }),
        'EX',
        refreshTtlSec,
      )
      .set(`${USER_CACHE_PREFIX}${user.id}`, JSON.stringify(user), 'EX', accessTtlSec)
      .exec();
  } catch {
    // Non-fatal if Redis cache write fails transiently
  }
}

async function issueAuthSession(user: SafeUser): Promise<AuthResponse> {
  const accessJti = randomUUID();
  const refreshJti = randomUUID();

  const token = signAuthToken({ sub: user.id, role: user.role, jti: accessJti });
  const refreshToken = signRefreshToken({ sub: user.id, role: user.role, jti: refreshJti });

  await cacheSessionTokens(user, accessJti, refreshJti);

  return {
    user,
    token,
    refreshToken,
    expiresIn: env.JWT_EXPIRES_IN,
    refreshExpiresIn: env.JWT_REFRESH_EXPIRES_IN,
  };
}

const DEFAULT_RESTAURANT_LAT = 25.2138;
const DEFAULT_RESTAURANT_LNG = 75.8648;
const DEFAULT_RIDER_CAPACITY = 2;

/**
 * Register a self-service CUSTOMER, RESTAURANT, or RIDER account (never ADMIN)
 * and return safe user fields with cached access & refresh JWTs.
 */
export async function registerUser(input: RegisterInput): Promise<AuthResponse> {
  if (input.role !== Role.CUSTOMER && input.role !== Role.RESTAURANT && input.role !== Role.RIDER) {
    throw new AppError(403, 'FORBIDDEN_ROLE', 'Self-registration is not allowed for this role');
  }

  const existing = await prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });

  if (existing) {
    throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);

  const user = await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        name: input.name,
        email: input.email,
        password: passwordHash,
        role: input.role,
      },
      select: SAFE_USER_SELECT,
    });

    if (input.role === Role.RESTAURANT) {
      await tx.restaurant.create({
        data: {
          userId: createdUser.id,
          name: input.restaurantName ?? `${input.name}'s Kitchen`,
          latitude: input.latitude ?? DEFAULT_RESTAURANT_LAT,
          longitude: input.longitude ?? DEFAULT_RESTAURANT_LNG,
        },
      });
    } else if (input.role === Role.RIDER) {
      await tx.rider.create({
        data: {
          userId: createdUser.id,
          capacity: input.capacity ?? DEFAULT_RIDER_CAPACITY,
          activeOrders: 0,
          isOnline: false,
        },
      });
    }

    return createdUser;
  });

  return issueAuthSession(user);
}

/** Authenticate an existing user by email and password, returning cached access & refresh JWTs. */
export async function loginUser(input: LoginInput): Promise<AuthResponse> {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    select: {
      ...SAFE_USER_SELECT,
      password: true,
    },
  });

  if (!user) {
    await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const isPasswordValid = await bcrypt.compare(input.password, user.password);
  if (!isPasswordValid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const safeUser: SafeUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };

  return issueAuthSession(safeUser);
}

/** Rotate a valid 7-day refresh token and issue a fresh 1-day access token + 7-day refresh token. */
export async function refreshAuthSession(refreshToken: string): Promise<AuthResponse> {
  const payload = verifyRefreshToken(refreshToken);

  if (redis.status === 'ready') {
    const cachedRaw = await redis.get(`${REFRESH_KEY_PREFIX}${payload.jti}`);
    if (!cachedRaw) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh session expired or revoked');
    }

    let cached: { userId?: string } | null = null;
    try {
      cached = JSON.parse(cachedRaw) as { userId?: string };
    } catch {
      cached = null;
    }

    if (!cached || cached.userId !== payload.sub) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh session');
    }

    await redis.del(`${REFRESH_KEY_PREFIX}${payload.jti}`);
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }

  return issueAuthSession(user);
}

/** Fetch the currently authenticated user's safe profile by ID (using Redis cache when warm). */
export async function getCurrentUser(userId: string): Promise<SafeUser> {
  if (redis.status === 'ready') {
    try {
      const cachedRaw = await redis.get(`${USER_CACHE_PREFIX}${userId}`);
      if (cachedRaw) {
        return JSON.parse(cachedRaw) as SafeUser;
      }
    } catch {
      // Fallback to PostgreSQL
    }
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }

  if (redis.status === 'ready') {
    const ttl = parseDurationSeconds(env.JWT_EXPIRES_IN, 86_400);
    await redis.set(`${USER_CACHE_PREFIX}${userId}`, JSON.stringify(user), 'EX', ttl).catch(() => undefined);
  }

  return user;
}

/**
 * Revoke cached access/refresh tokens in Redis when available and acknowledge client logout.
 */
export async function logoutUser(tokens?: {
  accessToken?: string;
  refreshToken?: string;
}): Promise<{ message: string }> {
  if (redis.status === 'ready') {
    const accessTtlFallback = parseDurationSeconds(env.JWT_EXPIRES_IN, 86_400);
    const pipeline = redis.pipeline();

    if (tokens?.accessToken) {
      const meta = decodeTokenMetadata(tokens.accessToken);
      if (meta?.jti) {
        const remainingSec = meta.exp
          ? Math.max(1, meta.exp - Math.floor(Date.now() / 1000))
          : accessTtlFallback;
        pipeline.del(`${ACCESS_KEY_PREFIX}${meta.jti}`);
        pipeline.set(`${REVOKED_KEY_PREFIX}${meta.jti}`, '1', 'EX', remainingSec);
      }
    }

    if (tokens?.refreshToken) {
      try {
        const refreshPayload = verifyRefreshToken(tokens.refreshToken);
        const cachedRaw = await redis.get(`${REFRESH_KEY_PREFIX}${refreshPayload.jti}`);
        pipeline.del(`${REFRESH_KEY_PREFIX}${refreshPayload.jti}`);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as { accessJti?: string };
          if (parsed.accessJti) {
            pipeline.del(`${ACCESS_KEY_PREFIX}${parsed.accessJti}`);
            pipeline.set(`${REVOKED_KEY_PREFIX}${parsed.accessJti}`, '1', 'EX', accessTtlFallback);
          }
        }
      } catch {
        // Ignore invalid/expired refresh token on logout
      }
    }

    await pipeline.exec().catch(() => undefined);
  }

  return {
    message:
      'Logged out. Cached session revoked in Redis; remove tokens on the client for stateless JWT clients.',
  };
}
