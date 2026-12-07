import { UsageService } from '../platform/usage.service.js';
import { Injectable, Optional } from '@nestjs/common';
import { addMoney, subMoney } from '../common/money.js';
import { AccessPermission, AccessScope, DataTableKind, LineDirection } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BusinessService } from './business.service.js';

export type BusinessRole = 'OWNER' | 'EDIT' | 'VIEW' | 'TABLE';

export interface BusinessSummary {
  id: string;
  name: string;
  currency: string;
  country: string | null;
  role: BusinessRole;
  canEdit: boolean;
  // who owns it, for a business someone shared (null for your own)
  ownerName: string | null;
  // the whole business balance; null for a person who was given one table only (they never see the Cash book)
  balance: number | null;
  tables: { id: string; name: string; color: string | null; kind: 'LEDGER' | 'TABLE' }[];
  lastOpenedAt: string | null;
  lastTableId: string | null;
  createdAt: string;
  // when a shared business stops being shared (null for your own)
  sharedUntil: string | null;
}

interface GrantLite {
  businessId: string;
  scope: AccessScope;
  tableId: string | null;
  permission: AccessPermission;
  expiresAt: Date;
}

export interface GrantAccess {
  role: BusinessRole;
  canEdit: boolean;
  // null = the whole business; otherwise only these tables
  tableIds: Set<string> | null;
  until: Date;
}

/** Pure: what a person is to a business, from their active grants. Null = no access that counts. */
export function roleFromGrants(grants: GrantLite[], liveTableIds: Set<string>): GrantAccess | null {
  const whole = grants.filter((g) => g.scope === AccessScope.BUSINESS);
  const tables = grants.filter((g) => g.scope === AccessScope.TABLE && g.tableId && liveTableIds.has(g.tableId));
  const until = (list: GrantLite[]) => new Date(Math.max(...list.map((g) => g.expiresAt.getTime())));
  if (whole.length > 0) {
    const edit = whole.some((g) => g.permission === AccessPermission.EDIT);
    return { role: edit ? 'EDIT' : 'VIEW', canEdit: edit, tableIds: null, until: until(whole) };
  }
  if (tables.length > 0) {
    return { role: 'TABLE', canEdit: tables.some((g) => g.permission === AccessPermission.EDIT), tableIds: new Set(tables.map((g) => g.tableId as string)), until: until(tables) };
  }
  return null;
}

/** A write that lost a race with another write to the same row (not a real failure). */
function isWriteConflict(err: unknown): boolean {
  const e = err as { code?: string; message?: string }
  return e.code === 'P2034' || /Record has changed since last read|Code: `1020`/.test(e.message ?? '')
}

