import { getPrisma, withTenant, withUser } from '@bd/db';
import { DomainError, normalizeBdPhone, type Role } from '@bd/shared';
import { config } from '../config.js';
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

let dummyHashPromise: Promise<string> | null = null;

function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('not-a-real-password-used-only-to-keep-timing-similar');
  return dummyHashPromise;
}

function asLocale(value: string): 'bn' | 'en' {
  return value === 'en' ? 'en' : 'bn';
}

async function businessesFor(userId: string): Promise<PublicBusiness[]> {
  const rows = await withUser(userId, (tx) => {
    return tx.$queryRaw<BusinessRow[]>`
      SELECT * FROM app_private.list_my_businesses(CAST(${userId} AS uuid))
    `;
  });
  return rows.map((row) => ({
    id: row.business_id,
    name: row.business_name,
    role: row.role,
    city: row.city,
  }));
}

export async function openSession(input: {
  userId: string;
  businessId: string | null;
  ip: string | null;
  userAgent: string | null;
}): Promise<{ token: string; csrfToken: string }> {
  const token = randomToken();
  const csrfToken = randomToken();
  const expires = new Date(Date.now() + config.sessionTtlHours * 60 * 60 * 1000);
  await getPrisma().$queryRaw`
    SELECT app_private.create_session(
      CAST(${input.userId} AS uuid),
      CAST(${input.businessId} AS uuid),
      ${sha256(token)},
      ${csrfToken},
      ${expires},
      ${input.ip ?? ''},
      ${input.userAgent ?? ''}
    )
  `;
  return { token, csrfToken };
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
  /** Seed only. Real registration always generates random codes. */
  recoveryCodes?: string[];
}): Promise<{
  user: PublicUser;
  business: PublicBusiness;
  recoveryCodes: string[];
  token: string;
  csrfToken: string;
}> {
  const codes = input.recoveryCodes ?? Array.from({ length: 8 }, () => generateRecoveryCode());
  const passwordHash = await hashPassword(input.password);
  const hashes = codes.map((code) => hashRecoveryCode(code));

  let created: { user_id: string; business_id: string };
  try {
    const rows = await getPrisma().$queryRaw<Array<{ user_id: string; business_id: string }>>`
      SELECT * FROM app_private.register_owner(
        ${input.phone},
        ${input.email ?? ''},
        ${input.name},
        ${passwordHash},
        ${input.businessName},
        ${input.preferredLocale ?? 'bn'},
        CAST(${JSON.stringify(hashes)} AS jsonb)
      )
    `;
    const row = rows[0];
    if (!row) throw new DomainError('REGISTER', 'Could not create the account.');
    created = row;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (dbMessageIncludes(error, 'registration_failed') || dbMessageIncludes(error, '23505')) {
      throw new DomainError('REGISTER', 'Could not create the account with those details.');
    }
    throw error;
  }

  await withTenant(created.business_id, created.user_id, (tx) =>
    writeAudit(tx, {
      businessId: created.business_id,
      userId: created.user_id,
      action: 'REGISTER',
      entityType: 'business',
      entityId: created.business_id,
      after: { name: input.businessName },
      ip: input.ip,
    }),
  );

  const session = await openSession({
    userId: created.user_id,
    businessId: created.business_id,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  return {
    user: {
      id: created.user_id,
      name: input.name,
      phone: input.phone,
      preferredLocale: input.preferredLocale ?? 'bn',
    },
    business: {
      id: created.business_id,
      name: input.businessName,
      role: 'OWNER',
      city: null,
    },
    recoveryCodes: codes,
    token: session.token,
    csrfToken: session.csrfToken,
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
}> {
  const phone = normalizeBdPhone(input.phone);
  const fail = async (): Promise<never> => {
    throw new AppError(401, 'INVALID_CREDENTIALS', INVALID_LOGIN);
  };

  if (!phone) {
    await verifyPassword(input.password, await dummyHash());
    return fail();
  }

  const rows = await getPrisma().$queryRaw<LookupRow[]>`
    SELECT * FROM app_private.lookup_user_by_phone(${phone})
  `;
  const user = rows[0];
  if (!user) {
    await verifyPassword(input.password, await dummyHash());
    return fail();
  }

  const locked = user.locked_until !== null && user.locked_until.getTime() > Date.now();
  const passwordOk = await verifyPassword(input.password, user.password_hash);
  if (locked || !passwordOk) {
    if (!locked) {
      await getPrisma().$queryRaw`
        SELECT app_private.record_login_failure(
          CAST(${user.user_id} AS uuid),
          ${config.loginMaxFailures},
          ${config.loginLockMinutes}
        )
      `;
    }
    return fail();
  }

  await getPrisma().$queryRaw`
    SELECT app_private.clear_login_failure(CAST(${user.user_id} AS uuid))
  `;

  // One active login. Signing in here signs out every older session for this person.
  // Password changes and reset links also delete every session (see the SQL functions).
  // The function only deletes sessions for the person named in the shop setting.
  await withUser(user.user_id, (tx) =>
    tx.$queryRaw`SELECT app_private.delete_user_sessions(CAST(${user.user_id} AS uuid))`,
  );

  const businesses = await businessesFor(user.user_id);
  // No active shop: do not open a session. Same message as a bad password,
  // so this response does not confirm that the phone belongs to someone.
  if (businesses.length === 0) return fail();
  const current = businesses[0];
  if (!current) return fail();
  const session = await openSession({
    userId: user.user_id,
    businessId: current.id,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  if (current) {
    await withTenant(current.id, user.user_id, (tx) =>
      writeAudit(tx, {
        businessId: current.id,
        userId: user.user_id,
        action: 'LOGIN',
        entityType: 'session',
        ip: input.ip,
      }),
    );
  }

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
  };
}

export async function logout(token: string, auth: { userId: string; businessId: string | null; ip: string | null }): Promise<void> {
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

export async function listBusinesses(userId: string): Promise<PublicBusiness[]> {
  return businessesFor(userId);
}

export async function switchBusiness(input: {
  token: string;
  userId: string;
  businessId: string;
}): Promise<void> {
  try {
    await withUser(input.userId, (tx) => {
      return tx.$queryRaw`
        SELECT app_private.set_session_business(
          ${sha256(input.token)},
          CAST(${input.businessId} AS uuid),
          CAST(${input.userId} AS uuid)
        )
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
    await getPrisma().$queryRaw`
      SELECT app_private.consume_recovery_code(
        ${phone},
        ${hashRecoveryCode(input.recoveryCode)},
        ${passwordHash},
        ${input.ip ?? ''}
      )
    `;
  } catch (error) {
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
    await getPrisma().$queryRaw`
      SELECT * FROM app_private.consume_password_reset(
        ${sha256(input.token)},
        ${passwordHash},
        ${input.ip ?? ''}
      )
    `;
  } catch (error) {
    if (dbMessageIncludes(error, 'reset_failed')) {
      throw new DomainError('RESET_FAILED', 'This reset link is invalid or has expired.');
    }
    throw error;
  }
}

export async function readBusiness(businessId: string, userId: string) {
  return withTenant(businessId, userId, (tx) =>
    tx.business.findFirst({ where: { id: businessId, deletedAt: null } }),
  );
}
