import type { DbTx } from '@bd/db';
import { withTenant } from '@bd/db';
import { DomainError, nextAverageCostPoisha } from '@bd/shared';
import { writeAudit } from '../lib/audit.js';
import { isUniqueViolation } from '../lib/db-error.js';
import { sha256 } from '../lib/tokens.js';
import type { Actor } from '../types.js';

export interface LockedVariant {
  id: string;
  quantityOnHand: number;
  averageCostPoisha: number;
  sellingPricePoisha: number;
  sku: string;
  size: string;
  colour: string;
  productName: string;
  productNameBn: string | null;
}

/** Lock one variant so two sales cannot take the last piece at the same time. */
export async function lockVariant(
  tx: DbTx,
  businessId: string,
  variantId: string,
): Promise<LockedVariant | null> {
  const rows = await tx.$queryRaw<LockedVariant[]>`
    SELECT
      v.id,
      v.quantity_on_hand AS "quantityOnHand",
      v.average_cost_poisha AS "averageCostPoisha",
      v.selling_price_poisha AS "sellingPricePoisha",
      v.sku,
      v.size,
      v.colour,
      p.name AS "productName",
      p.name_bn AS "productNameBn"
    FROM product_variants v
    JOIN products p ON p.id = v.product_id AND p.business_id = v.business_id
    WHERE v.id = CAST(${variantId} AS uuid)
      AND v.business_id = CAST(${businessId} AS uuid)
      AND v.deleted_at IS NULL
      AND p.deleted_at IS NULL
    FOR UPDATE OF v
  `;
  return rows[0] ?? null;
}

export interface StockAdjustInput {
  /** Required on the HTTP route. Seed code may leave it out. */
  idempotencyKey?: string;
  variantId: string;
  type: 'OPENING' | 'PURCHASE_IN' | 'ADJUSTMENT';
  quantity: number;
  unitCostPoisha?: number;
  reason: string;
  /** Seed and tests can place the movement on a past day. The HTTP route never sets this. */
  createdAt?: Date;
}

export interface StockAdjustResult {
  movementId: string;
  variantId: string;
  type: 'OPENING' | 'PURCHASE_IN' | 'ADJUSTMENT';
  quantity: number;
  /** Stock on hand for the variant now. */
  quantityOnHand: number;
  averageCostPoisha: number;
  /** True when this key was already used with the same details and nothing new was saved. */
  replayed: boolean;
}

/**
 * Fingerprint of the adjustment the person submitted.
 * Same key plus this hash means "send the first result again".
 * Same key plus a different hash is a conflict, not a new movement.
 */
export function stockAdjustFingerprint(input: StockAdjustInput): string {
  const costCounts = input.type === 'OPENING' || input.type === 'PURCHASE_IN';
  return sha256(
    JSON.stringify({
      variantId: input.variantId,
      type: input.type,
      quantity: input.quantity,
      unitCostPoisha: costCounts ? (input.unitCostPoisha ?? null) : null,
      reason: input.reason.trim(),
    }),
  );
}

const IDEMPOTENCY_CONFLICT_MESSAGE = 'This stock change was already saved with different details.';

/** The movement already saved under this key, sent back with the variant's current stock. */
async function replayAdjustment(
  tx: DbTx,
  idempotencyKey: string,
  fingerprint: string,
): Promise<StockAdjustResult | null> {
  const previous = await tx.stockMovement.findFirst({ where: { idempotencyKey } });
  if (!previous) return null;
  if (previous.idempotencyFingerprint !== fingerprint) {
    throw new DomainError('IDEMPOTENCY_CONFLICT', IDEMPOTENCY_CONFLICT_MESSAGE, 409);
  }
  const variant = await tx.productVariant.findFirst({ where: { id: previous.variantId } });
  if (!variant) throw new DomainError('NOT_FOUND', 'That variant was not found.', 404);
  return {
    movementId: previous.id,
    variantId: previous.variantId,
    type: previous.type as StockAdjustResult['type'],
    quantity: previous.quantity,
    quantityOnHand: variant.quantityOnHand,
    averageCostPoisha: variant.averageCostPoisha,
    replayed: true,
  };
}

