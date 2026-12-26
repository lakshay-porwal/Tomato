import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { authRateLimiter, loginRateLimiter } from '../../middleware/rateLimit';
import { login, logout, me, register } from './auth.controller';

export const authRouter = Router();

authRouter.post('/register', authRateLimiter, register);
authRouter.post('/login', authRateLimiter, loginRateLimiter, login);
authRouter.get('/me', authRateLimiter, authenticate, me);
authRouter.post('/logout', authRateLimiter, logout);
