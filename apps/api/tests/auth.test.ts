import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { app, csrfOf, login, registerOwner } from './helpers.js';

describe('auth', () => {
  it('answers the health check', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: 'up', aiEnabled: false });
  });

  it('rejects a mutation without the csrf header', async () => {
    const res = await request(app).post('/api/auth/login').send({
      phone: '01711111111',
      password: 'whatever1',
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF');
  });

  it('registers an owner, logs out, and logs in again', async () => {
    const agent = request.agent(app);
    const csrf = await csrfOf(agent);
    const created = await registerOwner(agent, csrf, {
      phone: '01711111111',
      businessName: 'Test Tailors',
      name: 'Amina',
    });
    expect(created.status).toBe(201);
    expect(created.body.user.phone).toBe('+8801711111111');
    expect(created.body.business.role).toBe('OWNER');
    expect(created.body.recoveryCodes).toHaveLength(8);
    expect(JSON.stringify(created.body)).not.toContain('passwordHash');

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.business.name).toBe('Test Tailors');
    expect(me.body.permissions).toContain('audit.view');

    const loggedOut = await agent.post('/api/auth/logout').set('x-csrf-token', created.body.csrfToken);
    expect(loggedOut.status).toBe(204);
    expect((await agent.get('/api/auth/me')).status).toBe(401);

    const again = await login(agent, await csrfOf(agent), '01711111111');
    expect(again.status).toBe(200);
    expect(again.body.user.name).toBe('Amina');
  });

  it('uses the same message for an unknown phone and a wrong password', async () => {
    const agent = request.agent(app);
    const csrf = await csrfOf(agent);
    await registerOwner(agent, csrf, { phone: '01722222222', businessName: 'Shop' });
    const fresh = request.agent(app);
    const token = await csrfOf(fresh);
    const unknown = await login(fresh, token, '01999999999');
    const wrong = await login(fresh, token, '01722222222', 'not-the-password');
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
  });

  it('locks the account after repeated wrong passwords', async () => {
    const agent = request.agent(app);
    const csrf = await csrfOf(agent);
    await registerOwner(agent, csrf, { phone: '01733333333', businessName: 'Lock Shop' });
    const fresh = request.agent(app);
    let token = await csrfOf(fresh);
    for (let i = 0; i < 5; i += 1) {
      const res = await login(fresh, token, '01733333333', 'wrong-password');
      expect(res.status).toBe(401);
    }
    const locked = await login(fresh, token, '01733333333', 'DemoPass!123');
    expect(locked.status).toBe(401);
    expect(locked.body.error.message).toBe('Invalid phone or password.');

    const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query('SET ROLE app_owner');
      const row = await admin.query(
        `SELECT locked_until FROM user_credentials c JOIN users u ON u.id = c.user_id WHERE u.phone = $1`,
        ['+8801733333333'],
      );
      expect(row.rows[0].locked_until).toBeTruthy();
      await admin.query(
        `UPDATE user_credentials SET locked_until = NULL, failed_login_count = 0
         WHERE user_id = (SELECT id FROM users WHERE phone = $1)`,
        ['+8801733333333'],
      );
    } finally {
      await admin.end();
    }

    token = await csrfOf(fresh);
    const unlocked = await login(fresh, token, '01733333333', 'DemoPass!123');
    expect(unlocked.status).toBe(200);
  });

  it('lets an owner use a recovery code once', async () => {
    const agent = request.agent(app);
    const csrf = await csrfOf(agent);
    const created = await registerOwner(agent, csrf, {
      phone: '01744444444',
      businessName: 'Recover Shop',
    });
    const code = created.body.recoveryCodes[0] as string;
    const anon = request.agent(app);
    const token = await csrfOf(anon);
    const reset = await anon.post('/api/auth/recover').set('x-csrf-token', token).send({
      phone: '01744444444',
      recoveryCode: code,
      newPassword: 'NewPass!123',
    });
    expect(reset.status).toBe(200);
    const oldPassword = await login(anon, token, '01744444444', 'DemoPass!123');
    expect(oldPassword.status).toBe(401);
    const next = await login(anon, token, '01744444444', 'NewPass!123');
    expect(next.status).toBe(200);
    const reused = await anon.post('/api/auth/recover').set('x-csrf-token', next.body.csrfToken).send({
      phone: '01744444444',
      recoveryCode: code,
      newPassword: 'Another!123',
    });
    expect(reused.status).toBe(400);
  });

  it('rate limits login attempts and keeps the count in Postgres', async () => {
    const limited = createApp({ loginRateMax: 2 });
    const agent = request.agent(limited);
    const token = await csrfOf(agent);
    await login(agent, token, '01755555555', 'nope-nope');
    await login(agent, token, '01755555555', 'nope-nope');
    const blocked = await login(agent, token, '01755555555', 'nope-nope');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    const restarted = createApp({ loginRateMax: 2 });
    const again = request.agent(restarted);
    const stillBlocked = await login(again, await csrfOf(again), '01755555555', 'nope-nope');
    expect(stillBlocked.status).toBe(429);
    const owner = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('SET ROLE app_owner');
      const row = await owner.query(
        `SELECT attempts FROM app_private.auth_rate_limits WHERE action = 'login'`,
      );
      expect(Number(row.rows[0]?.attempts)).toBeGreaterThanOrEqual(2);
    } finally {
      await owner.end();
    }
  });
});

afterAll(async () => {
  const { getPrisma } = await import('@bd/db');
  await getPrisma().$disconnect();
});