@Injectable()
export class BusinessSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    @Optional() private readonly usage?: UsageService,
  ) {}

  private async balanceOf(businessId: string): Promise<number> {
    const [credit, debit] = await Promise.all(
      [LineDirection.CREDIT, LineDirection.DEBIT].map((direction) => this.prisma.line.aggregate({ where: { direction, transaction: { businessId } }, _sum: { amount: true } })),
    );
    return subMoney(addMoney(0, Number(credit._sum.amount ?? 0)), Number(debit._sum.amount ?? 0));
  }

  /** Everything the Home screen needs, for the businesses the person owns and the ones shared with them. */
  async list(userId: string): Promise<BusinessSummary[]> {
    const [owned, grants] = await Promise.all([
      this.prisma.business.findMany({ where: { ownerId: userId }, select: { id: true, name: true, currency: true, country: true, createdAt: true } }),
      this.prisma.accessGrant.findMany({
        where: { granteeId: userId, revokedAt: null, expiresAt: { gt: new Date() } },
        select: { businessId: true, scope: true, tableId: true, permission: true, expiresAt: true },
      }),
    ]);
    const sharedIds = [...new Set(grants.map((g) => g.businessId))].filter((id) => !owned.some((b) => b.id === id));
    const shared = sharedIds.length
      ? await this.prisma.business.findMany({ where: { id: { in: sharedIds } }, select: { id: true, name: true, currency: true, country: true, createdAt: true, owner: { select: { name: true } } } })
      : [];
    const ids = [...owned.map((b) => b.id), ...shared.map((b) => b.id)];
    if (ids.length === 0) return [];

    const [tables, states] = await Promise.all([
      this.prisma.dataTable.findMany({
        where: { businessId: { in: ids }, deletedAt: null },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, businessId: true, name: true, color: true, kind: true },
      }),
      this.prisma.businessUserState.findMany({ where: { userId, businessId: { in: ids } }, select: { businessId: true, lastOpenedAt: true, lastTableId: true } }),
    ]);
    const stateOf = new Map(states.map((s) => [s.businessId, s]));

    const make = async (
      b: { id: string; name: string; currency: string; country: string | null; createdAt: Date },
      ownerName: string | null,
      access: GrantAccess | 'OWNER' | null,
    ): Promise<BusinessSummary | null> => {
      if (access === null) return null;
      const mine = tables.filter((t) => t.businessId === b.id);
      let role: BusinessRole = 'OWNER';
      let canEdit = true;
      let visible = mine;
      let sharedUntil: string | null = null;
      if (access !== 'OWNER') {
        role = access.role;
        canEdit = access.canEdit;
        sharedUntil = access.until.toISOString();
        if (access.tableIds) visible = mine.filter((t) => access.tableIds!.has(t.id));
      }
      const wholeBusiness = access === 'OWNER' || access.tableIds === null;
      const st = stateOf.get(b.id);
      return {
        id: b.id,
        name: b.name,
        currency: b.currency,
        country: b.country,
        role,
        canEdit,
        ownerName,
        balance: wholeBusiness ? await this.balanceOf(b.id) : null,
        tables: visible.map((t) => ({ id: t.id, name: t.name, color: t.color, kind: t.kind === DataTableKind.LEDGER ? ('LEDGER' as const) : ('TABLE' as const) })),
        lastOpenedAt: st?.lastOpenedAt.toISOString() ?? null,
        lastTableId: st?.lastTableId && visible.some((t) => t.id === st.lastTableId) ? st.lastTableId : null,
        createdAt: b.createdAt.toISOString(),
        sharedUntil,
      };
    };

    const out = await Promise.all([
      ...owned.map((b) => make(b, null, 'OWNER')),
      ...shared.map((b) => {
        const live = new Set(tables.filter((t) => t.businessId === b.id).map((t) => t.id));
        return make(b, b.owner.name, roleFromGrants(grants.filter((g) => g.businessId === b.id), live));
      }),
    ]);
    return out.filter((x): x is BusinessSummary => x !== null).sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '') || a.name.localeCompare(b.name));
  }

  /** Remembers that the person opened this business (and which table). Anyone who may see the business may call it. */
  async markOpened(userId: string, businessId: string, tableId?: string, platform: 'web' | 'app' = 'web') {
    const level = await this.businessService.accessLevel(userId, businessId);
    let lastTableId: string | null = null;
    if (tableId && (level.all || level.tables.has(tableId))) {
      const t = await this.prisma.dataTable.findFirst({ where: { id: tableId, businessId, deletedAt: null }, select: { id: true } });
      lastTableId = t?.id ?? null;
    }
    // the admin panel counts which tables people open (only a table the person may really open is counted)
    if (lastTableId) void this.usage?.recordTableOpen(userId, platform, businessId, lastTableId);
    const now = new Date();
    // opening the business without a table keeps the table remembered before
    const update = { lastOpenedAt: now, ...(tableId ? { lastTableId } : {}) };
    const where = { userId_businessId: { userId, businessId } };
    try {
      await this.prisma.businessUserState.upsert({ where, create: { userId, businessId, lastOpenedAt: now, lastTableId }, update });
    } catch (err) {
      // Two page loads can record the same first visit at the same moment: the second one finds the row the first made.
      // Or two of them update the same row together and MariaDB refuses one ("Record has changed since last read",
      // error 1020, or Prisma's P2034): the other request has already written the same "opened just now".
      if (isWriteConflict(err)) return { ok: true };
      if ((err as { code?: string }).code !== 'P2002') throw err;
      try {
        await this.prisma.businessUserState.update({ where, data: update });
      } catch (again) {
        if (!isWriteConflict(again)) throw again;
      }
    }
    return { ok: true };
  }
}
