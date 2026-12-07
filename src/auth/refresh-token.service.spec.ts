import { createHash } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { RefreshTokenService } from './refresh-token.service.js';

interface Row {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  deviceName: string | null;
  platform: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
}

// An in-memory stand-in for the few Prisma calls the service makes.
function setup(env: Record<string, string> = {}) {
  const rows: Row[] = [];
  const prisma = {
    refreshToken: {
      create: vi.fn(async ({ data }: { data: Partial<Row> }) => {
        const row = { id: `r${rows.length + 1}`, createdAt: new Date(), lastUsedAt: null, revokedAt: null, replacedById: null, deviceName: null, platform: null, ...data } as Row;
        rows.push(row);
        return row;
      }),
      findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => rows.find((r) => r.tokenHash === where.tokenHash) ?? null),
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => rows.find((r) => r.id === where.id && r.userId === where.userId) ?? null),
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) => rows.filter((r) => r.userId === where.userId && !r.revokedAt && r.expiresAt > new Date())),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(rows.find((r) => r.id === where.id)!, data)),
      updateMany: vi.fn(async ({ where, data }: { where: { id?: string; familyId?: string; userId?: string; revokedAt: null }; data: Partial<Row> }) => {
        const hit = rows.filter((r) => (!where.id || r.id === where.id) && (!where.familyId || r.familyId === where.familyId) && (!where.userId || r.userId === where.userId) && r.revokedAt === null);
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
    },
  };
  const service = new RefreshTokenService(prisma as never, { get: (k: string) => env[k] } as unknown as ConfigService);
  return { service, rows };
}

describe('refresh tokens', () => {
  it('stores only a hash of the token, and lasts 60 days by default', async () => {
    const { service, rows } = setup();
    const issued = await service.issue('u1', { deviceName: 'Pixel 7', platform: 'android' });
    expect(issued.refreshToken).toMatch(/^rt_[A-Za-z0-9_-]{40,}$/);
    expect(rows[0].tokenHash).toBe(createHash('sha256').update(issued.refreshToken).digest('hex'));
    expect(JSON.stringify(rows)).not.toContain(issued.refreshToken);
    const days = (issued.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(59.9);
    expect(days).toBeLessThan(60.1);
    expect(rows[0].deviceName).toBe('Pixel 7');
  });

  it('can be set to another number of days, and ignores nonsense', async () => {
    expect((await setup({ REFRESH_TOKEN_DAYS: '30' }).service.issue('u1', {})).expiresAt.getTime() - Date.now()).toBeLessThan(30.1 * 86_400_000);
    expect((await setup({ REFRESH_TOKEN_DAYS: 'abc' }).service.issue('u1', {})).expiresAt.getTime() - Date.now()).toBeGreaterThan(59 * 86_400_000);
  });

  it('swaps a token for a new one in the same family, once', async () => {
    const { service, rows } = setup();
    const first = await service.issue('u1', { deviceName: 'Pixel 7' });
    const second = await service.rotate(first.refreshToken);
    expect(second.userId).toBe('u1');
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(rows).toHaveLength(2);
    expect(rows[1].familyId).toBe(rows[0].familyId);
    expect(rows[1].deviceName).toBe('Pixel 7');
    expect(rows[0].revokedAt).not.toBeNull();
    expect(rows[0].replacedById).toBe(rows[1].id);
  });

  it('ends the whole family when an old token is used again (it was copied)', async () => {
    const { service, rows } = setup();
    const first = await service.issue('u1', {});
    const second = await service.rotate(first.refreshToken);
    await expect(service.rotate(first.refreshToken)).rejects.toMatchObject({ response: { code: 'refresh_reused' } });
    expect(rows.every((r) => r.revokedAt)).toBe(true);
    await expect(service.rotate(second.refreshToken)).rejects.toThrow(UnauthorizedException);
  });

  it('two requests with the same token at the same time: only one wins, the family ends', async () => {
    const { service, rows } = setup();
    const first = await service.issue('u1', {});
    const results = await Promise.allSettled([service.rotate(first.refreshToken), service.rotate(first.refreshToken)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(rows.every((r) => r.revokedAt)).toBe(true);
  });

  it('refuses an unknown or an expired token', async () => {
    const { service, rows } = setup();
    await expect(service.rotate('rt_nothing-like-a-real-token')).rejects.toMatchObject({ response: { code: 'refresh_invalid' } });
    const t = await service.issue('u1', {});
    rows[0].expiresAt = new Date(Date.now() - 1000);
    await expect(service.rotate(t.refreshToken)).rejects.toMatchObject({ response: { code: 'refresh_expired' } });
  });

  it('signing out ends the family; an unknown token is ignored', async () => {
    const { service, rows } = setup();
    const first = await service.issue('u1', {});
    const second = await service.rotate(first.refreshToken);
    await service.revokeByToken(second.refreshToken);
    expect(rows.every((r) => r.revokedAt)).toBe(true);
    await expect(service.revokeByToken('rt_unknown')).resolves.toBeUndefined();
  });

  it('lists a person’s live sessions and lets them end only their own', async () => {
    const { service, rows } = setup();
    await service.issue('u1', { deviceName: 'Pixel 7' });
    await service.issue('u2', { deviceName: 'Other' });
    const list = await service.sessions('u1');
    expect(list.map((s) => s.deviceName)).toEqual(['Pixel 7']);
    expect(JSON.stringify(list)).not.toContain('tokenHash');
    expect(await service.revokeSession('u1', rows[1].id)).toBe(false);
    expect(rows[1].revokedAt).toBeNull();
    expect(await service.revokeSession('u1', rows[0].id)).toBe(true);
    expect(await service.sessions('u1')).toEqual([]);
  });

  it('can end every session of a person', async () => {
    const { service, rows } = setup();
    await service.issue('u1', {});
    await service.issue('u1', {});
    await service.issue('u2', {});
    await service.revokeAll('u1');
    expect(rows.map((r) => r.revokedAt !== null)).toEqual([true, true, false]);
  });
});
