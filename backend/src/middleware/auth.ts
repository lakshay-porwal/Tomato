import { NextFunction, Request, Response } from 'express';
import { redis } from '../config/redis';
import { verifyAuthToken } from '../utils/jwt';
import { AppError } from './error';

/** Extract and verify Bearer JWT, checking Redis revocation cache when available. */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next(new AppError(401, 'UNAUTHORIZED', 'Missing or invalid authorization header'));
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    next(new AppError(401, 'UNAUTHORIZED', 'Missing authentication token'));
    return;
  }

  try {
    const payload = verifyAuthToken(token);

    if (payload.jti && redis.status === 'ready') {
      try {
        const isRevoked = await redis.get(`auth:revoked:${payload.jti}`);
        if (isRevoked) {
          throw new AppError(401, 'TOKEN_REVOKED', 'Authentication token has been revoked');
        }
      } catch (redisErr) {
        if (redisErr instanceof AppError) {
          throw redisErr;
        }
        // Fail open if Redis is temporarily unavailable
      }
    }

    req.user = {
      id: payload.sub,
      role: payload.role,
    };
    next();
  } catch (error) {
    next(error);
  }
}
