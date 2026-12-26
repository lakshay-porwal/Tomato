import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { prisma } from './config/db';
import { getAllowedCorsOrigins } from './config/env';
import { redis } from './config/redis';
import { openApiSpec } from './docs/openapi';
import { AppError, errorMiddleware } from './middleware/error';
import { apiRateLimiter } from './middleware/rateLimit';
import { authRouter } from './modules/auth/auth.routes';
import { evalRouter } from './modules/eval/eval.routes';
import { ordersRouter } from './modules/orders/orders.routes';
import { paymentsRouter } from './modules/payments/payments.routes';
import { restaurantsRouter } from './modules/restaurants/restaurants.routes';
import { ridersRouter } from './modules/riders/riders.routes';
import { supportRouter } from './modules/support/support.routes';

export const app = express();

app.set('trust proxy', 1);
app.use(helmet());
app.use(
  cors({
    origin: getAllowedCorsOrigins(),
  }),
);

// Mount webhook before express.json() so express.raw() preserves exact raw HTTP bytes
app.use('/api/payments', paymentsRouter);

app.use(express.json());

app.get('/docs/openapi.json', (_req: Request, res: Response) => {
  res.status(200).json(openApiSpec);
});

app.use(
  '/docs',
  (_req: Request, res: Response, next: NextFunction) => {
    res.removeHeader('Content-Security-Policy');
    next();
  },
  swaggerUi.serve,
  swaggerUi.setup(openApiSpec),
);

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    service: 'tomato-live',
    status: 'healthy',
  });
});

app.get('/ready', async (_req: Request, res: Response) => {
  try {
    await Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping()]);
    res.status(200).json({
      success: true,
      service: 'tomato-live',
      status: 'ready',
      dependencies: {
        postgres: 'up',
        redis: 'up',
      },
    });
  } catch {
    res.status(503).json({
      success: false,
      service: 'tomato-live',
      status: 'degraded',
    });
  }
});

app.use('/api/eval', evalRouter);
app.use('/api', apiRateLimiter);
app.use('/api/auth', authRouter);
app.use('/api/restaurants', restaurantsRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/riders', ridersRouter);
app.use('/api/support', supportRouter);

app.use((_req: Request, _res: Response, next: NextFunction) => {
  next(new AppError(404, 'NOT_FOUND', 'Route not found'));
});

app.use(errorMiddleware);
