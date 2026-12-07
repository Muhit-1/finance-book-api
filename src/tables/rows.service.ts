import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { diffValues, summarizeChanges, type Change } from '../audit/describe.js';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { assertNoLockedEntries } from '../common/period-lock.js';
import type { RowError } from '../common/bulk-rows.js';
import type { Scalar } from '../engine/formula.js';
import { Session, type FieldModel, type RowModel, type TableModel } from '../engine/session.js';
import { AccessPermission, DataTableKind, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MAX_ROWS_PER_TABLE } from './field-config.js';
import { PostingEngine } from './posting-engine.service.js';
import { planInsert, sortKey, sortRows } from './row-order.js';
import { loadRowsInto, loadTableShapes } from './table-model.js';
import { guard, TablesService, type ViewConfig } from './tables.service.js';
import { normalizeValue, ValueError, type FieldSpec } from './validate-values.js';
import { compareCells, matches, type ViewFilter } from './view-filter.js';

type Db = Prisma.TransactionClient;
export const MAX_BULK_ROWS = 1000;
export const MAX_PAGE = 2000;
const DERIVED_FOR_CELLS = new Set(['AUTO', 'FORMULA', 'LOOKUP', 'ROLLUP', 'LINK']);

export interface ListQuery {
  limit?: number | string;
  offset?: number | string;
  sort?: string;
  dir?: string;
  q?: string;
  viewId?: string;
  filters?: string; // JSON array of { fieldId, op, value }
}

interface Prepared {
  plain: Record<string, unknown>;
  links: Map<string, string[]>;
}

