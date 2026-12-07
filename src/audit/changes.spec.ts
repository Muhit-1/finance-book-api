import { describe, expect, it } from 'vitest';
import { digestChanges, MAX_CHANGE_AGE_MS, MAX_CHANGE_EVENTS, parseSince, type ChangeEvent, type Reach } from './changes.js';

const NOW = new Date('2026-10-26T12:00:00.000Z');
const SINCE = new Date('2026-10-26T10:00:00.000Z');
const at = (min: number, action: string, tableId: string | null = null): ChangeEvent => ({ createdAt: new Date(SINCE.getTime() + min * 60_000), action, tableId });
const owner: Reach = { all: true, tableIds: new Set(), owner: true };
const editor: Reach = { all: true, tableIds: new Set(), owner: false };
const guest: Reach = { all: false, tableIds: new Set(['t1']), owner: false };

describe('digestChanges', () => {
  it('has nothing to compare on the first call: it only hands out a cursor', () => {
    const d = digestChanges([], owner, { since: null, now: NOW });
    expect(d).toMatchObject({ first: true, reset: false, cursor: NOW.toISOString(), tables: [], structure: false, cashbook: false });
    expect(d.untracked).toEqual(['categories', 'accounts', 'clients', 'invoices']);
  });

  it('says nothing changed when nothing did, and keeps the cursor where it was', () => {
    const d = digestChanges([], owner, { since: SINCE, now: NOW });
    expect(d).toMatchObject({ first: false, reset: false, structure: false, cashbook: false, tables: [], cursor: SINCE.toISOString() });
  });

  it('lists the tables whose rows changed, once each, and moves the cursor to the newest event', () => {
    const d = digestChanges([at(1, 'row.create', 't1'), at(5, 'row.update', 't1'), at(9, 'row.delete', 't2')], owner, { since: SINCE, now: NOW });
    expect(d.tables).toEqual([{ id: 't1', deleted: false }, { id: 't2', deleted: false }]);
    expect(d.cursor).toBe(at(9, 'x').createdAt.toISOString());
    expect(d.structure).toBe(false);
  });

  it('knows the Cash book moved: by hand, by an import, or by a row that posts into it', () => {
    expect(digestChanges([at(1, 'entry.create')], owner, { since: SINCE, now: NOW }).cashbook).toBe(true);
    expect(digestChanges([at(1, 'entry.update')], editor, { since: SINCE, now: NOW }).cashbook).toBe(true);
    expect(digestChanges([at(1, 'import.create')], owner, { since: SINCE, now: NOW })).toMatchObject({ cashbook: true, structure: true });
    expect(digestChanges([at(1, 'row.update', 't1')], owner, { since: SINCE, now: NOW }).cashbook).toBe(true);
  });

  it('says the list of tables changed when a table, column or rule did, and marks deleted and restored tables', () => {
    const d = digestChanges([at(1, 'field.create', 't1'), at(2, 'table.delete', 't2'), at(3, 'rule.update', 't1'), at(4, 'table.delete', 't3'), at(5, 'table.restore', 't3')], owner, { since: SINCE, now: NOW });
    expect(d.structure).toBe(true);
    expect(d.tables).toEqual([{ id: 't1', deleted: false }, { id: 't2', deleted: true }, { id: 't3', deleted: false }]);
  });

  it('tells only the owner about sharing, and only people with the whole business about the lock', () => {
    expect(digestChanges([at(1, 'access.grant')], owner, { since: SINCE, now: NOW }).sharing).toBe(true);
    expect(digestChanges([at(1, 'access.grant')], editor, { since: SINCE, now: NOW }).sharing).toBe(false);
    expect(digestChanges([at(1, 'books.lock')], editor, { since: SINCE, now: NOW }).lock).toBe(true);
    expect(digestChanges([at(1, 'books.lock')], guest, { since: SINCE, now: NOW }).lock).toBe(false);
  });

  it('shows someone who was given one table only that table, never the Cash book or other tables', () => {
    const d = digestChanges([at(1, 'row.update', 't1'), at(2, 'row.update', 't2'), at(3, 'entry.create'), at(4, 'table.rename', 't2'), at(5, 'field.create', 't1')], guest, { since: SINCE, now: NOW });
    expect(d.tables).toEqual([{ id: 't1', deleted: false }]);
    expect(d.cashbook).toBe(false);
    expect(d.structure).toBe(true);
  });

  it('asks for a full refresh when the cursor is too old or too much happened', () => {
    const old = new Date(NOW.getTime() - MAX_CHANGE_AGE_MS - 1000);
    expect(digestChanges([], owner, { since: old, now: NOW }).reset).toBe(true);
    const many = Array.from({ length: MAX_CHANGE_EVENTS + 1 }, (_, i) => at(i % 100, 'row.update', 't1'));
    expect(digestChanges(many, owner, { since: SINCE, now: NOW }).reset).toBe(true);
  });
});

describe('parseSince', () => {
  it('reads a date, treats nothing as first time, and refuses nonsense', () => {
    expect(parseSince(undefined)).toBeNull();
    expect(parseSince('')).toBeNull();
    expect(parseSince('2026-10-26T10:00:00.000Z')).toEqual(SINCE);
    expect(parseSince('yesterday')).toBe('invalid');
  });
});
