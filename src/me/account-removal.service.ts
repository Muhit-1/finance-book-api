import { Injectable, NotFoundException } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Ends an account for good. One implementation for both ways it happens: the person deleting their own account
 * (DELETE /me) and staff removing one from the admin panel. The person's own businesses go with everything in them
 * (entries, invoices, tables, uploaded files) and so does everyone's access to them. Access others gave to this
 * person is simply removed. Nothing owned by someone else is touched.
 */
@Injectable()
export class AccountRemovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businesses: BusinessService,
  ) {}

  /** What removing this person would delete (for the confirmation in the admin panel). Counts only, never content. */
  async impact(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('Account not found');
    const owned = await this.prisma.business.findMany({ where: { ownerId: userId }, select: { id: true } });
    const ids = owned.map((b) => b.id);
    const [tables, entries, invoices, sharedWithOthers, sharedWithPerson] = await Promise.all([
      this.prisma.dataTable.count({ where: { businessId: { in: ids }, deletedAt: null } }),
      this.prisma.transaction.count({ where: { businessId: { in: ids } } }),
      this.prisma.invoice.count({ where: { businessId: { in: ids } } }),
      this.prisma.accessGrant.count({ where: { businessId: { in: ids }, revokedAt: null } }),
      this.prisma.accessGrant.count({ where: { granteeId: userId, revokedAt: null } }),
    ]);
    return { businesses: ids.length, tables, entries, invoices, peopleWithAccess: sharedWithOthers, accessGivenToPerson: sharedWithPerson };
  }

  async remove(userId: string): Promise<{ deleted: true; businesses: number }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Account not found');

    const owned = await this.prisma.business.findMany({ where: { ownerId: userId }, select: { id: true } });
    for (const b of owned) await this.businesses.remove(userId, b.id);

    await this.prisma.$transaction([
      this.prisma.accessGrant.deleteMany({ where: { granteeId: userId } }),
      // refresh tokens, usage rows, table counters and idempotency keys go with the user (cascade);
      // tickets, activity and the staff audit log keep their email and name copies
      this.prisma.user.delete({ where: { id: userId } }),
    ]);

    return { deleted: true, businesses: owned.length };
  }
}
