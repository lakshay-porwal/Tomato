import { z } from 'zod';

export const askSupportSchema = z.object({
  order_id: z.string().uuid('Invalid order_id'),
  question: z
    .string()
    .trim()
    .min(1, 'Question is required')
    .max(1000, 'Question must not exceed 1000 characters'),
});

export type AskSupportInput = z.infer<typeof askSupportSchema>;
