import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { assertCanManage } from '../common/roles.js';
import { Prisma, type UserRole } from '../generated/prisma/client.js';
import { AccountRemovalService } from '../me/account-removal.service.js';
import { ActivityService } from '../platform/activity.service.js';
import { AdminAuditService } from '../platform/admin-audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { UsersQueryDto } from './dto/admin.dto.js';

export interface StaffActor {
  id: string;
  email: string;
  role: UserRole;
  ip?: string;
}

export type UserStatus = 'active' | 'disabled';

export const statusOf = (u: { disabledAt: Date | null }): UserStatus => (u.disabledAt ? 'disabled' : 'active');

// The ONLY user fields the admin panel may read. Never the password hash or anything about money.
export const USER_LIST_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
  lastLoginAt: true,
  lastSeenAt: true,
  signupPlatform: true,
  disabledAt: true,
} satisfies Prisma.UserSelect;

const DAY_MS = 86_400_000;

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
    private readonly removal: AccountRemovalService,
    private readonly activity: ActivityService,
  ) {}

  private where(q: UsersQueryDto, now: Date): Prisma.UserWhereInput {
    const and: Prisma.UserWhereInput[] = [];
    if (q.search?.trim()) {
      const s = q.search.trim();
      and.push({ OR: [{ email: { contains: s } }, { name: { contains: s } }] });
    }
    if (q.role) and.push({ role: q.role });
    if (q.platform) and.push({ signupPlatform: q.platform });
    if (q.status === 'disabled') and.push({ disabledAt: { not: null } });
    if (q.status === 'active') and.push({ disabledAt: null });
    if (q.seen === 'never') and.push({ lastSeenAt: null });
    else if (q.seen) and.push({ lastSeenAt: { gte: new Date(now.getTime() - Number(q.seen) * DAY_MS) } });
    return and.length ? { AND: and } : {};
  }

  async list(q: UsersQueryDto, now: Date = new Date()) {
    const take = Math.min(Math.max(q.limit ?? 25, 1), 50);
    const orderBy: Prisma.UserOrderByWithRelationInput[] =
      q.sort === 'seen' ? [{ lastSeenAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }] : q.sort === 'name' ? [{ name: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'asc' }];
    const rows = await this.prisma.user.findMany({
      where: this.where(q, now),
      select: USER_LIST_SELECT,
      orderBy,
      take: take + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    const ids = page.map((u) => u.id);
    const since = new Date(now.getTime() - 30 * DAY_MS);

    const [owned, usage] = await Promise.all([
      this.prisma.business.findMany({ where: { ownerId: { in: ids } }, select: { id: true, ownerId: true } }),
      this.prisma.usageDay.groupBy({ by: ['userId'], where: { userId: { in: ids }, day: { gte: since } }, _sum: { activeSeconds: true } }),
    ]);
    const tableCounts = await this.prisma.dataTable.groupBy({ by: ['businessId'], where: { businessId: { in: owned.map((b) => b.id) }, deletedAt: null }, _count: { _all: true } });
    const tablesByBusiness = new Map(tableCounts.map((t) => [t.businessId, t._count._all]));
    const businesses = new Map<string, number>();
    const tables = new Map<string, number>();
    for (const b of owned) {
      businesses.set(b.ownerId, (businesses.get(b.ownerId) ?? 0) + 1);
      tables.set(b.ownerId, (tables.get(b.ownerId) ?? 0) + (tablesByBusiness.get(b.id) ?? 0));
    }
    const seconds = new Map(usage.map((u) => [u.userId, u._sum.activeSeconds ?? 0]));

    return {
      items: page.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        status: statusOf(u),
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt,
        lastSeenAt: u.lastSeenAt,
        signupPlatform: u.signupPlatform,
        businesses: businesses.get(u.id) ?? 0,
        tables: tables.get(u.id) ?? 0,
        activeSeconds30d: seconds.get(u.id) ?? 0,
      })),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
    };
  }

  /** One person for the admin panel: who they are, counts, usage, tables opened, devices, activity, tickets. No content. */
  async detail(id: string, now: Date = new Date()) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { ...USER_LIST_SELECT, disabledReason: true, disabledById: true } });
    if (!user) throw new NotFoundException('Person not found');
    const since = new Date(now.getTime() - 30 * DAY_MS);

    const [businesses, usage, opens, sessions, events, tickets, disabledBy] = await Promise.all([
      this.prisma.business.findMany({ where: { ownerId: id }, select: { id: true, name: true, currency: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 100 }),
      this.prisma.usageDay.findMany({ where: { userId: id, day: { gte: since } }, orderBy: { day: 'asc' }, select: { day: true, platform: true, activeSeconds: true, requests: true, tableOpens: true } }),
      this.prisma.tableOpenStat.findMany({
        where: { userId: id },
        orderBy: { lastOpenedAt: 'desc' },
        take: 50,
        select: { openCount: true, lastOpenedAt: true, table: { select: { id: true, name: true, business: { select: { id: true, name: true } } } } },
      }),
      this.prisma.refreshToken.findMany({
        where: { userId: id, revokedAt: null, expiresAt: { gt: now } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, deviceName: true, platform: true, createdAt: true, lastUsedAt: true },
      }),
      this.prisma.activityEvent.findMany({ where: { userId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 }),
      this.prisma.supportTicket.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, number: true, subject: true, status: true, createdAt: true } }),
      user.disabledById ? this.prisma.user.findUnique({ where: { id: user.disabledById }, select: { name: true, email: true } }) : null,
    ]);
    const tableCounts = await this.prisma.dataTable.groupBy({ by: ['businessId'], where: { businessId: { in: businesses.map((b) => b.id) }, deletedAt: null }, _count: { _all: true } });
    const perBusiness = new Map(tableCounts.map((t) => [t.businessId, t._count._all]));
    const [entries, invoices] = await Promise.all([
      this.prisma.transaction.count({ where: { business: { ownerId: id } } }),
      this.prisma.invoice.count({ where: { business: { ownerId: id } } }),
    ]);

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        status: statusOf(user),
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt,
        lastSeenAt: user.lastSeenAt,
        signupPlatform: user.signupPlatform,
        disabledAt: user.disabledAt,
        disabledReason: user.disabledReason,
        disabledBy: disabledBy ? disabledBy.name || disabledBy.email : null,
      },
      counts: { businesses: businesses.length, tables: [...perBusiness.values()].reduce((a, b) => a + b, 0), entries, invoices },
      businesses: businesses.map((b) => ({ id: b.id, name: b.name, currency: b.currency, createdAt: b.createdAt, tables: perBusiness.get(b.id) ?? 0 })),
      usage: usage.map((u) => ({ day: u.day.toISOString().slice(0, 10), platform: u.platform, activeSeconds: u.activeSeconds, requests: u.requests, tableOpens: u.tableOpens })),
      tablesOpened: opens.map((o) => ({ tableId: o.table.id, table: o.table.name, businessId: o.table.business.id, business: o.table.business.name, openCount: o.openCount, lastOpenedAt: o.lastOpenedAt })),
      sessions,
      activity: events.map((e) => ({ id: e.id, type: e.type, platform: e.platform, createdAt: e.createdAt, detail: e.detail })),
      tickets,
    };
  }

  // ---- actions ------------------------------------------------------------------------------------------------

  private async target(tx: Prisma.TransactionClient | PrismaService, id: string) {
    const target = await tx.user.findUnique({ where: { id }, select: { id: true, email: true, name: true, role: true, disabledAt: true } });
    if (!target) throw new NotFoundException('Person not found');
    return target;
  }

  private assertNotSelf(actor: StaffActor, targetId: string) {
    if (actor.id === targetId) throw new BadRequestException({ code: 'cannot_target_self', message: 'You cannot do this to your own account.' });
  }

  /** Deactivates: no sign-in, no refresh, no push, signed out everywhere. Their data is kept. Repeating it changes nothing. */
  async disable(actor: StaffActor, id: string, reason: string) {
    this.assertNotSelf(actor, id);
    return this.prisma.$transaction(async (tx) => {
      const target = await this.target(tx, id);
      assertCanManage(actor.role, target.role);
      if (target.disabledAt) return { id, status: 'disabled' as const };
      const now = new Date();
      await tx.user.update({ where: { id }, data: { disabledAt: now, disabledReason: reason.trim().slice(0, 200), disabledById: actor.id, tokensValidAfter: now } });
      await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      await tx.deviceToken.deleteMany({ where: { userId: id } });
      await this.audit.record(tx, { actor, via: 'web', action: 'user.disable', target: { id, email: target.email }, reason, ip: actor.ip });
      return { id, status: 'disabled' as const };
    });
  }

  async enable(actor: StaffActor, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const target = await this.target(tx, id);
      assertCanManage(actor.role, target.role);
      if (!target.disabledAt) return { id, status: 'active' as const };
      await tx.user.update({ where: { id }, data: { disabledAt: null, disabledReason: null, disabledById: null } });
      await this.audit.record(tx, { actor, via: 'web', action: 'user.enable', target: { id, email: target.email }, ip: actor.ip });
      return { id, status: 'active' as const };
    });
  }

  /** Signs the person out of every device at once (their current access tokens stop working too). */
  async logoutAll(actor: StaffActor, id: string) {
    this.assertNotSelf(actor, id);
    return this.prisma.$transaction(async (tx) => {
      const target = await this.target(tx, id);
      assertCanManage(actor.role, target.role);
      const now = new Date();
      await tx.user.update({ where: { id }, data: { tokensValidAfter: now } });
      const { count } = await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      await tx.deviceToken.deleteMany({ where: { userId: id } });
      await this.audit.record(tx, { actor, via: 'web', action: 'user.logout_all', target: { id, email: target.email }, detail: { sessions: count }, ip: actor.ip });
      return { id, sessionsEnded: count };
    });
  }

  /** Ends one device of the person (all tokens of its family). */
  async revokeSession(actor: StaffActor, userId: string, sessionId: string) {
    return this.prisma.$transaction(async (tx) => {
      const target = await this.target(tx, userId);
      assertCanManage(actor.role, target.role);
      const row = await tx.refreshToken.findFirst({ where: { id: sessionId, userId }, select: { familyId: true } });
      if (!row) throw new NotFoundException('Session not found');
      await tx.refreshToken.updateMany({ where: { familyId: row.familyId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, { actor, via: 'web', action: 'user.session_revoke', target: { id: userId, email: target.email }, ip: actor.ip });
      return { id: sessionId };
    });
  }

  async deletePreview(actor: StaffActor, id: string) {
    const target = await this.target(this.prisma, id);
    assertCanManage(actor.role, target.role);
    return { email: target.email, name: target.name, disabled: Boolean(target.disabledAt), ...(await this.removal.impact(id)) };
  }

  /** Removes the account for good. Only a deactivated person can be removed, and the email must be typed again. */
  async remove(actor: StaffActor, id: string, confirmEmail: string) {
    this.assertNotSelf(actor, id);
    const target = await this.target(this.prisma, id);
    assertCanManage(actor.role, target.role);
    if (!target.disabledAt) {
      throw new ConflictException({ code: 'disable_first', message: 'Deactivate the account first.' });
    }
    if (confirmEmail.trim().toLowerCase() !== target.email.trim().toLowerCase()) {
      throw new BadRequestException({ code: 'confirm_email_mismatch', message: "Type the person's email address to confirm." });
    }
    // The log comes first: if the removal then fails halfway, the attempt is still on record.
    await this.audit.record(this.prisma, { actor, via: 'web', action: 'user.delete', target: { id, email: target.email }, ip: actor.ip });
    const result = await this.removal.remove(id);
    await this.activity.record({ type: 'account.delete', email: target.email, detail: { by: 'staff', businesses: result.businesses } });
    return result;
  }
}
