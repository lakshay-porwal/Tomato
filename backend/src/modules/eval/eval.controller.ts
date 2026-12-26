import { NextFunction, Request, Response } from 'express';
import { createEvalActorsSchema } from './eval.schema';
import { createEvalActors } from './eval.service';

export async function postEvalActors(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const input = createEvalActorsSchema.parse(req.body);
    const idempotencyKey = req.header('Idempotency-Key')?.trim() || undefined;
    const result = await createEvalActors(input, idempotencyKey);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}
