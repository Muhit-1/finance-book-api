import { ActivityService } from '../platform/activity.service.js';
import { ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { seedNewBusiness } from '../tables/seed.js';
import { rm } from 'node:fs/promises';
import { PrismaService } from '../prisma/prisma.service.js';
import { EncryptionService } from '../encryption/encryption.service.js';
import { AccessPermission, AccessScope, type Business } from '../generated/prisma/client.js';
import { CreateBusinessDto } from './dto/create-business.dto.js';
import { UpdateBusinessDto } from './dto/update-business.dto.js';

// These three are sensitive enough to encrypt at rest (see EncryptionService)
// — everything else on Business (name, address, contact info) is treated as
// ordinary business-profile data, not a secret.
const ENCRYPTED_FIELDS = ['bankAccountNumber', 'bankRoutingNumber', 'bankSwiftCode'] as const;

@Injectable()
export class BusinessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
    @Optional() private readonly activity?: ActivityService,
  ) {}

  private encryptBankFields<T extends Partial<Record<(typeof ENCRYPTED_FIELDS)[number], string | null | undefined>>>(
    dto: T,
  ): T {
    const result = { ...dto };
    for (const field of ENCRYPTED_FIELDS) {
      if (field in dto) {
        result[field] = this.encryptionService.encrypt(dto[field]) as T[typeof field];
      }
    }
    return result;
  }

  private decryptBankFields<T extends Business>(business: T): T {
    return {
      ...business,
      bankAccountNumber: this.encryptionService.decrypt(business.bankAccountNumber),
      bankRoutingNumber: this.encryptionService.decrypt(business.bankRoutingNumber),
      bankSwiftCode: this.encryptionService.decrypt(business.bankSwiftCode),
    };
  }

  async create(ownerId: string, dto: CreateBusinessDto) {
    // Every venture starts with one account so its dashboard/account pages
    // aren't an empty dead-end before the user thinks to create one —
    // matches what existing ventures got backfilled with (see the
    // rename-ledger-to-account migration).
    const business = await this.prisma.$transaction(async (db) => {
      const created = await db.business.create({
        data: { ownerId, ...this.encryptBankFields(dto), accounts: { create: { name: 'General account' } } },
      });
      // ...and starts as a blank sheet: the Cash book tab plus one empty table.
      await seedNewBusiness(db, created.id);
      return created;
    });
    void this.activity?.record({ type: 'business.create', user: { id: ownerId }, businessId: business.id });
    return this.decryptBankFields(business);
  }

  async findAllForOwner(ownerId: string) {
    const businesses = await this.prisma.business.findMany({
      where: { ownerId },
      orderBy: { createdAt: 'asc' },
    });
    return businesses.map((business) => this.decryptBankFields(business));
  }

  async findOneForOwner(ownerId: string, id: string) {
    const business = await this.prisma.business.findUnique({ where: { id } });
    if (!business) {
      throw new NotFoundException('Business not found');
    }
    if (business.ownerId !== ownerId) {
      throw new ForbiddenException('You do not have access to this business');
    }
    return this.decryptBankFields(business);
  }

  async update(ownerId: string, id: string, dto: UpdateBusinessDto) {
    await this.findOneForOwner(ownerId, id);
    const updated = await this.prisma.business.update({ where: { id }, data: this.encryptBankFields(dto) });
    return this.decryptBankFields(updated);
  }

  async remove(ownerId: string, id: string) {
    await this.findOneForOwner(ownerId, id);

    // Invoices RESTRICT-delete their client (a client can't be removed
    // while it still has invoices — see ClientService.remove), so a plain
    // cascading business.delete() can hit that constraint if MySQL happens
    // to cascade the client before the invoice. Clear invoices and clients
    // explicitly, in that order, before cascading the rest of the business.
    const invoices = await this.prisma.invoice.findMany({
      where: { businessId: id },
      select: { fileReference: true },
    });
    const receipts = await this.prisma.transaction.findMany({
      where: { businessId: id, receiptFileReference: { not: null } },
      select: { receiptFileReference: true },
    });
    // One transaction: a failure half way leaves the business whole instead of half deleted.
    await this.prisma.$transaction(async (db) => {
      await db.invoice.deleteMany({ where: { businessId: id } });
      await db.client.deleteMany({ where: { businessId: id } });
      await db.business.delete({ where: { id } });
    });

    const refs = [...invoices.map((invoice) => invoice.fileReference), ...receipts.map((tx) => tx.receiptFileReference)].filter((ref): ref is string => Boolean(ref));
    await Promise.all(refs.map((ref) => rm(ref, { force: true }).catch(() => undefined)));

    void this.activity?.record({ type: 'business.delete', user: { id: ownerId }, businessId: id });
    return { id };
  }

  // The only shape a business may leave the API in for GET /businesses/:id.
  // assertAccess hands back decrypted bank numbers (the invoice PDF needs
  // them), but a VIEW/EDIT collaborator is given the books, not the owner's
  // payment details — so for anyone but the owner the three encrypted fields
  // are blanked here, at the response edge. They stay present as null so the
  // JSON shape the frontend (and any second app) relies on doesn't change.
  async findOneForViewer(userId: string, businessId: string) {
    let business: Business;
    try {
      business = await this.assertAccess(userId, businessId, AccessPermission.VIEW);
    } catch (err) {
      // Someone who was given one table (not the business) may still open the business to reach it.
      if (!(err instanceof ForbiddenException) || !(await this.hasTableGrant(userId, businessId))) throw err;
      business = (await this.prisma.business.findUniqueOrThrow({ where: { id: businessId } })) as Business;
    }
    if (business.ownerId === userId) {
      return business;
    }
    return { ...business, bankAccountNumber: null, bankRoutingNumber: null, bankSwiftCode: null };
  }

  private activeGrant(userId: string, businessId: string) {
    return { businessId, granteeId: userId, revokedAt: null, expiresAt: { gt: new Date() } } as const;
  }

  private async hasTableGrant(userId: string, businessId: string): Promise<boolean> {
    const g = await this.prisma.accessGrant.findFirst({ where: { ...this.activeGrant(userId, businessId), scope: AccessScope.TABLE, tableId: { not: null } }, select: { id: true } });
    return Boolean(g);
  }

  // What this person may reach in the business: everything (owner, or a whole-business grant; `edit` says
  // whether they may change things) or only the tables listed in `tables`, each with VIEW or EDIT.
  async accessLevel(userId: string, businessId: string): Promise<{ all: boolean; edit: boolean; tables: Map<string, AccessPermission> }> {
    const business = await this.prisma.business.findUnique({ where: { id: businessId }, select: { ownerId: true } });
    if (!business) throw new NotFoundException('Business not found');
    if (business.ownerId === userId) return { all: true, edit: true, tables: new Map() };
    const grants = await this.prisma.accessGrant.findMany({ where: this.activeGrant(userId, businessId), select: { scope: true, tableId: true, permission: true } });
    const tables = new Map<string, AccessPermission>();
    for (const g of grants) {
      if (g.scope !== AccessScope.TABLE || !g.tableId) continue;
      if (g.permission === AccessPermission.EDIT || !tables.has(g.tableId)) tables.set(g.tableId, g.permission);
    }
    const whole = grants.filter((g) => g.scope === AccessScope.BUSINESS);
    if (whole.length === 0 && tables.size === 0) throw new ForbiddenException('You do not have access to this business');
    return { all: whole.length > 0, edit: whole.some((g) => g.permission === AccessPermission.EDIT), tables };
  }

  // Like assertAccess, but for one table: the owner and whole-business grants pass as before, and a
  // grant for exactly this table passes too (VIEW = read its rows, EDIT = add, change and delete rows).
  // Whoever passes only through a table grant never gets the business's bank details.
  async assertTableAccess(userId: string, businessId: string, tableId: string, permission: AccessPermission) {
    const level = await this.accessLevel(userId, businessId);
    const business = await this.prisma.business.findUniqueOrThrow({ where: { id: businessId } });
    if (level.all && (permission === AccessPermission.VIEW || level.edit)) return this.decryptBankFields(business);
    const have = level.tables.get(tableId);
    if (have && (permission === AccessPermission.VIEW || have === AccessPermission.EDIT)) {
      return { ...business, bankAccountNumber: null, bankRoutingNumber: null, bankSwiftCode: null };
    }
    throw new ForbiddenException(have || level.all ? 'You only have view access here' : 'You do not have access to this table');
  }

  // Used by the data modules nested under a business (categories,
  // transactions, clients, invoices, dashboard, reports) — unlike
  // findOneForOwner, this also allows a collaborator with an active,
  // non-expired AccessGrant for the whole business. Business CRUD itself
  // (above) stays owner-only. Callers that print bank details (e.g.
  // InvoiceService's PDF rendering) rely on getting decrypted values back
  // from here.
  async assertAccess(userId: string, businessId: string, permission: AccessPermission) {
    const business = await this.prisma.business.findUnique({ where: { id: businessId } });
    if (!business) {
      throw new NotFoundException('Business not found');
    }
    if (business.ownerId === userId) {
      return this.decryptBankFields(business);
    }

    const grant = await this.prisma.accessGrant.findFirst({
      where: {
        businessId,
        granteeId: userId,
        scope: AccessScope.BUSINESS,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        ...(permission === AccessPermission.EDIT ? { permission: AccessPermission.EDIT } : {}),
      },
    });
    if (!grant) {
      throw new ForbiddenException('You do not have access to this business');
    }
    return this.decryptBankFields(business);
  }
}
