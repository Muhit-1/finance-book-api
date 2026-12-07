import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { cleanDetail } from './activity.service.js';
import { truncateIp } from './ip.js';

type Db = Prisma.TransactionClient | PrismaService;

export type AdminAction =
  | 'user.disable'
  | 'user.enable'
  | 'user.logout_all'
  | 'user.session_revoke'
  | 'user.delete'
  | 'admin.create'
  | 'admin.remove'
  | 'superadmin.promote'
  | 'superadmin.demote'
  | 'ticket.reply'
  | 'ticket.update'
  | 'canned.create'
  | 'canned.delete'
  | 'settings.update';

export interface AdminAuditInput {
  actor: { id: string | null; email: string; role: string };
  via: 'web' | 'cli';
  action: AdminAction;
  target?: { id: string | null; email: string } | null;
  reason?: string | null;
  detail?: Record<string, unknown> | null;
  ip?: string | null;
}

export const MAX_AUDIT_PAGE = 100;

// What staff did. Written inside the same database transaction as the change when one is given, so a change that is
// rolled back leaves no trace and a change that happened always has one. Append-only: there is no update or delete.
@Injectable()
export class AdminAuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(db: Db, input: AdminAuditInput): Promise<void> {
    await db.adminAuditEvent.create({
      data: {
        actorId: input.actor.id,
        actorEmail: input.actor.email.slice(0, 191),
        actorRole: input.actor.role.slice(0, 20),
        via: input.via,
        action: input.action,
        targetUserId: input.target?.id ?? null,
        targetEmail: input.target?.email.slice(0, 191) ?? null,
        reason: input.reason?.slice(0, 200) ?? null,
        detail: (cleanDetail(input.detail) ?? undefined) as Prisma.InputJsonValue | undefined,
        ipTrunc: truncateIp(input.ip),
      },
    });
  }

  /** A single entry, outside any transaction (for changes that are one write already). */
  log(input: AdminAuditInput): Promise<void> {
    return this.record(this.prisma, input);
  }

  async list(query: { actorId?: string; targetUserId?: string; action?: string; cursor?: string; limit?: number }) {
    const take = Math.min(Math.max(query.limit ?? 50, 1), MAX_AUDIT_PAGE);
    const rows = await this.prisma.adminAuditEvent.findMany({
      where: {
        ...(query.actorId ? { actorId: query.actorId } : {}),
        ...(query.targetUserId ? { targetUserId: query.targetUserId } : {}),
        ...(query.action ? { action: query.action } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    return { items: page, nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }
}
