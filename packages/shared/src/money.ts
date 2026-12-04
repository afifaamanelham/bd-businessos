import { DomainError } from './errors.js';

/** 1 taka = 100 poisha. Money is stored as whole poisha so we never use floats. */
export const POISHA_PER_TAKA = 100;

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export function toLocaleDigits(value: string, locale: 'bn' | 'en'): string {
  if (locale !== 'bn') return value;
  return value.replace(/\d/g, (digit) => BN_DIGITS[Number(digit)] ?? digit);
}

/**
 * Format poisha as taka with a ৳ sign.
 * Bangla uses Bangla digits. Both languages use the Bangladeshi grouping
 * (for example 1,25,000) via the `bn-BD` / `en-BD` locales.
 */
export function formatPoisha(poisha: number, locale: 'bn' | 'en'): string {
  if (!Number.isInteger(poisha)) {
    throw new DomainError('MONEY', 'Money must be a whole number of poisha.');
  }
  const negative = poisha < 0;
  const abs = Math.abs(poisha);
  const hasPaisa = abs % 100 !== 0;
  const taka = abs / POISHA_PER_TAKA;
  // `en-IN` gives the lakh grouping used on Bangladeshi bills (1,25,000).
  // `en-BD` in Node groups by thousands instead, which looks wrong on an invoice.
  const formatted = new Intl.NumberFormat(locale === 'bn' ? 'bn-BD' : 'en-IN', {
    minimumFractionDigits: hasPaisa ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(taka);
  return `${negative ? '-' : ''}৳${formatted}`;
}

export function formatNumber(value: number, locale: 'bn' | 'en'): string {
  return new Intl.NumberFormat(locale === 'bn' ? 'bn-BD' : 'en-IN', {
    maximumFractionDigits: 0,
  }).format(value);
}

export interface CartLineInput {
  quantity: number;
  unitPricePoisha: number;
  unitCostPoisha: number;
  /** Discount for the whole line, not per piece. */
  discountPoisha: number;
}

export interface CartLineResult {
  lineTotalPoisha: number;
  /** This line's share of the order-level discount, in poisha. */
  orderDiscountSharePoisha: number;
  grossProfitPoisha: number;
}

export interface CartResult {
  lines: CartLineResult[];
  subtotalPoisha: number;
  orderDiscountPoisha: number;
  totalPoisha: number;
  grossProfitPoisha: number;
  paidPoisha: number;
  duePoisha: number;
  changePoisha: number;
}

/**
 * Give each line a share of the order discount, in whole poisha.
 * The shares always add up to the exact discount (no missing poisha).
 */
export function allocateOrderDiscount(lineTotals: number[], orderDiscountPoisha: number): number[] {
  const subtotal = lineTotals.reduce((sum, value) => sum + value, 0);
  if (orderDiscountPoisha <= 0 || subtotal <= 0) return lineTotals.map(() => 0);

  const discount = Math.min(orderDiscountPoisha, subtotal);
  const shares = lineTotals.map((lineTotal) => Math.floor((discount * lineTotal) / subtotal));
  let used = shares.reduce((sum, value) => sum + value, 0);
  // Largest line first. Ties keep the earlier line so the split is stable.
  const order = lineTotals
    .map((_, index) => index)
    .sort((left, right) => lineTotals[right]! - lineTotals[left]! || left - right);
  let start = 0;
  while (used < discount) {
    let placed = false;
    for (let step = 0; step < order.length; step += 1) {
      const index = order[(start + step) % order.length]!;
      if ((shares[index] ?? 0) < lineTotals[index]!) {
        shares[index] = (shares[index] ?? 0) + 1;
        used += 1;
        start = (start + step + 1) % order.length;
        placed = true;
        break;
      }
    }
    if (!placed) break;
  }
  return shares;
}

/**
 * Cart totals used by the POS screen and by the sale service.
 * Both sides call this so the screen and the database cannot disagree.
 */
export function computeCart(
  lines: CartLineInput[],
  orderDiscountPoisha: number,
  paidPoisha: number,
): CartResult {
  if (lines.length === 0) {
    throw new DomainError('EMPTY_CART', 'Add at least one item.');
  }
  if (!Number.isInteger(orderDiscountPoisha) || orderDiscountPoisha < 0) {
    throw new DomainError('DISCOUNT', 'The order discount is not valid.');
  }
  if (!Number.isInteger(paidPoisha) || paidPoisha < 0) {
    throw new DomainError('PAYMENT', 'The amount paid is not valid.');
  }

  const lineTotals = lines.map((line) => {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new DomainError('QUANTITY', 'Quantity must be a whole number greater than zero.');
    }
    if (!Number.isInteger(line.unitPricePoisha) || line.unitPricePoisha < 0) {
      throw new DomainError('MONEY', 'Price is not valid.');
    }
    if (!Number.isInteger(line.unitCostPoisha) || line.unitCostPoisha < 0) {
      throw new DomainError('MONEY', 'Cost is not valid.');
    }
    if (!Number.isInteger(line.discountPoisha) || line.discountPoisha < 0) {
      throw new DomainError('DISCOUNT', 'The item discount is not valid.');
    }
    const gross = line.unitPricePoisha * line.quantity;
    if (line.discountPoisha > gross) {
      throw new DomainError('DISCOUNT', 'The item discount is larger than the line total.');
    }
    return gross - line.discountPoisha;
  });

  const subtotalPoisha = lineTotals.reduce((sum, value) => sum + value, 0);
  if (orderDiscountPoisha > subtotalPoisha) {
    throw new DomainError('DISCOUNT', 'The order discount is larger than the subtotal.');
  }

  const shares = allocateOrderDiscount(lineTotals, orderDiscountPoisha);
  const detailed: CartLineResult[] = lines.map((line, index) => {
    const lineTotalPoisha = lineTotals[index] ?? 0;
    const orderDiscountSharePoisha = shares[index] ?? 0;
    const grossProfitPoisha =
      (line.unitPricePoisha - line.unitCostPoisha) * line.quantity -
      line.discountPoisha -
      orderDiscountSharePoisha;
    return { lineTotalPoisha, orderDiscountSharePoisha, grossProfitPoisha };
  });

  const totalPoisha = subtotalPoisha - orderDiscountPoisha;
  const duePoisha = Math.max(0, totalPoisha - paidPoisha);
  const changePoisha = Math.max(0, paidPoisha - totalPoisha);
  const grossProfitPoisha = detailed.reduce((sum, line) => sum + line.grossProfitPoisha, 0);

  return {
    lines: detailed,
    subtotalPoisha,
    orderDiscountPoisha,
    totalPoisha,
    grossProfitPoisha,
    paidPoisha,
    duePoisha,
    changePoisha,
  };
}

/**
 * Weighted average cost, in poisha.
 * Used when stock comes in (opening, purchase, or a customer return).
 * A count correction (ADJUSTMENT) does not call this.
 */
export function nextAverageCostPoisha(
  oldQuantity: number,
  oldAveragePoisha: number,
  inQuantity: number,
  inUnitCostPoisha: number,
): number {
  if (!Number.isInteger(inQuantity) || inQuantity <= 0) return oldAveragePoisha;
  if (oldQuantity <= 0) return inUnitCostPoisha;
  const totalQty = oldQuantity + inQuantity;
  return Math.round((oldQuantity * oldAveragePoisha + inQuantity * inUnitCostPoisha) / totalQty);
}
