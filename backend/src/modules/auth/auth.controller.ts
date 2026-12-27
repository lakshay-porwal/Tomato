import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/error';
import { loginSchema, refreshTokenSchema, registerSchema } from './auth.schema';
import {
  getCurrentUser,
  loginUser,
  logoutUser,
  refreshAuthSession,
  registerUser,
} from './auth.service';

export async function register(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = registerSchema.parse(req.body);
    const result = await registerUser(input);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = loginSchema.parse(req.body);
    const result = await loginUser(input);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = refreshTokenSchema.parse(req.body);
    const result = await refreshAuthSession(input.refreshToken);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function me(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    const user = await getCurrentUser(req.user.id);
    res.status(200).json({ user });
  } catch (error) {
    next(error);
  }
}

export async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    const accessToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : undefined;
    const body = (req.body ?? {}) as { refresh_token?: string; refreshToken?: string };
    const refreshToken =
      typeof body.refresh_token === 'string'
        ? body.refresh_token.trim()
        : typeof body.refreshToken === 'string'
          ? body.refreshToken.trim()
          : undefined;

    const result = await logoutUser({ accessToken, refreshToken });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
