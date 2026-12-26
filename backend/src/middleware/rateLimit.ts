import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type Redis from 'ioredis';
import { env } from '../config/env';
import { redis as defaultRedis } from '../config/redis';
import { verifyAuthToken } from '../utils/jwt';
import { AppError } from './error';

export const RATE_LIMIT_KEY_PREFIX = 'ratelimit:';

/**
 * Atomic Redis sliding-window rate limiter Lua script.
 * Evicts timestamps outside `[now - windowMs, now]`, checks count against `limit`,
 * and records the request timestamp only when permitted.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

local windowStart = now - windowMs
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
local currentCount = redis.call('ZCARD', key)

if currentCount >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetMs = windowMs
  if #oldest >= 2 then
    resetMs = math.max(1, tonumber(oldest[2]) + windowMs - now)
  end
  return {0, currentCount, resetMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)
return {1, currentCount + 1, windowMs}
`;

export interface RateLimitPolicyConfig {
  windowMs: number;
  max: number;
  enabled?: boolean;
}

export interface CreateRateLimiterOptions {
  scope: string;
  getPolicy: () => RateLimitPolicyConfig;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
  message?: string;
  redisClient?: Redis;
}

export interface SlidingWindowEvaluation {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

/** Normalize client IP address from Express `req.ip` (respecting `trust proxy`). */
export function getClientIp(req: Request): string {
  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  return rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
}

/** Resolve rate-limit subject key as `user:<id>` for valid Bearer JWTs or `ip:<ip>` otherwise. */
export function getUserOrIpKey(req: Request): string {
  if (req.user?.id) {
    return `user:${req.user.id}`;
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) {
      try {
        const payload = verifyAuthToken(token);
        return `user:${payload.sub}`;
      } catch {
        // Invalid/expired tokens fall back cleanly to IP-based limiting
      }
    }
  }

  return `ip:${getClientIp(req)}`;
}

/** Build a login rate-limit key combining normalized client IP and normalized email identifier. */
export function getLoginAttemptKey(req: Request): string {
  const ip = getClientIp(req);
  const rawBody = req.body as { email?: unknown } | undefined;
  const email =
    typeof rawBody?.email === 'string' && rawBody.email.trim().length > 0
      ? rawBody.email.trim().toLowerCase()
      : 'unknown';
  return `ip:${ip}:email:${email}`;
}

/** Evaluate one atomic sliding-window hit against Redis. */
export async function checkSlidingWindowLimit(params: {
  redisClient: Redis;
  key: string;
  windowMs: number;
  max: number;
  nowMs?: number;
}): Promise<SlidingWindowEvaluation> {
  const { redisClient, key, windowMs, max, nowMs = Date.now() } = params;
  const member = `${nowMs}:${randomUUID()}`;

  const result = (await redisClient.eval(
    SLIDING_WINDOW_LUA,
    1,
    key,
    nowMs,
    windowMs,
    max,
    member,
  )) as [number, number, number];

  const allowed = Number(result[0]) === 1;
  const count = Number(result[1]);
  const resetMs = Math.max(1, Number(result[2]));
  const remaining = Math.max(0, max - count);
  const resetSeconds = Math.max(1, Math.ceil(resetMs / 1000));

  return {
    allowed,
    count,
    limit: max,
    remaining,
    resetSeconds,
  };
}

/**
 * Create a distributed, multi-instance Redis sliding-window Express rate limiter middleware.
 * Sets standard `RateLimit-*` headers and forwards HTTP 429 `RATE_LIMIT_EXCEEDED` via `AppError`.
 */
