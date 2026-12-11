import pg from 'pg';
import { loadRootEnv } from './env.js';

/**
 * Wipe shop data. Uses the migration role because app_user is not allowed
 * to delete financial rows. Row triggers do not block TRUNCATE.
 */
export async function resetDatabase(): Promise<void> {
  loadRootEnv();
  const url = process.env.MIGRATE_DATABASE_URL;
  if (!url) throw new Error('MIGRATE_DATABASE_URL is missing.');

  const client = new pg.Client({ connectionString: url });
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
}
