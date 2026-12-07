// Works out the value of any cell of the table engine (formulas, links, lookups,
// rollups, auto numbers) for ONE request. Pure TypeScript; COPIED IDENTICALLY to
// finance-books-web/src/lib/engine/ — change both together.
//
// Values are computed on read, never stored, so they cannot be stale. A session
// caches every cell it has computed and every "pure" sub-expression (for example
// SUM(Costs[Total]), which does not depend on the row), so a table of n rows costs
// about n evaluations, not n².

import { evaluate, FormulaError, parseFormula, type Ast, type EvalContext, type Scalar, type Value } from './formula.js';

export type FieldType = 'TEXT' | 'NUMBER' | 'MONEY' | 'DATE' | 'CHOICE' | 'TICK' | 'AUTO' | 'LINK' | 'LOOKUP' | 'ROLLUP' | 'FORMULA';

export interface FieldModel {
  id: string;
  name: string;
  type: FieldType;
  config: Record<string, unknown>;
}
export interface RowModel {
  id: string;
  number: number;
  // keyed by field id; LINK fields hold the ids of the linked rows (string[])
  values: Record<string, unknown>;
}
export interface TableModel {
  id: string;
  name: string;
  kind: string;
  fields: FieldModel[];
  rows: RowModel[];
}
export interface Cell {
  value: Scalar;
  error?: string;
  // LINK cells: the ids behind the shown names
  ids?: string[];
}

export type RollupHow = 'sum' | 'count' | 'avg' | 'min' | 'max';
export interface ColumnSpec {
  fn: 'sum' | 'avg' | 'count' | 'min' | 'max' | 'last' | 'formula';
  formula?: string;
}

const c8 = (n: number) => Math.round((n + Number.EPSILON) * 1e8) / 1e8;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const idList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' && v ? [v] : []);

export class Session {
  private readonly byId = new Map<string, TableModel>();
  private readonly rowIndex = new Map<string, Map<string, RowModel>>();
  private readonly linkIdx = new Map<string, Map<string, RowModel[]>>();
  private readonly cache = new Map<string, Cell>();
  private readonly stack = new Set<string>();
  private readonly memo = new Map<Ast, Value>();
  private readonly todayIso: string;

  constructor(
    readonly tables: TableModel[],
    opts: { today?: string } = {},
  ) {
    for (const t of tables) this.byId.set(t.id, t);
    this.todayIso = opts.today ?? new Date().toISOString().slice(0, 10);
  }

  table(idOrName: string): TableModel | undefined {
    return this.byId.get(idOrName) ?? this.tables.find((t) => same(t.name, idOrName) || same(t.name.replace(/\s+/g, ''), idOrName));
  }
  fieldByName(table: TableModel, name: string): FieldModel | undefined {
    return table.fields.find((f) => same(f.name, name));
  }
  row(table: TableModel, id: string): RowModel | undefined {
    let m = this.rowIndex.get(table.id);
    if (!m) {
      m = new Map(table.rows.map((r) => [r.id, r]));
      this.rowIndex.set(table.id, m);
    }
    return m.get(id);
  }
  /** the column used to name a row when another table links to it */
  displayField(table: TableModel): FieldModel | undefined {
    return table.fields.find((f) => f.type === 'TEXT') ?? table.fields.find((f) => f.type !== 'LINK' && f.type !== 'ROLLUP') ?? table.fields[0];
  }
  rowName(table: TableModel, row: RowModel): string {
    const f = this.displayField(table);
    if (!f) return '';
    const c = this.cell(table, row, f);
    return c.error || c.value === null ? '' : String(c.value);
  }

  /** rows of `source` whose link column `viaFieldId` points at each target row */
  private incoming(source: TableModel, viaFieldId: string): Map<string, RowModel[]> {
    const key = source.id + ':' + viaFieldId;
    let m = this.linkIdx.get(key);
    if (!m) {
      m = new Map();
      for (const r of source.rows) {
        for (const id of idList(r.values[viaFieldId])) {
          const list = m.get(id);
          if (list) list.push(r);
          else m.set(id, [r]);
        }
      }
      this.linkIdx.set(key, m);
    }
    return m;
  }

