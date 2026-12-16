import {
  authQuery,
  getPrisma,
  runWithSession,
  withTenant,
  withUser,
  currentSessionHash,
} from '@bd/db';
import { DomainError, normalizeBdPhone, type Role } from '@bd/shared';
import { config } from '../config.js';
import {
  DEMO_READONLY_CODE,
  DEMO_READONLY_MESSAGE,
  DEMO_SESSION_TTL_MS,
  isDemoPhone,
} from '../demo.js';
import { AppError } from '../errors.js';
import { writeAudit } from '../lib/audit.js';
import { dbMessageIncludes } from '../lib/db-error.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { generateRecoveryCode, hashRecoveryCode, randomToken, sha256 } from '../lib/tokens.js';

const INVALID_LOGIN = 'Invalid phone or password.';

export interface PublicUser {
  id: string;
  name: string;
  phone: string;
  preferredLocale: 'bn' | 'en';
}

export interface PublicBusiness {
  id: string;
  name: string;
  role: Role;
  city: string | null;
}

interface LookupRow {
  user_id: string;
  password_hash: string;
  name: string;
  preferred_locale: string;
  failed_login_count: number;
  locked_until: Date | null;
}

interface BusinessRow {
  business_id: string;
  business_name: string;
  role: Role;
  city: string | null;
}

interface OpenedSession {
  token: string;
  csrfToken: string;
  userId: string;
  businessId: string;
}

let dummyHashPromise: Promise<string> | null = null;

function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('not-a-real-password-used-only-to-keep-timing-similar');
  return dummyHashPromise;
}

function asLocale(value: string): 'bn' | 'en' {
  return value === 'en' ? 'en' : 'bn';
}

function invalidLogin(): never {
  throw new AppError(401, 'INVALID_CREDENTIALS', INVALID_LOGIN);
}

function rejectDemoReadonly(error: unknown): void {
  if (dbMessageIncludes(error, 'demo_readonly')) {
    throw new AppError(403, DEMO_READONLY_CODE, DEMO_READONLY_MESSAGE);
  }
}

function sessionTtlMs(phone: string): number {
  return isDemoPhone(phone) ? DEMO_SESSION_TTL_MS : config.sessionTtlMs;
}

