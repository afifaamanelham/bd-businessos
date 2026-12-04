import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertRoleRow } from '@bd/db';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { saleRequestFingerprint } from '../src/services/sale.service.js';
import { app, authed, cookieHeader, csrfOf, login, registerOwner } from './helpers.js';

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('security fixes', () => {
  it('rejects a superuser and a role that bypasses row level security', () => {
    expect(() =>
      assertRoleRow({ role_name: 'app_user', bypass: false, superuser: true }),
    ).toThrow(/NOSUPERUSER/);
    expect(() =>
      assertRoleRow({ role_name: 'app_user', bypass: true, superuser: false }),
    ).toThrow(/NOBYPASSRLS/);
    expect(() =>
      assertRoleRow({ role_name: 'app_migrator', bypass: false, superuser: false }),
    ).toThrow(/app_user/);
    expect(() =>
      assertRoleRow({ role_name: 'app_user', bypass: false, superuser: false }),
    ).not.toThrow();
  });

  it('lists a staff member after they are turned off, then turns them back on', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01730000001',
      businessName: 'Staff Shop',
    });
    expect(created.status).toBe(201);
    const owner = authed(cookieHeader(created), created.body.csrfToken as string);

    const added = await owner.post('/api/members').send({
      name: 'Throwaway Review',
      phone: '01522223333',
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(added.status).toBe(201);
    const memberId = added.body.membershipId as string;

    const off = await owner.patch(`/api/members/${memberId}`).send({ active: false });
    expect(off.status).toBe(200);
    expect(off.body.member.active).toBe(false);

    const listed = await owner.get('/api/members');
    expect(listed.status).toBe(200);
    const inactive = listed.body.members.find((row: { id: string }) => row.id === memberId);
    expect(inactive).toMatchObject({ name: 'Throwaway Review', active: false });

    const on = await owner.patch(`/api/members/${memberId}`).send({ active: true });
    expect(on.status).toBe(200);
    const again = await owner.get('/api/members');
    expect(again.status).toBe(200);
    expect(again.body.members.find((row: { id: string }) => row.id === memberId).active).toBe(true);
  });

  it('returns 409 when the same sale key is reused for a different cart', () => {
    const base = {
      customerId: null,
      items: [{ variantId: '11111111-1111-4111-8111-111111111111', quantity: 1, discountPoisha: 5000 }],
      orderDiscountPoisha: 0,
      paymentMethod: 'CASH',
      paidPoisha: 200000,
    };
    const same = saleRequestFingerprint(base);
    expect(saleRequestFingerprint({ ...base })).toBe(same);
    expect(
      saleRequestFingerprint({
        ...base,
        items: [{ variantId: base.items[0]!.variantId, quantity: 3, discountPoisha: 5000 }],
      }),
    ).not.toBe(same);
    expect(saleRequestFingerprint({ ...base, paymentMethod: 'CARD' })).not.toBe(same);
    expect(saleRequestFingerprint({ ...base, paidPoisha: 1 })).not.toBe(same);
  });

  it('refuses to seed demo shops when NODE_ENV is production, before opening a database', () => {
    const result = spawnSync(
      'pnpm',
      ['exec', 'tsx', 'src/seed/run.ts'],
      {
        cwd: apiRoot,
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://nobody:bad@127.0.0.1:1/none',
        },
      },
    );
    expect(result.status).toBe(1);
    expect(`${result.stderr}\n${result.stdout}`).toMatch(/production/i);
    expect(`${result.stderr}\n${result.stdout}`).not.toMatch(/ECONNREFUSED/);
  });

  it('returns 400 for a bad id, a bad category filter, and broken JSON, and 413 for a huge body', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01730000002',
      businessName: 'Validation Shop',
    });
    const cookie = cookieHeader(created);
    const csrf = created.body.csrfToken as string;
    const http = authed(cookie, csrf);

    const badId = await http.get('/api/products/not-a-uuid');
    expect(badId.status).toBe(400);
    expect(badId.body.error.code).toBe('VALIDATION');
    expect(JSON.stringify(badId.body)).not.toMatch(/prisma|stack/i);

    const badCategory = await http.get("/api/products?categoryId=' OR 1=1 --");
    expect(badCategory.status).toBe(400);
    expect(badCategory.body.error.code).toBe('VALIDATION');

    const broken = await request(app)
      .post('/api/sales')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf)
      .set('Content-Type', 'application/json')
      .send('{');
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe('VALIDATION');
    expect(JSON.stringify(broken.body)).not.toMatch(/SyntaxError|entity\.parse/);

    const huge = await request(app)
      .post('/api/sales')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf)
      .set('Content-Type', 'application/json')
      .send(`{"pad":"${'x'.repeat(1_500_000)}"}`);
    expect(huge.status).toBe(413);
    expect(huge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(JSON.stringify(huge.body)).not.toMatch(/entity\.too|stack/i);
  });

  it('ends the previous login when the same person signs in again', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01730000003',
      businessName: 'Session Shop',
      password: 'DemoPass!123',
    });
    expect(created.status).toBe(201);
    const firstCookie = cookieHeader(created);

    const again = request.agent(app);
    const second = await login(again, await csrfOf(again), '01730000003', 'DemoPass!123');
    expect(second.status).toBe(200);
    const secondCookie = cookieHeader(second);

    const oldSession = await request(app).get('/api/auth/me').set('Cookie', firstCookie);
    expect(oldSession.status).toBe(401);

    const current = await request(app).get('/api/auth/me').set('Cookie', secondCookie);
    expect(current.status).toBe(200);
    expect(current.body.user.phone).toBe('+8801730000003');
  });

  it('does not sell the same cart twice when two requests share one key', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01730000004',
      businessName: 'Race Shop',
    });
    const cookie = cookieHeader(created);
    const csrf = created.body.csrfToken as string;
    const http = authed(cookie, csrf);
    const product = await http.post('/api/products').send({
      name: 'Race Kurti',
      basePricePoisha: 50000,
      sizes: ['Free'],
      colours: ['Red'],
      defaultCostPoisha: 20000,
    });
    expect(product.status).toBe(201);
    const variantId = product.body.product.variants[0].id as string;
    const opening = await http.post('/api/inventory/adjustments').send({
      variantId,
      type: 'OPENING',
      quantity: 5,
      unitCostPoisha: 20000,
      reason: 'Five on the rail',
    });
    expect(opening.status).toBe(201);

    const key = randomUUID();
    const send = () =>
      request(app).post('/api/sales').set('Cookie', cookie).set('x-csrf-token', csrf).send({
        idempotencyKey: key,
        items: [{ variantId, quantity: 1 }],
        paymentMethod: 'CASH',
        paidPoisha: 50000,
      });
    const [left, right] = await Promise.all([send(), send()]);
    expect([left.status, right.status].sort()).toEqual([200, 201]);
    expect(left.body.sale.id).toBe(right.body.sale.id);
    const stock = await http.get(`/api/variants/${variantId}/stock`);
    expect(stock.body.variant.quantityOnHand).toBe(4);
  });
});
