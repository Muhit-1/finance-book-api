import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';

// Active time is measured by the server, from the gaps between a person's own requests:
//  - a gap of up to 5 minutes counts in full (they were working with the app);
//  - a longer gap ends the visit; a new visit starts with a small credit (the time before the first tap);
// So it is an ESTIMATE of active time, the same for the web and the app, and a client cannot make it up.
export const IDLE_MS = 5 * 60_000;
export const VISIT_CREDIT_SECONDS = 15;
const FLUSH_MS = 60_000;
const MAX_TRACKED = 5000;

/** Seconds to add for a request that arrives at `now`, given when the person's previous request was. */
export function accrue(previousAt: number | null, now: number): number {
  if (previousAt === null || now - previousAt > IDLE_MS) return VISIT_CREDIT_SECONDS;
  if (now <= previousAt) return 0;
  return Math.floor((now - previousAt) / 1000);
}

/** The calendar day (UTC) a moment belongs to, as a Date at 00:00 UTC. Entry dates are UTC everywhere in this system. */
export function utcDay(now: number): Date {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

interface Tracked {
  userId: string;
  platform: 'web' | 'app';
  lastAt: number;
  seconds: number;
  requests: number;
  tableOpens: number;
  flushedAt: number;
}

@Injectable()
export class UsageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UsageService.name);
  private readonly tracked = new Map<string, Tracked>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.flushAll().catch(() => undefined), FLUSH_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.flushAll().catch(() => undefined);
  }

  private entry(userId: string, platform: 'web' | 'app', now: number): Tracked {
    const key = `${userId}:${platform}`;
    let t = this.tracked.get(key);
    if (!t) {
      if (this.tracked.size >= MAX_TRACKED) void this.flushAll().catch(() => undefined);
      t = { userId, platform, lastAt: 0, seconds: 0, requests: 0, tableOpens: 0, flushedAt: now };
      this.tracked.set(key, t);
    }
    return t;
  }

  /** Called for every signed-in request. Only memory; the database is written about once a minute per person. */
  touch(userId: string, platform: 'web' | 'app', now: number = Date.now()): void {
    const t = this.entry(userId, platform, now);
    t.seconds += accrue(t.lastAt || null, now);
    t.requests += 1;
    t.lastAt = now;
    if (now - t.flushedAt >= FLUSH_MS) void this.flush(t).catch(() => this.logger.warn('Usage could not be saved'));
  }

  /** A person opened a table (sent by the apps through POST businesses/:id/opened). Never throws. */
  async recordTableOpen(userId: string, platform: 'web' | 'app', businessId: string, tableId: string): Promise<void> {
    try {
      this.entry(userId, platform, Date.now()).tableOpens += 1;
      await this.prisma.tableOpenStat.upsert({
        where: { userId_tableId: { userId, tableId } },
        create: { userId, tableId, businessId },
        update: { openCount: { increment: 1 }, lastOpenedAt: new Date() },
      });
    } catch {
      this.logger.warn('A table open could not be counted');
    }
  }

  private async flush(t: Tracked): Promise<void> {
    if (t.requests === 0 && t.tableOpens === 0) return;
    const { seconds, requests, tableOpens, lastAt } = t;
    t.seconds = 0;
    t.requests = 0;
    t.tableOpens = 0;
    t.flushedAt = Date.now();
    const at = new Date(lastAt || Date.now());
    const day = utcDay(lastAt || Date.now());
    const where = { userId_day_platform: { userId: t.userId, day, platform: t.platform } };
    const add = { activeSeconds: { increment: seconds }, requests: { increment: requests }, tableOpens: { increment: tableOpens }, lastRequestAt: at };
    try {
      try {
        await this.prisma.usageDay.upsert({ where, create: { userId: t.userId, day, platform: t.platform, activeSeconds: seconds, requests, tableOpens, lastRequestAt: at }, update: add });
      } catch (err) {
        // two flushes of the first request of a day can race to create the row: the loser adds to the winner's row
        if ((err as { code?: string }).code !== 'P2002') throw err;
        await this.prisma.usageDay.update({ where, data: add });
      }
      await this.prisma.user.update({ where: { id: t.userId }, data: { lastSeenAt: at } });
    } catch (err) {
      // the person was deleted in between, or the database is down: put the numbers back is not worth it for statistics
      if ((err as { code?: string }).code !== 'P2003' && (err as { code?: string }).code !== 'P2025') throw err;
    }
  }

  /** Writes everything waiting, and forgets people who have been quiet for a while. */
  async flushAll(): Promise<void> {
    const now = Date.now();
    for (const [key, t] of this.tracked) {
      await this.flush(t);
      if (now - t.lastAt > IDLE_MS * 2) this.tracked.delete(key);
    }
  }
}
