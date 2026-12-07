import { ValueError } from './validate-values.js';

// How a column is shown (not what it holds): decimals, date style, alignment, thousands commas.
// Stored in the column's config as `format`; the web reads it, the API only checks it.

export const DATE_FORMATS = ['iso', 'dmy', 'mdy', 'long'] as const;
export const ALIGNS = ['left', 'center', 'right'] as const;

export interface FieldFormat {
  decimals?: number; // 0 to 8
  dateFormat?: (typeof DATE_FORMATS)[number]; // iso 2026-10-25, dmy 25/10/2026, mdy 10/25/2026, long 25 Oct 2026
  align?: (typeof ALIGNS)[number];
  thousands?: boolean; // 1,234.50 or 1234.50
}

const KEYS = ['decimals', 'dateFormat', 'align', 'thousands'];

/** Returns the cleaned format, or undefined when nothing is set. Throws a plain-words ValueError. */
export function cleanFormat(raw: unknown): FieldFormat | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValueError('The format of a column must be a few simple settings.');
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!KEYS.includes(k)) throw new ValueError(`“${k.slice(0, 30)}” is not a format option.`);
  const out: FieldFormat = {};
  if (r.decimals !== undefined && r.decimals !== null) {
    if (typeof r.decimals !== 'number' || !Number.isInteger(r.decimals) || r.decimals < 0 || r.decimals > 8) throw new ValueError('Decimals can be 0 to 8.');
    out.decimals = r.decimals;
  }
  if (r.dateFormat !== undefined && r.dateFormat !== null) {
    if (!(DATE_FORMATS as readonly unknown[]).includes(r.dateFormat)) throw new ValueError('Choose a date style from the list.');
    out.dateFormat = r.dateFormat as FieldFormat['dateFormat'];
  }
  if (r.align !== undefined && r.align !== null) {
    if (!(ALIGNS as readonly unknown[]).includes(r.align)) throw new ValueError('Align left, center or right.');
    out.align = r.align as FieldFormat['align'];
  }
  if (r.thousands !== undefined && r.thousands !== null) {
    if (typeof r.thousands !== 'boolean') throw new ValueError('Thousands commas are on or off.');
    out.thousands = r.thousands;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
