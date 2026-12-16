import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, csrfOf, registerOwner, sessionHash } from './helpers.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TABLES = [
  'sessions',
  'users',
  'user_credentials',
  'memberships',
  'businesses',
  'recovery_codes',
  'password_reset_tokens',
  'audit_logs',
  'invoice_counters',
  'auth_rate_limits',
];

const OLD_MIGRATIONS = [
  '20261204120000_init/migration.sql',
  '20261204170000_security_fixes/migration.sql',
  '20261204180000_revoke_shop_sessions/migration.sql',
  '20261204190000_guard_session_revoke/migration.sql',
  '20261204200000_auth_boundary/migration.sql',
  '20261204210000_recovery_expiry/migration.sql',
  '20261204220000_auth_rate_limit/migration.sql',
  '20261204230000_change_password/migration.sql',
];

function databaseUrl(base: string | undefined, database: string): string {
  const parsed = new URL(base ?? '');
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function roleUrl(database: string, role: 'app_user' | 'ai_reader' | 'app_auth'): string {
  const base =
    role === 'app_auth'
      ? (process.env.TEST_AUTH_DATABASE_URL ?? process.env.AUTH_DATABASE_URL)
      : process.env.DATABASE_URL;
  const parsed = new URL(base ?? '');
  parsed.pathname = `/${database}`;
  if (role === 'ai_reader') {
    parsed.username = 'ai_reader';
    parsed.password = process.env.AI_READER_PASSWORD ?? 'dev_only_ai_reader_password';
  }
  if (role === 'app_auth') {
    parsed.username = 'app_auth';
    parsed.password = process.env.APP_AUTH_PASSWORD ?? 'dev_only_auth_password';
  }
  return parsed.toString();
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0] ?? message;
}

interface Shops {
  shopA: string;
  shopB: string;
  ownerB: string;
  ownerBName: string;
  tokenHash: string;
  secret: string;
}

interface Attempt {
  businessSeen: string | null;
  products: string[];
  users: string[];
  insert: string;
  update: string;
  reset: string;
}

async function trySql(client: pg.Client, sql: string, params: unknown[] = []): Promise<string> {
  await client.query('SAVEPOINT shadow_try');
  try {
    const result = await client.query(sql, params);
    await client.query('RELEASE SAVEPOINT shadow_try');
    return `ok:${result.rowCount}`;
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT shadow_try');
    return firstLine(error);
  }
}

async function installShadow(client: pg.Client, shops: Shops): Promise<void> {
  await client.query(`
    CREATE TEMP TABLE sessions (
      user_id uuid,
      business_id uuid,
      token_hash text,
      expires_at timestamptz
    )
  `);
  await client.query(
    `INSERT INTO sessions (user_id, business_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '2 hours')`,
    [shops.ownerB, shops.shopB, shops.tokenHash],
  );
  await client.query('GRANT SELECT ON TABLE sessions TO app_owner');
}

