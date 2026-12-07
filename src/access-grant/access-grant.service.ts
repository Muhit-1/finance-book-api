import { ActivityService } from '../platform/activity.service.js';
import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { sharedMessage } from '../push/push-pure.js';
import { PushService } from '../push/push.service.js';
import { AccessPermission, AccessScope, DataTableKind } from '../generated/prisma/client.js';
import { CreateAccessGrantDto } from './dto/create-access-grant.dto.js';
import { UpdateAccessGrantDto } from './dto/update-access-grant.dto.js';

const MAX_PENDING_SHARES = 50;
const GRANTEE_SELECT = { id: true, email: true, name: true } as const;

// A pending share shown in the same shape as a real grant (the person has no account yet, so the email stands in for the name).
function pendingAsGrant(p: { id: string; businessId: string; email: string; scope: AccessScope; tableId: string | null; tableName: string | null; permission: AccessPermission; expiresAt: Date; createdAt: Date }) {
  return {
    id: p.id,
    businessId: p.businessId,
    granteeId: '',
    scope: p.scope,
    tableName: p.tableName,
    tableId: p.tableId,
    permission: p.permission,
    expiresAt: p.expiresAt,
    revokedAt: null as Date | null,
    createdAt: p.createdAt,
    grantee: { id: '', email: p.email, name: p.email },
  };
}

