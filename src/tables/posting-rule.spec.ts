import { describe, expect, it } from 'vitest';
import { sheetFixture } from '../engine/formula-cases.js';
import { Session } from '../engine/session.js';
import { checkRuleConfig, desiredEntry, previewRule, type RuleConfig } from './posting-rule.js';
import { ValueError } from './validate-values.js';

const NOW = new Date('2026-10-25T10:00:00Z');
const tables = () => sheetFixture();
const orders = (t = tables()) => t[2];

const deliveredRule: RuleConfig = { amountFieldId: 'otot', dateFieldId: null, direction: 'IN', conditions: [{ fieldId: 'ost', op: 'eq', value: 'Delivered' }], category: '', description: 'Order {Order no.}' };

describe('checkRuleConfig', () => {
  it('accepts a clean rule and fills the blanks', () => {
    expect(checkRuleConfig({ amountFieldId: 'otot', direction: 'IN', conditions: [{ fieldId: 'ost', op: 'eq', value: 'Delivered' }] }, orders())).toEqual({
      amountFieldId: 'otot',
      dateFieldId: null,
      direction: 'IN',
      conditions: [{ fieldId: 'ost', op: 'eq', value: 'Delivered' }],
      category: '',
      description: '',
    });
  });
  it('the amount must be a number-like column; money direction is required', () => {
    expect(() => checkRuleConfig({ amountFieldId: 'ost', direction: 'IN' }, orders())).toThrow('Choose the column that holds the amount');
    expect(() => checkRuleConfig({ amountFieldId: 'otot' }, orders())).toThrow('Choose Money in or Money out');
    expect(() => checkRuleConfig({ amountFieldId: 'otot', direction: 'IN', dateFieldId: 'ost' }, orders())).toThrow('Choose a Date column');
    expect(() => checkRuleConfig({ amountFieldId: 'otot', direction: 'IN', conditions: [{ fieldId: 'zzz', op: 'eq' }] }, orders())).toThrow('looks wrong');
    expect(() => checkRuleConfig({ amountFieldId: 'otot', direction: 'IN', conditions: Array(6).fill({ fieldId: 'ost', op: 'eq' }) }, orders())).toThrow('up to 5');
  });
});

describe('what a row posts', () => {
  const t = tables();
  const s = new Session(t, { today: '2026-10-25' });
  const table = orders(t);
  const row = (id: string) => table.rows.find((r) => r.id === id)!;

  it('a delivered order posts its total as money in', () => {
    const d = desiredEntry(s, table, row('o2'), deliveredRule, NOW);
    expect(d).toEqual({ entry: { date: new Date('2026-10-25T00:00:00Z'), amount: 100, direction: 'IN', memo: 'Order LS-0002' } });
  });
  it('an order that is not delivered posts nothing', () => {
    expect(desiredEntry(s, table, row('o3'), deliveredRule, NOW)).toEqual({ skip: 'condition' });
  });
  it('a total of 0 posts nothing', () => {
    const zero = { id: 'z', number: 9, values: { ost: 'Delivered', osub: 0, odel: 0, odis: 0 } };
    expect(desiredEntry(s, table, zero, deliveredRule, NOW)).toEqual({ skip: 'amount' });
  });
  it('the date comes from a date column; a missing or future date blocks the row', () => {
    const dated = { ...deliveredRule, dateFieldId: 'odate' };
    const run = (odate: string | undefined, id: string) => {
      const t2 = tables();
      t2[2].fields.push({ id: 'odate', name: 'Delivered on', type: 'DATE', config: {} });
      const values: Record<string, unknown> = { osub: 500, odel: 0, odis: 0, ost: 'Delivered' };
      if (odate) values.odate = odate;
      return desiredEntry(new Session(t2), t2[2], { id, number: 8, values }, dated, NOW);
    };
    expect(run('2026-10-10', 'a')).toMatchObject({ entry: { date: new Date('2026-10-10T00:00:00Z'), amount: 500 } });
    expect(run(undefined, 'b')).toEqual({ skip: 'date' });
    expect(run('2026-12-31', 'c')).toEqual({ skip: 'date' });
    expect(run('1999-01-01', 'd')).toEqual({ skip: 'date' });
  });
  it('money out posts the same amount as an expense', () => {
    const out = { ...deliveredRule, direction: 'OUT' as const };
    expect(desiredEntry(s, table, row('o2'), out, NOW)).toMatchObject({ entry: { direction: 'OUT', amount: 100 } });
  });
  it('a worked-out error blocks the row instead of posting a wrong amount', () => {
    const rule = { ...deliveredRule, amountFieldId: 'oloop1' };
    expect(desiredEntry(s, table, row('o2'), rule, NOW)).toEqual({ skip: 'error' });
  });
  it('the description can use any column; unknown names stay as typed; long text is cut', () => {
    const rule = { ...deliveredRule, description: 'Order {Order no.} · {Nope} · {Status}' };
    expect(desiredEntry(s, table, row('o2'), rule, NOW)).toMatchObject({ entry: { memo: 'Order LS-0002 · {Nope} · Delivered' } });
    const long = { ...deliveredRule, description: 'x'.repeat(120) + '{Status}'.repeat(10) };
    const d = desiredEntry(s, table, row('o2'), long, NOW);
    expect('entry' in d && d.entry.memo.length).toBeLessThanOrEqual(190);
  });
  it('conditions can be combined (all must match)', () => {
    const rule = { ...deliveredRule, conditions: [...deliveredRule.conditions, { fieldId: 'otot', op: 'gt' as const, value: 500 }] };
    expect(desiredEntry(s, table, row('o2'), rule, NOW)).toEqual({ skip: 'condition' });
  });
});

