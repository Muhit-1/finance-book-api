// Pure parts of "Make a copy": the new tables and columns get new ids, so everything that points at an id
// (links, look-ups, roll-ups, saved views, function rows, posting rules) has to be pointed at the new one.

export type IdMap = Map<string, string>;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const swap = (map: IdMap, v: unknown) => (typeof v === 'string' ? (map.get(v) ?? v) : v);

export interface Maps {
  tables: IdMap;
  fields: IdMap;
}

/** The settings of a column with every id pointed at the copy (an id that is not being copied stays as it is). */
export function remapFieldConfig(type: string, config: unknown, maps: Maps): Obj {
  const c: Obj = isObj(config) ? { ...config } : {};
  if (type === 'LINK') c.targetTableId = swap(maps.tables, c.targetTableId);
  else if (type === 'LOOKUP') {
    c.linkFieldId = swap(maps.fields, c.linkFieldId);
    c.fieldId = swap(maps.fields, c.fieldId);
  } else if (type === 'ROLLUP') {
    c.sourceTableId = swap(maps.tables, c.sourceTableId);
    c.viaFieldId = swap(maps.fields, c.viaFieldId);
    c.fieldId = swap(maps.fields, c.fieldId);
  }
  return c;
}

/**
 * When ONE table is duplicated inside its business, a roll-up that adds up another table's link column that points
 * at the original cannot work for the copy (nothing links to the copy). Those columns are left out.
 */
export function rollupPointsAtOriginal(type: string, config: unknown, originalTableId: string): boolean {
  return type === 'ROLLUP' && isObj(config) && config.sourceTableId !== originalTableId;
}

export function remapView(config: unknown, fields: IdMap): Obj {
  const c: Obj = isObj(config) ? { ...config } : {};
  if (Array.isArray(c.filters)) c.filters = c.filters.map((f) => (isObj(f) ? { ...f, fieldId: swap(fields, f.fieldId) } : f));
  if (isObj(c.sort)) c.sort = { ...c.sort, fieldId: swap(fields, c.sort.fieldId) };
  if (Array.isArray(c.hidden)) c.hidden = c.hidden.map((id) => swap(fields, id));
  if (Array.isArray(c.order)) c.order = c.order.map((id) => swap(fields, id));
  if (isObj(c.widths)) c.widths = Object.fromEntries(Object.entries(c.widths).map(([id, w]) => [fields.get(id) ?? id, w]));
  return c;
}

export function remapRule(config: unknown, fields: IdMap): Obj {
  const c: Obj = isObj(config) ? { ...config } : {};
  c.amountFieldId = swap(fields, c.amountFieldId);
  if (c.dateFieldId) c.dateFieldId = swap(fields, c.dateFieldId);
  if (Array.isArray(c.conditions)) c.conditions = c.conditions.map((x) => (isObj(x) ? { ...x, fieldId: swap(fields, x.fieldId) } : x));
  return c;
}

/** Function rows (totals under a table) live in the table's settings, keyed by column id. */
export function remapSettings(settings: unknown, fields: IdMap): Obj {
  const s: Obj = isObj(settings) ? { ...settings } : {};
  if (Array.isArray(s.fnRows)) {
    s.fnRows = s.fnRows.map((r) => (isObj(r) && isObj(r.cells) ? { ...r, cells: Object.fromEntries(Object.entries(r.cells).map(([id, spec]) => [fields.get(id) ?? id, spec])) } : r));
  }
  return s;
}

/** The typed values of a row, keyed by the copy's column ids (a value of a column that was not copied is dropped). */
export function remapValues(values: unknown, fields: IdMap): Obj {
  const out: Obj = {};
  if (!isObj(values)) return out;
  for (const [id, v] of Object.entries(values)) {
    const to = fields.get(id);
    if (to) out[to] = v;
  }
  return out;
}

/** "Orders copy", then "Orders copy 2", ... that no other table has, within the 60 characters a table name may have. */
export function copyName(existing: string[], base: string): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  const clip = (s: string) => s.slice(0, 60).trimEnd();
  const stem = base.replace(/ copy( \d+)?$/i, '');
  let n = 1;
  for (;;) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`;
    const name = clip(`${stem.slice(0, 60 - suffix.length)}${suffix}`);
    if (!taken.has(name.toLowerCase())) return name;
    n++;
  }
}
