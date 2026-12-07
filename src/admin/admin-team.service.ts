import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { assertCanManageAdmins } from '../common/roles.js';
import { AdminAuditService } from '../platform/admin-audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { statusOf, USER_LIST_SELECT, type StaffActor } from './admin-users.service.js';

// Who has power in the admin panel. Anyone staff can read the list; only a super admin can give or take the ADMIN role.
// The SUPER_ADMIN role is never touched here: it is made and removed only from the server terminal (src/cli/superadmin).
@Injectable()
export class AdminTeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
  ) {}

  async list() {
    const rows = await this.prisma.user.findMany({ where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } }, select: USER_LIST_SELECT, orderBy: [{ role: 'desc' }, { createdAt: 'asc' }], take: 200 });
    return rows.map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, status: statusOf(u), lastSeenAt: u.lastSeenAt, createdAt: u.createdAt }));
  }

  /** Gives the ADMIN role to somebody who already has an account (a new address cannot be reserved: emails are not verified). */
  async createAdmin(actor: StaffActor, rawEmail: string) {
    assertCanManageAdmins(actor.role);
    const email = rawEmail.trim().toLowerCase();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email }, select: { id: true, email: true, name: true, role: true, disabledAt: true } });
      if (!existing) throw new NotFoundException({ code: 'no_account', message: 'Nobody has signed up with that address yet. Ask them to create an account first.' });
      if (existing.role === 'SUPER_ADMIN') {
        throw new ConflictException({ code: 'super_admin_protected', message: 'That person is already a super admin.' });
      }
      if (existing.role === 'ADMIN') throw new ConflictException({ code: 'already_admin', message: 'That person is already an admin.' });
      if (existing.disabledAt) throw new ConflictException({ code: 'account_disabled', message: 'Activate this account before making it an admin.' });
      const user = await tx.user.update({ where: { id: existing.id }, data: { role: 'ADMIN' }, select: { id: true, email: true, name: true } });
      await this.audit.record(tx, { actor, via: 'web', action: 'admin.create', target: { id: user.id, email: user.email }, ip: actor.ip });
      return { id: user.id, email: user.email, role: 'ADMIN' as const };
    });
  }

  /** Takes the ADMIN role away (the person keeps their account and books). Their tickets are handed back to the inbox. */
  async removeAdmin(actor: StaffActor, id: string) {
    assertCanManageAdmins(actor.role);
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.user.findUnique({ where: { id }, select: { id: true, email: true, role: true } });
      if (!target) throw new NotFoundException('Person not found');
      if (target.role === 'SUPER_ADMIN') {
        throw new ConflictException({ code: 'super_admin_protected', message: 'A super admin can only be changed from the server terminal.' });
      }
      if (target.role !== 'ADMIN') throw new ConflictException({ code: 'not_admin', message: 'That person is not an admin.' });
      await tx.supportTicket.updateMany({ where: { assignedToId: id }, data: { assignedToId: null, assignedToName: null } });
      await tx.user.update({ where: { id }, data: { role: 'USER' } });
      await this.audit.record(tx, { actor, via: 'web', action: 'admin.remove', target: { id, email: target.email }, ip: actor.ip });
      return { id, role: 'USER' as const };
    });
  }
}
