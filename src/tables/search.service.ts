import { Injectable } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { DataTableKind, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { cleanQuery, escapeLike, matchRow, type SearchField } from './search-pure.js';

const MAX_ROWS_SCANNED = 400;
const PER_TABLE = 5;

export interface SearchResult {
  q: string;
  tables: { id: string; name: string; color: string | null; kind: 'LEDGER' | 'TABLE' }[];
  rows: { tableId: string; tableName: string; tableColor: string | null; rowId: string; number: number; title: string; field: string; value: string }[];
  // Cash book entries and invoices: only for people who may see the whole business
  entries: { id: string; accountId: string; date: string; memo: string | null; counterparty: string | null; amount: number; direction: 'IN' | 'OUT' }[];
  invoices: { id: string; number: string; client: string; total: number; status: string }[];
}

/**
 * One search across a business. It only ever looks inside what the person may open: the owner and
 * whole-business guests search everything, a person who was given one table searches that table.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
  ) {}

  async search(userId: string, businessId: string, rawQuery: unknown, limitRaw?: unknown): Promise<SearchResult> {
    const level = await this.businessService.accessLevel(userId, businessId);
    const q = cleanQuery(rawQuery);
    const empty: SearchResult = { q: q ?? '', tables: [], rows: [], entries: [], invoices: [] };
    if (!q) return empty;
    const limit = Math.min(Math.max(Math.floor(Number(limitRaw) || 25), 1), 50);

    const allTables = await this.prisma.dataTable.findMany({
      where: { businessId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, color: true, kind: true },
    });
    const visible = allTables.filter((t) => (level.all ? true : t.kind === DataTableKind.TABLE && level.tables.has(t.id)));
    const needle = q.toLowerCase();
    const tables = visible.filter((t) => t.name.toLowerCase().includes(needle)).map((t) => ({ id: t.id, name: t.name, color: t.color, kind: t.kind === DataTableKind.LEDGER ? ('LEDGER' as const) : ('TABLE' as const) }));

    const rowTables = visible.filter((t) => t.kind === DataTableKind.TABLE);
    const rows: SearchResult['rows'] = [];
    if (rowTables.length > 0) {
      const ids = rowTables.map((t) => t.id);
      const fields = await this.prisma.dataField.findMany({
        where: { tableId: { in: ids }, deletedAt: null },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, tableId: true, name: true, type: true },
      });
      const fieldsOf = new Map<string, SearchField[]>();
      for (const f of fields) {
        const list = fieldsOf.get(f.tableId) ?? [];
        list.push({ id: f.id, name: f.name, type: f.type });
        fieldsOf.set(f.tableId, list);
      }
      // The database narrows by the stored JSON text (a JSON column compares case-sensitively unless it is converted
      // first); matchRow then checks the real values.
      const like = `%${escapeLike(q)}%`;
      const found = await this.prisma.$queryRaw<{ id: string; tableId: string; number: number; values: unknown }[]>(
        Prisma.sql`SELECT id, tableId, number, \`values\` AS \`values\` FROM data_rows WHERE businessId = ${businessId} AND deletedAt IS NULL AND tableId IN (${Prisma.join(ids)}) AND CAST(\`values\` AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_unicode_ci LIKE ${like} ORDER BY tableId, number LIMIT ${MAX_ROWS_SCANNED}`,
      );
      const tableById = new Map(rowTables.map((t) => [t.id, t]));
      const perTable = new Map<string, number>();
      for (const r of found) {
        if (rows.length >= limit) break;
        if ((perTable.get(r.tableId) ?? 0) >= PER_TABLE) continue;
        let values: Record<string, unknown> = {};
        try {
          values = (typeof r.values === 'string' ? JSON.parse(r.values) : r.values) as Record<string, unknown>;
        } catch {
          continue;
        }
        const hit = matchRow(values ?? {}, fieldsOf.get(r.tableId) ?? [], Number(r.number), q);
        if (!hit) continue;
        const t = tableById.get(r.tableId);
        if (!t) continue;
        perTable.set(r.tableId, (perTable.get(r.tableId) ?? 0) + 1);
        rows.push({ tableId: t.id, tableName: t.name, tableColor: t.color, rowId: r.id, number: Number(r.number), title: hit.title, field: hit.field, value: hit.value });
      }
    }

    let entries: SearchResult['entries'] = [];
    let invoices: SearchResult['invoices'] = [];
    if (level.all) {
      const tx = await this.prisma.transaction.findMany({
        where: { businessId, OR: [{ memo: { contains: q } }, { counterparty: { contains: q } }] },
        orderBy: { date: 'desc' },
        take: 8,
        select: { id: true, accountId: true, date: true, memo: true, counterparty: true, lines: { select: { amount: true, direction: true }, take: 1 } },
      });
      entries = tx.map((t) => ({
        id: t.id,
        accountId: t.accountId,
        date: t.date.toISOString(),
        memo: t.memo,
        counterparty: t.counterparty,
        amount: Number(t.lines[0]?.amount ?? 0),
        direction: t.lines[0]?.direction === 'CREDIT' ? ('IN' as const) : ('OUT' as const),
      }));
      const inv = await this.prisma.invoice.findMany({
        where: { businessId, OR: [{ number: { contains: q } }, { client: { name: { contains: q } } }] },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, number: true, total: true, status: true, client: { select: { name: true } } },
      });
      invoices = inv.map((i) => ({ id: i.id, number: i.number, client: i.client.name, total: Number(i.total), status: i.status }));
    }
    return { q, tables, rows, entries, invoices };
  }
}
