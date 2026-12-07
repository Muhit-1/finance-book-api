// "What changed since I last looked?" for a phone that keeps copies of the books. The answer is built from the
// audit log (every change to tables, columns, rows, rules, Cash book entries, imports, sharing and the lock is
// written there in the same transaction as the change), so it is cheap and cannot disagree with what happened.
//
// It says WHAT to fetch again, not the data itself: the app asks for those lists as it always does. Categories,
// cash books, clients and invoices are not audited, so they are never in this feed (`untracked`): the app simply
// fetches them when it opens them, as they are small.

export interface ChangeEvent {
  createdAt: Date;
  action: string;
  tableId: string | null;
}

export interface Reach {
  /** the whole business (owner or a whole-business grant) */
  all: boolean;
  /** else only these tables */
  tableIds: ReadonlySet<string>;
  owner: boolean;
}

export interface ChangesDigest {
  /** pass this back as `since` next time */
  cursor: string;
  /** nothing to compare with yet (no `since`): the app keeps the cursor and fetches as usual */
  first: boolean;
  /** too long ago, or too much happened: fetch everything again */
  reset: boolean;
  /** a table, column, view or rule was made, changed or removed: fetch the list of tables again */
  structure: boolean;
  /** Cash book entries changed (by hand, by an import, or by a table's rule) */
  cashbook: boolean;
  /** tables whose rows changed, and whether the table itself went to the Trash */
  tables: { id: string; deleted: boolean }[];
  /** who has access changed (owner only) */
  sharing: boolean;
  /** the books were closed or opened */
  lock: boolean;
  untracked: string[];
}

export const UNTRACKED = ['categories', 'accounts', 'clients', 'invoices'];
export const MAX_CHANGE_EVENTS = 1000;
export const MAX_CHANGE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const STRUCTURE = ['table.', 'field.', 'rule.'];

/** Reads a `since` value; null when it is missing or not a date. */
export function parseSince(value: string | undefined): Date | null | 'invalid' {
  if (value === undefined || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 'invalid' : d;
}

export function digestChanges(events: ChangeEvent[], reach: Reach, opts: { since: Date | null; now: Date }): ChangesDigest {
  const base: ChangesDigest = { cursor: opts.now.toISOString(), first: opts.since === null, reset: false, structure: false, cashbook: false, tables: [], sharing: false, lock: false, untracked: UNTRACKED };
  if (opts.since === null) return base;
  if (opts.now.getTime() - opts.since.getTime() > MAX_CHANGE_AGE_MS || events.length > MAX_CHANGE_EVENTS) return { ...base, reset: true };

  const tables = new Map<string, boolean>();
  let newest = opts.since;
  for (const e of events) {
    if (e.createdAt > newest) newest = e.createdAt;
    const inReach = reach.all || (e.tableId !== null && reach.tableIds.has(e.tableId));
    if (e.action.startsWith('access.')) {
      if (reach.owner) base.sharing = true;
      continue;
    }
    if (e.action.startsWith('books.')) {
      if (reach.all) base.lock = true;
      continue;
    }
    if (!inReach) continue;
    if (e.action.startsWith('entry.') || e.action === 'import.create' || e.action === 'import.undo') {
      if (reach.all) base.cashbook = true;
    }
    if (STRUCTURE.some((p) => e.action.startsWith(p))) base.structure = true;
    if (e.action.startsWith('import.')) base.structure = true;
    if (e.tableId) {
      const deleted = e.action === 'table.delete' ? true : e.action === 'table.restore' ? false : (tables.get(e.tableId) ?? false);
      tables.set(e.tableId, deleted);
    }
    // a row posted into the Cash book moves the Cash book too
    if (e.action.startsWith('row.') && reach.all) base.cashbook = true;
  }
  return { ...base, cursor: newest.toISOString(), tables: [...tables].map(([id, deleted]) => ({ id, deleted })) };
}
