import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { BulkRowsDto, BulkUpdateRowsDto, DeleteRowsDto, CreateFieldDto, CreateRowDto, CreateTableDto, CreateViewDto, FormulaPreviewDto, FromTemplateDto, ListRowsQuery, ReorderTablesDto, RuleDto, UpdateFieldDto, UpdateRowDto, UpdateTableDto, UpdateViewDto } from './dto/table.dto.js';
import { RowsService } from './rows.service.js';
import { RulesService } from './rules.service.js';
import { TemplatesService } from './templates.service.js';
import { TablesService } from './tables.service.js';

const WRITES = { limit: 400, windowMs: 60_000 };
const BULK = { limit: 10, windowMs: 60_000 };
// fill down, paste over and delete-selected are things a person does by hand, many times in a row
const BULK_EDIT = { limit: 60, windowMs: 60_000 };

// Tables, columns and saved views of a business.
@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/tables')
export class TablesController {
  constructor(
    private readonly tables: TablesService,
    private readonly rules: RulesService,
    private readonly templates: TemplatesService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.tables.list(user.id, businessId);
  }

  @Get('templates')
  templateList(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.templates.list(user.id, businessId);
  }

  @RateLimit({ limit: 20, windowMs: 60_000 })
  @Post('from-template')
  fromTemplate(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: FromTemplateDto) {
    return this.templates.apply(user.id, businessId, dto.key);
  }

  @RateLimit(WRITES)
  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: CreateTableDto) {
    return this.tables.create(user.id, businessId, dto);
  }

  @RateLimit(WRITES)
  @Patch('order')
  reorder(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: ReorderTablesDto) {
    return this.tables.reorder(user.id, businessId, dto.ids);
  }

  @RateLimit(WRITES)
  @Patch(':tableId')
  update(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: UpdateTableDto) {
    return this.tables.update(user.id, businessId, tableId, dto);
  }

  @RateLimit(WRITES)
  @Delete(':tableId')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string) {
    return this.tables.remove(user.id, businessId, tableId);
  }

  @RateLimit(WRITES)
  @Post(':tableId/restore')
  restore(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string) {
    return this.tables.restore(user.id, businessId, tableId);
  }

  @Get(':tableId/summary')
  summary(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string) {
    return this.tables.summary(user.id, businessId, tableId);
  }

  @RateLimit({ limit: 240, windowMs: 60_000 })
  @Post(':tableId/formula-preview')
  previewFormula(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: FormulaPreviewDto) {
    return this.tables.previewFormula(user.id, businessId, tableId, dto);
  }

  @RateLimit(WRITES)
  @Post(':tableId/fields')
  createField(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: CreateFieldDto) {
    return this.tables.createField(user.id, businessId, tableId, dto);
  }

  @RateLimit(WRITES)
  @Patch(':tableId/fields/:fieldId')
  updateField(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Param('fieldId') fieldId: string,
    @Body() dto: UpdateFieldDto,
  ) {
    return this.tables.updateField(user.id, businessId, tableId, fieldId, dto);
  }

  @RateLimit(WRITES)
  @Delete(':tableId/fields/:fieldId')
  removeField(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('fieldId') fieldId: string) {
    return this.tables.removeField(user.id, businessId, tableId, fieldId);
  }

  @RateLimit(WRITES)
  @Post(':tableId/fields/:fieldId/restore')
  restoreField(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('fieldId') fieldId: string) {
    return this.tables.restoreField(user.id, businessId, tableId, fieldId);
  }

  @Get(':tableId/rules')
  listRules(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string) {
    return this.rules.list(user.id, businessId, tableId);
  }

  @RateLimit({ limit: 240, windowMs: 60_000 })
  @Post(':tableId/rules/preview')
  previewRule(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: RuleDto) {
    return this.rules.preview(user.id, businessId, tableId, dto);
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Post(':tableId/rules')
  createRule(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: RuleDto) {
    return this.rules.create(user.id, businessId, tableId, dto);
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Patch(':tableId/rules/:ruleId')
  updateRule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Param('ruleId') ruleId: string,
    @Body() dto: RuleDto,
  ) {
    return this.rules.update(user.id, businessId, tableId, ruleId, dto);
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Delete(':tableId/rules/:ruleId')
  removeRule(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('ruleId') ruleId: string) {
    return this.rules.remove(user.id, businessId, tableId, ruleId);
  }

  @RateLimit(WRITES)
  @Post(':tableId/views')
  createView(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: CreateViewDto) {
    return this.tables.createView(user.id, businessId, tableId, dto);
  }

  @RateLimit(WRITES)
  @Patch(':tableId/views/:viewId')
  updateView(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Param('viewId') viewId: string,
    @Body() dto: UpdateViewDto,
  ) {
    return this.tables.updateView(user.id, businessId, tableId, viewId, dto);
  }

  @RateLimit(WRITES)
  @Delete(':tableId/views/:viewId')
  removeView(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('viewId') viewId: string) {
    return this.tables.removeView(user.id, businessId, tableId, viewId);
  }
}

// The rows of one table.
@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/tables/:tableId/rows')
export class RowsController {
  constructor(private readonly rows: RowsService) {}

  @RateLimit({ limit: 300, windowMs: 60_000 })
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Query() query: ListRowsQuery) {
    return this.rows.list(user.id, businessId, tableId, query);
  }

  @RateLimit(WRITES)
  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: CreateRowDto) {
    return this.rows.create(user.id, businessId, tableId, dto);
  }

  @RateLimit(BULK)
  @Post('bulk')
  bulk(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: BulkRowsDto) {
    return this.rows.bulkCreate(user.id, businessId, tableId, dto);
  }

  @RateLimit(BULK)
  @Delete('batch/:importBatchId')
  removeBatch(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('importBatchId') importBatchId: string) {
    return this.rows.removeBatch(user.id, businessId, tableId, importBatchId);
  }

  // (declared before ':rowId' so "bulk" is not read as a row id)
  @RateLimit(BULK_EDIT)
  @Patch('bulk')
  bulkUpdate(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: BulkUpdateRowsDto) {
    return this.rows.bulkUpdate(user.id, businessId, tableId, dto);
  }

  @RateLimit(BULK_EDIT)
  @Post('delete')
  bulkDelete(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Body() dto: DeleteRowsDto) {
    return this.rows.bulkDelete(user.id, businessId, tableId, dto);
  }

  @RateLimit(WRITES)
  @Patch(':rowId')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Param('rowId') rowId: string,
    @Body() dto: UpdateRowDto,
  ) {
    return this.rows.update(user.id, businessId, tableId, rowId, dto);
  }

  @RateLimit(WRITES)
  @Delete(':rowId')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('rowId') rowId: string) {
    return this.rows.remove(user.id, businessId, tableId, rowId);
  }

  @RateLimit(WRITES)
  @Post(':rowId/restore')
  restore(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('tableId') tableId: string, @Param('rowId') rowId: string) {
    return this.rows.restore(user.id, businessId, tableId, rowId);
  }
}
