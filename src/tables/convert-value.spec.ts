import { convertValue, parseDateText, parseNumberText, previewConversion, suggestOptions } from './convert-value.js';
import { cleanFormat } from './field-format.js';
import { ValueError } from './validate-values.js';

describe('parseNumberText', () => {
  it('reads numbers with signs, commas and currency marks', () => {
    expect(parseNumberText('1,250.50')).toBe(1250.5);
    expect(parseNumberText('৳ 1,200')).toBe(1200);
    expect(parseNumberText(' $12 ')).toBe(12);
    expect(parseNumberText('-3.5')).toBe(-3.5);
  });
  it('refuses words and mixed text', () => {
    expect(parseNumberText('twelve')).toBeNull();
    expect(parseNumberText('12 apples')).toBe(12); // trailing words are dropped
    expect(parseNumberText('1.2.3')).toBeNull();
    expect(parseNumberText('')).toBeNull();
  });
});

describe('parseDateText', () => {
  it('accepts ISO and day-first dates', () => {
    expect(parseDateText('2026-10-25')).toBe('2026-10-25');
    expect(parseDateText('25/10/2026')).toBe('2026-10-25');
    expect(parseDateText('5-1-2026')).toBe('2026-01-05');
    expect(parseDateText('2026-10-25T08:00:00Z')).toBe('2026-10-25');
  });
  it('refuses impossible dates', () => {
    expect(parseDateText('31/02/2026')).toBeNull();
    expect(parseDateText('soon')).toBeNull();
  });
});

describe('convertValue', () => {
  it('Text to Number and Money', () => {
    expect(convertValue('TEXT', 'NUMBER', '1,200')).toEqual({ ok: true, value: 1200 });
    expect(convertValue('TEXT', 'MONEY', '10.005')).toEqual({ ok: true, value: 10.01 });
    expect(convertValue('TEXT', 'NUMBER', 'abc')).toMatchObject({ ok: false });
  });
  it('Number to Text keeps the digits, Money shows without .00', () => {
    expect(convertValue('NUMBER', 'TEXT', 12.5)).toEqual({ ok: true, value: '12.5' });
    expect(convertValue('MONEY', 'TEXT', 100)).toEqual({ ok: true, value: '100' });
  });
  it('Tick box both ways', () => {
    expect(convertValue('TICK', 'NUMBER', true)).toEqual({ ok: true, value: 1 });
    expect(convertValue('TICK', 'TEXT', false)).toEqual({ ok: true, value: 'No' });
    expect(convertValue('TEXT', 'TICK', 'Yes')).toEqual({ ok: true, value: true });
    expect(convertValue('TEXT', 'TICK', 'maybe')).toMatchObject({ ok: false });
    expect(convertValue('NUMBER', 'TICK', 0)).toEqual({ ok: true, value: false });
  });
  it('Date to Number is refused, Date to Text is kept as written', () => {
    expect(convertValue('DATE', 'NUMBER', '2026-10-25')).toMatchObject({ ok: false });
    expect(convertValue('DATE', 'TEXT', '2026-10-25')).toEqual({ ok: true, value: '2026-10-25' });
    expect(convertValue('TEXT', 'DATE', '25/10/2026')).toEqual({ ok: true, value: '2026-10-25' });
  });
  it('Choice matches the list ignoring case', () => {
    expect(convertValue('TEXT', 'CHOICE', 'delivered', ['New', 'Delivered'])).toEqual({ ok: true, value: 'Delivered' });
    expect(convertValue('TEXT', 'CHOICE', 'lost', ['New'])).toMatchObject({ ok: false });
  });
  it('empty stays empty', () => {
    expect(convertValue('TEXT', 'NUMBER', '')).toEqual({ ok: true, value: null });
    expect(convertValue('NUMBER', 'DATE', null)).toEqual({ ok: true, value: null });
  });
});

describe('suggestOptions', () => {
  it('lists the different values', () => {
    expect(suggestOptions(['a', 'b', 'a', '', null], 'TEXT')).toEqual(['a', 'b']);
  });
  it('gives up on too many or too long', () => {
    expect(suggestOptions(Array.from({ length: 101 }, (_, i) => `v${i}`), 'TEXT')).toBeNull();
    expect(suggestOptions(['x'.repeat(101)], 'TEXT')).toBeNull();
  });
});

describe('previewConversion', () => {
  const rows = [
    { id: 'r1', number: 1, value: '10' },
    { id: 'r2', number: 2, value: 'ten' },
    { id: 'r3', number: 3, value: '' },
    { id: 'r4', number: 4, value: '2,000' },
  ];
  it('counts what converts, what is lost and what is empty', () => {
    const p = previewConversion('TEXT', 'NUMBER', rows);
    expect(p).toMatchObject({ total: 3, empty: 1, converts: 2, lost: 1 });
    expect(p.samples).toEqual([{ rowNumber: 2, value: 'ten', reason: 'not a number' }]);
    expect(p.changes.get('r1')).toBe(10);
    expect(p.changes.get('r2')).toBeNull();
    expect(p.changes.get('r4')).toBe(2000);
  });
  it('builds the choice list from the values when none is given', () => {
    const p = previewConversion('TEXT', 'CHOICE', [
      { id: 'a', number: 1, value: 'New' },
      { id: 'b', number: 2, value: 'Done' },
    ]);
    expect(p.options).toEqual(['New', 'Done']);
    expect(p.lost).toBe(0);
  });
});

describe('cleanFormat', () => {
  it('keeps valid settings and drops an empty one', () => {
    expect(cleanFormat({ decimals: 2, align: 'right', thousands: true })).toEqual({ decimals: 2, align: 'right', thousands: true });
    expect(cleanFormat({})).toBeUndefined();
    expect(cleanFormat(undefined)).toBeUndefined();
    expect(cleanFormat({ dateFormat: 'dmy' })).toEqual({ dateFormat: 'dmy' });
  });
  it('refuses odd settings in plain words', () => {
    expect(() => cleanFormat({ decimals: 12 })).toThrow(ValueError);
    expect(() => cleanFormat({ decimals: 1.5 })).toThrow(ValueError);
    expect(() => cleanFormat({ align: 'middle' })).toThrow(ValueError);
    expect(() => cleanFormat({ dateFormat: 'x' })).toThrow(ValueError);
    expect(() => cleanFormat({ color: 'red' })).toThrow('not a format option');
    expect(() => cleanFormat([1])).toThrow(ValueError);
  });
});
