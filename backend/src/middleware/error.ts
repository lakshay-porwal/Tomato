import { Prisma } from '@prisma/client';
import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

/** Application error carrying HTTP status code and machine-readable error code. */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sendError(res: Response, statusCode: number, code: string, message: string): void {
  res.status(statusCode).json({
    error: {
      code,
      message,
    },
  });
}

/** Global Express error handler producing `{ error: { code, message } }` responses. */
export function errorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.code, err.message);
    return;
  }

  if (err instanceof ZodError) {
    const message = err.issues.map((issue) => issue.message).join('; ') || 'Validation failed';
    sendError(res, 400, 'VALIDATION_ERROR', message);
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target) ? err.meta.target : [];
      const isEmailConflict = target.includes('email');
      sendError(
        res,
        409,
        isEmailConflict ? 'EMAIL_ALREADY_EXISTS' : 'CONFLICT',
        isEmailConflict ? 'An account with this email already exists' : 'Resource already exists',
      );
      return;
    }

    if (err.code === 'P2025') {
      sendError(res, 404, 'NOT_FOUND', 'Requested resource was not found');
      return;
    }

    if (err.code === 'P2003') {
      sendError(res, 400, 'BAD_REQUEST', 'Invalid resource reference');
      return;
    }

    if (err.code === 'P1001' || err.code === 'P1002' || err.code === 'P1017') {
      sendError(res, 503, 'DATABASE_UNAVAILABLE', 'Database service is temporarily unavailable');
      return;
    }
  }

  if (err instanceof Prisma.PrismaClientInitializationError) {
    sendError(res, 503, 'DATABASE_UNAVAILABLE', 'Database service is temporarily unavailable');
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    sendError(res, 400, 'INVALID_JSON', 'Invalid JSON request body');
    return;
  }

  console.error('Unhandled error:', err instanceof Error ? err.message : 'Unknown error');
  sendError(res, 500, 'INTERNAL_SERVER_ERROR', 'Internal server error');
}
