import type { DbTx } from '@bd/db';
import { withTenant } from '@bd/db';
import { DomainError, nextAverageCostPoisha } from '@bd/shared';
import { writeAudit } from '../lib/audit.js';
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

export async function adjustStock(
  actor: Actor,
  input: {
    variantId: string;
    type: 'OPENING' | 'PURCHASE_IN' | 'ADJUSTMENT';
    quantity: number;
    unitCostPoisha?: number;
    reason: string;
    /** Seed and tests can place the movement on a past day. The HTTP route never sets this. */
    createdAt?: Date;
  },
) {
  if (input.type === 'ADJUSTMENT' && input.quantity === 0) {
    throw new DomainError('QUANTITY', 'Enter how many pieces to add or remove.');
  }
  if (input.type !== 'ADJUSTMENT' && input.quantity <= 0) {
    throw new DomainError('QUANTITY', 'Stock coming in must be more than zero.');
  }
  if ((input.type === 'OPENING' || input.type === 'PURCHASE_IN') && input.unitCostPoisha === undefined) {
    throw new DomainError('COST_REQUIRED', 'Enter the cost for stock that is coming in.');
  }

  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const business = await tx.business.findFirst({
      where: { id: actor.businessId, deletedAt: null },
    });
    if (!business) throw new DomainError('NOT_FOUND', 'Shop not found.', 404);

    const locked = await lockVariant(tx, actor.businessId, input.variantId);
    if (!locked) throw new DomainError('NOT_FOUND', 'That variant was not found.', 404);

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
    return { movementId: movement.id, quantityOnHand: newQty, averageCostPoisha: average };
  });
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
