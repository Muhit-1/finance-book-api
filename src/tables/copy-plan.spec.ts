import { copyName, remapFieldConfig, remapRule, remapSettings, remapValues, remapView, rollupPointsAtOriginal } from './copy-plan.js';

const maps = { tables: new Map([['t1', 'T1'], ['t2', 'T2']]), fields: new Map([['f1', 'F1'], ['f2', 'F2'], ['f3', 'F3']]) };

describe('remapFieldConfig', () => {
  it('points links, look-ups and roll-ups at the copy', () => {
    expect(remapFieldConfig('LINK', { targetTableId: 't2', multiple: true }, maps)).toEqual({ targetTableId: 'T2', multiple: true });
    expect(remapFieldConfig('LOOKUP', { linkFieldId: 'f1', fieldId: 'f2' }, maps)).toEqual({ linkFieldId: 'F1', fieldId: 'F2' });
    expect(remapFieldConfig('ROLLUP', { sourceTableId: 't1', viaFieldId: 'f3', fieldId: 'f2', how: 'sum' }, maps)).toEqual({ sourceTableId: 'T1', viaFieldId: 'F3', fieldId: 'F2', how: 'sum' });
  });
  it('leaves ids that are not copied (another table of the same business) and other types alone', () => {
    expect(remapFieldConfig('LINK', { targetTableId: 'other' }, maps)).toEqual({ targetTableId: 'other' });
    expect(remapFieldConfig('CHOICE', { options: ['a'], format: { align: 'left' } }, maps)).toEqual({ options: ['a'], format: { align: 'left' } });
    expect(remapFieldConfig('TEXT', null, maps)).toEqual({});
  });
});

describe('rollupPointsAtOriginal', () => {
  it('flags a roll-up that adds up another table', () => {
    expect(rollupPointsAtOriginal('ROLLUP', { sourceTableId: 'costs' }, 'partners')).toBe(true);
    expect(rollupPointsAtOriginal('ROLLUP', { sourceTableId: 'partners' }, 'partners')).toBe(false);
    expect(rollupPointsAtOriginal('FORMULA', { formula: '1' }, 'partners')).toBe(false);
  });
});

describe('remapView, remapRule, remapSettings, remapValues', () => {
  it('rewrites every column id in a saved view', () => {
    const v = remapView({ filters: [{ fieldId: 'f1', op: 'eq', value: 'x' }], sort: { fieldId: 'f2', dir: 'asc' }, hidden: ['f3'], order: ['f2', 'f1'], widths: { f1: 120 } }, maps.fields);
    expect(v).toEqual({ filters: [{ fieldId: 'F1', op: 'eq', value: 'x' }], sort: { fieldId: 'F2', dir: 'asc' }, hidden: ['F3'], order: ['F2', 'F1'], widths: { F1: 120 } });
  });
  it('rewrites a posting rule', () => {
    expect(remapRule({ amountFieldId: 'f1', dateFieldId: 'f2', direction: 'IN', conditions: [{ fieldId: 'f3', op: 'eq', value: 'Delivered' }] }, maps.fields)).toEqual({
      amountFieldId: 'F1',
      dateFieldId: 'F2',
      direction: 'IN',
      conditions: [{ fieldId: 'F3', op: 'eq', value: 'Delivered' }],
    });
    expect(remapRule({ amountFieldId: 'f1', dateFieldId: null, direction: 'OUT', conditions: [] }, maps.fields).dateFieldId).toBeNull();
  });
  it('rewrites function rows', () => {
    expect(remapSettings({ fnRows: [{ id: 'fn1', label: 'Total', cells: { f1: { fn: 'sum' } } }] }, maps.fields)).toEqual({ fnRows: [{ id: 'fn1', label: 'Total', cells: { F1: { fn: 'sum' } } }] });
    expect(remapSettings(null, maps.fields)).toEqual({});
  });
  it('keeps values of copied columns only', () => {
    expect(remapValues({ f1: 'a', gone: 'b', f2: 3 }, maps.fields)).toEqual({ F1: 'a', F2: 3 });
  });
});

describe('copyName', () => {
  it('adds copy, then a number', () => {
    expect(copyName(['Orders'], 'Orders')).toBe('Orders copy');
    expect(copyName(['Orders', 'Orders copy'], 'Orders')).toBe('Orders copy 2');
    expect(copyName(['Orders', 'orders copy', 'Orders copy 2'], 'Orders copy')).toBe('Orders copy 3');
  });
  it('stays within 60 characters', () => {
    const long = 'x'.repeat(60);
    const name = copyName([long], long);
    expect(name.length).toBeLessThanOrEqual(60);
    expect(name.endsWith(' copy')).toBe(true);
  });
});
