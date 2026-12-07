import { clip, diffValues, showValue, summarizeChanges } from './describe.js';

describe('audit descriptions', () => {
  const names = new Map([
    ['f1', 'Status'],
    ['f2', 'Total'],
    ['f3', 'Paid'],
  ]);

  it('shows values in plain words', () => {
    expect(showValue(null)).toBe('(empty)');
    expect(showValue('')).toBe('(empty)');
    expect(showValue(true)).toBe('Yes');
    expect(showValue(false)).toBe('No');
    expect(showValue(1250.5)).toBe('1250.5');
    expect(showValue('x'.repeat(100))).toHaveLength(60);
  });

  it('lists only the columns that changed, by name', () => {
    const changes = diffValues(names, { f1: 'Pending', f2: 100 }, { f1: 'Delivered', f2: 100, f3: true });
    expect(changes).toEqual([
      { field: 'Status', from: 'Pending', to: 'Delivered' },
      { field: 'Paid', from: '(empty)', to: 'Yes' },
    ]);
    expect(diffValues(names, { f1: 'A' }, { f1: 'A' })).toEqual([]);
  });

  it('names a column that no longer exists without failing', () => {
    expect(diffValues(new Map(), { gone: 1 }, { gone: 2 })).toEqual([{ field: 'A column', from: '1', to: '2' }]);
  });

  it('keeps summaries short', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ field: `C${i}`, from: 'a', to: 'b' }));
    const text = summarizeChanges(many);
    expect(text).toContain('(+3 more)');
    expect(text.length).toBeLessThanOrEqual(300);
    expect(summarizeChanges([])).toBe('Saved without changes');
    expect(clip('abcdef', 4)).toBe('abc…');
  });
});
