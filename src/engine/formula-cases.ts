// The shared table of formula cases. COPIED IDENTICALLY to finance-books-web/src/lib/engine/
// and run by both repos, so the server and the live preview cannot drift apart.
import type { FieldModel, RowModel, TableModel } from './session.js';

const f = (id: string, name: string, type: FieldModel['type'], config: Record<string, unknown> = {}): FieldModel => ({ id, name, type, config });
const r = (id: string, number: number, values: Record<string, unknown>): RowModel => ({ id, number, values });

/** a small scratch table for single formulas */
export const SCRATCH: TableModel = {
  id: 't_scratch',
  name: 'Scratch',
  kind: 'TABLE',
  fields: [f('a', 'A', 'NUMBER'), f('b', 'B', 'NUMBER'), f('s', 'S', 'TEXT'), f('d', 'D', 'DATE'), f('st', 'Status', 'CHOICE'), f('m', 'Amount', 'MONEY'), f('tk', 'Done', 'TICK')],
  rows: [
    r('s1', 1, { a: 10, b: 4, s: 'Hello', d: '2026-10-25', st: 'Paid', m: 1200.5, tk: true }),
    r('s2', 2, { a: null, b: 2.5, s: '', d: '2026-02-28', st: 'Due', m: 300, tk: false }),
    r('s3', 3, { a: 7, b: 0, s: 'World', d: null, st: 'Paid', m: 99.99, tk: false }),
  ],
};

export interface FormulaCase {
  formula: string;
  /** index of the Scratch row, or null for a whole-column formula */
  row: number | null;
  expect?: number | string | boolean | null;
  /** the plain-words error that must come out */
  error?: string;
}

export const TODAY = '2026-10-25';

