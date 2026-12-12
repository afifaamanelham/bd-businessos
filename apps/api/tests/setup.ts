import pg from 'pg';
import { beforeAll, beforeEach } from 'vitest';

function namedDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

const migrateUrl =
  process.env.TEST_MIGRATE_DATABASE_URL ||
  namedDatabase(process.env.MIGRATE_DATABASE_URL ?? '', 'businessos_test');

beforeAll(async () => {
  const { assertAppRole, assertAuthRole } = await import('@bd/db');
  await assertAppRole();
  await assertAuthRole();
});

beforeEach(async () => {
  const client = new pg.Client({ connectionString: migrateUrl });
  await client.connect();
  try {
    await client.query('SET ROLE app_owner');
    await client.query(`
      TRUNCATE TABLE
        sale_return_items,
        sale_returns,
        customer_ledger_entries,
        payments,
        sale_items,
        stock_movements,
        sales,
        product_variants,
        products,
        categories,
        audit_logs,
        password_reset_tokens,
        invoice_counters,
        customers,
        memberships,
        recovery_codes,
        sessions,
        user_credentials,
        users,
        businesses
      CASCADE;
      TRUNCATE TABLE app_private.auth_rate_limits;
    `);
  } finally {
    await client.end();
  }
});
