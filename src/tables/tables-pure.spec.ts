import { describe, expect, it } from 'vitest';
import type { FieldModel, TableModel } from '../engine/session.js';
import { checkFormula, checkNewField, validateFieldConfig } from './field-config.js';
import { checkFieldName, checkTableName, isIsoDate, normalizeValue, ValueError, type FieldSpec } from './validate-values.js';
import { compareCells, matches } from './view-filter.js';

const spec = (type: FieldSpec['type'], config: Record<string, unknown> = {}, name = 'Col'): FieldSpec => ({ id: 'f1', name, type, config });

describe('normalizeValue', () => {
  it('cleans numbers and money (whole cents), accepts typed commas', () => {
    expect(normalizeValue(spec('MONEY'), '1,250.456')).toEqual({ kind: 'plain', value: 1250.46 });
    expect(normalizeValue(spec('NUMBER'), 2.5)).toEqual({ kind: 'plain', value: 2.5 });
    expect(normalizeValue(spec('NUMBER'), '0.125')).toEqual({ kind: 'plain', value: 0.125 });
  });
  it('refuses what the column cannot hold, in plain words', () => {
    expect(() => normalizeValue(spec('NUMBER'), 'abc')).toThrow('“Col” takes a number.');
    expect(() => normalizeValue(spec('NUMBER'), 1e15)).toThrow('too large');
    expect(() => normalizeValue(spec('DATE'), '12/05/2026')).toThrow('takes a date');
    expect(() => normalizeValue(spec('DATE'), '2026-02-30')).toThrow('takes a date');
    expect(() => normalizeValue(spec('TICK'), 'yes')).toThrow('tick box');
    expect(() => normalizeValue(spec('TEXT'), 5)).toThrow('takes text');
    expect(() => normalizeValue(spec('TEXT'), 'x'.repeat(4001))).toThrow('4000');
  });
  it('a choice must be one of its options (capitals may differ)', () => {
    const f = spec('CHOICE', { options: ['New', 'Delivered'] });
    expect(normalizeValue(f, 'delivered')).toEqual({ kind: 'plain', value: 'Delivered' });
    expect(() => normalizeValue(f, 'Lost')).toThrow('not one of the choices');
  });
  it('blank clears a cell', () => {
    expect(normalizeValue(spec('TEXT'), '')).toEqual({ kind: 'plain', value: null });
    expect(normalizeValue(spec('DATE'), null)).toEqual({ kind: 'plain', value: null });
    expect(normalizeValue(spec('LINK'), null)).toEqual({ kind: 'link', ids: [] });
  });
  it('a link holds one row unless it is a multiple link', () => {
    expect(normalizeValue(spec('LINK'), 'a')).toEqual({ kind: 'link', ids: ['a'] });
    expect(() => normalizeValue(spec('LINK'), ['a', 'b'])).toThrow('one row only');
    expect(normalizeValue(spec('LINK', { multiple: true }), ['a', 'b', 'a'])).toEqual({ kind: 'link', ids: ['a', 'b'] });
  });
  it('worked-out columns cannot be typed in', () => {
    for (const t of ['FORMULA', 'ROLLUP', 'LOOKUP', 'AUTO'] as const) expect(() => normalizeValue(spec(t), 1)).toThrow('worked out for you');
  });
  it('dates are real calendar days', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('1800-01-01')).toBe(false);
  });
});

describe('names', () => {
  it('keeps out the characters formulas need', () => {
    expect(checkFieldName('  Monthly rate ')).toBe('Monthly rate');
    expect(() => checkFieldName('Total {x}')).toThrow(ValueError);
    expect(() => checkFieldName('')).toThrow('Give the column a name');
    expect(() => checkTableName("Bob's")).toThrow(ValueError);
    expect(checkTableName('Sales 2026')).toBe('Sales 2026');
  });
});

const f = (id: string, name: string, type: FieldModel['type'], config: Record<string, unknown> = {}): FieldModel => ({ id, name, type, config });
const tables = (): TableModel[] => [
  { id: 'tp', name: 'Partners', kind: 'TABLE', fields: [f('pn', 'Name', 'TEXT')], rows: [] },
  { id: 'tc', name: 'Costs', kind: 'TABLE', fields: [f('a', 'Rate', 'MONEY'), f('b', 'Months', 'NUMBER'), f('by', 'Paid by', 'LINK', { targetTableId: 'tp' }), f('t', 'Total', 'FORMULA', { formula: '{Rate} * {Months}' })], rows: [] },
  { id: 'cb', name: 'Cash book', kind: 'LEDGER', fields: [], rows: [] },
];
const cx = (id?: string) => ({ tables: tables(), table: tables()[1], fieldId: id });

