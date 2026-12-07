import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AccessGrantService } from './access-grant.service.js';
import { AccessPermission, AccessScope } from '../generated/prisma/client.js';

function createPrismaMock() {
  const prisma = {
    user: { findUnique: vi.fn() },
    accessGrant: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    pendingShare: { count: vi.fn().mockResolvedValue(0), create: vi.fn(), findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    dataTable: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (db: typeof prisma) => Promise<unknown>) => fn(prisma));
  return prisma;
}

function createBusinessServiceMock() {
  return { findOneForOwner: vi.fn().mockResolvedValue({ id: 'biz1', ownerId: 'owner1' }) };
}

describe('AccessGrantService.create', () => {
  let service: AccessGrantService;
  let prisma: ReturnType<typeof createPrismaMock>;
  let businessService: ReturnType<typeof createBusinessServiceMock>;

  const futureDate = new Date(Date.now() + 86_400_000).toISOString();

  beforeEach(() => {
    prisma = createPrismaMock();
    businessService = createBusinessServiceMock();
    service = new AccessGrantService(prisma as never, businessService as never, { record: () => Promise.resolve() } as never);
  });

  it('keeps a share for an email with no account yet, and answers like a normal share', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.pendingShare.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'p1', createdAt: new Date(), tableId: null, tableName: null, ...data }));

    const result = await service.create('owner1', 'biz1', {
      granteeEmail: 'nobody@x.com',
      scope: AccessScope.BUSINESS,
      permission: AccessPermission.VIEW,
      expiresAt: futureDate,
    });

    expect(prisma.pendingShare.create).toHaveBeenCalled();
    expect(prisma.accessGrant.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({ id: 'p1', permission: AccessPermission.VIEW, grantee: { email: 'nobody@x.com' } });
  });

  it('refuses more waiting shares once a business has 50 of them', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.pendingShare.count.mockResolvedValue(50);
    await expect(
      service.create('owner1', 'biz1', { granteeEmail: 'x@y.com', scope: AccessScope.BUSINESS, permission: AccessPermission.VIEW, expiresAt: futureDate }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.pendingShare.create).not.toHaveBeenCalled();
  });

  it('throws BadRequestException when granting access to yourself', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'owner1', email: 'owner1@x.com' });

    await expect(
      service.create('owner1', 'biz1', {
        granteeEmail: 'owner1@x.com',
        scope: AccessScope.BUSINESS,
        permission: AccessPermission.VIEW,
        expiresAt: futureDate,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException when expiresAt is in the past', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'grantee1', email: 'grantee@x.com' });

    await expect(
      service.create('owner1', 'biz1', {
        granteeEmail: 'grantee@x.com',
        scope: AccessScope.BUSINESS,
        permission: AccessPermission.VIEW,
        expiresAt: '2020-01-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates a grant when the grantee is valid, distinct from the owner, and expiresAt is in the future', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'grantee1', email: 'grantee@x.com' });
    prisma.accessGrant.create.mockResolvedValue({ id: 'g1' });

    const result = await service.create('owner1', 'biz1', {
      granteeEmail: 'grantee@x.com',
      scope: AccessScope.BUSINESS,
      permission: AccessPermission.VIEW,
      expiresAt: futureDate,
    });

    expect(result).toEqual({ id: 'g1' });
    expect(prisma.accessGrant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ businessId: 'biz1', granteeId: 'grantee1', tableId: null }),
      }),
    );
  });

  it('a table grant needs one of the business’s own tables', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'grantee1', email: 'grantee@x.com' });
    prisma.dataTable.findFirst.mockResolvedValue(null);

    await expect(
      service.create('owner1', 'biz1', { granteeEmail: 'grantee@x.com', scope: AccessScope.TABLE, tableId: 'someone-elses', permission: AccessPermission.VIEW, expiresAt: futureDate }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.create('owner1', 'biz1', { granteeEmail: 'grantee@x.com', scope: AccessScope.TABLE, permission: AccessPermission.VIEW, expiresAt: futureDate }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.accessGrant.create).not.toHaveBeenCalled();
    // the lookup is limited to this business's live, ordinary tables
    expect(prisma.dataTable.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'someone-elses', businessId: 'biz1', deletedAt: null, kind: 'TABLE' }) }));
  });

  it('stores the table id and its name for a table grant', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'grantee1', email: 'grantee@x.com' });
    prisma.dataTable.findFirst.mockResolvedValue({ id: 't1', name: 'Orders' });
    prisma.accessGrant.create.mockResolvedValue({ id: 'g2' });

    await service.create('owner1', 'biz1', { granteeEmail: 'grantee@x.com', scope: AccessScope.TABLE, tableId: 't1', permission: AccessPermission.EDIT, expiresAt: futureDate });

    expect(prisma.accessGrant.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ scope: 'TABLE', tableId: 't1', tableName: 'Orders', permission: 'EDIT' }) }));
  });
});

