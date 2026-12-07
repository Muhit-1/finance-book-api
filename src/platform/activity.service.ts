import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { truncateIp } from './ip.js';

// The platform feed the admin panel shows: sign-ups, sign-ins, deletions, shares... Metadata only. It never holds money,
// entry text, tokens or business content, and it can never break the request that wrote it.
export const ACTIVITY_TYPES = [
  'auth.signup',
  'auth.login',
  'auth.login_failed',
  'business.create',
  'business.delete',
  'share.create',
  'share.revoke',
  'account.export',
  'account.delete',
  'ticket.create',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export const ACTIVITY_RETENTION_DAYS = 180;
export const MAX_ACTIVITY_PAGE = 100;

export interface ActivityInput {
  type: ActivityType;
  user?: { id: string; email?: string | null; name?: string | null } | null;
  /** when there is no account (a refused sign-in): the address that was tried */
  email?: string | null;
  businessId?: string | null;
  platform?: 'web' | 'app' | null;
  ip?: string | null;
  userAgent?: string | null;
  detail?: Record<string, unknown> | null;
}

/** Keeps a few short, plain values; anything else (objects, long text, secrets by accident) is dropped. */
export function cleanDetail(detail: Record<string, unknown> | null | undefined): Record<string, string | number | boolean> | null {
  if (!detail) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(detail).slice(0, 10)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,29}$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 100);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

export interface ActivityQuery {
  type?: string;
  userId?: string;
  search?: string;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit?: number;
}

@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Writes one event. Never throws. */
  async record(input: ActivityInput): Promise<void> {
    try {
      let { email, name } = { email: input.user?.email ?? input.email ?? null, name: input.user?.name ?? null };
      // only an id is known (a business was created): the feed keeps the person's email and name as they are now
      if (input.user && !email) {
        const u = await this.prisma.user.findUnique({ where: { id: input.user.id }, select: { email: true, name: true } });
        email = u?.email ?? null;
        name = name ?? u?.name ?? null;
      }
      await this.prisma.activityEvent.create({
        data: {
          type: input.type,
          userId: input.user?.id ?? null,
          userEmail: email?.slice(0, 191) ?? null,
          userName: name?.slice(0, 120) ?? null,
          businessId: input.businessId ?? null,
          platform: input.platform ?? null,
          ipTrunc: truncateIp(input.ip),
          userAgent: input.userAgent?.slice(0, 160) ?? null,
          detail: (cleanDetail(input.detail) ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch {
      this.logger.warn('An activity event could not be written');
    }
  }

  async list(query: ActivityQuery) {
    const take = Math.min(Math.max(query.limit ?? 50, 1), MAX_ACTIVITY_PAGE);
    const where: Prisma.ActivityEventWhereInput = {
      ...(query.type ? { type: query.type } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.search ? { userEmail: { contains: query.search } } : {}),
      ...(query.from || query.to ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } } : {}),
    };
    const rows = await this.prisma.activityEvent.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    return { items: page, nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }

  /** Deletes events older than the retention period. Returns how many. */
  async purge(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * 86_400_000);
    const { count } = await this.prisma.activityEvent.deleteMany({ where: { createdAt: { lt: cutoff } } });
    return count;
  }
}
