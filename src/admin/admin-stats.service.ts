import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY_MS = 86_400_000;
const CACHE_MS = 60_000;

/** A COUNT() from raw SQL comes back as a BigInt. */
const num = (v: unknown): number => Number(v ?? 0);

/** Fills the days that had nothing with zero, so a chart has one point per day. */
export function fillDays<T extends { day: string }>(rows: T[], days: number, now: Date, zero: Omit<T, 'day'>): T[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: T[] = [];
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today - i * DAY_MS).toISOString().slice(0, 10);
    out.push(byDay.get(day) ?? ({ day, ...zero } as T));
  }
  return out;
}

/** Average first-response time in minutes over tickets that got an answer; null when none did. */
export function averageResponseMinutes(tickets: { createdAt: Date; firstResponseAt: Date | null }[]): number | null {
  const answered = tickets.filter((t) => t.firstResponseAt);
  if (answered.length === 0) return null;
  const total = answered.reduce((sum, t) => sum + (t.firstResponseAt!.getTime() - t.createdAt.getTime()), 0);
  return Math.round(total / answered.length / 60_000);
}

// What the dashboard shows. Counts and times only: no amounts (they are in different currencies and they are the
// customers' business), no entry text.
@Injectable()
export class AdminStatsService {
  private cache: { at: number; value: unknown } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async overview(now: Date = new Date()) {
    if (this.cache && now.getTime() - this.cache.at < CACHE_MS) return this.cache.value;
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const p = this.prisma;

    const [total, newToday, new7, new30, activeNow, dau, wau, mau, disabled, byRole, bySignup] = await Promise.all([
      p.user.count(),
      p.user.count({ where: { createdAt: { gte: startOfToday } } }),
      p.user.count({ where: { createdAt: { gte: ago(7) } } }),
      p.user.count({ where: { createdAt: { gte: ago(30) } } }),
      p.user.count({ where: { lastSeenAt: { gte: new Date(now.getTime() - 5 * 60_000) } } }),
      p.user.count({ where: { lastSeenAt: { gte: ago(1) } } }),
      p.user.count({ where: { lastSeenAt: { gte: ago(7) } } }),
      p.user.count({ where: { lastSeenAt: { gte: ago(30) } } }),
      p.user.count({ where: { disabledAt: { not: null } } }),
      p.user.groupBy({ by: ['role'], _count: { _all: true } }),
      p.user.groupBy({ by: ['signupPlatform'], _count: { _all: true } }),
    ]);

    const [businesses, tables, rows, entries, invoices, shares] = await Promise.all([
      p.business.count(),
      p.dataTable.count({ where: { deletedAt: null } }),
      p.dataRow.count({ where: { deletedAt: null } }),
      p.transaction.count(),
      p.invoice.count(),
      p.accessGrant.count({ where: { revokedAt: null, expiresAt: { gt: now } } }),
    ]);

    const since30 = ago(30);
    const [usageSum, topTime, topOpens, tickets, openTickets, urgent, unassigned, oldest, answered] = await Promise.all([
      p.usageDay.aggregate({ where: { day: { gte: ago(7) } }, _sum: { activeSeconds: true }, _count: { _all: true } }),
      p.usageDay.groupBy({ by: ['userId'], where: { day: { gte: since30 } }, _sum: { activeSeconds: true }, orderBy: { _sum: { activeSeconds: 'desc' } }, take: 10 }),
      p.tableOpenStat.groupBy({ by: ['userId'], _sum: { openCount: true }, orderBy: { _sum: { openCount: 'desc' } }, take: 10 }),
      p.supportTicket.groupBy({ by: ['status'], _count: { _all: true } }),
      p.supportTicket.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
      p.supportTicket.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_USER'] }, priority: 'URGENT' } }),
      p.supportTicket.count({ where: { status: 'OPEN', assignedToId: null } }),
      p.supportTicket.findFirst({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } }, orderBy: { createdAt: 'asc' }, select: { number: true, createdAt: true } }),
      p.supportTicket.findMany({ where: { createdAt: { gte: since30 } }, select: { createdAt: true, firstResponseAt: true }, take: 500 }),
    ]);

    const names = await p.user.findMany({ where: { id: { in: [...topTime.map((t) => t.userId), ...topOpens.map((t) => t.userId)] } }, select: { id: true, name: true, email: true } });
    const who = new Map(names.map((u) => [u.id, u]));
    const person = (id: string) => ({ id, name: who.get(id)?.name ?? '', email: who.get(id)?.email ?? '' });
    const visitRows = usageSum._count._all || 0;

    const value = {
      generatedAt: now.toISOString(),
      people: {
        total,
        newToday,
        new7,
        new30,
        activeNow,
        dau,
        wau,
        mau,
        disabled,
        byRole: Object.fromEntries(byRole.map((r) => [r.role, r._count._all])),
        bySignupPlatform: Object.fromEntries(bySignup.map((r) => [r.signupPlatform ?? 'unknown', r._count._all])),
      },
      content: { businesses, tables, rows, entries, invoices, activeShares: shares },
      usage: {
        // average active minutes for one person on one day, over the last 7 days
        avgActiveMinutesPerPersonDay: visitRows ? Math.round(((usageSum._sum.activeSeconds ?? 0) / visitRows / 60) * 10) / 10 : 0,
        topByTime30d: topTime.map((t) => ({ ...person(t.userId), activeSeconds: t._sum.activeSeconds ?? 0 })),
        topByTableOpens: topOpens.map((t) => ({ ...person(t.userId), opens: t._sum.openCount ?? 0 })),
      },
      support: {
        open: openTickets,
        urgent,
        unassigned,
        byStatus: Object.fromEntries(tickets.map((t) => [t.status, t._count._all])),
        oldestOpen: oldest ? { number: oldest.number, since: oldest.createdAt } : null,
        avgFirstResponseMinutes30d: averageResponseMinutes(answered),
      },
    };
    this.cache = { at: now.getTime(), value };
    return value;
  }

  /** One point per day: new people, people active, active minutes, table opens. */
  async series(days: number, now: Date = new Date()) {
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * DAY_MS);
    const [signups, usage] = await Promise.all([
      this.prisma.$queryRaw<{ day: string; n: bigint }[]>`SELECT DATE_FORMAT(createdAt, '%Y-%m-%d') AS day, COUNT(*) AS n FROM users WHERE createdAt >= ${since} GROUP BY DATE_FORMAT(createdAt, '%Y-%m-%d')`,
      this.prisma.$queryRaw<{ day: string; people: bigint; seconds: bigint | null; opens: bigint | null }[]>`SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day, COUNT(DISTINCT userId) AS people, SUM(activeSeconds) AS seconds, SUM(tableOpens) AS opens FROM usage_days WHERE day >= ${since} GROUP BY DATE_FORMAT(day, '%Y-%m-%d')`,
    ]);
    return {
      signups: fillDays(signups.map((r) => ({ day: r.day, count: num(r.n) })), days, now, { count: 0 }),
      activity: fillDays(usage.map((r) => ({ day: r.day, people: num(r.people), activeMinutes: Math.round(num(r.seconds) / 60), tableOpens: num(r.opens) })), days, now, { people: 0, activeMinutes: 0, tableOpens: 0 }),
    };
  }
}
