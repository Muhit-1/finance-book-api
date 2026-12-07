import { Body, Controller, Delete, Get, HttpCode, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { DeleteMeDto } from './dto/delete-me.dto.js';
import { MeService } from './me.service.js';

@UseGuards(JwtAuthGuard)
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  // A copy of everything the person owns (heavy: reads every entry and row of every business).
  @RateLimit({ limit: 5, windowMs: 60 * 60_000 })
  @Get('export')
  export(@CurrentUser() user: AuthenticatedUser) {
    return this.me.exportAll(user.id);
  }

  // DELETE with a body is allowed by the CORS list and by every client we use.
  @RateLimit({ limit: 3, windowMs: 60 * 60_000 })
  @HttpCode(200)
  @Delete()
  delete(@CurrentUser() user: AuthenticatedUser, @Body() dto: DeleteMeDto) {
    return this.me.deleteAccount(user.id, dto.confirmEmail);
  }
}
