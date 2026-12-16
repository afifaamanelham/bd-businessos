const sameSite: 'lax' | 'none' = process.env.COOKIE_SAMESITE === 'none' ? 'none' : 'lax';

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive whole number.`);
  }
  return value;
}

/**
 * AI, SMS, and card payments are intentionally off.
 * There is no code path that calls a provider. If the env file turns one on,
 * the process refuses to start rather than pretending the switch does something.
 */
export function assertFlagsOff(): void {
  for (const name of ['AI_ENABLED', 'SMS_ENABLED', 'PAYMENTS_ENABLED']) {
    if (process.env[name] === 'true') {
      throw new Error(`${name} must stay false. That integration is not part of this build.`);
    }
  }
}

/**
 * Real shop sessions. Must match the non-demo branch of app_private.start_session.
 * Demo visitors use a separate 2-hour limit.
 */
export const SESSION_TTL_HOURS = 12;
export const SESSION_TTL_MS = SESSION_TTL_HOURS * 60 * 60 * 1000;

if (process.env.SESSION_TTL_HOURS && process.env.SESSION_TTL_HOURS !== String(SESSION_TTL_HOURS)) {
  throw new Error(
    `SESSION_TTL_HOURS is fixed at ${SESSION_TTL_HOURS}. The database sets the same limit.`,
  );
}

export const config = {
  port: intEnv('API_PORT', 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sessionTtlHours: SESSION_TTL_HOURS,
  sessionTtlMs: SESSION_TTL_MS,
  sessionCookie: process.env.SESSION_COOKIE_NAME ?? 'bdbos_session',
  anonCsrfCookie: 'bdbos_anon_csrf',
  sameSite,
  secureCookies: (process.env.NODE_ENV === 'production' || sameSite === 'none') as boolean,
  loginMaxFailures: 5,
  loginLockMinutes: 15,
  aiEnabled: false as const,
  smsEnabled: false as const,
  paymentsEnabled: false as const,
};

export const isTest = config.nodeEnv === 'test';
