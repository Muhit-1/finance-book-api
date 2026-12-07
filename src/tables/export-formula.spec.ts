import { columnLetter, sheetNameFor, toExcelFormula, type ExportCtx } from './export-formula.js';

// Orders: A Order no., B Customer, C Subtotal, D Delivery, E Discount, F Total, G Status
// Costs (other sheet): A Item, B Total
const ORDERS = ['Order no.', 'Customer', 'Subtotal', 'Delivery', 'Discount', 'Total', 'Status'];
const COSTS = ['Item', 'Total'];

function ctx(mode: 'row' | 'column', row = 5): ExportCtx {
  const tables: Record<string, { cols: string[]; last: number; sheet: string }> = {
    orders: { cols: ORDERS, last: 4, sheet: 'Orders' },
    costs: { cols: COSTS, last: 7, sheet: 'Cost list' },
  };
  return {
    mode,
    row,
    letter: (table, field) => {
      const t = tables[(table ?? 'orders').toLowerCase()];
      const i = t?.cols.findIndex((c) => c.toLowerCase() === field.toLowerCase()) ?? -1;
      return i < 0 ? undefined : columnLetter(i);
    },
    sheet: (table) => (table === null ? null : tables[table.toLowerCase()]?.sheet),
    rows: (table) => ({ first: 2, last: tables[(table ?? 'orders').toLowerCase()].last }),
  };
}

describe('our formulas written for Excel', () => {
  it('turns column names into cell addresses of the same row', () => {
    expect(toExcelFormula('{Subtotal} + {Delivery} - {Discount}', ctx('row', 5))).toBe('(C5+D5)-E5');
    expect(toExcelFormula('{Subtotal} * 2', ctx('row', 3))).toBe('C3*2');
  });

  it('turns another table’s column into a range on its sheet', () => {
    expect(toExcelFormula('SUM(Costs[Total])', ctx('row'))).toBe("SUM('Cost list'!$B$2:$B$7)");
  });

  it('turns a column in a function row into a range of its own table', () => {
    expect(toExcelFormula('SUMIF({Status}, "Delivered", {Total})', ctx('column'))).toBe('SUMIF($G$2:$G$4,"Delivered",$F$2:$F$4)');
  });

  it('keeps functions, text and comparisons', () => {
    expect(toExcelFormula('IF({Status} = "Paid", {Total}, 0)', ctx('row', 2))).toBe('IF(G2="Paid",F2,0)');
    expect(toExcelFormula('IF({Customer} = "say ""hi""", 1, 2)', ctx('row', 2))).toBe('IF(B2="say ""hi""",1,2)');
    expect(toExcelFormula('ROUND({Total} / 3, 1)', ctx('row', 2))).toBe('ROUND(F2/3,1)');
    expect(toExcelFormula('-{Discount}', ctx('row', 2))).toBe('-E2');
  });

  it('gives CEILING and FLOOR the second argument Excel wants', () => {
    expect(toExcelFormula('CEILING({Total})', ctx('row', 2))).toBe('CEILING(F2,1)');
    expect(toExcelFormula('FLOOR({Total})', ctx('row', 2))).toBe('FLOOR(F2,1)');
  });

  it('says no (null) when it cannot be written: unknown column, unknown table, unknown function, bad text', () => {
    expect(toExcelFormula('{Nope} + 1', ctx('row'))).toBeNull();
    expect(toExcelFormula('SUM(Nowhere[Total])', ctx('row'))).toBeNull();
    expect(toExcelFormula('WOBBLE({Total})', ctx('row'))).toBeNull();
    expect(toExcelFormula('{Total} +', ctx('row'))).toBeNull();
  });
});

describe('column letters and sheet names', () => {
  it('counts A … Z, AA … AZ … ZZ, AAA', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });

  it('makes a sheet name Excel accepts, and keeps names apart', () => {
    const taken = new Set<string>();
    expect(sheetNameFor('Orders / 2026: new?', taken)).toBe('Orders 2026 new');
    expect(sheetNameFor('x'.repeat(40), taken)).toHaveLength(31);
    expect(sheetNameFor('orders 2026 new', taken)).toBe('orders 2026 new (2)');
    expect(sheetNameFor('///', taken)).toBe('Sheet');
  });
});
