import { z } from 'zod';

export const createEvalActorsSchema = z.object({
  riders: z.number().int().min(0, 'riders must be >= 0').max(500, 'riders must be <= 500'),
  restaurants: z
    .number()
    .int()
    .min(0, 'restaurants must be >= 0')
    .max(100, 'restaurants must be <= 100'),
  customers: z
    .number()
    .int()
    .min(0, 'customers must be >= 0')
    .max(500, 'customers must be <= 500'),
  near: z.object({
    lat: z.number().finite().min(-90, 'lat must be >= -90').max(90, 'lat must be <= 90'),
    lng: z.number().finite().min(-180, 'lng must be >= -180').max(180, 'lng must be <= 180'),
  }),
  rider_capacity: z
    .number()
    .int()
    .min(1, 'rider_capacity must be >= 1')
    .max(20, 'rider_capacity must be <= 20')
    .default(2),
});

export type CreateEvalActorsInput = z.infer<typeof createEvalActorsSchema>;
