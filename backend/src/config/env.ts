import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().trim().url().optional());
const optionalAiProvider = z.preprocess(emptyToUndefined, z.enum(['groq', 'openai']).optional());

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    JWT_SECRET: z.string().min(1, 'JWT_SECRET is required'),
    JWT_EXPIRES_IN: z.string().min(1, 'JWT_EXPIRES_IN is required').default('1d'),
    JWT_REFRESH_SECRET: optionalString,
    JWT_REFRESH_EXPIRES_IN: z.string().min(1, 'JWT_REFRESH_EXPIRES_IN is required').default('7d'),
    ENABLE_EVAL_ENDPOINTS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((val) => val === 'true'),
    ENABLE_MOCK_PAYMENTS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((val) => val === 'true'),
    WEBHOOK_SECRET: z.string().min(1, 'WEBHOOK_SECRET is required'),
    CORS_ORIGIN: optionalString,
    AI_API_KEY: optionalString,
    GROQ_API_KEY: optionalString,
    OPENAI_API_KEY: optionalString,
    AI_PROVIDER: optionalAiProvider,
    AI_MODEL: optionalString,
    AI_BASE_URL: optionalUrl,
    RATE_LIMIT_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((val) => val === 'true'),
    RATE_LIMIT_API_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_API_MAX: z.coerce.number().int().positive().default(600),
    RATE_LIMIT_AUTH_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_LOGIN_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
    RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().positive().default(5),
    RATE_LIMIT_ORDER_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_ORDER_MAX: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_LOCATION_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_LOCATION_MAX: z.coerce.number().int().positive().default(60),
    RATE_LIMIT_SUPPORT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_SUPPORT_MAX: z.coerce.number().int().positive().default(10),
    DISPATCH_RADIUS_KM: z.coerce.number().positive().max(100).default(10),
    DISPATCH_OFFER_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    DISPATCH_UNAVAILABLE_COOLDOWN_MS: z.coerce.number().int().positive().default(120_000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (
        data.JWT_SECRET.length < 32 ||
        data.JWT_SECRET.startsWith('replace_with_') ||
        data.JWT_SECRET.startsWith('change_this_')
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message: 'In production, JWT_SECRET must be a strong non-placeholder secret of at least 32 characters',
        });
      }
      if (data.WEBHOOK_SECRET.startsWith('replace_with_')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WEBHOOK_SECRET'],
          message: 'In production, WEBHOOK_SECRET must not be a placeholder value',
        });
      }
      if (data.ENABLE_MOCK_PAYMENTS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ENABLE_MOCK_PAYMENTS'],
          message: 'ENABLE_MOCK_PAYMENTS cannot be enabled in production',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

export function getAllowedCorsOrigins(): string[] | boolean {
  if (env.CORS_ORIGIN) {
    return env.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
  return env.NODE_ENV === 'production' ? false : true;
}
