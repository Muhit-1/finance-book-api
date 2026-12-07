import { describe, expect, it } from 'vitest';
import { explainFormula, formulaRefs, parseFormula, renameInFormula, FormulaError, MAX_FORMULA_LENGTH } from './formula.js';
import { FORMULA_CASES, SCRATCH, sheetFixture, TODAY } from './formula-cases.js';
import { dependencyClosure, Session } from './session.js';

describe('formula cases (shared with the web app)', () => {
  const session = new Session([SCRATCH], { today: TODAY });
  for (const c of FORMULA_CASES) {
    it(`${c.formula || '(empty)'} on ${c.row === null ? 'the column' : 'row ' + c.row}`, () => {
      const row = c.row === null ? null : SCRATCH.rows[c.row];
      const cell = session.evalFormula(SCRATCH, row, c.formula);
      if (c.error !== undefined) expect(cell.error).toBe(c.error);
      else {
        expect(cell.error).toBeUndefined();
        expect(cell.value).toBe(c.expect);
      }
    });
  }
});

describe('parser', () => {
  it('caches and reuses the same tree for the same text', () => {
    expect(parseFormula('{A} + 1')).toBe(parseFormula('{A} + 1'));
  });
  it('refuses very long and very deep formulas', () => {
    expect(() => parseFormula('1+'.repeat(MAX_FORMULA_LENGTH))).toThrow(FormulaError);
    expect(() => parseFormula('('.repeat(60) + '1' + ')'.repeat(60))).toThrow('nested too deeply');
  });
  it('never runs code: nothing but the whitelist is callable', () => {
    for (const bad of ['constructor(1)', 'process(1)', 'alert(1)', 'eval("1")', '__proto__(1)']) {
      const cell = new Session([SCRATCH]).evalFormula(SCRATCH, SCRATCH.rows[0], bad);
      expect(cell.error).toMatch(/not a function I know yet/);
    }
  });
  it('knows what a formula refers to', () => {
    expect(formulaRefs("{A} + SUM(Costs[Total]) + 'Cash book'[Money in]")).toEqual({
      fields: ['A'],
      tables: [
        { table: 'Costs', field: 'Total' },
        { table: 'Cash book', field: 'Money in' },
      ],
    });
  });
  it('writes a formula in everyday words', () => {
    expect(explainFormula('{Monthly rate} * {Months} + {One-time}')).toBe('Monthly rate × Months + One-time');
    expect(explainFormula('SUM(Costs[Total]) / 2')).toBe('SUM(all “Total” in Costs) ÷ 2');
  });
});

describe('renames keep formulas working', () => {
  it('rewrites a renamed column in its own table and in other tables', () => {
    expect(renameInFormula('{Subtotal} + SUM(Orders[Subtotal])', { field: { table: 'Orders', from: 'Subtotal', to: 'Net' } }, 'Orders')).toBe('{Net} + SUM(Orders[Net])');
    expect(renameInFormula('{Subtotal} + SUM(Orders[Subtotal])', { field: { table: 'Orders', from: 'Subtotal', to: 'Net' } }, 'Costs')).toBe('{Subtotal} + SUM(Orders[Net])');
  });
  it('rewrites a renamed table', () => {
    expect(renameInFormula('SUM(Orders[Total])', { table: { from: 'Orders', to: 'Sales 2026' } }, 'Costs')).toBe("SUM('Sales 2026'[Total])");
    expect(parseFormula("SUM('Sales 2026'[Total])")).toBeTruthy();
  });
  it('matches names without caring about capitals', () => {
    expect(renameInFormula('{subtotal}', { field: { table: null, from: 'Subtotal', to: 'Net' } }, 'Orders')).toBe('{Net}');
  });
});

