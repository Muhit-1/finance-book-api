import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { assertNoLockedEntries } from '../common/period-lock.js';
import { explainFormula, FormulaError, renameInFormula } from '../engine/formula.js';
import { Session, type ColumnSpec, type TableModel } from '../engine/session.js';
import { AccessPermission, DataFieldType, DataTableKind, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PostingEngine } from './posting-engine.service.js';
import { isTypedType, previewConversion, type TypedType } from './convert-value.js';
import { checkFormula, checkNewField, MAX_FIELDS, MAX_TABLES, validateFieldConfig } from './field-config.js';
import { loadRowsInto, loadTableShapes } from './table-model.js';
import { checkTableName, ValueError } from './validate-values.js';
import { FILTER_OPS } from './view-filter.js';

type Db = Prisma.TransactionClient;

export const FN_KINDS = ['sum', 'avg', 'count', 'min', 'max', 'last', 'formula'];
export const MAX_FN_ROWS = 6;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** turns the validators' plain-words errors into 400 answers */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ValueError || e instanceof FormulaError) throw new BadRequestException(e.message);
    throw e;
  }
}

export interface FnRow {
  id: string;
  label: string;
  cells: Record<string, ColumnSpec>;
}
export interface ViewConfig {
  filters: { fieldId: string; op: string; value?: unknown }[];
  sort: { fieldId: string; dir: 'asc' | 'desc' } | null;
  hidden: string[];
  order: string[];
  widths: Record<string, number>;
}
export const EMPTY_VIEW: ViewConfig = { filters: [], sort: null, hidden: [], order: [], widths: {} };

