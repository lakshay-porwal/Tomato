import { Role } from '@prisma/client';
import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { supportRateLimiter } from '../../middleware/rateLimit';
import { allow } from '../../middleware/roles';
import { askSupport } from './support.controller';

export const supportRouter = Router();

supportRouter.post('/ask', authenticate, allow(Role.CUSTOMER), supportRateLimiter, askSupport);