async function openSession(input: {
  phone: string;
  ip: string | null;
  userAgent: string | null;
}): Promise<OpenedSession | null> {
  const token = randomToken();
  const csrfToken = randomToken();
  const result = await authQuery<{ user_id: string; business_id: string }>(
    `SELECT user_id, business_id FROM app_private.start_session($1, $2, $3, $4, $5)`,
    [input.phone, sha256(token), csrfToken, input.ip ?? '', input.userAgent ?? ''],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { token, csrfToken, userId: row.user_id, businessId: row.business_id };
}

export async function listBusinesses(userId: string): Promise<PublicBusiness[]> {
  const hash = currentSessionHash();
  const rows = await withUser(userId, (tx) => {
    return tx.$queryRaw<BusinessRow[]>`SELECT * FROM app_private.list_my_businesses(${hash})`;
  });
  return rows.map((row) => ({
    id: row.business_id,
    name: row.business_name,
    role: row.role,
    city: row.city,
  }));
}

export async function registerOwner(input: {
  phone: string;
  password: string;
  email?: string;
  name: string;
  businessName: string;
  preferredLocale?: 'bn' | 'en';
  ip: string | null;
  userAgent: string | null;
  recoveryCodes?: string[];
}): Promise<{
  user: PublicUser;
  business: PublicBusiness;
  recoveryCodes: string[];
  token: string;
  csrfToken: string;
  sessionTtlMs: number;
}> {
  const codes = input.recoveryCodes ?? Array.from({ length: 8 }, () => generateRecoveryCode());
  const passwordHash = await hashPassword(input.password);
  const hashes = codes.map((code) => hashRecoveryCode(code));

  let created: { user_id: string; business_id: string };
  try {
    const result = await authQuery<{ user_id: string; business_id: string }>(
      `SELECT user_id, business_id FROM app_private.register_owner($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        input.phone,
        input.email ?? '',
        input.name,
        passwordHash,
        input.businessName,
        input.preferredLocale ?? 'bn',
        JSON.stringify(hashes),
      ],
    );
    const row = result.rows[0];
    if (!row) throw new DomainError('REGISTER', 'Could not create the account.');
    created = row;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (dbMessageIncludes(error, 'registration_failed') || dbMessageIncludes(error, '23505')) {
      throw new DomainError('REGISTER', 'Could not create the account with those details.');
    }
    throw error;
  }

  let session: OpenedSession | null;
  try {
    session = await openSession({ phone: input.phone, ip: input.ip, userAgent: input.userAgent });
  } catch (error) {
    if (dbMessageIncludes(error, 'login_failed')) {
      throw new DomainError('REGISTER', 'Could not create the account.');
    }
    throw error;
  }
  if (!session) throw new DomainError('REGISTER', 'Could not create the account.');

  const scope = {
    businessId: created.business_id,
    userId: created.user_id,
    sessionTokenHash: sha256(session.token),
  };
  await runWithSession(scope, () =>
    withTenant(created.business_id, created.user_id, (tx) =>
      writeAudit(tx, {
        businessId: created.business_id,
        userId: created.user_id,
        action: 'REGISTER',
        entityType: 'business',
        entityId: created.business_id,
        after: { name: input.businessName },
        ip: input.ip,
      }),
    ),
  );

  return {
    user: {
      id: created.user_id,
      name: input.name,
      phone: input.phone,
      preferredLocale: input.preferredLocale ?? 'bn',
    },
    business: { id: created.business_id, name: input.businessName, role: 'OWNER', city: null },
    recoveryCodes: codes,
    token: session.token,
    csrfToken: session.csrfToken,
    sessionTtlMs: sessionTtlMs(input.phone),
  };
}

export async function login(input: {
  phone: string;
  password: string;
  ip: string | null;
  userAgent: string | null;
}): Promise<{
  user: PublicUser;
  business: PublicBusiness | null;
  businesses: PublicBusiness[];
  token: string;
  csrfToken: string;
  sessionTtlMs: number;
}> {
  const phone = normalizeBdPhone(input.phone);
  if (!phone) {
    await verifyPassword(input.password, await dummyHash());
    return invalidLogin();
  }

  const lookedUp = await authQuery<LookupRow>(
    `SELECT user_id, password_hash, name, preferred_locale, failed_login_count, locked_until
     FROM app_private.lookup_login($1)`,
    [phone],
  );
  const user = lookedUp.rows[0];
  if (!user) {
    await verifyPassword(input.password, await dummyHash());
    return invalidLogin();
  }

  const lockedUntil = user.locked_until ? new Date(user.locked_until) : null;
  const locked = lockedUntil !== null && lockedUntil.getTime() > Date.now();
  const passwordOk = await verifyPassword(input.password, user.password_hash);
  const demo = isDemoPhone(phone);
  // A wrong password on a shared demo login must not lock every visitor out.
  if (demo) {
    if (!passwordOk) return invalidLogin();
  } else if (locked || !passwordOk) {
    if (!locked) {
      await authQuery(`SELECT app_private.record_login_failure($1::uuid, $2::bigint, $3::bigint)`, [
        user.user_id,
        config.loginMaxFailures,
        config.loginLockMinutes,
      ]);
    }
    return invalidLogin();
  }

  await authQuery(`SELECT app_private.clear_login_failure($1::uuid)`, [user.user_id]);

  let session: OpenedSession | null;
  try {
    session = await openSession({ phone, ip: input.ip, userAgent: input.userAgent });
  } catch (error) {
    if (dbMessageIncludes(error, 'login_failed')) return invalidLogin();
    throw error;
  }
  if (!session) return invalidLogin();

  const scope = {
    businessId: session.businessId,
    userId: session.userId,
    sessionTokenHash: sha256(session.token),
  };
  const businesses = await runWithSession(scope, () => listBusinesses(session.userId));
  const current = businesses.find((item) => item.id === session.businessId) ?? null;
  if (!current) return invalidLogin();

  await runWithSession(scope, () =>
    withTenant(current.id, session.userId, (tx) =>
      writeAudit(tx, {
        businessId: current.id,
        userId: session.userId,
        action: 'LOGIN',
        entityType: 'session',
        ip: input.ip,
      }),
    ),
  );

  return {
    user: {
      id: user.user_id,
      name: user.name,
      phone,
      preferredLocale: asLocale(user.preferred_locale),
    },
    business: current,
    businesses,
    token: session.token,
    csrfToken: session.csrfToken,
    sessionTtlMs: sessionTtlMs(phone),
  };
}

export async function logout(
  token: string,
  auth: { userId: string; businessId: string | null; ip: string | null },
): Promise<void> {
  if (auth.businessId) {
    await withTenant(auth.businessId, auth.userId, (tx) =>
      writeAudit(tx, {
        businessId: auth.businessId as string,
        userId: auth.userId,
        action: 'LOGOUT',
        entityType: 'session',
        ip: auth.ip,
      }),
    );
  }
  await getPrisma().$queryRaw`SELECT app_private.delete_session(${sha256(token)})`;
}

export async function switchBusiness(input: {
  token: string;
  userId: string;
  businessId: string;
}): Promise<void> {
  try {
    await withUser(input.userId, (tx) => {
      return tx.$queryRaw`
        SELECT app_private.set_session_business(${sha256(input.token)}, CAST(${input.businessId} AS uuid))
      `;
    });
  } catch (error) {
    if (dbMessageIncludes(error, 'not_a_member')) {
      throw new DomainError('FORBIDDEN', 'You do not belong to that shop.', 403);
    }
    throw error;
  }
}

export async function updateProfile(
  userId: string,
  input: { name?: string; preferredLocale?: 'bn' | 'en'; email?: string },
): Promise<void> {
  const data: { name?: string; preferredLocale?: string; email?: string | null } = {};
  if (input.name) data.name = input.name;
  if (input.preferredLocale) data.preferredLocale = input.preferredLocale;
  if (input.email !== undefined) data.email = input.email === '' ? null : input.email;
  try {
    const result = await withUser(userId, (tx) =>
      tx.user.updateMany({ where: { id: userId, deletedAt: null }, data }),
    );
    if (result.count === 0) throw new DomainError('NOT_FOUND', 'Account not found.', 404);
  } catch (error) {
    if (dbMessageIncludes(error, 'users_email') || dbMessageIncludes(error, '23505')) {
      throw new DomainError('EMAIL_IN_USE', 'That email is already in use.');
    }
    throw error;
  }
}

export async function recoverWithCode(input: {
  phone: string;
  recoveryCode: string;
  newPassword: string;
  ip: string | null;
}): Promise<void> {
  const phone = normalizeBdPhone(input.phone);
  const passwordHash = await hashPassword(input.newPassword);
  if (!phone) throw new DomainError('RECOVERY_FAILED', 'The recovery code was not accepted.');
  try {
    await authQuery(`SELECT app_private.consume_recovery_code($1, $2, $3, $4)`, [
      phone,
      hashRecoveryCode(input.recoveryCode),
      passwordHash,
      input.ip ?? '',
    ]);
  } catch (error) {
    rejectDemoReadonly(error);
    if (dbMessageIncludes(error, 'recovery_failed')) {
      throw new DomainError('RECOVERY_FAILED', 'The recovery code was not accepted.');
    }
    throw error;
  }
}

export async function resetWithToken(input: {
  token: string;
  newPassword: string;
  ip: string | null;
}): Promise<void> {
  const passwordHash = await hashPassword(input.newPassword);
  try {
    await authQuery(`SELECT * FROM app_private.consume_password_reset($1, $2, $3)`, [
      sha256(input.token),
      passwordHash,
      input.ip ?? '',
    ]);
  } catch (error) {
    rejectDemoReadonly(error);
    if (dbMessageIncludes(error, 'reset_failed')) {
      throw new DomainError('RESET_FAILED', 'This reset link is invalid or has expired.');
    }
    throw error;
  }
}

export async function changePassword(input: {
  token: string;
  currentPassword: string;
  newPassword: string;
  ip: string | null;
}): Promise<void> {
  const tokenHash = sha256(input.token);
  let row: { user_id: string; password_hash: string } | undefined;
  try {
    const result = await authQuery<{ user_id: string; password_hash: string }>(
      `SELECT user_id, password_hash FROM app_private.credential_for_session($1)`,
      [tokenHash],
    );
    row = result.rows[0];
  } catch (error) {
    if (dbMessageIncludes(error, 'forbidden')) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
    }
    throw error;
  }
  if (!row) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
  if (!(await verifyPassword(input.currentPassword, row.password_hash))) {
    throw new DomainError('PASSWORD', 'The current password is wrong.');
  }
  try {
    await authQuery(`SELECT app_private.replace_password($1, $2, $3)`, [
      tokenHash,
      await hashPassword(input.newPassword),
      input.ip ?? '',
    ]);
  } catch (error) {
    rejectDemoReadonly(error);
    throw error;
  }
}

export async function readBusiness(businessId: string, userId: string) {
  return withTenant(businessId, userId, (tx) =>
    tx.business.findFirst({ where: { id: businessId, deletedAt: null } }),
  );
}
