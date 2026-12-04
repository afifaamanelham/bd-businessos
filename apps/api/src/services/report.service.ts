import { withTenant } from '@bd/db';
import { dhakaDayRange, dhakaParts, DomainError, isRealDateKey } from '@bd/shared';
import type { Actor } from '../types.js';

function asNumber(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value);
  return 0;
}

function dateKeysEnding(endKey: string, days: number): string[] {
  const { start } = dhakaDayRange(endKey);
  const keys: string[] = [];
  for (let ago = days - 1; ago >= 0; ago -= 1) {
    keys.push(dhakaParts(new Date(start.getTime() - ago * 24 * 60 * 60 * 1000)).dateKey);
  }
  return keys;
}

interface DayRow {
  day: string;
  total: unknown;
  profit: unknown;
}

/**
 * Plain numbers from SQL. No AI.
 * Returns are counted on the day they happen, not on the original sale day.
 * "Due" on the dashboard is what customers owe right now.
 */
export async function dashboard(actor: Actor) {
  const today = dhakaParts(new Date()).dateKey;
  return shopSummary(actor, today, 30);
}

export async function dailySummary(actor: Actor, dateKey: string) {
  if (!isRealDateKey(dateKey)) {
    throw new DomainError('DATE', 'Use a real date like 2026-12-04.');
  }
  const summary = await shopSummary(actor, dateKey, 1);
  return {
    date: dateKey,
    salesTotalPoisha: summary.today.salesTotalPoisha,
    salesCount: summary.today.salesCount,
    returnCount: summary.today.returnCount,
    itemsSold: summary.today.itemsSold,
    grossProfitPoisha: summary.today.grossProfitPoisha,
    topProducts: summary.topProducts,
    lowStock: summary.lowStock,
    customerDuesPoisha: summary.customerDuesPoisha,
    note: 'Returns are counted on the day they happen. Dues are the balance right now, not a past balance.',
  };
}

