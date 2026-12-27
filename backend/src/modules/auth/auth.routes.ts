import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { authRateLimiter, loginRateLimiter } from '../../middleware/rateLimit';
import { login, logout, me, refresh, register } from './auth.controller';

export const authRouter = Router();

authRouter.post('/register', authRateLimiter, register);
authRouter.post('/login', authRateLimiter, loginRateLimiter, login);
authRouter.post('/refresh', authRateLimiter, refresh);
authRouter.get('/me', authRateLimiter, authenticate, me);
authRouter.post('/logout', authRateLimiter, logout);
