import { Role } from '@prisma/client';
import express, { NextFunction, Request, Response, Router } from 'express';
import { env } from '../../config/env';
import { authenticate } from '../../middleware/auth';
import { AppError } from '../../middleware/error';
import { allow } from '../../middleware/roles';
import { handlePaymentWebhook, handleUpiPaymentConfirm } from './payments.controller';

export const paymentsRouter = Router();

paymentsRouter.post(
  '/webhook',
  express.raw({ type: '*/*' }),
  handlePaymentWebhook,
);

function requireDevMockPayments(_req: Request, _res: Response, next: NextFunction): void {
  if (env.NODE_ENV !== 'development' || !env.ENABLE_MOCK_PAYMENTS) {
    next(
      new AppError(
        403,
        'MOCK_PAYMENT_DISABLED',
        'Direct UPI confirmation is a development-only mock flow and is disabled. Use the signed payment webhook instead.',
      ),
    );
    return;
  }
  next();
}

paymentsRouter.post(
  '/upi/confirm',
  requireDevMockPayments,
  express.json(),
  authenticate,
  allow(Role.CUSTOMER),
  handleUpiPaymentConfirm,
);
