import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { formatDay, parseLockDate } from '../common/period-lock.js';
import { AccessPermission, DataTableKind } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const TRASH_DAYS = 30;
const TRASH_LIST_LIMIT = 200;

// Things that make the books trustworthy: the lock date and the Trash.
@Injectable()
export class TrustService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly audit: AuditService,
  ) {}

  /** Only the owner closes (or opens) the books. */
  async setLock(ownerId: string, businessId: string, lockedBefore: string | null) {
    await this.businessService.findOneForOwner(ownerId, businessId);
    let date: Date | null;
    try {
      date = parseLockDate(lockedBefore);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'That date does not work.');
    }
    return this.prisma.$transaction(async (db) => {
      await db.business.update({ where: { id: businessId }, data: { lockedBefore: date } });
      await this.audit.record(db, { businessId, userId: ownerId, action: 'books.lock', summary: date ? `Closed the books before ${formatDay(date)}` : 'Opened the books again (no lock date)' });
      return { lockedBefore: date ? date.toISOString().slice(0, 10) : null };
    });
  }

  private cutoff(): Date {
    return new Date(Date.now() - TRASH_DAYS * 24 * 60 * 60 * 1000);
  }

  /** What was deleted in the last 30 days (older things are removed for good as the Trash is opened). */
  async trash(userId: string, businessId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const cutoff = this.cutoff();
    await this.prisma.$transaction(async (db) => {
      await db.dataRow.deleteMany({ where: { businessId, deletedAt: { lt: cutoff } } });
      await db.dataTable.deleteMany({ where: { businessId, deletedAt: { lt: cutoff } } });
      await db.dataField.deleteMany({ where: { table: { businessId }, deletedAt: { lt: cutoff } } });
    });

    const tables = await this.prisma.dataTable.findMany({
      where: { businessId, kind: DataTableKind.TABLE, deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
      take: TRASH_LIST_LIMIT,
      select: { id: true, name: true, deletedAt: true },
    });
    const fields = await this.prisma.dataField.findMany({
      where: { deletedAt: { not: null }, table: { businessId, deletedAt: null } },
      orderBy: { deletedAt: 'desc' },
      take: TRASH_LIST_LIMIT,
      select: { id: true, name: true, tableId: true, deletedAt: true, table: { select: { name: true } } },
    });
    const rows = await this.prisma.dataRow.findMany({
      where: { businessId, deletedAt: { not: null }, table: { deletedAt: null } },
      orderBy: { deletedAt: 'desc' },
      take: TRASH_LIST_LIMIT,
      select: { id: true, number: true, values: true, tableId: true, deletedAt: true, table: { select: { name: true, fields: { where: { deletedAt: null }, orderBy: { position: 'asc' }, select: { id: true, name: true } } } } },
    });
    return {
      days: TRASH_DAYS,
      tables: tables.map((t) => ({ id: t.id, name: t.name, deletedAt: t.deletedAt })),
      fields: fields.map((f) => ({ id: f.id, name: f.name, tableId: f.tableId, tableName: f.table.name, deletedAt: f.deletedAt })),
      rows: rows.map((r) => {
        const values = (r.values ?? {}) as Record<string, unknown>;
        // a few of the row's own values, in column order, so it can be recognised
        const preview = r.table.fields
          .map((f) => values[f.id])
          .filter((v) => v !== undefined && v !== null && v !== '')
          .slice(0, 3)
          .map((v) => String(v).slice(0, 40))
          .join(' · ');
        return { id: r.id, number: r.number, tableId: r.tableId, tableName: r.table.name, preview, deletedAt: r.deletedAt };
      }),
    };
  }
}
