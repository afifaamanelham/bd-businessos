import type { NextFunction, Request, Response } from 'express';
import type { ZodType } from 'zod';
import { renderHostsThisProcess, trustedClientAddress } from './client-address.js';
import { AppError } from './errors.js';

export function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next(
        new AppError(
          400,
          'VALIDATION',
          'Please check the form and try again.',
          parsed.error.flatten(),
        ),
      );
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function clientIp(req: Request): string | null {
  return trustedClientAddress({
    render: renderHostsThisProcess(),
    cfConnectingIp: req.get('cf-connecting-ip'),
    trueClientIp: req.get('true-client-ip'),
    socketIp: req.ip,
  });
}
