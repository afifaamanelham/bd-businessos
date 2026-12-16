import { Router } from 'express';
import { authQuery } from '@bd/db';
import {
  changePasswordSchema,
  loginSchema,
  recoverSchema,
  registerSchema,
  resetPasswordSchema,
  switchBusinessSchema,
  updateMeSchema,
  permissionsForRole,
} from '@bd/shared';
import { isDemoPhone, permissionsForDemo } from '../demo.js';
import { config, isTest } from '../config.js';
import { AppError } from '../errors.js';
import { asyncRoute, clientIp, validateBody } from '../http.js';
import { dbMessageIncludes } from '../lib/db-error.js';
import { requireAuth } from '../middleware/security.js';
import { randomToken } from '../lib/tokens.js';
import * as auth from '../services/auth.service.js';

const RATE_WINDOW_SECONDS = 15 * 60;

function attemptLimit(
  action: 'login' | 'register' | 'recover' | 'reset' | 'change-password',
  max: number,
) {
  return asyncRoute(async (req, _res, next) => {
    try {
      await authQuery(`SELECT app_private.enforce_rate_limit($1, $2, $3::bigint, $4::bigint)`, [
        clientIp(req) ?? 'unknown',
        action,
        max,
        RATE_WINDOW_SECONDS,
      ]);
    } catch (error) {
      if (dbMessageIncludes(error, 'rate_limited')) {
        throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait and try again.');
      }
      throw error;
    }
    next();
  });
}

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: config.sameSite,
    path: '/',
    maxAge,
  } as const;
}

function setSession(
  res: import('express').Response,
  token: string,
  maxAge = config.sessionTtlMs,
): void {
  res.cookie(config.sessionCookie, token, cookieOptions(maxAge));
}

function clearSession(res: import('express').Response): void {
  // Must match setSession. The browser matches a cookie by name, path, and flags.
  res.clearCookie(config.sessionCookie, {
    httpOnly: true,
    path: '/',
    sameSite: config.sameSite,
    secure: config.secureCookies,
  });
}

export function authRouter(loginRateMax = isTest ? 1000 : 20): Router {
  const router = Router();

  router.get(
    '/csrf',
    asyncRoute(async (req, res) => {
      if (req.auth) {
        res.json({ csrfToken: req.auth.csrfToken });
        return;
      }
      const csrfToken = randomToken();
      res.cookie(config.anonCsrfCookie, csrfToken, cookieOptions(60 * 60 * 1000));
      res.json({ csrfToken });
    }),
  );

  router.post(
    '/register',
    attemptLimit('register', loginRateMax),
    validateBody(registerSchema),
    asyncRoute(async (req, res) => {
      const result = await auth.registerOwner({
        ...req.body,
        ip: clientIp(req),
        userAgent: req.get('user-agent') ?? null,
      });
      setSession(res, result.token, result.sessionTtlMs);
      res.status(201).json({
        user: result.user,
        business: result.business,
        recoveryCodes: result.recoveryCodes,
        csrfToken: result.csrfToken,
      });
    }),
  );

  router.post(
    '/login',
    attemptLimit('login', loginRateMax),
    validateBody(loginSchema),
    asyncRoute(async (req, res) => {
      const result = await auth.login({
        phone: req.body.phone,
        password: req.body.password,
        ip: clientIp(req),
        userAgent: req.get('user-agent') ?? null,
      });
      setSession(res, result.token, result.sessionTtlMs);
      res.json({
        user: result.user,
        business: result.business,
        businesses: result.businesses,
        csrfToken: result.csrfToken,
      });
    }),
  );

  router.post(
    '/logout',
    asyncRoute(async (req, res) => {
      if (req.auth) {
        await auth.logout(req.auth.token, {
          userId: req.auth.userId,
          businessId: req.auth.businessId,
          ip: clientIp(req),
        });
      }
      clearSession(res);
      res.status(204).end();
    }),
  );

  router.post(
    '/recover',
    attemptLimit('recover', loginRateMax),
    validateBody(recoverSchema),
    asyncRoute(async (req, res) => {
      await auth.recoverWithCode({
        phone: req.body.phone,
        recoveryCode: req.body.recoveryCode,
        newPassword: req.body.newPassword,
        ip: clientIp(req),
      });
      res.json({ ok: true });
    }),
  );

  router.post(
    '/change-password',
    requireAuth,
    attemptLimit('change-password', loginRateMax),
    validateBody(changePasswordSchema),
    asyncRoute(async (req, res) => {
      if (!req.auth) return;
      await auth.changePassword({
        token: req.auth.token,
        currentPassword: req.body.currentPassword,
        newPassword: req.body.newPassword,
        ip: clientIp(req),
      });
      clearSession(res);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/reset-password',
    attemptLimit('reset', loginRateMax),
    validateBody(resetPasswordSchema),
    asyncRoute(async (req, res) => {
      await auth.resetWithToken({
        token: req.body.token,
        newPassword: req.body.newPassword,
        ip: clientIp(req),
      });
      res.json({ ok: true });
    }),
  );

  router.get(
    '/me',
    requireAuth,
    asyncRoute(async (req, res) => {
      const authContext = req.auth;
      if (!authContext) return;
      const businesses = await auth.listBusinesses(authContext.userId);
      const business = businesses.find((item) => item.id === authContext.businessId) ?? null;
      const shop = business ? await auth.readBusiness(business.id, authContext.userId) : null;
      const readOnly = isDemoPhone(authContext.phone);
      res.json({
        user: {
          id: authContext.userId,
          name: authContext.name,
          phone: authContext.phone,
          preferredLocale: authContext.preferredLocale,
        },
        business: business
          ? {
              ...business,
              address: shop?.address ?? null,
              phone: shop?.phone ?? null,
              blockNegativeStock: shop?.blockNegativeStock ?? true,
            }
          : null,
        businesses,
        permissions: authContext.role
          ? readOnly
            ? permissionsForDemo(authContext.role)
            : permissionsForRole(authContext.role)
          : [],
        readOnly,
      });
    }),
  );

  router.patch(
    '/me',
    requireAuth,
    validateBody(updateMeSchema),
    asyncRoute(async (req, res) => {
      if (!req.auth) return;
      await auth.updateProfile(req.auth.userId, req.body);
      res.json({ ok: true });
    }),
  );

  router.get(
    '/businesses',
    requireAuth,
    asyncRoute(async (req, res) => {
      if (!req.auth) return;
      res.json({ businesses: await auth.listBusinesses(req.auth.userId) });
    }),
  );

  router.post(
    '/session/business',
    requireAuth,
    validateBody(switchBusinessSchema),
    asyncRoute(async (req, res) => {
      if (!req.auth) return;
      await auth.switchBusiness({
        token: req.auth.token,
        userId: req.auth.userId,
        businessId: req.body.businessId,
      });
      res.json({ ok: true });
    }),
  );

  return router;
}
