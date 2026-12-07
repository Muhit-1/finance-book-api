import { DataFieldType, DataTableKind, type Prisma } from '../generated/prisma/client.js';

// A new business starts as a blank sheet: one empty table (Sheet1: Name, Amount, Date) that is the first tab, so
// the owner lands in something to type in, and the Cash book (the one table every business needs, it is the
// ledger) right after it. The web app opens the first table of a business nobody has touched yet.
export const SHEET1_FIELDS = [
  { name: 'Name', type: DataFieldType.TEXT },
  { name: 'Amount', type: DataFieldType.MONEY },
  { name: 'Date', type: DataFieldType.DATE },
] as const;

export async function seedNewBusiness(db: Prisma.TransactionClient, businessId: string): Promise<void> {
  const account = await db.account.findFirst({ where: { businessId }, orderBy: { createdAt: 'asc' } });
  const emptyView = { filters: [], sort: null, hidden: [], order: [], widths: {} };
  await db.dataTable.create({
    data: {
      businessId,
      name: 'Sheet1',
      color: '#2457d6',
      position: 0,
      fields: { create: SHEET1_FIELDS.map((f, i) => ({ name: f.name, type: f.type, position: i, config: {} })) },
      views: { create: { userId: null, name: 'All rows', config: emptyView } },
    },
  });
  await db.dataTable.create({
    data: {
      businessId,
      name: 'Cash book',
      kind: DataTableKind.LEDGER,
      color: '#a8431f',
      position: 1,
      settings: account ? { accountId: account.id } : {},
      views: { create: { userId: null, name: 'All rows', config: emptyView } },
    },
  });
}
