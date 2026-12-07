import { BadRequestException } from '@nestjs/common';
import { AccessPermission } from '../generated/prisma/client.js';
import { PostingService } from './posting.service.js';

function setup(business: Record<string, unknown> = {}) {
  const db = { business: { update: vi.fn().mockResolvedValue({}) } };
  const prisma = { $transaction: vi.fn(async (fn: (client: typeof db) => unknown) => fn(db)) };
  const businessService = {
    assertAccess: vi.fn().mockResolvedValue({ id: 'biz1', name: 'Shop', postingConfig: null, ...business }),
  };
  const invoiceService = { resyncEntries: vi.fn().mockResolvedValue({ posted: 3, removed: 0 }) };
  const service = new PostingService(prisma as never, businessService as never, invoiceService as never);
  return { service, prisma, db, businessService, invoiceService };
}

const body = (extra: Record<string, unknown> = {}) => ({ invoices: { on: true, when: ['PAID'] }, ...extra });

describe('PostingService.get', () => {
  it('needs only view access and gives the defaults when nothing was saved', async () => {
    const { service, businessService } = setup();
    expect(await service.get('u1', 'biz1')).toEqual({ invoices: { on: false, when: ['PAID'] } });
    expect(businessService.assertAccess).toHaveBeenCalledWith('u1', 'biz1', AccessPermission.VIEW);
  });

  it('gives back what was saved', async () => {
    const saved = body();
    const { service } = setup({ postingConfig: saved });
    expect(await service.get('u1', 'biz1')).toEqual(saved);
  });
});

describe('PostingService.set', () => {
  it('saves the settings and re-syncs the invoices in ONE database transaction', async () => {
    const { service, prisma, db, invoiceService, businessService } = setup();
    const result = await service.set('u1', 'biz1', body() as never);
    expect(businessService.assertAccess).toHaveBeenCalledWith('u1', 'biz1', AccessPermission.EDIT);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(db.business.update).toHaveBeenCalledWith({ where: { id: 'biz1' }, data: { postingConfig: body() } });
    expect(invoiceService.resyncEntries).toHaveBeenCalledWith(db, 'biz1', body());
    expect(result).toEqual({ config: body(), changes: { invoices: { posted: 3, removed: 0 } } });
  });

  it('refuses a bad body before touching anything', async () => {
    const { service, prisma, invoiceService } = setup();
    await expect(service.set('u1', 'biz1', { invoices: { on: true, when: [] } } as never)).rejects.toThrow(BadRequestException);
    await expect(service.set('u1', 'biz1', { invoices: { on: true, when: ['DRAFT'] } } as never)).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(invoiceService.resyncEntries).not.toHaveBeenCalled();
  });
});
