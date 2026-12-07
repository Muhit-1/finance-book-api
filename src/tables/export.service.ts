import { Injectable } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { FormulaError } from '../engine/formula.js';
import { Session, type ColumnSpec, type FieldModel, type TableModel } from '../engine/session.js';
import { AccessPermission, DataTableKind } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { columnLetter, sheetNameFor, toExcelFormula, type ExportCtx } from './export-formula.js';
import { loadRowsInto, loadTableShapes } from './table-model.js';
import { guard, type FnRow } from './tables.service.js';

export type CellKind = 'text' | 'number' | 'money' | 'date' | 'bool';
export interface ExportCell {
  v: string | number | boolean | null;
  /** the Excel formula that makes this cell, without the leading = */
  f?: string;
}
export interface ExportSheet {
  tableId: string;
  name: string;
  columns: { name: string; kind: CellKind }[];
  /** one array per row, in column order; the first data row is Excel row 2 */
  rows: ExportCell[][];
  /** function rows are written under the data, after one empty row */
  fnRows: { label: string; row: number; cells: Record<number, ExportCell> }[];
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function kindOf(field: FieldModel, values: ExportCell['v'][]): CellKind {
  if (field.type === 'MONEY') return 'money';
  if (field.type === 'NUMBER') return 'number';
  if (field.type === 'DATE') return 'date';
  if (field.type === 'TICK') return 'bool';
  if (field.type === 'FORMULA' || field.type === 'LOOKUP' || field.type === 'ROLLUP') {
    const filled = values.filter((v) => v !== null && v !== '');
    if (filled.length > 0 && filled.every((v) => typeof v === 'number')) return 'number';
    if (filled.length > 0 && filled.every((v) => typeof v === 'string' && ISO.test(v))) return 'date';
  }
  return 'text';
}

const EXCEL_FN: Record<string, string> = { sum: 'SUM', avg: 'AVERAGE', count: 'COUNTA', min: 'MIN', max: 'MAX' };

// "Export with formulas": every table of the business (or one) as a sheet, formula columns and function
// rows written as Excel formulas that refer to the exported cells, so the workbook still calculates and
// can be uploaded again (Upload a sheet turns the formulas back into columns and function rows).
@Injectable()
export class ExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
  ) {}

  async export(userId: string, businessId: string, tableId?: string) {
    if (tableId) await this.businessService.assertTableAccess(userId, businessId, tableId, AccessPermission.VIEW);
    else await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const shapes = await loadTableShapes(db, businessId);
        const records = await db.dataTable.findMany({ where: { businessId, deletedAt: null, kind: DataTableKind.TABLE }, select: { id: true, settings: true } });
        const settings = new Map(records.map((r) => [r.id, isObj(r.settings) ? r.settings : {}]));
        const tables = shapes.filter((t) => settings.has(t.id));
        // every table is loaded: a formula may read any of them
        await loadRowsInto(db, businessId, shapes, tables.map((t) => t.id));
        const session = new Session(shapes);

        const taken = new Set<string>();
        const sheetOf = new Map<string, string>(); // table id -> sheet name
        for (const t of tables) sheetOf.set(t.id, sheetNameFor(t.name, taken));
        const tableByName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
        const fieldIn = (t: TableModel, name: string) => t.fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
        const letterOf = (t: TableModel, f: FieldModel) => columnLetter(t.fields.indexOf(f));

        const build = (t: TableModel): ExportSheet => {
          const ctxFor = (mode: 'row' | 'column', row: number): ExportCtx => ({
            mode,
            row,
            letter: (table, field) => {
              const target = table === null ? t : tableByName.get(table.toLowerCase());
              const f = target && fieldIn(target, field);
              return target && f ? letterOf(target, f) : undefined;
            },
            sheet: (table) => {
              if (table === null) return null;
              const target = tableByName.get(table.toLowerCase());
              return target ? sheetOf.get(target.id) : undefined;
            },
            rows: (table) => {
              const target = table === null ? t : tableByName.get(table.toLowerCase());
              return { first: 2, last: (target?.rows.length ?? 0) + 1 };
            },
          });
          const rows: ExportCell[][] = t.rows.map((row, i) =>
            t.fields.map((f): ExportCell => {
              const c = session.cell(t, row, f);
              const cell: ExportCell = { v: c.error ? null : c.value };
              if (f.type === 'FORMULA' && typeof f.config.formula === 'string') {
                const formula = toExcelFormula(f.config.formula, ctxFor('row', i + 2));
                if (formula) cell.f = formula;
              }
              return cell;
            }),
          );
          const columns = t.fields.map((f, i) => ({ name: f.name, kind: kindOf(f, rows.map((r) => r[i].v)) }));
          const fnRows: ExportSheet['fnRows'] = [];
          const fnList = (Array.isArray(settings.get(t.id)?.fnRows) ? settings.get(t.id)?.fnRows : []) as unknown as FnRow[];
          const first = 2;
          const last = t.rows.length + 1;
          fnList.forEach((fr, k) => {
            const excelRow = last + 2 + k;
            const cells: Record<number, ExportCell> = {};
            for (const [fieldId, spec] of Object.entries(fr.cells) as [string, ColumnSpec][]) {
              const idx = t.fields.findIndex((f) => f.id === fieldId);
              if (idx < 0) continue;
              const field = t.fields[idx];
              let v: ExportCell['v'] = null;
              try {
                v = session.summary(t, field, spec);
              } catch (e) {
                if (!(e instanceof FormulaError)) throw e;
              }
              const cell: ExportCell = { v };
              const col = columnLetter(idx);
              if (spec.fn === 'formula' && spec.formula) {
                const formula = toExcelFormula(spec.formula, ctxFor('column', excelRow));
                if (formula) cell.f = formula;
              } else if (EXCEL_FN[spec.fn]) cell.f = `${EXCEL_FN[spec.fn]}(${col}${first}:${col}${Math.max(first, last)})`;
              cells[idx] = cell;
            }
            fnRows.push({ label: fr.label, row: excelRow, cells });
          });
          return { tableId: t.id, name: sheetOf.get(t.id) as string, columns, rows, fnRows };
        };

        const wanted = tableId ? tables.filter((t) => t.id === tableId) : tables;
        return { sheets: wanted.map(build) };
      }),
    );
  }
}
