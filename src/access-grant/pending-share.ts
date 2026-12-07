import type { PrismaService } from '../prisma/prisma.service.js';

// Turns the shares that were made to this email before the person had an account into real grants, at sign-up or the
// next sign-in. Email addresses are not verified (there is no mail service), so whoever registers an address receives
// what was shared with it. Expired shares are dropped. Never throws: signing in matters more.
export async function claimPendingShares(prisma: Pick<PrismaService, 'pendingShare' | 'accessGrant' | '$transaction'>, user: { id: string; email: string }): Promise<number> {
  try {
    const pending = await prisma.pendingShare.findMany({ where: { email: user.email.trim().toLowerCase() } });
    if (pending.length === 0) return 0;
    const now = Date.now();
    const live = pending.filter((p) => p.expiresAt.getTime() > now);
    await prisma.$transaction([
      ...live.map((p) =>
        prisma.accessGrant.create({
          data: { businessId: p.businessId, granteeId: user.id, scope: p.scope, tableId: p.tableId, tableName: p.tableName, permission: p.permission, expiresAt: p.expiresAt },
        }),
      ),
      prisma.pendingShare.deleteMany({ where: { id: { in: pending.map((p) => p.id) } } }),
    ]);
    return live.length;
  } catch {
    return 0;
  }
}
