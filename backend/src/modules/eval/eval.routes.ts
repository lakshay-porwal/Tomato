import { NextFunction, Request, Response, Router } from 'express';
import { env } from '../../config/env';
import { AppError } from '../../middleware/error';
import { postEvalActors } from './eval.controller';

export const evalRouter = Router();

evalRouter.use((_req: Request, _res: Response, next: NextFunction) => {
  if (!env.ENABLE_EVAL_ENDPOINTS) {
    next(new AppError(404, 'NOT_FOUND', 'Route not found'));
    return;
  }
  next();
});

evalRouter.post('/actors', postEvalActors);
