import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/error';
import { confirmUpiPaymentSchema, paymentWebhookSchema } from './payments.schema';
import {
  confirmUpiOrderPayment,
  processPaymentSucceeded,
  verifyWebhookSignature,
} from './payments.service';

export async function handlePaymentWebhook(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!Buffer.isBuffer(req.body)) {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Expected raw webhook request body');
    }

    verifyWebhookSignature(req.body, req.header('X-Signature'));

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(req.body.toString('utf8'));
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Invalid JSON webhook payload');
    }

    const event = paymentWebhookSchema.parse(parsedJson);
    const result = await processPaymentSucceeded(event);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function handleUpiPaymentConfirm(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const input = confirmUpiPaymentSchema.parse(req.body);
    const result = await confirmUpiOrderPayment(input.order_id, req.user.id, input.upi_id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
