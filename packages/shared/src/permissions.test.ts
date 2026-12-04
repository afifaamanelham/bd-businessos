import { describe, expect, it } from 'vitest';
import { canResetPassword, hasPermission, permissionsForRole } from './permissions.js';

describe('permission matrix', () => {
  it('lets the owner do everything and the cashier only sell', () => {
    expect(hasPermission('OWNER', 'audit.view')).toBe(true);
    expect(hasPermission('OWNER', 'members.manage')).toBe(true);
    expect(hasPermission('STAFF', 'sales.create')).toBe(true);
    expect(hasPermission('STAFF', 'products.manage')).toBe(false);
    expect(hasPermission('STAFF', 'inventory.adjust')).toBe(false);
    expect(hasPermission('STAFF', 'members.view')).toBe(false);
    expect(hasPermission('STAFF', 'costs.view')).toBe(false);
    expect(hasPermission('OWNER', 'costs.view')).toBe(true);
  });

  it('lets a manager run the shop but not change who owns it', () => {
    expect(hasPermission('MANAGER', 'sales.return')).toBe(true);
    expect(hasPermission('MANAGER', 'members.resetPassword')).toBe(true);
    expect(hasPermission('MANAGER', 'members.manage')).toBe(false);
    expect(hasPermission('MANAGER', 'settings.manage')).toBe(false);
    expect(hasPermission('MANAGER', 'audit.view')).toBe(false);
    expect(hasPermission('MANAGER', 'costs.view')).toBe(true);
  });

  it('lets an accountant see money but not sell', () => {
    expect(hasPermission('ACCOUNTANT', 'reports.view')).toBe(true);
    expect(hasPermission('ACCOUNTANT', 'payments.receive')).toBe(true);
    expect(hasPermission('ACCOUNTANT', 'sales.create')).toBe(false);
    expect(hasPermission('ACCOUNTANT', 'products.manage')).toBe(false);
    expect(hasPermission('ACCOUNTANT', 'costs.view')).toBe(true);
  });

  it('returns every permission the role actually has', () => {
    expect(permissionsForRole('STAFF')).toContain('sales.create');
    expect(permissionsForRole('STAFF')).not.toContain('audit.view');
  });

  it('limits who can reset a password', () => {
    expect(canResetPassword('OWNER', 'STAFF')).toBe(true);
    expect(canResetPassword('OWNER', 'OWNER')).toBe(true);
    expect(canResetPassword('MANAGER', 'STAFF')).toBe(true);
    expect(canResetPassword('MANAGER', 'OWNER')).toBe(false);
    expect(canResetPassword('MANAGER', 'ACCOUNTANT')).toBe(false);
    expect(canResetPassword('STAFF', 'STAFF')).toBe(false);
  });
});
