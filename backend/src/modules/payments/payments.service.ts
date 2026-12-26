import crypto from 'node:crypto';
import { OrderStatus, PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { prisma } from '../../config/db';
import { env } from '../../config/env';
import { AppError } from '../../middleware/error';
import { publishLiveOrderSyncByOrderId } from '../orders/live-sync.service';
import type { PaymentWebhookEvent } from './payments.schema';

const MAX_PAST_DRIFT_SECONDS = 300; // 5 minutes
const MAX_FUTURE_DRIFT_SECONDS = 60; // 1 minute

export interface WebhookProcessingResult {
  received: true;
  duplicate?: boolean;
  alreadyProcessed?: boolean;
  orderId: string;
  paymentStatus: PaymentStatus;
}

/**
 * Verify `X-Signature: t=<unix_seconds>,v1=<hex_hmac_sha256>` against exact raw request bytes.
 */
export function verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): void {
  if (!signatureHeader) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Missing X-Signature header');
  }

  let timestampStr: string | undefined;
  let v1Hex: string | undefined;

  for (const part of signatureHeader.split(',')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();

    if (key === 't') {
      if (timestampStr !== undefined) {
        throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid X-Signature header');
      }
      timestampStr = value;
    } else if (key === 'v1') {
      if (v1Hex !== undefined) {
        throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid X-Signature header');
      }
      v1Hex = value;
    }
  }

  if (!timestampStr || !/^\d+$/.test(timestampStr) || !v1Hex || !/^[0-9a-fA-F]{64}$/.test(v1Hex)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Malformed X-Signature header');
  }

  const timestamp = Number(timestampStr);
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (nowSeconds - timestamp > MAX_PAST_DRIFT_SECONDS) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook timestamp is expired');
  }

  if (timestamp - nowSeconds > MAX_FUTURE_DRIFT_SECONDS) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook timestamp is too far in the future');
  }

  const signedPayload = Buffer.concat([Buffer.from(`${timestampStr}.`, 'utf8'), rawBody]);
  const expectedSignature = crypto
    .createHmac('sha256', env.WEBHOOK_SECRET)
    .update(signedPayload)
    .digest();
  const providedSignature = Buffer.from(v1Hex, 'hex');

  if (
    expectedSignature.length !== providedSignature.length ||
    !crypto.timingSafeEqual(expectedSignature, providedSignature)
  ) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
  }
}

/**
 * Process a verified `payment.succeeded` webhook event idempotently in a single transaction.
 */
export async function processPaymentSucceeded(
  event: PaymentWebhookEvent,
): Promise<WebhookProcessingResult> {
  const { id: eventId, type: eventType, data } = event;

  const existingEvent = await prisma.paymentEvent.findUnique({
    where: { eventId },
    select: { id: true },
  });

  if (existingEvent) {
    return {
      received: true,
      duplicate: true,
      orderId: data.order_id,
      paymentStatus: PaymentStatus.SUCCEEDED,
    };
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const lockedOrder = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Order" WHERE id = ${data.order_id}::uuid FOR UPDATE
      `;

      if (lockedOrder.length === 0) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }

      const duplicateInsideTx = await tx.paymentEvent.findUnique({
        where: { eventId },
        select: { id: true },
      });

      if (duplicateInsideTx) {
        return {
          received: true as const,
          duplicate: true,
          orderId: data.order_id,
          paymentStatus: PaymentStatus.SUCCEEDED,
        };
      }

      const order = await tx.order.findUniqueOrThrow({
        where: { id: data.order_id },
        include: { payment: true },
      });

      if (!order.payment) {
        throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found for order');
      }

      if (!data.amount.equals(order.total)) {
        throw new AppError(400, 'AMOUNT_MISMATCH', 'Payment amount does not match order total');
      }

      if (
        order.payment.status === PaymentStatus.SUCCEEDED ||
        order.paymentStatus === PaymentStatus.SUCCEEDED
      ) {
        return {
          received: true as const,
          alreadyProcessed: true,
          orderId: order.id,
          paymentStatus: PaymentStatus.SUCCEEDED,
        };
      }

      await tx.payment.update({
        where: { id: order.payment.id },
        data: { status: PaymentStatus.SUCCEEDED },
      });

      await tx.order.update({
        where: { id: order.id },
        data: { paymentStatus: PaymentStatus.SUCCEEDED },
      });

      await tx.paymentEvent.create({
        data: {
          eventId,
          eventType,
        },
      });

      return {
        received: true as const,
        orderId: order.id,
        paymentStatus: PaymentStatus.SUCCEEDED,
      };
    });

    if (!result.duplicate && !result.alreadyProcessed) {
      await publishLiveOrderSyncByOrderId(result.orderId, 'order:payment');
    }

    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = Array.isArray(error.meta?.target) ? error.meta.target : [];
      if (target.includes('eventId')) {
        return {
          received: true,
          duplicate: true,
          orderId: data.order_id,
          paymentStatus: PaymentStatus.SUCCEEDED,
        };
      }
    }
    throw error;
  }
}

export interface UpiConfirmResult {
  paid: true;
  alreadyPaid?: boolean;
  orderId: string;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  upiId?: string;
}

/**
 * Development-only mock UPI payment confirmation.
 * Disabled in production/non-mock mode so payments can only succeed via verified webhooks.
 */
export async function confirmUpiOrderPayment(
  orderId: string,
  customerUserId: string,
  upiId?: string,
): Promise<UpiConfirmResult> {
  if (env.NODE_ENV !== 'development' || !env.ENABLE_MOCK_PAYMENTS) {
    throw new AppError(
      403,
      'MOCK_PAYMENT_DISABLED',
      'Direct UPI confirmation is a development-only mock flow and is disabled.',
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    const lockedOrder = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Order" WHERE id = ${orderId}::uuid FOR UPDATE
    `;

    if (lockedOrder.length === 0) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payment: true },
    });

    if (order.customerId !== customerUserId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only pay for your own orders');
    }

    if (order.status === OrderStatus.CANCELLED) {
      throw new AppError(409, 'ORDER_CANCELLED', 'Cannot pay for a cancelled order');
    }

    if (!order.payment) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found for order');
    }

    if (
      order.paymentStatus === PaymentStatus.SUCCEEDED ||
      order.payment.status === PaymentStatus.SUCCEEDED
    ) {
      return {
        paid: true as const,
        alreadyPaid: true,
        orderId: order.id,
        paymentMethod: order.paymentMethod,
        paymentStatus: PaymentStatus.SUCCEEDED,
        upiId,
      };
    }

    await tx.payment.update({
      where: { id: order.payment.id },
      data: { status: PaymentStatus.SUCCEEDED },
    });

    await tx.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: PaymentStatus.SUCCEEDED,
        paymentMethod: PaymentMethod.UPI,
      },
    });

    await tx.paymentEvent.upsert({
      where: { eventId: `mock_upi_${order.id}` },
      update: {},
      create: {
        eventId: `mock_upi_${order.id}`,
        eventType: 'payment.mock_upi.succeeded',
      },
    });

    return {
      paid: true as const,
      orderId: order.id,
      paymentMethod: PaymentMethod.UPI,
      paymentStatus: PaymentStatus.SUCCEEDED,
      upiId,
    };
  });

  if (!result.alreadyPaid) {
    await publishLiveOrderSyncByOrderId(result.orderId, 'order:payment');
  }

  return result;
}
