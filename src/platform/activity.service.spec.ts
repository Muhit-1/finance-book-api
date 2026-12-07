import { describe, expect, it, vi } from 'vitest';
import { ActivityService, cleanDetail } from './activity.service.js';

describe('cleanDetail', () => {
  it('keeps short plain values and drops everything else', () => {
    expect(cleanDetail({ reason: 'disabled', count: 3, ok: true, nested: { a: 1 }, list: [1], long: 'x'.repeat(500), 'bad key!': 1 })).toEqual({ reason: 'disabled', count: 3, ok: true, long: 'x'.repeat(100) });
  });
  it('keeps at most ten values and gives null for nothing', () => {
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(cleanDetail(many) ?? {})).toHaveLength(10);
    expect(cleanDetail({})).toBeNull();
    expect(cleanDetail(null)).toBeNull();
  });
});

function setup() {
  const prisma = {
    activityEvent: { create: vi.fn(async (..._a: any[]) => ({})), findMany: vi.fn(async (..._a: any[]) => []), deleteMany: vi.fn(async (..._a: any[]) => ({ count: 4 })) },
    user: { findUnique: vi.fn(async (..._a: any[]) => ({ email: 'pat@example.com', name: 'Pat' })) },
  };
  return { service: new ActivityService(prisma as never), prisma };
}

describe('ActivityService', () => {
  it('writes the person as they are called now, a shortened address, and no secret detail', async () => {
    const { service, prisma } = setup();
    await service.record({ type: 'auth.login', user: { id: 'u1', email: 'pat@example.com', name: 'Pat' }, ip: '203.0.113.57', platform: 'web', detail: { token: 'abc', nested: { x: 1 } } });
    const data = (prisma.activityEvent.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ type: 'auth.login', userId: 'u1', userEmail: 'pat@example.com', ipTrunc: '203.0.113.0', platform: 'web' });
    expect(JSON.stringify(data)).not.toContain('203.0.113.57');
  });

  it('looks the person up when only an id is known', async () => {
    const { service, prisma } = setup();
    await service.record({ type: 'business.create', user: { id: 'u1' } });
    expect((prisma.activityEvent.create.mock.calls[0][0] as { data: { userEmail: string } }).data.userEmail).toBe('pat@example.com');
  });

  it('never throws, whatever the database does', async () => {
    const { service, prisma } = setup();
    prisma.activityEvent.create.mockRejectedValueOnce(new Error('down'));
    await expect(service.record({ type: 'auth.login' })).resolves.toBeUndefined();
  });

  it('pages with a cursor and a hard cap', async () => {
    const { service, prisma } = setup();
    const rows = Array.from({ length: 101 }, (_, i) => ({ id: `e${i}` }));
    prisma.activityEvent.findMany.mockResolvedValueOnce(rows as never);
    const out = await service.list({ limit: 5000 });
    expect(out.items).toHaveLength(100);
    expect(out.nextCursor).toBe('e99');
    expect((prisma.activityEvent.findMany.mock.calls[0][0] as { take: number }).take).toBe(101);
  });

  it('deletes events older than 180 days', async () => {
    const { service, prisma } = setup();
    const now = new Date('2026-11-17T00:00:00Z');
    expect(await service.purge(now)).toBe(4);
    const where = (prisma.activityEvent.deleteMany.mock.calls[0][0] as { where: { createdAt: { lt: Date } } }).where;
    expect(where.createdAt.lt.toISOString().slice(0, 10)).toBe('2026-05-21');
  });
});
