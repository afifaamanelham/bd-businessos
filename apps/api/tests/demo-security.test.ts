import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request, { type Response } from 'supertest';
import { runWithSession } from '@bd/db';
import { describe, expect, it } from 'vitest';
import { SESSION_TTL_MS } from '../src/config.js';
import { DEMO_PHONES, DEMO_READONLY_CODE, DEMO_SESSION_TTL_MS } from '../src/demo.js';
import { DEMO, DEMO_PASSWORD } from '../src/seed/accounts.js';
import { randomToken, sha256 } from '../src/lib/tokens.js';
import { createProduct } from '../src/services/catalog.service.js';
import type { Actor } from '../src/types.js';
import {
  app,
  cookieHeader,
  csrfOf,
  login,
  registerOwner,
  sessionHash,
  sessionMaxAge,
} from './helpers.js';

function actorFrom(body: { user: { id: string }; business: { id: string } }): Actor {
  return {
    userId: body.user.id,
    businessId: body.business.id,
    role: 'OWNER',
    ip: null,
  };
}

async function withOwner<T>(res: Response, fn: () => Promise<T>) {
  return runWithSession(
    {
      businessId: res.body.business.id as string,
      userId: res.body.user.id as string,
      sessionTokenHash: sessionHash(res),
    },
    fn,
  );
}

