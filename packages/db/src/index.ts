export {
  assertAppRole,
  assertAuthRoleRow,
  assertRoleRow,
  currentSessionHash,
  getPrisma,
  runWithSession,
  withTenant,
  withUser,
} from './client.js';
export { assertAuthRole, authQuery, closeAuthPool } from './auth-pool.js';
export type { DbTx, TenantScope } from './client.js';
export type { Prisma } from './generated/prisma/client.js';
