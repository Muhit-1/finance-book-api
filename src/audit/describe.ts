// Plain-words descriptions of what a change did, for the activity list and a row's history.

export interface Change {
  field: string;
  from: string;
  to: string;
}

const MAX_VALUE = 60;
const MAX_SUMMARY = 300;

export function showValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '(empty)';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const s = String(v);
  return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE - 1)}…` : s;
}

/** the columns whose stored value differs, named by column (so the history reads right after a column is renamed or deleted) */
export function diffValues(names: Map<string, string>, before: Record<string, unknown>, after: Record<string, unknown>): Change[] {
  const out: Change[] = [];
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const id of ids) {
    const a = before[id] ?? null;
    const b = after[id] ?? null;
    if (a === b || JSON.stringify(a) === JSON.stringify(b)) continue;
    out.push({ field: names.get(id) ?? 'A column', from: showValue(a), to: showValue(b) });
  }
  return out;
}

export function summarizeChanges(changes: Change[]): string {
  if (changes.length === 0) return 'Saved without changes';
  const text = changes
    .slice(0, 4)
    .map((c) => `${c.field}: ${c.from} → ${c.to}`)
    .join('; ');
  const more = changes.length > 4 ? ` (+${changes.length - 4} more)` : '';
  return clip(`${text}${more}`);
}

export function clip(s: string, max = MAX_SUMMARY): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
