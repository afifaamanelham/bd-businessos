import request from 'supertest';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { app, csrfOf, registerOwner, sessionHash } from './helpers.js';

describe('tenant isolation', () => {
  it('hides shop A from shop B and from a connection with no shop selected', async () => {
    const shopA = request.agent(app);
    const createdA = await registerOwner(shopA, await csrfOf(shopA), {
      phone: '01770000001',
      businessName: 'Shop A',
    });
    const product = await shopA
      .post('/api/products')
      .set('x-csrf-token', createdA.body.csrfToken)
      .send({
        name: 'Secret Saree',
        basePricePoisha: 100000,
        sizes: ['Free'],
        colours: ['Red'],
        defaultCostPoisha: 50000,
      });
    expect(product.status).toBe(201);
    const productId = product.body.product.id as string;
    const businessA = createdA.body.business.id as string;

    const shopB = request.agent(app);
    const createdB = await registerOwner(shopB, await csrfOf(shopB), {
      phone: '01770000002',
      businessName: 'Shop B',
    });
    const list = await shopB.get('/api/products');
    expect(list.status).toBe(200);
    expect(list.body.products).toEqual([]);
    const stolen = await shopB.get(`/api/products/${productId}`);
    expect(stolen.status).toBe(404);
    const renamed = await shopB
      .patch(`/api/products/${productId}`)
      .set('x-csrf-token', createdB.body.csrfToken)
      .send({ name: 'Stolen' });
    expect(renamed.status).toBe(404);

    const businessB = createdB.body.business.id as string;
    const appUser = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await appUser.connect();
    try {
      const role = await appUser.query(
        `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`,
      );
      expect(role.rows[0].rolbypassrls).toBe(false);
      expect(role.rows[0].rolsuper).toBe(false);

      await appUser.query('BEGIN');
      const none = await appUser.query('SELECT id FROM products');
      expect(none.rows).toHaveLength(0);
      await expect(
        appUser.query(
          `INSERT INTO products (business_id, name, base_price_poisha) VALUES ($1, 'Nope', 1)`,
          [businessA],
        ),
      ).rejects.toThrow();
      await appUser.query('ROLLBACK');

      await appUser.query('BEGIN');
      await appUser.query(`SELECT set_config('app.current_business_id', $1, true)`, [businessA]);
      await appUser.query(`SELECT set_config('app.current_user_id', $1, true)`, [createdA.body.user.id]);
      const forged = await appUser.query('SELECT id FROM products');
      expect(forged.rows).toHaveLength(0);
      await appUser.query('ROLLBACK');
      await appUser.query('BEGIN');
      await appUser.query(`SELECT set_config('app.session_token_hash', $1, true)`, [sessionHash(createdA)]);
      const visible = await appUser.query('SELECT id, name FROM products');
      expect(visible.rows.map((row) => row.id)).toContain(productId);
      await expect(
        appUser.query(
          `INSERT INTO products (business_id, name, base_price_poisha) VALUES ($1, 'Other shop', 1)`,
          [businessB],
        ),
      ).rejects.toThrow();
      await appUser.query('ROLLBACK');

      const productB = await shopB
        .post('/api/products')
        .set('x-csrf-token', createdB.body.csrfToken)
        .send({
          name: 'Shop B Kurti',
          basePricePoisha: 70000,
          sizes: ['M'],
          colours: ['Blue'],
          defaultCostPoisha: 30000,
        });
      expect(productB.status).toBe(201);

      await appUser.query('BEGIN');
      await appUser.query(`SELECT set_config('app.session_token_hash', $1, true)`, [sessionHash(createdA)]);
      await expect(
        appUser.query(
          `INSERT INTO product_variants
             (business_id, product_id, size, colour, sku, selling_price_poisha, cost_price_poisha)
           VALUES ($1, $2, 'M', 'Red', 'CROSS-SHOP', 1, 1)`,
          [businessA, productB.body.product.id],
        ),
      ).rejects.toThrow(/foreign key/i);
      await appUser.query('ROLLBACK');

      await appUser.query('BEGIN');
      await appUser.query(`SELECT set_config('app.session_token_hash', $1, true)`, [sessionHash(createdB)]);
      const hidden = await appUser.query('SELECT id FROM products WHERE id = $1', [productId]);
      expect(hidden.rows).toHaveLength(0);
      await appUser.query('ROLLBACK');

      await expect(appUser.query('UPDATE stock_movements SET quantity = 0')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(appUser.query('DELETE FROM payments')).rejects.toThrow(/permission denied/i);
      await expect(appUser.query('UPDATE sales SET total_poisha = 0')).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await appUser.end();
    }

    const adminUrl = process.env.TEST_MIGRATE_DATABASE_URL;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      // The table owner no longer bypasses row level security. With the shop
      // selected, the row is visible and the append-only trigger still rejects
      // the change. Without a shop, the same statement would touch zero rows.
      // The setting is session-level so a rejected statement does not hide it.
      await expect(admin.query('SELECT id FROM products')).rejects.toThrow(/permission denied/i);
      await admin.query('SET ROLE app_owner');
      const inserted = await admin.query(
        `INSERT INTO stock_movements (business_id, variant_id, type, quantity, reason)
         SELECT business_id, id, 'ADJUSTMENT', 1, 'trigger check'
         FROM product_variants WHERE business_id = $1 LIMIT 1`,
        [businessA],
      );
      expect(inserted.rowCount).toBe(1);
      await expect(admin.query('UPDATE stock_movements SET quantity = 2')).rejects.toThrow(
        /append-only/i,
      );
      await expect(admin.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/i);
    } finally {
      await admin.end();
    }

    const readerUrl = new URL(process.env.DATABASE_URL ?? '');
    readerUrl.username = 'ai_reader';
    readerUrl.password = process.env.AI_READER_PASSWORD ?? 'dev_only_ai_reader_password';
    const reader = new pg.Client({ connectionString: readerUrl.toString() });
    await reader.connect();
    try {
      const flags = await reader.query(
        `SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      );
      expect(flags.rows[0].rolbypassrls).toBe(false);
      await reader.query('BEGIN');
      const rows = await reader.query('SELECT id FROM products');
      expect(rows.rows).toHaveLength(0);
      await reader.query('ROLLBACK');
      await expect(reader.query(`INSERT INTO categories (business_id, name) VALUES ($1, 'x')`, [businessA])).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await reader.end();
    }
  });

  it('does not let a cashier grant themselves owner through the database', async () => {
    const ownerAgent = request.agent(app);
    const created = await registerOwner(ownerAgent, await csrfOf(ownerAgent), {
      phone: '01780000001',
      businessName: 'Role Shop',
    });
    const added = await ownerAgent
      .post('/api/members')
      .set('x-csrf-token', created.body.csrfToken)
      .send({
        name: 'Cashier',
        phone: '01880000001',
        role: 'STAFF',
        temporaryPassword: 'Cashier!123',
      });
    const staffLogin = request.agent(app);
    const staffCsrf = await csrfOf(staffLogin);
    const staff = await staffLogin
      .post('/api/auth/login')
      .set('x-csrf-token', staffCsrf)
      .send({ phone: '01880000001', password: 'Cashier!123' });
    const me = await staffLogin.get('/api/auth/me');
    const staffUserId = me.body.user.id as string;
    const businessId = created.body.business.id as string;

    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_business_id', $1, true)`, [businessId]);
      await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [staffUserId]);
      // A cashier cannot see membership rows for update, so the change touches nothing.
      const updated = await client.query(
        `UPDATE memberships SET role = 'OWNER' WHERE user_id = $1`,
        [staffUserId],
      );
      expect(updated.rowCount).toBe(0);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }

    const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query('SET ROLE app_owner');
      const role = await admin.query(
        `SELECT role::text AS role FROM memberships WHERE user_id = $1 AND business_id = $2`,
        [staffUserId, businessId],
      );
      expect(role.rows[0]?.role).toBe('STAFF');
    } finally {
      await admin.end();
    }
    expect(added.status).toBe(201);
    expect(staff.status).toBe(200);
  });

  it('does not let app_migrator bypass shop rules when no shop is selected', async () => {
    const shop = request.agent(app);
    const created = await registerOwner(shop, await csrfOf(shop), {
      phone: '01770000021',
      businessName: 'Migrator Probe',
    });
    const product = await shop
      .post('/api/products')
      .set('x-csrf-token', created.body.csrfToken)
      .send({
        name: 'Hidden From Migrator',
        basePricePoisha: 1000,
        sizes: ['Free'],
        colours: ['Red'],
        defaultCostPoisha: 100,
      });
    expect(product.status).toBe(201);

    const migrator = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await migrator.connect();
    try {
      const role = await migrator.query(
        `SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`,
      );
      expect(role.rows[0].rolname).toBe('app_migrator');
      expect(role.rows[0].rolbypassrls).toBe(false);
      expect(role.rows[0].rolsuper).toBe(false);
      await expect(migrator.query('SELECT id FROM products')).rejects.toThrow(/permission denied/i);
      await expect(migrator.query('SELECT id FROM sales')).rejects.toThrow(/permission denied/i);
      await expect(migrator.query('SELECT id FROM users')).rejects.toThrow(/permission denied/i);
      await expect(migrator.query('SELECT password_hash FROM user_credentials')).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await migrator.end();
    }
  });
});
