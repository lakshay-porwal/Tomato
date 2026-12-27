import crypto from 'node:crypto';
import { Role } from '@prisma/client';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env';
import { AppError } from '../middleware/error';

export interface JwtPayload {
  sub: string;
  role: Role;
  jti?: string;
}

export interface RefreshJwtPayload {
  sub: string;
  role: Role;
  jti: string;
}

const accessJwtPayloadSchema = z.object({
  sub: z.string().uuid(),
  role: z.nativeEnum(Role),
  jti: z.string().min(1).optional(),
  tokenType: z.enum(['access', 'refresh']).optional(),
});

const refreshJwtPayloadSchema = z.object({
  sub: z.string().uuid(),
  role: z.nativeEnum(Role),
  jti: z.string().min(1),
  tokenType: z.literal('refresh'),
});

function getRefreshSecret(): string {
  if (env.JWT_REFRESH_SECRET) {
    return env.JWT_REFRESH_SECRET;
  }
  return crypto.createHash('sha256').update(`${env.JWT_SECRET}:refresh`).digest('hex');
}

/** Parse JWT duration strings (e.g. `1d`, `7d`, `12h`, `60m`, `30s`, `86400`) to seconds. */
export function parseDurationSeconds(duration: string, fallbackSeconds: number): number {
  const trimmed = duration.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return parsed > 0 ? parsed : fallbackSeconds;
  }
  const match = /^(\d+)([smhdw])$/i.exec(trimmed);
  if (!match) {
    return fallbackSeconds;
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
    w: 604800,
  };
  return amount > 0 ? amount * (multipliers[unit] ?? 1) : fallbackSeconds;
}

/** Sign an authentication access JWT containing user ID (`sub`), `role`, and optional `jti`. */
export function signAuthToken(payload: JwtPayload): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };

  return jwt.sign(
    {
      sub: payload.sub,
      role: payload.role,
      ...(payload.jti ? { jti: payload.jti } : {}),
      tokenType: 'access',
    },
    env.JWT_SECRET,
    options,
  );
}

/** Sign a long-lived refresh JWT (`7d` default) containing `sub`, `role`, and unique `jti`. */
export function signRefreshToken(payload: RefreshJwtPayload): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: env.JWT_REFRESH_EXPIRES_IN as SignOptions['expiresIn'],
  };

  return jwt.sign(
    {
      sub: payload.sub,
      role: payload.role,
      jti: payload.jti,
      tokenType: 'refresh',
    },
    getRefreshSecret(),
    options,
  );
}

/** Verify access JWT signature, expiration, and payload claims. */
export function verifyAuthToken(token: string): JwtPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    });

    const parsed = accessJwtPayloadSchema.safeParse(decoded);
    if (!parsed.success || parsed.data.tokenType === 'refresh') {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token');
    }

    return {
      sub: parsed.data.sub,
      role: parsed.data.role,
      ...(parsed.data.jti ? { jti: parsed.data.jti } : {}),
    };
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

/** Verify refresh JWT signature, expiration, and payload claims. */
export function verifyRefreshToken(token: string): RefreshJwtPayload {
  try {
    const decoded = jwt.verify(token, getRefreshSecret(), {
      algorithms: ['HS256'],
    });

    const parsed = refreshJwtPayloadSchema.safeParse(decoded);
    if (!parsed.success) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token');
    }

    return {
      sub: parsed.data.sub,
      role: parsed.data.role,
      jti: parsed.data.jti,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token has expired');
    }
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token');
  }
}

/** Decode unverified access JWT `jti` and `exp` safely for logout revocation. */
export function decodeTokenMetadata(token: string): { jti?: string; exp?: number } | null {
  try {
    const decoded = jwt.decode(token);
    if (!decoded || typeof decoded !== 'object') {
      return null;
    }
    const obj = decoded as Record<string, unknown>;
    return {
      jti: typeof obj.jti === 'string' ? obj.jti : undefined,
      exp: typeof obj.exp === 'number' ? obj.exp : undefined,
    };
  } catch {
    return null;
  }
}
