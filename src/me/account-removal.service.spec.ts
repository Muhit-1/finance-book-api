import { describe, expect, it, vi } from 'vitest';
import { AccountRemovalService } from './account-removal.service.js';

function setup() {
  const calls: string[] = [];
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({ id: 'u1', email: 'Owner@Example.com', name: 'Owner', createdAt: new Date() })),
      delete: vi.fn(() => {
        calls.push('user.delete');
        return 'user-delete';
      }),
    },
    business: { findMany: vi.fn(async () => [{ id: 'b1' }, { id: 'b2' }]) },
    accessGrant: {
      deleteMany: vi.fn(() => {
        calls.push('grants.delete');
        return 'grants-delete';
      }),
      count: vi.fn(async () => 3),
    },
    dataTable: { count: vi.fn(async () => 5) },
    transaction: { count: vi.fn(async () => 40) },
    invoice: { count: vi.fn(async () => 7) },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  };
  const businesses = {
    remove: vi.fn(async (_u: string, id: string) => {
      calls.push(`remove:${id}`);
    }),
  };
  const service = new AccountRemovalService(prisma as never, businesses as never);
  return { service, prisma, businesses, calls };
}

describe('AccountRemovalService.remove', () => {
  it('removes each owned business with its files, then the access given to them, then the account', async () => {
    const { service, calls } = setup();
    const result = await service.remove('u1');
    expect(result).toEqual({ deleted: true, businesses: 2 });
    expect(calls).toEqual(['remove:b1', 'remove:b2', 'grants.delete', 'user.delete']);
  });

  it('says what would be lost before anything is deleted (counts only)', async () => {
    const { service, businesses } = setup();
    expect(await service.impact('u1')).toEqual({ businesses: 2, tables: 5, entries: 40, invoices: 7, peopleWithAccess: 3, accessGivenToPerson: 3 });
    expect(businesses.remove).not.toHaveBeenCalled();
  });
});
