import { describe, expect, it } from 'vitest';
import { DomainError } from './errors.js';
import { dhakaDayRange, dhakaParts, formatInvoiceNumber, isRealDateKey } from './dates.js';
import {
  allocateOrderDiscount,
  computeCart,
  formatPoisha,
  nextAverageCostPoisha,
} from './money.js';

describe('formatPoisha', () => {
  it('shows taka with an English or Bangla number', () => {
    expect(formatPoisha(12500000, 'en')).toBe('৳1,25,000');
    expect(formatPoisha(12500050, 'en')).toBe('৳1,25,000.50');
    const bangla = formatPoisha(850000, 'bn');
    expect(bangla.startsWith('৳')).toBe(true);
    expect(bangla).toContain('৮');
    expect(bangla).not.toMatch(/[0-9]/);
  });

  it('keeps a minus sign for a negative amount', () => {
    expect(formatPoisha(-150, 'en')).toBe('-৳1.50');
  });
});

describe('computeCart', () => {
  it('splits an order discount across lines without losing a poisha', () => {
    const shares = allocateOrderDiscount([100, 200, 300], 10);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBe(10);
    expect(shares.every((share, index) => share <= [100, 200, 300][index]!)).toBe(true);
  });

  it('never gives one line more discount than that line is worth', () => {
    expect(allocateOrderDiscount([1, 1, 1], 2)).toEqual([1, 1, 0]);
    expect(allocateOrderDiscount([5], 5)).toEqual([5]);
    expect(allocateOrderDiscount([4, 1], 5)).toEqual([4, 1]);
    expect(allocateOrderDiscount([1, 1, 1], 0)).toEqual([0, 0, 0]);
    const shares = allocateOrderDiscount([3, 3, 3], 5);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBe(5);
    expect(shares.every((share) => share <= 3)).toBe(true);
  });

  it('computes due, change, and profit from the cost snapshot', () => {
    const cart = computeCart(
      [
        { quantity: 2, unitPricePoisha: 50000, unitCostPoisha: 30000, discountPoisha: 5000 },
        { quantity: 1, unitPricePoisha: 20000, unitCostPoisha: 10000, discountPoisha: 0 },
      ],
      1000,
      100000,
    );
    // Line totals: 95,000 and 20,000. Subtotal 1,15,000. Total 1,14,000.
    expect(cart.subtotalPoisha).toBe(115000);
    expect(cart.totalPoisha).toBe(114000);
    expect(cart.duePoisha).toBe(14000);
    expect(cart.changePoisha).toBe(0);
    // Profit: (20000*2 - 5000) + (10000) - 1000 order discount = 44,000.
    expect(cart.grossProfitPoisha).toBe(44000);
    expect(cart.lines.reduce((sum, line) => sum + line.orderDiscountSharePoisha, 0)).toBe(1000);
  });

  it('gives change when the customer pays more than the total', () => {
    const cart = computeCart(
      [{ quantity: 1, unitPricePoisha: 10000, unitCostPoisha: 4000, discountPoisha: 0 }],
      0,
      15000,
    );
    expect(cart.duePoisha).toBe(0);
    expect(cart.changePoisha).toBe(5000);
  });

  it('rejects a discount bigger than the line', () => {
    expect(() =>
      computeCart(
        [{ quantity: 1, unitPricePoisha: 1000, unitCostPoisha: 0, discountPoisha: 1001 }],
        0,
        0,
      ),
    ).toThrow(DomainError);
  });
});

describe('nextAverageCostPoisha', () => {
  it('weights the old stock and the new stock', () => {
    // 10 pieces at 100, plus 10 pieces at 300, averages to 200.
    expect(nextAverageCostPoisha(10, 10000, 10, 30000)).toBe(20000);
  });

  it('starts fresh when the shelf was empty', () => {
    expect(nextAverageCostPoisha(0, 0, 5, 4500)).toBe(4500);
  });

  it('rounds to the nearest poisha', () => {
    expect(nextAverageCostPoisha(1, 100, 1, 201)).toBe(151);
  });
});

describe('Dhaka dates and invoice numbers', () => {
  it('uses the Dhaka calendar, including late evening UTC', () => {
    // 20:00 UTC is 02:00 the next day in Dhaka.
    expect(dhakaParts(new Date('2026-12-04T20:00:00Z')).dateKey).toBe('2026-12-05');
    expect(dhakaParts(new Date('2026-12-04T17:00:00Z')).dateKey).toBe('2026-12-04');
  });

  it('pads invoice numbers so they sort nicely', () => {
    expect(formatInvoiceNumber(2026, 1)).toBe('INV-2026-000001');
    expect(formatInvoiceNumber(2026, 42)).toBe('INV-2026-000042');
  });

  it('accepts a leap day and rejects dates that are not on the calendar', () => {
    expect(isRealDateKey('2028-02-29')).toBe(true);
    expect(isRealDateKey('2026-02-29')).toBe(false);
    expect(isRealDateKey('2026-02-30')).toBe(false);
    expect(isRealDateKey('2026-99-99')).toBe(false);
    expect(isRealDateKey('2026-12-04')).toBe(true);
    expect(() => dhakaDayRange('2026-02-30')).toThrow(/real date/);
  });

  it('starts a Dhaka day at midnight Bangladesh time', () => {
    const { start, end } = dhakaDayRange('2026-12-04');
    expect(start.toISOString()).toBe('2026-12-03T18:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-04T18:00:00.000Z');
  });
});