@Injectable()
export class AccessGrantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly audit: AuditService,
    @Optional() @Inject(PushService) private readonly push?: PushService,
    @Optional() private readonly activity?: ActivityService,
  ) {}

  async create(ownerId: string, businessId: string, dto: CreateAccessGrantDto) {
    await this.businessService.findOneForOwner(ownerId, businessId);

    const expiresAt = new Date(dto.expiresAt);
    if (expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('expiresAt must be in the future');
    }

    // A table grant names one of this business's own tables (not the Cash book or Invoices, which have their own screens).
    let table: { id: string; name: string } | null = null;
    if (dto.scope === AccessScope.TABLE) {
      table = dto.tableId
        ? await this.prisma.dataTable.findFirst({ where: { id: dto.tableId, businessId, deletedAt: null, kind: DataTableKind.TABLE }, select: { id: true, name: true } })
        : null;
      if (!table) throw new BadRequestException('Choose one of your tables to share.');
    }

    const grantee = await this.prisma.user.findUnique({ where: { email: dto.granteeEmail } });
    if (grantee && grantee.id === ownerId) {
      throw new BadRequestException('You cannot grant access to yourself');
    }
    // No account yet: keep the share until that address signs in (see claimPendingShares). The answer looks the same
    // either way, so the owner cannot use this to find out who is registered.
    if (!grantee) {
      const pending = await this.createPending(ownerId, businessId, dto, expiresAt, table);
      void this.activity?.record({ type: 'share.create', user: { id: ownerId }, businessId, detail: { scope: dto.scope, permission: dto.permission } });
      return pending;
    }

    const grant = await this.prisma.$transaction(async (db) => {
      const created = await db.accessGrant.create({
        data: {
          businessId,
          granteeId: grantee.id,
          scope: dto.scope,
          tableId: table?.id ?? null,
          tableName: table?.name ?? null,
          permission: dto.permission,
          expiresAt,
        },
        include: { grantee: { select: GRANTEE_SELECT } },
      });
      await this.audit.record(db, {
        businessId,
        userId: ownerId,
        tableId: table?.id ?? null,
        action: 'access.grant',
        summary: `Shared ${table ? `the table “${table.name}”` : 'the whole business'} with ${grantee.email} (${dto.permission === 'EDIT' ? 'can edit' : 'can view'})`,
      });
      return created;
    });
    // tell the person (their phone), after the sharing is safely saved; a failed notification changes nothing
    void this.notifyShared(ownerId, businessId, grantee.id, table?.name ?? null, dto.permission === 'EDIT');
    void this.activity?.record({ type: 'share.create', user: { id: ownerId }, businessId, detail: { scope: dto.scope, permission: dto.permission } });
    return grant;
  }

  private async createPending(ownerId: string, businessId: string, dto: CreateAccessGrantDto, expiresAt: Date, table: { id: string; name: string } | null) {
    const email = dto.granteeEmail.trim().toLowerCase();
    // a share to an address that never signs in just waits; keep one business from piling them up
    if ((await this.prisma.pendingShare.count({ where: { businessId } })) >= MAX_PENDING_SHARES) {
      throw new BadRequestException('Too many people have not signed in yet. Remove some before sharing with more.');
    }
    const pending = await this.prisma.$transaction(async (db) => {
      const created = await db.pendingShare.create({
        data: { businessId, email, scope: dto.scope, tableId: table?.id ?? null, tableName: table?.name ?? null, permission: dto.permission, expiresAt },
      });
      await this.audit.record(db, {
        businessId,
        userId: ownerId,
        tableId: table?.id ?? null,
        action: 'access.grant',
        summary: `Shared ${table ? `the table “${table.name}”` : 'the whole business'} with ${email} (${dto.permission === 'EDIT' ? 'can edit' : 'can view'})`,
      });
      return created;
    });
    return pendingAsGrant(pending);
  }

  private async notifyShared(ownerId: string, businessId: string, granteeId: string, tableName: string | null, canEdit: boolean) {
    if (!this.push) return;
    try {
      const [owner, business] = await Promise.all([this.prisma.user.findUnique({ where: { id: ownerId }, select: { name: true } }), this.prisma.business.findUnique({ where: { id: businessId }, select: { name: true } })]);
      await this.push.sendToUser(granteeId, 'shared', sharedMessage({ ownerName: owner?.name || 'Someone', businessName: business?.name ?? 'a business', tableName, canEdit }));
    } catch {
      // nothing to do: the notification is a courtesy
    }
  }

  async findAllForBusiness(ownerId: string, businessId: string) {
    await this.businessService.findOneForOwner(ownerId, businessId);
    const grants = await this.prisma.accessGrant.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      include: { grantee: { select: GRANTEE_SELECT } },
    });
    const pending = await this.prisma.pendingShare.findMany({ where: { businessId }, orderBy: { createdAt: 'desc' } });
    const now = Date.now();
    const real = grants.map((grant) => ({
      ...grant,
      status: grant.revokedAt ? 'revoked' : grant.expiresAt.getTime() <= now ? 'expired' : 'active',
    }));
    const waiting = pending.map((p) => ({ ...pendingAsGrant(p), status: p.expiresAt.getTime() <= now ? 'expired' : 'active' }));
    return [...waiting, ...real].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
  }

  // Change what a person may do (view / edit) or until when, without removing and re-adding them.
  async update(ownerId: string, businessId: string, id: string, dto: UpdateAccessGrantDto) {
    await this.businessService.findOneForOwner(ownerId, businessId);
    if (dto.permission === undefined && dto.expiresAt === undefined) throw new BadRequestException('Send the new permission or the new end date.');
    const grant = await this.prisma.accessGrant.findUnique({ where: { id }, include: { grantee: { select: GRANTEE_SELECT } } });
    if (!grant) return this.updatePending(businessId, id, dto);
    if (grant.businessId !== businessId) throw new ForbiddenException('This access grant does not belong to that business');
    if (grant.revokedAt) throw new BadRequestException('This sharing was stopped. Share again to give access back.');
    let expiresAt: Date | undefined;
    if (dto.expiresAt !== undefined) {
      expiresAt = new Date(dto.expiresAt);
      if (expiresAt.getTime() <= Date.now()) throw new BadRequestException('expiresAt must be in the future');
    }
    const changes: string[] = [];
    if (dto.permission !== undefined && dto.permission !== grant.permission) changes.push(dto.permission === 'EDIT' ? 'can edit' : 'can view');
    if (expiresAt && expiresAt.getTime() !== grant.expiresAt.getTime()) changes.push(`until ${expiresAt.toISOString().slice(0, 10)}`);
    const updated = await this.prisma.$transaction(async (db) => {
      const row = await db.accessGrant.update({ where: { id }, data: { ...(dto.permission !== undefined ? { permission: dto.permission } : {}), ...(expiresAt ? { expiresAt } : {}) }, include: { grantee: { select: GRANTEE_SELECT } } });
      if (changes.length > 0) {
        await this.audit.record(db, {
          businessId,
          userId: ownerId,
          tableId: grant.tableId,
          action: 'access.update',
          summary: `Changed the sharing of ${grant.tableName ? `the table “${grant.tableName}”` : 'the business'} with ${grant.grantee.email}: ${changes.join(', ')}`,
        });
      }
      return row;
    });
    return { ...updated, status: updated.expiresAt.getTime() <= Date.now() ? 'expired' : 'active' };
  }

  async revoke(ownerId: string, businessId: string, id: string) {
    await this.businessService.findOneForOwner(ownerId, businessId);
    const grant = await this.prisma.accessGrant.findUnique({ where: { id }, include: { grantee: { select: GRANTEE_SELECT } } });
    if (!grant) return this.revokePending(ownerId, businessId, id);
    if (grant.businessId !== businessId) {
      throw new ForbiddenException('This access grant does not belong to that business');
    }
    return this.prisma.$transaction(async (db) => {
      const updated = await db.accessGrant.update({
        where: { id },
        data: { revokedAt: grant.revokedAt ?? new Date() },
      });
      if (!grant.revokedAt) {
        await this.audit.record(db, {
          businessId,
          userId: ownerId,
          tableId: grant.tableId,
          action: 'access.revoke',
          summary: `Stopped sharing ${grant.tableName ? `the table “${grant.tableName}”` : 'the business'} with ${grant.grantee.email}`,
        });
        void this.activity?.record({ type: 'share.revoke', user: { id: ownerId }, businessId });
      }
      return updated;
    });
  }

  // A share to an address that has not signed in yet: same changes, kept in pending_shares.
  private async updatePending(businessId: string, id: string, dto: UpdateAccessGrantDto) {
    const row = await this.prisma.pendingShare.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Access grant not found');
    if (row.businessId !== businessId) throw new ForbiddenException('This access grant does not belong to that business');
    let expiresAt: Date | undefined;
    if (dto.expiresAt !== undefined) {
      expiresAt = new Date(dto.expiresAt);
      if (expiresAt.getTime() <= Date.now()) throw new BadRequestException('expiresAt must be in the future');
    }
    const updated = await this.prisma.pendingShare.update({ where: { id }, data: { ...(dto.permission !== undefined ? { permission: dto.permission } : {}), ...(expiresAt ? { expiresAt } : {}) } });
    return { ...pendingAsGrant(updated), status: updated.expiresAt.getTime() <= Date.now() ? 'expired' : 'active' };
  }

  private async revokePending(ownerId: string, businessId: string, id: string) {
    const row = await this.prisma.pendingShare.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Access grant not found');
    if (row.businessId !== businessId) throw new ForbiddenException('This access grant does not belong to that business');
    return this.prisma.$transaction(async (db) => {
      await db.pendingShare.delete({ where: { id } });
      await this.audit.record(db, {
        businessId,
        userId: ownerId,
        tableId: row.tableId,
        action: 'access.revoke',
        summary: `Stopped sharing ${row.tableName ? `the table “${row.tableName}”` : 'the business'} with ${row.email}`,
      });
      return { ...pendingAsGrant(row), revokedAt: new Date() };
    });
  }

  async findSharedWithMe(userId: string) {
    const grants = await this.prisma.accessGrant.findMany({
      where: {
        granteeId: userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        OR: [{ scope: AccessScope.BUSINESS }, { scope: AccessScope.TABLE, tableId: { not: null } }],
      },
      include: { business: { select: { id: true, name: true, currency: true } } },
    });
    // a shared table that was deleted since is not shown
    const tableIds = grants.flatMap((g) => (g.tableId ? [g.tableId] : []));
    const tables = tableIds.length ? await this.prisma.dataTable.findMany({ where: { id: { in: tableIds }, deletedAt: null }, select: { id: true, name: true } }) : [];
    const tableName = new Map(tables.map((t) => [t.id, t.name]));
    return grants
      .filter((g) => !g.tableId || tableName.has(g.tableId))
      .map((grant) => ({
        id: grant.id,
        business: grant.business,
        permission: grant.permission,
        expiresAt: grant.expiresAt,
        // null = the whole business; otherwise the one table that was shared
        tableId: grant.tableId,
        tableName: grant.tableId ? (tableName.get(grant.tableId) ?? null) : null,
      }));
  }
}