export async function adjustStock(actor: Actor, input: StockAdjustInput): Promise<StockAdjustResult> {
  if (!Number.isInteger(input.quantity)) {
    throw new DomainError('QUANTITY', 'Enter a whole number of pieces.');
  }
  if (input.type === 'ADJUSTMENT' && input.quantity === 0) {
    throw new DomainError('QUANTITY', 'Enter how many pieces to add or remove.');
  }
  if (input.type !== 'ADJUSTMENT' && input.quantity <= 0) {
    throw new DomainError('QUANTITY', 'Stock coming in must be more than zero.');
  }
  if ((input.type === 'OPENING' || input.type === 'PURCHASE_IN') && input.unitCostPoisha === undefined) {
    throw new DomainError('COST_REQUIRED', 'Enter the cost for stock that is coming in.');
  }

  const key = input.idempotencyKey;
  const fingerprint = key ? stockAdjustFingerprint(input) : null;

  try {
    return await withTenant(actor.businessId, actor.userId, async (tx) => {
      // Fast path: a retry of something already saved.
      if (key && fingerprint) {
        const replay = await replayAdjustment(tx, key, fingerprint);
        if (replay) return replay;
      }

      const business = await tx.business.findFirst({
        where: { id: actor.businessId, deletedAt: null },
      });
      if (!business) throw new DomainError('NOT_FOUND', 'Shop not found.', 404);

      const locked = await lockVariant(tx, actor.businessId, input.variantId);
      if (!locked) throw new DomainError('NOT_FOUND', 'That variant was not found.', 404);

      // Two clicks can arrive together. The second one waits for the row lock,
      // then sees the first one's movement here and replays it.
      if (key && fingerprint) {
        const replay = await replayAdjustment(tx, key, fingerprint);
        if (replay) return replay;
      }

      const delta = input.quantity;
      const newQty = locked.quantityOnHand + delta;
      if (business.blockNegativeStock && newQty < 0) {
        throw new DomainError('STOCK_INSUFFICIENT', 'That would make the stock negative.', 409);
      }

      let average = locked.averageCostPoisha;
      let unitCost = locked.averageCostPoisha;
      if (delta > 0 && (input.type === 'OPENING' || input.type === 'PURCHASE_IN')) {
        unitCost = input.unitCostPoisha ?? 0;
        average = nextAverageCostPoisha(
          locked.quantityOnHand,
          locked.averageCostPoisha,
          delta,
          unitCost,
        );
      }

      await tx.productVariant.updateMany({
        where: { id: locked.id },
        data: { quantityOnHand: newQty, averageCostPoisha: average },
      });
      const movement = await tx.stockMovement.create({
        data: {
          businessId: actor.businessId,
          variantId: locked.id,
          type: input.type,
          quantity: delta,
          unitCostPoisha: unitCost,
          reason: input.reason,
          createdById: actor.userId,
          createdAt: input.createdAt ?? new Date(),
          idempotencyKey: key ?? null,
          idempotencyFingerprint: fingerprint,
        },
      });
      await writeAudit(tx, {
        businessId: actor.businessId,
        userId: actor.userId,
        action: 'STOCK_ADJUST',
        entityType: 'variant',
        entityId: locked.id,
        after: { type: input.type, quantity: delta, reason: input.reason, quantityOnHand: newQty },
        ip: actor.ip,
      });
      return {
        movementId: movement.id,
        variantId: locked.id,
        type: input.type,
        quantity: delta,
        quantityOnHand: newQty,
        averageCostPoisha: average,
        replayed: false,
      };
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    // The unique key is the last line of defence, for example the same key
    // sent for two different variants at the same moment. Nothing from the
    // failed attempt was saved, because its transaction rolled back.
    if (key && fingerprint && isUniqueViolation(error)) {
      const replay = await withTenant(actor.businessId, actor.userId, (tx) =>
        replayAdjustment(tx, key, fingerprint),
      );
      if (replay) return replay;
    }
    throw error;
  }
}

export async function stockHistory(actor: Actor, variantId: string) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const variant = await tx.productVariant.findFirst({
      where: { id: variantId, deletedAt: null },
      include: { product: true },
    });
    if (!variant) throw new DomainError('NOT_FOUND', 'That variant was not found.', 404);
    const movements = await tx.stockMovement.findMany({
      where: { variantId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { variant, movements };
  });
}

export async function lowStock(actor: Actor) {
  return withTenant(actor.businessId, actor.userId, (tx) => {
    return tx.$queryRaw<
      Array<{
        id: string;
        sku: string;
        size: string;
        colour: string;
        quantityOnHand: number;
        reorderLevel: number;
        productName: string;
        productNameBn: string | null;
      }>
    >`
      SELECT
        v.id,
        v.sku,
        v.size,
        v.colour,
        v.quantity_on_hand AS "quantityOnHand",
        v.reorder_level AS "reorderLevel",
        p.name AS "productName",
        p.name_bn AS "productNameBn"
      FROM product_variants v
      JOIN products p ON p.id = v.product_id AND p.business_id = v.business_id
      WHERE v.deleted_at IS NULL
        AND p.deleted_at IS NULL
        AND p.active = true
        AND v.reorder_level > 0
        AND v.quantity_on_hand <= v.reorder_level
      ORDER BY v.quantity_on_hand ASC, p.name ASC
      LIMIT 50
    `;
  });
}
