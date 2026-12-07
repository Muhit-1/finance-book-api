import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { ClientService } from '../client/client.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessPermission, CategoryType, InvoiceStatus, LineDirection, Prisma } from '../generated/prisma/client.js';
import { addMoney } from '../common/money.js';
import { ensureSystemCategory } from '../common/system-category.js';
import { invoicePosts, readPostingConfig, type PostingConfig } from '../posting/posting-config.js';
import type { Business } from '../generated/prisma/client.js';
import { CreateInvoiceDto } from './dto/create-invoice.dto.js';
import { UpdateInvoiceDto } from './dto/update-invoice.dto.js';
import { InvoicePdfService } from './pdf/invoice-pdf.service.js';
import type { InvoiceHtmlItem } from './pdf/invoice-template.js';
import { InvoiceStorageService } from './pdf/invoice-storage.service.js';
import { canTransition, isDeletable, isEditable } from './invoice-status.js';

function assertDueDateNotBeforeIssueDate(issueDate: Date, dueDate: Date) {
  if (dueDate.getTime() < issueDate.getTime()) {
    throw new BadRequestException('The due date cannot be before the issue date');
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// Prisma's Decimal fields (subTotal/total/quantity/rate/amount) serialize to
// JSON as strings (decimal.js's toJSON() returns toString()), which is
// correct for arbitrary precision but silently breaks any client-side
// arithmetic across multiple invoices (e.g. summing `total` string-
// concatenates instead of adding). Every response leaving this service
// coerces them back to numbers so the API's JSON contract matches its
// documented `number` types.
function serializeTotals<T extends { subTotal: unknown; total: unknown }>(invoice: T) {
  return { ...invoice, subTotal: Number(invoice.subTotal), total: Number(invoice.total) };
}

function serializeItems<T extends { quantity: unknown; rate: unknown; amount: unknown }>(items: T[]) {
  return items.map((item) => ({ ...item, quantity: Number(item.quantity), rate: Number(item.rate), amount: Number(item.amount) }));
}

function toBusinessPdfData(business: Business) {
  return {
    name: business.name,
    logoUrl: business.logoUrl,
    address: business.address,
    contactEmail: business.contactEmail,
    website: business.website,
    currency: business.currency,
    bankAccountName: business.bankAccountName,
    bankAccountNumber: business.bankAccountNumber,
    bankRoutingNumber: business.bankRoutingNumber,
    bankSwiftCode: business.bankSwiftCode,
    bankBranch: business.bankBranch,
    defaultTerms: business.defaultTerms,
  };
}

@Injectable()
export class InvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly clientService: ClientService,
    private readonly pdfService: InvoicePdfService,
    private readonly storageService: InvoiceStorageService,
  ) {}

  private async nextInvoiceNumber(businessId: string): Promise<string> {
    // Highest existing numeric number + 1 — not a row count, which reuses a
    // number (and hits the unique constraint) as soon as any invoice is
    // deleted. Custom, non-numeric numbers are ignored for sequencing.
    const existing = await this.prisma.invoice.findMany({ where: { businessId }, select: { number: true } });
    const highest = existing.reduce((max, { number }) => (/^\d{1,9}$/.test(number) ? Math.max(max, Number(number)) : max), 1000);
    return String(highest + 1);
  }

  async previewNextNumber(userId: string, businessId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    return { number: await this.nextInvoiceNumber(businessId) };
  }

  private async findInvoiceInBusiness(businessId: string, id: string) {
    const invoice = await this.prisma.invoice.findUnique({ where: { id } });
    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }
    if (invoice.businessId !== businessId) {
      throw new ForbiddenException('This invoice does not belong to that business');
    }
    return invoice;
  }

  // Kept separate from findInvoiceInBusiness so the `items`/`client` include
  // shape is a literal at the call site — Prisma can only infer the payload
  // type (and let callers destructure .items/.client) when it sees that.
  private async findInvoiceWithItemsAndClient(businessId: string, id: string) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id },
      include: { items: true, client: true },
    });
    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }
    if (invoice.businessId !== businessId) {
      throw new ForbiddenException('This invoice does not belong to that business');
    }
    return invoice;
  }

  async create(userId: string, businessId: string, dto: CreateInvoiceDto) {
    const business = await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const client = await this.clientService.findOneForBusiness(userId, businessId, dto.clientId);
    assertDueDateNotBeforeIssueDate(new Date(dto.issueDate), new Date(dto.dueDate));

    const items = dto.items.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      rate: item.rate,
      amount: round2(item.quantity * item.rate),
    }));
    const subTotal = items.reduce((sum, item) => addMoney(sum, item.amount), 0);
    const total = subTotal;
    const number = dto.number ?? (await this.nextInvoiceNumber(businessId));

    let invoice;
    try {
      invoice = await this.prisma.invoice.create({
        data: {
          businessId,
          clientId: client.id,
          number,
          issueDate: new Date(dto.issueDate),
          terms: dto.terms,
          dueDate: new Date(dto.dueDate),
          subTotal,
          total,
          status: InvoiceStatus.DRAFT,
          items: {
            create: items.map((item, position) => ({ ...item, position })),
          },
        },
        include: { items: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('That invoice number is already in use');
      }
      throw error;
    }

    // PDF rendering/storage happens outside the DB write above (file I/O
    // can't join a Prisma transaction). If either step fails, delete the
    // just-created invoice rather than leaving a DRAFT row with no PDF
    // behind — the caller sees one clean error instead of a ghost invoice.
    try {
      const pdf = await this.pdfService.render({
        business: toBusinessPdfData(business),
        client: { name: client.name, address: client.address },
        invoice: {
          number: invoice.number,
          issueDate: invoice.issueDate,
          terms: invoice.terms,
          dueDate: invoice.dueDate,
          subTotal: Number(invoice.subTotal),
          total: Number(invoice.total),
        },
        items: items.map((item) => ({ ...item })),
      });

      const fileReference = await this.storageService.save(businessId, invoice.id, pdf);

      const saved = await this.prisma.invoice.update({
        where: { id: invoice.id },
        data: { fileReference },
        include: { items: true },
      });
      return { ...serializeTotals(saved), items: serializeItems(saved.items) };
    } catch (error) {
      await this.prisma.invoice.delete({ where: { id: invoice.id } }).catch(() => undefined);
      throw error;
    }
  }

  async findAllForBusiness(userId: string, businessId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const invoices = await this.prisma.invoice.findMany({
      where: { businessId },
      orderBy: { issueDate: 'desc' },
      include: { client: true },
    });
    return invoices.map((invoice) => serializeTotals(invoice));
  }

  async findOneForBusiness(userId: string, businessId: string, id: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const invoice = await this.findInvoiceWithItemsAndClient(businessId, id);
    return { ...serializeTotals(invoice), items: serializeItems(invoice.items) };
  }

  // Full content edit (client, dates, terms, number, items) — regenerates
  // the PDF in place. Status stays on the separate updateStatus() below.
  async update(userId: string, businessId: string, id: string, dto: UpdateInvoiceDto) {
    const business = await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const existing = await this.findInvoiceWithItemsAndClient(businessId, id);
    if (!isEditable(existing.status)) {
      throw new ConflictException(
        'Only draft invoices can be edited. Cancel this invoice and issue a new one instead.',
      );
    }

    const client = dto.clientId
      ? await this.clientService.findOneForBusiness(userId, businessId, dto.clientId)
      : existing.client;

    const itemInputs = dto.items ?? existing.items.map((item) => ({
      description: item.description,
      quantity: Number(item.quantity),
      rate: Number(item.rate),
    }));
    const items = itemInputs.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      rate: item.rate,
      amount: round2(item.quantity * item.rate),
    }));
    const subTotal = items.reduce((sum, item) => addMoney(sum, item.amount), 0);
    const total = subTotal;

    const number = dto.number ?? existing.number;
    const issueDate = dto.issueDate ? new Date(dto.issueDate) : existing.issueDate;
    const terms = dto.terms ?? existing.terms;
    const dueDate = dto.dueDate ? new Date(dto.dueDate) : existing.dueDate;
    assertDueDateNotBeforeIssueDate(issueDate, dueDate);

    // Order matters: render and stage the PDF BEFORE touching the database, so
    // a Chromium failure or timeout leaves both the invoice and its PDF exactly
    // as they were. Only once the database accepts the new content is the
    // staged file moved into place.
    const pdf = await this.pdfService.render({
      business: toBusinessPdfData(business),
      client: { name: client.name, address: client.address },
      invoice: { number, issueDate, terms, dueDate, subTotal, total },
      items: items.map((item): InvoiceHtmlItem => ({ ...item })),
    });
    const staged = await this.storageService.stage(businessId, id, pdf);

    let saved;
    try {
      saved = await this.writeContent(id, {
        clientId: client.id,
        number,
        issueDate,
        terms,
        dueDate,
        subTotal,
        total,
        items,
        fileReference: staged.finalPath,
      });
    } catch (error) {
      await this.storageService.discard(staged).catch(() => undefined);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('That invoice number is already in use');
      }
      throw error;
    }

    try {
      await this.storageService.commit(staged);
    } catch (error) {
      // The row now holds the new content but the old PDF is still in place —
      // put the old content back rather than leave them disagreeing.
      await this.writeContent(id, {
        clientId: existing.clientId,
        number: existing.number,
        issueDate: existing.issueDate,
        terms: existing.terms,
        dueDate: existing.dueDate,
        subTotal: Number(existing.subTotal),
        total: Number(existing.total),
        items: existing.items.map((item) => ({
          description: item.description,
          quantity: Number(item.quantity),
          rate: Number(item.rate),
          amount: Number(item.amount),
        })),
        fileReference: existing.fileReference,
      }).catch(() => undefined);
      await this.storageService.discard(staged).catch(() => undefined);
      throw error;
    }

    // The old file can sit at another path (the storage folder was moved): now that the row points at the new one, drop it.
    if (existing.fileReference && existing.fileReference !== staged.finalPath) {
      await this.storageService.remove(existing.fileReference).catch(() => undefined);
    }

    return { ...serializeTotals(saved), items: serializeItems(saved.items) };
  }

  // Replaces an invoice's items and header fields atomically.
  private writeContent(
    id: string,
    content: {
      clientId: string;
      number: string;
      issueDate: Date;
      terms: string;
      dueDate: Date;
      subTotal: number;
      total: number;
      items: Array<{ description: string; quantity: number; rate: number; amount: number }>;
      fileReference: string | null;
    },
  ) {
    const { items, ...fields } = content;
    return this.prisma.$transaction(async (tx) => {
      await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
      return tx.invoice.update({
        where: { id },
        data: { ...fields, items: { create: items.map((item, position) => ({ ...item, position })) } },
        include: { items: true, client: true },
      });
    });
  }

  // The Cash book entry of an invoice: it exists while the invoice's status is
  // one the business chose to post (PAID, once invoices are switched on), as
  // money in dated the day it was paid (the issue date for the other statuses).
  // Runs in the same database transaction as the status change.
  private async syncEntry(
    db: Prisma.TransactionClient,
    businessId: string,
    invoice: { id: string; number: string; status: InvoiceStatus; total: unknown; issueDate: Date; paidAt: Date | null },
    clientName: string,
    config: PostingConfig,
  ): Promise<string | null> {
    const existing = await db.transaction.findUnique({ where: { invoiceId: invoice.id }, include: { lines: true } });
    if (!invoicePosts(config, invoice.status)) {
      if (existing) await db.transaction.delete({ where: { id: existing.id } });
      return null;
    }
    const amount = Number(invoice.total);
    if (!(amount > 0)) throw new BadRequestException('An invoice that posts to the Cash book needs a total above 0');
    const categoryId = await ensureSystemCategory(db, businessId, {
      systemKey: 'INVOICES',
      name: 'Invoices (auto)',
      type: CategoryType.INCOME,
      groupName: 'Income',
    });
    const date = invoice.status === InvoiceStatus.PAID ? (invoice.paidAt ?? invoice.issueDate) : invoice.issueDate;
    const memo = `Invoice ${invoice.number} · ${clientName}`.slice(0, 1000);
    if (existing) {
      await db.transaction.update({
        where: { id: existing.id },
        data: { date, memo, counterparty: clientName, lines: { update: { where: { id: existing.lines[0].id }, data: { amount, categoryId } } } },
      });
      return existing.id;
    }
    const account = await db.account.findFirst({ where: { businessId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (!account) throw new ConflictException('Add a cash book first');
    const created = await db.transaction.create({
      data: {
        businessId,
        accountId: account.id,
        date,
        memo,
        counterparty: clientName,
        invoiceId: invoice.id,
        lines: { create: { amount, direction: LineDirection.CREDIT, categoryId } },
      },
    });
    return created.id;
  }

  async updateStatus(userId: string, businessId: string, id: string, status: InvoiceStatus) {
    const business = await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const invoice = await this.findInvoiceWithItemsAndClient(businessId, id);
    if (!canTransition(invoice.status, status)) {
      throw new ConflictException(`An invoice that is ${invoice.status.toLowerCase()} cannot be changed to ${status.toLowerCase()}`);
    }
    // Becoming PAID stamps the moment; leaving PAID (back to sent) clears it.
    const paidAt = status === InvoiceStatus.PAID ? (invoice.paidAt ?? new Date()) : null;
    const config = readPostingConfig(business.postingConfig);
    const updated = await this.prisma.$transaction(async (db) => {
      const row = await db.invoice.update({ where: { id }, data: { status, paidAt } });
      await this.syncEntry(db, businessId, row, invoice.client.name, config);
      return row;
    });
    return serializeTotals(updated);
  }

  // The posting settings changed: make every invoice's entry match them (inside
  // the caller's database transaction). Only invoices whose state differs are touched.
  async resyncEntries(db: Prisma.TransactionClient, businessId: string, config: PostingConfig) {
    const invoices = await db.invoice.findMany({
      where: { businessId },
      include: { client: { select: { name: true } }, transaction: { select: { id: true } } },
    });
    const toRemove = invoices.filter((invoice) => !invoicePosts(config, invoice.status) && invoice.transaction).map((invoice) => invoice.id);
    const toPost = invoices.filter((invoice) => invoicePosts(config, invoice.status) && !invoice.transaction);
    if (toRemove.length > 0) await db.transaction.deleteMany({ where: { invoiceId: { in: toRemove } } });
    for (const invoice of toPost) await this.syncEntry(db, businessId, invoice, invoice.client.name, config);
    return { posted: toPost.length, removed: toRemove.length };
  }

  async remove(userId: string, businessId: string, id: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const invoice = await this.findInvoiceInBusiness(businessId, id);
    if (!isDeletable(invoice.status)) {
      throw new ConflictException('Only draft or cancelled invoices can be deleted. Cancel this invoice first.');
    }
    if (invoice.fileReference) {
      await this.storageService.remove(invoice.fileReference);
    }
    // A draft or cancelled invoice never posts, but never leave an entry behind.
    await this.prisma.$transaction(async (db) => {
      await db.transaction.deleteMany({ where: { invoiceId: id } });
      await db.invoice.delete({ where: { id } });
    });
    return { id };
  }

  async getPdf(userId: string, businessId: string, id: string): Promise<{ buffer: Buffer; filename: string }> {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const invoice = await this.findInvoiceInBusiness(businessId, id);
    if (!invoice.fileReference) {
      throw new NotFoundException('This invoice has no generated PDF');
    }
    const buffer = await this.storageService.read(invoice.fileReference);
    return { buffer, filename: `invoice-${invoice.number}.pdf` };
  }
}
