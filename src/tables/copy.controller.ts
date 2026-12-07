import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { BusinessTemplatesService } from './business-templates.service.js';
import { CopyService } from './copy.service.js';
import { CopyBusinessDto, CreateFromBusinessTemplateDto, DuplicateTableDto } from './dto/copy.dto.js';

// New business from a template, copy of a business, copy of a table.
@UseGuards(JwtAuthGuard)
@Controller()
export class CopyController {
  constructor(
    private readonly copies: CopyService,
    private readonly businessTemplates: BusinessTemplatesService,
  ) {}

  @Get('business-templates')
  list() {
    return this.businessTemplates.list();
  }

  @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post('business-templates/:key/businesses')
  create(@CurrentUser() user: AuthenticatedUser, @Param('key') key: string, @Body() dto: CreateFromBusinessTemplateDto) {
    return this.businessTemplates.create(user.id, key, dto);
  }

  @RateLimit({ limit: 5, windowMs: 60_000 })
  @Post('businesses/:businessId/copy')
  copyBusiness(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: CopyBusinessDto) {
    return this.copies.copyBusiness(user.id, businessId, dto);
  }

  @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post('businesses/:businessId/tables/:tableId/duplicate')
  duplicate(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: DuplicateTableDto) {
    return this.copies.duplicateTable(user.id, businessId, tableId, dto);
  }
}
