import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { AccessPermission, DataFieldType, DataTableKind, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { copyName, remapFieldConfig, remapRule, remapSettings, remapValues, remapView, rollupPointsAtOriginal, type IdMap } from './copy-plan.js';
import { MAX_ROWS_PER_TABLE, MAX_TABLES } from './field-config.js';
import { PostingEngine } from './posting-engine.service.js';
import { seedNewBusiness } from './seed.js';
import { guard, TablesService } from './tables.service.js';
import { ValueError } from './validate-values.js';

type Db = Prisma.TransactionClient;
const CHUNK = 1000;
const MAX_COPY_ROWS = 50_000;

interface CopyOptions {
  fromBusinessId: string;
  toBusinessId: string;
  tableIds: string[];
  withRows: boolean;
  // a copy of a whole business keeps the posting rules; a copy of one table does not (it would post every row twice)
  withRules: boolean;
  // the name of each copy (the same name in another business, "Orders copy" in the same one)
  nameFor: (oldName: string) => string;
  // first position for the copies (a copy inside the same business goes to the end)
  positionFor: (oldPosition: number, index: number) => number;
  // true when one table is copied inside its own business: columns that cannot work there are left out
  singleInPlace: boolean;
}

@Injectable()
export class CopyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly tables: TablesService,
    private readonly posting: PostingEngine,
    private readonly audit: AuditService,
  ) {}

  /** Copies tables (columns, saved views, totals, optionally rules and rows) and returns old table id -> new table id. */
  private async copyTables(db: Db, o: CopyOptions): Promise<{ tableMap: IdMap; skipped: string[]; newRules: string[] }> {
    const source = await db.dataTable.findMany({
      where: { businessId: o.fromBusinessId, id: { in: o.tableIds }, deletedAt: null, kind: DataTableKind.TABLE },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      include: { fields: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }, views: { where: { userId: null }, orderBy: { position: 'asc' } }, rules: true },
    });
    const tableMap: IdMap = new Map(source.map((t) => [t.id, randomUUID()]));
    const fieldMap: IdMap = new Map();
    const skipped: string[] = [];
    for (const t of source) for (const f of t.fields) fieldMap.set(f.id, randomUUID());

    let rowCount = 0;
    if (o.withRows) {
      rowCount = await db.dataRow.count({ where: { tableId: { in: source.map((t) => t.id) }, deletedAt: null } });
      if (rowCount > MAX_COPY_ROWS) throw new ValueError(`This is more than ${MAX_COPY_ROWS.toLocaleString('en-US')} rows. Copy the layout without rows, then paste or upload the data.`);
    }

    // tables
    let index = 0;
    for (const t of source) {
      await db.dataTable.create({
        data: {
          id: tableMap.get(t.id) as string,
          businessId: o.toBusinessId,
          name: o.nameFor(t.name),
          kind: DataTableKind.TABLE,
          color: t.color,
          position: o.positionFor(t.position, index++),
          nextNumber: o.withRows ? t.nextNumber : 1,
          settings: remapSettings(t.settings, fieldMap) as Prisma.InputJsonValue,
          templateKey: t.templateKey,
        },
      });
    }

    // columns (every id is known up front, so look-ups and roll-ups can point at columns made later)
    const kept = new Set<string>();
    for (const t of source) {
      const data: Prisma.DataFieldCreateManyInput[] = [];
      for (const f of t.fields) {
        if (o.singleInPlace && rollupPointsAtOriginal(f.type, f.config, t.id)) {
          skipped.push(`${t.name}: ${f.name}`);
          fieldMap.delete(f.id);
          continue;
        }
        kept.add(f.id);
        data.push({
          id: fieldMap.get(f.id) as string,
          tableId: tableMap.get(t.id) as string,
          name: f.name,
          type: f.type as DataFieldType,
          config: remapFieldConfig(f.type, f.config, { tables: tableMap, fields: fieldMap }) as Prisma.InputJsonValue,
          position: f.position,
          locked: f.locked,
        });
      }
      if (data.length) await db.dataField.createMany({ data });
    }

    // saved views and posting rules
    for (const t of source) {
      for (const v of t.views) await db.tableView.create({ data: { tableId: tableMap.get(t.id) as string, userId: null, name: v.name, config: remapView(v.config, fieldMap) as Prisma.InputJsonValue, position: v.position } });
    }
    const newRules: string[] = [];
    if (o.withRules) {
      for (const t of source) {
        for (const r of t.rules) {
          const rule = await db.postingRule.create({
            data: { businessId: o.toBusinessId, tableId: tableMap.get(t.id) as string, enabled: r.enabled, config: remapRule(r.config, fieldMap) as Prisma.InputJsonValue },
          });
          newRules.push(rule.id);
        }
      }
    }

    // rows and the links between them
    if (o.withRows && rowCount > 0) {
      const rowMap: IdMap = new Map();
      const linkFields = source.flatMap((t) => t.fields.filter((f) => f.type === 'LINK' && kept.has(f.id)).map((f) => f.id));
      for (const t of source) {
        let cursor: string | undefined;
        for (;;) {
          const rows = await db.dataRow.findMany({ where: { tableId: t.id, deletedAt: null }, orderBy: { id: 'asc' }, take: CHUNK, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) });
          if (rows.length === 0) break;
          cursor = rows[rows.length - 1].id;
          for (const r of rows) rowMap.set(r.id, randomUUID());
          await db.dataRow.createMany({
            data: rows.map((r) => ({
              id: rowMap.get(r.id) as string,
              tableId: tableMap.get(t.id) as string,
              businessId: o.toBusinessId,
              number: r.number,
              position: r.position,
              values: remapValues(r.values, fieldMap) as Prisma.InputJsonValue,
              createdAt: r.createdAt,
            })),
          });
          if (rows.length < CHUNK) break;
        }
      }
      if (linkFields.length) {
        const links = await db.rowLink.findMany({ where: { fieldId: { in: linkFields } }, select: { fieldId: true, fromRowId: true, toRowId: true } });
        const data = links.flatMap((l) => {
          const from = rowMap.get(l.fromRowId);
          const field = fieldMap.get(l.fieldId);
          if (!from || !field) return [];
          // a link to a table that is not part of the copy keeps pointing at the original row (same business)
          return [{ fieldId: field, fromRowId: from, toRowId: rowMap.get(l.toRowId) ?? l.toRowId }];
        });
        for (let i = 0; i < data.length; i += CHUNK) await db.rowLink.createMany({ data: data.slice(i, i + CHUNK) });
      }
    }
    return { tableMap, skipped, newRules };
  }

  /** A copy of the business: profile, categories, tables with their columns, views, totals and rules; rows only if asked. */
  async copyBusiness(userId: string, businessId: string, dto: { name?: string; withRows?: boolean }) {
    await this.businessService.findOneForOwner(userId, businessId);
    const name = (dto.name ?? '').trim();
    return guard(async () => {
      const newId = await this.prisma.$transaction(
        async (db) => {
          // the stored row, so the three bank numbers are copied as they are (still encrypted)
          const src = await db.business.findUniqueOrThrow({ where: { id: businessId } });
          const created = await db.business.create({
            data: {
              ownerId: userId,
              name: (name || `${src.name} (copy)`).slice(0, 120),
              currency: src.currency,
              country: src.country,
              logoUrl: src.logoUrl,
              address: src.address,
              contactEmail: src.contactEmail,
              website: src.website,
              bankAccountName: src.bankAccountName,
              bankAccountNumber: src.bankAccountNumber,
              bankRoutingNumber: src.bankRoutingNumber,
              bankSwiftCode: src.bankSwiftCode,
              bankBranch: src.bankBranch,
              defaultTerms: src.defaultTerms,
              ...(src.postingConfig ? { postingConfig: src.postingConfig as Prisma.InputJsonValue } : {}),
              accounts: { create: { name: 'General account' } },
            },
          });
          await seedNewBusiness(db, created.id);
          // the empty starter sheet is replaced by the real tables
          await db.dataTable.deleteMany({ where: { businessId: created.id, name: 'Sheet1', kind: DataTableKind.TABLE } });
          const cats = await db.category.findMany({ where: { businessId, systemKey: null } });
          if (cats.length) await db.category.createMany({ data: cats.map((c) => ({ businessId: created.id, name: c.name, type: c.type, groupName: c.groupName })) });

          const tables = await db.dataTable.findMany({ where: { businessId, deletedAt: null, kind: DataTableKind.TABLE }, select: { id: true } });
          const withRows = dto.withRows === true;
          const { newRules } = await this.copyTables(db, {
            fromBusinessId: businessId,
            toBusinessId: created.id,
            tableIds: tables.map((t) => t.id),
            withRows,
            withRules: true,
            nameFor: (n) => n,
            positionFor: (p) => Math.max(p, 1),
            singleInPlace: false,
          });
          // with rows, the rules post their rows to the new Cash book at once
          if (withRows) for (const ruleId of newRules) await this.posting.syncRule(db, ruleId);
          await this.audit.record(db, { businessId: created.id, userId, action: 'business.copy', summary: `Made from a copy of “${src.name}”${withRows ? ' with its rows' : ' without rows'}` });
          return created.id;
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
      return this.businessService.findOneForOwner(userId, newId);
    });
  }

  /** A copy of one table inside its business. Roll-ups of other tables and posting rules are not copied. */
  async duplicateTable(userId: string, businessId: string, tableId: string, dto: { withRows?: boolean }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          const t = await this.tables.findTable(db, businessId, tableId);
          if (t.kind !== DataTableKind.TABLE) throw new ValueError('The Cash book cannot be copied.');
          const live = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, select: { name: true, position: true } });
          if (live.length >= MAX_TABLES) throw new ValueError(`A business can have up to ${MAX_TABLES} tables.`);
          const rowsHere = dto.withRows ? await db.dataRow.count({ where: { tableId, deletedAt: null } }) : 0;
          if (rowsHere > MAX_ROWS_PER_TABLE) throw new ValueError('This table is too large to copy with its rows.');
          const name = copyName(live.map((x) => x.name), t.name);
          const last = Math.max(0, ...live.map((x) => x.position));
          const { tableMap, skipped } = await this.copyTables(db, {
            fromBusinessId: businessId,
            toBusinessId: businessId,
            tableIds: [tableId],
            withRows: dto.withRows === true,
            withRules: false,
            nameFor: () => name,
            positionFor: () => last + 1,
            singleInPlace: true,
          });
          const newId = tableMap.get(tableId);
          if (!newId) throw new NotFoundException('Table not found');
          await this.audit.record(db, { businessId, userId, tableId: newId, action: 'table.duplicate', summary: `Copied the table “${t.name}” as “${name}”${dto.withRows ? ' with its rows' : ''}` });
          const table = await this.tables.one(db, businessId, newId, userId);
          return { ...table, skippedColumns: skipped };
        },
        { timeout: 120_000, maxWait: 10_000 },
      ),
    );
  }
}
