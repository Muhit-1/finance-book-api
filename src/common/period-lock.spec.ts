import { ConflictException } from '@nestjs/common';
import { assertDateOpen, assertNoLockedEntries, isLocked, lockMessage, parseLockDate } from './period-lock.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('period lock', () => {
  it('locks only the days before the lock date', () => {
    const lock = d('2026-10-01');
    expect(isLocked(lock, d('2026-09-30'))).toBe(true);
    expect(isLocked(lock, d('2026-10-01'))).toBe(false);
    expect(isLocked(lock, d('2027-01-01'))).toBe(false);
    expect(isLocked(null, d('2001-01-01'))).toBe(false);
    expect(isLocked(lock, null)).toBe(false);
  });

  it('says plainly which day the books are closed before', () => {
    expect(lockMessage(d('2026-10-01'))).toContain('closed before 1 Oct 2026');
    expect(() => assertDateOpen(d('2026-10-01'), d('2026-09-15'))).toThrow(ConflictException);
    expect(() => assertDateOpen(d('2026-10-01'), d('2026-10-15'))).not.toThrow();
    expect(() => assertDateOpen(null, d('2026-09-15'))).not.toThrow();
  });

  it('reads a lock date, or null to open the books', () => {
    expect(parseLockDate('2026-10-01')).toEqual(d('2026-10-01'));
    expect(parseLockDate(null)).toBeNull();
    expect(() => parseLockDate('2026-02-30')).toThrow();
    expect(() => parseLockDate('01/10/2026')).toThrow();
    expect(() => parseLockDate('1999-01-01')).toThrow();
  });

  it('refuses to touch entries dated before the lock, and asks only when a lock exists', async () => {
    const db = { business: { findUnique: vi.fn() }, transaction: { findFirst: vi.fn() } };
    db.business.findUnique.mockResolvedValue({ lockedBefore: null });
    await assertNoLockedEntries(db as never, 'b1', { ruleId: 'r1' });
    expect(db.transaction.findFirst).not.toHaveBeenCalled();

    db.business.findUnique.mockResolvedValue({ lockedBefore: d('2026-10-01') });
    db.transaction.findFirst.mockResolvedValue(null);
    await assertNoLockedEntries(db as never, 'b1', { ruleId: 'r1' });
    expect(db.transaction.findFirst).toHaveBeenCalledWith({ where: { AND: [{ businessId: 'b1' }, { ruleId: 'r1' }, { date: { lt: d('2026-10-01') } }] }, select: { id: true } });

    db.transaction.findFirst.mockResolvedValue({ id: 'tx1' });
    await expect(assertNoLockedEntries(db as never, 'b1', { ruleId: 'r1' })).rejects.toThrow(ConflictException);
  });
});
