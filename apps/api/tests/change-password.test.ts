import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { app, cookieHeader, csrfOf, login, registerOwner, sessionToken } from './helpers.js';

describe('change password', () => {
  it('rejects a wrong current password and signs out everywhere when it is right', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01743000001',
      businessName: 'Password Shop',
    });
    const cookie = cookieHeader(created);
    const csrf = created.body.csrfToken as string;
    const wrong = await request(app)
      .post('/api/auth/change-password')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf)
      .send({ currentPassword: 'not-the-password', newPassword: 'Changed!123' });
    expect(wrong.status).toBe(400);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);
    const owner = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('SET ROLE app_owner');
      const before = await owner.query(
        `SELECT failed_login_count FROM user_credentials c JOIN users u ON u.id = c.user_id WHERE u.phone = $1`,
        ['+8801743000001'],
      );
      expect(before.rows[0].failed_login_count).toBe(0);
    } finally {
      await owner.end();
    }
    expect(
      (
        await request(app)
          .patch('/api/auth/me')
          .set('Cookie', cookie)
          .set('x-csrf-token', csrf)
          .send({ password: 'Changed!123' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/auth/change-password')
          .set('Cookie', cookie)
          .send({ currentPassword: 'DemoPass!123', newPassword: 'Changed!123' })
      ).status,
    ).toBe(403);
    const changed = await request(app)
      .post('/api/auth/change-password')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf)
      .send({ currentPassword: 'DemoPass!123', newPassword: 'Changed!123' });
    expect(changed.status).toBe(200);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    const oldAgent = request.agent(app);
    expect((await login(oldAgent, await csrfOf(oldAgent), '01743000001')).status).toBe(401);
    const fresh = request.agent(app);
    expect((await login(fresh, await csrfOf(fresh), '01743000001', 'Changed!123')).status).toBe(200);
    const auditDb = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await auditDb.connect();
    try {
      await auditDb.query('SET ROLE app_owner');
      const audit = await auditDb.query(
        `SELECT after_json::text AS after_json FROM audit_logs WHERE action = 'PASSWORD_CHANGED'`,
      );
      expect(audit.rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(audit.rows)).not.toMatch(/Changed!123|DemoPass/);
    } finally {
      await auditDb.end();
    }
  });

  it('lets a cashier change their own password', async () => {
    const ownerAgent = request.agent(app);
    const created = await registerOwner(ownerAgent, await csrfOf(ownerAgent), {
      phone: '01743000002',
      businessName: 'Cashier Password',
    });
    const added = await ownerAgent.post('/api/members').set('x-csrf-token', created.body.csrfToken).send({
      name: 'Cashier',
      phone: '01543000002',
      role: 'STAFF',
      temporaryPassword: 'TempPass!123',
    });
    expect(added.status).toBe(201);
    const cashier = request.agent(app);
    const signedIn = await login(cashier, await csrfOf(cashier), '01543000002', 'TempPass!123');
    const changed = await cashier
      .post('/api/auth/change-password')
      .set('x-csrf-token', signedIn.body.csrfToken)
      .send({ currentPassword: 'TempPass!123', newPassword: 'Cashier!123' });
    expect(changed.status).toBe(200);
    expect(
      (await request(app).get('/api/auth/me').set('Cookie', `bdbos_session=${sessionToken(signedIn)}`)).status,
    ).toBe(401);
  });

  it('rate limits guesses of the current password', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01743000003',
      businessName: 'Guess Shop',
    });
    const limited = createApp({ loginRateMax: 2 });
    const cookie = cookieHeader(created);
    const csrf = created.body.csrfToken as string;
    const guess = () =>
      request(limited)
        .post('/api/auth/change-password')
        .set('Cookie', cookie)
        .set('x-csrf-token', csrf)
        .send({ currentPassword: 'wrong-password', newPassword: 'Changed!123' });
    expect((await guess()).status).toBe(400);
    expect((await guess()).status).toBe(400);
    expect((await guess()).status).toBe(429);
  });
});