export const FORMULA_CASES: FormulaCase[] = [
  // arithmetic, precedence, exact decimals
  { formula: '{A} + {B}', row: 0, expect: 14 },
  { formula: '{A} - {B} * 2', row: 0, expect: 2 },
  { formula: '({A} - {B}) * 2', row: 0, expect: 12 },
  { formula: '{A} / {B}', row: 0, expect: 2.5 },
  { formula: '0.1 + 0.2', row: 0, expect: 0.3 },
  { formula: '1.1 * 3', row: 0, expect: 3.3 },
  { formula: '2 ^ 3 ^ 2', row: 0, expect: 512 },
  { formula: '-{A} + 15', row: 0, expect: 5 },
  { formula: '50%', row: 0, expect: 0.5 },
  { formula: '{A} + {B}', row: 1, expect: 2.5 },
  { formula: '{A} / {B}', row: 2, error: 'Can’t divide by 0.' },
  { formula: '{S} + 1', row: 0, error: '“Hello” is text, not a number.' },
  // text and comparisons
  { formula: '{S} & " " & {Status}', row: 0, expect: 'Hello Paid' },
  { formula: '{Status} = "paid"', row: 0, expect: true },
  { formula: '{Status} <> "Paid"', row: 1, expect: true },
  { formula: '{S} = ""', row: 1, expect: true },
  { formula: '{A} >= 10', row: 0, expect: true },
  { formula: '{A} < {B}', row: 2, expect: false },
  // logic
  { formula: 'IF({A} > 5, "big", "small")', row: 0, expect: 'big' },
  { formula: 'IF({A} > 5, "big", "small")', row: 1, expect: 'small' },
  { formula: 'IF({Done}, 1, 0)', row: 0, expect: 1 },
  { formula: 'IF({A} > 100, 1)', row: 0, expect: false },
  { formula: 'IFS({A} > 100, "huge", {A} > 5, "big", TRUE, "small")', row: 0, expect: 'big' },
  { formula: 'SWITCH({Status}, "Paid", 1, "Due", 2, 0)', row: 1, expect: 2 },
  { formula: 'AND({A} > 5, {B} < 5)', row: 0, expect: true },
  { formula: 'OR({A} > 50, {B} > 50)', row: 0, expect: false },
  { formula: 'NOT({Done})', row: 1, expect: true },
  { formula: 'IFERROR({A} / {B}, 0)', row: 2, expect: 0 },
  { formula: 'IFERROR({A} / {B}, 0)', row: 0, expect: 2.5 },
  { formula: 'ISBLANK({A})', row: 1, expect: true },
  // numbers
  { formula: 'ROUND(2.345, 2)', row: 0, expect: 2.35 },
  { formula: 'ROUND({Amount} / 3, 1)', row: 0, expect: 400.2 },
  { formula: 'ABS(-4.5)', row: 0, expect: 4.5 },
  { formula: 'FLOOR(2.9) + CEILING(2.1)', row: 0, expect: 5 },
  { formula: 'MOD(10, 3)', row: 0, expect: 1 },
  { formula: 'MOD(-1, 3)', row: 0, expect: 2 },
  { formula: 'MAX({A}, {B}, 7)', row: 0, expect: 10 },
  { formula: 'MIN({A}, {B})', row: 0, expect: 4 },
  { formula: 'SUM({A}, {B}, 1)', row: 0, expect: 15 },
  { formula: 'AVERAGE(2, 4, 9)', row: 0, expect: 5 },
  // whole columns (function rows)
  { formula: 'SUM({A})', row: null, expect: 17 },
  { formula: 'SUM({Amount})', row: null, expect: 1600.49 },
  { formula: 'AVERAGE({B})', row: null, expect: 2.16666667 },
  { formula: 'COUNT({A})', row: null, expect: 2 },
  { formula: 'COUNTA({S})', row: null, expect: 2 },
  { formula: 'MAX({Amount})', row: null, expect: 1200.5 },
  { formula: 'SUMIF({Status}, "Paid", {Amount})', row: null, expect: 1300.49 },
  { formula: 'SUMIF({A}, ">5", {Amount})', row: null, expect: 1300.49 },
  { formula: 'SUMIF({Status}, "<>Paid", {Amount})', row: null, expect: 300 },
  { formula: 'SUMIFS({Amount}, {Status}, "Paid", {A}, ">8")', row: null, expect: 1200.5 },
  { formula: 'COUNTIF({Status}, "paid")', row: null, expect: 2 },
  { formula: 'COUNTIFS({Status}, "Paid", {Done}, TRUE)', row: null, expect: 1 },
  { formula: 'AVERAGEIF({Status}, "Paid", {A})', row: null, expect: 8.5 },
  { formula: 'Scratch[Amount]', row: 0, error: 'This gives a whole column. Wrap it in SUM( ), AVERAGE( ) …' },
  { formula: '{A} + SUM({B})', row: null, error: 'A whole column can only go inside a function such as SUM( ).' },
  { formula: 'SUM(Scratch[A]) + {A}', row: 0, expect: 27 },
  { formula: 'SUM(Nope[A])', row: 0, error: 'There is no table called “Nope”.' },
  { formula: 'SUM(Scratch[Zed])', row: 0, error: 'There is no column called “Zed” in Scratch.' },
  // text
  { formula: 'CONCAT("a", 1, "b")', row: 0, expect: 'a1b' },
  { formula: 'UPPER({S}) & LOWER("ABC")', row: 0, expect: 'HELLOabc' },
  { formula: 'LEFT({S}, 2) & RIGHT({S}, 3) & MID({S}, 2, 3)', row: 0, expect: 'Helloell' },
  { formula: 'LEN(TRIM("  a   b "))', row: 0, expect: 3 },
  { formula: 'TEXT({Amount}, "#,##0.00")', row: 0, expect: '1,200.50' },
  { formula: 'TEXT({D}, "dd mmm yyyy")', row: 0, expect: '25 Oct 2026' },
  // dates
  { formula: 'YEAR({D}) * 100 + MONTH({D})', row: 0, expect: 202610 },
  { formula: 'DAY({D})', row: 1, expect: 28 },
  { formula: 'DAYS("2026-10-31", {D})', row: 0, expect: 6 },
  { formula: '{D} + 10', row: 0, expect: '2026-11-04' },
  { formula: '"2026-10-25" - "2026-10-20"', row: 0, expect: 5 },
  { formula: 'EOMONTH({D}, 0)', row: 1, expect: '2026-02-28' },
  { formula: 'EOMONTH({D}, 1)', row: 0, expect: '2026-11-30' },
  { formula: 'DATE(2026, 13, 1)', row: 0, expect: '2027-01-01' },
  { formula: 'TODAY()', row: 0, expect: TODAY },
  { formula: 'DAYS(TODAY(), {D})', row: 0, expect: 0 },
  { formula: 'YEAR({S})', row: 0, error: 'YEAR needs a date like 2026-10-25.' },
  // mistakes get plain words
  { formula: '{Nope} + 1', row: 0, error: 'There is no column called “Nope” in Scratch.' },
  { formula: 'FOO(1)', row: 0, error: '“FOO” is not a function I know yet.' },
  { formula: 'A + 1', row: 0, error: '“A” is not a column or a function. Put column names in { }.' },
  { formula: '{A} +', row: 0, error: 'The formula ends too early.' },
  { formula: '({A} + 1', row: 0, error: 'A bracket is missing: )' },
  { formula: '{A', row: 0, error: 'A column name is missing its closing }.' },
  { formula: '"abc', row: 0, error: 'A piece of text is missing its closing quote.' },
  { formula: '{A} # 2', row: 0, error: 'I don’t understand “#”.' },
  { formula: '{A} {B}', row: 0, error: 'There is something extra after the formula: “B”.' },
  { formula: 'IF(1)', row: 0, error: 'IF needs a test and a result: IF(test, yes, no).' },
  { formula: '', row: 0, error: 'Type a formula first.' },
];

