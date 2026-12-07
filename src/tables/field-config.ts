import { formulaRefs, FormulaError, parseFormula } from '../engine/formula.js';
import type { FieldModel, FieldType, TableModel } from '../engine/session.js';
import { cleanFormat } from './field-format.js';
import { checkFieldName, ValueError } from './validate-values.js';

// Checks the per-type settings of a column when it is made or changed.
// Messages are plain words: they are shown to the person building the table.

export const FIELD_TYPES: FieldType[] = ['TEXT', 'NUMBER', 'MONEY', 'DATE', 'CHOICE', 'TICK', 'AUTO', 'LINK', 'LOOKUP', 'ROLLUP', 'FORMULA'];
export const ROLLUP_HOW = ['sum', 'count', 'avg', 'min', 'max'];
export const MAX_FIELDS = 100;
export const MAX_TABLES = 50;
export const MAX_ROWS_PER_TABLE = 50_000;

export interface ConfigContext {
  tables: TableModel[]; // shapes of the whole business (no rows needed)
  table: TableModel; // the table the column belongs to
  fieldId?: string; // the column being edited, if any
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function validateFieldConfig(type: FieldType, raw: unknown, cx: ConfigContext): Record<string, unknown> {
  const cfg = validateTypeConfig(type, raw, cx);
  // how the column is shown (decimals, date style, alignment) can be set on any type
  const format = cleanFormat(isObj(raw) ? raw.format : undefined);
  return format ? { ...cfg, format } : cfg;
}

function validateTypeConfig(type: FieldType, raw: unknown, cx: ConfigContext): Record<string, unknown> {
  const c = isObj(raw) ? raw : {};
  switch (type) {
    case 'TEXT':
    case 'NUMBER':
    case 'MONEY':
    case 'DATE':
    case 'TICK':
      return {};
    case 'CHOICE': {
      const options = Array.isArray(c.options) ? c.options : [];
      if (!options.every((o) => typeof o === 'string' && o.trim() !== '' && o.length <= 100)) throw new ValueError('Each choice must be a word or two (up to 100 characters).');
      const unique = [...new Set((options as string[]).map((o) => o.trim()))];
      if (unique.length > 100) throw new ValueError('A choice list can hold up to 100 choices.');
      return { options: unique };
    }
    case 'AUTO': {
      const prefix = typeof c.prefix === 'string' ? c.prefix : '';
      if (prefix.length > 10) throw new ValueError('The start of an auto number can be up to 10 characters.');
      return { prefix };
    }
    case 'LINK': {
      const target = cx.tables.find((t) => t.id === c.targetTableId);
      if (!target) throw new ValueError('Choose the table to link to.');
      if (target.kind !== 'TABLE') throw new ValueError('A link can point at your own tables, not at the Cash book or Invoices.');
      return { targetTableId: target.id, multiple: c.multiple === true };
    }
    case 'LOOKUP': {
      const link = cx.table.fields.find((f) => f.id === c.linkFieldId && f.type === 'LINK');
      if (!link) throw new ValueError('Choose which link column to look through.');
      const target = cx.tables.find((t) => t.id === link.config.targetTableId);
      const field = target?.fields.find((f) => f.id === c.fieldId);
      if (!target || !field) throw new ValueError('Choose which column of the linked table to show.');
      if (field.id === cx.fieldId) throw new ValueError('A column can’t show itself.');
      return { linkFieldId: link.id, fieldId: field.id };
    }
    case 'ROLLUP': {
      const source = cx.tables.find((t) => t.id === c.sourceTableId);
      const via = source?.fields.find((f) => f.id === c.viaFieldId && f.type === 'LINK' && f.config.targetTableId === cx.table.id);
      if (!source || !via) throw new ValueError(`Choose a link column of another table that points at “${cx.table.name}”.`);
      const field = source.fields.find((f) => f.id === c.fieldId);
      if (!field) throw new ValueError('Choose the column to add up.');
      const how = typeof c.how === 'string' && ROLLUP_HOW.includes(c.how) ? c.how : 'sum';
      return { sourceTableId: source.id, viaFieldId: via.id, fieldId: field.id, how };
    }
    case 'FORMULA': {
      const formula = typeof c.formula === 'string' ? c.formula : '';
      checkFormula(formula, cx);
      return { formula };
    }
  }
}

/** Syntax, references and loops of a formula. Throws ValueError with a plain-words message. */
export function checkFormula(formula: string, cx: ConfigContext): void {
  try {
    parseFormula(formula);
    const refs = formulaRefs(formula);
    const own = cx.table.fields;
    for (const name of refs.fields) {
      if (!own.some((f) => same(f.name, name))) throw new FormulaError(`There is no column called “${name}” in ${cx.table.name}.`);
    }
    for (const r of refs.tables) {
      const t = cx.tables.find((x) => same(x.name, r.table) || same(x.name.replace(/\s+/g, ''), r.table));
      if (!t) throw new FormulaError(`There is no table called “${r.table}”.`);
      if (!t.fields.some((f) => same(f.name, r.field))) throw new FormulaError(`There is no column called “${r.field}” in ${t.name}.`);
    }
    const loop = findLoop(formula, cx);
    if (loop) throw new FormulaError(`This formula depends on itself (${loop.join(' → ')}).`);
  } catch (e) {
    if (e instanceof FormulaError) throw new ValueError(e.message);
    throw e;
  }
}

// Same-table loops: A uses {B}, B uses {A}. (Loops through other tables show up as a cell error.)
function findLoop(formula: string, cx: ConfigContext): string[] | null {
  const self = cx.fieldId ?? '__new';
  const graph = new Map<string, string[]>();
  const add = (id: string, f: string) => {
    graph.set(
      id,
      formulaRefs(f)
        .fields.map((n) => cx.table.fields.find((x) => same(x.name, n))?.id ?? '')
        .filter(Boolean),
    );
  };
  add(self, formula);
  for (const f of cx.table.fields as FieldModel[]) if (f.type === 'FORMULA' && f.id !== self && typeof f.config.formula === 'string') {
    try {
      add(f.id, f.config.formula);
    } catch {
      /* a broken formula elsewhere is shown on its own column */
    }
  }
  const nameOf = (id: string) => (id === self ? 'this column' : (cx.table.fields.find((f) => f.id === id)?.name ?? id));
  const walk = (id: string, path: string[]): string[] | null => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id].map(nameOf);
    for (const next of graph.get(id) ?? []) {
      const hit = walk(next, [...path, id]);
      if (hit) return hit;
    }
    return null;
  };
  return walk(self, []);
}

export function checkNewField(name: string, type: string, cx: ConfigContext): { name: string; type: FieldType } {
  const n = checkFieldName(name);
  if (!FIELD_TYPES.includes(type as FieldType)) throw new ValueError('That column type is not available.');
  if (cx.table.fields.some((f) => f.id !== cx.fieldId && same(f.name, n))) throw new ValueError(`This table already has a column called “${n}”.`);
  return { name: n, type: type as FieldType };
}
