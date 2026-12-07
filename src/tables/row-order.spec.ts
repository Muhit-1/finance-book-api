import { planInsert, sortKey, sortRows } from './row-order.js';

describe('sortRows', () => {
  it('orders by position when there is one, else by number', () => {
    const rows = [
      { id: 'a', number: 1, position: null },
      { id: 'b', number: 2, position: null },
      { id: 'c', number: 3, position: 1.5 },
      { id: 'd', number: 4, position: null },
    ];
    expect(sortRows(rows).map((r) => r.id)).toEqual(['a', 'c', 'b', 'd']);
  });
  it('breaks ties by number and does not change the input', () => {
    const rows = [
      { id: 'x', number: 5, position: 2 },
      { id: 'y', number: 2, position: null },
    ];
    expect(sortRows(rows).map((r) => r.id)).toEqual(['y', 'x']);
    expect(rows[0].id).toBe('x');
    expect(sortKey(rows[1])).toBe(2);
  });
});

describe('planInsert', () => {
  it('inserts before the first row', () => {
    expect(planInsert([1, 2, 3], 0)).toEqual({ position: 0, renumberTo: null });
  });
  it('inserts between two rows', () => {
    expect(planInsert([1, 2, 3], 1)).toEqual({ position: 1.5, renumberTo: null });
    expect(planInsert([1, 1.5, 3], 2)).toEqual({ position: 2.25, renumberTo: null });
  });
  it('adds at the bottom with no position', () => {
    expect(planInsert([1, 2, 3], 3)).toEqual({ position: null, renumberTo: null });
    expect(planInsert([], 0)).toEqual({ position: null, renumberTo: null });
    expect(planInsert([1, 2], 99)).toEqual({ position: null, renumberTo: null });
  });
  it('renumbers when the gap is used up', () => {
    const plan = planInsert([1, 1.0000000001, 2], 1);
    expect(plan.renumberTo).toEqual([1, 2, 3]);
    expect(plan.position).toBe(1.5);
  });
  it('can be repeated many times at the same spot', () => {
    let keys = [1, 2];
    for (let i = 0; i < 60; i++) {
      const plan = planInsert(keys, 1);
      if (plan.renumberTo) keys = plan.renumberTo;
      keys = [keys[0], plan.position as number, ...keys.slice(1)];
      expect(keys).toEqual([...keys].sort((a, b) => a - b));
    }
  });
});