describe('AccessGrantService.findSharedWithMe', () => {
  it('lists table grants with the table’s current name and hides a table that was deleted', async () => {
    const prisma = createPrismaMock();
    const service = new AccessGrantService(prisma as never, createBusinessServiceMock() as never, { record: () => Promise.resolve() } as never);
    const future = new Date(Date.now() + 86_400_000);
    const biz = { id: 'biz1', name: 'Shop', currency: 'BDT' };
    prisma.accessGrant.findMany.mockResolvedValue([
      { id: 'a', business: biz, permission: 'VIEW', expiresAt: future, tableId: null },
      { id: 'b', business: biz, permission: 'EDIT', expiresAt: future, tableId: 't1' },
      { id: 'c', business: biz, permission: 'VIEW', expiresAt: future, tableId: 'gone' },
    ]);
    prisma.dataTable.findMany.mockResolvedValue([{ id: 't1', name: 'Orders' }]);

    const result = await service.findSharedWithMe('u1');

    expect(result.map((g) => [g.id, g.tableId, g.tableName])).toEqual([
      ['a', null, null],
      ['b', 't1', 'Orders'],
    ]);
  });
});

describe('AccessGrantService.findAllForBusiness', () => {
  it('labels grants as active, expired, or revoked', async () => {
    const prisma = createPrismaMock();
    const businessService = createBusinessServiceMock();
    const service = new AccessGrantService(prisma as never, businessService as never, { record: () => Promise.resolve() } as never);

    const future = new Date(Date.now() + 86_400_000);
    const past = new Date(Date.now() - 86_400_000);

    prisma.accessGrant.findMany.mockResolvedValue([
      { id: 'active', expiresAt: future, revokedAt: null, createdAt: new Date(3) },
      { id: 'expired', expiresAt: past, revokedAt: null, createdAt: new Date(2) },
      { id: 'revoked', expiresAt: future, revokedAt: past, createdAt: new Date(1) },
    ]);

    const result = await service.findAllForBusiness('owner1', 'biz1');

    expect(result.map((g) => g.status)).toEqual(['active', 'expired', 'revoked']);
  });
});

describe('AccessGrantService.update', () => {
  const future = new Date(Date.now() + 86_400_000);
  const row = { id: 'g1', businessId: 'biz1', tableId: null, tableName: null, permission: AccessPermission.VIEW, expiresAt: future, revokedAt: null, grantee: { id: 'u2', email: 'x@y.com', name: 'X' } };
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: AccessGrantService;
  const audit = { record: vi.fn().mockResolvedValue(undefined) };

  beforeEach(() => {
    prisma = createPrismaMock();
    audit.record.mockClear();
    service = new AccessGrantService(prisma as never, createBusinessServiceMock() as never, audit as never);
  });

  it('changes permission and end date in place and writes one history line', async () => {
    prisma.accessGrant.findUnique.mockResolvedValue(row);
    const later = new Date(Date.now() + 9 * 86_400_000);
    prisma.accessGrant.update.mockResolvedValue({ ...row, permission: AccessPermission.EDIT, expiresAt: later });
    const out = await service.update('owner1', 'biz1', 'g1', { permission: AccessPermission.EDIT, expiresAt: later.toISOString() });
    expect(out.status).toBe('active');
    expect(prisma.accessGrant.update.mock.calls[0][0].data).toMatchObject({ permission: AccessPermission.EDIT });
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('needs something to change, a future date and a live grant', async () => {
    await expect(service.update('owner1', 'biz1', 'g1', {})).rejects.toThrow(BadRequestException);
    prisma.accessGrant.findUnique.mockResolvedValue(row);
    await expect(service.update('owner1', 'biz1', 'g1', { expiresAt: new Date(Date.now() - 1000).toISOString() })).rejects.toThrow(BadRequestException);
    prisma.accessGrant.findUnique.mockResolvedValue({ ...row, revokedAt: new Date() });
    await expect(service.update('owner1', 'biz1', 'g1', { permission: AccessPermission.EDIT })).rejects.toThrow(BadRequestException);
  });

  it('refuses a grant of another business and a missing one', async () => {
    prisma.accessGrant.findUnique.mockResolvedValue({ ...row, businessId: 'other' });
    await expect(service.update('owner1', 'biz1', 'g1', { permission: AccessPermission.EDIT })).rejects.toThrow('does not belong');
    prisma.accessGrant.findUnique.mockResolvedValue(null);
    prisma.pendingShare.findUnique.mockResolvedValue(null);
    await expect(service.update('owner1', 'biz1', 'g1', { permission: AccessPermission.EDIT })).rejects.toThrow(NotFoundException);
  });
});
