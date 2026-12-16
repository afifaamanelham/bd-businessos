import type { QueryClient } from '@tanstack/react-query';
import { STOCK_ADJUST_MAX_QUANTITY } from '@bd/shared';
import { ApiError } from './api.js';
import { takaToPoisha } from './money.js';

/**
 * Every cached query that shows stock on hand.
 * Sell (POS) and the Stock page search the same endpoint under different keys,
 * so both must be refreshed together.
 */
export const STOCK_QUERY_KEYS = [
  ['variants'],
  ['variant-search'],
  ['low-stock'],
  ['products'],
  ['product'],
  ['dashboard'],
] as const;

/** Load stock again when the window gets focus, so another tab's change shows up. */
export const STOCK_QUERY_OPTIONS = { refetchOnWindowFocus: true } as const;

/** Refresh Stock, Products, Sell and Dashboard after anything that changes stock. */
export async function refreshStockViews(queryClient: QueryClient): Promise<void> {
  await Promise.all(
    STOCK_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey: [...queryKey] })),
  );
}

export type StockAdjustType = 'OPENING' | 'PURCHASE_IN' | 'ADJUSTMENT';

export interface StockAdjustForm {
  variantId: string;
  type: StockAdjustType;
  quantity: string;
  cost: string;
  reason: string;
}

export interface StockAdjustPayload {
  variantId: string;
  type: StockAdjustType;
  quantity: number;
  unitCostPoisha?: number;
  reason: string;
}

export type StockFormError =
  | 'VARIANT_REQUIRED'
  | 'QUANTITY_WHOLE'
  | 'QUANTITY_ZERO'
  | 'QUANTITY_POSITIVE'
  | 'QUANTITY_TOO_LARGE'
  | 'COST'
  | 'REASON';

/** Check the form before anything is sent. The server checks the same rules again. */
export function validateStockForm(
  form: StockAdjustForm,
): { ok: true; payload: StockAdjustPayload } | { ok: false; error: StockFormError } {
  if (!form.variantId) return { ok: false, error: 'VARIANT_REQUIRED' };
  const text = form.quantity.trim();
  if (!/^[-+]?\d+$/.test(text)) return { ok: false, error: 'QUANTITY_WHOLE' };
  const quantity = Number(text);
  if (quantity === 0) return { ok: false, error: 'QUANTITY_ZERO' };
  if (form.type !== 'ADJUSTMENT' && quantity < 0) return { ok: false, error: 'QUANTITY_POSITIVE' };
  if (Math.abs(quantity) > STOCK_ADJUST_MAX_QUANTITY) return { ok: false, error: 'QUANTITY_TOO_LARGE' };
  let unitCostPoisha: number | undefined;
  if (form.type !== 'ADJUSTMENT') {
    const cost = takaToPoisha(form.cost || '0');
    if (cost === null) return { ok: false, error: 'COST' };
    unitCostPoisha = cost;
  }
  const reason = form.reason.trim();
  if (reason.length < 3 || reason.length > 500) return { ok: false, error: 'REASON' };
  return {
    ok: true,
    payload: { variantId: form.variantId, type: form.type, quantity, unitCostPoisha, reason },
  };
}

const INVENTORY_SERVER_ERRORS = new Set([
  'QUANTITY',
  'COST_REQUIRED',
  'STOCK_INSUFFICIENT',
  'IDEMPOTENCY_CONFLICT',
  'NOT_FOUND',
]);

/** Translation key for a failed stock save, or null to use the shared error text. */
export function inventoryErrorKey(error: unknown): string | null {
  if (error instanceof ApiError && INVENTORY_SERVER_ERRORS.has(error.code)) {
    return `inventory.errors.${error.code}`;
  }
  return null;
}
