import { isIsoDate, MAX_NUMBER, MAX_TEXT } from './validate-values.js';

// Changing the type of a column ("make this Text column a Number column"): what each existing value becomes.
// Pure, so every rule is a test. A value that cannot convert is reported, never guessed.

export const TYPED_TYPES = ['TEXT', 'NUMBER', 'MONEY', 'DATE', 'CHOICE', 'TICK'] as const;
export type TypedType = (typeof TYPED_TYPES)[number];
export const isTypedType = (t: string): t is TypedType => (TYPED_TYPES as readonly string[]).includes(t);

export type Scalar = string | number | boolean | null;
export type Converted = { ok: true; value: Scalar } | { ok: false; reason: string };

const YES = new Set(['yes', 'y', 'true', '1', 'tick', 'ticked', '✓', '✔', 'x']);
const NO = new Set(['no', 'n', 'false', '0', 'untick', 'unticked']);

/** a number typed as text, with or without a currency sign, spaces or thousands commas */
export function parseNumberText(s: string): number | null {
  const t = s.trim().replace(/[\s,]/g, '').replace(/^[^\d+\-.]+/, '').replace(/[^\d.]+$/, '');
  if (t === '' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && Math.abs(n) <= MAX_NUMBER ? n : null;
}

/** a date typed as text: 2026-10-25, 25/10/2026, 25-10-2026 or 25.10.2026 (day first, as in the rest of the app) */
export function parseDateText(s: string): string | null {
  const t = s.trim();
  if (isIsoDate(t.slice(0, 10)) && (t.length === 10 || /^\d{4}-\d{2}-\d{2}[T ]/.test(t))) return t.slice(0, 10);
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
}

/** the text a value of any typed column is shown as */
export function asText(from: string, raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return raw ? 'Yes' : 'No';
  if (typeof raw === 'number') return from === 'MONEY' ? raw.toFixed(2).replace(/\.00$/, '') : String(raw);
  return String(raw);
}

const round = (to: 'NUMBER' | 'MONEY', n: number) => (to === 'MONEY' ? Math.round((n + Number.EPSILON) * 100) / 100 : Math.round(n * 1e8) / 1e8);

export function convertValue(from: string, to: TypedType, raw: unknown, options: string[] = []): Converted {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  if (from === to && to !== 'CHOICE') return { ok: true, value: raw as Scalar };
  const text = asText(from, raw);
  switch (to) {
    case 'TEXT': {
      if (text === null) return { ok: true, value: null };
      return text.length > MAX_TEXT ? { ok: false, reason: `longer than ${MAX_TEXT} characters` } : { ok: true, value: text };
    }
    case 'NUMBER':
    case 'MONEY': {
      if (typeof raw === 'number') return { ok: true, value: round(to, raw) };
      if (typeof raw === 'boolean') return { ok: true, value: raw ? 1 : 0 };
      if (from === 'DATE') return { ok: false, reason: 'a date is not a number' };
      const n = text === null ? null : parseNumberText(text);
      return n === null ? { ok: false, reason: 'not a number' } : { ok: true, value: round(to, n) };
    }
    case 'DATE': {
      if (typeof raw !== 'string') return { ok: false, reason: 'not a date' };
      const d = parseDateText(raw);
      return d ? { ok: true, value: d } : { ok: false, reason: 'not a date (use 2026-10-25 or 25/10/2026)' };
    }
    case 'TICK': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      const t = (text ?? '').trim().toLowerCase();
      if (YES.has(t)) return { ok: true, value: true };
      if (NO.has(t)) return { ok: true, value: false };
      return { ok: false, reason: 'not yes or no' };
    }
    case 'CHOICE': {
      if (text === null) return { ok: true, value: null };
      const hit = options.find((o) => o === text) ?? options.find((o) => o.toLowerCase() === text.trim().toLowerCase());
      return hit === undefined ? { ok: false, reason: 'not one of the choices' } : { ok: true, value: hit };
    }
  }
}

/** The distinct values of a column as choices, or null when there are too many (or too long) to be a list. */
export function suggestOptions(values: unknown[], from: string): string[] | null {
  const seen = new Set<string>();
  for (const v of values) {
    const t = asText(from, v);
    if (t === null) continue;
    const s = t.trim();
    if (s === '' || s.length > 100) return null;
    seen.add(s);
    if (seen.size > 100) return null;
  }
  return [...seen];
}

export interface Preview {
  total: number; // rows with something in the column
  empty: number; // rows with nothing in it (they stay empty)
  converts: number;
  lost: number; // values that cannot convert
  samples: { rowNumber: number; value: string; reason: string }[];
  options?: string[]; // for a Choice column made without a list: the values found
  // what every row becomes (row id -> new value or null when dropped); only rows that change
  changes: Map<string, Scalar>;
}

export function previewConversion(from: string, to: TypedType, rows: { id: string; number: number; value: unknown }[], options?: string[]): Preview {
  let useOptions = options;
  if (to === 'CHOICE' && !useOptions) {
    useOptions = suggestOptions(rows.map((r) => r.value), from) ?? undefined;
  }
  const out: Preview = { total: 0, empty: 0, converts: 0, lost: 0, samples: [], options: to === 'CHOICE' ? useOptions : undefined, changes: new Map() };
  for (const r of rows) {
    if (r.value === null || r.value === undefined || r.value === '') {
      out.empty++;
      continue;
    }
    out.total++;
    const c = convertValue(from, to, r.value, useOptions ?? []);
    if (c.ok) {
      out.converts++;
      if (c.value !== r.value) out.changes.set(r.id, c.value);
    } else {
      out.lost++;
      out.changes.set(r.id, null);
      if (out.samples.length < 5) out.samples.push({ rowNumber: r.number, value: String(asText(from, r.value)).slice(0, 40), reason: c.reason });
    }
  }
  return out;
}
