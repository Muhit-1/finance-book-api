import { BadRequestException } from '@nestjs/common';
import { AuditService } from './audit.service.js';

function setup(ownerId = 'owner1') {
  const prisma = {
    auditEvent: { findMany: vi.fn().mockResolvedValue([]), createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    user: { findUnique: vi.fn().mockResolvedValue({ name: 'Ravi', email: 'r@x.com' }) },
  };
  const business = { ownerId };
  const businessService = {
    assertAccess: vi.fn().mockResolvedValue(business),
    assertTableAccess: vi.fn().mockResolvedValue(business),
  };
  return { service: new AuditService(prisma as never, businessService as never), prisma, businessService };
}

const event = (n: number) => ({ id: `e${n}`, createdAt: new Date(Date.UTC(2026, 9, 25, 10, 0, 60 - n)), actor: 'Ravi', action: 'row.update', summary: 's', tableId: 't1', rowId: 'r1', detail: null });

describe('AuditService', () => {
  it('records who did it, in the order given, and cuts long summaries', async () => {
    const { service, prisma } = setup();
    await service.recordMany(prisma as never, [
      { businessId: 'b1', userId: 'u1', action: 'row.create', summary: 'x'.repeat(500) },
      { businessId: 'b1', userId: 'u1', tableId: 't1', rowId: 'r1', action: 'row.update', summary: 'two' },
    ]);
    const data = prisma.auditEvent.createMany.mock.calls[0][0].data;
    expect(data).toHaveLength(2);
    expect(data[0].summary).toHaveLength(300);
    expect(data[0].actor).toBe('Ravi');
    expect(data[1].createdAt.getTime()).toBeGreaterThan(data[0].createdAt.getTime());
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it('writes nothing for no events', async () => {
    const { service, prisma } = setup();
    await service.recordMany(prisma as never, []);
    expect(prisma.auditEvent.createMany).not.toHaveBeenCalled();
  });

  it('checks table access for a table history, business access for the whole activity', async () => {
    const { service, businessService } = setup();
    await service.list('owner1', 'b1', { tableId: 't1' });
    expect(businessService.assertTableAccess).toHaveBeenCalledWith('owner1', 'b1', 't1', 'VIEW');
    await service.list('owner1', 'b1', {});
    expect(businessService.assertAccess).toHaveBeenCalledWith('owner1', 'b1', 'VIEW');
  });

  it('a row history needs its table', async () => {
    const { service } = setup();
    await expect(service.list('owner1', 'b1', { rowId: 'r1' })).rejects.toThrow(BadRequestException);
  });

  it('pages: asks for one more than the page and gives a cursor only when there is more', async () => {
    const { service, prisma } = setup();
    prisma.auditEvent.findMany.mockResolvedValue([event(1), event(2), event(3)]);
    const page = await service.list('owner1', 'b1', { limit: 2 });
    expect(prisma.auditEvent.findMany.mock.calls[0][0].take).toBe(3);
    expect(page.events).toHaveLength(2);
    expect(page.next).toBe(event(2).createdAt.toISOString());
    prisma.auditEvent.findMany.mockResolvedValue([event(1)]);
    expect((await service.list('owner1', 'b1', { limit: 2 })).next).toBeNull();
  });

  it('keeps the page size sensible and refuses a bad cursor', async () => {
    const { service, prisma } = setup();
    await service.list('owner1', 'b1', { limit: 99999 });
    expect(prisma.auditEvent.findMany.mock.calls[0][0].take).toBe(101);
    await expect(service.list('owner1', 'b1', { before: 'yesterday-ish' })).rejects.toThrow(BadRequestException);
  });

  it('only the owner sees who was given access', async () => {
    const owner = setup('owner1');
    await owner.service.list('owner1', 'b1', {});
    expect(owner.prisma.auditEvent.findMany.mock.calls[0][0].where.NOT).toBeUndefined();
    const guest = setup('owner1');
    await guest.service.list('guest9', 'b1', { tableId: 't1' });
    expect(guest.prisma.auditEvent.findMany.mock.calls[0][0].where.NOT).toEqual({ action: { startsWith: 'access.' } });
  });
});
