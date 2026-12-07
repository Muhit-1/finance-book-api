import { parseFormula, type Ast } from '../engine/formula.js';

// Writes one of our formulas as an Excel formula, for "Export with formulas". Column names become cell
// addresses of the exported sheet ({Subtotal} → C2), whole columns become ranges ('Costs'!$H$2:$H$7).
// A formula that cannot be written this way gives null and the cell is exported as its value only.

export interface ExportCtx {
  /** column letter of a column of the sheet being written (table = null) or of another table, by name */
  letter(table: string | null, field: string): string | undefined;
  /** the sheet name to put in front of a reference to another table; null for the table itself */
  sheet(table: string | null): string | null | undefined;
  /** first and last Excel row of a table's data */
  rows(table: string | null): { first: number; last: number };
  /** 'row': this row's cell; 'column': the whole column (a function row) */
  mode: 'row' | 'column';
  /** the Excel row of the cell being written ('row' mode) */
  row: number;
}

class NotExportable extends Error {}

const quoteSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;
const text = (s: string) => `"${s.replace(/"/g, '""')}"`;

// Functions that mean the same in Excel. CEILING and FLOOR take a second argument there.
const SAME = new Set([
  'SUM', 'PRODUCT', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'ROUND', 'ABS', 'MOD', 'AND', 'OR', 'NOT', 'ISBLANK', 'SUMIF', 'SUMIFS', 'COUNTIF', 'COUNTIFS', 'AVERAGEIF',
  'CONCAT', 'LEFT', 'RIGHT', 'MID', 'UPPER', 'LOWER', 'TRIM', 'LEN', 'TEXT', 'TODAY', 'DATE', 'YEAR', 'MONTH', 'DAY', 'DAYS', 'EOMONTH', 'IF', 'IFS', 'IFERROR', 'SWITCH',
]);

function range(ctx: ExportCtx, table: string | null, field: string): string {
  const col = ctx.letter(table, field);
  const sheet = ctx.sheet(table);
  if (!col || sheet === undefined) throw new NotExportable();
  const { first, last } = ctx.rows(table);
  const ref = `$${col}$${first}:$${col}$${Math.max(first, last)}`;
  return sheet ? `${quoteSheet(sheet)}!${ref}` : ref;
}

function render(ast: Ast, ctx: ExportCtx, top: boolean): string {
  switch (ast.t) {
    case 'num':
      return String(ast.v);
    case 'str':
      return text(ast.v);
    case 'bool':
      return ast.v ? 'TRUE' : 'FALSE';
    case 'neg':
      return `-${render(ast.a, ctx, false)}`;
    case 'field': {
      if (ctx.mode === 'column') return range(ctx, null, ast.name);
      const col = ctx.letter(null, ast.name);
      if (!col) throw new NotExportable();
      return `${col}${ctx.row}`;
    }
    case 'tref':
      return range(ctx, ast.table, ast.name);
    case 'bin': {
      const s = `${render(ast.a, ctx, false)}${ast.op}${render(ast.b, ctx, false)}`;
      return top ? s : `(${s})`;
    }
    case 'call': {
      if (!SAME.has(ast.name) && ast.name !== 'CEILING' && ast.name !== 'FLOOR') throw new NotExportable();
      const args = ast.args.map((a) => render(a, ctx, true));
      if ((ast.name === 'CEILING' || ast.name === 'FLOOR') && args.length === 1) args.push('1');
      return `${ast.name}(${args.join(',')})`;
    }
  }
}

/** the Excel formula (without the leading =) or null when it cannot be written */
export function toExcelFormula(formula: string, ctx: ExportCtx): string | null {
  try {
    return render(parseFormula(formula), ctx, true);
  } catch (e) {
    if (e instanceof NotExportable) return null;
    return null;
  }
}

/** A, B, … Z, AA, AB, … for the n-th column (0 based) */
export function columnLetter(n: number): string {
  let s = '';
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

/** a sheet name Excel accepts: no \ / ? * [ ] :, at most 31 characters, and not used by another sheet */
export function sheetNameFor(name: string, taken: Set<string>): string {
  let base = name.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  let candidate = base;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  taken.add(candidate.toLowerCase());
  base = candidate;
  return base;
}
