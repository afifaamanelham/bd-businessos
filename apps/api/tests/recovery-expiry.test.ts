import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { hashRecoveryCode } from '../src/lib/tokens.js';
import { app, csrfOf, login, registerOwner } from './helpers.js';

const NINETY_DAYS = 90 * 24 * 60 * 60;

describe('recovery code expiry', () => {
  it('rejects a code dated ten years ago and still accepts a fresh code once', async () => {
    const agent = request.agent(app);
    const created = await registerOwner(agent, await csrfOf(agent), {
      phone: '01742000001',
      businessName: 'Expiry Shop',
    });
    expect(created.status).toBe(201);
    const codes = created.body.recoveryCodes as string[];
    const expiredCode = codes[0] ?? '';
    const freshCode = codes[1] ?? '';
    const spareCode = codes[2] ?? '';

    const owner = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('SET ROLE app_owner');
      const ages = await owner.query(
        `SELECT EXTRACT(EPOCH FROM (c.expires_at - c.created_at)) AS seconds
         FROM recovery_codes c JOIN users u ON u.id = c.user_id WHERE u.phone = $1`,
        ['+8801742000001'],
      );
      expect(ages.rows).toHaveLength(8);
      for (const row of ages.rows) {
        expect(Number(row.seconds)).toBeGreaterThan(NINETY_DAYS - 60);
        expect(Number(row.seconds)).toBeLessThanOrEqual(NINETY_DAYS + 5);
      }
      await owner.query(
        `UPDATE recovery_codes SET expires_at = now() - interval '10 years' WHERE code_hash = $1`,
        [hashRecoveryCode(expiredCode)],
      );
    } finally {
      await owner.end();
    }

    const anon = request.agent(app);
    const token = await csrfOf(anon);
    const recover = (code: string, password: string) =>
      anon.post('/api/auth/recover').set('x-csrf-token', token).send({
        phone: '01742000001',
        recoveryCode: code,
        newPassword: password,
      });
    const backdated = await recover(expiredCode, 'Expired!123');
    const nonsense = await recover('ZZZZ-ZZZZ', 'Nope!12345');
    expect(backdated.status).toBe(400);
    expect(backdated.body).toEqual(nonsense.body);
    expect((await recover(freshCode, 'Fresh!1234')).status).toBe(200);
    expect((await recover(freshCode, 'Again!1234')).status).toBe(400);
    expect((await recover(spareCode, 'Spare!1234')).status).toBe(200);
    const signedIn = await login(anon, token, '01742000001', 'Spare!1234');
    expect(signedIn.status).toBe(200);
  });
});
