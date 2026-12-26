import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/error';
import { askSupportSchema } from './support.schema';
import { askCustomerSupport } from './support.service';

export async function askSupport(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { order_id, question } = askSupportSchema.parse(req.body);
    const result = await askCustomerSupport(order_id, req.user.id, question);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
