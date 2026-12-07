import { Injectable } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { addMoney, subMoney } from '../common/money.js';
import { AccessPermission, DataTableKind, InvoiceStatus, LineDirection } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

const RECENT = 5;

/** first moment of the UTC month that contains `now`, and of the next one (entry dates are UTC midnight) */
export function monthBounds(now: Date): { start: Date; end: Date } {
  return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

// Everything the app's first screen needs, in one request: where the money stands, this month, the last few
// entries, what is overdue, how much is in the workspace.
@Injectable()
export class HomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
  ) {}

  async home(userId: string, businessId: string, now: Date = new Date()) {
    const business = await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const { start, end } = monthBounds(now);

    const [lines, monthLines, recent, accounts, overdue, tableCount] = await Promise.all([
      this.prisma.line.findMany({ where: { transaction: { businessId } }, select: { amount: true, direction: true } }),
      this.prisma.line.findMany({ where: { transaction: { businessId, date: { gte: start, lt: end } } }, select: { amount: true, direction: true } }),
      this.prisma.transaction.findMany({
        where: { businessId },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: RECENT,
        include: { lines: { include: { category: { select: { id: true, name: true } } } } },
      }),
      this.prisma.account.findMany({ where: { businessId }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } }),
      // sent invoices past their due date count as overdue even if nobody has flipped the status yet
      this.prisma.invoice.findMany({
        where: { businessId, OR: [{ status: InvoiceStatus.OVERDUE }, { status: InvoiceStatus.SENT, dueDate: { lt: now } }] },
        select: { total: true },
      }),
      this.prisma.dataTable.count({ where: { businessId, kind: DataTableKind.TABLE, deletedAt: null } }),
    ]);

    const sum = (list: { amount: unknown; direction: LineDirection }[]) =>
      list.reduce(
        (acc, l) => {
          const amount = Number(l.amount);
          if (l.direction === LineDirection.CREDIT) acc.moneyIn = addMoney(acc.moneyIn, amount);
          else acc.moneyOut = addMoney(acc.moneyOut, amount);
          return acc;
        },
        { moneyIn: 0, moneyOut: 0 },
      );
    const all = sum(lines);
    const month = sum(monthLines);

    return {
      business: { id: business.id, name: business.name, currency: business.currency, lockedBefore: business.lockedBefore ?? null },
      balance: { moneyIn: all.moneyIn, moneyOut: all.moneyOut, balance: subMoney(all.moneyIn, all.moneyOut) },
      month: { start: start.toISOString().slice(0, 10), ...month, net: subMoney(month.moneyIn, month.moneyOut) },
      recent: recent.map((tx) => {
        const line = tx.lines[0];
        return {
          id: tx.id,
          accountId: tx.accountId,
          date: tx.date,
          memo: tx.memo,
          counterparty: tx.counterparty,
          amount: line ? Number(line.amount) : 0,
          type: line?.direction === LineDirection.CREDIT ? 'INCOME' : 'EXPENSE',
          category: line?.category ?? null,
          // posted by an invoice or a table's rule: locked
          locked: Boolean(tx.invoiceId || tx.ruleId),
        };
      }),
      overdueInvoices: { count: overdue.length, total: overdue.reduce((t, i) => addMoney(t, Number(i.total)), 0) },
      accounts,
      tables: tableCount,
    };
  }
}
