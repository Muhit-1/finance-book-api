import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { SearchQuery } from './dto/table.dto.js';
import { SearchService } from './search.service.js';

// Find in all tables: a search box in the top bar calls this as people type (the web waits a moment between keys).
@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @RateLimit({ limit: 60, windowMs: 60_000 })
  @Get()
  find(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Query() query: SearchQuery) {
    return this.search.search(user.id, businessId, query.q, query.limit);
  }
}
