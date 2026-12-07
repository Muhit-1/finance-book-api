import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client.js';

// Who may act on whom. One rule for everything: an actor may change a target only when the actor ranks ABOVE the
// target. So an ADMIN can manage plain users, only a SUPER_ADMIN can manage an ADMIN, and nobody can manage a
// SUPER_ADMIN (a super admin is made and removed only from the server terminal).
export const ROLE_RANK: Record<UserRole, number> = { USER: 0, ADMIN: 1, SUPER_ADMIN: 2 };

/** A staff token (ADMIN, SUPER_ADMIN) is valid for less time than a normal web token. */
export const STAFF_TOKEN_TTL = '8h';

export const isStaff = (role: UserRole | undefined | null): role is 'ADMIN' | 'SUPER_ADMIN' => role === 'ADMIN' || role === 'SUPER_ADMIN';

export function canManage(actor: UserRole, target: UserRole): boolean {
  if (target === 'SUPER_ADMIN') return false;
  return ROLE_RANK[actor] > ROLE_RANK[target];
}

/** Throws unless `actor` may change `target`. A super admin target is protected from everybody, other super admins too. */
export function assertCanManage(actor: UserRole, target: UserRole): void {
  if (target === 'SUPER_ADMIN') {
    throw new ForbiddenException({ code: 'super_admin_protected', message: 'A super admin can only be changed from the server terminal.' });
  }
  if (!canManage(actor, target)) {
    throw new ForbiddenException({ code: 'not_allowed', message: 'Only a super admin can do this to an admin.' });
  }
}

/** Giving or taking the ADMIN role is for super admins only. */
export function assertCanManageAdmins(actor: UserRole): void {
  if (actor !== 'SUPER_ADMIN') {
    throw new ForbiddenException({ code: 'super_admin_only', message: 'Only a super admin can do this.' });
  }
}
