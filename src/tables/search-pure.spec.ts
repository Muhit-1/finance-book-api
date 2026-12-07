import { cleanQuery, escapeLike, matchRow } from './search-pure.js';

const fields = [
  { id: 'f1', name: 'Customer', type: 'TEXT' },
  { id: 'f2', name: 'Total', type: 'FORMULA' },
  { id: 'f3', name: 'Phone', type: 'TEXT' },
  { id: 'f4', name: 'Status', type: 'CHOICE' },
  { id: 'f5', name: 'Qty', type: 'NUMBER' },
];

describe('cleanQuery', () => {
  it('needs two characters and squeezes spaces', () => {
    expect(cleanQuery('a')).toBeNull();
    expect(cleanQuery('   ')).toBeNull();
    expect(cleanQuery(undefined)).toBeNull();
    expect(cleanQuery('  nila   akter ')).toBe('nila akter');
  });
  it('caps the length', () => {
    expect(cleanQuery('x'.repeat(300))?.length).toBe(100);
  });
});

describe('escapeLike', () => {
  it('makes % and _ ordinary characters', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});

describe('matchRow', () => {
  it('finds a text value and names the row by its first text column', () => {
    const hit = matchRow({ f1: 'Nila Berg', f3: '01711' }, fields, 3, 'berg');
    expect(hit).toEqual({ field: 'Customer', value: 'Nila Berg', title: 'Nila Berg' });
  });
  it('is not case sensitive and reads numbers', () => {
    expect(matchRow({ f1: 'Kabir', f5: 25 }, fields, 1, '25')?.field).toBe('Qty');
    expect(matchRow({ f1: 'KABIR' }, fields, 1, 'kab')?.value).toBe('KABIR');
  });
  it('falls back to "Row n" when no text column is filled', () => {
    expect(matchRow({ f4: 'Delivered' }, fields, 7, 'deliv')).toEqual({ field: 'Status', value: 'Delivered', title: 'Row 7' });
  });
  it('ignores column ids, worked-out columns and misses', () => {
    // the database may match the id of a column inside the stored JSON text; the real check says no
    expect(matchRow({ f1: 'Nila' }, fields, 1, 'f1')).toBeNull();
    expect(matchRow({ f2: 'Nila' }, fields, 1, 'nila')).toBeNull();
    expect(matchRow({ f1: 'Nila' }, fields, 1, 'zzz')).toBeNull();
  });
  it('shortens a long value', () => {
    const hit = matchRow({ f1: `needle ${'x'.repeat(200)}` }, fields, 1, 'needle');
    expect(hit?.value.length).toBeLessThanOrEqual(81);
  });
});
