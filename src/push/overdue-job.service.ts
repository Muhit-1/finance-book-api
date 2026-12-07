import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InvoiceStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { groupOverdue, overdueMessage, startOfUtcDay } from './push-pure.js';
import { PushService } from './push.service.js';

const HOUR_MS = 60 * 60 * 1000;
// Notifications go out between 08:00 and 20:00 in Dhaka (UTC+6), so nobody is woken up. Outside those hours the
// check simply waits for the next hour.
export const SEND_FROM_UTC_HOUR = 2;
export const SEND_UNTIL_UTC_HOUR = 14;

export const inSendingHours = (now: Date) => now.getUTCHours() >= SEND_FROM_UTC_HOUR && now.getUTCHours() < SEND_UNTIL_UTC_HOUR;

// Once an hour: tells the owner about invoices that have just gone past their due date (once per invoice). One
// process only: with several instances behind a load balancer this would need a lock, or a single job runner.
@Injectable()
export class OverdueJobService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OverdueJobService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('NODE_ENV') === 'test' || this.config.get<string>('OVERDUE_NOTIFY') === 'false') return;
    this.timer = setInterval(() => void this.run().catch(() => this.logger.warn('The overdue check failed')), HOUR_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Returns how many invoices were handled. */
  async run(now: Date = new Date()): Promise<number> {
    if (!this.push.enabled || !inSendingHours(now)) return 0;
    const due = await this.prisma.invoice.findMany({
      where: { status: { in: [InvoiceStatus.SENT, InvoiceStatus.OVERDUE] }, dueDate: { lt: startOfUtcDay(now) }, overdueNotifiedAt: null },
      select: { id: true, businessId: true, business: { select: { name: true, ownerId: true } } },
      take: 500,
    });
    if (due.length === 0) return 0;
    const groups = groupOverdue(due.map((i) => ({ id: i.id, businessId: i.businessId, businessName: i.business.name, ownerId: i.business.ownerId })));
    for (const g of groups) await this.push.sendToUser(g.ownerId, 'overdue', overdueMessage(g.invoiceIds.length, g.businessName));
    // marked whether or not a phone was reached: a person with no phone registered is not asked again every hour
    await this.prisma.invoice.updateMany({ where: { id: { in: due.map((i) => i.id) } }, data: { overdueNotifiedAt: now } });
    return due.length;
  }
}
