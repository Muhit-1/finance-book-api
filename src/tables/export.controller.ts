import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { ExportService } from './export.service.js';

class ExportQuery {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tableId?: string;
}

// Every table (or one) with its formulas written as Excel formulas; the web app writes the .xlsx.
@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/export')
export class ExportController {
  constructor(private readonly exports: ExportService) {}

  @RateLimit({ limit: 12, windowMs: 60_000 })
  @Get()
  run(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Query() query: ExportQuery) {
    return this.exports.export(user.id, businessId, query.tableId);
  }
}