@Injectable()
export class RowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly tables: TablesService,
    private readonly posting: PostingEngine,
    private readonly audit: AuditService,
  ) {}

  /* ------------------------------------------------------------ reading */

  async list(userId: string, businessId: string, tableId: string, query: ListQuery, viewerId = userId) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    return this.prisma.$transaction(async (db) => {
      const t = await this.tables.findTable(db, businessId, tableId);
      if (t.kind !== DataTableKind.TABLE) throw new BadRequestException('Rows of the Cash book and Invoices come from their own screens.');
      const shapes = await loadTableShapes(db, businessId);
      await loadRowsInto(db, businessId, shapes, [tableId]);
      const model = shapes.find((x) => x.id === tableId) as TableModel;
      const session = new Session(shapes);

      let filters: ViewFilter[] = [];
      let sort: ViewConfig['sort'] = null;
      if (query.viewId) {
        const v = await db.tableView.findUnique({ where: { id: query.viewId } });
        if (v && v.tableId === tableId && (v.userId === null || v.userId === viewerId)) {
          const c = v.config as unknown as ViewConfig;
          filters = (c.filters ?? []) as ViewFilter[];
          sort = c.sort ?? null;
        }
      }
      if (query.filters) {
        try {
          const extra = JSON.parse(query.filters) as unknown;
          if (Array.isArray(extra)) filters = filters.concat(this.tables.checkViewConfig({ filters: extra }, model).filters as ViewFilter[]);
        } catch (e) {
          if (e instanceof ValueError) throw new BadRequestException(e.message);
          throw new BadRequestException('The filters could not be read.');
        }
      }
      if (query.sort) {
        if (!model.fields.some((f) => f.id === query.sort)) throw new BadRequestException('Sort by one of this table’s columns.');
        sort = { fieldId: query.sort, dir: query.dir === 'desc' ? 'desc' : 'asc' };
      }
      const q = (query.q ?? '').trim().toLowerCase();

      let rows: RowModel[] = model.rows;
      const need = filters.length > 0 || q !== '';
      if (need) {
        const fieldById = new Map(model.fields.map((f) => [f.id, f]));
        rows = rows.filter((r) => {
          for (const f of filters) {
            const field = fieldById.get(f.fieldId);
            if (!field) continue;
            if (!matches(session.cell(model, r, field).value, f)) return false;
          }
          if (q) {
            const hit = model.fields.some((field) => {
              const v = session.cell(model, r, field).value;
              return v !== null && String(v).toLowerCase().includes(q);
            });
            if (!hit) return false;
          }
          return true;
        });
      }
      if (sort) {
        const field = model.fields.find((f) => f.id === sort!.fieldId) as FieldModel;
        const dir = sort.dir === 'desc' ? -1 : 1;
        rows = [...rows].sort((a, b) => dir * compareCells(session.cell(model, a, field).value, session.cell(model, b, field).value) || a.number - b.number);
      }
      const total = rows.length;
      const limit = Math.min(Math.max(Math.floor(Number(query.limit) || 500), 1), MAX_PAGE);
      const offset = Math.max(Math.floor(Number(query.offset) || 0), 0);
      const page = rows.slice(offset, offset + limit);
      const versions = page.length ? await db.dataRow.findMany({ where: { id: { in: page.map((r) => r.id) } }, select: { id: true, version: true } }) : [];
      const vOf = new Map(versions.map((v) => [v.id, v.version]));
      return { total, offset, rows: page.map((r) => this.present(session, model, r, vOf.get(r.id) ?? 1)) };
    });
  }

  private present(session: Session, table: TableModel, row: RowModel, version: number) {
    const cells: Record<string, { v: Scalar; e?: string; ids?: string[] }> = {};
    for (const f of table.fields) {
      if (!DERIVED_FOR_CELLS.has(f.type)) continue;
      const c = session.cell(table, row, f);
      cells[f.id] = c.error ? { v: null, e: c.error, ...(c.ids ? { ids: c.ids } : {}) } : { v: c.value, ...(c.ids ? { ids: c.ids } : {}) };
    }
    return { id: row.id, number: row.number, version, values: row.values, cells };
  }

  /* ------------------------------------------------------------ writing */

  private async tableForWrite(db: Db, businessId: string, tableId: string) {
    const t = await this.tables.findTable(db, businessId, tableId);
    if (t.kind !== DataTableKind.TABLE) throw new ValueError('Add rows to your own tables. The Cash book and Invoices have their own screens.');
    const shapes = await loadTableShapes(db, businessId);
    return { table: shapes.find((x) => x.id === tableId) as TableModel, record: t };
  }

  /** checks every value against its column; link targets must be live rows of the linked table */
  private async prepare(db: Db, businessId: string, table: TableModel, values: unknown, errors?: { index: number; list: RowError[] }): Promise<Prepared | null> {
    const plain: Record<string, unknown> = {};
    const links = new Map<string, string[]>();
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      if (errors) {
        errors.list.push({ index: errors.index, field: 'row', message: 'must be an object' });
        return null;
      }
      throw new ValueError('A row is an object of column values.');
    }
    let ok = true;
    for (const [fieldId, raw] of Object.entries(values as Record<string, unknown>)) {
      const field = table.fields.find((f) => f.id === fieldId);
      try {
        if (!field) throw new ValueError('There is no such column in this table.');
        const spec: FieldSpec = { id: field.id, name: field.name, type: field.type, config: field.config };
        const n = normalizeValue(spec, raw);
        if (n.kind === 'link') {
          if (n.ids.length) {
            const target = String(field.config.targetTableId ?? '');
            const found = await db.dataRow.count({ where: { id: { in: n.ids }, tableId: target, businessId, deletedAt: null } });
            if (found !== n.ids.length) throw new ValueError(`“${field.name}” points at a row that does not exist.`);
          }
          links.set(field.id, n.ids);
        } else if (n.value === null) plain[field.id] = null;
        else plain[field.id] = n.value;
      } catch (e) {
        if (!(e instanceof ValueError)) throw e;
        if (!errors) throw e;
        errors.list.push({ index: errors.index, field: field?.name ?? fieldId, message: e.message });
        ok = false;
      }
    }
    return ok ? { plain, links } : null;
  }

  private async nextNumbers(db: Db, tableId: string, count: number): Promise<number> {
    const t = await db.dataTable.update({ where: { id: tableId }, data: { nextNumber: { increment: count } }, select: { nextNumber: true } });
    return t.nextNumber - count;
  }

  private async assertRoom(db: Db, tableId: string, adding: number) {
    const n = await db.dataRow.count({ where: { tableId, deletedAt: null } });
    if (n + adding > MAX_ROWS_PER_TABLE) throw new ValueError(`A table can hold up to ${MAX_ROWS_PER_TABLE.toLocaleString('en-US')} rows.`);
  }

  // `beforeRowId` / `afterRowId` put the new row next to an existing one (insert above / below); without them it goes at the bottom.
  async create(userId: string, businessId: string, tableId: string, dto: { values?: unknown; beforeRowId?: string; afterRowId?: string }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const { table } = await this.tableForWrite(db, businessId, tableId);
        const prepared = (await this.prepare(db, businessId, table, dto.values ?? {})) as Prepared;
        await this.assertRoom(db, tableId, 1);
        const position = await this.positionNextTo(db, tableId, dto.beforeRowId, dto.afterRowId);
        const number = await this.nextNumbers(db, tableId, 1);
        const row = await db.dataRow.create({ data: { tableId, businessId, number, position, values: this.cleanPlain(prepared.plain) as Prisma.InputJsonValue } });
        for (const [fieldId, ids] of prepared.links) if (ids.length) await db.rowLink.createMany({ data: ids.map((toRowId) => ({ fieldId, fromRowId: row.id, toRowId })) });
        await this.afterWrite(db, businessId, tableId, [row.id]);
        await this.audit.record(db, { businessId, userId, tableId, rowId: row.id, action: 'row.create', summary: `Added row ${row.number}`, detail: { number: row.number } });
        return this.read(db, businessId, tableId, row.id);
      }),
    );
  }

  /** The position for a row inserted above `beforeRowId` or below `afterRowId` (null = at the bottom). */
  private async positionNextTo(db: Db, tableId: string, beforeRowId?: string, afterRowId?: string): Promise<number | null> {
    const anchorId = beforeRowId ?? afterRowId;
    if (!anchorId) return null;
    const live = sortRows(await db.dataRow.findMany({ where: { tableId, deletedAt: null }, select: { id: true, number: true, position: true } }));
    const at = live.findIndex((r) => r.id === anchorId);
    if (at < 0) throw new ValueError('That row is not in this table.');
    const plan = planInsert(live.map(sortKey), beforeRowId ? at : at + 1);
    if (plan.renumberTo) for (let i = 0; i < live.length; i++) await db.dataRow.update({ where: { id: live[i].id }, data: { position: plan.renumberTo[i] } });
    return plan.position;
  }

  async bulkCreate(userId: string, businessId: string, tableId: string, dto: { importBatchId?: string; rows: unknown[] }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          const { table } = await this.tableForWrite(db, businessId, tableId);
          if (!Array.isArray(dto.rows) || dto.rows.length === 0 || dto.rows.length > MAX_BULK_ROWS) throw new ValueError(`Send between 1 and ${MAX_BULK_ROWS} rows at a time.`);
          if (dto.importBatchId !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(dto.importBatchId)) throw new ValueError('importBatchId may only contain letters, digits, - and _ (up to 64).');
          const importBatchId = dto.importBatchId ?? randomUUID();
          const list: RowError[] = [];
          const prepared: Prepared[] = [];
          for (let i = 0; i < dto.rows.length; i++) {
            const p = await this.prepare(db, businessId, table, dto.rows[i], { index: i, list });
            if (p) prepared.push(p);
          }
          if (list.length > 0) {
            const bad = new Set(list.map((e) => e.index)).size;
            throw new BadRequestException({ statusCode: 400, error: 'Bad Request', message: `${bad} of ${dto.rows.length} rows have a problem. Nothing was added.`, errors: list });
          }
          await this.assertRoom(db, tableId, prepared.length);
          const start = await this.nextNumbers(db, tableId, prepared.length);
          const base = Date.now();
          const ids = prepared.map(() => randomUUID());
          await db.dataRow.createMany({
            data: prepared.map((p, i) => ({ id: ids[i], tableId, businessId, number: start + i, values: this.cleanPlain(p.plain) as Prisma.InputJsonValue, importBatchId, createdAt: new Date(base + i) })),
          });
          const linkData: { fieldId: string; fromRowId: string; toRowId: string }[] = [];
          prepared.forEach((p, i) => p.links.forEach((toIds, fieldId) => toIds.forEach((toRowId) => linkData.push({ fieldId, fromRowId: ids[i], toRowId }))));
          if (linkData.length) await db.rowLink.createMany({ data: linkData });
          await this.afterWrite(db, businessId, tableId, ids);
          await this.audit.record(db, { businessId, userId, tableId, action: 'row.bulk', summary: `Added ${ids.length} ${ids.length === 1 ? 'row' : 'rows'} by paste or import`, detail: { importBatchId, count: ids.length } });
          return { importBatchId, created: ids.length };
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }

  /** Changes the typed values of many rows at once (fill down, paste over a selection). All or nothing. */
  async bulkUpdate(userId: string, businessId: string, tableId: string, dto: { rows: unknown[] }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          const { table } = await this.tableForWrite(db, businessId, tableId);
          if (!Array.isArray(dto.rows) || dto.rows.length === 0 || dto.rows.length > MAX_BULK_ROWS) throw new ValueError(`Send between 1 and ${MAX_BULK_ROWS} rows at a time.`);
          const list: RowError[] = [];
          const items: { index: number; id: string; version?: number; prepared: Prepared }[] = [];
          const seen = new Set<string>();
          for (let i = 0; i < dto.rows.length; i++) {
            const raw = dto.rows[i] as { id?: unknown; values?: unknown; version?: unknown } | null;
            if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || raw.id === '' || raw.id.length > 64) {
              list.push({ index: i, field: 'id', message: 'every row needs the id of the row to change' });
              continue;
            }
            if (seen.has(raw.id)) {
              list.push({ index: i, field: 'id', message: 'this row is listed twice' });
              continue;
            }
            seen.add(raw.id);
            const p = await this.prepare(db, businessId, table, raw.values ?? {}, { index: i, list });
            if (p) items.push({ index: i, id: raw.id, version: typeof raw.version === 'number' ? raw.version : undefined, prepared: p });
          }
          const existing = await db.dataRow.findMany({ where: { id: { in: items.map((x) => x.id) }, tableId, businessId, deletedAt: null } });
          const byId = new Map(existing.map((r) => [r.id, r]));
          for (const it of items) if (!byId.has(it.id)) list.push({ index: it.index, field: 'id', message: 'this row does not exist (any more)' });
          if (list.length > 0) {
            const bad = new Set(list.map((e) => e.index)).size;
            throw new BadRequestException({ statusCode: 400, error: 'Bad Request', message: `${bad} of ${dto.rows.length} rows have a problem. Nothing was changed.`, errors: list });
          }
          for (const it of items) {
            const row = byId.get(it.id)!;
            if (it.version !== undefined && it.version !== row.version) throw new ConflictException(`Someone changed row ${row.number}. Reload to see their changes.`);
          }
          for (const it of items) {
            const row = byId.get(it.id)!;
            const merged = { ...(row.values as Record<string, unknown> | null), ...it.prepared.plain };
            await db.dataRow.update({ where: { id: row.id }, data: { values: this.cleanPlain(merged) as Prisma.InputJsonValue, version: { increment: 1 } } });
            for (const [fieldId, ids] of it.prepared.links) {
              await db.rowLink.deleteMany({ where: { fieldId, fromRowId: row.id } });
              if (ids.length) await db.rowLink.createMany({ data: ids.map((toRowId) => ({ fieldId, fromRowId: row.id, toRowId })) });
            }
          }
          const ids = items.map((x) => x.id);
          await this.afterWrite(db, businessId, tableId, ids);
          await this.audit.record(db, { businessId, userId, tableId, action: 'row.bulk-update', summary: `Changed ${ids.length} ${ids.length === 1 ? 'row' : 'rows'} at once`, detail: { count: ids.length } });
          return { updated: ids.length };
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }

  /** Deletes the selected rows (to the Trash for 30 days, like one by one). Rows that are already gone are skipped. */
  async bulkDelete(userId: string, businessId: string, tableId: string, dto: { ids: unknown[] }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          await this.tableForWrite(db, businessId, tableId);
          if (!Array.isArray(dto.ids) || dto.ids.length === 0 || dto.ids.length > MAX_BULK_ROWS) throw new ValueError(`Send between 1 and ${MAX_BULK_ROWS} rows at a time.`);
          if (!dto.ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64)) throw new ValueError('Rows are given by their id.');
          const rows = await db.dataRow.findMany({ where: { id: { in: dto.ids as string[] }, tableId, businessId, deletedAt: null }, select: { id: true, number: true } });
          if (rows.length === 0) return { deleted: 0 };
          const ids = rows.map((r) => r.id);
          await assertNoLockedEntries(db, businessId, { rowId: { in: ids } });
          await db.transaction.deleteMany({ where: { rowId: { in: ids } } });
          await db.dataRow.updateMany({ where: { id: { in: ids } }, data: { deletedAt: new Date(), version: { increment: 1 } } });
          await this.afterWrite(db, businessId, tableId, ids);
          await this.audit.record(db, {
            businessId,
            userId,
            tableId,
            action: 'row.bulk-delete',
            summary: `Deleted ${ids.length} ${ids.length === 1 ? 'row' : 'rows'} (in Trash for 30 days)`,
            detail: { count: ids.length, numbers: rows.slice(0, 50).map((r) => r.number) },
          });
          return { deleted: ids.length };
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }

  async removeBatch(userId: string, businessId: string, tableId: string, importBatchId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.tables.findTable(db, businessId, tableId);
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(importBatchId)) throw new ValueError('That import id is not valid.');
        const ids = (await db.dataRow.findMany({ where: { tableId, businessId, importBatchId }, select: { id: true } })).map((r) => r.id);
        if (ids.length) await assertNoLockedEntries(db, businessId, { rowId: { in: ids } });
        const del = await db.dataRow.deleteMany({ where: { tableId, businessId, importBatchId } });
        if (del.count > 0) await this.audit.record(db, { businessId, userId, tableId, action: 'row.undo', summary: `Undid an import: removed ${del.count} ${del.count === 1 ? 'row' : 'rows'}`, detail: { importBatchId, count: del.count } });
        return { deleted: del.count };
      }),
    );
  }

  async update(userId: string, businessId: string, tableId: string, rowId: string, dto: { values?: unknown; version?: number }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const { table } = await this.tableForWrite(db, businessId, tableId);
        const row = await db.dataRow.findUnique({ where: { id: rowId } });
        if (!row || row.deletedAt || row.tableId !== tableId) throw new NotFoundException('Row not found');
        if (dto.version !== undefined && dto.version !== row.version) throw new ConflictException('Someone changed this row. Reload to see their changes.');
        const prepared = (await this.prepare(db, businessId, table, dto.values ?? {})) as Prepared;
        const before = (row.values as Record<string, unknown> | null) ?? {};
        const merged: Record<string, unknown> = { ...before, ...prepared.plain };
        await db.dataRow.update({ where: { id: rowId }, data: { values: this.cleanPlain(merged) as Prisma.InputJsonValue, version: { increment: 1 } } });
        const names = new Map(table.fields.map((f) => [f.id, f.name]));
        const changes: Change[] = diffValues(names, before, this.cleanPlain(merged));
        for (const [fieldId, ids] of prepared.links) {
          const old = await db.rowLink.findMany({ where: { fieldId, fromRowId: rowId }, select: { toRowId: true } });
          const same = old.length === ids.length && old.every((o) => ids.includes(o.toRowId));
          if (same) continue;
          changes.push({ field: names.get(fieldId) ?? 'A column', from: `${old.length} linked`, to: `${ids.length} linked` });
          await db.rowLink.deleteMany({ where: { fieldId, fromRowId: rowId } });
          if (ids.length) await db.rowLink.createMany({ data: ids.map((toRowId) => ({ fieldId, fromRowId: rowId, toRowId })) });
        }
        await this.afterWrite(db, businessId, tableId, [rowId]);
        if (changes.length > 0) await this.audit.record(db, { businessId, userId, tableId, rowId, action: 'row.update', summary: `Row ${row.number}: ${summarizeChanges(changes)}`, detail: { number: row.number, changes } });
        return this.read(db, businessId, tableId, rowId);
      }),
    );
  }

  async remove(userId: string, businessId: string, tableId: string, rowId: string) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.tableForWrite(db, businessId, tableId);
        const row = await db.dataRow.findUnique({ where: { id: rowId } });
        if (!row || row.deletedAt || row.tableId !== tableId) throw new NotFoundException('Row not found');
        await assertNoLockedEntries(db, businessId, { rowId });
        await db.transaction.deleteMany({ where: { rowId } });
        await db.dataRow.update({ where: { id: rowId }, data: { deletedAt: new Date(), version: { increment: 1 } } });
        await this.afterWrite(db, businessId, tableId, [rowId]);
        await this.audit.record(db, { businessId, userId, tableId, rowId, action: 'row.delete', summary: `Deleted row ${row.number} (in Trash for 30 days)`, detail: { number: row.number, values: row.values } });
        return { id: rowId };
      }),
    );
  }

  async restore(userId: string, businessId: string, tableId: string, rowId: string) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.tableForWrite(db, businessId, tableId);
        const row = await db.dataRow.findUnique({ where: { id: rowId } });
        if (!row || row.tableId !== tableId) throw new NotFoundException('Row not found');
        await this.assertRoom(db, tableId, 1);
        await db.dataRow.update({ where: { id: rowId }, data: { deletedAt: null, version: { increment: 1 } } });
        await this.afterWrite(db, businessId, tableId, [rowId]);
        await this.audit.record(db, { businessId, userId, tableId, rowId, action: 'row.restore', summary: `Restored row ${row.number}`, detail: { number: row.number } });
        return this.read(db, businessId, tableId, rowId);
      }),
    );
  }

  /** one row, worked out */
  async read(db: Db, businessId: string, tableId: string, rowId: string) {
    const shapes = await loadTableShapes(db, businessId);
    await loadRowsInto(db, businessId, shapes, [tableId]);
    const model = shapes.find((x) => x.id === tableId) as TableModel;
    const row = model.rows.find((r) => r.id === rowId);
    if (!row) throw new NotFoundException('Row not found');
    const rec = await db.dataRow.findUniqueOrThrow({ where: { id: rowId }, select: { version: true } });
    return this.present(new Session(shapes), model, row, rec.version);
  }

  private cleanPlain(values: Record<string, unknown>): Record<string, unknown> {
    // a cleared cell is not stored at all
    return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined));
  }

  /** Hook run in the same database transaction after rows changed (posting rules, audit). */
  protected async afterWrite(db: Db, businessId: string, tableId: string, rowIds: string[]): Promise<void> {
    await this.posting.syncTable(db, businessId, tableId, rowIds);
  }
}