describe('previewRule', () => {
  it('says how many rows would post and their total', () => {
    const t = tables();
    const s = new Session(t);
    expect(previewRule(s, t[2], deliveredRule, NOW)).toEqual({ posting: 1, of: 3, total: 100, blocked: 0, blockedRows: [] });
    const all = { ...deliveredRule, conditions: [] };
    expect(previewRule(s, t[2], all, NOW)).toMatchObject({ posting: 3, total: 2400 });
    expect(previewRule(s, t[2], { ...all, direction: 'OUT' }, NOW)).toMatchObject({ posting: 3, total: -2400 });
  });
  it('rows that match but cannot post (no date) are counted as blocked', () => {
    const t = tables();
    t[2].fields.push({ id: 'odate', name: 'Delivered on', type: 'DATE', config: {} });
    const s = new Session(t);
    expect(previewRule(s, t[2], { ...deliveredRule, dateFieldId: 'odate' }, NOW)).toMatchObject({ posting: 0, blocked: 1 });
  });
  it('names the blocked rows: their label, the reason and the amount that is waiting', () => {
    const t = tables();
    t[2].fields.push({ id: 'odate', name: 'Delivered on', type: 'DATE', config: {} });
    const s = new Session(t);
    const pv = previewRule(s, t[2], { ...deliveredRule, dateFieldId: 'odate' }, NOW);
    expect(pv.blocked).toBe(1);
    expect(pv.blockedRows).toHaveLength(1);
    expect(pv.blockedRows[0]).toMatchObject({ rowId: 'o2', reason: 'date', amount: 100 });
    expect(pv.blockedRows[0].label.length).toBeGreaterThan(0);
  });
  it('lists at most 50 blocked rows but counts them all', () => {
    const t = tables();
    t[2].fields.push({ id: 'odate', name: 'Delivered on', type: 'DATE', config: {} });
    for (let i = 0; i < 60; i++) t[2].rows.push({ id: `x${i}`, number: 100 + i, values: { osub: 10, odel: 0, odis: 0, ost: 'Delivered' } });
    const pv = previewRule(new Session(t), t[2], { ...deliveredRule, dateFieldId: 'odate' }, NOW);
    expect(pv.blocked).toBe(61);
    expect(pv.blockedRows).toHaveLength(50);
  });
  it('a rule of a bad config throws a plain message', () => {
    expect(() => checkRuleConfig({}, orders())).toThrow(ValueError);
  });
});
