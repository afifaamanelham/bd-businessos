import type { DbTx } from '@bd/db';
import { withTenant } from '@bd/db';
import { DomainError } from '@bd/shared';
import { writeAudit } from '../lib/audit.js';
import type { Actor } from '../types.js';

async function lockCustomer(tx: DbTx, customerId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string; balancePoisha: number }>>`
    SELECT id, balance_poisha AS "balancePoisha"
    FROM customers
    WHERE id = CAST(${customerId} AS uuid)
      AND deleted_at IS NULL
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function listCustomers(actor: Actor, duesOnly: boolean) {
  return withTenant(actor.businessId, actor.userId, (tx) =>
    tx.customer.findMany({
      where: {
        deletedAt: null,
        ...(duesOnly ? { balancePoisha: { gt: 0 } } : {}),
      },
      orderBy: [{ balancePoisha: 'desc' }, { name: 'asc' }],
    }),
  );
}

export async function createCustomer(
  actor: Actor,
  input: { name: string; phone?: string; address?: string; notes?: string },
) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const customer = await tx.customer.create({
      data: { ...input, businessId: actor.businessId, phone: input.phone ?? null },
    });
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'CREATE',
      entityType: 'customer',
      entityId: customer.id,
      after: { name: customer.name },
      ip: actor.ip,
    });
    return customer;
  });
}

export async function getCustomer(actor: Actor, customerId: string) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const customer = await tx.customer.findFirst({
      where: { id: customerId, deletedAt: null },
    });
    if (!customer) throw new DomainError('NOT_FOUND', 'That customer was not found.', 404);
    const [ledger, sales, payments] = await Promise.all([
      tx.customerLedgerEntry.findMany({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      tx.sale.findMany({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      tx.payment.findMany({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    return { customer, ledger, sales, payments };
  });
}

export async function updateCustomer(
  actor: Actor,
  customerId: string,
  input: { name?: string; phone?: string; address?: string; notes?: string },
) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const existing = await tx.customer.findFirst({ where: { id: customerId, deletedAt: null } });
    if (!existing) throw new DomainError('NOT_FOUND', 'That customer was not found.', 404);
    await tx.customer.updateMany({ where: { id: customerId }, data: input });
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'UPDATE',
      entityType: 'customer',
      entityId: customerId,
      before: { name: existing.name, phone: existing.phone },
      after: input,
      ip: actor.ip,
    });
    return tx.customer.findFirst({ where: { id: customerId } });
  });
}

export async function receivePayment(
  actor: Actor,
  customerId: string,
  input: { amountPoisha: number; method: 'CASH' | 'BKASH' | 'NAGAD' | 'CARD'; note?: string },
) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const customer = await lockCustomer(tx, customerId);
    if (!customer) throw new DomainError('NOT_FOUND', 'That customer was not found.', 404);
    if (input.amountPoisha > customer.balancePoisha) {
      throw new DomainError('OVERPAY', 'That is more than the customer owes.');
    }

    const payment = await tx.payment.create({
      data: {
        businessId: actor.businessId,
        customerId,
        method: input.method,
        amountPoisha: input.amountPoisha,
        note: input.note ?? null,
        createdById: actor.userId,
      },
    });
    await tx.customerLedgerEntry.create({
      data: {
        businessId: actor.businessId,
        customerId,
        type: 'PAYMENT',
        amountPoisha: -input.amountPoisha,
        paymentId: payment.id,
        note: input.note ?? null,
        createdById: actor.userId,
      },
    });
    await tx.customer.updateMany({
      where: { id: customerId },
      data: { balancePoisha: { decrement: input.amountPoisha } },
    });
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'PAYMENT',
      entityType: 'customer',
      entityId: customerId,
      after: { amountPoisha: input.amountPoisha, method: input.method },
      ip: actor.ip,
    });
    return {
      paymentId: payment.id,
      balancePoisha: customer.balancePoisha - input.amountPoisha,
    };
  });
}
