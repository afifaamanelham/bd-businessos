import type { Prisma } from '@bd/db';
import type { DbTx } from '@bd/db';

export async function writeAudit(
  tx: DbTx,
  entry: {
    businessId: string;
    userId: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    before?: Prisma.InputJsonValue;
    after?: Prisma.InputJsonValue;
    ip?: string | null;
  },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      businessId: entry.businessId,
      userId: entry.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      beforeJson: entry.before,
      afterJson: entry.after,
      ip: entry.ip ?? null,
    },
  });
}
