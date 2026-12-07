import { Injectable } from '@nestjs/common';
import { IsObject } from 'class-validator';
import { BusinessService } from '../business/business.service.js';
import { InvoiceService } from '../invoice/invoice.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessPermission, type Prisma } from '../generated/prisma/client.js';
import { readPostingConfig, validatePostingConfig, type PostingConfig } from './posting-config.js';

// The body is checked key by key by validatePostingConfig (known switch and status words only);
// the DTO just makes sure the part is an object.
export class PostingConfigDto {
  @IsObject()
  invoices: Record<string, unknown>;
}

export interface PostingChanges {
  invoices: { posted: number; removed: number };
}

@Injectable()
export class PostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessService: BusinessService,
    private readonly invoiceService: InvoiceService,
  ) {}

  async get(userId: string, businessId: string): Promise<PostingConfig> {
    const business = await this.businessService.assertAccess(userId, businessId, AccessPermission.VIEW);
    return readPostingConfig(business.postingConfig);
  }

  // Saves the settings and makes every linked Cash book entry match them, all in one database
  // transaction: either the new rule and its entries, or the old state. Only entries that differ
  // are added or removed, so a big business re-syncs with few writes.
  async set(userId: string, businessId: string, dto: PostingConfigDto): Promise<{ config: PostingConfig; changes: PostingChanges }> {
    await this.businessService.assertAccess(userId, businessId, AccessPermission.EDIT);
    const config = validatePostingConfig(dto);

    return this.prisma.$transaction(
      async (db) => {
        await db.business.update({ where: { id: businessId }, data: { postingConfig: config as unknown as Prisma.InputJsonValue } });
        const invoices = await this.invoiceService.resyncEntries(db, businessId, config);
        return { config, changes: { invoices } };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }
}
