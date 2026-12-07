import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from './activity.service.js';

const SIX_HOURS_MS = 6 * 60 * 60_000;
/** A ticket that waited this long for the person's answer is closed by itself. */
export const AUTO_CLOSE_DAYS = 14;
/** Daily usage rows older than this are dropped (about 13 months, enough for a year-on-year look). */
export const USAGE_RETENTION_DAYS = 400;

// Housekeeping, every six hours (all of it is safe to repeat): the activity feed keeps 180 days, usage rows about 13
// months, and a ticket that waits for the person for two weeks is closed. One process only, like the overdue check.
@Injectable()
export class MaintenanceJobService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceJobService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.run().catch(() => this.logger.warn('The housekeeping run failed')), SIX_HOURS_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<{ events: number; usage: number; tickets: number }> {
    const events = await this.activity.purge(now);
    const usage = (await this.prisma.usageDay.deleteMany({ where: { day: { lt: new Date(now.getTime() - USAGE_RETENTION_DAYS * 86_400_000) } } })).count;
    const stale = await this.prisma.supportTicket.findMany({
      where: { status: 'WAITING_USER', lastMessageAt: { lt: new Date(now.getTime() - AUTO_CLOSE_DAYS * 86_400_000) } },
      select: { id: true },
      take: 200,
    });
    for (const t of stale) {
      await this.prisma.$transaction([
        this.prisma.supportTicket.update({ where: { id: t.id }, data: { status: 'CLOSED', closedAt: now, userUnread: true } }),
        this.prisma.supportMessage.create({ data: { ticketId: t.id, authorName: 'System', authorKind: 'SYSTEM', body: `Closed automatically: no answer for ${AUTO_CLOSE_DAYS} days.` } }),
      ]);
    }
    return { events, usage, tickets: stale.length };
  }
}
