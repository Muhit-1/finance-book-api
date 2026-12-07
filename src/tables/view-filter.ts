import type { Scalar } from '../engine/formula.js';

// Filters of a saved view (and the search box). Pure: works on already calculated cell values.

export const FILTER_OPS = ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'empty', 'notempty', 'in', 'nin'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export interface ViewFilter {
  fieldId: string;
  op: FilterOp;
  value?: Scalar | Scalar[];
}

const isBlank = (v: Scalar | undefined) => v === null || v === undefined || v === '' || v === false;
const numeric = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v.replace(/[,\s]/g, ''))) ? Number(v.replace(/[,\s]/g, '')) : null);
const text = (v: Scalar | undefined) => (v === null || v === undefined ? '' : String(v)).toLowerCase();

export function matches(cell: Scalar, f: ViewFilter): boolean {
  switch (f.op) {
    case 'empty':
      return isBlank(cell);
    case 'notempty':
      return !isBlank(cell);
    case 'contains':
      return text(cell).includes(text(f.value as Scalar));
    case 'in':
    case 'nin': {
      const list = (Array.isArray(f.value) ? f.value : [f.value as Scalar]).map(text);
      const hit = list.includes(text(cell));
      return f.op === 'in' ? hit : !hit;
    }
    default: {
      const a = numeric(cell);
      const b = numeric(f.value);
      const both = a !== null && b !== null;
      const x: number | string = both ? (a as number) : text(cell);
      const y: number | string = both ? (b as number) : text(f.value as Scalar);
      switch (f.op) {
        case 'eq': return x === y;
        case 'ne': return x !== y;
        case 'gt': return x > y;
        case 'gte': return x >= y;
        case 'lt': return x < y;
        default: return x <= y;
      }
    }
  }
}

export function compareCells(a: Scalar, b: Scalar): number {
  const aBlank = isBlank(a) && a !== false;
  const bBlank = isBlank(b) && b !== false;
  if (aBlank || bBlank) return aBlank === bBlank ? 0 : aBlank ? 1 : -1; // blanks last
  const x = numeric(a);
  const y = numeric(b);
  if (x !== null && y !== null) return x - y;
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
}
