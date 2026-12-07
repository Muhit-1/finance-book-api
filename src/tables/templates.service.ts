import { Injectable, NotFoundException } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { AccessPermission, DataFieldType, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PostingEngine } from './posting-engine.service.js';
import { EMPTY_VIEW, guard, TablesService, TABLE_COLORS } from './tables.service.js';
import { MAX_TABLES } from './field-config.js';
import { TEMPLATES, type FieldDef, type TableDef } from './templates.js';
import { ValueError } from './validate-values.js';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const LOCKED: string[] = ['AUTO', 'LOOKUP', 'ROLLUP', 'FORMULA'];

export const templateList = () => TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, tables: t.tables.map((x) => x.name) }));

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly tables: TablesService,
    private readonly posting: PostingEngine,
  ) {}

  list(userId: string, businessId: string) {
    return this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW).then(() => templateList());
  }

  async apply(userId: string, businessId: string, key: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const tpl = TEMPLATES.find((t) => t.key === key);
    if (!tpl) throw new NotFoundException('That template does not exist');
    return guard(() =>
      this.prisma.$transaction(
        async (db) => {
          await this.tables.ensureDefaults(db, businessId);
          const live = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, include: { fields: { where: { deletedAt: null } } } });
          const byName = new Map(live.map((t) => [t.name.toLowerCase(), t]));
          const fresh: TableDef[] = [];
          const reused: TableDef[] = [];
          for (const def of tpl.tables) {
            if (!byName.has(def.name.toLowerCase())) fresh.push(def);
            // Partners may already exist (made for another template, or by hand): it is shared, not an error
            else if (def.name === 'Partners') reused.push(def);
            else throw new ValueError(`You already have a table called “${def.name}”. Rename or delete it first.`);
          }
          if (live.length + fresh.length > MAX_TABLES) throw new ValueError(`A business can have up to ${MAX_TABLES} tables.`);

          let position = Math.max(0, ...live.map((t) => t.position)) + 1;
          const ids = new Map<string, string>(live.map((t) => [t.name.toLowerCase(), t.id]));
          for (const def of fresh) {
            const t = await db.dataTable.create({
              data: { businessId, name: def.name, color: def.color ?? TABLE_COLORS[0], position: position++, templateKey: tpl.key, views: { create: { userId: null, name: 'All rows', config: EMPTY_VIEW as unknown as Prisma.InputJsonValue } } },
            });
            ids.set(def.name.toLowerCase(), t.id);
          }

          // fields: plain ones and links first, then lookups and rollups, then formulas
          const fieldIds = new Map<string, string>(); // "table|field" -> id
          for (const t of live) for (const f of t.fields) fieldIds.set(`${t.name.toLowerCase()}|${f.name.toLowerCase()}`, f.id);
          const fid = (table: string, field: string) => fieldIds.get(`${table.toLowerCase()}|${field.toLowerCase()}`);
          const nextPos = new Map<string, number>(live.map((t) => [t.id, Math.max(-1, ...t.fields.map((f) => f.position)) + 1]));
          const create = async (def: TableDef, f: FieldDef, index: number) => {
            const tableId = ids.get(def.name.toLowerCase()) as string;
            if (fid(def.name, f.name)) return; // a reused table already has it
            let config: Record<string, unknown> = {};
            if (f.type === 'CHOICE') config = { options: f.options };
            else if (f.type === 'AUTO') config = { prefix: f.prefix };
            else if (f.type === 'LINK') config = { targetTableId: ids.get(f.to.toLowerCase()), multiple: f.multiple === true };
            else if (f.type === 'LOOKUP') {
              const linkDef = def.fields.find((x) => x.name === f.link && x.type === 'LINK') as { to: string } | undefined;
              config = { linkFieldId: fid(def.name, f.link), fieldId: linkDef ? fid(linkDef.to, f.field) : undefined };
            }
            else if (f.type === 'ROLLUP') config = { sourceTableId: ids.get(f.from.toLowerCase()), viaFieldId: fid(f.from, f.via), fieldId: fid(f.from, f.field), how: f.how };
            else if (f.type === 'FORMULA') config = { formula: f.formula };
            const pos = reused.includes(def) ? (nextPos.get(tableId) ?? 0) : index;
            if (reused.includes(def)) nextPos.set(tableId, pos + 1);
            const row = await db.dataField.create({ data: { tableId, name: f.name, type: f.type as DataFieldType, config: config as Prisma.InputJsonValue, position: pos, locked: LOCKED.includes(f.type) } });
            fieldIds.set(`${def.name.toLowerCase()}|${f.name.toLowerCase()}`, row.id);
          };
          const all = [...fresh, ...reused];
          // formulas only hold names, so they can exist before the rollups they read; rollups need the columns they add up
          for (const phase of [['TEXT', 'NUMBER', 'MONEY', 'DATE', 'TICK', 'CHOICE', 'AUTO', 'LINK'], ['FORMULA'], ['LOOKUP', 'ROLLUP']]) {
            for (const def of all) {
              for (let i = 0; i < def.fields.length; i++) if (phase.includes(def.fields[i].type)) await create(def, def.fields[i], i);
            }
          }

          // function rows, views, starter rows, rules
          const created: string[] = [];
          for (const def of all) {
            const tableId = ids.get(def.name.toLowerCase()) as string;
            const isFresh = fresh.includes(def);
            if (def.fnRows && isFresh) {
              const fnRows = def.fnRows.map((r, i) => ({
                id: `fn${i + 1}`,
                label: r.label,
                cells: Object.fromEntries(Object.entries(r.cells).flatMap(([name, spec]) => (fid(def.name, name) ? [[fid(def.name, name), spec]] : []))),
              }));
              await db.dataTable.update({ where: { id: tableId }, data: { settings: { fnRows } as unknown as Prisma.InputJsonValue } });
            }
            if (def.views && isFresh) {
              let pos = 1;
              for (const v of def.views) {
                const filters = v.filters.map((f) => ({ fieldId: fid(def.name, f.field), op: f.op, value: f.value })).filter((f) => f.fieldId);
                await db.tableView.create({ data: { tableId, userId: null, name: v.name, config: { ...EMPTY_VIEW, filters } as unknown as Prisma.InputJsonValue, position: pos++ } });
              }
            }
            if (def.rows) {
              const nameField = def.fields.find((f) => f.type === 'TEXT');
              const nameId = nameField && fid(def.name, nameField.name);
              for (const r of def.rows) {
                const wanted = nameField ? r[nameField.name] : undefined;
                if (!nameId || !wanted) continue;
                const rows = await db.dataRow.findMany({ where: { tableId, deletedAt: null }, select: { values: true } });
                if (rows.some((x) => same(String((x.values as Record<string, unknown>)[nameId] ?? ''), wanted))) continue;
                const number = (await db.dataTable.update({ where: { id: tableId }, data: { nextNumber: { increment: 1 } }, select: { nextNumber: true } })).nextNumber - 1;
                await db.dataRow.create({ data: { tableId, businessId, number, values: { [nameId]: wanted } } });
              }
            }
            if (def.rule && isFresh) {
              const amount = fid(def.name, def.rule.amount);
              if (amount) {
                const config = {
                  amountFieldId: amount,
                  dateFieldId: def.rule.date ? (fid(def.name, def.rule.date) ?? null) : null,
                  direction: def.rule.direction,
                  conditions: def.rule.when.map((w) => ({ fieldId: fid(def.name, w.field), op: w.op, ...(w.value !== undefined ? { value: w.value } : {}) })).filter((c) => c.fieldId),
                  category: '',
                  description: def.rule.description ?? '',
                };
                const rule = await db.postingRule.create({ data: { businessId, tableId, enabled: true, config: config as unknown as Prisma.InputJsonValue } });
                await this.posting.syncRule(db, rule.id);
              }
            }
            created.push(tableId);
          }
          const out = [];
          for (const id of created) out.push(await this.tables.one(db, businessId, id, userId));
          return out;
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
  }
}
