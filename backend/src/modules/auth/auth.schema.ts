import { z } from 'zod';

const emailSchema = z.string().trim().toLowerCase().email('Invalid email address');

export const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be between 2 and 100 characters')
    .max(100, 'Name must be between 2 and 100 characters'),
  email: emailSchema,
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .refine(
      (val) => Buffer.byteLength(val, 'utf8') <= 72,
      'Password must not exceed 72 UTF-8 bytes',
    ),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required'),
});

export const refreshTokenSchema = z
  .object({
    refresh_token: z.string().trim().min(1).optional(),
    refreshToken: z.string().trim().min(1).optional(),
  })
  .refine((data) => Boolean(data.refresh_token || data.refreshToken), {
    message: 'refresh_token is required',
  })
  .transform((data) => ({
    refreshToken: (data.refresh_token ?? data.refreshToken)!,
  }));

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshTokenInput = z.infer<typeof refreshTokenSchema>;
