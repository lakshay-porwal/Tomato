import { Role } from '@prisma/client';
import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { orderCreationRateLimiter } from '../../middleware/rateLimit';
import { allow } from '../../middleware/roles';
import {
  createOrder,
  getOrder,
  getOrderMessages,
  listOrders,
  postOrderMessage,
  streamOrdersSync,
  trackOrder,
  updateOrderStatus,
} from './orders.controller';

export const ordersRouter = Router();

ordersRouter.get(
  '/',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  listOrders,
);
ordersRouter.get(
  '/stream',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  streamOrdersSync,
);
ordersRouter.post('/', authenticate, allow(Role.CUSTOMER), orderCreationRateLimiter, createOrder);
ordersRouter.get(
  '/:id',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  getOrder,
);
ordersRouter.patch(
  '/:id/status',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  updateOrderStatus,
);
ordersRouter.post(
  '/:id/status',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  updateOrderStatus,
);
ordersRouter.get('/:id/track', authenticate, allow(Role.CUSTOMER), trackOrder);
ordersRouter.get(
  '/:id/messages',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  getOrderMessages,
);
ordersRouter.post(
  '/:id/messages',
  authenticate,
  allow(Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN),
  postOrderMessage,
);
