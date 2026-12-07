import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { assertDateOpen, isLocked, lockMessage, lockOf } from '../common/period-lock.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessPermission, CategoryType, LineDirection, Prisma } from '../generated/prisma/client.js';
import { CreateTransactionDto } from './dto/create-transaction.dto.js';
import { UpdateTransactionDto } from './dto/update-transaction.dto.js';
import { ReceiptStorageService } from './receipt-storage.service.js';
import { matchesFileSignature } from '../common/file-signature.js';
import { addMoney, subMoney } from '../common/money.js';
import { assertPlausibleEntryDate } from '../common/entry-date.js';
import { CalcError, computeAmount } from '../common/calc.js';
import { isSafeId } from '../common/safe-id.js';
import { validateBulkRow, type RowError } from '../common/bulk-rows.js';
import { categoryResponse } from '../category/category.service.js';
import { BulkTransactionRowDto, type BulkCreateTransactionsDto } from './dto/bulk-transactions.dto.js';

const ALLOWED_RECEIPT_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const MAX_RECEIPT_BYTES = 15 * 1024 * 1024;

// Phase 1 stores one Line per Transaction (money-in/money-out), not a
// balanced debit/credit pair — see prisma/schema.prisma. INCOME entries are
// recorded as a CREDIT line, EXPENSE entries as a DEBIT line, so a running
// balance is just (sum of CREDIT lines) - (sum of DEBIT lines).
function directionForType(type: CategoryType): LineDirection {
  return type === CategoryType.INCOME ? LineDirection.CREDIT : LineDirection.DEBIT;
}

function typeForDirection(direction: LineDirection): CategoryType {
  return direction === LineDirection.CREDIT ? CategoryType.INCOME : CategoryType.EXPENSE;
}

// amountInputs is a Json column; anything that is not a plain list of numbers
// (it never should be) reads as "no inputs" rather than breaking the list.
function readInputs(value: unknown): number[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === 'number') ? (value as number[]) : null;
}

function toResponse(tx: {
  id: string;
  accountId: string;
  date: Date;
  memo: string | null;
  counterparty: string | null;
  receiptFileName: string | null;
  proofUrl?: string | null;
  invoiceId?: string | null;
  ruleId?: string | null;
  rowId?: string | null;
  rule?: { tableId: string; table: { name: string } } | null;
  amountType?: string | null;
  amountInputs?: unknown;
  createdAt: Date;
  lines: {
    amount: unknown;
    direction: LineDirection;
    categoryId: string | null;
    category: { id: string; name: string; systemKey?: string | null } | null;
  }[];
}) {
  const line = tx.lines[0];
  return {
    id: tx.id,
    accountId: tx.accountId,
    date: tx.date,
    memo: tx.memo,
    counterparty: tx.counterparty,
    receiptFileName: tx.receiptFileName,
    proofUrl: tx.proofUrl ?? null,
    // Set for an entry posted by an invoice (when the posting settings say so); it can only change through the invoice.
    invoiceId: tx.invoiceId ?? null,
    // Set for an entry posted by a table's Posts-to-Cash-book rule; it can only change through that row.
    ruleId: tx.ruleId ?? null,
    rowId: tx.rowId ?? null,
    source: tx.rule ? { tableId: tx.rule.tableId, tableName: tx.rule.table.name } : null,
    // null = an entry made before amount types existed = a fixed amount.
    amountType: tx.amountType ?? null,
    amountInputs: readInputs(tx.amountInputs),
    amount: line ? Number(line.amount) : 0,
    type: line ? typeForDirection(line.direction) : null,
    category: line?.category ? categoryResponse(line.category) : null,
    createdAt: tx.createdAt,
  };
}

// The server, not the client, decides the saved amount for every type but
// FIXED: it recomputes from the named boxes (common/calc.ts) so a tampered or
// stale preview can never be stored.
function calculate(amountType: string, amountInputs: unknown): number {
  try {
    return computeAmount(amountType, amountInputs);
  } catch (err) {
    if (err instanceof CalcError) throw new BadRequestException(err.message);
    throw err;
  }
}

