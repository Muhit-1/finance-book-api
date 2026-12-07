import type { CategoryType, Prisma } from '../generated/prisma/client.js';

export interface SystemCategorySpec {
  // Stored on the category: marks it as one the system files entries under (locked).
  systemKey: string;
  name: string;
  type: CategoryType;
  groupName?: string;
}

// The category an automatic entry is filed under ("Costs (auto)"). Created on
// first use. A hand-made category of the same name and kind is adopted rather
// than duplicated.
export async function ensureSystemCategory(db: Prisma.TransactionClient, businessId: string, spec: SystemCategorySpec): Promise<string> {
  const found =
    (await db.category.findFirst({ where: { businessId, type: spec.type, systemKey: spec.systemKey } })) ??
    (await db.category.findFirst({ where: { businessId, type: spec.type, name: spec.name } }));
  if (found) {
    if (!found.systemKey) await db.category.update({ where: { id: found.id }, data: { systemKey: spec.systemKey } });
    return found.id;
  }
  const created = await db.category.create({
    data: { businessId, name: spec.name, type: spec.type, systemKey: spec.systemKey, groupName: spec.groupName ?? null },
  });
  return created.id;
}