export function createRedisRateLimiter(options: CreateRateLimiterOptions): RequestHandler {
  const {
    scope,
    getPolicy,
    keyGenerator = (req) => `ip:${getClientIp(req)}`,
    skip,
    message = 'Too many requests. Please try again later.',
    redisClient = defaultRedis,
  } = options;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const policy = getPolicy();
    const isEnabled = policy.enabled ?? env.RATE_LIMIT_ENABLED;

    if (!isEnabled || (skip && skip(req))) {
      next();
      return;
    }

    const windowMs = Math.max(1000, policy.windowMs);
    const max = Math.max(1, policy.max);
    const subjectKey = keyGenerator(req);
    const redisKey = `${RATE_LIMIT_KEY_PREFIX}${scope}:${subjectKey}`;

    try {
      const evalResult = await checkSlidingWindowLimit({
        redisClient,
        key: redisKey,
        windowMs,
        max,
      });

      res.setHeader('RateLimit-Limit', String(evalResult.limit));
      res.setHeader('RateLimit-Remaining', String(evalResult.remaining));
      res.setHeader('RateLimit-Reset', String(evalResult.resetSeconds));

      if (!evalResult.allowed) {
        res.setHeader('Retry-After', String(evalResult.resetSeconds));
        next(new AppError(429, 'RATE_LIMIT_EXCEEDED', message));
        return;
      }

      next();
    } catch (error) {
      // Fail open on transient Redis outage so brief cache disruptions do not brick API traffic
      console.warn(
        `[RateLimit:${scope}] Redis unavailable, bypassing limit check:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
      next();
    }
  };
}

/** Global `/api` protection against general API abuse (exempts `/api/eval/*` and `/api/payments/webhook`). */
export const apiRateLimiter = createRedisRateLimiter({
  scope: 'api',
  getPolicy: () => ({
    windowMs: env.RATE_LIMIT_API_WINDOW_MS,
    max: env.RATE_LIMIT_API_MAX,
  }),
  keyGenerator: getUserOrIpKey,
  skip: (req) =>
    req.path.startsWith('/eval') || req.path.startsWith('/payments/webhook'),
  message: 'API rate limit exceeded. Please slow down and try again shortly.',
});

/** Authentication endpoint rate limiter (registration, profile, logout, overall auth IP volume). */
export const authRateLimiter = createRedisRateLimiter({
  scope: 'auth',
  getPolicy: () => ({
    windowMs: env.RATE_LIMIT_AUTH_WINDOW_MS,
    max: env.RATE_LIMIT_AUTH_MAX,
  }),
  keyGenerator: (req) => `ip:${getClientIp(req)}`,
  message: 'Too many authentication requests. Please try again later.',
});

/** Strict brute-force login limiter keyed by client IP + normalized email. */
export const loginRateLimiter = createRedisRateLimiter({
  scope: 'login',
  getPolicy: () => ({
    windowMs: env.RATE_LIMIT_LOGIN_WINDOW_MS,
    max: env.RATE_LIMIT_LOGIN_MAX,
  }),
  keyGenerator: getLoginAttemptKey,
  message: 'Too many login attempts for this account. Please try again later.',
});

/** Order creation limiter keyed per authenticated customer (or IP fallback). */
export const orderCreationRateLimiter = createRedisRateLimiter({
  scope: 'orders',
  getPolicy: () => ({
    windowMs: env.RATE_LIMIT_ORDER_WINDOW_MS,
    max: env.RATE_LIMIT_ORDER_MAX,
  }),
  keyGenerator: getUserOrIpKey,
  message: 'Too many orders created in a short period. Please try again shortly.',
});

/** Rider location ingestion limiter keyed per rider/user ID (or IP fallback). */
export const locationUpdateRateLimiter = createRedisRateLimiter({
  scope: 'location',
  getPolicy: () => ({
    windowMs: env.RATE_LIMIT_LOCATION_WINDOW_MS,
    max: env.RATE_LIMIT_LOCATION_MAX,
  }),
  keyGenerator: (req) => {
    const riderId = typeof req.params?.id === 'string' ? req.params.id : 'unknown';
    return `${getUserOrIpKey(req)}:rider:${riderId}`;
  },
  message: 'Location updates are being sent too frequently. Please wait before retrying.',
});

/** AI customer support limiter keyed per authenticated customer (or IP fallback). */
export const supportRateLimiter = createRedisRateLimiter({
  scope: 'support',
  getPolicy: () => ({
    windowMs: env.RATE_LIMIT_SUPPORT_WINDOW_MS,
    max: env.RATE_LIMIT_SUPPORT_MAX,
  }),
  keyGenerator: getUserOrIpKey,
  message: 'Too many AI support requests. Please wait a moment before asking again.',
});
