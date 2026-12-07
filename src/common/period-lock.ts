import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

// "The books are closed before this day": nothing dated earlier can be added, changed or removed.
// The owner sets the day (Business.lockedBefore, a plain date). Entry dates are UTC midnight, like everywhere.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDay(d: Date): string {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function lockMessage(lockedBefore: Date): string {
  return `The books are closed before ${formatDay(lockedBefore)}. The owner can change the lock date in Settings.`;
}

export function isLocked(lockedBefore: Date | null | undefined, date: Date | null | undefined): boolean {
  return Boolean(lockedBefore && date && date.getTime() < lockedBefore.getTime());
}

/** throws when `date` falls in the closed period */
export function assertDateOpen(lockedBefore: Date | null | undefined, date: Date | null | undefined): void {
  if (lockedBefore && isLocked(lockedBefore, date)) throw new ConflictException(lockMessage(lockedBefore));
}

export async function lockOf(db: Prisma.TransactionClient | { business: Prisma.TransactionClient['business'] }, businessId: string): Promise<Date | null> {
  const b = await db.business.findUnique({ where: { id: businessId }, select: { lockedBefore: true } });
  return b?.lockedBefore ?? null;
}

/** throws when any of the entries matching `where` is dated in the closed period (run before deleting or moving them) */
export async function assertNoLockedEntries(db: Prisma.TransactionClient, businessId: string, where: Prisma.TransactionWhereInput): Promise<void> {
  const lock = await lockOf(db, businessId);
  if (!lock) return;
  const hit = await db.transaction.findFirst({ where: { AND: [{ businessId }, where, { date: { lt: lock } }] }, select: { id: true } });
  if (hit) throw new ConflictException(lockMessage(lock));
}

/** `YYYY-MM-DD` (or null to open the books again) → the stored date */
export function parseLockDate(value: string | null): Date | null {
  if (value === null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) throw new ConflictException('A lock date looks like 2026-10-01.');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3]) || d.getUTCFullYear() < 2000) {
    throw new ConflictException('That date does not exist.');
  }
  return d;
}
