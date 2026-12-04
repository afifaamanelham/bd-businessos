import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaClient, type Prisma } from '@prisma/client';

/**
 * Every tenant query runs inside this store.
 * The Prisma extension below copies businessId onto the query,
 * and the transaction sets the Postgres session variable used by row level security.
 * Both are required: the extension is a backup, the database rule is the real lock.
 */
interface TenantContext {
  businessId: string;
  userId: string;
}

const tenantContext = new AsyncLocalStorage<TenantContext>();

const TENANT_MODELS = new Set([
  'Membership',
  'Category',
  'Product',
  'ProductVariant',
  'StockMovement',
  'Customer',
  'CustomerLedgerEntry',
  'Sale',
  'SaleItem',
  'Payment',
  'SaleReturn',
  'SaleReturnItem',
  'InvoiceCounter',
  'AuditLog',
  'PasswordResetToken',
]);

const SCOPED_READS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function applyBusinessId(operation: string, args: object, businessId: string): void {
  const record = args as { where?: Record<string, unknown>; data?: unknown };
  if (operation === 'create' && isRecord(record.data)) {
    record.data = { ...record.data, businessId };
    return;
  }
  if (operation === 'createMany' && Array.isArray(record.data)) {
    record.data = record.data.map((row: unknown) =>
      isRecord(row) ? { ...row, businessId } : row,
    );
    return;
  }
  if (SCOPED_READS.has(operation)) {
    record.where = { ...(record.where ?? {}), businessId };
  }
}

function buildClient() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is missing. Copy .env.example to .env.');
  }

  return new PrismaClient({
    datasources: { db: { url } },
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  }).$extends({
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          const current = tenantContext.getStore();
          if (current && TENANT_MODELS.has(model)) {
            applyBusinessId(operation, args, current.businessId);
          }
          return query(args);
        },
      },
    },
  });
}

type ExtendedClient = ReturnType<typeof buildClient>;

let client: ExtendedClient | null = null;

export function getPrisma(): ExtendedClient {
  if (!client) client = buildClient();
  return client;
}

export type DbTx = Prisma.TransactionClient;

const transactionOptions = { maxWait: 5_000, timeout: 20_000 };

/**
 * Run database work for one shop.
 * set_config(..., true) lasts only until this transaction ends,
 * so a pooled connection cannot leak one shop's id into the next request.
 */
export async function withTenant<T>(
  businessId: string,
  userId: string,
  fn: (tx: DbTx) => Promise<T>,
): Promise<T> {
  return tenantContext.run({ businessId, userId }, () =>
    getPrisma().$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_business_id', ${businessId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId}, true)`;
      return fn(tx as unknown as DbTx);
    }, transactionOptions),
  );
}

/** A signed-in person, before a shop is required (for example the shop switcher). */
export async function withUser<T>(userId: string, fn: (tx: DbTx) => Promise<T>): Promise<T> {
  return getPrisma().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId}, true)`;
    return fn(tx as unknown as DbTx);
  }, transactionOptions);
}

/**
 * Refuse to start if we are connected as a role that can bypass row level security.
 * This is the last line of defence against pointing DATABASE_URL at the migration role.
 */
export interface AppRoleRow {
  role_name: string;
  bypass: boolean;
  superuser: boolean;
}

/**
 * The API may connect only as app_user, and that role must not be a superuser
 * and must not bypass row level security. A superuser skips the shop rules
 * even when rolbypassrls is false.
 */
export function assertRoleRow(row: AppRoleRow | undefined): void {
  if (!row || row.role_name !== 'app_user' || row.bypass !== false || row.superuser !== false) {
    throw new Error(
      `The API must connect as app_user with NOSUPERUSER and NOBYPASSRLS. Connected as ${row?.role_name ?? 'unknown'} (super=${String(row?.superuser)}, bypass=${String(row?.bypass)}).`,
    );
  }
}

export async function assertAppRole(): Promise<void> {
  const rows = await getPrisma().$queryRaw<AppRoleRow[]>`
    SELECT rolname AS role_name, rolbypassrls AS bypass, rolsuper AS superuser
    FROM pg_roles
    WHERE rolname = current_user
  `;
  assertRoleRow(rows[0]);
}