@Injectable()
export class TablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly posting: PostingEngine,
    private readonly audit: AuditService,
  ) {}

  /* ------------------------------------------------------------ helpers */

  async findTable(db: Db, businessId: string, tableId: string, includeDeleted = false) {
    const t = await db.dataTable.findUnique({ where: { id: tableId } });
    if (!t || (t.deletedAt && !includeDeleted)) throw new NotFoundException('Table not found');
    if (t.businessId !== businessId) throw new ForbiddenException('This table does not belong to that business');
    return t;
  }

  private async assertNameFree(db: Db, businessId: string, name: string, exceptId?: string) {
    const names = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, select: { id: true, name: true } });
    if (names.some((t) => t.id !== exceptId && same(t.name, name))) throw new ConflictException(`You already have a table called “${name}”.`);
  }

  /** Makes sure the business has its Cash book tab and that every table has a default view. */
  async ensureDefaults(db: Db, businessId: string) {
    const ledger = await db.dataTable.findFirst({ where: { businessId, kind: DataTableKind.LEDGER } });
    if (!ledger) {
      const account = await db.account.findFirst({ where: { businessId }, orderBy: { createdAt: 'asc' } });
      const first = await db.dataTable.findFirst({ where: { businessId }, orderBy: { position: 'asc' } });
      await db.dataTable.create({
        data: { businessId, name: 'Cash book', kind: DataTableKind.LEDGER, color: '#a8431f', position: (first?.position ?? 0) - 1, settings: account ? { accountId: account.id } : {} },
      });
    }
    const bare = await db.dataTable.findMany({ where: { businessId, deletedAt: null, views: { none: {} } }, select: { id: true } });
    for (const t of bare) await db.tableView.create({ data: { tableId: t.id, userId: null, name: 'All rows', config: EMPTY_VIEW as unknown as Prisma.InputJsonValue } });
  }

  private present(
    t: { id: string; name: string; kind: DataTableKind; color: string | null; position: number; templateKey: string | null; settings: Prisma.JsonValue; nextNumber: number },
    fields: { id: string; name: string; type: DataFieldType; config: Prisma.JsonValue; position: number; locked: boolean }[],
    views: { id: string; userId: string | null; name: string; config: Prisma.JsonValue; position: number }[],
    rowCount: number,
    userId: string,
    rules: { id: string; tableId: string; enabled: boolean; config: Prisma.JsonValue }[] = [],
    canEdit = true,
    canDesign = true,
  ) {
    const settings = isObj(t.settings) ? t.settings : {};
    return {
      id: t.id,
      name: t.name,
      kind: t.kind,
      color: t.color,
      position: t.position,
      templateKey: t.templateKey,
      rowCount,
      // false for someone who may only look at this table
      canEdit,
      // false for someone who may change rows but not the table's columns, rules or function rows
      canDesign,
      fnRows: Array.isArray(settings.fnRows) ? (settings.fnRows as unknown as FnRow[]) : [],
      fields: fields.map((f) => ({ id: f.id, name: f.name, type: f.type, config: f.config ?? {}, position: f.position, locked: f.locked })),
      // "Posts to Cash book" rules of this table
      rules: rules.filter((r) => r.tableId === t.id).map((r) => ({ id: r.id, enabled: r.enabled, config: r.config })),
      views: views.filter((v) => v.userId === null || v.userId === userId).map((v) => ({ id: v.id, name: v.name, shared: v.userId === null, config: v.config, position: v.position })),
    };
  }

  /* ------------------------------------------------------------ tables */

  async list(userId: string, businessId: string) {
    const level = await this.businessService.accessLevel(userId, businessId);
    return this.prisma.$transaction(async (db) => {
      // someone who was given only some tables sees only those (never the Cash book)
      if (level.all) await this.ensureDefaults(db, businessId);
      const tables = await db.dataTable.findMany({
        where: { businessId, deletedAt: null, ...(level.all ? {} : { id: { in: [...level.tables.keys()] }, kind: DataTableKind.TABLE }) },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        include: { fields: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }, views: { orderBy: { position: 'asc' } } },
      });
      const counts = await db.dataRow.groupBy({ by: ['tableId'], where: { businessId, deletedAt: null }, _count: { _all: true } });
      const countOf = new Map(counts.map((c) => [c.tableId, c._count._all]));
      const rules = await db.postingRule.findMany({ where: { businessId }, orderBy: { createdAt: 'asc' } });
      return tables.map((t) => this.present(t, t.fields, t.views, countOf.get(t.id) ?? 0, userId, level.all ? rules : [], level.edit || level.tables.get(t.id) === AccessPermission.EDIT, level.all && level.edit));
    });
  }

  async create(userId: string, businessId: string, dto: { name?: string; columns?: number }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.ensureDefaults(db, businessId);
        const existing = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, select: { name: true, position: true } });
        if (existing.length >= MAX_TABLES) throw new ValueError(`A business can have up to ${MAX_TABLES} tables.`);
        let name: string;
        if (dto.name !== undefined) name = checkTableName(dto.name);
        else {
          let n = 1;
          while (existing.some((t) => same(t.name, `Sheet${n}`))) n++;
          name = `Sheet${n}`;
        }
        await this.assertNameFree(db, businessId, name);
        const count = Math.min(Math.max(dto.columns ?? 5, 1), 20);
        const color = TABLE_COLORS[existing.length % TABLE_COLORS.length];
        const t = await db.dataTable.create({
          data: {
            businessId,
            name,
            color,
            position: Math.max(0, ...existing.map((x) => x.position)) + 1,
            fields: { create: Array.from({ length: count }, (_, i) => ({ name: `Column ${i + 1}`, type: DataFieldType.TEXT, position: i, config: {} })) },
            views: { create: { userId: null, name: 'All rows', config: EMPTY_VIEW as unknown as Prisma.InputJsonValue } },
          },
          include: { fields: { orderBy: { position: 'asc' } }, views: true },
        });
        await this.audit.record(db, { businessId, userId, tableId: t.id, action: 'table.create', summary: `Added the table “${t.name}”` });
        return this.present(t, t.fields, t.views, 0, userId);
      }),
    );
  }

  async update(userId: string, businessId: string, tableId: string, dto: { name?: string; color?: string | null; fnRows?: unknown }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const t = await this.findTable(db, businessId, tableId);
        const data: Prisma.DataTableUpdateInput = {};
        if (dto.name !== undefined) {
          const name = checkTableName(dto.name);
          await this.assertNameFree(db, businessId, name, t.id);
          if (name !== t.name) {
            await this.rewriteFormulas(db, businessId, { table: { from: t.name, to: name } });
            data.name = name;
            await this.audit.record(db, { businessId, userId, tableId: t.id, action: 'table.rename', summary: `Renamed the table “${t.name}” to “${name}”` });
          }
        }
        if (dto.color !== undefined) {
          if (dto.color !== null && !/^#[0-9a-fA-F]{6}$/.test(dto.color)) throw new ValueError('A colour looks like #2457d6.');
          data.color = dto.color;
        }
        if (dto.fnRows !== undefined) {
          const shapes = await loadTableShapes(db, businessId);
          const model = shapes.find((x) => x.id === t.id) as TableModel;
          const settings = isObj(t.settings) ? { ...t.settings } : {};
          settings.fnRows = this.checkFnRows(dto.fnRows, model, shapes) as unknown as Prisma.JsonValue;
          data.settings = settings as Prisma.InputJsonValue;
          await this.audit.record(db, { businessId, userId, tableId: t.id, action: 'table.update', summary: `Changed the function rows of “${t.name}”` });
        }
        await db.dataTable.update({ where: { id: t.id }, data });
        return this.one(db, businessId, t.id, userId);
      }),
    );
  }

  async reorder(userId: string, businessId: string, ids: string[]) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const tables = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, select: { id: true } });
        const known = new Set(tables.map((t) => t.id));
        if (!Array.isArray(ids) || ids.some((id) => !known.has(id)) || new Set(ids).size !== ids.length) throw new ValueError('That order includes a table that is not yours.');
        const rest = tables.map((t) => t.id).filter((id) => !ids.includes(id));
        const all = [...ids, ...rest];
        for (let i = 0; i < all.length; i++) await db.dataTable.update({ where: { id: all[i] }, data: { position: i } });
        return { ids: all };
      }),
    );
  }

  async remove(userId: string, businessId: string, tableId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const t = await this.findTable(db, businessId, tableId);
        if (t.kind !== DataTableKind.TABLE) throw new ValueError('The Cash book and Invoices can be hidden but not deleted.');
        // Cash book rows this table posted leave with it; the rows stay in Trash until it is restored.
        await assertNoLockedEntries(db, businessId, { rule: { tableId: t.id } });
        await db.transaction.deleteMany({ where: { businessId, rule: { tableId: t.id } } });
        await db.dataTable.update({ where: { id: t.id }, data: { deletedAt: new Date() } });
        await this.audit.record(db, { businessId, userId, tableId: t.id, action: 'table.delete', summary: `Deleted the table “${t.name}” (in Trash for 30 days)` });
        return { id: t.id };
      }),
    );
  }

  async restore(userId: string, businessId: string, tableId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const t = await this.findTable(db, businessId, tableId, true);
        await this.assertNameFree(db, businessId, t.name, t.id);
        await db.dataTable.update({ where: { id: t.id }, data: { deletedAt: null } });
        await this.posting.syncTable(db, businessId, t.id);
        await this.audit.record(db, { businessId, userId, tableId: t.id, action: 'table.restore', summary: `Restored the table “${t.name}”` });
        return this.one(db, businessId, t.id, userId);
      }),
    );
  }

  async one(db: Db, businessId: string, tableId: string, userId: string) {
    const t = await db.dataTable.findUniqueOrThrow({
      where: { id: tableId },
      include: { fields: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }, views: { orderBy: { position: 'asc' } } },
    });
    const rowCount = await db.dataRow.count({ where: { tableId, deletedAt: null } });
    const rules = await db.postingRule.findMany({ where: { tableId }, orderBy: { createdAt: 'asc' } });
    return this.present(t, t.fields, t.views, rowCount, userId, rules);
  }

  /* ------------------------------------------------------------ function rows */

  private checkFnRows(raw: unknown, table: TableModel, shapes: TableModel[]): FnRow[] {
    if (!Array.isArray(raw)) throw new ValueError('Function rows must be a list.');
    if (raw.length > MAX_FN_ROWS) throw new ValueError(`A table can have up to ${MAX_FN_ROWS} function rows.`);
    return raw.map((r, i): FnRow => {
      if (!isObj(r)) throw new ValueError('A function row looks wrong.');
      const label = typeof r.label === 'string' ? r.label.trim().slice(0, 40) : '';
      if (!label) throw new ValueError('Give each function row a label, like Total.');
      const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(r.id) ? r.id : `fn${i + 1}`;
      const cells: Record<string, ColumnSpec> = {};
      for (const [fieldId, spec] of Object.entries(isObj(r.cells) ? r.cells : {})) {
        const field = table.fields.find((f) => f.id === fieldId);
        if (!field) continue; // a deleted column's cell is simply dropped
        if (!isObj(spec) || typeof spec.fn !== 'string' || !FN_KINDS.includes(spec.fn)) throw new ValueError(`“${field.name}”: choose Sum, Average, Count, Smallest, Largest, Last value or a formula.`);
        const out: ColumnSpec = { fn: spec.fn as ColumnSpec['fn'] };
        if (spec.fn === 'formula') {
          const formula = typeof spec.formula === 'string' ? spec.formula : '';
          checkFormula(formula, { tables: shapes, table, fieldId: undefined });
          out.formula = formula;
        }
        cells[fieldId] = out;
      }
      return { id, label, cells };
    });
  }

  async summary(userId: string, businessId: string, tableId: string) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    return this.prisma.$transaction(async (db) => {
      const t = await this.findTable(db, businessId, tableId);
      const settings = isObj(t.settings) ? t.settings : {};
      const fnRows = Array.isArray(settings.fnRows) ? (settings.fnRows as unknown as FnRow[]) : [];
      if (!fnRows.length) return { rows: [] as { id: string; label: string; cells: Record<string, { v: unknown; e?: string }> }[] };
      const shapes = await loadTableShapes(db, businessId);
      await loadRowsInto(db, businessId, shapes, [tableId]);
      const model = shapes.find((x) => x.id === tableId) as TableModel;
      const session = new Session(shapes);
      return {
        rows: fnRows.map((fr) => ({
          id: fr.id,
          label: fr.label,
          cells: Object.fromEntries(
            Object.entries(fr.cells).flatMap(([fieldId, spec]) => {
              const field = model.fields.find((f) => f.id === fieldId);
              if (!field) return [];
              try {
                return [[fieldId, { v: session.summary(model, field, spec) }]];
              } catch (e) {
                if (e instanceof FormulaError) return [[fieldId, { v: null, e: e.message }]];
                throw e;
              }
            }),
          ),
        })),
      };
    });
  }

  /** "Reads as…" and the result on a sample row, for the formula editor. Never throws for a bad formula: it says what is wrong. */
  async previewFormula(userId: string, businessId: string, tableId: string, dto: { formula: string; fieldId?: string; rowId?: string; mode?: string }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    return this.prisma.$transaction(async (db) => {
      await this.findTable(db, businessId, tableId);
      const shapes = await loadTableShapes(db, businessId);
      const table = shapes.find((x) => x.id === tableId) as TableModel;
      try {
        checkFormula(dto.formula, { tables: shapes, table, fieldId: dto.fieldId });
      } catch (e) {
        if (e instanceof ValueError) return { ok: false as const, error: e.message };
        throw e;
      }
      await loadRowsInto(db, businessId, shapes, [tableId]);
      const session = new Session(shapes);
      const explain = explainFormula(dto.formula);
      if (dto.mode === 'column') {
        const cell = session.evalFormula(table, null, dto.formula);
        return cell.error ? { ok: false as const, error: cell.error } : { ok: true as const, value: cell.value, explain, sample: null };
      }
      const row = (dto.rowId && table.rows.find((r) => r.id === dto.rowId)) || table.rows[0];
      if (!row) return { ok: true as const, value: null, explain, sample: null };
      const cell = session.evalFormula(table, row, dto.formula);
      return cell.error ? { ok: false as const, error: cell.error, explain } : { ok: true as const, value: cell.value, explain, sample: row.number };
    });
  }

  /* ------------------------------------------------------------ fields */

  async createField(userId: string, businessId: string, tableId: string, dto: { name: string; type: string; config?: unknown }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const t = await this.findTable(db, businessId, tableId);
        if (t.kind !== DataTableKind.TABLE) throw new ValueError('Add columns to your own tables. The Cash book columns are fixed.');
        const shapes = await loadTableShapes(db, businessId);
        const table = shapes.find((x) => x.id === tableId) as TableModel;
        if (table.fields.length >= MAX_FIELDS) throw new ValueError(`A table can have up to ${MAX_FIELDS} columns.`);
        const cx = { tables: shapes, table };
        const { name, type } = checkNewField(dto.name, dto.type, cx);
        const config = validateFieldConfig(type, dto.config, cx);
        const last = await db.dataField.aggregate({ where: { tableId }, _max: { position: true } });
        const f = await db.dataField.create({
          data: { tableId, name, type, config: config as Prisma.InputJsonValue, position: (last._max.position ?? -1) + 1, locked: ['AUTO', 'LOOKUP', 'ROLLUP', 'FORMULA'].includes(type) },
        });
        await this.audit.record(db, { businessId, userId, tableId, action: 'field.create', summary: `Added the column “${f.name}” to “${t.name}”`, detail: { type: f.type } });
        return { id: f.id, name: f.name, type: f.type, config: f.config ?? {}, position: f.position, locked: f.locked };
      }),
    );
  }

  async updateField(userId: string, businessId: string, tableId: string, fieldId: string, dto: { name?: string; config?: unknown; position?: number; type?: string; dryRun?: boolean; allowLoss?: boolean }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          const t = await this.findTable(db, businessId, tableId);
          const f = await db.dataField.findUnique({ where: { id: fieldId } });
          if (!f || f.deletedAt || f.tableId !== tableId) throw new NotFoundException('Column not found');
          if (t.kind !== DataTableKind.TABLE) throw new ValueError('The Cash book columns are fixed.');
          const shapes = await loadTableShapes(db, businessId);
          const table = shapes.find((x) => x.id === tableId) as TableModel;
          const cx = { tables: shapes, table, fieldId };
          const oldConfig = (f.config as Record<string, unknown> | null) ?? {};
          const data: Prisma.DataFieldUpdateInput = {};
          const incoming = isObj(dto.config) ? dto.config : {};
          // a column that changes type keeps how it is shown
          const withFormat = (c: Record<string, unknown>) => (oldConfig.format !== undefined ? { ...c, format: oldConfig.format } : c);

          // ---- change the type (with a preview): only between the typed columns
          let typeChanged = false;
          let converted: { rowChanges: Map<string, string | number | boolean | null>; lost: number } | null = null;
          if (dto.type !== undefined && dto.type !== f.type) {
            if (!isTypedType(dto.type)) throw new ValueError('A column can become Text, Number, Money, Date, Choice or Tick box.');
            if (!isTypedType(f.type)) throw new ValueError('A worked-out column cannot change its type. Make a new column instead.');
            if (f.locked) throw new ValueError('This column is locked.');
            const to: TypedType = dto.type;
            const rules = await db.postingRule.findMany({ where: { tableId } });
            for (const r of rules) {
              const c = r.config as Record<string, unknown>;
              if (c.amountFieldId === f.id && to !== 'MONEY' && to !== 'NUMBER') throw new ValueError('This column is the amount of a “Posts to Cash book” rule, so it has to stay Money or Number.');
              if (c.dateFieldId === f.id && to !== 'DATE') throw new ValueError('This column is the date of a “Posts to Cash book” rule, so it has to stay a Date.');
            }
            let options: string[] | undefined;
            if (to === 'CHOICE' && Array.isArray(incoming.options)) options = (validateFieldConfig('CHOICE', incoming, cx).options as string[]) ?? [];
            const rows = await db.dataRow.findMany({ where: { tableId, deletedAt: null }, select: { id: true, number: true, values: true } });
            const preview = previewConversion(
              f.type,
              to,
              rows.map((r) => ({ id: r.id, number: r.number, value: (r.values as Record<string, unknown> | null)?.[f.id] })),
              options,
            );
            if (to === 'CHOICE' && !preview.options) throw new ValueError('There are too many different values to make a list of choices. Type the choices yourself.');
            if (dto.dryRun) {
              return { dryRun: true, from: f.type, to, total: preview.total, empty: preview.empty, converts: preview.converts, lost: preview.lost, samples: preview.samples, ...(to === 'CHOICE' ? { options: preview.options } : {}) };
            }
            if (preview.lost > 0 && !dto.allowLoss) {
              throw new ValueError(`${preview.lost} ${preview.lost === 1 ? 'value' : 'values'} cannot be converted (for example “${preview.samples[0]?.value ?? ''}”: ${preview.samples[0]?.reason ?? ''}). Check the preview first, or convert anyway and leave those cells empty.`);
            }
            typeChanged = true;
            converted = { rowChanges: preview.changes, lost: preview.lost };
            data.type = to as DataFieldType;
            data.config = withFormat(to === 'CHOICE' ? { options: preview.options ?? [] } : {}) as Prisma.InputJsonValue;
          } else if (dto.dryRun) {
            throw new ValueError('A preview needs the new type.');
          }

          if (dto.name !== undefined) {
            const { name } = checkNewField(dto.name, f.type, cx);
            if (name !== f.name) {
              await this.rewriteFormulas(db, businessId, { field: { table: t.name, from: f.name, to: name } });
              data.name = name;
            }
          }
          if (dto.config !== undefined && !typeChanged) {
            // what the request leaves out stays as it was (a format-only change keeps the choices, the prefix, the formula)
            const merged = { ...oldConfig, ...incoming };
            if (f.type === 'LINK') {
              const c = validateFieldConfig('LINK', { ...merged, targetTableId: oldConfig.targetTableId }, cx);
              data.config = c as Prisma.InputJsonValue;
            } else data.config = validateFieldConfig(f.type, merged, cx) as Prisma.InputJsonValue;
          }
          if (dto.position !== undefined) data.position = Math.max(0, Math.floor(dto.position));

          if (converted) {
            for (const [rowId, value] of converted.rowChanges) {
              const row = await db.dataRow.findUniqueOrThrow({ where: { id: rowId }, select: { values: true } });
              const values = { ...(row.values as Record<string, unknown> | null) };
              if (value === null) delete values[f.id];
              else values[f.id] = value;
              await db.dataRow.update({ where: { id: rowId }, data: { values: values as Prisma.InputJsonValue, version: { increment: 1 } } });
            }
          }
          const updated = await db.dataField.update({ where: { id: f.id }, data });
          // a changed formula, link or type can change which rows post
          if (dto.config !== undefined || typeChanged) await this.posting.syncTable(db, businessId, tableId);
          if (typeChanged && converted) {
            await this.audit.record(db, {
              businessId,
              userId,
              tableId,
              action: 'field.type',
              summary: `Changed the column “${f.name}” in “${t.name}” from ${f.type.toLowerCase()} to ${String(dto.type).toLowerCase()}${converted.lost > 0 ? ` (${converted.lost} values left empty)` : ''}`,
              detail: { from: f.type, to: dto.type, changed: converted.rowChanges.size, lost: converted.lost },
            });
          } else if (dto.name !== undefined && updated.name !== f.name) await this.audit.record(db, { businessId, userId, tableId, action: 'field.rename', summary: `Renamed the column “${f.name}” to “${updated.name}” in “${t.name}”` });
          else if (dto.config !== undefined) await this.audit.record(db, { businessId, userId, tableId, action: 'field.update', summary: `Changed the column “${f.name}” in “${t.name}”` });
          return { id: updated.id, name: updated.name, type: updated.type, config: updated.config ?? {}, position: updated.position, locked: updated.locked };
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }

  async removeField(userId: string, businessId: string, tableId: string, fieldId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const t = await this.findTable(db, businessId, tableId);
        const f = await db.dataField.findUnique({ where: { id: fieldId } });
        if (!f || f.deletedAt || f.tableId !== tableId) throw new NotFoundException('Column not found');
        if (t.kind !== DataTableKind.TABLE) throw new ValueError('The Cash book columns are fixed.');
        const remaining = await db.dataField.count({ where: { tableId, deletedAt: null } });
        if (remaining <= 1) throw new ValueError('A table needs at least one column.');
        await db.dataField.update({ where: { id: f.id }, data: { deletedAt: new Date() } });
        // Posting rules that used this column stop until it is chosen again.
        const rules = await db.postingRule.findMany({ where: { tableId } });
        for (const r of rules) {
          const c = r.config as Record<string, unknown>;
          if (c.amountFieldId === f.id) {
            await assertNoLockedEntries(db, businessId, { ruleId: r.id });
            await db.postingRule.update({ where: { id: r.id }, data: { enabled: false } });
            await db.transaction.deleteMany({ where: { ruleId: r.id } });
          }
        }
        await this.posting.syncTable(db, businessId, tableId);
        await this.audit.record(db, { businessId, userId, tableId, action: 'field.delete', summary: `Deleted the column “${f.name}” from “${t.name}” (in Trash for 30 days)` });
        return { id: f.id };
      }),
    );
  }

  async restoreField(userId: string, businessId: string, tableId: string, fieldId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const t = await this.findTable(db, businessId, tableId);
        const f = await db.dataField.findUnique({ where: { id: fieldId } });
        if (!f || f.tableId !== tableId) throw new NotFoundException('Column not found');
        const others = await db.dataField.findMany({ where: { tableId, deletedAt: null }, select: { name: true } });
        if (others.some((o) => same(o.name, f.name))) throw new ConflictException(`This table already has a column called “${f.name}”.`);
        const updated = await db.dataField.update({ where: { id: f.id }, data: { deletedAt: null } });
        await this.posting.syncTable(db, businessId, tableId);
        await this.audit.record(db, { businessId, userId, tableId, action: 'field.restore', summary: `Restored the column “${f.name}” in “${t.name}”` });
        return { id: updated.id, name: updated.name, type: updated.type, config: updated.config ?? {}, position: updated.position, locked: updated.locked };
      }),
    );
  }

  /** a renamed column or table changes the formulas, function rows and description templates that mention it */
  private async rewriteFormulas(db: Db, businessId: string, change: { field?: { table: string; from: string; to: string }; table?: { from: string; to: string } }) {
    const tables = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, include: { fields: { where: { deletedAt: null, type: DataFieldType.FORMULA } } } });
    for (const t of tables) {
      for (const f of t.fields) {
        const c = (f.config ?? {}) as Record<string, unknown>;
        if (typeof c.formula !== 'string') continue;
        const next = renameInFormula(c.formula, change, t.name);
        if (next !== c.formula) await db.dataField.update({ where: { id: f.id }, data: { config: { ...c, formula: next } as Prisma.InputJsonValue } });
      }
      const settings = isObj(t.settings) ? { ...t.settings } : null;
      if (settings && Array.isArray(settings.fnRows)) {
        let changed = false;
        const fnRows = (settings.fnRows as unknown as FnRow[]).map((fr) => ({
          ...fr,
          cells: Object.fromEntries(
            Object.entries(fr.cells).map(([id, spec]) => {
              if (spec.fn !== 'formula' || !spec.formula) return [id, spec];
              const next = renameInFormula(spec.formula, change, t.name);
              if (next !== spec.formula) changed = true;
              return [id, { ...spec, formula: next }];
            }),
          ),
        }));
        if (changed) await db.dataTable.update({ where: { id: t.id }, data: { settings: { ...settings, fnRows } as unknown as Prisma.InputJsonValue } });
      }
    }
    // description templates of posting rules use {Column} too
    const rules = await db.postingRule.findMany({ where: { businessId }, include: { table: { select: { name: true } } } });
    for (const r of rules) {
      const c = r.config as Record<string, unknown>;
      if (typeof c.description !== 'string' || !change.field) continue;
      if (!same(change.field.table, r.table.name)) continue;
      const next = c.description.replace(/\{([^}]*)\}/g, (m, n: string) => (same(n, change.field!.from) ? `{${change.field!.to}}` : m));
      if (next !== c.description) await db.postingRule.update({ where: { id: r.id }, data: { config: { ...c, description: next } as Prisma.InputJsonValue } });
    }
  }

  /* ------------------------------------------------------------ views */

  checkViewConfig(raw: unknown, table: TableModel): ViewConfig {
    const c = isObj(raw) ? raw : {};
    const ids = new Set(table.fields.map((f) => f.id));
    const filters = (Array.isArray(c.filters) ? c.filters : []).slice(0, 10).map((f) => {
      if (!isObj(f) || typeof f.fieldId !== 'string' || !ids.has(f.fieldId) || typeof f.op !== 'string' || !(FILTER_OPS as readonly string[]).includes(f.op)) throw new ValueError('A filter looks wrong.');
      return { fieldId: f.fieldId, op: f.op, value: f.value as unknown };
    });
    const sort = isObj(c.sort) && typeof c.sort.fieldId === 'string' && ids.has(c.sort.fieldId) ? { fieldId: c.sort.fieldId, dir: c.sort.dir === 'desc' ? ('desc' as const) : ('asc' as const) } : null;
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ids.has(x)) : []);
    const widths: Record<string, number> = {};
    for (const [k, w] of Object.entries(isObj(c.widths) ? c.widths : {})) if (ids.has(k) && typeof w === 'number' && w >= 40 && w <= 900) widths[k] = Math.round(w);
    return { filters, sort, hidden: list(c.hidden), order: list(c.order), widths };
  }

  async createView(userId: string, businessId: string, tableId: string, dto: { name: string; shared?: boolean; config?: unknown }) {
    // a personal view only needs the right to look at the table; a view everyone sees needs the right to edit
    if (dto.shared === false) await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    else await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.findTable(db, businessId, tableId);
        const name = typeof dto.name === 'string' ? dto.name.trim() : '';
        if (!name || name.length > 60) throw new ValueError('Give the view a name (up to 60 characters).');
        const shapes = await loadTableShapes(db, businessId);
        const config = this.checkViewConfig(dto.config, shapes.find((x) => x.id === tableId) as TableModel);
        const count = await db.tableView.count({ where: { tableId } });
        if (count >= 30) throw new ValueError('A table can have up to 30 views.');
        const v = await db.tableView.create({ data: { tableId, userId: dto.shared === false ? userId : null, name, config: config as unknown as Prisma.InputJsonValue, position: count } });
        return { id: v.id, name: v.name, shared: v.userId === null, config: v.config, position: v.position };
      }),
    );
  }

  async updateView(userId: string, businessId: string, tableId: string, viewId: string, dto: { name?: string; config?: unknown }) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.findTable(db, businessId, tableId);
        const v = await db.tableView.findUnique({ where: { id: viewId } });
        if (!v || v.tableId !== tableId || (v.userId !== null && v.userId !== userId)) throw new NotFoundException('View not found');
        if (v.userId === null) await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
        const data: Prisma.TableViewUpdateInput = {};
        if (dto.name !== undefined) {
          const name = typeof dto.name === 'string' ? dto.name.trim() : '';
          if (!name || name.length > 60) throw new ValueError('Give the view a name (up to 60 characters).');
          data.name = name;
        }
        if (dto.config !== undefined) {
          const shapes = await loadTableShapes(db, businessId);
          data.config = this.checkViewConfig(dto.config, shapes.find((x) => x.id === tableId) as TableModel) as unknown as Prisma.InputJsonValue;
        }
        const u = await db.tableView.update({ where: { id: v.id }, data });
        return { id: u.id, name: u.name, shared: u.userId === null, config: u.config, position: u.position };
      }),
    );
  }

  async removeView(userId: string, businessId: string, tableId: string, viewId: string) {
    await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    return guard(async () => {
      await this.findTable(this.prisma, businessId, tableId);
      const v = await this.prisma.tableView.findUnique({ where: { id: viewId } });
      if (!v || v.tableId !== tableId || (v.userId !== null && v.userId !== userId)) throw new NotFoundException('View not found');
      if (v.userId === null) await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
      if ((await this.prisma.tableView.count({ where: { tableId } })) <= 1) throw new ValueError('A table keeps at least one view.');
      await this.prisma.tableView.delete({ where: { id: v.id } });
      return { id: v.id };
    });
  }
}

export const TABLE_COLORS = ['#2457d6', '#0e9f6e', '#d97706', '#8b5cf6', '#db2777', '#0891b2', '#64748b'];
