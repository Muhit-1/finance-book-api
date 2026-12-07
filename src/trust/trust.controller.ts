import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { SetLockDto } from './dto/set-lock.dto.js';
import { TrustService } from './trust.service.js';

@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId')
export class TrustController {
  constructor(private readonly trust: TrustService) {}

  // PATCH, not PUT: CORS allows only GET/POST/PATCH/DELETE.
  @Patch('period-lock')
  setLock(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Body() dto: SetLockDto) {
    return this.trust.setLock(user.id, businessId, dto.lockedBefore ?? null);
  }

  @Get('trash')
  trashList(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.trust.trash(user.id, businessId);
  }
}