// An entry posted by an invoice or by a table's rule is owned by its source: editing or deleting it
// here would leave the source and the books disagreeing, so the source has to be changed instead.
function assertNotLinkedEntry(tx: { invoiceId?: string | null; ruleId?: string | null }) {
  if (tx.ruleId) {
    throw new ConflictException('This entry comes from a table. Change the row there instead.');
  }
  if (tx.invoiceId) {
    throw new ConflictException('This entry comes from an invoice. Change the invoice instead.');
  }
}

function describeEntry(date: Date, memo: string | null | undefined, amount: number, type: CategoryType): string {
  const sign = type === CategoryType.INCOME ? '+' : '-';
  return `${date.toISOString().slice(0, 10)} · ${memo?.trim() ? memo.trim().slice(0, 60) : 'no description'} · ${sign}${amount.toFixed(2)}`;
}

@Injectable()
export class TransactionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly receiptStorage: ReceiptStorageService,
    private readonly audit: AuditService,
  ) {}

  private async findTransactionInBusiness(businessId: string, id: string) {
    const tx = await this.prisma.transaction.findUnique({ where: { id }, include: { lines: true } });
    if (!tx) {
      throw new NotFoundException('Transaction not found');
    }
    if (tx.businessId !== businessId) {
      throw new ForbiddenException('This transaction does not belong to that business');
    }
    return tx;
  }

  private async assertCategoryBelongsToBusiness(businessId: string, categoryId: string, type: CategoryType) {
    const category = await this.prisma.category.findUnique({ where: { id: categoryId } });
    if (!category || category.businessId !== businessId) {
      throw new BadRequestException('Category does not belong to this business');
    }
    if (category.type !== type) {
      throw new BadRequestException(
        `Category "${category.name}" is a ${category.type} category and can't be used on a ${type} transaction`,
      );
    }
  }

  private async assertAccountBelongsToBusiness(businessId: string, accountId: string) {
    const account = await this.prisma.account.findUnique({ where: { id: accountId } });
    if (!account || account.businessId !== businessId) {
      throw new BadRequestException('Account does not belong to this business');
    }
  }

  async create(userId: string, businessId: string, dto: CreateTransactionDto) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const date = assertPlausibleEntryDate(dto.date);
    await this.assertAccountBelongsToBusiness(businessId, dto.accountId);
    if (dto.categoryId) {
      await this.assertCategoryBelongsToBusiness(businessId, dto.categoryId, dto.type);
    }

    const calculated = dto.amountType && dto.amountType !== 'FIXED';
    if (!calculated && dto.amount === undefined) {
      throw new BadRequestException('amount must be a positive number');
    }
    const amount = calculated ? calculate(dto.amountType as string, dto.amountInputs) : (dto.amount as number);
    assertDateOpen(await lockOf(this.prisma, businessId), date);

    const tx = await this.prisma.transaction.create({
      data: {
        businessId,
        accountId: dto.accountId,
        date,
        memo: dto.memo,
        counterparty: dto.counterparty,
        proofUrl: dto.proofUrl,
        amountType: calculated ? dto.amountType : undefined,
        amountInputs: calculated ? dto.amountInputs : undefined,
        lines: {
          create: {
            amount,
            direction: directionForType(dto.type),
            categoryId: dto.categoryId,
          },
        },
      },
      include: { lines: { include: { category: true } } },
    });
    await this.audit.record(this.prisma, { businessId, userId, action: 'entry.create', summary: `Added a Cash book entry: ${describeEntry(date, dto.memo, amount, dto.type)}` });

    return toResponse(tx);
  }

  async findAllForBusiness(userId: string, businessId: string, accountId?: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    if (accountId) {
      await this.assertAccountBelongsToBusiness(businessId, accountId);
    }
    const transactions = await this.prisma.transaction.findMany({
      where: accountId ? { businessId, accountId } : { businessId },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      include: { lines: { include: { category: true } }, rule: { select: { tableId: true, table: { select: { name: true } } } } },
    });

    let runningBalance = 0;
    return transactions.map((tx) => {
      const entry = toResponse(tx);
      runningBalance =
        entry.type === CategoryType.INCOME ? addMoney(runningBalance, entry.amount) : subMoney(runningBalance, entry.amount);
      return { ...entry, runningBalance };
    });
  }

  // Newest first, a page at a time, for a phone. The running balance is still the one after that entry in date
  // order (worked out over all entries before cutting), and a search or filter never changes it.
  async findPage(
    userId: string,
    businessId: string,
    query: { accountId?: string; limit?: string; cursor?: string; q?: string; type?: string; categoryId?: string },
  ) {
    const all = await this.findAllForBusiness(userId, businessId, query.accountId);
    const needle = query.q?.trim().toLowerCase();
    const matches = all.filter((e) => {
      if (query.type && e.type !== query.type) return false;
      if (query.categoryId && e.category?.id !== query.categoryId) return false;
      if (!needle) return true;
      return [e.memo, e.counterparty, e.category?.name].some((v) => typeof v === 'string' && v.toLowerCase().includes(needle));
    });
    const newestFirst = matches.slice().reverse();
    const limit = Math.min(Math.max(Number(query.limit) || 30, 1), 100);
    const offset = Number(query.cursor) || 0;
    const items = newestFirst.slice(offset, offset + limit);
    const next = offset + limit;
    return { items, total: matches.length, nextCursor: next < newestFirst.length ? String(next) : null };
  }

  async findOneForBusiness(userId: string, businessId: string, id: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const tx = await this.prisma.transaction.findUnique({
      where: { id },
      include: { lines: { include: { category: true } } },
    });
    if (!tx) {
      throw new NotFoundException('Transaction not found');
    }
    if (tx.businessId !== businessId) {
      throw new ForbiddenException('This transaction does not belong to that business');
    }
    return toResponse(tx);
  }

  async update(userId: string, businessId: string, id: string, dto: UpdateTransactionDto) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const existing = await this.prisma.transaction.findUnique({
      where: { id },
      include: { lines: true },
    });
    if (!existing) {
      throw new NotFoundException('Transaction not found');
    }
    if (existing.businessId !== businessId) {
      throw new ForbiddenException('This transaction does not belong to that business');
    }
    assertNotLinkedEntry(existing);

    // An edit form re-sends the date untouched; only a changed date is vetted,
    // so entries saved before this rule existed stay editable.
    const dateChanged = dto.date !== undefined && new Date(dto.date).getTime() !== existing.date.getTime();
    const date = dto.date && dateChanged ? assertPlausibleEntryDate(dto.date) : undefined;
    const line = existing.lines[0];
    const nextType = dto.type ?? typeForDirection(line.direction);
    if (dto.categoryId) {
      await this.assertCategoryBelongsToBusiness(businessId, dto.categoryId, nextType);
    }
    // Flipping INCOME <-> EXPENSE without picking a new category would leave
    // the entry filed under a category of the opposite type; drop it instead.
    let categoryId: string | null | undefined = dto.categoryId;
    if (dto.type && dto.type !== typeForDirection(line.direction) && dto.categoryId === undefined) {
      categoryId = null;
    }
    if (dto.accountId) {
      await this.assertAccountBelongsToBusiness(businessId, dto.accountId);
    }
    const amountChange = this.resolveAmountChange(dto, existing.amountType);
    // neither the old nor the new date may be in the closed period
    const lock = await lockOf(this.prisma, businessId);
    assertDateOpen(lock, existing.date);
    assertDateOpen(lock, date);

    const tx = await this.prisma.transaction.update({
      where: { id },
      data: {
        accountId: dto.accountId,
        date,
        memo: dto.memo,
        counterparty: dto.counterparty,
        proofUrl: dto.proofUrl,
        amountType: amountChange.amountType,
        amountInputs: amountChange.amountInputs,
        lines: {
          update: {
            where: { id: line.id },
            data: {
              amount: amountChange.amount,
              direction: dto.type ? directionForType(dto.type) : undefined,
              categoryId,
            },
          },
        },
      },
      include: { lines: { include: { category: true } } },
    });
    const after = tx.lines[0];
    await this.audit.record(this.prisma, {
      businessId,
      userId,
      action: 'entry.update',
      summary: `Changed a Cash book entry: ${describeEntry(tx.date, tx.memo, after ? Number(after.amount) : 0, after ? typeForDirection(after.direction) : CategoryType.EXPENSE)}`,
      detail: { before: describeEntry(existing.date, existing.memo, Number(line.amount), typeForDirection(line.direction)) },
    });

    return toResponse(tx);
  }

  // What an edit does to the amount columns. Rules:
  //  - a calculated type (with its boxes) -> the server recomputes and saves that;
  //  - FIXED -> back to a plain amount: type and boxes are cleared;
  //  - only `amount` sent for an entry that was calculated -> it is now a
  //    typed-in number, so the stale boxes are cleared too (they would no
  //    longer reproduce the amount);
  //  - nothing about the amount sent -> left exactly as is.
  private resolveAmountChange(
    dto: UpdateTransactionDto,
    existingType: string | null,
  ): { amount?: number; amountType?: string | null; amountInputs?: number[] | typeof Prisma.DbNull } {
    const requested = dto.amountType;
    if (requested && requested !== 'FIXED') {
      return { amount: calculate(requested, dto.amountInputs), amountType: requested, amountInputs: dto.amountInputs };
    }
    if (requested === 'FIXED') {
      return { amount: dto.amount, amountType: null, amountInputs: Prisma.DbNull };
    }
    if (dto.amountInputs !== undefined) {
      if (!existingType || existingType === 'FIXED') {
        throw new BadRequestException('Choose an amount type for those numbers');
      }
      return { amount: calculate(existingType, dto.amountInputs), amountInputs: dto.amountInputs };
    }
    if (dto.amount !== undefined && existingType) {
      return { amount: dto.amount, amountType: null, amountInputs: Prisma.DbNull };
    }
    return { amount: dto.amount };
  }

  async remove(userId: string, businessId: string, id: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const tx = await this.findTransactionInBusiness(businessId, id);
    assertNotLinkedEntry(tx);
    assertDateOpen(await lockOf(this.prisma, businessId), tx.date);
    const gone = tx.lines[0];
    if (tx.receiptFileReference) {
      await this.receiptStorage.remove(tx.receiptFileReference);
    }
    await this.prisma.transaction.delete({ where: { id } });
    await this.audit.record(this.prisma, { businessId, userId, action: 'entry.delete', summary: `Deleted a Cash book entry: ${describeEntry(tx.date, tx.memo, gone ? Number(gone.amount) : 0, gone ? typeForDirection(gone.direction) : CategoryType.EXPENSE)}` });
    return { id };
  }

  // Attaches the invoice/receipt file the user uploaded when creating this
  // entry via "Upload invoice" — a separate step from create() so the main
  // create-transaction endpoint stays plain JSON; the file only needs to
  // exist once the entry itself is confirmed and saved.
  async attachReceipt(
    userId: string,
    businessId: string,
    id: string,
    file: { mimetype: string; size: number; originalname: string; buffer: Buffer } | undefined,
  ) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const tx = await this.findTransactionInBusiness(businessId, id);
    assertNotLinkedEntry(tx);

    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    if (!ALLOWED_RECEIPT_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException('Please upload a PDF, JPG, PNG, or WEBP of the invoice');
    }
    if (file.size > MAX_RECEIPT_BYTES) {
      throw new BadRequestException('That file is too large');
    }
    if (!matchesFileSignature(file.buffer, file.mimetype)) {
      throw new BadRequestException("That file's contents don't match a PDF, JPG, PNG, or WEBP");
    }

    // Save the new file first, and only drop the old one once the entry points at the new one: a failed upload
    // (a full disk, say) must never cost the receipt that was already there.
    const fileReference = await this.receiptStorage.save(businessId, id, file.mimetype, file.buffer);

    const updated = await this.prisma.transaction.update({
      where: { id },
      data: {
        receiptFileReference: fileReference,
        receiptFileName: file.originalname.slice(0, 150),
        receiptMimeType: file.mimetype,
      },
      include: { lines: { include: { category: true } } },
    });
    // On the server disk the new file has the old file's path (same entry, same type), so only drop a different one.
    if (tx.receiptFileReference && tx.receiptFileReference !== fileReference) {
      await this.receiptStorage.remove(tx.receiptFileReference).catch(() => undefined);
    }
    return toResponse(updated);
  }

  async getReceipt(userId: string, businessId: string, id: string): Promise<{ buffer: Buffer; filename: string; mimeType: string }> {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const tx = await this.findTransactionInBusiness(businessId, id);
    if (!tx.receiptFileReference || !tx.receiptFileName || !tx.receiptMimeType) {
      throw new NotFoundException('This entry has no uploaded invoice');
    }
    const buffer = await this.receiptStorage.read(tx.receiptFileReference);
    return { buffer, filename: tx.receiptFileName, mimeType: tx.receiptMimeType };
  }

  // Adds many entries at once (paste from Excel, file import). All or nothing:
  // every row is checked first and, when any row has a problem, nothing is
  // created and each problem comes back with its row number. The amount of a
  // calculated row is recomputed here, like for a single entry.
  async bulkCreate(userId: string, businessId: string, accountId: string, dto: BulkCreateTransactionsDto) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    await this.assertAccountBelongsToBusiness(businessId, accountId);

    const categories = await this.prisma.category.findMany({
      where: { businessId },
      select: { id: true, name: true, type: true },
    });
    const categoryById = new Map(categories.map((category) => [category.id, category]));

    interface Prepared {
      date: Date;
      memo?: string;
      counterparty?: string;
      proofUrl?: string | null;
      amount: number;
      type: CategoryType;
      categoryId?: string;
      amountType?: string;
      amountInputs?: number[];
    }
    const errors: RowError[] = [];
    const prepared: Prepared[] = [];
    const lock = await lockOf(this.prisma, businessId);

    for (const [index, raw] of dto.rows.entries()) {
      const checked = await validateBulkRow(BulkTransactionRowDto, raw, index);
      if ('errors' in checked) {
        errors.push(...checked.errors);
        continue;
      }
      const row = checked.row;
      const before = errors.length;

      let date: Date | undefined;
      try {
        date = assertPlausibleEntryDate(row.date);
      } catch (err) {
        errors.push({ index, field: 'date', message: err instanceof Error ? err.message : 'is not valid' });
      }
      if (lock && date && isLocked(lock, date)) errors.push({ index, field: 'date', message: lockMessage(lock) });

      if (row.categoryId) {
        const category = categoryById.get(row.categoryId);
        if (!category) {
          errors.push({ index, field: 'categoryId', message: 'Category does not belong to this business' });
        } else if (category.type !== row.type) {
          errors.push({
            index,
            field: 'categoryId',
            message: `Category "${category.name}" is a ${category.type} category and can't be used on a ${row.type} entry`,
          });
        }
      }

      const calculated = Boolean(row.amountType && row.amountType !== 'FIXED');
      let amount = row.amount;
      if (calculated) {
        try {
          amount = computeAmount(row.amountType as string, row.amountInputs);
        } catch (err) {
          if (!(err instanceof CalcError)) throw err;
          errors.push({ index, field: 'amount', message: err.message });
        }
      } else if (amount === undefined) {
        errors.push({ index, field: 'amount', message: 'amount must be a positive number' });
      }

      if (errors.length === before && date && amount !== undefined) {
        prepared.push({
          date,
          memo: row.memo,
          counterparty: row.counterparty,
          proofUrl: row.proofUrl,
          amount,
          type: row.type,
          categoryId: row.categoryId,
          amountType: calculated ? row.amountType : undefined,
          amountInputs: calculated ? row.amountInputs : undefined,
        });
      }
    }

    if (errors.length > 0) {
      const badRows = new Set(errors.map((error) => error.index)).size;
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: `${badRows} of ${dto.rows.length} rows have a problem. Nothing was added.`,
        errors,
      });
    }

    const importBatchId = dto.importBatchId ?? randomUUID();
    // createdAt is the tie-break after the date, so each row gets its own
    // millisecond: the entries keep the order they were pasted in.
    const base = Date.now();
    const rows = prepared.map((row, i) => ({ id: randomUUID(), createdAt: new Date(base + i), ...row }));
    let totalIn = 0;
    let totalOut = 0;
    for (const row of rows) {
      if (row.type === CategoryType.INCOME) totalIn = addMoney(totalIn, row.amount);
      else totalOut = addMoney(totalOut, row.amount);
    }

    await this.prisma.$transaction(
      async (db) => {
        await db.transaction.createMany({
          data: rows.map((row) => ({
            id: row.id,
            businessId,
            accountId,
            date: row.date,
            memo: row.memo,
            counterparty: row.counterparty,
            proofUrl: row.proofUrl,
            amountType: row.amountType,
            amountInputs: row.amountInputs,
            importBatchId,
            createdAt: row.createdAt,
          })),
        });
        await db.line.createMany({
          data: rows.map((row) => ({
            transactionId: row.id,
            amount: row.amount,
            direction: directionForType(row.type),
            categoryId: row.categoryId,
          })),
        });
      },
      // 1000 rows is two statements, but give a slow remote database room anyway.
      { timeout: 60_000, maxWait: 10_000 },
    );

    await this.audit.record(this.prisma, { businessId, userId, action: 'entry.bulk', summary: `Added ${rows.length} Cash book ${rows.length === 1 ? 'entry' : 'entries'} by paste or import`, detail: { importBatchId, count: rows.length, totalIn, totalOut } });
    return { importBatchId, created: rows.length, totalIn, totalOut };
  }

  // "Undo" for a paste or import: removes the entries of one batch. Entries
  // owned by an invoice or a table are never touched, even if one somehow carried the id.
  async removeBatch(userId: string, businessId: string, accountId: string, importBatchId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    await this.assertAccountBelongsToBusiness(businessId, accountId);
    if (!isSafeId(importBatchId)) {
      throw new BadRequestException('That import id is not valid');
    }
    const batch = await this.prisma.transaction.findMany({
      where: { businessId, accountId, importBatchId, invoiceId: null, ruleId: null },
      select: { id: true, date: true, receiptFileReference: true },
    });
    const lockDate = await lockOf(this.prisma, businessId);
    for (const tx of batch) assertDateOpen(lockDate, tx.date);
    for (const tx of batch) {
      if (tx.receiptFileReference) await this.receiptStorage.remove(tx.receiptFileReference);
    }
    if (batch.length > 0) {
      await this.prisma.transaction.deleteMany({ where: { id: { in: batch.map((tx) => tx.id) } } });
      await this.audit.record(this.prisma, { businessId, userId, action: 'entry.undo', summary: `Undid an import: removed ${batch.length} Cash book ${batch.length === 1 ? 'entry' : 'entries'}`, detail: { importBatchId, count: batch.length } });
    }
    return { deleted: batch.length };
  }

  async getBalance(userId: string, businessId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    const lines = await this.prisma.line.findMany({
      where: { transaction: { businessId } },
    });

    const totals = lines.reduce(
      (acc, l) => {
        const amount = Number(l.amount);
        if (l.direction === LineDirection.CREDIT) {
          acc.totalIncome = addMoney(acc.totalIncome, amount);
        } else {
          acc.totalExpense = addMoney(acc.totalExpense, amount);
        }
        return acc;
      },
      { totalIncome: 0, totalExpense: 0 },
    );

    return {
      totalIncome: totals.totalIncome,
      totalExpense: totals.totalExpense,
      balance: subMoney(totals.totalIncome, totals.totalExpense),
    };
  }
}
