import { HomeService, monthBounds } from './home.service.js';

const NOW = new Date('2026-10-25T10:00:00Z');

function setup(overrides: { lines?: unknown[]; monthLines?: unknown[]; recent?: unknown[]; overdue?: unknown[] } = {}) {
  const prisma = {
    line: {
      findMany: vi.fn(async ({ where }: { where: { transaction: { date?: unknown } } }) => (where.transaction.date ? (overrides.monthLines ?? []) : (overrides.lines ?? []))),
    },
    transaction: { findMany: vi.fn().mockResolvedValue(overrides.recent ?? []) },
    account: { findMany: vi.fn().mockResolvedValue([{ id: 'a1', name: 'General account' }]) },
    invoice: { findMany: vi.fn().mockResolvedValue(overrides.overdue ?? []) },
    dataTable: { count: vi.fn().mockResolvedValue(3) },
  };
  const businessService = { assertAccess: vi.fn().mockResolvedValue({ id: 'b1', name: 'Shop', currency: 'BDT', lockedBefore: null }) };
  return { service: new HomeService(prisma as never, businessService as never), prisma, businessService };
}

describe('home summary', () => {
  it('knows the UTC month', () => {
    expect(monthBounds(new Date('2026-12-31T23:59:59Z'))).toEqual({ start: new Date('2026-12-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z') });
    expect(monthBounds(new Date('2026-01-01T00:00:00Z')).start.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('adds up the balance and this month in whole cents, and needs view access', async () => {
    const { service, businessService } = setup({
      lines: [
        { amount: 0.1, direction: 'CREDIT' },
        { amount: 0.2, direction: 'CREDIT' },
        { amount: 0.05, direction: 'DEBIT' },
      ],
      monthLines: [{ amount: 100, direction: 'CREDIT' }, { amount: 40.5, direction: 'DEBIT' }],
    });
    const home = await service.home('u1', 'b1', NOW);
    expect(businessService.assertAccess).toHaveBeenCalledWith('u1', 'b1', 'VIEW');
    expect(home.balance).toEqual({ moneyIn: 0.3, moneyOut: 0.05, balance: 0.25 });
    expect(home.month).toMatchObject({ start: '2026-10-01', moneyIn: 100, moneyOut: 40.5, net: 59.5 });
    expect(home.accounts).toEqual([{ id: 'a1', name: 'General account' }]);
    expect(home.tables).toBe(3);
  });

  it('shows the last entries as plain lines, marks the ones another table or an invoice posted, and sums what is overdue', async () => {
    const { service } = setup({
      recent: [
        { id: 't1', accountId: 'a1', date: new Date('2026-10-24T00:00:00Z'), memo: 'Fb ad', counterparty: null, invoiceId: null, ruleId: null, lines: [{ amount: 2200, direction: 'DEBIT', category: { id: 'c1', name: 'Costs' } }] },
        { id: 't2', accountId: 'a1', date: new Date('2026-10-23T00:00:00Z'), memo: 'Order 4', counterparty: 'Ravi', invoiceId: null, ruleId: 'r1', lines: [{ amount: 900, direction: 'CREDIT', category: null }] },
      ],
      overdue: [{ total: 500 }, { total: 250.25 }],
    });
    const home = await service.home('u1', 'b1', NOW);
    expect(home.recent).toEqual([
      expect.objectContaining({ id: 't1', amount: 2200, type: 'EXPENSE', locked: false, category: { id: 'c1', name: 'Costs' } }),
      expect.objectContaining({ id: 't2', amount: 900, type: 'INCOME', locked: true, category: null }),
    ]);
    expect(home.overdueInvoices).toEqual({ count: 2, total: 750.25 });
  });
});
