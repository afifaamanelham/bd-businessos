import pg from 'pg';
import { databaseUrlWithName, loadRootEnv, rolePassword } from './env.js';

const DATABASES = ['businessos', 'businessos_test'] as const;

/**
 * Create the database roles and the two databases.
 * Safe to run more than once. Role passwords are placeholders unless
 * production sets them. The migration password is not an API setting.
 */
export async function bootstrap(): Promise<void> {
  loadRootEnv();
  const superUrl = process.env.BOOTSTRAP_DATABASE_URL;
  if (!superUrl) {
    throw new Error('BOOTSTRAP_DATABASE_URL is missing. Copy .env.example to .env.');
  }

  const migratorPassword = rolePassword('APP_MIGRATE_PASSWORD', 'dev_only_migrator_password');
  const authPassword = rolePassword('APP_AUTH_PASSWORD', 'dev_only_auth_password');
  const appPassword = rolePassword('APP_USER_PASSWORD', 'dev_only_app_user_password');
  const readerPassword = rolePassword('AI_READER_PASSWORD', 'dev_only_ai_reader_password');

  const admin = new pg.Client({ connectionString: superUrl });
  await admin.connect();
  try {
    await ensureRole(admin, 'app_owner', null, 'NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE');
    await ensureRole(
      admin,
      'app_migrator',
      migratorPassword,
      'NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE',
    );
    await ensureRole(
      admin,
      'app_auth',
      authPassword,
      'NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE',
    );
    await ensureRole(
      admin,
      'app_user',
      appPassword,
      'NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE',
    );
    await ensureRole(
      admin,
      'ai_reader',
      readerPassword,
      'NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE',
    );

    // Membership is the only way to become app_owner, and it does not inherit.
    // app_migrator must run SET ROLE app_owner before it can change tables.
    await admin.query('REVOKE app_owner FROM app_migrator');
    await admin.query('GRANT app_owner TO app_migrator WITH INHERIT FALSE, SET TRUE');

    for (const role of ['app_user', 'ai_reader', 'app_auth']) {
      await admin.query(`REVOKE app_owner FROM ${role}`);
    }
    for (const role of ['app_user', 'ai_reader', 'app_migrator', 'app_owner']) {
      await admin.query(`REVOKE app_auth FROM ${role}`);
    }

    await admin.query(`ALTER ROLE app_user SET statement_timeout = '30s'`);
    await admin.query(`ALTER ROLE app_user SET lock_timeout = '10s'`);
    await admin.query(`ALTER ROLE app_auth SET statement_timeout = '30s'`);
    await admin.query(`ALTER ROLE app_auth SET lock_timeout = '10s'`);

    for (const name of DATABASES) {
      await ensureDatabase(admin, name);
      await admin.query(`GRANT CONNECT ON DATABASE ${name} TO app_user, ai_reader, app_auth`);
      // Old migrations create objects before they SET ROLE.
      await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${name} TO app_migrator`);
    }
  } finally {
    await admin.end();
  }

  for (const name of DATABASES) {
    const db = new pg.Client({ connectionString: databaseUrlWithName(superUrl, name) });
    await db.connect();
    try {
      await db.query('GRANT USAGE, CREATE ON SCHEMA public TO app_migrator');
      // PUBLIC can create temporary tables by default. A temp table named
      // sessions would be searched before public.sessions inside an unqualified
      // security-definer function. Shop logins must not have TEMP.
      await db.query(`REVOKE TEMPORARY ON DATABASE ${name} FROM PUBLIC`);
      await db.query(`REVOKE TEMPORARY ON DATABASE ${name} FROM app_user, ai_reader`);
      await db.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
      await db.query('REVOKE CREATE ON SCHEMA public FROM app_user, app_auth, ai_reader');
      try {
        await db.query('ALTER SCHEMA public OWNER TO app_owner');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `Could not move schema public on ${name} to app_owner (${message}). The auth-boundary migration still moves the tables.`,
        );
      }
    } finally {
      await db.end();
    }
  }
}

async function ensureRole(
  client: pg.Client,
  name: string,
  password: string | null,
  flags: string,
): Promise<void> {
  const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  const login = password ? 'LOGIN' : 'NOLOGIN';
  const passwordSql = password ? `PASSWORD '${password}'` : '';
  if (existing.rowCount === 0) {
    await client.query(`CREATE ROLE ${name} ${login} ${passwordSql} ${flags}`);
  }
  await client.query(`ALTER ROLE ${name} WITH ${login} ${passwordSql} ${flags}`);
}

async function ensureDatabase(client: pg.Client, name: string): Promise<void> {
  const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (existing.rowCount === 0) {
    await client.query(`CREATE DATABASE ${name} OWNER app_owner`);
    return;
  }
  try {
    await client.query(`ALTER DATABASE ${name} OWNER TO app_owner`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `Could not move database ${name} to app_owner (${message}). Continuing. Table ownership is what the policies rely on.`,
    );
  }
}
