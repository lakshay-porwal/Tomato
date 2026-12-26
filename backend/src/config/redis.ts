import Redis from 'ioredis';
import { env } from './env';

export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 3,
});

redis.on('error', (err) => {
  console.error('Redis client error:', err);
});

/** Connect to Redis if not already connected and verify responsiveness using PING. */
export async function connectRedis(): Promise<string> {
  if (redis.status === 'wait' || redis.status === 'end') {
    await redis.connect();
  }
  const pong = await redis.ping();
  if (pong !== 'PONG') {
    throw new Error(`Unexpected Redis PING response: ${pong}`);
  }
  return pong;
}

/** Close the Redis connection cleanly. */
export async function disconnectRedis(): Promise<void> {
  if (redis.status === 'end' || redis.status === 'wait') {
    return;
  }
  await redis.quit();
}
