import { describe, expect, it } from 'vitest';
import { nextSaleKey } from './idempotency.js';

describe('sale idempotency key', () => {
  it('keeps the key for the same cart and changes it when the cart changes', () => {
    const same = nextSaleKey('cart-a', 'cart-a', 'key-1', () => 'key-2');
    expect(same.key).toBe('key-1');

    const changed = nextSaleKey('cart-a', 'cart-b', 'key-1', () => 'key-2');
    expect(changed.key).toBe('key-2');
    expect(changed.signature).toBe('cart-b');
  });
});
