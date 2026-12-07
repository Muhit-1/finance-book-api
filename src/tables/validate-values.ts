import type { FieldType } from '../engine/session.js';

// Checks and cleans one value typed into a column. Pure, so it is easy to test.
// The server never trusts the client: the type of the column decides what is allowed.

export class ValueError extends Error {}

export interface FieldSpec {
  id: string;
  name: string;
  type: FieldType;
  config: Record<string, unknown>;
}

export const MAX_TEXT = 4000;
export const MAX_NUMBER = 1_000_000_000_000;
export const DERIVED_TYPES: FieldType[] = ['AUTO', 'LOOKUP', 'ROLLUP', 'FORMULA'];

export type Normalized = { kind: 'plain'; value: string | number | boolean | null } | { kind: 'link'; ids: string[] };

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1900 || y > 2200) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function normalizeValue(field: FieldSpec, raw: unknown): Normalized {
  const where = `“${field.name}”`;
  if (DERIVED_TYPES.includes(field.type)) throw new ValueError(`${where} is worked out for you and can’t be typed in.`);
  if (field.type === 'LINK') {
    if (raw === null || raw === undefined || raw === '') return { kind: 'link', ids: [] };
    const ids = Array.isArray(raw) ? raw : [raw];
    if (!ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64)) throw new ValueError(`${where} must point at rows of the linked table.`);
    const unique = [...new Set(ids as string[])];
    if (unique.length > 1 && field.config.multiple !== true) throw new ValueError(`${where} can link to one row only.`);
    if (unique.length > 200) throw new ValueError(`${where} can link to up to 200 rows.`);
    return { kind: 'link', ids: unique };
  }
  if (raw === null || raw === undefined || raw === '') return { kind: 'plain', value: null };
  switch (field.type) {
    case 'TEXT': {
      if (typeof raw !== 'string') throw new ValueError(`${where} takes text.`);
      if (raw.length > MAX_TEXT) throw new ValueError(`${where} can hold up to ${MAX_TEXT} characters.`);
      return { kind: 'plain', value: raw };
    }
    case 'CHOICE': {
      if (typeof raw !== 'string') throw new ValueError(`${where} takes one of its choices.`);
      const options = Array.isArray(field.config.options) ? (field.config.options as string[]) : [];
      const hit = options.find((o) => o === raw) ?? options.find((o) => o.toLowerCase() === raw.trim().toLowerCase());
      if (hit === undefined) throw new ValueError(`“${raw.slice(0, 40)}” is not one of the choices for ${where}.`);
      return { kind: 'plain', value: hit };
    }
    case 'NUMBER':
    case 'MONEY': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(/[,\s]/g, '')) : NaN;
      if (!Number.isFinite(n)) throw new ValueError(`${where} takes a number.`);
      if (Math.abs(n) > MAX_NUMBER) throw new ValueError(`${where} is too large.`);
      return { kind: 'plain', value: field.type === 'MONEY' ? Math.round((n + Number.EPSILON) * 100) / 100 : Math.round(n * 1e8) / 1e8 };
    }
    case 'DATE': {
      if (typeof raw !== 'string' || !isIsoDate(raw)) throw new ValueError(`${where} takes a date like 2026-10-25.`);
      return { kind: 'plain', value: raw };
    }
    case 'TICK': {
      if (typeof raw !== 'boolean') throw new ValueError(`${where} is a tick box: true or false.`);
      return { kind: 'plain', value: raw };
    }
    default:
      throw new ValueError(`${where} can’t be typed in.`);
  }
}

// Names are used inside formulas ({Name} and Table[Name]), so a few characters are kept out.
export function checkFieldName(name: string): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) throw new ValueError('Give the column a name.');
  if (n.length > 60) throw new ValueError('A column name can be up to 60 characters.');
  if (/[{}[\]]/.test(n)) throw new ValueError('A column name can’t contain { } [ ].');
  return n;
}
export function checkTableName(name: string): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) throw new ValueError('Give the table a name.');
  if (n.length > 60) throw new ValueError('A table name can be up to 60 characters.');
  if (/[{}[\]']/.test(n)) throw new ValueError('A table name can’t contain { } [ ] or an apostrophe.');
  return n;
}
