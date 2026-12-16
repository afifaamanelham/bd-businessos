import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { getPrisma, runWithSession } from '@bd/db';
import { config } from './config.js';
import { errorHandler } from './errors.js';
import { asyncRoute } from './http.js';
import { sha256 } from './lib/tokens.js';
import { rejectDemoWrites } from './middleware/demo-guard.js';
import { attachAuth, csrfProtection } from './middleware/security.js';
import { authRouter } from './routes/auth.routes.js';
import { shopRouter } from './routes/shop.routes.js';

/**
 * Build the HTTP app. Tests call this directly. `index.ts` is what listens on a port.
 */
export function createApp(options?: { loginRateMax?: number }): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // One hop would still honor a caller-supplied X-Forwarded-For when the
  // request does not actually pass through that many proxies. Leave this off.
  // Client addresses for rate limits are chosen in clientIp.
  app.set('trust proxy', false);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // No Origin header means the request is not from a browser page
        // (tests, curl). Browsers must be on WEB_ORIGIN.
        if (!origin || origin === config.webOrigin) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      allowedHeaders: ['Content-Type', 'x-csrf-token'],
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use((req, _res, next) => {
    attachAuth(req)
      .then(() => {
        if (!req.auth) {
          next();
          return;
        }
        runWithSession(
          {
            businessId: req.auth.businessId ?? '',
            userId: req.auth.userId,
            sessionTokenHash: sha256(req.auth.token),
          },
          () => next(),
        );
      })
      .catch(next);
  });
  app.use(csrfProtection);
  app.use(rejectDemoWrites);

  app.get(
    '/api/health',
    asyncRoute(async (_req, res) => {
      await getPrisma().$queryRaw`SELECT 1`;
      res.json({ ok: true, db: 'up', aiEnabled: config.aiEnabled });
    }),
  );

  app.use('/api/auth', authRouter(options?.loginRateMax));
  app.use('/api', shopRouter());
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'That page was not found.' } });
  });
  app.use(errorHandler);
  return app;
}
