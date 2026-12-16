import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, authed, cookieHeader, csrfOf, registerOwner } from './helpers.js';

type Http = ReturnType<typeof authed>;

async function shopWithVariants(): Promise<{ http: Http; variantId: string; otherVariantId: string; sku: string; productId: string }> {
  const agent = request.agent(app);
  const csrf = await csrfOf(agent);
  const created = await registerOwner(agent, csrf, {
    phone: '01710000077',
    businessName: 'Stock Shop',
    name: 'Owner',
  });
  expect(created.status).toBe(201);
  const http = authed(cookieHeader(created), created.body.csrfToken as string);
  const product = await http.post('/api/products').send({
    name: 'Cotton Kurti',
    basePricePoisha: 120000,
    sizes: ['S', 'M'],
    colours: ['Red'],
    defaultCostPoisha: 70000,
    defaultReorderLevel: 3,
  });
  expect(product.status).toBe(201);
  const variants = product.body.product.variants as Array<{ id: string; sku: string }>;
  return {
    http,
    variantId: variants[0]!.id,
    otherVariantId: variants[1]!.id,
    sku: variants[0]!.sku,
    productId: product.body.product.id as string,
  };
}

function adjust(http: Http, body: Record<string, unknown>) {
  return http.post('/api/inventory/adjustments').send(body);
}

async function onHand(http: Http, variantId: string): Promise<number> {
  const res = await http.get(`/api/variants/${variantId}/stock`);
  expect(res.status).toBe(200);
  return res.body.variant.quantityOnHand as number;
}

async function movements(http: Http, variantId: string): Promise<Array<{ id: string; type: string; quantity: number }>> {
  const res = await http.get(`/api/variants/${variantId}/stock`);
  expect(res.status).toBe(200);
  return res.body.movements;
}

