import { claimPendingShares } from './pending-share.js';
import { AccessPermission, AccessScope } from '../generated/prisma/client.js';

function makePrisma(pending: unknown[]) {
  const prisma = {
    pendingShare: { findMany: vi.fn().mockResolvedValue(pending), deleteMany: vi.fn((args: unknown) => ({ op: 'delete', args })) },
    accessGrant: { create: vi.fn((args: unknown) => ({ op: 'create', args })) },
    $transaction: vi.fn().mockResolvedValue([]),
  };
  return prisma;
}

describe('claimPendingShares', () => {
  const future = new Date(Date.now() + 86_400_000);
  const past = new Date(Date.now() - 86_400_000);
  const base = { businessId: 'b1', scope: AccessScope.BUSINESS, tableId: null, tableName: null, permission: AccessPermission.VIEW };

  it('turns live shares into grants and removes the pending rows', async () => {
    const prisma = makePrisma([{ id: 'p1', ...base, expiresAt: future }, { id: 'p2', ...base, businessId: 'b2', expiresAt: past }]);
    const n = await claimPendingShares(prisma as never, { id: 'u1', email: 'Me@X.com' });
    expect(n).toBe(1);
    expect(prisma.pendingShare.findMany).toHaveBeenCalledWith({ where: { email: 'me@x.com' } });
    expect(prisma.accessGrant.create).toHaveBeenCalledTimes(1);
    expect(prisma.accessGrant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ businessId: 'b1', granteeId: 'u1' }) });
    expect(prisma.pendingShare.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['p1', 'p2'] } } });
  });

  it('does nothing when there are none, and never throws', async () => {
    expect(await claimPendingShares(makePrisma([]) as never, { id: 'u1', email: 'a@b.co' })).toBe(0);
    const broken = makePrisma([{ id: 'p1', ...base, expiresAt: future }]);
    broken.$transaction.mockRejectedValue(new Error('db down'));
    expect(await claimPendingShares(broken as never, { id: 'u1', email: 'a@b.co' })).toBe(0);
  });
});
