import pg from 'pg';
import { assertAuthRoleRow, type AppRoleRow } from './client.js';

/**
 * Login, registration, recovery, and reset use this pool.
 * It is a different password from the shop pool. Shop queries must not use it.
 */
let pool: pg.Pool | null = null;

export function getAuthPool(): pg.Pool {
  if (!pool) {
    const url = process.env.AUTH_DATABASE_URL;
    if (!url) {
      throw new Error('AUTH_DATABASE_URL is missing. Copy .env.example to .env.');
    }
    pool = new pg.Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 1_000,
      allowExitOnIdle: true,
    });
  }
  return pool;
}

export async function authQuery<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  return getAuthPool().query<T>(text, values);
}

export async function assertAuthRole(): Promise<void> {
  const result = await getAuthPool().query<AppRoleRow>(
    `SELECT rolname AS role_name, rolbypassrls AS bypass, rolsuper AS superuser
     FROM pg_roles
     WHERE rolname = current_user`,
  );
  assertAuthRoleRow(result.rows[0]);
}

export async function closeAuthPool(): Promise<void> {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end();
}
