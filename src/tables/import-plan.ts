import { parseFormula } from '../engine/formula.js';
import { ROLLUP_HOW } from './field-config.js';
import { checkFieldName, checkTableName, ValueError } from './validate-values.js';
import { FILTER_OPS } from './view-filter.js';
import type { FnKind } from './fn-kinds.js';
import { FN_KIND_LIST } from './fn-kinds.js';

// What an uploaded sheet is turned into, as the web app sends it. The server checks every part of it
// again (names, sizes, formulas) and builds the tables in one database transaction.

export const MAX_IMPORT_TABLES = 30;
export const MAX_IMPORT_ROWS = 50_000;
export const MAX_IMPORT_FIELDS = 100;

export type PlanFieldType = 'TEXT' | 'NUMBER' | 'MONEY' | 'DATE' | 'CHOICE' | 'TICK' | 'AUTO' | 'LINK' | 'FORMULA' | 'LOOKUP' | 'ROLLUP';

export interface PlanField {
  key: string;
  name: string;
  type: PlanFieldType;
  options?: string[];
  prefix?: string;
  // LINK: the table (by name) whose first text column names the rows; names in the cells are matched to it
  linkTo?: string;
  multiple?: boolean;
  formula?: string;
  // LOOKUP: the key of a LINK field of this table and the name of a column of the table it links to
  lookup?: { link: string; field: string };
  // ROLLUP: add up a column of another table that links here
  rollup?: { from: string; via: string; field: string; how: string };
}

export type PlanValue = string | number | boolean | null | string[];

export interface PlanRule {
  amount: string;
  date?: string | null;
  direction: 'IN' | 'OUT';
  when: { field: string; op: string; value?: string | string[] }[];
  description?: string;
}

export interface PlanTable {
  name: string;
  color?: string;
  fields: PlanField[];
  // one object per row, keyed by field key; `_number` keeps a row's own number (LS-0002 stays 2)
  rows: Record<string, PlanValue>[];
  // the value the file saved for each worked-out column, per row, to check our own result against
  expected?: Record<string, (string | number | boolean | null)[]>;
  fnRows?: { label: string; cells: Record<string, { fn: FnKind; formula?: string }> }[];
  rule?: PlanRule;
  // more rules for the same table (up to 3), e.g. one for money in and one for money out
  extraRules?: PlanRule[];
}

