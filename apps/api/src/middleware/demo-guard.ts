import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors.js';
import { DEMO_READONLY_CODE, DEMO_READONLY_MESSAGE, isDemoPhone } from '../demo.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A demo visitor may still sign in, sign out, register their own shop,
 * and switch between shops they already belong to. None of those change
 * shop records. Every other mutation is refused.
 */
const ALLOWED_DEMO_WRITES = new Set([
  'POST /api/auth/login',
  'POST /api/auth/register',
  'POST /api/auth/logout',
  'POST /api/auth/session/business',
]);

function pathOf(req: Request): string {
  const raw = req.originalUrl || req.url || '';
  const query = raw.indexOf('?');
  return query === -1 ? raw : raw.slice(0, query);
}

function recoveryTargetsDemo(req: Request): boolean {
  if (pathOf(req) !== '/api/auth/recover') return false;
  const phone = req.body?.phone;
  return typeof phone === 'string' && isDemoPhone(phone);
}

export function rejectDemoWrites(req: Request, _res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (SAFE_METHODS.has(method)) {
    next();
    return;
  }

  const signedInAsDemo = req.auth ? isDemoPhone(req.auth.phone) : false;
  if (!signedInAsDemo && !recoveryTargetsDemo(req)) {
    next();
    return;
  }

  if (ALLOWED_DEMO_WRITES.has(`${method} ${pathOf(req)}`)) {
    next();
    return;
  }

  next(new AppError(403, DEMO_READONLY_CODE, DEMO_READONLY_MESSAGE));
}
