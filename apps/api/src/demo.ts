import { normalizeBdPhone, permissionsForRole, type Permission, type Role } from '@bd/shared';
import { DEMO } from './seed/accounts.js';

/**
 * Public demo sessions last two hours.
 * app_private.start_session uses the same interval for these phones.
 */
export const DEMO_SESSION_TTL_HOURS = 2;
export const DEMO_SESSION_TTL_MS = DEMO_SESSION_TTL_HOURS * 60 * 60 * 1000;

export const DEMO_READONLY_CODE = 'DEMO_READONLY';
export const DEMO_READONLY_MESSAGE = 'This public demo is read-only.';

/** Fictional seeded phones. A real registration uses some other number. */
export const DEMO_PHONES: readonly string[] = [
  DEMO.nobanno.ownerPhone,
  DEMO.nobanno.manager.phone,
  DEMO.nobanno.staff.phone,
  DEMO.rangdhanu.ownerPhone,
  DEMO.rangdhanu.accountant.phone,
  DEMO.bothShops.phone,
];

const DEMO_PHONE_SET = new Set<string>(DEMO_PHONES);

export function isDemoPhone(phone: string | null | undefined): boolean {
  if (!phone) return false;
  const normalized = normalizeBdPhone(phone);
  if (normalized && DEMO_PHONE_SET.has(normalized)) return true;
  return DEMO_PHONE_SET.has(phone);
}

const DEMO_READ_PERMISSIONS = new Set<Permission>([
  'dashboard.view',
  'reports.view',
  'products.view',
  'inventory.view',
  'sales.view',
  'customers.view',
  'members.view',
  'audit.view',
  'costs.view',
]);

/** View access only. The route guard is what actually rejects a write. */
export function permissionsForDemo(role: Role): Permission[] {
  return permissionsForRole(role).filter((permission) => DEMO_READ_PERMISSIONS.has(permission));
}
