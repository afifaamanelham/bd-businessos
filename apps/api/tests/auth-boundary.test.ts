import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, csrfOf, registerOwner, sessionHash, sessionMaxAge } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SESSION_SECONDS = 12 * 60 * 60;

function databaseUrl(base: string | undefined, database: string): string {
  const parsed = new URL(base ?? '');
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

describe('auth boundary', () => {
  it('rejects auth functions and secret columns for the shop login', async () => {
    const shop = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await shop.connect();
    try {
      for (const sql of [
        `SELECT app_private.start_session('x', 'h', 'c', '', '')`,
        `SELECT * FROM app_private.lookup_login('x')`,
        `SELECT * FROM app_private.register_owner('x', '', 'n', 'h', 'b', 'bn', '[]'::jsonb)`,
        `SELECT app_private.record_login_failure('00000000-0000-0000-0000-000000000001'::uuid, 5, 15)`,
        `SELECT app_private.clear_login_failure('00000000-0000-0000-0000-000000000001'::uuid)`,
        `SELECT app_private.consume_recovery_code('x', 'h', 'p', '')`,
      ]) {
        await expect(shop.query(sql)).rejects.toThrow(/permission denied/i);
      }
      await expect(
        shop.query(
          `SELECT app_private.create_session('00000000-0000-0000-0000-000000000001'::uuid, NULL, 'h', 'c', now(), '', '')`,
        ),
      ).rejects.toThrow(/does not exist/i);
      await expect(shop.query('SELECT password_hash FROM user_credentials')).rejects.toThrow(/permission denied/i);
      await expect(shop.query('SELECT code_hash FROM recovery_codes')).rejects.toThrow(/permission denied/i);
      await expect(shop.query('SELECT token_hash FROM sessions')).rejects.toThrow(/permission denied/i);
      const columns = await shop.query(
        `SELECT column_name FROM information_schema.column_privileges
         WHERE table_name IN ('user_credentials', 'recovery_codes', 'sessions')
           AND column_name IN ('password_hash', 'code_hash', 'token_hash')`,
      );
      expect(columns.rows).toHaveLength(0);
      await expect(shop.query('SET ROLE app_auth')).rejects.toThrow(/permission denied/i);
      await expect(shop.query('SET SESSION AUTHORIZATION app_auth')).rejects.toThrow(/permission denied/i);
    } finally {
      await shop.end();
    }
    const invented = await request(app)
      .get('/api/auth/me')
      .set('Cookie', 'bdbos_session=not-a-real-session-token-value');
    expect(invented.status).toBe(401);
  });

  it('uses the login role inside security-definer functions, not current_user', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01741000001',
      businessName: 'Identity Shop',
    });
    expect(created.status).toBe(201);
    const phone = '+8801741000001';
    const root = new pg.Client({ connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, 'businessos_test') });
    const shop = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await root.connect();
    await shop.connect();
    try {
      await root.query(`
        CREATE OR REPLACE FUNCTION app_private._whoami()
        RETURNS TABLE (inside_role text, login_role text)
        LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
        AS $fn$ SELECT current_user::text, session_user::text $fn$
      `);
      await root.query('ALTER FUNCTION app_private._whoami() OWNER TO app_owner');
      await root.query('GRANT EXECUTE ON FUNCTION app_private._whoami() TO app_user');
      const who = await shop.query(`SELECT inside_role, login_role FROM app_private._whoami()`);
      expect(who.rows[0]).toEqual({ inside_role: 'app_owner', login_role: 'app_user' });
      await root.query('GRANT EXECUTE ON FUNCTION app_private.lookup_login(text) TO app_user');
      await expect(shop.query(`SELECT user_id FROM app_private.lookup_login($1)`, [phone])).rejects.toThrow(
        /forbidden/i,
      );
      await root.query('SET ROLE app_auth');
      await expect(root.query(`SELECT user_id FROM app_private.lookup_login($1)`, [phone])).rejects.toThrow(
        /forbidden/i,
      );
      await root.query('RESET ROLE');
    } finally {
      await root.query('RESET ROLE').catch(() => undefined);
      await root.query('REVOKE EXECUTE ON FUNCTION app_private.lookup_login(text) FROM app_user').catch(() => undefined);
      await root.query('DROP FUNCTION IF EXISTS app_private._whoami()').catch(() => undefined);
      await shop.end();
      await root.end();
    }
  });

  it('stores a 12 hour session and sets the cookie to the same limit', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01741000002',
      businessName: 'Twelve Hour Shop',
    });
    expect(created.status).toBe(201);
    expect(sessionMaxAge(created)).toBe(SESSION_SECONDS);
    const owner = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('SET ROLE app_owner');
      const args = await owner.query(
        `SELECT pg_get_function_identity_arguments(oid) AS args FROM pg_proc WHERE proname = 'start_session'`,
      );
      expect(String(args.rows[0]?.args ?? '')).not.toMatch(/hour|timestamptz|expires/i);
      const row = await owner.query(
        `SELECT EXTRACT(EPOCH FROM (expires_at - created_at)) AS seconds
         FROM sessions WHERE token_hash = $1`,
        [sessionHash(created)],
      );
      const seconds = Number(row.rows[0]?.seconds);
      expect(seconds).toBeGreaterThan(SESSION_SECONDS - 60);
      expect(seconds).toBeLessThanOrEqual(SESSION_SECONDS + 5);
    } finally {
      await owner.end();
    }
  });

  it('keeps the migration login off secrets until SET ROLE', async () => {
    const migrator = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await migrator.connect();
    try {
      const flags = await migrator.query(
        `SELECT rolsuper, rolbypassrls, rolcreatedb FROM pg_roles WHERE rolname = current_user`,
      );
      expect(flags.rows[0]).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcreatedb: false });
      await expect(migrator.query('ALTER TABLE products DISABLE ROW LEVEL SECURITY')).rejects.toThrow(
        /permission denied|must be owner/i,
      );
      await expect(migrator.query('SELECT password_hash FROM user_credentials')).rejects.toThrow(/permission denied/i);
      await migrator.query('SET ROLE app_owner');
      await migrator.query('CREATE TABLE app_private._probe (id int)');
      await migrator.query('DROP TABLE app_private._probe');
      const owners = await migrator.query(
        `SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'products'`,
      );
      expect(owners.rows[0]?.owner).toBe('app_owner');
      await migrator.query('RESET ROLE');
      const still = await migrator.query(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'products'`,
      );
      expect(still.rows[0]).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    } finally {
      await migrator.query('RESET ROLE').catch(() => undefined);
      await migrator.query('DROP TABLE IF EXISTS app_private._probe').catch(() => undefined);
      await migrator.end();
    }
  });

  it('closes the old shop-id hole on a database that already has the PR #1 migrations', async () => {
    const name = 'businessos_upgrade';
    const admin = new pg.Client({ connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, 'postgres') });
    await admin.connect();
    try {
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [name],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.query(`CREATE DATABASE ${name} OWNER app_owner`);
      await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${name} TO app_migrator`);
      await admin.query(`GRANT CONNECT ON DATABASE ${name} TO app_user, app_auth, ai_reader`);
    } finally {
      await admin.end();
    }
    const setup = new pg.Client({ connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, name) });
    await setup.connect();
    try {
      await setup.query('GRANT USAGE, CREATE ON SCHEMA public TO app_migrator');
    } finally {
      await setup.end();
    }
    const migrateBase = process.env.TEST_MIGRATE_DATABASE_URL ?? '';
    const migrator = new pg.Client({ connectionString: databaseUrl(migrateBase, name) });
    await migrator.connect();
    try {
      for (const file of [
        '20261204120000_init/migration.sql',
        '20261204170000_security_fixes/migration.sql',
        '20261204180000_revoke_shop_sessions/migration.sql',
        '20261204190000_guard_session_revoke/migration.sql',
      ]) {
        await migrator.query(readFileSync(path.join(root, 'packages/db/prisma/migrations', file), 'utf8'));
      }
      const shop = new pg.Client({ connectionString: databaseUrl(process.env.DATABASE_URL, name) });
      await shop.connect();
      try {
        const registered = await shop.query(
          `SELECT user_id, business_id FROM app_private.register_owner(
             '+8801741000091', '', 'Upgrade Owner', 'hash', 'Upgrade Shop', 'bn', '[]'::jsonb)`,
        );
        const businessId = registered.rows[0].business_id as string;
        await shop.query('BEGIN');
        await shop.query(`SELECT set_config('app.current_business_id', $1, true)`, [businessId]);
        await shop.query(
          `INSERT INTO products (business_id, name, base_price_poisha) VALUES ($1, 'Visible Before', 1)`,
          [businessId],
        );
        await shop.query('COMMIT');
        await shop.query('BEGIN');
        await shop.query(`SELECT set_config('app.current_business_id', $1, true)`, [businessId]);
        const before = await shop.query(`SELECT name FROM products`);
        expect(before.rows.map((row) => row.name)).toContain('Visible Before');
        await shop.query('COMMIT');
      } finally {
        await shop.end();
      }
      await migrator.query(
        readFileSync(
          path.join(root, 'packages/db/prisma/migrations/20261204200000_auth_boundary/migration.sql'),
          'utf8',
        ),
      );
      const after = new pg.Client({ connectionString: databaseUrl(process.env.DATABASE_URL, name) });
      await after.connect();
      try {
        await expect(after.query(`SELECT app_private.start_session('x', 'h', 'c', '', '')`)).rejects.toThrow(
          /permission denied/i,
        );
        await after.query('BEGIN');
        await after.query(`SELECT set_config('app.current_business_id', $1, true)`, [
          '00000000-0000-0000-0000-000000000099',
        ]);
        expect((await after.query(`SELECT name FROM products`)).rows).toHaveLength(0);
        await after.query('ROLLBACK');
      } finally {
        await after.end();
      }
    } finally {
      await migrator.end();
    }
  });
});
