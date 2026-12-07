import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { BusinessService } from '../business/business.service.js';
import { assertNoLockedEntries } from '../common/period-lock.js';
import { renameInFormula } from '../engine/formula.js';
import { Session, type FieldModel, type TableModel } from '../engine/session.js';
import { AccessPermission, DataFieldType, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MAX_TABLES } from './field-config.js';
import { checkPlan, type ImportPlan, type PlanField, type PlanRule, type PlanTable, type PlanValue } from './import-plan.js';
import { PostingEngine } from './posting-engine.service.js';
import { checkRuleConfig, previewRule } from './posting-rule.js';
import { loadRowsInto, loadTableShapes } from './table-model.js';
import { EMPTY_VIEW, guard, TABLE_COLORS, TablesService } from './tables.service.js';
import { normalizeValue, ValueError, type FieldSpec } from './validate-values.js';

type Db = Prisma.TransactionClient;
const DERIVED = ['FORMULA', 'LOOKUP', 'ROLLUP', 'AUTO'];
const BATCH = 1000;

export interface ImportReport {
  dryRun: boolean;
  importBatchId: string;
  tables: { id: string; name: string; renamedFrom?: string; rows: number; columns: number }[];
  formulas: { checked: number; matched: number; differ: number; samples: { table: string; column: string; row: number; expected: unknown; got: unknown }[] };
  links: { linked: number; unlinked: number; samples: { table: string; column: string; row: number; value: string }[] };
  dropped: { count: number; samples: { table: string; column: string; row: number; message: string }[] };
  rules: { table: string; posting: number; of: number; total: number }[];
  posted: number;
}

class DryRunDone extends Error {
  constructor(readonly report: ImportReport) {
    super('dry run');
  }
}

function sameValue(expected: unknown, got: unknown): boolean {
  const blank = (v: unknown) => v === null || v === undefined || v === '' || v === false;
  if (blank(expected) && blank(got)) return true;
  if (blank(expected) || blank(got)) return false;
  const en = typeof expected === 'number' ? expected : Number(String(expected).replace(/[,\s]/g, ''));
  const gn = typeof got === 'number' ? got : Number(String(got).replace(/[,\s]/g, ''));
  if (typeof expected !== 'string' || /^-?[\d.,\s]+$/.test(expected)) {
    if (Number.isFinite(en) && Number.isFinite(gn)) return Math.abs(en - gn) <= 0.005;
  }
  return String(expected).trim().toLowerCase() === String(got).trim().toLowerCase();
}

