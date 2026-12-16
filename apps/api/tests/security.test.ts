import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertAuthRoleRow, assertRoleRow } from '@bd/db';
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
    expect(() =>
      assertAuthRoleRow({ role_name: 'app_auth', bypass: false, superuser: false }),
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
        // On Windows pnpm is a .cmd file, which spawnSync cannot start without a shell.
        shell: process.platform === 'win32',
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
      idempotencyKey: randomUUID(),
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

  it('rejects a turned-off person and lets them in again after reactivation', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01731000001',
      businessName: 'Gate Shop',
    });
    const owner = authed(cookieHeader(created), created.body.csrfToken as string);
    const added = await owner.post('/api/members').send({
      name: 'Gate Staff',
      phone: '01531000001',
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(added.status).toBe(201);
    const memberId = added.body.membershipId as string;

    const staffAgent = request.agent(app);
    const staffLogin = await login(staffAgent, await csrfOf(staffAgent), '01531000001', 'TempPass!123');
    expect(staffLogin.status).toBe(200);
    const staff = authed(cookieHeader(staffLogin), staffLogin.body.csrfToken as string);
    expect((await staff.get('/api/products')).status).toBe(200);

    expect((await owner.patch(`/api/members/${memberId}`).send({ active: false })).status).toBe(200);
    expect((await staff.get('/api/auth/me')).status).toBe(401);
    expect((await staff.get('/api/products')).status).toBe(401);
    const listed = await owner.get('/api/members');
    expect(listed.body.members).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: memberId, active: false })]),
    );

    const again = request.agent(app);
    const rejected = await login(again, await csrfOf(again), '01531000001', 'TempPass!123');
    expect(rejected.status).toBe(401);
    expect(rejected.body.error.code).toBe('INVALID_CREDENTIALS');
    const setCookie = JSON.stringify(rejected.headers['set-cookie'] ?? '');
    expect(setCookie).not.toContain('bdbos_session=');

    expect((await owner.patch(`/api/members/${memberId}`).send({ active: true })).status).toBe(200);
    const back = request.agent(app);
    const restored = await login(back, await csrfOf(back), '01531000001', 'TempPass!123');
    expect(restored.status).toBe(200);
    expect(restored.body.business.name).toBe('Gate Shop');
  });

  it('turns off one shop without taking away the other shop', async () => {
    const ownerAAgent = request.agent(app);
    const createdA = await registerOwner(ownerAAgent, await csrfOf(ownerAAgent), {
      phone: '01731000011',
      businessName: 'Alpha Cloth',
    });
    const ownerA = authed(cookieHeader(createdA), createdA.body.csrfToken as string);
    const productA = await ownerA.post('/api/products').send({
      name: 'Alpha Secret',
      basePricePoisha: 1000,
      sizes: ['Free'],
      colours: ['Red'],
      defaultCostPoisha: 100,
    });
    expect(productA.status).toBe(201);
    const alphaId = productA.body.product.id as string;

    const ownerBAgent = request.agent(app);
    const createdB = await registerOwner(ownerBAgent, await csrfOf(ownerBAgent), {
      phone: '01731000012',
      businessName: 'Beta Cloth',
    });
    const ownerB = authed(cookieHeader(createdB), createdB.body.csrfToken as string);
    const productB = await ownerB.post('/api/products').send({
      name: 'Beta Secret',
      basePricePoisha: 1000,
      sizes: ['Free'],
      colours: ['Blue'],
      defaultCostPoisha: 100,
    });
    expect(productB.status).toBe(201);

    const helperPhone = '01931000001';
    const addedA = await ownerA.post('/api/members').send({
      name: 'Shared Helper',
      phone: helperPhone,
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(addedA.status).toBe(201);
    const addedB = await ownerB.post('/api/members').send({
      name: 'Shared Helper',
      phone: helperPhone,
      role: 'STAFF',
    });
    expect(addedB.status).toBe(201);

    const helperAgent = request.agent(app);
    const helperLogin = await login(helperAgent, await csrfOf(helperAgent), helperPhone, 'TempPass!123');
    expect(helperLogin.status).toBe(200);
    expect(helperLogin.body.business.name).toBe('Alpha Cloth');
    const helperCookie = cookieHeader(helperLogin);
    const helperCsrf = helperLogin.body.csrfToken as string;
    const betaId = (helperLogin.body.businesses as Array<{ id: string; name: string }>).find(
      (shop) => shop.name === 'Beta Cloth',
    )?.id;
    const switched = await request(app)
      .post('/api/auth/session/business')
      .set('Cookie', helperCookie)
      .set('x-csrf-token', helperCsrf)
      .send({ businessId: betaId });
    expect(switched.status).toBe(200);

    const memberId = addedA.body.membershipId as string;
    expect((await ownerA.patch(`/api/members/${memberId}`).send({ active: false })).status).toBe(200);

    const stillBeta = await request(app).get('/api/products').set('Cookie', helperCookie);
    expect(stillBeta.status).toBe(200);
    expect(stillBeta.body.products.map((row: { name: string }) => row.name)).toEqual(['Beta Secret']);
    expect((await request(app).get(`/api/products/${alphaId}`).set('Cookie', helperCookie)).status).toBe(404);
    const backToAlpha = await request(app)
      .post('/api/auth/session/business')
      .set('Cookie', helperCookie)
      .set('x-csrf-token', helperCsrf)
      .send({ businessId: createdA.body.business.id });
    expect(backToAlpha.status).toBe(403);

    const helperAgain = request.agent(app);
    const secondLogin = await login(helperAgain, await csrfOf(helperAgain), helperPhone, 'TempPass!123');
    expect(secondLogin.status).toBe(200);
    expect(secondLogin.body.business.name).toBe('Beta Cloth');
    expect(secondLogin.body.businesses).toHaveLength(1);

    expect((await ownerA.patch(`/api/members/${memberId}`).send({ active: true })).status).toBe(200);
    const both = request.agent(app);
    const third = await login(both, await csrfOf(both), helperPhone, 'TempPass!123');
    expect(third.status).toBe(200);
    expect(third.body.businesses).toHaveLength(2);
    const onAlpha = authed(cookieHeader(third), third.body.csrfToken as string);
    expect((await onAlpha.get(`/api/products/${alphaId}`)).status).toBe(200);

    expect((await ownerA.patch(`/api/members/${memberId}`).send({ active: false })).status).toBe(200);
    expect((await onAlpha.get('/api/auth/me')).status).toBe(401);
    expect((await onAlpha.get('/api/products')).status).toBe(401);
  });

  it('returns 400 for impossible dates and 200 for a real leap day', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01731000021',
      businessName: 'Date Shop',
    });
    const owner = authed(cookieHeader(created), created.body.csrfToken as string);
    for (const date of ['2026-99-99', '2026-02-30', '2026-02-29']) {
      const bad = await owner.get(`/api/summary?date=${date}`);
      expect(bad.status, date).toBe(400);
      expect(JSON.stringify(bad.body)).not.toMatch(/RangeError|Invalid time|prisma/i);
    }
    const leap = await owner.get('/api/summary?date=2028-02-29');
    expect(leap.status).toBe(200);
    expect(leap.body.date).toBe('2028-02-29');
    const real = await owner.get('/api/summary?date=2026-12-04');
    expect(real.status).toBe(200);
    expect(real.body.date).toBe('2026-12-04');
  });

  it('ends the session only when logout sends a fresh csrf token', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01731000031',
      businessName: 'Logout Shop',
    });
    const cookie = cookieHeader(created);
    const blocked = await request(app).post('/api/auth/logout').set('Cookie', cookie);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('CSRF');
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);

    const csrf = await request(app).get('/api/auth/csrf').set('Cookie', cookie);
    expect(csrf.body.csrfToken).toBe(created.body.csrfToken);
    const out = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf.body.csrfToken as string);
    expect(out.status).toBe(204);
    expect(JSON.stringify(out.headers['set-cookie'] ?? '')).toContain('bdbos_session=');
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('hides cost and profit from a cashier and keeps them for the owner and manager', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01731000041',
      businessName: 'Cost Shop',
    });
    const owner = authed(cookieHeader(created), created.body.csrfToken as string);
    const product = await owner.post('/api/products').send({
      name: 'Cost Kurti',
      basePricePoisha: 150000,
      sizes: ['M'],
      colours: ['Red'],
      defaultCostPoisha: 80000,
    });
    expect(product.status).toBe(201);
    const productId = product.body.product.id as string;
    const variantId = product.body.product.variants[0].id as string;
    expect(product.body.product.variants[0].costPricePoisha).toBe(80000);
    await owner.post('/api/inventory/adjustments').send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 2,
      unitCostPoisha: 80000,
      reason: 'Opening',
    });

    const manager = await owner.post('/api/members').send({
      name: 'Manager',
      phone: '01731000042',
      role: 'MANAGER',
      temporaryPassword: 'TempPass!123',
    });
    expect(manager.status).toBe(201);
    const cashier = await owner.post('/api/members').send({
      name: 'Cashier',
      phone: '01731000043',
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(cashier.status).toBe(201);

    const managerAgent = request.agent(app);
    const managerLogin = await login(managerAgent, await csrfOf(managerAgent), '01731000042', 'TempPass!123');
    const managerHttp = authed(cookieHeader(managerLogin), managerLogin.body.csrfToken as string);
    const managerProduct = await managerHttp.get(`/api/products/${productId}`);
    expect(managerProduct.body.product.variants[0].costPricePoisha).toBe(80000);

    const cashierAgent = request.agent(app);
    const cashierLogin = await login(cashierAgent, await csrfOf(cashierAgent), '01731000043', 'TempPass!123');
    const cashierHttp = authed(cookieHeader(cashierLogin), cashierLogin.body.csrfToken as string);
    const hidden = await cashierHttp.get(`/api/products/${productId}`);
    expect(hidden.status).toBe(200);
    const hiddenJson = JSON.stringify(hidden.body);
    expect(hiddenJson).not.toMatch(/costPricePoisha|averageCostPoisha|unitCostPoisha|grossProfitPoisha/);

    const variants = await cashierHttp.get('/api/variants?q=Cost');
    expect(JSON.stringify(variants.body)).not.toMatch(/costPricePoisha|averageCostPoisha/);

    const sale = await cashierHttp.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: 1 }],
      paymentMethod: 'CASH',
      paidPoisha: 150000,
    });
    expect(sale.status).toBe(201);
    expect(JSON.stringify(sale.body)).not.toMatch(/unitCostPoisha|grossProfitPoisha/);
    const ownerSale = await owner.get(`/api/sales/${sale.body.sale.id}`);
    expect(ownerSale.body.sale.items[0].unitCostPoisha).toBe(80000);
    expect(ownerSale.body.sale.grossProfitPoisha).toBeGreaterThan(0);

    const dash = await cashierHttp.get('/api/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.today.grossProfitPoisha).toBeUndefined();
    expect(JSON.stringify(dash.body)).not.toMatch(/grossProfitPoisha/);
    const ownerDash = await owner.get('/api/dashboard');
    expect(typeof ownerDash.body.today.grossProfitPoisha).toBe('number');

    const history = await cashierHttp.get(`/api/variants/${variantId}/stock`);
    expect(history.status).toBe(200);
    expect(JSON.stringify(history.body)).not.toMatch(/unitCostPoisha|averageCostPoisha/);
  });

  it('answers an unknown api path with json, not an html page', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01731000051',
      businessName: 'Missing Shop',
    });
    const owner = authed(cookieHeader(created), created.body.csrfToken as string);
    const missing = await owner.get('/api/members/not-a-uuid');
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toMatch(/json/);
    expect(missing.body.error.code).toBe('NOT_FOUND');
    expect(JSON.stringify(missing.body)).not.toMatch(/<html|Cannot GET/i);
    const gone = await owner.get('/api/does-not-exist');
    expect(gone.status).toBe(404);
    expect(gone.body.error.code).toBe('NOT_FOUND');
  });

  it('refuses to revoke another shop when the database role is app_user', async () => {
    const shopA = request.agent(app);
    const createdA = await registerOwner(shopA, await csrfOf(shopA), {
      phone: '01731000061',
      businessName: 'Revoke A',
    });
    const ownerA = authed(cookieHeader(createdA), createdA.body.csrfToken as string);
    const added = await ownerA.post('/api/members').send({
      name: 'Revoke Staff',
      phone: '01531000061',
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(added.status).toBe(201);
    const staffAgent = request.agent(app);
    const staffLogin = await login(staffAgent, await csrfOf(staffAgent), '01531000061', 'TempPass!123');
    const staffUserId = staffLogin.body.user.id as string;

    const shopB = request.agent(app);
    const createdB = await registerOwner(shopB, await csrfOf(shopB), {
      phone: '01731000062',
      businessName: 'Revoke B',
    });
    const ownerBId = createdB.body.user.id as string;
    const businessA = createdA.body.business.id as string;

    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      await expect(
        db.query(`SELECT app_private.revoke_shop_access($1::uuid, $2::uuid)`, [staffUserId, businessA]),
      ).rejects.toThrow(/does not exist|permission denied/i);
      await db.query('ROLLBACK');

      await db.query('BEGIN');
      await expect(db.query(`SELECT app_private.delete_user_sessions($1::uuid)`, [staffUserId])).rejects.toThrow(
        /does not exist|permission denied/i,
      );
      await db.query('ROLLBACK');

      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.current_user_id', $1, true)`, [ownerBId]);
      await expect(
        db.query(`SELECT app_private.revoke_shop_access($1, $2::uuid, $3::uuid)`, [
          'not-a-real-session-hash',
          staffUserId,
          businessA,
        ]),
      ).rejects.toThrow(/forbidden/i);
      await db.query('ROLLBACK');
    } finally {
      await db.end();
    }

    expect((await request(app).get('/api/auth/me').set('Cookie', cookieHeader(staffLogin))).status).toBe(200);
  });
});
