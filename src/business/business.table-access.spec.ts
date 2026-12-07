import { ForbiddenException } from '@nestjs/common';
import { AccessPermission, AccessScope } from '../generated/prisma/client.js';
import { BusinessService } from './business.service.js';

function setup(grants: { scope: AccessScope; tableId: string | null; permission: AccessPermission }[], ownerId = 'owner1') {
  const business = { id: 'biz1', ownerId, name: 'Shop', bankAccountNumber: 'enc', bankRoutingNumber: null, bankSwiftCode: null };
  const prisma = {
    business: { findUnique: vi.fn().mockResolvedValue(business), findUniqueOrThrow: vi.fn().mockResolvedValue(business) },
    accessGrant: { findMany: vi.fn().mockResolvedValue(grants), findFirst: vi.fn().mockResolvedValue(grants.length ? { id: 'g' } : null) },
  };
  const encryption = { encrypt: vi.fn(), decrypt: vi.fn().mockReturnValue('1234') };
  return { service: new BusinessService(prisma as never, encryption as never), prisma };
}

const table = (tableId: string, permission: AccessPermission) => ({ scope: AccessScope.TABLE, tableId, permission });
const whole = (permission: AccessPermission) => ({ scope: AccessScope.BUSINESS, tableId: null, permission });

describe('table-scoped access', () => {
  it('the owner passes every table check and sees the bank details', async () => {
    const { service } = setup([]);
    const b = await service.assertTableAccess('owner1', 'biz1', 't1', AccessPermission.EDIT);
    expect(b.bankAccountNumber).toBe('1234');
  });

  it('a grant for one table opens that table only', async () => {
    const { service } = setup([table('t1', AccessPermission.VIEW)]);
    await expect(service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.VIEW)).resolves.toBeTruthy();
    await expect(service.assertTableAccess('u2', 'biz1', 't2', AccessPermission.VIEW)).rejects.toThrow(ForbiddenException);
  });

  it('VIEW does not allow changes, EDIT does', async () => {
    const view = setup([table('t1', AccessPermission.VIEW)]);
    await expect(view.service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.EDIT)).rejects.toThrow(ForbiddenException);
    const edit = setup([table('t1', AccessPermission.EDIT)]);
    await expect(edit.service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.EDIT)).resolves.toBeTruthy();
    await expect(edit.service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.VIEW)).resolves.toBeTruthy();
  });

  it('a table-only person never gets the bank details', async () => {
    const { service } = setup([table('t1', AccessPermission.EDIT)]);
    const b = await service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.VIEW);
    expect(b.bankAccountNumber).toBeNull();
  });

  it('a whole-business grant opens every table; a table edit grant adds editing on that table', async () => {
    const view = setup([whole(AccessPermission.VIEW)]);
    await expect(view.service.assertTableAccess('u2', 'biz1', 'anything', AccessPermission.VIEW)).resolves.toBeTruthy();
    await expect(view.service.assertTableAccess('u2', 'biz1', 'anything', AccessPermission.EDIT)).rejects.toThrow(ForbiddenException);
    const both = setup([whole(AccessPermission.VIEW), table('t1', AccessPermission.EDIT)]);
    await expect(both.service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.EDIT)).resolves.toBeTruthy();
    await expect(both.service.assertTableAccess('u2', 'biz1', 't2', AccessPermission.EDIT)).rejects.toThrow(ForbiddenException);
  });

  it('someone with no grant at all is refused', async () => {
    const { service } = setup([]);
    await expect(service.assertTableAccess('u2', 'biz1', 't1', AccessPermission.VIEW)).rejects.toThrow(ForbiddenException);
    await expect(service.accessLevel('u2', 'biz1')).rejects.toThrow(ForbiddenException);
  });

  it('only asks for live grants that have not run out', async () => {
    const { service, prisma } = setup([table('t1', AccessPermission.VIEW)]);
    await service.accessLevel('u2', 'biz1');
    const where = prisma.accessGrant.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ businessId: 'biz1', granteeId: 'u2', revokedAt: null });
    expect(where.expiresAt.gt).toBeInstanceOf(Date);
  });

  it('the business page opens for a table-only person, with the bank details blanked', async () => {
    const { service } = setup([table('t1', AccessPermission.VIEW)]);
    const b = await service.findOneForViewer('u2', 'biz1');
    expect(b.bankAccountNumber).toBeNull();
    const nobody = setup([]);
    await expect(nobody.service.findOneForViewer('u2', 'biz1')).rejects.toThrow(ForbiddenException);
  });
});
