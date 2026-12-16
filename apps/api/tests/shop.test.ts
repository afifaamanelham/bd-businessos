import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, authed, cookieHeader, csrfOf, registerOwner } from './helpers.js';

async function ownerShop() {
  const agent = request.agent(app);
  const csrf = await csrfOf(agent);
  const created = await registerOwner(agent, csrf, {
    phone: '01710000001',
    businessName: 'Cash Counter',
    name: 'Owner',
  });
  expect(created.status).toBe(201);
  const cookie = cookieHeader(created);
  const sessionCsrf = created.body.csrfToken as string;
  return { http: authed(cookie, sessionCsrf), cookie, sessionCsrf };
}

describe('shop flows', () => {
  it('denies a cashier access to products management and the audit log', async () => {
    const owner = await ownerShop();
    const added = await owner.http.post('/api/members').send({
      name: 'Cashier',
      phone: '01810000001',
      role: 'STAFF',
      temporaryPassword: 'Cashier!123',
    });
    expect(added.status).toBe(201);
    expect(added.body.temporaryPassword).toBe('Cashier!123');

    const cashierAgent = request.agent(app);
    const cashierCsrf = await csrfOf(cashierAgent);
    const cashierLogin = await cashierAgent
      .post('/api/auth/login')
      .set('x-csrf-token', cashierCsrf)
      .send({ phone: '01810000001', password: 'Cashier!123' });
    expect(cashierLogin.status, JSON.stringify(cashierLogin.body)).toBe(200);
    const cashier = authed(cookieHeader(cashierLogin), cashierLogin.body.csrfToken as string);

    const deniedProduct = await cashier.post('/api/products').send({
      name: 'Nope',
      basePricePoisha: 1000,
      sizes: ['M'],
      colours: ['Red'],
    });
    expect(deniedProduct.status).toBe(403);

    const deniedAudit = await cashier.get('/api/audit');
    expect(deniedAudit.status).toBe(403);

    const accountant = await owner.http.post('/api/members').send({
      name: 'Accounts',
      phone: '01810000002',
      role: 'ACCOUNTANT',
      temporaryPassword: 'Accounts!123',
    });
    expect(accountant.status).toBe(201);
    const accountantAgent = request.agent(app);
    const accountantCsrf = await csrfOf(accountantAgent);
    const accountantLogin = await accountantAgent
      .post('/api/auth/login')
      .set('x-csrf-token', accountantCsrf)
      .send({ phone: '01810000002', password: 'Accounts!123' });
    const books = authed(cookieHeader(accountantLogin), accountantLogin.body.csrfToken as string);
    const noSale = await books.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId: randomUUID(), quantity: 1 }],
      paymentMethod: 'CASH',
      paidPoisha: 0,
    });
    expect(noSale.status).toBe(403);
  });

  it('sells stock once, blocks a second copy, and keeps invoice numbers in order', async () => {
    const owner = await ownerShop();
    const product = await owner.http.post('/api/products').send({
      name: 'Test Panjabi',
      nameBn: 'টেস্ট পাঞ্জাবি',
      basePricePoisha: 150000,
      sizes: ['M', 'L'],
      colours: ['White'],
      defaultCostPoisha: 90000,
      defaultReorderLevel: 1,
    });
    expect(product.status).toBe(201);
    expect(product.body.product.variants).toHaveLength(2);
    const variantId = product.body.product.variants[0].id as string;

    const opening = await owner.http.post('/api/inventory/adjustments').send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 2,
      unitCostPoisha: 80000,
      reason: 'Opening count',
    });
    expect(opening.status).toBe(201);
    expect(opening.body.quantityOnHand).toBe(2);
    expect(opening.body.averageCostPoisha).toBe(80000);

    const purchase = await owner.http.post('/api/inventory/adjustments').send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'PURCHASE_IN',
      quantity: 2,
      unitCostPoisha: 100000,
      reason: 'Bought two more',
    });
    expect(purchase.status).toBe(201);
    // 2 at 800 and 2 at 1000 average to 900 taka (90000 poisha).
    expect(purchase.body.averageCostPoisha).toBe(90000);
    expect(purchase.body.quantityOnHand).toBe(4);

    const tooMany = await owner.http.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: 9 }],
      paymentMethod: 'CASH',
      paidPoisha: 1,
    });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe('STOCK_INSUFFICIENT');

    const key = randomUUID();
    const first = await owner.http.post('/api/sales').send({
      idempotencyKey: key,
      items: [{ variantId, quantity: 1, discountPoisha: 5000 }],
      orderDiscountPoisha: 0,
      paymentMethod: 'CASH',
      paidPoisha: 200000,
    });
    expect(first.status).toBe(201);
    expect(first.body.sale.invoiceNumber).toMatch(/^INV-\d{4}-000001$/);
    expect(first.body.sale.changePoisha).toBe(55000);
    expect(first.body.replayed).toBe(false);

    const replay = await owner.http.post('/api/sales').send({
      idempotencyKey: key,
      items: [{ variantId, quantity: 1, discountPoisha: 5000 }],
      orderDiscountPoisha: 0,
      paymentMethod: 'CASH',
      paidPoisha: 200000,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.sale.id).toBe(first.body.sale.id);

    const changedQuantity = await owner.http.post('/api/sales').send({
      idempotencyKey: key,
      items: [{ variantId, quantity: 3, discountPoisha: 5000 }],
      paymentMethod: 'CASH',
      paidPoisha: 200000,
    });
    expect(changedQuantity.status).toBe(409);
    expect(changedQuantity.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    const changedMethod = await owner.http.post('/api/sales').send({
      idempotencyKey: key,
      items: [{ variantId, quantity: 1, discountPoisha: 5000 }],
      paymentMethod: 'CARD',
      paidPoisha: 200000,
    });
    expect(changedMethod.status).toBe(409);

    const changedPaid = await owner.http.post('/api/sales').send({
      idempotencyKey: key,
      items: [{ variantId, quantity: 1, discountPoisha: 5000 }],
      paymentMethod: 'CASH',
      paidPoisha: 1,
    });
    expect(changedPaid.status).toBe(409);

    const second = await owner.http.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: 1 }],
      paymentMethod: 'BKASH',
      paidPoisha: 150000,
    });
    expect(second.status).toBe(201);
    expect(second.body.sale.invoiceNumber).toMatch(/000002$/);

    const history = await owner.http.get(`/api/variants/${variantId}/stock`);
    expect(history.body.variant.quantityOnHand).toBe(2);

    const returned = await owner.http.post(`/api/sales/${first.body.sale.id}/returns`).send({
      items: [{ saleItemId: first.body.sale.items[0].id, quantity: 1 }],
      refundMethod: 'CASH',
    });
    expect(returned.status).toBe(201);
    const afterReturn = await owner.http.get(`/api/variants/${variantId}/stock`);
    expect(afterReturn.body.variant.quantityOnHand).toBe(3);

    const tooMuchReturn = await owner.http.post(`/api/sales/${first.body.sale.id}/returns`).send({
      items: [{ saleItemId: first.body.sale.items[0].id, quantity: 1 }],
    });
    expect(tooMuchReturn.status).toBe(400);
  });

  it('does not oversell when two sales race for the last piece', async () => {
    const owner = await ownerShop();
    const product = await owner.http.post('/api/products').send({
      name: 'Last Piece',
      basePricePoisha: 50000,
      sizes: ['Free'],
      colours: ['Red'],
      defaultCostPoisha: 20000,
    });
    const variantId = product.body.product.variants[0].id as string;
    await owner.http.post('/api/inventory/adjustments').send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 1,
      unitCostPoisha: 20000,
      reason: 'Only one',
    });

    const cookie = owner.cookie;
    const csrf = owner.sessionCsrf;
    const send = (idempotencyKey: string) =>
      request(app).post('/api/sales').set('Cookie', cookie).set('x-csrf-token', csrf).send({
        idempotencyKey,
        items: [{ variantId, quantity: 1 }],
        paymentMethod: 'CASH',
        paidPoisha: 50000,
      });
    const [a, b] = await Promise.all([send(randomUUID()), send(randomUUID())]);
    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses).toEqual([201, 409]);
    const left = await owner.http.get(`/api/variants/${variantId}/stock`);
    expect(left.body.variant.quantityOnHand).toBe(0);
  });

  it('tracks customer dues and a later payment', async () => {
    const owner = await ownerShop();
    const product = await owner.http.post('/api/products').send({
      name: 'Saree',
      basePricePoisha: 200000,
      sizes: ['Free'],
      colours: ['Red'],
      defaultCostPoisha: 120000,
    });
    const variantId = product.body.product.variants[0].id as string;
    await owner.http.post('/api/inventory/adjustments').send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 5,
      unitCostPoisha: 120000,
      reason: 'Shelf',
    });
    const customer = await owner.http.post('/api/customers').send({
      name: 'Rahima Khatun',
      phone: '01610000001',
      address: 'Mirpur, Dhaka',
    });
    expect(customer.status).toBe(201);
    const sale = await owner.http.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      customerId: customer.body.customer.id,
      items: [{ variantId, quantity: 1 }],
      paymentMethod: 'CASH',
      paidPoisha: 50000,
    });
    expect(sale.status).toBe(201);
    expect(sale.body.sale.duePoisha).toBe(150000);

    const dueList = await owner.http.get('/api/customers?dues=1');
    expect(dueList.body.customers[0].balancePoisha).toBe(150000);

    const paid = await owner.http.post(`/api/customers/${customer.body.customer.id}/payments`).send({
      amountPoisha: 40000,
      method: 'NAGAD',
      note: 'Part payment',
    });
    expect(paid.status).toBe(201);
    expect(paid.body.balancePoisha).toBe(110000);

    const detail = await owner.http.get(`/api/customers/${customer.body.customer.id}`);
    expect(detail.body.ledger).toHaveLength(2);

    const noCustomer = await owner.http.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: 1 }],
      paymentMethod: 'CASH',
      paidPoisha: 0,
    });
    expect(noCustomer.status).toBe(400);
    expect(noCustomer.body.error.code).toBe('CUSTOMER_REQUIRED');
  });

  it('shows today on the dashboard from real sales', async () => {
    const owner = await ownerShop();
    const product = await owner.http.post('/api/products').send({
      name: 'Kurti',
      basePricePoisha: 80000,
      sizes: ['M'],
      colours: ['Black'],
      defaultCostPoisha: 40000,
      defaultReorderLevel: 2,
    });
    const variantId = product.body.product.variants[0].id as string;
    await owner.http.post('/api/inventory/adjustments').send({
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 1,
      unitCostPoisha: 40000,
      reason: 'One piece',
    });
    await owner.http.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: 1 }],
      paymentMethod: 'CARD',
      paidPoisha: 80000,
    });
    const dash = await owner.http.get('/api/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.today.salesCount).toBe(1);
    expect(dash.body.today.salesTotalPoisha).toBe(80000);
    expect(dash.body.today.itemsSold).toBe(1);
    expect(dash.body.today.grossProfitPoisha).toBe(40000);
    expect(dash.body.lowStockCount).toBeGreaterThanOrEqual(1);

    const summary = await owner.http.get('/api/summary');
    expect(summary.status).toBe(200);
    expect(summary.body.salesTotalPoisha).toBe(80000);
    expect(summary.body.note).toContain('Returns');
  });
});
