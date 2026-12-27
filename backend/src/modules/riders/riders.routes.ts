import { Role } from '@prisma/client';
import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { locationUpdateRateLimiter } from '../../middleware/rateLimit';
import { allow } from '../../middleware/roles';
import {
  getAdminDispatchOffers,
  getAdminRiders,
  getMyRiderEarnings,
  getMyRiderProfile,
  getRiderOffers,
  postAcceptRiderOffer,
  postRejectRiderOffer,
  postRiderLocation,
  postRiderOffline,
} from './riders.controller';

export const ridersRouter = Router();

ridersRouter.get('/', authenticate, allow(Role.ADMIN), getAdminRiders);
ridersRouter.get('/dispatch/offers', authenticate, allow(Role.ADMIN), getAdminDispatchOffers);
ridersRouter.get('/me', authenticate, allow(Role.RIDER), getMyRiderProfile);
ridersRouter.get('/me/earnings', authenticate, allow(Role.RIDER), getMyRiderEarnings);

ridersRouter.post(
  '/:id/location',
  authenticate,
  allow(Role.RIDER),
  locationUpdateRateLimiter,
  postRiderLocation,
);
ridersRouter.post('/:id/offline', authenticate, allow(Role.RIDER), postRiderOffline);
ridersRouter.get('/:id/offers', authenticate, allow(Role.RIDER), getRiderOffers);
ridersRouter.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  allow(Role.RIDER),
  postAcceptRiderOffer,
);
ridersRouter.post(
  '/:id/offers/:offerId/reject',
  authenticate,
  allow(Role.RIDER),
  postRejectRiderOffer,
);
