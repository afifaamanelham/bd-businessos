import pg from 'pg';
import { databaseUrlWithName, loadRootEnv, rolePassword } from './env.js';

const DATABASES = ['businessos', 'businessos_test'] as const;

/**
 * Create the three database roles and the two databases.
 * Safe to run more than once.
 *
 * app_migrator has BYPASSRLS on purpose. It owns the tables and the small set of
 * security-definer functions used before a shop is chosen (login, registration).
 * The API must never connect as this role. See SECURITY.md.
 */
export async function bootstrap(): Promise<void> {
  loadRootEnv();
  const superUrl = process.env.BOOTSTRAP_DATABASE_URL;
  if (!superUrl) {
    throw new Error('BOOTSTRAP_DATABASE_URL is missing. Copy .env.example to .env.');
  }

  const migratorPassword = rolePassword('APP_MIGRATE_PASSWORD', 'dev_only_migrator_password');
  const appPassword = rolePassword('APP_USER_PASSWORD', 'dev_only_app_user_password');
  const readerPassword = rolePassword('AI_READER_PASSWORD', 'dev_only_ai_reader_password');

  const admin = new pg.Client({ connectionString: superUrl });
  await admin.connect();
  try {
    await ensureRole(
      admin,
      'app_migrator',
      migratorPassword,
      'NOSUPERUSER BYPASSRLS CREATEDB NOCREATEROLE',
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
    // A single statement cannot run forever, and a forgotten lock should fail the request.
    await admin.query(`ALTER ROLE app_user SET statement_timeout = '30s'`);
    await admin.query(`ALTER ROLE app_user SET lock_timeout = '10s'`);

    for (const name of DATABASES) {
      await ensureDatabase(admin, name);
      await admin.query(
        `GRANT CONNECT ON DATABASE ${name} TO app_user, ai_reader, app_migrator`,
      );
    }
  } finally {
    await admin.end();
  }

  for (const name of DATABASES) {
    const db = new pg.Client({ connectionString: databaseUrlWithName(superUrl, name) });
    await db.connect();
    try {
      await db.query('ALTER SCHEMA public OWNER TO app_migrator');
      await db.query('GRANT USAGE, CREATE ON SCHEMA public TO app_migrator');
    } finally {
      await db.end();
    }
  }
}

async function ensureRole(
  client: pg.Client,
  name: string,
  password: string,
  flags: string,
): Promise<void> {
  const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  if (existing.rowCount === 0) {
    await client.query(`CREATE ROLE ${name} LOGIN PASSWORD '${password}' ${flags}`);
  }
  await client.query(`ALTER ROLE ${name} WITH LOGIN PASSWORD '${password}' ${flags}`);
}

async function ensureDatabase(client: pg.Client, name: string): Promise<void> {
  const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (existing.rowCount === 0) {
    await client.query(`CREATE DATABASE ${name} OWNER app_migrator`);
    return;
  }
  await client.query(`ALTER DATABASE ${name} OWNER TO app_migrator`);
}
