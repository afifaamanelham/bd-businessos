import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { dhakaDayRange, dhakaParts } from '@bd/shared';
import { DEMO, DEMO_PASSWORD } from '../src/seed/accounts.js';
import { runSeed } from '../src/seed/seed.js';
import { app, csrfOf } from './helpers.js';

describe('seeded demo', () => {
  it(
    'dashboard totals match the rows the seed wrote',
    async () => {
      await runSeed();
      const agent = request.agent(app);
      const csrf = await csrfOf(agent);
      const login = await agent
        .post('/api/auth/login')
        .set('x-csrf-token', csrf)
        .send({ phone: DEMO.nobanno.ownerPhone, password: DEMO_PASSWORD });
      expect(login.status).toBe(200);
      const dash = await agent.get('/api/dashboard');
      expect(dash.status).toBe(200);

      const businessId = login.body.business.id as string;
      const today = dhakaDayRange(dhakaParts(new Date()).dateKey);
      const admin = new pg.Client({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
      await admin.connect();
      try {
        const sales = await admin.query(
          `SELECT COALESCE(SUM(total_poisha), 0)::bigint AS total, COUNT(*)::bigint AS count
           FROM sales
           WHERE business_id = $1 AND created_at >= $2 AND created_at < $3`,
          [businessId, today.start, today.end],
        );
        const returns = await admin.query(
          `SELECT COALESCE(SUM(total_poisha), 0)::bigint AS total, COUNT(*)::bigint AS count
           FROM sale_returns
           WHERE business_id = $1 AND created_at >= $2 AND created_at < $3`,
          [businessId, today.start, today.end],
        );
        const dues = await admin.query(
          `SELECT COALESCE(SUM(balance_poisha), 0)::bigint AS total
           FROM customers WHERE business_id = $1 AND deleted_at IS NULL`,
          [businessId],
        );
        const products = await admin.query(`SELECT COUNT(*)::bigint AS count FROM products`);
        const allSales = await admin.query(`SELECT COUNT(*)::bigint AS count FROM sales`);
        expect(Number(products.rows[0].count)).toBe(25);
        expect(Number(allSales.rows[0].count)).toBe(60);
        expect(dash.body.today.salesTotalPoisha).toBe(
          Number(sales.rows[0].total) - Number(returns.rows[0].total),
        );
        expect(dash.body.today.salesCount).toBe(Number(sales.rows[0].count));
        expect(dash.body.today.returnCount).toBe(Number(returns.rows[0].count));
        expect(dash.body.customerDuesPoisha).toBe(Number(dues.rows[0].total));
        expect(dash.body.lowStockCount).toBeGreaterThan(0);
      } finally {
        await admin.end();
      }

      // The helper who belongs to both shops only sees one shop at a time.
      const helper = request.agent(app);
      const helperCsrf = await csrfOf(helper);
      const helperLogin = await helper
        .post('/api/auth/login')
        .set('x-csrf-token', helperCsrf)
        .send({ phone: DEMO.bothShops.phone, password: DEMO_PASSWORD });
      expect(helperLogin.status).toBe(200);
      expect(helperLogin.body.businesses).toHaveLength(2);
    },
    180_000,
  );
});
