import type { Prisma } from '../generated/prisma/client.js';
import { dependencyClosure, type FieldModel, type TableModel } from '../engine/session.js';
import { sortRows } from './row-order.js';

type Db = Prisma.TransactionClient;

/** Tables and columns of a business (no rows) in display order. */
export async function loadTableShapes(db: Db, businessId: string): Promise<TableModel[]> {
  const tables = await db.dataTable.findMany({
    where: { businessId, deletedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    include: { fields: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] } },
  });
  return tables.map((t) => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    fields: t.fields.map((f): FieldModel => ({ id: f.id, name: f.name, type: f.type, config: (f.config as Record<string, unknown> | null) ?? {} })),
    rows: [],
  }));
}

/**
 * Loads the rows (with their links) of every table that `rootIds` need in order to be worked out.
 * Mutates and returns `shapes`: tables outside the closure keep empty rows.
 */
export async function loadRowsInto(db: Db, businessId: string, shapes: TableModel[], rootIds: string[]): Promise<{ closure: Set<string> }> {
  const closure = dependencyClosure(shapes, rootIds);
  // tables that already have their rows (an earlier call on the same shapes) are not loaded twice
  const ids = shapes.filter((t) => closure.has(t.id) && t.rows.length === 0 && (t.kind === 'TABLE' || rootIds.includes(t.id))).map((t) => t.id);
  if (!ids.length) return { closure };
  const rows = await db.dataRow.findMany({
    where: { businessId, tableId: { in: ids }, deletedAt: null },
    orderBy: [{ number: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, tableId: true, number: true, position: true, values: true },
  });
  const linkFieldIds = shapes.filter((t) => ids.includes(t.id)).flatMap((t) => t.fields.filter((f) => f.type === 'LINK').map((f) => f.id));
  const links = linkFieldIds.length ? await db.rowLink.findMany({ where: { fieldId: { in: linkFieldIds } }, select: { fieldId: true, fromRowId: true, toRowId: true }, orderBy: { id: 'asc' } }) : [];
  const byRow = new Map<string, Map<string, string[]>>();
  for (const l of links) {
    let m = byRow.get(l.fromRowId);
    if (!m) byRow.set(l.fromRowId, (m = new Map()));
    const list = m.get(l.fieldId);
    if (list) list.push(l.toRowId);
    else m.set(l.fieldId, [l.toRowId]);
  }
  const byTable = new Map(shapes.map((t) => [t.id, t]));
  // rows inserted between two others carry a position; the rest follow their number
  for (const r of sortRows(rows)) {
    const t = byTable.get(r.tableId);
    if (!t) continue;
    const values: Record<string, unknown> = { ...(r.values as Record<string, unknown> | null) };
    const linked = byRow.get(r.id);
    for (const f of t.fields) if (f.type === 'LINK') values[f.id] = linked?.get(f.id) ?? [];
    t.rows.push({ id: r.id, number: r.number, values });
  }
  return { closure };
}
