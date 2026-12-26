import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/error';
import {
  createOrderSchema,
  orderIdParamSchema,
  updateOrderStatusSchema,
} from './orders.schema';
import { streamOrdersLiveSync } from './live-sync.service';
import * as ordersService from './orders.service';
import { streamOrderTracking } from './tracking.service';

export async function listOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const orders = await ordersService.listOrdersForUser(req.user);
    res.status(200).json({ orders });
  } catch (error) {
    next(error);
  }
}

export async function streamOrdersSync(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    await streamOrdersLiveSync(req.user, req, res);
  } catch (error) {
    next(error);
  }
}

export async function createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey || idempotencyKey.length > 255) {
      throw new AppError(
        400,
        'MISSING_IDEMPOTENCY_KEY',
        'Idempotency-Key header is required and must be 1-255 characters',
      );
    }

    const input = createOrderSchema.parse(req.body);
    const { order, isReplay } = await ordersService.createOrder(
      req.user.id,
      idempotencyKey,
      input,
    );
    res.status(isReplay ? 200 : 201).json({ order });
  } catch (error) {
    next(error);
  }
}

export async function getOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const order = await ordersService.getOrderById(id, req.user);
    res.status(200).json({ order });
  } catch (error) {
    next(error);
  }
}

export async function updateOrderStatus(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const { status } = updateOrderStatusSchema.parse(req.body);
    const order = await ordersService.transitionOrderStatus(id, status, req.user);
    res.status(200).json({ order });
  } catch (error) {
    next(error);
  }
}

export async function trackOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { id } = orderIdParamSchema.parse(req.params);
    await streamOrderTracking(id, req.user, req, res);
  } catch (error) {
    next(error);
  }
}
