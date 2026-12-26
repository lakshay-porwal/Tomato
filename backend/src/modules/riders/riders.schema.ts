import { z } from 'zod';

export const riderIdParamSchema = z.object({
  id: z.string().uuid('Invalid rider ID'),
});

export const riderOfferParamsSchema = z.object({
  id: z.string().uuid('Invalid rider ID'),
  offerId: z.string().uuid('Invalid offer ID'),
});

export const updateRiderLocationSchema = z.object({
  lat: z
    .number({ invalid_type_error: 'Latitude must be a number' })
    .finite('Latitude must be a finite number')
    .min(-90, 'Latitude must be between -90 and 90')
    .max(90, 'Latitude must be between -90 and 90'),
  lng: z
    .number({ invalid_type_error: 'Longitude must be a number' })
    .finite('Longitude must be a finite number')
    .min(-180, 'Longitude must be between -180 and 180')
    .max(180, 'Longitude must be between -180 and 180'),
});

export type UpdateRiderLocationInput = z.infer<typeof updateRiderLocationSchema>;
