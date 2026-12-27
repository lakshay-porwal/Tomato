import { z } from 'zod';

const emailSchema = z.string().trim().toLowerCase().email('Invalid email address');

export const PUBLIC_REGISTER_ROLES = ['CUSTOMER', 'RESTAURANT', 'RIDER'] as const;

export const registerSchema = z
  .object({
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
    role: z
      .enum(PUBLIC_REGISTER_ROLES, {
        errorMap: () => ({ message: 'Role must be CUSTOMER, RESTAURANT, or RIDER' }),
      })
      .optional()
      .default('CUSTOMER'),
    restaurantName: z.string().trim().min(2, 'Restaurant name must be at least 2 characters').max(120).optional(),
    restaurant_name: z.string().trim().min(2, 'Restaurant name must be at least 2 characters').max(120).optional(),
    latitude: z.coerce.number().min(-90, 'Invalid latitude').max(90, 'Invalid latitude').optional(),
    longitude: z.coerce.number().min(-180, 'Invalid longitude').max(180, 'Invalid longitude').optional(),
    capacity: z.coerce.number().int().min(1, 'Capacity must be at least 1').max(10, 'Capacity cannot exceed 10').optional(),
  })
  .transform((data) => ({
    name: data.name,
    email: data.email,
    password: data.password,
    role: data.role,
    restaurantName: data.restaurantName ?? data.restaurant_name,
    latitude: data.latitude,
    longitude: data.longitude,
    capacity: data.capacity,
  }));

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
