import { BadRequestException, Injectable } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { AccessPermission, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { digestChanges, MAX_CHANGE_EVENTS, parseSince } from './changes.js';
import { clip } from './describe.js';

type Db = Prisma.TransactionClient | PrismaService;

export interface AuditInput {
  businessId: string;
  userId: string | null;
  tableId?: string | null;
  rowId?: string | null;
  action: string;
  summary: string;
  detail?: Record<string, unknown> | null;
}

export const MAX_AUDIT_PAGE = 100;

// Who did what, when. Written inside the same database transaction as the change, so a change
// that is rolled back leaves no trace and a change that happened always has one.
@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
  ) {}

  private actors = new Map<string, string>();

  private async actorName(db: Db, userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const known = this.actors.get(userId);
    if (known) return known;
    const u = await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    const name = clip(u?.name?.trim() || u?.email || 'Someone', 120);
    if (this.actors.size > 500) this.actors.clear();
    this.actors.set(userId, name);
    return name;
  }

  async record(db: Db, event: AuditInput): Promise<void> {
    await this.recordMany(db, [event]);
  }

  async recordMany(db: Db, events: AuditInput[]): Promise<void> {
    if (events.length === 0) return;
    const names = new Map<string | null, string | null>();
    for (const e of events) if (!names.has(e.userId)) names.set(e.userId, await this.actorName(db, e.userId));
    const base = Date.now();
    await db.auditEvent.createMany({
      data: events.map((e, i) => ({
        businessId: e.businessId,
        userId: e.userId,
        actor: names.get(e.userId) ?? null,
        tableId: e.tableId ?? null,
        rowId: e.rowId ?? null,
        action: e.action.slice(0, 40),
        summary: clip(e.summary),
        detail: (e.detail ?? undefined) as Prisma.InputJsonValue | undefined,
        // keeps the order of events written in one go
        createdAt: new Date(base + i),
      })),
    });
  }

  /**
   * The activity of a business, newest first. With `rowId` or `tableId` it is that row's or table's history
   * (a person who may only see one table gets that table's history and nothing else).
   */
  async list(userId: string, businessId: string, query: { tableId?: string; rowId?: string; limit?: number | string; before?: string }) {
    const business = query.tableId
      ? await this.businessService.assertTableAccess(userId, businessId, query.tableId, AccessPermission.VIEW)
      : await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    // who was given access to what is the owner's business, not a collaborator's
    const isOwner = business.ownerId === userId;
    if (query.rowId && !query.tableId) throw new BadRequestException('Say which table the row is in.');
    const limit = Math.min(Math.max(Math.floor(Number(query.limit) || 50), 1), MAX_AUDIT_PAGE);
    let before: Date | undefined;
    if (query.before) {
      before = new Date(query.before);
      if (Number.isNaN(before.getTime())) throw new BadRequestException('before must be a date.');
    }
    const rows = await this.prisma.auditEvent.findMany({
      where: { businessId, ...(isOwner ? {} : { NOT: { action: { startsWith: 'access.' } } }), ...(query.tableId ? { tableId: query.tableId } : {}), ...(query.rowId ? { rowId: query.rowId } : {}), ...(before ? { createdAt: { lt: before } } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      events: page.map((e) => ({ id: e.id, at: e.createdAt, actor: e.actor, action: e.action, summary: e.summary, tableId: e.tableId, rowId: e.rowId, detail: e.detail })),
      next: rows.length > limit ? page[page.length - 1].createdAt.toISOString() : null,
    };
  }

  /**
   * What changed since `since` (see changes.ts). Without `since` it only hands out a cursor. Someone who was given
   * one table gets that table's changes and nothing else.
   */
  async changes(userId: string, businessId: string, since?: string) {
    const level = await this.businessService.accessLevel(userId, businessId);
    const business = await this.prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { ownerId: true } });
    const from = parseSince(since);
    if (from === 'invalid') throw new BadRequestException('since must be a date.');
    const now = new Date();
    const reach = { all: level.all, tableIds: new Set(level.tables.keys()), owner: business.ownerId === userId };
    if (from === null) return digestChanges([], reach, { since: null, now });
    const events = await this.prisma.auditEvent.findMany({
      where: { businessId, createdAt: { gte: from } },
      select: { createdAt: true, action: true, tableId: true },
      orderBy: { createdAt: 'asc' },
      take: MAX_CHANGE_EVENTS + 1,
    });
    return digestChanges(events, reach, { since: from, now });
  }
}
