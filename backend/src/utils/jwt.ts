import { Role } from '@prisma/client';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env';
import { AppError } from '../middleware/error';

export interface JwtPayload {
  sub: string;
  role: Role;
}

const jwtPayloadSchema = z.object({
  sub: z.string().uuid(),
  role: z.nativeEnum(Role),
});

/** Sign a stateless authentication JWT containing user ID (`sub`) and `role`. */
export function signAuthToken(payload: JwtPayload): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };

  return jwt.sign({ sub: payload.sub, role: payload.role }, env.JWT_SECRET, options);
}

/** Verify JWT signature, expiration, and payload claims. */
export function verifyAuthToken(token: string): JwtPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    });

    const parsed = jwtPayloadSchema.safeParse(decoded);
    if (!parsed.success) {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token');
    }

    return parsed.data;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'TOKEN_EXPIRED', 'Authentication token has expired');
    }
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token');
  }
}
