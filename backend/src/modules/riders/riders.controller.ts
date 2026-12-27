import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/error';
import {
  riderIdParamSchema,
  riderOfferParamsSchema,
  updateRiderLocationSchema,
} from './riders.schema';
import {
  acceptRiderOffer,
  getPendingOffersForRider,
  getRiderProfileByUserId,
  listAllRidersForAdmin,
  listRecentDispatchOffersForAdmin,
  markRiderOffline,
  rejectRiderOffer,
  updateRiderLocation,
} from './riders.service';
import { getRiderEarningsForUser } from './riders.earnings.service';

export async function getAdminRiders(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const riders = await listAllRidersForAdmin();
    res.status(200).json({ riders });
  } catch (error) {
    next(error);
  }
}

export async function getAdminDispatchOffers(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const offers = await listRecentDispatchOffersForAdmin();
    res.status(200).json({ offers });
  } catch (error) {
    next(error);
  }
}

export async function getMyRiderProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rider = await getRiderProfileByUserId(req.user.id);
    res.status(200).json({ rider });
  } catch (error) {
    next(error);
  }
}

export async function postRiderLocation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id } = riderIdParamSchema.parse(req.params);
    const input = updateRiderLocationSchema.parse(req.body);
    const location = await updateRiderLocation(id, req.user, input);

    res.status(200).json({ location });
  } catch (error) {
    next(error);
  }
}

export async function getRiderOffers(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id } = riderIdParamSchema.parse(req.params);
    const offers = await getPendingOffersForRider(id, req.user);
    res.status(200).json({ offers });
  } catch (error) {
    next(error);
  }
}

export async function postAcceptRiderOffer(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id, offerId } = riderOfferParamsSchema.parse(req.params);
    const result = await acceptRiderOffer(id, offerId, req.user);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function postRejectRiderOffer(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id, offerId } = riderOfferParamsSchema.parse(req.params);
    const result = await rejectRiderOffer(id, offerId, req.user);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getMyRiderEarnings(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const earnings = await getRiderEarningsForUser(req.user.id);
    res.status(200).json({ earnings });
  } catch (error) {
    next(error);
  }
}

export async function postRiderOffline(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id } = riderIdParamSchema.parse(req.params);
    const result = await markRiderOffline(id, req.user);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