describe('public demo', () => {
  it('keeps the database demo phone list aligned with the seed', async () => {
    const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query('SET ROLE app_owner');
      for (const phone of DEMO_PHONES) {
        const row = await admin.query(`SELECT app_private.is_demo_phone($1) AS demo`, [phone]);
        expect(row.rows[0].demo).toBe(true);
      }
      const other = await admin.query(`SELECT app_private.is_demo_phone('+8801711111111') AS demo`);
      expect(other.rows[0].demo).toBe(false);
    } finally {
      await admin.query('RESET ROLE').catch(() => undefined);
      await admin.end();
    }
  });

  it('gives each demo visitor their own short session', async () => {
    const first = request.agent(app);
    const created = await registerOwner(first, await csrfOf(first), {
      phone: DEMO.nobanno.ownerPhone,
      businessName: DEMO.nobanno.businessName,
      name: DEMO.nobanno.ownerName,
    });
    expect(created.status).toBe(201);
    expect(sessionMaxAge(created)).toBe(DEMO_SESSION_TTL_MS / 1000);

    const second = request.agent(app);
    const again = await login(second, await csrfOf(second), DEMO.nobanno.ownerPhone);
    expect(again.status).toBe(200);
    expect(sessionMaxAge(again)).toBe(DEMO_SESSION_TTL_MS / 1000);
    expect((await first.get('/api/auth/me')).status).toBe(200);
    expect((await second.get('/api/auth/me')).status).toBe(200);

    const me = await first.get('/api/auth/me');
    expect(me.body.readOnly).toBe(true);
    expect(me.body.permissions).toContain('products.view');
    expect(me.body.permissions).toContain('dashboard.view');
    expect(me.body.permissions).not.toContain('products.manage');
    expect(me.body.permissions).not.toContain('sales.create');
    expect(me.body.permissions).not.toContain('settings.manage');

    const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query('SET ROLE app_owner');
      const live = await admin.query(
        `SELECT COUNT(*)::int AS n,
                MIN(EXTRACT(EPOCH FROM (s.expires_at - s.created_at))) AS shortest
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE u.phone = $1 AND s.expires_at > now()`,
        [DEMO.nobanno.ownerPhone],
      );
      expect(live.rows[0].n).toBe(2);
      expect(Number(live.rows[0].shortest)).toBeGreaterThan(DEMO_SESSION_TTL_MS / 1000 - 60);
      expect(Number(live.rows[0].shortest)).toBeLessThanOrEqual(DEMO_SESSION_TTL_MS / 1000 + 5);
    } finally {
      await admin.query('RESET ROLE').catch(() => undefined);
      await admin.end();
    }

    const loggedOut = await second
      .post('/api/auth/logout')
      .set('x-csrf-token', again.body.csrfToken as string);
    expect(loggedOut.status).toBe(204);
    expect((await second.get('/api/auth/me')).status).toBe(401);
    expect((await first.get('/api/auth/me')).status).toBe(200);

    const back = await login(second, await csrfOf(second), DEMO.nobanno.ownerPhone);
    expect(back.status).toBe(200);
    expect((await first.get('/api/auth/me')).status).toBe(200);
  });

  it('does not lock the shared demo account after wrong passwords', async () => {
    const owner = request.agent(app);
    const created = await registerOwner(owner, await csrfOf(owner), {
      phone: DEMO.nobanno.manager.phone,
      businessName: 'Nobanno Floor',
      name: DEMO.nobanno.manager.name,
    });
    expect(created.status).toBe(201);

    const attacker = request.agent(app);
    const token = await csrfOf(attacker);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const wrong = await login(attacker, token, DEMO.nobanno.manager.phone, 'wrong-password');
      expect(wrong.status).toBe(401);
    }
    const ok = await login(attacker, token, DEMO.nobanno.manager.phone);
    expect(ok.status).toBe(200);
    expect((await owner.get('/api/auth/me')).status).toBe(200);

    const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query('SET ROLE app_owner');
      const row = await admin.query(
        `SELECT failed_login_count, locked_until
         FROM user_credentials c JOIN users u ON u.id = c.user_id
         WHERE u.phone = $1`,
        [DEMO.nobanno.manager.phone],
      );
      expect(Number(row.rows[0].failed_login_count)).toBe(0);
      expect(row.rows[0].locked_until).toBeNull();
    } finally {
      await admin.query('RESET ROLE').catch(() => undefined);
      await admin.end();
    }
  });

  it('rejects demo writes and keeps the two shops apart', async () => {
    const nobanno = request.agent(app);
    const created = await registerOwner(nobanno, await csrfOf(nobanno), {
      phone: DEMO.nobanno.ownerPhone,
      businessName: DEMO.nobanno.businessName,
      name: DEMO.nobanno.ownerName,
    });
    expect(created.status).toBe(201);
    const csrf = created.body.csrfToken as string;
    const actor = actorFrom(created.body);
    const scarf = await withOwner(created, () =>
      createProduct(actor, {
        name: 'Nobanno Scarf',
        basePricePoisha: 850000,
        sizes: ['Free'],
        colours: ['Red'],
      }),
    );

    const rang = request.agent(app);
    const rangCreated = await registerOwner(rang, await csrfOf(rang), {
      phone: DEMO.rangdhanu.ownerPhone,
      businessName: DEMO.rangdhanu.businessName,
      name: DEMO.rangdhanu.ownerName,
    });
    expect(rangCreated.status).toBe(201);
    const rangActor = actorFrom(rangCreated.body);
    await withOwner(rangCreated, () =>
      createProduct(rangActor, {
        name: 'Rangdhanu Shawl',
        basePricePoisha: 540000,
        sizes: ['Free'],
        colours: ['Green'],
      }),
    );

    const nobannoProducts = await nobanno.get('/api/products');
    const rangProducts = await rang.get('/api/products');
    expect(nobannoProducts.status).toBe(200);
    expect(rangProducts.status).toBe(200);
    expect(nobannoProducts.body.products.map((row: { name: string }) => row.name)).toEqual([
      'Nobanno Scarf',
    ]);
    expect(rangProducts.body.products.map((row: { name: string }) => row.name)).toEqual([
      'Rangdhanu Shawl',
    ]);
    const hidden = await rang.get(`/api/products/${scarf.id}`);
    expect(hidden.status).toBe(404);

    const crossed = await nobanno
      .post('/api/auth/session/business')
      .set('x-csrf-token', csrf)
      .send({ businessId: rangCreated.body.business.id });
    expect(crossed.status).toBe(403);

    const writes: Array<{ method: 'post' | 'patch'; url: string; body?: unknown }> = [
      {
        method: 'post',
        url: '/api/auth/change-password',
        body: { currentPassword: DEMO_PASSWORD, newPassword: 'OtherPass!123' },
      },
      {
        method: 'post',
        url: '/api/products',
        body: { name: 'Extra Saree', basePricePoisha: 1000, sizes: ['Free'], colours: ['Red'] },
      },
      { method: 'post', url: '/api/customers', body: { name: 'Rahima Khatun' } },
      {
        method: 'patch',
        url: `/api/customers/${randomUUID()}`,
        body: { name: 'Changed Name' },
      },
      {
        method: 'post',
        url: '/api/members',
        body: {
          name: 'New Cashier',
          phone: '01611112222',
          role: 'STAFF',
          temporaryPassword: 'TempPass!123',
        },
      },
      { method: 'post', url: `/api/members/${randomUUID()}/reset-password` },
      { method: 'patch', url: '/api/settings', body: { city: 'Sylhet' } },
      {
        method: 'post',
        url: '/api/inventory/adjustments',
        body: {
          idempotencyKey: randomUUID(),
          variantId: randomUUID(),
          type: 'ADJUSTMENT',
          quantity: 1,
          reason: 'Should be rejected',
        },
      },
      {
        method: 'post',
        url: '/api/sales',
        body: {
          idempotencyKey: randomUUID(),
          items: [{ variantId: randomUUID(), quantity: 1 }],
          paymentMethod: 'CASH',
          paidPoisha: 100,
        },
      },
    ];
    for (const write of writes) {
      const sent = nobanno[write.method](write.url).set('x-csrf-token', csrf);
      const res = write.body === undefined ? await sent : await sent.send(write.body);
      expect(res.status, write.url).toBe(403);
      expect(res.body.error.code, write.url).toBe(DEMO_READONLY_CODE);
    }

    const anon = request.agent(app);
    const anonCsrf = await csrfOf(anon);
    const recovered = await anon.post('/api/auth/recover').set('x-csrf-token', anonCsrf).send({
      phone: DEMO.nobanno.ownerPhone,
      recoveryCode: created.body.recoveryCodes[0],
      newPassword: 'OtherPass!123',
    });
    expect(recovered.status).toBe(403);
    expect(recovered.body.error.code).toBe(DEMO_READONLY_CODE);

    const resetToken = randomToken();
    const adminToken = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await adminToken.connect();
    try {
      await adminToken.query('SET ROLE app_owner');
      await adminToken.query(
        `INSERT INTO password_reset_tokens (business_id, user_id, token_hash, expires_at, created_by_id)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '10 minutes', $2::uuid)`,
        [created.body.business.id, created.body.user.id, sha256(resetToken)],
      );
    } finally {
      await adminToken.query('RESET ROLE').catch(() => undefined);
      await adminToken.end();
    }
    const reset = await anon.post('/api/auth/reset-password').set('x-csrf-token', anonCsrf).send({
      token: resetToken,
      newPassword: 'OtherPass!123',
    });
    expect(reset.status).toBe(403);
    expect(reset.body.error.code).toBe(DEMO_READONLY_CODE);

    const again = request.agent(app);
    const still = await login(again, await csrfOf(again), DEMO.nobanno.ownerPhone);
    expect(still.status).toBe(200);
    const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query('SET ROLE app_owner');
      const codes = await admin.query(
        `SELECT used_at FROM recovery_codes c JOIN users u ON u.id = c.user_id WHERE u.phone = $1`,
        [DEMO.nobanno.ownerPhone],
      );
      expect(codes.rows.every((row) => row.used_at === null)).toBe(true);
    } finally {
      await admin.query('RESET ROLE').catch(() => undefined);
      await admin.end();
    }
  });

  it('keeps normal shop permissions and one active login', async () => {
    const owner = request.agent(app);
    const created = await registerOwner(owner, await csrfOf(owner), {
      phone: '01788887777',
      businessName: 'Real Boutique',
      name: 'Shop Owner',
    });
    expect(created.status).toBe(201);
    expect(sessionMaxAge(created)).toBe(SESSION_TTL_MS / 1000);
    const csrf = created.body.csrfToken as string;
    const me = await owner.get('/api/auth/me');
    expect(me.body.readOnly).toBe(false);
    expect(me.body.permissions).toContain('products.manage');
    expect(me.body.permissions).toContain('sales.create');
    expect(me.body.permissions).toContain('members.manage');

    const product = await owner
      .post('/api/products')
      .set('x-csrf-token', csrf)
      .send({
        name: 'Real Scarf',
        basePricePoisha: 10000,
        sizes: ['Free'],
        colours: ['Blue'],
      });
    expect(product.status).toBe(201);
    const variantId = product.body.product.variants[0].id as string;
    const customer = await owner
      .post('/api/customers')
      .set('x-csrf-token', csrf)
      .send({ name: 'Rahima Khatun' });
    expect(customer.status).toBe(201);
    const stock = await owner.post('/api/inventory/adjustments').set('x-csrf-token', csrf).send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 5,
      unitCostPoisha: 4000,
      reason: 'Opening count',
    });
    expect(stock.status).toBe(201);
    const sale = await owner
      .post('/api/sales')
      .set('x-csrf-token', csrf)
      .send({
        idempotencyKey: randomUUID(),
        items: [{ variantId, quantity: 1 }],
        paymentMethod: 'CASH',
        paidPoisha: 10000,
      });
    expect(sale.status).toBe(201);
    const settings = await owner
      .patch('/api/settings')
      .set('x-csrf-token', csrf)
      .send({ city: 'Dhaka' });
    expect(settings.status).toBe(200);
    const staff = await owner.post('/api/members').set('x-csrf-token', csrf).send({
      name: 'Counter Cashier',
      phone: '01612345678',
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(staff.status).toBe(201);

    const other = request.agent(app);
    const second = await login(other, await csrfOf(other), '01788887777');
    expect(second.status).toBe(200);
    expect((await owner.get('/api/auth/me')).status).toBe(401);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    expect(cookieHeader(created)).not.toBe(cookieHeader(second));
  });
});