  cell(table: TableModel, row: RowModel, field: FieldModel): Cell {
    const key = row.id + ':' + field.id;
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (this.stack.has(key)) return { value: null, error: 'This formula depends on itself.' };
    this.stack.add(key);
    let out: Cell;
    try {
      out = this.compute(table, row, field);
    } catch (e) {
      if (!(e instanceof FormulaError)) throw e;
      out = { value: null, error: e.message };
    } finally {
      this.stack.delete(key);
    }
    this.cache.set(key, out);
    return out;
  }

  /** the value, or a FormulaError carrying the cell's own message */
  value(table: TableModel, row: RowModel, field: FieldModel): Scalar {
    const c = this.cell(table, row, field);
    if (c.error) throw new FormulaError(c.error);
    return c.value;
  }

  private compute(table: TableModel, row: RowModel, field: FieldModel): Cell {
    const raw = row.values[field.id];
    switch (field.type) {
      case 'TEXT':
      case 'CHOICE':
      case 'DATE':
        return { value: str(raw) };
      case 'NUMBER':
      case 'MONEY':
        return { value: typeof raw === 'number' ? raw : null };
      case 'TICK':
        return { value: raw === true };
      case 'AUTO':
        return { value: `${(field.config.prefix as string) ?? ''}${String(row.number).padStart(4, '0')}` };
      case 'LINK': {
        const target = this.table(String(field.config.targetTableId ?? ''));
        const ids = idList(raw);
        if (!target) return { value: null, error: 'The table this column links to was deleted.', ids };
        const names = ids.map((id) => this.row(target, id)).filter((r): r is RowModel => !!r).map((r) => this.rowName(target, r));
        return { value: names.join(', ') || null, ids };
      }
      case 'LOOKUP': {
        const link = table.fields.find((f) => f.id === field.config.linkFieldId);
        const target = link && this.table(String(link.config.targetTableId ?? ''));
        const tf = target && target.fields.find((f) => f.id === field.config.fieldId);
        if (!link || !target || !tf) return { value: null, error: 'Choose a link column and the column to show.' };
        const vals = idList(row.values[link.id])
          .map((id) => this.row(target, id))
          .filter((r): r is RowModel => !!r)
          .map((r) => this.value(target, r, tf));
        if (vals.length <= 1) return { value: vals[0] ?? null };
        return { value: vals.map((v) => (v === null ? '' : String(v))).join(', ') };
      }
      case 'ROLLUP': {
        const source = this.table(String(field.config.sourceTableId ?? ''));
        const sf = source && source.fields.find((f) => f.id === field.config.fieldId);
        const via = source && source.fields.find((f) => f.id === field.config.viaFieldId);
        if (!source || !sf || !via) return { value: null, error: 'Choose which rows to add up.' };
        const how = ((field.config.how as RollupHow) ?? 'sum') as RollupHow;
        const rows = this.incoming(source, via.id).get(row.id) ?? [];
        if (how === 'count') return { value: rows.length };
        const nums = rows.map((r) => this.value(source, r, sf)).filter((v): v is number => typeof v === 'number');
        if (how === 'sum') return { value: c8(nums.reduce((s, n) => s + n, 0)) };
        if (!nums.length) return { value: 0 };
        if (how === 'avg') return { value: c8(nums.reduce((s, n) => s + n, 0) / nums.length) };
        return { value: how === 'min' ? Math.min(...nums) : Math.max(...nums) };
      }
      case 'FORMULA': {
        const src = String(field.config.formula ?? '');
        if (!src.trim()) return { value: null, error: 'Type a formula.' };
        const v = evaluate(parseFormula(src), this.context(table, row));
        if (Array.isArray(v)) throw new FormulaError('This gives a whole column. Wrap it in SUM( ), AVERAGE( ) …');
        return { value: v };
      }
    }
  }