describe('stock adjustments', () => {
  it('1. adds stock on a normal increase', async () => {
    const { http, variantId } = await shopWithVariants();
    const res = await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'PURCHASE_IN',
      quantity: 5,
      unitCostPoisha: 80000,
      reason: 'Supplier delivery',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.replayed).toBe(false);
    expect(res.body.quantityOnHand).toBe(5);
    expect(res.body.variantId).toBe(variantId);
    expect(await onHand(http, variantId)).toBe(5);
  });

  it('2. removes stock on a normal decrease', async () => {
    const { http, variantId } = await shopWithVariants();
    await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 10,
      unitCostPoisha: 70000,
      reason: 'Opening count',
    }).expect(201);
    const res = await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'ADJUSTMENT',
      quantity: -3,
      reason: 'Damaged pieces',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.quantityOnHand).toBe(7);
    expect(await onHand(http, variantId)).toBe(7);

    // Opening stock and purchases cannot be negative or zero; a correction cannot be zero.
    for (const body of [
      { type: 'PURCHASE_IN', quantity: -2, unitCostPoisha: 100 },
      { type: 'OPENING', quantity: 0, unitCostPoisha: 100 },
      { type: 'ADJUSTMENT', quantity: 0 },
      { type: 'ADJUSTMENT', quantity: 1.5 },
      { type: 'PURCHASE_IN', quantity: 2 },
    ]) {
      const bad = await adjust(http, { idempotencyKey: randomUUID(), variantId, reason: 'Bad entry', ...body });
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
    // A request with no key is refused, so every Save is protected.
    const noKey = await adjust(http, { variantId, type: 'ADJUSTMENT', quantity: 1, reason: 'No key' });
    expect(noKey.status).toBe(400);
    expect(await onHand(http, variantId)).toBe(7);
  });

  it('3. adds stock once when Save is clicked many times at the same moment', async () => {
    const { http, variantId } = await shopWithVariants();
    const body = {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'PURCHASE_IN',
      quantity: 5,
      unitCostPoisha: 80000,
      reason: 'Test stock purchase',
    };
    const results = await Promise.all(Array.from({ length: 8 }, () => adjust(http, body)));
    const statuses = results.map((res) => res.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 200)).toHaveLength(7);
    const ids = new Set(results.map((res) => res.body.movementId as string));
    expect(ids.size).toBe(1);
    expect(await onHand(http, variantId)).toBe(5);
    expect(await movements(http, variantId)).toHaveLength(1);
  });

  it('4. replays the same key and refuses the same key with different details', async () => {
    const { http, variantId, otherVariantId } = await shopWithVariants();
    const key = randomUUID();
    const body = {
      idempotencyKey: key,
      variantId,
      type: 'OPENING',
      quantity: 4,
      unitCostPoisha: 70000,
      reason: 'Opening count',
    };
    const first = await adjust(http, body);
    expect(first.status).toBe(201);
    const again = await adjust(http, body);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.movementId).toBe(first.body.movementId);
    expect(again.body.quantityOnHand).toBe(4);

    for (const changed of [
      { quantity: 40 },
      { variantId: otherVariantId },
      { type: 'PURCHASE_IN' },
      { unitCostPoisha: 1 },
      { reason: 'Another reason' },
    ]) {
      const conflict = await adjust(http, { ...body, ...changed });
      expect(conflict.status, JSON.stringify(changed)).toBe(409);
      expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    expect(await onHand(http, variantId)).toBe(4);
    expect(await onHand(http, otherVariantId)).toBe(0);

    // The same key sent for two variants at once: one saves, the other is refused.
    const raceKey = randomUUID();
    const race = await Promise.all([
      adjust(http, { ...body, idempotencyKey: raceKey, type: 'ADJUSTMENT', quantity: 1, unitCostPoisha: undefined }),
      adjust(http, {
        ...body,
        idempotencyKey: raceKey,
        variantId: otherVariantId,
        type: 'ADJUSTMENT',
        quantity: 1,
        unitCostPoisha: undefined,
      }),
    ]);
    expect(race.map((res) => res.status).sort()).toEqual([201, 409]);
    expect((await onHand(http, variantId)) + (await onHand(http, otherVariantId))).toBe(5);
  });

  it('5. keeps a movement history that adds up to the stock on hand', async () => {
    const { http, variantId } = await shopWithVariants();
    const steps = [
      { type: 'OPENING', quantity: 10, unitCostPoisha: 70000, reason: 'Opening count' },
      { type: 'PURCHASE_IN', quantity: 6, unitCostPoisha: 80000, reason: 'Delivery' },
      { type: 'ADJUSTMENT', quantity: -2, reason: 'Count correction' },
    ];
    const firstKey = randomUUID();
    for (const [index, step] of steps.entries()) {
      await adjust(http, { idempotencyKey: index === 0 ? firstKey : randomUUID(), variantId, ...step }).expect(201);
    }
    // A replay must not add a row.
    await adjust(http, { idempotencyKey: firstKey, variantId, ...steps[0] }).expect(200);

    const history = await movements(http, variantId);
    expect(history).toHaveLength(3);
    expect(history.map((row) => row.type).sort()).toEqual(['ADJUSTMENT', 'OPENING', 'PURCHASE_IN']);
    const sum = history.reduce((total, row) => total + row.quantity, 0);
    expect(sum).toBe(14);
    expect(await onHand(http, variantId)).toBe(sum);
  });

  it('6. shows the same stock on Stock, Sell (POS), Products and Dashboard', async () => {
    const { http, variantId, sku, productId } = await shopWithVariants();
    await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 2,
      unitCostPoisha: 70000,
      reason: 'Opening count',
    }).expect(201);

    async function views() {
      // The Stock page search and the Sell page both read /api/variants.
      const search = await http.get(`/api/variants?q=${encodeURIComponent(sku)}`);
      const product = await http.get(`/api/products/${productId}`);
      const low = await http.get('/api/inventory/low-stock');
      const dashboard = await http.get('/api/dashboard');
      const find = (rows: Array<{ id: string; quantityOnHand: number }>) =>
        rows.find((row) => row.id === variantId)?.quantityOnHand ?? null;
      return {
        search: find(search.body.variants),
        product: find(product.body.product.variants),
        low: find(low.body.variants),
        dashboard: find(dashboard.body.lowStock),
      };
    }

    expect(await views()).toEqual({ search: 2, product: 2, low: 2, dashboard: 2 });

    const added = await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'PURCHASE_IN',
      quantity: 5,
      unitCostPoisha: 80000,
      reason: 'Delivery',
    });
    expect(added.body.quantityOnHand).toBe(7);
    // Above the reorder level now, so it leaves the low-stock lists.
    expect(await views()).toEqual({ search: 7, product: 7, low: null, dashboard: null });

    // A sale from the Sell page lowers the same number everywhere.
    const sale = await http.post('/api/sales').send({
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: 5 }],
      paymentMethod: 'CASH',
      paidPoisha: 600000,
    });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    expect(await views()).toEqual({ search: 2, product: 2, low: 2, dashboard: 2 });
  });

  it('7. refuses a decrease larger than the stock and changes nothing', async () => {
    const { http, variantId } = await shopWithVariants();
    await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'OPENING',
      quantity: 3,
      unitCostPoisha: 70000,
      reason: 'Opening count',
    }).expect(201);
    const res = await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'ADJUSTMENT',
      quantity: -4,
      reason: 'Too many out',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STOCK_INSUFFICIENT');
    expect(await onHand(http, variantId)).toBe(3);
    expect(await movements(http, variantId)).toHaveLength(1);
  });

  it('8. a retry after a failed or lost request saves the stock exactly once', async () => {
    const { http, variantId } = await shopWithVariants();
    const key = randomUUID();
    const body = { idempotencyKey: key, variantId, type: 'ADJUSTMENT', quantity: -2, reason: 'Sold offline' };

    // The first try fails on the server: nothing is saved and the key is not used up.
    const failed = await adjust(http, body);
    expect(failed.status).toBe(409);
    expect(await movements(http, variantId)).toHaveLength(0);

    await adjust(http, {
      idempotencyKey: randomUUID(),
      variantId,
      type: 'PURCHASE_IN',
      quantity: 5,
      unitCostPoisha: 70000,
      reason: 'Delivery',
    }).expect(201);

    // The retry with the same key now saves once...
    const retry = await adjust(http, body);
    expect(retry.status).toBe(201);
    expect(retry.body.quantityOnHand).toBe(3);

    // ...and if its answer was lost on the way back, pressing Save again is safe.
    const lostAnswerRetry = await adjust(http, body);
    expect(lostAnswerRetry.status).toBe(200);
    expect(lostAnswerRetry.body.replayed).toBe(true);
    expect(lostAnswerRetry.body.movementId).toBe(retry.body.movementId);
    expect(await onHand(http, variantId)).toBe(3);
    expect(await movements(http, variantId)).toHaveLength(2);
  });
});
