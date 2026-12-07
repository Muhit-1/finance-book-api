import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ActivityService } from '../platform/activity.service.js';
import { AccountRemovalService } from './account-removal.service.js';
import { LineDirection } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

// The person's own account: a copy of everything they own, and ending it (a Play Store requirement).
@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly removal: AccountRemovalService,
    private readonly activity: ActivityService,
  ) {}

  /**
   * Everything the person owns, as plain JSON: their profile, each business with its cash books, categories,
   * entries, clients, invoices, tables (columns and rows) and who it is shared with. Left out on purpose: the
   * logo image, the bank account / routing / SWIFT numbers and uploaded files (they stay in the app and on the
   * server), and anything owned by someone else.
   */
  async exportAll(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true, createdAt: true } });
    if (!user) throw new NotFoundException('Account not found');

    const owned = await this.prisma.business.findMany({ where: { ownerId: userId }, orderBy: { createdAt: 'asc' } });
    const businesses = [];
    for (const b of owned) {
      const [accounts, categories, transactions, clients, invoices, tables, grants] = await Promise.all([
        this.prisma.account.findMany({ where: { businessId: b.id }, orderBy: { createdAt: 'asc' } }),
        this.prisma.category.findMany({ where: { businessId: b.id }, orderBy: { createdAt: 'asc' } }),
        this.prisma.transaction.findMany({
          where: { businessId: b.id },
          orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
          include: { lines: { include: { category: { select: { name: true } } } } },
        }),
        this.prisma.client.findMany({ where: { businessId: b.id }, orderBy: { createdAt: 'asc' } }),
        this.prisma.invoice.findMany({ where: { businessId: b.id }, orderBy: { createdAt: 'asc' }, include: { items: { orderBy: { position: 'asc' } } } }),
        this.prisma.dataTable.findMany({
          where: { businessId: b.id, deletedAt: null },
          orderBy: { position: 'asc' },
          include: {
            fields: { where: { deletedAt: null }, orderBy: { position: 'asc' } },
            rows: { where: { deletedAt: null }, orderBy: { number: 'asc' } },
          },
        }),
        this.prisma.accessGrant.findMany({ where: { businessId: b.id }, include: { grantee: { select: { email: true, name: true } } } }),
      ]);
      const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
      businesses.push({
        id: b.id,
        name: b.name,
        currency: b.currency,
        country: b.country,
        address: b.address,
        contactEmail: b.contactEmail,
        website: b.website,
        bankName: b.bankAccountName,
        bankBranch: b.bankBranch,
        defaultTerms: b.defaultTerms,
        lockedBefore: day(b.lockedBefore),
        createdAt: b.createdAt,
        accounts: accounts.map((a) => ({ id: a.id, name: a.name })),
        categories: categories.map((c) => ({ id: c.id, name: c.name, type: c.type, group: c.groupName })),
        entries: transactions.map((t) => {
          const line = t.lines[0];
          return {
            id: t.id,
            accountId: t.accountId,
            date: day(t.date),
            type: line?.direction === LineDirection.CREDIT ? 'INCOME' : 'EXPENSE',
            amount: line ? Number(line.amount) : 0,
            category: line?.category?.name ?? null,
            memo: t.memo,
            counterparty: t.counterparty,
            proofUrl: t.proofUrl,
            hasReceipt: Boolean(t.receiptFileName),
            postedByInvoice: Boolean(t.invoiceId),
            postedByTable: Boolean(t.ruleId),
          };
        }),
        clients: clients.map((c) => ({ id: c.id, name: c.name, address: c.address, email: c.email })),
        invoices: invoices.map((i) => ({
          id: i.id,
          number: i.number,
          clientId: i.clientId,
          status: i.status,
          issueDate: day(i.issueDate),
          dueDate: day(i.dueDate),
          terms: i.terms,
          subTotal: Number(i.subTotal),
          total: Number(i.total),
          paidAt: i.paidAt,
          items: i.items.map((it) => ({ description: it.description, quantity: Number(it.quantity), rate: Number(it.rate), amount: Number(it.amount) })),
        })),
        tables: tables.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          columns: t.fields.map((f) => ({ id: f.id, name: f.name, type: f.type, config: f.config })),
          rows: t.rows.map((r) => ({ id: r.id, number: r.number, values: r.values })),
        })),
        sharedWith: grants.map((g) => ({ email: g.grantee.email, name: g.grantee.name, scope: g.scope, tableId: g.tableId, permission: g.permission, expiresAt: g.expiresAt, revokedAt: g.revokedAt })),
      });
    }

    void this.activity.record({ type: 'account.export', user });
    return { exportedAt: new Date().toISOString(), user, businesses };
  }

  /**
   * Ends the person's own account (see AccountRemovalService). A super admin's account cannot be ended here: it is
   * made and removed only from the server terminal.
   */
  async deleteAccount(userId: string, confirmEmail: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true } });
    if (!user) throw new NotFoundException('Account not found');
    if (user.role === 'SUPER_ADMIN') {
      throw new ForbiddenException({ code: 'super_admin_protected', message: 'A super admin account cannot be deleted.' });
    }
    if (confirmEmail.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
      throw new BadRequestException({ code: 'confirm_email_mismatch', message: 'Type your own email address to confirm.' });
    }
    const result = await this.removal.remove(userId);
    await this.activity.record({ type: 'account.delete', email: user.email, detail: { by: 'self', businesses: result.businesses } });
    return result;
  }
}