  private context(table: TableModel, row: RowModel | null): EvalContext {
    return {
      memo: this.memo,
      today: () => this.todayIso,
      field: (name) => {
        const f = this.fieldByName(table, name);
        if (!f) throw new FormulaError(`There is no column called “${name}” in ${table.name}.`);
        if (row) return this.value(table, row, f);
        return table.rows.map((r) => this.value(table, r, f));
      },
      column: (tn, fn) => this.columnValues(tn, fn),
    };
  }

  /** a whole column, for Table[Column] in formulas */
  columnValues(tableName: string, fieldName: string): Scalar[] {
    const t = this.table(tableName);
    if (!t) throw new FormulaError(`There is no table called “${tableName}”.`);
    const f = this.fieldByName(t, fieldName);
    if (!f) throw new FormulaError(`There is no column called “${fieldName}” in ${t.name}.`);
    return t.rows.map((r) => this.value(t, r, f));
  }

  /** Evaluates formula text in the context of one row (or, with a null row, as a whole-column formula). */
  evalFormula(table: TableModel, row: RowModel | null, src: string): Cell {
    try {
      const v = evaluate(parseFormula(src), this.context(table, row));
      if (Array.isArray(v)) throw new FormulaError('This gives a whole column. Wrap it in SUM( ), AVERAGE( ) …');
      return { value: v };
    } catch (e) {
      if (e instanceof FormulaError) return { value: null, error: e.message };
      throw e;
    }
  }

  /** the value shown under a column in a function row */
  summary(table: TableModel, field: FieldModel, spec: ColumnSpec): Scalar {
    if (spec.fn === 'formula') {
      const v = evaluate(parseFormula(spec.formula ?? ''), this.context(table, null));
      if (Array.isArray(v)) throw new FormulaError('This gives a whole column. Wrap it in SUM( ), AVERAGE( ) …');
      return v;
    }
    const cells = table.rows.map((r) => this.cell(table, r, field));
    const bad = cells.find((c) => c.error);
    if (bad) throw new FormulaError(bad.error as string);
    const vals = cells.map((c) => c.value);
    if (spec.fn === 'last') {
      for (let i = vals.length - 1; i >= 0; i--) if (vals[i] !== null && vals[i] !== '') return vals[i];
      return null;
    }
    const nums = vals.filter((v): v is number => typeof v === 'number');
    if (spec.fn === 'count') return vals.filter((v) => v !== null && v !== '' && v !== false).length;
    if (!nums.length) return 0;
    if (spec.fn === 'sum') return c8(nums.reduce((s, n) => s + n, 0));
    if (spec.fn === 'avg') return c8(nums.reduce((s, n) => s + n, 0) / nums.length);
    return spec.fn === 'min' ? Math.min(...nums) : Math.max(...nums);
  }
}

/** Every table a table needs in order to be worked out (links, lookups, rollups, formula table references). */
export function dependencyClosure(all: TableModel[], rootIds: string[]): Set<string> {
  const byId = new Map(all.map((t) => [t.id, t]));
  const byName = (n: string) => all.find((t) => same(t.name, n) || same(t.name.replace(/\s+/g, ''), n));
  const seen = new Set<string>();
  const todo = [...rootIds];
  while (todo.length) {
    const id = todo.pop() as string;
    if (seen.has(id)) continue;
    const t = byId.get(id);
    if (!t) continue;
    seen.add(id);
    for (const f of t.fields) {
      const c = f.config;
      if (f.type === 'LINK' && typeof c.targetTableId === 'string') todo.push(c.targetTableId);
      if (f.type === 'ROLLUP' && typeof c.sourceTableId === 'string') todo.push(c.sourceTableId);
      if (f.type === 'LOOKUP') {
        const link = t.fields.find((x) => x.id === c.linkFieldId);
        if (link && typeof link.config.targetTableId === 'string') todo.push(link.config.targetTableId);
      }
      if (f.type === 'FORMULA' && typeof c.formula === 'string') {
        for (const m of c.formula.matchAll(/(?:'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))\[/g)) {
          const ref = byName(m[1] ?? m[2]);
          if (ref) todo.push(ref.id);
        }
      }
    }
  }
  return seen;
}
