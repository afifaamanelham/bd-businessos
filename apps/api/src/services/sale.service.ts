import type { DbTx } from '@bd/db';
import { currentSessionHash, withTenant } from '@bd/db';
import {
  DomainError,
  computeCart,
  dhakaParts,
  formatInvoiceNumber,
  nextAverageCostPoisha,
  type CartLineInput,
} from '@bd/shared';
import { writeAudit } from '../lib/audit.js';
import { isUniqueViolation } from '../lib/db-error.js';
import type { Actor } from '../types.js';
import { sha256 } from '../lib/tokens.js';
import { lockVariant, type LockedVariant } from './stock.service.js';

const saleInclude = {
  items: { orderBy: { sku: 'asc' as const } },
  payments: true,
  returns: { include: { items: true } },
  customer: true,
};

interface CustomerLock {
  id: string;
  balancePoisha: number;
}

async function lockCustomer(
  tx: DbTx,
  businessId: string,
  customerId: string,
): Promise<CustomerLock | null> {
  const rows = await tx.$queryRaw<CustomerLock[]>`
    SELECT id, balance_poisha AS "balancePoisha"
    FROM customers
    WHERE id = CAST(${customerId} AS uuid)
      AND business_id = CAST(${businessId} AS uuid)
      AND deleted_at IS NULL
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

/**
 * How much of a line's money belongs to this return.
 * The last return of a line takes whatever poisha is left, so the parts add up exactly.
 */
function sliceAmount(full: number, alreadyQty: number, returnQty: number, originalQty: number): number {
  const alreadyAmount = Math.floor((full * alreadyQty) / originalQty);
  const remainingQty = originalQty - alreadyQty;
  if (returnQty === remainingQty) return full - alreadyAmount;
  return Math.floor((full * returnQty) / originalQty);
}

/**
 * Fingerprint of the cart the cashier submitted.
 * Same key plus this hash means "send the original sale again".
 * Same key plus a different hash is a conflict, not a new sale.
 * The server price is not part of the hash: the client cannot set it.
 */
export function saleRequestFingerprint(input: {
  customerId?: string | null;
  items: Array<{ variantId: string; quantity: number; discountPoisha?: number }>;
  orderDiscountPoisha?: number;
  paymentMethod: string;
  paidPoisha: number;
}): string {
  const items = input.items
    .map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
      discountPoisha: item.discountPoisha ?? 0,
    }))
    .sort((left, right) => {
      if (left.variantId !== right.variantId) return left.variantId.localeCompare(right.variantId);
      if (left.quantity !== right.quantity) return left.quantity - right.quantity;
      return left.discountPoisha - right.discountPoisha;
    });
  return sha256(
    JSON.stringify({
      items,
      orderDiscountPoisha: input.orderDiscountPoisha ?? 0,
      customerId: input.customerId ?? null,
      paymentMethod: input.paymentMethod,
      paidPoisha: input.paidPoisha,
    }),
  );
}

async function loadSale(tx: DbTx, saleId: string) {
  return tx.sale.findFirst({ where: { id: saleId }, include: saleInclude });
}

export async function listSales(actor: Actor) {
  return withTenant(actor.businessId, actor.userId, (tx) =>
    tx.sale.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { customer: true, items: true },
    }),
  );
}

export async function getSale(actor: Actor, saleId: string) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const sale = await loadSale(tx, saleId);
    if (!sale) throw new DomainError('NOT_FOUND', 'That invoice was not found.', 404);
    return sale;
  });
}

export async function createSale(
  actor: Actor,
  input: {
    idempotencyKey: string;
    customerId?: string | null;
    items: Array<{ variantId: string; quantity: number; discountPoisha?: number }>;
    orderDiscountPoisha?: number;
    paymentMethod: 'CASH' | 'BKASH' | 'NAGAD' | 'CARD';
    paidPoisha: number;
    note?: string;
  },
  options?: { soldAt?: Date },
): Promise<{ sale: NonNullable<Awaited<ReturnType<typeof loadSale>>>; replayed: boolean }> {
  const soldAt = options?.soldAt ?? new Date();
  const fingerprint = saleRequestFingerprint(input);
  try {
    return await withTenant(actor.businessId, actor.userId, async (tx) => {
      const replay = await tx.sale.findFirst({
        where: { idempotencyKey: input.idempotencyKey },
        include: saleInclude,
      });
      if (replay) {
        if (replay.idempotencyFingerprint === fingerprint) {
          return { sale: replay, replayed: true };
        }
        throw new DomainError(
          'IDEMPOTENCY_CONFLICT',
          'This sale was already submitted with different details.',
          409,
        );
      }

      const business = await tx.business.findFirst({
        where: { id: actor.businessId, deletedAt: null },
      });
      if (!business) throw new DomainError('NOT_FOUND', 'Shop not found.', 404);

      const variantIds = [...new Set(input.items.map((item) => item.variantId))].sort();
      const locked = new Map<string, LockedVariant>();
      for (const variantId of variantIds) {
        const row = await lockVariant(tx, actor.businessId, variantId);
        if (!row) throw new DomainError('NOT_FOUND', 'One of the items is no longer available.', 404);
        locked.set(variantId, row);
      }

      const qtyByVariant = new Map<string, number>();
      for (const item of input.items) {
        qtyByVariant.set(item.variantId, (qtyByVariant.get(item.variantId) ?? 0) + item.quantity);
      }
      for (const [variantId, quantity] of qtyByVariant) {
        const row = locked.get(variantId);
        if (!row) continue;
        if (business.blockNegativeStock && row.quantityOnHand - quantity < 0) {
          throw new DomainError('STOCK_INSUFFICIENT', 'Not enough stock for that sale.', 409);
        }
      }

      const cartLines: CartLineInput[] = input.items.map((item) => {
        const row = locked.get(item.variantId);
        if (!row) throw new DomainError('NOT_FOUND', 'One of the items is no longer available.', 404);
        return {
          quantity: item.quantity,
          unitPricePoisha: row.sellingPricePoisha,
          unitCostPoisha: row.averageCostPoisha,
          discountPoisha: item.discountPoisha ?? 0,
        };
      });
      const cart = computeCart(cartLines, input.orderDiscountPoisha ?? 0, input.paidPoisha);

      let customer: CustomerLock | null = null;
      if (input.customerId) {
        customer = await lockCustomer(tx, actor.businessId, input.customerId);
        if (!customer) throw new DomainError('NOT_FOUND', 'That customer was not found.', 404);
      }
      if (cart.duePoisha > 0 && !customer) {
        throw new DomainError('CUSTOMER_REQUIRED', 'Choose a customer for a due sale.');
      }

      const sessionHash = currentSessionHash();
      const sequenceRows = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT app_private.next_invoice_number(
          ${sessionHash},
          CAST(${actor.businessId} AS uuid),
          ${dhakaParts(soldAt).year}
        ) AS n
      `;
      const sequence = Number(sequenceRows[0]?.n);
      if (!Number.isInteger(sequence) || sequence <= 0) {
        throw new DomainError('INVOICE', 'Could not create an invoice number.', 500);
      }

      const sale = await tx.sale.create({
        data: {
          businessId: actor.businessId,
          invoiceNumber: formatInvoiceNumber(dhakaParts(soldAt).year, sequence),
          customerId: customer?.id ?? null,
          subtotalPoisha: cart.subtotalPoisha,
          discountPoisha: cart.orderDiscountPoisha,
          totalPoisha: cart.totalPoisha,
          paidPoisha: cart.paidPoisha,
          duePoisha: cart.duePoisha,
          changePoisha: cart.changePoisha,
          grossProfitPoisha: cart.grossProfitPoisha,
          idempotencyKey: input.idempotencyKey,
          idempotencyFingerprint: fingerprint,
          shopName: business.name,
          shopAddress: business.address,
          shopPhone: business.phone,
          shopCity: business.city,
          note: input.note,
          createdById: actor.userId,
          createdAt: soldAt,
          items: {
            create: input.items.map((item, index) => {
              const row = locked.get(item.variantId)!;
              const line = cart.lines[index]!;
              return {
                businessId: actor.businessId,
                variantId: row.id,
                productName: row.productName,
                productNameBn: row.productNameBn,
                size: row.size,
                colour: row.colour,
                sku: row.sku,
                quantity: item.quantity,
                unitPricePoisha: row.sellingPricePoisha,
                unitCostPoisha: row.averageCostPoisha,
                discountPoisha: item.discountPoisha ?? 0,
                orderDiscountSharePoisha: line.orderDiscountSharePoisha,
                lineTotalPoisha: line.lineTotalPoisha,
              };
            }),
          },
        },
      });

      for (const [variantId, quantity] of qtyByVariant) {
        const row = locked.get(variantId)!;
        await tx.productVariant.updateMany({
          where: { id: variantId },
          data: { quantityOnHand: row.quantityOnHand - quantity },
        });
        await tx.stockMovement.create({
          data: {
            businessId: actor.businessId,
            variantId,
            type: 'SALE_OUT',
            quantity: -quantity,
            unitCostPoisha: row.averageCostPoisha,
            saleId: sale.id,
            createdById: actor.userId,
            createdAt: soldAt,
          },
        });
      }

      if (cart.paidPoisha > 0) {
        await tx.payment.create({
          data: {
            businessId: actor.businessId,
            saleId: sale.id,
            customerId: customer?.id ?? null,
            method: input.paymentMethod,
            amountPoisha: cart.paidPoisha,
            createdById: actor.userId,
            createdAt: soldAt,
          },
        });
      }

      if (cart.duePoisha > 0 && customer) {
        await tx.customerLedgerEntry.create({
          data: {
            businessId: actor.businessId,
            customerId: customer.id,
            type: 'SALE_DUE',
            amountPoisha: cart.duePoisha,
            saleId: sale.id,
            createdById: actor.userId,
            createdAt: soldAt,
          },
        });
        await tx.customer.updateMany({
          where: { id: customer.id },
          data: { balancePoisha: { increment: cart.duePoisha } },
        });
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        userId: actor.userId,
        action: 'SALE',
        entityType: 'sale',
        entityId: sale.id,
        after: { invoiceNumber: sale.invoiceNumber, totalPoisha: sale.totalPoisha },
        ip: actor.ip,
      });

      const full = await loadSale(tx, sale.id);
      if (!full) throw new DomainError('NOT_FOUND', 'That invoice was not found.', 404);
      return { sale: full, replayed: false };
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    // Prisma does not always name the unique index. Any unique failure is
    // checked against the key: same cart replays, a different cart conflicts.
    if (isUniqueViolation(error)) {
      const sale = await withTenant(actor.businessId, actor.userId, (tx) =>
        tx.sale.findFirst({ where: { idempotencyKey: input.idempotencyKey }, include: saleInclude }),
      );
      if (sale?.idempotencyFingerprint === fingerprint) return { sale, replayed: true };
      if (sale) {
        throw new DomainError(
          'IDEMPOTENCY_CONFLICT',
          'This sale was already submitted with different details.',
          409,
        );
      }
    }
    throw error;
  }
}

