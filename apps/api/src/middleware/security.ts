import type { NextFunction, Request, Response } from 'express';
import { getPrisma } from '@bd/db';
import { hasPermission, isRole, permissionsForRole, type Permission, type Role } from '@bd/shared';
import { config } from '../config.js';
import { AppError } from '../errors.js';
import { sha256, safeEqual } from '../lib/tokens.js';
import type { Actor, AuthContext } from '../types.js';

interface SessionRow {
  session_id: string;
  user_id: string;
  business_id: string | null;
  csrf_token: string;
  expires_at: Date;
  name: string;
  preferred_locale: string;
  phone: string;
  role: string | null;
  membership_active: boolean | null;
}

export async function attachAuth(req: Request): Promise<void> {
  const token = req.cookies?.[config.sessionCookie];
  if (typeof token !== 'string' || token.length < 20) return;

  const rows = await getPrisma().$queryRaw<SessionRow[]>`
    SELECT * FROM app_private.get_session(${sha256(token)})
  `;
  const row = rows[0];
  if (!row) return;

  const locale = row.preferred_locale === 'en' ? 'en' : 'bn';
  const role = row.role && isRole(row.role) ? row.role : null;
  const auth: AuthContext = {
    sessionId: row.session_id,
    userId: row.user_id,
    businessId: row.business_id,
    role,
    membershipActive: row.membership_active,
    csrfToken: row.csrf_token,
    name: row.name,
    phone: row.phone,
    preferredLocale: locale,
    token,
  };
  req.auth = auth;
}

/**
 * Cookie sessions need a second secret, otherwise another website could
 * submit a form to this API while the browser attaches the cookie.
 * The browser script reads the token from GET /api/auth/csrf (or from login)
 * and sends it back in the x-csrf-token header.
 */
export function csrfProtection(req: Request, _res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const header = req.get('x-csrf-token') ?? '';
  if (req.auth) {
    if (!header || !safeEqual(header, req.auth.csrfToken)) {
      next(new AppError(403, 'CSRF', 'Security check failed. Refresh the page and try again.'));
      return;
    }
    next();
    return;
  }

  const anon = req.cookies?.[config.anonCsrfCookie];
  if (typeof anon !== 'string' || !header || !safeEqual(header, anon)) {
    next(new AppError(403, 'CSRF', 'Security check failed. Refresh the page and try again.'));
    return;
  }
  next();
}

function shopMembershipIsOff(auth: AuthContext): boolean {
  // The session is aimed at a shop this person cannot use right now.
  return auth.businessId !== null && auth.membershipActive !== true;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth || shopMembershipIsOff(req.auth)) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Please sign in.'));
    return;
  }
  next();
}

export function requireBusiness(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth || shopMembershipIsOff(req.auth)) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Please sign in.'));
    return;
  }
  if (!req.auth.businessId || !req.auth.role) {
    next(new AppError(409, 'NO_BUSINESS', 'Choose a shop to continue.'));
    return;
  }
  req.permissions = permissionsForRole(req.auth.role);
  next();
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const role = req.auth?.role;
    if (!role || !hasPermission(role, permission)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to do that.'));
      return;
    }
    next();
  };
}

export function actorFrom(req: Request): Actor {
  const auth = req.auth;
  if (!auth?.businessId || !auth.role) {
    throw new AppError(409, 'NO_BUSINESS', 'Choose a shop to continue.');
  }
  return {
    userId: auth.userId,
    businessId: auth.businessId,
    role: auth.role,
    ip: req.ip ? req.ip.slice(0, 80) : null,
  };
}

export function roleOf(value: string | null): Role | null {
  return value && isRole(value) ? value : null;
}
