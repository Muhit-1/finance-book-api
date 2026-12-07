import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BUSINESS_TEMPLATES } from './business-templates.js';
import { BusinessTemplatesService } from './business-templates.service.js';
import { TEMPLATES } from './templates.js';

describe('business templates', () => {
  it('only name table templates that exist', () => {
    for (const b of BUSINESS_TEMPLATES) for (const k of b.tableTemplates) expect(TEMPLATES.some((t) => t.key === k), `${b.key} -> ${k}`).toBe(true);
  });

  it('never apply two table templates that make a table of the same name (except the shared Partners)', () => {
    for (const b of BUSINESS_TEMPLATES) {
      const names = b.tableTemplates.flatMap((k) => TEMPLATES.find((t) => t.key === k)?.tables.map((x) => x.name) ?? []).filter((n) => n !== 'Partners');
      expect(new Set(names).size, b.key).toBe(names.length);
    }
  });

  it('has a blank template and unique keys', () => {
    expect(BUSINESS_TEMPLATES.find((b) => b.key === 'blank')?.tableTemplates).toEqual([]);
    expect(new Set(BUSINESS_TEMPLATES.map((b) => b.key)).size).toBe(BUSINESS_TEMPLATES.length);
  });
});

describe('BusinessTemplatesService', () => {
  function build() {
    const prisma = { dataTable: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) } };
    const businessService = { create: vi.fn().mockResolvedValue({ id: 'b1', name: 'Shop' }), remove: vi.fn().mockResolvedValue({ id: 'b1' }) };
    const templates = { apply: vi.fn().mockResolvedValue([]) };
    return { prisma, businessService, templates, service: new BusinessTemplatesService(prisma as never, businessService as never, templates as never) };
  }

  it('lists the templates with the tables they make', () => {
    const { service } = build();
    const shop = service.list().find((t) => t.key === 'online-shop');
    expect(shop?.tables).toEqual(expect.arrayContaining(['Orders', 'Costs']));
    expect(service.list().find((t) => t.key === 'blank')?.tables).toEqual([]);
  });

  it('a blank business is just the business', async () => {
    const { service, templates } = build();
    await service.create('u1', 'blank', { name: 'Shop' });
    expect(templates.apply).not.toHaveBeenCalled();
  });

  it('applies each table template in order and drops the empty starter sheet', async () => {
    const { service, templates, prisma } = build();
    await service.create('u1', 'online-shop', { name: 'Shop' });
    expect(templates.apply.mock.calls.map((c: unknown[]) => c[2])).toEqual(['orders', 'costs']);
    expect(prisma.dataTable.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('takes the business away again when a template fails', async () => {
    const { service, templates, businessService } = build();
    templates.apply.mockRejectedValueOnce(new BadRequestException('nope'));
    await expect(service.create('u1', 'online-shop', { name: 'Shop' })).rejects.toThrow('nope');
    expect(businessService.remove).toHaveBeenCalledWith('u1', 'b1');
  });

  it('refuses an unknown template before making anything', async () => {
    const { service, businessService } = build();
    await expect(service.create('u1', 'nope', { name: 'x' })).rejects.toThrow(NotFoundException);
    expect(businessService.create).not.toHaveBeenCalled();
  });
});
