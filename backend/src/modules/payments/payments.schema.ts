import { Prisma } from '@prisma/client';
import { z } from 'zod';

const decimalAmountSchema = z
  .union([z.number(), z.string()])
  .refine(
    (val) => {
      if (typeof val === 'number') {
        return Number.isFinite(val) && val > 0;
      }
      const trimmed = val.trim();
      if (!trimmed) {
        return false;
      }
      try {
        const dec = new Prisma.Decimal(trimmed);
        return dec.isFinite() && dec.gt(0);
      } catch {
        return false;
      }
    },
    { message: 'Amount must be a positive number' },
  )
  .transform((val) => new Prisma.Decimal(typeof val === 'number' ? val.toString() : val.trim()));

export const paymentWebhookSchema = z.object({
  id: z.string().trim().min(1, 'Event id is required').max(255, 'Event id is too long'),
  type: z.literal('payment.succeeded', {
    errorMap: () => ({ message: 'Unsupported or invalid webhook event type' }),
  }),
  data: z.object({
    order_id: z.string().uuid('Invalid order_id'),
    amount: decimalAmountSchema,
  }),
});

export type PaymentWebhookEvent = z.infer<typeof paymentWebhookSchema>;

export const confirmUpiPaymentSchema = z.object({
  order_id: z.string().uuid('Invalid order_id'),
  upi_id: z
    .string()
    .trim()
    .min(3, 'UPI ID is too short')
    .max(100, 'UPI ID is too long')
    .regex(/^[\w.\-]+@[\w.\-]+$/, 'Enter a valid UPI ID (e.g. name@upi)')
    .optional(),
});

export type ConfirmUpiPaymentInput = z.infer<typeof confirmUpiPaymentSchema>;
