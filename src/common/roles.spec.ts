import { describe, expect, it } from 'vitest';
import { assertCanManage, assertCanManageAdmins, canManage, isStaff } from './roles.js';

type Role = 'USER' | 'ADMIN' | 'SUPER_ADMIN';

describe('who may manage whom', () => {
  // actor, target, allowed
  const matrix: [Role, Role, boolean][] = [
    ['USER', 'USER', false],
    ['USER', 'ADMIN', false],
    ['USER', 'SUPER_ADMIN', false],
    ['ADMIN', 'USER', true],
    ['ADMIN', 'ADMIN', false],
    ['ADMIN', 'SUPER_ADMIN', false],
    ['SUPER_ADMIN', 'USER', true],
    ['SUPER_ADMIN', 'ADMIN', true],
    ['SUPER_ADMIN', 'SUPER_ADMIN', false],
  ];
  it.each(matrix)('%s acting on %s is %s', (actor, target, allowed) => {
    expect(canManage(actor, target)).toBe(allowed);
    if (allowed) expect(() => assertCanManage(actor, target)).not.toThrow();
    else expect(() => assertCanManage(actor, target)).toThrow();
  });

  it('protects a super admin from everybody, other super admins included, with its own code', () => {
    for (const actor of ['ADMIN', 'SUPER_ADMIN'] as Role[]) {
      expect(() => assertCanManage(actor, 'SUPER_ADMIN')).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'super_admin_protected' }) }));
    }
  });

  it('tells an admin who tries to touch another admin that only a super admin can', () => {
    expect(() => assertCanManage('ADMIN', 'ADMIN')).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'not_allowed' }) }));
  });

  it('lets only a super admin give or take the admin role', () => {
    expect(() => assertCanManageAdmins('SUPER_ADMIN')).not.toThrow();
    expect(() => assertCanManageAdmins('ADMIN')).toThrow();
    expect(() => assertCanManageAdmins('USER')).toThrow();
  });

  it('knows who is staff', () => {
    expect([isStaff('USER'), isStaff('ADMIN'), isStaff('SUPER_ADMIN'), isStaff(undefined)]).toEqual([false, true, true, false]);
  });
});
