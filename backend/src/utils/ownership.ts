import { Role } from '@prisma/client';
import { AppError } from '../middleware/error';
import type { AuthenticatedUser } from '../types/express';

interface OwnershipOptions {
  allowAdmin?: boolean;
  message?: string;
}

/** Assert that the authenticated user owns the target resource (optionally allowing ADMIN). */
export function assertOwnership(
  ownerUserId: string,
  user: AuthenticatedUser,
  options: OwnershipOptions = {},
): void {
  const { allowAdmin = false, message = 'You do not have permission to access this resource' } =
    options;

  if (allowAdmin && user.role === Role.ADMIN) {
    return;
  }

  if (ownerUserId !== user.id) {
    throw new AppError(403, 'FORBIDDEN', message);
  }
}

export interface OrderAccessTarget {
  customerId: string;
  restaurant?: { userId: string } | null;
  rider?: { userId: string } | null;
}

/** Verify role-appropriate ownership for an order resource. */
export function assertOrderOwnership(order: OrderAccessTarget, user: AuthenticatedUser): void {
  if (user.role === Role.ADMIN) {
    return;
  }

  if (user.role === Role.CUSTOMER && order.customerId === user.id) {
    return;
  }

  if (user.role === Role.RESTAURANT && order.restaurant?.userId === user.id) {
    return;
  }

  if (user.role === Role.RIDER && order.rider?.userId === user.id) {
    return;
  }

  throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this order');
}

export interface RiderOfferAccessTarget {
  rider: { userId: string };
}

/** Verify that a dispatch offer belongs to the authenticated rider (or ADMIN). */
export function assertDispatchOfferOwnership(
  offer: RiderOfferAccessTarget,
  user: AuthenticatedUser,
): void {
  if (user.role === Role.ADMIN) {
    return;
  }

  if (user.role === Role.RIDER && offer.rider.userId === user.id) {
    return;
  }

  throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this dispatch offer');
}