describe('session: links, lookups, rollups and formulas together (the owner\'s sheet)', () => {
  const tables = sheetFixture();
  const s = new Session(tables, { today: TODAY });
  const [partners, costs, orders] = tables;
  const cellOf = (t: typeof costs, rowId: string, fieldId: string) => {
    const row = t.rows.find((r) => r.id === rowId)!;
    return s.cell(t, row, t.fields.find((f) => f.id === fieldId)!);
  };

  it('works out each cost total and status', () => {
    expect(cellOf(costs, 'c3', 'ct').value).toBe(49000);
    expect(cellOf(costs, 'c5', 'ct').value).toBe(7000);
    expect(cellOf(costs, 'c1', 'cs').value).toBe('Due');
    expect(cellOf(costs, 'c6', 'cs').value).toBe('Paid');
  });
  it('shows linked names and looks values up through the link', () => {
    expect(cellOf(costs, 'c6', 'cby').value).toBe('Alex Weber');
    expect(cellOf(costs, 'c6', 'cby').ids).toEqual(['p1']);
    expect(cellOf(costs, 'c12', 'cphone').value).toBe('Sam Rivera');
    expect(cellOf(costs, 'c1', 'cphone').value).toBeNull();
  });
  it('rolls up what each partner paid, with shares that add up', () => {
    expect(cellOf(partners, 'p1', 'pp').value).toBe(80054);
    expect(cellOf(partners, 'p2', 'pp').value).toBe(2200);
    expect(cellOf(partners, 'p3', 'pp').value).toBe(0);
    expect(cellOf(partners, 'p1', 'pcount').value).toBe(6);
    expect(cellOf(partners, 'p1', 'psh').value).toBe(97.3);
    expect(cellOf(partners, 'p2', 'psh').value).toBe(2.7);
  });
  it('function rows: total cost and what is still due', () => {
    const total = costs.fields.find((f) => f.id === 'ct')!;
    expect(s.summary(costs, total, { fn: 'sum' })).toBe(201254);
    expect(s.summary(costs, total, { fn: 'formula', formula: 'SUMIF({Status}, "Due", {Total})' })).toBe(119000);
    expect(s.summary(costs, total, { fn: 'formula', formula: 'SUMIF(Costs[Status], "Paid", Costs[Total])' })).toBe(82254);
    expect(s.summary(costs, total, { fn: 'max' })).toBe(49000);
    expect(s.summary(costs, total, { fn: 'count' })).toBe(12);
    expect(s.summary(costs, total, { fn: 'last' })).toBe(2200);
  });
  it('orders: totals and a delivered-only function row', () => {
    const total = orders.fields.find((f) => f.id === 'otot')!;
    expect(cellOf(orders, 'o4', 'otot').value).toBe(900);
    expect(s.summary(orders, total, { fn: 'formula', formula: 'SUMIF({Status}, "Delivered", {Total})' })).toBe(100);
  });
  it('auto numbers carry the prefix', () => {
    expect(cellOf(orders, 'o2', 'on').value).toBe('LS-0002');
    expect(cellOf(costs, 'c12', 'cn').value).toBe('#0012');
  });
  it('a formula that depends on itself is an error, not an endless loop', () => {
    expect(cellOf(orders, 'o2', 'oloop1').error).toBe('This formula depends on itself.');
  });
  it('one bad cell shows its own error and leaves the others alone', () => {
    expect(cellOf(orders, 'o3', 'otot').value).toBe(1400);
  });
  it('a deleted link target is reported in plain words', () => {
    const broken = sheetFixture();
    broken[1].fields.find((f) => f.id === 'cby')!.config.targetTableId = 'gone';
    const bs = new Session(broken);
    const row = broken[1].rows[5];
    expect(bs.cell(broken[1], row, broken[1].fields.find((f) => f.id === 'cby')!).error).toMatch(/was deleted/);
  });
  it('evaluates each pure aggregate once per request, not once per row', () => {
    const many = sheetFixture();
    for (let i = 0; i < 2000; i++) many[0].rows.push({ id: 'x' + i, number: 10 + i, values: { pn: 'P' + i } });
    const ms = new Session(many);
    const t0 = Date.now();
    for (const r of many[0].rows) ms.cell(many[0], r, many[0].fields.find((f) => f.id === 'psh')!);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('dependency closure', () => {
  it('follows links, rollups, lookups and table references', () => {
    const tables = sheetFixture();
    expect([...dependencyClosure(tables, ['tp'])].sort()).toEqual(['tc', 'tp']);
    expect([...dependencyClosure(tables, ['to'])].sort()).toEqual(['to']);
    expect([...dependencyClosure(tables, ['tc'])].sort()).toEqual(['tc', 'tp']);
  });
});
