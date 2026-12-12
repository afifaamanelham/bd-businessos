import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/prisma/client.js';

/**
 * Every shop query runs inside this store.
 * The Prisma extension copies businessId onto the query.
 * The transaction copies the session-cookie hash into Postgres.
 * The hash is what row level security trusts. A user id setting is not.
 */
export interface TenantScope {
  businessId: string;
  userId: string;
  sessionTokenHash: string;
}

const tenantContext = new AsyncLocalStorage<TenantScope>();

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

  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 1_000,
    allowExitOnIdle: true,
  });
  const adapter = new PrismaPg(pool, { disposeExternalPool: true });
  return new PrismaClient({
    adapter,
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

/** The cookie hash for this request. Shop code reads it. Callers cannot pass a user id instead. */
export function currentSessionHash(): string {
  const hash = tenantContext.getStore()?.sessionTokenHash;
  if (!hash) {
    throw new Error('A shop query needs the session cookie hash.');
  }
  return hash;
}

export function runWithSession<T>(scope: TenantScope, fn: () => T): T {
  return tenantContext.run(scope, fn);
}

/**
 * Run database work for one shop.
 * set_config(..., true) lasts only until this transaction ends,
 * so a pooled connection cannot leak one shop's cookie into the next request.
 */
export async function withTenant<T>(
  businessId: string,
  userId: string,
  fn: (tx: DbTx) => Promise<T>,
): Promise<T> {
  const sessionTokenHash = currentSessionHash();
  return tenantContext.run({ businessId, userId, sessionTokenHash }, () =>
    getPrisma().$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.session_token_hash', ${sessionTokenHash}, true)`;
      return fn(tx as unknown as DbTx);
    }, transactionOptions),
  );
}

/** A signed-in person, before a shop is required (for example the shop switcher). */
export async function withUser<T>(userId: string, fn: (tx: DbTx) => Promise<T>): Promise<T> {
  const sessionTokenHash = currentSessionHash();
  return tenantContext.run({ businessId: '', userId, sessionTokenHash }, () =>
    getPrisma().$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.session_token_hash', ${sessionTokenHash}, true)`;
      return fn(tx as unknown as DbTx);
    }, transactionOptions),
  );
}

export interface AppRoleRow {
  role_name: string;
  bypass: boolean;
  superuser: boolean;
}

/**
 * The shop pool may connect only as app_user, and that role must not be a superuser
 * and must not bypass row level security.
 */
export function assertRoleRow(row: AppRoleRow | undefined): void {
  if (!row || row.role_name !== 'app_user' || row.bypass !== false || row.superuser !== false) {
    throw new Error(
      `The API must connect as app_user with NOSUPERUSER and NOBYPASSRLS. Connected as ${row?.role_name ?? 'unknown'} (super=${String(row?.superuser)}, bypass=${String(row?.bypass)}).`,
    );
  }
}

/** The auth pool may connect only as app_auth. A swapped URL fails before listen. */
export function assertAuthRoleRow(row: AppRoleRow | undefined): void {
  if (!row || row.role_name !== 'app_auth' || row.bypass !== false || row.superuser !== false) {
    throw new Error(
      `The auth pool must connect as app_auth with NOSUPERUSER and NOBYPASSRLS. Connected as ${row?.role_name ?? 'unknown'} (super=${String(row?.superuser)}, bypass=${String(row?.bypass)}).`,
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
