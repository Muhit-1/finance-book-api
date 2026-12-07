import { describe, expect, it, vi } from 'vitest';
import { accrue, IDLE_MS, UsageService, utcDay, VISIT_CREDIT_SECONDS } from './usage.service.js';

describe('accrue (active time from the gaps between requests)', () => {
  it('gives a small credit for the first request of a visit', () => expect(accrue(null, 1_000_000)).toBe(VISIT_CREDIT_SECONDS));
  it('counts a short gap in full', () => expect(accrue(1_000_000, 1_000_000 + 42_000)).toBe(42));
  it('counts a gap of exactly five minutes in full', () => expect(accrue(0, IDLE_MS)).toBe(300));
  it('starts a new visit after a longer gap instead of counting the break', () => expect(accrue(0, IDLE_MS + 1)).toBe(VISIT_CREDIT_SECONDS));
  it('never counts time going backwards', () => expect(accrue(5000, 4000)).toBe(0));
});

describe('utcDay', () => {
  it('is the UTC calendar day at midnight', () => {
    expect(utcDay(Date.UTC(2026, 10, 17, 23, 59, 59)).toISOString()).toBe('2026-11-17T00:00:00.000Z');
    expect(utcDay(Date.UTC(2026, 10, 18, 0, 0, 1)).toISOString()).toBe('2026-11-18T00:00:00.000Z');
  });
});

function setup() {
  const prisma = {
    usageDay: { upsert: vi.fn(async (..._a: any[]) => ({})), update: vi.fn(async (..._a: any[]) => ({})) },
    user: { update: vi.fn(async (..._a: any[]) => ({})) },
    tableOpenStat: { upsert: vi.fn(async (..._a: any[]) => ({})) },
  };
  const service = new UsageService(prisma as never, { get: () => 'test' } as never);
  return { service, prisma };
}

describe('UsageService', () => {
  it('keeps requests in memory and writes one row per person per day when flushed', async () => {
    const { service, prisma } = setup();
    const t0 = Date.UTC(2026, 10, 17, 10, 0, 0);
    service.touch('u1', 'web', t0);
    service.touch('u1', 'web', t0 + 20_000);
    service.touch('u1', 'web', t0 + 50_000);
    expect(prisma.usageDay.upsert).not.toHaveBeenCalled();
    await service.flushAll();
    expect(prisma.usageDay.upsert).toHaveBeenCalledTimes(1);
    const call = prisma.usageDay.upsert.mock.calls[0][0] as { create: { activeSeconds: number; requests: number; platform: string } };
    expect(call.create).toMatchObject({ activeSeconds: VISIT_CREDIT_SECONDS + 20 + 30, requests: 3, platform: 'web' });
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1' } }));
  });

  it('keeps the web and the app apart', async () => {
    const { service, prisma } = setup();
    service.touch('u1', 'web', Date.now());
    service.touch('u1', 'app', Date.now());
    await service.flushAll();
    expect(prisma.usageDay.upsert).toHaveBeenCalledTimes(2);
  });

  it('counts a table open both per table and in the day row, and never throws', async () => {
    const { service, prisma } = setup();
    await service.recordTableOpen('u1', 'app', 'b1', 't1');
    expect(prisma.tableOpenStat.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { userId_tableId: { userId: 'u1', tableId: 't1' } } }));
    await service.flushAll();
    expect((prisma.usageDay.upsert.mock.calls[0][0] as { create: { tableOpens: number } }).create.tableOpens).toBe(1);
    prisma.tableOpenStat.upsert.mockRejectedValueOnce(new Error('db down'));
    await expect(service.recordTableOpen('u1', 'app', 'b1', 't2')).resolves.toBeUndefined();
  });

  it('adds to the existing row when two flushes race to create it', async () => {
    const { service, prisma } = setup();
    prisma.usageDay.upsert.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    service.touch('u1', 'web', Date.now());
    await service.flushAll();
    expect(prisma.usageDay.update).toHaveBeenCalledTimes(1);
  });

  it('does not fail when the person was deleted in between', async () => {
    const { service, prisma } = setup();
    prisma.usageDay.upsert.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: 'P2003' }));
    service.touch('gone', 'web', Date.now());
    await expect(service.flushAll()).resolves.toBeUndefined();
  });
});
