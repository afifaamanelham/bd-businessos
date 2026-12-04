/**
 * Who can do what.
 *
 * This matrix is the source of truth. The API checks it on every route.
 * Hiding a button in the website is not enough.
 *
 * OWNER       shop owner. The only role that can add staff, change roles,
 *             turn accounts off, change shop settings, and read the audit log.
 * MANAGER     day-to-day running: products, stock, sales, returns, customers.
 *             Can reset a cashier's password, but cannot change roles.
 * STAFF       cashier. Can sell, look up products and customers, and take a
 *             due payment. Cannot change prices, stock, or staff, and cannot
 *             see cost or profit.
 * ACCOUNTANT  can see reports, customers, and dues, and can record a payment.
 *             Cannot sell or change products.
 *
 * Password reset is separate from "manage members":
 * - OWNER can reset anyone in the shop.
 * - MANAGER can reset STAFF only.
 * A reset changes that person's login for every shop they belong to.
 * See SECURITY.md.
 */

export const ROLES = ['OWNER', 'MANAGER', 'STAFF', 'ACCOUNTANT'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'dashboard.view',
  'reports.view',
  'products.view',
  'products.manage',
  'inventory.view',
  'inventory.adjust',
  'sales.view',
  'sales.create',
  'sales.return',
  'customers.view',
  'customers.manage',
  'payments.receive',
  'members.view',
  'members.manage',
  'members.resetPassword',
  'settings.manage',
  'audit.view',
  'costs.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL = new Set<Permission>(PERMISSIONS);

const MANAGER = new Set<Permission>([
  'dashboard.view',
  'reports.view',
  'products.view',
  'products.manage',
  'inventory.view',
  'inventory.adjust',
  'sales.view',
  'sales.create',
  'sales.return',
  'customers.view',
  'customers.manage',
  'payments.receive',
  'members.view',
  'members.resetPassword',
  'costs.view',
]);

const STAFF = new Set<Permission>([
  'dashboard.view',
  'products.view',
  'inventory.view',
  'sales.view',
  'sales.create',
  'customers.view',
  'payments.receive',
]);

const ACCOUNTANT = new Set<Permission>([
  'dashboard.view',
  'reports.view',
  'products.view',
  'inventory.view',
  'sales.view',
  'customers.view',
  'customers.manage',
  'payments.receive',
  'costs.view',
]);

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  OWNER: ALL,
  MANAGER,
  STAFF,
  ACCOUNTANT,
};

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function permissionsForRole(role: Role): Permission[] {
  return PERMISSIONS.filter((permission) => hasPermission(role, permission));
}

/**
 * Who may issue a one-time password reset for a staff member.
 * The check is stricter than the `members.resetPassword` flag because
 * a manager must not reset an owner's password.
 */
export function canResetPassword(actor: Role, target: Role): boolean {
  if (actor === 'OWNER') return true;
  if (actor === 'MANAGER' && target === 'STAFF') return true;
  return false;
}
