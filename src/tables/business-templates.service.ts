import { Injectable, NotFoundException } from '@nestjs/common';
import { BusinessService } from '../business/business.service.js';
import { CreateBusinessDto } from '../business/dto/create-business.dto.js';
import { DataTableKind } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BUSINESS_TEMPLATES, businessTemplateList } from './business-templates.js';
import { TemplatesService } from './templates.service.js';
import { TEMPLATES } from './templates.js';

/** Makes a new business from a business template: the business itself, then each table template on top. */
@Injectable()
export class BusinessTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly templates: TemplatesService,
  ) {}

  list() {
    return businessTemplateList((key) => TEMPLATES.find((t) => t.key === key)?.tables.map((x) => x.name) ?? []);
  }

  async create(userId: string, key: string, dto: Pick<CreateBusinessDto, 'name' | 'currency' | 'country'>) {
    const tpl = BUSINESS_TEMPLATES.find((t) => t.key === key);
    if (!tpl) throw new NotFoundException('That template does not exist');
    const business = await this.businessService.create(userId, dto as CreateBusinessDto);
    if (tpl.tableTemplates.length === 0) return business;
    try {
      for (const k of tpl.tableTemplates) await this.templates.apply(userId, business.id, k);
      // the empty starter sheet is not needed once real tables are there
      await this.prisma.dataTable.deleteMany({ where: { businessId: business.id, name: 'Sheet1', kind: DataTableKind.TABLE, templateKey: null } });
    } catch (e) {
      // a business that is half made helps nobody: take it away again and tell the person what went wrong
      await this.businessService.remove(userId, business.id).catch(() => undefined);
      throw e;
    }
    return business;
  }
}
