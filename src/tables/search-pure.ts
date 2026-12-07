// Pure helpers for "find in all tables" (kept apart so they are easy to test).

export const MIN_QUERY = 2;
export const MAX_QUERY = 100;
// column types whose typed values are searched (formula, look-up and link columns are worked out, not stored)
export const SEARCHABLE_TYPES = new Set(['TEXT', 'NUMBER', 'MONEY', 'DATE', 'CHOICE']);

/** The text to search for, or null when it is too short to be worth a search. */
export function cleanQuery(raw: unknown): string | null {
  const q = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (q.length < MIN_QUERY) return null;
  return q.slice(0, MAX_QUERY);
}

/** Escapes % _ and \ so a typed percent sign finds a percent sign, not "anything". */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export interface SearchField {
  id: string;
  name: string;
  type: string;
}

export interface RowHit {
  field: string;
  value: string;
  // the row's own name: its first filled text column, else "Row 7"
  title: string;
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

/**
 * Looks at one row's typed values and says which column matched (the database narrows by the raw JSON text,
 * so this is the real check). `fields` must be in column order.
 */
export function matchRow(values: Record<string, unknown>, fields: SearchField[], number: number, q: string): RowHit | null {
  const needle = q.toLowerCase();
  let hit: { field: string; value: string } | null = null;
  for (const f of fields) {
    if (!SEARCHABLE_TYPES.has(f.type)) continue;
    const t = text(values[f.id]);
    if (t !== null && t.toLowerCase().includes(needle)) {
      hit = { field: f.name, value: t.length > 80 ? `${t.slice(0, 80)}…` : t };
      break;
    }
  }
  if (!hit) return null;
  const nameField = fields.find((f) => f.type === 'TEXT' && typeof values[f.id] === 'string' && (values[f.id] as string).trim() !== '');
  const title = nameField ? String(values[nameField.id]).slice(0, 80) : `Row ${number}`;
  return { ...hit, title };
}
