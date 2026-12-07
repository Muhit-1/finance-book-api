import { afterEach, describe, expect, it, vi } from 'vitest';
import { DevicesService, MAX_DEVICES } from './devices.service.js';
import { inSendingHours, OverdueJobService } from './overdue-job.service.js';
import { PushService } from './push.service.js';

const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbb]';

function config(values: Record<string, string> = {}) {
  return { get: (key: string) => values[key] } as never;
}

afterEach(() => vi.unstubAllGlobals());

describe('PushService', () => {
  function setup(devices: { token: string }[], env: Record<string, string> = {}) {
    const prisma = { deviceToken: { findMany: vi.fn(async () => devices), deleteMany: vi.fn(async () => ({ count: 0 })) } };
    return { prisma, service: new PushService(prisma as never, config(env)) };
  }
  const message = { title: 'T', body: 'B', href: '/invoices' };

  it('sends one message to each phone that has the switch on, with where a tap goes', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: [{ status: 'ok' }, { status: 'ok' }] }) }));
    vi.stubGlobal('fetch', fetchMock);
    const { service, prisma } = setup([{ token: TOKEN_A }, { token: TOKEN_B }]);
    expect(await service.sendToUser('u1', 'overdue', message)).toBe(2);
    const sent = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(sent).toEqual([
      { to: TOKEN_A, title: 'T', body: 'B', data: { href: '/invoices' }, sound: 'default', channelId: 'default' },
      { to: TOKEN_B, title: 'T', body: 'B', data: { href: '/invoices' }, sound: 'default', channelId: 'default' },
    ]);
    expect(prisma.deviceToken.findMany).toHaveBeenCalledWith({ where: { userId: 'u1', notifyOverdue: true }, select: { token: true } });
  });

  it('asks for the right switch for each kind', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) })));
    const { service, prisma } = setup([{ token: TOKEN_A }]);
    await service.sendToUser('u1', 'shared', message);
    expect(prisma.deviceToken.findMany).toHaveBeenCalledWith({ where: { userId: 'u1', notifyShared: true }, select: { token: true } });
  });

  it('forgets a phone the push service says is gone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: [{ status: 'error', details: { error: 'DeviceNotRegistered' } }] }) })));
    const { service, prisma } = setup([{ token: TOKEN_A }]);
    await service.sendToUser('u1', 'overdue', message);
    expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({ where: { token: { in: [TOKEN_A] } } });
  });

  it('never throws: a push service that is down, or turned off, changes nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await setup([{ token: TOKEN_A }]).service.sendToUser('u1', 'overdue', message)).toBe(0);
    const off = setup([{ token: TOKEN_A }], { PUSH_ENABLED: 'false' });
    expect(await off.service.sendToUser('u1', 'overdue', message)).toBe(0);
    expect(off.prisma.deviceToken.findMany).not.toHaveBeenCalled();
  });

  it('uses the access token when there is one', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: [{ status: 'ok' }] }) }));
    vi.stubGlobal('fetch', fetchMock);
    await setup([{ token: TOKEN_A }], { EXPO_ACCESS_TOKEN: 'secret-access' }).service.sendToUser('u1', 'overdue', message);
    expect((fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers.Authorization).toBe('Bearer secret-access');
  });
});

describe('DevicesService.register', () => {
  function setup(existing: { id: string; userId: string } | null, count = 0) {
    const prisma = {
      deviceToken: {
        findUnique: vi.fn(async () => existing),
        update: vi.fn(async (a: { data: unknown }) => a.data),
        create: vi.fn(async (a: { data: unknown }) => a.data),
        count: vi.fn(async () => count),
        findFirst: vi.fn(async () => ({ id: 'oldest' })),
        delete: vi.fn(async () => undefined),
      },
    };
    return { prisma, service: new DevicesService(prisma as never) };
  }

  it('refuses something that is not a notification address', async () => {
    await expect(setup(null).service.register('u1', { token: 'https://evil.example/x' })).rejects.toMatchObject({ response: { code: 'push_token_invalid' } });
  });

  it('adds a new phone', async () => {
    const { service, prisma } = setup(null);
    await service.register('u1', { token: TOKEN_A, platform: 'android', deviceName: 'Pixel' });
    expect(prisma.deviceToken.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: 'u1', token: TOKEN_A, platform: 'android', deviceName: 'Pixel' }) }));
  });

  it('keeps the switches when the same person registers again, and resets them when another person takes the phone', async () => {
    const same = setup({ id: 'd1', userId: 'u1' });
    await same.service.register('u1', { token: TOKEN_A })
    expect((same.prisma.deviceToken.update.mock.calls[0][0] as { data: Record<string, unknown> }).data).not.toHaveProperty('notifyOverdue');
    const taken = setup({ id: 'd1', userId: 'someone-else' });
    await taken.service.register('u1', { token: TOKEN_A });
    expect(taken.prisma.deviceToken.update.mock.calls[0][0]).toMatchObject({ data: { userId: 'u1', notifyOverdue: true, notifyShared: true } });
  });

  it('keeps at most ten phones: the one not seen for longest goes', async () => {
    const { service, prisma } = setup(null, MAX_DEVICES);
    await service.register('u1', { token: TOKEN_A });
    expect(prisma.deviceToken.delete).toHaveBeenCalledWith({ where: { id: 'oldest' } });
  });
});

describe('OverdueJobService', () => {
  const DAY_HOURS = new Date('2026-10-26T08:00:00Z'); // 14:00 in Dhaka
  const NIGHT = new Date('2026-10-26T20:00:00Z'); // 02:00 in Dhaka

  it('only runs between 08:00 and 20:00 Dhaka time', () => {
    expect(inSendingHours(DAY_HOURS)).toBe(true);
    expect(inSendingHours(NIGHT)).toBe(false);
    expect(inSendingHours(new Date('2026-10-26T01:59:00Z'))).toBe(false);
    expect(inSendingHours(new Date('2026-10-26T13:59:00Z'))).toBe(true);
    expect(inSendingHours(new Date('2026-10-26T14:00:00Z'))).toBe(false);
  });

  function setup(invoices: unknown[]) {
    const prisma = { invoice: { findMany: vi.fn(async () => invoices), updateMany: vi.fn(async () => ({ count: invoices.length })) } };
    const push = { enabled: true, sendToUser: vi.fn(async () => 1) };
    return { prisma, push, job: new OverdueJobService(prisma as never, push as never, config()) };
  }
  const inv = (id: string, businessId: string) => ({ id, businessId, business: { name: `Biz ${businessId}`, ownerId: 'owner1' } });

  it('tells the owner once per business and marks every invoice so it is not repeated', async () => {
    const { job, push, prisma } = setup([inv('i1', 'b1'), inv('i2', 'b1'), inv('i3', 'b2')]);
    expect(await job.run(DAY_HOURS)).toBe(3);
    expect(push.sendToUser).toHaveBeenCalledTimes(2);
    expect(push.sendToUser).toHaveBeenCalledWith('owner1', 'overdue', expect.objectContaining({ title: '2 invoices are overdue' }));
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['i1', 'i2', 'i3'] } }, data: { overdueNotifiedAt: DAY_HOURS } });
  });

  it('asks only for invoices past their due day that were not announced yet', async () => {
    const { job, prisma } = setup([]);
    await job.run(DAY_HOURS);
    expect(prisma.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ dueDate: { lt: new Date('2026-10-26T00:00:00.000Z') }, overdueNotifiedAt: null }) }));
  });

  it('does nothing at night', async () => {
    const { job, prisma } = setup([inv('i1', 'b1')]);
    expect(await job.run(NIGHT)).toBe(0);
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
  });
});