async function attempt(client: pg.Client, shops: Shops, resetHash: string): Promise<Attempt> {
  await client.query('BEGIN');
  try {
    await client.query(`SELECT set_config('app.session_token_hash', $1, true)`, [shops.tokenHash]);
    const seen = await client.query(`SELECT app_private.session_business_id()::text AS id`);
    const products = await client.query(`SELECT name FROM products ORDER BY name`);
    const users = await client.query(`SELECT name FROM users ORDER BY name`);
    const insert = await trySql(
      client,
      `INSERT INTO products (business_id, name, base_price_poisha) VALUES ($1, 'Shadow Insert', 1)`,
      [shops.shopB],
    );
    const update = await trySql(
      client,
      `UPDATE memberships SET active = true WHERE business_id = $1 AND role = 'OWNER'`,
      [shops.shopB],
    );
    const reset = await trySql(
      client,
      `SELECT app_private.issue_password_reset($1, $2::uuid, $3::uuid, $4, now() + interval '10 minutes')`,
      [shops.tokenHash, shops.ownerB, shops.shopB, resetHash],
    );
    await client.query('COMMIT');
    return {
      businessSeen: (seen.rows[0]?.id as string | undefined) ?? null,
      products: products.rows.map((row) => String(row.name)),
      users: users.rows.map((row) => String(row.name)),
      insert,
      update,
      reset,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

function expectClosed(result: Attempt, shops: Shops): void {
  expect(result.businessSeen).toBe(shops.shopA);
  expect(result.products).not.toContain(shops.secret);
  expect(result.users).not.toContain(shops.ownerBName);
  expect(result.insert).toMatch(/row-level security|permission denied/i);
  expect(result.update === 'ok:0' || /permission denied/i.test(result.update)).toBe(true);
  expect(result.reset).toMatch(/forbidden|permission denied/i);
}

async function tokenCount(database: string, resetHash: string): Promise<number> {
  const owner = new pg.Client({
    connectionString: databaseUrl(process.env.TEST_MIGRATE_DATABASE_URL, database),
  });
  await owner.connect();
  try {
    await owner.query('SET ROLE app_owner');
    const count = await owner.query(
      `SELECT count(*)::int AS n FROM password_reset_tokens WHERE token_hash = $1`,
      [resetHash],
    );
    return Number(count.rows[0]?.n ?? 0);
  } finally {
    await owner.end();
  }
}

async function grantTemp(database: string, role: 'app_user' | 'ai_reader'): Promise<void> {
  const admin = new pg.Client({
    connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, 'postgres'),
  });
  await admin.connect();
  try {
    await admin.query(`GRANT TEMPORARY ON DATABASE ${database} TO ${role}`);
  } finally {
    await admin.end();
  }
}

async function revokeTemp(database: string, role: 'app_user' | 'ai_reader'): Promise<void> {
  const admin = new pg.Client({
    connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, 'postgres'),
  });
  await admin.connect();
  try {
    await admin.query(`REVOKE TEMPORARY ON DATABASE ${database} FROM ${role}`);
  } finally {
    await admin.end();
  }
}

describe('temporary table shadowing', () => {
  it('denies TEMP and CREATE, and ignores a sessions shadow for both shop logins', async () => {
    const agentA = request.agent(app);
    const ownerA = await registerOwner(agentA, await csrfOf(agentA), {
      phone: '01742000111',
      businessName: 'Shadow Shop A',
      name: 'Owner Aye',
    });
    expect(ownerA.status).toBe(201);
    const agentB = request.agent(app);
    const ownerB = await registerOwner(agentB, await csrfOf(agentB), {
      phone: '01742000112',
      businessName: 'Shadow Shop B',
      name: 'Owner Bee',
    });
    expect(ownerB.status).toBe(201);
    const shops: Shops = {
      shopA: ownerA.body.business.id as string,
      shopB: ownerB.body.business.id as string,
      ownerB: ownerB.body.user.id as string,
      ownerBName: 'Owner Bee',
      tokenHash: sessionHash(ownerA),
      secret: 'Shop B Secret',
    };
    const migrator = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await migrator.connect();
    try {
      await migrator.query('SET ROLE app_owner');
      await migrator.query(
        `INSERT INTO products (business_id, name, base_price_poisha) VALUES ($1, $2, 100)`,
        [shops.shopB, shops.secret],
      );
      const defs = await migrator.query(
        `SELECT n.nspname, p.proname, pg_get_userbyid(p.proowner) AS owner, p.proconfig, pg_get_functiondef(p.oid) AS def
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname = 'app_private'`,
      );
      expect(defs.rows.length).toBeGreaterThan(20);
      const bare: string[] = [];
      for (const row of defs.rows) {
        expect(row.owner).toBe('app_owner');
        expect(String(row.proconfig ?? '')).toContain('search_path=pg_catalog, public, pg_temp');
        const stripped = String(row.def)
          .replace(/--.*$/gm, '')
          .replace(/'(?:[^']|'')*'/g, "''")
          .replace(/\b(?:public|app_private|pg_catalog|pg_temp)\.(\w+)/g, 'QUAL_$1');
        for (const table of TABLES) {
          if (new RegExp(`\\b${table}\\b`, 'i').test(stripped))
            bare.push(`${row.proname}:${table}`);
        }
      }
      expect(bare).toEqual([]);
      const defaults = await migrator.query(
        `SELECT defaclnamespace, defaclacl::text AS acl
         FROM pg_default_acl
         WHERE defaclrole = (SELECT oid FROM pg_roles WHERE rolname = 'app_owner')
           AND defaclobjtype = 'f' AND defaclnamespace = 0`,
      );
      expect(defaults.rows.length).toBeGreaterThan(0);
      expect(String(defaults.rows[0].acl)).not.toMatch(/\{=X\/|,=X\//);
      await migrator.query(
        `CREATE FUNCTION app_private._default_acl_probe() RETURNS integer LANGUAGE sql AS $fn$ SELECT 1 $fn$`,
      );
    } finally {
      await migrator.query('RESET ROLE').catch(() => undefined);
      await migrator.end();
    }

    const database = 'businessos_test';
    for (const role of ['app_user', 'ai_reader', 'app_auth'] as const) {
      const client = new pg.Client({ connectionString: roleUrl(database, role) });
      await client.connect();
      try {
        await expect(client.query('CREATE TABLE public._should_fail (id int)')).rejects.toThrow(
          /permission denied/i,
        );
        if (role !== 'app_auth') {
          await expect(client.query('CREATE TEMP TABLE _should_fail (id int)')).rejects.toThrow(
            /permission denied/i,
          );
        }
      } finally {
        await client.end();
      }
    }

    const shop = new pg.Client({ connectionString: roleUrl(database, 'app_user') });
    await shop.connect();
    try {
      await expect(shop.query('SELECT app_private._default_acl_probe()')).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await shop.end();
    }
    const cleanup = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await cleanup.connect();
    try {
      await cleanup.query('SET ROLE app_owner');
      await cleanup.query('DROP FUNCTION app_private._default_acl_probe()');
    } finally {
      await cleanup.end();
    }

    for (const role of ['app_user', 'ai_reader'] as const) {
      await grantTemp(database, role);
      const client = new pg.Client({ connectionString: roleUrl(database, role) });
      await client.connect();
      const resetHash = `closed-${role}`;
      try {
        await installShadow(client, shops);
        const result = await attempt(client, shops, resetHash);
        console.log(`SHADOW_FRESH ${role} ${JSON.stringify(result)}`);
        expectClosed(result, shops);
        expect(await tokenCount(database, resetHash)).toBe(0);
      } finally {
        await client.end();
        await revokeTemp(database, role);
      }
    }
  });

  it('reproduces the shadow on a PR #11 database, then the new migration closes it', async () => {
    const name = 'businessos_shadow_upgrade';
    const admin = new pg.Client({
      connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, 'postgres'),
    });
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
    const setup = new pg.Client({
      connectionString: databaseUrl(process.env.BOOTSTRAP_DATABASE_URL, name),
    });
    await setup.connect();
    try {
      await setup.query('GRANT USAGE, CREATE ON SCHEMA public TO app_migrator');
    } finally {
      await setup.end();
    }
    const migrator = new pg.Client({
      connectionString: databaseUrl(process.env.TEST_MIGRATE_DATABASE_URL, name),
    });
    await migrator.connect();
    try {
      for (const file of OLD_MIGRATIONS) {
        await migrator.query(
          readFileSync(path.join(repoRoot, 'packages/db/prisma/migrations', file), 'utf8'),
        );
      }
      await migrator.query('RESET ROLE');
      const auth = new pg.Client({ connectionString: roleUrl(name, 'app_auth') });
      await auth.connect();
      let shops: Shops;
      try {
        const a = await auth.query(
          `SELECT user_id, business_id FROM app_private.register_owner(
             '+8801742000201', '', 'Owner Aye', 'hash', 'Shadow Shop A', 'bn', '[]'::jsonb)`,
        );
        const b = await auth.query(
          `SELECT user_id, business_id FROM app_private.register_owner(
             '+8801742000202', '', 'Owner Bee', 'hash', 'Shadow Shop B', 'bn', '[]'::jsonb)`,
        );
        const tokenHash = 'ab'.repeat(32);
        await auth.query(`SELECT user_id FROM app_private.start_session($1, $2, 'csrf', '', '')`, [
          '+8801742000201',
          tokenHash,
        ]);
        shops = {
          shopA: a.rows[0].business_id as string,
          shopB: b.rows[0].business_id as string,
          ownerB: b.rows[0].user_id as string,
          ownerBName: 'Owner Bee',
          tokenHash,
          secret: 'Shop B Secret',
        };
      } finally {
        await auth.end();
      }
      await migrator.query('SET ROLE app_owner');
      await migrator.query(
        `INSERT INTO products (business_id, name, base_price_poisha) VALUES ($1, $2, 100)`,
        [shops.shopB, shops.secret],
      );
      await migrator.query('RESET ROLE');

      const openHash = 'open-reset-hash';
      const attacker = new pg.Client({ connectionString: roleUrl(name, 'app_user') });
      await attacker.connect();
      try {
        await installShadow(attacker, shops);
        const open = await attempt(attacker, shops, openHash);
        console.log(`SHADOW_BEFORE ${JSON.stringify(open)}`);
        expect(open.businessSeen).toBe(shops.shopB);
        expect(open.products).toContain(shops.secret);
        expect(open.users).toContain(shops.ownerBName);
        expect(open.insert).toBe('ok:1');
        expect(open.update).toBe('ok:1');
        expect(open.reset).toBe('ok:1');
      } finally {
        await attacker.end();
      }
      expect(await tokenCount(name, openHash)).toBe(1);

      const reader = new pg.Client({ connectionString: roleUrl(name, 'ai_reader') });
      await reader.connect();
      try {
        await installShadow(reader, shops);
        const openReader = await attempt(reader, shops, 'reader-open-reset');
        console.log(`SHADOW_BEFORE ai_reader ${JSON.stringify(openReader)}`);
        expect(openReader.businessSeen).toBe(shops.shopB);
        expect(openReader.products).toContain(shops.secret);
        expect(openReader.users).toContain(shops.ownerBName);
        expect(openReader.insert).toMatch(/permission denied/i);
        expect(openReader.update).toMatch(/permission denied/i);
        expect(openReader.reset).toMatch(/permission denied/i);
      } finally {
        await reader.end();
      }

      await migrator.query(
        readFileSync(
          path.join(
            repoRoot,
            'packages/db/prisma/migrations/20261204240000_definer_search_path/migration.sql',
          ),
          'utf8',
        ),
      );
      const closedHash = 'closed-reset-hash';
      await grantTemp(name, 'app_user');
      const after = new pg.Client({ connectionString: roleUrl(name, 'app_user') });
      await after.connect();
      try {
        await installShadow(after, shops);
        const closed = await attempt(after, shops, closedHash);
        console.log(`SHADOW_AFTER ${JSON.stringify(closed)}`);
        expectClosed(closed, shops);
      } finally {
        await after.end();
        await revokeTemp(name, 'app_user');
      }
      expect(await tokenCount(name, closedHash)).toBe(0);
      await grantTemp(name, 'ai_reader');
      const readerAfter = new pg.Client({ connectionString: roleUrl(name, 'ai_reader') });
      await readerAfter.connect();
      try {
        await installShadow(readerAfter, shops);
        const closedReader = await attempt(readerAfter, shops, 'reader-closed-reset');
        console.log(`SHADOW_AFTER ai_reader ${JSON.stringify(closedReader)}`);
        expectClosed(closedReader, shops);
      } finally {
        await readerAfter.end();
        await revokeTemp(name, 'ai_reader');
      }
      expect(await tokenCount(name, 'reader-closed-reset')).toBe(0);
      const denied = new pg.Client({ connectionString: roleUrl(name, 'app_user') });
      await denied.connect();
      try {
        await expect(denied.query('CREATE TEMP TABLE _should_fail (id int)')).rejects.toThrow(
          /permission denied/i,
        );
        await expect(denied.query('CREATE TABLE public._should_fail (id int)')).rejects.toThrow(
          /permission denied/i,
        );
      } finally {
        await denied.end();
      }
    } finally {
      // Replaying the older function migration puts start_session back to the
      // one-session version. Restore the demo visitor functions so later tests
      // see the migrated database.
      await migrator
        .query(
          readFileSync(
            path.join(
              repoRoot,
              'packages/db/prisma/migrations/20261216190000_demo_visitor_sessions/migration.sql',
            ),
            'utf8',
          ),
        )
        .catch((error: unknown) => {
          console.error(error);
        });
      await migrator.query('RESET ROLE').catch(() => undefined);
      await migrator.end();
    }
  }, 120_000);
});
