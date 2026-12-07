import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { assertNoLockedEntries } from '../common/period-lock.js';
import { Session, type TableModel } from '../engine/session.js';
import { AccessPermission, DataTableKind, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PostingEngine } from './posting-engine.service.js';
import { checkRuleConfig, MAX_RULES_PER_TABLE, previewRule, type RuleConfig } from './posting-rule.js';
import { loadRowsInto, loadTableShapes } from './table-model.js';
import { guard, TablesService } from './tables.service.js';
import { ValueError } from './validate-values.js';

type Db = Prisma.TransactionClient;

const present = (r: { id: string; tableId: string; enabled: boolean; config: Prisma.JsonValue }) => ({ id: r.id, tableId: r.tableId, enabled: r.enabled, config: r.config as unknown as RuleConfig });

// The "Posts to Cash book" rules of a table.
@Injectable()
export class RulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly tables: TablesService,
    private readonly posting: PostingEngine,
    private readonly audit: AuditService,
  ) {}

  private async shape(db: Db, businessId: string, tableId: string): Promise<{ shapes: TableModel[]; table: TableModel }> {
    const t = await this.tables.findTable(db, businessId, tableId);
    if (t.kind !== DataTableKind.TABLE) throw new ValueError('Only your own tables can post to the Cash book.');
    const shapes = await loadTableShapes(db, businessId);
    return { shapes, table: shapes.find((x) => x.id === tableId) as TableModel };
  }

  async list(userId: string, businessId: string, tableId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    await this.tables.findTable(this.prisma, businessId, tableId);
    const rules = await this.prisma.postingRule.findMany({ where: { tableId }, orderBy: { createdAt: 'asc' } });
    return rules.map(present);
  }

  async create(userId: string, businessId: string, tableId: string, dto: { config?: unknown; enabled?: boolean }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          const { table } = await this.shape(db, businessId, tableId);
          const tableName = table.name;
          const config = checkRuleConfig(dto.config, table);
          if ((await db.postingRule.count({ where: { tableId } })) >= MAX_RULES_PER_TABLE) throw new ValueError(`A table can have up to ${MAX_RULES_PER_TABLE} rules.`);
          const rule = await db.postingRule.create({ data: { businessId, tableId, enabled: dto.enabled !== false, config: config as unknown as Prisma.InputJsonValue } });
          const changes = await this.posting.syncRule(db, rule.id);
          await this.audit.record(db, { businessId, userId, tableId, action: 'rule.create', summary: `Set “${tableName}” to post to the Cash book (${changes.posted} ${changes.posted === 1 ? 'entry' : 'entries'})` });
          return { rule: present(rule), changes };
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }

  async update(userId: string, businessId: string, tableId: string, ruleId: string, dto: { config?: unknown; enabled?: boolean }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          const { table } = await this.shape(db, businessId, tableId);
          const existing = await db.postingRule.findUnique({ where: { id: ruleId } });
          if (!existing || existing.tableId !== tableId) throw new NotFoundException('Rule not found');
          const data: Prisma.PostingRuleUpdateInput = {};
          if (dto.config !== undefined) data.config = checkRuleConfig(dto.config, table) as unknown as Prisma.InputJsonValue;
          if (dto.enabled !== undefined) data.enabled = dto.enabled;
          const rule = await db.postingRule.update({ where: { id: ruleId }, data });
          const changes = await this.posting.syncRule(db, rule.id);
          await this.audit.record(db, { businessId, userId, tableId, action: 'rule.update', summary: `Changed the Cash book rule of “${table.name}”${dto.enabled === false ? ' (switched off)' : dto.enabled === true ? ' (switched on)' : ''}` });
          return { rule: present(rule), changes };
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }

  async remove(userId: string, businessId: string, tableId: string, ruleId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        await this.tables.findTable(db, businessId, tableId);
        const existing = await db.postingRule.findUnique({ where: { id: ruleId } });
        if (!existing || existing.tableId !== tableId) throw new NotFoundException('Rule not found');
        await assertNoLockedEntries(db, businessId, { ruleId });
        const removed = await db.transaction.deleteMany({ where: { ruleId } });
        await db.postingRule.delete({ where: { id: ruleId } });
        await this.audit.record(db, { businessId, userId, tableId, action: 'rule.delete', summary: `Removed a Cash book rule (${removed.count} ${removed.count === 1 ? 'entry' : 'entries'} left the Cash book)` });
        return { id: ruleId, removed: removed.count };
      }),
    );
  }

  /** "3 of 4 rows would post, total 5,500.00" for a rule that is not saved yet */
  async preview(userId: string, businessId: string, tableId: string, dto: { config?: unknown }) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    return guard(() =>
      this.prisma.$transaction(async (db) => {
        const { shapes, table } = await this.shape(db, businessId, tableId);
        const config = checkRuleConfig(dto.config, table);
        await loadRowsInto(db, businessId, shapes, [tableId]);
        return previewRule(new Session(shapes), table, config);
      }),
    );
  }
}

