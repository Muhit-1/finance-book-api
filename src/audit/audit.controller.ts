import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AuditService } from './audit.service.js';
import { AuditQuery, ChangesQuery } from './dto/audit.dto.js';

@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Query() query: AuditQuery) {
    return this.audit.list(user.id, businessId, query);
  }
}

// What changed since the cursor an earlier answer gave (see changes.ts). Cheap: the app calls it when it comes to the
// front and fetches again only what it names.
@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/changes')
export class ChangesController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  changes(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Query() query: ChangesQuery) {
    return this.audit.changes(user.id, businessId, query.since);
  }
}
