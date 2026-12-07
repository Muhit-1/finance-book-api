import { Body, Controller, Delete, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { ImportDto } from './dto/table.dto.js';
import { ImportService } from './import.service.js';

// Turns an uploaded sheet (already read and converted by the web app) into tables.
// `dryRun: true` builds everything, checks it and rolls it back, for the review screen.
@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/import')
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  @RateLimit({ limit: 12, windowMs: 60_000 })
  @Post()
  run(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: ImportDto) {
    return this.imports.run(user.id, businessId, { importBatchId: dto.importBatchId, tables: dto.tables }, dto.dryRun === true);
  }

  @RateLimit({ limit: 12, windowMs: 60_000 })
  @Delete(':batchId')
  undo(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Param('batchId') batchId: string) {
    return this.imports.undo(user.id, businessId, batchId);
  }
}
