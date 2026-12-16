import { describe, expect, it } from 'vitest';
import { validateStockForm } from './stock.js';

const base = { variantId: 'v1', type: 'ADJUSTMENT' as const, quantity: '2', cost: '0', reason: 'Count' };

describe('stock form checks', () => {
  it('accepts a positive or negative correction and a positive purchase', () => {
    expect(validateStockForm(base)).toMatchObject({ ok: true, payload: { quantity: 2 } });
    expect(validateStockForm({ ...base, quantity: '-3' })).toMatchObject({ ok: true, payload: { quantity: -3 } });
    expect(validateStockForm({ ...base, type: 'PURCHASE_IN', quantity: '5', cost: '250.50' })).toMatchObject({
      ok: true,
      payload: { quantity: 5, unitCostPoisha: 25050 },
    });
  });

  it('refuses quantities that cannot be right', () => {
    expect(validateStockForm({ ...base, variantId: '' })).toEqual({ ok: false, error: 'VARIANT_REQUIRED' });
    expect(validateStockForm({ ...base, quantity: '' })).toEqual({ ok: false, error: 'QUANTITY_WHOLE' });
    expect(validateStockForm({ ...base, quantity: '1.5' })).toEqual({ ok: false, error: 'QUANTITY_WHOLE' });
    expect(validateStockForm({ ...base, quantity: '0' })).toEqual({ ok: false, error: 'QUANTITY_ZERO' });
    expect(validateStockForm({ ...base, type: 'OPENING', quantity: '-1' })).toEqual({
      ok: false,
      error: 'QUANTITY_POSITIVE',
    });
    expect(validateStockForm({ ...base, quantity: '1000001' })).toEqual({ ok: false, error: 'QUANTITY_TOO_LARGE' });
    expect(validateStockForm({ ...base, type: 'PURCHASE_IN', cost: 'abc' })).toEqual({ ok: false, error: 'COST' });
    expect(validateStockForm({ ...base, reason: ' a ' })).toEqual({ ok: false, error: 'REASON' });
  });
});
