// Where a row sits in its table. A row made at the bottom has no position and is ordered by its number; a row
// inserted between two others gets a position between theirs, so nothing else has to move. Pure, so it is easy to test.

export interface Ordered {
  number: number;
  position: number | null;
}

export const sortKey = (r: Ordered): number => r.position ?? r.number;

export function sortRows<T extends Ordered>(rows: T[]): T[] {
  return [...rows].sort((a, b) => sortKey(a) - sortKey(b) || a.number - b.number);
}

export interface InsertPlan {
  // null = add at the bottom (the row's number already puts it last)
  position: number | null;
  // when the gap between two rows has become too small: the new position of every existing row, in order
  renumberTo: number[] | null;
}

const MIN_GAP = 1e-6;

/**
 * `keys` are the sort keys of the live rows, in order. `index` is where the new row goes: 0 = before the first row,
 * keys.length = after the last.
 */
export function planInsert(keys: number[], index: number): InsertPlan {
  const n = keys.length;
  const at = Math.min(Math.max(Math.floor(index), 0), n);
  if (at >= n) return { position: null, renumberTo: null };
  if (at === 0) return { position: keys[0] - 1, renumberTo: null };
  const prev = keys[at - 1];
  const next = keys[at];
  if (next - prev < MIN_GAP) {
    // squeeze: give every row a whole number again, then the new row sits halfway between its neighbours
    return { position: at + 0.5, renumberTo: keys.map((_, i) => i + 1) };
  }
  return { position: (prev + next) / 2, renumberTo: null };
}