export async function createReturn(
  actor: Actor,
  saleId: string,
  input: {
    items: Array<{ saleItemId: string; quantity: number }>;
    refundMethod?: 'CASH' | 'BKASH' | 'NAGAD' | 'CARD';
    note?: string;
  },
  options?: { returnedAt?: Date },
) {
  const returnedAt = options?.returnedAt ?? new Date();
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const sale = await tx.sale.findFirst({
      where: { id: saleId },
      include: { items: true, returns: { include: { items: true } } },
    });
    if (!sale) throw new DomainError('NOT_FOUND', 'That invoice was not found.', 404);

    const alreadyQty = new Map<string, number>();
    for (const prior of sale.returns) {
      for (const item of prior.items) {
        alreadyQty.set(item.saleItemId, (alreadyQty.get(item.saleItemId) ?? 0) + item.quantity);
      }
    }

    const lines = input.items.map((request) => {
      const saleItem = sale.items.find((item) => item.id === request.saleItemId);
      if (!saleItem) throw new DomainError('NOT_FOUND', 'That invoice line was not found.', 404);
      const done = alreadyQty.get(saleItem.id) ?? 0;
      if (request.quantity > saleItem.quantity - done) {
        throw new DomainError('RETURN_QUANTITY', 'You cannot return more than was sold.');
      }
      const fullNet = saleItem.lineTotalPoisha - saleItem.orderDiscountSharePoisha;
      const fullProfit =
        (saleItem.unitPricePoisha - saleItem.unitCostPoisha) * saleItem.quantity -
        saleItem.discountPoisha -
        saleItem.orderDiscountSharePoisha;
      return {
        saleItem,
        quantity: request.quantity,
        lineTotalPoisha: sliceAmount(fullNet, done, request.quantity, saleItem.quantity),
        profitPoisha: sliceAmount(fullProfit, done, request.quantity, saleItem.quantity),
      };
    });

    const variantIds = [...new Set(lines.map((line) => line.saleItem.variantId))].sort();
    const locked = new Map<string, LockedVariant>();
    for (const variantId of variantIds) {
      const row = await lockVariant(tx, actor.businessId, variantId);
      if (!row) throw new DomainError('NOT_FOUND', 'That variant was not found.', 404);
      locked.set(variantId, row);
    }

    const totalPoisha = lines.reduce((sum, line) => sum + line.lineTotalPoisha, 0);
    const grossProfitPoisha = lines.reduce((sum, line) => sum + line.profitPoisha, 0);

    const priorReversal = await tx.customerLedgerEntry.aggregate({
      where: { saleId: sale.id, type: 'RETURN_REVERSAL' },
      _sum: { amountPoisha: true },
    });
    const reversedSoFar = Math.abs(priorReversal._sum.amountPoisha ?? 0);
    const remainingDue = Math.max(0, sale.duePoisha - reversedSoFar);
    const dueReversal = Math.min(totalPoisha, remainingDue);
    const cashRefund = totalPoisha - dueReversal;

    let customer: CustomerLock | null = null;
    if (sale.customerId && (dueReversal > 0 || cashRefund > 0)) {
      customer = await lockCustomer(tx, actor.businessId, sale.customerId);
    }
    if (dueReversal > 0 && !customer) {
      throw new DomainError('CUSTOMER_REQUIRED', 'This due cannot be reversed without a customer.');
    }

    const created = await tx.saleReturn.create({
      data: {
        businessId: actor.businessId,
        saleId: sale.id,
        totalPoisha,
        grossProfitPoisha,
        note: input.note,
        createdById: actor.userId,
        createdAt: returnedAt,
        items: {
          create: lines.map((line) => ({
            businessId: actor.businessId,
            saleItemId: line.saleItem.id,
            variantId: line.saleItem.variantId,
            quantity: line.quantity,
            unitPricePoisha: line.saleItem.unitPricePoisha,
            unitCostPoisha: line.saleItem.unitCostPoisha,
            lineTotalPoisha: line.lineTotalPoisha,
          })),
        },
      },
    });

    const running = new Map<string, LockedVariant>();
    for (const [id, row] of locked) running.set(id, { ...row });
    for (const line of lines) {
      const row = running.get(line.saleItem.variantId)!;
      const average = nextAverageCostPoisha(
        row.quantityOnHand,
        row.averageCostPoisha,
        line.quantity,
        line.saleItem.unitCostPoisha,
      );
      const quantityOnHand = row.quantityOnHand + line.quantity;
      await tx.productVariant.updateMany({
        where: { id: row.id },
        data: { quantityOnHand, averageCostPoisha: average },
      });
      await tx.stockMovement.create({
        data: {
          businessId: actor.businessId,
          variantId: row.id,
          type: 'RETURN_IN',
          quantity: line.quantity,
          unitCostPoisha: line.saleItem.unitCostPoisha,
          returnId: created.id,
          saleId: sale.id,
          createdById: actor.userId,
          createdAt: returnedAt,
        },
      });
      running.set(row.id, { ...row, quantityOnHand, averageCostPoisha: average });
    }

    if (dueReversal > 0 && customer) {
      await tx.customerLedgerEntry.create({
        data: {
          businessId: actor.businessId,
          customerId: customer.id,
          type: 'RETURN_REVERSAL',
          amountPoisha: -dueReversal,
          saleId: sale.id,
          returnId: created.id,
          createdById: actor.userId,
          createdAt: returnedAt,
        },
      });
      await tx.customer.updateMany({
        where: { id: customer.id },
        data: { balancePoisha: { increment: -dueReversal } },
      });
    }

    if (cashRefund > 0) {
      await tx.payment.create({
        data: {
          businessId: actor.businessId,
          saleId: sale.id,
          customerId: customer?.id ?? null,
          returnId: created.id,
          method: input.refundMethod ?? 'CASH',
          amountPoisha: -cashRefund,
          createdById: actor.userId,
          createdAt: returnedAt,
        },
      });
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'RETURN',
      entityType: 'sale_return',
      entityId: created.id,
      after: { saleId: sale.id, totalPoisha },
      ip: actor.ip,
    });

    return loadSale(tx, sale.id);
  });
}