async function shopSummary(actor: Actor, endKey: string, chartDays: number) {
  const keys = dateKeysEnding(endKey, chartDays);
  const from = dhakaDayRange(keys[0] ?? endKey).start;
  const to = dhakaDayRange(endKey).end;
  const day = dhakaDayRange(endKey);

  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const businessId = actor.businessId;
    const [saleDays, returnDays, items, top, low, dues, recent] = await Promise.all([
      tx.$queryRaw<DayRow[]>`
        SELECT to_char(created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS day,
               COALESCE(SUM(total_poisha), 0) AS total,
               COALESCE(SUM(gross_profit_poisha), 0) AS profit
        FROM sales
        WHERE business_id = CAST(${businessId} AS uuid)
          AND created_at >= ${from}
          AND created_at < ${to}
        GROUP BY 1
      `,
      tx.$queryRaw<DayRow[]>`
        SELECT to_char(created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS day,
               COALESCE(SUM(total_poisha), 0) AS total,
               COALESCE(SUM(gross_profit_poisha), 0) AS profit
        FROM sale_returns
        WHERE business_id = CAST(${businessId} AS uuid)
          AND created_at >= ${from}
          AND created_at < ${to}
        GROUP BY 1
      `,
      tx.$queryRaw<Array<{ sold: unknown; returned: unknown; sales_count: unknown; return_count: unknown }>>`
        SELECT
          (SELECT COALESCE(SUM(si.quantity), 0)
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id AND s.business_id = si.business_id
            WHERE s.business_id = CAST(${businessId} AS uuid)
              AND s.created_at >= ${day.start} AND s.created_at < ${day.end}) AS sold,
          (SELECT COALESCE(SUM(ri.quantity), 0)
             FROM sale_return_items ri
             JOIN sale_returns r ON r.id = ri.return_id AND r.business_id = ri.business_id
            WHERE r.business_id = CAST(${businessId} AS uuid)
              AND r.created_at >= ${day.start} AND r.created_at < ${day.end}) AS returned,
          (SELECT COUNT(*) FROM sales
            WHERE business_id = CAST(${businessId} AS uuid)
              AND created_at >= ${day.start} AND created_at < ${day.end}) AS sales_count,
          (SELECT COUNT(*) FROM sale_returns
            WHERE business_id = CAST(${businessId} AS uuid)
              AND created_at >= ${day.start} AND created_at < ${day.end}) AS return_count
      `,
      tx.$queryRaw<
        Array<{ id: string; name: string; nameBn: string | null; quantity: unknown }>
      >`
        SELECT p.id, p.name, p.name_bn AS "nameBn",
               SUM(si.quantity)::bigint AS quantity
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id AND s.business_id = si.business_id
        JOIN product_variants v ON v.id = si.variant_id AND v.business_id = si.business_id
        JOIN products p ON p.id = v.product_id AND p.business_id = v.business_id
        WHERE s.business_id = CAST(${businessId} AS uuid)
          AND s.created_at >= ${from}
          AND s.created_at < ${to}
        GROUP BY p.id, p.name, p.name_bn
        ORDER BY quantity DESC
        LIMIT 5
      `,
      tx.$queryRaw<
        Array<{
          id: string;
          sku: string;
          size: string;
          colour: string;
          quantityOnHand: number;
          reorderLevel: number;
          productName: string;
          productNameBn: string | null;
          totalCount: unknown;
        }>
      >`
        SELECT v.id, v.sku, v.size, v.colour,
               v.quantity_on_hand AS "quantityOnHand",
               v.reorder_level AS "reorderLevel",
               p.name AS "productName",
               p.name_bn AS "productNameBn",
               COUNT(*) OVER() AS "totalCount"
        FROM product_variants v
        JOIN products p ON p.id = v.product_id AND p.business_id = v.business_id
        WHERE v.business_id = CAST(${businessId} AS uuid)
          AND v.deleted_at IS NULL
          AND p.deleted_at IS NULL
          AND p.active = true
          AND v.reorder_level > 0
          AND v.quantity_on_hand <= v.reorder_level
        ORDER BY v.quantity_on_hand ASC
        LIMIT 8
      `,
      tx.$queryRaw<Array<{ total: unknown }>>`
        SELECT COALESCE(SUM(balance_poisha), 0) AS total
        FROM customers
        WHERE business_id = CAST(${businessId} AS uuid)
          AND deleted_at IS NULL
      `,
      tx.sale.findMany({
        where: { createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { customer: true },
      }),
    ]);

    const salesByDay = new Map(saleDays.map((row) => [row.day, row]));
    const returnsByDay = new Map(returnDays.map((row) => [row.day, row]));
    const chart = keys.map((key) => {
      const sold = salesByDay.get(key);
      const returned = returnsByDay.get(key);
      return {
        date: key,
        salesTotalPoisha: asNumber(sold?.total) - asNumber(returned?.total),
        grossProfitPoisha: asNumber(sold?.profit) - asNumber(returned?.profit),
      };
    });

    const todaySales = salesByDay.get(endKey);
    const todayReturns = returnsByDay.get(endKey);
    const itemRow = items[0];

    return {
      today: {
        salesTotalPoisha: asNumber(todaySales?.total) - asNumber(todayReturns?.total),
        grossProfitPoisha: asNumber(todaySales?.profit) - asNumber(todayReturns?.profit),
        salesCount: asNumber(itemRow?.sales_count),
        returnCount: asNumber(itemRow?.return_count),
        itemsSold: asNumber(itemRow?.sold) - asNumber(itemRow?.returned),
      },
      chart,
      topProducts: top.map((row) => ({
        id: row.id,
        name: row.name,
        nameBn: row.nameBn,
        quantity: asNumber(row.quantity),
      })),
      lowStock: low.map(({ totalCount: _totalCount, ...row }) => row),
      lowStockCount: asNumber(low[0]?.totalCount),
      customerDuesPoisha: asNumber(dues[0]?.total),
      recentSales: recent.map((sale) => ({
        id: sale.id,
        invoiceNumber: sale.invoiceNumber,
        totalPoisha: sale.totalPoisha,
        duePoisha: sale.duePoisha,
        createdAt: sale.createdAt,
        customerName: sale.customer?.name ?? null,
      })),
    };
  });
}

export async function listAudit(actor: Actor) {
  return withTenant(actor.businessId, actor.userId, (tx) =>
    tx.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { name: true } } },
    }),
  );
}

export async function updateSettings(
  actor: Actor,
  input: {
    name?: string;
    address?: string | null;
    phone?: string | null;
    city?: string | null;
    blockNegativeStock?: boolean;
  },
) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const result = await tx.business.updateMany({
      where: { id: actor.businessId, deletedAt: null },
      data: input,
    });
    if (result.count === 0) {
      throw new DomainError('FORBIDDEN', 'Only the owner can change shop settings.', 403);
    }
    return tx.business.findFirst({ where: { id: actor.businessId } });
  });
}
