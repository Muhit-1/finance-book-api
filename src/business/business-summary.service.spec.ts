import { AccessPermission, AccessScope } from '../generated/prisma/client.js';
import { BusinessSummaryService, roleFromGrants } from './business-summary.service.js';

const soon = new Date(Date.now() + 86_400_000);
const later = new Date(Date.now() + 5 * 86_400_000);
const grant = (o: Partial<{ businessId: string; scope: AccessScope; tableId: string | null; permission: AccessPermission; expiresAt: Date }>) => ({
  businessId: 'b2',
  scope: AccessScope.BUSINESS,
  tableId: null,
  permission: AccessPermission.VIEW,
  expiresAt: soon,
  ...o,
});

describe('roleFromGrants', () => {
  it('a whole-business grant is VIEW or EDIT and reaches every table', () => {
    expect(roleFromGrants([grant({})], new Set())).toMatchObject({ role: 'VIEW', canEdit: false, tableIds: null });
    expect(roleFromGrants([grant({}), grant({ permission: AccessPermission.EDIT, expiresAt: later })], new Set())).toMatchObject({ role: 'EDIT', canEdit: true, until: later });
  });
  it('table grants give role TABLE and only the live tables', () => {
    const r = roleFromGrants([grant({ scope: AccessScope.TABLE, tableId: 't1' }), grant({ scope: AccessScope.TABLE, tableId: 'gone', permission: AccessPermission.EDIT })], new Set(['t1']));
    expect(r?.role).toBe('TABLE');
    expect([...(r?.tableIds ?? [])]).toEqual(['t1']);
    expect(r?.canEdit).toBe(false);
  });
  it('a grant for a deleted table alone gives no access', () => {
    expect(roleFromGrants([grant({ scope: AccessScope.TABLE, tableId: 'gone' })], new Set())).toBeNull();
  });
});

function build() {
  const prisma = {
    business: { findMany: vi.fn() },
    accessGrant: { findMany: vi.fn() },
    dataTable: { findMany: vi.fn(), findFirst: vi.fn() },
    businessUserState: { findMany: vi.fn().mockResolvedValue([]), upsert: vi.fn().mockResolvedValue({}) },
    line: { aggregate: vi.fn() },
  };
  const businessService = { accessLevel: vi.fn() };
  return { prisma, businessService, service: new BusinessSummaryService(prisma as never, businessService as never) };
}

describe('BusinessSummaryService.list', () => {
  it('lists own and shared businesses; a one-table guest sees no balance and only their table', async () => {
    const { prisma, service } = build();
    const now = new Date('2026-11-01T00:00:00Z');
    prisma.business.findMany.mockImplementation(({ where }: { where: { ownerId?: string } }) =>
      where.ownerId
        ? Promise.resolve([{ id: 'b1', name: 'Mine', currency: 'BDT', country: 'BD', createdAt: now }])
        : Promise.resolve([{ id: 'b2', name: 'Theirs', currency: 'EUR', country: null, createdAt: now, owner: { name: 'Ravi' } }]),
    );
    prisma.accessGrant.findMany.mockResolvedValue([grant({ scope: AccessScope.TABLE, tableId: 't2' })]);
    prisma.dataTable.findMany.mockResolvedValue([
      { id: 't0', businessId: 'b1', name: 'Cash book', color: null, kind: 'LEDGER' },
      { id: 't1', businessId: 'b2', name: 'Secret', color: null, kind: 'TABLE' },
      { id: 't2', businessId: 'b2', name: 'Costs', color: '#fff', kind: 'TABLE' },
    ]);
    prisma.businessUserState.findMany.mockResolvedValue([{ businessId: 'b2', lastOpenedAt: new Date('2026-11-03T00:00:00Z'), lastTableId: 't1' }]);
    prisma.line.aggregate.mockImplementation(({ where }: { where: { direction: string } }) => Promise.resolve({ _sum: { amount: where.direction === 'CREDIT' ? 120.5 : 20.25 } }));

    const out = await service.list('u1');
    expect(out.map((b) => b.id)).toEqual(['b2', 'b1']); // last opened first
    const shared = out[0];
    expect(shared).toMatchObject({ role: 'TABLE', balance: null, ownerName: 'Ravi', canEdit: false });
    expect(shared.tables.map((t) => t.name)).toEqual(['Costs']);
    expect(shared.lastTableId).toBeNull(); // t1 is not theirs to see
    expect(out[1]).toMatchObject({ role: 'OWNER', balance: 100.25, canEdit: true });
    expect(prisma.line.aggregate).toHaveBeenCalledTimes(2); // none for the shared table-only business
  });

  it('is empty for a person with nothing', async () => {
    const { prisma, service } = build();
    prisma.business.findMany.mockResolvedValue([]);
    prisma.accessGrant.findMany.mockResolvedValue([]);
    expect(await service.list('u1')).toEqual([]);
  });
});

describe('BusinessSummaryService.markOpened', () => {
  it('remembers the table when the person may see it', async () => {
    const { prisma, businessService, service } = build();
    businessService.accessLevel.mockResolvedValue({ all: false, edit: false, tables: new Map([['t1', AccessPermission.VIEW]]) });
    prisma.dataTable.findFirst.mockResolvedValue({ id: 't1' });
    await service.markOpened('u1', 'b1', 't1');
    expect(prisma.businessUserState.upsert.mock.calls[0][0].create.lastTableId).toBe('t1');
  });
  it('ignores a table the person may not see', async () => {
    const { prisma, businessService, service } = build();
    businessService.accessLevel.mockResolvedValue({ all: false, edit: false, tables: new Map() });
    await service.markOpened('u1', 'b1', 'secret');
    expect(prisma.dataTable.findFirst).not.toHaveBeenCalled();
    expect(prisma.businessUserState.upsert.mock.calls[0][0].create.lastTableId).toBeNull();
  });
  it('passes the access error on', async () => {
    const { businessService, service } = build();
    businessService.accessLevel.mockRejectedValue(new Error('no'));
    await expect(service.markOpened('u1', 'b1')).rejects.toThrow('no');
  });
  it('two first visits at the same moment: the one that lost the race updates the row instead of failing', async () => {
    const { prisma, businessService, service } = build();
    businessService.accessLevel.mockResolvedValue({ all: true, edit: true, tables: new Map() });
    (prisma.businessUserState as unknown as { update: ReturnType<typeof vi.fn> }).update = vi.fn().mockResolvedValue({});
    prisma.businessUserState.upsert.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(service.markOpened('u1', 'b1')).resolves.toEqual({ ok: true });
    expect((prisma.businessUserState as unknown as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalledTimes(1);
  });
  it('two opens that update the same row together: the refused one is not an error (MariaDB 1020)', async () => {
    const { prisma, businessService, service } = build();
    businessService.accessLevel.mockResolvedValue({ all: true, edit: true, tables: new Map() });
    prisma.businessUserState.upsert.mockRejectedValueOnce(new Error('Database error. Code: `1020`. Message: `Record has changed since last read in table`'));
    await expect(service.markOpened('u1', 'b1')).resolves.toEqual({ ok: true });
  });
  it('any other database error still fails', async () => {
    const { prisma, businessService, service } = build();
    businessService.accessLevel.mockResolvedValue({ all: true, edit: true, tables: new Map() });
    prisma.businessUserState.upsert.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'P1001' }));
    await expect(service.markOpened('u1', 'b1')).rejects.toThrow('down');
  });
});