export interface ImportPlan {
  importBatchId?: string;
  tables: PlanTable[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const TYPES: PlanFieldType[] = ['TEXT', 'NUMBER', 'MONEY', 'DATE', 'CHOICE', 'TICK', 'AUTO', 'LINK', 'FORMULA', 'LOOKUP', 'ROLLUP'];
const KEY = /^[A-Za-z0-9_:.-]{1,40}$/;

export function checkPlan(raw: unknown): ImportPlan {
  if (!isObj(raw) || !Array.isArray(raw.tables)) throw new ValueError('The import has no tables.');
  if (raw.tables.length === 0) throw new ValueError('Choose at least one table to import.');
  if (raw.tables.length > MAX_IMPORT_TABLES) throw new ValueError(`An import can make up to ${MAX_IMPORT_TABLES} tables.`);
  let totalRows = 0;
  const names = new Set<string>();
  const tables = raw.tables.map((t, ti): PlanTable => {
    if (!isObj(t)) throw new ValueError(`Table ${ti + 1} looks wrong.`);
    const name = checkTableName(String(t.name ?? ''));
    if (names.has(name.toLowerCase())) throw new ValueError(`Two tables are called “${name}”.`);
    names.add(name.toLowerCase());
    const where = `Table “${name}”`;
    if (!Array.isArray(t.fields) || t.fields.length === 0) throw new ValueError(`${where} has no columns.`);
    if (t.fields.length > MAX_IMPORT_FIELDS) throw new ValueError(`${where} has more than ${MAX_IMPORT_FIELDS} columns.`);
    const keys = new Set<string>();
    const fieldNames = new Set<string>();
    const fields = t.fields.map((f): PlanField => {
      if (!isObj(f)) throw new ValueError(`${where} has a column that looks wrong.`);
      const key = String(f.key ?? '');
      if (!KEY.test(key) || keys.has(key)) throw new ValueError(`${where}: a column key is missing or repeated.`);
      keys.add(key);
      const fname = checkFieldName(String(f.name ?? ''));
      if (fieldNames.has(fname.toLowerCase())) throw new ValueError(`${where} has two columns called “${fname}”.`);
      fieldNames.add(fname.toLowerCase());
      const type = String(f.type) as PlanFieldType;
      if (!TYPES.includes(type)) throw new ValueError(`${where}: “${fname}” has a column type that is not available.`);
      const out: PlanField = { key, name: fname, type };
      if (type === 'CHOICE') out.options = (Array.isArray(f.options) ? f.options : []).filter((o): o is string => typeof o === 'string' && o.trim() !== '' && o.length <= 100).slice(0, 100);
      if (type === 'AUTO') out.prefix = typeof f.prefix === 'string' ? f.prefix.slice(0, 10) : '';
      if (type === 'LINK') {
        out.linkTo = String(f.linkTo ?? '');
        out.multiple = f.multiple === true;
      }
      if (type === 'FORMULA') {
        out.formula = String(f.formula ?? '');
        try {
          parseFormula(out.formula);
        } catch (e) {
          throw new ValueError(`${where}: the formula of “${fname}” can’t be read (${e instanceof Error ? e.message : 'unknown'}).`);
        }
      }
      if (type === 'LOOKUP') {
        const l = isObj(f.lookup) ? f.lookup : {};
        out.lookup = { link: String(l.link ?? ''), field: String(l.field ?? '') };
      }
      if (type === 'ROLLUP') {
        const r = isObj(f.rollup) ? f.rollup : {};
        const how = String(r.how ?? 'sum');
        out.rollup = { from: String(r.from ?? ''), via: String(r.via ?? ''), field: String(r.field ?? ''), how: ROLLUP_HOW.includes(how) ? how : 'sum' };
      }
      return out;
    });
    const rows = Array.isArray(t.rows) ? t.rows : [];
    totalRows += rows.length;
    if (totalRows > MAX_IMPORT_ROWS) throw new ValueError(`An import can hold up to ${MAX_IMPORT_ROWS.toLocaleString('en-US')} rows.`);
    const plan: PlanTable = { name, color: typeof t.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(t.color) ? t.color : undefined, fields, rows: rows.map((r) => (isObj(r) ? (r as Record<string, PlanValue>) : {})) };
    if (isObj(t.expected)) {
      plan.expected = {};
      for (const [k, list] of Object.entries(t.expected)) if (keys.has(k) && Array.isArray(list)) plan.expected[k] = list.slice(0, rows.length) as (string | number | boolean | null)[];
    }
    if (Array.isArray(t.fnRows)) {
      plan.fnRows = t.fnRows.slice(0, 6).map((r, i) => {
        const row = isObj(r) ? r : {};
        const cells: Record<string, { fn: FnKind; formula?: string }> = {};
        for (const [k, spec] of Object.entries(isObj(row.cells) ? row.cells : {})) {
          if (!keys.has(k) || !isObj(spec) || !FN_KIND_LIST.includes(spec.fn as FnKind)) continue;
          if (spec.fn === 'formula') {
            const formula = String(spec.formula ?? '');
            try {
              parseFormula(formula);
            } catch {
              continue; // a function row cell we cannot read is left out (the report says so on the web side)
            }
            cells[k] = { fn: 'formula', formula };
          } else cells[k] = { fn: spec.fn as FnKind };
        }
        return { label: String(row.label ?? `Row ${i + 1}`).slice(0, 40) || `Row ${i + 1}`, cells };
      });
    }
    const parseRule = (r: Record<string, unknown>): PlanRule => {
      if (r.direction !== 'IN' && r.direction !== 'OUT') throw new ValueError(`${where}: the rule needs Money in or Money out.`);
      const when = (Array.isArray(r.when) ? r.when : []).slice(0, 5).filter(isObj).map((w) => {
        const op = String(w.op);
        if (!(FILTER_OPS as readonly string[]).includes(op) || !keys.has(String(w.field))) throw new ValueError(`${where}: a condition of the rule looks wrong.`);
        return { field: String(w.field), op, value: w.value as string | string[] | undefined };
      });
      return { amount: String(r.amount ?? ''), date: r.date ? String(r.date) : null, direction: r.direction, when, description: typeof r.description === 'string' ? r.description.slice(0, 120) : '' };
    };
    if (isObj(t.rule)) plan.rule = parseRule(t.rule);
    if (Array.isArray(t.extraRules)) plan.extraRules = t.extraRules.slice(0, 3).filter(isObj).map(parseRule);
    return plan;
  });
  let importBatchId: string | undefined;
  if (raw.importBatchId !== undefined) {
    if (typeof raw.importBatchId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.importBatchId)) throw new ValueError('importBatchId may only contain letters, digits, - and _ (up to 64).');
    importBatchId = raw.importBatchId;
  }
  return { importBatchId, tables };
}