describe('column settings', () => {
  it('a link points at one of your own tables', () => {
    expect(validateFieldConfig('LINK', { targetTableId: 'tp', multiple: true }, cx())).toEqual({ targetTableId: 'tp', multiple: true });
    expect(() => validateFieldConfig('LINK', { targetTableId: 'cb' }, cx())).toThrow('not at the Cash book');
    expect(() => validateFieldConfig('LINK', { targetTableId: 'nope' }, cx())).toThrow('Choose the table');
  });
  it('a lookup goes through a link column and shows a column of the target', () => {
    expect(validateFieldConfig('LOOKUP', { linkFieldId: 'by', fieldId: 'pn' }, cx())).toEqual({ linkFieldId: 'by', fieldId: 'pn' });
    expect(() => validateFieldConfig('LOOKUP', { linkFieldId: 'a', fieldId: 'pn' }, cx())).toThrow('which link column');
  });
  it('a rollup counts rows of another table that link here', () => {
    const t = tables();
    const partners = t[0];
    expect(validateFieldConfig('ROLLUP', { sourceTableId: 'tc', viaFieldId: 'by', fieldId: 't', how: 'sum' }, { tables: t, table: partners })).toEqual({ sourceTableId: 'tc', viaFieldId: 'by', fieldId: 't', how: 'sum' });
    expect(() => validateFieldConfig('ROLLUP', { sourceTableId: 'tc', viaFieldId: 'by', fieldId: 't' }, { tables: t, table: t[1] })).toThrow('points at');
  });
  it('choices are cleaned and deduplicated', () => {
    expect(validateFieldConfig('CHOICE', { options: ['New ', 'New', 'Done'] }, cx())).toEqual({ options: ['New', 'Done'] });
    expect(() => validateFieldConfig('CHOICE', { options: [''] }, cx())).toThrow();
  });
  it('a new column needs a unique name and a known type', () => {
    expect(checkNewField('Notes', 'TEXT', cx())).toEqual({ name: 'Notes', type: 'TEXT' });
    expect(() => checkNewField('rate', 'TEXT', cx())).toThrow('already has a column');
    expect(() => checkNewField('X', 'MAGIC', cx())).toThrow('not available');
  });
});

describe('formula checks when saving', () => {
  it('accepts a good formula and explains a missing column', () => {
    expect(() => checkFormula('{Rate} * {Months} + 1', cx())).not.toThrow();
    expect(() => checkFormula('{Nope} + 1', cx())).toThrow('There is no column called “Nope” in Costs.');
    expect(() => checkFormula('SUM(Nowhere[X])', cx())).toThrow('There is no table called “Nowhere”.');
    expect(() => checkFormula('SUM(Partners[Zed])', cx())).toThrow('There is no column called “Zed” in Partners.');
    expect(() => checkFormula('{Rate} +', cx())).toThrow('The formula ends too early.');
  });
  it('refuses a formula that depends on itself, naming the loop', () => {
    expect(() => checkFormula('{Total} + 1', cx('t'))).toThrow('depends on itself (this column → this column)');
  });
  it('refuses a loop through two columns', () => {
    const t = tables();
    t[1].fields.push(f('u', 'Other', 'FORMULA', { formula: '{Total2} + 1' }), f('t2', 'Total2', 'NUMBER'));
    t[1].fields.find((x) => x.id === 't2')!.type = 'FORMULA';
    t[1].fields.find((x) => x.id === 't2')!.config = { formula: '{Other} + 1' };
    expect(() => checkFormula('{Other} + 1', { tables: t, table: t[1], fieldId: 't2' })).toThrow(/depends on itself/);
  });
});

describe('view filters and sorting', () => {
  it('compares numbers as numbers and words without caring about capitals', () => {
    expect(matches('Paid', { fieldId: 'x', op: 'eq', value: 'paid' })).toBe(true);
    expect(matches(1200, { fieldId: 'x', op: 'gt', value: 999 })).toBe(true);
    expect(matches('1,200', { fieldId: 'x', op: 'gte', value: '1200' })).toBe(true);
    expect(matches('Mango bands', { fieldId: 'x', op: 'contains', value: 'BAND' })).toBe(true);
    expect(matches(null, { fieldId: 'x', op: 'empty' })).toBe(true);
    expect(matches('', { fieldId: 'x', op: 'notempty' })).toBe(false);
    expect(matches('New', { fieldId: 'x', op: 'in', value: ['New', 'Shipped'] })).toBe(true);
    expect(matches('Done', { fieldId: 'x', op: 'nin', value: ['New', 'Shipped'] })).toBe(true);
  });
  it('sorts numbers by value, words naturally, blanks last', () => {
    expect([10, 9, null, 100].sort(compareCells)).toEqual([9, 10, 100, null]);
    expect(['b2', 'b10', 'a1', ''].sort(compareCells)).toEqual(['a1', 'b2', 'b10', '']);
  });
});
