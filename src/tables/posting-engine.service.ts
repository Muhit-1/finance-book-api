import { Injectable } from '@nestjs/common';
import { assertDateOpen, assertNoLockedEntries, lockOf } from '../common/period-lock.js';
import { Session, type TableModel } from '../engine/session.js';
import { CategoryType, LineDirection, Prisma } from '../generated/prisma/client.js';
import { desiredEntry, type RuleConfig } from './posting-rule.js';
import { loadRowsInto, loadTableShapes } from './table-model.js';

type Db = Prisma.TransactionClient;

export interface SyncResult {
  posted: number;
  updated: number;
  removed: number;
}

// Keeps the Cash book in step with the posting rules of the tables. Runs inside the same database
// transaction as the change that caused it, so a row and its Cash book entry can never disagree.
@Injectable()
export class PostingEngine {
  /** the account the Cash book tab is bound to */
  private async ledgerAccountId(db: Db, businessId: string): Promise<string | null> {
    const ledger = await db.dataTable.findFirst({ where: { businessId, kind: 'LEDGER' } });
    const fromSettings = ledger && ledger.settings && typeof ledger.settings === 'object' ? (ledger.settings as Record<string, unknown>).accountId : null;
    if (typeof fromSettings === 'string') {
      const a = await db.account.findFirst({ where: { id: fromSettings, businessId }, select: { id: true } });
      if (a) return a.id;
    }
    const first = await db.account.findFirst({ where: { businessId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    return first?.id ?? null;
  }

  private async categoryFor(db: Db, businessId: string, ruleId: string, name: string, direction: 'IN' | 'OUT'): Promise<string> {
    const type = direction === 'IN' ? CategoryType.INCOME : CategoryType.EXPENSE;
    const systemKey = `RULE_${ruleId.slice(-22)}`;
    const found = await db.category.findFirst({ where: { businessId, systemKey, type } });
    if (found) {
      if (found.name !== name) await db.category.update({ where: { id: found.id }, data: { name } });
      return found.id;
    }
    const created = await db.category.create({ data: { businessId, name, type, systemKey, groupName: direction === 'IN' ? 'Income' : 'Posted from tables' } });
    return created.id;
  }

  /**
   * Makes the Cash book rows of one rule match its table: adds, updates and removes only what differs.
   * `rowIds` limits the work to those rows (a row was edited); without it every row is checked.
   */
  async syncRule(db: Db, ruleId: string, rowIds?: string[], shared?: { shapes: TableModel[] }): Promise<SyncResult> {
    const rule = await db.postingRule.findUnique({ where: { id: ruleId }, include: { table: true } });
    const result: SyncResult = { posted: 0, updated: 0, removed: 0 };
    if (!rule) return result;
    if (!rule.enabled || rule.table.deletedAt) {
      await assertNoLockedEntries(db, rule.businessId, { ruleId });
      const del = await db.transaction.deleteMany({ where: { ruleId } });
      result.removed = del.count;
      return result;
    }
    // entries dated before the lock date can be neither added, changed nor removed
    const lock = await lockOf(db, rule.businessId);
    const config = rule.config as unknown as RuleConfig;
    const shapes = shared?.shapes ?? (await loadTableShapes(db, rule.businessId));
    await loadRowsInto(db, rule.businessId, shapes, [rule.tableId]);
    const table = shapes.find((t) => t.id === rule.tableId) as TableModel;
    const session = new Session(shapes);
    const accountId = await this.ledgerAccountId(db, rule.businessId);
    if (!accountId) return result;

    const scope = rowIds ? table.rows.filter((r) => rowIds.includes(r.id)) : table.rows;
    const live = new Set(table.rows.map((r) => r.id));
    const existing = await db.transaction.findMany({
      where: { ruleId, ...(rowIds ? { rowId: { in: rowIds } } : {}) },
      include: { lines: true },
    });
    const byRow = new Map(existing.map((t) => [t.rowId as string, t]));

    // entries whose row is gone (deleted, or not in this scope any more) leave the Cash book
    const gone = existing.filter((t) => !live.has(t.rowId as string)).map((t) => t.id);
    if (gone.length) {
      for (const t of existing) if (gone.includes(t.id)) assertDateOpen(lock, t.date);
      await db.transaction.deleteMany({ where: { id: { in: gone } } });
      result.removed += gone.length;
    }

    const categoryName = config.category || `${rule.table.name} (auto)`;
    const catCache = new Map<'IN' | 'OUT', string>();
    for (const row of scope) {
      const have = byRow.get(row.id);
      const d = desiredEntry(session, table, row, config);
      if (!('entry' in d)) {
        if (have) {
          assertDateOpen(lock, have.date);
          await db.transaction.delete({ where: { id: have.id } });
          result.removed++;
        }
        continue;
      }
      const e = d.entry;
      let categoryId = catCache.get(e.direction);
      if (!categoryId) {
        categoryId = await this.categoryFor(db, rule.businessId, rule.id, categoryName, e.direction);
        catCache.set(e.direction, categoryId);
      }
      const direction = e.direction === 'IN' ? LineDirection.CREDIT : LineDirection.DEBIT;
      if (!have) {
        assertDateOpen(lock, e.date);
        await db.transaction.create({
          data: { businessId: rule.businessId, accountId, date: e.date, memo: e.memo, ruleId, rowId: row.id, lines: { create: { amount: e.amount, direction, categoryId } } },
        });
        result.posted++;
        continue;
      }
      const line = have.lines[0];
      const same =
        have.accountId === accountId && have.date.getTime() === e.date.getTime() && have.memo === e.memo && line && Number(line.amount) === e.amount && line.direction === direction && line.categoryId === categoryId;
      if (!same) {
        assertDateOpen(lock, have.date);
        assertDateOpen(lock, e.date);
        await db.transaction.update({
          where: { id: have.id },
          data: { accountId, date: e.date, memo: e.memo, lines: line ? { update: { where: { id: line.id }, data: { amount: e.amount, direction, categoryId } } } : { create: { amount: e.amount, direction, categoryId } } },
        });
        result.updated++;
      }
    }
    return result;
  }

  /** after rows of a table changed: its own rules, and the rules of tables that link to it */
  async syncTable(db: Db, businessId: string, tableId: string, rowIds?: string[]): Promise<SyncResult> {
    const total: SyncResult = { posted: 0, updated: 0, removed: 0 };
    const rules = await db.postingRule.findMany({ where: { businessId }, select: { id: true, tableId: true } });
    if (!rules.length) return total;
    const shapes = await loadTableShapes(db, businessId);
    const linkers = new Set(shapes.filter((t) => t.fields.some((f) => f.type === 'LINK' && f.config.targetTableId === tableId)).map((t) => t.id));
    const shared = { shapes };
    for (const r of rules) {
      const own = r.tableId === tableId;
      if (!own && !linkers.has(r.tableId)) continue;
      const res = await this.syncRule(db, r.id, own ? rowIds : undefined, shared);
      total.posted += res.posted;
      total.updated += res.updated;
      total.removed += res.removed;
    }
    return total;
  }
}
