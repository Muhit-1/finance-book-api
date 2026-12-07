import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { PostingConfigDto, PostingService } from './posting.service.js';

@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/posting-config')
export class PostingController {
  constructor(private readonly postingService: PostingService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.postingService.get(user.id, businessId);
  }

  // PATCH, not PUT: CORS only allows GET/POST/PATCH/DELETE. Re-syncs the linked
  // Cash book entries: can touch many rows, so it is rate limited.
  @RateLimit({ limit: 20, windowMs: 60_000 })
  @Patch()
  set(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: PostingConfigDto) {
    return this.postingService.set(user.id, businessId, dto);
  }
}