/** costs, partners and orders as in the owner's sheet: links, lookups, rollups and formulas working together */
export function sheetFixture(): TableModel[] {
  const partners: TableModel = {
    id: 'tp',
    name: 'Partners',
    kind: 'TABLE',
    fields: [
      f('pn', 'Name', 'TEXT'),
      f('pp', 'Paid so far', 'ROLLUP', { sourceTableId: 'tc', viaFieldId: 'cby', fieldId: 'ct', how: 'sum' }),
      f('pcount', 'Costs paid', 'ROLLUP', { sourceTableId: 'tc', viaFieldId: 'cby', fieldId: 'ct', how: 'count' }),
      f('psh', 'Share %', 'FORMULA', { formula: 'ROUND(IF(SUM(Partners[Paid so far]) = 0, 0, {Paid so far} / SUM(Partners[Paid so far]) * 100), 1)' }),
    ],
    rows: [r('p1', 1, { pn: 'Alex Weber' }), r('p2', 2, { pn: 'Sam Rivera' }), r('p3', 3, { pn: 'Business money' })],
  };
  const C = (id: string, n: number, group: string, item: string, rate: number, months: number, once: number, by: string | null): RowModel =>
    r(id, n, { cg: group, ci: item, cr: rate, cm: months, co: once, cby: by ? [by] : [] });
  const costs: TableModel = {
    id: 'tc',
    name: 'Costs',
    kind: 'TABLE',
    fields: [
      f('cn', 'No.', 'AUTO', { prefix: '#' }),
      f('cg', 'Group', 'TEXT'),
      f('ci', 'Item', 'TEXT'),
      f('cr', 'Monthly rate', 'MONEY'),
      f('cm', 'Months', 'NUMBER'),
      f('co', 'One-time', 'MONEY'),
      f('ct', 'Total', 'FORMULA', { formula: '{Monthly rate} * {Months} + {One-time}' }),
      f('cby', 'Paid by', 'LINK', { targetTableId: 'tp', multiple: false }),
      f('cphone', 'Payer phone', 'LOOKUP', { linkFieldId: 'cby', fieldId: 'pn' }),
      f('cs', 'Status', 'FORMULA', { formula: 'IF({Paid by} = "", "Due", "Paid")' }),
    ],
    rows: [
      C('c1', 1, 'Studio Services', 'Logo design and website design', 0, 0, 7000, null),
      C('c2', 2, 'Studio Services', 'Website dev', 0, 0, 35000, null),
      C('c3', 3, 'Studio Services', 'Maintenance', 7000, 7, 0, null),
      C('c4', 4, 'Studio Services', 'Content', 0, 0, 21000, null),
      C('c5', 5, 'Studio Services', 'Domain and hosting', 1400, 5, 0, null),
      C('c6', 6, 'Product Cost', '1st order', 0, 0, 18316, 'p1'),
      C('c7', 7, 'Product Cost', '2nd order', 0, 0, 17808, 'p1'),
      C('c8', 8, 'Overhead Cost', 'Rent + Utility', 7500, 5, 0, 'p1'),
      C('c9', 9, 'Overhead Cost', 'Transportation and photography', 0, 0, 1050, 'p1'),
      C('c10', 10, 'Overhead Cost', 'Stickers and packages', 0, 0, 5000, 'p1'),
      C('c11', 11, 'Overhead Cost', 'Package test', 0, 0, 380, 'p1'),
      C('c12', 12, 'Overhead Cost', 'Facebook ad', 0, 0, 2200, 'p2'),
    ],
  };
  const orders: TableModel = {
    id: 'to',
    name: 'Orders',
    kind: 'TABLE',
    fields: [
      f('on', 'Order no.', 'AUTO', { prefix: 'LS-' }),
      f('osub', 'Subtotal', 'MONEY'),
      f('odel', 'Delivery', 'MONEY'),
      f('odis', 'Discount', 'MONEY'),
      f('otot', 'Total', 'FORMULA', { formula: '{Subtotal} + {Delivery} - {Discount}' }),
      f('ost', 'Status', 'CHOICE', { options: ['New', 'Delivered'] }),
      f('oloop1', 'Loop A', 'FORMULA', { formula: '{Loop B} + 1' }),
      f('oloop2', 'Loop B', 'FORMULA', { formula: '{Loop A} + 1' }),
    ],
    rows: [
      r('o2', 2, { osub: 100, odel: 0, odis: 0, ost: 'Delivered' }),
      r('o3', 3, { osub: 1300, odel: 100, odis: 0, ost: 'New' }),
      r('o4', 4, { osub: 850, odel: 100, odis: 50, ost: 'New' }),
    ],
  };
  return [partners, costs, orders];
}
