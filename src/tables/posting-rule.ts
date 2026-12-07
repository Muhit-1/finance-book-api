import { roundCents } from '../engine/formula.js';
import type { Session, TableModel, RowModel } from '../engine/session.js';
import { ValueError } from './validate-values.js';
import { FILTER_OPS, matches, type ViewFilter } from './view-filter.js';

// "Posts to Cash book": a rule of a table. The rows that match become locked rows of the
// Cash book (one per row and rule), kept in step by the server. Pure part: reading a rule
// and working out what a row should post. Writing the Cash book entries is PostingEngine's job.

export const MAX_RULES_PER_TABLE = 5;
export const MAX_MEMO = 190;

export interface RuleConfig {
  amountFieldId: string;
  dateFieldId: string | null;
  direction: 'IN' | 'OUT';
  conditions: ViewFilter[];
  // the Cash book category the rows are filed under; empty = "<table> (auto)"
  category: string;
  // "Order {Order no.} · {Customer}"; empty = the row's name
  description: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const AMOUNT_TYPES = ['MONEY', 'NUMBER', 'FORMULA', 'ROLLUP', 'LOOKUP'];
const DATE_TYPES = ['DATE', 'FORMULA', 'LOOKUP'];

export function checkRuleConfig(raw: unknown, table: TableModel): RuleConfig {
  const c = isObj(raw) ? raw : {};
  const amount = table.fields.find((f) => f.id === c.amountFieldId);
  if (!amount || !AMOUNT_TYPES.includes(amount.type)) throw new ValueError('Choose the column that holds the amount (a Money or Number column, or a formula).');
  let dateFieldId: string | null = null;
  if (c.dateFieldId !== undefined && c.dateFieldId !== null && c.dateFieldId !== '') {
    const d = table.fields.find((f) => f.id === c.dateFieldId);
    if (!d || !DATE_TYPES.includes(d.type)) throw new ValueError('Choose a Date column for the date, or leave it empty to use the day the row is saved.');
    dateFieldId = d.id;
  }
  if (c.direction !== 'IN' && c.direction !== 'OUT') throw new ValueError('Choose Money in or Money out.');
  const list = Array.isArray(c.conditions) ? c.conditions : [];
  if (list.length > 5) throw new ValueError('A rule can have up to 5 conditions.');
  const conditions: ViewFilter[] = list.map((x) => {
    if (!isObj(x) || typeof x.fieldId !== 'string' || !table.fields.some((f) => f.id === x.fieldId) || typeof x.op !== 'string' || !(FILTER_OPS as readonly string[]).includes(x.op)) {
      throw new ValueError('A condition of this rule looks wrong.');
    }
    return { fieldId: x.fieldId, op: x.op as ViewFilter['op'], value: x.value as ViewFilter['value'] };
  });
  const category = typeof c.category === 'string' ? c.category.trim() : '';
  if (category.length > 60) throw new ValueError('A category name can be up to 60 characters.');
  const description = typeof c.description === 'string' ? c.description.trim() : '';
  if (description.length > 120) throw new ValueError('A description can be up to 120 characters.');
  return { amountFieldId: amount.id, dateFieldId, direction: c.direction, conditions, category, description };
}

export interface DesiredEntry {
  date: Date;
  amount: number;
  direction: 'IN' | 'OUT';
  memo: string;
}
export type Desired = { entry: DesiredEntry } | { skip: 'condition' | 'amount' | 'date' | 'error' };

const EARLIEST = Date.UTC(2000, 0, 1);
const SLACK_MS = 24 * 60 * 60 * 1000;

function text(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

/** What one row should post, or why it posts nothing. */
export function desiredEntry(session: Session, table: TableModel, row: RowModel, rule: RuleConfig, now: Date = new Date()): Desired {
  for (const cond of rule.conditions) {
    const field = table.fields.find((f) => f.id === cond.fieldId);
    if (!field) continue;
    const cell = session.cell(table, row, field);
    if (cell.error) return { skip: 'error' };
    if (!matches(cell.value, cond)) return { skip: 'condition' };
  }
  const amountField = table.fields.find((f) => f.id === rule.amountFieldId);
  if (!amountField) return { skip: 'amount' };
  const a = session.cell(table, row, amountField);
  if (a.error) return { skip: 'error' };
  const amount = typeof a.value === 'number' ? roundCents(a.value) : NaN;
  if (!(amount > 0)) return { skip: 'amount' };

  let date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (rule.dateFieldId) {
    const df = table.fields.find((f) => f.id === rule.dateFieldId);
    const d = df ? session.cell(table, row, df) : null;
    if (d?.error) return { skip: 'error' };
    if (typeof d?.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.value)) {
      const parsed = new Date(d.value + 'T00:00:00Z');
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() < EARLIEST || parsed.getTime() > now.getTime() + SLACK_MS) return { skip: 'date' };
      date = parsed;
    } else return { skip: 'date' };
  }

  const template = rule.description || `{${table.fields.find((f) => f.type === 'AUTO')?.name ?? displayName(table)}}`;
  const memo = template.replace(/\{([^}]+)\}/g, (m, name: string) => {
    const f = table.fields.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    if (!f) return m;
    const c = session.cell(table, row, f);
    return c.error ? '' : text(c.value);
  });
  return { entry: { date, amount, direction: rule.direction, memo: (memo.trim() || `${table.name} ${row.number}`).slice(0, MAX_MEMO) } };
}

function displayName(table: TableModel): string {
  return table.fields.find((f) => f.type === 'TEXT')?.name ?? table.fields[0]?.name ?? '';
}

/** How many blocked rows the preview names (the count in `blocked` is always complete). */
export const MAX_BLOCKED_ROWS = 50;

export type BlockedRow = { rowId: string; number: number; label: string; reason: 'date' | 'error'; amount: number | null };

/** What a person calls the row: its auto number (LS-0004), else its first text, else "Row 4". */
function rowLabel(session: Session, table: TableModel, row: RowModel): string {
  const f = table.fields.find((x) => x.type === 'AUTO') ?? table.fields.find((x) => x.type === 'TEXT');
  const c = f ? session.cell(table, row, f) : null;
  const t = c && !c.error ? text(c.value).trim() : '';
  return (t || `Row ${row.number}`).slice(0, 60);
}

/** "3 of 4 rows would post, total 5,500.00", plus the rows that match but cannot post and why */
export function previewRule(session: Session, table: TableModel, rule: RuleConfig, now: Date = new Date()) {
  let posting = 0;
  let total = 0;
  let blocked = 0;
  const blockedRows: BlockedRow[] = [];
  const amountField = table.fields.find((f) => f.id === rule.amountFieldId);
  for (const row of table.rows) {
    const d = desiredEntry(session, table, row, rule, now);
    if ('entry' in d) {
      posting++;
      total = roundCents(total + (rule.direction === 'IN' ? d.entry.amount : -d.entry.amount));
    } else if (d.skip === 'date' || d.skip === 'error') {
      blocked++;
      if (blockedRows.length < MAX_BLOCKED_ROWS) {
        const a = amountField ? session.cell(table, row, amountField) : null;
        blockedRows.push({ rowId: row.id, number: row.number, label: rowLabel(session, table, row), reason: d.skip, amount: a && !a.error && typeof a.value === 'number' ? roundCents(a.value) : null });
      }
    }
  }
  return { posting, of: table.rows.length, total, blocked, blockedRows };
}