// Builds the tables of an uploaded sheet: columns, rows, links, formulas, function rows and posting
// rules, all in one database transaction. A dry run builds everything, checks it and rolls it back,
// so the review screen shows exactly what "Create" would do.
@Injectable()
export class ImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly tables: TablesService,
    private readonly posting: PostingEngine,
    private readonly audit: AuditService,
  ) {}

  async run(userId: string, businessId: string, rawPlan: unknown, dryRun: boolean): Promise<ImportReport> {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(async () => {
      const plan = checkPlan(rawPlan);
      try {
        return await this.prisma.$transaction(
          async (db) => {
            const report = await this.build(db, businessId, plan, dryRun);
            const rows = report.tables.reduce((n, t) => n + t.rows, 0);
            await this.audit.record(db, {
              businessId,
              userId,
              action: 'import.create',
              summary: `Uploaded a sheet: ${report.tables.length} ${report.tables.length === 1 ? 'table' : 'tables'}, ${rows} rows, ${report.formulas.matched} of ${report.formulas.checked} formula cells checked`,
              detail: { importBatchId: report.importBatchId, tables: report.tables.map((t) => t.name) },
            });
            return report;
          },
          { timeout: 120_000, maxWait: 10_000 },
        );
      } catch (e) {
        if (e instanceof DryRunDone) return e.report;
        throw e;
      }
    });
  }

  /** Undo: everything this import made goes (tables, rows, links, rules and the Cash book rows the rules posted). */
  async undo(userId: string, businessId: string, batchId: string) {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    return guard(async () => {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(batchId)) throw new ValueError('That import id is not valid.');
      return this.prisma.$transaction(async (db) => {
        // the Cash book entries the tables' rules posted go with them, so none of them may be in a closed period
        await assertNoLockedEntries(db, businessId, { rule: { table: { importBatchId: batchId } } });
        const removed = await db.dataTable.deleteMany({ where: { businessId, importBatchId: batchId } });
        if (removed.count > 0) await this.audit.record(db, { businessId, userId, action: 'import.undo', summary: `Undid an upload: removed ${removed.count} ${removed.count === 1 ? 'table' : 'tables'}`, detail: { importBatchId: batchId } });
        return { deleted: removed.count };
      });
    });
  }

  /** Builds a plan inside the caller's database transaction (the Import screen and the move of older Orders and Costs both use it). */
  async build(db: Db, businessId: string, plan: ImportPlan, dryRun: boolean): Promise<ImportReport> {
    await this.tables.ensureDefaults(db, businessId);
    const batchId = plan.importBatchId ?? randomUUID();
    const live = await db.dataTable.findMany({ where: { businessId, deletedAt: null }, select: { name: true, position: true } });
    if (live.length + plan.tables.length > MAX_TABLES) throw new ValueError(`A business can have up to ${MAX_TABLES} tables.`);

    // Names that are taken get " (imported)"; formulas that mention a renamed table follow.
    const taken = new Set(live.map((t) => t.name.toLowerCase()));
    const renames: { from: string; to: string }[] = [];
    for (const t of plan.tables) {
      if (!taken.has(t.name.toLowerCase())) {
        taken.add(t.name.toLowerCase());
        continue;
      }
      let to = `${t.name} (imported)`;
      for (let n = 2; taken.has(to.toLowerCase()); n++) to = `${t.name} (imported ${n})`;
      taken.add(to.toLowerCase());
      renames.push({ from: t.name, to });
    }
    const renamedTo = new Map(renames.map((r) => [r.from.toLowerCase(), r.to]));
    const finalName = (name: string) => renamedTo.get(name.toLowerCase()) ?? name;
    const fixFormula = (formula: string, own: string) => renames.reduce((f, r) => renameInFormula(f, { table: r }, own), formula);

    let position = Math.max(0, ...live.map((t) => t.position)) + 1;
    const tableIds = new Map<string, string>(); // plan name (lower) -> table id
    for (const [i, t] of plan.tables.entries()) {
      const rec = await db.dataTable.create({
        data: {
          businessId,
          name: finalName(t.name),
          color: t.color ?? TABLE_COLORS[(live.length + i) % TABLE_COLORS.length],
          position: position++,
          importBatchId: batchId,
          templateKey: 'import',
          views: { create: { userId: null, name: 'All rows', config: EMPTY_VIEW as unknown as Prisma.InputJsonValue } },
        },
      });
      tableIds.set(t.name.toLowerCase(), rec.id);
    }

    // ---- columns: plain ones and links, then formulas, then lookups and rollups
    const fieldIds = new Map<string, string>(); // `${table lower}|${key}` -> id
    const fieldByName = new Map<string, string>(); // `${table lower}|${name lower}` -> id
    const fid = (table: string, key: string) => fieldIds.get(`${table.toLowerCase()}|${key}`);
    const fidByName = (table: string, name: string) => fieldByName.get(`${table.toLowerCase()}|${name.toLowerCase()}`);
    const makeField = async (t: PlanTable, f: PlanField, index: number) => {
      const tableId = tableIds.get(t.name.toLowerCase()) as string;
      let config: Record<string, unknown> = {};
      if (f.type === 'CHOICE') config = { options: f.options ?? [] };
      else if (f.type === 'AUTO') config = { prefix: f.prefix ?? '' };
      else if (f.type === 'LINK') {
        const target = tableIds.get((f.linkTo ?? '').toLowerCase());
        if (!target) throw new ValueError(`“${f.name}” in ${t.name} links to “${f.linkTo}”, which is not part of this import.`);
        config = { targetTableId: target, multiple: f.multiple === true };
      } else if (f.type === 'FORMULA') config = { formula: fixFormula(f.formula ?? '', finalName(t.name)) };
      else if (f.type === 'LOOKUP') {
        const link = plan.tables.find((x) => x.name === t.name)?.fields.find((x) => x.key === f.lookup?.link);
        const linkId = fid(t.name, f.lookup?.link ?? '');
        const target = link?.linkTo;
        const targetFieldId = target ? fidByName(target, f.lookup?.field ?? '') : undefined;
        if (!linkId || !targetFieldId) throw new ValueError(`“${f.name}” in ${t.name}: the lookup points at a column that is not in the import.`);
        config = { linkFieldId: linkId, fieldId: targetFieldId };
      } else if (f.type === 'ROLLUP') {
        const r = f.rollup as NonNullable<PlanField['rollup']>;
        const source = tableIds.get(r.from.toLowerCase());
        const via = fidByName(r.from, r.via);
        const col = fidByName(r.from, r.field);
        if (!source || !via || !col) throw new ValueError(`“${f.name}” in ${t.name}: the rollup points at a column that is not in the import.`);
        config = { sourceTableId: source, viaFieldId: via, fieldId: col, how: r.how };
      }
      const rec = await db.dataField.create({
        data: { tableId, name: f.name, type: f.type as DataFieldType, config: config as Prisma.InputJsonValue, position: index, locked: DERIVED.includes(f.type), importBatchId: batchId },
      });
      fieldIds.set(`${t.name.toLowerCase()}|${f.key}`, rec.id);
      fieldByName.set(`${t.name.toLowerCase()}|${f.name.toLowerCase()}`, rec.id);
    };
    for (const phase of [['TEXT', 'NUMBER', 'MONEY', 'DATE', 'TICK', 'CHOICE', 'AUTO', 'LINK'], ['FORMULA'], ['LOOKUP', 'ROLLUP']]) {
      for (const t of plan.tables) for (const [i, f] of t.fields.entries()) if (phase.includes(f.type)) await makeField(t, f, i);
    }

    // ---- rows
    const dropped: ImportReport['dropped']['samples'] = [];
    let droppedCount = 0;
    const drop = (table: string, column: string, row: number, message: string) => {
      droppedCount++;
      if (dropped.length < 30) dropped.push({ table, column, row, message });
    };
    const rowIds = new Map<string, string[]>(); // table lower -> row ids in plan order
    const displayOf = new Map<string, Map<string, string>>(); // table lower -> (name lower -> row id)
    for (const t of plan.tables) {
      const ids = t.rows.map(() => randomUUID());
      rowIds.set(t.name.toLowerCase(), ids);
      const nameField = t.fields.find((f) => f.type === 'TEXT');
      const m = new Map<string, string>();
      if (nameField) t.rows.forEach((r, i) => {
        const v = r[nameField.key];
        const text = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
        if (text.trim() !== '' && !m.has(text.trim().toLowerCase())) m.set(text.trim().toLowerCase(), ids[i]);
      });
      displayOf.set(t.name.toLowerCase(), m);
    }
    const linkData: { fieldId: string; fromRowId: string; toRowId: string }[] = [];
    let linked = 0;
    const unlinked: ImportReport['links']['samples'] = [];
    let unlinkedCount = 0;
    for (const t of plan.tables) {
      const tableId = tableIds.get(t.name.toLowerCase()) as string;
      const ids = rowIds.get(t.name.toLowerCase()) as string[];
      const used = new Set<number>();
      const numbers = t.rows.map((r) => {
        const n = r._number;
        if (typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1_000_000_000 && !used.has(n)) {
          used.add(n);
          return n;
        }
        return 0;
      });
      let next = Math.max(0, ...used) + 1;
      for (let i = 0; i < numbers.length; i++) if (!numbers[i]) numbers[i] = next++;
      const data: Prisma.DataRowCreateManyInput[] = [];
      const base = Date.now();
      t.rows.forEach((r, i) => {
        const values: Record<string, unknown> = {};
        for (const f of t.fields) {
          if (DERIVED.includes(f.type)) continue;
          const raw = r[f.key] as PlanValue | undefined;
          if (raw === undefined || raw === null || raw === '') continue;
          if (f.type === 'LINK') {
            const target = displayOf.get((f.linkTo ?? '').toLowerCase());
            const names = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x).trim()).filter(Boolean);
            const found: string[] = [];
            for (const name of names) {
              const id = target?.get(name.toLowerCase());
              if (id) found.push(id);
              else {
                unlinkedCount++;
                if (unlinked.length < 30) unlinked.push({ table: t.name, column: f.name, row: i + 1, value: name });
              }
            }
            const uniq = [...new Set(found)].slice(0, f.multiple ? 200 : 1);
            linked += uniq.length;
            for (const toRowId of uniq) linkData.push({ fieldId: fid(t.name, f.key) as string, fromRowId: ids[i], toRowId });
            continue;
          }
          const spec: FieldSpec = { id: f.key, name: f.name, type: f.type, config: f.type === 'CHOICE' ? { options: f.options ?? [] } : {} };
          const prepared = f.type === 'TEXT' && typeof raw !== 'string' ? String(raw) : raw;
          try {
            const n = normalizeValue(spec, prepared);
            if (n.kind === 'plain' && n.value !== null) values[fid(t.name, f.key) as string] = n.value;
          } catch (e) {
            if (!(e instanceof ValueError)) throw e;
            drop(t.name, f.name, i + 1, e.message);
          }
        }
        data.push({ id: ids[i], tableId, businessId, number: numbers[i], values: values as Prisma.InputJsonValue, importBatchId: batchId, createdAt: new Date(base + i) });
      });
      for (let i = 0; i < data.length; i += BATCH) await db.dataRow.createMany({ data: data.slice(i, i + BATCH) });
      await db.dataTable.update({ where: { id: tableId }, data: { nextNumber: next } });
    }
    for (let i = 0; i < linkData.length; i += BATCH) await db.rowLink.createMany({ data: linkData.slice(i, i + BATCH) });

    // ---- function rows
    for (const t of plan.tables) {
      if (!t.fnRows?.length) continue;
      const fnRows = t.fnRows.map((r, i) => ({
        id: `fn${i + 1}`,
        label: r.label,
        cells: Object.fromEntries(
          Object.entries(r.cells).flatMap(([key, spec]) => {
            const id = fid(t.name, key);
            return id ? [[id, spec.fn === 'formula' ? { fn: 'formula', formula: fixFormula(spec.formula ?? '', finalName(t.name)) } : spec]] : [];
          }),
        ),
      }));
      await db.dataTable.update({ where: { id: tableIds.get(t.name.toLowerCase()) as string }, data: { settings: { fnRows } as unknown as Prisma.InputJsonValue } });
    }

    // ---- posting rules
    const createdIds = [...tableIds.values()];
    const shapes = await loadTableShapes(db, businessId);
    const ruleReport: ImportReport['rules'] = [];
    let posted = 0;
    for (const t of plan.tables) {
      const model = shapes.find((x) => x.id === tableIds.get(t.name.toLowerCase())) as TableModel;
      for (const planned of [t.rule, ...(t.extraRules ?? [])]) {
        if (!planned) continue;
        const config = this.ruleConfig(planned, (key) => fid(t.name, key));
        let checked;
        try {
          checked = checkRuleConfig(config, model);
        } catch (e) {
          if (e instanceof ValueError) {
            drop(t.name, 'Posts to Cash book', 0, `The rule could not be made: ${e.message}`);
            continue;
          }
          throw e;
        }
        const rule = await db.postingRule.create({ data: { businessId, tableId: model.id, enabled: true, config: checked as unknown as Prisma.InputJsonValue } });
        const res = await this.posting.syncRule(db, rule.id);
        posted += res.posted;
      }
    }

    // ---- check the formulas against what the file saved
    await loadRowsInto(db, businessId, shapes, createdIds);
    const session = new Session(shapes);
    const formulas: ImportReport['formulas'] = { checked: 0, matched: 0, differ: 0, samples: [] };
    for (const t of plan.tables) {
      const model = shapes.find((x) => x.id === tableIds.get(t.name.toLowerCase())) as TableModel;
      const ids = rowIds.get(t.name.toLowerCase()) as string[];
      for (const [key, list] of Object.entries(t.expected ?? {})) {
        const field = model.fields.find((f) => f.id === fid(t.name, key)) as FieldModel | undefined;
        if (!field) continue;
        list.forEach((expected, i) => {
          const row = session.row(model, ids[i]);
          if (!row) return;
          const cell = session.cell(model, row, field);
          formulas.checked++;
          if (!cell.error && sameValue(expected, cell.value)) formulas.matched++;
          else {
            formulas.differ++;
            if (formulas.samples.length < 30) formulas.samples.push({ table: t.name, column: field.name, row: i + 1, expected, got: cell.error ? cell.error : cell.value });
          }
        });
      }
    }
    for (const t of plan.tables) {
      if (!t.rule) continue;
      const model = shapes.find((x) => x.id === tableIds.get(t.name.toLowerCase())) as TableModel;
      const made = await db.postingRule.findMany({ where: { tableId: model.id }, orderBy: { createdAt: 'asc' } });
      if (made.length === 0) continue;
      // each total is signed (money out is minus), so one line tells how much the table adds to the Cash book
      const sum = { posting: 0, of: 0, total: 0 };
      for (const rule of made) {
        const pv = previewRule(session, model, rule.config as never);
        sum.posting += pv.posting;
        sum.of = Math.max(sum.of, pv.of);
        sum.total = Math.round((sum.total + pv.total) * 100) / 100;
      }
      ruleReport.push({ table: finalName(t.name), ...sum });
    }

    const report: ImportReport = {
      dryRun,
      importBatchId: batchId,
      tables: plan.tables.map((t) => ({ id: tableIds.get(t.name.toLowerCase()) as string, name: finalName(t.name), renamedFrom: renamedTo.has(t.name.toLowerCase()) ? t.name : undefined, rows: t.rows.length, columns: t.fields.length })),
      formulas,
      links: { linked, unlinked: unlinkedCount, samples: unlinked },
      dropped: { count: droppedCount, samples: dropped },
      rules: ruleReport,
      posted,
    };
    if (dryRun) throw new DryRunDone(report);
    return report;
  }

  private ruleConfig(rule: PlanRule, id: (key: string) => string | undefined) {
    return {
      amountFieldId: id(rule.amount),
      dateFieldId: rule.date ? (id(rule.date) ?? null) : null,
      direction: rule.direction,
      conditions: rule.when.map((w) => ({ fieldId: id(w.field), op: w.op, ...(w.value !== undefined ? { value: w.value } : {}) })).filter((c) => c.fieldId),
      category: '',
      description: rule.description ?? '',
    };
  }
}
