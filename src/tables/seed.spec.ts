import { seedNewBusiness, SHEET1_FIELDS } from './seed.js';

function fakeDb() {
  const created: { data: Record<string, unknown> }[] = [];
  const db = {
    account: { findFirst: vi.fn().mockResolvedValue({ id: 'acc1' }) },
    dataTable: { create: vi.fn(async (args: { data: Record<string, unknown> }) => void created.push(args)) },
  };
  return { db, created };
}

describe('seedNewBusiness', () => {
  it('makes Sheet1 the first tab and the Cash book the second', async () => {
    const { db, created } = fakeDb();
    await seedNewBusiness(db as never, 'biz1');
    expect(created.map((c) => [c.data.name, c.data.position])).toEqual([
      ['Sheet1', 0],
      ['Cash book', 1],
    ]);
  });

  it('Sheet1 has the three starter columns Name, Amount and Date, in order', async () => {
    const { db, created } = fakeDb();
    await seedNewBusiness(db as never, 'biz1');
    const fields = (created[0].data.fields as { create: { name: string; type: string; position: number }[] }).create;
    expect(fields.map((f) => [f.name, f.type, f.position])).toEqual([
      ['Name', 'TEXT', 0],
      ['Amount', 'MONEY', 1],
      ['Date', 'DATE', 2],
    ]);
    expect(SHEET1_FIELDS).toHaveLength(3);
  });

  it('the Cash book is the ledger and is bound to the first account', async () => {
    const { db, created } = fakeDb();
    await seedNewBusiness(db as never, 'biz1');
    expect(created[1].data).toMatchObject({ kind: 'LEDGER', settings: { accountId: 'acc1' } });
  });
});
